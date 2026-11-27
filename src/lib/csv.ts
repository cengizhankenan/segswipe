import type { SampleResult } from "./types";

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // Excel/Sheets formül enjeksiyonunu engelle
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_HEADER = [
  "sample_id",
  "image_path",
  "mask_path",
  "split",
  "sequence",
  "votes",
  "good",
  "bad",
  "unsure",
  "status",
  "final_decision",
] as const;

/** votes as "ali:good|veli:bad" (sorted by reviewer for stable output) */
export function formatVotes(votes: Record<string, string>): string {
  return Object.keys(votes)
    .sort((a, b) => a.localeCompare(b))
    .map((k) => `${k}:${votes[k]}`)
    .join("|");
}

export function resultToCsvRow(r: SampleResult): string {
  return [
    r.sample_id,
    r.image_path,
    r.mask_path,
    r.split,
    r.sequence,
    formatVotes(r.votes ?? {}),
    r.good,
    r.bad,
    r.unsure,
    r.status,
    r.decision,
  ]
    .map(csvCell)
    .join(",");
}
