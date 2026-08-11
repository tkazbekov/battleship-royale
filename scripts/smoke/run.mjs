import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Runs the smoke suites against a server this script owns start to finish, so
 * CI can exercise the protocol without anyone having to start one by hand.
 *
 * The server is always torn down, including when a suite fails or this process
 * is interrupted — a stray server holding the port would break every
 * subsequent run on the same machine.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');

const PORT = Number(process.env.PORT ?? 3101);
const URL = `http://localhost:${PORT}`;
const SUITES = ['ffa.mjs', 'teams.mjs', 'flows.mjs', 'bots.mjs', 'tournament.mjs'];

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
  });
}

async function waitForHealth(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${URL}/health`);
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(250);
  }
  throw new Error(`server did not become healthy at ${URL} within ${timeoutMs}ms`);
}

const server = spawn('node', [join(repoRoot, 'packages/server/dist/index.js')], {
  cwd: repoRoot,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    PORT: String(PORT),
    // Keep CI output readable; the suites assert on behaviour, not on logs.
    LOG_LEVEL: process.env.SMOKE_LOG_LEVEL ?? 'warn',
    LOG_DIR: join(repoRoot, 'logs'),
    // These suites play whole matches as fast as localhost allows — hundreds
    // of events per second, which no human produces. Raise the ceiling for the
    // harness rather than loosening a default that's correctly sized for
    // people. The flood assertion still trips it: 500 synchronous emits blow
    // through any burst allowance.
    RATE_LIMIT_CAPACITY: process.env.RATE_LIMIT_CAPACITY ?? '200',
    RATE_LIMIT_REFILL_PER_SEC: process.env.RATE_LIMIT_REFILL_PER_SEC ?? '2000',
    // Bots pause ~1s before firing so a human can follow the volley. A full
    // match is hundreds of bot shots, so that pacing alone would dominate the
    // run — the suites assert on behaviour, not on deliberation.
    BOT_TURN_DELAY_MS: process.env.BOT_TURN_DELAY_MS ?? '5',
    BOT_TURN_JITTER_MS: process.env.BOT_TURN_JITTER_MS ?? '5',
    // A dropped player gets 30s to come back, which is right for someone
    // fumbling with wifi and pure dead time for a suite asserting on what
    // happens once it runs out.
    RECONNECT_TIMEOUT_SEC: process.env.RECONNECT_TIMEOUT_SEC ?? '1',
  },
});

let serverExited = false;
server.on('exit', (code) => {
  serverExited = true;
  if (code !== 0 && code !== null) {
    console.error(`server exited early with code ${code}`);
  }
});

function stopServer() {
  if (!serverExited) server.kill('SIGTERM');
}
process.on('SIGINT', () => { stopServer(); process.exit(130); });
process.on('SIGTERM', () => { stopServer(); process.exit(143); });

let failed = false;
try {
  await waitForHealth();
  console.log(`server healthy on ${URL}\n`);

  for (const suite of SUITES) {
    console.log(`--- ${suite} ---`);
    await run('node', [join(here, suite)], {
      cwd: repoRoot,
      env: { ...process.env, SMOKE_URL: URL },
    });
    console.log('');
  }
} catch (err) {
  failed = true;
  console.error(`\nsmoke failed: ${err.message}`);
} finally {
  stopServer();
  // Give SIGTERM a moment to land before the process group goes away.
  await sleep(500);
}

process.exit(failed ? 1 : 0);
