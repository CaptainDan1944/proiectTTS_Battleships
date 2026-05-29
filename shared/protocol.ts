// ============================================================
// Socket protocol (shared between backend and frontend)
// ============================================================
// Message shapes for the realtime match connection. Kept in shared so both
// ends compile against the same contract.

import { BotId, PlayerId, PlayerView, Action, MatchResult, InformationLevel } from './types';

// Who controls each seat in a match.
export type Controller = 'human' | BotId;

// One row in the post-match game log (shared between server and client).
// Bot moves carry the score the bot itself computed; human moves carry what
// the bot WOULD have scored that action, so the numbers are comparable.
//
// The optional diagnostic fields help debugging "why didn't the bot attack?"
// questions: shipCoord pins down where the ship was; attackOptionsCount tells
// us whether attacks were even in the legal-action set; bestAttackScore tells
// us what the best available attack would have scored (so we can see whether
// it was rejected or absent).
export interface LogEntry {
  round: number;
  seat: PlayerId;
  actor: Controller;
  shipId: string;
  shipClass: string;
  shipCoord?: { q: number; r: number };
  action: Action;
  score: number;
  stayScore: number;
  attackOptionsCount?: number;
  bestAttackScore?: number;
}

export interface MatchConfig {
  playerA: Controller;
  playerB: Controller;
  seed?: number;            // optional, for reproducible matches
}

// The role a connected client plays in a match.
export type ClientRole =
  | { kind: 'player'; seat: PlayerId }
  | { kind: 'spectator' };

// Spectator view selection (rules: A-fog / B-fog / omniscient).
export type SpectateView = 'A' | 'B' | 'omniscient';

// ---- Client -> Server events ----
export interface ClientToServer {
  // Create a new match with the given config; server replies with 'matchCreated'.
  createMatch: (config: MatchConfig) => void;
  // Join an existing match as player seat or spectator.
  joinMatch: (data: { matchId: string; asSpectator: boolean }) => void;
  // A human player submits one action for the currently activating ship.
  submitAction: (data: { matchId: string; action: Action }) => void;
  // Spectator controls.
  spectatorStep: (data: { matchId: string }) => void;            // advance one action
  spectatorAutoplay: (data: { matchId: string; on: boolean; stepMs: number }) => void;
}

// ---- Server -> Client events ----
export interface ServerToClient {
  matchCreated: (data: { matchId: string; config: MatchConfig }) => void;
  // The view for this client (fogged to its seat, or chosen spectator view).
  // For spectators the server sends all three so the client can toggle locally.
  state: (data: {
    matchId: string;
    round: number;
    result: MatchResult;
    activatingShipId: string | null;
    // The view(s) this client is entitled to:
    playerView?: PlayerView;                       // for a player seat
    spectatorViews?: Record<SpectateView, PlayerView>; // for spectators
    // Whose turn it is and whether THIS client must act now.
    awaitingHuman: boolean;
    awaitingSeat: PlayerId | null;
  }) => void;
  error: (data: { message: string }) => void;
}