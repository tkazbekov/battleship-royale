# Battleship Royale — Architecture

## High-Level Overview

```mermaid
graph TB
    subgraph Clients["CLIENTS — Vite + React + TS"]
        P1["Player 1"]
        P2["Player 2"]
        PN["Player N"]
    end

    P1 & P2 & PN -- "WebSocket (Socket.IO)" --> CL

    subgraph Server["GAME SERVER — Node.js + TypeScript"]
        CL["Connection Layer<br/>auth · rooms · reconnection"]
        MM["MatchManager<br/>queue · create · join · end"]
        GE["GameEngine<br/>placement · combat · rules<br/>validation · win detection"]
        SM["StateManager<br/>match state · player views<br/>shot history · ship privacy"]

        CL --> MM --> GE --> SM
    end

    style Clients fill:#e8f4fd,stroke:#4a90d9
    style Server fill:#f0f7e8,stroke:#5a9e3f
```

---

## Technology Choices

### Server: Node.js + TypeScript + Socket.IO

**Why not Nakama?** Nakama is great for production games, but for this challenge it hides the interesting decisions behind its abstractions (CockroachDB dependency, runtime bundling, opaque match lifecycle). A custom Node.js server lets us own every layer and show the reasoning behind each.

**Why Socket.IO over raw WebSockets?** Socket.IO provides three things we'd otherwise build ourselves: automatic reconnection with backoff, room-based broadcasting (maps directly to our match concept), and transport fallback for restrictive networks. The overhead is negligible and the abstraction is thin enough that we're still making all the protocol decisions.

**Why TypeScript everywhere?** Shared type definitions between client and server. `GameState`, `Shot`, `Ship`, `PlayerView` interfaces are defined once in a `shared/` package and imported on both sides. This catches mismatched event payloads at compile time instead of runtime.

### Project Structure: pnpm Workspace

The repo is a pnpm monorepo with three packages:

```
battleship-royale/
├── pnpm-workspace.yaml
├── package.json              # root — workspace scripts (dev, build, test, lint)
├── packages/
│   ├── shared/               # @battleship/shared — types + constants
│   │   ├── src/
│   │   │   ├── types.ts      # MatchState, PlayerState, Ship, Shot, PlayerView, GameError, etc.
│   │   │   ├── constants.ts  # SHIP_DEFINITIONS, BOARD_SIZE, timer defaults
│   │   │   └── index.ts      # re-exports
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── server/               # @battleship/server — Node.js + Socket.IO
│   │   ├── src/
│   │   │   ├── index.ts          # HTTP server, Socket.IO setup, /health endpoint
│   │   │   ├── connection.ts     # session middleware, token handshake, stale cleanup
│   │   │   ├── match-manager.ts  # room lifecycle, invite codes, match cleanup
│   │   │   ├── state-manager.ts  # in-memory match store, getPlayerView()
│   │   │   ├── handlers.ts       # socket event handlers (all game actions)
│   │   │   ├── timers.ts         # turn + placement timer management
│   │   │   └── engine/
│   │   │       ├── game-engine.ts              # pure game logic functions
│   │   │       └── __tests__/game-engine.test.ts
│   │   ├── Dockerfile
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── client/               # @battleship/client — Vite + React
│       ├── src/
│       │   ├── App.tsx           # phase-based routing (lobby/placing/combat/finished)
│       │   ├── socket.ts         # Socket.IO connection + event wiring
│       │   ├── store.ts          # Zustand state store
│       │   ├── session-storage.ts
│       │   ├── time-sync.ts      # server clock offset estimation
│       │   ├── screens/          # LobbyScreen, PlacementScreen, CombatScreen, GameOverScreen
│       │   ├── components/       # Board, Cell, ShipTray, PlayerList, Timer
│       │   └── hooks/            # useTimer, useKeyboardShortcut
│       ├── Dockerfile
│       ├── nginx.conf            # production proxy + static serving config
│       ├── package.json
│       └── tsconfig.json
├── docker-compose.yml
├── .dockerignore
└── docs/
```

`@battleship/shared` is referenced via pnpm's `workspace:*` protocol. The shared package points its `main` and `types` fields at compiled output (`./dist/index.js` and `./dist/index.d.ts`), so it requires a build step before the server and client can resolve its exports. The root `pnpm dev` script builds shared once at startup, then launches both server and client in watch mode.

### Client: Vite + React + TypeScript

**Why not vanilla JS?** The game has multiple distinct UI states (lobby, placement, combat, game over) with real-time updates arriving via WebSocket. React's component model and state management handle this cleanly. The alternative is manual DOM manipulation with an implicit state machine — doable for tic-tac-toe, increasingly messy for a game with this many phases.

**Why not Next.js?** No SSR requirement, no multi-page routing, no API routes needed. Next.js would add framework overhead with zero benefit. Vite gives us a production build pipeline (content-hashed bundles, tree shaking, minification) with near-zero config.

**Why Vite specifically?** Instant HMR during development, sub-second production builds, first-class TypeScript support. The build output is a static `dist/` folder — plain HTML/JS/CSS — which plugs directly into any CDN or static file server.

### Infrastructure: Docker Compose

Two services defined in `docker-compose.yml`:

- **server**: Multi-stage build (`packages/server/Dockerfile`). Installs dependencies, builds shared + server with `tsc`, then uses `pnpm deploy --prod` to prune to production dependencies only. Runs as non-root (`USER node`). Exposes port 3001 internally with a `/health` endpoint healthcheck.
- **client**: Multi-stage build (`packages/client/Dockerfile`). Installs dependencies, builds shared + client with Vite, then copies the static `dist/` output to an `nginx:alpine` image. The nginx config (`packages/client/nginx.conf`) serves static assets with immutable caching for hashed filenames, proxies `/socket.io/` to the server container (including WebSocket upgrades), and falls back to `index.html` for SPA routing.

The client container waits for the server's healthcheck to pass before starting. A third container (Redis) is described below for the scaling path but not included in the MVP.

---

## Component Design

### Connection Layer

Handles WebSocket lifecycle. Responsibilities:
- Accept connections, assign anonymous session IDs (UUID v4)
- Players send a display name in the Socket.IO auth handshake (stored server-side, no auth needed)
- Route incoming events to MatchManager
- Handle disconnect/reconnect — start timers, restore sessions
- Expose `/health` HTTP endpoint for load balancer readiness checks
- Periodic cleanup of stale sessions (no socket, no match, older than 24h)

**Why anonymous sessions?** Auth doesn't make the game work better — it just gates access. For a casual browser game, anonymous sessions with a display name are the right call. In production, we'd layer auth on top without changing the game logic.

**Token-based session management:** Socket.IO's built-in auth handshake carries a bearer token:

```typescript
// Client
const socket = io(url, {
  auth: {
    token: sessionStorage.getItem('sessionToken') ?? undefined,
    displayName: playerName,
  }
});

// Server — session middleware
io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  const displayName = socket.handshake.auth.displayName || 'Anonymous';

  if (token && sessions.has(token)) {
    const session = sessions.get(token);
    session.socketId = socket.id;
    session.displayName = displayName;
    session.lastActiveAt = Date.now();
    socket.data.session = session;
    socket.data.token = token;
  } else {
    const newToken = uuidv4();
    const session = { id: uuidv4(), displayName, socketId: socket.id, matchId: null, lastActiveAt: Date.now() };
    sessions.set(newToken, session);
    sessionsByPlayerId.set(session.id, { token: newToken, session });
    socket.data.session = session;
    socket.data.token = newToken;
  }
  next();
});
```

Sessions are stored in two in-memory Maps: `sessions` (token → Session) and `sessionsByPlayerId` (playerId → token+Session). The dual index lets the server look up a session either by token (on reconnect) or by playerId (when sending targeted events during gameplay). A 60-second sweep removes stale sessions that have no active socket and no match after 24 hours.

On first connect (no token), the server creates a session with a UUID v4 token and emits `session { token, playerId, displayName }`. The client stores the token in `sessionStorage`. On reconnect, the client sends the token in the handshake plus `rejoin_match { matchId }`. The server rehydrates the session, re-joins the socket to the match room, and sends the full `PlayerView`.

**Why not JWT?** For a single-server MVP, a plain UUID mapped to in-memory state is simpler — no signing, no verification, no expiry logic. JWT becomes worthwhile when we need multiple servers (stateless validation without shared session storage). Swapping to JWT later just means changing the `sessionStore` implementation; the Socket.IO auth handshake stays the same.

### MatchManager

Owns match lifecycle. The MVP supports private room matchmaking via invite codes. Quick match (queue-based) is described in the game design doc and designed to plug in later without structural changes.

**Private Room (Code-based):**

```mermaid
flowchart TD
    A["Player calls create_room"] --> B["Generate 6-char invite code"]
    B --> C["Create MatchState in 'waiting' phase"]
    C --> D["Creator joins Socket.IO room"]
    D --> E["Emit room_created { inviteCode }"]

    F["Another player calls join_room"] --> G["Look up match by code"]
    G --> H["Join Socket.IO room"]
    H --> I["Emit player_joined to room"]

    J["Creator calls start_game<br/>(requires ≥ 2 players)"] --> K["Start placement phase"]
```

**Match cleanup:** Matches are removed from memory when they reach `finished` state and all players have either left or disconnected. A periodic sweep (every 60s) catches abandoned matches where all players disconnected without the match resolving. Timer handles are cleared via `clearMatchTimers()` to prevent dangling `setTimeout` callbacks.

### GameEngine

Pure functions. No state, no side effects, no networking knowledge. Takes a state and an action, returns a new state or an error.

```typescript
validatePlacement(boardSize: number, placements: ShipPlacement[]): Result<Ship[]>
processShot(state: MatchState, playerId: string, x: number, y: number): Result<ShotOutcome>
checkElimination(player: PlayerState): boolean
checkGameOver(state: MatchState): GameOverResult | null
autoPlaceShips(boardSize: number, existingPlacements: ShipPlacement[]): ShipPlacement[]
```

**Why pure functions?** Testability. Every function can be unit tested with zero mocking — feed in a state, get a deterministic result. This is where the core game rules live, and keeping them isolated from networking and I/O means we can prove they're correct with simple tests.

**Auto-placement algorithm:** `autoPlaceShips()` places remaining ships when the placement timer expires. The approach: iterate ships largest-first (Carrier → Patrol Boat), for each ship pick a random origin and orientation, check bounds and self-overlap, retry up to 100 times. Largest-first avoids painting yourself into a corner where small ships consume positions that only a large ship could have used. With 5 ships on a 10×10+ board, random placement with bounded retries converges quickly. If retries are exhausted (shouldn't happen at these densities), fall back to a brute-force scan of all valid positions and pick one at random.

**Collision detection approach:** Ships are stored as arrays of `{x, y}` cells. Hit detection is a lookup: for a given shot coordinate, iterate all alive players' ships and check if any cell matches. With 6 players × 5 ships × 5 max cells = 150 cells to check, a linear scan is plenty fast. A spatial index would be overkill.

### StateManager

Holds all active match states in memory. Core responsibility: **never leak private information.**

```typescript
const matches = new Map<string, MatchState>();

export function getPlayerView(matchId: string, playerId: string): PlayerView | null {
  const match = matches.get(matchId);
  if (!match) return null;
  const player = match.players.get(playerId);
  if (!player) return null;

  return {
    matchId: match.id,
    phase: match.phase,
    boardSize: match.boardSize,
    myShips: player.ships,                           // only YOUR ships
    players: [...match.players.values()].map(toPublicPlayerInfo),  // no ship positions
    shots: match.shots,                              // public record
    sunkShips: getSunkShips(match),                   // revealed ships only
    activePlayerId: match.turnOrder[match.activeTurnIndex] ?? '',
    isMyTurn: match.turnOrder[match.activeTurnIndex] === playerId,
    turnNumber: match.turnNumber,
  };
}
```

**The key guarantee:** `getPlayerView()` is the only way data leaves the server for a specific player. It never includes other players' ship positions — that's baked into the function, not just a rule we follow. A cheating client inspecting WebSocket frames sees nothing useful.

**Why in-memory?** A Battleship Royale match with full shot history is maybe 5–10KB. 1,000 concurrent matches = 10MB. That's nothing for a Node.js process. A database would add latency and complexity for no real benefit at this scale. The downside: if the server crashes, active matches are lost. For a casual game, that's fine. For production, see the scaling section below.

---

## Game State Flow

### The Complete Lifecycle

```mermaid
flowchart TD
    subgraph Lobby["LOBBY"]
        CR["create_room / join_room"]
    end

    CR --> MM["MatchManager groups players"]

    subgraph Placement["PLACEMENT"]
        PS["placement_started"]
        PLACE["All players place ships simultaneously"]
        SHIPS["place_ships (each player)"]
        VALID["Server validates"]
        READY["All ready OR timer expires"]
        PS --> PLACE --> SHIPS --> VALID --> READY
    end

    MM --> PS
    READY --> CS

    subgraph Combat["COMBAT"]
        CS["combat_started — Round-robin turns"]
        FIRE["fire_shot"]
        CHECK["Server validates, checks all ships"]
        SR["shot_result (broadcast to all)"]
        CS --> FIRE --> CHECK --> SR

        SR --> HIT{"Result?"}
        HIT -->|Hit| BONUS["Bonus turn"] --> FIRE
        HIT -->|Miss| TC["turn_change"] --> FIRE
        HIT -->|Sunk| SUNK["ship_sunk"]
        SUNK --> ZERO{"Player has 0 ships?"}
        ZERO -->|No| BONUS
        ZERO -->|Yes| ELIM["player_eliminated"]
        ELIM --> LAST{"1 player left?"}
        LAST -->|No| TC
    end

    subgraph Finished["FINISHED"]
        GO["game_over"]
    end

    LAST -->|Yes| GO
```

### State Sync Strategy

The server uses a **push model** — clients never poll. Every state change results in an event broadcast to the match room. Clients maintain a local copy of `PlayerView` and apply incoming events incrementally:

1. `shot_result` → add to local shot array, update player stats
2. `ship_sunk` → add to revealed ships array
3. `turn_change` → update active player, reset turn timer
4. `player_eliminated` → mark player as dead, add their ships to revealed

**Why not send full state on every update?** Bandwidth. A full `PlayerView` with shot history grows over the course of a game. Individual events are 50–200 bytes. For a turn-based game the difference is small, but the incremental approach is cleaner and would scale to faster-paced games without changes.

**Consistency guarantee:** The server is the single source of truth. If a client's local state ever diverges (bug, missed event), the client can request a full state resync via `rejoin_match`. This doubles as the reconnection mechanism.

---

## Disconnection & Reconnection

### The Flow

```mermaid
flowchart TD
    DC["Player disconnects<br/>(network drop, tab close, etc.)"]
    DC --> FIRE["Socket.IO fires 'disconnect' on server"]
    FIRE --> MARK["Server marks player as disconnected,<br/>records timestamp"]
    MARK --> EMIT["Server emits player_disconnected<br/>{ playerId, reconnectTimeout: 30 }<br/>to remaining players"]
    EMIT --> START["Server starts 30-second countdown"]

    START --> CHOICE{"Player reconnects<br/>within 30s?"}

    CHOICE -->|Yes| REJOIN["Client sends rejoin_match<br/>{ matchId, sessionId }"]
    REJOIN --> VALIDATE["Server validates session,<br/>re-joins Socket.IO room"]
    VALIDATE --> VIEW["Server sends full PlayerView<br/>(state rehydration)"]
    VIEW --> RECONN["Server emits player_reconnected"]
    RECONN --> CONTINUE["Game continues normally"]

    CHOICE -->|No| ELIM["Player is eliminated<br/>(ships revealed)"]
    ELIM --> CHECK{"Game should end?<br/>(1 player left?)"}
```

### Why 30 Seconds?

Long enough for a wifi hiccup or accidental tab close. Short enough that remaining players aren't stuck waiting. This is configurable in `MatchSettings` — a private room among friends might want 60 seconds, a quick match might want 15.

### Tab Visibility Handling

When a player's browser tab goes to background, the WebSocket stays alive but the client may stop rendering. This is fine — the server doesn't care if the client is rendering. Turn timers are server-side, not client-side. When the tab comes back to foreground, the client has been receiving events the whole time and its state is current.

If the WebSocket does disconnect (aggressive browser throttling), the standard reconnection flow handles it.

---

## Timer Implementation

Turn timers and placement timers are **server-authoritative**. The server owns all timing decisions — clients display approximate countdowns for UX, but the server's timer is what triggers auto-actions.

### Server-Side

When a timed phase starts (placement, new turn), the server creates a `setTimeout` for the configured duration. If the player acts before the timer fires, the timeout is cleared. If the timer fires, the server executes the auto-action (auto-place remaining ships, or auto-fire a random valid cell). Timer handles are stored per-match and cleaned up on match end or player disconnection.

```typescript
// timers.ts — timer handles stored per-match, separate from game logic
export function setTurnTimer(matchId: string, timer: ReturnType<typeof setTimeout>): void;
export function clearTurnTimer(matchId: string): void;
export function setPlacementTimer(matchId: string, timer: ReturnType<typeof setTimeout>): void;
export function clearPlacementTimer(matchId: string): void;
export function clearMatchTimers(matchId: string): void;  // clears both

// handlers.ts — creates and manages timers during gameplay
function startTurnTimer(io: Server, matchId: string) {
  clearTurnTimer(matchId);
  const match = getMatch(matchId);
  const ms = match.settings.turnTimeLimit * 1000;

  const timer = setTimeout(() => {
    // auto-fire a random valid cell on timeout
    handleShotLogic(io, matchId, activePlayerId, randomX, randomY);
  }, ms);

  setTurnTimer(matchId, timer);
}
```

### Client-Side Time Sync

On connection, the client estimates the server's clock offset using a single round-trip measurement:

1. Client sends `time_sync { t: Date.now() }` immediately after connecting
2. Server responds `time_sync_response { clientTime: t, serverTime: Date.now() }`
3. Client calculates round-trip time: `rtt = Date.now() - t`
4. Client calculates offset: `serverOffset = serverTime - t - rtt / 2`
5. Client estimates current server time as: `Date.now() + serverOffset`

This gives ~50–100ms accuracy — more than sufficient for 15-second turn timers. The client uses the estimated server time to count down from the `turnEndsAt` timestamp.

### Why Not NTP?

NTP adds a lot of complexity (multiple round trips, statistical filtering, drift correction) for something that doesn't need to be precise. The countdown timer is just a visual hint — the server decides when time is up regardless of what the client shows. If the estimate drifts by 200ms over a 20-minute match, nobody notices.

### Edge Cases

- **Event loop delay:** If `setTimeout` fires slightly late (typically <10ms under normal load), the delay is imperceptible.
- **Late shot vs. auto-fire race:** If a player's shot arrives at the server milliseconds after the auto-fire timer triggers, the server processes whichever it handles first. In practice, the auto-fire wins and the late shot is rejected with `NOT_YOUR_TURN`. This is a deliberate "server wins" design — no ambiguity.
- **Disconnected player:** Their turn timer is not started. The server immediately skips to the next player.
- **Reconnecting during someone else's turn:** The client receives the full `PlayerView` via `state_sync`, which restores match state (phase, ships, shots, active player). Note: `turnEndsAt` is not currently included in `PlayerView`, so the reconnected client's turn timer will not display until the next `turn_change` event arrives. This is a known gap — see [ARCHITECTURE-REVIEW.md](./ARCHITECTURE-REVIEW.md#2-turnendsat-missing-from-playerviewstate-resync).

---

## Scaling Path

### Current Architecture (MVP)

Single Node.js process handles everything — matchmaking, game logic, state, connections. This comfortably handles:

- **~1,000 concurrent WebSocket connections** per process (Socket.IO on Node.js benchmarks well beyond this)
- **~300–500 simultaneous matches** (minimal CPU per turn-based match)
- **~10MB memory** for all match states

**This is sufficient for 1,000+ concurrent players with zero infrastructure changes.**

### Scaling to 10,000 Concurrent Players

```mermaid
graph TB
    CDN["CDN — CloudFront<br/>Static assets (client bundle)"]
    LB["Load Balancer (nginx / ALB)<br/>sticky sessions"]
    N1["Node.js Instance 1<br/>matches 1–200"]
    N2["Node.js Instance 2<br/>matches 201–400"]
    NN["Node.js Instance N<br/>matches etc."]
    Redis["Redis<br/>pub/sub · match registry<br/>matchmaking queue · state backup"]

    CDN --> LB
    LB --> N1 & N2 & NN
    N1 & N2 & NN --> Redis
```

**Key changes at this scale:**

**1. Sticky Sessions on the Load Balancer**
All players in the same match must connect to the same Node.js instance (match state is in-memory on that process). The load balancer routes based on a `matchId` cookie. New connections without a match go to the least-loaded instance.

**2. Centralized Matchmaking via Redis**
The waiting queue moves from in-memory to a Redis list. Any Node instance can push players to the queue. A dedicated matchmaking loop (running on one instance, elected via Redis lock) pops players from the queue, creates a match, and assigns it to an instance. Room codes are also stored in Redis so any instance can look them up.

**3. Redis Pub/Sub for Cross-Node Events (if needed)**
For the current game design, cross-node communication isn't strictly necessary — all players in a match are on the same instance. But if we add features like global announcements, leaderboards, or friend presence, Redis pub/sub handles it.

**4. Optional State Persistence**
For crash recovery, match state can be serialized to Redis on every state change. If an instance dies, another can load the match state and resume. The trade-off is write latency (~1ms per Redis SET) which is negligible for a turn-based game but matters for real-time action games.

### Scaling to 100,000+ Concurrent Players

Same architecture, plus:

- **Multiple Redis instances** (Redis Cluster) for the matchmaking queue and state
- **Horizontal auto-scaling** of Node.js instances based on connection count
- **Regional deployment** — instances in EU, US, Asia with region-aware matchmaking to minimize latency
- **Match state sharding** — matches are already isolated, so sharding is natural (each instance owns a range of matches)
- **Monitoring and alerting** — connection count, match creation rate, average match duration, disconnect rate, p99 event latency

The core architecture doesn't change. Each match is its own isolated chunk of state with a small, fixed number of players, so horizontal scaling is straightforward. The hard problems at this scale are operational (deployment, monitoring, failover), not architectural.

---

## Asset Delivery & CDN Strategy

### Current (MVP)

nginx container serves the Vite build output. All static assets co-located with the game server.

### Production

```mermaid
flowchart LR
    Browser["Browser"]

    Browser -- "GET index.html<br/>short cache (5 min)" --> Origin["Origin<br/>(nginx / S3)"]
    Browser -- "GET /assets/main.a1b2c3.js<br/>immutable cache (1 year)" --> CDN["CDN<br/>(CloudFront)"]
    Browser -- "GET /assets/board.d4e5f6.png<br/>immutable cache (1 year)" --> CDN
    Browser -- "WSS /socket.io<br/>no CDN (stateful)" --> GS["Game Server<br/>(direct)"]
```

**Strategy:**

- **index.html** served from origin with short TTL (5 minutes) or no-cache. This is the entry point that references hashed asset URLs — when we deploy a new version, users pick it up within 5 minutes.
- **JS/CSS bundles** — Vite produces content-hashed filenames (`main.a1b2c3.js`). Cached immutably (Cache-Control: public, max-age=31536000, immutable). New deploys produce new hashes, so cache invalidation is automatic.
- **Images and audio** — same content-hash strategy. Loaded lazily where possible.
- **WebSocket connections** bypass the CDN entirely. They're stateful and go direct to the game server. The CDN only handles static assets.

**Why not a CDN for the MVP?** The client bundle for this game is maybe 150KB gzipped. Adding CloudFront costs time to configure and money to run, with negligible user impact at our scale. But the Vite build pipeline produces CDN-ready output by default — flipping it on is a configuration change, not an architecture change.

---

## Pub/Sub & Event Architecture

### Current Design

Events flow through Socket.IO's built-in room mechanism:

```mermaid
flowchart TD
    SHOT["Player fires shot"] --> HANDLER["Socket handler receives fire_shot"]
    HANDLER --> ENGINE["GameEngine.processShot(state, playerId, x, y)"]
    ENGINE --> STATE["StateManager updates match state"]
    STATE --> BROADCAST["Socket.IO broadcasts to room"]

    BROADCAST --> SR["shot_result → all players"]
    BROADCAST --> SS["ship_sunk → all (if applicable)"]
    BROADCAST --> PE["player_eliminated → all (if applicable)"]
    BROADCAST --> TC["turn_change → all players"]
    BROADCAST --> GO["game_over → all (if applicable)"]
```

This is a simple, synchronous event flow. Each player action triggers a server-side state update, which triggers one or more broadcasts. There's no message queue, no event bus, no eventual consistency — because we don't need it. The server processes one action at a time per match (turn-based), so there are no race conditions.

### Adding Spectator Mode

Spectators are read-only participants. The pub/sub model changes minimally:

```mermaid
flowchart LR
    subgraph Room["Match Room (Socket.IO)"]
        direction TB
        Players["Players: P1, P2, P3<br/>can send actions<br/>receive player-specific views"]
        Spectators["Spectators: S1, S2, ...<br/>receive-only<br/>see public state + sunk ships"]
    end

    Server["Server"] -- "shot_result / ship_sunk / turn_change" --> Room
    Players -- "fire_shot / place_ships" --> Server
```

Spectators never receive `myShips` or `isMyTurn`, and cannot send `fire_shot` or `place_ships`.

**Implementation:** Add a `role` field to the socket connection (`player` | `spectator`). The connection layer checks role before routing actions — spectators' action events are silently dropped. `getPlayerView()` already handles the data filtering; for spectators, it returns a view with `myShips: []` and `isMyTurn: false`.

**Scaling spectators:** If a match has thousands of spectators (esports scenario), we'd add a fan-out layer. One "master" connection receives updates from the game server and relays them to spectator-specific Socket.IO instances. Those instances don't need match state — they just forward events. This keeps the game server focused on game logic instead of managing thousands of broadcast connections.

### Adding a Message Broker (Future)

For features beyond the current scope — cross-match events, global leaderboards, analytics pipelines — we'd introduce a message broker:

```mermaid
flowchart LR
    GS["Game Server"] --> Broker["Redis Streams / NATS"]
    Broker --> Analytics["Analytics<br/>(match stats, player behavior)"]
    Broker --> Leaderboard["Leaderboard<br/>(global rankings)"]
    Broker --> Notifications["Notifications<br/>(friend started a game)"]
    Broker --> AntiCheat["Anti-cheat<br/>(pattern detection)"]
```

The game server publishes match events to the broker alongside state changes. Consumer services subscribe to the event types they care about. The game server doesn't know or care what's listening on the other end.

**Why not build this now?** We don't have any cross-match features yet. A broker would add operational complexity (another service to deploy, monitor, and debug) with no user-facing benefit right now. When we do need it, it plugs in as a side-channel without changing the existing event flow.

---

## Observability

### MVP Implementation

Structured JSON logging for all match lifecycle events:

```json
{"level":"info","event":"match_created","matchId":"abc123","players":2,"boardSize":10,"timestamp":"..."}
{"level":"info","event":"shot_fired","matchId":"abc123","playerId":"p1","x":3,"y":7,"hit":true,"timestamp":"..."}
{"level":"info","event":"player_disconnected","matchId":"abc123","playerId":"p2","timestamp":"..."}
{"level":"info","event":"match_finished","matchId":"abc123","winner":"p1","turns":24,"duration":187,"timestamp":"..."}
```

This gives us a complete audit trail of every match. Even without a log aggregation service, you can grep through logs to debug issues or analyze gameplay patterns.

### Production Observability

**Metrics we'd track:**
- Connection count (gauge) — current WebSocket connections
- Match creation rate (counter) — matches started per minute
- Match duration (histogram) — p50, p95, p99 match length
- Disconnect rate (counter) — disconnects per minute, segmented by phase
- Reconnect success rate — what percentage reconnect within the window
- Turn duration (histogram) — how long players take per turn
- Event processing latency (histogram) — time from receiving fire_shot to broadcasting shot_result

**Tooling:** Prometheus for metrics collection, Grafana for dashboards. Structured logs shipped to Elasticsearch or Loki for search and analysis. Alerting on connection count thresholds, error rates, and match creation anomalies.

---

## Security Considerations

### State Privacy (Critical)

The #1 security requirement for Battleship: **clients must not be able to see other players' ship positions.** This is built into the architecture:

- Ship positions are stored in `MatchState` on the server
- The `getPlayerView()` function is the ONLY data path to clients
- It includes `myShips` (your ships) but never other players' ships
- Sunk ships are added to a `sunkShips` array only when fully sunk
- A client inspecting WebSocket traffic sees: their own ships, all shots, and sunk ships. Nothing else.

### Input Validation

All client inputs are validated server-side:
- Shot coordinates: within bounds, not a repeat, player's turn
- Ship placement: correct sizes, within bounds, no self-overlap
- Match actions: correct phase, player is in the match, player is alive
- Rate limiting: one action per turn, placement once per match

### Session Security

Anonymous sessions use UUIDv4 — not guessable. A player cannot impersonate another player's session to hijack their match position. Sessions are automatically cleaned up after 24 hours of inactivity (no socket, no match). In production, we'd add:
- IP binding (optional, can break on mobile networks)
- Rate limiting on connection attempts

---

## Error Handling

Errors flow through a consistent pipeline from validation to client notification.

### Error Shape

Defined in `@battleship/shared`:

```typescript
interface GameError {
  code: ErrorCode; // machine-readable, e.g. "NOT_YOUR_TURN"
  message: string; // human-readable, e.g. "It's not your turn"
}
```

### Flow

```mermaid
flowchart TD
    ACTION["Client sends action (e.g. fire_shot)"]
    ACTION --> CL["Connection Layer<br/>validates: correct phase, player in match, auth"]
    CL -->|Fail| ERR1["Emit 'error' to sender only, log warning"]
    CL -->|Pass| GE["GameEngine<br/>validates: game rules (bounds, turn order, repeats)"]
    GE -->|Fail| ERR2["Return GameError → emit to sender, log warning"]
    GE -->|Pass| SM["StateManager applies state change"]
    SM --> BROADCAST["Broadcast results to match room"]
```

### Design Decisions

- **Errors are private.** Sent only to the player who caused them, never broadcast to the room. Other players don't need to know someone tried an invalid move.
- **Errors are non-destructive.** They never change game state. A rejected shot doesn't consume a turn or advance the game.
- **GameEngine returns discriminated unions.** Every engine function returns `{ ok: true, data: T } | { ok: false, error: GameError }`. No thrown exceptions for expected validation failures.
- **Unexpected errors** (null match state, missing player in map) are caught at the connection layer, logged at error level with full context, and the client receives a generic `INTERNAL_ERROR`. These indicate bugs and should trigger investigation.

See [Error Codes Reference](./error-codes.md) for the complete list of error codes.

---

## Testing Strategy

### Scope

For the MVP, testing covers **game logic only** — the `GameEngine` pure functions. Connection handling, Socket.IO event routing, and integration between components are not tested at this stage.

### Why This Scope?

The GameEngine is where correctness matters most. A bug in hit detection, turn order, or win condition directly breaks gameplay. Because the engine is pure functions with zero side effects, every function is testable with simple input→output assertions and no mocking.

Connection and integration testing would mean standing up a Socket.IO server, connecting mock clients, and orchestrating timed interactions. Not worth it yet — those layers are thin and mostly delegate to the engine. When they break, you see it immediately in manual play.

### What Gets Tested

```
GameEngine
├── validatePlacement()
│   ├── valid placement → accepted
│   ├── ship out of bounds → INVALID_PLACEMENT
│   ├── ships overlapping (self) → INVALID_PLACEMENT
│   ├── missing ships → INVALID_PLACEMENT
│   ├── wrong ship sizes → INVALID_PLACEMENT
│   └── diagonal placement → INVALID_PLACEMENT
│
├── processShot()
│   ├── miss → { hit: false }
│   ├── hit single ship → { hit: true, sunk: false }
│   ├── hit that sinks a ship → { hit: true, sunk: true }
│   ├── multi-hit (2+ players' ships) → multiple HitResults
│   ├── shot at own ship cell → miss (self ships ignored)
│   ├── out of bounds → OUT_OF_BOUNDS error
│   ├── repeat shot → ALREADY_FIRED error
│   └── not player's turn → NOT_YOUR_TURN error
│
├── checkElimination()
│   ├── all ships sunk → true
│   └── ships remaining → false
│
├── checkGameOver()
│   ├── one player alive → winner
│   ├── multiple players alive → null
│   └── time limit reached → rank by hits, tiebreak by accuracy
│
└── autoPlaceShips()
    ├── empty board → all 5 ships placed, no overlaps, within bounds
    ├── partial placement → remaining ships placed around existing ones
    └── result is deterministic given a seeded RNG
```

### Tooling

Vitest — runs in the same TypeScript/ESM environment as the codebase. Fast, zero-config for a Vite-based project.

---

## Deployment

### Graceful Deployment (Options)

Deploying a new server version while matches are in progress is a real concern. Three options, in order of complexity:

**Option A: Accept the interruption (MVP)**
Deploy kills the process, active matches are lost. Acceptable for a test assignment with low concurrent usage. Deploy during low-traffic windows if possible.

**Option B: Drain mode**
Before shutting down, the server enters drain mode: stops accepting new matches (matchmaking queue closes, room creation disabled) but lets in-flight matches finish. A health check endpoint returns `503` so the load balancer stops routing new connections. Once all active matches complete (or a max drain timeout expires, e.g. 10 minutes), the process exits. This is straightforward to implement — a boolean flag that gates match creation.

**Option C: State serialization + handoff**
On shutdown signal, serialize all active match states to Redis. New server instance loads them on startup and sends reconnect prompts to all players. Clients reconnect via the standard `rejoin_match` flow, experiencing a brief interruption but no match loss. This requires the Redis infrastructure from the scaling section.

**Recommendation:** Start with **Option A**, implement **Option B** when there are real users. Option C is only necessary at scale.

---

## Development Workflow

### Local Development

```bash
# Install dependencies (all packages)
pnpm install

# Start both server and client (builds shared first, then runs both in parallel)
pnpm dev
```

The root `dev` script builds `@battleship/shared` once, then launches the server (tsx watch mode) and client (Vite HMR) concurrently. The Vite dev server proxies `/socket.io` traffic to `http://localhost:3001`, so the client and server work together seamlessly on different ports.

### Production Build (Docker Compose)

```bash
docker compose up --build
```

This builds and starts two containers:
- **server** (port 3001, internal) — Node.js game server with a `/health` healthcheck
- **client** (port 80, exposed) — nginx serving the Vite build, proxying `/socket.io/` to the server

Open [http://localhost](http://localhost) to play. Both Dockerfiles are multi-stage: a Node build stage runs `pnpm install` and `pnpm build` for shared + the target package, then the runtime stage copies only what's needed (compiled JS for the server, static `dist/` for the client into nginx).

### Scripts

Root `package.json` provides convenience scripts:

```bash
pnpm dev          # starts both client and server in dev mode
pnpm build        # builds all packages
pnpm test         # runs game engine tests (vitest)
pnpm lint         # lints all packages
```

---

## What I'd Do Differently With More Time

The game design docs describe the full vision. The MVP is scoped to what fits the 2–3 hour budget:

| Feature | MVP | Next |
|---------|-----|------|
| Player count | 2 players, 10×10 board | 3–6 players, dynamic board sizes |
| Matchmaking | Private room (invite codes) | Quick match queue |
| Core gameplay | Placement, combat, win detection | — |
| Disconnection handling | 30s reconnect window | — |
| Timers | Server-authoritative, client syncs via `time_sync` round-trip | — |
| Rematch | — | Vote-based rematch system |
| Spectator mode | — | Described in architecture, not built |
| CDN | — | Strategy described, not configured |
| CI pipeline | — | Not set up |

Everything deferred is designed to plug in without rearchitecting. The docs describe how each would work so the path forward is clear.

Beyond the deferred MVP features, here's what I'd build with more time:

**Persistent player profiles:** Anonymous sessions mean no history. Adding lightweight auth (email + magic link, or OAuth) would enable match history, win/loss stats, and ELO-based matchmaking.

**Smarter matchmaking:** The current FIFO queue is fair but dumb. With player profiles, we'd match by skill rating (ELO/Glicko-2) and region (latency-aware). Redis sorted sets make this efficient — score by `ELO + waitTime * urgencyFactor` and pop the best match.

**Replay system:** Match states are already a sequence of deterministic events (shot history). Storing these to a database would enable replay viewing — step through any completed match. This is also the foundation for a spectator "rewind" feature.

**AI opponent:** For single-player practice, a bot that runs the same `GameEngine` functions but with a configurable difficulty strategy (random, hunt-and-target, probability-density). The bot is just another "player" in the match — the server doesn't know or care if it's human or AI.

**Sound and juice:** Hit/miss sound effects, ship sinking animations, screen shake on hit. These are pure client-side additions that don't affect architecture, but they make the game feel significantly better.

**Mobile-responsive UI:** The current client targets desktop browsers. A responsive grid that works on phone screens would make the game genuinely portable.

**Tournament mode:** Bracket-based elimination across multiple matches. This introduces cross-match state and would be the natural point to add the Redis message broker discussed above.