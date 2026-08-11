import { useMemo } from 'react';
import { Cell, type CellStatus } from './Cell';
import type { Ship, Shot, RevealedShip, Cell as CellType } from '@battleship/shared';
import './Board.css';

export type BoardMode = 'placement' | 'combat' | 'fleet';

interface GhostShip {
  cells: CellType[];
  valid: boolean;
  /** Legal, but lands on a teammate — shown as a warning, not a rejection. */
  warn?: boolean;
}

/** A teammate's fleet during placement; provisional until they submit. */
export interface AllyPlacement {
  playerId: string;
  ships: Ship[];
  confirmed: boolean;
}

interface BoardProps {
  size: number;
  mode: BoardMode;
  myShips?: Ship[];
  /** Teammates' fleets, shown alongside your own in teams mode. */
  allyShips?: RevealedShip[];
  /** Teammates mid-placement — placement mode only. */
  allyPlacements?: AllyPlacement[];
  /** Teammate ids, so their shots read as the team's on the combat board. */
  allyIds?: string[];
  shots?: Shot[];
  sunkShips?: RevealedShip[];
  myPlayerId?: string | null;
  ghost?: GhostShip | null;
  isMyTurn?: boolean;
  lastShot?: { x: number; y: number } | null;
  /** Touch: the cell lined up but not yet fired at. */
  aimCell?: { x: number; y: number } | null;
  onCellClick?: (x: number, y: number) => void;
  onCellHover?: (x: number, y: number) => void;
  onCellRightClick?: (x: number, y: number) => void;
  onMouseLeave?: () => void;
}

function buildKey(x: number, y: number): string {
  return `${x},${y}`;
}

export const COL_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function Board({
  size,
  mode,
  myShips = [],
  allyShips = [],
  allyPlacements = [],
  allyIds = [],
  shots = [],
  sunkShips = [],
  myPlayerId,
  ghost,
  isMyTurn,
  lastShot,
  aimCell,
  onCellClick,
  onCellHover,
  onCellRightClick,
  onMouseLeave,
}: BoardProps) {
  // The team shares one shot map, so an ally's shot counts as ours.
  const teamIds = useMemo(
    () => new Set([myPlayerId, ...allyIds].filter(Boolean) as string[]),
    [myPlayerId, allyIds],
  );

  const allyCells = useMemo(() => {
    const keys = new Set<string>();
    if (mode !== 'placement') return keys;
    for (const ally of allyPlacements) {
      for (const ship of ally.ships) {
        for (const cell of ship.cells) keys.add(buildKey(cell.x, cell.y));
      }
    }
    return keys;
  }, [mode, allyPlacements]);

  const cellStatuses = useMemo(() => {
    const statuses = new Map<string, CellStatus>();

    // Allies first so your own ships win the cell if the two overlap.
    if (mode === 'fleet') {
      for (const rs of allyShips) {
        for (const cell of rs.ship.cells) {
          const key = buildKey(cell.x, cell.y);
          const isHit = rs.ship.hits.some((h) => h.x === cell.x && h.y === cell.y);
          statuses.set(key, rs.ship.sunk ? 'ally-sunk' : isHit ? 'ally-hit' : 'ally');
        }
      }
    }

    // Teammates still arranging their fleet. Laid down before your own ships
    // so yours win the cell, with the overlap flagged below.
    if (mode === 'placement') {
      for (const ally of allyPlacements) {
        for (const ship of ally.ships) {
          for (const cell of ship.cells) {
            statuses.set(
              buildKey(cell.x, cell.y),
              ally.confirmed ? 'ally' : 'ally-preview',
            );
          }
        }
      }
    }

    if (mode === 'fleet' || mode === 'placement') {
      for (const ship of myShips) {
        for (const cell of ship.cells) {
          const key = buildKey(cell.x, cell.y);
          const isHit = ship.hits.some((h) => h.x === cell.x && h.y === cell.y);
          const onAlly = mode === 'placement' && allyCells.has(key);
          if (ship.sunk) {
            statuses.set(key, 'ship-sunk');
          } else if (isHit) {
            statuses.set(key, 'ship-hit');
          } else {
            statuses.set(key, onAlly ? 'ship-overlap' : 'ship');
          }
        }
      }
    }

    if (mode === 'combat') {
      for (const rs of sunkShips) {
        if (rs.ownerId === myPlayerId) continue;
        for (const cell of rs.ship.cells) {
          statuses.set(buildKey(cell.x, cell.y), 'ship-sunk');
        }
      }

      // Allies' shots first, so your own overwrite them where they coincide.
      for (const shot of shots) {
        if (shot.playerId === myPlayerId || !teamIds.has(shot.playerId)) continue;
        const key = buildKey(shot.x, shot.y);
        statuses.set(key, shot.results.some((r) => r.hit) ? 'ally-hit' : 'ally-miss');
      }

      for (const shot of shots) {
        if (shot.playerId !== myPlayerId) continue;
        const key = buildKey(shot.x, shot.y);
        const anyHit = shot.results.some((r) => r.hit);
        if (anyHit) {
          statuses.set(key, 'hit');
        } else {
          statuses.set(key, 'miss');
        }
      }
    }

    if (mode === 'fleet') {
      for (const shot of shots) {
        if (teamIds.has(shot.playerId)) continue;
        const hitOnMe = shot.results.some(
          (r) => r.targetPlayerId === myPlayerId && r.hit,
        );
        if (hitOnMe) continue;
        const key = buildKey(shot.x, shot.y);
        if (!statuses.has(key)) {
          statuses.set(key, 'miss');
        }
      }
    }

    if (ghost) {
      const ghostStatus: CellStatus = !ghost.valid
        ? 'ghost-invalid'
        : ghost.warn
          ? 'ghost-warn'
          : 'ghost-valid';
      for (const cell of ghost.cells) {
        const key = buildKey(cell.x, cell.y);
        // Ghost may sit on an ally preview — that's exactly what warn flags.
        if (!statuses.has(key) || statuses.get(key) === 'ally-preview' || statuses.get(key) === 'ally') {
          statuses.set(key, ghostStatus);
        }
      }
    }

    return statuses;
  }, [mode, myShips, allyShips, allyPlacements, allyCells, shots, sunkShips, myPlayerId, teamIds, ghost]);

  const lastShotKey = lastShot ? buildKey(lastShot.x, lastShot.y) : null;

  // Cells the team has already taken. The server rejects a repeat shot at any
  // of them in teams mode, so they must not read as targetable.
  const alreadyFired = useMemo(() => {
    if (mode !== 'combat') return new Set<string>();
    return new Set(
      shots.filter((s) => teamIds.has(s.playerId)).map((s) => buildKey(s.x, s.y)),
    );
  }, [mode, shots, teamIds]);

  // Shrink cells to fit the viewport, but never below --cell-size-min: a
  // 21x21 board on a phone would otherwise collapse to ~16px cells, and a
  // cell too small to tap reliably is worse than one you have to pan to.
  // .board-wrapper scrolls when the floor wins. size + 1 accounts for the
  // header row/column.
  const wrapperStyle = {
    '--cell-size': `max(
      var(--cell-size-min),
      min(var(--cell-size-max), calc(min(94vw, 70vh) / ${size + 1}))
    )`,
  } as React.CSSProperties;

  return (
    <div className="board-wrapper" style={wrapperStyle} onMouseLeave={onMouseLeave}>
      <div
        className="board"
        style={{
          gridTemplateColumns: `auto repeat(${size}, var(--cell-size))`,
          gridTemplateRows: `auto repeat(${size}, var(--cell-size))`,
        }}
      >
        {/* Corner */}
        <div className="board__corner" />

        {/* Column headers (numbers) */}
        {Array.from({ length: size }, (_, i) => (
          <div key={`col-${i}`} className="board__header">
            {i + 1}
          </div>
        ))}

        {/* Rows */}
        {Array.from({ length: size }, (_, row) => {
          const y = row + 1;
          return [
            <div key={`row-${row}`} className="board__header">
              {COL_LETTERS[row]}
            </div>,
            ...Array.from({ length: size }, (_, col) => {
              const x = col + 1;
              const key = buildKey(x, y);
              let status = cellStatuses.get(key) ?? 'empty';

              if (
                mode === 'combat' &&
                status === 'empty' &&
                isMyTurn &&
                !alreadyFired.has(key)
              ) {
                status = 'target';
              }

              // Wins over 'target' so the lined-up cell stands out from the
              // rest of the board.
              if (aimCell && aimCell.x === x && aimCell.y === y) {
                status = 'aim';
              }

              return (
                <Cell
                  key={key}
                  x={x}
                  y={y}
                  status={status}
                  isNew={key === lastShotKey}
                  onClick={onCellClick}
                  onMouseEnter={onCellHover}
                  onContextMenu={onCellRightClick}
                />
              );
            }),
          ];
        })}
      </div>
    </div>
  );
}
