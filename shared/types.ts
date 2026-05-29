// ============================================================
// Naval Combat — Core Type Definitions
// ============================================================
// The single source of truth for the data model. Every downstream module
// (engine, bots, renderer, sim harness, LLM bridge) imports from here.
// Mirrors naval-rules.md and bot-design.md. No logic lives in this file.

import type { HexCoord } from './hex';
export type { HexCoord };

// ------------------------------------------------------------
// Players
// ------------------------------------------------------------

export type PlayerId = 'A' | 'B';

export function otherPlayer(p: PlayerId): PlayerId {
  return p === 'A' ? 'B' : 'A';
}

// ------------------------------------------------------------
// Ships
// ------------------------------------------------------------

export type ShipClass = 'destroyer' | 'cruiser' | 'battleship';

// Immutable per-class stats (rules §3). Values are the locked stat lines.
export interface ShipStats {
  maxHp: number;
  damage: number;
  viewRange: number;
  attackRange: number;
  movement: number;     // MP refilled at the start of each activation
  initiative: number;
}

export const SHIP_STATS: Record<ShipClass, ShipStats> = {
  destroyer:  { maxHp: 4,  damage: 1, viewRange: 2, attackRange: 1, movement: 4, initiative: 20 },
  cruiser:    { maxHp: 8,  damage: 2, viewRange: 3, attackRange: 2, movement: 3, initiative: 18 },
  battleship: { maxHp: 12, damage: 5, viewRange: 2, attackRange: 3, movement: 2, initiative: 16 },
};

// The composition of one fleet (rules §3): 2 battleships + 3 cruisers + 3 destroyers.
export const FLEET_COMPOSITION: ShipClass[] = [
  'battleship', 'battleship',
  'cruiser', 'cruiser', 'cruiser',
  'destroyer', 'destroyer', 'destroyer',
];

// A live ship on the board (authoritative server-side representation).
export interface Ship {
  id: string;            // stable unique id, e.g. "A_destroyer_1"
  owner: PlayerId;
  shipClass: ShipClass;
  hp: number;            // current; 0 or below => sunk and removed
  coord: HexCoord;       // current tile
  mp: number;            // movement points remaining in the current activation
}

// ------------------------------------------------------------
// Map
// ------------------------------------------------------------

export type TerrainType = 'water' | 'island';

export interface MapTile {
  coord: HexCoord;
  terrain: TerrainType;  // island: impassable, blocks view, does not block shots
}

// A complete map definition (rules §2, §7). Authored once per map as JSON.
export interface MapDefinition {
  id: string;
  radius: number;                       // big-hexagon radius (6 for the first map)
  tiles: MapTile[];                     // every tile in the big hexagon
  deployment: Record<PlayerId, ShipDeployment[]>;  // fixed starting positions (§7)
}

export interface ShipDeployment {
  shipClass: ShipClass;
  coord: HexCoord;
}

// ------------------------------------------------------------
// Game state (authoritative)
// ------------------------------------------------------------

export type MatchResult =
  | { kind: 'ongoing' }
  | { kind: 'win'; winner: PlayerId; reason: 'annihilation' | 'hp_on_timeout' }
  | { kind: 'draw'; reason: 'hp_tie_on_timeout' };

export interface GameState {
  map: MapDefinition;
  ships: Ship[];                        // living ships only; sunk ships are removed
  round: number;                        // 1-based
  queue: string[];                      // ship ids in activation order for this round (§4.2)
  queueIndex: number;                   // index into queue of the ship currently activating
  firstMoveFlag: PlayerId;              // who holds the tiebreak flag this round (§4.3)
  result: MatchResult;
  // Per-player retained sightings of enemy ships (rules §5.3). Keyed by viewer.
  breadcrumbs: Record<PlayerId, Record<string, Breadcrumb>>; // viewer -> enemyShipId -> crumb
}

// ------------------------------------------------------------
// Fog of war (rules §5)
// ------------------------------------------------------------

// A retained last-seen record of an enemy ship (§5.3).
export interface Breadcrumb {
  shipId: string;
  shipClass: ShipClass;
  lastSeenCoord: HexCoord;
  lastSeenRound: number;
  lastSeenHp: number;
}

// How an enemy ship appears in a player's view this instant.
export type EnemyVisibility = 'live' | 'breadcrumbed' | 'unknown';

// An enemy ship as seen by a player. Fields are populated according to
// visibility: 'live' has everything current; 'breadcrumbed' has last-seen
// data; 'unknown' has only the id + queue presence (no coord/class/hp).
export interface EnemyView {
  shipId: string;
  visibility: EnemyVisibility;
  shipClass: ShipClass | null;          // null only when 'unknown'
  coord: HexCoord | null;               // null only when 'unknown'
  hp: number | null;                    // null only when 'unknown'
  lastSeenRound: number | null;         // set when 'breadcrumbed'
}

// An entry in the public initiative queue as seen by a player (§5.4).
export interface QueueView {
  shipId: string;
  initiative: number;
  // What icon to show: own ship, a spotted/breadcrumbed enemy (class known),
  // or an unknown silhouette.
  display: 'own' | { enemyClass: ShipClass } | 'silhouette';
  isCurrentlyActivating: boolean;
}

// The complete per-player view handed to a human client, a bot, or an LLM.
// For an Omniscient bot the engine fills enemies with full 'live' data
// regardless of spotting; for Limited it applies fog of war. The bot cannot
// tell the difference structurally — the information axis is enforced by the
// engine, not the consumer (bot-design.md §1.1).
export interface PlayerView {
  viewer: PlayerId;
  map: MapDefinition;
  round: number;
  ownShips: Ship[];                     // full data
  enemies: EnemyView[];                 // fog-filtered (or full, if omniscient)
  queue: QueueView[];
  activatingShipId: string;             // whose turn it is right now
  result: MatchResult;
  // Hex ids of water tiles currently within a friendly ship's view range
  // (line-of-sight respected). Used by the client to shade spotted vs unspotted
  // water. For an omniscient view this contains every water tile.
  visibleTiles: string[];
}

// ------------------------------------------------------------
// Actions (incremental model, rules §4.4 / §6)
// ------------------------------------------------------------

export type Action =
  | { type: 'move'; to: HexCoord }
  | { type: 'attack'; targetShipId: string }
  | { type: 'end' };

// Result of submitting one action to the engine.
export type ActionResult =
  | { ok: true; state: GameState }
  | { ok: false; reason: string };      // illegal action; state unchanged

// ------------------------------------------------------------
// Bots & evaluators (bot-design.md)
// ------------------------------------------------------------

export type BotId =
  | 'Halsey'      // Limited  + Heuristic (benchmark)
  | 'Nimitz'      // Omniscient + Heuristic
  | 'Yamamoto'    // Limited  + Learned
  | 'Donitz'      // Omniscient + Learned (rendered "Dönitz" in UI)
  | 'Random'      // Baseline: shoots/moves at random (a sanity-check opponent)
  | 'Claude'      // LLM, Limited
  | 'GPT'         // LLM, Limited
  | 'Gemini';     // LLM, Limited

export type InformationLevel = 'limited' | 'omniscient';
export type EvaluatorKind = 'heuristic' | 'learned' | 'llm';

export interface BotProfile {
  id: BotId;
  displayName: string;                  // "Halsey", "Dönitz", ...
  information: InformationLevel;
  evaluator: EvaluatorKind;
}

export const BOT_PROFILES: Record<BotId, BotProfile> = {
  Halsey:   { id: 'Halsey',   displayName: 'Halsey',   information: 'limited',    evaluator: 'heuristic' },
  Nimitz:   { id: 'Nimitz',   displayName: 'Nimitz',   information: 'omniscient', evaluator: 'heuristic' },
  Yamamoto: { id: 'Yamamoto', displayName: 'Yamamoto', information: 'limited',    evaluator: 'learned'   },
  Donitz:   { id: 'Donitz',   displayName: 'Dönitz',   information: 'omniscient', evaluator: 'learned'   },
  Random:   { id: 'Random',   displayName: 'Random',   information: 'limited',    evaluator: 'heuristic' },
  Claude:   { id: 'Claude',   displayName: 'Claude',   information: 'limited',    evaluator: 'llm'       },
  GPT:      { id: 'GPT',      displayName: 'GPT',      information: 'limited',    evaluator: 'llm'       },
  Gemini:   { id: 'Gemini',   displayName: 'Gemini',   information: 'limited',    evaluator: 'llm'       },
};

// The interface every AI player implements (bot-design.md §1.1).
// Called once per action; the engine loops it across an activation.
//
// Heuristic and learned bots need the authoritative GameState to project
// candidate actions through the real engine — a fogged view cannot simulate
// moves of unseen enemies. The information axis is enforced not by hiding the
// state, but by restricting what the bot's *scorer* may read: it only ever
// inspects enemies via buildPlayerView(state, player, info). Omniscient bots
// pass info='omniscient'; limited bots pass 'limited'. Projection is truthful
// for both (knowing the rules is allowed; seeing hidden enemies is not).
//
// LLM bots and humans act from a fogged PlayerView directly (they don't
// project), so they implement chooseFromView instead.
export interface IBotStrategy {
  readonly profile: BotProfile;
  // State-based decision (heuristic/learned bots). The engine passes the
  // authoritative state; the bot restricts its own information via profile.
  decide(state: GameState): Action;
}

// LLM bots / view-only actors implement this instead: they receive the
// fogged view the engine built for them and return one action.
export interface IViewActor {
  readonly profile: BotProfile;
  chooseFromView(view: PlayerView, shipId: string): Promise<Action> | Action;
}

// ------------------------------------------------------------
// State abstraction & learned value table (bot-design.md §4–5)
// ------------------------------------------------------------

export type HpBucket = 'full' | 'wounded' | 'critical';
export type DistanceBucket = 'adjacent' | 'near' | 'mid' | 'far';
export type HpAdvantage = 'behind' | 'even' | 'ahead';
export type GamePhase = 'early' | 'mid' | 'late';

export interface ShipSituation {
  shipClass: ShipClass;
  hpBucket: HpBucket;
  enemiesInAttackRange: 0 | 1 | 2 | 3;          // capped at 3+
  nearestEnemyDistance: DistanceBucket;
  nearestEnemyClass: ShipClass | 'unknown';
  allyHpAdvantage: HpAdvantage;
  phase: GamePhase;
}

export type SituationKey = string;               // canonical serialization of ShipSituation

export interface LearnedValue {
  count: number;                                 // training visits to this bucket
  avgOutcome: number;                            // discounted win/loss/draw mean, [-1, 1]
}

export type LearnedValueTable = Record<SituationKey, LearnedValue>;

// ------------------------------------------------------------
// Value-of-action learning (Yamamoto / Dönitz)
// ------------------------------------------------------------
// Rather than learning how good each SITUATION is, we learn — for each
// situation bucket — how well each kind of ACTION historically turned out.
// A concrete move is abstracted to one of four kinds so the table generalizes.

export type ActionKind = 'attack' | 'advance' | 'retreat' | 'reposition';

export const ACTION_KINDS: ActionKind[] = ['attack', 'advance', 'retreat', 'reposition'];

// For one situation bucket: the learned value of each action kind. Kinds never
// taken in training are simply absent (the bot falls back to the heuristic for
// those, and for unseen buckets entirely).
export type SituationActionValues = Partial<Record<ActionKind, LearnedValue>>;

// The full learned knowledge base: situation bucket -> per-action-kind values.
export type LearnedActionTable = Record<SituationKey, SituationActionValues>;

// One recorded training sample (bot-design.md §5.1). Captured once per
// activation when the learning bot acts: which bucket it was in and which kind
// of action it chose. The match outcome is back-propagated into these after
// the game ends.
export interface TrainingSample {
  situationKey: SituationKey;
  actionKind: ActionKind;
  playedBy: BotId | 'human';                     // optional metadata, not load-bearing
  round: number;
  side: PlayerId;
}

// ------------------------------------------------------------
// Metrics (rules §5.4 / design doc §5.4–5.5)
// ------------------------------------------------------------

export interface MatchMetrics {
  result: MatchResult;
  rounds: number;
  damageDealt: Record<PlayerId, number>;
  damageTaken: Record<PlayerId, number>;
  shipsSurviving: Record<PlayerId, number>;
  dominatedMoves: Record<PlayerId, number>;      // actions worse than an available alternative
  avgDecisionMs: Record<PlayerId, number>;
}