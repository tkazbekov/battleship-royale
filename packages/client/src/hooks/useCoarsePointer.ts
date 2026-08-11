import { useSyncExternalStore } from 'react';

/**
 * Whether the player is currently using a coarse pointer (finger or pen).
 *
 * Seeded from the media query, then updated from the pointerType of each
 * pointerdown. Tracking the last *actual* input rather than the device's
 * capabilities means a touchscreen laptop follows whichever the player just
 * reached for, instead of being locked into touch mode forever because the
 * hardware happens to support it.
 */

const query =
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(pointer: coarse)')
    : null;

let coarse = query?.matches ?? false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (next === coarse) return;
  coarse = next;
  for (const listener of listeners) listener();
}

if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => set(e.pointerType === 'touch' || e.pointerType === 'pen'),
    // Capture, so the mode is already correct by the time a handler that
    // depends on it runs for this same interaction.
    { capture: true, passive: true },
  );
  query?.addEventListener?.('change', (e) => set(e.matches));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => coarse,
    () => false, // Server render: assume fine, hydration corrects it.
  );
}
