/**
 * The buzzer. Timing rules:
 * - Elapsed time is performance.now() captured as the first statement of the pointerdown (or keydown) handler.
 * - The draw loop only paints digits; it never affects measurement.
 * - Start and stop are timestamps, so tab throttling cannot cause drift.
 */
import { colorById, DEFAULTS } from '../config';
import { getSettings } from '../core/storage';
import { fmtLed, fmtSec, fmtSigned, revealTier, scoreAttempt, TIERS, type RevealTier } from '../core/score';
import type { BoardView, Task, TaskResult } from '../modes/types';
import { FALSE_START_MS, REACT_MAX_MS, reactTier } from '../modes/reaction';
import { DIFFICULTY_HINT, type Difficulty } from '../modes/common';
import { play, startLoop, stopLoop } from '../sfx';
import { announce, btn, h, reducedMotion } from './dom';

const LED_FIXED = { red: '#ff2b2b', green: '#5dff7a', amber: '#ffb547', blue: '#4fc3ff' } as const;

/** Timer colour from settings: a fixed colour, or the given player's colour. */
export function ledHex(playerColor?: string): string {
  const c = getSettings().ledColor;
  if (c !== 'player') return LED_FIXED[c] ?? LED_FIXED.red;
  return playerColor ? colorById(playerColor).hex : LED_FIXED.red;
}

export interface AttemptOptions {
  /** Colour id of the player taking this attempt (used when the timer colour is "player"). */
  playerColor?: string;
  board?: BoardView;
  /** Reaction race: GO comes from outside (the host) instead of a local timer. Returns an unsubscribe. */
  waitForGo?: (cb: () => void) => () => void;
  /** Called when the player starts their timer (online: tells the room you are running). */
  onStart?: () => void;
}

export interface Outcome {
  result: TaskResult;
  headline: string;
  sub: string;
  tier: RevealTier | null;
  perfect: boolean;
  signedSec?: number;
}

export interface AttemptHandle {
  el: HTMLElement;
  done: Promise<Outcome>;
  cancel(): void;
}

/** Time of the last buzzer press, so a quick second Space cannot skip the result screen. */
export let lastBuzzAt = -Infinity;
const markBuzz = () => (lastBuzzAt = performance.now());

const isTrigger = (e: KeyboardEvent) => (e.code === 'Space' || e.key === ' ' || e.key === 'Enter') && !e.repeat;

/**
 * Rectangular LED panel. Unlit "88:88:88" segments sit behind the lit digits.
 * The clock is blind from the start: once running the lit digits go dark and the status lamp stays lit (no blinking, so it gives no rhythm).
 */
export function ledPanel(text = fmtLed(0), extra = '', color?: string) {
  const digits = h('span', { class: 'led-digits', text, attrs: { 'aria-hidden': 'true' } });
  const face = h('div', { class: `clock led ${extra}`.trim(), style: color ? { '--led': color } : {} },
    h('span', { class: 'led-lamp', attrs: { 'aria-hidden': 'true' } }),
    h('span', { class: 'led-ghost', text: '88:88:88', attrs: { 'aria-hidden': 'true' } }),
    digits);
  return { face, digits };
}
const clockFace = (color?: string) => ledPanel(undefined, '', color);

/** Card for setup and lobby: the difficulty in words and how close each grade needs to be. */
export function scoringCard(difficulty?: string) {
  const hint = difficulty && difficulty in DIFFICULTY_HINT ? DIFFICULTY_HINT[difficulty as Difficulty | 'custom'] : null;
  return h('section', { class: 'card' }, h('h2', { text: 'Scoring' }),
    hint ? h('p', { class: 'muted small', text: `Targets: ${hint}` }) : null,
    tierLegend(),
    h('p', { class: 'muted small', text: 'Grades count how far off you stop, early or late. Running past twice the target is a miss.' }));
}

/** One-line scoring legend: how far off each grade allows. */
export function tierLegend(compact = false) {
  return h('div', { class: `tier-legend${compact ? ' compact' : ''}`, attrs: { 'aria-label': 'Scoring' } },
    ...TIERS.map((t) => h('span', { class: `tl tier-${t.tier}` }, h('b', { text: t.label }), h('small', { text: `±${t.within.toFixed(2)} s` }))),
    h('span', { class: 'tl tier-miss' }, h('b', { text: 'Way off' }), h('small', { text: `> ${TIERS[TIERS.length - 1].within.toFixed(2)} s` })));
}

function buzzer(label: string) {
  const b = h('button', { class: 'buzzer', attrs: { type: 'button', 'aria-label': `${label} (or press Space)` } });
  setBuzzerLabel(b, label);
  return b;
}

/** Label plus a "Space" key hint that only shows on keyboard devices (see CSS). */
function setBuzzerLabel(b: HTMLButtonElement, label: string) {
  b.replaceChildren(h('span', { text: label }), h('kbd', { class: 'key-hint', text: 'Space', attrs: { 'aria-hidden': 'true' } }));
}

export function runAttempt(root: HTMLElement, task: Task, opts: AttemptOptions): AttemptHandle {
  const handle = runKind(root, task, opts);
  if (task.kind === 'stop' || task.kind === 'react' || task.kind === 'build') tapAnywhere(handle);
  return handle;
}

/**
 * Touch screens: a tap anywhere on the screen (not on another control) presses the buzzer,
 * so you can play one-handed without aiming. Opt-in from Settings (off by default), and never with a mouse.
 */
function tapAnywhere(handle: AttemptHandle) {
  if (!getSettings().tapAnywhereOptIn) return;
  const onDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    const bz = handle.el.querySelector<HTMLButtonElement>('.buzzer');
    const t = e.target as HTMLElement;
    if (!bz || bz.disabled || !handle.el.isConnected || bz.contains(t) || t.closest('button, a, input, select, textarea, dialog, .topnav, .bar')) return;
    e.preventDefault();
    bz.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: e.pointerId, pointerType: e.pointerType, button: 0 }));
  };
  document.addEventListener('pointerdown', onDown, true);
  const stop = () => document.removeEventListener('pointerdown', onDown, true);
  handle.done.then(stop, stop);
  const cancel = handle.cancel;
  handle.cancel = () => {
    stop();
    cancel();
  };
}

function runKind(root: HTMLElement, task: Task, opts: AttemptOptions): AttemptHandle {
  switch (task.kind) {
    case 'guess':
      return stopLike(root, task, opts, true);
    case 'build':
      return buildAttempt(root, task, opts.onStart, ledHex(opts.playerColor));
    case 'hold':
      return holdAttempt(root, task, opts.onStart);
    case 'pick':
      return pickAttempt(root, task, opts.board);
    case 'react':
      return reactAttempt(root, task, opts);
    case 'vote':
      return voteAttempt(root, task);
    default:
      return stopLike(root, task, opts, false);
  }
}

function makeHandle(el: HTMLElement, cleanup: () => void) {
  let resolve!: (o: Outcome) => void;
  const done = new Promise<Outcome>((r) => (resolve = r));
  let finished = false;
  return {
    finish(o: Outcome) {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(o);
    },
    handle: (extra: () => void): AttemptHandle => ({
      el,
      done,
      cancel() {
        finished = true;
        extra();
        cleanup();
      },
    }),
  };
}

export function outcomeForStop(targetMs: number | undefined, elapsedMs: number, miss: boolean): Outcome {
  if (targetMs === undefined) {
    return { result: { elapsedMs, ...(miss ? { miss: true } : {}) }, headline: 'Locked in', sub: 'Wait for the reveal', tier: null, perfect: false };
  }
  const sc = scoreAttempt(targetMs / 1000, elapsedMs / 1000);
  if (miss) return { result: { elapsedMs, miss: true }, headline: 'MISS', sub: `Ran past ${fmtSec((targetMs * 2) / 1000)} s`, tier: 'miss', perfect: false, signedSec: sc.signedError };
  return {
    result: { elapsedMs },
    headline: fmtSigned(sc.signedError),
    sub: `${sc.signedError > 0.005 ? 'Late' : sc.signedError < -0.005 ? 'Early' : 'Perfect'} · real time ${fmtSec(sc.elapsed)} s`,
    tier: revealTier(sc.absError),
    perfect: sc.isPerfect,
    signedSec: sc.signedError,
  };
}

// ------------------------------------------------------------------ stop / guess

function stopLike(root: HTMLElement, task: Task, opts: AttemptOptions, isGuess: boolean): AttemptHandle {
  const { face, digits } = clockFace(ledHex(opts.playerColor));
  const status = h('p', { class: 'attempt-status', attrs: { 'aria-live': 'assertive' }, text: 'Press START when you are ready' });
  const bz = buzzer('START');
  const label = h('p', { class: 'target-label', text: task.label });
  const legend = task.targetMs !== undefined && !isGuess ? tierLegend(true) : null;
  const el = h('section', { class: 'attempt', attrs: { 'aria-label': 'Timer' } }, label, face, status, bz, legend);
  root.appendChild(el);

  /** Guess the Time (auto): the clock stops itself at this hidden time. */
  const autoRun = isGuess && task.runMs !== undefined ? task.runMs : null;
  const autoAt = autoRun ?? task.maxMs;
  /** No countdown and no preview: the player's own press starts a blind clock, the next press stops it. */
  let state: 'armed' | 'running' | 'stopped' = 'armed';
  let t0 = 0;
  let raf = 0;
  const timers: ReturnType<typeof setTimeout>[] = [];

  const cleanup = () => {
    cancelAnimationFrame(raf);
    timers.forEach(clearTimeout);
    stopLoop();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('visibilitychange', onVis);
  };
  const H = makeHandle(el, cleanup);

  const stop = (now: number, auto: boolean) => {
    if (state !== 'running') return;
    state = 'stopped';
    markBuzz();
    const elapsed = auto ? autoAt : Math.max(0, now - t0);
    cancelAnimationFrame(raf);
    stopLoop();
    bz.disabled = true;
    face.classList.remove('running');
    face.classList.add('stopped');
    if (!auto || autoRun !== null) play('buzzPress');
    if (isGuess) {
      showGuess(elapsed, auto);
      return;
    }
    H.finish(outcomeForStop(task.targetMs, elapsed, auto));
  };

  // a stop within this many ms of the start is treated as an accidental double press
  const DOUBLE_PRESS_MS = 150;
  const press = (now: number) => {
    if (state === 'armed') begin(now);
    else if (state === 'running' && autoRun === null && now - t0 >= DOUBLE_PRESS_MS) stop(now, false);
  };
  const onPointer = (e: PointerEvent) => {
    const now = performance.now(); // capture first
    if (e.button !== undefined && e.button > 0) return;
    e.preventDefault();
    press(now);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!isTrigger(e)) return;
    const now = performance.now();
    if (state === 'stopped') return;
    const t = e.target as HTMLElement | null;
    if (t && t !== bz && t.closest('input, textarea, select')) return;
    e.preventDefault();
    press(now);
  };
  const onVis = () => {
    if (state === 'running' && performance.now() - t0 >= autoAt) stop(performance.now(), true);
  };
  bz.addEventListener('pointerdown', onPointer);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('visibilitychange', onVis);

  const draw = () => {
    if (state !== 'running') return;
    const el = performance.now() - t0;
    if (el >= autoAt) return stop(performance.now(), true);
    raf = requestAnimationFrame(draw);
  };

  const begin = (now: number) => {
    state = 'running';
    t0 = now;
    setBuzzerLabel(bz, autoRun !== null ? 'COUNT IN YOUR HEAD' : 'STOP');
    bz.classList.add('live-run');
    if (autoRun !== null) bz.disabled = true;
    face.classList.add('running', 'hidden');
    digits.textContent = '--:--:--';
    play('go');
    status.textContent = autoRun !== null ? 'Running blind. It will buzz when it stops' : 'Running blind. Stop by feel';
    announce(autoRun !== null ? 'Running. Count in your head until it buzzes.' : 'Running. Stop by feel.');
    startLoop('runningLoop');
    opts.onStart?.();
    timers.push(setTimeout(() => stop(performance.now(), true), autoAt + 50));
    raf = requestAnimationFrame(draw);
  };

  play('roundIntro');
  bz.focus({ preventScroll: true });
  const shared = isGuess && (task.skipRun || autoRun !== null);
  if (isGuess && task.skipRun) {
    // the clock already ran for everyone: straight to the guess
    state = 'stopped';
    face.classList.add('stopped');
    showGuess(0, false);
  }

  function showGuess(actualMs: number, auto: boolean) {
    const maxG = Math.max(5, Math.round(task.maxMs / 1000));
    status.textContent = task.skipRun ? 'Your guess?' : autoRun !== null ? 'Buzz! It stopped. How long did it run?' : auto ? `Time ran out at ${maxG} s` : 'How long did it run?';
    const mid = Math.round(maxG / 2);
    const out = h('output', { class: 'guess-out', text: `${mid}.0 s`, attrs: { for: 'guess-slider' } });
    const slider = h('input', { attrs: { id: 'guess-slider', type: 'range', min: '0', max: String(maxG), step: '0.1', value: String(mid), 'aria-label': 'Your guess in seconds' } });
    slider.addEventListener('input', () => (out.textContent = `${Number(slider.value).toFixed(1)} s`));
    const num = h('input', { class: 'numpad-input', attrs: { type: 'number', inputmode: 'decimal', min: '0', max: String(maxG), step: '0.01', placeholder: '0.00', 'aria-label': 'Type your guess in seconds' } });
    let mode: 'slider' | 'pad' = 'slider';
    const sliderBox = h('div', { class: 'guess-slider' }, slider, out);
    const padBox = h('div', { class: 'guess-pad hidden-block' }, num);
    const toggle = task.allowNumpad !== false
      ? btn('Type it instead', () => {
          mode = mode === 'slider' ? 'pad' : 'slider';
          sliderBox.classList.toggle('hidden-block', mode === 'pad');
          padBox.classList.toggle('hidden-block', mode === 'slider');
          toggle!.textContent = mode === 'pad' ? 'Use slider' : 'Type it instead';
          if (mode === 'pad') num.focus();
        }, 'btn btn-ghost small', 'uiToggle')
      : null;
    const submit = btn('Lock guess', () => {
      const g = mode === 'pad' ? Number(num.value) : Number(slider.value);
      const guessMs = Math.max(0, Math.min(maxG, Number.isFinite(g) ? g : 0)) * 1000;
      const err = (guessMs - actualMs) / 1000;
      // shared time: the answer stays secret until everyone has guessed
      if (shared) {
        H.finish({ result: { guessMs, ...(autoRun !== null ? { elapsedMs: actualMs } : {}) }, headline: 'Locked in', sub: `You guessed ${fmtSec(guessMs / 1000)} s · wait for the reveal`, tier: null, perfect: false });
        return;
      }
      H.finish({
        result: auto ? { elapsedMs: actualMs, guessMs, miss: false } : { elapsedMs: actualMs, guessMs },
        headline: fmtSigned(err),
        sub: `Ran ${fmtSec(actualMs / 1000)} s · you guessed ${fmtSec(guessMs / 1000)} s`,
        tier: revealTier(Math.abs(err)),
        perfect: Math.abs(err) < DEFAULTS.perfectMs / 1000,
        signedSec: err,
      });
    }, 'btn btn-primary');
    bz.replaceWith(h('div', { class: 'guess-box' }, sliderBox, padBox, toggle, submit));
    slider.focus();
  }

  return H.handle(() => {});
}

// ------------------------------------------------------------------ vote (hot seat)

function voteAttempt(root: HTMLElement, task: Task): AttemptHandle {
  const pick = (choice: number) => {
    play('uiClick');
    H.finish({ result: { choice }, headline: choice ? 'LATE' : 'EARLY', sub: 'Your call is in. Wait for the reveal', tier: null, perfect: false });
  };
  const early = btn('', () => pick(0), 'vote-btn early', null, { 'aria-label': 'Early (left arrow or E)' });
  early.append(h('b', { text: '◀ EARLY' }), h('small', { text: 'stopped too soon' }), h('kbd', { class: 'key-hint', text: '← or E' }));
  const late = btn('', () => pick(1), 'vote-btn late', null, { 'aria-label': 'Late (right arrow or L)' });
  late.append(h('b', { text: 'LATE ▶' }), h('small', { text: 'stopped too late' }), h('kbd', { class: 'key-hint', text: '→ or L' }));
  const el = h('section', { class: 'attempt vote' }, h('p', { class: 'target-label', text: task.label }), h('div', { class: 'vote-row' }, early, late));
  root.appendChild(el);
  const onKey = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'e') pick(0);
    else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'l') pick(1);
  };
  document.addEventListener('keydown', onKey, true);
  const H = makeHandle(el, () => document.removeEventListener('keydown', onKey, true));
  return H.handle(() => {});
}

// ------------------------------------------------------------------ reaction

function reactAttempt(root: HTMLElement, task: Task, opts: AttemptOptions): AttemptHandle {
  const { onStart, waitForGo } = opts;
  let unGo: (() => void) | null = null;
  const { face, digits } = ledPanel(undefined, '', ledHex(opts.playerColor));
  const status = h('p', { class: 'attempt-status', attrs: { 'aria-live': 'assertive' }, text: 'Press once to get set' });
  const bz = buzzer('SET');
  bz.classList.add('hold');
  const el = h('section', { class: 'attempt react' }, h('p', { class: 'target-label', text: task.label }), face, status, bz);
  root.appendChild(el);
  let state: 'idle' | 'waiting' | 'go' | 'done' = 'idle';
  let goAt = 0;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const cleanup = () => {
    timers.forEach(clearTimeout);
    unGo?.();
    document.removeEventListener('keydown', onKey, true);
  };
  const H = makeHandle(el, cleanup);

  const finish = (ms: number, miss: boolean, why: string) => {
    state = 'done';
    markBuzz();
    bz.disabled = true;
    face.classList.remove('running');
    face.classList.add('stopped');
    digits.textContent = miss ? '--:--:--' : fmtLed(ms);
    const tier = reactTier(ms, miss);
    H.finish({
      result: miss ? { miss: true } : { elapsedMs: ms },
      headline: miss ? why : `${Math.round(ms)} ms`,
      sub: miss ? `Counts as ${FALSE_START_MS} ms` : `${(ms / 1000).toFixed(3)} s from GO to press`,
      tier,
      perfect: tier === 'perfect',
    });
  };
  const go = () => {
    if (state !== 'waiting') return;
    state = 'go';
    bz.classList.remove('hold', 'live-run');
    setBuzzerLabel(bz, 'GO!');
    face.classList.add('go');
    status.textContent = 'GO! Press now';
    play('go');
    // measure from the frame GO is drawn, not from when it was queued
    requestAnimationFrame(() => (goAt = performance.now()));
    timers.push(setTimeout(() => state === 'go' && finish(REACT_MAX_MS, true, 'Too slow'), REACT_MAX_MS + 50));
  };
  const press = (now: number) => {
    if (state === 'idle') {
      state = 'waiting';
      onStart?.();
      bz.classList.remove('hold');
      bz.classList.add('live-run');
      setBuzzerLabel(bz, 'WAIT');
      face.classList.add('running');
      play('uiClick');
      if (waitForGo) {
        status.textContent = 'Set. GO comes for everyone at once…';
        unGo = waitForGo(go);
      } else {
        status.textContent = 'Wait for GO…';
        timers.push(setTimeout(go, task.delayMs ?? 2500));
      }
    } else if (state === 'waiting') {
      play('error');
      finish(FALSE_START_MS, true, 'FALSE START');
    } else if (state === 'go') {
      finish(Math.max(0, now - (goAt || now)), false, '');
    }
  };
  bz.addEventListener('pointerdown', (e) => {
    const now = performance.now();
    if (e.button !== undefined && e.button > 0) return;
    e.preventDefault();
    press(now);
  });
  const onKey = (e: KeyboardEvent) => {
    if (!isTrigger(e)) return;
    const now = performance.now();
    if (state === 'done') return;
    e.preventDefault();
    press(now);
  };
  document.addEventListener('keydown', onKey, true);
  bz.focus({ preventScroll: true });
  return H.handle(() => {});
}

// ------------------------------------------------------------------ build

function buildAttempt(root: HTMLElement, task: Task, onStart?: () => void, color?: string): AttemptHandle {
  const n = task.segments ?? 3;
  const pips = h('div', { class: 'pips', attrs: { 'aria-hidden': 'true' } }, ...Array.from({ length: n }, () => h('span', { class: 'pip' })));
  const status = h('p', { class: 'attempt-status', attrs: { 'aria-live': 'assertive' }, text: `Segment 1 of ${n}: tap START` });
  const { face } = clockFace(color);
  face.classList.add('hidden');
  const bz = buzzer('START');
  const el = h('section', { class: 'attempt' }, h('p', { class: 'target-label', text: task.label }), face, pips, status, bz);
  root.appendChild(el);
  const segs: number[] = [];
  let t0 = 0;
  let running = false;
  let total = 0;
  const cleanup = () => {
    stopLoop();
    document.removeEventListener('keydown', onKey, true);
  };
  const H = makeHandle(el, cleanup);

  const press = (now: number) => {
    if (!running) {
      if (!segs.length) onStart?.();
      running = true;
      t0 = now;
      setBuzzerLabel(bz, 'STOP');
      bz.classList.add('live');
      face.classList.add('running');
      play('go');
      startLoop('runningLoop');
      status.textContent = `Segment ${segs.length + 1} of ${n}: running`;
      return;
    }
    const seg = Math.max(0, now - t0);
    running = false;
    markBuzz();
    segs.push(seg);
    total += seg;
    stopLoop();
    play('buzzPress');
    face.classList.remove('running');
    pips.children[segs.length - 1]?.classList.add('done');
    bz.classList.remove('live');
    if (segs.length >= n || total >= task.maxMs) {
      const sum = segs.reduce((a, b) => a + b, 0);
      const miss = sum >= task.maxMs || segs.length < n;
      while (segs.length < n) segs.push(0);
      const target = task.targetMs ?? 0;
      const err = (sum - target) / 1000;
      H.finish({
        result: { segmentsMs: segs, ...(miss ? { miss: true } : {}) },
        headline: miss ? 'MISS' : fmtSigned(err),
        sub: `${segs.map((x) => fmtSec(x / 1000)).join(' + ')} = ${fmtSec(sum / 1000)} s`,
        tier: revealTier(Math.abs(err), miss),
        perfect: !miss && Math.abs(err) < DEFAULTS.perfectMs / 1000,
        signedSec: err,
      });
      return;
    }
    setBuzzerLabel(bz, 'START');
    status.textContent = `Segment ${segs.length + 1} of ${n}: tap START`;
  };
  bz.addEventListener('pointerdown', (e) => {
    const now = performance.now();
    e.preventDefault();
    press(now);
  });
  const onKey = (e: KeyboardEvent) => {
    if (!isTrigger(e)) return;
    const now = performance.now();
    e.preventDefault();
    press(now);
  };
  document.addEventListener('keydown', onKey, true);
  bz.focus({ preventScroll: true });
  return H.handle(() => {});
}

// ------------------------------------------------------------------ hold (time bomb)

function holdAttempt(root: HTMLElement, task: Task, onStart?: () => void): AttemptHandle {
  const status = h('p', { class: 'attempt-status', attrs: { 'aria-live': 'assertive' } });
  const banked = h('p', { class: 'banked', text: `You have banked ${fmtSec((task.bankedMs ?? 0) / 1000)} s` });
  const bomb = h('div', { class: 'bomb', attrs: { 'aria-hidden': 'true' }, text: '💣' });
  const bz = buzzer('HOLD');
  bz.classList.add('hold');
  const el = h('section', { class: 'attempt' }, h('p', { class: 'target-label', text: task.label }), bomb, banked, status, bz);
  root.appendChild(el);
  let t0 = 0;
  let holding = false;
  let boomTimer: ReturnType<typeof setTimeout> | null = null;
  const fuse = task.fuseMs;
  const cleanup = () => {
    stopLoop();
    if (boomTimer) clearTimeout(boomTimer);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('keyup', onKeyUp, true);
  };
  const H = makeHandle(el, cleanup);
  if (fuse === undefined) {
    status.textContent = 'Waiting for the fuse…';
    bz.disabled = true;
    return H.handle(() => {});
  }
  status.textContent = 'Press and hold. Release to pass.';

  const explode = () => {
    if (!holding) return;
    holding = false;
    markBuzz();
    bomb.classList.add('boom');
    play('bombExplode');
    stopLoop();
    H.finish({ result: { heldMs: fuse, exploded: true }, headline: 'BOOM', sub: 'You were holding when it blew', tier: 'miss', perfect: false });
  };
  const down = (now: number) => {
    if (holding) return;
    holding = true;
    t0 = now;
    onStart?.();
    bz.classList.add('live');
    setBuzzerLabel(bz, 'HOLDING');
    bomb.classList.add('lit');
    startLoop('bombHoldLoop');
    boomTimer = setTimeout(explode, Math.max(0, fuse));
  };
  const up = (now: number) => {
    if (!holding) return;
    const held = Math.max(0, now - t0);
    if (held >= fuse) return explode();
    finishPass(held);
  };
  const finishPass = (held: number) => {
    holding = false;
    markBuzz();
    if (boomTimer) clearTimeout(boomTimer);
    stopLoop();
    play('bombPass');
    H.finish({ result: { heldMs: held }, headline: `+${fmtSec(held / 1000)} s`, sub: 'Banked and passed. Phew.', tier: null, perfect: false });
  };
  bz.addEventListener('pointerdown', (e) => {
    const now = performance.now();
    e.preventDefault();
    try {
      bz.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    down(now);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) bz.addEventListener(ev, () => up(performance.now()));
  bz.addEventListener('contextmenu', (e) => e.preventDefault());
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code !== 'Space' && e.key !== 'Enter') return;
    const now = performance.now();
    e.preventDefault();
    if (!e.repeat) down(now);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code !== 'Space' && e.key !== 'Enter') return;
    const now = performance.now();
    e.preventDefault();
    up(now);
  };
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  bz.focus({ preventScroll: true });
  return H.handle(() => {});
}

// ------------------------------------------------------------------ pick (tic tac toe)

const cellTime = (t: number) => (Number.isInteger(t) ? String(t) : fmtSec(t));

export function boardEl(board: BoardView, pickable: number[] | null, onPick?: (i: number) => void) {
  const grid = h('div', { class: 'board', attrs: { role: 'grid', 'aria-label': 'Tic Tac Toe board' } });
  board.cells.forEach((c, i) => {
    const can = !!pickable && pickable.includes(i);
    const inLine = board.line?.includes(i);
    const cell = h(
      can ? 'button' : 'div',
      {
        class: `cell${c.owner ? ' owned-' + c.owner : ''}${inLine ? ' line' : ''}${board.pickedCell === i ? ' picked' : ''}${can ? ' can' : ''}`,
        attrs: {
          role: 'gridcell',
          'aria-label': `Cell ${i + 1}, target ${cellTime(c.target)} seconds${c.owner ? ', owned by ' + c.owner : ''}`,
          ...(can ? { type: 'button' } : {}),
        },
      },
      h('span', { class: 'cell-owner', text: c.owner ?? '' }),
      h('span', { class: 'cell-target', text: `${cellTime(c.target)}s` }),
    );
    if (can && onPick) cell.addEventListener('click', () => onPick(i));
    grid.appendChild(cell);
  });
  return grid;
}

function pickAttempt(root: HTMLElement, task: Task, board?: BoardView): AttemptHandle {
  const el = h('section', { class: 'attempt' }, h('p', { class: 'target-label', text: 'Pick a cell to attack' }));
  root.appendChild(el);
  const H = makeHandle(el, () => {});
  if (board) {
    el.appendChild(
      boardEl(board, task.cells ?? [], (i) => {
        play('uiClick');
        H.finish({ result: { cell: i }, headline: `Cell ${i + 1}`, sub: `Target ${fmtSec(board.cells[i].target)} s`, tier: null, perfect: false });
      }),
    );
  }
  return H.handle(() => {});
}

// ------------------------------------------------------------------ outcome panel

export function outcomeEl(o: Outcome, who?: string) {
  const el = h(
    'div',
    { class: `outcome tier-${o.tier ?? 'none'}${o.perfect ? ' perfect' : ''}`, attrs: { role: 'status' } },
    who ? h('p', { class: 'outcome-who', text: who }) : null,
    h('p', { class: 'outcome-head', text: o.headline }),
    o.tier ? h('p', { class: 'outcome-tier', text: tierText(o.tier) }) : null,
    h('p', { class: 'outcome-sub', text: o.sub }),
  );
  countUp(el.querySelector('.outcome-head') as HTMLElement, o.headline);
  if (o.perfect && !reducedMotion()) {
    const burst = h('div', { class: 'burst', attrs: { 'aria-hidden': 'true' } });
    for (let i = 0; i < 14; i++) burst.appendChild(h('i', { style: { '--a': `${(i / 14) * 360}deg` } }));
    el.appendChild(burst);
  }
  announce(`${o.headline}. ${o.tier ? tierText(o.tier) + '. ' : ''}${o.sub}`);
  return el;
}

/** Roll a number like "+0.07" or "243 ms" up from zero. Leaves other text alone. */
function countUp(el: HTMLElement | null, text: string) {
  const m = text.match(/^([+-]?)(\d+)(\.\d+)?( ms)?$/);
  if (!el || !m || reducedMotion()) return;
  const target = Number(m[2] + (m[3] ?? ''));
  const dp = m[3] ? m[3].length - 1 : 0;
  const t0 = performance.now();
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / 550);
    const v = target * (1 - Math.pow(1 - k, 3));
    el.textContent = k >= 1 ? text : `${m[1]}${v.toFixed(dp)}${m[4] ?? ''}`;
    if (k < 1 && el.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function tierText(t: RevealTier) {
  return { perfect: 'PERFECT', great: 'Very good', good: 'Good', ok: 'Okay', miss: 'Way off' }[t];
}

/** Drum roll then the reveal sound that matches the tier. */
export function revealSound(tier: RevealTier | null, delay = 900, volume = 1) {
  if (!tier) return;
  play('drumRoll', { volume });
  setTimeout(() => {
    const ev = ({ perfect: 'revealPerfect', great: 'revealGreat', good: 'revealGood', ok: 'revealOk', miss: 'revealMiss' } as const)[tier];
    play(ev, { volume });
    if (tier === 'miss') setTimeout(() => play('crowdGroan', { volume: volume * 0.7 }), 600);
  }, delay);
}
