import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";

let client: SupabaseClient | null = null;

/**
 * Server-only Supabase client using the service role / secret key.
 * The `server-only` import makes the build fail if this is ever imported
 * from a client component, so the key can't leak into the browser bundle.
 */
export function db(): SupabaseClient {
  if (!client) {
    client = createClient(env.supabaseUrl, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

// İmzalı linkler 6 saat geçerli; sunucu örneği (Vercel fonksiyonu) içinde 5 saat önbellekte tutulur.
// Böylece her dosya için depolama servisine tekrar tekrar imza isteği gitmez (ücretsiz planda
// depolama servisinin bağlantı havuzu çok küçük, gereksiz her istek "429 too many connections" riskidir).
const SIGNED_URL_TTL = 6 * 60 * 60;
const CACHE_MS = 5 * 60 * 60 * 1000;
const urlCache = new Map<string, { url: string; until: number }>();

/** Sign many storage paths in a single request. Returns path → URL. */
export async function signPaths(paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const now = Date.now();
  let pending: string[] = [];
  for (const p of new Set(paths.filter(Boolean))) {
    const hit = urlCache.get(p);
    if (hit && hit.until > now) out.set(p, hit.url);
    else pending.push(p);
  }
  let lastError: unknown = null;
  // Supabase ücretsiz planda yoğunlukta kısa süreli 429/5xx dönebilir; toplu istek bütünüyle
  // ya da tek tek dosyalar için başarısız olabilir → sadece eksik kalanları birkaç kez yeniden imzala.
  for (let attempt = 0; attempt < 5 && pending.length > 0; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 250 * 2 ** (attempt - 1)));
    const res = await db().storage.from(env.bucket).createSignedUrls(pending, SIGNED_URL_TTL);
    if (res.error) {
      lastError = res.error;
      continue;
    }
    for (const item of res.data ?? []) {
      if (item.path && item.signedUrl) {
        out.set(item.path, item.signedUrl);
        urlCache.set(item.path, { url: item.signedUrl, until: now + CACHE_MS });
      }
      else if (item.error) lastError = item.error;
    }
    pending = pending.filter((p) => !out.has(p));
  }
  if (urlCache.size > 20000) {
    for (const [k, v] of urlCache) if (v.until <= now) urlCache.delete(k);
  }
  if (pending.length > 0) {
    console.error(`[segswipe] ${pending.length} dosya imzalanamadı:`, lastError);
    if (out.size === 0) throw new Error(`Signed URL oluşturulamadı: ${(lastError as Error)?.message ?? lastError}`);
  }
  return out;
}
