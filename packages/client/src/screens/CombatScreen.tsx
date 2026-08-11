import { useCallback, useMemo, useState } from 'react';
import { useGameStore } from '../store';
import { emitFireShot } from '../socket';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import { resolveTap } from '../tap';
import { Board, COL_LETTERS } from '../components/Board';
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
  const isMyTurn = useGameStore((s) => s.isMyTurn);
  const myPlayerId = useGameStore((s) => s.myPlayerId);
  const turnNumber = useGameStore((s) => s.turnNumber);
  const turnEndsAt = useGameStore((s) => s.turnEndsAt);
  const matchEndsAt = useGameStore((s) => s.matchEndsAt);
  const viewMode = useGameStore((s) => s.viewMode);
  const toggleViewMode = useGameStore((s) => s.toggleViewMode);
  const lastShotResult = useGameStore((s) => s.lastShotResult);
  const turnOrder = useGameStore((s) => s.turnOrder);
  const isSpectator = useGameStore((s) => s.isSpectator);
  const tournament = useGameStore((s) => s.tournament);
  const matchId = useGameStore((s) => s.matchId);
  const stopSpectating = useGameStore((s) => s.stopSpectating);
  // Watching another group's match rather than sitting out your own.
  const watchingOther = Boolean(tournament) && matchId !== tournament?.myMatchId;
  const mode = useGameStore((s) => s.mode);
  const allyShips = useGameStore((s) => s.allyShips);
  const allyIds = useGameStore((s) => s.allyIds);

  const survivors = useMemo(() => players.filter((p) => p.alive).length, [players]);

  const coarse = useCoarsePointer();
  // Tagged with the turn it was taken on, so an aim can't outlive that turn
  // and have a later tap fire at a cell chosen several turns ago. Derived
  // rather than cleared in an effect — there's no state to get out of sync.
  const [aim, setAim] = useState<{ x: number; y: number; turn: number } | null>(null);

  const aimCell = useMemo(
    () =>
      aim && aim.turn === turnNumber && isMyTurn && !isSpectator && viewMode === 'combat'
        ? { x: aim.x, y: aim.y }
        : null,
    [aim, turnNumber, isMyTurn, isSpectator, viewMode],
  );

  const activePlayerName = useMemo(() => {
    const p = players.find((p) => p.id === activePlayerId);
    return p?.displayName ?? '...';
  }, [players, activePlayerId]);

  const handleFireShot = useCallback(
    (x: number, y: number) => {
      if (!isMyTurn || viewMode !== 'combat') return;
      if (isSpectator) return;
      // The team shares one shot map, so an ally's shot blocks this cell too.
      const teamIds = new Set([myPlayerId, ...allyIds]);
      const alreadyFired = shots.some(
        (s) => teamIds.has(s.playerId) && s.x === x && s.y === y,
      );
      if (alreadyFired) return;

      if (resolveTap(coarse, aimCell, { x, y }) === 'aim') {
        setAim({ x, y, turn: turnNumber });
        return;
      }

      setAim(null);
      emitFireShot(x, y);
    },
    [isMyTurn, viewMode, shots, myPlayerId, allyIds, isSpectator, coarse, aimCell, turnNumber],
  );

  useKeyboardShortcut('Space', toggleViewMode);

  const lastShot = lastShotResult ? { x: lastShotResult.x, y: lastShotResult.y } : null;

  return (
    <div className="combat animate-in">
      {isSpectator && (
        <div className="combat__spectator-banner">
          {watchingOther ? 'Watching another group.' : 'Eliminated — spectating.'} {survivors}{' '}
          captain{survivors === 1 ? '' : 's'} still afloat.
          {watchingOther && (
            <button className="btn-secondary btn-small" onClick={stopSpectating}>
              Back to bracket
            </button>
          )}
        </div>
      )}
      <div className="combat__header">
        <div className="combat__turn-info">
          <h2>Turn {turnNumber}</h2>
          <span className={`combat__whose-turn ${isMyTurn ? 'combat__whose-turn--mine' : ''}`}>
            {isSpectator
              ? `${activePlayerName}'s turn`
              : isMyTurn
                ? 'Your turn — fire!'
                : `${activePlayerName}'s turn`}
          </span>
        </div>
        <div className="combat__header-right">
          <button
            className={`btn-secondary btn-small ${viewMode === 'fleet' ? 'combat__view-btn--active' : ''}`}
            onClick={toggleViewMode}
          >
            {viewMode === 'combat' ? 'Fleet View' : 'Combat View'}
            {!coarse && ' (Space)'}
          </button>
          <Timer endsAt={turnEndsAt} label="Turn" />
          {matchEndsAt && <Timer endsAt={matchEndsAt} label="Match" warn={30} />}
        </div>
      </div>
      <div className="combat__body">
        <div className="combat__board-area">
          {viewMode === 'combat' ? (
            <>
              <Board
                size={boardSize}
                mode="combat"
                shots={shots}
                sunkShips={sunkShips}
                myPlayerId={myPlayerId}
                allyIds={allyIds}
                isMyTurn={isMyTurn && !isSpectator}
                lastShot={lastShot}
                aimCell={aimCell}
                onCellClick={handleFireShot}
              />
              {aimCell && (
                <div className="combat__aim animate-in">
                  Target {COL_LETTERS[aimCell.y - 1]}
                  {aimCell.x} — tap again to fire
                </div>
              )}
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
              <h3 className="combat__view-label">
                {mode === 'teams' ? 'Your Fleet & Allies' : 'Your Fleet'}
              </h3>
              <Board
                size={boardSize}
                mode="fleet"
                myShips={myShips}
                allyShips={allyShips}
                allyIds={allyIds}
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
            turnOrder={turnOrder}
            showTeams={mode === 'teams'}
            showStats
          />
        </div>
      </div>
    </div>
  );
}
