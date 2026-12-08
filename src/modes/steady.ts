/**
 * Steady Beat: reach a total in equal blind presses, like 30 s as 10 presses of 3 s.
 * Every press is judged against the interval on its own, so uneven presses cannot cancel out.
 */
import { fmtSec, revealTier } from '../core/score';
import {
  awardRound, baseState, cfgRounds, cfgWinBy, fmtErrTotal, player, rankBy, recordErr, roundOptions, sortRows,
  standing, START_GRACE_MS, winByField, winByKey, winByScore, winnersOf,
} from './common';
import type { BaseState, Mode, RevealRow, Summary, Task } from './types';

export interface SteadyCfg {
  /** Seconds per press. */
  interval: string;
  /** Number of presses. */
  presses: string;
  rounds: string;
  /** 'time' (default): least total time off. 'wins': most rounds won. */
  winby?: string;
}

/** Longest total, so a round stays short enough to play. */
export const STEADY_MAX_TOTAL_S = 60;

interface S extends BaseState {
  cfg: SteadyCfg;
  stepMs: number;
  presses: number;
  totalRounds: number;
  results: Record<string, { pid: string; segs: number[]; errMs: number; missed: number; miss: boolean }>;
  totalErr: Record<string, number>;
  roundWins: Record<string, number>;
  revealRows: RevealRow[];
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;

/** Interval and press count from the settings, capped so the total stays within 60 s. */
export function steadyPlan(cfg: Partial<SteadyCfg>): { stepS: number; presses: number } {
  const stepS = Math.max(1, Math.min(10, Math.round(Number(cfg.interval)) || 3));
  const want = Math.max(2, Math.min(10, Math.round(Number(cfg.presses)) || 10));
  return { stepS, presses: Math.max(2, Math.min(want, Math.floor(STEADY_MAX_TOTAL_S / stepS))) };
}

/** Error of one round: each press against the interval. A press of twice the interval or more counts as a full interval off. */
export function steadyError(stepMs: number, segs: number[]): { errMs: number; missed: number } {
  let errMs = 0;
  let missed = 0;
  for (const x of segs) {
    if (!(x < stepMs * 2)) {
      errMs += stepMs;
      missed++;
    } else errMs += Math.abs(x - stepMs);
  }
  return { errMs, missed };
}

export const steady: Mode<S, SteadyCfg> = {
  id: 'steady',
  title: 'Steady Beat',
  blurb: 'Reach a total in equal blind presses, like 30 s as 10 × 3 s. Every press is judged.',
  icon: '🥁',
  solo: true,
  local: [1, 6],
  online: [2, 8],
  teams: false,
  fields: [
    { key: 'interval', label: 'Each press', options: ['1', '2', '3', '4', '5', '10'].map((v) => ({ value: v, label: `${v} s` })) },
    { key: 'presses', label: 'Presses', options: ['2', '3', '4', '5', '6', '8', '10'].map((v) => ({ value: v, label: v })) },
    { key: 'rounds', label: 'Rounds', options: roundOptions(['1', '3', '5']) },
    winByField(),
  ],
  defaultConfig: () => ({ interval: '3', presses: '10', rounds: '1', winby: 'time' }),
  init(ctx) {
    const s = baseState('steady', ctx) as S;
    s.cfg = { ...ctx.cfg };
    const plan = steadyPlan(ctx.cfg);
    s.stepMs = plan.stepS * 1000;
    s.presses = plan.presses;
    s.totalRounds = cfgRounds(ctx.cfg.rounds, 1, 5);
    s.results = {};
    s.totalErr = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.roundWins = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.revealRows = [];
    return s;
  },
  tasks(s): Task[] {
    if (s.phase !== 'play') return [];
    const total = s.stepMs * s.presses;
    return s.players
      .filter((p) => !s.results[tid(s, p.id)])
      .map((p) => ({
        id: tid(s, p.id),
        pid: p.id,
        kind: 'build' as const,
        label: `Reach ${fmtSec(total / 1000)}: ${s.presses} presses of ${fmtSec(s.stepMs / 1000)}`,
        targetMs: total,
        stepMs: s.stepMs,
        seeIt: false,
        segments: s.presses,
        maxMs: total * 2,
        timeoutMs: total * 2 + 10000 * s.presses + START_GRACE_MS,
      }));
  },
  submit(s, taskId, r) {
    const task = steady.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const segs = Array.isArray(r.segmentsMs) ? r.segmentsMs.slice(0, s.presses).map((x) => Math.max(0, Math.min(s.stepMs * 2, Number(x) || 0))) : [];
    const miss = !!r.miss || segs.length !== s.presses;
    const full = miss ? { errMs: s.stepMs * s.presses, missed: s.presses } : steadyError(s.stepMs, segs);
    s.results[taskId] = { pid: task.pid, segs, errMs: full.errMs, missed: full.missed, miss };
    s.totalErr[task.pid] += full.errMs;
    recordErr(s, task.pid, miss ? Infinity : full.errMs);
    if (steady.tasks(s).length) return;
    const winners = awardRound(s.roundWins, s.players.map((p) => ({ pid: p.id, errMs: s.results[tid(s, p.id)].errMs })));
    s.revealRows = sortRows(
      s.players.map((p) => {
        const res = s.results[tid(s, p.id)];
        const pl = player(s, p.id);
        const sum = res.segs.reduce((a, b) => a + b, 0);
        return {
          pid: p.id,
          name: pl.name,
          color: pl.color,
          main: res.miss ? 'MISS' : `${fmtSec(res.errMs / 1000)} off`,
          sub: res.miss ? undefined : `${res.segs.map((x) => fmtSec(x / 1000)).join(' · ')} = ${fmtSec(sum / 1000)}${res.missed ? ` · ${res.missed} way off` : ''}`,
          errMs: res.errMs,
          tier: revealTier(res.errMs / s.presses / 1000, res.miss),
          tag: winners.includes(p.id) ? 'Round win' : undefined,
        };
      }),
    );
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.round >= s.totalRounds) {
      s.phase = 'over';
      return;
    }
    s.round++;
    s.results = {};
    s.revealRows = [];
    s.phase = 'play';
  },
  summary(s): Summary {
    const by = cfgWinBy(s.cfg.winby, 'time');
    const rows = rankBy(s.players, (p) => winByKey(by, s.roundWins[p.id], s.totalErr[p.id]));
    return {
      modeId: 'steady',
      title: 'Steady Beat',
      roundLabel: `Round ${s.round} of ${s.totalRounds}`,
      info: `${s.presses} × ${fmtSec(s.stepMs / 1000)} = ${fmtSec((s.stepMs * s.presses) / 1000)} · each press is judged`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows, note: `Aim: ${fmtSec(s.stepMs / 1000)} every press` } : undefined,
      standings: rows.map((r) => {
        const w = winByScore(by, s.roundWins[r.id], fmtErrTotal(s.totalErr[r.id]), s.players.length > 1);
        return { ...standing(s, r.id, w.score, { sub: w.sub }), rank: r.rank };
      }),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      errStats: s.errStats,
    };
  },
};
