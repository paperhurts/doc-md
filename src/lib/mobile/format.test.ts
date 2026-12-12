import { describe, it, expect } from "vitest";
import { editedLabel } from "./format";

const now = new Date(2026, 11, 9, 21, 54);
const at = (y: number, m: number, d: number, h = 15, min = 42) => new Date(y, m, d, h, min).getTime();

describe("editedLabel", () => {
  it("shows the time for today", () => {
    expect(editedLabel(at(2026, 11, 9), now, "en-US")).toBe("Edited 3:42 PM");
    expect(editedLabel(at(2026, 11, 9, 0, 5), now, "en-US")).toBe("Edited 12:05 AM");
  });

  it("says yesterday, even when that is less than 24 hours ago", () => {
    expect(editedLabel(at(2026, 11, 8, 23, 30), now, "en-US")).toBe("Edited yesterday, 11:30 PM");
  });

  it("shows the date for older notes, with the year when it differs", () => {
    expect(editedLabel(at(2026, 11, 3), now, "en-US")).toBe("Edited Dec 3");
    expect(editedLabel(at(2025, 6, 4), now, "en-US")).toBe("Edited Jul 4, 2025");
  });

  it("a clock a little ahead still reads as today", () => {
    expect(editedLabel(at(2026, 11, 9, 22, 0), now, "en-US")).toBe("Edited 10:00 PM");
  });

  it("is empty when the time is unknown", () => {
    expect(editedLabel(0, now)).toBe("");
  });
});
