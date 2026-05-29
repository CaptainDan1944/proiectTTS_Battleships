import { PlayerView, ShipClass } from '@naval/shared';

const DOT: Record<ShipClass, string> = {
  destroyer: '#35d0e0',
  cruiser: '#ff9933',
  battleship: '#9aa0aa',
};

const LEAF_GREEN = '#15b31b';
const ENEMY_RED = '#ff5a5a';

export function QueuePanel({ view }: { view: PlayerView | null }) {
  if (!view) return null;
  // Own ships aren't tagged with their class in the queue payload, so resolve
  // it by id from ownShips to color the dot like the map.
  const ownClassById = new Map(view.ownShips.map(s => [s.id, s.shipClass]));
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ opacity: 0.7, fontSize: 13, marginRight: 4 }}>Turn order:</span>
      {view.queue.map((q, i) => {
        const isOwn = q.display === 'own';
        const isSil = q.display === 'silhouette';
        const enemyCls = !isOwn && !isSil ? (q.display as { enemyClass: ShipClass }).enemyClass : null;
        const ownCls = isOwn ? ownClassById.get(q.shipId) ?? null : null;
        const cls = ownCls ?? enemyCls;
        const color = isSil ? 'transparent' : cls ? DOT[cls] : '#555b6b';
        // Active-ship border tracks friend/enemy like the map rings:
        // leaf-green if it's one of the viewer's ships, red if it's an enemy.
        const activeBorderColor = isOwn ? LEAF_GREEN : ENEMY_RED;
        return (
          <div key={q.shipId + i} title={isSil ? 'Unknown ship' : q.shipId}
            style={{
              width: 22, height: 22, borderRadius: '50%',
              background: color,
              border: q.isCurrentlyActivating
                ? `3px solid ${activeBorderColor}`
                : '2px solid #2a3346',
              opacity: isSil ? 0.5 : 1,
              boxShadow: q.isCurrentlyActivating ? `0 0 8px ${activeBorderColor}` : 'none',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
            {isSil ? <span style={{ color: '#888', fontSize: 14 }}>?</span> : null}
          </div>
        );
      })}
    </div>
  );
}