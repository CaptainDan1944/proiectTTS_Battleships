import { useEffect, useState } from 'react';
import { useNavalSocket } from './net/useNavalSocket';
import { Lobby } from './components/Lobby';
import { GameBoard } from './components/GameBoard';
import { QueuePanel } from './components/QueuePanel';
import { GameLog } from './components/GameLog';
import { MatchConfig, PlayerView, SpectateView, Action, MatchResult } from '@naval/shared';

type Screen = 'lobby' | 'play' | 'spectate';

export default function App() {
  const sock = useNavalSocket();
  const [screen, setScreen] = useState<Screen>('lobby');
  const [pendingSpectator, setPendingSpectator] = useState(false);
  const [specView, setSpecView] = useState<SpectateView>('omniscient');
  const [autoplay, setAutoplay] = useState(false);
  const [stepMs, setStepMs] = useState(1000);
  const [logOpen, setLogOpen] = useState(false);
  const [overlay, setOverlay] = useState<'none' | 'threat' | 'coverage'>('none');

  // When a match is created, join it (as player or spectator) and switch screen.
  useEffect(() => {
    if (sock.matchId && screen === 'lobby') {
      sock.joinMatch(sock.matchId, pendingSpectator);
      setScreen(pendingSpectator ? 'spectate' : 'play');
    }
  }, [sock.matchId]);

  // Drive autoplay on/off.
  useEffect(() => {
    if (screen !== 'spectate' || !sock.matchId) return;
    sock.spectatorAutoplay(sock.matchId, autoplay, stepMs);
  }, [autoplay, stepMs, screen, sock.matchId]);

  const start = (config: MatchConfig, asSpectator: boolean) => {
    setPendingSpectator(asSpectator);
    sock.createMatch(config);
  };

  const backToLobby = () => {
    if (sock.matchId) sock.spectatorAutoplay(sock.matchId, false, stepMs);
    setScreen('lobby');
    setAutoplay(false);
    window.location.reload(); // simplest clean reset for localhost
  };

  if (screen === 'lobby') {
    return (
      <div>
        <ConnBadge connected={sock.connected} />
        <Lobby onStart={start} />
        {sock.error && <ErrorBar msg={sock.error} />}
      </div>
    );
  }

  const st = sock.state;
  const playerView: PlayerView | null = st?.playerView ?? null;
  const specViews = st?.spectatorViews ?? null;
  const activeView: PlayerView | null =
    screen === 'play' ? playerView : (specViews ? specViews[specView] : null);

  const result: MatchResult = st?.result ?? { kind: 'ongoing' };
  const myTurn = screen === 'play' && !!st?.awaitingHuman;

  const onAction = (action: Action) => {
    if (sock.matchId) sock.submitAction(sock.matchId, action);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <ConnBadge connected={sock.connected} />
      {/* Top bar */}
      <div style={{ padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 16,
        borderBottom: '1px solid #1c2740', flexWrap: 'wrap' }}>
        <button onClick={backToLobby} style={btn()}>← Lobby</button>
        <strong>Round {st?.round ?? '-'}</strong>
        <QueuePanel view={activeView} />
        <button onClick={() => setLogOpen(true)} style={{ ...btn(), marginLeft: 8 }}>Show Log</button>
        <button
          onClick={() => setOverlay(o => o === 'threat' ? 'none' : 'threat')}
          style={btn(overlay === 'threat')}
        >Threat Map</button>
        <button
          onClick={() => setOverlay(o => o === 'coverage' ? 'none' : 'coverage')}
          style={btn(overlay === 'coverage')}
        >Offense Map</button>
        {screen === 'play' && (
          <span style={{ marginLeft: 'auto', color: myTurn ? '#ffd54a' : '#8a93a6' }}>
            {result.kind === 'ongoing'
              ? (myTurn ? 'Your move — click an adjacent tile to move, an enemy in range to attack, or Next Ship to skip'
                        : 'Opponent thinking…')
              : ''}
          </span>
        )}
      </div>

      {/* Player action bar — placed ABOVE the board so it isn't pushed off-screen by the flex:1 board container. */}
      {screen === 'play' && myTurn && result.kind === 'ongoing' && (
        <div style={{ padding: '8px 16px', borderBottom: '1px solid #1c2740', display: 'flex', gap: 12 }}>
          <button onClick={() => onAction({ type: 'end' })} style={btn()}>Next Ship ⏭</button>
        </div>
      )}

      {/* Spectator controls */}
      {screen === 'spectate' && (
        <div style={{ padding: '8px 16px', display: 'flex', gap: 12, alignItems: 'center',
          borderBottom: '1px solid #1c2740', flexWrap: 'wrap' }}>
          <span style={{ opacity: 0.7 }}>View:</span>
          {(['A', 'B', 'omniscient'] as SpectateView[]).map(v => (
            <button key={v} onClick={() => setSpecView(v)}
              style={btn(specView === v)}>
              {v === 'omniscient' ? 'Omniscient' : `Player ${v} fog`}
            </button>
          ))}
          <span style={{ width: 16 }} />
          <button onClick={() => sock.matchId && sock.spectatorStep(sock.matchId)}
            disabled={autoplay} style={btn()}>Step ▶</button>
          <button onClick={() => setAutoplay(a => !a)} style={btn(autoplay)}>
            {autoplay ? '⏸ Pause' : '▶ Autoplay'}
          </button>
          <span style={{ opacity: 0.7 }}>Speed:</span>
          {[200, 500, 1000, 2000].map(ms => (
            <button key={ms} onClick={() => setStepMs(ms)} style={btn(stepMs === ms)}>
              {ms / 1000}s
            </button>
          ))}
        </div>
      )}

      {/* Board */}
      <div style={{ flex: 1, position: 'relative' }}>
        <GameBoard
          view={activeView}
          interactive={myTurn}
          activatingShipId={st?.activatingShipId ?? null}
          onAction={onAction}
          overlay={overlay}
        />
        {result.kind !== 'ongoing' && (
          <ResultOverlay
            result={result}
            onBack={backToLobby}
            onShowLog={() => setLogOpen(true)}
          />
        )}
      </div>

      {logOpen && sock.matchId && (
        <GameLog matchId={sock.matchId} onClose={() => setLogOpen(false)} />
      )}

      {sock.error && <ErrorBar msg={sock.error} />}
    </div>
  );
}

function ResultOverlay({ result, onBack, onShowLog }: { result: MatchResult; onBack: () => void; onShowLog: () => void }) {
  const text = result.kind === 'win'
    ? `Player ${result.winner} wins (${result.reason})`
    : result.kind === 'draw' ? `Draw (${result.reason})` : '';
  return (
    <div style={{
      position: 'absolute', inset: 0, background: 'rgba(8,12,24,0.82)',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18,
    }}>
      <h1>{text}</h1>
      <div style={{ display: 'flex', gap: 12 }}>
        <button onClick={onShowLog} style={{ ...btn(), padding: '12px 24px', fontSize: 16 }}>View Game Log</button>
        <button onClick={onBack} style={{ ...btn(), padding: '12px 24px', fontSize: 16 }}>Back to Lobby</button>
      </div>
    </div>
  );
}

function ConnBadge({ connected }: { connected: boolean }) {
  return (
    <div style={{ position: 'fixed', top: 8, right: 10, fontSize: 12,
      color: connected ? '#57d977' : '#e05555', zIndex: 50 }}>
      {connected ? '● connected' : '● disconnected'}
    </div>
  );
}

function ErrorBar({ msg }: { msg: string }) {
  return (
    <div style={{ position: 'fixed', bottom: 10, left: '50%', transform: 'translateX(-50%)',
      background: '#5a1f1f', color: '#ffd7d7', padding: '8px 16px', borderRadius: 8, zIndex: 50 }}>
      {msg}
    </div>
  );
}

function btn(active = false): React.CSSProperties {
  return {
    padding: '7px 13px', borderRadius: 8, fontSize: 14, cursor: 'pointer',
    background: active ? '#2d6cdf' : '#1a2436', color: '#e6ecf5',
    border: active ? '2px solid #6c9bff' : '2px solid #2a3346',
  };
}