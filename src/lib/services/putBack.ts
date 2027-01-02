/**
 * The notes that were put back from Recently deleted and that no sync pass
 * has settled yet (#174).
 *
 * Why sync has to know: a pass that pushed the delete may have been cut off
 * before it could record that (the connection dropped, the app was closed).
 * Its records then still say "both sides have this note", the note is here
 * again, and the repository has none. That looks exactly like a note that
 * another device deleted, and sync would delete it here for good, out of
 * reach of Recently deleted. A note on this list is sent instead.
 *
 * A path leaves the list when a pass has seen both sides agree on it and has
 * recorded that (`putBackSettled`): each path by itself, so one file that can
 * never be synced does not hold the others here. From then on, a delete on
 * another device counts again.
 */
import { rememberedPaths } from "./rememberedPaths";

export const putBack = rememberedPaths("doc-md-put-back");
