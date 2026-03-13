import { useState } from 'react';
import { useGameStore } from '../store';
import { connectSocket, emitCreateRoom, emitJoinRoom, emitStartGame } from '../socket';
import { PlayerList } from '../components/PlayerList';
import './LobbyScreen.css';

export function LobbyScreen() {
  const displayName = useGameStore((s) => s.displayName);
  const setDisplayName = useGameStore((s) => s.setDisplayName);
  const connected = useGameStore((s) => s.connected);
  const lobbyMode = useGameStore((s) => s.lobbyMode);
  const inviteCode = useGameStore((s) => s.inviteCode);
  const isRoomCreator = useGameStore((s) => s.isRoomCreator);
  const players = useGameStore((s) => s.players);
  const myPlayerId = useGameStore((s) => s.myPlayerId);

  const [nameInput, setNameInput] = useState(displayName);
  const [codeInput, setCodeInput] = useState('');
  const [showJoin, setShowJoin] = useState(false);

  const handleConnect = () => {
    const name = nameInput.trim();
    if (!name) return;
    setDisplayName(name);
    connectSocket(name);
  };

  const handleCreate = () => {
    emitCreateRoom();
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
            <h3>Players ({players.length})</h3>
            <PlayerList players={players} myPlayerId={myPlayerId} />
          </div>
          {isRoomCreator && (
            <button
              className="btn-primary"
              onClick={handleStart}
              disabled={players.length < 2}
            >
              {players.length < 2 ? 'Waiting for players...' : 'Start Game'}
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
