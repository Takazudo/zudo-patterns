import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'tileSize', label: 'Tile Size', type: 'slider', min: 0.75, max: 1.45, step: 0.05, defaultValue: 1 },
  { key: 'patternPlay', label: 'Pattern Play', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { key: 'race', label: 'Race', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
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
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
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

/** Points along a smooth line, with a half width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, blobOf(points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 70 ? 6 : 3), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
  }
  patch(color: string, points: readonly Dot[]) {
    this.form(color, blobOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── The tiling ─────────────────────────────────
// Four free lines make both animals. In a row, the face of a hare is the back of a tortoise, and its tail and hind leg are the head of the next one.
// Every second row is a mirror image: the belly of a hare is the shell of the tortoise below it, and its ears are the belly of the tortoise above it.

/** x, y, and whether the line has a corner here */
type Knot = readonly [number, number, 1?];
/** Width of one hare and one tortoise, and where a mirrored row turns over. A row is one unit high. */
const PERIOD = 2.4;
const FLIP = 2.82;
const BACK: readonly Knot[] = [[0.42, -1], [0.33, -0.91, 1], [0.24, -0.95], [0.145, -0.885], [0.15, -0.77], [0.24, -0.71], [0.33, -0.745, 1], [0.47, -0.735], [0.575, -0.655], [0.59, -0.54], [0.5, -0.455], [0.35, -0.425, 1], [0.25, -0.375], [0.18, -0.26], [0.09, -0.15], [0.02, -0.07], [0, 0]];
const EARS: readonly Knot[] = [[0.42, -1], [0.57, -0.965], [0.74, -0.985, 1], [0.64, -1.13], [0.545, -1.3], [0.6, -1.385], [0.73, -1.33], [0.87, -1.22], [0.95, -1.09, 1], [0.895, -1.27], [0.9, -1.43], [1.0, -1.47], [1.09, -1.36], [1.135, -1.2], [1.14, -1.04, 1], [1.23, -0.99], [1.32, -1]];
const FACE: readonly Knot[] = [[1.32, -1], [1.48, -0.95], [1.6, -0.855], [1.7, -0.745], [1.69, -0.655], [1.58, -0.6], [1.42, -0.575, 1], [1.21, -0.5, 1], [1.36, -0.42], [1.48, -0.29], [1.535, -0.15], [1.535, -0.05], [1.5, 0]];
const BELLY: readonly Knot[] = [[0, 0], [0.12, 0.015], [0.26, -0.06], [0.36, -0.2], [0.54, -0.31], [0.8, -0.4], [1.06, -0.375], [1.24, -0.24], [1.335, -0.09], [1.4, -0.01], [1.5, 0]];

/** Points close together on a smooth line that keeps its corners */
function trackOf(knots: readonly Knot[], steps: number): Dot[] {
  const track: Dot[] = [];
  let start = 0;
  for (let end = 1; end < knots.length; end++) {
    if (!knots[end][2] && end < knots.length - 1) continue;
    const part = knots.slice(start, end + 1).map(([x, y]): Dot => [x, y]);
    track.push(...sampleLimb(part, [0], steps).slice(0, -1).map(([x, y]): Dot => [x, y]));
    start = end;
  }
  const [x, y] = knots[knots.length - 1];
  return [...track, [x, y]];
}

/** Both outlines, from the same four lines */
function outlines(steps: number) {
  const [back, ears, face, belly] = [BACK, EARS, FACE, BELLY].map((knots) => trackOf(knots, steps));
  const turned = (track: readonly Dot[], dy: number) => track.map(([x, y]): Dot => [FLIP - x, y + dy]).reverse();
  return {
    hare: polyOf([...ears, ...face, ...[...belly].reverse(), ...[...back].reverse()]),
    tortoise: polyOf([...turned(belly, -1), ...back.map(([x, y]): Dot => [x + PERIOD, y]), ...turned(ears, 1).reverse(), ...[...face].reverse()]),
  };
}

interface Cloth {
  color: string;
  mark: string;
  extra: string;
  soft: string;
  scarf: string;
  stripe: string;
}

function drawFlower(pen: Pen, color: string, heart: string, x: number, y: number, r: number, petals = 6, turn = 0) {
  for (let k = 0; k < petals; k++) {
    const a = turn + (k / petals) * TAU;
    pen.disc(color, ...polar(r * 0.62, a, x, y), r * 0.42, r * 0.26, a);
  }
  pen.disc(heart, x, y, r * 0.26);
}

/** Signs where racers have a number */
function drawSign(pen: Pen, kind: number, color: string, other: string, r: number) {
  if (kind === 0) pen.poly(color, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? r * 0.45 : r, (k / 10) * TAU - Math.PI / 2)), 0);
  else if (kind === 1) pen.form(color, (c) => {
    c.moveTo(0, r * 0.85);
    c.bezierCurveTo(-r * 1.5, -r * 0.1, -r * 0.7, -r * 1.2, 0, -r * 0.4);
    c.bezierCurveTo(r * 0.7, -r * 1.2, r * 1.5, -r * 0.1, 0, r * 0.85);
  }, 0);
  else if (kind === 2) pen.poly(color, [[r * 0.25, -r], [-r * 0.6, r * 0.12], [-r * 0.05, r * 0.12], [-r * 0.25, r], [r * 0.6, -r * 0.2], [r * 0.05, -r * 0.2]], 0);
  else if (kind === 3) drawFlower(pen, color, other, 0, 0, r, 5, -Math.PI / 2);
  else if (kind === 4) for (const [k, s] of [1, 0.66, 0.33].entries()) pen.disc(k % 2 ? other : color, 0, 0, r * s);
  else for (const y of [-0.5, 0, 0.5]) pen.curve(color, r * 0.24, [[-r * 0.8, y * r + r * 0.12], [-r * 0.4, y * r - r * 0.12], [0, y * r + r * 0.12], [r * 0.4, y * r - r * 0.12], [r * 0.8, y * r + r * 0.12]]);
}

function drawBib(pen: Pen, kind: number, { scarf, stripe }: Cloth, r: number) {
  const { ink, pale } = pen.look;
  const color = distinct(pale, [scarf, stripe, ink], 120);
  pen.ball(pale, 0, 0, r, r, 0, 0.016);
  pen.arc(color, 0.018, 0, 0, r * 0.84);
  drawSign(pen, kind, color, distinct(color, [stripe, pale], 90), r * 0.58);
}

/** Seven kinds of fur, over the body of the hare */
function drawFur(pen: Pen, kind: number, { mark, extra }: Cloth, own: number) {
  const grid = (dx: number, dy: number, draw: (x: number, y: number, n: number) => void) => {
    let n = 0;
    for (let j = 0; j * dy < 1.2; j++) for (let i = 0; i * dx < 1.7; i++) draw((i + (j % 2) / 2) * dx - 0.05, j * dy - 1.06, n++);
  };
  if (kind === 0) grid(0.15, 0.1, (x, y, n) => pen.curve(n % 3 ? mark : extra, 0.014, [[x, y], [x + 0.03, y + 0.025], [x + 0.075, y + 0.03]]));
  else if (kind === 1) for (let k = 0; k < 13; k++) {
    const x = k * 0.125 + own * 0.05 - 0.03;
    pen.form(k % 2 ? mark : extra, limbOf([[x + 0.1, -1.04], [x - 0.01, -0.72], [x + 0.03, -0.42], [x - 0.1, 0.03]], [0.016, 0.034, 0.028, 0.008], 4), 0);
  }
  else if (kind === 2) grid(0.17, 0.125, (x, y, n) => {
    pen.disc(n % 2 ? mark : extra, x, y, 0.044, 0.04);
    if (n % 2 === 0) pen.disc(mark, x, y, 0.018);
  });
  else if (kind === 3) grid(0.2, 0.13, (x, y, n) => {
    pen.facet(n % 2 ? mark : extra, [x, y - 0.1], [x + 0.072, y], [x, y + 0.1], [x - 0.072, y]);
    if (n % 2 === 0) pen.disc(mark, x, y, 0.016);
  });
  else if (kind === 4) grid(0.25, 0.19, (x, y, n) => {
    drawFlower(pen, n % 2 ? extra : mark, n % 2 ? mark : extra, x, y, 0.068, 6, n);
    pen.disc(mark, x + 0.125, y + 0.04, 0.014);
  });
  else if (kind === 5) for (let j = 0; j < 12; j++) pen.line(j % 3 ? mark : extra, 0.03, ...Array.from({ length: 27 }, (_, i): Dot => [i * 0.065 - 0.05, -1.03 + j * 0.092 + (i % 2) * 0.05]));
  else for (const [k, [x, y, r]] of [[0.52, -0.86, 0.13], [0.9, -0.62, 0.15], [0.3, -0.24, 0.12], [1.32, -0.24, 0.12], [0.72, -0.5, 0.07], [1.08, -0.86, 0.08]].entries()) pen.patch(k % 2 ? extra : mark, Array.from({ length: 7 }, (_, i) => {
    const [px, py] = polar(r * (0.8 + 0.4 * frac(own * 7 + i * 0.41 + k * 0.3)), (i / 7) * TAU);
    return [x + px * 1.25, y + py] as const;
  }));
}

/** Nine kinds of shell, clipped to the dome */
function drawShell(pen: Pen, kind: number, { color, mark, extra, soft }: Cloth, own: number) {
  const { look } = pen;
  const center: Dot = [2.06, -0.78];
  if (kind === 0) {
    // Horn plates
    for (let j = -2; j <= 2; j++) for (let i = -3; i <= 3; i++) {
      const [x, y] = [center[0] + (i + (j & 1) / 2) * 0.3, center[1] - 0.2 + j * 0.26];
      const plate = (r: number) => Array.from({ length: 6 }, (_, k) => polar(r, (k / 6) * TAU + Math.PI / 2, x, y));
      pen.poly(wrapIndex(i + j, 3) ? mark : extra, plate(0.158), 0);
      pen.poly(color, plate(0.105), 0);
      pen.poly(wrapIndex(i + j, 3) ? extra : mark, plate(0.05), 0);
    }
  } else if (kind === 1) {
    // Rays
    for (let k = 0; k < 9; k++) pen.facet(k % 2 ? mark : extra, [center[0], center[1] + 0.14], polar(1.1, Math.PI * (1 + (k + 0.02) / 9), center[0], center[1] + 0.14), polar(1.1, Math.PI * (1 + (k + 0.72) / 9), center[0], center[1] + 0.14));
    pen.disc(soft, center[0], center[1] + 0.14, 0.17);
    pen.disc(mark, center[0], center[1] + 0.14, 0.1);
  } else if (kind === 2) {
    // Hills one inside the other
    for (const [k, r] of [0.72, 0.58, 0.44, 0.3, 0.16].entries()) pen.disc(nth([mark, soft, extra, color], k), center[0], center[1] + 0.12, r * 1.08, r * 0.96);
  } else if (kind === 3) {
    // A snail's line
    pen.stroke(mark, 0.075, (c) => {
      for (let t = 0; t <= 90; t++) {
        const p = polar(0.016 + t * 0.0083, t * 0.2 + own * TAU, center[0], center[1] - 0.08);
        if (t) c.lineTo(...p);
        else c.moveTo(...p);
      }
    });
    pen.stroke(extra, 0.024, (c) => {
      for (let t = 0; t <= 90; t++) {
        const p = polar(0.016 + t * 0.0083, t * 0.2 + own * TAU, center[0], center[1] - 0.08);
        if (t) c.lineTo(...p);
        else c.moveTo(...p);
      }
    });
  } else if (kind === 4) {
    // A quilt
    const s = 0.215;
    for (let j = 0; j < 5; j++) for (let i = 0; i < 9; i++) {
      const [x, y] = [1.16 + i * s, -1.5 + j * s];
      const n = wrapIndex(i * 3 + j * 5 + Math.floor(own * 9), 5);
      pen.flat(nth([mark, extra, color, soft, mark], n), x, y, s, s);
      const [a, b] = [nth([extra, mark, soft, mark, soft], n), nth([soft, color, extra, extra, color], n)];
      if (n === 0) pen.disc(a, x + s / 2, y + s / 2, s * 0.3);
      else if (n === 1) for (const q of [0.25, 0.5, 0.75]) pen.line(a, 0.018, [x + s * q, y], [x + s * q, y + s]);
      else if (n === 2) pen.facet(a, [x + s / 2, y + s * 0.12], [x + s * 0.88, y + s / 2], [x + s / 2, y + s * 0.88], [x + s * 0.12, y + s / 2]);
      else if (n === 3) drawFlower(pen, a, b, x + s / 2, y + s / 2, s * 0.4, 5);
      else for (const [q, r] of [[0.28, 0.28], [0.72, 0.28], [0.28, 0.72], [0.72, 0.72]]) pen.disc(a, x + s * q, y + s * r, s * 0.13);
    }
    for (let i = 1; i < 9; i++) pen.line(look.pale, 0.008, [1.16 + i * s, -1.5], [1.16 + i * s, -0.5]);
    for (let j = 1; j < 5; j++) pen.line(look.pale, 0.008, [1.2, -1.5 + j * s], [2.95, -1.5 + j * s]);
  } else if (kind === 5) {
    // Scales
    for (let j = 0; j < 7; j++) for (let i = 0; i < 9; i++) {
      const [x, y] = [1.18 + (i + (j % 2) / 2) * 0.22, -1.5 + j * 0.125];
      pen.disc(wrapIndex(i + j * 2, 4) ? mark : extra, x, y, 0.108, 0.13);
      pen.disc(color, x, y - 0.02, 0.072, 0.09);
      pen.disc(wrapIndex(i + j, 3) ? soft : extra, x, y - 0.02, 0.026, 0.034);
    }
  } else if (kind === 6) {
    // One large blossom
    for (const [r, n, tone] of [[0.62, 11, mark], [0.42, 9, extra], [0.25, 7, soft]] as const) for (let k = 0; k < n; k++) {
      const a = Math.PI * 1 + (k / (n - 1)) * Math.PI;
      pen.disc(tone, ...polar(r * 0.62, a, center[0], center[1] + 0.1), r * 0.42, r * 0.16, a);
    }
    pen.disc(mark, center[0], center[1] + 0.1, 0.075);
  } else if (kind === 7) {
    // Zigzag lines
    for (let j = 0; j < 9; j++) pen.line(nth([mark, extra, mark, soft], j), 0.046, ...Array.from({ length: 21 }, (_, i): Dot => [1.15 + i * 0.09, -1.42 + j * 0.105 + (i % 2) * 0.075]));
  } else {
    // Checks
    for (let i = 0; i < 9; i++) pen.flat(withAlpha(mark, 0.62), 1.2 + i * 0.2, -1.5, 0.1, 1);
    for (let j = 0; j < 6; j++) pen.flat(withAlpha(mark, 0.62), 1.15, -1.47 + j * 0.17, 1.8, 0.085);
    for (let i = 0; i < 9; i++) pen.flat(extra, 1.34 + i * 0.2, -1.5, 0.016, 1);
    for (let j = 0; j < 6; j++) pen.flat(extra, 1.15, -1.35 + j * 0.17, 1.8, 0.014);
  }
}

interface Mind {
  /** 0 open, 1 closed, 2 looks back, 3 determined */
  eye: number;
  scarf: boolean;
  bib: number;
  /** A thing for the race, or -1 */
  gear: number;
}

/** A small tortoise in a helmet, for the basket */
function drawRider(pen: Pen, skin: string, shell: string, helmet: string) {
  const { look } = pen;
  pen.ball(shell, -0.06, 0.02, 0.17, 0.13);
  for (const x of [-0.13, -0.05, 0.03]) pen.disc(light(look, shell, 0.5), x, -0.03, 0.022);
  pen.limb(skin, [[0.05, 0], [0.1, -0.08]], [0.05, 0.05]);
  pen.ball(skin, 0.13, -0.12, 0.085, 0.075);
  pen.form(helmet, (c) => {
    c.arc(0.12, -0.13, 0.092, Math.PI * 0.98, TAU * 1.0);
    c.closePath();
  });
  pen.disc(look.ink, 0.165, -0.105, 0.015, 0.018);
  pen.curve(look.ink, 0.012, [[0.13, -0.066], [0.165, -0.06], [0.195, -0.075]]);
}

function drawHare(pen: Pen, shape: Trace, cloth: Cloth, fur: number, own: readonly number[], { eye, scarf, bib, gear }: Mind, guest: Cloth) {
  const { look } = pen;
  const { color, mark, soft } = cloth;
  const { ink, pale } = look;
  const small = pen.pixel < 48;
  pen.form(color, shape, 0);
  pen.clip(shape, () => {
    if (fur >= 0) {
      drawFur(pen, fur, cloth, own[0]);
      // Head and ears stay plain
      pen.patch(color, [[0.44, -1.5], [1.2, -1.6], [1.8, -1.1], [1.8, -0.55], [1.3, -0.53], [1.1, -0.62], [1.06, -0.86], [0.98, -1], [0.72, -1.0]]);
    } else pen.patch(soft, [[0.4, -0.1], [0.62, -0.4], [0.9, -0.52], [1.15, -0.48], [1.36, -0.2], [1.2, -0.1], [0.8, -0.2]]);
    // Tail, feet and the insides of the ears
    pen.disc(soft, 0.2, -0.83, 0.13, 0.13);
    pen.disc(soft, 0.02, 0.0, 0.17, 0.1);
    pen.disc(soft, 1.49, 0.02, 0.13, 0.12);
    const pink = lerpColor(soft, near(look, 350, 0.62), 0.6);
    pen.form(pink, limbOf([[0.845, -1.09], [0.73, -1.22], [0.62, -1.325]], [0.02, 0.05, 0.02], 4), 0);
    pen.form(pink, limbOf([[1.045, -1.1], [1.01, -1.26], [0.985, -1.4]], [0.022, 0.05, 0.02], 4), 0);
    pen.patch(soft, [[1.74, -0.78], [1.6, -0.72], [1.45, -0.64], [1.3, -0.62], [1.4, -0.54], [1.72, -0.55]]);
    if (small) {
      pen.disc(ink, 1.49, -0.8, 0.05, 0.055);
      return;
    }
    // Thigh, shoulder, jaw and toes
    pen.curve(ink, 0.016, [[0.95, -0.44], [0.98, -0.6], [0.86, -0.72], [0.7, -0.69], [0.61, -0.56]]);
    pen.curve(ink, 0.016, [[1.21, -0.5], [1.1, -0.55], [1.02, -0.5], [1.05, -0.4]]);
    if (!scarf) pen.curve(ink, 0.014, [[1.14, -0.96], [1.11, -0.8], [1.18, -0.64], [1.32, -0.55]]);
    for (const [x, y] of [[0.07, 0.0], [0.125, -0.005]]) pen.curve(ink, 0.012, [[x, y + 0.02], [x + 0.012, y - 0.03], [x + 0.04, y - 0.055]]);
    for (const x of [1.45, 1.495]) pen.line(ink, 0.012, [x, 0.01], [x - 0.004, -0.05]);
    // Tail puff
    pen.curve(mark, 0.012, [[0.29, -0.89], [0.25, -0.85], [0.29, -0.81], [0.25, -0.77]]);
    if (bib >= 0 && gear !== 0) pen.at(0.8, scarf ? -0.63 : -0.7, 1, (b) => drawBib(b, bib, cloth, 0.155));
    if (scarf) {
      const band: readonly Dot[] = [[1.12, -1.03], [1.1, -0.82], [1.2, -0.6], [1.32, -0.5]];
      for (const tail of [[[1.12, -0.82], [0.98, -0.9], [0.82, -0.89], [0.62, -0.93]], [[1.12, -0.8], [1.0, -0.8], [0.86, -0.78], [0.72, -0.83]]] as const) if ((gear !== 0 && bib < 0) || tail[3][1] < -0.9) {
        pen.form(cloth.scarf, limbOf(tail, [0.035, 0.044, 0.044, 0.055]), 0.016);
        for (const t of [0.35, 0.6, 0.85]) {
          const p = between(tail[1], tail[3], t);
          pen.line(cloth.stripe, 0.022, [p[0] - 0.012, p[1] - 0.034], [p[0] + 0.012, p[1] + 0.034]);
        }
      }
      pen.form(cloth.scarf, limbOf(band, [0.06, 0.062, 0.062, 0.05]), 0.016);
      for (const [x, y, a] of [[1.105, -0.94, 0], [1.112, -0.8, 0.2], [1.16, -0.68, 0.5], [1.245, -0.57, 0.75]]) pen.line(cloth.stripe, 0.024, polar(0.055, a + Math.PI, x, y), polar(0.055, a, x, y));
    }
    if (gear === 0) {
      // The tortoise travels in a basket
      const straw = near(look, 38, 0.6);
      pen.curve(cloth.scarf, 0.045, [[0.62, -1.0], [0.6, -0.8], [0.66, -0.55], [0.68, -0.32]]);
      pen.curve(cloth.scarf, 0.045, [[1.0, -1.02], [1.02, -0.8], [0.98, -0.55], [0.96, -0.34]]);
      pen.at(0.8, -0.79, 0.98, (b) => drawRider(b, guest.soft, guest.color, cloth.scarf), 0, false, 0.016);
      pen.form(straw, (c) => {
        c.moveTo(0.58, -0.76);
        c.lineTo(1.04, -0.76);
        c.quadraticCurveTo(1.02, -0.52, 0.96, -0.47);
        c.lineTo(0.66, -0.47);
        c.quadraticCurveTo(0.6, -0.52, 0.58, -0.76);
        c.closePath();
      }, 0.016);
      for (const [k, y] of [-0.69, -0.61, -0.53].entries()) for (let i = 0; i < 6; i++) pen.line(deep(look, straw, 0.4), 0.014, [0.64 + i * 0.066 + (k % 2) * 0.02, y - 0.02], [0.675 + i * 0.066 + (k % 2) * 0.02, y + 0.02]);
      pen.box(light(look, straw, 0.25), 0.56, -0.79, 0.5, 0.055, 0.025, 0.016);
    }
    // Face
    const [ex, ey] = [1.475, -0.805];
    if (gear === 1) {
      // Goggles
      pen.curve(cloth.scarf, 0.05, [[1.17, -0.95], [1.32, -0.86], [1.4, -0.82]]);
      pen.ball(cloth.scarf, ex, ey, 0.1, 0.095, 0, 0.016);
      pen.disc(withAlpha(near(look, 200, 0.78), 0.9), ex + 0.005, ey, 0.068, 0.064);
      pen.disc(ink, ex + 0.02, ey, 0.03, 0.036);
      pen.disc(pale, ex - 0.02, ey - 0.028, 0.02, 0.014);
    } else if (eye === 1) {
      pen.curve(ink, 0.024, [[ex - 0.06, ey - 0.01], [ex, ey + 0.032], [ex + 0.06, ey - 0.005]]);
      for (const x of [-0.035, 0.005, 0.045]) pen.line(ink, 0.013, [ex + x, ey + 0.02], [ex + x * 1.3, ey + 0.058]);
    } else {
      pen.ball(pale, ex, ey, 0.068, 0.062, 0, 0.014);
      pen.disc(ink, ex + (eye === 2 ? -0.024 : 0.018), ey + 0.002, 0.04, 0.046);
      pen.disc(pale, ex + (eye === 2 ? -0.034 : 0.008), ey - 0.016, 0.0135);
      if (eye === 3) pen.line(ink, 0.024, [ex - 0.075, ey - 0.085], [ex + 0.075, ey - 0.045]);
    }
    if (gear === 2) {
      // Headband
      pen.curve(cloth.scarf, 0.055, [[1.14, -0.7], [1.2, -0.84], [1.32, -0.94], [1.46, -1.03]]);
      pen.curve(cloth.stripe, 0.018, [[1.14, -0.7], [1.2, -0.84], [1.32, -0.94], [1.46, -1.03]]);
    }
    pen.patch(near(look, 352, 0.5), [[1.74, -0.79], [1.655, -0.785], [1.65, -0.735], [1.74, -0.7]]);
    pen.curve(ink, 0.015, [[1.69, -0.69], [1.64, -0.675], [1.57, -0.69], [1.5, -0.665]]);
    for (const [x, y] of [[1.56, -0.735], [1.585, -0.715], [1.545, -0.71]]) pen.disc(ink, x, y, 0.0065);
    if (own[1] < 0.4) pen.disc(lerpColor(color, near(look, 5, 0.6), 0.6), 1.36, -0.7, 0.048, 0.034);
  });
}

function drawTortoise(pen: Pen, shape: Trace, cloth: Cloth, skin: string, shell: number, own: readonly number[], { eye, scarf, bib, gear }: Mind, guest: Cloth) {
  const { look } = pen;
  const { color, mark, soft } = cloth;
  const { ink, pale } = look;
  const small = pen.pixel < 48;
  pen.form(skin, shape, 0);
  /** The lower edge of the shell */
  const hem: readonly Dot[] = [[1.3, -0.92], [1.6, -0.74], [1.86, -0.585], [2.12, -0.55], [2.38, -0.62], [2.56, -0.76], [2.86, -0.99]];
  const dome: Trace = (c) => {
    traceSmooth(c, hem, false);
    c.lineTo(2.95, -1.6);
    c.lineTo(1.15, -1.6);
    c.closePath();
  };
  pen.clip(shape, () => {
    const spots = deep(look, skin, 0.24);
    pen.form(color, dome, 0);
    pen.clip(dome, () => {
      if (shell >= 0) drawShell(pen, shell, cloth, own[0]);
      else for (const [x, y, r] of [[1.75, -0.98, 0.16], [2.07, -1.1, 0.19], [2.4, -0.98, 0.16]]) pen.disc(light(look, color, 0.14), x, y, r, r * 0.8);
      if (bib >= 0 && gear > 1) pen.at(2.06, -1.0, 1, (b) => drawBib(b, bib, cloth, 0.17));
    });
    pen.curve(ink, 0.105, hem);
    pen.curve(soft, 0.075, hem);
    if (!small) for (let k = 0; k < 15; k++) {
      const t = (k + 0.5) / 15;
      const [x, y] = between(hem[Math.floor(t * 6)], hem[Math.floor(t * 6) + 1], (t * 6) % 1);
      pen.disc(mark, x, y, 0.017);
    }
    if (small) {
      pen.disc(ink, 2.85, -0.61, 0.045);
      return;
    }
    // Skin with small plates
    for (const [x, y] of [[1.6, -0.42], [1.68, -0.34], [1.58, -0.29], [1.66, -0.2], [1.6, -0.12], [2.2, -0.3], [2.29, -0.38], [2.31, -0.22], [2.23, -0.15], [2.31, -0.09], [2.44, -0.42], [2.6, -0.62]]) pen.ball(spots, x, y, 0.028, 0.021, 0.3, 0);
    pen.curve(ink, 0.016, [[2.12, -0.5], [2.06, -0.36], [2.12, -0.22]]);
    pen.curve(ink, 0.016, [[2.44, -0.56], [2.46, -0.4], [2.42, -0.26]]);
    pen.curve(ink, 0.016, [[1.84, -0.52], [1.86, -0.4], [1.8, -0.24]]);
    pen.curve(ink, 0.014, [[1.46, -0.6], [1.5, -0.5], [1.46, -0.42]]);
    for (const x of [1.54, 1.59, 1.64]) pen.ball(pale, x, 0.012, 0.022, 0.03, 0, 0.01);
    for (const x of [2.18, 2.26, 2.34]) pen.ball(pale, x, 0.025, 0.028, 0.034, 0, 0.01);
    if (gear === 0) {
      // A small hare has fallen asleep on the shell
      const fur = guest.color;
      pen.at(2.05, -1.0, 1, (b) => {
        b.ball(guest.soft, -0.3, 0.02, 0.055);
        b.blob(fur, [[-0.29, 0.1], [-0.27, -0.06], [-0.1, -0.15], [0.08, -0.1], [0.16, 0.02], [0.1, 0.11]]);
        b.curve(ink, 0.013, [[-0.08, 0.1], [-0.05, 0.0], [-0.15, -0.05], [-0.22, 0.0]]);
        b.limb(guest.soft, [[-0.14, 0.1], [0.0, 0.105]], [0.028, 0.032]);
        for (const [x, y] of [[-0.02, -0.17], [-0.03, -0.09]]) {
          b.limb(fur, [[0.15, -0.06], [0.07, y - 0.01], [x - 0.09, y + 0.02]], [0.022, 0.038, 0.02]);
          b.limb(lerpColor(guest.soft, near(look, 350, 0.62), 0.6), [[0.11, -0.05 + (y + 0.09) * 0.6], [0.06, y - 0.008], [x - 0.05, y + 0.01]], [0.006, 0.017, 0.008], 0);
        }
        b.blob(fur, [[0.07, 0.03], [0.1, -0.07], [0.2, -0.085], [0.31, 0.0], [0.33, 0.055], [0.26, 0.1], [0.13, 0.1]]);
        b.curve(ink, 0.017, [[0.17, 0.0], [0.2, 0.022], [0.235, 0.004]]);
        b.disc(near(look, 352, 0.5), 0.325, 0.045, 0.018, 0.015);
        b.curve(ink, 0.012, [[0.31, 0.066], [0.28, 0.075], [0.255, 0.066]]);
      }, 0, false, 0.015);
    } else if (gear === 1) {
      // A rocket
      pen.at(1.98, -1.14, 1, (b) => {
        const flame = near(look, 42, 0.7);
        b.poly(near(look, 12, 0.55), [[-0.3, -0.05], [-0.5, 0], [-0.3, 0.05]], 0);
        b.poly(flame, [[-0.3, -0.03], [-0.42, 0], [-0.3, 0.03]], 0);
        for (const s of [-1, 1]) b.poly(cloth.scarf, [[-0.12, s * 0.06], [-0.32, s * 0.13], [-0.28, s * 0.03]]);
        b.form(pale, (c) => {
          c.moveTo(-0.3, -0.055);
          c.bezierCurveTo(-0.1, -0.1, 0.12, -0.09, 0.32, 0);
          c.bezierCurveTo(0.12, 0.09, -0.1, 0.1, -0.3, 0.055);
          c.closePath();
        });
        b.ball(near(look, 200, 0.7), 0.04, 0, 0.035);
        for (const x of [-0.18, -0.08]) b.line(cloth.scarf, 0.026, [x, -0.07], [x, 0.07]);
      }, -0.08, false, 0.016);
    }
    // Head
    const [ex, ey] = [2.845, -0.6];
    if (gear === 2) {
      // Helmet
      pen.form(cloth.scarf, (c) => {
        c.moveTo(2.66, -0.63);
        c.quadraticCurveTo(2.82, -0.71, 2.99, -0.64);
        c.lineTo(3.05, -0.86);
        c.lineTo(2.6, -0.86);
        c.closePath();
      }, 0.016);
      pen.line(cloth.stripe, 0.03, [2.79, -0.68], [2.78, -0.78]);
      pen.line(cloth.scarf, 0.018, [2.7, -0.64], [2.76, -0.45]);
    }
    if (eye === 1) pen.curve(ink, 0.022, [[ex - 0.045, ey - 0.005], [ex, ey + 0.026], [ex + 0.045, ey - 0.005]]);
    else {
      pen.ball(pale, ex, ey, 0.052, 0.05, 0, 0.014);
      pen.disc(ink, ex + (eye === 2 ? -0.018 : 0.014), ey + 0.002, 0.03, 0.034);
      if (eye === 3) pen.line(ink, 0.022, [ex - 0.055, ey - 0.07], [ex + 0.055, ey - 0.04]);
    }
    if (gear === 3) {
      pen.ball(withAlpha(near(look, 320, 0.4), 0.85), ex, ey, 0.062, 0.056, 0, 0.018);
      pen.line(ink, 0.02, [ex - 0.06, ey], [2.7, -0.64]);
    }
    pen.curve(ink, 0.016, [[2.965, -0.505], [2.91, -0.482], [2.84, -0.49], [2.8, -0.52]]);
    pen.disc(ink, 2.965, -0.575, 0.009);
    if (scarf) {
      const band: readonly Dot[] = [[2.72, -0.76], [2.665, -0.62], [2.63, -0.5], [2.6, -0.34]];
      pen.form(cloth.scarf, limbOf([[2.62, -0.52], [2.5, -0.48], [2.4, -0.52], [2.28, -0.46]], [0.03, 0.04, 0.042, 0.05]), 0.016);
      pen.form(cloth.scarf, limbOf(band, [0.045, 0.05, 0.05, 0.045]), 0.016);
      for (const [x, y] of [[2.69, -0.69], [2.65, -0.59], [2.625, -0.49]]) pen.line(cloth.stripe, 0.022, [x - 0.048, y - 0.018], [x + 0.048, y + 0.018]);
      for (const x of [2.36, 2.45]) pen.line(cloth.stripe, 0.022, [x, -0.545], [x - 0.012, -0.45]);
    } else for (const [x, y] of [[2.62, -0.68], [2.58, -0.62]]) pen.curve(ink, 0.012, [[x, y], [x - 0.02, y + 0.07], [x - 0.012, y + 0.13]]);
  });
}

// scheme-mode: semantic — hares near the light end, tortoises below the middle, so both read in every palette
export const hareTortoiseTiles: PatternGenerator = {
  name: 'hare-tortoise-tiles',
  displayName: 'Hare and Tortoise Tiles',
  description:
    'Leaping hares and marching tortoises fill the whole surface without a gap: every outline belongs to both of them, and every second row runs the other way. Quilted, scaled and spiral shells, patterned fur, scarves, goggles, a rocket, and one hare that carries a tortoise.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const race = getParam(options, paramDefs, 'race');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    // Animals shrink more slowly than the slider grows, so both outlines stay readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84)) * 0.345 * tileSize;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.018);
    const { hare, tortoise } = outlines(unit > 60 ? 6 : 3);

    const cloth = (color: string, mark: string, extra: string, scarfHue: number, lift: number): Cloth => {
      const scarf = distinct(color, [near(look, scarfHue, 0.42), near(look, scarfHue + 130, 0.42), ink], 95);
      return { color, mark, extra, soft: light(look, color, lift), scarf, stripe: distinct(scarf, [near(look, scarfHue + 200, 0.78), pale], 100) };
    };
    // Fur: a light coat with darker marks in its own hue
    const furs = ([[42, 0.8, 205], [18, 0.7, 150], [345, 0.8, 215], [48, 0.94, 5], [28, 0.76, 200]] as const).map(([hue, at, scarf]) => {
      const color = near(look, hue, at);
      return cloth(color, near(look, hue - 12, at - 0.24), near(look, hue + 170, at - 0.12), scarf, 0.55);
    });
    // Shells: a deep ground with light marks
    const shells = ([[150, 0.3, 40], [210, 0.3, 10], [275, 0.32, 45], [12, 0.36, 200], [95, 0.32, 345], [185, 0.26, 25]] as const).map(([hue, at, scarf]) => {
      const color = near(look, hue, at);
      return cloth(color, near(look, hue + 14, at + 0.24), near(look, scarf, 0.66), scarf, 0.5);
    });
    const skins = [145, 215, 172, 265].map((hue, i) => near(look, hue, [0.48, 0.5, 0.42, 0.45][i]));

    const [sx, sy] = [(scene[0] - 0.5) * PERIOD, (scene[1] - 0.5) * 1.6];
    const plain = (roll: number) => roll > 0.08 + patternPlay * 0.92;
    const outline: [number, number, boolean][] = [];
    for (let j = Math.floor((-h - sy) / 1) - 1; j - 1.5 + sy < h; j++) for (let i = Math.floor((-w - sx) / PERIOD) - 2; (i - 1) * PERIOD + sx < w; i++) {
      const y = j + sy;
      if (y + 0.1 < -h) continue;
      const back = wrapIndex(j, 2) === 1;
      const x = sx + i * PERIOD + (back ? FLIP : 0);
      const spans = (from: number, to: number) => (back ? x - to < w && x - from > -w : x + from < w && x + to > -w);
      const own = rolls(place(1, j, i), 24);
      const n = i * 2 + j * 3 + Math.floor(scene[2] * 30);
      const mind = (k: number, carry: boolean): Mind => {
        const busy = own[k + 1] < race;
        return {
          eye: own[k] < 0.5 ? 0 : own[k] < 0.62 ? 1 : own[k] < 0.8 ? 2 : 3,
          scarf: own[k + 2] < race * 0.75,
          bib: own[k + 3] < race * 0.62 ? Math.floor(own[k + 4] * 6) : -1,
          gear: carry ? 0 : busy ? 1 + Math.floor(own[k + 5] * 4.4) : 4,
        };
      };
      const fur = nth(furs, n + (own[0] < 0.25 ? 1 : 0));
      const shell = nth(shells, i * 5 + j * 2 + Math.floor(scene[3] * 30) + (own[1] < 0.25 ? 1 : 0));
      const skin = nth(skins, i + j * 2 + Math.floor(scene[4] * 4));
      if (spans(-0.02, 1.72)) {
        const carries = wrapIndex(i * 2 + j * 3 + Math.floor(scene[5] * 7), 7) === 0;
        const kind = plain(own[2]) ? -1 : wrapIndex(i * 3 + j * 2 + Math.floor(own[3] * 2) + Math.floor(scene[6] * 7), 7);
        pen.at(x, y, 1, (p) => drawHare(p, hare, fur, kind, own.slice(4), mind(6, carries), { ...shell, soft: skin }), 0, back);
        outline.push([x, y, back]);
      }
      if (spans(1.2, 3)) {
        const sleeper = wrapIndex(i * 3 + j * 4 + Math.floor(scene[7] * 11), 11) === 0;
        const kind = plain(own[12]) ? -1 : wrapIndex(i * 4 + j * 5 + Math.floor(own[13] * 2) + Math.floor(scene[6] * 9), 9);
        pen.at(x, y, 1, (p) => drawTortoise(p, tortoise, { ...shell, scarf: distinct(skin, [shell.scarf, near(look, 8, 0.5), near(look, 45, 0.72), pale], 110) }, skin, kind, own.slice(14), mind(16, sleeper), nth(furs, n + 2)), 0, back);
      }
    }
    // Every edge has a hare on one side, so the outlines of the hares are all there is to draw.
    for (const [x, y, back] of outline) pen.at(x, y, 1, (p) => p.stroke(ink, Math.max(0.034, 1.3 / p.pixel), hare), 0, back);
    ctx.restore();
  },
};
