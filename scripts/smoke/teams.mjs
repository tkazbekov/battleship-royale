import { io } from 'socket.io-client';

const URL = process.env.SMOKE_URL ?? 'http://localhost:3001';
const log = (...a) => console.log(...a);
const fail = (msg) => { console.error('FAIL:', msg); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = (sock, ev, ms = 8000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`timeout waiting for ${ev}`)), ms);
    sock.once(ev, (d) => { clearTimeout(t); res(d); });
  });

function connect(name) {
  const s = io(URL, { auth: { displayName: name } });
  s.displayName = name;
  s.errors = [];
  s.on('error', (e) => s.errors.push(e));
  return s;
}

// Each player's fleet sits in its own 3-row band so ownership of a hit cell
// is unambiguous.
function fleetAt(row) {
  return [
    { type: 'Carrier', origin: { x: 1, y: row }, direction: 'horizontal' },
    { type: 'Battleship', origin: { x: 1, y: row + 1 }, direction: 'horizontal' },
    { type: 'Destroyer', origin: { x: 6, y: row + 1 }, direction: 'horizontal' },
    { type: 'Submarine', origin: { x: 1, y: row + 2 }, direction: 'horizontal' },
    { type: 'Patrol Boat', origin: { x: 5, y: row + 2 }, direction: 'horizontal' },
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

host.emit('create_room', { maxPlayers: 4, mode: 'teams' });
const room = await wait(host, 'room_created');
if (room.mode !== 'teams') fail('room should be in teams mode');
log(`✓ teams room ${room.inviteCode} created`);

for (const s of rest) {
  s.emit('join_room', { inviteCode: room.inviteCode });
  await wait(s, 'match_found');
}

// Joining should have filled the sides evenly on its own.
host.emit('auto_balance_teams');
const roster = await wait(host, 'roster_updated');
const teamOf = Object.fromEntries(roster.players.map((p) => [p.id, p.teamId]));
const sizeA = roster.players.filter((p) => p.teamId === 'A').length;
const sizeB = roster.players.filter((p) => p.teamId === 'B').length;
if (sizeA !== 2 || sizeB !== 2) fail(`expected 2v2, got ${sizeA}v${sizeB}`);
log(`✓ 2v2: A = ${roster.players.filter(p => p.teamId === 'A').map(p => p.displayName).join(', ')} | B = ${roster.players.filter(p => p.teamId === 'B').map(p => p.displayName).join(', ')}`);

const placementPromises = socks.map((s) => wait(s, 'placement_started'));
host.emit('start_game');
await Promise.all(placementPromises);

// --- live placement preview -------------------------------------------------
// Record every ally_placement each socket receives, so we can assert on who
// did *not* get one as firmly as on who did.
const seen = new Map(socks.map((s) => [s.displayName, []]));
for (const s of socks) s.on('ally_placement', (d) => seen.get(s.displayName).push(d));

const sender = socks[0];
const senderAlly = socks.find(
  (s) => s !== sender && teamOf[s.playerId] === teamOf[sender.playerId],
);
const opponents = socks.filter((s) => teamOf[s.playerId] !== teamOf[sender.playerId]);

const preview = [{ type: 'Carrier', origin: { x: 1, y: 1 }, direction: 'horizontal' }];
sender.emit('placement_preview', { ships: preview });
await sleep(400);

const gotPreview = seen.get(senderAlly.displayName).filter((d) => !d.confirmed);
if (gotPreview.length !== 1) fail(`ally should have received 1 preview, got ${gotPreview.length}`);
if (gotPreview[0].playerId !== sender.playerId) fail('preview attributed to the wrong player');
if (gotPreview[0].ships[0].cells.length !== 5) fail('preview Carrier should span 5 cells');
log(`✓ ${sender.displayName}'s in-progress Carrier reached ally ${senderAlly.displayName}`);

for (const opp of opponents) {
  if (seen.get(opp.displayName).some((d) => d.playerId === sender.playerId)) {
    fail(`opponent ${opp.displayName} received ${sender.displayName}'s preview — positions leaked`);
  }
}
log('✓ neither opponent received it');

const combatPromises = socks.map((s) => wait(s, 'combat_started'));
socks.forEach((s, i) => s.emit('place_ships', { ships: fleetAt(1 + i * 3) }));
const combat = await Promise.all(combatPromises);

const confirmed = seen.get(senderAlly.displayName).filter((d) => d.confirmed);
if (confirmed.length === 0) fail('ally never received a confirmed fleet on submit');
if (confirmed.at(-1).ships.length !== 5) fail('confirmed fleet should hold all 5 ships');
log('✓ submitting promoted the ally copy to confirmed');

// Every player may receive their own teammate's fleet, and must never receive
// anyone else's. Checked across all four, not just the two opponents.
for (const s of socks) {
  for (const d of seen.get(s.displayName)) {
    if (d.playerId === s.playerId) fail(`${s.displayName} received their own placement back`);
    if (teamOf[d.playerId] !== teamOf[s.playerId]) {
      fail(`${s.displayName} received a fleet from team ${teamOf[d.playerId]} — positions leaked`);
    }
  }
}
log('✓ no ally_placement ever crossed teams');

// Turn order must alternate sides.
const orderTeams = combat[0].turnOrder.map((id) => teamOf[id]).join('');
if (orderTeams !== 'ABAB' && orderTeams !== 'BABA') fail(`turn order should alternate sides, got ${orderTeams}`);
log(`✓ turn order alternates sides: ${combat[0].turnOrder.map((i) => `${ids[i]}(${teamOf[i]})`).join(' → ')}`);

// Ally intel.
const views = {};
await Promise.all(socks.map(async (s) => {
  s.emit('rejoin_match', { matchId: room.matchId });
  views[s.displayName] = await wait(s, 'state_sync');
}));
for (const s of socks) {
  const v = views[s.displayName];
  if (v.myShips.length !== 5) fail(`${s.displayName} should see 5 own ships`);
  if (v.allyIds.length !== 1) fail(`${s.displayName} should have exactly 1 ally, got ${v.allyIds.length}`);
  if (v.allyShips.length !== 5) fail(`${s.displayName} should see 5 ally ships, got ${v.allyShips.length}`);
  if (teamOf[v.allyIds[0]] !== teamOf[s.playerId]) fail('ally is on the wrong side');
  // Critically: no enemy ships anywhere in the view.
  const visible = new Set([...v.allyShips.map((r) => r.ownerId), s.playerId]);
  for (const other of socks) {
    if (teamOf[other.playerId] !== teamOf[s.playerId] && visible.has(other.playerId)) {
      fail(`${s.displayName} can see enemy ${other.displayName}'s ships`);
    }
  }
}
log('✓ each captain sees their ally\'s 5 ships and no enemy ships');

const byId = Object.fromEntries(socks.map((s) => [s.playerId, s]));
const nextTurn = () =>
  new Promise((res, rej) => {
    const timer = setTimeout(() => { cleanup(); rej(new Error('turn timeout')); }, 8000);
    const onTurn = (d) => { cleanup(); res(d.activePlayerId); };
    const onOver = (d) => { cleanup(); res({ over: d }); };
    const cleanup = () => { clearTimeout(timer); host.off('turn_change', onTurn); host.off('game_over', onOver); };
    host.once('turn_change', onTurn);
    host.once('game_over', onOver);
  });

// 1. Firing at an ally's ship must be a miss.
let active = combat[0].activePlayerId;
const shooter = byId[active];
const allyId = views[shooter.displayName].allyIds[0];
const allyCell = views[shooter.displayName].allyShips[0].ship.cells[0];

let shotSeen = null;
host.once('shot_result', (d) => (shotSeen = d));
let turn = nextTurn();
shooter.emit('fire_shot', { x: allyCell.x, y: allyCell.y });
active = await turn;

if (!shotSeen) fail('no shot_result for the friendly-fire shot');
if (shotSeen.results.length !== 0) fail('firing at an ally should hit nothing');
log(`✓ ${shooter.displayName} fired on ally ${ids[allyId]}'s cell (${allyCell.x},${allyCell.y}) — no damage`);

// 2. The ally cannot re-fire the cell their teammate just took.
const allySock = byId[allyId];
allySock.errors.length = 0;
// Walk the rotation until it is the ally's turn.
let guard = 0;
while (active !== allyId && guard++ < 10) {
  const s = byId[active];
  turn = nextTurn();
  s.emit('fire_shot', { x: 12, y: 12 - guard });
  const r = await turn;
  if (typeof r === 'object') fail('match ended early');
  active = r;
}
if (active !== allyId) fail('never reached the ally turn');

allySock.emit('fire_shot', { x: allyCell.x, y: allyCell.y });
await new Promise((r) => setTimeout(r, 250));
const dup = allySock.errors.find((e) => e.code === 'ALREADY_FIRED');
if (!dup) fail('ally should be blocked from re-firing a cell the team already took');
if (!dup.message.toLowerCase().includes('team')) fail(`expected a team-scoped message, got "${dup.message}"`);
log(`✓ ally blocked from re-firing the team's cell: "${dup.message}"`);

// 3. Play it out and confirm both survivors on the last side standing win.
// The shot map is per team, not per player, so the cursor has to be too —
// otherwise a captain walks onto a cell their ally already took.
const cursor = { A: 0, B: 0 };
const taken = { A: new Set(), B: new Set() };
taken[teamOf[shooter.playerId]].add(`${allyCell.x},${allyCell.y}`);
socks.forEach((s) =>
  s === host &&
  s.on('shot_result', (d) => taken[teamOf[d.playerId]].add(`${d.x},${d.y}`)),
);

let over = null;
for (let i = 0; i < 900 && !over; i++) {
  const s = byId[active];
  const side = teamOf[active];
  let x, y;
  do {
    const c = cursor[side]++;
    x = (c % 12) + 1;
    y = Math.floor(c / 12) + 1;
    if (y > 12) fail('ran out of board');
  } while (taken[side].has(`${x},${y}`));

  turn = nextTurn();
  s.emit('fire_shot', { x, y });
  const r = await turn;
  if (typeof r === 'object') { over = r.over; break; }
  active = r;
}

if (!over) fail('teams match never ended');
const winTeam = over.winnerTeamId;
if (!winTeam) fail('game_over should name a winning team');
if (over.winners.length !== 2) fail(`both captains on the winning side should win, got ${over.winners.length}`);
if (over.winners.some((id) => teamOf[id] !== winTeam)) fail('a winner is on the wrong side');
log(`✓ Fleet ${winTeam} wins: ${over.winners.map((i) => ids[i]).join(' & ')}`);
log(`✓ rankings: ${over.rankings.map((r) => `${r.displayName}[${r.teamId}](${r.hits}H)`).join(', ')}`);
if (over.rankings.slice(0, 2).some((r) => r.teamId !== winTeam)) fail('winning side should rank first');

socks.forEach((s) => s.close());
log('\nTeams 2v2: PASS');
process.exit(0);
