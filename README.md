# Battleship Royale

A multiplayer Battleship game where all players share one ocean. Place your ships, take turns firing shots, and be the last captain standing. Built with Node.js, React, and Socket.IO.

## Quick Start

### Local development

```bash
pnpm install
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173) in two browser tabs. Create a room in one tab, copy the invite code, and join from the other.

### Docker Compose

```bash
docker compose up --build
```

Open [http://localhost](http://localhost). The client container (nginx) serves the React app and proxies WebSocket traffic to the game server. The server container starts after passing its `/health` check.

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

The server is the single source of truth. Clients never see other players' ship positions — the `getPlayerView()` function filters all outbound data. The game engine is pure functions with zero side effects, tested independently from networking.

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
pnpm test      # runs game engine tests (vitest)
pnpm lint      # type-checks all packages
```

## Testing

The game engine (`packages/server/src/engine/game-engine.ts`) is pure functions — no networking, no state, no side effects. Every function takes input and returns a deterministic result, making them straightforward to test without mocking.

```bash
pnpm test
```

20 tests covering:
- **validatePlacement** — bounds, sizes, overlap, missing ships
- **processShot** — hits, misses, sinking, multi-hit, turn validation
- **checkElimination** — all ships sunk detection
- **checkGameOver** — last player standing, rankings
- **autoPlaceShips** — random placement, partial completion

## Design Docs

| Doc | What it covers |
|-----|----------------|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Technology choices, component design, state flow, disconnection handling, scaling path, security, testing strategy |
| [game-design.md](docs/game-design.md) | Game rules, phases, event protocol, state model, validation rules, edge cases |
| [error-codes.md](docs/error-codes.md) | Every error code with triggers and implementation status |

## What I'd Do Differently

The MVP is scoped to 2-player private rooms on a 10x10 board. See the [full writeup](docs/ARCHITECTURE.md#what-id-do-differently-with-more-time) for what comes next: quick match queue, 3-6 player support, rematch system, AI opponents, replay system, and tournament mode. Everything deferred is designed to plug in without rearchitecting.
