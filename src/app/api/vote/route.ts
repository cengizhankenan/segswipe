import { NextResponse } from "next/server";
import { currentReviewer, jsonError, readJson, sameOrigin } from "@/lib/auth";
import { db } from "@/lib/supabase";
import { claimQueue, getProgress } from "@/lib/queue";
import { isLabel, type QueueResponse } from "@/lib/types";

/** Oy ver (veya değiştir), sonra güncel kuyruğu ve ilerlemeyi döndür. */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  const name = await currentReviewer();
  if (!name) return jsonError("Oturum yok", 401);

  const body = await readJson(req);
  const sampleId = Number(body.sampleId);
  if (!Number.isSafeInteger(sampleId) || sampleId <= 0) return jsonError("Geçersiz sampleId", 400);
  if (!isLabel(body.label)) return jsonError("Geçersiz etiket", 400);

  const { error } = await db().rpc("cast_vote", {
    p_sample_id: sampleId,
    p_reviewer: name,
    p_label: body.label,
  });
  if (error) {
    return jsonError(error.message, error.code === "P0002" ? 404 : 500);
  }

  try {
    const [queue, progress] = await Promise.all([claimQueue(name), getProgress(name)]);
    return NextResponse.json({ queue, progress } satisfies QueueResponse);
  } catch (e) {
    return jsonError((e as Error).message, 500);
  }
}
