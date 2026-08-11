import { useMemo } from 'react';
import { TEAM_NAMES } from '@battleship/shared';
import { useGameStore } from '../store';
import { emitLeaveMatch, emitVoteRematch } from '../socket';
import { Timer } from '../components/Timer';
import './GameOverScreen.css';

export function GameOverScreen() {
  const gameOverResult = useGameStore((s) => s.gameOverResult);
  const players = useGameStore((s) => s.players);
  const myPlayerId = useGameStore((s) => s.myPlayerId);
  const rematch = useGameStore((s) => s.rematch);

  const winner = useMemo(() => {
    if (!gameOverResult) return null;
    return players.find((p) => p.id === gameOverResult.winnerId) ?? null;
  }, [gameOverResult, players]);

  // In teams mode the whole surviving side wins, not just the top-ranked
  // captain on it.
  const isWinner = Boolean(
    myPlayerId && gameOverResult?.winners.includes(myPlayerId),
  );

  const winnerLine = useMemo(() => {
    if (!gameOverResult) return '';
    if (gameOverResult.winnerTeamId) {
      const names = gameOverResult.winners
        .map((id) => players.find((p) => p.id === id)?.displayName)
        .filter(Boolean)
        .join(' & ');
      return `${TEAM_NAMES[gameOverResult.winnerTeamId]} wins${names ? ` — ${names}` : ''}`;
    }
    return `${winner?.displayName ?? 'Unknown'} wins`;
  }, [gameOverResult, players, winner]);

  const handleReturn = () => {
    emitLeaveMatch();
  };

  if (!gameOverResult) return null;

  return (
    <div className="gameover animate-in">
      <div className="gameover__card">
        <div className={`gameover__banner ${isWinner ? 'gameover__banner--win' : 'gameover__banner--lose'}`}>
          <h1>
            {gameOverResult.reason === 'time_limit'
              ? isWinner
                ? 'Time — you held the lead!'
                : 'Time!'
              : isWinner
                ? 'Victory!'
                : 'Defeat'}
          </h1>
          <p className="gameover__winner-name">{winnerLine}</p>
          {gameOverResult.reason === 'time_limit' && (
            <p className="lobby__hint">The clock ran out — most hits took it.</p>
          )}
        </div>

        <div className="gameover__rankings">
          <h3>Final Rankings</h3>
          <table className="gameover__table">
            <thead>
              <tr>
                <th>#</th>
                <th>Player</th>
                {gameOverResult.winnerTeamId && <th>Fleet</th>}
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
                  {gameOverResult.winnerTeamId && (
                    <td>{r.teamId ? TEAM_NAMES[r.teamId] : '—'}</td>
                  )}
                  <td>{r.hits}</td>
                  <td>{r.misses}</td>
                  <td>{(r.accuracy * 100).toFixed(0)}%</td>
                  <td>{r.shipsRemaining}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {rematch && !rematch.cancelled ? (
          <div className="gameover__rematch">
            {rematch.myVote === null ? (
              <>
                <p className="gameover__rematch-prompt">
                  Rematch? <Timer endsAt={rematch.endsAt} label="" />
                </p>
                <div className="gameover__rematch-actions">
                  <button className="btn-primary" onClick={() => emitVoteRematch(true)}>
                    Run it back
                  </button>
                  <button className="btn-secondary" onClick={handleReturn}>
                    Return to Lobby
                  </button>
                </div>
              </>
            ) : (
              <p className="gameover__rematch-prompt">
                {rematch.myVote ? 'Waiting for the others…' : 'Leaving after this one.'}
              </p>
            )}
            <p className="lobby__hint">
              {rematch.votesFor} in · {rematch.votesAgainst} out · {rematch.votesRemaining}{' '}
              undecided
            </p>
          </div>
        ) : (
          <>
            {rematch?.cancelled && (
              <p className="lobby__hint">Not enough captains for a rematch.</p>
            )}
            <button className="btn-primary" onClick={handleReturn}>
              Return to Lobby
            </button>
          </>
        )}
      </div>
    </div>
  );
}
