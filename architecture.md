# Architecture

*Living document describing how the T11 naval combat app is structured. Updated as the build progresses. Defers to `naval-rules.md` (game rules) and `bot-design.md` (AI players) for behavior; this file describes code structure.*

---

## Stack

TypeScript top to bottom. One language across the shared rules library, the backend, and the frontend, so the engine and all types are written once and imported everywhere.

- **shared/** — pure TS library: types, hex math, game engine, bots, visibility. No Node or browser dependencies. Imported by both backend and frontend. This is the design doc's `NavalCombat.Core`.
- **backend/** — Express + Socket.io + (Postgres, later). Hosts matches, runs the simulation harness, calls bots and LLMs. Imports `shared`.
- **frontend/** — React + Vite + Pixi.js. Renders the hex map and the site pages. Imports `shared` for types and engine (move preview / local validation).

Hosting: Railway, pointed at captaindan1944.com.

---

## Workspace layout (current)

```
naval/
├── package.json            ← npm workspaces root
├── architecture.md         ← this file
├── shared/
│   ├── package.json
│   ├── tsconfig.json
│   ├── index.ts            ← barrel export
│   ├── hex.ts              ← axial hex math (lifted from warfront) + line-of-sight
│   └── types.ts            ← THE SPINE: every core type
├── backend/
│   └── src/                ← (empty; next phases)
└── frontend/
    └── src/                ← (empty; next phases)
```

Files not yet created are noted in the build order below.

---

## The spine: `shared/types.ts`

Every downstream module compiles against these types. Grouped by domain:

- **Players** — `PlayerId` ('A' | 'B'), `otherPlayer`.
- **Ships** — `ShipClass`, `ShipStats`, the locked `SHIP_STATS` table, `FLEET_COMPOSITION`, and the live `Ship` record.
- **Map** — `TerrainType`, `MapTile`, `MapDefinition` (includes fixed `deployment`), `ShipDeployment`.
- **Game state** — `GameState` (authoritative), `MatchResult`.
- **Fog of war** — `Breadcrumb`, `EnemyVisibility`, `EnemyView`, `QueueView`, and `PlayerView` (the per-player payload handed to humans, bots, and LLMs).
- **Actions** — `Action` (move | attack | end, the incremental model), `ActionResult`.
- **Bots** — `BotId`, `BotProfile`, the `BOT_PROFILES` table, `IBotStrategy` (`chooseAction`, called per action).
- **Learning** — `ShipSituation` and its buckets, `SituationKey`, `LearnedValue`, `LearnedValueTable`, `TrainingSample`.
- **Metrics** — `MatchMetrics`.

Key invariant: a bot receives a `PlayerView` and cannot structurally tell whether it is limited or omniscient — the engine decides which view to build. The information axis is enforced by the engine, not trusted to the bot.

---

## Build order and status

1. ✅ **Workspace scaffold + `shared/hex.ts` + `shared/types.ts`** — done, typechecks clean under strict mode.
2. ⬜ **`shared/engine.ts`** — queue construction, activation loop, single-action validation & execution, win check.
3. ⬜ **`shared/visibility.ts`** — spotting, line-of-sight, breadcrumb updates, `buildPlayerView`.
4. ⬜ **`shared/map.ts`** — big-hexagon generation, the first map's island layout + deployment.
5. ⬜ **Move generator + `HeuristicEvaluator` → Halsey** (`shared/bots/`).
6. ⬜ **Nimitz** (Halsey + omniscient view).
7. ⬜ **Simulation harness + metrics + training recorder** (`backend/src/simulation/`).
8. ⬜ **`LearnedEvaluator` + confidence gate → Yamamoto, Dönitz**.
9. ⬜ **LLM bridge → Claude / GPT / Gemini bots** (`backend/src/llm/`).
10. ⬜ **Frontend: renderer (from warfront skeleton) + site pages + play page**.
11. ⬜ **Backend match server (Socket.io) wiring human vs. bot**.
12. ⬜ **Deploy to Railway + domain**.

---

## Conventions

- Dönitz: ASCII `Donitz` in all code identifiers, type keys, filenames; rendered "Dönitz" in UI and writeup (`BotProfile.displayName`).
- The engine is authoritative; clients may predict locally for responsiveness but the engine re-validates every action.
- Determinism: given the same actions, the game produces the same result (no random rolls in combat). The only randomness in the system is the round-1 first-move coin flip, which is seedable for reproducible simulations.
