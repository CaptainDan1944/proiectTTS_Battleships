// ============================================================
// LLM bot — IViewActor backed by a chat model
// ============================================================
// Drives any chat LLM as a player. Maintains the running conversation (handshake
// once, then one state message per turn), validates the reply against the
// engine, and re-prompts with the rejection reason on an illegal move. Records
// illegal-move statistics for the report.
//
// Providers are pluggable. Two are built in:
//   - dryRunProvider:  prints the prompt, returns {"action":"end"} (ZERO cost).
//                      Default. Use it to develop and to capture report prompts.
//   - anthropicProvider: real Claude API call (opt-in; needs ANTHROPIC_API_KEY
//                        and bills pay-as-you-go to your Console account).
// GPT / Gemini just need another provider with the same shape.

import { PlayerView, Action, IViewActor, BotProfile, BOT_PROFILES } from '../types';
import { buildHandshake, serializeView, parseAction } from './llmSerialize';

// A turn in the running conversation.
export interface ChatMessage { role: 'user' | 'assistant'; content: string; }

// A provider takes the system prompt + conversation and returns the model's
// next assistant text. (Async so real network calls fit.)
export interface LlmProvider {
  readonly name: string;
  complete(system: string, messages: ChatMessage[]): Promise<string>;
}

// Max times we re-ask after an illegal/garbled reply before giving up the turn.
const MAX_RETRIES = 3;

export interface LlmStats {
  turns: number;          // activations decided
  illegalProposals: number; // total rejected proposals (incl. retries)
  forfeitedTurns: number; // turns where we gave up and forced 'end'
}

export class LlmBot implements IViewActor {
  readonly profile: BotProfile;
  readonly stats: LlmStats = { turns: 0, illegalProposals: 0, forfeitedTurns: 0 };

  private provider: LlmProvider;
  private system: string = '';
  private history: ChatMessage[] = [];
  private handshakeSent = false;

  // profileId lets the same class back any limited LLM profile (Claude/GPT/etc.)
  constructor(provider: LlmProvider, profileId: keyof typeof BOT_PROFILES = 'Claude') {
    this.provider = provider;
    this.profile = BOT_PROFILES[profileId];
  }

  async chooseFromView(view: PlayerView, _shipId: string): Promise<Action> {
    this.stats.turns++;

    // Handshake goes in as the first user message, once.
    if (!this.handshakeSent) {
      this.system = buildHandshake();
      this.handshakeSent = true;
    }

    let userMsg = serializeView(view);

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      this.history.push({ role: 'user', content: userMsg });
      const reply = await this.provider.complete(this.system, this.history);
      this.history.push({ role: 'assistant', content: reply });

      const parsed = parseAction(reply, view);
      if (parsed.ok) return parsed.action;

      // Illegal/garbled: record it, feed the reason back, and try again.
      this.stats.illegalProposals++;
      userMsg = `That move was rejected: ${parsed.error} Please reply with one corrected JSON move.`;
    }

    // Exhausted retries — forfeit the activation so the game can continue.
    this.stats.forfeitedTurns++;
    return { type: 'end' };
  }
}

// ------------------------------------------------------------
// Providers
// ------------------------------------------------------------

// Dry run: no network, no cost. Prints what WOULD be sent, returns 'end'.
// Great for inspecting prompts and capturing screenshots for the report.
export const dryRunProvider: LlmProvider = {
  name: 'dry-run',
  async complete(system: string, messages: ChatMessage[]): Promise<string> {
    const last = messages[messages.length - 1];
    if (messages.length === 1) {
      console.log('\n----- SYSTEM (handshake) -----\n' + system);
    }
    console.log('\n----- USER (turn) -----\n' + last.content);
    console.log('\n----- (dry-run: returning end) -----');
    return '{"action":"end"}';
  },
};

// Real Anthropic Claude call. OPT-IN. Bills pay-as-you-go to the API key's
// Console account (NOT your Pro/Max subscription). Set a low Console spend cap.
//
//   ANTHROPIC_API_KEY must be set in the environment.
//   model defaults to a current Sonnet; override as needed.
export function anthropicProvider(opts?: { model?: string; maxTokens?: number; minGapMs?: number }): LlmProvider {
  const model = opts?.model ?? 'claude-sonnet-4-6';
  const maxTokens = opts?.maxTokens ?? 100;   // action-only replies are tiny
  // Min gap between calls, to stay under the per-minute token rate limit.
  // New accounts (Tier 1) get ~30k input tokens/min; each call re-sends the
  // handshake (~1k tokens), so ~1 call / 2s keeps you safely under it.
  const minGapMs = opts?.minGapMs ?? 2000;
  let lastCallAt = 0;

  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

  return {
    name: `anthropic:${model}`,
    async complete(system: string, messages: ChatMessage[]): Promise<string> {
      const key = process.env.ANTHROPIC_API_KEY;
      if (!key) throw new Error('ANTHROPIC_API_KEY is not set. Export it before using the live provider.');

      // Throttle: ensure at least minGapMs since the previous call started.
      const since = Date.now() - lastCallAt;
      if (since < minGapMs) await sleep(minGapMs - since);

      // Up to 4 attempts, backing off on 429 (rate limit) / 529 (overloaded).
      const MAX_ATTEMPTS = 4;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        lastCallAt = Date.now();
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: maxTokens,
            system,
            messages: messages.map(m => ({ role: m.role, content: m.content })),
          }),
        });

        if (res.ok) {
          const data: any = await res.json();
          const text = (data.content ?? [])
            .filter((b: any) => b.type === 'text')
            .map((b: any) => b.text)
            .join('')
            .trim();
          return text || '{"action":"end"}';
        }

        // Retryable: rate limited or overloaded. Back off and try again.
        if ((res.status === 429 || res.status === 529) && attempt < MAX_ATTEMPTS) {
          const backoff = 5000 * attempt;   // 5s, 10s, 15s
          console.log(`  (rate limit hit; waiting ${backoff / 1000}s then retrying...)`);
          await sleep(backoff);
          continue;
        }

        const body = await res.text();
        throw new Error(`Anthropic API ${res.status}: ${body}`);
      }
      // Unreachable, but satisfies the type checker.
      return '{"action":"end"}';
    },
  };
}