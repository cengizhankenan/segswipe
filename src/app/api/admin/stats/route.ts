import { NextResponse } from "next/server";
import { isAdmin, jsonError } from "@/lib/auth";
import { db } from "@/lib/supabase";
import { env } from "@/lib/env";

export async function GET() {
  if (!(await isAdmin())) return jsonError("Yetkisiz", 401);
  const [reviewers, statuses] = await Promise.all([
    db().rpc("reviewer_stats"),
    db().rpc("status_counts", { p_required: env.requiredVotes }),
  ]);
  if (reviewers.error) return jsonError(reviewers.error.message, 500);
  if (statuses.error) return jsonError(statuses.error.message, 500);
  return NextResponse.json({
    requiredVotes: env.requiredVotes,
    reviewers: reviewers.data ?? [],
    statuses: statuses.data ?? [],
  });
}
