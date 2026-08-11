import { describe, it, expect } from 'vitest';
import {
  type Tournament,
  planRound,
  startNextRound,
  recordResult,
  resolveByes,
  computeStandings,
  makeEntrant,
  activeEntrants,
  storeTournament,
  getTournament,
  cleanupStaleTournaments,
} from '../tournament.js';
import { pointsForPlace, TOURNAMENT_POINTS, MAX_ENTRANTS } from '@battleship/shared';

/** Identity shuffle so group composition is deterministic. */
const noShuffle = <T,>(arr: T[]): T[] => [...arr];

function tournament(names: string[], groupSize = 4): Tournament {
  const t: Tournament = {
    id: 't',
    code: 'ABC123',
    hostId: 'host',
    format: 'ffa',
    phase: 'running',
    settings: { groupSize, matchTimeLimit: 0 },
    entrants: new Map(),
    rounds: [],
    createdAt: 0,
  };
  for (const n of names) {
    const e = makeEntrant(n, [`player-${n}`]);
    e.id = n; // readable ids in assertions
    t.entrants.set(e.id, e);
  }
  return t;
}

/** Plays a round through: every group's first entrant wins. */
function playRound(t: Tournament, hitsFor: (id: string) => number = () => 0): boolean {
  const round = t.rounds[t.rounds.length - 1];
  round.groups.forEach((g, i) => {
    if (g.entrantIds.length > 1) g.matchId = `m${round.index}-${i}`;
  });
  resolveByes(t);

  let done = false;
  for (const g of round.groups) {
    if (g.complete) {
      done = round.groups.every((x) => x.complete);
      continue;
    }
    done = recordResult(t, g.matchId!, {
      winnerId: g.entrantIds[0],
      stats: g.entrantIds.map((id) => ({ entrantId: id, hits: hitsFor(id), misses: 1 })),
    });
  }
  return done;
}

describe('planRound', () => {
  it('puts everyone in exactly one group', () => {
    for (let n = 2; n <= 32; n++) {
      const ids = Array.from({ length: n }, (_, i) => `e${i}`);
      const flat = planRound(ids, 4, noShuffle).flat();
      expect(flat.sort()).toEqual([...ids].sort());
    }
  });

  it('keeps group sizes within one of each other', () => {
    for (let n = 2; n <= 32; n++) {
      const ids = Array.from({ length: n }, (_, i) => `e${i}`);
      const sizes = planRound(ids, 4, noShuffle).map((g) => g.length);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    }
  });

  it('makes a single group once the field fits one match', () => {
    expect(planRound(['a', 'b'], 4, noShuffle)).toEqual([['a', 'b']]);
    expect(planRound(['a', 'b', 'c', 'd'], 4, noShuffle)).toEqual([['a', 'b', 'c', 'd']]);
  });

  it('splits five into three and two rather than four and one', () => {
    // Slicing would strand a lone entrant in a group of one.
    const groups = planRound(['a', 'b', 'c', 'd', 'e'], 4, noShuffle);
    expect(groups.map((g) => g.length).sort()).toEqual([2, 3]);
  });

  it('always shrinks the field — the property that makes it terminate', () => {
    for (let n = 2; n <= MAX_ENTRANTS; n++) {
      for (const size of [2, 3, 4, 6]) {
        const ids = Array.from({ length: n }, (_, i) => `e${i}`);
        const survivors = planRound(ids, size, noShuffle).length;
        expect(survivors).toBeLessThan(n);
      }
    }
  });

  it('treats a group size below two as two', () => {
    // Otherwise every entrant is their own group and the bracket never ends.
    const groups = planRound(['a', 'b', 'c', 'd'], 1, noShuffle);
    expect(groups.length).toBeLessThan(4);
  });
});

describe('running a bracket', () => {
  it('reduces eight to a champion over three rounds', () => {
    const t = tournament(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);

    startNextRound(t, noShuffle);
    expect(t.rounds[0].groups).toHaveLength(2);
    expect(playRound(t)).toBe(true);
    expect(activeEntrants(t)).toHaveLength(2);

    startNextRound(t, noShuffle);
    expect(t.rounds[1].groups).toHaveLength(1);
    expect(playRound(t)).toBe(true);
    expect(activeEntrants(t)).toHaveLength(1);

    expect(startNextRound(t)).toBeNull();
    expect(t.phase).toBe('finished');
    expect(t.championId).toBeTruthy();
  });

  it('completes a round only when every group has', () => {
    const t = tournament(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    startNextRound(t, noShuffle);
    const round = t.rounds[0];
    round.groups.forEach((g, i) => (g.matchId = `m${i}`));

    const afterFirst = recordResult(t, 'm0', {
      winnerId: round.groups[0].entrantIds[0],
      stats: [],
    });
    expect(afterFirst).toBe(false);

    const afterSecond = recordResult(t, 'm1', {
      winnerId: round.groups[1].entrantIds[0],
      stats: [],
    });
    expect(afterSecond).toBe(true);
  });

  it('stamps losers with the round they went out in', () => {
    const t = tournament(['a', 'b', 'c', 'd']);
    startNextRound(t, noShuffle);
    playRound(t);

    expect(t.entrants.get('a')!.eliminatedInRound).toBeUndefined();
    for (const id of ['b', 'c', 'd']) {
      expect(t.entrants.get(id)!.eliminatedInRound).toBe(0);
    }
  });

  it('accumulates stats across rounds instead of overwriting', () => {
    const t = tournament(['a', 'b', 'c', 'd'], 2);

    startNextRound(t, noShuffle);
    playRound(t, () => 3);
    startNextRound(t, noShuffle);
    playRound(t, () => 5);

    // 'a' won both rounds: 3 then 5.
    expect(t.entrants.get('a')!.hits).toBe(8);
    expect(t.entrants.get('a')!.roundsPlayed).toBe(2);
  });

  it('ignores a result for a group already recorded', () => {
    const t = tournament(['a', 'b']);
    startNextRound(t, noShuffle);
    t.rounds[0].groups[0].matchId = 'm0';

    expect(recordResult(t, 'm0', { winnerId: 'a', stats: [] })).toBe(true);
    expect(recordResult(t, 'm0', { winnerId: 'b', stats: [] })).toBe(false);
    expect(t.rounds[0].groups[0].winnerId).toBe('a');
  });

  it('advances a bye unplayed', () => {
    const t = tournament(['a', 'b', 'c'], 2);
    startNextRound(t, noShuffle);
    // Round-robin over 3 with size 2 gives groups of 2 and 1.
    const bye = t.rounds[0].groups.find((g) => g.entrantIds.length === 1);
    expect(bye).toBeTruthy();

    resolveByes(t);
    expect(bye!.complete).toBe(true);
    expect(bye!.winnerId).toBe(bye!.entrantIds[0]);
    expect(bye!.matchId).toBeUndefined();
    expect(t.entrants.get(bye!.winnerId!)!.eliminatedInRound).toBeUndefined();
  });
});

describe('standings', () => {
  it('ranks the champion first and places everyone exactly once', () => {
    const t = tournament(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    startNextRound(t, noShuffle); playRound(t);
    startNextRound(t, noShuffle); playRound(t);
    startNextRound(t, noShuffle);

    const standings = computeStandings(t);
    expect(standings).toHaveLength(8);
    expect(standings[0].entrantId).toBe(t.championId);
    expect(standings.map((s) => s.place)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(new Set(standings.map((s) => s.entrantId)).size).toBe(8);
  });

  it('puts a later exit above an earlier one regardless of accuracy', () => {
    const t = tournament(['a', 'b', 'c', 'd'], 2);
    // 'c' is a sharpshooter knocked out in round 0; 'b' survives to round 1.
    startNextRound(t, noShuffle);
    playRound(t, (id) => (id === 'c' ? 99 : 1));
    startNextRound(t, noShuffle);
    playRound(t, () => 1);
    startNextRound(t, noShuffle);

    const standings = computeStandings(t);
    const b = standings.find((s) => s.entrantId === 'b')!;
    const c = standings.find((s) => s.entrantId === 'c')!;
    expect(b.place).toBeLessThan(c.place);
    expect(c.hits).toBeGreaterThan(b.hits);
  });

  it('separates same-round exits by hits, then misses', () => {
    const t = tournament(['a', 'b', 'c', 'd']);
    startNextRound(t, noShuffle);
    const round = t.rounds[0];
    round.groups[0].matchId = 'm0';
    recordResult(t, 'm0', {
      winnerId: 'a',
      stats: [
        { entrantId: 'a', hits: 10, misses: 0 },
        { entrantId: 'b', hits: 5, misses: 9 },
        { entrantId: 'c', hits: 5, misses: 2 },
        { entrantId: 'd', hits: 1, misses: 0 },
      ],
    });
    t.championId = 'a';

    const order = computeStandings(t).map((s) => s.entrantId);
    // c beats b on misses at equal hits; d trails on hits.
    expect(order).toEqual(['a', 'c', 'b', 'd']);
  });

  it('is a strict total order that does not depend on insertion order', () => {
    const forward = tournament(['a', 'b', 'c', 'd']);
    const reverse = tournament(['d', 'c', 'b', 'a']);

    for (const t of [forward, reverse]) {
      t.championId = 'a';
      for (const id of ['b', 'c', 'd']) {
        t.entrants.get(id)!.eliminatedInRound = 0;
        t.entrants.get(id)!.hits = 1;
        t.entrants.get(id)!.misses = 1;
      }
    }

    // Identical records apart from the name — the tiebreak has to settle it
    // the same way both times.
    expect(computeStandings(forward).map((s) => s.entrantId)).toEqual(
      computeStandings(reverse).map((s) => s.entrantId),
    );
  });

  it('gives everyone points, descending, with nobody on zero', () => {
    const t = tournament(Array.from({ length: 12 }, (_, i) => `e${i}`));
    t.championId = 'e0';
    for (let i = 1; i < 12; i++) t.entrants.get(`e${i}`)!.eliminatedInRound = 0;

    const points = computeStandings(t).map((s) => s.points);
    expect(points[0]).toBe(15);
    expect(points.every((p) => p >= 1)).toBe(true);
    for (let i = 1; i < points.length; i++) {
      expect(points[i]).toBeLessThanOrEqual(points[i - 1]);
    }
  });
});

describe('cleanup', () => {
  const online = () => true;
  const offline = () => false;

  function stored(names: string[]): Tournament {
    const t = tournament(names);
    t.id = `t-${Math.random()}`;
    storeTournament(t);
    return t;
  }

  it('keeps a running tournament someone is still watching', () => {
    const t = stored(['a', 'b']);
    expect(cleanupStaleTournaments(online)).not.toContain(t.id);
    expect(getTournament(t.id)).toBeTruthy();
  });

  it('drops one whose humans have all gone', () => {
    // Nothing else collects a tournament — it outlives its matches by design.
    const t = stored(['a', 'b']);
    expect(cleanupStaleTournaments(offline)).toContain(t.id);
    expect(getTournament(t.id)).toBeUndefined();
  });

  it('ignores bots when deciding whether anyone is left', () => {
    const t = stored(['a']);
    for (const e of t.entrants.values()) e.isBot = true;
    // A bracket of bots has nobody to show a result to.
    expect(cleanupStaleTournaments(online)).toContain(t.id);
  });

  it('holds a finished tournament for a while so results can be read', () => {
    const t = stored(['a', 'b']);
    t.phase = 'finished';
    t.finishedAt = 1_000;

    expect(cleanupStaleTournaments(online, 600_000, 1_000 + 60_000)).not.toContain(t.id);
    expect(cleanupStaleTournaments(online, 600_000, 1_000 + 700_000)).toContain(t.id);
  });
});

describe('pointsForPlace', () => {
  it('matches the table', () => {
    TOURNAMENT_POINTS.forEach((pts, i) => expect(pointsForPlace(i + 1)).toBe(pts));
  });

  it('never drops below one, even past the end of the table', () => {
    expect(pointsForPlace(TOURNAMENT_POINTS.length + 1)).toBe(1);
    expect(pointsForPlace(999)).toBe(1);
  });

  it('never rewards a worse place more', () => {
    for (let place = 2; place <= 40; place++) {
      expect(pointsForPlace(place)).toBeLessThanOrEqual(pointsForPlace(place - 1));
    }
  });
});
