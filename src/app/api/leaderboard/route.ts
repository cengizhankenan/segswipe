import { NextResponse } from "next/server";
import { currentReviewer, jsonError } from "@/lib/auth";
import { db } from "@/lib/supabase";
import { getProgress } from "@/lib/queue";

export const dynamic = "force-dynamic";

export interface LeaderboardRow {
  reviewer: string;
  total: number;
  good: number;
  bad: number;
  unsure: number;
  lastVote: string | null;
}

/** Ekip sıralaması (sadece veritabanı; Storage'a yük bindirmez). */
export async function GET() {
  const name = await currentReviewer();
  if (!name) return jsonError("Oturum yok", 401);
  try {
    const [stats, progress] = await Promise.all([db().rpc("reviewer_stats"), getProgress(name)]);
    if (stats.error) throw new Error(stats.error.message);
    const rows: LeaderboardRow[] = ((stats.data ?? []) as Record<string, unknown>[]).map((r) => ({
      reviewer: String(r.reviewer),
      total: Number(r.total),
      good: Number(r.good),
      bad: Number(r.bad),
      unsure: Number(r.unsure),
      lastVote: (r.last_vote as string | null) ?? null,
    }));
    return NextResponse.json(
      { rows, progress, at: new Date().toISOString() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return jsonError((e as Error).message, 500);
  }
}
