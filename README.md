# Battleship Royale

A multiplayer Battleship game where up to six players share one ocean. Place your ships, take turns firing shots, and be the last captain — or the last fleet — standing. Built with Node.js, React, and Socket.IO.

## Modes

**Free-for-all** — everyone for themselves, 2–6 players. You can see your own ships and nobody else's. Fleets may overlap, so one shot can hit several people at once. A hit earns a bonus turn. Last captain standing wins.

**Teams** — two fleets. Teammates can't damage each other, see each other's ships, and share one shot map, so coordination is the whole game: divide the grid, don't waste a turn on a cell your ally already took. Turn order alternates between the sides so neither can fire twice in a row. Last fleet standing wins, and every survivor on it wins together.

The ocean grows with the field — 10×10 for a duel, 12×12 at 3–4 players, 15×15 at 5–6.

Eliminated players stay on as spectators, a finished match opens a rematch vote, and the host can put a 5- or 10-minute clock on the whole match (most hits takes it if time runs out).

## Quick Start

### Local development

```bash
nvm use          # node 22, pinned in .nvmrc
corepack enable  # pnpm comes from the packageManager field
pnpm install
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173) in a few browser tabs — each tab has its own `sessionStorage`, so each is a separate player. Create a room in one, copy the invite code, and join from the others. Or hit **Quick Match** in two tabs and get paired without a code.

### Docker Compose

```bash
docker compose up --build
```

Open [http://localhost](http://localhost). The client container (nginx) serves the React app and proxies WebSocket traffic to the game server. The server container starts after passing its `/health` check.

Match logs go to stdout and to a rotating file in the `server-logs` volume (`LOG_DIR=/app/logs`), so they survive a crashed or recreated container:

```bash
docker compose logs -f server                      # live
docker compose exec server sh -c 'ls /app/logs'    # rotated files
```

## Architecture

```mermaid
graph TB
    subgraph Clients["Vite + React + Zustand"]
        P1["Player 1"]
        P2["Player 2"]
    end

    P1 & P2 -- "WebSocket (Socket.IO)" --> CL

    subgraph Server["Node.js Game Server"]
        CL["Connection Layer"]
        MM["MatchManager"]
        GE["GameEngine"]
        SM["StateManager"]
        CL --> MM --> GE --> SM
    end
```

The server is the single source of truth. Clients never see an opponent's ship positions — the `getPlayerView()` function filters all outbound data. In teams mode it also hands you your allies' fleets, which is the one deliberate widening of that rule and is gated on you still being alive: an eliminated player must not become an intel channel for whoever is sitting next to them.

The game engine is pure functions with zero side effects, tested independently from networking. Teams aren't a fork of it — `processShot` asks "can the shooter damage this target?" instead of "is this the shooter?", which collapses back to the original question when nobody has a team.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full deep dive: technology choices, scaling path, security model, and deployment strategy.

## Project Structure

```
battleship-royale/
├── packages/
│   ├── shared/           @battleship/shared — types + constants
│   ├── server/           @battleship/server — Socket.IO game server (+ Dockerfile)
│   └── client/           @battleship/client — React frontend (+ Dockerfile, nginx.conf)
├── docs/                 architecture, game design, error codes
├── docker-compose.yml    two services: server + client
├── package.json          root workspace scripts
└── pnpm-workspace.yaml
```

This is a pnpm monorepo. The `shared` package defines all TypeScript interfaces (`MatchState`, `PlayerView`, `Ship`, `Shot`, etc.) and game constants (`BOARD_SIZE`, `SHIP_DEFINITIONS`, timer defaults). Both `server` and `client` import from `@battleship/shared` via `workspace:*`.

## Tech Stack

- **Server:** Node.js + TypeScript + Socket.IO — handles connections, match lifecycle, game logic, and state
- **Client:** React 19 + Vite + Zustand — phase-based UI (lobby, placement, combat, game over) with real-time Socket.IO updates
- **Shared types:** `@battleship/shared` — single source of truth for interfaces, preventing client/server payload drift
- **Monorepo:** pnpm workspaces — three packages, one lockfile, workspace-linked dependencies

## Scripts

```bash
pnpm dev       # builds shared, then starts server + client in parallel
pnpm build     # builds all packages
pnpm test      # unit tests (vitest)
pnpm smoke:ci  # end-to-end checks — starts and stops its own server
pnpm smoke     # same suites against an already-running server on :3001
pnpm lint      # type-checks and lints all packages
```

## Testing

Two layers.

**`pnpm test`** — 67 unit tests, no server and no mocking. The game engine (`packages/server/src/engine/game-engine.ts`) is pure functions, so each one is an input→output assertion: placement validation, hit resolution including multi-hit and friendly fire, elimination, win conditions for both modes, time-limit resolution, turn-order interleaving, auto-placement across every board size, and the matchmaking queue.

**`pnpm smoke:ci`** — end-to-end scripts in [`scripts/smoke/`](scripts/smoke) that drive a real server over Socket.IO, one client per player, playing whole matches out. They cover what unit tests structurally can't: the event protocol, turn flow across a full field, reconnection, and the ship-privacy guarantee as it actually goes over the wire.

CI runs both. That matters: the smoke layer is what caught `fire_shot` stopping the turn timer before validating the shot, which let a player freeze a match by firing at an already-taken cell. Every unit test passed the whole time.

## Design Docs

| Doc | What it covers |
|-----|----------------|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Technology choices, component design, state flow, disconnection handling, scaling path, security, testing strategy |
| [game-design.md](docs/game-design.md) | Game rules, phases, event protocol, state model, validation rules, edge cases |
| [error-codes.md](docs/error-codes.md) | Every error code with triggers and implementation status |

## What's Next

See the [full writeup](docs/ARCHITECTURE.md#what-id-do-differently-with-more-time): skill-aware matchmaking on top of persistent profiles, spectators who were never players, team pings, AI opponents, a replay system, and tournament mode.
