# Battleship Royale

Multiplayer Battleship where up to twelve players share one ocean. Node.js, React, Socket.IO.

## Modes

**Free-for-all** — everyone for themselves. You see your own ships and nobody else's. Fleets may overlap, so one shot can hit several people at once. A hit earns a bonus turn. Last captain standing wins.

**Teams** — 2, 3 or 4 fleets, host's choice; 6v6, 4v4v4 or 3v3v3 at a full room. Teammates can't damage each other, see each other's ships, and share one shot map. Turn order alternates between sides so neither fires twice in a row. Last fleet standing wins, and every survivor on it wins together.

Up to 12 players. The board scales with the field — 10×10 for a duel up to 21×21 at twelve — holding density near 46% so a full match hits about as often as a duel.

**Tournament** — a free-for-all bracket. 2–32 entrants are split into groups, each group plays a match, and its last captain standing goes through; survivors regroup until one is left. Every entrant is placed and scored on a fixed points table, so results add up across events. Drop out mid-round and a bot takes your fleet rather than spoiling the group — reconnect and you take it back.

Eliminated players stay on as spectators. A finished match opens a rematch vote. The host can set a 5- or 10-minute match clock — most hits takes it if time runs out.

Plays on a phone: on touch the first tap aims and shows the preview, a second tap on the same cell commits, so a stray thumb can't spend your turn.

## Quick Start

```bash
nvm use          # node 22, pinned in .nvmrc
corepack enable  # pnpm from the packageManager field
pnpm install
pnpm dev
```

[http://localhost:5173](http://localhost:5173) in a few tabs — each tab has its own `sessionStorage`, so each is a separate player. Create a room in one, join with the invite code from the others, or hit **Quick Match** in two tabs.

### Docker

```bash
docker compose up --build
```

[http://localhost](http://localhost). nginx serves the client and proxies WebSocket traffic; the client container waits for the server's `/health` check.

Logs go to stdout and a rotating file in the `server-logs` volume:

```bash
docker compose logs -f server
docker compose exec server sh -c 'ls /app/logs'
```

## Scripts

```bash
pnpm dev       # builds shared, then server + client in parallel
pnpm build     # builds all packages
pnpm test      # unit tests (vitest)
pnpm smoke:ci  # end-to-end checks — starts and stops its own server
pnpm smoke     # same suites against a server already on :3001
pnpm lint      # type-checks and lints all packages
```

## Structure

```
battleship-royale/
├── packages/
│   ├── shared/           types + constants, imported by both sides
│   ├── server/           Socket.IO game server (+ Dockerfile)
│   └── client/           React frontend (+ Dockerfile, nginx.conf)
├── scripts/smoke/        end-to-end checks
├── docs/                 architecture, game design, error codes
└── docker-compose.yml
```

pnpm monorepo. `@battleship/shared` holds every interface (`MatchState`, `PlayerView`, `Ship`, `Shot`) and constant (`SHIP_DEFINITIONS`, board sizing, timer defaults), linked via `workspace:*` so payloads can't drift between client and server.

## How it works

The server is the single source of truth. `getPlayerView()` is the only path data takes to a client, and it never includes an opponent's ships. In teams mode it also returns your allies' fleets — gated on you being alive, so an eliminated player can't act as an intel channel.

The game engine is pure functions, tested without networking. Teams aren't a fork of it: `processShot` asks "can the shooter damage this target?" instead of "is this the shooter?", which collapses to the original question when nobody has a team.

## Testing

**`pnpm test`** — 160 tests across both packages. Server: engine, matchmaking queue, rate limiter, tournament bracket. Client: the tap resolver plus component tests that render the real screens in jsdom and drive the touch flow and the bracket with real events.

**`pnpm smoke:ci`** — [`scripts/smoke/`](scripts/smoke) drives a real server over Socket.IO, one client per player, playing whole matches out. Covers the event protocol, turn flow, reconnection, ship privacy, bots and a whole tournament run to a champion, as it all goes over the wire.

Both run in CI.

## Docs

| Doc | Covers |
|-----|--------|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, state flow, timers, observability, security, scaling, status, gaps, roadmap |
| [game-design.md](docs/game-design.md) | Rules, phases, event protocol, state model, validation, edge cases |
| [error-codes.md](docs/error-codes.md) | Every error code with its trigger |
