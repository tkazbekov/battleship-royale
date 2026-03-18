import type { MatchState } from '@battleship/shared';
import { ErrorCode } from '@battleship/shared';
import type { Session, TypedSocket } from './connection.js';
import { getMatch } from './state-manager.js';
import { removePlayer } from './match-manager.js';

export function emitError(socket: TypedSocket, code: ErrorCode, message: string): void {
  socket.emit('error', { code, message });
}

export function requireMatch(session: Session, socket: TypedSocket): MatchState | null {
  if (!session.matchId) {
    emitError(socket, ErrorCode.NOT_IN_MATCH, 'You are not in a match');
    return null;
  }
  return getMatch(session.matchId) ?? null;
}

export function requireNoMatch(session: Session, socket: TypedSocket): boolean {
  if (session.matchId) {
    emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are already in a match');
    return false;
  }
  return true;
}

export function clearStaleMatch(session: Session, socket: TypedSocket): void {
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
