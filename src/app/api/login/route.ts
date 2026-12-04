import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { db } from "@/lib/supabase";
import {
  isAuthorityReviewer,
  jsonError,
  loginFailed,
  loginThrottled,
  readJson,
  sameOrigin,
  setSessionCookie,
} from "@/lib/auth";
import { normalizeName, passwordMatches } from "@/lib/session";

/**
 * İki adımlı giriş:
 *  1) { password }        → şifre doğruysa daha önce oy vermiş isimleri döndürür
 *  2) { password, name }  → oturum cookie'si yazılır
 *     Karar yetkilisi isimleri için ayrıca { authorityPassword } gerekir; yoksa
 *     401 + code "authority_required" döner ve istemci şifreyi sorar.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  const body = await readJson(req);

  const blocked = await loginThrottled(req, "team");
  if (blocked) return blocked;
  if (!passwordMatches(body.password, env.teamPassword)) {
    await loginFailed(req, "team");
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

  let authority: boolean;
  try {
    authority = await isAuthorityReviewer(name, true);
  } catch (e) {
    return jsonError((e as Error).message, 500);
  }
  if (authority) {
    if (typeof body.authorityPassword !== "string" || body.authorityPassword === "") {
      return jsonError("Bu isim yetkili şifresi gerektirir", 401, "authority_required");
    }
    const blockedAuth = await loginThrottled(req, "authority");
    if (blockedAuth) return blockedAuth;
    if (!passwordMatches(body.authorityPassword, env.authorityPassword)) {
      await loginFailed(req, "authority");
      return jsonError("Yetkili şifresi yanlış", 401, "authority_required");
    }
  }

  const res = NextResponse.json({ ok: true, name });
  await setSessionCookie(res, "reviewer", name, authority);
  return res;
}
