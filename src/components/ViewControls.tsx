"use client";

import { useEffect, useState } from "react";
import classesConfig from "@config/classes.json";
import type { ViewMode } from "./SampleCard";

export interface ClassDef {
  id: number;
  name: string;
  label: string;
  color: string;
}
export const CLASSES: ClassDef[] = classesConfig.classes;

/** View mode + mask opacity, remembered in localStorage. */
export function useViewSettings() {
  const [viewMode, setViewMode] = useState<ViewMode>("overlay");
  const [maskOpacity, setMaskOpacity] = useState(0.5);

  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem("segswipe.view") ?? "{}");
      if (s.viewMode === "overlay" || s.viewMode === "image" || s.viewMode === "mask") setViewMode(s.viewMode);
      if (typeof s.maskOpacity === "number") setMaskOpacity(Math.min(1, Math.max(0.05, s.maskOpacity)));
    } catch {}
  }, []);
  useEffect(() => {
    localStorage.setItem("segswipe.view", JSON.stringify({ viewMode, maskOpacity }));
  }, [viewMode, maskOpacity]);

  /** M tuşu: maskeyi aç/kapa (bindirme ↔ sadece görüntü) */
  const toggleMask = () => setViewMode((m) => (m === "image" ? "overlay" : "image"));

  return { viewMode, setViewMode, maskOpacity, setMaskOpacity, toggleMask };
}

const MODES: { id: ViewMode; label: string; title: string }[] = [
  { id: "overlay", label: "Bindir", title: "Görüntü + maske" },
  { id: "image", label: "Görüntü", title: "Sadece görüntü (M)" },
  { id: "mask", label: "Maske", title: "Sadece maske" },
];

export function ViewControls({
  viewMode,
  setViewMode,
  maskOpacity,
  setMaskOpacity,
}: ReturnType<typeof useViewSettings>) {
  return (
    <div className="view-controls">
      <div className="segmented" role="radiogroup" aria-label="Görünüm">
        {MODES.map((m) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={viewMode === m.id}
            className={viewMode === m.id ? "active" : ""}
            title={m.title}
            onClick={() => setViewMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>
      <label className="opacity" title="Maske opaklığı">
        <span aria-hidden>◐</span>
        <input
          type="range"
          min={0.05}
          max={1}
          step={0.05}
          value={maskOpacity}
          disabled={viewMode !== "overlay"}
          onChange={(e) => setMaskOpacity(Number(e.target.value))}
          onPointerUp={(e) => (e.target as HTMLInputElement).blur()}
          aria-label="Maske opaklığı"
        />
        <span className="opacity-value">{Math.round(maskOpacity * 100)}%</span>
      </label>
    </div>
  );
}

/** Class chips; if counts given, only classes present (with counts). */
export function Legend({ counts }: { counts?: Record<string, number> }) {
  const items = counts ? CLASSES.filter((c) => (counts[c.name] ?? 0) > 0) : CLASSES;
  if (counts && items.length === 0) {
    return (
      <div className="legend" data-nogesture>
        <span className="chip muted">maske yok</span>
      </div>
    );
  }
  return (
    <div className="legend">
      {items.map((c) => (
        <span key={c.id} className="chip">
          <i style={{ background: c.color }} />
          {c.label}
          {counts && (counts[c.name] ?? 0) > 1 ? ` ×${counts[c.name]}` : ""}
        </span>
      ))}
    </div>
  );
}

/** "1017_0040 · 0123" from images/1017_0040/camera_front/frames/0123.jpg */
export function shortName(imagePath: string): string {
  const parts = imagePath.replace(/^images\//, "").replace(/\.[^.]+$/, "").split("/");
  return parts.length > 1 ? `${parts[0]} · ${parts[parts.length - 1]}` : parts[0];
}
