/** Owns the one live online room for the app and handles create (with collision probe), join and retry. */
import { makeRoomCode } from '../core/rng';
import { Room, type RoomOptions } from './room';
import { getDefaultFactory, type TransportFactory } from './transport';

export const PROBE_MS = 3000;

/**
 * Create a room code nobody is using. There is no database, so we join the room and listen
 * for ~3 s; if anyone is there, pick a new code (up to 3 retries).
 */
export async function probeCreate(
  factory: TransportFactory,
  opts: { probeMs?: number; retries?: number; makeCode?: () => string } = {},
) {
  const probeMs = opts.probeMs ?? PROBE_MS;
  const retries = opts.retries ?? 3;
  const makeCode = opts.makeCode ?? (() => makeRoomCode());
  for (let attempt = 0; attempt <= retries; attempt++) {
    const code = makeCode();
    const t = factory.createRoom(code);
    let taken = false;
    t.onPeerJoin(() => (taken = true));
    t.onMessage(() => (taken = true));
    await new Promise((r) => setTimeout(r, probeMs));
    if (!taken && t.peers().length === 0) return t;
    t.leave();
  }
  throw new Error('Could not find a free room code. Try again.');
}

type Listener = () => void;

class OnlineSession {
  room: Room | null = null;
  factory: TransportFactory | null = null;
  private listeners = new Set<Listener>();
  private base: Omit<RoomOptions, 'transport' | 'role'> | null = null;
  role: 'host' | 'client' = 'client';

  subscribe(cb: Listener) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private changed() {
    this.listeners.forEach((cb) => cb());
  }

  async create(playerId: string, name: string, color: string): Promise<Room> {
    this.close();
    this.factory ??= await getDefaultFactory();
    const transport = await probeCreate(this.factory);
    this.base = { playerId, name, color };
    this.role = 'host';
    this.room = new Room({ ...this.base, transport, role: 'host' });
    this.changed();
    return this.room;
  }

  async join(code: string, playerId: string, name: string, color: string): Promise<Room> {
    if (this.room && this.room.code === code) return this.room;
    this.close();
    this.factory ??= await getDefaultFactory();
    this.base = { playerId, name, color };
    this.role = 'client';
    this.room = new Room({ ...this.base, transport: this.factory.joinRoom(code), role: 'client' });
    this.changed();
    return this.room;
  }

  /** Tear down and rebuild the room subscription. Stale callbacks are ignored by the room's token. */
  retry() {
    if (!this.room || !this.factory) return;
    const code = this.room.code;
    const t = this.room.isHost ? this.factory.createRoom(code) : this.factory.joinRoom(code);
    // leave the old link after attaching the new one, so late callbacks from it are no-ops
    const old = (this.room as unknown as { transport: { leave(): void } }).transport;
    this.room.attach(t);
    try {
      old.leave();
    } catch {
      /* ignore */
    }
    if (!this.room.isHost && this.room.joinStatus === 'joined') {
      const me = this.room.me();
      if (me) this.room.requestJoin(me.name, me.color);
    }
    this.changed();
  }

  close() {
    if (this.room) {
      this.room.leave();
      this.room = null;
      this.changed();
    }
  }
}

export const online = new OnlineSession();
