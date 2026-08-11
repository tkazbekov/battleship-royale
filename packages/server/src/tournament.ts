import { v4 as uuidv4 } from 'uuid';
import type {
  Entrant,
  TournamentFormat,
  TournamentPhase,
  TournamentRound,
  TournamentSettings,
  TournamentStanding,
  TournamentView,
} from '@battleship/shared';
import { pointsForPlace } from '@battleship/shared';
import { shuffle } from './engine/game-engine.js';

/**
 * Group-knockout brackets.
 *
 * Everything here handles **entrant ids** and never looks inside an entrant.
 * Under the FFA format an entrant is one player; under a team format it would
 * be a roster, and none of the bracket, standings or points code would change
 * — only the round setup that turns a group into a match.
 */

export interface Tournament {
  id: string;
  code: string;
  hostId: string;
  format: TournamentFormat;
  phase: TournamentPhase;
  settings: TournamentSettings;
  entrants: Map<string, Entrant>;
  rounds: TournamentRound[];
  championId?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

const tournaments = new Map<string, Tournament>();
const codes = new Map<string, string>();

export function getTournament(id: string): Tournament | undefined {
  return tournaments.get(id);
}

export function findTournamentByCode(code: string): Tournament | undefined {
  const id = codes.get(code.toUpperCase());
  return id ? tournaments.get(id) : undefined;
}

export function getTournamentIds(): string[] {
  return [...tournaments.keys()];
}

export function storeTournament(t: Tournament): void {
  tournaments.set(t.id, t);
  codes.set(t.code, t.id);
}

export function deleteTournament(id: string): void {
  const t = tournaments.get(id);
  if (t) codes.delete(t.code);
  tournaments.delete(id);
}

export function makeEntrant(
  displayName: string,
  playerIds: string[],
  isBot = false,
): Entrant {
  return {
    id: uuidv4(),
    displayName,
    playerIds,
    isBot,
    hits: 0,
    misses: 0,
    roundsPlayed: 0,
  };
}

/** Entrants still in the bracket, in insertion order. */
export function activeEntrants(t: Tournament): Entrant[] {
  return [...t.entrants.values()].filter((e) => e.eliminatedInRound === undefined);
}

/** The entrant a given player belongs to, if any. */
export function entrantForPlayer(t: Tournament, playerId: string): Entrant | undefined {
  return [...t.entrants.values()].find((e) => e.playerIds.includes(playerId));
}

/**
 * Splits a field into groups for one round.
 *
 * Round-robin dealing rather than slicing, so sizes differ by at most one and
 * no group is left with a lone entrant while another is full. Survivors are
 * one per group — `ceil(n / groupSize)` — which is strictly fewer than `n` for
 * any group size of 2 or more, so the bracket always terminates.
 */
export function planRound(
  entrantIds: string[],
  groupSize: number,
  shuffleFn: <T>(arr: T[]) => T[] = shuffle,
): string[][] {
  if (entrantIds.length === 0) return [];

  const size = Math.max(2, groupSize);
  const shuffled = shuffleFn(entrantIds);

  // Everyone left fits one match: this is the final.
  if (shuffled.length <= size) return [shuffled];

  const groupCount = Math.ceil(shuffled.length / size);
  const groups: string[][] = Array.from({ length: groupCount }, () => []);
  shuffled.forEach((id, i) => groups[i % groupCount].push(id));

  return groups;
}

/**
 * Opens the next round, or crowns the champion if only one entrant is left.
 * The shuffle is injectable so a bracket can be driven deterministically in
 * tests, the same way buildTurnOrder is.
 */
export function startNextRound(
  t: Tournament,
  shuffleFn: <T>(arr: T[]) => T[] = shuffle,
): TournamentRound | null {
  const remaining = activeEntrants(t);

  if (remaining.length <= 1) {
    t.phase = 'finished';
    t.finishedAt = Date.now();
    t.championId = remaining[0]?.id;
    return null;
  }

  const round: TournamentRound = {
    index: t.rounds.length,
    groups: planRound(
      remaining.map((e) => e.id),
      t.settings.groupSize,
      shuffleFn,
    ).map((entrantIds) => ({ entrantIds, complete: false })),
  };

  t.rounds.push(round);
  return round;
}

export interface GroupResult {
  winnerId: string;
  /** Per-entrant tallies from the match that just finished. */
  stats: { entrantId: string; hits: number; misses: number }[];
}

/**
 * Records a finished group. Returns true when that completes the round, which
 * is the caller's cue to start the next one.
 */
export function recordResult(
  t: Tournament,
  matchId: string,
  result: GroupResult,
): boolean {
  const round = t.rounds[t.rounds.length - 1];
  const group = round?.groups.find((g) => g.matchId === matchId);
  if (!group || group.complete) return false;

  group.winnerId = result.winnerId;
  group.complete = true;

  // Stats accumulate across rounds — a finalist's total is every match they
  // played, not just the one that knocked them out.
  for (const s of result.stats) {
    const entrant = t.entrants.get(s.entrantId);
    if (!entrant) continue;
    entrant.hits += s.hits;
    entrant.misses += s.misses;
  }

  for (const id of group.entrantIds) {
    const entrant = t.entrants.get(id);
    if (!entrant) continue;
    entrant.roundsPlayed++;
    if (id !== result.winnerId) entrant.eliminatedInRound = round.index;
  }

  return round.groups.every((g) => g.complete);
}

/** A group of one has nobody to play; it advances unplayed. */
export function resolveByes(t: Tournament): void {
  const round = t.rounds[t.rounds.length - 1];
  if (!round) return;

  for (const group of round.groups) {
    if (group.complete || group.entrantIds.length !== 1) continue;
    group.winnerId = group.entrantIds[0];
    group.complete = true;
    const entrant = t.entrants.get(group.winnerId);
    if (entrant) entrant.roundsPlayed++;
  }
}

/**
 * Final placings, as a strict total order.
 *
 * How far you got is the primary signal — a later exit always beats an earlier
 * one, regardless of accuracy. Hits then misses separate entrants who went out
 * in the same round, and the name is a last resort so the order never depends
 * on map iteration.
 */
export function computeStandings(t: Tournament): TournamentStanding[] {
  const ranked = [...t.entrants.values()].sort((a, b) => {
    if (a.id === t.championId) return -1;
    if (b.id === t.championId) return 1;

    // Still standing (no elimination recorded) outranks anyone knocked out.
    const aOut = a.eliminatedInRound ?? Infinity;
    const bOut = b.eliminatedInRound ?? Infinity;
    if (aOut !== bOut) return bOut - aOut;

    if (a.hits !== b.hits) return b.hits - a.hits;
    if (a.misses !== b.misses) return a.misses - b.misses;
    return a.displayName.localeCompare(b.displayName);
  });

  return ranked.map((e, i) => ({
    entrantId: e.id,
    displayName: e.displayName,
    place: i + 1,
    points: pointsForPlace(i + 1),
    hits: e.hits,
    misses: e.misses,
    roundsPlayed: e.roundsPlayed,
    eliminatedInRound: e.eliminatedInRound,
  }));
}

export function toTournamentView(t: Tournament, viewerId?: string): TournamentView {
  const myMatchId = viewerId
    ? t.rounds[t.rounds.length - 1]?.groups.find(
        (g) =>
          !g.complete &&
          g.entrantIds.some((id) => t.entrants.get(id)?.playerIds.includes(viewerId)),
      )?.matchId
    : undefined;

  return {
    id: t.id,
    code: t.code,
    hostId: t.hostId,
    format: t.format,
    phase: t.phase,
    settings: t.settings,
    entrants: [...t.entrants.values()],
    rounds: t.rounds,
    championId: t.championId,
    standings: t.phase === 'finished' ? computeStandings(t) : undefined,
    myMatchId,
  };
}
