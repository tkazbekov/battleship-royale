import { TEAM_NAMES, type PublicPlayerInfo } from '@battleship/shared';
import './PlayerList.css';

interface PlayerListProps {
  players: PublicPlayerInfo[];
  activePlayerId?: string | null;
  myPlayerId?: string | null;
  hostId?: string | null;
  /** Turn sequence, used to number players and mark who fires next. */
  turnOrder?: string[];
  showStats?: boolean;
  showTeams?: boolean;
}

/**
 * Who acts after the current player, skipping anyone already eliminated.
 * With six captains in the rotation "whose turn is next" stops being
 * something you can work out at a glance.
 */
function nextUpId(
  turnOrder: string[],
  players: PublicPlayerInfo[],
  activePlayerId: string | null | undefined,
): string | null {
  if (!turnOrder.length || !activePlayerId) return null;
  const start = turnOrder.indexOf(activePlayerId);
  if (start < 0) return null;

  for (let i = 1; i <= turnOrder.length; i++) {
    const id = turnOrder[(start + i) % turnOrder.length];
    if (players.find((p) => p.id === id)?.alive) return id;
  }
  return null;
}

export function PlayerList({
  players,
  activePlayerId,
  myPlayerId,
  hostId,
  turnOrder = [],
  showStats,
  showTeams,
}: PlayerListProps) {
  const nextId = nextUpId(turnOrder, players, activePlayerId);
  const myTeamId = players.find((p) => p.id === myPlayerId)?.teamId;

  // In combat, list players in firing order rather than join order.
  const ordered = turnOrder.length
    ? [...players].sort((a, b) => turnOrder.indexOf(a.id) - turnOrder.indexOf(b.id))
    : showTeams
      ? [...players].sort((a, b) => (a.teamId ?? '').localeCompare(b.teamId ?? ''))
      : players;

  return (
    <div className="player-list">
      {ordered.map((p) => {
        const isActive = p.id === activePlayerId;
        const isMe = p.id === myPlayerId;
        const turnIndex = turnOrder.indexOf(p.id);
        return (
          <div
            key={p.id}
            className={`player-list__item ${isActive ? 'player-list__item--active' : ''} ${!p.alive ? 'player-list__item--dead' : ''} ${!p.connected ? 'player-list__item--disconnected' : ''} ${p.teamId ? `player-list__item--team-${p.teamId.toLowerCase()}` : ''}`}
          >
            <div className="player-list__name">
              {isActive && <span className="player-list__turn-indicator" />}
              {turnIndex >= 0 && (
                <span className="player-list__order">{turnIndex + 1}</span>
              )}
              {p.teamId && (
                <span
                  className={`player-list__team player-list__team--${p.teamId.toLowerCase()}`}
                  title={TEAM_NAMES[p.teamId]}
                >
                  {p.teamId}
                </span>
              )}
              <span>{p.displayName}</span>
              {isMe && <span className="player-list__you">(you)</span>}
              {p.isBot && <span className="player-list__badge">bot</span>}
              {!isMe && myTeamId && p.teamId === myTeamId && (
                <span className="player-list__you">ally</span>
              )}
              {p.id === hostId && <span className="player-list__badge">host</span>}
            </div>
            {p.id === nextId && p.alive && !isActive && (
              <span className="player-list__status">next up</span>
            )}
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
