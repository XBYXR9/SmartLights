/*
 * SmartLights phone remote server.
 * Serves the remote web page on the local network and keeps phones in sync
 * with a WebSocket. Every connection must know the 4-digit PIN.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

// Only these folders are reachable from the network.
const PUBLIC_DIRS = ['remote', 'shared', 'assets', 'vendor'];

// Actions a phone may send. (No replacing/creating whole projects from the network.)
const REMOTE_ACTIONS = new Set([
  'surface:add', 'surface:update', 'surface:remove', 'surface:duplicate', 'surface:move', 'surface:resetCorners',
  'surfaces:applyLook', 'global:update', 'scene:save', 'scene:apply', 'scene:rename', 'scene:remove', 'scene:move', 'undo', 'redo',
]);

function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name] || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    }
  }
  // Put typical home-network addresses first
  out.sort((a, b) => score(b.address) - score(a.address));
  return out;
  function score(ip) { return ip.startsWith('192.168.') ? 3 : ip.startsWith('10.') ? 2 : ip.startsWith('172.') ? 1 : 0; }
}

function createRemoteServer({ root, store, pin, onClients }) {
  let server = null;
  let wss = null;
  let port = null;
  let pending = null;
  let unsub = null;

  function serveFile(req, res) {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '/index.html') rel = '/remote/index.html';
    const file = path.normalize(path.join(root, rel));
    const top = path.relative(root, file).split(path.sep)[0];
    if (!file.startsWith(root + path.sep) || !PUBLIC_DIRS.includes(top)) { res.writeHead(404); return res.end('Not found'); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    });
  }

  function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  return {
    start(p) {
      return new Promise((resolve, reject) => {
        port = p;
        server = http.createServer(serveFile);
        wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });
        wss.on('connection', (ws, req) => {
          let ok = false;
          try { ok = new URL(req.url, 'http://x').searchParams.get('pin') === String(pin); } catch (e) { ok = false; }
          if (!ok) { send(ws, { type: 'error', error: 'bad-pin' }); ws.close(4001, 'Wrong PIN'); return; }
          send(ws, { type: 'state', state: store.state });
          ws.on('message', (raw) => {
            let m;
            try { m = JSON.parse(raw); } catch (e) { return; }
            if (m && m.type === 'action' && m.action && REMOTE_ACTIONS.has(m.action.type)) store.dispatch(m.action);
            if (m && m.type === 'ping') send(ws, { type: 'pong' });
          });
          ws.on('close', () => onClients && onClients());
          onClients && onClients();
        });
        server.once('error', reject);
        server.listen(port, '0.0.0.0', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
    },
    // Throttled broadcast so dragging a slider doesn't flood the phones.
    pushState(state) {
      if (!wss) return;
      pending = state;
      if (unsub) return;
      unsub = setTimeout(() => {
        unsub = null;
        const msg = JSON.stringify({ type: 'state', state: pending });
        for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
      }, 33);
    },
    async info() {
      const addrs = lanAddresses();
      const urls = addrs.map((a) => `http://${a.address}:${port}/?pin=${pin}`);
      let qr = null;
      if (urls[0]) {
        try { qr = await QRCode.toDataURL(urls[0], { margin: 1, width: 240, color: { dark: '#000000', light: '#ffffff' } }); } catch (e) { qr = null; }
      }
      return { running: !!server && server.listening, urls, qr, clients: wss ? wss.clients.size : 0 };
    },
    stop() {
      return new Promise((resolve) => {
        clearTimeout(unsub); unsub = null;
        if (wss) { for (const c of wss.clients) c.terminate(); wss.close(); }
        if (server) server.close(() => resolve()); else resolve();
        wss = null; server = null;
      });
    },
  };
}

module.exports = { createRemoteServer, lanAddresses };
