import { Cell, type CellStatus } from './Cell';
import './Board.css';

const COL_LETTERS = 'ABCDEFGHIJKLMNO';

function buildKey(x: number, y: number): string {
  return `${x},${y}`;
}

export { buildKey };

interface BoardGridProps {
  size: number;
  cellStatuses: Map<string, CellStatus>;
  lastShotKey?: string | null;
  onCellClick?: (x: number, y: number) => void;
  onCellHover?: (x: number, y: number) => void;
  onCellRightClick?: (x: number, y: number) => void;
  onMouseLeave?: () => void;
}

export function BoardGrid({
  size,
  cellStatuses,
  lastShotKey,
  onCellClick,
  onCellHover,
  onCellRightClick,
  onMouseLeave,
}: BoardGridProps) {
  return (
    <div className="board-wrapper" onMouseLeave={onMouseLeave}>
      <div
        className="board"
        style={{
          gridTemplateColumns: `auto repeat(${size}, var(--cell-size))`,
          gridTemplateRows: `auto repeat(${size}, var(--cell-size))`,
        }}
      >
        <div className="board__corner" />

        {Array.from({ length: size }, (_, i) => (
          <div key={`col-${i}`} className="board__header">
            {i + 1}
          </div>
        ))}

        {Array.from({ length: size }, (_, row) => {
          const y = row + 1;
          return [
            <div key={`row-${row}`} className="board__header">
              {COL_LETTERS[row]}
            </div>,
            ...Array.from({ length: size }, (_, col) => {
              const x = col + 1;
              const key = buildKey(x, y);
              const status = cellStatuses.get(key) ?? 'empty';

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
