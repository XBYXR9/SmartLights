/*
 * SmartLights "make it your own" tools for the control window:
 *  - ready-made outlines for custom shapes
 *  - color sets (palettes) and how to put them on an effect
 *  - the shader code editor with live preview and friendly errors
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------- shape outlines
  const r4 = (v) => +v.toFixed(4);
  function star(n = 5, inner = 0.42) {
    const pts = [];
    for (let i = 0; i < n * 2; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / n, r = i % 2 ? 0.48 * inner : 0.48;
      pts.push([r4(0.5 + Math.cos(a) * r), r4(0.53 + Math.sin(a) * r)]);
    }
    return pts;
  }
  function heart() {
    const pts = [];
    for (let i = 0; i < 28; i++) {
      const t = (i / 28) * Math.PI * 2;
      const x = 16 * Math.pow(Math.sin(t), 3);
      const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
      pts.push([r4(0.5 + x / 34), r4(0.45 - y / 34)]);
    }
    return pts;
  }
  function arch() {
    const pts = [[0.02, 0.98]];
    for (let i = 0; i <= 14; i++) {
      const a = Math.PI + (i / 14) * Math.PI;
      pts.push([r4(0.5 + Math.cos(a) * 0.48), r4(0.5 + Math.sin(a) * 0.48)]);
    }
    pts.push([0.98, 0.98]);
    return pts;
  }
  function polygon(n, rot = -Math.PI / 2) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = rot + (i / n) * Math.PI * 2;
      pts.push([r4(0.5 + Math.cos(a) * 0.48), r4(0.5 + Math.sin(a) * 0.48)]);
    }
    return pts;
  }
  function moon() {
    const pts = [];
    for (let i = 0; i <= 16; i++) { const a = Math.PI * 0.35 + (i / 16) * Math.PI * 1.3; pts.push([r4(0.5 + Math.cos(a) * 0.46), r4(0.5 + Math.sin(a) * 0.46)]); }
    for (let i = 16; i >= 0; i--) { const a = Math.PI * 0.45 + (i / 16) * Math.PI * 1.1; pts.push([r4(0.62 + Math.cos(a) * 0.36), r4(0.5 + Math.sin(a) * 0.36)]); }
    return pts;
  }
  const SHAPE_PRESETS = [
    { name: 'Star', points: star() },
    { name: 'Heart', points: heart() },
    { name: 'Tree', points: [[0.5, 0.02], [0.7, 0.3], [0.6, 0.3], [0.8, 0.58], [0.68, 0.58], [0.92, 0.88], [0.56, 0.88], [0.56, 0.99], [0.44, 0.99], [0.44, 0.88], [0.08, 0.88], [0.32, 0.58], [0.2, 0.58], [0.4, 0.3], [0.3, 0.3]] },
    { name: 'Arch', points: arch() },
    { name: 'House', points: [[0.5, 0.02], [0.98, 0.45], [0.86, 0.45], [0.86, 0.98], [0.14, 0.98], [0.14, 0.45], [0.02, 0.45]] },
    { name: 'Hexagon', points: polygon(6, 0) },
    { name: 'Diamond', points: [[0.5, 0.02], [0.98, 0.5], [0.5, 0.98], [0.02, 0.5]] },
    { name: 'Arrow', points: [[0.02, 0.35], [0.6, 0.35], [0.6, 0.1], [0.98, 0.5], [0.6, 0.9], [0.6, 0.65], [0.02, 0.65]] },
    { name: 'Moon', points: moon() },
    { name: 'Snow star', points: star(6, 0.55) },
    { name: 'Gift', points: [[0.1, 0.3], [0.9, 0.3], [0.9, 0.98], [0.1, 0.98]] },
    { name: 'Square', points: [[0.02, 0.02], [0.98, 0.02], [0.98, 0.98], [0.02, 0.98]] },
  ];

  function shapeIcon(points) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 1 1');
    const p = document.createElementNS(NS, 'polygon');
    p.setAttribute('points', points.map((c) => c.join(',')).join(' '));
    p.setAttribute('fill', '#7cf7ff');
    p.setAttribute('fill-opacity', '0.25');
    p.setAttribute('stroke', '#7cf7ff');
    p.setAttribute('stroke-width', '0.05');
    p.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(p);
    return svg;
  }

  // ---------------------------------------------------------------- color sets
  const PALETTES = [
    { name: 'Christmas', colors: ['#ff2a2a', '#1fdc4a', '#ffd23f'] },
    { name: 'Candy cane', colors: ['#ff1a2e', '#ffffff', '#ff7799'] },
    { name: 'Winter ice', colors: ['#bfe9ff', '#ffffff', '#4fb3ff'] },
    { name: 'Halloween', colors: ['#ff7a00', '#8a2be2', '#39ff14'] },
    { name: 'Neon party', colors: ['#00f0ff', '#ff00e6', '#b4ff00'] },
    { name: 'Sunset', colors: ['#ff5e62', '#ff9966', '#ffd86f'] },
    { name: 'Ocean', colors: ['#00c2ff', '#0066cc', '#a8f0ff'] },
    { name: 'Fire', colors: ['#ff3b00', '#ffae00', '#ffe680'] },
    { name: 'Valentine', colors: ['#ff2d75', '#ff9ac1', '#ffffff'] },
    { name: 'Forest', colors: ['#2ecc71', '#a5d6a7', '#ffeb3b'] },
    { name: 'Red white blue', colors: ['#d62839', '#ffffff', '#2b59c3'] },
    { name: 'Gold', colors: ['#ffd700', '#fff4c2', '#ff9f1c'] },
  ];
  // background-type colors keep their dark look when a color set is applied
  const KEEP = /^(bg|background|mortar)$/i;

  function colorKeys(fx) { return fx.params.filter((p) => p.type === 'color' && !KEEP.test(p.key)).map((p) => p.key); }
  function paletteParams(fx, colors) {
    const out = {};
    colorKeys(fx).forEach((k, i) => { out[k] = colors[i % colors.length]; });
    return out;
  }
  function currentColors(fx, params) { return colorKeys(fx).map((k) => params[k]).filter((c) => /^#[0-9a-f]{6}$/i.test(c || '')); }

  // ---------------------------------------------------------------- shader templates
  const TEMPLATES = [
    {
      name: 'Color waves (simple)',
      code: `// My effect. This code runs on the graphics card for every pixel.
// uv = where the pixel is (0 to 1), res = size in pixels, t = time in seconds.
//@ color  c1    #00e5ff  First color
//@ color  c2    #ff2bd6  Second color
//@ slider waves 1 20 6   How many waves
//@ slider speed 0 5 1.5  Speed

vec4 effect(vec2 uv, vec2 res, float t) {
  float v = sin((uv.x + uv.y * 0.3) * p_waves * 6.2831 + t * p_speed) * 0.5 + 0.5;
  vec3 color = mix(p_c1, p_c2, v);
  return solid(color);
}
`,
    },
    {
      name: 'Glowing rings',
      code: `// Rings of light that move outward. emit() makes light on black, so it glows.
//@ color  ring  #ffaa00 Ring color
//@ slider count 1 20 6   Rings
//@ slider width 0.01 0.3 0.06 Thickness
//@ toggle rainbow off Rainbow

vec4 effect(vec2 uv, vec2 res, float t) {
  vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0);
  float r = length(p) * p_count - t * 0.6;
  float d = abs(fract(r) - 0.5);
  float glow = p_width / (d + 0.02);
  vec3 c = p_rainbow > 0.5 ? hsv2rgb(vec3(fract(floor(r) * 0.15), 0.9, 1.0)) : p_ring;
  return emit(c * glow * 0.35);
}
`,
    },
    {
      name: 'Music bars',
      code: `// Bars that jump with the music (turn on "Listen" in the Music box).
//@ color low  #ff2244 Bottom color
//@ color high #ffee00 Top color
//@ slider bars 4 16 16 Bars

vec4 effect(vec2 uv, vec2 res, float t) {
  float n = floor(p_bars);
  float i = floor(uv.x * n);
  float band = floor(i / n * 16.0);
  float level = 0.0;
  for (int k = 0; k < 16; k++) if (float(k) == band) level = uBands[k];
  level = max(level, 0.06 + 0.04 * sin(t * 2.0 + i)); // a little movement when it's quiet
  float h = 1.0 - uv.y;
  float on = step(h, level) * step(0.12, fract(uv.x * n));
  return solid(mix(p_low, p_high, h) * on);
}
`,
    },
    {
      name: 'Smoke and clouds',
      code: `// Soft moving clouds made with fbm noise.
//@ color  c1    #1b0033 Dark color
//@ color  c2    #ff4fd8 Light color
//@ slider size  0.5 6 2 Size
//@ slider drift 0 2 0.4 Drift

vec4 effect(vec2 uv, vec2 res, float t) {
  vec2 p = uv * vec2(res.x / res.y, 1.0) * p_size;
  vec2 w = vec2(fbm(p + t * p_drift * 0.3), fbm(p + 4.0 - t * p_drift * 0.2));
  float v = fbm(p + w * 2.0);
  return solid(mix(p_c1, p_c2, smoothstep(0.2, 0.9, v)));
}
`,
    },
    {
      name: 'Kaleidoscope',
      code: `// Mirror the picture around the middle, like a kaleidoscope.
//@ slider sides 2 12 6 Mirrors
//@ slider zoom  0.5 4 1.5 Zoom

vec4 effect(vec2 uv, vec2 res, float t) {
  vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0) * p_zoom;
  float a = atan(p.y, p.x), r = length(p);
  float seg = TAU / floor(p_sides);
  a = abs(mod(a + t * 0.2, seg) - seg * 0.5);
  vec2 q = vec2(cos(a), sin(a)) * r;
  float v = fbm(q * 3.0 + t * 0.2);
  vec3 c = hsv2rgb(vec3(fract(v + r * 0.5 + t * 0.05), 0.8, smoothstep(0.25, 0.8, v)));
  return solid(c);
}
`,
    },
  ];

  // ---------------------------------------------------------------- shader editor
  const $ = (s) => document.querySelector(s);
  let ed = null; // the open editing session

  function openEditor(opts) {
    const { h, buildParams } = window.SLUI;
    const E = window.SLEngine;
    const FX = window.SLEffects;
    const dlg = $('#dlg-shader');
    const code = $('#sh-code');
    const gutter = $('#sh-gutter');
    const status = $('#sh-status');
    const name = $('#sh-name');
    const tmpl = $('#sh-template');

    if (!tmpl.dataset.ready) {
      TEMPLATES.forEach((t, i) => tmpl.appendChild(h('option', { value: String(i) }, t.name)));
      tmpl.dataset.ready = '1';
      tmpl.addEventListener('change', () => {
        const t = TEMPLATES[+tmpl.value];
        tmpl.value = '';
        if (!t || !ed) return;
        if (code.value.trim() && code.value !== ed.saved && !confirm('Replace your code with this example?')) return;
        code.value = t.code;
        if (!name.value.trim() || name.dataset.auto) { name.value = t.name.replace(/\s*\(.*\)$/, ''); name.dataset.auto = '1'; }
        refresh(true);
      });
      code.addEventListener('input', () => refresh(false));
      code.addEventListener('scroll', () => { gutter.scrollTop = code.scrollTop; });
      code.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = code.selectionStart, en = code.selectionEnd;
          code.setRangeText('  ', s, en, 'end');
          refresh(false);
        }
      });
      name.addEventListener('input', () => { delete name.dataset.auto; });
      dlg.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(false); }
        e.stopPropagation();
      });
      dlg.addEventListener('close', () => { if (ed) { cancelAnimationFrame(ed.raf); if (ed.thumb) ed.thumb.dispose(); ed = null; } });
      $('#sh-save').addEventListener('click', () => save(false));
      $('#sh-use').addEventListener('click', () => save(true));
      $('#sh-delete').addEventListener('click', () => {
        if (!ed || !ed.id) return;
        if (!confirm(`Delete "${name.value || 'this effect'}"? Shapes using it switch to Pattern Maker. (You can Undo.)`)) return;
        ed.opts.onDelete(ed.id);
        dlg.close();
      });
    }

    ed = { opts, id: opts.id || null, values: {}, thumb: null, timer: 0, raf: 0, saved: opts.glsl || '' };
    name.value = opts.name || '';
    delete name.dataset.auto;
    code.value = opts.glsl || TEMPLATES[0].code;
    if (!opts.glsl) { name.value = name.value || 'My effect'; name.dataset.auto = '1'; }
    $('#sh-delete').hidden = !ed.id;
    $('#sh-use').hidden = !opts.canUse;
    refresh(true);
    dlg.showModal();
    setTimeout(() => code.focus(), 0);

    // animate the preview
    let last = performance.now();
    const loop = (now) => {
      if (!ed) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (ed.thumb) ed.thumb.draw(dt, opts.audio ? opts.audio() : null);
      ed.raf = requestAnimationFrame(loop);
    };
    ed.raf = requestAnimationFrame(loop);

    function lineNumbers(errLines) {
      const n = code.value.split('\n').length;
      gutter.innerHTML = '';
      for (let i = 1; i <= n; i++) {
        const span = document.createElement('span');
        span.textContent = String(i);
        if (errLines.has(i)) span.className = 'err';
        gutter.appendChild(span);
        gutter.appendChild(document.createTextNode('\n'));
      }
      gutter.scrollTop = code.scrollTop;
    }

    function goToLine(line) {
      const lines = code.value.split('\n');
      let pos = 0;
      for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
      code.focus();
      code.setSelectionRange(pos, pos + (lines[line - 1] || '').length);
      const lh = parseFloat(getComputedStyle(code).lineHeight) || 19;
      code.scrollTop = Math.max(0, (line - 4) * lh);
    }

    function refresh(now) {
      clearTimeout(ed.timer);
      lineNumbers(ed.errLines || new Set());
      ed.timer = setTimeout(compile, now ? 0 : 350);
    }

    function compile() {
      if (!ed) return;
      const glsl = code.value;
      const parsed = FX.parseShaderParams(glsl);
      const def = { id: 'preview', name: name.value, category: 'My Effects', gpu: true, custom: true, glsl, params: parsed.params, paramErrors: parsed.errors };
      const res = E.checkShader(def);
      def.check = res;
      ed.ok = res.ok;
      ed.errLines = new Set(res.errors.filter((e) => e.line > 0).map((e) => e.line));
      lineNumbers(ed.errLines);
      status.innerHTML = '';
      status.className = 'sh-status ' + (res.ok && !res.errors.length ? 'ok' : 'bad');
      if (res.ok && !res.errors.length) status.textContent = '✓ Looks good! The preview is live.';
      else {
        status.appendChild(document.createTextNode(res.ok ? 'Works, but check this:' : '✗ There is a mistake. The preview shows the last version that worked.'));
        const ol = h('ol');
        for (const e of res.errors.slice(0, 8)) {
          const li = h('li', null, (e.line ? `Line ${e.line}: ` : '') + e.msg);
          if (e.line) li.addEventListener('click', () => goToLine(e.line));
          ol.appendChild(li);
        }
        status.appendChild(ol);
      }
      if (!res.ok) return; // keep showing the last good version
      if (ed.thumb) ed.thumb.dispose();
      ed.thumb = new E.Thumb($('#sh-preview'), def, ed.values);
      // settings to try out
      const box = $('#sh-params');
      box.innerHTML = '';
      if (def.params.length) {
        const ui = buildParams(def, Object.assign({}, ...def.params.map((p) => ({ [p.key]: p.default })), ed.values), (k, v) => {
          ed.values[k] = v;
          if (ed.thumb) ed.thumb.setParams(ed.values);
        });
        box.appendChild(h('div', { class: 'card' }, h('h2', null, 'Try the settings'), ui.el));
      }
    }

    function save(use) {
      if (!ed) return;
      clearTimeout(ed.timer);
      compile();
      const item = { id: ed.id, name: name.value.trim() || 'My effect', glsl: code.value };
      const id = ed.opts.onSave(item, use, ed.ok);
      ed.id = id;
      ed.saved = code.value;
      $('#sh-delete').hidden = false;
      if (use) dlg.close();
    }
  }

  window.SLCustom = { SHAPE_PRESETS, shapeIcon, PALETTES, paletteParams, currentColors, colorKeys, TEMPLATES, openEditor };
})();
