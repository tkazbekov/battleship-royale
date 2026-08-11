import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { registerSessionMiddleware, handleConnection, cleanupStaleSessions } from './connection.js';
import { registerHandlers, sweepMatchQueue } from './handlers.js';
import { cleanupAbandonedMatches } from './match-manager.js';
import { cleanupStaleTournaments } from './tournament.js';
import { getSessionByPlayerId } from './connection.js';
import { initFileLogging, flushSync, log } from './logger.js';

const PORT = Number(process.env.PORT) || 3001;

// Open the log file before anything else can fail, so a crash during startup
// still leaves a trace on disk.
await initFileLogging();

const httpServer = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  res.writeHead(404);
  res.end();
});
const io = new Server(httpServer, {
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

const intervals = [
  setInterval(cleanupAbandonedMatches, 60_000),
  setInterval(cleanupStaleSessions, 60_000),
  setInterval(() => sweepMatchQueue(io), 5_000),
  setInterval(() => {
    // Tournaments outlive their matches by design, so nothing else collects
    // them — the leak bots created for matches, one level up.
    const removed = cleanupStaleTournaments(
      (playerId) => Boolean(getSessionByPlayerId(playerId)?.socketId),
    );
    if (removed.length > 0) {
      log().info({ event: 'tournaments_swept', count: removed.length });
    }
  }, 60_000),
];

httpServer.listen(PORT, () => {
  log().info({ event: 'server_started', port: PORT }, `listening on port ${PORT}`);
});

// --- Crash and shutdown ---------------------------------------------------
//
// Match state is in memory, so a crash loses every live match either way. What
// must not be lost is the record of why — hence flushSync() on every exit path.

function fatal(event: string, err: unknown): never {
  try {
    log().fatal({ event, err }, 'server crashed');
  } catch {
    console.error(event, err);
  }
  flushSync();
  process.exit(1);
}

process.on('uncaughtException', (err) => fatal('uncaught_exception', err));
process.on('unhandledRejection', (reason) => fatal('unhandled_rejection', reason));

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;

  log().info({ event: 'server_stopping', signal });
  for (const interval of intervals) clearInterval(interval);

  // Give in-flight sockets a moment to close cleanly, but never hang a deploy
  // on a client that won't let go.
  const forceExit = setTimeout(() => {
    log().warn({ event: 'server_stop_forced', signal });
    flushSync();
    process.exit(0);
  }, 5_000);
  forceExit.unref();

  io.close(() => {
    httpServer.close(() => {
      log().info({ event: 'server_stopped', signal });
      flushSync();
      process.exit(0);
    });
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
