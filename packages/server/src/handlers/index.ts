import type { Session, TypedServer, TypedSocket } from '../connection.js';
import { registerLobbyHandlers } from './lobby.js';
import { registerPlacementHandlers } from './placement.js';
import { registerCombatHandlers } from './combat.js';
import { registerConnectionHandlers } from './connection.js';

export function registerHandlers(io: TypedServer, socket: TypedSocket): void {
  const session = socket.data.session as Session;

  registerLobbyHandlers(io, socket, session);
  registerPlacementHandlers(io, socket, session);
  registerCombatHandlers(io, socket, session);
  registerConnectionHandlers(io, socket, session);
}
