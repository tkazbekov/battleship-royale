import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { TournamentView } from '@battleship/shared';
import { useGameStore } from '../store';

const emitSpectateMatch = vi.fn();
const emitStartTournament = vi.fn();
const emitAddTournamentBot = vi.fn();

vi.mock('../socket', () => ({
  emitSpectateMatch: (id: string) => emitSpectateMatch(id),
  emitStartTournament: () => emitStartTournament(),
  emitAddTournamentBot: () => emitAddTournamentBot(),
  emitRemoveTournamentBot: () => {},
  emitLeaveTournament: () => {},
  emitFireShot: () => {},
  emitPlaceShips: () => {},
  emitPlacementPreview: () => {},
  cancelPlacementPreview: () => {},
  connectSocket: () => {},
}));

const { TournamentScreen } = await import('./TournamentScreen');
const App = (await import('../App')).default;

function entrant(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    displayName: name,
    playerIds: [`p-${id}`],
    isBot: false,
    hits: 0,
    misses: 0,
    roundsPlayed: 1,
    ...extra,
  };
}

/** Two groups of two: mine is live, the other is live and watchable. */
function running(): TournamentView {
  return {
    id: 't1',
    code: 'ABC123',
    hostId: 'p-a',
    format: 'ffa',
    phase: 'running',
    settings: { groupSize: 2, matchTimeLimit: 0 },
    entrants: [entrant('a', 'Me'), entrant('b', 'Rival'), entrant('c', 'Cass'), entrant('d', 'Dee')],
    rounds: [
      {
        index: 0,
        groups: [
          { entrantIds: ['a', 'b'], matchId: 'm-mine', complete: false },
          { entrantIds: ['c', 'd'], matchId: 'm-other', complete: false },
        ],
      },
    ],
    myMatchId: 'm-mine',
  };
}

beforeEach(() => {
  emitSpectateMatch.mockClear();
  emitStartTournament.mockClear();
  emitAddTournamentBot.mockClear();
  useGameStore.setState({ myPlayerId: 'p-a', tournament: null, phase: null, matchId: null });
});

describe('tournament lobby', () => {
  const lobby: TournamentView = {
    id: 't1',
    code: 'ABC123',
    hostId: 'p-a',
    format: 'ffa',
    phase: 'lobby',
    settings: { groupSize: 4, matchTimeLimit: 0 },
    entrants: [entrant('a', 'Me'), entrant('b', 'Bot One', { isBot: true })],
    rounds: [],
  };

  it('shows the code and lets the host start', () => {
    useGameStore.setState({ tournament: lobby });
    render(<TournamentScreen />);

    expect(screen.getByText('ABC123')).toBeTruthy();
    fireEvent.click(screen.getByText('Start tournament'));
    expect(emitStartTournament).toHaveBeenCalled();
  });

  it('gives a guest no host controls', () => {
    useGameStore.setState({ tournament: lobby, myPlayerId: 'p-b' });
    render(<TournamentScreen />);

    expect(screen.queryByText('Start tournament')).toBeNull();
    expect(screen.queryByText('Add bot')).toBeNull();
  });

  it('will not start a field of one', () => {
    useGameStore.setState({ tournament: { ...lobby, entrants: [entrant('a', 'Me')] } });
    render(<TournamentScreen />);

    fireEvent.click(screen.getByText('Start tournament'));
    expect(emitStartTournament).not.toHaveBeenCalled();
  });
});

describe('bracket', () => {
  it('offers to watch another group but not your own match', () => {
    useGameStore.setState({ tournament: running() });
    render(<TournamentScreen />);

    const watch = screen.getAllByText('Watch');
    expect(watch).toHaveLength(1);

    fireEvent.click(watch[0]);
    expect(emitSpectateMatch).toHaveBeenCalledWith('m-other');
  });

  it('offers no way to watch a group that already finished', () => {
    const t = running();
    t.rounds[0].groups[1] = {
      entrantIds: ['c', 'd'],
      matchId: 'm-other',
      winnerId: 'c',
      complete: true,
    };
    useGameStore.setState({ tournament: t });
    render(<TournamentScreen />);

    expect(screen.queryByText('Watch')).toBeNull();
  });

  it('tells you where you stand', () => {
    const t = running();
    t.myMatchId = undefined;
    t.entrants[0].eliminatedInRound = 0;
    useGameStore.setState({ tournament: t });
    render(<TournamentScreen />);

    expect(screen.getByText(/Knocked out in round 1/)).toBeTruthy();
  });
});

describe('standings', () => {
  const finished: TournamentView = {
    ...running(),
    phase: 'finished',
    championId: 'a',
    myMatchId: undefined,
    standings: [
      { entrantId: 'a', displayName: 'Me', place: 1, points: 15, hits: 30, misses: 5, roundsPlayed: 2 },
      { entrantId: 'b', displayName: 'Rival', place: 2, points: 10, hits: 20, misses: 9, roundsPlayed: 2, eliminatedInRound: 1 },
      { entrantId: 'c', displayName: 'Cass', place: 3, points: 7, hits: 8, misses: 12, roundsPlayed: 1, eliminatedInRound: 0 },
      { entrantId: 'd', displayName: 'Dee', place: 4, points: 5, hits: 3, misses: 14, roundsPlayed: 1, eliminatedInRound: 0 },
    ],
  };

  it('names the champion and lists every entrant with their points', () => {
    useGameStore.setState({ tournament: finished });
    render(<TournamentScreen />);

    expect(screen.getByText('Champion')).toBeTruthy();
    const rows = document.querySelectorAll('.tournament__standings tbody tr');
    expect(rows).toHaveLength(4);
    expect(rows[0].textContent).toContain('15');
    expect(rows[3].textContent).toContain('Dee');
  });
});

describe('routing', () => {
  it('shows the bracket between rounds', () => {
    useGameStore.setState({ tournament: running(), phase: null });
    render(<App />);
    expect(screen.getByText('Free-for-all tournament')).toBeTruthy();
  });

  it('yields to your own match while it is being played', () => {
    useGameStore.setState({
      tournament: running(),
      phase: 'combat',
      matchId: 'm-mine',
      boardSize: 10,
      players: [
        { id: 'p-a', displayName: 'Me', alive: true, hits: 0, misses: 0, shipsRemaining: 5, connected: true },
      ],
      shots: [],
      sunkShips: [],
      myShips: [],
      allyIds: [],
      allyShips: [],
      turnOrder: ['p-a'],
      activePlayerId: 'p-a',
      turnNumber: 1,
      isMyTurn: true,
      isSpectator: false,
    });
    render(<App />);

    expect(screen.queryByText('Free-for-all tournament')).toBeNull();
    expect(screen.getByText('Turn 1')).toBeTruthy();
  });

  it('returns to the bracket once the match is over', () => {
    // A tournament match ends into the bracket, not a rematch vote.
    useGameStore.setState({ tournament: running(), phase: 'finished' });
    render(<App />);
    expect(screen.getByText('Free-for-all tournament')).toBeTruthy();
  });
});
