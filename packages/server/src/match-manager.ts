import { v4 as uuidv4 } from 'uuid';
import type { MatchState, MatchSettings, PlayerState, Result } from '@battleship/shared';
import {
  BOARD_SIZE,
  MAX_PLAYERS,
  PLACEMENT_TIME_LIMIT,
  TURN_TIME_LIMIT,
  RECONNECT_TIMEOUT,
  ErrorCode,
} from '@battleship/shared';
import { getMatch, setMatch, deleteMatch, getAllMatches } from './state-manager.js';

function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

const inviteCodes = new Map<string, string>();

export function createRoom(playerId: string, displayName: string): MatchState {
  const matchId = uuidv4();

  let code = generateInviteCode();
  while (inviteCodes.has(code)) {
    code = generateInviteCode();
  }
  inviteCodes.set(code, matchId);

  const settings: MatchSettings = {
    maxPlayers: MAX_PLAYERS,
    placementTimeLimit: PLACEMENT_TIME_LIMIT,
    turnTimeLimit: TURN_TIME_LIMIT,
    reconnectTimeout: RECONNECT_TIMEOUT,
    isPrivate: true,
    inviteCode: code,
  };

  const player: PlayerState = {
    id: playerId,
    displayName,
    ships: [],
    hits: 0,
    misses: 0,
    alive: true,
    connected: true,
    placementReady: false,
  };

  const state: MatchState = {
    id: matchId,
    phase: 'waiting',
    boardSize: BOARD_SIZE,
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

  const player: PlayerState = {
    id: playerId,
    displayName,
    ships: [],
    hits: 0,
    misses: 0,
    alive: true,
    connected: true,
    placementReady: false,
  };

  match.players.set(playerId, player);
  return { ok: true, data: match };
}

export function startGame(
  matchId: string,
  requesterId: string,
): Result<MatchState> {
  const match = getMatch(matchId);
  if (!match) return { ok: false, error: { code: ErrorCode.MATCH_NOT_FOUND, message: 'Match does not exist' } };
  if (match.phase !== 'waiting') return { ok: false, error: { code: ErrorCode.MATCH_IN_PROGRESS, message: 'Match has already started' } };

  const playerIds = [...match.players.keys()];
  if (playerIds[0] !== requesterId) return { ok: false, error: { code: ErrorCode.NOT_HOST, message: 'Only the host can start the game' } };
  if (match.players.size < 2) return { ok: false, error: { code: ErrorCode.NOT_ENOUGH_PLAYERS, message: 'Need at least 2 players' } };

  match.phase = 'placing';
  match.startedAt = Date.now();

  const shuffled = [...match.players.keys()].sort(() => Math.random() - 0.5);
  match.turnOrder = shuffled;

  return { ok: true, data: match };
}

export function removePlayer(matchId: string, playerId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  match.players.delete(playerId);

  if (match.players.size === 0) {
    cleanupMatch(matchId);
  }
}

export function cleanupMatch(matchId: string): void {
  const match = getMatch(matchId);
  if (match?.settings.inviteCode) {
    inviteCodes.delete(match.settings.inviteCode);
  }
  deleteMatch(matchId);
}

export function cleanupAbandonedMatches(): void {
  for (const [matchId, match] of getAllMatches()) {
    if (match.phase === 'finished') {
      const allDisconnected = [...match.players.values()].every((p) => !p.connected);
      if (allDisconnected) {
        cleanupMatch(matchId);
      }
    }

    const allDisconnected = [...match.players.values()].every((p) => !p.connected);
    if (allDisconnected && match.phase !== 'finished') {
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
}
