import type {
  MatchState,
  PlayerState,
  PlayerView,
  PublicPlayerInfo,
  RevealedShip,
} from '@battleship/shared';

const matches = new Map<string, MatchState>();

export function getMatch(matchId: string): MatchState | undefined {
  return matches.get(matchId);
}

export function setMatch(matchId: string, state: MatchState): void {
  matches.set(matchId, state);
}

export function deleteMatch(matchId: string): void {
  matches.delete(matchId);
}

export function getMatchIds(): string[] {
  return [...matches.keys()];
}

export function mutateMatch(matchId: string, fn: (match: MatchState) => void): MatchState | undefined {
  const match = matches.get(matchId);
  if (!match) return undefined;
  fn(match);
  return match;
}

export function mutatePlayer(
  matchId: string,
  playerId: string,
  fn: (player: PlayerState) => void,
): PlayerState | undefined {
  const match = matches.get(matchId);
  if (!match) return undefined;
  const player = match.players.get(playerId);
  if (!player) return undefined;
  fn(player);
  return player;
}

export function toPublicPlayerInfo(p: PlayerState): PublicPlayerInfo {
  return {
    id: p.id,
    displayName: p.displayName,
    alive: p.alive,
    hits: p.hits,
    misses: p.misses,
    shipsRemaining: p.ships.filter((s) => !s.sunk).length,
    connected: p.connected,
  };
}

export function getPlayerView(matchId: string, playerId: string): PlayerView | null {
  const match = matches.get(matchId);
  if (!match) return null;

  const player = match.players.get(playerId);
  if (!player) return null;

  const players: PublicPlayerInfo[] = [...match.players.values()].map(toPublicPlayerInfo);

  const sunkShips: RevealedShip[] = [];
  for (const [ownerId, p] of match.players) {
    for (const ship of p.ships) {
      if (ship.sunk) {
        sunkShips.push({ ownerId, ship });
      }
    }
  }

  const activePlayerId = match.turnOrder[match.activeTurnIndex] ?? '';

  let turnEndsAt: number | undefined;
  if (match.phase === 'combat' && match.turnStartedAt) {
    turnEndsAt = match.turnStartedAt + match.settings.turnTimeLimit * 1000;
  }

  return {
    matchId: match.id,
    phase: match.phase,
    boardSize: match.boardSize,
    myShips: player.ships,
    players,
    shots: match.shots,
    sunkShips,
    activePlayerId,
    isMyTurn: activePlayerId === playerId,
    turnNumber: match.turnNumber,
    turnEndsAt,
  };
}
