/**
 * Wording for the Google Keep import (#74): what the preview says before
 * anything is written, and the report afterwards. Pure, so the sentences are
 * tested; the dialog only lays them out.
 */
import type { KeepReport, KeepScan } from "./keepImportRun";

const number = (n: number) => n.toLocaleString("en-US");

/** "1 note" / "27 notes". */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${number(n)} ${n === 1 ? one : many}`;
}

/** What an import of this folder would do, one sentence per line. */
export function describeScan(scan: KeepScan, noteDir: string, attachmentDir: string): string[] {
  const lines = [`${count(scan.notes.length, "note")} to import into ${noteDir}/.`];
  if (scan.attachments > 0) {
    const found = scan.attachments - scan.missingAttachments;
    let line = `${count(found, "attachment")} to copy into ${attachmentDir}/.`;
    if (scan.missingAttachments > 0) {
      line += ` ${count(scan.missingAttachments, "more is", "more are")} named by a note but not in the export.`;
    }
    lines.push(line);
  }
  if (scan.trashed > 0) {
    lines.push(`${count(scan.trashed, "note")} in Keep's trash will be skipped.`);
  }
  if (scan.empty > 0) {
    lines.push(`${count(scan.empty, "empty note")} (no title, no text) will be skipped.`);
  }
  if (scan.failures.length > 0) {
    lines.push(`${count(scan.failures.length, "file is", "files are")} not readable as a note and will be listed.`);
  }
  if (scan.leftOut > 0) {
    lines.push(
      `${count(scan.leftOut, "entry of the folder is a link or has a name", "entries of the folder are links or have names")} that cannot be read, and ${scan.leftOut === 1 ? "was" : "were"} left out.`,
    );
  }
  return lines;
}

export interface ReportRow {
  label: string;
  value: number;
}

/** The report's numbers, in the order they are shown. Rows that are zero and uninteresting are left out. */
export function reportRows(report: KeepReport): ReportRow[] {
  const rows: ReportRow[] = [{ label: "Notes imported", value: report.imported }];
  if (report.alreadyThere > 0) rows.push({ label: "Already in the vault", value: report.alreadyThere });
  rows.push({ label: "Pictures", value: report.images });
  if (report.otherFiles > 0) rows.push({ label: "Other attachments", value: report.otherFiles });
  rows.push({ label: "Skipped (in Keep's trash)", value: report.trashed });
  if (report.empty > 0) rows.push({ label: "Skipped (empty)", value: report.empty });
  rows.push({ label: "Not imported", value: report.failures.length });
  if (report.remaining > 0) rows.push({ label: "Not reached", value: report.remaining });
  if (report.leftOut > 0) rows.push({ label: "Left out (links, unreadable names)", value: report.leftOut });
  return rows;
}

/** Why a run ended early, as a sentence; null when it ran to the end. */
export function describeStop(report: KeepReport): string | null {
  if (report.stopped === null) return null;
  const rest = `${count(report.remaining, "note was", "notes were")} not reached. Run the import again to bring in the rest: notes that are already there are skipped.`;
  return report.stopped === "stopped" ? `Stopped. ${rest}` : `Stopped: ${report.stopped}. ${rest}`;
}

/**
 * The report as plain text, for the clipboard. It holds counts, export file
 * names and fixed phrases, never the text of a note. (File names are note
 * titles, so it is still the user's to share or not.)
 */
export function formatReport(report: KeepReport): string {
  const lines = [
    "Google Keep import",
    `Files read: ${number(report.read)}`,
    ...reportRows(report).map((row) => `${row.label}: ${number(row.value)}`),
  ];
  const stop = describeStop(report);
  if (stop) lines.push(stop);
  if (report.failures.length > 0) {
    lines.push("", "Not imported:", ...report.failures.map((p) => `- ${p.file}: ${p.problem}`));
  }
  if (report.warnings.length > 0) {
    lines.push("", "Imported with something missing:", ...report.warnings.map((p) => `- ${p.file}: ${p.problem}`));
  }
  return `${lines.join("\n")}\n`;
}
