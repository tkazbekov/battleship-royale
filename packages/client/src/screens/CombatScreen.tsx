import { useCallback, useMemo } from 'react';
import { useGameStore, selectIsMyTurn } from '../store';
import { emitFireShot } from '../socket';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { CombatBoard } from '../components/CombatBoard';
import { FleetBoard } from '../components/FleetBoard';
import { PlayerList } from '../components/PlayerList';
import { Timer } from '../components/Timer';
import './CombatScreen.css';

export function CombatScreen() {
  const boardSize = useGameStore((s) => s.boardSize);
  const myShips = useGameStore((s) => s.myShips);
  const players = useGameStore((s) => s.players);
  const shots = useGameStore((s) => s.shots);
  const sunkShips = useGameStore((s) => s.sunkShips);
  const activePlayerId = useGameStore((s) => s.activePlayerId);
  const isMyTurn = useGameStore(selectIsMyTurn);
  const myPlayerId = useGameStore((s) => s.myPlayerId);
  const turnNumber = useGameStore((s) => s.turnNumber);
  const turnEndsAt = useGameStore((s) => s.turnEndsAt);
  const viewMode = useGameStore((s) => s.viewMode);
  const toggleViewMode = useGameStore((s) => s.toggleViewMode);
  const lastShotResult = useGameStore((s) => s.lastShotResult);

  const activePlayerName = useMemo(() => {
    const p = players.find((p) => p.id === activePlayerId);
    return p?.displayName ?? '...';
  }, [players, activePlayerId]);

  const handleFireShot = useCallback(
    (x: number, y: number) => {
      if (!isMyTurn || viewMode !== 'combat') return;
      const alreadyFired = shots.some(
        (s) => s.playerId === myPlayerId && s.x === x && s.y === y,
      );
      if (alreadyFired) return;
      emitFireShot(x, y);
    },
    [isMyTurn, viewMode, shots, myPlayerId],
  );

  useKeyboardShortcut('Space', toggleViewMode);

  const lastShot = lastShotResult ? { x: lastShotResult.x, y: lastShotResult.y } : null;

  return (
    <div className="combat animate-in">
      <div className="combat__header">
        <div className="combat__turn-info">
          <h2>Turn {turnNumber}</h2>
          <span className={`combat__whose-turn ${isMyTurn ? 'combat__whose-turn--mine' : ''}`}>
            {isMyTurn ? 'Your turn — fire!' : `${activePlayerName}'s turn`}
          </span>
        </div>
        <div className="combat__header-right">
          <button
            className={`btn-secondary btn-small ${viewMode === 'fleet' ? 'combat__view-btn--active' : ''}`}
            onClick={toggleViewMode}
          >
            {viewMode === 'combat' ? 'Fleet View' : 'Combat View'} (Space)
          </button>
          <Timer endsAt={turnEndsAt} label="Time" />
        </div>
      </div>
      <div className="combat__body">
        <div className="combat__board-area">
          {viewMode === 'combat' ? (
            <>
              <CombatBoard
                size={boardSize}
                shots={shots}
                sunkShips={sunkShips}
                myPlayerId={myPlayerId}
                isMyTurn={isMyTurn}
                lastShot={lastShot}
                onCellClick={handleFireShot}
              />
              {lastShotResult && (
                <div className="combat__last-result animate-in">
                  {lastShotResult.results.some((r) => r.hit)
                    ? lastShotResult.results.some((r) => r.sunk)
                      ? 'Ship sunk!'
                      : 'Hit!'
                    : 'Miss'}
                </div>
              )}
            </>
          ) : (
            <>
              <h3 className="combat__view-label">Your Fleet</h3>
              <FleetBoard
                size={boardSize}
                myShips={myShips}
                shots={shots}
                myPlayerId={myPlayerId}
              />
            </>
          )}
        </div>
        <div className="combat__sidebar">
          <h3>Players</h3>
          <PlayerList
            players={players}
            activePlayerId={activePlayerId}
            myPlayerId={myPlayerId}
            showStats
          />
        </div>
      </div>
    </div>
  );
}
