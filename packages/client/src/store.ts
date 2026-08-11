import { create } from 'zustand';
import type {
  MatchPhase,
  Ship,
  ShipPlacement,
  Shot,
  PublicPlayerInfo,
  PlayerView,
  RevealedShip,
  PlayerResult,
  HitResult,
  GameError,
  GameOverReason,
  MatchMode,
  TeamId,
  TournamentView,
  TournamentStanding,
} from '@battleship/shared';
import { SHIP_DEFINITIONS, MAX_PLAYERS } from '@battleship/shared';
import { estimatedServerNow } from './time-sync';
import { safeSessionRemove, safeSessionSet } from './session-storage';

export type ViewMode = 'combat' | 'fleet';

export interface GameState {
  // Connection
  connected: boolean;
  displayName: string;
  myPlayerId: string | null;

  // Lobby
  inviteCode: string | null;
  isRoomCreator: boolean;
  hostId: string | null;
  maxPlayers: number;
  lobbyMode: 'idle' | 'creating' | 'joining' | 'waiting' | 'searching';
  /** Quick match search state, set while lobbyMode is 'searching'. */
  search: { mode: MatchMode; target: number; waiting: number; teamCount?: number } | null;

  // Match (mirrors PlayerView)
  matchId: string | null;
  phase: MatchPhase | null;
  boardSize: number;
  myShips: Ship[];
  players: PublicPlayerInfo[];
  shots: Shot[];
  sunkShips: RevealedShip[];
  activePlayerId: string | null;
  isMyTurn: boolean;
  turnNumber: number;
  turnOrder: string[];
  isSpectator: boolean;
  mode: MatchMode;
  teamCount: number;
  myTeamId: TeamId | undefined;
  allyShips: RevealedShip[];
  allyIds: string[];

  // Timers (absolute server timestamps)
  turnEndsAt: number | null;
  placementEndsAt: number | null;
  /** Whole-match deadline, null when the match is uncapped. */
  matchEndsAt: number | null;

  // Placement UI
  selectedShipType: string | null;
  orientation: 'horizontal' | 'vertical';
  placedShips: ShipPlacement[];
  placementReady: boolean;
  /**
   * Teammates' fleets during placement. `confirmed` false means they're still
   * arranging — the copy is provisional and will be replaced when they submit.
   */
  allyPlacements: { playerId: string; ships: Ship[]; confirmed: boolean }[];
  readyPlayerIds: string[];
  shipDefs: { type: string; size: number }[];

  // Combat UI
  viewMode: ViewMode;
  lastShotResult: { x: number; y: number; results: HitResult[] } | null;

  // Game over
  gameOverResult: {
    winnerId: string;
    winners: string[];
    winnerTeamId?: TeamId;
    reason: GameOverReason;
    rankings: PlayerResult[];
  } | null;

  // Rematch (open only on the results screen)
  rematch: {
    endsAt: number | null;
    myVote: boolean | null;
    votesFor: number;
    votesAgainst: number;
    votesRemaining: number;
    cancelled: boolean;
  } | null;

  /** The bracket, when in one. Spans matches, unlike everything else here. */
  tournament: TournamentView | null;

  // Error display
  error: string | null;

  // Actions (UI-driven, emit via socket)
  setDisplayName: (name: string) => void;
  selectShip: (shipType: string | null) => void;
  toggleOrientation: () => void;
  setOrientation: (dir: 'horizontal' | 'vertical') => void;
  addPlacedShip: (placement: ShipPlacement) => void;
  removePlacedShip: (shipType: string) => void;
  setPlacementReady: (ready: boolean) => void;
  toggleViewMode: () => void;
  clearError: () => void;
  returnToLobby: () => void;
  /** Leave a match you were only watching, back to the bracket. */
  stopSpectating: () => void;
}

const initialGameState = {
  connected: false,
  displayName: '',
  myPlayerId: null,
  inviteCode: null,
  isRoomCreator: false,
  hostId: null,
  maxPlayers: MAX_PLAYERS,
  lobbyMode: 'idle' as const,
  search: null,
  matchId: null,
  phase: null,
  boardSize: 10,
  myShips: [],
  players: [],
  shots: [],
  sunkShips: [],
  activePlayerId: null,
  isMyTurn: false,
  turnNumber: 0,
  turnOrder: [],
  isSpectator: false,
  mode: 'ffa' as MatchMode,
  teamCount: 2,
  myTeamId: undefined as TeamId | undefined,
  allyShips: [] as RevealedShip[],
  allyIds: [] as string[],
  turnEndsAt: null,
  placementEndsAt: null,
  matchEndsAt: null,
  selectedShipType: null,
  orientation: 'horizontal' as const,
  placedShips: [],
  placementReady: false,
  allyPlacements: [] as { playerId: string; ships: Ship[]; confirmed: boolean }[],
  readyPlayerIds: [],
  shipDefs: SHIP_DEFINITIONS,
  viewMode: 'combat' as const,
  lastShotResult: null,
  gameOverResult: null,
  rematch: null,
  tournament: null,
  error: null,
};

export const useGameStore = create<GameState>((set) => ({
  ...initialGameState,

  setDisplayName: (name) => set({ displayName: name }),

  selectShip: (shipType) => set({ selectedShipType: shipType }),

  toggleOrientation: () =>
    set((s) => ({
      orientation: s.orientation === 'horizontal' ? 'vertical' : 'horizontal',
    })),

  setOrientation: (dir) => set({ orientation: dir }),

  addPlacedShip: (placement) =>
    set((s) => ({
      placedShips: [...s.placedShips.filter((p) => p.type !== placement.type), placement],
      selectedShipType: null,
    })),

  removePlacedShip: (shipType) =>
    set((s) => ({
      placedShips: s.placedShips.filter((p) => p.type !== shipType),
      selectedShipType: shipType,
    })),

  setPlacementReady: (ready) => set({ placementReady: ready }),

  toggleViewMode: () =>
    set((s) => ({
      viewMode: s.viewMode === 'combat' ? 'fleet' : 'combat',
    })),

  clearError: () => set({ error: null }),

  stopSpectating: () =>
    set({ matchId: null, phase: null, isSpectator: false, shots: [], sunkShips: [] }),

  returnToLobby: () =>
    set((s) => ({
      ...initialGameState,
      connected: s.connected,
      displayName: s.displayName,
      myPlayerId: s.myPlayerId,
    })),
}));

// --- Helpers ---

function updatePlayer(
  players: PublicPlayerInfo[],
  id: string,
  patch: Partial<PublicPlayerInfo>,
): PublicPlayerInfo[] {
  return players.map((p) => (p.id === id ? { ...p, ...patch } : p));
}

/** Collapses the flat allyShips list into one confirmed entry per teammate. */
function groupAllyShips(
  allyShips: RevealedShip[],
): { playerId: string; ships: Ship[]; confirmed: boolean }[] {
  const byOwner = new Map<string, Ship[]>();
  for (const { ownerId, ship } of allyShips) {
    byOwner.set(ownerId, [...(byOwner.get(ownerId) ?? []), ship]);
  }
  return [...byOwner].map(([playerId, ships]) => ({ playerId, ships, confirmed: true }));
}

// --- Internal actions called by socket event handlers ---

export function applyRoomCreated(data: {
  inviteCode: string;
  matchId: string;
  maxPlayers: number;
  mode: MatchMode;
  teamCount: number;
  players: PublicPlayerInfo[];
}) {
  const { myPlayerId } = useGameStore.getState();
  useGameStore.setState({
    inviteCode: data.inviteCode,
    matchId: data.matchId,
    maxPlayers: data.maxPlayers,
    mode: data.mode,
    teamCount: data.teamCount,
    hostId: myPlayerId,
    isRoomCreator: true,
    lobbyMode: 'waiting',
    phase: 'waiting',
    players: data.players,
    myTeamId: data.players.find((p) => p.id === myPlayerId)?.teamId,
  });
}

export function applyPlayerJoined(data: {
  playerId: string;
  displayName: string;
  teamId?: TeamId;
}) {
  useGameStore.setState((s) => {
    const exists = s.players.some((p) => p.id === data.playerId);
    if (exists) return s;
    return {
      players: [
        ...s.players,
        {
          id: data.playerId,
          displayName: data.displayName,
          teamId: data.teamId,
          alive: true,
          hits: 0,
          misses: 0,
          shipsRemaining: SHIP_DEFINITIONS.length,
          connected: true,
        },
      ],
    };
  });
}

export function applyMatchFound(data: {
  matchId: string;
  inviteCode: string;
  players: PublicPlayerInfo[];
  boardSize: number;
  maxPlayers: number;
  mode: MatchMode;
  teamCount: number;
  hostId: string;
}) {
  useGameStore.setState((s) => ({
    matchId: data.matchId,
    inviteCode: data.inviteCode,
    players: data.players,
    boardSize: data.boardSize,
    maxPlayers: data.maxPlayers,
    mode: data.mode,
    teamCount: data.teamCount,
    myTeamId: data.players.find((p) => p.id === s.myPlayerId)?.teamId,
    hostId: data.hostId,
    search: null,
    isRoomCreator: data.hostId === s.myPlayerId,
    phase: 'waiting' as const,
    lobbyMode: 'waiting' as const,
  }));
}

export function applyMatchSearchStarted(data: {
  mode: MatchMode;
  target: number;
  waiting: number;
}) {
  useGameStore.setState({ lobbyMode: 'searching', search: data });
}

export function applyMatchSearchUpdate(data: { waiting: number; target: number }) {
  useGameStore.setState((s) => ({
    search: s.search ? { ...s.search, waiting: data.waiting, target: data.target } : s.search,
  }));
}

export function applyMatchSearchCancelled() {
  useGameStore.setState({ lobbyMode: 'idle', search: null });
}

export function applyMatchSearchTimeout() {
  useGameStore.setState({
    lobbyMode: 'idle',
    search: null,
    error: "No one else is looking right now — try again, or create a room and share the code.",
  });
}

export function applyRosterUpdated(data: { players: PublicPlayerInfo[] }) {
  useGameStore.setState((s) => ({
    players: data.players,
    myTeamId: data.players.find((p) => p.id === s.myPlayerId)?.teamId,
  }));
}

export function applyPlayerLeft(data: { playerId: string }) {
  useGameStore.setState((s) => ({
    players: s.players.filter((p) => p.id !== data.playerId),
  }));
}

export function applyHostChanged(data: { hostId: string }) {
  useGameStore.setState((s) => ({
    hostId: data.hostId,
    isRoomCreator: data.hostId === s.myPlayerId,
  }));
}

export function applyPlacementStarted(data: {
  boardSize: number;
  timeLimit: number;
  shipDefs: { type: string; size: number }[];
}) {
  useGameStore.setState({
    phase: 'placing',
    boardSize: data.boardSize,
    placementEndsAt: estimatedServerNow() + data.timeLimit * 1000,
    shipDefs: data.shipDefs,
    placedShips: [],
    selectedShipType: null,
    placementReady: false,
    readyPlayerIds: [],
    // A rematch starts everyone from an empty board.
    allyPlacements: [],
    allyShips: [],
  });
}

export function applyAllyPlacement(data: {
  playerId: string;
  ships: Ship[];
  confirmed: boolean;
}) {
  useGameStore.setState((s) => ({
    allyPlacements: [
      ...s.allyPlacements.filter((a) => a.playerId !== data.playerId),
      data,
    ],
  }));
}

export function applyPlayerReady(data: { playerId: string }) {
  useGameStore.setState((s) => ({
    readyPlayerIds: s.readyPlayerIds.includes(data.playerId)
      ? s.readyPlayerIds
      : [...s.readyPlayerIds, data.playerId],
  }));
}

export function applyCombatStarted(data: {
  turnOrder: string[];
  activePlayerId: string;
  turnTimeLimit: number;
  turnEndsAt?: number;
  matchEndsAt?: number | null;
}) {
  useGameStore.setState((s) => ({
    phase: 'combat' as const,
    activePlayerId: data.activePlayerId,
    isMyTurn: data.activePlayerId === s.myPlayerId,
    turnNumber: 1,
    turnOrder: data.turnOrder,
    turnEndsAt: data.turnEndsAt ?? null,
    matchEndsAt: data.matchEndsAt ?? null,
    viewMode: 'combat' as const,
    placementEndsAt: null,
  }));
}

export function applyShotResult(data: {
  x: number;
  y: number;
  playerId: string;
  results: HitResult[];
  turnNumber: number;
  timestamp: number;
}) {
  useGameStore.setState((s) => {
    const newShot: Shot = {
      x: data.x,
      y: data.y,
      playerId: data.playerId,
      results: data.results,
      turnNumber: data.turnNumber,
      timestamp: data.timestamp,
    };

    // The server credits one hit per ship struck, so a shot landing on two
    // players' ships is worth two. Counting it as one here drifted the
    // client's scoreboard away from the server's.
    const hitCount = data.results.filter((r) => r.hit).length;
    const anyHit = hitCount > 0;
    const isMe = data.playerId === s.myPlayerId;

    let myShips = s.myShips;
    if (!isMe) {
      myShips = s.myShips.map((ship) => {
        const hitOnThis = data.results.find(
          (r) => r.targetPlayerId === s.myPlayerId && r.hit,
        );
        if (!hitOnThis) return ship;
        const alreadyHit = ship.hits.some((h) => h.x === data.x && h.y === data.y);
        if (alreadyHit) return ship;
        const isMyCell = ship.cells.some((c) => c.x === data.x && c.y === data.y);
        if (!isMyCell) return ship;
        return { ...ship, hits: [...ship.hits, { x: data.x, y: data.y }] };
      });
    }

    // Allies' fleets take damage the same way, so their shared view stays
    // accurate without the server resending every teammate's ships per shot.
    const allyShips = s.allyShips.map((rs) => {
      const struck = data.results.some((r) => r.targetPlayerId === rs.ownerId && r.hit);
      if (!struck) return rs;
      const ship = rs.ship;
      if (!ship.cells.some((c) => c.x === data.x && c.y === data.y)) return rs;
      if (ship.hits.some((h) => h.x === data.x && h.y === data.y)) return rs;
      return {
        ...rs,
        ship: { ...ship, hits: [...ship.hits, { x: data.x, y: data.y }] },
      };
    });

    const players = s.players.map((p) =>
      p.id === data.playerId
        ? { ...p, hits: p.hits + hitCount, misses: p.misses + (anyHit ? 0 : 1) }
        : p,
    );

    return {
      shots: [...s.shots, newShot],
      lastShotResult: { x: data.x, y: data.y, results: data.results },
      myShips,
      allyShips,
      players,
    };
  });
}

export function applyTurnChange(data: {
  activePlayerId: string;
  turnNumber: number;
  turnEndsAt: number;
}) {
  useGameStore.setState((s) => ({
    activePlayerId: data.activePlayerId,
    isMyTurn: data.activePlayerId === s.myPlayerId,
    turnNumber: data.turnNumber,
    turnEndsAt: data.turnEndsAt,
  }));
}

export function applyShipSunk(data: { ownerId: string; ship: Ship }) {
  useGameStore.setState((s) => {
    let myShips = s.myShips;
    if (data.ownerId === s.myPlayerId) {
      myShips = s.myShips.map((ship) =>
        ship.type === data.ship.type ? { ...ship, sunk: true } : ship,
      );
    }

    const allyShips = s.allyShips.map((rs) =>
      rs.ownerId === data.ownerId && rs.ship.type === data.ship.type
        ? { ...rs, ship: { ...rs.ship, sunk: true } }
        : rs,
    );

    return {
      sunkShips: [...s.sunkShips, { ownerId: data.ownerId, ship: data.ship }],
      myShips,
      allyShips,
    };
  });
}

export function applyPlayerEliminated(data: {
  playerId: string;
  ships: Ship[];
}) {
  useGameStore.setState((s) => ({
    players: updatePlayer(s.players, data.playerId, { alive: false, shipsRemaining: 0 }),
    sunkShips: [
      ...s.sunkShips,
      ...data.ships.map((ship) => ({ ownerId: data.playerId, ship })),
    ],
    isSpectator: data.playerId === s.myPlayerId ? true : s.isSpectator,
    isMyTurn: data.playerId === s.myPlayerId ? false : s.isMyTurn,
  }));
}

export function applyPlayerDisconnected(data: { playerId: string }) {
  useGameStore.setState((s) => ({
    players: updatePlayer(s.players, data.playerId, { connected: false }),
  }));
}

export function applyPlayerReconnected(data: { playerId: string }) {
  useGameStore.setState((s) => ({
    players: updatePlayer(s.players, data.playerId, { connected: true }),
  }));
}

export function applyGameOver(data: {
  winner: string;
  winners?: string[];
  winnerTeamId?: TeamId;
  reason?: GameOverReason;
  rankings: PlayerResult[];
  rematchTimeout?: number;
}) {
  // Keep matchId in session storage: the rematch vote is still open, so a
  // refresh here should land back in the room rather than the lobby.
  useGameStore.setState((s) => ({
    phase: 'finished' as const,
    gameOverResult: {
      winnerId: data.winner,
      winners: data.winners ?? [data.winner],
      winnerTeamId: data.winnerTeamId,
      reason: data.reason ?? 'elimination',
      rankings: data.rankings,
    },
    turnEndsAt: null,
    matchEndsAt: null,
    rematch: data.rematchTimeout
      ? {
          endsAt: estimatedServerNow() + data.rematchTimeout * 1000,
          myVote: null,
          votesFor: 0,
          votesAgainst: 0,
          votesRemaining: s.players.length,
          cancelled: false,
        }
      : null,
  }));
}

export function applyRematchVote(data: {
  playerId: string;
  accept: boolean;
  votesFor: number;
  votesAgainst: number;
  votesRemaining: number;
}) {
  useGameStore.setState((s) => ({
    rematch: s.rematch && {
      ...s.rematch,
      votesFor: data.votesFor,
      votesAgainst: data.votesAgainst,
      votesRemaining: data.votesRemaining,
      myVote: data.playerId === s.myPlayerId ? data.accept : s.rematch.myVote,
    },
  }));
}

export function applyRematchCountdown(data: { timeout: number }) {
  useGameStore.setState((s) => ({
    rematch: s.rematch && {
      ...s.rematch,
      endsAt: estimatedServerNow() + data.timeout * 1000,
    },
  }));
}

export function applyRematchCancelled() {
  useGameStore.setState((s) => ({
    rematch: s.rematch && { ...s.rematch, cancelled: true, endsAt: null },
  }));
}

/** The room is restarting: clear the previous match's results and board. */
export function applyRematchStarting(data: { matchId: string }) {
  safeSessionSet('matchId', data.matchId);
  useGameStore.setState({
    gameOverResult: null,
    rematch: null,
    shots: [],
    sunkShips: [],
    myShips: [],
    allyShips: [],
    lastShotResult: null,
    turnNumber: 0,
    matchEndsAt: null,
    isSpectator: false,
    isMyTurn: false,
  });
}

export function applyFullState(view: PlayerView) {
  useGameStore.setState((s) => ({
    matchId: view.matchId,
    phase: view.phase,
    boardSize: view.boardSize,
    myShips: view.myShips,
    players: view.players,
    shots: view.shots,
    sunkShips: view.sunkShips,
    activePlayerId: view.activePlayerId,
    isMyTurn: view.isMyTurn,
    turnNumber: view.turnNumber,
    hostId: view.hostId,
    maxPlayers: view.maxPlayers,
    mode: view.mode,
    teamCount: view.teamCount,
    matchEndsAt: view.matchEndsAt,
    myTeamId: view.myTeamId,
    allyShips: view.allyShips,
    allyIds: view.allyIds,
    // Rebuild the placement view from the authoritative fleets. Provisional
    // previews are lost on reconnect, which is correct — they were never
    // authoritative and the ally will send another within a throttle window.
    allyPlacements: groupAllyShips(view.allyShips),
    isSpectator: view.isSpectator,
    isRoomCreator: view.hostId === s.myPlayerId,
  }));
}

/**
 * Everyone left or was knocked out — the match ended with no winner. Send the
 * player back to the lobby rather than leaving them on a frozen combat board.
 */
export function applyMatchAbandoned() {
  safeSessionRemove('matchId');
  useGameStore.setState((s) => ({
    ...initialGameState,
    connected: s.connected,
    displayName: s.displayName,
    myPlayerId: s.myPlayerId,
    error: 'Match abandoned — everyone left.',
  }));
}

export function applyError(data: GameError) {
  useGameStore.setState({ error: data.message });
}

export function setConnected(connected: boolean) {
  useGameStore.setState({ connected });
}

export function setMyPlayerId(id: string) {
  useGameStore.setState({ myPlayerId: id });
}

export function setLobbyMode(mode: GameState['lobbyMode']) {
  useGameStore.setState({ lobbyMode: mode });
}

export function applyTournamentState(view: TournamentView) {
  useGameStore.setState({ tournament: view });
}

export function applyTournamentFinished(data: {
  championId?: string;
  standings: TournamentStanding[];
}) {
  useGameStore.setState((s) => ({
    tournament: s.tournament
      ? { ...s.tournament, phase: 'finished' as const, championId: data.championId, standings: data.standings }
      : s.tournament,
    // The bracket is the destination now, not the match that just ended.
    phase: null,
    matchId: null,
  }));
}

export function applyLeftTournament() {
  useGameStore.setState({ tournament: null });
}
