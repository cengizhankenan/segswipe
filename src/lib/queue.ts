import "server-only";
import { db, signPaths } from "./supabase";
import { env } from "./env";
import type { ClientSample, Progress } from "./types";

export interface SampleRow {
  id: number;
  image_path: string;
  mask_path: string;
  split: string;
  sequence: string | null;
  meta: Record<string, unknown> | null;
  vote_count: number;
}

export async function toClientSamples(rows: SampleRow[]): Promise<ClientSample[]> {
  const urls = await signPaths(rows.flatMap((r) => [r.image_path, r.mask_path]));
  return rows.map((r) => ({
    id: Number(r.id),
    imageUrl: urls.get(r.image_path) ?? "",
    maskUrl: urls.get(r.mask_path) ?? "",
    imagePath: r.image_path,
    split: r.split,
    sequence: r.sequence,
    meta: r.meta ?? {},
    voteCount: r.vote_count,
  }));
}

export const PREFETCH = 3;

/** Claim (and refresh) up to PREFETCH samples for this reviewer. */
export async function claimQueue(reviewer: string): Promise<ClientSample[]> {
  const { data, error } = await db().rpc("claim_samples", {
    p_reviewer: reviewer,
    p_count: PREFETCH,
    p_required: env.requiredVotes,
    p_lock_seconds: env.lockSeconds,
  });
  if (error) throw new Error(`claim_samples: ${error.message}`);
  return toClientSamples((data ?? []) as SampleRow[]);
}

export async function getProgress(reviewer: string): Promise<Progress> {
  const { data, error } = await db()
    .rpc("progress", { p_reviewer: reviewer, p_required: env.requiredVotes })
    .single();
  if (error) throw new Error(`progress: ${error.message}`);
  const p = data as Record<string, number | string>;
  return {
    myVotes: Number(p.my_votes),
    remainingForMe: Number(p.remaining_for_me),
    totalSamples: Number(p.total_samples),
    completedSamples: Number(p.completed_samples),
    totalVotes: Number(p.total_votes),
    requiredVotes: env.requiredVotes,
    expectedSamples: env.expectedSamples,
  };
}
