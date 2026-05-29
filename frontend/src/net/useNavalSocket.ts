import { useEffect, useRef, useState, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import {
  MatchConfig, PlayerView, MatchResult, SpectateView, PlayerId, Action,
} from '@naval/shared';

const SERVER_URL = 'http://localhost:3001';

export interface StatePayload {
  matchId: string;
  round: number;
  result: MatchResult;
  activatingShipId: string | null;
  playerView?: PlayerView;
  spectatorViews?: Record<SpectateView, PlayerView>;
  awaitingHuman: boolean;
  awaitingSeat: PlayerId | null;
}

export function useNavalSocket() {
  const socketRef = useRef<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [state, setState] = useState<StatePayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const socket = io(SERVER_URL, { transports: ['websocket'] });
    socketRef.current = socket;
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('matchCreated', (data: { matchId: string; config: MatchConfig }) => {
      setMatchId(data.matchId);
    });
    socket.on('state', (data: StatePayload) => setState(data));
    socket.on('error', (data: { message: string }) => setError(data.message));
    return () => { socket.disconnect(); };
  }, []);

  const createMatch = useCallback((config: MatchConfig) => {
    setError(null);
    socketRef.current?.emit('createMatch', config);
  }, []);

  const joinMatch = useCallback((id: string, asSpectator: boolean) => {
    socketRef.current?.emit('joinMatch', { matchId: id, asSpectator });
  }, []);

  const submitAction = useCallback((id: string, action: Action) => {
    socketRef.current?.emit('submitAction', { matchId: id, action });
  }, []);

  const spectatorStep = useCallback((id: string) => {
    socketRef.current?.emit('spectatorStep', { matchId: id });
  }, []);

  const spectatorAutoplay = useCallback((id: string, on: boolean, stepMs: number) => {
    socketRef.current?.emit('spectatorAutoplay', { matchId: id, on, stepMs });
  }, []);

  return {
    connected, matchId, state, error,
    createMatch, joinMatch, submitAction, spectatorStep, spectatorAutoplay,
  };
}
