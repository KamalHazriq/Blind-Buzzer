import { afterEach, describe, expect, it } from 'vitest';
import { FakeNetwork, flush } from '../src/net/fakeTransport';
import { crownHolders, mergePlayers, Room, validateProfile } from '../src/net/room';
import { parseClientMsg, parseSnapshot } from '../src/net/protocol';
import { probeCreate } from '../src/net/session';
import type { Task } from '../src/modes/types';

let rooms: Room[] = [];
afterEach(() => {
  rooms.forEach((r) => r.destroy());
  rooms = [];
});

function setup(code = 'ABCDE') {
  const net = new FakeNetwork();
  let clock = 1000;
  const now = () => clock;
  const host = new Room({ transport: net.connect(code), playerId: 'host', name: 'Hana', color: 'lime', role: 'host', timers: false, now });
  rooms.push(host);
  const addClient = async (id: string, name: string, color: string, join = true) => {
    clock += 10;
    const c = new Room({ transport: net.connect(code), playerId: id, name, color, role: 'client', timers: false, now });
    rooms.push(c);
    await flush();
    if (join) {
      c.requestJoin(name, color);
      await flush();
    }
    return c;
  };
  return { net, host, addClient, advance: (ms: number) => (clock += ms) };
}

describe('online room', () => {
  it('client resolves the room, joins, and sees the lobby', async () => {
    const { host, addClient } = setup();
    const c = await addClient('c1', 'Ana', 'sky', false);
    expect(c.joinStatus).toBe('form');
    expect(c.state?.players.host.name).toBe('Hana');
    c.requestJoin('Ana', 'sky');
    await flush();
    expect(c.joinStatus).toBe('joined');
    expect(Object.keys(host.state!.players).sort()).toEqual(['c1', 'host']);
    expect(c.state!.version).toBe(host.state!.version);
  });

  it('join form validation: taken name, taken color, full room, started game', async () => {
    const { host, addClient } = setup();
    await addClient('c1', 'Ana', 'sky');
    const s = host.state!;
    expect(validateProfile(s, 'x', 'ana', 'pink').name).toBe('name-taken');
    expect(validateProfile(s, 'x', 'Zed', 'sky').color).toBe('color-taken');
    expect(validateProfile(s, 'x', '   ', 'pink').name).toBe('name-invalid');
    // host rejects a taken name even if the form was bypassed
    const bad = await addClient('c2', 'ANA', 'pink');
    expect(bad.joinStatus).toBe('form');
    expect(bad.joinError).toMatch(/taken/);
    // fill the room: 8 players, then 4 more can join (they share colours once all are used)
    const colors = ['pink', 'amber', 'violet', 'coral', 'teal', 'snow'];
    for (let i = 0; i < 6; i++) await addClient(`f${i}`, `F${i}`, colors[i]);
    expect(Object.keys(host.state!.players).length).toBe(8);
    expect(validateProfile(host.state!, 'w', 'W', 'lime').color).toBeUndefined();
    for (let i = 0; i < 4; i++) await addClient(`w${i}`, `W${i}`, 'lime');
    expect(Object.keys(host.state!.players).length).toBe(12);
    expect(validateProfile(host.state!, 'late', 'Late', 'lime').room).toBe('full');
    const late = await addClient('late', 'Late', 'lime');
    expect(late.joinError).toMatch(/full/);
    // a game in progress no longer blocks joining: you watch until the next game
    const s2 = { ...host.state!, status: 'playing' as const, players: { host: host.state!.players.host } };
    expect(validateProfile(s2, 'x', 'X', 'pink').room).toBeUndefined();
  });

  it('late joiners and watchers spectate; only players are dealt in', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    const tv = await addClient('tv', 'TV', 'pink', false);
    tv.requestJoin('TV', 'pink', true);
    await flush();
    expect(host.state!.players.tv.watch).toBe(true);
    a.setReady(true);
    await flush();
    expect(host.canStart().ok).toBe(true); // the watcher need not be ready
    expect(host.start()).toBe(true);
    await flush();
    expect(host.state!.game!.summary.standings.map((r) => r.pid).sort()).toEqual(['c1', 'host']);
    expect(tv.myTask()).toBeNull();
    const late = await addClient('c3', 'Cy', 'amber');
    expect(late.joinStatus).toBe('joined');
    expect(late.state!.status).toBe('playing');
    expect(late.myTask()).toBeNull();
  });

  it('auto-assigns the first free color on join when the requested one is taken', async () => {
    const { host, addClient } = setup();
    const c = await addClient('c1', 'Ana', 'lime');
    expect(host.state!.players.c1.color).toBe('sky');
    expect(c.me()!.color).toBe('sky');
  });

  it('ignores stale snapshots by version', async () => {
    const { net, host, addClient } = setup();
    const c = await addClient('c1', 'Ana', 'sky');
    const v = c.state!.version;
    const hostPeer = (host as any).transport;
    const stale = { ...host.state!, version: v - 1, players: { ...host.state!.players, host: { ...host.state!.players.host, name: 'Old' } } };
    hostPeer.send({ t: 'snap', state: stale });
    await flush();
    expect(c.state!.version).toBe(v);
    expect(c.state!.players.host.name).toBe('Hana');
    // a forged snapshot from another peer is ignored even with a higher version
    const evil = net.connect('ABCDE');
    await flush();
    evil.raw({ t: 'snap', state: { ...host.state!, version: v + 50, hostId: 'host' } });
    await flush();
    expect(c.state!.version).toBe(v);
  });

  it('refresh and rejoin with the same playerId restores seat, name and color', async () => {
    const { host, addClient } = setup();
    const c = await addClient('c1', 'Ana', 'sky');
    c.setReady(true);
    await flush();
    const joinedAt = host.state!.players.c1.joinedAt;
    c.destroy(); // tab closed
    await flush();
    expect(host.state!.players.c1.connected).toBe(false);
    const again = await addClient('c1', 'Whatever', 'pink', false);
    expect(again.joinStatus).toBe('joined'); // skips the form and re-claims the seat itself
    await flush();
    const p = host.state!.players.c1;
    expect(p.name).toBe('Ana');
    expect(p.color).toBe('sky');
    expect(p.joinedAt).toBe(joinedAt);
    expect(p.connected).toBe(true);
  });

  it('hands host to the longest-present player when the host leaves the lobby', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    const b = await addClient('c2', 'Bo', 'pink');
    const events: string[] = [];
    b.onEvent((t, text) => events.push(`${t}:${text}`));
    host.destroy();
    await flush(10);
    expect(a.isHost).toBe(true);
    expect(a.state!.hostId).toBe('c1');
    expect(b.state!.hostId).toBe('c1');
    expect(b.state!.players.host).toBeUndefined();
    expect(events.some((e) => e.startsWith('hostHandover'))).toBe(true);
    // new host works: b changes color
    b.setColor('amber');
    await flush();
    expect(a.state!.players.c2.color).toBe('amber');
  });

  it('color pick race: first wins, loser reverts', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    const b = await addClient('c2', 'Bo', 'pink');
    const toasts: string[] = [];
    b.onEvent((t, text) => t === 'toast' && toasts.push(text!));
    a.setColor('amber');
    b.setColor('amber');
    expect(b.me()!.color).toBe('amber'); // optimistic
    await flush();
    expect(host.state!.players.c1.color).toBe('amber');
    expect(host.state!.players.c2.color).toBe('pink');
    expect(b.me()!.color).toBe('pink');
    expect(toasts[0]).toMatch(/taken/);
  });

  it('only starts when everyone is ready and the mode fits', async () => {
    const { host, addClient } = setup();
    expect(host.canStart().ok).toBe(false);
    const a = await addClient('c1', 'Ana', 'sky');
    expect(host.canStart().reason).toMatch(/Waiting for Ana/);
    a.setReady(true);
    await flush();
    host.updateSettings({ mode: 'knockout' });
    expect(host.canStart().reason).toMatch(/at least 3/);
    host.updateSettings({ teams: true });
    expect(host.canStart().ok).toBe(true);
    // clients cannot change settings
    a.updateSettings({ mode: 'ladder' });
    await flush();
    expect(host.state!.settings.mode).toBe('knockout');
  });

  it('plays a full Closest to X game with 3 players', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    const b = await addClient('c2', 'Bo', 'pink');
    a.setReady(true);
    b.setReady(true);
    await flush();
    host.updateSettings({ cfg: { target: '5', rounds: '3' } });
    await flush();
    expect(host.start()).toBe(true);
    await flush();
    expect(a.state!.status).toBe('playing');
    const off: Record<string, number> = { host: 200, c1: 15, c2: -90 };
    for (let round = 0; round < 3; round++) {
      for (const r of [host, a, b]) {
        const t = r.myTask() as Task;
        expect(t?.kind).toBe('stop');
        r.reportStart(t.id);
        await flush();
        expect(b.state!.game!.live![r.playerId]).toEqual({ task: t.id, st: 'run' });
        r.submitResult(t.id, { elapsedMs: 5000 + off[r.playerId] });
      }
      await flush();
      expect(b.state!.game!.live!.c1.st).toBe('done');
      expect(host.state!.game!.summary.phase).toBe('reveal');
      expect(a.state!.game!.summary.reveal!.rows[0].pid).toBe('c1');
      host.next();
      await flush();
    }
    expect(a.state!.status).toBe('finished');
    expect(b.state!.game!.summary.winners).toEqual(['c1']);
    expect(a.state!.session.c1.wins).toBe(1);
    expect(a.state!.session.host.games).toBe(1);
    expect(crownHolders(a.state!)).toEqual(['c1']);
    // play again returns to the same lobby
    host.playAgain();
    await flush();
    expect(a.state!.status).toBe('lobby');
    expect(a.state!.players.c1.ready).toBe(false);
    expect(a.state!.session.c1.wins).toBe(1);
  });

  it('knockout online with a tie goes to sudden death', async () => {
    const { host, addClient } = setup();
    const cs = [await addClient('c1', 'Ana', 'sky'), await addClient('c2', 'Bo', 'pink')];
    cs.forEach((c) => c.setReady(true));
    await flush();
    host.updateSettings({ mode: 'knockout', cfg: { target: '5' } });
    host.start();
    await flush();
    const off: Record<string, number> = { host: 10, c1: 300, c2: -300 };
    for (const r of [host, ...cs]) {
      const t = r.myTask()!;
      r.submitResult(t.id, { elapsedMs: 5000 + off[r.playerId] });
    }
    await flush();
    expect(host.state!.game!.summary.reveal!.note).toMatch(/sudden death/);
    host.next();
    await flush();
    expect(host.myTask()).toBe(null); // host is not in sudden death
    expect(cs[0].myTask()).not.toBe(null);
    expect(cs[1].myTask()).not.toBe(null);
  });

  it('host leaving mid game ends the room for everyone', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    a.setReady(true);
    await flush();
    host.start();
    await flush();
    host.destroy();
    await flush();
    expect(a.hostLeft).toBe(true);
    expect(a.state!.game!.summary.standings.length).toBe(2);
  });

  it('a non-host drop mid game counts as a miss and the game continues', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    const b = await addClient('c2', 'Bo', 'pink');
    a.setReady(true);
    b.setReady(true);
    await flush();
    host.updateSettings({ cfg: { target: '5', rounds: '1' } });
    host.start();
    await flush();
    b.destroy();
    await flush();
    host.submitResult(host.myTask()!.id, { elapsedMs: 5100 });
    a.submitResult(a.myTask()!.id, { elapsedMs: 5050 });
    await flush();
    const rows = host.state!.game!.summary.reveal!.rows;
    expect(rows.find((r) => r.pid === 'c2')!.main).toBe('MISS');
    expect(rows[0].pid).toBe('c1');
  });

  it('round timeout counts a missing result as a miss', async () => {
    const { host, addClient, advance } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    a.setReady(true);
    await flush();
    host.updateSettings({ cfg: { target: '3', rounds: '1' } });
    host.start();
    await flush();
    host.submitResult(host.myTask()!.id, { elapsedMs: 3100 });
    advance(60_000);
    host.tick();
    await flush();
    expect(host.state!.game!.summary.reveal!.rows.find((r) => r.pid === 'c1')!.main).toBe('MISS');
  });

  it('rejects invalid or malicious messages', async () => {
    const { net, host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    const v = host.state!.version;
    const evil = net.connect('ABCDE');
    await flush();
    const junk = [
      null, 42, 'hi', { t: 'nope' }, { t: 'join' }, { t: 'join', playerId: '../../x', name: 'a', color: 'x' },
      { t: 'setReady', ready: 'yes' }, { t: 'result', taskId: '<img>', result: {} },
      { t: 'result', taskId: '1:c1', result: { elapsedMs: 'NaN' } },
      { t: 'setColor', color: 'sky' }, // not in room
      { t: 'snap', state: { hacked: true } },
    ];
    junk.forEach((m) => evil.raw(m));
    await flush();
    expect(host.state!.version).toBe(v);
    expect(Object.keys(host.state!.players).sort()).toEqual(['c1', 'host']);
    // a long, weird name is cleaned and capped
    expect(parseClientMsg({ t: 'join', playerId: 'abc', name: '  <b>ThisNameIsWayTooLong</b>\u0000 ', color: 'sky' })).toEqual({
      t: 'join', playerId: 'abc', name: '<b>ThisNameI', color: 'sky',
    });
    // a player cannot submit someone else's result
    a.setReady(true);
    await flush();
    host.start();
    await flush();
    const hostTask = host.myTask()!;
    (a as any).transport.send({ t: 'result', taskId: hostTask.id, result: { elapsedMs: 1 } });
    await flush();
    expect(host.myTask()!.id).toBe(hostTask.id);
    // snapshot parser clamps and drops bad fields
    const snap = parseSnapshot({ ...host.state!, players: { ...host.state!.players, c1: { ...host.state!.players.c1, name: 'x'.repeat(100), color: 'neon' } } });
    expect(snap!.players.c1.name.length).toBe(16);
    expect(snap!.players.c1.color).toBe('lime');
  });

  it('mergePlayers keeps unchanged objects for cheap renders', () => {
    const a = { id: 'a', name: 'A', color: 'lime', ready: false, peer: 'p', joinedAt: 1, connected: true };
    const b = { id: 'b', name: 'B', color: 'sky', ready: false, peer: 'q', joinedAt: 2, connected: true };
    const merged = mergePlayers({ a, b }, { a: { ...a }, b: { ...b, ready: true } });
    expect(merged.a).toBe(a);
    expect(merged.b).not.toBe(b);
  });

  it('create probes the code and retries on collision', async () => {
    const net = new FakeNetwork();
    const squatter = net.connect('AAAAA');
    const codes = ['AAAAA', 'BBBBB'];
    const t = await probeCreate(net.factory(), { probeMs: 5, makeCode: () => codes.shift()! });
    expect(t.code).toBe('BBBBB');
    squatter.leave();
    t.leave();
  });

  it('time bomb sends the fuse only to the player whose turn it is', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    const b = await addClient('c2', 'Bo', 'pink');
    a.setReady(true);
    b.setReady(true);
    await flush();
    host.updateSettings({ mode: 'timebomb' });
    host.start();
    await flush();
    // the public view never carries the fuse
    expect(a.state!.game!.tasks.every((t) => t.fuseMs === undefined)).toBe(true);
    const hostTask = host.myTask()!;
    expect(hostTask.fuseMs).toBeGreaterThan(7999);
    host.submitResult(hostTask.id, { heldMs: 500 });
    await flush();
    const at = a.myTask()!;
    expect(at.kind).toBe('hold');
    expect(at.fuseMs).toBe(hostTask.fuseMs! - 500);
    expect(Object.keys(b.secrets).length).toBe(0);
  });

  it('reaction race: GO reaches everyone once all are set', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    a.setReady(true);
    host.updateSettings({ mode: 'reaction', cfg: { rounds: '3', start: 'together' } });
    await flush();
    expect(host.start()).toBe(true);
    await flush();
    const ht = host.myTask()!;
    const at = a.myTask()!;
    expect(at.kind).toBe('react');
    expect(at.syncGo).toBe(true);
    const got: string[] = [];
    host.onGo(ht.id, () => got.push('host'));
    a.onGo(at.id, () => got.push('a'));
    host.reportStart(ht.id);
    await flush();
    await new Promise((r) => setTimeout(r, (ht.delayMs ?? 0) + 100));
    expect(got).toEqual([]); // Ana is not set yet, so no GO
    a.reportStart(at.id);
    await flush();
    await new Promise((r) => setTimeout(r, (ht.delayMs ?? 0) + 100));
    await flush();
    expect(got.sort()).toEqual(['a', 'host']);
  }, 15000);

  it('rematch starts the same mode with the same teams in one tap', async () => {
    const { host, addClient } = setup();
    const a = await addClient('c1', 'Ana', 'sky');
    const b = await addClient('c2', 'Bo', 'pink');
    host.updateSettings({ mode: 'closest', teams: true, cfg: { target: 'custom', custom: '7.77', rounds: '1' } });
    await flush();
    a.chooseTeam('B');
    b.chooseTeam('B');
    await flush();
    expect(host.state!.players.c1.team).toBe('B');
    a.setReady(true);
    b.setReady(true);
    await flush();
    expect(host.start()).toBe(true);
    await flush();
    for (let i = 0; i < 6 && host.state!.status === 'playing'; i++) {
      for (const r of [host, a, b]) {
        const t = r.myTask();
        if (t) {
          expect(t.targetMs).toBe(7770);
          r.submitResult(t.id, { elapsedMs: 7700 });
        }
      }
      await flush();
      if (host.state!.game?.summary.phase === 'reveal') host.next();
      await flush();
    }
    expect(host.state!.status).toBe('finished');
    expect(host.rematch().ok).toBe(true);
    await flush();
    expect(a.state!.status).toBe('playing');
    expect(a.state!.players.c1.team).toBe('B');
    expect(a.state!.players.host.team).toBe('A');
  });
});
