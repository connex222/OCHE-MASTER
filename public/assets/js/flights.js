/*
 * OCHE flight designs. One file shared by the phone (picker previews), the TV
 * 2D view and the TV 3D view, so a design looks the same everywhere.
 *
 * Every design is painted by code (no image files). Most use the player's own
 * colour, so each player's darts stay easy to tell apart on the TV.
 *
 * Canvas layout used by paint(): the full flat flight (both halves side by side).
 *   x: 0 = left edge, w/2 = the spine, w = right edge
 *   y: 0 = TAIL (wide end), h = FRONT (where it meets the shaft)
 *
 * Works in the browser (window.OcheFlights) and in Node (require) so the server
 * can check that a chosen design really exists.
 */
(function (root) {
  'use strict';

  const LIST = [
    { id: 'classic', name: 'Classic' },
    { id: 'stripes', name: 'Racing Stripes' },
    { id: 'chequer', name: 'Chequered Flag' },
    { id: 'union', name: 'Union Jack' },
    { id: 'flames', name: 'Flames' },
    { id: 'lightning', name: 'Lightning' },
    { id: 'stars', name: 'Starlight' },
    { id: 'polka', name: 'Polka Dots' },
    { id: 'target', name: 'Bullseye' },
    { id: 'harlequin', name: 'Harlequin' },
    { id: 'zebra', name: 'Zebra' },
    { id: 'tiger', name: 'Tiger' },
    { id: 'leopard', name: 'Leopard' },
    { id: 'carbon', name: 'Carbon Fibre' },
    { id: 'camo', name: 'Camo' },
    { id: 'tartan', name: 'Tartan' },
    { id: 'hearts', name: 'Hearts' },
    { id: 'rose', name: 'Red Rose' },
    { id: 'crown', name: 'Crown' },
    { id: 'fade', name: 'Midnight Fade' },
    { id: 'waves', name: 'Waves' },
    { id: 'honeycomb', name: 'Honeycomb' },
    { id: 'sunburst', name: 'Sunburst' },
    { id: 'galaxy', name: 'Galaxy' },
    { id: 'neon', name: 'Neon Grid' }
  ];
  const IDS = LIST.map(d => d.id);
  const DEFAULT = 'classic';
  const valid = id => typeof id === 'string' && IDS.includes(id);

  /* ---------- helpers ---------- */
  function rgb(hex) {
    const h = String(hex || '#ffffff').replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h.slice(0, 6), 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  // amt > 0 mixes towards white, amt < 0 towards black.
  function shade(hex, amt) {
    const t = amt < 0 ? 0 : 255, p = Math.abs(amt);
    return 'rgb(' + rgb(hex).map(v => Math.round(v + (t - v) * p)).join(',') + ')';
  }
  function rng(seed) {
    let a = 0;
    for (let i = 0; i < seed.length; i++) a = (a * 31 + seed.charCodeAt(i)) | 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function star(x, cx, cy, r, points = 5, inner = 0.45) {
    x.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const rr = i % 2 ? r * inner : r, a = -Math.PI / 2 + i * Math.PI / points;
      x.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    }
    x.closePath();
  }
  function heart(x, cx, cy, s) {
    x.beginPath();
    x.moveTo(cx, cy + s * 0.35);
    x.bezierCurveTo(cx - s * 0.9, cy - s * 0.25, cx - s * 0.35, cy - s * 0.95, cx, cy - s * 0.4);
    x.bezierCurveTo(cx + s * 0.35, cy - s * 0.95, cx + s * 0.9, cy - s * 0.25, cx, cy + s * 0.35);
    x.closePath();
  }
  function hex6(x, cx, cy, r) {
    x.beginPath();
    for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + i * Math.PI / 3; x.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
    x.closePath();
  }

  /* ---------- the 25 designs ---------- */
  const PAINT = {
    classic(x, w, h, C) {
      const g = x.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, shade(C, 0.25)); g.addColorStop(1, shade(C, -0.25));
      x.fillStyle = g; x.fillRect(0, 0, w, h);
      x.fillStyle = '#fff'; x.fillRect(0, h * 0.18, w, h * 0.05);
      x.fillStyle = shade(C, -0.55); x.fillRect(0, h * 0.24, w, h * 0.02);
    },
    stripes(x, w, h, C) {
      x.fillStyle = C; x.fillRect(0, 0, w, h);
      x.save(); x.translate(w / 2, h / 2); x.rotate(-Math.PI / 4);
      const s = Math.max(w, h) * 1.5, band = w / 7;
      for (let i = -s; i < s; i += band * 2.2) { x.fillStyle = '#fff'; x.fillRect(i, -s, band, s * 2); x.fillStyle = '#111'; x.fillRect(i + band, -s, band * 0.25, s * 2); }
      x.restore();
    },
    chequer(x, w, h, C) {
      const n = 8, s = w / n;
      for (let i = 0; i < n; i++) for (let j = 0; j * s < h; j++) { x.fillStyle = (i + j) % 2 ? '#111' : '#f4f4f4'; x.fillRect(i * s, j * s, s + 1, s + 1); }
      x.fillStyle = C; x.fillRect(0, h * 0.82, w, h * 0.18);
    },
    union(x, w, h) {
      x.fillStyle = '#012169'; x.fillRect(0, 0, w, h);
      const d = Math.hypot(w, h);
      x.save(); x.translate(w / 2, h / 2);
      for (const a of [Math.atan2(h, w), -Math.atan2(h, w)]) {
        x.save(); x.rotate(a);
        x.fillStyle = '#fff'; x.fillRect(-d, -h * 0.1, d * 2, h * 0.2);
        x.fillStyle = '#C8102E'; x.fillRect(-d, -h * 0.035, d * 2, h * 0.07);
        x.restore();
      }
      x.fillStyle = '#fff'; x.fillRect(-w * 0.13, -h, w * 0.26, h * 2); x.fillRect(-w, -h * 0.1, w * 2, h * 0.2);
      x.fillStyle = '#C8102E'; x.fillRect(-w * 0.075, -h, w * 0.15, h * 2); x.fillRect(-w, -h * 0.06, w * 2, h * 0.12);
      x.restore();
    },
    flames(x, w, h, C) {
      x.fillStyle = '#121212'; x.fillRect(0, 0, w, h);
      const r = rng('flames');
      for (let i = 0; i < 9; i++) {
        const cx = (i / 8) * w, top = h * (0.1 + r() * 0.35), half = w * (0.07 + r() * 0.06), lean = (r() - 0.5) * w * 0.12;
        const g = x.createLinearGradient(0, h, 0, top);
        g.addColorStop(0, '#fff3b0'); g.addColorStop(0.35, '#ffd23f'); g.addColorStop(0.7, C); g.addColorStop(1, shade(C, -0.4));
        x.fillStyle = g;
        x.beginPath(); x.moveTo(cx - half, h);
        x.quadraticCurveTo(cx - half * 1.4 + lean, (h + top) / 2, cx + lean, top);
        x.quadraticCurveTo(cx + half * 0.6 + lean, (h + top) / 2, cx + half, h);
        x.fill();
      }
    },
    lightning(x, w, h, C) {
      const g = x.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, shade(C, -0.6)); g.addColorStop(1, C);
      x.fillStyle = g; x.fillRect(0, 0, w, h);
      const pts = [[0.62, 0.02], [0.38, 0.45], [0.52, 0.45], [0.34, 0.98], [0.7, 0.38], [0.54, 0.38], [0.72, 0.02]];
      x.beginPath(); pts.forEach(([u, v], i) => (i ? x.lineTo : x.moveTo).call(x, u * w, v * h)); x.closePath();
      x.fillStyle = '#fff7c2'; x.fill();
      x.lineWidth = w * 0.02; x.strokeStyle = '#ffcf26'; x.stroke();
    },
    stars(x, w, h, C) {
      x.fillStyle = shade(C, -0.35); x.fillRect(0, 0, w, h);
      const r = rng('stars');
      for (let i = 0; i < 16; i++) { star(x, r() * w, r() * h, w * (0.03 + r() * 0.05)); x.fillStyle = i % 4 ? '#fff' : '#ffd23f'; x.fill(); }
    },
    polka(x, w, h, C) {
      x.fillStyle = C; x.fillRect(0, 0, w, h);
      x.fillStyle = '#fff';
      const s = w / 6;
      for (let j = 0, row = 0; j < h + s; j += s * 0.87, row++) for (let i = (row % 2) * s / 2; i < w + s; i += s) { x.beginPath(); x.arc(i, j, s * 0.24, 0, Math.PI * 2); x.fill(); }
    },
    target(x, w, h, C) {
      x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
      const cx = w / 2, cy = h * 0.42, step = w * 0.08;
      for (let r = Math.hypot(w, h), i = 0; r > 0; r -= step, i++) { x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fillStyle = i % 2 ? '#fff' : C; x.fill(); }
      x.beginPath(); x.arc(cx, cy, step * 0.6, 0, Math.PI * 2); x.fillStyle = '#C8202F'; x.fill();
    },
    harlequin(x, w, h, C) {
      x.fillStyle = '#121212'; x.fillRect(0, 0, w, h);
      const dw = w / 4, dh = dw * 1.5;
      for (let row = 0; row * dh / 2 < h + dh; row++) for (let i = 0; i <= 4; i++) {
        const cx = i * dw + (row % 2) * dw / 2, cy = row * dh / 2;
        x.beginPath(); x.moveTo(cx, cy - dh / 2); x.lineTo(cx + dw / 2, cy); x.lineTo(cx, cy + dh / 2); x.lineTo(cx - dw / 2, cy); x.closePath();
        x.fillStyle = (row + i) % 2 ? C : shade(C, 0.5); x.fill();
      }
    },
    zebra(x, w, h) {
      x.fillStyle = '#f6f6f2'; x.fillRect(0, 0, w, h);
      x.fillStyle = '#111';
      for (let j = 0; j < 11; j++) {
        const y0 = (j + 0.2) * h / 11, th = h / 22 * (0.7 + (j % 3) * 0.3);
        x.beginPath(); x.moveTo(0, y0);
        for (let u = 0; u <= 1.001; u += 0.05) x.lineTo(u * w, y0 + Math.sin(u * 9 + j) * h * 0.025);
        for (let u = 1; u >= -0.001; u -= 0.05) x.lineTo(u * w, y0 + th + Math.sin(u * 7 + j * 2) * h * 0.02);
        x.closePath(); x.fill();
      }
    },
    tiger(x, w, h) {
      const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#f7a531'); g.addColorStop(1, '#d9640f');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
      x.fillStyle = '#141008';
      const r = rng('tiger');
      for (let j = 0; j < 9; j++) {
        const y0 = (j + 0.4) * h / 9;
        for (const side of [0, 1]) {
          const len = w * (0.22 + r() * 0.2), x0 = side ? w : 0, dir = side ? -1 : 1;
          x.beginPath(); x.moveTo(x0, y0 - h * 0.025);
          x.quadraticCurveTo(x0 + dir * len * 0.6, y0 - h * 0.04, x0 + dir * len, y0 + h * 0.01);
          x.quadraticCurveTo(x0 + dir * len * 0.6, y0 + h * 0.01, x0, y0 + h * 0.03);
          x.fill();
        }
      }
    },
    leopard(x, w, h) {
      x.fillStyle = '#e2b464'; x.fillRect(0, 0, w, h);
      const r = rng('leopard');
      for (let i = 0; i < 26; i++) {
        const cx = r() * w, cy = r() * h, s = w * (0.04 + r() * 0.03);
        x.fillStyle = '#9a5a1e'; x.beginPath(); x.ellipse(cx, cy, s, s * 0.8, r() * 3, 0, Math.PI * 2); x.fill();
        x.strokeStyle = '#2a1608'; x.lineWidth = s * 0.45;
        x.beginPath(); x.arc(cx, cy, s * 1.05, r() * 6, r() * 6 + 4.3); x.stroke();
      }
    },
    carbon(x, w, h, C) {
      x.fillStyle = '#141414'; x.fillRect(0, 0, w, h);
      const s = w / 14;
      for (let i = 0; i * s < w + s; i++) for (let j = 0; j * s < h + s; j++) {
        const g = x.createLinearGradient(i * s, j * s, (i + 1) * s, (j + 1) * s);
        const hi = (i + j) % 2;
        g.addColorStop(0, hi ? '#3a3a3a' : '#1c1c1c'); g.addColorStop(1, hi ? '#1a1a1a' : '#2c2c2c');
        x.fillStyle = g; x.fillRect(i * s, j * s, s - 1, s - 1);
      }
      x.fillStyle = C; x.fillRect(0, h * 0.84, w, h * 0.06);
    },
    camo(x, w, h, C) {
      x.fillStyle = shade(C, -0.55); x.fillRect(0, 0, w, h);
      const r = rng('camo'), cols = [shade(C, -0.25), '#3d3a26', shade(C, 0.2), '#1d1d14'];
      for (let i = 0; i < 34; i++) {
        x.fillStyle = cols[i % 4];
        const cx = r() * w, cy = r() * h, s = w * (0.08 + r() * 0.1);
        x.beginPath();
        for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2, rr = s * (0.6 + r() * 0.6); x.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr * 0.7); }
        x.closePath(); x.fill();
      }
    },
    tartan(x, w, h, C) {
      x.fillStyle = C; x.fillRect(0, 0, w, h);
      const s = w / 3;
      x.fillStyle = 'rgba(10,20,15,.45)';
      for (let i = 0; i < w + s; i += s) x.fillRect(i, 0, s * 0.4, h);
      for (let j = 0; j < h + s; j += s) x.fillRect(0, j, w, s * 0.4);
      x.fillStyle = 'rgba(255,255,255,.7)';
      for (let i = s * 0.7; i < w + s; i += s) x.fillRect(i, 0, s * 0.04, h);
      for (let j = s * 0.7; j < h + s; j += s) x.fillRect(0, j, w, s * 0.04);
      x.fillStyle = 'rgba(255,215,60,.55)';
      for (let i = s * 0.18; i < w + s; i += s) x.fillRect(i, 0, s * 0.03, h);
    },
    hearts(x, w, h, C) {
      x.fillStyle = shade(C, 0.75); x.fillRect(0, 0, w, h);
      const s = w / 5;
      for (let j = 0, row = 0; j < h + s; j += s * 0.9, row++) for (let i = (row % 2) * s / 2; i < w + s; i += s) {
        heart(x, i, j, s * 0.42); x.fillStyle = (row + Math.round(i / s)) % 3 ? C : '#C8202F'; x.fill();
      }
    },
    rose(x, w, h) {
      x.fillStyle = '#f7f3ea'; x.fillRect(0, 0, w, h);
      const cx = w / 2, cy = h * 0.42, R = w * 0.3;
      x.fillStyle = '#2f7d32';
      for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + Math.PI / 5 + i * Math.PI * 2 / 5; x.beginPath(); x.ellipse(cx + Math.cos(a) * R * 0.95, cy + Math.sin(a) * R * 0.95, R * 0.28, R * 0.1, a, 0, Math.PI * 2); x.fill(); }
      for (const [rr, col] of [[1, '#C8102E'], [0.62, '#a50c25'], [0.3, '#ffd23f']]) {
        x.fillStyle = col;
        for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * Math.PI * 2 / 5; x.beginPath(); x.arc(cx + Math.cos(a) * R * rr * 0.45, cy + Math.sin(a) * R * rr * 0.45, R * rr * 0.55, 0, Math.PI * 2); x.fill(); }
      }
      x.fillStyle = '#C8102E'; x.fillRect(0, h * 0.86, w, h * 0.05);
    },
    crown(x, w, h, C) {
      const g = x.createRadialGradient(w / 2, h * 0.4, 0, w / 2, h * 0.4, w);
      g.addColorStop(0, shade(C, 0.15)); g.addColorStop(1, shade(C, -0.5));
      x.fillStyle = g; x.fillRect(0, 0, w, h);
      const cx = w / 2, cy = h * 0.45, s = w * 0.32;
      const gold = x.createLinearGradient(0, cy - s, 0, cy + s * 0.5);
      gold.addColorStop(0, '#fff1a8'); gold.addColorStop(0.5, '#e2b33c'); gold.addColorStop(1, '#a47414');
      x.fillStyle = gold;
      x.beginPath(); x.moveTo(cx - s, cy + s * 0.35); x.lineTo(cx - s, cy - s * 0.35); x.lineTo(cx - s * 0.5, cy);
      x.lineTo(cx, cy - s * 0.7); x.lineTo(cx + s * 0.5, cy); x.lineTo(cx + s, cy - s * 0.35); x.lineTo(cx + s, cy + s * 0.35); x.closePath(); x.fill();
      x.fillRect(cx - s, cy + s * 0.42, s * 2, s * 0.16);
      for (const u of [-1, 0, 1]) { x.beginPath(); x.arc(cx + u * s, cy - (u ? s * 0.42 : s * 0.78), s * 0.1, 0, Math.PI * 2); x.fill(); }
      x.fillStyle = '#C8202F'; x.beginPath(); x.arc(cx, cy + s * 0.12, s * 0.12, 0, Math.PI * 2); x.fill();
    },
    fade(x, w, h, C) {
      const g = x.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, shade(C, 0.2)); g.addColorStop(0.55, C); g.addColorStop(1, '#050505');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
      const s = x.createLinearGradient(0, 0, w, 0);
      s.addColorStop(0, 'rgba(255,255,255,0)'); s.addColorStop(0.5, 'rgba(255,255,255,.25)'); s.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = s; x.fillRect(0, 0, w, h);
    },
    waves(x, w, h, C) {
      x.fillStyle = shade(C, -0.5); x.fillRect(0, 0, w, h);
      for (let j = 0; j < 9; j++) {
        x.fillStyle = j % 2 ? shade(C, 0.45) : C;
        const y0 = j * h / 8;
        x.beginPath(); x.moveTo(0, h + 10);
        for (let u = 0; u <= 1.001; u += 0.04) x.lineTo(u * w, y0 + Math.sin(u * Math.PI * 3 + j) * h * 0.03);
        x.lineTo(w, h + 10); x.closePath(); x.fill();
      }
    },
    honeycomb(x, w, h, C) {
      x.fillStyle = '#111'; x.fillRect(0, 0, w, h);
      const r = w / 9, dx = r * Math.sqrt(3), dy = r * 1.5;
      x.lineWidth = r * 0.22;
      for (let row = 0; row * dy < h + r; row++) for (let i = 0; i * dx < w + dx; i++) {
        hex6(x, i * dx + (row % 2) * dx / 2, row * dy, r * 0.9);
        x.fillStyle = (row * 7 + i * 3) % 5 ? 'rgba(0,0,0,0)' : shade(C, -0.3); x.fill();
        x.strokeStyle = C; x.stroke();
      }
    },
    sunburst(x, w, h, C) {
      x.fillStyle = C; x.fillRect(0, 0, w, h);
      const cx = w / 2, cy = h * 1.02, n = 18, R = Math.hypot(w, h) * 1.2;
      x.fillStyle = shade(C, 0.5);
      for (let i = 0; i < n; i += 2) {
        const a0 = Math.PI + i * Math.PI / n, a1 = a0 + Math.PI / n;
        x.beginPath(); x.moveTo(cx, cy); x.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R); x.lineTo(cx + Math.cos(a1) * R, cy + Math.sin(a1) * R); x.closePath(); x.fill();
      }
      x.fillStyle = '#ffd23f'; x.beginPath(); x.arc(cx, cy, w * 0.22, 0, Math.PI * 2); x.fill();
    },
    galaxy(x, w, h, C) {
      x.fillStyle = '#06040f'; x.fillRect(0, 0, w, h);
      const r = rng('galaxy');
      for (const [px, py, s, col] of [[0.35, 0.3, 0.6, C], [0.7, 0.6, 0.5, '#6b3cff'], [0.45, 0.75, 0.4, '#ff3fa4']]) {
        const g = x.createRadialGradient(px * w, py * h, 0, px * w, py * h, s * w);
        const [cr, cg, cb] = col.startsWith('#') ? rgb(col) : [255, 255, 255];
        g.addColorStop(0, 'rgba(' + cr + ',' + cg + ',' + cb + ',.65)'); g.addColorStop(1, 'rgba(' + cr + ',' + cg + ',' + cb + ',0)');
        x.fillStyle = g; x.fillRect(0, 0, w, h);
      }
      for (let i = 0; i < 70; i++) { x.fillStyle = 'rgba(255,255,255,' + (0.4 + r() * 0.6) + ')'; x.fillRect(r() * w, r() * h, w * 0.008 + r() * w * 0.01, w * 0.008 + r() * w * 0.01); }
      star(x, w * 0.66, h * 0.26, w * 0.05, 4, 0.25); x.fillStyle = '#fff'; x.fill();
    },
    neon(x, w, h, C) {
      x.fillStyle = '#050507'; x.fillRect(0, 0, w, h);
      x.save();
      x.shadowColor = C; x.shadowBlur = w * 0.05;
      x.strokeStyle = C; x.lineWidth = w * 0.018;
      const s = w / 6;
      for (let i = 0; i <= w; i += s) { x.beginPath(); x.moveTo(i, 0); x.lineTo(w / 2 + (i - w / 2) * 0.4, h); x.stroke(); }
      for (let j = h * 0.1, k = 1; j < h; j += h * 0.09 * k, k *= 1.12) { x.beginPath(); x.moveTo(0, j); x.lineTo(w, j); x.stroke(); }
      x.strokeStyle = '#fff'; x.lineWidth = w * 0.01; x.shadowBlur = w * 0.03;
      x.beginPath(); x.moveTo(0, h * 0.3); x.lineTo(w, h * 0.3); x.stroke();
      x.restore();
    }
  };

  /** Paint design `id` in `colour` over the rectangle (0, 0, w, h) of a 2D context. */
  function paint(ctx, w, h, id, colour) {
    const f = PAINT[valid(id) ? id : DEFAULT];
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    f(ctx, w, h, colour || '#ffffff');
    ctx.restore();
  }

  /*
   * The outline of a standard-shape flight laid flat (both halves), in the
   * same canvas layout as paint(). Points are [across from spine 0..1, along 0 = tail .. 1 = front].
   * The 3D dart uses exactly the same shape for each vane.
   */
  const OUTLINE = [[0.05, 1], [0.34, 0.97], [0.97, 0.49], [1, 0], [0.05, 0]];
  function outline(ctx, w, h) {
    ctx.beginPath();
    OUTLINE.forEach(([u, v], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, w / 2 + u * w / 2, v * h));
    for (let i = OUTLINE.length - 1; i >= 0; i--) { const [u, v] = OUTLINE[i]; ctx.lineTo(w / 2 - u * w / 2, v * h); }
    ctx.closePath();
  }

  /* Browser-only: cached canvases of a design (plain rectangle, or cut to flight shape). */
  const cache = new Map();
  function canvas(id, colour, w = 128, h = 144, shaped = false) {
    if (typeof document === 'undefined') return null;
    const key = [id, colour, w, h, shaped].join('|');
    if (cache.has(key)) return cache.get(key);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d');
    if (shaped) {
      outline(x, w, h); x.save(); x.clip();
      paint(x, w, h, id, colour);
      x.restore();
      outline(x, w, h);
      x.lineWidth = Math.max(1, w * 0.015); x.strokeStyle = 'rgba(0,0,0,.55)'; x.stroke();
      x.beginPath(); x.moveTo(w / 2, 0); x.lineTo(w / 2, h);
      x.lineWidth = Math.max(1, w * 0.02); x.strokeStyle = 'rgba(0,0,0,.35)'; x.stroke();
    } else paint(x, w, h, id, colour);
    if (cache.size > 400) cache.clear();
    cache.set(key, c);
    return c;
  }

  const api = { LIST, IDS, DEFAULT, valid, paint, outline, canvas, OUTLINE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OcheFlights = api;
})(typeof window !== 'undefined' ? window : this);
