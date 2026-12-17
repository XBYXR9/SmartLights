/* SmartLights control window */
(function () {
  'use strict';
  const { h, buildParams } = window.SLUI;
  const FX = window.SLEffects;
  const C = window.SLCustom;
  const bridge = window.SLBridge.create('control');
  const $ = (s) => document.querySelector(s);

  let state = null;
  let meta = { canUndo: false, canRedo: false };
  let selected = null;
  let outputStatus = { open: false, fullscreen: false };
  let editPreview = true;
  let inspector = { id: null, effect: null, params: null, testPattern: null };
  let renamingSurface = null;
  let renamingScene = null;

  const dispatch = (a) => bridge.dispatch(a);
  const sel = () => (state && selected ? state.surfaces.find((s) => s.id === selected) : null);
  const hueOf = (i) => `hsl(${(i * 67 + 190) % 360},100%,62%)`;

  function toast(msg, kind) {
    const el = h('div', { class: 'toast ' + (kind || '') }, msg);
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  // ---------------------------------------------------------------- engine
  const stage = $('#stage');
  const engine = new window.SLEngine.Engine(stage, {
    interactive: true,
    quality: 1,
    maxSize: 900,
    onCorners: (id, corners) => dispatch({ type: 'surface:update', id, changes: { corners } }),
    onPoints: (id, points) => dispatch({ type: 'surface:update', id, changes: { points } }),
    onSelect: (id) => { selected = id; renderSurfaces(); renderInspector(); },
  });
  engine.start();

  // keep the preview the same shape as the projector picture
  function fitStage() {
    const wrap = $('#stage-wrap');
    const aspect = state ? state.global.outputAspect : 16 / 9;
    const W = wrap.clientWidth - 36, H = wrap.clientHeight - 36;
    let w = W, hh = W / aspect;
    if (hh > H) { hh = H; w = H * aspect; }
    stage.style.width = Math.max(50, Math.floor(w)) + 'px';
    stage.style.height = Math.max(30, Math.floor(hh)) + 'px';
  }
  new ResizeObserver(fitStage).observe($('#stage-wrap'));

  // ---------------------------------------------------------------- state
  function onState(s, m) {
    const prevAspect = state && state.global.outputAspect;
    state = s;
    if (m) meta = Object.assign(meta, m);
    if (selected && !state.surfaces.some((x) => x.id === selected)) selected = null;
    engine.setProject(state);
    if (engine.selected !== selected) { engine.selected = selected; engine.drawOverlay(); }
    if (prevAspect !== state.global.outputAspect) fitStage();
    renderTopbar();
    renderSurfaces();
    renderScenes();
    renderInspector();
    renderToolbar();
  }
  bridge.onState(onState);
  bridge.getState().then((s) => { onState(s); if (bridge.getMeta) bridge.getMeta().then((m) => { meta = m; renderTopbar(); }); if (s.surfaces[0]) { selected = s.surfaces[0].id; engine.select(selected); } });

  // ---------------------------------------------------------------- top bar
  function renderTopbar() {
    const g = state.global;
    const name = $('#show-name');
    if (document.activeElement !== name) name.value = state.name;
    setVal('#g-brightness', g.brightness);
    setVal('#g-speed', g.speed);
    setVal('#audio-gain', g.audioGain);
    setVal('#glow', g.glow);
    setVal('#glow-size', g.glowSize);
    $('#glow-val').textContent = g.glow ? g.glow.toFixed(2) : 'off';
    $('#glow-size-val').textContent = g.glowSize.toFixed(2);
    if (document.activeElement !== $('#quality')) $('#quality').value = g.quality;
    $('#gain-val').textContent = g.audioGain.toFixed(1) + '×';
    $('#btn-blackout').classList.toggle('on', g.blackout);
    $('#btn-blackout').textContent = g.blackout ? 'BLACKED OUT' : 'BLACKOUT';
    $('#btn-undo').disabled = !meta.canUndo;
    $('#btn-redo').disabled = !meta.canRedo;
    $('#btn-output').textContent = outputStatus.open ? 'Close Projector' : 'Open Projector';
    $('#btn-output').classList.toggle('primary', !outputStatus.open);
    $('#btn-fullscreen').disabled = !outputStatus.open;
    $('#stage-info').textContent = `Projector shape ${aspectLabel(g.outputAspect)} · ${state.surfaces.length} shape${state.surfaces.length === 1 ? '' : 's'}`;
    $('#empty-hint').hidden = state.surfaces.length > 0;
  }
  function aspectLabel(a) {
    const known = [[16 / 9, '16:9'], [16 / 10, '16:10'], [4 / 3, '4:3'], [21 / 9, '21:9'], [1, '1:1']];
    for (const [v, l] of known) if (Math.abs(a - v) < 0.02) return l;
    return a.toFixed(2) + ':1';
  }
  function setVal(sel, v) { const el = $(sel); if (document.activeElement !== el) el.value = v; }

  $('#show-name').addEventListener('change', (e) => dispatch({ type: 'project:rename', name: e.target.value }));
  $('#g-brightness').addEventListener('input', (e) => dispatch({ type: 'global:update', changes: { brightness: +e.target.value } }));
  $('#g-speed').addEventListener('input', (e) => dispatch({ type: 'global:update', changes: { speed: +e.target.value } }));
  $('#btn-blackout').addEventListener('click', toggleBlackout);
  $('#glow').addEventListener('input', (e) => dispatch({ type: 'global:update', changes: { glow: +e.target.value } }));
  $('#glow-size').addEventListener('input', (e) => dispatch({ type: 'global:update', changes: { glowSize: +e.target.value } }));
  $('#quality').addEventListener('change', (e) => dispatch({ type: 'global:update', changes: { quality: e.target.value } }));
  function toggleBlackout() { dispatch({ type: 'global:update', changes: { blackout: !state.global.blackout } }); }
  $('#btn-undo').addEventListener('click', () => dispatch({ type: 'undo' }));
  $('#btn-redo').addEventListener('click', () => dispatch({ type: 'redo' }));
  $('#btn-save').addEventListener('click', () => saveShow(false));
  $('#btn-open').addEventListener('click', openShow);
  $('#btn-new').addEventListener('click', (e) => { e.stopPropagation(); $('#menu-new').hidden = !$('#menu-new').hidden; });
  document.addEventListener('click', () => { $('#menu-new').hidden = true; });
  document.querySelectorAll('[data-new]').forEach((b) => b.addEventListener('click', () => newShow(b.dataset.new === 'demo')));

  async function saveShow(as) {
    const r = await bridge.project.save(as);
    if (r && r.ok) toast('Show saved' + (r.path ? ': ' + r.path.split(/[\\/]/).pop() : ''));
  }
  async function openShow() {
    const r = await bridge.project.open();
    if (r && r.error) toast(r.error, 'error');
    else if (r && r.ok) { selected = state.surfaces[0] ? state.surfaces[0].id : null; engine.select(selected); toast('Show opened'); }
  }
  async function newShow(demo) {
    if (!confirm(demo ? 'Start the demo show? Unsaved changes in this show will be lost (you can still Undo).' : 'Start a new empty show? Unsaved changes in this show will be lost (you can still Undo).')) return;
    if (bridge.project.newShow) await bridge.project.newShow(demo);
    else dispatch({ type: 'project:new', demo });
    selected = state.surfaces[0] ? state.surfaces[0].id : null;
    engine.select(selected);
  }

  // ---------------------------------------------------------------- output
  async function refreshDisplays() {
    const list = bridge.displays ? await bridge.displays() : [];
    const s = $('#display-select');
    s.innerHTML = '';
    if (!list.length) {
      s.appendChild(h('option', { value: '' }, bridge.isWeb ? 'Opens in a new window' : 'Screen'));
      s.disabled = bridge.isWeb;
      return;
    }
    const auto = list.find((d) => !d.primary) || list[0];
    for (const d of list) s.appendChild(h('option', { value: d.id }, d.label));
    s.value = outputStatus.displayId != null && list.some((d) => String(d.id) === String(outputStatus.displayId)) ? outputStatus.displayId : auto.id;
    $('#status-right').textContent = list.length > 1 ? `${list.length} screens found` : 'Only 1 screen found. Plug in your projector, or test in a window.';
  }
  async function updateOutputStatus(st) {
    outputStatus = st || await bridge.output.getStatus();
    if (state) renderTopbar();
  }
  bridge.output.onStatus((st) => { updateOutputStatus(st); refreshDisplays(); });
  updateOutputStatus().then(refreshDisplays);

  $('#btn-output').addEventListener('click', async () => {
    if (outputStatus.open) await bridge.output.close();
    else {
      const v = $('#display-select').value;
      await bridge.output.open(v === '' ? null : isNaN(+v) ? v : +v);
    }
    updateOutputStatus();
  });
  $('#display-select').addEventListener('change', async (e) => {
    if (outputStatus.open) await bridge.output.open(isNaN(+e.target.value) ? e.target.value : +e.target.value);
  });
  $('#btn-fullscreen').addEventListener('click', () => bridge.output.toggleFullscreen());

  // ---------------------------------------------------------------- stage toolbar
  function renderToolbar() {
    const g = state.global;
    $('#t-edit').classList.toggle('on', editPreview);
    $('#t-outlines').classList.toggle('on', g.showOutlines);
    $('#t-edit-output').classList.toggle('on', g.editOnOutput);
    $('#t-test').classList.toggle('on', g.testPattern);
  }
  $('#t-edit').addEventListener('click', () => { editPreview = !editPreview; engine.setEditing(editPreview); renderToolbar(); });
  $('#t-outlines').addEventListener('click', () => dispatch({ type: 'global:update', changes: { showOutlines: !state.global.showOutlines } }));
  $('#t-edit-output').addEventListener('click', () => {
    const on = !state.global.editOnOutput;
    dispatch({ type: 'global:update', changes: { editOnOutput: on } });
    if (on && !outputStatus.open) toast('Open the projector to see the handles on your object.');
  });
  $('#t-test').addEventListener('click', toggleTest);
  function toggleTest() { dispatch({ type: 'global:update', changes: { testPattern: !state.global.testPattern } }); }

  // ---------------------------------------------------------------- surfaces list
  document.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => addSurface(b.dataset.add)));
  function addSurface(shape) {
    const names = { quad: 'Box', ellipse: 'Circle', triangle: 'Triangle' };
    const before = new Set(state.surfaces.map((s) => s.id));
    const n = state.surfaces.filter((s) => s.shape === shape).length + 1;
    dispatch({ type: 'surface:add', shape, name: `${names[shape] || 'Shape'} ${n}`, effect: shape === 'triangle' ? 'xmaslights' : shape === 'ellipse' ? 'plasma' : 'grid' });
    // select the new one once the state comes back
    const pick = () => {
      const s = state.surfaces.find((x) => !before.has(x.id));
      if (s) { selected = s.id; engine.select(s.id); } else setTimeout(pick, 30);
    };
    setTimeout(pick, 0);
  }

  function renderSurfaces() {
    const ul = $('#surface-list');
    if (ul.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    ul.innerHTML = '';
    if (!state.surfaces.length) { ul.appendChild(h('li', { class: 'empty' }, 'Add a shape for each flat side of your object.')); return; }
    state.surfaces.forEach((s, i) => {
      const fx = FX.get(state.global.testPattern ? 'testcard' : s.effect);
      const li = h('li', { class: s.id === selected ? 'sel' : '', title: 'Click to select · double-click to rename' },
        h('span', { class: 'dot', style: { background: hueOf(i) } }),
        renamingSurface === s.id
          ? (() => {
            const inp = h('input', { class: 'rename', value: s.name });
            const done = () => { renamingSurface = null; if (inp.value.trim()) dispatch({ type: 'surface:update', id: s.id, changes: { name: inp.value.trim() } }); else renderSurfaces(); };
            inp.addEventListener('blur', done);
            inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { renamingSurface = null; renderSurfaces(); } e.stopPropagation(); });
            setTimeout(() => { inp.focus(); inp.select(); }, 0);
            return inp;
          })()
          : h('span', { class: 'name' }, s.name, ' ', h('span', { class: 'sub' }, fx.name)),
        h('button', { class: 'ico' + (s.visible ? '' : ' off'), title: s.visible ? 'Hide' : 'Show', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'surface:update', id: s.id, changes: { visible: !s.visible } }); } }, '👁'),
        h('button', { class: 'ico' + (s.locked ? '' : ' off'), title: s.locked ? 'Unlock corners' : 'Lock corners', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'surface:update', id: s.id, changes: { locked: !s.locked } }); } }, '🔒'),
        h('button', { class: 'ico', title: 'Move up (draw behind)', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'surface:move', id: s.id, dir: -1 }); } }, '▲'),
        h('button', { class: 'ico', title: 'Move down (draw in front)', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'surface:move', id: s.id, dir: 1 }); } }, '▼'),
      );
      li.addEventListener('click', () => { selected = s.id; engine.select(s.id); });
      li.addEventListener('dblclick', () => { renamingSurface = s.id; renderSurfaces(); });
      ul.appendChild(li);
    });
  }

  // ---------------------------------------------------------------- scenes
  $('#btn-scene-save').addEventListener('click', () => {
    const name = prompt('Name this scene:', `Scene ${state.scenes.length + 1}`);
    if (name !== null) dispatch({ type: 'scene:save', name: name.trim() || undefined });
  });
  $('#autoplay').addEventListener('change', (e) => dispatch({ type: 'global:update', changes: { autoplay: { enabled: e.target.checked } } }));
  $('#autoplay-interval').addEventListener('change', (e) => dispatch({ type: 'global:update', changes: { autoplay: { interval: +e.target.value || 20 } } }));
  $('#crossfade').addEventListener('input', (e) => dispatch({ type: 'global:update', changes: { crossfade: +e.target.value } }));

  function renderScenes() {
    const g = state.global;
    $('#autoplay').checked = g.autoplay.enabled;
    setVal('#autoplay-interval', g.autoplay.interval);
    setVal('#crossfade', g.crossfade);
    $('#crossfade-val').textContent = g.crossfade ? g.crossfade.toFixed(1) + ' s' : 'off';
    const ul = $('#scene-list');
    if (ul.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    ul.innerHTML = '';
    if (!state.scenes.length) { ul.appendChild(h('li', { class: 'empty' }, 'Set up a look, then press "+ Save current".')); return; }
    state.scenes.forEach((sc, i) => {
      const nameEl = renamingScene === sc.id
        ? (() => {
          const inp = h('input', { class: 'rename', value: sc.name });
          const done = () => { renamingScene = null; dispatch({ type: 'scene:rename', id: sc.id, name: inp.value }); };
          inp.addEventListener('blur', done);
          inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { renamingScene = null; renderScenes(); } e.stopPropagation(); });
          setTimeout(() => { inp.focus(); inp.select(); }, 0);
          return inp;
        })()
        : h('span', { class: 'name' }, sc.name);
      const li = h('li', { class: sc.id === state.activeScene ? 'active' : '', title: 'Click to show this scene · double-click to rename' },
        h('span', { class: 'key' }, i < 9 ? String(i + 1) : ''),
        nameEl,
        h('button', { class: 'ico', title: 'Update this scene with what is showing now', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'scene:save', id: sc.id }); toast(`"${sc.name}" updated`); } }, '⟳'),
        h('button', { class: 'ico', title: 'Move up', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'scene:move', id: sc.id, dir: -1 }); } }, '▲'),
        h('button', { class: 'ico', title: 'Delete scene', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'scene:remove', id: sc.id }); } }, '✕'),
      );
      li.addEventListener('click', () => dispatch({ type: 'scene:apply', id: sc.id }));
      li.addEventListener('dblclick', () => { renamingScene = sc.id; renderScenes(); });
      ul.appendChild(li);
    });
  }

  // ---------------------------------------------------------------- inspector
  const thumbs = [];
  let paramsUI = null;

  function renderInspector() {
    const root = $('#inspector');
    const s = sel();
    const tp = state.global.testPattern;
    if (!s) {
      if (inspector.id === null && root.childElementCount) return;
      inspector = { id: null };
      thumbs.length = 0;
      root.innerHTML = '';
      root.appendChild(h('div', { class: 'inspector-empty' },
        h('div', { class: 'big' }, '✨'),
        h('p', null, 'Click a shape in the preview (or in the list) to pick its effect and colors.'),
        state.surfaces.length ? null : h('button', { class: 'btn primary', onclick: () => addSurface('quad') }, '+ Add a shape')));
      return;
    }
    // Only rebuild when the selection, effect or your own effects/colors changed; otherwise just update values
    const mine = customKey();
    if (inspector.id === s.id && inspector.effect === s.effect && inspector.testPattern === tp && inspector.mine === mine && inspector.shape === s.shape) {
      updateInspectorValues(s);
      return;
    }
    const keepScroll = inspector.id === s.id ? root.scrollTop : 0;
    requestAnimationFrame(() => { root.scrollTop = keepScroll; });
    inspector = { id: s.id, effect: s.effect, testPattern: tp, mine, shape: s.shape };
    root.innerHTML = '';
    for (const th of thumbs) if (th.dispose) th.dispose();
    thumbs.length = 0;

    // --- title
    const nameInp = h('input', { type: 'text', value: s.name, title: 'Shape name' });
    nameInp.addEventListener('change', () => dispatch({ type: 'surface:update', id: s.id, changes: { name: nameInp.value.trim() || s.name } }));
    nameInp.dataset.k = 'name';
    root.appendChild(h('section', { class: 'card' },
      h('div', { class: 'insp-title' }, nameInp,
        h('button', { class: 'btn icon', title: 'Duplicate (Ctrl+D)', onclick: () => dispatch({ type: 'surface:duplicate', id: s.id }) }, '⧉'),
        h('button', { class: 'btn icon danger', title: 'Delete (Del)', onclick: () => removeSelected() }, '🗑'))));

    if (tp) root.appendChild(h('section', { class: 'card' }, h('p', { class: 'hint' }, 'Test pattern is on, so every shape shows its name and numbered corners (1 to 4, clockwise from top-left). Turn it off to see your effects.')));

    // --- effect picker
    const pick = h('section', { class: 'card' });
    pick.appendChild(h('div', { class: 'card-head' }, h('h2', null, 'Effect'),
      h('button', { class: 'btn small', title: 'Give every shape this effect and these settings', onclick: () => { dispatch({ type: 'surfaces:applyLook', effect: s.effect, params: s.params }); toast('Applied to all shapes'); } }, 'Use on all shapes')));
    pick.appendChild(myEffectsSection(s));
    const cats = FX.CATEGORY_ORDER;
    for (const cat of cats) {
      const fxs = FX.list.filter((e) => e.category === cat && e.id !== 'testcard');
      if (!fxs.length) continue;
      pick.appendChild(h('div', { class: 'fx-cat' }, cat));
      const grid = h('div', { class: 'fx-grid' });
      for (const fx of fxs) {
        const c = h('canvas', { width: 128, height: 80 });
        const tile = h('button', { class: 'fx-tile' + (fx.id === s.effect ? ' sel' : ''), title: fx.name, type: 'button' }, c, h('span', null, fx.name));
        tile.addEventListener('click', () => dispatch({ type: 'surface:update', id: s.id, changes: { effect: fx.id } }));
        thumbs.push(new window.SLEngine.Thumb(c, fx.id, fx.id === s.effect ? s.params : {}));
        grid.appendChild(tile);
      }
      pick.appendChild(grid);
    }
    root.appendChild(pick);

    // --- effect settings
    const fx = FX.get(s.effect);
    paramsUI = buildParams(fx, FX.withDefaults(s.effect, s.params), (key, value) => {
      const p = key === null ? value : { [key]: value };
      dispatch({ type: 'surface:update', id: s.id, changes: { params: p } });
    }, { pickMedia: bridge.pickMedia });
    const custom = fx.custom ? state.customEffects.find((x) => 'custom:' + x.id === fx.id) : null;
    root.appendChild(h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, fx.name + ' settings'),
        h('button', { class: 'btn small', title: 'Back to the default settings', onclick: () => dispatch({ type: 'surface:update', id: s.id, changes: { params: {} }, mergeParams: false }) }, 'Reset')),
      fx.custom && fx.check && !fx.check.ok ? h('p', { class: 'hint', style: { color: '#ffb3c0' } }, '⚠ This code has a mistake, so it shows nothing. Press "Edit code" to fix it.') : null,
      fx.params.length ? paramsUI.el : h('p', { class: 'hint' }, 'This effect has no settings.'),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', { class: 'btn small', title: 'Keep this effect with these settings in "My effects"', onclick: () => saveMyEffect(s) }, '★ Save as my effect'),
        custom
          ? h('button', { class: 'btn small', title: 'Change the code of this effect', onclick: () => editShader(custom) }, '✎ Edit code')
          : fx.gpu ? h('button', { class: 'btn small', title: 'Make your own copy of this effect and change its code', onclick: () => copyAsCode(fx) }, '</> Edit as code') : null)));

    // --- colors
    if (C.colorKeys(fx).length) root.appendChild(colorsCard(s, fx));

    // --- shape settings
    const shapeSeg = segmented([['quad', 'Box'], ['ellipse', 'Circle'], ['triangle', 'Triangle'], ['rounded', 'Rounded'], ['custom', 'Custom']], s.shape, (v) => dispatch({ type: 'surface:update', id: s.id, changes: { shape: v } }));
    shapeSeg.dataset.k = 'shape';
    const rotSeg = segmented([[0, '0°'], [90, '90°'], [180, '180°'], [270, '270°']], s.rotate, (v) => dispatch({ type: 'surface:update', id: s.id, changes: { rotate: +v } }));
    rotSeg.dataset.k = 'rotate';
    const shapeParams = {
      id: 'shape', name: 'Shape', params: [
        { key: 'opacity', label: 'Opacity', type: 'range', min: 0, max: 1, step: 0.01 },
        { key: 'feather', label: 'Soft edges', type: 'range', min: 0, max: 0.5, step: 0.01 },
        { key: 'speed', label: 'Speed', type: 'range', min: 0, max: 4, step: 0.05 },
        { key: 'blend', label: 'Blend', type: 'select', options: [{ value: 'normal', label: 'Normal' }, { value: 'screen', label: 'Screen (light)' }, { value: 'lighter', label: 'Add' }, { value: 'multiply', label: 'Multiply' }] },
        { key: 'flip', label: 'Mirror content', type: 'bool' },
        { key: 'audioReactive', label: 'React to music', type: 'bool' },
        { key: 'locked', label: 'Lock corners', type: 'bool' },
      ],
    };
    const shapeUI = buildParams(shapeParams, s, (key, value) => dispatch({ type: 'surface:update', id: s.id, changes: { [key]: value } }));
    inspector.shapeUI = shapeUI;
    root.appendChild(h('section', { class: 'card' },
      h('h2', null, 'Shape'),
      shapeSeg,
      s.shape === 'custom' ? customShapeTools(s) : null,
      h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Turn content'), rotSeg),
      shapeUI.el,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn small', onclick: () => dispatch({ type: 'surface:resetCorners', id: s.id }) }, 'Reset corners'),
        h('button', { class: 'btn small', onclick: () => { engine.selectedCorner = null; engine.drawOverlay(); } }, 'Select whole shape'))));
  }

  // ---------------------------------------------------------------- your own things
  function hashStr(str) { let x = 0; for (let i = 0; i < str.length; i++) x = (x * 31 + str.charCodeAt(i)) | 0; return x; }
  function customKey() {
    return [
      state.customEffects.map((x) => x.id + ':' + x.name + ':' + hashStr(x.glsl)).join(','),
      state.myEffects.map((x) => x.id + ':' + x.name).join(','),
      state.palettes.map((x) => x.id + ':' + x.colors.join('')).join(','),
    ].join('|');
  }

  function myEffectsSection(s) {
    const wrap = h('div');
    wrap.appendChild(h('div', { class: 'fx-cat' }, 'My effects'));
    const grid = h('div', { class: 'fx-grid' });
    // shaders you wrote
    for (const item of state.customEffects) {
      const id = 'custom:' + item.id;
      const def = window.SLEngine.resolveFx(id);
      const c = h('canvas', { width: 128, height: 80 });
      const tile = h('div', { class: 'fx-tile' + (id === s.effect ? ' sel' : '') + (def.id === 'broken' ? ' broken' : ''), title: item.name + ' (your code)', role: 'button', tabindex: 0 },
        c, h('span', null, item.name), h('i', { class: 'badge' }, '</>'),
        h('button', { class: 'tile-x tile-edit', title: 'Edit code', onclick: (e) => { e.stopPropagation(); editShader(item); } }, '✎'),
        h('button', { class: 'tile-x', title: 'Delete', onclick: (e) => { e.stopPropagation(); if (confirm(`Delete "${item.name}"? (You can Undo.)`)) dispatch({ type: 'custom:remove', id: item.id }); } }, '✕'));
      tile.addEventListener('click', () => dispatch({ type: 'surface:update', id: s.id, changes: { effect: id } }));
      thumbs.push(new window.SLEngine.Thumb(c, id, id === s.effect ? s.params : {}));
      grid.appendChild(tile);
    }
    // saved looks
    for (const item of state.myEffects) {
      const c = h('canvas', { width: 128, height: 80 });
      const tile = h('div', { class: 'fx-tile', title: `${item.name} (${FX.get(item.effect).name})`, role: 'button', tabindex: 0 },
        c, h('span', null, item.name), h('i', { class: 'badge' }, '★'),
        h('button', { class: 'tile-x', title: 'Delete', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'my:remove', id: item.id }); toast(`Deleted "${item.name}" (Ctrl+Z to undo)`); } }, '✕'));
      tile.addEventListener('click', () => dispatch({ type: 'surface:update', id: s.id, changes: { effect: item.effect, params: JSON.parse(JSON.stringify(item.params)) }, mergeParams: false }));
      thumbs.push(new window.SLEngine.Thumb(c, item.effect, item.params));
      grid.appendChild(tile);
    }
    const add = h('button', { class: 'fx-tile add', type: 'button', title: 'Write your own effect in shader code', onclick: () => editShader(null) }, h('b', null, '</>'), 'Write code');
    grid.appendChild(add);
    if (!state.myEffects.length) {
      grid.appendChild(h('button', { class: 'fx-tile add', type: 'button', title: 'Keep the effect and settings of this shape', onclick: () => saveMyEffect(s) }, h('b', null, '★'), 'Save this look'));
    }
    wrap.appendChild(grid);
    return wrap;
  }

  function saveMyEffect(s) {
    const fx = FX.get(s.effect);
    const name = prompt('Name your effect:', fx.name + ' (mine)');
    if (name === null) return;
    dispatch({ type: 'my:save', id: window.SLStore.uid('m'), name: name.trim() || fx.name, effect: s.effect, params: JSON.parse(JSON.stringify(s.params || {})) });
    toast('Saved to "My effects" ★');
  }

  function editShader(item) {
    const s = sel();
    C.openEditor({
      id: item ? item.id : null,
      name: item ? item.name : '',
      glsl: item ? item.glsl : '',
      canUse: !!s,
      audio: () => engine.audio,
      onSave: (it, use, ok) => {
        const id = it.id || window.SLStore.uid('x');
        dispatch({ type: 'custom:save', id, name: it.name, glsl: it.glsl });
        const cur = sel();
        if (use && cur) dispatch({ type: 'surface:update', id: cur.id, changes: { effect: 'custom:' + id } });
        toast(ok ? `Saved "${it.name}"` : `Saved "${it.name}", but it has a mistake so it shows nothing yet`, ok ? '' : 'error');
        return id;
      },
      onDelete: (id) => { dispatch({ type: 'custom:remove', id }); toast('Deleted (Ctrl+Z to undo)'); },
    });
  }

  function copyAsCode(fx) {
    const s = sel();
    C.openEditor({
      id: null, name: fx.name + ' (my copy)', glsl: FX.toCode(fx.id), canUse: !!s, audio: () => engine.audio,
      onSave: (it, use, ok) => {
        const id = it.id || window.SLStore.uid('x');
        dispatch({ type: 'custom:save', id, name: it.name, glsl: it.glsl });
        const cur = sel();
        if (use && cur) dispatch({ type: 'surface:update', id: cur.id, changes: { effect: 'custom:' + id } });
        toast(ok ? `Saved "${it.name}"` : `Saved "${it.name}", but it has a mistake`, ok ? '' : 'error');
        return id;
      },
      onDelete: (id) => dispatch({ type: 'custom:remove', id }),
    });
  }

  function colorsCard(s, fx) {
    const apply = (colors, all) => {
      if (all) {
        for (const x of state.surfaces) {
          const f = FX.get(x.effect);
          if (C.colorKeys(f).length) dispatch({ type: 'surface:update', id: x.id, changes: { params: C.paletteParams(f, colors) } });
        }
        toast('Colors put on every shape');
      } else dispatch({ type: 'surface:update', id: s.id, changes: { params: C.paletteParams(fx, colors) } });
    };
    const chip = (pal, mine) => {
      const b = h('button', { class: 'pal', type: 'button', title: 'Click: use these colors · Shift+click: use on every shape' },
        h('span', { class: 'sw' }, pal.colors.map((c) => h('i', { style: { background: c } }))),
        h('span', null, pal.name),
        mine ? h('span', { class: 'tile-x', title: 'Delete', role: 'button', onclick: (e) => { e.stopPropagation(); dispatch({ type: 'palette:remove', id: pal.id }); } }, '✕') : null);
      b.addEventListener('click', (e) => apply(pal.colors, e.shiftKey));
      return b;
    };
    const mineGrid = h('div', { class: 'palettes' }, state.palettes.map((p) => chip(p, true)));
    const builtGrid = h('div', { class: 'palettes' }, C.PALETTES.map((p) => chip(p, false)));
    const saveBtn = h('button', { class: 'btn small', title: 'Keep the colors of this shape as a color set', onclick: () => {
      const colors = C.currentColors(fx, FX.withDefaults(s.effect, sel().params));
      if (!colors.length) return;
      const name = prompt('Name these colors:', 'My colors');
      if (name === null) return;
      dispatch({ type: 'palette:save', id: window.SLStore.uid('p'), name: name.trim() || 'My colors', colors });
      toast('Color set saved');
    } }, '+ Save these colors');
    const shuffle = h('button', { class: 'btn small', title: 'Random nice colors', onclick: () => {
      const base = Math.random() * 360;
      const colors = [0, 1, 2].map((i) => hslHex((base + i * (90 + Math.random() * 60)) % 360, 90, 58));
      apply(colors, false);
    } }, '🎲 Surprise me');
    return h('section', { class: 'card' },
      h('h2', null, 'Colors'),
      h('div', { class: 'btn-row', style: { margin: '8px 0 2px' } }, shuffle, saveBtn),
      state.palettes.length ? h('div', { class: 'fx-cat' }, 'My colors') : null,
      state.palettes.length ? mineGrid : null,
      h('div', { class: 'fx-cat' }, 'Color sets'),
      builtGrid,
      h('p', { class: 'hint' }, 'Tip: Shift+click a color set to put it on every shape.'));
  }

  function hslHex(hh, ss, ll) {
    ss /= 100; ll /= 100;
    const k = (n) => (n + hh / 30) % 12;
    const a = ss * Math.min(ll, 1 - ll);
    const f = (n) => ll - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return '#' + [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
  }

  function customShapeTools(s) {
    const grid = h('div', { class: 'shape-presets' }, C.SHAPE_PRESETS.map((p) => {
      const b = h('button', { type: 'button', title: p.name }, C.shapeIcon(p.points), p.name);
      b.addEventListener('click', () => dispatch({ type: 'surface:update', id: s.id, changes: { points: p.points.map((c) => c.slice()) } }));
      return b;
    }));
    return h('div', null,
      grid,
      h('p', { class: 'hint' }, 'Drag the small blue diamonds in the preview to change the outline. Double-click a line to add a point, double-click a point to remove it.'));
  }

  function updateInspectorValues(s) {
    if (paramsUI) paramsUI.update(FX.withDefaults(s.effect, s.params));
    if (inspector.shapeUI) inspector.shapeUI.update(s);
    const root = $('#inspector');
    const nameInp = root.querySelector('[data-k=name]');
    if (nameInp && document.activeElement !== nameInp) nameInp.value = s.name;
    for (const k of ['shape', 'rotate']) {
      const seg = root.querySelector(`[data-k=${k}]`);
      if (seg) seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(s[k])));
    }
  }

  function segmented(options, value, onPick) {
    const el = h('div', { class: 'segmented' });
    for (const [v, label] of options) {
      const b = h('button', { type: 'button', class: String(v) === String(value) ? 'on' : '' }, label);
      b.dataset.v = String(v);
      b.addEventListener('click', () => onPick(v));
      el.appendChild(b);
    }
    return el;
  }

  // animate the effect thumbnails (~30 fps)
  let thumbLast = performance.now(), thumbTick = 0;
  (function thumbLoop(now) {
    const dt = Math.min(0.1, (now - thumbLast) / 1000);
    thumbLast = now;
    if ((thumbTick++ & 1) === 0 && thumbs.length && document.visibilityState === 'visible') {
      for (const t of thumbs) t.draw(dt * 2, engine.audio);
    }
    requestAnimationFrame(thumbLoop);
  })(performance.now());

  function removeSelected() {
    const s = sel();
    if (!s) return;
    dispatch({ type: 'surface:remove', id: s.id });
    toast(`Deleted "${s.name}" (Ctrl+Z to undo)`);
  }

  // ---------------------------------------------------------------- music / microphone
  const mic = { on: false, stream: null, ctx: null, analyser: null, data: null, avg: 0, beat: 0, lastBeat: 0 };
  async function listMics() {
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
      const s = $('#mic-select');
      const cur = s.value;
      s.innerHTML = '';
      s.appendChild(h('option', { value: '' }, 'Default microphone'));
      devs.forEach((d, i) => { if (d.deviceId && d.deviceId !== 'default') s.appendChild(h('option', { value: d.deviceId }, d.label || `Microphone ${i + 1}`)); });
      s.value = cur;
    } catch (e) { /* no devices */ }
  }
  listMics();
  async function startMic() {
    stopMic();
    try {
      const id = $('#mic-select').value;
      mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: id ? { exact: id } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      mic.ctx = new AudioContext();
      const src = mic.ctx.createMediaStreamSource(mic.stream);
      mic.analyser = mic.ctx.createAnalyser();
      mic.analyser.fftSize = 2048;
      mic.analyser.smoothingTimeConstant = 0.6;
      src.connect(mic.analyser);
      mic.data = new Uint8Array(mic.analyser.frequencyBinCount);
      mic.on = true;
      listMics();
      toast('Listening to music 🎵');
    } catch (e) {
      toast('Could not use the microphone: ' + e.message, 'error');
      mic.on = false;
    }
    $('#btn-mic').classList.toggle('on', mic.on);
    $('#btn-mic').textContent = mic.on ? '🎤 Stop' : '🎤 Listen';
  }
  function stopMic() {
    if (mic.stream) mic.stream.getTracks().forEach((t) => t.stop());
    if (mic.ctx) mic.ctx.close();
    Object.assign(mic, { on: false, stream: null, ctx: null, analyser: null });
    const silent = { level: 0, bands: new Array(16).fill(0), beat: 0 };
    engine.setAudio(silent);
    bridge.sendAudio(silent);
    $('#mic-level').style.width = '0';
    $('#btn-mic').classList.remove('on');
    $('#btn-mic').textContent = '🎤 Listen';
  }
  $('#btn-mic').addEventListener('click', () => (mic.on ? stopMic() : startMic()));
  $('#mic-select').addEventListener('change', () => { if (mic.on) startMic(); });
  $('#audio-gain').addEventListener('input', (e) => { dispatch({ type: 'global:update', changes: { audioGain: +e.target.value } }); });

  // Split the spectrum into 16 bands (log spaced), find the level and beats.
  (function audioLoop() {
    if (mic.on && mic.analyser) {
      const gain = state ? state.global.audioGain : 1;
      mic.analyser.getByteFrequencyData(mic.data);
      const n = mic.data.length, bands = new Array(16);
      const nyq = mic.ctx.sampleRate / 2;
      let sum = 0;
      for (let b = 0; b < 16; b++) {
        const f0 = 30 * Math.pow(16000 / 30, b / 16), f1 = 30 * Math.pow(16000 / 30, (b + 1) / 16);
        const i0 = Math.max(0, Math.floor((f0 / nyq) * n)), i1 = Math.min(n, Math.max(i0 + 1, Math.ceil((f1 / nyq) * n)));
        let s = 0;
        for (let i = i0; i < i1; i++) s += mic.data[i];
        const v = Math.min(1, (s / (i1 - i0) / 255) * gain * (1 + b * 0.04));
        bands[b] = v;
        sum += v;
      }
      const level = Math.min(1, (sum / 16) * 1.3);
      const bass = (bands[0] + bands[1] + bands[2] + bands[3]) / 4;
      mic.avg = mic.avg * 0.95 + bass * 0.05;
      const now = performance.now();
      if (bass > mic.avg * 1.35 && bass > 0.25 && now - mic.lastBeat > 220) { mic.beat = 1; mic.lastBeat = now; } else mic.beat *= 0.88;
      const a = { level, bands, beat: mic.beat };
      engine.setAudio(a);
      bridge.sendAudio(a);
      $('#mic-level').style.width = (level * 100).toFixed(0) + '%';
    }
    requestAnimationFrame(audioLoop);
  })();

  // ---------------------------------------------------------------- phone remote dialog
  let remoteInfo = null;
  $('#btn-remote').addEventListener('click', async () => {
    remoteInfo = await bridge.remote.get();
    renderRemote();
    $('#dlg-remote').showModal();
  });
  bridge.remote.onChange((info) => { remoteInfo = info; if ($('#dlg-remote').open) renderRemote(); });

  function renderRemote() {
    const body = $('#remote-body');
    body.innerHTML = '';
    const r = remoteInfo || {};
    if (!r.supported) {
      body.appendChild(h('p', null, 'The phone remote works in the SmartLights desktop app (it runs a tiny server on your Wi-Fi). Download the app to use it.'));
      return;
    }
    const sw = h('input', { type: 'checkbox', checked: !!r.enabled });
    sw.addEventListener('change', async () => {
      const info = await bridge.remote.set({ enabled: sw.checked });
      remoteInfo = info;
      if (info.error) toast(info.error, 'error');
      renderRemote();
    });
    body.appendChild(h('label', { class: 'row bool' }, h('span', { class: 'lbl' }, h('span', { class: 'status-dot' + (r.running ? ' on' : '') }), r.running ? 'Phone remote is ON' : 'Turn on phone remote'), h('span', { class: 'switch' }, sw, h('i'))));
    if (r.running) {
      body.appendChild(h('div', { class: 'remote-qr' },
        r.qr ? h('img', { src: r.qr, alt: 'QR code' }) : null,
        h('div', null,
          h('p', null, 'Scan with your phone camera. Your phone must be on the ', h('b', null, 'same Wi-Fi'), ' as this computer.'),
          h('div', { class: 'hint' }, 'PIN'),
          h('div', { class: 'pin' }, String(r.pin).replace(/(\d{4})(?=\d)/g, '$1 ')),
          h('div', { class: 'hint' }, `${r.clients || 0} phone${r.clients === 1 ? '' : 's'} connected`))));
      const urls = h('div', { class: 'remote-urls' }, h('div', { class: 'hint' }, 'Or type this address in the phone browser:'), ...(r.urls || []).map((u) => h('code', null, u)));
      if (!r.urls || !r.urls.length) urls.appendChild(h('p', { class: 'hint' }, 'No network found. Connect this computer to Wi-Fi.'));
      body.appendChild(urls);
      body.appendChild(h('p', { class: 'hint' }, 'If the page won\'t load, allow SmartLights through your firewall (Windows asks the first time: pick "Private networks").'));
    }
    const port = h('input', { type: 'number', class: 'num', value: r.port, min: 1024, max: 65535 });
    body.appendChild(h('div', { class: 'btn-row', style: { marginTop: '10px', alignItems: 'center' } },
      h('span', { class: 'hint', style: { margin: 0 } }, 'Port'), port,
      h('button', { class: 'btn small', onclick: async () => { remoteInfo = await bridge.remote.set({ port: +port.value }); if (remoteInfo.error) toast(remoteInfo.error, 'error'); renderRemote(); } }, 'Apply'),
      h('button', { class: 'btn small', onclick: async () => { remoteInfo = await bridge.remote.set({ newPin: true }); renderRemote(); toast('New PIN made. Phones need to scan again.'); } }, 'New PIN')));
  }

  $('#btn-help').addEventListener('click', () => $('#dlg-help').showModal());

  // ---------------------------------------------------------------- keyboard
  bridge.onCommand((cmd) => {
    if (cmd === 'undo') dispatch({ type: 'undo' });
    if (cmd === 'redo') dispatch({ type: 'redo' });
    if (cmd === 'help') $('#dlg-help').showModal();
  });

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' && !['range', 'checkbox', 'color'].includes(t.type) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    if (typing || document.querySelector('dialog[open]')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (bridge.isWeb && mod) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { dispatch({ type: 'undo' }); e.preventDefault(); return; }
      if (k === 'y' || (k === 'z' && e.shiftKey)) { dispatch({ type: 'redo' }); e.preventDefault(); return; }
      if (k === 's') { saveShow(false); e.preventDefault(); return; }
      if (k === 'o') { openShow(); e.preventDefault(); return; }
    }
    if (mod && e.key.toLowerCase() === 'd') { const s = sel(); if (s) dispatch({ type: 'surface:duplicate', id: s.id }); e.preventDefault(); return; }
    if (mod) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { removeSelected(); e.preventDefault(); return; }
    if (e.key.startsWith('Arrow')) {
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      engine.nudge(dx, dy);
      e.preventDefault();
      return;
    }
    if (e.key === 'Tab') { engine.selectNextCorner(); e.preventDefault(); return; }
    if (e.key === 'Escape') { engine.select(null); return; }
    if (e.key.toLowerCase() === 'b') { toggleBlackout(); return; }
    if (e.key.toLowerCase() === 't') { toggleTest(); return; }
    if (/^[1-9]$/.test(e.key)) {
      const sc = state.scenes[+e.key - 1];
      if (sc) dispatch({ type: 'scene:apply', id: sc.id });
    }
  });

  // first-run help
  try {
    if (!localStorage.getItem('sl.seenHelp')) {
      localStorage.setItem('sl.seenHelp', '1');
      setTimeout(() => $('#dlg-help').showModal(), 600);
    }
  } catch (e) { /* ignore */ }
})();
