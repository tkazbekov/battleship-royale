import type { ShipPlacement, GameOverResult } from '@battleship/shared';
import type { TypedServer, TypedSocket } from './connection.js';
import { getSessionByPlayerId } from './connection.js';
import { getMatch, getPlayerView, mutateMatch, mutatePlayer } from './state-manager.js';
import {
  validatePlacement,
  processShot,
  checkGameOver,
  autoPlaceShips,
} from './engine/game-engine.js';
import {
  setTurnTimer,
  clearTurnTimer,
  setPlacementTimer,
  clearMatchTimers,
} from './timers.js';
import { emitError } from './validation.js';

export function finishMatch(io: TypedServer, matchId: string, result: GameOverResult): void {
  const match = mutateMatch(matchId, (m) => {
    m.phase = 'finished';
    m.finishedAt = Date.now();
  });
  if (!match) return;
  clearMatchTimers(matchId);
  io.to(matchId).emit('game_over', {
    winner: result.winnerId,
    rankings: result.rankings,
  });
}

export function advanceTurn(io: TypedServer, matchId: string): void {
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

  mutateMatch(matchId, (m) => {
    m.activeTurnIndex = nextIndex;
    m.turnNumber++;
    m.turnStartedAt = Date.now();
  });

  const activePlayerId = match.turnOrder[match.activeTurnIndex];
  const turnEndsAt = match.turnStartedAt! + match.settings.turnTimeLimit * 1000;

  io.to(matchId).emit('turn_change', {
    activePlayerId,
    turnNumber: match.turnNumber,
    turnEndsAt,
  });

  startTurnTimer(io, matchId);
}

export function startTurnTimer(io: TypedServer, matchId: string): void {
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

  setTurnTimer(matchId, timer);
}

export function startPlacementTimer(io: TypedServer, matchId: string): void {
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
          mutatePlayer(matchId, playerId, (p) => {
            p.ships = result.data;
            p.placementReady = true;
          });
          io.to(matchId).emit('player_ready', { playerId });
        }
      }
    }

    transitionToCombat(io, matchId);
  }, ms);

  setPlacementTimer(matchId, timer);
}

export function transitionToCombat(io: TypedServer, matchId: string): void {
  const match = mutateMatch(matchId, (m) => {
    m.phase = 'combat';
    m.turnNumber = 1;
    m.activeTurnIndex = 0;
    m.turnStartedAt = Date.now();
  });
  if (!match) return;

  const activePlayerId = match.turnOrder[match.activeTurnIndex];
  const turnEndsAt = match.turnStartedAt! + match.settings.turnTimeLimit * 1000;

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
      if (view) io.to(session.socketId).emit('state_sync', view);
    }
  }

  startTurnTimer(io, matchId);
}

export function handleShotLogic(
  io: TypedServer,
  matchId: string,
  playerId: string,
  x: number,
  y: number,
  errorSocket?: TypedSocket,
): void {
  const match = getMatch(matchId);
  if (!match) return;

  const result = processShot(match, playerId, x, y);
  if (!result.ok) {
    if (errorSocket) emitError(errorSocket, result.error.code, result.error.message);
    return;
  }

  const { results, eliminatedPlayers } = result.data;

  mutateMatch(matchId, (m) => {
    m.shots.push({
      x,
      y,
      playerId,
      results,
      turnNumber: m.turnNumber,
      timestamp: Date.now(),
    });
  });

  io.to(matchId).emit('shot_result', {
    x, y, playerId, results,
    turnNumber: match.turnNumber,
    timestamp: Date.now(),
  });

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
    finishMatch(io, matchId, gameOver);
    return;
  }

  const isHit = results.length > 0;
  if (isHit) {
    mutateMatch(matchId, (m) => {
      m.turnStartedAt = Date.now();
    });
    const turnEndsAt = match.turnStartedAt! + match.settings.turnTimeLimit * 1000;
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
