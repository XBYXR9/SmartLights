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

  // ---------- classic "doom style" fire simulation (shared by fire + fireplace) ----------
  const FIRE_RGB = [
    [7, 7, 7], [31, 7, 7], [47, 15, 7], [71, 15, 7], [87, 23, 7], [103, 31, 7], [119, 31, 7], [143, 39, 7],
    [159, 47, 7], [175, 63, 7], [191, 71, 7], [199, 71, 7], [223, 79, 7], [223, 87, 7], [223, 87, 7], [215, 95, 7],
    [215, 95, 7], [215, 103, 15], [207, 111, 15], [207, 119, 15], [207, 127, 15], [207, 135, 23], [199, 135, 23],
    [199, 143, 23], [199, 151, 31], [191, 159, 31], [191, 159, 31], [191, 167, 39], [191, 167, 39], [191, 175, 47],
    [183, 175, 47], [183, 183, 47], [183, 183, 55], [207, 207, 111], [223, 223, 159], [239, 239, 199], [255, 255, 255],
  ];
  function firePalette(kind) {
    return FIRE_RGB.map(([r, g, b], i) => {
      const a = i === 0 ? 0 : Math.min(255, i * 22);
      switch (kind) {
        case 'blue': return [b, g, r, a];
        case 'green': return [g, r, b, a];
        case 'purple': return [r, b, Math.min(255, g + r * 0.6) | 0, a];
        default: return [r, g, b, a];
      }
    });
  }
  function fireSim(state, cols, rows, intensity, height, steps, palette) {
    if (!state.fire || state.fire.cols !== cols || state.fire.rows !== rows) {
      const c = makeCanvas(cols, rows);
      state.fire = { cols, rows, buf: new Float32Array(cols * (rows + 2)), canvas: c, img: c.getContext('2d').createImageData(cols, rows) };
    }
    const f = state.fire;
    const { buf } = f;
    const top = 36;
    const R = rows + 2;
    // cooling per row so flames reach about `height` of the area
    const cool = (top / Math.max(1, clamp(height, 0.05, 1) * rows)) * 0.9;
    for (let s = 0; s < steps; s++) {
      // hot, flickering fuel in the two bottom rows
      for (let x = 0; x < cols; x++) {
        const hot = Math.random() < 0.55 ? top * 1.25 : top * 0.35;
        buf[(R - 1) * cols + x] = hot * intensity;
        buf[(R - 2) * cols + x] = buf[(R - 2) * cols + x] * 0.5 + hot * intensity * 0.5;
      }
      // each pixel = average of the pixels below it, minus some cooling
      for (let y = 0; y < R - 2; y++) {
        const row = y * cols, b1 = (y + 1) * cols, b2 = (y + 2) * cols;
        for (let x = 0; x < cols; x++) {
          const xl = x > 0 ? x - 1 : x, xr = x < cols - 1 ? x + 1 : x;
          const v = (buf[b1 + xl] + buf[b1 + x] + buf[b1 + xr] + buf[b2 + x]) * 0.25 - cool * (0.4 + Math.random() * 1.2);
          buf[row + x] = v > 0 ? v : 0;
        }
      }
    }
    const data = f.img.data;
    for (let i = 0; i < cols * rows; i++) {
      const c = palette[Math.min(top, buf[i] | 0)];
      const o = i * 4;
      data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = c[3];
    }
    f.canvas.getContext('2d').putImageData(f.img, 0, 0);
    return f.canvas;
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

  // ---- Neon grid (the classic projection mapping look) ----
  def({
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
    draw(ctx, w, h, t, p) {
      const s = Math.max(w, h) / 600;
      const lw = p.lineWidth * s;
      const cols = Math.round(p.cols), rows = Math.round(p.rows);
      let build = 1;
      if (p.anim === 'build') build = clamp(fract(t * 0.25) * 1.4, 0, 1);

      if (p.anim === 'cells') {
        for (let i = 0; i < cols; i++) {
          for (let j = 0; j < rows; j++) {
            const ph = hash(i * 31 + j * 17);
            const a = Math.pow(Math.max(0, Math.sin(t * (0.8 + ph) + ph * TAU)), 12);
            if (a < 0.02) continue;
            ctx.fillStyle = rgba(p.accent, a * 0.55);
            ctx.fillRect((i / cols) * w, (j / rows) * h, w / cols, h / rows);
          }
        }
      }

      ctx.beginPath();
      const i0 = p.border ? 0 : 1;
      for (let i = i0; i <= cols - (p.border ? 0 : 1); i++) {
        const x = clamp((i / cols) * w, lw / 2, w - lw / 2);
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h * build);
      }
      for (let j = i0; j <= rows - (p.border ? 0 : 1); j++) {
        const y = clamp((j / rows) * h, lw / 2, h - lw / 2);
        ctx.moveTo(0, y);
        ctx.lineTo(w * build, y);
      }
      let color = p.color;
      if (p.anim === 'breathe') {
        ctx.globalAlpha = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 2));
      }
      neonStroke(ctx, color, lw, p.glow);
      ctx.globalAlpha = 1;

      if (p.anim === 'sweepX' || p.anim === 'sweepY') {
        const horiz = p.anim === 'sweepX';
        const len = horiz ? w : h;
        const pos = fract(t * 0.35) * len * 1.6 - len * 0.3;
        const band = len * 0.18;
        const g = horiz
          ? ctx.createLinearGradient(pos - band, 0, pos + band, 0)
          : ctx.createLinearGradient(0, pos - band, 0, pos + band);
        g.addColorStop(0, rgba(p.accent, 0));
        g.addColorStop(0.5, rgba(p.accent, 1));
        g.addColorStop(1, rgba(p.accent, 0));
        ctx.globalCompositeOperation = 'source-atop';
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'source-over';
      }
    },
  });

  // ---- Outline chase ----
  def({
    id: 'chase', name: 'Outline Chase', category: 'Lines',
    params: [
      P.color('color', 'Color', '#ff2a6d'),
      P.color('color2', 'Base color', '#3a0a1a'),
      P.range('lineWidth', 'Thickness', 1, 40, 1, 8),
      P.range('segments', 'Dashes', 2, 60, 1, 14),
      P.range('glow', 'Glow', 0, 1, 0.05, 0.8),
      P.bool('inner', 'Inner frame', true),
    ],
    draw(ctx, w, h, t, p) {
      const s = Math.max(w, h) / 600;
      const lw = p.lineWidth * s;
      const frames = p.inner ? [0, 1] : [0];
      for (const k of frames) {
        const inset = lw / 2 + k * lw * 3;
        if (inset * 2 >= Math.min(w, h)) continue;
        const pw = w - inset * 2, ph = h - inset * 2;
        const perim = 2 * (pw + ph);
        const seg = perim / (Math.round(p.segments) * 2);
        ctx.beginPath();
        ctx.rect(inset, inset, pw, ph);
        ctx.setLineDash([]);
        ctx.strokeStyle = p.color2;
        ctx.lineWidth = lw;
        ctx.stroke();
        ctx.setLineDash([seg, seg]);
        ctx.lineDashOffset = (k ? 1 : -1) * t * perim * 0.08;
        neonStroke(ctx, p.color, lw, p.glow);
      }
      ctx.setLineDash([]);
    },
  });

  // ---- Solid color ----
  def({
    id: 'solid', name: 'Solid Color', category: 'Color',
    params: [P.color('color', 'Color', '#ffffff')],
    draw(ctx, w, h, t, p) {
      ctx.fillStyle = p.color;
      ctx.fillRect(0, 0, w, h);
    },
  });

  // ---- Moving gradient ----
  def({
    id: 'gradient', name: 'Gradient Flow', category: 'Color',
    params: [
      P.color('c1', 'Color 1', '#ff0080'),
      P.color('c2', 'Color 2', '#7928ca'),
      P.color('c3', 'Color 3', '#00d4ff'),
      P.range('angle', 'Angle', 0, 360, 1, 30),
      P.range('flow', 'Flow speed', 0, 2, 0.05, 0.3),
    ],
    draw(ctx, w, h, t, p) {
      const L = Math.hypot(w, h);
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate((p.angle * Math.PI) / 180);
      const off = fract(t * p.flow * 0.25) * L;
      for (let k = -2; k <= 1; k++) {
        const x0 = k * L + off - L / 2;
        const g = ctx.createLinearGradient(x0, 0, x0 + L, 0);
        g.addColorStop(0, p.c1);
        g.addColorStop(0.333, p.c2);
        g.addColorStop(0.666, p.c3);
        g.addColorStop(1, p.c1);
        ctx.fillStyle = g;
        ctx.fillRect(x0, -L, L + 1, L * 2);
      }
      ctx.restore();
    },
  });

  // ---- Rainbow ----
  def({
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
    draw(ctx, w, h, t, p) {
      const base = t * 60;
      if (p.dir === 'all') {
        ctx.fillStyle = hsl(base, p.sat, p.light);
        ctx.fillRect(0, 0, w, h);
        return;
      }
      if (p.dir === 'r') {
        const R = Math.hypot(w, h) / 2;
        const n = 60;
        for (let i = n; i > 0; i--) {
          ctx.beginPath();
          ctx.arc(w / 2, h / 2, (i / n) * R, 0, TAU);
          ctx.fillStyle = hsl(base - (i / n) * 360 * p.scale, p.sat, p.light);
          ctx.fill();
        }
        return;
      }
      const n = 120;
      ctx.save();
      let len = w;
      if (p.dir === 'v') { len = h; }
      if (p.dir === 'd') {
        len = Math.hypot(w, h);
        ctx.translate(w / 2, h / 2);
        ctx.rotate(Math.PI / 4);
        ctx.translate(-len / 2, -len / 2);
      }
      const step = len / n;
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = hsl(base + (i / n) * 360 * p.scale, p.sat, p.light);
        if (p.dir === 'v') ctx.fillRect(0, i * step, w, step + 1);
        else if (p.dir === 'd') ctx.fillRect(i * step, 0, step + 1, len);
        else ctx.fillRect(i * step, 0, step + 1, h);
      }
      ctx.restore();
    },
  });

  // ---- Pulse / breathe ----
  def({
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
    draw(ctx, w, h, t, p, env) {
      let v;
      if (p.beat && env.audio && env.audio.level > 0.01) {
        v = clamp(env.audio.beat * 0.8 + env.audio.level * 0.6, 0, 1);
      } else {
        const x = fract(t * p.rate);
        if (p.wave === 'heart') v = Math.max(Math.exp(-Math.pow((x - 0.1) * 18, 2)), 0.7 * Math.exp(-Math.pow((x - 0.3) * 18, 2)));
        else if (p.wave === 'saw') v = 1 - x;
        else v = 0.5 - 0.5 * Math.cos(x * TAU);
      }
      ctx.fillStyle = mix(p.c2, p.c1, v);
      ctx.fillRect(0, 0, w, h);
    },
  });

  // ---- Strobe ----
  def({
    id: 'strobe', name: 'Strobe', category: 'Color',
    params: [
      P.color('color', 'Color', '#ffffff'),
      P.range('rate', 'Flashes / second', 0.5, 20, 0.5, 6),
      P.range('duty', 'Flash length', 0.05, 0.9, 0.05, 0.2),
      P.bool('random', 'Random colors', false),
    ],
    draw(ctx, w, h, t, p) {
      const x = t * p.rate;
      if (fract(x) > p.duty) return;
      ctx.fillStyle = p.random ? hsl(hash(Math.floor(x)) * 360, 100, 55) : p.color;
      ctx.fillRect(0, 0, w, h);
    },
  });

  // ---- Scanner bar ----
  def({
    id: 'scanner', name: 'Scanner', category: 'Lines',
    params: [
      P.color('color', 'Color', '#00ffc8'),
      P.select('dir', 'Direction', [{ value: 'h', label: 'Left / right' }, { value: 'v', label: 'Up / down' }], 'h'),
      P.range('size', 'Bar size', 0.02, 0.5, 0.01, 0.08),
      P.bool('bounce', 'Bounce', true),
      P.range('trail', 'Trail', 0, 1, 0.05, 0.6),
      P.range('bars', 'Bars', 1, 6, 1, 1),
    ],
    draw(ctx, w, h, t, p) {
      const horiz = p.dir === 'h';
      const len = horiz ? w : h;
      const cross = horiz ? h : w;
      const size = p.size * len;
      const nb = Math.round(p.bars);
      for (let b = 0; b < nb; b++) {
        const ph = t * 0.5 + b / nb;
        const trailN = Math.round(p.trail * 10);
        for (let k = trailN; k >= 0; k--) {
          const tt = ph - k * 0.012;
          let x = p.bounce ? 1 - Math.abs(1 - 2 * fract(tt)) : fract(tt);
          const pos = x * (len + size) - size;
          const a = k === 0 ? 1 : (1 - k / (trailN + 1)) * 0.35;
          const g = horiz ? ctx.createLinearGradient(pos, 0, pos + size, 0) : ctx.createLinearGradient(0, pos, 0, pos + size);
          g.addColorStop(0, rgba(p.color, 0));
          g.addColorStop(0.5, rgba(p.color, a));
          g.addColorStop(1, rgba(p.color, 0));
          ctx.fillStyle = g;
          if (horiz) ctx.fillRect(pos, 0, size, cross);
          else ctx.fillRect(0, pos, cross, size);
        }
      }
    },
  });

  // ---- Candy cane stripes ----
  def({
    id: 'stripes', name: 'Candy Stripes', category: 'Holiday',
    params: [
      P.color('c1', 'Stripe color', '#ff1a2e'),
      P.color('c2', 'Second color', '#ffffff'),
      P.range('width', 'Stripe width', 0.02, 0.5, 0.01, 0.08),
      P.range('angle', 'Angle', -80, 80, 1, 45),
      P.range('flow', 'Move speed', -2, 2, 0.05, 0.3),
    ],
    draw(ctx, w, h, t, p) {
      const L = Math.hypot(w, h);
      const sw = p.width * Math.max(w, h);
      ctx.fillStyle = p.c2;
      ctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate((p.angle * Math.PI) / 180);
      const off = (t * p.flow * sw * 2) % (sw * 2);
      ctx.fillStyle = p.c1;
      for (let x = -L - sw * 2 + off; x < L; x += sw * 2) ctx.fillRect(x, -L, sw, L * 2);
      ctx.restore();
    },
  });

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

  // ---- Snow ----
  def({
    id: 'snow', name: 'Snowfall', category: 'Holiday',
    params: [
      P.range('amount', 'Amount', 20, 1000, 10, 250),
      P.range('size', 'Flake size', 0.3, 4, 0.1, 1),
      P.range('wind', 'Wind', -3, 3, 0.1, 0.4),
      P.color('color', 'Color', '#ffffff'),
      P.color('bg', 'Sky color', '#000000'),
      P.bool('ground', 'Snow on the ground', true),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      const n = Math.round(p.amount);
      if (!st.flakes || st.flakes.length !== n) {
        const R = rng(12345);
        st.flakes = Array.from({ length: n }, () => ({ x: R(), y: R(), z: 0.3 + R() * 0.7, ph: R() * TAU }));
      }
      if (p.bg !== '#000000') { ctx.fillStyle = p.bg; ctx.fillRect(0, 0, w, h); }
      const s = Math.max(w, h) / 600;
      ctx.fillStyle = p.color;
      for (const f of st.flakes) {
        f.y += env.dt * 0.08 * (0.4 + f.z);
        f.x += env.dt * (p.wind * 0.05 * f.z + Math.sin(t * 1.3 + f.ph) * 0.01);
        if (f.y > 1.02) { f.y = -0.02; f.x = Math.random(); }
        if (f.x > 1.02) f.x -= 1.04; else if (f.x < -0.02) f.x += 1.04;
        const r = (0.8 + f.z * 2.2) * s * p.size;
        ctx.globalAlpha = 0.35 + f.z * 0.65;
        ctx.beginPath();
        ctx.arc(f.x * w, f.y * h, r, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (p.ground) {
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += w / 30) ctx.lineTo(x, h - h * (0.06 + 0.025 * Math.sin(x / w * 9) + 0.015 * Math.sin(x / w * 23)));
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fillStyle = p.color;
        ctx.fill();
      }
    },
  });

  // ---- Fire ----
  def({
    id: 'fire', name: 'Fire', category: 'Nature',
    params: [
      P.range('intensity', 'Intensity', 0, 1, 0.01, 1),
      P.range('height', 'Flame height', 0.1, 1, 0.01, 0.6),
      P.select('palette', 'Color', [
        { value: 'classic', label: 'Classic' }, { value: 'blue', label: 'Blue' },
        { value: 'green', label: 'Green' }, { value: 'purple', label: 'Purple' },
      ], 'classic'),
      P.range('detail', 'Detail', 40, 200, 4, 96),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      if (st.pal !== p.palette) { st.palette = firePalette(p.palette); st.pal = p.palette; }
      const cols = Math.round(p.detail);
      const rows = clamp(Math.round((cols * h) / w), 16, 160);
      st.acc = (st.acc || 0) + env.dt * 30;
      const steps = Math.min(4, Math.floor(st.acc));
      st.acc -= steps;
      const c = fireSim(st, cols, rows, p.intensity, p.height, steps, st.palette);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(c, 0, 0, w, h);
    },
  });

  // ---- Fireplace ----
  def({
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
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      if (!st.palette) st.palette = firePalette('classic');
      // bricks are cached; only redrawn when size/params change
      const key = [w, h, p.brick, p.mortar, p.brickRows].join('|');
      if (st.brickKey !== key) {
        st.brickKey = key;
        st.bricks = makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
        const b = st.bricks.getContext('2d');
        b.fillStyle = p.mortar;
        b.fillRect(0, 0, w, h);
        const rows = Math.round(p.brickRows);
        const bh = h / rows, bw = bh * 2.2, gap = Math.max(1, bh * 0.1);
        const R = rng(99);
        for (let j = 0; j < rows; j++) {
          const off = j % 2 ? bw / 2 : 0;
          for (let x = -off; x < w; x += bw) {
            const v = 0.75 + R() * 0.4;
            const c = rgb(p.brick);
            b.fillStyle = `rgb(${clamp(c[0] * v, 0, 255) | 0},${clamp(c[1] * v, 0, 255) | 0},${clamp(c[2] * v, 0, 255) | 0})`;
            b.fillRect(x + gap / 2, j * bh + gap / 2, bw - gap, bh - gap);
          }
        }
      }
      ctx.drawImage(st.bricks, 0, 0, w, h);

      const ow = w * p.openW, oh = h * p.openH;
      const ox = (w - ow) / 2, oy = h - oh;
      // opening with arch
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ox, h);
      ctx.lineTo(ox, oy + ow * 0.2);
      ctx.quadraticCurveTo(w / 2, oy - ow * 0.08, ox + ow, oy + ow * 0.2);
      ctx.lineTo(ox + ow, h);
      ctx.closePath();
      ctx.fillStyle = '#050201';
      ctx.fill();
      ctx.clip();
      st.acc = (st.acc || 0) + env.dt * 30;
      const steps = Math.min(4, Math.floor(st.acc));
      st.acc -= steps;
      const cols = 64, rows = clamp(Math.round((cols * oh) / ow), 16, 120);
      const fire = fireSim(st, cols, rows, p.intensity, 0.75, steps, st.palette);
      ctx.drawImage(fire, ox, oy + oh * 0.05, ow, oh * 0.95);
      // logs
      ctx.fillStyle = '#3b2314';
      const lh = oh * 0.07;
      ctx.fillRect(ox + ow * 0.18, h - lh * 1.6, ow * 0.64, lh);
      ctx.fillStyle = '#4a2c18';
      ctx.fillRect(ox + ow * 0.25, h - lh * 2.4, ow * 0.5, lh);
      ctx.restore();

      // warm flicker on bricks
      const flick = 0.55 + 0.25 * Math.sin(t * 13) * Math.sin(t * 7.3) + 0.15 * Math.sin(t * 23);
      const g = ctx.createRadialGradient(w / 2, h, 0, w / 2, h, Math.max(w, h) * 0.75);
      g.addColorStop(0, `rgba(255,140,40,${0.35 * flick * p.intensity})`);
      g.addColorStop(1, 'rgba(255,140,40,0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';

      if (p.mantel) {
        const my = oy - h * 0.12;
        ctx.fillStyle = '#e8e0d4';
        ctx.fillRect(0, Math.max(0, my), w, h * 0.05);
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(0, Math.max(0, my) + h * 0.05, w, h * 0.012);
        if (p.stockings) {
          const colors = ['#d4202a', '#1d8a3a', '#d4202a'];
          for (let i = 0; i < 3; i++) {
            const sx = w * (0.25 + i * 0.25);
            const sy = Math.max(0, my) + h * 0.05;
            const sw = w * 0.055, sh = h * 0.16;
            const sway = Math.sin(t * 1.2 + i) * sw * 0.05;
            ctx.save();
            ctx.translate(sx + sway, sy);
            ctx.fillStyle = colors[i];
            ctx.beginPath();
            ctx.moveTo(-sw / 2, sh * 0.15);
            ctx.lineTo(-sw / 2, sh * 0.8);
            ctx.quadraticCurveTo(-sw / 2, sh, -sw * 0.1, sh);
            ctx.lineTo(sw * 0.9, sh);
            ctx.quadraticCurveTo(sw * 1.2, sh * 0.82, sw * 0.6, sh * 0.72);
            ctx.lineTo(sw / 2, sh * 0.72);
            ctx.lineTo(sw / 2, sh * 0.15);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(-sw * 0.6, 0, sw * 1.2, sh * 0.2);
            ctx.restore();
          }
        }
      }
    },
  });

  // ---- Twinkling stars ----
  def({
    id: 'twinkle', name: 'Twinkle Stars', category: 'Holiday',
    params: [
      P.range('count', 'Stars', 10, 600, 5, 120),
      P.color('color', 'Color', '#fff6d0'),
      P.bool('multi', 'Multicolor', false),
      P.range('size', 'Size', 0.3, 4, 0.1, 1.2),
      P.range('rate', 'Twinkle speed', 0.1, 5, 0.1, 1.5),
    ],
    draw(ctx, w, h, t, p) {
      const n = Math.round(p.count);
      const s = (Math.max(w, h) / 600) * p.size;
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < n; i++) {
        const x = hash(i * 3.1) * w, y = hash(i * 7.7 + 1) * h;
        const b = Math.pow(0.5 + 0.5 * Math.sin(t * p.rate * (0.5 + hash(i)) + hash(i + 9) * TAU), 3);
        const color = p.multi ? hsl(hash(i * 13) * 360, 90, 65) : p.color;
        const r = (1 + hash(i * 5) * 2.5) * s;
        ctx.fillStyle = rgba(color.startsWith('#') ? color : '#ffffff', 1);
        if (!color.startsWith('#')) ctx.fillStyle = color;
        ctx.globalAlpha = b;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
        if (b > 0.6) {
          ctx.globalAlpha = (b - 0.6) * 1.5;
          ctx.fillRect(x - r * 4, y - r * 0.2, r * 8, r * 0.4);
          ctx.fillRect(x - r * 0.2, y - r * 4, r * 0.4, r * 8);
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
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

  // ---- Plasma ----
  const PLASMA_PALS = ['rainbow', 'ocean', 'lava', 'neon', 'christmas', 'icy'];
  def({
    id: 'plasma', name: 'Plasma', category: 'Color',
    params: [
      P.select('palette', 'Colors', paletteOptions(PLASMA_PALS), 'neon'),
      P.range('scale', 'Size', 0.2, 4, 0.05, 1),
    ],
    draw(ctx, w, h, t, p, env) {
      const st = env.state;
      const cols = 64, rows = clamp(Math.round((64 * h) / w), 8, 128);
      if (!st.c || st.c.width !== cols || st.c.height !== rows) {
        st.c = makeCanvas(cols, rows);
        st.img = st.c.getContext('2d').createImageData(cols, rows);
      }
      if (st.palName !== p.palette) {
        const list = PALETTES[p.palette] || PALETTES.rainbow;
        st.lut = new Uint8Array(256 * 3);
        for (let i = 0; i < 256; i++) {
          const c = mix(list[Math.floor((i / 256) * list.length) % list.length], list[(Math.floor((i / 256) * list.length) + 1) % list.length], fract((i / 256) * list.length));
          const m = c.match(/\d+/g);
          st.lut[i * 3] = +m[0]; st.lut[i * 3 + 1] = +m[1]; st.lut[i * 3 + 2] = +m[2];
        }
        st.palName = p.palette;
      }
      const d = st.img.data, lut = st.lut;
      const k = 6 / p.scale;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const u = (x / cols) * k, v = (y / rows) * k * (h / w);
          let val = Math.sin(u + t) + Math.sin(v * 1.3 - t * 0.8) + Math.sin((u + v) * 0.7 + t * 0.6) + Math.sin(Math.hypot(u - k / 2, v - k / 2) * 1.5 - t);
          const i = ((((val + 4) / 8) * 255 + t * 20) & 255) * 3;
          const o = (y * cols + x) * 4;
          d[o] = lut[i]; d[o + 1] = lut[i + 1]; d[o + 2] = lut[i + 2]; d[o + 3] = 255;
        }
      }
      st.c.getContext('2d').putImageData(st.img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(st.c, 0, 0, w, h);
    },
  });

  // ---- Aurora ----
  def({
    id: 'aurora', name: 'Northern Lights', category: 'Nature',
    params: [
      P.color('c1', 'Color 1', '#24ff9c'),
      P.color('c2', 'Color 2', '#7a3cff'),
      P.range('bands', 'Curtains', 1, 6, 1, 3),
      P.range('height', 'Height', 0.2, 1, 0.01, 0.6),
    ],
    draw(ctx, w, h, t, p) {
      ctx.globalCompositeOperation = 'lighter';
      const nb = Math.round(p.bands);
      const step = Math.max(2, w / 160);
      for (let b = 0; b < nb; b++) {
        const color = mix(p.c1, p.c2, nb > 1 ? b / (nb - 1) : 0);
        const base = h * (0.45 + 0.35 * (b / Math.max(1, nb)));
        for (let x = 0; x < w; x += step) {
          const u = x / w;
          const y = base + h * 0.12 * Math.sin(u * 5 + t * 0.6 + b * 2) + h * 0.05 * Math.sin(u * 13 - t * 1.1 + b);
          const len = h * p.height * (0.5 + 0.5 * Math.sin(u * 9 + t * 0.9 + b * 3));
          const a = 0.18 + 0.15 * Math.sin(u * 21 + t * 2 + b);
          const g = ctx.createLinearGradient(0, y - len, 0, y);
          g.addColorStop(0, 'rgba(0,0,0,0)');
          g.addColorStop(0.8, color.replace('rgb', 'rgba').replace(')', `,${a})`));
          g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          ctx.fillRect(x, y - len, step + 1, len);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    },
  });

  // ---- Waves ----
  def({
    id: 'waves', name: 'Ocean Waves', category: 'Nature',
    params: [
      P.color('c1', 'Top color', '#00c8ff'),
      P.color('c2', 'Deep color', '#001a66'),
      P.range('layers', 'Layers', 1, 6, 1, 3),
      P.range('freq', 'Waviness', 0.5, 8, 0.1, 2),
      P.range('amp', 'Wave height', 0.01, 0.3, 0.01, 0.08),
      P.range('level', 'Water level', 0, 1, 0.01, 0.4),
    ],
    draw(ctx, w, h, t, p) {
      const nl = Math.round(p.layers);
      for (let l = 0; l < nl; l++) {
        const k = nl > 1 ? l / (nl - 1) : 0;
        const base = h * (p.level + k * (1 - p.level) * 0.6);
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += w / 60) {
          const u = x / w;
          const y = base + h * p.amp * Math.sin(u * TAU * p.freq + t * (1 + l * 0.4) + l * 1.7);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fillStyle = mix(p.c1, p.c2, k);
        ctx.globalAlpha = 0.55 + 0.45 * k;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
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

  // ---------- registry ----------
  const byId = new Map(list.map((e) => [e.id, e]));
  const CATEGORY_ORDER = ['Lines', 'Holiday', 'Color', 'Nature', 'Party', 'Music', 'Text & Media', 'Tools'];

  function get(id) { return byId.get(id) || byId.get('solid'); }

  function withDefaults(id, params) {
    const fx = get(id);
    const out = {};
    for (const s of fx.params) out[s.key] = s.default;
    if (params) for (const k in params) if (params[k] !== undefined) out[k] = params[k];
    return out;
  }

  // Plain data copy of the schema (safe to JSON / send over the network)
  function meta() {
    return list.map((e) => ({ id: e.id, name: e.name, category: e.category, params: e.params }));
  }

  return { list, get, withDefaults, meta, CATEGORY_ORDER, PALETTES, util: { rgb, rgba, mix, hsl, clamp, lerp, fract, hash } };
});
