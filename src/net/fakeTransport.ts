import { Listeners, type Transport, type TransportFactory } from './transport';

/** In-memory network for tests. Messages are delivered asynchronously (macrotask), in order. */
export class FakeNetwork {
  rooms = new Map<string, Set<FakeTransport>>();
  private n = 0;

  connect(code: string): FakeTransport {
    const t = new FakeTransport(this, code, `peer${++this.n}`);
    const set = this.rooms.get(code) ?? new Set();
    this.rooms.set(code, set);
    const existing = [...set];
    set.add(t);
    for (const other of existing) {
      setTimeout(() => {
        if (!t.alive || !other.alive) return;
        other.peerSet.add(t.id);
        other.joins.emit(t.id);
        t.peerSet.add(other.id);
        t.joins.emit(other.id);
      }, 0);
    }
    return t;
  }

  factory(): TransportFactory {
    return { createRoom: (c) => this.connect(c), joinRoom: (c) => this.connect(c) };
  }

  deliver(from: FakeTransport, msg: unknown, to?: string | string[]) {
    const set = this.rooms.get(from.code);
    if (!set) return;
    const targets = to == null ? null : Array.isArray(to) ? to : [to];
    const data = JSON.stringify(msg);
    for (const t of set) {
      if (t === from || !t.alive || from.muted) continue;
      if (targets && !targets.includes(t.id)) continue;
      setTimeout(() => t.alive && t.msgs.emit(JSON.parse(data), from.id), 0);
    }
  }

  remove(t: FakeTransport) {
    const set = this.rooms.get(t.code);
    if (!set) return;
    set.delete(t);
    for (const other of set) {
      setTimeout(() => {
        other.peerSet.delete(t.id);
        other.leaves.emit(t.id);
      }, 0);
    }
  }
}

export class FakeTransport implements Transport {
  alive = true;
  /** When true, outgoing messages are silently dropped (simulates a dead link). */
  muted = false;
  msgs = new Listeners<[unknown, string]>();
  joins = new Listeners<[string]>();
  leaves = new Listeners<[string]>();
  peerSet = new Set<string>();

  constructor(private net: FakeNetwork, readonly code: string, readonly id: string) {}

  send(msg: unknown, to?: string | string[]) {
    if (this.alive) this.net.deliver(this, msg, to);
  }
  /** Test helper: send a raw message as if from this peer. */
  raw(msg: unknown, to?: string) {
    this.send(msg, to);
  }
  onMessage(cb: (msg: unknown, from: string) => void) {
    this.msgs.add(cb);
  }
  onPeerJoin(cb: (peer: string) => void) {
    this.joins.add(cb);
  }
  onPeerLeave(cb: (peer: string) => void) {
    this.leaves.add(cb);
  }
  peers() {
    return [...this.peerSet];
  }
  leave() {
    if (!this.alive) return;
    this.alive = false;
    this.net.remove(this);
  }
}

export const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
