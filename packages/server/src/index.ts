import { createServer } from 'node:http';
import { Server } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData,
} from '@battleship/shared';
import { registerSessionMiddleware, handleConnection, cleanupStaleSessions } from './connection.js';
import { registerHandlers } from './handlers/index.js';
import { cleanupAbandonedMatches } from './match-manager.js';

const PORT = Number(process.env.PORT) || 3001;

const httpServer = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  res.writeHead(404);
  res.end();
});
const io = new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>(httpServer, {
  cors: {
    origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
    methods: ['GET', 'POST'],
  },
});

registerSessionMiddleware(io);

io.on('connection', (socket) => {
  handleConnection(socket);
  registerHandlers(io, socket);
});

setInterval(cleanupAbandonedMatches, 60_000);
setInterval(cleanupStaleSessions, 60_000);

httpServer.listen(PORT, () => {
  console.log(`Game server listening on port ${PORT}`);
});
