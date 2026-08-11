type Timer = ReturnType<typeof setTimeout>;

const turnTimers = new Map<string, Timer>();
const placementTimers = new Map<string, Timer>();
const rematchTimers = new Map<string, Timer>();

export function setTurnTimer(matchId: string, timer: Timer): void {
  turnTimers.set(matchId, timer);
}

export function clearTurnTimer(matchId: string): void {
  const timer = turnTimers.get(matchId);
  if (timer) {
    clearTimeout(timer);
    turnTimers.delete(matchId);
  }
}

export function setPlacementTimer(matchId: string, timer: Timer): void {
  placementTimers.set(matchId, timer);
}

export function clearPlacementTimer(matchId: string): void {
  const timer = placementTimers.get(matchId);
  if (timer) {
    clearTimeout(timer);
    placementTimers.delete(matchId);
  }
}

export function setRematchTimer(matchId: string, timer: Timer): void {
  rematchTimers.set(matchId, timer);
}

export function clearRematchTimer(matchId: string): void {
  const timer = rematchTimers.get(matchId);
  if (timer) {
    clearTimeout(timer);
    rematchTimers.delete(matchId);
  }
}

export function clearMatchTimers(matchId: string): void {
  clearTurnTimer(matchId);
  clearPlacementTimer(matchId);
  clearRematchTimer(matchId);
}
