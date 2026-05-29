// ============================================================
// Game engine (rules §4, §6)
// ============================================================
// Authoritative game logic: initialization, initiative queue construction,
// the incremental activation loop's primitives (legal actions, validate,
// execute a single action), visibility refresh, and win checking.
// Pure and deterministic given the actions taken (and the seedable round-1
// coin flip).

import {
  GameState, Ship, PlayerId, MapDefinition, Action, ActionResult, MatchResult,
  ShipClass, SHIP_STATS, FLEET_COMPOSITION, HexCoord, otherPlayer, Breadcrumb,
} from './types';
import { hexDistance, hexNeighbors, hexId } from './hex';
import {
  updateBreadcrumbs, clearBreadcrumbOnObservedSinking, isEnemySpotted,
} from './visibility';

const MAX_ROUNDS = 40; // stalemate guard (rules §1)

// ------------------------------------------------------------
// Initialization
// ------------------------------------------------------------

function buildFleet(map: MapDefinition, owner: PlayerId): Ship[] {
  const deploy = map.deployment[owner];
  // Assign stable ids per class in deployment order: e.g. A_battleship_1.
  const perClassCount: Record<ShipClass, number> = { battleship: 0, cruiser: 0, destroyer: 0 };
  return deploy.map(d => {
    perClassCount[d.shipClass]++;
    const stats = SHIP_STATS[d.shipClass];
    return {
      id: `${owner}_${d.shipClass}_${perClassCount[d.shipClass]}`,
      owner,
      shipClass: d.shipClass,
      hp: stats.maxHp,
      coord: d.coord,
      mp: 0, // refilled at activation start
    };
  });
}

// rng returns a float in [0,1); pass a seeded rng for reproducible sims.
export function initGame(map: MapDefinition, rng: () => number = Math.random): GameState {
  const ships = [...buildFleet(map, 'A'), ...buildFleet(map, 'B')];
  const firstMoveFlag: PlayerId = rng() < 0.5 ? 'A' : 'B';

  const state: GameState = {
    map,
    ships,
    round: 1,
    queue: [],
    queueIndex: 0,
    firstMoveFlag,
    result: { kind: 'ongoing' },
    breadcrumbs: { A: {}, B: {} },
  };

  state.queue = buildQueue(state);
  refillActivatingShip(state);
  updateBreadcrumbs(state);
  return state;
}

// ------------------------------------------------------------
// Queue construction (rules §4.2–4.3)
// ------------------------------------------------------------

export function buildQueue(state: GameState): string[] {
  const living = state.ships.slice();
  const flag = state.firstMoveFlag;
  const other = otherPlayer(flag);

  // Group by initiative.
  const byInit = new Map<number, Ship[]>();
  for (const s of living) {
    const init = SHIP_STATS[s.shipClass].initiative;
    if (!byInit.has(init)) byInit.set(init, []);
    byInit.get(init)!.push(s);
  }

  const initsDesc = [...byInit.keys()].sort((a, b) => b - a);
  const queue: string[] = [];

  for (const init of initsDesc) {
    const bracket = byInit.get(init)!;
    // Strict alternation starting with the flag-holder: interleave the two
    // players' same-initiative ships (each side sorted by id asc), e.g. with A
    // holding the flag and two destroyers each: A1, B1, A2, B2. Next round the
    // flag flips to B, giving B1, A1, B2, A2. (rules §4.3)
    const flagShips = bracket.filter(s => s.owner === flag).sort(byIdAsc);
    const otherShips = bracket.filter(s => s.owner === other).sort(byIdAsc);
    const maxLen = Math.max(flagShips.length, otherShips.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < flagShips.length) queue.push(flagShips[i].id);
      if (i < otherShips.length) queue.push(otherShips[i].id);
    }
  }
  return queue;
}

function byIdAsc(a: Ship, b: Ship): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ------------------------------------------------------------
// Activation helpers
// ------------------------------------------------------------

export function activatingShip(state: GameState): Ship | undefined {
  const id = state.queue[state.queueIndex];
  return state.ships.find(s => s.id === id);
}

function refillActivatingShip(state: GameState): void {
  const ship = activatingShip(state);
  if (ship) ship.mp = SHIP_STATS[ship.shipClass].movement;
}

// Advance to the next ship that is still alive, possibly ending the round.
// Skips sunk ships (rules §4.2). Rebuilds the queue and rotates the flag at
// round boundaries. Captures nothing about learning here (the recorder hooks
// in at the harness level).
export function advanceActivation(state: GameState): void {
  if (state.result.kind !== 'ongoing') return;

  while (true) {
    state.queueIndex++;
    if (state.queueIndex >= state.queue.length) {
      // Round over. Rotate flag, bump round, rebuild, check stalemate.
      state.round++;
      state.firstMoveFlag = otherPlayer(state.firstMoveFlag);
      if (state.round > MAX_ROUNDS) {
        state.result = resolveTimeout(state);
        return;
      }
      state.queue = buildQueue(state);
      state.queueIndex = 0;
    }
    const ship = activatingShip(state);
    if (ship) { // found a living ship
      refillActivatingShip(state);
      return;
    }
    // else: sunk ship in queue slot, keep advancing
    if (state.queue.length === 0) return;
  }
}

// ------------------------------------------------------------
// Legal actions for the activating ship (rules §6)
// ------------------------------------------------------------

export function getLegalActions(state: GameState): Action[] {
  const ship = activatingShip(state);
  if (!ship || state.result.kind !== 'ongoing') return [];

  const actions: Action[] = [{ type: 'end' }];
  const occupied = new Set(state.ships.map(s => hexId(s.coord)));
  const tileTerrain = new Map(state.map.tiles.map(t => [hexId(t.coord), t.terrain]));

  // Moves: adjacent water tiles, unoccupied, MP >= 1.
  if (ship.mp >= 1) {
    for (const n of hexNeighbors(ship.coord)) {
      const key = hexId(n);
      if (tileTerrain.get(key) !== 'water') continue; // off-board or island
      if (occupied.has(key)) continue;
      actions.push({ type: 'move', to: n });
    }
  }

  // Attacks: living enemies within attack range that are CURRENTLY SPOTTED by
  // the acting player's fleet, MP >= 2. Spotting (not shooter line-of-sight) is
  // the gate: a ship can fire over islands at any target its fleet has eyes on,
  // but cannot fire on an enemy nobody has detected. This makes scouting with
  // destroyers/cruisers a prerequisite for battleship fire.
  if (ship.mp >= 2) {
    const range = SHIP_STATS[ship.shipClass].attackRange;
    for (const enemy of state.ships) {
      if (enemy.owner === ship.owner) continue;
      if (hexDistance(ship.coord, enemy.coord) > range) continue;
      if (!isEnemySpotted(state, ship.owner, enemy)) continue;
      actions.push({ type: 'attack', targetShipId: enemy.id });
    }
  }

  return actions;
}

// ------------------------------------------------------------
// Execute a single action (rules §4.4 / §6)
// ------------------------------------------------------------
// Validates against live state. On success, mutates state, deducts MP,
// recomputes visibility, and checks for a win. On failure, returns a reason
// and leaves state unchanged.

export function applyAction(state: GameState, action: Action): ActionResult {
  if (state.result.kind !== 'ongoing') return { ok: false, reason: 'game over' };
  const ship = activatingShip(state);
  if (!ship) return { ok: false, reason: 'no activating ship' };

  switch (action.type) {
    case 'end':
      advanceActivation(state);
      updateBreadcrumbs(state);
      return { ok: true, state };

    case 'move': {
      if (ship.mp < 1) return { ok: false, reason: 'insufficient MP to move' };
      const key = hexId(action.to);
      const tile = state.map.tiles.find(t => hexId(t.coord) === key);
      if (!tile || tile.terrain !== 'water') return { ok: false, reason: 'destination not water' };
      if (hexDistance(ship.coord, action.to) !== 1) return { ok: false, reason: 'destination not adjacent' };
      if (state.ships.some(s => hexId(s.coord) === key)) return { ok: false, reason: 'destination occupied' };
      ship.coord = action.to;
      ship.mp -= 1;
      updateBreadcrumbs(state);
      maybeAutoEnd(state, ship);
      return { ok: true, state };
    }

    case 'attack': {
      if (ship.mp < 2) return { ok: false, reason: 'insufficient MP to attack' };
      const target = state.ships.find(s => s.id === action.targetShipId);
      if (!target) return { ok: false, reason: 'target not found' };
      if (target.owner === ship.owner) return { ok: false, reason: 'cannot attack ally' };
      const range = SHIP_STATS[ship.shipClass].attackRange;
      if (hexDistance(ship.coord, target.coord) > range) return { ok: false, reason: 'target out of range' };
      if (!isEnemySpotted(state, ship.owner, target)) return { ok: false, reason: 'target not spotted' };

      ship.mp -= 2;
      target.hp -= SHIP_STATS[ship.shipClass].damage;

      if (target.hp <= 0) {
        const sunkCoord = target.coord;
        const sunkOwner = target.owner;
        const sunkId = target.id;
        // Remove the ship.
        state.ships = state.ships.filter(s => s.id !== sunkId);
        // Clear the victim-owner's... actually the OTHER side's breadcrumb of it,
        // if the sinking was observed (rules §5.3 point d).
        clearBreadcrumbOnObservedSinking(state, sunkId, sunkOwner, sunkCoord, ship.owner);
      }

      updateBreadcrumbs(state);
      checkWin(state);
      if (state.result.kind === 'ongoing') maybeAutoEnd(state, ship);
      return { ok: true, state };
    }
  }
}

// If the ship can no longer afford any non-end action, end its activation
// automatically (rules §4.4: "implied automatically when remaining MP is too
// low for any legal action").
function maybeAutoEnd(state: GameState, ship: Ship): void {
  if (state.result.kind !== 'ongoing') return;
  if (activatingShip(state)?.id !== ship.id) return; // already advanced
  const legal = getLegalActions(state).filter(a => a.type !== 'end');
  if (legal.length === 0) {
    advanceActivation(state);
    updateBreadcrumbs(state);
  }
}

// ------------------------------------------------------------
// Win / stalemate (rules §1)
// ------------------------------------------------------------

function checkWin(state: GameState): void {
  const aAlive = state.ships.some(s => s.owner === 'A');
  const bAlive = state.ships.some(s => s.owner === 'B');
  if (!aAlive && !bAlive) {
    state.result = { kind: 'draw', reason: 'hp_tie_on_timeout' }; // simultaneous, treat as draw
  } else if (!bAlive) {
    state.result = { kind: 'win', winner: 'A', reason: 'annihilation' };
  } else if (!aAlive) {
    state.result = { kind: 'win', winner: 'B', reason: 'annihilation' };
  }
}

function totalHp(state: GameState, player: PlayerId): number {
  return state.ships.filter(s => s.owner === player).reduce((sum, s) => sum + s.hp, 0);
}

function resolveTimeout(state: GameState): MatchResult {
  const a = totalHp(state, 'A');
  const b = totalHp(state, 'B');
  if (a > b) return { kind: 'win', winner: 'A', reason: 'hp_on_timeout' };
  if (b > a) return { kind: 'win', winner: 'B', reason: 'hp_on_timeout' };
  return { kind: 'draw', reason: 'hp_tie_on_timeout' };
}

export { MAX_ROUNDS };