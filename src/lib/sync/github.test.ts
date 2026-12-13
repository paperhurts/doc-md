import { describe, it, expect } from "vitest";
import { FakeGitHub } from "./fakeGitHub";
import {
  GitHubError,
  buildCommitMessage,
  getRef,
  isRateLimit,
  parseCommitMessage,
  seedRepo,
  toError,
  updateRef,
} from "./github";
import { MemoryVault } from "./testHost";
import type { ApiResponse } from "./types";

const res = (status: number, message = "", retryAfter: number | null = null): ApiResponse => ({
  status,
  body: message ? JSON.stringify({ message }) : "",
  retryAfter,
});

describe("commit messages", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";

  it("round-trips the device and each file's edit time and version", () => {
    const message = buildCommitMessage(
      "iPhone",
      new Map([
        ["inbox/Groceries.md", { time: 1_796_990_400_000, sha }],
        ['odd "name".md', { time: 5, sha }],
      ]),
    );
    expect(message.split("\n")[0]).toBe("Sync from iPhone");
    const parsed = parseCommitMessage(message);
    expect(parsed.device).toBe("iPhone");
    expect(Object.fromEntries(parsed.stamps)).toEqual({
      "inbox/Groceries.md": { time: 1_796_990_400_000, sha: "0123456789" },
      'odd "name".md': { time: 5, sha: "0123456789" },
    });
  });

  it("is only a subject line when nothing was written (a commit of deletes)", () => {
    expect(buildCommitMessage("Mac", new Map())).toBe("Sync from Mac");
  });

  it("keeps the subject on one line whatever the device is called", () => {
    expect(buildCommitMessage("Sid's\niPhone ", new Map()).split("\n")).toEqual(["Sync from Sid's iPhone"]);
    expect(buildCommitMessage("  ", new Map())).toBe("Sync from doc-md");
  });

  it("reads nothing from commits it did not write", () => {
    for (const message of [
      "Update README.md",
      "",
      "Sync from Mac\n\ndoc-md-times: not json",
      'Sync from Mac\n\ndoc-md-times: ["a list"]',
      'Sync from Mac\n\ndoc-md-times: {"a.md": 12345}',
      'Sync from Mac\n\ndoc-md-times: {"a.md": ["soon", "abc123"]}',
      'Sync from Mac\n\ndoc-md-times: {"a.md": [12345, "not-hex!"]}',
      'Sync from Mac\n\ndoc-md-times: {"a.md": [-5, "abcdef12"]}',
    ]) {
      expect(parseCommitMessage(message).stamps.size, message).toBe(0);
    }
    expect(parseCommitMessage("Update README.md").device).toBeNull();
    expect(parseCommitMessage("Sync from Mac\n\ndoc-md-times: not json").device).toBe("Mac");
  });
});

describe("telling GitHub's refusals apart", () => {
  it("knows a rate limit from a refused token", () => {
    expect(isRateLimit(res(429))).toBe(true);
    expect(isRateLimit(res(403, "You have exceeded a secondary rate limit."))).toBe(true);
    expect(isRateLimit(res(403, "API rate limit exceeded for user ID 1."))).toBe(true);
    expect(isRateLimit(res(403, "", 60))).toBe(true);
    expect(isRateLimit(res(403, "Resource not accessible by personal access token"))).toBe(false);
    expect(isRateLimit(res(404, "Not Found"))).toBe(false);
  });

  it("turns responses into errors the status row can show", () => {
    expect(toError(res(401, "Bad credentials"), "read the branch").kind).toBe("auth");
    expect(toError(res(403, "Resource not accessible by personal access token"), "write files").kind).toBe(
      "auth",
    );
    const limited = toError(res(403, "You have exceeded a secondary rate limit.", 42), "write files");
    expect(limited.kind).toBe("rate-limited");
    expect(limited.retryAfter).toBe(42);
    const server = toError(res(502), "read the branch");
    expect(server.kind).toBe("http");
    expect(server.message).toContain("502");
  });

  it("copes with an error body that is not JSON", () => {
    const error = toError({ status: 500, body: "<html>oops</html>" }, "read the branch");
    expect(error).toBeInstanceOf(GitHubError);
    expect(error.message).not.toContain("<html>");
  });
});

describe("refs against the fake GitHub", () => {
  it("an empty repository reads as empty, and can be given its first commit", async () => {
    const github = new FakeGitHub();
    const host = new MemoryVault(github);
    expect(await getRef(host, "main", null)).toEqual({ kind: "empty" });

    await seedRepo(host, "main");

    const ref = await getRef(host, "main", null);
    expect(ref.kind).toBe("head");
    expect(github.text(".gitattributes")).toBe("* -text\n");
    // Setting up twice is harmless
    await seedRepo(host, "main");
    expect(github.log()).toHaveLength(1);
  });

  it("an unchanged head answers 'unchanged' to its own ETag", async () => {
    const github = new FakeGitHub();
    const host = new MemoryVault(github);
    github.commitFiles({ "a.md": "alpha\n" });
    const first = await getRef(host, "main", null);
    if (first.kind !== "head") throw new Error("expected a head");
    expect(await getRef(host, "main", first.etag)).toEqual({ kind: "unchanged" });

    github.commitFiles({ "a.md": "changed\n" });
    expect((await getRef(host, "main", first.etag)).kind).toBe("head");
  });

  it("a missing branch in a repo with commits reads as empty", async () => {
    const github = new FakeGitHub();
    github.commitFiles({ "a.md": "alpha\n" });
    expect(await getRef(new MemoryVault(github), "notes", null)).toEqual({ kind: "empty" });
  });

  it("refuses to move the branch backwards or sideways", async () => {
    const github = new FakeGitHub();
    const host = new MemoryVault(github);
    const first = github.commitFiles({ "a.md": "one\n" });
    github.commitFiles({ "a.md": "two\n" });
    expect(await updateRef(host, "main", first)).toBe(false);
    expect(github.text("a.md")).toBe("two\n");
  });
});
