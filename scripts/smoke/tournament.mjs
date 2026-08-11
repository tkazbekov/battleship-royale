import { io } from 'socket.io-client';

const URL = process.env.SMOKE_URL ?? 'http://localhost:3001';
const log = (...a) => console.log(...a);
const fail = (m) => { console.error('FAIL:', m); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = (s, ev, ms = 60000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`timeout: ${ev}`)), ms);
    s.once(ev, (d) => { clearTimeout(t); res(d); });
  });

const fleet = [
  { type: 'Carrier', origin: { x: 1, y: 1 }, direction: 'horizontal' },
  { type: 'Battleship', origin: { x: 1, y: 2 }, direction: 'horizontal' },
  { type: 'Destroyer', origin: { x: 1, y: 3 }, direction: 'horizontal' },
  { type: 'Submarine', origin: { x: 6, y: 3 }, direction: 'horizontal' },
  { type: 'Patrol Boat', origin: { x: 1, y: 4 }, direction: 'horizontal' },
];

log('--- one human, seven bots, group knockout ---');

const me = io(URL, { auth: { displayName: 'Human' } });
const errors = [];
me.on('error', (e) => errors.push(e));
const sess = await wait(me, 'session');

let view = null;
me.on('tournament_state', (v) => (view = v));

me.emit('create_tournament', { format: 'ffa', groupSize: 4 });
view = await wait(me, 'tournament_state');
if (view.format !== 'ffa') fail('expected an ffa tournament');
log(`✓ tournament ${view.code} created, groups of ${view.settings.groupSize}`);

for (let i = 0; i < 7; i++) me.emit('add_tournament_bot', {});
await sleep(500);
if (view.entrants.length !== 8) fail(`expected 8 entrants, got ${view.entrants.length}`);
log(`✓ 8 entrants (1 human, ${view.entrants.filter((e) => e.isBot).length} bots)`);

// A team format must be refused rather than silently treated as ffa.
{
  const other = io(URL, { auth: { displayName: 'Curious' } });
  await wait(other, 'session');
  const err = wait(other, 'error', 5000);
  other.emit('create_tournament', { format: 'teams' });
  const e = await err;
  if (e.code !== 'UNSUPPORTED_FORMAT') fail(`expected UNSUPPORTED_FORMAT, got ${e.code}`);
  log('✓ team format refused, not silently downgraded');
  other.close();
}

// The human plays its own matches promptly so the bracket runs at bot speed.
let myMatchId = null;
let rematchOffers = 0;
let spectated = false;
let cursor = 0;

me.on('combat_started', () => { cursor = 0; });
me.on('game_over', (d) => { if (d.rematchTimeout !== undefined) rematchOffers++; });

me.on('placement_started', () => {
  me.emit('place_ships', { ships: fleet });
});

function fireIfMine(activePlayerId, boardSize = 12) {
  if (activePlayerId !== sess.playerId) return;
  const c = cursor++;
  me.emit('fire_shot', { x: (c % boardSize) + 1, y: Math.floor(c / boardSize) + 1 });
}
me.on('turn_change', (d) => fireIfMine(d.activePlayerId));
me.on('combat_started', (d) => fireIfMine(d.activePlayerId));

const finished = wait(me, 'tournament_finished', 120000);
me.emit('start_tournament', {});

// Watch the bracket while it runs, and try spectating a group we're not in.
const seenRounds = new Set();
const poll = setInterval(async () => {
  if (!view?.rounds) return;
  const round = view.rounds[view.rounds.length - 1];
  if (round) seenRounds.add(round.index);

  if (!spectated && view.phase === 'running') {
    const other = round?.groups.find(
      (g) =>
        g.matchId &&
        !g.complete &&
        g.matchId !== view.myMatchId &&
        !g.entrantIds.some((id) =>
          view.entrants.find((e) => e.id === id)?.playerIds.includes(sess.playerId),
        ),
    );
    if (other) {
      spectated = true;
      me.emit('spectate_match', { matchId: other.matchId });
    }
  }
}, 200);

const result = await finished;
clearInterval(poll);

log(`✓ ran ${seenRounds.size} rounds to a champion`);

const standings = result.standings;
if (!standings) fail('no standings in tournament_finished');
if (standings.length !== 8) fail(`standings should cover all 8, got ${standings.length}`);

const places = standings.map((s) => s.place);
if (JSON.stringify(places) !== JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8])) {
  fail(`places should be 1..8, got ${places.join(',')}`);
}
if (new Set(standings.map((s) => s.entrantId)).size !== 8) fail('an entrant is listed twice');
if (standings[0].entrantId !== result.championId) fail('champion should be first');

const points = standings.map((s) => s.points);
if (points[0] !== 15) fail(`champion should score 15, got ${points[0]}`);
if (points.some((p) => p < 1)) fail('every entrant must score at least 1');
for (let i = 1; i < points.length; i++) {
  if (points[i] > points[i - 1]) fail('points must not increase down the table');
}
log(`✓ standings: ${standings.map((s) => `${s.place}.${s.displayName}(${s.points})`).join(' ')}`);

// A later exit must never rank below an earlier one.
for (let i = 1; i < standings.length; i++) {
  const prev = standings[i - 1].eliminatedInRound ?? Infinity;
  const cur = standings[i].eliminatedInRound ?? Infinity;
  if (cur > prev) fail(`${standings[i].displayName} went out later but ranks lower`);
}
log('✓ a deeper run always outranks a shallower one');

if (rematchOffers !== 0) fail(`a tournament match offered a rematch ${rematchOffers} times`);
log('✓ no tournament match opened a rematch vote');

if (!spectated) fail('never got the chance to spectate another group');
log('✓ spectated a group we were not playing in');

if (errors.length) fail(`unexpected errors: ${JSON.stringify(errors[0])}`);
me.close();

log('\nTournament: PASS');
process.exit(0);
