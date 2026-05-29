// ============================================================
// Heuristic evaluator (bot-design §2)
// ============================================================
// Scores a RESULTING state from the acting ship's perspective, combining the
// seven hand-tuned features. Shared by Halsey & Nimitz directly, and used as
// the confidence-gated fallback by Yamamoto & Dönitz.
//
// The evaluator works from the acting player's PlayerView of the resulting
// state, so a limited bot scores using only spotted+breadcrumbed enemies and
// an omniscient bot scores using all of them — the information axis again
// flows through the view, not the evaluator.

import {
  GameState, PlayerView, PlayerId, Action, EnemyView, ShipClass, SHIP_STATS,
  InformationLevel, HexCoord,
} from '../types';
import { hexDistance, hexNeighbors, hexId } from '../hex';
import { buildPlayerView } from '../visibility';
import { isEnemySpotted } from '../visibility';
import { computeThreatMap, threatAt, computeScoutMap, scoutValueAt, killNowValue, killSetupValue, computeLatentDangerMap } from '../threatMap';

// Class-specific weights (bot-design §2.2, refined after threat-map switch).
// Three doctrines:
//   DESTROYER — bold scout when nothing threatens, sharp retreat once
//     something does. Achieved by switching the danger weight based on
//     whether the ship's CURRENT tile has any threat. Low base danger (so
//     poking into fog is free), high penalty per damage point once a threat
//     resolves so the next decision pulls back to safety.
//   CRUISER — balanced engager. Moderate everything; uses range 2 + MP 3 to
//     dance at the edge of fire.
//   BATTLESHIP — slow heavy. Heavy reward for attacking; very small danger
//     coefficient because its HP cushion lets it absorb a hit or two; very
//     low view-extension because moving costs an attack. Closure stronger
//     than for destroyers because once a battleship moves, it had better be
//     moving INTO the fight.
//
// All weights are per ship-class. Tiles' damage values feed in as-is; the
// per-class coefficients translate damage units into action utility.

export type ClassWeights = {
  damageDealt: number;
  kills: number;
  viewExtension: number;
  tileDangerSafe: number;     // applied to threat when this ship is NOT under threat now
  tileDangerThreatened: number; // applied to threat when this ship IS under threat now
  nextTurnSetup: number;
  closure: number;
  killNow: number;            // this-round concentrated fire to kill a spotted target
  killSetup: number;          // next-round positional killzone pull
  spotAcquire: number;        // reward for spotting a known enemy to unlock fleet fire
  centerControl: number;      // gentle pull toward the versatile board center
};

export const WEIGHTS_BY_CLASS: Record<ShipClass, ClassWeights> = {
  destroyer: {
    damageDealt: 8,        // weak attacks; less drive to use them
    kills: 5,
    viewExtension: 0.8,    // STRONG scouting drive (multiplies scout-map sum ~0-15)
    tileDangerSafe: -0.05, // approach mode: almost ignore danger while scouting
    tileDangerThreatened: -1.2, // withdrawal mode: leave once a threat resolves
    nextTurnSetup: 1,
    closure: 3,            // reduced — scouting outward matters more than closing
    killNow: 0.3,          // destroyers (1 dmg) rarely the deciding shooter
    killSetup: 0.15,       // and shouldn't anchor killzones — they scout
    spotAcquire: 1.2,      // destroyers EXIST to feed targets to the guns
    centerControl: 1.0,    // mobile scouts should hold the versatile middle
  },
  cruiser: {
    damageDealt: 10,
    kills: 5,
    viewExtension: 0.4,    // moderate scout drive — some cruisers drift forward to look
    tileDangerSafe: -0.3,
    tileDangerThreatened: -2.0, // was -1.2: sweep showed cruisers too willing to sit in danger (vsDefault 47->75, vsNimitz 27->62)
    nextTurnSetup: 3,
    closure: 3,            // was 6: let the kill features pull into range, not raw closure
    killNow: 2.0,          // cruisers are fire concentrators — chase the kill
    killSetup: 1.0,        // and pre-position into killzones
    spotAcquire: 0.5,      // will spot opportunistically, but prefers to shoot
    centerControl: 0.7,    // hold central ground between engagements
  },
  battleship: {
    damageDealt: 12,       // primary purpose: dish out damage
    kills: 5,
    viewExtension: 0.1,    // barely scouts — moving costs an attack
    tileDangerSafe: -0.15,
    tileDangerThreatened: -0.8, // was -0.3: heavies hold back unless a kill is on
    nextTurnSetup: 4,
    closure: 7,            // was 3.5: sweep showed heavies too passive (vsDefault 47->62, vsNimitz 27->47); raised to push into firing position
    killNow: 2.5,          // heaviest gun — most able to cross the kill threshold
    killSetup: 1.2,        // strongest killzone anchor
    spotAcquire: 0.1,      // a battleship spotting for itself is a waste of its guns
    centerControl: 0.4,    // slow; values firing position over central real estate
  },
};

// Back-compat alias for any code still reading WEIGHTS.
export const WEIGHTS = WEIGHTS_BY_CLASS.cruiser;

// Map center, for the "go look for trouble" closure fallback.
const CENTER: HexCoord = { q: 0, r: 0 };

function known(view: PlayerView): EnemyView[] {
  return view.enemies.filter(e => e.coord !== null);
}

// New-tile view-extension value for a ship sitting at `from`, summed over the
// tiles it would newly bring into view, each discounted by respot recency.
// We approximate "new tiles" as those within view range of `from`; the
// recency discount uses round distance via breadcrumb-style reasoning. Since
// the engine doesn't track per-tile last-seen, we use a simpler proxy: tiles
// near known enemies are worth less to re-scan (we already see contacts),
// empty unknown directions are worth more. This keeps the feature cheap while
// preserving the "scout toward the unknown" intent.
// Would the acting ship be able to attack any known enemy NEXT activation from
// `tile` (i.e. an enemy within attack range now, so a strike is set up)?
function nextTurnSetup(view: PlayerView, tile: HexCoord, shipClass: ShipClass): number {
  const range = SHIP_STATS[shipClass].attackRange;
  for (const e of known(view)) {
    if (hexDistance(tile, e.coord!) <= range) return 1;
  }
  return 0;
}

// Closure: pull toward nearest known enemy; toward center if no contacts.
// Returns a value that INCREASES as the ship gets closer (so it's added).
function closure(view: PlayerView, tile: HexCoord): number {
  const contacts = known(view);
  const target = contacts.length > 0
    ? contacts.reduce((best, e) =>
        hexDistance(tile, e.coord!) < hexDistance(tile, best.coord!) ? e : best
      ).coord!
    : CENTER;
  const d = hexDistance(tile, target);
  // Closer = higher. Normalize against board diameter (~2*radius).
  const diameter = 2 * view.map.radius;
  return (diameter - d) / diameter;
}

// Center control: reward proximity to the board center. The middle is a
// versatile position from which a ship can answer threats in any direction, so
// (especially before contact) ships should drift toward it rather than idling
// at spawn. Unlike closure's enemy-seeking pull (which for an omniscient bot
// always targets the nearest enemy and so never points to center), this is an
// unconditional, gentle centripetal gradient. Weighted small so it shapes
// early-game positioning without ever overriding combat decisions. Returns a
// value in [0,1] that INCREASES toward the center.
function centerControl(view: PlayerView, tile: HexCoord): number {
  const d = hexDistance(tile, CENTER);
  const radius = view.map.radius;
  return Math.max(0, (radius - d) / radius);
}

// ------------------------------------------------------------
// The evaluator
// ------------------------------------------------------------
// Scores the resulting state for `player`, attributing the scored ship as the
// one that just acted (`actingShipId`). `info` selects the view the bot is
// entitled to (limited/omniscient).

export interface ScoreContext {
  player: PlayerId;
  actingShipId: string;
  info: InformationLevel;
  // Snapshot facts from BEFORE the action, to compute deltas. Keyed by id so
  // we can compare HP/presence of THE SAME enemies before vs after — and
  // ignore enemies that newly entered or newly left line of sight. Without
  // this, breaking LOS on an enemy looks like dealing that enemy's full HP in
  // damage, which produced false +70/+120 scores in early logs.
  prevEnemyHpById: Record<string, number>;
}

export interface ScoreBreakdown {
  damageDealt: number;
  kills: number;
  viewExtension: number;
  tileDanger: number;
  nextTurnSetup: number;
  closure: number;
  killNow: number;
  killSetup: number;
  spotAcquire: number;
  centerControl: number;
  total: number;
}

export function heuristicScore(
  resulting: GameState, ctx: ScoreContext
): number {
  return scoreBreakdown(resulting, ctx).total;
}

// Same computation as heuristicScore, but returns each WEIGHTED term so we can
// see which feature drove a decision. Used by diagnostics; heuristicScore just
// reads .total.
export function scoreBreakdown(
  resulting: GameState, ctx: ScoreContext
): ScoreBreakdown {
  const zero: ScoreBreakdown = {
    damageDealt: 0, kills: 0, viewExtension: 0, tileDanger: 0,
    nextTurnSetup: 0, closure: 0, killNow: 0, killSetup: 0, spotAcquire: 0, centerControl: 0, total: -1000,
  };
  const view = buildPlayerView(resulting, ctx.player, ctx.info);

  // The acting ship may have moved or (if it died — impossible as the actor)
  // still be present. Find it; if it sank somehow, heavily penalize.
  const ship = view.ownShips.find(s => s.id === ctx.actingShipId);
  if (!ship) return zero;

  // Damage dealt and kills are computed over enemies known before the action.
  // A subtlety: when an enemy is SUNK, the engine removes it from the ship list
  // entirely, so it also vanishes from `view.enemies` — which looks identical to
  // an enemy that merely left line of sight. We must distinguish them, or a kill
  // gets scored as "enemy disappeared → skip," erasing the entire kill reward
  // (this was the "refuses to finish off a low-HP ship" bug). The authoritative
  // resulting.ships list is the discriminator: absent from it = actually sunk;
  // present in it but not in our view = just out of sight (skip honestly).
  const aliveIds = new Set(resulting.ships.map(s => s.id));
  let damageDealt = 0;
  let kills = 0;
  for (const id of Object.keys(ctx.prevEnemyHpById)) {
    const prev = ctx.prevEnemyHpById[id];
    if (!aliveIds.has(id)) {
      // Sunk. The acting ship can only have sunk an enemy it had spotted (you
      // can't fire on an unspotted target), so crediting this kill stays within
      // honest information.
      kills += 1;
      damageDealt += prev;
      continue;
    }
    const afterEnemy = view.enemies.find(e => e.shipId === id);
    if (!afterEnemy || afterEnemy.coord === null) continue; // alive but out of LOS now → skip
    const curHp = afterEnemy.hp ?? prev;
    if (curHp < prev) {
      damageDealt += prev - curHp;
    }
  }

  const tile = ship.coord;
  const threatMap = computeThreatMap(view);
  // Danger = known-enemy threat at this tile PLUS latent fog danger (an
  // unspotted tile carries a "can't see here" penalty, so ships don't treat fog
  // as safe sea). Both flow through the same danger weight and HP-scaling below.
  const latentMap = computeLatentDangerMap(view);
  const danger = threatAt(threatMap, tile) + (latentMap.get(hexId(tile)) ?? 0);

  // Scouting value: how much valuable-to-reveal area this tile gives vision
  // over. Replaces the old centroid-relative metric with a real fog-aware
  // scout map (frontier + deep fog + stale-contact re-scouting).
  //
  // For an OMNISCIENT bot this is meaningless — there is no fog to reveal, so
  // the scout map is a near-flat positive constant on every tile, which would
  // otherwise swamp the real drivers (its destroyers would "scout" aimlessly).
  // Zero it out so an omniscient bot's destroyers are driven by spot-acquisition
  // (getting real vision on a target so the guns can fire) instead. This keeps
  // the information axis honest: revealing the unknown is a limited-bot concern.
  const scoutMap = computeScoutMap(view);
  const viewRange = SHIP_STATS[ship.shipClass].viewRange;
  const viewVal = ctx.info === 'omniscient' ? 0 : scoutValueAt(scoutMap, tile, viewRange);

  const setup = nextTurnSetup(view, tile, ship.shipClass);
  const close = closure(view, tile);
  const center = centerControl(view, tile);

  // Fire-concentration (killzone) coverage. Replaces the old raw-coverage
  // feature with two target-weighted features:
  //   killNow   — this-round fire that can kill a spotted target, counting only
  //               allies still to act this round (initiative-aware).
  //   killSetup — next-round positional pull toward killzones (full-MP reach,
  //               spotted + fresh breadcrumbs).
  // Both saturate at 1.25× each target's HP, so the fleet brings just enough
  // fire to kill and then spreads to other targets.
  //
  // "Still to act this round" = ally ships at a queue position at or after the
  // current activating index (the resulting state's queue is already advanced
  // past the acting ship). Sunk ships are absent from ownShips, so they drop
  // out naturally.
  const activatingIdx = view.queue.findIndex(q => q.isCurrentlyActivating);
  const stillToActAllyIds = new Set<string>();
  if (activatingIdx >= 0) {
    for (let i = activatingIdx; i < view.queue.length; i++) {
      const qid = view.queue[i].shipId;
      if (qid === ctx.actingShipId) continue;
      if (view.ownShips.some(s => s.id === qid)) stillToActAllyIds.add(qid);
    }
  }

  // Real-spotting set: which enemies the fleet ACTUALLY has vision on in the
  // resulting state (engine's true-vision gate, ignoring information level). For
  // a limited bot this equals its live-enemy set, so the kill features are
  // unchanged. For an omniscient bot it's the subset it can legally fire on —
  // so killNow won't credit shots on enemies it merely "knows" about, and the
  // spotting-acquisition feature below rewards earning those spots.
  const reallySpotted = new Set<string>();
  for (const enemy of resulting.ships) {
    if (enemy.owner === ctx.player) continue;
    if (isEnemySpotted(resulting, ctx.player, enemy)) reallySpotted.add(enemy.id);
  }

  const killNow = killNowValue(view, ctx.actingShipId, tile, ship.mp, stillToActAllyIds, reallySpotted);
  const killSetup = killSetupValue(view, ctx.actingShipId, tile, reallySpotted);

  // Spotting-acquisition (OMNISCIENT bots only). A limited bot already gets its
  // spotting drive from the fog-aware scout map (viewExtension); layering a
  // second spotting feature on top regressed Halsey's tuned behavior. An
  // omniscient bot has no fog, so its scout map is dead (zeroed above) — this
  // feature is its ONLY incentive to push destroyers forward and get real vision
  // on a target so the guns can fire. So we only apply it when omniscient.
  //
  // Reward = how much fleet fire the spot unlocks (next-round reach), capped at
  // the target's kill value, scaled by class. Doctrine: it's worthless to spot
  // what nobody can engage, so zero fleet fire → zero reward.
  let spotAcq = 0;
  if (ctx.info === 'omniscient') {
   for (const e of view.enemies) {
    if (e.coord === null || e.hp === null || e.shipClass === null) continue;
    if (!reallySpotted.has(e.shipId)) continue;          // not spotted in resulting state
    // Only reward spots the ACTING ship is responsible for: it must itself have
    // vision on the target (otherwise an ally already had it — no credit).
    const actingShip = resulting.ships.find(s => s.id === ctx.actingShipId);
    if (!actingShip) continue;
    if (hexDistance(actingShip.coord, e.coord) > SHIP_STATS[actingShip.shipClass].viewRange) continue;
    // Was it already spotted by SOMEONE ELSE before this ship moved here? If an
    // ally also sees it, this ship's spot is redundant — skip to avoid double pay.
    const otherSpotter = resulting.ships.some(s =>
      s.owner === ctx.player && s.id !== ctx.actingShipId &&
      hexDistance(s.coord, e.coord!) <= SHIP_STATS[s.shipClass].viewRange);
    if (otherSpotter) continue;
    // Fleet fire this spot unlocks NEXT ROUND. Spotting is inherently a turn
    // ahead of the fire it enables: a scout reveals a target now so the guns can
    // move up and fire next round. So we measure allies at their full-MP reach
    // (one round of repositioning), not their current leftover MP — otherwise
    // the reward almost never fires, because a destroyer forward enough to spot
    // is usually ahead of allies' immediate fire range. Allies just outside even
    // full-MP reach get graduated partial credit, so the feature pulls the scout
    // toward spots near the fleet's engagement envelope rather than only at the
    // exact threshold.
    let fleetFire = 0;
    for (const ally of resulting.ships) {
      if (ally.owner !== ctx.player || ally.id === ctx.actingShipId) continue;
      const fullReach = SHIP_STATS[ally.shipClass].attackRange + Math.max(0, SHIP_STATS[ally.shipClass].movement - 2);
      const d = hexDistance(ally.coord, e.coord);
      if (d <= fullReach) {
        fleetFire += SHIP_STATS[ally.shipClass].damage;
      } else if (d <= fullReach + 2) {
        // Just outside next-round reach: partial credit, fading with distance.
        fleetFire += SHIP_STATS[ally.shipClass].damage * (1 - (d - fullReach) / 3);
      }
    }
    // Cap the value at what's needed to kill (no point spotting for overkill),
    // scaled by target class. Zero fleet fire → zero reward (worthless spot).
    const useful = Math.min(fleetFire, 1.25 * e.hp);
    spotAcq += useful * (SHIP_STATS[e.shipClass].damage / 2) * 0.4;
   }
  }

  const w = WEIGHTS_BY_CLASS[ship.shipClass];
  // Destroyers in particular flip from "approach mode" to "withdrawal mode"
  // here: if a threat exists at the current resulting tile, the higher
  // tileDangerThreatened coefficient kicks in, which reads as "leave NOW."
  // For cruisers/battleships the two weights are similar by design.
  const baseDangerWeight = danger > 0 ? w.tileDangerThreatened : w.tileDangerSafe;
  // HP-scale the danger: a wounded ship weights exposure more heavily (a near-
  // dead ship roughly doubles it), so it declines to hold an exposed killzone
  // tile that a healthy ship would hold for the shot.
  const stats = SHIP_STATS[ship.shipClass];
  const hpFraction = Math.max(0, Math.min(1, ship.hp / stats.maxHp));
  let dangerWeight = baseDangerWeight * (1 + (1 - hpFraction));

  // Doomed-ship exemption. The danger term means "you'll take damage if you
  // stay here." But a ship already taking LETHAL incoming fire — real threat at
  // its resulting tile meets or exceeds its current HP — is going to die next
  // round no matter what it does. For such a ship, avoiding danger isn't an
  // available outcome, so danger should not veto an action that DEALS DAMAGE:
  // firing from a doomed position is free damage with nothing more to lose.
  // (Without this, a cornered low-HP ship freezes — every attack scores net-
  // negative because HP-scaled danger swamps the damage reward — instead of
  // taking the enemy down with it.) We key off real threat-map damage only
  // (not latent fog) and off damageDealt>0 so only damaging actions are exempt;
  // a pure retreat still respects danger.
  const realThreat = threatAt(threatMap, tile);
  const doomed = realThreat >= ship.hp;
  if (doomed && damageDealt > 0) {
    dangerWeight = 0; // the shot is valued on its damage; the loss is already priced in
  }

  const tDamage = w.damageDealt * damageDealt;
  const tKills = w.kills * kills;
  const tView = w.viewExtension * viewVal;
  const tDanger = dangerWeight * danger;
  const tSetup = w.nextTurnSetup * setup;
  const tClose = w.closure * close;
  const tKillNow = w.killNow * killNow;
  const tKillSetup = w.killSetup * killSetup;
  const tSpotAcq = w.spotAcquire * spotAcq;
  const tCenter = w.centerControl * center;
  return {
    damageDealt: tDamage,
    kills: tKills,
    viewExtension: tView,
    tileDanger: tDanger,
    nextTurnSetup: tSetup,
    closure: tClose,
    killNow: tKillNow,
    killSetup: tKillSetup,
    spotAcquire: tSpotAcq,
    centerControl: tCenter,
    total: tDamage + tKills + tView + tDanger + tSetup + tClose + tKillNow + tKillSetup + tSpotAcq + tCenter,
  };
}