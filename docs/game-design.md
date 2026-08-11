# Battleship Royale — Game Design Spec

## Concept

A multiplayer spin on classic Battleship. Instead of two players with separate boards, all players place ships on **one shared ocean**. You can see your own ships but nobody else's. On your turn, you fire a shot — hits score points, sunk ships are revealed to everyone.

Two modes:

- **Free-for-all** — everyone for themselves. Last captain standing wins.
- **Teams** — 2, 3 or 4 fleets. Teammates can't damage each other, see each other's ships, and share one shot map. Last fleet standing wins.

Matches can be played standalone or as rounds of a **free-for-all tournament** — see below.

---

## Players

- **Minimum:** 2
- **Maximum:** 12
- **Sweet spot:** 2–6

Teams mode splits the room into 2, 3 or 4 fleets — Red (A), Blue (B), Green (C), Gold (D) — chosen by the host. At 12 players that's 6v6, 4v4v4 or 3v3v3. Sides fill evenly as players join and the host can re-balance; every fleet in play must have at least one captain before the match can start. Uneven sides (3v1) are allowed — the turn order handles them, see below.

**Bots** fill any empty seat. The host adds Rookie (fires blind) or Veteran (hunts outward from a hit) opponents, and a quick match that finds nobody backfills with them rather than giving up.

---

## Board

Board size is determined by the server from the final player count when the match starts.

| Players | Board Size | Density |
|---------|-----------|---------|
| 2       | 10×10     | 34% |
| 3–4     | 12×12     | 47% |
| 5–6     | 15×15     | 45% |
| 7–9     | 18×18     | 47% |
| 10–12   | 21×21     | 46% |

Density is ship cells over board cells, and it governs how often a shot lands. Holding it near 46% is what keeps a 12-player match feeling like a 6-player one rather than a slog.

Coordinates are **1-indexed** (1 to `boardSize` for both axes). The UI displays rows as letters (A, B, C… up to U for 21×21) and columns as numbers. Over the wire, both axes are numeric: `{ x: 5, y: 2 }` means column 5, row B.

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

Ships cannot overlap with your own ships. Ships **can** occupy the same cells as other players' ships (you don't know they're there — though in teams mode you do know where your allies are). This is intentional — it creates moments where one shot hits multiple players.

---

## Game Phases

### Phase 0 — Lobby

Players create or join a match. Two routes in:

- **Quick Match:** Player joins a queue keyed by mode and party size. The server seats a party as soon as one fills and drops it straight into placement — there is no host and nothing to wait for, so quick matches skip the waiting room. Teams parties are rounded up to a whole number of sides and auto-balanced on seating. The waiting count updates live as others join or leave the same bucket, and a search that hasn't filled within **60 seconds** is backfilled with bots and started rather than sending the player away.
- **Private Room:** Player creates a room, picks the mode, fleet count, room size (2–12) and match clock, and gets a 6-character invite code. Shares it with friends. The host starts the game once at least 2 players have joined.

**Host:** the creator of a private room. If they leave before the match starts, the role passes to the next connected player (`host_changed`). Quick matches assign a nominal host but never wait on them.

**State:** `waiting` → transitions to `placing` when match starts.

### Phase 1 — Ship Placement (Simultaneous)

All players place ships at the same time. 

- **Time limit:** 30 seconds
- Selected ship follows the mouse cursor. Click to place. Press **spacebar** to rotate between horizontal and vertical orientation before placing
- Client sends final ship positions to server
- Server validates: all ships placed, correct sizes, within bounds, no self-overlap
- If timer expires and a player hasn't placed all ships: **server auto-places remaining ships randomly**, preferring cells a teammate isn't using. Preference only — a crowded board still resolves rather than failing
- In teams mode, placements stream to teammates as they're made (see Team rules)
- Once all players have valid placements (or timer expires), combat begins

**State:** `placing` → transitions to `combat` when all placements confirmed.

### Phase 2 — Combat (Round-Robin Turns)

Players take turns firing one shot at the shared board.

**Turn rules:**
- Active player selects a cell and fires
- Server checks the cell against every player's ships that the shooter is allowed to damage
- Possible results:
  - **Miss** — no damageable ship at that cell. Next player's turn.
  - **Hit** — one or more ships occupy that cell. Active player gets a **bonus turn**.
  - **Sunk** — a hit that completes the last remaining cell of a ship. That ship is revealed to everyone. Bonus turn still applies.
  - **Multi-hit** — the shot hits ships belonging to multiple players. All are marked as hit. Still one bonus turn, not one per hit.
- **Turn timer:** 15 seconds. If a player doesn't fire, a random valid cell is fired for them. A rejected shot neither consumes the turn nor stops the timer.
- **Player elimination:** When all of a player's ships are sunk, they're eliminated. Their ships are revealed to everyone and they become a spectator.

**Turn order:** Fixed at match start and unchanged thereafter. Eliminated players are skipped.

- *Free-for-all:* a plain shuffle of the field.
- *Teams:* each side is shuffled independently, then interleaved (A, B, A, B — or A, B, C with three fleets) so one side can never fire twice in a row. With uneven sides the shorter one runs out and the longer side takes the remaining slots — without the interleave a 3v1 remnant would get three shots per enemy shot.

### Team rules

- **No friendly fire.** You never damage yourself, and you never damage your own side. A shot landing on a teammate's cell is a plain miss; if an enemy also occupies that cell, only the enemy takes the hit.
- **Shared intel.** You see your teammates' full fleets — positions, damage and all — and their shots appear on your combat board. This starts during placement: allies appear on your board as they put ships down, dashed while provisional and solid once they submit.
- **Overlapping an ally is allowed but flagged.** Stacking fleets means one enemy shot damages both of you, so overlapping cells are highlighted and the ship tray warns — but the placement stands. Only your own ships still can't overlap.
- **Shared shot map.** The duplicate-shot rule spans the team. Firing at a cell an ally already took is rejected, because with shared intel it would burn a turn on information the team already has.
- **Shared fate.** The match ends when one side has no captains left, and every survivor on that side wins.

### Spectating

An eliminated player stays in the room and keeps receiving the public match feed — shots, sinkings, eliminations, the result — rather than being dropped. They can't fire, and they can rejoin as a spectator after a disconnect.

Spectators are **never** sent live ship positions, including their old teammates'. Being knocked out must not turn a player into an intel channel for whoever they're sitting next to.

**Board views:** During combat, players switch between two views with **spacebar**:
- **Combat View** (default) — the shared board showing all shots fired, hits, misses, and revealed sunk ships. This is where you fire.
- **Fleet View** — your own ships and any damage they've taken. Read-only, no firing allowed.

**State:** `combat` → transitions to `finished` when one side remains or the match clock expires.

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
1. Free-for-all: the last player with ships alive wins. Teams: the last side with any captain alive wins, and every survivor on it is a winner.
2. If the match clock runs out (optional, host-selected, default: off) — see below.

Rankings put survivors first, then the winning side, then order by hits and fewest misses. `game_over` carries a `reason` of `elimination` or `time_limit`.

### Free-for-all tournament

A bracket of ordinary free-for-all matches. Entrants are split into groups; each group plays one match and its last captain standing goes through. Survivors are regrouped and play again until one is left.

- **Field:** 2–32 entrants, humans and bots mixed. The host sets the group size (2–12, default 4).
- **Rounds:** groups are dealt round-robin, so sizes differ by at most one — 5 entrants make a 3 and a 2, never a 4 and a 1. A group of one is a bye and advances unplayed. Survivors per round are `ceil(n / groupSize)`, always fewer than the field, so the bracket terminates.
- **Inside a group** nothing changes: placement, combat, the match clock and elimination work exactly as they do standalone.
- **No rematch vote.** A tournament match ends straight into the bracket — what happens next is the bracket's decision.
- **Spectating** widens: between rounds you can watch any live group, not just one you were knocked out of. Spectators see shot history and sunk ships only, and every round re-places fleets from scratch, so watching a future opponent reveals nothing about where their ships will be.

**Dropouts hand over.** In a standalone match the 30s reconnect window ends in elimination. In a tournament that would spoil the round for everyone else in the group, so the player is converted to a Veteran bot instead — same ships, same damage, still alive. Reconnecting within the round takes the fleet back mid-match. They remain an entrant and keep their standing.

**Standings and points.** Every entrant is placed, not just the champion:

1. Champion first.
2. Then a later exit beats an earlier one — how far you got is the primary signal.
3. Within a round: more hits, then fewer misses.
4. Display name as a final tiebreak, so the order never depends on iteration.

Points come from a fixed table by place — `15, 10, 7, 5, 4, 3, 2, 2, 1, 1, 1, 1`, and 1 for anything below. Fixed rather than scaled by field size, so a win is worth the same wherever it happens and results stay comparable across events — what a meta-tournament summing several events depends on. Everyone scores at least 1.

Bots are entrants and score like anyone else; a human whose fleet a bot took over keeps their identity, stats and points.

### Match Clock *(optional)*

The host picks **Off**, **5 minutes** or **10 minutes** when creating a room; Off is the default and quick matches are always uncapped. The clock starts when combat begins, is server-authoritative like every other timer, and is re-armed fresh on a rematch rather than carried over.

When it expires the match is decided on the board as it stands — someone is still winning when the buzzer goes:

| Mode | Winner | Tiebreak |
|------|--------|----------|
| Free-for-all | Most hits among the living | Fewest misses |
| Teams | The side with the higher **combined** hits | Combined accuracy, then ships remaining |

Only living players count toward a side's total, so a dead star player can't carry a wiped-out fleet.

**PlayerResult:**
```typescript
{
  playerId: string;
  displayName: string;
  teamId?: 'A' | 'B';
  hits: number;
  misses: number;
  accuracy: number;        // hits / (hits + misses)
  shipsRemaining: number;
  eliminated: boolean;
  eliminatedAt?: number;   // turn number
}
```

After game over, players can:
- **Rematch** — same players, teams and settings, new game. Each player votes yes/no.
  - **Timeout:** 60 seconds for all players to vote.
  - When a majority has voted yes, the timeout shortens to 10 seconds for remaining voters.
  - Players who don't vote within the timeout are removed to the lobby.
  - Once everyone has answered — or the clock runs out — the rematch starts with whoever accepted, provided at least 2 did. Otherwise it's cancelled and everyone returns to the lobby.
  - A rematch reuses the match id, so the invite code stays valid. Board size is recomputed, since the field may have shrunk.
- **Return to lobby** — leave voluntarily, counts as a "no" vote.

---

## State Model

### Server-Side (Authoritative)

```typescript
interface MatchState {
  id: string;
  phase: 'waiting' | 'placing' | 'combat' | 'finished';
  boardSize: number;
  hostId: string;
  players: Map<string, PlayerState>;
  turnOrder: string[];           // player IDs in turn sequence
  activeTurnIndex: number;
  turnNumber: number;
  shots: Shot[];                 // complete history, public
  settings: MatchSettings;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  rematch?: RematchState;        // present only while a vote is open
}

interface PlayerState {
  id: string;
  displayName: string;
  teamId?: 'A' | 'B';            // teams mode only
  ships: Ship[];                 // PRIVATE — sent only to the owner and, in
                                 // teams mode, their living teammates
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
  mode: 'ffa' | 'teams';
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
  hostId: string;
  maxPlayers: number;
  mode: MatchMode;
  myTeamId?: 'A' | 'B';
  allyShips: RevealedShip[];     // teammates' live fleets — teams mode, and
                                 // only while this player is alive
  allyIds: string[];
  isSpectator: boolean;          // eliminated: read-only, no live ship data
}

interface PublicPlayerInfo {
  id: string;
  displayName: string;
  teamId?: 'A' | 'B';
  alive: boolean;
  hits: number;
  misses: number;
  shipsRemaining: number;        // count only, no positions
  connected: boolean;
}
```

**Key guarantee:** `PlayerView` is constructed by the server's `getPlayerView(playerId)` function. Opponents' ship positions are never sent over the wire. A cheating client inspecting WebSocket traffic sees its own fleet, its allies' fleets in teams mode, all shots, and sunk ships — nothing else.

`allyShips` is the only path by which ship data reaches anyone but its owner, and it goes sideways within a team only: never to an opponent, and never to a spectator.

---

## Disconnection Handling

| Event | Behavior |
|-------|----------|
| Player disconnects during placement | 30s to reconnect. If timer expires, auto-place remaining ships. |
| Player disconnects during combat | 30s reconnect window. Their turns are skipped while disconnected. |
| Reconnect within window | Full state restored via `getPlayerView()`. Resume normal play. |
| Reconnect window expires during `waiting` | Player is dropped from the roster — there is no fleet to eliminate. `player_left` is broadcast, and the host passes on if it was them. |
| Reconnect window expires during `placing`/`combat` | Player is eliminated. Ships are revealed. |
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
| `find_match` | `{ maxPlayers?, mode?, teamCount? }` | lobby |
| `cancel_match_search` | `{ mode?, target? }` | lobby (while queued) |
| `create_room` | `{ maxPlayers?, mode?, teamCount?, matchTimeLimit? }` | lobby |
| `add_bot` | `{ skill?: 'rookie' \| 'veteran' }` | waiting (host only) |
| `remove_bot` | `{ playerId }` | waiting (host only) |
| `join_room` | `{ inviteCode }` | lobby |
| `set_team` | `{ teamId: 'A' \| 'B' }` | waiting (teams only) |
| `auto_balance_teams` | `{}` | waiting (host only, teams only) |
| `start_game` | `{}` | waiting (host only) |
| `placement_preview` | `{ ships: ShipPlacement[] }` | placing (teams only, throttled) |
| `place_ships` | `{ ships: ShipPlacement[] }` | placing |
| `fire_shot` | `{ x, y }` | combat |
| `rejoin_match` | `{ matchId }` | any |
| `leave_match` | `{}` | any |
| `vote_rematch` | `{ accept: boolean }` | finished |
| `time_sync` | `{ t }` | any |
| `create_tournament` | `{ format: 'ffa', groupSize?, matchTimeLimit? }` | lobby |
| `join_tournament` | `{ code }` | lobby |
| `add_tournament_bot` | `{}` | tournament lobby (host only) |
| `remove_tournament_bot` | `{ entrantId }` | tournament lobby (host only) |
| `start_tournament` | `{}` | tournament lobby (host only) |
| `spectate_match` | `{ matchId }` | tournament running (a match you're not in) |
| `leave_tournament` | `{}` | any |

### Server → Client

| Event | Payload | Phase |
|-------|---------|-------|
| `session` | `{ token, playerId, displayName }` | on connect |
| `match_search_started` | `{ mode, target, waiting }` | lobby |
| `match_search_update` | `{ waiting, target }` | lobby (bucket occupancy changed) |
| `match_search_cancelled` | `{}` | lobby |
| `match_search_timeout` | `{ mode, target, waitedMs }` | lobby (search gave up) |
| `match_found` | `{ matchId, inviteCode, players, boardSize, maxPlayers, mode, hostId }` | lobby |
| `room_created` | `{ inviteCode, matchId, maxPlayers, mode, players }` | lobby |
| `player_joined` | `{ playerId, displayName, teamId? }` | lobby |
| `player_left` | `{ playerId }` | waiting / finished |
| `host_changed` | `{ hostId }` | waiting |
| `roster_updated` | `{ players }` | waiting (after a team change) |
| `placement_started` | `{ boardSize, timeLimit, shipDefs }` | placing |
| `player_ready` | `{ playerId }` | placing |
| `ally_placement` | `{ playerId, ships, confirmed }` | placing (to living teammates only) |
| `combat_started` | `{ turnOrder, activePlayerId, turnTimeLimit, turnEndsAt, matchEndsAt }` | placing → combat |
| `state_sync` | `PlayerView` | on rejoin, combat start, elimination, rematch |
| `shot_result` | `Shot` — `{ x, y, playerId, results, turnNumber, timestamp }` | combat |
| `turn_change` | `{ activePlayerId, turnNumber, turnEndsAt }` | combat |
| `ship_sunk` | `{ ownerId, ship }` | combat |
| `player_eliminated` | `{ playerId, ships }` | combat |
| `player_disconnected` | `{ playerId, reconnectTimeout }` | any |
| `player_reconnected` | `{ playerId }` | any |
| `match_expired` | `{ matchId }` | on failed rejoin |
| `match_abandoned` | `{ matchId }` | when nobody is left alive to win |
| `game_over` | `{ winner, winners, winnerTeamId?, reason, rankings, rematchTimeout? }` | combat → finished. `rematchTimeout` is absent in a tournament match |
| `rematch_vote` | `{ playerId, accept, votesFor, votesAgainst, votesRemaining }` | finished |
| `rematch_countdown` | `{ timeout }` | finished (majority reached) |
| `rematch_starting` | `{ matchId }` | finished → placing |
| `rematch_cancelled` | `{}` | finished |
| `tournament_state` | `TournamentView` — bracket, entrants, `myMatchId` | tournament (per viewer) |
| `tournament_finished` | `{ championId, standings }` | tournament → finished |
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
- Cannot fire at a cell already taken — by you in a free-for-all, by anyone on your team in teams mode
- Player must be alive (eliminated players are spectators)

### Lobby
- Room size is clamped to 2–12
- Teams mode requires at least one captain on each side to start
- A side cannot exceed half the room size

---

## Edge Cases

| Scenario | Resolution |
|----------|-----------|
| Player fires at cell with 2+ enemy ships | All ships are hit. One `shot_result` with multiple `HitResult` entries. One bonus turn (not one per hit). |
| Player fires at cell with own **live** ship | Legal shot. You never damage yourself. Miss unless an enemy ship also occupies the cell. |
| Player fires at cell with own sunk ship | Legal shot. Same as above — self ships are ignored for hit detection. |
| Player fires at cell with a teammate's ship | Legal shot, no damage to the teammate. If an enemy shares the cell, only the enemy is hit. |
| Teammate fires at a cell an ally already took | Rejected with `ALREADY_FIRED`. The team shares one shot map. |
| Rejected shot (any reason) | Turn is not consumed and the turn timer keeps running. The player fires again with the time they had left. |
| All remaining players disconnect simultaneously | Match is abandoned after all reconnect windows expire. No winner — `match_abandoned` is broadcast rather than leaving the room frozen. |
| Every survivor is disconnected but their windows haven't expired | The turn still passes to one of them; their timer runs and auto-fire keeps the match moving. |
| Player tries to rejoin after elimination | Allowed, as a spectator. Full public state is restored; no live ship positions. |
| Room creator disconnects before starting | Host passes to the next connected player and `host_changed` is broadcast, so the room isn't stuck waiting on someone who left. |
| Only 1 player in room and they start | Rejected. Minimum 2 players required. |
| Teams match started with an empty side | Rejected with `TEAMS_UNBALANCED`. |
| Quick match party loses players before seating | Match is torn down and the survivors are re-queued rather than started into a dead room. |
| Fewer than 2 players accept a rematch | Cancelled. Everyone returns to the lobby. |