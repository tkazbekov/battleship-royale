import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useGameStore } from '../store';

// The screens import the socket layer at module load; stub it so nothing tries
// to open a connection and so we can assert on what was sent.
const emitFireShot = vi.fn();
const emitPlaceShips = vi.fn();
vi.mock('../socket', () => ({
  emitFireShot: (x: number, y: number) => emitFireShot(x, y),
  emitPlaceShips: (ships: unknown) => emitPlaceShips(ships),
  emitPlacementPreview: () => {},
  cancelPlacementPreview: () => {},
}));

const { PlacementScreen } = await import('./PlacementScreen');
const { CombatScreen } = await import('./CombatScreen');

/** Flips useCoarsePointer by dispatching the event it actually listens for. */
function setPointer(type: 'touch' | 'mouse') {
  window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: type }));
}

function cell(x: number, y: number): HTMLElement {
  const el = document.querySelector(`[data-x="${x}"][data-y="${y}"]`);
  if (!el) throw new Error(`no cell at ${x},${y}`);
  return el as HTMLElement;
}

const baseState = {
  boardSize: 10,
  myPlayerId: 'me',
  players: [
    { id: 'me', displayName: 'Me', alive: true, hits: 0, misses: 0, shipsRemaining: 5, connected: true },
  ],
  shots: [],
  sunkShips: [],
  allyIds: [],
  allyShips: [],
  allyPlacements: [],
  myShips: [],
  mode: 'ffa' as const,
  isSpectator: false,
};

beforeEach(() => {
  emitFireShot.mockClear();
  emitPlaceShips.mockClear();
  setPointer('mouse');
});

describe('combat firing', () => {
  beforeEach(() => {
    useGameStore.setState({
      ...baseState,
      phase: 'combat',
      isMyTurn: true,
      activePlayerId: 'me',
      turnNumber: 1,
      turnOrder: ['me'],
      viewMode: 'combat',
      turnEndsAt: null,
      matchEndsAt: null,
      lastShotResult: null,
    });
  });

  it('fires on a single click with a mouse', () => {
    render(<CombatScreen />);
    fireEvent.click(cell(3, 4));

    expect(emitFireShot).toHaveBeenCalledExactlyOnceWith(3, 4);
  });

  it('aims without firing on the first tap', () => {
    setPointer('touch');
    render(<CombatScreen />);
    fireEvent.click(cell(3, 4));

    expect(emitFireShot).not.toHaveBeenCalled();
    // The aim has to be visible, or the player has no idea they're one tap away.
    expect(screen.getByText(/tap again to fire/i)).toBeTruthy();
    expect(screen.getByText(/D3/)).toBeTruthy();
  });

  it('fires on a second tap at the same cell', () => {
    setPointer('touch');
    render(<CombatScreen />);
    fireEvent.click(cell(3, 4));
    fireEvent.click(cell(3, 4));

    expect(emitFireShot).toHaveBeenCalledExactlyOnceWith(3, 4);
  });

  it('re-aims instead of firing when the second tap lands elsewhere', () => {
    // The misfire guard: a stray thumb moves the crosshair, it doesn't shoot.
    setPointer('touch');
    render(<CombatScreen />);
    fireEvent.click(cell(3, 4));
    fireEvent.click(cell(7, 2));

    expect(emitFireShot).not.toHaveBeenCalled();
    expect(screen.getByText(/B7/)).toBeTruthy();
  });

  it('does not fire when it is not your turn', () => {
    useGameStore.setState({ isMyTurn: false, activePlayerId: 'them' });
    setPointer('touch');
    render(<CombatScreen />);
    fireEvent.click(cell(3, 4));
    fireEvent.click(cell(3, 4));

    expect(emitFireShot).not.toHaveBeenCalled();
  });
});

describe('placement', () => {
  beforeEach(() => {
    useGameStore.setState({
      ...baseState,
      phase: 'placing',
      placedShips: [],
      selectedShipType: 'Carrier',
      orientation: 'horizontal',
      placementReady: false,
      placementEndsAt: null,
    });
  });

  it('places on a single click with a mouse', () => {
    render(<PlacementScreen />);
    fireEvent.mouseEnter(cell(2, 2));
    fireEvent.click(cell(2, 2));

    expect(useGameStore.getState().placedShips).toHaveLength(1);
  });

  it('shows the ghost without placing on the first tap', () => {
    setPointer('touch');
    render(<PlacementScreen />);
    fireEvent.click(cell(2, 2));

    expect(useGameStore.getState().placedShips).toHaveLength(0);
    // Hover is what normally previews; on touch the first tap must stand in,
    // otherwise the ship lands blind.
    expect(document.querySelectorAll('.cell--ghost-valid').length).toBe(5);
  });

  it('places on a second tap at the same cell', () => {
    setPointer('touch');
    render(<PlacementScreen />);
    fireEvent.click(cell(2, 2));
    fireEvent.click(cell(2, 2));

    const placed = useGameStore.getState().placedShips;
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ type: 'Carrier', origin: { x: 2, y: 2 } });
  });

  it('moves the ghost when the second tap lands elsewhere', () => {
    setPointer('touch');
    render(<PlacementScreen />);
    fireEvent.click(cell(2, 2));
    fireEvent.click(cell(5, 6));

    expect(useGameStore.getState().placedShips).toHaveLength(0);
  });

  it('ignores synthetic hover from a tap', () => {
    // Browsers fire mouseenter after a tap. If that reached the ghost, the
    // first tap would both aim and place.
    setPointer('touch');
    render(<PlacementScreen />);
    fireEvent.mouseEnter(cell(4, 4));
    fireEvent.click(cell(4, 4));

    expect(useGameStore.getState().placedShips).toHaveLength(0);
  });
});
