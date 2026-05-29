// ============================================================
// Map generation (rules §2, §7)
// ============================================================
// Builds the big-hexagon board and the first playable map with a symmetric
// island layout and fixed, symmetric deployment.

import {
  HexCoord, MapDefinition, MapTile, TerrainType, PlayerId, ShipDeployment, ShipClass,
} from './types';
import { hexSpiral, hexId } from './hex';

// All tiles in a big hexagon of the given radius, centered at the origin.
export function bigHexagonTiles(radius: number): HexCoord[] {
  return hexSpiral({ q: 0, r: 0 }, radius);
}

// 180° rotation about the origin. Used to mirror player A's layout into
// player B's, guaranteeing perfect symmetry (rules §2, §7). For flat-top
// axial coords, point reflection through the center is (q, r) -> (-q, -r).
export function rotate180(c: HexCoord): HexCoord {
  return { q: -c.q, r: -c.r };
}

// ------------------------------------------------------------
// The first playable map: radius 6, symmetric islands, symmetric fleets.
// ------------------------------------------------------------
// Design notes:
//  - A clutch of islands near the center creates line-of-sight breaks and a
//    choke, so fog of war and "fire over an island" both come into play.
//  - Player A deploys in the southwest third; B is the 180° mirror in the
//    northeast third. Authored once here, never modified at runtime.

// Island coordinates for the central cluster. Chosen to be symmetric under
// 180° rotation (each entry's mirror is also an island) so neither side has
// a terrain advantage.
const MAP1_ISLAND_SEEDS: HexCoord[] = [
  { q: 0, r: 0 },     // dead center
  { q: 1, r: -2 },
  { q: -1, r: 2 },    // mirror of (1,-2)
  { q: 2, r: -1 },
  { q: -2, r: 1 },    // mirror of (2,-1)
  { q: -1, r: -1 },
  { q: 1, r: 1 },     // mirror of (-1,-1)
];

// Player A's deployment: a vertical column on the left edge (q=-6), stacked
// cruiser–battleship–cruiser–battleship–cruiser top-to-bottom, with a
// destroyer one column toward center (q=-5) in front of each cruiser.
// Player B is generated as the 180° mirror (right edge). 8 ships per fleet.
//
//   q=-6 (edge)   q=-5 (front)
//   C  (r=1)  <-- D (r=1)
//   B  (r=2)
//   C  (r=3)  <-- D (r=3)
//   B  (r=4)
//   C  (r=5)  <-- D (r=5)
const MAP1_DEPLOY_A: ShipDeployment[] = [
  // Back line on the edge: C B C B C
  { shipClass: 'cruiser',    coord: { q: -6, r: 1 } },
  { shipClass: 'battleship', coord: { q: -6, r: 2 } },
  { shipClass: 'cruiser',    coord: { q: -6, r: 3 } },
  { shipClass: 'battleship', coord: { q: -6, r: 4 } },
  { shipClass: 'cruiser',    coord: { q: -6, r: 5 } },
  // Destroyers screening, one in front of each cruiser
  { shipClass: 'destroyer',  coord: { q: -5, r: 1 } },
  { shipClass: 'destroyer',  coord: { q: -5, r: 3 } },
  { shipClass: 'destroyer',  coord: { q: -5, r: 5 } },
];

function mirrorDeployment(deploy: ShipDeployment[]): ShipDeployment[] {
  return deploy.map(d => ({ shipClass: d.shipClass, coord: rotate180(d.coord) }));
}

export function buildFirstMap(): MapDefinition {
  const radius = 6;
  const islandSet = new Set(MAP1_ISLAND_SEEDS.map(hexId));

  const tiles: MapTile[] = bigHexagonTiles(radius).map(coord => {
    const terrain: TerrainType = islandSet.has(hexId(coord)) ? 'island' : 'water';
    return { coord, terrain };
  });

  const deployA = MAP1_DEPLOY_A;
  const deployB = mirrorDeployment(MAP1_DEPLOY_A);

  const deployment: Record<PlayerId, ShipDeployment[]> = { A: deployA, B: deployB };

  return { id: 'map1', radius, tiles, deployment };
}

// ------------------------------------------------------------
// Validation helper (used by tests and at load time).
// ------------------------------------------------------------
// Confirms the authored map is well-formed: no ship deployed onto an island
// or off-board, no two ships on the same tile, fleets match composition.
export function validateMap(map: MapDefinition): string[] {
  const errors: string[] = [];
  const tileById = new Map(map.tiles.map(t => [hexId(t.coord), t]));

  const allDeploys: { player: PlayerId; d: ShipDeployment }[] = [];
  (['A', 'B'] as PlayerId[]).forEach(p => {
    map.deployment[p].forEach(d => allDeploys.push({ player: p, d }));
  });

  const occupied = new Set<string>();
  for (const { player, d } of allDeploys) {
    const key = hexId(d.coord);
    const tile = tileById.get(key);
    if (!tile) errors.push(`${player} ${d.shipClass} deployed off-board at ${key}`);
    else if (tile.terrain === 'island') errors.push(`${player} ${d.shipClass} deployed on island at ${key}`);
    if (occupied.has(key)) errors.push(`two ships share tile ${key}`);
    occupied.add(key);
  }

  const expected: Record<ShipClass, number> = { battleship: 2, cruiser: 3, destroyer: 3 };
  (['A', 'B'] as PlayerId[]).forEach(p => {
    const counts: Record<ShipClass, number> = { battleship: 0, cruiser: 0, destroyer: 0 };
    map.deployment[p].forEach(d => { counts[d.shipClass]++; });
    (Object.keys(expected) as ShipClass[]).forEach(c => {
      if (counts[c] !== expected[c]) {
        errors.push(`${p} has ${counts[c]} ${c}, expected ${expected[c]}`);
      }
    });
  });

  return errors;
}