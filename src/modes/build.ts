import { fmtSec, fmtSigned, revealTier } from '../core/score';
import { baseState, START_GRACE_MS, fmtErrTotal, player, rankBy, recordErr, sortRows, standing, targetFromCfg, winnersOf } from './common';
import type { BaseState, Mode, RevealRow, Summary } from './types';

export interface BuildCfg {
  target: string;
  segments: string;
  rounds: string;
}

interface S extends BaseState {
  cfg: BuildCfg;
  segments: number;
  totalRounds: number;
  targetMs: number;
  results: Record<string, { pid: string; sumMs: number; errMs: number; miss: boolean; segs: number[] }>;
  totalErr: Record<string, number>;
  revealRows: RevealRow[];
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;

export const build: Mode<S, BuildCfg> = {
  id: 'build',
  title: 'Build the Time',
  blurb: 'Hit a total with several blind start-stop segments.',
  icon: '🧱',
  solo: true,
  local: [1, 6],
  online: [2, 8],
  teams: false,
  fields: [
    {
      key: 'target',
      label: 'Total',
      options: [
        { value: '6', label: '6 s' },
        { value: '10', label: '10 s' },
        { value: '15', label: '15 s' },
        { value: 'random', label: 'Random' },
      ],
    },
    { key: 'segments', label: 'Segments', options: ['2', '3', '4', '5'].map((v) => ({ value: v, label: v })) },
    { key: 'rounds', label: 'Rounds', options: ['1', '3', '5'].map((v) => ({ value: v, label: v })) },
  ],
  defaultConfig: () => ({ target: '10', segments: '3', rounds: '1' }),
  init(ctx) {
    const s = baseState('build', ctx) as S;
    s.cfg = { ...ctx.cfg };
    s.segments = Math.max(2, Math.min(5, Number(ctx.cfg.segments) || 3));
    s.totalRounds = Math.max(1, Math.min(5, Number(ctx.cfg.rounds) || 1));
    s.results = {};
    s.totalErr = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.revealRows = [];
    s.targetMs = targetFromCfg(s, s.cfg.target, 6, 15);
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    return s.players
      .filter((p) => !s.results[tid(s, p.id)])
      .map((p) => ({
        id: tid(s, p.id),
        pid: p.id,
        kind: 'build' as const,
        label: `Build ${fmtSec(s.targetMs / 1000)} in ${s.segments} segments`,
        targetMs: s.targetMs,
        seeIt: false,
        segments: s.segments,
        maxMs: s.targetMs * 2,
        timeoutMs: s.targetMs * 2 + 10000 * s.segments + START_GRACE_MS,
      }));
  },
  submit(s, taskId, r) {
    const task = build.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const segs = Array.isArray(r.segmentsMs) ? r.segmentsMs.slice(0, s.segments).map((x) => Math.max(0, Math.min(s.targetMs * 2, Number(x) || 0))) : [];
    const sum = segs.reduce((a, b) => a + b, 0);
    const miss = !!r.miss || segs.length !== s.segments || sum >= s.targetMs * 2;
    const err = miss ? s.targetMs : Math.abs(sum - s.targetMs);
    s.results[taskId] = { pid: task.pid, sumMs: sum, errMs: err, miss, segs };
    s.totalErr[task.pid] += err;
    recordErr(s, task.pid, miss ? Infinity : err);
    if (build.tasks(s).length) return;
    s.revealRows = sortRows(
      s.players.map((p) => {
        const res = s.results[tid(s, p.id)];
        const pl = player(s, p.id);
        return {
          pid: p.id,
          name: pl.name,
          color: pl.color,
          main: res.miss ? 'MISS' : fmtSigned((res.sumMs - s.targetMs) / 1000),
          sub: res.segs.map((x) => fmtSec(x / 1000)).join(' + ') + ` = ${fmtSec(res.sumMs / 1000)}`,
          errMs: res.miss ? Infinity : res.errMs,
          tier: revealTier(res.errMs / 1000, res.miss),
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
    s.targetMs = targetFromCfg(s, s.cfg.target, 6, 15);
    s.phase = 'play';
  },
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => Math.round(s.totalErr[p.id]));
    return {
      modeId: 'build',
      title: 'Build the Time',
      roundLabel: `Round ${s.round} of ${s.totalRounds}`,
      info: `Total ${fmtSec(s.targetMs / 1000)} · ${s.segments} segments`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows } : undefined,
      standings: rows.map((r) => ({ ...standing(s, r.id, fmtErrTotal(s.totalErr[r.id])), rank: r.rank })),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      errStats: s.errStats,
    };
  },
};
