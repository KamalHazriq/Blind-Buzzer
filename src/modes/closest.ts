import { fmtSec } from '../core/score';
import { fmtErrTotal, rankBy, standing, pickTarget, MAX_SECONDS_FIELD, roundOptions, cfgRounds, DIFFICULTY_OPTIONS, winnersOf, winByField, cfgWinBy, winByKey, winByScore } from './common';
import { trInit, trNext, trSubmit, trTasks, type TRState } from './targetRounds';
import type { Mode, Summary, TeamId } from './types';

export interface ClosestCfg {
  target: string;
  /** Seconds typed by the host when target is 'custom'. */
  custom?: string;
  /** Longest random target in seconds. */
  maxs?: string;
  rounds: string;
  /** 'wins' (default): most rounds won. 'time': least total time off. */
  winby?: string;
}

interface S extends TRState {
  cfg: ClosestCfg;
}

const pick = (s: TRState) => pickTarget(s, (s as S).cfg, 1, 10);

export const closest: Mode<S, ClosestCfg> = {
  id: 'closest',
  title: 'Closest to X',
  blurb: 'One shot at the target. Smallest error takes the round.',
  icon: '🎯',
  solo: true,
  local: [1, 6],
  online: [2, 8],
  teams: true,
  fields: [
    { key: 'target', label: 'Difficulty', options: DIFFICULTY_OPTIONS },
    MAX_SECONDS_FIELD,
    { key: 'rounds', label: 'Rounds', options: roundOptions() },
    winByField(),
  ],
  defaultConfig: () => ({ target: 'easy', rounds: '3', maxs: '10', winby: 'wins' }),
  init(ctx) {
    const rounds = cfgRounds(ctx.cfg.rounds, 3);
    const s = trInit('closest', ctx, rounds, (st) => pickTarget(st, ctx.cfg, 1, 10)) as S;
    s.cfg = { ...ctx.cfg };
    return s;
  },
  tasks: (s) => trTasks(s),
  submit: (s, id, r) => trSubmit(s, id, r),
  next: (s) => trNext(s, pick),
  summary(s): Summary {
    const by = cfgWinBy(s.cfg.winby, 'wins');
    const rows = rankBy(s.players, (p) => winByKey(by, s.roundWins[p.id], s.totalErr[p.id]));
    const over = s.phase === 'over';
    let winnerTeam: TeamId | null | undefined;
    if (s.teams && over) {
      const ka = winByKey(by, s.teamRoundWins.A, s.teamErr.A);
      const kb = winByKey(by, s.teamRoundWins.B, s.teamErr.B);
      winnerTeam = ka < kb ? 'A' : kb < ka ? 'B' : null;
    }
    const winners = over
      ? s.teams
        ? s.players.filter((p) => winnerTeam && p.team === winnerTeam).map((p) => p.id)
        : winnersOf(rows)
      : [];
    return {
      modeId: 'closest',
      title: 'Closest to X',
      roundLabel: `Round ${s.round} of ${s.totalRounds}`,
      info: s.teams ? `Duel ${Math.min(s.duelIdx + 1, s.duels.length)} of ${s.duels.length} · Target ${fmtSec(s.targetMs / 1000)}` : `Target ${fmtSec(s.targetMs / 1000)}`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Round ${s.round} reveal`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) =>
        { const w = winByScore(by, s.roundWins[r.id], fmtErrTotal(s.totalErr[r.id]), s.players.length > 1); return { ...standing(s, r.id, w.score, { sub: w.sub }), rank: r.rank }; },
      ),
      teamStandings: s.teams
        ? (['A', 'B'] as TeamId[]).map((t) => ({ team: t, score: `${s.teamRoundWins[t]} rounds`, sub: `${s.duelWins[t]} duels · ${fmtSec(s.teamErr[t] / 1000)} s off` }))
        : undefined,
      winners,
      winnerTeam,
      errStats: s.errStats,
    };
  },
};
