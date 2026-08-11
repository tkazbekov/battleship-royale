import { useState } from 'react';
import {
  MIN_PLAYERS,
  MAX_PLAYERS,
  TEAM_NAMES,
  MIN_TEAMS,
  MAX_TEAMS,
  activeTeams,
  type TeamId,
  MATCH_TIME_LIMIT_OPTIONS,
  boardSizeForPlayers,
  type MatchMode,
  DEFAULT_GROUP_SIZE,
  MIN_GROUP_SIZE,
} from '@battleship/shared';
import { useGameStore } from '../store';
import {
  connectSocket,
  emitCreateRoom,
  emitJoinRoom,
  emitStartGame,
  emitSetTeam,
  emitAutoBalanceTeams,
  emitFindMatch,
  emitCancelMatchSearch,
  emitAddBot,
  emitRemoveBot,
  emitCreateTournament,
  emitJoinTournament,
} from '../socket';
import { PlayerList } from '../components/PlayerList';
import './LobbyScreen.css';

const TEAM_COUNT_OPTIONS = Array.from(
  { length: MAX_TEAMS - MIN_TEAMS + 1 },
  (_, i) => MIN_TEAMS + i,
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
  const [mode, setMode] = useState<MatchMode>('ffa');
  const [timeLimit, setTimeLimit] = useState<number>(0);
  const [teamCount, setTeamCount] = useState<number>(MIN_TEAMS);
  const [showTournament, setShowTournament] = useState(false);
  const [groupSize, setGroupSize] = useState<number>(DEFAULT_GROUP_SIZE);
  const [tourCodeInput, setTourCodeInput] = useState('');

  const matchMode = useGameStore((s) => s.mode);
  const matchTeamCount = useGameStore((s) => s.teamCount);
  const myTeamId = useGameStore((s) => s.myTeamId);
  const search = useGameStore((s) => s.search);

  // The fleets this match actually uses — not every fleet that exists.
  const fleets = activeTeams(matchTeamCount);
  const sizeOf = (t: TeamId) => players.filter((p) => p.teamId === t).length;
  const emptyFleets = fleets.filter((t) => sizeOf(t) === 0);
  const bots = players.filter((p) => p.isBot);
  const teamsReady = emptyFleets.length === 0;
  const canStart =
    players.length >= MIN_PLAYERS && (matchMode !== 'teams' || teamsReady);

  const handleConnect = () => {
    const name = nameInput.trim();
    if (!name) return;
    setDisplayName(name);
    connectSocket(name);
  };

  const handleCreate = () => {
    emitCreateRoom(roomSize, mode, timeLimit, teamCount);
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

  if (lobbyMode === 'searching') {
    return (
      <div className="lobby animate-in">
        <div className="lobby__card">
          <h2>Finding a match…</h2>
          <p className="lobby__hint">
            {search
              ? `${search.mode === 'teams' ? 'Teams' : 'Free-for-all'} · ${search.waiting}/${search.target} captains ready`
              : 'Joining the queue…'}
          </p>
          <button className="btn-secondary" onClick={emitCancelMatchSearch}>
            Cancel
          </button>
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
            <PlayerList
              players={players}
              myPlayerId={myPlayerId}
              hostId={hostId}
              showTeams={matchMode === 'teams'}
            />
            <p className="lobby__hint">
              {boardSizeForPlayers(players.length)}×{boardSizeForPlayers(players.length)} ocean
              {players.length < maxPlayers && ' — grows as more captains join'}
            </p>
          </div>

          {matchMode === 'teams' && (
            <div className="lobby__teams">
              <span className="lobby__room-size-label">Pick your fleet</span>
              <div className="lobby__room-size-options">
                {fleets.map((t) => (
                  <button
                    key={t}
                    className={`lobby__team-btn lobby__team-btn--${t.toLowerCase()} ${myTeamId === t ? 'lobby__team-btn--active' : ''}`}
                    onClick={() => emitSetTeam(t)}
                    aria-pressed={myTeamId === t}
                  >
                    {TEAM_NAMES[t]} ({sizeOf(t)})
                  </button>
                ))}
              </div>
              {isRoomCreator && (
                <button
                  className="btn-secondary btn-small"
                  onClick={emitAutoBalanceTeams}
                >
                  Auto-balance
                </button>
              )}
            </div>
          )}

          {isRoomCreator && (
            <div className="lobby__bots">
              <span className="lobby__room-size-label">Add a bot</span>
              <div className="lobby__room-size-options">
                <button
                  className="lobby__mode-btn"
                  onClick={() => emitAddBot('rookie')}
                  disabled={players.length >= maxPlayers}
                >
                  Rookie
                </button>
                <button
                  className="lobby__mode-btn"
                  onClick={() => emitAddBot('veteran')}
                  disabled={players.length >= maxPlayers}
                >
                  Veteran
                </button>
                {bots.length > 0 && (
                  <button
                    className="btn-secondary btn-small"
                    onClick={() => emitRemoveBot(bots[bots.length - 1].id)}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          )}

          {isRoomCreator && (
            <button className="btn-primary" onClick={handleStart} disabled={!canStart}>
              {players.length < MIN_PLAYERS
                ? `Need ${MIN_PLAYERS - players.length} more player${MIN_PLAYERS - players.length === 1 ? '' : 's'}...`
                : !teamsReady && matchMode === 'teams'
                  ? emptyFleets.length === 1
                    ? `${TEAM_NAMES[emptyFleets[0]]} needs a captain...`
                    : 'Every fleet needs a captain...'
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
          <span className="lobby__room-size-label">Mode</span>
          <div className="lobby__room-size-options">
            <button
              className={`lobby__mode-btn ${mode === 'ffa' ? 'lobby__size-btn--active' : ''}`}
              onClick={() => setMode('ffa')}
              aria-pressed={mode === 'ffa'}
            >
              Free-for-all
            </button>
            <button
              className={`lobby__mode-btn ${mode === 'teams' ? 'lobby__size-btn--active' : ''}`}
              onClick={() => setMode('teams')}
              aria-pressed={mode === 'teams'}
            >
              Teams
            </button>
          </div>
        </div>
        {mode === 'teams' && (
          <div className="lobby__room-size">
            <span className="lobby__room-size-label">Fleets</span>
            <div className="lobby__room-size-options">
              {TEAM_COUNT_OPTIONS.map((n) => (
                <button
                  key={n}
                  className={`lobby__mode-btn ${teamCount === n ? 'lobby__size-btn--active' : ''}`}
                  onClick={() => setTeamCount(n)}
                  aria-pressed={teamCount === n}
                >
                  {n}
                </button>
              ))}
            </div>
            <span className="lobby__hint">
              {roomSize >= teamCount
                ? `${Array(teamCount).fill(Math.floor(roomSize / teamCount)).join('v')} at ${roomSize} players`
                : `Needs at least ${teamCount} players`}
            </span>
          </div>
        )}
        <div className="lobby__room-size">
          <span className="lobby__room-size-label">Room size</span>
          <div className="lobby__stepper">
            <button
              className="lobby__size-btn"
              onClick={() => setRoomSize((n) => Math.max(MIN_PLAYERS, n - 1))}
              disabled={roomSize <= MIN_PLAYERS}
              aria-label="Fewer players"
            >
              −
            </button>
            <span className="lobby__stepper-value">{roomSize}</span>
            <button
              className="lobby__size-btn"
              onClick={() => setRoomSize((n) => Math.min(MAX_PLAYERS, n + 1))}
              disabled={roomSize >= MAX_PLAYERS}
              aria-label="More players"
            >
              +
            </button>
          </div>
          <span className="lobby__hint">
            {boardSizeForPlayers(roomSize)}×{boardSizeForPlayers(roomSize)} ocean ·{' '}
            {mode === 'teams' ? 'last fleet standing' : 'last captain standing'}
          </span>
        </div>
        <div className="lobby__room-size">
          <span className="lobby__room-size-label">Match clock</span>
          <div className="lobby__room-size-options">
            {MATCH_TIME_LIMIT_OPTIONS.map((secs) => (
              <button
                key={secs}
                className={`lobby__mode-btn ${timeLimit === secs ? 'lobby__size-btn--active' : ''}`}
                onClick={() => setTimeLimit(secs)}
                aria-pressed={timeLimit === secs}
              >
                {secs === 0 ? 'Off' : `${secs / 60} min`}
              </button>
            ))}
          </div>
          {timeLimit > 0 && (
            <span className="lobby__hint">
              When time runs out, most hits wins
              {mode === 'teams' ? ' — totalled per fleet' : ''}.
            </span>
          )}
        </div>
        <div className="lobby__actions">
          <button
            className="btn-primary"
            onClick={() => emitFindMatch(roomSize, mode, teamCount)}
          >
            Quick Match
          </button>
          <button className="btn-secondary" onClick={handleCreate}>
            Create Room
          </button>
          <button className="btn-secondary" onClick={() => setShowJoin(!showJoin)}>
            Join Room
          </button>
        </div>
        <button
          className="lobby__disclosure"
          onClick={() => setShowTournament(!showTournament)}
          aria-expanded={showTournament}
        >
          {showTournament ? '▾' : '▸'} Free-for-all tournament
        </button>
        {showTournament && (
          <div className="lobby__room-size animate-in">
            <span className="lobby__room-size-label">Group size</span>
            <div className="lobby__stepper">
              <button
                className="lobby__size-btn"
                onClick={() => setGroupSize((n) => Math.max(MIN_GROUP_SIZE, n - 1))}
                disabled={groupSize <= MIN_GROUP_SIZE}
                aria-label="Smaller groups"
              >
                −
              </button>
              <span className="lobby__stepper-value">{groupSize}</span>
              <button
                className="lobby__size-btn"
                onClick={() => setGroupSize((n) => Math.min(MAX_PLAYERS, n + 1))}
                disabled={groupSize >= MAX_PLAYERS}
                aria-label="Bigger groups"
              >
                +
              </button>
            </div>
            <span className="lobby__hint">
              Rounds of {groupSize}-player matches; each group's last captain standing goes
              through. Every entrant scores points.
            </span>
            <div className="lobby__actions">
              <button
                className="btn-secondary"
                onClick={() => emitCreateTournament(groupSize, timeLimit)}
              >
                Create
              </button>
            </div>
            <div className="lobby__join-form">
              <input
                type="text"
                placeholder="Tournament code"
                value={tourCodeInput}
                onChange={(e) => setTourCodeInput(e.target.value.toUpperCase())}
                onKeyDown={(e) =>
                  e.key === 'Enter' &&
                  tourCodeInput.trim().length === 6 &&
                  emitJoinTournament(tourCodeInput)
                }
                maxLength={6}
              />
              <button
                className="btn-primary btn-small"
                onClick={() => emitJoinTournament(tourCodeInput)}
                disabled={tourCodeInput.trim().length !== 6}
              >
                Join
              </button>
            </div>
          </div>
        )}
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
