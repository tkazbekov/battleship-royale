import { io } from 'socket.io-client';

const URL = process.env.SMOKE_URL ?? 'http://localhost:3001';
const log = (...a) => console.log(...a);
const fail = (m) => { console.error('FAIL:', m); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = (s, ev, ms = 10000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`timeout: ${ev}`)), ms);
    s.once(ev, (d) => { clearTimeout(t); res(d); });
  });

function connect(name, token) {
  const s = io(URL, { auth: { displayName: name, token } });
  s.displayName = name;
  s.errors = [];
  s.on('error', (e) => s.errors.push(e));
  return s;
}

const fleet = (row) => [
  { type: 'Carrier', origin: { x: 1, y: row }, direction: 'horizontal' },
  { type: 'Battleship', origin: { x: 1, y: row + 1 }, direction: 'horizontal' },
  { type: 'Destroyer', origin: { x: 6, y: row + 1 }, direction: 'horizontal' },
  { type: 'Submarine', origin: { x: 1, y: row + 2 }, direction: 'horizontal' },
  { type: 'Patrol Boat', origin: { x: 6, y: row + 2 }, direction: 'horizontal' },
];

// ---------------------------------------------------------------- quick match
log('--- quick match ---');
{
  const a = connect('Q1');
  const b = connect('Q2');
  const sa = await wait(a, 'session');
  await wait(b, 'session');

  a.emit('find_match', { maxPlayers: 2, mode: 'ffa' });
  const searching = await wait(a, 'match_search_started');
  if (searching.target !== 2) fail('bad search target');
  log(`✓ Q1 queued (${searching.waiting}/${searching.target})`);

  const foundA = wait(a, 'match_found');
  const foundB = wait(b, 'match_found');
  const placeA = wait(a, 'placement_started');
  b.emit('find_match', { maxPlayers: 2, mode: 'ffa' });

  const [ma, mb] = await Promise.all([foundA, foundB]);
  if (ma.matchId !== mb.matchId) fail('paired into different matches');
  await placeA;
  log(`✓ both paired into ${ma.matchId.slice(0, 8)} and dropped straight into placement`);

  // Cancelling removes you from the queue.
  const c = connect('Q3');
  await wait(c, 'session');
  c.emit('find_match', { maxPlayers: 4, mode: 'ffa' });
  await wait(c, 'match_search_started');
  c.emit('cancel_match_search');
  await wait(c, 'match_search_cancelled');
  log('✓ search cancelled cleanly');

  [a, b, c].forEach((s) => s.close());
  void sa;
}

// ------------------------------------------------ disconnect, spectate, rematch
log('\n--- disconnect / spectate / rematch ---');
{
  const socks = ['Ada', 'Brin', 'Cleo'].map((n) => connect(n));
  const [host, brin, cleo] = socks;
  const tokens = {};
  await Promise.all(socks.map(async (s) => {
    const sess = await wait(s, 'session');
    s.playerId = sess.playerId;
    tokens[s.displayName] = sess.token;
  }));

  host.emit('create_room', { maxPlayers: 3, mode: 'ffa' });
  const room = await wait(host, 'room_created');
  for (const s of [brin, cleo]) {
    s.emit('join_room', { inviteCode: room.inviteCode });
    await wait(s, 'match_found');
  }

  const places = socks.map((s) => wait(s, 'placement_started'));
  host.emit('start_game');
  const p = await Promise.all(places);
  if (p[0].boardSize !== 12) fail(`3 players should get 12x12, got ${p[0].boardSize}`);
  log(`✓ 3-player room on a ${p[0].boardSize}x${p[0].boardSize} board`);

  const combats = socks.map((s) => wait(s, 'combat_started'));
  socks.forEach((s, i) => s.emit('place_ships', { ships: fleet(1 + i * 3) }));
  const combat = await Promise.all(combats);

  const byId = Object.fromEntries(socks.map((s) => [s.playerId, s]));
  const nameOf = Object.fromEntries(socks.map((s) => [s.playerId, s.displayName]));
  let active = combat[0].activePlayerId;

  const nextTurn = () =>
    new Promise((res, rej) => {
      const t = setTimeout(() => { done(); rej(new Error('turn timeout')); }, 10000);
      const onTurn = (d) => { done(); res(d.activePlayerId); };
      const onOver = (d) => { done(); res({ over: d }); };
      const done = () => { clearTimeout(t); host.off('turn_change', onTurn); host.off('game_over', onOver); };
      host.once('turn_change', onTurn);
      host.once('game_over', onOver);
    });

  // Wipe out Cleo (rows 7-9) to check the spectator flip.
  const cleoCells = [];
  for (let y = 7; y <= 9; y++) for (let x = 1; x <= 10; x++) cleoCells.push({ x, y });

  let cleoSpectating = null;
  cleo.on('state_sync', (v) => { if (v.isSpectator) cleoSpectating = v; });

  const cursor = {};
  socks.forEach((s) => (cursor[s.playerId] = 0));
  let over = null;
  for (let i = 0; i < 400 && !over; i++) {
    const s = byId[active];
    let target;
    if (s !== cleo) {
      target = cleoCells[cursor[active]++] ?? { x: 12, y: 12 - (cursor[active] % 12) };
    } else {
      const c = cursor[active]++;
      target = { x: (c % 12) + 1, y: 12 - Math.floor(c / 12) };
    }
    const turn = nextTurn();
    s.emit('fire_shot', target);
    const r = await turn;
    if (typeof r === 'object') { over = r.over; break; }
    active = r;
    if (cleoSpectating && !over) break;
  }

  if (!cleoSpectating) fail('Cleo never received a spectator view after elimination');
  if (cleoSpectating.myShips.some((sh) => !sh.sunk)) fail('spectator should have no live ships');
  if (cleoSpectating.allyShips.length) fail('spectator must not receive ally ships');
  log('✓ eliminated player flipped to a spectator view with no live ship data');

  // Cleo reconnects as a spectator and gets full state back.
  cleo.close();
  await sleep(300);
  const cleo2 = connect('Cleo', tokens.Cleo);
  await wait(cleo2, 'session');
  cleo2.emit('rejoin_match', { matchId: room.matchId });
  const resync = await wait(cleo2, 'state_sync');
  if (!resync.isSpectator) fail('reconnecting eliminated player should still be a spectator');
  if (resync.shots.length === 0) fail('resync should restore shot history');
  log(`✓ eliminated player reconnected as spectator with ${resync.shots.length} shots of history`);

  // Finish the match off.
  while (!over) {
    const s = byId[active] ?? host;
    const c = cursor[active]++;
    const turn = nextTurn();
    s.emit('fire_shot', { x: (c % 12) + 1, y: Math.floor(c / 12) + 1 });
    const r = await turn;
    if (typeof r === 'object') { over = r.over; break; }
    active = r;
  }
  log(`✓ match finished, winner ${nameOf[over.winner]}`);
  if (typeof over.rematchTimeout !== 'number') fail('no rematch vote opened');

  // Rematch: the two live players accept, and the vote resolves without
  // waiting out the clock.
  const restartHost = wait(host, 'rematch_starting');
  const restartBrin = wait(brin, 'rematch_starting');
  // Register before voting: the server sends rematch_starting,
  // placement_started and state_sync back to back, and a real client has
  // these handlers bound from connect time.
  const freshView = wait(host, 'state_sync');
  const votes = [];
  host.on('rematch_vote', (v) => votes.push(v));

  host.emit('vote_rematch', { accept: true });
  await sleep(150);
  brin.emit('vote_rematch', { accept: true });
  cleo2.emit('vote_rematch', { accept: true });

  const [rs] = await Promise.all([restartHost, restartBrin]);
  if (rs.matchId !== room.matchId) fail('rematch should reuse the match id');
  log(`✓ rematch accepted by all 3, restarting ${rs.matchId.slice(0, 8)}`);

  const fresh = await freshView;
  if (fresh.phase !== 'placing') fail(`rematch should re-enter placing, got ${fresh.phase}`);
  if (fresh.shots.length !== 0) fail('rematch should clear shot history');
  if (fresh.myShips.length !== 0) fail('rematch should clear fleets');
  if (fresh.isSpectator) fail('rematch should revive eliminated players');
  log('✓ rematch state reset: placing phase, no shots, no ships, nobody eliminated');

  [host, brin, cleo2].forEach((s) => s.close());
}

// ------------------------------------------------------------ rate limiting
log('\n--- rate limiting ---');
{
  const s = connect('Flooder');
  await wait(s, 'session');

  const errors = [];
  s.on('error', (e) => errors.push(e));

  // Well past the burst allowance. time_sync rather than fire_shot: it's
  // rate-limited the same way but doesn't log a rejection per event, so the
  // test doesn't bury CI output under its own noise.
  for (let i = 0; i < 500; i++) s.emit('time_sync', { t: Date.now() });
  await sleep(600);

  const limited = errors.filter((e) => e.code === 'RATE_LIMITED');
  if (limited.length === 0) fail('flooding 500 events produced no RATE_LIMITED');
  // The notice throttle is the point: a reply per blocked event would just
  // move the flood from one direction to the other.
  if (limited.length > 5) fail(`RATE_LIMITED sent ${limited.length} times — notice throttle not holding`);
  log(`✓ 500 events answered with ${limited.length} RATE_LIMITED, not 500`);

  // A limiter that permanently wedges an honest client is worse than none.
  errors.length = 0;
  await sleep(2500);
  s.emit('create_room', { maxPlayers: 2, mode: 'ffa' });
  const room = await wait(s, 'room_created', 5000);
  if (!room.inviteCode) fail('socket did not recover after the flood stopped');
  if (errors.some((e) => e.code === 'RATE_LIMITED')) fail('still limited after refill');
  log('✓ socket recovered once the flood stopped');

  s.close();
}

log('\nFlows: PASS');
process.exit(0);
