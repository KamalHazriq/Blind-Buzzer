/**
 * Reaction: press once to get set, wait for GO, press again as fast as you can.
 * Every player gets the same random wait each round. Pressing before GO is a false start.
 */
import { baseState, START_GRACE_MS, player, rand, rankBy, sortRows, standing, winnersOf } from './common';
import type { BaseState, Mode, RevealRow, Summary, TaskResult } from './types';
import type { RevealTier } from '../core/score';

export interface ReactionCfg {
  rounds: string;
  /** Online: 'together' = one GO from the host for everyone; 'own' = each player gets their own GO. */
  start?: string;
}

/** A false start counts as this many ms. */
export const FALSE_START_MS = 1000;
/** No press within this long after GO is a miss. */
export const REACT_MAX_MS = 2000;

interface S extends BaseState {
  sync: boolean;
  totalRounds: number;
  delayMs: number;
  results: Record<string, { ms: number; miss: boolean }>;
  total: Record<string, number>;
  best: Record<string, number>;
  revealRows: RevealRow[];
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;
const newDelay = (s: S) => 1500 + Math.round(rand(s) * 3000);

export function reactTier(ms: number, miss: boolean): RevealTier {
  if (miss) return 'miss';
  return ms < 200 ? 'perfect' : ms < 250 ? 'great' : ms < 320 ? 'good' : ms < 450 ? 'ok' : 'miss';
}

export const reaction: Mode<S, ReactionCfg> = {
  id: 'reaction',
  title: 'Fastest Click',
  blurb: 'Reaction race: press to get set, wait for GO, click as fast as you can. Fastest average wins.',
  icon: '⚡',
  solo: true,
  local: [1, 6],
  online: [1, 8],
  teams: false,
  fields: [
    { key: 'rounds', label: 'Rounds', options: ['3', '5', '10', '15', '20'].map((v) => ({ value: v, label: v })) },
    { key: 'start', label: 'GO signal', onlineOnly: true, options: [{ value: 'together', label: 'Same GO for all (race)' }, { value: 'own', label: 'Each on their own' }] },
  ],
  defaultConfig: () => ({ rounds: '5', start: 'together' }),
  init(ctx) {
    const s = baseState('reaction', ctx) as S;
    s.totalRounds = Math.max(1, Math.min(20, Number(ctx.cfg.rounds) || 5));
    s.sync = ctx.online && ctx.cfg.start !== 'own';
    s.results = {};
    s.total = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.best = Object.fromEntries(s.players.map((p) => [p.id, Infinity]));
    s.revealRows = [];
    s.delayMs = newDelay(s);
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    return s.players
      .filter((p) => !s.results[tid(s, p.id)])
      .map((p) => ({
        id: tid(s, p.id),
        pid: p.id,
        kind: 'react' as const,
        label: 'Wait for GO, then press',
        seeIt: false,
        delayMs: s.delayMs,
        ...(s.sync ? { syncGo: true } : {}),
        maxMs: REACT_MAX_MS,
        // a race waits up to 15 s for stragglers to get set before GO
        timeoutMs: s.delayMs + REACT_MAX_MS + START_GRACE_MS + (s.sync ? 19000 : 4000),
      }));
  },
  submit(s, taskId, r: TaskResult) {
    const task = reaction.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const el = Number(r.elapsedMs);
    const miss = !!r.miss || !Number.isFinite(el) || el > REACT_MAX_MS;
    const ms = miss ? FALSE_START_MS : Math.max(0, el);
    s.results[taskId] = { ms, miss };
    s.total[task.pid] += ms;
    if (!miss) s.best[task.pid] = Math.min(s.best[task.pid], ms);
    if (reaction.tasks(s).length) return;
    s.revealRows = sortRows(
      s.players.map((p) => {
        const res = s.results[tid(s, p.id)];
        const pl = player(s, p.id);
        return {
          pid: p.id,
          name: pl.name,
          color: pl.color,
          main: res.miss ? 'FALSE START' : `${Math.round(res.ms)} ms`,
          sub: res.miss ? `+${FALSE_START_MS} ms penalty` : `${(res.ms / 1000).toFixed(3)} s`,
          errMs: res.ms,
          tier: reactTier(res.ms, res.miss),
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
    s.delayMs = newDelay(s);
    s.phase = 'play';
  },
  summary(s): Summary {
    const done = s.phase === 'play' ? s.round - 1 : s.round;
    const rows = rankBy(s.players, (p) => Math.round(s.total[p.id]));
    return {
      modeId: 'reaction',
      title: 'Fastest Click',
      roundLabel: `Round ${s.round} of ${s.totalRounds}`,
      info: 'Press to get set, then again on GO',
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows } : undefined,
      standings: rows.map((r) => ({
        ...standing(s, r.id, done ? `${Math.round(s.total[r.id] / done)} ms avg` : '-', {
          sub: Number.isFinite(s.best[r.id]) ? `best ${Math.round(s.best[r.id])} ms` : undefined,
        }),
        rank: r.rank,
      })),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      errStats: s.errStats,
    };
  },
};
