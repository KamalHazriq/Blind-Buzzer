/**
 * Transport seam. The game only talks to this interface, so the signalling strategy
 * can be swapped (nostr, torrent, ...) and tests can use the in-memory fake.
 */
export interface Transport {
  readonly code: string;
  send(msg: unknown, to?: string | string[]): void;
  onMessage(cb: (msg: unknown, from: string) => void): void;
  onPeerJoin(cb: (peer: string) => void): void;
  onPeerLeave(cb: (peer: string) => void): void;
  peers(): string[];
  leave(): void;
}

export interface TransportFactory {
  createRoom(code: string): Transport;
  joinRoom(code: string): Transport;
}

/** Simple listener list helper shared by transport implementations. */
export class Listeners<A extends unknown[]> {
  private list: ((...a: A) => void)[] = [];
  add(cb: (...a: A) => void) {
    this.list.push(cb);
  }
  emit(...a: A) {
    for (const cb of this.list.slice()) {
      try {
        cb(...a);
      } catch (e) {
        console.error(e);
      }
    }
  }
  clear() {
    this.list = [];
  }
}

let cached: Promise<TransportFactory> | null = null;

/** Lazy load trystero so offline play never pays for the WebRTC bundle. */
export function getDefaultFactory(): Promise<TransportFactory> {
  let local = false;
  try {
    local = localStorage.getItem('gutclock:transport') === '"local"';
  } catch {
    /* blocked storage */
  }
  cached ??= local
    ? import('./broadcastTransport').then((m) => m.broadcastFactory)
    : import('./trysteroTransport').then((m) => m.trysteroFactory);
  return cached;
}
