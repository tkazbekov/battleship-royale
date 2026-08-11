import type { Cell, MatchState } from '@battleship/shared';
import { alliesOf } from './game-engine.js';

/**
 * Bot targeting. Pure: takes a match state, returns a cell — no mutation, no
 * I/O, and the RNG is injectable so both strategies are tested rather than
 * observed.
 */

export type BotSkill = 'rookie' | 'veteran';

type Random = () => number;

function key(x: number, y: number): string {
  return `${x},${y}`;
}

/**
 * Cells this bot's side has already taken. In teams mode the duplicate-shot
 * rule spans the team, so an ally's shot is off limits too — targeting one
 * would just waste the turn on a rejection.
 */
function takenByTeam(state: MatchState, botId: string): Set<string> {
  const owners = new Set([botId, ...alliesOf(state, botId)]);
  const taken = new Set<string>();
  for (const shot of state.shots) {
    if (owners.has(shot.playerId)) taken.add(key(shot.x, shot.y));
  }
  return taken;
}

function inBounds(state: MatchState, x: number, y: number): boolean {
  return x >= 1 && x <= state.boardSize && y >= 1 && y <= state.boardSize;
}

/** Every legal cell left for this bot, in board order. */
function openCells(state: MatchState, taken: Set<string>): Cell[] {
  const open: Cell[] = [];
  for (let y = 1; y <= state.boardSize; y++) {
    for (let x = 1; x <= state.boardSize; x++) {
      if (!taken.has(key(x, y))) open.push({ x, y });
    }
  }
  return open;
}

function pick(cells: Cell[], random: Random): Cell | null {
  if (cells.length === 0) return null;
  return cells[Math.floor(random() * cells.length)];
}

/**
 * Cells worth chasing: orthogonal neighbours of a hit whose ship is still
 * afloat. A sunk ship is finished business, so its hits stop generating
 * targets — otherwise the bot keeps poking at a wreck.
 */
function huntTargets(state: MatchState, botId: string, taken: Set<string>): Cell[] {
  const owners = new Set([botId, ...alliesOf(state, botId)]);
  const targets: Cell[] = [];
  const seen = new Set<string>();

  for (const shot of state.shots) {
    if (!owners.has(shot.playerId)) continue;
    // A hit that sank its ship is closed out; anything still afloat is a lead.
    const live = shot.results.some((r) => r.hit && !r.sunk);
    if (!live) continue;

    for (const [dx, dy] of [
      [0, -1],
      [0, 1],
      [-1, 0],
      [1, 0],
    ]) {
      const x = shot.x + dx;
      const y = shot.y + dy;
      const k = key(x, y);
      if (!inBounds(state, x, y) || taken.has(k) || seen.has(k)) continue;
      seen.add(k);
      targets.push({ x, y });
    }
  }

  return targets;
}

/**
 * Picks a cell for a bot to fire at, or null when the board is exhausted.
 *
 * Rookie fires blind. Veteran hunts at random until something connects, then
 * works outward from the hit until that ship is dead — the classic algorithm,
 * and a markedly more awkward opponent.
 */
export function chooseShot(
  state: MatchState,
  botId: string,
  skill: BotSkill,
  random: Random = Math.random,
): Cell | null {
  const taken = takenByTeam(state, botId);

  if (skill === 'veteran') {
    const leads = huntTargets(state, botId, taken);
    const chased = pick(leads, random);
    if (chased) return chased;
  }

  return pick(openCells(state, taken), random);
}
