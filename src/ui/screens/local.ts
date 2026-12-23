import { APP_NAME, COLORS, colorById, DEFAULTS, FEATURES, TEAM_INFO } from '../../config';
import { getLastName, storage } from '../../core/storage';
import { currentStreak, getDaily, todayRec } from '../../game/daily';
import { getLocalGame, startLocalGame, type LocalGame } from '../../game/local';
import { recordAttempt, recordGame } from '../../game/progress';
import { fits, getMode, MODES } from '../../modes';
import type { PlayerRef, Task, TeamId } from '../../modes/types';
import { play } from '../../sfx';
import { outcomeEl, revealSound, runAttempt, scoringCard, type AttemptHandle } from '../attempt';
import { announce, avatar, btn, clear, customTargetField, h, navigate, primary, segmented } from '../dom';
import { boardSummaryEl, confetti, modeCard, modePicker, podiumEl, revealEl, shareResultImage, standingsEl } from '../views';

// ------------------------------------------------------------------ home

export function renderHome(root: HTMLElement) {
  const ttt = getMode('tictactoe')!;
  const rec = todayRec();
  const streak = currentStreak(getDaily());
  const daily = FEATURES.daily
    ? h(
        'a',
        { class: 'daily-banner', attrs: { href: '#/daily' } },
        h('span', { class: 'daily-icon', text: '📅', attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'daily-text' }, h('b', { text: 'Daily Challenge' }), h('small', { text: rec ? `Done today · streak ${streak}` : `New target today${streak ? ` · streak ${streak}` : ''}` })),
        h('span', { class: 'chev', text: '›', attrs: { 'aria-hidden': 'true' } }),
      )
    : null;
  const featured = modeCard(ttt, 'local', 2, false, false, () => navigate('#/setup/tictactoe'), true, false);
  const mini = h('div', { class: 'mini-board', attrs: { 'aria-hidden': 'true' } }, ...['X', '', 'O', '', 'X', '', 'O', '', 'X'].map((v) => h('i', { text: v, class: v ? `m-${v}` : '' })));
  featured.querySelector('.mode-card')!.appendChild(mini);
  const partyMode = MODES.find((m) => m.id === 'party')!;
  const partyCard = modeCard(partyMode, 'local', 2, false, false, () => navigate('#/setup/party'), true, false);
  partyCard.querySelector('.mode-card')!.appendChild(h('div', { class: 'party-icons', attrs: { 'aria-hidden': 'true' } }, ...['🎯', '⚡', '🚀', '🪑', '🤔'].map((e) => h('i', { text: e }))));
  root.appendChild(
    h(
      'main',
      { class: 'screen home wide' },
      h('section', { class: 'hero' },
        h('div', { class: 'hero-copy' },
          h('p', { class: 'eyebrow', text: 'A game of inner time' }),
          h('h1', { class: 'logo', text: APP_NAME }),
          h('p', { class: 'tagline', text: 'Start the clock blind. Stop it by feel. Closest wins.' }),
          h('div', { class: 'hero-ctas' },
            FEATURES.online ? btn('Play online with friends', () => navigate('#/online'), 'btn btn-primary') : null,
            btn('Quick solo round', () => navigate('#/setup/closest?solo=1'), 'btn'))),
        daily),
      h('div', { class: 'section-head' }, h('h2', { text: 'Game modes' }), h('p', { class: 'muted small', text: 'Solo, pass the phone, or online with up to 8 friends' })),
      h('div', { class: 'mode-grid' }, partyCard, featured, ...MODES.filter((m) => m.id !== 'tictactoe' && m.id !== 'party').map((m) => modeCard(m, 'local', 2, false, false, () => navigate(`#/setup/${m.id}`), false, false))),
    ),
  );
}

// ------------------------------------------------------------------ setup

interface SetupDraft {
  modeId: string;
  names: string[];
  teams: boolean;
  teamOf: TeamId[];
  cfg: Record<string, Record<string, string>>;
}

function loadDraft(modeId: string): SetupDraft {
  const d = storage.get<SetupDraft | null>('localSetup', null);
  const base: SetupDraft = d && Array.isArray(d.names) && d.names.length ? d : { modeId, names: [getLastName() || 'You'], teams: false, teamOf: ['A'], cfg: {} };
  base.modeId = modeId;
  const m = getMode(modeId)!;
  if (!m.solo && base.names.length < m.local[0]) while (base.names.length < m.local[0]) base.names.push(`Player ${base.names.length + 1}`);
  if (base.names.length > m.local[1]) base.names = base.names.slice(0, Math.max(m.local[1], 1));
  base.teamOf = base.names.map((_, i) => base.teamOf?.[i] ?? (i % 2 ? 'B' : 'A'));
  return base;
}

export function renderSetup(root: HTMLElement, modeId: string, solo = false) {
  if (!getMode(modeId)) return navigate('#/');
  const d = loadDraft(modeId);
  if (solo) {
    // "Quick solo round": just you, whatever the last pass-the-phone setup was
    d.names = d.names.slice(0, 1);
    d.teamOf = d.teamOf.slice(0, 1);
    d.teams = false;
  }
  const draw = () => {
    clear(root);
    const mode = getMode(d.modeId)!;
    const count = d.names.length;
    const teams = d.teams && mode.teams && count >= 2;
    const cfg = { ...mode.defaultConfig(), ...(d.cfg[mode.id] ?? {}) };
    const ctx = count === 1 ? 'solo' : 'local';
    const f = fits(mode, ctx, count, teams);
    const teamsOk = !teams || (d.teamOf.slice(0, count).includes('A') && d.teamOf.slice(0, count).includes('B'));
    const save = () => storage.set('localSetup', d);

    const players = h('ol', { class: 'player-list' });
    d.names.forEach((n, i) => {
      const input = h('input', { class: 'name-input', attrs: { value: n, maxlength: DEFAULTS.nameMax, 'aria-label': `Player ${i + 1} name` } });
      input.addEventListener('change', () => {
        d.names[i] = input.value.trim().slice(0, DEFAULTS.nameMax) || `Player ${i + 1}`;
        save();
      });
      players.appendChild(
        h(
          'li',
          { class: 'player-row' },
          avatar(n, COLORS[i].hex),
          input,
          teams
            ? btn(`${TEAM_INFO[d.teamOf[i]].mark} ${TEAM_INFO[d.teamOf[i]].name}`, () => {
                d.teamOf[i] = d.teamOf[i] === 'A' ? 'B' : 'A';
                save();
                draw();
              }, `btn small team-btn team-${d.teamOf[i]}`, 'uiToggle')
            : null,
          count > 1 ? btn('✕', () => {
            d.names.splice(i, 1);
            d.teamOf.splice(i, 1);
            save();
            draw();
          }, 'btn btn-ghost small', 'uiClick', { 'aria-label': `Remove ${n}` }) : null,
        ),
      );
    });

    const fields = mode.fields
      .filter((fl) => !fl.onlineOnly)
      .flatMap((fl) => [
        segmented(fl.label, fl.options, cfg[fl.key] ?? fl.options[0].value, (v) => {
          d.cfg[mode.id] = { ...cfg, [fl.key]: v };
          save();
          draw();
        }),
        fl.key === 'target' && cfg.target === 'custom'
          ? customTargetField(cfg.custom, (v) => {
              d.cfg[mode.id] = { ...cfg, custom: v };
              save();
              draw();
            })
          : null,
      ]);

    root.appendChild(
      h(
        'main',
        { class: 'screen setup' },
        h('header', { class: 'bar' }, btn('‹ Back', () => navigate('#/'), 'btn btn-ghost'), h('h1', { text: mode.title })),
        h('p', { class: 'muted', text: mode.blurb }),
        h('section', { class: 'card' }, h('h2', { text: count === 1 ? 'Solo' : `Pass the phone · ${count} players` }), players,
          count < DEFAULTS.maxPlayersLocal ? btn('+ Add player', () => {
            d.names.push(`Player ${count + 1}`);
            d.teamOf.push(count % 2 ? 'B' : 'A');
            save();
            draw();
          }, 'btn btn-ghost') : null,
          mode.teams && count >= 2
            ? segmented('Teams', [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }], teams ? 'on' : 'off', (v) => {
                d.teams = v === 'on';
                save();
                draw();
              })
            : null,
          teams ? h('p', { class: 'muted small', text: 'Any split works. Uneven teams play as repeated 1v1 duels.' }) : null,
        ),
        fields.length ? h('section', { class: 'card' }, h('h2', { text: 'Settings' }), ...fields) : null,
        scoringCard(mode.fields.some((f) => f.key === 'target') ? cfg.target : undefined),
        h('section', { class: 'card' }, h('h2', { text: 'Mode' }), modePicker(ctx, count, teams, mode.id, (id) => {
          d.modeId = id;
          history.replaceState(null, '', `#/setup/${id}`);
          draw();
        })),
        h('div', { class: 'sticky-cta' },
          !f.ok ? h('p', { class: 'warn', text: `${mode.title} ${f.reason}` }) : !teamsOk ? h('p', { class: 'warn', text: 'Both teams need at least one player' }) : null,
          primary(btn('Start', () => {
            const ps: PlayerRef[] = d.names.map((name, i) => ({ id: `p${i}`, name, color: COLORS[i].id, ...(teams ? { team: d.teamOf[i] } : {}) }));
            startLocalGame({ modeId: mode.id, players: ps, cfg, teams });
            play('startCountdown');
            navigate('#/play');
          }, 'btn btn-primary btn-wide', null, { disabled: !f.ok || !teamsOk })),
        ),
      ),
    );
  };
  draw();
}

// ------------------------------------------------------------------ local play

export function renderLocalPlay(root: HTMLElement): () => void {
  const g = getLocalGame();
  if (!g) {
    navigate('#/');
    return () => {};
  }
  let handle: AttemptHandle | null = null;
  let alive = true;
  const nameOf = (pid: string) => g.setup.players.find((p) => p.id === pid)?.name ?? '?';
  const owner = g.setup.players[0].id;

  const frame = (...kids: (Node | null)[]) => {
    clear(root);
    const sum = g.mode.summary(g.state);
    root.appendChild(
      h('main', { class: 'screen play' },
        h('header', { class: 'bar' },
          btn('✕', () => confirm('Quit this game?') && navigate('#/'), 'btn btn-ghost', 'uiClick', { 'aria-label': 'Quit game' }),
          h('div', { class: 'bar-title' }, h('b', { text: sum.title }), h('small', { text: sum.roundLabel }))),
        ...kids),
    );
  };

  const step = () => {
    if (!alive) return;
    const s = g.state;
    if (s.phase === 'over') return showOver();
    if (s.phase === 'reveal') return showReveal();
    const t: Task | undefined = g.mode.tasks(s)[0];
    if (!t) return showReveal();
    if (!g.solo && t.pid !== g.lastActor) return showHandoff(t);
    showAttempt(t);
  };

  const showHandoff = (t: Task) => {
    const name = nameOf(t.pid);
    const p = g.setup.players.find((x) => x.id === t.pid)!;
    frame(
      h('section', { class: 'handoff' },
        avatar(name, colorById(p.color).hex, 'big'),
        h('h2', { text: `Pass to ${name}` }),
        p.team ? h('p', { class: `team-tag team-${p.team}`, text: TEAM_INFO[p.team].name }) : null,
        h('p', { class: 'muted', text: 'No peeking at the last result.' }),
        primary(btn(`I'm ${name}, ready`, () => {
          g.lastActor = t.pid;
          showAttempt(t);
        }, 'btn btn-primary btn-wide'))),
    );
    announce(`Pass the phone to ${name}`);
  };

  const showAttempt = (t: Task) => {
    g.lastActor = t.pid;
    const sum = g.mode.summary(g.state);
    const stage = h('div', { class: 'stage' });
    const who = g.solo ? null : h('p', { class: 'who', text: nameOf(t.pid) });
    frame(who, sum.info && t.kind !== 'stop' ? h('p', { class: 'info', text: sum.info }) : null, stage);
    handle = runAttempt(stage, t, { board: sum.board, playerColor: g.setup.players.find((p) => p.id === t.pid)?.color });
    handle.done.then((o) => {
      if (!alive) return;
      g.mode.submit(g.state, t.id, o.result);
      if (t.kind === 'pick') return step();
      if (t.kind === 'stop' && t.targetMs !== undefined && t.pid === owner) recordAttempt(o.signedSec ?? NaN, o.tier === 'miss');
      if (o.perfect) play('crowdCheer');
      revealSound(o.tier, 700);
      clear(stage);
      stage.appendChild(outcomeEl(o, g.solo ? undefined : nameOf(t.pid)));
      const nextT: Task | undefined = g.mode.tasks(g.state)[0];
      const passing = !g.solo && g.state.phase === 'play' && nextT && nextT.pid !== t.pid;
      stage.appendChild(primary(btn(passing ? 'Hide and pass' : 'Continue', step, 'btn btn-primary btn-wide')));
    });
  };

  const showReveal = () => {
    const sum = g.mode.summary(g.state);
    const last = (() => {
      const probe = structuredClone(g.state);
      g.mode.next(probe);
      return probe.phase === 'over';
    })();
    frame(
      boardSummaryEl(sum),
      revealEl(sum),
      g.solo ? null : standingsEl(sum),
      primary(btn(last ? 'See results' : 'Next round', () => {
        g.mode.next(g.state);
        g.lastActor = null;
        step();
      }, 'btn btn-primary btn-wide')),
    );
    const best = sum.reveal?.rows[0];
    const rows = sum.reveal?.rows ?? [];
    if (rows.some((r) => r.tag === 'Out' || r.tag === 'Outside')) play('eliminated');
    else if (sum.modeId === 'tictactoe') play(rows.some((r) => r.tag === 'Claims cell' || r.tag === 'Steals cell') ? 'cellClaimed' : rows.some((r) => r.tag === 'Tie') ? 'revealOk' : 'cellFailed');
    else if (!g.solo && best) play('roundWin');
  };

  const showOver = () => {
    const sum = g.mode.summary(g.state);
    if (!g.recorded) {
      g.recorded = true;
      recordGame(g.setup.modeId as never, sum, owner);
    }
    const names = sum.winners.map(nameOf);
    const headline =
      sum.headline ??
      (sum.winnerTeam ? `${TEAM_INFO[sum.winnerTeam].name} wins!` : names.length === 1 ? (g.solo ? 'Done!' : `${names[0]} wins!`) : names.length ? `Tie: ${names.join(' & ')}` : 'Game over');
    frame(
      h('section', { class: 'final' }, h('p', { class: 'final-kicker', text: 'Final' }), h('h2', { class: 'final-head', text: headline })),
      boardSummaryEl(sum),
      g.solo ? null : podiumEl(sum),
      standingsEl(sum),
      h('div', { class: 'row' },
        primary(btn('Rematch', () => {
          startLocalGame(g.setup);
          navigate('#/play');
          renderAgain();
        }, 'btn btn-primary')),
        btn('Change setup', () => navigate(`#/setup/${g.setup.modeId}`), 'btn'),
        btn('📤 Share result', () => shareResultImage(sum, headline, APP_NAME), 'btn'),
        btn('Home', () => navigate('#/'), 'btn btn-ghost')),
    );
    announce(headline);
    if (sum.winners.length) confetti();
    if (!names.length && !g.solo) {
      play('revealOk'); // a draw: no fanfare
      return;
    }
    if (names.length && (!g.solo || sum.modeId === 'survival')) play(sum.winners.includes(owner) || !g.solo ? 'gameWinFanfare' : 'gameLoseTrombone');
    else play('gameWinFanfare');
    play('crowdCheer');
  };

  const renderAgain = () => {
    alive = false;
    handle?.cancel();
    clear(root);
    cleanup = renderLocalPlay(root);
  };
  let cleanup = () => {
    alive = false;
    handle?.cancel();
  };
  step();
  return () => cleanup();
}

export type { LocalGame };
