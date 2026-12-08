import type { RevealTier } from '../core/score';

export type ModeId =
  | 'closest'
  | 'survival'
  | 'guess'
  | 'match'
  | 'build'
  | 'steady'
  | 'tictactoe'
  | 'ladder'
  | 'reaction'
  | 'speedup'
  | 'hotseat'
  | 'party';

export type TeamId = 'A' | 'B';

export interface PlayerRef {
  id: string;
  name: string;
  color: string;
  team?: TeamId;
}

export type TaskKind = 'stop' | 'guess' | 'build' | 'hold' | 'pick' | 'react' | 'vote';

/** One thing one player must do right now. Same shape in solo, pass-the-phone and online. */
export interface Task {
  id: string;
  pid: string;
  kind: TaskKind;
  label: string;
  /** Only present when the target may be shown to the player. */
  targetMs?: number;
  /** Show digits during the see-it window. */
  seeIt: boolean;
  /** Auto stop (counts as a miss) after this many ms of running. */
  maxMs: number;
  /** Host gives up waiting after this long (plus time to press start). Missing result counts as a miss. */
  timeoutMs: number;
  segments?: number;
  /** Private: remaining fuse. Never sent in the public view. */
  fuseMs?: number;
  bankedMs?: number;
  cells?: number[];
  allowNumpad?: boolean;
  /** Reaction: wait between getting set and GO. */
  delayMs?: number;
  /** Reaction online: GO comes from the host for everyone at once. */
  syncGo?: boolean;
  /** Steady Beat: every press of a build task aims for this long. */
  stepMs?: number;
  /** Guess the Time: the clock stops itself after this long. */
  runMs?: number;
  /** Guess the Time: the clock already ran (shared or someone else pressed); just guess. */
  skipRun?: boolean;
}

export interface TaskResult {
  elapsedMs?: number;
  guessMs?: number;
  segmentsMs?: number[];
  heldMs?: number;
  exploded?: boolean;
  cell?: number;
  /** Hot Seat call: 0 early, 1 late. */
  choice?: number;
  miss?: boolean;
}

export interface RevealRow {
  pid: string;
  name: string;
  color: string;
  main: string;
  sub?: string;
  errMs?: number;
  tier?: RevealTier;
  tag?: string;
}

export interface StandingRow {
  pid: string;
  name: string;
  color: string;
  team?: TeamId;
  score: string;
  sub?: string;
  out?: boolean;
  lives?: number;
  maxLives?: number;
  rank: number;
}

export interface BoardView {
  cells: { target: number; owner: 'X' | 'O' | null }[];
  turn: 'X' | 'O';
  x: string;
  o: string;
  line?: number[];
  pickedCell?: number;
  difficulty: string;
}

export interface Summary {
  modeId: ModeId;
  title: string;
  roundLabel: string;
  info?: string;
  phase: Phase;
  reveal?: { title: string; rows: RevealRow[]; note?: string };
  standings: StandingRow[];
  teamStandings?: { team: TeamId; score: string; sub?: string }[];
  winners: string[];
  winnerTeam?: TeamId | null;
  headline?: string;
  board?: BoardView;
  bomb?: { active?: string; banked: Record<string, number>; alive: string[] };
  /** Seconds of absolute error per player, for the session scoreboard. */
  errStats: Record<string, { sum: number; n: number }>;
}

export type Phase = 'play' | 'reveal' | 'over';

export interface BaseState {
  modeId: ModeId;
  phase: Phase;
  round: number;
  players: PlayerRef[];
  rng: number;
  teams: boolean;
  online: boolean;
  dropped: Record<string, boolean>;
  errStats: Record<string, { sum: number; n: number }>;
  /** Recent random targets, so a game does not repeat itself. */
  usedTargets?: number[];
}

export interface ModeContext<C> {
  players: PlayerRef[];
  cfg: C;
  seed: number;
  teams: boolean;
  online: boolean;
}

export interface ConfigOption {
  value: string;
  label: string;
}

export interface ConfigField {
  key: string;
  label: string;
  options: ConfigOption[];
  /** Hidden when not relevant, e.g. numpad toggle only online. */
  onlineOnly?: boolean;
}

export type PlayContext = 'solo' | 'local' | 'online';

export interface Mode<S extends BaseState = any, C = any> {
  id: ModeId;
  title: string;
  blurb: string;
  icon: string;
  solo: boolean;
  local: [number, number];
  online: [number, number];
  teams: boolean;
  /** Minimum players online when teams are on (Knockout allows 2). */
  onlineTeamsMin?: number;
  /** Online with more players than this, the rest spectate. */
  activeMax?: number;
  fields: ConfigField[];
  defaultConfig(): C;
  init(ctx: ModeContext<C>): S;
  tasks(s: S): Task[];
  submit(s: S, taskId: string, r: TaskResult): void;
  next(s: S): void;
  /** Player disconnected mid game. Default: their tasks auto-miss. */
  drop?(s: S, pid: string): void;
  summary(s: S): Summary;
}
