import { io, type Socket } from 'socket.io-client';
import type { ShipPlacement, GameError, MatchMode, TeamId, BotSkill } from '@battleship/shared';
import { PLACEMENT_PREVIEW_INTERVAL } from '@battleship/shared';
import {
  useGameStore,
  applyRoomCreated,
  applyPlayerJoined,
  applyPlayerLeft,
  applyHostChanged,
  applyRosterUpdated,
  applyMatchSearchStarted,
  applyMatchSearchUpdate,
  applyMatchSearchCancelled,
  applyMatchSearchTimeout,
  applyMatchFound,
  applyMatchAbandoned,
  applyPlacementStarted,
  applyPlayerReady,
  applyAllyPlacement,
  applyCombatStarted,
  applyShotResult,
  applyTurnChange,
  applyShipSunk,
  applyPlayerEliminated,
  applyPlayerDisconnected,
  applyPlayerReconnected,
  applyGameOver,
  applyRematchVote,
  applyRematchCountdown,
  applyRematchCancelled,
  applyRematchStarting,
  applyTournamentState,
  applyTournamentFinished,
  applyLeftTournament,
  applyFullState,
  applyError,
  setConnected,
  setMyPlayerId,
  setLobbyMode,
} from './store';
import { performTimeSync } from './time-sync';
import { safeSessionGet, safeSessionSet, safeSessionRemove } from './session-storage';

let socket: Socket | null = null;

export function getSocket(): Socket | null {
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
      (event, data) => socket!.emit(event, data),
      (handler) => socket!.once('time_sync_response', handler),
    );
  });

  socket.on('disconnect', () => {
    setConnected(false);
  });

  socket.on('session', (data: { token: string; playerId: string; displayName: string }) => {
    safeSessionSet('sessionToken', data.token);
    setMyPlayerId(data.playerId);
    useGameStore.setState({ displayName: data.displayName });

    const matchId = safeSessionGet('matchId');
    if (matchId) {
      socket!.emit('rejoin_match', { matchId });
    }
  });

  // --- Lobby events ---

  socket.on('room_created', (data) => {
    safeSessionSet('matchId', data.matchId);
    applyRoomCreated(data);
  });

  socket.on('match_found', (data) => {
    safeSessionSet('matchId', data.matchId);
    applyMatchFound(data);
  });

  socket.on('player_joined', (data) => {
    applyPlayerJoined(data);
  });

  socket.on('player_left', (data) => {
    applyPlayerLeft(data);
  });

  socket.on('host_changed', (data) => {
    applyHostChanged(data);
  });

  socket.on('roster_updated', (data) => {
    applyRosterUpdated(data);
  });

  socket.on('match_search_started', (data) => {
    applyMatchSearchStarted(data);
  });

  socket.on('match_search_update', (data) => {
    applyMatchSearchUpdate(data);
  });

  socket.on('match_search_cancelled', () => {
    applyMatchSearchCancelled();
  });

  socket.on('match_search_timeout', () => {
    applyMatchSearchTimeout();
  });

  // --- Placement events ---

  socket.on('placement_started', (data) => {
    applyPlacementStarted(data);
  });

  socket.on('player_ready', (data) => {
    applyPlayerReady(data);
  });

  socket.on('ally_placement', (data) => {
    applyAllyPlacement(data);
  });

  // --- Combat events ---

  socket.on('combat_started', (data) => {
    applyCombatStarted(data);
  });

  socket.on('shot_result', (data) => {
    applyShotResult(data);
  });

  socket.on('turn_change', (data) => {
    applyTurnChange(data);
  });

  socket.on('ship_sunk', (data) => {
    applyShipSunk(data);
  });

  socket.on('player_eliminated', (data) => {
    applyPlayerEliminated(data);
  });

  // --- Connection events ---

  socket.on('player_disconnected', (data) => {
    applyPlayerDisconnected(data);
  });

  socket.on('player_reconnected', (data) => {
    applyPlayerReconnected(data);
  });

  // --- Game over ---

  socket.on('game_over', (data) => {
    applyGameOver(data);
  });

  socket.on('match_abandoned', () => {
    applyMatchAbandoned();
  });

  // --- Rematch ---

  socket.on('rematch_vote', (data) => {
    applyRematchVote(data);
  });

  socket.on('rematch_countdown', (data) => {
    applyRematchCountdown(data);
  });

  socket.on('rematch_cancelled', () => {
    applyRematchCancelled();
  });

  socket.on('rematch_starting', (data) => {
    applyRematchStarting(data);
  });

  // --- Tournaments ---

  socket.on('tournament_state', (data) => {
    applyTournamentState(data);
  });

  socket.on('tournament_finished', (data) => {
    applyTournamentFinished(data);
  });

  // --- Match expired (stale rejoin) ---

  socket.on('match_expired', () => {
    safeSessionRemove('matchId');
  });

  // --- Reconnect state restore ---

  socket.on('state_sync', (view) => {
    applyFullState(view);
  });

  // --- Error ---

  socket.on('error', (data: GameError) => {
    applyError(data);
  });
}

// --- Client → Server emitters ---

function guardedEmit(event: string, data: unknown): boolean {
  if (!socket?.connected) {
    applyError({ code: 'INTERNAL_ERROR', message: 'Not connected to server' });
    return false;
  }
  socket.emit(event, data);
  return true;
}

export function emitCreateRoom(
  maxPlayers?: number,
  mode: MatchMode = 'ffa',
  matchTimeLimit = 0,
  teamCount = 2,
) {
  setLobbyMode('creating');
  if (!guardedEmit('create_room', { maxPlayers, mode, matchTimeLimit, teamCount })) {
    setLobbyMode('idle');
  }
}

export function emitFindMatch(maxPlayers: number, mode: MatchMode, teamCount = 2) {
  setLobbyMode('searching');
  if (!guardedEmit('find_match', { maxPlayers, mode, teamCount })) {
    setLobbyMode('idle');
  }
}

export function emitCancelMatchSearch() {
  const { search } = useGameStore.getState();
  guardedEmit('cancel_match_search', {
    mode: search?.mode,
    target: search?.target,
    teamCount: search?.teamCount,
  });
}

export function emitSetTeam(teamId: TeamId) {
  guardedEmit('set_team', { teamId });
}

export function emitAutoBalanceTeams() {
  guardedEmit('auto_balance_teams', {});
}

export function emitJoinRoom(inviteCode: string) {
  setLobbyMode('joining');
  if (!guardedEmit('join_room', { inviteCode })) {
    setLobbyMode('idle');
  }
}

export function emitStartGame() {
  guardedEmit('start_game', {});
}

export function emitPlaceShips(ships: ShipPlacement[]) {
  cancelPlacementPreview();
  if (guardedEmit('place_ships', { ships })) {
    useGameStore.setState({ placementReady: true });
  }
}

// Trailing-edge throttle: the last state a player lands on always reaches
// their teammate, even if that change fell inside the window.
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewPending: ShipPlacement[] | null = null;
let previewSentAt = 0;

function flushPlacementPreview() {
  previewTimer = null;
  if (!previewPending) return;
  const ships = previewPending;
  previewPending = null;
  previewSentAt = Date.now();
  socket?.emit('placement_preview', { ships });
}

export function emitPlacementPreview(ships: ShipPlacement[]) {
  if (!socket?.connected) return;
  previewPending = ships;

  const wait = Math.max(0, PLACEMENT_PREVIEW_INTERVAL - (Date.now() - previewSentAt));
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(flushPlacementPreview, wait);
}

export function cancelPlacementPreview() {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = null;
  previewPending = null;
}

export function emitFireShot(x: number, y: number) {
  guardedEmit('fire_shot', { x, y });
}

export function emitVoteRematch(accept: boolean) {
  guardedEmit('vote_rematch', { accept });
}

export function emitLeaveMatch() {
  guardedEmit('leave_match', {});
  safeSessionRemove('matchId');
  useGameStore.getState().returnToLobby();
}

export function emitCreateTournament(groupSize: number, matchTimeLimit = 0) {
  guardedEmit('create_tournament', { format: 'ffa', groupSize, matchTimeLimit });
}

export function emitJoinTournament(code: string) {
  guardedEmit('join_tournament', { code: code.trim().toUpperCase() });
}

export function emitAddTournamentBot() {
  guardedEmit('add_tournament_bot', {});
}

export function emitRemoveTournamentBot(entrantId: string) {
  guardedEmit('remove_tournament_bot', { entrantId });
}

export function emitStartTournament() {
  guardedEmit('start_tournament', {});
}

export function emitSpectateMatch(matchId: string) {
  guardedEmit('spectate_match', { matchId });
}

export function emitLeaveTournament() {
  guardedEmit('leave_tournament', {});
  applyLeftTournament();
  useGameStore.getState().returnToLobby();
}

export function emitAddBot(skill: BotSkill = 'veteran') {
  guardedEmit('add_bot', { skill });
}

export function emitRemoveBot(playerId: string) {
  guardedEmit('remove_bot', { playerId });
}
