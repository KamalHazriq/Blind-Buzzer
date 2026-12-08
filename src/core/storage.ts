/** All persistent data goes through here. Every call is wrapped so blocked storage never crashes the app. */
const PREFIX = 'gutclock:';

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export const storage = {
  get<T>(key: string, fallback: T): T {
    return safe(() => {
      const raw = localStorage.getItem(PREFIX + key);
      return raw == null ? fallback : (JSON.parse(raw) as T);
    }, fallback);
  },
  set(key: string, value: unknown): void {
    safe(() => localStorage.setItem(PREFIX + key, JSON.stringify(value)), undefined);
  },
  remove(key: string): void {
    safe(() => localStorage.removeItem(PREFIX + key), undefined);
  },
  clearAll(): void {
    safe(() => {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(PREFIX)) keys.push(k);
      }
      keys.forEach((k) => localStorage.removeItem(k));
    }, undefined);
    safe(() => sessionStorage.clear(), undefined);
  },
};

export const session = {
  get<T>(key: string, fallback: T): T {
    return safe(() => {
      const raw = sessionStorage.getItem(PREFIX + key);
      return raw == null ? fallback : (JSON.parse(raw) as T);
    }, fallback);
  },
  set(key: string, value: unknown): void {
    safe(() => sessionStorage.setItem(PREFIX + key, JSON.stringify(value)), undefined);
  },
};

export interface Settings {
  volume: number; // 0..1
  muted: boolean;
  catUi: boolean;
  catGame: boolean;
  catCrowd: boolean;
  vibration: boolean;
  reducedMotion: 'auto' | 'on' | 'off';
  /** Sound style for every effect. */
  soundPack: 'arcade' | 'retro' | 'soft';
  /** Timer display colour. 'player' uses each player's own colour. */
  ledColor: 'player' | 'red' | 'green' | 'amber' | 'blue';
  theme: 'dark' | 'light' | 'contrast';
  /** On touch screens, a tap anywhere on the timer screen counts as the button. Off by default: only the button starts/stops the timer. (Renamed from `tapAnywhere`, which defaulted on.) */
  tapAnywhereOptIn: boolean;
}

const DEFAULT_SETTINGS: Settings = {
  volume: 0.8,
  muted: false,
  catUi: true,
  catGame: true,
  catCrowd: true,
  vibration: true,
  reducedMotion: 'auto',
  soundPack: 'arcade',
  ledColor: 'player',
  theme: 'dark',
  tapAnywhereOptIn: false,
};

export function getSettings(): Settings {
  return { ...DEFAULT_SETTINGS, ...storage.get<Partial<Settings>>('settings', {}) };
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch };
  storage.set('settings', next);
  return next;
}

export function getPlayerId(): string {
  let id = storage.get<string>('playerId', '');
  if (!id || typeof id !== 'string') {
    id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Math.random()).slice(2);
    storage.set('playerId', id);
  }
  return id;
}

export const getLastName = () => storage.get<string>('name', '');
export const setLastName = (n: string) => storage.set('name', n);
export const getLastColor = () => storage.get<string>('color', '');
export const setLastColor = (c: string) => storage.set('color', c);
