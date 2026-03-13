import { useSyncExternalStore, useCallback } from 'react';
import { getServerOffset } from '../time-sync';

function getRemainingSeconds(endsAt: number | null): number {
  if (endsAt === null) return 0;
  const serverNow = Date.now() + getServerOffset();
  return Math.max(0, Math.ceil((endsAt - serverNow) / 1000));
}

export function useTimer(endsAt: number | null): number {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (endsAt === null) return () => {};
      const interval = setInterval(onStoreChange, 250);
      return () => clearInterval(interval);
    },
    [endsAt],
  );

  const getSnapshot = useCallback(
    () => getRemainingSeconds(endsAt),
    [endsAt],
  );

  return useSyncExternalStore(subscribe, getSnapshot);
}
