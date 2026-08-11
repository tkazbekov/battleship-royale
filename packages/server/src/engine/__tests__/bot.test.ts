import { describe, it, expect } from 'vitest';
import { chooseShot } from '../bot.js';
import {
  type MatchState,
  type PlayerState,
  type Shot,
  type HitResult,
  type MatchSettings,
  type TeamId,
} from '@battleship/shared';

const settings: MatchSettings = {
  mode: 'ffa',
  teamCount: 2,
  maxPlayers: 4,
  placementTimeLimit: 30,
  turnTimeLimit: 15,
  reconnectTimeout: 30,
  isPrivate: true,
};

function player(id: string, teamId?: TeamId): PlayerState {
  return {
    id,
    displayName: id,
    teamId,
    ships: [],
    hits: 0,
    misses: 0,
    alive: true,
    connected: true,
    placementReady: true,
  };
}

function shot(playerId: string, x: number, y: number, results: HitResult[] = []): Shot {
  return { playerId, x, y, results, turnNumber: 1, timestamp: 0 };
}

const hit = (target = 'foe'): HitResult[] => [
  { targetPlayerId: target, hit: true, sunk: false },
];
const sunk = (target = 'foe'): HitResult[] => [
  { targetPlayerId: target, hit: true, sunk: true, shipType: 'Patrol Boat' },
];

function match(players: PlayerState[], shots: Shot[] = [], over: Partial<MatchState> = {}): MatchState {
  return {
    id: 'm',
    phase: 'combat',
    boardSize: 5,
    hostId: players[0].id,
    players: new Map(players.map((p) => [p.id, p])),
    turnOrder: players.map((p) => p.id),
    activeTurnIndex: 0,
    turnNumber: 1,
    shots,
    settings,
    createdAt: 0,
    ...over,
  };
}

/** Deterministic RNG: always picks the first candidate. */
const first = () => 0;
/** Always picks the last candidate. */
const last = () => 0.999999;

describe('bot targeting', () => {
  describe('both skills', () => {
    for (const skill of ['rookie', 'veteran'] as const) {
      it(`${skill}: never repeats a cell it already fired at`, () => {
        const state = match(
          [player('bot'), player('foe')],
          // Everything except 5,5 on a 5x5 board.
          Array.from({ length: 25 }, (_, i) =>
            shot('bot', (i % 5) + 1, Math.floor(i / 5) + 1),
          ).filter((s) => !(s.x === 5 && s.y === 5)),
        );

        expect(chooseShot(state, 'bot', skill, first)).toEqual({ x: 5, y: 5 });
      });

      it(`${skill}: stays on the board`, () => {
        const state = match([player('bot'), player('foe')]);
        for (const random of [first, last, Math.random]) {
          for (let i = 0; i < 50; i++) {
            const cell = chooseShot(state, 'bot', skill, random)!;
            expect(cell.x).toBeGreaterThanOrEqual(1);
            expect(cell.x).toBeLessThanOrEqual(5);
            expect(cell.y).toBeGreaterThanOrEqual(1);
            expect(cell.y).toBeLessThanOrEqual(5);
          }
        }
      });

      it(`${skill}: returns null once the board is exhausted`, () => {
        const all = Array.from({ length: 25 }, (_, i) =>
          shot('bot', (i % 5) + 1, Math.floor(i / 5) + 1),
        );
        expect(chooseShot(match([player('bot')], all), 'bot', skill, first)).toBeNull();
      });

      it(`${skill}: treats an ally's shot as taken`, () => {
        // The team shares one shot map; picking an ally's cell would just be
        // rejected and waste the turn.
        const teamState = match(
          [player('bot', 'A'), player('mate', 'A'), player('foe', 'B')],
          Array.from({ length: 25 }, (_, i) =>
            shot('mate', (i % 5) + 1, Math.floor(i / 5) + 1),
          ).filter((s) => !(s.x === 3 && s.y === 3)),
          { settings: { ...settings, mode: 'teams' } },
        );

        expect(chooseShot(teamState, 'bot', skill, first)).toEqual({ x: 3, y: 3 });
      });
    }
  });

  describe('veteran hunting', () => {
    it('works outward from a live hit', () => {
      const state = match([player('bot'), player('foe')], [shot('bot', 3, 3, hit())]);

      // Every choice must be orthogonally adjacent to the hit.
      for (let i = 0; i < 50; i++) {
        const cell = chooseShot(state, 'bot', 'veteran')!;
        expect(Math.abs(cell.x - 3) + Math.abs(cell.y - 3)).toBe(1);
      }
    });

    it('stops chasing once the ship is sunk', () => {
      // A sunk ship is finished business — continuing to poke at the wreck
      // would waste turns on cells that can't contain anything else.
      const state = match([player('bot'), player('foe')], [shot('bot', 3, 3, sunk())]);

      const picks = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const c = chooseShot(state, 'bot', 'veteran')!;
        picks.add(`${c.x},${c.y}`);
      }
      // Random again, so it ranges well beyond the four neighbours.
      expect(picks.size).toBeGreaterThan(4);
    });

    it('does not chase a miss', () => {
      const state = match([player('bot'), player('foe')], [shot('bot', 3, 3, [])]);
      const picks = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const c = chooseShot(state, 'bot', 'veteran')!;
        picks.add(`${c.x},${c.y}`);
      }
      expect(picks.size).toBeGreaterThan(4);
    });

    it('does not chase an opponent’s hit', () => {
      // Another player's hit tells this bot nothing it may act on.
      const state = match([player('bot'), player('foe')], [shot('foe', 3, 3, hit('bot'))]);
      const picks = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const c = chooseShot(state, 'bot', 'veteran')!;
        picks.add(`${c.x},${c.y}`);
      }
      expect(picks.size).toBeGreaterThan(4);
    });

    it('chases an ally’s hit in teams mode', () => {
      // Shared intel cuts both ways: a teammate's lead is the bot's lead.
      const state = match(
        [player('bot', 'A'), player('mate', 'A'), player('foe', 'B')],
        [shot('mate', 3, 3, hit())],
        { settings: { ...settings, mode: 'teams' } },
      );

      for (let i = 0; i < 30; i++) {
        const cell = chooseShot(state, 'bot', 'veteran')!;
        expect(Math.abs(cell.x - 3) + Math.abs(cell.y - 3)).toBe(1);
      }
    });

    it('does not chase off the edge of the board', () => {
      const state = match([player('bot'), player('foe')], [shot('bot', 1, 1, hit())]);

      // A corner hit has only two legal neighbours.
      const picks = new Set<string>();
      for (let i = 0; i < 50; i++) {
        const c = chooseShot(state, 'bot', 'veteran')!;
        picks.add(`${c.x},${c.y}`);
      }
      expect([...picks].sort()).toEqual(['1,2', '2,1']);
    });

    it('skips neighbours already taken', () => {
      const state = match(
        [player('bot'), player('foe')],
        [shot('bot', 3, 3, hit()), shot('bot', 3, 2), shot('bot', 2, 3), shot('bot', 4, 3)],
      );

      // Only 3,4 is left adjacent to the hit.
      for (let i = 0; i < 20; i++) {
        expect(chooseShot(state, 'bot', 'veteran')).toEqual({ x: 3, y: 4 });
      }
    });

    it('falls back to open water when every lead is exhausted', () => {
      const state = match(
        [player('bot'), player('foe')],
        [shot('bot', 1, 1, hit()), shot('bot', 1, 2), shot('bot', 2, 1)],
      );

      const cell = chooseShot(state, 'bot', 'veteran', first)!;
      // First open cell in board order, the hit and its neighbours being gone.
      expect(cell).toEqual({ x: 3, y: 1 });
    });
  });

  describe('rookie', () => {
    it('ignores hits entirely', () => {
      const state = match([player('bot'), player('foe')], [shot('bot', 3, 3, hit())]);

      const picks = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const c = chooseShot(state, 'bot', 'rookie')!;
        picks.add(`${c.x},${c.y}`);
      }
      // A veteran would be confined to the four neighbours here.
      expect(picks.size).toBeGreaterThan(4);
    });
  });
});
