import type { NextConfig } from "next";

// Her derlemede değişen kimlik: açık sekmeler yeni yayını fark edip kendini yeniler.
const BUILD_ID = process.env.VERCEL_DEPLOYMENT_ID ?? process.env.VERCEL_GIT_COMMIT_SHA ?? String(Date.now());

const isDev = process.env.NODE_ENV !== "production";

function supabaseOrigin(): string | null {
  try {
    return process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).origin : null;
  } catch {
    return null;
  }
}

// Görseller Supabase Storage'ın imzalı linklerinden (<img>, crossOrigin yok), kutlama GIF'i Tenor'dan gelir.
// Tarayıcı başka hiçbir dış adrese bağlanmaz (tüm fetch'ler /api/...).
// Not: başlıklar derleme anında üretilir; SUPABASE_URL özel bir alan adıysa derlemede tanımlı olmalı.
const imgSrc = [
  "'self'",
  "data:",
  "blob:",
  supabaseOrigin(),
  "https://*.supabase.co",
  "https://media.tenor.com",
  ...(isDev ? ["http://127.0.0.1:54321", "http://localhost:54321"] : []),
].filter((s, i, a): s is string => !!s && a.indexOf(s) === i);

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src ${imgSrc.join(" ")}`,
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: { NEXT_PUBLIC_BUILD_ID: BUILD_ID },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000" },
        ],
      },
    ];
  },
};

export default nextConfig;
