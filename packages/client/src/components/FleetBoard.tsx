import { useMemo } from 'react';
import type { Ship, Shot } from '@battleship/shared';
import type { CellStatus } from './Cell';
import { BoardGrid, buildKey } from './BoardGrid';

interface FleetBoardProps {
  size: number;
  myShips: Ship[];
  shots: Shot[];
  myPlayerId: string | null;
}

export function FleetBoard({
  size,
  myShips,
  shots,
  myPlayerId,
}: FleetBoardProps) {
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

    for (const shot of shots) {
      if (shot.playerId === myPlayerId) continue;
      const hitOnMe = shot.results.some(
        (r) => r.targetPlayerId === myPlayerId && r.hit,
      );
      if (hitOnMe) continue;
      const key = buildKey(shot.x, shot.y);
      if (!statuses.has(key)) {
        statuses.set(key, 'miss');
      }
    }

    return statuses;
  }, [myShips, shots, myPlayerId]);

  return (
    <BoardGrid
      size={size}
      cellStatuses={cellStatuses}
    />
  );
}
