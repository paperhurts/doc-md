/**
 * The files and folders that the user has deleted in doc-md, and that no sync
 * pass has dealt with yet (#188).
 *
 * Why sync has to know: when many files are missing it stops and asks whether
 * they were deleted, because another folder at the vault's path looks the
 * same. What was deleted here in the app has had its yes already.
 *
 * Only deletes. A file that was renamed or moved in doc-md is still in the
 * vault, and sync knows it by its text. If that is not there either, it is
 * missing like any other.
 *
 * A path leaves the list when a pass that began after the delete has ended
 * well. In a vault that does not sync, when the vault is opened.
 */
import { rememberedPaths } from "./rememberedPaths";

export const takenAway = rememberedPaths("doc-md-taken-away");
