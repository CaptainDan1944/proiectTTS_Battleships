// ============================================================
// Halsey — Limited + Heuristic (the benchmark bot)
// ============================================================
// Also houses the shared "score every candidate, pick the best" driver that
// all four heuristic/learned bots use. Only the evaluator (and the bot's
// information level) varies between them.

import {
  GameState, PlayerView, Action, IBotStrategy, BotProfile, BOT_PROFILES,
  InformationLevel,
} from '../types';
import { getLegalActions, activatingShip } from '../engine';
import { project } from './projection';
import { heuristicScore, ScoreContext } from './evaluatorHeuristic';
import { buildPlayerView } from '../visibility';

// A scorer maps (resultingState, context) -> number. Heuristic & learned
// evaluators both fit this shape.
export type Scorer = (resulting: GameState, ctx: ScoreContext) => number;

// Per-bot RNG type. Same shape as the engine's RNG (Mulberry32) so we can
// seed deterministically when reproducibility matters and fall back to
// Math.random when it doesn't.
export type Rng = () => number;
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Random tiebreak settings. Eligibility is "any action within EPSILON of the
// best, up to MAX_OPTIONS total." Picks uniformly. The absolute-margin form
// (rather than 80%-of-best) handles negative/near-zero best-scores cleanly:
// in those cases the percentage math is undefined or perverse, the margin
// just adds 1.0 either way. Attacks score 8-60 points above alternatives so
// they're never tied with anything; the margin only kicks in on shuffle-ties.
const TIEBREAK_EPSILON = 1.0;
const TIEBREAK_MAX_OPTIONS = 5;

// The shared decision driver: generate legal actions, project each through the
// real engine on a clone, score the resulting state, return one of the best
// actions chosen by random tiebreak. 'end' scores as flat 0; any positive-
// scoring move beats it.
export function decideWithScorer(
  state: GameState,
  info: InformationLevel,
  scorer: Scorer,
  rng: Rng = Math.random,
): Action {
  const ship = activatingShip(state);
  if (!ship) return { type: 'end' };
  const player = ship.owner;

  const beforeView = buildPlayerView(state, player, info);
  const prevEnemyHpById: Record<string, number> = {};
  for (const e of beforeView.enemies) {
    if (e.coord !== null && e.hp !== null) prevEnemyHpById[e.shipId] = e.hp;
  }
  const ctxBase: ScoreContext = {
    player,
    actingShipId: ship.id,
    info,
    prevEnemyHpById,
  };

  // Score every non-end action. Track (action, score) pairs.
  const scored: Array<{ action: Action; score: number }> = [];
  for (const action of getLegalActions(state)) {
    if (action.type === 'end') continue;
    const resulting = project(state, action);
    if (!resulting) continue;
    scored.push({ action, score: scorer(resulting, ctxBase) });
  }

  // Find the best non-end score. If nothing beats 0, end the activation.
  if (scored.length === 0) return { type: 'end' };
  scored.sort((a, b) => b.score - a.score);
  const bestScore = scored[0].score;
  if (bestScore <= 0) return { type: 'end' };

  // Eligibility: within EPSILON of best, capped at MAX_OPTIONS. Pick uniformly.
  // For clearly-decisive actions (attacks scoring +20/+60 above alternatives)
  // only one option falls within the margin, so this is deterministic. For
  // tied or near-tied shuffles, the pool grows and randomness breaks the loop.
  const eligible = scored
    .filter(s => bestScore - s.score <= TIEBREAK_EPSILON)
    .slice(0, TIEBREAK_MAX_OPTIONS);
  const pick = eligible[Math.floor(rng() * eligible.length)];
  return pick.action;
}

// ------------------------------------------------------------
// Halsey & Nimitz (same scorer, different information level)
// ------------------------------------------------------------
// Each bot instance owns an RNG. The constructor accepts an optional seed so
// the match driver can produce reproducible games when wanted; without a seed
// it falls back to Math.random for fresh runs in the UI.

export class HalseyBot implements IBotStrategy {
  readonly profile: BotProfile = BOT_PROFILES.Halsey;
  private rng: Rng;
  constructor(seed?: number) { this.rng = seed === undefined ? Math.random : mulberry32(seed); }
  decide(state: GameState): Action {
    return decideWithScorer(state, this.profile.information, heuristicScore, this.rng);
  }
}

export class NimitzBot implements IBotStrategy {
  readonly profile: BotProfile = BOT_PROFILES.Nimitz;
  private rng: Rng;
  constructor(seed?: number) { this.rng = seed === undefined ? Math.random : mulberry32(seed); }
  decide(state: GameState): Action {
    return decideWithScorer(state, this.profile.information, heuristicScore, this.rng);
  }
}

// ------------------------------------------------------------
// Random — the sanity-check baseline opponent
// ------------------------------------------------------------
// Not a strategy: it shoots when it can (80% of the time), otherwise moves
// (70%), otherwise ends. It plays no concentration, no caution — it just keeps
// firing. Useful as a floor and, perversely, a hard opponent precisely because
// it never declines a shot. Mirrors the policy used in the smoke harness so the
// in-app Random matches the offline measurements.
export class RandomBot implements IBotStrategy {
  readonly profile: BotProfile = BOT_PROFILES.Random;
  private rng: Rng;
  constructor(seed?: number) { this.rng = seed === undefined ? Math.random : mulberry32(seed); }
  decide(state: GameState): Action {
    const legal = getLegalActions(state);
    const attacks = legal.filter(a => a.type === 'attack');
    if (attacks.length && this.rng() < 0.8) return attacks[Math.floor(this.rng() * attacks.length)];
    const moves = legal.filter(a => a.type === 'move');
    if (moves.length && this.rng() < 0.7) return moves[Math.floor(this.rng() * moves.length)];
    return { type: 'end' };
  }
}