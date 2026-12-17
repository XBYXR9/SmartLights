/* SmartLights phone remote */
(function () {
  'use strict';
  const { h, buildParams } = window.SLUI;
  const FX = window.SLEffects;
  const $ = (s) => document.querySelector(s);

  let state = null;
  let ws = null;
  let selected = null;
  let tab = 'scenes';
  let fine = 1;
  let panelKey = null;
  let paramsUI = null;
  let retry = 500;

  // ---------- PIN ----------
  const url = new URL(location.href);
  let pin = url.searchParams.get('pin') || localStorage.getItem('sl.pin') || '';
  if (url.searchParams.get('pin')) { localStorage.setItem('sl.pin', pin); history.replaceState(null, '', location.pathname); }

  function askPin(msg) {
    $('#pin-screen').hidden = false;
    if (msg) $('#pin-screen .hint').textContent = msg;
    $('#pin').value = '';
    $('#pin').focus();
  }
  $('#pin-go').addEventListener('click', () => {
    pin = $('#pin').value.replace(/\D/g, '');
    localStorage.setItem('sl.pin', pin);
    $('#pin-screen').hidden = true;
    connect();
  });

  // ---------- connection ----------
  function setConn(text, cls) { const c = $('#conn'); c.textContent = text; c.className = 'conn ' + (cls || ''); }
  function connect() {
    if (!pin) return askPin();
    setConn('connecting…');
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?pin=${encodeURIComponent(pin)}`);
    let badPin = false;
    let lockedFor = 0;
    ws.onopen = () => { retry = 500; };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'state') { setConn('● connected', 'ok'); onState(m.state); }
      if (m.type === 'error' && m.error === 'bad-pin') badPin = true;
      if (m.type === 'error' && m.error === 'locked') lockedFor = m.retryIn || 60;
    };
    ws.onclose = (e) => {
      if (lockedFor || e.code === 4002) { const secs = lockedFor || 60; setConn('locked', 'bad'); askPin(`Too many wrong PINs. Wait ${secs > 90 ? Math.ceil(secs / 60) + ' minutes' : secs + ' seconds'}, then try again.`); return; }
      if (badPin || e.code === 4001) { setConn('wrong PIN', 'bad'); localStorage.removeItem('sl.pin'); askPin('That PIN didn\'t work. Check the number on the computer.'); return; }
      setConn('reconnecting…', 'bad');
      setTimeout(connect, retry);
      retry = Math.min(5000, retry * 1.6);
    };
  }
  function send(action) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'action', action })); }
  connect();

  // ---------- live preview / mapping stage ----------
  const engine = new window.SLEngine.Engine($('#stage'), {
    interactive: true,
    quality: 0.6,
    maxSize: 500,
    onCorners: (id, corners) => send({ type: 'surface:update', id, changes: { corners } }),
    onSelect: (id) => { if (id) selected = id; renderCornerPick(); renderChips(); },
  });

  function fitStage() {
    const box = $('.stage-box');
    const w = box.clientWidth || 300;
    const a = state ? state.global.outputAspect : 16 / 9;
    $('#stage').style.height = Math.round(w / a) + 'px';
  }
  new ResizeObserver(fitStage).observe($('.stage-box'));

  // ---------- state ----------
  function onState(s) {
    const prevAspect = state && state.global.outputAspect;
    state = s;
    FX.setCustom(s.customEffects);
    if (!selected || !s.surfaces.some((x) => x.id === selected)) selected = s.surfaces[0] ? s.surfaces[0].id : null;
    engine.setProject(s);
    if (engine.selected !== selected) { engine.selected = selected; engine.drawOverlay(); }
    if (prevAspect !== s.global.outputAspect) fitStage();
    render();
  }

  function render() {
    const g = state.global;
    $('#blackout').classList.toggle('on', g.blackout);
    $('#blackout').textContent = g.blackout ? 'BLACKED OUT (tap to show)' : 'BLACKOUT';
    if (document.activeElement !== $('#brightness')) $('#brightness').value = g.brightness;
    if (document.activeElement !== $('#speed')) $('#speed').value = g.speed;
    $('#autoplay').checked = g.autoplay.enabled;
    $('#edit-out').classList.toggle('on', g.editOnOutput);
    $('#test').classList.toggle('on', g.testPattern);
    renderScenes();
    renderChips();
    renderShapePanel();
    renderCornerPick();
  }

  function renderScenes() {
    const box = $('#scenes');
    box.innerHTML = '';
    if (!state.scenes.length) box.appendChild(h('p', { class: 'hint' }, 'No scenes yet.'));
    for (const sc of state.scenes) {
      box.appendChild(h('button', { class: sc.id === state.activeScene ? 'on' : '', onclick: () => send({ type: 'scene:apply', id: sc.id }) }, sc.name));
    }
  }

  function renderChips() {
    for (const id of ['#chips', '#map-chips']) {
      const box = $(id);
      box.innerHTML = '';
      for (const s of state.surfaces) {
        box.appendChild(h('button', { class: s.id === selected ? 'on' : '', onclick: () => { selected = s.id; engine.select(s.id); renderShapePanel(); renderChips(); } }, s.name));
      }
      if (!state.surfaces.length) box.appendChild(h('p', { class: 'hint' }, 'Add shapes on the computer first.'));
    }
  }

  function renderShapePanel() {
    const box = $('#shape-panel');
    const s = state.surfaces.find((x) => x.id === selected);
    if (!s) { box.innerHTML = ''; panelKey = null; return; }
    const key = s.id + '|' + s.effect + '|' + FX.customList().map((d) => d.id + d.name).join(',');
    if (key === panelKey && paramsUI) {
      paramsUI.update(FX.withDefaults(s.effect, s.params));
      const vis = box.querySelector('[data-k=visible]');
      if (vis) vis.checked = s.visible;
      box.querySelectorAll('.fx-list button').forEach((b) => b.classList.toggle('on', b.dataset.fx === s.effect));
      return;
    }
    panelKey = key;
    box.innerHTML = '';
    const vis = h('input', { type: 'checkbox', checked: s.visible });
    vis.dataset.k = 'visible';
    vis.addEventListener('change', () => send({ type: 'surface:update', id: s.id, changes: { visible: vis.checked } }));
    const list = h('div', { class: 'fx-list' });
    for (const fx of [...FX.customList(), ...FX.list]) {
      if (fx.id === 'testcard') continue;
      const b = h('button', { class: fx.id === s.effect ? 'on' : '', onclick: () => send({ type: 'surface:update', id: s.id, changes: { effect: fx.id } }) }, fx.name);
      b.dataset.fx = fx.id;
      list.appendChild(b);
    }
    const fx = FX.get(s.effect);
    paramsUI = buildParams(fx, FX.withDefaults(s.effect, s.params), (k, v) => send({ type: 'surface:update', id: s.id, changes: { params: k === null ? v : { [k]: v } } }));
    box.append(
      h('div', { class: 'panel' }, h('label', { class: 'row bool' }, h('span', { class: 'lbl' }, `Show "${s.name}"`), h('span', { class: 'switch' }, vis, h('i'))), h('h3', null, 'Effect'), list),
      h('div', { class: 'panel', style: { marginTop: '12px' } }, h('h3', null, fx.name + ' settings'), paramsUI.el),
      h('button', { class: 'btn wide', style: { marginTop: '12px' }, onclick: () => send({ type: 'surfaces:applyLook', effect: s.effect, params: s.params }) }, 'Use this look on all shapes'),
    );
  }

  function renderCornerPick() {
    const box = $('#corner-pick');
    box.innerHTML = '';
    const labels = ['1 ↖', '2 ↗', '3 ↘', '4 ↙'];
    labels.forEach((l, i) => box.appendChild(h('button', { class: engine.selectedCorner === i ? 'on' : '', onclick: () => { engine.selectedCorner = i; engine.drawOverlay(); renderCornerPick(); } }, l)));
    box.appendChild(h('button', { class: engine.selectedCorner == null ? 'on' : '', onclick: () => { engine.selectedCorner = null; engine.drawOverlay(); renderCornerPick(); } }, 'All'));
  }

  // ---------- controls ----------
  $('#blackout').addEventListener('click', () => send({ type: 'global:update', changes: { blackout: !state.global.blackout } }));
  $('#brightness').addEventListener('input', (e) => send({ type: 'global:update', changes: { brightness: +e.target.value } }));
  $('#speed').addEventListener('input', (e) => send({ type: 'global:update', changes: { speed: +e.target.value } }));
  $('#autoplay').addEventListener('change', (e) => send({ type: 'global:update', changes: { autoplay: { enabled: e.target.checked } } }));
  $('#save-scene').addEventListener('click', () => {
    const name = prompt('Scene name', `Scene ${state.scenes.length + 1}`);
    if (name !== null) send({ type: 'scene:save', name: name.trim() || undefined });
  });
  $('#edit-out').addEventListener('click', () => send({ type: 'global:update', changes: { editOnOutput: !state.global.editOnOutput } }));
  $('#test').addEventListener('click', () => send({ type: 'global:update', changes: { testPattern: !state.global.testPattern } }));
  $('#fine').addEventListener('click', () => { fine = fine === 1 ? 5 : fine === 5 ? 20 : 1; $('#fine').textContent = fine + 'px'; });
  document.querySelectorAll('.pad [data-n]').forEach((b) => {
    let timer = null;
    const go = () => {
      const [dx, dy] = b.dataset.n.split(',').map(Number);
      // the nudge is in projector pixels; the phone preview is small, so scale it up
      const k = fine * (1920 / Math.max(1, engine.size.w));
      engine.nudge(dx * k, dy * k);
    };
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); go(); timer = setInterval(go, 120); });
    const stop = () => clearInterval(timer);
    b.addEventListener('pointerup', stop);
    b.addEventListener('pointerleave', stop);
    b.addEventListener('pointercancel', stop);
  });

  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.tab;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    for (const t of ['scenes', 'shapes', 'map']) $('#tab-' + t).hidden = t !== tab;
    if (tab === 'map') { engine.start(); setTimeout(fitStage, 0); } else engine.stop();
  }));
})();
