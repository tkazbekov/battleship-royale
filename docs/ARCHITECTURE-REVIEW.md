# Architecture Review — Discrepancies & Notes

Systematic comparison of `ARCHITECTURE.md` against the actual codebase. Errors found here have been corrected in the architecture doc where appropriate. This document preserves the full audit trail.

---

## Factual Errors (Fixed)

### 1. Shared package `main`/`types` fields

**Doc claimed (line 89):** The shared package points its `main` and `types` fields at raw `.ts` source — no build step needed during development.

**Actual:** `packages/shared/package.json` has:

```json
"main": "./dist/index.js",
"types": "./dist/index.d.ts"
```

Both point at compiled `dist/` output. The root `pnpm dev` script explicitly builds shared first:

```bash
"dev": "pnpm --filter @battleship/shared build && (pnpm --filter @battleship/server dev & pnpm --filter @battleship/client dev)"
```

A build step IS required during development. **Fixed in ARCHITECTURE.md.**

### 2. `GameError.code` type

**Doc showed:** `code: string`

**Actual:** `code: ErrorCode` — a const object union type defined in `@battleship/shared/types.ts` (lines 102–127). All error codes are string literals, but the type is narrower than `string`. **Fixed in ARCHITECTURE.md.**

---

## Implementation Gaps

### ~~2. `turnEndsAt` missing from `PlayerView`/state resync~~ (Resolved)

**Previously:** `PlayerView` did not include `turnEndsAt`, so reconnecting clients had no turn timer until the next `turn_change` event.

**Fix applied:** Added `turnStartedAt` to `MatchState` (set in `advanceTurn` and `transitionToCombat`), added `turnEndsAt?: number` to `PlayerView`, and compute it in `getPlayerView()` from `turnStartedAt + turnTimeLimit`. The client's `applyFullState()` now sets `turnEndsAt` from the resynced state, so the timer displays immediately after reconnection.

---

## Code Snippet Differences (Cosmetic)

These are illustrative simplifications in the doc — not errors, but noted for completeness.

### `getPlayerView()` snippet

**Doc (line 225):** Uses `getSunkShips(match)` helper function.

**Actual (`state-manager.ts`, lines 48–55):** Collects sunk ships inline:

```typescript
const sunkShips: RevealedShip[] = [];
for (const [ownerId, p] of match.players) {
  for (const ship of p.ships) {
    if (ship.sunk) {
      sunkShips.push({ ownerId, ship });
    }
  }
}
```

No `getSunkShips` helper exists. Functionally equivalent.

### Client connection snippet

**Doc (line 128):** Shows `sessionStorage.getItem('sessionToken')`.

**Actual (`socket.ts`, line 36):** Uses `safeSessionGet('sessionToken')` — a wrapper in `session-storage.ts` that catches storage errors (private browsing, quota exceeded).

### Timer code snippets

**Doc (lines 348–367):** Shows simplified timer signatures and a condensed `startTurnTimer` function.

**Actual (`handlers.ts`, lines 112–142):** The real `startTurnTimer` includes additional safety checks (re-fetches match state, validates active player hasn't changed) and generates a random valid cell with collision avoidance for the auto-fire.

---

## Project Tree Omissions (Minor)

The architecture doc's file tree focuses on source code and architecture-relevant files. Standard tooling files present in the repo but not listed:

| File | Package | Notes |
|------|---------|-------|
| `main.tsx` | client/src/ | React entry point (renders `<App />`) |
| `*.css` files | client/src/ | Per-component/screen stylesheets (App.css, index.css, Board.css, etc.) |
| `vite.config.ts` | client/ | Vite configuration |
| `eslint.config.js` | client/ | ESLint configuration |
| `index.html` | client/ | Vite HTML entry point |
| `tsconfig.app.json` | client/ | App-specific TypeScript config |
| `tsconfig.node.json` | client/ | Node/Vite TypeScript config |
| `public/icons.svg` | client/ | SVG sprite sheet |
| `.gitignore` | client/ | Package-specific git ignores |
| `README.md` | client/ | Vite scaffold readme |
| `pnpm-lock.yaml` | root | Lockfile |
| `.gitignore` | root | Root git ignores |

These omissions are reasonable — the architecture doc is not meant to be an exhaustive file listing.

---

## Cross-Document Consistency

| Reference in ARCHITECTURE.md | Target | Status |
|-------------------------------|--------|--------|
| `[Error Codes Reference](./error-codes.md)` | `docs/error-codes.md` | Exists, content matches |
| Game design doc (mentioned in scaling table) | `docs/game-design.md` | Exists, content matches |
| README.md references to ARCHITECTURE.md | `docs/ARCHITECTURE.md` | Links work |

All cross-document references resolve correctly.

---

## Summary

| Category | Count | Severity |
|----------|-------|----------|
| Factual errors (fixed) | 2 | Medium — could mislead developers |
| Implementation gaps (resolved) | 1 | Resolved — `turnEndsAt` now included in `PlayerView` |
| Snippet simplifications | 3 | None — expected for illustrative code |
| Tree omissions | 12 files | None — tooling files, not architectural |

The architecture document is thorough and accurate for its purpose. The shared package build claim was the only remaining substantive issue; the `turnEndsAt` reconnection gap has been resolved.
