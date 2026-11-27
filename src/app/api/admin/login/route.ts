import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { failDelay, jsonError, readJson, sameOrigin, setSessionCookie } from "@/lib/auth";
import { passwordMatches } from "@/lib/session";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  const body = await readJson(req);
  if (!passwordMatches(body.password, env.adminPassword)) {
    await failDelay();
    return jsonError("Admin şifresi yanlış", 401);
  }
  const res = NextResponse.json({ ok: true });
  await setSessionCookie(res, "admin", "admin");
  return res;
}
