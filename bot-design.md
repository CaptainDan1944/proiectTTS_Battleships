# Naval Combat — Bot & AI Design

*Canonical design for the AI players in the T11 project. Defers to `naval-rules.md` for game rules. Single source of truth for the bot system.*

---

## 1. The shared machinery

Every AI player — heuristic or learned, limited or omniscient — runs the **same move-generation pipeline**. The bots differ on exactly two axes and nothing else:

- **Information:** what view the engine hands them (fog-of-war Limited vs. full-state Omniscient).
- **Evaluation:** how a candidate move's resulting position is scored (hand-tuned weights vs. learned position values).

Holding the algorithm fixed and varying only these two axes is what makes the 2×2 a clean experiment. When Nimitz beats Halsey, it is *only* because of information. When Yamamoto beats Halsey, it is *only* because of learned evaluation. No confounds.

### 1.1 The interface

```ts
interface IBotStrategy {
  name: string;              // "Halsey", "Nimitz", "Yamamoto", "Donitz", ...
  chooseAction(view: PlayerView, shipId: string): Action;
}
```

The bot is called **once per action**, not once per activation. During a ship's activation the engine calls `chooseAction` in a loop — bot picks one action, engine executes it and recomputes visibility, engine calls `chooseAction` again with the updated view — until the bot returns an `end` action or no MP-affordable action remains. This mirrors the incremental activation loop in `naval-rules.md` §4.4: the bot sees freshly revealed enemies after each single step and reassesses, exactly as a human would.

The bot never decides what information it gets. The engine builds the appropriate `PlayerView` (limited or omniscient) and hands it in. This enforces the information axis rather than trusting the bot to self-limit.

### 1.2 The pipeline (all bots)

Run on **each** `chooseAction` call (i.e. for every single action within an activation):

1. **Generate candidate actions** legal right now for the activating ship: each adjacent unoccupied water tile it can move to (1 MP), each in-range enemy it can attack (2 MP), and `end`. A short list — at most six moves + a handful of attacks + end.
2. **Score each candidate** by evaluating the *resulting position* the single action would produce. This is the only step that differs between bots (see §3). Scoring looks one action ahead, but because the loop re-runs after every action with fresh visibility, the bot still composes rich multi-step behavior — it just commits one step at a time.
3. **Pick the best-scoring action.** Ties broken deterministically (prefer `end` last; among moves/attacks, lowest target id / coord order) for reproducibility.

The action *generator* is shared and identical across all four bots. Only the *evaluator* swaps.

---

## 2. Move generation and the heuristic evaluator

The candidate generator and the hand-tuned evaluator together are **Halsey's brain**, and they are the fallback for every other bot.

### 2.1 Per-move scoring features

For a candidate action, the resulting position is scored on a weighted combination of features. These features capture the ideas raised in design discussion:

- **Expected damage dealt** by this action (the attack's damage if the action is an attack; zero for a move).
- **Kills scored** (bonus for finishing a ship, beyond raw damage).
- **Expected damage taken** next round — estimated from which enemies (spotted + breadcrumbed) could reach and fire on the ship's ending tile.
- **View-range extension value** — how many *new* tiles the ending position brings into view. Each newly-viewable tile has a value that **decays with sighting recency**: respotting a tile last seen this round is near-worthless; respotting a tile last seen 8 rounds ago is valuable. Formula ties to breadcrumb `lastSeenRound`:
  `respotValue(tile) = clamp(0, 1, 0.15 × (currentRound - tileLastSeenRound))`.
  Never-seen tiles get full value (1.0).
- **Tile danger** — penalty scaled by how many enemy or potential-enemy (breadcrumbed) ships have the ending tile in their attack range. Breadcrumbed threats are discounted by staleness.
- **Next-turn attack setup** — bonus if the ending position would let the ship attack an enemy *next* activation (positioning for a strike without exposing this turn).
- **Closure / aggression bias** — small constant pull toward the nearest known enemy, and toward map center when no contacts exist. This is what stops any bot from turtling (see `naval-rules.md` §9). Lives here in bot code, never in the engine.

### 2.2 Hand-tuned weights

The heuristic evaluator combines the features above with hand-picked weights. Initial values are guesses to be tuned by watching Halsey play:

```
score =  10.0 × expectedDamageDealt
       +  5.0 × killsScored
       -  2.0 × expectedDamageTaken
       +  1.5 × viewExtensionValue
       -  3.0 × tileDanger
       +  2.0 × nextTurnAttackSetup
       +  0.5 × closureBias
```

These weights are the thing the learned evaluator replaces. Where these numbers come from: human judgement. That is precisely the limitation the memory bots test.

---

## 3. The two evaluators

```ts
interface Evaluator {
  scoreResultingPosition(view: PlayerView, resulting: ProjectedState, shipId: string): number;
}
```

Two implementations. Bots are assembled from `{ view source } × { evaluator }`.

### 3.1 HeuristicEvaluator (hand-tuned)

The weighted feature sum from §2.2. Used directly by Halsey and Nimitz, and as the cold-start / low-confidence fallback by Yamamoto and Dönitz.

### 3.2 LearnedEvaluator (position values from history)

Does **not** store actions. Stores how good *situations* turn out, learned from the outcomes of every game played. Replaces hand-tuned weights with learned values; everything else in the pipeline is unchanged.

This is the TD-Gammon / AlphaZero-family approach (learn an evaluation function, keep the normal move generator), adapted with poker-style **state abstraction** so the table is finite and situations recur.

---

## 4. State abstraction (the learned table's key)

Raw positions essentially never recur (127 tiles × 16 ships × HP state). Following the poker-AI solution, many raw states are bucketed into one **abstract situation** that is strategically equivalent. Strategy is learned at the bucket level, so buckets recur and the table generalizes.

### 4.1 The situation bucket

```ts
interface ShipSituation {
  class: "destroyer" | "cruiser" | "battleship";
  hpBucket: "full" | "wounded" | "critical";
  enemiesInAttackRange: 0 | 1 | 2 | 3;          // capped at 3+
  nearestEnemyDistanceBucket: "adjacent" | "near" | "mid" | "far";
  nearestEnemyClass: "destroyer" | "cruiser" | "battleship" | "unknown";
  allyHpAdvantage: "behind" | "even" | "ahead"; // own fleet total HP vs enemy
  turnNumber: "early" | "mid" | "late";
}
```

Roughly 3×3×4×4×4×3×3 ≈ 5,184 distinct buckets. Achievable coverage with hundreds of games.

Serializes to a canonical string key, legible in logs:
`cruiser|wounded|1|near|destroyer|even|mid`

`abstract(view, shipId) → ShipSituation` is deterministic. For an omniscient bot, `enemiesInAttackRange` etc. count true enemies; for a limited bot they count spotted + breadcrumbed. (Same abstraction function, different view input — the information axis flows through naturally.)

### 4.2 The table

```ts
type SituationKey = string;            // the canonical string above
interface LearnedValue {
  count: number;                       // times this bucket was visited in training
  avgOutcome: number;                  // discounted win/loss/draw average, [-1, 1]
}
type LearnedValueTable = Map<SituationKey, LearnedValue>;
```

Tiny (thousands of entries), legible, grows with every game ingested.

---

## 5. Training (recording knowledge)

Per the "all games feed the memory bots" decision: **every match played by the system contributes**, regardless of who played it — bot-vs-bot, human-vs-bot, LLM-vs-bot.

### 5.1 Recording

For each activation in a game:

1. Compute the activating ship's `ShipSituation` bucket **once, at the start of the activation** — before any of that activation's incremental actions execute. Even though the ship may take several single actions (move/attack/move/...) before ending, the learned table records exactly one situation per activation. Per-action snapshots would bloat the table with near-identical buckets and overweight long activations; the once-per-activation snapshot keeps the learning signal honest. The engine captures this bucket at activation start (`naval-rules.md` §4.4, step 1) and hands it to the recorder.
2. Record `{ situationKey, playedBy, round }`. (`playedBy` is optional metadata — kept for filtering/weighting if pooled data proves noisy, but not load-bearing under the value-learning approach. A blunder still produces an honest outcome label.)

At game end:

3. Label every recorded situation with the final outcome from that ship's side: +1 win, −1 loss, 0 draw.
4. **Discount by recency to game end:** situations closer to the decisive moment carry more weight. `weightedOutcome = outcome × discount^(roundsBeforeEnd)`, discount ≈ 0.95.
5. Fold into the table: update `count` and the running `avgOutcome` for each bucket.

### 5.2 Why outcomes, not imitation

The table learns "do situations like this tend to win?" — not "copy what this player did." This is why heterogeneous data (mixed skill levels, humans, LLMs) is acceptable: every game produces honest win/loss signal on the buckets it visited. It also means `playedBy` is insurance, not mechanism.

### 5.3 Knowledge base growth (for the memory-budget argument)

Because all games feed the table, KB size grows continuously with games played. Charting KB size and bucket coverage against number of games directly supports `T11_project_design.md` §6:

- Session state per active match ≈ 12 KB (flat, stateless bots).
- Learned table grows with games and must be duplicated per map/lineup configuration.
- Abstraction ratio = (raw states seen) ÷ (buckets stored) — quantifies how much the abstraction compresses.

---

## 6. Using the learned evaluator at runtime

Yamamoto and Dönitz, on each `chooseAction` call:

1. Generate the legal candidate **actions** with the **shared generator** (identical to Halsey).
2. For each candidate action, compute the **resulting** position's `ShipSituation` bucket and look up its `avgOutcome`.
3. **Confidence gate:** if `count ≥ CONFIDENCE_THRESHOLD` (start ~25), use the learned `avgOutcome` as the score. Otherwise fall back to the `HeuristicEvaluator` score for that action. Optionally blend near the threshold.
4. Pick the best-scoring action.

Note the learned table is keyed on the situation at *activation start* for recording (§5.1), but at runtime the evaluator may probe the resulting bucket of each candidate action to score it. This is consistent: recording captures where a ship *was* when it became active and whether that led to winning; runtime scoring asks which next action leads toward better-valued situations. Both read the same table.

The fallback is mandatory, not optional: early in training every bucket has `count=1` and learned values are pure noise. The confidence gate means a memory bot *starts* as Halsey and *becomes* itself as data accumulates — a clean, demonstrable learning curve for the writeup.

---

## 7. The roster

| Bot | Information | Evaluator | Role |
|---|---|---|---|
| **Halsey** | Limited | Heuristic | Benchmark. Closest analog to a human. |
| **Nimitz** | Omniscient | Heuristic | Isolates value of information (vs. Halsey). |
| **Yamamoto** | Limited | Learned | Isolates value of learned evaluation (vs. Halsey). |
| **Dönitz** | Omniscient | Learned | Theoretical ceiling (both advantages). |
| **Claude / GPT / Gemini** | Limited | (LLM) | General reasoning vs. domain heuristics. |

Code identifiers use ASCII `Donitz`; UI and writeup render "Dönitz".

### 7.1 LLM bots

Same `IBotStrategy` interface. The Limited `PlayerView` is serialized to a structured text/JSON prompt; the response is parsed back into a single `Action` and validated by the engine like any other. The LLM is called **once per action** (like every other bot under the incremental model), no memory layer, Limited information (matches human conditions, keeps prompts small). All three share a prompt template and response parser, differing only by SDK.

**Cost note:** incremental actions mean the LLM is called several times per activation (once per single move/attack) rather than once. A ship taking 4–5 actions is 4–5 API calls. Across a full match this is the dominant cost and latency of the LLM layer. Mitigations if needed: cap LLM matches to a sample rather than the full matrix, cache identical view→action prompts, or allow the LLM to optionally return a short action sequence that the engine still executes one-at-a-time (re-prompting only if visibility changes). Default for now: one call per action, accept the cost, keep the sample of LLM matches modest.

---

## 8. Build order

1. **Move generator + HeuristicEvaluator** → assemble **Halsey**. Proves the engine, the view, and the pipeline.
2. **Nimitz** — Halsey with the omniscient view source. Minutes of wiring.
3. **Sim harness + metrics + recording.** Run Halsey vs. Halsey / Halsey vs. Nimitz; first data, and the table starts filling.
4. **LearnedEvaluator + confidence gate** → assemble **Yamamoto**, then **Dönitz** (Yamamoto with omniscient view).
5. **LLM bots** — all three together (shared template + parser, three SDKs).

---

## 9. Decisions locked

- Memory bots learn position **values** (eval-learning), not stored intents. Shared move generator; only the evaluator varies.
- Actions are **incremental**: the bot interface is `chooseAction` (one action), called by the engine in a loop per activation, with visibility recomputed after each action. No committed multi-step plans.
- Learned table records **once per activation** (situation at activation start), not once per action — even though actions are incremental.
- No abstract-action vocabulary — the generator produces concrete moves; the learned table scores their resulting *situations*.
- `playedBy` recorded as optional metadata, not a core mechanism.
- All games feed the knowledge base, regardless of who played them.
- Aggression bias lives in bot evaluation code, never in the rules engine.
- Confidence-gated fallback to heuristic is mandatory for memory bots.
