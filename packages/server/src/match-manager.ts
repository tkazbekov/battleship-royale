import { v4 as uuidv4 } from 'uuid';
import type { MatchState, MatchSettings, PlayerState, Result } from '@battleship/shared';
import {
  BOARD_SIZE,
  MIN_PLAYERS,
  MAX_PLAYERS,
  PLACEMENT_TIME_LIMIT,
  TURN_TIME_LIMIT,
  RECONNECT_TIMEOUT,
  boardSizeForPlayers,
  ErrorCode,
} from '@battleship/shared';
import { getMatch, setMatch, deleteMatch, getMatchIds } from './state-manager.js';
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

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createDefaultPlayer(id: string, displayName: string): PlayerState {
  return {
    id,
    displayName,
    ships: [],
    hits: 0,
    misses: 0,
    alive: true,
    connected: true,
    placementReady: false,
  };
}

export function clampMaxPlayers(requested: unknown): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) return MAX_PLAYERS;
  return Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, Math.floor(requested)));
}

export function createRoom(
  playerId: string,
  displayName: string,
  maxPlayers?: number,
): MatchState {
  const matchId = uuidv4();

  let code = generateInviteCode();
  while (inviteCodes.has(code)) {
    code = generateInviteCode();
  }
  inviteCodes.set(code, matchId);

  const settings: MatchSettings = {
    maxPlayers: clampMaxPlayers(maxPlayers),
    placementTimeLimit: PLACEMENT_TIME_LIMIT,
    turnTimeLimit: TURN_TIME_LIMIT,
    reconnectTimeout: RECONNECT_TIMEOUT,
    isPrivate: true,
    inviteCode: code,
  };

  const player = createDefaultPlayer(playerId, displayName);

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

  match.players.set(playerId, createDefaultPlayer(playerId, displayName));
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

  match.phase = 'placing';
  match.startedAt = Date.now();
  match.boardSize = boardSizeForPlayers(match.players.size);

  match.turnOrder = shuffle([...match.players.keys()]);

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
  deleteMatch(matchId);
}

export function cleanupAbandonedMatches(): void {
  for (const matchId of getMatchIds()) {
    const match = getMatch(matchId);
    if (!match) continue;

    const allDisconnected = [...match.players.values()].every((p) => !p.connected);
    if (!allDisconnected) continue;

    if (match.phase === 'finished') {
      cleanupMatch(matchId);
      continue;
    }

    const oldestDisconnect = Math.min(
      ...[...match.players.values()]
        .filter((p) => p.disconnectedAt)
        .map((p) => p.disconnectedAt!),
    );
    if (Date.now() - oldestDisconnect > 60_000) {
      cleanupMatch(matchId);
    }
  }
}
