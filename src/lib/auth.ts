import "server-only";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { env } from "./env";
import {
  ADMIN_COOKIE,
  ADMIN_MAX_AGE,
  REVIEWER_COOKIE,
  REVIEWER_MAX_AGE,
  signSession,
  verifySession,
  type Role,
} from "./session";

export async function currentReviewer(): Promise<string | null> {
  const jar = await cookies();
  const s = await verifySession(jar.get(REVIEWER_COOKIE)?.value, env.sessionSecret, "reviewer");
  return s?.name ?? null;
}

export async function isAdmin(): Promise<boolean> {
  const jar = await cookies();
  const s = await verifySession(jar.get(ADMIN_COOKIE)?.value, env.sessionSecret, "admin");
  return s !== null;
}

export async function setSessionCookie(res: NextResponse, role: Role, name: string) {
  const maxAge = role === "admin" ? ADMIN_MAX_AGE : REVIEWER_MAX_AGE;
  const token = await signSession({ role, name }, env.sessionSecret, maxAge);
  res.cookies.set(role === "admin" ? ADMIN_COOKIE : REVIEWER_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
  });
}

export function clearSessionCookie(res: NextResponse, role: Role) {
  res.cookies.set(role === "admin" ? ADMIN_COOKIE : REVIEWER_COOKIE, "", { path: "/", maxAge: 0 });
}

/**
 * Basic CSRF guard for state-changing requests: if the browser sent an Origin
 * header it must match the host we're served from. (Cookies are SameSite=Lax
 * and bodies are JSON, so this is defense in depth.)
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function jsonError(message: string, status: number) {
  if (status >= 500) console.error(`[segswipe] ${status}: ${message}`);
  return NextResponse.json({ error: message }, { status });
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Small delay on failed logins to slow down password guessing. */
export function failDelay() {
  return new Promise((r) => setTimeout(r, 600));
}
