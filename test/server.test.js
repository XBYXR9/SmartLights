const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const { createRemoteServer, makePin, validPin, createGuard } = require('../app/server');
const { createStore } = require('../app/shared/store');

function get(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
}
function tryPin(port, pin) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?pin=${pin}`);
    let first = null;
    ws.on('message', (d) => { if (!first) first = JSON.parse(d); });
    ws.on('close', () => resolve(first));
    ws.on('error', () => {});
    setTimeout(() => { if (first && first.type === 'state') ws.close(); }, 100);
  });
}

test('PINs are 8 random digits', () => {
  const a = makePin(), b = makePin();
  assert.ok(validPin(a) && validPin(b));
  assert.ok(!validPin('1234'));
});

test('wrong PIN guesses get locked out', () => {
  let t = 0;
  const g = createGuard({ now: () => t });
  for (let i = 0; i < 5; i++) { assert.equal(g.waitFor('a'), 0); g.fail('a'); }
  assert.equal(g.waitFor('a'), 60000, 'locked for 1 minute after 5 misses');
  assert.equal(g.waitFor('b'), 0, 'other addresses are not affected');
  t += 60000;
  assert.equal(g.waitFor('a'), 0);
  for (let i = 0; i < 5; i++) g.fail('a');
  assert.equal(g.waitFor('a'), 120000, 'the next lockout is longer');
  // many addresses together
  const g2 = createGuard({ now: () => t });
  for (let i = 0; i < 31; i++) g2.fail('ip' + i);
  assert.ok(g2.waitFor('someone-new') > 0, 'too many misses overall locks everyone');
});

test('server: bad URLs, file access and PIN lockout', async () => {
  const pin = makePin();
  const srv = createRemoteServer({ root: path.join(__dirname, '..', 'app'), store: createStore(), pin });
  const port = 18000 + Math.floor(Math.random() * 2000);
  await srv.start(port);
  try {
    assert.equal(await get(port, '/%'), 400, 'a broken URL is a 400, not a crash');
    assert.equal(await get(port, '/%E0%A4%A'), 400);
    assert.equal(await get(port, '/'), 200);
    assert.equal(await get(port, '/main.js'), 404);
    assert.equal(await get(port, '/..%2fpackage.json'), 404);
    assert.equal((await tryPin(port, pin)).type, 'state', 'the right PIN works');
    for (let i = 0; i < 5; i++) assert.equal((await tryPin(port, '00000000')).error, 'bad-pin');
    const locked = await tryPin(port, pin);
    assert.equal(locked.error, 'locked', 'even the right PIN waits during a lockout');
    assert.ok(locked.retryIn > 0);
  } finally {
    await srv.stop();
  }
});
