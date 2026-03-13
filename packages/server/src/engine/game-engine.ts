import {
  type Ship,
  type ShipPlacement,
  type Cell,
  type MatchState,
  type PlayerState,
  type HitResult,
  type ShotOutcome,
  type GameOverResult,
  type PlayerResult,
  type Result,
  SHIP_DEFINITIONS,
  BOARD_SIZE,
  ErrorCode,
} from '@battleship/shared';

function cellsFromPlacement(p: ShipPlacement, size: number): Cell[] {
  const cells: Cell[] = [];
  for (let i = 0; i < size; i++) {
    cells.push({
      x: p.origin.x + (p.direction === 'horizontal' ? i : 0),
      y: p.origin.y + (p.direction === 'vertical' ? i : 0),
    });
  }
  return cells;
}

function cellKey(c: Cell): string {
  return `${c.x},${c.y}`;
}

export function validatePlacement(
  boardSize: number,
  placements: ShipPlacement[],
): Result<Ship[]> {
  if (placements.length !== SHIP_DEFINITIONS.length) {
    return {
      ok: false,
      error: { code: ErrorCode.INVALID_PLACEMENT, message: `Expected ${SHIP_DEFINITIONS.length} ships, got ${placements.length}` },
    };
  }

  const ships: Ship[] = [];
  const occupied = new Set<string>();

  for (const def of SHIP_DEFINITIONS) {
    const placement = placements.find((p) => p.type === def.type);
    if (!placement) {
      return {
        ok: false,
        error: { code: ErrorCode.INVALID_PLACEMENT, message: `Missing ship: ${def.type}` },
      };
    }

    const cells = cellsFromPlacement(placement, def.size);

    for (const cell of cells) {
      if (cell.x < 1 || cell.x > boardSize || cell.y < 1 || cell.y > boardSize) {
        return {
          ok: false,
          error: { code: ErrorCode.INVALID_PLACEMENT, message: `${def.type} is out of bounds` },
        };
      }

      const key = cellKey(cell);
      if (occupied.has(key)) {
        return {
          ok: false,
          error: { code: ErrorCode.INVALID_PLACEMENT, message: `${def.type} overlaps another ship` },
        };
      }
      occupied.add(key);
    }

    ships.push({ type: def.type, cells, hits: [], sunk: false });
  }

  return { ok: true, data: ships };
}

export function processShot(
  state: MatchState,
  playerId: string,
  x: number,
  y: number,
): Result<ShotOutcome> {
  const activeId = state.turnOrder[state.activeTurnIndex];
  if (activeId !== playerId) {
    return { ok: false, error: { code: ErrorCode.NOT_YOUR_TURN, message: "It's not your turn" } };
  }

  if (x < 1 || x > state.boardSize || y < 1 || y > state.boardSize) {
    return { ok: false, error: { code: ErrorCode.OUT_OF_BOUNDS, message: 'Coordinates are outside the board' } };
  }

  const alreadyFired = state.shots.some(
    (s: { playerId: string; x: number; y: number }) => s.playerId === playerId && s.x === x && s.y === y,
  );
  if (alreadyFired) {
    return { ok: false, error: { code: ErrorCode.ALREADY_FIRED, message: 'You already fired at this cell' } };
  }

  const results: HitResult[] = [];
  const eliminatedPlayers: string[] = [];

  for (const [targetId, target] of state.players) {
    if (targetId === playerId || !target.alive) continue;

    for (const ship of target.ships) {
      if (ship.sunk) continue;

      const hitCell = ship.cells.find((c) => c.x === x && c.y === y);
      if (hitCell && !ship.hits.some((h) => h.x === x && h.y === y)) {
        ship.hits.push({ x, y });
        const sunk = ship.hits.length === ship.cells.length;
        if (sunk) ship.sunk = true;

        results.push({
          targetPlayerId: targetId,
          hit: true,
          sunk,
          shipType: sunk ? ship.type : undefined,
        });

        if (sunk && checkElimination(target)) {
          target.alive = false;
          eliminatedPlayers.push(targetId);
        }
      }
    }
  }

  const shooter = state.players.get(playerId)!;
  if (results.length === 0) {
    shooter.misses++;
  } else {
    shooter.hits += results.filter((r) => r.hit).length;
  }

  return { ok: true, data: { results, eliminatedPlayers } };
}

export function checkElimination(player: PlayerState): boolean {
  return player.ships.length > 0 && player.ships.every((s) => s.sunk);
}

export function checkGameOver(state: MatchState): GameOverResult | null {
  const alivePlayers = [...state.players.values()].filter((p) => p.alive);
  if (alivePlayers.length > 1) return null;

  const winner = alivePlayers[0];
  if (!winner) return null;

  const rankings: PlayerResult[] = [...state.players.values()].map((p) => ({
    playerId: p.id,
    displayName: p.displayName,
    hits: p.hits,
    misses: p.misses,
    accuracy: p.hits + p.misses > 0 ? p.hits / (p.hits + p.misses) : 0,
    shipsRemaining: p.ships.filter((s) => !s.sunk).length,
    eliminated: !p.alive,
    eliminatedAt: !p.alive ? state.turnNumber : undefined,
  }));

  rankings.sort((a, b) => {
    if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
    return b.hits - a.hits || a.misses - b.misses;
  });

  return { winnerId: winner.id, rankings };
}

export function autoPlaceShips(
  boardSize: number,
  existingPlacements: ShipPlacement[],
): ShipPlacement[] {
  const placed = [...existingPlacements];
  const occupied = new Set<string>();

  for (const p of placed) {
    const def = SHIP_DEFINITIONS.find((d) => d.type === p.type);
    if (def) {
      for (const cell of cellsFromPlacement(p, def.size)) {
        occupied.add(cellKey(cell));
      }
    }
  }

  const remaining = SHIP_DEFINITIONS.filter(
    (def) => !placed.some((p) => p.type === def.type),
  );

  for (const def of remaining) {
    let placedShip = false;

    for (let attempt = 0; attempt < 100; attempt++) {
      const direction: 'horizontal' | 'vertical' =
        Math.random() < 0.5 ? 'horizontal' : 'vertical';
      const maxX = direction === 'horizontal' ? boardSize - def.size + 1 : boardSize;
      const maxY = direction === 'vertical' ? boardSize - def.size + 1 : boardSize;
      const origin: Cell = {
        x: Math.floor(Math.random() * maxX) + 1,
        y: Math.floor(Math.random() * maxY) + 1,
      };

      const cells = cellsFromPlacement({ type: def.type, origin, direction }, def.size);
      const valid = cells.every(
        (c) =>
          c.x >= 1 && c.x <= boardSize &&
          c.y >= 1 && c.y <= boardSize &&
          !occupied.has(cellKey(c)),
      );

      if (valid) {
        for (const c of cells) occupied.add(cellKey(c));
        placed.push({ type: def.type, origin, direction });
        placedShip = true;
        break;
      }
    }

    if (!placedShip) {
      for (let y = 1; y <= boardSize; y++) {
        for (let x = 1; x <= boardSize; x++) {
          for (const dir of ['horizontal', 'vertical'] as const) {
            const origin: Cell = { x, y };
            const cells = cellsFromPlacement({ type: def.type, origin, direction: dir }, def.size);
            const valid = cells.every(
              (c) =>
                c.x >= 1 && c.x <= boardSize &&
                c.y >= 1 && c.y <= boardSize &&
                !occupied.has(cellKey(c)),
            );
            if (valid) {
              for (const c of cells) occupied.add(cellKey(c));
              placed.push({ type: def.type, origin, direction: dir });
              placedShip = true;
              break;
            }
          }
          if (placedShip) break;
        }
        if (placedShip) break;
      }
    }
  }

  return placed;
}
