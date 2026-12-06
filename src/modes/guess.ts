import { fmtSec, fmtSigned, revealTier } from '../core/score';
import { baseState, cfgMax, cfgRounds, START_GRACE_MS, fmtErrTotal, MAX_SECONDS_FIELD, player, rand, rankBy, recordErr, roundOptions, sortRows, standing, winnersOf } from './common';
import type { BaseState, Mode, RevealRow, Summary } from './types';

export interface GuessCfg {
  rounds: string;
  numpad: string; // 'on' | 'off' (host can disable online)
  /** 'auto': the clock stops itself after a hidden random time. 'self': you stop it. */
  how?: string;
  maxs?: string;
}

const MAX_MS = 20000;

interface S extends BaseState {
  cfg: GuessCfg;
  totalRounds: number;
  results: Record<string, { pid: string; actualMs: number; guessMs: number; errMs: number }>;
  totalErr: Record<string, number>;
  revealRows: RevealRow[];
  /** Auto mode: hidden run time per player this round. */
  runs: Record<string, number>;
}

const isAuto = (s: S) => s.cfg.how === 'auto';

/** A hidden run time for each player, in hundredths, 2 s up to max seconds. */
function rollRuns(s: S) {
  const maxS = cfgMax(s.cfg, 12);
  const minS = Math.min(2, maxS - 1);
  s.runs = Object.fromEntries(s.players.map((p) => [p.id, Math.round((minS + rand(s) * (maxS - minS)) * 100) * 10]));
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;

export const guess: Mode<S, GuessCfg> = {
  id: 'guess',
  title: 'Guess the Time',
  blurb: 'A clock runs blind and stops by itself. Guess how long it ran.',
  icon: '🤔',
  solo: true,
  local: [1, 6],
  online: [2, 8],
  teams: false,
  fields: [
    { key: 'how', label: 'Who stops the clock', options: [{ value: 'auto', label: 'It stops by itself' }, { value: 'self', label: 'You stop it' }] },
    MAX_SECONDS_FIELD,
    { key: 'rounds', label: 'Rounds', options: roundOptions() },
    { key: 'numpad', label: 'Number pad', onlineOnly: true, options: [{ value: 'on', label: 'Allowed' }, { value: 'off', label: 'Slider only' }] },
  ],
  defaultConfig: () => ({ how: 'auto', rounds: '3', numpad: 'on', maxs: '10' }),
  init(ctx) {
    const s = baseState('guess', ctx) as S;
    s.cfg = { ...ctx.cfg };
    s.totalRounds = cfgRounds(ctx.cfg.rounds, 3);
    rollRuns(s);
    s.results = {};
    s.totalErr = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.revealRows = [];
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    return s.players
      .filter((p) => !s.results[tid(s, p.id)])
      .map((p) => {
        const auto = isAuto(s);
        const maxMs = auto ? cfgMax(s.cfg, 12) * 1000 : MAX_MS;
        return {
          id: tid(s, p.id),
          pid: p.id,
          kind: 'guess' as const,
          label: auto ? 'The clock stops by itself. Guess how long it ran' : 'Stop whenever you like, then guess the time',
          seeIt: false,
          maxMs,
          timeoutMs: maxMs + 30000 + START_GRACE_MS,
          allowNumpad: !s.online || s.cfg.numpad !== 'off',
          ...(auto ? { runMs: s.runs[p.id] } : {}),
        };
      });
  },
  submit(s, taskId, r) {
    const task = guess.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const cap = task.maxMs;
    const miss = !!r.miss || typeof r.guessMs !== 'number' || (!task.runMs && typeof r.elapsedMs !== 'number');
    // auto: the host's own hidden time is the answer, not what the client reports
    const actual = task.runMs ?? (miss ? cap : Math.min(cap, r.elapsedMs!));
    const g = miss ? 0 : Math.max(0, Math.min(cap, r.guessMs!));
    const err = miss ? cap : Math.abs(g - actual);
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
    rollRuns(s);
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
