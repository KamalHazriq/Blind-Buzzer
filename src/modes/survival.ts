import { fmtSec } from '../core/score';
import { baseState, evalStop, MAX_SECONDS_FIELD, pickTarget, rankBy, recordErr, sortRows, standing, stopRow, stopTask, winnersOf, type StopEval } from './common';
import type { BaseState, Mode, RevealRow, Summary } from './types';

export interface SurvivalCfg {
  maxs?: string;
}

export const allowedMs = (round: number) => Math.max(50, 500 * Math.pow(0.92, round - 1));

interface S extends BaseState {
  cfg: SurvivalCfg;
  targetMs: number;
  alive: Record<string, boolean>;
  survived: Record<string, number>;
  results: Record<string, StopEval & { pid: string }>;
  revealRows: RevealRow[];
  revealNote?: string;
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;

export const survival: Mode<S, SurvivalCfg> = {
  id: 'survival',
  title: 'Survival',
  blurb: 'Random targets, shrinking margin. One miss and you are out.',
  icon: '🫀',
  solo: true,
  local: [1, 6],
  online: [2, 8],
  teams: false,
  fields: [MAX_SECONDS_FIELD],
  defaultConfig: () => ({ maxs: '10' }),
  init(ctx) {
    const s = baseState('survival', ctx) as S;
    s.cfg = { ...ctx.cfg };
    s.alive = {};
    s.survived = {};
    s.results = {};
    s.revealRows = [];
    for (const p of s.players) {
      s.alive[p.id] = true;
      s.survived[p.id] = 0;
    }
    s.targetMs = pickTarget(s, { target: 'random', maxs: s.cfg?.maxs }, 2, 10);
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    const allowed = fmtSec(allowedMs(s.round) / 1000);
    return s.players
      .filter((p) => s.alive[p.id] && !s.results[tid(s, p.id)])
      .map((p) => stopTask(tid(s, p.id), p.id, s.targetMs, `Stop at ${fmtSec(s.targetMs / 1000)} (±${allowed})`));
  },
  submit(s, taskId, r) {
    const task = survival.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const ev = evalStop(s.targetMs, r);
    s.results[taskId] = { ...ev, pid: task.pid };
    recordErr(s, task.pid, ev.errMs);
    if (survival.tasks(s).length) return;
    const allowed = allowedMs(s.round);
    const rows: RevealRow[] = [];
    for (const p of s.players) {
      const res = s.results[tid(s, p.id)];
      if (!res) continue;
      const ok = !res.miss && res.errMs <= allowed;
      if (ok) s.survived[p.id] = s.round;
      else s.alive[p.id] = false;
      rows.push(stopRow(s, p.id, res, ok ? 'Safe' : 'Out'));
    }
    s.revealRows = sortRows(rows);
    s.revealNote = `Allowed ±${fmtSec(allowed / 1000)}`;
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (!s.players.some((p) => s.alive[p.id])) {
      s.phase = 'over';
      return;
    }
    s.round++;
    s.results = {};
    s.revealRows = [];
    s.targetMs = pickTarget(s, { target: 'random', maxs: s.cfg?.maxs }, 2, 10);
    s.phase = 'play';
  },
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => -s.survived[p.id]);
    return {
      modeId: 'survival',
      title: 'Survival',
      roundLabel: `Round ${s.round}`,
      info: `Target ${fmtSec(s.targetMs / 1000)} · allowed ±${fmtSec(allowedMs(s.round) / 1000)}`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => ({
        ...standing(s, r.id, `${s.survived[r.id]} survived`, { out: !s.alive[r.id], sub: s.alive[r.id] ? 'alive' : 'out' }),
        rank: r.rank,
      })),
      winners: s.phase === 'over' && s.players.length > 1 ? winnersOf(rows) : s.phase === 'over' ? s.players.map((p) => p.id) : [],
      headline: s.phase === 'over' && s.players.length === 1 ? `Survived ${s.survived[s.players[0].id]} rounds` : undefined,
      errStats: s.errStats,
    };
  },
};
