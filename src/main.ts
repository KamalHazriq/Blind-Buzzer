import './styles.css';
import { APP_NAME } from './config';
import { getSettings } from './core/storage';
import { setUnlockHandler } from './game/progress';
import type { Room } from './net/room';
import { online } from './net/session';
import { play, unlockAudio } from './sfx';
import { clear, toast } from './ui/dom';
import { applyMotion } from './ui/motion';
import { renderHome, renderLocalPlay, renderSetup } from './ui/screens/local';
import { renderAchievements, renderDaily, renderIntro, renderSettings, renderStats } from './ui/screens/misc';
import { renderJoin, renderLobby, renderOnlineEntry, renderOnlineGame, renderResults } from './ui/screens/online';

document.title = APP_NAME;
applyMotion();
matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', applyMotion);

const app = document.getElementById('app')!;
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
  switch (a) {
    case undefined:
      if (!getSettings().introDone) return renderIntro(app);
      return renderHome(app);
    case 'setup':
      return renderSetup(app, b ?? 'closest');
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
    case 'intro':
      return renderIntro(app);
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
