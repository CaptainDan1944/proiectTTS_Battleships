import { useEffect, useState } from 'react';
import { LogEntry, Action } from '@naval/shared';

const SERVER_URL = 'http://localhost:3001';

interface LogResponse {
  matchId: string;
  log: LogEntry[];
}

function describeAction(a: Action): string {
  if (a.type === 'end') return 'Next Ship (skip)';
  if (a.type === 'move') return `Move to (${a.to.q}, ${a.to.r})`;
  return `Attack ${a.targetShipId}`;
}

function scoreCell(score: number, stay: number) {
  // Highlight whether the move beat staying put, and by how much.
  const delta = score - stay;
  const color = delta > 0.1 ? '#15b31b' : delta < -0.1 ? '#e05555' : '#9aa0aa';
  const sign = delta >= 0 ? '+' : '';
  return (
    <span style={{ color, fontVariantNumeric: 'tabular-nums' }}>
      {score.toFixed(2)} <span style={{ opacity: 0.6, fontSize: 11 }}>
        (stay {stay.toFixed(2)}, {sign}{delta.toFixed(2)})
      </span>
    </span>
  );
}

// Show how many legal attack options the bot had and what the best one would
// have scored. "0" means no attacks were even available — usually a fog or
// out-of-range issue. A high best-attack score that the bot didn't take means
// the heuristic rejected it in favor of something it considered better.
function attackCell(count: number | undefined, best: number | undefined) {
  if (count === undefined) return <span style={{ opacity: 0.4 }}>—</span>;
  if (count === 0) return <span style={{ opacity: 0.5, fontVariantNumeric: 'tabular-nums' }}>0</span>;
  const bestStr = best === undefined ? '?' : best.toFixed(1);
  return (
    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
      {count} <span style={{ opacity: 0.6, fontSize: 11 }}>(best {bestStr})</span>
    </span>
  );
}

export function GameLog({ matchId, onClose }: { matchId: string; onClose: () => void }) {
  const [data, setData] = useState<LogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const fetchLog = () => {
      fetch(`${SERVER_URL}/match/${matchId}/log`)
        .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then(j => { if (!cancelled) setData(j); })
        .catch(e => { if (!cancelled) setError(String(e)); });
    };
    fetchLog();
    // Refresh while the panel is open so a mid-game view stays current.
    const interval = setInterval(fetchLog, 1500);
    return () => { cancelled = true; clearInterval(interval); };
  }, [matchId]);

  // Group entries by round for readability.
  const byRound = new Map<number, LogEntry[]>();
  if (data) {
    for (const e of data.log) {
      if (!byRound.has(e.round)) byRound.set(e.round, []);
      byRound.get(e.round)!.push(e);
    }
  }
  const rounds = [...byRound.keys()].sort((a, b) => a - b);

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(8,12,24,0.92)',
      display: 'flex', flexDirection: 'column', zIndex: 100, padding: 24,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>Game Log</h2>
        <span style={{ opacity: 0.7, fontSize: 13 }}>
          {data ? `${data.log.length} actions across ${rounds.length} rounds` : ''}
        </span>
        <button onClick={onClose} style={{
          marginLeft: 'auto', padding: '8px 16px', borderRadius: 8,
          background: '#1a2436', color: '#e6ecf5', border: '2px solid #2a3346',
          cursor: 'pointer', fontSize: 14,
        }}>Close</button>
      </div>

      {error && <div style={{ color: '#ff7a7a' }}>Error loading log: {error}</div>}
      {!data && !error && <div style={{ opacity: 0.7 }}>Loading…</div>}

      <div style={{ flex: 1, overflowY: 'auto', borderTop: '1px solid #1c2740', paddingTop: 12 }}>
        {rounds.map(r => (
          <div key={r} style={{ marginBottom: 18 }}>
            <h3 style={{ margin: '4px 0', color: '#9ad3ff' }}>Round {r}</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', opacity: 0.7 }}>
                  <th style={th}>Seat</th>
                  <th style={th}>Actor</th>
                  <th style={th}>Ship</th>
                  <th style={th}>From</th>
                  <th style={th}>Action</th>
                  <th style={th}>Score</th>
                  <th style={th} title="legal attack options at decision time / best attack score">Atk opts</th>
                </tr>
              </thead>
              <tbody>
                {byRound.get(r)!.map((e, i) => (
                  <tr key={i} style={{ borderTop: '1px solid #15203a' }}>
                    <td style={td}>{e.seat}</td>
                    <td style={td}>{e.actor}</td>
                    <td style={td}>{e.shipClass} <span style={{ opacity: 0.55 }}>({e.shipId})</span></td>
                    <td style={td}>{e.shipCoord ? `(${e.shipCoord.q},${e.shipCoord.r})` : ''}</td>
                    <td style={td}>{describeAction(e.action)}</td>
                    <td style={td}>{scoreCell(e.score, e.stayScore)}</td>
                    <td style={td}>{attackCell(e.attackOptionsCount, e.bestAttackScore)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}

const th: React.CSSProperties = { padding: '4px 10px', fontWeight: 'normal' };
const td: React.CSSProperties = { padding: '4px 10px' };