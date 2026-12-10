'use strict';
// Flight designs: 25 designs, server only accepts real ones, and every screen shows the player's choice.
// Run: node test/flights.js
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const F = require('../public/assets/js/flights.js');
let n = 0;
const pass = name => { n++; console.log('PASS flights:', name); };

assert.equal(F.LIST.length, 25);
assert.equal(new Set(F.IDS).size, 25);
assert.ok(F.valid('classic') && !F.valid('nope') && !F.valid(undefined) && !F.valid('__proto__'));
pass('25 uniquely named designs, unknown names rejected');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const tv = read('public/tv.html'), phone = read('public/phone.html');
assert.ok(tv.includes('<script src="/assets/js/flights.js"></script>'));
assert.ok(phone.includes('<script src="/assets/js/flights.js"></script>'));
assert.ok(phone.includes('data-open="flightSheet"') && phone.includes('id="flightGrid"'));
assert.match(tv, /const PULL = \{ wait: 650, take: 700 \}/);
pass('phone has the Customise flights picker, TV and phone share the design file, slower dart removal');

process.env.PORT = '3997';
process.env.OCHE_SPEED = '40';
const { server } = require('../server');
const open = () => new Promise(r => { const w = new WebSocket('ws://127.0.0.1:3997'); w.q = []; w.on('message', d => w.q.push(JSON.parse(d))); w.on('open', () => r(w)); });
const until = (w, pred, ms = 4000) => new Promise((res, rej) => {
  const t0 = Date.now();
  (function poll() { const m = w.q.find(pred); if (m) return res(m); if (Date.now() - t0 > ms) return rej(new Error('timeout')); setTimeout(poll, 10); })();
});
(async () => {
  if (!server.listening) await new Promise(r => server.once('listening', r));
  const tvWs = await open(); tvWs.send(JSON.stringify({ t: 'host' }));
  const { code } = await until(tvWs, m => m.t === 'hosted');
  const a = await open();
  a.send(JSON.stringify({ t: 'join', code, name: 'A', playerId: 'fa', flight: 'galaxy' }));
  await until(tvWs, m => m.t === 'state' && m.players.some(p => p.id === 'fa' && p.flight === 'galaxy'));
  const b = await open();
  b.send(JSON.stringify({ t: 'join', code, name: 'B', playerId: 'fb', flight: '<script>' }));
  await until(tvWs, m => m.t === 'state' && m.players.some(p => p.id === 'fb' && p.flight === 'classic'));
  pass('join keeps a valid design and replaces a bad one with Classic');
  tvWs.q.length = 0;
  a.send(JSON.stringify({ t: 'settings', flight: 'union' }));
  await until(tvWs, m => m.t === 'state' && m.players.find(p => p.id === 'fa').flight === 'union');
  b.send(JSON.stringify({ t: 'settings', flight: 'toString' }));
  await new Promise(r => setTimeout(r, 250));
  assert.equal(tvWs.q.filter(m => m.t === 'state').at(-1).players.find(p => p.id === 'fb').flight, 'classic');
  pass('changing design from the phone reaches the TV; invalid changes are ignored');
  console.log('OCHE FLIGHTS QA: ' + n + ' checks passed');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
