# Smoke tests

End-to-end checks that drive a running server over real Socket.IO connections,
one client per player. They cover the parts the unit tests can't reach: the
event protocol, turn flow across many players, reconnection, and the privacy
guarantee as it actually goes over the wire.

Start the server, then run them:

```bash
pnpm --filter @battleship/server dev   # in one terminal
pnpm smoke                             # in another
```

| Script | What it proves |
|--------|----------------|
| `ffa.mjs` | 4-player free-for-all start to finish: 12×12 board, bonus turns on hits, multi-hit shots, cascading eliminations, last captain standing. Asserts every player's `state_sync` contains their own five ships and nobody else's. |
| `teams.mjs` | 2v2: sides alternate in the turn order, firing on an ally does no damage, a cell an ally already took is rejected, each captain sees their ally's fleet and no enemy fleet, and both survivors on the last side standing win. |
| `flows.mjs` | Quick match pairing and cancellation, the spectator flip on elimination (asserting spectators receive no live ship data), reconnecting as a spectator with full history, and a rematch resetting the room back to placement. |

They exit non-zero on the first failed assertion, so they chain with `&&`.

These are deliberately not part of `pnpm test`: they need a live server on
port 3001, whereas `pnpm test` is pure and runs in CI without one.
