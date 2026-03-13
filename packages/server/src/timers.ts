const turnTimers = new Map<string, ReturnType<typeof setTimeout>>();
const placementTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function setTurnTimer(matchId: string, timer: ReturnType<typeof setTimeout>): void {
  turnTimers.set(matchId, timer);
}

export function clearTurnTimer(matchId: string): void {
  const timer = turnTimers.get(matchId);
  if (timer) {
    clearTimeout(timer);
    turnTimers.delete(matchId);
  }
}

export function setPlacementTimer(matchId: string, timer: ReturnType<typeof setTimeout>): void {
  placementTimers.set(matchId, timer);
}

export function clearPlacementTimer(matchId: string): void {
  const timer = placementTimers.get(matchId);
  if (timer) {
    clearTimeout(timer);
    placementTimers.delete(matchId);
  }
}

export function clearMatchTimers(matchId: string): void {
  clearTurnTimer(matchId);
  clearPlacementTimer(matchId);
}
