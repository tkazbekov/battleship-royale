export type MatchPhase = 'waiting' | 'placing' | 'combat' | 'finished';

export interface Cell {
  x: number;
  y: number;
}

export interface Ship {
  type: string;
  cells: Cell[];
  hits: Cell[];
  sunk: boolean;
}

export interface ShipPlacement {
  type: string;
  origin: Cell;
  direction: 'horizontal' | 'vertical';
}

export interface HitResult {
  targetPlayerId: string;
  hit: boolean;
  sunk: boolean;
  shipType?: string;
}

export interface Shot {
  x: number;
  y: number;
  playerId: string;
  results: HitResult[];
  turnNumber: number;
  timestamp: number;
}

export interface MatchSettings {
  maxPlayers: number;
  placementTimeLimit: number;
  turnTimeLimit: number;
  matchTimeLimit?: number;
  reconnectTimeout: number;
  isPrivate: boolean;
  inviteCode?: string;
}

export interface PlayerState {
  id: string;
  displayName: string;
  ships: Ship[];
  hits: number;
  misses: number;
  alive: boolean;
  connected: boolean;
  placementReady: boolean;
  disconnectedAt?: number;
}

export interface MatchState {
  id: string;
  phase: MatchPhase;
  boardSize: number;
  players: Map<string, PlayerState>;
  turnOrder: string[];
  activeTurnIndex: number;
  turnNumber: number;
  shots: Shot[];
  settings: MatchSettings;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export interface PublicPlayerInfo {
  id: string;
  displayName: string;
  alive: boolean;
  hits: number;
  misses: number;
  shipsRemaining: number;
  connected: boolean;
}

export interface RevealedShip {
  ownerId: string;
  ship: Ship;
}

export interface PlayerView {
  matchId: string;
  phase: MatchPhase;
  boardSize: number;
  myShips: Ship[];
  players: PublicPlayerInfo[];
  shots: Shot[];
  sunkShips: RevealedShip[];
  activePlayerId: string;
  isMyTurn: boolean;
  turnNumber: number;
}

export interface GameError {
  code: string;
  message: string;
}

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: GameError };

export interface ShotOutcome {
  results: HitResult[];
  eliminatedPlayers: string[];
}

export interface GameOverResult {
  winnerId: string;
  rankings: PlayerResult[];
}

export interface PlayerResult {
  playerId: string;
  displayName: string;
  hits: number;
  misses: number;
  accuracy: number;
  shipsRemaining: number;
  eliminated: boolean;
  eliminatedAt?: number;
}
