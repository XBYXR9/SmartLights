/*
 * SmartLights bridge: one API for the UI, whether it runs inside the desktop
 * app (Electron, via preload `window.slapi`) or as a plain web page.
 *
 * Web mode: the control page owns the store and talks to the output window
 * through a BroadcastChannel (same browser, same site).
 */
(function (root) {
  'use strict';
  const CHANNEL = 'smartlights';
  const LS_KEY = 'smartlights.project';
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function electronBridge() {
    const api = root.slapi;
    return Object.assign({ isElectron: true, isWeb: false }, api);
  }

  function webControlBridge() {
    const { createStore, demoProject } = root.SLStore;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { saved = null; }
    const store = createStore(saved || demoProject());
    const ch = new BroadcastChannel(CHANNEL);
    const stateSubs = new Set(), audioSubs = new Set(), statusSubs = new Set();
    let outWin = null;
    let saveTimer = null;

    const meta = () => ({ canUndo: store.canUndo, canRedo: store.canRedo });
    store.subscribe((s, m) => {
      const c = clone(s);
      for (const fn of stateSubs) fn(c, Object.assign(meta(), m));
      ch.postMessage({ type: 'state', state: s });
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { try { localStorage.setItem(LS_KEY, JSON.stringify(store.state)); } catch (e) { /* full */ } }, 400);
    });
    ch.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'dispatch') store.dispatch(m.action);
      if (m.type === 'hello') ch.postMessage({ type: 'state', state: store.state });
      if (m.type === 'output:status') { for (const fn of statusSubs) fn(m.status); }
    };
    const status = () => ({ open: !!(outWin && !outWin.closed), fullscreen: false, displayId: null });
    setInterval(() => { if (outWin && outWin.closed) { outWin = null; for (const fn of statusSubs) fn(status()); } }, 1000);

    function download(name, text) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
    function pickFile(accept) {
      return new Promise((resolve) => {
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = accept;
        inp.onchange = () => resolve(inp.files[0] || null);
        inp.click();
      });
    }

    return {
      isElectron: false,
      isWeb: true,
      dispatch: (a) => store.dispatch(a),
      getState: async () => clone(store.state),
      getMeta: async () => meta(),
      onState: (fn) => { stateSubs.add(fn); return () => stateSubs.delete(fn); },
      sendAudio: (a) => ch.postMessage({ type: 'audio', audio: a }),
      onAudio: () => () => {},
      onCommand: () => () => {},
      output: {
        open: async () => {
          if (outWin && !outWin.closed) { outWin.focus(); return; }
          outWin = window.open('../output/index.html', 'smartlights-output', 'popup,width=960,height=540');
          setTimeout(() => { for (const fn of statusSubs) fn(status()); }, 300);
        },
        close: async () => { if (outWin) outWin.close(); outWin = null; for (const fn of statusSubs) fn(status()); },
        toggleFullscreen: async () => ch.postMessage({ type: 'fullscreen' }),
        getStatus: async () => status(),
        onStatus: (fn) => { statusSubs.add(fn); return () => statusSubs.delete(fn); },
      },
      displays: async () => [],
      pickMedia: async () => {
        const f = await pickFile('image/*,video/*');
        if (!f) return null;
        return { url: URL.createObjectURL(f), kind: f.type.startsWith('video') ? 'video' : 'image', name: f.name };
      },
      project: {
        save: async () => {
          const name = (store.state.name || 'show').replace(/[^\w\- ]+/g, '').trim() || 'show';
          download(name + '.smartlights.json', JSON.stringify(store.state, null, 2));
          return { ok: true };
        },
        open: async () => {
          const f = await pickFile('.json,application/json');
          if (!f) return { ok: false };
          try {
            const data = JSON.parse(await f.text());
            store.dispatch({ type: 'project:replace', project: data });
            return { ok: true };
          } catch (e) { return { ok: false, error: 'That file is not a SmartLights show.' }; }
        },
        current: async () => ({ path: null }),
      },
      remote: {
        get: async () => ({ supported: false }),
        set: async () => ({ supported: false }),
        onChange: () => () => {},
      },
      openExternal: (url) => window.open(url, '_blank'),
    };
  }

  function webOutputBridge() {
    const ch = new BroadcastChannel(CHANNEL);
    const stateSubs = new Set(), audioSubs = new Set(), cmdSubs = new Set();
    let last = null;
    ch.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'state') { last = m.state; for (const fn of stateSubs) fn(clone(m.state), {}); }
      if (m.type === 'audio') for (const fn of audioSubs) fn(m.audio);
      if (m.type === 'fullscreen') for (const fn of cmdSubs) fn('fullscreen');
    };
    ch.postMessage({ type: 'hello' });
    return {
      isElectron: false,
      isWeb: true,
      dispatch: (a) => ch.postMessage({ type: 'dispatch', action: a }),
      getState: () => new Promise((resolve) => {
        if (last) return resolve(clone(last));
        const t = setInterval(() => { if (last) { clearInterval(t); resolve(clone(last)); } }, 50);
        ch.postMessage({ type: 'hello' });
      }),
      onState: (fn) => { stateSubs.add(fn); return () => stateSubs.delete(fn); },
      onAudio: (fn) => { audioSubs.add(fn); return () => audioSubs.delete(fn); },
      onCommand: (fn) => { cmdSubs.add(fn); return () => cmdSubs.delete(fn); },
      output: {
        toggleFullscreen: async () => {
          if (document.fullscreenElement) await document.exitFullscreen();
          else await document.documentElement.requestFullscreen().catch(() => {});
        },
        reportStatus: (status) => ch.postMessage({ type: 'output:status', status }),
      },
    };
  }

  root.SLBridge = {
    create(role) {
      if (root.slapi) return electronBridge();
      return role === 'output' ? webOutputBridge() : webControlBridge();
    },
  };
})(typeof self !== 'undefined' ? self : this);
