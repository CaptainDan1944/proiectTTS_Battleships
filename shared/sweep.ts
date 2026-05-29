// ============================================================
// Parameter sweep harness (one-at-a-time tuning) — with file output
// ============================================================
// For each swept weight value, runs FOUR match types (100 games each) and
// appends a full report to a results file, including a snapshot of every
// weight value used for that test so each run is self-documenting.
//
// The four match types (the bot under test is always seat A):
//   1. swept-Halsey  vs Random          — floor check
//   2. swept-Halsey  vs default-Halsey  — the change vs before (key A/B test)
//   3. swept-Halsey  vs swept-Halsey    — mirror: decisiveness/annihilation
//   4. swept-Halsey  vs Nimitz          — vs the omniscient bot
//
// "default-Halsey" means a Halsey using the ORIGINAL committed weights while the
// swept value is active on the other side. Because heuristicScore reads
// WEIGHTS_BY_CLASS live per call, we swap the swept value in before seat A's
// decision and restore the default before seat B's decision, per activation.
//
// Run locally:  cd shared && npm run sweep
// Output file:  shared/sweep-results.txt  (appended, never overwritten)

import * as fs from 'fs';
import * as path from 'path';
import { buildFirstMap } from './map';
import { initGame, getLegalActions, applyAction, activatingShip } from './engine';
import { GameState, Action, PlayerId, ShipClass } from './types';
import { HalseyBot, NimitzBot, RandomBot } from './bots/halsey';
import { WEIGHTS_BY_CLASS, ClassWeights } from './bots/evaluatorHeuristic';

const OUT_FILE = path.join(__dirname, 'sweep-results.txt');
const MATCHES = 100;

// ---- rng + random policy ----
function mulberry32(seed: number): () => number {
  let a = seed;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randomAction(state: GameState, rng: () => number): Action {
  const legal = getLegalActions(state);
  const attacks = legal.filter(a => a.type === 'attack');
  if (attacks.length && rng() < 0.8) return attacks[Math.floor(rng() * attacks.length)];
  const moves = legal.filter(a => a.type === 'move');
  if (moves.length && rng() < 0.7) return moves[Math.floor(rng() * moves.length)];
  return { type: 'end' };
}

// ---- deep copy / restore of the whole weights table ----
type WeightsTable = Record<ShipClass, ClassWeights>;
function snapshotWeights(): WeightsTable {
  return JSON.parse(JSON.stringify(WEIGHTS_BY_CLASS));
}
function loadWeights(into: WeightsTable): void {
  (Object.keys(into) as ShipClass[]).forEach(cls => {
    (Object.keys(into[cls]) as (keyof ClassWeights)[]).forEach(f => {
      WEIGHTS_BY_CLASS[cls][f] = into[cls][f];
    });
  });
}

// ---- match types ----
// A is always the bot under test (running with whatever weights are live when
// it decides). The four opponent modes differ in what B is and what weights B
// uses. For 'default-halsey', B is a HalseyBot but we restore DEFAULT weights
// around B's decision so the two sides use different weights within one global
// object.

type OppMode = 'random' | 'default-halsey' | 'swept-halsey' | 'nimitz';

interface MatchResultRow { winner: PlayerId | 'draw'; reason: string; rounds: number; }

function runMatch(
  seed: number, opp: OppMode, sweptWeights: WeightsTable, defaultWeights: WeightsTable,
): MatchResultRow {
  const rng = mulberry32(seed);
  const state = initGame(buildFirstMap(), rng);

  const aBot = new HalseyBot(seed + 1001);                 // bot under test (seat A)
  const bBot =
    opp === 'nimitz' ? new NimitzBot(seed + 2002)
    : opp === 'random' ? null
    : new HalseyBot(seed + 2002);                          // default- or swept-halsey

  let guard = 0;
  while (state.result.kind === 'ongoing' && guard < 200000) {
    const ship = activatingShip(state);
    if (!ship) break;
    let action: Action;
    if (ship.owner === 'A') {
      loadWeights(sweptWeights);                           // A always uses swept weights
      action = aBot.decide(state);
    } else {
      if (opp === 'random') {
        action = randomAction(state, rng);
      } else {
        // B uses default weights for 'default-halsey'/'nimitz'; swept for 'swept-halsey'.
        loadWeights(opp === 'swept-halsey' ? sweptWeights : defaultWeights);
        action = bBot!.decide(state);
      }
    }
    const res = applyAction(state, action);
    if (!res.ok) throw new Error(`illegal by ${ship.id}: ${res.reason}`);
    guard++;
  }
  if (state.result.kind === 'win') {
    return { winner: state.result.winner, reason: state.result.reason, rounds: state.round };
  }
  return { winner: 'draw', reason: 'timeout', rounds: state.round };
}

interface BatchStats { aWins: number; bWins: number; draws: number; annih: number; avgRounds: number; }
function batch(opp: OppMode, swept: WeightsTable, def: WeightsTable, n: number): BatchStats {
  let aWins = 0, bWins = 0, draws = 0, annih = 0, rounds = 0;
  for (let s = 1; s <= n; s++) {
    const r = runMatch(s, opp, swept, def);
    if (r.winner === 'A') aWins++; else if (r.winner === 'B') bWins++; else draws++;
    if (r.reason === 'annihilation') annih++;
    rounds += r.rounds;
  }
  return { aWins, bWins, draws, annih, avgRounds: rounds / n };
}

// ---- reporting ----
function fmtWeightsSnapshot(w: WeightsTable): string {
  const lines: string[] = [];
  (Object.keys(w) as ShipClass[]).forEach(cls => {
    const fields = Object.entries(w[cls]).map(([k, v]) => `${k}=${v}`).join(', ');
    lines.push(`    ${cls}: ${fields}`);
  });
  return lines.join('\n');
}

function fmtBatch(label: string, s: BatchStats): string {
  return `    ${label.padEnd(28)} A ${String(s.aWins).padStart(3)} | B ${String(s.bWins).padStart(3)} | draw ${String(s.draws).padStart(2)} | annih ${String(s.annih).padStart(3)}/${MATCHES} | avgRounds ${s.avgRounds.toFixed(1)}`;
}

function appendLine(text: string): void {
  fs.appendFileSync(OUT_FILE, text + '\n');
}

// Run all four match types for the currently-live swept weights, write a block.
function reportForValue(
  cls: ShipClass, field: keyof ClassWeights, value: number,
  swept: WeightsTable, def: WeightsTable,
): void {
  const r1 = batch('random', swept, def, MATCHES);
  const r2 = batch('default-halsey', swept, def, MATCHES);
  const r3 = batch('swept-halsey', swept, def, MATCHES);
  const r4 = batch('nimitz', swept, def, MATCHES);

  appendLine(`\n  --- ${cls}.${String(field)} = ${value} ---`);
  appendLine(fmtBatch('vs Random', r1));
  appendLine(fmtBatch('vs default-Halsey', r2));
  appendLine(fmtBatch('mirror (swept vs swept)', r3));
  appendLine(fmtBatch('vs Nimitz', r4));
  appendLine('  weights snapshot for this test:');
  appendLine(fmtWeightsSnapshot(swept));
}

function sweep(
  cls: ShipClass, field: keyof ClassWeights, values: number[], def: WeightsTable,
): void {
  const original = def[cls][field];
  appendLine(`\n=== SWEEP ${cls}.${String(field)}  (default=${original}, ${MATCHES} games/type) ===`);
  for (const v of values) {
    const swept = JSON.parse(JSON.stringify(def)) as WeightsTable;
    swept[cls][field] = v;
    reportForValue(cls, field, v, swept, def);
  }
}

// ============================================================
// CONFIG — edit this block to choose what to sweep
// ============================================================
const SWEEPS: Array<[ShipClass, keyof ClassWeights, number[]]> = [
    ['cruiser',    'closure',              [1, 2, 3, 4, 5, 6]],
    ['battleship', 'closure',              [2, 3.5, 5, 7, 9]],
    ['destroyer',  'closure',              [1, 2, 3, 4, 5]],
    ['cruiser',    'killNow',              [1.0, 1.5, 2.0, 2.5, 3.0, 4.0]],
    ['battleship', 'killNow',              [1.5, 2.0, 2.5, 3.0, 4.0]],
    ['cruiser',    'tileDangerThreatened', [-0.4, -0.8, -1.2, -1.6, -2.0]],
    ['battleship', 'tileDangerThreatened', [-0.4, -0.8, -1.2, -1.6]],
    ['destroyer',  'tileDangerThreatened', [-0.6, -1.2, -1.8, -2.4]],
];

// ---- main ----
const DEFAULT_WEIGHTS = snapshotWeights();   // the committed weights = our baseline

appendLine('\n' + '='.repeat(70));
appendLine(`SWEEP RUN  ${new Date().toISOString()}`);
appendLine(`matches per type: ${MATCHES}   (seat A = bot under test)`);
appendLine('DEFAULT (committed) weights at start of run:');
appendLine(fmtWeightsSnapshot(DEFAULT_WEIGHTS));

for (const [cls, field, values] of SWEEPS) {
  sweep(cls, field, values, DEFAULT_WEIGHTS);
}

loadWeights(DEFAULT_WEIGHTS);   // ALWAYS restore live weights at the end
appendLine('\n(end of run — live weights restored to defaults)');
console.log(`Sweep complete. Results appended to ${OUT_FILE}`);