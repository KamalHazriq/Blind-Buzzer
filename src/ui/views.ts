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
  const info = h('button', { class: 'mode-info', attrs: { type: 'button', 'aria-label': `How to play ${mode.title}`, title: 'How to play' }, text: '?' });
  info.addEventListener('click', (e) => {
    e.stopPropagation();
    play('uiClick');
    openModeInfo(mode);
  });
  return h('div', { class: `mode-wrap${featured ? ' featured' : ''}`, attrs: { 'data-mode': mode.id } }, card, info);
}

export function modePicker(ctx: PlayContext, count: number, teams: boolean, current: string, onPick: (id: string) => void) {
  return h('div', { class: 'mode-grid compact' }, ...MODES.map((m) => modeCard(m, ctx, count, teams, m.id === current, () => onPick(m.id))));
}

// ------------------------------------------------------------------ results extras

/** Top three on a podium (2nd, 1st, 3rd). */
export function podiumEl(sum: Summary) {
  const top = sum.standings.filter((r) => r.rank <= 3).slice(0, 3);
  if (top.length < 2) return null;
  const order = [top.find((r) => r.rank === 2) ?? top[1], top[0], top.find((r) => r.rank === 3) ?? top[2]].filter(Boolean) as typeof top;
  const uniq = order.filter((r, i) => order.indexOf(r) === i);
  return h('section', { class: 'podium', attrs: { 'aria-label': 'Podium' } },
    ...uniq.map((r, i) =>
      h('div', { class: `pod pod-${r.rank}`, style: { '--c': colorById(r.color).hex, '--d': `${(uniq.length - i) * 0.15}s` } },
        h('span', { class: 'pod-medal', text: r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : '🥉' }),
        avatar(r.name, colorById(r.color).hex),
        h('b', { class: 'pod-name', text: r.name }),
        h('small', { text: r.score }),
        h('div', { class: 'pod-block', text: String(r.rank) }))));
}

/** A burst of confetti over the page. Skipped with reduced motion. */
export function confetti(ms = 2600) {
  if (document.documentElement.dataset.motion === 'reduce') return;
  const c = document.createElement('canvas');
  c.className = 'confetti';
  c.setAttribute('aria-hidden', 'true');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = innerWidth * dpr;
  c.height = innerHeight * dpr;
  document.body.appendChild(c);
  const g = c.getContext('2d');
  if (!g) return c.remove();
  const colors = ['#5dff7a', '#3de0c6', '#ffd84d', '#ff6bb5', '#4fc3ff', '#ff7a59', '#a98bff'];
  const bits = Array.from({ length: 160 }, () => ({
    x: Math.random() * c.width, y: -Math.random() * c.height * 0.5, vx: (Math.random() - 0.5) * 3 * dpr, vy: (2 + Math.random() * 4) * dpr,
    r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3, w: (6 + Math.random() * 6) * dpr, color: colors[(Math.random() * colors.length) | 0],
  }));
  const t0 = performance.now();
  const frame = (t: number) => {
    g.clearRect(0, 0, c.width, c.height);
    const fade = Math.max(0, 1 - (t - t0 - ms * 0.6) / (ms * 0.4));
    g.globalAlpha = Math.min(1, fade);
    for (const b of bits) {
      b.x += b.vx; b.y += b.vy; b.r += b.vr; b.vy += 0.05 * dpr;
      g.save(); g.translate(b.x, b.y); g.rotate(b.r); g.fillStyle = b.color; g.fillRect(-b.w / 2, -b.w / 4, b.w, b.w / 2); g.restore();
    }
    if (t - t0 < ms) requestAnimationFrame(frame);
    else c.remove();
  };
  requestAnimationFrame(frame);
}

/** Draw the final standings as a 1080x1350 image and share it (or download it). */
export async function shareResultImage(sum: Summary, headline: string, appName: string) {
  const W = 1080, H = 1350;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0a1410'); bg.addColorStop(1, '#05070a');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const font = (w: number, s: number) => `${w} ${s}px Inter, system-ui, sans-serif`;
  g.fillStyle = '#5dff7a'; g.font = font(800, 40); g.fillText(appName.toUpperCase(), 80, 120);
  g.fillStyle = '#8b9aa8'; g.font = font(600, 36); g.fillText(sum.title, 80, 180);
  g.fillStyle = '#eef3f6'; g.font = font(900, 84);
  wrap(g, headline, 80, 300, W - 160, 92);
  let y = 470;
  for (const r of sum.standings.slice(0, 8)) {
    const hex = colorById(r.color).hex;
    g.fillStyle = r.rank === 1 ? 'rgba(255,216,77,0.12)' : 'rgba(255,255,255,0.05)';
    roundRect(g, 60, y - 62, W - 120, 96, 24); g.fill();
    g.fillStyle = '#8b9aa8'; g.font = font(800, 40); g.fillText(String(r.rank), 96, y);
    g.fillStyle = hex; g.beginPath(); g.arc(190, y - 14, 30, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#061008'; g.font = font(900, 32); g.textAlign = 'center'; g.fillText(r.name.slice(0, 1).toUpperCase(), 190, y - 2); g.textAlign = 'left';
    g.fillStyle = '#eef3f6'; g.font = font(700, 42); g.fillText(r.name, 245, y);
    g.textAlign = 'right'; g.font = font(800, 40); g.fillText(r.score, W - 96, y); g.textAlign = 'left';
    y += 112;
  }
  g.fillStyle = '#8b9aa8'; g.font = font(600, 30); g.fillText(location.host + location.pathname, 80, H - 70);
  const blob: Blob | null = await new Promise((res) => c.toBlob(res, 'image/png'));
  if (!blob) return;
  const file = new File([blob], 'result.png', { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: appName, text: headline });
      return;
    } catch {
      /* cancelled: fall through to download */
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'result.png';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function wrap(g: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, lh: number) {
  let line = '';
  for (const w of text.split(' ')) {
    const t = line ? `${line} ${w}` : w;
    if (g.measureText(t).width > max && line) {
      g.fillText(line, x, y);
      line = w;
      y += lh;
    } else line = t;
  }
  g.fillText(line, x, y);
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, hh: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r); g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

// ------------------------------------------------------------------ mode info sheet

const HOW_TO: Record<string, string[]> = {
  tictactoe: ['Two players, X and O. Each cell has a time on it.', 'On your turn pick a cell, then stop the blind clock on that time.', 'Hit it within the difficulty window to claim the cell (or steal it).', 'Three in a row wins. If nobody can make a line, it goes to sudden death: closest to one time wins.'],
  closest: ['Everyone gets the same target, like 4.60.', 'Press START, the clock goes blind, press STOP when you feel the time.', 'Smallest error wins the round. Most rounds won wins the game.'],
  survival: ['A new random target every round.', 'Stay inside the allowed window or you are out.', 'The window shrinks each round. Last one standing wins.'],
  knockout: ['Everyone shoots at the same target.', 'Whoever is furthest off is knocked out.', 'Ties go to sudden death. Last one in wins.'],
  guess: ['Press START. The clock runs blind and buzzes when it stops by itself.', 'Everyone gets the same secret time, so it is fair. Count in your head, then guess.', 'Take turns pressing: one player starts and stops the clock whenever they like, everyone else guesses that time. The presser changes every round.', 'Lowest average error wins.'],
  match: ['One player locks in a secret time.', 'Everyone else tries to match it blind.', 'Closest to the secret time scores.'],
  build: ['Hit a total time using several blind start-stop segments.', 'Play solo, or as tag teams: teammates take one segment each.', 'Closest total wins.'],
  timebomb: ['A bomb with a hidden fuse goes round the group.', 'Hold to bank seconds, release to pass it on.', 'If it blows while you hold it you are out. Most banked among survivors wins.'],
  ladder: ['Climb from 1.00 to 10.00, one shot per step.', 'Every step adds your error.', 'Lowest total error at the top wins.'],
  reaction: ['Press once to get set.', 'Wait for GO, then press again as fast as you can.', 'Pressing early is a false start (counts as 1 s). Fastest average wins.', 'Online, everyone can share one GO and race.'],
  speedup: ['Each round the target is longer and the window tighter.', 'Inside the window: +1 point (+2 if perfect).', 'The first round anyone lands outside ends the game. Most points wins.'],
  hotseat: ['One player takes the hot seat and stops the clock blind.', 'Everyone else counts along and calls it: early or late?', 'The seat scores 3/2/1 for Perfect/Very good/Good, callers score 1 for a right call.', 'Everyone takes a turn in the seat.'],
  party: ['A playlist of short rounds in different modes.', 'Each leg: last place gets 1 point, each place above gets 1 more.', 'Most party points after the last leg wins.'],
};

export function openModeInfo(mode: Mode) {
  const steps = HOW_TO[mode.id] ?? [mode.blurb];
  const close = h('button', { class: 'btn btn-primary btn-wide', attrs: { type: 'button' }, text: 'Got it' });
  const players = `Solo ${mode.solo ? 'yes' : 'no'} · same device ${mode.local[0]}-${mode.local[1]} · online ${Math.max(2, mode.online[0])}-${mode.online[1]}${mode.teams ? ' · teams' : ''}`;
  const dlg = h('dialog', { class: 'sheet', attrs: { 'aria-label': `How to play ${mode.title}` } },
    h('div', { class: 'sheet-head', attrs: { 'data-mode': mode.id } }, h('span', { class: 'mode-icon', text: mode.icon }), h('div', {}, h('h3', { text: mode.title }), h('p', { class: 'muted small', text: players }))),
    h('ol', { class: 'how-to' }, ...steps.map((t) => h('li', { text: t }))),
    close) as HTMLDialogElement;
  document.body.appendChild(dlg);
  const done = () => {
    dlg.close();
    dlg.remove();
  };
  close.addEventListener('click', done);
  dlg.addEventListener('click', (e) => e.target === dlg && done());
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  close.focus();
}
