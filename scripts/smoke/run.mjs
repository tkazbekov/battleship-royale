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
const SUITES = ['ffa.mjs', 'teams.mjs', 'flows.mjs'];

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
