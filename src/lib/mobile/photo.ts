/**
 * Saving pictures into the open vault from the phone shell: a pasted image
 * as it comes, and a photo from the camera or the library (#75) after it has
 * been shrunk and stripped of its metadata (services/photos.ts).
 */
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { savePastedImage } from "../services/images";
import { preparePhoto, photoFileName, makePictureSafe, PhotoError } from "../services/photos";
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

/**
 * Save a pasted image, after it has been made safe to keep
 * (`makePictureSafe`: by the file's bytes, never by the type it claims).
 * Rejects with a PhotoError, and writes nothing, when it cannot be.
 */
export async function savePastedPicture(blob: Blob): Promise<string> {
  return saveToAttachments((await makePictureSafe(blob)).blob);
}

/** What to tell the person when `savePhoto` or `savePastedPicture` rejects. */
export function photoFailureMessage(error: unknown): string {
  return error instanceof PhotoError
    ? error.message
    : "The photo could not be saved, so nothing was changed. Try again.";
}
