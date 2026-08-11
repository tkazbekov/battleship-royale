import { describe, it, expect, beforeEach } from 'vitest';
import type { MatchMode } from '@battleship/shared';
import { MIN_PLAYERS, MAX_PLAYERS } from '@battleship/shared';
import {
  enqueue,
  dequeue,
  isQueued,
  queueDepth,
  bucketPeers,
  expireStaleEntries,
  normalizeTarget,
  clearQueue,
  type QueueEntry,
} from '../matchmaking.js';

function entry(playerId: string, mode: MatchMode = 'ffa', target = 2): QueueEntry {
  return { playerId, displayName: playerId, mode, target, queuedAt: Date.now() };
}

describe('matchmaking queue', () => {
  beforeEach(clearQueue);

  it('holds a player until the party is full', () => {
    expect(enqueue(entry('p1'))).toBeNull();
    expect(isQueued('p1')).toBe(true);
    expect(queueDepth('ffa', 2)).toBe(1);

    const party = enqueue(entry('p2'));
    expect(party?.map((e) => e.playerId)).toEqual(['p1', 'p2']);
  });

  it('empties the bucket when a party pops', () => {
    enqueue(entry('p1'));
    enqueue(entry('p2'));

    expect(queueDepth('ffa', 2)).toBe(0);
    expect(isQueued('p1')).toBe(false);
    expect(isQueued('p2')).toBe(false);
  });

  it('seats players in the order they queued', () => {
    enqueue(entry('first', 'ffa', 3));
    enqueue(entry('second', 'ffa', 3));
    const party = enqueue(entry('third', 'ffa', 3));

    expect(party?.map((e) => e.playerId)).toEqual(['first', 'second', 'third']);
  });

  it('leaves the overflow waiting for the next party', () => {
    enqueue(entry('p1', 'ffa', 2));
    enqueue(entry('p2', 'ffa', 2));
    enqueue(entry('p3', 'ffa', 2));

    expect(queueDepth('ffa', 2)).toBe(1);
    expect(isQueued('p3')).toBe(true);
  });

  it('keeps modes and party sizes in separate buckets', () => {
    expect(enqueue(entry('solo', 'ffa', 2))).toBeNull();
    expect(enqueue(entry('teamer', 'teams', 2))).toBeNull();
    expect(enqueue(entry('big', 'ffa', 4))).toBeNull();

    // None of the three can complete each other's party.
    expect(queueDepth('ffa', 2)).toBe(1);
    expect(queueDepth('teams', 2)).toBe(1);
    expect(queueDepth('ffa', 4)).toBe(1);
  });

  it('removes a player who cancels or drops', () => {
    enqueue(entry('p1'));
    expect(dequeue('p1')).toBe(true);
    expect(isQueued('p1')).toBe(false);
    expect(queueDepth('ffa', 2)).toBe(0);

    // Dequeuing an unknown player is a safe no-op.
    expect(dequeue('ghost')).toBe(false);
  });

  it('does not seat a player who left the queue', () => {
    enqueue(entry('p1'));
    dequeue('p1');
    expect(enqueue(entry('p2'))).toBeNull();
  });

  it('expires players who have waited past the timeout', () => {
    const now = Date.now();
    // target 4 so two entries don't complete a party and pop the bucket.
    enqueue({ ...entry('stale', 'ffa', 4), queuedAt: now - 90_000 });
    enqueue({ ...entry('fresh', 'ffa', 4), queuedAt: now - 5_000 });

    const expired = expireStaleEntries(60_000, now);

    expect(expired.map((e) => e.playerId)).toEqual(['stale']);
    expect(isQueued('stale')).toBe(false);
    expect(isQueued('fresh')).toBe(true);
    expect(queueDepth('ffa', 4)).toBe(1);
  });

  it('drops a bucket once its last entry expires', () => {
    const now = Date.now();
    enqueue({ ...entry('lonely'), queuedAt: now - 90_000 });

    expect(expireStaleEntries(60_000, now)).toHaveLength(1);
    expect(queueDepth('ffa', 2)).toBe(0);
    // The next arrival starts a clean bucket rather than joining a ghost.
    expect(enqueue(entry('newcomer'))).toBeNull();
    expect(queueDepth('ffa', 2)).toBe(1);
  });

  it('expires across every bucket, not just the first', () => {
    const now = Date.now();
    enqueue({ ...entry('a', 'ffa', 2), queuedAt: now - 90_000 });
    enqueue({ ...entry('b', 'teams', 4), queuedAt: now - 90_000 });
    enqueue({ ...entry('c', 'ffa', 6), queuedAt: now - 90_000 });

    expect(expireStaleEntries(60_000, now).map((e) => e.playerId).sort()).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('expires nobody when everyone is inside the window', () => {
    enqueue(entry('p1'));
    expect(expireStaleEntries(60_000)).toEqual([]);
    expect(isQueued('p1')).toBe(true);
  });

  it('reports the peers waiting in a bucket', () => {
    enqueue(entry('p1', 'ffa', 4));
    enqueue(entry('p2', 'ffa', 4));
    enqueue(entry('other', 'teams', 4));

    expect(bucketPeers('ffa', 4).map((e) => e.playerId)).toEqual(['p1', 'p2']);
    expect(bucketPeers('ffa', 2)).toEqual([]);
  });

  it('clamps the requested party size to the supported range', () => {
    // Bounds come from the shared constants so raising the cap doesn't
    // silently leave this asserting the old one.
    expect(normalizeTarget(1)).toBe(MIN_PLAYERS);
    expect(normalizeTarget(99)).toBe(MAX_PLAYERS);
    expect(normalizeTarget(4)).toBe(4);
    expect(normalizeTarget(3.7)).toBe(3);
    expect(normalizeTarget(undefined)).toBe(2);
    expect(normalizeTarget('four')).toBe(2);
    expect(normalizeTarget(NaN)).toBe(2);
  });
});
