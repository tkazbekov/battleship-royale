import { useState, useCallback, useMemo, useEffect } from 'react';
import { SHIP_DEFINITIONS } from '@battleship/shared';
import type { Cell as CellType, ShipPlacement, Ship } from '@battleship/shared';
import { useGameStore } from '../store';
import { emitPlaceShips, emitPlacementPreview, cancelPlacementPreview } from '../socket';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import { resolveTap } from '../tap';
import { Board } from '../components/Board';
import { ShipTray } from '../components/ShipTray';
import { Timer } from '../components/Timer';
import './PlacementScreen.css';

const SHIP_DEF_MAP = new Map(SHIP_DEFINITIONS.map((d) => [d.type, d]));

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
    const def = SHIP_DEF_MAP.get(p.type);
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
    const def = SHIP_DEF_MAP.get(p.type)!;
    return {
      type: p.type,
      cells: computeShipCells(p.origin, def.size, p.direction),
      hits: [],
      sunk: false,
    };
  });
}

function findPlacementAtCell(
  placements: ShipPlacement[],
  x: number,
  y: number,
): ShipPlacement | undefined {
  return placements.find((p) => {
    const def = SHIP_DEF_MAP.get(p.type)!;
    const cells = computeShipCells(p.origin, def.size, p.direction);
    return cells.some((c) => c.x === x && c.y === y);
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
  const mode = useGameStore((s) => s.mode);
  const allyPlacements = useGameStore((s) => s.allyPlacements);

  const [hoverCell, setHoverCell] = useState<CellType | null>(null);
  const coarse = useCoarsePointer();

  const allyCells = useMemo(() => {
    const keys = new Set<string>();
    if (mode !== 'teams') return keys;
    for (const ally of allyPlacements) {
      for (const ship of ally.ships) {
        for (const c of ship.cells) keys.add(`${c.x},${c.y}`);
      }
    }
    return keys;
  }, [mode, allyPlacements]);

  // Stream the working fleet to teammates so they can place around it. The
  // emitter throttles; this only has to fire on every change.
  useEffect(() => {
    if (mode !== 'teams' || placementReady) return;
    emitPlacementPreview(placedShips);
  }, [mode, placementReady, placedShips]);

  useEffect(() => cancelPlacementPreview, []);

  const selectedDef = selectedShipType
    ? SHIP_DEF_MAP.get(selectedShipType) ?? null
    : null;

  const ghost = useMemo(() => {
    if (!selectedDef || !hoverCell) return null;
    const cells = computeShipCells(hoverCell, selectedDef.size, orientation);
    const inBounds = isWithinBounds(cells, boardSize);
    const otherPlacements = placedShips.filter((p) => p.type !== selectedShipType);
    const overlaps = overlapsOwnShips(cells, otherPlacements);
    // Landing on a teammate is legal — flagged, never blocked.
    const warn = cells.some((c) => allyCells.has(`${c.x},${c.y}`));
    return { cells, valid: inBounds && !overlaps, warn };
  }, [selectedDef, hoverCell, orientation, boardSize, placedShips, selectedShipType, allyCells]);

  const myShips = useMemo(() => placementsToShips(placedShips), [placedShips]);

  const overlapCount = useMemo(
    () =>
      myShips.reduce(
        (n, ship) => n + ship.cells.filter((c) => allyCells.has(`${c.x},${c.y}`)).length,
        0,
      ),
    [myShips, allyCells],
  );

  const handleCellClick = useCallback(
    (x: number, y: number) => {
      if (placementReady) return;

      const clickedPlacement = findPlacementAtCell(placedShips, x, y);
      if (clickedPlacement && !selectedShipType) {
        // Removal stays one tap: it's recoverable, and the tray does it too.
        removePlacedShip(clickedPlacement.type);
        return;
      }

      if (!selectedDef) return;

      // Touch has no hover, so the first tap stands in for it — it aims and
      // shows the ghost, and only a second tap on the same cell commits.
      if (resolveTap(coarse, hoverCell, { x, y }) === 'aim') {
        setHoverCell({ x, y });
        return;
      }

      if (!ghost?.valid) return;

      addPlacedShip({
        type: selectedDef.type,
        origin: { x, y },
        direction: orientation,
      });
      setHoverCell(null);
    },
    [placementReady, placedShips, selectedShipType, selectedDef, ghost, orientation, addPlacedShip, removePlacedShip, coarse, hoverCell],
  );

  const handleCellHover = useCallback(
    (x: number, y: number) => {
      // Ignore synthetic hover from a tap; on touch the aim is driven by
      // handleCellClick, and letting hover through would place on first tap.
      if (coarse) return;
      setHoverCell({ x, y });
    },
    [coarse],
  );

  const handleMouseLeave = useCallback(() => {
    if (coarse) return;
    setHoverCell(null);
  }, [coarse]);

  const handleRightClick = useCallback(
    (x: number, y: number) => {
      if (placementReady) return;
      const clickedPlacement = findPlacementAtCell(placedShips, x, y);
      if (clickedPlacement) {
        removePlacedShip(clickedPlacement.type);
      }
    },
    [placementReady, placedShips, removePlacedShip],
  );

  useKeyboardShortcut('Space', toggleOrientation);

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
          allyPlacements={allyPlacements}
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
          {overlapCount > 0 && (
            <p className="placement__warning">
              {overlapCount} cell{overlapCount === 1 ? '' : 's'} overlap your ally — one
              enemy shot would hit you both.
            </p>
          )}
          <p className="placement__hint">
            {coarse
              ? 'Pick a ship, tap the board to aim, tap again to place. Tap a placed ship to remove it.'
              : 'Click a ship, then click the board to place. Right-click to remove. Space to rotate.'}
            {mode === 'teams' && ' Your ally shows dashed as they place.'}
          </p>
        </div>
      </div>
    </div>
  );
}
