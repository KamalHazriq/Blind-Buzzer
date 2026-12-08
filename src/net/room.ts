/**
 * Online room. One class, two roles.
 * - Host owns a versioned LobbyState snapshot and the game engine. Every change is broadcast whole with version + 1.
 * - Clients are dumb renderers: they accept a snapshot only from the known host peer and only when its version is newer.
 *   They send small intents (join, setName, setColor, setReady, result) that the host validates.
 * Each device times itself; only results travel.
 */
import { COLORS, DEFAULTS } from '../config';
import { randomSeed } from '../core/rng';
import { autoMissDropped, dropPlayer, fits, getMode, submitTask } from '../modes';
import type { Mode, PlayerRef, Task, TaskResult, TeamId } from '../modes/types';
import {
  cleanName, parseClientMsg, parseHostMsg, REJECT_TEXT,
  type ClientMsg, type LobbyPlayer, type LobbyState, type RejectReason, type RoomSettings,
} from './protocol';
import type { LiveClock } from './protocol';
import type { Transport } from './transport';

export type ConnState = 'connecting' | 'connected' | 'degraded' | 'error';
export type JoinStatus = 'resolving' | 'notfound' | 'form' | 'joining' | 'joined';
export type RoomEvent =
  | 'playerJoin' | 'playerLeave' | 'hostHandover' | 'crownChange' | 'otherResult'
  | 'gameStart' | 'gameEnd' | 'toast' | 'error';

export interface RoomOptions {
  transport: Transport;
  playerId: string;
  name: string;
  color: string;
  role: 'host' | 'client';
  now?: () => number;
  /** Background timers (heartbeat, timeouts, auto advance). Tests turn these off and drive by hand. */
  timers?: boolean;
  revealMs?: number;
  resolveTimeoutMs?: number;
  /** For tests: restore a host from a known state. */
  initialState?: LobbyState;
}

export const PING_MS = 3000;
export const DEGRADED_MS = 9000;
export const ERROR_MS = 20000;
export const RESOLVE_MS = 15000;

type Listener = () => void;

export function crownHolders(state: LobbyState): string[] {
  const rows = Object.entries(state.session);
  const best = Math.max(0, ...rows.map(([, r]) => r.wins));
  if (best <= 0) return [];
  return rows.filter(([, r]) => r.wins === best).map(([id]) => id);
}

export function sortedPlayers(state: LobbyState): LobbyPlayer[] {
  return Object.values(state.players).sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
}

/** Can this name/color be used by `self` in this room? Used by the join form and by the host. */
/** Connected players who are not set to watch. */
export const playingPlayers = (s: LobbyState) => sortedPlayers(s).filter((p) => p.connected && !p.watch);

export function validateProfile(
  state: LobbyState,
  selfId: string,
  name: string,
  color: string,
): { name?: RejectReason; color?: RejectReason; room?: RejectReason } {
  const out: { name?: RejectReason; color?: RejectReason; room?: RejectReason } = {};
  const n = cleanName(name);
  const others = Object.values(state.players).filter((p) => p.id !== selfId);
  if (!n) out.name = 'name-invalid';
  else if (others.some((p) => p.name.toLowerCase() === n.toLowerCase())) out.name = 'name-taken';
  // colours are unique while any are free; a full rainbow (9+ people) may share
  const allTaken = COLORS.every((c) => others.some((p) => p.color === c.id));
  if (!COLORS.some((c) => c.id === color) || (!allTaken && others.some((p) => p.color === color))) out.color = 'color-taken';
  if (!state.players[selfId]) {
    // joining mid game is fine: you watch until the next game
    if (Object.keys(state.players).length >= DEFAULTS.maxRoom) out.room = 'full';
  }
  return out;
}

/** Keep old player objects when nothing changed so unchanged cards do not re-render. */
export function mergePlayers(old: Record<string, LobbyPlayer> | undefined, next: Record<string, LobbyPlayer>) {
  if (!old) return next;
  const out: Record<string, LobbyPlayer> = {};
  for (const [id, p] of Object.entries(next)) {
    const o = old[id];
    const same =
      o && o.name === p.name && o.color === p.color && o.ready === p.ready && o.peer === p.peer &&
      o.joinedAt === p.joinedAt && o.connected === p.connected && o.team === p.team && o.watch === p.watch;
    out[id] = same ? o : p;
  }
  return out;
}

export class Room {
  state: LobbyState | null = null;
  conn: ConnState = 'connecting';
  joinStatus: JoinStatus = 'resolving';
  joinError: string | null = null;
  /** The host runs a different version of the game (it sent a mode this version does not know). */
  versionMismatch = false;
  isHost: boolean;
  hostLeft = false;
  readonly playerId: string;
  /** Optimistic profile: shown at once, confirmed or reverted by the host. */
  pending: { name?: string; color?: string } = {};
  secrets: Record<string, number> = {};
  submitted = new Set<string>();
  lastEvent: { type: RoomEvent; text?: string; at: number } | null = null;

  private transport!: Transport;
  private token = 0;
  private listeners = new Set<Listener>();
  private eventListeners = new Set<(type: RoomEvent, text?: string) => void>();
  private now: () => number;
  private timers: boolean;
  private revealMs: number;
  private intervals: ReturnType<typeof setInterval>[] = [];
  private lastSeen = new Map<string, number>();
  private expectedHostPeer: string | null = null;
  private hostLastSeen = 0;
  private createdAt: number;
  // host-only
  private mode: Mode | null = null;
  private gs: any = null;
  private issued = new Map<string, number>();
  private revealKey: string | null = null;
  private revealTimer: ReturnType<typeof setTimeout> | null = null;
  private live: Record<string, LiveClock> = {};
  private wantWatch = false;
  /** Reaction race: task ids the host has said GO for, and attempts waiting for it. */
  private goSeen = new Set<string>();
  private goWaiters = new Map<string, () => void>();
  private goTimer: ReturnType<typeof setTimeout> | null = null;
  private goFallback: ReturnType<typeof setTimeout> | null = null;
  private goKey: string | null = null;
  private profile: { name: string; color: string };
  private resolveTimeoutMs: number;

  constructor(opts: RoomOptions) {
    this.playerId = opts.playerId;
    this.isHost = opts.role === 'host';
    this.now = opts.now ?? (() => Date.now());
    this.timers = opts.timers !== false;
    this.revealMs = opts.revealMs ?? 5000;
    this.resolveTimeoutMs = opts.resolveTimeoutMs ?? RESOLVE_MS;
    this.profile = { name: cleanName(opts.name) || 'Player', color: opts.color };
    this.createdAt = this.now();
    if (this.isHost) {
      this.state = opts.initialState ?? this.freshState(opts.transport.code);
      this.conn = 'connected';
      this.joinStatus = 'joined';
    }
    this.attach(opts.transport);
    if (this.timers) {
      this.intervals.push(setInterval(() => this.heartbeat(), PING_MS));
      this.intervals.push(setInterval(() => this.checkTimeouts(), 500));
    }
  }

  // ---------------------------------------------------------------- wiring

  /** (Re)attach a transport. Old callbacks become no-ops via the token. Used by "Retry connection". */
  attach(transport: Transport) {
    const token = ++this.token;
    this.transport = transport;
    const live = () => token === this.token;
    transport.onMessage((m, from) => live() && this.onMessage(m, from));
    transport.onPeerJoin((p) => live() && this.onPeerJoin(p));
    transport.onPeerLeave((p) => live() && this.onPeerLeave(p));
    this.createdAt = this.now();
    this.hostLastSeen = this.now();
    if (!this.isHost) {
      this.conn = 'connecting';
      if (this.joinStatus === 'notfound') this.joinStatus = 'resolving';
      this.expectedHostPeer = null;
      if (this.timers) {
        setTimeout(() => {
          if (live() && !this.state) {
            this.joinStatus = 'notfound';
            this.conn = 'error';
            this.emit();
          }
        }, this.resolveTimeoutMs);
      }
    } else {
      this.broadcast();
    }
    this.emit();
  }

  get code() {
    return this.transport.code;
  }

  subscribe(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  onEvent(cb: (type: RoomEvent, text?: string) => void): () => void {
    this.eventListeners.add(cb);
    return () => this.eventListeners.delete(cb);
  }
  private emit() {
    this.listeners.forEach((cb) => cb());
  }
  private event(type: RoomEvent, text?: string) {
    this.lastEvent = { type, text, at: this.now() };
    this.eventListeners.forEach((cb) => cb(type, text));
  }

  destroy() {
    this.token++;
    this.intervals.forEach(clearInterval);
    this.intervals = [];
    if (this.revealTimer) clearTimeout(this.revealTimer);
    this.transport.leave();
    this.listeners.clear();
    this.eventListeners.clear();
  }

  leave() {
    try {
      this.transport.send({ t: 'leave' });
    } catch {
      /* ignore */
    }
    this.destroy();
  }

  // ---------------------------------------------------------------- views

  me(): LobbyPlayer | undefined {
    const p = this.state?.players[this.playerId];
    if (!p) return undefined;
    if (!this.pending.name && !this.pending.color) return p;
    return { ...p, ...this.pending };
  }

  /** My current task (with private bomb fuse merged in), or null. */
  myTask(): Task | null {
    const g = this.state?.game;
    if (!g || this.state?.status !== 'playing') return null;
    if (this.isHost && this.gs && this.mode) {
      const t = this.mode.tasks(this.gs).find((x: Task) => x.pid === this.playerId);
      return t && !this.submitted.has(t.id) ? t : null;
    }
    const t = g.tasks.find((x) => x.pid === this.playerId);
    if (!t || this.submitted.has(t.id)) return null;
    if (t.kind === 'hold') {
      const f = this.secrets[t.id];
      if (f === undefined) return { ...t, fuseMs: undefined };
      return { ...t, fuseMs: f };
    }
    return t;
  }

  canStart(): { ok: boolean; reason?: string } {
    const s = this.state;
    if (!s || !this.isHost) return { ok: false, reason: 'Only the host can start' };
    if (s.status !== 'lobby') return { ok: false, reason: 'Game in progress' };
    const ps = playingPlayers(s);
    if (ps.length < 2) return { ok: false, reason: 'Needs at least 2 players (watchers do not count)' };
    if (ps.length > DEFAULTS.maxPlayersOnline) return { ok: false, reason: `Max ${DEFAULTS.maxPlayersOnline} players, set the rest to watch` };
    const mode = getMode(s.settings.mode)!;
    const f = fits(mode, 'online', ps.length, s.settings.teams);
    if (!f.ok) return { ok: false, reason: `${mode.title} ${f.reason}` };
    if (s.settings.teams) {
      const a = ps.filter((p) => p.team === 'A').length;
      const b = ps.filter((p) => p.team === 'B').length;
      if (!a || !b) return { ok: false, reason: 'Both teams need a player' };
    }
    const notReady = ps.filter((p) => p.id !== s.hostId && !p.ready);
    if (notReady.length) return { ok: false, reason: `Waiting for ${notReady.map((p) => p.name).join(', ')}` };
    return { ok: true };
  }

  // ---------------------------------------------------------------- client intents

  /** Join the room. With watch, you sit out and spectate (handy for a TV or big screen). */
  requestJoin(name: string, color: string, watch = false) {
    this.wantWatch = watch;
    this.profile = { name: cleanName(name), color };
    this.joinStatus = 'joining';
    this.joinError = null;
    this.send({ t: 'join', playerId: this.playerId, name: this.profile.name, color });
    this.emit();
  }

  setName(name: string) {
    const n = cleanName(name);
    if (!n) return;
    if (this.isHost) return this.hostApply({ t: 'setName', name: n }, this.playerId, null);
    this.pending.name = n;
    this.send({ t: 'setName', name: n });
    this.emit();
  }

  setColor(color: string) {
    if (this.isHost) return this.hostApply({ t: 'setColor', color }, this.playerId, null);
    this.pending.color = color;
    this.send({ t: 'setColor', color });
    this.emit();
  }

  setReady(ready: boolean) {
    if (this.isHost) return this.hostApply({ t: 'setReady', ready }, this.playerId, null);
    this.send({ t: 'setReady', ready });
  }

  /** Reaction race: run cb when the host says GO for this task. Returns an unsubscribe. */
  onGo(taskId: string, cb: () => void): () => void {
    if (this.goSeen.has(taskId)) {
      cb();
      return () => {};
    }
    this.goWaiters.set(taskId, cb);
    return () => this.goWaiters.delete(taskId);
  }

  private deliverGo(taskIds: string[]) {
    for (const id of taskIds) {
      this.goSeen.add(id);
      const cb = this.goWaiters.get(id);
      this.goWaiters.delete(id);
      cb?.();
    }
  }

  /**
   * Host: once every player in the round has pressed SET, wait the round's random delay and say GO to all.
   * If someone never gets set, GO comes anyway 15 s after the first player was set.
   */
  private maybeGo() {
    if (!this.isHost || !this.mode || !this.gs || this.gs.phase !== 'play') return;
    const tasks = (this.mode.tasks(this.gs) as Task[]).filter((t) => t.syncGo);
    if (!tasks.length) return;
    const key = `${this.state?.game?.gameNo}:${this.gs.round}`;
    if (this.goKey === key && this.goTimer) return;
    const fire = (delay: number) => {
      this.goKey = key;
      if (this.goFallback) clearTimeout(this.goFallback);
      this.goFallback = null;
      this.goTimer = setTimeout(() => {
        const ids = (this.mode!.tasks(this.gs) as Task[]).filter((t) => t.syncGo).map((t) => t.id);
        this.transport.send({ t: 'go', taskIds: ids });
        this.deliverGo(ids);
      }, delay);
    };
    const allSet = tasks.every((t) => this.live[t.pid]?.task === t.id);
    if (allSet) return fire(tasks[0].delayMs ?? 2500);
    if (!this.goFallback && tasks.some((t) => this.live[t.pid]?.task === t.id)) {
      this.goFallback = setTimeout(() => fire(tasks[0].delayMs ?? 2500), 15000);
    }
  }

  private resetGo() {
    if (this.goTimer) clearTimeout(this.goTimer);
    if (this.goFallback) clearTimeout(this.goFallback);
    this.goTimer = this.goFallback = null;
    this.goKey = null;
    this.goSeen.clear();
  }

  /** Tell the room my timer is running (shown on everyone's live clocks). */
  reportStart(taskId: string) {
    if (this.isHost) this.hostApply({ t: 'started', taskId }, this.playerId, null);
    else this.send({ t: 'started', taskId });
  }

  submitResult(taskId: string, result: TaskResult) {
    this.submitted.add(taskId);
    if (this.isHost) this.hostApply({ t: 'result', taskId, result }, this.playerId, null);
    else this.send({ t: 'result', taskId, result });
    this.emit();
  }

  private send(msg: ClientMsg) {
    if (this.expectedHostPeer) this.transport.send(msg, this.expectedHostPeer);
    else this.transport.send(msg);
  }

  // ---------------------------------------------------------------- host API

  updateSettings(patch: Partial<RoomSettings> & { cfg?: Record<string, string> }) {
    const s = this.state;
    if (!this.isHost || !s || s.status !== 'lobby') return;
    if (patch.mode && patch.mode !== s.settings.mode) {
      const m = getMode(patch.mode);
      if (!m) return;
      s.settings = { ...s.settings, mode: m.id, cfg: { ...m.defaultConfig() } };
      if (!m.teams) s.settings.teams = false;
    }
    if (patch.cfg) s.settings.cfg = { ...s.settings.cfg, ...patch.cfg };
    if (typeof patch.teams === 'boolean') {
      s.settings.teams = patch.teams && !!getMode(s.settings.mode)?.teams;
      if (s.settings.teams) this.assignMissingTeams();
    }
    this.commit();
  }

  /** Any player: sit out and watch (spectate) the next games, or play again. */
  setWatch(watch: boolean) {
    if (this.isHost) return this.hostApply({ t: 'setWatch', watch }, this.playerId, null);
    this.send({ t: 'setWatch', watch });
  }

  /** Any player: join a team (lobby, teams on). Uneven splits like 1v4 are fine. */
  chooseTeam(team: TeamId) {
    if (this.isHost) return this.hostApply({ t: 'setTeam', team }, this.playerId, null);
    this.send({ t: 'setTeam', team });
  }

  setTeam(pid: string, team: TeamId) {
    const s = this.state;
    if (!this.isHost || !s || s.status !== 'lobby' || !s.players[pid]) return;
    s.players[pid] = { ...s.players[pid], team };
    this.commit();
  }

  teamPreset(kind: 'even' | 'random') {
    const s = this.state;
    if (!this.isHost || !s || s.status !== 'lobby') return;
    let ps = sortedPlayers(s);
    if (kind === 'random') ps = ps.map((p) => ({ p, r: Math.random() })).sort((a, b) => a.r - b.r).map((x) => x.p);
    ps.forEach((p, i) => (s.players[p.id] = { ...p, team: i % 2 === 0 ? 'A' : 'B' }));
    this.commit();
  }

  private assignMissingTeams() {
    const s = this.state!;
    for (const p of sortedPlayers(s)) {
      if (p.team) continue;
      const a = Object.values(s.players).filter((x) => x.team === 'A').length;
      const b = Object.values(s.players).filter((x) => x.team === 'B').length;
      s.players[p.id] = { ...p, team: a <= b ? 'A' : 'B' };
    }
  }

  start(): boolean {
    const s = this.state;
    if (!s || !this.canStart().ok) return false;
    const mode = getMode(s.settings.mode)!;
    const ps = playingPlayers(s);
    const refs: PlayerRef[] = ps.map((p) => ({ id: p.id, name: p.name, color: p.color, ...(s.settings.teams && p.team ? { team: p.team } : {}) }));
    this.mode = mode;
    this.gs = mode.init({ players: refs, cfg: { ...mode.defaultConfig(), ...s.settings.cfg }, seed: randomSeed(), teams: s.settings.teams, online: true });
    this.issued.clear();
    this.submitted.clear();
    this.revealKey = null;
    this.live = {};
    this.resetGo();
    s.status = 'playing';
    s.game = { gameNo: (s.game?.gameNo ?? 0) + 1, summary: mode.summary(this.gs), tasks: [] };
    this.event('gameStart');
    this.afterGameChange();
    return true;
  }

  /** Host: skip the reveal pause. */
  next() {
    if (!this.isHost || !this.gs || !this.mode || this.gs.phase !== 'reveal') return;
    this.mode.next(this.gs);
    this.live = {};
    this.resetGo();
    this.afterGameChange();
  }

  /** Host: one tap from the results to a new game with the same mode, settings and teams. Skips the ready check. */
  rematch(): { ok: boolean; reason?: string } {
    const s = this.state;
    if (!this.isHost || !s || s.status !== 'finished') return { ok: false, reason: 'Only the host can start a rematch' };
    s.status = 'lobby';
    s.game = undefined;
    this.gs = null;
    this.mode = null;
    for (const p of Object.values(s.players)) s.players[p.id] = { ...p, ready: true };
    const why = this.canStart();
    if (why.ok && this.start()) return { ok: true };
    // could not start (someone left, a team is empty): fall back to the lobby
    for (const p of Object.values(s.players)) s.players[p.id] = { ...p, ready: p.id === s.hostId };
    this.commit();
    return { ok: false, reason: why.reason };
  }

  playAgain() {
    const s = this.state;
    if (!this.isHost || !s || s.status !== 'finished') return;
    s.status = 'lobby';
    s.game = undefined;
    this.gs = null;
    this.mode = null;
    for (const p of Object.values(s.players)) s.players[p.id] = { ...p, ready: p.id === s.hostId };
    this.commit();
  }

  /** Test hook: run the host's periodic checks now. */
  tick() {
    this.heartbeat();
    this.checkTimeouts();
  }

  // ---------------------------------------------------------------- host internals

  private freshState(code: string): LobbyState {
    const now = this.now();
    const mode = getMode('closest')!;
    return {
      code,
      version: 1,
      hostId: this.playerId,
      status: 'lobby',
      players: {
        [this.playerId]: { id: this.playerId, name: this.profile.name, color: this.profile.color, ready: true, peer: 'host', joinedAt: now, connected: true },
      },
      settings: { mode: mode.id, cfg: { ...mode.defaultConfig() }, teams: false },
      session: {},
      teamSession: { A: 0, B: 0 },
    };
  }

  private commit() {
    if (!this.state) return;
    this.state.version++;
    this.broadcast();
    this.emit();
  }

  private broadcast(to?: string) {
    if (!this.state) return;
    this.transport.send({ t: 'snap', state: this.state }, to);
  }

  private reject(peer: string, intent: string, reason: RejectReason) {
    this.transport.send({ t: 'reject', intent, reason }, peer);
  }

  private playerByPeer(peer: string): LobbyPlayer | undefined {
    return this.state ? Object.values(this.state.players).find((p) => p.peer === peer && p.id !== this.state!.hostId) : undefined;
  }

  private firstFreeColor(prefer: string): string {
    const used = new Set(Object.values(this.state!.players).map((p) => p.color));
    if (COLORS.some((c) => c.id === prefer) && !used.has(prefer)) return prefer;
    return (COLORS.find((c) => !used.has(c.id)) ?? COLORS[0]).id;
  }

  /** Apply an intent on the host. `from` is the acting playerId; `peer` is null for the host itself. */
  private hostApply(msg: ClientMsg, fromId: string | null, peer: string | null) {
    const s = this.state;
    if (!s) return;
    if (msg.t === 'join') {
      if (peer === null) return;
      const existing = s.players[msg.playerId];
      if (existing) {
        if (msg.playerId === s.hostId) return this.reject(peer, 'join', 'bad');
        // refresh or reconnect: restore seat, name and color
        s.players[msg.playerId] = { ...existing, peer, connected: true };
        this.lastSeen.set(peer, this.now());
        this.event('playerJoin', existing.name);
        return this.commit();
      }
      const v = validateProfile(s, msg.playerId, msg.name, msg.color);
      if (v.room) return this.reject(peer, 'join', v.room);
      if (v.name) return this.reject(peer, 'join', v.name);
      const color = this.firstFreeColor(msg.color);
      const p: LobbyPlayer = { id: msg.playerId, name: msg.name, color, ready: false, peer, joinedAt: this.now(), connected: true };
      if (s.settings.teams) {
        const a = Object.values(s.players).filter((x) => x.team === 'A').length;
        const b = Object.values(s.players).filter((x) => x.team === 'B').length;
        p.team = a <= b ? 'A' : 'B';
      }
      s.players[p.id] = p;
      this.lastSeen.set(peer, this.now());
      this.event('playerJoin', p.name);
      return this.commit();
    }
    if (!fromId || !s.players[fromId]) {
      if (peer) this.reject(peer, msg.t, 'not-in-room');
      return;
    }
    const me = s.players[fromId];
    switch (msg.t) {
      case 'setName': {
        if (s.status !== 'lobby') return peer ? this.reject(peer, 'setName', 'started') : undefined;
        const v = validateProfile(s, fromId, msg.name, me.color);
        if (v.name) return peer ? this.reject(peer, 'setName', v.name) : this.event('error', REJECT_TEXT[v.name]);
        s.players[fromId] = { ...me, name: msg.name };
        return this.commit();
      }
      case 'setColor': {
        if (s.status !== 'lobby') return peer ? this.reject(peer, 'setColor', 'started') : undefined;
        const v = validateProfile(s, fromId, me.name, msg.color);
        if (v.color) return peer ? this.reject(peer, 'setColor', 'color-taken') : this.event('error', REJECT_TEXT['color-taken']);
        s.players[fromId] = { ...me, color: msg.color };
        return this.commit();
      }
      case 'setWatch': {
        if (!!me.watch === msg.watch) return;
        s.players[fromId] = { ...me, watch: msg.watch || undefined };
        return this.commit();
      }
      case 'setTeam': {
        if (s.status !== 'lobby' || !s.settings.teams || me.team === msg.team) return;
        s.players[fromId] = { ...me, team: msg.team };
        return this.commit();
      }
      case 'setReady': {
        if (s.status !== 'lobby' || me.ready === msg.ready) return;
        s.players[fromId] = { ...me, ready: msg.ready };
        return this.commit();
      }
      case 'started': {
        if (s.status !== 'playing' || !this.mode || !this.gs) return;
        const task = this.mode.tasks(this.gs).find((t: Task) => t.id === msg.taskId);
        if (!task || task.pid !== fromId) return;
        if (this.live[fromId]?.task === msg.taskId) return;
        this.live[fromId] = { task: msg.taskId, st: 'run' };
        this.afterGameChange();
        return this.maybeGo();
      }
      case 'result': {
        if (s.status !== 'playing' || !this.mode || !this.gs) return;
        const task = this.mode.tasks(this.gs).find((t: Task) => t.id === msg.taskId);
        if (!task || task.pid !== fromId) return; // not yours, or stale
        if (!submitTask(this.mode, this.gs, msg.taskId, msg.result)) return;
        this.live[fromId] = { task: msg.taskId, st: 'done' };
        if (fromId !== this.playerId) this.event('otherResult', me.name);
        return this.afterGameChange();
      }
      case 'leave': {
        if (peer) this.removeOrDrop(fromId, true);
        return;
      }
    }
  }

  private removeOrDrop(pid: string, explicit: boolean) {
    const s = this.state!;
    const p = s.players[pid];
    if (!p || pid === s.hostId) return;
    if (s.status === 'lobby') {
      if (explicit) {
        delete s.players[pid];
        this.event('playerLeave', p.name);
      } else {
        s.players[pid] = { ...p, connected: false };
      }
      return this.commit();
    }
    s.players[pid] = { ...p, connected: false };
    if (s.status === 'playing' && this.mode && this.gs && this.gs.players.some((x: PlayerRef) => x.id === pid) && !this.gs.dropped[pid]) {
      dropPlayer(this.mode, this.gs, pid);
      this.event('playerLeave', p.name);
      return this.afterGameChange();
    }
    this.commit();
  }

  private afterGameChange() {
    const s = this.state;
    if (!s || !this.mode || !this.gs) return;
    autoMissDropped(this.mode, this.gs);
    const tasks: Task[] = this.mode.tasks(this.gs);
    const now = this.now();
    const ids = new Set(tasks.map((t) => t.id));
    for (const t of tasks) if (!this.issued.has(t.id)) this.issued.set(t.id, now);
    for (const id of [...this.issued.keys()]) if (!ids.has(id)) this.issued.delete(id);

    const summary = this.mode.summary(this.gs);
    s.game = {
      gameNo: s.game?.gameNo ?? 1,
      summary,
      tasks: tasks.map(({ fuseMs: _f, ...pub }) => pub),
      live: { ...this.live },
    };
    if (this.gs.phase === 'reveal') {
      const key = `${s.game.gameNo}:${this.gs.round}:${summary.roundLabel}`;
      if (this.revealKey !== key) {
        this.revealKey = key;
        if (this.revealTimer) clearTimeout(this.revealTimer);
        if (this.timers) {
          const rows = summary.reveal?.rows.length ?? 1;
          this.revealTimer = setTimeout(() => this.next(), this.revealMs + Math.min(4000, rows * 300));
        }
      }
    }
    if (this.gs.phase === 'over') this.finishGame(summary);
    this.commit();
    // private info: the remaining fuse goes only to the player whose turn it is
    for (const t of tasks) {
      if (t.fuseMs === undefined || t.pid === this.playerId) continue;
      const peer = s.players[t.pid]?.peer;
      if (peer) this.transport.send({ t: 'secret', taskId: t.id, fuseMs: t.fuseMs }, peer);
    }
  }

  private finishGame(summary: LobbyState['game'] extends infer G ? G extends { summary: infer S } ? S : never : never) {
    const s = this.state!;
    if (s.status !== 'playing') return;
    const before = crownHolders(s).join(',');
    for (const p of this.gs.players as PlayerRef[]) {
      const row = (s.session[p.id] ??= { wins: 0, games: 0, errSum: 0, errN: 0 });
      row.games++;
      if (summary.winners.includes(p.id)) row.wins++;
      const e = summary.errStats[p.id];
      if (e) {
        row.errSum += e.sum;
        row.errN += e.n;
      }
    }
    if (summary.winnerTeam) s.teamSession[summary.winnerTeam]++;
    s.status = 'finished';
    if (this.revealTimer) clearTimeout(this.revealTimer);
    this.event('gameEnd');
    if (crownHolders(s).join(',') !== before) this.event('crownChange');
  }

  private checkTimeouts() {
    if (!this.isHost || !this.mode || !this.gs || this.state?.status !== 'playing') return;
    const now = this.now();
    let changed = false;
    for (const t of this.mode.tasks(this.gs) as Task[]) {
      const at = this.issued.get(t.id);
      if (at !== undefined && now - at > t.timeoutMs) {
        this.mode.submit(this.gs, t.id, { miss: true });
        changed = true;
      }
    }
    if (changed) this.afterGameChange();
  }

  private heartbeat() {
    const now = this.now();
    this.transport.send({ t: 'ping' });
    if (this.isHost) {
      const s = this.state;
      if (!s) return;
      for (const p of Object.values(s.players)) {
        if (p.id === s.hostId) continue;
        const seen = this.lastSeen.get(p.peer) ?? 0;
        const silent = now - seen;
        if (silent > ERROR_MS) {
          if (s.status === 'lobby') {
            delete s.players[p.id];
            this.event('playerLeave', p.name);
            this.commit();
          } else if (p.connected || (this.gs && !this.gs.dropped[p.id])) {
            this.removeOrDrop(p.id, false);
          }
        } else if (silent > DEGRADED_MS && p.connected) {
          s.players[p.id] = { ...p, connected: false };
          this.commit();
        }
      }
    } else if (this.state) {
      const silent = now - this.hostLastSeen;
      const next: ConnState = silent > ERROR_MS ? 'error' : silent > DEGRADED_MS ? 'degraded' : 'connected';
      if (next !== this.conn) {
        this.conn = next;
        this.emit();
      }
    } else if (now - this.createdAt > this.resolveTimeoutMs) {
      this.conn = 'error';
      this.joinStatus = 'notfound';
      this.emit();
    }
  }

  // ---------------------------------------------------------------- transport events

  private onPeerJoin(peer: string) {
    this.lastSeen.set(peer, this.now());
    if (this.isHost) this.broadcast(peer);
  }

  private onPeerLeave(peer: string) {
    if (this.isHost) {
      const p = this.playerByPeer(peer);
      if (p) this.removeOrDrop(p.id, false);
      return;
    }
    if (peer !== this.expectedHostPeer || !this.state) return;
    const s = this.state;
    if (s.status !== 'lobby') {
      this.hostLeft = true;
      this.conn = 'error';
      this.emit();
      return;
    }
    // host left during the lobby: hand over to the longest-present remaining player
    const alivePeers = new Set(this.transport.peers());
    const candidates = sortedPlayers(s).filter((p) => p.id !== s.hostId && (p.id === this.playerId || alivePeers.has(p.peer)));
    const succ = candidates[0];
    if (!succ) return;
    const oldHost = s.players[s.hostId];
    if (succ.id === this.playerId) {
      this.becomeHost();
    } else {
      this.expectedHostPeer = succ.peer;
      this.hostLastSeen = this.now();
      this.event('hostHandover', `${succ.name} is now the host (${oldHost?.name ?? 'host'} left)`);
      this.emit();
    }
  }

  private becomeHost() {
    const s = this.state!;
    const old = s.players[s.hostId];
    delete s.players[s.hostId];
    this.isHost = true;
    s.hostId = this.playerId;
    const me = s.players[this.playerId];
    s.players[this.playerId] = { ...me, peer: 'host', ready: true, connected: true };
    const now = this.now();
    for (const p of Object.values(s.players)) this.lastSeen.set(p.peer, now);
    this.conn = 'connected';
    this.event('hostHandover', `You are now the host (${old?.name ?? 'host'} left)`);
    this.commit();
  }

  private onMessage(raw: unknown, from: string) {
    this.lastSeen.set(from, this.now());
    if (this.isHost) {
      const msg = parseClientMsg(raw);
      if (!msg) return; // invalid or malicious: ignore
      if (msg.t === 'ping') return;
      const p = this.playerByPeer(from);
      if (p && !p.connected && this.state?.status === 'lobby') {
        this.state.players[p.id] = { ...p, connected: true };
        this.commit();
      }
      this.hostApply(msg, msg.t === 'join' ? null : p?.id ?? null, from);
      return;
    }
    const msg = parseHostMsg(raw);
    if (!msg) return;
    if (this.expectedHostPeer && from !== this.expectedHostPeer) return; // only the host speaks
    if (msg.t === 'ping') {
      this.hostLastSeen = this.now();
      return;
    }
    if (msg.t === 'secret') {
      this.secrets[msg.taskId] = msg.fuseMs;
      this.emit();
      return;
    }
    if (msg.t === 'go') {
      if (from === this.expectedHostPeer || !this.expectedHostPeer) this.deliverGo(msg.taskIds);
      return;
    }
    if (msg.t === 'reject') {
      this.onReject(msg.intent, msg.reason);
      return;
    }
    if (msg.t === 'mismatch') {
      this.hostLastSeen = this.now();
      if (!this.versionMismatch) {
        this.versionMismatch = true;
        this.emit();
      }
      return;
    }
    if (this.versionMismatch) this.versionMismatch = false;
    this.onSnapshot(msg.state, from);
  }

  private onReject(intent: string, reason: RejectReason) {
    if (intent === 'join') {
      this.joinStatus = 'form';
      this.joinError = REJECT_TEXT[reason];
    } else if (intent === 'setColor') {
      delete this.pending.color;
      this.event('toast', REJECT_TEXT['color-taken']);
    } else if (intent === 'setName') {
      delete this.pending.name;
      this.event('toast', REJECT_TEXT[reason]);
    }
    this.emit();
  }

  private onSnapshot(next: LobbyState, from: string) {
    const cur = this.state;
    if (cur && next.version <= cur.version && next.hostId === cur.hostId) return; // stale or duplicate
    if (cur && next.code !== cur.code) return;
    this.expectedHostPeer = from;
    this.hostLastSeen = this.now();
    this.conn = 'connected';

    const prevIds = new Set(cur ? Object.keys(cur.players) : []);
    const prevCrown = cur ? crownHolders(cur).join(',') : '';
    const prevStatus = cur?.status;
    next.players = mergePlayers(cur?.players, next.players);
    this.state = next;
    // a new reaction round reuses task ids, so forget old GOs between rounds
    if (next.game?.summary.phase !== 'play') this.goSeen.clear();

    if (cur) {
      for (const id of Object.keys(next.players)) if (!prevIds.has(id) && id !== this.playerId) this.event('playerJoin', next.players[id].name);
      for (const id of prevIds) if (!next.players[id] && id !== cur.hostId) this.event('playerLeave', cur.players[id].name);
      if (crownHolders(next).join(',') !== prevCrown) this.event('crownChange');
      if (prevStatus !== 'playing' && next.status === 'playing') {
        this.submitted.clear();
        this.secrets = {};
        this.goSeen.clear();
        this.event('gameStart');
      }
      if (prevStatus === 'playing' && next.status === 'finished') this.event('gameEnd');
    }

    const mine = next.players[this.playerId];
    if (mine && !cur) {
      // refresh or reconnect: we already have a seat, so re-claim it without the form
      this.transport.send({ t: 'join', playerId: this.playerId, name: mine.name, color: mine.color }, from);
    }
    if (mine) {
      this.joinStatus = 'joined';
      if (this.wantWatch) {
        this.wantWatch = false;
        if (!mine.watch) this.send({ t: 'setWatch', watch: true });
      }
      if (this.pending.color && mine.color === this.pending.color) delete this.pending.color;
      if (this.pending.name && mine.name === this.pending.name) delete this.pending.name;
    } else if (this.joinStatus === 'resolving') {
      this.joinStatus = 'form';
    } else if (this.joinStatus === 'joined') {
      // we were removed (e.g. silent too long)
      this.joinStatus = 'form';
    }
    // prune submitted ids that are no longer pending
    const pendingIds = new Set(next.game?.tasks.map((t) => t.id) ?? []);
    for (const id of [...this.submitted]) if (!pendingIds.has(id)) this.submitted.delete(id);
    this.emit();
  }
}
