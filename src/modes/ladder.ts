import { cfgWinBy, fmtErrTotal, rankBy, standing, winByField, winByKey, winByScore, winnersOf } from './common';
import { trInit, trNext, trSubmit, trTasks, type TRState } from './targetRounds';
import type { Mode, Summary, TeamId } from './types';

/** Top of the ladder in seconds: one step per second from 1 s up to this. */
export interface LadderCfg {
  steps?: string;
  /** 'time' (default): least total time off. 'wins': most steps won. */
  winby?: string;
}

interface S extends TRState {
  cfg: LadderCfg;
}

const pick = (s: TRState) => s.round * 1000;
const cfgSteps = (raw: string | undefined) => Math.max(2, Math.min(15, Math.round(Number(raw)) || 10));

export const ladder: Mode<S, LadderCfg> = {
  id: 'ladder',
  title: 'Time Ladder',
  blurb: 'Climb from 1 s up to the top step, one shot each. Lowest total error wins.',
  icon: '🪜',
  solo: true,
  local: [1, 6],
  online: [1, 8],
  teams: true,
  fields: [{ key: 'steps', label: 'Climb to', options: ['3', '5', '8', '10', '12', '15'].map((v) => ({ value: v, label: `${v} s` })) }, winByField()],
  defaultConfig: () => ({ steps: '10', winby: 'time' }),
  init(ctx) {
    const s = trInit('ladder', ctx, cfgSteps(ctx.cfg.steps), pick) as S;
    s.cfg = { ...ctx.cfg };
    return s;
  },
  tasks: (s) => trTasks(s, `Step ${s.round}: stop at ${s.round}.00`),
  submit: (s, id, r) => trSubmit(s, id, r),
  next: (s) => trNext(s, pick),
  summary(s): Summary {
    const by = cfgWinBy(s.cfg?.winby, 'time');
    const rows = rankBy(s.players, (p) => winByKey(by, s.roundWins[p.id], s.totalErr[p.id]));
    const over = s.phase === 'over';
    let winnerTeam: TeamId | null | undefined;
    if (s.teams && over) {
      const ka = winByKey(by, s.duelWins.A, s.teamErr.A);
      const kb = winByKey(by, s.duelWins.B, s.teamErr.B);
      winnerTeam = ka < kb ? 'A' : kb < ka ? 'B' : null;
    }
    return {
      modeId: 'ladder',
      title: 'Time Ladder',
      roundLabel: `Step ${s.round} of ${s.totalRounds}`,
      info: s.teams ? `Duel ${Math.min(s.duelIdx + 1, s.duels.length)} of ${s.duels.length} · Target ${s.round}.00` : `Target ${s.round}.00`,
      phase: s.phase,
      reveal: s.phase !== 'play' ? { title: `Step ${s.round}`, rows: s.revealRows, note: s.revealNote } : undefined,
      standings: rows.map((r) => {
        const w = winByScore(by, s.roundWins[r.id], fmtErrTotal(s.totalErr[r.id]), s.players.length > 1);
        const miss = s.misses[r.id] ? `${s.misses[r.id]} miss` : undefined;
        const sub = [w.sub, miss].filter(Boolean).join(' · ') || undefined;
        return { ...standing(s, r.id, w.score, { sub }), rank: r.rank };
      }),
      teamStandings: s.teams
        ? (['A', 'B'] as TeamId[]).map((t) => ({ team: t, score: `${s.duelWins[t]} duels`, sub: fmtErrTotal(s.teamErr[t]) }))
        : undefined,
      winners: over ? (s.teams ? s.players.filter((p) => winnerTeam && p.team === winnerTeam).map((p) => p.id) : winnersOf(rows)) : [],
      winnerTeam,
      errStats: s.errStats,
    };
  },
};
