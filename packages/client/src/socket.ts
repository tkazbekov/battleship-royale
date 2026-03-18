import { io, type Socket } from 'socket.io-client';
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  ShipPlacement,
} from '@battleship/shared';
import {
  useGameStore,
  applyRoomCreated,
  applyPlayerJoined,
  applyMatchFound,
  applyPlacementStarted,
  applyPlayerReady,
  applyCombatStarted,
  applyShotResult,
  applyTurnChange,
  applyShipSunk,
  applyPlayerEliminated,
  applyPlayerDisconnected,
  applyPlayerReconnected,
  applyGameOver,
  applyFullState,
  applyError,
  setConnected,
  setMyPlayerId,
  setLobbyMode,
} from './store';
import { performTimeSync } from './time-sync';
import { safeSessionGet, safeSessionSet, safeSessionRemove } from './session-storage';

type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socket: TypedClientSocket | null = null;

export function getSocket(): TypedClientSocket | null {
  return socket;
}

export function connectSocket(displayName: string) {
  if (socket?.connected) return;

  const token = safeSessionGet('sessionToken') ?? undefined;

  socket = io(window.location.origin, {
    auth: { token, displayName },
    reconnection: true,
    reconnectionAttempts: 10,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
  });

  socket.on('connect', () => {
    setConnected(true);

    performTimeSync(
      (data) => socket!.emit('time_sync', data),
      (handler) => socket!.once('time_sync_response', handler),
    );
  });

  socket.on('disconnect', () => {
    setConnected(false);
  });

  socket.on('session', (data) => {
    safeSessionSet('sessionToken', data.token);
    setMyPlayerId(data.playerId);
    useGameStore.setState({ displayName: data.displayName });

    const matchId = safeSessionGet('matchId');
    if (matchId) {
      socket!.emit('rejoin_match', { matchId });
    }
  });

  socket.on('room_created', (data) => {
    safeSessionSet('matchId', data.matchId);
    applyRoomCreated(data);
  });

  socket.on('match_found', (data) => {
    safeSessionSet('matchId', data.matchId);
    applyMatchFound(data);
  });

  socket.on('player_joined', applyPlayerJoined);
  socket.on('placement_started', applyPlacementStarted);
  socket.on('player_ready', applyPlayerReady);
  socket.on('combat_started', applyCombatStarted);
  socket.on('shot_result', applyShotResult);
  socket.on('turn_change', applyTurnChange);
  socket.on('ship_sunk', applyShipSunk);
  socket.on('player_eliminated', applyPlayerEliminated);
  socket.on('player_disconnected', applyPlayerDisconnected);
  socket.on('player_reconnected', applyPlayerReconnected);
  socket.on('game_over', applyGameOver);

  socket.on('match_expired', () => {
    safeSessionRemove('matchId');
  });

  socket.on('state_sync', applyFullState);
  socket.on('error', applyError);
}

// --- Client → Server emitters ---

function ensureConnected(): boolean {
  if (!socket?.connected) {
    applyError({ code: 'INTERNAL_ERROR', message: 'Not connected to server' });
    return false;
  }
  return true;
}

export function emitCreateRoom(maxPlayers?: number) {
  setLobbyMode('creating');
  if (!ensureConnected()) { setLobbyMode('idle'); return; }
  socket!.emit('create_room', { maxPlayers });
}

export function emitJoinRoom(inviteCode: string) {
  setLobbyMode('joining');
  if (!ensureConnected()) { setLobbyMode('idle'); return; }
  socket!.emit('join_room', { inviteCode });
}

export function emitStartGame() {
  if (!ensureConnected()) return;
  socket!.emit('start_game');
}

export function emitPlaceShips(ships: ShipPlacement[]) {
  if (!ensureConnected()) return;
  socket!.emit('place_ships', { ships });
  useGameStore.setState({ placementReady: true });
}

export function emitFireShot(x: number, y: number) {
  if (!ensureConnected()) return;
  socket!.emit('fire_shot', { x, y });
}

export function emitLeaveMatch() {
  if (ensureConnected()) {
    socket!.emit('leave_match');
  }
  safeSessionRemove('matchId');
  useGameStore.getState().returnToLobby();
}
