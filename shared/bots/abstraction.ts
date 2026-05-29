// ============================================================
// State abstraction (bot-design §4)
// ============================================================
// Maps a concrete situation to a coarse ShipSituation bucket so the learned
// table generalizes (poker-style abstraction). Computed from a PlayerView, so
// it naturally respects the information axis: a limited view counts only
// spotted+breadcrumbed enemies; an omniscient view counts everything (its
// enemies are all 'live').

import {
  PlayerView, ShipSituation, SituationKey, ShipClass, HpBucket,
  DistanceBucket, HpAdvantage, GamePhase, SHIP_STATS, EnemyView,
  Action, ActionKind, GameState, PlayerId, InformationLevel,
} from '../types';
import { hexDistance } from '../hex';
import { MAX_ROUNDS } from '../engine';
import { buildPlayerView } from '../visibility';

function hpBucketOf(hp: number, maxHp: number): HpBucket {
  const frac = hp / maxHp;
  if (frac > 0.66) return 'full';
  if (frac > 0.33) return 'wounded';
  return 'critical';
}

function distanceBucketOf(d: number): DistanceBucket {
  if (d <= 1) return 'adjacent';
  if (d <= 3) return 'near';
  if (d <= 6) return 'mid';
  return 'far';
}

function phaseOf(round: number): GamePhase {
  if (round <= MAX_ROUNDS / 3) return 'early';
  if (round <= (2 * MAX_ROUNDS) / 3) return 'mid';
  return 'late';
}

// Enemies whose position is known to the viewer (live or breadcrumbed).
function knownEnemies(view: PlayerView): EnemyView[] {
  return view.enemies.filter(e => e.coord !== null);
}

export function computeSituation(view: PlayerView, shipId: string): ShipSituation {
  const ship = view.ownShips.find(s => s.id === shipId);
  if (!ship) throw new Error(`computeSituation: ship ${shipId} not in own ships`);

  const stats = SHIP_STATS[ship.shipClass];
  const known = knownEnemies(view);

  // Nearest known enemy + its class.
  let nearestDist = Infinity;
  let nearestClass: ShipClass | 'unknown' = 'unknown';
  for (const e of known) {
    const d = hexDistance(ship.coord, e.coord!);
    if (d < nearestDist) {
      nearestDist = d;
      nearestClass = e.shipClass ?? 'unknown';
    }
  }

  // Enemies currently in this ship's attack range (known positions only).
  let inRange = 0;
  for (const e of known) {
    if (hexDistance(ship.coord, e.coord!) <= stats.attackRange) inRange++;
  }
  const enemiesInAttackRange = Math.min(inRange, 3) as 0 | 1 | 2 | 3;

  // Ally HP advantage: own fleet total vs known-enemy total. With fog this is
  // an estimate (unknown enemies excluded), which is realistic.
  const ownHp = view.ownShips.reduce((s, sh) => s + sh.hp, 0);
  const enemyHp = known.reduce((s, e) => s + (e.hp ?? 0), 0);
  let allyHpAdvantage: HpAdvantage = 'even';
  if (enemyHp > 0 || ownHp > 0) {
    const ratio = ownHp / Math.max(1, ownHp + enemyHp);
    allyHpAdvantage = ratio > 0.55 ? 'ahead' : ratio < 0.45 ? 'behind' : 'even';
  }

  return {
    shipClass: ship.shipClass,
    hpBucket: hpBucketOf(ship.hp, stats.maxHp),
    enemiesInAttackRange,
    nearestEnemyDistance: nearestDist === Infinity ? 'far' : distanceBucketOf(nearestDist),
    nearestEnemyClass: nearestClass,
    allyHpAdvantage,
    phase: phaseOf(view.round),
  };
}

export function situationKey(s: ShipSituation): SituationKey {
  return [
    s.shipClass,
    s.hpBucket,
    s.enemiesInAttackRange,
    s.nearestEnemyDistance,
    s.nearestEnemyClass,
    s.allyHpAdvantage,
    s.phase,
  ].join('|');
}

// ------------------------------------------------------------
// Action abstraction (value-of-action learning)
// ------------------------------------------------------------
// Classify a concrete action into a coarse ActionKind so the learned table
// generalizes. Attacks are 'attack'. Moves are judged by how they change the
// acting ship's distance to its nearest KNOWN enemy (from the bot's own view,
// so it respects the information axis): closer = 'advance', farther = 'retreat',
// same = 'reposition'. An 'end' with no move is also 'reposition' (holding).
//
// `view` is the acting player's view BEFORE the action; `actingShipId` is the
// ship taking it.
export function classifyAction(
  view: PlayerView, actingShipId: string, action: Action,
): ActionKind {
  if (action.type === 'attack') return 'attack';
  if (action.type === 'end') return 'reposition';

  const ship = view.ownShips.find(s => s.id === actingShipId);
  if (!ship) return 'reposition';

  const known = knownEnemies(view);
  if (known.length === 0) {
    // No known enemy to advance toward/retreat from: any move is repositioning.
    return 'reposition';
  }

  const nearest = known.reduce((best, e) =>
    hexDistance(ship.coord, e.coord!) < hexDistance(ship.coord, best.coord!) ? e : best);
  const before = hexDistance(ship.coord, nearest.coord!);
  const after = hexDistance(action.to, nearest.coord!);

  if (after < before) return 'advance';
  if (after > before) return 'retreat';
  return 'reposition';
}

// Convenience: classify an action straight from authoritative state, building
// the actor's view at the given information level. Used by the training harness.
export function classifyActionFromState(
  state: GameState, player: PlayerId, actingShipId: string,
  action: Action, info: InformationLevel,
): ActionKind {
  const view = buildPlayerView(state, player, info);
  return classifyAction(view, actingShipId, action);
}