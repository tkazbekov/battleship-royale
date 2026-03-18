import { ErrorCode } from '@battleship/shared';
import type { Session, TypedServer, TypedSocket } from '../connection.js';
import { validatePlacement } from '../engine/game-engine.js';
import { clearPlacementTimer } from '../timers.js';
import { emitError, requireMatch } from '../validation.js';
import { mutatePlayer } from '../state-manager.js';
import { transitionToCombat } from '../turn-orchestrator.js';

export function registerPlacementHandlers(io: TypedServer, socket: TypedSocket, session: Session): void {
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

    mutatePlayer(match.id, session.id, (p) => {
      p.ships = result.data;
      p.placementReady = true;
    });

    io.to(match.id).emit('player_ready', { playerId: session.id });

    const allReady = [...match.players.values()].every((p) => p.placementReady);
    if (allReady) {
      clearPlacementTimer(match.id);
      transitionToCombat(io, match.id);
    }
  });
}
