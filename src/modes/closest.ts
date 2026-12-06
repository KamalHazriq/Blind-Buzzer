import { fmtSec } from '../core/score';
import { fmtErrTotal, rankBy, standing, targetFromCfg, winnersOf } from './common';
import { trInit, trNext, trSubmit, trTasks, type TRState } from './targetRounds';
import type { Mode, Summary, TeamId } from './types';

export interface ClosestCfg {
  target: string;
  rounds: string;
}

interface S extends TRState {
  cfg: ClosestCfg;
}

const pick = (s: TRState) => targetFromCfg(s, (s as S).cfg.target, 2, 12);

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
    {
      key: 'target',
      label: 'Target',
      options: [
        { value: '3', label: '3 s' },
        { value: '5', label: '5 s' },
        { value: '7', label: '7 s' },
        { value: '10', label: '10 s' },
        { value: 'random', label: 'Random' },
      ],
    },
    { key: 'rounds', label: 'Rounds', options: ['1', '3', '5'].map((v) => ({ value: v, label: v })) },
  ],
  defaultConfig: () => ({ target: '7', rounds: '3' }),
  init(ctx) {
    const rounds = Math.max(1, Math.min(5, Number(ctx.cfg.rounds) || 3));
    const s = trInit('closest', ctx, rounds, (st) => targetFromCfg(st, ctx.cfg.target, 2, 12)) as S;
    s.cfg = { ...ctx.cfg };
    return s;
  },
  tasks: (s) => trTasks(s),
  submit: (s, id, r) => trSubmit(s, id, r),
  next: (s) => trNext(s, pick),
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => -s.roundWins[p.id] * 1e9 + s.totalErr[p.id]);
    const over = s.phase === 'over';
    let winnerTeam: TeamId | null | undefined;
    if (s.teams && over) {
      const { A, B } = s.teamRoundWins;
      winnerTeam = A > B ? 'A' : B > A ? 'B' : s.teamErr.A < s.teamErr.B ? 'A' : s.teamErr.B < s.teamErr.A ? 'B' : null;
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
        ({ ...standing(s, r.id, `${s.roundWins[r.id]} won`, { sub: fmtErrTotal(s.totalErr[r.id]) }), rank: r.rank }),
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
