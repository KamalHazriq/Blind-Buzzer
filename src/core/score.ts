import { DEFAULTS } from '../config';

export interface AttemptScore {
  elapsed: number; // seconds
  signedError: number; // seconds, + late, - early
  absError: number; // seconds
  isPerfect: boolean;
}

/** Pure scoring. target and elapsed are in seconds. */
export function scoreAttempt(target: number, elapsed: number): AttemptScore {
  const t = Number.isFinite(target) ? target : 0;
  const e = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : 0;
  const signedError = e - t;
  const absError = Math.abs(signedError);
  return { elapsed: e, signedError, absError, isPerfect: absError < DEFAULTS.perfectMs / 1000 };
}

export type RevealTier = 'perfect' | 'great' | 'good' | 'ok' | 'miss';

/** Tolerance bands, in seconds either side of the target. Shown to players as the scoring legend. */
export const TIERS: { tier: Exclude<RevealTier, 'miss'>; label: string; within: number }[] = [
  { tier: 'perfect', label: 'Perfect', within: DEFAULTS.perfectMs / 1000 },
  { tier: 'great', label: 'Very good', within: 0.1 },
  { tier: 'good', label: 'Good', within: 0.25 },
  { tier: 'ok', label: 'Okay', within: 0.5 },
];

export function revealTier(absErrorSec: number, miss = false): RevealTier {
  if (miss || !Number.isFinite(absErrorSec)) return 'miss';
  return TIERS.find((t) => absErrorSec < t.within)?.tier ?? 'miss';
}

/** LED style "MM:SS:CC" (minutes, seconds, hundredths). */
export function fmtLed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '--:--:--';
  const cs = Math.floor(ms / 10);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.min(99, Math.floor(cs / 6000)))}:${p(Math.floor(cs / 100) % 60)}:${p(cs % 100)}`;
}

/** "+0.12", "-0.08", "0.00" */
export function fmtSigned(sec: number): string {
  if (!Number.isFinite(sec)) return 'MISS';
  const r = Math.round(sec * 100) / 100;
  if (r === 0) return '0.00';
  return (r > 0 ? '+' : '-') + Math.abs(r).toFixed(2);
}

export function fmtSec(sec: number): string {
  if (!Number.isFinite(sec)) return '--.--';
  return (Math.round(sec * 100) / 100).toFixed(2);
}

export const ms2s = (ms: number) => ms / 1000;
