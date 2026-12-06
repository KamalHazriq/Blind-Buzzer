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

export function revealTier(absErrorSec: number, miss = false): RevealTier {
  if (miss || !Number.isFinite(absErrorSec)) return 'miss';
  if (absErrorSec < DEFAULTS.perfectMs / 1000) return 'perfect';
  if (absErrorSec < 0.05) return 'great';
  if (absErrorSec < 0.15) return 'good';
  if (absErrorSec < 0.4) return 'ok';
  return 'miss';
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
