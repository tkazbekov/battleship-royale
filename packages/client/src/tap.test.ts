import { describe, it, expect } from 'vitest';
import { resolveTap } from './tap';

const cell = (x: number, y: number) => ({ x, y });

describe('resolveTap', () => {
  it('commits immediately on a fine pointer', () => {
    // Hover already previewed the target, so a click means "do it".
    expect(resolveTap(false, null, cell(3, 4))).toBe('commit');
    expect(resolveTap(false, cell(1, 1), cell(3, 4))).toBe('commit');
    expect(resolveTap(false, cell(3, 4), cell(3, 4))).toBe('commit');
  });

  it('aims on the first touch, with nothing lined up', () => {
    expect(resolveTap(true, null, cell(3, 4))).toBe('aim');
    expect(resolveTap(true, undefined, cell(3, 4))).toBe('aim');
  });

  it('commits when the second tap repeats the aimed cell', () => {
    expect(resolveTap(true, cell(3, 4), cell(3, 4))).toBe('commit');
  });

  it('re-aims when the second tap lands elsewhere', () => {
    // The misfire guard: a stray tap moves the crosshair, it doesn't shoot.
    expect(resolveTap(true, cell(3, 4), cell(3, 5))).toBe('aim');
    expect(resolveTap(true, cell(3, 4), cell(4, 4))).toBe('aim');
  });

  it('distinguishes transposed coordinates', () => {
    // (3,4) and (4,3) are different cells; comparing loosely would fire at
    // the wrong one.
    expect(resolveTap(true, cell(3, 4), cell(4, 3))).toBe('aim');
  });
});
