// ============================================================
// Projection — score-without-mutating helper for evaluators
// ============================================================
// Evaluators score the *resulting* position of a candidate action
// (bot-design §1.2). They must not mutate the real game, so we deep-clone the
// state, apply the action via the real engine, and hand the result to the
// evaluator. Cloning the whole GameState every candidate is fine: states are
// tiny (≤16 ships, 127 tiles by reference) and the candidate set per action
// is small.

import { GameState, Action, ActionResult } from '../types';
import { applyAction } from '../engine';

// Deep clone of the mutable parts of GameState. The map is immutable and
// shared by reference (never mutated by the engine).
export function cloneState(state: GameState): GameState {
  return {
    map: state.map, // immutable, share by reference
    ships: state.ships.map(s => ({ ...s, coord: { ...s.coord } })),
    round: state.round,
    queue: state.queue.slice(),
    queueIndex: state.queueIndex,
    firstMoveFlag: state.firstMoveFlag,
    result: { ...state.result } as GameState['result'],
    breadcrumbs: {
      A: cloneCrumbs(state.breadcrumbs.A),
      B: cloneCrumbs(state.breadcrumbs.B),
    },
  };
}

function cloneCrumbs(crumbs: GameState['breadcrumbs']['A']): GameState['breadcrumbs']['A'] {
  const out: GameState['breadcrumbs']['A'] = {};
  for (const id of Object.keys(crumbs)) {
    const c = crumbs[id];
    out[id] = { ...c, lastSeenCoord: { ...c.lastSeenCoord } };
  }
  return out;
}

// Apply an action to a CLONE and return the resulting state (or null if the
// action was illegal on the clone, which should not happen for generated
// candidates but is handled defensively).
export function project(state: GameState, action: Action): GameState | null {
  const clone = cloneState(state);
  const res: ActionResult = applyAction(clone, action);
  return res.ok ? res.state : null;
}
