import { mulberry32Step, shuffle } from '../core/rng';
import { fmtSec, fmtSigned, revealTier } from '../core/score';
import type { BaseState, ModeContext, ModeId, PlayerRef, RevealRow, StandingRow, Task, TaskResult, TeamId } from './types';

/** Players start their own timer, so the host waits this long for the first press. */
export const START_GRACE_MS = 30000;
export const SLACK_MS = 4000;

export function baseState(modeId: ModeId, ctx: ModeContext<unknown>): BaseState {
  return {
    modeId,
    phase: 'play',
    round: 1,
    players: ctx.players.map((p) => ({ ...p })),
    rng: ctx.seed | 0,
    teams: ctx.teams,
    online: ctx.online,
    dropped: {},
    errStats: {},
  };
}

export function rand(s: BaseState): number {
  const [v, n] = mulberry32Step(s.rng);
  s.rng = n;
  return v;
}

export function randShuffle<T>(s: BaseState, arr: T[]): T[] {
  return shuffle(arr, () => rand(s));
}

/** Random target in ms rounded to 10 ms. */
export function randTargetMs(s: BaseState, minS: number, maxS: number): number {
  return Math.round((minS + rand(s) * (maxS - minS)) * 100) * 10;
}

export type Difficulty = 'easy' | 'medium' | 'hard';

/** Target picker options shared by modes with a single target per round. */
export const DIFFICULTY_OPTIONS = [
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'hard', label: 'Hard' },
  { value: 'custom', label: 'Custom' },
];

export const CUSTOM_MIN_S = 0.5;
export const CUSTOM_MAX_S = 60;

/** A typed target like "7.77", clamped to 0.5 to 60 s and rounded to hundredths. Empty or junk gives null. */
export function parseCustomTarget(raw: string | undefined): number | null {
  const n = Number(String(raw ?? '').replace(',', '.'));
  if (!raw || !Number.isFinite(n) || n <= 0) return null;
  return Math.round(Math.max(CUSTOM_MIN_S, Math.min(CUSTOM_MAX_S, n)) * 100) / 100;
}

/** The target setting to use: the typed time when "Custom" is picked, else the difficulty. */
export function cfgTarget(cfg: { target?: string; custom?: string }): string {
  if (cfg.target !== 'custom') return cfg.target ?? 'easy';
  return String(parseCustomTarget(cfg.custom) ?? 5);
}

export const DIFFICULTY_HINT: Record<Difficulty | 'custom', string> = {
  custom: 'the exact time the host typed',
  easy: 'Whole seconds, like 3.00',
  medium: 'Tenths, like 4.60',
  hard: 'Hundredths, like 5.89',
};

/**
 * Random target in [minS, maxS]. Easy: whole seconds. Medium: tenths that are not whole.
 * Hard: hundredths that are not round tenths. A number (old configs) is used as a fixed target.
 */
export function targetFromCfg(s: BaseState, cfg: string, minS = 2, maxS = 12): number {
  const n = Number(cfg);
  if (cfg !== '' && Number.isFinite(n) && n > 0) return n * 1000;
  // avoid repeating recent targets in the same game
  const used = (s.usedTargets ??= []);
  const span = maxS - minS + 1;
  const window = cfg === 'easy' ? Math.min(used.length, Math.max(0, Math.floor(span / 2))) : Math.min(used.length, 8);
  const recent = window > 0 ? used.slice(-window) : [];
  let v = 0;
  for (let i = 0; i < 20; i++) {
    v = rawTarget(s, cfg, minS, maxS);
    if (!recent.includes(v)) break;
  }
  used.push(v);
  if (used.length > 20) used.shift();
  return v;
}

function rawTarget(s: BaseState, cfg: string, minS: number, maxS: number): number {
  const whole = minS + Math.floor(rand(s) * (maxS - minS + 1));
  if (cfg === 'easy') return Math.min(maxS, whole) * 1000;
  if (cfg === 'medium') {
    const base = Math.min(maxS - 1, whole);
    return base * 1000 + (1 + Math.floor(rand(s) * 9)) * 100;
  }
  if (cfg === 'hard') {
    const base = Math.min(maxS - 1, whole);
    let c = 1 + Math.floor(rand(s) * 99);
    if (c % 10 === 0) c += 1 + Math.floor(rand(s) * 9);
    return base * 1000 + c * 10;
  }
  return randTargetMs(s, minS, maxS);
}

/** "Max seconds" setting shared by target modes. */
export const MAX_SECONDS_FIELD = {
  key: 'maxs',
  label: 'Max seconds',
  options: ['5', '10', '15', '20', '30', '60'].map((v) => ({ value: v, label: `${v} s` })),
};

/** Longest target from the "Max seconds" setting, or the mode's own default. */
export function cfgMax(cfg: { maxs?: string }, def: number): number {
  const n = Number(cfg.maxs);
  return Number.isFinite(n) && n >= 3 && n <= 60 ? Math.round(n) : def;
}

/** Random target for this round, honouring difficulty, custom time and max seconds. */
export function pickTarget(s: BaseState, cfg: { target?: string; custom?: string; maxs?: string }, defMin: number, defMax: number): number {
  const maxS = cfgMax(cfg, defMax);
  const minS = Math.max(1, Math.min(defMin, maxS - 2));
  return targetFromCfg(s, cfgTarget(cfg), minS, maxS);
}

/** Rounds setting choices. */
export const roundOptions = (vals = ['1', '3', '5', '10', '15', '20']) => vals.map((v) => ({ value: v, label: v }));
export const cfgRounds = (raw: string | undefined, def = 3, max = 20) => Math.max(1, Math.min(max, Math.round(Number(raw)) || def));

export const player = (s: BaseState, pid: string): PlayerRef =>
  s.players.find((p) => p.id === pid) ?? { id: pid, name: '?', color: 'snow' };

export const active = (s: BaseState) => s.players.filter((p) => !s.dropped[p.id]);

export function recordErr(s: BaseState, pid: string, errMs: number) {
  if (!Number.isFinite(errMs)) return;
  const e = (s.errStats[pid] ??= { sum: 0, n: 0 });
  e.sum += errMs / 1000;
  e.n += 1;
}

export interface StopEval {
  elapsedMs: number;
  signedMs: number;
  errMs: number; // Infinity on a miss
  miss: boolean;
}

/** Score a stop attempt. A missing result, or a run past 2x target, is a miss. */
export function evalStop(targetMs: number, r: TaskResult): StopEval {
  const el = typeof r.elapsedMs === 'number' && Number.isFinite(r.elapsedMs) ? r.elapsedMs : NaN;
  if (r.miss || !Number.isFinite(el) || el >= targetMs * 2) {
    return { elapsedMs: Number.isFinite(el) ? el : targetMs * 2, signedMs: targetMs, errMs: Infinity, miss: true };
  }
  const signed = el - targetMs;
  return { elapsedMs: el, signedMs: signed, errMs: Math.abs(signed), miss: false };
}

/** Errors compared at centisecond resolution, the precision players see. */
export const cs = (ms: number) => (Number.isFinite(ms) ? Math.round(ms / 10) : Infinity);

export function stopTask(id: string, pid: string, targetMs: number, label?: string, seeIt = true): Task {
  return {
    id,
    pid,
    kind: 'stop',
    label: label ?? `Stop at ${fmtSec(targetMs / 1000)}`,
    targetMs,
    seeIt,
    maxMs: targetMs * 2,
    timeoutMs: targetMs * 2 + 5000 + START_GRACE_MS + SLACK_MS,
  };
}

export function stopRow(s: BaseState, pid: string, ev: StopEval, tag?: string): RevealRow {
  const p = player(s, pid);
  return {
    pid,
    name: p.name,
    color: p.color,
    main: ev.miss ? 'MISS' : fmtSigned(ev.signedMs / 1000),
    sub: `${fmtSec(ev.elapsedMs / 1000)} s`,
    errMs: ev.errMs,
    tier: revealTier(ev.errMs / 1000, ev.miss),
    tag,
  };
}

export const sortRows = (rows: RevealRow[]) =>
  rows.slice().sort((a, b) => (a.errMs ?? Infinity) - (b.errMs ?? Infinity));

/** Rank rows: equal keys share a rank. Lower key is better. */
export function rankBy<T>(items: T[], key: (t: T) => number): (T & { rank: number })[] {
  const sorted = items.slice().sort((a, b) => key(a) - key(b));
  let rank = 0;
  let prev: number | null = null;
  return sorted.map((it, i) => {
    const k = key(it);
    if (prev === null || k !== prev) rank = i + 1;
    prev = k;
    return { ...it, rank };
  });
}

export function standing(s: BaseState, pid: string, score: string, extra: Partial<StandingRow> = {}): Omit<StandingRow, 'rank'> {
  const p = player(s, pid);
  return { pid, name: p.name, color: p.color, team: p.team, score, ...extra };
}

export const fmtErrTotal = (ms: number) => (Number.isFinite(ms) ? `${fmtSec(ms / 1000)} s off` : 'MISS');

// ---------- teams ----------

export const teamMembers = (s: BaseState, t: TeamId) => s.players.filter((p) => p.team === t).map((p) => p.id);

/** Uneven teams play as repeated 1v1 duels. Duels per round = larger team size; the smaller team cycles. */
export function duelPairs(a: string[], b: string[]): [string, string][] {
  if (!a.length || !b.length) return [];
  const n = Math.max(a.length, b.length);
  const out: [string, string][] = [];
  for (let i = 0; i < n; i++) out.push([a[i % a.length], b[i % b.length]]);
  return out;
}

export function winnersOf(rows: { id: string; rank: number }[]): string[] {
  return rows.filter((r) => r.rank === 1).map((r) => r.id);
}

export const otherTeam = (t: TeamId): TeamId => (t === 'A' ? 'B' : 'A');

// ---------- winner rule ----------

/** How a multi-round game picks its winner: least total time off, or most rounds won. */
export type WinBy = 'time' | 'wins';

export const winByField = () => ({
  key: 'winby',
  label: 'Winner',
  options: [
    { value: 'time', label: 'Least time off' },
    { value: 'wins', label: 'Most rounds won' },
  ],
});

export const cfgWinBy = (raw: string | undefined, def: WinBy): WinBy => (raw === 'time' || raw === 'wins' ? raw : def);

/** Give a round win to whoever was closest this round (ties share). Needs 2+ players. Returns the winners. */
export function awardRound(wins: Record<string, number>, rows: { pid: string; errMs: number }[]): string[] {
  if (rows.length < 2) return [];
  const best = Math.min(...rows.map((r) => cs(r.errMs)));
  if (!Number.isFinite(best)) return [];
  const out = rows.filter((r) => cs(r.errMs) === best).map((r) => r.pid);
  out.forEach((pid) => (wins[pid] = (wins[pid] ?? 0) + 1));
  return out;
}

/** Ranking key (lower is better): the chosen rule first, the other one breaks ties. */
export function winByKey(by: WinBy, wins: number, errMs: number): number {
  const err = Math.round(Math.min(1e8, Number.isFinite(errMs) ? errMs : 1e8));
  return by === 'wins' ? -wins * 1e9 + err : err * 1000 - wins;
}

/** Score and sub-line for a standings row under the chosen rule. */
export function winByScore(by: WinBy, wins: number, errText: string, multi = true): { score: string; sub?: string } {
  if (!multi) return { score: errText };
  const w = `${wins} round${wins === 1 ? '' : 's'} won`;
  return by === 'wins' ? { score: w, sub: errText } : { score: errText, sub: w };
}
