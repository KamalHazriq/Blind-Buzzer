import { getSettings } from '../core/storage';

export function applyMotion() {
  const pref = getSettings().reducedMotion;
  const sys = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reduce = pref === 'on' || (pref === 'auto' && sys);
  document.documentElement.dataset.motion = reduce ? 'reduce' : 'full';
  // theme rides along: every caller of applyMotion is a settings change or startup
  const theme = getSettings().theme;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f4f6f8' : '#05070a');
}
