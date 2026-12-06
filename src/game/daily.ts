/** Daily Challenge: one target per UTC day, same for everyone, from a hash of YYYY-MM-DD. No server. */
import { APP_NAME } from '../config';
import { hashString, mulberry32 } from '../core/rng';
import { fmtSec, fmtSigned } from '../core/score';
import { storage } from '../core/storage';
import { unlock } from './progress';

export interface DailyRec {
  date: string;
  targetMs: number;
  elapsedMs: number;
  errSec: number; // signed
}

export interface DailyState {
  history: DailyRec[];
  streak: number;
  longest: number;
  best: number | null; // abs error seconds
}

export const utcKey = (d = new Date()) => d.toISOString().slice(0, 10);

export function dailyTargetMs(key: string): number {
  const r = mulberry32(hashString(`${APP_NAME}:${key}`))();
  return Math.round((3 + r * 12) * 100) * 10; // 3.00 .. 15.00 s
}

export const getDaily = (): DailyState => ({ history: [], streak: 0, longest: 0, best: null, ...storage.get<Partial<DailyState>>('daily', {}) });

export const todayRec = (key = utcKey()) => getDaily().history.find((h) => h.date === key) ?? null;

function prevKey(key: string) {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return utcKey(d);
}

/** Current streak, counting today or yesterday as still alive. */
export function currentStreak(st = getDaily(), today = utcKey()): number {
  const dates = new Set(st.history.map((h) => h.date));
  let k = dates.has(today) ? today : prevKey(today);
  let n = 0;
  while (dates.has(k)) {
    n++;
    k = prevKey(k);
  }
  return n;
}

export function recordDaily(elapsedMs: number, key = utcKey()): DailyRec | null {
  const st = getDaily();
  if (st.history.some((h) => h.date === key)) return null;
  const targetMs = dailyTargetMs(key);
  const rec: DailyRec = { date: key, targetMs, elapsedMs, errSec: (elapsedMs - targetMs) / 1000 };
  st.history.unshift(rec);
  st.history = st.history.slice(0, 365);
  st.streak = currentStreak(st, key);
  st.longest = Math.max(st.longest, st.streak);
  const abs = Math.abs(rec.errSec);
  st.best = st.best === null ? abs : Math.min(st.best, abs);
  storage.set('daily', st);
  unlock('daily_first');
  if (st.streak >= 7) unlock('streak_7');
  return rec;
}

export function msToNextUtcMidnight(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
}

export function closenessRow(absSec: number): string {
  const greens = absSec < 0.01 ? 5 : absSec < 0.05 ? 4 : absSec < 0.15 ? 3 : absSec < 0.4 ? 2 : absSec < 1 ? 1 : 0;
  return '🟩'.repeat(greens) + '⬛'.repeat(5 - greens);
}

export function shareText(rec: DailyRec, streak: number): string {
  return `${APP_NAME} Daily ${rec.date}  Target ${fmtSec(rec.targetMs / 1000)}  Off by ${fmtSigned(rec.errSec)}  Streak ${streak}\n${closenessRow(Math.abs(rec.errSec))}`;
}
