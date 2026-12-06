import { joinRoom } from 'trystero';
import { APP_ID, STUN_SERVERS } from '../config';
import { Listeners, type Transport, type TransportFactory } from './transport';

function make(code: string): Transport {
  const room = joinRoom({ appId: APP_ID, rtcConfig: { iceServers: STUN_SERVERS } }, `room-${code}`);
  const action = room.makeAction<string>('gc');
  const msgs = new Listeners<[unknown, string]>();
  const joins = new Listeners<[string]>();
  const leaves = new Listeners<[string]>();
  const peers = new Set<string>();
  let left = false;

  room.onPeerJoin(({ peerId }) => {
    peers.add(peerId);
    joins.emit(peerId);
  });
  room.onPeerLeave(({ peerId }) => {
    peers.delete(peerId);
    leaves.emit(peerId);
  });
  action.onMessage((data, ctx) => {
    if (typeof data !== 'string' || data.length > 64_000) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    msgs.emit(parsed, ctx.peerId);
  });

  return {
    code,
    send(msg, to) {
      if (left) return;
      action.send(JSON.stringify(msg), { target: to ?? null }).catch(() => {});
    },
    onMessage: (cb) => msgs.add(cb),
    onPeerJoin: (cb) => joins.add(cb),
    onPeerLeave: (cb) => leaves.add(cb),
    peers: () => [...peers],
    leave() {
      left = true;
      msgs.clear();
      joins.clear();
      leaves.clear();
      room.leave().catch(() => {});
    },
  };
}

export const trysteroFactory: TransportFactory = {
  createRoom: make,
  joinRoom: make,
};
