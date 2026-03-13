export interface ShipDefinition {
  type: string;
  size: number;
}

export const SHIP_DEFINITIONS: ShipDefinition[] = [
  { type: 'Carrier', size: 5 },
  { type: 'Battleship', size: 4 },
  { type: 'Destroyer', size: 3 },
  { type: 'Submarine', size: 3 },
  { type: 'Patrol Boat', size: 2 },
];

export const BOARD_SIZE = 10;
export const MAX_PLAYERS = 2;

export const PLACEMENT_TIME_LIMIT = 30;
export const TURN_TIME_LIMIT = 15;
export const RECONNECT_TIMEOUT = 30;

export const TOTAL_SHIP_CELLS = SHIP_DEFINITIONS.reduce((sum, s) => sum + s.size, 0);
