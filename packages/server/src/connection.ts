import { type Server, type Socket } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { log } from './logger.js';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface Session {
  id: string;
  displayName: string;
  socketId: string | null;
  matchId: string | null;
  /** Between rounds a player is in a tournament but not a match. */
  tournamentId: string | null;
  lastActiveAt: number;
}

const sessions = new Map<string, Session>();
const sessionsByPlayerId = new Map<string, { token: string; session: Session }>();

export function getSession(token: string): Session | undefined {
  return sessions.get(token);
}

export function getSessionByPlayerId(playerId: string): Session | undefined {
  return sessionsByPlayerId.get(playerId)?.session;
}

export function registerSessionMiddleware(io: Server): void {
  io.use((socket, next) => {
    const token = socket.handshake.auth.token as string | undefined;
    const displayName = (socket.handshake.auth.displayName as string) || 'Anonymous';

    if (token && sessions.has(token)) {
      const session = sessions.get(token)!;
      session.socketId = socket.id;
      session.displayName = displayName;
      session.lastActiveAt = Date.now();
      socket.data.session = session;
      socket.data.token = token;
      log().debug({ event: 'session_resumed', playerId: session.id });
    } else {
      const newToken = uuidv4();
      const session: Session = {
        id: uuidv4(),
        displayName,
        socketId: socket.id,
        matchId: null,
        tournamentId: null,
        lastActiveAt: Date.now(),
      };
      sessions.set(newToken, session);
      sessionsByPlayerId.set(session.id, { token: newToken, session });
      socket.data.session = session;
      socket.data.token = newToken;
      log().info({ event: 'session_created', playerId: session.id });
    }

    next();
  });
}

export function handleConnection(socket: Socket): void {
  const session = socket.data.session as Session;
  const token = socket.data.token as string;

  socket.emit('session', {
    token,
    playerId: session.id,
    displayName: session.displayName,
  });
}

export function clearSession(token: string): void {
  const session = sessions.get(token);
  if (session) {
    sessionsByPlayerId.delete(session.id);
  }
  sessions.delete(token);
}

export function cleanupStaleSessions(): void {
  const now = Date.now();
  let removed = 0;
  for (const [token, session] of sessions) {
    if (session.socketId || session.matchId) continue;
    if (now - session.lastActiveAt > SESSION_TTL_MS) {
      clearSession(token);
      removed++;
    }
  }
  if (removed > 0) {
    log().debug({ event: 'sessions_swept', removed, remaining: sessions.size });
  }
}
