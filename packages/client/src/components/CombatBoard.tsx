import { useMemo } from 'react';
import type { Shot, RevealedShip } from '@battleship/shared';
import type { CellStatus } from './Cell';
import { BoardGrid, buildKey } from './BoardGrid';

interface CombatBoardProps {
  size: number;
  shots: Shot[];
  sunkShips: RevealedShip[];
  myPlayerId: string | null;
  isMyTurn: boolean;
  lastShot?: { x: number; y: number } | null;
  onCellClick?: (x: number, y: number) => void;
}

export function CombatBoard({
  size,
  shots,
  sunkShips,
  myPlayerId,
  isMyTurn,
  lastShot,
  onCellClick,
}: CombatBoardProps) {
  const alreadyFired = useMemo(
    () => new Set(
      shots.filter((s) => s.playerId === myPlayerId).map((s) => buildKey(s.x, s.y)),
    ),
    [shots, myPlayerId],
  );

  const cellStatuses = useMemo(() => {
    const statuses = new Map<string, CellStatus>();

    for (const rs of sunkShips) {
      if (rs.ownerId === myPlayerId) continue;
      for (const cell of rs.ship.cells) {
        statuses.set(buildKey(cell.x, cell.y), 'ship-sunk');
      }
    }

    for (const shot of shots) {
      if (shot.playerId !== myPlayerId) continue;
      const key = buildKey(shot.x, shot.y);
      const anyHit = shot.results.some((r) => r.hit);
      statuses.set(key, anyHit ? 'hit' : 'miss');
    }

    if (isMyTurn) {
      for (let y = 1; y <= size; y++) {
        for (let x = 1; x <= size; x++) {
          const key = buildKey(x, y);
          if (!statuses.has(key) && !alreadyFired.has(key)) {
            statuses.set(key, 'target');
          }
        }
      }
    }

    return statuses;
  }, [shots, sunkShips, myPlayerId, isMyTurn, size, alreadyFired]);

  const lastShotKey = lastShot ? buildKey(lastShot.x, lastShot.y) : null;

  return (
    <BoardGrid
      size={size}
      cellStatuses={cellStatuses}
      lastShotKey={lastShotKey}
      onCellClick={onCellClick}
    />
  );
}
