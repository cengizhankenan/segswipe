import { NextResponse } from "next/server";
import { currentReviewer, jsonError, sameOrigin } from "@/lib/auth";
import { claimQueue, getProgress } from "@/lib/queue";
import type { QueueResponse } from "@/lib/types";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  const name = await currentReviewer();
  if (!name) return jsonError("Oturum yok", 401);
  try {
    const [queue, progress] = await Promise.all([claimQueue(name), getProgress(name)]);
    return NextResponse.json({ queue, progress } satisfies QueueResponse);
  } catch (e) {
    return jsonError((e as Error).message, 500);
  }
}
