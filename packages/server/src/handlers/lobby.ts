import { SHIP_DEFINITIONS, ErrorCode } from '@battleship/shared';
import type { Session, TypedServer, TypedSocket } from '../connection.js';
import {
  createRoom,
  findMatchByInviteCode,
  joinRoom,
  startGame,
  removePlayer,
} from '../match-manager.js';
import { toPublicPlayerInfo } from '../state-manager.js';
import { emitError, requireMatch, requireNoMatch, clearStaleMatch } from '../validation.js';
import { startPlacementTimer } from '../turn-orchestrator.js';

export function registerLobbyHandlers(io: TypedServer, socket: TypedSocket, session: Session): void {
  socket.on('create_room', (_, callback) => {
    clearStaleMatch(session, socket);
    if (!requireNoMatch(session, socket)) return;

    const match = createRoom(session.id, session.displayName);
    session.matchId = match.id;
    socket.join(match.id);

    const response = { inviteCode: match.settings.inviteCode!, matchId: match.id };
    if (typeof callback === 'function') callback(response);
    socket.emit('room_created', response);
  });

  socket.on('join_room', (data, callback) => {
    clearStaleMatch(session, socket);
    if (!requireNoMatch(session, socket)) return;

    const match = findMatchByInviteCode(data.inviteCode);
    if (!match) {
      emitError(socket, ErrorCode.ROOM_NOT_FOUND, 'Room does not exist');
      return;
    }

    const result = joinRoom(match.id, session.id, session.displayName);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    session.matchId = match.id;
    socket.join(match.id);

    const players = [...match.players.values()].map(toPublicPlayerInfo);

    socket.emit('match_found', {
      matchId: match.id,
      inviteCode: match.settings.inviteCode!,
      players,
      boardSize: match.boardSize,
    });

    socket.to(match.id).emit('player_joined', {
      playerId: session.id,
      displayName: session.displayName,
    });

    if (typeof callback === 'function') callback({ matchId: match.id });
  });

  socket.on('start_game', () => {
    if (!requireMatch(session, socket)) return;

    const result = startGame(session.matchId!, session.id);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    const match = result.data;

    io.to(match.id).emit('placement_started', {
      boardSize: match.boardSize,
      timeLimit: match.settings.placementTimeLimit,
      shipDefs: SHIP_DEFINITIONS,
    });

    startPlacementTimer(io, match.id);
  });

  socket.on('leave_match', () => {
    if (!session.matchId) return;

    const matchId = session.matchId;
    socket.leave(matchId);
    removePlayer(matchId, session.id);
    session.matchId = null;
  });
}
