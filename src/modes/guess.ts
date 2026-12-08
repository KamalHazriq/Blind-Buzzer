import { fmtSec, fmtSigned, revealTier } from '../core/score';
import { baseState, cfgMax, cfgRounds, START_GRACE_MS, MAX_SECONDS_FIELD, player, rand, rankBy, recordErr, roundOptions, sortRows, standing, winnersOf, winByField, cfgWinBy, winByKey, winByScore, awardRound } from './common';
import type { BaseState, Mode, RevealRow, Summary, Task } from './types';

export interface GuessCfg {
  rounds: string;
  numpad: string; // 'on' | 'off' (host can disable online)
  /**
   * 'auto': one secret time per round, the same for everyone; the clock stops itself.
   * 'turns': players take turns pressing start and stop; everyone else guesses that time.
   * 'self': each player stops their own clock, then guesses it.
   */
  how?: string;
  maxs?: string;
  /** 'time' (default): lowest average time off. 'wins': most rounds won. */
  winby?: string;
}

const MAX_MS = 20000;

interface S extends BaseState {
  cfg: GuessCfg;
  how: 'auto' | 'turns' | 'self';
  totalRounds: number;
  results: Record<string, { pid: string; actualMs: number; guessMs: number; errMs: number }>;
  totalErr: Record<string, number>;
  guesses: Record<string, number>;
  roundWins: Record<string, number>;
  revealRows: RevealRow[];
  revealNote?: string;
  /** Auto: this round's secret time, the same for everyone. */
  runMs: number;
  /** Turns: who presses this round, and the time they ran (null until they stop). */
  presserIdx: number;
  pressed: number | null;
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;
const pressId = (s: S) => `${s.round}:press`;
const maxMsOf = (s: S) => (s.how === 'self' ? MAX_MS : cfgMax(s.cfg, 12) * 1000);
const presser = (s: S) => s.players[s.presserIdx % s.players.length].id;

/** A secret time in hundredths, 2 s up to max seconds. */
function rollRun(s: S) {
  const maxS = cfgMax(s.cfg, 12);
  const minS = Math.min(2, maxS - 1);
  s.runMs = Math.round((minS + rand(s) * (maxS - minS)) * 100) * 10;
}

const avgErr = (s: S, pid: string) => (s.guesses[pid] ? s.totalErr[pid] / s.guesses[pid] : Infinity);

export const guess: Mode<S, GuessCfg> = {
  id: 'guess',
  title: 'Guess the Time',
  blurb: 'A clock runs blind for a secret time. Everyone guesses how long it ran.',
  icon: '🤔',
  solo: true,
  local: [1, 6],
  online: [2, 8],
  teams: false,
  fields: [
    {
      key: 'how',
      label: 'Who stops the clock',
      options: [
        { value: 'auto', label: 'It stops by itself (same time for all)' },
        { value: 'turns', label: 'Take turns pressing' },
        { value: 'self', label: 'Everyone stops their own' },
      ],
    },
    MAX_SECONDS_FIELD,
    { key: 'rounds', label: 'Rounds', options: roundOptions() },
    winByField(),
    { key: 'numpad', label: 'Number pad', onlineOnly: true, options: [{ value: 'on', label: 'Allowed' }, { value: 'off', label: 'Slider only' }] },
  ],
  defaultConfig: () => ({ how: 'auto', rounds: '3', numpad: 'on', maxs: '10', winby: 'time' }),
  init(ctx) {
    const s = baseState('guess', ctx) as S;
    s.cfg = { ...ctx.cfg };
    const how = ctx.cfg.how === 'auto' || ctx.cfg.how === 'turns' ? ctx.cfg.how : 'self';
    // taking turns needs someone to guess
    s.how = how === 'turns' && s.players.length < 2 ? 'auto' : how;
    s.totalRounds = cfgRounds(ctx.cfg.rounds, 3);
    // everyone presses at least once
    if (s.how === 'turns') s.totalRounds = Math.max(s.totalRounds, s.players.length);
    s.results = {};
    s.totalErr = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.guesses = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.roundWins = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.revealRows = [];
    s.presserIdx = 0;
    s.pressed = null;
    rollRun(s);
    return s;
  },
  tasks(s): Task[] {
    if (s.phase !== 'play') return [];
    const maxMs = maxMsOf(s);
    const timeoutMs = maxMs + 30000 + START_GRACE_MS;
    if (s.how === 'turns' && s.pressed === null) {
      return [{
        id: pressId(s), pid: presser(s), kind: 'stop', seeIt: false, maxMs, timeoutMs,
        label: 'Your turn to press. Start, then stop whenever you like. The others guess',
      }];
    }
    const guessers = s.how === 'turns' ? s.players.filter((p) => p.id !== presser(s)) : s.players;
    const anyDone = Object.keys(s.results).length > 0;
    return guessers
      .filter((p) => !s.results[tid(s, p.id)])
      .map((p, i): Task => {
        const base: Task = {
          id: tid(s, p.id), pid: p.id, kind: 'guess', seeIt: false, maxMs, timeoutMs,
          label: 'Stop whenever you like, then guess the time',
          allowNumpad: !s.online || s.cfg.numpad !== 'off',
        };
        if (s.how === 'self') return base;
        if (s.how === 'turns') return { ...base, skipRun: true, label: `How long did ${player(s, presser(s)).name} run the clock?` };
        // auto: online each device runs the same secret time; pass the phone runs it once for the room
        if (s.online) return { ...base, runMs: s.runMs, label: 'Same secret time for everyone. It stops by itself' };
        if (anyDone || i > 0) return { ...base, skipRun: true, label: 'You heard it run. How long was it?' };
        return { ...base, runMs: s.runMs, label: s.players.length > 1 ? 'Everyone watch and listen. It stops by itself' : 'It stops by itself. Guess how long it ran' };
      });
  },
  submit(s, taskId, r) {
    const task = guess.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const cap = task.maxMs;
    if (task.id === pressId(s)) {
      const el = typeof r.elapsedMs === 'number' && Number.isFinite(r.elapsedMs) ? r.elapsedMs : cap;
      s.pressed = Math.round(Math.max(0, Math.min(cap, el)));
      return;
    }
    const miss = !!r.miss && s.how === 'self' || typeof r.guessMs !== 'number' || (s.how === 'self' && typeof r.elapsedMs !== 'number');
    // shared modes: the host's own time is the answer, not what the client reports
    const actual = s.how === 'auto' ? s.runMs : s.how === 'turns' ? s.pressed! : miss ? cap : Math.min(cap, r.elapsedMs!);
    const g = miss ? 0 : Math.max(0, Math.min(cap, r.guessMs!));
    const err = miss ? cap : Math.abs(g - actual);
    s.results[taskId] = { pid: task.pid, actualMs: actual, guessMs: g, errMs: err };
    s.totalErr[task.pid] += err;
    s.guesses[task.pid] += 1;
    recordErr(s, task.pid, miss ? Infinity : err);
    if (guess.tasks(s).length) return;
    const roundWinners = awardRound(s.roundWins, Object.values(s.results).map((x) => ({ pid: x.pid, errMs: x.errMs })));
    const rows: RevealRow[] = [];
    for (const p of s.players) {
      const res = s.results[tid(s, p.id)];
      const pl = player(s, p.id);
      if (!res) {
        if (s.how === 'turns' && p.id === presser(s)) {
          rows.push({ pid: p.id, name: pl.name, color: pl.color, main: 'Pressed', sub: `ran ${fmtSec((s.pressed ?? 0) / 1000)}` });
        }
        continue;
      }
      rows.push({
        pid: p.id,
        name: pl.name,
        color: pl.color,
        main: fmtSigned((res.guessMs - res.actualMs) / 1000),
        sub: s.how === 'self' ? `ran ${fmtSec(res.actualMs / 1000)} · guessed ${fmtSec(res.guessMs / 1000)}` : `guessed ${fmtSec(res.guessMs / 1000)}`,
        errMs: res.errMs,
        tier: revealTier(res.errMs / 1000),
        tag: roundWinners.includes(p.id) ? 'Round win' : undefined,
      });
    }
    s.revealRows = sortRows(rows);
    s.revealNote = s.how === 'auto' ? `The secret time was ${fmtSec(s.runMs / 1000)} s`
      : s.how === 'turns' ? `${player(s, presser(s)).name} ran it for ${fmtSec((s.pressed ?? 0) / 1000)} s`
      : undefined;
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.round >= s.totalRounds) {
      s.phase = 'over';
      return;
    }
    s.round++;
    rollRun(s);
    s.presserIdx++;
    s.pressed = null;
    s.results = {};
    s.revealRows = [];
    s.revealNote = undefined;
    s.phase = 'play';
  },
  summary(s): Summary {
    const by = cfgWinBy(s.cfg.winby, 'time');
    const rows = rankBy(s.players, (p) => winByKey(by, s.roundWins[p.id] ?? 0, avgErr(s, p.id)));
    const info = s.how === 'turns' && s.phase === 'play' ? `${player(s, presser(s)).name} presses` : s.how === 'auto' ? 'Same secret time for everyone' : undefined;
    return {
      modeId: 'guess',
      title: 'Guess the Time',
      roundLabel: `Round ${s.round} of ${s.totalRounds}`,
      info,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => {
        const a = avgErr(s, r.id);
        const off = Number.isFinite(a) ? `${fmtSec(a / 1000)} s off` : '-';
        const w = winByScore(by, s.roundWins[r.id] ?? 0, off, s.players.length > 1);
        const avgNote = `average of ${s.guesses[r.id]} guesses`;
        return { ...standing(s, r.id, w.score, { sub: by === 'wins' ? `${off} avg` : [w.sub, avgNote].filter(Boolean).join(' · ') }), rank: r.rank };
      }),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      errStats: s.errStats,
    };
  },
};
