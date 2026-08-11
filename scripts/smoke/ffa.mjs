import { io } from 'socket.io-client';

const URL = process.env.SMOKE_URL ?? 'http://localhost:3001';
const log = (...a) => console.log(...a);
const fail = (msg) => { console.error('FAIL:', msg); process.exit(1); };
const wait = (sock, ev, ms = 8000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`timeout waiting for ${ev}`)), ms);
    sock.once(ev, (d) => { clearTimeout(t); res(d); });
  });

function connect(name) {
  const s = io(URL, { auth: { displayName: name } });
  s.displayName = name;
  s.on('error', (e) => log(`  [${name}] error: ${e.code} ${e.message}`));
  return s;
}

// A compact fleet shifted right by `off`. Fleets deliberately overlap between
// players — legal in a shared ocean, and it guarantees multi-hit shots.
function fleetAt(off) {
  return [
    { type: 'Carrier', origin: { x: 1 + off, y: 1 }, direction: 'horizontal' },
    { type: 'Battleship', origin: { x: 1 + off, y: 2 }, direction: 'horizontal' },
    { type: 'Destroyer', origin: { x: 1 + off, y: 3 }, direction: 'horizontal' },
    { type: 'Submarine', origin: { x: 5 + off, y: 3 }, direction: 'horizontal' },
    { type: 'Patrol Boat', origin: { x: 1 + off, y: 4 }, direction: 'horizontal' },
  ];
}

const socks = ['Ada', 'Brin', 'Cleo', 'Dax'].map(connect);
const [host, ...rest] = socks;

const ids = {};
await Promise.all(socks.map(async (s) => {
  const sess = await wait(s, 'session');
  ids[sess.playerId] = s.displayName;
  s.playerId = sess.playerId;
}));
log('✓ 4 sessions issued');

host.emit('create_room', { maxPlayers: 4, mode: 'ffa' });
const room = await wait(host, 'room_created');
log(`✓ room ${room.inviteCode} created, maxPlayers=${room.maxPlayers}, mode=${room.mode}`);

for (const s of rest) {
  s.emit('join_room', { inviteCode: room.inviteCode });
  const mf = await wait(s, 'match_found');
  if (mf.hostId !== host.playerId) fail('hostId wrong on match_found');
}
log('✓ 3 players joined, host identified correctly');

const placementPromises = socks.map((s) => wait(s, 'placement_started'));
host.emit('start_game');
const placements = await Promise.all(placementPromises);

if (placements[0].boardSize !== 12) fail(`expected 12x12 for 4 players, got ${placements[0].boardSize}`);
log(`✓ combat board sized ${placements[0].boardSize}x${placements[0].boardSize} for 4 players`);

// Every player places a fleet in their own band, all overlapping nobody.
const combatPromises = socks.map((s) => wait(s, 'combat_started'));
socks.forEach((s, i) => s.emit('place_ships', { ships: fleetAt(i) }));
const combat = await Promise.all(combatPromises);

if (new Set(combat[0].turnOrder).size !== 4) fail('turn order does not contain 4 distinct players');
log(`✓ combat started, turn order: ${combat[0].turnOrder.map((i) => ids[i]).join(' → ')}`);

// Verify state_sync privacy: nobody sees anyone else's ships.
const views = {};
await Promise.all(socks.map(async (s) => {
  s.emit('rejoin_match', { matchId: room.matchId });
  views[s.displayName] = await wait(s, 'state_sync');
}));
for (const [name, v] of Object.entries(views)) {
  if (v.myShips.length !== 5) fail(`${name} should see 5 own ships, saw ${v.myShips.length}`);
  if (v.allyShips.length !== 0) fail(`${name} should have no allies in ffa, saw ${v.allyShips.length}`);
  if (v.isSpectator) fail(`${name} should not be a spectator yet`);
  if (v.mode !== 'ffa') fail('mode should be ffa');
}
log('✓ each player sees only their own 5 ships; no ally leakage in ffa');

// Play it out: the active player fires at every cell of the board in order.
const byId = Object.fromEntries(socks.map((s) => [s.playerId, s]));
const board = placements[0].boardSize;
let gameOver = null;
socks.forEach((s) => s.once('game_over', (d) => { gameOver = gameOver ?? d; }));

let active = combat[0].activePlayerId;
const cursor = {};
socks.forEach((s) => (cursor[s.playerId] = 0));
const eliminated = [];
socks.forEach((s) =>
  s.on('player_eliminated', (d) => {
    if (s === host && !eliminated.includes(d.playerId)) eliminated.push(d.playerId);
  }),
);

let multiHitSeen = 0;
host.on('shot_result', (d) => {
  if (d.results.filter((r) => r.hit).length > 1) multiHitSeen++;
  if (typeof d.turnNumber !== 'number' || typeof d.timestamp !== 'number') {
    fail('shot_result missing turnNumber/timestamp');
  }
});

// Listen on a single socket. Every player receives the same turn_change, and
// waiting on all four means a straggling duplicate of the previous event
// resolves the next wait with a stale value.
const nextTurn = () =>
  new Promise((res, rej) => {
    const timer = setTimeout(() => { cleanup(); rej(new Error('turn timeout')); }, 8000);
    const onTurn = (d) => { cleanup(); res(d.activePlayerId); };
    const onOver = () => { cleanup(); res(null); };
    const cleanup = () => {
      clearTimeout(timer);
      host.off('turn_change', onTurn);
      host.off('game_over', onOver);
    };
    host.once('turn_change', onTurn);
    host.once('game_over', onOver);
  });

for (let i = 0; i < 900 && !gameOver; i++) {
  const s = byId[active];
  const c = cursor[active]++;
  const x = (c % board) + 1;
  const y = Math.floor(c / board) + 1;
  if (y > board) fail('ran out of board before the game ended');
  const turn = nextTurn();
  s.emit('fire_shot', { x, y });
  const next = await turn;
  if (next === null) break;
  active = next;
}

if (!gameOver) fail('game never ended');
log(`✓ game over after ${eliminated.length} eliminations; winner: ${ids[gameOver.winner]}`);
if (gameOver.winners.length !== 1) fail('ffa should have exactly one winner');
if (gameOver.rankings.length !== 4) fail('rankings should list all 4 players');
if (gameOver.rankings[0].playerId !== gameOver.winner) fail('winner should rank first');
if (gameOver.rankings.slice(1).some((r) => !r.eliminated)) fail('all non-winners should be eliminated');
log(`✓ rankings: ${gameOver.rankings.map((r) => `${r.displayName}(${r.hits}H/${r.misses}M)`).join(', ')}`);
log(`✓ multi-hit shots observed: ${multiHitSeen}`);
if (typeof gameOver.rematchTimeout !== 'number') fail('game_over should open a rematch vote');
log(`✓ rematch vote opened (${gameOver.rematchTimeout}s)`);

socks.forEach((s) => s.close());
log('\nFFA 4-player: PASS');
process.exit(0);
