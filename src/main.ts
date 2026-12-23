import './styles.css';
import { APP_NAME } from './config';
import { setUnlockHandler } from './game/progress';
import type { Room } from './net/room';
import { online } from './net/session';
import { play, unlockAudio } from './sfx';
import { lastBuzzAt } from './ui/attempt';
import { clear, toast } from './ui/dom';
import { applyMotion } from './ui/motion';
import { renderHome, renderLocalPlay, renderSetup } from './ui/screens/local';
import { renderAchievements, renderDaily, renderSettings, renderStats } from './ui/screens/misc';
import { renderJoin, renderLobby, renderOnlineEntry, renderOnlineGame, renderResults } from './ui/screens/online';

document.title = APP_NAME;
applyMotion();
matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', applyMotion);

const shell = document.getElementById('app')!;
const NAV: [string, string, string][] = [
  ['', 'Play', '▶'],
  ['daily', 'Daily', '◷'],
  ['online', 'Online', '◎'],
  ['stats', 'Stats', '▤'],
  ['achievements', 'Awards', '★'],
  ['settings', 'Settings', '⚙'],
];
const nav = document.createElement('header');
nav.className = 'topnav';
const brand = document.createElement('a');
brand.className = 'brand';
brand.href = '#/';
const dot = document.createElement('span');
dot.className = 'brand-dot';
dot.setAttribute('aria-hidden', 'true');
brand.append(dot, document.createTextNode(APP_NAME));
const links = document.createElement('nav');
links.className = 'navlinks';
links.setAttribute('aria-label', 'Main');
for (const [path, label, icon] of NAV) {
  const a = document.createElement('a');
  a.href = `#/${path}`;
  a.dataset.path = path;
  const i = document.createElement('span');
  i.className = 'nav-icon';
  i.setAttribute('aria-hidden', 'true');
  i.textContent = icon;
  a.append(i, document.createTextNode(label));
  links.appendChild(a);
}
nav.append(brand, links);
const app = document.createElement('div');
app.id = 'view';
shell.append(nav, app);
// in-game screens hide the nav so nothing distracts from the buzzer
const IN_GAME = new Set(['play', 'game', 'join', 'lobby', 'results']);
let cleanup: (() => void) | void = undefined;

function route() {
  if (typeof cleanup === 'function') cleanup();
  cleanup = undefined;
  clear(app);
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = raw.split('?');
  const params = new URLSearchParams(query);
  const parts = path.split('/').filter(Boolean);
  const [a, b] = parts;
  window.scrollTo(0, 0);
  nav.hidden = IN_GAME.has(a ?? '');
  // big-screen view only applies inside an online room
  document.documentElement.classList.toggle('tv', ['game', 'results', 'lobby'].includes(a ?? '') && sessionStorage.getItem('tv') === '1');
  const section = a === 'setup' ? '' : a ?? '';
  links.querySelectorAll('a').forEach((l) => (l.dataset.path === section ? l.setAttribute('aria-current', 'page') : l.removeAttribute('aria-current')));
  switch (a) {
    case undefined:
      return renderHome(app);
    case 'setup':
      return renderSetup(app, b ?? 'closest', params.has('solo'));
    case 'play':
      cleanup = renderLocalPlay(app);
      return;
    case 'daily':
      cleanup = renderDaily(app);
      return;
    case 'stats':
      return renderStats(app);
    case 'achievements':
      return renderAchievements(app);
    case 'settings':
      return renderSettings(app);
    case 'online':
      return renderOnlineEntry(app);
    case 'join':
      cleanup = renderJoin(app, params.get('code') ?? b ?? '');
      return;
    case 'lobby':
      cleanup = renderLobby(app, b ?? '');
      return;
    case 'game':
      cleanup = renderOnlineGame(app, b ?? '');
      return;
    case 'results':
      cleanup = renderResults(app, b ?? '');
      return;
    default:
      return renderHome(app);
  }
}

window.addEventListener('hashchange', route);
route();

// Desktop: Space (or Enter) is the default key. During a round it is the buzzer (handled in attempt.ts);
// otherwise it presses the screen's main action, marked with data-primary.
const keyboardDevice = matchMedia('(hover: hover) and (pointer: fine)');
const syncDevice = () => document.documentElement.classList.toggle('kbd', keyboardDevice.matches);
syncDevice();
keyboardDevice.addEventListener?.('change', syncDevice);
window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.code !== 'Space' && e.key !== ' ' && e.key !== 'Enter') return;
  const t = e.target as HTMLElement | null;
  // focused controls keep their own Space/Enter behaviour
  if (t && t !== document.body && t.closest('button, a, input, select, textarea, summary, [contenteditable]')) return;
  if (document.querySelector('.buzzer:not([disabled])')) return;
  if (performance.now() - lastBuzzAt < 700) return; // a fast second press must not skip the result
  const btns = [...document.querySelectorAll<HTMLButtonElement>('[data-primary]')].filter((b) => !b.disabled && b.offsetParent !== null);
  const b = btns[btns.length - 1];
  if (!b) return;
  e.preventDefault();
  b.click();
});

// first gesture unlocks audio
const unlock = () => {
  unlockAudio();
  window.removeEventListener('pointerdown', unlock, true);
  window.removeEventListener('keydown', unlock, true);
};
window.addEventListener('pointerdown', unlock, true);
window.addEventListener('keydown', unlock, true);

setUnlockHandler((a) => {
  play('achievementUnlocked');
  toast(`Achievement unlocked: ${a.icon} ${a.title}`, 'success');
});

// room events -> sounds and toasts (other players' sounds play quieter)
let wired: Room | null = null;
let unwire = () => {};
online.subscribe(() => {
  const r = online.room;
  if (r === wired) return;
  unwire();
  wired = r;
  if (!r) return;
  unwire = r.onEvent((type, text) => {
    switch (type) {
      case 'playerJoin':
        play('playerJoin', { volume: 0.6 });
        if (text) toast(`${text} joined`);
        break;
      case 'playerLeave':
        play('playerLeave', { volume: 0.6 });
        if (text) toast(`${text} left`);
        break;
      case 'hostHandover':
        play('hostHandover');
        if (text) toast(text);
        break;
      case 'crownChange':
        play('crownChange');
        break;
      case 'otherResult':
        play('buzzPress', { volume: 0.4 });
        break;
      case 'gameStart':
        play('startCountdown');
        break;
      case 'toast':
        if (text) toast(text);
        break;
      case 'error':
        if (text) toast(text, 'error');
        break;
    }
  });
});

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
