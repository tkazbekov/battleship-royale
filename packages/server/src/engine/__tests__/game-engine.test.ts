import { describe, it, expect } from 'vitest';
import {
  validatePlacement,
  shipsFromPlacements,
  processShot,
  checkElimination,
  checkGameOver,
  resolveByTimeLimit,
  autoPlaceShips,
  buildTurnOrder,
  alliesOf,
} from '../game-engine.js';
import {
  type MatchState,
  type PlayerState,
  type Ship,
  type ShipPlacement,
  type MatchSettings,
  type TeamId,
  SHIP_DEFINITIONS,
  BOARD_SIZE,
  MIN_PLAYERS,
  MAX_PLAYERS,
  TOTAL_SHIP_CELLS,
  boardSizeForPlayers,
} from '@battleship/shared';

function makeShip(type: string, cells: [number, number][], hits: [number, number][] = []): Ship {
  return {
    type,
    cells: cells.map(([x, y]) => ({ x, y })),
    hits: hits.map(([x, y]) => ({ x, y })),
    sunk: false,
  };
}

function validPlacements(): ShipPlacement[] {
  return [
    { type: 'Carrier', origin: { x: 1, y: 1 }, direction: 'horizontal' },
    { type: 'Battleship', origin: { x: 1, y: 2 }, direction: 'horizontal' },
    { type: 'Destroyer', origin: { x: 1, y: 3 }, direction: 'horizontal' },
    { type: 'Submarine', origin: { x: 1, y: 4 }, direction: 'horizontal' },
    { type: 'Patrol Boat', origin: { x: 1, y: 5 }, direction: 'horizontal' },
  ];
}

const defaultSettings: MatchSettings = {
  mode: 'ffa',
  teamCount: 2,
  maxPlayers: 2,
  placementTimeLimit: 30,
  turnTimeLimit: 15,
  reconnectTimeout: 30,
  isPrivate: true,
};

function makePlayer(id: string, ships: Ship[], overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    displayName: id,
    ships,
    hits: 0,
    misses: 0,
    alive: true,
    connected: true,
    placementReady: true,
    ...overrides,
  };
}

function makeMatch(players: PlayerState[], overrides: Partial<MatchState> = {}): MatchState {
  const map = new Map<string, PlayerState>();
  for (const p of players) map.set(p.id, p);
  return {
    id: 'match-1',
    phase: 'combat',
    boardSize: BOARD_SIZE,
    hostId: players[0]?.id ?? '',
    players: map,
    turnOrder: players.map((p) => p.id),
    activeTurnIndex: 0,
    turnNumber: 1,
    shots: [],
    settings: defaultSettings,
    createdAt: Date.now(),
    ...overrides,
  };
}

describe('validatePlacement', () => {
  it('accepts a valid placement', () => {
    const result = validatePlacement(BOARD_SIZE, validPlacements());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toHaveLength(SHIP_DEFINITIONS.length);
    }
  });

  it('rejects ship out of bounds', () => {
    const placements = validPlacements();
    placements[0] = { type: 'Carrier', origin: { x: 8, y: 1 }, direction: 'horizontal' };
    const result = validatePlacement(BOARD_SIZE, placements);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_PLACEMENT');
  });

  it('rejects overlapping ships', () => {
    const placements = validPlacements();
    placements[1] = { type: 'Battleship', origin: { x: 1, y: 1 }, direction: 'horizontal' };
    const result = validatePlacement(BOARD_SIZE, placements);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_PLACEMENT');
  });

  it('rejects missing ships', () => {
    const placements = validPlacements().slice(0, 3);
    const result = validatePlacement(BOARD_SIZE, placements);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_PLACEMENT');
  });

  it('rejects wrong ship type', () => {
    const placements = validPlacements();
    placements[0] = { type: 'Frigate', origin: { x: 1, y: 1 }, direction: 'horizontal' };
    const result = validatePlacement(BOARD_SIZE, placements);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_PLACEMENT');
  });

  it('rejects ship placed vertically out of bounds', () => {
    const placements = validPlacements();
    placements[0] = { type: 'Carrier', origin: { x: 1, y: 8 }, direction: 'vertical' };
    const result = validatePlacement(BOARD_SIZE, placements);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_PLACEMENT');
  });
});

describe('processShot', () => {
  it('records a miss', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[5, 5], [5, 6]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[3, 3], [3, 4]])]);
    const state = makeMatch([p1, p2]);

    const result = processShot(state, 'p1', 1, 1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.results).toHaveLength(0);
      expect(state.players.get('p1')!.misses).toBe(1);
    }
  });

  it('records a hit', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[5, 5], [5, 6]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[3, 3], [3, 4]])]);
    const state = makeMatch([p1, p2]);

    const result = processShot(state, 'p1', 3, 3);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.results).toHaveLength(1);
      expect(result.data.results[0].hit).toBe(true);
      expect(result.data.results[0].sunk).toBe(false);
      expect(state.players.get('p1')!.hits).toBe(1);
    }
  });

  it('sinks a ship', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[5, 5], [5, 6]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[3, 3], [3, 4]], [[3, 3]])]);
    const state = makeMatch([p1, p2]);

    const result = processShot(state, 'p1', 3, 4);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.results[0].sunk).toBe(true);
      expect(result.data.results[0].shipType).toBe('Patrol Boat');
      expect(result.data.eliminatedPlayers).toContain('p2');
    }
  });

  it('ignores own ships (self-shot is a miss)', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[5, 5], [5, 6]])]);
    const state = makeMatch([p1, p2]);

    const result = processShot(state, 'p1', 1, 1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.results).toHaveLength(0);
    }
  });

  it('rejects out of bounds', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[5, 5], [5, 6]])]);
    const state = makeMatch([p1, p2]);

    const result = processShot(state, 'p1', 0, 5);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('OUT_OF_BOUNDS');
  });

  it('rejects repeat shot', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[5, 5], [5, 6]])]);
    const state = makeMatch([p1, p2]);
    state.shots.push({ x: 2, y: 2, playerId: 'p1', results: [], turnNumber: 1, timestamp: 0 });

    const result = processShot(state, 'p1', 2, 2);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('ALREADY_FIRED');
  });

  it('rejects not your turn', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[5, 5], [5, 6]])]);
    const state = makeMatch([p1, p2]);

    const result = processShot(state, 'p2', 1, 1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_YOUR_TURN');
  });
});

describe('checkElimination', () => {
  it('returns true when all ships sunk', () => {
    const player = makePlayer('p1', [
      { type: 'Patrol Boat', cells: [{ x: 1, y: 1 }], hits: [{ x: 1, y: 1 }], sunk: true },
    ]);
    expect(checkElimination(player)).toBe(true);
  });

  it('returns false when ships remain', () => {
    const player = makePlayer('p1', [
      { type: 'Patrol Boat', cells: [{ x: 1, y: 1 }, { x: 1, y: 2 }], hits: [], sunk: false },
    ]);
    expect(checkElimination(player)).toBe(false);
  });
});

describe('checkGameOver', () => {
  it('returns winner when one player alive', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[5, 5], [5, 6]])], { alive: false });
    const state = makeMatch([p1, p2]);

    const result = checkGameOver(state);
    expect(result).not.toBeNull();
    expect(result!.winnerId).toBe('p1');
  });

  it('returns null when multiple players alive', () => {
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[5, 5], [5, 6]])]);
    const state = makeMatch([p1, p2]);

    expect(checkGameOver(state)).toBeNull();
  });
});

describe('boardSizeForPlayers', () => {
  it('keeps the classic 10x10 for a duel', () => {
    expect(boardSizeForPlayers(2)).toBe(10);
  });

  it('widens to 12x12 for 3-4 captains', () => {
    expect(boardSizeForPlayers(3)).toBe(12);
    expect(boardSizeForPlayers(4)).toBe(12);
  });

  it('widens to 15x15 for 5-6 captains', () => {
    expect(boardSizeForPlayers(5)).toBe(15);
    expect(boardSizeForPlayers(6)).toBe(15);
  });

  it('widens again past six captains', () => {
    expect(boardSizeForPlayers(7)).toBe(18);
    expect(boardSizeForPlayers(9)).toBe(18);
    expect(boardSizeForPlayers(10)).toBe(21);
    expect(boardSizeForPlayers(12)).toBe(21);
  });

  it('never shrinks as the field grows', () => {
    for (let n = 1; n < MAX_PLAYERS; n++) {
      expect(boardSizeForPlayers(n + 1)).toBeGreaterThanOrEqual(boardSizeForPlayers(n));
    }
  });

  it('holds density under 50% at every player count', () => {
    // Density drives how often a shot lands. Letting it drift as the cap
    // moves would quietly change how the game plays at the top end.
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
      const size = boardSizeForPlayers(n);
      expect((n * TOTAL_SHIP_CELLS) / (size * size)).toBeLessThan(0.5);
    }
  });

  it('never shrinks below the 2-player board', () => {
    expect(boardSizeForPlayers(1)).toBe(10);
  });

  it('leaves room for every fleet at max capacity', () => {
    // 6 players x 17 cells must be a sane fraction of the board, otherwise
    // overlaps stop being a fun surprise and become the default.
    const size = boardSizeForPlayers(MAX_PLAYERS);
    const density = (MAX_PLAYERS * TOTAL_SHIP_CELLS) / (size * size);
    expect(density).toBeLessThan(0.5);
  });
});

describe('free-for-all with more than two players', () => {
  it('resolves one shot against several players at once', () => {
    // All three opponents have a ship on 4,4 — the shared-ocean case that
    // only exists above two players.
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[4, 4], [4, 5]])]);
    const p3 = makePlayer('p3', [makeShip('Destroyer', [[4, 4], [5, 4], [6, 4]])]);
    const p4 = makePlayer('p4', [makeShip('Submarine', [[4, 4], [4, 3], [4, 2]])]);
    const state = makeMatch([p1, p2, p3, p4]);

    const result = processShot(state, 'p1', 4, 4);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.results).toHaveLength(3);
    expect(result.data.results.every((r) => r.hit)).toBe(true);
    expect(result.data.results.map((r) => r.targetPlayerId).sort()).toEqual(['p2', 'p3', 'p4']);
    // One credited hit per ship struck.
    expect(state.players.get('p1')!.hits).toBe(3);
    expect(state.players.get('p1')!.misses).toBe(0);
  });

  it('eliminates several players from a single shot', () => {
    // Both opponents are one cell from losing their last ship.
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[7, 7], [7, 8]], [[7, 8]])]);
    const p3 = makePlayer('p3', [makeShip('Patrol Boat', [[7, 7], [6, 7]], [[6, 7]])]);
    const state = makeMatch([p1, p2, p3]);

    const result = processShot(state, 'p1', 7, 7);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.results.every((r) => r.sunk)).toBe(true);
    expect(result.data.eliminatedPlayers.sort()).toEqual(['p2', 'p3']);
    expect(state.players.get('p2')!.alive).toBe(false);
    expect(state.players.get('p3')!.alive).toBe(false);
  });

  it('does not end the match while two of six remain', () => {
    const players = Array.from({ length: 6 }, (_, i) =>
      makePlayer(`p${i + 1}`, [makeShip('Patrol Boat', [[i + 1, 1], [i + 1, 2]])], {
        alive: i < 2,
      }),
    );
    expect(checkGameOver(makeMatch(players))).toBeNull();
  });

  it('declares the last captain standing out of six', () => {
    const players = Array.from({ length: 6 }, (_, i) =>
      makePlayer(`p${i + 1}`, [makeShip('Patrol Boat', [[i + 1, 1], [i + 1, 2]])], {
        alive: i === 3,
        hits: i,
      }),
    );
    const result = checkGameOver(makeMatch(players));

    expect(result).not.toBeNull();
    expect(result!.winnerId).toBe('p4');
    expect(result!.rankings).toHaveLength(6);
    // Survivor ranks first regardless of hit count.
    expect(result!.rankings[0].playerId).toBe('p4');
    expect(result!.rankings[0].eliminated).toBe(false);
    expect(result!.rankings.slice(1).every((r) => r.eliminated)).toBe(true);
  });

  it('ranks eliminated players by hits, then by fewest misses', () => {
    const state = makeMatch([
      makePlayer('winner', [makeShip('Patrol Boat', [[1, 1], [1, 2]])], { hits: 1 }),
      makePlayer('sharp', [], { alive: false, hits: 5, misses: 2 }),
      makePlayer('sprayer', [], { alive: false, hits: 5, misses: 9 }),
      makePlayer('quiet', [], { alive: false, hits: 1, misses: 1 }),
    ]);

    const result = checkGameOver(state);
    expect(result!.rankings.map((r) => r.playerId)).toEqual([
      'winner',
      'sharp',
      'sprayer',
      'quiet',
    ]);
  });

  it('skips eliminated players when resolving hits', () => {
    // A dead player's un-sunk ships are wreckage; shots pass through them.
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const dead = makePlayer('p2', [makeShip('Patrol Boat', [[8, 8], [8, 9]])], { alive: false });
    const state = makeMatch([p1, dead]);

    const result = processShot(state, 'p1', 8, 8);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.results).toHaveLength(0);
  });
});

describe('team mode', () => {
  function makeTeamMatch(players: PlayerState[], overrides: Partial<MatchState> = {}) {
    return makeMatch(players, {
      settings: { ...defaultSettings, mode: 'teams', maxPlayers: 4 },
      ...overrides,
    });
  }

  function teamPlayer(id: string, teamId: TeamId, ships: Ship[], overrides = {}) {
    return makePlayer(id, ships, { teamId, ...overrides });
  }

  it('does not damage a teammate', () => {
    const a1 = teamPlayer('a1', 'A', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const a2 = teamPlayer('a2', 'A', [makeShip('Patrol Boat', [[4, 4], [4, 5]])]);
    const b1 = teamPlayer('b1', 'B', [makeShip('Patrol Boat', [[9, 9], [9, 8]])]);
    const state = makeTeamMatch([a1, a2, b1]);

    const result = processShot(state, 'a1', 4, 4);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.results).toHaveLength(0);
    expect(state.players.get('a2')!.ships[0].hits).toHaveLength(0);
    expect(state.players.get('a1')!.misses).toBe(1);
  });

  it('damages an opponent sharing a cell with a teammate', () => {
    // The ally and the enemy both occupy 4,4 — only the enemy takes the hit.
    const a1 = teamPlayer('a1', 'A', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const a2 = teamPlayer('a2', 'A', [makeShip('Patrol Boat', [[4, 4], [4, 5]])]);
    const b1 = teamPlayer('b1', 'B', [makeShip('Patrol Boat', [[4, 4], [5, 4]])]);
    const state = makeTeamMatch([a1, a2, b1]);

    const result = processShot(state, 'a1', 4, 4);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.results).toHaveLength(1);
    expect(result.data.results[0].targetPlayerId).toBe('b1');
    expect(state.players.get('a2')!.ships[0].hits).toHaveLength(0);
  });

  it('rejects a cell a teammate already fired at', () => {
    const a1 = teamPlayer('a1', 'A', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const a2 = teamPlayer('a2', 'A', [makeShip('Patrol Boat', [[2, 1], [2, 2]])]);
    const b1 = teamPlayer('b1', 'B', [makeShip('Patrol Boat', [[9, 9], [9, 8]])]);
    const state = makeTeamMatch([a1, a2, b1]);
    state.shots.push({ x: 6, y: 6, playerId: 'a2', results: [], turnNumber: 1, timestamp: 0 });

    const result = processShot(state, 'a1', 6, 6);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ALREADY_FIRED');
      expect(result.error.message).toContain('team');
    }
  });

  it('allows a cell an opponent already fired at', () => {
    const a1 = teamPlayer('a1', 'A', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const b1 = teamPlayer('b1', 'B', [makeShip('Patrol Boat', [[9, 9], [9, 8]])]);
    const state = makeTeamMatch([a1, b1]);
    state.shots.push({ x: 6, y: 6, playerId: 'b1', results: [], turnNumber: 1, timestamp: 0 });

    expect(processShot(state, 'a1', 6, 6).ok).toBe(true);
  });

  it('keeps per-player shot scoping in a free-for-all', () => {
    // The team-scoped rule must not leak into ffa: two rivals may both fire
    // at the same cell.
    const p1 = makePlayer('p1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const p2 = makePlayer('p2', [makeShip('Patrol Boat', [[9, 9], [9, 8]])]);
    const state = makeMatch([p1, p2]);
    state.shots.push({ x: 6, y: 6, playerId: 'p2', results: [], turnNumber: 1, timestamp: 0 });

    expect(processShot(state, 'p1', 6, 6).ok).toBe(true);
  });

  it('runs on while both sides have a survivor', () => {
    const state = makeTeamMatch([
      teamPlayer('a1', 'A', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]),
      teamPlayer('a2', 'A', [], { alive: false }),
      teamPlayer('b1', 'B', [makeShip('Patrol Boat', [[9, 9], [9, 8]])]),
      teamPlayer('b2', 'B', [], { alive: false }),
    ]);
    expect(checkGameOver(state)).toBeNull();
  });

  it('awards the win to every survivor on the last side standing', () => {
    const state = makeTeamMatch([
      teamPlayer('a1', 'A', [makeShip('Patrol Boat', [[1, 1], [1, 2]])], { hits: 3 }),
      teamPlayer('a2', 'A', [makeShip('Patrol Boat', [[2, 1], [2, 2]])], { hits: 7 }),
      teamPlayer('b1', 'B', [], { alive: false, hits: 12 }),
      teamPlayer('b2', 'B', [], { alive: false, hits: 1 }),
    ]);

    const result = checkGameOver(state);
    expect(result).not.toBeNull();
    expect(result!.winnerTeamId).toBe('A');
    expect(result!.winners.sort()).toEqual(['a1', 'a2']);
    // Both winners outrank the losing side's top scorer despite fewer hits.
    expect(result!.rankings.slice(0, 2).map((r) => r.playerId)).toEqual(['a2', 'a1']);
    expect(result!.rankings[2].playerId).toBe('b1');
  });

  it('still ends when a whole side is wiped out by one shot', () => {
    const a1 = teamPlayer('a1', 'A', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]);
    const b1 = teamPlayer('b1', 'B', [makeShip('Patrol Boat', [[7, 7], [7, 8]], [[7, 8]])]);
    const b2 = teamPlayer('b2', 'B', [makeShip('Patrol Boat', [[7, 7], [6, 7]], [[6, 7]])]);
    const state = makeTeamMatch([a1, b1, b2]);

    const shot = processShot(state, 'a1', 7, 7);
    expect(shot.ok).toBe(true);
    if (shot.ok) expect(shot.data.eliminatedPlayers.sort()).toEqual(['b1', 'b2']);

    const result = checkGameOver(state);
    expect(result!.winnerTeamId).toBe('A');
    expect(result!.winners).toEqual(['a1']);
  });

  it('reports allies, and nobody in a free-for-all', () => {
    const state = makeTeamMatch([
      teamPlayer('a1', 'A', []),
      teamPlayer('a2', 'A', []),
      teamPlayer('b1', 'B', []),
    ]);
    expect(alliesOf(state, 'a1')).toEqual(['a2']);
    expect(alliesOf(state, 'b1')).toEqual([]);

    const ffa = makeMatch([makePlayer('p1', []), makePlayer('p2', [])]);
    expect(alliesOf(ffa, 'p1')).toEqual([]);
  });
});

describe('resolveByTimeLimit', () => {
  it('gives it to the most hits while the match is still contested', () => {
    // checkGameOver deliberately returns null here; the clock decides instead.
    const state = makeMatch([
      makePlayer('quiet', [makeShip('Patrol Boat', [[1, 1], [1, 2]])], { hits: 2, misses: 1 }),
      makePlayer('sharp', [makeShip('Patrol Boat', [[3, 1], [3, 2]])], { hits: 9, misses: 4 }),
      makePlayer('middling', [makeShip('Patrol Boat', [[5, 1], [5, 2]])], { hits: 5, misses: 0 }),
    ]);
    expect(checkGameOver(state)).toBeNull();

    const result = resolveByTimeLimit(state)!;
    expect(result.reason).toBe('time_limit');
    expect(result.winnerId).toBe('sharp');
    expect(result.winners).toEqual(['sharp']);
    expect(result.rankings[0].playerId).toBe('sharp');
  });

  it('breaks a hit tie on fewest misses', () => {
    const state = makeMatch([
      makePlayer('spray', [makeShip('Patrol Boat', [[1, 1], [1, 2]])], { hits: 6, misses: 20 }),
      makePlayer('precise', [makeShip('Patrol Boat', [[3, 1], [3, 2]])], { hits: 6, misses: 3 }),
    ]);

    expect(resolveByTimeLimit(state)!.winnerId).toBe('precise');
  });

  it('ignores eliminated players when picking the winner', () => {
    const state = makeMatch([
      makePlayer('dead', [], { alive: false, hits: 99 }),
      makePlayer('alive', [makeShip('Patrol Boat', [[1, 1], [1, 2]])], { hits: 1 }),
    ]);

    const result = resolveByTimeLimit(state)!;
    expect(result.winnerId).toBe('alive');
    expect(result.rankings[0].playerId).toBe('alive');
  });

  it('always names a winner while anyone is alive', () => {
    // Nobody has scored at all — still has to resolve rather than draw.
    const state = makeMatch([
      makePlayer('a', [makeShip('Patrol Boat', [[1, 1], [1, 2]])]),
      makePlayer('b', [makeShip('Patrol Boat', [[3, 1], [3, 2]])]),
    ]);

    const result = resolveByTimeLimit(state)!;
    expect(result.winners).toHaveLength(1);
    expect(['a', 'b']).toContain(result.winnerId);
  });

  it('returns null when nobody is left alive', () => {
    const state = makeMatch([
      makePlayer('a', [], { alive: false }),
      makePlayer('b', [], { alive: false }),
    ]);
    expect(resolveByTimeLimit(state)).toBeNull();
  });

  it('totals hits per side in teams mode', () => {
    // B has the single highest scorer, but A has the better total.
    const state = makeMatch(
      [
        makePlayer('a1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])], { teamId: 'A', hits: 7 }),
        makePlayer('a2', [makeShip('Patrol Boat', [[2, 1], [2, 2]])], { teamId: 'A', hits: 6 }),
        makePlayer('b1', [makeShip('Patrol Boat', [[3, 1], [3, 2]])], { teamId: 'B', hits: 10 }),
        makePlayer('b2', [makeShip('Patrol Boat', [[4, 1], [4, 2]])], { teamId: 'B', hits: 1 }),
      ],
      { settings: { ...defaultSettings, mode: 'teams', maxPlayers: 4 } },
    );

    const result = resolveByTimeLimit(state)!;
    expect(result.winnerTeamId).toBe('A');
    expect(result.winners.sort()).toEqual(['a1', 'a2']);
    expect(result.rankings.slice(0, 2).every((r) => r.teamId === 'A')).toBe(true);
  });

  it('breaks a team hit tie on combined accuracy', () => {
    const state = makeMatch(
      [
        makePlayer('a1', [makeShip('Patrol Boat', [[1, 1], [1, 2]])], {
          teamId: 'A', hits: 5, misses: 30,
        }),
        makePlayer('b1', [makeShip('Patrol Boat', [[3, 1], [3, 2]])], {
          teamId: 'B', hits: 5, misses: 5,
        }),
      ],
      { settings: { ...defaultSettings, mode: 'teams', maxPlayers: 2 } },
    );

    expect(resolveByTimeLimit(state)!.winnerTeamId).toBe('B');
  });

  it('counts only living members toward a side total', () => {
    // A's big scorer is dead, so their hits don't keep the side alive.
    const state = makeMatch(
      [
        makePlayer('a1', [], { teamId: 'A', alive: false, hits: 50 }),
        makePlayer('a2', [makeShip('Patrol Boat', [[1, 1], [1, 2]])], { teamId: 'A', hits: 1 }),
        makePlayer('b1', [makeShip('Patrol Boat', [[3, 1], [3, 2]])], { teamId: 'B', hits: 4 }),
      ],
      { settings: { ...defaultSettings, mode: 'teams', maxPlayers: 4 } },
    );

    const result = resolveByTimeLimit(state)!;
    expect(result.winnerTeamId).toBe('B');
    expect(result.winners).toEqual(['b1']);
  });
});

describe('buildTurnOrder', () => {
  // Identity shuffle keeps the assertions about interleaving deterministic.
  const noShuffle = <T,>(arr: T[]): T[] => [...arr];

  function sides(ids: string[], players: PlayerState[]): string {
    return ids.map((id) => players.find((p) => p.id === id)!.teamId).join('');
  }

  it('alternates sides in an even team match', () => {
    const players = [
      makePlayer('a1', [], { teamId: 'A' }),
      makePlayer('a2', [], { teamId: 'A' }),
      makePlayer('b1', [], { teamId: 'B' }),
      makePlayer('b2', [], { teamId: 'B' }),
    ];
    const order = buildTurnOrder(players, 'teams', noShuffle);

    expect(order).toEqual(['a1', 'b1', 'a2', 'b2']);
    expect(sides(order, players)).toBe('ABAB');
  });

  it('alternates as long as it can with uneven sides', () => {
    const players = [
      makePlayer('a1', [], { teamId: 'A' }),
      makePlayer('a2', [], { teamId: 'A' }),
      makePlayer('a3', [], { teamId: 'A' }),
      makePlayer('b1', [], { teamId: 'B' }),
    ];
    const order = buildTurnOrder(players, 'teams', noShuffle);

    expect(order).toHaveLength(4);
    expect(sides(order, players)).toBe('ABAA');
  });

  it('includes every player exactly once', () => {
    const players = Array.from({ length: 6 }, (_, i) =>
      makePlayer(`p${i}`, [], { teamId: i % 2 === 0 ? 'A' : 'B' }),
    );
    const order = buildTurnOrder(players, 'teams');
    expect([...order].sort()).toEqual(players.map((p) => p.id).sort());
  });

  it('falls back to a plain order when everyone is on one side', () => {
    const players = [
      makePlayer('a1', [], { teamId: 'A' }),
      makePlayer('a2', [], { teamId: 'A' }),
    ];
    expect([...buildTurnOrder(players, 'teams')].sort()).toEqual(['a1', 'a2']);
  });

  it('covers the whole field in a free-for-all', () => {
    const players = Array.from({ length: 5 }, (_, i) => makePlayer(`p${i}`, []));
    const order = buildTurnOrder(players, 'ffa');
    expect([...order].sort()).toEqual(players.map((p) => p.id).sort());
  });

  it('cycles three sides', () => {
    const players = (['A', 'B', 'C', 'A', 'B', 'C'] as TeamId[]).map((t, i) =>
      makePlayer(`${t}${i}`, [], { teamId: t }),
    );
    const order = buildTurnOrder(players, 'teams', noShuffle);
    expect(sides(order, players)).toBe('ABCABC');
  });

  it('cycles four sides', () => {
    const players = (['A', 'B', 'C', 'D', 'A', 'B', 'C', 'D'] as TeamId[]).map((t, i) =>
      makePlayer(`${t}${i}`, [], { teamId: t }),
    );
    expect(sides(buildTurnOrder(players, 'teams', noShuffle), players)).toBe('ABCDABCD');
  });

  it('drops sides that ran out, keeping the rest cycling', () => {
    // 3 / 2 / 1 across three fleets: once C and B are exhausted the remaining
    // A players take the tail rather than the rotation stalling.
    const players = [
      makePlayer('a1', [], { teamId: 'A' }),
      makePlayer('a2', [], { teamId: 'A' }),
      makePlayer('a3', [], { teamId: 'A' }),
      makePlayer('b1', [], { teamId: 'B' }),
      makePlayer('b2', [], { teamId: 'B' }),
      makePlayer('c1', [], { teamId: 'C' }),
    ];
    const order = buildTurnOrder(players, 'teams', noShuffle);
    expect(order).toHaveLength(6);
    expect(sides(order, players)).toBe('ABCABA');
  });
});

describe('win conditions with more than two teams', () => {
  function threeWay(overrides: Partial<PlayerState>[] = []) {
    const teams: TeamId[] = ['A', 'B', 'C'];
    return makeMatch(
      teams.flatMap((t, i) =>
        [0, 1].map((n) =>
          makePlayer(`${t}${n}`, [makeShip('Patrol Boat', [[i * 2 + 1, n + 1], [i * 2 + 2, n + 1]])], {
            teamId: t,
            ...(overrides[i * 2 + n] ?? {}),
          }),
        ),
      ),
      { settings: { ...defaultSettings, mode: 'teams', teamCount: 3, maxPlayers: 6 } },
    );
  }

  it('runs on while three sides survive', () => {
    expect(checkGameOver(threeWay())).toBeNull();
  });

  it('runs on while two of three survive', () => {
    // C wiped out, A and B still contesting.
    const state = threeWay([{}, {}, {}, {}, { alive: false }, { alive: false }]);
    expect(checkGameOver(state)).toBeNull();
  });

  it('ends when only one of three sides is left', () => {
    const state = threeWay([
      {},
      {},
      { alive: false },
      { alive: false },
      { alive: false },
      { alive: false },
    ]);

    const result = checkGameOver(state)!;
    expect(result.winnerTeamId).toBe('A');
    expect(result.winners.sort()).toEqual(['A0', 'A1']);
  });

  it('scores every side on a time limit, not just two', () => {
    const state = threeWay([
      { hits: 1 },
      { hits: 1 },
      { hits: 9 },
      { hits: 9 },
      { hits: 4 },
      { hits: 4 },
    ]);

    const result = resolveByTimeLimit(state)!;
    expect(result.winnerTeamId).toBe('B');
    expect(result.winners.sort()).toEqual(['B0', 'B1']);
  });

  it('does not damage a third party any differently from a second', () => {
    // A fires at C: still an enemy, still takes the hit.
    const state = threeWay();
    state.turnOrder = ['A0', 'B0', 'C0', 'A1', 'B1', 'C1'];
    state.activeTurnIndex = 0;

    const result = processShot(state, 'A0', 5, 1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.results).toHaveLength(1);
      expect(result.data.results[0].targetPlayerId).toBe('C0');
    }
  });
});

describe('shipsFromPlacements', () => {
  it('builds cells for both orientations', () => {
    const ships = shipsFromPlacements([
      { type: 'Destroyer', origin: { x: 2, y: 3 }, direction: 'horizontal' },
      { type: 'Patrol Boat', origin: { x: 7, y: 1 }, direction: 'vertical' },
    ]);

    expect(ships[0].cells).toEqual([
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ]);
    expect(ships[1].cells).toEqual([
      { x: 7, y: 1 },
      { x: 7, y: 2 },
    ]);
    expect(ships.every((s) => s.hits.length === 0 && !s.sunk)).toBe(true);
  });

  it('accepts a partial fleet', () => {
    // A teammate mid-placement has some ships down and some to go — unlike
    // validatePlacement, this must not reject that.
    expect(shipsFromPlacements([
      { type: 'Carrier', origin: { x: 1, y: 1 }, direction: 'horizontal' },
    ])).toHaveLength(1);
    expect(shipsFromPlacements([])).toEqual([]);
  });

  it('skips unknown ship types instead of failing the batch', () => {
    const ships = shipsFromPlacements([
      { type: 'Carrier', origin: { x: 1, y: 1 }, direction: 'horizontal' },
      { type: 'Dreadnought', origin: { x: 1, y: 5 }, direction: 'horizontal' },
    ]);
    expect(ships.map((s) => s.type)).toEqual(['Carrier']);
  });

  it('does not enforce bounds or overlap', () => {
    // Previews are presentation only; the strict check happens on submit.
    const ships = shipsFromPlacements([
      { type: 'Carrier', origin: { x: 99, y: 99 }, direction: 'horizontal' },
      { type: 'Battleship', origin: { x: 99, y: 99 }, direction: 'horizontal' },
    ]);
    expect(ships).toHaveLength(2);
  });
});

describe('autoPlaceShips avoiding ally cells', () => {
  function cellsOf(placements: ShipPlacement[]): Set<string> {
    const keys = new Set<string>();
    for (const s of shipsFromPlacements(placements)) {
      for (const c of s.cells) keys.add(`${c.x},${c.y}`);
    }
    return keys;
  }

  it('keeps clear of the avoid set on an open board', () => {
    // Reserve the top three rows of a 15x15; 17 ship cells fit easily below.
    const avoid = new Set<string>();
    for (let y = 1; y <= 3; y++) for (let x = 1; x <= 15; x++) avoid.add(`${x},${y}`);

    for (let run = 0; run < 20; run++) {
      const placed = cellsOf(autoPlaceShips(15, [], avoid));
      expect([...placed].some((k) => avoid.has(k))).toBe(false);
    }
  });

  it('still places every ship when the avoid set covers almost everything', () => {
    // Preference, not a constraint — a player who timed out must never end up
    // with an unplaceable fleet because their ally took the good spots.
    const avoid = new Set<string>();
    for (let y = 1; y <= 10; y++) for (let x = 1; x <= 10; x++) avoid.add(`${x},${y}`);

    const placements = autoPlaceShips(10, [], avoid);
    expect(placements).toHaveLength(SHIP_DEFINITIONS.length);
    expect(validatePlacement(10, placements).ok).toBe(true);
  });

  it('produces valid placements with and without an avoid set', () => {
    for (let run = 0; run < 20; run++) {
      expect(validatePlacement(12, autoPlaceShips(12, [], new Set(['1,1', '2,2']))).ok).toBe(true);
      expect(validatePlacement(12, autoPlaceShips(12, [])).ok).toBe(true);
    }
  });
});

describe('autoPlaceShips on larger boards', () => {
  it('fills every board size the player counts can produce', () => {
    for (const size of [10, 12, 15]) {
      const placements = autoPlaceShips(size, []);
      expect(placements).toHaveLength(SHIP_DEFINITIONS.length);
      expect(validatePlacement(size, placements).ok).toBe(true);
    }
  });
});

describe('autoPlaceShips', () => {
  it('places all 5 ships on an empty board', () => {
    const placements = autoPlaceShips(BOARD_SIZE, []);
    expect(placements).toHaveLength(SHIP_DEFINITIONS.length);

    const result = validatePlacement(BOARD_SIZE, placements);
    expect(result.ok).toBe(true);
  });

  it('places remaining ships around existing ones', () => {
    const existing: ShipPlacement[] = [
      { type: 'Carrier', origin: { x: 1, y: 1 }, direction: 'horizontal' },
    ];
    const placements = autoPlaceShips(BOARD_SIZE, existing);
    expect(placements).toHaveLength(SHIP_DEFINITIONS.length);

    const result = validatePlacement(BOARD_SIZE, placements);
    expect(result.ok).toBe(true);
  });

  it('produces valid non-overlapping placements across many runs', () => {
    for (let i = 0; i < 50; i++) {
      const placements = autoPlaceShips(BOARD_SIZE, []);
      const result = validatePlacement(BOARD_SIZE, placements);
      expect(result.ok).toBe(true);
    }
  });
});
