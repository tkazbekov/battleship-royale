import { type Server, type Socket } from 'socket.io';
import type {
  ShipPlacement,
  GameOverResult,
  MatchState,
  MatchMode,
  Shot,
  TeamId,
} from '@battleship/shared';
import {
  SHIP_DEFINITIONS,
  TEAM_IDS,
  MIN_PLAYERS,
  REMATCH_VOTE_TIMEOUT,
  REMATCH_MAJORITY_TIMEOUT,
  ErrorCode,
} from '@battleship/shared';
import { type Session, getSessionByPlayerId } from './connection.js';
import {
  createRoom,
  findMatchByInviteCode,
  joinRoom,
  startGame,
  removePlayer,
  setPlayerTeam,
  autoBalanceTeams,
  resetForRematch,
  reassignHostIfNeeded,
  cleanupMatch,
} from './match-manager.js';
import {
  type QueueEntry,
  enqueue,
  dequeue,
  isQueued,
  queueDepth,
  normalizeTarget,
} from './matchmaking.js';
import { getMatch, getPlayerView, toPublicPlayerInfo } from './state-manager.js';
import {
  validatePlacement,
  processShot,
  checkGameOver,
  autoPlaceShips,
} from './engine/game-engine.js';
import {
  setTurnTimer,
  clearTurnTimer,
  setPlacementTimer,
  clearPlacementTimer,
  setRematchTimer,
  clearRematchTimer,
  clearMatchTimers,
} from './timers.js';

function emitError(socket: Socket, code: ErrorCode, message: string): void {
  socket.emit('error', { code, message });
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isJoinRoomPayload(d: unknown): d is { inviteCode: string } {
  return isObject(d) && typeof d.inviteCode === 'string';
}

function isPlaceShipsPayload(d: unknown): d is { ships: ShipPlacement[] } {
  return isObject(d) && Array.isArray(d.ships);
}

function isShotPayload(d: unknown): d is { x: number; y: number } {
  return isObject(d) && typeof d.x === 'number' && typeof d.y === 'number';
}

function isRejoinPayload(d: unknown): d is { matchId: string } {
  return isObject(d) && typeof d.matchId === 'string';
}

function isSetTeamPayload(d: unknown): d is { teamId: TeamId } {
  return isObject(d) && TEAM_IDS.includes(d.teamId as TeamId);
}

function requireMatch(session: Session, socket: Socket): MatchState | null {
  if (!session.matchId) {
    emitError(socket, ErrorCode.NOT_IN_MATCH, 'You are not in a match');
    return null;
  }
  return getMatch(session.matchId) ?? null;
}

function requireNoMatch(session: Session, socket: Socket): boolean {
  if (session.matchId) {
    emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are already in a match');
    return false;
  }
  return true;
}

/** Pushes a fresh player-specific view to one player, if they're connected. */
function syncPlayer(io: Server, matchId: string, playerId: string): void {
  const session = getSessionByPlayerId(playerId);
  if (!session?.socketId) return;
  const view = getPlayerView(matchId, playerId);
  if (view) io.to(session.socketId).emit('state_sync', view);
}

function finishMatch(io: Server, matchId: string, result: GameOverResult): void {
  const match = getMatch(matchId);
  if (!match) return;
  match.phase = 'finished';
  match.finishedAt = Date.now();
  clearMatchTimers(matchId);
  io.to(matchId).emit('game_over', {
    winner: result.winnerId,
    winners: result.winners,
    winnerTeamId: result.winnerTeamId,
    rankings: result.rankings,
    rematchTimeout: REMATCH_VOTE_TIMEOUT,
  });

  openRematchVote(io, matchId);
}

/** Opens the post-match rematch prompt for everyone still in the room. */
function openRematchVote(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  match.rematch = {
    votes: new Map(),
    deadline: Date.now() + REMATCH_VOTE_TIMEOUT * 1000,
    hastened: false,
  };
  scheduleRematchDeadline(io, matchId, REMATCH_VOTE_TIMEOUT);
}

/**
 * Finds the next player who should act, preferring someone alive and
 * connected. If every survivor is currently disconnected we still hand the
 * turn to one of them rather than stalling: their turn timer runs and
 * auto-fire keeps the match moving until they reconnect or their reconnect
 * window expires.
 */
function findNextTurnIndex(match: MatchState): number | null {
  const len = match.turnOrder.length;
  let firstAlive: number | null = null;

  for (let i = 1; i <= len; i++) {
    const index = (match.activeTurnIndex + i) % len;
    const candidate = match.players.get(match.turnOrder[index]);
    if (!candidate?.alive) continue;
    if (candidate.connected) return index;
    if (firstAlive === null) firstAlive = index;
  }

  return firstAlive;
}

/**
 * Ends a match that can no longer produce a winner — every player was
 * eliminated or dropped. Without this the match sits in combat with no
 * active turn and no timer, and the sweep in cleanupAbandonedMatches only
 * collects it a minute later.
 */
function abandonMatch(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match || match.phase === 'finished') return;

  match.phase = 'finished';
  match.finishedAt = Date.now();
  clearMatchTimers(matchId);

  io.to(matchId).emit('match_abandoned', { matchId });
}

function advanceTurn(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match || match.phase !== 'combat') return;

  const nextIndex = findNextTurnIndex(match);

  // Nobody left alive at all — the match cannot continue.
  if (nextIndex === null) {
    abandonMatch(io, matchId);
    return;
  }

  match.activeTurnIndex = nextIndex;
  match.turnNumber++;

  const activePlayerId = match.turnOrder[match.activeTurnIndex];
  const turnEndsAt = Date.now() + match.settings.turnTimeLimit * 1000;

  io.to(matchId).emit('turn_change', {
    activePlayerId,
    turnNumber: match.turnNumber,
    turnEndsAt,
  });

  startTurnTimer(io, matchId);
}

function startTurnTimer(io: Server, matchId: string): void {
  clearTurnTimer(matchId);

  const match = getMatch(matchId);
  if (!match || match.phase !== 'combat') return;

  const ms = match.settings.turnTimeLimit * 1000;
  const activePlayerId = match.turnOrder[match.activeTurnIndex];

  const timer = setTimeout(() => {
    const current = getMatch(matchId);
    if (!current || current.phase !== 'combat') return;
    if (current.turnOrder[current.activeTurnIndex] !== activePlayerId) return;

    const existingShots = current.shots
      .filter((s) => s.playerId === activePlayerId)
      .map((s) => ({ x: s.x, y: s.y }));

    const occupied = new Set(existingShots.map((s) => `${s.x},${s.y}`));
    let x = 0, y = 0;
    for (let attempts = 0; attempts < 200; attempts++) {
      x = Math.floor(Math.random() * current.boardSize) + 1;
      y = Math.floor(Math.random() * current.boardSize) + 1;
      if (!occupied.has(`${x},${y}`)) break;
    }

    handleShotLogic(io, matchId, activePlayerId, x, y);
  }, ms);

  setTurnTimer(matchId, timer);
}

function startPlacementTimer(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  const ms = match.settings.placementTimeLimit * 1000;

  const timer = setTimeout(() => {
    const current = getMatch(matchId);
    if (!current || current.phase !== 'placing') return;

    for (const [playerId, player] of current.players) {
      if (!player.placementReady) {
        const existing: ShipPlacement[] = player.ships.map((ship) => ({
          type: ship.type,
          origin: ship.cells[0],
          direction: ship.cells.length > 1 && ship.cells[1].x !== ship.cells[0].x
            ? 'horizontal' as const
            : 'vertical' as const,
        }));
        const placements = autoPlaceShips(current.boardSize, existing);
        const result = validatePlacement(current.boardSize, placements);
        if (result.ok) {
          player.ships = result.data;
          player.placementReady = true;
          io.to(matchId).emit('player_ready', { playerId });
        }
      }
    }

    transitionToCombat(io, matchId);
  }, ms);

  setPlacementTimer(matchId, timer);
}

function transitionToCombat(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  match.phase = 'combat';
  match.turnNumber = 1;
  match.activeTurnIndex = 0;

  const activePlayerId = match.turnOrder[match.activeTurnIndex];
  const turnEndsAt = Date.now() + match.settings.turnTimeLimit * 1000;

  io.to(matchId).emit('combat_started', {
    turnOrder: match.turnOrder,
    activePlayerId,
    turnTimeLimit: match.settings.turnTimeLimit,
    turnEndsAt,
  });

  for (const [playerId] of match.players) {
    syncPlayer(io, matchId, playerId);
  }

  startTurnTimer(io, matchId);
}

function handleShotLogic(
  io: Server,
  matchId: string,
  playerId: string,
  x: number,
  y: number,
  errorSocket?: Socket,
): void {
  const match = getMatch(matchId);
  if (!match) return;

  const result = processShot(match, playerId, x, y);
  if (!result.ok) {
    // Deliberately leave the turn timer running. A rejected shot must not
    // consume the turn — and clearing the timer here would hand the player
    // unlimited time by hitting an already-taken cell.
    if (errorSocket) emitError(errorSocket, result.error.code, result.error.message);
    return;
  }

  clearTurnTimer(matchId);

  const { results, eliminatedPlayers } = result.data;

  const shot: Shot = {
    x,
    y,
    playerId,
    results,
    turnNumber: match.turnNumber,
    timestamp: Date.now(),
  };
  match.shots.push(shot);

  // Send the whole Shot: the client builds its local shot history from this
  // payload and was previously recording turnNumber/timestamp as undefined.
  io.to(matchId).emit('shot_result', shot);

  for (const sunkResult of results.filter((r) => r.sunk)) {
    const target = match.players.get(sunkResult.targetPlayerId);
    const sunkShip = target?.ships.find((s) => s.type === sunkResult.shipType && s.sunk);
    if (sunkShip) {
      io.to(matchId).emit('ship_sunk', {
        ownerId: sunkResult.targetPlayerId,
        ship: sunkShip,
      });
    }
  }

  for (const eliminatedId of eliminatedPlayers) {
    const eliminated = match.players.get(eliminatedId);
    if (eliminated) {
      io.to(matchId).emit('player_eliminated', {
        playerId: eliminatedId,
        ships: eliminated.ships,
      });
      // Flip them into spectator mode with a fresh view.
      syncPlayer(io, matchId, eliminatedId);
    }
  }

  const gameOver = checkGameOver(match);
  if (gameOver) {
    finishMatch(io, matchId, gameOver);
    return;
  }

  const isHit = results.length > 0;
  if (isHit) {
    const turnEndsAt = Date.now() + match.settings.turnTimeLimit * 1000;
    io.to(matchId).emit('turn_change', {
      activePlayerId: playerId,
      turnNumber: match.turnNumber,
      turnEndsAt,
    });
    startTurnTimer(io, matchId);
  } else {
    advanceTurn(io, matchId);
  }
}

/**
 * Removes a player from a waiting room and tells everyone still in it.
 * Without the broadcast the other clients keep showing a player who has
 * already walked away — invisible at 2 players, obvious at 6.
 */
function leaveWaitingRoom(io: Server, socket: Socket, matchId: string, playerId: string): void {
  socket.leave(matchId);
  const newHostId = removePlayer(matchId, playerId);
  io.to(matchId).emit('player_left', { playerId });
  if (newHostId) {
    io.to(matchId).emit('host_changed', { hostId: newHostId });
  }
}

/**
 * Turns a full queue party into a live match and drops everyone straight into
 * placement — there is no host and nothing to wait for, so a quick match skips
 * the waiting room entirely.
 */
function startQuickMatch(io: Server, party: QueueEntry[]): void {
  const [first, ...rest] = party;
  const mode = first.mode;

  const match = createRoom(first.playerId, first.displayName, {
    maxPlayers: party.length,
    mode,
  });
  match.settings.isPrivate = false;

  for (const entry of rest) {
    joinRoom(match.id, entry.playerId, entry.displayName);
  }

  if (mode === 'teams') autoBalanceTeams(match);

  // Anyone who dropped between queueing and now can't be seated.
  const seated = party.filter((entry) => {
    const session = getSessionByPlayerId(entry.playerId);
    if (!session?.socketId) {
      match.players.delete(entry.playerId);
      return false;
    }
    session.matchId = match.id;
    io.sockets.sockets.get(session.socketId)?.join(match.id);
    return true;
  });

  if (seated.length < MIN_PLAYERS) {
    // Put the survivors back in the queue rather than starting a dead match.
    for (const entry of seated) {
      const session = getSessionByPlayerId(entry.playerId);
      if (session) session.matchId = null;
      if (session?.socketId) {
        io.sockets.sockets.get(session.socketId)?.leave(match.id);
        io.to(session.socketId).emit('error', {
          code: ErrorCode.MATCHMAKING_FAILED,
          message: 'The other captains dropped out — searching again',
        });
      }
      enqueue(entry);
    }
    cleanupMatch(match.id);
    return;
  }

  reassignHostIfNeeded(match);

  const players = [...match.players.values()].map(toPublicPlayerInfo);
  for (const entry of seated) {
    const session = getSessionByPlayerId(entry.playerId);
    if (!session?.socketId) continue;
    io.to(session.socketId).emit('match_found', {
      matchId: match.id,
      inviteCode: match.settings.inviteCode!,
      players,
      boardSize: match.boardSize,
      maxPlayers: match.settings.maxPlayers,
      mode: match.settings.mode,
      hostId: match.hostId,
    });
  }

  const started = startGame(match.id, match.hostId);
  if (!started.ok) {
    io.to(match.id).emit('error', {
      code: ErrorCode.MATCHMAKING_FAILED,
      message: started.error.message,
    });
    return;
  }

  io.to(match.id).emit('placement_started', {
    boardSize: match.boardSize,
    timeLimit: match.settings.placementTimeLimit,
    shipDefs: SHIP_DEFINITIONS,
  });
  startPlacementTimer(io, match.id);
}

// --- Rematch ---

function rematchTally(match: MatchState) {
  const votes = match.rematch?.votes ?? new Map<string, boolean>();
  const accepted = [...votes.entries()].filter(([, yes]) => yes).map(([id]) => id);
  const declined = [...votes.entries()].filter(([, yes]) => !yes).length;
  return {
    accepted,
    votesFor: accepted.length,
    votesAgainst: declined,
    votesRemaining: match.players.size - votes.size,
  };
}

/**
 * Starts the rematch if enough captains accepted, cancels it otherwise.
 * Anyone who declined or never answered is dropped back to the lobby.
 */
function resolveRematch(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match?.rematch) return;

  clearRematchTimer(matchId);
  const { accepted } = rematchTally(match);

  if (accepted.length < MIN_PLAYERS) {
    match.rematch = undefined;
    io.to(matchId).emit('rematch_cancelled', {});
    return;
  }

  // Tell the players who are not continuing before we drop them, otherwise
  // they sit on the results screen with no idea the room moved on.
  for (const [playerId] of match.players) {
    if (accepted.includes(playerId)) continue;
    const session = getSessionByPlayerId(playerId);
    if (session) session.matchId = null;
    if (session?.socketId) {
      io.to(session.socketId).emit('rematch_cancelled', {});
      io.sockets.sockets.get(session.socketId)?.leave(matchId);
    }
  }

  resetForRematch(match, accepted);

  io.to(matchId).emit('rematch_starting', { matchId });
  io.to(matchId).emit('placement_started', {
    boardSize: match.boardSize,
    timeLimit: match.settings.placementTimeLimit,
    shipDefs: SHIP_DEFINITIONS,
  });
  for (const [playerId] of match.players) {
    syncPlayer(io, matchId, playerId);
  }

  startPlacementTimer(io, matchId);
}

function scheduleRematchDeadline(io: Server, matchId: string, seconds: number): void {
  clearRematchTimer(matchId);
  const match = getMatch(matchId);
  if (!match?.rematch) return;

  match.rematch.deadline = Date.now() + seconds * 1000;
  setRematchTimer(
    matchId,
    setTimeout(() => resolveRematch(io, matchId), seconds * 1000),
  );
}

function clearStaleMatch(io: Server, session: Session, socket: Socket): void {
  if (!session.matchId) return;
  const match = getMatch(session.matchId);
  if (!match) {
    session.matchId = null;
    return;
  }
  if (match.phase === 'finished') {
    // Don't leave a ghost behind in an open rematch tally.
    leaveWaitingRoom(io, socket, match.id, session.id);
    session.matchId = null;
    return;
  }
  if (match.phase === 'waiting') {
    leaveWaitingRoom(io, socket, match.id, session.id);
    session.matchId = null;
  }
}

export function registerHandlers(io: Server, socket: Socket): void {
  const session = socket.data.session as Session;

  socket.on('create_room', (data: unknown, callback) => {
    clearStaleMatch(io, session, socket);
    if (!requireNoMatch(session, socket)) return;

    const match = createRoom(session.id, session.displayName, {
      maxPlayers: isObject(data) ? (data.maxPlayers as number | undefined) : undefined,
      mode: isObject(data) ? (data.mode as MatchMode | undefined) : undefined,
    });
    session.matchId = match.id;
    socket.join(match.id);

    const response = {
      inviteCode: match.settings.inviteCode!,
      matchId: match.id,
      maxPlayers: match.settings.maxPlayers,
      mode: match.settings.mode,
      players: [...match.players.values()].map(toPublicPlayerInfo),
    };
    if (typeof callback === 'function') callback(response);
    socket.emit('room_created', response);
  });

  socket.on('join_room', (data: unknown, callback) => {
    if (!isJoinRoomPayload(data)) {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }
    clearStaleMatch(io, session, socket);
    if (!requireNoMatch(session, socket)) return;

    const match = findMatchByInviteCode(data.inviteCode);
    if (!match) {
      emitError(socket, ErrorCode.ROOM_NOT_FOUND, 'Room does not exist');
      return;
    }

    const result = joinRoom(match.id, session.id, session.displayName);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    session.matchId = match.id;
    socket.join(match.id);

    const players = [...match.players.values()].map(toPublicPlayerInfo);

    socket.emit('match_found', {
      matchId: match.id,
      inviteCode: match.settings.inviteCode!,
      players,
      boardSize: match.boardSize,
      maxPlayers: match.settings.maxPlayers,
      mode: match.settings.mode,
      hostId: match.hostId,
    });

    socket.to(match.id).emit('player_joined', {
      playerId: session.id,
      displayName: session.displayName,
      teamId: match.players.get(session.id)?.teamId,
    });

    if (typeof callback === 'function') callback({ matchId: match.id });
  });

  /** Broadcasts the current roster so every client sees the same sides. */
  function broadcastRoster(matchId: string): void {
    const match = getMatch(matchId);
    if (!match) return;
    io.to(matchId).emit('roster_updated', {
      players: [...match.players.values()].map(toPublicPlayerInfo),
    });
  }

  socket.on('set_team', (data: unknown) => {
    if (!isSetTeamPayload(data)) {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }
    const match = requireMatch(session, socket);
    if (!match) return;

    const result = setPlayerTeam(match.id, session.id, data.teamId);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    broadcastRoster(match.id);
  });

  socket.on('auto_balance_teams', () => {
    const match = requireMatch(session, socket);
    if (!match) return;

    if (match.hostId !== session.id) {
      emitError(socket, ErrorCode.NOT_HOST, 'Only the host can balance the teams');
      return;
    }
    if (match.phase !== 'waiting') {
      emitError(socket, ErrorCode.MATCH_IN_PROGRESS, 'Match has already started');
      return;
    }
    if (match.settings.mode !== 'teams') {
      emitError(socket, ErrorCode.INVALID_TEAM, 'This match is a free-for-all');
      return;
    }

    autoBalanceTeams(match);
    broadcastRoster(match.id);
  });

  socket.on('find_match', (data: unknown) => {
    clearStaleMatch(io, session, socket);
    if (!requireNoMatch(session, socket)) return;

    if (isQueued(session.id)) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are already searching');
      return;
    }

    const mode: MatchMode =
      isObject(data) && data.mode === 'teams' ? 'teams' : 'ffa';
    let target = normalizeTarget(isObject(data) ? data.maxPlayers : undefined);
    // Teams split down the middle, so an odd party would strand someone.
    if (mode === 'teams' && target % 2 !== 0) target += 1;

    const party = enqueue({
      playerId: session.id,
      displayName: session.displayName,
      mode,
      target,
      queuedAt: Date.now(),
    });

    if (!party) {
      socket.emit('match_search_started', {
        mode,
        target,
        waiting: queueDepth(mode, target),
      });
      return;
    }

    startQuickMatch(io, party);
  });

  socket.on('cancel_match_search', () => {
    if (dequeue(session.id)) {
      socket.emit('match_search_cancelled', {});
    }
  });

  socket.on('start_game', () => {
    if (!requireMatch(session, socket)) return;

    const result = startGame(session.matchId!, session.id);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    const match = result.data;

    io.to(match.id).emit('placement_started', {
      boardSize: match.boardSize,
      timeLimit: match.settings.placementTimeLimit,
      shipDefs: SHIP_DEFINITIONS,
    });

    startPlacementTimer(io, match.id);
  });

  socket.on('place_ships', (data: unknown) => {
    if (!isPlaceShipsPayload(data)) {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }
    const match = requireMatch(session, socket);
    if (!match) return;

    if (match.phase !== 'placing') {
      emitError(socket, ErrorCode.WRONG_PHASE, 'Not in placement phase');
      return;
    }

    const player = match.players.get(session.id);
    if (!player) return;

    if (player.placementReady) {
      emitError(socket, ErrorCode.ALREADY_PLACED, 'Ships already submitted');
      return;
    }

    const result = validatePlacement(match.boardSize, data.ships);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    player.ships = result.data;
    player.placementReady = true;

    io.to(match.id).emit('player_ready', { playerId: session.id });

    const allReady = [...match.players.values()].every((p) => p.placementReady);
    if (allReady) {
      clearPlacementTimer(match.id);
      transitionToCombat(io, match.id);
    }
  });

  socket.on('fire_shot', (data: unknown) => {
    if (!isShotPayload(data)) {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }
    const match = requireMatch(session, socket);
    if (!match) return;

    if (match.phase !== 'combat') {
      emitError(socket, ErrorCode.WRONG_PHASE, 'Not in combat phase');
      return;
    }

    const player = match.players.get(session.id);
    if (!player?.alive) {
      emitError(socket, ErrorCode.PLAYER_ELIMINATED, 'You have been eliminated');
      return;
    }

    const activeId = match.turnOrder[match.activeTurnIndex];
    if (activeId !== session.id) {
      emitError(socket, ErrorCode.NOT_YOUR_TURN, "It's not your turn");
      return;
    }

    handleShotLogic(io, match.id, session.id, data.x, data.y, socket);
  });

  socket.on('rejoin_match', (data: unknown) => {
    if (!isRejoinPayload(data)) {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }
    if (session.matchId && session.matchId !== data.matchId) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are already in a different match');
      return;
    }

    const match = getMatch(data.matchId);
    if (!match || match.phase === 'finished') {
      session.matchId = null;
      socket.emit('match_expired', { matchId: data.matchId });
      return;
    }

    const player = match.players.get(session.id);
    if (!player) {
      emitError(socket, ErrorCode.NOT_IN_MATCH, 'You are not in this match');
      return;
    }

    player.connected = true;
    player.disconnectedAt = undefined;
    session.matchId = match.id;
    socket.join(match.id);

    const view = getPlayerView(match.id, session.id);
    if (view) socket.emit('state_sync', view);

    io.to(match.id).emit('player_reconnected', { playerId: session.id });
  });

  socket.on('vote_rematch', (data: unknown) => {
    if (!isObject(data) || typeof data.accept !== 'boolean') {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }
    const match = requireMatch(session, socket);
    if (!match) return;

    if (match.phase !== 'finished' || !match.rematch) {
      emitError(socket, ErrorCode.WRONG_PHASE, 'No rematch vote is open');
      return;
    }
    if (!match.players.has(session.id)) {
      emitError(socket, ErrorCode.NOT_IN_MATCH, 'You are not in this match');
      return;
    }
    if (match.rematch.votes.has(session.id)) {
      emitError(socket, ErrorCode.ALREADY_VOTED, 'You already voted');
      return;
    }

    match.rematch.votes.set(session.id, data.accept);
    const tally = rematchTally(match);

    io.to(match.id).emit('rematch_vote', {
      playerId: session.id,
      accept: data.accept,
      votesFor: tally.votesFor,
      votesAgainst: tally.votesAgainst,
      votesRemaining: tally.votesRemaining,
    });

    if (tally.votesRemaining === 0) {
      resolveRematch(io, match.id);
      return;
    }

    // Once most captains are in, stop making them wait on the stragglers.
    const majority = Math.floor(match.players.size / 2) + 1;
    if (!match.rematch.hastened && tally.votesFor >= majority) {
      match.rematch.hastened = true;
      scheduleRematchDeadline(io, match.id, REMATCH_MAJORITY_TIMEOUT);
      io.to(match.id).emit('rematch_countdown', { timeout: REMATCH_MAJORITY_TIMEOUT });
    }
  });

  socket.on('leave_match', () => {
    if (!session.matchId) return;

    const matchId = session.matchId;
    const hadOpenVote = getMatch(matchId)?.rematch !== undefined;

    leaveWaitingRoom(io, socket, matchId, session.id);
    session.matchId = null;

    // Walking away counts as declining the rematch, and may be the last
    // answer everyone was waiting on.
    if (hadOpenVote) {
      const match = getMatch(matchId);
      if (match?.rematch) {
        match.rematch.votes.delete(session.id);
        if (rematchTally(match).votesRemaining === 0) {
          resolveRematch(io, matchId);
        }
      }
    }
  });

  socket.on('time_sync', (data: { t: number }) => {
    socket.emit('time_sync_response', {
      clientTime: data.t,
      serverTime: Date.now(),
    });
  });

  socket.on('disconnect', () => {
    // Never leave a departed player in the queue — they'd be seated into a
    // match they can't play and stall it until their reconnect window expires.
    dequeue(session.id);

    if (!session.matchId) return;

    const match = getMatch(session.matchId);
    if (!match) return;

    const player = match.players.get(session.id);
    if (!player) return;

    player.connected = false;
    player.disconnectedAt = Date.now();
    session.socketId = null;
    socket.leave(match.id);

    io.to(match.id).emit('player_disconnected', {
      playerId: session.id,
      reconnectTimeout: match.settings.reconnectTimeout,
    });

    const reconnectMs = match.settings.reconnectTimeout * 1000;
    setTimeout(() => {
      const current = getMatch(match.id);
      if (!current) return;

      const p = current.players.get(session.id);
      if (!p || p.connected) return;

      // In the waiting room there is no fleet to eliminate — the player just
      // never came back, so drop them from the roster instead of announcing a
      // phantom elimination with an empty ship list.
      if (current.phase === 'waiting') {
        const newHostId = removePlayer(current.id, session.id);
        io.to(current.id).emit('player_left', { playerId: session.id });
        if (newHostId) {
          io.to(current.id).emit('host_changed', { hostId: newHostId });
        }
        return;
      }

      if (current.phase === 'finished') return;

      p.alive = false;
      io.to(match.id).emit('player_eliminated', {
        playerId: session.id,
        ships: p.ships,
      });

      const gameOverResult = checkGameOver(current);
      if (gameOverResult) {
        finishMatch(io, match.id, gameOverResult);
        return;
      }

      // checkGameOver returns null when *nobody* is alive, not just when the
      // match is still contested. Catch that case explicitly.
      if (![...current.players.values()].some((pl) => pl.alive)) {
        abandonMatch(io, match.id);
        return;
      }

      if (
        current.phase === 'combat' &&
        current.turnOrder[current.activeTurnIndex] === session.id
      ) {
        advanceTurn(io, match.id);
      }
    }, reconnectMs);
  });
}
