// ============================================================
// llm.play — play one match with an LLM in seat A
// ============================================================
// Usage:
//   cd shared && npm run llm            # DRY RUN: prints prompts, no cost
//   cd shared && npm run llm -- --live  # REAL Claude API calls (needs key + $)
//
// Live mode requires ANTHROPIC_API_KEY in the environment and bills
// pay-as-you-go to that key's Console account (NOT your Pro/Max subscription).
// Set a low spend cap in the Anthropic Console first.
//
// Seat A = Claude (limited info). Seat B = Halsey (the benchmark bot).

import { buildFirstMap } from './map';
import { initGame, applyAction, activatingShip } from './engine';
import { PlayerId } from './types';
import { buildPlayerView } from './visibility';
import { HalseyBot } from './bots/halsey';
import { LlmBot, dryRunProvider, anthropicProvider } from './bots/llmBot';

async function main() {
  const live = process.argv.includes('--live');
  const provider = live
    ? anthropicProvider({ model: process.env.LLM_MODEL })   // override model via env if desired
    : dryRunProvider;

  console.log(`\n=== LLM match: Claude (A, ${provider.name}) vs Halsey (B) ===`);
  if (!live) console.log('(dry run — no API calls, no cost. Pass --live for real Claude calls.)\n');

  const rng = (() => { let a = 12345; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const state = initGame(buildFirstMap(), rng);

  const claude = new LlmBot(provider, 'Claude');
  const halsey = new HalseyBot(777);
  const llmSide: PlayerId = 'A';

  let guard = 0;
  while (state.result.kind === 'ongoing' && guard < 100000) {
    const ship = activatingShip(state);
    if (!ship) break;

    if (ship.owner === llmSide) {
      const view = buildPlayerView(state, llmSide, claude.profile.information);
      const action = await claude.chooseFromView(view, ship.id);
      const res = applyAction(state, action);
      if (!res.ok) {
        // Should be rare: chooseFromView already validated via parser, but the
        // engine is the final word (e.g. spotting edge cases). Forfeit the step.
        applyAction(state, { type: 'end' });
      }
    } else {
      const action = halsey.decide(state);
      const res = applyAction(state, action);
      if (!res.ok) throw new Error(`Halsey illegal: ${res.reason}`);
    }
    guard++;

    // In dry run the LLM always ends, so one pass would loop forever turn-wise;
    // the engine still advances activations, so the match will reach the round
    // cap. Keep the guard generous.
  }

  console.log('\n=== match over ===');
  console.log(`result: ${JSON.stringify(state.result)}  (round ${state.round})`);
  console.log(`LLM stats: ${JSON.stringify(claude.stats)}`);
  if (!live) {
    console.log('\nDry run complete. To play for real:');
    console.log('  1) Create an Anthropic Console API key and set a low spend cap.');
    console.log('  2) export ANTHROPIC_API_KEY=sk-ant-...');
    console.log('  3) npm run llm -- --live');
  }
}

main().catch(err => { console.error(err); process.exit(1); });