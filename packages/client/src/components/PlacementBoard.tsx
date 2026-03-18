import { useMemo } from 'react';
import type { Ship, Cell as CellType } from '@battleship/shared';
import type { CellStatus } from './Cell';
import { BoardGrid, buildKey } from './BoardGrid';

interface GhostShip {
  cells: CellType[];
  valid: boolean;
}

interface PlacementBoardProps {
  size: number;
  myShips: Ship[];
  ghost?: GhostShip | null;
  onCellClick?: (x: number, y: number) => void;
  onCellHover?: (x: number, y: number) => void;
  onCellRightClick?: (x: number, y: number) => void;
  onMouseLeave?: () => void;
}

export function PlacementBoard({
  size,
  myShips,
  ghost,
  onCellClick,
  onCellHover,
  onCellRightClick,
  onMouseLeave,
}: PlacementBoardProps) {
  const cellStatuses = useMemo(() => {
    const statuses = new Map<string, CellStatus>();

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

    if (ghost) {
      for (const cell of ghost.cells) {
        const key = buildKey(cell.x, cell.y);
        if (!statuses.has(key)) {
          statuses.set(key, ghost.valid ? 'ghost-valid' : 'ghost-invalid');
        }
      }
    }

    return statuses;
  }, [myShips, ghost]);

  return (
    <BoardGrid
      size={size}
      cellStatuses={cellStatuses}
      onCellClick={onCellClick}
      onCellHover={onCellHover}
      onCellRightClick={onCellRightClick}
      onMouseLeave={onMouseLeave}
    />
  );
}
