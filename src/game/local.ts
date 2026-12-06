/** Local game runner for solo and pass-the-phone. Uses the same Mode engine as online. */
import { randomSeed } from '../core/rng';
import { getMode } from '../modes';
import type { Mode, PlayerRef } from '../modes/types';

export interface LocalSetup {
  modeId: string;
  players: PlayerRef[];
  cfg: Record<string, string>;
  teams: boolean;
}

export class LocalGame {
  mode: Mode;
  state: any;
  lastActor: string | null = null;
  recorded = false;
  constructor(public setup: LocalSetup) {
    this.mode = getMode(setup.modeId)!;
    this.state = this.mode.init({
      players: setup.players,
      cfg: { ...this.mode.defaultConfig(), ...setup.cfg },
      seed: randomSeed(),
      teams: setup.teams,
      online: false,
    });
  }
  get solo() {
    return this.setup.players.length === 1;
  }
}

let current: LocalGame | null = null;
export const getLocalGame = () => current;
export const startLocalGame = (s: LocalSetup) => (current = new LocalGame(s));
