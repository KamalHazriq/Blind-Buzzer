import { fmtSec } from '../core/score';
import { baseState, cs, evalStop, player, randShuffle, recordErr, stopRow, stopTask, type StopEval } from './common';
import type { BaseState, Mode, RevealRow, Summary, Task } from './types';

export interface TttCfg {
  difficulty: 'closest' | 'easy' | 'normal' | 'hard';
  /** Online without teams: the two players picked by the host (player ids). */
  x?: string;
  o?: string;
}

type Side = 'X' | 'O';
const TOL: Record<string, number> = { easy: 500, normal: 300, hard: 150 };
const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

interface S extends BaseState {
  cfg: TttCfg;
  cells: number[];
  owners: (Side | null)[];
  turn: Side;
  stage: 'pick' | 'attempt';
  picked: number;
  sides: Record<Side, string[]>;
  rot: Record<Side, number>;
  attempters: Partial<Record<Side, string>>;
  results: Record<string, StopEval & { pid: string }>;
  winner: Side | 'draw' | null;
  line?: number[];
  revealRows: RevealRow[];
  revealNote?: string;
}

const other = (x: Side): Side => (x === 'X' ? 'O' : 'X');
const current = (s: S, side: Side) => s.sides[side][s.rot[side] % s.sides[side].length];
const sideOf = (s: S, pid: string): Side | null => (s.sides.X.includes(pid) ? 'X' : s.sides.O.includes(pid) ? 'O' : null);

export function checkBoard(owners: (Side | null)[]): { winner: Side | 'draw' | null; line?: number[] } {
  for (const l of LINES) {
    const [a, b, c] = l;
    if (owners[a] && owners[a] === owners[b] && owners[a] === owners[c]) return { winner: owners[a], line: l };
  }
  return { winner: owners.every(Boolean) ? 'draw' : null };
}

export const tictactoe: Mode<S, TttCfg> = {
  id: 'tictactoe',
  title: 'Tic Tac Toe',
  blurb: 'Claim a cell by hitting its time. Three in a row wins.',
  icon: '⌗',
  solo: false,
  local: [2, 2],
  online: [2, 8],
  activeMax: 2,
  teams: true,
  fields: [
    {
      key: 'difficulty',
      label: 'Difficulty',
      options: [
        { value: 'closest', label: 'Closest wins' },
        { value: 'easy', label: 'Easy ±0.50' },
        { value: 'normal', label: 'Normal ±0.30' },
        { value: 'hard', label: 'Hard ±0.15' },
      ],
    },
  ],
  defaultConfig: () => ({ difficulty: 'closest' }),
  init(ctx) {
    const s = baseState('tictactoe', ctx) as S;
    s.cfg = { ...ctx.cfg };
    if (s.teams) {
      s.sides = { X: s.players.filter((p) => p.team === 'A').map((p) => p.id), O: s.players.filter((p) => p.team === 'B').map((p) => p.id) };
    } else {
      const ids = s.players.map((p) => p.id);
      const x = ctx.cfg.x && ids.includes(ctx.cfg.x) ? ctx.cfg.x : ids[0];
      const o = ctx.cfg.o && ids.includes(ctx.cfg.o) && ctx.cfg.o !== x ? ctx.cfg.o : ids.find((id) => id !== x)!;
      s.sides = { X: [x], O: [o] };
      s.players = s.players.filter((p) => p.id === x || p.id === o);
    }
    s.cells = randShuffle(s, [1, 2, 3, 4, 5, 6, 7, 8, 9]).map((n) => n * 1000);
    s.owners = Array(9).fill(null);
    s.turn = 'X';
    s.stage = 'pick';
    s.picked = -1;
    s.rot = { X: 0, O: 0 };
    s.attempters = {};
    s.results = {};
    s.winner = null;
    s.revealRows = [];
    return s;
  },
  tasks(s): Task[] {
    if (s.phase !== 'play') return [];
    if (s.stage === 'pick') {
      const pid = current(s, s.turn);
      return [{
        id: `${s.round}:pick`, pid, kind: 'pick', label: 'Pick a cell', seeIt: false, maxMs: 0,
        timeoutMs: 30000, cells: s.owners.map((o, i) => (o ? -1 : i)).filter((i) => i >= 0),
      }];
    }
    const target = s.cells[s.picked];
    return (Object.entries(s.attempters) as [Side, string][])
      .map(([side, pid]) => stopTask(`${s.round}:${side}`, pid, target, `Cell ${s.picked + 1}: stop at ${fmtSec(target / 1000)}`))
      .filter((t) => !s.results[t.id]);
  },
  drop(s, pid) {
    // a team with nobody left forfeits
    for (const side of ['X', 'O'] as Side[]) {
      const left = s.sides[side].filter((id) => !s.dropped[id] && id !== pid);
      if (!left.length && s.phase !== 'over') {
        s.winner = other(side);
        s.phase = 'over';
      }
    }
  },
  submit(s, taskId, r) {
    const task = tictactoe.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    if (task.kind === 'pick') {
      const cell = typeof r.cell === 'number' && task.cells!.includes(r.cell) ? r.cell : task.cells![0];
      s.picked = cell;
      s.stage = 'attempt';
      s.attempters = { [s.turn]: current(s, s.turn) };
      if (s.cfg.difficulty === 'closest') s.attempters[other(s.turn)] = current(s, other(s.turn));
      return;
    }
    const ev = evalStop(s.cells[s.picked], r);
    s.results[taskId] = { ...ev, pid: task.pid };
    recordErr(s, task.pid, ev.errMs);
    if (tictactoe.tasks(s).length) return;

    const mine = s.results[`${s.round}:${s.turn}`];
    let claimer: Side | null = null;
    const rows: RevealRow[] = [];
    if (s.cfg.difficulty === 'closest') {
      const theirs = s.results[`${s.round}:${other(s.turn)}`];
      claimer = cs(theirs.errMs) < cs(mine.errMs) ? other(s.turn) : s.turn;
      if (!Number.isFinite(mine.errMs) && !Number.isFinite(theirs.errMs)) claimer = null;
      rows.push(stopRow(s, mine.pid, mine, claimer === s.turn ? 'Claims cell' : undefined));
      rows.push(stopRow(s, theirs.pid, theirs, claimer === other(s.turn) ? 'Steals cell' : undefined));
    } else {
      const ok = mine.errMs <= TOL[s.cfg.difficulty];
      claimer = ok ? s.turn : null;
      rows.push(stopRow(s, mine.pid, mine, ok ? 'Claims cell' : 'Missed'));
    }
    if (claimer) s.owners[s.picked] = claimer;
    for (const side of Object.keys(s.attempters) as Side[]) s.rot[side]++;
    const res = checkBoard(s.owners);
    s.winner = res.winner;
    s.line = res.line;
    s.revealRows = rows.sort((a, b) => (a.errMs ?? Infinity) - (b.errMs ?? Infinity));
    s.revealNote = claimer
      ? `${claimer} takes cell ${s.picked + 1}`
      : `Cell ${s.picked + 1} stays free (tolerance ±${fmtSec((TOL[s.cfg.difficulty] ?? 0) / 1000)})`;
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.winner) {
      s.phase = 'over';
      return;
    }
    s.round++;
    s.turn = other(s.turn);
    s.stage = 'pick';
    s.picked = -1;
    s.attempters = {};
    s.results = {};
    s.revealRows = [];
    s.phase = 'play';
  },
  summary(s): Summary {
    const names = (side: Side) => s.sides[side].map((id) => player(s, id).name).join(', ');
    const winSide = s.winner === 'X' || s.winner === 'O' ? s.winner : null;
    const standings = (['X', 'O'] as Side[]).flatMap((side) =>
      s.sides[side].map((pid) => {
        const p = player(s, pid);
        return {
          pid, name: p.name, color: p.color, team: p.team,
          score: side, sub: `${s.owners.filter((o) => o === side).length} cells`,
          rank: winSide ? (side === winSide ? 1 : 2) : 1,
        };
      }),
    );
    return {
      modeId: 'tictactoe',
      title: 'Tic Tac Toe',
      roundLabel: `Turn ${s.round}`,
      info: s.phase === 'play' ? `${s.turn} to ${s.stage === 'pick' ? 'pick' : 'attempt'}: ${player(s, current(s, s.turn)).name}` : undefined,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Turn ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings,
      winners: s.phase === 'over' && winSide ? s.sides[winSide] : [],
      winnerTeam: s.teams && s.phase === 'over' ? (winSide === 'X' ? 'A' : winSide === 'O' ? 'B' : null) : undefined,
      headline: s.phase === 'over' && s.winner === 'draw' ? 'Draw' : undefined,
      board: {
        cells: s.cells.map((t, i) => ({ target: t / 1000, owner: s.owners[i] })),
        turn: s.turn,
        x: names('X'),
        o: names('O'),
        line: s.line,
        pickedCell: s.picked >= 0 ? s.picked : undefined,
        difficulty: s.cfg.difficulty,
      },
      errStats: s.errStats,
    };
  },
};

export { sideOf as tttSideOf };
