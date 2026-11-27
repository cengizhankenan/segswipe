"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { decideSwipe, swipeIntensity } from "@/lib/swipe";
import type { Label } from "@/lib/types";

export type ViewMode = "overlay" | "image" | "mask";

export interface SampleCardHandle {
  /** Animate the card off-screen for this label, then call onSwipe. */
  fly(label: Label): void;
  resetZoom(): void;
}

interface Props {
  imageUrl: string;
  maskUrl: string;
  /** width / height of the image */
  aspect: number;
  viewMode: ViewMode;
  maskOpacity: number;
  /** false → static card behind the top one (no gestures) */
  interactive: boolean;
  /** false → only zoom/pan (admin viewer) */
  swipeEnabled: boolean;
  onSwipe?: (label: Label) => void;
  onZoomChange?: (zoomed: boolean) => void;
  /** Görüntü + maske ikisi de yüklenince true */
  onReadyChange?: (ready: boolean) => void;
  /** Bir katman tüm denemelere rağmen yüklenemedi (ör. imzalı link süresi doldu) */
  onLoadFailed?: () => void;
  /** Yüklenemeyen kartı oy vermeden geç */
  onSkip?: () => void;
  children?: ReactNode;
}

const MAX_LOAD_RETRIES = 5;

/** Bir <img> katmanının yüklenmesini izler; hata olursa artan aralıklarla tekrar dener. */
function useLayer(url: string) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const attemptRef = useRef(0);
  const imgRef = useRef<HTMLImageElement>(null);
  const timer = useRef<number | undefined>(undefined);

  // URL değişince (ör. yeni imzalı link) baştan başla
  useEffect(() => {
    attemptRef.current = 0;
    setAttempt(0);
    setLoaded(false);
    setFailed(!url); // imzalı link alınamadıysa boş gelir → bekletme, hemen hata göster
    return () => window.clearTimeout(timer.current);
  }, [url]);

  const src = !url ? undefined : attempt === 0 ? url : `${url}${url.includes("?") ? "&" : "?"}retry=${attempt}`;

  // Önbellekten anında gelmiş olabilir
  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) setLoaded(true);
  }, [src]);

  const onLoad = useCallback(() => setLoaded(true), []);
  const onError = useCallback(() => {
    setLoaded(false);
    const a = attemptRef.current;
    if (a >= MAX_LOAD_RETRIES) {
      setFailed(true);
      return;
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      attemptRef.current = a + 1;
      setAttempt(a + 1);
    }, 400 * 2 ** a);
  }, []);
  const retry = useCallback(() => {
    if (!url) return;
    attemptRef.current += 1;
    setFailed(false);
    setLoaded(false);
    setAttempt(attemptRef.current);
  }, [url]);

  return { src, loaded, failed, onLoad, onError, retry, imgRef };
}

const MAX_ZOOM = 8;
const TAP_SLOP = 8; // px
const DOUBLE_TAP_MS = 300;
const FLY_MS = 240;

const TINT: Record<Label, string> = {
  good: "var(--good)",
  bad: "var(--bad)",
  unsure: "var(--unsure)",
};
const STAMP: Record<Label, string> = { good: "İYİ", bad: "KÖTÜ", unsure: "EMİN DEĞİLİM" };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

type Mode = "none" | "swipe" | "pan" | "pinch";

export const SampleCard = forwardRef<SampleCardHandle, Props>(function SampleCard(
  {
    imageUrl,
    maskUrl,
    aspect,
    viewMode,
    maskOpacity,
    interactive,
    swipeEnabled,
    onSwipe,
    onZoomChange,
    onReadyChange,
    onLoadFailed,
    onSkip,
    children,
  },
  ref,
) {
  const image = useLayer(imageUrl);
  const mask = useLayer(maskUrl);
  // Kart, görüntü ve maske İKİSİ DE yüklenmeden gösterilmez ve oylanamaz
  const ready = image.loaded && mask.loaded;
  const failed = image.failed || mask.failed;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  // Güvenlik ağı: "yüklendi" denmiş ama çizilmemiş katman varsa (naturalWidth 0) yeniden yükle
  useEffect(() => {
    if (!ready) return;
    const t = window.setTimeout(() => {
      if (image.imgRef.current && image.imgRef.current.naturalWidth === 0) image.onError();
      if (mask.imgRef.current && mask.imgRef.current.naturalWidth === 0) mask.onError();
    }, 300);
    return () => window.clearTimeout(t);
  }, [ready, image.imgRef, mask.imgRef, image.onError, mask.onError]);

  const notify = useRef({ onReadyChange, onLoadFailed });
  notify.current = { onReadyChange, onLoadFailed };
  useEffect(() => {
    if (interactive) notify.current.onReadyChange?.(ready);
  }, [ready, interactive]);
  // Sadece "başarısız" durumuna geçişte bir kez haber ver
  useEffect(() => {
    if (failed && interactive) notify.current.onLoadFailed?.();
  }, [failed, interactive]);

  const cardRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<HTMLDivElement>(null);
  const tintRef = useRef<HTMLDivElement>(null);
  const stampRef = useRef<HTMLDivElement>(null);

  const zoom = useRef({ s: 1, x: 0, y: 0 });
  const zoomedFlag = useRef(false);
  const flying = useRef(false);
  const drag = useRef({ dx: 0, dy: 0 });
  const g = useRef({
    pointers: new Map<number, { x: number; y: number }>(),
    mode: "none" as Mode,
    start: { x: 0, y: 0 },
    last: { x: 0, y: 0 },
    moved: false,
    samples: [] as { t: number; x: number; y: number }[],
    pinch: { d0: 1, s0: 1, cx: 0, cy: 0 },
    lastTap: null as null | { t: number; x: number; y: number },
  });

  // Keep latest callbacks without re-binding listeners
  const cb = useRef({ onSwipe, onZoomChange, swipeEnabled, interactive });
  cb.current = { onSwipe, onZoomChange, swipeEnabled, interactive };

  // ---------- zoom ----------
  const applyZoom = useCallback((animate = false) => {
    const el = zoomRef.current;
    if (!el) return;
    const z = zoom.current;
    el.style.transition = animate ? "transform 180ms ease-out" : "none";
    el.style.transform = `translate3d(${z.x}px, ${z.y}px, 0) scale(${z.s})`;
    const zoomed = z.s > 1.01;
    if (zoomed !== zoomedFlag.current) {
      zoomedFlag.current = zoomed;
      stageRef.current?.classList.toggle("zoomed", zoomed);
      cb.current.onZoomChange?.(zoomed);
    }
  }, []);

  const clampZoom = useCallback(() => {
    const r = stageRef.current?.getBoundingClientRect();
    if (!r) return;
    const z = zoom.current;
    z.s = clamp(z.s, 1, MAX_ZOOM);
    z.x = clamp(z.x, r.width * (1 - z.s), 0);
    z.y = clamp(z.y, r.height * (1 - z.s), 0);
  }, []);

  /** Zoom to newScale keeping stage-local point (px, py) fixed. */
  const zoomAt = useCallback(
    (px: number, py: number, newScale: number) => {
      const z = zoom.current;
      const cx = (px - z.x) / z.s;
      const cy = (py - z.y) / z.s;
      z.s = clamp(newScale, 1, MAX_ZOOM);
      z.x = px - cx * z.s;
      z.y = py - cy * z.s;
      clampZoom();
    },
    [clampZoom],
  );

  const resetZoom = useCallback(() => {
    zoom.current = { s: 1, x: 0, y: 0 };
    applyZoom(true);
  }, [applyZoom]);

  // ---------- swipe visuals ----------
  const setDrag = useCallback((dx: number, dy: number, animate = false) => {
    const card = cardRef.current;
    if (!card) return;
    drag.current = { dx, dy };
    const w = card.offsetWidth || 1;
    const h = card.offsetHeight || 1;
    card.style.transition = animate ? "transform 220ms cubic-bezier(.2,.8,.3,1.2)" : "none";
    card.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${(dx / w) * 12}deg)`;
    const { label, amount } = swipeIntensity(dx, dy, w, h);
    const tint = tintRef.current;
    const stamp = stampRef.current;
    if (tint && stamp) {
      tint.style.transition = animate ? "opacity 220ms" : "none";
      stamp.style.transition = animate ? "opacity 220ms" : "none";
      if (label) {
        tint.style.background = TINT[label];
        stamp.textContent = STAMP[label];
        stamp.dataset.label = label;
      }
      tint.style.opacity = String(label ? amount * 0.5 : 0);
      stamp.style.opacity = String(label ? Math.min(1, amount * 1.2) : 0);
    }
  }, []);

  const snapBack = useCallback(() => setDrag(0, 0, true), [setDrag]);

  const fly = useCallback(
    (label: Label) => {
      const card = cardRef.current;
      if (!card || flying.current || !readyRef.current) return;
      flying.current = true;
      const w = card.offsetWidth;
      const h = card.offsetHeight;
      const { dx, dy } = drag.current;
      let tx = dx;
      let ty = dy;
      let rot = (dx / (w || 1)) * 12;
      if (label === "good") {
        tx = w * 1.5;
        rot = 22;
      } else if (label === "bad") {
        tx = -w * 1.5;
        rot = -22;
      } else {
        ty = -h * 1.3;
      }
      const tint = tintRef.current;
      const stamp = stampRef.current;
      if (tint && stamp) {
        tint.style.transition = "opacity 120ms";
        stamp.style.transition = "opacity 120ms";
        tint.style.background = TINT[label];
        tint.style.opacity = "0.5";
        stamp.textContent = STAMP[label];
        stamp.dataset.label = label;
        stamp.style.opacity = "1";
      }
      card.style.transition = `transform ${FLY_MS}ms ease-in, opacity ${FLY_MS}ms ease-in`;
      card.style.transform = `translate3d(${tx}px, ${ty}px, 0) rotate(${rot}deg)`;
      card.style.opacity = "0";
      window.setTimeout(() => cb.current.onSwipe?.(label), FLY_MS - 20);
    },
    [],
  );

  useImperativeHandle(ref, () => ({ fly, resetZoom }), [fly, resetZoom]);

  // ---------- pointer handling ----------
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const st = g.current;

    const stageXY = (clientX: number, clientY: number) => {
      const r = stageRef.current!.getBoundingClientRect();
      return { x: clientX - r.left, y: clientY - r.top };
    };

    const handleTap = (clientX: number, clientY: number) => {
      const now = performance.now();
      const lt = st.lastTap;
      if (lt && now - lt.t < DOUBLE_TAP_MS && Math.hypot(clientX - lt.x, clientY - lt.y) < 30) {
        st.lastTap = null;
        if (zoom.current.s > 1.01) {
          resetZoom();
        } else {
          const p = stageXY(clientX, clientY);
          zoomAt(p.x, p.y, 2.5);
          applyZoom(true);
        }
      } else {
        st.lastTap = { t: now, x: clientX, y: clientY };
      }
    };

    const beginPinch = () => {
      const [a, b] = [...st.pointers.values()];
      const z = zoom.current;
      const c = stageXY((a.x + b.x) / 2, (a.y + b.y) / 2);
      st.pinch = {
        d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        s0: z.s,
        cx: (c.x - z.x) / z.s,
        cy: (c.y - z.y) / z.s,
      };
    };

    const onDown = (e: PointerEvent) => {
      if (!cb.current.interactive || flying.current) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // Kontrollere (ör. kart üstündeki düğmeler) basıldıysa jest başlatma
      if ((e.target as HTMLElement).closest("[data-nogesture]")) return;
      try {
        vp.setPointerCapture(e.pointerId);
      } catch {
        /* bazı tarayıcılar/sentetik olaylar: capture olmadan da çalışır */
      }
      st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (st.pointers.size === 1) {
        st.mode = zoom.current.s > 1.01 || !cb.current.swipeEnabled ? "pan" : "swipe";
        st.start = { x: e.clientX, y: e.clientY };
        st.last = { x: e.clientX, y: e.clientY };
        st.moved = false;
        st.samples = [{ t: e.timeStamp, x: e.clientX, y: e.clientY }];
      } else if (st.pointers.size === 2) {
        if (st.mode === "swipe") snapBack();
        st.mode = "pinch";
        st.moved = true;
        st.lastTap = null;
        beginPinch();
      }
    };

    const onMove = (e: PointerEvent) => {
      if (!st.pointers.has(e.pointerId)) return;
      st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (st.mode === "pinch" && st.pointers.size >= 2) {
        const [a, b] = [...st.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const c = stageXY((a.x + b.x) / 2, (a.y + b.y) / 2);
        const z = zoom.current;
        z.s = clamp((st.pinch.s0 * d) / st.pinch.d0, 1, MAX_ZOOM);
        z.x = c.x - st.pinch.cx * z.s;
        z.y = c.y - st.pinch.cy * z.s;
        clampZoom();
        applyZoom();
      } else if (st.mode === "pan") {
        const z = zoom.current;
        z.x += e.clientX - st.last.x;
        z.y += e.clientY - st.last.y;
        st.last = { x: e.clientX, y: e.clientY };
        if (Math.hypot(e.clientX - st.start.x, e.clientY - st.start.y) > TAP_SLOP) st.moved = true;
        clampZoom();
        applyZoom();
      } else if (st.mode === "swipe") {
        const dx = e.clientX - st.start.x;
        const dy = e.clientY - st.start.y;
        if (!st.moved && Math.hypot(dx, dy) > TAP_SLOP) st.moved = true;
        if (st.moved) setDrag(dx, dy);
        st.samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
        while (st.samples.length > 2 && e.timeStamp - st.samples[0].t > 100) st.samples.shift();
      }
    };

    const onUp = (e: PointerEvent) => {
      if (!st.pointers.has(e.pointerId)) return;
      st.pointers.delete(e.pointerId);
      const cancelled = e.type === "pointercancel";

      if (st.mode === "pinch") {
        if (st.pointers.size === 1) {
          // Bir parmak kaldı → pan'a geç (swipe'a değil)
          const [p] = [...st.pointers.values()];
          st.mode = "pan";
          st.start = { ...p };
          st.last = { ...p };
        } else if (st.pointers.size === 0) {
          st.mode = "none";
          if (zoom.current.s < 1.05) resetZoom();
        }
        return;
      }

      if (st.pointers.size > 0) return;

      if (st.mode === "swipe") {
        st.mode = "none";
        if (!st.moved) {
          if (!cancelled) handleTap(e.clientX, e.clientY);
          return;
        }
        const card = cardRef.current!;
        const first = st.samples[0];
        const dt = Math.max(1, e.timeStamp - first.t);
        const label = cancelled
          ? null
          : decideSwipe({
              dx: e.clientX - st.start.x,
              dy: e.clientY - st.start.y,
              vx: (e.clientX - first.x) / dt,
              vy: (e.clientY - first.y) / dt,
              width: card.offsetWidth,
              height: card.offsetHeight,
            });
        if (label && readyRef.current) fly(label);
        else snapBack();
      } else if (st.mode === "pan") {
        st.mode = "none";
        if (!st.moved && !cancelled) handleTap(e.clientX, e.clientY);
        if (zoom.current.s < 1.05 && zoom.current.s !== 1) resetZoom();
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!cb.current.interactive) return;
      e.preventDefault();
      const p = stageXY(e.clientX, e.clientY);
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      zoomAt(p.x, p.y, zoom.current.s * factor);
      applyZoom();
    };

    vp.addEventListener("pointerdown", onDown);
    vp.addEventListener("pointermove", onMove);
    vp.addEventListener("pointerup", onUp);
    vp.addEventListener("pointercancel", onUp);
    vp.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      vp.removeEventListener("pointerdown", onDown);
      vp.removeEventListener("pointermove", onMove);
      vp.removeEventListener("pointerup", onUp);
      vp.removeEventListener("pointercancel", onUp);
      vp.removeEventListener("wheel", onWheel);
    };
  }, [applyZoom, clampZoom, zoomAt, resetZoom, setDrag, snapBack, fly]);

  const showImage = ready && viewMode !== "mask";
  const showMask = ready && viewMode !== "image";

  return (
    <div ref={cardRef} className={`card ${interactive ? "card-top" : "card-back"}`}>
      <div ref={viewportRef} className="card-viewport">
        <div ref={stageRef} className="stage" style={{ ["--ar" as string]: String(aspect) }}>
          <div ref={zoomRef} className="zoom-layer">
            <img
              ref={image.imgRef}
              className="layer layer-image"
              src={image.src}
              alt=""
              draggable={false}
              onLoad={image.onLoad}
              onError={image.onError}
              style={{ visibility: showImage ? "visible" : "hidden" }}
            />
            <img
              ref={mask.imgRef}
              className="layer layer-mask"
              src={mask.src}
              alt=""
              draggable={false}
              onLoad={mask.onLoad}
              onError={mask.onError}
              style={{
                opacity: viewMode === "mask" ? 1 : maskOpacity,
                visibility: showMask ? "visible" : "hidden",
              }}
            />
          </div>
          {!ready && (
            <div className="stage-status" data-nogesture={failed ? "" : undefined}>
              {failed ? (
                <>
                  <span>{image.failed ? "Görüntü" : "Maske"} yüklenemedi</span>
                  <button
                    className="btn"
                    onClick={() => {
                      if (image.failed) image.retry();
                      if (mask.failed) mask.retry();
                    }}
                  >
                    Tekrar dene
                  </button>
                  {onSkip && (
                    <button className="btn ghost" onClick={onSkip}>
                      Atla (oy vermeden)
                    </button>
                  )}
                </>
              ) : (
                <div className="spinner" aria-label="Yükleniyor" />
              )}
            </div>
          )}
        </div>
      </div>
      <div ref={tintRef} className="card-tint" />
      <div ref={stampRef} className="card-stamp" />
      {children}
    </div>
  );
});
