import { useState, useCallback, useEffect, useMemo } from 'react';
import { SHIP_DEFINITIONS } from '@battleship/shared';
import type { Cell as CellType, ShipPlacement, Ship } from '@battleship/shared';
import { useGameStore } from '../store';
import { emitPlaceShips } from '../socket';
import { Board } from '../components/Board';
import { ShipTray } from '../components/ShipTray';
import { Timer } from '../components/Timer';
import './PlacementScreen.css';

function computeShipCells(
  origin: CellType,
  size: number,
  direction: 'horizontal' | 'vertical',
): CellType[] {
  const cells: CellType[] = [];
  for (let i = 0; i < size; i++) {
    cells.push({
      x: origin.x + (direction === 'horizontal' ? i : 0),
      y: origin.y + (direction === 'vertical' ? i : 0),
    });
  }
  return cells;
}

function isWithinBounds(cells: CellType[], boardSize: number): boolean {
  return cells.every((c) => c.x >= 1 && c.x <= boardSize && c.y >= 1 && c.y <= boardSize);
}

function overlapsOwnShips(cells: CellType[], placed: ShipPlacement[]): boolean {
  const occupied = new Set<string>();
  for (const p of placed) {
    const def = SHIP_DEFINITIONS.find((d) => d.type === p.type);
    if (!def) continue;
    const pCells = computeShipCells(p.origin, def.size, p.direction);
    for (const c of pCells) {
      occupied.add(`${c.x},${c.y}`);
    }
  }
  return cells.some((c) => occupied.has(`${c.x},${c.y}`));
}

function placementsToShips(placements: ShipPlacement[]): Ship[] {
  return placements.map((p) => {
    const def = SHIP_DEFINITIONS.find((d) => d.type === p.type)!;
    return {
      type: p.type,
      cells: computeShipCells(p.origin, def.size, p.direction),
      hits: [],
      sunk: false,
    };
  });
}

export function PlacementScreen() {
  const boardSize = useGameStore((s) => s.boardSize);
  const placedShips = useGameStore((s) => s.placedShips);
  const selectedShipType = useGameStore((s) => s.selectedShipType);
  const orientation = useGameStore((s) => s.orientation);
  const placementReady = useGameStore((s) => s.placementReady);
  const placementEndsAt = useGameStore((s) => s.placementEndsAt);
  const selectShip = useGameStore((s) => s.selectShip);
  const toggleOrientation = useGameStore((s) => s.toggleOrientation);
  const addPlacedShip = useGameStore((s) => s.addPlacedShip);
  const removePlacedShip = useGameStore((s) => s.removePlacedShip);

  const [hoverCell, setHoverCell] = useState<CellType | null>(null);

  const selectedDef = selectedShipType
    ? SHIP_DEFINITIONS.find((d) => d.type === selectedShipType) ?? null
    : null;

  const ghost = useMemo(() => {
    if (!selectedDef || !hoverCell) return null;
    const cells = computeShipCells(hoverCell, selectedDef.size, orientation);
    const inBounds = isWithinBounds(cells, boardSize);
    const otherPlacements = placedShips.filter((p) => p.type !== selectedShipType);
    const overlaps = overlapsOwnShips(cells, otherPlacements);
    return { cells, valid: inBounds && !overlaps };
  }, [selectedDef, hoverCell, orientation, boardSize, placedShips, selectedShipType]);

  const myShips = useMemo(() => placementsToShips(placedShips), [placedShips]);

  const handleCellClick = useCallback(
    (x: number, y: number) => {
      if (placementReady) return;

      const clickedPlacement = placedShips.find((p) => {
        const def = SHIP_DEFINITIONS.find((d) => d.type === p.type)!;
        const cells = computeShipCells(p.origin, def.size, p.direction);
        return cells.some((c) => c.x === x && c.y === y);
      });
      if (clickedPlacement && !selectedShipType) {
        removePlacedShip(clickedPlacement.type);
        return;
      }

      if (!selectedDef || !ghost?.valid) return;

      addPlacedShip({
        type: selectedDef.type,
        origin: { x, y },
        direction: orientation,
      });
    },
    [placementReady, placedShips, selectedShipType, selectedDef, ghost, orientation, addPlacedShip, removePlacedShip],
  );

  const handleCellHover = useCallback((x: number, y: number) => {
    setHoverCell({ x, y });
  }, []);

  const handleMouseLeave = useCallback(() => {
    setHoverCell(null);
  }, []);

  const handleRightClick = useCallback(
    (x: number, y: number) => {
      if (placementReady) return;
      const clickedPlacement = placedShips.find((p) => {
        const def = SHIP_DEFINITIONS.find((d) => d.type === p.type)!;
        const cells = computeShipCells(p.origin, def.size, p.direction);
        return cells.some((c) => c.x === x && c.y === y);
      });
      if (clickedPlacement) {
        removePlacedShip(clickedPlacement.type);
      }
    },
    [placementReady, placedShips, removePlacedShip],
  );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        toggleOrientation();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [toggleOrientation]);

  const handleSelectShip = (type: string) => {
    if (placementReady) return;
    const placed = placedShips.find((p) => p.type === type);
    if (placed) {
      removePlacedShip(type);
    } else {
      selectShip(selectedShipType === type ? null : type);
    }
  };

  const allPlaced = placedShips.length === SHIP_DEFINITIONS.length;

  const handleReady = () => {
    if (!allPlaced) return;
    emitPlaceShips(placedShips);
  };

  return (
    <div className="placement animate-in">
      <div className="placement__header">
        <h2>Place Your Ships</h2>
        <Timer endsAt={placementEndsAt} label="Time" warn={10} />
      </div>
      <div className="placement__body">
        <Board
          size={boardSize}
          mode="placement"
          myShips={myShips}
          ghost={ghost}
          onCellClick={handleCellClick}
          onCellHover={handleCellHover}
          onCellRightClick={handleRightClick}
          onMouseLeave={handleMouseLeave}
        />
        <div className="placement__sidebar">
          <ShipTray
            placedShips={placedShips}
            selectedShipType={selectedShipType}
            onSelect={handleSelectShip}
            orientation={orientation}
            onToggleOrientation={toggleOrientation}
          />
          <button
            className="btn-primary"
            onClick={handleReady}
            disabled={!allPlaced || placementReady}
          >
            {placementReady ? 'Waiting for others...' : allPlaced ? 'Ready!' : 'Place all ships first'}
          </button>
          <p className="placement__hint">
            Click a ship, then click the board to place. Right-click to remove. Space to rotate.
          </p>
        </div>
      </div>
    </div>
  );
}
