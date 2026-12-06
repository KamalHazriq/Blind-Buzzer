/**
 * Hot Seat: one player takes the seat and stops the clock blind. Everyone else then calls it:
 * early or late? The seat scores for accuracy, callers score for calling it right.
 */
import { fmtSec, fmtSigned, revealTier } from '../core/score';
import { baseState, DIFFICULTY_OPTIONS, pickTarget, MAX_SECONDS_FIELD, evalStop, player, rankBy, recordErr, standing, stopRow, stopTask, winnersOf, type StopEval } from './common';
import type { BaseState, Mode, RevealRow, Summary } from './types';

export interface HotSeatCfg {
  target: string;
  custom?: string;
  /** Longest random target in seconds. */
  maxs?: string;
  laps: string;
}

/** Seat points by grade. */
export const SEAT_POINTS = { perfect: 3, great: 2, good: 1, ok: 0, miss: 0 } as const;
export const EARLY = 0;
export const LATE = 1;

interface S extends BaseState {
  cfg: HotSeatCfg;
  totalRounds: number;
  targetMs: number;
  seatResult: StopEval | null;
  votes: Record<string, number>;
  points: Record<string, number>;
  revealRows: RevealRow[];
  revealNote?: string;
}

const seatOf = (s: S) => s.players[(s.round - 1) % s.players.length].id;
const voters = (s: S) => s.players.filter((p) => p.id !== seatOf(s) && !s.dropped[p.id]);

export const hotseat: Mode<S, HotSeatCfg> = {
  id: 'hotseat',
  title: 'Hot Seat',
  blurb: 'One player stops the clock. Everyone else calls it: early or late?',
  icon: '🪑',
  solo: false,
  local: [2, 6],
  online: [2, 8],
  teams: false,
  fields: [
    { key: 'target', label: 'Difficulty', options: DIFFICULTY_OPTIONS },
    MAX_SECONDS_FIELD,
    { key: 'laps', label: 'Turns each', options: ['1', '2', '3'].map((v) => ({ value: v, label: v })) },
  ],
  defaultConfig: () => ({ target: 'medium', laps: '1', maxs: '10' }),
  init(ctx) {
    const s = baseState('hotseat', ctx) as S;
    s.cfg = { ...ctx.cfg };
    s.totalRounds = s.players.length * Math.max(1, Math.min(3, Number(ctx.cfg.laps) || 1));
    s.points = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.seatResult = null;
    s.votes = {};
    s.revealRows = [];
    s.targetMs = pickTarget(s, s.cfg, 2, 9);
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    const seat = seatOf(s);
    if (!s.seatResult) return [stopTask(`${s.round}:seat`, seat, s.targetMs, `Hot seat: stop at ${fmtSec(s.targetMs / 1000)}`)];
    const name = player(s, seat).name;
    return voters(s)
      .filter((p) => s.votes[p.id] === undefined)
      .map((p) => ({
        id: `${s.round}:vote:${p.id}`.slice(0, 48),
        pid: p.id,
        kind: 'vote' as const,
        label: `${name} aimed for ${fmtSec(s.targetMs / 1000)}. Early or late?`,
        seeIt: false,
        maxMs: 0,
        timeoutMs: 40000,
      }));
  },
  submit(s, taskId, r) {
    const task = hotseat.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    if (!s.seatResult) {
      s.seatResult = evalStop(s.targetMs, r);
      recordErr(s, task.pid, s.seatResult.errMs);
    } else {
      s.votes[task.pid] = r.choice === LATE ? LATE : r.choice === EARLY ? EARLY : -1;
    }
    if (hotseat.tasks(s).length) return;
    const seat = seatOf(s);
    const res = s.seatResult;
    const tier = revealTier(res.errMs / 1000, res.miss);
    s.points[seat] += SEAT_POINTS[tier];
    const late = res.signedMs > 0;
    const exact = Math.abs(res.signedMs) < 5;
    const rows: RevealRow[] = [stopRow(s, seat, res, `Hot seat +${SEAT_POINTS[tier]}`)];
    for (const p of voters(s)) {
      const v = s.votes[p.id];
      const right = v !== -1 && v !== undefined && (exact || (v === LATE) === late);
      if (right) s.points[p.id] += 1;
      rows.push({
        pid: p.id,
        name: p.name,
        color: p.color,
        main: v === LATE ? 'Late' : v === EARLY ? 'Early' : 'No call',
        sub: right ? 'Called it' : 'Wrong call',
        tier: right ? 'great' : 'miss',
        tag: right ? '+1' : undefined,
      });
    }
    s.revealRows = rows;
    s.revealNote = `${player(s, seat).name} was ${res.miss ? 'way off' : exact ? 'spot on' : late ? 'late' : 'early'} (${res.miss ? 'MISS' : fmtSigned(res.signedMs / 1000)})`;
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.round >= s.totalRounds) {
      s.phase = 'over';
      return;
    }
    s.round++;
    s.seatResult = null;
    s.votes = {};
    s.revealRows = [];
    s.revealNote = undefined;
    s.targetMs = pickTarget(s, s.cfg, 2, 9);
    s.phase = 'play';
  },
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => -s.points[p.id]);
    const seat = player(s, seatOf(s)).name;
    return {
      modeId: 'hotseat',
      title: 'Hot Seat',
      roundLabel: `Turn ${s.round} of ${s.totalRounds}`,
      info: s.seatResult ? `${seat} stopped. Make your call` : `${seat} is in the hot seat · target ${fmtSec(s.targetMs / 1000)}`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Turn ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => ({ ...standing(s, r.id, `${s.points[r.id]} pts`), rank: r.rank })),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      errStats: s.errStats,
    };
  },
};
