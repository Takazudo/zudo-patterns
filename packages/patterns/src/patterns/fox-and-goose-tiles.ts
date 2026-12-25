import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'tileSize', label: 'Tile Size', type: 'slider', min: 0.8, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'patternPlay', label: 'Pattern Play (fur and feathers)', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.8 },
  { key: 'chase', label: 'Chase', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Equal colours get black or white as their second tone.
  if (contrastRatio(pale, ink) < 1.8) {
    if (lightness(pale) > 5) ink = lerpColor(ink, '#000000', 0.85);
    else pale = lerpColor(pale, '#ffffff', 0.85);
  }
  const strong = fgColors.filter((color) => contrastRatio(color, ink) >= 1.12 && contrastRatio(color, pale) >= 1.12);
  return {
    bg,
    ink,
    pale,
    brights: strong.length > 0 ? strong : [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)),
    single: strong.length === 0,
    night: bg === ink || (bg !== pale && lightness(bg) < contrastRatio(bg, '#ffffff')),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

function traceStraight(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

interface Spot {
  x: number;
  y: number;
  /** Half width */
  w: number;
  /** Heading */
  a: number;
}

/** Points along a smooth line, with half a width and a heading at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): Spot[] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: Spot[] = [];
  const last = points.length - 1;
  const add = (x: number, y: number, w: number) => result.push({ x, y, w, a: 0 });
  for (let i = 0; i < last; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      const w = (i + t) * ((widths.length - 1) / last);
      add(spline(0), spline(1), mix(at(widths, Math.floor(w)), at(widths, Math.floor(w) + 1), w % 1));
    }
  }
  add(points[last][0], points[last][1], at(widths, widths.length - 1));
  result.forEach((spot, i) => {
    const [a, b] = [result[Math.max(0, i - 1)], result[Math.min(result.length - 1, i + 1)]];
    spot.a = Math.atan2(b.y - a.y, b.x - a.x);
  });
  return result;
}

type Paint = string | CanvasGradient;

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceStraight(ctx, points), rim);
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: Paint, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  /** A smooth patch without a rim */
  patch(color: Paint, points: readonly Dot[]) {
    this.blob(color, points, 0);
  }
  line(color: Paint, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))));
  }
  /** Many short lines of one colour */
  lines(color: Paint, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
    });
  }
  curve(color: Paint, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: Paint, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: Paint, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void, rule: CanvasFillRule = 'nonzero') {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip(rule);
    draw();
    ctx.restore();
  }
}

// ── The two tiles ───────────────────────────────────────────────────────────

type Corner = readonly [x: number, y: number, sharp?: 1];

/** Foxes repeat at (WIDE, HIGH) and (WIDE, -HIGH). What they leave free is a goose. */
const WIDE = 1.7;
const HIGH = 1.05;
const TAIL_TIP: Corner = [-0.24, 0.33, 1];
const MUZZLE: Corner = [1.72, -0.13];
/** Shared with the belly of the goose above */
const BACK: readonly Corner[] = [
  [-0.27, 0.1], [-0.14, -0.12], [0.1, -0.21], [0.34, -0.13], [0.53, 0.04], [0.78, 0.1], [1.0, 0.05], [1.12, -0.09], [1.15, -0.24],
  [1.17, -0.47, 1], [1.35, -0.27, 1], [1.54, -0.47, 1], [1.62, -0.25],
];
/** Shared with the tail of the goose in front */
const CHEST: readonly Corner[] = [[1.87, -0.04], [2.02, 0.05, 1], [1.97, 0.17], [1.78, 0.26], [1.6, 0.35], [1.5, 0.52], [1.43, 0.76], [1.38, 1.02], [1.38, 1.24]];
/** Shared with the wing of the goose below */
const LEGS: readonly Corner[] = [
  [1.26, 1.4, 1], [1.23, 1.15], [1.2, 0.9], [1.1, 0.68], [0.94, 0.55], [0.76, 0.49], [0.63, 0.55], [0.62, 0.78], [0.62, 1.02], [0.65, 1.26],
  [0.75, 1.43, 1], [0.48, 1.46, 1], [0.45, 1.24], [0.38, 1.05], [0.2, 0.95],
];
/** Shared with the head of the goose behind */
const RUMP: readonly Corner[] = [[-0.03, 0.76], [0.05, 0.64], [0.18, 0.6], [0.31, 0.55], [0.47, 0.49, 1], [0.45, 0.43, 1], [0.32, 0.38], [0.25, 0.29], [0.12, 0.24], [-0.04, 0.28]];

const shifted = (corners: readonly Corner[], dx: number, dy: number): Corner[] => corners.map(([x, y, sharp]) => [x + dx, y + dy, sharp]);
const backwards = (corners: readonly Corner[]) => [...corners].reverse();
const PAW = shifted([TAIL_TIP], WIDE, HIGH);
const HIP = shifted([MUZZLE], -WIDE, HIGH);

/** Smooth between the sharp corners */
function outlineOf(corners: readonly Corner[]): Dot[] {
  const first = corners.findIndex(([, , sharp]) => sharp);
  const loop = [...corners.slice(first), ...corners.slice(0, first + 1)];
  const result: Dot[] = [];
  let run: Corner[] = [loop[0]];
  for (const corner of loop.slice(1)) {
    run.push(corner);
    if (!corner[2]) continue;
    const spots = sampleLimb(run.map(([x, y]): Dot => [x, y]), [0], 8);
    result.push(...spots.slice(0, -1).map(({ x, y }): Dot => [x, y]));
    run = [corner];
  }
  return result;
}

const FOX = outlineOf([TAIL_TIP, ...BACK, MUZZLE, ...CHEST, ...PAW, ...LEGS, ...HIP, ...RUMP]);
/** The same edges, seen from the other side */
const GOOSE = outlineOf([
  ...shifted([MUZZLE], -WIDE, 0), ...shifted(backwards(LEGS), 0, -HIGH), ...shifted(PAW, 0, -HIGH), ...shifted(backwards(RUMP), WIDE, 0),
  ...shifted(HIP, WIDE, 0), ...shifted(backwards(BACK), 0, HIGH), ...shifted([TAIL_TIP], 0, HIGH), ...shifted(backwards(CHEST), -WIDE, 0),
]);

// ── Coats ───────────────────────────────────────────────────────────────────

interface Kit {
  cream: string;
  red: string;
  gold: string;
  beak: string;
  hat: string;
}
interface Coat {
  color: string;
  mark: string;
  /** Second colour of the pattern */
  extra: string;
  scarf: string;
}

/** A patch with a straight, cut edge, like fur */
const patchwork = (pen: Pen, color: string, points: readonly Dot[]) => pen.form(color, (c) => traceStraight(c, points), 0);
const petals = (pen: Pen, color: string, heart: string, x: number, y: number, r: number, n = 6) => {
  for (let i = 0; i < n; i++) pen.disc(color, ...polar(x, y, r * 0.62, (i / n) * TAU), r * 0.4, r * 0.25, (i / n) * TAU);
  pen.disc(heart, x, y, r * 0.24);
};
const sprig = (pen: Pen, color: string, points: readonly Dot[], size: number) => {
  pen.curve(color, 0.02, points);
  const spots = sampleLimb(points, [size], 3);
  for (const [i, { x, y, a }] of spots.entries()) {
    const s = i % 2 ? 1 : -1;
    const [lx, ly] = polar(x, y, size * 0.75, a + s * 0.9);
    pen.disc(color, lx, ly, size * 0.7, size * 0.3, a + s * 0.9);
  }
};

/** Patterns of fur. They are cut off at the edge of the tile. `play` is how much there is of it. */
type Weave = (pen: Pen, coat: Coat, play: number) => void;

const FURS: readonly Weave[] = [
  // Winter tufts
  (pen, { mark }, play) => {
    const tufts: Dot[][] = [];
    for (let j = 0; j < 8; j++) for (let i = 0; i < 12; i++) {
      const [x, y] = [-0.1 + (i + (j % 2) * 0.5) * 0.125, -0.12 + j * 0.115];
      if (x > 1.12 || (i * 7 + j * 3) % 10 > play * 11) continue;
      tufts.push([[x, y], [x + 0.02, y + 0.045], [x + 0.045, y + 0.008], [x + 0.06, y + 0.05], [x + 0.09, y]]);
    }
    pen.stroke(mark, 0.017, (c) => {
      for (const tuft of tufts) tuft.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    });
  },
  // Zigzags
  (pen, { mark, extra }, play) => {
    const n = Math.round(mix(3, 8, play));
    for (let k = 0; k < n; k++) {
      const x = 0.2 + (k / n) * 0.9;
      pen.line(k % 2 ? extra : mark, 0.032, ...Array.from({ length: 11 }, (_, i): Dot => [x + (i % 2 ? 0.045 : -0.02), -0.05 + i * 0.09]));
    }
    for (let k = 0; k < Math.round(play * 3); k++) pen.curve(mark, 0.032, [[0.3 - k * 0.13, -0.24], [0.24 - k * 0.12, 0.04], [0.3 - k * 0.13, 0.34]]);
  },
  // Leaves from the forest
  (pen, { mark, extra }, play) => {
    sprig(pen, mark, [[1.02, 0.36], [0.74, 0.3], [0.46, 0.22], [0.2, 0.02], [0.0, 0.02]], 0.078);
    if (play > 0.35) sprig(pen, extra, [[0.2, 0.74], [0.38, 0.66], [0.5, 0.86], [0.52, 1.1]], 0.066);
    if (play > 0.6) sprig(pen, extra, [[1.2, 0.5], [1.26, 0.7], [1.28, 0.98]], 0.056);
    if (play > 0.75) for (const [x, y] of [[0.62, 0.42], [0.9, 0.46], [0.34, 0.36], [0.08, -0.12]]) petals(pen, extra, mark, x, y, 0.062, 5);
  },
  // Embroidered flowers
  (pen, { mark, extra }, play) => {
    petals(pen, extra, mark, 0.32, 0.72, 0.16, 8);
    petals(pen, extra, mark, 1.14, 0.42, 0.13, 8);
    if (play > 0.4) petals(pen, mark, extra, 0.76, 0.3, 0.12, 6);
    if (play > 0.6) petals(pen, mark, extra, 0.12, 0.02, 0.13, 6);
    pen.dots(mark, 0.022, Array.from({ length: Math.round(play * 22) }, (_, i): Dot => [0.02 + mod(i * 0.382, 1) * 1.1, 0.0 + mod(i * 0.247 + 0.1, 1) * 0.62]));
  },
  // A checked waistcoat with buttons
  (pen, { mark, extra }, play) => {
    pen.clip((c) => traceSmooth(c, [[0.5, -0.1], [0.42, 0.3], [0.56, 0.62], [0.9, 0.66], [1.14, 0.76], [1.24, 0.4], [1.02, -0.1]]), () => {
      pen.flat(extra, 0.3, -0.2, 1.1, 1.1);
      const step = mix(0.24, 0.125, play);
      for (let x = 0.3; x < 1.4; x += step) pen.line(mark, step * 0.3, [x, -0.2], [x, 0.9]);
      for (let y = -0.2; y < 0.9; y += step) pen.line(withAlpha(mark, 0.6), step * 0.3, [0.3, y], [1.4, y]);
    });
    pen.stroke(mark, 0.026, (c) => traceSmooth(c, [[0.5, -0.1], [0.42, 0.3], [0.56, 0.62], [0.9, 0.66], [1.14, 0.76], [1.24, 0.4], [1.02, -0.1]]));
    for (const x of [0.62, 0.78, 0.94]) pen.ball(pen.look.pale, x, 0.46 + (x - 0.78) * 0.16, 0.034, 0.034, 0, 0.016);
  },
  // Rings around the tail and a spiral on the hip
  (pen, { mark, extra }, play) => {
    for (let k = 0; k < Math.round(mix(2, 5, play)); k++) pen.curve(k % 2 ? extra : mark, 0.05, [[0.42 - k * 0.12, -0.24 + k * 0.01], [0.33 - k * 0.12, 0.02], [0.36 - k * 0.11, 0.36]]);
    pen.curve(mark, 0.034, Array.from({ length: 20 }, (_, i): Dot => polar(0.36, 0.74, 0.2 * (1 - i / 21), i * 0.6)));
    pen.curve(mark, 0.034, Array.from({ length: 18 }, (_, i): Dot => polar(1.16, 0.44, 0.15 * (1 - i / 19), 2 + i * 0.6)));
    if (play > 0.5) pen.dots(extra, 0.03, [[0.6, 0.22], [0.72, 0.36], [0.84, 0.22], [0.96, 0.36], [0.7, 0.14], [0.94, 0.14]]);
  },
];

const WING: readonly Dot[] = [[0.64, 0.24], [0.6, -0.3], [0.68, -0.55], [0.84, -0.56], [1.02, -0.43], [1.2, -0.12], [1.24, 0.2], [1.14, 0.56], [0.92, 0.74], [0.7, 0.62]];

const FEATHERS: readonly Weave[] = [
  // Rows of scales
  (pen, { mark, extra }, play) => {
    const step = mix(0.2, 0.13, play);
    const soft = light(pen.look, mark, 0.3);
    for (let j = 0; j * step * 0.72 < 1.4; j++) {
      const y = 0.76 - j * step * 0.72;
      pen.form(j % 3 === 1 ? extra : soft, (c) => {
        for (let i = 0; i < 7; i++) {
          const x = 0.52 + (i + (j % 2) * 0.5) * step;
          c.moveTo(x - step * 0.52, y);
          c.arc(x, y, step * 0.52, Math.PI, TAU);
        }
      }, 0.014);
    }
  },
  // Bars
  (pen, { mark, extra }, play) => {
    const n = Math.round(mix(4, 8, play));
    for (let k = 0; k < n; k++) {
      const y = mix(-0.5, 0.6, (k + 0.5) / n);
      pen.curve(k % 2 ? extra : mark, 0.66 / n, [[0.5, y - 0.09], [0.86, y + 0.04], [1.34, y - 0.12]]);
    }
  },
  // Eyes
  (pen, { mark, extra }, play) => {
    for (let k = 0; k < Math.round(mix(3, 8, play)); k++) {
      const [x, y] = [0.78 + (k % 2) * 0.24 - Math.floor(k / 2) * 0.012, 0.46 - Math.floor(k / 2) * 0.25 - (k % 2) * 0.09];
      pen.disc(mark, x, y, 0.105, 0.115);
      pen.disc(extra, x, y + 0.012, 0.068, 0.075);
      pen.disc(mark, x, y + 0.024, 0.03);
    }
  },
  // Zigzags across
  (pen, { mark, extra }, play) => {
    const n = Math.round(mix(3, 8, play));
    for (let k = 0; k < n; k++) {
      const y = mix(-0.5, 0.62, k / (n - 1));
      pen.line(k % 2 ? extra : mark, 0.036, ...Array.from({ length: 9 }, (_, i): Dot => [0.54 + i * 0.1, y + (i % 2 ? 0.06 : -0.01)]));
    }
  },
  // Long feathers with bright tips
  (pen, { mark, extra }, play) => {
    const n = Math.round(mix(4, 7, play));
    for (let k = 0; k <= n; k++) {
      const a = mix(-2.02, -1.12, k / n);
      const tip = polar(0.88, 0.6, 1.14 - Math.abs(k / n - 0.3) * 0.42, a);
      pen.line(mark, 0.022, [0.88, 0.56], tip);
      pen.disc(extra, ...polar(0.88, 0.6, 0.9 - Math.abs(k / n - 0.3) * 0.38, a), 0.12, 0.036, a);
    }
    pen.ball(mark, 0.88, 0.56, 0.13, 0.12, 0, 0);
    petals(pen, extra, mark, 0.88, 0.56, 0.11, 6);
  },
  // A patchwork quilt
  (pen, { mark, extra, color }, play) => {
    const step = mix(0.26, 0.17, play);
    const patches: Dot[][] = [[], [], []];
    const knots: Dot[] = [];
    for (let j = -4; j < 5; j++) for (let i = -3; i < 4; i++) {
      const middle: Dot = [0.9 + (i + (j % 2) * 0.5) * step, 0.08 + j * step * 0.7];
      patches[mod(i + j * 2, 3)].push(middle);
      if (mod(i + j, 2)) knots.push(middle);
    }
    for (const [i, hue] of [mark, extra, light(pen.look, color, 0.4)].entries()) pen.form(hue, (c) => {
      for (const [x, y] of patches[i]) traceStraight(c, [[x, y - step * 0.7], [x + step * 0.5, y], [x, y + step * 0.7], [x - step * 0.5, y]]);
    }, 0.012);
    pen.dots(pen.look.pale, 0.02, knots);
  },
];

// ── Characters ──────────────────────────────────────────────────────────────

type FoxMood = 'keen' | 'ouch' | 'tongue' | 'sly' | 'dream';
type GooseMood = 'calm' | 'pinch' | 'laugh' | 'worried' | 'cheeky';

function drawFox(pen: Pen, kit: Kit, coat: Coat, paint: Weave, play: number, mood: FoxMood, scarf: boolean, feather: boolean) {
  const { look } = pen;
  const { color } = coat;
  const dark = deep(look, color, 0.66);
  pen.flat(color, -0.4, -0.6, 2.6, 2.2);
  paint(pen, coat, play);
  // White tip, chest and cheek, dark socks
  patchwork(pen, kit.cream, [[-0.4, -0.3], [0.02, -0.32], [-0.03, -0.12], [0.07, -0.06], [-0.02, 0.05], [0.06, 0.14], [-0.05, 0.2], [-0.02, 0.4], [-0.4, 0.5]]);
  patchwork(pen, kit.cream, [[2.1, 0.06], [1.86, 0.05], [1.72, 0.12], [1.56, 0.1], [1.45, 0.2], [1.5, 0.26], [1.38, 0.32], [1.44, 0.4], [1.33, 0.48], [1.4, 0.56], [1.34, 0.66], [1.6, 0.7], [2.1, 0.4]]);
  for (const x of [0.36, 1.1]) patchwork(pen, dark, [[x, 1.12], [x + 0.09, 1.04], [x + 0.16, 1.12], [x + 0.25, 1.04], [x + 0.32, 1.12], [x + 0.42, 1.04], [x + 0.5, 1.12], [x + 0.5, 1.6], [x, 1.6]]);
  pen.curve(dark, 0.024, [[0.62, 0.6], [0.52, 0.52], [0.36, 0.52]]);
  // Ears
  for (const ear of [[[1.19, -0.41], [1.19, -0.2], [1.31, -0.25]], [[1.52, -0.41], [1.41, -0.25], [1.57, -0.2]]] as Dot[][]) pen.patch(dark, ear);

  if (scarf) {
    const cloth = coat.scarf;
    pen.poly(cloth, [[0.52, 0.12], [0.72, 0.26], [0.9, 0.2], [1.1, 0.12], [1.18, 0.24], [0.94, 0.34], [0.74, 0.4], [0.5, 0.25], [0.55, 0.2]], 0.022);
    pen.lines(kit.cream, 0.022, [[[0.61, 0.19], [0.59, 0.3]], [[0.67, 0.23], [0.66, 0.34]]]);
    pen.poly(cloth, [[1.02, 0.02], [1.14, -0.06], [1.34, 0.12], [1.54, 0.4], [1.48, 0.58], [1.3, 0.34], [1.14, 0.16]], 0.022);
    pen.lines(kit.cream, 0.02, [[[1.1, 0.06], [1.17, 0.0]], [[1.24, 0.2], [1.32, 0.12]], [[1.38, 0.36], [1.46, 0.27]]]);
  }
  // Face
  const [ex, ey] = [1.6, 0.0];
  if (mood === 'dream') pen.arc(look.ink, 0.03, ex, ey - 0.03, 0.055, 0.25, Math.PI - 0.25);
  else {
    const wide = mood === 'ouch' ? 1.35 : 1;
    pen.ball(look.pale, ex, ey, 0.062 * wide, 0.058 * wide, 0, 0.02);
    pen.disc(look.ink, ex + 0.018, ey, 0.032);
    if (mood === 'sly') pen.form(color, (c) => c.arc(ex, ey, 0.066, Math.PI + 0.25, TAU + 0.05), 0.02);
    if (mood === 'ouch') pen.line(look.ink, 0.024, [ex - 0.07, ey - 0.09], [ex + 0.05, ey - 0.12]);
  }
  pen.disc(look.ink, 2.0, 0.065, 0.058, 0.044, 0.3);
  if (mood === 'tongue') {
    pen.curve(look.ink, 0.022, [[1.94, 0.15], [1.82, 0.17], [1.72, 0.14]]);
    pen.blob(kit.red, [[1.86, 0.16], [1.93, 0.15], [1.93, 0.24], [1.87, 0.27], [1.83, 0.22]], 0.016);
  } else if (mood === 'ouch') pen.ball(deep(look, kit.red, 0.5), 1.85, 0.165, 0.045, 0.034, 0, 0.018);
  else pen.curve(look.ink, 0.022, [[1.95, 0.13], [1.86, 0.17], [1.76, 0.17], [1.69, 0.12]]);
  if (feather) {
    pen.curve(look.ink, 0.045, [[1.8, 0.17], [1.72, 0.27], [1.66, 0.38]]);
    pen.disc(look.pale, 1.72, 0.27, 0.05, 0.1, 0.5);
  }
}

function drawGoose(pen: Pen, kit: Kit, coat: Coat, paint: Weave, play: number, mood: GooseMood, scarf: boolean) {
  const { look } = pen;
  const { color, mark } = coat;
  pen.flat(color, -0.5, -0.8, 2.9, 2.4);
  // Far wing, tail and feet
  pen.patch(deep(look, mark, 0.12), [[-0.2, -0.3], [0.4, -0.1], [0.62, 0.3], [0.4, 0.32], [0.26, 0.2], [-0.1, 0.05]]);
  patchwork(pen, mark, [[-0.5, 0.28], [-0.06, 0.2], [0.04, 0.36], [-0.08, 0.42], [0.02, 0.5], [-0.1, 0.56], [0.0, 0.64], [-0.12, 0.7], [-0.03, 0.8], [-0.5, 0.88]]);
  pen.lines(light(look, color, 0.3), 0.022, [[[-0.3, 0.46], [-0.1, 0.44]], [[-0.34, 0.6], [-0.12, 0.58]], [[-0.34, 0.74], [-0.14, 0.72]]]);
  patchwork(pen, kit.beak, [[-0.6, 0.93], [-0.02, 0.86], [-0.02, 1.5], [-0.6, 1.5]]);
  pen.lines(deep(look, kit.beak, 0.4), 0.02, [[[-0.29, 1.0], [-0.24, 1.26]]]);
  // Belly
  pen.stroke(deep(look, color, 0.24), 0.02, (c) => {
    for (let i = 0; i < 18; i++) {
      const j = Math.floor(i / 6);
      const [x, y] = [0.22 + ((i % 6) + (j % 2) * 0.5) * 0.17, 0.72 + j * 0.13];
      if (i % 5 >= 1 + play * 5) continue;
      c.moveTo(...polar(x, y, 0.055, 0.3));
      c.arc(x, y, 0.055, 0.3, Math.PI - 0.3);
    }
  });
  // Wing
  pen.form(light(look, color, 0.25), (c) => traceSmooth(c, WING), 0.026);
  pen.clip((c) => traceSmooth(c, WING), () => paint(pen, coat, play));
  pen.stroke(deep(look, color, 0.72), 0.026, (c) => traceSmooth(c, WING));
  // Head
  patchwork(pen, mark, [[1.62, 0.1], [1.7, 0.36], [1.62, 0.5], [1.72, 0.7], [2.3, 0.7], [2.3, 0.1]]);
  pen.patch(light(look, color, 0.3), [[1.74, 0.36], [1.84, 0.48], [1.92, 0.6], [1.76, 0.64], [1.68, 0.52]]);
  patchwork(pen, kit.beak, [[2.0, 0.24], [1.97, 0.42], [1.95, 0.6], [2.3, 0.7], [2.3, 0.2]]);
  if (mood === 'laugh' || mood === 'cheeky') {
    pen.poly(deep(look, kit.red, 0.45), [[2.17, 0.46], [2.0, 0.46], [2.09, 0.52]], 0.014);
  } else pen.line(deep(look, kit.beak, 0.6), 0.02, [2.16, 0.47], [1.99, 0.47]);
  pen.disc(deep(look, kit.beak, 0.5), 2.05, 0.41, 0.014, 0.01);
  const [ex, ey] = [1.88, 0.375];
  if (mood === 'laugh') pen.arc(look.pale, 0.028, ex, ey + 0.02, 0.045, Math.PI * 1.08, Math.PI * 1.92);
  else {
    pen.ball(look.pale, ex, ey, 0.056, 0.056, 0, 0.018);
    pen.disc(look.ink, ex + (mood === 'worried' ? -0.018 : 0.014), ey, 0.03);
    if (mood === 'cheeky' || mood === 'pinch') pen.form(mark, (c) => c.arc(ex, ey, 0.06, Math.PI + 0.1, TAU - 0.1), 0.016);
  }
  if (scarf) {
    pen.poly(coat.scarf, [[1.32, 0.26], [1.48, 0.26], [1.5, 0.5], [1.46, 0.66], [1.4, 0.82], [1.3, 0.82], [1.26, 0.66], [1.3, 0.5]], 0.022);
    pen.lines(kit.cream, 0.022, [[[1.33, 0.4], [1.48, 0.4]], [[1.33, 0.48], [1.48, 0.48]], [[1.3, 0.68], [1.44, 0.68]]]);
  }
}

/** Where the beak has closed on the fox in front */
function drawPinch(pen: Pen, kit: Kit) {
  const star = Array.from({ length: 16 }, (_, i): Dot => polar(2.2, 0.46, i % 2 ? 0.085 : 0.17, i * (TAU / 16) + 0.2));
  pen.poly(kit.gold, star, 0.024);
  pen.poly(kit.beak, [[2.02, 0.4], [2.2, 0.45], [2.02, 0.47]], 0.018);
  pen.poly(kit.beak, [[2.02, 0.49], [2.19, 0.47], [2.03, 0.55]], 0.018);
}

/** The fox would like it back. */
function drawHat(pen: Pen, kit: Kit) {
  pen.at(1.8, 0.23, 1, (own) => {
    const { look } = own;
    own.curve(kit.cream, 0.05, [[-0.1, -0.12], [-0.2, -0.24], [-0.34, -0.3]]);
    own.curve(deep(look, kit.cream, 0.4), 0.014, [[-0.1, -0.12], [-0.2, -0.24], [-0.34, -0.3]]);
    own.poly(kit.hat, [[-0.15, 0.02], [-0.11, -0.2], [-0.02, -0.17], [0.09, -0.21], [0.14, 0.02]], 0.024);
    own.poly(kit.red, [[-0.15, 0.02], [-0.14, -0.05], [0.13, -0.05], [0.14, 0.02]], 0);
    own.blob(kit.hat, [[-0.26, 0.0], [0, 0.01], [0.26, -0.02], [0.24, 0.05], [0, 0.07], [-0.24, 0.07]], 0.024);
  }, 0.1);
}

// scheme-mode: semantic — foxes in warm colours, geese in pale ones, and in some rows the other way round
export const foxAndGooseTiles: PatternGenerator = {
  name: 'fox-and-goose-tiles',
  displayName: 'Fox and Goose Tiles',
  description:
    'A true tessellation: running foxes and flying geese share every edge, so the gap between the foxes is exactly a goose. Patterned fur and feathers, scarves, a pinch in the tail, and one goose wears the hat of the fox. Interlocking folk art animals.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const chase = getParam(options, paramDefs, 'chase');
    // Tiles shrink more slowly than the slider grows, so faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75 * getOversampleScale(options);
    const unit = (Math.min(width, height) * 0.235 * tileSize) / granularity;

    const look = lookOf(bg, fgColors);
    const { brights, night, ink, pale } = look;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, way, tilt, startFur, startWing, startCoat, startRow] = rolls(place(0), 8);
    const few = fewHues(look);
    const warm = [nearestHue(brights, 14), nearestHue(brights, 38), nearestHue(brights, 350)];
    const cool = [nearestHue(brights, 210), nearestHue(brights, 150), nearestHue(brights, 270)];
    const kit: Kit = {
      cream: lerpColor(pale, nearestHue(brights, 45), 0.05),
      red: near(look, 4, 0.5),
      gold: near(look, 45, 0.78),
      beak: few ? toned(look, brights[0], 0.5) : near(look, 34, 0.68),
      hat: near(look, 130, few ? 0.4 : 0.42),
    };
    const foxes = warm.map((hue, i): Coat => {
      const color = toned(look, hue, few ? [0.5, 0.42, 0.58][i] : [0.54, 0.66, 0.44][i]);
      return { color, mark: deep(look, color, 0.5), extra: light(look, few ? color : toned(look, cool[i], 0.62), few ? 0.6 : 0.3), scarf: few ? toned(look, hue, 0.24) : toned(look, cool[(i + 1) % 3], 0.42) };
    });
    const geese = cool.map((hue, i): Coat => {
      const color = lerpColor(kit.cream, toned(look, hue, 0.7), few ? [0.2, 0.42, 0.08][i] : [0.42, 0.12, 0.3][i]);
      return { color, mark: toned(look, hue, few ? [0.34, 0.28, 0.4][i] : [0.36, 0.34, 0.38][i]), extra: few ? toned(look, hue, 0.66) : toned(look, warm[(i + 1) % 3], 0.66), scarf: few ? toned(look, hue, 0.5) : toned(look, warm[i], 0.5) };
    });

    ctx.fillStyle = kit.cream;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.rotate((tilt - 0.5) * 0.2);
    ctx.scale(way < 0.5 ? -unit : unit, unit);
    const reach = Math.hypot(width, height) / 2 / unit;
    const inPicture = pictureTest({ width, height }, { unit, angle: (tilt - 0.5) * 0.2 });
    const seen = (x: number, y: number, r: number) => inPicture(way < 0.5 ? -x : x, y, r);
    const pen = new Pen(ctx, look, unit, 0.02);
    const edge = night ? ink : deep(look, nearestHue(brights, 230), 0.85);

    const rows = Math.ceil(reach / HIGH) + 2;
    const cols = Math.ceil(reach / (2 * WIDE)) + 2;
    const originX = (row: number, col: number) => (col * 2 + mod(row, 2) + shiftX * 2 - 1) * WIDE;
    const originY = (row: number) => (row + shiftY) * HIGH;
    /** What happens between a goose and the fox in front of it */
    const story = (row: number, col: number) => {
      const [a, b, c] = rolls(place(1, row, col), 3);
      // The goose with the hat is always in the middle of the picture.
      const thief = row === 0 && col === (originX(0, 0) + WIDE + 1 > 0.6 * WIDE ? -1 : 0);
      return { pinch: !thief && a < chase * 0.42, hat: thief || a > 1 - chase * 0.16, mood: b, extra: c };
    };
    const scarves = mix(0.15, 0.7, chase);
    const plain = (1 - patternPlay) * 0.6;
    const hats: Dot[] = [];
    const pinches: Dot[] = [];
    for (let row = -rows; row <= rows; row++) {
      // In some rows the two have changed clothes.
      const swapped = mod(row + Math.floor(startRow * 4), 4) === 0;
      const y = originY(row);
      for (let col = -cols; col <= cols; col++) {
        const x = originX(row, col);
        const index = mod(col + row * 2 + Math.floor(startCoat * 3), 3);
        const [plainFox, plainGoose, foxScarf, gooseScarf] = rolls(place(2, row, col), 4);
        if (seen(x + 0.9, y + 0.5, 1.5)) pen.at(x, y, 1, (tile) => {
          const behind = story(row, col - 1);
          const now = story(row, col);
          const mood: FoxMood = behind.pinch ? 'ouch' : now.mood < chase * 0.4 ? 'tongue' : now.mood < 0.62 ? 'keen' : now.mood < 0.9 ? 'sly' : 'dream';
          const coat = swapped ? { ...geese[index], scarf: foxes[index].scarf } : foxes[index];
          const paint = FURS[plainFox < plain ? 0 : mod(row * 2 + col + Math.floor(startFur * 6), 6)];
          tile.clip((c) => traceStraight(c, FOX), () => drawFox(tile, kit, coat, paint, patternPlay, mood, foxScarf < scarves, now.extra < chase * 0.22 && mood === 'sly'));
        });
        const gx = x + WIDE;
        if (seen(gx + 0.9, y + 0.4, 1.5)) pen.at(gx, y, 1, (tile) => {
          const now = story(row, col);
          const mood: GooseMood = now.pinch ? 'pinch' : now.hat ? 'cheeky' : now.mood < 0.3 ? 'laugh' : now.mood < 0.3 + chase * 0.4 ? 'worried' : 'calm';
          const coat = swapped ? { ...foxes[index], scarf: geese[index].scarf } : geese[index];
          const paint = FEATHERS[plainGoose < plain ? 0 : mod(row + col * 2 + Math.floor(startWing * 6), 6)];
          tile.clip((c) => traceStraight(c, GOOSE), () => drawGoose(tile, kit, coat, paint, patternPlay, mood, gooseScarf < scarves));
          if (now.hat) hats.push([gx, y]);
          else if (now.pinch) pinches.push([gx, y]);
        });
      }
    }
    // Every edge belongs to a fox and a goose, so the foxes draw them all.
    pen.stroke(edge, Math.max(0.03, 1.4 / unit), (c) => {
      for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
        const [x, y] = [originX(row, col), originY(row)];
        if (seen(x + 0.9, y + 0.5, 1.6)) traceStraight(c, FOX.map(([fx, fy]): Dot => [fx + x, fy + y]));
      }
    });
    for (const [x, y] of pinches) pen.at(x, y, 1, (tile) => drawPinch(tile, kit));
    for (const [x, y] of hats) pen.at(x, y, 1, (tile) => drawHat(tile, kit));
  },
};
