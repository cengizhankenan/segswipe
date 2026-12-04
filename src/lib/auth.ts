import "server-only";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { env } from "./env";
import { clientIp } from "./request";
import { db } from "./supabase";
import {
  ADMIN_COOKIE,
  ADMIN_MAX_AGE,
  REVIEWER_COOKIE,
  REVIEWER_MAX_AGE,
  signSession,
  verifySession,
  type Role,
} from "./session";

export { sameOrigin } from "./request";

export async function currentReviewer(): Promise<string | null> {
  const jar = await cookies();
  const s = await verifySession(jar.get(REVIEWER_COOKIE)?.value, env.sessionSecret, "reviewer");
  if (!s) return null;
  // Yetkili ismiyle yetkili şifresi olmadan açılmış oturumlar (ör. bu özellikten önceki
  // cookie'ler ya da isim sonradan yetkili listesine eklendiyse) geçersiz → tekrar giriş.
  if (!s.authority && (await isAuthorityReviewer(s.name))) return null;
  return s.name;
}

export async function isAdmin(): Promise<boolean> {
  const jar = await cookies();
  const s = await verifySession(jar.get(ADMIN_COOKIE)?.value, env.sessionSecret, "admin");
  return s !== null;
}

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

export async function setSessionCookie(res: NextResponse, role: Role, name: string, authority = false) {
  const maxAge = role === "admin" ? ADMIN_MAX_AGE : REVIEWER_MAX_AGE;
  const token = await signSession({ role, name, authority }, env.sessionSecret, maxAge);
  res.cookies.set(role === "admin" ? ADMIN_COOKIE : REVIEWER_COOKIE, token, cookieOptions(maxAge));
}

export function clearSessionCookie(res: NextResponse, role: Role) {
  res.cookies.set(role === "admin" ? ADMIN_COOKIE : REVIEWER_COOKIE, "", cookieOptions(0));
}

/** 5xx'te asıl hata sadece sunucu loguna yazılır; istemciye genel mesaj gider. */
export function jsonError(message: string, status: number, code?: string) {
  if (status >= 500) {
    console.error(`[segswipe] ${status}: ${message}`);
    return NextResponse.json({ error: "Sunucu hatası" }, { status });
  }
  return NextResponse.json(code ? { error: message, code } : { error: message }, { status });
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

// ---------------------------------------------------------------------
// Şemadaki yeni fonksiyonlar henüz kurulmamış olabilir (schema.sql tekrar çalıştırılmadı).
// O durumda özellik kapalıymış gibi davran ve bir kez uyar.
// ---------------------------------------------------------------------
const warned = new Set<string>();

function missingFunction(fn: string, error: { code?: string } | null): boolean {
  if (error?.code !== "PGRST202" && error?.code !== "42883") return false;
  if (!warned.has(fn)) {
    warned.add(fn);
    console.warn(`[segswipe] ${fn}() veritabanında yok; supabase/schema.sql'i tekrar çalıştır.`);
  }
  return true;
}

// ---------------------------------------------------------------------
// Karar yetkilileri: authority_reviewers tablosundaki isimler (büyük/küçük harf duyarsız).
// Her istekte veritabanına gitmemek için sonuç sunucu örneğinde 60 sn önbellekte tutulur.
// ---------------------------------------------------------------------
const AUTHORITY_TTL_MS = 60_000;
const authorityCache = new Map<string, { value: boolean; until: number }>();

/** `fresh` verilirse önbellek atlanır (giriş). Beklenmeyen hatada fırlatır (kapalı kal). */
export async function isAuthorityReviewer(name: string, fresh = false): Promise<boolean> {
  const now = Date.now();
  const hit = authorityCache.get(name);
  if (!fresh && hit && hit.until > now) return hit.value;

  const { data, error } = await db().rpc("is_authority_reviewer", { p_name: name });
  let value: boolean;
  if (!error) value = data === true;
  else if (missingFunction("is_authority_reviewer", error)) value = false; // tablo/trigger da yok
  else throw new Error(`is_authority_reviewer: ${error.message}`);

  if (authorityCache.size > 1000) {
    for (const [k, v] of authorityCache) if (v.until <= now) authorityCache.delete(k);
  }
  authorityCache.set(name, { value, until: now + AUTHORITY_TTL_MS });
  return value;
}

// ---------------------------------------------------------------------
// Giriş denemesi sınırı: "<kapsam>:<ip>" başına 15 dakikada 10 hatalı deneme.
// Sayaç veritabanında (login_failures) → sunucusuz örnekler arasında ortak.
// ---------------------------------------------------------------------
export type LoginScope = "team" | "authority" | "admin";

/** Çok fazla hatalı deneme yapıldıysa 429 yanıtı, değilse null. Şifre kontrolünden ÖNCE çağır. */
export async function loginThrottled(req: Request, scope: LoginScope): Promise<NextResponse | null> {
  const { data, error } = await db().rpc("login_blocked", { p_key: `${scope}:${clientIp(req)}` });
  if (error) {
    // Bilinçli olarak açık kal: veritabanı hatası yüzünden kimse giriş yapamaz hale gelmesin.
    // (Şifre kontrolü ve failDelay yine çalışır.)
    if (!missingFunction("login_blocked", error)) console.error(`[segswipe] login_blocked: ${error.message}`);
    return null;
  }
  return data === true ? jsonError("Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.", 429) : null;
}

/** Yanlış şifre: denemeyi kaydet ve yavaşlat. */
export async function loginFailed(req: Request, scope: LoginScope): Promise<void> {
  const { error } = await db().rpc("record_login_failure", { p_key: `${scope}:${clientIp(req)}` });
  if (error && !missingFunction("record_login_failure", error)) {
    console.error(`[segswipe] record_login_failure: ${error.message}`);
  }
  await failDelay();
}
