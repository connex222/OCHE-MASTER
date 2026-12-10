'use strict';
// 3D TV view wiring: the bundle ships, the TV loads it, and 2D stays the safe fallback.
// Run: node test/view3d.js
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const tv = fs.readFileSync(path.join(root, 'public/tv.html'), 'utf8');
const bundle = path.join(root, 'public/assets/js/oche3d.js');
let n = 0;
const pass = name => { n++; console.log('PASS view3d:', name); };

assert.ok(fs.existsSync(bundle), 'public/assets/js/oche3d.js is missing: run the build in tools/oche3d');
const src = fs.readFileSync(bundle, 'utf8');
new vm.Script(src, { filename: 'oche3d.js' });
assert.match(src, /var Oche3D=/, 'bundle must expose window.Oche3D');

pass('bundle exists, parses and exposes Oche3D');

assert.ok(tv.includes('<script src="/assets/js/oche3d.js"></script>'), 'TV must load the 3D bundle from its own server (offline)');
assert.ok(!/<script[^>]+src="https?:/.test(tv), 'TV must not load scripts from the internet');
pass('TV loads the 3D view from its own server');

assert.match(tv, /typeof Oche3D === 'undefined'/, 'TV must survive the bundle failing to load');
assert.match(tv, /if \(!r \|\| !r\.ok\) \{ V3 = false;/, 'TV must fall back to 2D without WebGL');
assert.match(tv, /btn\.hidden = !V3;/, '3D button must hide when 3D is unavailable');
assert.match(tv, /why === 'slow'/, 'slow screens must switch to 2D and remember it');
pass('2D fallback for missing bundle, no WebGL, and slow screens');

assert.match(tv, /if \(flying\) land\(flying, now\);/, 'a new dart must finish the previous flight so no score reveal is lost');
assert.match(tv, /function paintBoard\(target, s, bakeLight\)/, '2D and 3D must paint the board from the same code');
pass('flight hand-over and shared board painting');

console.log('OCHE 3D VIEW QA: ' + n + ' checks passed');
