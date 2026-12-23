import { fmtSec } from '../core/score';
import { baseState, cfgMax, cs, evalStop, MAX_SECONDS_FIELD, pickTarget, player, recordErr, stopRow, stopTask, type StopEval } from './common';
import type { BaseState, Mode, RevealRow, Summary, Task } from './types';

export interface TttCfg {
  /** Always 'closest': both players attempt the picked cell and the closer one takes it. */
  difficulty?: 'closest';
  /** Cell times: easy whole seconds, medium tenths, hard hundredths. */
  cellTimes?: string;
  maxs?: string;
  /** Online without teams: the two players picked by the host (player ids). */
  x?: string;
  o?: string;
}

type Side = 'X' | 'O';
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
  /** Both stopped at exactly the same time (to the hundredth): the same two replay the same cell. */
  redo?: boolean;
}

const other = (x: Side): Side => (x === 'X' ? 'O' : 'X');
const current = (s: S, side: Side) => s.sides[side][s.rot[side] % s.sides[side].length];
const sideOf = (s: S, pid: string): Side | null => (s.sides.X.includes(pid) ? 'X' : s.sides.O.includes(pid) ? 'O' : null);

export function checkBoard(owners: (Side | null)[]): { winner: Side | 'draw' | null; line?: number[] } {
  for (const l of LINES) {
    const [a, b, c] = l;
    if (owners[a] && owners[a] === owners[b] && owners[a] === owners[c]) return { winner: owners[a], line: l };
  }
  return { winner: owners.every(Boolean) || !canWin(owners, 'X') && !canWin(owners, 'O') ? 'draw' : null };
}

/** Can this side still make three in a row? */
const canWin = (owners: (Side | null)[], side: Side) => LINES.some((l) => l.every((i) => owners[i] !== other(side)));

/** Nine different random cell times. */
function cellTimes(s: S): number[] {
  const kind = s.cfg.cellTimes ?? 'easy';
  const maxS = cfgMax(s.cfg, 15);
  // easy needs nine whole seconds to choose from
  const cfg = { target: kind === 'easy' && maxS < 10 ? 'medium' : kind, maxs: String(maxS) };
  const out: number[] = [];
  for (let guard = 0; out.length < 9 && guard < 200; guard++) {
    const v = pickTarget(s, cfg, 1, 15);
    if (!out.includes(v) || guard > 150) out.push(v);
  }
  return out;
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
      key: 'cellTimes',
      label: 'Cell times',
      options: [
        { value: 'easy', label: 'Whole seconds' },
        { value: 'medium', label: 'Tenths' },
        { value: 'hard', label: 'Hundredths' },
      ],
    },
    MAX_SECONDS_FIELD,
  ],
  defaultConfig: () => ({ cellTimes: 'easy', maxs: '15' }),
  init(ctx) {
    const s = baseState('tictactoe', ctx) as S;
    // closest always wins; older saved setups may still carry a tolerance difficulty
    s.cfg = { ...ctx.cfg, difficulty: 'closest' };
    if (s.teams) {
      s.sides = { X: s.players.filter((p) => p.team === 'A').map((p) => p.id), O: s.players.filter((p) => p.team === 'B').map((p) => p.id) };
    } else {
      const ids = s.players.map((p) => p.id);
      const x = ctx.cfg.x && ids.includes(ctx.cfg.x) ? ctx.cfg.x : ids[0];
      const o = ctx.cfg.o && ids.includes(ctx.cfg.o) && ctx.cfg.o !== x ? ctx.cfg.o : ids.find((id) => id !== x)!;
      s.sides = { X: [x], O: [o] };
      s.players = s.players.filter((p) => p.id === x || p.id === o);
    }
    s.cells = cellTimes(s);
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
    const label = `Cell ${s.picked + 1}: stop at ${fmtSec(target / 1000)}`;
    return (Object.entries(s.attempters) as [Side, string][])
      .map(([side, pid]) => stopTask(`${s.round}:${side}`, pid, target, label))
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
      s.attempters = { [s.turn]: current(s, s.turn), [other(s.turn)]: current(s, other(s.turn)) };
      return;
    }
    const ev = evalStop(task.targetMs!, r);
    s.results[taskId] = { ...ev, pid: task.pid };
    recordErr(s, task.pid, ev.errMs);
    if (tictactoe.tasks(s).length) return;

    const mine = s.results[`${s.round}:${s.turn}`];
    const theirs = s.results[`${s.round}:${other(s.turn)}`];
    const tie = Number.isFinite(mine.errMs) && cs(mine.errMs) === cs(theirs.errMs);
    let claimer: Side | null = cs(theirs.errMs) < cs(mine.errMs) ? other(s.turn) : s.turn;
    if (tie || (!Number.isFinite(mine.errMs) && !Number.isFinite(theirs.errMs))) claimer = null;
    const rows: RevealRow[] = [
      stopRow(s, mine.pid, mine, tie ? 'Tie' : claimer === s.turn ? 'Claims cell' : undefined),
      stopRow(s, theirs.pid, theirs, tie ? 'Tie' : claimer === other(s.turn) ? 'Steals cell' : undefined),
    ];
    if (tie) {
      // exactly level: nobody takes it, the same two go again on the same cell
      s.redo = true;
      s.revealRows = rows;
      s.revealNote = `Exactly the same time! Cell ${s.picked + 1} again`;
      s.phase = 'reveal';
      return;
    }
    if (claimer) s.owners[s.picked] = claimer;
    for (const side of Object.keys(s.attempters) as Side[]) s.rot[side]++;
    const res = checkBoard(s.owners);
    // a board nobody can win ends as a draw
    s.winner = res.winner;
    s.line = res.line;
    s.revealRows = rows.sort((a, b) => (a.errMs ?? Infinity) - (b.errMs ?? Infinity));
    s.revealNote = claimer ? `${claimer} takes cell ${s.picked + 1}` : `Both missed. Cell ${s.picked + 1} stays free`;
    if (res.winner === 'draw') s.revealNote += '. Nobody can make a line now: it is a draw';
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.winner) {
      s.phase = 'over';
      return;
    }
    s.round++;
    s.results = {};
    s.revealRows = [];
    s.phase = 'play';
    if (s.redo) {
      s.redo = false;
      s.stage = 'attempt';
      return;
    }
    s.turn = other(s.turn);
    s.stage = 'pick';
    s.picked = -1;
    s.attempters = {};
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
      info: s.phase !== 'play' ? undefined
        : `${s.turn} to ${s.stage === 'pick' ? 'pick' : 'attempt'}: ${player(s, current(s, s.turn)).name}`,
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
        difficulty: 'closest',
      },
      errStats: s.errStats,
    };
  },
};

export { sideOf as tttSideOf };
