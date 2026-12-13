// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { saveSession, loadSession } from "./session";

const WIN = "C:\\demo-vault";

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("session", () => {
  it("returns null when nothing was recorded", () => {
    expect(loadSession(WIN)).toBeNull();
  });

  it("round-trips the open notes and the active one", () => {
    const session = {
      open: [`${WIN}\\Welcome.md`, `${WIN}\\inbox\\Milk.md`],
      active: `${WIN}\\inbox\\Milk.md`,
    };
    saveSession(WIN, session);
    expect(loadSession(WIN)).toEqual(session);
  });

  it("stores paths relative to the vault", () => {
    saveSession(WIN, { open: [`${WIN}\\inbox\\Milk.md`], active: null });
    expect(localStorage.getItem("doc-md-session")).toContain("inbox/Milk.md");
    expect(localStorage.getItem("doc-md-session")).not.toContain("demo-vault\\\\inbox");
  });

  it("keeps a separate list per desktop vault", () => {
    saveSession("/vault-a", { open: ["/vault-a/a.md"], active: "/vault-a/a.md" });
    saveSession("/vault-b", { open: ["/vault-b/b.md"], active: null });
    expect(loadSession("/vault-a")?.open).toEqual(["/vault-a/a.md"]);
    expect(loadSession("/vault-b")?.open).toEqual(["/vault-b/b.md"]);
  });

  it("on the phone, survives the vault moving with an app update", () => {
    window.history.replaceState(null, "", "/?mobile=1");
    const before = "/var/mobile/Containers/AAAA/Documents";
    const after = "/var/mobile/Containers/BBBB/Documents";
    saveSession(before, { open: [`${before}/inbox/Milk.md`], active: `${before}/inbox/Milk.md` });
    expect(loadSession(after)).toEqual({
      open: [`${after}/inbox/Milk.md`],
      active: `${after}/inbox/Milk.md`,
    });
  });

  it("drops paths that are not inside the vault", () => {
    saveSession("/vault", { open: ["/vault/a.md", "/elsewhere/b.md"], active: "/elsewhere/b.md" });
    expect(loadSession("/vault")).toEqual({ open: ["/vault/a.md"], active: null });
  });

  it("an empty session is recorded as empty, not as missing", () => {
    saveSession("/vault", { open: ["/vault/a.md"], active: "/vault/a.md" });
    saveSession("/vault", { open: [], active: null });
    expect(loadSession("/vault")).toEqual({ open: [], active: null });
  });

  it("ignores corrupted storage", () => {
    localStorage.setItem("doc-md-session", "{not json");
    expect(loadSession("/vault")).toBeNull();
    localStorage.setItem("doc-md-session", JSON.stringify({ "/vault": { open: "nope" } }));
    expect(loadSession("/vault")).toBeNull();
    // ...and can still save over it
    localStorage.setItem("doc-md-session", "[1,2,3]");
    saveSession("/vault", { open: ["/vault/a.md"], active: null });
    expect(loadSession("/vault")?.open).toEqual(["/vault/a.md"]);
  });
});
