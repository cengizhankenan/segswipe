import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { jsonError, loginFailed, loginThrottled, readJson, sameOrigin, setSessionCookie } from "@/lib/auth";
import { passwordMatches } from "@/lib/session";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  const body = await readJson(req);
  const blocked = await loginThrottled(req, "admin");
  if (blocked) return blocked;
  if (!passwordMatches(body.password, env.adminPassword)) {
    await loginFailed(req, "admin");
    return jsonError("Admin şifresi yanlış", 401);
  }
  const res = NextResponse.json({ ok: true });
  await setSessionCookie(res, "admin", "admin");
  return res;
}
