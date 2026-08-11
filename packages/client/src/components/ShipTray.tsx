import { SHIP_DEFINITIONS } from '@battleship/shared';
import type { ShipPlacement } from '@battleship/shared';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import './ShipTray.css';

interface ShipTrayProps {
  placedShips: ShipPlacement[];
  selectedShipType: string | null;
  onSelect: (shipType: string) => void;
  orientation: 'horizontal' | 'vertical';
  onToggleOrientation: () => void;
}

export function ShipTray({
  placedShips,
  selectedShipType,
  onSelect,
  orientation,
  onToggleOrientation,
}: ShipTrayProps) {
  const coarse = useCoarsePointer();
  const placedTypes = new Set(placedShips.map((p) => p.type));

  return (
    <div className="ship-tray">
      <div className="ship-tray__header">
        <h3>Your Fleet</h3>
        <button className="btn-secondary btn-small" onClick={onToggleOrientation}>
          {orientation === 'horizontal' ? 'Horizontal' : 'Vertical'}
          {!coarse && ' (Space)'}
        </button>
      </div>
      <div className="ship-tray__list">
        {SHIP_DEFINITIONS.map((def) => {
          const isPlaced = placedTypes.has(def.type);
          const isSelected = selectedShipType === def.type;
          return (
            <button
              key={def.type}
              className={`ship-tray__ship ${isPlaced ? 'ship-tray__ship--placed' : ''} ${isSelected ? 'ship-tray__ship--selected' : ''}`}
              onClick={() => onSelect(def.type)}
            >
              <span className="ship-tray__ship-name">{def.type}</span>
              <div className="ship-tray__ship-preview">
                {Array.from({ length: def.size }, (_, i) => (
                  <div key={i} className="ship-tray__ship-cell" />
                ))}
              </div>
            </button>
          );
        })}
      </div>
      <div className="ship-tray__count">
        {placedShips.length}/{SHIP_DEFINITIONS.length} placed
      </div>
    </div>
  );
}
