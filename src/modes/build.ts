import { fmtSec, fmtSigned, revealTier } from '../core/score';
import { baseState, START_GRACE_MS, fmtErrTotal, player, rankBy, recordErr, sortRows, standing, pickTarget, MAX_SECONDS_FIELD, roundOptions, cfgRounds, DIFFICULTY_OPTIONS, winnersOf, winByField, cfgWinBy, winByKey, winByScore, awardRound } from './common';
import type { BaseState, Mode, RevealRow, Summary } from './types';

export interface BuildCfg {
  target: string;
  /** Seconds typed by the host when target is 'custom'. */
  custom?: string;
  /** Longest random target in seconds. */
  maxs?: string;
  segments: string;
  rounds: string;
  /** 'solo': everyone builds alone. '2' or '3': tag teams, teammates relay one segment each. */
  play?: string;
  /** 'time' (default): least total time off. 'wins': most rounds won. */
  winby?: string;
}

/** Tag team names, in order. */
export const GROUPS = [
  { name: 'Team Volt', color: 'sky' },
  { name: 'Team Blaze', color: 'coral' },
  { name: 'Team Frost', color: 'teal' },
];

interface S extends BaseState {
  cfg: BuildCfg;
  segments: number;
  totalRounds: number;
  targetMs: number;
  results: Record<string, { pid: string; sumMs: number; errMs: number; miss: boolean; segs: number[] }>;
  totalErr: Record<string, number>;
  roundWins: Record<string, number>;
  revealRows: RevealRow[];
  /** Tag teams: player ids per group, the segments banked so far this round, and total error per group. */
  groups: string[][];
  groupSegs: number[][];
  groupMiss: boolean[];
  groupErr: number[];
  groupWins: Record<string, number>;
}

const isTag = (s: S) => s.groups.length > 1;
const groupOf = (s: S, pid: string) => s.groups.findIndex((g) => g.includes(pid));
const gtid = (s: S, gi: number, k: number) => `${s.round}:g${gi}:${k}`;

function startRound(s: S) {
  s.results = {};
  s.revealRows = [];
  s.groupSegs = s.groups.map(() => []);
  s.groupMiss = s.groups.map(() => false);
  s.targetMs = pickTarget(s, s.cfg, 6, 15);
  s.phase = 'play';
}

function tagTasks(s: S) {
  const out = [];
  for (let gi = 0; gi < s.groups.length; gi++) {
    const g = s.groups[gi];
    const k = s.groupSegs[gi].length;
    if (k >= s.segments) continue;
    const pid = g[k % g.length];
    out.push({
      id: gtid(s, gi, k),
      pid,
      kind: 'stop' as const,
      label: `${GROUPS[gi].name}: segment ${k + 1} of ${s.segments} · team total ${fmtSec(s.targetMs / 1000)}`,
      seeIt: false,
      maxMs: s.targetMs * 2,
      timeoutMs: s.targetMs * 2 + START_GRACE_MS + 8000,
    });
  }
  return out;
}

function tagSubmit(s: S, taskId: string, r: { elapsedMs?: number; miss?: boolean }) {
  const task = tagTasks(s).find((t) => t.id === taskId);
  if (!task) return;
  const gi = Number(taskId.split(':g')[1].split(':')[0]);
  const el = Number(r.elapsedMs);
  const seg = Number.isFinite(el) ? Math.max(0, Math.min(s.targetMs * 2, el)) : 0;
  if (r.miss || !Number.isFinite(el)) s.groupMiss[gi] = true;
  s.groupSegs[gi].push(seg);
  if (tagTasks(s).length) return;
  const errs = s.groups.map((_, i) => {
    const sum = s.groupSegs[i].reduce((a, b) => a + b, 0);
    return { pid: String(i), errMs: s.groupMiss[i] || sum >= s.targetMs * 2 ? Infinity : Math.abs(sum - s.targetMs) };
  });
  const roundWinners = awardRound(s.groupWins, errs);
  s.revealRows = sortRows(
    s.groups.map((g, i) => {
      const segs = s.groupSegs[i];
      const sum = segs.reduce((a, b) => a + b, 0);
      const miss = s.groupMiss[i] || sum >= s.targetMs * 2;
      const err = miss ? s.targetMs : Math.abs(sum - s.targetMs);
      s.groupErr[i] += err;
      for (const pid of g) recordErr(s, pid, miss ? Infinity : err);
      const first = player(s, g[0]);
      return {
        pid: first.id,
        name: `${GROUPS[i].name} (${g.map((pid) => player(s, pid).name).join(', ')})`,
        color: GROUPS[i].color,
        main: miss ? 'MISS' : fmtSigned((sum - s.targetMs) / 1000),
        sub: segs.map((x) => fmtSec(x / 1000)).join(' + ') + ` = ${fmtSec(sum / 1000)}`,
        errMs: miss ? Infinity : err,
        tier: revealTier(err / 1000, miss),
        tag: roundWinners.includes(String(i)) ? 'Round win' : undefined,
      };
    }),
  );
  s.phase = 'reveal';
}

const tid = (s: S, pid: string) => `${s.round}:${pid}`;

export const build: Mode<S, BuildCfg> = {
  id: 'build',
  title: 'Build the Time',
  blurb: 'Hit a total with several blind start-stop segments. Solo or as tag teams.',
  icon: '🧱',
  solo: true,
  local: [1, 6],
  online: [2, 8],
  teams: true,
  fields: [
    { key: 'target', label: 'Difficulty', options: DIFFICULTY_OPTIONS },
    { key: 'segments', label: 'Segments', options: ['2', '3', '4', '5'].map((v) => ({ value: v, label: v })) },
    MAX_SECONDS_FIELD,
    { key: 'rounds', label: 'Rounds', options: roundOptions() },
    winByField(),
    {
      key: 'play',
      label: 'Play as',
      options: [
        { value: 'solo', label: 'Everyone solo' },
        { value: '2', label: '2 tag teams' },
        { value: '3', label: '3 tag teams' },
      ],
    },
  ],
  defaultConfig: () => ({ target: 'easy', segments: '3', rounds: '1', play: 'solo', maxs: '15', winby: 'time' }),
  init(ctx) {
    const s = baseState('build', ctx) as S;
    s.cfg = { ...ctx.cfg };
    s.segments = Math.max(2, Math.min(5, Number(ctx.cfg.segments) || 3));
    s.totalRounds = cfgRounds(ctx.cfg.rounds, 1);
    s.results = {};
    s.totalErr = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.roundWins = Object.fromEntries(s.players.map((p) => [p.id, 0]));
    s.groupWins = {};
    // tag teams need at least two players; players are dealt round-robin in seat order
    const want = Math.min(Number(ctx.cfg.play) || 1, s.players.length);
    const chosen = (['A', 'B'] as const).map((t) => s.players.filter((p) => p.team === t).map((p) => p.id)).filter((g) => g.length);
    s.groups = ctx.teams && chosen.length === 2 ? chosen : want > 1 ? Array.from({ length: want }, (_, i) => s.players.filter((_, j) => j % want === i).map((p) => p.id)) : [];
    s.groupErr = s.groups.map(() => 0);
    startRound(s);
    return s;
  },
  tasks(s) {
    if (s.phase !== 'play') return [];
    if (isTag(s)) return tagTasks(s);
    return s.players
      .filter((p) => !s.results[tid(s, p.id)])
      .map((p) => ({
        id: tid(s, p.id),
        pid: p.id,
        kind: 'build' as const,
        label: `Build ${fmtSec(s.targetMs / 1000)} in ${s.segments} segments`,
        targetMs: s.targetMs,
        seeIt: false,
        segments: s.segments,
        maxMs: s.targetMs * 2,
        timeoutMs: s.targetMs * 2 + 10000 * s.segments + START_GRACE_MS,
      }));
  },
  submit(s, taskId, r) {
    if (isTag(s)) return tagSubmit(s, taskId, r);
    const task = build.tasks(s).find((t) => t.id === taskId);
    if (!task) return;
    const segs = Array.isArray(r.segmentsMs) ? r.segmentsMs.slice(0, s.segments).map((x) => Math.max(0, Math.min(s.targetMs * 2, Number(x) || 0))) : [];
    const sum = segs.reduce((a, b) => a + b, 0);
    const miss = !!r.miss || segs.length !== s.segments || sum >= s.targetMs * 2;
    const err = miss ? s.targetMs : Math.abs(sum - s.targetMs);
    s.results[taskId] = { pid: task.pid, sumMs: sum, errMs: err, miss, segs };
    s.totalErr[task.pid] += err;
    recordErr(s, task.pid, miss ? Infinity : err);
    if (build.tasks(s).length) return;
    const roundWinners = awardRound(s.roundWins, s.players.map((p) => {
      const res = s.results[tid(s, p.id)];
      return { pid: p.id, errMs: res.miss ? Infinity : res.errMs };
    }));
    s.revealRows = sortRows(
      s.players.map((p) => {
        const res = s.results[tid(s, p.id)];
        const pl = player(s, p.id);
        return {
          pid: p.id,
          name: pl.name,
          color: pl.color,
          main: res.miss ? 'MISS' : fmtSigned((res.sumMs - s.targetMs) / 1000),
          sub: res.segs.map((x) => fmtSec(x / 1000)).join(' + ') + ` = ${fmtSec(res.sumMs / 1000)}`,
          errMs: res.miss ? Infinity : res.errMs,
          tier: revealTier(res.errMs / 1000, res.miss),
          tag: roundWinners.includes(p.id) ? 'Round win' : undefined,
        };
      }),
    );
    s.phase = 'reveal';
  },
  next(s) {
    if (s.phase !== 'reveal') return;
    if (s.round >= s.totalRounds) {
      s.phase = 'over';
      return;
    }
    s.round++;
    startRound(s);
  },
  summary(s): Summary {
    const by = cfgWinBy(s.cfg.winby, 'time');
    if (isTag(s)) {
      const gw = (pid: string) => s.groupWins[String(groupOf(s, pid))] ?? 0;
      const rows = rankBy(s.players, (p) => winByKey(by, gw(p.id), s.groupErr[groupOf(s, p.id)]));
      return {
        modeId: 'build',
        title: 'Build the Time · Tag teams',
        roundLabel: `Round ${s.round} of ${s.totalRounds}`,
        info: `Team total ${fmtSec(s.targetMs / 1000)} · ${s.segments} segments, teammates take turns`,
        phase: s.phase,
        reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows } : undefined,
        standings: rows.map((r) => ({
          ...(() => {
            const w = winByScore(by, gw(r.id), fmtErrTotal(s.groupErr[groupOf(s, r.id)]));
            return standing(s, r.id, w.score, { sub: `${GROUPS[groupOf(s, r.id)].name} · ${w.sub}` });
          })(),
          rank: r.rank,
        })),
        winners: s.phase === 'over' ? winnersOf(rows) : [],
        errStats: s.errStats,
      };
    }
    const rows = rankBy(s.players, (p) => winByKey(by, s.roundWins[p.id], s.totalErr[p.id]));
    return {
      modeId: 'build',
      title: 'Build the Time',
      roundLabel: `Round ${s.round} of ${s.totalRounds}`,
      info: `Total ${fmtSec(s.targetMs / 1000)} · ${s.segments} segments`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round}`, rows: s.revealRows } : undefined,
      standings: rows.map((r) => {
        const w = winByScore(by, s.roundWins[r.id], fmtErrTotal(s.totalErr[r.id]), s.players.length > 1);
        return { ...standing(s, r.id, w.score, { sub: w.sub }), rank: r.rank };
      }),
      winners: s.phase === 'over' ? winnersOf(rows) : [],
      errStats: s.errStats,
    };
  },
};
