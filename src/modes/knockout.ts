import { fmtSec } from '../core/score';
import { baseState, cs, evalStop, player, rankBy, recordErr, sortRows, standing, stopRow, stopTask, targetFromCfg, teamMembers, type StopEval } from './common';
import type { BaseState, Mode, RevealRow, Summary, TeamId } from './types';

export interface KnockoutCfg {
  target: string;
}

interface S extends BaseState {
  cfg: KnockoutCfg;
  targetMs: number;
  lives: Record<string, number>;
  maxLives: Record<string, number>;
  outOrder: string[];
  participants: string[];
  suddenDeath: boolean;
  results: Record<string, StopEval & { pid: string }>;
  revealRows: RevealRow[];
  revealNote?: string;
  winnerTeam?: TeamId | null;
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;
const aliveIds = (s: S) => s.players.filter((p) => s.lives[p.id] > 0).map((p) => p.id);

function teamAlive(s: S, t: TeamId) {
  return teamMembers(s, t).some((id) => s.lives[id] > 0);
}

function checkOver(s: S): boolean {
  if (s.teams) {
    const a = teamAlive(s, 'A');
    const b = teamAlive(s, 'B');
    if (a && b) return false;
    s.winnerTeam = a ? 'A' : b ? 'B' : null;
    return true;
  }
  return aliveIds(s).length <= 1;
}

function eliminate(s: S, pid: string) {
  s.lives[pid] = Math.max(0, s.lives[pid] - 1);
  if (s.lives[pid] === 0 && !s.outOrder.includes(pid)) s.outOrder.push(pid);
}

export const knockout: Mode<S, KnockoutCfg> = {
  id: 'knockout',
  title: 'Knockout',
  blurb: 'Same target for all. Furthest off is out each round.',
  icon: '🥊',
  solo: false,
  local: [3, 6],
  online: [3, 8],
  onlineTeamsMin: 2,
  teams: true,
  fields: [
    {
      key: 'target',
      label: 'Target',
      options: [
        { value: '3', label: '3 s' },
        { value: '5', label: '5 s' },
        { value: '7', label: '7 s' },
        { value: '10', label: '10 s' },
        { value: 'random', label: 'Random' },
      ],
    },
  ],
  defaultConfig: () => ({ target: 'random' }),
  init(ctx) {
    const s = baseState('knockout', ctx) as S;
    s.cfg = { ...ctx.cfg };
    s.lives = {};
    s.maxLives = {};
    const sizeA = s.players.filter((p) => p.team === 'A').length;
    const sizeB = s.players.filter((p) => p.team === 'B').length;
    const largest = Math.max(sizeA, sizeB);
    for (const p of s.players) {
      const own = p.team === 'A' ? sizeA : sizeB;
      const lives = s.teams && own > 0 ? Math.ceil(largest / own) : 1;
      s.lives[p.id] = lives;
      s.maxLives[p.id] = lives;
    }
    s.outOrder = [];
    s.participants = aliveIds(s);
    s.suddenDeath = false;
    s.results = {};
    s.revealRows = [];
    s.targetMs = targetFromCfg(s, s.cfg.target, 2, 10);
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    return s.participants
      .filter((pid) => s.lives[pid] > 0 && !s.results[tid(s, pid)])
      .map((pid) => stopTask(tid(s, pid), pid, s.targetMs, s.suddenDeath ? `Sudden death: stop at ${fmtSec(s.targetMs / 1000)}` : undefined));
  },
  drop(s, pid) {
    if (s.lives[pid] > 0) {
      s.lives[pid] = 0;
      s.outOrder.push(pid);
    }
    s.participants = s.participants.filter((id) => id !== pid);
    if (s.phase === 'play' && checkOver(s)) s.phase = 'over';
    else if (s.phase === 'play' && !knockout.tasks(s).length && Object.keys(s.results).length) finishRound(s);
  },
  submit(s, taskId, r) {
    const task = knockout.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const ev = evalStop(s.targetMs, r);
    s.results[taskId] = { ...ev, pid: task.pid };
    recordErr(s, task.pid, ev.errMs);
    if (knockout.tasks(s).length) return;
    finishRound(s);
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (checkOver(s)) {
      s.phase = 'over';
      return;
    }
    s.round++;
    s.results = {};
    s.revealRows = [];
    s.revealNote = undefined;
    if (!s.suddenDeath) s.participants = aliveIds(s);
    s.targetMs = targetFromCfg(s, s.cfg.target, 2, 10);
    s.phase = 'play';
  },
  summary(s): Summary {
    // rank: alive first (more lives better), then later elimination is better
    const rows = rankBy(s.players, (p) => {
      if (s.lives[p.id] > 0) return -1000 - s.lives[p.id];
      return -s.outOrder.indexOf(p.id);
    });
    const over = s.phase === 'over';
    const winners = over
      ? s.teams
        ? s.players.filter((p) => s.winnerTeam && p.team === s.winnerTeam).map((p) => p.id)
        : aliveIds(s)
      : [];
    return {
      modeId: 'knockout',
      title: 'Knockout',
      roundLabel: `${s.suddenDeath ? 'Sudden death · ' : ''}Round ${s.round}`,
      info: `Target ${fmtSec(s.targetMs / 1000)} · ${aliveIds(s).length} left`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => ({
        ...standing(s, r.id, s.lives[r.id] > 0 ? 'in' : 'out', {
          out: s.lives[r.id] === 0,
          lives: s.teams ? s.lives[r.id] : undefined,
          maxLives: s.teams ? s.maxLives[r.id] : undefined,
        }),
        rank: r.rank,
      })),
      teamStandings: s.teams
        ? (['A', 'B'] as TeamId[]).map((t) => ({ team: t, score: `${teamMembers(s, t).filter((id) => s.lives[id] > 0).length} in`, sub: `${teamMembers(s, t).reduce((a, id) => a + s.lives[id], 0)} lives` }))
        : undefined,
      winners,
      winnerTeam: s.teams && over ? s.winnerTeam ?? null : undefined,
      errStats: s.errStats,
    };
  },
};

function finishRound(s: S) {
  const entries = s.participants.filter((pid) => s.results[tid(s, pid)]).map((pid) => ({ pid, ev: s.results[tid(s, pid)] }));
  if (!entries.length) {
    s.phase = checkOver(s) ? 'over' : 'reveal';
    return;
  }
  const worst = Math.max(...entries.map((e) => cs(e.ev.errMs)));
  const worstIds = entries.filter((e) => cs(e.ev.errMs) === worst).map((e) => e.pid);
  const rows = entries.map((e) => stopRow(s, e.pid, e.ev));
  if (worstIds.length > 1) {
    // tie for worst: sudden death between the tied players
    s.suddenDeath = true;
    s.participants = worstIds;
    rows.forEach((r) => worstIds.includes(r.pid) && (r.tag = 'Sudden death'));
    s.revealNote = `Tie for worst: ${worstIds.map((id) => player(s, id).name).join(', ')} go to sudden death`;
  } else {
    const loser = worstIds[0];
    eliminate(s, loser);
    s.suddenDeath = false;
    rows.forEach((r) => r.pid === loser && (r.tag = s.lives[loser] > 0 ? 'Life lost' : 'Eliminated'));
    s.revealNote = `${player(s, loser).name} ${s.lives[loser] > 0 ? 'loses a life' : 'is out'}`;
  }
  s.revealRows = sortRows(rows);
  s.phase = 'reveal';
}
