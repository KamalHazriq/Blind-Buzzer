import { APP_NAME, COLORS, colorById, DEFAULTS, TEAM_INFO } from '../../config';
import { normaliseCode } from '../../core/rng';
import { getLastColor, getLastName, getPlayerId, setLastColor, setLastName } from '../../core/storage';
import { recordAttempt, recordGame } from '../../game/progress';
import { fits, getMode, MODES } from '../../modes';
import type { Summary, Task, TeamId } from '../../modes/types';
import { REJECT_TEXT, type LobbyPlayer, type LobbyState } from '../../net/protocol';
import { crownHolders, playingPlayers, sortedPlayers, validateProfile, type Room } from '../../net/room';
import { online } from '../../net/session';
import { play } from '../../sfx';
import { qrSvg } from '../qr';
import { ledHex, outcomeEl, revealSound, runAttempt, tierLegend, type AttemptHandle } from '../attempt';
import { fmtLed } from '../../core/score';
import { announce, append, avatar, btn, clear, copyText, customTargetField, h, navigate, primary, segmented, shareOrCopy, toast } from '../dom';
import { boardSummaryEl, confetti, modeCard, podiumEl, revealEl, shareResultImage, standingsEl } from '../views';

export const joinLink = (code: string) => `${new URL(import.meta.env.BASE_URL, location.origin).href}#/join?code=${code}`;
const inviteText = (code: string) => `Join my ${APP_NAME} room! Code: ${code}\n${joinLink(code)}`;

function spinner(text: string) {
  return h('div', { class: 'spinner-box', attrs: { role: 'status' } }, h('div', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('p', { text }));
}

/** Shown when the host's game is a different version: snapshots cannot be read, so it would look like a dead connection. */
function mismatchNotice(room: Room) {
  if (!room.versionMismatch) return null;
  return h('div', { class: 'conn-banner conn-error', attrs: { role: 'alert' } },
    h('span', { text: 'This room is on a different version of the game.' }),
    h('small', { text: 'Refresh this page to update. If it still fails, the host should refresh too, then everyone rejoins.' }),
    btn('Refresh', () => location.reload(), 'btn small'));
}

function connBanner(room: Room) {
  if (room.versionMismatch) return mismatchNotice(room);
  if (room.conn === 'connected' || room.hostLeft) return null;
  const text = {
    connecting: 'Connecting…',
    degraded: 'Connection is shaky. Waiting for the host…',
    error: 'Lost connection to the room.',
  }[room.conn];
  return h('div', { class: `conn-banner conn-${room.conn}`, attrs: { role: 'alert' } },
    h('span', { text }),
    room.conn === 'error' ? h('small', { text: 'Tip: try Wi-Fi, or both players refresh.' }) : null,
    btn('Retry connection', () => online.retry(), 'btn small'));
}

/** Route guard shared by lobby, game and results: right room, right status. */
function guard(code: string, want: LobbyState['status'] | 'any'): Room | null {
  const room = online.room;
  if (!room || room.code !== code) {
    navigate(`#/join?code=${code}`);
    return null;
  }
  return redirectByStatus(room, want) ? null : room;
}

function redirectByStatus(room: Room, want: LobbyState['status'] | 'any'): boolean {
  const s = room.state;
  if (!s || want === 'any' || room.hostLeft) return false;
  if (s.status === want) return false;
  const to = s.status === 'lobby' ? 'lobby' : s.status === 'playing' ? 'game' : 'results';
  navigate(`#/${to}/${s.code}`);
  return true;
}

// ------------------------------------------------------------------ entry

export function renderOnlineEntry(root: HTMLElement) {
  const name = h('input', { class: 'name-input', attrs: { value: getLastName(), maxlength: DEFAULTS.nameMax, placeholder: 'Your name', 'aria-label': 'Your name', autocomplete: 'nickname' } });
  const code = h('input', { class: 'code-input', attrs: { maxlength: 8, placeholder: 'ABCDE', 'aria-label': 'Room code', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' } });
  const msg = h('p', { class: 'warn', attrs: { 'aria-live': 'polite' } });
  code.addEventListener('input', () => (code.value = normaliseCode(code.value)));
  const needName = () => {
    const n = name.value.trim().slice(0, DEFAULTS.nameMax);
    if (!n) {
      msg.textContent = 'Enter your name first';
      name.focus();
      return null;
    }
    setLastName(n);
    return n;
  };
  const createBtn = btn('Create room', async () => {
    const n = needName();
    if (!n) return;
    const form = [...box.childNodes];
    clear(box);
    box.appendChild(spinner('Finding a free room code…'));
    try {
      const color = getLastColor() || COLORS[0].id;
      const room = await online.create(getPlayerId(), n, color);
      navigate(`#/lobby/${room.code}`);
    } catch (e) {
      // put the form back: navigating to this same page would change nothing and leave the spinner up
      clear(box);
      box.append(...form);
      msg.textContent = (e as Error).message || 'Could not create a room. Check your connection and try again.';
      toast(msg.textContent, 'error');
    }
  }, 'btn btn-primary btn-wide');
  const joinBtn = btn('Join room', () => {
    const n = needName();
    if (!n) return;
    const c = normaliseCode(code.value);
    if (c.length !== 5) {
      msg.textContent = 'Room codes have 5 characters';
      code.focus();
      return;
    }
    navigate(`#/join?code=${c}`);
  }, 'btn btn-wide');
  const box = h('div', { class: 'stack' },
    h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Name' }), name),
    createBtn,
    h('div', { class: 'or', text: 'or join a friend' }),
    h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Room code' }), code),
    joinBtn,
    msg);
  code.addEventListener('keydown', (e) => e.key === 'Enter' && joinBtn.click());
  root.appendChild(h('main', { class: 'screen online' },
    h('header', { class: 'bar' }, btn('‹ Back', () => navigate('#/'), 'btn btn-ghost'), h('h1', { text: 'Play online' })),
    h('p', { class: 'muted', text: 'Up to 8 friends, peer to peer. No accounts. Each phone times itself, so lag never changes a score.' }),
    h('section', { class: 'card' }, box)));
  if (online.room?.state) {
    const r = online.room;
    root.querySelector('.card')!.prepend(h('p', {}, 'You are in room ', h('b', { text: r.code }), '. ', btn('Back to room', () => navigate(`#/lobby/${r.code}`), 'btn small')));
  }
}

// ------------------------------------------------------------------ join

export function renderJoin(root: HTMLElement, rawCode: string): () => void {
  const code = normaliseCode(rawCode);
  if (code.length !== 5) {
    navigate('#/online');
    return () => {};
  }
  let room: Room | null = online.room?.code === code ? online.room : null;
  let unsub = () => {};
  let alive = true;
  let nameVal = getLastName();
  let colorVal = getLastColor() || COLORS[0].id;

  const draw = () => {
    if (!alive) return;
    clear(root);
    const body = h('section', { class: 'card' });
    root.appendChild(h('main', { class: 'screen join' },
      h('header', { class: 'bar' }, btn('‹ Home', () => { online.close(); navigate('#/'); }, 'btn btn-ghost'), h('h1', {}, 'Room ', h('span', { class: 'code-inline', text: code }))),
      room ? connBanner(room) : null,
      body));
    if (!room) return body.appendChild(spinner('Loading…'));
    if (room.joinStatus === 'joined') {
      navigate(`#/lobby/${code}`);
      return;
    }
    if (room.versionMismatch && room.joinStatus !== 'form') return;
    if (room.joinStatus === 'resolving') return body.appendChild(spinner(`Looking for room ${code}…`));
    if (room.joinStatus === 'notfound') {
      body.append(
        h('h2', { text: 'Room not found' }),
        h('p', { text: 'The code may be wrong or the host left.' }),
        h('p', { class: 'muted small', text: 'Tip: try Wi-Fi, or ask the host to keep the app open.' }),
        h('div', { class: 'row' }, btn('Retry', () => { online.retry(); draw(); }, 'btn btn-primary'), btn('Go Home', () => { online.close(); navigate('#/'); }, 'btn')),
      );
      return;
    }
    if (room.joinStatus === 'joining') return body.appendChild(spinner('Joining…'));
    // form
    const s = room.state!;
    const takenColors = new Set(Object.values(s.players).filter((p) => p.id !== room!.playerId).map((p) => p.color));
    if (takenColors.has(colorVal)) colorVal = (COLORS.find((c) => !takenColors.has(c.id)) ?? COLORS[0]).id;
    const v2 = validateProfile(s, room.playerId, nameVal, colorVal);
    const name = h('input', { class: 'name-input', attrs: { value: nameVal, maxlength: DEFAULTS.nameMax, 'aria-label': 'Your name', 'aria-invalid': v2.name ? 'true' : 'false', 'aria-describedby': 'name-err' } });
    name.addEventListener('input', () => {
      nameVal = name.value;
      const e = validateProfile(s, room!.playerId, nameVal, colorVal);
      nameErr.textContent = e.name ? REJECT_TEXT[e.name] : '';
      joinB.disabled = !!(e.name || e.color || e.room);
    });
    const nameErr = h('p', { class: 'warn small', attrs: { id: 'name-err', 'aria-live': 'polite' }, text: v2.name ? REJECT_TEXT[v2.name] : '' });
    const swatches = colorPicker(colorVal, takenColors, (c) => {
      colorVal = c;
      draw();
    });
    const doJoin = (watch: boolean) => {
      setLastName(nameVal.trim());
      setLastColor(colorVal);
      room!.requestJoin(nameVal, colorVal, watch);
    };
    const inGame = s.status !== 'lobby';
    const joinB = btn(inGame ? 'Join (watch now, play next game)' : 'Join', () => doJoin(false), 'btn btn-primary btn-wide', 'uiClick', { disabled: !!(v2.name || v2.color || v2.room) });
    const watchB = btn('Just watch (TV / big screen)', () => doJoin(true), 'btn btn-wide', 'uiClick', { disabled: !!(v2.name || v2.color || v2.room) });
    append(body, [
      h('p', { class: 'muted', text: `${Object.keys(s.players).length} in the room · host ${s.players[s.hostId]?.name ?? '?'}` }),
      inGame ? h('p', { class: 'join-note', text: 'A game is on right now. Join to watch it live, you will be dealt in next game.' }) : null,
      v2.room ? h('p', { class: 'warn', attrs: { role: 'alert' }, text: REJECT_TEXT[v2.room] }) : null,
      room.joinError ? h('p', { class: 'warn', attrs: { role: 'alert' }, text: room.joinError }) : null,
      h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Name' }), name),
      nameErr,
      h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Color' }), swatches),
      joinB,
      watchB,
    ]);
  };

  const start = async () => {
    if (!room) {
      try {
        const c = getLastColor() || COLORS[0].id;
        room = await online.join(code, getPlayerId(), getLastName() || 'Player', c);
      } catch {
        toast('Could not load online play', 'error');
        return;
      }
    }
    if (!alive) return;
    unsub = room.subscribe(() => {
      // keep the form stable while typing: only redraw on status changes or when not editing
      const active = document.activeElement;
      if (active && active.classList.contains('name-input') && room!.joinStatus === 'form') return;
      draw();
    });
    // known player (refresh): the host restores the seat without the form
    draw();
  };
  start();
  draw();
  return () => {
    alive = false;
    unsub();
  };
}

function colorPicker(current: string, taken: Set<string>, onPick: (c: string) => void) {
  const g = h('div', { class: 'swatches', attrs: { role: 'radiogroup', 'aria-label': 'Color' } });
  for (const c of COLORS) {
    const isTaken = taken.has(c.id);
    g.appendChild(
      h('button', {
        class: `swatch${c.id === current ? ' on' : ''}${isTaken ? ' taken' : ''}`,
        style: { '--c': c.hex },
        attrs: { type: 'button', role: 'radio', 'aria-checked': c.id === current ? 'true' : 'false', 'aria-label': `${c.name}${isTaken ? ' (taken)' : ''}`, disabled: isTaken, title: c.name },
        on: { click: () => { play('uiToggle'); onPick(c.id); } },
      }, h('span', { class: 'sr-only', text: c.name })),
    );
  }
  return g;
}

// ------------------------------------------------------------------ lobby

function sessionBoard(s: LobbyState) {
  const rows = Object.entries(s.session);
  if (!rows.length) return null;
  const crowns = crownHolders(s);
  rows.sort((a, b) => b[1].wins - a[1].wins || a[1].errSum / (a[1].errN || 1) - b[1].errSum / (b[1].errN || 1));
  const table = h('table', { class: 'session' },
    h('thead', {}, h('tr', {}, h('th', { text: 'Player', attrs: { scope: 'col' } }), h('th', { text: 'Wins', attrs: { scope: 'col' } }), h('th', { text: 'Games', attrs: { scope: 'col' } }), h('th', { text: 'Avg error', attrs: { scope: 'col' } }))),
    h('tbody', {}, ...rows.map(([id, r]) => {
      const p = s.players[id];
      return h('tr', {},
        h('td', {}, p ? avatar(p.name, colorById(p.color).hex) : null, ` ${p?.name ?? '(left)'}`, crowns.includes(id) ? h('span', { class: 'crown', text: ' 👑', attrs: { 'aria-label': 'session leader' } }) : null),
        h('td', { text: String(r.wins) }), h('td', { text: String(r.games) }), h('td', { text: r.errN ? `${(r.errSum / r.errN).toFixed(2)} s` : '–' }));
    })));
  const teams = s.teamSession.A || s.teamSession.B
    ? h('p', { class: 'muted small', text: `Team wins: ${TEAM_INFO.A.name} ${s.teamSession.A} · ${TEAM_INFO.B.name} ${s.teamSession.B}` })
    : null;
  return h('section', { class: 'card' }, h('h2', { text: 'Session scoreboard' }), table, teams);
}

function playerCard(p: LobbyPlayer, s: LobbyState, room: Room, crowns: string[]) {
  const c = colorById(p.color);
  const isHostP = p.id === s.hostId;
  const amHost = room.isHost;
  const connText = p.connected ? 'online' : 'reconnecting…';
  return h('li', { class: `pcard${p.connected ? '' : ' dim'}${p.id === room.playerId ? ' me' : ''}`, dataset: { id: p.id } },
    avatar(p.name, c.hex),
    h('span', { class: 'pname' }, p.name, crowns.includes(p.id) ? h('span', { class: 'crown', text: ' 👑', attrs: { 'aria-label': 'session leader' } }) : null,
      h('small', { text: `${c.name}${isHostP ? ' · host' : ''}${p.id === room.playerId ? ' · you' : ''}` })),
    h('span', { class: `dot ${p.connected ? 'ok' : 'bad'}`, attrs: { 'aria-label': connText, title: connText } }),
    h('span', { class: 'sr-only', text: connText }),
    s.settings.teams && p.team && !p.watch
      ? amHost
        ? btn(`${TEAM_INFO[p.team].mark} ${TEAM_INFO[p.team].name}`, () => room.setTeam(p.id, p.team === 'A' ? 'B' : 'A'), `btn small team-btn team-${p.team}`, 'uiToggle', { 'aria-label': `Move ${p.name} to the other team` })
        : h('span', { class: `team-tag team-${p.team}`, text: `${TEAM_INFO[p.team].mark} ${TEAM_INFO[p.team].name}` })
      : null,
    p.watch
      ? h('span', { class: 'ready watch', text: isHostP ? '★ Host · 👀 Watching' : '👀 Watching' })
      : h('span', { class: `ready ${isHostP || p.ready ? 'yes' : 'no'}`, text: isHostP ? '★ Host' : p.ready ? '✓ Ready' : '… Not ready' }),
  );
}

/** Pick a side. Everyone can join a team themselves; the host can also move anyone by tapping them. */
function teamsCard(s: LobbyState, room: Room) {
  const ps = playingPlayers(s);
  const me = room.me();
  const col = (t: TeamId) => {
    const info = TEAM_INFO[t];
    const members = ps.filter((p) => p.team === t);
    return h('div', { class: `team-col team-${t}`, style: { '--c': info.hex } },
      h('div', { class: 'team-col-head' }, h('b', { text: `${info.mark} ${info.name}` }), h('span', { class: 'team-count', text: String(members.length) })),
      h('ul', { class: 'team-members' }, ...members.map((p) =>
        h('li', {}, room.isHost && p.id !== room.playerId
          ? btn(p.name, () => room.setTeam(p.id, t === 'A' ? 'B' : 'A'), 'team-chip', 'uiToggle', { 'aria-label': `Move ${p.name} to the other team`, title: 'Tap to move' })
          : h('span', { class: `team-chip${p.id === room.playerId ? ' me' : ''}`, text: p.id === room.playerId ? `${p.name} (you)` : p.name }))),
        members.length ? null : h('li', { class: 'muted small', text: 'Nobody yet' })),
      me?.watch
        ? null
        : me?.team === t
        ? h('p', { class: 'muted small center', text: 'You are here' })
        : btn(`Join ${info.name}`, () => room.chooseTeam(t), 'btn small btn-wide', 'uiToggle'));
  };
  return h('section', { class: 'card' }, h('h2', { text: 'Choose your team' }),
    h('div', { class: 'team-cols' }, col('A'), col('B')),
    h('p', { class: 'muted small', text: room.isHost ? 'Any split works, even 1 v 4. Tap a name to move that player.' : 'Any split works, even 1 v 4.' }));
}

export function renderLobby(root: HTMLElement, code: string): () => void {
  const room = guard(code, 'lobby');
  if (!room) return () => {};
  const cards = new Map<string, { key: string; el: HTMLElement }>();
  const list = h('ul', { class: 'pcards', attrs: { 'aria-label': 'Players' } });
  const banner = h('div');
  const head = h('div');
  const settingsBox = h('div');
  const profileBox = h('div');
  const teamsBox = h('div');
  const footer = h('div', { class: 'sticky-cta' });
  const sessionBox = h('div');
  let lastSettingsKey = '';
  let lastProfileKey = '';

  root.appendChild(h('main', { class: 'screen lobby wide' },
    h('header', { class: 'bar' }, btn('Leave', () => { if (confirm('Leave this room?')) { online.close(); navigate('#/'); } }, 'btn btn-ghost'), h('h1', { text: 'Lobby' })),
    banner, head,
    h('div', { class: 'two-col' },
      h('div', { class: 'col' }, h('section', { class: 'card' }, h('h2', { text: 'Players' }), list), teamsBox, profileBox),
      h('div', { class: 'col' }, settingsBox, sessionBox)),
    footer));

  const shareRow = (c: string) => {
    const qr = h('div', { class: 'qr-box' }, qrSvg(joinLink(c), `QR code to join room ${c}`), h('small', { class: 'muted', text: 'Scan to join' }));
    return h('section', { class: 'card share' },
      h('div', { class: 'share-grid' },
        h('div', { class: 'share-code' },
          h('p', { class: 'eyebrow', text: 'Room code' }),
          h('button', { class: 'big-code', attrs: { type: 'button', 'aria-label': `Room code ${c.split('').join(' ')}. Tap to copy.` }, text: c, on: { click: () => { play('copySuccess'); copyText(c, 'Code copied'); } } }),
          h('p', { class: 'muted small', text: 'Friends open the site, tap Online and type the code, or scan the QR, or open the invite link.' }),
          h('div', { class: 'row' },
            btn('🔗 Copy invite link', () => copyText(joinLink(c), 'Link copied'), 'btn small', null),
            btn('📤 Share invite', () => ('share' in navigator ? shareOrCopy(inviteText(c), APP_NAME) : copyText(inviteText(c), 'Invite copied')), 'btn small', null))),
        qr));
  };

  const draw = () => {
    if (redirectByStatus(room, 'lobby')) return;
    const s = room.state;
    clear(banner);
    const b = connBanner(room);
    if (b) banner.appendChild(b);
    if (!s) return;
    if (!head.firstChild) head.appendChild(shareRow(s.code));
    if (room.joinStatus !== 'joined') {
      navigate(`#/join?code=${s.code}`);
      return;
    }
    // players: keyed, only changed cards are rebuilt
    const crowns = crownHolders(s);
    const ps = sortedPlayers(s).map((p) => (p.id === room.playerId ? room.me() ?? p : p));
    const seen = new Set<string>();
    ps.forEach((p, i) => {
      seen.add(p.id);
      const key = JSON.stringify([p.name, p.color, p.ready, p.connected, p.team, p.watch, s.hostId === p.id, crowns.includes(p.id), room.isHost, s.settings.teams]);
      let entry = cards.get(p.id);
      if (!entry || entry.key !== key) {
        const el = playerCard(p, s, room, crowns);
        if (entry) entry.el.replaceWith(el);
        entry = { key, el };
        cards.set(p.id, entry);
      }
      if (list.children[i] !== entry.el) list.insertBefore(entry.el, list.children[i] ?? null);
    });
    for (const [id, e] of cards) if (!seen.has(id)) { e.el.remove(); cards.delete(id); }

    // my profile (not rebuilt while typing)
    const me = room.me();
    const pKey = JSON.stringify([me?.name, me?.watch, me?.color, Object.values(s.players).map((p) => p.color).sort()]);
    if (me && pKey !== lastProfileKey && !(document.activeElement as HTMLElement)?.classList?.contains('profile-name')) {
      lastProfileKey = pKey;
      clear(profileBox);
      const taken = new Set(Object.values(s.players).filter((p) => p.id !== room.playerId).map((p) => p.color));
      const name = h('input', { class: 'name-input profile-name', attrs: { value: me.name, maxlength: DEFAULTS.nameMax, 'aria-label': 'Your name' } });
      name.addEventListener('change', () => {
        const v = validateProfile(s, room.playerId, name.value, me.color);
        if (v.name) {
          toast(REJECT_TEXT[v.name], 'error');
          name.value = me.name;
          return;
        }
        setLastName(name.value.trim());
        room.setName(name.value);
      });
      profileBox.appendChild(h('section', { class: 'card' }, h('h2', { text: 'You' }),
        h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Name' }), name),
        h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Color' }), colorPicker(me.color, taken, (c) => { setLastColor(c); room.setColor(c); })),
        segmented('Next game', [{ value: 'play', label: '🎮 Play' }, { value: 'watch', label: '👀 Just watch' }], me.watch ? 'watch' : 'play', (v) => room.setWatch(v === 'watch'))));
    }

    clear(teamsBox);
    if (s.settings.teams) teamsBox.appendChild(teamsCard(s, room));

    // settings (host edits, others see)
    const count = playingPlayers(s).length;
    const sKey = JSON.stringify([s.settings, count, room.isHost, Object.values(s.players).map((p) => [p.id, p.name])]);
    if (sKey !== lastSettingsKey) {
      lastSettingsKey = sKey;
      clear(settingsBox);
      settingsBox.appendChild(settingsCard(room, s, count));
    }
    clear(sessionBox);
    const sb = sessionBoard(s);
    if (sb) sessionBox.appendChild(sb);

    clear(footer);
    if (room.isHost) {
      const cs = room.canStart();
      append(footer, [cs.ok ? null : h('p', { class: 'warn small', text: cs.reason ?? '' }),
        primary(btn('Start game', () => { if (room.start()) play('startCountdown'); }, 'btn btn-primary btn-wide', 'uiClick', { disabled: !cs.ok }))]);
    } else {
      const ready = !!me?.ready;
      if (me?.watch) {
        footer.append(h('p', { class: 'muted center', text: '👀 You are watching. Switch “Next game” to Play to join in.' }));
        return;
      }
      footer.append(primary(btn(ready ? '✓ Ready (tap to undo)' : "I'm ready", () => { room.setReady(!ready); play(ready ? 'readyOff' : 'readyOn'); }, `btn btn-wide ${ready ? '' : 'btn-primary'}`, null, { 'aria-pressed': ready ? 'true' : 'false' })),
        h('p', { class: 'muted small center', text: 'The host picks the mode and starts.' }));
    }
  };

  const unsub = room.subscribe(draw);
  draw();
  return () => unsub();
}

function settingsCard(room: Room, s: LobbyState, count: number) {
  const mode = getMode(s.settings.mode)!;
  const cfg = { ...mode.defaultConfig(), ...s.settings.cfg };
  if (!room.isHost) {
    const lines = mode.fields.map((f) =>
      f.key === 'target' && cfg.target === 'custom' ? `Target: ${cfg.custom ?? '5.00'} s` : `${f.label}: ${f.options.find((o) => o.value === cfg[f.key])?.label ?? cfg[f.key]}`);
    return h('section', { class: 'card' }, h('h2', { text: 'Game' }),
      h('p', {}, h('b', { text: `${mode.icon} ${mode.title}` }), ` · ${mode.blurb}`),
      lines.length ? h('p', { class: 'muted', text: lines.join(' · ') }) : null,
      s.settings.teams ? h('p', { class: 'muted', text: 'Teams on' }) : null,
      tierLegend(true));
  }
  const grid = h('div', { class: 'mode-grid compact' }, ...MODES.map((m) => modeCard(m, 'online', count, s.settings.teams && m.teams, m.id === mode.id, () => room.updateSettings({ mode: m.id }))));
  const fields = mode.fields.flatMap((f) => [
    segmented(f.label, f.options, cfg[f.key] ?? f.options[0].value, (v) => room.updateSettings({ cfg: { [f.key]: v } })),
    f.key === 'target' && cfg.target === 'custom' ? customTargetField(cfg.custom, (v) => room.updateSettings({ cfg: { custom: v } })) : null,
  ]);
  const teams = mode.teams
    ? h('div', {},
        segmented('Teams', [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }], s.settings.teams ? 'on' : 'off', (v) => room.updateSettings({ teams: v === 'on' })),
        s.settings.teams ? h('div', { class: 'row' }, btn('Even split', () => room.teamPreset('even'), 'btn small'), btn('Random split', () => room.teamPreset('random'), 'btn small')) : null,
        s.settings.teams ? h('p', { class: 'muted small', text: 'Players pick a side in “Choose your team”. Uneven teams (like 1 v 4) play as repeated 1v1 duels.' }) : null)
    : null;
  let tttPick: HTMLElement | null = null;
  if (mode.id === 'tictactoe' && !s.settings.teams && count > 2) {
    const ps = sortedPlayers(s).filter((p) => p.connected);
    const x = cfg.x && s.players[cfg.x] ? cfg.x : ps[0]?.id;
    const o = cfg.o && s.players[cfg.o] && cfg.o !== x ? cfg.o : ps.find((p) => p.id !== x)?.id;
    const sel = (label: string, val: string | undefined, key: 'x' | 'o') => {
      const el = h('select', { attrs: { 'aria-label': label } }, ...ps.map((p) => h('option', { attrs: { value: p.id, selected: p.id === val }, text: p.name })));
      el.addEventListener('change', () => room.updateSettings({ cfg: { [key]: el.value } }));
      return h('label', { class: 'field' }, h('span', { class: 'field-label', text: label }), el);
    };
    tttPick = h('div', {}, sel('Player X', x, 'x'), sel('Player O', o, 'o'), h('p', { class: 'muted small', text: 'Everyone else spectates.' }));
  }
  const f = fits(mode, 'online', count, s.settings.teams);
  return h('section', { class: 'card' }, h('h2', { text: 'Game (host)' }), grid, !f.ok ? h('p', { class: 'warn small', text: `${mode.title} ${f.reason}` }) : null, ...fields, teams, tttPick, tierLegend(true));
}

// ------------------------------------------------------------------ game

export function renderOnlineGame(root: HTMLElement, code: string): () => void {
  const room = guard(code, 'playing');
  if (!room) return () => {};
  const banner = h('div');
  const head = h('div');
  const top = h('div');
  const arena = h('div');
  const stage = h('div', { class: 'stage' });
  const side = h('div');
  let stageKey = '';
  let handle: AttemptHandle | null = null;
  let recordedGame = -1;
  root.appendChild(h('main', { class: 'screen play online-game wide' }, banner, head,
    h('div', { class: 'game-grid' }, h('div', { class: 'game-main' }, arena, top, stage), h('aside', { class: 'game-side', attrs: { 'aria-label': 'Standings' } }, side))));

  const draw = () => {
    if (room.hostLeft) return hostLeft(root, room);
    if (redirectByStatus(room, 'playing')) return;
    const s = room.state!;
    const g = s.game;
    clear(banner);
    const b = connBanner(room);
    if (b) banner.appendChild(b);
    if (!g) return;
    const sum = g.summary;
    clear(head);
    const watching = !sum.standings.some((r) => r.pid === room.playerId);
    head.appendChild(h('header', { class: 'bar' },
      btn('✕', () => { if (confirm('Leave the room?')) { online.close(); navigate('#/'); } }, 'btn btn-ghost', 'uiClick', { 'aria-label': 'Leave room' }),
      h('div', { class: 'bar-title' }, h('b', { text: sum.title }), h('small', { text: `${sum.roundLabel}${sum.info ? ' · ' + sum.info : ''}` })),
      tvToggle()));
    if (watching) head.appendChild(h('p', { class: 'watch-banner', text: '👀 Watching live. You will be dealt in next game (unless set to Just watch).' }));
    clear(side);
    side.appendChild(standingsEl(sum, { crowns: crownHolders(s), me: room.playerId }));

    const task = room.myTask();
    if (sum.modeId === 'guess' || sum.modeId === 'party') pressCue(g, room.playerId);
    const key = sum.phase === 'reveal' ? `reveal:${sum.roundLabel}:${sum.reveal?.title}:${sum.reveal?.note}` : task ? `task:${task.id}:${task.fuseMs ?? ''}` : `wait:${g.tasks.map((t) => t.id).join(',')}`;
    clear(arena);
    const live = liveClocksEl(s, room.playerId);
    if (live) arena.appendChild(live);
    clear(top);
    if (!task || task.kind !== 'pick') {
      const bv = boardSummaryEl(sum);
      if (bv && (sum.phase !== 'play' || !task)) top.appendChild(bv);
    }
    // after my result, keep it on screen while others finish (only the waiting list changes)
    if (key === stageKey || (stageKey.startsWith('done:') && key.startsWith('wait:'))) {
      // only refresh the waiting list
      const w = stage.querySelector('.waiting');
      if (w) w.replaceWith(waitingEl(s, g.tasks));
      return;
    }
    // a running attempt is never torn down by an unrelated update
    if (handle && stageKey.startsWith('task:') && key.startsWith('wait:') && stage.querySelector('.attempt')) return;
    stageKey = key;
    handle?.cancel();
    handle = null;
    clear(stage);
    if (sum.phase === 'reveal') {
      stage.appendChild(revealEl(sum));
      revealCue(sum, room.playerId);
      if (room.isHost) stage.appendChild(primary(btn('Next', () => room.next(), 'btn btn-primary btn-wide')));
      else stage.appendChild(h('p', { class: 'muted center', text: 'Next round starts soon…' }));
      return;
    }
    if (task) {
      handle = runAttempt(stage, task, { board: sum.board, playerColor: room.me()?.color, onStart: () => room.reportStart(task.id), waitForGo: task.syncGo ? (cb) => room.onGo(task.id, cb) : undefined });
      const t: Task = task;
      handle.done.then((o) => {
        handle = null;
        if (t.kind !== 'pick') {
          if (t.kind === 'stop' && t.targetMs !== undefined) recordAttempt(o.signedSec ?? NaN, o.tier === 'miss');
          // Show my own result first. Submitting can redraw at once (the host scores locally, and the last
          // result triggers the reveal), and that reveal must replace this screen, not be painted over by it.
          clear(stage);
          stageKey = `done:${t.id}`;
          stage.appendChild(outcomeEl(o));
          if (o.tier) revealSound(o.tier, 600);
          stage.appendChild(waitingEl(room.state!, room.state!.game?.tasks ?? []));
        }
        room.submitResult(t.id, o.result);
      });
      return;
    }
    stage.appendChild(waitingEl(s, g.tasks));
  };

  const unsub = room.subscribe(() => {
    draw();
    const s = room.state;
    if (s?.status === 'finished' && s.game && recordedGame !== s.game.gameNo) {
      recordedGame = s.game.gameNo;
      recordGame(s.settings.mode, s.game.summary, room.playerId, { online: true });
    }
  });
  draw();
  return () => {
    unsub();
    handle?.cancel();
  };
}

/**
 * Everyone's clock, side by side. Clocks are blind, so a running clock shows dashes and a steady lamp;
 * times appear for everyone at the reveal, so nobody gets a cue from another player's stop.
 */
/** Guess the Time, taking turns: sound when the presser starts and stops, so everyone can time it. */
let pressSeen: string | null = null;
function pressCue(g: NonNullable<LobbyState['game']>, me: string) {
  const press = g.tasks.find((t) => t.id.endsWith(':press'));
  if (press && press.pid !== me) {
    const lv = g.live?.[press.pid];
    if (lv?.task === press.id && lv.st === 'run' && pressSeen !== press.id) {
      pressSeen = press.id;
      play('go');
    }
  } else if (pressSeen && !g.tasks.some((t) => t.id === pressSeen)) {
    pressSeen = null;
    play('buzzPress');
  }
}

function liveClocksEl(s: LobbyState, me: string) {
  const g = s.game;
  if (!g) return null;
  const sum = g.summary;
  const pids = sum.standings.map((r) => r.pid).filter((pid) => s.players[pid]);
  if (pids.length < 2 || sum.modeId === 'tictactoe') return null;
  const rows = sum.reveal?.rows ?? [];
  const panels = pids.map((pid) => {
    const p = s.players[pid];
    const pending = g.tasks.find((t) => t.pid === pid);
    const lv = g.live?.[pid];
    let st = 'idle';
    let text = '--:--:--';
    let note = 'Waiting';
    if (sum.phase !== 'play') {
      const row = rows.find((r) => r.pid === pid && !r.name.startsWith('Team '));
      const m = row?.sub?.match(/(\d+\.\d\d)(?: s)?$/);
      if (row) {
        st = `shown tier-${row.tier ?? 'none'}`;
        text = m ? fmtLed(Number(m[1]) * 1000) : '--:--:--';
        note = row.main;
      }
    } else if (pending) {
      const running = lv?.task === pending.id && lv.st === 'run';
      st = running ? 'run' : 'ready';
      text = running ? '--:--:--' : fmtLed(0);
      note = running ? 'Running' : 'Ready';
    } else if (lv?.st === 'done') {
      st = 'done';
      note = 'Locked in';
    }
    return h('div', { class: `mini-clock ${st}${pid === me ? ' me' : ''}`, style: { '--c': colorById(p.color).hex } },
      h('div', { class: 'mini-head' }, h('span', { class: 'mini-dot' }), h('b', { text: pid === me ? `${p.name} (you)` : p.name })),
      h('div', { class: 'clock led mini', style: { '--led': ledHex(p.color) } }, h('span', { class: 'led-lamp' }), h('span', { class: 'led-ghost', text: '88:88:88' }), h('span', { class: 'led-digits', text })),
      h('small', { class: 'mini-note', text: note }));
  });
  return h('section', { class: 'live-clocks', attrs: { 'aria-label': 'Live clocks' } }, ...panels);
}

/** Big-screen layout for a TV or laptop that everyone looks at. Remembered for this tab. */
export function tvToggle() {
  const on = () => document.documentElement.classList.contains('tv');
  const b = btn(on() ? '📺 Exit big screen' : '📺 Big screen', () => {
    const next = !on();
    document.documentElement.classList.toggle('tv', next);
    sessionStorage.setItem('tv', next ? '1' : '');
    b.textContent = next ? '📺 Exit big screen' : '📺 Big screen';
  }, 'btn small btn-ghost tv-btn', 'uiToggle');
  return b;
}

function waitingEl(s: LobbyState, tasks: Task[]) {
  const names = tasks.map((t) => s.players[t.pid]?.name ?? '?');
  const press = tasks.find((t) => t.id.endsWith(':press'));
  if (press) {
    const running = s.game?.live?.[press.pid]?.task === press.id && s.game.live[press.pid].st === 'run';
    const who = s.players[press.pid]?.name ?? '?';
    return h('p', { class: 'waiting center', attrs: { 'aria-live': 'polite' }, text: running ? `${who} started the clock. Count in your head until it buzzes!` : `${who} is about to press START. Get ready to count.` });
  }
  return h('p', { class: 'waiting muted center', attrs: { 'aria-live': 'polite' }, text: names.length ? `Waiting for ${[...new Set(names)].join(', ')}…` : 'Waiting…' });
}

function revealCue(sum: Summary, me: string) {
  const rows = sum.reveal?.rows ?? [];
  play('drumRoll', { volume: 0.6 });
  setTimeout(() => {
    if (rows.some((r) => r.tag === 'Eliminated')) play('eliminated', { volume: rows.find((r) => r.tag === 'Eliminated')!.pid === me ? 1 : 0.4 });
    else if (rows.some((r) => r.tag === 'Life lost')) play('lifeLost');
    else if (rows.some((r) => r.tag === 'Sudden death')) play('suddenDeath');
    else if (rows.some((r) => r.tag === 'Claims cell' || r.tag === 'Steals cell')) play('cellClaimed');
    else if (sum.modeId === 'tictactoe') play('cellFailed');
    else if (rows.some((r) => r.tag === 'Wins duel')) play('teamPoint');
    else if (rows[0]?.pid === me) play('roundWin');
    else play('revealOk', { volume: 0.4 });
  }, 900);
  announce(`${sum.reveal?.title ?? 'Reveal'}. ${rows.map((r) => `${r.name} ${r.main}`).join(', ')}`);
}

function hostLeft(root: HTMLElement, room: Room) {
  clear(root);
  const g = room.state?.game;
  root.appendChild(h('main', { class: 'screen' },
    h('section', { class: 'final' }, h('p', { class: 'final-kicker', text: 'Room closed' }), h('h2', { class: 'final-head', text: 'Host left' }), h('p', { class: 'muted', text: 'Scores so far:' })),
    g ? standingsEl(g.summary) : null,
    btn('Back to home', () => { online.close(); navigate('#/'); }, 'btn btn-primary btn-wide')));
  play('error');
}

// ------------------------------------------------------------------ results

export function renderResults(root: HTMLElement, code: string): () => void {
  const room = guard(code, 'finished');
  if (!room) return () => {};
  let played = false;
  const draw = () => {
    if (room.hostLeft) return hostLeft(root, room);
    if (redirectByStatus(room, 'finished')) return;
    const s = room.state!;
    clear(root);
    const sum = s.game?.summary;
    const winners = sum?.winners.map((id) => s.players[id]?.name ?? '?') ?? [];
    const headline = sum?.headline ?? (sum?.winnerTeam ? `${TEAM_INFO[sum.winnerTeam].name} wins!` : winners.length === 1 ? `${winners[0]} wins!` : winners.length ? `Tie: ${winners.join(' & ')}` : 'Game over');
    root.appendChild(h('main', { class: 'screen results wide' },
      connBanner(room),
      h('div', { class: 'row results-tools' }, tvToggle()),
      h('section', { class: 'final' }, h('p', { class: 'final-kicker', text: sum?.title ?? 'Results' }), h('h2', { class: 'final-head', text: headline })),
      sum ? boardSummaryEl(sum) : null,
      sum ? podiumEl(sum) : null,
      sum ? standingsEl(sum, { crowns: crownHolders(s), me: room.playerId }) : null,
      sum ? h('div', { class: 'row center-row' }, btn('📤 Share result image', () => shareResultImage(sum, headline, APP_NAME), 'btn small')) : null,
      sessionBoard(s),
      h('div', { class: 'sticky-cta' },
        room.isHost
          ? primary(btn(s.settings.teams ? 'Rematch (same teams)' : 'Rematch', () => {
              const r = room.rematch();
              if (r.ok) play('startCountdown');
              else toast(`Back in the lobby: ${r.reason ?? 'could not start'}`, 'error');
            }, 'btn btn-primary btn-wide'))
          : h('p', { class: 'muted center', text: 'Waiting for the host to start a rematch…' }),
        room.isHost ? btn('Back to lobby (change mode or teams)', () => room.playAgain(), 'btn btn-wide') : null,
        btn('Leave room', () => { online.close(); navigate('#/'); }, 'btn btn-ghost btn-wide'))));
    if (!played && sum) {
      played = true;
      announce(headline);
      if (sum.winners.length) confetti();
      if (!sum.winners.length) play('revealOk');
      else if (sum.winners.includes(room.playerId)) {
        play('gameWinFanfare');
        play('crowdCheer');
      } else play('gameLoseTrombone');
    }
  };
  const unsub = room.subscribe(draw);
  draw();
  return () => unsub();
}
