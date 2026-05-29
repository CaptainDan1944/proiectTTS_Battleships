// ============================================================
// Yamamoto training harness
// ============================================================
// Trains the value-of-action knowledge base by playing many matches against
// Halsey and Nimitz (both seats), recording every Yamamoto activation's
// (situationKey, actionKind), and back-propagating each match's outcome into
// the table. Writes the result as a TS module (bots/yamamoto.kb.ts) so the bot
// imports it with no runtime file I/O — works in smoke, backend, and frontend.
//
// Also measures and prints the knowledge base size (buckets, entries, JSON
// bytes) for the §6 memory-budget argument.
//
// Run locally:  cd shared && npm run train
//
// NOTE: train AFTER the heuristic weights are finalized — Yamamoto trains
// against Halsey/Nimitz and falls back to the heuristic on unseen buckets, so
// changing weights later means retraining.

import * as fs from 'fs';
import * as path from 'path';
import { buildFirstMap } from './map';
import { initGame, getLegalActions, applyAction, activatingShip } from './engine';
import {
  GameState, Action, PlayerId, LearnedActionTable, TrainingSample,
  ActionKind, InformationLevel,
} from './types';
import { HalseyBot, NimitzBot, mulberry32, Rng } from './bots/halsey';
import { project } from './bots/projection';
import { heuristicScore, ScoreContext } from './bots/evaluatorHeuristic';
import { buildPlayerView } from './visibility';
import { computeSituation, situationKey, classifyAction } from './bots/abstraction';
import { decideWithLearnedTable, CONFIDENCE_THRESHOLD } from './bots/yamamoto';

// ---- config ----
const GAMES_PER_OPPONENT = 500;   // total matches = 2 opponents x 2 seats x this = 2000
const EPSILON = 0.2;              // exploration rate during training
const OUT_KB = path.join(__dirname, 'bots', 'yamamoto.kb.ts');
const YAMAMOTO_INFO: InformationLevel = 'limited';   // Yamamoto = limited

// ---- the in-training learner ----
// Plays ε-greedy: with prob EPSILON pick a random legal action (explore),
// otherwise follow the current table+heuristic policy (exploit). Records the
// (situationKey, actionKind) of whatever it actually does.
function learnerDecide(
  state: GameState, table: LearnedActionTable, rng: Rng,
  recordInto: TrainingSample[],
): Action {
  const ship = activatingShip(state)!;
  const player = ship.owner;
  const view = buildPlayerView(state, player, YAMAMOTO_INFO);

  const legalNonEnd = getLegalActions(state).filter(a => a.type !== 'end');
  let action: Action;
  if (legalNonEnd.length === 0) {
    action = { type: 'end' };
  } else if (rng() < EPSILON) {
    action = legalNonEnd[Math.floor(rng() * legalNonEnd.length)];   // explore
  } else {
    action = decideWithLearnedTable(state, YAMAMOTO_INFO, table, rng); // exploit
  }

  // Record the bucket + kind for back-prop (only if it actually did something).
  if (action.type !== 'end') {
    const kind: ActionKind = classifyAction(view, ship.id, action);
    const key = situationKey(computeSituation(view, ship.id));
    recordInto.push({ situationKey: key, actionKind: kind, playedBy: 'Yamamoto', round: state.round, side: player });
  }
  return action;
}

// ---- back-propagation (with outcome discounting) ----
// Each sample's outcome is discounted by DISCOUNT^(finalRound - sampleRound):
// a decision in the final, decisive round gets full credit (±1); earlier
// decisions get geometrically less, because they are causally further from the
// result. This sharpens late/decisive buckets and pulls weakly-connected
// opening buckets toward neutral, addressing the credit-assignment problem
// (a plain running mean credited every decision with the full outcome, so
// opening buckets washed out to ~the win rate and learned nothing).
//
// DISCOUNT closer to 1 = credit reaches further back (openings matter more but
// noisier); closer to 0 = only the last few moves get meaningful credit.
const DISCOUNT = 0.9;

function backprop(
  table: LearnedActionTable, samples: TrainingSample[],
  outcomeBySide: Record<PlayerId, number>, finalRound: number,
): void {
  for (const s of samples) {
    const stepsFromEnd = Math.max(0, finalRound - s.round);
    const discounted = outcomeBySide[s.side] * Math.pow(DISCOUNT, stepsFromEnd);
    const bucket = (table[s.situationKey] ??= {});
    const lv = (bucket[s.actionKind] ??= { count: 0, avgOutcome: 0 });
    // running mean of the (discounted) outcomes seen for this bucket+kind
    lv.avgOutcome = (lv.avgOutcome * lv.count + discounted) / (lv.count + 1);
    lv.count += 1;
  }
}

// ---- match runner ----
type Opp = 'halsey' | 'nimitz';


function playTrainingMatch(
  seed: number, learnerSide: PlayerId, opp: Opp, table: LearnedActionTable,
): void {
  const rng = mulberry32(seed);
  const state = initGame(buildFirstMap(), rng);
  const oppSide: PlayerId = learnerSide === 'A' ? 'B' : 'A';
  const oppBot = opp === 'halsey' ? new HalseyBot(seed + 7) : new NimitzBot(seed + 7);
  const samples: TrainingSample[] = [];

  let guard = 0;
  while (state.result.kind === 'ongoing' && guard < 200000) {
    const ship = activatingShip(state);
    if (!ship) break;
    const action = ship.owner === learnerSide
      ? learnerDecide(state, table, rng, samples)
      : oppBot.decide(state);
    const res = applyAction(state, action);
    if (!res.ok) throw new Error(`illegal by ${ship.id}: ${res.reason}`);
    guard++;
  }

  // Outcome from the learner's perspective.
  let learnerOutcome = 0;
  if (state.result.kind === 'win') learnerOutcome = state.result.winner === learnerSide ? 1 : -1;
  const outcomeBySide: Record<PlayerId, number> = { A: 0, B: 0 };
  outcomeBySide[learnerSide] = learnerOutcome;
  outcomeBySide[oppSide] = -learnerOutcome;
  backprop(table, samples, outcomeBySide, state.round);
}

// ---- KB size measurement (for the memory-budget argument) ----
function measureKb(table: LearnedActionTable): { buckets: number; entries: number; bytes: number } {
  let entries = 0;
  for (const k of Object.keys(table)) entries += Object.keys(table[k]).length;
  const bytes = Buffer.byteLength(JSON.stringify(table), 'utf8');
  return { buckets: Object.keys(table).length, entries, bytes };
}

// ---- emit the KB as a TS module ----
function writeKbModule(table: LearnedActionTable): void {
  const header =
`// AUTO-GENERATED by train.ts — do not edit by hand.
// Yamamoto/Dönitz learned knowledge base (value-of-action).
// Regenerate with:  cd shared && npm run train
import { LearnedActionTable } from '../types';

export const YAMAMOTO_KB: LearnedActionTable = `;
  fs.writeFileSync(OUT_KB, header + JSON.stringify(table) + ';\n');
}

// ============================================================
// main
// ============================================================
const table: LearnedActionTable = {};
const opponents: Opp[] = ['halsey', 'nimitz'];

let played = 0;
for (const opp of opponents) {
  for (let g = 1; g <= GAMES_PER_OPPONENT; g++) {
    // alternate which seat the learner takes, to cancel first-move bias
    playTrainingMatch(g * 2,     'A', opp, table);
    playTrainingMatch(g * 2 + 1, 'B', opp, table);
    played += 2;
  }
  console.log(`  trained vs ${opp}: ${GAMES_PER_OPPONENT * 2} matches (cumulative ${played})`);
}

const size = measureKb(table);
writeKbModule(table);

console.log('\n=== Yamamoto training complete ===');
console.log(`matches played:        ${played}`);
console.log(`exploration epsilon:   ${EPSILON}`);
console.log(`outcome discount:      ${DISCOUNT}`);
console.log(`confidence threshold:  ${CONFIDENCE_THRESHOLD}`);
console.log(`situation buckets:     ${size.buckets}`);
console.log(`(situation,kind) cells:${size.entries}`);
console.log(`knowledge base size:   ${size.bytes} bytes (${(size.bytes / 1024).toFixed(1)} KB)`);
console.log(`\nwritten to: ${OUT_KB}`);
console.log('Compare: stateless session state ~12 KB/match (design doc §6).');