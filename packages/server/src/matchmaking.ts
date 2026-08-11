import type { MatchMode } from '@battleship/shared';
import { MIN_PLAYERS, MAX_PLAYERS } from '@battleship/shared';

/**
 * In-memory quick match queue.
 *
 * Players waiting for the same mode and party size share a bucket, and a
 * bucket pops as soon as it is full. Keeping this a plain module of pure-ish
 * queue operations means the scaling path in the architecture doc — moving
 * the queue into a Redis list so any node can push to it — is a swap of this
 * file, not a change to the handlers that call it.
 */

export interface QueueEntry {
  playerId: string;
  displayName: string;
  mode: MatchMode;
  target: number;
  queuedAt: number;
}

/** `mode:target` -> players waiting, oldest first. */
const buckets = new Map<string, QueueEntry[]>();

function bucketKey(mode: MatchMode, target: number): string {
  return `${mode}:${target}`;
}

export function normalizeTarget(requested: unknown): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) return MIN_PLAYERS;
  const floored = Math.floor(requested);
  const clamped = Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, floored));
  // Teams need an even split to be fair; callers pass the mode separately and
  // round up there if they care. Here we only enforce the hard bounds.
  return clamped;
}

export function isQueued(playerId: string): boolean {
  for (const entries of buckets.values()) {
    if (entries.some((e) => e.playerId === playerId)) return true;
  }
  return false;
}

/**
 * Adds a player to the queue. Returns the full party when this player
 * completes one — those entries are removed from the queue — or null if they
 * are still waiting.
 */
export function enqueue(entry: QueueEntry): QueueEntry[] | null {
  const key = bucketKey(entry.mode, entry.target);
  const bucket = buckets.get(key) ?? [];
  bucket.push(entry);

  if (bucket.length >= entry.target) {
    const party = bucket.splice(0, entry.target);
    if (bucket.length === 0) buckets.delete(key);
    else buckets.set(key, bucket);
    return party;
  }

  buckets.set(key, bucket);
  return null;
}

/** Removes a player from whichever bucket holds them. Safe to call blindly. */
export function dequeue(playerId: string): boolean {
  for (const [key, entries] of buckets) {
    const index = entries.findIndex((e) => e.playerId === playerId);
    if (index === -1) continue;

    entries.splice(index, 1);
    if (entries.length === 0) buckets.delete(key);
    return true;
  }
  return false;
}

/** How many players are waiting ahead of a full party in this bucket. */
export function queueDepth(mode: MatchMode, target: number): number {
  return buckets.get(bucketKey(mode, target))?.length ?? 0;
}

/** Everyone currently waiting in the same bucket as this entry. */
export function bucketPeers(mode: MatchMode, target: number): QueueEntry[] {
  return [...(buckets.get(bucketKey(mode, target)) ?? [])];
}

/**
 * Removes and returns everyone who has waited longer than `timeoutMs`.
 * Without this a lone player sits on "1/2" forever, since nothing else ever
 * clears a bucket that never fills.
 */
export function expireStaleEntries(timeoutMs: number, now = Date.now()): QueueEntry[] {
  const expired: QueueEntry[] = [];

  for (const [key, entries] of [...buckets]) {
    const kept = entries.filter((entry) => {
      if (now - entry.queuedAt < timeoutMs) return true;
      expired.push(entry);
      return false;
    });

    if (kept.length === 0) buckets.delete(key);
    else buckets.set(key, kept);
  }

  return expired;
}

export function clearQueue(): void {
  buckets.clear();
}
