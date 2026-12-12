//! HTTPS to the GitHub REST API for vault sync.
//!
//! This is the only place the token is put on the wire. The rules:
//! - the host is always `api.github.com`, over TLS, and redirects are not
//!   followed, so the token cannot be sent anywhere else;
//! - calls that come from the webview name a path *inside* the connected
//!   repository and must match one of the few shapes sync uses
//!   (`check_api_call`). The webview can never name another repository, a
//!   user endpoint, or anything else the token might open;
//! - what a write may contain is checked too: a tree may only add, change or
//!   delete plain files at the paths sync itself handles (no dot-files or
//!   dot-folders such as `.github/`, no links, no submodules), and a commit
//!   is a message, a tree and one parent;
//! - a force push is refused here, whatever the caller asks;
//! - writes must follow from what GitHub itself answered during this run
//!   (`Session`): a tree is built on the branch head's tree, a commit holds a
//!   tree built that way and sits on the head, and the branch only moves to
//!   such a commit. The webview cannot commit some other tree that happens
//!   to exist in the repository, such as an old state of it.

use crate::commands::files::is_skipped_name;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::VecDeque;
use std::io::Read;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const API_ROOT: &str = "https://api.github.com";
/// A version GitHub lists as supported (`GET /versions`); pinned so a new
/// default cannot change the responses under us.
const API_VERSION: &str = "2022-11-28";
const USER_AGENT: &str = concat!("doc-md/", env!("CARGO_PKG_VERSION"), " (notes sync)");
pub const ACCEPT_JSON: &str = "application/vnd.github+json";
/// Asks for a blob's bytes as they are, instead of base64 inside JSON.
pub const ACCEPT_RAW: &str = "application/vnd.github.raw+json";
/// Largest response read into memory: a 50 MB file as base64 plus headroom.
pub const MAX_RESPONSE_BYTES: u64 = 80 * 1024 * 1024;

/// A GitHub response handed to the sync core. HTTP errors are data there
/// (a 304, a 409 and a 422 all mean something); only a failed connection is
/// an `Err`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponse {
    pub status: u16,
    pub body: String,
    pub etag: Option<String>,
    /// Seconds GitHub asked us to wait before trying again.
    pub retry_after: Option<u64>,
}

pub fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout(Duration::from_secs(120))
        // Never follow a redirect: the Authorization header must not travel
        .redirects(0)
        .https_only(true)
        .user_agent(USER_AGENT)
        .build()
}

// ---------------------------------------------------------------- validation

fn is_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')
}

/// Split and check `owner/name`. Both parts are plain GitHub names, so the
/// result is safe to put in a URL.
pub fn parse_repo(repo: &str) -> Result<(String, String), String> {
    let bad = || "Write the repository as owner/name, for example paperhurts/dm-notes.".to_string();
    let (owner, name) = repo.trim().split_once('/').ok_or_else(bad)?;
    let ok = |part: &str| {
        !part.is_empty()
            && part.len() <= 100
            && part.chars().all(is_name_char)
            && part != "."
            && part != ".."
    };
    if !ok(owner) || !ok(name) {
        return Err(bad());
    }
    Ok((owner.to_string(), name.to_string()))
}

/// True for a branch name that is safe to put in a URL path as it is.
pub fn is_valid_branch(branch: &str) -> bool {
    !branch.is_empty()
        && branch.len() <= 200
        && branch.chars().all(|c| is_name_char(c) || c == '/')
        && !branch.starts_with('/')
        && !branch.ends_with('/')
        && !branch.contains("//")
        && !branch.contains("..")
}

pub fn is_sha(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_small_number(s: &str) -> bool {
    !s.is_empty() && s.len() <= 3 && s.bytes().all(|b| b.is_ascii_digit())
}

/// `<40 hex>...<40 hex>?per_page=1`: "does the second commit build on the
/// first?" (see `descendsFrom` in src/lib/sync/github.ts). Returns the two
/// SHAs.
fn compare_shas(rest: &str) -> Option<(&str, &str)> {
    let (base, head) = rest.strip_suffix("?per_page=1")?.split_once("...")?;
    (is_sha(base) && is_sha(head)).then_some((base, head))
}

/// `sha=<40 hex>&per_page=<n>&page=<n>`: the one query sync sends to `commits`.
fn is_commits_query(query: &str) -> bool {
    let mut parts = query.split('&');
    let sha = parts.next().and_then(|p| p.strip_prefix("sha="));
    let per_page = parts.next().and_then(|p| p.strip_prefix("per_page="));
    let page = parts.next().and_then(|p| p.strip_prefix("page="));
    parts.next().is_none()
        && sha.is_some_and(is_sha)
        && per_page.is_some_and(is_small_number)
        && page.is_some_and(is_small_number)
}

/// The one dot-file sync writes: `* -text`, so a clone never converts line
/// endings (see `seedRepo` in src/lib/sync/github.ts).
const ATTRIBUTES_PATH: &str = ".gitattributes";
const ATTRIBUTES_CONTENT: &str = "* -text\n";
/// `ATTRIBUTES_CONTENT` in base64, as the Contents API takes it.
const ATTRIBUTES_CONTENT_BASE64: &str = "KiAtdGV4dAo=";

/// True for a repository path sync is allowed to write: a plain relative
/// path with none of the names the vault scan skips. Those names never come
/// from a vault, so a write to one (`.github/workflows/…`, say) is not sync.
fn is_writable_repo_path(path: &str) -> bool {
    if path == ATTRIBUTES_PATH {
        return true;
    }
    !path.is_empty()
        && path.len() <= 4096
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
        && path.split('/').all(|part| !part.is_empty() && part != ".." && !is_skipped_name(part))
}

fn only_keys(object: &serde_json::Map<String, Value>, allowed: &[&str]) -> bool {
    object.keys().all(|key| allowed.contains(&key.as_str()))
}

/// The body of `POST git/trees`: regular files only, at paths sync handles.
fn check_tree_body(body: Option<&Value>) -> Result<(), String> {
    let bad = |why: &str| Err(format!("Not a tree sync writes: {}", why));
    let Some(body) = body.and_then(Value::as_object) else {
        return bad("no body");
    };
    if !only_keys(body, &["base_tree", "tree"]) {
        return bad("unexpected field");
    }
    if let Some(base) = body.get("base_tree") {
        if !base.as_str().is_some_and(is_sha) {
            return bad("base_tree is not a SHA");
        }
    }
    let Some(entries) = body.get("tree").and_then(Value::as_array) else {
        return bad("no entries");
    };
    for entry in entries {
        let Some(entry) = entry.as_object() else {
            return bad("an entry is not an object");
        };
        if !only_keys(entry, &["path", "mode", "type", "sha", "content"]) {
            return bad("unexpected field in an entry");
        }
        if !entry.get("path").and_then(Value::as_str).is_some_and(is_writable_repo_path) {
            return bad("a path sync does not handle");
        }
        // 100644 = a regular file. Never a link (120000) or a submodule (160000).
        if entry.get("mode").and_then(Value::as_str) != Some("100644")
            || entry.get("type").and_then(Value::as_str) != Some("blob")
        {
            return bad("an entry that is not a regular file");
        }
        let is_attributes = entry.get("path").and_then(Value::as_str) == Some(ATTRIBUTES_PATH);
        let valid_content = match (entry.get("sha"), entry.get("content")) {
            // The attributes file is only ever written, with its one fixed line
            (None, Some(content)) if is_attributes => content.as_str() == Some(ATTRIBUTES_CONTENT),
            _ if is_attributes => false,
            // A delete, or an existing blob
            (Some(sha), None) => sha.is_null() || sha.as_str().is_some_and(is_sha),
            // New text, written by GitHub
            (None, Some(content)) => content.is_string(),
            _ => false,
        };
        if !valid_content {
            return bad("an entry needs either a blob SHA or text");
        }
    }
    Ok(())
}

/// The body of `POST git/commits`: a message, a tree, and exactly one parent.
fn check_commit_body(body: Option<&Value>) -> Result<(), String> {
    let bad = |why: &str| Err(format!("Not a commit sync writes: {}", why));
    let Some(body) = body.and_then(Value::as_object) else {
        return bad("no body");
    };
    if !only_keys(body, &["message", "tree", "parents"]) {
        return bad("unexpected field");
    }
    if !body.get("message").is_some_and(Value::is_string) {
        return bad("no message");
    }
    if !body.get("tree").and_then(Value::as_str).is_some_and(is_sha) {
        return bad("tree is not a SHA");
    }
    let one_parent = body
        .get("parents")
        .and_then(Value::as_array)
        .is_some_and(|parents| parents.len() == 1 && parents[0].as_str().is_some_and(is_sha));
    if !one_parent {
        return bad("it must have exactly one parent");
    }
    Ok(())
}

/// The body of `PATCH git/refs/heads/<branch>`: a commit, and never forced.
fn check_ref_body(body: Option<&Value>) -> Result<(), String> {
    let Some(body) = body.and_then(Value::as_object) else {
        return Err("Not a branch update sync makes: no body".to_string());
    };
    match body.get("force") {
        None | Some(Value::Bool(false)) => {}
        // `true`, and anything that is not plainly `false` ("true", 1, ...)
        Some(_) => return Err("Sync never force-pushes.".to_string()),
    }
    if !only_keys(body, &["sha", "force"]) || !body.get("sha").and_then(Value::as_str).is_some_and(is_sha) {
        return Err("Not a branch update sync makes.".to_string());
    }
    Ok(())
}

/// The body of the set-up commit: the fixed `.gitattributes`, on the connected branch.
fn check_seed_body(body: Option<&Value>, branch: &str) -> Result<(), String> {
    let bad = || Err("Not the set-up commit sync makes.".to_string());
    let Some(body) = body.and_then(Value::as_object) else {
        return bad();
    };
    if !only_keys(body, &["message", "content", "branch"])
        || !body.get("message").is_some_and(Value::is_string)
        || body.get("content").and_then(Value::as_str) != Some(ATTRIBUTES_CONTENT_BASE64)
        || body.get("branch").and_then(Value::as_str) != Some(branch)
    {
        return bad();
    }
    Ok(())
}

/// Decide whether the webview may make this call. `path` is relative to the
/// connected repository (`git/ref/heads/main`); `branch` is the connected
/// branch. Anything not listed is refused.
pub fn check_api_call(
    method: &str,
    path: &str,
    branch: &str,
    body: Option<&Value>,
) -> Result<(), String> {
    let refused = || Err(format!("Not a GitHub call sync makes: {} {}", method, path));
    match method {
        "GET" => {
            let allowed = path == format!("git/ref/heads/{}", branch)
                || path
                    .strip_prefix("git/trees/")
                    .and_then(|rest| rest.strip_suffix("?recursive=1"))
                    .is_some_and(is_sha)
                || path.strip_prefix("git/blobs/").is_some_and(is_sha)
                || path.strip_prefix("commits?").is_some_and(is_commits_query)
                || path.strip_prefix("compare/").and_then(compare_shas).is_some();
            if allowed && body.is_none() {
                Ok(())
            } else {
                refused()
            }
        }
        "POST" if path == "git/trees" => check_tree_body(body),
        "POST" if path == "git/commits" => check_commit_body(body),
        "PATCH" if path == format!("git/refs/heads/{}", branch) => check_ref_body(body),
        // The first commit of an empty repository (see seedRepo in github.ts)
        "PUT" if path == format!("contents/{}", ATTRIBUTES_PATH) => check_seed_body(body, branch),
        _ => refused(),
    }
}

// -------------------------------------------------------------------- session

/// The last few SHAs of one kind that this run has seen.
#[derive(Default)]
struct Recent(VecDeque<String>);

impl Recent {
    /// Far more than one sync pass produces; old entries fall out.
    const KEEP: usize = 64;

    fn insert(&mut self, sha: &str) {
        if !is_sha(sha) || self.contains(sha) {
            return;
        }
        if self.0.len() == Self::KEEP {
            self.0.pop_front();
        }
        self.0.push_back(sha.to_string());
    }

    fn contains(&self, sha: &str) -> bool {
        self.0.iter().any(|known| known == sha)
    }
}

#[derive(Deserialize)]
struct ShaOnly {
    sha: String,
}

/// What GitHub has said about one connected repository during this run of
/// the app, and so what the webview may build on.
///
/// `check_api_call` decides whether a request has the shape of something sync
/// does. This decides whether it follows from the repository's state *now*:
///
/// - a listing is of the current branch head or of a tree made on it here;
/// - a new tree is based on the head's tree or on a tree made on it here, so
///   whatever the repository holds outside sync's paths is carried along
///   untouched;
/// - a commit holds a tree made here and sits on the current head;
/// - the branch moves only to a commit made here.
///
/// Only the current head counts. The moment GitHub reports a different one,
/// everything built on the old head is forgotten, so nothing can be based on
/// a state the repository has moved on from.
///
/// Kept in memory only: a new run starts empty and learns the head from its
/// first read of the branch.
#[derive(Default)]
pub struct Session {
    /// The head of the connected branch, as GitHub last reported it.
    head: Option<String>,
    /// That head's tree, once it has been listed.
    head_tree: Option<String>,
    /// Trees created on the current head through checked requests.
    made_trees: Recent,
    /// Commits created on the current head from those trees.
    made_commits: Recent,
    /// The ETag GitHub gave with the current head.
    ref_etag: Option<String>,
}

/// The outcome of `Session::check` for a call that may go ahead.
pub struct Checked {
    /// The ETag to send, if any.
    pub etag: Option<String>,
    /// The branch head the call was checked against. What its answer teaches
    /// only counts if that is still the head when the answer arrives: several
    /// calls can be in flight at once, and one of them may learn of a new head.
    head: Option<String>,
}

impl Session {
    fn is_head(&self, sha: &str) -> bool {
        self.head.as_deref() == Some(sha)
    }

    /// GitHub reported `head` as the branch head. A different head than
    /// before invalidates everything derived from the old one.
    fn set_head(&mut self, head: &str, etag: Option<String>) {
        if !is_sha(head) {
            return;
        }
        if !self.is_head(head) {
            *self = Session { head: Some(head.to_string()), ..Session::default() };
        }
        self.ref_etag = etag;
    }

    /// Check a call against both the shapes sync uses and this run's
    /// knowledge of the repository. Returns the ETag to send, if any: one
    /// from the webview is used only when it is the one GitHub gave with the
    /// current head, so that "unchanged" always refers to a head this run knows.
    pub fn check(
        &self,
        method: &str,
        path: &str,
        branch: &str,
        body: Option<&Value>,
        etag: Option<&str>,
    ) -> Result<Checked, String> {
        check_api_call(method, path, branch, body)?;
        let go = |etag: Option<String>| Ok(Checked { etag, head: self.head.clone() });
        let field = |name: &str| body.and_then(|b| b.get(name)).and_then(Value::as_str);
        let out_of_step = |what: &str| Err(format!("Not a step of a sync pass: {}", what));

        match method {
            "GET" if path.starts_with("git/ref/") => {
                return go(etag.filter(|tag| Some(*tag) == self.ref_etag.as_deref()).map(str::to_string));
            }
            "GET" => {
                if let Some(sha) = path.strip_prefix("git/trees/").and_then(|r| r.strip_suffix("?recursive=1")) {
                    if !self.is_head(sha) && !self.made_trees.contains(sha) {
                        return out_of_step("listing something other than the branch head");
                    }
                } else if let Some(query) = path.strip_prefix("commits?sha=") {
                    if !self.is_head(&query[..40.min(query.len())]) {
                        return out_of_step("reading history from somewhere other than the branch head");
                    }
                } else if let Some((_, head)) = path.strip_prefix("compare/").and_then(compare_shas) {
                    if !self.is_head(head) {
                        return out_of_step("comparing something other than the branch head");
                    }
                }
            }
            "POST" if path == "git/trees" => match field("base_tree") {
                Some(base) if self.head_tree.as_deref() == Some(base) || self.made_trees.contains(base) => {}
                _ => return out_of_step("a tree that is not built on the branch head's"),
            },
            "POST" if path == "git/commits" => {
                let tree_ok = field("tree").is_some_and(|tree| self.made_trees.contains(tree));
                let parent_ok = body
                    .and_then(|b| b.get("parents"))
                    .and_then(|p| p.get(0))
                    .and_then(Value::as_str)
                    .is_some_and(|parent| self.is_head(parent));
                if !tree_ok || !parent_ok {
                    return out_of_step("a commit that is not a checked tree on the branch head");
                }
            }
            "PATCH" => {
                if !field("sha").is_some_and(|sha| self.made_commits.contains(sha)) {
                    return out_of_step("moving the branch to a commit sync did not make");
                }
            }
            _ => {}
        }
        go(None)
    }

    /// Remember what a checked call's answer says about the repository.
    pub fn learn(
        &mut self,
        method: &str,
        path: &str,
        body: Option<&Value>,
        response: &ApiResponse,
        checked: &Checked,
    ) {
        // The branch moved while this call was on its way (another call's
        // answer said so). A tree or commit made on the old head must not
        // become something the new head can be built with.
        let same_head = self.head == checked.head;
        let answered_sha = || serde_json::from_str::<ShaOnly>(&response.body).ok().map(|s| s.sha);
        let nested_sha = |outer: &str| {
            serde_json::from_str::<Value>(&response.body)
                .ok()
                .and_then(|v| v.get(outer)?.get("sha")?.as_str().map(str::to_string))
        };
        match (method, response.status) {
            ("GET", 200) if path.starts_with("git/ref/") => {
                if let Some(head) = nested_sha("object") {
                    self.set_head(&head, response.etag.clone());
                }
            }
            ("GET", 200) => {
                // A listing of the head tells us the head's tree
                let listed = path.strip_prefix("git/trees/").and_then(|r| r.strip_suffix("?recursive=1"));
                if same_head && listed.is_some_and(|sha| self.is_head(sha)) {
                    self.head_tree = answered_sha().filter(|tree| is_sha(tree));
                }
            }
            ("POST", 201) if path == "git/trees" && same_head => {
                if let Some(tree) = answered_sha() {
                    self.made_trees.insert(&tree);
                }
            }
            ("POST", 201) if path == "git/commits" && same_head => {
                if let Some(commit) = answered_sha() {
                    self.made_commits.insert(&commit);
                }
            }
            // The branch moved to our commit: that is the head now
            ("PATCH", 200) => {
                if let Some(head) = body.and_then(|b| b.get("sha")).and_then(Value::as_str) {
                    self.set_head(head, None);
                }
            }
            // The set-up commit: its answer names the commit it made
            ("PUT", 201) => {
                if let Some(head) = nested_sha("commit") {
                    self.set_head(&head, None);
                }
            }
            _ => {}
        }
    }
}

/// A header value from the webview is only used when it cannot break out of
/// its header line.
pub fn is_safe_header_value(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && value.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

/// True for something shaped like a GitHub token: printable ASCII, no spaces.
pub fn is_plausible_token(token: &str) -> bool {
    (10..=512).contains(&token.len()) && token.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

// ------------------------------------------------------------------ requests

pub fn repo_url(owner: &str, name: &str, path: &str) -> String {
    if path.is_empty() {
        format!("{}/repos/{}/{}", API_ROOT, owner, name)
    } else {
        format!("{}/repos/{}/{}/{}", API_ROOT, owner, name, path)
    }
}

/// Send one request with the token. `Ok` for any HTTP status; `Err` (with a
/// message that never contains the token) when GitHub could not be reached.
pub fn send(
    agent: &ureq::Agent,
    token: &str,
    method: &str,
    url: &str,
    body: Option<&str>,
    etag: Option<&str>,
    accept: &str,
) -> Result<ureq::Response, String> {
    let mut request = agent
        .request(method, url)
        .set("Authorization", &format!("Bearer {}", token))
        .set("Accept", accept)
        .set("X-GitHub-Api-Version", API_VERSION);
    if let Some(etag) = etag.filter(|e| is_safe_header_value(e)) {
        request = request.set("If-None-Match", etag);
    }
    let result = match body {
        Some(body) => request.set("Content-Type", "application/json").send_string(body),
        None => request.call(),
    };
    match result {
        Ok(response) => Ok(response),
        Err(ureq::Error::Status(_, response)) => Ok(response),
        // `Transport` describes the connection, never the request's headers
        Err(ureq::Error::Transport(t)) => Err(format!("Could not reach GitHub: {}", t.kind())),
    }
}

/// How long GitHub wants us to wait, from `retry-after` or an exhausted
/// rate limit's reset time.
fn retry_after(response: &ureq::Response) -> Option<u64> {
    if let Some(seconds) = response.header("retry-after").and_then(|v| v.trim().parse::<u64>().ok()) {
        return Some(seconds);
    }
    if response.header("x-ratelimit-remaining").map(str::trim) != Some("0") {
        return None;
    }
    let reset = response.header("x-ratelimit-reset")?.trim().parse::<u64>().ok()?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some(reset.saturating_sub(now).max(1))
}

/// Read a response body, refusing one larger than `limit`.
pub fn read_body(response: ureq::Response, limit: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Could not reach GitHub: {}", e.kind()))?;
    if bytes.len() as u64 > limit {
        return Err("GitHub sent more data than sync accepts in one answer.".to_string());
    }
    Ok(bytes)
}

pub fn into_api_response(response: ureq::Response) -> Result<ApiResponse, String> {
    let status = response.status();
    let etag = response.header("etag").map(str::to_string);
    let retry_after = retry_after(&response);
    let body = String::from_utf8_lossy(&read_body(response, MAX_RESPONSE_BYTES)?).into_owned();
    Ok(ApiResponse { status, body, etag, retry_after })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SHA: &str = "0123456789abcdef0123456789abcdef01234567";

    #[test]
    fn repo_names_are_owner_slash_name() {
        assert_eq!(
            parse_repo("paperhurts/dm-notes").unwrap(),
            ("paperhurts".to_string(), "dm-notes".to_string())
        );
        assert_eq!(parse_repo("  Sid_2/my.notes ").unwrap().1, "my.notes");
        for bad in [
            "",
            "dm-notes",
            "a/b/c",
            "/dm-notes",
            "paperhurts/",
            "paper hurts/notes",
            "paperhurts/../other",
            "paperhurts/..",
            "./notes",
            "paperhurts/notes?x=1",
            "paperhurts/notes#frag",
            "paperhurts/no%2Ftes",
            "https://github.com/paperhurts/dm-notes",
        ] {
            assert!(parse_repo(bad).is_err(), "{:?} should be refused", bad);
        }
    }

    #[test]
    fn branch_names_must_be_url_safe() {
        for good in ["main", "notes", "feature/x", "v1.2_b-3"] {
            assert!(is_valid_branch(good), "{good}");
        }
        for bad in ["", "/main", "main/", "a//b", "a/../b", "ma in", "main?x", "main#", "ma%2Fin"] {
            assert!(!is_valid_branch(bad), "{:?} should be refused", bad);
        }
    }

    fn tree(entries: Value) -> Value {
        json!({ "base_tree": SHA, "tree": entries })
    }

    fn file(path: &str) -> Value {
        json!({ "path": path, "mode": "100644", "type": "blob", "content": "text" })
    }

    #[test]
    fn allows_exactly_the_calls_sync_makes() {
        let get = |path: &str| check_api_call("GET", path, "main", None).is_ok();
        assert!(get("git/ref/heads/main"));
        assert!(get(&format!("git/trees/{SHA}?recursive=1")));
        assert!(get(&format!("git/blobs/{SHA}")));
        assert!(get(&format!("commits?sha={SHA}&per_page=100&page=3")));
        assert!(get(&format!("compare/{SHA}...{SHA}?per_page=1")));

        let with = |method: &str, path: &str, body: Value| {
            check_api_call(method, path, "main", Some(&body))
        };
        // What the engine sends: new text, an existing blob, a delete, the attributes file
        let entries = json!([
            file("inbox/Groceries.md"),
            { "path": "attachments/tram.png", "mode": "100644", "type": "blob", "sha": SHA },
            { "path": "old.md", "mode": "100644", "type": "blob", "sha": null },
            { "path": ".gitattributes", "mode": "100644", "type": "blob", "content": "* -text\n" },
        ]);
        with("POST", "git/trees", tree(entries)).unwrap();
        // The first tree of a repo that only has the set-up commit has a base too,
        // but a tree without one is still a tree
        with("POST", "git/trees", json!({ "tree": [file("a.md")] })).unwrap();
        with("POST", "git/commits", json!({ "message": "Sync from iPhone", "tree": SHA, "parents": [SHA] }))
            .unwrap();
        with("PATCH", "git/refs/heads/main", json!({ "sha": SHA, "force": false })).unwrap();
        with(
            "PUT",
            "contents/.gitattributes",
            json!({ "message": "Set up notes sync", "content": "KiAtdGV4dAo=", "branch": "main" }),
        )
        .unwrap();
    }

    #[test]
    fn a_tree_can_only_touch_paths_a_vault_can_hold() {
        // Dot-folders never come from a vault: a write to one is not sync.
        // (.github/workflows is where a repository runs code from.)
        for path in [
            ".github/workflows/run.yml",
            ".github/CODEOWNERS",
            "notes/.hidden.md",
            ".gitmodules",
            ".gitattributes/x",
            "sub/.gitattributes",
            "node_modules/pkg/index.js",
            "project/target/out.md",
            "../outside.md",
            "a/../b.md",
            "a//b.md",
            "/absolute.md",
            "back\\slash.md",
            "",
        ] {
            let body = tree(json!([file(path)]));
            assert!(
                check_api_call("POST", "git/trees", "main", Some(&body)).is_err(),
                "{:?} should be refused",
                path
            );
        }
    }

    #[test]
    fn the_attributes_file_only_ever_gets_its_one_line() {
        let entry = |extra: Value| {
            let mut entry = json!({ "path": ".gitattributes", "mode": "100644", "type": "blob" });
            entry.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            tree(json!([entry]))
        };
        let check = |body: Value| check_api_call("POST", "git/trees", "main", Some(&body));
        assert!(check(entry(json!({ "content": "* -text\n" }))).is_ok());
        // Not other rules, not a delete, not some other blob
        assert!(check(entry(json!({ "content": "*.md filter=evil\n" }))).is_err());
        assert!(check(entry(json!({ "sha": null }))).is_err());
        assert!(check(entry(json!({ "sha": SHA }))).is_err());
    }

    #[test]
    fn a_tree_can_only_hold_regular_files() {
        let cases = [
            // A link, a submodule, an executable, a folder entry
            json!({ "path": "a.md", "mode": "120000", "type": "blob", "content": "/etc/passwd" }),
            json!({ "path": "sub", "mode": "160000", "type": "commit", "sha": SHA }),
            json!({ "path": "run.sh", "mode": "100755", "type": "blob", "content": "x" }),
            json!({ "path": "dir", "mode": "040000", "type": "tree", "sha": SHA }),
            // Neither or both of sha and content; a sha that is not one
            json!({ "path": "a.md", "mode": "100644", "type": "blob" }),
            json!({ "path": "a.md", "mode": "100644", "type": "blob", "sha": SHA, "content": "x" }),
            json!({ "path": "a.md", "mode": "100644", "type": "blob", "sha": "main" }),
            json!({ "path": "a.md", "mode": "100644", "type": "blob", "content": 5 }),
            // Something extra
            json!({ "path": "a.md", "mode": "100644", "type": "blob", "content": "x", "extra": 1 }),
            json!("not an object"),
        ];
        for entry in cases {
            let body = tree(json!([entry.clone()]));
            assert!(
                check_api_call("POST", "git/trees", "main", Some(&body)).is_err(),
                "{} should be refused",
                entry
            );
        }
        // And the body itself
        for body in [
            json!({ "tree": "not a list" }),
            json!({ "base_tree": "main", "tree": [] }),
            json!({ "tree": [], "owner": "someone" }),
            json!([]),
        ] {
            assert!(check_api_call("POST", "git/trees", "main", Some(&body)).is_err(), "{}", body);
        }
        assert!(check_api_call("POST", "git/trees", "main", None).is_err());
    }

    #[test]
    fn a_commit_is_a_message_a_tree_and_one_parent() {
        let ok = json!({ "message": "Sync from Mac", "tree": SHA, "parents": [SHA] });
        assert!(check_api_call("POST", "git/commits", "main", Some(&ok)).is_ok());
        for body in [
            json!({ "message": "m", "tree": SHA, "parents": [] }),
            json!({ "message": "m", "tree": SHA, "parents": [SHA, SHA] }),
            json!({ "message": "m", "tree": "main", "parents": [SHA] }),
            json!({ "tree": SHA, "parents": [SHA] }),
            json!({ "message": "m", "tree": SHA, "parents": [SHA], "author": { "name": "x" } }),
            json!({ "message": "m", "tree": SHA, "parents": [SHA], "signature": "x" }),
        ] {
            assert!(check_api_call("POST", "git/commits", "main", Some(&body)).is_err(), "{}", body);
        }
        assert!(check_api_call("POST", "git/commits", "main", None).is_err());
    }

    #[test]
    fn refuses_everything_else() {
        let cases: &[(&str, String)] = &[
            // Another branch than the connected one
            ("GET", "git/ref/heads/other".into()),
            ("PATCH", "git/refs/heads/other".into()),
            // Out of the repository
            ("GET", "../../user".into()),
            ("GET", "../other-repo/git/ref/heads/main".into()),
            ("GET", "git/ref/heads/main/../../../../user".into()),
            ("GET", "/user".into()),
            ("GET", "".into()),
            // Endpoints sync has no business with
            ("GET", "collaborators".into()),
            ("GET", "contents/secret.md".into()),
            ("PUT", "contents/inbox/note.md".into()),
            ("PUT", "contents/.github/workflows/run.yml".into()),
            ("POST", "git/refs".into()),
            ("POST", "git/blobs".into()),
            ("POST", "hooks".into()),
            ("POST", "dispatches".into()),
            ("DELETE", "git/refs/heads/main".into()),
            ("DELETE", "".into()),
            // Right endpoint, wrong shape
            ("GET", "git/trees/main?recursive=1".into()),
            ("GET", format!("git/trees/{SHA}")),
            ("GET", format!("git/trees/{SHA}?recursive=1&x=1")),
            ("GET", format!("git/blobs/{SHA}/../../hooks")),
            ("GET", "git/blobs/abc".into()),
            ("GET", format!("git/blobs/{}", SHA.to_uppercase())),
            ("GET", format!("commits?sha={SHA}&per_page=100&page=1&path=secret")),
            ("GET", "commits?sha=main&per_page=100&page=1".into()),
            ("GET", format!("commits?sha={SHA}&per_page=1000000&page=1")),
            ("GET", "commits".into()),
            ("POST", "git/trees?x=1".into()),
            ("get", "git/ref/heads/main".into()),
        ];
        for (method, path) in cases {
            assert!(
                check_api_call(method, path, "main", None).is_err(),
                "{} {:?} should be refused",
                method,
                path
            );
        }
    }

    #[test]
    fn never_force_pushes() {
        let forced = json!({ "sha": SHA, "force": true });
        let plain = json!({ "sha": SHA, "force": false });
        let err = check_api_call("PATCH", "git/refs/heads/main", "main", Some(&forced)).unwrap_err();
        assert!(err.contains("force"), "{err}");
        assert!(check_api_call("PATCH", "git/refs/heads/main", "main", Some(&plain)).is_ok());
        // Not through a value that merely is not the boolean `true` either
        for sneaky in [json!("true"), json!(1), json!("yes"), json!(null)] {
            let body = json!({ "sha": SHA, "force": sneaky });
            assert!(check_api_call("PATCH", "git/refs/heads/main", "main", Some(&body)).is_err(), "{}", body);
        }
        // A branch update names a commit and nothing else
        for body in [json!({ "force": false }), json!({ "sha": "main" }), json!({ "sha": SHA, "x": 1 })] {
            assert!(check_api_call("PATCH", "git/refs/heads/main", "main", Some(&body)).is_err(), "{}", body);
        }
        assert!(check_api_call("PATCH", "git/refs/heads/main", "main", None).is_err());
    }

    #[test]
    fn the_set_up_commit_only_goes_to_the_connected_branch() {
        let content = "KiAtdGV4dAo="; // "* -text\n"
        let here = json!({ "message": "m", "content": content, "branch": "main" });
        let elsewhere = json!({ "message": "m", "content": content, "branch": "gh-pages" });
        let no_branch = json!({ "message": "m", "content": content });
        // Replacing an existing file needs its SHA: sync never sends one
        let replace = json!({ "message": "m", "content": content, "branch": "main", "sha": SHA });
        let other_content = json!({ "message": "m", "content": "Ki5tZCBmaWx0ZXI9eAo=", "branch": "main" });
        assert!(check_api_call("PUT", "contents/.gitattributes", "main", Some(&here)).is_ok());
        for body in [elsewhere, no_branch, replace, other_content] {
            assert!(check_api_call("PUT", "contents/.gitattributes", "main", Some(&body)).is_err(), "{}", body);
        }
        assert!(check_api_call("PUT", "contents/.gitattributes", "main", None).is_err());
    }

    #[test]
    fn a_read_never_carries_a_body() {
        let body = json!({ "anything": true });
        assert!(check_api_call("GET", "git/ref/heads/main", "main", Some(&body)).is_err());
    }

    // ---- Session: writes must follow from what GitHub answered in this run

    const HEAD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const HEAD_TREE: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const NEW_TREE: &str = "cccccccccccccccccccccccccccccccccccccccc";
    const NEW_COMMIT: &str = "dddddddddddddddddddddddddddddddddddddddd";
    const OLD_TREE: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const OLD_COMMIT: &str = "ffffffffffffffffffffffffffffffffffffffff";

    fn answer(status: u16, body: Value, etag: Option<&str>) -> ApiResponse {
        ApiResponse { status, body: body.to_string(), etag: etag.map(str::to_string), retry_after: None }
    }

    /// Run one call through the session the way `github_api` does, with a canned answer.
    fn call(
        session: &mut Session,
        method: &str,
        path: &str,
        body: Option<Value>,
        response: ApiResponse,
    ) -> Result<(), String> {
        let checked = session.check(method, path, "main", body.as_ref(), None)?;
        session.learn(method, path, body.as_ref(), &response, &checked);
        Ok(())
    }

    /// A session that has read the branch and listed its head, like the start of every pass.
    fn session_at_head() -> Session {
        let mut session = Session::default();
        let head = json!({ "ref": "refs/heads/main", "object": { "type": "commit", "sha": HEAD } });
        call(&mut session, "GET", "git/ref/heads/main", None, answer(200, head, Some("W/\"1\""))).unwrap();
        let listing = json!({ "sha": HEAD_TREE, "tree": [], "truncated": false });
        call(&mut session, "GET", &format!("git/trees/{HEAD}?recursive=1"), None, answer(200, listing, None))
            .unwrap();
        session
    }

    fn new_tree_on(base: &str) -> Value {
        json!({ "base_tree": base, "tree": [file("inbox/Groceries.md")] })
    }

    #[test]
    fn a_whole_sync_pass_goes_through() {
        let mut session = session_at_head();
        call(&mut session, "GET", &format!("commits?sha={HEAD}&per_page=100&page=1"), None, answer(200, json!([]), None))
            .unwrap();
        call(&mut session, "POST", "git/trees", Some(new_tree_on(HEAD_TREE)), answer(201, json!({ "sha": NEW_TREE }), None))
            .unwrap();
        // The engine lists the tree it made, to check GitHub stored the notes exactly
        call(&mut session, "GET", &format!("git/trees/{NEW_TREE}?recursive=1"), None, answer(200, json!({ "sha": NEW_TREE }), None))
            .unwrap();
        let commit = json!({ "message": "Sync from iPhone", "tree": NEW_TREE, "parents": [HEAD] });
        call(&mut session, "POST", "git/commits", Some(commit), answer(201, json!({ "sha": NEW_COMMIT }), None)).unwrap();
        let moved = json!({ "sha": NEW_COMMIT, "force": false });
        call(&mut session, "PATCH", "git/refs/heads/main", Some(moved), answer(200, json!({}), None)).unwrap();

        // The new commit is the head now: the next pass lists it and builds on its tree
        let listing = json!({ "sha": NEW_TREE });
        call(&mut session, "GET", &format!("git/trees/{NEW_COMMIT}?recursive=1"), None, answer(200, listing, None))
            .unwrap();
        assert!(session.check("POST", "git/trees", "main", Some(&new_tree_on(NEW_TREE)), None).is_ok());
    }

    #[test]
    fn once_the_branch_moves_nothing_can_be_built_on_the_old_head() {
        let mut session = session_at_head();
        call(&mut session, "POST", "git/trees", Some(new_tree_on(HEAD_TREE)), answer(201, json!({ "sha": NEW_TREE }), None))
            .unwrap();
        let commit = json!({ "message": "m", "tree": NEW_TREE, "parents": [HEAD] });
        call(&mut session, "POST", "git/commits", Some(commit.clone()), answer(201, json!({ "sha": NEW_COMMIT }), None))
            .unwrap();

        // Another device pushed: GitHub reports a different head
        let moved = json!({ "object": { "sha": OLD_COMMIT } });
        call(&mut session, "GET", "git/ref/heads/main", None, answer(200, moved, Some("W/\"2\""))).unwrap();

        let check = |method: &str, path: &str, body: Value| session.check(method, path, "main", Some(&body), None);
        // The old head's tree, the tree made on it, the commit made from it: all stale
        assert!(check("POST", "git/trees", new_tree_on(HEAD_TREE)).is_err());
        assert!(check("POST", "git/trees", new_tree_on(NEW_TREE)).is_err());
        assert!(check("POST", "git/commits", commit).is_err());
        assert!(check("POST", "git/commits", json!({ "message": "m", "tree": NEW_TREE, "parents": [OLD_COMMIT] })).is_err());
        assert!(check("PATCH", "git/refs/heads/main", json!({ "sha": NEW_COMMIT, "force": false })).is_err());
        assert!(session.check("GET", &format!("git/trees/{HEAD}?recursive=1"), "main", None, None).is_err());
        assert!(session.check("GET", &format!("git/trees/{NEW_TREE}?recursive=1"), "main", None, None).is_err());
        // The new head is what can be listed now
        assert!(session.check("GET", &format!("git/trees/{OLD_COMMIT}?recursive=1"), "main", None, None).is_ok());
    }

    #[test]
    fn a_tree_made_while_the_branch_moved_does_not_count_on_the_new_head() {
        // Two calls in flight: a tree is being created on the old head while
        // another call's answer reports a new one
        let mut session = session_at_head();
        let body = new_tree_on(HEAD_TREE);
        let checked = session.check("POST", "git/trees", "main", Some(&body), None).unwrap();

        let moved = json!({ "object": { "sha": OLD_COMMIT } });
        call(&mut session, "GET", "git/ref/heads/main", None, answer(200, moved, None)).unwrap();

        session.learn("POST", "git/trees", Some(&body), &answer(201, json!({ "sha": NEW_TREE }), None), &checked);
        let commit = json!({ "message": "m", "tree": NEW_TREE, "parents": [OLD_COMMIT] });
        assert!(session.check("POST", "git/commits", "main", Some(&commit), None).is_err());
    }

    #[test]
    fn history_can_only_be_compared_against_the_branch_head() {
        let session = session_at_head();
        let ok = |path: String| session.check("GET", &path, "main", None, None).is_ok();
        assert!(ok(format!("compare/{OLD_COMMIT}...{HEAD}?per_page=1")));
        assert!(!ok(format!("compare/{HEAD}...{OLD_COMMIT}?per_page=1")));
        assert!(!ok(format!("compare/{OLD_COMMIT}...{HEAD}")));
        assert!(!ok(format!("compare/{OLD_COMMIT}...{HEAD}?per_page=100")));
        assert!(!ok(format!("compare/main...{HEAD}?per_page=1")));
        assert!(!ok(format!("compare/{OLD_COMMIT}..{HEAD}?per_page=1")));
    }

    #[test]
    fn reading_the_same_head_again_keeps_the_pass_going() {
        let mut session = session_at_head();
        call(&mut session, "POST", "git/trees", Some(new_tree_on(HEAD_TREE)), answer(201, json!({ "sha": NEW_TREE }), None))
            .unwrap();
        // The branch is read again and has not moved
        let same = json!({ "object": { "sha": HEAD } });
        call(&mut session, "GET", "git/ref/heads/main", None, answer(200, same, Some("W/\"1\""))).unwrap();
        let commit = json!({ "message": "m", "tree": NEW_TREE, "parents": [HEAD] });
        assert!(session.check("POST", "git/commits", "main", Some(&commit), None).is_ok());
    }

    #[test]
    fn nothing_can_be_written_before_the_branch_has_been_read() {
        let session = Session::default();
        let check = |method: &str, path: &str, body: Value| session.check(method, path, "main", Some(&body), None);
        assert!(check("POST", "git/trees", new_tree_on(HEAD_TREE)).is_err());
        assert!(check("POST", "git/commits", json!({ "message": "m", "tree": NEW_TREE, "parents": [HEAD] })).is_err());
        assert!(check("PATCH", "git/refs/heads/main", json!({ "sha": NEW_COMMIT, "force": false })).is_err());
        assert!(session.check("GET", &format!("git/trees/{HEAD}?recursive=1"), "main", None, None).is_err());
        // Reading the branch is always the way in
        assert!(session.check("GET", "git/ref/heads/main", "main", None, None).is_ok());
    }

    #[test]
    fn an_old_state_of_the_repository_cannot_be_committed() {
        let mut session = session_at_head();
        // A tree and a commit that exist in the repository's history, but
        // that this run never got from the head or made itself
        let check = |session: &Session, method: &str, path: &str, body: Value| {
            session.check(method, path, "main", Some(&body), None)
        };
        assert!(session.check("GET", &format!("git/trees/{OLD_COMMIT}?recursive=1"), "main", None, None).is_err());
        assert!(check(&session, "POST", "git/trees", new_tree_on(OLD_TREE)).is_err());
        assert!(check(&session, "POST", "git/trees", json!({ "tree": [file("a.md")] })).is_err());
        let on_old_tree = json!({ "message": "m", "tree": OLD_TREE, "parents": [HEAD] });
        assert!(check(&session, "POST", "git/commits", on_old_tree).is_err());
        // Even the head's own tree is not "a tree sync made": a commit needs a checked one
        let on_head_tree = json!({ "message": "m", "tree": HEAD_TREE, "parents": [HEAD] });
        assert!(check(&session, "POST", "git/commits", on_head_tree).is_err());

        call(&mut session, "POST", "git/trees", Some(new_tree_on(HEAD_TREE)), answer(201, json!({ "sha": NEW_TREE }), None))
            .unwrap();
        let on_old_parent = json!({ "message": "m", "tree": NEW_TREE, "parents": [OLD_COMMIT] });
        assert!(check(&session, "POST", "git/commits", on_old_parent).is_err());
        // The branch cannot be pointed at a commit that was not made here
        assert!(check(&session, "PATCH", "git/refs/heads/main", json!({ "sha": OLD_COMMIT, "force": false })).is_err());
        assert!(check(&session, "PATCH", "git/refs/heads/main", json!({ "sha": HEAD, "force": false })).is_err());
        assert!(session.check("GET", &format!("commits?sha={OLD_COMMIT}&per_page=100&page=1"), "main", None, None).is_err());
    }

    #[test]
    fn a_refused_request_teaches_the_session_nothing() {
        let mut session = session_at_head();
        // GitHub said no: the tree does not count as made
        call(&mut session, "POST", "git/trees", Some(new_tree_on(HEAD_TREE)), answer(422, json!({ "sha": NEW_TREE }), None))
            .unwrap();
        let commit = json!({ "message": "m", "tree": NEW_TREE, "parents": [HEAD] });
        assert!(session.check("POST", "git/commits", "main", Some(&commit), None).is_err());
        // A branch update that was not a fast-forward does not become a head
        call(&mut session, "POST", "git/trees", Some(new_tree_on(HEAD_TREE)), answer(201, json!({ "sha": NEW_TREE }), None))
            .unwrap();
        call(&mut session, "POST", "git/commits", Some(commit), answer(201, json!({ "sha": NEW_COMMIT }), None)).unwrap();
        let moved = json!({ "sha": NEW_COMMIT, "force": false });
        call(&mut session, "PATCH", "git/refs/heads/main", Some(moved), answer(422, json!({}), None)).unwrap();
        assert!(session.check("GET", &format!("git/trees/{NEW_COMMIT}?recursive=1"), "main", None, None).is_err());
    }

    #[test]
    fn an_etag_is_only_sent_when_this_run_knows_the_head_it_stands_for() {
        let mut session = Session::default();
        // From a state file written by an earlier run: this run does not know that head yet
        let sent = |session: &Session, etag: &str| {
            session.check("GET", "git/ref/heads/main", "main", None, Some(etag)).unwrap().etag
        };
        assert_eq!(sent(&session, "W/\"old\""), None);

        let head = json!({ "object": { "sha": HEAD } });
        call(&mut session, "GET", "git/ref/heads/main", None, answer(200, head, Some("W/\"1\""))).unwrap();
        assert_eq!(sent(&session, "W/\"1\""), Some("W/\"1\"".to_string()));
        assert_eq!(sent(&session, "W/\"other\""), None);
    }

    #[test]
    fn the_set_up_commit_becomes_a_known_head() {
        let mut session = Session::default();
        let seed = json!({ "message": "Set up notes sync", "content": "KiAtdGV4dAo=", "branch": "main" });
        let made = json!({ "content": { "path": ".gitattributes" }, "commit": { "sha": HEAD } });
        call(&mut session, "PUT", "contents/.gitattributes", Some(seed), answer(201, made, None)).unwrap();
        assert!(session.check("GET", &format!("git/trees/{HEAD}?recursive=1"), "main", None, None).is_ok());
    }

    #[test]
    fn works_with_a_branch_that_has_a_slash() {
        assert!(check_api_call("GET", "git/ref/heads/notes/phone", "notes/phone", None).is_ok());
        assert!(check_api_call("GET", "git/ref/heads/notes", "notes/phone", None).is_err());
    }

    #[test]
    fn header_values_cannot_carry_a_line_break() {
        assert!(is_safe_header_value("W/\"abc123\""));
        assert!(!is_safe_header_value("W/\"abc\"\r\nAuthorization: Bearer stolen"));
        assert!(!is_safe_header_value("tab\there"));
        assert!(!is_safe_header_value(""));
    }

    #[test]
    fn tokens_are_printable_and_unbroken() {
        assert!(is_plausible_token("github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz"));
        assert!(!is_plausible_token("short"));
        assert!(!is_plausible_token("has a space in the middle of it"));
        assert!(!is_plausible_token("line\nbreak-in-the-token-value"));
    }

    #[test]
    fn urls_stay_on_the_api_host_and_in_the_repo() {
        assert_eq!(
            repo_url("paperhurts", "dm-notes", "git/ref/heads/main"),
            "https://api.github.com/repos/paperhurts/dm-notes/git/ref/heads/main"
        );
        assert_eq!(repo_url("paperhurts", "dm-notes", ""), "https://api.github.com/repos/paperhurts/dm-notes");
    }
}
