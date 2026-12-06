import { fmtSec } from '../core/score';
import { baseState, START_GRACE_MS, rand, cs, evalStop, fmtErrTotal, player, rankBy, recordErr, sortRows, standing, stopRow, winnersOf, type StopEval } from './common';
import type { BaseState, Mode, RevealRow, Summary, Task } from './types';

const SET_MAX_MS = 30000;
const MATCH_CLIENT_MAX_MS = 60000;

interface S extends BaseState {
  setterIdx: number;
  stage: 'set' | 'match';
  lockedMs: number;
  results: Record<string, StopEval & { pid: string }>;
  points: Record<string, number>;
  totalErr: Record<string, number>;
  revealRows: RevealRow[];
  revealNote?: string;
}

const setter = (s: S) => s.players[s.setterIdx % s.players.length].id;

export const match: Mode<S, Record<string, never>> = {
  id: 'match',
  title: 'Match the Time',
  blurb: 'One player locks a secret time. Everyone else matches it blind.',
  icon: '🔒',
  solo: false,
  local: [2, 6],
  online: [2, 8],
  teams: false,
  fields: [],
  defaultConfig: () => ({}),
  init(ctx) {
    const s = baseState('match', ctx) as S;
    s.setterIdx = 0;
    s.stage = 'set';
    s.lockedMs = 0;
    s.results = {};
    s.points = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.totalErr = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.revealRows = [];
    return s;
  },
  tasks(s): Task[] {
    if (s.phase !== 'play') return [];
    const setId = setter(s);
    if (s.stage === 'set') {
      const id = `${s.round}:set`;
      if (s.results[id]) return [];
      return [{ id, pid: setId, kind: 'stop', label: 'Lock a secret time: stop whenever you like', seeIt: false, maxMs: SET_MAX_MS, timeoutMs: SET_MAX_MS + START_GRACE_MS + 8000 }];
    }
    return s.players
      .filter((p) => p.id !== setId && !s.results[`${s.round}:${p.id}`])
      .map((p) => ({
        id: `${s.round}:${p.id}`,
        pid: p.id,
        kind: 'stop' as const,
        label: `Match ${player(s, setId).name}'s locked time`,
        seeIt: false,
        maxMs: MATCH_CLIENT_MAX_MS,
        timeoutMs: s.lockedMs * 2 + 5000 + START_GRACE_MS + 4000,
      }));
  },
  submit(s, taskId, r) {
    const task = match.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    if (s.stage === 'set') {
      const el = !r.miss && typeof r.elapsedMs === 'number' ? Math.max(500, Math.min(SET_MAX_MS, r.elapsedMs)) : 3000 + Math.round(rand(s) * 5000);
      s.lockedMs = Math.round(el);
      s.results[taskId] = { pid: task.pid, elapsedMs: el, signedMs: 0, errMs: 0, miss: false };
      s.stage = 'match';
      return;
    }
    const ev = evalStop(s.lockedMs, r);
    s.results[taskId] = { ...ev, pid: task.pid };
    s.totalErr[task.pid] += ev.miss ? s.lockedMs : ev.errMs;
    recordErr(s, task.pid, ev.errMs);
    if (match.tasks(s).length) return;
    const setId = setter(s);
    const entries = s.players.filter((p) => p.id !== setId).map((p) => ({ pid: p.id, ev: s.results[`${s.round}:${p.id}`] }));
    const best = Math.min(...entries.map((e) => cs(e.ev.errMs)));
    const winners = Number.isFinite(best) ? entries.filter((e) => cs(e.ev.errMs) === best).map((e) => e.pid) : [];
    winners.forEach((w) => s.points[w]++);
    s.revealRows = sortRows(entries.map((e) => stopRow(s, e.pid, e.ev, winners.includes(e.pid) ? 'Turn win' : undefined)));
    s.revealNote = `${player(s, setId).name} locked ${fmtSec(s.lockedMs / 1000)} s`;
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.setterIdx + 1 >= s.players.length) {
      s.phase = 'over';
      return;
    }
    s.setterIdx++;
    s.round++;
    s.stage = 'set';
    s.lockedMs = 0;
    s.results = {};
    s.revealRows = [];
    s.phase = 'play';
  },
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => -s.points[p.id] * 1e9 + s.totalErr[p.id]);
    return {
      modeId: 'match',
      title: 'Match the Time',
      roundLabel: `Turn ${s.round} of ${s.players.length}`,
      info: s.stage === 'set' ? `${player(s, setter(s)).name} is locking a time` : `Locked by ${player(s, setter(s)).name}`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Turn ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => ({ ...standing(s, r.id, `${s.points[r.id]} won`, { sub: fmtErrTotal(s.totalErr[r.id]) }), rank: r.rank })),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      errStats: s.errStats,
    };
  },
};
