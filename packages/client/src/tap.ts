import type { Cell } from '@battleship/shared';

export type TapAction = 'aim' | 'commit';

/**
 * What a tap or click on a board cell should do.
 *
 * A fine pointer has hover, so the target is already previewed and the click
 * commits. A coarse pointer has no hover, so the first tap stands in for it —
 * it aims and shows the preview — and only a second tap on the same cell
 * commits. That guard matters most in combat, where a cell is barely 22px on a
 * phone and firing can't be undone.
 */
export function resolveTap(
  coarse: boolean,
  aimed: Cell | null | undefined,
  target: Cell,
): TapAction {
  if (!coarse) return 'commit';
  if (aimed && aimed.x === target.x && aimed.y === target.y) return 'commit';
  return 'aim';
}
