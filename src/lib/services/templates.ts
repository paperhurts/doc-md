/**
 * Daily notes and template engine.
 */
import { joinPath } from "./paths";

/** Replace template variables in content. */
export function applyTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? `{{${key}}}`);
}

/**
 * Format a date as YYYY-MM-DD in the user's own time zone.
 *
 * Deliberately not `toISOString()`: that is always UTC, so in the evening west
 * of UTC (and in the early morning east of it) it names a different day than
 * the one on the user's calendar. That made "today's" daily note tomorrow's
 * for US users from early evening on (#96).
 */
export function formatLocalDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Get standard template variables for the current moment, in local time. */
export function getTemplateVars(title: string): Record<string, string> {
  const now = new Date();
  // Every date variable is cut from the one local date string, so {{date}},
  // {{datetime}}, {{year}}, {{month}} and {{day}} cannot disagree.
  const date = formatLocalDate(now);
  const [year, month, day] = date.split("-");
  const time = now.toTimeString().split(" ")[0].slice(0, 5);
  return { date, time, title, datetime: `${date} ${time}`, year, month, day };
}

/**
 * Get today's daily note filename ("today" being the user's local date).
 * `folder` is what stands in Settings, with either slash, more of them than
 * needed, or empty for the vault itself (#206).
 */
export function getDailyNotePath(vaultPath: string, folder = "daily"): {
  filePath: string;
  fileName: string;
  title: string;
} {
  const dateStr = formatLocalDate(new Date());
  const fileName = `${dateStr}.md`;
  const filePath = joinPath(vaultPath, ...folder.split(/[/\\]/).filter(Boolean), fileName);
  return { filePath, fileName, title: dateStr };
}

/** Default daily note template. */
export const DAILY_NOTE_TEMPLATE = `# {{date}}

## Tasks
- [ ]

## Notes

`;

/** Default new note template. */
export const NEW_NOTE_TEMPLATE = `# {{title}}

`;
