import type { Label } from "./types";

export interface SwipeInput {
  dx: number; // px, + sağ
  dy: number; // px, + aşağı
  vx: number; // px/ms
  vy: number; // px/ms
  width: number; // kart genişliği
  height: number; // kart yüksekliği
}

/** Fraction of card width (or height for "up") the drag must exceed. */
export const DISTANCE_RATIO = 0.28;
/** Or a quick flick faster than this (px/ms) with at least FLICK_MIN_PX of travel. */
export const FLICK_VELOCITY = 0.6;
export const FLICK_MIN_PX = 40;

/**
 * Decide what a released drag means. Returns null → snap back.
 * Horizontal wins unless the gesture is clearly upward.
 */
export function decideSwipe({ dx, dy, vx, vy, width, height }: SwipeInput): Label | null {
  const absX = Math.abs(dx);
  const up = -dy;

  const upward = up > absX * 1.2;
  if (upward) {
    const farEnough = up > height * DISTANCE_RATIO;
    const flick = -vy > FLICK_VELOCITY && up > FLICK_MIN_PX;
    return farEnough || flick ? "unsure" : null;
  }

  if (absX < Math.abs(dy) * 0.8) return null; // mostly downward / ambiguous

  const farEnough = absX > width * DISTANCE_RATIO;
  const flick = Math.abs(vx) > FLICK_VELOCITY && absX > FLICK_MIN_PX && Math.sign(vx) === Math.sign(dx);
  if (!farEnough && !flick) return null;
  return dx > 0 ? "good" : "bad";
}

/** 0..1 how close the drag is to committing (for the color tint). */
export function swipeIntensity(dx: number, dy: number, width: number, height: number): {
  label: Label | null;
  amount: number;
} {
  const absX = Math.abs(dx);
  const up = -dy;
  if (up > absX * 1.2 && up > 0) {
    return { label: "unsure", amount: Math.min(1, up / (height * DISTANCE_RATIO)) };
  }
  if (absX === 0) return { label: null, amount: 0 };
  return { label: dx > 0 ? "good" : "bad", amount: Math.min(1, absX / (width * DISTANCE_RATIO)) };
}
