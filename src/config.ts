/** Rename the game here. Used by the page title, manifest and share texts. */
export const APP_NAME = 'Buzzer Game Online';
export const APP_ID = 'gut-clock-v1';

/** Everything is free. Flags exist so a feature can be switched off in one place. */
export const FEATURES = {
  online: true,
  daily: true,
  achievements: true,
  teams: true,
  sounds: true,
} as const;

export const DEFAULTS = {
  perfectMs: 20,
  maxPlayersOnline: 8,
  /** Players plus watchers (spectators, a TV) in one room. */
  maxRoom: 12,
  maxPlayersLocal: 6,
  nameMax: 12,
  peerStringMax: 16,
};

export const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export interface PlayerColor {
  id: string;
  name: string;
  hex: string;
}

export const COLORS: PlayerColor[] = [
  { id: 'lime', name: 'Lime', hex: '#7CFF6B' },
  { id: 'sky', name: 'Sky', hex: '#4FC3FF' },
  { id: 'pink', name: 'Pink', hex: '#FF6BB5' },
  { id: 'amber', name: 'Amber', hex: '#FFC24B' },
  { id: 'violet', name: 'Violet', hex: '#A98BFF' },
  { id: 'coral', name: 'Coral', hex: '#FF7A59' },
  { id: 'teal', name: 'Teal', hex: '#3DE0C6' },
  { id: 'snow', name: 'Snow', hex: '#E8EEF2' },
];

export const colorById = (id: string): PlayerColor => COLORS.find((c) => c.id === id) ?? COLORS[0];

export const TEAM_INFO = {
  A: { name: 'Team Volt', hex: '#4FC3FF', mark: '▲' },
  B: { name: 'Team Blaze', hex: '#FF7A59', mark: '●' },
} as const;
