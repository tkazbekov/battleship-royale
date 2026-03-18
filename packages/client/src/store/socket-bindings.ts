import type { Socket } from 'socket.io-client';
import type { ServerToClientEvents, ClientToServerEvents } from '@battleship/shared';
import { performTimeSync } from '../time-sync';
import { safeSessionGet, safeSessionSet, safeSessionRemove } from '../session-storage';
import { useGameStore } from './state';
import {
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
} from './reducers';

type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function registerSocketListeners(socket: TypedClientSocket): void {
  socket.on('connect', () => {
    setConnected(true);

    performTimeSync(
      (data) => socket.emit('time_sync', data),
      (handler) => socket.once('time_sync_response', handler),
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
      socket.emit('rejoin_match', { matchId });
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
