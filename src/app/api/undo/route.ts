import { NextResponse } from "next/server";
import { currentReviewer, jsonError, sameOrigin } from "@/lib/auth";
import { db } from "@/lib/supabase";
import { claimQueue, getProgress, toClientSamples, type SampleRow } from "@/lib/queue";
import type { UndoResponse } from "@/lib/types";

/** Son oyu geri al; o örnek tekrar bu kullanıcıya kilitlenir ve döndürülür. */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  const name = await currentReviewer();
  if (!name) return jsonError("Oturum yok", 401);

  const { data, error } = await db().rpc("undo_last_vote", { p_reviewer: name });
  if (error) return jsonError(error.message, 500);

  try {
    const rows = (data ?? []) as SampleRow[];
    const [undone] = rows.length ? await toClientSamples(rows) : [null];
    const [queue, progress] = await Promise.all([claimQueue(name), getProgress(name)]);
    return NextResponse.json({ undone, queue, progress } satisfies UndoResponse);
  } catch (e) {
    return jsonError((e as Error).message, 500);
  }
}
