// Halsey verification: does the heuristic bot (a) run, (b) crush random play,
// (c) end matches decisively (annihilation, not round-cap timeouts)?

import { buildFirstMap } from './map';
import { initGame, getLegalActions, applyAction, activatingShip } from './engine';
import { GameState, Action, PlayerId } from './types';
import { HalseyBot } from './bots/halsey';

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

// players: map of PlayerId -> 'halsey' | 'random'
function runMatch(
  seed: number,
  players: Record<PlayerId, 'halsey' | 'random'>
): { winner: PlayerId | 'draw'; reason: string; rounds: number } {
  const rng = mulberry32(seed);
  const state = initGame(buildFirstMap(), rng);
  const halsey = new HalseyBot();
  let guard = 0;

  while (state.result.kind === 'ongoing' && guard < 200000) {
    const ship = activatingShip(state);
    if (!ship) break;
    const who = players[ship.owner];
    const action = who === 'halsey' ? halsey.decide(state) : randomAction(state, rng);
    const res = applyAction(state, action);
    if (!res.ok) throw new Error(`illegal by ${ship.id}: ${JSON.stringify(action)} -> ${res.reason}`);
    guard++;
  }

  if (state.result.kind === 'win') {
    return { winner: state.result.winner, reason: state.result.reason, rounds: state.round };
  }
  return { winner: 'draw', reason: state.result.kind === 'draw' ? state.result.reason : 'unfinished', rounds: state.round };
}

// --- Halsey (A) vs Random (B) ---
console.log('=== Halsey (A) vs Random (B), 100 matches ===');
let hWins = 0, rWins = 0, draws = 0, annih = 0, totalRounds = 0;
for (let s = 1; s <= 100; s++) {
  const r = runMatch(s, { A: 'halsey', B: 'random' });
  if (r.winner === 'A') hWins++; else if (r.winner === 'B') rWins++; else draws++;
  if (r.reason === 'annihilation') annih++;
  totalRounds += r.rounds;
}
console.log(`Halsey wins: ${hWins}, Random wins: ${rWins}, draws: ${draws}`);
console.log(`Decisive (annihilation): ${annih}/100,  avg rounds: ${(totalRounds / 100).toFixed(1)}`);

// --- Halsey vs Halsey (mirror; expect ~even and decisive) ---
console.log('\n=== Halsey (A) vs Halsey (B), 100 matches ===');
let aWins = 0, bWins = 0, hd = 0, ha = 0, hr = 0;
for (let s = 1; s <= 100; s++) {
  const r = runMatch(s, { A: 'halsey', B: 'halsey' });
  if (r.winner === 'A') aWins++; else if (r.winner === 'B') bWins++; else hd++;
  if (r.reason === 'annihilation') ha++;
  hr += r.rounds;
}
console.log(`A wins: ${aWins}, B wins: ${bWins}, draws: ${hd}`);
console.log(`Decisive (annihilation): ${ha}/100,  avg rounds: ${(hr / 100).toFixed(1)}`);
console.log('\nHalsey smoke complete.');
