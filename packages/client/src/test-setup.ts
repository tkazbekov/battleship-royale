import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom implements neither of these, and both are read at module load by code
// under test — matchMedia by useCoarsePointer, PointerEvent by the tests that
// drive it.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

if (typeof window.PointerEvent === 'undefined') {
  class StubPointerEvent extends Event {
    pointerType: string;
    constructor(type: string, init: EventInit & { pointerType?: string } = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  window.PointerEvent = StubPointerEvent as unknown as typeof window.PointerEvent;
}

afterEach(cleanup);
