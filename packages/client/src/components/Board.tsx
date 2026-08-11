import { useMemo } from 'react';
import { Cell, type CellStatus } from './Cell';
import type { Ship, Shot, RevealedShip, Cell as CellType } from '@battleship/shared';
import './Board.css';

export type BoardMode = 'placement' | 'combat' | 'fleet';

interface GhostShip {
  cells: CellType[];
  valid: boolean;
}

interface BoardProps {
  size: number;
  mode: BoardMode;
  myShips?: Ship[];
  /** Teammates' fleets, shown alongside your own in teams mode. */
  allyShips?: RevealedShip[];
  /** Teammate ids, so their shots read as the team's on the combat board. */
  allyIds?: string[];
  shots?: Shot[];
  sunkShips?: RevealedShip[];
  myPlayerId?: string | null;
  ghost?: GhostShip | null;
  isMyTurn?: boolean;
  lastShot?: { x: number; y: number } | null;
  onCellClick?: (x: number, y: number) => void;
  onCellHover?: (x: number, y: number) => void;
  onCellRightClick?: (x: number, y: number) => void;
  onMouseLeave?: () => void;
}

function buildKey(x: number, y: number): string {
  return `${x},${y}`;
}

const COL_LETTERS = 'ABCDEFGHIJKLMNO';

export function Board({
  size,
  mode,
  myShips = [],
  allyShips = [],
  allyIds = [],
  shots = [],
  sunkShips = [],
  myPlayerId,
  ghost,
  isMyTurn,
  lastShot,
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

    if (mode === 'fleet' || mode === 'placement') {
      for (const ship of myShips) {
        for (const cell of ship.cells) {
          const key = buildKey(cell.x, cell.y);
          const isHit = ship.hits.some((h) => h.x === cell.x && h.y === cell.y);
          if (ship.sunk) {
            statuses.set(key, 'ship-sunk');
          } else if (isHit) {
            statuses.set(key, 'ship-hit');
          } else {
            statuses.set(key, 'ship');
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
      for (const cell of ghost.cells) {
        const key = buildKey(cell.x, cell.y);
        if (!statuses.has(key)) {
          statuses.set(key, ghost.valid ? 'ghost-valid' : 'ghost-invalid');
        }
      }
    }

    return statuses;
  }, [mode, myShips, allyShips, shots, sunkShips, myPlayerId, teamIds, ghost]);

  const lastShotKey = lastShot ? buildKey(lastShot.x, lastShot.y) : null;

  // Cells the team has already taken. The server rejects a repeat shot at any
  // of them in teams mode, so they must not read as targetable.
  const alreadyFired = useMemo(() => {
    if (mode !== 'combat') return new Set<string>();
    return new Set(
      shots.filter((s) => teamIds.has(s.playerId)).map((s) => buildKey(s.x, s.y)),
    );
  }, [mode, shots, teamIds]);

  // A 15x15 board at the full 42px cell overflows the viewport, so cap the
  // cell size to whatever fits. size + 1 accounts for the header row/column.
  const wrapperStyle = {
    '--cell-size': `min(var(--cell-size-max), calc(min(92vw, 62vh) / ${size + 1}))`,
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
