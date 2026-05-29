// Yamamoto smoke: Yamamoto (limited, learned) vs Random, Halsey, Nimitz.
// Reports win rates AND learned-usage % — how often the trained KB actually
// drove the choice vs. falling back to the heuristic. A low usage % means
// Yamamoto is mostly playing as Halsey (expected, given sparse confident
// buckets); a meaningful win-rate gap with low usage means the few learned
// overrides are doing real work.
//
// Run:  cd shared && npm run smoke:yamamoto
// Requires a trained bots/yamamoto.kb.ts (run `npm run train` first).

import { buildFirstMap } from './map';
import { initGame, getLegalActions, applyAction, activatingShip } from './engine';
import { GameState, Action, PlayerId } from './types';
import { HalseyBot, NimitzBot } from './bots/halsey';
import { YamamotoBot } from './bots/yamamoto';
import { YAMAMOTO_KB } from './bots/yamamoto.kb';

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

type Kind = 'yamamoto' | 'halsey' | 'nimitz' | 'random';

// Returns winner + the Yamamoto bot instances used (so we can read their stats).
function runMatch(seed: number, players: Record<PlayerId, Kind>) {
  const rng = mulberry32(seed);
  const state = initGame(buildFirstMap(), rng);
  const bots: Partial<Record<PlayerId, HalseyBot | NimitzBot | YamamotoBot>> = {};
  (['A', 'B'] as PlayerId[]).forEach(seat => {
    const s = seed + (seat === 'A' ? 1001 : 2002);
    if (players[seat] === 'yamamoto') bots[seat] = new YamamotoBot(YAMAMOTO_KB, s);
    else if (players[seat] === 'halsey') bots[seat] = new HalseyBot(s);
    else if (players[seat] === 'nimitz') bots[seat] = new NimitzBot(s);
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
  const winner = state.result.kind === 'win' ? state.result.winner : 'draw';
  return { winner, rounds: state.round, bots };
}

// Play Yamamoto in BOTH seats across the series to cancel first-move bias, and
// aggregate Yamamoto's learned-usage across every game.
function series(label: string, opp: Kind) {
  let yamWins = 0, oppWins = 0, draws = 0;
  let decisions = 0, learned = 0;
  const N = 100;
  for (let s = 1; s <= N; s++) {
    // alternate Yamamoto's seat each game
    const yamSeat: PlayerId = s % 2 === 0 ? 'A' : 'B';
    const players: Record<PlayerId, Kind> = yamSeat === 'A'
      ? { A: 'yamamoto', B: opp } : { A: opp, B: 'yamamoto' };
    const r = runMatch(s, players);
    if (r.winner === yamSeat) yamWins++;
    else if (r.winner === 'draw') draws++;
    else oppWins++;
    const yb = r.bots[yamSeat] as YamamotoBot;
    decisions += yb.stats.decisions;
    learned += yb.stats.learnedChoices;
  }
  const usagePct = decisions ? (100 * learned / decisions).toFixed(1) : '0.0';
  console.log(`=== Yamamoto vs ${opp} (${N} matches, alternating seats) ===`);
  console.log(`Yamamoto wins: ${yamWins}, ${opp} wins: ${oppWins}, draws: ${draws}`);
  console.log(`Learned-usage: ${learned}/${decisions} decisions = ${usagePct}% drove choice via KB (rest = heuristic fallback)\n`);
}

// KB summary up front.
const buckets = Object.keys(YAMAMOTO_KB).length;
const cells = Object.values(YAMAMOTO_KB).reduce((n, v) => n + Object.keys(v).length, 0);
console.log(`Loaded KB: ${buckets} buckets, ${cells} (situation,action) cells.`);
if (buckets === 0) console.log('WARNING: KB is empty — run `npm run train` first. Yamamoto will play as pure Halsey.\n');
else console.log('');

series('Yamamoto vs Halsey (the benchmark)', 'halsey');
series('Yamamoto vs Random', 'random');
series('Yamamoto vs Nimitz', 'nimitz');