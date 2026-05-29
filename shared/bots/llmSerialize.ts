// ============================================================
// LLM serialization — handshake prompt, per-turn state, parser
// ============================================================
// Shared by every LLM provider (Claude / GPT / Gemini) and by manual play.
// Three pieces:
//   buildHandshake()      -> the system prompt, sent ONCE: rules, conventions,
//                            coordinate system, action vocabulary, answer format.
//   serializeView(view)   -> the per-turn user message: just the game state.
//   parseAction(text,view)-> turn the LLM's reply into a validated Action, or an
//                            error describing why it couldn't be used.
//
// Design (per project decisions):
//   - The LLM returns the ACTION ONLY as JSON (no reasoning), to keep tokens low.
//   - The LLM proposes FREELY (we do not list legal moves); the engine validates
//     and we re-prompt with the rejection reason on an illegal move. This lets us
//     measure each model's illegal-move rate as a domain-reasoning data point.

import { PlayerView, Action, EnemyView, SHIP_STATS, ShipClass } from '../types';
import { hexDistance } from '../hex';

// ------------------------------------------------------------
// Handshake / system prompt (sent once at the start of a match)
// ------------------------------------------------------------
export function buildHandshake(): string {
  return `You are playing a turn-based naval combat game on a hexagonal board. You control one fleet and must defeat the enemy fleet. I will send you the game state each turn; you reply with a single move.

BOARD & COORDINATES
- The board is a hexagon of radius 6, using axial coordinates {q, r}. The center is {q:0, r:0}.
- Tiles are water or island. Ships move and see only on water. Islands block movement and line-of-sight, but NOT shots (you can fire over an island if the target is spotted and in range).

SHIPS (each side has 2 battleships, 3 cruisers, 3 destroyers)
- destroyer:  HP 4,  damage 1, view range 2, attack range 1, movement 4 MP per activation
- cruiser:    HP 8,  damage 2, view range 3, attack range 2, movement 3 MP per activation
- battleship: HP 12, damage 5, view range 2, attack range 3, movement 2 MP per activation

TURN STRUCTURE
- Ships activate one at a time by initiative. On each turn I tell you which ONE of your ships is activating; you decide its action.
- During an activation a ship spends Movement Points (MP):
    - move: costs 1 MP, moves to ONE ADJACENT water hex (distance exactly 1). Repeat moves to travel further; you act for one ship until it runs out of MP or you end its activation.
    - attack: costs 2 MP. The target must be currently SPOTTED by your fleet and within your ship's attack range. Damage is deterministic (the attacker's damage value).
    - end: end this ship's activation immediately (forfeit remaining MP).
- You cannot attack an enemy that is not spotted, even if you know roughly where it is. Spotting requires a friendly ship to have it in real view (line-of-sight) this turn.

WINNING
- Destroy all enemy ships (annihilation), or have more total HP when the 40-round limit is reached.

ANSWER FORMAT (STRICT)
- Reply with ONE move as a JSON object on a single line, and NOTHING ELSE — no explanation, no markdown, no code fences.
- To move:   {"action":"move","to":{"q":<int>,"r":<int>}}
- To attack: {"action":"attack","target":"<enemy ship id>"}
- To end:    {"action":"end"}
- Use exact enemy ship ids from the state (e.g. "B_cruiser_1"). Coordinates must be an adjacent water hex.
- If your move is illegal I will reply with the reason and you try again. Respond immediately each turn with only the JSON.

Acknowledge by waiting for the first state. Do not reply to this message.`;
}

// ------------------------------------------------------------
// Per-turn state serializer (the user message each turn)
// ------------------------------------------------------------
export function serializeView(view: PlayerView): string {
  const me = view.ownShips.find(s => s.id === view.activatingShipId)!;
  const stats = SHIP_STATS[me.shipClass];

  const lines: string[] = [];
  lines.push(`ROUND ${view.round} of 40.`);
  lines.push('');
  lines.push(`YOUR ACTIVATING SHIP: ${me.id} (${me.shipClass})`);
  lines.push(`  position {q:${me.coord.q}, r:${me.coord.r}}, HP ${me.hp}/${stats.maxHp}, MP left ${me.mp}, attack range ${stats.attackRange}.`);
  lines.push('');

  // Your other ships
  lines.push('YOUR OTHER SHIPS:');
  const others = view.ownShips.filter(s => s.id !== me.id);
  if (others.length === 0) lines.push('  (none)');
  for (const s of others) {
    lines.push(`  ${s.id} (${s.shipClass}): {q:${s.coord.q}, r:${s.coord.r}}, HP ${s.hp}/${SHIP_STATS[s.shipClass].maxHp}`);
  }
  lines.push('');

  // Enemies — only those we have information about
  lines.push('ENEMY SHIPS YOU CAN SEE OR REMEMBER:');
  const known = view.enemies.filter(e => e.coord !== null);
  if (known.length === 0) {
    lines.push('  (none currently visible)');
  } else {
    for (const e of known) {
      const dist = hexDistance(me.coord, e.coord!);
      const inRange = dist <= stats.attackRange;
      const cls = e.shipClass ?? 'unknown';
      const hp = e.hp !== null ? `HP ${e.hp}` : 'HP unknown';
      const seen = e.visibility === 'breadcrumbed'
        ? ` (last seen round ${e.lastSeenRound}, may have moved)`
        : '';
      const spot = e.visibility === 'live' ? 'SPOTTED' : 'remembered';
      lines.push(`  ${e.shipId} (${cls}): {q:${e.coord!.q}, r:${e.coord!.r}}, ${hp}, distance ${dist}, ${spot}${inRange && e.visibility === 'live' ? ', IN ATTACK RANGE' : ''}${seen}`);
    }
  }
  lines.push('');
  lines.push('Reply with one JSON move for your activating ship.');
  return lines.join('\n');
}

// ------------------------------------------------------------
// Response parser
// ------------------------------------------------------------
export type ParseResult =
  | { ok: true; action: Action }
  | { ok: false; error: string };       // human-readable; fed back to the LLM

// Parse the model's reply into an Action. We are lenient about surrounding
// whitespace / accidental code fences, but the content must be the agreed JSON.
export function parseAction(text: string, view: PlayerView): ParseResult {
  const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();

  // Grab the first {...} object in case the model added stray text.
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    return { ok: false, error: 'Could not find a JSON object in your reply. Reply with only the JSON move, e.g. {"action":"end"}.' };
  }

  let obj: any;
  try {
    obj = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return { ok: false, error: 'Your reply was not valid JSON. Reply with only a single JSON object, e.g. {"action":"move","to":{"q":0,"r":1}}.' };
  }

  switch (obj.action) {
    case 'end':
      return { ok: true, action: { type: 'end' } };

    case 'move':
      if (!obj.to || typeof obj.to.q !== 'number' || typeof obj.to.r !== 'number') {
        return { ok: false, error: 'A "move" needs a "to" with integer q and r, e.g. {"action":"move","to":{"q":0,"r":1}}.' };
      }
      return { ok: true, action: { type: 'move', to: { q: obj.to.q, r: obj.to.r } } };

    case 'attack': {
      if (typeof obj.target !== 'string') {
        return { ok: false, error: 'An "attack" needs a "target" enemy ship id string, e.g. {"action":"attack","target":"B_cruiser_1"}.' };
      }
      // Light pre-check so we can give a friendlier message than the engine's,
      // but the engine remains the source of truth for legality.
      const known = view.enemies.find(e => e.shipId === obj.target);
      if (!known) {
        const ids = view.enemies.filter(e => e.coord !== null).map(e => e.shipId).join(', ') || '(none visible)';
        return { ok: false, error: `No enemy "${obj.target}" is known. Visible/remembered enemies: ${ids}.` };
      }
      return { ok: true, action: { type: 'attack', targetShipId: obj.target } };
    }

    default:
      return { ok: false, error: 'The "action" must be "move", "attack", or "end".' };
  }
}