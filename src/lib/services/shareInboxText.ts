/**
 * What the app says about shared items (#76): the line and the notice on the
 * home screen, and the rows in Settings → Shared items. Fixed phrases only; nothing that
 * was shared is ever quoted.
 */
import type { ShareProblem } from "./shareInbox";

const items = (count: number) => (count === 1 ? "1 shared item" : `${count} shared items`);

/**
 * The line on the home screen while shared items are being turned into
 * notes (#170); "" when none are on their way.
 */
export function shareIncomingText(count: number): string {
  return count > 0 ? `Adding ${items(count)}…` : "";
}

/**
 * The notice after a run that had to set items aside; "" when there is
 * nothing to say.
 */
export function shareNoticeText(setAside: number): string {
  if (setAside <= 0) return "";
  return `${items(setAside)} could not be turned into ${setAside === 1 ? "a note" : "notes"}. ${
    setAside === 1 ? "It is" : "They are"
  } kept on this phone.`;
}

/** Why an item was set aside, as the end of "A shared item …". */
export function shareProblemText(problem: ShareProblem): string {
  switch (problem) {
    case "unreadable":
      return "could not be read";
    case "version":
      return "was saved by a newer version of doc-md";
    case "empty":
      return "had nothing in it";
    case "missing-picture":
      return "is missing one of its pictures";
    case "too-large":
      return "is too large to read";
    case "picture":
      return "holds a picture doc-md could not read";
    case "stuck":
      return "stopped doc-md twice while its pictures were being read";
  }
}

/** Settings: how many items are set aside. */
export function setAsideRowText(count: number): string {
  return `${items(count)} could not be turned into ${count === 1 ? "a note" : "notes"}`;
}

/** Settings: how many items are still waiting in the inbox after a run. */
export function waitingRowText(count: number): string {
  return `${items(count)} waiting. doc-md tries again the next time it is opened.`;
}

/** The question before set-aside items are deleted for good. */
export function discardQuestion(count: number): string {
  return `Delete ${items(count)}? ${count === 1 ? "It was" : "They were"} never turned into ${
    count === 1 ? "a note" : "notes"
  }, and this cannot be undone.`;
}
