import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { db } from "@/lib/supabase";
import { failDelay, jsonError, readJson, sameOrigin, setSessionCookie } from "@/lib/auth";
import { normalizeName, passwordMatches } from "@/lib/session";

/**
 * İki adımlı giriş:
 *  1) { password }        → şifre doğruysa daha önce oy vermiş isimleri döndürür
 *  2) { password, name }  → oturum cookie'si yazılır
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  const body = await readJson(req);

  if (!passwordMatches(body.password, env.teamPassword)) {
    await failDelay();
    return jsonError("Ekip şifresi yanlış", 401);
  }

  if (body.name === undefined) {
    const { data, error } = await db().rpc("reviewer_stats");
    if (error) return jsonError(error.message, 500);
    const names = ((data ?? []) as { reviewer: string }[]).map((r) => r.reviewer);
    return NextResponse.json({ ok: true, names });
  }

  const name = normalizeName(body.name);
  if (!name) return jsonError("İsim 1–40 karakter olmalı", 400);

  const res = NextResponse.json({ ok: true, name });
  await setSessionCookie(res, "reviewer", name);
  return res;
}
