// ============================================================
// Threat & Coverage maps
// ============================================================
// For each board tile, compute the total damage that could be landed there
// by considering each ship's *reach* (attack range plus how far it could move
// while still affording the 2 MP for an attack). Damage-weighted; MP-aware.
//
// Two consumers:
//   - Heuristic scorer reads Threat(tile) instead of the old "count of
//     enemies in range" — replaces dangerAt() with a real damage value.
//   - Renderer reads Threat(tile) to shade tiles for the threat-map toggle.
//
// Perspective is set by the caller. For limited views, only known enemies
// (live + breadcrumbed, staleness-discounted) contribute; for omniscient,
// every enemy. The PlayerView already encodes that distinction, so this
// function just reads its enemies list.
//
// Approximation note (per design discussion): reach uses straight hex
// distance ignoring islands and friendly occupiers. Strictly correct version
// would BFS through legal water tiles, but islands are sparse and this keeps
// the function cheap (O(tiles × ships)).

import { PlayerView, HexCoord, ShipClass, SHIP_STATS } from './types';
import { hexDistance, hexId, hexNeighbors } from './hex';

// How far a ship of this class can REACH for an attack this round:
// max move + attack range, where move uses (MP - 2) since an attack costs 2.
function reachOf(shipClass: ShipClass): number {
  const s = SHIP_STATS[shipClass];
  return s.attackRange + Math.max(0, s.movement - 2);
}

// Staleness discount for breadcrumbed contacts — older sightings count for
// less, mirroring the formula used elsewhere in the heuristic.
function staleWeight(currentRound: number, lastSeenRound: number | null): number {
  if (lastSeenRound === null) return 1;
  return Math.max(0.2, 1 - 0.1 * (currentRound - lastSeenRound));
}

// Computes ENEMY damage potential per tile, from the viewer's perspective:
// sums (enemy.damage × staleness) for every known enemy whose reach covers
// the tile. Returned as a Map keyed by hex id.
//
// We sum honestly (no overcounting cap): if N enemies can reach T, the
// worst-case combined damage really is the sum, because each enemy can
// independently choose to focus T. Typical tiles see threat from 0–3 enemies
// in practice on the radius-6 map.
export function computeThreatMap(view: PlayerView): Map<string, number> {
  const map = new Map<string, number>();
  for (const tile of view.map.tiles) {
    if (tile.terrain !== 'water') continue;
    map.set(hexId(tile.coord), 0);
  }
  for (const e of view.enemies) {
    if (e.coord === null || e.shipClass === null) continue;
    const damage = SHIP_STATS[e.shipClass].damage;
    const reach = reachOf(e.shipClass);
    const w = staleWeight(view.round, e.lastSeenRound);
    for (const tile of view.map.tiles) {
      if (tile.terrain !== 'water') continue;
      if (hexDistance(e.coord, tile.coord) <= reach) {
        const key = hexId(tile.coord);
        map.set(key, (map.get(key) ?? 0) + damage * w);
      }
    }
  }
  return map;
}

// Computes the VIEWER'S coverage per tile — same shape, but using own ships.
// Used for killzone identification (heuristic) and visualization (later).
export function computeCoverageMap(view: PlayerView): Map<string, number> {
  const map = new Map<string, number>();
  for (const tile of view.map.tiles) {
    if (tile.terrain !== 'water') continue;
    map.set(hexId(tile.coord), 0);
  }
  for (const s of view.ownShips) {
    const damage = SHIP_STATS[s.shipClass].damage;
    const reach = reachOf(s.shipClass);
    for (const tile of view.map.tiles) {
      if (tile.terrain !== 'water') continue;
      if (hexDistance(s.coord, tile.coord) <= reach) {
        const key = hexId(tile.coord);
        map.set(key, (map.get(key) ?? 0) + damage);
      }
    }
  }
  return map;
}

// Convenience accessor — safe when a key is missing (e.g. island).
export function threatAt(threatMap: Map<string, number>, coord: HexCoord): number {
  return threatMap.get(hexId(coord)) ?? 0;
}

// ============================================================
// Fire-concentration (killzone) coverage
// ============================================================
// Replaces raw coverage with TARGET-WEIGHTED coverage: a ship is drawn to
// tiles from which it helps the fleet bring just-enough fire onto a spotted
// enemy to kill it. Two variants:
//
//   killNow   — fire that can land THIS round. Counts only allies still to act
//               this round (initiative-aware), using current remaining MP for
//               reach. Live, shootable targets only (you can't kill a
//               breadcrumb). A confirmed kill available now.
//   killSetup — positional pull for NEXT round. Counts allies at full-MP reach,
//               assuming ideal repositioning. Spotted-or-breadcrumbed targets;
//               breadcrumbs staleness-decayed and contribute only for ≤4 turns.
//
// Cap (both): each target's useful coverage saturates at 1.25 × remaining HP
// (kill + 25% insurance margin). A ship's marginal contribution toward a
// target is min(allyCov + myDmg, cap) − min(allyCov, cap): full credit for
// being the ship that crosses "can't kill → can kill," ~0 once the target is
// already covered to its cap, so ships spread across under-covered targets
// rather than dogpiling one.

const KILL_MARGIN = 1.25;          // soft cap: enough to kill + 25% insurance
const BREADCRUMB_MAX_AGE = 4;      // breadcrumbs stop pulling after 4 turns

// How much killing a target of this class is WORTH, beyond just its HP. A
// battleship removed from play denies 5 damage/round and is the fleet's main
// threat; a destroyer denies 1. Cruisers are bumped above their raw damage
// share because their extra view range makes them valuable scouts to remove —
// killing one blinds part of the enemy fleet, not just its guns. Values are
// set explicitly (rather than derived from damage) so this scouting premium
// can be expressed.
//   destroyer 0.5, cruiser 1.25, battleship 2.5
function targetClassValue(shipClass: ShipClass): number {
  switch (shipClass) {
    case 'destroyer': return 0.5;
    case 'cruiser': return 1.25;
    case 'battleship': return 2.5;
  }
}

// A "target" the fleet might concentrate fire on. coord is its last-known
// tile, hp its last-known HP, live=true if currently spotted (legally
// shootable), and decay scales its attraction (1 for live, <1 for stale
// breadcrumbs).
interface ConcentrationTarget {
  coord: HexCoord;
  hp: number;
  live: boolean;
  decay: number;
  shipClass: ShipClass;
}

// Reach for an ally given its CURRENT remaining MP: attack range plus however
// far it can still move while keeping the 2 MP an attack costs.
function reachWithMp(shipClass: ShipClass, mpRemaining: number): number {
  const s = SHIP_STATS[shipClass];
  return s.attackRange + Math.max(0, mpRemaining - 2);
}

// Marginal value the acting ship adds toward killing one target, given the
// fire allies already bring onto that target. Saturates at the soft cap.
function marginalTowardKill(
  allyCoverage: number, myDamage: number, targetHp: number,
): number {
  const cap = KILL_MARGIN * targetHp;
  const before = Math.min(allyCoverage, cap);
  const after = Math.min(allyCoverage + myDamage, cap);
  return after - before;
}

// Build the list of concentration targets from the viewer's enemy list.
//   onlyLive=true  → killNow: only enemies the FLEET ACTUALLY SPOTS (legally
//                    shootable). For a limited bot this equals its live set; for
//                    an omniscient bot it excludes enemies it "knows" about but
//                    has no real vision on — it cannot fire on those.
//   onlyLive=false → killSetup: spotted + fresh breadcrumbs + (for omniscient)
//                    known-but-unspotted enemies, all as positional pulls.
//
// `reallySpotted` is the set of enemy ids the fleet has true vision on. When an
// enemy is "live" in the view (e.g. omniscient sees all) but NOT really spotted,
// it can't be shot, so we treat it like a breadcrumb: it contributes a positional
// pull (killSetup) but is excluded from killNow. This is what stops an omniscient
// bot from believing it can fire on the whole map.
function concentrationTargets(
  view: PlayerView, onlyLive: boolean, reallySpotted: Set<string>,
): ConcentrationTarget[] {
  const out: ConcentrationTarget[] = [];
  for (const e of view.enemies) {
    if (e.coord === null || e.hp === null || e.shipClass === null) continue;
    const age = e.lastSeenRound === null ? 0 : Math.max(0, view.round - e.lastSeenRound);
    const viewLive = age === 0;
    // Shootable only if the fleet really has eyes on it, regardless of how the
    // view labels it. For limited bots, view-live always implies really spotted.
    const shootable = viewLive && reallySpotted.has(e.shipId);
    if (onlyLive && !shootable) continue;
    if (!shootable) {
      // Positional-only target: either a breadcrumb, or (omniscient) a
      // known-but-unspotted enemy. Both pull toward position but can't be shot.
      // Known-but-unspotted (viewLive but not really spotted) pulls at a fixed
      // moderate weight; breadcrumbs decay with staleness.
      let decay: number;
      if (viewLive) {
        decay = 0.6; // known location, just not yet spotted — steady positional pull
      } else {
        if (age > BREADCRUMB_MAX_AGE) continue;
        decay = Math.max(0, 1 - age / (BREADCRUMB_MAX_AGE + 1)) * 0.6;
        if (decay <= 0) continue;
      }
      out.push({ coord: e.coord, hp: e.hp, live: false, decay, shipClass: e.shipClass });
    } else {
      out.push({ coord: e.coord, hp: e.hp, live: true, decay: 1, shipClass: e.shipClass });
    }
  }
  return out;
}

// killNow value for the acting ship sitting at `tile` with `mpRemaining` MP.
// For each LIVE target the ship can fire on from `tile` (within its attack
// range), sum its marginal contribution toward that target's kill cap, where
// ally coverage counts only allies still to act this round whose current-MP
// reach covers the target. `stillToActAllyIds` is the set of ally ship ids
// whose activation has not yet happened this round.
export function killNowValue(
  view: PlayerView, actingShipId: string, tile: HexCoord, mpRemaining: number,
  stillToActAllyIds: Set<string>, reallySpotted: Set<string>,
): number {
  const acting = view.ownShips.find(s => s.id === actingShipId);
  if (!acting) return 0;
  const myDamage = SHIP_STATS[acting.shipClass].damage;
  const myRange = SHIP_STATS[acting.shipClass].attackRange;
  // The acting ship can only contribute this-round fire if it can still afford
  // an attack after reaching `tile`.
  if (mpRemaining < 2) return 0;

  let total = 0;
  for (const t of concentrationTargets(view, true, reallySpotted)) {
    if (hexDistance(tile, t.coord) > myRange) continue; // can't fire on it from here
    // Ally coverage on this target: allies still to act whose current-MP reach
    // covers the target tile.
    let allyCov = 0;
    for (const ally of view.ownShips) {
      if (ally.id === actingShipId) continue;
      if (!stillToActAllyIds.has(ally.id)) continue;
      if (hexDistance(ally.coord, t.coord) <= reachWithMp(ally.shipClass, ally.mp)) {
        allyCov += SHIP_STATS[ally.shipClass].damage;
      }
    }
    total += marginalTowardKill(allyCov, myDamage, t.hp) * targetClassValue(t.shipClass);
  }
  return total;
}

// killSetup value: next-round positional pull. For each target (live or fresh
// breadcrumb) the acting ship could bring fire onto from `tile` at full MP
// reach, sum its decayed marginal contribution, with ally coverage computed at
// each ally's full-MP reach (ideal repositioning assumed).
export function killSetupValue(
  view: PlayerView, actingShipId: string, tile: HexCoord, reallySpotted: Set<string>,
): number {
  const acting = view.ownShips.find(s => s.id === actingShipId);
  if (!acting) return 0;
  const myDamage = SHIP_STATS[acting.shipClass].damage;
  const myReach = reachOf(acting.shipClass); // full-MP reach

  let total = 0;
  for (const t of concentrationTargets(view, false, reallySpotted)) {
    if (hexDistance(tile, t.coord) > myReach) continue;
    let allyCov = 0;
    for (const ally of view.ownShips) {
      if (ally.id === actingShipId) continue;
      if (hexDistance(ally.coord, t.coord) <= reachOf(ally.shipClass)) {
        allyCov += SHIP_STATS[ally.shipClass].damage;
      }
    }
    total += marginalTowardKill(allyCov, myDamage, t.hp) * t.decay * targetClassValue(t.shipClass);
  }
  return total;
}

// ============================================================
// Scouting-priority map
// ============================================================
// Per-tile "how valuable is it to gain vision here" — drives genuine scouting
// (replacing the old centroid-relative viewExtension, which only rewarded
// being ahead of the fleet, not revealing the unknown).
//
// A tile's intrinsic scout value, from the viewer's perspective:
//   - Currently visible tiles: LOW (0.2) — you already see them.
//   - Frontier tiles (not visible, but adjacent to a visible tile): HIGH (1.0)
//     — the edge of the known world, the natural place to push.
//   - Deep-fog tiles (not visible, not adjacent to vision): MEDIUM (0.6) —
//     worth exploring, but the frontier comes first.
//   - Tiles near a STALE enemy contact get a bonus scaled by how long ago the
//     contact was seen: you want to re-establish contact with units that may
//     have moved or be flanking. Fresh contacts add nothing (you already know).
//
// This is computed purely from the viewer's own visibility + breadcrumb
// timestamps — no enemy-position guessing — so it stays within honest limited
// information and out of the planning/҇memory bots' territory.
export function computeScoutMap(view: PlayerView): Map<string, number> {
  const visible = new Set(view.visibleTiles);

  // Precompute frontier membership: a non-visible water tile adjacent to any
  // visible tile.
  const isFrontier = (coord: HexCoord): boolean => {
    if (visible.has(hexId(coord))) return false;
    for (const n of hexNeighbors(coord)) {
      if (visible.has(hexId(n))) return true;
    }
    return false;
  };

  const map = new Map<string, number>();
  for (const tile of view.map.tiles) {
    if (tile.terrain !== 'water') continue;
    const id = hexId(tile.coord);
    let value: number;
    if (visible.has(id)) value = 0.2;
    else if (isFrontier(tile.coord)) value = 1.0;
    else value = 0.6;
    map.set(id, value);
  }

  // Stale-contact bonus: for each breadcrumbed enemy, add value to tiles near
  // its last-known position, scaled by staleness (older = more urgent to
  // re-scout). Live contacts (lastSeenRound === current round) add ~0.
  for (const e of view.enemies) {
    if (e.coord === null || e.lastSeenRound === null) continue;
    const age = Math.max(0, view.round - e.lastSeenRound);
    if (age === 0) continue; // fresh — already know where it is
    const bonus = Math.min(2.0, 0.4 * age); // grows with age, capped
    for (const tile of view.map.tiles) {
      if (tile.terrain !== 'water') continue;
      if (hexDistance(e.coord, tile.coord) <= 2) {
        const id = hexId(tile.coord);
        map.set(id, (map.get(id) ?? 0) + bonus);
      }
    }
  }

  // Flank-awareness boost: unspotted water NEAR your own ships is more urgent
  // to scout than distant fog — an enemy slipping into the gaps around the fleet
  // is how you get flanked. For each non-visible water tile within 2 hexes of
  // any own ship, add a bonus. This makes destroyers sweep the fleet's blind
  // spots, not just push outward to the far frontier.
  for (const tile of view.map.tiles) {
    if (tile.terrain !== 'water') continue;
    const id = hexId(tile.coord);
    if (visible.has(id)) continue; // already see it — not a blind spot
    let nearOwn = false;
    for (const s of view.ownShips) {
      if (hexDistance(s.coord, tile.coord) <= 2) { nearOwn = true; break; }
    }
    if (nearOwn) map.set(id, (map.get(id) ?? 0) + 0.8);
  }

  return map;
}

// ============================================================
// Latent fog danger
// ============================================================
// The threat map only marks tiles within reach of a KNOWN enemy as dangerous,
// so unspotted water reads as perfectly safe — which is backwards: fog is
// exactly where the unseen enemy might be. This layer assigns a small "I can't
// see here, so I shouldn't trust it" danger to non-visible water, so ships
// (especially heavies) don't wander blindly into fog as if it were open sea.
//
// Honest-information note: the design intent was "+1 danger per turn a tile
// stays unspotted, capped at 3." True per-turn accrual needs a per-tile
// last-seen record in GameState, which the engine does not track today (only
// ENEMIES carry last-seen, via breadcrumbs). Rather than add that state, this
// uses a stateless proxy from the CURRENT view: fog depth stands in for "how
// long unseen" — frontier fog (one step past vision) is mildly distrusted,
// deep fog (no vision nearby) more so. Both stay under the cap of 3. It
// captures the same behavior ("distrust fog, more when deeper") without engine
// surgery; swapping in true per-turn accrual later only changes this function.
const LATENT_FOG_CAP = 3;

export function computeLatentDangerMap(view: PlayerView): Map<string, number> {
  const visible = new Set(view.visibleTiles);
  const map = new Map<string, number>();

  const isFrontier = (coord: HexCoord): boolean => {
    for (const n of hexNeighbors(coord)) {
      if (visible.has(hexId(n))) return true;
    }
    return false;
  };

  for (const tile of view.map.tiles) {
    if (tile.terrain !== 'water') continue;
    const id = hexId(tile.coord);
    if (visible.has(id)) { map.set(id, 0); continue; } // seen → no latent danger
    // Frontier fog: just out of sight, mild distrust. Deep fog: full cap.
    const latent = isFrontier(tile.coord) ? 1.5 : LATENT_FOG_CAP;
    map.set(id, Math.min(LATENT_FOG_CAP, latent));
  }
  return map;
}
// the scout value in a radius around `from` (approximating what its view range
// reveals). Cheap proxy for "what would I see from here" without re-running LOS
// per candidate.
export function scoutValueAt(scoutMap: Map<string, number>, from: HexCoord, viewRange: number): number {
  let sum = 0;
  // Iterate the map's keys is overkill; instead walk the disk around `from`.
  for (let dq = -viewRange; dq <= viewRange; dq++) {
    for (let dr = -viewRange; dr <= viewRange; dr++) {
      const c = { q: from.q + dq, r: from.r + dr };
      if (hexDistance(from, c) > viewRange) continue;
      const v = scoutMap.get(hexId(c));
      if (v !== undefined) sum += v;
    }
  }
  return sum;
}