/**
 * Daily-note date and template variables (#96).
 *
 * "Today" must be the date on the user's calendar, not the UTC date. Each case
 * pins both the time zone (the TZ environment variable, which Node re-reads
 * whenever it is assigned) and the instant (a faked clock), so the result does
 * not depend on the machine or on the moment the suite runs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyTemplate,
  DAILY_NOTE_TEMPLATE,
  getDailyNotePath,
  getTemplateVars,
} from "./templates";

/**
 * Pin the time zone and the clock.
 * `offsetMinutes` is what `Date#getTimezoneOffset()` must report in that zone
 * at that instant (positive = behind UTC). Asserting it proves the TZ change
 * really took effect; without that, a platform that ignored it would let these
 * tests pass or fail on the machine's own zone.
 */
function pinClock(timeZone: string, utcInstant: string, offsetMinutes: number) {
  vi.stubEnv("TZ", timeZone);
  vi.useFakeTimers({ toFake: ["Date"] }); // only the clock; real timers stay real
  vi.setSystemTime(new Date(utcInstant));
  expect(new Date().getTimezoneOffset()).toBe(offsetMinutes);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs(); // back to the machine's own time zone
});

/** Each case: a local wall-clock moment whose UTC date is a different day. */
const CASES = [
  {
    name: "23:30 in New York (behind UTC; UTC is already tomorrow)",
    timeZone: "America/New_York",
    utcInstant: "2026-12-10T04:30:00Z",
    offsetMinutes: 300,
    local: { date: "2026-12-09", time: "23:30", year: "2026", month: "12", day: "09" },
  },
  {
    name: "00:30 in Tokyo (ahead of UTC; UTC is still yesterday)",
    timeZone: "Asia/Tokyo",
    utcInstant: "2026-12-09T15:30:00Z",
    offsetMinutes: -540,
    local: { date: "2026-12-10", time: "00:30", year: "2026", month: "12", day: "10" },
  },
  {
    name: "23:30 on New Year's Eve in Los Angeles (UTC is already next year)",
    timeZone: "America/Los_Angeles",
    utcInstant: "2027-01-01T07:30:00Z",
    offsetMinutes: 480,
    local: { date: "2026-12-31", time: "23:30", year: "2026", month: "12", day: "31" },
  },
  {
    name: "00:05 on a single-digit day in Berlin summer time (zero-padded)",
    timeZone: "Europe/Berlin",
    utcInstant: "2026-07-04T22:05:00Z",
    offsetMinutes: -120,
    local: { date: "2026-07-05", time: "00:05", year: "2026", month: "07", day: "05" },
  },
] as const;

describe.each(CASES)("local date at $name", ({ timeZone, utcInstant, offsetMinutes, local }) => {
  it("getDailyNotePath names the note after the local date", () => {
    pinClock(timeZone, utcInstant, offsetMinutes);

    expect(getDailyNotePath("/vault", "daily")).toEqual({
      filePath: `/vault/daily/${local.date}.md`,
      fileName: `${local.date}.md`,
      title: local.date,
    });
  });

  it("getTemplateVars gives the local date and time", () => {
    pinClock(timeZone, utcInstant, offsetMinutes);

    expect(getTemplateVars("My note")).toEqual({
      title: "My note",
      date: local.date,
      time: local.time,
      datetime: `${local.date} ${local.time}`,
      year: local.year,
      month: local.month,
      day: local.day,
    });
  });

  it("{{date}}, {{datetime}}, {{year}}, {{month}} and {{day}} agree with each other", () => {
    pinClock(timeZone, utcInstant, offsetMinutes);

    const vars = getTemplateVars("My note");
    expect(vars.date).toBe(`${vars.year}-${vars.month}-${vars.day}`);
    expect(vars.datetime).toBe(`${vars.date} ${vars.time}`);
  });

  it("the daily note's heading matches its file name", () => {
    pinClock(timeZone, utcInstant, offsetMinutes);

    const { title } = getDailyNotePath("/vault");
    const content = applyTemplate(DAILY_NOTE_TEMPLATE, getTemplateVars(title));
    expect(content.startsWith(`# ${local.date}\n`)).toBe(true);
  });
});

describe("getDailyNotePath", () => {
  it("keeps a Windows vault's backslash separator", () => {
    pinClock("America/New_York", "2026-12-10T04:30:00Z", 300);

    expect(getDailyNotePath("C:\\vault", "journal").filePath).toBe(
      "C:\\vault\\journal\\2026-12-09.md",
    );
  });
});
