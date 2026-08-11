import { memo } from 'react';
import './Cell.css';

export type CellStatus =
  | 'empty'
  | 'ship'
  | 'ship-hit'
  | 'ship-sunk'
  | 'hit'
  | 'miss'
  // Teams mode: a teammate's ship, or a shot a teammate already took.
  | 'ally'
  | 'ally-hit'
  | 'ally-sunk'
  | 'ally-miss'
  // Placement: a teammate still arranging, and your ship sitting on top of one.
  | 'ally-preview'
  | 'ship-overlap'
  | 'ghost-valid'
  | 'ghost-invalid'
  | 'ghost-warn'
  | 'target'
  /** Touch: lined up, awaiting a confirming second tap. */
  | 'aim';

interface CellProps {
  x: number;
  y: number;
  status: CellStatus;
  isNew?: boolean;
  onClick?: (x: number, y: number) => void;
  onMouseEnter?: (x: number, y: number) => void;
  onContextMenu?: (x: number, y: number) => void;
}

export const Cell = memo(function Cell({
  x,
  y,
  status,
  isNew,
  onClick,
  onMouseEnter,
  onContextMenu,
}: CellProps) {
  return (
    <div
      className={`cell cell--${status} ${isNew ? 'cell--new' : ''}`}
      onClick={() => onClick?.(x, y)}
      onMouseEnter={() => onMouseEnter?.(x, y)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu?.(x, y);
      }}
      data-x={x}
      data-y={y}
    >
      {status === 'hit' && <span className="cell__marker">X</span>}
      {status === 'ally-hit' && <span className="cell__marker">X</span>}
      {status === 'miss' && <span className="cell__marker cell__marker--miss" />}
      {status === 'ally-miss' && <span className="cell__marker cell__marker--miss" />}
    </div>
  );
});
