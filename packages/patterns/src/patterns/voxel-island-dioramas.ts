import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'islandSize', label: 'Island Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'buildUp', label: 'Build-Up (hills, trees and houses)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'waterfalls', label: 'Waterfalls', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}

// ── Blocks ──────────────────────────────────────────────────────────────────
// Unit of length: the edge of a block. `a` runs down to the right, `b` down to
// the left and `z` up, all at the same length on the picture.

const SLOPE = Math.sqrt(3) / 2;
const at = (a: number, b: number, z: number): Dot => [(a - b) * SLOPE, (a + b) / 2 - z];

/** Colours of the top, the left and the right side of a block. */
type Tone = readonly [top: string, left: string, right: string];

interface Paint {
  ctx: Ctx;
  tone: (color: string) => Tone;
  /** Width of the line that closes the gap between two faces. */
  seam: number;
}

/** Tiny four-sided faces grow a little instead of getting a line around them, which is much faster. */
function face({ ctx, seam }: Paint, color: string, points: readonly Dot[]) {
  const tiny = seam > 0.18 && points.length === 4;
  const [x0, y0] = [(points[0][0] + points[2][0]) / 2, (points[0][1] + points[2][1]) / 2];
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    const grow = tiny ? 1 + (seam * 0.62) / Math.hypot(x - x0, y - y0) : 1;
    if (i) ctx.lineTo(x0 + (x - x0) * grow, y0 + (y - y0) * grow);
    else ctx.moveTo(x0 + (x - x0) * grow, y0 + (y - y0) * grow);
  });
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  if (seam > 0 && !tiny) {
    ctx.strokeStyle = color;
    ctx.lineWidth = seam;
    ctx.stroke();
  }
}

/** A solid box from one corner to the other. */
function box(paint: Paint, color: string, [a0, b0, z0]: readonly [number, number, number], [a1, b1, z1]: readonly [number, number, number]) {
  const [top, left, right] = paint.tone(color);
  face(paint, left, [at(a0, b1, z0), at(a1, b1, z0), at(a1, b1, z1), at(a0, b1, z1)]);
  face(paint, right, [at(a1, b0, z0), at(a1, b1, z0), at(a1, b1, z1), at(a1, b0, z1)]);
  face(paint, top, [at(a0, b0, z1), at(a1, b0, z1), at(a1, b1, z1), at(a0, b1, z1)]);
}

const HALF = 11;
const SPAN = HALF * 2 + 1;
const LOW = -20;
const LEVELS = 36;

/** A small world of blocks. Extras are drawn right after the block they belong to. */
class World {
  private readonly cells = new Array<string | undefined>(SPAN * SPAN * LEVELS);
  private readonly extras = new Map<number, ((paint: Paint) => void)[]>();

  private key(a: number, b: number, z: number): number {
    if (Math.abs(a) > HALF || Math.abs(b) > HALF || z < LOW || z >= LOW + LEVELS) return -1;
    return ((a + HALF) * SPAN + b + HALF) * LEVELS + z - LOW;
  }
  get(a: number, b: number, z: number): string | undefined {
    return this.cells[this.key(a, b, z)];
  }
  set(a: number, b: number, z: number, color: string | undefined) {
    const key = this.key(a, b, z);
    if (key >= 0) this.cells[key] = color;
  }
  /** Blocks from one corner to the other, both included. */
  fill([a0, b0, z0]: readonly [number, number, number], [a1, b1, z1]: readonly [number, number, number], color: string) {
    for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) for (let z = z0; z <= z1; z++) this.set(a, b, z, color);
  }
  extra(a: number, b: number, z: number, draw: (paint: Paint) => void) {
    const key = this.key(a, b, z);
    if (key < 0) return;
    this.extras.set(key, [...(this.extras.get(key) ?? []), draw]);
  }
  /** A block further along the line of sight covers exactly the same place on the picture. */
  private hidden(a: number, b: number, z: number): boolean {
    for (let n = 1; a + n <= HALF && b + n <= HALF && z + n < LOW + LEVELS; n++) if (this.get(a + n, b + n, z + n)) return true;
    return false;
  }
  draw(paint: Paint, grain: (color: string, step: number) => string) {
    for (let key = 0; key < this.cells.length; key++) {
      const color = this.cells[key];
      if (!color && !this.extras.has(key)) continue;
      const [a, b, z] = [Math.floor(key / LEVELS / SPAN) - HALF, (Math.floor(key / LEVELS) % SPAN) - HALF, (key % LEVELS) + LOW];
      if (color && !this.hidden(a, b, z)) {
        const [top, left, right] = paint.tone(grain(color, wrapIndex(a * 7 + b * 13 + z * 5, 5)));
        if (!this.get(a, b + 1, z)) face(paint, left, [at(a, b + 1, z), at(a + 1, b + 1, z), at(a + 1, b + 1, z + 1), at(a, b + 1, z + 1)]);
        if (!this.get(a + 1, b, z)) face(paint, right, [at(a + 1, b, z), at(a + 1, b + 1, z), at(a + 1, b + 1, z + 1), at(a + 1, b, z + 1)]);
        if (!this.get(a, b, z + 1)) {
          // A block that stands behind keeps some light away.
          const shaded = this.get(a - 1, b, z + 1) || this.get(a, b - 1, z + 1);
          face(paint, shaded ? lerpColor(top, left, 0.55) : top, [at(a, b, z + 1), at(a + 1, b, z + 1), at(a + 1, b + 1, z + 1), at(a, b + 1, z + 1)]);
        }
      }
      this.extras.get(key)?.forEach((draw) => draw(paint));
    }
  }
}

// ── Islands ─────────────────────────────────────────────────────────────────

interface Stuff {
  grass: string;
  leaf: string;
  soil: string;
  stone: string;
  rock: string;
  water: string;
  foam: string;
  snow: string;
  ice: string;
  sand: string;
  amber: string;
  rust: string;
  blossom: string;
  hot: string;
  gold: string;
  wood: string;
  wall: string;
  dark: string;
}

type Theme = 'meadow' | 'winter' | 'blossom' | 'desert' | 'castle' | 'autumn' | 'beach' | 'volcano' | 'farm' | 'mushroom';
const THEMES: Theme[] = ['meadow', 'winter', 'blossom', 'desert', 'castle', 'autumn', 'beach', 'volcano', 'farm', 'mushroom'];

type Ground = (a: number, b: number) => number;

function plantTree(world: World, s: Stuff, a: number, b: number, z: number, kind: 'round' | 'pine' | 'palm' | 'cactus' | 'mushroom', leaf: string, tall: number) {
  if (kind === 'cactus') {
    world.fill([a, b, z], [a, b, z + tall], leaf);
    world.extra(a, b, z + 1, (p) => {
      box(p, leaf, [a + 1, b + 0.3, z + 0.7], [a + 1.6, b + 0.7, z + 1.1]);
      box(p, leaf, [a + 1.25, b + 0.3, z + 1.1], [a + 1.65, b + 0.7, z + 1.9]);
    });
    world.extra(a, b, z + tall, (p) => box(p, s.hot, [a + 0.3, b + 0.3, z + tall + 1], [a + 0.7, b + 0.7, z + tall + 1.3]));
    return;
  }
  if (kind === 'mushroom') {
    world.fill([a, b, z], [a, b, z + tall - 1], s.wall);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) world.set(a + i, b + j, z + tall, leaf);
    world.set(a, b, z + tall + 1, leaf);
    const dot = (i: number, j: number, k: number) => (p: Paint) => face(p, s.snow, [at(a + i + 0.28, b + j + 0.28, k), at(a + i + 0.72, b + j + 0.28, k), at(a + i + 0.72, b + j + 0.72, k), at(a + i + 0.28, b + j + 0.72, k)]);
    world.extra(a + 1, b, z + tall, dot(1, 0, z + tall + 1));
    world.extra(a - 1, b + 1, z + tall, dot(-1, 1, z + tall + 1));
    world.extra(a, b, z + tall + 1, dot(0, 0, z + tall + 2));
    return;
  }
  if (kind === 'palm') {
    world.extra(a, b, z, (p) => {
      for (let i = 0; i < tall + 2; i++) box(p, i % 2 ? s.wood : lerpColor(s.wood, s.wall, 0.25), [a + 0.3 + i * 0.06, b + 0.3 - i * 0.03, z + i * 0.8], [a + 0.7 + i * 0.06, b + 0.7 - i * 0.03, z + (i + 1) * 0.8]);
      const [x, y, k] = [a + 0.5 + (tall + 2) * 0.06, b + 0.5 - (tall + 2) * 0.03, z + (tall + 2) * 0.8];
      for (const [i, j] of [[-1, 0], [0, -1], [0, 1], [1, 0]]) {
        for (const [step, drop] of [[0, 0], [1, 0.15], [2, 0.6]]) box(p, leaf, [x + i * step * 0.75 - 0.4, y + j * step * 0.75 - 0.4, k - drop], [x + i * step * 0.75 + 0.4, y + j * step * 0.75 + 0.4, k - drop + 0.32]);
      }
      box(p, leaf, [x - 0.35, y - 0.35, k + 0.25], [x + 0.35, y + 0.35, k + 0.55]);
    });
    return;
  }
  world.set(a, b, z, s.wood);
  if (kind === 'pine') {
    const cap = (k: number, i: number, j: number) => world.set(a + i, b + j, k, leaf);
    let k = z + 1;
    for (let tier = 0; tier < tall; tier++) {
      for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) cap(k, i, j);
      if (tier === 0) for (const [i, j] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) cap(k, i, j);
      cap(k + 1, 0, 0);
      k += 2;
    }
    world.set(a, b, k, s.snow === leaf ? leaf : lerpColor(leaf, s.snow, 0.65));
    return;
  }
  world.fill([a, b, z], [a, b, z + tall - 1], s.wood);
  const base = z + tall;
  world.fill([a - 1, b - 1, base], [a + 1, b + 1, base + 1], leaf);
  for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) world.set(a + i, b + j, base + 2, leaf);
}

/** A window or a door on one side of a block. */
const pane = (side: 'left' | 'right', a: number, b: number, z: number, [u0, u1, v0, v1]: readonly [number, number, number, number], color: string) => (p: Paint) =>
  face(p, color, side === 'left'
    ? [at(a + u0, b + 1, z + v0), at(a + u1, b + 1, z + v0), at(a + u1, b + 1, z + v1), at(a + u0, b + 1, z + v1)]
    : [at(a + 1, b + u0, z + v0), at(a + 1, b + u1, z + v0), at(a + 1, b + u1, z + v1), at(a + 1, b + u0, z + v1)]);

/** A house on three by three blocks, with its middle on `a`, `b`. */
function buildHouse(world: World, s: Stuff, a: number, b: number, z: number, roof: string, floors: number) {
  const top = z + floors + 1;
  world.fill([a - 1, b - 1, z], [a + 1, b + 1, top - 1], s.wall);
  world.extra(a, b + 1, z, pane('left', a, b + 1, z, [0.18, 0.82, 0, 1.25], s.wood));
  for (let k = z; k < top; k++) {
    world.extra(a + 1, b, k, pane('right', a + 1, b, k, [0.15, 0.85, 0.25, 0.85], s.gold));
    if (k > z) for (const i of [-1, 1]) world.extra(a + i, b + 1, k, pane('left', a + i, b + 1, k, [0.2, 0.8, 0.2, 0.8], s.gold));
  }
  world.fill([a - 1, b - 1, top], [a + 1, b + 1, top], roof);
  world.fill([a - 1, b, top + 1], [a + 1, b, top + 1], roof);
  world.extra(a - 1, b - 1, top, (p) => box(p, s.stone, [a - 0.8, b - 0.75, top + 1], [a - 0.25, b - 0.2, top + 2.4]));
}

const flag = (a: number, b: number, z: number, pole: string, cloth: string) => (p: Paint) => {
  box(p, pole, [a + 0.42, b + 0.42, z], [a + 0.58, b + 0.58, z + 2.3]);
  face(p, cloth, [at(a + 0.58, b + 0.5, z + 2.3), at(a + 2, b + 0.5, z + 1.95), at(a + 0.58, b + 0.5, z + 1.4)]);
};

interface Island {
  world: World;
  /** Where a bridge can end: the last block along a line through the middle. */
  edge: (axis: 'a' | 'b', way: 1 | -1) => number;
}

function buildIsland(s: Stuff, theme: Theme, size: number, up: number, falls: { length: number; lava: boolean } | null, links: readonly boolean[], rand: Rand): Island {
  const world = new World();
  const roll = rolls(rand, 16);
  const grain = rolls(rand, 64);
  const noise = (a: number, b: number) => grain[wrapIndex(a * 11 + b * 29, 64)];
  const rim = (angle: number) => size * (1 + 0.1 * Math.sin(2 * angle + roll[0] * TAU) + 0.07 * Math.sin(3 * angle + roll[1] * TAU));
  const inside = (a: number, b: number) => 1 - Math.hypot(a, b) / rim(Math.atan2(b, a));
  const big = size > 3.6;

  const [top, under] = ({
    meadow: [s.grass, s.soil],
    winter: [s.snow, s.ice],
    blossom: [s.grass, s.soil],
    desert: [s.sand, s.amber],
    castle: [s.grass, s.soil],
    autumn: [s.amber, s.rust],
    beach: [s.sand, s.amber],
    volcano: [s.rock, s.rust],
    farm: [s.leaf, s.soil],
    mushroom: [s.leaf, s.rust],
  } satisfies Record<Theme, [string, string]>)[theme];

  // Hills rise at the back, so the front stays open.
  const rise = theme === 'volcano' ? mix(2.4, 6, up) * Math.min(1, size / 5) : big && theme !== 'beach' ? mix(0.2, 3, up) : 0;
  const [ha, hb] = theme === 'volcano' ? [-0.8, -0.8] : [-size * 0.42, -size * 0.42];
  const reach = theme === 'volcano' ? size * 0.92 : size * 0.85;
  const ground: Ground = (a, b) => Math.max(0, Math.round(rise * (1 - Math.hypot(a - ha, b - hb) / reach) + (noise(a, b) - 0.5) * 0.5 * Math.min(1, rise)));

  const M = Math.ceil(size * 1.2);
  const column = (a: number, b: number, height: number) => {
    const t = inside(a, b);
    const deep = 1 + Math.round(size * 1.25 * t ** 1.05 + (noise(b, a) - 0.4) * 1.3);
    for (let z = height; z >= -deep; z--) {
      const below = height - z;
      const ore = noise(a + z * 3, b - z * 5) > 0.95;
      world.set(a, b, z, below === 0 ? top : below <= 1 + (noise(a, b) > 0.6 ? 1 : 0) ? under : ore ? s.gold : z < -deep * 0.62 ? s.rock : s.stone);
    }
  };
  for (let a = -M; a <= M; a++) for (let b = -M; b <= M; b++) if (inside(a, b) >= 0) column(a, b, ground(a, b));

  const stand = (a: number, b: number) => {
    for (let z = 12; z >= -2; z--) if (world.get(a, b, z)) return z + 1;
    return 0;
  };
  /** Make a level place of three by three blocks and return its height. */
  const level = (a: number, b: number, half = 1) => {
    const height = ground(a, b);
    for (let i = -half; i <= half; i++) for (let j = -half; j <= half; j++) {
      if (inside(a + i, b + j) < 0) continue;
      for (let z = 12; z > height; z--) world.set(a + i, b + j, z, undefined);
      column(a + i, b + j, height);
    }
    return height + 1;
  };

  // ── Water that runs to the edge and falls ──
  const liquid = falls?.lava ? s.hot : s.water;
  const shine = falls?.lava ? s.gold : s.foam;
  const busy = new Set<string>();
  if (falls) {
    const alongA = roll[2] < 0.5;
    const lane = size > 4.4 ? 1 : 0;
    for (const side of size > 3 ? [lane, lane + 1] : [lane]) {
      const cell = (n: number): readonly [number, number] => (alongA ? [n, side] : [side, n]);
      let n = theme === 'volcano' ? -1 : -Math.round(size * 0.35);
      for (; n < M + 2; n++) {
        const [a, b] = cell(n);
        if (inside(a, b) < 0 && n > 0) break;
        const height = theme === 'volcano' ? Math.max(0, stand(a, b) - 1) : 0;
        for (let z = 12; z > height; z--) world.set(a, b, z, undefined);
        for (let z = 0; z <= height; z++) world.set(a, b, z, z === height && noise(a * 3, b) > 0.72 ? shine : liquid);
        world.set(a, b, -1, liquid);
        busy.add(`${a},${b}`);
      }
      const [a, b] = cell(n);
      const length = Math.round(falls.length * (side === lane ? 1 : 0.82));
      for (let z = 0; z >= -length; z--) {
        // The fall breaks up into drops
        const loose = -z / length;
        const chance = noise(z * 7 + side * 3, side + 1);
        if (loose > 0.6 && chance < (loose - 0.6) * 1.9) continue;
        const spray = z === 0 || chance > 1.05 - loose * 0.7;
        world.set(a, b, z, spray ? shine : liquid);
        if (!spray) world.extra(a, b, z, (p) => {
          for (const [from, to] of side === lane ? [[0.14, 0.28], [0.62, 0.7]] : [[0.3, 0.38], [0.74, 0.88]]) {
            pane('left', a, b, z, [from, to, 0, 1], p.tone(shine)[1])(p);
            pane('right', a, b, z, [from, to, 0, 1], p.tone(shine)[2])(p);
          }
        });
      }
    }
  }
  const free = (a: number, b: number) => inside(a, b) > 0.12 && !busy.has(`${a},${b}`) && !((links[0] || links[1]) && b === 0 && Math.abs(a) > 1) && !((links[2] || links[3]) && a === 0 && Math.abs(b) > 1);

  // ── What stands on it ──
  const taken = new Set<string>();
  const claim = (a: number, b: number, half: number) => {
    for (let i = -half; i <= half; i++) for (let j = -half; j <= half; j++) if (taken.has(`${a + i},${b + j}`) || busy.has(`${a + i},${b + j}`)) return false;
    for (let i = -half; i <= half; i++) for (let j = -half; j <= half; j++) taken.add(`${a + i},${b + j}`);
    return true;
  };
  const back = -Math.max(1, Math.round(size * 0.3));
  const floors = up > 0.7 ? 2 : 1;
  if (big) {
    claim(back, back, 1);
    if (theme === 'meadow' || theme === 'autumn') buildHouse(world, s, back, back, level(back, back), theme === 'meadow' ? s.hot : s.wood, floors);
    if (theme === 'castle') {
      const z = level(back, back);
      const high = Math.round(mix(1.6, 7, up));
      world.fill([back - 1, back - 1, z], [back + 1, back + 1, z + high], s.stone);
      for (const [i, j] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) world.set(back + i, back + j, z + high + 1, s.stone);
      world.extra(back, back + 1, z, pane('left', back, back + 1, z, [0.15, 0.85, 0, 1.4], s.wood));
      for (let k = z + 2; k < z + high; k += 2) {
        world.extra(back, back + 1, k, pane('left', back, back + 1, k, [0.3, 0.7, 0.1, 0.9], s.gold));
        world.extra(back + 1, back, k, pane('right', back + 1, back, k, [0.3, 0.7, 0.1, 0.9], s.gold));
      }
      world.extra(back, back, z + high, flag(back, back, z + high + 1, s.wood, s.hot));
      // A low wall beside it
      if (claim(back + 3, back, 0)) world.fill([back + 2, back, 0], [back + 3, back, stand(back + 3, back)], s.stone);
      if (claim(back, back + 3, 0)) world.fill([back, back + 2, 0], [back, back + 3, stand(back, back + 3)], s.stone);
    }
    if (theme === 'desert') {
      const z = level(back, back, 2);
      claim(back, back, 2);
      const steps = up > 0.3 ? 3 : 2;
      for (let i = 0; i < steps; i++) world.fill([back - (steps - 1 - i), back - (steps - 1 - i), z + i], [back + (steps - 1 - i), back + (steps - 1 - i), z + i], i % 2 ? s.amber : lerpColor(s.sand, s.amber, 0.5));
      world.set(back, back, z + steps, s.gold);
      world.extra(back, back + steps - 1, z, pane('left', back, back + steps - 1, z, [0.2, 0.8, 0, 0.85], s.dark));
    }
    if (theme === 'winter') {
      const z = level(back, back);
      world.fill([back - 1, back - 1, z], [back + 1, back + 1, z], s.ice);
      world.fill([back - 1, back - 1, z + 1], [back + 1, back + 1, z + 1], s.snow);
      for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) world.set(back + i, back + j, z + 2, s.snow);
      world.extra(back, back + 1, z, pane('left', back, back + 1, z, [0.1, 0.9, 0, 1.3], s.dark));
    }
    if (theme === 'beach') {
      const z = level(back, back);
      const high = Math.round(mix(2, 7, up));
      for (let k = 0; k <= high; k++) for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) world.set(back + i, back + j, z + k, k % 2 ? s.hot : s.wall);
      world.set(back, back, z + high + 1, s.gold);
      world.set(back, back, z + high + 2, s.hot);
      world.extra(back, back + 1, z, pane('left', back, back + 1, z, [0.2, 0.8, 0, 1], s.wood));
    }
    if (theme === 'blossom') {
      // A gate of two posts and two beams
      const g = Math.round(size * 0.12);
      const z = level(0, g);
      claim(0, g, 1);
      claim(0, g + 2, 1);
      const post = (n: number) => (p: Paint) => box(p, s.hot, [n + 0.25, g + 0.25, z], [n + 0.75, g + 0.75, z + 4]);
      for (const n of [-2, 2]) {
        world.set(n, g, z - 1, s.stone);
        world.extra(n, g, z - 1, post(n));
      }
      world.extra(2, g, z - 1, (p) => {
        box(p, s.hot, [-2.4, g + 0.32, z + 2.75], [3.4, g + 0.68, z + 3.2]);
        box(p, s.hot, [-2.7, g + 0.15, z + 3.9], [3.7, g + 0.85, z + 4.4]);
        box(p, s.dark, [-3.1, g, z + 4.4], [4.1, g + 1, z + 4.75]);
      });
    }
    if (theme === 'farm') {
      const z = level(back, back);
      const high = Math.round(mix(1.4, 5, up));
      world.fill([back - 1, back - 1, z], [back + 1, back + 1, z + high], s.wall);
      world.fill([back - 1, back - 1, z + high + 1], [back + 1, back + 1, z + high + 1], s.hot);
      world.set(back, back, z + high + 2, s.hot);
      world.extra(back, back + 1, z, pane('left', back, back + 1, z, [0.2, 0.8, 0, 1.2], s.wood));
      world.extra(back + 1, back + 1, z + high + 1, (p) => {
        // Sails turn in the plane of the left wall
        const [u, k, w] = [back + 0.5, z + high + 0.3, back + 2.35];
        for (let i = 0; i < 4; i++) {
          const angle = roll[3] * 1.2 + (i * TAU) / 4;
          const [c, d] = [Math.cos(angle), Math.sin(angle)];
          const on = (r: number, v: number) => at(u + c * r - d * v, w, k + d * r + c * v);
          face(p, p.tone(s.wood)[1], [on(0, -0.1), on(3.1, -0.1), on(3.1, 0.1), on(0, 0.1)]);
          face(p, p.tone(i % 2 ? s.gold : s.foam)[0], [on(0.7, 0.1), on(3.1, 0.1), on(3.1, 0.85), on(0.7, 0.85)]);
        }
        box(p, s.dark, [u - 0.22, w - 0.35, k - 0.22], [u + 0.22, w + 0.12, k + 0.22]);
      });
      for (let i = 1; i <= 3; i++) for (let j = 1; j <= 4; j++) {
        if (i === 2 || !free(j - 1, i + 1) || inside(j - 1, i + 1) < 0.15) continue;
        const [a, b] = [j - 1, i + 1];
        taken.add(`${a},${b}`);
        const k = stand(a, b);
        world.set(a, b, k - 1, s.soil);
        world.extra(a, b, k - 1, (p) => {
          box(p, s.leaf, [a + 0.3, b + 0.3, k], [a + 0.7, b + 0.7, k + 0.55]);
          box(p, s.hot, [a + 0.36, b + 0.36, k + 0.55], [a + 0.64, b + 0.64, k + 0.85]);
        });
      }
    }
    if (theme === 'mushroom') {
      const z = level(back, back);
      plantTree(world, s, back, back, z, 'mushroom', s.hot, Math.round(mix(2, 6, up)));
      world.fill([back - 1, back - 2, z + Math.round(mix(2, 6, up))], [back + 1, back - 2, z + Math.round(mix(2, 6, up))], s.hot);
      world.extra(back, back, z, pane('left', back, back, z, [0.22, 0.78, 0, 0.85], s.dark));
    }
  }
  if (theme === 'volcano') {
    const [a, b] = [Math.round(ha), Math.round(hb)];
    const high = stand(a, b) - 1;
    for (const [i, j] of [[0, 0], [1, 0], [0, 1]]) {
      world.set(a + i, b + j, high + 1, undefined);
      world.set(a + i, b + j, Math.max(0, stand(a + i, b + j) - 1), s.hot);
    }
    world.extra(a, b, high, (p) => {
      [[0.1, 1.6, 0.8], [0.5, 2.7, 1.0], [-0.1, 3.9, 1.25]].forEach(([i, k, w]) => box(p, s.foam, [a + i, b + i, high + k], [a + i + w, b + i + w, high + k + w * 0.7]));
    });
    taken.add(`${a},${b}`);
  }

  // Trees at the sides and small things in front
  const trees = Math.round(mix(1, big ? 6 : 3, up));
  let planted = 0;
  for (let i = 0; i < 26; i++) {
    const [angle, far] = [(i * 0.382 + roll[4]) * TAU, mix(big ? 0.5 : 0.05, 0.86, (i * 0.618 + roll[5]) % 1)];
    const [a, b] = [Math.round(Math.cos(angle) * far * size), Math.round(Math.sin(angle) * far * size)];
    if (planted >= trees || theme === 'volcano' || !free(a, b) || inside(a, b) < 0.13) continue;
    // Tall things in the front would hide the rest
    if (big && a + b > size * 0.55) continue;
    const wide = theme === 'desert' || theme === 'beach' ? 0 : 1;
    if (!claim(a, b, wide)) continue;
    planted++;
    const z = stand(a, b);
    const tall = 1 + Math.round(roll[6 + (i % 4)] * mix(0.2, 1.9, up));
    if (theme === 'desert') plantTree(world, s, a, b, z, 'cactus', s.leaf, tall);
    else if (theme === 'beach') plantTree(world, s, a, b, z, 'palm', s.leaf, tall + 1);
    else if (theme === 'mushroom') plantTree(world, s, a, b, z, 'mushroom', i % 2 ? s.blossom : s.hot, tall);
    else if (theme === 'winter') plantTree(world, s, a, b, z, 'pine', i % 2 ? s.leaf : lerpColor(s.leaf, s.snow, 0.4), Math.max(1, tall));
    else if (theme === 'castle') plantTree(world, s, a, b, z, 'pine', s.leaf, Math.max(1, tall));
    else plantTree(world, s, a, b, z, 'round', theme === 'blossom' ? s.blossom : theme === 'autumn' ? (i % 2 ? s.hot : s.gold) : s.leaf, Math.min(2, tall));
  }
  for (let i = 0; i < 12; i++) {
    const [a, b] = [Math.round(mix(-0.75, 0.8, (i * 0.618 + roll[10]) % 1) * size), Math.round(mix(-0.75, 0.8, (i * 0.755 + roll[11]) % 1) * size)];
    if (!free(a, b) || inside(a, b) < 0.06 || taken.has(`${a},${b}`) || i > 3 + up * 9) continue;
    taken.add(`${a},${b}`);
    const z = stand(a, b);
    const color = [s.hot, s.gold, s.blossom, s.foam][i % 4];
    world.extra(a, b, z - 1, (p) => {
      if (theme === 'volcano' || theme === 'desert' || theme === 'winter' || theme === 'beach') box(p, i % 3 ? s.stone : theme === 'volcano' ? s.gold : s.foam, [a + 0.2, b + 0.25, z], [a + 0.75, b + 0.75, z + 0.42]);
      else {
        box(p, s.leaf, [a + 0.42, b + 0.42, z], [a + 0.58, b + 0.58, z + 0.35]);
        box(p, color, [a + 0.3, b + 0.3, z + 0.35], [a + 0.7, b + 0.7, z + 0.65]);
      }
    });
  }

  const edge = (axis: 'a' | 'b', way: 1 | -1) => {
    let n = 0;
    while (n < HALF && inside(axis === 'a' ? way * (n + 1) : 0, axis === 'b' ? way * (n + 1) : 0) >= 0) n++;
    return way * n;
  };
  return { world, edge };
}

/** Planks on two ropes, along `a` from one island to the next. `flip` swaps the axes. */
function drawBridge(paint: Paint, s: Stuff, from: number, to: number, flip: boolean) {
  const long = to - from;
  const sag = (n: number) => -Math.sin(((n - from) / long) * Math.PI) * Math.min(1.5, long * 0.14);
  const place = (a0: number, b0: number, z0: number, a1: number, b1: number, z1: number, color: string) =>
    box(paint, color, flip ? [b0, a0, z0] : [a0, b0, z0], flip ? [b1, a1, z1] : [a1, b1, z1]);
  const count = Math.max(2, Math.round(long * 1.5));
  const rope = (b: number) => {
    for (let i = 0; i < count; i++) {
      const [p, q] = [mix(from, to, i / count), mix(from, to, (i + 1) / count)];
      const [y, z] = [sag(p), sag(q)];
      const points = [[p, y], [q, z], [q, z + 0.16], [p, y + 0.16]].map(([n, k]) => (flip ? at(b, n, 1.95 + k) : at(n, b, 1.95 + k)));
      face(paint, s.wood, points);
    }
  };
  const posts = (b: number) => {
    for (const n of [from - 0.2, to]) place(n, b, 1, n + 0.2, b + 0.2, 2.25, s.dark);
    for (let i = 1; i < count; i += 2) {
      const n = mix(from, to, i / count);
      place(n, b + 0.04, 0.95 + sag(n), n + 0.12, b + 0.14, 2.0 + sag(n), s.wood);
    }
  };
  posts(0.02);
  rope(0.1);
  for (let i = 0; i < count; i++) {
    const n = mix(from, to, (i + 0.08) / count);
    place(n, 0.05, 0.72 + sag(n), n + (long / count) * 0.8, 0.95, 0.94 + sag(n), i % 2 ? s.wood : lerpColor(s.wood, s.wall, 0.22));
  }
  posts(0.8);
  rope(0.9);
}

function drawCloud(paint: Paint, s: Stuff, size: number, roll: readonly number[]) {
  const long = size * 1.55;
  const [left, right] = [mix(0.15, 0.6, roll[0]), mix(0.2, 0.65, roll[1])];
  box(paint, s.foam, [-long, -0.8 * size, 0], [long, 0.8 * size, 0.75 * size]);
  box(paint, s.snow, [-long * left, -0.55 * size, 0.75 * size], [long * right, 0.55 * size, 1.45 * size]);
  box(paint, s.foam, [-long * 0.7, 0.8 * size, 0], [long * 0.35, 1.35 * size, 0.45 * size]);
  box(paint, s.foam, [long, -0.5 * size, 0], [long * 1.3, 0.45 * size, 0.42 * size]);
}

/** Steps between two islands of the lattice. */
const PITCH = 20;
const BLOCK = 0.0345;

// scheme-mode: semantic — bg as the sky, foregrounds by hue as grass, soil, water, blossom, roofs and sand
export const voxelIslandDioramas: PatternGenerator = {
  name: 'voxel-island-dioramas',
  displayName: 'Voxel Island Dioramas',
  description:
    'Floating islands built from isometric blocks, each with its own season or theme: a house, cherry trees with a gate, a castle, a pyramid, snow, a volcano, mushrooms and a windmill. Waterfalls drop off the edge and bridges join them.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const islandSize = getParam(options, paramDefs, 'islandSize');
    const buildUp = getParam(options, paramDefs, 'buildUp');
    const waterfalls = getParam(options, paramDefs, 'waterfalls');
    const granularity = getParam(options, paramDefs, 'granularity');

    const up = (buildUp - 0.3) / 0.7;
    const scene = rolls(rand, 6);
    const place = forkPlaces(rand);

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const sorted = [bg, ...pool].sort((p, q) => light(p) - light(q));
    const pale = lerpColor(sorted[sorted.length - 1], '#ffffff', 0.4);
    let dark = lerpColor(sorted[0], '#000000', 0.15);
    for (let i = 0; i < 6 && contrastRatio(dark, pale) < 7; i++) dark = lerpColor(dark, '#000000', 0.25);
    const rich = pool.length > 2;
    const only = pool[0];
    const lively = pool.filter((color) => contrastRatio(color, dark) >= 1.7);
    const base = lively.length > 1 ? lively : pool;
    const hue = (degrees: number, tint: number, without?: string) => (rich ? nearestHue(without ? withoutColor(base, without) : base, degrees) : lerpColor(lerpColor(only, dark, 0.15), pale, tint));
    const grass = hue(125, 0.38);
    const water = hue(205, 0.62, grass);
    const gold = hue(45, 0.72, grass);
    const hot = hue(5, 0.12, gold);
    const night = light(bg) < 4;
    const stuff: Stuff = {
      grass: rich ? lerpColor(grass, gold, 0.26) : grass,
      leaf: lerpColor(grass, dark, 0.24),
      soil: lerpColor(rich ? nearestHue(base, 28) : lerpColor(only, dark, 0.15), dark, 0.38),
      stone: lerpColor(pale, dark, 0.42),
      rock: lerpColor(pale, dark, 0.62),
      water: contrastRatio(water, grass) < 1.25 ? lerpColor(water, pale, 0.45) : water,
      foam: lerpColor(water, pale, 0.68),
      snow: night ? pale : lerpColor(pale, water, 0.13),
      ice: lerpColor(water, pale, 0.5),
      sand: lerpColor(gold, pale, 0.5),
      amber: lerpColor(gold, hot, 0.22),
      rust: lerpColor(hot, dark, 0.42),
      blossom: lerpColor(rich ? nearestHue(withoutColor(base, gold), 345) : only, pale, 0.5),
      hot,
      gold,
      wood: lerpColor(rich ? nearestHue(base, 28) : only, dark, 0.52),
      wall: lerpColor(pale, gold, 0.12),
      dark: lerpColor(dark, pale, 0.08),
    };
    const tones = new Map<string, Tone>();
    const tone = (color: string): Tone => {
      const known = tones.get(color);
      if (known) return known;
      const made: Tone = [lerpColor(color, pale, 0.1), lerpColor(color, dark, 0.16), lerpColor(color, dark, 0.36)];
      tones.set(color, made);
      return made;
    };
    const grains = new Map<string, string>();
    const grain = (color: string, step: number) => {
      const key = color + step;
      const known = grains.get(key);
      if (known) return known;
      const made = step < 2 ? color : step === 2 ? lerpColor(color, pale, 0.07) : step === 3 ? lerpColor(color, dark, 0.06) : lerpColor(color, dark, 0.03);
      grains.set(key, made);
      return made;
    };

    const unit = Math.min(width, height) / granularity;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // ── Sky: long flat clouds far away, or stars ──
    const haze = lerpColor(bg, night ? pale : water, night ? 0.05 : 0.15);
    const SKY = 0.3;
    for (let row = Math.floor(-halfH / SKY) - 1; row <= Math.ceil(halfH / SKY) + 1; row++) {
      for (let col = Math.floor(-halfW / 1.1) - 1; col <= Math.ceil(halfW / 1.1) + 1; col++) {
        const roll = rolls(place(1, row, col), 5);
        const [x, y, long] = [(col + roll[0] * 0.5) * 1.1, (row + roll[1] * 0.5) * SKY, mix(0.4, 0.85, roll[2])];
        fill(ctx, haze, (c) => {
          c.roundRect(x, y, long, 0.05, 0.025);
          c.roundRect(x + long * 0.18, y - 0.04, long * 0.5, 0.06, 0.03);
          c.roundRect(x + long * 0.35, y + 0.032, long * 0.75, 0.04, 0.02);
        });
        if (night) for (let i = 0; i < 3; i++) fill(ctx, i ? pale : gold, (c) => c.arc(x + ((roll[3] + i * 0.37) % 1) * 1.1, y + ((roll[4] + i * 0.29) % 1) * SKY, Math.max(0.0028, 0.7 / unit), 0, TAU));
      }
    }

    // ── Islands on a lattice, from the back to the front ──
    ctx.scale(BLOCK, BLOCK);
    ctx.lineJoin = 'round';
    const px = 1 / unit / BLOCK;
    const paint: Paint = { ctx, tone, seam: px * 0.75 };
    const inPicture = pictureTest({ width, height }, { unit: unit * BLOCK });
    const shift = at((scene[0] - 0.5) * 3, (scene[1] - 0.5) * 3, -2.6);
    ctx.translate(shift[0], shift[1]);
    const shows = (a: number, b: number, z: number, radius: number) => {
      const [x, y] = at(a, b, z);
      return inPicture(x + shift[0], y + shift[1], radius);
    };
    const sizeOf = (i: number, j: number) => {
      const roll = rolls(place(2, i, j), 3);
      const kind = i === 0 && j === 0 ? 0.2 : roll[0];
      return islandSize * (kind < 0.45 ? mix(5.6, 6.5, roll[1]) : kind < 0.8 ? mix(4, 4.8, roll[1]) : mix(2.7, 3.2, roll[1]));
    };
    const linked = (i: number, j: number, axis: number) => place(3, i, j, axis)() < 0.44;
    const reach = Math.ceil((halfW / SLOPE + halfH * 2) / (PITCH * BLOCK)) + 2;
    const island = (i: number, j: number) => {
      const rolled = rolls(place(4, i, j), 5);
      const theme = THEMES[wrapIndex(i * 3 + j * 7 + Math.floor(scene[2] * 10) + (rolled[0] < 0.25 ? 5 : 0), THEMES.length)];
      const size = sizeOf(i, j);
      const falls = rolled[1] < waterfalls * 1.05 || (i === 0 && j === 0 && waterfalls > 0.4) ? { length: Math.round(mix(5, 12, waterfalls) * mix(0.8, 1.15, rolled[2]) * Math.min(1, size / 5)), lava: theme === 'volcano' } : null;
      return buildIsland(stuff, theme, size, up, falls, [linked(i, j, 0), linked(i - 1, j, 0), linked(i, j, 1), linked(i, j - 1, 1)], place(5, i, j));
    };
    const cache = new Map<string, Island>();
    const islandAt = (i: number, j: number) => {
      const key = `${i},${j}`;
      let made = cache.get(key);
      if (!made) cache.set(key, (made = island(i, j)));
      return made;
    };
    const move = (a: number, b: number, z: number, draw: () => void) => {
      const [x, y] = at(a, b, z);
      ctx.save();
      ctx.translate(x, y);
      draw();
      ctx.restore();
    };
    for (let sum = -reach * 2; sum <= reach * 2; sum++) {
      for (let i = -reach; i <= reach; i++) {
        const j = sum - i;
        if (Math.abs(j) > reach) continue;
        const [a, b] = [i * PITCH, j * PITCH];
        if (shows(a, b, -2, 13)) move(a, b, 0, () => islandAt(i, j).world.draw(paint, grain));
        // Bridges run in front of this island and behind the next one.
        for (const axis of [0, 1] as const) {
          if (!linked(i, j, axis)) continue;
          const [ni, nj] = axis ? [i, j + 1] : [i + 1, j];
          if (!shows((a + ni * PITCH) / 2, (b + nj * PITCH) / 2, 1, 9)) continue;
          const name = axis ? 'b' : 'a';
          const [from, to] = [islandAt(i, j).edge(name, 1) + 1, PITCH + islandAt(ni, nj).edge(name, -1)];
          if (to - from > 1.5) move(a, b, 0, () => drawBridge(paint, stuff, from, to, axis === 1));
        }
        // Clouds and lone rocks in the open air between four islands
        const roll = rolls(place(6, i, j), 9);
        const [ca, cb, cz] = [a + PITCH * (0.5 + (roll[0] - 0.5) * 0.12), b + PITCH * (0.5 + (roll[1] - 0.5) * 0.12), mix(-3, 4, roll[2])];
        if (!shows(ca, cb, cz, 6)) continue;
        if (roll[3] < 0.55) move(ca, cb, cz, () => drawCloud(paint, stuff, mix(1.1, 1.9, roll[4]), roll.slice(5)));
        else if (roll[3] < 0.9) {
          const theme = THEMES[Math.floor(roll[5] * THEMES.length)];
          move(ca, cb, cz, () => buildIsland(stuff, theme === 'volcano' ? 'meadow' : theme, mix(1.5, 2.2, roll[4]), up, null, [], place(7, i, j)).world.draw(paint, grain));
        }
      }
    }
    ctx.restore();
  },
};
