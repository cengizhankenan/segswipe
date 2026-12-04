import "server-only";

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") {
    throw new Error(`Eksik environment değişkeni: ${name} (bkz. .env.example)`);
  }
  return v.trim();
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const n = raw ? Number.parseInt(raw, 10) : fallback;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Lazily-read server configuration. Throws a clear error if something is missing. */
export const env = {
  get supabaseUrl() {
    return required("SUPABASE_URL");
  },
  get serviceKey() {
    return required("SUPABASE_SERVICE_ROLE_KEY");
  },
  get bucket() {
    return process.env.SUPABASE_BUCKET?.trim() || "dataset";
  },
  get teamPassword() {
    return required("TEAM_PASSWORD");
  },
  get adminPassword() {
    return required("ADMIN_PASSWORD");
  },
  /** Karar yetkilisi isimleriyle giriş şifresi; verilmezse ADMIN_PASSWORD kullanılır */
  get authorityPassword() {
    return process.env.AUTHORITY_PASSWORD?.trim() || required("ADMIN_PASSWORD");
  },
  get sessionSecret() {
    const s = required("SESSION_SECRET");
    if (s.length < 16) throw new Error("SESSION_SECRET en az 16 karakter olmalı");
    return s;
  },
  get requiredVotes() {
    return intEnv("REQUIRED_VOTES", 2, 1, 5);
  },
  /** Beklenen toplam örnek sayısı (yükleme bitmeden "hepsi bitti" kutlaması patlamasın). 0 = kontrol yok */
  get expectedSamples() {
    return intEnv("EXPECTED_SAMPLES", 0, 0, 10_000_000);
  },
  get lockSeconds() {
    return intEnv("LOCK_SECONDS", 120, 15, 3600);
  },
};
