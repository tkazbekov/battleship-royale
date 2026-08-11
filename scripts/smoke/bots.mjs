import { io } from 'socket.io-client';

const URL = process.env.SMOKE_URL ?? 'http://localhost:3001';
const log = (...a) => console.log(...a);
const fail = (m) => { console.error('FAIL:', m); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = (s, ev, ms = 120000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`timeout: ${ev}`)), ms);
    s.once(ev, (d) => { clearTimeout(t); res(d); });
  });

function connect(name) {
  const s = io(URL, { auth: { displayName: name } });
  s.errors = [];
  s.on('error', (e) => s.errors.push(e));
  return s;
}

const fleet = [
  { type: 'Carrier', origin: { x: 1, y: 1 }, direction: 'horizontal' },
  { type: 'Battleship', origin: { x: 1, y: 2 }, direction: 'horizontal' },
  { type: 'Destroyer', origin: { x: 1, y: 3 }, direction: 'horizontal' },
  { type: 'Submarine', origin: { x: 6, y: 3 }, direction: 'horizontal' },
  { type: 'Patrol Boat', origin: { x: 1, y: 4 }, direction: 'horizontal' },
];

log('--- one human, three bots ---');

const me = connect('Human');
const sess = await wait(me, 'session');

me.emit('create_room', { maxPlayers: 4, mode: 'ffa' });
const room = await wait(me, 'room_created');

let roster = null;
me.on('roster_updated', (d) => (roster = d.players));
me.emit('add_bot', { skill: 'veteran' });
me.emit('add_bot', { skill: 'veteran' });
me.emit('add_bot', { skill: 'rookie' });
await sleep(400);

if (!roster) fail('no roster after adding bots');
const bots = roster.filter((p) => p.isBot);
if (bots.length !== 3) fail(`expected 3 bots, got ${bots.length}`);
if (roster.length !== 4) fail(`expected 4 players, got ${roster.length}`);
log(`✓ 3 bots added: ${bots.map((b) => b.displayName).join(', ')}`);

// Bots must place themselves — the human only submits their own fleet, and
// combat can't start until every player is ready.
const readyIds = new Set();
me.on('player_ready', (d) => readyIds.add(d.playerId));

const placement = wait(me, 'placement_started');
me.emit('start_game');
const p = await placement;
if (p.boardSize !== 12) fail(`4 players should be 12x12, got ${p.boardSize}`);

const combat = wait(me, 'combat_started');
me.emit('place_ships', { ships: fleet });
const started = await combat;

for (const b of bots) {
  if (!readyIds.has(b.id)) fail(`bot ${b.displayName} never reported ready`);
}
log(`✓ all 3 bots placed themselves; combat started on ${p.boardSize}x${p.boardSize}`);

// The human fires promptly so the match runs at the bots' pace. Leaving the
// human idle would make every one of their turns cost the full 15s timer and
// stretch a 4-player game past ten minutes.
let over = null;
let myShots = 0;
let cursor = 0;
const board = p.boardSize;

me.on('game_over', (d) => (over = d));
me.on('turn_change', (d) => {
  if (over || d.activePlayerId !== sess.playerId) return;
  const c = cursor++;
  myShots++;
  me.emit('fire_shot', { x: (c % board) + 1, y: Math.floor(c / board) + 1 });
});

// Kick off if it's the human's turn first.
if (started.activePlayerId === sess.playerId) {
  me.emit('fire_shot', { x: 1, y: 1 });
  cursor = 1;
  myShots = 1;
}

const t0 = Date.now();
while (!over && Date.now() - t0 < 150000) await sleep(250);
if (!over) fail('match never finished');

const elapsed = (Date.now() - t0) / 1000;
const totalShots = over.rankings.reduce((n, r) => n + r.hits + r.misses, 0);
const botShots = totalShots - myShots;

log(`✓ played out in ${elapsed.toFixed(0)}s — ${totalShots} shots, ${botShots} of them from bots`);

if (botShots < 10) fail(`bots barely fired (${botShots} shots) — are they taking their turns?`);
// A bot waiting on its 15s turn timer instead of acting would blow this out.
if (elapsed / totalShots > 3) {
  fail(`${(elapsed / totalShots).toFixed(1)}s per shot — bots are probably waiting on the turn timer`);
}

const winner = over.rankings.find((r) => r.playerId === over.winner);
log(`✓ winner: ${winner.displayName} (${winner.hits}H/${winner.misses}M)`);
if (over.rankings.length !== 4) fail('rankings should cover all four players');
if (over.rankings.filter((r) => !r.eliminated).length !== 1) {
  fail('exactly one player should survive a free-for-all');
}

// Bots must be able to win — nothing in the flow should privilege the human.
log(`✓ ${winner.playerId === sess.playerId ? 'human' : 'a bot'} took it`);

if (me.errors.length) fail(`unexpected errors: ${JSON.stringify(me.errors[0])}`);
me.close();

log('\nBots: PASS');
process.exit(0);
