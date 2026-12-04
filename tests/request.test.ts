import { describe, expect, it } from "vitest";
import { clientIp, sameOrigin } from "@/lib/request";

// Node'un Request'i bazı başlıkları (origin, sec-fetch-site) yasaklı sayıp yok sayabilir;
// bu yüzden yalnızca headers içeren minimal bir nesne kullanıyoruz.
const req = (headers: Record<string, string> = {}) => ({ headers: new Headers(headers) }) as unknown as Request;

describe("clientIp", () => {
  it("x-forwarded-for'un ilk değerini kırpılmış olarak döndürür", () => {
    expect(clientIp(req({ "x-forwarded-for": "  1.2.3.4 , 5.6.7.8" }))).toBe("1.2.3.4");
  });
  it("x-forwarded-for yoksa x-real-ip'e düşer", () => {
    expect(clientIp(req({ "x-real-ip": " 9.9.9.9 " }))).toBe("9.9.9.9");
  });
  it("hiçbiri yoksa 'unknown' döner", () => {
    expect(clientIp(req())).toBe("unknown");
  });
  it("en fazla 64 karakter döndürür", () => {
    expect(clientIp(req({ "x-forwarded-for": "a".repeat(100) }))).toHaveLength(64);
  });
  it("gerçek Request nesnesiyle de çalışır", () => {
    const r = new Request("https://x.test/api", { method: "POST", headers: { "x-forwarded-for": "1.1.1.1" } });
    expect(clientIp(r)).toBe("1.1.1.1");
  });
});

describe("sameOrigin", () => {
  it("başlık yoksa true", () => {
    expect(sameOrigin(req())).toBe(true);
    expect(sameOrigin(new Request("https://x.test/api", { method: "POST" }))).toBe(true);
  });
  it("sec-fetch-site cross-site / same-site ise false", () => {
    expect(sameOrigin(req({ "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(sameOrigin(req({ "sec-fetch-site": "same-site" }))).toBe(false);
  });
  it("sec-fetch-site same-origin / none ise izin verilir", () => {
    expect(sameOrigin(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(sameOrigin(req({ "sec-fetch-site": "none" }))).toBe(true);
  });
  it("Origin host ile eşleşirse true, eşleşmezse false", () => {
    expect(sameOrigin(req({ origin: "https://x.test", host: "x.test" }))).toBe(true);
    expect(sameOrigin(req({ origin: "https://evil.test", host: "x.test" }))).toBe(false);
  });
  it("x-forwarded-host, host'tan önceliklidir", () => {
    expect(sameOrigin(req({ origin: "https://x.test", host: "internal:3000", "x-forwarded-host": "x.test" }))).toBe(true);
    expect(sameOrigin(req({ origin: "https://internal:3000", host: "internal:3000", "x-forwarded-host": "x.test" }))).toBe(false);
  });
  it("bozuk Origin false döner", () => {
    expect(sameOrigin(req({ origin: "not a url", host: "x.test" }))).toBe(false);
  });
});
