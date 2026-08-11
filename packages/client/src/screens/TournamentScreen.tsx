import { useGameStore } from '../store';
import {
  emitAddTournamentBot,
  emitRemoveTournamentBot,
  emitStartTournament,
  emitSpectateMatch,
  emitLeaveTournament,
} from '../socket';
import { MIN_ENTRANTS, MAX_ENTRANTS } from '@battleship/shared';
import type { Entrant, TournamentGroup, TournamentView } from '@battleship/shared';
import './TournamentScreen.css';

/**
 * The bracket. Shown whenever you're in a tournament but not in a live match
 * of your own — between rounds, and after the final.
 *
 * Labelled a free-for-all tournament throughout, so a team format reads as a
 * sibling rather than a replacement.
 */
export function TournamentScreen() {
  const t = useGameStore((s) => s.tournament);
  const myPlayerId = useGameStore((s) => s.myPlayerId);

  if (!t) return null;

  const isHost = t.hostId === myPlayerId;
  const myEntrant = t.entrants.find((e) => e.playerIds.includes(myPlayerId ?? ''));

  return (
    <div className="tournament animate-in">
      <div className="tournament__card">
        <header className="tournament__header">
          <h2>Free-for-all tournament</h2>
          <span className="tournament__format">
            Groups of {t.settings.groupSize} · last captain standing advances
          </span>
        </header>

        {t.phase === 'lobby' && <Lobby t={t} isHost={isHost} />}
        {t.phase === 'running' && <Bracket t={t} myEntrant={myEntrant} />}
        {t.phase === 'finished' && <Results t={t} myEntrant={myEntrant} />}

        <div className="tournament__actions">
          <button className="btn-secondary btn-small" onClick={emitLeaveTournament}>
            {t.phase === 'finished' ? 'Back to lobby' : 'Leave tournament'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Lobby({ t, isHost }: { t: TournamentView; isHost: boolean }) {
  const enough = t.entrants.length >= MIN_ENTRANTS;
  const full = t.entrants.length >= MAX_ENTRANTS;

  return (
    <>
      <div className="tournament__invite">
        <span className="tournament__invite-label">Tournament code</span>
        <span className="tournament__invite-code">{t.code}</span>
        <button
          className="btn-secondary btn-small"
          onClick={() => navigator.clipboard?.writeText(t.code)}
        >
          Copy
        </button>
      </div>

      <ul className="tournament__entrants">
        {t.entrants.map((e) => (
          <li key={e.id} className="tournament__entrant">
            <span className="tournament__entrant-name">
              {e.displayName}
              {e.isBot && <span className="tournament__tag">BOT</span>}
              {e.playerIds.includes(t.hostId) && <span className="tournament__tag">HOST</span>}
            </span>
            {isHost && e.isBot && (
              <button
                className="tournament__remove"
                onClick={() => emitRemoveTournamentBot(e.id)}
                aria-label={`Remove ${e.displayName}`}
              >
                ×
              </button>
            )}
          </li>
        ))}
      </ul>

      <p className="tournament__hint">
        {t.entrants.length} of {MAX_ENTRANTS} entrants ·{' '}
        {enough ? `${roundsFor(t.entrants.length, t.settings.groupSize)} rounds to a champion` : `need ${MIN_ENTRANTS}`}
      </p>

      {isHost ? (
        <div className="tournament__host-actions">
          <button
            className="btn-secondary"
            onClick={emitAddTournamentBot}
            disabled={full}
          >
            Add bot
          </button>
          <button className="btn-primary" onClick={emitStartTournament} disabled={!enough}>
            Start tournament
          </button>
        </div>
      ) : (
        <p className="tournament__hint">Waiting for the host to start…</p>
      )}
    </>
  );
}

/** How many rounds a field of this size takes — one survivor per group. */
function roundsFor(entrants: number, groupSize: number): number {
  let n = entrants;
  let rounds = 0;
  while (n > 1) {
    n = Math.ceil(n / Math.max(2, groupSize));
    rounds++;
  }
  return rounds;
}

function Bracket({ t, myEntrant }: { t: TournamentView; myEntrant?: Entrant }) {
  const stopSpectating = useGameStore((s) => s.stopSpectating);
  const out = myEntrant?.eliminatedInRound !== undefined;

  return (
    <>
      <p className={`tournament__status ${out ? 'tournament__status--out' : ''}`}>
        {out
          ? `Knocked out in round ${(myEntrant!.eliminatedInRound ?? 0) + 1} — watch the rest play out.`
          : t.myMatchId
            ? 'Your match is under way.'
            : 'You advanced. Waiting for the round to finish…'}
      </p>

      {[...t.rounds].reverse().map((round) => (
        <section key={round.index} className="tournament__round">
          <h3>
            Round {round.index + 1}
            {round.index === t.rounds.length - 1 && round.groups.length === 1 && ' — final'}
          </h3>
          <div className="tournament__groups">
            {round.groups.map((group, i) => (
              <Group
                key={i}
                t={t}
                group={group}
                index={i}
                mine={group.matchId !== undefined && group.matchId === t.myMatchId}
                onSpectate={() => {
                  stopSpectating();
                  emitSpectateMatch(group.matchId!);
                }}
              />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

function Group({
  t,
  group,
  index,
  mine,
  onSpectate,
}: {
  t: TournamentView;
  group: TournamentGroup;
  index: number;
  mine: boolean;
  onSpectate: () => void;
}) {
  const bye = group.entrantIds.length === 1;
  const live = !group.complete && group.matchId !== undefined;

  return (
    <div className={`tournament__group ${mine ? 'tournament__group--mine' : ''}`}>
      <div className="tournament__group-head">
        <span>Group {index + 1}</span>
        <span className="tournament__group-state">
          {bye ? 'bye' : group.complete ? 'done' : live ? 'live' : 'starting'}
        </span>
      </div>
      <ul>
        {group.entrantIds.map((id) => {
          const entrant = t.entrants.find((e) => e.id === id);
          const won = group.complete && group.winnerId === id;
          const lost = group.complete && group.winnerId !== id;
          return (
            <li
              key={id}
              className={won ? 'tournament__won' : lost ? 'tournament__lost' : ''}
            >
              {entrant?.displayName ?? 'Unknown'}
              {won && ' ✓'}
            </li>
          );
        })}
      </ul>
      {live && !mine && (
        <button className="btn-secondary btn-small" onClick={onSpectate}>
          Watch
        </button>
      )}
    </div>
  );
}

function Results({ t, myEntrant }: { t: TournamentView; myEntrant?: Entrant }) {
  const champion = t.entrants.find((e) => e.id === t.championId);
  const standings = t.standings ?? [];

  return (
    <>
      <div className="tournament__champion">
        <span className="tournament__champion-label">Champion</span>
        <span className="tournament__champion-name">{champion?.displayName ?? '—'}</span>
      </div>

      <table className="tournament__standings">
        <thead>
          <tr>
            <th>#</th>
            <th>Entrant</th>
            <th>Pts</th>
            <th>Hits</th>
            <th>Misses</th>
            <th>Out</th>
          </tr>
        </thead>
        <tbody>
          {standings.map((s) => (
            <tr key={s.entrantId} className={s.entrantId === myEntrant?.id ? 'tournament__me' : ''}>
              <td>{s.place}</td>
              <td>{s.displayName}</td>
              <td className="tournament__points">{s.points}</td>
              <td>{s.hits}</td>
              <td>{s.misses}</td>
              <td>
                {s.eliminatedInRound === undefined ? '—' : `R${s.eliminatedInRound + 1}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="tournament__hint">
        Points carry across events — everyone scores at least one.
      </p>
    </>
  );
}
