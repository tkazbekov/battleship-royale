import { ErrorCode } from '@battleship/shared';
import type { Session, TypedServer, TypedSocket } from '../connection.js';
import { getMatch, getPlayerView, mutatePlayer } from '../state-manager.js';
import { checkGameOver } from '../engine/game-engine.js';
import { emitError } from '../validation.js';
import { finishMatch, advanceTurn } from '../turn-orchestrator.js';

export function registerConnectionHandlers(io: TypedServer, socket: TypedSocket, session: Session): void {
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

    mutatePlayer(match.id, session.id, (p) => {
      p.connected = true;
      p.disconnectedAt = undefined;
    });
    session.matchId = match.id;
    socket.join(match.id);

    const view = getPlayerView(match.id, session.id);
    if (view) socket.emit('state_sync', view);

    io.to(match.id).emit('player_reconnected', { playerId: session.id });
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

    mutatePlayer(session.matchId!, session.id, (p) => {
      p.connected = false;
      p.disconnectedAt = Date.now();
    });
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

      mutatePlayer(match.id, session.id, (pl) => {
        pl.alive = false;
      });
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
