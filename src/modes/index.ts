import { build } from './build';
import { closest } from './closest';
import { guess } from './guess';
import { knockout } from './knockout';
import { ladder } from './ladder';
import { match } from './match';
import { reaction } from './reaction';
import { hotseat } from './hotseat';
import { party, wireParty } from './party';
import { speedup } from './speedup';
import { survival } from './survival';
import { tictactoe } from './tictactoe';
import { timebomb } from './timebomb';
import type { Mode, ModeId, PlayContext, Task, TaskResult } from './types';

export const MODES: Mode[] = [tictactoe, closest, survival, knockout, guess, match, build, timebomb, ladder, reaction, speedup, hotseat, party];

export const getMode = (id: string): Mode | undefined => MODES.find((m) => m.id === id);

/** Does this mode fit this many players in this context? Gives a human reason when not. */
export function fits(mode: Mode, ctx: PlayContext, count: number, teams = false): { ok: boolean; reason?: string } {
  if (ctx === 'solo') return mode.solo ? { ok: true } : { ok: false, reason: 'needs friends' };
  if (teams && !mode.teams) return { ok: false, reason: 'no team play' };
  const [min, max] = ctx === 'local' ? mode.local : mode.online;
  const realMin = teams && ctx === 'online' && mode.onlineTeamsMin ? mode.onlineTeamsMin : teams ? 2 : min;
  const minNeeded = ctx === 'online' ? Math.max(2, realMin) : realMin;
  if (count < minNeeded) return { ok: false, reason: `needs at least ${minNeeded} players` };
  if (count > max && !(ctx === 'online' && mode.activeMax)) return { ok: false, reason: `max ${max} players` };
  if (ctx === 'local' && teams && count > mode.local[1]) return { ok: false, reason: `max ${mode.local[1]} players` };
  return { ok: true };
}

/** Run a mode step safely: submit a result for a pending task. Returns false if the task is not pending. */
export function submitTask(mode: Mode, state: any, taskId: string, result: TaskResult): boolean {
  const t = mode.tasks(state).find((x: Task) => x.id === taskId);
  if (!t) return false;
  mode.submit(state, taskId, result);
  return true;
}

/** Auto-miss every pending task that belongs to a dropped player. */
export function autoMissDropped(mode: Mode, state: any): void {
  for (let guard = 0; guard < 50; guard++) {
    const t = mode.tasks(state).find((x: Task) => state.dropped[x.pid]);
    if (!t) return;
    mode.submit(state, t.id, { miss: true });
  }
}

export function dropPlayer(mode: Mode, state: any, pid: string): void {
  state.dropped[pid] = true;
  mode.drop?.(state, pid);
  autoMissDropped(mode, state);
}

export type { ModeId };

wireParty((id) => getMode(id), (m, ctx, n) => fits(m, ctx, n));
