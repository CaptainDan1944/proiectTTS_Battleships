import { useEffect, useRef, useState } from 'react';
import { NavalRenderer } from '../game/NavalRenderer';
import {
  PlayerView, HexCoord, Action, hexId, hexDistance, SHIP_STATS, EnemyView,
} from '@naval/shared';

interface Props {
  view: PlayerView | null;
  // When interactive (human's turn), clicking issues actions via onAction.
  interactive: boolean;
  activatingShipId: string | null;
  onAction?: (action: Action) => void;
  overlay?: 'none' | 'threat' | 'coverage';
}

// Translate a click on the board into an action, given what the human selected.
// Model: the activating ship is implicitly selected (it's your turn). Clicking
// an adjacent water tile = move; clicking an in-range enemy = attack.
export function GameBoard({ view, interactive, activatingShipId, onAction, overlay = 'none' }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<NavalRenderer | null>(null);
  const [, force] = useState(0);

  // Mount renderer once.
  useEffect(() => {
    if (!hostRef.current) return;
    const r = new NavalRenderer(hostRef.current);
    rendererRef.current = r;
    return () => { r.destroy(); rendererRef.current = null; };
  }, []);

  // Wire click handler whenever deps change.
  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    r.setHexClickHandler((coord: HexCoord) => {
      if (!interactive || !view || !onAction || !activatingShipId) return;
      const ship = view.ownShips.find(s => s.id === activatingShipId);
      if (!ship) return;

      // Attack? clicked tile holds an in-range, known enemy.
      const enemyHere = view.enemies.find(
        e => e.coord && hexId(e.coord) === hexId(coord) &&
          (e.visibility === 'live') // only attack things you actually see live
      );
      if (enemyHere) {
        const range = SHIP_STATS[ship.shipClass].attackRange;
        if (hexDistance(ship.coord, coord) <= range && ship.mp >= 2) {
          onAction({ type: 'attack', targetShipId: enemyHere.shipId });
          return;
        }
      }
      // Move? adjacent water tile.
      if (hexDistance(ship.coord, coord) === 1 && ship.mp >= 1) {
        onAction({ type: 'move', to: coord });
        return;
      }
    });
  }, [interactive, view, onAction, activatingShipId]);

  // Render whenever the view changes; compute highlights for the active ship.
  useEffect(() => {
    const r = rendererRef.current;
    if (!r || !view) return;

    let moveTargets: HexCoord[] = [];
    let attackCoords: HexCoord[] = [];
    let selected: HexCoord | null = null;

    if (interactive && activatingShipId) {
      const ship = view.ownShips.find(s => s.id === activatingShipId);
      if (ship) {
        selected = ship.coord;
        // Adjacent water tiles that are unoccupied.
        const occupied = new Set([
          ...view.ownShips.map(s => hexId(s.coord)),
          ...view.enemies.filter(e => e.coord).map(e => hexId(e.coord!)),
        ]);
        const tileByKey = new Map(view.map.tiles.map(t => [hexId(t.coord), t]));
        if (ship.mp >= 1) {
          for (const t of view.map.tiles) {
            if (t.terrain !== 'water') continue;
            if (hexDistance(ship.coord, t.coord) !== 1) continue;
            if (occupied.has(hexId(t.coord))) continue;
            moveTargets.push(t.coord);
          }
        }
        if (ship.mp >= 2) {
          const range = SHIP_STATS[ship.shipClass].attackRange;
          for (const e of view.enemies) {
            if (!e.coord || e.visibility !== 'live') continue;
            if (hexDistance(ship.coord, e.coord) <= range) attackCoords.push(e.coord);
          }
        }
      }
    }

    r.setHighlights({ moveTargets, attackCoords, selected });
    r.setOverlay(overlay);
    r.render(view);
    force(n => n + 1);
  }, [view, interactive, activatingShipId, overlay]);

  return <div ref={hostRef} style={{ width: '100%', height: '100%' }} />;
}