# Battleship Royale — Error Codes

All errors are delivered via the `error` Socket.IO event.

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
| `ALREADY_IN_MATCH` | Player is already in a match | `create_room`, `join_room`, or `rejoin_match` while in an active match | Active |
| `MATCHMAKING_FAILED` | Could not find a match | Queue timeout or internal matchmaking error | *Reserved* — no matchmaking queue in MVP |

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
| `ALREADY_FIRED` | Cell has already been targeted | `fire_shot` at a cell the player previously shot | Active |
| `PLAYER_ELIMINATED` | Player has been eliminated | Any game action from an eliminated player | Active |

---

## Match / Reconnection

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `MATCH_NOT_FOUND` | Match does not exist | `rejoin_match` with invalid matchId | Active |
| `RECONNECT_EXPIRED` | Reconnect window has passed | `rejoin_match` after the 30s window | *Reserved* — server eliminates the player directly without emitting this code |
| `NOT_IN_MATCH` | Player was not part of this match | `rejoin_match` with a token that doesn't belong to the match | Active |

---

## General

| Code | Description | Trigger | Status |
|------|-------------|---------|--------|
| `INTERNAL_ERROR` | Unexpected server error | Bug or unhandled state — logged server-side for investigation | Active |
| `RATE_LIMITED` | Too many requests | Client sending actions faster than expected | *Reserved* — not yet implemented |
| `INVALID_PAYLOAD` | Malformed event payload | Missing required fields, wrong types | *Reserved* — not yet implemented |
