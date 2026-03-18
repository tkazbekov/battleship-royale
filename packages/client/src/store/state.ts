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
import { SHIP_DEFINITIONS } from '@battleship/shared';

export type ViewMode = 'combat' | 'fleet';

export interface GameState {
  connected: boolean;
  displayName: string;
  myPlayerId: string | null;

  inviteCode: string | null;
  isRoomCreator: boolean;
  lobbyMode: 'idle' | 'creating' | 'joining' | 'waiting';

  matchId: string | null;
  phase: MatchPhase | null;
  boardSize: number;
  myShips: Ship[];
  players: PublicPlayerInfo[];
  shots: Shot[];
  sunkShips: RevealedShip[];
  activePlayerId: string | null;
  turnNumber: number;

  turnEndsAt: number | null;
  placementEndsAt: number | null;

  selectedShipType: string | null;
  orientation: 'horizontal' | 'vertical';
  placedShips: ShipPlacement[];
  placementReady: boolean;
  readyPlayerIds: string[];
  shipDefs: { type: string; size: number }[];

  viewMode: ViewMode;
  lastShotResult: { x: number; y: number; results: HitResult[] } | null;

  gameOverResult: {
    winnerId: string;
    rankings: PlayerResult[];
  } | null;

  error: string | null;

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

export const initialGameState = {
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
  turnNumber: 0,
  turnEndsAt: null,
  placementEndsAt: null,
  selectedShipType: null,
  orientation: 'horizontal' as const,
  placedShips: [],
  placementReady: false,
  readyPlayerIds: [],
  shipDefs: SHIP_DEFINITIONS,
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
    set((s) => ({
      ...initialGameState,
      connected: s.connected,
      displayName: s.displayName,
      myPlayerId: s.myPlayerId,
    })),
}));
