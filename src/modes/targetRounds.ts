/**
 * Shared engine for "everyone attempts the same target each round" modes (Closest to X, Time Ladder).
 * Without teams all players attempt every round. With teams each round is a series of 1v1 duels.
 */
import { fmtSec } from '../core/score';
import {
  baseState, cs, duelPairs, evalStop, player, recordErr, sortRows, stopRow, stopTask, teamMembers,
  type StopEval,
} from './common';
import type { BaseState, ModeContext, ModeId, RevealRow, Task, TaskResult, TeamId } from './types';

export interface TRState extends BaseState {
  totalRounds: number;
  targetMs: number;
  results: Record<string, StopEval & { pid: string }>;
  totalErr: Record<string, number>;
  misses: Record<string, number>;
  roundWins: Record<string, number>;
  duels: [string, string][];
  duelIdx: number;
  duelWins: Record<TeamId, number>;
  roundDuelWins: Record<TeamId, number>;
  teamRoundWins: Record<TeamId, number>;
  teamErr: Record<TeamId, number>;
  revealRows: RevealRow[];
  revealNote?: string;
}

export function trInit(id: ModeId, ctx: ModeContext<unknown>, totalRounds: number, pickTarget: (s: TRState) => number): TRState {
  const s = baseState(id, ctx) as TRState;
  s.totalRounds = totalRounds;
  s.results = {};
  s.totalErr = {};
  s.misses = {};
  s.roundWins = {};
  for (const p of s.players) {
    s.totalErr[p.id] = 0;
    s.misses[p.id] = 0;
    s.roundWins[p.id] = 0;
  }
  s.duels = s.teams ? duelPairs(teamMembers(s, 'A'), teamMembers(s, 'B')) : [];
  s.duelIdx = 0;
  s.duelWins = { A: 0, B: 0 };
  s.roundDuelWins = { A: 0, B: 0 };
  s.teamRoundWins = { A: 0, B: 0 };
  s.teamErr = { A: 0, B: 0 };
  s.revealRows = [];
  s.targetMs = pickTarget(s);
  return s;
}

export function trTasks(s: TRState, label?: string): Task[] {
  if (s.phase !== 'play') return [];
  if (s.teams) {
    const duel = s.duels[s.duelIdx];
    if (!duel) return [];
    return duel
      .map((pid, side) => stopTask(`${s.round}:${s.duelIdx}:${side}`, pid, s.targetMs, label))
      .filter((t) => !s.results[t.id]);
  }
  return s.players
    .map((p) => stopTask(`${s.round}:${p.id}`, p.id, s.targetMs, label))
    .filter((t) => !s.results[t.id]);
}

function addErr(s: TRState, pid: string, ev: StopEval) {
  s.totalErr[pid] += ev.miss ? s.targetMs : ev.errMs;
  if (ev.miss) s.misses[pid] += 1;
  recordErr(s, pid, ev.errMs);
}

export function trSubmit(s: TRState, taskId: string, r: TaskResult) {
  if (s.phase !== 'play') return;
  const task = trTasks(s).find((t) => t.id === taskId);
  if (!task) return;
  const ev = evalStop(s.targetMs, r);
  s.results[taskId] = { ...ev, pid: task.pid };
  addErr(s, task.pid, ev);
  const team = player(s, task.pid).team;
  if (team) s.teamErr[team] += ev.miss ? s.targetMs : ev.errMs;

  if (s.teams) {
    if (trTasks(s).length) return;
    const [a, b] = s.duels[s.duelIdx];
    const ea = s.results[`${s.round}:${s.duelIdx}:0`];
    const eb = s.results[`${s.round}:${s.duelIdx}:1`];
    let tag = 'Tie';
    if (cs(ea.errMs) < cs(eb.errMs)) {
      s.roundDuelWins.A++;
      s.duelWins.A++;
      tag = 'Wins duel';
    } else if (cs(eb.errMs) < cs(ea.errMs)) {
      s.roundDuelWins.B++;
      s.duelWins.B++;
      tag = 'Wins duel';
    }
    const wa = tag === 'Wins duel' && cs(ea.errMs) < cs(eb.errMs);
    s.revealRows.push(stopRow(s, a, ea, wa ? tag : tag === 'Tie' ? 'Tie' : undefined));
    s.revealRows.push(stopRow(s, b, eb, !wa && tag === 'Wins duel' ? tag : tag === 'Tie' ? 'Tie' : undefined));
    s.duelIdx++;
    if (s.duelIdx < s.duels.length) return;
    const { A, B } = s.roundDuelWins;
    if (A > B) s.teamRoundWins.A++;
    else if (B > A) s.teamRoundWins.B++;
    s.revealNote = A === B ? `Round tied ${A}-${B}` : `${A > B ? 'Team A' : 'Team B'} takes the round ${Math.max(A, B)}-${Math.min(A, B)}`;
    s.phase = 'reveal';
    return;
  }

  if (trTasks(s).length) return;
  const rows = s.players.map((p) => ({ pid: p.id, ev: s.results[`${s.round}:${p.id}`] }));
  const best = Math.min(...rows.map((r) => cs(r.ev.errMs)));
  const winners = Number.isFinite(best) ? rows.filter((r) => cs(r.ev.errMs) === best).map((r) => r.pid) : [];
  winners.forEach((w) => s.roundWins[w]++);
  s.revealRows = sortRows(rows.map((r) => stopRow(s, r.pid, r.ev, winners.includes(r.pid) && rows.length > 1 ? 'Round win' : undefined)));
  s.revealNote = `Target ${fmtSec(s.targetMs / 1000)}`;
  s.phase = 'reveal';
}

export function trNext(s: TRState, pickTarget: (s: TRState) => number) {
  if (s.phase !== 'reveal') return;
  if (s.round >= s.totalRounds) {
    s.phase = 'over';
    return;
  }
  s.round++;
  s.results = {};
  s.revealRows = [];
  s.revealNote = undefined;
  s.duelIdx = 0;
  s.roundDuelWins = { A: 0, B: 0 };
  s.targetMs = pickTarget(s);
  s.phase = 'play';
}
