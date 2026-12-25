import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.8, max: 1.12, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'branching', label: 'Branches', min: 3, max: 8, step: 1, defaultValue: 5 },
  {
    type: 'select',
    key: 'season',
    label: 'Season',
    options: [
      { value: 0, label: 'All seasons together' },
      { value: 1, label: 'Spring blossom' },
      { value: 2, label: 'Summer green' },
      { value: 3, label: 'Autumn leaves' },
      { value: 4, label: 'First snow' },
    ],
    defaultValue: 0,
  },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = lerpColor(color, this.ink, 0.76);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.76), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

type Stop = readonly [x: number, y: number, halfWidth: number];
interface Rib {
  x: number;
  y: number;
  tx: number;
  ty: number;
  w: number;
}

/** A body along a smooth spine */
function sweep(stops: readonly Stop[], perSpan = 7): Rib[] {
  const ribs: Rib[] = [];
  const at = (i: number) => stops[clamp(i, 0, stops.length - 1)];
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = i === 0 ? 0 : 1; k <= perSpan; k++) {
      const t = k / perSpan;
      const curve = (j: 0 | 1 | 2) =>
        0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      ribs.push({ x: curve(0), y: curve(1), tx: 1, ty: 0, w: Math.max(0.003, curve(2)) });
    }
  }
  ribs.forEach((rib, i) => {
    const [p, q] = [ribs[Math.max(0, i - 1)], ribs[Math.min(ribs.length - 1, i + 1)]];
    const long = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    rib.tx = (q.x - p.x) / long;
    rib.ty = (q.y - p.y) / long;
  });
  return ribs;
}

/** The point at `t` along the body and `v` across it, from edge -1 to edge 1 */
function onBody(ribs: readonly Rib[], t: number, v: number): Dot {
  const f = clamp(t) * (ribs.length - 1);
  const i = Math.min(ribs.length - 2, Math.floor(f));
  const [a, b] = [ribs[i], ribs[i + 1]];
  const k = f - i;
  const w = mix(a.w, b.w, k) * v;
  return [mix(a.x, b.x, k) - mix(a.ty, b.ty, k) * w, mix(a.y, b.y, k) + mix(a.tx, b.tx, k) * w];
}

function traceHull(ctx: Ctx, ribs: readonly Rib[], v = 1) {
  ribs.forEach(({ x, y, tx, ty, w }, i) => (i ? ctx.lineTo(x - ty * w * v, y + tx * w * v) : ctx.moveTo(x - ty * w * v, y + tx * w * v)));
  [...ribs].reverse().forEach(({ x, y, tx, ty, w }) => ctx.lineTo(x + ty * w * v, y - tx * w * v));
  ctx.closePath();
}

const ROW = 0.52;
const GROUP = 1.02;

interface Look {
  ink: string;
  pale: string;
  wall: string;
  wood: string;
  bark: string;
  bone: string;
  gold: string;
  red: string;
  green: string;
  blue: string;
  stone: string;
  brights: string[];
}

type Leaf = 'pine' | 'leaf' | 'maple' | 'blossom' | 'wisteria' | 'fruit' | 'snow' | 'bare';
const SEASONS: readonly (readonly Leaf[])[] = [
  ['pine', 'maple', 'blossom', 'leaf', 'fruit', 'wisteria', 'snow'],
  ['blossom', 'wisteria', 'pine', 'blossom', 'leaf'],
  ['pine', 'leaf', 'fruit', 'leaf'],
  ['maple', 'pine', 'maple', 'fruit', 'maple'],
  ['snow', 'bare', 'snow'],
];

interface Coat {
  leaf: Leaf;
  /** Picks between related colours, 0 to 1 */
  tone: number;
  branches: number;
  bark: string;
}

interface Habit {
  /** The trunk from the soil at y = 0 to the tip, about one unit high */
  stops: readonly Stop[];
  /** Where along the trunk the first branch leaves */
  start: number;
  /** The sides that the branches take in turn */
  sides: readonly number[];
  reach: number;
  /** How far the lowest branches hang down, in radians */
  droop: number;
  /** Half the width of the cloud on the tip */
  crown: number;
  /** How much longer than usual the clouds are */
  flow?: number;
  /** Where a trunk that bends down carries its upper crown */
  head?: number;
  /** How far the roots reach over the soil, as a share of the usual length */
  grip?: number;
}

const UPRIGHT: Habit = { stops: [[0, 0.02, 0.085], [0.012, -0.28, 0.056], [-0.008, -0.58, 0.036], [0, -0.84, 0.014]], start: 0.3, sides: [1, -1], reach: 0.4, droop: 0.24, crown: 0.17 };
const CURVED: Habit = { stops: [[-0.02, 0.02, 0.1], [0.1, -0.2, 0.07], [-0.07, -0.43, 0.05], [0.07, -0.64, 0.032], [0, -0.82, 0.015]], start: 0.3, sides: [1, -1], reach: 0.38, droop: 0.2, crown: 0.19 };
const SLANTED: Habit = { stops: [[-0.2, 0.02, 0.085], [-0.07, -0.24, 0.06], [0.1, -0.48, 0.042], [0.2, -0.74, 0.015]], start: 0.36, sides: [-1, 1], reach: 0.38, droop: 0.12, crown: 0.19 };
const WINDSWEPT: Habit = { stops: [[-0.3, 0.02, 0.09], [-0.24, -0.2, 0.066], [-0.08, -0.42, 0.048], [0.14, -0.6, 0.03], [0.28, -0.7, 0.012]], start: 0.32, sides: [1], reach: 0.42, droop: 0.02, crown: 0.2, flow: 1.35 };
const CASCADE: Habit = { stops: [[-0.03, 0.02, 0.07], [-0.07, -0.13, 0.062], [0.03, -0.24, 0.052], [0.21, -0.17, 0.044], [0.27, 0.06, 0.034], [0.35, 0.3, 0.024], [0.4, 0.47, 0.012]], start: 0.5, sides: [1, -1], reach: 0.27, droop: -0.05, crown: 0.14, head: 0.3, grip: 0.4 };
const HANGING: Habit = { stops: [[-0.1, 0.02, 0.08], [-0.13, -0.17, 0.066], [0.02, -0.32, 0.05], [0.24, -0.26, 0.034], [0.44, -0.12, 0.013]], start: 0.42, sides: [1, -1], reach: 0.3, droop: 0, crown: 0.16, head: 0.42, grip: 0.45 };
const LITERATI: Habit = { stops: [[-0.08, 0.02, 0.055], [0.08, -0.22, 0.036], [-0.07, -0.47, 0.03], [0.09, -0.7, 0.022], [0.02, -0.86, 0.011]], start: 0.68, sides: [-1, 1], reach: 0.3, droop: 0.3, crown: 0.17 };
const OLD: Habit = { stops: [[0.06, 0.02, 0.15], [-0.07, -0.17, 0.115], [0.09, -0.36, 0.08], [-0.05, -0.55, 0.05], [0.03, -0.74, 0.018]], start: 0.36, sides: [-1, 1], reach: 0.38, droop: 0.12, crown: 0.21 };
const YOUNG: Habit = { stops: [[0, 0.02, 0.06], [0.03, -0.4, 0.036], [0, -0.8, 0.013]], start: 0.42, sides: [1, -1], reach: 0.24, droop: 0.05, crown: 0.16 };

// ── Foliage ─────────────────────────────────────────────────────────────────

function leafColor(look: Look, leaf: Leaf, tone: number): string {
  const { green, ink, pale, red, gold, blue } = look;
  if (leaf === 'maple') return tone < 0.55 ? red : lerpColor(gold, red, tone < 0.8 ? 0 : 0.35);
  if (leaf === 'blossom') return lerpColor(red, pale, 0.38 + tone * 0.24);
  if (leaf === 'wisteria') return lerpColor(green, pale, 0.18);
  if (leaf === 'pine' || leaf === 'snow') return lerpColor(green, ink, 0.12 + tone * 0.14);
  return lerpColor(lerpColor(green, gold, tone * 0.34), pale, 0.08);
}

/** A trained cloud of leaves: flat below, round above, `w` from the middle to the edge */
function drawCloud(pen: Pen, look: Look, coat: Coat, x: number, y: number, w: number, roll: number) {
  const { leaf } = coat;
  const { ctx } = pen;
  const h = w * 0.4;
  if (leaf === 'bare') {
    // Only twigs, by the same rule as the branches: every fork is shorter by a third.
    const fork = (from: Dot, angle: number, long: number, depth: number) => {
      const to: Dot = [from[0] + Math.cos(angle) * long, from[1] + Math.sin(angle) * long * 0.62];
      pen.line(coat.bark, 0.006 + depth * 0.004, from, to);
      if (depth > 0) for (const turn of [-0.5, 0.42]) fork(to, angle + turn, long * 0.67, depth - 1);
      else if (mod(to[0] * 37 + roll, 1) < 0.55) pen.disc(look.pale, to[0], to[1] - 0.006, 0.02, 0.011);
    };
    for (const angle of [-2.6, -1.95, -1.2, -0.55]) fork([x, y + h * 0.3], angle, w * 0.5, 2);
    pen.blob(look.pale, [[x - w * 0.5, y + h * 0.1], [x, y - h * 0.34], [x + w * 0.52, y + h * 0.08], [x, y + h * 0.26]], 0.004);
    return;
  }
  const color = leafColor(look, leaf, coat.tone);
  const shade = lerpColor(color, look.ink, 0.34);
  const lit = lerpColor(color, look.pale, 0.3);
  const count = Math.max(4, Math.round(w / 0.042));
  const bumps = Array.from({ length: count }, (_, i): [number, number, number] => {
    const u = ((i + 0.5) / count) * 2 - 1;
    const arch = Math.sqrt(1 - u * u);
    const jitter = mod(roll * 7 + i * 0.618, 1);
    return [x + u * w * 0.9, y - h * (0.12 + arch * 0.42) + jitter * h * 0.12, h * (0.34 + arch * 0.16 + jitter * 0.08)];
  });
  const union = (c: Ctx, dy: number, base: boolean) => {
    if (base) {
      c.moveTo(x + w, y + dy);
      c.ellipse(x, y + dy, w, h * 0.42, 0, 0, TAU);
    }
    for (const [bx, by, r] of bumps) {
      c.moveTo(bx + r, by + dy);
      c.arc(bx, by + dy, r, 0, TAU);
    }
  };
  if (leaf === 'wisteria') {
    const petal = nearestHue(look.brights, 275);
    for (let i = 0; i < count; i++) {
      const u = ((i + 0.5) / count) * 2 - 1;
      const long = w * (0.5 + 0.55 * mod(roll * 5 + i * 0.382, 1)) * (1 - u * u * 0.4);
      const steps = Math.max(4, Math.round(long / 0.022));
      const stem = x + u * w * 0.86;
      const tint = lerpColor(petal, look.pale, i % 2 ? 0.24 : 0.44);
      pen.form(tint, (c) => {
        for (let k = 0; k < steps * 2; k++) {
          const far = k / steps / 2;
          const r = 0.019 * (1 - far * 0.6);
          const sx = stem + (k % 2 ? 1 : -1) * 0.017 * (1 - far * 0.9);
          c.moveTo(sx + r, y + h * 0.3 + k * 0.011);
          c.arc(sx, y + h * 0.3 + k * 0.011, r, 0, TAU);
        }
      }, 0.004);
    }
  }
  pen.form(shade, (c) => {
    union(c, h * 0.16, true);
    union(c, 0, true);
  });
  pen.form(color, (c) => union(c, 0, true), 0);
  ctx.fillStyle = lit;
  ctx.beginPath();
  for (const [bx, by, r] of bumps) {
    ctx.moveTo(bx + r * 0.5, by - r * 0.3);
    ctx.ellipse(bx - r * 0.12, by - r * 0.3, r * 0.62, r * 0.44, 0, 0, TAU);
  }
  ctx.fill();
  if (pen.pixel * w > 13) {
    // Texture: needles, leaves or flowers, one colour at a time
    const spots = Array.from({ length: count * 3 }, (_, i): Dot => {
      const u = mod(roll + i * 0.618, 1) * 1.8 - 0.9;
      const v = mod(roll * 3 + i * 0.382, 1);
      return [x + u * w, y + h * mix(-0.62 * Math.sqrt(1 - u * u) - 0.1, 0.34, v)];
    });
    [shade, lit].forEach((ink, layer) => {
      ctx.beginPath();
      spots.forEach(([sx, sy], i) => {
        if (i % 2 !== layer) return;
        if (leaf === 'pine' || leaf === 'snow') {
          for (const angle of [-2.3, -1.85, -1.3, -0.85]) {
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx + Math.cos(angle) * 0.03, sy + Math.sin(angle) * 0.03);
          }
        } else if (leaf === 'maple') {
          const turn = i * 2.1;
          for (let k = 0; k <= 10; k++) {
            const r = k % 2 ? 0.0065 : 0.0185;
            ctx[k ? 'lineTo' : 'moveTo'](sx + Math.cos(turn + (k / 10) * TAU) * r, sy + Math.sin(turn + (k / 10) * TAU) * r);
          }
        } else if (leaf === 'blossom') {
          for (let k = 0; k < 5; k++) {
            const [px, py] = [sx + Math.cos((k / 5) * TAU + i) * 0.0095, sy + Math.sin((k / 5) * TAU + i) * 0.0095];
            ctx.moveTo(px + 0.0078, py);
            ctx.arc(px, py, 0.0078, 0, TAU);
          }
        } else {
          ctx.moveTo(sx + 0.013, sy);
          ctx.ellipse(sx, sy, 0.013, 0.007, i, 0, TAU);
        }
      });
      if (leaf === 'pine' || leaf === 'snow') {
        ctx.lineWidth = Math.max(0.0055, 0.7 / pen.pixel);
        ctx.lineCap = 'round';
        ctx.strokeStyle = ink;
        ctx.stroke();
      } else {
        ctx.fillStyle = leaf === 'blossom' ? (layer ? look.pale : lerpColor(color, look.red, 0.5)) : ink;
        ctx.fill();
      }
    });
    if (leaf === 'blossom') {
      ctx.fillStyle = look.gold;
      ctx.beginPath();
      spots.forEach(([sx, sy], i) => i % 2 && (ctx.moveTo(sx + 0.005, sy), ctx.arc(sx, sy, 0.005, 0, TAU)));
      ctx.fill();
    }
  }
  if (leaf === 'fruit') {
    const fruit = contrastingColor(color, [coat.tone < 0.5 ? look.red : look.gold, look.gold, look.pale], 1.3);
    for (let i = 0; i < Math.max(2, count >> 1); i++) {
      const u = (i + 0.5) / Math.max(2, count >> 1);
      const [fx, fy] = [x + (u * 1.6 - 0.8) * w, y + h * (0.16 + 0.34 * mod(roll * 9 + i * 0.618, 1))];
      pen.ball(fruit, fx, fy, 0.024, 0.024, 0, 0.005);
      pen.disc(lerpColor(fruit, look.pale, 0.6), fx - 0.008, fy - 0.008, 0.007);
    }
  }
  if (leaf === 'snow') {
    const white = lerpColor(look.pale, color, 0.06);
    pen.form(white, (c) => {
      for (const [bx, by, r] of bumps) {
        c.moveTo(bx + r * 0.94, by - r * 0.42);
        c.ellipse(bx, by - r * 0.42, r * 0.94, r * 0.62, 0, 0, TAU);
      }
    }, 0.004);
  }
}

// ── Trees ───────────────────────────────────────────────────────────────────

/** Trunk, trained branches by a growth rule, and a cloud on every tip */
function drawTree(pen: Pen, look: Look, habit: Habit, coat: Coat, rand: Rand, wired = false) {
  const { stops, start, sides, reach, droop, crown, flow = 1, head, grip = 1 } = habit;
  const { bark } = coat;
  const ribs = sweep(stops);
  const sizes = rolls(rand, 24);
  const n = coat.branches;
  interface Bough {
    path: Dot[];
    thick: number;
    clouds: [x: number, y: number, w: number][];
    back: boolean;
  }
  const boughs = Array.from({ length: n }, (_, i): Bough => {
    // Every branch leaves on the next side, is a little shorter than the last one, and hangs less.
    const u = n === 1 ? 0 : i / (n - 1);
    const side = sides[i % sides.length];
    const from = onBody(ribs, mix(start, 0.94, u ** 0.9), 0);
    const long = reach * mix(1, 0.4, u) * (0.88 + sizes[i] * 0.24);
    const angle = mix(droop, -0.42, u);
    const [dx, dy] = [Math.cos(angle) * side, Math.sin(angle)];
    // The bends that wire leaves behind
    const kink = (t: number, off: number): Dot => [from[0] + dx * long * t - dy * off * long * side, from[1] + dy * long * t + off * long];
    const path: Dot[] = [from, kink(0.26, -0.09), kink(0.52, 0.045), kink(0.78, -0.03), kink(1, -0.09)];
    const w = Math.max(0.11, long * 0.46) * flow;
    const clouds: Bough['clouds'] = [[path[4][0] + side * w * 0.12, path[4][1] - 0.02, w]];
    if (long > reach * 0.56) clouds.unshift([mix(path[2][0], path[1][0], 0.3), path[2][1] - long * 0.24, w * 0.66]);
    return { path, thick: mix(0.034, 0.014, u) * (stops[0][2] / 0.09) ** 0.5, clouds, back: i % 3 === 2 };
  });
  const drawBough = ({ path, thick, clouds }: Bough) => {
    pen.limb(bark, thick * 0.9, ...path.slice(0, 3));
    pen.limb(bark, thick * 0.62, ...path.slice(2));
    pen.line(bark, thick * 0.9, ...path.slice(0, 3));
    if (wired) {
      for (let k = 1; k < 9; k++) {
        const t = k / 9;
        const j = Math.min(3, Math.floor(t * 4));
        const [px, py] = [mix(path[j][0], path[j + 1][0], t * 4 - j), mix(path[j][1], path[j + 1][1], t * 4 - j)];
        pen.line(look.gold, 0.007, [px - 0.007, py - thick * 0.6], [px + 0.007, py + thick * 0.6]);
      }
    }
    clouds.forEach(([x, y, w], i) => {
      const fork = clouds.length > 1 && i === 0 ? path[2] : path[3];
      for (const k of [-0.62, -0.2, 0.24, 0.64]) pen.line(bark, 0.009, fork, [mix(fork[0], x + k * w, 0.6), mix(fork[1], y, 0.5)], [x + k * w, y]);
    });
    clouds.forEach(([x, y, w], i) => drawCloud(pen, look, coat, x, y, w, sizes[8 + ((i * 5 + Math.round(w * 99)) % 12)]));
  };
  for (const bough of boughs) if (bough.back) drawBough(bough);
  // Roots that grip the soil
  const [bx, by, bw] = stops[0];
  [-1, -0.45, 0.5, 1].forEach((k, i) => {
    const long = (0.09 + sizes[20 + i] * 0.06) * grip;
    pen.form(lerpColor(bark, look.ink, i % 2 ? 0.12 : 0), (c) => traceHull(c, sweep([[bx + k * bw * 0.6, by - 0.08, bw * 0.34], [bx + k * bw * 1.15, by - 0.024, bw * 0.26], [bx + k * (bw * mix(0.8, 1.2, grip) + long), by + 0.004, 0.006]], 4)));
  });
  pen.form(bark, (c) => traceHull(c, ribs));
  // Bark: long cracks and one lit edge
  const strip = (v: number, t0: number, t1: number, wave: number) => Array.from({ length: 9 }, (_, i) => onBody(ribs, mix(t0, t1, i / 8), v + wave * (i % 2 ? 1 : -1)));
  pen.line(lerpColor(bark, look.pale, 0.34), 0.011, ...strip(-0.58, 0.04, 0.82, 0.06));
  for (const [v, t0, t1] of [[0.62, 0, 0.86], [0.22, 0.02, 0.5], [-0.16, 0.12, 0.7]]) pen.line(lerpColor(bark, look.ink, 0.45), 0.009, ...strip(v, t0, t1, 0.1));
  for (const bough of boughs) if (!bough.back) drawBough(bough);
  if (head) {
    const [hx, hy] = onBody(ribs, head, 0);
    for (const [dx, dy, w] of [[-0.17, -0.1, 0.15], [0.09, -0.15, 0.15], [-0.05, -0.27, 0.17]]) {
      pen.limb(bark, 0.022, [hx, hy], [hx + dx * 0.4, hy + dy * 0.7], [hx + dx, hy + dy]);
      drawCloud(pen, look, coat, hx + dx, hy + dy, w, sizes[21 + (dx > 0 ? 1 : 0)]);
    }
  }
  const tip = onBody(ribs, 1, 0);
  drawCloud(pen, look, coat, tip[0], tip[1] + crown * 0.08, crown, sizes[23]);
}

/** Bleached dead wood: a pale strip up the trunk and two bare spikes */
function drawDeadWood(pen: Pen, look: Look, habit: Habit) {
  const ribs = sweep(habit.stops);
  const edge = (v: number, from: number, to: number) => Array.from({ length: 9 }, (_, i) => onBody(ribs, mix(from, to, i / 8), v + (i % 2 ? 0.1 : -0.08)));
  pen.blob(look.bone, [...edge(0.78, 0, 0.62), ...edge(0.02, 0.05, 0.6).reverse()], 0.006);
  pen.line(lerpColor(look.bone, look.ink, 0.4), 0.007, ...edge(0.42, 0.06, 0.52));
  for (const [t, v, dx, dy] of [[0.34, 0.9, -0.2, -0.13], [0.6, -0.8, 0.17, -0.12]]) {
    const [x, y] = onBody(ribs, t, v * 0.5);
    pen.form(look.bone, (c) => traceHull(c, sweep([[x, y, 0.026], [x + dx * 0.55, y + dy * 0.3, 0.016], [x + dx, y + dy, 0.004]], 4)), 0.006);
    pen.form(look.bone, (c) => traceHull(c, sweep([[x + dx * 0.5, y + dy * 0.28, 0.011], [x + dx * 0.7, y + dy * 0.05, 0.004]], 4)), 0.005);
  }
}

function drawRock(pen: Pen, look: Look, w: number, h: number, roll: number) {
  const outline: Dot[] = [[-w, 0.02], [-w * 0.86, -h * 0.4], [-w * (0.5 + roll * 0.14), -h * 0.72], [-w * 0.3, -h], [w * 0.22, -h * 1.02], [w * 0.5, -h * (0.66 + roll * 0.1)], [w * 0.82, -h * 0.44], [w, 0.02]];
  pen.poly(look.stone, outline);
  pen.poly(lerpColor(look.stone, look.pale, 0.34), [outline[1], outline[2], outline[3], [-w * 0.18, -h * 0.6], [-w * 0.5, -h * 0.3]], 0);
  pen.poly(lerpColor(look.stone, look.ink, 0.28), [outline[4], outline[5], outline[6], outline[7], [w * 0.3, 0.02], [w * 0.36, -h * 0.5]], 0);
  pen.line(lerpColor(look.stone, look.ink, 0.5), 0.008, [-w * 0.18, -h * 0.6], [0, -h * 0.34], [-w * 0.1, 0]);
}

function drawMoss(pen: Pen, look: Look, w: number, roll: number) {
  const moss = lerpColor(look.green, look.gold, 0.2);
  pen.form(lerpColor(moss, look.ink, 0.12), (c) => {
    for (let i = 0; i < 5; i++) {
      const x = (i / 4 - 0.5) * 1.7 * w;
      const r = w * (0.24 + 0.08 * mod(roll * 9 + i * 0.6, 1));
      c.moveTo(x + r, 0.02);
      c.ellipse(x, 0.02, r, r * 0.34, 0, 0, TAU);
    }
  });
  for (let i = 0; i < 9; i++) pen.disc(lerpColor(moss, look.pale, 0.35), (i / 8 - 0.5) * 1.8 * w, 0.002 + 0.014 * mod(i * 0.62, 1), 0.012, 0.006);
}

/** Pot with its rim on y = 0 and its feet on y = h; `w` is half the width of the rim */
function drawPot(pen: Pen, look: Look, kind: number, w: number, h: number, color: string, roll: number) {
  const dark = lerpColor(color, look.ink, 0.3);
  const lit = lerpColor(color, look.pale, 0.34);
  const mark = contrastingColor(color, [look.pale, look.gold, look.ink], 1.5);
  if (kind === 4) {
    pen.poly(look.stone, [[-w * 1.1, 0.01], [-w * 0.6, -0.012], [w * 0.4, -0.006], [w * 1.12, 0.012], [w, h * 0.8], [w * 0.2, h], [-w * 0.9, h * 0.9]]);
    pen.line(lerpColor(look.stone, look.pale, 0.4), 0.008, [-w * 0.95, 0.018], [0, 0.012], [w * 0.9, 0.022]);
    return;
  }
  const foot = w * (kind === 1 ? 0.8 : 0.72);
  if (kind !== 3) for (const side of [-1, 1]) pen.box(dark, side * foot * 0.74 - w * 0.11, h * 0.82, w * 0.22, h * 0.2, 0.012);
  const wall = (c: Ctx) => {
    c.moveTo(-w * 0.95, 0);
    if (kind === 1 || kind === 2) c.bezierCurveTo(-w * 0.95, h * 0.7, -foot, h * 0.9, -foot * 0.8, h * 0.9);
    else c.lineTo(-w * (kind === 3 ? 0.72 : 0.84), h * (kind === 3 ? 1 : 0.9));
    c.lineTo(kind === 1 || kind === 2 ? foot * 0.8 : w * (kind === 3 ? 0.72 : 0.84), h * (kind === 3 ? 1 : 0.9));
    if (kind === 1 || kind === 2) c.bezierCurveTo(foot, h * 0.9, w * 0.95, h * 0.7, w * 0.95, 0);
    else c.lineTo(w * 0.95, 0);
    c.closePath();
  };
  pen.form(color, wall);
  pen.clip(wall, () => {
    pen.box(withAlpha(look.ink, 0.22), w * 0.5, 0, w * 0.6, h, 0, 0);
    pen.box(withAlpha(look.pale, 0.3), -w * 0.8, 0, w * 0.13, h, 0, 0);
    if (roll < 0.25) {
      // Waves
      for (let i = -5; i <= 5; i++) for (const r of [0.5, 0.28]) {
        pen.ctx.beginPath();
        pen.ctx.arc(i * w * 0.24, h * 0.76, w * 0.24 * r, Math.PI, TAU);
        pen.ctx.lineWidth = Math.max(0.008, 0.7 / pen.pixel);
        pen.ctx.strokeStyle = mark;
        pen.ctx.stroke();
      }
    } else if (roll < 0.45) {
      for (let i = -6; i <= 6; i++) pen.disc(mark, i * w * 0.16, h * 0.4, w * 0.045);
    } else if (roll < 0.62) {
      pen.box(mark, -w * 0.62, h * 0.32, w * 1.24, h * 0.34, 0.01, 0);
      pen.box(color, -w * 0.62 + 0.012, h * 0.32 + 0.012, w * 1.24 - 0.024, h * 0.34 - 0.024, 0.006, 0);
    } else if (roll < 0.8) {
      // Glaze that ran down
      pen.form(lit, (c) => {
        c.moveTo(-w, 0);
        for (let i = 0; i <= 8; i++) c.lineTo(-w + (i / 8) * 2 * w, h * (i % 2 ? 0.55 : 0.28));
        c.lineTo(w, 0);
        c.closePath();
      }, 0);
    } else pen.line(mark, 0.012, [-w, h * 0.42], [w, h * 0.42]);
  });
  pen.box(lit, -w, -0.004, w * 2, h * 0.2 + 0.008, 0.01);
}

/** Small table with its top on y = 0 and its feet on y = h */
function drawStand(pen: Pen, look: Look, w: number, h: number, roll: number) {
  const wood = lerpColor(look.wood, look.ink, 0.3 + roll * 0.2);
  const lit = lerpColor(wood, look.pale, 0.26);
  if (roll < 0.22 && h < 0.12) {
    // A slice of a root, polished
    pen.blob(wood, [[-w, 0], [-w * 0.3, -0.004], [w, 0], [w * 0.9, h * 0.5], [w * 0.5, h * 0.6], [w * 0.6, h], [w * 0.3, h], [0, h * 0.62], [-w * 0.4, h], [-w * 0.7, h], [-w * 0.8, h * 0.5]]);
    pen.line(lit, 0.01, [-w * 0.8, h * 0.16], [0, h * 0.24], [w * 0.8, h * 0.14]);
    return;
  }
  for (const side of [-1, 1]) {
    pen.blob(wood, [[side * w * 0.96, 0.01], [side * w * 0.9, h * 0.5], [side * w * 1.02, h * 0.96], [side * w * 0.84, h], [side * w * 0.74, h * 0.6], [side * w * 0.72, 0.02]]);
  }
  if (h > 0.2) pen.box(wood, -w * 0.86, h * 0.72, w * 1.72, 0.026, 0);
  pen.form(wood, (c) => {
    c.moveTo(-w * 0.9, 0);
    c.lineTo(-w * 0.8, Math.min(0.085, h * 0.55));
    c.quadraticCurveTo(0, Math.min(0.02, h * 0.2), w * 0.8, Math.min(0.085, h * 0.55));
    c.lineTo(w * 0.9, 0);
    c.closePath();
  });
  pen.box(lit, -w * 1.06, -0.008, w * 2.12, 0.034, 0.01);
}

// ── Things between the trees ────────────────────────────────────────────────

/** Each stands on y = 0 and is about one unit wide. */
function drawTool(pen: Pen, look: Look, kind: number, color: string, tone: number) {
  const steel = lerpColor(look.stone, look.pale, 0.42);
  const { ctx } = pen;
  if (kind === 0) {
    // Watering can with a long spout
    pen.line(lerpColor(color, look.ink, 0.76), 0.1, [0.12, -0.12], [0.4, -0.34], [0.66, -0.6]);
    pen.line(color, 0.062, [0.12, -0.12], [0.4, -0.34], [0.66, -0.6]);
    pen.poly(color, [[0.58, -0.68], [0.76, -0.56], [0.68, -0.48], [0.54, -0.6]]);
    ctx.beginPath();
    ctx.ellipse(-0.28, -0.34, 0.24, 0.27, 0, 0, TAU);
    ctx.lineWidth = 0.075;
    ctx.strokeStyle = lerpColor(color, look.ink, 0.45);
    ctx.stroke();
    pen.poly(color, [[-0.34, -0.5], [0.16, -0.5], [0.22, 0], [-0.4, 0]]);
    pen.poly(lerpColor(color, look.pale, 0.36), [[-0.26, -0.46], [-0.16, -0.46], [-0.18, -0.04], [-0.31, -0.04]], 0);
    pen.box(lerpColor(color, look.ink, 0.2), -0.37, -0.54, 0.56, 0.08, 0.03);
  } else if (kind === 1) {
    // Bonsai scissors with wide handles, leaning open
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(side * 0.17, -0.19, 0.13, 0.17, side * 0.3, 0, TAU);
      ctx.lineWidth = 0.1;
      ctx.strokeStyle = look.ink;
      ctx.stroke();
      ctx.lineWidth = 0.055;
      ctx.strokeStyle = contrastingColor(look.wall, [color, steel], 1.3);
      ctx.stroke();
      pen.poly(steel, [[side * 0.09, -0.34], [side * -0.02, -0.4], [side * -0.16, -0.86], [side * -0.05, -0.62]], 0.02);
    }
    pen.ball(look.gold, 0, -0.42, 0.05, 0.05, 0, 0.02);
  } else if (kind === 2) {
    // Rolls of wire
    for (const [x, r, wire] of [[-0.24, 0.24, look.gold], [0.26, 0.19, lerpColor(look.red, look.gold, 0.45)]] as const) {
      for (const [w, by] of [[0.13, 0.7], [0.085, 0]] as const) {
        ctx.beginPath();
        ctx.ellipse(x, -r - 0.05, r * 0.86, r, 0, 0, TAU);
        ctx.lineWidth = w;
        ctx.strokeStyle = lerpColor(wire, look.ink, by);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.ellipse(x, -r - 0.05, r * 0.86, r, 0, 0, TAU);
      ctx.lineWidth = 0.02;
      ctx.strokeStyle = lerpColor(wire, look.pale, 0.55);
      ctx.stroke();
      pen.line(wire, 0.03, [x + r * 0.5, -0.1], [x + r * 1.1, -0.05], [x + r * 1.5, -0.12]);
    }
  } else if (kind === 3) {
    // Stone lantern
    pen.box(look.stone, -0.24, -0.09, 0.48, 0.09, 0.02);
    pen.box(look.stone, -0.08, -0.36, 0.16, 0.28, 0);
    pen.box(look.stone, -0.23, -0.42, 0.46, 0.07, 0.02);
    pen.box(look.stone, -0.17, -0.63, 0.34, 0.22, 0.02);
    pen.box(lerpColor(look.gold, look.pale, 0.35), -0.08, -0.59, 0.16, 0.14, 0.02, 0.012);
    pen.poly(lerpColor(look.stone, look.ink, 0.2), [[-0.36, -0.58], [-0.12, -0.78], [0.12, -0.78], [0.36, -0.58], [0.2, -0.64], [-0.2, -0.64]]);
    pen.ball(look.stone, 0, -0.84, 0.06, 0.08);
  } else if (kind === 4) {
    // Moss ball on a dish
    const moss = lerpColor(look.green, look.gold, 0.15);
    pen.box(color, -0.4, -0.09, 0.8, 0.09, [0.02, 0.02, 0.07, 0.07]);
    pen.ball(lerpColor(moss, look.ink, 0.18), 0, -0.32, 0.28, 0.25);
    for (let i = 0; i < 26; i++) {
      const [a, r] = [i * 2.4, Math.sqrt(i / 26) * 0.24];
      pen.disc(lerpColor(moss, look.pale, i % 3 ? 0.12 : 0.4), Math.cos(a) * r, -0.32 + Math.sin(a) * r * 0.88, 0.034, 0.022);
    }
    for (const [dx, dy] of [[-0.42, -0.36], [-0.22, -0.52], [0.04, -0.58], [0.28, -0.46], [0.44, -0.28]]) pen.line(look.green, 0.036, [dx * 0.1, -0.52], [dx * 0.5, -0.54 + dy * 0.7], [dx, -0.52 + dy * 0.62]);
  } else if (kind === 5) {
    // The cat keeps watch, or sleeps
    const fur = contrastingColor(look.wall, [tone < 0.5 ? look.ink : lerpColor(look.gold, look.red, 0.3), look.pale], 1.7);
    const eye = contrastingColor(fur, [look.gold, look.pale, look.ink], 1.8);
    pen.line(lerpColor(fur, look.ink, 0.76), 0.13, [-0.26, -0.08], [-0.52, -0.06], [-0.56, -0.3], [-0.44, -0.36]);
    pen.line(fur, 0.085, [-0.26, -0.08], [-0.52, -0.06], [-0.56, -0.3], [-0.44, -0.36]);
    pen.blob(fur, [[-0.32, 0], [-0.32, -0.26], [-0.06, -0.52], [0.2, -0.5], [0.24, -0.2], [0.24, 0]]);
    pen.poly(fur, [[-0.06, -0.72], [-0.05, -0.95], [0.1, -0.82], [0.22, -0.82], [0.37, -0.95], [0.38, -0.7]]);
    pen.ball(fur, 0.16, -0.65, 0.23, 0.2);
    for (const side of [-1, 1]) {
      pen.disc(eye, 0.17 + side * 0.09, -0.67, 0.04, 0.045);
      pen.disc(contrastingColor(eye, [look.ink, fur], 1.6), 0.17 + side * 0.09, -0.67, 0.014, 0.036);
      pen.line(eye, 0.014, [0.17 + side * 0.08, -0.58], [0.17 + side * 0.26, -0.6]);
    }
    pen.disc(look.red, 0.17, -0.6, 0.026, 0.02);
    pen.line(contrastingColor(fur, [look.red, look.pale], 1.4), 0.05, [0, -0.47], [0.14, -0.43], [0.3, -0.48]);
  } else {
    // Stacked pots that wait for a tree
    const colors = [color, pick(look.brights, tone), look.stone];
    colors.forEach((pot, i) => pen.at((i - 1) * 0.05, -0.24 * (i + 1) + 0.02, 1, (p) => drawPot(p, look, i % 2 ? 1 : 0, 0.4 - i * 0.07, 0.22, pot, mod(tone + i * 0.3, 1))));
  }
}

function drawBridge(pen: Pen, look: Look) {
  const arc = (dy: number): Dot[] => [[-0.13, dy], [-0.06, dy - 0.05], [0.06, dy - 0.05], [0.13, dy]];
  pen.limb(look.red, 0.02, ...arc(0));
  pen.limb(look.red, 0.009, ...arc(-0.045));
  for (const [x, y] of arc(0)) pen.limb(look.red, 0.009, [x, y], [x, y - 0.056]);
}

/** One tree with its pot. The rim of the pot is y = 0. Returns nothing, but `BASE` says how high each character stands. */
function drawBonsai(pen: Pen, look: Look, character: number, coat: Coat, glaze: string, rand: Rand) {
  const [potRoll, markRoll, rockRoll, mossRoll, birdRoll] = rolls(rand, 5);
  const grow = forkRand(rand);
  const plain = Math.floor(potRoll * 3);
  const pot = (kind: number, w: number, h: number) => drawPot(pen, look, kind, w, h, glaze, markRoll);
  const tree = (habit: Habit, wired = false) => drawTree(pen, look, habit, coat, grow, wired);
  if (character === 0) {
    drawMoss(pen, look, 0.24, mossRoll);
    tree(UPRIGHT);
    pot(plain, 0.29, 0.14);
  } else if (character === 1) {
    drawMoss(pen, look, 0.24, mossRoll);
    tree(CURVED, birdRoll < 0.6);
    pot(plain, 0.3, 0.14);
  } else if (character === 2) {
    drawMoss(pen, look, 0.26, mossRoll);
    tree(SLANTED);
    pot(1, 0.33, 0.12);
  } else if (character === 3) {
    drawMoss(pen, look, 0.34, mossRoll);
    tree(WINDSWEPT);
    pot(4, 0.4, 0.08);
  } else if (character === 4) {
    drawMoss(pen, look, 0.13, mossRoll);
    pot(3, 0.19, 0.24);
    tree(CASCADE);
  } else if (character === 5) {
    drawMoss(pen, look, 0.16, mossRoll);
    pot(0, 0.22, 0.19);
    tree(HANGING, true);
  } else if (character === 6) {
    drawMoss(pen, look, 0.15, mossRoll);
    tree(LITERATI);
    pot(2, 0.19, 0.1);
  } else if (character === 7) {
    // Roots over a rock
    pen.at(0, 0, 1, (p) => drawRock(p, look, 0.19, 0.24, rockRoll));
    drawMoss(pen, look, 0.25, mossRoll);
    pen.at(0, -0.2, 0.82, (p) => {
      drawTree(p, look, CURVED, coat, grow);
      for (const [k, out, down] of [[-1, 0.21, 0.27], [-0.4, 0.11, 0.3], [0.3, 0.05, 0.29], [1, 0.24, 0.26]]) {
        p.form(lerpColor(coat.bark, look.pale, k === -0.4 ? 0.14 : 0), (c) => traceHull(c, sweep([[k * 0.07, -0.05, 0.036], [k * 0.12 + 0.01, 0.05, 0.028], [Math.sign(k) * out * 0.9, 0.15, 0.022], [Math.sign(k) * out, down, 0.012]], 5)));
      }
    });
    pot(1, 0.31, 0.12);
  } else if (character === 8) {
    // Small trees in the cracks of a crag that stands in a water tray
    pen.at(0, 0, 1, (p) => drawRock(p, look, 0.25, 0.6, rockRoll));
    pen.at(0.02, -0.58, 0.44, (p) => drawTree(p, look, SLANTED, { ...coat, branches: Math.min(4, coat.branches) }, grow));
    pen.at(-0.17, -0.34, 0.4, (p) => drawTree(p, look, HANGING, { ...coat, branches: Math.min(4, coat.branches) }, grow), 0, true);
    pen.at(0.17, -0.22, 0.36, (p) => drawTree(p, look, HANGING, { ...coat, branches: 3 }, grow));
    drawMoss(pen, look, 0.2, mossRoll);
    pot(1, 0.36, 0.1);
    pen.line(lerpColor(look.blue, look.pale, 0.5), 0.016, [-0.32, 0.006], [0, 0.012], [0.32, 0.006]);
  } else if (character === 9) {
    // Mother and child
    drawMoss(pen, look, 0.27, mossRoll);
    pen.at(0.16, 0, 0.66, (p) => drawTree(p, look, SLANTED, { ...coat, branches: Math.max(3, coat.branches - 1) }, grow));
    pen.at(-0.08, 0, 0.98, (p) => drawTree(p, look, UPRIGHT, coat, grow));
    pot(0, 0.34, 0.12);
  } else if (character === 10) {
    // A wood on a tray, with a stream and a bridge
    const few = { ...coat, branches: Math.max(2, coat.branches - 2) };
    for (const [x, size, flip] of [[0.24, 0.5, 0], [-0.3, 0.6, 1], [0.08, 0.68, 1], [-0.14, 0.86, 0], [0.38, 0.4, 0], [-0.44, 0.38, 1]]) pen.at(x, 0, size, (p) => drawTree(p, look, YOUNG, few, grow), 0, flip > 0);
    drawMoss(pen, look, 0.44, mossRoll);
    pen.at(0.22, 0.016, 0.9, (p) => drawBridge(p, look));
    pot(1, 0.52, 0.09);
  } else if (character === 11) {
    // A broom: all branches fan out from one point
    drawMoss(pen, look, 0.22, mossRoll);
    const fan = coat.branches + 2;
    const top: Dot = [0, -0.34];
    const arms = Array.from({ length: fan }, (_, i): Dot => {
      const angle = Math.PI * mix(1.06, 1.94, i / (fan - 1));
      return [top[0] + Math.cos(angle) * 0.36, top[1] + Math.sin(angle) * 0.36];
    });
    for (const [x, y] of arms) {
      pen.limb(coat.bark, 0.026, [0, -0.28], [x * 0.35, mix(top[1], y, 0.52)], [x, y]);
      for (const k of [-0.09, 0.09]) pen.line(coat.bark, 0.012, [x * 0.5, mix(top[1], y, 0.62)], [x + k, y - 0.03]);
    }
    arms.map((arm, i) => ({ arm, i })).sort((a, b) => a.arm[1] - b.arm[1]).forEach(({ arm: [x, y], i }) => drawCloud(pen, look, coat, x, y, 0.17, mod(mossRoll + i * 0.37, 1)));
    drawCloud(pen, look, coat, 0, -0.5, 0.2, rockRoll);
    const trunk = sweep([[0, 0.02, 0.1], [0.012, -0.14, 0.062], [0, -0.36, 0.05]]);
    pen.form(coat.bark, (c) => traceHull(c, trunk));
    for (const v of [-0.5, 0, 0.5]) pen.line(lerpColor(coat.bark, v < 0 ? look.pale : look.ink, 0.36), 0.01, onBody(trunk, 0.05, v), onBody(trunk, 0.5, v * 0.8), onBody(trunk, 0.95, v));
    pot(plain, 0.3, 0.12);
  } else if (character === 12) {
    drawMoss(pen, look, 0.28, mossRoll);
    tree(OLD);
    drawDeadWood(pen, look, OLD);
    pot(0, 0.34, 0.14);
  } else {
    // Roots like stilts
    drawMoss(pen, look, 0.18, mossRoll);
    pen.at(0, -0.24, 0.78, (p) => {
      for (const [k, out] of [[-1, -0.24], [-0.5, -0.1], [0.1, 0.03], [0.6, 0.15], [1, 0.27]]) {
        p.form(lerpColor(coat.bark, look.ink, Math.abs(k) < 0.7 ? 0.18 : 0), (c) => traceHull(c, sweep([[k * 0.06, -0.05, 0.034], [k * 0.13 + 0.02, 0.07, 0.024], [out * 0.7, 0.19, 0.021], [out, 0.34, 0.014]], 5)));
      }
      drawTree(p, look, CURVED, coat, grow);
    }, 0, true);
    pot(2, 0.27, 0.12);
  }
  if (birdRoll > 0.76 && character !== 4) {
    // A visitor on the moss
    const bird = contrastingColor(look.wall, [pick(look.brights, mossRoll), look.pale, look.ink], 1.5);
    pen.at(character === 10 ? -0.02 : 0.19, -0.012, 0.13, (p) => {
      p.poly(bird, [[-0.3, -0.36], [-0.74, -0.3], [-0.3, -0.16]], 0.04);
      p.blob(bird, [[-0.42, -0.24], [-0.2, -0.5], [0.12, -0.72], [0.36, -0.66], [0.38, -0.4], [0.2, -0.12], [-0.1, -0.06]], 0.04);
      p.poly(look.gold, [[0.38, -0.62], [0.62, -0.54], [0.38, -0.46]], 0.03);
      p.disc(contrastingColor(bird, [look.ink, look.pale], 2), 0.24, -0.55, 0.05);
    });
  }
}

/** Height of the stand and the pot under the soil, and how far the tree reaches above it, for each character */
const POT_HEIGHT = [0.14, 0.14, 0.12, 0.08, 0.24, 0.19, 0.1, 0.12, 0.1, 0.12, 0.09, 0.12, 0.14, 0.12];
const POT_WIDTH = [0.29, 0.3, 0.33, 0.4, 0.19, 0.22, 0.19, 0.31, 0.36, 0.34, 0.52, 0.3, 0.34, 0.27];
const TALL = [1, 1, 0.93, 0.9, 0.64, 0.74, 1.02, 1, 1.02, 1, 0.8, 0.9, 0.92, 1];

// scheme-mode: semantic — wall from the background, wood from the warm colours, leaves by season and hue, glazes from the strong colours
export const bonsaiTreeShelves: PatternGenerator = {
  name: 'bonsai-tree-shelves',
  displayName: 'Bonsai Tree Shelves',
  description:
    'Shelves of bonsai trees in glazed pots on small wooden stands: windswept, hanging, upright, on rocks and with bleached dead wood, in blossom or autumn leaves, with moss, a tiny bridge, scissors, wire and a watering can. Japanese garden, branches.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const branching = getParam(options, paramDefs, 'branching');
    const season = getParam(options, paramDefs, 'season');
    // Trees shrink more slowly than the slider grows, so they keep their clouds. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.72 * getOversampleScale(options);
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? (night ? [0.9, 0.52, 0.72] : [0.12, 0.5, 0.3]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const paint = paintBox(brights, bg);
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.25), paint(215, 0.8)];
    const wall = lerpColor(bg, single ? ink : gold, single ? (night ? 0 : 0.05) : night ? 0.06 : 0.1);
    const wood = lerpColor(lerpColor(red, gold, 0.62), ink, single ? 0.2 : 0.3);
    const look: Look = {
      ink,
      pale,
      wall,
      wood,
      bark: contrastingColor(wall, [lerpColor(lerpColor(red, gold, 0.55), ink, 0.52), lerpColor(wood, pale, 0.3), pale], 1.9),
      bone: lerpColor(pale, gold, 0.14),
      gold,
      red,
      green,
      blue,
      stone: lerpColor(lerpColor(ink, pale, night ? 0.56 : 0.5), blue, single ? 0 : 0.14),
      brights,
    };
    const [slideX, slideY, firstCharacter, firstLeaf] = rolls(place(0), 4);

    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0042);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const visible = pictureTest({ width, height }, { unit });
    const rows = Math.ceil(halfY / ROW) + 1;
    const groups = Math.ceil(halfX / GROUP) + 2;

    // Boards of the wall
    for (let i = Math.floor(-halfX / 0.17) - 1; i * 0.17 < halfX; i++) {
      const [tone] = rolls(place(1, i), 1);
      ctx.fillStyle = lerpColor(wall, tone < 0.5 ? ink : pale, 0.015 + tone * 0.03);
      ctx.fillRect(i * 0.17, -halfY, 0.168, halfY * 2);
      ctx.fillStyle = lerpColor(wall, ink, night ? 0.4 : 0.12);
      ctx.fillRect(i * 0.17, -halfY, Math.max(0.0025, 0.6 / unit), halfY * 2);
    }

    const kinds = SEASONS[season] ?? SEASONS[0];
    const characters = POT_HEIGHT.length;
    for (let row = -rows; row <= rows; row++) {
      const floor = (row + 1 + (slideY - 0.5) * 0.16) * ROW - 0.03;
      const slide = (slideX - 0.5) * 0.7 + mod(row, 2) * 0.47;
      // The shelf casts its shadow on the wall below, before anything stands there.
      ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.14);
      ctx.fillRect(-halfX, floor + 0.03, halfX * 2, 0.022);
      for (let group = -groups; group <= groups; group++) {
        const gx = (group + slide) * GROUP;
        if (!visible(gx, floor - ROW / 2, 0.85)) continue;
        // Posts
        pen.box(lerpColor(wood, ink, 0.22), gx - GROUP / 2 - 0.011, floor - ROW, 0.022, ROW, 0);
      }
      const grain = 0.31;
      pen.box(wood, -halfX - 0.1, floor, halfX * 2 + 0.2, 0.032, 0);
      ctx.fillStyle = lerpColor(wood, pale, 0.3);
      ctx.fillRect(-halfX, floor, halfX * 2, 0.007);
      for (let i = Math.floor(-halfX / grain) - 1; i * grain < halfX; i++) {
        const [u, v] = rolls(place(2, row, i), 2);
        pen.line(lerpColor(wood, ink, 0.36), 0.0028, [(i + u) * grain, floor + 0.013 + v * 0.012], [(i + u + 0.5) * grain, floor + 0.015 + v * 0.01]);
      }
    }
    for (let row = -rows; row <= rows; row++) {
      const floor = (row + 1 + (slideY - 0.5) * 0.16) * ROW - 0.03;
      const slide = (slideX - 0.5) * 0.7 + mod(row, 2) * 0.47;
      for (let group = -groups; group <= groups; group++) {
        const gx = (group + slide) * GROUP;
        const all = rolls(place(3, row, group), 40);
        const flip = all[0] < 0.5;
        const order = pick([[0, 1, 2], [1, 0, 2], [0, 2, 1]], all[1]);
        const widths = [0.43, 0.33, 0.26];
        let left = -GROUP / 2;
        order.forEach((slot) => {
          const cx = gx + (flip ? -1 : 1) * (left + widths[slot] / 2);
          left += widths[slot];
          const r = all.slice(4 + slot * 12, 16 + slot * 12);
          if (!visible(cx, floor - ROW / 2, 0.42)) return;
          const serial = Math.floor(firstCharacter * characters) + (group * 3 + slot) * 3 + row * 5;
          const leafAt = Math.floor(firstLeaf * kinds.length) + group * 3 + slot + row * 2;
          const coat: Coat = { leaf: kinds[mod(leafAt, kinds.length)], tone: r[0], branches: branching, bark: lerpColor(look.bark, r[1] < 0.5 ? pale : ink, r[1] * 0.16) };
          const glaze = contrastingColor(wall, [pick(brights, r[2]), lerpColor(pick(brights, r[3]), ink, 0.3), ink, pale], 1.35);
          const own = place(4, row, group, slot);
          if (slot < 2) {
            const character = mod(serial, characters);
            const size = (slot === 0 ? 0.365 : 0.275) * treeSize;
            const low = character === 4 || character === 5;
            const stand = character === 4 ? 0.42 : low ? 0.24 : Math.min(slot === 0 ? 0.09 + r[4] * 0.06 : 0.16 + r[4] * 0.2, (ROW - 0.045) / size - TALL[character] - POT_HEIGHT[character]);
            if (r[5] < 0.55 && slot === 0) {
              // A round window with hills behind the tree
              const [wx, wy, wr] = [cx, floor - 0.285, 0.168];
              pen.ball(lerpColor(bg, blue, night ? 0.26 : 0.2), wx, wy, wr, wr, 0, 0.009);
              pen.clip((c) => c.arc(wx, wy, wr, 0, TAU), () => {
                pen.disc(lerpColor(look.gold, pale, 0.5), wx + (r[6] - 0.5) * 0.2, wy - 0.07, 0.034);
                for (const [dy, by] of [[0.03, 0.24], [0.075, 0.4]]) pen.blob(lerpColor(lerpColor(bg, blue, 0.24), green, by), [[wx - 0.24, wy + dy + 0.03], [wx - 0.08, wy + dy - 0.05 * r[7]], [wx + 0.04, wy + dy + 0.02], [wx + 0.14, wy + dy - 0.03], [wx + 0.26, wy + dy + 0.04], [wx, wy + 0.4]], 0);
              });
            }
            const rise = Math.max(0.03, stand) + POT_HEIGHT[character];
            pen.at(cx, floor - rise * size, size, (p) => {
              p.at(0, POT_HEIGHT[character], 1, (q) => drawStand(q, look, POT_WIDTH[character] + 0.05, rise - POT_HEIGHT[character], r[8]));
              drawBonsai(p, look, character, coat, glaze, own);
            }, 0, r[9] < 0.5, 0.0115);
            if (character < 4 || character > 5) {
              const side = r[10] < 0.5 ? -1 : 1;
              const tool = mod(Math.floor(r[11] * 7) + group, 7);
              if (slot === 0) pen.at(cx + side * 0.175, floor, 0.082, (p) => drawTool(p, look, tool === 5 ? 1 : tool, glaze, r[3]), 0, side < 0, 0.03);
            }
            return;
          }
          // A step with a very small tree above and something useful below
          const [w, h] = [0.215, 0.19];
          for (const side of [-1, 1]) pen.box(lerpColor(wood, ink, 0.3), cx + side * (w / 2 - 0.012) - 0.008, floor - h, 0.016, h, 0);
          pen.box(lerpColor(wood, pale, 0.12), cx - w / 2 - 0.008, floor - h - 0.018, w + 0.016, 0.02, 0.004);
          pen.at(cx + (r[4] - 0.5) * 0.03, floor, 0.158, (p) => drawTool(p, look, mod(Math.floor(r[5] * 7) + row, 7), glaze, r[3]), 0, r[6] < 0.5, 0.02);
          const tiny = pick([0, 1, 2, 6, 11, 12], mod(r[7] + serial * 0.17, 1));
          const size = 0.185 * treeSize;
          pen.at(cx, floor - h - 0.018 - (POT_HEIGHT[tiny] + 0.002) * size, size, (p) => drawBonsai(p, look, tiny, { ...coat, branches: Math.min(5, branching) }, glaze, own), 0, r[9] < 0.5, 0.017);
        });
      }
    }
    ctx.restore();
  },
};
