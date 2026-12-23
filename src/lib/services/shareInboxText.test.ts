/** The wording about shared items (#76). */
import { describe, expect, it } from "vitest";
import type { ShareProblem } from "./shareInbox";
import {
  discardQuestion,
  setAsideRowText,
  shareIncomingText,
  shareNoticeText,
  shareProblemText,
  waitingRowText,
} from "./shareInboxText";

describe("the notice", () => {
  it("says nothing when nothing was set aside", () => {
    expect(shareNoticeText(0)).toBe("");
  });

  it("counts one and several", () => {
    expect(shareNoticeText(1)).toBe("1 shared item could not be turned into a note. It is kept on this phone.");
    expect(shareNoticeText(3)).toBe("3 shared items could not be turned into notes. They are kept on this phone.");
  });
});

describe("the line while shares are being taken in (#170)", () => {
  it("says nothing when nothing is on its way", () => {
    expect(shareIncomingText(0)).toBe("");
    expect(shareIncomingText(-1)).toBe("");
  });

  it("counts one and several", () => {
    expect(shareIncomingText(1)).toBe("Adding 1 shared item…");
    expect(shareIncomingText(3)).toBe("Adding 3 shared items…");
  });
});

describe("Settings", () => {
  it("counts what was set aside and what is waiting", () => {
    expect(setAsideRowText(1)).toBe("1 shared item could not be turned into a note");
    expect(setAsideRowText(2)).toBe("2 shared items could not be turned into notes");
    expect(waitingRowText(1)).toBe("1 shared item waiting. doc-md tries again the next time it is opened.");
  });

  it("asks before deleting, and says it is for good", () => {
    expect(discardQuestion(1)).toBe(
      "Delete 1 shared item? It was never turned into a note, and this cannot be undone.",
    );
    expect(discardQuestion(4)).toBe(
      "Delete 4 shared items? They were never turned into notes, and this cannot be undone.",
    );
  });
});

describe("why an item was set aside", () => {
  it("has a phrase for every reason", () => {
    const problems: ShareProblem[] = [
      "unreadable",
      "version",
      "empty",
      "missing-picture",
      "too-large",
      "picture",
      "stuck",
    ];
    const phrases = problems.map(shareProblemText);
    expect(phrases.every((phrase) => phrase.length > 0)).toBe(true);
    expect(new Set(phrases).size).toBe(problems.length);
  });
});
