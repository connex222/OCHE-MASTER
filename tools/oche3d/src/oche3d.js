/*
 * OCHE 3D view for the TV.
 *
 * This file only DRAWS. The server still decides every landing point and
 * score, exactly as in the 2D view. tv.html hands this module the same facts
 * it uses for 2D (darts in the board, the dart in the air, the live crosshair)
 * and this module draws them as a lit 3D scene with a dart-following camera.
 *
 * Units are millimetres. Board face is the plane z = 0, bull at the origin,
 * +x right, +y up, +z towards the player (the oche is at z = 2370).
 *
 * Build: see tools/oche3d/README.md. The build bundles three.js into one
 * offline file: public/assets/js/oche3d.js (no internet needed at runtime).
 */
import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, Points,
  CircleGeometry, CylinderGeometry, PlaneGeometry, RingGeometry, LatheGeometry,
  ShapeGeometry, TorusGeometry, BoxGeometry, BufferGeometry, BufferAttribute,
  Shape, Vector2, Vector3, Color, PMREMGenerator,
  MeshStandardMaterial, MeshBasicMaterial, PointsMaterial,
  AmbientLight, SpotLight, HemisphereLight,
  CanvasTexture, Texture, SRGBColorSpace, ACESFilmicToneMapping, PCFSoftShadowMap, DoubleSide
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const OCHE_Z = 2370;                       // regulation throwing distance
const HAND = { x: 70, y: -250, z: OCHE_Z - 80 };
const FOV = 30;
const BROADCAST_YAW = 9 * Math.PI / 180;   // camera sits a little to the right, like TV coverage
const MAX_DARTS = 8;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash = (x, y) => { const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return s - Math.floor(s); };
const keyOf = (x, y) => Number(x).toFixed(2) + ',' + Number(y).toFixed(2);

export function create(opts) {
  const { B, paintBoard, host, before } = opts;
  const onFail = opts.onFail || (() => {});

  /* ---------- renderer ---------- */
  const canvas = document.createElement('canvas');
  canvas.id = 'stage3d';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;left:0;top:0;width:10px;height:10px;display:none;';
  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) };
  }
  if (!renderer.getContext()) return { ok: false, reason: 'no WebGL' };
  host.insertBefore(canvas, before || null);

  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  const caps = renderer.capabilities;
  const maxTex = Math.min(2048, caps.maxTextureSize || 2048);

  let failed = false;
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); if (!failed) { failed = true; onFail('lost'); } });

  /* ---------- scene ---------- */
  const scene = new Scene();
  scene.background = new Color(0x120c08);
  const camera = new PerspectiveCamera(FOV, 16 / 9, 20, 12000);

  try {
    const pmrem = new PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.32;     // enough to make steel look like steel, not enough to kill the pub mood
    pmrem.dispose();
  } catch { /* metals just look a little flatter */ }

  scene.add(new AmbientLight(0xfff0e0, 0.45));
  scene.add(new HemisphereLight(0xffe8d0, 0x1a0e06, 0.55));
  const spot = new SpotLight(0xffe2bc, 5.2, 0, 0.36, 0.6, 0);
  spot.position.set(-380, 820, 1450);
  spot.target.position.set(0, -10, 0);
  spot.castShadow = true;
  spot.shadow.mapSize.set(1024, 1024);
  spot.shadow.camera.near = 600;
  spot.shadow.camera.far = 3200;
  spot.shadow.bias = -0.0004;
  spot.shadow.radius = 4;
  scene.add(spot, spot.target);

  /* Wall behind the board: the pub photo if supplied, otherwise painted boards. */
  const wallMat = new MeshBasicMaterial({ color: 0xa8a8a8 });
  const wall = new Mesh(new PlaneGeometry(4800, 2700), wallMat);
  wall.position.set(640, -270, -46);
  scene.add(wall);

  const cabMat = new MeshStandardMaterial({ transparent: true, alphaTest: 0.03, roughness: 0.8, visible: false });
  const cabinet = new Mesh(new PlaneGeometry(B.SUR * 2 * 1.75, B.SUR * 2 * 1.75), cabMat);
  cabinet.position.z = -24;
  cabinet.receiveShadow = true;
  scene.add(cabinet);

  /* The board: textured face, black rim, raised wire spider. */
  const boardCanvas = document.createElement('canvas');
  const boardTex = new CanvasTexture(boardCanvas);
  boardTex.colorSpace = SRGBColorSpace;
  boardTex.anisotropy = Math.min(8, caps.getMaxAnisotropy ? caps.getMaxAnisotropy() : 1);
  const face = new Mesh(new CircleGeometry(B.SUR, 160), new MeshStandardMaterial({ map: boardTex, roughness: 0.93, metalness: 0 }));
  face.receiveShadow = true;
  scene.add(face);

  const rimGeo = new CylinderGeometry(B.SUR, B.SUR, 38, 160, 1, true);
  rimGeo.rotateX(Math.PI / 2);
  const rim = new Mesh(rimGeo, new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.65 }));
  rim.position.z = -19;
  rim.castShadow = true;
  scene.add(rim);

  const wireMat = new MeshStandardMaterial({ color: 0xd3d7dc, metalness: 0.9, roughness: 0.32 });
  const wires = new Group();
  for (const r of [B.BULL, B.OB, B.TI, B.TO, B.DI, B.DO]) {
    const t = new Mesh(new TorusGeometry(r, 0.42, 5, Math.max(48, Math.round(r * 0.9))), wireMat);
    t.position.z = 0.35;
    wires.add(t);
  }
  const ringWire = new Mesh(new TorusGeometry(207, 0.6, 5, 180), wireMat);
  ringWire.position.z = 0.4;
  wires.add(ringWire);
  const spokeLen = B.DO - B.OB;
  const spokeGeo = new BoxGeometry(spokeLen, 0.75, 0.75);
  for (let i = 0; i < 20; i++) {
    const a = (90 - (i * 18 - 9)) * Math.PI / 180;      // spider wires sit 9° either side of each number
    const m = new Mesh(spokeGeo, wireMat);
    const mid = B.OB + spokeLen / 2;
    m.position.set(Math.cos(a) * mid, Math.sin(a) * mid, 0.35);
    m.rotation.z = a;
    wires.add(m);
  }
  wires.traverse(o => { if (o.isMesh) o.castShadow = true; });
  scene.add(wires);

  /* Round the Clock target highlight. */
  const clockMat = new MeshBasicMaterial({ color: 0xffd477, transparent: true, opacity: 0.28, depthWrite: false });
  const clockMesh = new Mesh(new BufferGeometry(), clockMat);
  clockMesh.position.z = 1.0;
  clockMesh.visible = false;
  scene.add(clockMesh);
  let clockKey = '';

  /* Crosshair lying on the board face. */
  const cross = new Group();
  const crossColourMat = new MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false });
  const crossDarkMat = new MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.7, depthWrite: false });
  const crossWhiteMat = new MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false });
  cross.add(new Mesh(new RingGeometry(9.4, 12.9, 48), crossDarkMat));
  const crossRing = new Mesh(new RingGeometry(10.1, 12.2, 48), crossColourMat);
  crossRing.position.z = 0.05;
  cross.add(crossRing);
  for (let i = 0; i < 4; i++) {
    const tick = new Mesh(new PlaneGeometry(1.5, 10), crossWhiteMat);
    const a = i * Math.PI / 2;
    tick.position.set(Math.cos(a) * 10.5, Math.sin(a) * 10.5, 0.1);
    tick.rotation.z = a + Math.PI / 2;
    cross.add(tick);
  }
  const dot = new Mesh(new CircleGeometry(1.3, 16), crossWhiteMat);
  dot.position.z = 0.1;
  cross.add(dot);
  cross.position.z = 1.4;
  cross.renderOrder = 5;
  cross.visible = false;
  scene.add(cross);

  /* ---------- darts ---------- */
  const tipMat = new MeshStandardMaterial({ color: 0xdfe4e8, metalness: 1, roughness: 0.25 });
  const barrelMat = new MeshStandardMaterial({ color: 0x9ea7b0, metalness: 1, roughness: 0.36 });
  const shaftMat = new MeshStandardMaterial({ color: 0x15161a, metalness: 0.25, roughness: 0.42 });
  const lathe = pts => {
    const g = new LatheGeometry(pts.map(([r, y]) => new Vector2(r, y)), 18);
    g.rotateX(-Math.PI / 2);                  // +Y (tip to tail) becomes -Z: tip at origin, pointing +Z
    return g;
  };
  const tipGeo = lathe([[0, 0], [0.35, 1.5], [0.9, 6], [1.15, 28], [1.15, 33]]);
  const barrelPts = [[1.15, 33], [2.4, 34], [3.3, 37], [3.35, 39]];
  for (let i = 0; i < 10; i++) {
    const y = 40 + i * 3.1;
    barrelPts.push([3.35, y], [2.95, y + 0.8], [2.95, y + 1.5], [3.35, y + 2.3]);
  }
  barrelPts.push([3.35, 72], [2.8, 79], [1.7, 83], [1.7, 84]);
  const barrelGeo = lathe(barrelPts);
  const shaftGeo = lathe([[1.7, 84], [1.55, 86], [1.55, 116], [1.95, 119], [1.95, 123], [0, 124]]);
  const flightShape = new Shape();
  flightShape.moveTo(0.8, 111); flightShape.lineTo(6, 112); flightShape.lineTo(17, 131);
  flightShape.lineTo(17.5, 150); flightShape.lineTo(0.8, 150); flightShape.closePath();
  // Two copies of the vane: one shows the right half of the flight design, one the left half
  // (same layout as OcheFlights.paint: v = 1 at the tail, 0 at the front).
  function vaneGeo(side) {
    const g = new ShapeGeometry(flightShape);
    const pos = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const r = pos.getX(i), along = pos.getY(i);
      uv.setXY(i, 0.5 + side * 0.5 * Math.min(1, r / 17.5), (along - 111) / 39);
    }
    uv.needsUpdate = true;
    g.rotateX(-Math.PI / 2);
    return g;
  }
  const flightGeos = [vaneGeo(1), vaneGeo(-1)];
  const flightTex = new Map();
  function flightTexture(flight, colour) {
    const F = window.OcheFlights;
    if (!F || !flight) return null;
    const key = flight + '|' + colour;
    if (flightTex.has(key)) return flightTex.get(key);
    const c = F.canvas(flight, colour, 256, 288);
    if (!c) return null;
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = Math.min(4, caps.getMaxAnisotropy ? caps.getMaxAnisotropy() : 1);
    if (flightTex.size > 64) { flightTex.forEach(x => x.dispose()); flightTex.clear(); }
    flightTex.set(key, t);
    return t;
  }

  function makeDart() {
    const g = new Group();
    const flightMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, side: DoubleSide });
    for (const [geo, mat] of [[tipGeo, tipMat], [barrelGeo, barrelMat], [shaftGeo, shaftMat]]) {
      const m = new Mesh(geo, mat); m.castShadow = true; g.add(m);
    }
    for (let i = 0; i < 4; i++) {
      const f = new Mesh(flightGeos[i % 2], flightMat);
      f.rotation.z = Math.PI / 4 + i * Math.PI / 2;
      f.castShadow = true;
      g.add(f);
    }
    g.visible = false;
    scene.add(g);
    return { group: g, flightMat, look: '' };
  }
  const darts = [];
  for (let i = 0; i < MAX_DARTS; i++) darts.push(makeDart());
  let dartCursor = 0;
  function setColour(d, colour, flight) {
    const look = (colour || '#ffffff') + '|' + (flight || '');
    if (d.look === look) return;
    d.look = look;
    const tex = flightTexture(flight, colour || '#ffffff');
    d.flightMat.map = tex;
    d.flightMat.color.set(tex ? '#ffffff' : (colour || '#ffffff'));
    d.flightMat.needsUpdate = true;
  }

  /* Sisal dust. */
  const DUST = 64;
  const dustPos = new Float32Array(DUST * 3).fill(-99999);
  const dustCol = new Float32Array(DUST * 3);
  const dustGeo = new BufferGeometry();
  dustGeo.setAttribute('position', new BufferAttribute(dustPos, 3));
  dustGeo.setAttribute('color', new BufferAttribute(dustCol, 3));
  const dustPts = new Points(dustGeo, new PointsMaterial({ size: 2.4, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false }));
  dustPts.frustumCulled = false;
  scene.add(dustPts);
  const dust = [];
  for (let i = 0; i < DUST; i++) dust.push({ life: 0, p: new Vector3(), v: new Vector3() });
  const cLight = new Color('#d9c79c'), cDark = new Color('#8a7a58');

  /* ---------- state ---------- */
  const finalDir = new Map();           // dart key -> direction it flew in (so it sticks at that angle)
  const finalRoll = new Map();          // dart key -> how far the flights had spun
  const impactAt = new Map();           // dart key -> time it hit (for the wobble)
  const falling = [];                   // {d, p, v, spin, start}
  let area = { x: 0, y: 0, w: 1, h: 1 };
  let shown = false;
  let quality = 'high';

  const basePos = new Vector3(), baseLook = new Vector3();
  let baseReady = false;
  const overlay = { w: 0, pos: new Vector3(), look: new Vector3(), landedAt: 0, hold: 0, fov: FOV };

  /* ---------- textures ---------- */
  function refreshBoard() {
    const s = (maxTex - 8) / (2 * B.SUR);
    paintBoard(boardCanvas, s, false);
    const f = (2 * B.SUR * s) / boardCanvas.width;
    boardTex.repeat.set(f, f);
    boardTex.offset.set((1 - f) / 2, (1 - f) / 2);
    boardTex.needsUpdate = true;
  }

  function imageTexture(img) {
    const t = new Texture(img);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = Math.min(4, caps.getMaxAnisotropy ? caps.getMaxAnisotropy() : 1);
    t.needsUpdate = true;
    return t;
  }
  function paintedWall() {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 576;
    const x = c.getContext('2d');
    x.fillStyle = '#2a170c'; x.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < c.width; i += 34) {
      x.fillStyle = (i / 34) % 2 ? 'rgba(90,52,28,.35)' : 'rgba(70,40,20,.35)';
      x.fillRect(i, 0, 34, c.height);
      x.fillStyle = 'rgba(0,0,0,.35)'; x.fillRect(i, 0, 2, c.height);
    }
    const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace; return t;
  }
  function refreshImages(IMG) {
    if (wallMat.map) wallMat.map.dispose();
    wallMat.map = IMG.background ? imageTexture(IMG.background) : paintedWall();
    wallMat.needsUpdate = true;
    if (IMG.cabinet) {
      if (cabMat.map) cabMat.map.dispose();
      cabMat.map = imageTexture(IMG.cabinet);
      cabMat.visible = true;
      cabMat.needsUpdate = true;
    }
  }

  /* ---------- sizing & quality ---------- */
  function applyQuality() {
    const dpr = window.devicePixelRatio || 1;
    renderer.setPixelRatio(quality === 'high' ? Math.min(dpr, 1.5) : Math.min(dpr, 1) * 0.85);
    const sh = quality === 'high';
    if (renderer.shadowMap.enabled !== sh) {
      renderer.shadowMap.enabled = sh;
      spot.castShadow = sh;
      scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.needsUpdate = true; }); });
    }
    renderer.setSize(Math.max(1, area.w), Math.max(1, area.h), false);
  }
  function setArea(a) {
    area = { x: a.x, y: a.y, w: Math.max(1, Math.round(a.w)), h: Math.max(1, Math.round(a.h)) };
    Object.assign(canvas.style, { left: area.x + 'px', top: area.y + 'px', width: area.w + 'px', height: area.h + 'px' });
    camera.aspect = area.w / area.h;
    camera.updateProjectionMatrix();
    applyQuality();
  }

  /* ---------- camera ---------- */
  function fitDistance() {
    const halfV = Math.tan(FOV * Math.PI / 360);
    const R = B.SUR * 1.12;
    return Math.max(R / halfV, R / (halfV * camera.aspect));
  }
  const tmpA = new Vector3(), tmpB = new Vector3(), tmpC = new Vector3();

  function desiredBase(st, now) {
    const d = fitDistance();
    const a = st.aimFocus;
    const look = tmpA.set(a ? a.x * 0.14 : 0, a ? a.y * 0.14 : 0, 0);
    const k = a ? 0.93 : 1;
    const drift = Math.sin(now / 6500) * d * 0.012;
    const pos = tmpB.set(look.x + Math.sin(BROADCAST_YAW) * d * k + drift, look.y + d * 0.05 * k, Math.cos(BROADCAST_YAW) * d * k);
    return { pos, look };
  }

  /* ---------- flight ---------- */
  function prepareFlight(fl, info = {}) {
    const r = Math.hypot(fl.x, fl.y);
    const P0 = new Vector3(HAND.x + (fl.aimX || 0) * 0.25, HAND.y, HAND.z);
    let P1;
    if (!fl.reached) P1 = new Vector3(fl.x, Math.max(fl.y, -B.SUR - 70), 60);
    else P1 = new Vector3(fl.x, fl.y, r > B.SUR ? -24 : 0);
    fl.v3 = { P0, P1, h: 150 + (fl.arc || 40) * 2.2, slowmo: !!info.slowmo, roll: hash(fl.x, fl.y) * 6 };
  }
  // Real time (0..1 of the server's flight duration) -> how far along the path the dart is.
  // Slow-mo is a speed ramp: the first 70% of the path is covered in 40% of the time,
  // the last 30% in the remaining 60%. Total time is unchanged, so the server stays in sync.
  function progress(fl, now) {
    const r = clamp((now - fl.start) / fl.dur, 0, 1);
    if (!fl.v3 || !fl.v3.slowmo) return r;
    return r < 0.4 ? (r / 0.4) * 0.7 : 0.7 + ((r - 0.4) / 0.6) * 0.3;
  }
  function pathAt(v3, t, out) {
    out.lerpVectors(v3.P0, v3.P1, t);
    out.y += v3.h * 4 * t * (1 - t);
    return out;
  }
  function dirAt(v3, t, out) {
    out.subVectors(v3.P1, v3.P0);
    out.y += v3.h * 4 * (1 - 2 * t);
    return out.normalize();
  }
  function flightDone(fl, now) { return now - fl.start >= fl.dur; }

  function nextDart() {
    // Pool layout: 0-3 stuck in the board, 4-6 falling, 7 in the air.
    return darts[MAX_DARTS - 2 - (dartCursor++ % 3)];
  }

  function land(fl, now) {
    if (!fl.v3) prepareFlight(fl);
    const v3 = fl.v3;
    const key = keyOf(fl.x, fl.y);
    const dir = dirAt(v3, 1, new Vector3());
    finalDir.set(key, dir);
    finalRoll.set(key, v3.roll + 13);
    impactAt.set(key, now);
    const r = Math.hypot(fl.x, fl.y);
    const stuck = fl.reached && !fl.bounceOut && r <= B.SUR + 6;
    if (stuck && r <= B.DO) {
      let n = 0;
      for (const p of dust) {
        if (p.life > 0) continue;
        const a = Math.random() * Math.PI * 2, sp = 80 + Math.random() * 220;
        p.p.set(fl.x, fl.y, 1.5);
        p.v.set(Math.cos(a) * sp, Math.sin(a) * sp + 120, 120 + Math.random() * 260);
        p.life = 0.45 + Math.random() * 0.2;
        const c = Math.random() < 0.5 ? cLight : cDark;
        const i = dust.indexOf(p);
        dustCol[i * 3] = c.r; dustCol[i * 3 + 1] = c.g; dustCol[i * 3 + 2] = c.b;
        if (++n >= 16) break;
      }
      dustGeo.attributes.color.needsUpdate = true;
    }
    if (!stuck) {
      const d = nextDart();
      setColour(d, fl.colour, fl.flight);
      falling.push({
        d, start: now,
        p: v3.P1.clone(),
        v: new Vector3((Math.random() - 0.5) * 500, fl.bounceOut ? 250 : 0, fl.bounceOut ? 420 : 150),
        dir: dir.clone(),
        spin: (Math.random() - 0.5) * 14
      });
    }
    overlay.landedAt = now;
    overlay.hold = v3.slowmo ? 1150 : 430;
  }

  /* ---------- per-frame drawing ---------- */
  function placeStuck(d, x, y, colour, alpha, now, flight) {
    const key = keyOf(x, y);
    let dir = finalDir.get(key);
    if (!dir) {
      const h = hash(x, y);
      dir = new Vector3((h - 0.5) * 0.14, -0.16 - h * 0.1, -1).normalize();
      finalDir.set(key, dir);
    }
    setColour(d, colour, flight);
    const g = d.group;
    const pulled = 1 - alpha;                                 // collecting: darts come out of the board
    g.position.set(x, y, 0).addScaledVector(dir, 6 - pulled * 170);
    tmpC.copy(g.position).add(dir);
    g.lookAt(tmpC);
    g.rotateZ(finalRoll.get(key) || hash(y, x) * 6);
    const hit = impactAt.get(key);
    if (hit) {
      const age = now - hit;
      if (age < 420) g.rotateX(Math.sin(age * 0.065) * 0.055 * Math.exp(-age / 130));
    }
    g.scale.setScalar(1 - pulled * 0.25);
    g.visible = alpha > 0.02;
  }

  let lastNow = 0;
  const perf = { frames: 0, sum: 0, warm: 0 };
  function watchPerformance(dt) {
    if (document.visibilityState !== 'visible' || dt > 250) return;
    if (perf.warm < 60) { perf.warm++; return; }
    perf.frames++; perf.sum += dt;
    if (perf.frames < 90) return;
    const avg = perf.sum / perf.frames;
    perf.frames = 0; perf.sum = 0;
    if (avg <= 40) return;                        // 25 frames a second or better is fine
    if (quality === 'high') { quality = 'low'; applyQuality(); perf.warm = 0; }
    else if (!failed) { failed = true; onFail('slow'); }
  }

  function render(now, st) {
    if (!shown || failed) return;
    const dt = lastNow ? now - lastNow : 16;
    lastNow = now;
    watchPerformance(dt);
    const sdt = Math.min(0.05, dt / 1000);

    // Darts in the board
    let used = 0;
    for (const s of st.darts) {
      if (used >= MAX_DARTS - 4) break;
      placeStuck(darts[used++], s.x, s.y, s.colour, s.alpha, now, s.flight);
    }
    for (let i = used; i < MAX_DARTS - 4; i++) darts[i].group.visible = false;

    // Dart in the air
    const fl = st.flying;
    const flyDart = darts[MAX_DARTS - 1];
    let flyT = 0;
    if (fl) {
      if (!fl.v3) prepareFlight(fl);
      flyT = progress(fl, now);
      setColour(flyDart, fl.colour, fl.flight);
      const g = flyDart.group;
      pathAt(fl.v3, flyT, g.position);
      dirAt(fl.v3, flyT, tmpC);
      tmpA.copy(g.position).add(tmpC);
      g.lookAt(tmpA);
      g.rotateZ(fl.v3.roll + flyT * 13);
      g.rotateY(Math.sin(flyT * 22) * (fl.wobble || 0) * 0.07);
      g.scale.setScalar(1);
      g.visible = true;
    } else if (!falling.some(f => f.d === flyDart)) {
      flyDart.group.visible = false;
    }

    // Falling darts (bounce-outs, short throws, wall hits)
    for (let i = falling.length - 1; i >= 0; i--) {
      const f = falling[i];
      const age = (now - f.start) / 1000;
      if (age > 1.3 || f.p.y < -1900) { f.d.group.visible = false; falling.splice(i, 1); continue; }
      f.v.y -= 9800 * sdt;
      f.p.addScaledVector(f.v, sdt);
      const g = f.d.group;
      g.position.copy(f.p);
      tmpA.copy(f.p).add(f.dir);
      g.lookAt(tmpA);
      g.rotateX(age * f.spin);
      g.visible = true;
    }

    // Dust
    let anyDust = false;
    for (let i = 0; i < DUST; i++) {
      const p = dust[i];
      if (p.life <= 0) { dustPos[i * 3 + 2] = -99999; continue; }
      p.life -= sdt; anyDust = true;
      p.v.y -= 1600 * sdt;
      p.p.addScaledVector(p.v, sdt);
      dustPos[i * 3] = p.p.x; dustPos[i * 3 + 1] = p.p.y; dustPos[i * 3 + 2] = p.p.z;
    }
    if (anyDust || dustPts.userData.wasDust) dustGeo.attributes.position.needsUpdate = true;
    dustPts.userData.wasDust = anyDust;

    // Crosshair
    if (st.aim && !fl) {
      cross.visible = true;
      cross.position.x = st.aim.x; cross.position.y = st.aim.y;
      cross.scale.setScalar(1 + Math.sin(now / 180) * 0.04);
      crossColourMat.color.set(st.aim.colour);
      const o = st.aim.stale ? 0.35 : 1;
      crossColourMat.opacity = o; crossWhiteMat.opacity = o; crossDarkMat.opacity = 0.7 * o;
    } else cross.visible = false;

    // Round the Clock highlight
    const ck = st.clock ? (st.clock.bull ? 'bull' : 'seg' + st.clock.index) : '';
    if (ck !== clockKey) {
      clockKey = ck;
      clockMesh.geometry.dispose();
      if (!st.clock) clockMesh.geometry = new BufferGeometry();
      else if (st.clock.bull) clockMesh.geometry = new CircleGeometry(B.OB, 48);
      else {
        const mid = Math.PI / 2 - st.clock.index * Math.PI / 10;   // number 0 (the 20) is straight up, going clockwise
        clockMesh.geometry = new RingGeometry(B.OB, B.DO, 24, 1, mid - Math.PI / 20, Math.PI / 10);
      }
    }
    clockMesh.visible = !!st.clock && !fl;
    clockMat.opacity = 0.2 + Math.sin(now / 260) * 0.08;

    // Camera: smoothed broadcast view, with the dart-cam blended over it.
    const want = desiredBase(st, now);
    if (!baseReady) { basePos.copy(want.pos); baseLook.copy(want.look); baseReady = true; }
    const k = 1 - Math.exp(-sdt * 3.5);
    basePos.lerp(want.pos, k); baseLook.lerp(want.look, k);

    let fov = FOV;
    if (fl && st.dartCam) {
      const v3 = fl.v3, L = v3.P1;
      const p = pathAt(v3, flyT, tmpA);
      const chasePos = tmpB.copy(p).add(tmpC.set(70, 45, 260));
      const chaseLook = p.clone().lerp(L, 0.25 + 0.5 * smooth(0.1, 0.7, flyT));
      const close = v3.slowmo ? [130, 75, 290] : [170, 90, 360];
      const closePos = new Vector3(L.x + close[0], L.y + close[1], L.z + close[2]);
      const closeLook = new Vector3(L.x, L.y + 14, L.z + 62);
      const u = smooth(0.55, 1, flyT);
      overlay.pos.lerpVectors(chasePos, closePos, u);
      overlay.look.lerpVectors(chaseLook, closeLook, u);
      overlay.w = 1;
      overlay.landedAt = 0;
      if (v3.slowmo) fov = FOV - 6 * smooth(0.6, 0.95, flyT);
      overlay.fov = fov;
    } else if (overlay.w > 0) {
      fov = overlay.fov;
      const held = overlay.landedAt && now - overlay.landedAt < overlay.hold;
      // Leave the close-up early if the next player is already aiming.
      const early = st.aimFocus && overlay.landedAt && now - overlay.landedAt > 380;
      if (!held || early) {
        overlay.w *= Math.exp(-sdt * 4.2);
        if (overlay.w < 0.002) overlay.w = 0;
      }
      fov = FOV + (overlay.fov - FOV) * overlay.w;
    }

    camera.position.lerpVectors(basePos, overlay.pos, overlay.w);
    const look = tmpC.lerpVectors(baseLook, overlay.look, overlay.w);
    if (st.shake > 0) {
      const s = st.shake * 1.6;
      camera.position.x += (Math.random() - 0.5) * s;
      camera.position.y += (Math.random() - 0.5) * s;
    }
    camera.lookAt(look);
    if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }

    renderer.render(scene, camera);
  }

  function show(on) {
    shown = !!on && !failed;
    canvas.style.display = shown ? 'block' : 'none';
    perf.frames = 0; perf.sum = 0; perf.warm = 0; lastNow = 0;
  }

  return {
    ok: true, canvas,
    get quality() { return quality; },
    show, setArea, refreshBoard, refreshImages, prepareFlight, flightDone, land, render
  };
}
