/**
 * Party: a playlist of short legs in different modes. Each leg's placing earns party points
 * (last place 1 point, each place above one more). Most points after the last leg wins.
 */
import { baseState, rand, randShuffle, rankBy, standing, winnersOf } from './common';
import type { BaseState, Mode, ModeId, PlayContext, RevealRow, Summary, Task, TaskResult } from './types';

export interface PartyCfg {
  legs: string;
}

/** Modes a party can include, with short settings for each. */
const POOL: { id: ModeId; cfg: Record<string, string> }[] = [
  { id: 'closest', cfg: { target: 'medium', rounds: '1' } },
  { id: 'reaction', cfg: { rounds: '3', start: 'together' } },
  // players take turns pressing; everyone else guesses the same time
  { id: 'guess', cfg: { how: 'turns', rounds: '1', numpad: 'on', maxs: '10' } },
  { id: 'build', cfg: { target: 'easy', segments: '2', rounds: '1', play: 'solo' } },
  { id: 'speedup', cfg: {} },
  { id: 'hotseat', cfg: { target: 'medium', laps: '1' } },
  { id: 'knockout', cfg: { target: 'easy' } },
];

interface S extends BaseState {
  legs: { id: ModeId; cfg: Record<string, string> }[];
  leg: number;
  sub: BaseState;
  legDone: boolean;
  totals: Record<string, number>;
  lastLeg: Record<string, number>;
  revealRows: RevealRow[];
  pastErr: Record<string, { sum: number; n: number }>;
}

// set by modes/index.ts to avoid an import cycle
let lookup: (id: ModeId) => Mode | undefined = () => undefined;
let fitsFn: (m: Mode, ctx: PlayContext, n: number) => { ok: boolean } = () => ({ ok: false });
export function wireParty(get: typeof lookup, fits: typeof fitsFn) {
  lookup = get;
  fitsFn = fits;
}

const subMode = (s: S) => lookup(s.legs[s.leg].id)!;
const prefix = (s: S) => `${s.leg}.`;

function startLeg(s: S) {
  const { id, cfg } = s.legs[s.leg];
  const m = lookup(id)!;
  s.sub = m.init({ players: s.players, cfg: { ...m.defaultConfig(), ...cfg }, seed: Math.floor(rand(s) * 2 ** 31), teams: false, online: s.online });
  for (const pid of Object.keys(s.dropped)) {
    s.sub.dropped[pid] = true;
    m.drop?.(s.sub, pid);
  }
  s.legDone = false;
  sync(s);
}

function sync(s: S) {
  s.round = s.leg * 100 + s.sub.round;
  if (s.sub.phase !== 'over') {
    s.phase = s.sub.phase;
    return;
  }
  // leg over: hand out placing points
  const sum = subMode(s).summary(s.sub);
  const n = s.players.length;
  s.lastLeg = {};
  for (const r of sum.standings) {
    const pts = n - r.rank + 1;
    s.lastLeg[r.pid] = pts;
    s.totals[r.pid] = (s.totals[r.pid] ?? 0) + pts;
  }
  for (const [pid, e] of Object.entries(sum.errStats)) {
    const p = (s.pastErr[pid] ??= { sum: 0, n: 0 });
    p.sum += e.sum;
    p.n += e.n;
  }
  s.revealRows = sum.standings.map((r) => ({
    pid: r.pid,
    name: r.name,
    color: r.color,
    main: `+${s.lastLeg[r.pid]}`,
    sub: `${ordinal(r.rank)} in ${subMode(s).title} · ${r.score}`,
    tier: r.rank === 1 ? 'perfect' : r.rank === 2 ? 'great' : 'good',
    tag: r.rank === 1 ? 'Leg win' : undefined,
  }));
  s.legDone = true;
  s.phase = 'reveal';
}

const ordinal = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;

export const party: Mode<S, PartyCfg> = {
  id: 'party',
  title: 'Party Mode',
  blurb: 'A playlist of quick rounds in different modes. One overall score.',
  icon: '🎉',
  solo: true,
  local: [1, 6],
  online: [1, 8],
  teams: false,
  fields: [{ key: 'legs', label: 'Modes in the playlist', options: ['3', '4', '5'].map((v) => ({ value: v, label: v })) }],
  defaultConfig: () => ({ legs: '4' }),
  init(ctx) {
    const s = baseState('party', ctx) as S;
    const n = s.players.length;
    const where: PlayContext = ctx.online ? 'online' : n === 1 ? 'solo' : 'local';
    const pool = POOL.filter((x) => {
      const m = lookup(x.id);
      return m && fitsFn(m, where, n).ok;
    });
    const want = Math.max(2, Math.min(5, Number(ctx.cfg.legs) || 4));
    s.legs = randShuffle(s, pool).slice(0, Math.min(want, pool.length));
    s.leg = 0;
    s.totals = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.lastLeg = {};
    s.revealRows = [];
    s.pastErr = {};
    startLeg(s);
    return s;
  },
  tasks(s): Task[] {
    if (s.phase !== 'play' || s.legDone) return [];
    return subMode(s).tasks(s.sub).map((t) => ({ ...t, id: prefix(s) + t.id }));
  },
  submit(s, taskId: string, r: TaskResult) {
    if (s.legDone || !taskId.startsWith(prefix(s))) return;
    subMode(s).submit(s.sub, taskId.slice(prefix(s).length), r);
    sync(s);
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (!s.legDone) {
      subMode(s).next(s.sub);
      sync(s);
      return;
    }
    if (s.leg + 1 >= s.legs.length) {
      s.phase = 'over';
      return;
    }
    s.leg++;
    startLeg(s);
  },
  drop(s, pid) {
    s.sub.dropped[pid] = true;
    subMode(s).drop?.(s.sub, pid);
  },
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => -s.totals[p.id]);
    const legTitle = `Leg ${s.leg + 1} of ${s.legs.length}`;
    const standings = rows.map((r) => ({ ...standing(s, r.id, `${s.totals[r.id]} pts`), rank: r.rank }));
    const errStats: Record<string, { sum: number; n: number }> = {};
    for (const src of [s.pastErr, s.legDone ? {} : subMode(s).summary(s.sub).errStats])
      for (const [pid, e] of Object.entries(src)) {
        const o = (errStats[pid] ??= { sum: 0, n: 0 });
        o.sum += e.sum;
        o.n += e.n;
      }
    if (s.legDone || s.phase === 'over') {
      const nextLeg = s.legs[s.leg + 1];
      return {
        modeId: 'party',
        title: 'Party Mode',
        roundLabel: legTitle,
        info: s.phase === 'over' ? 'Final scores' : nextLeg ? `Next up: ${lookup(nextLeg.id)?.title}` : 'Last leg done',
        phase: s.phase,
        reveal: { title: `${subMode(s).title} done`, rows: s.revealRows, note: 'Placing points: last place 1, each place above +1' },
        standings,
        winners: s.phase === 'over' ? winnersOf(rows) : [],
        errStats,
      };
    }
    const sub = subMode(s).summary(s.sub);
    const subScore = Object.fromEntries(sub.standings.map((r) => [r.pid, r.score]));
    return {
      ...sub,
      modeId: 'party',
      title: `Party · ${sub.title}`,
      roundLabel: `${legTitle} · ${sub.roundLabel}`,
      standings: standings.map((r) => ({ ...r, sub: subScore[r.pid] ? `this leg: ${subScore[r.pid]}` : undefined })),
      teamStandings: undefined,
      winners: [],
      winnerTeam: undefined,
      errStats,
    };
  },
};
