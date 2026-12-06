import { colorById, TEAM_INFO } from '../config';
import { fits, MODES } from '../modes';
import type { Mode, PlayContext, Summary } from '../modes/types';
import { play } from '../sfx';
import { avatar, h } from './dom';
import { boardEl, tierText } from './attempt';

export function standingsEl(sum: Summary, opts: { crowns?: string[]; me?: string; title?: string } = {}) {
  const list = h('ol', { class: 'standings', attrs: { 'aria-label': opts.title ?? 'Standings' } });
  for (const r of sum.standings) {
    const c = colorById(r.color);
    const lives =
      r.lives !== undefined && r.maxLives
        ? h('span', { class: 'lives', attrs: { 'aria-label': `${r.lives} of ${r.maxLives} lives` } }, ...Array.from({ length: r.maxLives }, (_, i) => h('i', { class: i < r.lives! ? 'on' : '' })))
        : null;
    list.appendChild(
      h(
        'li',
        { class: `standing${r.out ? ' out' : ''}${r.pid === opts.me ? ' me' : ''}${sum.winners.includes(r.pid) ? ' winner' : ''}` },
        h('span', { class: 'rank', text: `${r.rank}` }),
        avatar(r.name, c.hex),
        h('span', { class: 'sname' }, r.name, opts.crowns?.includes(r.pid) ? h('span', { class: 'crown', text: ' 👑', attrs: { 'aria-label': 'session leader' } }) : null, r.team ? h('span', { class: `team-tag team-${r.team}`, text: ` ${TEAM_INFO[r.team].mark}` , attrs: { 'aria-label': TEAM_INFO[r.team].name } }) : null),
        lives,
        h('span', { class: 'sscore' }, h('b', { text: r.score }), r.sub ? h('small', { text: r.sub }) : null),
        r.out ? h('span', { class: 'sr-only', text: '(out)' }) : null,
      ),
    );
  }
  const teams = sum.teamStandings
    ? h(
        'div',
        { class: 'team-scores' },
        ...sum.teamStandings.map((t) =>
          h('div', { class: `team-score team-${t.team}${sum.winnerTeam === t.team ? ' winner' : ''}`, style: { '--c': TEAM_INFO[t.team].hex } },
            h('span', { text: `${TEAM_INFO[t.team].mark} ${TEAM_INFO[t.team].name}` }), h('b', { text: t.score }), t.sub ? h('small', { text: t.sub }) : null),
        ),
      )
    : null;
  return h('div', { class: 'standings-wrap' }, teams, list);
}

export function revealEl(sum: Summary) {
  if (!sum.reveal) return h('div');
  const rows = h('ol', { class: 'reveal-rows' });
  sum.reveal.rows.forEach((r, i) => {
    const c = colorById(r.color);
    rows.appendChild(
      h(
        'li',
        { class: `reveal-row tier-${r.tier ?? 'none'}`, style: { '--d': `${i * 120}ms` } },
        avatar(r.name, c.hex),
        h('span', { class: 'rname', text: r.name }),
        h('span', { class: 'rmain', text: r.main }),
        h('span', { class: 'rsub', text: [r.sub, r.tier ? tierText(r.tier) : ''].filter(Boolean).join(' · ') }),
        r.tag ? h('span', { class: 'rtag', text: r.tag }) : null,
      ),
    );
  });
  return h('section', { class: 'reveal', attrs: { 'aria-label': sum.reveal.title } }, h('h3', { text: sum.reveal.title }), sum.reveal.note ? h('p', { class: 'reveal-note', text: sum.reveal.note }) : null, rows);
}

export function boardSummaryEl(sum: Summary) {
  if (!sum.board) return null;
  const b = sum.board;
  return h(
    'div',
    { class: 'board-wrap' },
    h('p', { class: 'board-players' }, h('span', { class: 'x', text: `X ${b.x}` }), ' vs ', h('span', { class: 'o', text: `O ${b.o}` })),
    boardEl(b, null),
  );
}

export function bombEl(sum: Summary) {
  if (!sum.bomb) return null;
  return h('p', { class: 'bomb-turn', text: sum.bomb.active ? `Turn: ${sum.standings.find((s) => s.pid === sum.bomb!.active)?.name ?? '?'}` : '' });
}

export function modeCard(mode: Mode, ctx: PlayContext, count: number, teams: boolean, selected: boolean, onPick: () => void, featured = false, check = true) {
  const f = !check ? { ok: true, reason: undefined } : ctx === 'solo' && count > 1 ? fits(mode, 'local', count, teams) : fits(mode, ctx, count, teams);
  const card = h(
    'button',
    {
      class: `mode-card${selected ? ' on' : ''}${featured ? ' featured' : ''}${f.ok ? '' : ' disabled'}`,
      attrs: { type: 'button', 'aria-pressed': selected ? 'true' : 'false', 'aria-disabled': f.ok ? undefined : 'true', 'data-mode': mode.id },
      on: {
        click: () => {
          if (!f.ok) {
            play('error');
            return;
          }
          play('uiClick');
          onPick();
        },
      },
    },
    h('span', { class: 'mode-icon', text: mode.icon, attrs: { 'aria-hidden': 'true' } }),
    h('span', { class: 'mode-title', text: mode.title }),
    h('span', { class: 'mode-blurb', text: f.ok ? mode.blurb : `Unavailable: ${f.reason}` }),
  );
  return card;
}

export function modePicker(ctx: PlayContext, count: number, teams: boolean, current: string, onPick: (id: string) => void) {
  return h('div', { class: 'mode-grid compact' }, ...MODES.map((m) => modeCard(m, ctx, count, teams, m.id === current, () => onPick(m.id))));
}
