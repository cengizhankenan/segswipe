import { NextResponse } from "next/server";
import { isAdmin, jsonError, readJson, sameOrigin } from "@/lib/auth";
import { db } from "@/lib/supabase";
import { isLabel } from "@/lib/types";

/**
 * { sampleId, action: "final", label }  → admin nihai kararı
 * { sampleId, action: "clear" }         → admin kararını kaldır (oylara dön)
 * { sampleId, action: "reset" }         → tüm oyları sil, örnek tekrar kuyruğa girsin
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  if (!(await isAdmin())) return jsonError("Yetkisiz", 401);
  const body = await readJson(req);
  const sampleId = Number(body.sampleId);
  if (!Number.isSafeInteger(sampleId) || sampleId <= 0) return jsonError("Geçersiz sampleId", 400);

  let error;
  if (body.action === "final") {
    if (!isLabel(body.label)) return jsonError("Geçersiz etiket", 400);
    ({ error } = await db().rpc("set_final_label", { p_sample_id: sampleId, p_label: body.label, p_by: "admin" }));
  } else if (body.action === "clear") {
    ({ error } = await db().rpc("set_final_label", { p_sample_id: sampleId, p_label: null, p_by: "admin" }));
  } else if (body.action === "reset") {
    ({ error } = await db().rpc("reset_sample", { p_sample_id: sampleId }));
  } else {
    return jsonError("Geçersiz işlem", 400);
  }
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ ok: true });
}
