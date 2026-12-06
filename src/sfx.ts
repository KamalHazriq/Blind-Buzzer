/**
 * All sounds are synthesised live with Web Audio. No audio files.
 * play(event, { volume, pitch }) with a master volume, mute, category toggles,
 * a voice limit and per-event throttling so a flood of events cannot clip.
 */
import { getSettings } from './core/storage';

export type SfxEvent =
  // round
  | 'roundIntro' | 'countdownBeep' | 'go' | 'tick' | 'hideWhoosh' | 'runningLoop'
  // buzzer and results
  | 'buzzPress' | 'drumRoll' | 'revealPerfect' | 'revealGreat' | 'revealGood' | 'revealOk' | 'revealMiss'
  | 'newBest' | 'crowdGroan' | 'crowdCheer'
  // game events
  | 'eliminated' | 'lifeLost' | 'suddenDeath' | 'bombHoldLoop' | 'bombExplode' | 'bombPass' | 'cellClaimed'
  | 'cellFailed' | 'teamPoint' | 'roundWin' | 'gameWinFanfare' | 'gameLoseTrombone' | 'streakUp'
  | 'achievementUnlocked' | 'dailyComplete'
  // lobby and ui
  | 'playerJoin' | 'playerLeave' | 'readyOn' | 'readyOff' | 'hostHandover' | 'startCountdown' | 'crownChange'
  | 'uiClick' | 'uiToggle' | 'toast' | 'error' | 'copySuccess';

export type SfxCategory = 'ui' | 'game' | 'crowd';

const CATEGORY: Partial<Record<SfxEvent, SfxCategory>> = {
  crowdGroan: 'crowd', crowdCheer: 'crowd',
  playerJoin: 'ui', playerLeave: 'ui', readyOn: 'ui', readyOff: 'ui', hostHandover: 'ui', crownChange: 'ui',
  uiClick: 'ui', uiToggle: 'ui', toast: 'ui', error: 'ui', copySuccess: 'ui',
};
export const categoryOf = (e: SfxEvent): SfxCategory => CATEGORY[e] ?? 'game';

const VIBRATE: Partial<Record<SfxEvent, number | number[]>> = {
  buzzPress: 25, revealPerfect: [40, 40, 40, 40, 120], revealMiss: [120], bombExplode: [300, 60, 200],
  eliminated: [200], go: 30, cellClaimed: 30, gameWinFanfare: [60, 40, 60, 40, 160], error: [60, 40, 60],
};

export interface PlayOpts {
  volume?: number;
  pitch?: number;
}

let ac: AudioContext | null = null;
let master: GainNode | null = null;
let voices = 0;
const MAX_VOICES = 14;
const lastPlayed = new Map<SfxEvent, number>();
const THROTTLE_MS = 45;

function ctx(): AudioContext | null {
  if (ac) return ac;
  const AC = (globalThis as any).AudioContext || (globalThis as any).webkitAudioContext;
  if (!AC) return null;
  ac = new AC() as AudioContext;
  master = ac.createGain();
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -10;
  master.connect(comp).connect(ac.destination);
  return ac;
}

/** Call from the first user gesture. */
export function unlockAudio() {
  const c = ctx();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
}

let noiseBuf: AudioBuffer | null = null;
function noiseBuffer(c: AudioContext) {
  if (noiseBuf) return noiseBuf;
  noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

interface ToneOpts {
  type?: OscillatorType;
  gain?: number;
  to?: number;
  attack?: number;
  vibrato?: number;
}

function track(node: AudioScheduledSourceNode, out: GainNode) {
  voices++;
  node.onended = () => {
    voices--;
    out.disconnect();
  };
}

/** Sound packs reshape every synthesized tone: retro forces square waves, soft uses sine waves a bit lower and quieter. */
let pack: 'arcade' | 'retro' | 'soft' = 'arcade';

function tone(c: AudioContext, dest: AudioNode, f: number, t: number, dur: number, o: ToneOpts = {}) {
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = pack === 'retro' ? 'square' : pack === 'soft' ? 'sine' : o.type ?? 'sine';
  if (pack === 'soft') {
    f *= 0.85;
    if (o.to) o = { ...o, to: o.to * 0.85, gain: (o.gain ?? 0.3) * 0.7 };
    else o = { ...o, gain: (o.gain ?? 0.3) * 0.7 };
  } else if (pack === 'retro') o = { ...o, gain: (o.gain ?? 0.3) * 0.55 };
  osc.frequency.setValueAtTime(f, t);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t + dur);
  if (o.vibrato) {
    const lfo = c.createOscillator();
    const lg = c.createGain();
    lfo.frequency.value = 6;
    lg.gain.value = o.vibrato;
    lfo.connect(lg).connect(osc.frequency);
    lfo.start(t);
    lfo.stop(t + dur + 0.05);
  }
  const peak = o.gain ?? 0.3;
  const a = o.attack ?? 0.005;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(dest);
  osc.start(t);
  osc.stop(t + dur + 0.05);
  track(osc, g);
}

interface NoiseOpts {
  gain?: number;
  filter?: BiquadFilterType;
  f?: number;
  to?: number;
  q?: number;
  attack?: number;
}

function noise(c: AudioContext, dest: AudioNode, t: number, dur: number, o: NoiseOpts = {}) {
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c);
  src.loop = true;
  const filt = c.createBiquadFilter();
  filt.type = o.filter ?? 'lowpass';
  filt.frequency.setValueAtTime(o.f ?? 2000, t);
  if (o.to) filt.frequency.exponentialRampToValueAtTime(o.to, t + dur);
  filt.Q.value = o.q ?? 1;
  const g = c.createGain();
  const a = o.attack ?? 0.005;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(o.gain ?? 0.3, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(filt).connect(g).connect(dest);
  src.start(t);
  src.stop(t + dur + 0.05);
  track(src, g);
}

const N = (semis: number, base = 440) => base * Math.pow(2, semis / 12);

type Recipe = (c: AudioContext, d: AudioNode, t: number, p: number) => void;

const arp = (notes: number[], step: number, dur: number, type: OscillatorType = 'triangle', gain = 0.22): Recipe => (c, d, t, p) =>
  notes.forEach((n, i) => tone(c, d, N(n) * p, t + i * step, dur, { type, gain }));

const R: Record<Exclude<SfxEvent, 'runningLoop' | 'bombHoldLoop'>, Recipe> = {
  roundIntro: arp([0, 4, 7], 0.09, 0.18, 'square', 0.12),
  countdownBeep: (c, d, t, p) => tone(c, d, 660 * p, t, 0.12, { type: 'square', gain: 0.14 }),
  go: (c, d, t, p) => tone(c, d, 990 * p, t, 0.35, { type: 'square', gain: 0.16 }),
  tick: (c, d, t) => noise(c, d, t, 0.03, { filter: 'highpass', f: 4000, gain: 0.12 }),
  hideWhoosh: (c, d, t) => noise(c, d, t, 0.45, { filter: 'bandpass', f: 3000, to: 300, q: 2, gain: 0.25, attack: 0.05 }),
  buzzPress: (c, d, t, p) => {
    tone(c, d, 180 * p, t, 0.12, { type: 'square', gain: 0.22, to: 120 });
    noise(c, d, t, 0.04, { filter: 'highpass', f: 2500, gain: 0.25 });
  },
  drumRoll: (c, d, t) => {
    for (let i = 0; i < 22; i++) noise(c, d, t + i * 0.045, 0.04, { filter: 'bandpass', f: 1800, q: 1.5, gain: 0.08 + i * 0.008 });
  },
  revealPerfect: (c, d, t, p) => {
    arp([0, 4, 7, 12, 16, 19, 24], 0.06, 0.3, 'triangle', 0.2)(c, d, t, p);
    for (let i = 0; i < 8; i++) tone(c, d, N(36 + ((i * 5) % 12)) * p, t + 0.35 + i * 0.04, 0.12, { gain: 0.06 });
  },
  revealGreat: arp([0, 4, 7, 12], 0.07, 0.25),
  revealGood: arp([0, 4, 7], 0.08, 0.22),
  revealOk: arp([0, 5], 0.1, 0.22, 'sine', 0.2),
  revealMiss: (c, d, t, p) => {
    [0, -1, -2].forEach((n, i) => tone(c, d, N(n - 12) * p, t + i * 0.28, 0.26, { type: 'sawtooth', gain: 0.12 }));
    tone(c, d, N(-15) * p, t + 0.84, 0.6, { type: 'sawtooth', gain: 0.12, vibrato: 8 });
  },
  newBest: (c, d, t, p) => [0, 7, 12].forEach((n) => tone(c, d, N(n + 12) * p, t, 1.0, { gain: 0.12 })),
  crowdGroan: (c, d, t) => {
    noise(c, d, t, 1.1, { filter: 'bandpass', f: 500, to: 200, q: 4, gain: 0.25, attack: 0.15 });
    tone(c, d, 160, t, 1.0, { type: 'sawtooth', to: 90, gain: 0.05, attack: 0.1 });
  },
  crowdCheer: (c, d, t) => noise(c, d, t, 1.6, { filter: 'bandpass', f: 1200, to: 2500, q: 0.7, gain: 0.3, attack: 0.3 }),
  eliminated: (c, d, t, p) => {
    tone(c, d, 600 * p, t, 0.5, { type: 'sawtooth', to: 80, gain: 0.15 });
    tone(c, d, 60, t + 0.5, 0.3, { gain: 0.4, to: 40 });
  },
  lifeLost: (c, d, t, p) => tone(c, d, 400 * p, t, 0.3, { type: 'square', to: 200, gain: 0.12 }),
  suddenDeath: (c, d, t, p) => {
    for (let i = 0; i < 4; i++) tone(c, d, (i % 2 ? 700 : 900) * p, t + i * 0.16, 0.14, { type: 'square', gain: 0.12 });
  },
  bombExplode: (c, d, t) => {
    noise(c, d, t, 1.2, { filter: 'lowpass', f: 3000, to: 100, gain: 0.6 });
    tone(c, d, 90, t, 1.0, { to: 30, gain: 0.6 });
  },
  bombPass: (c, d, t, p) => tone(c, d, 520 * p, t, 0.12, { type: 'triangle', to: 780, gain: 0.18 }),
  cellClaimed: (c, d, t, p) => {
    tone(c, d, N(7, 880) * p, t, 0.08, { type: 'square', gain: 0.1 });
    tone(c, d, N(12, 880) * p, t + 0.08, 0.25, { type: 'square', gain: 0.1 });
  },
  cellFailed: (c, d, t, p) => tone(c, d, 110 * p, t, 0.35, { type: 'sawtooth', gain: 0.14 }),
  teamPoint: arp([0, 7], 0.08, 0.2, 'square', 0.1),
  roundWin: arp([0, 4, 7, 12], 0.08, 0.2, 'square', 0.1),
  gameWinFanfare: (c, d, t, p) => {
    arp([0, 4, 7, 12], 0.12, 0.3, 'square', 0.1)(c, d, t, p);
    [0, 4, 7, 12].forEach((n) => tone(c, d, N(n) * p, t + 0.5, 1.2, { type: 'triangle', gain: 0.1 }));
  },
  gameLoseTrombone: (c, d, t, p) =>
    [0, -1, -2, -3].forEach((n, i) => tone(c, d, N(n - 5, 220) * p, t + i * 0.35, i === 3 ? 0.9 : 0.32, { type: 'sawtooth', gain: 0.12, vibrato: i === 3 ? 6 : 0 })),
  streakUp: arp([0, 2, 4, 7], 0.05, 0.15, 'triangle', 0.15),
  achievementUnlocked: (c, d, t, p) => [12, 19, 24].forEach((n, i) => tone(c, d, N(n) * p, t + i * 0.1, 0.8, { gain: 0.12 })),
  dailyComplete: arp([0, 7, 12, 19], 0.1, 0.4, 'triangle', 0.15),
  playerJoin: (c, d, t, p) => tone(c, d, 500 * p, t, 0.15, { type: 'triangle', to: 900, gain: 0.15 }),
  playerLeave: (c, d, t, p) => tone(c, d, 800 * p, t, 0.18, { type: 'triangle', to: 400, gain: 0.15 }),
  readyOn: (c, d, t, p) => tone(c, d, 880 * p, t, 0.1, { type: 'square', gain: 0.08 }),
  readyOff: (c, d, t, p) => tone(c, d, 440 * p, t, 0.1, { type: 'square', gain: 0.08 }),
  hostHandover: arp([0, 5, 9], 0.08, 0.2, 'triangle', 0.15),
  startCountdown: (c, d, t, p) => {
    [0, 1, 2].forEach((i) => tone(c, d, 660 * p, t + i * 0.5, 0.12, { type: 'square', gain: 0.12 }));
    tone(c, d, 990 * p, t + 1.5, 0.35, { type: 'square', gain: 0.14 });
  },
  crownChange: arp([0, 4, 7, 11, 12], 0.06, 0.25, 'square', 0.08),
  uiClick: (c, d, t, p) => tone(c, d, 1200 * p, t, 0.03, { type: 'square', gain: 0.05 }),
  uiToggle: (c, d, t, p) => tone(c, d, 900 * p, t, 0.05, { type: 'triangle', gain: 0.1 }),
  toast: (c, d, t, p) => tone(c, d, 1040 * p, t, 0.12, { gain: 0.1 }),
  error: (c, d, t, p) => [0, 0.14].forEach((dt) => tone(c, d, 200 * p, t + dt, 0.1, { type: 'square', gain: 0.1 })),
  copySuccess: arp([0, 7], 0.06, 0.12, 'triangle', 0.12),
};

function allowed(e: SfxEvent): { ok: boolean; vol: number } {
  const s = getSettings();
  pack = s.soundPack;
  if (s.muted) return { ok: false, vol: 0 };
  const cat = categoryOf(e);
  if ((cat === 'ui' && !s.catUi) || (cat === 'game' && !s.catGame) || (cat === 'crowd' && !s.catCrowd)) return { ok: false, vol: 0 };
  return { ok: true, vol: s.volume };
}

export function vibrate(e: SfxEvent) {
  const pat = VIBRATE[e];
  if (!pat || !getSettings().vibration) return;
  try {
    navigator.vibrate?.(pat);
  } catch {
    /* ignore */
  }
}

/** Play a one-shot. Other players' events should pass volume ~0.4. */
export function play(e: SfxEvent, opts: PlayOpts = {}) {
  if (e === 'runningLoop' || e === 'bombHoldLoop') {
    startLoop(e);
    return;
  }
  if ((opts.volume ?? 1) >= 0.99) vibrate(e);
  const { ok, vol } = allowed(e);
  if (!ok) return;
  const c = ctx();
  if (!c || !master) return;
  const nowMs = performance.now();
  if (nowMs - (lastPlayed.get(e) ?? 0) < THROTTLE_MS) return;
  if (voices >= MAX_VOICES) return;
  lastPlayed.set(e, nowMs);
  master.gain.value = vol;
  const bus = c.createGain();
  bus.gain.value = Math.max(0, Math.min(1, opts.volume ?? 1));
  bus.connect(master);
  try {
    R[e](c, bus, c.currentTime + 0.005, opts.pitch ?? 1);
  } catch {
    /* ignore */
  }
  setTimeout(() => bus.disconnect(), 4000);
}

let loop: { stop: () => void } | null = null;

/**
 * Constant loops. They never change speed or pitch, so they carry no timing information.
 * runningLoop: very quiet low pulse. bombHoldLoop: steady ticking.
 */
export function startLoop(e: 'runningLoop' | 'bombHoldLoop'): { stop: () => void } {
  stopLoop();
  const { ok, vol } = allowed(e);
  const c = ctx();
  if (!ok || !c || !master) return { stop() {} };
  master.gain.value = vol;
  const g = c.createGain();
  g.gain.value = e === 'runningLoop' ? 0.05 : 0.12;
  g.connect(master);
  // irregular jitter on the running pulse so it cannot be used as a metronome
  const period = e === 'runningLoop' ? 0.37 : 0.25;
  let stopped = false;
  let next = c.currentTime + 0.05;
  const schedule = () => {
    if (stopped) return;
    while (next < c.currentTime + 0.3) {
      if (e === 'runningLoop') tone(c, g, 70, next, 0.3, { gain: 0.5, attack: 0.08 });
      else noise(c, g, next, 0.03, { filter: 'highpass', f: 3000, gain: 0.6 });
      next += e === 'runningLoop' ? period * (0.6 + Math.random() * 0.8) : period;
    }
  };
  schedule();
  const id = setInterval(schedule, 100);
  loop = {
    stop() {
      stopped = true;
      clearInterval(id);
      g.gain.setTargetAtTime(0, c.currentTime, 0.03);
      setTimeout(() => g.disconnect(), 300);
    },
  };
  return loop;
}

export function stopLoop() {
  loop?.stop();
  loop = null;
}

export const SOUND_TESTS: Record<SfxCategory, SfxEvent[]> = {
  ui: ['uiClick', 'playerJoin', 'copySuccess', 'crownChange'],
  game: ['go', 'buzzPress', 'revealPerfect', 'revealMiss', 'bombExplode', 'gameWinFanfare'],
  crowd: ['crowdCheer', 'crowdGroan'],
};
