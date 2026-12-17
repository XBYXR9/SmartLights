const test = require('node:test');
const assert = require('node:assert');
const { createStore, demoProject, normalizeProject } = require('../app/shared/store');
const FX = require('../app/shared/effects');

test('demo project is valid and has scenes', () => {
  const p = demoProject();
  assert.ok(p.surfaces.length >= 2);
  assert.ok(p.scenes.length >= 3);
  for (const sc of p.scenes) for (const id in sc.looks) assert.ok(FX.list.some((e) => e.id === sc.looks[id].effect), sc.looks[id].effect);
});

test('add, update, duplicate, remove surfaces + undo/redo', () => {
  const s = createStore(normalizeProject({ surfaces: [] }));
  s.dispatch({ type: 'surface:add', shape: 'ellipse', name: 'Wreath' });
  assert.equal(s.state.surfaces.length, 1);
  const id = s.state.surfaces[0].id;
  assert.equal(s.state.surfaces[0].shape, 'ellipse');
  s.dispatch({ type: 'surface:update', id, changes: { effect: 'snow', params: { amount: 99 } } });
  assert.equal(s.state.surfaces[0].effect, 'snow');
  assert.equal(s.state.surfaces[0].params.amount, 99);
  s.dispatch({ type: 'surface:duplicate', id });
  assert.equal(s.state.surfaces.length, 2);
  assert.notEqual(s.state.surfaces[1].id, id);
  s.dispatch({ type: 'surface:remove', id });
  assert.equal(s.state.surfaces.length, 1);
  s.dispatch({ type: 'undo' });
  assert.equal(s.state.surfaces.length, 2);
  s.dispatch({ type: 'redo' });
  assert.equal(s.state.surfaces.length, 1);
});

test('changing effect resets params, changing params merges', () => {
  const s = createStore(demoProject());
  s.dispatch({ type: 'surface:update', id: 'front', changes: { params: { cols: 3 } } });
  s.dispatch({ type: 'surface:update', id: 'front', changes: { params: { rows: 2 } } });
  assert.deepEqual({ cols: s.state.surfaces[1].params.cols, rows: s.state.surfaces[1].params.rows }, { cols: 3, rows: 2 });
  s.dispatch({ type: 'surface:update', id: 'front', changes: { effect: 'fire' } });
  assert.deepEqual(s.state.surfaces[1].params, {});
});

test('scenes save and apply', () => {
  const s = createStore(demoProject());
  s.dispatch({ type: 'scene:apply', id: 'scene-fireplace' });
  assert.equal(s.state.surfaces.find((x) => x.id === 'front').effect, 'fireplace');
  assert.equal(s.state.activeScene, 'scene-fireplace');
  s.dispatch({ type: 'surface:update', id: 'front', changes: { effect: 'matrix' } });
  assert.equal(s.state.activeScene, null);
  s.dispatch({ type: 'scene:save', name: 'Mine' });
  const sc = s.state.scenes[s.state.scenes.length - 1];
  assert.equal(sc.name, 'Mine');
  assert.equal(sc.looks.front.effect, 'matrix');
});

test('drags merge into one undo step; view toggles skip history', () => {
  const s = createStore(demoProject());
  for (let i = 0; i < 20; i++) s.dispatch({ type: 'surface:update', id: 'top', changes: { corners: [[0, 0], [i / 40, 0], [1, 1], [0, 1]] } });
  s.dispatch({ type: 'global:update', changes: { testPattern: true } });
  s.dispatch({ type: 'undo' });
  assert.deepEqual(s.state.surfaces[0].corners[1], [0.66, 0.3]);
  assert.equal(s.state.global.testPattern, true);
});

test('normalizeProject repairs junk input', () => {
  const p = normalizeProject({ surfaces: [{ corners: 'nope', opacity: 9 }, null], global: { brightness: -3 } });
  assert.equal(p.surfaces.length, 2);
  assert.equal(p.surfaces[0].corners.length, 4);
  assert.equal(p.surfaces[0].opacity, 1);
  assert.equal(p.global.brightness, 0);
});

test('every effect has a valid schema with defaults', () => {
  for (const fx of FX.list) {
    assert.ok(fx.id && fx.name && (typeof fx.draw === 'function' || typeof fx.glsl === 'string'), fx.id);
    for (const p of fx.params) {
      assert.ok(p.key && p.label && p.type, fx.id + '.' + p.key);
      if (p.type === 'range') assert.ok(p.default >= p.min && p.default <= p.max, fx.id + '.' + p.key);
      if (p.type === 'select') assert.ok(p.options.some((o) => (o.value ?? o) === p.default), fx.id + '.' + p.key);
    }
  }
});
