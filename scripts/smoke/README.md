# Smoke tests

End-to-end checks that drive a running server over real Socket.IO connections,
one client per player. They cover the parts the unit tests can't reach: the
event protocol, turn flow across many players, reconnection, and the privacy
guarantee as it actually goes over the wire.

Two ways to run them:

```bash
pnpm smoke:ci                          # builds, starts its own server, tears it down
```

```bash
pnpm --filter @battleship/server dev   # in one terminal
pnpm smoke                             # in another — faster while iterating
```

`smoke:ci` is what CI runs. It owns the server lifecycle, uses port 3101 to
avoid clashing with a dev server on 3001, and always tears down — a stray
server holding the port would break every later run on the same machine. The
suites take their target from `SMOKE_URL`.

| Script | What it proves |
|--------|----------------|
| `ffa.mjs` | 4-player free-for-all start to finish: 12×12 board, bonus turns on hits, multi-hit shots, cascading eliminations, last captain standing. Asserts every player's `state_sync` contains their own five ships and nobody else's. |
| `teams.mjs` | 2v2: sides alternate in the turn order, firing on an ally does no damage, a cell an ally already took is rejected, each captain sees their ally's fleet and no enemy fleet, and both survivors on the last side standing win. |
| `flows.mjs` | Quick match pairing and cancellation, the spectator flip on elimination (asserting spectators receive no live ship data), reconnecting as a spectator with full history, and a rematch resetting the room back to placement. Also floods a socket to prove the rate limiter answers once and the socket recovers. |
| `bots.mjs` | One human and three bots play a match out unattended: bots place themselves, take their turns, and one of them wins. |
| `tournament.mjs` | One human and seven bots run a whole free-for-all bracket to a champion: the field shrinks each round, a team format is refused rather than downgraded, no tournament match opens a rematch vote, the human spectates a group they aren't in, and the standings place all eight exactly once with points descending and nobody on zero. Then five entrants split 3 + 2 rather than stranding one alone, and a player walks out mid-round: a witness in their group sees shots keep coming under their name — proof a bot took the fleet, not that they were quietly eliminated — and they take it back on reconnect by landing a shot of their own choosing. |

They exit non-zero on the first failed assertion, so they chain with `&&`.

These are deliberately not part of `pnpm test`, which stays pure and hermetic.
They earn their keep regardless: this layer is what caught `fire_shot` clearing
the turn timer before validating the shot, which let a player freeze a match by
firing at an already-taken cell. Every unit test passed the whole time.
