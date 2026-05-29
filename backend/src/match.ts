// ============================================================
// Match driver
// ============================================================
// Wraps a GameState with the controller config and the logic to advance it:
// bot seats decide automatically; human seats block until an action arrives.
// Used by the socket server for play and spectate, and reusable headless.

import {
  GameState, Action, PlayerId, MatchConfig, Controller, BotId,
  initGame, applyAction, activatingShip, buildFirstMap, InformationLevel,
  buildPlayerView, project, heuristicScore, LogEntry, getLegalActions,
} from '@naval/shared';
import { HalseyBot, NimitzBot, RandomBot, YamamotoBot, YAMAMOTO_KB } from '@naval/shared';
import { IBotStrategy } from '@naval/shared';

// Each bot gets a deterministic seed derived from the match seed plus the
// seat. The two seats get different offsets so A and B don't make identical
// random tiebreak choices in mirror positions.
function makeBot(id: BotId, seed: number): IBotStrategy | null {
  switch (id) {
    case 'Halsey': return new HalseyBot(seed);
    case 'Nimitz': return new NimitzBot(seed);
    case 'Random': return new RandomBot(seed);
    case 'Yamamoto': return new YamamotoBot(YAMAMOTO_KB, seed);
    // Donitz and the LLM bots are not built yet.
    default: return null;
  }
}

export class Match {
  readonly id: string;
  readonly config: MatchConfig;
  state: GameState;
  log: LogEntry[] = [];
  private bots: Partial<Record<PlayerId, IBotStrategy>> = {};

  constructor(id: string, config: MatchConfig) {
    this.id = id;
    this.config = config;
    const seed = config.seed ?? Math.floor(Math.random() * 1e9);
    const rng = mulberry32(seed);
    this.state = initGame(buildFirstMap(), rng);

    (['A', 'B'] as PlayerId[]).forEach(seat => {
      const ctrl = seat === 'A' ? config.playerA : config.playerB;
      if (ctrl !== 'human') {
        // Per-seat offset so the two bots get different RNG streams.
        const seatSeed = (config.seed ?? 0) + (seat === 'A' ? 1001 : 2002);
        const bot = makeBot(ctrl, seatSeed);
        if (bot) this.bots[seat] = bot;
      }
    });
  }

  // Who controls the seat that is currently activating?
  currentController(): Controller | null {
    const ship = activatingShip(this.state);
    if (!ship) return null;
    return ship.owner === 'A' ? this.config.playerA : this.config.playerB;
  }

  isAwaitingHuman(): boolean {
    if (this.state.result.kind !== 'ongoing') return false;
    return this.currentController() === 'human';
  }

  awaitingSeat(): PlayerId | null {
    const ship = activatingShip(this.state);
    if (!ship || this.state.result.kind !== 'ongoing') return null;
    return this.currentController() === 'human' ? ship.owner : null;
  }

  // Score an action and the stay-put baseline from a given pre-action state,
  // using the same heuristic the bots use. Mirrors decideWithScorer's context.
  // Limited information is used for human moves (humans play with fog of war);
  // for bot moves we use the bot's own information level.
  //
  // Also returns diagnostics about what attack options were available to the
  // acting ship, so the log can answer "why didn't the bot attack?" questions
  // — was no attack offered (legal-actions didn't include one) or was it
  // rejected (best attack scored worse than the chosen move)?
  private scoreAction(
    state: GameState, action: Action, info: InformationLevel,
  ): { score: number; stay: number; attackOptionsCount: number; bestAttackScore: number | null } {
    const ship = activatingShip(state);
    if (!ship) return { score: 0, stay: 0, attackOptionsCount: 0, bestAttackScore: null };
    const beforeView = buildPlayerView(state, ship.owner, info);
    const prevEnemyHpById: Record<string, number> = {};
    for (const e of beforeView.enemies) {
      if (e.coord !== null && e.hp !== null) prevEnemyHpById[e.shipId] = e.hp;
    }
    const ctx = {
      player: ship.owner,
      actingShipId: ship.id,
      info,
      prevEnemyHpById,
    };
    const stay = heuristicScore(state, ctx);

    // Diagnostic: find every legal attack action and score it.
    const attackOptions = getLegalActions(state).filter(a => a.type === 'attack');
    let bestAttackScore: number | null = null;
    for (const atk of attackOptions) {
      const r = project(state, atk);
      if (!r) continue;
      const s = heuristicScore(r, ctx);
      if (bestAttackScore === null || s > bestAttackScore) bestAttackScore = s;
    }

    let score: number;
    if (action.type === 'end') score = stay;
    else {
      const resulting = project(state, action);
      score = resulting ? heuristicScore(resulting, ctx) : -Infinity;
    }
    return { score, stay, attackOptionsCount: attackOptions.length, bestAttackScore };
  }

  // Advance the match by exactly ONE action. If the current seat is a bot, the
  // bot decides and we apply it. If it's a human, we do nothing and return
  // false (caller must wait for submitHuman). Returns true if an action was
  // applied.
  stepOnce(): boolean {
    if (this.state.result.kind !== 'ongoing') return false;
    const ship = activatingShip(this.state);
    if (!ship) return false;
    const seat = ship.owner;
    const bot = this.bots[seat];
    if (!bot) return false; // human seat, wait

    // Capture context for the log BEFORE the action mutates state.
    const round = this.state.round;
    const shipId = ship.id;
    const shipClass = ship.shipClass;
    const shipCoord = { q: ship.coord.q, r: ship.coord.r };
    const action = bot.decide(this.state);
    const { score, stay, attackOptionsCount, bestAttackScore } =
      this.scoreAction(this.state, action, bot.profile.information);
    const actorId = bot.profile.id;

    const res = applyAction(this.state, action);
    if (!res.ok) {
      // A bot produced an illegal action — should not happen; end its turn to
      // avoid a stall, and log.
      // eslint-disable-next-line no-console
      console.error(`[match ${this.id}] bot ${seat} illegal action: ${res.reason}; forcing end`);
      applyAction(this.state, { type: 'end' });
      return true;
    }
    this.log.push({
      round, seat, actor: actorId, shipId, shipClass, shipCoord, action,
      score, stayScore: stay,
      attackOptionsCount,
      bestAttackScore: bestAttackScore ?? undefined,
    });
    return true;
  }

  // Apply a human action for the given seat. Validates it's that seat's turn.
  submitHuman(seat: PlayerId, action: Action): { ok: boolean; reason?: string } {
    if (this.state.result.kind !== 'ongoing') return { ok: false, reason: 'match over' };
    const ship = activatingShip(this.state);
    if (!ship) return { ok: false, reason: 'no activating ship' };
    if (ship.owner !== seat) return { ok: false, reason: 'not your turn' };
    if (this.currentController() !== 'human') return { ok: false, reason: 'seat is bot-controlled' };

    // Score the human's action AS IF the bot were judging it (limited info,
    // since the human also plays under fog of war).
    const round = this.state.round;
    const shipId = ship.id;
    const shipClass = ship.shipClass;
    const shipCoord = { q: ship.coord.q, r: ship.coord.r };
    const { score, stay, attackOptionsCount, bestAttackScore } =
      this.scoreAction(this.state, action, 'limited');

    const res = applyAction(this.state, action);
    if (!res.ok) return { ok: false, reason: res.reason };
    this.log.push({
      round, seat, actor: 'human', shipId, shipClass, shipCoord, action,
      score, stayScore: stay,
      attackOptionsCount,
      bestAttackScore: bestAttackScore ?? undefined,
    });
    return { ok: true };
  }

  // Run all consecutive bot actions until a human is needed or the match ends.
  // Returns the number of bot actions applied. Used after each human action and
  // at match start so bot-only stretches resolve without round-trips.
  runBotsUntilHumanOrEnd(maxSteps = 100000): number {
    let n = 0;
    while (
      this.state.result.kind === 'ongoing' &&
      !this.isAwaitingHuman() &&
      n < maxSteps
    ) {
      if (!this.stepOnce()) break;
      n++;
    }
    return n;
  }
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}