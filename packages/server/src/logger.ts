import { resolve } from 'node:path';
import { pino, multistream, type Logger } from 'pino';
import roll from 'pino-roll';

/**
 * Structured JSON logging.
 *
 * Two destinations: stdout, so `docker logs` and CI still see everything, and
 * a rotating file so there is something to read after the process dies.
 *
 * Both are **in-process** streams rather than pino worker transports. A worker
 * transport can lose whatever is still buffered when the process exits, which
 * defeats the entire point of writing a file for crash forensics. In-process
 * SonicBoom streams expose flushSync(), so the fatal handler in index.ts can
 * actually get the last lines onto disk before exiting.
 */

const LOG_DIR = process.env.LOG_DIR ?? './logs';
const LOG_LEVEL =
  process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'production' ? 'info' : 'debug');
const ROTATION_SIZE = process.env.LOG_ROTATION_SIZE ?? '20m';
const RETENTION_COUNT = Number(process.env.LOG_RETENTION_FILES ?? 14);

const flushables: { flushSync: () => void }[] = [];

/**
 * Emit the ISO timestamp under `timestamp` rather than pino's default epoch
 * `time`, matching the log shape documented in ARCHITECTURE.md.
 */
function isoTimestamp(): string {
  return `,"timestamp":"${new Date().toISOString()}"`;
}

const baseOptions = {
  level: LOG_LEVEL,
  timestamp: isoTimestamp,
  // Log the level as "info", not 30 — these get grepped by hand.
  formatters: { level: (label: string) => ({ level: label }) },
  base: undefined as undefined,
};

let logger: Logger = pino(baseOptions, multistream([{ stream: process.stdout }]));

/**
 * Attaches the rotating file stream. Async because the file has to be open
 * before anything can be flushed to it, so index.ts awaits this during startup
 * — otherwise a crash in the first few milliseconds would have nowhere to go.
 *
 * A failure here is non-fatal: we warn and carry on with stdout only. Losing
 * the log file should never take the game server down with it.
 */
export async function initFileLogging(): Promise<void> {
  try {
    const fileStream = await roll({
      file: `${LOG_DIR}/battleship`,
      extension: '.log',
      frequency: 'daily',
      size: ROTATION_SIZE,
      mkdir: true,
      limit: { count: RETENTION_COUNT },
    });
    await new Promise<void>((resolve, reject) => {
      fileStream.once('ready', resolve);
      fileStream.once('error', reject);
    });

    flushables.push(fileStream as unknown as { flushSync: () => void });

    logger = pino(
      baseOptions,
      multistream([{ stream: process.stdout }, { stream: fileStream }]),
    );

    // `configuredLevel`, not `level` — pino already owns that key, and a
    // duplicate would silently shadow it for anything parsing the line.
    logger.info({
      event: 'logging_started',
      dir: resolve(LOG_DIR),
      configuredLevel: LOG_LEVEL,
      rotationSize: ROTATION_SIZE,
      retainFiles: RETENTION_COUNT,
    });
  } catch (err) {
    logger.warn(
      { event: 'log_file_unavailable', dir: resolve(LOG_DIR), err },
      'file logging disabled, continuing on stdout',
    );
  }
}

/** Forces buffered lines to disk. Safe to call from a crash handler. */
export function flushSync(): void {
  for (const stream of flushables) {
    try {
      stream.flushSync();
    } catch {
      // Nothing useful to do while the process is on its way out.
    }
  }
}

export function log(): Logger {
  return logger;
}

/** A child logger with the match id bound, so match lines are greppable. */
export function matchLog(matchId: string): Logger {
  return logger.child({ matchId });
}
