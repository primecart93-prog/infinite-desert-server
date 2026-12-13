'use strict';
// Infinite Desert Drive - authoritative room server (Node >= 18, package "ws").
const http = require('http'), crypto = require('crypto'), { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 8080, GRACE = 30000, LEN = 5000, START_IN = 4500, ROOM_TTL = 2 * 3600 * 1000;
const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/plain' }); r.end('infinite-desert-server ok'); });
const wss = new WebSocketServer({ server, maxPayload: 2048 });
const rooms = new Map(), players = new Map();
const now = () => Date.now();
const num = (v, a, b) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
const int = (v, a, b) => (Number.isInteger(v) && v >= a && v <= b ? v : a);
const clean = s => String(s || 'Driver').replace(/[^\w \-]/g, '').trim().slice(0, 16) || 'Driver';
const send = (p, o) => { const w = p && p.ws; if (w && w.readyState === 1) w.send(JSON.stringify(o)); };
function newCode() { for (let i = 0; i < 100; i++) { const c = String(100000 + crypto.randomInt(900000)); if (!rooms.has(c)) return c; } return null; }
const view = r => r.members.map(p => ({ pid: p.pid, name: p.name, role: p === r.host ? 'host' : 'guest', ready: p.ready, online: !!p.ws, car: p.car, paint: p.paint }));
function push(r) { const pl = view(r); for (const p of r.members) send(p, { t: 'room', code: r.code, status: r.status, map: r.map, you: { pid: p.pid, role: p === r.host ? 'host' : 'guest' }, players: pl }); }
function closeRoom(r, msg) { for (const p of r.members) { p.room = null; send(p, { t: 'closed', msg }); } rooms.delete(r.code); }
function removeFrom(p) {
  const r = p.room; if (!r) return; p.room = null; clearTimeout(p.timer);
  r.members = r.members.filter(m => m !== p);
  if (p === r.host) return closeRoom(r, 'Host left the room');
  r.status = 'lobby'; r.fin = null; r.members.forEach(m => { m.ready = false; }); push(r);
}
function handle(ws, m) {
  const reply = o => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }, err = msg => reply({ t: 'err', msg });
  if (m.t === 'hello') {
    let p = typeof m.pid === 'string' ? players.get(m.pid) : null;
    if (p) { clearTimeout(p.timer); if (p.ws && p.ws !== ws) { try { p.ws.close(); } catch (e) {} } p.ws = ws; }
    else { p = { pid: crypto.randomUUID().slice(0, 8), ws, room: null, ready: false, name: clean(m.name), car: 0, paint: 0, last: null, lastMsg: 0 }; players.set(p.pid, p); }
    ws.p = p; if (m.name) p.name = clean(m.name); send(p, { t: 'hello', pid: p.pid });
    const r = p.room; if (r) { push(r); if (r.status === 'racing') send(p, { t: 'start', seed: r.seed, map: r.map, startIn: r.startAt - now(), lane: r.members.indexOf(p) }); }
    return;
  }
  const p = ws.p; if (!p) return err('Send hello first');
  const r = p.room;
  switch (m.t) {
    case 'ping': return reply({ t: 'pong' });
    case 'create': {
      if (r) return err('You are already in a room');
      const code = newCode(); if (!code) return err('Server busy, try again');
      p.car = int(m.car, 0, 19); p.paint = int(m.paint, 0, 7); p.ready = false; p.name = clean(m.name || p.name);
      const room = { code, host: p, members: [p], status: 'lobby', map: int(m.map, 0, 5), seed: 0, startAt: 0, fin: null, created: now() };
      p.room = room; rooms.set(code, room); return push(room);
    }
    case 'join': {
      if (typeof m.code !== 'string' || !/^\d{6}$/.test(m.code)) return err('Enter a valid 6-digit code');
      const room = rooms.get(m.code); if (!room) return err('Room not found');
      if (room.members.includes(p)) return push(room);
      if (r) return err('You are already in a room');
      if (room.status !== 'lobby') return err('Race already started');
      if (room.members.length >= 2) return err('Room is full');
      p.car = int(m.car, 0, 19); p.paint = int(m.paint, 0, 7); p.ready = false; p.name = clean(m.name || p.name);
      room.members.push(p); p.room = room; return push(room);
    }
    case 'ready': if (!r || r.status !== 'lobby') return err('Not in a lobby'); p.ready = !!m.v; return push(r);
    case 'play': {
      if (!r) return err('Not in a room');
      if (p !== r.host) return err('Only the host can press PLAY');
      if (r.status !== 'lobby') return err('Race already running');
      if (r.members.length < 2) return err('Waiting for a second player');
      if (!r.members.every(x => x.ready && x.ws)) return err('Both players must be READY');
      r.status = 'racing'; r.seed = crypto.randomInt(2 ** 31); r.startAt = now() + START_IN; r.fin = [];
      r.members.forEach((x, i) => { x.last = null; send(x, { t: 'start', seed: r.seed, map: r.map, startIn: START_IN, lane: i }); });
      return push(r);
    }
    case 'state': {
      if (!r || r.status !== 'racing') return;
      const t = now(); if (t - p.lastMsg < 40) return; p.lastMsg = t;
      if (!num(m.s, 0, 1e7) || !num(m.lat, -40, 40) || !num(m.y, -2, 2) || !num(m.v, 0, 200)) return;
      if (p.last && m.s - p.last.s > 150) return;
      p.last = { s: m.s };
      for (const o of r.members) if (o !== p) send(o, { t: 'state', pid: p.pid, s: m.s, lat: m.lat, y: m.y, v: m.v, b: m.b ? 1 : 0, n: m.n ? 1 : 0, d: m.d ? 1 : 0 });
      return;
    }
    case 'finish': {
      if (!r || r.status !== 'racing' || r.fin.some(f => f.pid === p.pid)) return;
      if (!p.last || p.last.s - 40 < LEN - 80) return; // server only accepts finishes consistent with relayed progress
      r.fin.push({ pid: p.pid, name: p.name, t: now() - r.startAt });
      for (const o of r.members) send(o, { t: 'result', order: r.fin.slice() });
      if (r.fin.length >= r.members.length) { r.status = 'lobby'; r.members.forEach(x => { x.ready = false; }); push(r); }
      return;
    }
    case 'leave': return removeFrom(p);
  }
}
wss.on('connection', ws => {
  ws.alive = true; ws.p = null; ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => { let m; try { m = JSON.parse(raw); } catch (e) { return; } if (m && typeof m.t === 'string') handle(ws, m); });
  ws.on('close', () => {
    const p = ws.p; if (!p || p.ws !== ws) return; p.ws = null;
    if (p.room) { push(p.room); p.timer = setTimeout(() => { if (!p.ws) { removeFrom(p); players.delete(p.pid); } }, GRACE); } else players.delete(p.pid);
  });
});
setInterval(() => { wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); }); }, 25000);
setInterval(() => { for (const r of rooms.values()) if (now() - r.created > ROOM_TTL) closeRoom(r, 'Room expired'); }, 60000);
server.listen(PORT, () => console.log('listening on', PORT));
