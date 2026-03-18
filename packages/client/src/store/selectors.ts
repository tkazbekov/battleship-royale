import type { GameState } from './state';

export const selectIsMyTurn = (s: GameState): boolean =>
  s.activePlayerId !== null && s.activePlayerId === s.myPlayerId;
