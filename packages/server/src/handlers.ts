import { SHIP_DEFINITIONS, ErrorCode } from '@battleship/shared';
import { type Session, type TypedServer, type TypedSocket } from './connection.js';
import {
  createRoom,
  findMatchByInviteCode,
  joinRoom,
  startGame,
  removePlayer,
} from './match-manager.js';
import { getMatch, getPlayerView, toPublicPlayerInfo } from './state-manager.js';
import { validatePlacement, checkGameOver } from './engine/game-engine.js';
import { clearTurnTimer, clearPlacementTimer } from './timers.js';
import { emitError, requireMatch, requireNoMatch, clearStaleMatch } from './validation.js';
import {
  finishMatch,
  advanceTurn,
  startPlacementTimer,
  transitionToCombat,
  handleShotLogic,
} from './turn-orchestrator.js';

export function registerHandlers(io: TypedServer, socket: TypedSocket): void {
  const session = socket.data.session as Session;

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

  socket.on('place_ships', (data) => {
    const match = requireMatch(session, socket);
    if (!match) return;

    if (match.phase !== 'placing') {
      emitError(socket, ErrorCode.WRONG_PHASE, 'Not in placement phase');
      return;
    }

    const player = match.players.get(session.id);
    if (!player) return;

    if (player.placementReady) {
      emitError(socket, ErrorCode.ALREADY_PLACED, 'Ships already submitted');
      return;
    }

    const result = validatePlacement(match.boardSize, data.ships);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    player.ships = result.data;
    player.placementReady = true;

    io.to(match.id).emit('player_ready', { playerId: session.id });

    const allReady = [...match.players.values()].every((p) => p.placementReady);
    if (allReady) {
      clearPlacementTimer(match.id);
      transitionToCombat(io, match.id);
    }
  });

  socket.on('fire_shot', (data) => {
    const match = requireMatch(session, socket);
    if (!match) return;

    if (match.phase !== 'combat') {
      emitError(socket, ErrorCode.WRONG_PHASE, 'Not in combat phase');
      return;
    }

    const player = match.players.get(session.id);
    if (!player?.alive) {
      emitError(socket, ErrorCode.PLAYER_ELIMINATED, 'You have been eliminated');
      return;
    }

    const activeId = match.turnOrder[match.activeTurnIndex];
    if (activeId !== session.id) {
      emitError(socket, ErrorCode.NOT_YOUR_TURN, "It's not your turn");
      return;
    }

    clearTurnTimer(match.id);
    handleShotLogic(io, match.id, session.id, data.x, data.y, socket);
  });

  socket.on('rejoin_match', (data) => {
    if (session.matchId && session.matchId !== data.matchId) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are already in a different match');
      return;
    }

    const match = getMatch(data.matchId);
    if (!match || match.phase === 'finished') {
      session.matchId = null;
      socket.emit('match_expired', { matchId: data.matchId });
      return;
    }

    const player = match.players.get(session.id);
    if (!player) {
      emitError(socket, ErrorCode.NOT_IN_MATCH, 'You are not in this match');
      return;
    }

    player.connected = true;
    player.disconnectedAt = undefined;
    session.matchId = match.id;
    socket.join(match.id);

    const view = getPlayerView(match.id, session.id);
    if (view) socket.emit('state_sync', view);

    io.to(match.id).emit('player_reconnected', { playerId: session.id });
  });

  socket.on('leave_match', () => {
    if (!session.matchId) return;

    const matchId = session.matchId;
    socket.leave(matchId);
    removePlayer(matchId, session.id);
    session.matchId = null;
  });

  socket.on('time_sync', (data) => {
    socket.emit('time_sync_response', {
      clientTime: data.t,
      serverTime: Date.now(),
    });
  });

  socket.on('disconnect', () => {
    if (!session.matchId) return;

    const match = getMatch(session.matchId);
    if (!match) return;

    const player = match.players.get(session.id);
    if (!player) return;

    player.connected = false;
    player.disconnectedAt = Date.now();
    session.socketId = null;
    socket.leave(match.id);

    io.to(match.id).emit('player_disconnected', {
      playerId: session.id,
      reconnectTimeout: match.settings.reconnectTimeout,
    });

    const reconnectMs = match.settings.reconnectTimeout * 1000;
    setTimeout(() => {
      const current = getMatch(match.id);
      if (!current) return;

      const p = current.players.get(session.id);
      if (!p || p.connected) return;

      p.alive = false;
      io.to(match.id).emit('player_eliminated', {
        playerId: session.id,
        ships: p.ships,
      });

      const gameOverResult = checkGameOver(current);
      if (gameOverResult) {
        finishMatch(io, match.id, gameOverResult);
      } else if (
        current.phase === 'combat' &&
        current.turnOrder[current.activeTurnIndex] === session.id
      ) {
        advanceTurn(io, match.id);
      }
    }, reconnectMs);
  });
}
