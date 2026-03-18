import { io, type Socket } from 'socket.io-client';
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  ShipPlacement,
} from '@battleship/shared';
import {
  useGameStore,
  applyError,
  setLobbyMode,
  registerSocketListeners,
} from './store';
import { safeSessionGet, safeSessionRemove } from './session-storage';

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

  registerSocketListeners(socket);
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
