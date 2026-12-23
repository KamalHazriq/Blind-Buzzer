/** Local stats, personal bests and achievements. */
import { DEFAULTS } from '../config';
import { storage } from '../core/storage';
import type { ModeId, Summary } from '../modes/types';

export interface Stats {
  attempts: number;
  perfects: number;
  absSum: number;
  scored: number;
  bias: number[]; // 11 bins from -0.5 to +0.5 s (outer bins catch the rest)
  perfectRun: number;
  greats: number;
  bestPerMode: Partial<Record<ModeId, { value: number; label: string }>>;
  top: Partial<Record<ModeId, { value: number; label: string; ts: number }[]>>;
}

const EMPTY: Stats = { attempts: 0, perfects: 0, absSum: 0, scored: 0, bias: Array(11).fill(0), perfectRun: 0, greats: 0, bestPerMode: {}, top: {} };

export const getStats = (): Stats => ({ ...EMPTY, ...storage.get<Partial<Stats>>('stats', {}) });
const saveStats = (s: Stats) => storage.set('stats', s);

export interface Achievement {
  id: string;
  title: string;
  desc: string;
  icon: string;
}

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first_stop', title: 'First Stop', desc: 'Stop the clock once', icon: '⏱️' },
  { id: 'first_perfect', title: 'Bullseye', desc: 'Hit a perfect stop (within 0.02 s)', icon: '🎯' },
  { id: 'perfect_3', title: 'Hat Trick', desc: '3 perfect hits in a row', icon: '🎩' },
  { id: 'great_10', title: 'Metronome', desc: '10 attempts within 0.10 s', icon: '🎼' },
  { id: 'survive_10', title: 'Still Ticking', desc: 'Survive 10 rounds in Survival', icon: '🫀' },
  { id: 'win_ttt', title: 'Three in a Row', desc: 'Win Tic Tac Toe', icon: '⌗' },
  { id: 'ladder_clean', title: 'Smooth Climb', desc: 'Climb the Time Ladder to 10 s or higher with under 2.00 s total error', icon: '🪜' },
  { id: 'daily_first', title: 'Daily Habit', desc: 'Play a Daily Challenge', icon: '📅' },
  { id: 'streak_7', title: 'Week of Feel', desc: 'Reach a 7 day daily streak', icon: '🔥' },
  { id: 'win_online', title: 'Room Champion', desc: 'Win a game in an online room', icon: '👑' },
];

export const getUnlocked = (): Record<string, number> => storage.get<Record<string, number>>('achievements', {});

let onUnlock: (a: Achievement) => void = () => {};
export const setUnlockHandler = (fn: (a: Achievement) => void) => (onUnlock = fn);

export function unlock(id: string) {
  const u = getUnlocked();
  if (u[id]) return;
  u[id] = Date.now();
  storage.set('achievements', u);
  const a = ACHIEVEMENTS.find((x) => x.id === id);
  if (a) onUnlock(a);
}

/** Record one of my own stop attempts (seconds). Returns true when it is a new personal best for that mode's single attempts. */
export function recordAttempt(signedErrSec: number, miss: boolean) {
  const s = getStats();
  s.attempts++;
  unlock('first_stop');
  if (!miss && Number.isFinite(signedErrSec)) {
    const abs = Math.abs(signedErrSec);
    s.absSum += abs;
    s.scored++;
    const bin = Math.max(0, Math.min(10, Math.round(signedErrSec * 10) + 5));
    s.bias[bin]++;
    // same line as the Perfect grade shown after a stop
    if (abs < DEFAULTS.perfectMs / 1000) {
      s.perfects++;
      s.perfectRun++;
      unlock('first_perfect');
      if (s.perfectRun >= 3) unlock('perfect_3');
    } else s.perfectRun = 0;
    if (abs < 0.1) {
      s.greats++;
      if (s.greats >= 10) unlock('great_10');
    }
  } else s.perfectRun = 0;
  saveStats(s);
}

/** Score for the personal top 10 of a finished game, from my point of view. */
export function recordGame(modeId: ModeId, summary: Summary, myId: string, opts: { online?: boolean } = {}) {
  const s = getStats();
  const row = summary.standings.find((r) => r.pid === myId);
  if (!row) return;
  const won = summary.winners.includes(myId);
  let value: number;
  let label: string;
  let higherBetter = false;
  if (modeId === 'survival') {
    value = parseInt(row.score, 10) || 0;
    label = `${value} rounds`;
    higherBetter = true;
    if (value >= 10) unlock('survive_10');
  } else if (modeId === 'reaction') {
    // Fastest Click has no time error: its score is the average reaction time
    value = parseInt(row.score, 10);
    if (!Number.isFinite(value)) return;
    label = `${value} ms average`;
  } else if (/^-?\d+ pts$/.test(row.score)) {
    // points modes (Speed Up, Hot Seat, Party)
    value = parseInt(row.score, 10);
    label = `${value} points`;
    higherBetter = true;
  } else {
    const e = summary.errStats[myId];
    if (!e || !e.n) return;
    value = e.sum;
    label = `${value.toFixed(2)} s total error`;
    if (modeId === 'ladder' && e.n >= 10 && e.sum < 2) unlock('ladder_clean');
  }
  if (won && summary.standings.length > 1) {
    if (modeId === 'tictactoe') unlock('win_ttt');
    if (opts.online) unlock('win_online');
  }
  if (modeId === 'tictactoe' || modeId === 'match') {
    value = won ? 1 : 0;
    label = won ? 'Win' : 'Loss';
    higherBetter = true;
  }
  const list = (s.top[modeId] ??= []);
  list.push({ value, label, ts: Date.now() });
  list.sort((a, b) => (higherBetter ? b.value - a.value : a.value - b.value));
  list.splice(10);
  const best = s.bestPerMode[modeId];
  if (!best || (higherBetter ? value > best.value : value < best.value)) s.bestPerMode[modeId] = { value, label };
  saveStats(s);
}
