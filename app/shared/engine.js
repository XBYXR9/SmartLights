/*
 * SmartLights render engine.
 *
 * Draws every surface's effect into its own canvas, then warps that canvas
 * onto the 4 corners the user placed (a "corner pin" / perspective warp,
 * done with a CSS matrix3d homography so the GPU does the heavy lifting).
 *
 * When `interactive` is on, it also draws outlines + draggable corner handles.
 * Used by the control window preview, the projector output and the phone remote.
 */
(function (root, factory) {
  root.SLEngine = factory(root.SLEffects);
})(typeof self !== 'undefined' ? self : this, function (FX) {
  'use strict';

  const SVGNS = 'http://www.w3.org/2000/svg';
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ---------- perspective math ----------
  // Solve A x = b (8x8) with Gaussian elimination.
  function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let max = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[max][i])) max = r;
      [A[i], A[max]] = [A[max], A[i]];
      [b[i], b[max]] = [b[max], b[i]];
      const piv = A[i][i];
      if (Math.abs(piv) < 1e-12) return null;
      for (let r = i + 1; r < n; r++) {
        const f = A[r][i] / piv;
        for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
        b[r] -= f * b[i];
      }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = b[i];
      for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c];
      x[i] = s / A[i][i];
    }
    return x;
  }

  // CSS matrix3d that maps the rectangle (0,0)-(w,h) onto 4 destination points.
  function quadTransform(w, h, dst) {
    const src = [[0, 0], [w, 0], [w, h], [0, h]];
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -x * v, -y * v]); b.push(v);
    }
    const hm = solve(A, b);
    if (!hm || hm.some((v) => !isFinite(v))) return null;
    const H = [[hm[0], hm[1], hm[2]], [hm[3], hm[4], hm[5]], [hm[6], hm[7], 1]];
    const m = [H[0][0], H[1][0], 0, H[2][0], H[0][1], H[1][1], 0, H[2][1], 0, 0, 1, 0, H[0][2], H[1][2], 0, H[2][2]];
    return 'matrix3d(' + m.map((v) => +v.toFixed(10)).join(',') + ')';
  }

  function pointInPoly(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  const SHAPE_CLIP = {
    quad: '',
    ellipse: 'ellipse(50% 50% at 50% 50%)',
    triangle: 'polygon(50% 0%, 100% 100%, 0% 100%)',
    rounded: 'inset(0 round 12%)',
  };

  function featherMask(f) {
    if (!f) return '';
    const p = (f * 100).toFixed(1);
    const q = (100 - f * 100).toFixed(1);
    return `linear-gradient(to right, transparent 0%, #000 ${p}%, #000 ${q}%, transparent 100%), linear-gradient(to bottom, transparent 0%, #000 ${p}%, #000 ${q}%, transparent 100%)`;
  }

  // =====================================================================
  class Engine {
    constructor(container, opts = {}) {
      this.opts = Object.assign({
        interactive: false,   // allow editing corners
        quality: 1,           // canvas resolution multiplier
        maxSize: 1600,        // max canvas side in pixels
        onCorners: null,      // (id, corners, done) => void
        onSelect: null,       // (id) => void
        labels: true,
      }, opts);
      this.container = container;
      this.project = null;
      this.audio = { level: 0, bands: new Array(16).fill(0), beat: 0 };
      this.surfaces = new Map();
      this.selected = null;
      this.selectedCorner = null;
      this.editing = !!this.opts.interactive;
      this.showOutlines = false;
      this.drag = null;
      this.override = null; // {id, corners} while dragging
      this.master = 1;
      this.running = false;
      this.last = performance.now();
      this.frameCount = 0;

      container.classList.add('sl-stage');
      if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
      Object.assign(container.style, { overflow: 'hidden', background: '#000' });
      this.layer = document.createElement('div');
      Object.assign(this.layer.style, { position: 'absolute', inset: '0', pointerEvents: 'none', transformStyle: 'flat' });
      container.appendChild(this.layer);

      this.svg = document.createElementNS(SVGNS, 'svg');
      Object.assign(this.svg.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', overflow: 'visible', touchAction: 'none' });
      container.appendChild(this.svg);

      this.size = { w: container.clientWidth || 1, h: container.clientHeight || 1 };
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(container);

      this.bindPointer();
    }

    // ---------- public API ----------
    setProject(p) {
      const prev = this.project;
      this.project = p;
      const ids = new Set(p.surfaces.map((s) => s.id));
      for (const [id, rt] of this.surfaces) if (!ids.has(id)) this.removeSurface(rt);
      p.surfaces.forEach((s, i) => {
        let rt = this.surfaces.get(s.id);
        if (!rt) rt = this.createSurface(s);
        rt.index = i;
        this.syncSurface(rt, s, !prev);
        this.layer.appendChild(rt.el); // keeps DOM order = surface order
      });
      if (this.selected && !ids.has(this.selected)) this.select(null);
      this.drawOverlay();
    }

    setAudio(a) { if (a) this.audio = a; }

    setEditing(on) { this.editing = !!on; this.drawOverlay(); }
    setShowOutlines(on) { this.showOutlines = !!on; this.drawOverlay(); }

    select(id, corner = null) {
      this.selected = id;
      this.selectedCorner = corner;
      this.drawOverlay();
      if (this.opts.onSelect) this.opts.onSelect(id);
    }

    start() {
      if (this.running) return;
      this.running = true;
      this.last = performance.now();
      const loop = (now) => {
        if (!this.running) return;
        this.frame(now);
        this.raf = requestAnimationFrame(loop);
      };
      this.raf = requestAnimationFrame(loop);
    }

    stop() { this.running = false; cancelAnimationFrame(this.raf); }

    destroy() {
      this.stop();
      this.ro.disconnect();
      for (const rt of this.surfaces.values()) this.removeSurface(rt);
      this.container.innerHTML = '';
    }

    // Move the selected corner (or the whole selected surface) by a few pixels.
    nudge(dx, dy) {
      const s = this.currentSurface();
      if (!s || s.locked) return;
      const nx = dx / this.size.w, ny = dy / this.size.h;
      const corners = s.corners.map((c, i) => (this.selectedCorner == null || this.selectedCorner === i ? [c[0] + nx, c[1] + ny] : c.slice()));
      this.applyCorners(s.id, corners, true);
    }

    selectNextCorner() {
      if (!this.selected) return;
      this.selectedCorner = this.selectedCorner == null ? 0 : this.selectedCorner === 3 ? null : this.selectedCorner + 1;
      this.drawOverlay();
    }

    // ---------- surfaces ----------
    currentSurface() {
      if (!this.project || !this.selected) return null;
      return this.project.surfaces.find((s) => s.id === this.selected) || null;
    }

    createSurface(s) {
      const el = document.createElement('div');
      el.className = 'sl-surface';
      Object.assign(el.style, { position: 'absolute', left: '0', top: '0', transformOrigin: '0 0', willChange: 'transform', overflow: 'hidden' });
      const rt = { id: s.id, el, layers: [], w: 0, h: 0, cw: 0, ch: 0, key: '', surface: s, alpha: 1 };
      this.surfaces.set(s.id, rt);
      return rt;
    }

    removeSurface(rt) {
      for (const l of rt.layers) this.disposeLayer(l);
      rt.el.remove();
      this.surfaces.delete(rt.id);
    }

    disposeLayer(l) {
      const fx = FX.get(l.effect);
      if (fx.dispose) try { fx.dispose(l.state); } catch (e) { /* ignore */ }
      l.canvas.remove();
    }

    makeLayer(rt, effect, params) {
      const canvas = document.createElement('canvas');
      Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block' });
      canvas.width = rt.cw || 2;
      canvas.height = rt.ch || 2;
      rt.el.appendChild(canvas);
      return { effect, params: FX.withDefaults(effect, params), raw: params, canvas, ctx: canvas.getContext('2d'), state: {}, time: 0, alpha: 0, target: 1 };
    }

    syncSurface(rt, s, instant) {
      rt.surface = s;
      const fade = this.project.global.crossfade;
      const effect = this.project.global.testPattern ? 'testcard' : s.effect;
      const params = this.project.global.testPattern ? {} : s.params;
      const top = rt.layers[rt.layers.length - 1];
      if (!top || top.effect !== effect) {
        const l = this.makeLayer(rt, effect, params);
        if (!top || instant || !fade || this.project.global.testPattern || (top && top.effect === 'testcard')) {
          for (const old of rt.layers) this.disposeLayer(old);
          rt.layers = [];
          l.alpha = 1;
        } else {
          for (const old of rt.layers) old.target = 0;
        }
        rt.layers.push(l);
      } else if (top.raw !== params) {
        top.raw = params;
        top.params = FX.withDefaults(effect, params);
      }
      // shape / feather / blend
      const clip = SHAPE_CLIP[s.shape] || '';
      if (rt.el.style.clipPath !== clip) rt.el.style.clipPath = clip;
      const mask = featherMask(s.feather);
      if (rt.maskKey !== mask) {
        rt.maskKey = mask;
        rt.el.style.webkitMaskImage = mask;
        rt.el.style.maskImage = mask;
        rt.el.style.webkitMaskComposite = mask ? 'source-in' : '';
        rt.el.style.maskComposite = mask ? 'intersect' : '';
      }
      rt.el.style.mixBlendMode = s.blend === 'lighter' ? 'plus-lighter' : s.blend;
      this.layout(rt);
    }

    cornersOf(s) {
      if (this.override && this.override.id === s.id) return this.override.corners;
      return s.corners;
    }

    layout(rt) {
      const s = rt.surface;
      const W = this.size.w, H = this.size.h;
      const pts = this.cornersOf(s).map(([x, y]) => [x * W, y * H]);
      const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      const w = Math.max(4, d(pts[0], pts[1]), d(pts[3], pts[2]));
      const h = Math.max(4, d(pts[0], pts[3]), d(pts[1], pts[2]));
      const key = pts.flat().map((v) => v.toFixed(2)).join(',');
      if (key === rt.key && Math.abs(w - rt.w) < 0.5 && Math.abs(h - rt.h) < 0.5) return;
      rt.key = key;
      const tf = quadTransform(w, h, pts);
      if (!tf) return;
      rt.el.style.width = w + 'px';
      rt.el.style.height = h + 'px';
      rt.el.style.transform = tf;
      rt.w = w; rt.h = h;
      // canvas resolution
      const dpr = Math.min(2, window.devicePixelRatio || 1) * this.opts.quality;
      let cw = w * dpr, ch = h * dpr;
      const sc = Math.min(1, this.opts.maxSize / Math.max(cw, ch));
      cw = Math.max(2, Math.round(cw * sc)); ch = Math.max(2, Math.round(ch * sc));
      if (Math.abs(cw - rt.cw) > 2 || Math.abs(ch - rt.ch) > 2) {
        rt.cw = cw; rt.ch = ch;
        for (const l of rt.layers) { l.canvas.width = cw; l.canvas.height = ch; }
      }
    }

    resize() {
      const w = this.container.clientWidth, h = this.container.clientHeight;
      if (!w || !h) return;
      this.size = { w, h };
      for (const rt of this.surfaces.values()) { rt.key = ''; this.layout(rt); }
      this.drawOverlay();
    }

    // ---------- frame ----------
    frame(now) {
      const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
      this.last = now;
      if (!this.project) return;
      const g = this.project.global;
      const target = g.blackout ? 0 : g.brightness;
      // smooth blackout / brightness changes
      this.master += (target - this.master) * Math.min(1, dt * 8);
      if (Math.abs(target - this.master) < 0.002) this.master = target;
      this.layer.style.opacity = this.master.toFixed(3);
      if (this.master <= 0.001 && g.blackout) return; // nothing visible, save power

      const a = this.audio;
      const fadeRate = g.crossfade > 0 ? dt / g.crossfade : 1;
      for (const rt of this.surfaces.values()) {
        const s = rt.surface;
        const visible = s.visible;
        rt.alpha += ((visible ? 1 : 0) - rt.alpha) * Math.min(1, dt * 10);
        if (rt.alpha < 0.003 && !visible) { rt.el.style.opacity = '0'; continue; }
        let op = s.opacity * rt.alpha;
        if (s.audioReactive) op *= 0.15 + 0.85 * clamp(a.level * 1.5 + a.beat * 0.4, 0, 1);
        rt.el.style.opacity = op.toFixed(3);

        const speed = g.speed * s.speed;
        const sdt = dt * speed;
        for (let i = rt.layers.length - 1; i >= 0; i--) {
          const l = rt.layers[i];
          l.alpha = l.target > l.alpha ? Math.min(1, l.alpha + fadeRate) : Math.max(0, l.alpha - fadeRate);
          if (l.target === 0 && l.alpha <= 0) { this.disposeLayer(l); rt.layers.splice(i, 1); continue; }
          l.canvas.style.opacity = l.alpha.toFixed(3);
          l.time += sdt;
          this.drawLayer(rt, l, sdt);
        }
      }
      this.frameCount++;
    }

    drawLayer(rt, l, dt) {
      const fx = FX.get(l.effect);
      const ctx = l.ctx, cw = l.canvas.width, ch = l.canvas.height;
      const s = rt.surface;
      ctx.save();
      if (!fx.persistent) ctx.clearRect(0, 0, cw, ch);
      let w = cw, h = ch;
      switch (s.rotate) {
        case 90: ctx.translate(cw, 0); ctx.rotate(Math.PI / 2); w = ch; h = cw; break;
        case 180: ctx.translate(cw, ch); ctx.rotate(Math.PI); break;
        case 270: ctx.translate(0, ch); ctx.rotate(-Math.PI / 2); w = ch; h = cw; break;
        default: break;
      }
      if (s.flip) { ctx.translate(w, 0); ctx.scale(-1, 1); }
      try {
        fx.draw(ctx, w, h, l.time, l.params, { dt, audio: this.audio, state: l.state, surface: s, index: rt.index });
      } catch (e) {
        if (!l.errored) { console.error('Effect error', l.effect, e); l.errored = true; }
      }
      ctx.restore();
    }

    // ---------- overlay (outlines + handles) ----------
    drawOverlay() {
      const svg = this.svg;
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      if (!this.project) return;
      const show = this.editing || this.showOutlines;
      svg.style.pointerEvents = this.editing ? 'auto' : 'none';
      if (!show) return;
      const W = this.size.w, H = this.size.h;
      const hr = clamp(Math.min(W, H) * 0.014, 6, 13);
      const sw = Math.max(1.2, hr * 0.22);

      if (this.editing) {
        const bg = document.createElementNS(SVGNS, 'rect');
        bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%');
        bg.setAttribute('fill', 'transparent');
        bg.dataset.role = 'bg';
        svg.appendChild(bg);
      }

      this.project.surfaces.forEach((s, i) => {
        const sel = s.id === this.selected;
        const pts = this.cornersOf(s).map(([x, y]) => [x * W, y * H]);
        const poly = document.createElementNS(SVGNS, 'polygon');
        poly.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
        const hue = (i * 67 + 190) % 360;
        poly.setAttribute('fill', sel ? `hsla(${hue},100%,60%,0.10)` : 'rgba(255,255,255,0.001)');
        poly.setAttribute('stroke', sel ? '#ffffff' : `hsl(${hue},100%,65%)`);
        poly.setAttribute('stroke-width', sel ? sw * 1.6 : sw);
        if (!sel) poly.setAttribute('stroke-dasharray', `${sw * 4} ${sw * 3}`);
        poly.dataset.role = 'poly';
        poly.dataset.id = s.id;
        poly.style.cursor = this.editing ? (s.locked ? 'pointer' : 'move') : 'default';
        svg.appendChild(poly);

        if (this.opts.labels) {
          const cx = pts.reduce((a, p) => a + p[0], 0) / 4, cy = pts.reduce((a, p) => a + p[1], 0) / 4;
          const label = document.createElementNS(SVGNS, 'text');
          label.setAttribute('x', cx); label.setAttribute('y', cy);
          label.setAttribute('text-anchor', 'middle');
          label.setAttribute('dominant-baseline', 'middle');
          label.setAttribute('fill', '#fff');
          label.setAttribute('font-size', clamp(hr * 1.3, 10, 18));
          label.setAttribute('font-family', 'system-ui, sans-serif');
          label.setAttribute('paint-order', 'stroke');
          label.setAttribute('stroke', 'rgba(0,0,0,.8)');
          label.setAttribute('stroke-width', 3);
          label.style.pointerEvents = 'none';
          label.textContent = (s.locked ? '🔒 ' : '') + s.name + (s.visible ? '' : ' (hidden)');
          svg.appendChild(label);
        }

        if (this.editing && sel && !s.locked) {
          pts.forEach((p, ci) => {
            const g = document.createElementNS(SVGNS, 'g');
            g.dataset.role = 'handle';
            g.dataset.id = s.id;
            g.dataset.corner = ci;
            g.style.cursor = 'grab';
            const hit = document.createElementNS(SVGNS, 'circle');
            hit.setAttribute('cx', p[0]); hit.setAttribute('cy', p[1]); hit.setAttribute('r', hr * 2.2);
            hit.setAttribute('fill', 'transparent');
            const c = document.createElementNS(SVGNS, 'circle');
            c.setAttribute('cx', p[0]); c.setAttribute('cy', p[1]); c.setAttribute('r', hr);
            const active = this.selectedCorner === ci;
            c.setAttribute('fill', active ? '#ffcc00' : 'rgba(0,0,0,0.5)');
            c.setAttribute('stroke', active ? '#fff' : '#ffcc00');
            c.setAttribute('stroke-width', sw * 1.4);
            const cross = document.createElementNS(SVGNS, 'path');
            cross.setAttribute('d', `M${p[0] - hr * 1.8},${p[1]}H${p[0] + hr * 1.8}M${p[0]},${p[1] - hr * 1.8}V${p[1] + hr * 1.8}`);
            cross.setAttribute('stroke', '#fff');
            cross.setAttribute('stroke-width', Math.max(1, sw * 0.6));
            const num = document.createElementNS(SVGNS, 'text');
            num.setAttribute('x', p[0] + hr * 1.4); num.setAttribute('y', p[1] - hr * 1.4);
            num.setAttribute('fill', '#ffcc00');
            num.setAttribute('font-size', clamp(hr * 1.1, 9, 14));
            num.setAttribute('font-family', 'system-ui, sans-serif');
            num.textContent = String(ci + 1);
            g.append(hit, c, cross, num);
            svg.appendChild(g);
          });
        }
      });
    }

    // ---------- pointer editing ----------
    bindPointer() {
      const svg = this.svg;
      const toLocal = (e) => {
        const r = this.container.getBoundingClientRect();
        return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
      };

      svg.addEventListener('pointerdown', (e) => {
        if (!this.editing || !this.project) return;
        const t = e.target.closest('[data-role]');
        const role = t && t.dataset.role;
        const pos = toLocal(e);
        if (role === 'handle') {
          const id = t.dataset.id, corner = +t.dataset.corner;
          const s = this.project.surfaces.find((x) => x.id === id);
          if (!s) return;
          this.selectedCorner = corner;
          this.drag = { type: 'corner', id, corner, start: pos, orig: s.corners.map((c) => c.slice()) };
        } else if (role === 'poly') {
          // pick the top-most surface under the pointer (polys can overlap)
          let id = t.dataset.id;
          const sel = this.currentSurface();
          if (sel && pointInPoly(pos[0], pos[1], sel.corners)) id = sel.id;
          const s = this.project.surfaces.find((x) => x.id === id);
          if (id !== this.selected) this.select(id, null);
          else { this.selectedCorner = null; this.drawOverlay(); }
          if (s && !s.locked) this.drag = { type: 'move', id, start: pos, orig: s.corners.map((c) => c.slice()) };
        } else {
          this.select(null);
          return;
        }
        if (this.drag) {
          svg.setPointerCapture(e.pointerId);
          this.drag.fine = e.shiftKey;
        }
        e.preventDefault();
      });

      svg.addEventListener('pointermove', (e) => {
        if (!this.drag) return;
        const d = this.drag;
        const pos = toLocal(e);
        let k = e.shiftKey ? 0.25 : 1; // shift = fine adjust
        let dx = (pos[0] - d.start[0]) * k, dy = (pos[1] - d.start[1]) * k;
        let corners;
        if (d.type === 'corner') {
          corners = d.orig.map((c) => c.slice());
          let nx = d.orig[d.corner][0] + dx, ny = d.orig[d.corner][1] + dy;
          if (!e.altKey) [nx, ny] = this.snap(nx, ny, d.id);
          corners[d.corner] = [nx, ny];
        } else {
          corners = d.orig.map(([x, y]) => [x + dx, y + dy]);
        }
        this.applyCorners(d.id, corners, false);
      });

      const end = (e) => {
        if (!this.drag) return;
        const d = this.drag;
        this.drag = null;
        try { svg.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        if (this.override && this.override.id === d.id) {
          const corners = this.override.corners;
          if (this.opts.onCorners) this.opts.onCorners(d.id, corners, true);
          // keep override until the store echoes the change back
          const s = this.project.surfaces.find((x) => x.id === d.id);
          if (s) s.corners = corners;
          this.override = null;
        }
      };
      svg.addEventListener('pointerup', end);
      svg.addEventListener('pointercancel', end);
    }

    // Magnetic snapping to other surfaces' corners and to the stage edges.
    snap(x, y, id) {
      const W = this.size.w, H = this.size.h;
      const R = 10; // px
      let best = null, bd = R;
      for (const s of this.project.surfaces) {
        if (s.id === id || !s.visible) continue;
        for (const c of s.corners) {
          const d = Math.hypot((c[0] - x) * W, (c[1] - y) * H);
          if (d < bd) { bd = d; best = c; }
        }
      }
      if (best) return [best[0], best[1]];
      if (Math.abs(x * W) < R) x = 0; else if (Math.abs((1 - x) * W) < R) x = 1;
      if (Math.abs(y * H) < R) y = 0; else if (Math.abs((1 - y) * H) < R) y = 1;
      return [x, y];
    }

    applyCorners(id, corners, done) {
      corners = corners.map(([x, y]) => [clamp(x, -0.5, 1.5), clamp(y, -0.5, 1.5)]);
      const rt = this.surfaces.get(id);
      if (!rt) return;
      if (done) {
        const s = this.project.surfaces.find((x) => x.id === id);
        if (s) s.corners = corners;
        this.override = null;
      } else {
        this.override = { id, corners };
      }
      this.layout(rt);
      this.drawOverlay();
      if (this.opts.onCorners) {
        if (done) this.opts.onCorners(id, corners, true);
        else {
          // throttle live updates to one per animation frame
          this.pendingCorners = { id, corners };
          if (!this.cornerRaf) {
            this.cornerRaf = requestAnimationFrame(() => {
              this.cornerRaf = 0;
              const pc = this.pendingCorners;
              if (pc) this.opts.onCorners(pc.id, pc.corners, false);
            });
          }
        }
      }
    }
  }

  // Small helper used for the animated effect thumbnails.
  class Thumb {
    constructor(canvas, effect, params) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.effect = effect;
      this.params = FX.withDefaults(effect, params || {});
      this.state = {};
      this.time = Math.random() * 10;
    }
    draw(dt, audio) {
      const fx = FX.get(this.effect);
      const { ctx, canvas } = this;
      this.time += dt;
      ctx.save();
      if (!fx.persistent) { ctx.clearRect(0, 0, canvas.width, canvas.height); }
      try {
        fx.draw(ctx, canvas.width, canvas.height, this.time, this.params, { dt, audio, state: this.state, surface: { name: 'Preview' }, index: 0 });
      } catch (e) { /* ignore */ }
      ctx.restore();
    }
  }

  return { Engine, Thumb, quadTransform, pointInPoly };
});
