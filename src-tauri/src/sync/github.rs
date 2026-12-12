//! HTTPS to the GitHub REST API for vault sync.
//!
//! This is the only place the token is put on the wire. The rules:
//! - the host is always `api.github.com`, over TLS, and redirects are not
//!   followed, so the token cannot be sent anywhere else;
//! - calls that come from the webview name a path *inside* the connected
//!   repository and must match one of the few shapes sync uses
//!   (`check_api_call`). The webview can never name another repository, a
//!   user endpoint, or anything else the token might open;
//! - a force push is refused here, whatever the caller asks.

use serde::Serialize;
use serde_json::Value;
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

/// Decide whether the webview may make this call. `path` is relative to the
/// connected repository (`git/ref/heads/main`); `branch` is the connected
/// branch. Anything not listed is refused.
pub fn check_api_call(
    method: &str,
    path: &str,
    branch: &str,
    body: Option<&Value>,
) -> Result<(), String> {
    let allowed = match method {
        "GET" => {
            path == format!("git/ref/heads/{}", branch)
                || path
                    .strip_prefix("git/trees/")
                    .and_then(|rest| rest.strip_suffix("?recursive=1"))
                    .is_some_and(is_sha)
                || path.strip_prefix("git/blobs/").is_some_and(is_sha)
                || path.strip_prefix("commits?").is_some_and(is_commits_query)
        }
        "POST" => path == "git/trees" || path == "git/commits",
        "PATCH" => {
            if path != format!("git/refs/heads/{}", branch) {
                false
            } else if body.and_then(|b| b.get("force")).and_then(Value::as_bool) == Some(true) {
                return Err("Sync never force-pushes.".to_string());
            } else {
                true
            }
        }
        // The first commit of an empty repository (see seedRepo in github.ts)
        "PUT" => {
            let other_branch = body
                .and_then(|b| b.get("branch"))
                .and_then(Value::as_str)
                .is_some_and(|b| b != branch);
            path == "contents/.gitattributes" && !other_branch
        }
        _ => false,
    };
    if allowed {
        Ok(())
    } else {
        Err(format!("Not a GitHub call sync makes: {} {}", method, path))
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

    #[test]
    fn allows_exactly_the_calls_sync_makes() {
        let ok = |method: &str, path: &str| check_api_call(method, path, "main", None).is_ok();
        assert!(ok("GET", "git/ref/heads/main"));
        assert!(ok("GET", &format!("git/trees/{SHA}?recursive=1")));
        assert!(ok("GET", &format!("git/blobs/{SHA}")));
        assert!(ok("GET", &format!("commits?sha={SHA}&per_page=100&page=3")));
        assert!(ok("POST", "git/trees"));
        assert!(ok("POST", "git/commits"));
        assert!(ok("PATCH", "git/refs/heads/main"));
        assert!(ok("PUT", "contents/.gitattributes"));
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
    }

    #[test]
    fn the_set_up_commit_only_goes_to_the_connected_branch() {
        let here = json!({ "message": "m", "content": "", "branch": "main" });
        let elsewhere = json!({ "message": "m", "content": "", "branch": "gh-pages" });
        assert!(check_api_call("PUT", "contents/.gitattributes", "main", Some(&here)).is_ok());
        assert!(check_api_call("PUT", "contents/.gitattributes", "main", Some(&elsewhere)).is_err());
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
