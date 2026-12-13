
const WebSocket = require("ws");

const wss = new WebSocket.Server({
  port: process.env.PORT || 8080,
  host: "0.0.0.0"
});

const rooms = new Map();

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function broadcastPlayers(room) {
  const players = room.players.map(p => ({
    id: p.id,
    name: p.name,
    car: p.car,
    ready: p.ready
  }));

  room.players.forEach(p => {
    send(p.ws, { t: "players", players });
    send(p.ws, { t: "room", code: room.code, players });
  });
}

function makeCode() {
  let code;
  do {
    code = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(code));
  return code;
}

wss.on("connection", ws => {
  ws.player = null;

  ws.on("message", raw => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!msg.t) return;

    if (msg.t === "create") {
      if (ws.player) return;

      const code = makeCode();
      const player = {
        id: "p" + Math.random().toString(36).slice(2, 8),
        name: String(msg.name || "Driver").slice(0, 20),
        car: msg.car || null,
        ready: false,
        ws
      };

      const room = { code, players: [player] };
      rooms.set(code, room);
      ws.player = player;
      ws.room = room;
      broadcastPlayers(room);
      return;
    }

    if (msg.t === "join") {
      if (ws.player) return;

      const code = String(msg.code || "").trim();
      const room = rooms.get(code);

      if (!room) {
        send(ws, { t: "error", message: "Room not found" });
        return;
      }

      if (room.players.length >= 2) {
        send(ws, { t: "error", message: "Room is full" });
        return;
      }

      const player = {
        id: "p" + Math.random().toString(36).slice(2, 8),
        name: String(msg.name || "Driver").slice(0, 20),
        car: msg.car || null,
        ready: false,
        ws
      };

      room.players.push(player);
      ws.player = player;
      ws.room = room;
      broadcastPlayers(room);
      return;
    }

    const player = ws.player;
    const room = ws.room;

    if (!player || !room) return;

    if (msg.t === "ready") {
      player.ready = Boolean(msg.v);
      broadcastPlayers(room);
      return;
    }

    if (msg.t === "state") {
      room.players.forEach(other => {
        if (other !== player) {
          send(other.ws, {
            t: "state",
            id: player.id,
            s: Number(msg.s) || 0,
            lat: Number(msg.lat) || 0,
            y: Number(msg.y) || 0,
            v: Number(msg.v) || 0
          });
        }
      });
    }
  });

  ws.on("close", () => {
    const room = ws.room;
    const player = ws.player;
    if (!room || !player) return;

    room.players = room.players.filter(p => p !== player);

    if (room.players.length === 0) {
      rooms.delete(room.code);
    } else {
      broadcastPlayers(room);
    }
  });
});

console.log("Infinite Desert multiplayer server running");
