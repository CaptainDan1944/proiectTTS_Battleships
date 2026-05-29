// ============================================================
// Hex Grid Utilities (Axial Coordinates, flat-top)
// ============================================================
// Lifted from the warfront codebase (proven). Region helpers removed;
// hex line / line-of-sight added for naval fog of war (rules §5.2).
// Reference: https://www.redblobgames.com/grids/hexagons/

export interface HexCoord {
  q: number;
  r: number;
}

// --- Coordinate operations ---

export function hexEqual(a: HexCoord, b: HexCoord): boolean {
  return a.q === b.q && a.r === b.r;
}

export function hexAdd(a: HexCoord, b: HexCoord): HexCoord {
  return { q: a.q + b.q, r: a.r + b.r };
}

export function hexSubtract(a: HexCoord, b: HexCoord): HexCoord {
  return { q: a.q - b.q, r: a.r - b.r };
}

// The six directions in axial coordinates (flat-top hex)
export const HEX_DIRECTIONS: HexCoord[] = [
  { q: 1, r: 0 },   // east
  { q: 1, r: -1 },  // northeast
  { q: 0, r: -1 },  // northwest
  { q: -1, r: 0 },  // west
  { q: -1, r: 1 },  // southwest
  { q: 0, r: 1 },   // southeast
];

export function hexNeighbor(hex: HexCoord, direction: number): HexCoord {
  return hexAdd(hex, HEX_DIRECTIONS[direction]);
}

export function hexNeighbors(hex: HexCoord): HexCoord[] {
  return HEX_DIRECTIONS.map(dir => hexAdd(hex, dir));
}

// --- Distance ---

export function hexDistance(a: HexCoord, b: HexCoord): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

// --- Pixel conversion (flat-top hexagons) ---

export function hexToPixel(hex: HexCoord, size: number): { x: number; y: number } {
  const x = size * (3 / 2 * hex.q);
  const y = size * (Math.sqrt(3) / 2 * hex.q + Math.sqrt(3) * hex.r);
  return { x, y };
}

export function pixelToHex(x: number, y: number, size: number): HexCoord {
  const q = (2 / 3 * x) / size;
  const r = (-1 / 3 * x + Math.sqrt(3) / 3 * y) / size;
  return hexRound({ q, r });
}

function hexRound(hex: { q: number; r: number }): HexCoord {
  const s = -hex.q - hex.r;
  let rq = Math.round(hex.q);
  let rr = Math.round(hex.r);
  const rs = Math.round(s);

  const qDiff = Math.abs(rq - hex.q);
  const rDiff = Math.abs(rr - hex.r);
  const sDiff = Math.abs(rs - s);

  if (qDiff > rDiff && qDiff > sDiff) {
    rq = -rr - rs;
  } else if (rDiff > sDiff) {
    rr = -rq - rs;
  }

  return { q: rq, r: rr };
}

// --- Hex corner vertices (for rendering) ---

export function hexCorners(center: { x: number; y: number }, size: number): { x: number; y: number }[] {
  const corners: { x: number; y: number }[] = [];
  for (let i = 0; i < 6; i++) {
    const angleDeg = 60 * i; // flat-top starts at 0°
    const angleRad = (Math.PI / 180) * angleDeg;
    corners.push({
      x: center.x + size * Math.cos(angleRad),
      y: center.y + size * Math.sin(angleRad),
    });
  }
  return corners;
}

// --- Hex ID helpers ---

export function hexId(coord: HexCoord): string {
  return `${coord.q},${coord.r}`;
}

export function parseHexId(id: string): HexCoord {
  const [q, r] = id.split(',').map(Number);
  return { q, r };
}

// --- Ring and spiral (used to build the big-hexagon map) ---

export function hexRing(center: HexCoord, radius: number): HexCoord[] {
  if (radius === 0) return [center];

  const results: HexCoord[] = [];
  let hex = center;

  for (let i = 0; i < radius; i++) {
    hex = hexNeighbor(hex, 4); // move southwest
  }

  for (let side = 0; side < 6; side++) {
    for (let step = 0; step < radius; step++) {
      results.push(hex);
      hex = hexNeighbor(hex, side);
    }
  }

  return results;
}

export function hexSpiral(center: HexCoord, radius: number): HexCoord[] {
  const results: HexCoord[] = [center];
  for (let r = 1; r <= radius; r++) {
    results.push(...hexRing(center, r));
  }
  return results;
}

// --- Line of sight (new for naval) ---
// Standard hex line drawing via cube lerp. Returns every hex the straight
// line from a to b passes through, inclusive of both endpoints. Used by
// visibility (rules §5.2): sight is blocked if any intermediate hex is an
// island.

function cubeLerp(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  t: number
): { x: number; y: number; z: number } {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

function cubeRound(c: { x: number; y: number; z: number }): HexCoord {
  let rx = Math.round(c.x);
  let ry = Math.round(c.y);
  let rz = Math.round(c.z);
  const xDiff = Math.abs(rx - c.x);
  const yDiff = Math.abs(ry - c.y);
  const zDiff = Math.abs(rz - c.z);
  if (xDiff > yDiff && xDiff > zDiff) {
    rx = -ry - rz;
  } else if (yDiff > zDiff) {
    ry = -rx - rz;
  } else {
    rz = -rx - ry;
  }
  // cube (x,y,z) → axial (q=x, r=z)
  return { q: rx, r: rz };
}

export function hexLine(a: HexCoord, b: HexCoord): HexCoord[] {
  const n = hexDistance(a, b);
  if (n === 0) return [a];
  const ac = { x: a.q, y: -a.q - a.r, z: a.r };
  const bc = { x: b.q, y: -b.q - b.r, z: b.r };
  const results: HexCoord[] = [];
  for (let i = 0; i <= n; i++) {
    results.push(cubeRound(cubeLerp(ac, bc, i / n)));
  }
  return results;
}
