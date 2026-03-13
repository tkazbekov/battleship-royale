import type { PublicPlayerInfo } from '@battleship/shared';
import './PlayerList.css';

interface PlayerListProps {
  players: PublicPlayerInfo[];
  activePlayerId?: string | null;
  myPlayerId?: string | null;
  showStats?: boolean;
}

export function PlayerList({
  players,
  activePlayerId,
  myPlayerId,
  showStats,
}: PlayerListProps) {
  return (
    <div className="player-list">
      {players.map((p) => {
        const isActive = p.id === activePlayerId;
        const isMe = p.id === myPlayerId;
        return (
          <div
            key={p.id}
            className={`player-list__item ${isActive ? 'player-list__item--active' : ''} ${!p.alive ? 'player-list__item--dead' : ''} ${!p.connected ? 'player-list__item--disconnected' : ''}`}
          >
            <div className="player-list__name">
              {isActive && <span className="player-list__turn-indicator" />}
              <span>{p.displayName}</span>
              {isMe && <span className="player-list__you">(you)</span>}
            </div>
            {!p.connected && p.alive && (
              <span className="player-list__status">disconnected</span>
            )}
            {!p.alive && (
              <span className="player-list__status player-list__status--eliminated">
                eliminated
              </span>
            )}
            {showStats && p.alive && (
              <div className="player-list__stats">
                <span title="Hits">{p.hits}H</span>
                <span title="Misses">{p.misses}M</span>
                <span title="Ships remaining">{p.shipsRemaining} ships</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
