# Battleship Royale — Game Design Spec

> **MVP note:** This spec describes the full game vision. The MVP builds a 2-player, private-room-only version on a 10×10 board. Features marked *(deferred)* below are designed but not implemented in the first pass. See [ARCHITECTURE.md — What I'd Do Differently](./ARCHITECTURE.md#what-id-do-differently-with-more-time) for the full triage.

## Concept

A multiplayer spin on classic Battleship. Instead of two players with separate boards, all players place ships on **one shared ocean**. You can see your own ships but nobody else's. On your turn, you fire a shot — hits score points, sunk ships are revealed to everyone. Last captain standing wins.

---

## Players

- **Minimum:** 2
- **Maximum:** 6
- **Sweet spot:** 2–4

---

## Board

| Players | Board Size | Rationale |
|---------|-----------|-----------|
| 2       | 10×10     | Classic density, plenty of room to hide |
| 3–4 *(deferred)* | 12×12     | More space to avoid forced overlaps |
| 5–6 *(deferred)* | 15×15     | Keeps hit ratio interesting, not instant chaos |

Board size is determined by server based on player count when the match starts.

Coordinates are **1-indexed** (1 to `boardSize` for both axes). The UI displays rows as letters (A, B, C… up to O for 15×15) and columns as numbers. Over the wire, both axes are numeric: `{ x: 5, y: 2 }` means column 5, row B.

---

## Ships (Per Player)

| Ship         | Size | Count |
|--------------|------|-------|
| Carrier      | 5    | 1     |
| Battleship   | 4    | 1     |
| Destroyer    | 3    | 1     |
| Submarine    | 3    | 1     |
| Patrol Boat  | 2    | 1     |

**Total cells per player:** 17

Ships cannot overlap with your own ships. Ships **can** occupy the same cells as other players' ships (you don't know they're there). This is intentional — it creates moments where one shot hits multiple players.

---

## Game Phases

### Phase 0 — Lobby

Players create or join a match. Two modes:

- **Quick Match** *(deferred)*: Player joins a queue. Server pairs players when enough are waiting. Configurable target (default: 2).
- **Private Room:** Player creates a room, gets a 6-character invite code. Shares it with friends. Creator can start the game when at least 2 players have joined.

**State:** `waiting` → transitions to `placing` when match starts.

### Phase 1 — Ship Placement (Simultaneous)

All players place ships at the same time. 

- **Time limit:** 30 seconds
- Selected ship follows the mouse cursor. Click to place. Press **spacebar** to rotate between horizontal and vertical orientation before placing
- Client sends final ship positions to server
- Server validates: all ships placed, correct sizes, within bounds, no self-overlap
- If timer expires and a player hasn't placed all ships: **server auto-places remaining ships randomly**
- Once all players have valid placements (or timer expires), combat begins

**State:** `placing` → transitions to `combat` when all placements confirmed.

**Events:**
```
Client → Server:  place_ships    { ships: Ship[] }
Server → Client:  placement_started   { boardSize, timeLimit, ships (definitions) }
Server → Client:  player_ready   { playerId }
Server → Client:  combat_started { activePlayerId, turnTimeLimit }
```

### Phase 2 — Combat (Round-Robin Turns)

Players take turns firing one shot at the shared board.

**Turn rules:**
- Active player selects a cell and fires
- Server checks the cell against ALL players' ship positions
- Possible results:
  - **Miss** — no ship at that cell. Next player's turn.
  - **Hit** — one or more ships occupy that cell. Active player gets a **bonus turn**.
  - **Sunk** — a hit that completes the last remaining cell of a ship. That ship is revealed to everyone. Bonus turn still applies.
  - **Multi-hit** — the shot hits ships belonging to multiple players. All are marked as hit. Still one bonus turn.
- **Turn timer:** 15 seconds. If a player doesn't fire, a random valid cell is fired for them.
- **Player elimination:** When all of a player's ships are sunk, they're eliminated. Their ships are revealed to everyone.

**Turn order:** Determined randomly at match start. Eliminated players are skipped. If only one player remains, they win.

**Board views:** During combat, players switch between two views with **spacebar**:
- **Combat View** (default) — the shared board showing all shots fired, hits, misses, and revealed sunk ships. This is where you fire.
- **Fleet View** — your own ships and any damage they've taken. Read-only, no firing allowed.

**State:** `combat` → transitions to `finished` when one player remains or time limit reached.

**Events:**
```
Client → Server:  fire_shot      { x, y }
Server → Client:  shot_result    { x, y, playerId (who fired), results: HitResult[] }
Server → Client:  turn_change    { activePlayerId, turnNumber }
Server → Client:  ship_sunk      { playerId (owner), ship: Ship }
Server → Client:  player_eliminated  { playerId, ships: Ship[] }
```

**HitResult:**
```typescript
{
  targetPlayerId: string;
  hit: boolean;
  sunk: boolean;
  shipType?: string;     // only if sunk
}
```

### Phase 3 — Game Over

**Win conditions (in priority order):**
1. Last player with ships alive wins
2. If time limit reached (optional, configurable, default: off), most total hits wins
3. Tiebreaker: fewest shots fired (better accuracy)

**Events:**
```
Server → Client:  game_over  { 
  winner: playerId,
  rankings: PlayerResult[]
}
```

**PlayerResult:**
```typescript
{
  playerId: string;
  displayName: string;
  hits: number;
  misses: number;
  accuracy: number;        // hits / (hits + misses)
  shipsRemaining: number;
  eliminated: boolean;
  eliminatedAt?: number;   // turn number
}
```

After game over, players can:
- **Rematch** *(deferred)* — same players, new game. Each player votes yes/no.
  - **Timeout:** 60 seconds for all players to vote.
  - When a majority has voted yes, the timeout shortens to 10 seconds for remaining voters.
  - Players who don't vote within the timeout are removed to the lobby.
  - If all remaining voters accept, rematch starts immediately.
- **Return to lobby** — leave voluntarily, counts as a "no" vote.

---

## State Model

### Server-Side (Authoritative)

```typescript
interface MatchState {
  id: string;
  phase: 'waiting' | 'placing' | 'combat' | 'finished';
  boardSize: number;
  players: Map<string, PlayerState>;
  turnOrder: string[];           // player IDs in turn sequence
  activeTurnIndex: number;
  turnNumber: number;
  shots: Shot[];                 // complete history, public
  settings: MatchSettings;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

interface PlayerState {
  id: string;
  displayName: string;
  ships: Ship[];                 // PRIVATE — never sent to other players
  hits: number;
  misses: number;
  alive: boolean;
  connected: boolean;
  placementReady: boolean;
  disconnectedAt?: number;       // for reconnect timeout
}

interface Ship {
  type: string;
  cells: Cell[];                 // [{x, y}, ...] — computed from origin + direction
  hits: Cell[];                  // cells that have been hit
  sunk: boolean;
}

interface Shot {
  x: number;
  y: number;
  playerId: string;              // who fired
  results: HitResult[];          // what they hit
  turnNumber: number;
  timestamp: number;
}

interface MatchSettings {
  maxPlayers: number;
  placementTimeLimit: number;    // seconds
  turnTimeLimit: number;         // seconds
  matchTimeLimit?: number;       // seconds, optional
  reconnectTimeout: number;      // seconds, default 30
  isPrivate: boolean;
  inviteCode?: string;
}
```

### Client-Side (Filtered View)

Each client receives a **player-specific view**. The server NEVER sends other players' ship positions.

```typescript
interface PlayerView {
  matchId: string;
  phase: MatchPhase;
  boardSize: number;
  myShips: Ship[];               // full detail of own ships
  players: PublicPlayerInfo[];    // id, name, alive, hits, misses — no ships
  shots: Shot[];                 // full shot history (public info)
  sunkShips: RevealedShip[];     // ships that have been fully sunk (now public)
  activePlayerId: string;
  isMyTurn: boolean;
  turnNumber: number;
}

interface PublicPlayerInfo {
  id: string;
  displayName: string;
  alive: boolean;
  hits: number;
  misses: number;
  shipsRemaining: number;        // count only, no positions
  connected: boolean;
}
```

**Key guarantee:** `PlayerView` is constructed by the server's `getPlayerView(playerId)` function. Other players' ship positions are never sent over the wire. A cheating client inspecting WebSocket traffic sees nothing useful.

---

## Disconnection Handling

| Event | Behavior |
|-------|----------|
| Player disconnects during placement | 30s to reconnect. If timer expires, auto-place remaining ships. |
| Player disconnects during combat | 30s reconnect window. Their turns are skipped while disconnected. |
| Reconnect within window | Full state restored via `getPlayerView()`. Resume normal play. |
| Reconnect window expires | Player is eliminated. Ships are revealed. |
| All opponents disconnect | Last connected player wins. |

**Connection handshake:** `displayName` and session `token` are both sent via the Socket.IO auth handshake on connect. The server stores the name server-side. On reconnect, the token identifies the player — no need to re-send the name.

**Reconnection flow:**
1. On first connect, server issues a session token (sent via Socket.IO auth handshake). Client stores it in `sessionStorage`.
2. On reconnect, client sends the token in the Socket.IO auth handshake + `rejoin_match { matchId }`
3. Server validates the token, confirms the player was in that match, and checks the reconnect window
4. Server sends full `PlayerView` to restore client state

---

## Event Protocol Summary

### Client → Server

| Event | Payload | Phase |
|-------|---------|-------|
| `find_match` *(deferred)* | `{ maxPlayers? }` | lobby |
| `create_room` | `{}` | lobby |
| `join_room` | `{ inviteCode }` | lobby |
| `start_game` | `{}` | lobby (room creator only) |
| `place_ships` | `{ ships: ShipPlacement[] }` | placing |
| `fire_shot` | `{ x, y }` | combat |
| `rejoin_match` | `{ matchId }` | any |
| `leave_match` | `{}` | any |
| `vote_rematch` *(deferred)* | `{ accept: boolean }` | finished |
| `time_sync` | `{ t }` | any |

### Server → Client

| Event | Payload | Phase |
|-------|---------|-------|
| `session` | `{ token, playerId, displayName }` | on connect |
| `match_found` | `{ matchId, inviteCode, players, boardSize }` | lobby |
| `room_created` | `{ inviteCode, matchId }` | lobby |
| `player_joined` | `{ playerId, displayName }` | lobby |
| `placement_started` | `{ boardSize, timeLimit, shipDefs }` | placing |
| `player_ready` | `{ playerId }` | placing |
| `combat_started` | `{ turnOrder, activePlayerId, turnTimeLimit, turnEndsAt }` | placing → combat |
| `state_sync` | `PlayerView` | on rejoin |
| `shot_result` | `{ x, y, playerId, results }` | combat |
| `turn_change` | `{ activePlayerId, turnNumber, turnEndsAt }` | combat |
| `ship_sunk` | `{ ownerId, ship }` | combat |
| `player_eliminated` | `{ playerId, ships }` | combat |
| `player_disconnected` | `{ playerId, reconnectTimeout }` | any |
| `player_reconnected` | `{ playerId }` | any |
| `match_expired` | `{ matchId }` | on failed rejoin |
| `game_over` | `{ winner, rankings }` | combat → finished |
| `rematch_vote` *(deferred)* | `{ playerId, accept, votesFor, votesAgainst, votesRemaining }` | finished |
| `rematch_countdown` *(deferred)* | `{ timeout }` | finished |
| `rematch_starting` *(deferred)* | `{ matchId }` | finished → placing |
| `rematch_cancelled` *(deferred)* | `{}` | finished |
| `time_sync_response` | `{ clientTime, serverTime }` | any |
| `error` | `{ code, message }` | any |

---

## Validation Rules (Server-Side)

### Ship Placement
- All 5 ships must be placed
- Ships must be within board bounds
- Ships must be horizontal or vertical (no diagonal)
- Ships cannot overlap with the player's own ships
- Ship sizes must match definitions

### Shot Firing
- Must be the active player's turn
- Coordinates must be within board bounds
- Cannot fire at a cell you've already fired at
- Player must be alive

---

## Edge Cases

| Scenario | Resolution |
|----------|-----------|
| Player fires at cell with 2+ enemy ships | All ships are hit. One `shot_result` with multiple `HitResult` entries. One bonus turn (not one per hit). |
| Player fires at cell with own **live** ship | Legal shot. You never damage yourself. Miss unless an enemy ship also occupies the cell. |
| Player fires at cell with own sunk ship | Legal shot. Same as above — self ships are ignored for hit detection. |
| All remaining players disconnect simultaneously | Match is abandoned after all reconnect windows expire. No winner. |
| Player tries to rejoin after elimination | Rejected. They can spectate (future feature) or return to lobby. |
| Room creator disconnects before starting | Room stays open. Host role is not reassigned — the creator must reconnect to start the game. |
| Only 1 player in room and they start | Rejected. Minimum 2 players required. |