import { describe, it, expect } from 'vitest';
import { createRateLimiter } from '../rate-limit.js';

// Time is injected throughout — these assertions are about arithmetic, not
// about whether a timer fired on schedule.
const t0 = 1_000_000;

describe('rate limiter', () => {
  it('allows a full burst, then denies', () => {
    const limiter = createRateLimiter({ capacity: 5, refillPerSecond: 1 });

    for (let i = 0; i < 5; i++) {
      expect(limiter.tryConsume(t0)).toBe(true);
    }
    expect(limiter.tryConsume(t0)).toBe(false);
  });

  it('refills at the configured rate', () => {
    const limiter = createRateLimiter({ capacity: 10, refillPerSecond: 10 });
    for (let i = 0; i < 10; i++) limiter.tryConsume(t0);
    expect(limiter.tryConsume(t0)).toBe(false);

    // Half a second at 10/sec is 5 tokens.
    expect(limiter.available(t0 + 500)).toBeCloseTo(5, 5);
    for (let i = 0; i < 5; i++) {
      expect(limiter.tryConsume(t0 + 500)).toBe(true);
    }
    expect(limiter.tryConsume(t0 + 500)).toBe(false);
  });

  it('accumulates fractional refill', () => {
    // The reason refill isn't floored: at 15/sec a 100ms gap is worth 1.5
    // tokens. Rounding to zero would limit in one-second steps and stall a
    // client well inside its budget.
    const limiter = createRateLimiter({ capacity: 30, refillPerSecond: 15 });
    for (let i = 0; i < 30; i++) limiter.tryConsume(t0);

    expect(limiter.available(t0 + 100)).toBeCloseTo(1.5, 5);
    expect(limiter.tryConsume(t0 + 100)).toBe(true);
    expect(limiter.tryConsume(t0 + 100)).toBe(false);
  });

  it('never banks more than capacity while idle', () => {
    const limiter = createRateLimiter({ capacity: 30, refillPerSecond: 15 });
    limiter.tryConsume(t0);

    expect(limiter.available(t0 + 60 * 60 * 1000)).toBe(30);

    const hourLater = t0 + 60 * 60 * 1000;
    for (let i = 0; i < 30; i++) {
      expect(limiter.tryConsume(hourLater)).toBe(true);
    }
    expect(limiter.tryConsume(hourLater)).toBe(false);
  });

  it('does not go negative on repeated denials', () => {
    const limiter = createRateLimiter({ capacity: 2, refillPerSecond: 1 });
    limiter.tryConsume(t0);
    limiter.tryConsume(t0);

    for (let i = 0; i < 100; i++) limiter.tryConsume(t0);

    // A flood must not dig a hole that delays recovery once it stops.
    expect(limiter.available(t0)).toBeGreaterThanOrEqual(0);
    expect(limiter.available(t0 + 1000)).toBeCloseTo(1, 5);
    expect(limiter.tryConsume(t0 + 1000)).toBe(true);
  });

  it('ignores clocks that run backwards', () => {
    const limiter = createRateLimiter({ capacity: 5, refillPerSecond: 10 });
    for (let i = 0; i < 5; i++) limiter.tryConsume(t0);

    expect(limiter.available(t0 - 5000)).toBe(0);
    expect(limiter.tryConsume(t0 - 5000)).toBe(false);
  });

  it('sustains roughly the configured rate under a steady stream', () => {
    // 100 events at 10ms intervals against a 15/sec bucket: the 30-token burst
    // goes first, then admission tracks the refill rate.
    const limiter = createRateLimiter({ capacity: 30, refillPerSecond: 15 });
    let allowed = 0;
    for (let i = 0; i < 100; i++) {
      if (limiter.tryConsume(t0 + i * 10)) allowed++;
    }

    // 30 burst + ~1 second of refill.
    expect(allowed).toBeGreaterThanOrEqual(30);
    expect(allowed).toBeLessThanOrEqual(45);
  });
});
