import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  imageFileName,
  extForMime,
  markdownImageLink,
  savePastedImage,
  resolveImageSrc,
} from "./images";
import { renderMarkdown } from "../editor/markdown";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "./mock";
import tauriConfig from "../../../src-tauri/tauri.conf.json";

describe("image paste", () => {
  beforeEach(() => resetMock());

  it("generates timestamped filenames", () => {
    const d = new Date(2026, 6, 17, 9, 5, 3, 42);
    expect(imageFileName(d)).toBe("pasted-20260717-090503-042.png");
  });

  it("supports a custom filename prefix", () => {
    const d = new Date(2026, 6, 17, 9, 5, 3, 42);
    expect(imageFileName(d, "png", "screenshot-")).toBe("screenshot-20260717-090503-042.png");
  });

  it("maps mime types to extensions", () => {
    expect(extForMime("image/png")).toBe("png");
    expect(extForMime("image/jpeg")).toBe("jpg");
    expect(extForMime("image/unknown")).toBe("png");
  });

  it("builds encoded markdown links", () => {
    expect(markdownImageLink("attachments/a b.png")).toBe("![](attachments/a%20b.png)");
    expect(markdownImageLink("attachments\\img.png")).toBe("![](attachments/img.png)");
  });

  it("saves a pasted blob into the vault attachments folder", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const now = new Date(2026, 6, 17, 10, 0, 0, 0);
    const { relPath, markdown } = await savePastedImage(
      blob,
      MOCK_VAULT_PATH,
      "attachments",
      now,
    );
    expect(relPath).toBe("attachments/pasted-20260717-100000-000.png");
    expect(markdown).toBe("![](attachments/pasted-20260717-100000-000.png)");
    const stored = mockBackend.getBinaryFile(
      `${MOCK_VAULT_PATH}\\attachments\\pasted-20260717-100000-000.png`,
    );
    expect(stored).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("saves under a given file name (a photo, #75)", async () => {
    const blob = new Blob([new Uint8Array([4, 5])], { type: "image/jpeg" });
    const { relPath, markdown } = await savePastedImage(blob, MOCK_VAULT_PATH, "attachments", new Date(), {
      name: "photo-20261222-090503-042.jpg",
    });
    expect(relPath).toBe("attachments/photo-20261222-090503-042.jpg");
    expect(markdown).toBe("![](attachments/photo-20261222-090503-042.jpg)");
    expect(
      mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\photo-20261222-090503-042.jpg`),
    ).toEqual(new Uint8Array([4, 5]));
  });

  it("never takes a name the folder already has, whatever its capitals", async () => {
    const first = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    const second = new Blob([new Uint8Array([2])], { type: "image/jpeg" });
    const name = "photo-20261222-090503-042.jpg";
    await savePastedImage(first, MOCK_VAULT_PATH, "attachments", new Date(), { name });

    const { relPath, markdown } = await savePastedImage(second, MOCK_VAULT_PATH, "attachments", new Date(), {
      name,
      taken: ["PHOTO-20261222-090503-042.JPG", "other.png"],
    });

    expect(relPath).toBe("attachments/photo-20261222-090503-042 2.jpg");
    expect(markdown).toBe("![](attachments/photo-20261222-090503-042%202.jpg)");
    // The first picture is still the first picture
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(
      new Uint8Array([1]),
    );
    expect(
      mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\photo-20261222-090503-042 2.jpg`),
    ).toEqual(new Uint8Array([2]));
  });

  it("checks a pasted image's own name against the folder too", async () => {
    const blob = new Blob([new Uint8Array([1])], { type: "image/png" });
    const now = new Date(2026, 6, 17, 10, 0, 0, 0);
    const { relPath } = await savePastedImage(blob, MOCK_VAULT_PATH, "attachments", now, {
      taken: ["pasted-20260717-100000-000.png"],
    });
    expect(relPath).toBe("attachments/pasted-20260717-100000-000 2.png");
  });

  it("passes absolute URLs through unchanged", () => {
    expect(resolveImageSrc("https://x.com/a.png", MOCK_VAULT_PATH)).toBe("https://x.com/a.png");
    expect(resolveImageSrc("data:image/png;base64,AAA", MOCK_VAULT_PATH)).toBe(
      "data:image/png;base64,AAA",
    );
  });

  it("resolves vault-relative paths to blob URLs in mock mode", async () => {
    const blob = new Blob([new Uint8Array([9])], { type: "image/png" });
    const now = new Date(2026, 6, 17, 11, 0, 0, 0);
    const { relPath } = await savePastedImage(blob, MOCK_VAULT_PATH, "attachments", now);

    const createObjectURL = vi.fn(() => "blob:mock-url-1");
    vi.stubGlobal("URL", Object.assign(Object.create(URL), URL, { createObjectURL }));
    try {
      const url = resolveImageSrc(relPath, MOCK_VAULT_PATH);
      expect(url).toBe("blob:mock-url-1");
      // cached on second call — no new object URL
      resolveImageSrc(relPath, MOCK_VAULT_PATH);
      expect(createObjectURL).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects unsafe URL schemes and asset.localhost", () => {
    expect(resolveImageSrc("file:///C:/Windows/secret.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("asset://localhost/C%3A/secret.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("https://asset.localhost/C%3A/secret.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("http://asset.localhost/C%3A/secret.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("javascript:alert(1)", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("data:text/html,<script>", MOCK_VAULT_PATH)).toBeNull();
  });

  it("rejects path traversal and absolute paths", () => {
    expect(resolveImageSrc("../outside.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("attachments/../../outside.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("..%2Foutside.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("/etc/passwd", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("\\\\server\\share\\x.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("C:/Windows/secret.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("./x.png", MOCK_VAULT_PATH)).toBeNull();
  });

  it("returns null for unresolvable relative paths", () => {
    expect(resolveImageSrc("attachments/missing.png", MOCK_VAULT_PATH)).toBeNull();
    expect(resolveImageSrc("a.png", "")).toBeNull();
  });

  it("renderMarkdown rewrites image srcs via resolveImage", () => {
    const html = renderMarkdown("![alt](attachments/x.png)", {
      resolveImage: (src) => `asset://resolved/${src}`,
    });
    expect(html).toContain('src="asset://resolved/attachments/x.png"');
    expect(html).toContain('alt="alt"');
  });

  it("renderMarkdown leaves srcs alone when resolver returns null", () => {
    const html = renderMarkdown("![](attachments/x.png)", {
      resolveImage: () => null,
    });
    expect(html).toContain('src="attachments/x.png"');
  });
});

// Nothing else notices when these two go apart: the tests run without a web
// view, and there a blocked picture is only an empty place (#282)
describe("the app's own rules let the pictures of the vault through", () => {
  const { csp, ...security } = tauriConfig.app.security;
  const allowed = csp.split(";").map((rule) => rule.trim().split(/\s+/)).find(([name]) => name === "img-src") ?? [];

  it("on macOS and iOS, where Tauri serves them from asset://localhost", () => {
    expect(allowed).toContain("asset:");
  });

  it("on Windows, where Tauri serves them from http://asset.localhost", () => {
    // With this setting it would be https, there and in the rule
    expect(JSON.stringify([security, tauriConfig.app.windows])).not.toContain("useHttpsScheme");
    expect(allowed).toContain("http://asset.localhost");
  });

  it("and no pictures from the internet by plain http", () => {
    expect(allowed).not.toContain("http:");
    expect(allowed).not.toContain("*");
  });
});
