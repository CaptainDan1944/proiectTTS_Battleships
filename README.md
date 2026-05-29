# Battlefleet — T11 Naval Combat Strategy Testbed

A hex-based, turn-based naval combat game built to study decision-making
strategies (game theory) under fog of war. Bots of varying information and
learning levels play against each other, against humans, and against LLMs;
the system measures how each strategy performs.

This is the platform for **T11** of the Software Systems Testing course.

See `naval-rules.md` (game rules), `bot-design.md` (AI players),
`architecture.md` (code structure), and `known-issues.md` (current state).

---

## Running locally

You need **Node.js 18+** and npm.

### 1. Install (once, from the repo root)

```bash
npm install
```

This installs all three workspaces (`shared`, `backend`, `frontend`) and links
`@naval/shared` into the other two.

### 2. Start the backend (terminal 1)

```bash
cd backend
npm run dev
```

Serves the match server on `http://localhost:3001`.

### 3. Start the frontend (terminal 2)

```bash
cd frontend
npm run dev
```

Open the printed URL (default `http://localhost:5173`).

### 4. Play

- **Play vs Bot:** pick an opponent (Halsey or Nimitz are built so far), you are
  Player A. Click an adjacent water tile to move, an enemy in range to attack,
  or **End Turn**. Fog of war is on — you only see enemies your ships spot.
- **Watch Bots:** pick both sides, then use the spectate controls: switch
  between Player A's fog, Player B's fog, or the omniscient view, and either
  **Step** one action at a time or **Autoplay** at 0.5s / 1s / 2s per step.

---

## Project layout

```
shared/    pure TS rules engine, bots, types (the "Core")
backend/   Express + Socket.io match server (localhost:3001)
frontend/  React + Vite + Pixi.js client (localhost:5173)
```

Ships are placeholder colored dots for now: **cyan = destroyer**,
**orange = cruiser**, **grey = battleship**. A green ring = your ship,
red ring = a spotted enemy, faded purple ring = a last-seen (breadcrumb)
contact.

---

## Status

Built: engine, fog of war, map, Halsey (Limited+Heuristic) and Nimitz
(Omniscient+Heuristic) bots, match server, playable + spectate frontend.

Not yet built: Yamamoto & Dönitz (memory bots), the three LLM bots, the
simulation/metrics harness, persistence, and deployment. Halsey's scorer has
known balance issues being tracked in `known-issues.md`.
