"use client";

import { useEffect, useRef } from "react";

// Tenor'dan gösterilir (repoya kopyalanmaz). Küçük piksel-sanat sürümü, keskin pikselle büyütülür.
const GIF_URL = "https://media.tenor.com/lVIuYsJXHzEAAAAM/spongebob-dancing.gif";
const GIF_PAGE = "https://tenor.com/view/spongebob-dancing-pixel-gif-15771815";

const COLORS = ["#FFB300", "#FF1744", "#D500F9", "#4ea1ff", "#0aac23", "#fbb315", "#ffffff"];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  w: number;
  h: number;
  color: string;
  wobble: number;
  shape: "rect" | "circle";
}

/** Tam ekran konfeti patlamaları (bağımlılıksız, canvas). */
function useConfetti(canvasRef: React.RefObject<HTMLCanvasElement | null>) {
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let W = 0;
    let H = 0;
    const resize = () => {
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const parts: Particle[] = [];
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    const burst = (x: number, y: number, angle: number, spread: number, count: number, speed: number) => {
      for (let i = 0; i < count; i++) {
        const a = angle + rnd(-spread, spread);
        const v = rnd(speed * 0.5, speed);
        parts.push({
          x,
          y,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v,
          rot: rnd(0, Math.PI * 2),
          vr: rnd(-0.3, 0.3),
          w: rnd(6, 11),
          h: rnd(8, 16),
          color: COLORS[(Math.random() * COLORS.length) | 0],
          wobble: rnd(0, Math.PI * 2),
          shape: Math.random() < 0.25 ? "circle" : "rect",
        });
      }
    };

    const scale = reduced ? 0.25 : 1;
    const n = (k: number) => Math.round(k * scale);
    // Sol ve sağ alt köşeden içe doğru patlamalar + ortadan büyük patlama + üstten yağmur
    const timers = [
      window.setTimeout(() => {
        burst(0, H, -Math.PI / 3, 0.45, n(140), 22);
        burst(W, H, (-2 * Math.PI) / 3, 0.45, n(140), 22);
      }, 0),
      window.setTimeout(() => burst(W / 2, H * 0.55, -Math.PI / 2, Math.PI, n(180), 18), 450),
      window.setTimeout(() => {
        burst(0, H * 0.8, -Math.PI / 4, 0.5, n(110), 20);
        burst(W, H * 0.8, (-3 * Math.PI) / 4, 0.5, n(110), 20);
      }, 1100),
      window.setTimeout(() => {
        for (let i = 0; i < n(160); i++) burst(rnd(0, W), -20, Math.PI / 2, 0.3, 1, 4);
      }, 1800),
      window.setTimeout(() => burst(W / 2, H * 0.4, -Math.PI / 2, Math.PI, n(160), 16), 2800),
    ];

    let raf = 0;
    const started = performance.now();
    const tick = () => {
      ctx.clearRect(0, 0, W, H);
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.vy += 0.28; // yerçekimi
        p.vx *= 0.985;
        p.vy *= 0.985;
        p.wobble += 0.12;
        p.x += p.vx + Math.sin(p.wobble) * 0.6;
        p.y += p.vy;
        p.rot += p.vr;
        if (p.y > H + 40 || p.x < -60 || p.x > W + 60) {
          parts.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.shape === "circle") {
          ctx.beginPath();
          ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Dönerken incelip kalınlaşsın (3B hissi)
          ctx.fillRect(-p.w / 2, (-p.h / 2) * Math.abs(Math.cos(p.wobble)), p.w, p.h * Math.abs(Math.cos(p.wobble)) + 1);
        }
        ctx.restore();
      }
      if (parts.length > 0 || performance.now() - started < 3200) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, [canvasRef]);
}

export function Celebration({
  onClose,
  totalSamples,
  totalVotes,
}: {
  onClose: () => void;
  totalSamples?: number;
  totalVotes?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useConfetti(canvasRef);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <>
      <canvas ref={canvasRef} className="confetti-canvas" aria-hidden />
      <div className="celebrate" role="dialog" aria-modal="true" aria-label="Tebrikler" onClick={onClose}>
        <div className="celebrate-card" onClick={(e) => e.stopPropagation()}>
          <button ref={closeRef} className="celebrate-close" onClick={onClose} aria-label="Kapat" title="Kapat (Esc)">
            ✕
          </button>
          <h2>🎉 Tüm veriler ayıklandı! 🎉</h2>
          <a href={GIF_PAGE} target="_blank" rel="noreferrer noopener" className="celebrate-gif" title="Tenor">
            <img src={GIF_URL} alt="Dans eden piksel SüngerBob" />
          </a>
          {totalSamples ? (
            <p>
              Ekip {totalSamples.toLocaleString("tr-TR")} örneği
              {totalVotes ? ` ${totalVotes.toLocaleString("tr-TR")} oyla` : ""} bitirdi. Eline sağlık!
            </p>
          ) : (
            <p>Eline sağlık!</p>
          )}
          <button className="btn primary" onClick={onClose}>
            Kapat
          </button>
        </div>
      </div>
    </>
  );
}
