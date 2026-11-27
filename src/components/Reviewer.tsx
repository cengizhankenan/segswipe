"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SampleCard, type SampleCardHandle } from "./SampleCard";
import { Legend, ViewControls, shortName, useViewSettings } from "./ViewControls";
import { Leaderboard } from "./Leaderboard";
import { Celebration } from "./Celebration";
import { ApiError, api, fmt } from "./api";
import { isAllDone, type ClientSample, type Label, type Progress, type QueueResponse, type UndoResponse } from "@/lib/types";

const HEARTBEAT_MS = 45_000; // kilitleri tazele (LOCK_SECONDS'tan kısa olmalı)
const IDLE_RETRY_MS = 20_000; // "bitti" ekranında yeni örnek var mı diye bak

export function Reviewer({ name }: { name: string }) {
  const [queue, setQueue] = useState<ClientSample[]>([]);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [pending, setPending] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [topReady, setTopReady] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [historyLen, setHistoryLen] = useState(0);
  // Sıralama paneli: geniş ekranda varsayılan açık, telefonda kapalı; tercih hatırlanır
  const [lbOpen, setLbOpen] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem("segswipe.leaderboard");
    setLbOpen(saved === null ? window.matchMedia("(min-width: 1100px)").matches : saved === "1");
  }, []);
  const toggleLb = useCallback(() => {
    setLbOpen((o) => {
      localStorage.setItem("segswipe.leaderboard", o ? "0" : "1");
      return !o;
    });
  }, []);
  const view = useViewSettings();

  const topRef = useRef<SampleCardHandle>(null);
  const voted = useRef(new Set<number>()); // bu oturumda oylanan (sunucuya gitmekte olanlar dahil)
  const history = useRef<ClientSample[]>([]); // geri alma yığını
  const chain = useRef<Promise<void>>(Promise.resolve()); // istekleri sırayla gönder
  const pendingRef = useRef(0);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  /** Queue a request; requests run strictly in order so votes/undo never reorder. */
  const run = useCallback(
    (fn: () => Promise<void>) => {
      pendingRef.current++;
      setPending((p) => p + 1);
      chain.current = chain.current
        .then(fn)
        .catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 401) {
            window.location.href = "/login";
            return;
          }
          showToast(e instanceof Error ? e.message : "Bir hata oluştu");
        })
        .finally(() => {
          pendingRef.current--;
          setPending((p) => p - 1);
        });
    },
    [showToast],
  );

  /** Merge the server's view of "my locked samples" into the local queue. */
  const merge = useCallback((server: ClientSample[]) => {
    setQueue((prev) => {
      const serverIds = new Set(server.map((s) => s.id));
      // Yerel sırayı ve (önceden yüklenmiş) URL'leri koru; ekrandaki kartı asla düşürme
      const kept = prev.filter((s, i) => !voted.current.has(s.id) && (i === 0 || serverIds.has(s.id)));
      const keptIds = new Set(kept.map((s) => s.id));
      const added = server.filter((s) => !keptIds.has(s.id) && !voted.current.has(s.id));
      return [...kept, ...added];
    });
  }, []);

  const retryTimer = useRef<number | undefined>(undefined);
  const refresh = useCallback(
    (attempt = 0) => {
      run(async () => {
        try {
          const r = await api<QueueResponse>("/api/queue", {});
          merge(r.queue);
          setProgress(r.progress);
          setLoaded(true);
        } catch (e) {
          // Sunucu kısa süreli meşgulse sessizce birkaç kez tekrar dene
          if (!(e instanceof ApiError && e.status === 401) && attempt < 5) {
            window.clearTimeout(retryTimer.current);
            retryTimer.current = window.setTimeout(() => refresh(attempt + 1), 1500 * (attempt + 1));
            return;
          }
          throw e;
        }
      });
    },
    [run, merge],
  );

  const commitVote = useCallback(
    (sample: ClientSample, label: Label) => {
      voted.current.add(sample.id);
      history.current.push(sample);
      if (history.current.length > 100) history.current.shift();
      setHistoryLen(history.current.length);
      setQueue((prev) => prev.filter((s) => s.id !== sample.id));
      setProgress((p) => p && { ...p, myVotes: p.myVotes + 1, remainingForMe: Math.max(0, p.remainingForMe - 1) });

      run(async () => {
        try {
          const r = await api<QueueResponse>("/api/vote", { sampleId: sample.id, label });
          merge(r.queue);
          setProgress(r.progress);
        } catch (e) {
          // Oy kaydedilemedi → kartı geri getir
          voted.current.delete(sample.id);
          history.current = history.current.filter((s) => s.id !== sample.id);
          setHistoryLen(history.current.length);
          setQueue((prev) => [sample, ...prev.filter((s) => s.id !== sample.id)]);
          throw new Error(`Oy kaydedilemedi: ${(e as Error).message}`);
        }
      });
    },
    [run, merge],
  );

  const undo = useCallback(() => {
    const last = history.current.pop();
    setHistoryLen(history.current.length);
    if (last) {
      // Hemen göster (URL'ler hâlâ geçerli), sunucu onaylayınca düzelt
      voted.current.delete(last.id);
      setQueue((prev) => [last, ...prev.filter((s) => s.id !== last.id)]);
      setProgress((p) => p && { ...p, myVotes: Math.max(0, p.myVotes - 1), remainingForMe: p.remainingForMe + 1 });
    }
    run(async () => {
      const r = await api<UndoResponse>("/api/undo", {});
      const u = r.undone;
      if (last && (!u || u.id !== last.id)) {
        // Sunucu başka bir oyu geri aldı (ör. başka cihazdan oy verilmiş)
        voted.current.add(last.id);
        setQueue((prev) => prev.filter((s) => s.id !== last.id));
      }
      if (u && (!last || u.id !== last.id)) {
        voted.current.delete(u.id);
        setQueue((prev) => [u, ...prev.filter((s) => s.id !== u.id)]);
      }
      merge(r.queue);
      setProgress(r.progress);
      if (!u) showToast("Geri alınacak oy yok");
    });
  }, [run, merge, showToast]);

  const logout = useCallback(async () => {
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    window.location.href = "/login";
  }, []);

  // İlk yükleme
  useEffect(() => {
    refresh();
  }, [refresh]);

  // Kilit tazeleme / boşta yeni örnek kontrolü
  const empty = loaded && queue.length === 0;
  useEffect(() => {
    const id = window.setInterval(
      () => {
        if (document.visibilityState === "visible" && pendingRef.current === 0) refresh();
      },
      empty ? IDLE_RETRY_MS : HEARTBEAT_MS,
    );
    return () => window.clearInterval(id);
  }, [refresh, empty]);

  // Yeni yayın çıktıysa sayfayı yenile (eski kodla çalışmaya devam edilmesin).
  // Oylar sunucuda olduğu için yenilemek veri kaybettirmez; bekleyen istek varken beklenir.
  useEffect(() => {
    const mine = process.env.NEXT_PUBLIC_BUILD_ID;
    if (!mine) return;
    const check = async () => {
      if (document.visibilityState !== "visible" || pendingRef.current > 0) return;
      try {
        const r = await fetch("/api/version", { cache: "no-store" });
        const { build } = (await r.json()) as { build?: string };
        if (build && build !== "dev" && build !== mine && pendingRef.current === 0) window.location.reload();
      } catch {}
    };
    const id = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  // Sonraki kartları önceden yükle
  const preload = useRef(new Map<string, HTMLImageElement>());
  useEffect(() => {
    const cache = preload.current;
    for (const s of queue.slice(0, 3)) {
      for (const u of [s.imageUrl, s.maskUrl]) {
        if (u && !cache.has(u)) {
          const im = new Image();
          im.decoding = "async";
          im.src = u;
          cache.set(u, im);
        }
      }
    }
    while (cache.size > 40) cache.delete(cache.keys().next().value!);
  }, [queue]);

  const top = queue[0];
  const next = queue[1];

  // Not: topReady'yi burada sıfırlama — öne geçen kart durumunu kendisi bildiriyor
  // (alt bileşen efektleri önce çalıştığı için burada sıfırlamak "hazır" bilgisini ezerdi).
  useEffect(() => setZoomed(false), [top?.id]);

  /** Kart tüm denemelere rağmen yüklenemedi → sunucudan bu örnek için taze imzalı link al (bir kez). */
  const renewed = useRef(new Set<number>());
  const renewUrls = useCallback(
    (sampleId: number) => {
      if (renewed.current.has(sampleId)) return;
      renewed.current.add(sampleId);
      run(async () => {
        const r = await api<QueueResponse>("/api/queue", {});
        const fresh = r.queue.find((s) => s.id === sampleId);
        if (fresh) {
          setQueue((prev) =>
            prev.map((s) => (s.id === sampleId ? { ...s, imageUrl: fresh.imageUrl, maskUrl: fresh.maskUrl } : s)),
          );
        }
        merge(r.queue);
        setProgress(r.progress);
      });
    },
    [run, merge],
  );

  // Klavye kısayolları
  const keys = useRef({ undo, toggleMask: view.toggleMask, toggleLb });
  keys.current = { undo, toggleMask: view.toggleMask, toggleLb };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ((t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") || t.tagName === "TEXTAREA"))
        return;
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (e.key === "ArrowLeft") topRef.current?.fly("bad");
      else if (e.key === "ArrowRight") topRef.current?.fly("good");
      else if (e.key === "ArrowUp") topRef.current?.fly("unsure");
      else if (k === "z" && !e.altKey && !e.shiftKey) keys.current.undo();
      else if (k === "m" && !e.ctrlKey && !e.metaKey) keys.current.toggleMask();
      else if (k === "l" && !e.ctrlKey && !e.metaKey) keys.current.toggleLb();
      else if (e.key === "0" || e.key === "Escape") topRef.current?.resetZoom();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    // iOS Safari: sayfanın kendisinin pinch-zoom yapmasını engelle
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener("gesturestart", stop);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("gesturestart", stop);
    };
  }, []);

  // 🎉 Tüm veri ayıklanınca adres /?kutlama olur ve kutlama açılır (sayfa her açıldığında).
  // Kapatılınca bu sayfa oturumunda tekrar açılmaz. Önizleme: adres sonuna ?kutlama.
  const [celebrate, setCelebrate] = useState(false);
  const celebrationDismissed = useRef(false);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("kutlama")) setCelebrate(true);
  }, []);
  useEffect(() => {
    if (!isAllDone(progress) || celebrationDismissed.current) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("kutlama")) {
      window.history.replaceState(null, "", url.pathname + "?kutlama" + url.hash);
    }
    setCelebrate(true);
  }, [progress]);
  const closeCelebration = useCallback(() => {
    celebrationDismissed.current = true;
    setCelebrate(false);
    const url = new URL(window.location.href);
    if (url.searchParams.has("kutlama")) {
      url.searchParams.delete("kutlama");
      window.history.replaceState(null, "", url.toString());
    }
  }, []);

  const canUndo = historyLen > 0 || (progress?.myVotes ?? 0) > 0;
  const teamPct = progress && progress.totalSamples > 0 ? progress.completedSamples / progress.totalSamples : 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-row">
          <button className="who" onClick={logout} title="Çıkış yap">
            <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>
            <span className="who-name">{name}</span>
            <span className="who-exit">çıkış</span>
          </button>
          <button
            className={`lb-toggle${lbOpen ? " active" : ""}`}
            onClick={toggleLb}
            aria-pressed={lbOpen}
            title="Sıralama (L)"
          >
            🏆<span className="lb-toggle-text"> Sıralama</span>
          </button>
          <div className="stats">
            <Stat label="Benim oyum" value={progress ? fmt(progress.myVotes) : "–"} />
            <Stat label="Bana kalan" value={progress ? fmt(progress.remainingForMe) : "–"} />
            <Stat
              label="Ekip"
              value={progress ? `${fmt(progress.completedSamples)} / ${fmt(progress.totalSamples)}` : "–"}
            />
          </div>
        </div>
        <div
          className="teambar"
          role="progressbar"
          aria-label="Ekip ilerlemesi"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(teamPct * 100)}
          title={`Ekip ilerlemesi: %${(teamPct * 100).toFixed(1)}`}
        >
          <div style={{ width: `${teamPct * 100}%` }} />
        </div>
      </header>

      <div className="app-body">
      <div className="app-main">
      <main className="deck">
        {!loaded || (queue.length === 0 && pending > 0) ? (
          <div className="deck-message">
            <div className="spinner" />
          </div>
        ) : queue.length === 0 ? (
          <Done progress={progress} onRetry={refresh} />
        ) : (
          <>
            {next && (
              <SampleCard
                key={next.id}
                imageUrl={next.imageUrl}
                maskUrl={next.maskUrl}
                aspect={aspectOf(next)}
                viewMode={view.viewMode}
                maskOpacity={view.maskOpacity}
                interactive={false}
                swipeEnabled={false}
              />
            )}
            {top && (
              <SampleCard
                key={top.id}
                ref={topRef}
                imageUrl={top.imageUrl}
                maskUrl={top.maskUrl}
                aspect={aspectOf(top)}
                viewMode={view.viewMode}
                maskOpacity={view.maskOpacity}
                interactive
                swipeEnabled
                onSwipe={(label) => commitVote(top, label)}
                onZoomChange={setZoomed}
                onReadyChange={setTopReady}
                onLoadFailed={() => renewUrls(top.id)}
                onSkip={() => {
                  // Bu oturumda tekrar gösterme; kilidi sayfa kapanınca/2 dk sonra düşer
                  voted.current.add(top.id);
                  setQueue((prev) => prev.filter((s) => s.id !== top.id));
                  showToast("Kart atlandı (oy verilmedi)");
                }}
              >
                <div className="card-info">
                  <span className="chip strong">{shortName(top.imagePath)}</span>
                  <span className="chip muted">{top.split}</span>
                  {top.voteCount > 0 && <span className="chip muted">{top.voteCount + 1}. oy</span>}
                </div>
                <div className="card-legend">
                  <Legend counts={(top.meta?.classes as Record<string, number>) ?? undefined} />
                </div>
                {zoomed && (
                  <button className="zoom-reset" data-nogesture onClick={() => topRef.current?.resetZoom()}>
                    1× · kaydırma kapalı
                  </button>
                )}
              </SampleCard>
            )}
          </>
        )}
      </main>

      <footer className="controls">
        <ViewControls {...view} />
        <div className="actions">
          <button className="act act-undo" onClick={undo} disabled={!canUndo} title="Geri al (Z)" aria-label="Geri al">
            ↶
          </button>
          <button
            className="act act-bad"
            onClick={() => topRef.current?.fly("bad")}
            disabled={!top || !topReady}
            title="Kötü (←)"
            aria-label="Kötü"
          >
            ✗
          </button>
          <button
            className="act act-unsure"
            onClick={() => topRef.current?.fly("unsure")}
            disabled={!top || !topReady}
            title="Emin değilim (↑)"
            aria-label="Emin değilim"
          >
            ?
          </button>
          <button
            className="act act-good"
            onClick={() => topRef.current?.fly("good")}
            disabled={!top || !topReady}
            title="İyi (→)"
            aria-label="İyi"
          >
            ✓
          </button>
        </div>
        <p className="hint">
          <kbd>←</kbd> kötü · <kbd>→</kbd> iyi · <kbd>↑</kbd> emin değilim · <kbd>Z</kbd> geri al · <kbd>M</kbd> maske · <kbd>L</kbd> sıralama ·
          çift tık / tekerlek: yakınlaştır
        </p>
      </footer>
      </div>
      {lbOpen && (
        <>
          <div className="lb-backdrop" onClick={toggleLb} aria-hidden />
          <Leaderboard me={name} onClose={toggleLb} />
        </>
      )}
      </div>

      {celebrate && (
        <Celebration
          onClose={closeCelebration}
          totalSamples={progress?.totalSamples}
          totalVotes={progress?.totalVotes}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function aspectOf(s: ClientSample): number {
  const w = Number(s.meta?.w);
  const h = Number(s.meta?.h);
  return w > 0 && h > 0 ? w / h : 4 / 3;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </div>
  );
}

function Done({ progress, onRetry }: { progress: Progress | null; onRetry: () => void }) {
  const waiting = progress ? progress.remainingForMe : 0;
  const allDone = isAllDone(progress);
  return (
    <div className="deck-message done">
      <div className="done-icon">{allDone ? "🎉" : "✅"}</div>
      <h2>
        {allDone
          ? "Tüm örnekler bitti"
          : waiting > 0
            ? "Şu an sana verilecek örnek yok"
            : "Sana düşen tüm örnekleri bitirdin"}
      </h2>
      {!allDone && waiting === 0 && (
        <p className="muted">
          {progress && progress.expectedSamples > progress.totalSamples
            ? "Yeni örnekler henüz yükleniyor; yüklendikçe burada belirecek."
            : "Kalan örnekler diğer ekip üyelerinin oyunu bekliyor."}
        </p>
      )}
      {progress && (
        <p>
          {fmt(progress.myVotes)} oy verdin. Ekip {fmt(progress.completedSamples)} / {fmt(progress.totalSamples)} örneği
          tamamladı.
        </p>
      )}
      {waiting > 0 && (
        <p className="muted">
          {fmt(waiting)} örnek şu an başkalarının ekranında ya da onların oyunu bekliyor. Birkaç saniyede bir otomatik
          tekrar bakılıyor.
        </p>
      )}
      <button className="btn" onClick={() => onRetry()}>
        Tekrar kontrol et
      </button>
    </div>
  );
}
