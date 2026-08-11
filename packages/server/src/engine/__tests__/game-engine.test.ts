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
