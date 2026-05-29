import { useState } from 'react';
import { BotId, MatchConfig, Controller, BOT_PROFILES } from '@naval/shared';

const BUILT_BOTS: BotId[] = ['Halsey', 'Nimitz', 'Random', 'Yamamoto']; // others not implemented yet
const ALL_BOTS: BotId[] = ['Halsey', 'Nimitz', 'Random', 'Yamamoto', 'Donitz', 'Claude', 'GPT', 'Gemini'];

type Mode = 'play' | 'watch';

export function Lobby({ onStart }: { onStart: (config: MatchConfig, asSpectator: boolean) => void }) {
  const [mode, setMode] = useState<Mode>('play');
  const [opponent, setOpponent] = useState<BotId>('Halsey');
  const [botA, setBotA] = useState<BotId>('Halsey');
  const [botB, setBotB] = useState<BotId>('Halsey');

  const botButton = (b: BotId, selected: boolean, onClick: () => void) => {
    const built = BUILT_BOTS.includes(b);
    return (
      <button key={b} disabled={!built} onClick={onClick}
        style={{
          padding: '8px 14px', margin: 4, borderRadius: 8, cursor: built ? 'pointer' : 'not-allowed',
          background: selected ? '#2d6cdf' : '#1a2436', color: built ? '#e6ecf5' : '#5b6477',
          border: selected ? '2px solid #6c9bff' : '2px solid #2a3346', fontSize: 14,
        }}>
        {BOT_PROFILES[b].displayName}{!built ? ' (soon)' : ''}
      </button>
    );
  };

  const start = () => {
    if (mode === 'play') {
      const config: MatchConfig = { playerA: 'human', playerB: opponent };
      onStart(config, false);
    } else {
      const config: MatchConfig = { playerA: botA, playerB: botB };
      onStart(config, true);
    }
  };

  return (
    <div style={{ maxWidth: 640, margin: '60px auto', padding: 24 }}>
      <h1 style={{ marginBottom: 4 }}>Battlefleet</h1>
      <p style={{ opacity: 0.7, marginTop: 0 }}>T11 — naval combat strategy testbed</p>

      <div style={{ display: 'flex', gap: 8, margin: '20px 0' }}>
        <button onClick={() => setMode('play')}
          style={tab(mode === 'play')}>Play vs Bot</button>
        <button onClick={() => setMode('watch')}
          style={tab(mode === 'watch')}>Watch Bots</button>
      </div>

      {mode === 'play' ? (
        <div>
          <h3>Choose your opponent (you are Player A)</h3>
          <div>{ALL_BOTS.map(b => botButton(b, opponent === b, () => setOpponent(b)))}</div>
        </div>
      ) : (
        <div>
          <h3>Player A</h3>
          <div>{ALL_BOTS.map(b => botButton(b, botA === b, () => setBotA(b)))}</div>
          <h3 style={{ marginTop: 16 }}>Player B</h3>
          <div>{ALL_BOTS.map(b => botButton(b, botB === b, () => setBotB(b)))}</div>
        </div>
      )}

      <button onClick={start}
        style={{
          marginTop: 28, padding: '12px 28px', fontSize: 16, borderRadius: 10,
          background: '#2d6cdf', color: 'white', border: 'none', cursor: 'pointer',
        }}>
        {mode === 'play' ? 'Start Match' : 'Watch Match'}
      </button>
    </div>
  );
}

function tab(active: boolean): React.CSSProperties {
  return {
    padding: '10px 18px', borderRadius: 8, fontSize: 15, cursor: 'pointer',
    background: active ? '#2d6cdf' : '#1a2436', color: '#e6ecf5',
    border: active ? '2px solid #6c9bff' : '2px solid #2a3346',
  };
}