'use strict';
/*
 * OCHE server.
 *  - Serves the TV page (/tv), phone controller (/phone) and /assets.
 *  - Runs rooms over WebSockets. The server is the referee: phones send throw
 *    measurements, the server works out where the dart landed and scores it.
 *
 * Run locally:  npm install  then  npm start  then open http://localhost:3000
 * Render:       build "npm install", start "node server.js"
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { scoreAt, MISS } = require('./lib/board');
const { resolveThrow, DIFFICULTY } = require('./lib/physics');
const { MODES, GENERIC, catalog, normaliseConfig, titleFor } = require('./lib/modes');
const { AVATARS, BY_ID, freeAvatars } = require('./lib/avatars');
const { clientIp, isLocalAddress, makeBudget, safeSend } = require('./lib/abuse');

// Abuse limits. Home-network and loopback addresses are exempt from the per-address ones.
const LIMITS = {
  MAX_ROOMS: 500, MAX_ROOMS_PER_IP: 3, MAX_CONN_PER_IP: 20, BAD_LOOKUPS_PER_MIN: 30,
  MSG_PER_SEC: 60, MSG_BURST: 120, OVERFLOWS_BEFORE_KICK: 300, MAX_BUFFERED_BYTES: 1024 * 1024
};
const FLIGHTS = require('./public/assets/js/flights.js');
const validFlight = f => FLIGHTS.valid(f);
const validDifficulty = d => typeof d === 'string' && Object.hasOwn(DIFFICULTY, d);

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');

// Timings (ms). The TV animation is built around these.
const T = {
  COLLECT: 1500,    // darts stay in the board long enough to admire, then come out slowly
  LEG_BREAK: 5000,  // between legs
  BULL_NEXT: 1800,
  BULL_RESULT: 3000,
  LOBBY_DROP: 45000,
  ROOM_IDLE: 15 * 60 * 1000,
  WALKON_INTRO: 1900, // theatrical opener, before players arrive
  WALKON_CARD: 4000  // about four seconds per character, Bible section 3b
};
// Test hook: OCHE_SPEED=20 runs every timer 20x faster.
const SPEED = Math.max(1, Number(process.env.OCHE_SPEED) || 1);
for (const k of ['COLLECT', 'LEG_BREAK', 'BULL_NEXT', 'BULL_RESULT', 'WALKON_INTRO', 'WALKON_CARD']) T[k] = Math.round(T[k] / SPEED);

const MAX_PLAYERS = 8;
const COLOURS = ['#E8443A', '#2F9BFF', '#F5C518', '#3CCB7F', '#B266FF', '#FF8A3D', '#2DD4CF', '#FF5FA2'];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const CATALOG = catalog();
const GENERIC_OPTIONS = GENERIC.map(o => ({ key: o.key, label: o.label, choices: o.choices, default: o.default }));

/* ------------------------------------------------------------ static files */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain'
};
const ROUTES = { '/': 'index.html', '/tv': 'tv.html', '/phone': 'phone.html' };
let shuttingDown = false;

const server = http.createServer((req, res) => {
  try { serveHttp(req, res); } catch {
    if (!res.headersSent) { res.writeHead(400); res.end(); } else res.destroy();
  }
});
function serveHttp(req, res) {
  if (shuttingDown) { res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '2' }); return res.end('Server restarting'); }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname); }
  catch { res.writeHead(400); return res.end(); }
  if (pathname.includes('\0')) { res.writeHead(400); return res.end(); }
  if (pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (pathname === '/catalog.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(CATALOG)); }
  const rel = ROUTES[pathname] || pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

/* ----------------------------------------------------------------- helpers */
const rooms = new Map();

function newCode() {
  for (let tries = 0; tries < 50; tries++) {
    const c = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
    if (!rooms.has(c)) return c;
  }
  return null;
}
function send(ws, msg) { if (ws && ws.readyState === 1) safeSend(ws, JSON.stringify(msg), LIMITS.MAX_BUFFERED_BYTES); }
function broadcast(room, msg) {
  const text = JSON.stringify(msg);   // encode once, not once per screen
  for (const ws of [room.tv, ...room.players.map(p => p.ws)]) if (ws && ws.readyState === 1) safeSend(ws, text, LIMITS.MAX_BUFFERED_BYTES);
}
function playerById(room, id) { return room.players.find(p => p.id === id); }
function autoAvatar(room, requested) {
  const pool = freeAvatars(room.players);
  if (!pool.length) return null;
  const chosen = pool.find(a => a.id === requested);
  return (chosen || pool[crypto.randomInt(pool.length)]).id;
}
// Invisible format characters (right-to-left overrides, zero-width spaces and so on) are removed,
// except a zero-width joiner inside an emoji sequence.
const HIDDEN = /[\p{Cf}\p{Co}\p{Cn}]/gu;
function stripHidden(s) {
  return s.replace(HIDDEN, (ch, i, all) => ch === '\u200d' && /\p{Extended_Pictographic}\uFE0F?$/u.test(all.slice(Math.max(0, i - 3), i)) && /^\p{Extended_Pictographic}/u.test(all.slice(i + 1, i + 3)) ? ch : '');
}
function cleanName(s, fallback) {
  const n = stripHidden(String(s || '').slice(0, 64)).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 14);
  return n || fallback;
}
function later(room, ms, fn) {
  const id = setTimeout(() => { room.timers.delete(id); if (rooms.has(room.code)) fn(); }, ms);
  room.timers.add(id);
}
function clearTimers(room) { for (const id of room.timers) clearTimeout(id); room.timers.clear(); }
function returnRoomToLobby(room) {
  // A return is authoritative: cancel queued dart flights, walk-ons and
  // delayed round transitions before publishing the lobby to all clients.
  clearTimers(room);
  room.game = null;
  room.phase = 'lobby';
  room.players = room.players.filter(p => p.online);
  refreshCaptain(room);
  touch(room);
  pushState(room);
}
function touch(room) { room.lastActive = Date.now(); }

function createRoom() {
  if (rooms.size >= LIMITS.MAX_ROOMS) return null;
  const code = newCode();
  if (!code) return null;
  const room = {
    code,
    hostKey: crypto.randomBytes(12).toString('hex'),
    tv: null,
    players: [],
    captainId: null,
    phase: 'lobby',
    config: normaliseConfig({}),
    game: null,
    timers: new Set(),
    visitSequence: 0,
    lastActive: Date.now()
  };
  rooms.set(room.code, room);
  return room;
}

function refreshCaptain(room) {
  const cap = playerById(room, room.captainId);
  if (cap && cap.online) return;
  const next = room.players.find(p => p.online) || room.players[0];
  room.captainId = next ? next.id : null;
}

/* ------------------------------------------------------------ public state */
function activeCount(room) {
  const g = room.game, mode = MODES[room.config.mode];
  if (!g || !g.modeState || !mode.isOut) return g ? g.order.length : 0;
  return g.order.filter((_, i) => !mode.isOut(g.modeState, i)).length;
}

function ctxFor(room, extra) {
  const g = room.game;
  return Object.assign({
    round: g.round,
    n: g.order.length,
    names: g.order.map(id => (playerById(room, id) || {}).name || '?'),
    dartsLeft: 3 - g.darts.length,
    lastInRound: g.turnsThisRound + 1 >= activeCount(room)
  }, extra || {});
}

function publicState(room) {
  const st = {
    t: 'state',
    code: room.code,
    phase: room.phase,
    captainId: room.captainId,
    players: room.players.map(p => ({ id: p.id, name: p.name, colour: p.colour, flight: p.flight, avatarId: p.avatarId, online: p.online, difficulty: p.difficulty, control: p.control })),
    avatars: AVATARS,
    config: room.config,
    title: titleFor(room.config)
  };
  const g = room.game;
  if (g) {
    const mode = MODES[room.config.mode];
    const ctx = g.modeState ? ctxFor(room) : null;
    let currentId = null;
    if (room.phase === 'bulloff') currentId = g.bull.seat < g.order.length ? g.order[g.bull.seat] : null;
    else if (room.phase === 'playing') currentId = g.order[g.cur];
    let hint = '';
    if (room.phase === 'bulloff') hint = 'Bull-off: closest to the bullseye throws first';
    else if (room.phase === 'playing' && g.modeState) hint = mode.hint(g.modeState, g.cur, ctx);
    st.game = {
      order: g.order,
      cur: g.cur,
      currentId,
      nextId: room.phase === 'playing' ? g.order[nextSeat(room)] :
        room.phase === 'bulloff' ? (g.order[g.bull.seat + 1] ?? null) : null,
      round: g.round,
      leg: g.leg,
      legsToWin: g.legsToWin,
      legsWon: g.legsWon,
      turnPhase: g.turnPhase,
      walkonIndex: g.walkonIndex ?? -1,
      darts: g.darts,
      hint,
      view: g.modeState ? mode.view(g.modeState, ctx) : null,
      stats: g.stats,
      winnerId: g.winnerId,
      legWinnerId: g.legWinnerId,
      draw: g.draw,
      endText: g.endText,
      finish: g.finish,
      canUndo: room.phase === 'playing' && g.turnPhase === 'aim' && g.undo.length > 0,
      bull: room.phase === 'bulloff' ? { seat: g.bull.seat, dist: g.bull.dist } : null
    };
  }
  return st;
}

function pushState(room) { room.lastPush = Date.now(); broadcast(room, publicState(room)); }
// Lobby tweaks (name, avatar, settings) send the room state at most 10 times a second,
// so one phone cannot flood every screen in the room.
function pushLobbyState(room) {
  if (room.pushTimer) return;
  const wait = (room.lastPush || 0) + 100 - Date.now();
  if (wait <= 0) return pushState(room);
  room.pushTimer = setTimeout(() => { room.pushTimer = null; if (rooms.has(room.code)) pushState(room); }, wait);
}

/* ------------------------------------------------------------------ engine */
function newStats(ids) {
  return Object.fromEntries(ids.map(id => [id, { darts: 0, visits: 0, points: 0, best: 0, tons: 0, s180: 0, bulls: 0, doubles: 0 }]));
}

function startGame(room, quick = false) {
  clearTimers(room);
  const order = room.players.map(p => p.id);
  room.game = {
    order, cur: 0, startSeat: 0, round: 1, turnsThisRound: 0,
    darts: [], turnPhase: 'aim', visitRecorded: false,
    legsToWin: room.config.legs, leg: 1,
    legsWon: Object.fromEntries(order.map(id => [id, 0])),
    modeState: null, undo: [], stats: newStats(order),
    winnerId: null, legWinnerId: null, draw: false, endText: '',
    bull: null, walkonIndex: -1
  };
  // Walk-ons are presentation only; they must finish before an official throw.
  if (!quick && room.config.walkons !== false) {
    room.phase = 'walkon';
    room.game.turnPhase = 'walkon';
    pushState(room);
    broadcast(room, { t: 'walkonIntro' });
    later(room, T.WALKON_INTRO, () => nextWalkon(room, 0));
  } else startMatch(room, quick && room.config.walkons !== false);
}

function nextWalkon(room, index) {
  if (room.phase !== 'walkon' || !room.game) return;
  if (index >= room.game.order.length) return startMatch(room);
  room.game.walkonIndex = index;
  pushState(room);
  broadcast(room, { t: 'walkon', id: room.game.order[index], index, total: room.game.order.length, duration: T.WALKON_CARD });
  later(room, T.WALKON_CARD, () => nextWalkon(room, index + 1));
}

function startMatch(room, quickIntro = false) {
  if (!room.game) return;
  room.game.walkonIndex = -1;
  // The introduction is over. Re-arm the first official throw, including bull-offs.
  room.game.turnPhase = 'aim';
  broadcast(room, { t: 'gameStart', quickIntro, title: titleFor(room.config) });
  const order = room.game.order;
  if (room.config.bullOff && order.length > 1) {
    room.phase = 'bulloff';
    room.game.bull = { seat: 0, dist: Object.create(null) };
    pushState(room);
    broadcast(room, { t: 'turn', id: order[0], bulloff: true });
  } else {
    startLeg(room);
  }
}

function startLeg(room) {
  const g = room.game, mode = MODES[room.config.mode];
  g.darts = [];
  g.modeState = mode.create(g.order.length, room.config.options, {});
  g.round = 1;
  g.finish = null;
  for (const stat of Object.values(g.stats)) stat.legClockTargets = 0;
  g.turnsThisRound = 0;
  g.cur = g.startSeat;
  g.undo = [];
  g.legWinnerId = null;
  room.phase = 'playing';
  beginTurn(room);
}

function beginTurn(room) {
  const g = room.game, mode = MODES[room.config.mode];
  g.darts = [];
  g.turnPhase = 'aim';
  g.visitRecorded = false;
  if (mode.turnStart) mode.turnStart(g.modeState, g.cur, ctxFor(room));
  pushState(room);
  const turnMsg = { t: 'turn', id: g.order[g.cur] };
  if (room.config.mode === 'x01') {
    const left = g.modeState.scores[g.cur];
    if (left <= 170 && g.modeState.opened[g.cur]) turnMsg.require = left;
  }
  broadcast(room, turnMsg);
}

function snapshot(g) {
  return JSON.stringify({ modeState: g.modeState, cur: g.cur, round: g.round, turnsThisRound: g.turnsThisRound, darts: g.darts, stats: g.stats });
}

function physicsFor(player, data) {
  const phys = resolveThrow({ aim: data.aim, power: data.power, stability: data.stability, lateral: data.lateral }, player.difficulty);
  const hit = (!phys.reached || phys.bounceOut) ? { ...MISS } : scoreAt(phys.landing.x, phys.landing.y);
  const dart = {
    label: hit.label, score: hit.score, number: hit.number, multiplier: hit.multiplier,
    x: phys.landing.x, y: phys.landing.y, reached: phys.reached, bounceOut: phys.bounceOut
  };
  const physOut = { aim: phys.aim, landing: phys.landing, flight: phys.flight, feedback: phys.feedback, power: phys.power, reached: phys.reached, bounceOut: phys.bounceOut, input: data.input === 'swipe' ? 'swipe' : 'motion' };
  return { phys: physOut, hit, dart };
}

function handleThrow(room, player, data) {
  const g = room.game;
  if (!g) return;
  if (room.phase === 'bulloff') return bullThrow(room, player, data);
  if (room.phase !== 'playing' || g.turnPhase !== 'aim' || g.order[g.cur] !== player.id) return;
  const mode = MODES[room.config.mode];

  g.undo.push(snapshot(g));
  if (g.undo.length > 30) g.undo.shift();

  const { phys, hit, dart } = physicsFor(player, data);
  const res = mode.throw(g.modeState, g.cur, hit, ctxFor(room, { dartIndex: g.darts.length })) || {};
  dart.bust = !!res.bust;
  g.darts.push(dart);

  const st = g.stats[player.id];
  st.darts++;
  if (hit.number === 25) st.bulls++;
  if (hit.multiplier === 2) st.doubles++;

  g.turnPhase = 'flight';
  touch(room);
  broadcast(room, { t: 'dart', id: player.id, index: g.darts.length - 1, dart, hit, phys, text: res.text || hit.label, bust: !!res.bust, event: res.event || (hit.label === 'BULL' ? 'bull' : null) });
  pushState(room);

  const reaction = res.winner !== undefined || hit.label === 'BULL' ? 480 : 120;
  later(room, Math.round((phys.flight.duration + reaction) / SPEED), () => {
    if (res.winner !== undefined) return endLeg(room, res.winner, res.text);
    if (res.turnOver || g.darts.length >= 3) return collect(room, !!res.bust);
    g.turnPhase = 'aim';
    pushState(room);
  });
}

function recordVisit(room, bust) {
  const g = room.game;
  if (g.visitRecorded) return 0;
  g.visitRecorded = true;
  const id = g.order[g.cur];
  const st = g.stats[id];
  // Announce and record points the rules actually credit, not merely the
  // numbers physically hit (e.g. darts before double-in, or Shanghai misses).
  let total = bust ? 0 : g.darts.reduce((a, d) => a + d.score, 0);
  if (!bust && room.config.mode === 'x01') total = g.modeState.turnScored;
  if (!bust && room.config.mode === 'shanghai') {
    total = g.darts.filter(d => d.number === g.round).reduce((a, d) => a + d.score, 0);
  }
  st.visits++;
  st.points += total;
  st.best = Math.max(st.best, total);
  if (total >= 100) st.tons++;
  if (total === 180) st.s180++;
  if (room.config.mode === 'clock') {
    const targets = g.modeState.hits[g.cur];
    st.clockHits = (st.clockHits || 0) + targets - (st.legClockTargets || 0);
    st.legClockTargets = targets;
  }
  return total;
}

function collect(room, bust) {
  const g = room.game, mode = MODES[room.config.mode];
  const total = recordVisit(room, bust);
  g.turnPhase = 'collect';
  broadcast(room, { t: 'visit', visitId: ++room.visitSequence, id: g.order[g.cur], total, bust, call: !!mode.callsVisit });
  pushState(room);
  later(room, T.COLLECT + (total === 180 ? Math.round(550 / SPEED) : 0), () => endTurn(room));
}

function endTurn(room) {
  const g = room.game, mode = MODES[room.config.mode];
  const r = mode.turnEnd ? mode.turnEnd(g.modeState, g.cur, ctxFor(room)) : null;
  if (r && r.winner !== undefined) return endLeg(room, r.winner, r.text);
  advanceSeat(room);
  beginTurn(room);
}

function nextSeat(room) {
  const g = room.game, mode = MODES[room.config.mode];
  const n = g.order.length;
  let next = g.cur;
  for (let i = 0; i < n; i++) {
    next = (next + 1) % n;
    if (!(mode.isOut && mode.isOut(g.modeState, next))) break;
  }
  return next;
}

function advanceSeat(room) {
  const g = room.game;
  g.turnsThisRound++;
  if (g.turnsThisRound >= activeCount(room)) { g.round++; g.turnsThisRound = 0; }
  g.cur = nextSeat(room);
}

function endLeg(room, seat, text) {
  const g = room.game;
  if (seat === g.cur && g.darts.length) {
    const mode = room.config.mode;
    g.finish = { id: g.order[seat], mode, darts: g.darts.map(dart => dart.label), total: mode === 'x01' ? g.modeState.turnScored : null };
  }
  recordVisit(room, false);
  g.turnPhase = 'done';
  g.endText = text || '';
  let gameOver = false;
  if (seat === -1) {
    g.draw = true;
    gameOver = true;
  } else {
    const id = g.order[seat];
    g.legsWon[id]++;
    g.legWinnerId = id;
    if (g.legsWon[id] >= g.legsToWin) { g.winnerId = id; gameOver = true; }
  }
  room.phase = gameOver ? 'gameOver' : 'legOver';
  broadcast(room, { t: 'legEnd', winnerId: g.legWinnerId, draw: g.draw, gameOver, text: g.endText });
  pushState(room);
  if (!gameOver) {
    later(room, T.LEG_BREAK, () => {
      g.leg++;
      g.startSeat = (g.startSeat + 1) % g.order.length;
      startLeg(room);
    });
  }
}

function bullThrow(room, player, data, skipped = false) {
  const g = room.game, b = g.bull;
  if (g.turnPhase !== 'aim' || g.order[b.seat] !== player.id) return;
  const { phys, dart } = physicsFor(player, data);
  const ok = !skipped && phys.reached && !phys.bounceOut;
  const dist = ok ? Math.hypot(phys.landing.x, phys.landing.y) : 9999;
  b.dist[player.id] = Math.round(dist * 10) / 10;
  g.darts = skipped ? [] : [dart];
  g.turnPhase = 'flight';
  touch(room);
  if (!skipped) broadcast(room, { t: 'dart', id: player.id, index: 0, dart, hit: { label: dart.label, score: dart.score }, phys, bulloff: true, text: ok ? Math.round(dist) + ' mm from the bull' : 'Missed the board', event: dart.label === 'BULL' ? 'bull' : null });
  pushState(room);
  later(room, skipped ? 0 : T.BULL_NEXT, () => {
    b.seat++;
    g.darts = [];
    if (b.seat >= g.order.length) {
      g.order = [...g.order].sort((x, y) => b.dist[x] - b.dist[y]);
      g.turnPhase = 'done';
      broadcast(room, { t: 'bullResult', order: g.order, firstId: g.order[0] });
      pushState(room);
      later(room, T.BULL_RESULT, () => startLeg(room));
    } else {
      g.turnPhase = 'aim';
      pushState(room);
      broadcast(room, { t: 'turn', id: g.order[b.seat], bulloff: true });
    }
  });
}

/* ---------------------------------------------------------------- messages */
const HANDLERS = {
  host(ws, m) {
    let room = m.code && rooms.get(String(m.code).toUpperCase());
    if (room && !sameSecret(m.hostKey, room.hostKey)) room = null;
    if (!room) {
      if (!ws.local) { let mine = 0; for (const r of rooms.values()) if (r.creatorIp === ws.ip) mine++;
        if (mine >= LIMITS.MAX_ROOMS_PER_IP) return send(ws, { t: 'error', code: 'tooManyRooms', message: 'Too many games are open from this network. Close one and try again.' }); }
      room = createRoom();
      if (!room) return send(ws, { t: 'error', code: 'serverFull', message: 'The server is full right now. Try again in a few minutes.' });
      room.creatorIp = ws.local ? null : ws.ip;
    }
    if (ws.room && ws.room !== room) detach(ws);
    if (room.tv && room.tv !== ws) { send(room.tv, { t: 'replaced' }); try { room.tv.close(); } catch { /* ignore */ } }
    room.tv = ws;
    ws.room = room; ws.role = 'tv';
    touch(room);
    send(ws, { t: 'hosted', code: room.code, hostKey: room.hostKey });
    pushState(room);
  },

  join(ws, m) {
    if (lookupBlocked(ws)) return send(ws, { t: 'error', code: 'slowDown', message: 'Too many wrong codes. Wait a minute and try again.' });
    const room = rooms.get(String(m.code || '').toUpperCase().trim());
    if (!room) { noteBadLookup(ws); return send(ws, { t: 'error', code: 'noRoom', message: 'No game with that code. Check the code on the TV.' }); }
    let pid = String(m.playerId || '').slice(0, 40);
    if (!/^[A-Za-z0-9_-]+$/.test(pid) || pid in Object.prototype) pid = '';   // e.g. "__proto__" would break the bull-off order
    let p = pid && playerById(room, pid);
    // Player ids are public (every phone sees them), so taking back a seat needs that seat's secret key.
    if (p && !sameSecret(m.seatKey, p.seatKey)) {
      noteBadLookup(ws);
      p = null;
      pid = '';
    }
    if (ws.room && !(ws.room === room && ws.role === 'phone' && p && ws.playerId === p.id)) detach(ws);
    if (p) {
      if (p.ws && p.ws !== ws) { send(p.ws, { t: 'replaced' }); try { p.ws.close(); } catch { /* ignore */ } }
      p.ws = ws; p.online = true;
      if (m.name) p.name = cleanName(m.name, p.name);
      if (validFlight(m.flight)) p.flight = m.flight;
    } else {
      if (room.phase !== 'lobby') return send(ws, { t: 'error', code: 'inProgress', message: 'A game is in progress. You can join when it finishes.' });
      if (room.players.length >= MAX_PLAYERS) return send(ws, { t: 'error', code: 'full', message: 'This game is full (8 players).' });
      const used = new Set(room.players.map(x => x.colour));
      p = {
        id: pid || crypto.randomUUID(),
        seatKey: crypto.randomBytes(24).toString('base64url'),
        name: cleanName(m.name, 'Player ' + (room.players.length + 1)),
        colour: COLOURS.find(c => !used.has(c)) || COLOURS[0],
        difficulty: validDifficulty(m.difficulty) ? m.difficulty : 'normal',
        control: m.control === 'swipe' ? 'swipe' : 'motion',
        flight: validFlight(m.flight) ? m.flight : FLIGHTS.DEFAULT,
        avatarId: autoAvatar(room, m.avatarId),
        ws, online: true
      };
      room.players.push(p);
      broadcast(room, { t: 'joined', id: p.id, name: p.name });
    }
    if (p.dropTimer) { clearTimeout(p.dropTimer); p.dropTimer = null; }
    ws.room = room; ws.role = 'phone'; ws.playerId = p.id;
    refreshCaptain(room);
    touch(room);
    send(ws, { t: 'welcome', id: p.id, seatKey: p.seatKey, code: room.code, catalog: CATALOG, generic: GENERIC_OPTIONS, colour: p.colour, avatarId: p.avatarId });
    pushState(room);
  },

  avatar(ws, m, room, player) {
    if (room.phase !== 'lobby') return send(ws, { t: 'error', code: 'avatarLocked', message: 'Characters can be changed in the lobby.' });
    const id = String(m.avatarId || '');
    if (!Object.hasOwn(BY_ID, id)) return send(ws, { t: 'error', code: 'avatarInvalid', message: 'Unknown character.' });
    if (room.players.some(p => p.id !== player.id && p.avatarId === id)) {
      return send(ws, { t: 'error', code: 'avatarTaken', message: 'That character is already taken. Pick another.' });
    }
    player.avatarId = id;
    touch(room);
    pushLobbyState(room);
  },

  skipWalkons(ws, m, room, player) {
    if (room.phase !== 'walkon' || room.captainId !== player.id) return;
    clearTimers(room);
    startMatch(room);
  },

  setup(ws, m, room, player) {
    if (room.phase !== 'lobby' || room.captainId !== player.id) return;
    room.config = normaliseConfig(m);
    pushLobbyState(room);
  },

  start(ws, m, room, player) {
    if (room.phase !== 'lobby' || room.captainId !== player.id) return;
    const mode = MODES[room.config.mode];
    const n = room.players.length;
    if (n < mode.min || n > mode.max) {
      return send(ws, { t: 'error', code: 'players', message: mode.name + ' needs ' + mode.min + (mode.max > mode.min ? ' to ' + mode.max : '') + ' players.' });
    }
    startGame(room);
  },

  settings(ws, m, room, player) {
    if (validDifficulty(m.difficulty)) player.difficulty = m.difficulty;
    if (m.control === 'swipe' || m.control === 'motion') player.control = m.control;
    if (validFlight(m.flight)) player.flight = m.flight;
    if (m.name) player.name = cleanName(m.name, player.name);
    pushLobbyState(room);
  },

  aim(ws, m, room, player) {
    const g = room.game;
    if (!g || g.turnPhase !== 'aim') return;
    const current = room.phase === 'bulloff' ? g.order[g.bull.seat] : g.order[g.cur];
    if (current !== player.id) return;
    const x = Number(m.x), y = Number(m.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    send(room.tv, { t: 'aim', id: player.id, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, mode: m.mode === 'swipe' ? 'swipe' : 'motion' });
  },

  practice(ws, m, room, player) {
    if (room.phase !== 'lobby' || player.ws !== ws) return;
    const { phys, dart } = physicsFor(player, m);
    send(ws, { t: 'practice', phys, dart });
  },

  throw(ws, m, room, player) { handleThrow(room, player, m); },

  undo(ws, m, room, player) {
    const g = room.game;
    if (room.captainId !== player.id || !g || room.phase !== 'playing' || g.turnPhase !== 'aim' || !g.undo.length) return;
    Object.assign(g, JSON.parse(g.undo.pop()));
    g.visitRecorded = false;
    broadcast(room, { t: 'undone' });
    pushState(room);
  },

  skip(ws, m, room, player) {
    const g = room.game;
    if (room.captainId !== player.id || !g || g.turnPhase !== 'aim') return;
    if (room.phase === 'bulloff') {
      const absent = playerById(room, g.order[g.bull.seat]);
      if (absent && !absent.online) bullThrow(room, absent, { power: 0 }, true);
    } else if (room.phase === 'playing') collect(room, false);
  },

  end(ws, m, room, player) {
    if (room.captainId !== player.id || !room.game) return;
    clearTimers(room);
    const g = room.game;
    g.turnPhase = 'done';
    g.endText = 'Game ended by the captain';
    room.phase = 'gameOver';
    broadcast(room, { t: 'legEnd', winnerId: null, draw: false, gameOver: true, text: g.endText });
    pushState(room);
  },

  again(ws, m, room, player) {
    if (room.captainId !== player.id || room.phase !== 'gameOver') return;
    if (m.rematch) return startGame(room, m.quick === true);
    clearTimers(room);
    room.game = null;
    room.phase = 'lobby';
    room.players = room.players.filter(p => p.online);
    refreshCaptain(room);
    pushState(room);
  },

  leave(ws, m, room, player) {
    // Leaving must detach the old WebSocket, even mid-match, or it keeps
    // receiving a different room's states after the phone joins elsewhere.
    if (player.dropTimer) { clearTimeout(player.dropTimer); player.dropTimer = null; }
    if (room.phase === 'lobby') {
      room.players = room.players.filter(p => p.id !== player.id);
    } else {
      // Preserve an active game's turn order and rules. The player may reclaim
      // this seat later; the captain can skip an absent player's turn.
      player.online = false;
      player.ws = null;
    }
    ws.room = null; ws.role = null; ws.playerId = null;
    refreshCaptain(room);
    pushState(room);
  }
};

/* --------------------------------------------------------------- websocket */
function sameSecret(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
// Wrong room codes and seat keys are budgeted per address so games cannot be found or taken over by guessing.
const badLookups = makeBudget(LIMITS.BAD_LOOKUPS_PER_MIN);
const lookupBlocked = ws => !ws.local && badLookups.blocked(ws.ip);
const noteBadLookup = ws => { if (!ws.local) badLookups(ws.ip); };

// Release whatever seat a socket holds before it takes another, so no "ghost" seat stays online.
function detach(ws) {
  const room = ws.room;
  if (room) {
    if (ws.role === 'tv' && room.tv === ws) room.tv = null;
    if (ws.role === 'phone') {
      const p = playerById(room, ws.playerId);
      if (p && p.ws === ws) {
        p.ws = null; p.online = false;
        if (room.phase === 'lobby') room.players = room.players.filter(x => x !== p);
        refreshCaptain(room);
        pushState(room);
      }
    }
  }
  ws.room = null; ws.role = null; ws.playerId = null;
}

// Browsers may only connect from this site's own pages (or OCHE_ALLOWED_ORIGINS).
function sameSiteOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const allow = String(process.env.OCHE_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    return u.host === req.headers.host || u.host === req.headers['x-forwarded-host'] || allow.includes(u.origin);
  } catch { return false; }
}
const connCount = new Map();
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024, verifyClient: ({ req }) => {
  if (!sameSiteOrigin(req)) return false;
  const ip = clientIp(req);
  return isLocalAddress(ip) || (connCount.get(ip) || 0) < LIMITS.MAX_CONN_PER_IP;
} });

wss.on('connection', (ws, req) => {
  if (shuttingDown) { ws.close(1012, 'Server restarting'); return; }
  ws.ip = clientIp(req); ws.local = isLocalAddress(ws.ip);
  if (!ws.local) {
    connCount.set(ws.ip, (connCount.get(ws.ip) || 0) + 1);
    ws.once('close', () => { const n = (connCount.get(ws.ip) || 1) - 1; if (n <= 0) connCount.delete(ws.ip); else connCount.set(ws.ip, n); });
  }
  // Token bucket: 60 messages a second with bursts of 120; a socket that keeps overflowing is closed.
  let tokens = LIMITS.MSG_BURST, refilled = Date.now(), overflows = 0;
  const allow = () => {
    const now = Date.now();
    tokens = Math.min(LIMITS.MSG_BURST, tokens + (now - refilled) * LIMITS.MSG_PER_SEC / 1000); refilled = now;
    if (tokens >= 1) { tokens -= 1; return true; }
    if (++overflows >= LIMITS.OVERFLOWS_BEFORE_KICK) { try { ws.close(4008, 'rate limit'); } catch { /* ignore */ } }
    return false;
  };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    if (shuttingDown || !allow()) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    // Handle protected lobby reset before looking up generic phone actions.
    // This message is deliberately not exposed through HANDLERS.
    // TV must prove possession of the private room host key. A phone must
    // be the current captain; guests cannot interrupt somebody else's match.
    if (m.t === 'returnLobby') {
      const room = ws.room;
      if (!room) return;
      if (ws.role === 'tv') {
        if (room.tv !== ws || !sameSecret(m.hostKey, room.hostKey)) return;
      } else if (ws.role === 'phone') {
        const player = playerById(room, ws.playerId);
        if (!player || player.id !== room.captainId || !player.online || player.ws !== ws) return;
      } else return;
      if (room.phase !== 'lobby') returnRoomToLobby(room);
      else pushState(room);
      return;
    }
    const fn = HANDLERS[m.t];
    if (!fn) return;
    if (m.t === 'host' || m.t === 'join') {
      try { return fn(ws, m); } catch (e) { console.error('Handler error', m.t, e); return; }
    }
    const room = ws.room;
    if (!room || ws.role !== 'phone') return;
    const player = playerById(room, ws.playerId);
    if (!player) return;
    try { fn(ws, m, room, player); }
    catch (e) { console.error('Handler error', m.t, e); }
  });

  ws.on('close', () => {
    const room = ws.room;
    if (!room) return;
    if (ws.role === 'tv' && room.tv === ws) { room.tv = null; return; }
    if (ws.role === 'phone') {
      const p = playerById(room, ws.playerId);
      if (!p || p.ws !== ws) return;
      p.ws = null; p.online = false;
      if (room.phase === 'lobby') {
        p.dropTimer = setTimeout(() => {
          if (p.online || room.phase !== 'lobby') return;
          room.players = room.players.filter(x => x !== p);
          refreshCaptain(room);
          pushState(room);
        }, T.LOBBY_DROP);
      }
      refreshCaptain(room);
      pushState(room);
    }
  });
});

// Keep connections alive (Render closes idle sockets) and drop dead ones.
const heartbeatTimer = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 25000);

// Remove abandoned rooms.
const pruneTimer = setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const anyone = (room.tv && room.tv.readyState === 1) || room.players.some(p => p.online);
    // A TV left showing the lobby with nobody joined also counts as idle, so open TVs cannot hold the
    // room limit for ever. Its screen reconnects and gets a fresh room.
    const idleTv = !room.players.some(p => p.online) && now - room.lastActive > T.ROOM_IDLE * 2;
    if ((!anyone && now - room.lastActive > T.ROOM_IDLE) || idleTv) {
      clearTimers(room); rooms.delete(room.code);
      if (room.tv) { try { room.tv.close(4002, 'room closed'); } catch { /* ignore */ } }
    }
  }
  badLookups.sweep(now);
}, 60000);

server.listen(PORT, () => console.log('OCHE running on port ' + PORT));

// OCHE is memory-only: a new Render process must issue a NEW room code.
// Tell connected screens why their game is closing and let their existing
// reconnect handlers recover to the host's new lobby and invitation QR.
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('OCHE: draining connections on ' + signal);
  clearInterval(heartbeatTimer);
  clearInterval(pruneTimer);
  for (const room of rooms.values()) clearTimers(room);
  const watchdog = setTimeout(() => {
    console.error('OCHE: shutdown exceeded 9.5 seconds');
    process.exit(1);
  }, 9500);
  const forceSockets = setTimeout(() => {
    for (const ws of wss.clients) ws.terminate();
  }, 2500);
  forceSockets.unref?.();
  for (const ws of wss.clients) {
    send(ws, {t:'serverRestarting'});
    try { ws.close(1012, 'Server restarting'); } catch { ws.terminate(); }
  }
  wss.close();
  server.close(error => {
    clearTimeout(forceSockets);
    clearTimeout(watchdog);
    if (error) console.error('OCHE: HTTP shutdown failed:', error.message);
    process.exit(error ? 1 : 0);
  });
  server.closeIdleConnections?.();
}
process.on('uncaughtException', e => console.error('OCHE: uncaught exception', e));
process.on('unhandledRejection', e => console.error('OCHE: unhandled rejection', e));
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

module.exports = { server };
