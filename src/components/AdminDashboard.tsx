"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SampleCard, type SampleCardHandle } from "./SampleCard";
import { Legend, ViewControls, shortName, useViewSettings } from "./ViewControls";
import { ApiError, api, fmt } from "./api";
import type { Label, SampleResult } from "@/lib/types";

interface ReviewerStat {
  reviewer: string;
  total: number;
  good: number;
  bad: number;
  unsure: number;
  last_vote: string | null;
}
interface StatusCount {
  status: string;
  decision: string | null;
  n: number;
}
interface Stats {
  requiredVotes: number;
  reviewers: ReviewerStat[];
  statuses: StatusCount[];
}
type Item = SampleResult & { imageUrl: string; maskUrl: string };
interface Page {
  total: number;
  page: number;
  pageSize: number;
  items: Item[];
}

const LABEL_TR: Record<Label, string> = { good: "İyi", bad: "Kötü", unsure: "Emin değil" };
const STATUS_TR: Record<string, string> = {
  admin: "Admin kararı",
  pending: "Oy yok",
  partial: "Eksik oy",
  disputed: "Anlaşmazlık",
  agreed: "Uzlaşı",
};

interface Tab {
  id: string;
  label: string;
  status?: string;
  decision?: Label;
}
const TABS: Tab[] = [
  { id: "disputed", label: "Anlaşmazlık", status: "disputed" },
  { id: "bad", label: "Kötü", decision: "bad" },
  { id: "unsure", label: "Emin değil", decision: "unsure" },
  { id: "admin", label: "Admin kararı", status: "admin" },
  { id: "all", label: "Tümü" },
];

const PAGE_SIZE = 24;

export function AdminDashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [tab, setTab] = useState<Tab>(TABS[0]);
  const [pageNo, setPageNo] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handle = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) window.location.reload();
    else setError(e instanceof Error ? e.message : String(e));
  }, []);

  const loadStats = useCallback(() => {
    api<Stats>("/api/admin/stats").then(setStats, handle);
  }, [handle]);

  const loadPage = useCallback(() => {
    const qs = new URLSearchParams({ page: String(pageNo), pageSize: String(PAGE_SIZE) });
    if (tab.status) qs.set("status", tab.status);
    if (tab.decision) qs.set("decision", tab.decision);
    return api<Page>(`/api/admin/samples?${qs}`).then(setPage, handle);
  }, [tab, pageNo, handle]);

  useEffect(loadStats, [loadStats]);
  useEffect(() => {
    loadPage();
  }, [loadPage]);

  const decide = useCallback(
    async (item: Item, action: "final" | "clear" | "reset", label?: Label) => {
      try {
        await api("/api/admin/decide", { sampleId: item.sample_id, action, label });
        loadStats();
        await loadPage();
      } catch (e) {
        handle(e);
      }
    },
    [loadStats, loadPage, handle],
  );

  const logout = async () => {
    await fetch("/api/admin/logout", { method: "POST" });
    window.location.reload();
  };

  const s = summarize(stats);

  return (
    <div className="admin">
      <header className="admin-head">
        <h1 className="brand">
          Seg<span>Swipe</span> <small>yönetim</small>
        </h1>
        <div className="admin-head-actions">
          <button
            className="btn"
            onClick={() => {
              loadStats();
              loadPage();
            }}
          >
            Yenile
          </button>
          <a className="btn primary" href="/api/admin/export">
            CSV indir
          </a>
          <button className="btn ghost" onClick={logout}>
            Çıkış
          </button>
        </div>
      </header>

      {error && (
        <p className="error" onClick={() => setError(null)}>
          {error}
        </p>
      )}

      <section className="tiles" aria-label="Özet">
        <Tile label="Toplam örnek" value={s ? fmt(s.total) : "–"} />
        <Tile
          label={`Tamamlanan (${stats?.requiredVotes ?? "–"} oy)`}
          value={s ? fmt(s.completed) : "–"}
          sub={s && s.total ? `%${((s.completed / s.total) * 100).toFixed(1)}` : undefined}
        />
        <Tile label="Anlaşmazlık" value={s ? fmt(s.disputed) : "–"} />
        <Tile label="Kötü" value={s ? fmt(s.bad) : "–"} />
        <Tile label="Emin değil" value={s ? fmt(s.unsure) : "–"} />
        <Tile label="Eksik oy / oy yok" value={s ? `${fmt(s.partial)} / ${fmt(s.pending)}` : "–"} />
      </section>

      <section className="panel wide">
        <div className="section-head">
          <h2>Kişi bazında oylar</h2>
          <div className="legend plain" aria-label="Lejant">
            <span className="chip">
              <i style={{ background: "var(--good)" }} />
              İyi
            </span>
            <span className="chip">
              <i style={{ background: "var(--bad)" }} />
              Kötü
            </span>
            <span className="chip">
              <i style={{ background: "var(--unsure)" }} />
              Emin değil
            </span>
          </div>
        </div>
        {stats && stats.reviewers.length === 0 ? (
          <p className="muted">Henüz oy yok.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Kişi</th>
                <th className="num">Toplam</th>
                <th className="bar-col">Dağılım</th>
                <th className="num">İyi</th>
                <th className="num">Kötü</th>
                <th className="num">Emin değil</th>
                <th className="num hide-sm">Son oy</th>
              </tr>
            </thead>
            <tbody>
              {stats?.reviewers.map((r) => (
                <tr key={r.reviewer}>
                  <td>{r.reviewer}</td>
                  <td className="num">{fmt(Number(r.total))}</td>
                  <td className="bar-col">
                    <SegBar good={Number(r.good)} bad={Number(r.bad)} unsure={Number(r.unsure)} name={r.reviewer} />
                  </td>
                  <td className="num">{fmt(Number(r.good))}</td>
                  <td className="num">{fmt(Number(r.bad))}</td>
                  <td className="num">{fmt(Number(r.unsure))}</td>
                  <td className="num hide-sm muted">{r.last_vote ? timeAgo(r.last_vote) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel wide">
        <div className="section-head">
          <div className="segmented" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab.id === t.id}
                className={tab.id === t.id ? "active" : ""}
                onClick={() => {
                  setTab(t);
                  setPageNo(0);
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          {page && (
            <Pager
              page={pageNo}
              total={page.total}
              pageSize={PAGE_SIZE}
              onPage={(p) => {
                setPageNo(p);
              }}
            />
          )}
        </div>

        {page && page.items.length === 0 && <p className="muted">Bu listede örnek yok.</p>}
        <div className="grid">
          {page?.items.map((it, i) => (
            <button key={it.sample_id} className="thumb" onClick={() => setOpenIdx(i)}>
              <div className="thumb-img">
                <img src={it.imageUrl} alt="" loading="lazy" />
                <img src={it.maskUrl} alt="" loading="lazy" className="thumb-mask" />
              </div>
              <div className="thumb-meta">
                <span className="thumb-name">{shortName(it.image_path)}</span>
                <VoteChips votes={it.votes} />
                <span className={`status status-${it.status}`}>
                  {STATUS_TR[it.status]}
                  {it.decision ? ` · ${LABEL_TR[it.decision]}` : ""}
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>

      {openIdx !== null && page?.items[openIdx] && (
        <AdminViewer
          item={page.items[openIdx]}
          index={openIdx}
          count={page.items.length}
          onClose={() => setOpenIdx(null)}
          onNav={(d) => setOpenIdx((i) => (i === null ? null : Math.min(page.items.length - 1, Math.max(0, i + d))))}
          onDecide={decide}
        />
      )}
    </div>
  );
}

function summarize(stats: Stats | null) {
  if (!stats) return null;
  let total = 0,
    completed = 0,
    disputed = 0,
    bad = 0,
    unsure = 0,
    partial = 0,
    pending = 0;
  for (const r of stats.statuses) {
    const n = Number(r.n);
    total += n;
    if (r.status === "agreed" || r.status === "admin") completed += n;
    if (r.status === "disputed") {
      disputed += n;
      completed += n; // yeterli oy almış ama uyuşmuyor
    }
    if (r.status === "partial") partial += n;
    if (r.status === "pending") pending += n;
    if (r.status !== "partial" && r.decision === "bad") bad += n;
    if (r.status !== "partial" && r.decision === "unsure") unsure += n;
  }
  return { total, completed, disputed, bad, unsure, partial, pending };
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="tile">
      <span className="tile-label">{label}</span>
      <span className="tile-value">{value}</span>
      {sub && <span className="tile-sub">{sub}</span>}
    </div>
  );
}

/** Thin segmented bar: one whole (reviewer's votes) split into good/bad/unsure. */
function SegBar({ good, bad, unsure, name }: { good: number; bad: number; unsure: number; name: string }) {
  const total = good + bad + unsure;
  if (total === 0) return null;
  const parts: [Label, number][] = (
    [
      ["good", good],
      ["bad", bad],
      ["unsure", unsure],
    ] as [Label, number][]
  ).filter(([, v]) => v > 0);
  const pct = (v: number) => `%${Math.round((v / total) * 100)}`;
  return (
    <div
      className="segbar"
      role="img"
      aria-label={`${name}: ${parts.map(([l, v]) => `${LABEL_TR[l]} ${v} (${pct(v)})`).join(", ")}`}
    >
      {parts.map(([l, v]) => (
        <span
          key={l}
          className={`seg seg-${l}`}
          style={{ flexGrow: v }}
          title={`${LABEL_TR[l]}: ${fmt(v)} (${pct(v)})`}
        />
      ))}
    </div>
  );
}

function VoteChips({ votes }: { votes: Record<string, Label> }) {
  const entries = Object.entries(votes ?? {});
  if (entries.length === 0) return <span className="muted small">oy yok</span>;
  return (
    <span className="votes">
      {entries.map(([who, l]) => (
        <span key={who} className={`vote vote-${l}`} title={`${who}: ${LABEL_TR[l]}`}>
          {l === "good" ? "✓" : l === "bad" ? "✗" : "?"} {who}
        </span>
      ))}
    </span>
  );
}

function Pager({
  page,
  total,
  pageSize,
  onPage,
}: {
  page: number;
  total: number;
  pageSize: number;
  onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="pager">
      <button className="btn ghost" disabled={page === 0} onClick={() => onPage(page - 1)} aria-label="Önceki sayfa">
        ‹
      </button>
      <span className="muted small">
        {fmt(total)} örnek · sayfa {page + 1}/{pages}
      </span>
      <button
        className="btn ghost"
        disabled={page + 1 >= pages}
        onClick={() => onPage(page + 1)}
        aria-label="Sonraki sayfa"
      >
        ›
      </button>
    </div>
  );
}

function AdminViewer({
  item,
  index,
  count,
  onClose,
  onNav,
  onDecide,
}: {
  item: Item;
  index: number;
  count: number;
  onClose: () => void;
  onNav: (delta: number) => void;
  onDecide: (item: Item, action: "final" | "clear" | "reset", label?: Label) => Promise<void>;
}) {
  const view = useViewSettings();
  const cardRef = useRef<SampleCardHandle>(null);
  const [busy, setBusy] = useState(false);

  const act = useCallback(
    async (action: "final" | "clear" | "reset", label?: Label) => {
      setBusy(true);
      await onDecide(item, action, label);
      setBusy(false);
    },
    [item, onDecide],
  );

  const keys = useRef({ act, onClose, onNav, toggleMask: view.toggleMask });
  keys.current = { act, onClose, onNav, toggleMask: view.toggleMask };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (e.key === "Escape") keys.current.onClose();
      else if (e.key === "ArrowLeft") keys.current.act("final", "bad");
      else if (e.key === "ArrowRight") keys.current.act("final", "good");
      else if (e.key === "ArrowUp") keys.current.act("final", "unsure");
      else if (k === "j" || e.key === "PageDown") keys.current.onNav(1);
      else if (k === "k" || e.key === "PageUp") keys.current.onNav(-1);
      else if (k === "m") keys.current.toggleMask();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Örnek inceleme">
      <div className="modal-body">
        <div className="modal-head">
          <div>
            <strong>{shortName(item.image_path)}</strong>{" "}
            <span className="muted small">
              #{item.sample_id} · {item.split} · {index + 1}/{count}
            </span>
          </div>
          <div className="modal-nav">
            <button className="btn ghost" onClick={() => onNav(-1)} disabled={index === 0} aria-label="Önceki (K)">
              ‹
            </button>
            <button
              className="btn ghost"
              onClick={() => onNav(1)}
              disabled={index + 1 >= count}
              aria-label="Sonraki (J)"
            >
              ›
            </button>
            <button className="btn ghost" onClick={onClose} aria-label="Kapat (Esc)">
              ✕
            </button>
          </div>
        </div>

        <div className="modal-deck">
          <SampleCard
            key={item.sample_id}
            ref={cardRef}
            imageUrl={item.imageUrl}
            maskUrl={item.maskUrl}
            aspect={4 / 3}
            viewMode={view.viewMode}
            maskOpacity={view.maskOpacity}
            interactive
            swipeEnabled={false}
          >
            <div className="card-legend">
              <Legend />
            </div>
          </SampleCard>
        </div>

        <ViewControls {...view} />

        <div className="modal-info">
          <VoteChips votes={item.votes} />
          <span className={`status status-${item.status}`}>
            {STATUS_TR[item.status]}
            {item.decision ? ` · ${LABEL_TR[item.decision]}` : ""}
          </span>
        </div>

        <div className="modal-actions">
          <button className="btn bad" disabled={busy} onClick={() => act("final", "bad")}>
            ✗ Kötü
          </button>
          <button className="btn unsure" disabled={busy} onClick={() => act("final", "unsure")}>
            ? Emin değil
          </button>
          <button className="btn good" disabled={busy} onClick={() => act("final", "good")}>
            ✓ İyi
          </button>
        </div>
        <div className="modal-actions secondary">
          <button className="btn ghost" disabled={busy || !item.final_label} onClick={() => act("clear")}>
            Admin kararını kaldır
          </button>
          <button
            className="btn ghost"
            disabled={busy}
            onClick={() => act("reset")}
            title="Tüm oyları siler; örnek tekrar ekibin kuyruğuna girer"
          >
            Oyları sıfırla → tekrar kuyruğa
          </button>
        </div>
        <p className="hint">
          <kbd>←</kbd> kötü · <kbd>→</kbd> iyi · <kbd>↑</kbd> emin değil · <kbd>J</kbd>/<kbd>K</kbd> sonraki/önceki ·{" "}
          <kbd>M</kbd> maske · <kbd>Esc</kbd> kapat
        </p>
      </div>
    </div>
  );
}

function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "az önce";
  if (s < 3600) return `${Math.floor(s / 60)} dk önce`;
  if (s < 86400) return `${Math.floor(s / 3600)} sa önce`;
  return `${Math.floor(s / 86400)} gün önce`;
}
