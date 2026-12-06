import { fmtSec } from '../core/score';
import { baseState, START_GRACE_MS, player, randTargetMs, rankBy, standing } from './common';
import type { BaseState, Mode, RevealRow, Summary } from './types';

interface S extends BaseState {
  alive: string[];
  turnIdx: number;
  turnNo: number;
  remainingMs: number;
  banked: Record<string, number>;
  outOrder: string[];
  revealRows: RevealRow[];
  revealNote?: string;
  lastPass?: { pid: string; heldMs: number };
}

/** Every turn burns at least this much fuse, so tap-and-release is never free. */
export const MIN_HOLD_MS = 500;

const newFuse = (s: S) => randTargetMs(s, 8, 20);
const activePid = (s: S) => s.alive[s.turnIdx % s.alive.length];

function explode(s: S, pid: string) {
  const idx = s.alive.indexOf(pid);
  if (idx < 0) return;
  s.alive.splice(idx, 1);
  s.outOrder.push(pid);
  if (s.alive.length) s.turnIdx = idx % s.alive.length;
}

export const timebomb: Mode<S, Record<string, never>> = {
  id: 'timebomb',
  title: 'Time Bomb',
  blurb: 'Hold to bank seconds on a hidden fuse. Do not be holding when it blows.',
  icon: '💣',
  solo: false,
  local: [2, 6],
  online: [2, 8],
  teams: false,
  fields: [],
  defaultConfig: () => ({}),
  init(ctx) {
    const s = baseState('timebomb', ctx) as S;
    s.alive = s.players.map((p) => p.id);
    s.turnIdx = 0;
    s.turnNo = 0;
    s.banked = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.outOrder = [];
    s.revealRows = [];
    s.remainingMs = newFuse(s);
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play' || s.alive.length < 2) return [];
    const pid = activePid(s);
    return [{
      id: `${s.round}:${s.turnNo}`,
      pid,
      kind: 'hold',
      label: 'Hold to bank seconds (min 0.5 s), release to pass',
      seeIt: false,
      maxMs: s.remainingMs,
      fuseMs: s.remainingMs,
      bankedMs: s.banked[pid],
      timeoutMs: s.remainingMs + 30000 + START_GRACE_MS,
    }];
  },
  drop(s, pid) {
    if (!s.alive.includes(pid)) return;
    explode(s, pid);
    if (s.alive.length < 2) s.phase = 'over';
  },
  submit(s, taskId, r) {
    const task = timebomb.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const held = Math.max(MIN_HOLD_MS, Math.min(s.remainingMs, Number(r.heldMs) || 0));
    const boom = !!r.exploded || !!r.miss || held >= s.remainingMs;
    if (boom) {
      explode(s, task.pid);
      s.revealRows = s.players
        .filter((p) => s.alive.includes(p.id) || p.id === task.pid)
        .map((p) => ({
          pid: p.id, name: p.name, color: p.color,
          main: p.id === task.pid ? 'BOOM' : `${fmtSec(s.banked[p.id] / 1000)} s`,
          sub: p.id === task.pid ? 'exploded' : 'banked',
          tag: p.id === task.pid ? 'Out' : undefined,
          tier: p.id === task.pid ? 'miss' : undefined,
        }));
      s.revealNote = `${player(s, task.pid).name} exploded`;
      s.lastPass = undefined;
      s.phase = 'reveal';
      return;
    }
    s.remainingMs -= held;
    s.banked[task.pid] += held;
    s.lastPass = { pid: task.pid, heldMs: held };
    s.turnNo++;
    s.turnIdx = (s.turnIdx + 1) % s.alive.length;
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.alive.length < 2) {
      s.phase = 'over';
      return;
    }
    s.round++;
    s.turnNo = 0;
    s.remainingMs = newFuse(s);
    s.revealRows = [];
    s.phase = 'play';
  },
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => (s.alive.includes(p.id) ? -1000 : -s.outOrder.indexOf(p.id)));
    return {
      modeId: 'timebomb',
      title: 'Time Bomb',
      roundLabel: `Fuse ${s.round}`,
      info: s.lastPass ? `${player(s, s.lastPass.pid).name} banked ${fmtSec(s.lastPass.heldMs / 1000)} s and passed` : `${s.alive.length} players left`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Fuse ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => ({
        ...standing(s, r.id, `${fmtSec(s.banked[r.id] / 1000)} s`, { out: !s.alive.includes(r.id), sub: s.alive.includes(r.id) ? 'banked' : 'out' }),
        rank: r.rank,
      })),
      winners: s.phase === 'over' ? s.alive.slice() : [],
      bomb: { active: s.phase === 'play' ? activePid(s) : undefined, banked: { ...s.banked }, alive: s.alive.slice() },
      errStats: s.errStats,
    };
  },
};
