import { v4 as uuidv4 } from 'uuid';
import type {
  MatchState,
  MatchSettings,
  MatchMode,
  PlayerState,
  Result,
  TeamId,
  BotSkill,
} from '@battleship/shared';
import {
  BOARD_SIZE,
  MIN_PLAYERS,
  MAX_PLAYERS,
  PLACEMENT_TIME_LIMIT,
  TURN_TIME_LIMIT,
  RECONNECT_TIMEOUT,
  TEAM_NAMES,
  activeTeams,
  boardSizeForPlayers,
  normalizeMatchTimeLimit,
  normalizeTeamCount,
  ErrorCode,
} from '@battleship/shared';
import { getMatch, setMatch, deleteMatch, getMatchIds } from './state-manager.js';
import { buildTurnOrder } from './engine/game-engine.js';
import { matchLog } from './logger.js';
import { clearMatchTimers } from './timers.js';

function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

const inviteCodes = new Map<string, string>();

function createDefaultPlayer(
  id: string,
  displayName: string,
  teamId?: TeamId,
): PlayerState {
  return {
    id,
    displayName,
    teamId,
    ships: [],
    hits: 0,
    misses: 0,
    alive: true,
    connected: true,
    placementReady: false,
  };
}

const BOT_NAMES = [
  'Commodore Byte',
  'Admiral Nought',
  'Captain Cipher',
  'Bosun Binary',
  'Ensign Echo',
  'Skipper Sigma',
  'Mate Modulo',
  'Pilot Parity',
  'Rear Admiral Root',
  'Lieutenant Loop',
  'Chief Checksum',
];

/**
 * Adds a bot to a waiting room. Bots are ordinary players with no session —
 * they never disconnect, and every path that emits to a socket already skips
 * anyone without one.
 */
export function addBot(matchId: string, skill: BotSkill = 'veteran'): Result<PlayerState> {
  const match = getMatch(matchId);
  if (!match) return { ok: false, error: { code: ErrorCode.MATCH_NOT_FOUND, message: 'Match does not exist' } };
  if (match.phase !== 'waiting') return { ok: false, error: { code: ErrorCode.MATCH_IN_PROGRESS, message: 'Match has already started' } };
  if (match.players.size >= match.settings.maxPlayers) return { ok: false, error: { code: ErrorCode.ROOM_FULL, message: 'Room is full' } };

  const taken = new Set([...match.players.values()].map((p) => p.displayName));
  const name = BOT_NAMES.find((n) => !taken.has(n)) ?? `Bot ${match.players.size + 1}`;

  const teamId = match.settings.mode === 'teams' ? smallestTeam(match) : undefined;
  const bot: PlayerState = {
    ...createDefaultPlayer(uuidv4(), name, teamId),
    isBot: true,
    botSkill: skill,
  };

  match.players.set(bot.id, bot);
  return { ok: true, data: bot };
}

export function removeBot(matchId: string, botId: string): Result<MatchState> {
  const match = getMatch(matchId);
  if (!match) return { ok: false, error: { code: ErrorCode.MATCH_NOT_FOUND, message: 'Match does not exist' } };
  if (match.phase !== 'waiting') return { ok: false, error: { code: ErrorCode.MATCH_IN_PROGRESS, message: 'Match has already started' } };

  const player = match.players.get(botId);
  if (!player?.isBot) return { ok: false, error: { code: ErrorCode.NOT_IN_MATCH, message: 'No such bot' } };

  match.players.delete(botId);
  return { ok: true, data: match };
}

export function hasHumans(match: MatchState): boolean {
  return [...match.players.values()].some((p) => !p.isBot);
}

/** The fleets in play for this match. */
export function matchTeams(match: MatchState): TeamId[] {
  return activeTeams(match.settings.teamCount);
}

export function teamSizes(match: MatchState): Record<TeamId, number> {
  const sizes = Object.fromEntries(
    matchTeams(match).map((t) => [t, 0]),
  ) as Record<TeamId, number>;

  for (const p of match.players.values()) {
    if (p.teamId && p.teamId in sizes) sizes[p.teamId]++;
  }
  return sizes;
}

/** The thinnest side, so joiners fill a room evenly by default. */
export function smallestTeam(match: MatchState): TeamId {
  const sizes = teamSizes(match);
  return matchTeams(match).reduce((best, t) => (sizes[t] < sizes[best] ? t : best));
}

export function setPlayerTeam(
  matchId: string,
  playerId: string,
  teamId: TeamId,
): Result<MatchState> {
  const match = getMatch(matchId);
  if (!match) return { ok: false, error: { code: ErrorCode.MATCH_NOT_FOUND, message: 'Match does not exist' } };
  if (match.phase !== 'waiting') return { ok: false, error: { code: ErrorCode.MATCH_IN_PROGRESS, message: 'Match has already started' } };
  if (match.settings.mode !== 'teams') return { ok: false, error: { code: ErrorCode.INVALID_TEAM, message: 'This match is a free-for-all' } };
  // Must be a team this match is actually using, not just a team that exists.
  if (!matchTeams(match).includes(teamId)) return { ok: false, error: { code: ErrorCode.INVALID_TEAM, message: 'No such team in this match' } };

  const player = match.players.get(playerId);
  if (!player) return { ok: false, error: { code: ErrorCode.NOT_IN_MATCH, message: 'You are not in this match' } };

  if (player.teamId !== teamId) {
    const perTeamCap = Math.ceil(match.settings.maxPlayers / match.settings.teamCount);
    if (teamSizes(match)[teamId] >= perTeamCap) {
      return { ok: false, error: { code: ErrorCode.TEAM_FULL, message: `${TEAM_NAMES[teamId]} is full` } };
    }
    player.teamId = teamId;
  }

  return { ok: true, data: match };
}

/** Evens out the sides, preserving existing assignments where it can. */
export function autoBalanceTeams(match: MatchState): void {
  const players = [...match.players.values()];
  const teams = matchTeams(match);
  const perTeamCap = Math.ceil(players.length / teams.length);
  const counts = Object.fromEntries(teams.map((t) => [t, 0])) as Record<TeamId, number>;

  // Keep anyone already on a side that still has room; everyone else is
  // reassigned below.
  for (const p of players) {
    if (p.teamId && p.teamId in counts && counts[p.teamId] < perTeamCap) {
      counts[p.teamId]++;
    } else {
      p.teamId = undefined;
    }
  }

  for (const p of players) {
    if (p.teamId) continue;
    const target = teams.reduce((best, t) => (counts[t] < counts[best] ? t : best));
    p.teamId = target;
    counts[target]++;
  }
}

export function clampMaxPlayers(requested: unknown): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) return MAX_PLAYERS;
  return Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, Math.floor(requested)));
}

export interface CreateRoomOptions {
  maxPlayers?: number;
  mode?: MatchMode;
  /** Fleets in play, 2–4. Teams mode only. */
  teamCount?: unknown;
  /** Seconds; 0 or omitted means the match is uncapped. */
  matchTimeLimit?: unknown;
}

/**
 * The grace period a dropped player gets, in seconds. Env-tunable for the same
 * reason bot pacing is: 30s is right for a person fumbling with wifi, and pure
 * dead time for a harness asserting on what happens when it runs out.
 */
function reconnectTimeout(): number {
  const parsed = Number(process.env.RECONNECT_TIMEOUT_SEC);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : RECONNECT_TIMEOUT;
}

export function createRoom(
  playerId: string,
  displayName: string,
  options: CreateRoomOptions = {},
): MatchState {
  const matchId = uuidv4();
  const mode: MatchMode = options.mode === 'teams' ? 'teams' : 'ffa';

  let code = generateInviteCode();
  while (inviteCodes.has(code)) {
    code = generateInviteCode();
  }
  inviteCodes.set(code, matchId);

  const settings: MatchSettings = {
    mode,
    teamCount: normalizeTeamCount(options.teamCount),
    maxPlayers: clampMaxPlayers(options.maxPlayers),
    placementTimeLimit: PLACEMENT_TIME_LIMIT,
    turnTimeLimit: TURN_TIME_LIMIT,
    matchTimeLimit: normalizeMatchTimeLimit(options.matchTimeLimit),
    reconnectTimeout: reconnectTimeout(),
    isPrivate: true,
    inviteCode: code,
  };

  const player = createDefaultPlayer(playerId, displayName, mode === 'teams' ? 'A' : undefined);

  const state: MatchState = {
    id: matchId,
    phase: 'waiting',
    // Provisional — the real size is locked in at startGame() from the
    // final player count.
    boardSize: BOARD_SIZE,
    hostId: playerId,
    players: new Map([[playerId, player]]),
    turnOrder: [],
    activeTurnIndex: 0,
    turnNumber: 0,
    shots: [],
    settings,
    createdAt: Date.now(),
  };

  setMatch(matchId, state);
  return state;
}

export function findMatchByInviteCode(code: string): MatchState | undefined {
  const matchId = inviteCodes.get(code.toUpperCase());
  if (!matchId) return undefined;
  return getMatch(matchId);
}

export function joinRoom(
  matchId: string,
  playerId: string,
  displayName: string,
): Result<MatchState> {
  const match = getMatch(matchId);
  if (!match) return { ok: false, error: { code: ErrorCode.ROOM_NOT_FOUND, message: 'Room does not exist' } };
  if (match.phase !== 'waiting') return { ok: false, error: { code: ErrorCode.MATCH_IN_PROGRESS, message: 'Match has already started' } };
  if (match.players.size >= match.settings.maxPlayers) return { ok: false, error: { code: ErrorCode.ROOM_FULL, message: 'Room is full' } };
  if (match.players.has(playerId)) return { ok: true, data: match };

  // Land on the thinner side so a room fills evenly by default; players can
  // still switch before the host starts.
  const teamId = match.settings.mode === 'teams' ? smallestTeam(match) : undefined;
  match.players.set(playerId, createDefaultPlayer(playerId, displayName, teamId));
  return { ok: true, data: match };
}

export function startGame(
  matchId: string,
  requesterId: string,
): Result<MatchState> {
  const match = getMatch(matchId);
  if (!match) return { ok: false, error: { code: ErrorCode.MATCH_NOT_FOUND, message: 'Match does not exist' } };
  if (match.phase !== 'waiting') return { ok: false, error: { code: ErrorCode.MATCH_IN_PROGRESS, message: 'Match has already started' } };

  if (match.hostId !== requesterId) return { ok: false, error: { code: ErrorCode.NOT_HOST, message: 'Only the host can start the game' } };
  if (match.players.size < MIN_PLAYERS) return { ok: false, error: { code: ErrorCode.NOT_ENOUGH_PLAYERS, message: `Need at least ${MIN_PLAYERS} players` } };

  if (match.settings.mode === 'teams') {
    const sizes = teamSizes(match);
    const empty = matchTeams(match).filter((t) => sizes[t] === 0);
    if (empty.length > 0) {
      return {
        ok: false,
        error: {
          code: ErrorCode.TEAMS_UNBALANCED,
          message:
            empty.length === 1
              ? `${TEAM_NAMES[empty[0]]} needs at least one captain`
              : 'Every fleet needs at least one captain',
        },
      };
    }
  }

  match.phase = 'placing';
  match.startedAt = Date.now();
  match.boardSize = boardSizeForPlayers(match.players.size);

  match.turnOrder = buildTurnOrder([...match.players.values()], match.settings.mode);

  return { ok: true, data: match };
}

/**
 * Promotes the next connected player when the host leaves the waiting room.
 * Returns the new host id, or null if the host is unchanged or the room is
 * now empty. Only meaningful before the match starts — once ships are being
 * placed there is nothing left for a host to do.
 */
export function reassignHostIfNeeded(match: MatchState): string | null {
  if (match.players.has(match.hostId)) return null;

  const next =
    [...match.players.values()].find((p) => p.connected) ??
    [...match.players.values()][0];

  if (!next) return null;

  match.hostId = next.id;
  return next.id;
}

/**
 * Rewinds a finished match to placement with the same roster, teams and
 * settings. Reuses the match id so clients keep their existing session
 * pointer and the invite code stays valid.
 */
export function resetForRematch(match: MatchState, participantIds: string[]): void {
  const keep = new Set(participantIds);

  for (const id of [...match.players.keys()]) {
    if (!keep.has(id)) match.players.delete(id);
  }

  for (const player of match.players.values()) {
    player.ships = [];
    player.hits = 0;
    player.misses = 0;
    player.alive = true;
    player.placementReady = false;
  }

  reassignHostIfNeeded(match);

  match.phase = 'placing';
  match.shots = [];
  match.turnNumber = 0;
  match.activeTurnIndex = 0;
  match.startedAt = Date.now();
  match.finishedAt = undefined;
  // Re-armed by the next combat start, not carried over from the last match.
  match.matchEndsAt = undefined;
  match.rematch = undefined;
  match.boardSize = boardSizeForPlayers(match.players.size);
  match.turnOrder = buildTurnOrder([...match.players.values()], match.settings.mode);
}

export function removePlayer(matchId: string, playerId: string): string | null {
  const match = getMatch(matchId);
  if (!match) return null;

  match.players.delete(playerId);

  if (match.players.size === 0) {
    cleanupMatch(matchId);
    return null;
  }

  return reassignHostIfNeeded(match);
}

export function cleanupMatch(matchId: string): void {
  clearMatchTimers(matchId);
  const match = getMatch(matchId);
  if (match?.settings.inviteCode) {
    inviteCodes.delete(match.settings.inviteCode);
  }
  if (match) {
    matchLog(matchId).info({
      event: 'match_cleaned',
      phase: match.phase,
      players: match.players.size,
      bots: [...match.players.values()].filter((p) => p.isBot).length,
    });
  }
  deleteMatch(matchId);
}

export function cleanupAbandonedMatches(): void {
  for (const matchId of getMatchIds()) {
    const match = getMatch(matchId);
    if (!match) continue;

    // Humans only. Bots are permanently "connected", so asking whether every
    // *player* has gone would leave a match whose humans all left running
    // forever, timers and all.
    const humans = [...match.players.values()].filter((p) => !p.isBot);
    const abandoned = humans.every((p) => !p.connected);
    if (!abandoned) continue;

    if (match.phase === 'finished') {
      cleanupMatch(matchId);
      continue;
    }

    const disconnectTimes = humans
      .filter((p) => p.disconnectedAt)
      .map((p) => p.disconnectedAt!);

    // No humans at all, or none that ever recorded a disconnect: nothing is
    // coming back for this match.
    if (disconnectTimes.length === 0) {
      cleanupMatch(matchId);
      continue;
    }

    if (Date.now() - Math.min(...disconnectTimes) > 60_000) {
      cleanupMatch(matchId);
    }
  }
}
