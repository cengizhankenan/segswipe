import { NextResponse } from "next/server";
import { currentReviewer, jsonError } from "@/lib/auth";
import { env } from "@/lib/env";
import { db } from "@/lib/supabase";
import { getProgress } from "@/lib/queue";
import type { Progress } from "@/lib/types";

export const dynamic = "force-dynamic";

export interface LeaderboardRow {
  reviewer: string;
  total: number;
  good: number;
  bad: number;
  unsure: number;
  lastVote: string | null;
}

export interface DatasetInfo {
  id: number;
  name: string;
  startedAt: string;
  endedAt: string | null;
  current: boolean;
}

function toRows(data: unknown): LeaderboardRow[] {
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    reviewer: String(r.reviewer),
    total: Number(r.total),
    good: Number(r.good),
    bad: Number(r.bad),
    unsure: Number(r.unsure),
    lastVote: (r.last_vote as string | null) ?? null,
  }));
}

/**
 * Ekip sıralaması (sadece veritabanı; Storage'a yük bindirmez).
 * ?dataset=N verilirse ve o set bitmişse (datasets.ended_at dolu) donmuş sıralaması döner;
 * verilmezse ya da şu anki setse canlı sıralama votes'tan hesaplanır.
 */
export async function GET(req: Request) {
  const name = await currentReviewer();
  if (!name) return jsonError("Oturum yok", 401);
  const wanted = Number(new URL(req.url).searchParams.get("dataset")) || null;
  try {
    const list = await db().from("datasets").select("id,name,started_at,ended_at").order("id", { ascending: false });
    // datasets tablosu yoksa (eski şema) sıralama yine canlı çalışsın
    const datasets: DatasetInfo[] = list.error
      ? []
      : (list.data ?? []).map((d) => ({
          id: Number(d.id),
          name: String(d.name),
          startedAt: String(d.started_at),
          endedAt: (d.ended_at as string | null) ?? null,
          current: d.ended_at == null,
        }));
    const current = datasets.find((d) => d.current) ?? null;
    const target = wanted ? datasets.find((d) => d.id === wanted) : undefined;

    if (target && !target.current) {
      const { data, error } = await db()
        .from("datasets")
        .select("leaderboard,total_samples,completed_samples,total_votes")
        .eq("id", target.id)
        .single();
      if (error) throw new Error(error.message);
      const rows = toRows(data.leaderboard);
      const progress: Progress = {
        myVotes: rows.find((r) => r.reviewer === name)?.total ?? 0,
        remainingForMe: 0,
        totalSamples: Number(data.total_samples ?? 0),
        completedSamples: Number(data.completed_samples ?? 0),
        totalVotes: Number(data.total_votes ?? 0),
        requiredVotes: env.requiredVotes,
        expectedSamples: 0,
      };
      return NextResponse.json(
        { rows, progress, at: target.endedAt, datasets, dataset: target.id, archived: true },
        // bitmiş setin sıralaması değişmez
        { headers: { "Cache-Control": "private, max-age=300" } },
      );
    }

    const [stats, progress] = await Promise.all([db().rpc("reviewer_stats"), getProgress(name)]);
    if (stats.error) throw new Error(stats.error.message);
    return NextResponse.json(
      {
        rows: toRows(stats.data),
        progress,
        at: new Date().toISOString(),
        datasets,
        dataset: current?.id ?? null,
        archived: false,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return jsonError((e as Error).message, 500);
  }
}
