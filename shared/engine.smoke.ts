// Smoke test for the engine. Not a unit-test suite (that comes later with the
// NavalCombat.Tests project) — this just proves the whole loop runs: init,
// queue, incremental actions, visibility, win/stalemate. Run with ts-node.

import { buildFirstMap, validateMap } from './map';
import {
  initGame, getLegalActions, applyAction, activatingShip, MAX_ROUNDS,
} from './engine';
import { buildPlayerView } from './visibility';
import { GameState, Action } from './types';

// Seeded RNG (mulberry32) for reproducibility.
function mulberry32(seed: number): () => number {
  let a = seed;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A trivial "random legal action" player, biased slightly to attack when it
// can (so games actually end rather than wandering to the round cap).
function randomActor(state: GameState, rng: () => number): Action {
  const legal = getLegalActions(state);
  const attacks = legal.filter(a => a.type === 'attack');
  if (attacks.length > 0 && rng() < 0.8) {
    return attacks[Math.floor(rng() * attacks.length)];
  }
  const moves = legal.filter(a => a.type === 'move');
  // Mostly move, sometimes end, to keep activations short-ish.
  if (moves.length > 0 && rng() < 0.7) {
    return moves[Math.floor(rng() * moves.length)];
  }
  return { type: 'end' };
}

function runOneMatch(seed: number): { result: string; rounds: number; actions: number } {
  const rng = mulberry32(seed);
  const map = buildFirstMap();
  const mapErrors = validateMap(map);
  if (mapErrors.length) throw new Error('MAP INVALID: ' + mapErrors.join('; '));

  const state = initGame(map, rng);
  let actionCount = 0;
  const HARD_CAP = 100000; // safety so a bug can't infinite-loop the test

  while (state.result.kind === 'ongoing' && actionCount < HARD_CAP) {
    const ship = activatingShip(state);
    if (!ship) break;
    const action = randomActor(state, rng);
    const res = applyAction(state, action);
    if (!res.ok) {
      throw new Error(`illegal action by ${ship.id}: ${JSON.stringify(action)} -> ${res.reason}`);
    }
    actionCount++;
  }

  const result =
    state.result.kind === 'win'
      ? `win ${state.result.winner} (${state.result.reason})`
      : state.result.kind === 'draw'
      ? `draw (${state.result.reason})`
      : `UNFINISHED after ${actionCount} actions`;

  return { result, rounds: state.round, actions: actionCount };
}

// --- Run a batch and report ---
console.log('Running 200 random matches on map1...\n');
const tally: Record<string, number> = {};
let totalRounds = 0, totalActions = 0;
for (let seed = 1; seed <= 200; seed++) {
  const { result, rounds, actions } = runOneMatch(seed);
  const key = result.startsWith('win A') ? 'win A'
            : result.startsWith('win B') ? 'win B'
            : result.startsWith('draw') ? 'draw' : 'OTHER';
  tally[key] = (tally[key] || 0) + 1;
  totalRounds += rounds;
  totalActions += actions;
}
console.log('Results over 200 matches:', tally);
console.log(`Avg rounds: ${(totalRounds / 200).toFixed(1)}  (cap ${MAX_ROUNDS})`);
console.log(`Avg actions/match: ${(totalActions / 200).toFixed(0)}`);

// Spot-check fog of war on a fresh game.
const sample = initGame(buildFirstMap(), mulberry32(42));
const viewLimited = buildPlayerView(sample, 'A', 'limited');
const viewOmni = buildPlayerView(sample, 'A', 'omniscient');
const spottedLimited = viewLimited.enemies.filter(e => e.visibility === 'live').length;
const spottedOmni = viewOmni.enemies.filter(e => e.visibility === 'live').length;
console.log(`\nFog check (turn 1): A sees ${spottedLimited}/8 enemies live (limited), ${spottedOmni}/8 (omniscient)`);
console.log('Smoke test complete.');
