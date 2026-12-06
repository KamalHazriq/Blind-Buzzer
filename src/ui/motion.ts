import { getSettings } from '../core/storage';

export function applyMotion() {
  const pref = getSettings().reducedMotion;
  const sys = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reduce = pref === 'on' || (pref === 'auto' && sys);
  document.documentElement.dataset.motion = reduce ? 'reduce' : 'full';
}
