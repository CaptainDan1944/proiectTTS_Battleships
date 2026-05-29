// Nimitz smoke: Nimitz (omniscient heuristic) vs Random, and vs Halsey.
// Same evaluator/weights as Halsey; only information level differs.

import { buildFirstMap } from './map';
import { initGame, getLegalActions, applyAction, activatingShip } from './engine';
import { GameState, Action, PlayerId } from './types';
import { HalseyBot, NimitzBot } from './bots/halsey';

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

type Kind = 'nimitz' | 'halsey' | 'random';
function runMatch(seed: number, players: Record<PlayerId, Kind>) {
  const rng = mulberry32(seed);
  const state = initGame(buildFirstMap(), rng);
  const bots: Partial<Record<PlayerId, HalseyBot | NimitzBot>> = {};
  (['A','B'] as PlayerId[]).forEach(seat => {
    if (players[seat] === 'nimitz') bots[seat] = new NimitzBot(seed + (seat==='A'?1001:2002));
    else if (players[seat] === 'halsey') bots[seat] = new HalseyBot(seed + (seat==='A'?1001:2002));
  });
  let guard = 0;
  while (state.result.kind === 'ongoing' && guard < 200000) {
    const ship = activatingShip(state); if (!ship) break;
    const who = players[ship.owner];
    const action = who === 'random' ? randomAction(state, rng) : bots[ship.owner]!.decide(state);
    const res = applyAction(state, action);
    if (!res.ok) throw new Error(`illegal ${ship.id}: ${res.reason}`);
    guard++;
  }
  if (state.result.kind === 'win') return { winner: state.result.winner, reason: state.result.reason, rounds: state.round };
  return { winner: 'draw' as const, reason: 'timeout', rounds: state.round };
}

function series(label: string, A: Kind, B: Kind) {
  let aw=0, bw=0, d=0, annih=0, rounds=0;
  for (let s=1; s<=100; s++) {
    const r = runMatch(s, { A, B });
    if (r.winner==='A') aw++; else if (r.winner==='B') bw++; else d++;
    if (r.reason==='annihilation') annih++;
    rounds += r.rounds;
  }
  console.log(`=== ${label} (100 matches) ===`);
  console.log(`A (${A}) wins: ${aw}, B (${B}) wins: ${bw}, draws: ${d}`);
  console.log(`Decisive (annihilation): ${annih}/100, avg rounds: ${(rounds/100).toFixed(1)}\n`);
}

series('Nimitz (A) vs Random (B)', 'nimitz', 'random');
series('Nimitz (A) vs Halsey (B)', 'nimitz', 'halsey');
series('Halsey (A) vs Nimitz (B)', 'halsey', 'nimitz');