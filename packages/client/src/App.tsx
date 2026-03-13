import { useEffect } from 'react';
import { useGameStore } from './store';
import { connectSocket } from './socket';
import { safeSessionGet } from './session-storage';
import { LobbyScreen } from './screens/LobbyScreen';
import { PlacementScreen } from './screens/PlacementScreen';
import { CombatScreen } from './screens/CombatScreen';
import { GameOverScreen } from './screens/GameOverScreen';
import './App.css';

function App() {
  const phase = useGameStore((s) => s.phase);
  const connected = useGameStore((s) => s.connected);
  const myPlayerId = useGameStore((s) => s.myPlayerId);
  const error = useGameStore((s) => s.error);
  const clearError = useGameStore((s) => s.clearError);

  useEffect(() => {
    const savedToken = safeSessionGet('sessionToken');
    if (savedToken) {
      connectSocket('');
    }
  }, []);

  let screen: React.ReactNode;
  switch (phase) {
    case 'placing':
      screen = <PlacementScreen />;
      break;
    case 'combat':
      screen = <CombatScreen />;
      break;
    case 'finished':
      screen = <GameOverScreen />;
      break;
    default:
      screen = <LobbyScreen />;
      break;
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>Battleship Royale</h1>
        {myPlayerId && (
          <div className="connection-status">
            <div className={`connection-dot ${connected ? '' : 'disconnected'}`} />
            <span>{connected ? 'Connected' : 'Offline'}</span>
          </div>
        )}
      </header>
      <main className="app-main">{screen}</main>
      {error && (
        <div className="error-toast" onClick={clearError}>
          {error}
        </div>
      )}
    </div>
  );
}

export default App;
