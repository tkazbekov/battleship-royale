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

export function toPublicPlayerInfo(p: PlayerState): PublicPlayerInfo {
  return {
    id: p.id,
    displayName: p.displayName,
    teamId: p.teamId,
    isBot: p.isBot,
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

  // Teammates' fleets. This is the one place private ship data is shared with
  // anyone other than its owner, and only ever sideways within a team — never
  // to an opponent, and never to a spectator.
  const allyShips: RevealedShip[] = [];
  const allyIds: string[] = [];
  if (match.settings.mode === 'teams' && player.teamId && player.alive) {
    for (const [otherId, other] of match.players) {
      if (otherId === playerId || other.teamId !== player.teamId) continue;
      allyIds.push(otherId);
      for (const ship of other.ships) {
        allyShips.push({ ownerId: otherId, ship });
      }
    }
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
    hostId: match.hostId,
    maxPlayers: match.settings.maxPlayers,
    mode: match.settings.mode,
    teamCount: match.settings.teamCount,
    matchEndsAt: match.matchEndsAt ?? null,
    myTeamId: player.teamId,
    allyShips,
    allyIds,
    isSpectator: !player.alive,
  };
}
