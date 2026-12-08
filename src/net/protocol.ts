/**
 * Wire protocol. Everything from a peer is untrusted: each message is shape-checked,
 * numbers are clamped and strings are capped before anything else touches it.
 */
import { COLORS, DEFAULTS } from '../config';
import { MODES } from '../modes';
import type { ModeId, Summary, Task, TaskResult, TeamId } from '../modes/types';

export type RoomStatus = 'lobby' | 'playing' | 'finished';

export interface LobbyPlayer {
  id: string;
  name: string;
  color: string;
  ready: boolean;
  peer: string;
  joinedAt: number;
  connected: boolean;
  team?: TeamId;
  /** Watching only: not dealt into games. */
  watch?: boolean;
}

export interface SessionRow {
  wins: number;
  games: number;
  errSum: number;
  errN: number;
}

export interface RoomSettings {
  mode: ModeId;
  cfg: Record<string, string>;
  teams: boolean;
}

/** Live clock state per player, so everyone can watch the others' (blind) clocks. */
export interface LiveClock {
  task: string;
  st: 'run' | 'done';
}

export interface GameView {
  gameNo: number;
  summary: Summary;
  tasks: Task[];
  live?: Record<string, LiveClock>;
}

export interface LobbyState {
  code: string;
  version: number;
  hostId: string;
  status: RoomStatus;
  players: Record<string, LobbyPlayer>;
  settings: RoomSettings;
  session: Record<string, SessionRow>;
  teamSession: Record<TeamId, number>;
  game?: GameView;
}

export type ClientMsg =
  | { t: 'join'; playerId: string; name: string; color: string }
  | { t: 'setName'; name: string }
  | { t: 'setColor'; color: string }
  | { t: 'setReady'; ready: boolean }
  | { t: 'setTeam'; team: TeamId }
  | { t: 'setWatch'; watch: boolean }
  | { t: 'result'; taskId: string; result: TaskResult }
  | { t: 'started'; taskId: string }
  | { t: 'ping' }
  | { t: 'leave' };

export type HostMsg =
  | { t: 'snap'; state: LobbyState }
  | { t: 'reject'; intent: string; reason: RejectReason }
  | { t: 'secret'; taskId: string; fuseMs: number }
  | { t: 'go'; taskIds: string[] }
  | { t: 'ping' }
  /** A snapshot in a mode this version does not have: host and this device run different versions. */
  | { t: 'mismatch'; mode: string };

export type RejectReason = 'name-taken' | 'name-invalid' | 'color-taken' | 'full' | 'started' | 'not-in-room' | 'bad';

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown, max: number): string | null => (typeof x === 'string' ? x.slice(0, max) : null);
const num = (x: unknown, min: number, max: number): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : null;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TASK_RE = /^[A-Za-z0-9_:.-]{1,48}$/;
const COLOR_IDS = new Set(COLORS.map((c) => c.id));

/** Trim, collapse spaces, strip control characters, cap at 12 chars. */
export function cleanName(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DEFAULTS.nameMax);
}

export function parseResult(x: unknown): TaskResult | null {
  if (!isObj(x)) return null;
  const r: TaskResult = {};
  if ('elapsedMs' in x) {
    const v = num(x.elapsedMs, 0, 120_000);
    if (v === null) return null;
    r.elapsedMs = v;
  }
  if ('guessMs' in x) {
    const v = num(x.guessMs, 0, 20_000);
    if (v === null) return null;
    r.guessMs = v;
  }
  if ('segmentsMs' in x) {
    if (!Array.isArray(x.segmentsMs) || x.segmentsMs.length > 10) return null;
    const segs = x.segmentsMs.map((s) => num(s, 0, 60_000));
    if (segs.some((s) => s === null)) return null;
    r.segmentsMs = segs as number[];
  }
  if ('heldMs' in x) {
    const v = num(x.heldMs, 0, 60_000);
    if (v === null) return null;
    r.heldMs = v;
  }
  if ('exploded' in x) r.exploded = x.exploded === true;
  if ('miss' in x) r.miss = x.miss === true;
  if ('choice' in x) {
    const v = num(x.choice, 0, 1);
    if (v === null || !Number.isInteger(v)) return null;
    r.choice = v;
  }
  if ('cell' in x) {
    const v = num(x.cell, 0, 8);
    if (v === null || !Number.isInteger(v)) return null;
    r.cell = v;
  }
  return r;
}

export function parseClientMsg(x: unknown): ClientMsg | null {
  if (!isObj(x) || typeof x.t !== 'string') return null;
  switch (x.t) {
    case 'join': {
      const playerId = str(x.playerId, 64);
      const name = str(x.name, 64);
      const color = str(x.color, 16);
      if (!playerId || !ID_RE.test(playerId) || name === null || color === null) return null;
      return { t: 'join', playerId, name: cleanName(name), color };
    }
    case 'setName': {
      const name = str(x.name, 64);
      return name === null ? null : { t: 'setName', name: cleanName(name) };
    }
    case 'setColor': {
      const color = str(x.color, 16);
      return color === null ? null : { t: 'setColor', color };
    }
    case 'setReady':
      return typeof x.ready === 'boolean' ? { t: 'setReady', ready: x.ready } : null;
    case 'setWatch':
      return typeof x.watch === 'boolean' ? { t: 'setWatch', watch: x.watch } : null;
    case 'setTeam':
      return x.team === 'A' || x.team === 'B' ? { t: 'setTeam', team: x.team } : null;
    case 'result': {
      const taskId = str(x.taskId, 48);
      const result = parseResult(x.result);
      if (!taskId || !TASK_RE.test(taskId) || !result) return null;
      return { t: 'result', taskId, result };
    }
    case 'started': {
      const taskId = str(x.taskId, 48);
      return taskId && TASK_RE.test(taskId) ? { t: 'started', taskId } : null;
    }
    case 'ping':
      return { t: 'ping' };
    case 'leave':
      return { t: 'leave' };
  }
  return null;
}

/** Generic deep sanitiser for display data inside snapshots (summary). */
export function sanitize(x: unknown, depth = 0): unknown {
  if (depth > 7) return null;
  if (typeof x === 'string') return x.slice(0, 160);
  if (typeof x === 'number') return Number.isFinite(x) ? x : x > 0 ? 1e12 : x < 0 ? -1e12 : 0;
  if (typeof x === 'boolean' || x === null) return x;
  if (Array.isArray(x)) return x.slice(0, 64).map((v) => sanitize(v, depth + 1));
  if (isObj(x)) {
    const out: Record<string, unknown> = {};
    let n = 0;
    for (const [k, v] of Object.entries(x)) {
      if (++n > 80) break;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k.slice(0, 64)] = sanitize(v, depth + 1);
    }
    return out;
  }
  return null;
}

function parseTask(x: unknown): Task | null {
  if (!isObj(x)) return null;
  const id = str(x.id, 48);
  const pid = str(x.pid, 64);
  const kind = x.kind;
  if (!id || !pid || !['stop', 'guess', 'build', 'hold', 'pick', 'react', 'vote'].includes(kind as string)) return null;
  const t: Task = {
    id,
    pid,
    kind: kind as Task['kind'],
    label: str(x.label, 80) ?? '',
    seeIt: x.seeIt === true,
    maxMs: num(x.maxMs, 0, 120_000) ?? 20_000,
    timeoutMs: num(x.timeoutMs, 0, 300_000) ?? 60_000,
  };
  const tgt = num(x.targetMs, 0, 60_000);
  if (tgt !== null) t.targetMs = tgt;
  const seg = num(x.segments, 2, 10);
  if (seg !== null) t.segments = Math.round(seg);
  const step = num(x.stepMs, 0, 10_000);
  if (step !== null) t.stepMs = step;
  const banked = num(x.bankedMs, 0, 600_000);
  if (banked !== null) t.bankedMs = banked;
  if (Array.isArray(x.cells)) t.cells = x.cells.filter((c) => Number.isInteger(c) && (c as number) >= 0 && (c as number) <= 8).slice(0, 9) as number[];
  if (typeof x.allowNumpad === 'boolean') t.allowNumpad = x.allowNumpad;
  const delay = num(x.delayMs, 0, 10_000);
  if (delay !== null) t.delayMs = delay;
  if (x.syncGo === true) t.syncGo = true;
  const run = num(x.runMs, 0, 120_000);
  if (run !== null) t.runMs = run;
  if (x.skipRun === true) t.skipRun = true;
  return t;
}

export function parseSnapshot(x: unknown): LobbyState | null {
  if (!isObj(x)) return null;
  const code = str(x.code, 5);
  const version = num(x.version, 0, Number.MAX_SAFE_INTEGER);
  const hostId = str(x.hostId, 64);
  const status = x.status;
  if (!code || version === null || !hostId || !['lobby', 'playing', 'finished'].includes(status as string)) return null;
  if (!isObj(x.players) || !isObj(x.settings)) return null;
  const players: Record<string, LobbyPlayer> = {};
  const entries = Object.entries(x.players).slice(0, DEFAULTS.maxRoom);
  for (const [id, p] of entries) {
    if (!ID_RE.test(id) || !isObj(p)) return null;
    const team = p.team === 'A' || p.team === 'B' ? p.team : undefined;
    players[id] = {
      id,
      name: (str(p.name, DEFAULTS.peerStringMax) ?? '?') || '?',
      color: COLOR_IDS.has(p.color as string) ? (p.color as string) : COLORS[0].id,
      ready: p.ready === true,
      peer: str(p.peer, 64) ?? '',
      joinedAt: num(p.joinedAt, 0, Number.MAX_SAFE_INTEGER) ?? 0,
      connected: p.connected !== false,
      ...(team ? { team } : {}),
      ...(p.watch === true ? { watch: true } : {}),
    };
  }
  if (!players[hostId]) return null;
  const s = x.settings;
  const mode = MODES.find((m) => m.id === s.mode)?.id;
  if (!mode) return null;
  const cfg: Record<string, string> = {};
  if (isObj(s.cfg)) for (const [k, v] of Object.entries(s.cfg).slice(0, 12)) if (typeof v === 'string') cfg[k.slice(0, 24)] = v.slice(0, 64);
  const session: Record<string, SessionRow> = {};
  if (isObj(x.session)) {
    for (const [id, r] of Object.entries(x.session).slice(0, 32)) {
      if (!ID_RE.test(id) || !isObj(r)) continue;
      session[id] = {
        wins: num(r.wins, 0, 1e6) ?? 0,
        games: num(r.games, 0, 1e6) ?? 0,
        errSum: num(r.errSum, 0, 1e9) ?? 0,
        errN: num(r.errN, 0, 1e9) ?? 0,
      };
    }
  }
  const ts = isObj(x.teamSession) ? x.teamSession : {};
  const out: LobbyState = {
    code,
    version,
    hostId,
    status: status as RoomStatus,
    players,
    settings: { mode, cfg, teams: s.teams === true },
    session,
    teamSession: { A: num(ts.A, 0, 1e6) ?? 0, B: num(ts.B, 0, 1e6) ?? 0 },
  };
  if (isObj(x.game)) {
    const g = x.game;
    const tasks = Array.isArray(g.tasks) ? g.tasks.slice(0, 16).map(parseTask) : [];
    if (tasks.some((t) => !t)) return null;
    const summary = sanitize(g.summary) as Summary | null;
    if (!isObj(summary) || !Array.isArray((summary as Summary).standings)) return null;
    out.game = { gameNo: num(g.gameNo, 0, 1e6) ?? 0, summary, tasks: tasks as Task[] };
    if (isObj(g.live)) {
      const live: Record<string, LiveClock> = {};
      for (const [id, v] of Object.entries(g.live).slice(0, DEFAULTS.maxRoom)) {
        if (!ID_RE.test(id) || !isObj(v)) continue;
        const task = str(v.task, 48);
        if (task && TASK_RE.test(task) && (v.st === 'run' || v.st === 'done')) live[id] = { task, st: v.st };
      }
      out.game.live = live;
    }
  }
  return out;
}

export function parseHostMsg(x: unknown): HostMsg | null {
  if (!isObj(x) || typeof x.t !== 'string') return null;
  switch (x.t) {
    case 'snap': {
      const state = parseSnapshot(x.state);
      if (state) return { t: 'snap', state };
      const mode = isObj(x.state) && isObj(x.state.settings) ? str(x.state.settings.mode, 24) : null;
      return mode && !MODES.some((m) => m.id === mode) ? { t: 'mismatch', mode } : null;
    }
    case 'reject': {
      const reason = str(x.reason, 24) as RejectReason | null;
      const intent = str(x.intent, 16);
      if (!reason || !intent) return null;
      return { t: 'reject', intent, reason };
    }
    case 'secret': {
      const taskId = str(x.taskId, 48);
      const fuseMs = num(x.fuseMs, 0, 60_000);
      if (!taskId || fuseMs === null) return null;
      return { t: 'secret', taskId, fuseMs };
    }
    case 'go': {
      if (!Array.isArray(x.taskIds)) return null;
      const taskIds = x.taskIds.slice(0, 16).filter((id): id is string => typeof id === 'string' && TASK_RE.test(id));
      return { t: 'go', taskIds };
    }
    case 'ping':
      return { t: 'ping' };
  }
  return null;
}

export const REJECT_TEXT: Record<RejectReason, string> = {
  'name-taken': 'That name is already taken',
  'name-invalid': 'Enter a name (1 to 12 characters)',
  'color-taken': 'That color was just taken',
  full: 'Room is full (12 people)',
  started: 'Game in progress, you can watch until the next one',
  'not-in-room': 'You are not in this room',
  bad: 'Request rejected',
};
