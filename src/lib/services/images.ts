/**
 * Pasted-image handling: save clipboard images into the vault's attachment
 * folder and resolve vault-relative image paths for rendering.
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { isTauri } from "./env";
import { mockBackend } from "./mock";
import { writeBinaryFile } from "./tauri";
import { uniqueFileName } from "./noteNames";

/** <prefix>YYYYMMDD-HHmmss-mmm.png (millisecond suffix avoids collisions). */
export function imageFileName(now: Date = new Date(), ext = "png", prefix = "pasted-"): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}` +
    `-${pad(now.getMilliseconds(), 3)}`;
  return `${prefix}${stamp}.${ext}`;
}

/** Extension for a clipboard MIME type (defaults to png). */
export function extForMime(mime: string): string {
  const map: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
    "image/bmp": "bmp",
  };
  return map[mime] ?? "png";
}

/** A vault-relative path as a markdown link target: `/`-separated, each part URL-encoded. */
export function encodeVaultPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
}

/** Markdown image link for a vault-relative path (spaces URL-encoded). */
export function markdownImageLink(relPath: string): string {
  return `![](${encodeVaultPath(relPath)})`;
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      resolve(dataUrl.slice(dataUrl.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export interface SaveImageOptions {
  /** File name to save under. Default: pasted-<time>.<ext for the blob's type>. */
  name?: string;
  /**
   * Names already in the folder. The file is saved under a name that differs
   * from all of them (capitals ignored), so it can never replace one.
   */
  taken?: Iterable<string>;
}

/**
 * Save an image blob (pasted, or a photo) into <vault>/<attachmentFolder>/
 * and return the markdown to insert at the cursor.
 */
export async function savePastedImage(
  blob: Blob,
  vaultPath: string,
  attachmentFolder: string,
  now: Date = new Date(),
  options: SaveImageOptions = {},
): Promise<{ relPath: string; markdown: string }> {
  let name = options.name ?? imageFileName(now, extForMime(blob.type));
  if (options.taken) {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    name = uniqueFileName(stem, dot > 0 ? name.slice(dot) : "", options.taken);
  }
  const relPath = `${attachmentFolder}/${name}`;
  const sep = vaultPath.includes("\\") ? "\\" : "/";
  const absPath = `${vaultPath}${sep}${attachmentFolder}${sep}${name}`;
  const base64 = await blobToBase64(blob);
  await writeBinaryFile(absPath, base64);
  return { relPath, markdown: markdownImageLink(relPath) };
}

// Object URLs for mock-mode images, keyed by absolute path
const mockUrlCache = new Map<string, string>();

/**
 * Resolve an image src from markdown to something the webview can display.
 * Only http(s) and data:image/ URLs pass through; vault-relative paths are
 * validated (no traversal, no absolute paths) and converted via the Tauri
 * asset protocol (or a blob URL in mock mode). Returns null otherwise.
 */
export function resolveImageSrc(src: string, vaultPath: string): string | null {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src)) {
    // Scheme allowlist: block file:, asset:, and the asset.localhost host so
    // notes can't address arbitrary disk paths directly
    if (/^https?:\/\/asset\.localhost/i.test(src)) return null;
    return /^(https?:|data:image\/)/i.test(src) ? src : null;
  }
  if (!vaultPath) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    return null;
  }
  // Reject absolute paths (/x, \x, C:...) and any traversal/empty component
  if (/^[/\\]/.test(decoded) || /^[a-zA-Z]:/.test(decoded)) return null;
  const parts = decoded.split(/[/\\]/);
  if (parts.some((p) => p === ".." || p === "." || p === "")) return null;
  const sep = vaultPath.includes("\\") ? "\\" : "/";
  const abs = `${vaultPath}${sep}${parts.join(sep)}`;

  if (isTauri()) {
    return convertFileSrc(abs);
  }

  const cached = mockUrlCache.get(abs);
  if (cached) return cached;
  const bin = mockBackend.getBinaryFile(abs);
  if (!bin || typeof URL.createObjectURL !== "function") return null;
  const url = URL.createObjectURL(new Blob([new Uint8Array(bin)]));
  mockUrlCache.set(abs, url);
  return url;
}
