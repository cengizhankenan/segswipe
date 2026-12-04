"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, fmt } from "./api";
import type { Progress } from "@/lib/types";

interface Row {
  reviewer: string;
  total: number;
  good: number;
  bad: number;
  unsure: number;
  lastVote: string | null;
}
interface DatasetInfo {
  id: number;
  name: string;
  startedAt: string;
  endedAt: string | null;
  current: boolean;
}
interface Data {
  rows: Row[];
  progress: Progress;
  at: string;
  /** Yüklenmiş tüm veri setleri (yeniden eskiye); eski sunucuda yok */
  datasets?: DatasetInfo[];
  dataset?: number | null;
  /** true: bitmiş bir setin donmuş sıralaması */
  archived?: boolean;
}

const POLL_MS = 15_000;
const ACTIVE_MS = 3 * 60 * 1000; // son 3 dk içinde oy verdiyse "aktif"
const MEDALS = ["🥇", "🥈", "🥉"];

export function Leaderboard({ me, onClose }: { me: string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // null = şu anki (canlı) set; sayı = geçmiş bir veri seti
  const [sel, setSel] = useState<number | null>(null);
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const archive = useRef(new Map<number, Data>()); // bitmiş setler değişmez: bir kez çek

  const load = useCallback(async () => {
    try {
      if (sel != null && archive.current.has(sel)) {
        setData(archive.current.get(sel)!);
        return;
      }
      const d = await api<Data>(sel == null ? "/api/leaderboard" : `/api/leaderboard?dataset=${sel}`);
      if (d.archived && d.dataset != null) archive.current.set(d.dataset, d);
      if (d.datasets) setDatasets(d.datasets);
      setData(d);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [sel]);

  // Açıkken ve sekme görünürken 15 sn'de bir yenile (geçmiş bir set seçiliyse yenilemeye gerek yok)
  useEffect(() => {
    load();
    const id = window.setInterval(() => {
      if (sel == null && document.visibilityState === "visible") load();
    }, POLL_MS);
    const tick = window.setInterval(() => setNow(Date.now()), 5_000);
    const onVis = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(id);
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load, sel]);

  const archived = !!data?.archived;
  // seçim değişince eski setin verisi bir an yeni başlıkla görünmesin
  const shown = data && (sel == null ? !data.archived : data.dataset === sel) ? data : null;

  const rows = shown?.rows ?? [];
  const max = Math.max(1, ...rows.map((r) => r.total));
  const p = shown?.progress;
  const teamPct = p && p.totalSamples > 0 ? (p.completedSamples / p.totalSamples) * 100 : 0;
  const isActive = (r: Row) => !archived && !!r.lastVote && now - new Date(r.lastVote).getTime() < ACTIVE_MS;
  const active = rows.filter(isActive).length;

  // Eşit oyda aynı sıra
  let lastTotal = -1;
  let lastRank = 0;
  const ranked = rows.map((r, i) => {
    const rank = r.total === lastTotal ? lastRank : i + 1;
    lastTotal = r.total;
    lastRank = rank;
    return { ...r, rank };
  });

  return (
    <aside className="lb-panel" aria-label="Sıralama">
      <div className="lb-head">
        <h2>
          🏆 Sıralama{" "}
          {archived ? (
            <span className="lb-live lb-archived" title="Bitmiş veri setinin son sıralaması">
              arşiv
            </span>
          ) : (
            <span className="lb-live" title="15 saniyede bir güncellenir">
              canlı
            </span>
          )}
        </h2>
        <button className="lb-close" onClick={onClose} aria-label="Sıralamayı kapat (L)" title="Kapat (L)">
          ✕
        </button>
      </div>

      {datasets.length > 1 && (
        <label className="lb-dataset">
          <span className="muted small">Veri seti</span>
          <select
            value={sel ?? ""}
            onChange={(e) => setSel(e.target.value === "" ? null : Number(e.target.value))}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {datasets.map((d) => (
              <option key={d.id} value={d.current ? "" : d.id}>
                {d.name}
                {d.current ? " · şu an" : ` · ${day(d.startedAt)}–${day(d.endedAt!)}`}
              </option>
            ))}
          </select>
        </label>
      )}

      {p && (
        <div className="lb-team">
          <div className="lb-team-row">
            <span>Ekip</span>
            <strong>
              {fmt(p.completedSamples)} / {fmt(p.totalSamples)} örnek
            </strong>
          </div>
          <div className="lb-teambar" role="progressbar" aria-valuenow={Math.round(teamPct)} aria-label="Ekip ilerlemesi">
            <div style={{ width: `${teamPct}%` }} />
          </div>
          <div className="lb-team-row muted small">
            <span>%{teamPct.toFixed(1)} tamamlandı</span>
            <span>
              {fmt(p.totalVotes)} oy{archived ? ` · ${fmt(rows.length)} kişi` : ` · ${active} kişi aktif`}
            </span>
          </div>
        </div>
      )}

      {error && <p className="error small">{error}</p>}
      {!shown && !error && (
        <div className="lb-empty">
          <div className="spinner" />
        </div>
      )}
      {shown && rows.length === 0 && (
        <p className="muted lb-empty">{archived ? "Bu sette oy yok." : "Henüz oy yok. İlk sen ol!"}</p>
      )}

      <ol className="lb-list">
        {ranked.map((r) => {
          const isMe = r.reviewer === me;
          const activeNow = isActive(r);
          return (
            <li key={r.reviewer} className={`lb-row${isMe ? " me" : ""}`}>
              <span className="lb-rank">{r.rank <= 3 ? MEDALS[r.rank - 1] : r.rank}</span>
              <div className="lb-body">
                <div className="lb-line">
                  <span className="lb-name">
                    {activeNow && <i className="lb-dot" title="Son 3 dakikada oy verdi" />}
                    {r.reviewer}
                    {isMe && <span className="lb-you">sen</span>}
                  </span>
                  <span className="lb-total">{fmt(r.total)}</span>
                </div>
                <div className="lb-bar" aria-hidden>
                  <div style={{ width: `${(r.total / max) * 100}%` }} />
                </div>
                <div className="lb-split">
                  <span title="İyi">
                    <i className="sw sw-good" />
                    {fmt(r.good)}
                  </span>
                  <span title="Kötü">
                    <i className="sw sw-bad" />
                    {fmt(r.bad)}
                  </span>
                  <span title="Emin değil">
                    <i className="sw sw-unsure" />
                    {fmt(r.unsure)}
                  </span>
                  <span className="lb-when">{r.lastVote ? (archived ? day(r.lastVote) : ago(now, r.lastVote)) : ""}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      {shown && (
        <p className="lb-foot muted small">
          {archived
            ? `${day(datasets.find((d) => d.id === shown.dataset)?.startedAt ?? shown.at)} – ${day(shown.at)} · son sıralama`
            : `${Math.max(0, Math.round((now - new Date(shown.at).getTime()) / 1000))} sn önce güncellendi`}
        </p>
      )}
    </aside>
  );
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("tr-TR", { day: "numeric", month: "short" });
}

function ago(now: number, iso: string): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "az önce";
  if (s < 3600) return `${Math.floor(s / 60)} dk önce`;
  if (s < 86400) return `${Math.floor(s / 3600)} sa önce`;
  return `${Math.floor(s / 86400)} gün önce`;
}
