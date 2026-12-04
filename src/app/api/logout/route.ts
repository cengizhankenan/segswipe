import { NextResponse } from "next/server";
import { clearSessionCookie, currentReviewer, sameOrigin, jsonError } from "@/lib/auth";
import { db } from "@/lib/supabase";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  // Yetkili kontrolü hata verse bile cookie her durumda silinsin
  const name = await currentReviewer().catch(() => null);
  if (name) {
    // Kilitleri bırak ki bu örnekler hemen başkasına verilebilsin
    await db().rpc("release_assignments", { p_reviewer: name });
  }
  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res, "reviewer");
  return res;
}
