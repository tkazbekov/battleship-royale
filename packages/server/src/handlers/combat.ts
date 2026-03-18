import { ErrorCode } from '@battleship/shared';
import type { Session, TypedServer, TypedSocket } from '../connection.js';
import { clearTurnTimer } from '../timers.js';
import { emitError, requireMatch } from '../validation.js';
import { handleShotLogic } from '../turn-orchestrator.js';

export function registerCombatHandlers(io: TypedServer, socket: TypedSocket, session: Session): void {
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
}
