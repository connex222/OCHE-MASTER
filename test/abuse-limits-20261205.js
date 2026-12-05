'use strict';
// Abuse limits added in the 5 December 2026 security review.
// Run: node test/abuse-limits-20261205.js
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const { clientIp, isLocalAddress, makeBudget, safeSend } = require('../lib/abuse');
const { normaliseConfig } = require('../lib/modes');

const ROOT = path.join(__dirname, '..');

async function freePort() {
  const l = net.createServer();
  await new Promise(r => l.listen(0, '127.0.0.1', r));
  const { port } = l.address();
  await new Promise(r => l.close(r));
  return port;
}

async function startServer() {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), TRUST_PROXY: '1' }, stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 8000);
    child.stdout.on('data', c => { out += c; if (out.includes('running on port')) { clearTimeout(t); resolve(); } });
    child.stderr.on('data', c => { out += c; });
    child.once('exit', code => { clearTimeout(t); reject(new Error('server exited ' + code + ': ' + out)); });
  });
  return { port, child, stop: () => new Promise(r => { if (child.exitCode !== null) return r(); child.once('exit', r); child.kill('SIGTERM'); }) };
}

function get(port, rawPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: rawPath }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
  });
}

function connect(port, ip = '127.0.0.1', headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { 'X-Forwarded-For': ip, ...headers } });
    ws.inbox = [];
    ws.on('message', raw => ws.inbox.push(JSON.parse(raw.toString())));
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_q, res) => reject(Object.assign(new Error('HTTP ' + res.statusCode), { status: res.statusCode })));
    ws.once('error', reject);
  });
}

function request(ws, msg, pred, ms = 3000) {
  const start = ws.inbox.length;
  ws.send(JSON.stringify(msg));
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + ms;
    (function poll() {
      const hit = ws.inbox.slice(start).find(pred);
      if (hit) return resolve(hit);
      if (Date.now() > deadline) return reject(new Error('no reply to ' + msg.t + '; got ' + JSON.stringify(ws.inbox.slice(start).map(m => m.t))));
      setTimeout(poll, 10);
    })();
  });
}
const latestState = ws => [...ws.inbox].reverse().find(m => m.t === 'state');

test('a NUL byte or bad encoding in the address gets 400 and does not crash the server', async () => {
  const s = await startServer();
  try {
    assert.equal(await get(s.port, '/a%00b'), 400);
    assert.equal(await get(s.port, '/%E0'), 400);
    assert.equal(await get(s.port, '/health'), 200);
    assert.equal(s.child.exitCode, null);
  } finally { await s.stop(); }
});

test('knowing a player id is not enough to take over their seat', async () => {
  const s = await startServer();
  const socks = [];
  try {
    const tv = await connect(s.port); socks.push(tv);
    const { code } = await request(tv, { t: 'host' }, m => m.t === 'hosted');
    const victim = await connect(s.port); socks.push(victim);
    const welcome = await request(victim, { t: 'join', code, name: 'Victim', playerId: 'victim-id' }, m => m.t === 'welcome');
    assert.ok(welcome.seatKey && welcome.seatKey.length >= 24);
    const attacker = await connect(s.port); socks.push(attacker);
    const evil = await request(attacker, { t: 'join', code, name: 'Evil', playerId: 'victim-id' }, m => m.t === 'welcome' || m.t === 'error');
    assert.equal(evil.t, 'welcome');
    assert.notEqual(evil.id, 'victim-id', 'attacker must get a seat of their own');
    await new Promise(r => setTimeout(r, 100));
    assert.ok(!victim.inbox.some(m => m.t === 'replaced'), 'the real player must not be kicked');
    const st = latestState(tv);
    assert.equal(st.players.find(p => p.id === 'victim-id').name, 'Victim');
    assert.ok(!JSON.stringify(st).includes(welcome.seatKey), 'seat keys must never be broadcast');
    // The real phone, with its key, can still reclaim the seat.
    victim.close();
    const back = await connect(s.port); socks.push(back);
    const again = await request(back, { t: 'join', code, name: 'Victim', playerId: 'victim-id', seatKey: welcome.seatKey }, m => m.t === 'welcome');
    assert.equal(again.id, 'victim-id');
  } finally { socks.forEach(w => w.terminate()); await s.stop(); }
});

test('one public address can open at most 3 games', async () => {
  const s = await startServer();
  const socks = [];
  try {
    for (let i = 0; i < 3; i++) {
      const ws = await connect(s.port, '203.0.113.5'); socks.push(ws);
      await request(ws, { t: 'host' }, m => m.t === 'hosted');
    }
    const extra = await connect(s.port, '203.0.113.5'); socks.push(extra);
    const denied = await request(extra, { t: 'host' }, m => m.t === 'hosted' || m.t === 'error');
    assert.equal(denied.code, 'tooManyRooms');
    const other = await connect(s.port, '198.51.100.7'); socks.push(other);
    assert.ok(await request(other, { t: 'host' }, m => m.t === 'hosted'));
  } finally { socks.forEach(w => w.terminate()); await s.stop(); }
});

test('one public address can hold at most 20 connections; home networks are exempt', async () => {
  const s = await startServer();
  const socks = [];
  try {
    for (let i = 0; i < 20; i++) socks.push(await connect(s.port, '203.0.113.9'));
    await assert.rejects(connect(s.port, '203.0.113.9'), e => e.status === 401 || e.status === 403);
    socks.pop().close();
    await new Promise(r => setTimeout(r, 200));
    socks.push(await connect(s.port, '203.0.113.9'));
    for (let i = 0; i < 25; i++) socks.push(await connect(s.port, '192.168.1.20'));
  } finally { socks.forEach(w => w.terminate()); await s.stop(); }
});

test('guessing room codes is limited to 30 wrong tries a minute', async () => {
  const s = await startServer();
  const socks = [];
  try {
    const tv = await connect(s.port, '198.51.100.1'); socks.push(tv);
    const { code } = await request(tv, { t: 'host' }, m => m.t === 'hosted');
    const guesser = await connect(s.port, '203.0.113.44'); socks.push(guesser);
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let sent = 0;
    for (let i = 0; sent < 30; i++) {
      const guess = 'Z' + letters[Math.floor(i / 576) % 24] + letters[Math.floor(i / 24) % 24] + letters[i % 24];
      if (guess === code) continue;
      assert.equal((await request(guesser, { t: 'join', code: guess, name: 'X' }, m => m.t === 'error')).code, 'noRoom');
      sent++;
    }
    const blocked = await request(guesser, { t: 'join', code, name: 'X' }, m => m.t === 'error' || m.t === 'welcome');
    assert.equal(blocked.code, 'slowDown');
    const friend = await connect(s.port, '198.51.100.2'); socks.push(friend);
    assert.ok(await request(friend, { t: 'join', code, name: 'Pal' }, m => m.t === 'welcome'));
  } finally { socks.forEach(w => w.terminate()); await s.stop(); }
});

test('a socket that floods messages is closed', async () => {
  const s = await startServer();
  try {
    const ws = await connect(s.port);
    const closed = new Promise(r => ws.once('close', r));
    for (let i = 0; i < 1000; i++) ws.send('{"t":"nothing"}');
    await Promise.race([closed, new Promise((_, rej) => setTimeout(() => rej(new Error('not closed')), 3000))]);
  } finally { await s.stop(); }
});

test('joining another room releases the old seat (no ghost players)', async () => {
  const s = await startServer();
  const socks = [];
  try {
    const tvA = await connect(s.port); socks.push(tvA);
    const a = (await request(tvA, { t: 'host' }, m => m.t === 'hosted')).code;
    const tvB = await connect(s.port); socks.push(tvB);
    const b = (await request(tvB, { t: 'host' }, m => m.t === 'hosted')).code;
    const p = await connect(s.port); socks.push(p);
    await request(p, { t: 'join', code: a, name: 'Wanderer' }, m => m.t === 'welcome');
    await request(p, { t: 'join', code: b, name: 'Wanderer' }, m => m.t === 'welcome' && m.code === b);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(latestState(tvA).players.length, 0);
  } finally { socks.forEach(w => w.terminate()); await s.stop(); }
});

test('pages from another website cannot open a connection', async () => {
  const s = await startServer();
  try {
    await assert.rejects(connect(s.port, '127.0.0.1', { Origin: 'https://evil.example' }), e => e.status === 401 || e.status === 403);
    const ok = await connect(s.port, '127.0.0.1', { Origin: `http://127.0.0.1:${s.port}` });
    ok.terminate();
  } finally { await s.stop(); }
});

test('names lose hidden characters; lookups ignore inherited names', async () => {
  const s = await startServer();
  try {
    const tv = await connect(s.port);
    const { code } = await request(tv, { t: 'host' }, m => m.t === 'hosted');
    const p = await connect(s.port);
    await request(p, { t: 'join', code, name: 'Ev‮il​', difficulty: '__proto__' }, m => m.t === 'welcome');
    await new Promise(r => setTimeout(r, 100));
    const me = latestState(tv).players[0];
    assert.equal(me.name, 'Evil');
    assert.equal(me.difficulty, 'normal');
    tv.terminate(); p.terminate();
  } finally { await s.stop(); }
  for (const mode of ['__proto__', 'constructor', 'toString']) assert.equal(normaliseConfig({ mode }).mode, 'x01');
});

test('helpers: client address, budgets and send backlog', () => {
  const req = { headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.8' }, socket: { remoteAddress: '10.0.0.5' } };
  assert.equal(clientIp(req, { RENDER: 'true' }), '203.0.113.8');
  assert.equal(clientIp(req, {}), '10.0.0.5');
  for (const ip of ['127.0.0.1', '::1', '10.1.2.3', '192.168.0.9', '172.20.0.1', 'fd12::1']) assert.ok(isLocalAddress(ip), ip);
  for (const ip of ['203.0.113.8', '172.32.0.1', '8.8.8.8']) assert.ok(!isLocalAddress(ip), ip);
  const b = makeBudget(2);
  assert.equal(b('k', 0), true); assert.equal(b('k', 1), true); assert.equal(b('k', 2), false); assert.equal(b('k', 60001), true);
  const sock = { readyState: 1, bufferedAmount: 5000, send() {}, terminate() { this.terminated = true; } };
  assert.equal(safeSend(sock, 'x', 1000), false); assert.equal(sock.terminated, true);
});

test('reserved player ids and avatar names are refused; huge names are cheap', async () => {
  const s = await startServer();
  try {
    const tv = await connect(s.port);
    const { code } = await request(tv, { t: 'host' }, m => m.t === 'hosted');
    const p = await connect(s.port);
    const w = await request(p, { t: 'join', code, name: '‍'.repeat(5000) + 'Bob', playerId: '__proto__' }, m => m.t === 'welcome');
    assert.notEqual(w.id, '__proto__');
    const bad = await request(p, { t: 'avatar', avatarId: 'constructor' }, m => m.t === 'error');
    assert.equal(bad.code, 'avatarInvalid');
    // 60 messages carrying 16 KB names must be handled quickly (names are cut before they are cleaned).
    const start = Date.now();
    for (let i = 0; i < 60; i++) p.send(JSON.stringify({ t: 'settings', name: '​'.repeat(5000) }));
    await request(p, { t: 'settings', name: 'Done' }, m => m.t === 'state' && m.players.some(x => x.name === 'Done'));
    assert.ok(Date.now() - start < 1500, 'took ' + (Date.now() - start) + ' ms');
    tv.terminate(); p.terminate();
  } finally { await s.stop(); }
});
