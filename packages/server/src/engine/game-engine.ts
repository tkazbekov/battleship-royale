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
  type MatchMode,
  type TeamId,
  SHIP_DEFINITIONS,
  TEAM_IDS,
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

/**
 * Ids that share a side with the given player, excluding the player. Empty in
 * a free-for-all, where everyone fights alone.
 */
export function alliesOf(state: MatchState, playerId: string): string[] {
  if (state.settings.mode !== 'teams') return [];
  const player = state.players.get(playerId);
  if (!player?.teamId) return [];

  return [...state.players.values()]
    .filter((p) => p.id !== playerId && p.teamId === player.teamId)
    .map((p) => p.id);
}

/**
 * Whether a shooter can damage a target. You never damage yourself, and in
 * teams mode you never damage your own side.
 */
function canDamage(state: MatchState, shooter: PlayerState, target: PlayerState): boolean {
  if (shooter.id === target.id) return false;
  if (state.settings.mode === 'teams' && shooter.teamId === target.teamId) return false;
  return true;
}

/**
 * Who counts as "you" for the purpose of not firing at the same cell twice.
 *
 * In a free-for-all that's just you. In teams mode the whole side shares one
 * shot map, so a teammate re-firing a cell an ally already took would be
 * burning a turn on information the team already has.
 */
function shotOwnersFor(state: MatchState, playerId: string): Set<string> {
  return new Set([playerId, ...alliesOf(state, playerId)]);
}

/**
 * Builds the firing rotation. A free-for-all is a plain shuffle. Teams shuffle
 * within each side and then interleave, so one side can never fire twice in a
 * row — without this a 3v1 remnant would get three shots per enemy shot.
 */
export function buildTurnOrder(
  players: PlayerState[],
  mode: MatchMode,
  shuffleFn: <T>(arr: T[]) => T[] = shuffle,
): string[] {
  if (mode !== 'teams') return shuffleFn(players.map((p) => p.id));

  const sides = TEAM_IDS.map((teamId) =>
    shuffleFn(players.filter((p) => p.teamId === teamId).map((p) => p.id)),
  ).filter((side) => side.length > 0);

  if (sides.length <= 1) return shuffleFn(players.map((p) => p.id));

  // Interleave, cycling the shorter side so uneven teams still alternate.
  const order: string[] = [];
  const longest = Math.max(...sides.map((s) => s.length));
  for (let i = 0; i < longest; i++) {
    for (const side of sides) {
      if (i < side.length) order.push(side[i]);
    }
  }
  return order;
}

export function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Lenient placement → Ship conversion for in-progress previews.
 *
 * Unlike validatePlacement this accepts a partial board, doesn't check bounds
 * and doesn't reject overlap — a teammate mid-placement legitimately has two
 * ships down and three to go. Unknown ship types are skipped rather than
 * failing the whole batch.
 */
export function shipsFromPlacements(placements: ShipPlacement[]): Ship[] {
  const ships: Ship[] = [];

  for (const placement of placements) {
    const def = SHIP_DEFINITIONS.find((d) => d.type === placement.type);
    if (!def) continue;
    ships.push({
      type: def.type,
      cells: cellsFromPlacement(placement, def.size),
      hits: [],
      sunk: false,
    });
  }

  return ships;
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

  const owners = shotOwnersFor(state, playerId);
  const alreadyFired = state.shots.some(
    (s) => owners.has(s.playerId) && s.x === x && s.y === y,
  );
  if (alreadyFired) {
    const message =
      owners.size > 1
        ? 'Your team already fired at this cell'
        : 'You already fired at this cell';
    return { ok: false, error: { code: ErrorCode.ALREADY_FIRED, message } };
  }

  const shooter = state.players.get(playerId)!;
  const results: HitResult[] = [];
  const eliminatedPlayers: string[] = [];

  for (const [targetId, target] of state.players) {
    if (!target.alive || !canDamage(state, shooter, target)) continue;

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

function toPlayerResult(state: MatchState, p: PlayerState): PlayerResult {
  return {
    playerId: p.id,
    displayName: p.displayName,
    teamId: p.teamId,
    hits: p.hits,
    misses: p.misses,
    accuracy: p.hits + p.misses > 0 ? p.hits / (p.hits + p.misses) : 0,
    shipsRemaining: p.ships.filter((s) => !s.sunk).length,
    eliminated: !p.alive,
    eliminatedAt: !p.alive ? state.turnNumber : undefined,
  };
}

export function checkGameOver(state: MatchState): GameOverResult | null {
  const alivePlayers = [...state.players.values()].filter((p) => p.alive);
  const isTeams = state.settings.mode === 'teams';

  // In teams mode the match runs until one side is wiped out, so several
  // players can still be alive when it ends.
  const aliveTeams = isTeams
    ? [...new Set(alivePlayers.map((p) => p.teamId).filter(Boolean))]
    : [];

  if (isTeams) {
    if (aliveTeams.length > 1) return null;
  } else if (alivePlayers.length > 1) {
    return null;
  }

  if (alivePlayers.length === 0) return null;

  const winnerTeamId = isTeams ? (aliveTeams[0] as TeamId | undefined) : undefined;
  const winners = alivePlayers.map((p) => p.id);

  const rankings = [...state.players.values()].map((p) => toPlayerResult(state, p));

  rankings.sort((a, b) => {
    // Survivors first, then the winning side, then accuracy.
    if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
    if (winnerTeamId && a.teamId !== b.teamId) {
      if (a.teamId === winnerTeamId) return -1;
      if (b.teamId === winnerTeamId) return 1;
    }
    return b.hits - a.hits || a.misses - b.misses;
  });

  return {
    winnerId: rankings[0]?.playerId ?? winners[0],
    winners,
    winnerTeamId,
    reason: 'elimination',
    rankings,
  };
}

function accuracy(hits: number, misses: number): number {
  return hits + misses > 0 ? hits / (hits + misses) : 0;
}

/**
 * Decides a match that hit its time limit while still contested.
 *
 * Distinct from checkGameOver, which deliberately returns null while more than
 * one side is alive. Here the clock has already decided that the match is over,
 * so this always names a winner as long as anyone is still standing.
 *
 * Free-for-all: most hits, tiebreak fewest misses. Teams: the side with the
 * higher combined hit count, tiebreak combined accuracy then ships remaining —
 * the same criteria, aggregated per side.
 */
export function resolveByTimeLimit(state: MatchState): GameOverResult | null {
  const alive = [...state.players.values()].filter((p) => p.alive);
  if (alive.length === 0) return null;

  const rankings = [...state.players.values()].map((p) => toPlayerResult(state, p));

  let winners: string[];
  let winnerTeamId: TeamId | undefined;

  if (state.settings.mode === 'teams') {
    const sides = new Map<TeamId, PlayerState[]>();
    for (const p of alive) {
      if (!p.teamId) continue;
      sides.set(p.teamId, [...(sides.get(p.teamId) ?? []), p]);
    }

    const scored = [...sides.entries()].map(([teamId, members]) => {
      const hits = members.reduce((n, p) => n + p.hits, 0);
      const misses = members.reduce((n, p) => n + p.misses, 0);
      const shipsLeft = members.reduce(
        (n, p) => n + p.ships.filter((s) => !s.sunk).length,
        0,
      );
      return { teamId, members, hits, misses, shipsLeft };
    });

    scored.sort(
      (a, b) =>
        b.hits - a.hits ||
        accuracy(b.hits, b.misses) - accuracy(a.hits, a.misses) ||
        b.shipsLeft - a.shipsLeft,
    );

    winnerTeamId = scored[0]?.teamId;
    winners = scored[0]?.members.map((p) => p.id) ?? [];
  } else {
    const ordered = [...alive].sort(
      (a, b) => b.hits - a.hits || a.misses - b.misses,
    );
    winners = ordered.length ? [ordered[0].id] : [];
  }

  rankings.sort((a, b) => {
    const aWon = winners.includes(a.playerId);
    const bWon = winners.includes(b.playerId);
    if (aWon !== bWon) return aWon ? -1 : 1;
    if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
    return b.hits - a.hits || a.misses - b.misses;
  });

  return {
    winnerId: winners[0] ?? rankings[0].playerId,
    winners,
    winnerTeamId,
    reason: 'time_limit',
    rankings,
  };
}

/**
 * @param avoidCells "x,y" keys the placement should prefer to keep clear —
 *   teammates' ships in teams mode. Preference only: a player who ran out of
 *   time shouldn't end up unplaceable because their ally took the good spots,
 *   so the constraint is dropped before the search gives up.
 */
export function autoPlaceShips(
  boardSize: number,
  existingPlacements: ShipPlacement[],
  avoidCells?: ReadonlySet<string>,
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

    // First 100 attempts keep clear of allies; the next 100 drop that
    // preference so a crowded board still resolves.
    for (let attempt = 0; attempt < 200; attempt++) {
      const honourAvoid = attempt < 100 && avoidCells !== undefined;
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
          !occupied.has(cellKey(c)) &&
          !(honourAvoid && avoidCells.has(cellKey(c))),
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
