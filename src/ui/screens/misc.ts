import { APP_NAME } from '../../config';
import { fmtSec, fmtSigned } from '../../core/score';
import { getSettings, saveSettings, storage, type Settings } from '../../core/storage';
import { closenessRow, currentStreak, dailyTargetMs, getDaily, msToNextUtcMidnight, recordDaily, shareText, todayRec, utcKey } from '../../game/daily';
import { startLocalGame } from '../../game/local';
import { ACHIEVEMENTS, getStats, getUnlocked, recordAttempt } from '../../game/progress';
import { MODES } from '../../modes';
import { stopTask } from '../../modes/common';
import { play, SOUND_TESTS, type SfxCategory } from '../../sfx';
import { outcomeEl, revealSound, runAttempt, type AttemptHandle } from '../attempt';
import { applyMotion } from '../motion';
import { btn, clear, h, navigate, primary, segmented, shareOrCopy, toast } from '../dom';

const bar = (title: string) => h('header', { class: 'bar' }, btn('‹ Back', () => navigate('#/'), 'btn btn-ghost'), h('h1', { text: title }));

// ------------------------------------------------------------------ daily

export function renderDaily(root: HTMLElement): () => void {
  let handle: AttemptHandle | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const key = utcKey();
  const target = dailyTargetMs(key);

  const draw = () => {
    clear(root);
    const rec = todayRec(key);
    const st = getDaily();
    const streak = currentStreak(st);
    const main = h('main', { class: 'screen daily' }, bar('Daily Challenge'));
    root.appendChild(main);
    main.appendChild(h('section', { class: 'card center' },
      h('p', { class: 'muted', text: key + ' (UTC)' }),
      h('p', { class: 'daily-target' }, 'Stop at ', h('b', { text: fmtSec(target / 1000) })),
      h('p', { class: 'muted small', text: 'Same target for everyone today. One scored attempt.' }),
      h('p', { class: 'daily-stats', text: `Streak ${streak} · Longest ${st.longest} · Best ${st.best === null ? '–' : fmtSec(st.best) + ' s'}` })));
    if (!rec) {
      main.appendChild(primary(btn('Start my attempt', () => {
        clear(root);
        const stage = h('div', { class: 'stage' });
        root.appendChild(h('main', { class: 'screen play' }, h('header', { class: 'bar' }, h('div', { class: 'bar-title' }, h('b', { text: 'Daily Challenge' }), h('small', { text: key }))), stage));
        handle = runAttempt(stage, stopTask('daily', 'me', target, `Daily: stop at ${fmtSec(target / 1000)}`), { seeItMs: getSettings().seeItMs });
        handle.done.then((o) => {
          const el = o.result.elapsedMs ?? target * 2;
          recordDaily(el, key);
          recordAttempt(o.signedSec ?? NaN, o.tier === 'miss');
          revealSound(o.tier, 700);
          setTimeout(() => play('dailyComplete'), 1900);
          clear(stage);
          stage.appendChild(outcomeEl(o));
          stage.appendChild(primary(btn('See today’s card', draw, 'btn btn-primary btn-wide')));
        });
      }, 'btn btn-primary btn-wide')));
    } else {
      const countdown = h('p', { class: 'countdown', attrs: { 'aria-live': 'off' } });
      const tick = () => {
        const ms = msToNextUtcMidnight();
        const hh = Math.floor(ms / 3.6e6), mm = Math.floor((ms % 3.6e6) / 6e4), ss = Math.floor((ms % 6e4) / 1000);
        countdown.textContent = `Next challenge in ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
        if (ms < 1000) setTimeout(draw, 1500);
      };
      tick();
      timer = setInterval(tick, 1000);
      main.appendChild(h('section', { class: 'card center' },
        h('p', { class: 'outcome-head', text: fmtSigned(rec.errSec) }),
        h('p', { class: 'emoji-row', text: closenessRow(Math.abs(rec.errSec)), attrs: { 'aria-label': 'closeness' } }),
        h('p', { class: 'muted', text: `You stopped at ${fmtSec(rec.elapsedMs / 1000)} s` }),
        countdown,
        btn('Share', () => shareOrCopy(shareText(rec, streak), `${APP_NAME} Daily`), 'btn btn-primary')));
    }
    if (st.history.length) {
      main.appendChild(h('section', { class: 'card' }, h('h2', { text: 'History' }),
        h('ol', { class: 'history' }, ...st.history.slice(0, 30).map((r) => h('li', {}, h('span', { text: r.date }), h('span', { text: `target ${fmtSec(r.targetMs / 1000)}` }), h('b', { text: fmtSigned(r.errSec) }))))));
    }
  };
  draw();
  return () => {
    handle?.cancel();
    if (timer) clearInterval(timer);
  };
}

// ------------------------------------------------------------------ stats

export function renderStats(root: HTMLElement) {
  const s = getStats();
  const d = getDaily();
  const avg = s.scored ? s.absSum / s.scored : null;
  const max = Math.max(1, ...s.bias);
  const labels = ['≤-0.5', '-0.4', '-0.3', '-0.2', '-0.1', '0', '+0.1', '+0.2', '+0.3', '+0.4', '≥+0.5'];
  const early = s.bias.slice(0, 5).reduce((a, b) => a + b, 0);
  const late = s.bias.slice(6).reduce((a, b) => a + b, 0);
  const hist = h('div', { class: 'hist', attrs: { role: 'img', 'aria-label': `Bias: ${early} early, ${s.bias[5]} on time, ${late} late` } },
    ...s.bias.map((v, i) => h('div', { class: `hbar${i < 5 ? ' early' : i > 5 ? ' late' : ' zero'}` }, h('i', { style: { height: `${(v / max) * 100}%` } }), h('small', { text: labels[i] }))));
  root.appendChild(h('main', { class: 'screen stats' }, bar('Stats'),
    h('section', { class: 'card tiles' },
      tile('Attempts', String(s.attempts)),
      tile('Perfect hits', String(s.perfects)),
      tile('Average error', avg === null ? '–' : `${avg.toFixed(3)} s`),
      tile('Daily streak', `${currentStreak(d)} (best ${d.longest})`)),
    h('section', { class: 'card' }, h('h2', { text: 'Early or late?' }), hist,
      h('p', { class: 'muted small', text: early > late ? 'You tend to stop early.' : late > early ? 'You tend to stop late.' : 'Nicely balanced.' })),
    h('section', { class: 'card' }, h('h2', { text: 'Personal top 10' }),
      ...MODES.map((m) => {
        const list = s.top[m.id] ?? [];
        return h('details', { class: 'top10' }, h('summary', {}, `${m.icon} ${m.title}`, h('small', { text: s.bestPerMode[m.id] ? ` · best ${s.bestPerMode[m.id]!.label}` : ' · no games yet' })),
          list.length ? h('ol', {}, ...list.map((r) => h('li', { text: `${r.label} · ${new Date(r.ts).toLocaleDateString()}` }))) : h('p', { class: 'muted small', text: 'Play a game to set a score.' }));
      })),
    h('p', { class: 'muted small center', text: 'Stats count solo, daily, online and player 1 in pass-the-phone. Stored on this device only.' })));
}

const tile = (label: string, value: string) => h('div', { class: 'tile' }, h('b', { text: value }), h('small', { text: label }));

// ------------------------------------------------------------------ achievements

export function renderAchievements(root: HTMLElement) {
  const u = getUnlocked();
  root.appendChild(h('main', { class: 'screen' }, bar('Achievements'),
    h('p', { class: 'muted', text: `${Object.keys(u).length} of ${ACHIEVEMENTS.length} unlocked` }),
    h('ul', { class: 'ach-list' }, ...ACHIEVEMENTS.map((a) => h('li', { class: `ach${u[a.id] ? ' on' : ''}` },
      h('span', { class: 'ach-icon', text: a.icon, attrs: { 'aria-hidden': 'true' } }),
      h('span', {}, h('b', { text: a.title }), h('small', { text: a.desc })),
      h('span', { class: 'ach-state', text: u[a.id] ? '✓ Unlocked' : 'Locked' }))))));
}

// ------------------------------------------------------------------ settings

export function renderSettings(root: HTMLElement) {
  const draw = () => {
    clear(root);
    const s = getSettings();
    const set = (patch: Partial<Settings>) => {
      saveSettings(patch);
      applyMotion();
      draw();
    };
    const vol = h('input', { attrs: { type: 'range', min: '0', max: '1', step: '0.05', value: String(s.volume), 'aria-label': 'Master volume' } });
    vol.addEventListener('change', () => {
      saveSettings({ volume: Number(vol.value) });
      play('uiClick');
    });
    const onoff = (label: string, v: boolean, k: keyof Settings) => segmented(label, [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }], v ? 'on' : 'off', (x) => set({ [k]: x === 'on' } as Partial<Settings>));
    const cat = (c: SfxCategory, label: string, k: 'catUi' | 'catGame' | 'catCrowd') =>
      h('div', { class: 'row' }, onoff(label, s[k], k), btn('Test', () => SOUND_TESTS[c].forEach((e, i) => setTimeout(() => play(e), i * 450)), 'btn small', null));
    root.appendChild(h('main', { class: 'screen settings' }, bar('Settings'),
      h('section', { class: 'card' }, h('h2', { text: 'Sound' }),
        segmented('Sound', [{ value: 'on', label: 'On' }, { value: 'off', label: 'Muted' }], s.muted ? 'off' : 'on', (x) => set({ muted: x === 'off' })),
        h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Volume' }), vol),
        cat('ui', 'Menu sounds', 'catUi'), cat('game', 'Gameplay sounds', 'catGame'), cat('crowd', 'Crowd', 'catCrowd'),
        'vibrate' in navigator ? onoff('Vibration', s.vibration, 'vibration') : null),
      h('section', { class: 'card' }, h('h2', { text: 'Gameplay' }),
        segmented('See-it window', ['0', '1000', '2000', '3000'].map((v) => ({ value: v, label: `${Number(v) / 1000} s` })), String(s.seeItMs), (v) => set({ seeItMs: Number(v) })),
        h('p', { class: 'muted small', text: 'How long the digits stay visible before they hide.' }),
        segmented('Reduced motion', [{ value: 'auto', label: 'System' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }], s.reducedMotion, (v) => set({ reducedMotion: v as Settings['reducedMotion'] }))),
      h('section', { class: 'card' }, h('h2', { text: 'Data' }),
        btn('Replay intro', () => { saveSettings({ introDone: false }); navigate('#/intro'); }, 'btn'),
        btn('Reset all data', () => {
          if (confirm('Delete all stats, streaks, achievements and settings on this device?') && confirm('Really? This cannot be undone.')) {
            storage.clearAll();
            toast('All data reset');
            navigate('#/');
          }
        }, 'btn btn-danger', 'error')),
      h('p', { class: 'muted small center', text: `${APP_NAME} · free, no ads, no accounts. Everything stays on this device.` })));
  };
  draw();
}

// ------------------------------------------------------------------ intro

export function renderIntro(root: HTMLElement) {
  const cards = [
    { icon: '👀', title: 'Watch', text: 'A green timer counts up. Watch it for a moment and feel the rhythm.' },
    { icon: '🙈', title: 'Hide', text: 'The digits vanish. A soft ring keeps pulsing, but it tells you nothing about time.' },
    { icon: '✋', title: 'Stop by feel', text: 'Tap the buzzer (or press Space) when you think the target is reached. 0.00 is perfect.' },
  ];
  let i = 0;
  const draw = () => {
    clear(root);
    const c = cards[i];
    root.appendChild(h('main', { class: 'screen intro' },
      h('div', { class: 'intro-card', attrs: { role: 'group', 'aria-roledescription': 'slide', 'aria-label': `${i + 1} of ${cards.length}` } },
        h('div', { class: 'intro-icon', text: c.icon, attrs: { 'aria-hidden': 'true' } }), h('h2', { text: c.title }), h('p', { text: c.text })),
      h('div', { class: 'dots', attrs: { 'aria-hidden': 'true' } }, ...cards.map((_, j) => h('i', { class: j === i ? 'on' : '' }))),
      i < cards.length - 1
        ? primary(btn('Next', () => { i++; draw(); }, 'btn btn-primary btn-wide'))
        : primary(btn('Practice round', () => {
            saveSettings({ introDone: true });
            startLocalGame({ modeId: 'closest', players: [{ id: 'p0', name: 'You', color: 'lime' }], cfg: { target: '5', rounds: '1' }, teams: false });
            navigate('#/play');
          }, 'btn btn-primary btn-wide')),
      btn('Skip', () => { saveSettings({ introDone: true }); navigate('#/'); }, 'btn btn-ghost')));
  };
  draw();
}

