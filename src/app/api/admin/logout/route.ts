import { NextResponse } from "next/server";
import { clearSessionCookie, jsonError, sameOrigin } from "@/lib/auth";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return jsonError("Geçersiz kaynak", 403);
  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res, "admin");
  return res;
}
