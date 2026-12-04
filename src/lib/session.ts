import { SignJWT, jwtVerify } from "jose";
import { createHash, timingSafeEqual } from "node:crypto";

export const REVIEWER_COOKIE = "segswipe_session";
export const ADMIN_COOKIE = "segswipe_admin";

export const REVIEWER_MAX_AGE = 60 * 60 * 24 * 30; // 30 gün
export const ADMIN_MAX_AGE = 60 * 60 * 12; // 12 saat

export type Role = "reviewer" | "admin";

export interface SessionPayload {
  role: Role;
  name: string;
  /** Karar yetkilisi ismiyle, yetkili şifresi doğrulanarak açılmış oturum */
  authority?: boolean;
}

function key(secret: string) {
  return new TextEncoder().encode(secret);
}

export async function signSession(payload: SessionPayload, secret: string, maxAgeSec: number): Promise<string> {
  return new SignJWT({ role: payload.role, name: payload.name, ...(payload.authority ? { authority: true } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + maxAgeSec)
    .sign(key(secret));
}

export async function verifySession(
  token: string | undefined,
  secret: string,
  role: Role,
): Promise<SessionPayload | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
    if (payload.role !== role || typeof payload.name !== "string" || !payload.name) return null;
    return { role, name: payload.name, authority: payload.authority === true };
  } catch {
    return null;
  }
}

/** Constant-time password comparison (hash first so lengths always match). */
export function passwordMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Trim, collapse inner whitespace, cap length. Returns null if empty/invalid. */
export function normalizeName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > 40) return null;
  // Kontrol karakterlerine izin verme
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}
