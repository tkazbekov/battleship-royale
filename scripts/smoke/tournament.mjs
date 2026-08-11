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
/** Like wait(), but keeps listening until an event matches. */
const waitFor = (s, ev, pred, ms = 30000) =>
  new Promise((res, rej) => {
    const done = (err, d) => { clearTimeout(t); s.off(ev, on); err ? rej(err) : res(d); };
    const on = (d) => { if (pred(d)) done(null, d); };
    const t = setTimeout(() => done(new Error(`timeout: ${ev}`)), ms);
    s.on(ev, on);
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

// --- An odd field, and a player who walks out mid-round --------------------
//
// Five entrants into groups of four is the case that would strand someone in a
// group of one, and dropping out is the case that would strand everyone else
// in a round nobody can finish.

log('\n--- five entrants, one of them quits mid-round ---');

const quitter = io(URL, { auth: { displayName: 'Quitter' } });
const qsess = await wait(quitter, 'session');

let qview = null;
quitter.on('tournament_state', (v) => (qview = v));
quitter.on('placement_started', () => quitter.emit('place_ships', { ships: fleet }));

quitter.emit('create_tournament', { format: 'ffa', groupSize: 4 });
qview = await wait(quitter, 'tournament_state');
for (let i = 0; i < 4; i++) quitter.emit('add_tournament_bot', {});
await sleep(500);
if (qview.entrants.length !== 5) fail(`expected 5 entrants, got ${qview.entrants.length}`);

quitter.emit('start_tournament', {});
await wait(quitter, 'placement_started');
await sleep(300);

const firstRound = qview.rounds[0];
const sizes = firstRound.groups.map((g) => g.entrantIds.length).sort();
if (JSON.stringify(sizes) !== JSON.stringify([2, 3])) {
  fail(`five into groups of four should be 3+2, got ${sizes.join('+')}`);
}
log('✓ five entrants split 3 + 2, nobody left in a group of one');

// Walk out without leaving: the reconnect window runs out and a bot should
// take the fleet rather than the round stalling on a player who isn't there.
quitter.close();
await sleep(1500);

const back = io(URL, { auth: { token: qsess.token, displayName: 'Quitter' } });
const backErrors = [];
back.on('error', (e) => backErrors.push(e));
await wait(back, 'session');

const qfinished = await wait(back, 'tournament_finished', 60000);
log('✓ the round finished without the player who left');

if (qfinished.standings.length !== 5) {
  fail(`all five should be placed, got ${qfinished.standings.length}`);
}
const quitterStanding = qfinished.standings.find((s) => s.displayName === 'Quitter');
if (!quitterStanding) fail('the player who left should still be in the standings');
if (quitterStanding.points < 1) fail('every entrant scores at least 1');
log(
  `✓ they kept their place: ${quitterStanding.place} of 5 (${quitterStanding.points} pts, ` +
    `${quitterStanding.hits}H)`,
);

if (backErrors.length) fail(`unexpected errors after rejoining: ${JSON.stringify(backErrors[0])}`);
back.close();

// --- A bot takes the wheel, and gives it back ------------------------------
//
// The round finishing isn't proof of a takeover — eliminating the dropout
// would also let it finish. What proves it is their fleet still firing.

log('\n--- a dropout is played by a bot, then takes the fleet back ---');

const [dropper, witness] = ['Dropper', 'Witness'].map((n) =>
  io(URL, { auth: { displayName: n } }),
);
// Both listeners attached before either is awaited — a session that lands
// while we're waiting on the other socket would otherwise be missed.
const [dsess, wsess] = await Promise.all([wait(dropper, 'session'), wait(witness, 'session')]);
for (const s of [dropper, witness]) {
  s.on('placement_started', () => s.emit('place_ships', { ships: fleet }));
}

let tview = null;
dropper.on('tournament_state', (v) => (tview = v));
dropper.emit('create_tournament', { format: 'ffa', groupSize: 4 });
tview = await wait(dropper, 'tournament_state');
dropper.emit('add_tournament_bot', {});
dropper.emit('add_tournament_bot', {});
await sleep(300);
witness.emit('join_tournament', { code: tview.code });
await sleep(300);

// The witness plays deliberately slowly, so the round lasts long enough to
// drop out of and come back to.
let wcursor = 0;
const witnessFire = async (activePlayerId) => {
  if (activePlayerId !== wsess.playerId) return;
  await sleep(200);
  const c = wcursor++;
  witness.emit('fire_shot', { x: (c % 12) + 1, y: Math.floor(c / 12) + 1 });
};
witness.on('turn_change', (d) => witnessFire(d.activePlayerId));
witness.on('combat_started', (d) => witnessFire(d.activePlayerId));

dropper.emit('start_tournament', {});
await wait(dropper, 'combat_started');

// Walk out. The dropper has fired nothing, so any shot from their id after
// this is a bot playing their fleet.
const dropperMatchId = tview.myMatchId;
dropper.close();

const botShot = await waitFor(
  witness,
  'shot_result',
  (s) => s.playerId === dsess.playerId,
  30000,
);
log(`✓ a bot took the abandoned fleet and fired at ${botShot.x},${botShot.y}`);

// Come back and take it over mid-match.
const rejoined = io(URL, { auth: { token: dsess.token, displayName: 'Dropper' } });
const rejoinErrors = [];
rejoined.on('error', (e) => rejoinErrors.push(e));
await wait(rejoined, 'session');
rejoined.emit('rejoin_match', { matchId: dropperMatchId });
const resync = await wait(rejoined, 'state_sync', 10000);
if (resync.myShips.length === 0) fail('reconnecting mid-round should restore your fleet');

// Fire a cell of our own choosing and see it come back under our name — a bot
// still holding the fleet would have picked its own.
let mine = null;
for (let attempt = 0; attempt < 12 && !mine; attempt++) {
  await waitFor(rejoined, 'turn_change', (d) => d.activePlayerId === dsess.playerId, 40000);
  const target = { x: 12 - (attempt % 12), y: 12 - Math.floor(attempt / 12) };
  const answer = waitFor(
    rejoined,
    'shot_result',
    (s) => s.playerId === dsess.playerId,
    20000,
  );
  rejoined.emit('fire_shot', target);
  const shot = await answer;
  if (shot.x === target.x && shot.y === target.y) mine = shot;
}
if (!mine) fail('never got a shot of our own through after reconnecting');
log(`✓ handed back: our own shot at ${mine.x},${mine.y} went through`);

if (rejoinErrors.some((e) => e.code !== 'ALREADY_FIRED')) {
  fail(`unexpected errors after taking the fleet back: ${JSON.stringify(rejoinErrors[0])}`);
}
rejoined.close();
witness.close();

log('\nTournament: PASS');
process.exit(0);
