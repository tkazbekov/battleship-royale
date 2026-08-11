# Battleship Royale — Error Codes

All errors are delivered via the `error` Socket.IO event, to the player who caused them only — never broadcast to the room.

Every rejection is logged server-side at `warn` with its code, player and match (`event: "action_rejected"`). `error`-level lines are reserved for thrown exceptions, so the level genuinely means "a bug ran here".

`RATE_LIMITED` is the exception to both: limited events are **dropped**, not queued or answered individually, and the code is returned at most once every 2 seconds per socket. Replying to every blocked event would make the response the flood. `placement_preview` and `disconnect` are never limited — the first has its own interval guard, the second must always be processed or the player stays marked connected.

```typescript
interface GameError {
  code: string;
  message: string;
}
```

---

## Connection

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `AUTH_FAILED` | Invalid or expired session token | Reconnect with a bad/expired token | *Reserved* — current middleware creates a new session instead of rejecting |
| `SESSION_EXPIRED` | Session has expired | Token past its TTL | *Reserved* — stale sessions are silently cleaned up |

---

## Lobby

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `ROOM_NOT_FOUND` | Room does not exist | `join_room` with invalid invite code | Active |
| `ROOM_FULL` | Room has reached max players | `join_room` when room is at capacity | Active |
| `MATCH_IN_PROGRESS` | Match has already started | `join_room` after placement/combat began | Active |
| `NOT_ENOUGH_PLAYERS` | Need at least 2 players to start | `start_game` with < 2 players | Active |
| `NOT_HOST` | Only the host can start the game | Non-host sends `start_game` | Active |
| `ALREADY_IN_MATCH` | Player is already in a match | `create_room`, `join_room`, or `rejoin_match` while in an active match, or `find_match` while already queued | Active |
| `MATCHMAKING_FAILED` | Could not find a match | A quick match party lost too many players between queueing and seating; survivors are re-queued | Active |

A search that simply never fills is not an error — after 60 seconds the server emits `match_search_timeout` and the player returns to the lobby.

---

## Teams

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `INVALID_TEAM` | No such team, or the match isn't a team match | `set_team` / `auto_balance_teams` in a free-for-all, or with a team id other than `A`/`B` | Active |
| `TEAM_FULL` | That fleet has no room | `set_team` for a side already holding half the room | Active |
| `TEAMS_UNBALANCED` | A fleet has no captains | `start_game` in teams mode with one side empty | Active |

---

## Ship Placement

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `INVALID_PLACEMENT` | Ship placement violates rules | Ships out of bounds, self-overlapping, wrong sizes, or missing ships | Active |
| `WRONG_PHASE` | Not in the expected phase | `place_ships` or `fire_shot` sent during wrong phase | Active |
| `ALREADY_PLACED` | Ships have already been submitted | `place_ships` sent twice | Active |

---

## Combat

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `NOT_YOUR_TURN` | It is not this player's turn | `fire_shot` when another player is active | Active |
| `OUT_OF_BOUNDS` | Coordinates outside the board | `fire_shot` with x or y outside 1–boardSize | Active |
| `ALREADY_FIRED` | Cell has already been targeted | `fire_shot` at a cell already taken — by the player in a free-for-all, or by anyone on their team in teams mode | Active |
| `PLAYER_ELIMINATED` | Player has been eliminated | `fire_shot` from an eliminated player. They keep receiving the match feed as a spectator | Active |

A rejected shot never consumes the turn, and never stops the turn timer — the
player keeps whatever time was left to fire a legal shot.

---

## Rematch

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `ALREADY_VOTED` | This player already answered | A second `vote_rematch` from the same player | Active |
| `WRONG_PHASE` | No rematch vote is open | `vote_rematch` outside the post-match window | Active |

---

## Tournament

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `TOURNAMENT_NOT_FOUND` | No such tournament | `join_tournament` with an unknown code, or a tournament event from a player who isn't in one | Active |
| `TOURNAMENT_IN_PROGRESS` | Already started | `join_tournament` or a host setting change after the first round opened | Active |
| `TOURNAMENT_FULL` | At the entrant cap | `join_tournament` or `add_tournament_bot` at 32 entrants | Active |
| `UNSUPPORTED_FORMAT` | Format not implemented | `create_tournament` with `format: 'teams'`. Refused outright rather than silently downgraded to free-for-all | Active |
| `NOT_HOST` | Host-only action | `add_tournament_bot`, `remove_tournament_bot` or `start_tournament` from a guest | Active |
| `NOT_ENOUGH_PLAYERS` | Field of one | `start_tournament` with fewer than 2 entrants | Active |
| `ALREADY_IN_MATCH` | Already committed | `create_tournament`/`join_tournament` while in a match or another tournament, or `spectate_match` on a match you're playing in | Active |
| `MATCH_NOT_FOUND` | Not watchable | `spectate_match` for a match outside your tournament | Active |

---

## Match / Reconnection

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `MATCH_NOT_FOUND` | Match does not exist | `rejoin_match` with invalid matchId | Active |
| `RECONNECT_EXPIRED` | Reconnect window has passed | `rejoin_match` after the 30s window | *Reserved* — server eliminates the player directly without emitting this code. The player may still rejoin as a spectator |
| `NOT_IN_MATCH` | Player was not part of this match | `rejoin_match` with a token that doesn't belong to the match | Active |

---

## General

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `INTERNAL_ERROR` | Unexpected server error | A handler threw. Caught by the error boundary, logged at `error` with the event name, player and match, and answered with this generic code | Active |
| `RATE_LIMITED` | Too many requests | A socket exceeded its inbound event budget (30 burst, 15/sec) | Active |
| `INVALID_PAYLOAD` | Malformed event payload | Missing required fields, wrong types | Active — every client event is shape-checked before it reaches game logic |
