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

| Code | Description | Trigger |
|------|-------------|---------|
| `AUTH_FAILED` | Invalid or expired session token | Reconnect with a bad/expired token |
| `SESSION_EXPIRED` | Session has expired | Token past its TTL |

---

## Lobby

| Code | Description | Trigger |
|------|-------------|---------|
| `ROOM_NOT_FOUND` | Room does not exist | `join_room` with invalid invite code |
| `ROOM_FULL` | Room has reached max players | `join_room` when room is at capacity |
| `MATCH_IN_PROGRESS` | Match has already started | `join_room` after placement/combat began |
| `NOT_ENOUGH_PLAYERS` | Need at least 2 players to start | `start_game` with < 2 players |
| `NOT_HOST` | Only the host can start the game | Non-host sends `start_game` |
| `ALREADY_IN_MATCH` | Player is already in a match | `find_match` or `create_room` while in an active match |
| `MATCHMAKING_FAILED` | Could not find a match | Queue timeout or internal matchmaking error |

---

## Ship Placement

| Code | Description | Trigger |
|------|-------------|---------|
| `INVALID_PLACEMENT` | Ship placement violates rules | Ships out of bounds, self-overlapping, wrong sizes, or missing ships |
| `WRONG_PHASE` | Not in the placement phase | `place_ships` sent during lobby/combat/finished |
| `ALREADY_PLACED` | Ships have already been submitted | `place_ships` sent twice |

---

## Combat

| Code | Description | Trigger |
|------|-------------|---------|
| `NOT_YOUR_TURN` | It is not this player's turn | `fire_shot` when another player is active |
| `OUT_OF_BOUNDS` | Coordinates outside the board | `fire_shot` with x or y outside 1–boardSize |
| `ALREADY_FIRED` | Cell has already been targeted | `fire_shot` at a cell the player previously shot |
| `PLAYER_ELIMINATED` | Player has been eliminated | Any game action from an eliminated player |
| `WRONG_PHASE` | Not in the combat phase | `fire_shot` sent during lobby/placing/finished |

---

## Match / Reconnection

| Code | Description | Trigger |
|------|-------------|---------|
| `MATCH_NOT_FOUND` | Match does not exist | `rejoin_match` with invalid matchId |
| `RECONNECT_EXPIRED` | Reconnect window has passed | `rejoin_match` after the 30s window |
| `NOT_IN_MATCH` | Player was not part of this match | `rejoin_match` with a token that doesn't belong to the match |

---

## General

| Code | Description | Trigger |
|------|-------------|---------|
| `INTERNAL_ERROR` | Unexpected server error | Bug or unhandled state — logged server-side for investigation |
| `RATE_LIMITED` | Too many requests | Client sending actions faster than expected |
| `INVALID_PAYLOAD` | Malformed event payload | Missing required fields, wrong types |
