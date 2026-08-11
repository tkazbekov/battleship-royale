import { describe, it, expect, beforeEach } from 'vitest';
import type { MatchMode } from '@battleship/shared';
import {
  enqueue,
  dequeue,
  isQueued,
  queueDepth,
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

  it('clamps the requested party size to the supported range', () => {
    expect(normalizeTarget(1)).toBe(2);
    expect(normalizeTarget(99)).toBe(6);
    expect(normalizeTarget(4)).toBe(4);
    expect(normalizeTarget(3.7)).toBe(3);
    expect(normalizeTarget(undefined)).toBe(2);
    expect(normalizeTarget('four')).toBe(2);
    expect(normalizeTarget(NaN)).toBe(2);
  });
});
