/**
 * Veritabanı fonksiyonlarının testleri (claim_samples, cast_vote, undo_last_vote,
 * sample_results, yetkiler). Gerçek bir Postgres'e karşı çalışır:
 *
 *   TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm test
 *
 * (Varsayılan, `npx supabase start` ile açılan yerel veritabanıdır.)
 * Her çalıştırmada geçici bir veritabanı oluşturulur ve sonunda silinir;
 * mevcut verine dokunulmaz.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const DB_NAME = `segswipe_test_${process.pid}_${Date.now()}`;
const schema = readFileSync(path.join(__dirname, "..", "supabase", "schema.sql"), "utf8");

let pool: Pool;

function dbUrl(name: string) {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${name}`;
  return u.toString();
}

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}

async function claim(reviewer: string, count = 3, required = 2, lock = 120): Promise<number[]> {
  const rows = await q<{ id: string }>("select id from claim_samples($1, $2, $3, $4)", [reviewer, count, required, lock]);
  return rows.map((r) => Number(r.id));
}

async function vote(sampleId: number, reviewer: string, label: string) {
  return q("select * from cast_vote($1, $2, $3)", [sampleId, reviewer, label]);
}

async function seed(n: number) {
  await q("truncate samples restart identity cascade");
  await q(
    `insert into samples (image_path, mask_path, split, sequence, sort_key)
     select 'images/s/' || i || '.jpg', 'masks/s/' || i || '.png', 'train', 's', i
       from generate_series(1, $1) i`,
    [n],
  );
}

beforeAll(async () => {
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${DB_NAME}`);
  // Supabase rollerini düz Postgres'te de oluştur (Supabase'de zaten var)
  for (const role of ["anon", "authenticated", "service_role"]) {
    await admin.query(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
  }
  // Supabase'de service_role BYPASSRLS'lidir; düz Postgres'te de aynısı olsun (RLS'li tablolar için)
  await admin.query("alter role service_role bypassrls");
  await admin.end();

  pool = new Pool({ connectionString: dbUrl(DB_NAME), max: 30 });
  await pool.query(schema);
});

afterAll(async () => {
  await pool?.end();
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`drop database if exists ${DB_NAME} with (force)`);
  await admin.end();
});

describe("claim_samples", () => {
  beforeEach(() => seed(20));

  it("en fazla p_count örnek verir ve tekrar çağrılınca aynı kümeyi tazeler", async () => {
    const a = await claim("ali", 3);
    expect(a).toHaveLength(3);
    expect(new Set(a).size).toBe(3);
    const again = await claim("ali", 3);
    expect(again.sort()).toEqual([...a].sort());
  });

  it("1 oylu modda iki kişiye aynı örnek verilmez", async () => {
    const a = await claim("ali", 5, 1);
    const b = await claim("veli", 5, 1);
    expect(a.filter((id) => b.includes(id))).toEqual([]);
  });

  it("2 oylu modda bir örnek en fazla 2 kişide olabilir", async () => {
    await seed(2);
    const a = await claim("ali", 3, 2);
    const b = await claim("veli", 3, 2);
    const c = await claim("ayse", 3, 2);
    expect(a.sort()).toEqual([1, 2]);
    expect(b.sort()).toEqual([1, 2]);
    expect(c).toEqual([]); // ikisi de zaten 2 kişide
  });

  it("kullanıcıya kendi oyladığı örneği tekrar vermez", async () => {
    await seed(3);
    for (const id of await claim("ali", 3)) await vote(id, "ali", "good");
    expect(await claim("ali", 3)).toEqual([]);
    expect((await claim("veli", 3)).length).toBe(3); // ama başkası ikinci oyu verebilir
  });

  it("yeterli oyu olan örnek kimseye verilmez", async () => {
    await seed(1);
    await vote(1, "ali", "good");
    await vote(1, "veli", "good");
    expect(await claim("ayse", 3, 2)).toEqual([]);
  });

  it("yarım kalmış (1 oylu) örneklere öncelik verir", async () => {
    await vote(17, "ali", "bad");
    const b = await claim("veli", 1, 2);
    expect(b).toEqual([17]);
  });

  it("süresi dolan kilit başkasına verilebilir", async () => {
    await seed(1);
    expect(await claim("ali", 1, 1, 120)).toEqual([1]);
    expect(await claim("veli", 1, 1, 120)).toEqual([]);
    await q("update assignments set assigned_at = now() - interval '5 minutes'");
    expect(await claim("veli", 1, 1, 120)).toEqual([1]);
  });

  it("elde tutulan örnek başkalarınca tamamlanırsa artık verilmez", async () => {
    await seed(1);
    expect(await claim("ali", 3, 2)).toEqual([1]);
    // ali'nin kilidi dururken (ör. süresi dolup başkalarına geçmiş) iki kişi oyladı
    await vote(1, "veli", "good");
    await vote(1, "ayse", "good");
    expect(await claim("ali", 3, 2)).toEqual([]);
  });

  it("admin kararı verilmiş örnek kuyruktan çıkar", async () => {
    await seed(1);
    await q("select set_final_label(1, 'bad', 'admin')");
    expect(await claim("ali", 3)).toEqual([]);
  });

  it("eşzamanlı claim'lerde (race) 1 oylu modda çakışma olmaz", async () => {
    await seed(60);
    const reviewers = Array.from({ length: 20 }, (_, i) => `kisi${i}`);
    const results = await Promise.all(reviewers.map((r) => claim(r, 3, 1)));
    const all = results.flat();
    expect(all).toHaveLength(60);
    expect(new Set(all).size).toBe(60);
  });

  it("eşzamanlı claim'lerde 2 oylu modda hiçbir örnek 2'den fazla kişide olmaz", async () => {
    await seed(15);
    const reviewers = Array.from({ length: 12 }, (_, i) => `kisi${i}`);
    await Promise.all(reviewers.map((r) => claim(r, 3, 2)));
    const rows = await q<{ n: string }>("select count(*) n from assignments group by sample_id");
    expect(rows.every((r) => Number(r.n) <= 2)).toBe(true);
    expect(rows.reduce((s, r) => s + Number(r.n), 0)).toBe(30); // 15 örnek × 2 kişi
  });
});

describe("cast_vote", () => {
  beforeEach(() => seed(3));

  it("oy kaydeder, vote_count'u artırır ve kilidi kaldırır", async () => {
    await claim("ali", 3);
    await vote(1, "ali", "good");
    const [s] = await q<{ vote_count: number }>("select vote_count from samples where id = 1");
    expect(s.vote_count).toBe(1);
    const locks = await q("select * from assignments where sample_id = 1 and reviewer = 'ali'");
    expect(locks).toHaveLength(0);
  });

  it("aynı kişi aynı örneğe tek oy verir; tekrar oylayınca oyu değişir", async () => {
    await vote(1, "ali", "good");
    await vote(1, "ali", "bad");
    const votes = await q<{ label: string }>("select label from votes where sample_id = 1");
    expect(votes).toEqual([{ label: "bad" }]);
    const [s] = await q<{ vote_count: number }>("select vote_count from samples where id = 1");
    expect(s.vote_count).toBe(1);
  });

  it("unique constraint doğrudan insert'te de geçerli", async () => {
    await vote(1, "ali", "good");
    await expect(q("insert into votes (sample_id, reviewer, label) values (1, 'ali', 'bad')")).rejects.toThrow(
      /votes_one_per_reviewer/,
    );
  });

  it("geçersiz etiketi ve olmayan örneği reddeder", async () => {
    await expect(vote(1, "ali", "maybe")).rejects.toThrow(/geçersiz etiket/);
    await expect(vote(999, "ali", "good")).rejects.toThrow(/örnek bulunamadı/);
  });

  it("eşzamanlı oylarda vote_count doğru kalır", async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => vote(2, `kisi${i}`, i % 2 ? "good" : "bad")));
    const [s] = await q<{ vote_count: number }>("select vote_count from samples where id = 2");
    expect(s.vote_count).toBe(10);
  });
});

describe("undo_last_vote", () => {
  beforeEach(() => seed(3));

  it("son oyu siler, örneği geri verir ve kişiye tekrar kilitler", async () => {
    await vote(1, "ali", "good");
    await vote(2, "ali", "bad");
    const [u] = await q<{ id: string; vote_count: number }>("select * from undo_last_vote('ali')");
    expect(Number(u.id)).toBe(2);
    expect(u.vote_count).toBe(0);
    const lock = await q("select * from assignments where sample_id = 2 and reviewer = 'ali'");
    expect(lock).toHaveLength(1);
    // claim, geri alınan örneği tekrar döndürür
    expect(await claim("ali", 3)).toContain(2);
  });

  it("arka arkaya geri alma geriye doğru gider; oy yoksa boş döner", async () => {
    await vote(1, "ali", "good");
    await vote(2, "ali", "bad");
    const first = await q<{ id: string }>("select id from undo_last_vote('ali')");
    const second = await q<{ id: string }>("select id from undo_last_vote('ali')");
    const third = await q("select id from undo_last_vote('ali')");
    expect(first.map((r) => Number(r.id))).toEqual([2]);
    expect(second.map((r) => Number(r.id))).toEqual([1]);
    expect(third).toEqual([]);
  });

  it("başkasının oyuna dokunmaz", async () => {
    await vote(1, "ali", "good");
    await vote(1, "veli", "bad");
    await q("select * from undo_last_vote('ali')");
    const votes = await q<{ reviewer: string }>("select reviewer from votes where sample_id = 1");
    expect(votes).toEqual([{ reviewer: "veli" }]);
  });
});

describe("sample_results", () => {
  beforeEach(() => seed(5));

  it("durumları ve nihai kararı doğru hesaplar", async () => {
    await vote(1, "ali", "good");
    await vote(1, "veli", "good"); // agreed good
    await vote(2, "ali", "good");
    await vote(2, "veli", "bad"); // disputed
    await vote(3, "ali", "bad"); // partial
    await vote(4, "ali", "good");
    await vote(4, "veli", "bad");
    await q("select set_final_label(4, 'bad', 'admin')"); // admin
    const rows = await q<{ sample_id: string; status: string; decision: string | null; votes: object }>(
      "select * from sample_results(2, null)",
    );
    const byId = Object.fromEntries(rows.map((r) => [Number(r.sample_id), r]));
    expect(byId[1]).toMatchObject({ status: "agreed", decision: "good" });
    expect(byId[2]).toMatchObject({ status: "disputed", decision: null, votes: { ali: "good", veli: "bad" } });
    expect(byId[3]).toMatchObject({ status: "partial", decision: "bad" });
    expect(byId[4]).toMatchObject({ status: "admin", decision: "bad" });
    expect(byId[5]).toMatchObject({ status: "pending", decision: null });

    const disputed = await q("select * from sample_results(2, 'disputed')");
    expect(disputed).toHaveLength(1);
  });

  it("1 oylu modda tek oy yeterlidir", async () => {
    await vote(1, "ali", "unsure");
    const [r] = await q<{ status: string; decision: string }>("select * from sample_results(1, null) where sample_id = 1");
    expect(r).toMatchObject({ status: "agreed", decision: "unsure" });
  });

  it("reset_sample oyları siler ve örneği kuyruğa geri koyar", async () => {
    await seed(1);
    await vote(1, "ali", "good");
    await vote(1, "veli", "bad");
    expect(await claim("ayse", 3, 2)).toEqual([]);
    await q("select reset_sample(1)");
    expect(await claim("ayse", 3, 2)).toEqual([1]);
  });
});

describe("progress", () => {
  it("sayıları döndürür", async () => {
    await seed(4);
    await vote(1, "ali", "good");
    await vote(1, "veli", "good");
    await vote(2, "ali", "bad");
    const [p] = await q<Record<string, string>>("select * from progress('ali', 2)");
    expect(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, Number(v)]))).toEqual({
      my_votes: 2,
      remaining_for_me: 2, // 3 ve 4
      total_samples: 4,
      completed_samples: 1,
      total_votes: 3,
    });
  });
});

describe("archive_current_dataset", () => {
  beforeEach(async () => {
    await seed(5);
    await q("truncate datasets");
  });

  it("şu anki setin sıralamasını ve sayılarını dondurur, seti kapatır", async () => {
    await q("insert into datasets (id, name) values (1, 'Set 1')");
    for (const id of [1, 2, 3]) await vote(id, "ali", "good");
    await vote(1, "ayse", "good");
    await vote(2, "ayse", "bad");
    const [{ archive_current_dataset: id }] = await q<{ archive_current_dataset: number }>(
      "select archive_current_dataset(2)",
    );
    expect(id).toBe(1);
    const [d] = await q<Record<string, unknown>>("select * from datasets where id = 1");
    expect(d.ended_at).not.toBeNull();
    expect(d.total_samples).toBe(5);
    expect(d.total_votes).toBe(5);
    expect(d.completed_samples).toBe(2); // 1 ve 2 numaralı örnekler 2 oy aldı
    const lb = d.leaderboard as { reviewer: string; total: number; good: number; bad: number }[];
    expect(lb.map((r) => [r.reviewer, r.total, r.good, r.bad])).toEqual([
      ["ali", 3, 3, 0],
      ["ayse", 2, 1, 1],
    ]);
    // oylara dokunmaz
    expect((await q("select * from votes")).length).toBe(5);
  });

  it("açık set yoksa null döner; aynı anda iki açık set olamaz", async () => {
    const [r] = await q<{ archive_current_dataset: number | null }>("select archive_current_dataset(2)");
    expect(r.archive_current_dataset).toBeNull();
    await q("insert into datasets (id, name) values (1, 'Set 1')");
    await expect(q("insert into datasets (id, name) values (2, 'Set 2')")).rejects.toThrow();
  });
});

describe("karar yetkilileri", () => {
  beforeEach(async () => {
    await seed(3);
    await q("truncate authority_reviewers");
    await q("insert into authority_reviewers values ('cengizhan')");
  });
  const final = async (id: number) =>
    (await q<{ final_label: string | null; final_by: string | null }>(
      "select final_label, final_by from samples where id = $1", [id]))[0];

  it("yetkilinin oyu çelişirse admin kararı olur (önce ya da sonra oy versin)", async () => {
    await vote(1, "cengizhan", "good");
    await vote(1, "ali", "bad");
    expect(await final(1)).toEqual({ final_label: "good", final_by: "oy:cengizhan" });
    await vote(2, "ali", "bad");
    await vote(2, "Cengizhan", "unsure"); // büyük/küçük harf fark etmez
    expect(await final(2)).toEqual({ final_label: "unsure", final_by: "oy:Cengizhan" });
  });

  it("oylar uyuşursa ya da yetkili oy vermediyse karar yazılmaz", async () => {
    await vote(1, "cengizhan", "good");
    await vote(1, "ali", "good");
    await vote(2, "ali", "good");
    await vote(2, "ayse", "bad");
    expect(await final(1)).toEqual({ final_label: null, final_by: null });
    expect(await final(2)).toEqual({ final_label: null, final_by: null });
  });

  it("yetkili oyunu değiştirir ya da geri alırsa karar güncellenir", async () => {
    await vote(1, "cengizhan", "good");
    await vote(1, "ali", "bad");
    await vote(1, "cengizhan", "bad"); // artık uyuşuyor
    expect(await final(1)).toEqual({ final_label: null, final_by: null });
    await vote(1, "cengizhan", "good");
    expect((await final(1)).final_label).toBe("good");
    await q("select * from undo_last_vote('cengizhan')");
    expect(await final(1)).toEqual({ final_label: null, final_by: null });
  });

  it("admin sayfası kararını ezmez", async () => {
    await q("select set_final_label(1, 'bad', 'admin')");
    await vote(1, "ali", "bad");
    await vote(1, "cengizhan", "good");
    expect(await final(1)).toEqual({ final_label: "bad", final_by: "admin" });
  });
});

describe("yetkiler (anon anahtarı sızsa bile)", () => {
  it("anon rolü tabloları okuyamaz ve fonksiyonları çağıramaz", async () => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role anon");
      await expect(c.query("select * from samples")).rejects.toThrow(/permission denied/);
      await c.query("rollback");
      await c.query("begin");
      await c.query("set local role anon");
      await expect(c.query("select * from claim_samples('x', 1, 1, 60)")).rejects.toThrow(/permission denied/);
      await c.query("rollback");
      await c.query("begin");
      await c.query("set local role authenticated");
      await expect(c.query("select * from cast_vote(1, 'x', 'good')")).rejects.toThrow(/permission denied/);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("anon rolü datasets tablosunu okuyamaz ve arşivleyemez", async () => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role anon");
      await expect(c.query("select * from datasets")).rejects.toThrow();
    } finally {
      await c.query("rollback");
    }
    try {
      await c.query("begin");
      await c.query("set local role anon");
      await expect(c.query("select archive_current_dataset(2)")).rejects.toThrow();
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("service_role fonksiyonları çağırabilir", async () => {
    await seed(1);
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role service_role");
      const r = await c.query("select id from claim_samples('x', 1, 1, 60)");
      expect(r.rows).toHaveLength(1);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("is_authority_reviewer", () => {
  beforeEach(async () => {
    await q("truncate authority_reviewers");
    await q("insert into authority_reviewers values ('cengizhan')");
  });
  const check = async (name: string) =>
    (await q<{ r: boolean }>("select is_authority_reviewer($1) r", [name]))[0].r;

  it("listedeki isim için (birebir ya da farklı harf büyüklüğüyle) true döner", async () => {
    expect(await check("cengizhan")).toBe(true);
    expect(await check("Cengizhan")).toBe(true);
    expect(await check("CENGIZHAN")).toBe(true);
  });

  it("listede olmayan isim için false döner", async () => {
    expect(await check("ali")).toBe(false);
    expect(await check("cengizhan ")).toBe(false);
    expect(await check("")).toBe(false);
  });
});

describe("login_blocked / record_login_failure", () => {
  beforeEach(() => q("truncate login_failures"));
  const blocked = async (key: string) => (await q<{ b: boolean }>("select login_blocked($1) b", [key]))[0].b;
  const fail = (key: string, n = 1) =>
    Promise.all(Array.from({ length: n }, () => q("select record_login_failure($1)", [key])));

  it("9 hatalı denemede engellenmez, 10'da engellenir", async () => {
    await fail("team:1.2.3.4", 9);
    expect(await blocked("team:1.2.3.4")).toBe(false);
    await fail("team:1.2.3.4");
    expect(await blocked("team:1.2.3.4")).toBe(true);
  });

  it("anahtarlar birbirinden bağımsızdır", async () => {
    await fail("team:1.2.3.4", 10);
    expect(await blocked("team:1.2.3.4")).toBe(true);
    expect(await blocked("admin:1.2.3.4")).toBe(false);
    expect(await blocked("team:5.6.7.8")).toBe(false);
  });

  it("pencereden eski hatalar sayılmaz", async () => {
    await q(
      "insert into login_failures (key, at) select 'team:1.2.3.4', now() - interval '20 minutes' from generate_series(1, 10)",
    );
    expect(await blocked("team:1.2.3.4")).toBe(false);
    await fail("team:1.2.3.4", 9);
    expect(await blocked("team:1.2.3.4")).toBe(false);
    await fail("team:1.2.3.4");
    expect(await blocked("team:1.2.3.4")).toBe(true);
  });

  it("p_max ve p_window_seconds parametreleri uygulanır", async () => {
    await fail("team:1.2.3.4", 3);
    const [a] = await q<{ b: boolean }>("select login_blocked('team:1.2.3.4', 3) b");
    expect(a.b).toBe(true);
    await q("update login_failures set at = now() - interval '2 minutes'");
    const [b] = await q<{ b: boolean }>("select login_blocked('team:1.2.3.4', 3, 60) b");
    expect(b.b).toBe(false);
  });

  it("record_login_failure 1 günden eski kayıtları siler", async () => {
    await q("insert into login_failures (key, at) values ('eski', now() - interval '2 days')");
    await q("insert into login_failures (key, at) values ('yarim', now() - interval '2 hours')");
    await fail("yeni");
    const keys = (await q<{ key: string }>("select key from login_failures order by key")).map((r) => r.key);
    expect(keys).toEqual(["yarim", "yeni"]);
  });
});

describe("yetkiler: giriş sınırı ve yetkili fonksiyonları", () => {
  async function asRole<T>(role: string, fn: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(`set local role ${role}`);
      return await fn(c);
    } finally {
      await c.query("rollback");
      c.release();
    }
  }

  it("anon rolü login_failures tablosunu okuyamaz", async () => {
    await asRole("anon", async (c) => {
      await expect(c.query("select * from login_failures")).rejects.toThrow(/permission denied/);
    });
  });

  it.each([
    ["is_authority_reviewer('x')"],
    ["login_blocked('x')"],
    ["record_login_failure('x')"],
  ])("anon rolü %s çağıramaz", async (call) => {
    await asRole("anon", async (c) => {
      await expect(c.query(`select ${call}`)).rejects.toThrow(/permission denied/);
    });
  });

  it("service_role bu fonksiyonları çağırabilir", async () => {
    await asRole("service_role", async (c) => {
      expect((await c.query("select is_authority_reviewer('x') r")).rows[0].r).toBe(false);
      await c.query("select record_login_failure('yetki-testi')");
      expect((await c.query("select login_blocked('yetki-testi') b")).rows[0].b).toBe(false);
    });
  });
});

describe("fonksiyon güvenliği", () => {
  it("public şemasındaki her fonksiyonun search_path'i boş olarak ayarlı", async () => {
    const rows = await q<{ proname: string; proconfig: string[] | null }>(
      `select p.proname, p.proconfig
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    const bad = rows.filter((r) => !r.proconfig?.includes('search_path=""')).map((r) => r.proname);
    expect(bad).toEqual([]);
  });
});
