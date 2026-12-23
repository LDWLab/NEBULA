import { useSyncExternalStore, useCallback } from 'react';

/**
 * Shared display zoom & text-size setting across NEBULA. Remembered across sessions.
 *
 * `100%` (scale = 1) maps to `BASE_UI_SCALE = 1.25` (20px root font-size),
 * making the previously comfortable 125% view the clean default 100% baseline.
 * `--nebula-ui-scale` drives root `html` rem sizing (clamped to keep toolbars
 * and panels cleanly proportioned), while `--nebula-text-scale` drives
 * long-form reading surfaces (docs, tour cards, key popovers).
 */
export const TEXT_SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];
export const DEFAULT_SCALE_INDEX = 2; // 100%
export const BASE_UI_SCALE = 1.25;
const STORAGE_KEY = 'nebula-display-scale';
const MIN_UI_SCALE = 0.9;
const MAX_UI_SCALE = 1.65;

const clampIdx = (i) => Math.max(0, Math.min(TEXT_SCALES.length - 1, i));
export const toUiScale = (scale) =>
  Math.max(MIN_UI_SCALE, Math.min(MAX_UI_SCALE, Number((scale * BASE_UI_SCALE).toFixed(4))));

const applyRootScale = (scale) => {
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty('--nebula-text-scale', String(scale));
  document.documentElement.style.setProperty('--nebula-ui-scale', String(toUiScale(scale)));
};

const readStored = () => {
  try {
    const raw = Number(localStorage.getItem(STORAGE_KEY));
    const idx = TEXT_SCALES.indexOf(raw);
    return idx >= 0 ? idx : DEFAULT_SCALE_INDEX;
  } catch {
    return DEFAULT_SCALE_INDEX;
  }
};

let index = typeof window === 'undefined' ? DEFAULT_SCALE_INDEX : readStored();
const listeners = new Set();

const publish = () => {
  applyRootScale(TEXT_SCALES[index]);
  try { localStorage.setItem(STORAGE_KEY, String(TEXT_SCALES[index])); } catch { /* storage unavailable */ }
  listeners.forEach((l) => l());
};

applyRootScale(TEXT_SCALES[index]);

const subscribe = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };
const getSnapshot = () => index;

export const setTextScaleIndex = (i) => {
  const next = clampIdx(i);
  if (next === index) return;
  index = next;
  publish();
};

/** Returns { scale, uiScale, index, percent, canInc, canDec, inc, dec, reset, fontSize }. */
export function useTextScale() {
  const idx = useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_SCALE_INDEX);
  const inc = useCallback(() => setTextScaleIndex(index + 1), []);
  const dec = useCallback(() => setTextScaleIndex(index - 1), []);
  const reset = useCallback(() => setTextScaleIndex(DEFAULT_SCALE_INDEX), []);
  const scale = TEXT_SCALES[idx];
  const uiScale = toUiScale(scale);
  return {
    scale,
    uiScale,
    index: idx,
    percent: Math.round(scale * 100),
    canInc: idx < TEXT_SCALES.length - 1,
    canDec: idx > 0,
    inc,
    dec,
    reset,
    /** Inline style for a container whose children are sized in `em`. */
    fontSize: { fontSize: `${Math.round(16 * BASE_UI_SCALE * scale * 100) / 100}px` },
  };
}
