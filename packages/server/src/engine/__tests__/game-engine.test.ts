import { describe, it, expect } from 'vitest';
import {
  validatePlacement,
  processShot,
  checkElimination,
  checkGameOver,
  autoPlaceShips,
} from '../game-engine.js';
import {
  type MatchState,
  type PlayerState,
  type Ship,
  type ShipPlacement,
  type MatchSettings,
  SHIP_DEFINITIONS,
  BOARD_SIZE,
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
