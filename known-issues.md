# Known Issues & Tuning Log

*Honest record of what works, what doesn't, and what's deferred. Updated as the build progresses.*

---

## Halsey (heuristic bot) — playable, tuning pending

**Status:** functional and decisive, not yet well-balanced.

### Fixed
- **Bots never engaged (wandered to the 40-round cap).** Cause: `viewExtensionValue` returned a flat constant when no enemy was visible, swamping the closure signal; closure weight (0.5) was far too weak to produce a per-hex gradient. Fix: rewrote `viewExtensionValue` to reward genuinely advancing the vision frontier (real gradient), and raised the closure weight to 8.0. Result: annihilation rate 6% → 83% (vs random), avg match length 40 → 27 rounds.

### Open (deferred — balance/quality, not blocking)
1. **Halsey barely beats random (≈53/47).** A competent heuristic should dominate random play. The attack logic works (Halsey takes ~45% of offered attacks; the rest are repositioning or the target moved), so the issue is scorer *quality* — likely the melee feature weights (damage vs. danger vs. closure) are not yet balancing target selection and self-preservation well. This is exactly the hand-tuning the memory bots are meant to replace.
2. **Halsey vs Halsey is 100/0 in favour of player A, independent of the initiative flag.** Confirmed NOT a turn-order or deployment-symmetry issue (deployment is a verified exact 180° mirror; A wins whether it moves first or second). The game is close through round ~4 (A is sometimes *behind*), then A snowballs. Root cause is a subtle, systematic asymmetry in midgame melee scoring — to be found move-by-move using the spectator step mode once the frontend exists. Determinism (100/0, not ~70/30) points to a reproducible logic asymmetry rather than noise.

### Why deferred
Halsey is already a coherent, aggressive opponent — good enough to play against and to serve as a provisional benchmark. The remaining issues are scorer tuning, which (a) is fiddly and open-ended, (b) is best driven by watching matches in the spectate/step UI we're about to build, and (c) is the precise limitation the learned (memory) bots exist to address. Tuning will resume with the spectator tools in hand.

### Tuning knobs
All weights live in one place: `WEIGHTS` in `shared/bots/evaluatorHeuristic.ts`. The learned evaluator will later replace these with values derived from match outcomes.
