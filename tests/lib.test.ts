import { describe, expect, it } from "vitest";
import { decideSwipe, swipeIntensity } from "@/lib/swipe";
import { csvCell, formatVotes } from "@/lib/csv";
import { normalizeName, passwordMatches, signSession, verifySession } from "@/lib/session";

const card = { width: 400, height: 500, vx: 0, vy: 0 };

describe("decideSwipe", () => {
  it("eşik geçilmezse null (karta geri otur)", () => {
    expect(decideSwipe({ ...card, dx: 50, dy: 0 })).toBeNull();
    expect(decideSwipe({ ...card, dx: -60, dy: 10 })).toBeNull();
  });
  it("sağ = iyi, sol = kötü, yukarı = emin değilim", () => {
    expect(decideSwipe({ ...card, dx: 200, dy: 10 })).toBe("good");
    expect(decideSwipe({ ...card, dx: -200, dy: -20 })).toBe("bad");
    expect(decideSwipe({ ...card, dx: 10, dy: -200 })).toBe("unsure");
  });
  it("hızlı fiske kısa mesafede de tetikler", () => {
    expect(decideSwipe({ ...card, dx: 60, dy: 0, vx: 1.2 })).toBe("good");
    expect(decideSwipe({ ...card, dx: 0, dy: -60, vy: -1.2 })).toBe("unsure");
  });
  it("ters yönde fiske tetiklemez; aşağı kaydırma tetiklemez", () => {
    expect(decideSwipe({ ...card, dx: 60, dy: 0, vx: -1.2 })).toBeNull();
    expect(decideSwipe({ ...card, dx: 20, dy: 300 })).toBeNull();
  });
  it("renk yoğunluğu 0..1", () => {
    expect(swipeIntensity(0, 0, 400, 500)).toEqual({ label: null, amount: 0 });
    expect(swipeIntensity(-1000, 0, 400, 500)).toEqual({ label: "bad", amount: 1 });
  });
});

describe("csv", () => {
  it("özel karakterleri ve formül enjeksiyonunu kaçışlar", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=HYPERLINK()")).toBe("'=HYPERLINK()");
    expect(csvCell(null)).toBe("");
    expect(formatVotes({ veli: "bad", ali: "good" })).toBe("ali:good|veli:bad");
  });
});

describe("session", () => {
  const secret = "test-secret-1234567890";
  it("imzalı cookie doğrulanır, rol karışmaz, kurcalanan reddedilir", async () => {
    const t = await signSession({ role: "reviewer", name: "Ayşe" }, secret, 60);
    expect(await verifySession(t, secret, "reviewer")).toEqual({ role: "reviewer", name: "Ayşe", authority: false });
    expect(await verifySession(t, secret, "admin")).toBeNull();
    expect(await verifySession(t, "baska-secret-1234567890", "reviewer")).toBeNull();
    expect(await verifySession(t.slice(0, -2) + "xx", secret, "reviewer")).toBeNull();
  });
  it("authority: true ile imzalanan oturum authority true olarak doğrulanır", async () => {
    const t = await signSession({ role: "reviewer", name: "Cengizhan", authority: true }, secret, 60);
    expect(await verifySession(t, secret, "reviewer")).toEqual({ role: "reviewer", name: "Cengizhan", authority: true });
  });
  it("authority claim'i olmayan token authority false olarak doğrulanır", async () => {
    const t = await signSession({ role: "reviewer", name: "Ali" }, secret, 60);
    expect((await verifySession(t, secret, "reviewer"))?.authority).toBe(false);
  });
  it("şifre karşılaştırma ve isim normalizasyonu", () => {
    expect(passwordMatches("abc", "abc")).toBe(true);
    expect(passwordMatches("abd", "abc")).toBe(false);
    expect(passwordMatches(undefined, "abc")).toBe(false);
    expect(normalizeName("  Ali   Veli ")).toBe("Ali Veli");
    expect(normalizeName("   ")).toBeNull();
    expect(normalizeName("x".repeat(41))).toBeNull();
  });
});

import { isAllDone } from "@/lib/types";

describe("isAllDone (kutlama koşulu)", () => {
  const base = { myVotes: 0, remainingForMe: 0, totalVotes: 0, requiredVotes: 2 };
  it("tüm örnekler tamamlanınca true", () => {
    expect(isAllDone({ ...base, totalSamples: 10, completedSamples: 10, expectedSamples: 0 })).toBe(true);
  });
  it("eksik varsa ya da hiç örnek yoksa false", () => {
    expect(isAllDone({ ...base, totalSamples: 10, completedSamples: 9, expectedSamples: 0 })).toBe(false);
    expect(isAllDone({ ...base, totalSamples: 0, completedSamples: 0, expectedSamples: 0 })).toBe(false);
    expect(isAllDone(null)).toBe(false);
  });
  it("yükleme bitmeden (EXPECTED_SAMPLES'a ulaşılmadan) kutlanmaz", () => {
    expect(isAllDone({ ...base, totalSamples: 13665, completedSamples: 13665, expectedSamples: 20329 })).toBe(false);
    expect(isAllDone({ ...base, totalSamples: 20329, completedSamples: 20329, expectedSamples: 20329 })).toBe(true);
  });
});
