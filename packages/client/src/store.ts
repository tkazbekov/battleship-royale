import { create } from 'zustand';
import type {
  MatchPhase,
  Ship,
  ShipPlacement,
  Shot,
  PublicPlayerInfo,
  RevealedShip,
  PlayerResult,
  HitResult,
} from '@battleship/shared';

export type ViewMode = 'combat' | 'fleet';

export interface GameState {
  // Connection
  connected: boolean;
  displayName: string;
  myPlayerId: string | null;

  // Lobby
  inviteCode: string | null;
  isRoomCreator: boolean;
  lobbyMode: 'idle' | 'creating' | 'joining' | 'waiting';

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

  // Timers (absolute server timestamps)
  turnEndsAt: number | null;
  placementEndsAt: number | null;

  // Placement UI
  selectedShipType: string | null;
  orientation: 'horizontal' | 'vertical';
  placedShips: ShipPlacement[];
  placementReady: boolean;

  // Combat UI
  viewMode: ViewMode;
  lastShotResult: { x: number; y: number; results: HitResult[] } | null;

  // Game over
  gameOverResult: {
    winnerId: string;
    rankings: PlayerResult[];
  } | null;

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
}

const initialGameState = {
  connected: false,
  displayName: '',
  myPlayerId: null,
  inviteCode: null,
  isRoomCreator: false,
  lobbyMode: 'idle' as const,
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
  turnEndsAt: null,
  placementEndsAt: null,
  selectedShipType: null,
  orientation: 'horizontal' as const,
  placedShips: [],
  placementReady: false,
  viewMode: 'combat' as const,
  lastShotResult: null,
  gameOverResult: null,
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

  returnToLobby: () =>
    set({
      ...initialGameState,
      connected: useGameStore.getState().connected,
      displayName: useGameStore.getState().displayName,
      myPlayerId: useGameStore.getState().myPlayerId,
    }),
}));

// --- Internal actions called by socket event handlers ---

export function applyRoomCreated(data: { inviteCode: string; matchId: string }) {
  const { myPlayerId, displayName } = useGameStore.getState();
  useGameStore.setState({
    inviteCode: data.inviteCode,
    matchId: data.matchId,
    isRoomCreator: true,
    lobbyMode: 'waiting',
    phase: 'waiting',
    players: myPlayerId
      ? [
          {
            id: myPlayerId,
            displayName,
            alive: true,
            hits: 0,
            misses: 0,
            shipsRemaining: 5,
            connected: true,
          },
        ]
      : [],
  });
}

export function applyPlayerJoined(data: { playerId: string; displayName: string }) {
  useGameStore.setState((s) => {
    const exists = s.players.some((p) => p.id === data.playerId);
    if (exists) return s;
    return {
      players: [
        ...s.players,
        {
          id: data.playerId,
          displayName: data.displayName,
          alive: true,
          hits: 0,
          misses: 0,
          shipsRemaining: 5,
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
}) {
  useGameStore.setState({
    matchId: data.matchId,
    inviteCode: data.inviteCode,
    players: data.players,
    boardSize: data.boardSize,
    phase: 'waiting',
    lobbyMode: 'waiting',
  });
}

export function applyPlacementStarted(data: {
  boardSize: number;
  timeLimit: number;
  shipDefs: { type: string; size: number }[];
}) {
  useGameStore.setState({
    phase: 'placing',
    boardSize: data.boardSize,
    placementEndsAt: Date.now() + data.timeLimit * 1000,
    placedShips: [],
    selectedShipType: null,
    placementReady: false,
  });
}

export function applyPlayerReady(data: { playerId: string }) {
  useGameStore.setState((s) => ({
    players: s.players.map((p) =>
      p.id === data.playerId ? { ...p } : p,
    ),
  }));
}

export function applyCombatStarted(data: {
  turnOrder: string[];
  activePlayerId: string;
  turnTimeLimit: number;
  turnEndsAt?: number;
}) {
  useGameStore.setState({
    phase: 'combat',
    activePlayerId: data.activePlayerId,
    isMyTurn: data.activePlayerId === useGameStore.getState().myPlayerId,
    turnNumber: 1,
    turnEndsAt: data.turnEndsAt ?? null,
    viewMode: 'combat',
    placementEndsAt: null,
  });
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

    const anyHit = data.results.some((r) => r.hit);
    const isMe = data.playerId === s.myPlayerId;

    let myShips = s.myShips;
    if (!isMe) {
      myShips = s.myShips.map((ship) => {
        const hitOnThis = data.results.find(
          (r) => r.targetPlayerId === s.myPlayerId && r.hit && !r.sunk,
        );
        if (!hitOnThis) return ship;
        const alreadyHit = ship.hits.some((h) => h.x === data.x && h.y === data.y);
        if (alreadyHit) return ship;
        const isMyCell = ship.cells.some((c) => c.x === data.x && c.y === data.y);
        if (!isMyCell) return ship;
        return { ...ship, hits: [...ship.hits, { x: data.x, y: data.y }] };
      });
    }

    const players = s.players.map((p) => {
      if (p.id === data.playerId) {
        return {
          ...p,
          hits: p.hits + (anyHit ? 1 : 0),
          misses: p.misses + (anyHit ? 0 : 1),
        };
      }
      return p;
    });

    return {
      shots: [...s.shots, newShot],
      lastShotResult: { x: data.x, y: data.y, results: data.results },
      myShips,
      players,
    };
  });
}

export function applyTurnChange(data: {
  activePlayerId: string;
  turnNumber: number;
  turnEndsAt: number;
}) {
  useGameStore.setState({
    activePlayerId: data.activePlayerId,
    isMyTurn: data.activePlayerId === useGameStore.getState().myPlayerId,
    turnNumber: data.turnNumber,
    turnEndsAt: data.turnEndsAt,
  });
}

export function applyShipSunk(data: { ownerId: string; ship: Ship }) {
  useGameStore.setState((s) => {
    let myShips = s.myShips;
    if (data.ownerId === s.myPlayerId) {
      myShips = s.myShips.map((ship) =>
        ship.type === data.ship.type ? { ...ship, sunk: true } : ship,
      );
    }
    return {
      sunkShips: [...s.sunkShips, { ownerId: data.ownerId, ship: data.ship }],
      myShips,
    };
  });
}

export function applyPlayerEliminated(data: {
  playerId: string;
  ships: Ship[];
}) {
  useGameStore.setState((s) => ({
    players: s.players.map((p) =>
      p.id === data.playerId ? { ...p, alive: false, shipsRemaining: 0 } : p,
    ),
    sunkShips: [
      ...s.sunkShips,
      ...data.ships.map((ship) => ({ ownerId: data.playerId, ship })),
    ],
  }));
}

export function applyPlayerDisconnected(data: { playerId: string }) {
  useGameStore.setState((s) => ({
    players: s.players.map((p) =>
      p.id === data.playerId ? { ...p, connected: false } : p,
    ),
  }));
}

export function applyPlayerReconnected(data: { playerId: string }) {
  useGameStore.setState((s) => ({
    players: s.players.map((p) =>
      p.id === data.playerId ? { ...p, connected: true } : p,
    ),
  }));
}

export function applyGameOver(data: {
  winner: string;
  rankings: PlayerResult[];
}) {
  useGameStore.setState({
    phase: 'finished',
    gameOverResult: { winnerId: data.winner, rankings: data.rankings },
    turnEndsAt: null,
  });
}

export function applyFullState(view: {
  matchId: string;
  phase: MatchPhase;
  boardSize: number;
  myShips: Ship[];
  players: PublicPlayerInfo[];
  shots: Shot[];
  sunkShips: RevealedShip[];
  activePlayerId: string;
  isMyTurn: boolean;
  turnNumber: number;
}) {
  useGameStore.setState({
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
  });
}

export function applyError(data: { code: string; message: string }) {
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
