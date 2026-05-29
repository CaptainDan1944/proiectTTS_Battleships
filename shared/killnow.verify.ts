// Constructed verification of killNowValue: initiative-aware ally counting and
// the 1.25×HP saturation cap. Not a smoke test — a deterministic unit check.

import { PlayerView, EnemyView, Ship, ShipClass } from './types';
import { killNowValue, killSetupValue } from './threatMap';
import { buildFirstMap } from './map';

const map = buildFirstMap();

function ship(id: string, cls: ShipClass, q: number, r: number, mp: number, hp: number): Ship {
  return { id, owner: 'A', shipClass: cls, hp, coord: { q, r }, mp };
}

function enemy(id: string, cls: ShipClass, q: number, r: number, hp: number, lastSeen: number | null): EnemyView {
  return {
    shipId: id, visibility: lastSeen === null ? 'live' : 'breadcrumbed',
    shipClass: cls, coord: { q, r }, hp,
    lastSeenRound: lastSeen,
  };
}

// Acting cruiser at (0,0). Target enemy battleship at (2,0) — within cruiser
// range 2 from (0,0). One allied cruiser at (2,2): distance to target =
// hexDist((2,2),(2,0)) = 2, within its full reach but reachWithMp uses current
// MP. Give it MP 3 → reach = 2 + max(0,3-2) = 3 ≥ 2, so it covers the target.
function makeView(round: number, allyMp: number, targetHp: number, targetLastSeen: number | null): PlayerView {
  const acting = ship('A_cruiser_1', 'cruiser', 0, 0, 3, 8);
  const ally = ship('A_cruiser_2', 'cruiser', 2, 2, allyMp, 8);
  return {
    viewer: 'A', map, round,
    ownShips: [acting, ally],
    enemies: [enemy('B_battleship_1', 'battleship', 2, 0, targetHp, targetLastSeen)],
    queue: [
      { shipId: 'A_cruiser_1', initiative: 18, display: 'own', isCurrentlyActivating: true },
      { shipId: 'A_cruiser_2', initiative: 18, display: 'own', isCurrentlyActivating: false },
    ],
    activatingShipId: 'A_cruiser_1',
    result: { kind: 'ongoing' },
    visibleTiles: [],
  };
}

let pass = 0, fail = 0;
function check(label: string, got: number, want: number) {
  const ok = Math.abs(got - want) < 1e-6;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}: got ${got.toFixed(3)}, want ${want.toFixed(3)}`);
  if (ok) pass++; else fail++;
}

const tile = { q: 0, r: 0 }; // acting ship's resulting tile
const myDmg = 2; // cruiser damage
const BB = 2.5;  // battleship target class multiplier (dmg 5 / 2)

// Case 1: ally still to act, covers target. Target HP 8, cap = 10.
// allyCov = 2 (one cruiser). marginal = min(2+2,10) - min(2,10) = 4 - 2 = 2.
// ×BB (battleship target) = 5.
{
  const v = makeView(5, 3, 8, null);
  const stillToAct = new Set(['A_cruiser_2']);
  check('killNow ally counted', killNowValue(v, 'A_cruiser_1', tile, 3, stillToAct, new Set(['B_battleship_1'])), 2 * BB);
}

// Case 2: ally NOT in still-to-act set → allyCov 0. marginal = min(0+2,10)-0 = 2.
{
  const v = makeView(5, 3, 8, null);
  const stillToAct = new Set<string>(); // ally already acted
  check('killNow ally excluded', killNowValue(v, 'A_cruiser_1', tile, 3, stillToAct, new Set(['B_battleship_1'])), 2 * BB);
}

// Case 3: cap binding. Target HP 1 → cap = 1.25. allyCov = 2 (>= cap already).
// With ally counted: marginal = min(2+2,1.25)-min(2,1.25) = 1.25-1.25 = 0.
// Without ally: marginal = min(0+2,1.25)-min(0,1.25) = 1.25-0 = 1.25 ×BB.
{
  const v = makeView(5, 3, 1, null);
  check('killNow cap saturated (ally covers)',
    killNowValue(v, 'A_cruiser_1', tile, 3, new Set(['A_cruiser_2']), new Set(['B_battleship_1'])), 0);
  check('killNow decisive shooter (no ally cover)',
    killNowValue(v, 'A_cruiser_1', tile, 3, new Set<string>(), new Set(['B_battleship_1'])), 1.25 * BB);
}

// Case 4: acting ship can't afford an attack (mp < 2) → killNow 0.
{
  const v = makeView(5, 3, 8, null);
  check('killNow no MP to fire', killNowValue(v, 'A_cruiser_1', tile, 1, new Set(['A_cruiser_2']), new Set(['B_battleship_1'])), 0);
}

// Case 5: breadcrumb target excluded from killNow (live only).
{
  const v = makeView(5, 3, 8, 2); // lastSeen round 2, now round 5 → age 3
  check('killNow ignores breadcrumb', killNowValue(v, 'A_cruiser_1', tile, 3, new Set(['A_cruiser_2']), new Set<string>()), 0);
}

// Case 6: killSetup includes a fresh breadcrumb but decayed.
// age 1 (lastSeen 4, round 5): decay = (1 - 1/5)*0.6 = 0.48.
// Full-MP reach used; allyCov = 2; target HP 8 cap 10; marginal = 2; *0.48 *BB.
{
  const v = makeView(5, 3, 8, 4);
  check('killSetup breadcrumb decayed', killSetupValue(v, 'A_cruiser_1', tile, new Set<string>()), 2 * 0.48 * BB);
}

// Case 7: killSetup drops a breadcrumb older than max age (age 5 → 0).
{
  const v = makeView(8, 3, 8, 3); // lastSeen 3, round 8 → age 5 > 4
  check('killSetup drops stale breadcrumb', killSetupValue(v, 'A_cruiser_1', tile, new Set<string>()), 0);
}

// Case 8: cruiser target uses 1.25× class value. Make a cruiser target at (2,0)
// HP 8 (cap 10), ally covers (allyCov 2), acting cruiser dmg 2.
// marginal = 2, ×1.25 = 2.5.
{
  const acting = ship('A_cruiser_1', 'cruiser', 0, 0, 3, 8);
  const ally = ship('A_cruiser_2', 'cruiser', 2, 2, 3, 8);
  const v: PlayerView = {
    viewer: 'A', map, round: 5,
    ownShips: [acting, ally],
    enemies: [enemy('B_cruiser_1', 'cruiser', 2, 0, 8, null)],
    queue: [
      { shipId: 'A_cruiser_1', initiative: 18, display: 'own', isCurrentlyActivating: true },
      { shipId: 'A_cruiser_2', initiative: 18, display: 'own', isCurrentlyActivating: false },
    ],
    activatingShipId: 'A_cruiser_1', result: { kind: 'ongoing' }, visibleTiles: [],
  };
  check('killNow cruiser target ×1.25',
    killNowValue(v, 'A_cruiser_1', tile, 3, new Set(['A_cruiser_2']), new Set(['B_cruiser_1'])), 2 * 1.25);
}

// Case 9: REGRESSION GUARD for the "refuses to finish a kill" bug. An attack
// that sinks an enemy must credit damageDealt + kills — a sunk enemy is removed
// from resulting.ships and must NOT be mistaken for "left line of sight."
{
  const { buildFirstMap } = require('./map');
  const { activatingShip, getLegalActions } = require('./engine');
  const { project } = require('./bots/projection');
  const { buildPlayerView } = require('./visibility');
  const { scoreBreakdown } = require('./bots/evaluatorHeuristic');
  const m = buildFirstMap();
  const st: any = {
    map: m, round: 10,
    ships: [
      { id: 'B_battleship_1', owner: 'B', shipClass: 'battleship', hp: 12, coord: { q: 0, r: 0 }, mp: 2 },
      { id: 'A_cruiser_3', owner: 'A', shipClass: 'cruiser', hp: 2, coord: { q: 2, r: 0 }, mp: 3 },
    ],
    queue: ['B_battleship_1', 'A_cruiser_3'], queueIndex: 0,
    firstMoveFlag: 'B', result: { kind: 'ongoing' }, breadcrumbs: { A: {}, B: {} },
  };
  const acting = activatingShip(st);
  const v = buildPlayerView(st, 'B', 'limited');
  const prevHp: Record<string, number> = {};
  for (const e of v.enemies) if (e.coord && e.hp !== null) prevHp[e.shipId] = e.hp;
  const ctx = { player: 'B', actingShipId: acting.id, info: 'limited', prevEnemyHpById: prevHp };
  const atk = getLegalActions(st).find((a: any) => a.type === 'attack');
  const resulting = project(st, atk);
  const bd = scoreBreakdown(resulting, ctx);
  // battleship dmg weight 12 × 2 HP = 24 damage credit; kills weight 5 × 1 = 5.
  const ok = bd.damageDealt === 24 && bd.kills === 5;
  console.log(`${ok ? 'PASS' : 'FAIL'} kill is credited (not seen as LOS loss): damageDealt=${bd.damageDealt}, kills=${bd.kills}`);
  if (ok) pass++; else fail++;
}

console.log(`\n${pass} passed, ${fail} failed.`);
if (fail > 0) process.exit(1);