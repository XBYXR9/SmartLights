/* SmartLights projector output window */
(function () {
  'use strict';
  const bridge = window.SLBridge.create('output');
  let state = null;

  const engine = new window.SLEngine.Engine(document.getElementById('stage'), {
    interactive: false,
    quality: 1,
    maxSize: 2048,
    onCorners: (id, corners) => bridge.dispatch({ type: 'surface:update', id, changes: { corners } }),
  });
  engine.start();

  function onState(s) {
    state = s;
    engine.setProject(s);
    engine.setEditing(s.global.editOnOutput);
    engine.setShowOutlines(s.global.showOutlines);
    document.getElementById('banner').hidden = !s.global.editOnOutput;
    updateCursor();
  }
  bridge.onState(onState);
  bridge.getState().then(onState);
  bridge.onAudio((a) => engine.setAudio(a));
  bridge.onCommand((cmd) => { if (cmd === 'fullscreen') bridge.output.toggleFullscreen(); });

  // in the web version, tell the control page the shape of this window
  if (bridge.isWeb) {
    const report = () => { if (innerWidth && innerHeight) bridge.dispatch({ type: 'global:update', changes: { outputAspect: innerWidth / innerHeight } }); };
    window.addEventListener('resize', report);
    setTimeout(report, 300);
  }

  // fade out the hello text
  setTimeout(() => { document.getElementById('hello').style.opacity = '0'; }, 4000);

  // hide the mouse pointer unless editing or it moved recently
  let idle = null;
  function updateCursor() {
    const editing = state && state.global.editOnOutput;
    document.body.classList.toggle('hide-cursor', !editing && !idle);
  }
  window.addEventListener('mousemove', () => {
    clearTimeout(idle);
    idle = setTimeout(() => { idle = null; updateCursor(); }, 2000);
    updateCursor();
  });

  const toggle = (k) => bridge.dispatch({ type: 'global:update', changes: { [k]: !state.global[k] } });
  window.addEventListener('keydown', (e) => {
    if (!state) return;
    const k = e.key.toLowerCase();
    if (k === 'f' || e.key === 'F11') { bridge.output.toggleFullscreen(); e.preventDefault(); }
    else if (k === 'e') toggle('editOnOutput');
    else if (k === 'b') toggle('blackout');
    else if (k === 't') toggle('testPattern');
    else if (k === 'o') toggle('showOutlines');
    else if (e.key === 'Escape') {
      if (state.global.editOnOutput) toggle('editOnOutput');
      else if (document.fullscreenElement) document.exitFullscreen();
    } else if (e.key === 'Tab') { engine.selectNextCorner(); e.preventDefault(); }
    else if (e.key.startsWith('Arrow') && state.global.editOnOutput) {
      const step = e.shiftKey ? 10 : 1;
      engine.nudge(e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0);
      e.preventDefault();
    } else if (/^[1-9]$/.test(e.key)) {
      const sc = state.scenes[+e.key - 1];
      if (sc) bridge.dispatch({ type: 'scene:apply', id: sc.id });
    }
  });
})();
