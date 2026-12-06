/**
 * Same-device transport over BroadcastChannel. For development and browser tests:
 * open two tabs with localStorage "gutclock:transport" = "\"local\"" to play online without any network.
 */
import { uuid } from '../core/rng';
import { Listeners, type Transport, type TransportFactory } from './transport';

type Frame = { k: 'hello' | 'here' | 'bye' | 'msg'; from: string; to?: string[]; data?: unknown };

function make(code: string): Transport {
  const id = uuid().slice(0, 12);
  const ch = new BroadcastChannel(`gutclock-room-${code}`);
  const msgs = new Listeners<[unknown, string]>();
  const joins = new Listeners<[string]>();
  const leaves = new Listeners<[string]>();
  const peers = new Set<string>();
  let open = true;
  const post = (f: Frame) => open && ch.postMessage(f);
  const addPeer = (p: string) => {
    if (peers.has(p)) return;
    peers.add(p);
    joins.emit(p);
  };
  ch.onmessage = (e: MessageEvent<Frame>) => {
    const f = e.data;
    if (!f || f.from === id || (f.to && !f.to.includes(id))) return;
    if (f.k === 'hello') {
      post({ k: 'here', from: id, to: [f.from] });
      addPeer(f.from);
    } else if (f.k === 'here') addPeer(f.from);
    else if (f.k === 'bye') {
      if (peers.delete(f.from)) leaves.emit(f.from);
    } else if (f.k === 'msg' && peers.has(f.from)) msgs.emit(f.data, f.from);
  };
  setTimeout(() => post({ k: 'hello', from: id }), 50);
  addEventListener('pagehide', () => post({ k: 'bye', from: id }));
  return {
    code,
    send: (data, to) => post({ k: 'msg', from: id, data, to: to == null ? undefined : Array.isArray(to) ? to : [to] }),
    onMessage: (cb) => msgs.add(cb),
    onPeerJoin: (cb) => joins.add(cb),
    onPeerLeave: (cb) => leaves.add(cb),
    peers: () => [...peers],
    leave() {
      post({ k: 'bye', from: id });
      open = false;
      ch.close();
    },
  };
}

export const broadcastFactory: TransportFactory = { createRoom: make, joinRoom: make };
