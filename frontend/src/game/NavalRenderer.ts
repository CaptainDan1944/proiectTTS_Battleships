// ============================================================
// NavalRenderer — Pixi.js hex map renderer for the naval game
// ============================================================
// Fresh, minimal renderer (not the warfront one) sharing the same flat-top
// axial hex math. Draws water/island tiles, colored-dot ships, fog shading,
// HP bars, and movement/attack highlights. Emits click events by hex.

import * as PIXI from 'pixi.js';
import {
  PlayerView, HexCoord, EnemyView, MapTile, ShipClass, SHIP_STATS,
  hexToPixel, hexCorners, hexId, hexDistance,
  computeThreatMap, computeCoverageMap,
} from '@naval/shared';

const HEX_SIZE = 34;

// Ship dot colors (placeholders per request; swap for sprites later).
const SHIP_COLORS: Record<ShipClass, number> = {
  destroyer: 0x35d0e0,   // cyan
  cruiser: 0xff9933,     // orange
  battleship: 0x9aa0aa,  // grey
};

const COLORS = {
  water: 0x1b3a5b,           // unspotted water (fogged)
  waterSpotted: 0x2f5d8a,    // lighter: currently in friendly view range
  waterHover: 0x24507d,
  island: 0x4a4636,
  islandEdge: 0x2c2a20,
  gridLine: 0x0e1f33,
  fog: 0x0b1020,
  ownRing: 0x15b31b,        // leaf green
  enemyRing: 0xff5a5a,
  breadcrumbRing: 0xb08bd8,
  moveHi: 0x7be0a0,
  attackHi: 0xff7a7a,
  selected: 0xffd54a,
  hpBack: 0x222a38,
  hpGood: 0x57d977,
  hpLow: 0xe05555,
  viewRangeBorder: 0xe8d24a,   // yellow — view range perimeter
  shootRangeBorder: 0xe05555,  // red — attack range perimeter
};

// Interpolate yellow (safe, 0 damage) → orange → red (lethal, 15+ damage) for
// the threat-map overlay. Linear in RGB; clamped at the endpoints.
function threatColor(threat: number): number {
  const t = Math.max(0, Math.min(1, threat / 15));
  // Yellow #e8d24a → Red #e05555.
  // Channel-wise lerp: R 0xe8→0xe0, G 0xd2→0x55, B 0x4a→0x55.
  const r = Math.round(0xe8 + (0xe0 - 0xe8) * t);
  const g = Math.round(0xd2 + (0x55 - 0xd2) * t);
  const b = Math.round(0x4a + (0x55 - 0x4a) * t);
  return (r << 16) | (g << 8) | b;
}

// Interpolate pale (no friendly fire, 0) → deep green (heavy fire, 15+) for the
// offense/coverage overlay — highlights killzones where the fleet concentrates
// fire. Pale slate #2a3346 → leaf green #15b31b.
function coverageColor(cov: number): number {
  const t = Math.max(0, Math.min(1, cov / 15));
  const r = Math.round(0x2a + (0x15 - 0x2a) * t);
  const g = Math.round(0x33 + (0xb3 - 0x33) * t);
  const b = Math.round(0x46 + (0x1b - 0x46) * t);
  return (r << 16) | (g << 8) | b;
}

export type HexClickHandler = (coord: HexCoord) => void;

export class NavalRenderer {
  app: PIXI.Application;
  private root: PIXI.Container;
  private tileLayer: PIXI.Container;
  private hiLayer: PIXI.Container;
  private shipLayer: PIXI.Container;
  private onHexClick: HexClickHandler | null = null;
  private moveTargets = new Set<string>();
  private attackTargetCoords = new Set<string>();
  private selectedCoord: string | null = null;
  private overlay: 'none' | 'threat' | 'coverage' = 'none';

  constructor(container: HTMLElement) {
    this.app = new PIXI.Application({
      background: COLORS.fog,
      antialias: true,
      resizeTo: container,
    });
    container.appendChild(this.app.view as HTMLCanvasElement);

    this.root = new PIXI.Container();
    this.tileLayer = new PIXI.Container();
    this.hiLayer = new PIXI.Container();
    this.shipLayer = new PIXI.Container();
    this.root.addChild(this.tileLayer, this.hiLayer, this.shipLayer);
    this.app.stage.addChild(this.root);
  }

  setHexClickHandler(h: HexClickHandler) { this.onHexClick = h; }
  setOverlay(mode: 'none' | 'threat' | 'coverage') { this.overlay = mode; }

  setHighlights(opts: { moveTargets?: HexCoord[]; attackCoords?: HexCoord[]; selected?: HexCoord | null }) {
    this.moveTargets = new Set((opts.moveTargets ?? []).map(hexId));
    this.attackTargetCoords = new Set((opts.attackCoords ?? []).map(hexId));
    this.selectedCoord = opts.selected ? hexId(opts.selected) : null;
  }

  // Center the map in the current canvas.
  private recenter() {
    const w = this.app.renderer.width;
    const h = this.app.renderer.height;
    this.root.x = w / 2;
    this.root.y = h / 2;
  }

  // Full redraw from a player/spectator view.
  render(view: PlayerView) {
    this.recenter();
    this.tileLayer.removeChildren();
    this.hiLayer.removeChildren();
    this.shipLayer.removeChildren();

    if (this.overlay === 'threat') {
      // Threat-map mode: color water tiles by enemy damage potential.
      // Yellow ≈ 0 damage (safe), red at 15+ damage. Islands stay normal.
      const threat = computeThreatMap(view);
      for (const tile of view.map.tiles) {
        const t = threat.get(hexId(tile.coord)) ?? 0;
        this.drawOverlayTile(tile, threatColor(t));
      }
    } else if (this.overlay === 'coverage') {
      // Offense-map mode: color water tiles by FRIENDLY damage potential.
      // Pale ≈ 0 (no fire), deep green at 15+ (killzone). Islands stay normal.
      const cov = computeCoverageMap(view);
      for (const tile of view.map.tiles) {
        const c = cov.get(hexId(tile.coord)) ?? 0;
        this.drawOverlayTile(tile, coverageColor(c));
      }
    } else {
      // Normal fog-of-war shading.
      const spotted = new Set(view.visibleTiles);
      for (const tile of view.map.tiles) {
        this.drawTile(tile, spotted.has(hexId(tile.coord)));
      }
    }

    // Highlights (under ships).
    for (const key of this.moveTargets) this.drawHighlightRing(key, COLORS.moveHi);
    for (const key of this.attackTargetCoords) this.drawHighlightRing(key, COLORS.attackHi);
    if (this.selectedCoord) this.drawHighlightRing(this.selectedCoord, COLORS.selected, 3);

    // Range perimeters for the ACTIVATING friendly ship only (keeps the map
    // readable): yellow = view range, red = attack range.
    const activeOwn = view.ownShips.find(s => s.id === view.activatingShipId);
    if (activeOwn) {
      const st = SHIP_STATS[activeOwn.shipClass];
      this.drawRangeBorder(activeOwn.coord, st.viewRange, COLORS.viewRangeBorder, view.map);
      this.drawRangeBorder(activeOwn.coord, st.attackRange, COLORS.shootRangeBorder, view.map);
    }

    // Own ships.
    for (const s of view.ownShips) {
      this.drawShip(s.coord, s.shipClass, s.hp, SHIP_STATS[s.shipClass].maxHp, COLORS.ownRing, false);
    }
    // Enemy ships (live or breadcrumbed only; unknown not drawn on map).
    for (const e of view.enemies) {
      if (e.coord === null || e.shipClass === null) continue;
      const faded = e.visibility === 'breadcrumbed';
      this.drawShip(
        e.coord, e.shipClass, e.hp ?? 0, SHIP_STATS[e.shipClass].maxHp,
        faded ? COLORS.breadcrumbRing : COLORS.enemyRing, faded
      );
    }
  }

  private px(coord: HexCoord) { return hexToPixel(coord, HEX_SIZE); }

  // Draw a thin border along the OUTER perimeter of the set of tiles within
  // `range` hexes of `center`. We draw, for each in-range tile, only the edges
  // shared with a tile that is OUT of range — yielding a clean outline rather
  // than a filled blob. Cheap for small ranges.
  private drawRangeBorder(center: HexCoord, range: number, color: number, map: PlayerView['map']) {
    if (range <= 0) return;
    const inRange = (c: HexCoord) => hexDistance(center, c) <= range;
    const g = new PIXI.Graphics();
    g.lineStyle(2, color, 0.7);
    // Flat-top neighbor directions matching hexCorners' edge between corner i and i+1.
    const dirs: HexCoord[] = [
      { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
      { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
    ];
    // EDGE_TO_NEIGHBOR_DIR mapping (from warfront renderer): edge i sits between
    // corner i and i+1; the neighbor across edge i is dirs[edgeToDir[i]].
    const edgeToDir = [0, 5, 4, 3, 2, 1];
    for (const tile of map.tiles) {
      if (!inRange(tile.coord)) continue;
      const { x, y } = this.px(tile.coord);
      const corners = hexCorners({ x: 0, y: 0 }, HEX_SIZE - 1);
      for (let edge = 0; edge < 6; edge++) {
        const d = dirs[edgeToDir[edge]];
        const neighbor = { q: tile.coord.q + d.q, r: tile.coord.r + d.r };
        if (inRange(neighbor)) continue; // interior edge, skip
        const a = corners[edge];
        const b = corners[(edge + 1) % 6];
        g.moveTo(x + a.x, y + a.y);
        g.lineTo(x + b.x, y + b.y);
      }
    }
    this.hiLayer.addChild(g);
  }

  // Overlay-mode tile: islands rendered normally, water filled with the given
  // overlay color (threat or coverage). Shared by both map overlays.
  private drawOverlayTile(tile: MapTile, overlayFill: number) {
    const { x, y } = this.px(tile.coord);
    const g = new PIXI.Graphics();
    const corners = hexCorners({ x: 0, y: 0 }, HEX_SIZE - 1);
    const isIsland = tile.terrain === 'island';
    const fill = isIsland ? COLORS.island : overlayFill;
    g.lineStyle(1, COLORS.gridLine, 1);
    g.beginFill(fill);
    g.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < corners.length; i++) g.lineTo(corners[i].x, corners[i].y);
    g.closePath();
    g.endFill();
    if (isIsland) {
      g.lineStyle(2, COLORS.islandEdge, 1);
      g.drawCircle(0, 0, HEX_SIZE * 0.35);
    }
    g.x = x; g.y = y;
    g.eventMode = 'static';
    g.cursor = isIsland ? 'default' : 'pointer';
    g.on('pointertap', () => { if (this.onHexClick) this.onHexClick(tile.coord); });
    this.tileLayer.addChild(g);
  }

  private drawTile(tile: MapTile, spotted: boolean) {
    const { x, y } = this.px(tile.coord);
    const g = new PIXI.Graphics();
    const corners = hexCorners({ x: 0, y: 0 }, HEX_SIZE - 1);
    const isIsland = tile.terrain === 'island';
    const fill = isIsland ? COLORS.island : (spotted ? COLORS.waterSpotted : COLORS.water);
    g.lineStyle(1, COLORS.gridLine, 1);
    g.beginFill(fill);
    g.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < corners.length; i++) g.lineTo(corners[i].x, corners[i].y);
    g.closePath();
    g.endFill();
    if (isIsland) {
      g.lineStyle(2, COLORS.islandEdge, 1);
      g.drawCircle(0, 0, HEX_SIZE * 0.35);
    }
    g.x = x; g.y = y;
    g.eventMode = 'static';
    g.cursor = isIsland ? 'default' : 'pointer';
    g.on('pointertap', () => { if (this.onHexClick) this.onHexClick(tile.coord); });
    this.tileLayer.addChild(g);
  }

  private drawHighlightRing(key: string, color: number, width = 4) {
    const [q, r] = key.split(',').map(Number);
    const { x, y } = this.px({ q, r });
    const g = new PIXI.Graphics();
    const corners = hexCorners({ x: 0, y: 0 }, HEX_SIZE - 2);
    g.lineStyle(width, color, 0.9);
    g.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < corners.length; i++) g.lineTo(corners[i].x, corners[i].y);
    g.closePath();
    g.x = x; g.y = y;
    this.hiLayer.addChild(g);
  }

  private drawShip(
    coord: HexCoord, shipClass: ShipClass, hp: number, maxHp: number,
    ringColor: number, faded: boolean
  ) {
    const { x, y } = this.px(coord);
    const c = new PIXI.Container();
    c.x = x; c.y = y;
    c.alpha = faded ? 0.55 : 1;

    const dot = new PIXI.Graphics();
    dot.beginFill(SHIP_COLORS[shipClass]);
    dot.lineStyle(3, ringColor, 1);
    const radius = shipClass === 'battleship' ? 15 : shipClass === 'cruiser' ? 12 : 9;
    dot.drawCircle(0, 0, radius);
    dot.endFill();
    c.addChild(dot);

    // HP bar above the dot.
    const barW = 26, barH = 4, yOff = -radius - 8;
    const back = new PIXI.Graphics();
    back.beginFill(COLORS.hpBack); back.drawRect(-barW / 2, yOff, barW, barH); back.endFill();
    c.addChild(back);
    const frac = Math.max(0, Math.min(1, hp / maxHp));
    const fill = new PIXI.Graphics();
    fill.beginFill(frac > 0.34 ? COLORS.hpGood : COLORS.hpLow);
    fill.drawRect(-barW / 2, yOff, barW * frac, barH);
    fill.endFill();
    c.addChild(fill);

    // Make the ship clickable too (forwards to its hex).
    c.eventMode = 'static';
    c.cursor = 'pointer';
    c.on('pointertap', () => { if (this.onHexClick) this.onHexClick(coord); });

    this.shipLayer.addChild(c);
  }

  destroy() {
    this.app.destroy(true, { children: true });
  }
}