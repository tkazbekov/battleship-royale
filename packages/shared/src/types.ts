export type MatchPhase = 'waiting' | 'placing' | 'combat' | 'finished';

/**
 * 'ffa' is the original last-captain-standing free-for-all. 'teams' splits the
 * field into two sides that cannot damage each other, share full intel, and
 * win or lose together.
 */
export type MatchMode = 'ffa' | 'teams';

export type TeamId = 'A' | 'B' | 'C' | 'D';

/** Every team that exists. A match uses the first `teamCount` of them. */
export const TEAM_IDS: TeamId[] = ['A', 'B', 'C', 'D'];

export const MIN_TEAMS = 2;
export const MAX_TEAMS = 4;

export const TEAM_NAMES: Record<TeamId, string> = {
  A: 'Red Fleet',
  B: 'Blue Fleet',
  C: 'Green Fleet',
  D: 'Gold Fleet',
};

/** The teams in play for a match, in order. */
export function activeTeams(teamCount: number): TeamId[] {
  return TEAM_IDS.slice(0, Math.min(Math.max(teamCount, MIN_TEAMS), MAX_TEAMS));
}

export function normalizeTeamCount(requested: unknown): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) return MIN_TEAMS;
  return Math.min(MAX_TEAMS, Math.max(MIN_TEAMS, Math.floor(requested)));
}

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
  mode: MatchMode;
  /** How many fleets are in play. Teams mode only; 2–4. */
  teamCount: number;
  maxPlayers: number;
  placementTimeLimit: number;
  turnTimeLimit: number;
  matchTimeLimit?: number;
  reconnectTimeout: number;
  isPrivate: boolean;
  inviteCode?: string;
}

export type BotSkill = 'rookie' | 'veteran';

export interface PlayerState {
  id: string;
  displayName: string;
  /** Set in teams mode only; undefined in a free-for-all. */
  teamId?: TeamId;
  /** Bots have no socket and never disconnect. */
  isBot?: boolean;
  botSkill?: BotSkill;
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
  hostId: string;
  players: Map<string, PlayerState>;
  turnOrder: string[];
  activeTurnIndex: number;
  turnNumber: number;
  shots: Shot[];
  settings: MatchSettings;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** Absolute deadline for the whole match, when a time limit is set. */
  matchEndsAt?: number;
  /** Present only while a rematch vote is open. */
  rematch?: RematchState;
  /** Set when this match is one group of a tournament round. */
  tournamentId?: string;
  roundIndex?: number;
}

export interface RematchState {
  /** playerId -> accepted. Absent means they haven't answered yet. */
  votes: Map<string, boolean>;
  deadline: number;
  /** True once the deadline was shortened by a majority of yes votes. */
  hastened: boolean;
}

export interface PublicPlayerInfo {
  id: string;
  displayName: string;
  teamId?: TeamId;
  isBot?: boolean;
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
  hostId: string;
  maxPlayers: number;
  mode: MatchMode;
  teamCount: number;
  /** Absolute match deadline, or null when the match is uncapped. */
  matchEndsAt: number | null;
  myTeamId?: TeamId;
  /**
   * Teammates' live fleets, in teams mode only. Coordination is the point of
   * the mode: you need to know where your allies are so you can divide the
   * grid and read their damage.
   */
  allyShips: RevealedShip[];
  /** Teammate ids, so the client can render their shots as the team's. */
  allyIds: string[];
  /**
   * True once this player has been eliminated. They keep receiving the public
   * match feed but can no longer act — and, deliberately, still never see live
   * ship positions, so being knocked out doesn't turn someone into an intel
   * leak for whoever they're sitting next to.
   */
  isSpectator: boolean;
}

// --- Tournaments ------------------------------------------------------------

/** Only 'ffa' is implemented; 'teams' is the seam a team tournament slots into. */
export type TournamentFormat = 'ffa' | 'teams';

export type TournamentPhase = 'lobby' | 'running' | 'finished';

/**
 * A competitor in a bracket. One player under the FFA format; a roster under a
 * team format. The bracket, standings and points only ever handle entrant ids,
 * which is what keeps a team tournament a mapping change rather than a rewrite.
 */
export interface Entrant {
  id: string;
  displayName: string;
  /** One player today. A team format would put a whole roster here. */
  playerIds: string[];
  isBot: boolean;
  hits: number;
  misses: number;
  roundsPlayed: number;
  /** Absent while still in it. */
  eliminatedInRound?: number;
}

export interface TournamentGroup {
  entrantIds: string[];
  /** Absent for a bye, which advances unplayed. */
  matchId?: string;
  winnerId?: string;
  complete: boolean;
}

export interface TournamentRound {
  index: number;
  groups: TournamentGroup[];
}

export interface TournamentSettings {
  groupSize: number;
  matchTimeLimit: number;
}

export interface TournamentStanding {
  entrantId: string;
  displayName: string;
  place: number;
  points: number;
  hits: number;
  misses: number;
  roundsPlayed: number;
  eliminatedInRound?: number;
}

/** What the client is shown. Mirrors Tournament without the Maps. */
export interface TournamentView {
  id: string;
  code: string;
  hostId: string;
  format: TournamentFormat;
  phase: TournamentPhase;
  settings: TournamentSettings;
  entrants: Entrant[];
  rounds: TournamentRound[];
  championId?: string;
  standings?: TournamentStanding[];
  /** The match this viewer should be playing right now, if any. */
  myMatchId?: string;
}

export const ErrorCode = {
  AUTH_FAILED: 'AUTH_FAILED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_FULL: 'ROOM_FULL',
  MATCH_IN_PROGRESS: 'MATCH_IN_PROGRESS',
  MATCH_NOT_FOUND: 'MATCH_NOT_FOUND',
  NOT_ENOUGH_PLAYERS: 'NOT_ENOUGH_PLAYERS',
  NOT_HOST: 'NOT_HOST',
  ALREADY_IN_MATCH: 'ALREADY_IN_MATCH',
  MATCHMAKING_FAILED: 'MATCHMAKING_FAILED',
  INVALID_TEAM: 'INVALID_TEAM',
  TEAM_FULL: 'TEAM_FULL',
  TEAMS_UNBALANCED: 'TEAMS_UNBALANCED',
  ALREADY_VOTED: 'ALREADY_VOTED',
  TOURNAMENT_NOT_FOUND: 'TOURNAMENT_NOT_FOUND',
  TOURNAMENT_IN_PROGRESS: 'TOURNAMENT_IN_PROGRESS',
  TOURNAMENT_FULL: 'TOURNAMENT_FULL',
  UNSUPPORTED_FORMAT: 'UNSUPPORTED_FORMAT',
  INVALID_PLACEMENT: 'INVALID_PLACEMENT',
  WRONG_PHASE: 'WRONG_PHASE',
  ALREADY_PLACED: 'ALREADY_PLACED',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  OUT_OF_BOUNDS: 'OUT_OF_BOUNDS',
  ALREADY_FIRED: 'ALREADY_FIRED',
  PLAYER_ELIMINATED: 'PLAYER_ELIMINATED',
  RECONNECT_EXPIRED: 'RECONNECT_EXPIRED',
  NOT_IN_MATCH: 'NOT_IN_MATCH',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  RATE_LIMITED: 'RATE_LIMITED',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface GameError {
  code: ErrorCode;
  message: string;
}

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: GameError };

export interface ShotOutcome {
  results: HitResult[];
  eliminatedPlayers: string[];
}

export type GameOverReason = 'elimination' | 'time_limit';

export interface GameOverResult {
  /** First (or only) winner. In teams mode, see `winners` for the full side. */
  winnerId: string;
  winners: string[];
  winnerTeamId?: TeamId;
  reason: GameOverReason;
  rankings: PlayerResult[];
}

export interface PlayerResult {
  playerId: string;
  displayName: string;
  teamId?: TeamId;
  hits: number;
  misses: number;
  accuracy: number;
  shipsRemaining: number;
  eliminated: boolean;
  eliminatedAt?: number;
}
