# Battleship Royale — Architecture

## Overview

```mermaid
graph TB
    subgraph Clients["CLIENTS — Vite + React + TS"]
        P1["Player 1"]
        P2["Player 2"]
        PN["Player N"]
    end

    P1 & P2 & PN -- "WebSocket (Socket.IO)" --> CL

    subgraph Server["GAME SERVER — Node.js + TypeScript"]
        CL["Connection Layer<br/>sessions · rooms · reconnection"]
        MM["MatchManager<br/>rooms · teams · rematch"]
        GE["GameEngine<br/>placement · combat · rules<br/>validation · win detection"]
        SM["StateManager<br/>match state · player views<br/>shot history · ship privacy"]

        CL --> MM --> GE --> SM
    end

    style Clients fill:#e8f4fd,stroke:#4a90d9
    style Server fill:#f0f7e8,stroke:#5a9e3f
```





## Stack


| Layer     | Choice                                                  |
| --------- | ------------------------------------------------------- |
| Server    | Node.js 22 + TypeScript + Socket.IO                     |
| Client    | React 19 + Vite + Zustand                               |
| Shared    | `@battleship/shared` — types and constants used by both |
| Logging   | pino → stdout + rotating file                           |
| Tests     | Vitest (unit), Node scripts over Socket.IO (smoke)      |
| Packaging | pnpm workspace, Docker Compose                          |


Node version is pinned in `.nvmrc`; pnpm comes from the root `packageManager` field via corepack.

---



## Project Structure

```
battleship-royale/
├── packages/
│   ├── shared/               # @battleship/shared — types + constants
│   │   └── src/
│   │       ├── types.ts      # MatchState, PlayerState, Ship, Shot, PlayerView, ErrorCode
│   │       └── constants.ts  # SHIP_DEFINITIONS, board sizing, timer defaults
│   ├── server/
│   │   ├── src/
│   │   │   ├── index.ts          # HTTP server, Socket.IO setup, /health, crash + shutdown
│   │   │   ├── connection.ts     # session middleware, token handshake, stale cleanup
│   │   │   ├── match-manager.ts  # room lifecycle, invite codes, teams, rematch reset
│   │   │   ├── matchmaking.ts    # quick match queue
│   │   │   ├── tournament.ts     # bracket, standings, points — pure over entrant ids
│   │   │   ├── state-manager.ts  # in-memory match store, getPlayerView()
│   │   │   ├── handlers.ts       # socket event handlers, error boundary
│   │   │   ├── logger.ts         # pino — stdout + rotating file, crash-safe
│   │   │   ├── rate-limit.ts     # per-socket token bucket
│   │   │   ├── timers.ts         # turn, placement, rematch and match-clock timers
│   │   │   └── engine/
│   │   │       ├── game-engine.ts  # pure game logic
│   │   │       └── bot.ts          # bot targeting, pure
│   │   └── Dockerfile
│   └── client/
│       └── src/
│           ├── App.tsx           # phase router (bracket/lobby/placing/combat/finished)
│           ├── socket.ts         # Socket.IO connection + event wiring
│           ├── store.ts          # Zustand store
│           ├── time-sync.ts      # server clock offset estimation
│           ├── screens/          # Lobby, Tournament, Placement, Combat, GameOver
│           ├── components/       # Board, Cell, ShipTray, PlayerList, Timer
│           └── hooks/            # useTimer, useKeyboardShortcut
├── scripts/smoke/            # end-to-end checks
├── .github/workflows/ci.yml
├── docker-compose.yml
└── docs/
```

`@battleship/shared` is linked with `workspace:*` and resolves through `dist/`, so `pnpm test` and `pnpm lint` build it first.

---



## Components



### Connection Layer

- Accepts connections, assigns anonymous session IDs (UUID v4)
- Display name arrives in the Socket.IO auth handshake
- Handles disconnect/reconnect: marks state, starts timers, restores sessions
- `/health` HTTP endpoint for load balancer readiness
- Sweeps sessions with no socket and no match after 24h

Sessions live in two in-memory maps — `sessions` (token → Session) and `sessionsByPlayerId` — so a session can be found by token on reconnect or by playerId when sending targeted events.

```typescript
// Client
const socket = io(url, {
  auth: { token: sessionStorage.getItem('sessionToken') ?? undefined, displayName },
});
```

On first connect the server issues a UUID token and emits `session { token, playerId, displayName }`. The client stores it in `sessionStorage` and sends it in the handshake on reconnect, along with `rejoin_match { matchId }`.

### MatchManager

Room lifecycle, team assignment, and resetting a finished match for a rematch. Two ways in.

**Private room:**

```mermaid
flowchart TD
    A["create_room"] --> B["Generate 6-char invite code"]
    B --> C["MatchState in 'waiting'"]
    C --> D["Creator joins Socket.IO room"]
    D --> E["room_created { inviteCode }"]

    F["join_room { inviteCode }"] --> G["Look up match by code"]
    G --> H["Join Socket.IO room"]
    H --> I["player_joined broadcast"]

    J["start_game<br/>(≥ 2 players; both sides staffed in teams mode)"] --> K["Placement phase"]
```



Host is tracked explicitly as `hostId`. If the host leaves before the match starts, the role passes to the next connected player and `host_changed` is broadcast.

**Quick match:** players waiting on the same mode and party size share a bucket; a bucket pops when it fills and the party goes straight into placement — no host, no waiting room. Teams parties round up to an even size and are balanced on seating. A search that hasn't filled in 60s is dropped. If players drop between queueing and seating, the match is torn down and survivors are re-queued.

The queue (`matchmaking.ts`) is plain operations over an in-memory map, isolated from the socket layer.

**Bots.** Ordinary players with no session. Hosts add them to a private room; a quick match that times out is backfilled with them rather than sending the player away. They place themselves when placement opens, fire about a second into their turn (the turn timer stays armed as a backstop), and pre-accept a rematch.

**Cleanup:** matches are removed once `finished` and empty. A 60s sweep collects abandoned matches, judged on **humans** — bots are permanently connected, so asking whether every *player* had gone would leave a bot match running forever with live timers. Note the sweep interval and the 60s staleness threshold compound: cleanup lands up to two minutes after the last human leaves. `clearMatchTimers()` clears all four timer slots.

### Tournament

A tournament is the first thing that outlives a match, so it lives in its own map beside `matches`, referenced back from `MatchState.tournamentId` / `roundIndex` so a finishing match can find its bracket.

```typescript
planRound(entrantIds, groupSize, shuffleFn?): string[][]
recordResult(t, matchId, result): boolean      // true when the round is done
computeStandings(t): TournamentStanding[]
```

Pure, with an injectable shuffle so a bracket runs deterministically in tests — the same seam `buildTurnOrder` has.

**Everything here handles entrant ids and never looks inside an entrant.** An `Entrant` carries `playerIds: string[]` — one player under the free-for-all format, a roster under a team format. `planRound`, `recordResult`, `computeStandings` and `pointsForPlace` would not change; only round *setup*, which turns a group into a match, knows an entrant is a single player. `format: 'ffa' | 'teams'` exists on the tournament with `'teams'` refused at creation, so the seam can't be mistaken for a working feature.

**Orchestration** sits in `handlers.ts`: a round opens one match per group through the existing `createRoom`, tags it, and starts it; `finishMatch` reports a tagged match's winner to the bracket instead of opening a rematch vote. Byes advance without a match. The tournament stores results, never a live pointer into a match that may already have been swept.

**Lifecycle.** Tournaments outlive their matches, so nothing existing would ever collect them — the same leak bots created for matches, one level up. `cleanupStaleTournaments` drops any whose human entrants have all disconnected, and finished ones after a 10-minute grace period so results can still be read. Judged on humans: a bracket of bots has nobody to show a result to.

### GameEngine

Pure functions — no state, no I/O, no networking.

```typescript
validatePlacement(boardSize, placements): Result<Ship[]>
shipsFromPlacements(placements): Ship[]        // lenient, for previews
processShot(state, playerId, x, y): Result<ShotOutcome>
checkElimination(player): boolean
checkGameOver(state): GameOverResult | null
resolveByTimeLimit(state): GameOverResult | null
autoPlaceShips(boardSize, existingPlacements, avoidCells?): ShipPlacement[]
buildTurnOrder(players, mode, shuffleFn?): string[]
alliesOf(state, playerId): string[]

// bot.ts
chooseShot(state, botId, skill, random?): Cell | null
```

**Mode is a parameter, not a fork.** Teams generalise two predicates free-for-all already had as special cases. `processShot` asks "can the shooter damage this target?" rather than "is this the shooter?"; the duplicate-shot rule asks "did anyone on your side fire here?" rather than "did you?". With no teams both reduce to the original question, so free-for-all behaviour is unchanged by construction.

**Turn order.** Free-for-all shuffles the field. Teams shuffle within each side then interleave, so one side can never fire twice in a row — without it a 3v1 remnant would get three shots per enemy shot. `shuffleFn` is injectable so the interleaving is tested deterministically.

**Auto-placement.** Largest ship first, random origin and orientation, then a brute-force scan of all valid positions. Largest-first avoids small ships consuming the only positions a carrier could use. `avoidCells` (teammates' cells) is honoured for the first 100 attempts and dropped for the next 100 — a preference, so a crowded board still resolves.

**Preview conversion.** `shipsFromPlacements` is the lenient counterpart to `validatePlacement`: it accepts a partial fleet and skips unknown types, because a teammate mid-placement legitimately has three ships still in the tray. It never validates bounds or overlap; the strict check happens on submit.

**Bot targeting.** Rookie fires blind; Veteran hunts at random until something connects then works orthogonally outward until that ship is dead. A hit that *sank* its ship stops generating leads, or the bot keeps poking at a wreck. In teams mode a teammate's hit is a lead and a teammate's shot counts as taken, since the duplicate rule spans the side.

**Collision detection.** Ships are arrays of `{x, y}` cells; hit detection is a linear scan over alive players' ships. 12 players × 5 ships × 5 cells = 300 comparisons.

### StateManager

Holds all match state in memory. Sole responsibility: never leak private information.

```typescript
export function getPlayerView(matchId: string, playerId: string): PlayerView | null
```

`getPlayerView()` is the only path data takes to a client. It never includes an opponent's ship positions.

**Ally intel** is the one deliberate widening, confined to a single block that adds `allyShips`, gated three ways: teams mode, the viewer has a team, **and the viewer is alive**. That last condition stops an eliminated player becoming an intel channel for whoever is sitting next to them. Spectators always receive `allyShips: []`.

The same rule governs `ally_placement` during placement (see below): it is sent to living teammates' sockets individually, never to the match room.

Clients apply ally damage incrementally from `shot_result`, so the full ally view is rebuilt only on events that already carry a `state_sync`.

```typescript
export function getSpectatorView(matchId: string): PlayerView | null
```

The public slice of a match for someone not in it, used by tournament spectating. `myShips: []`, `allyShips: []`, `isSpectator: true` — shots and sunk ships only, which are already public. No live position is ever included for anyone, and every match re-places fleets from scratch, so watching a future opponent's group reveals nothing.

Match state is roughly 5–10KB per match with full shot history. A server restart loses live matches.

### Client input

Two pointer models, one code path.

A **fine pointer** hovers to preview and clicks to commit — the original behaviour, unchanged.

A **coarse pointer** has no hover, so the first tap stands in for it: it aims and shows the preview, and only a second tap on the same cell commits. Tapping elsewhere re-aims rather than committing. `resolveTap` (`src/tap.ts`) is the whole decision, shared by placement and combat and unit tested.

The guard earns its place in combat: a cell is ~22px on a 390px-wide phone, half the 44px touch guidance, and firing can't be undone. In placement the aim tap sets the existing `hoverCell`, so the ghost, bounds check and ally-overlap warning all work with no extra state.

`useCoarsePointer` tracks the `pointerType` of the last `pointerdown` rather than querying device capabilities, so a touchscreen laptop follows whichever input the player just used instead of being locked into touch mode permanently.

The combat aim is tagged with the turn it was taken on and derived rather than cleared in an effect, so it can't survive into a later turn and fire at a cell chosen minutes ago.

---



## Game State Flow

```mermaid
flowchart TD
    subgraph Lobby["LOBBY"]
        CR["create_room / join_room / find_match"]
    end

    CR --> MM["MatchManager groups players"]

    subgraph Placement["PLACEMENT"]
        PS["placement_started"] --> PLACE["All players place simultaneously"]
        PLACE --> SHIPS["place_ships"] --> VALID["Server validates"]
        VALID --> READY["All ready OR timer expires"]
    end

    MM --> PS
    READY --> CS

    subgraph Combat["COMBAT"]
        CS["combat_started — turn rotation"]
        FIRE["fire_shot"] --> CHECK["Validate, check all damageable ships"]
        CHECK --> SR["shot_result broadcast"]
        CS --> FIRE

        SR --> HIT{"Result?"}
        HIT -->|Hit| BONUS["Bonus turn"] --> FIRE
        HIT -->|Miss| TC["turn_change"] --> FIRE
        HIT -->|Sunk| SUNK["ship_sunk"]
        SUNK --> ZERO{"Player has 0 ships?"}
        ZERO -->|No| BONUS
        ZERO -->|Yes| ELIM["player_eliminated"]
        ELIM --> LAST{"One side left?"}
        LAST -->|No| TC
    end

    subgraph Finished["FINISHED"]
        GO["game_over"] --> RM["rematch vote"]
    end

    LAST -->|Yes| GO
    CLOCK["match clock expires"] --> GO
```





### Sync strategy

Push model — clients never poll. Each state change broadcasts an event, and clients apply it to a local `PlayerView` copy:

1. `shot_result` → append to shots, update stats, apply damage to own and ally ships
2. `ship_sunk` → mark revealed
3. `turn_change` → update active player, reset turn timer
4. `player_eliminated` → mark dead, reveal their ships

A full `state_sync` is sent on rejoin, combat start, elimination and rematch. If a client's state ever diverges it can resync via `rejoin_match`.

The server processes one action at a time per match, so there are no race conditions to resolve.

---



## Disconnection & Reconnection

```mermaid
flowchart TD
    DC["Player disconnects"] --> MARK["Mark disconnected, record timestamp"]
    MARK --> EMIT["player_disconnected { playerId, reconnectTimeout }"]
    EMIT --> START["30-second countdown"]

    START --> CHOICE{"Reconnects in time?"}

    CHOICE -->|Yes| REJOIN["rejoin_match { matchId }"]
    REJOIN --> VALIDATE["Validate session, re-join room"]
    VALIDATE --> VIEW["Full PlayerView"] --> CONTINUE["Play resumes"]

    CHOICE -->|No| PHASE{"Phase?"}
    PHASE -->|waiting| DROP["Remove from roster, player_left"]
    PHASE -->|placing / combat| ELIM["Eliminate, reveal ships"]
```



Reconnect window is 30s, configurable per match in `MatchSettings`. Eliminated players may rejoin as spectators.

Backgrounded tabs are fine — timers are server-side, and the client keeps receiving events. If the socket does drop, the standard reconnect flow handles it.

---



## Timers

All timers are server-authoritative. Clients display approximate countdowns; the server's timer triggers the auto-action.

Four independent slots per match, all cleared by `clearMatchTimers()`:

```typescript
setTurnTimer / clearTurnTimer            // 15s, auto-fires a random valid cell
setPlacementTimer / clearPlacementTimer  // 30s, auto-places remaining ships
setRematchTimer / clearRematchTimer      // 60s, shortened to 10s on majority
setMatchTimer / clearMatchTimer          // optional whole-match clock
clearMatchTimers                         // all four
```

Every timer callback is wrapped in `guarded()` — see Error Handling.

### Client time sync

1. Client sends `time_sync { t: Date.now() }` on connect
2. Server responds `time_sync_response { clientTime, serverTime }`
3. `rtt = Date.now() - t`, `offset = serverTime - t - rtt / 2`
4. Client estimates server time as `Date.now() + offset`

~50–100ms accuracy, against a 15-second turn timer.

### Edge cases

- **Late shot vs. auto-fire:** the server processes whichever it handles first. In practice auto-fire wins and the late shot is rejected with `NOT_YOUR_TURN`.
- **Rejected shots keep their timer.** The turn timer is cleared only once a shot is *accepted*. Clearing it before validation let a player buy unlimited time by firing at an already-taken cell, and froze the match if they then stopped playing.
- **Disconnected player:** turn passes to them only if every survivor is disconnected; otherwise they're skipped. Their timer runs either way so auto-fire keeps the match moving.
- **Reconnecting mid-turn:** `turnEndsAt` and `matchEndsAt` come with the resync.

---



## Observability

Structured JSON via `pino` (`packages/server/src/logger.ts`). One `event` per line, a child logger binding `matchId`:

```json
{"level":"info","timestamp":"...","matchId":"abc123","event":"match_created","hostId":"p1","mode":"ffa","maxPlayers":4}
{"level":"info","timestamp":"...","matchId":"abc123","event":"shot_fired","playerId":"p1","x":3,"y":7,"hit":true,"hits":2,"turnNumber":9}
{"level":"warn","timestamp":"...","event":"action_rejected","code":"ALREADY_FIRED","playerId":"p2","matchId":"abc123"}
{"level":"info","timestamp":"...","matchId":"abc123","event":"match_finished","winner":"p1","winners":["p1"],"reason":"elimination","turns":24,"shots":91,"durationSec":187}
```

A match reconstructs from `match_created` to `match_finished`; that last line alone carries winner, reason, turns, shots and duration.

**Events:** `client_connected`, `session_created`, `match_created`, `player_joined`, `player_left`, `host_changed`, `queue_joined`, `queue_matched`, `queue_cancelled`, `queue_timeout`, `placement_started`, `placement_autofilled`, `combat_started`, `turn_expired`, `shot_fired`, `ship_sunk`, `player_eliminated`, `match_time_expired`, `match_finished`, `match_abandoned`, `player_disconnected`, `player_reconnected`, `reconnect_expired`, `rematch_started`, `rematch_cancelled`, `action_rejected`, `handler_failed`, `timer_failed`.

**Destinations.** stdout plus a rotating file (daily, 20MB cap, 14 files retained) under `LOG_DIR`. Tunable with `LOG_LEVEL`, `LOG_ROTATION_SIZE`, `LOG_RETENTION_FILES`.

Both are **in-process streams, not pino worker transports.** Worker transports can lose buffered lines when the process dies, which defeats the purpose of a crash log. In-process SonicBoom exposes `flushSync()`, so the fatal handler gets the last lines to disk — verified, `SIGKILL` mid-match loses nothing.

**Crash paths.** `uncaughtException` / `unhandledRejection` → log `fatal`, flush, exit 1. `SIGTERM` / `SIGINT` → log, close, flush, exit 0, with a 5s cap.

**Docker.** `/app/logs` is created and chowned before the image drops to `USER node`, mounted as a named volume.

---



## Error Handling

```typescript
interface GameError {
  code: ErrorCode;  // "NOT_YOUR_TURN"
  message: string;  // "It's not your turn"
}
```

- **Private.** Sent only to the player who caused them.
- **Non-destructive.** Never change state; a rejected shot doesn't consume a turn or stop its timer.
- **No exceptions for expected failures.** Engine functions return `{ ok: true, data } | { ok: false, error }`.



### Error boundary

Every client event registers through `safeOn()`, every `setTimeout` callback through `guarded()`. Both catch, log, and carry on; handler failures answer the sender with `INTERNAL_ERROR`.

The timer wrapper matters more than the socket one: turn expiry, placement auto-fill, the rematch deadline and the reconnect window all fire detached from any connection, so a throw there is an `uncaughtException` that would kill the process and every live match on it.

**Rejected actions are not errors.** Firing out of turn is normal traffic and logs at `warn` with its code. `error` is reserved for thrown exceptions.

See [Error Codes Reference](./error-codes.md).

---



## Security

**State privacy.** Ship positions live in `MatchState`; `getPlayerView()` is the only path out. A client inspecting WebSocket frames sees its own ships, its allies' ships in teams mode, all shots, and sunk ships — nothing else. Spectators never receive live positions.

**Input validation.** All server-side:

- Shots: within bounds, not a repeat (team-scoped in teams mode), player's turn, player alive
- Placement: all ships present, correct sizes, in bounds, no self-overlap
- Actions: correct phase, player in match
- Payloads: shape-checked before reaching game logic (`INVALID_PAYLOAD`)

**Rate limiting.** A token bucket per socket — 30 burst, 15/sec sustained, tunable with `RATE_LIMIT_CAPACITY` and `RATE_LIMIT_REFILL_PER_SEC`. Over-budget events are dropped, and `RATE_LIMITED` is returned at most once every 2s.

The budget exists to bound the **log**, more than the CPU. Every rejection writes an `action_rejected` line, so an unthrottled client wrote a line per event into the rotating file and pushed real match history out of retention. Measured: 1000 flooded events now produce 32 log lines instead of 1000.

That's also why the limiter's own notice is throttled — replying and logging on every blocked event would reproduce the flood it exists to stop.

`placement_preview` is exempt (its own 150ms guard; sharing the bucket would let streaming placements starve real actions), as is `disconnect` (dropping it would leave a player marked connected forever).

Per socket, not per client: someone opening many connections gets many buckets. See Gaps.

**Sessions.** UUIDv4 tokens, not guessable. Cleaned up after 24h of inactivity.

---



## Testing

**Unit (**`pnpm test`**).** Server: GameEngine, matchmaking queue, rate limiter, tournament bracket — pure, no mocking. Client: the tap resolver, plus component tests rendering the real screens in jsdom to drive the touch flow and the bracket. 160 tests across both packages.

**Smoke (**`pnpm smoke:ci`**).** `scripts/smoke/` drives a real server over Socket.IO, one client per player, playing whole matches out. `run.mjs` owns the server lifecycle. `pnpm smoke` targets an already-running server on 3001 for local iteration.

The tournament suite is what caught the turn order skipping a fleet a bot had taken over: the round still finished, so every weaker assertion passed.

Both run in CI. The smoke layer covers what unit tests structurally cannot — turn advance, timer state after a rejected shot, and what actually goes over the wire. It is what caught `fire_shot` clearing the turn timer before validating.

```
GameEngine
├── validatePlacement()      bounds, sizes, self-overlap, missing, diagonal
├── processShot()            miss · hit · sink · multi-hit · multi-elimination
│                            self ships · dead wreckage · friendly fire
│                            team-scoped vs per-player ALREADY_FIRED
│                            OUT_OF_BOUNDS · NOT_YOUR_TURN
├── checkElimination()       all sunk / ships remaining
├── checkGameOver()          last standing · contested → null
│                            teams: one side left → all survivors win
├── resolveByTimeLimit()     ffa most hits, tiebreak misses
│                            teams combined hits, tiebreak accuracy then ships
│                            living members only · always names a winner
├── buildTurnOrder()         ffa full field · teams ABAB · uneven · single side
├── shipsFromPlacements()    both orientations · partial fleet · unknown types
│                            no bounds or overlap enforcement
└── autoPlaceShips()         empty · partial · every board size (10/12/15)
                             avoid set honoured · still places when it can't be

MatchmakingQueue
├── holds until a party fills, then pops
├── seats in queue order, overflow waits
├── modes and party sizes in separate buckets
├── cancel / disconnect removes
└── expiry across all buckets

resolveTap (client)          # what a tap on a cell should do
├── fine pointer → always commits (hover already previewed)
├── coarse, nothing aimed → aim
├── coarse, same cell again → commit
└── coarse, different cell → re-aim, never fire

Touch flow (client)          # real screens in jsdom, real events
├── mouse click fires / places immediately
├── first tap aims — no shot, no placement, preview visible
├── second tap at the same cell commits
├── second tap elsewhere re-aims
├── taps ignored when it isn't your turn
└── synthetic mouseenter after a tap must not reach the ghost

Tournament                   # bracket, standings, points — injected shuffle
├── planRound()              every entrant in exactly one group
│                            sizes within one of each other · 5 → 3+2, not 4+1
│                            one group once the field fits · group size < 2 clamped
│                            survivors always fewer than entrants (2–32, sizes 2/3/4/6)
├── recordResult()           round completes only when every group has
│                            losers stamped with their round · byes advance unplayed
│                            hits accumulate across rounds · a replayed result ignored
├── computeStandings()       champion first · later exit outranks earlier
│                            hits then misses within a round · strict total order
├── pointsForPlace()         matches the table · descends · never below 1, past its end
└── cleanup()                keeps one someone is watching · drops one whose humans left
                             bots don't count as watchers · finished held for a TTL

Tournament screen (client)   # real screens in jsdom
├── lobby: code shown, host starts, guest gets no controls
├── a field of one can't start
├── Watch offered on a live group you aren't in — and nowhere else
├── tells you which round knocked you out
├── standings list every entrant with their points
└── routing: bracket between rounds, your own match takes over, back after

RateLimiter                  # injected clock, so these assert arithmetic
├── full burst allowed, next denied
├── refills at the configured rate
├── fractional accumulation (100ms at 15/sec is one token, not zero)
├── never banks past capacity while idle
├── a flood doesn't dig a hole that delays recovery
└── a backwards clock grants nothing
```

---



## Deployment

```bash
docker compose up --build
```

Two services. **server**: multi-stage build, `pnpm deploy --prod` prune, runs as `USER node`, `/health` healthcheck, logs to a named volume. **client**: multi-stage build, static `dist/` into `nginx:alpine`, proxies `/socket.io/` including WebSocket upgrades, falls back to `index.html`.

The client container waits for the server healthcheck.

**Deploying over live matches:** the process is killed and active matches are lost. Drain mode — stop accepting new matches, return 503 from `/health`, let in-flight matches finish or time out — is the next step; it's a flag gating match creation.

---



## Asset Delivery

nginx serves the Vite build. Content-hashed filenames, so bundles can be cached immutably and `index.html` on a short TTL. WebSocket traffic bypasses any CDN — it's stateful and goes direct.

Planned: CloudFront in front of the static assets. The Vite output is already CDN-ready; it's configuration, not architecture.

---



## Scaling Path



### Now

Single Node.js process handles matchmaking, game logic, state and connections:

- ~1,000 concurrent WebSocket connections per process
- ~300–500 simultaneous matches
- ~10MB memory for all match state



### 10,000 concurrent players

```mermaid
graph TB
    CDN["CDN<br/>static assets"]
    LB["Load Balancer<br/>sticky sessions"]
    N1["Node.js 1"]
    N2["Node.js 2"]
    NN["Node.js N"]
    Redis["Redis<br/>pub/sub · match registry<br/>queue · state backup"]

    CDN --> LB
    LB --> N1 & N2 & NN
    N1 & N2 & NN --> Redis
```



1. **Sticky sessions** — all players in a match must reach the same instance, since state is in-process. Route on a `matchId` cookie.
2. **Redis-backed matchmaking** — the queue moves to a Redis list; `matchmaking.ts` is already isolated for this swap. Invite codes move too so any instance can resolve them.
3. **Redis pub/sub** — not needed for current features (a match lives on one instance), but required for announcements, leaderboards or presence.
4. **State persistence** — serialise match state to Redis on change for crash recovery, ~1ms per write.



### 100,000+

Redis Cluster, horizontal autoscaling on connection count, regional deployment with region-aware matchmaking, match-state sharding (matches are already isolated), and metrics/alerting. The architecture doesn't change; the problems become operational.

### Message broker (planned)

For cross-match features — leaderboards, analytics, anti-cheat — the server would publish match events to Redis Streams or NATS alongside state changes, with consumers subscribing to what they care about. Plugs in as a side-channel without touching the existing event flow.

### Production observability (planned)

Prometheus + Grafana. Metrics: connection count (gauge), match creation rate, match duration (histogram), disconnect rate by phase, reconnect success rate, turn duration, `fire_shot` → `shot_result` latency. Logs shipped to Loki or Elasticsearch.

---



## Status


| Area           | State                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Player count   | 2–12, board scales 10×10 → 21×21 to hold density near 46%                                                                                               |
| Modes          | Free-for-all, and teams with 2, 3 or 4 fleets                                                                                                           |
| AI opponents   | Rookie and Veteran bots; hosts add them, quick match backfills with them                                                                                |
| Matchmaking    | Private rooms with invite codes, quick match queue with 60s timeout                                                                                     |
| Match clock    | Optional 5/10 minute cap; most hits wins, totalled per side in teams                                                                                    |
| Team placement | Allies see each other's fleets as they place, with overlaps flagged                                                                                     |
| Tournaments    | Free-for-all group knockout, 2–32 entrants; every entrant placed and scored                                                                             |
| Spectating     | Eliminated players spectate, and tournament entrants can watch any live group; no live ship data reaches them                                           |
| Rematch        | Vote-based, window shortens on majority                                                                                                                 |
| Disconnection  | 30s reconnect window, phase-aware; rejoin as spectator after elimination. In a tournament a bot takes the fleet instead, and hands it back on reconnect |
| Timers         | Server-authoritative, client syncs via `time_sync`                                                                                                      |
| Observability  | Structured JSON to stdout and a rotating file, flushed on crash                                                                                         |
| Error handling | Every socket event and timer callback behind a boundary                                                                                                 |
| Rate limiting  | Token bucket per socket, env-tunable                                                                                                                    |
| Touch / mobile | Two-stage tap, 44px targets, safe areas, no iOS focus zoom                                                                                              |
| CI             | Lint, unit tests, build, smoke tests on every push                                                                                                      |
| Persistence    | None — in-memory only                                                                                                                                   |




## Gaps


| Gap                 | Note                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Persistence         | A restart loses live matches                                                                                                    |
| Auth / profiles     | Anonymous sessions only, so no history or skill rating                                                                          |
| Connection flooding | Limiting is per socket, so opening many connections multiplies the budget. Needs per-IP limits and a trustworthy client address |
| Open spectating     | Only eliminated players can watch; no spectate-from-a-link                                                                      |
| Drain mode          | Deploys kill live matches                                                                                                       |
| CDN                 | Not configured                                                                                                                  |




## Planned

**Drag to place.** Touch currently aims with a tap; dragging a ship from the tray onto the board would feel more direct, at the cost of a gesture layer the two-stage tap doesn't need.

**Per-IP connection limiting.** Per-socket buckets don't stop someone opening many sockets. Needs a connection-rate guard and a concurrent-socket cap keyed on the client address — which means trusting `X-Forwarded-For` behind nginx and refusing to trust it otherwise, so it needs a `TRUST_PROXY` flag to be more than theatre.

**Open spectating.** A `role` field on the connection (`player` | `spectator`); the connection layer drops action events from spectators, and `getPlayerView()` already filters correctly. For large audiences, a fan-out relay so the game server isn't managing thousands of broadcast connections.

**Persistent profiles.** Lightweight auth (magic link or OAuth) unlocking match history, win/loss records, and skill-rated matchmaking — the queue is FIFO within a bucket and has no notion of who should play whom.

**Replay.** Shot history is already a deterministic event sequence; storing it enables replay and spectator rewind.

**Stronger bots.** A probability-density strategy — score every cell by how many ship placements could still cover it, fire at the densest. Genuinely strong, and a step up from hunt-and-target.

**Team pings.** Teams share intel but have no way to talk about it; a "focus here" ping on the shared board covers most of what voice would.

**Team tournament.** The bracket already handles entrants rather than players, so this is a mapping change: an entrant becomes a roster of up to 6, and a group of two entrants is a 6v6 match — 12 players, the existing cap, no capacity work. 16 teams of six falls out of the same code. What's missing is roster management in the tournament lobby (invite to a team, pick a fleet) and round setup that seeds a match with two rosters instead of N solo players.

**Season table.** `tournament_finished` already carries points per entrant in the shape a season layer needs; summing several events across time needs persistence and identity, both of which are gaps above.