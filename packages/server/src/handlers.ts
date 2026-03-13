import { type Server, type Socket } from 'socket.io';
import type { ShipPlacement } from '@battleship/shared';
import { SHIP_DEFINITIONS, ErrorCode } from '@battleship/shared';
import { type Session, getSession, getSessionByPlayerId } from './connection.js';
import {
  createRoom,
  findMatchByInviteCode,
  joinRoom,
  startGame,
  removePlayer,
} from './match-manager.js';
import { getMatch, getPlayerView } from './state-manager.js';
import {
  validatePlacement,
  processShot,
  checkGameOver,
  autoPlaceShips,
} from './engine/game-engine.js';

const turnTimers = new Map<string, ReturnType<typeof setTimeout>>();
const placementTimers = new Map<string, ReturnType<typeof setTimeout>>();

function emitError(socket: Socket, code: ErrorCode, message: string): void {
  socket.emit('error', { code, message });
}

function advanceTurn(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match || match.phase !== 'combat') return;

  let nextIndex = (match.activeTurnIndex + 1) % match.turnOrder.length;
  let found = false;

  for (let i = 0; i < match.turnOrder.length; i++) {
    const candidate = match.players.get(match.turnOrder[nextIndex]);
    if (candidate?.alive && candidate.connected) {
      found = true;
      break;
    }
    nextIndex = (nextIndex + 1) % match.turnOrder.length;
  }

  if (!found) return;

  match.activeTurnIndex = nextIndex;
  match.turnNumber++;

  const activePlayerId = match.turnOrder[match.activeTurnIndex];
  const turnEndsAt = Date.now() + match.settings.turnTimeLimit * 1000;

  io.to(matchId).emit('turn_change', {
    activePlayerId,
    turnNumber: match.turnNumber,
    turnEndsAt,
  });

  startTurnTimer(io, matchId);
}

function startTurnTimer(io: Server, matchId: string): void {
  clearTurnTimer(matchId);

  const match = getMatch(matchId);
  if (!match || match.phase !== 'combat') return;

  const ms = match.settings.turnTimeLimit * 1000;
  const activePlayerId = match.turnOrder[match.activeTurnIndex];

  const timer = setTimeout(() => {
    const current = getMatch(matchId);
    if (!current || current.phase !== 'combat') return;
    if (current.turnOrder[current.activeTurnIndex] !== activePlayerId) return;

    const existingShots = current.shots
      .filter((s) => s.playerId === activePlayerId)
      .map((s) => ({ x: s.x, y: s.y }));

    const occupied = new Set(existingShots.map((s) => `${s.x},${s.y}`));
    let x = 0, y = 0;
    for (let attempts = 0; attempts < 200; attempts++) {
      x = Math.floor(Math.random() * current.boardSize) + 1;
      y = Math.floor(Math.random() * current.boardSize) + 1;
      if (!occupied.has(`${x},${y}`)) break;
    }

    handleShotLogic(io, matchId, activePlayerId, x, y);
  }, ms);

  turnTimers.set(matchId, timer);
}

function clearTurnTimer(matchId: string): void {
  const timer = turnTimers.get(matchId);
  if (timer) {
    clearTimeout(timer);
    turnTimers.delete(matchId);
  }
}

function startPlacementTimer(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  const ms = match.settings.placementTimeLimit * 1000;

  const timer = setTimeout(() => {
    const current = getMatch(matchId);
    if (!current || current.phase !== 'placing') return;

    for (const [playerId, player] of current.players) {
      if (!player.placementReady) {
        const existing: ShipPlacement[] = player.ships.map((ship) => ({
          type: ship.type,
          origin: ship.cells[0],
          direction: ship.cells.length > 1 && ship.cells[1].x !== ship.cells[0].x
            ? 'horizontal' as const
            : 'vertical' as const,
        }));
        const placements = autoPlaceShips(current.boardSize, existing);
        const result = validatePlacement(current.boardSize, placements);
        if (result.ok) {
          player.ships = result.data;
          player.placementReady = true;
          io.to(matchId).emit('player_ready', { playerId });
        }
      }
    }

    transitionToCombat(io, matchId);
  }, ms);

  placementTimers.set(matchId, timer);
}

function transitionToCombat(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  match.phase = 'combat';
  match.turnNumber = 1;
  match.activeTurnIndex = 0;

  const activePlayerId = match.turnOrder[match.activeTurnIndex];
  const turnEndsAt = Date.now() + match.settings.turnTimeLimit * 1000;

  io.to(matchId).emit('combat_started', {
    turnOrder: match.turnOrder,
    activePlayerId,
    turnTimeLimit: match.settings.turnTimeLimit,
    turnEndsAt,
  });

  for (const [playerId] of match.players) {
    const session = getSessionByPlayerId(playerId);
    if (session?.socketId) {
      const view = getPlayerView(matchId, playerId);
      io.to(session.socketId).emit('state_sync', view);
    }
  }

  startTurnTimer(io, matchId);
}

function handleShotLogic(
  io: Server,
  matchId: string,
  playerId: string,
  x: number,
  y: number,
  errorSocket?: Socket,
): void {
  const match = getMatch(matchId);
  if (!match) return;

  const result = processShot(match, playerId, x, y);
  if (!result.ok) {
    if (errorSocket) emitError(errorSocket, result.error.code, result.error.message);
    return;
  }

  const { results, eliminatedPlayers } = result.data;

  match.shots.push({
    x,
    y,
    playerId,
    results,
    turnNumber: match.turnNumber,
    timestamp: Date.now(),
  });

  io.to(matchId).emit('shot_result', { x, y, playerId, results });

  for (const sunkResult of results.filter((r) => r.sunk)) {
    const target = match.players.get(sunkResult.targetPlayerId);
    const sunkShip = target?.ships.find((s) => s.type === sunkResult.shipType && s.sunk);
    if (sunkShip) {
      io.to(matchId).emit('ship_sunk', {
        ownerId: sunkResult.targetPlayerId,
        ship: sunkShip,
      });
    }
  }

  for (const eliminatedId of eliminatedPlayers) {
    const eliminated = match.players.get(eliminatedId);
    if (eliminated) {
      io.to(matchId).emit('player_eliminated', {
        playerId: eliminatedId,
        ships: eliminated.ships,
      });
    }
  }

  const gameOver = checkGameOver(match);
  if (gameOver) {
    match.phase = 'finished';
    match.finishedAt = Date.now();
    clearTurnTimer(matchId);

    io.to(matchId).emit('game_over', {
      winner: gameOver.winnerId,
      rankings: gameOver.rankings,
    });
    return;
  }

  const isHit = results.length > 0;
  if (isHit) {
    const turnEndsAt = Date.now() + match.settings.turnTimeLimit * 1000;
    io.to(matchId).emit('turn_change', {
      activePlayerId: playerId,
      turnNumber: match.turnNumber,
      turnEndsAt,
    });
    startTurnTimer(io, matchId);
  } else {
    advanceTurn(io, matchId);
  }
}

function clearStaleMatch(session: Session, socket: Socket): void {
  if (!session.matchId) return;
  const match = getMatch(session.matchId);
  if (!match || match.phase === 'finished') {
    session.matchId = null;
    return;
  }
  if (match.phase === 'waiting') {
    socket.leave(match.id);
    removePlayer(match.id, session.id);
    session.matchId = null;
  }
}

export function registerHandlers(io: Server, socket: Socket): void {
  const session = socket.data.session as Session;

  socket.on('create_room', (_, callback) => {
    clearStaleMatch(session, socket);
    if (session.matchId) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are already in a match');
      return;
    }

    const match = createRoom(session.id, session.displayName);
    session.matchId = match.id;
    socket.join(match.id);

    const response = { inviteCode: match.settings.inviteCode!, matchId: match.id };
    if (typeof callback === 'function') callback(response);
    socket.emit('room_created', response);
  });

  socket.on('join_room', (data: { inviteCode: string }, callback) => {
    clearStaleMatch(session, socket);
    if (session.matchId) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are already in a match');
      return;
    }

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

    const players = [...match.players.values()].map((p) => ({
      id: p.id,
      displayName: p.displayName,
      alive: p.alive,
      hits: p.hits,
      misses: p.misses,
      shipsRemaining: p.ships.filter((s) => !s.sunk).length,
      connected: p.connected,
    }));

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
    if (!session.matchId) {
      emitError(socket, ErrorCode.NOT_IN_MATCH, 'You are not in a match');
      return;
    }

    const result = startGame(session.matchId, session.id);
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

  socket.on('place_ships', (data: { ships: ShipPlacement[] }) => {
    if (!session.matchId) {
      emitError(socket, ErrorCode.NOT_IN_MATCH, 'You are not in a match');
      return;
    }

    const match = getMatch(session.matchId);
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
      const placementTimer = placementTimers.get(match.id);
      if (placementTimer) {
        clearTimeout(placementTimer);
        placementTimers.delete(match.id);
      }
      transitionToCombat(io, match.id);
    }
  });

  socket.on('fire_shot', (data: { x: number; y: number }) => {
    if (!session.matchId) {
      emitError(socket, ErrorCode.NOT_IN_MATCH, 'You are not in a match');
      return;
    }

    const match = getMatch(session.matchId);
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

    clearTurnTimer(session.matchId);
    handleShotLogic(io, session.matchId, session.id, data.x, data.y, socket);
  });

  socket.on('rejoin_match', (data: { matchId: string }) => {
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
    socket.emit('state_sync', view);

    io.to(match.id).emit('player_reconnected', { playerId: session.id });
  });

  socket.on('leave_match', () => {
    if (!session.matchId) return;

    const matchId = session.matchId;
    socket.leave(matchId);
    removePlayer(matchId, session.id);
    session.matchId = null;
  });

  socket.on('time_sync', (data: { t: number }) => {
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
        current.phase = 'finished';
        current.finishedAt = Date.now();
        clearTurnTimer(match.id);
        io.to(match.id).emit('game_over', {
          winner: gameOverResult.winnerId,
          rankings: gameOverResult.rankings,
        });
      } else if (
        current.phase === 'combat' &&
        current.turnOrder[current.activeTurnIndex] === session.id
      ) {
        advanceTurn(io, match.id);
      }
    }, reconnectMs);
  });
}
