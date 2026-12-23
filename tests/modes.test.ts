import { describe, expect, it } from 'vitest';
import { fits, getMode, MODES } from '../src/modes';
import { allowedMs } from '../src/modes/survival';
import { checkBoard } from '../src/modes/tictactoe';
import { steadyError, steadyPlan } from '../src/modes/steady';
import { baseState, cfgTarget, duelPairs, parseCustomTarget, targetFromCfg } from '../src/modes/common';
import type { Mode, PlayerRef, Task, TaskResult } from '../src/modes/types';

const P = (n: number, teams?: ('A' | 'B')[]): PlayerRef[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, color: 'lime', ...(teams ? { team: teams[i] } : {}) }));

function run(mode: Mode, s: any, answer: (t: Task) => TaskResult, max = 500) {
  for (let i = 0; i < max && s.phase !== 'over'; i++) {
    if (s.phase === 'reveal') {
      mode.next(s);
      continue;
    }
    const t = mode.tasks(s)[0];
    if (!t) throw new Error('no task while playing');
    mode.submit(s, t.id, answer(t));
  }
  return mode.summary(s);
}

const errBy = (offsets: Record<string, number>) => (t: Task): TaskResult => ({ elapsedMs: (t.targetMs ?? 3000) + (offsets[t.pid] ?? 0) });

describe('modes', () => {
  it('every mode has fields and a summary', () => {
    for (const m of MODES) {
      const ctxPlayers = P(m.id === 'tictactoe' ? 2 : 3, m.id === 'tictactoe' ? undefined : undefined);
      const s = m.init({ players: ctxPlayers, cfg: m.defaultConfig(), seed: 1, teams: false, online: false });
      expect(m.summary(s).title).toBeTruthy();
      expect(m.tasks(s).length).toBeGreaterThan(0);
    }
  });

  it('closest to X: smallest error wins rounds', () => {
    const m = getMode('closest')!;
    const s = m.init({ players: P(3), cfg: { target: '5', rounds: '3' }, seed: 7, teams: false, online: false });
    const sum = run(m, s, errBy({ p0: 300, p1: -40, p2: 120 }));
    expect(sum.winners).toEqual(['p1']);
    expect(sum.standings[0].pid).toBe('p1');
  });

  it('closest to X: auto stop past 2x target is a miss', () => {
    const m = getMode('closest')!;
    const s = m.init({ players: P(2), cfg: { target: '3', rounds: '1' }, seed: 7, teams: false, online: false });
    const sum = run(m, s, (t) => ({ elapsedMs: t.pid === 'p0' ? 6000 : 3500 }));
    expect(sum.winners).toEqual(['p1']);
  });

  it('closest teams: 1v3 plays 3 duels per round with lone player reused', () => {
    expect(duelPairs(['a'], ['x', 'y', 'z'])).toEqual([['a', 'x'], ['a', 'y'], ['a', 'z']]);
    expect(duelPairs(['a', 'b'], ['x', 'y', 'z'])).toEqual([['a', 'x'], ['b', 'y'], ['a', 'z']]);
    const m = getMode('closest')!;
    const s = m.init({ players: P(4, ['A', 'B', 'B', 'B']), cfg: { target: '5', rounds: '1' }, seed: 3, teams: true, online: false });
    let loneAttempts = 0;
    const sum = run(m, s, (t) => {
      if (t.pid === 'p0') loneAttempts++;
      return { elapsedMs: 5000 + (t.pid === 'p0' ? 10 : 200) };
    });
    expect(loneAttempts).toBe(3);
    expect(sum.winnerTeam).toBe('A');
  });

  it('survival: shrinking margin and run ends on a miss', () => {
    expect(allowedMs(1)).toBe(500);
    expect(allowedMs(2)).toBeCloseTo(460);
    expect(allowedMs(100)).toBe(50);
    const m = getMode('survival')!;
    const s = m.init({ players: P(2), cfg: {}, seed: 5, teams: false, online: false });
    const sum = run(m, s, (t) => ({ elapsedMs: t.targetMs! + (t.pid === 'p0' ? 60 : 200) }));
    // p1 at 200ms error survives while allowed >= 200: 500*0.92^(r-1) >= 200 -> r <= 11
    const p1 = sum.standings.find((r) => r.pid === 'p1')!;
    expect(p1.score).toBe('11 survived');
    expect(sum.winners).toEqual(['p0']);
  });

  it('guess: error is |guess - actual|', () => {
    const m = getMode('guess')!;
    const s = m.init({ players: P(2), cfg: { rounds: '1', numpad: 'on' }, seed: 1, teams: false, online: false });
    const sum = run(m, s, (t) => ({ elapsedMs: 4000, guessMs: t.pid === 'p0' ? 4100 : 5000 }));
    expect(sum.winners).toEqual(['p0']);
  });

  it('match: setter locks, others match, roles rotate', () => {
    const m = getMode('match')!;
    const s = m.init({ players: P(3), cfg: {}, seed: 1, teams: false, online: false });
    const setters: string[] = [];
    const sum = run(m, s, (t) => {
      if (t.id.endsWith(':set')) {
        setters.push(t.pid);
        return { elapsedMs: 4000 };
      }
      return { elapsedMs: 4000 + (t.pid === 'p2' ? 20 : 300) };
    });
    expect(setters).toEqual(['p0', 'p1', 'p2']);
    expect(sum.standings[0].pid).toBe('p2');
  });

  it('build: sum of segments vs target', () => {
    const m = getMode('build')!;
    const s = m.init({ players: P(2), cfg: { target: '10', segments: '3', rounds: '1' }, seed: 1, teams: false, online: false });
    const sum = run(m, s, (t) => ({ segmentsMs: t.pid === 'p0' ? [3000, 3000, 4050] : [3000, 3000, 3000] }));
    expect(sum.winners).toEqual(['p0']);
  });

  it('ladder: 10 steps, lowest total error wins', () => {
    const m = getMode('ladder')!;
    const s = m.init({ players: P(2), cfg: {}, seed: 1, teams: false, online: false });
    let steps = 0;
    const sum = run(m, s, (t) => {
      if (t.pid === 'p0') steps++;
      return { elapsedMs: t.targetMs! + (t.pid === 'p0' ? 20 : 90) };
    });
    expect(steps).toBe(10);
    expect(sum.winners).toEqual(['p0']);
  });

  it('tic tac toe: board win detection', () => {
    expect(checkBoard(['X', 'X', 'X', null, null, null, null, null, null]).winner).toBe('X');
    expect(checkBoard(['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X']).winner).toBe('draw');
    expect(checkBoard(Array(9).fill(null)).winner).toBe(null);
  });

  it('tic tac toe closest: closer attempt claims the cell, X wins a line', () => {
    const m = getMode('tictactoe')!;
    const s = m.init({ players: P(2), cfg: { difficulty: 'closest' }, seed: 1, teams: false, online: false });
    const sum = run(m, s, (t) => {
      if (t.kind === 'pick') return { cell: t.cells![0] };
      return { elapsedMs: t.targetMs! + (t.pid === 'p0' ? 10 : 500) };
    });
    expect(sum.winners).toEqual(['p0']);
  });

  it('tic tac toe: an old tolerance setting still plays closest wins', () => {
    const m = getMode('tictactoe')!;
    const s: any = m.init({ players: P(2), cfg: { difficulty: 'hard' }, seed: 1, teams: false, online: false });
    const pick = m.tasks(s)[0];
    m.submit(s, pick.id, { cell: 4 });
    const att = m.tasks(s);
    expect(att.length).toBe(2);
    for (const t of att) m.submit(s, t.id, { elapsedMs: t.targetMs! + (t.pid === 'p1' ? 900 : 700) });
    expect(s.owners[4]).toBe('X');
    m.next(s);
    expect(s.turn).toBe('O');
  });

  it('reaction: fastest average wins, a false start costs 1 s', () => {
    const m = getMode('reaction')!;
    const s: any = m.init({ players: P(2), cfg: { rounds: '3' }, seed: 4, teams: false, online: true });
    const ts = m.tasks(s);
    expect(ts[0].kind).toBe('react');
    expect(ts[0].delayMs).toBe(ts[1].delayMs);
    const sum = run(m, s, (t) => (t.pid === 'p0' ? { elapsedMs: 230 } : s.round === 1 ? { miss: true } : { elapsedMs: 180 }));
    expect(sum.winners).toEqual(['p0']);
    expect(s.total.p1).toBe(1000 + 180 + 180);
  });

  it('fits gives reasons', () => {
    expect(fits(getMode('survival')!, 'online', 1).reason).toBe('needs at least 2 players');
    expect(fits(getMode('tictactoe')!, 'online', 5).ok).toBe(true);
    expect(fits(getMode('tictactoe')!, 'solo', 1).ok).toBe(false);
    expect(fits(getMode('closest')!, 'solo', 1).ok).toBe(true);
  });

  it('difficulty picks whole, tenth and hundredth targets', () => {
    const s = baseState('closest', { players: P(1), cfg: {}, seed: 7, teams: false, online: false });
    for (let i = 0; i < 200; i++) {
      const e = targetFromCfg(s, 'easy', 1, 10);
      expect(e % 1000).toBe(0);
      expect(e).toBeGreaterThanOrEqual(1000);
      expect(e).toBeLessThanOrEqual(10000);
      const m = targetFromCfg(s, 'medium', 1, 10);
      expect(m % 100).toBe(0);
      expect(m % 1000).not.toBe(0);
      const h = targetFromCfg(s, 'hard', 1, 10);
      expect(h % 10).toBe(0);
      expect(h % 100).not.toBe(0);
      expect(h).toBeLessThan(10000);
    }
  });

  it('build the time: tag teams relay one segment per teammate', () => {
    const m = getMode('build')!;
    const s: any = m.init({ players: P(6), cfg: { target: 'easy', segments: '3', rounds: '1', play: '3' }, seed: 3, teams: false, online: true });
    expect(s.groups).toEqual([['p0', 'p3'], ['p1', 'p4'], ['p2', 'p5']]);
    // all three groups start at once, then hand over
    expect(m.tasks(s).map((t) => t.pid)).toEqual(['p0', 'p1', 'p2']);
    const third = s.targetMs / 3;
    const off: Record<string, number> = { p0: 0, p3: 0, p1: 200, p4: 200, p2: 900, p5: 0 };
    const sum = run(m, s, (t) => ({ elapsedMs: third + (off[t.pid] ?? 0) }));
    expect(s.groupSegs[0].length).toBe(3);
    expect(sum.winners.sort()).toEqual(['p0', 'p3']);
    expect(sum.standings.find((r) => r.pid === 'p3')!.sub).toMatch(/^Team Volt/);
  });

  it('custom target is clamped and rounded', () => {
    expect(parseCustomTarget('7.77')).toBe(7.77);
    expect(parseCustomTarget('7,771')).toBe(7.77);
    expect(parseCustomTarget('0.1')).toBe(0.5);
    expect(parseCustomTarget('999')).toBe(60);
    expect(parseCustomTarget('abc')).toBe(null);
    expect(cfgTarget({ target: 'custom', custom: '7.77' })).toBe('7.77');
    expect(cfgTarget({ target: 'custom' })).toBe('5');
    expect(cfgTarget({ target: 'hard' })).toBe('hard');
  });

  it('speed up: window tightens each round and the first miss ends the game', () => {
    const m = getMode('speedup')!;
    const s: any = m.init({ players: P(2), cfg: {}, seed: 5, teams: false, online: false });
    // p0 always 30 ms off, p1 always 120 ms off: p1 falls outside once the window drops under 0.12 s
    const sum = run(m, s, (t) => ({ elapsedMs: (t.targetMs ?? 0) + (t.pid === 'p0' ? 30 : 120) }));
    expect(s.endedBy).toEqual(['p1']);
    expect(sum.winners).toEqual(['p0']);
    expect(s.round).toBe(11); // round 10 allows 0.12 s (116 ms at display precision), round 11 allows 98 ms
  });

  it('hot seat: seat scores by grade, callers score for the right call', () => {
    const m = getMode('hotseat')!;
    const s: any = m.init({ players: P(3), cfg: { target: 'easy', laps: '1' }, seed: 8, teams: false, online: true });
    const seatTask = m.tasks(s)[0];
    expect(seatTask.pid).toBe('p0');
    m.submit(s, seatTask.id, { elapsedMs: s.targetMs + 60 }); // late, "Very good"
    const votes = m.tasks(s);
    expect(votes.map((t) => t.kind)).toEqual(['vote', 'vote']);
    m.submit(s, votes[0].id, { choice: 1 }); // p1 says late: right
    m.submit(s, votes[1].id, { choice: 0 }); // p2 says early: wrong
    expect(s.phase).toBe('reveal');
    expect(s.points).toEqual({ p0: 2, p1: 1, p2: 0 });
    m.next(s);
    expect(m.tasks(s)[0].pid).toBe('p1');
  });

  it('party: plays every leg and adds up placing points', () => {
    const m = getMode('party')!;
    const s: any = m.init({ players: P(3), cfg: { legs: '3' }, seed: 11, teams: false, online: false });
    expect(s.legs.length).toBe(3);
    expect(new Set(s.legs.map((l: any) => l.id)).size).toBe(3);
    const sum = run(m, s, (t) => {
      const off = t.pid === 'p0' ? 5 : t.pid === 'p1' ? 300 : 600;
      if (t.kind === 'react') return { elapsedMs: 150 + off };
      if (t.kind === 'guess' || t.kind === 'stop' && t.targetMs === undefined) return { elapsedMs: 3000, guessMs: 3000 + off };
      if (t.kind === 'build') return { segmentsMs: [(t.targetMs ?? 0) / 2, (t.targetMs ?? 0) / 2 + off] };
      if (t.kind === 'vote') return { choice: t.pid === 'p0' ? 1 : 0 };
      return { elapsedMs: (t.targetMs ?? 3000) + off };
    }, 3000);
    expect(sum.phase).toBe('over');
    expect(sum.winners).toEqual(['p0']);
    expect(sum.standings[0].score).toBe('9 pts');
  });

  it('random targets do not repeat back to back, and max seconds caps them', () => {
    const m = getMode('closest')!;
    for (let seed = 1; seed < 30; seed++) {
      const s: any = m.init({ players: P(2), cfg: { target: 'easy', rounds: '5', maxs: '10' }, seed, teams: false, online: false });
      const seen: number[] = [];
      run(m, s, (t) => {
        if (seen[seen.length - 1] !== t.targetMs) seen.push(t.targetMs!);
        return { elapsedMs: t.targetMs! };
      });
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.length).toBe(5);
    }
    for (let seed = 1; seed < 30; seed++) {
      const s: any = m.init({ players: P(2), cfg: { target: 'hard', rounds: '1', maxs: '5' }, seed, teams: false, online: false });
      expect(s.targetMs).toBeLessThanOrEqual(5000);
    }
  });

  it('rounds can be set up to 20', () => {
    const m = getMode('closest')!;
    const s: any = m.init({ players: P(2), cfg: { target: 'medium', rounds: '20' }, seed: 2, teams: false, online: false });
    expect(m.summary(s).roundLabel).toBe('Round 1 of 20');
  });

  it('tic tac toe: nine different random cell times, not always 1 to 9', () => {
    const m = getMode('tictactoe')!;
    const a: any = m.init({ players: P(2), cfg: { difficulty: 'closest', cellTimes: 'hard', maxs: '15' }, seed: 5, teams: false, online: false });
    expect(new Set(a.cells).size).toBe(9);
    expect(a.cells.some((c: number) => c % 1000 !== 0)).toBe(true);
    const b: any = m.init({ players: P(2), cfg: { difficulty: 'closest', cellTimes: 'easy', maxs: '15' }, seed: 9, teams: false, online: false });
    expect(new Set(b.cells).size).toBe(9);
  });

  it('tic tac toe: exactly the same time replays the same cell', () => {
    const m = getMode('tictactoe')!;
    const s: any = m.init({ players: P(2), cfg: {}, seed: 1, teams: false, online: false });
    m.submit(s, m.tasks(s)[0].id, { cell: 4 });
    // both 0.12 s off, one early and one late: a tie to the hundredth
    for (const t of m.tasks(s)) m.submit(s, t.id, { elapsedMs: t.targetMs! + (t.pid === 'p0' ? 120 : -124) });
    expect(s.owners[4]).toBe(null);
    expect(m.summary(s).reveal!.note).toMatch(/same time/);
    m.next(s);
    const again = m.tasks(s);
    expect(again.length).toBe(2);
    expect(again[0].label).toMatch(/^Cell 5:/);
    expect(s.turn).toBe('X');
    for (const t of again) m.submit(s, t.id, { elapsedMs: t.targetMs! + (t.pid === 'p0' ? 300 : 20) });
    expect(s.owners[4]).toBe('O');
    m.next(s);
    expect(s.turn).toBe('O');
    expect(s.stage).toBe('pick');
  });

  it('tic tac toe: a dead board ends the game as a draw', () => {
    expect(checkBoard(['X', 'O', 'X', null, 'O', null, 'O', 'X', null]).winner).toBe(null);
    expect(checkBoard(['X', 'O', 'X', 'X', 'O', null, 'O', 'X', 'O']).winner).toBe('draw');
    const m = getMode('tictactoe')!;
    const s: any = m.init({ players: P(2), cfg: {}, seed: 1, teams: false, online: false });
    s.owners = ['X', 'O', 'X', 'X', 'O', null, 'O', 'X', null];
    const pick = m.tasks(s)[0];
    m.submit(s, pick.id, { cell: 8 });
    for (const t of m.tasks(s)) m.submit(s, t.id, { elapsedMs: t.targetMs! + (t.pid === 'p1' ? 5 : 300) });
    expect(s.owners[8]).toBe('O');
    expect(m.summary(s).reveal!.note).toMatch(/draw/);
    m.next(s);
    const sum = m.summary(s);
    expect(sum.phase).toBe('over');
    expect(sum.headline).toBe('Draw');
    expect(sum.winners).toEqual([]);
    expect(m.tasks(s)).toEqual([]);
  });

  it('guess the time (auto): the hidden run time from the host is the answer', () => {
    const m = getMode('guess')!;
    const s: any = m.init({ players: P(2), cfg: { how: 'auto', rounds: '1', numpad: 'on', maxs: '10' }, seed: 3, teams: false, online: true });
    const tasks = m.tasks(s);
    expect(tasks.every((t) => typeof t.runMs === 'number' && t.runMs! >= 2000 && t.runMs! <= 10000)).toBe(true);
    // a client lying about elapsed time changes nothing
    const sum = run(m, s, (t) => ({ elapsedMs: 1, guessMs: t.pid === 'p0' ? t.runMs! + 50 : t.runMs! + 900 }));
    expect(sum.winners).toEqual(['p0']);
  });

  it('guess the time (auto): one secret time, the same for everyone', () => {
    const m = getMode('guess')!;
    const on: any = m.init({ players: P(3), cfg: { how: 'auto', rounds: '2', numpad: 'on', maxs: '10' }, seed: 4, teams: false, online: true });
    const ts = m.tasks(on);
    expect(new Set(ts.map((t) => t.runMs)).size).toBe(1);
    // pass the phone: the clock runs once for the room, the others only guess
    const loc: any = m.init({ players: P(3), cfg: { how: 'auto', rounds: '1', numpad: 'on' }, seed: 4, teams: false, online: false });
    const lt = m.tasks(loc);
    expect(lt[0].runMs).toBe(loc.runMs);
    expect(lt.slice(1).every((t) => t.skipRun && t.runMs === undefined)).toBe(true);
    m.submit(loc, lt[0].id, { elapsedMs: loc.runMs, guessMs: 1000 });
    expect(m.tasks(loc).every((t) => t.skipRun)).toBe(true);
  });

  it('guess the time (turns): the presser rotates and everyone else guesses their time', () => {
    const m = getMode('guess')!;
    const s: any = m.init({ players: P(3), cfg: { how: 'turns', rounds: '1', numpad: 'on' }, seed: 2, teams: false, online: true });
    expect(s.totalRounds).toBe(3);
    const pressers: string[] = [];
    const sum = run(m, s, (t) => {
      if (t.id.endsWith(':press')) {
        pressers.push(t.pid);
        expect(t.kind).toBe('stop');
        return { elapsedMs: 4321 };
      }
      expect(t.skipRun).toBe(true);
      expect(t.pid).not.toBe(pressers[pressers.length - 1]);
      return { guessMs: 4321 + (t.pid === 'p2' ? 10 : 800) };
    });
    expect(pressers).toEqual(['p0', 'p1', 'p2']);
    expect(sum.winners).toEqual(['p2']);
  });

  it('steady beat: every press is judged against the interval', () => {
    expect(steadyPlan({ interval: '3', presses: '10' })).toEqual({ stepS: 3, presses: 10 });
    expect(steadyPlan({ interval: '5', presses: '4' })).toEqual({ stepS: 5, presses: 4 });
    expect(steadyPlan({ interval: '10', presses: '10' })).toEqual({ stepS: 10, presses: 6 }); // capped at 60 s
    // uneven presses that add up to the total still count as off
    expect(steadyError(3000, [2000, 4000]).errMs).toBe(2000);
    expect(steadyError(3000, [6500, 3000])).toEqual({ errMs: 3000, missed: 1 });
    const m = getMode('steady')!;
    const s: any = m.init({ players: P(2), cfg: { interval: '5', presses: '4', rounds: '1' }, seed: 1, teams: false, online: false });
    const t = m.tasks(s)[0];
    expect(t.kind).toBe('build');
    expect(t.segments).toBe(4);
    expect(t.stepMs).toBe(5000);
    expect(t.targetMs).toBe(20000);
    const sum = run(m, s, (tk) => ({ segmentsMs: tk.pid === 'p0' ? [5100, 4900, 5000, 5000] : [4000, 6000, 5000, 5000] }));
    expect(sum.winners).toEqual(['p0']);
    expect(s.totalErr).toEqual({ p0: 200, p1: 2000 });
  });

  it('time ladder: climb to a chosen top step', () => {
    const m = getMode('ladder')!;
    const s: any = m.init({ players: P(1), cfg: { steps: '5' }, seed: 1, teams: false, online: false });
    const targets: number[] = [];
    run(m, s, (t) => {
      targets.push(t.targetMs!);
      return { elapsedMs: t.targetMs! };
    });
    expect(targets).toEqual([1000, 2000, 3000, 4000, 5000]);
  });

  it('winner rule: least time off or most rounds won', () => {
    // p0 wins two close rounds then misses badly; p1 is steady but never closest
    const offs = [{ p0: 10, p1: 50 }, { p0: 10, p1: 50 }, { p0: 2000, p1: 50 }];
    for (const [winby, want] of [['wins', 'p0'], ['time', 'p1']] as const) {
      const m = getMode('closest')!;
      const s: any = m.init({ players: P(2), cfg: { target: '5', rounds: '3', winby }, seed: 7, teams: false, online: false });
      const sum = run(m, s, (t) => ({ elapsedMs: 5000 + (offs[s.round - 1] as Record<string, number>)[t.pid] }));
      expect(sum.winners).toEqual([want]);
    }
    for (const [winby, want] of [['wins', 'p0'], ['time', 'p1']] as const) {
      const m = getMode('ladder')!;
      const s: any = m.init({ players: P(2), cfg: { steps: '3', winby }, seed: 7, teams: false, online: false });
      const sum = run(m, s, (t) => ({ elapsedMs: t.targetMs! + (offs[s.round - 1] as Record<string, number>)[t.pid] }));
      expect(sum.winners).toEqual([want]);
    }
  });
});
