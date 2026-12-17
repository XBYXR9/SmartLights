/*
 * SmartLights project store.
 *
 * Holds the whole project (surfaces, scenes, global settings) and changes it
 * through small "actions". Keeps undo/redo history. Runs in the Electron main
 * process, and in the browser for the web version.
 */
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.SLStore = lib;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const uid = (p = 's') => p + Math.random().toString(36).slice(2, 9);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

  const SHAPES = ['quad', 'ellipse', 'triangle', 'rounded', 'custom'];
  const HEX = /^#[0-9a-f]{6}$/i;
  const ID = /^[A-Za-z0-9_-]{1,40}$/;
  const MAX_POINTS = 32;

  // A star: the starting outline for a new custom shape.
  function defaultPoints() {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.2 : 0.48;
      pts.push([+(0.5 + Math.cos(a) * r).toFixed(4), +(0.53 + Math.sin(a) * r).toFixed(4)]);
    }
    return pts;
  }

  function normalizePoints(pts) {
    if (!Array.isArray(pts)) return null;
    const out = pts.slice(0, MAX_POINTS)
      .filter((c) => Array.isArray(c))
      .map((c) => [clamp(num(c[0], 0.5), 0, 1), clamp(num(c[1], 0.5), 0, 1)]);
    return out.length >= 3 ? out : null;
  }

  const str = (v, max, d) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : d);
  const cleanId = (v, p) => (typeof v === 'string' && ID.test(v) ? v : uid(p));

  // Shader code the user wrote.
  function normalizeCustomEffects(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    return list.filter((x) => x && typeof x === 'object' && typeof x.glsl === 'string').slice(0, 100).map((x) => {
      let id = cleanId(x.id, 'x');
      while (seen.has(id)) id = uid('x');
      seen.add(id);
      return { id, name: str(x.name, 40, 'My shader'), glsl: x.glsl.slice(0, 40000) };
    });
  }

  // Saved effect + settings ("My effects").
  function normalizeMyEffects(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((x) => x && typeof x === 'object' && typeof x.effect === 'string').slice(0, 200).map((x) => ({
      id: cleanId(x.id, 'm'),
      name: str(x.name, 40, 'My effect'),
      effect: x.effect.slice(0, 60),
      params: x.params && typeof x.params === 'object' ? clone(x.params) : {},
    }));
  }

  // Color sets.
  function normalizePalettes(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((x) => x && typeof x === 'object' && Array.isArray(x.colors)).slice(0, 100).map((x) => ({
      id: cleanId(x.id, 'p'),
      name: str(x.name, 40, 'My colors'),
      colors: x.colors.filter((c) => typeof c === 'string' && HEX.test(c)).slice(0, 8).map((c) => c.toLowerCase()),
    })).filter((x) => x.colors.length >= 1);
  }
  const BLENDS = ['normal', 'screen', 'lighter', 'multiply'];

  // Things that are "view settings" and should not fill up undo history.
  const NO_HISTORY_GLOBAL = new Set(['outputAspect', 'editOnOutput', 'showOutlines', 'testPattern', 'blackout']);

  function defaultCorners(i = 0) {
    const o = (i % 5) * 0.04;
    return [[0.3 + o, 0.3 + o], [0.7 + o, 0.3 + o], [0.7 + o, 0.7 + o], [0.3 + o, 0.7 + o]];
  }

  function newSurface(opts = {}) {
    return normalizeSurface({
      id: opts.id || uid('s'),
      name: opts.name || 'Surface',
      effect: opts.effect || 'grid',
      params: opts.params || {},
      corners: opts.corners || defaultCorners(opts.index || 0),
      shape: opts.shape || 'quad',
    });
  }

  function normalizeSurface(s) {
    s = s && typeof s === 'object' ? s : {};
    let corners = Array.isArray(s.corners) && s.corners.length === 4 ? s.corners : defaultCorners();
    corners = corners.map((c) => [num(c && c[0], 0.5), num(c && c[1], 0.5)]);
    return {
      id: typeof s.id === 'string' && s.id ? s.id : uid('s'),
      name: typeof s.name === 'string' ? s.name.slice(0, 60) : 'Surface',
      visible: s.visible !== false,
      locked: !!s.locked,
      opacity: clamp(num(s.opacity, 1), 0, 1),
      blend: BLENDS.includes(s.blend) ? s.blend : 'normal',
      shape: SHAPES.includes(s.shape) ? s.shape : 'quad',
      points: normalizePoints(s.points) || defaultPoints(),
      feather: clamp(num(s.feather, 0), 0, 0.5),
      rotate: [0, 90, 180, 270].includes(s.rotate) ? s.rotate : 0,
      flip: !!s.flip,
      speed: clamp(num(s.speed, 1), 0, 5),
      audioReactive: !!s.audioReactive,
      effect: typeof s.effect === 'string' ? s.effect : 'grid',
      params: s.params && typeof s.params === 'object' ? s.params : {},
      corners,
    };
  }

  function defaultGlobal() {
    return {
      brightness: 1,
      blackout: false,
      speed: 1,
      crossfade: 0.8,
      showOutlines: false,
      testPattern: false,
      editOnOutput: false,
      outputAspect: 16 / 9,
      audioGain: 1,
      glow: 0.5,
      glowSize: 0.4,
      quality: 'high',
      autoplay: { enabled: false, interval: 20 },
    };
  }

  function normalizeProject(p) {
    p = p && typeof p === 'object' ? p : {};
    const g = Object.assign(defaultGlobal(), p.global || {});
    g.brightness = clamp(num(g.brightness, 1), 0, 1);
    g.speed = clamp(num(g.speed, 1), 0, 5);
    g.crossfade = clamp(num(g.crossfade, 0.8), 0, 5);
    g.outputAspect = clamp(num(g.outputAspect, 16 / 9), 0.2, 6);
    g.audioGain = clamp(num(g.audioGain, 1), 0, 5);
    g.glow = clamp(num(g.glow, 0.7), 0, 3);
    g.glowSize = clamp(num(g.glowSize, 0.4), 0, 1);
    g.quality = ['low', 'high', 'ultra'].includes(g.quality) ? g.quality : 'high';
    g.autoplay = Object.assign({ enabled: false, interval: 20 }, g.autoplay || {});
    g.autoplay.interval = clamp(num(g.autoplay.interval, 20), 2, 3600);
    g.blackout = !!g.blackout;
    const surfaces = Array.isArray(p.surfaces) ? p.surfaces.map(normalizeSurface) : [];
    // unique ids
    const seen = new Set();
    for (const s of surfaces) { while (seen.has(s.id)) s.id = uid('s'); seen.add(s.id); }
    const scenes = Array.isArray(p.scenes)
      ? p.scenes.filter((x) => x && typeof x === 'object').map((x) => ({
        id: typeof x.id === 'string' ? x.id : uid('c'),
        name: typeof x.name === 'string' ? x.name.slice(0, 60) : 'Scene',
        looks: x.looks && typeof x.looks === 'object' ? x.looks : {},
      }))
      : [];
    return {
      app: 'SmartLights',
      version: 1,
      name: typeof p.name === 'string' ? p.name : 'Untitled show',
      global: g,
      surfaces,
      scenes,
      activeScene: typeof p.activeScene === 'string' ? p.activeScene : null,
      customEffects: normalizeCustomEffects(p.customEffects),
      myEffects: normalizeMyEffects(p.myEffects),
      palettes: normalizePalettes(p.palettes),
    };
  }

  // A starter show: two faces of a box (like an AC unit or a dresser) + ready-made scenes.
  function demoProject() {
    const top = newSurface({ id: 'top', name: 'Top', corners: [[0.36, 0.3], [0.66, 0.3], [0.68, 0.44], [0.34, 0.44]], effect: 'grid', params: { cols: 12, rows: 3, anim: 'sweepX' } });
    const front = newSurface({ id: 'front', name: 'Front', corners: [[0.34, 0.44], [0.68, 0.44], [0.68, 0.74], [0.34, 0.74]], effect: 'grid', params: { cols: 12, rows: 6, anim: 'sweepX' } });
    const look = (fx, params) => ({ effect: fx, params: params || {}, visible: true });
    return normalizeProject({
      name: 'My first light show',
      surfaces: [top, front],
      scenes: [
        { id: 'scene-grid', name: 'Neon Grid', looks: { top: look('grid', { cols: 12, rows: 3, anim: 'sweepX' }), front: look('grid', { cols: 12, rows: 6, anim: 'sweepX' }) } },
        { id: 'scene-fireplace', name: 'Cozy Fireplace', looks: { top: look('stripes', { width: 0.06 }), front: look('fireplace') } },
        { id: 'scene-snow', name: 'Snow Night', looks: { top: look('xmaslights', { rows: 1, bulbs: 10 }), front: look('snow') } },
        { id: 'scene-candy', name: 'Candy Cane', looks: { top: look('chase', { color: '#ffffff', color2: '#ff1a2e' }), front: look('stripes') } },
        { id: 'scene-party', name: 'Party', looks: { top: look('rainbow', { dir: 'h' }), front: look('equalizer') } },
        { id: 'scene-matrix', name: 'Hacker', looks: { top: look('scanner', { color: '#00ff66' }), front: look('matrix') } },
      ],
    });
  }

  // ---------- reducer ----------
  function findIndex(p, id) { return p.surfaces.findIndex((s) => s.id === id); }

  function reduce(p, a) {
    switch (a.type) {
      case 'project:replace':
        return normalizeProject(a.project);
      case 'project:new':
        return a.demo ? demoProject() : normalizeProject({ name: 'Untitled show', surfaces: [newSurface({ name: 'Surface 1' })] });
      case 'project:rename':
        p.name = String(a.name || '').slice(0, 80) || 'Untitled show';
        return p;
      case 'surface:add': {
        const n = p.surfaces.length + 1;
        const s = newSurface({ name: a.name || `Surface ${n}`, shape: a.shape, effect: a.effect, params: a.params, corners: a.corners, index: p.surfaces.length });
        p.surfaces.push(s);
        return p;
      }
      case 'surface:update': {
        const i = findIndex(p, a.id);
        if (i < 0) return p;
        const s = p.surfaces[i];
        const ch = a.changes || {};
        const next = Object.assign({}, s, ch);
        if (ch.effect && ch.effect !== s.effect && !ch.params) next.params = {};
        if (ch.params && a.mergeParams !== false && !(ch.effect && ch.effect !== s.effect)) next.params = Object.assign({}, s.params, ch.params);
        next.id = s.id;
        p.surfaces[i] = normalizeSurface(next);
        if (ch.effect || ch.params || ch.visible !== undefined) p.activeScene = null;
        return p;
      }
      case 'surface:remove':
        p.surfaces = p.surfaces.filter((s) => s.id !== a.id);
        return p;
      case 'surface:duplicate': {
        const i = findIndex(p, a.id);
        if (i < 0) return p;
        const s = clone(p.surfaces[i]);
        s.id = uid('s');
        s.name = (s.name + ' copy').slice(0, 60);
        s.corners = s.corners.map(([x, y]) => [x + 0.03, y + 0.03]);
        p.surfaces.splice(i + 1, 0, normalizeSurface(s));
        return p;
      }
      case 'surface:move': {
        const i = findIndex(p, a.id);
        const j = i + (a.dir > 0 ? 1 : -1);
        if (i < 0 || j < 0 || j >= p.surfaces.length) return p;
        const [s] = p.surfaces.splice(i, 1);
        p.surfaces.splice(j, 0, s);
        return p;
      }
      case 'surface:resetCorners': {
        const i = findIndex(p, a.id);
        if (i >= 0) p.surfaces[i].corners = defaultCorners(i);
        return p;
      }
      case 'surfaces:applyLook': {
        for (const s of p.surfaces) {
          if (a.ids && !a.ids.includes(s.id)) continue;
          s.effect = a.effect;
          s.params = clone(a.params || {});
        }
        p.activeScene = null;
        return p;
      }
      case 'global:update': {
        const ch = Object.assign({}, a.changes || {});
        if (ch.autoplay) ch.autoplay = Object.assign({}, p.global.autoplay, ch.autoplay);
        p.global = Object.assign({}, p.global, ch);
        return normalizeProject(p);
      }
      case 'scene:save': {
        const looks = {};
        for (const s of p.surfaces) looks[s.id] = { effect: s.effect, params: clone(s.params), visible: s.visible, opacity: s.opacity };
        if (a.id) {
          const sc = p.scenes.find((x) => x.id === a.id);
          if (sc) { sc.looks = looks; p.activeScene = sc.id; return p; }
        }
        const sc = { id: uid('c'), name: a.name || `Scene ${p.scenes.length + 1}`, looks };
        p.scenes.push(sc);
        p.activeScene = sc.id;
        return p;
      }
      case 'scene:apply': {
        const sc = p.scenes.find((x) => x.id === a.id);
        if (!sc) return p;
        for (const s of p.surfaces) {
          const l = sc.looks[s.id];
          if (!l) continue;
          if (l.effect) s.effect = l.effect;
          s.params = clone(l.params || {});
          if (l.visible !== undefined) s.visible = !!l.visible;
          if (l.opacity !== undefined) s.opacity = clamp(num(l.opacity, 1), 0, 1);
        }
        p.activeScene = sc.id;
        return p;
      }
      case 'scene:rename': {
        const sc = p.scenes.find((x) => x.id === a.id);
        if (sc) sc.name = String(a.name || '').slice(0, 60) || sc.name;
        return p;
      }
      case 'scene:remove':
        p.scenes = p.scenes.filter((x) => x.id !== a.id);
        if (p.activeScene === a.id) p.activeScene = null;
        return p;
      // ----- custom things: shader code, saved effects, color sets
      case 'custom:save': {
        const item = normalizeCustomEffects([{ id: a.id, name: a.name, glsl: a.glsl }])[0];
        if (!item) return p;
        const i = p.customEffects.findIndex((x) => x.id === item.id);
        if (i >= 0) p.customEffects[i] = item; else p.customEffects.push(item);
        p.customEffects = normalizeCustomEffects(p.customEffects);
        return p;
      }
      case 'custom:remove': {
        p.customEffects = p.customEffects.filter((x) => x.id !== a.id);
        const gone = 'custom:' + a.id;
        for (const s of p.surfaces) if (s.effect === gone) { s.effect = 'maker'; s.params = {}; }
        return p;
      }
      case 'my:save': {
        const item = normalizeMyEffects([{ id: a.id, name: a.name, effect: a.effect, params: a.params }])[0];
        if (!item) return p;
        const i = p.myEffects.findIndex((x) => x.id === item.id);
        if (i >= 0) p.myEffects[i] = item; else p.myEffects.push(item);
        return p;
      }
      case 'my:remove':
        p.myEffects = p.myEffects.filter((x) => x.id !== a.id);
        return p;
      case 'palette:save': {
        const item = normalizePalettes([{ id: a.id, name: a.name, colors: a.colors }])[0];
        if (!item) return p;
        const i = p.palettes.findIndex((x) => x.id === item.id);
        if (i >= 0) p.palettes[i] = item; else p.palettes.push(item);
        return p;
      }
      case 'palette:remove':
        p.palettes = p.palettes.filter((x) => x.id !== a.id);
        return p;
      case 'scene:move': {
        const i = p.scenes.findIndex((x) => x.id === a.id);
        const j = i + (a.dir > 0 ? 1 : -1);
        if (i < 0 || j < 0 || j >= p.scenes.length) return p;
        const [s] = p.scenes.splice(i, 1);
        p.scenes.splice(j, 0, s);
        return p;
      }
      default:
        return p;
    }
  }

  function historyKey(a) {
    if (a.type === 'surface:update') return 'su:' + a.id + ':' + Object.keys(a.changes || {}).sort().join(',') + ':' + Object.keys((a.changes && a.changes.params) || {}).join(',');
    if (a.type === 'global:update') return 'gu:' + Object.keys(a.changes || {}).sort().join(',');
    return null; // never merge
  }

  function skipsHistory(a) {
    if (a.type === 'global:update') return Object.keys(a.changes || {}).every((k) => NO_HISTORY_GLOBAL.has(k));
    return false;
  }

  function createStore(initial) {
    let state = normalizeProject(initial || demoProject());
    let past = [];
    let future = [];
    let lastKey = null;
    let lastTime = 0;
    const subs = new Set();

    function emit(meta) { for (const fn of subs) fn(state, meta); }

    // Undo/redo restores edits, but keeps the current view switches (blackout, test pattern...)
    function keepView(restored) {
      const out = clone(restored);
      for (const k of NO_HISTORY_GLOBAL) out.global[k] = state.global[k];
      return out;
    }

    function dispatch(a) {
      if (!a || typeof a.type !== 'string') return state;
      if (a.type === 'undo') {
        if (!past.length) return state;
        future.push(state);
        state = keepView(past.pop());
        lastKey = null;
        emit({ action: a });
        return state;
      }
      if (a.type === 'redo') {
        if (!future.length) return state;
        past.push(state);
        state = keepView(future.pop());
        lastKey = null;
        emit({ action: a });
        return state;
      }
      const prev = state;
      let next;
      try {
        next = reduce(clone(state), a);
      } catch (e) {
        console.error('SmartLights: action failed', a.type, e);
        return state;
      }
      if (!skipsHistory(a)) {
        const key = historyKey(a);
        const now = Date.now();
        const merge = key && key === lastKey && now - lastTime < 1000;
        if (!merge) {
          past.push(prev);
          if (past.length > 200) past.shift();
        }
        future = [];
        lastKey = key;
        lastTime = now;
      }
      state = next;
      emit({ action: a });
      return state;
    }

    return {
      get state() { return state; },
      get canUndo() { return past.length > 0; },
      get canRedo() { return future.length > 0; },
      dispatch,
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
      clearHistory() { past = []; future = []; },
    };
  }

  // Picks the next scene for autoplay.
  function nextSceneId(p) {
    if (!p.scenes.length) return null;
    const i = p.scenes.findIndex((s) => s.id === p.activeScene);
    return p.scenes[(i + 1) % p.scenes.length].id;
  }

  return { createStore, normalizeProject, demoProject, newSurface, reduce, nextSceneId, uid, defaultPoints, MAX_POINTS };
});
