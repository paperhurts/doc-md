/**
 * Saving pictures into the open vault from the phone shell: a pasted image
 * as it comes, and a photo from the camera or the library (#75) after it has
 * been shrunk and stripped of its metadata (services/photos.ts).
 */
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { savePastedImage } from "../services/images";
import { preparePhoto, photoFileName, stripPngMetadata, PhotoError } from "../services/photos";
import { attachmentDirAsOnDisk, childNames } from "../services/vaultTree";
import { joinPath } from "../services/paths";

/**
 * Save an image into the vault's attachment folder and return the markdown
 * that shows it. The folder is spelled as the disk spells it, and the file
 * never takes a name that is already there. Rejects, with nothing written,
 * if the image cannot be saved.
 */
export async function saveToAttachments(blob: Blob, name?: string): Promise<string> {
  const vault = vaultStore.vault;
  if (!vault) throw new Error("No notes folder is open");
  const dir = attachmentDirAsOnDisk(vaultStore.tree, settingsStore.settings.attachmentFolder);
  const taken = childNames(vaultStore.tree, vault.path, joinPath(vault.path, ...dir.split("/")));
  const { markdown } = await savePastedImage(blob, vault.path, dir, new Date(), { name, taken });
  // The next picture has to see this one, and the home grid shows it
  await vaultStore.refreshTree();
  return markdown;
}

/**
 * Turn a picked file into a small JPEG without metadata, save it, and return
 * the markdown that shows it. Rejects with a PhotoError when the file cannot
 * be used; nothing is written then.
 */
export async function savePhoto(file: Blob): Promise<string> {
  return saveToAttachments(await preparePhoto(file), photoFileName());
}

/** The formats a camera or a photo library hands out. They carry EXIF: the place, the time, the device. */
const CAMERA_TYPES = new Set([
  "image/jpeg",
  "image/heic",
  "image/heif",
  "image/webp",
  "image/avif",
  "image/tiff",
]);

/**
 * Save a pasted image. A pasted photo must not be a way around what the
 * photo button does, so:
 * - a camera format goes through the same shrink-and-re-encode as a photo;
 * - a PNG keeps its pixels and loses its metadata chunks (a screenshot stays
 *   sharp);
 * - anything else (a GIF, an SVG) is saved as it comes.
 * Rejects with a PhotoError, and writes nothing, when a picture of the first
 * two kinds cannot be made safe.
 */
export async function savePastedPicture(blob: Blob): Promise<string> {
  if (CAMERA_TYPES.has(blob.type)) return saveToAttachments(await preparePhoto(blob));
  if (blob.type === "image/png") {
    let stripped: Uint8Array<ArrayBuffer>;
    try {
      stripped = stripPngMetadata(new Uint8Array(await blob.arrayBuffer()));
    } catch (cause) {
      throw new PhotoError("unreadable", { cause });
    }
    return saveToAttachments(new Blob([stripped], { type: "image/png" }));
  }
  return saveToAttachments(blob);
}

/** What to tell the person when `savePhoto` or `savePastedPicture` rejects. */
export function photoFailureMessage(error: unknown): string {
  return error instanceof PhotoError
    ? error.message
    : "The photo could not be saved, so nothing was changed. Try again.";
}
