import { fmtErrTotal, rankBy, standing, winnersOf } from './common';
import { trInit, trNext, trSubmit, trTasks, type TRState } from './targetRounds';
import type { Mode, Summary, TeamId } from './types';

const STEPS = 10;
const pick = (s: TRState) => s.round * 1000;

export const ladder: Mode<TRState, Record<string, never>> = {
  id: 'ladder',
  title: 'Time Ladder',
  blurb: 'Climb 1 s to 10 s, one shot each. Lowest total error wins.',
  icon: '🪜',
  solo: true,
  local: [1, 6],
  online: [1, 8],
  teams: true,
  fields: [],
  defaultConfig: () => ({}),
  init: (ctx) => trInit('ladder', ctx, STEPS, pick),
  tasks: (s) => trTasks(s, `Step ${s.round}: stop at ${s.round}.00`),
  submit: (s, id, r) => trSubmit(s, id, r),
  next: (s) => trNext(s, pick),
  summary(s): Summary {
    const rows = rankBy(s.players, (p) => Math.round(s.totalErr[p.id]));
    const over = s.phase === 'over';
    let winnerTeam: TeamId | null | undefined;
    if (s.teams && over) {
      const { A, B } = s.duelWins;
      winnerTeam = A > B ? 'A' : B > A ? 'B' : s.teamErr.A < s.teamErr.B ? 'A' : s.teamErr.B < s.teamErr.A ? 'B' : null;
    }
    return {
      modeId: 'ladder',
      title: 'Time Ladder',
      roundLabel: `Step ${s.round} of ${STEPS}`,
      info: s.teams ? `Duel ${Math.min(s.duelIdx + 1, s.duels.length)} of ${s.duels.length} · Target ${s.round}.00` : `Target ${s.round}.00`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Step ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => ({ ...standing(s, r.id, fmtErrTotal(s.totalErr[r.id]), { sub: s.misses[r.id] ? `${s.misses[r.id]} miss` : undefined }), rank: r.rank })),
      teamStandings: s.teams
        ? (['A', 'B'] as TeamId[]).map((t) => ({ team: t, score: `${s.duelWins[t]} duels`, sub: fmtErrTotal(s.teamErr[t]) }))
        : undefined,
      winners: over ? (s.teams ? s.players.filter((p) => winnerTeam && p.team === winnerTeam).map((p) => p.id) : winnersOf(rows)) : [],
      winnerTeam,
      errStats: s.errStats,
    };
  },
};
