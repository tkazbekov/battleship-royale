import { useState } from 'react';
import { MIN_PLAYERS, MAX_PLAYERS, boardSizeForPlayers } from '@battleship/shared';
import { useGameStore } from '../store';
import { connectSocket, emitCreateRoom, emitJoinRoom, emitStartGame } from '../socket';
import { PlayerList } from '../components/PlayerList';
import './LobbyScreen.css';

const ROOM_SIZES = Array.from(
  { length: MAX_PLAYERS - MIN_PLAYERS + 1 },
  (_, i) => MIN_PLAYERS + i,
);

export function LobbyScreen() {
  const displayName = useGameStore((s) => s.displayName);
  const setDisplayName = useGameStore((s) => s.setDisplayName);
  const connected = useGameStore((s) => s.connected);
  const lobbyMode = useGameStore((s) => s.lobbyMode);
  const inviteCode = useGameStore((s) => s.inviteCode);
  const isRoomCreator = useGameStore((s) => s.isRoomCreator);
  const players = useGameStore((s) => s.players);
  const myPlayerId = useGameStore((s) => s.myPlayerId);
  const maxPlayers = useGameStore((s) => s.maxPlayers);
  const hostId = useGameStore((s) => s.hostId);

  const [nameInput, setNameInput] = useState(displayName);
  const [codeInput, setCodeInput] = useState('');
  const [showJoin, setShowJoin] = useState(false);
  const [roomSize, setRoomSize] = useState(MAX_PLAYERS);

  const handleConnect = () => {
    const name = nameInput.trim();
    if (!name) return;
    setDisplayName(name);
    connectSocket(name);
  };

  const handleCreate = () => {
    emitCreateRoom(roomSize);
  };

  const handleJoin = () => {
    const code = codeInput.trim().toUpperCase();
    if (code.length !== 6) return;
    emitJoinRoom(code);
  };

  const handleStart = () => {
    emitStartGame();
  };

  if (!connected) {
    return (
      <div className="lobby animate-in">
        <div className="lobby__card">
          <h1>Battleship Royale</h1>
          <p className="lobby__subtitle">Multiplayer naval warfare</p>
          <div className="lobby__form">
            <input
              type="text"
              placeholder="Enter your name"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleConnect()}
              maxLength={20}
              autoFocus
            />
            <button
              className="btn-primary"
              onClick={handleConnect}
              disabled={!nameInput.trim()}
            >
              Set Sail
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (lobbyMode === 'waiting' && inviteCode) {
    return (
      <div className="lobby animate-in">
        <div className="lobby__card">
          <h2>Waiting Room</h2>
          <div className="lobby__invite">
            <span className="lobby__invite-label">Invite Code</span>
            <span className="lobby__invite-code">{inviteCode}</span>
            <button
              className="btn-secondary btn-small"
              onClick={() => navigator.clipboard.writeText(inviteCode)}
            >
              Copy
            </button>
          </div>
          <div className="lobby__players">
            <h3>
              Players ({players.length}/{maxPlayers})
            </h3>
            <PlayerList players={players} myPlayerId={myPlayerId} hostId={hostId} />
            <p className="lobby__hint">
              {boardSizeForPlayers(players.length)}×{boardSizeForPlayers(players.length)} ocean
              {players.length < maxPlayers && ' — grows as more captains join'}
            </p>
          </div>
          {isRoomCreator && (
            <button
              className="btn-primary"
              onClick={handleStart}
              disabled={players.length < MIN_PLAYERS}
            >
              {players.length < MIN_PLAYERS
                ? `Need ${MIN_PLAYERS - players.length} more player${MIN_PLAYERS - players.length === 1 ? '' : 's'}...`
                : `Start Game (${players.length} players)`}
            </button>
          )}
          {!isRoomCreator && (
            <p className="lobby__hint">Waiting for host to start the game...</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="lobby animate-in">
      <div className="lobby__card">
        <h2>Welcome, {displayName}</h2>
        <div className="lobby__room-size">
          <span className="lobby__room-size-label">Room size</span>
          <div className="lobby__room-size-options">
            {ROOM_SIZES.map((n) => (
              <button
                key={n}
                className={`lobby__size-btn ${roomSize === n ? 'lobby__size-btn--active' : ''}`}
                onClick={() => setRoomSize(n)}
                aria-pressed={roomSize === n}
              >
                {n}
              </button>
            ))}
          </div>
          <span className="lobby__hint">
            {boardSizeForPlayers(roomSize)}×{boardSizeForPlayers(roomSize)} ocean · last captain
            standing
          </span>
        </div>
        <div className="lobby__actions">
          <button className="btn-primary" onClick={handleCreate}>
            Create Room
          </button>
          <button className="btn-secondary" onClick={() => setShowJoin(!showJoin)}>
            Join Room
          </button>
        </div>
        {showJoin && (
          <div className="lobby__join-form animate-in">
            <input
              type="text"
              placeholder="Enter invite code"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === 'Enter' && handleJoin()}
              maxLength={6}
              autoFocus
            />
            <button
              className="btn-primary btn-small"
              onClick={handleJoin}
              disabled={codeInput.trim().length !== 6}
            >
              Join
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
