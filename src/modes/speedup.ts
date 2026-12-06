/**
 * Speed up: every round the target gets longer and the allowed error gets smaller.
 * Hitting inside the window scores; the first round where anyone lands outside it ends the game.
 */
import { fmtSec } from '../core/score';
import { baseState, cs, evalStop, rand, rankBy, recordErr, sortRows, standing, stopRow, stopTask, winnersOf, type StopEval } from './common';
import type { BaseState, Mode, RevealRow, Summary } from './types';

export const MAX_ROUNDS = 15;
/** Allowed error in ms for a round: 0.50 s, then 15% tighter each round, never under 0.04 s. */
export const windowMs = (round: number) => Math.max(40, Math.round(500 * Math.pow(0.85, round - 1)));
/** Target for a round: about 1 s longer each round, with a random tenth. */
const targetFor = (s: BaseState) => (1 + s.round) * 1000 + Math.floor(rand(s) * 10) * 100;

interface S extends BaseState {
  targetMs: number;
  points: Record<string, number>;
  totalErr: Record<string, number>;
  results: Record<string, StopEval & { pid: string }>;
  revealRows: RevealRow[];
  revealNote?: string;
  endedBy: string[];
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;

export const speedup: Mode<S, Record<string, never>> = {
  id: 'speedup',
  title: 'Speed Up',
  blurb: 'Longer targets, tighter window every round. First one outside ends it.',
  icon: '🚀',
  solo: true,
  local: [1, 6],
  online: [1, 8],
  teams: false,
  fields: [],
  defaultConfig: () => ({}),
  init(ctx) {
    const s = baseState('speedup', ctx) as S;
    s.points = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.totalErr = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.results = {};
    s.revealRows = [];
    s.endedBy = [];
    s.targetMs = targetFor(s);
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    const win = fmtSec(windowMs(s.round) / 1000);
    return s.players
      .filter((p) => !s.results[tid(s, p.id)])
      .map((p) => stopTask(tid(s, p.id), p.id, s.targetMs, `Stop at ${fmtSec(s.targetMs / 1000)} (±${win})`));
  },
  submit(s, taskId, r) {
    const task = speedup.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const ev = evalStop(s.targetMs, r);
    s.results[taskId] = { ...ev, pid: task.pid };
    recordErr(s, task.pid, ev.errMs);
    s.totalErr[task.pid] += ev.miss ? s.targetMs : ev.errMs;
    if (speedup.tasks(s).length) return;
    const win = windowMs(s.round);
    s.endedBy = [];
    const rows = s.players.map((p) => {
      const res = s.results[tid(s, p.id)];
      const inside = !res.miss && cs(res.errMs) <= cs(win);
      const perfect = inside && res.errMs < 20;
      if (inside) s.points[p.id] += perfect ? 2 : 1;
      else s.endedBy.push(p.id);
      return stopRow(s, p.id, res, inside ? (perfect ? '+2 perfect' : '+1') : 'Outside');
    });
    s.revealRows = sortRows(rows);
    const names = s.endedBy.map((id) => s.players.find((p) => p.id === id)?.name ?? '?');
    s.revealNote = s.endedBy.length
      ? `${names.join(', ')} missed the ±${fmtSec(win / 1000)} window. Game over.`
      : `Everyone inside ±${fmtSec(win / 1000)}. Faster now…`;
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.endedBy.length || s.round >= MAX_ROUNDS) {
      s.phase = 'over';
      return;
    }
    s.round++;
    s.results = {};
    s.revealRows = [];
    s.revealNote = undefined;
    s.targetMs = targetFor(s);
    s.phase = 'play';
  },
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => -s.points[p.id] * 1e7 + Math.round(s.totalErr[p.id]));
    return {
      modeId: 'speedup',
      title: 'Speed Up',
      roundLabel: `Round ${s.round}`,
      info: `Target ${fmtSec(s.targetMs / 1000)} · window ±${fmtSec(windowMs(s.round) / 1000)}`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => ({ ...standing(s, r.id, `${s.points[r.id]} pts`, { sub: `${fmtSec(s.totalErr[r.id] / 1000)} s off` }), rank: r.rank })),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      headline: s.phase === 'over' && s.players.length === 1 ? `Reached round ${s.round} · ${s.points[s.players[0].id]} pts` : undefined,
      errStats: s.errStats,
    };
  },
};
