/*
 * SmartLights effects library.
 *
 * Every effect is a small object:
 *   { id, name, category, params: [...schema], persistent?, draw(ctx, w, h, t, p, env) }
 *
 *  - ctx/w/h : a 2D canvas context and its drawing size in pixels
 *  - t       : effect time in seconds (already multiplied by speed)
 *  - p       : the effect's parameters (defaults already filled in)
 *  - env     : { dt, audio: {level, bands[16], beat}, state: {}, surface }
 *
 * `state` is a private object that lives as long as the effect is on a surface,
 * so effects can keep particles, buffers, etc. between frames.
 *
 * This file works both in the browser (window.SLEffects) and in Node (require).
 */
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.SLEffects = lib;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- param schema helpers ----------
  const P = {
    color: (key, label, def) => ({ key, label, type: 'color', default: def }),
    range: (key, label, min, max, step, def) => ({ key, label, type: 'range', min, max, step, default: def }),
    bool: (key, label, def) => ({ key, label, type: 'bool', default: def }),
    select: (key, label, options, def) => ({ key, label, type: 'select', options, default: def }),
    text: (key, label, def) => ({ key, label, type: 'text', default: def }),
    media: (key, label) => ({ key, label, type: 'media', default: '' }),
  };

  // ---------- small utilities ----------
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const fract = (x) => x - Math.floor(x);

  const rgbCache = new Map();
  function rgb(hex) {
    let c = rgbCache.get(hex);
    if (c) return c;
    let h = String(hex || '#000').replace('#', '');
    if (h.length === 3) h = h.split('').map((x) => x + x).join('');
    const n = parseInt(h.slice(0, 6), 16) || 0;
    c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    if (rgbCache.size > 500) rgbCache.clear();
    rgbCache.set(hex, c);
    return c;
  }
  const rgba = (hex, a) => {
    const c = rgb(hex);
    return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  };
  const mix = (h1, h2, t) => {
    const a = rgb(h1), b = rgb(h2);
    return `rgb(${lerp(a[0], b[0], t) | 0},${lerp(a[1], b[1], t) | 0},${lerp(a[2], b[2], t) | 0})`;
  };
  const hsl = (h, s, l, a = 1) => `hsla(${((h % 360) + 360) % 360},${s}%,${l}%,${a})`;

  // Deterministic pseudo random so patterns are stable between frames.
  function hash(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }
  function rng(seed) {
    let s = seed >>> 0 || 1;
    return () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }

  // Neon stroke: a wide soft pass + medium pass + crisp core. Much cheaper than shadowBlur.
  function neonStroke(ctx, color, width, glow) {
    if (glow > 0) {
      ctx.strokeStyle = rgba(color, 0.12 * glow);
      ctx.lineWidth = width * 5;
      ctx.stroke();
      ctx.strokeStyle = rgba(color, 0.3 * glow);
      ctx.lineWidth = width * 2.4;
      ctx.stroke();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  // Palettes used by several effects
  const PALETTES = {
    christmas: ['#ff2a2a', '#1fdc4a', '#ffd23f', '#ffffff', '#2a7bff'],
    classic: ['#ff3030', '#30ff50', '#3080ff', '#ffcc22', '#ff44cc'],
    warm: ['#ffcf7a', '#ffb347', '#ffe2a8', '#ffd38a'],
    icy: ['#bfe9ff', '#ffffff', '#6fc3ff', '#9fd8ff'],
    candy: ['#ff2244', '#ffffff', '#ff7799'],
    neon: ['#00f0ff', '#ff00e6', '#b4ff00', '#ffe600'],
    ocean: ['#001d4a', '#0066cc', '#00c2ff', '#a8f0ff'],
    lava: ['#200000', '#a00000', '#ff5a00', '#ffd000'],
    rainbow: ['#ff0000', '#ffa500', '#ffff00', '#00ff00', '#0080ff', '#8000ff'],
  };
  const paletteOptions = (keys) => keys.map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) }));

  function paletteColor(list, t) {
    const n = list.length;
    const x = fract(t) * n;
    const i = Math.floor(x);
    return mix(list[i % n], list[(i + 1) % n], x - i);
  }

  function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  // Fake spectrum when there's no sound, so audio effects still look alive.
  function audioBands(env, n, demo, t) {
    const a = env.audio;
    const live = a && a.level > 0.01;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      if (live) {
        const pos = (i / n) * (a.bands.length - 1);
        const k = Math.floor(pos);
        out[i] = lerp(a.bands[k] || 0, a.bands[Math.min(k + 1, a.bands.length - 1)] || 0, pos - k);
      } else if (demo) {
        const v = 0.5 + 0.5 * Math.sin(t * 3.1 + i * 0.7) * Math.sin(t * 1.3 + i * 0.31);
        out[i] = clamp(v * (1 - i / n * 0.5) + 0.15 * Math.sin(t * 9 + i * 2.1), 0, 1);
      } else out[i] = 0;
    }
    return out;
  }

  // =====================================================================
  //  EFFECTS
  // =====================================================================
  const list = [];
  const def = (e) => { list.push(e); return e; };

  // ---- Christmas string lights ----
  def({
    id: 'xmaslights', name: 'String Lights', category: 'Holiday',
    params: [
      P.range('rows', 'Strings', 1, 10, 1, 3),
      P.range('bulbs', 'Bulbs per string', 3, 40, 1, 12),
      P.select('palette', 'Colors', paletteOptions(['christmas', 'classic', 'warm', 'icy', 'candy', 'neon']), 'christmas'),
      P.range('size', 'Bulb size', 0.3, 3, 0.1, 1),
      P.range('sag', 'Droop', 0, 0.5, 0.01, 0.15),
      P.select('mode', 'Animation', [
        { value: 'twinkle', label: 'Twinkle' }, { value: 'chase', label: 'Chase' },
        { value: 'steady', label: 'Steady' }, { value: 'fade', label: 'Slow fade' },
      ], 'twinkle'),
      P.bool('wire', 'Show wire', true),
    ],
    draw(ctx, w, h, t, p) {
      const pal = PALETTES[p.palette] || PALETTES.christmas;
      const rows = Math.round(p.rows), n = Math.round(p.bulbs);
      const r = (Math.min(w / n, h / rows) * 0.22) * p.size;
      for (let j = 0; j < rows; j++) {
        const y0 = ((j + 0.35) / rows) * h;
        const sag = p.sag * (h / rows);
        const yAt = (x) => y0 + sag * (1 - Math.pow((2 * x) / w - 1, 2));
        if (p.wire) {
          ctx.beginPath();
          for (let x = 0; x <= w; x += w / 40) (x ? ctx.lineTo(x, yAt(x)) : ctx.moveTo(x, yAt(x)));
          ctx.strokeStyle = '#1d3a1d';
          ctx.lineWidth = Math.max(1, r * 0.18);
          ctx.stroke();
        }
        for (let i = 0; i < n; i++) {
          const x = ((i + 0.5) / n) * w;
          const y = yAt(x) + r * 1.1;
          const id = j * 97 + i;
          const color = pal[(i + j) % pal.length];
          let b;
          if (p.mode === 'chase') b = ((i + Math.floor(t * 4)) % 3 === 0) ? 1 : 0.18;
          else if (p.mode === 'steady') b = 1;
          else if (p.mode === 'fade') b = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 1.5 + (i % pal.length) * 2));
          else b = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(t * (1.5 + hash(id) * 3) + hash(id + 5) * TAU), 2);
          // glow
          const g = ctx.createRadialGradient(x, y, 0, x, y, r * 4);
          g.addColorStop(0, rgba(color, 0.55 * b));
          g.addColorStop(1, rgba(color, 0));
          ctx.fillStyle = g;
          ctx.fillRect(x - r * 4, y - r * 4, r * 8, r * 8);
          // socket
          ctx.fillStyle = '#1f2f1f';
          ctx.fillRect(x - r * 0.45, y - r * 1.45, r * 0.9, r * 0.6);
          // bulb
          ctx.beginPath();
          ctx.ellipse(x, y, r * 0.7, r, 0, 0, TAU);
          ctx.fillStyle = mix('#111111', color, 0.25 + 0.75 * b);
          ctx.fill();
          ctx.beginPath();
          ctx.ellipse(x - r * 0.2, y - r * 0.3, r * 0.18, r * 0.3, 0, 0, TAU);
          ctx.fillStyle = `rgba(255,255,255,${0.5 * b})`;
          ctx.fill();
        }
      }
    },
  });

  // ---- Fireworks ----
  def({
    id: 'fireworks', name: 'Fireworks', category: 'Party',
    persistent: true,
    params: [
      P.range('rate', 'Launches / second', 0.2, 6, 0.1, 1.2),
      P.range('sparks', 'Sparks per burst', 20, 200, 5, 70),
      P.range('trail', 'Trail length', 0, 0.95, 0.01, 0.82),
      P.bool('multi', 'Random colors', true),
      P.color('color', 'Color', '#ffd23f'),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      st.parts = st.parts || [];
      st.next = st.next ?? 0;
      // fade previous frame towards transparent
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = `rgba(0,0,0,${1 - p.trail})`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';
      st.next -= env.dt;
      if (st.next <= 0) {
        st.next = (0.4 + Math.random()) / p.rate;
        st.parts.push({ x: 0.15 + Math.random() * 0.7, y: 1, vx: (Math.random() - 0.5) * 0.1, vy: -(0.7 + Math.random() * 0.45), rocket: true, life: 1, color: p.multi ? hsl(Math.random() * 360, 100, 62) : p.color });
      }
      const s = Math.max(w, h) / 600;
      const out = [];
      for (const q of st.parts) {
        q.x += q.vx * env.dt; q.y += q.vy * env.dt;
        q.vy += (q.rocket ? 0.35 : 0.25) * env.dt;
        if (!q.rocket) { q.vx *= 0.985; q.vy *= 0.985; q.life -= env.dt * 0.6; }
        if (q.rocket && q.vy > -0.08) {
          const n = Math.round(p.sparks);
          for (let i = 0; i < n; i++) {
            const a = (i / n) * TAU, sp = 0.15 + Math.random() * 0.2;
            out.push({ x: q.x, y: q.y, vx: Math.cos(a) * sp * (h / w), vy: Math.sin(a) * sp, life: 1, color: q.color });
          }
          continue;
        }
        if (q.life <= 0 || q.y > 1.1) continue;
        out.push(q);
        ctx.fillStyle = q.color;
        ctx.globalAlpha = clamp(q.life, 0, 1);
        ctx.beginPath();
        ctx.arc(q.x * w, q.y * h, (q.rocket ? 2.2 : 1.8) * s, 0, TAU);
        ctx.fill();
      }
      st.parts = out.slice(-3000);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    },
  });

  // ---- Matrix rain ----
  def({
    id: 'matrix', name: 'Digital Rain', category: 'Party',
    persistent: true,
    params: [
      P.color('color', 'Color', '#00ff66'),
      P.range('columns', 'Columns', 8, 120, 1, 36),
      P.range('fade', 'Trail length', 0.02, 0.4, 0.01, 0.08),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      const cols = Math.round(p.columns);
      const cw = w / cols;
      if (!st.drops || st.drops.length !== cols) st.drops = Array.from({ length: cols }, () => ({ y: -Math.random() * 30, v: 6 + Math.random() * 10 }));
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = `rgba(0,0,0,${p.fade * Math.min(1, env.dt * 60)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
      const chars = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉ0123456789ABCDEF*+<>';
      ctx.font = `${Math.floor(cw * 0.95)}px monospace`;
      ctx.textAlign = 'center';
      const rowsMax = h / cw;
      for (let i = 0; i < cols; i++) {
        const d = st.drops[i];
        const prev = Math.floor(d.y);
        d.y += env.dt * d.v;
        const cur = Math.floor(d.y);
        if (cur !== prev && cur >= 0) {
          ctx.fillStyle = '#e8ffe8';
          ctx.fillText(chars[(Math.random() * chars.length) | 0], i * cw + cw / 2, cur * cw);
          if (cur > 0) {
            ctx.fillStyle = p.color;
            ctx.fillText(chars[(Math.random() * chars.length) | 0], i * cw + cw / 2, (cur - 1) * cw);
          }
        }
        if (d.y > rowsMax + 5) { d.y = -Math.random() * 15; d.v = 6 + Math.random() * 10; }
      }
    },
  });

  // ---- Starfield / warp ----
  def({
    id: 'starfield', name: 'Warp Speed', category: 'Party',
    params: [
      P.range('count', 'Stars', 50, 1500, 10, 400),
      P.color('color', 'Color', '#cfe6ff'),
      P.range('streak', 'Streaks', 0, 1, 0.05, 0.6),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      const n = Math.round(p.count);
      if (!st.stars || st.stars.length !== n) st.stars = Array.from({ length: n }, () => ({ x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: Math.random() }));
      const cx = w / 2, cy = h / 2, R = Math.max(w, h) / 2;
      ctx.strokeStyle = p.color;
      ctx.lineCap = 'round';
      for (const s of st.stars) {
        const z0 = s.z;
        s.z -= env.dt * 0.4;
        if (s.z <= 0.02) { s.x = Math.random() * 2 - 1; s.y = Math.random() * 2 - 1; s.z = 1; continue; }
        const x = cx + (s.x / s.z) * R * 0.3, y = cy + (s.y / s.z) * R * 0.3;
        const zp = Math.min(1, z0 + p.streak * 0.25);
        const px = cx + (s.x / zp) * R * 0.3, py = cy + (s.y / zp) * R * 0.3;
        ctx.globalAlpha = clamp(1 - s.z, 0, 1);
        ctx.lineWidth = Math.max(1, (1 - s.z) * 3 * (R / 300));
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
  });

  // ---- Equalizer (music reactive) ----
  def({
    id: 'equalizer', name: 'Equalizer', category: 'Music',
    params: [
      P.range('bars', 'Bars', 4, 64, 1, 16),
      P.color('c1', 'Low color', '#00ffd5'),
      P.color('c2', 'High color', '#ff00aa'),
      P.bool('mirror', 'Mirror (center out)', false),
      P.bool('leds', 'LED blocks', true),
      P.bool('demo', 'Animate when silent', true),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      const n = Math.round(p.bars);
      const vals = audioBands(env, n, p.demo, t);
      st.peaks = st.peaks && st.peaks.length === n ? st.peaks : new Array(n).fill(0);
      const bw = w / n, gap = bw * 0.15;
      const seg = h / 16;
      for (let i = 0; i < n; i++) {
        const v = clamp(vals[i], 0, 1);
        st.peaks[i] = Math.max(v, st.peaks[i] - env.dt * 0.6);
        const bh = v * h;
        const x = i * bw + gap / 2;
        const g = ctx.createLinearGradient(0, h, 0, 0);
        g.addColorStop(0, p.c1);
        g.addColorStop(1, p.c2);
        ctx.fillStyle = g;
        if (p.mirror) {
          ctx.fillRect(x, (h - bh) / 2, bw - gap, bh);
        } else if (p.leds) {
          for (let y = 0; y < bh; y += seg) ctx.fillRect(x, h - y - seg + seg * 0.15, bw - gap, seg * 0.7);
          ctx.fillRect(x, h - st.peaks[i] * h - seg * 0.3, bw - gap, seg * 0.3);
        } else {
          ctx.fillRect(x, h - bh, bw - gap, bh);
        }
      }
    },
  });

  // ---- Sound burst (whole surface flashes with the beat) ----
  def({
    id: 'soundglow', name: 'Sound Glow', category: 'Music',
    params: [
      P.color('c1', 'Quiet color', '#1a0033'),
      P.color('c2', 'Loud color', '#ff2fd0'),
      P.select('style', 'Style', [
        { value: 'fill', label: 'Whole surface' }, { value: 'ring', label: 'Ripple rings' }, { value: 'center', label: 'Center glow' },
      ], 'ring'),
      P.bool('demo', 'Animate when silent', true),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      const a = env.audio || { level: 0, beat: 0 };
      let lvl = a.level > 0.01 ? clamp(a.level * 1.4, 0, 1) : (p.demo ? 0.5 + 0.5 * Math.sin(t * 3) : 0);
      let beat = a.level > 0.01 ? a.beat : (p.demo ? (fract(t * 0.8) < env.dt * 0.8 + 0.01 ? 1 : 0) : 0);
      if (p.style === 'fill') {
        ctx.fillStyle = mix(p.c1, p.c2, lvl);
        ctx.fillRect(0, 0, w, h);
        return;
      }
      if (p.style === 'center') {
        const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * (0.2 + lvl * 0.6));
        g.addColorStop(0, p.c2);
        g.addColorStop(1, rgba(p.c1, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        return;
      }
      st.rings = st.rings || [];
      if (beat > 0.9 && (!st.last || t - st.last > 0.15)) { st.rings.push(0); st.last = t; }
      const R = Math.hypot(w, h) / 2;
      ctx.lineWidth = Math.max(2, R * 0.03);
      st.rings = st.rings.filter((r) => r < 1.2);
      for (let i = 0; i < st.rings.length; i++) {
        st.rings[i] += env.dt * 0.6;
        const r = st.rings[i];
        ctx.strokeStyle = rgba(p.c2, clamp(1.1 - r, 0, 1));
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, r * R, 0, TAU);
        ctx.stroke();
      }
      ctx.fillStyle = rgba(p.c2, 0.15 + lvl * 0.3);
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, R * 0.08 * (1 + lvl), 0, TAU);
      ctx.fill();
    },
  });

  // ---- Text ----
  const FONTS = {
    sans: 'Segoe UI, Helvetica, Arial, sans-serif',
    serif: 'Georgia, Times New Roman, serif',
    mono: 'Consolas, Menlo, monospace',
    script: 'Brush Script MT, Segoe Script, cursive',
    display: 'Impact, Haettenschweiler, Arial Black, sans-serif',
  };
  def({
    id: 'text', name: 'Text', category: 'Text & Media',
    params: [
      P.text('text', 'Text', 'Merry Christmas'),
      P.color('color', 'Color', '#ffffff'),
      P.select('font', 'Font', Object.keys(FONTS).map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) })), 'script'),
      P.range('size', 'Size', 0.1, 1, 0.01, 0.45),
      P.select('mode', 'Animation', [
        { value: 'static', label: 'Still' }, { value: 'scroll', label: 'Scroll' },
        { value: 'blink', label: 'Blink' }, { value: 'rainbow', label: 'Rainbow' }, { value: 'type', label: 'Typewriter' },
      ], 'static'),
      P.range('glow', 'Glow', 0, 1, 0.05, 0.5),
    ],
    draw(ctx, w, h, t, p) {
      let text = String(p.text || '');
      const size = h * p.size;
      ctx.font = `bold ${size}px ${FONTS[p.font] || FONTS.sans}`;
      ctx.textBaseline = 'middle';
      let color = p.color;
      if (p.mode === 'blink' && fract(t * 1.2) > 0.6) return;
      if (p.mode === 'rainbow') color = hsl(t * 80, 100, 60);
      if (p.mode === 'type') {
        const n = Math.floor(fract(t / Math.max(2, text.length * 0.18 + 1.5)) * (text.length + 8));
        text = text.slice(0, n);
      }
      let tw = ctx.measureText(text).width;
      if (p.mode !== 'scroll' && tw > w * 0.94) {
        // shrink to fit the surface
        const fit = size * (w * 0.94) / tw;
        ctx.font = `bold ${fit}px ${FONTS[p.font] || FONTS.sans}`;
        tw = ctx.measureText(text).width;
      }
      let x = (w - tw) / 2;
      if (p.mode === 'scroll') x = w - fract(t * 0.15) * (w + tw);
      ctx.textAlign = 'left';
      if (p.glow > 0) {
        ctx.shadowColor = color;
        ctx.shadowBlur = Math.min(size, h) * 0.35 * p.glow;
      }
      ctx.fillStyle = color;
      ctx.fillText(text, x, h / 2);
      ctx.shadowBlur = 0;
    },
  });

  // ---- Image / video ----
  def({
    id: 'media', name: 'Image / Video', category: 'Text & Media',
    params: [
      P.media('src', 'File'),
      P.select('fit', 'Fit', [{ value: 'cover', label: 'Fill (crop)' }, { value: 'contain', label: 'Fit inside' }, { value: 'stretch', label: 'Stretch' }], 'cover'),
      P.range('rate', 'Video speed', 0.25, 3, 0.05, 1),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      if (!p.src) {
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, w - 2, h - 2);
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.font = `${Math.max(12, h * 0.08)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Choose an image or video', w / 2, h / 2);
        return;
      }
      if (typeof document === 'undefined') return;
      if (st.src !== p.src) {
        if (st.el && st.el.pause) st.el.pause();
        st.src = p.src;
        const isVideo = p.kind === 'video' || /\.(mp4|webm|mov|m4v|ogv|mkv)(\?|$)/i.test(p.src);
        if (isVideo) {
          const v = document.createElement('video');
          v.src = p.src; v.loop = true; v.muted = true; v.playsInline = true; v.crossOrigin = 'anonymous';
          v.play().catch(() => {});
          st.el = v; st.video = true;
        } else {
          const img = new Image();
          img.src = p.src;
          st.el = img; st.video = false;
        }
      }
      const el = st.el;
      if (st.video) {
        if (el.playbackRate !== p.rate) el.playbackRate = p.rate;
        if (el.paused) el.play().catch(() => {});
      }
      const iw = st.video ? el.videoWidth : el.naturalWidth;
      const ih = st.video ? el.videoHeight : el.naturalHeight;
      if (!iw || !ih) return;
      if (p.fit === 'stretch') { ctx.drawImage(el, 0, 0, w, h); return; }
      const sc = p.fit === 'contain' ? Math.min(w / iw, h / ih) : Math.max(w / iw, h / ih);
      const dw = iw * sc, dh = ih * sc;
      ctx.drawImage(el, (w - dw) / 2, (h - dh) / 2, dw, dh);
    },
    dispose(state) { if (state.el && state.el.pause) { state.el.pause(); state.el.removeAttribute('src'); state.el.load && state.el.load(); } },
  });

  // ---- Calibration test card ----
  def({
    id: 'testcard', name: 'Test Pattern', category: 'Tools',
    params: [
      P.color('color', 'Color', '#ffffff'),
      P.range('grid', 'Grid lines', 2, 20, 1, 10),
    ],
    draw(ctx, w, h, t, p, env) {
      const s = Math.max(w, h) / 600;
      const hue = env.index != null ? (env.index * 67) % 360 : 200;
      ctx.fillStyle = hsl(hue, 70, 18);
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = rgba(p.color, 0.5);
      ctx.lineWidth = Math.max(1, s);
      ctx.beginPath();
      const g = Math.round(p.grid);
      for (let i = 1; i < g; i++) {
        ctx.moveTo((i / g) * w, 0); ctx.lineTo((i / g) * w, h);
        ctx.moveTo(0, (i / g) * h); ctx.lineTo(w, (i / g) * h);
      }
      ctx.moveTo(0, 0); ctx.lineTo(w, h);
      ctx.moveTo(w, 0); ctx.lineTo(0, h);
      ctx.stroke();
      ctx.strokeStyle = p.color;
      ctx.lineWidth = Math.max(2, 4 * s);
      ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2, w - ctx.lineWidth, h - ctx.lineWidth);
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, Math.min(w, h) * 0.3, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = p.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `bold ${Math.min(w, h) * 0.14}px sans-serif`;
      const name = env.surface ? env.surface.name : 'Surface';
      ctx.fillText(name, w / 2, h / 2);
      ctx.font = `bold ${Math.min(w, h) * 0.09}px sans-serif`;
      const m = Math.min(w, h) * 0.08;
      ctx.fillStyle = hsl(hue, 100, 70);
      ctx.fillText('1', m, m); ctx.fillText('2', w - m, m);
      ctx.fillText('3', w - m, h - m); ctx.fillText('4', m, h - m);
    },
  });


  // =====================================================================
  //  GPU EFFECTS (GLSL shaders, drawn by three.js on the graphics card)
  //
  //  Each one provides  vec4 effect(vec2 uv, vec2 res, float t)
  //    uv  : 0..1 across the surface, (0,0) = top-left, y goes DOWN
  //    res : surface size in pixels
  //    t   : time in seconds
  //  Every parameter is available as a uniform named p_<key>
  //  (colors are vec3, everything else is float; selects are the option index).
  //  Audio: uLevel, uBeat, uBands[16].
  //  Return emit(color) for light on black, or solid(color) for opaque.
  // =====================================================================

  const GLSL_LIB = `
#define PI 3.14159265
#define TAU 6.2831853
float hash11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p){ float v = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 5; i++){ v += a * noise(p); p = m * p; a *= 0.5; } return v; }
float ridged(vec2 p){ float v = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 5; i++){ v += a * (1.0 - abs(noise(p) * 2.0 - 1.0)); p = m * p; a *= 0.5; } return v; }
vec3 hsv2rgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
vec3 cosPal(float t, vec3 a, vec3 b, vec3 c, vec3 d){ return a + b * cos(TAU * (c * t + d)); }
vec4 emit(vec3 c){ c = max(c, 0.0); float a = clamp(max(max(c.r, c.g), c.b), 0.0, 1.0); return vec4(a > 0.0001 ? c / a : vec3(0.0), a); }
vec4 solid(vec3 c){ return vec4(max(c, 0.0), 1.0); }
bool is(float v, float i){ return abs(v - i) < 0.5; }
vec2 rot2(vec2 p, float a){ float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
float sdBox(vec2 p, vec2 b){ vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
float fill(float d){ float w = max(fwidth(d), 0.0001) * 0.75; return 1.0 - smoothstep(-w, w, d); }
vec3 fireRamp(float h, float pal){
  h = clamp(h, 0.0, 1.2);
  vec3 c = vec3(1.7 * h, 1.5 * h * h * h + 0.1 * h, 1.3 * pow(h, 6.0));
  if (is(pal, 1.0)) c = c.bgr; else if (is(pal, 2.0)) c = c.grb; else if (is(pal, 3.0)) c = vec3(c.r, c.b, c.g + c.r * 0.7);
  return c;
}
float fireHeat(vec2 q, float t, float height, float scale){
  // q: x across, y = 0 at the bottom going up
  float n1 = fbm(vec2(q.x * 3.0, q.y * 2.0 - t * 1.6) * scale);
  float n2 = fbm(vec2(q.x * 7.0 + t * 0.2, q.y * 5.0 - t * 3.2) * scale);
  float n = n1 * 0.65 + n2 * 0.35;
  float h = max(0.05, height);
  return (1.0 - q.y / h) * 1.25 + (n - 0.5) * 1.8 * (0.35 + q.y / h) - 0.15;
}
vec3 brickWall(vec2 px, float bh, vec3 brick, vec3 mortar, float rough){
  float bw = bh * 2.2;
  float row = floor(px.y / bh);
  vec2 b = vec2(px.x / bw + mod(row, 2.0) * 0.5, px.y / bh);
  vec2 id = floor(b);
  vec2 f = fract(b) * vec2(bw, bh);
  float e = min(min(f.x, bw - f.x), min(f.y, bh - f.y));
  float gap = bh * 0.07;
  float m = smoothstep(gap * 0.5, gap * 0.5 + 1.2, e);
  float v = 0.72 + 0.4 * hash21(id);
  float n = noise(px * 0.08 + id * 7.0) * 0.25 + (noise(px * 0.6) - 0.5) * 0.25 * rough;
  vec3 bc = brick * (v + n - 0.12);
  bc *= 0.78 + 0.22 * smoothstep(gap * 0.5, gap * 3.5, e);
  bc += brick * 0.18 * (1.0 - smoothstep(gap * 0.5, gap * 2.5, f.y));
  vec3 mc = mortar * (0.75 + 0.5 * noise(px * 0.35));
  return mix(mc, bc, m);
}
`;

  // param uniform helpers
  const gpu = (e) => def(Object.assign({ gpu: true }, e));

  // ---- Neon grid ----
  gpu({
    id: 'grid', name: 'Neon Grid', category: 'Lines',
    params: [
      P.color('color', 'Line color', '#47b8ff'),
      P.range('cols', 'Columns', 1, 40, 1, 12),
      P.range('rows', 'Rows', 1, 40, 1, 6),
      P.range('lineWidth', 'Line width', 0.5, 10, 0.5, 2),
      P.range('glow', 'Glow', 0, 1, 0.05, 0.7),
      P.bool('border', 'Outer border', true),
      P.select('anim', 'Animation', [
        { value: 'none', label: 'None' },
        { value: 'sweepX', label: 'Sweep across' },
        { value: 'sweepY', label: 'Sweep down' },
        { value: 'cells', label: 'Flashing cells' },
        { value: 'breathe', label: 'Breathe' },
        { value: 'build', label: 'Draw on' },
      ], 'sweepX'),
      P.color('accent', 'Accent color', '#ffffff'),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 cells = vec2(max(1.0, floor(p_cols + 0.5)), max(1.0, floor(p_rows + 0.5)));
  float lw = p_lineWidth * max(res.x, res.y) / 600.0;
  vec2 g = uv * cells; vec2 id = floor(g); vec2 f = fract(g);
  vec2 dl = f / cells * res, dr = (1.0 - f) / cells * res;
  if (p_border < 0.5) {
    if (id.x < 0.5) dl.x = 1e5; if (id.x > cells.x - 1.5) dr.x = 1e5;
    if (id.y < 0.5) dl.y = 1e5; if (id.y > cells.y - 1.5) dr.y = 1e5;
  }
  float dx = min(dl.x, dr.x), dy = min(dl.y, dr.y);
  if (is(p_anim, 5.0)) { float b = clamp(fract(t * 0.25) * 1.4, 0.0, 1.0); if (uv.y > b) dx = 1e5; if (uv.x > b) dy = 1e5; }
  float d = min(dx, dy);
  float core = 1.0 - smoothstep(lw * 0.5 - 0.7, lw * 0.5 + 0.7, d);
  float L = core + exp(-d / (lw * 2.5)) * p_glow * 0.55;
  vec3 col = p_color * L;
  if (is(p_anim, 1.0) || is(p_anim, 2.0)) {
    float x = is(p_anim, 1.0) ? uv.x : uv.y;
    float pos = fract(t * 0.35) * 1.6 - 0.3;
    float band = exp(-pow((x - pos) / 0.09, 2.0));
    col = mix(col, p_accent * L * 1.6, band);
  }
  if (is(p_anim, 3.0)) { float h = hash21(id); col += p_accent * pow(max(0.0, sin(t * (0.8 + h) + h * TAU)), 12.0) * 0.45; }
  if (is(p_anim, 4.0)) col *= 0.35 + 0.65 * (0.5 + 0.5 * sin(t * 2.0));
  return emit(col);
}`,
  });

  // ---- Outline chase ----
  gpu({
    id: 'chase', name: 'Outline Chase', category: 'Lines',
    params: [
      P.color('color', 'Color', '#ff2a6d'),
      P.color('color2', 'Base color', '#3a0a1a'),
      P.range('lineWidth', 'Thickness', 1, 40, 1, 8),
      P.range('segments', 'Dashes', 2, 60, 1, 14),
      P.range('glow', 'Glow', 0, 1, 0.05, 0.8),
      P.bool('inner', 'Inner frame', true),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float lw = p_lineWidth * max(res.x, res.y) / 600.0;
  vec2 px = uv * res; vec3 col = vec3(0.0);
  for (int k = 0; k < 2; k++) {
    if (k == 1 && p_inner < 0.5) break;
    float inset = lw * 0.5 + float(k) * lw * 3.0;
    vec2 a = vec2(inset), sz = res - 2.0 * inset;
    if (sz.x <= 0.0 || sz.y <= 0.0) continue;
    float d = abs(sdBox(px - res * 0.5, sz * 0.5));
    vec2 q = px - a;
    float dt = abs(q.y), db = abs(q.y - sz.y), dlf = abs(q.x), drt = abs(q.x - sz.x);
    float m = min(min(dt, db), min(dlf, drt));
    float per;
    if (m == dt) per = q.x; else if (m == drt) per = sz.x + q.y; else if (m == db) per = sz.x + sz.y + (sz.x - q.x); else per = 2.0 * sz.x + sz.y + (sz.y - q.y);
    float perim = 2.0 * (sz.x + sz.y);
    float seg = perim / (floor(p_segments + 0.5) * 2.0);
    float dir = k == 1 ? 1.0 : -1.0;
    float u = (per + dir * t * perim * 0.08) / seg;
    float tri = abs(fract(u * 0.5) - 0.5) * 2.0;
    float w = max(fwidth(u), 0.001);
    float on = smoothstep(0.5 - w, 0.5 + w, tri);
    float core = 1.0 - smoothstep(lw * 0.5 - 0.7, lw * 0.5 + 0.7, d);
    float glow = exp(-d / (lw * 1.4)) * p_glow * 0.6;
    col += p_color2 * core * (1.0 - on) + p_color * (core + glow) * on;
  }
  return emit(col);
}`,
  });

  // ---- Scanner ----
  gpu({
    id: 'scanner', name: 'Scanner', category: 'Lines',
    params: [
      P.color('color', 'Color', '#00ffc8'),
      P.select('dir', 'Direction', [{ value: 'h', label: 'Left / right' }, { value: 'v', label: 'Up / down' }], 'h'),
      P.range('size', 'Bar size', 0.02, 0.5, 0.01, 0.08),
      P.bool('bounce', 'Bounce', true),
      P.range('trail', 'Trail', 0, 1, 0.05, 0.6),
      P.range('bars', 'Bars', 1, 6, 1, 1),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float x = is(p_dir, 0.0) ? uv.x : uv.y;
  vec3 col = vec3(0.0);
  float nb = floor(p_bars + 0.5);
  for (int b = 0; b < 6; b++) {
    if (float(b) >= nb) break;
    float ph = t * 0.5 + float(b) / nb;
    for (int k = 0; k < 11; k++) {
      float tk = float(k);
      if (tk > p_trail * 10.0) break;
      float tt = ph - tk * 0.012;
      float pos = p_bounce > 0.5 ? 1.0 - abs(1.0 - 2.0 * fract(tt)) : fract(tt);
      pos = pos * (1.0 + p_size) - p_size * 0.5;
      float a = k == 0 ? 1.0 : (1.0 - tk / (p_trail * 10.0 + 1.0)) * 0.35;
      float d = (x - pos) / (p_size * 0.5);
      col += p_color * a * exp(-d * d * 2.5);
    }
  }
  return emit(col);
}`,
  });

  // ---- Solid / gradient / rainbow / pulse / strobe / plasma ----
  gpu({
    id: 'solid', name: 'Solid Color', category: 'Color',
    params: [P.color('color', 'Color', '#ffffff')],
    glsl: 'vec4 effect(vec2 uv, vec2 res, float t){ return solid(p_color); }',
  });

  gpu({
    id: 'gradient', name: 'Gradient Flow', category: 'Color',
    params: [
      P.color('c1', 'Color 1', '#ff0080'),
      P.color('c2', 'Color 2', '#7928ca'),
      P.color('c3', 'Color 3', '#00d4ff'),
      P.range('angle', 'Angle', 0, 360, 1, 30),
      P.range('flow', 'Flow speed', 0, 2, 0.05, 0.3),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float a = radians(p_angle);
  float x = dot((uv - 0.5) * res, vec2(cos(a), sin(a))) / length(res) + 0.5 - t * p_flow * 0.25;
  float f = fract(x) * 3.0;
  vec3 c = f < 1.0 ? mix(p_c1, p_c2, smoothstep(0.0, 1.0, f)) : f < 2.0 ? mix(p_c2, p_c3, smoothstep(1.0, 2.0, f)) : mix(p_c3, p_c1, smoothstep(2.0, 3.0, f));
  return solid(c);
}`,
  });

  gpu({
    id: 'rainbow', name: 'Rainbow', category: 'Color',
    params: [
      P.select('dir', 'Direction', [
        { value: 'h', label: 'Horizontal' }, { value: 'v', label: 'Vertical' },
        { value: 'd', label: 'Diagonal' }, { value: 'r', label: 'Radial' }, { value: 'all', label: 'Whole surface' },
      ], 'h'),
      P.range('scale', 'Repeats', 0.2, 6, 0.1, 1),
      P.range('sat', 'Saturation', 0, 100, 1, 100),
      P.range('light', 'Lightness', 10, 90, 1, 50),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float x;
  if (is(p_dir, 0.0)) x = uv.x; else if (is(p_dir, 1.0)) x = uv.y; else if (is(p_dir, 2.0)) x = (uv.x + uv.y) * 0.5;
  else if (is(p_dir, 3.0)) x = -length((uv - 0.5) * res) / length(res) * 2.0; else x = 0.0;
  vec3 c = hsv2rgb(vec3(fract(t / 6.0 + x * p_scale), p_sat / 100.0, 1.0));
  c = mix(vec3(0.0), c, min(1.0, p_light / 50.0));
  c = mix(c, vec3(1.0), max(0.0, (p_light - 50.0) / 50.0));
  return solid(c);
}`,
  });

  gpu({
    id: 'pulse', name: 'Pulse', category: 'Color',
    params: [
      P.color('c1', 'Color', '#ff1744'),
      P.color('c2', 'Second color', '#000000'),
      P.range('rate', 'Pulses / second', 0.1, 4, 0.05, 0.8),
      P.select('wave', 'Shape', [
        { value: 'sine', label: 'Smooth' }, { value: 'heart', label: 'Heartbeat' }, { value: 'saw', label: 'Fade out' },
      ], 'sine'),
      P.bool('beat', 'Pulse to the music', false),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float v;
  if (p_beat > 0.5 && uLevel > 0.01) v = clamp(uBeat * 0.8 + uLevel * 0.6, 0.0, 1.0);
  else {
    float x = fract(t * p_rate);
    if (is(p_wave, 1.0)) v = max(exp(-pow((x - 0.1) * 18.0, 2.0)), 0.7 * exp(-pow((x - 0.3) * 18.0, 2.0)));
    else if (is(p_wave, 2.0)) v = 1.0 - x;
    else v = 0.5 - 0.5 * cos(x * TAU);
  }
  return emit(mix(p_c2, p_c1, v));
}`,
  });

  gpu({
    id: 'strobe', name: 'Strobe', category: 'Color',
    params: [
      P.color('color', 'Color', '#ffffff'),
      P.range('rate', 'Flashes / second', 0.5, 20, 0.5, 6),
      P.range('duty', 'Flash length', 0.05, 0.9, 0.05, 0.2),
      P.bool('random', 'Random colors', false),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float x = t * p_rate;
  if (fract(x) > p_duty) return vec4(0.0);
  return emit(p_random > 0.5 ? hsv2rgb(vec3(hash11(floor(x) + 0.5), 1.0, 1.0)) : p_color);
}`,
  });

  gpu({
    id: 'plasma', name: 'Plasma', category: 'Color',
    params: [
      P.select('palette', 'Colors', paletteOptions(['rainbow', 'ocean', 'lava', 'neon', 'christmas', 'icy']), 'neon'),
      P.range('scale', 'Size', 0.2, 4, 0.05, 1),
    ],
    glsl: `
vec3 pal4(float x, vec3 a, vec3 b, vec3 c, vec3 d){
  float f = fract(x) * 4.0;
  if (f < 1.0) return mix(a, b, smoothstep(0.0, 1.0, f));
  if (f < 2.0) return mix(b, c, smoothstep(1.0, 2.0, f));
  if (f < 3.0) return mix(c, d, smoothstep(2.0, 3.0, f));
  return mix(d, a, smoothstep(3.0, 4.0, f));
}
vec3 plasmaPal(float x, float pal){
  if (is(pal, 0.0)) return hsv2rgb(vec3(fract(x), 0.95, 1.0));
  if (is(pal, 1.0)) return pal4(x, vec3(0.0, 0.11, 0.29), vec3(0.0, 0.4, 0.8), vec3(0.0, 0.76, 1.0), vec3(0.66, 0.94, 1.0));
  if (is(pal, 2.0)) return pal4(x, vec3(0.13, 0.0, 0.0), vec3(0.63, 0.0, 0.0), vec3(1.0, 0.35, 0.0), vec3(1.0, 0.82, 0.0));
  if (is(pal, 3.0)) return pal4(x, vec3(0.0, 0.94, 1.0), vec3(1.0, 0.0, 0.9), vec3(0.3, 0.0, 1.0), vec3(1.0, 0.9, 0.0));
  if (is(pal, 4.0)) return pal4(x, vec3(0.9, 0.08, 0.1), vec3(1.0, 0.85, 0.3), vec3(0.06, 0.7, 0.22), vec3(1.0, 1.0, 1.0));
  return pal4(x, vec3(0.75, 0.91, 1.0), vec3(1.0), vec3(0.44, 0.76, 1.0), vec3(0.62, 0.85, 1.0));
}
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0) * 6.0 / p_scale;
  float v = sin(p.x + t) + sin(p.y * 1.3 - t * 0.8) + sin((p.x + p.y) * 0.7 + t * 0.6) + sin(length(p) * 1.5 - t);
  v += fbm(p * 0.5 + t * 0.1) * 1.5;
  return solid(plasmaPal(v / 6.0 + t * 0.05, p_palette));
}`,
  });

  // ---- Holiday ----
  gpu({
    id: 'stripes', name: 'Candy Stripes', category: 'Holiday',
    params: [
      P.color('c1', 'Stripe color', '#ff1a2e'),
      P.color('c2', 'Second color', '#ffffff'),
      P.range('width', 'Stripe width', 0.02, 0.5, 0.01, 0.08),
      P.range('angle', 'Angle', -80, 80, 1, 45),
      P.range('flow', 'Move speed', -2, 2, 0.05, 0.3),
      P.range('shine', 'Shine', 0, 1, 0.05, 0.5),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float sw = p_width * max(res.x, res.y);
  vec2 p = rot2((uv - 0.5) * res, -radians(p_angle));
  float x = (p.x + t * p_flow * sw * 2.0) / (2.0 * sw);
  float tri = abs(fract(x) - 0.5) * 2.0;
  float w = max(fwidth(tri), 0.0005);
  float m = smoothstep(0.5 - w, 0.5 + w, tri);
  vec3 c = mix(p_c2, p_c1, m);
  float sh = pow(max(0.0, 1.0 - abs(uv.y - 0.3) * 4.0), 3.0) * p_shine * 0.6;
  c = c * (1.0 - p_shine * 0.25 * smoothstep(0.3, 1.0, uv.y)) + sh;
  return solid(c);
}`,
  });

  gpu({
    id: 'snow', name: 'Snowfall', category: 'Holiday',
    params: [
      P.range('amount', 'Amount', 20, 1000, 10, 300),
      P.range('size', 'Flake size', 0.3, 4, 0.1, 1),
      P.range('wind', 'Wind', -3, 3, 0.1, 0.4),
      P.color('color', 'Color', '#ffffff'),
      P.color('bg', 'Sky color', '#000000'),
      P.bool('ground', 'Snow on the ground', true),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec3 col = p_bg;
  float aspect = res.x / res.y;
  float dens = clamp(p_amount / 1000.0, 0.02, 1.0);
  float s = max(res.x, res.y) / 600.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float sc = 5.0 + fi * 4.0;
    float cellPx = res.y / sc;
    vec2 p = vec2(uv.x * aspect, uv.y) * sc;
    p.y -= t * (0.55 - fi * 0.08) * sc * 0.25;
    p.x -= t * p_wind * 0.06 * sc * (1.0 - fi * 0.15);
    vec2 id = floor(p);
    vec2 f = fract(p) - 0.5;
    float h = hash21(id + fi * 17.31);
    if (h > dens) continue;
    vec2 off = (hash22(id + fi * 3.7) - 0.5) * 0.55;
    off.x += sin(t * 1.3 + h * 40.0) * 0.12;
    float r = (1.2 + (3.0 - fi) * 0.9) * s * p_size;
    float d = length(f - off) * cellPx;
    float flake = 1.0 - smoothstep(r - 0.8, r + 0.8, d);
    col = mix(col, p_color, flake * (1.0 - fi * 0.18));
  }
  if (p_ground > 0.5) {
    float gy = 1.0 - (0.06 + 0.025 * sin(uv.x * 9.0) + 0.015 * sin(uv.x * 23.0));
    float d = (gy - uv.y) * res.y;
    col = mix(col, p_color * (0.85 + 0.15 * smoothstep(0.0, 20.0, -d)), 1.0 - smoothstep(-0.8, 0.8, d));
  }
  return emit(col);
}`,
  });

  gpu({
    id: 'fireplace', name: 'Fireplace', category: 'Holiday',
    params: [
      P.color('brick', 'Brick color', '#8f3a22'),
      P.color('mortar', 'Mortar color', '#2b1b14'),
      P.range('brickRows', 'Brick rows', 4, 30, 1, 12),
      P.range('openW', 'Opening width', 0.2, 0.9, 0.01, 0.55),
      P.range('openH', 'Opening height', 0.2, 0.9, 0.01, 0.6),
      P.range('intensity', 'Fire', 0, 1, 0.01, 1),
      P.bool('stockings', 'Stockings', true),
      P.bool('mantel', 'Mantel', true),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 px = uv * res;
  vec3 col = brickWall(px, res.y / p_brickRows, p_brick, p_mortar, 0.6);
  float ow = p_openW, oh = p_openH;
  float oy = 1.0 - oh;
  float dx = abs(uv.x - 0.5) / (ow * 0.5);
  float archY = oy + 0.1 * oh * dx * dx;
  float inside = (1.0 - smoothstep(1.0 - 2.0 / (ow * res.x), 1.0, dx)) * smoothstep(archY - 1.0 / res.y, archY + 1.0 / res.y, uv.y);
  // fire inside the opening
  vec2 q = vec2((uv.x - 0.5) / ow * res.x / res.y * ow * 1.0, (1.0 - uv.y) / oh);
  float heat = fireHeat(vec2(q.x * 1.2, q.y), t, 0.75, 1.0) * p_intensity * 0.82;
  vec3 fire = fireRamp(heat, 0.0);
  vec3 hearth = vec3(0.02, 0.008, 0.004) + fire;
  // logs
  float lx = (uv.x - 0.5) / ow, ly = (1.0 - uv.y) / oh;
  float log1 = fill(sdBox(vec2(lx, ly - 0.06), vec2(0.32, 0.035)));
  float log2 = fill(sdBox(vec2(lx, ly - 0.13), vec2(0.25, 0.035)));
  vec3 wood = vec3(0.23, 0.13, 0.07) * (0.8 + 0.4 * noise(px * 0.2));
  hearth = mix(hearth, wood * (0.7 + 0.6 * smoothstep(0.3, 1.0, heat)), max(log1, log2));
  col = mix(col, hearth, inside);
  // warm flicker on the bricks
  float flick = 0.6 + 0.25 * sin(t * 13.0) * sin(t * 7.3) + 0.15 * sin(t * 23.0);
  float glow = exp(-length((uv - vec2(0.5, 1.0)) * vec2(res.x / res.y, 1.0)) * 2.2);
  col += vec3(1.0, 0.5, 0.15) * glow * flick * 0.45 * p_intensity * (1.0 - inside);
  if (p_mantel > 0.5) {
    float my = max(0.0, oy - 0.12);
    float mantel = step(my, uv.y) * step(uv.y, my + 0.05);
    col = mix(col, vec3(0.9, 0.87, 0.82) * (0.9 + 0.1 * noise(px * 0.1)), mantel);
    col *= 1.0 - 0.45 * step(my + 0.05, uv.y) * step(uv.y, my + 0.065);
    if (p_stockings > 0.5) {
      float aspect = res.x / res.y;
      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        vec2 sp = vec2((uv.x - (0.25 + fi * 0.25)) * aspect, uv.y - (my + 0.05));
        sp.x -= sin(t * 1.2 + fi) * 0.004;
        float leg = sdBox(sp - vec2(0.0, 0.08), vec2(0.028, 0.07));
        float foot = sdBox(sp - vec2(0.025, 0.145), vec2(0.05, 0.022)) - 0.01;
        float sock = fill(min(leg, foot));
        float cuff = fill(sdBox(sp - vec2(0.0, 0.018), vec2(0.034, 0.02)) - 0.004);
        vec3 sc = i == 1 ? vec3(0.1, 0.55, 0.22) : vec3(0.83, 0.12, 0.16);
        sc *= 0.85 + 0.15 * noise(sp * 300.0);
        col = mix(col, sc, sock);
        col = mix(col, vec3(0.97), cuff);
      }
    }
  }
  return solid(col);
}`,
  });

  gpu({
    id: 'twinkle', name: 'Twinkle Stars', category: 'Holiday',
    params: [
      P.range('count', 'Stars', 10, 600, 5, 150),
      P.color('color', 'Color', '#fff6d0'),
      P.bool('multi', 'Multicolor', false),
      P.range('size', 'Size', 0.3, 4, 0.1, 1.2),
      P.range('rate', 'Twinkle speed', 0.1, 5, 0.1, 1.5),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float aspect = res.x / res.y;
  float sc = sqrt(p_count / aspect);
  vec2 grid = vec2(sc * aspect, sc);
  vec2 cellPx = res / grid;
  vec3 col = vec3(0.0);
  float s = max(res.x, res.y) / 600.0 * p_size;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 id = floor(uv * grid) + vec2(float(i), float(j));
    vec2 pos = (id + 0.15 + hash22(id) * 0.7) * cellPx;
    vec2 d = uv * res - pos;
    float h = hash21(id + 4.1);
    float b = pow(0.5 + 0.5 * sin(t * p_rate * (0.5 + h) + hash21(id + 9.0) * TAU), 3.0);
    float r = (1.0 + hash21(id + 2.0) * 2.5) * s;
    float core = exp(-dot(d, d) / (r * r));
    float flare = max(0.0, b - 0.55) * 2.0 * (exp(-abs(d.y) / (r * 0.25)) * exp(-abs(d.x) / (r * 4.0)) + exp(-abs(d.x) / (r * 0.25)) * exp(-abs(d.y) / (r * 4.0)));
    vec3 c = p_multi > 0.5 ? hsv2rgb(vec3(hash21(id + 13.0), 0.55, 1.0)) : p_color;
    col += c * (core * b * 1.4 + flare * 0.8);
  }
  return emit(col);
}`,
  });

  // ---- Nature ----
  gpu({
    id: 'fire', name: 'Fire', category: 'Nature',
    params: [
      P.range('intensity', 'Intensity', 0, 1, 0.01, 1),
      P.range('height', 'Flame height', 0.1, 1, 0.01, 0.65),
      P.select('palette', 'Color', [
        { value: 'classic', label: 'Classic' }, { value: 'blue', label: 'Blue' },
        { value: 'green', label: 'Green' }, { value: 'purple', label: 'Purple' },
      ], 'classic'),
      P.range('detail', 'Flame size', 0.3, 3, 0.05, 1),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 q = vec2(uv.x * res.x / res.y, 1.0 - uv.y);
  float heat = fireHeat(q, t, p_height, 1.0 / p_detail) * p_intensity;
  return emit(fireRamp(heat, p_palette));
}`,
  });

  gpu({
    id: 'aurora', name: 'Northern Lights', category: 'Nature',
    params: [
      P.color('c1', 'Color 1', '#24ff9c'),
      P.color('c2', 'Color 2', '#7a3cff'),
      P.range('bands', 'Curtains', 1, 6, 1, 3),
      P.range('height', 'Height', 0.2, 1, 0.01, 0.6),
      P.bool('stars', 'Stars', true),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec3 col = vec3(0.0);
  float nb = floor(p_bands + 0.5);
  float y = 1.0 - uv.y;
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    if (fi >= nb) break;
    float k = nb > 1.0 ? fi / (nb - 1.0) : 0.0;
    float base = 0.55 - 0.35 * (fi / max(1.0, nb));
    float x = uv.x;
    float y0 = base + 0.12 * sin(x * 5.0 + t * 0.6 + fi * 2.0) + 0.05 * sin(x * 13.0 - t * 1.1 + fi) + 0.08 * (fbm(vec2(x * 3.0, t * 0.1 + fi)) - 0.5);
    float d = y - y0;
    float len = p_height * (0.45 + 0.55 * noise(vec2(x * 6.0 + fi * 5.0, t * 0.3)));
    float curtain = smoothstep(-0.01, 0.015, d) * exp(-max(d, 0.0) / len * 3.0);
    float streak = 0.55 + 0.45 * noise(vec2(x * 90.0 + fi * 11.0, t * 0.4 + d * 2.0));
    vec3 c = mix(p_c1, p_c2, clamp(k + d * 1.2, 0.0, 1.0));
    col += c * curtain * streak * 0.75;
  }
  if (p_stars > 0.5) {
    vec2 g = floor(uv * res / 3.0);
    float st = step(0.997, hash21(g)) * (0.5 + 0.5 * sin(t * 2.0 + hash21(g + 1.0) * 30.0));
    col += vec3(st) * 0.7;
  }
  return emit(col);
}`,
  });

  gpu({
    id: 'waves', name: 'Ocean Waves', category: 'Nature',
    params: [
      P.color('c1', 'Top color', '#00c8ff'),
      P.color('c2', 'Deep color', '#001a66'),
      P.range('layers', 'Layers', 1, 6, 1, 4),
      P.range('freq', 'Waviness', 0.5, 8, 0.1, 2),
      P.range('amp', 'Wave height', 0.01, 0.3, 0.01, 0.08),
      P.range('level', 'Water level', 0, 1, 0.01, 0.4),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec3 col = vec3(0.0);
  float a = 0.0;
  float nl = floor(p_layers + 0.5);
  for (int l = 0; l < 6; l++) {
    float fl = float(l);
    if (fl >= nl) break;
    float k = nl > 1.0 ? fl / (nl - 1.0) : 0.0;
    float base = p_level + k * (1.0 - p_level) * 0.6;
    float wy = base + p_amp * sin(uv.x * TAU * p_freq + t * (1.0 + fl * 0.4) + fl * 1.7) + p_amp * 0.3 * sin(uv.x * TAU * p_freq * 2.3 - t * 1.7 + fl);
    float d = (uv.y - wy) * res.y;
    float m = smoothstep(-0.8, 0.8, d);
    vec3 wc = mix(p_c1, p_c2, k) * (0.8 + 0.2 * noise(uv * res * 0.02 + t * 0.3));
    float foam = exp(-abs(d) / 3.0) * (1.0 - k) * 0.6;
    col = mix(col, wc, m) + vec3(0.8, 0.95, 1.0) * foam * m;
    a = max(a, m);
  }
  return emit(col);
}`,
  });

  // ---- Textures ----
  gpu({
    id: 'bricks', name: 'Brick Wall', category: 'Textures',
    params: [
      P.color('brick', 'Brick color', '#9a4428'),
      P.color('mortar', 'Mortar color', '#cfc6b8'),
      P.range('rows', 'Rows', 3, 40, 1, 10),
      P.range('rough', 'Roughness', 0, 1, 0.05, 0.6),
      P.bool('light', 'Moving light', false),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec3 c = brickWall(uv * res, res.y / p_rows, p_brick, p_mortar, p_rough);
  if (p_light > 0.5) {
    vec2 lp = vec2(0.5 + 0.4 * sin(t * 0.5), 0.5 + 0.3 * sin(t * 0.37));
    c *= 0.35 + 1.1 * exp(-length((uv - lp) * vec2(res.x / res.y, 1.0)) * 2.5);
  }
  return solid(c);
}`,
  });

  gpu({
    id: 'wood', name: 'Wood', category: 'Textures',
    params: [
      P.color('c1', 'Light wood', '#c8945a'),
      P.color('c2', 'Dark grain', '#6b3f1f'),
      P.range('rings', 'Grain', 2, 40, 1, 14),
      P.range('planks', 'Planks', 0, 12, 1, 5),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 p = uv * vec2(res.x / res.y, 1.0);
  float plank = p_planks > 0.5 ? floor(uv.y * p_planks) : 0.0;
  float py = p_planks > 0.5 ? fract(uv.y * p_planks) : uv.y;
  vec2 q = vec2(p.x * 0.4 + hash11(plank) * 10.0, py * 1.2 + plank * 3.0);
  float g = q.y * p_rings + fbm(q * vec2(3.0, 6.0)) * 4.0 + sin(q.x * 3.0 + plank) * 0.5;
  float ring = pow(abs(fract(g) - 0.5) * 2.0, 3.0);
  vec3 c = mix(p_c1, p_c2, ring * 0.8 + fbm(q * vec2(20.0, 2.0)) * 0.3);
  c *= 0.9 + 0.2 * hash11(plank + 3.0);
  if (p_planks > 0.5) { float e = min(py, 1.0 - py) * res.y / p_planks; c *= 0.55 + 0.45 * smoothstep(0.0, 3.0, e); }
  return solid(c);
}`,
  });

  gpu({
    id: 'marble', name: 'Marble', category: 'Textures',
    params: [
      P.color('c1', 'Stone color', '#eeeae4'),
      P.color('c2', 'Vein color', '#4a4f5a'),
      P.range('scale', 'Size', 0.3, 4, 0.05, 1),
      P.bool('gold', 'Gold veins', false),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 p = uv * vec2(res.x / res.y, 1.0) * 3.0 / p_scale;
  float w = fbm(p * 1.5) * 5.0;
  float v = abs(sin(p.x * 1.5 + p.y * 0.8 + w));
  float vein = pow(1.0 - v, 9.0) + 0.35 * pow(1.0 - abs(sin(p.y * 3.1 + w * 1.7)), 30.0);
  vec3 base = p_c1 * (0.9 + 0.1 * fbm(p * 4.0));
  vec3 vc = p_gold > 0.5 ? vec3(0.95, 0.75, 0.3) * 1.3 : p_c2;
  return solid(mix(base, vc, clamp(vein, 0.0, 1.0)));
}`,
  });

  gpu({
    id: 'frost', name: 'Frost & Ice', category: 'Textures',
    params: [
      P.color('color', 'Ice color', '#a8e4ff'),
      P.range('amount', 'Frost', 0, 1, 0.05, 0.7),
      P.bool('sparkle', 'Sparkles', true),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 p = uv * vec2(res.x / res.y, 1.0) * 4.0;
  float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float cr = ridged(p * 2.0 + fbm(p) * 0.6);
  float cr2 = ridged(p * 7.0);
  float grow = smoothstep(0.0, 0.5 * p_amount + 0.01, edge);
  float frost = clamp((cr * 0.9 + cr2 * 0.4) - grow * 0.9, 0.0, 1.0);
  frost = pow(frost, 1.6);
  vec3 c = p_color * frost * 1.25 + vec3(1.0) * pow(frost, 4.0) * 0.6;
  if (p_sparkle > 0.5) {
    vec2 g = floor(uv * res / 4.0);
    c += vec3(1.0) * step(0.996, hash21(g)) * pow(0.5 + 0.5 * sin(t * 3.0 + hash21(g + 3.0) * 50.0), 8.0) * frost * 3.0;
  }
  return emit(c);
}`,
  });

  gpu({
    id: 'giftwrap', name: 'Gift Wrap', category: 'Textures',
    params: [
      P.color('paper', 'Paper', '#c8102e'),
      P.color('pattern', 'Pattern', '#f5d76e'),
      P.color('ribbon', 'Ribbon', '#1e7b34'),
      P.select('style', 'Pattern', [{ value: 'dots', label: 'Dots' }, { value: 'stars', label: 'Stars' }, { value: 'stripes', label: 'Stripes' }, { value: 'none', label: 'Plain' }], 'stars'),
      P.range('scale', 'Pattern size', 0.3, 3, 0.05, 1),
      P.bool('bow', 'Ribbon', true),
    ],
    glsl: `
// 5-point star distance (Inigo Quilez, MIT license)
float sdStar5(vec2 p, float r, float rf){
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 px = uv * res;
  float cell = 60.0 * p_scale * max(res.x, res.y) / 600.0;
  vec3 c = p_paper * (0.92 + 0.08 * noise(px * 0.05));
  vec2 g = px / cell; vec2 id = floor(g);
  vec2 f = (fract(g + vec2(mod(id.y, 2.0) * 0.5, 0.0)) - 0.5) * cell;
  float m = 0.0;
  if (is(p_style, 0.0)) m = fill(length(f) - cell * 0.18);
  else if (is(p_style, 1.0)) { vec2 sp = rot2(f, 0.3 * sin(id.x + id.y)); m = fill(sdStar5(vec2(sp.x, -sp.y), cell * 0.28, 0.45)); }
  else if (is(p_style, 2.0)) { float x = (px.x + px.y) / cell; m = fill(abs(fract(x) - 0.5) * cell - cell * 0.12); }
  c = mix(c, p_pattern, m);
  if (p_bow > 0.5) {
    float rw = min(res.x, res.y) * 0.07;
    float rx = abs(px.x - res.x * 0.5), ry = abs(px.y - res.y * 0.5);
    float r = max(fill(rx - rw), fill(ry - rw));
    vec3 rc = p_ribbon * (0.8 + 0.35 * pow(1.0 - min(rx, ry) / rw, 2.0));
    c = mix(c, rc, r);
    float sheen = pow(0.5 + 0.5 * sin((px.x - px.y) / res.y * 3.0 - t * 1.5), 30.0) * 0.25;
    c += sheen * r;
  }
  return solid(c);
}`,
  });

  gpu({
    id: 'lavalamp', name: 'Lava Lamp', category: 'Textures',
    params: [
      P.color('c1', 'Blob color', '#ff4d2e'),
      P.color('c2', 'Top color', '#ffb84d'),
      P.color('bg', 'Liquid color', '#2a0638'),
      P.range('blobs', 'Blobs', 2, 12, 1, 7),
      P.range('size', 'Blob size', 0.3, 2, 0.05, 1),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  float aspect = res.x / res.y;
  vec2 p = vec2(uv.x * aspect, uv.y);
  float field = 0.0;
  float nb = floor(p_blobs + 0.5);
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    if (fi >= nb) break;
    float h = hash11(fi * 7.3 + 1.0);
    vec2 c = vec2((0.15 + 0.7 * hash11(fi * 3.1)) * aspect + 0.08 * sin(t * 0.3 + fi), 0.5 + 0.55 * sin(t * (0.12 + h * 0.15) + fi * 1.9));
    float r = (0.07 + 0.06 * h) * p_size;
    vec2 d = p - c;
    field += r * r / max(dot(d, d), 1e-4);
  }
  float w = fwidth(field) + 0.001;
  float m = smoothstep(1.0 - w, 1.0 + w, field);
  vec3 blob = mix(p_c1, p_c2, 1.0 - uv.y) * (0.9 + 0.25 * smoothstep(1.0, 3.0, field));
  vec3 c = mix(p_bg * (0.8 + 0.4 * (1.0 - uv.y)), blob, m) + p_c1 * smoothstep(0.4, 1.0, field) * (1.0 - m) * 0.3;
  return solid(c);
}`,
  });

  gpu({
    id: 'galaxy', name: 'Galaxy', category: 'Textures',
    params: [
      P.color('c1', 'Core color', '#ffd9a0'),
      P.color('c2', 'Arm color', '#5a6bff'),
      P.range('arms', 'Arms', 1, 6, 1, 3),
      P.range('twist', 'Twist', 0.5, 6, 0.1, 2.8),
      P.range('stars', 'Stars', 0, 1, 0.05, 0.6),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0) * 2.2;
  float r = length(p);
  float a = atan(p.y, p.x);
  float arm = 0.5 + 0.5 * cos(floor(p_arms + 0.5) * (a + log(r + 0.05) * p_twist) - t * 0.4);
  float dust = fbm(vec2(a * 2.0 + t * 0.05, r * 6.0) + arm);
  float dens = pow(arm, 3.0) * exp(-r * 1.6) * (0.5 + dust);
  vec3 c = p_c2 * dens * 1.8 + p_c1 * exp(-r * 7.0) * 1.6;
  c += vec3(0.6, 0.3, 0.8) * pow(dust, 3.0) * exp(-r * 1.2) * 0.5;
  vec2 g = floor(uv * res / 2.0);
  float st = step(1.0 - 0.006 * p_stars, hash21(g)) * (0.6 + 0.4 * sin(t * 3.0 + hash21(g) * 90.0));
  c += vec3(st);
  return emit(c);
}`,
  });

  gpu({
    id: 'caustics', name: 'Pool Water', category: 'Textures',
    params: [
      P.color('c1', 'Light color', '#bff6ff'),
      P.color('c2', 'Water color', '#0b5f8a'),
      P.range('scale', 'Size', 0.3, 3, 0.05, 1),
      P.range('bright', 'Brightness', 0, 2, 0.05, 1),
    ],
    glsl: `
float cellEdge(vec2 p){
  vec2 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 h = hash22(i + o);
    vec2 c = o + 0.5 + 0.4 * sin(h * TAU);
    float d = length(c - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return d2 - d1;
}
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 p = uv * vec2(res.x / res.y, 1.0) * 5.0 / p_scale;
  vec2 w = vec2(fbm(p + t * 0.15), fbm(p + 5.2 - t * 0.12));
  vec2 q = p + w * 1.4 + vec2(t * 0.05, t * 0.03);
  float e1 = cellEdge(q);
  float e2 = cellEdge(q * 1.7 + 3.3 - t * 0.04);
  float l = pow(1.0 - smoothstep(0.0, 0.18, e1), 2.5) + 0.5 * pow(1.0 - smoothstep(0.0, 0.12, e2), 2.5);
  vec3 c = p_c2 * (0.75 + 0.25 * fbm(p * 0.7 - t * 0.05)) + p_c1 * l * p_bright;
  return solid(c);
}`,
  });

  // A "make your own" effect: pick a pattern, a motion and colors. No code needed.
  gpu({
    id: 'maker', name: 'Pattern Maker', category: 'Create',
    params: [
      P.select('pattern', 'Pattern', [
        { value: 'stripes', label: 'Stripes' }, { value: 'rings', label: 'Rings' }, { value: 'checker', label: 'Checkers' },
        { value: 'dots', label: 'Dots' }, { value: 'waves', label: 'Waves' }, { value: 'spiral', label: 'Spiral' },
        { value: 'rays', label: 'Sun rays' }, { value: 'zigzag', label: 'Zigzag' }, { value: 'clouds', label: 'Clouds' },
      ], 'stripes'),
      P.select('motion', 'Motion', [
        { value: 'still', label: 'Still' }, { value: 'slide', label: 'Slide' }, { value: 'spin', label: 'Spin' },
        { value: 'pulse', label: 'Pulse' }, { value: 'zoom', label: 'Zoom' },
      ], 'slide'),
      P.color('c1', 'Color 1', '#00e5ff'),
      P.color('c2', 'Color 2', '#ff2bd6'),
      P.color('bg', 'Background', '#05010f'),
      P.bool('rainbow', 'Rainbow colors', false),
      P.range('count', 'How many', 1, 40, 0.5, 8),
      P.range('size', 'Thickness', 0.05, 1, 0.01, 0.5),
      P.range('soft', 'Softness', 0, 1, 0.01, 0.1),
      P.range('angle', 'Angle', 0, 360, 1, 0),
      P.range('move', 'Motion speed', 0, 3, 0.05, 1),
    ],
    glsl: `
vec4 effect(vec2 uv, vec2 res, float t){
  vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0);
  float mt = t * p_move;
  p = rot2(p, -radians(p_angle) - (is(p_motion, 2.0) ? mt * 0.5 : 0.0));
  if (is(p_motion, 4.0)) p *= 1.0 / (1.0 + 0.35 * fract(mt * 0.15)) ;
  float phase = (is(p_motion, 1.0) || is(p_motion, 4.0)) ? mt * 0.5 : 0.0;
  float n = p_count;
  float v = 0.0, mask = 0.0;
  float soft = p_soft * 0.5;
  if (is(p_pattern, 2.0)) {
    vec2 q = p * n + vec2(phase, 0.0);
    float s = sin(PI * q.x) * sin(PI * q.y);
    float w = max(fwidth(s), soft * 2.0 + 0.001);
    mask = smoothstep(-w, w, s);
    v = floor(q.x) + floor(q.y);
  } else if (is(p_pattern, 3.0)) {
    vec2 q = p * n + vec2(phase, phase * 0.3);
    vec2 f = fract(q) - 0.5;
    float d = length(f) - p_size * 0.5;
    float w = max(fwidth(d), soft * 0.5 + 0.0005);
    mask = 1.0 - smoothstep(-w, w, d);
    v = floor(q.x) * 3.0 + floor(q.y);
  } else {
    float r = length(p), a = atan(p.y, p.x);
    if (is(p_pattern, 0.0)) v = p.x * n;
    else if (is(p_pattern, 1.0)) v = r * n * 2.0;
    else if (is(p_pattern, 4.0)) v = (p.y + 0.08 * sin(p.x * 9.0 + mt * 1.5)) * n;
    else if (is(p_pattern, 5.0)) v = a / TAU * floor(max(n * 0.25, 1.0)) * 2.0 + r * n * 2.0;
    else if (is(p_pattern, 6.0)) v = a / TAU * floor(n) * 2.0;
    else if (is(p_pattern, 7.0)) v = p.y * n + abs(fract(p.x * n * 0.5) - 0.5) * 2.0;
    else v = fbm(p * n * 0.4 + vec2(mt * 0.1, 0.0)) * 3.0;
    v -= phase;
    float d = abs(fract(v) - 0.5) * 2.0;
    float w = max(fwidth(d) * 0.75, soft) + 0.0005;
    mask = 1.0 - smoothstep(p_size - w, p_size + w, d);
    v = floor(v + 0.5);
  }
  vec3 col = mod(abs(v), 2.0) < 0.5 ? p_c1 : p_c2;
  if (p_rainbow > 0.5) col = hsv2rgb(vec3(fract(v * 0.13 + mt * 0.05), 0.85, 1.0));
  vec3 c = mix(p_bg, col, mask);
  if (is(p_motion, 3.0)) c *= 0.55 + 0.45 * (0.5 + 0.5 * sin(mt * 3.0));
  return solid(c);
}`,
  });

  // ---------- registry ----------
  const byId = new Map(list.map((e) => [e.id, e]));
  const CATEGORY_ORDER = ['Create', 'Lines', 'Holiday', 'Textures', 'Color', 'Nature', 'Party', 'Music', 'Text & Media', 'Tools'];

  // ---------- custom shader effects (written by the user) ----------
  // Settings are declared with comment lines at the top of the code:
  //   //@ color  tint   #ff3366        Tint color
  //   //@ slider amount 0 1 0.5        Amount
  //   //@ toggle sparkle on            Sparkle
  // and are used in the code as p_tint, p_amount, p_sparkle.
  const CUSTOM_PREFIX = 'custom:';
  const custom = new Map(); // id -> def
  const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,23}$/;

  function parseShaderParams(glsl) {
    const params = [];
    const errors = [];
    const seen = new Set();
    String(glsl || '').split('\n').forEach((line, i) => {
      const m = line.match(/^\s*\/\/@\s*(\w+)\s+(.*)$/);
      if (!m) return;
      const kind = m[1].toLowerCase();
      const parts = m[2].trim().split(/\s+/);
      const key = parts[0];
      const err = (msg) => errors.push({ line: i + 1, msg });
      if (!key || !KEY_RE.test(key)) return err(`Setting name "${key || ''}" must start with a letter and use only letters, numbers and _`);
      if (seen.has(key)) return err(`There are two settings called "${key}"`);
      if (params.length >= 16) return err('At most 16 settings');
      let p;
      if (kind === 'color') {
        const def = /^#[0-9a-f]{6}$/i.test(parts[1] || '') ? parts[1].toLowerCase() : null;
        if (!def) return err('Write a color like: //@ color tint #ff3366 Tint');
        p = P.color(key, parts.slice(2).join(' ') || key, def);
      } else if (kind === 'slider') {
        const [min, max, d] = parts.slice(1, 4).map(Number);
        if (![min, max, d].every(isFinite) || max <= min) return err('Write a slider like: //@ slider amount 0 1 0.5 Amount');
        p = P.range(key, parts.slice(4).join(' ') || key, min, max, +((max - min) / 200).toPrecision(2), clamp(d, min, max));
      } else if (kind === 'toggle') {
        const on = /^(on|true|yes|1)$/i.test(parts[1] || '');
        const hasDef = /^(on|off|true|false|yes|no|1|0)$/i.test(parts[1] || '');
        p = P.bool(key, parts.slice(hasDef ? 2 : 1).join(' ') || key, on);
      } else {
        return err(`Unknown setting type "${kind}". Use color, slider or toggle.`);
      }
      seen.add(key);
      params.push(p);
    });
    return { params, errors };
  }

  // Keep the custom effects in step with the show. Effects whose code did not
  // change keep the same object, so nothing is recompiled.
  function setCustom(items) {
    const keep = new Set();
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || typeof it.id !== 'string') continue;
      const id = CUSTOM_PREFIX + it.id;
      keep.add(id);
      let d = custom.get(id);
      if (!d || d.glsl !== it.glsl) {
        const parsed = parseShaderParams(it.glsl);
        d = { id, name: it.name || 'My shader', category: 'My Effects', gpu: true, custom: true, glsl: String(it.glsl || ''), params: parsed.params, paramErrors: parsed.errors };
        custom.set(id, d);
      }
      d.name = it.name || 'My shader';
    }
    for (const id of [...custom.keys()]) if (!keep.has(id)) custom.delete(id);
  }

  function customList() { return [...custom.values()]; }

  // Turn a built-in GPU effect into editable code (a starting point for your own).
  function toCode(id) {
    const fx = get(id);
    if (!fx.gpu) return null;
    const lines = [`// ${fx.name}: your own copy. Change anything you like!`];
    for (const p of fx.params) {
      if (p.type === 'color') lines.push(`//@ color ${p.key} ${p.default} ${p.label}`);
      else if (p.type === 'range') lines.push(`//@ slider ${p.key} ${p.min} ${p.max} ${p.default} ${p.label}`);
      else if (p.type === 'bool') lines.push(`//@ toggle ${p.key} ${p.default ? 'on' : 'off'} ${p.label}`);
      else if (p.type === 'select') {
        const i = Math.max(0, p.options.findIndex((o) => (typeof o === 'object' ? o.value : o) === p.default));
        lines.push(`//@ slider ${p.key} 0 ${p.options.length - 1} ${i} ${p.label} (${p.options.map((o) => (typeof o === 'object' ? o.label : o)).join(' / ')})`);
      }
    }
    return lines.join('\n') + '\n' + fx.glsl.replace(/^\n+/, '');
  }

  function get(id) { return byId.get(id) || custom.get(id) || byId.get('solid'); }
  function has(id) { return byId.has(id) || custom.has(id); }

  function withDefaults(id, params) {
    const fx = get(id);
    const out = {};
    for (const s of fx.params) out[s.key] = s.default;
    if (params) for (const k in params) if (params[k] !== undefined) out[k] = params[k];
    return out;
  }

  // Plain data copy of the schema (safe to JSON / send over the network)
  function meta() {
    return list.map((e) => ({ id: e.id, name: e.name, category: e.category, gpu: !!e.gpu, params: e.params }));
  }

  return { list, get, has, withDefaults, meta, setCustom, customList, parseShaderParams, toCode, CUSTOM_PREFIX, CATEGORY_ORDER, PALETTES, GLSL_LIB, util: { rgb, rgba, mix, hsl, clamp, lerp, fract, hash } };
});
