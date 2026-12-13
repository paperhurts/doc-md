/**
 * Small display helpers for the phone shell.
 */

const DAY = 86_400_000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * "Edited 3:42 PM", "Edited yesterday, 3:42 PM", "Edited Dec 3" or
 * "Edited Dec 3, 2025" for a last-modified time. "" when the time is unknown
 * (a note that has not been saved yet).
 */
export function editedLabel(modified: number, now: Date = new Date(), locale?: string): string {
  if (!modified) return "";
  const when = new Date(modified);
  const time = when.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const days = Math.round((startOfDay(now) - startOfDay(when)) / DAY);
  if (days <= 0) return `Edited ${time}`;
  if (days === 1) return `Edited yesterday, ${time}`;
  const sameYear = when.getFullYear() === now.getFullYear();
  const date = when.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return `Edited ${date}`;
}
