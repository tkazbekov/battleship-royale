export interface ShipDefinition {
  type: string;
  size: number;
}

export const SHIP_DEFINITIONS: ShipDefinition[] = [
  { type: 'Carrier', size: 5 },
  { type: 'Battleship', size: 4 },
  { type: 'Destroyer', size: 3 },
  { type: 'Submarine', size: 3 },
  { type: 'Patrol Boat', size: 2 },
];

export const BOARD_SIZE = 10;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 12;

/**
 * Board size scales with the field so the hit ratio stays interesting.
 *
 * The target is roughly 46% density (ship cells over board cells) at the top
 * of each tier, which keeps a 12-player match hitting about as often as a
 * 2-player one. Sizing by area rather than by player count directly is what
 * lets the cap move without the game changing character.
 *
 * The server picks this when the match starts, from the final player count.
 */
export function boardSizeForPlayers(playerCount: number): number {
  if (playerCount <= 2) return 10;
  if (playerCount <= 4) return 12;
  if (playerCount <= 6) return 15;
  if (playerCount <= 9) return 18;
  return 21;
}

export const MAX_BOARD_SIZE = boardSizeForPlayers(MAX_PLAYERS);

export const PLACEMENT_TIME_LIMIT = 30;
export const TURN_TIME_LIMIT = 15;
export const RECONNECT_TIMEOUT = 30;

/** How long a quick match search waits before giving up, in seconds. */
export const QUEUE_TIMEOUT = 60;

/**
 * Throttle for streaming in-progress placements to teammates, in ms. The
 * client throttles at this interval; the server drops anything arriving
 * appreciably faster.
 */
export const PLACEMENT_PREVIEW_INTERVAL = 150;

/**
 * Per-socket inbound event budget. Honest peak traffic is a few events per
 * second, so these are generous — a real player should never see the ceiling.
 */
export const RATE_LIMIT_CAPACITY = 30;
export const RATE_LIMIT_REFILL_PER_SEC = 15;
/** Minimum gap between RATE_LIMITED responses, so the notice isn't the spam. */
export const RATE_LIMIT_NOTICE_MS = 2000;

/**
 * Selectable match durations in seconds. 0 means no cap — the default, so a
 * match plays out until someone wins unless the host says otherwise.
 */
export const MATCH_TIME_LIMIT_OPTIONS = [0, 300, 600] as const;

export function normalizeMatchTimeLimit(requested: unknown): number {
  return MATCH_TIME_LIMIT_OPTIONS.includes(requested as never) ? (requested as number) : 0;
}

/** Full window for everyone to answer a rematch prompt. */
export const REMATCH_VOTE_TIMEOUT = 60;
/** Shortened window once a majority has already said yes. */
export const REMATCH_MAJORITY_TIMEOUT = 10;

export const TOTAL_SHIP_CELLS = SHIP_DEFINITIONS.reduce((sum, s) => sum + s.size, 0);

/**
 * How long a bot pauses before firing. Not for realism — without it the bot
 * would sit until its 15s turn timer expired, and a human can't follow a
 * volley that resolves instantly either.
 */
export const BOT_TURN_DELAY_MS = 700;
export const BOT_TURN_JITTER_MS = 600;

/** Entrants per group in a tournament round, and the bounds on that. */
export const DEFAULT_GROUP_SIZE = 4;
export const MIN_GROUP_SIZE = 2;
export const MIN_ENTRANTS = 2;
export const MAX_ENTRANTS = 32;

/**
 * Tournament points by finishing place.
 *
 * Fixed rather than scaled by field size, so a win is worth the same wherever
 * it happens — the property a meta-tournament across several events depends
 * on. Every entrant scores at least once for turning up.
 */
export const TOURNAMENT_POINTS = [15, 10, 7, 5, 4, 3, 2, 2, 1, 1, 1, 1] as const;

export function pointsForPlace(place: number): number {
  // The fallback is what guarantees "everyone scores" stays true if the
  // entrant cap ever grows past the table.
  return TOURNAMENT_POINTS[place - 1] ?? 1;
}
