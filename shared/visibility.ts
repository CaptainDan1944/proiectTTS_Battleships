// ============================================================
// Fog of war & visibility (rules §5)
// ============================================================
// Spotting with line-of-sight, breadcrumb (last-seen) maintenance, and
// construction of the per-player view handed to humans, bots, and LLMs.

import {
  GameState, Ship, PlayerId, HexCoord, Breadcrumb, EnemyView, QueueView,
  PlayerView, ShipClass, InformationLevel, SHIP_STATS, otherPlayer, MapTile,
} from './types';
import { hexDistance, hexLine, hexId } from './hex';

// ------------------------------------------------------------
// Line of sight
// ------------------------------------------------------------
// Sight from a to b is blocked if any hex strictly between them is an island
// (rules §5.2). Endpoints themselves never block.

export function hasLineOfSight(
  a: HexCoord, b: HexCoord, islandSet: Set<string>
): boolean {
  const line = hexLine(a, b);
  // Skip first and last (the observer's tile and the target's tile).
  for (let i = 1; i < line.length - 1; i++) {
    if (islandSet.has(hexId(line[i]))) return false;
  }
  return true;
}

function islandSetOf(state: GameState): Set<string> {
  return new Set(
    state.map.tiles.filter((t: MapTile) => t.terrain === 'island').map(t => hexId(t.coord))
  );
}

// Is enemy ship currently spotted by player P? True if any living friendly
// ship is within its view range and has line of sight (rules §5.2).
export function isSpotted(
  state: GameState, viewer: PlayerId, enemy: Ship, islandSet: Set<string>
): boolean {
  for (const ship of state.ships) {
    if (ship.owner !== viewer) continue;
    const range = SHIP_STATS[ship.shipClass].viewRange;
    if (hexDistance(ship.coord, enemy.coord) > range) continue;
    if (hasLineOfSight(ship.coord, enemy.coord, islandSet)) return true;
  }
  return false;
}

// Convenience wrapper: spotted-check that builds the island set itself, so
// callers (e.g. the engine's attack validation) don't need to construct it.
// Attacks require the target to be fleet-spotted (someone has eyes on it),
// but NOT line of sight from the shooter — ships can fire over islands at a
// target their fleet has lit up. This is what makes spotting a real job for
// destroyers/cruisers feeding targets to battleships.
export function isEnemySpotted(
  state: GameState, viewer: PlayerId, enemy: Ship
): boolean {
  return isSpotted(state, viewer, enemy, islandSetOf(state));
}

// Can player P currently see the given tile (for breadcrumb clearing, §5.3)?
// Any friendly ship within view range with line of sight to that tile.
function canSeeTile(
  state: GameState, viewer: PlayerId, coord: HexCoord, islandSet: Set<string>
): boolean {
  for (const ship of state.ships) {
    if (ship.owner !== viewer) continue;
    const range = SHIP_STATS[ship.shipClass].viewRange;
    if (hexDistance(ship.coord, coord) > range) continue;
    if (hasLineOfSight(ship.coord, coord, islandSet)) return true;
  }
  return false;
}

// ------------------------------------------------------------
// Breadcrumb maintenance (rules §5.3)
// ------------------------------------------------------------
// Called by the engine after every action (visibility recompute). Mutates
// state.breadcrumbs in place. Sinking-driven clears are handled separately
// in the engine at the moment of the kill (it knows who fired); here we
// handle first-sighting, re-sighting, and tile-re-observed-empty.

export function updateBreadcrumbs(state: GameState): void {
  const islandSet = islandSetOf(state);

  (['A', 'B'] as PlayerId[]).forEach(viewer => {
    const enemyOwner = otherPlayer(viewer);
    const crumbs = state.breadcrumbs[viewer];
    const livingEnemyIds = new Set<string>();

    // First sighting / re-sighting: any currently spotted enemy refreshes its crumb.
    for (const enemy of state.ships) {
      if (enemy.owner !== enemyOwner) continue;
      livingEnemyIds.add(enemy.id);
      if (isSpotted(state, viewer, enemy, islandSet)) {
        crumbs[enemy.id] = {
          shipId: enemy.id,
          shipClass: enemy.shipClass,
          lastSeenCoord: enemy.coord,
          lastSeenRound: state.round,
          lastSeenHp: enemy.hp,
        };
      }
    }

    // Tile re-observed empty: a crumb whose tile we can now see, but the ship
    // is no longer there (moved or already absent), is cleared.
    for (const enemyId of Object.keys(crumbs)) {
      const crumb = crumbs[enemyId];
      const stillThere = state.ships.find(
        s => s.id === enemyId && hexId(s.coord) === hexId(crumb.lastSeenCoord)
      );
      if (!stillThere && canSeeTile(state, viewer, crumb.lastSeenCoord, islandSet)) {
        delete crumbs[enemyId];
      }
    }
  });
}

// Clear a breadcrumb when a sinking is observed (rules §5.3 point d). Called
// by the engine at the moment of a kill: observed if the viewer fired the
// shot, or the sunk ship was spotted by the viewer this round.
export function clearBreadcrumbOnObservedSinking(
  state: GameState, sunkShipId: string, sunkOwner: PlayerId,
  sunkCoord: HexCoord, attackerOwner: PlayerId
): void {
  const islandSet = islandSetOf(state);
  const viewer = otherPlayer(sunkOwner); // the side that owns the breadcrumb of the sunk ship
  const observed =
    attackerOwner === viewer ||
    canSeeTile(state, viewer, sunkCoord, islandSet);
  if (observed) {
    delete state.breadcrumbs[viewer][sunkShipId];
  }
}

// ------------------------------------------------------------
// Building the per-player view (rules §5.1–5.4, bot-design §1.1)
// ------------------------------------------------------------

// Build the enemy-view list for a viewer, applying fog of war (limited) or
// full visibility (omniscient). Structurally identical either way so a bot
// cannot tell which it received — the information axis is enforced here.
function buildEnemyViews(
  state: GameState, viewer: PlayerId, info: InformationLevel, islandSet: Set<string>
): EnemyView[] {
  const enemyOwner = otherPlayer(viewer);
  const crumbs = state.breadcrumbs[viewer];
  const out: EnemyView[] = [];

  for (const enemy of state.ships) {
    if (enemy.owner !== enemyOwner) continue;

    if (info === 'omniscient' || isSpotted(state, viewer, enemy, islandSet)) {
      out.push({
        shipId: enemy.id,
        visibility: 'live',
        shipClass: enemy.shipClass,
        coord: enemy.coord,
        hp: enemy.hp,
        lastSeenRound: state.round,
      });
    } else if (crumbs[enemy.id]) {
      const c = crumbs[enemy.id];
      out.push({
        shipId: enemy.id,
        visibility: 'breadcrumbed',
        shipClass: c.shipClass,
        coord: c.lastSeenCoord,
        hp: c.lastSeenHp,
        lastSeenRound: c.lastSeenRound,
      });
    } else {
      out.push({
        shipId: enemy.id,
        visibility: 'unknown',
        shipClass: null,
        coord: null,
        hp: null,
        lastSeenRound: null,
      });
    }
  }
  return out;
}

function buildQueueView(
  state: GameState, viewer: PlayerId, enemyViews: EnemyView[]
): QueueView[] {
  const enemyById = new Map(enemyViews.map(e => [e.shipId, e]));
  const shipById = new Map(state.ships.map(s => [s.id, s]));

  return state.queue.map((shipId, idx) => {
    const ship = shipById.get(shipId);
    // A ship may have sunk mid-round but stays in the (fixed) queue; treat as silhouette/own.
    const initiative = ship ? SHIP_STATS[ship.shipClass].initiative : 0;
    let display: QueueView['display'];
    if (ship && ship.owner === viewer) {
      display = 'own';
    } else {
      const ev = enemyById.get(shipId);
      if (ev && (ev.visibility === 'live' || ev.visibility === 'breadcrumbed') && ev.shipClass) {
        display = { enemyClass: ev.shipClass };
      } else {
        display = 'silhouette';
      }
    }
    return {
      shipId,
      initiative,
      display,
      isCurrentlyActivating: idx === state.queueIndex,
    };
  });
}

export function buildPlayerView(
  state: GameState, viewer: PlayerId, info: InformationLevel
): PlayerView {
  const islandSet = islandSetOf(state);
  const ownShips = state.ships.filter(s => s.owner === viewer);
  const enemies = buildEnemyViews(state, viewer, info, islandSet);
  const queue = buildQueueView(state, viewer, enemies);
  const visibleTiles = computeVisibleTiles(state, viewer, info, islandSet);
  return {
    viewer,
    map: state.map,
    round: state.round,
    ownShips,
    enemies,
    queue,
    activatingShipId: state.queue[state.queueIndex],
    result: state.result,
    visibleTiles,
  };
}

// Water tiles currently within a friendly ship's view range with line of
// sight. Omniscient: every water tile. Used by the client for fog shading.
function computeVisibleTiles(
  state: GameState, viewer: PlayerId, info: InformationLevel, islandSet: Set<string>
): string[] {
  if (info === 'omniscient') {
    return state.map.tiles.filter(t => t.terrain === 'water').map(t => hexId(t.coord));
  }
  const friendly = state.ships.filter(s => s.owner === viewer);
  const visible = new Set<string>();
  for (const tile of state.map.tiles) {
    if (tile.terrain !== 'water') continue;
    for (const ship of friendly) {
      const range = SHIP_STATS[ship.shipClass].viewRange;
      if (hexDistance(ship.coord, tile.coord) > range) continue;
      if (hasLineOfSight(ship.coord, tile.coord, islandSet)) {
        visible.add(hexId(tile.coord));
        break;
      }
    }
  }
  return [...visible];
}