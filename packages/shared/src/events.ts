import type {
  ShipPlacement,
  HitResult,
  Ship,
  PlayerView,
  PublicPlayerInfo,
  PlayerResult,
  GameError,
} from './types.js';

export interface ServerToClientEvents {
  session: (data: { token: string; playerId: string; displayName: string }) => void;
  room_created: (data: { inviteCode: string; matchId: string }) => void;
  match_found: (data: {
    matchId: string;
    inviteCode: string;
    players: PublicPlayerInfo[];
    boardSize: number;
  }) => void;
  player_joined: (data: { playerId: string; displayName: string }) => void;
  placement_started: (data: {
    boardSize: number;
    timeLimit: number;
    shipDefs: { type: string; size: number }[];
  }) => void;
  player_ready: (data: { playerId: string }) => void;
  combat_started: (data: {
    turnOrder: string[];
    activePlayerId: string;
    turnTimeLimit: number;
    turnEndsAt?: number;
  }) => void;
  state_sync: (view: PlayerView) => void;
  shot_result: (data: {
    x: number;
    y: number;
    playerId: string;
    results: HitResult[];
  }) => void;
  turn_change: (data: {
    activePlayerId: string;
    turnNumber: number;
    turnEndsAt: number;
  }) => void;
  ship_sunk: (data: { ownerId: string; ship: Ship }) => void;
  player_eliminated: (data: { playerId: string; ships: Ship[] }) => void;
  player_disconnected: (data: {
    playerId: string;
    reconnectTimeout: number;
  }) => void;
  player_reconnected: (data: { playerId: string }) => void;
  game_over: (data: { winner: string; rankings: PlayerResult[] }) => void;
  match_expired: (data: { matchId: string }) => void;
  error: (data: GameError) => void;
  time_sync_response: (data: {
    clientTime: number;
    serverTime: number;
  }) => void;
}

export interface ClientToServerEvents {
  create_room: (
    data: unknown,
    callback: (res: { inviteCode: string; matchId: string }) => void,
  ) => void;
  join_room: (
    data: { inviteCode: string },
    callback?: (res: { matchId: string }) => void,
  ) => void;
  start_game: () => void;
  place_ships: (data: { ships: ShipPlacement[] }) => void;
  fire_shot: (data: { x: number; y: number }) => void;
  rejoin_match: (data: { matchId: string }) => void;
  leave_match: () => void;
  time_sync: (data: { t: number }) => void;
}

export interface InterServerEvents {}

export interface SocketData {
  session: {
    id: string;
    displayName: string;
    socketId: string | null;
    matchId: string | null;
    lastActiveAt: number;
  };
  token: string;
}
