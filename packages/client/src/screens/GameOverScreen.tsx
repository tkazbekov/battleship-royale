import { useMemo } from 'react';
import { useGameStore } from '../store';
import { emitLeaveMatch } from '../socket';
import './GameOverScreen.css';

export function GameOverScreen() {
  const gameOverResult = useGameStore((s) => s.gameOverResult);
  const players = useGameStore((s) => s.players);
  const myPlayerId = useGameStore((s) => s.myPlayerId);
  const returnToLobby = useGameStore((s) => s.returnToLobby);

  const winner = useMemo(() => {
    if (!gameOverResult) return null;
    return players.find((p) => p.id === gameOverResult.winnerId) ?? null;
  }, [gameOverResult, players]);

  const isWinner = gameOverResult?.winnerId === myPlayerId;

  const handleReturn = () => {
    emitLeaveMatch();
    returnToLobby();
  };

  if (!gameOverResult) return null;

  return (
    <div className="gameover animate-in">
      <div className="gameover__card">
        <div className={`gameover__banner ${isWinner ? 'gameover__banner--win' : 'gameover__banner--lose'}`}>
          <h1>{isWinner ? 'Victory!' : 'Defeat'}</h1>
          <p className="gameover__winner-name">
            {winner?.displayName ?? 'Unknown'} wins
          </p>
        </div>

        <div className="gameover__rankings">
          <h3>Final Rankings</h3>
          <table className="gameover__table">
            <thead>
              <tr>
                <th>#</th>
                <th>Player</th>
                <th>Hits</th>
                <th>Misses</th>
                <th>Accuracy</th>
                <th>Ships</th>
              </tr>
            </thead>
            <tbody>
              {gameOverResult.rankings.map((r, i) => (
                <tr
                  key={r.playerId}
                  className={`${r.playerId === myPlayerId ? 'gameover__row--me' : ''} ${r.eliminated ? 'gameover__row--eliminated' : ''}`}
                >
                  <td className="gameover__rank">{i + 1}</td>
                  <td className="gameover__name">
                    {r.displayName}
                    {r.playerId === myPlayerId && (
                      <span className="gameover__you"> (you)</span>
                    )}
                  </td>
                  <td>{r.hits}</td>
                  <td>{r.misses}</td>
                  <td>{(r.accuracy * 100).toFixed(0)}%</td>
                  <td>{r.shipsRemaining}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <button className="btn-primary" onClick={handleReturn}>
          Return to Lobby
        </button>
      </div>
    </div>
  );
}
