import { RATE_LIMIT_CAPACITY, RATE_LIMIT_REFILL_PER_SEC } from '@battleship/shared';

/**
 * Token bucket.
 *
 * Deliberately knows nothing about sockets or events — it takes a clock and
 * hands back a yes/no, which makes it testable with injected time instead of
 * real delays.
 */

export interface RateLimiterOptions {
  /** Burst allowance: how many events can arrive back to back. */
  capacity: number;
  /** Sustained ceiling, in events per second. */
  refillPerSecond: number;
}

export interface RateLimiter {
  /** Spends a token if one is available. */
  tryConsume(now?: number): boolean;
  /** Current balance, for tests and diagnostics. */
  available(now?: number): number;
}

/**
 * Per-socket limits, tunable without a rebuild.
 *
 * The defaults are sized for humans — a player fires a shot every few seconds,
 * nowhere near the ceiling. Automated clients are the exception: the smoke
 * suites play a whole match as fast as localhost allows, which is legitimate
 * traffic no human will ever produce, so they raise these rather than the
 * product loosening its defaults.
 */
export function rateLimitFromEnv(): RateLimiterOptions {
  const num = (value: string | undefined, fallback: number): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  return {
    capacity: num(process.env.RATE_LIMIT_CAPACITY, RATE_LIMIT_CAPACITY),
    refillPerSecond: num(process.env.RATE_LIMIT_REFILL_PER_SEC, RATE_LIMIT_REFILL_PER_SEC),
  };
}

export function createRateLimiter(opts: RateLimiterOptions): RateLimiter {
  const { capacity, refillPerSecond } = opts;

  let tokens = capacity;
  // Set on first observation rather than from Date.now(), so the caller's
  // clock is the only clock. Seeding it here would break any caller passing a
  // different time base — which is exactly what the tests do.
  let lastRefill: number | null = null;

  // Fractional accumulation matters: at 15/sec a 100ms gap is worth 1.5
  // tokens. Rounding that down to zero would limit in one-second steps and
  // stall a client that is well inside its budget.
  function refill(now: number): void {
    if (lastRefill === null) {
      lastRefill = now;
      return;
    }
    // A clock that jumps backwards grants nothing rather than draining.
    if (now <= lastRefill) return;

    const elapsedSec = (now - lastRefill) / 1000;
    tokens = Math.min(capacity, tokens + elapsedSec * refillPerSecond);
    lastRefill = now;
  }

  return {
    tryConsume(now = Date.now()): boolean {
      refill(now);
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },

    available(now = Date.now()): number {
      refill(now);
      return tokens;
    },
  };
}
