import { type Server, type Socket } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';

export interface Session {
  id: string;
  displayName: string;
  socketId: string | null;
  matchId: string | null;
}

const sessions = new Map<string, Session>();

export function getSession(token: string): Session | undefined {
  return sessions.get(token);
}

export function getSessionByPlayerId(playerId: string): Session | undefined {
  for (const s of sessions.values()) {
    if (s.id === playerId) return s;
  }
  return undefined;
}

export function registerAuthMiddleware(io: Server): void {
  io.use((socket, next) => {
    const token = socket.handshake.auth.token as string | undefined;
    const displayName = (socket.handshake.auth.displayName as string) || 'Anonymous';

    if (token && sessions.has(token)) {
      const session = sessions.get(token)!;
      session.socketId = socket.id;
      session.displayName = displayName;
      socket.data.session = session;
      socket.data.token = token;
    } else {
      const newToken = uuidv4();
      const session: Session = {
        id: uuidv4(),
        displayName,
        socketId: socket.id,
        matchId: null,
      };
      sessions.set(newToken, session);
      socket.data.session = session;
      socket.data.token = newToken;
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
  sessions.delete(token);
}
