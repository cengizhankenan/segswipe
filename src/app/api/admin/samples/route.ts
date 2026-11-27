import { NextResponse } from "next/server";
import { isAdmin, jsonError } from "@/lib/auth";
import { db, signPaths } from "@/lib/supabase";
import { env } from "@/lib/env";
import type { SampleResult } from "@/lib/types";

const STATUSES = new Set(["admin", "pending", "partial", "disputed", "agreed"]);
const DECISIONS = new Set(["good", "bad", "unsure"]);

/**
 * GET /api/admin/samples?status=disputed&decision=bad&page=0&pageSize=24
 */
export async function GET(req: Request) {
  if (!(await isAdmin())) return jsonError("Yetkisiz", 401);
  const url = new URL(req.url);
  const status = url.searchParams.get("status");
  const decision = url.searchParams.get("decision");
  const page = Math.max(0, Number.parseInt(url.searchParams.get("page") ?? "0", 10) || 0);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get("pageSize") ?? "24", 10) || 24));

  let q = db().rpc(
    "sample_results",
    { p_required: env.requiredVotes, p_status: status && STATUSES.has(status) ? status : null },
    { count: "exact" },
  );
  if (decision && DECISIONS.has(decision)) q = q.eq("decision", decision);
  const { data, error, count } = await q.range(page * pageSize, page * pageSize + pageSize - 1);
  if (error) return jsonError(error.message, 500);

  const rows = (data ?? []) as SampleResult[];
  const urls = await signPaths(rows.flatMap((r) => [r.image_path, r.mask_path]));
  return NextResponse.json({
    total: count ?? rows.length,
    page,
    pageSize,
    items: rows.map((r) => ({
      ...r,
      imageUrl: urls.get(r.image_path) ?? "",
      maskUrl: urls.get(r.mask_path) ?? "",
    })),
  });
}
