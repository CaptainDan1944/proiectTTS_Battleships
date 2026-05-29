// ============================================================
// Yamamoto — Limited + Learned (value-of-action)
// ============================================================
// Yamamoto uses a knowledge base learned during training: for each situation
// bucket, the historical average outcome of each ACTION KIND (attack / advance
// / retreat / reposition). At decision time it:
//
//   1. Generates the same candidate actions Halsey would.
//   2. Computes its current situation bucket (its own view => respects fog).
//   3. For each candidate, classifies it into an ActionKind and looks up that
//      kind's learned value in the current bucket.
//   4. CONFIDENCE GATE: if the kind has been seen >= CONFIDENCE_THRESHOLD times,
//      score the candidate by the learned value; otherwise fall back to the
//      heuristic score. Among candidates of the chosen best kind, the heuristic
//      breaks ties (so it doesn't move randomly within a kind).
//
// The gate means Yamamoto STARTS as Halsey (empty table => all fallback) and
// BECOMES itself as training fills buckets — a clean learning curve for the
// writeup. Dönitz will be the same class with an omniscient profile + its own
// table.

import {
  GameState, Action, IBotStrategy, BotProfile, BOT_PROFILES,
  LearnedActionTable, ActionKind,
} from '../types';
import { getLegalActions, activatingShip } from '../engine';
import { project } from './projection';
import { heuristicScore, ScoreContext } from './evaluatorHeuristic';
import { buildPlayerView } from '../visibility';
import { computeSituation, situationKey, classifyAction } from './abstraction';
import { Rng, mulberry32 } from './halsey';

// Minimum training visits to a (situation, actionKind) before we trust its
// learned value over the heuristic. Below this, fall back to the heuristic.
export const CONFIDENCE_THRESHOLD = 25;

// How strongly a learned value biases the heuristic score. The heuristic score
// is kept in full (preserving Halsey's tactical judgment); the learned value
// (in [-1,1]) is added as a bias scaled by this weight. Tuned so a strong
// learned preference can override the heuristic, but flat/near-tied learned
// values leave Halsey's judgment in control. (Earlier the learned term used a
// x100 multiplier that drowned out the heuristic, making Yamamoto pick almost
// randomly among flat learned values and lose to Halsey.)
export const LEARNED_BIAS = 8;

// Decide using a learned table + heuristic fallback, at a given information
// level. Factored out so Yamamoto (limited) and Dönitz (omniscient) share it.
// Optional counters the caller can pass to learn how often the KB actually
// fired (a learned value beat the confidence bar AND drove the final choice)
// vs. fell back to the heuristic. Lets the smoke test report learned-usage %.
export interface LearnedUsageStats { decisions: number; learnedChoices: number; }

export function decideWithLearnedTable(
  state: GameState,
  info: BotProfile['information'],
  table: LearnedActionTable,
  rng: Rng,
  stats?: LearnedUsageStats,
): Action {
  const ship = activatingShip(state);
  if (!ship) return { type: 'end' };
  const player = ship.owner;

  const beforeView = buildPlayerView(state, player, info);
  const prevEnemyHpById: Record<string, number> = {};
  for (const e of beforeView.enemies) {
    if (e.coord !== null && e.hp !== null) prevEnemyHpById[e.shipId] = e.hp;
  }
  const ctx: ScoreContext = { player, actingShipId: ship.id, info, prevEnemyHpById };

  // Current situation bucket + its learned per-action-kind values (may be empty).
  const sit = computeSituation(beforeView, ship.id);
  const key = situationKey(sit);
  const learned = table[key] ?? {};

  // Score every non-end candidate. A candidate's score is the learned value of
  // its action kind (if confident) else the heuristic score of its result.
  const scored: Array<{ action: Action; score: number; learnedUsed: boolean }> = [];
  for (const action of getLegalActions(state)) {
    if (action.type === 'end') continue;
    const resulting = project(state, action);
    if (!resulting) continue;

    const kind: ActionKind = classifyAction(beforeView, ship.id, action);
    const lv = learned[kind];
    const heur = heuristicScore(resulting, ctx);
    if (lv && lv.count >= CONFIDENCE_THRESHOLD) {
      // Keep the full heuristic (Halsey's judgment) and ADD the learned value
      // as a bias. A strong learned preference shifts the choice; flat learned
      // values leave the heuristic in control.
      scored.push({ action, score: heur + lv.avgOutcome * LEARNED_BIAS, learnedUsed: true });
    } else {
      scored.push({ action, score: heur, learnedUsed: false });
    }
  }

  if (scored.length === 0) return { type: 'end' };
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];

  // If the best option scores <= 0 AND it's a heuristic-driven choice, end the
  // activation (same convention as Halsey). Learned-driven choices can be
  // negative-valued (a bucket where everything historically lost) yet still be
  // the least-bad legal action, so we don't gate those on > 0.
  if (!best.learnedUsed && best.score <= 0) return { type: 'end' };

  // Small epsilon tiebreak among near-best, like Halsey, for variety.
  const EPS = best.learnedUsed ? 0.5 : 1.0;
  const eligible = scored.filter(s => best.score - s.score <= EPS).slice(0, 5);
  const chosen = eligible[Math.floor(rng() * eligible.length)];
  if (stats) {
    stats.decisions++;
    if (chosen.learnedUsed) stats.learnedChoices++;
  }
  return chosen.action;
}

export class YamamotoBot implements IBotStrategy {
  readonly profile: BotProfile = BOT_PROFILES.Yamamoto;
  readonly stats: LearnedUsageStats = { decisions: 0, learnedChoices: 0 };
  private rng: Rng;
  private table: LearnedActionTable;
  constructor(table: LearnedActionTable, seed?: number) {
    this.table = table;
    this.rng = seed === undefined ? Math.random : mulberry32(seed);
  }
  decide(state: GameState): Action {
    return decideWithLearnedTable(state, this.profile.information, this.table, this.rng, this.stats);
  }
}

// Dönitz — same learned policy, omniscient view source. Built here so the two
// learned bots share one implementation; only the profile (information level)
// and the trained table differ.
export class DonitzBot implements IBotStrategy {
  readonly profile: BotProfile = BOT_PROFILES.Donitz;
  readonly stats: LearnedUsageStats = { decisions: 0, learnedChoices: 0 };
  private rng: Rng;
  private table: LearnedActionTable;
  constructor(table: LearnedActionTable, seed?: number) {
    this.table = table;
    this.rng = seed === undefined ? Math.random : mulberry32(seed);
  }
  decide(state: GameState): Action {
    return decideWithLearnedTable(state, this.profile.information, this.table, this.rng, this.stats);
  }
}