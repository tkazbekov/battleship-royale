import { type Server, type Socket } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import type {
  ShipPlacement,
  GameOverResult,
  MatchState,
  MatchMode,
  Ship,
  Shot,
  TeamId,
  BotSkill,
  Entrant,
} from '@battleship/shared';
import {
  SHIP_DEFINITIONS,
  TEAM_IDS,
  MIN_PLAYERS,
  MAX_PLAYERS,
  BOT_TURN_DELAY_MS,
  BOT_TURN_JITTER_MS,
  MIN_ENTRANTS,
  MAX_ENTRANTS,
  QUEUE_TIMEOUT,
  PLACEMENT_PREVIEW_INTERVAL,
  normalizeTeamCount,
  RATE_LIMIT_NOTICE_MS,
  REMATCH_VOTE_TIMEOUT,
  REMATCH_MAJORITY_TIMEOUT,
  ErrorCode,
} from '@battleship/shared';
import { type Session, getSessionByPlayerId } from './connection.js';
import { log, matchLog } from './logger.js';
import { createRateLimiter, rateLimitFromEnv } from './rate-limit.js';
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
  addBot,
  removeBot,
} from './match-manager.js';
import {
  type QueueEntry,
  enqueue,
  dequeue,
  isQueued,
  queueDepth,
  bucketPeers,
  expireStaleEntries,
  normalizeTarget,
} from './matchmaking.js';
import { getMatch, getPlayerView, getSpectatorView, toPublicPlayerInfo } from './state-manager.js';
import {
  validatePlacement,
  shipsFromPlacements,
  processShot,
  checkGameOver,
  resolveByTimeLimit,
  autoPlaceShips,
  alliesOf,
} from './engine/game-engine.js';
import { chooseShot } from './engine/bot.js';
import {
  type Tournament,
  createTournament,
  getTournament,
  findTournamentByCode,
  deleteTournament,
  makeEntrant,
  nextBotName,
  entrantForPlayer,
  activeEntrants,
  startNextRound,
  resolveByes,
  recordResult,
  computeStandings,
  toTournamentView,
} from './tournament.js';
import {
  setTurnTimer,
  clearTurnTimer,
  setPlacementTimer,
  clearPlacementTimer,
  setRematchTimer,
  clearRematchTimer,
  setMatchTimer,
  clearMatchTimer,
  clearMatchTimers,
} from './timers.js';

function emitError(socket: Socket, code: ErrorCode, message: string): void {
  const session = socket.data.session as Session | undefined;
  log().warn({
    event: 'action_rejected',
    code,
    message,
    playerId: session?.id,
    matchId: session?.matchId ?? undefined,
  });
  socket.emit('error', { code, message });
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type SocketHandler = (...args: any[]) => void;

/**
 * Registers a socket handler behind a catch-all. A thrown error is logged with
 * context and answered with INTERNAL_ERROR, instead of becoming an
 * uncaughtException that takes the process — and every live match — with it.
 */
function safeOn(socket: Socket, event: string, handler: SocketHandler): void {
  socket.on(event, (...args: unknown[]) => {
    try {
      handler(...args);
    } catch (err) {
      const session = socket.data.session as Session | undefined;
      log().error({
        event: 'handler_failed',
        socketEvent: event,
        playerId: session?.id,
        matchId: session?.matchId ?? undefined,
        err,
      });
      socket.emit('error', {
        code: ErrorCode.INTERNAL_ERROR,
        message: 'Something went wrong handling that action',
      });
    }
  });
}

/**
 * Same guard for timer callbacks. These are riskier than socket handlers:
 * they aren't attached to any connection, so a throw here has nothing to catch
 * it and kills the server outright.
 */
function guarded(event: string, matchId: string, fn: () => void): () => void {
  return () => {
    try {
      fn();
    } catch (err) {
      log().error({ event: 'timer_failed', timer: event, matchId, err });
    }
  };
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

/**
 * Sends one player's fleet to their living teammates and nobody else.
 *
 * Targets ally sockets individually rather than the match room — a room
 * broadcast here would hand every opponent the ship positions the entire
 * design is built to protect.
 */
function sendAllyPlacement(
  io: Server,
  match: MatchState,
  ownerId: string,
  ships: Ship[],
  confirmed: boolean,
): void {
  if (match.settings.mode !== 'teams') return;

  for (const allyId of alliesOf(match, ownerId)) {
    const ally = match.players.get(allyId);
    if (!ally?.alive) continue;

    const session = getSessionByPlayerId(allyId);
    if (!session?.socketId) continue;

    io.to(session.socketId).emit('ally_placement', {
      playerId: ownerId,
      ships,
      confirmed,
    });
  }
}

/** Cells occupied by a player's living teammates, as "x,y" keys. */
function allyCellKeys(match: MatchState, playerId: string): Set<string> {
  const keys = new Set<string>();

  for (const allyId of alliesOf(match, playerId)) {
    const ally = match.players.get(allyId);
    if (!ally?.alive) continue;
    for (const ship of ally.ships) {
      for (const cell of ship.cells) keys.add(`${cell.x},${cell.y}`);
    }
  }

  return keys;
}

/**
 * Places every bot's fleet and marks them ready, so the existing all-ready
 * check carries them without a special case. Called when placement opens.
 */
function placeBots(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  for (const [playerId, player] of match.players) {
    if (!player.isBot || player.placementReady) continue;

    const placements = autoPlaceShips(
      match.boardSize,
      [],
      allyCellKeys(match, playerId),
    );
    const result = validatePlacement(match.boardSize, placements);
    if (!result.ok) continue;

    player.ships = result.data;
    player.placementReady = true;
    sendAllyPlacement(io, match, playerId, player.ships, true);
    io.to(matchId).emit('player_ready', { playerId });
  }
}

/**
 * Bot thinking time, tunable so automated runs aren't paced by it. A full
 * 12-player match is hundreds of bot shots; at a second each that's minutes of
 * deliberate pausing the smoke suite has no reason to sit through.
 */
function envMs(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
const botDelay = () => envMs('BOT_TURN_DELAY_MS', BOT_TURN_DELAY_MS);
const botJitter = () => envMs('BOT_TURN_JITTER_MS', BOT_TURN_JITTER_MS);

/**
 * Fires for a bot after a short pause.
 *
 * Without this the bot would sit until its 15s turn timer expired and auto-fire
 * took over — technically playable, unbearably slow. The delay is deliberate
 * rather than instant so a human can follow what happened.
 */
function scheduleBotTurn(io: Server, matchId: string, botId: string): void {
  const match = getMatch(matchId);
  const bot = match?.players.get(botId);
  if (!match || !bot?.isBot) return;

  const delay = botDelay() + Math.floor(Math.random() * botJitter());

  setTimeout(
    guarded('bot_turn', matchId, () => {
      const current = getMatch(matchId);
      if (!current || current.phase !== 'combat') return;
      // The turn may have moved on — a match clock expiring, say.
      if (current.turnOrder[current.activeTurnIndex] !== botId) return;

      // A tournament dropout can reconnect between the timer being set and it
      // firing, and taking the wheel back must not still cost them the shot.
      const self = current.players.get(botId);
      if (!self?.isBot) return;

      const target = chooseShot(current, botId, self.botSkill ?? 'veteran');
      if (!target) return;

      matchLog(matchId).debug({
        event: 'bot_fired',
        playerId: botId,
        skill: self.botSkill,
        ...target,
      });
      handleShotLogic(io, matchId, botId, target.x, target.y);
    }),
    delay,
  );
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

  matchLog(matchId).info({
    event: 'match_finished',
    winner: result.winnerId,
    winners: result.winners,
    winnerTeamId: result.winnerTeamId,
    reason: result.reason,
    mode: match.settings.mode,
    turns: match.turnNumber,
    shots: match.shots.length,
    durationSec: match.startedAt
      ? Math.round((match.finishedAt - match.startedAt) / 1000)
      : undefined,
  });

  io.to(matchId).emit('game_over', {
    winner: result.winnerId,
    winners: result.winners,
    winnerTeamId: result.winnerTeamId,
    reason: result.reason,
    rankings: result.rankings,
    rematchTimeout: match.tournamentId ? undefined : REMATCH_VOTE_TIMEOUT,
  });

  // A tournament match feeds the bracket instead. What happens next is the
  // bracket's decision, not a vote's.
  if (match.tournamentId) {
    reportGroupResult(io, match, result);
    return;
  }

  openRematchVote(io, matchId);
}

// --- Tournaments ------------------------------------------------------------

/** Pushes the bracket to everyone in it, tailored per viewer. */
function broadcastTournament(io: Server, t: Tournament): void {
  for (const entrant of t.entrants.values()) {
    for (const playerId of entrant.playerIds) {
      const session = getSessionByPlayerId(playerId);
      if (session?.socketId) {
        io.to(session.socketId).emit('tournament_state', toTournamentView(t, playerId));
      }
    }
  }
}

/**
 * Opens a round: one match per group, byes advanced unplayed.
 *
 * An entrant is one player under the FFA format, so a group maps to a match of
 * that group's players. A team format would map an entrant to a roster here —
 * this function is the only place that would need to know the difference.
 */
function startTournamentRound(io: Server, t: Tournament): void {
  const round = startNextRound(t);

  if (!round) {
    finishTournament(io, t);
    return;
  }

  resolveByes(t);

  for (const group of round.groups) {
    if (group.complete) continue;

    const players = group.entrantIds
      .map((id) => t.entrants.get(id))
      .filter((e): e is Entrant => e !== undefined);

    const [first, ...rest] = players;
    const match = createRoom(first.playerIds[0], first.displayName, {
      maxPlayers: players.length,
      mode: 'ffa',
      matchTimeLimit: t.settings.matchTimeLimit,
    });
    match.settings.isPrivate = false;
    match.tournamentId = t.id;
    match.roundIndex = round.index;
    group.matchId = match.id;

    for (const entrant of rest) {
      joinRoom(match.id, entrant.playerIds[0], entrant.displayName);
    }

    // Bot entrants play themselves; human ones get their socket into the room.
    for (const entrant of players) {
      const player = match.players.get(entrant.playerIds[0]);
      if (!player) continue;

      if (entrant.isBot) {
        player.isBot = true;
        player.botSkill = 'veteran';
        continue;
      }

      const session = getSessionByPlayerId(entrant.playerIds[0]);
      if (session) session.matchId = match.id;
      if (session?.socketId) {
        io.sockets.sockets.get(session.socketId)?.join(match.id);
      }
    }

    const started = startGame(match.id, match.hostId);
    if (!started.ok) {
      matchLog(match.id).error({
        event: 'tournament_round_failed',
        tournamentId: t.id,
        reason: started.error.code,
      });
      continue;
    }

    io.to(match.id).emit('placement_started', {
      boardSize: match.boardSize,
      timeLimit: match.settings.placementTimeLimit,
      shipDefs: SHIP_DEFINITIONS,
    });
    placeBots(io, match.id);
    startPlacementTimer(io, match.id);

    if ([...match.players.values()].every((p) => p.placementReady)) {
      clearPlacementTimer(match.id);
      transitionToCombat(io, match.id);
    }
  }

  log().info({
    event: 'tournament_round_started',
    tournamentId: t.id,
    round: round.index,
    groups: round.groups.length,
    entrants: activeEntrants(t).length,
  });

  broadcastTournament(io, t);

  // Every group was a bye — nothing to play, so resolve immediately.
  if (round.groups.every((g) => g.complete)) {
    startTournamentRound(io, t);
  }
}

/** Folds a finished match into the bracket and advances if the round is done. */
function reportGroupResult(io: Server, match: MatchState, result: GameOverResult): void {
  const t = getTournament(match.tournamentId!);
  if (!t) return;

  const winnerEntrant = entrantForPlayer(t, result.winnerId);
  if (!winnerEntrant) return;

  const stats = result.rankings
    .map((r) => {
      const entrant = entrantForPlayer(t, r.playerId);
      return entrant ? { entrantId: entrant.id, hits: r.hits, misses: r.misses } : null;
    })
    .filter((s): s is { entrantId: string; hits: number; misses: number } => s !== null);

  const roundComplete = recordResult(t, match.id, { winnerId: winnerEntrant.id, stats });

  // Players are between rounds now; the bracket decides where they go next.
  for (const [playerId] of match.players) {
    const session = getSessionByPlayerId(playerId);
    if (session?.matchId === match.id) session.matchId = null;
  }

  broadcastTournament(io, t);
  if (roundComplete) startTournamentRound(io, t);
}

function finishTournament(io: Server, t: Tournament): void {
  const standings = computeStandings(t);

  log().info({
    event: 'tournament_finished',
    tournamentId: t.id,
    champion: t.championId,
    entrants: t.entrants.size,
    rounds: t.rounds.length,
  });

  for (const entrant of t.entrants.values()) {
    for (const playerId of entrant.playerIds) {
      const session = getSessionByPlayerId(playerId);
      if (session?.socketId) {
        io.to(session.socketId).emit('tournament_finished', {
          championId: t.championId,
          standings,
        });
      }
    }
  }

  broadcastTournament(io, t);
}

/** Opens the post-match rematch prompt for everyone still in the room. */
function openRematchVote(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  // Bots always accept — they have nothing to decide and shouldn't hold up a
  // vote or, worse, be the reason a rematch never resolves.
  const votes = new Map<string, boolean>();
  for (const [playerId, player] of match.players) {
    if (player.isBot) votes.set(playerId, true);
  }

  match.rematch = {
    votes,
    deadline: Date.now() + REMATCH_VOTE_TIMEOUT * 1000,
    hastened: false,
  };
  scheduleRematchDeadline(io, matchId, REMATCH_VOTE_TIMEOUT);
}

/**
 * Finds the next player who should act, preferring someone alive and able to
 * act — connected, or a bot, which needs no socket. That second case is what a
 * tournament dropout becomes: their fleet is being played, so skipping it
 * would leave the takeover unable to ever take a turn.
 *
 * If every survivor is currently disconnected we still hand the turn to one of
 * them rather than stalling: their turn timer runs and auto-fire keeps the
 * match moving until they reconnect or their reconnect window expires.
 */
function findNextTurnIndex(match: MatchState): number | null {
  const len = match.turnOrder.length;
  let firstAlive: number | null = null;

  for (let i = 1; i <= len; i++) {
    const index = (match.activeTurnIndex + i) % len;
    const candidate = match.players.get(match.turnOrder[index]);
    if (!candidate?.alive) continue;
    if (candidate.connected || candidate.isBot) return index;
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

  matchLog(matchId).warn({
    event: 'match_abandoned',
    phase: match.phase,
    turns: match.turnNumber,
    players: match.players.size,
  });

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

  // A bot acts on its own well inside the window; the timer below stays armed
  // as the backstop in case its shot never lands.
  if (match.players.get(activePlayerId)?.isBot) {
    scheduleBotTurn(io, matchId, activePlayerId);
  }

  const timer = setTimeout(
    guarded('turn', matchId, () => {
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

      matchLog(matchId).info({ event: 'turn_expired', playerId: activePlayerId, x, y });
      handleShotLogic(io, matchId, activePlayerId, x, y);
    }),
    ms,
  );

  setTurnTimer(matchId, timer);
}

/**
 * Arms the whole-match clock, if the host set one. On expiry the match is
 * resolved on the board as it stands rather than being abandoned — someone is
 * still winning when the buzzer goes.
 */
function startMatchTimer(io: Server, matchId: string): void {
  clearMatchTimer(matchId);

  const match = getMatch(matchId);
  const limit = match?.settings.matchTimeLimit ?? 0;
  if (!match || limit <= 0) return;

  match.matchEndsAt = Date.now() + limit * 1000;

  const timer = setTimeout(
    guarded('match', matchId, () => {
      const current = getMatch(matchId);
      if (!current || current.phase !== 'combat') return;

      const result = resolveByTimeLimit(current);
      matchLog(matchId).info({
        event: 'match_time_expired',
        limitSec: limit,
        turns: current.turnNumber,
        winners: result?.winners,
      });

      if (result) finishMatch(io, matchId, result);
      else abandonMatch(io, matchId);
    }),
    limit * 1000,
  );

  setMatchTimer(matchId, timer);
}

function startPlacementTimer(io: Server, matchId: string): void {
  const match = getMatch(matchId);
  if (!match) return;

  const ms = match.settings.placementTimeLimit * 1000;

  const timer = setTimeout(
    guarded('placement', matchId, () => {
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
          const placements = autoPlaceShips(
            current.boardSize,
            existing,
            allyCellKeys(current, playerId),
          );
          const result = validatePlacement(current.boardSize, placements);
          if (result.ok) {
            player.ships = result.data;
            player.placementReady = true;
            sendAllyPlacement(io, current, playerId, player.ships, true);
            matchLog(matchId).info({
              event: 'placement_autofilled',
              playerId,
              placed: placements.length - existing.length,
            });
            io.to(matchId).emit('player_ready', { playerId });
          }
        }
      }

      transitionToCombat(io, matchId);
    }),
    ms,
  );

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

  startMatchTimer(io, matchId);

  matchLog(matchId).info({
    event: 'combat_started',
    mode: match.settings.mode,
    players: match.players.size,
    boardSize: match.boardSize,
    matchTimeLimit: match.settings.matchTimeLimit ?? 0,
    turnOrder: match.turnOrder,
  });

  io.to(matchId).emit('combat_started', {
    turnOrder: match.turnOrder,
    activePlayerId,
    turnTimeLimit: match.settings.turnTimeLimit,
    turnEndsAt,
    matchEndsAt: match.matchEndsAt ?? null,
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

  const mlog = matchLog(matchId);
  mlog.info({
    event: 'shot_fired',
    playerId,
    x,
    y,
    hit: results.length > 0,
    hits: results.filter((r) => r.hit).length,
    turnNumber: match.turnNumber,
  });

  // Send the whole Shot: the client builds its local shot history from this
  // payload and was previously recording turnNumber/timestamp as undefined.
  io.to(matchId).emit('shot_result', shot);

  for (const sunkResult of results.filter((r) => r.sunk)) {
    const target = match.players.get(sunkResult.targetPlayerId);
    const sunkShip = target?.ships.find((s) => s.type === sunkResult.shipType && s.sunk);
    if (sunkShip) {
      mlog.info({
        event: 'ship_sunk',
        ownerId: sunkResult.targetPlayerId,
        sunkBy: playerId,
        shipType: sunkShip.type,
      });
      io.to(matchId).emit('ship_sunk', {
        ownerId: sunkResult.targetPlayerId,
        ship: sunkShip,
      });
    }
  }

  for (const eliminatedId of eliminatedPlayers) {
    const eliminated = match.players.get(eliminatedId);
    if (eliminated) {
      mlog.info({
        event: 'player_eliminated',
        playerId: eliminatedId,
        eliminatedBy: playerId,
        turnNumber: match.turnNumber,
      });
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
  matchLog(matchId).info({ event: 'player_left', playerId });
  io.to(matchId).emit('player_left', { playerId });
  if (newHostId) {
    matchLog(matchId).info({ event: 'host_changed', hostId: newHostId });
    io.to(matchId).emit('host_changed', { hostId: newHostId });
  }
}

/** Tells everyone waiting in a bucket how full it now is. */
function broadcastQueueDepth(io: Server, mode: MatchMode, target: number, teamCount: number): void {
  const waiting = queueDepth(mode, target, teamCount);
  for (const peer of bucketPeers(mode, target, teamCount)) {
    const session = getSessionByPlayerId(peer.playerId);
    if (session?.socketId) {
      io.to(session.socketId).emit('match_search_update', { waiting, target });
    }
  }
}

/**
 * Drops players who have waited too long back to the lobby. Called on an
 * interval from index.ts, alongside the other sweeps — the queue module itself
 * stays free of socket concerns.
 */
export function sweepMatchQueue(io: Server): void {
  const expired = expireStaleEntries(QUEUE_TIMEOUT * 1000);
  if (expired.length === 0) return;

  // Group by bucket: everyone who timed out together was looking for the same
  // game, so they get seated into one match with bots making up the numbers
  // rather than each being sent away alone.
  const parties = new Map<string, QueueEntry[]>();
  for (const entry of expired) {
    const k = `${entry.mode}:${entry.target}:${entry.teamCount}`;
    parties.set(k, [...(parties.get(k) ?? []), entry]);
  }

  for (const party of parties.values()) {
    const live = party.filter((e) => getSessionByPlayerId(e.playerId)?.socketId);

    log().info({
      event: 'queue_timeout',
      players: party.map((e) => e.playerId),
      mode: party[0].mode,
      target: party[0].target,
      backfilled: live.length > 0 ? party[0].target - live.length : 0,
      waitedMs: Date.now() - party[0].queuedAt,
    });

    // Nobody left to play — nothing to do but drop them.
    if (live.length === 0) continue;

    startQuickMatch(io, live, party[0].target - live.length);
  }

  // Anyone still queued in a touched bucket needs a corrected count. Dedupe on
  // the full bucket identity — mode and size alone would miss team count.
  const touched = new Map<string, QueueEntry>();
  for (const e of expired) {
    touched.set(`${e.mode}:${e.target}:${e.teamCount}`, e);
  }
  for (const e of touched.values()) {
    broadcastQueueDepth(io, e.mode, e.target, e.teamCount);
  }
}

/**
 * Turns a full queue party into a live match and drops everyone straight into
 * placement — there is no host and nothing to wait for, so a quick match skips
 * the waiting room entirely.
 */
function startQuickMatch(io: Server, party: QueueEntry[], botCount = 0): void {
  const [first, ...rest] = party;
  const mode = first.mode;

  const match = createRoom(first.playerId, first.displayName, {
    maxPlayers: party.length + botCount,
    mode,
    teamCount: first.teamCount,
  });
  match.settings.isPrivate = false;

  matchLog(match.id).info({
    event: 'match_created',
    source: botCount > 0 ? 'quick_match_bots' : 'quick_match',
    mode,
    maxPlayers: party.length + botCount,
    bots: botCount,
  });

  for (const entry of rest) {
    joinRoom(match.id, entry.playerId, entry.displayName);
  }

  // Bots make up the numbers when a search timed out short of a full party.
  for (let i = 0; i < botCount; i++) {
    addBot(match.id);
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

  // Needs someone real to play it, and enough hulls on the board — bots count
  // toward the second but never the first.
  if (seated.length === 0 || match.players.size < MIN_PLAYERS) {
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
      teamCount: match.settings.teamCount,
      hostId: match.hostId,
    });
  }

  matchLog(match.id).info({
    event: 'queue_matched',
    mode,
    players: seated.map((e) => e.playerId),
    waitedMs: Math.max(...seated.map((e) => Date.now() - e.queuedAt)),
  });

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

  // Bots always accept, so "enough players" alone would happily restart a
  // match with nothing but bots in it after the humans left.
  const humansAccepted = accepted.some((id) => !match.players.get(id)?.isBot);

  if (accepted.length < MIN_PLAYERS || !humansAccepted) {
    matchLog(matchId).info({ event: 'rematch_cancelled', accepted: accepted.length });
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

  matchLog(matchId).info({
    event: 'rematch_started',
    players: accepted.length,
    boardSize: match.boardSize,
  });

  io.to(matchId).emit('rematch_starting', { matchId });
  io.to(matchId).emit('placement_started', {
    boardSize: match.boardSize,
    timeLimit: match.settings.placementTimeLimit,
    shipDefs: SHIP_DEFINITIONS,
  });
  for (const [playerId] of match.players) {
    syncPlayer(io, matchId, playerId);
  }

  placeBots(io, matchId);
  startPlacementTimer(io, matchId);
}

function scheduleRematchDeadline(io: Server, matchId: string, seconds: number): void {
  clearRematchTimer(matchId);
  const match = getMatch(matchId);
  if (!match?.rematch) return;

  match.rematch.deadline = Date.now() + seconds * 1000;
  setRematchTimer(
    matchId,
    setTimeout(
      guarded('rematch', matchId, () => resolveRematch(io, matchId)),
      seconds * 1000,
    ),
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

  const limiter = createRateLimiter(rateLimitFromEnv());
  let lastLimitNoticeAt = 0;

  /**
   * Spends a token, or drops the event.
   *
   * The notice throttle is the point of the whole mechanism, not a nicety:
   * every rejection already writes an `action_rejected` line, so a limiter
   * that logged and replied on every blocked event would reproduce exactly the
   * log flooding it exists to prevent.
   */
  function allow(event: string): boolean {
    if (limiter.tryConsume()) return true;

    const now = Date.now();
    if (now - lastLimitNoticeAt >= RATE_LIMIT_NOTICE_MS) {
      lastLimitNoticeAt = now;
      log().warn({
        event: 'rate_limited',
        socketEvent: event,
        playerId: session.id,
        matchId: session.matchId ?? undefined,
      });
      socket.emit('error', {
        code: ErrorCode.RATE_LIMITED,
        message: 'Slow down — too many actions at once',
      });
    }
    return false;
  }

  /**
   * Every client event goes through the error boundary, and all but the
   * exempt ones through the rate limiter.
   */
  const on = (event: string, handler: SocketHandler, exempt = false): void =>
    safeOn(socket, event, (...args: unknown[]) => {
      if (!exempt && !allow(event)) return;
      handler(...args);
    });

  on('create_room', (data: unknown, callback) => {
    clearStaleMatch(io, session, socket);
    if (!requireNoMatch(session, socket)) return;

    const match = createRoom(session.id, session.displayName, {
      maxPlayers: isObject(data) ? (data.maxPlayers as number | undefined) : undefined,
      mode: isObject(data) ? (data.mode as MatchMode | undefined) : undefined,
      teamCount: isObject(data) ? data.teamCount : undefined,
      matchTimeLimit: isObject(data) ? data.matchTimeLimit : undefined,
    });
    session.matchId = match.id;
    socket.join(match.id);

    matchLog(match.id).info({
      event: 'match_created',
      hostId: session.id,
      mode: match.settings.mode,
      maxPlayers: match.settings.maxPlayers,
      inviteCode: match.settings.inviteCode,
    });

    const response = {
      inviteCode: match.settings.inviteCode!,
      matchId: match.id,
      maxPlayers: match.settings.maxPlayers,
      mode: match.settings.mode,
      teamCount: match.settings.teamCount,
      players: [...match.players.values()].map(toPublicPlayerInfo),
    };
    if (typeof callback === 'function') callback(response);
    socket.emit('room_created', response);
  });

  on('join_room', (data: unknown, callback) => {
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
      teamCount: match.settings.teamCount,
      hostId: match.hostId,
    });

    matchLog(match.id).info({
      event: 'player_joined',
      playerId: session.id,
      teamId: match.players.get(session.id)?.teamId,
      players: match.players.size,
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

  on('set_team', (data: unknown) => {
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

  on('auto_balance_teams', () => {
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

  on('find_match', (data: unknown) => {
    clearStaleMatch(io, session, socket);
    if (!requireNoMatch(session, socket)) return;

    if (isQueued(session.id)) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are already searching');
      return;
    }

    const mode: MatchMode =
      isObject(data) && data.mode === 'teams' ? 'teams' : 'ffa';
    const teamCount = normalizeTeamCount(isObject(data) ? data.teamCount : undefined);
    let target = normalizeTarget(isObject(data) ? data.maxPlayers : undefined);
    // Teams split evenly, so round up to a whole number of sides — otherwise
    // the last side is short and somebody is fighting outnumbered.
    if (mode === 'teams' && target % teamCount !== 0) {
      target = Math.min(MAX_PLAYERS, Math.ceil(target / teamCount) * teamCount);
    }

    const party = enqueue({
      playerId: session.id,
      displayName: session.displayName,
      mode,
      teamCount,
      target,
      queuedAt: Date.now(),
    });

    if (!party) {
      log().info({
        event: 'queue_joined',
        playerId: session.id,
        mode,
        target,
        waiting: queueDepth(mode, target, teamCount),
      });
      socket.emit('match_search_started', {
        mode,
        target,
        waiting: queueDepth(mode, target, teamCount),
      });
      // Everyone already waiting sees the count tick up, instead of the UI
      // sitting frozen on the number it had when they joined.
      broadcastQueueDepth(io, mode, target, teamCount);
      return;
    }

    startQuickMatch(io, party);
  });

  on('cancel_match_search', (data: unknown) => {
    if (dequeue(session.id)) {
      log().info({ event: 'queue_cancelled', playerId: session.id });
      socket.emit('match_search_cancelled', {});
      if (isObject(data) && typeof data.mode === 'string' && typeof data.target === 'number') {
        broadcastQueueDepth(io, data.mode as MatchMode, data.target, normalizeTeamCount(data.teamCount));
      }
    }
  });

  // --- Tournaments ---

  function requireTournamentHost(): Tournament | null {
    if (!session.tournamentId) {
      emitError(socket, ErrorCode.TOURNAMENT_NOT_FOUND, 'You are not in a tournament');
      return null;
    }
    const t = getTournament(session.tournamentId);
    if (!t) {
      emitError(socket, ErrorCode.TOURNAMENT_NOT_FOUND, 'Tournament does not exist');
      return null;
    }
    if (t.hostId !== session.id) {
      emitError(socket, ErrorCode.NOT_HOST, 'Only the host can do that');
      return null;
    }
    if (t.phase !== 'lobby') {
      emitError(socket, ErrorCode.TOURNAMENT_IN_PROGRESS, 'Tournament has already started');
      return null;
    }
    return t;
  }

  on('create_tournament', (data: unknown) => {
    if (session.tournamentId || session.matchId) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'Leave your current game first');
      return;
    }

    const format = isObject(data) ? data.format : 'ffa';
    if (format !== undefined && format !== 'ffa') {
      // The seam exists; the format doesn't yet.
      emitError(socket, ErrorCode.UNSUPPORTED_FORMAT, 'Only free-for-all tournaments are supported');
      return;
    }

    const t = createTournament(session.id, session.displayName, {
      groupSize: isObject(data) ? data.groupSize : undefined,
      matchTimeLimit: isObject(data) ? data.matchTimeLimit : undefined,
    });
    session.tournamentId = t.id;

    log().info({
      event: 'tournament_created',
      tournamentId: t.id,
      hostId: session.id,
      code: t.code,
      groupSize: t.settings.groupSize,
    });
    socket.emit('tournament_state', toTournamentView(t, session.id));
  });

  on('join_tournament', (data: unknown) => {
    if (!isObject(data) || typeof data.code !== 'string') {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }
    if (session.tournamentId || session.matchId) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'Leave your current game first');
      return;
    }

    const t = findTournamentByCode(data.code);
    if (!t) {
      emitError(socket, ErrorCode.TOURNAMENT_NOT_FOUND, 'No tournament with that code');
      return;
    }
    if (t.phase !== 'lobby') {
      emitError(socket, ErrorCode.TOURNAMENT_IN_PROGRESS, 'Tournament has already started');
      return;
    }
    if (t.entrants.size >= MAX_ENTRANTS) {
      emitError(socket, ErrorCode.TOURNAMENT_FULL, 'Tournament is full');
      return;
    }

    const entrant = makeEntrant(session.displayName, [session.id]);
    t.entrants.set(entrant.id, entrant);
    session.tournamentId = t.id;

    log().info({ event: 'tournament_joined', tournamentId: t.id, playerId: session.id });
    broadcastTournament(io, t);
  });

  on('add_tournament_bot', () => {
    const t = requireTournamentHost();
    if (!t) return;
    if (t.entrants.size >= MAX_ENTRANTS) {
      emitError(socket, ErrorCode.TOURNAMENT_FULL, 'Tournament is full');
      return;
    }

    const entrant = makeEntrant(nextBotName(t), [uuidv4()], true);
    t.entrants.set(entrant.id, entrant);
    broadcastTournament(io, t);
  });

  on('remove_tournament_bot', (data: unknown) => {
    const t = requireTournamentHost();
    if (!t) return;
    if (!isObject(data) || typeof data.entrantId !== 'string') {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }

    const entrant = t.entrants.get(data.entrantId);
    if (!entrant?.isBot) {
      emitError(socket, ErrorCode.NOT_IN_MATCH, 'No such bot');
      return;
    }
    t.entrants.delete(entrant.id);
    broadcastTournament(io, t);
  });

  on('start_tournament', () => {
    const t = requireTournamentHost();
    if (!t) return;
    if (t.entrants.size < MIN_ENTRANTS) {
      emitError(socket, ErrorCode.NOT_ENOUGH_PLAYERS, `Need at least ${MIN_ENTRANTS} entrants`);
      return;
    }

    t.phase = 'running';
    t.startedAt = Date.now();
    startTournamentRound(io, t);
  });

  on('spectate_match', (data: unknown) => {
    if (!isObject(data) || typeof data.matchId !== 'string') {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }
    // Only from inside the tournament the match belongs to.
    const match = getMatch(data.matchId);
    if (!match || match.tournamentId !== session.tournamentId) {
      emitError(socket, ErrorCode.MATCH_NOT_FOUND, 'Not a match you can watch');
      return;
    }
    if (match.players.has(session.id)) {
      emitError(socket, ErrorCode.ALREADY_IN_MATCH, 'You are playing in that match');
      return;
    }

    const view = getSpectatorView(data.matchId);
    if (view) socket.emit('state_sync', view);
  });

  on('leave_tournament', () => {
    if (!session.tournamentId) return;
    const t = getTournament(session.tournamentId);
    session.tournamentId = null;

    if (!t) return;
    if (t.phase === 'lobby') {
      const entrant = entrantForPlayer(t, session.id);
      if (entrant) t.entrants.delete(entrant.id);
      if (t.entrants.size === 0) deleteTournament(t.id);
      else broadcastTournament(io, t);
    }
  });

  on('add_bot', (data: unknown) => {
    const match = requireMatch(session, socket);
    if (!match) return;

    if (match.hostId !== session.id) {
      emitError(socket, ErrorCode.NOT_HOST, 'Only the host can add bots');
      return;
    }

    const skill: BotSkill =
      isObject(data) && data.skill === 'rookie' ? 'rookie' : 'veteran';

    const result = addBot(match.id, skill);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    matchLog(match.id).info({
      event: 'bot_added',
      playerId: result.data.id,
      skill,
      teamId: result.data.teamId,
    });
    broadcastRoster(match.id);
  });

  on('remove_bot', (data: unknown) => {
    const match = requireMatch(session, socket);
    if (!match) return;

    if (match.hostId !== session.id) {
      emitError(socket, ErrorCode.NOT_HOST, 'Only the host can remove bots');
      return;
    }
    if (!isObject(data) || typeof data.playerId !== 'string') {
      emitError(socket, ErrorCode.INVALID_PAYLOAD, 'Malformed event payload');
      return;
    }

    const result = removeBot(match.id, data.playerId);
    if (!result.ok) {
      emitError(socket, result.error.code, result.error.message);
      return;
    }

    matchLog(match.id).info({ event: 'bot_removed', playerId: data.playerId });
    broadcastRoster(match.id);
  });

  on('start_game', () => {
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

    placeBots(io, match.id);
    startPlacementTimer(io, match.id);

    // An all-bot roster is ready the moment placement opens.
    if ([...match.players.values()].every((p) => p.placementReady)) {
      clearPlacementTimer(match.id);
      transitionToCombat(io, match.id);
    }
  });

  // Streamed while a teammate is still arranging their fleet. Deliberately
  // silent on rejection: this fires on every placement change, so an error
  // response would spam the client's toast for something the player can't act
  // on. A dropped preview costs nothing — the next one carries full state.
  let lastPreviewAt = 0;

  on('placement_preview', (data: unknown) => {
    if (!isPlaceShipsPayload(data)) return;
    if (!session.matchId) return;

    const match = getMatch(session.matchId);
    if (!match || match.phase !== 'placing') return;
    if (match.settings.mode !== 'teams') return;

    const player = match.players.get(session.id);
    if (!player || player.placementReady) return;

    const now = Date.now();
    if (now - lastPreviewAt < PLACEMENT_PREVIEW_INTERVAL * 0.7) return;
    lastPreviewAt = now;

    sendAllyPlacement(io, match, session.id, shipsFromPlacements(data.ships), false);
    // Exempt from the shared bucket: it has its own interval guard above, and
    // streaming placements must not starve a player's real actions.
  }, true);

  on('place_ships', (data: unknown) => {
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

    // Teammates swap their provisional copy for the authoritative one.
    sendAllyPlacement(io, match, session.id, player.ships, true);

    io.to(match.id).emit('player_ready', { playerId: session.id });

    const allReady = [...match.players.values()].every((p) => p.placementReady);
    if (allReady) {
      clearPlacementTimer(match.id);
      transitionToCombat(io, match.id);
    }
  });

  on('fire_shot', (data: unknown) => {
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

  on('rejoin_match', (data: unknown) => {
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

    // A tournament dropout whose fleet a bot picked up takes the wheel back.
    if (match.tournamentId && player.isBot) {
      player.isBot = false;
      player.botSkill = undefined;
      matchLog(match.id).info({ event: 'bot_handed_back', playerId: session.id });
    }

    const view = getPlayerView(match.id, session.id);
    if (view) socket.emit('state_sync', view);

    matchLog(match.id).info({
      event: 'player_reconnected',
      playerId: session.id,
      phase: match.phase,
      asSpectator: !player.alive,
    });

    io.to(match.id).emit('player_reconnected', { playerId: session.id });
  });

  on('vote_rematch', (data: unknown) => {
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

  on('leave_match', () => {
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

  on('time_sync', (data: { t: number }) => {
    socket.emit('time_sync_response', {
      clientTime: data.t,
      serverTime: Date.now(),
    });
  });

  on('disconnect', () => {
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

    matchLog(match.id).info({
      event: 'player_disconnected',
      playerId: session.id,
      phase: match.phase,
      reconnectTimeout: match.settings.reconnectTimeout,
    });

    io.to(match.id).emit('player_disconnected', {
      playerId: session.id,
      reconnectTimeout: match.settings.reconnectTimeout,
    });

    const reconnectMs = match.settings.reconnectTimeout * 1000;
    setTimeout(guarded('reconnect_window', match.id, () => {
      const current = getMatch(match.id);
      if (!current) return;

      const p = current.players.get(session.id);
      if (!p || p.connected) return;

      matchLog(current.id).info({
        event: 'reconnect_expired',
        playerId: session.id,
        phase: current.phase,
        tournamentId: current.tournamentId,
      });

      // In a tournament, eliminating them would spoil the round for everyone
      // else in the group. A bot takes the fleet over instead — same ships,
      // same damage, still alive — and hands it back if they reconnect.
      if (current.tournamentId && current.phase !== 'finished') {
        p.isBot = true;
        p.botSkill = 'veteran';
        matchLog(current.id).info({ event: 'bot_took_over', playerId: session.id });

        // If it's already their turn, nothing else will nudge the bot.
        if (
          current.phase === 'combat' &&
          current.turnOrder[current.activeTurnIndex] === session.id
        ) {
          scheduleBotTurn(io, current.id, session.id);
        }
        return;
      }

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
    }), reconnectMs);
    // Never rate limited: dropping a disconnect would leave the player marked
    // connected forever, stalling their match instead of opening a reconnect
    // window. Correctness, not courtesy.
  }, true);
}
