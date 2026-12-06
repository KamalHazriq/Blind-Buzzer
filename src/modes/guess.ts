import { fmtSec, fmtSigned, revealTier } from '../core/score';
import { baseState, START_GRACE_MS, fmtErrTotal, player, rankBy, recordErr, sortRows, standing, winnersOf } from './common';
import type { BaseState, Mode, RevealRow, Summary } from './types';

export interface GuessCfg {
  rounds: string;
  numpad: string; // 'on' | 'off' (host can disable online)
}

const MAX_MS = 20000;

interface S extends BaseState {
  cfg: GuessCfg;
  totalRounds: number;
  results: Record<string, { pid: string; actualMs: number; guessMs: number; errMs: number }>;
  totalErr: Record<string, number>;
  revealRows: RevealRow[];
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;

export const guess: Mode<S, GuessCfg> = {
  id: 'guess',
  title: 'Guess the Time',
  blurb: 'No target. Stop whenever, then guess how long it ran.',
  icon: '🤔',
  solo: true,
  local: [1, 6],
  online: [2, 8],
  teams: false,
  fields: [
    { key: 'rounds', label: 'Rounds', options: ['1', '3', '5'].map((v) => ({ value: v, label: v })) },
    { key: 'numpad', label: 'Number pad', onlineOnly: true, options: [{ value: 'on', label: 'Allowed' }, { value: 'off', label: 'Slider only' }] },
  ],
  defaultConfig: () => ({ rounds: '3', numpad: 'on' }),
  init(ctx) {
    const s = baseState('guess', ctx) as S;
    s.cfg = { ...ctx.cfg };
    s.totalRounds = Math.max(1, Math.min(5, Number(ctx.cfg.rounds) || 3));
    s.results = {};
    s.totalErr = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.revealRows = [];
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    return s.players
      .filter((p) => !s.results[tid(s, p.id)])
      .map((p) => ({
        id: tid(s, p.id),
        pid: p.id,
        kind: 'guess' as const,
        label: 'Stop whenever you like, then guess the time',
        seeIt: false,
        maxMs: MAX_MS,
        timeoutMs: MAX_MS + 30000 + START_GRACE_MS,
        allowNumpad: !s.online || s.cfg.numpad !== 'off',
      }));
  },
  submit(s, taskId, r) {
    const task = guess.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const miss = !!r.miss || typeof r.elapsedMs !== 'number' || typeof r.guessMs !== 'number';
    const actual = miss ? MAX_MS : Math.min(MAX_MS, r.elapsedMs!);
    const g = miss ? 0 : Math.max(0, Math.min(MAX_MS, r.guessMs!));
    const err = miss ? MAX_MS : Math.abs(g - actual);
    s.results[taskId] = { pid: task.pid, actualMs: actual, guessMs: g, errMs: err };
    s.totalErr[task.pid] += err;
    recordErr(s, task.pid, miss ? Infinity : err);
    if (guess.tasks(s).length) return;
    s.revealRows = sortRows(
      s.players.map((p) => {
        const res = s.results[tid(s, p.id)];
        const pl = player(s, p.id);
        return {
          pid: p.id,
          name: pl.name,
          color: pl.color,
          main: fmtSigned((res.guessMs - res.actualMs) / 1000),
          sub: `ran ${fmtSec(res.actualMs / 1000)} · guessed ${fmtSec(res.guessMs / 1000)}`,
          errMs: res.errMs,
          tier: revealTier(res.errMs / 1000),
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
    const rows = rankBy(s.players, (p) => Math.round(s.totalErr[p.id]));
    return {
      modeId: 'guess',
      title: 'Guess the Time',
      roundLabel: `Round ${s.round} of ${s.totalRounds}`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows } : undefined,
      standings: rows.map((r) => ({ ...standing(s, r.id, fmtErrTotal(s.totalErr[r.id])), rank: r.rank })),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      errStats: s.errStats,
    };
  },
};
