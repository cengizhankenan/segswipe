export type Label = "good" | "bad" | "unsure";
export const LABELS: readonly Label[] = ["good", "bad", "unsure"] as const;

export function isLabel(x: unknown): x is Label {
  return typeof x === "string" && (LABELS as readonly string[]).includes(x);
}

/** A sample as sent to the browser (paths replaced by short-lived signed URLs). */
export interface ClientSample {
  id: number;
  imageUrl: string;
  maskUrl: string;
  imagePath: string;
  split: string;
  sequence: string | null;
  meta: Record<string, unknown>;
  voteCount: number;
}

export interface Progress {
  myVotes: number;
  remainingForMe: number;
  totalSamples: number;
  completedSamples: number;
  totalVotes: number;
  requiredVotes: number;
  /** EXPECTED_SAMPLES (0 = ayarlanmamış) */
  expectedSamples: number;
}

/** Tüm veri ayıklandı mı? (yüklenmesi beklenen örnekler de dahil) */
export function isAllDone(p: Progress | null | undefined): boolean {
  if (!p || p.totalSamples <= 0) return false;
  return p.completedSamples >= p.totalSamples && p.totalSamples >= p.expectedSamples;
}

export interface QueueResponse {
  queue: ClientSample[];
  progress: Progress;
}

export interface UndoResponse extends QueueResponse {
  undone: ClientSample | null;
}

export type ResultStatus = "admin" | "pending" | "partial" | "disputed" | "agreed";

export interface SampleResult {
  sample_id: number;
  image_path: string;
  mask_path: string;
  split: string;
  sequence: string | null;
  vote_count: number;
  good: number;
  bad: number;
  unsure: number;
  votes: Record<string, Label>;
  final_label: Label | null;
  status: ResultStatus;
  decision: Label | null;
}
