import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paneSize', label: 'Pane Size', min: 0.7, max: 1.7, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plants', label: 'Plants', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'ironwork', label: 'Ironwork Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type P = readonly [number, number];

/** Mean width of one vault, and the distance between two rows of them. */
const VAULT = 0.6;
const ROW = 0.8;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: P, b: P, t: number): P => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

interface Colors {
  light: string;
  ink: string;
  dark: boolean;
  iron: string;
  /** Air inside the house, light at the top and deeper below. */
  air: string[];
  fog: string;
  sheen: string;
  lawn: string;
  lawnMark: string;
  /** Leaves from the far ones to the ones at the glass. */
  far: string[];
  mid: string[];
  near: string[];
  flowers: string[];
  bark: string;
  brick: string;
  skins: string[];
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function trace(ctx: Ctx, points: readonly P[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
}

function line(ctx: Ctx, color: string, width: number, points: readonly P[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function fill(ctx: Ctx, color: string, points: readonly P[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

// ── Plants: they stand at (0, 0) and grow towards negative y ────────────────

/** Points of a stalk that starts at `angle` and bends down by `droop`. */
function stalk(x: number, y: number, angle: number, long: number, droop: number, steps: number): { at: P; dir: number }[] {
  const down = Math.cos(angle) >= 0 ? 1 : -1;
  const list: { at: P; dir: number }[] = [];
  let [cx, cy] = [x, y];
  for (let i = 0; i <= steps; i++) {
    const dir = angle + down * droop * (i / steps) ** 1.2;
    list.push({ at: [cx, cy], dir });
    cx += (Math.cos(dir) * long) / steps;
    cy += (Math.sin(dir) * long) / steps;
  }
  return list;
}

/** A feather leaf of a palm or a fern. */
function drawFrond(ctx: Ctx, color: string, x: number, y: number, angle: number, long: number, droop: number, leaflet: number, px: number, rib?: string) {
  const steps = Math.max(5, Math.min(15, Math.round(long / (px * 7))));
  const spine = stalk(x, y, angle, long, droop, steps);
  const side = (s: number) =>
    spine.slice(1).flatMap(({ at, dir }, i): P[] => {
      const t = (i + 1) / steps;
      const reach = leaflet * Math.sin(Math.PI * (0.16 + t * 0.8)) ** 0.8;
      const lean = dir + s * (1.15 - t * 0.5);
      return [
        [at[0] + Math.cos(lean) * reach, at[1] + Math.sin(lean) * reach],
        [at[0] + Math.cos(dir) * (long / steps) * 0.32, at[1] + Math.sin(dir) * (long / steps) * 0.32],
      ];
    });
  const tip = spine[steps];
  fill(ctx, color, [spine[0].at, ...side(-1), [tip.at[0] + Math.cos(tip.dir) * leaflet * 0.5, tip.at[1] + Math.sin(tip.dir) * leaflet * 0.5], ...side(1).reverse()]);
  if (rib) line(ctx, rib, Math.max(long * 0.012, px * 0.7), spine.map(({ at }) => at));
}

/** A big paddle leaf with splits, as on a banana plant. */
function drawPaddle(ctx: Ctx, color: string, rib: string, x: number, y: number, angle: number, long: number, droop: number, wide: number, splits: number, px: number) {
  const steps = 12;
  const spine = stalk(x, y, angle, long, droop, steps);
  const stem = 3;
  const side = (s: number) =>
    spine.slice(stem).flatMap(({ at, dir }, i): P[] => {
      const t = i / (steps - stem);
      const w = wide * Math.sin(Math.PI * (0.06 + t * 0.94)) ** 0.62;
      const out = (k: number): P => [at[0] + Math.cos(dir + s * 1.35) * w * k, at[1] + Math.sin(dir + s * 1.35) * w * k];
      return (i * 5 + s + 3) % 7 < splits ? [out(1), out(0.42), out(1)] : [out(1)];
    });
  line(ctx, rib, Math.max(long * 0.03, px), spine.slice(0, stem + 2).map(({ at }) => at));
  fill(ctx, color, [...side(-1), spine[steps].at, ...side(1).reverse()]);
  line(ctx, rib, Math.max(long * 0.016, px * 0.8), spine.slice(stem).map(({ at }) => at));
  if (long / px > 70) {
    ctx.lineWidth = Math.max(long * 0.005, px * 0.6);
    ctx.beginPath();
    for (const { at, dir } of spine.slice(stem + 1, steps)) {
      for (const s of [-1, 1]) {
        ctx.moveTo(at[0], at[1]);
        ctx.lineTo(at[0] + Math.cos(dir + s * 1.1) * wide * 0.62, at[1] + Math.sin(dir + s * 1.1) * wide * 0.62);
      }
    }
    ctx.stroke();
  }
}

function drawPalm(ctx: Ctx, rand: Rand, high: number, leaf: string, colors: Colors, px: number, pale: number) {
  const [bend, count, size, fat] = rolls(rand, 4);
  const trunk = lerpColor(colors.bark, colors.air[1], pale);
  const top = stalk(0, 0, -Math.PI / 2 + (bend - 0.5) * 0.4, high * 0.7, (bend - 0.5) * 0.3, 8);
  const w = high * (0.032 + fat * 0.02);
  const ringed = high / px > 90;
  for (let i = 0; i < 8; i++) {
    const [a, b] = [top[i].at, top[i + 1].at];
    const k = 1.25 - i * 0.07;
    fill(ctx, i % 2 && ringed ? lerpColor(trunk, colors.air[2], 0.22) : trunk, [[a[0] - w * k * 0.86, a[1]], [a[0] + w * k * 0.86, a[1]], [b[0] + w * k, b[1] - 0.002], [b[0] - w * k, b[1] - 0.002]]);
  }
  const [x, y] = top[8].at;
  const n = 9 + Math.floor(count * 4);
  const long = high * (0.42 + size * 0.14);
  const deep = lerpColor(leaf, colors.dark ? colors.air[2] : colors.ink, 0.2);
  // From the middle outwards, so the hanging ones come last
  const order = range(0, 1, n - 1).map((t) => t).sort((p, q) => Math.abs(p - 0.5) - Math.abs(q - 0.5));
  order.forEach((t, i) => {
    const angle = -Math.PI * (0.02 + t * 0.96) + (rand() - 0.5) * 0.16;
    drawFrond(ctx, i % 2 ? leaf : deep, x, y, angle, long * (0.9 + rand() * 0.2), 0.9 + rand() * 0.5, high * 0.105, px, high / px > 130 ? lerpColor(leaf, colors.air[0], 0.35) : undefined);
  });
  disc(ctx, trunk, x, y, w * 1.5);
}

function drawFanPalm(ctx: Ctx, rand: Rand, high: number, leaf: string, colors: Colors, px: number) {
  const n = 5 + Math.floor(rand() * 3);
  const deep = lerpColor(leaf, colors.dark ? colors.air[2] : colors.ink, 0.22);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const [r, size] = rolls(rand, 2);
    const angle = -Math.PI * (0.14 + t * 0.72);
    const long = high * (0.5 + r * 0.34);
    const [x, y] = [Math.cos(angle) * long, Math.sin(angle) * long];
    line(ctx, deep, Math.max(high * 0.014, px), [[0, 0], [x * 0.5, y * 0.56], [x, y]]);
    const radius = high * (0.17 + size * 0.06);
    const tips = 11;
    const points = range(-1, 1, tips * 2).map((k, j): P => {
      const a = angle + k * 1.75;
      const reach = radius * (j % 2 ? 1 : 0.68);
      return [x + Math.cos(a) * reach, y + Math.sin(a) * reach];
    });
    fill(ctx, i % 2 ? leaf : deep, [[x, y], ...points]);
    if (radius / px > 14) {
      ctx.strokeStyle = lerpColor(leaf, colors.air[0], 0.3);
      ctx.lineWidth = Math.max(px * 0.6, radius * 0.02);
      ctx.beginPath();
      points.forEach(([tx, ty], j) => {
        if (j % 2 === 0) return;
        ctx.moveTo(x, y);
        ctx.lineTo(mix(x, tx, 0.8), mix(y, ty, 0.8));
      });
      ctx.stroke();
    }
  }
}

function drawBanana(ctx: Ctx, rand: Rand, high: number, leaf: string, colors: Colors, px: number) {
  const n = 6 + Math.floor(rand() * 3);
  const rib = lerpColor(leaf, colors.air[0], 0.5);
  const deep = lerpColor(leaf, colors.dark ? colors.air[2] : colors.ink, 0.2);
  fill(ctx, lerpColor(leaf, colors.bark, 0.35), [[-high * 0.05, 0], [high * 0.05, 0], [high * 0.026, -high * 0.36], [-high * 0.026, -high * 0.36]]);
  const order = range(0, 1, n - 1).sort((p, q) => Math.abs(p - 0.5) - Math.abs(q - 0.5));
  order.forEach((t, i) => {
    const [a, l, splits] = rolls(rand, 3);
    drawPaddle(ctx, i % 2 ? deep : leaf, rib, 0, -high * (0.3 + (i % 3) * 0.03), -Math.PI * (0.12 + t * 0.76) + (a - 0.5) * 0.14, high * (0.58 + l * 0.16), 0.55 + a * 0.6, high * 0.095, 1 + splits * 2.6, px);
  });
}

function drawFern(ctx: Ctx, rand: Rand, high: number, leaf: string, colors: Colors, px: number) {
  const n = 8 + Math.floor(rand() * 4);
  const deep = lerpColor(leaf, colors.dark ? colors.air[2] : colors.ink, 0.18);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    drawFrond(ctx, i % 2 ? leaf : deep, 0, 0, -Math.PI * (0.05 + t * 0.9) + (rand() - 0.5) * 0.12, high * (0.8 + rand() * 0.35), 0.7 + rand() * 0.8, high * 0.14, px, high / px > 60 ? lerpColor(leaf, colors.air[0], 0.4) : undefined);
  }
}

function drawBlossom(ctx: Ctx, x: number, y: number, r: number, turn: number, color: string, colors: Colors, px: number) {
  const heart = contrastingColor(color, [nearestHue(colors.flowers, 48), colors.light, colors.ink], 1.5);
  for (let i = 0; i < 5; i++) {
    const a = turn + (i / 5) * TAU;
    disc(ctx, i % 2 ? lerpColor(color, colors.light, 0.22) : color, x + Math.cos(a) * r * 0.58, y + Math.sin(a) * r * 0.58, r * 0.52, r * 0.36, a);
  }
  if (r > px * 2.4) disc(ctx, heart, x, y, r * 0.24);
}

/** Orchids: strap leaves and arching stems with a row of flowers. */
function drawOrchid(ctx: Ctx, rand: Rand, high: number, colors: Colors, px: number, leaf: string) {
  const color = pick(colors.flowers, rand());
  for (const [angle, long] of [[-0.35, 0.36], [-Math.PI + 0.35, 0.36], [-0.85, 0.3], [-Math.PI + 0.85, 0.28]]) drawPaddle(ctx, leaf, lerpColor(leaf, colors.air[0], 0.4), 0, 0, angle, high * long, 0.7, high * 0.045, 0, px);
  for (const s of [-1, 1]) {
    const [tall, bend] = rolls(rand, 2);
    const stem = stalk(0, 0, -Math.PI / 2 + s * 0.12, high * (0.85 + tall * 0.3), 1.4 + bend * 0.5, 10);
    const points = stem.map(({ at }): P => [Math.abs(at[0]) * s, at[1]]);
    line(ctx, lerpColor(leaf, colors.bark, 0.3), Math.max(high * 0.018, px), points);
    for (let i = 5; i <= 10; i++) drawBlossom(ctx, points[i][0], points[i][1] + high * 0.02, high * (0.105 - (i - 5) * 0.008), i * 1.3, color, colors, px);
  }
}

/** A basket on chains with runners that hang down, from the point (0, 0). */
function drawBasket(ctx: Ctx, rand: Rand, size: number, drop: number, leaf: string, colors: Colors, px: number) {
  const color = pick(colors.flowers, rand());
  line(ctx, colors.iron, Math.max(0.0025, px * 0.7), [[0, 0], [0, drop - size * 0.7]]);
  line(ctx, colors.iron, Math.max(0.0025, px * 0.7), [[-size * 0.6, drop], [0, drop - size * 0.7], [size * 0.6, drop]]);
  for (let i = 0; i < 7; i++) {
    const [long, sway] = rolls(rand, 2);
    const x = (i / 6 - 0.5) * 1.2 * size;
    const run = size * (0.8 + long * 1.6);
    line(ctx, leaf, Math.max(size * 0.05, px * 0.8), [[x, drop], [x * 1.2, drop + run * 0.5], [x * 1.2 + (sway - 0.5) * size * 0.3, drop + run]]);
    for (const t of [0.35, 0.6, 0.85, 1.02]) disc(ctx, leaf, x * 1.15 + ((i + t * 8) % 2 < 1 ? 1 : -1) * size * 0.08, drop + run * t, size * 0.1, size * 0.07, 0.6);
  }
  ctx.fillStyle = colors.bark;
  ctx.beginPath();
  ctx.arc(0, drop, size * 0.6, 0, Math.PI);
  ctx.fill();
  for (let i = 0; i < 7; i++) {
    const [r, up] = rolls(rand, 2);
    const [x, y] = [(i / 6 - 0.5) * 1.3 * size, drop - size * (0.06 + up * 0.3)];
    disc(ctx, leaf, x, y + size * 0.06, size * 0.2, size * 0.14);
    if (i % 2 === 0) drawBlossom(ctx, x, y - size * 0.05, size * (0.17 + r * 0.06), r * 6, color, colors, px);
  }
}

/** An iron stair that winds around a pole. */
function drawStair(ctx: Ctx, high: number, wide: number, phase: number, colors: Colors, px: number) {
  const steps = Math.round(high / 0.021);
  const at = (i: number) => {
    const a = phase + i * 0.4;
    return { x: Math.cos(a) * wide, y: (-i / steps) * high, front: Math.sin(a) > 0 };
  };
  const paint = lerpColor(colors.iron, colors.air[1], 0.08);
  const back = lerpColor(colors.iron, colors.air[1], 0.42);
  const rail = 0.055;
  for (const front of [false, true]) {
    const tone = front ? paint : back;
    for (let i = 0; i < steps; i++) {
      const [a, b] = [at(i), at(i + 1)];
      if (a.front !== front) continue;
      fill(ctx, tone, [[0, a.y], [a.x, a.y], [b.x, b.y + 0.021], [0, b.y + 0.024]]);
      line(ctx, tone, Math.max(0.0022, px * 0.6), [[a.x, a.y], [a.x, a.y - rail]]);
      line(ctx, tone, Math.max(0.005, px), [[a.x, a.y - rail], [b.x, b.y - rail]]);
    }
    if (!front) line(ctx, paint, 0.011, [[0, 0], [0, -high - 0.05]]);
  }
  disc(ctx, paint, 0, -high - 0.055, 0.011);
}

// ── Ironwork ────────────────────────────────────────────────────────────────

/** A C-shaped scroll with a curl at both ends, `size` long, from (0, 0) along the x axis. */
function traceScroll(ctx: Ctx, x: number, y: number, size: number, turn: number, flip: number) {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const put = (u: number, v: number): P => [x + (u * c - v * flip * s) * size, y + (u * s + v * flip * c) * size];
  const curl = (cx: number, cy: number, from: number, way: number) => range(0, 1, 9).map((t): P => put(cx + Math.cos(from + way * t * 5.2) * 0.17 * (1 - t * 0.72), cy + Math.sin(from + way * t * 5.2) * 0.17 * (1 - t * 0.72)));
  const start = curl(0.18, 0.17, -Math.PI / 2, -1).reverse();
  const end = curl(0.82, 0.17, -Math.PI / 2, 1);
  trace(ctx, [...start, ...range(0.2, 0.8, 6).map((u): P => put(u, -0.1 * Math.sin(((u - 0.2) / 0.6) * Math.PI))), ...end]);
}

type Shape = 'round' | 'ogee' | 'pointed' | 'tall';

/** Distance from the middle of the springing line to the roof, for an angle from 0 (right) to π (left). */
function roofRadius(shape: Shape, half: number, angle: number): number {
  const [c, s] = [Math.abs(Math.cos(angle)), Math.sin(angle)];
  if (shape === 'ogee') return half * (0.98 + 0.05 * s + 0.4 * Math.exp(-(((angle - Math.PI / 2) / 0.24) ** 2)));
  if (shape === 'pointed') return half * (-0.45 * c + Math.sqrt(1.45 ** 2 - (0.45 * s) ** 2));
  if (shape === 'tall') return half / Math.sqrt(c * c + (s / 1.26) ** 2);
  return half;
}

interface Vault {
  left: number;
  right: number;
  rolls: number[];
  rand: Rand;
}

interface Style {
  pane: number;
  plants: number;
  ironwork: number;
  px: number;
  colors: Colors;
}

/** One vault of the glasshouse. The floor is at y = 0 and the middle at x = 0. */
function drawVault(ctx: Ctx, vault: Vault, { pane, plants, ironwork, px, colors }: Style) {
  const { rand, rolls: own } = vault;
  const [shapeRoll, wallRoll, stairRoll, doorRoll, fogRoll, topRoll] = own;
  const half = (vault.right - vault.left) / 2;
  const shape: Shape = pick(['round', 'ogee', 'tall', 'pointed', 'round', 'ogee'] as const, shapeRoll);
  const wall = 0.27 + wallRoll * 0.09;
  const { iron, air, fog } = colors;
  const roof = (angle: number, k = 1): P => {
    const r = roofRadius(shape, half, angle) * k;
    return [Math.cos(angle) * r, -wall - Math.sin(angle) * r];
  };
  const crown = -roof(Math.PI / 2)[1];
  const bow = range(0, Math.PI, px > 0.004 ? 28 : 56);
  const outline: P[] = [[-half, 0], ...[...bow].reverse().map((a) => roof(a)), [half, 0]];

  // ── Air and plants, seen through the glass
  ctx.save();
  ctx.beginPath();
  trace(ctx, outline);
  ctx.closePath();
  ctx.clip();
  air.forEach((tone, i) => {
    ctx.fillStyle = tone;
    ctx.fillRect(-half, i ? -crown * (0.62 - i * 0.22) : -crown - 0.01, half * 2, crown * 1.1);
  });
  const green = (list: string[], roll: number) => pick(list, roll);
  const stand = (x: number, y: number, draw: () => void) => {
    ctx.save();
    ctx.translate(x, y);
    draw();
    ctx.restore();
  };
  const planted = (kind: number, high: number, list: string[], pale: number, stream: Rand) => {
    const leaf = green(list, stream());
    if (kind < 0.42) drawPalm(ctx, stream, high, leaf, colors, px, pale);
    else if (kind < 0.72) drawBanana(ctx, stream, high * 0.86, leaf, colors, px);
    else drawFanPalm(ctx, stream, high * 0.72, leaf, colors, px);
  };
  const hasStair = stairRoll < 0.36;
  for (let i = 0; i < 4; i++) {
    const [there, x, high, kind] = rolls(rand, 4);
    const stream = forkRand(rand);
    if (there > plants * 1.12) continue;
    stand((i / 3 - 0.5) * half * 1.8 + (x - 0.5) * 0.1, 0.01, () => planted(kind, crown * (0.62 + high * 0.24), colors.far, 0.6, stream));
  }
  const stairX = (stairRoll < 0.18 ? -1 : 1) * half * 0.42;
  const heroes = half > 0.3 ? 3 : 2;
  for (let i = 0; i < 3; i++) {
    const [there, x, high, kind] = rolls(rand, 4);
    const stream = forkRand(rand);
    if (i >= heroes || there > plants * 1.2) continue;
    const spot = ((i + 0.5) / heroes - 0.5) * half * 1.7 + (x - 0.5) * 0.12;
    if (hasStair && Math.abs(spot - stairX) < 0.13) continue;
    stand(spot, 0.01, () => planted((kind + own[0] * 3) % 1, crown * (0.56 + high * 0.36), colors.mid, 0.12, stream));
  }
  if (hasStair) stand(stairX, 0, () => drawStair(ctx, wall + half * 0.7, 0.078, stairRoll * 40, colors, px));
  for (let i = 0; i < 3; i++) {
    const [there, x, drop, size] = rolls(rand, 4);
    const stream = forkRand(rand);
    if (there > plants * 0.62) continue;
    const a = Math.PI * (0.24 + (i / 2) * 0.52) + (x - 0.5) * 0.3;
    const [hx, hy] = roof(a, 0.98);
    stand(hx, hy, () => drawBasket(ctx, stream, 0.032 + size * 0.016, 0.07 + drop * 0.12, green(colors.mid, size), colors, px));
  }
  // The front row presses against the glass.
  const front = Math.max(5, Math.round(half * 22));
  for (let i = 0; i < front; i++) {
    const [there, x, high, kind] = rolls(rand, 4);
    const stream = forkRand(rand);
    if (there > plants * 1.05) continue;
    const spot = ((i + x) / front - 0.5) * half * 2;
    const tall = wall * (0.34 + high * 0.36);
    stand(spot, 0.012, () => {
      const leaf = green(colors.near, stream());
      if (kind < 0.45) drawFern(ctx, stream, tall, leaf, colors, px);
      else if (kind < 0.72) drawOrchid(ctx, stream, tall * 1.15, colors, px, leaf);
      else drawBanana(ctx, stream, tall * 1.5, leaf, colors, px);
    });
  }

  // ── The panes
  const cols = Math.max(4, Math.round((half * 2) / pane / 2) * 2);
  const frieze = 0.036;
  const rows = Math.max(3, Math.round((wall - frieze) / (pane * 1.25)));
  const wallPoint = (i: number, j: number): P => [mix(-half, half, i / cols), mix(-wall + frieze, 0, j / rows)];
  const heart = 0.24;
  const rings = Math.max(3, Math.round((half * 0.72) / (pane * 1.15)));
  const spokes = Math.max(8, Math.round((Math.PI * half * 0.8) / pane / 4) * 4);
  const ringAt = (j: number) => mix(heart, 0.92, j / rings);
  const coarse = (j: number) => ringAt(j) < 0.5;
  const misty = (x: number, y: number, roll: number) => Math.sin(x * 9 + fogRoll * 40) * Math.cos(y * 11 + fogRoll * 70) + roll * 0.9 > 0.86;
  const glass = forkRand(rand);
  const open: P[][] = [];
  const treat = (corners: P[]) => {
    const [mist, tint, vent] = rolls(glass, 3);
    const [cx, cy] = between(corners[0], corners[2], 0.5);
    if (vent < 0.03) return open.push(corners);
    if (misty(cx, cy, mist)) fill(ctx, withAlpha(fog, 0.52 + tint * 0.2), corners);
    else if (tint < 0.16) fill(ctx, withAlpha(colors.sheen, 0.2 + tint), corners);
  };
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) treat([wallPoint(i, j), wallPoint(i + 1, j), wallPoint(i + 1, j + 1), wallPoint(i, j + 1)]);
  for (let j = 0; j < rings; j++) {
    const n = coarse(j) ? spokes / 2 : spokes;
    for (let i = 0; i < n; i++) {
      const [a, b] = [(i / n) * Math.PI, ((i + 1) / n) * Math.PI];
      treat([roof(a, ringAt(j + 1)), roof(b, ringAt(j + 1)), roof(b, ringAt(j)), roof(a, ringAt(j))]);
    }
  }
  // Two broad gleams across the glass
  ctx.fillStyle = withAlpha(colors.sheen, 0.2);
  for (const [x, w] of [[topRoll - 0.8, 0.1], [topRoll - 0.55, 0.035]]) {
    ctx.beginPath();
    trace(ctx, [[x, 0], [x + w, 0], [x + w + crown * 0.6, -crown], [x + crown * 0.6, -crown]]);
    ctx.fill();
  }

  // ── Glazing bars
  const thin = Math.max(0.0038 + pane * 0.012, px * 0.75);
  const heavy = 0.0095 + ironwork * 0.0055;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = iron;
  ctx.lineWidth = thin;
  ctx.beginPath();
  for (let i = 1; i < cols; i++) trace(ctx, [wallPoint(i, 0), wallPoint(i, rows)]);
  for (let j = 1; j < rows; j++) trace(ctx, [wallPoint(0, j), wallPoint(cols, j)]);
  for (let i = 1; i < spokes; i++) {
    const from = i % 2 ? range(0, rings, rings).findIndex((j) => !coarse(j)) : 0;
    const a = (i / spokes) * Math.PI;
    trace(ctx, [roof(a, ringAt(Math.max(0, from))), roof(a, 0.92)]);
  }
  for (let j = 1; j < rings; j++) trace(ctx, bow.map((a) => roof(a, ringAt(j))));
  ctx.stroke();
  // Main ribs
  ctx.lineWidth = heavy;
  ctx.beginPath();
  const bays = cols >= 10 ? 4 : 2;
  for (let i = 1; i < bays; i++) trace(ctx, [[mix(-half, half, i / bays), -wall], [mix(-half, half, i / bays), 0]]);
  for (let i = 1; i < 4; i++) trace(ctx, [roof((i / 4) * Math.PI, heart), roof((i / 4) * Math.PI, 0.92)]);
  ctx.stroke();

  // The rose in the middle of the fan
  const rose = roofRadius('round', half, 0) * heart;
  ctx.fillStyle = withAlpha(fog, 0.5);
  ctx.beginPath();
  ctx.arc(0, -wall, rose, Math.PI, TAU);
  ctx.fill();
  ctx.lineWidth = Math.max(thin * 1.2, px);
  ctx.beginPath();
  const petals = 3 + Math.round(ironwork * 4);
  for (let i = 0; i < petals; i++) {
    const [a, b] = [Math.PI + (i / petals) * Math.PI, Math.PI + ((i + 1) / petals) * Math.PI];
    const m = (a + b) / 2;
    ctx.moveTo(0, -wall);
    ctx.bezierCurveTo(Math.cos(a) * rose * 0.7, -wall + Math.sin(a) * rose * 0.7, Math.cos(a) * rose, -wall + Math.sin(a) * rose, Math.cos(m) * rose * 0.94, -wall + Math.sin(m) * rose * 0.94);
    ctx.bezierCurveTo(Math.cos(b) * rose, -wall + Math.sin(b) * rose, Math.cos(b) * rose * 0.7, -wall + Math.sin(b) * rose * 0.7, 0, -wall);
  }
  ctx.stroke();
  line(ctx, iron, heavy, range(Math.PI, 0, 16).map((a) => roof(a, heart)));
  ctx.restore();

  // Open panes swing out, and the leaves behind them get fresh air.
  for (const [a, b, c, d] of open) {
    const [dx, dy] = [(b[0] - a[0]) * 0.16 + (d[0] - a[0]) * 0.1, Math.abs(d[1] - a[1]) * 0.22 + 0.004];
    const sash: P[] = [a, b, [c[0] + dx, c[1] + dy], [d[0] + dx, d[1] + dy]];
    fill(ctx, withAlpha(colors.dark ? colors.fog : lerpColor(colors.light, air[2], 0.35), 0.82), sash);
    line(ctx, iron, Math.max(thin * 1.2, px), [...sash, a, b]);
    fill(ctx, withAlpha(colors.light, 0.55), [between(a, b, 0.25), between(a, b, 0.5), between(sash[3], sash[2], 0.35), between(sash[3], sash[2], 0.1)]);
  }

  // ── Frieze, arches and the ornament on the roof
  ctx.lineCap = 'round';
  const fine = Math.max(0.0032, px * 0.75);
  fill(ctx, colors.dark ? lerpColor(air[2], colors.ink, 0.2) : lerpColor(air[0], colors.light, 0.5), [[-half, -wall], [half, -wall], [half, -wall + frieze], [-half, -wall + frieze]]);
  const beads = Math.max(4, Math.round((half * 2) / mix(0.075, 0.036, ironwork)));
  ctx.strokeStyle = iron;
  ctx.lineWidth = fine;
  ctx.beginPath();
  for (let i = 0; i < beads; i++) {
    const [x0, x1] = [mix(-half, half, i / beads), mix(-half, half, (i + 1) / beads)];
    const [m, r] = [(x0 + x1) / 2, Math.min((x1 - x0) * 0.4, frieze * 0.3)];
    if (ironwork > 0.5) {
      ctx.moveTo(m + r, -wall + frieze / 2);
      ctx.arc(m, -wall + frieze / 2, r, 0, TAU);
    } else trace(ctx, [[x0, -wall], [m, -wall + frieze], [x1, -wall]]);
    trace(ctx, [[x0, -wall], [x0, -wall + frieze]]);
  }
  ctx.stroke();
  line(ctx, iron, heavy * 0.8, [[-half, -wall], [half, -wall]]);
  line(ctx, iron, heavy * 0.6, [[-half, -wall + frieze], [half, -wall + frieze]]);
  line(ctx, iron, heavy * 0.62, bow.map((a) => roof(a, 0.92)));
  const links = Math.round((Math.PI * half) / mix(0.09, 0.042, ironwork));
  ctx.lineWidth = fine;
  ctx.beginPath();
  for (let i = 0; i < links; i++) {
    const a = ((i + 0.5) / links) * Math.PI;
    const [x, y] = roof(a, 0.96);
    const r = roofRadius(shape, half, a) * 0.024;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.stroke();
  line(ctx, iron, heavy * 1.5, bow.map((a) => roof(a)));

  // Cresting along the ridge
  const spikes = Math.round((Math.PI * half) / 0.034);
  const tip = 0.012 + ironwork * 0.026;
  ctx.lineWidth = Math.max(0.004, px * 0.8);
  ctx.beginPath();
  for (let i = 2; i <= spikes - 2; i++) {
    const a = (i / spikes) * Math.PI;
    const [p, q, next] = [roof(a), roof(a, 1 + tip / half), roof(((i + 1) / spikes) * Math.PI)];
    trace(ctx, [p, q]);
    if (i < spikes - 2 && ironwork > 0.35) {
      const m = roof(((i + 0.5) / spikes) * Math.PI, 1 + (tip * 0.95) / half);
      ctx.moveTo(p[0], p[1]);
      ctx.quadraticCurveTo(m[0], m[1], next[0], next[1]);
    }
  }
  ctx.stroke();
  if (px < 0.0035) for (let i = 2; i <= spikes - 2; i++) disc(ctx, iron, ...roof((i / spikes) * Math.PI, 1 + tip / half), 0.0045);

  // A lantern or a finial on the crown
  const [tx, ty] = roof(Math.PI / 2);
  if (topRoll < 0.5 && shape !== 'ogee' && shape !== 'pointed') {
    const [w, h] = [half * 0.2, 0.055];
    fill(ctx, air[0], [[tx - w, ty + 0.004], [tx + w, ty + 0.004], [tx + w, ty - h], [tx - w, ty - h]]);
    ctx.lineWidth = fine;
    ctx.strokeStyle = iron;
    ctx.beginPath();
    for (const x of range(-w, w, 6)) trace(ctx, [[tx + x, ty], [tx + x, ty - h]]);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(tx - w * 1.25, ty - h);
    ctx.bezierCurveTo(tx - w * 1.1, ty - h - w * 0.8, tx - w * 0.2, ty - h - w * 0.7, tx, ty - h - w * 1.3);
    ctx.bezierCurveTo(tx + w * 0.2, ty - h - w * 0.7, tx + w * 1.1, ty - h - w * 0.8, tx + w * 1.25, ty - h);
    ctx.closePath();
    ctx.fillStyle = iron;
    ctx.fill();
    drawFinial(ctx, tx, ty - h - w * 1.2, 0.05, colors);
  } else drawFinial(ctx, tx, ty, 0.05 + ironwork * 0.04, colors);

  // Low brick wall, with a door in some vaults
  const plinth = 0.05;
  fill(ctx, colors.brick, [[-half, -0.004], [half, -0.004], [half, plinth], [-half, plinth]]);
  if (px < 0.005) {
    ctx.strokeStyle = lerpColor(colors.brick, contrastingColor(colors.brick, [colors.light, colors.ink], 1.5), 0.35);
    ctx.lineWidth = Math.max(0.002, px * 0.6);
    ctx.beginPath();
    for (let j = 0; j < 4; j++) {
      const y = (j * plinth) / 4;
      trace(ctx, [[-half, y], [half, y]]);
      for (let x = -half + (j % 2) * 0.016; x < half; x += 0.032) trace(ctx, [[x, y], [x, y + plinth / 4]]);
    }
    ctx.stroke();
  }
  line(ctx, iron, heavy * 0.9, [[-half, 0], [half, 0]]);
  if (doorRoll < 0.4 && half > 0.24) {
    const [w, h] = [0.058, 0.19];
    const x = doorRoll < 0.2 ? 0 : (doorRoll - 0.3) * half * 6;
    ctx.beginPath();
    ctx.moveTo(x - w, plinth);
    ctx.lineTo(x - w, plinth - h);
    ctx.arc(x, plinth - h, w, Math.PI, TAU);
    ctx.lineTo(x + w, plinth);
    ctx.closePath();
    ctx.fillStyle = colors.dark ? lerpColor(air[2], colors.ink, 0.3) : lerpColor(colors.near[0], colors.ink, 0.5);
    ctx.fill();
    ctx.strokeStyle = iron;
    ctx.lineWidth = heavy * 1.3;
    ctx.stroke();
    // Both wings stand open.
    for (const s of [-1, 1]) {
      const wing: P[] = [[x + s * w, plinth - h], [x + s * w * 1.72, plinth - h + 0.02], [x + s * w * 1.72, plinth + 0.022], [x + s * w, plinth]];
      fill(ctx, withAlpha(colors.light, colors.dark ? 0.35 : 0.8), wing);
      line(ctx, iron, heavy * 0.6, [...wing, wing[0]]);
      for (const t of [0.35, 0.68]) line(ctx, iron, fine, [between(wing[0], wing[3], t), between(wing[1], wing[2], t)]);
    }
    ctx.lineWidth = fine;
    ctx.beginPath();
    for (const s of [-1, 1]) traceScroll(ctx, x, plinth - h - w * 0.36, w * 0.84, s > 0 ? -0.5 : Math.PI + 0.5, s);
    ctx.stroke();
  }
}

function drawFinial(ctx: Ctx, x: number, y: number, high: number, colors: Colors) {
  const { iron } = colors;
  line(ctx, iron, 0.0065, [[x, y], [x, y - high]]);
  disc(ctx, iron, x, y - high * 0.42, 0.0135);
  disc(ctx, iron, x, y - high * 0.72, 0.0085);
  fill(ctx, iron, [[x - 0.0055, y - high * 0.8], [x + 0.0055, y - high * 0.8], [x, y - high * 1.35]]);
}

/** The column where two vaults meet, with its scroll brackets. */
function drawColumn(ctx: Ctx, high: number, ironwork: number, colors: Colors, px: number) {
  const { iron } = colors;
  const w = 0.0125 + ironwork * 0.004;
  fill(ctx, iron, [[-w, 0.05], [w, 0.05], [w * 0.8, -high], [-w * 0.8, -high]]);
  for (const [y, k] of [[0.044, 2], [0.0, 1.6], [-high * 0.48, 1.4], [-high + 0.012, 1.7], [-high - 0.004, 2.3]]) fill(ctx, iron, [[-w * k, y], [w * k, y], [w * k, y - 0.009], [-w * k, y - 0.009]]);
  if (px < 0.004) line(ctx, lerpColor(iron, colors.air[0], 0.4), Math.max(0.0025, px * 0.7), [[0, -0.01], [0, -high * 0.46]]);
  ctx.strokeStyle = iron;
  ctx.lineWidth = Math.max(0.0048, px * 0.9);
  ctx.beginPath();
  const size = 0.055 + ironwork * 0.05;
  for (const s of [-1, 1]) {
    // One pair braces the arches, one stands on the capital.
    traceScroll(ctx, s * w, -high + 0.052, size, s > 0 ? -0.72 : Math.PI + 0.72, s);
    if (ironwork > 0.3) traceScroll(ctx, s * w * 0.8, -high - 0.014, size * 0.92, s > 0 ? -1.12 : Math.PI + 1.12, -s);
  }
  ctx.stroke();
  drawFinial(ctx, 0, -high - 0.01, 0.075 + ironwork * 0.05, colors);
}

// ── In front of the house ───────────────────────────────────────────────────

function drawPot(ctx: Ctx, rand: Rand, colors: Colors, px: number) {
  const [kind, size, tone, fruit] = rolls(rand, 4);
  const high = 0.1 + size * 0.05;
  const leaf = pick(colors.near, tone);
  if (kind < 0.5) {
    // A clipped tree with fruit
    line(ctx, colors.bark, 0.008, [[0, -0.03], [0, -high]]);
    disc(ctx, colors.lawn, 0, -high - 0.02, 0.05);
    disc(ctx, leaf, 0, -high - 0.02, 0.044);
    disc(ctx, lerpColor(leaf, colors.light, 0.18), -0.012, -high - 0.032, 0.026);
    const berry = contrastingColor(leaf, [pick(colors.flowers, fruit), ...colors.flowers], 1.3);
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4;
      disc(ctx, berry, Math.cos(a) * 0.012 * Math.sqrt(i + 0.6), -high - 0.02 + Math.sin(a) * 0.012 * Math.sqrt(i + 0.6), 0.0062);
    }
  } else if (kind < 0.8) {
    // A clipped cone
    fill(ctx, colors.lawn, [[-0.045, -0.026], [0.045, -0.026], [0, -high - 0.075]]);
    fill(ctx, leaf, [[-0.038, -0.03], [0.038, -0.03], [0, -high - 0.06]]);
    fill(ctx, lerpColor(leaf, colors.light, 0.18), [[-0.03, -0.034], [-0.004, -0.034], [-0.001, -high - 0.05]]);
  } else {
    ctx.save();
    ctx.translate(0, -0.03);
    drawFern(ctx, forkRand(rand), 0.075, leaf, colors, px);
    ctx.restore();
  }
  const clay = contrastingColor(colors.lawn, [colors.brick, colors.iron], 1.3);
  fill(ctx, clay, [[-0.024, -0.03], [0.024, -0.03], [0.017, 0.012], [-0.017, 0.012]]);
  fill(ctx, clay, [[-0.029, -0.036], [0.029, -0.036], [0.029, -0.025], [-0.029, -0.025]]);
}

function drawVisitor(ctx: Ctx, rand: Rand, colors: Colors) {
  const [kind, cloth, second, skin, facing] = rolls(rand, 5);
  const { lawn, ink, light, flowers, iron } = colors;
  const face = pick(colors.skins, skin);
  const dress = contrastingColor(lawn, [pick(flowers, cloth), ...flowers, iron], 1.6);
  const trim = contrastingColor(dress, [pick([light, ...flowers], second), light, ink], 1.5);
  ctx.save();
  ctx.scale(facing < 0.5 ? -0.155 : 0.155, 0.155);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const hair = contrastingColor(face, [ink, light], 1.6);
  const head = () => {
    disc(ctx, hair, -0.02, -0.885, 0.088);
    disc(ctx, face, 0.012, -0.87, 0.074);
  };
  if (kind < 0.42) {
    // A lady with a wide skirt and a parasol
    const skirt: P[] = [[-0.05, -0.55], [0.05, -0.55], [0.2, -0.26], [0.27, 0], [-0.3, 0], [-0.24, -0.26]];
    line(ctx, lawn, 0.08, [...skirt, skirt[0]]);
    fill(ctx, dress, skirt);
    line(ctx, trim, 0.026, [[-0.285, -0.055], [0.26, -0.055]]);
    line(ctx, trim, 0.018, [[-0.265, -0.11], [0.24, -0.11]]);
    fill(ctx, dress, [[-0.075, -0.78], [0.08, -0.78], [0.052, -0.54], [-0.05, -0.54]]);
    line(ctx, dress, 0.058, [[0.05, -0.74], [0.19, -0.62], [0.17, -0.76]]);
    head();
    disc(ctx, trim, 0.0, -0.94, 0.15, 0.035);
    disc(ctx, trim, -0.01, -0.965, 0.075, 0.05);
    line(ctx, contrastingColor(lawn, [iron, ink], 2), 0.018, [[0.17, -0.6], [0.05, -1.24]]);
    ctx.fillStyle = trim;
    ctx.beginPath();
    ctx.arc(0.07, -1.14, 0.3, Math.PI - 0.18, TAU - 0.18);
    ctx.quadraticCurveTo(0.26, -1.23, 0.17, -1.17);
    ctx.quadraticCurveTo(0.09, -1.19, 0.0, -1.13);
    ctx.quadraticCurveTo(-0.1, -1.16, -0.225, -1.09);
    ctx.fill();
  } else {
    const coat = kind < 0.72 ? contrastingColor(lawn, [iron, ink, light], 2) : dress;
    const legs = contrastingColor(lawn, [lerpColor(coat, light, 0.3), ink, light], 1.6);
    for (const width of [0.16, 0.09]) {
      line(ctx, width > 0.1 ? lawn : legs, width, [[-0.03, -0.42], [-0.08, 0]]);
      line(ctx, width > 0.1 ? lawn : legs, width, [[0.03, -0.42], [0.1, 0]]);
    }
    fill(ctx, coat, [[-0.1, -0.78], [0.1, -0.78], [0.085, -0.5], [0.12, -0.34], [-0.15, -0.3], [-0.085, -0.5]]);
    line(ctx, light, 0.024, [[0.055, -0.76], [0.045, -0.62]]);
    head();
    if (kind < 0.72) {
      // A gentleman with a top hat and a cane
      fill(ctx, coat, [[-0.13, -0.92], [0.13, -0.92], [0.13, -0.945], [0.075, -0.945], [0.085, -1.12], [-0.085, -1.12], [-0.075, -0.945], [-0.13, -0.945]]);
      line(ctx, trim, 0.026, [[-0.07, -0.965], [0.07, -0.965]]);
      line(ctx, coat, 0.07, [[0.07, -0.72], [0.17, -0.56], [0.24, -0.5]]);
      line(ctx, contrastingColor(lawn, [iron, ink], 2), 0.02, [[0.24, -0.52], [0.28, 0]]);
    } else {
      // The gardener with a straw hat and a watering can
      fill(ctx, light, [[-0.07, -0.72], [0.07, -0.72], [0.1, -0.24], [-0.09, -0.24]]);
      const straw = nearestHue(flowers, 48);
      disc(ctx, straw, 0, -0.935, 0.165, 0.032);
      disc(ctx, straw, 0, -0.965, 0.08, 0.055);
      line(ctx, coat, 0.07, [[0.07, -0.72], [0.18, -0.54], [0.3, -0.48]]);
      const can = contrastingColor(lawn, [trim, iron], 1.5);
      fill(ctx, can, [[0.25, -0.46], [0.42, -0.46], [0.43, -0.26], [0.24, -0.26]]);
      line(ctx, can, 0.03, [[0.42, -0.32], [0.56, -0.44], [0.6, -0.42]]);
      ctx.strokeStyle = can;
      ctx.lineWidth = 0.024;
      ctx.beginPath();
      ctx.arc(0.32, -0.46, 0.075, Math.PI, TAU);
      ctx.stroke();
      line(ctx, light, 0.013, [[0.6, -0.4], [0.68, -0.22]]);
      line(ctx, light, 0.013, [[0.58, -0.38], [0.62, -0.18]]);
    }
  }
  ctx.restore();
}

// scheme-mode: semantic — leaves and glass are tones of the greenest colours, the iron is the darkest or lightest, flowers and clothes use the rest
export const victorianGlasshousePalms: PatternGenerator = {
  name: 'victorian-glasshouse-palms',
  displayName: 'Victorian Glasshouse Palms',
  description:
    'A great iron glasshouse with arched frames and hundreds of panes, some fogged or open, over palms, banana leaves, ferns, orchids, hanging baskets and a spiral stair, with visitors in front. Greenhouse, conservatory, botanical garden.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const paneSize = getParam(options, paramDefs, 'paneSize');
    const plants = getParam(options, paramDefs, 'plants');
    const ironwork = getParam(options, paramDefs, 'ironwork');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const single = fgColors.every((color) => color === fgColors[0]);
    const chromatic = single ? fgColors : withoutColor(fgColors, dark ? light : ink);
    const green = nearestHue(chromatic, 140);
    const olive = lerpColor(green, nearestHue(chromatic, 55), 0.38);
    const teal = lerpColor(green, nearestHue(chromatic, 190), 0.4);
    const flowers = single ? fgColors : withoutColor(chromatic, green);
    const deep = dark ? bg : ink;
    const colors: Colors = {
      light,
      ink,
      dark,
      iron: dark ? light : single ? fgColors[0] : ink,
      air: dark
        ? [lerpColor(bg, teal, 0.24), lerpColor(bg, teal, 0.17), lerpColor(bg, teal, 0.1)]
        : [lerpColor(light, teal, 0.14), lerpColor(light, teal, 0.24), lerpColor(light, teal, 0.36)],
      fog: dark ? lerpColor(bg, light, 0.42) : lerpColor(light, teal, 0.06),
      sheen: light,
      lawn: dark ? lerpColor(bg, green, 0.1) : lerpColor(light, green, 0.1),
      lawnMark: dark ? lerpColor(bg, green, 0.32) : lerpColor(light, green, 0.36),
      far: (dark ? [0.42, 0.34] : [0.42, 0.52]).map((k) => lerpColor(dark ? bg : light, teal, k)),
      mid: dark ? [lerpColor(green, bg, 0.3), lerpColor(teal, bg, 0.26), lerpColor(olive, bg, 0.3)] : single ? [lerpColor(light, green, 0.7), lerpColor(light, green, 0.6)] : [lerpColor(green, light, 0.12), lerpColor(teal, light, 0.12), lerpColor(olive, light, 0.08)],
      near: dark ? [green, olive, lerpColor(teal, light, 0.1)] : single ? [lerpColor(light, green, 0.86), lerpColor(light, green, 0.78)] : [lerpColor(green, deep, 0.24), lerpColor(olive, deep, 0.2), lerpColor(teal, deep, 0.24)],
      flowers,
      bark: contrastingColor(dark ? bg : light, [lerpColor(nearestHue(flowers, 28), deep, 0.35), ink], 1.7),
      brick: dark ? lerpColor(nearestHue(flowers, 12), bg, 0.45) : lerpColor(nearestHue(flowers, 12), light, single ? 0.4 : 0.22),
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527'] : [lerpColor(light, flowers[0], 0.2), lerpColor(light, ink, 0.4), lerpColor(light, flowers[0], 0.45)],
    };

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;
    ctx.fillStyle = colors.lawn;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Panes smaller than a few pixels would turn into a grey net.
    const style: Style = { pane: Math.max(0.05 * paneSize, px * 7), plants, ironwork, px, colors };
    const shiftY = place(0)();
    const wallAt = (row: number, col: number) => (col + (row & 1) * 0.5 + (place(1, row, col)() - 0.5) * 0.36) * VAULT;
    const vaultAt = (row: number, col: number): Vault => {
      const own = place(2, row, col);
      return { left: wallAt(row, col), right: wallAt(row, col + 1), rolls: rolls(own, 6), rand: forkRand(own) };
    };
    for (let row = Math.floor((-reachY - 0.2) / ROW) - 1; (row - 1.2) * ROW < reachY + 0.2; row++) {
      const floor = (row + shiftY) * ROW;
      if (floor + 0.4 < -reachY || floor - 0.95 > reachY) continue;
      const [first, last] = [Math.floor(-reachX / VAULT) - 2, Math.ceil(reachX / VAULT) + 1];
      // Lawn with small flowers in front of this row
      ctx.fillStyle = colors.lawn;
      ctx.fillRect(-reachX - 0.01, floor + 0.04, reachX * 2 + 0.02, ROW);
      ctx.fillStyle = colors.dark ? lerpColor(colors.lawn, light, 0.2) : lerpColor(light, nearestHue(flowers, 42), 0.24);
      ctx.fillRect(-reachX - 0.01, floor + 0.05, reachX * 2 + 0.02, 0.045);
      for (let col = Math.floor(-reachX / 0.07) - 1; col * 0.07 < reachX; col++) {
        for (let i = 0; i < 5; i++) {
          const [there, jx, jy, kind, size] = rolls(place(3, row, col, i), 5);
          if (there > 0.6) continue;
          const [x, y] = [(col + jx) * 0.07, floor + 0.13 + (i + jy) * 0.075];
          if (kind < 0.4) disc(ctx, pick(flowers, size), x, y, 0.0045 + size * 0.003);
          else line(ctx, colors.lawnMark, Math.max(0.0028, px * 0.7), [[x - 0.007, y - 0.012], [x, y], [x + 0.007, y - 0.013]]);
        }
      }
      // Shrubs at the far end of the garden, half hidden by the next row
      for (let col = Math.floor(-reachX / 0.13) - 1; (col - 1) * 0.13 < reachX; col++) {
        const [there, jx, jy, size, tone] = rolls(place(5, row, col), 5);
        if (there > 0.78) continue;
        const [x, y, r] = [(col + jx) * 0.13, floor + 0.3 + jy * 0.05, 0.04 + size * 0.045];
        const shrub = lerpColor(colors.lawnMark, pick(colors.mid, tone), 0.25);
        disc(ctx, colors.lawn, x, y, r + 0.008);
        disc(ctx, shrub, x, y, r);
        disc(ctx, lerpColor(shrub, light, 0.25), x - r * 0.25, y - r * 0.3, r * 0.6);
        ctx.fillStyle = shrub;
        ctx.fillRect(x - r, y, r * 2, 0.3);
        if (size > 0.45) for (let i = 0; i < 6; i++) disc(ctx, pick(flowers, tone), x + Math.cos(i * 2.4) * r * (0.25 + i * 0.1), y - r * 0.1 + Math.sin(i * 2.4) * r * (0.25 + i * 0.1), 0.0065);
      }
      for (let col = first; col <= last; col++) {
        const vault = vaultAt(row, col);
        if (vault.right < -reachX - 0.05 || vault.left > reachX + 0.05) continue;
        ctx.save();
        ctx.translate((vault.left + vault.right) / 2, floor);
        drawVault(ctx, vault, style);
        ctx.restore();
      }
      for (let col = first; col <= last + 1; col++) {
        const x = wallAt(row, col);
        if (Math.abs(x) > reachX + 0.15) continue;
        const high = Math.max(vaultAt(row, col - 1).rolls[1], vaultAt(row, col).rolls[1]) * 0.09 + 0.27;
        ctx.save();
        ctx.translate(x, floor);
        drawColumn(ctx, high, ironwork, colors, px);
        ctx.restore();
      }
      for (let slot = Math.floor(-reachX / 0.17) - 1; slot * 0.17 < reachX + 0.1; slot++) {
        const own = place(4, row, slot);
        const [there, jx, kind] = rolls(own, 3);
        const stream = forkRand(own);
        if (there > 0.72) continue;
        ctx.save();
        ctx.translate((slot + 0.2 + jx * 0.6) * 0.17, floor + (kind < 0.62 ? 0.075 : 0.1));
        if (kind < 0.62) drawPot(ctx, stream, colors, px);
        else drawVisitor(ctx, stream, colors);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
