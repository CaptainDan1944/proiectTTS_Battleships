# Naval Combat — Rules Specification

*Canonical ruleset for the T11 project. Single source of truth. Engine, bots, renderer, LLM prompt, and documentation all defer to this file.*

---

## 1. Players and objective

Two players, A and B. Each commands a fleet of 8 ships.

**Win condition:** all of the opponent's ships are sunk (HP ≤ 0 and removed from the board).

**Stalemate guard:** if 40 rounds pass without a winner, the side with greater total remaining HP wins. Equal HP → draw.

---

## 2. Map

- Hex grid, big-hexagon shape, radius 6 (127 tiles total).
- Flat-top hexagons, axial coordinates `(q, r)`. Same convention as the warfront codebase.
- Two tile types:
  - **Water** — passable. Ships occupy water tiles.
  - **Island** — impassable. Blocks view (line of sight for spotting). Does **not** block shots (an attack with sufficient range can fire over an island).
- Island placement is fixed per map. The first playable map has a symmetric island layout, decided when the map JSON is authored.
- Each player has a fixed, symmetric starting cluster:
  - Player A starts in the southwest third.
  - Player B starts in the northeast third.
- No tile may hold more than one ship at any time.

---

## 3. Ships

Three classes. All stats are integers and constant per class (no upgrades, no damage degradation of stats other than HP).

| Class | HP | Damage | View range | Attack range | Movement | Initiative |
|---|---|---|---|---|---|---|
| Destroyer | 4 | 1 | 2 | 1 | 4 | 20 |
| Cruiser | 8 | 2 | 3 | 2 | 3 | 18 |
| Battleship | 12 | 5 | 2 | 3 | 2 | 16 |

Each player's fleet: 2 battleships + 3 cruisers + 3 destroyers = 8 ships, 16 ships total on the board at game start.

**Stat meanings:**

- **HP** — damage absorbed before sinking. Starts at max, decreases only from incoming attacks, never regenerates.
- **Damage** — flat HP removed from the target on a successful attack. Deterministic, no rolls, no falloff, no class modifiers.
- **View range** — radius (in hex distance) within which this ship can spot enemy ships, subject to line-of-sight rules (§5).
- **Attack range** — radius within which this ship can fire on enemy ships, *not* subject to line of sight (§5).
- **Movement** — movement points (MP) available each time the ship activates. Refilled to full at the start of every activation.
- **Initiative** — used to order ships within a round (§4).

---

## 4. Rounds, activations, and the initiative queue

### 4.1 Round structure

A **round** consists of every ship on the board activating exactly once, in initiative order. When the last queued ship has activated, the round ends, a new round begins, and the queue is rebuilt.

### 4.2 Queue construction

At the start of each round:

1. Collect all living ships from both players.
2. Sort by initiative **descending** (higher initiative goes first).
3. For ships tied on initiative, apply the tiebreak procedure in §4.3.

The resulting list is the activation queue for the round. Once built, it does not change during the round, even if ships sink mid-round. A sunk ship is simply skipped when its slot comes up.

### 4.3 Initiative tiebreak

For each bracket of same-initiative ships:

- **Between players:** alternation flag. On round 1, a coin flip picks which player gets the flag. Whoever holds the flag has their ship(s) sequenced before the other player's ship(s) within every same-initiative bracket. The flag transfers to the other player at the start of each subsequent round.
- **Within one player's same-initiative ships:** ordered by `shipId` (ascending). Stable across rounds.

**Worked example.** Both players have 2 destroyers (init 20). Round 1, A has the flag → bracket order is `A_destroyer_1, A_destroyer_2, B_destroyer_1, B_destroyer_2`. Round 2, flag transfers to B → bracket order is `B_destroyer_1, B_destroyer_2, A_destroyer_1, A_destroyer_2`.

The flag is global per round and applies to every same-initiative bracket simultaneously.

### 4.4 An activation

When a ship's slot comes up, its MP refills to the class maximum. The activation then runs as an **incremental loop**: the controlling player (human, bot, or LLM) submits **one action at a time**. The engine executes that single action, recomputes visibility, and asks for the next action. The loop continues until the player ends the activation or the ship can afford no further action.

This models reality: a ship moves one hex, the fog lifts a little, and the player reassesses before the next step. There is no committed multi-step plan; every action is decided against the live state that exists at that instant.

Action costs:

- **Move** to an adjacent water tile: 1 MP.
- **Attack** an enemy ship within attack range: 2 MP.
- **End** activation: 0 MP. Explicitly ends the activation. Also implied automatically when remaining MP is too low for any legal action.

The activation loop, precisely:

1. Engine refills the ship's MP to the class maximum and captures the ship's situation bucket once, for the learned-value recorder (see `bot-design.md` §5.1). This snapshot happens once per activation, not once per action.
2. Engine computes the set of legal actions available *right now* given current MP and current state.
3. If only `end` is legal (or the player chooses `end`), the activation ends.
4. Otherwise the player submits exactly one action. The engine validates it against the live state, executes it, deducts MP, and **recomputes visibility** (so newly revealed enemies are visible for the next decision).
5. Return to step 2.

Rules within an activation:

- A ship may attack the same target multiple times across its activation, MP permitting.
- A ship may interleave moves and attacks freely: move, then attack, then move, then attack, are all decided one at a time as MP allows.
- Each attack is resolved against the target's position and the attacker's position **at the moment that attack executes**. Range is checked per attack against live state.
- Because actions are incremental and each is validated against live state, there is no multi-step plan to reject. An individual action is either legal at submission time (executed) or illegal (rejected without state change; the engine re-prompts). See §6.

### 4.5 Movement constraints

- Destination must be a water tile.
- Destination must not be occupied by another ship (friend or foe).
- Each move action covers exactly one hex (one of the six neighbors of the current tile). To move multiple hexes, the ship submits multiple move actions, one at a time, across its activation.
- A ship cannot move into a tile occupied by another ship; each single-hex move is validated against live state at the moment it executes.

### 4.6 Attack constraints

- Target must be an enemy ship (different player).
- Target must currently exist (HP > 0).
- Hex distance from attacker to target ≤ attacker's attack range.
- Line of sight is **not** required for an attack. Attacks ignore islands.
- Resolution: `target.hp -= attacker.damage`. If `target.hp ≤ 0`, the target is removed. The attacker takes no damage and no other side effects occur.

---

## 5. Fog of war and visibility

Each player maintains a **view** of the game state. The view is what gets shown to the human client, sent to the bot strategy, and serialized into the LLM prompt.

### 5.1 What a player always sees

- The full terrain (every tile, water or island).
- All of their own ships, with full stats and current HP.
- The full initiative queue for the current round (see §5.3).

### 5.2 Spotting enemy ships (live visibility)

An enemy ship is **currently spotted** by player P this round if at least one of P's living ships has line of sight to it. Specifically:

- Hex distance from the friendly ship to the enemy ship ≤ friendly ship's **view range**.
- The straight hex line between them does **not** pass through any island tile. (Line-of-sight algorithm: standard hex line-drawing; if any intermediate hex is an island, sight is blocked.)

If currently spotted: P sees the enemy ship's class, position, and current HP.

### 5.3 Last-seen memory (breadcrumbs)

A player retains a **breadcrumb** for every enemy ship they have ever spotted. A breadcrumb records:

```
{ shipId, class, lastSeenCoord, lastSeenRound, lastSeenHP }
```

Update rules, evaluated continuously as visibility changes:

- **First sighting:** create breadcrumb with current data.
- **Re-sighting (ship is currently spotted):** update breadcrumb to current data. The "live" position and HP fully replace the breadcrumb.
- **Tile re-observed empty:** if a player can currently see the tile a breadcrumb points to (any friendly ship has it in view range with line of sight) and the enemy ship is no longer there, the breadcrumb is cleared. The player can confirm the contact has moved.
- **Ship sunk:** breadcrumb is cleared when the sinking is observed. A sinking is observed if either (a) the sinking attack was made by one of P's ships, or (b) the sunk ship was currently spotted by P in the round it sank.

A breadcrumb that is neither updated nor cleared persists indefinitely.

The view payload distinguishes three states per enemy ship for UI and bot purposes:

- **Live** — currently spotted this round. Full data.
- **Breadcrumbed** — not currently spotted, but a breadcrumb exists. Position is the last-seen position, HP is the last-seen HP. UI shows a faded icon; bots receive the breadcrumb data with a `lastSeenRound` field so they can reason about staleness.
- **Unknown** — never spotted. The ship exists in the initiative queue but its position and class are hidden. UI shows a silhouette in the queue panel.

### 5.4 The initiative queue is public

Both players see the full activation order for the current round. For each entry:

- If the ship is **own** or **currently spotted** or **breadcrumbed**: display class icon.
- If the ship is **unknown**: display a generic silhouette. The viewer knows *a* ship is in this slot and what its initiative is (because it's in the queue) but not its class or position.

The queue is rebuilt at the start of each round and re-broadcast. Within a round, the queue is fixed; only the highlight ("whose turn is it") advances.

---

## 6. Actions, validation, and errors

A single **action** is submitted at each step of the activation loop (§4.4), tagged with a type and parameters:

```
{ type: "move",   to: HexCoord }      // adjacent water tile
{ type: "attack", targetShipId: string }
{ type: "end" }                        // end the activation now
```

The engine validates each action **individually, against the live state at submission time**:

- **Move:** destination is a water tile, is adjacent to the ship's current tile, is unoccupied, and the ship has ≥ 1 MP.
- **Attack:** target is a living enemy ship within the attacker's attack range from its current tile, and the ship has ≥ 2 MP.
- **End:** always legal.

If the action is legal, the engine executes it, deducts MP, recomputes visibility, and re-prompts for the next action. If the action is illegal, the engine rejects it **without changing state** and re-prompts. There is no multi-step plan and therefore no all-or-nothing forfeiture: rejecting one bad action never costs the ship its activation.

For bots, an illegal action is a logic bug to diagnose in logs — bots have full knowledge of the rules and their own ship's state, and the engine's `getLegalActions` helper exists precisely so a bot only ever chooses from legal options. For human play, the UI presents only legal actions, so illegal submissions should not arise.

The engine is the source of truth: clients (UI, bot, LLM) may compute legality locally for responsiveness, but the engine re-validates every action and rejects mismatches.

---

## 7. Initial deployment

Deployment is **fixed**, not a phase the players play. Each map JSON specifies the starting tile for each ship in each fleet. The two fleets occupy symmetric clusters: A in the southwest third, B in the northeast third. The cluster layout is authored once per map and not modified during the match.

---

## 8. What is explicitly out of scope

Listed to prevent scope creep:

- Submarines, abilities, weapons selection, signaling, cooldowns. The naval theme is purely cosmetic; the only decisions are move and attack.
- Damage modifiers of any kind (terrain, range, class matchup, weather).
- Random rolls of any kind. The game is fully deterministic given the actions taken.
- Healing, repairs, reinforcements. A sunk ship is gone for the rest of the match.
- Multi-tile ships. Every ship occupies exactly one hex.
- Tile cost variations. Every water tile costs 1 MP to enter.

---

## 9. Bots and the aggression bias

Bots implement a common interface that receives the player's view and returns one action for the ship currently activating, called repeatedly across the activation. The four bots in the experimental matrix are defined elsewhere; for the purposes of this rules document, the relevant point is that **all bots are biased toward engagement** rather than survival. This is enforced inside each bot's utility function (not in the rules engine), with a default constant aggression term that rewards damage dealt and closure on enemies. Specific values are tuned per bot in implementation.

The rules engine itself is neutral and accepts any legal action, including pure-retreat moves. The bias lives in bot code, not engine code.

---

## 10. Open questions deferred to implementation

- Exact island layout for the first playable map.
- Exact starting positions for each ship class within each cluster.
- Exact aggression-bias coefficients per bot.
- Whether the same map and deployment is used for every match in the experimental matrix (probably yes — controls for terrain variance).

These do not affect the rules; they are content/tuning decisions resolved when the first map JSON is authored and bots are tuned.
