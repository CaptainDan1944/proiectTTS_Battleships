// ============================================================
// Match server (Express + Socket.io)
// ============================================================
// Localhost-first. Holds matches in memory. One socket connection is a player
// seat or a spectator. Broadcasts views after every state change.

import express from 'express';
import cors from 'cors';
import http from 'http';
import { Server, Socket } from 'socket.io';
import {
  MatchConfig, PlayerId, Action, SpectateView, PlayerView,
  buildPlayerView,
} from '@naval/shared';
import { Match } from './match';

const PORT = 3001;
const CLIENT_ORIGIN = 'http://localhost:5173';

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN }));
app.get('/health', (_req, res) => res.json({ ok: true }));
app.get('/match/:id/log', (req, res) => {
  const m = matches.get(req.params.id);
  if (!m) { res.status(404).json({ error: 'match not found' }); return; }
  res.json({
    matchId: m.id,
    config: m.config,
    result: m.state.result,
    log: m.log,
  });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: CLIENT_ORIGIN } });

// In-memory match registry.
const matches = new Map<string, Match>();
// Per-match autoplay timers (spectator).
const autoplayTimers = new Map<string, NodeJS.Timeout>();

let nextId = 1;
function newMatchId(): string {
  return `m${nextId++}`;
}

// Build the state payload for one client given its role.
function statePayloadForPlayer(match: Match, seat: PlayerId) {
  const info = seat === 'A'
    ? (match.config.playerA === 'human' ? 'limited' : 'limited')
    : 'limited';
  const playerView: PlayerView = buildPlayerView(match.state, seat, 'limited');
  return {
    matchId: match.id,
    round: match.state.round,
    result: match.state.result,
    activatingShipId: match.state.queue[match.state.queueIndex] ?? null,
    playerView,
    awaitingHuman: match.isAwaitingHuman(),
    awaitingSeat: match.awaitingSeat(),
  };
}

function statePayloadForSpectator(match: Match) {
  const spectatorViews: Record<SpectateView, PlayerView> = {
    A: buildPlayerView(match.state, 'A', 'limited'),
    B: buildPlayerView(match.state, 'B', 'limited'),
    omniscient: buildPlayerView(match.state, 'A', 'omniscient'),
  };
  return {
    matchId: match.id,
    round: match.state.round,
    result: match.state.result,
    activatingShipId: match.state.queue[match.state.queueIndex] ?? null,
    spectatorViews,
    awaitingHuman: match.isAwaitingHuman(),
    awaitingSeat: match.awaitingSeat(),
  };
}

// Broadcast to everyone in the match room. Players get their fogged view;
// spectators get all three. We emit role-specific payloads per socket.
function broadcast(match: Match) {
  const room = io.sockets.adapter.rooms.get(match.id);
  if (!room) return;
  for (const socketId of room) {
    const sock = io.sockets.sockets.get(socketId);
    if (!sock) continue;
    const role = sock.data.role as { kind: 'player'; seat: PlayerId } | { kind: 'spectator' } | undefined;
    if (!role) continue;
    if (role.kind === 'player') {
      sock.emit('state', statePayloadForPlayer(match, role.seat));
    } else {
      sock.emit('state', statePayloadForSpectator(match));
    }
  }
}

io.on('connection', (socket: Socket) => {
  socket.on('createMatch', (config: MatchConfig) => {
    const id = newMatchId();
    const match = new Match(id, config);
    matches.set(id, match);
    socket.emit('matchCreated', { matchId: id, config });
    // Resolve any leading bot actions (e.g. bot-vs-bot, or bot has seat A).
    // For bot-vs-bot we DON'T auto-run here; spectator drives via step/autoplay.
    const bothBots = config.playerA !== 'human' && config.playerB !== 'human';
    if (!bothBots) {
      match.runBotsUntilHumanOrEnd();
    }
  });

  socket.on('joinMatch', ({ matchId, asSpectator }: { matchId: string; asSpectator: boolean }) => {
    const match = matches.get(matchId);
    if (!match) { socket.emit('error', { message: 'match not found' }); return; }
    socket.join(matchId);

    if (asSpectator) {
      socket.data.role = { kind: 'spectator' };
    } else {
      // Assign the human seat(s). For human-vs-bot, the human takes whichever
      // seat is 'human'. If both seats are human (hotseat) we put this client
      // on A; a second joiner could take B (not needed for now).
      const humanSeat: PlayerId | null =
        match.config.playerA === 'human' ? 'A'
        : match.config.playerB === 'human' ? 'B'
        : null;
      if (humanSeat === null) {
        socket.emit('error', { message: 'no human seat in this match; join as spectator' });
        return;
      }
      socket.data.role = { kind: 'player', seat: humanSeat };
    }
    broadcast(match);
  });

  socket.on('submitAction', ({ matchId, action }: { matchId: string; action: Action }) => {
    const match = matches.get(matchId);
    if (!match) { socket.emit('error', { message: 'match not found' }); return; }
    const role = socket.data.role;
    if (!role || role.kind !== 'player') { socket.emit('error', { message: 'not a player' }); return; }

    const result = match.submitHuman(role.seat, action);
    if (!result.ok) { socket.emit('error', { message: result.reason ?? 'illegal action' }); return; }

    // After the human acts, resolve any bot turns until it's the human's turn
    // again or the match ends.
    match.runBotsUntilHumanOrEnd();
    broadcast(match);
  });

  // ---- Spectator controls (bot-vs-bot) ----
  socket.on('spectatorStep', ({ matchId }: { matchId: string }) => {
    const match = matches.get(matchId);
    if (!match) return;
    match.stepOnce();
    broadcast(match);
  });

  socket.on('spectatorAutoplay', ({ matchId, on, stepMs }: { matchId: string; on: boolean; stepMs: number }) => {
    const match = matches.get(matchId);
    if (!match) return;
    const existing = autoplayTimers.get(matchId);
    if (existing) { clearInterval(existing); autoplayTimers.delete(matchId); }
    if (on) {
      const timer = setInterval(() => {
        if (match.state.result.kind !== 'ongoing') {
          clearInterval(timer); autoplayTimers.delete(matchId);
          broadcast(match);
          return;
        }
        match.stepOnce();
        broadcast(match);
      }, Math.max(100, stepMs));
      autoplayTimers.set(matchId, timer);
    }
  });

  socket.on('disconnect', () => {
    // Timers are cleaned up lazily when matches end; nothing per-socket here.
  });
});

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Naval match server on http://localhost:${PORT}  (client origin ${CLIENT_ORIGIN})`);
});