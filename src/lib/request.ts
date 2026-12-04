// Saf yardımcılar (next/server-only yok → birim testlerinde doğrudan kullanılabilir).

/**
 * İstemci IP'si: x-forwarded-for'un ilk değeri, yoksa x-real-ip.
 * Vercel bu başlıkları kendisi yazar (istemcinin gönderdiği değer ezilir); başka bir
 * ortamda önünde güvenilir bir proxy yoksa sahte değer gönderilebilir.
 */
export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = fwd || req.headers.get("x-real-ip")?.trim() || "unknown";
  return ip.slice(0, 64);
}

/**
 * Durum değiştiren istekler için CSRF kontrolü: tarayıcı Sec-Fetch-Site gönderdiyse
 * istek aynı siteden (ya da adres çubuğundan) gelmiş olmalı; Origin gönderdiyse
 * sunulduğumuz host ile aynı olmalı. (Cookie'ler SameSite=Lax ve gövdeler JSON;
 * bu ek bir önlem.)
 */
export function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
