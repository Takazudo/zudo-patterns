import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wingSize', label: 'Wing Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'squadron', label: 'Squadron (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'pond', label: 'Pond Plants', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const lightness = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────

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

/** The palette's colour closest to a hue, at a given brightness */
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

// ── Drawing ─────────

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
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 110 ? 7 : 4), rim);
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

/** Pixels per short side. Things shrink more slowly than the slider grows, so faces stay readable. */
const unitOf = (short: number, granularity: number, smallest: number) => Math.max(short / (granularity > 1 ? granularity ** 0.64 : granularity), Math.min(short, smallest));

// ── Dragonflies: 1 long, they fly up (negative y) ─────────

type Dress = 'bands' | 'dots' | 'saddle' | 'plain';
type WingMark = 'clear' | 'band' | 'tips' | 'base' | 'spots';
interface Suit {
  body: string;
  band: string;
  eye: string;
  wing: string;
  mark: string;
  scarf: string;
  dress: Dress;
  wingMark: WingMark;
}
interface Flight {
  /** -1 to 1: leans to one side, so the wings on that side look shorter */
  bank?: number;
  /** -1 to 1: wings forward or back */
  beat?: number;
  scarf?: boolean;
  /** Sits down, so the legs show */
  sits?: boolean;
  /** Bend of the tail */
  curl?: number;
}

const FORE: readonly Dot[] = [[0, -0.018], [0.2, -0.062], [0.45, -0.082], [0.63, -0.064], [0.69, -0.002], [0.63, 0.058], [0.42, 0.09], [0.17, 0.074], [0, 0.024]];
const HIND: readonly Dot[] = [[0, -0.028], [0.18, -0.07], [0.43, -0.078], [0.58, -0.05], [0.63, 0.008], [0.56, 0.078], [0.35, 0.132], [0.14, 0.126], [0, 0.04]];

interface Wing {
  y: number;
  side: number;
  turn: number;
  long: number;
  hind: boolean;
}
const wingsOf = ({ bank = 0, beat = 0 }: Flight): Wing[] =>
  [true, false].flatMap((hind) => [-1, 1].map((side) => ({ y: hind ? -0.19 : -0.285, side, turn: (hind ? 0.3 : -0.2) - beat * (hind ? 0.1 : 0.2) + side * bank * 0.12, long: 1 - Math.max(0, side * bank) * 0.36, hind })));

/** Runs `draw` with the wing pointing along the positive x axis */
function onWing(ctx: Ctx, { y, side, turn, long }: Wing, draw: () => void) {
  ctx.save();
  ctx.translate(side * 0.045, y);
  ctx.scale(side * long, 1);
  ctx.rotate(turn);
  draw();
  ctx.restore();
}

const tailOf = (curl: number): Dot[] => [[0, -0.14], [0, 0.04], [curl * 0.04, 0.24], [curl * 0.13, 0.42], [curl * 0.2, 0.52]];
const TAIL = [0.052, 0.034, 0.031, 0.037, 0.026];

function drawDragonfly(pen: Pen, suit: Suit, flight: Flight) {
  const { ctx, look } = pen;
  const { body, band, eye, wing, mark, scarf, dress, wingMark } = suit;
  const { curl = 0, sits = false } = flight;
  const fine = pen.pixel > 95;
  if (sits) for (const s of [-1, 1]) for (const [y, ex, ey] of [[-0.34, 0.13, -0.47], [-0.27, 0.17, -0.3], [-0.2, 0.15, -0.08]]) pen.line(look.ink, 0.012, [s * 0.04, y], [s * ex * 0.75, (y + ey) / 2 - 0.02], [s * ex, ey]);
  for (const one of wingsOf(flight)) onWing(ctx, one, () => {
    const shape = blobOf(one.hind ? HIND : FORE);
    pen.form(withAlpha(wing, 0.82), shape, 0);
    pen.clip(shape, () => {
      if (wingMark === 'base') pen.form(withAlpha(mark, 0.8), blobOf([[-0.05, -0.1], [0.16, -0.08], [0.22, 0.03], [0.14, 0.14], [-0.05, 0.12]]), 0);
      if (wingMark === 'tips') pen.form(withAlpha(mark, 0.85), blobOf([[0.5, -0.13], [0.46, 0], [0.5, 0.15], [0.8, 0.12], [0.8, -0.12]]), 0);
      if (wingMark === 'band') pen.form(withAlpha(mark, 0.85), blobOf([[0.28, -0.13], [0.25, 0.02], [0.3, 0.17], [0.46, 0.16], [0.42, 0.01], [0.46, -0.13]]), 0);
      if (wingMark === 'spots') for (const [x, y, r] of [[0.15, 0.01, 0.042], [0.34, 0.015, 0.048], [0.53, 0.0, 0.042]]) pen.disc(withAlpha(mark, 0.85), x, y, r);
      const vein = withAlpha(look.ink, 0.5);
      pen.curve(vein, 0.009, [[0, 0], [0.26, -0.03], [0.67, -0.02]]);
      if (fine) {
        pen.curve(vein, 0.006, [[0, 0.01], [0.2, 0.036], [0.52, 0.046]]);
        pen.stroke(vein, 0.005, (c) => {
          for (const x of [0.12, 0.22, 0.32, 0.42, 0.52]) {
            c.moveTo(x, -0.09);
            c.lineTo(x + 0.012, -0.02);
            c.lineTo(x - 0.012, 0.035);
            c.lineTo(x + 0.008, 0.12);
          }
        });
      }
      pen.line(withAlpha(look.pale, 0.85), 0.012, [0.12, -0.036], [0.3, -0.05]);
    });
    pen.stroke(deep(look, wing, 0.72), pen.rim, shape);
    pen.line(look.ink, 0.024, [0.52, -0.066], [0.59, -0.054]);
  });
  const tail = limbOf(tailOf(curl), TAIL, 5);
  pen.form(body, tail);
  pen.clip(tail, () => {
    if (dress === 'bands' || dress === 'saddle') for (let k = 0; k < 7; k++) if (dress === 'bands' || k > 3) {
      const y = -0.04 + k * 0.083;
      pen.line(band, 0.034, [-0.1, y], [0.2, y + curl * 0.02]);
    }
    if (dress === 'dots') for (let k = 0; k < 7; k++) pen.disc(band, curl * 0.13 * (k / 6) ** 2, -0.04 + k * 0.083, 0.017);
    pen.curve(withAlpha(look.pale, 0.4), 0.009, tailOf(curl).map(([x, y]): Dot => [x - 0.015, y]));
  });
  for (const s of [-1, 1]) pen.line(look.ink, 0.013, tailOf(curl)[4], [curl * 0.22 + s * 0.02, 0.565]);
  pen.ball(body, 0, -0.245, 0.077, 0.125);
  for (const s of [-1, 1]) pen.curve(band, 0.02, [[s * 0.022, -0.34], [s * 0.038, -0.25], [s * 0.022, -0.155]]);
  if (flight.scarf) {
    pen.form(scarf, blobOf([[0.02, -0.36], [0.12, -0.32], [0.15, -0.2], [0.23, -0.12], [0.2, -0.07], [0.1, -0.15], [0.07, -0.27]]));
    pen.limb(scarf, [[-0.062, -0.35], [0, -0.335], [0.062, -0.35]], [0.022, 0.026, 0.022]);
  }
  pen.ball(body, 0, -0.42, 0.058, 0.05);
  for (const s of [-1, 1]) {
    pen.ball(eye, s * 0.056, -0.442, 0.057, 0.061, s * 0.4);
    pen.disc(light(look, eye, 0.75), s * 0.056 - 0.015, -0.466, 0.016, 0.012);
  }
}

/** The same outline on the water, in one tone */
function drawShadow(pen: Pen, flight: Flight, color: string) {
  const { ctx } = pen;
  ctx.beginPath();
  for (const one of wingsOf(flight)) onWing(ctx, one, () => traceSmooth(ctx, one.hind ? HIND : FORE));
  limbOf(tailOf(flight.curl ?? 0), TAIL, 4)(ctx);
  ballOf(0, -0.26, 0.08, 0.13)(ctx);
  ballOf(0, -0.435, 0.105, 0.06)(ctx);
  ctx.fillStyle = color;
  ctx.fill();
}

// ── Everyone else on the pond ─────────

interface Kit {
  look: Look;
  red: string;
  gold: string;
  green: string;
  leaf: string;
  leafDark: string;
  reed: string;
  wood: string;
  water: string;
  foam: string;
  shade: string;
}

/** A lily pad with a notch, radius 1 */
function drawPad(pen: Pen, { look, leaf, leafDark }: Kit, own: number) {
  const tone = own < 0.5 ? leaf : lerpColor(leaf, leafDark, 0.4);
  const pad = (r: number): Trace => (c) => {
    c.moveTo(0.05, 0);
    c.arc(0, 0, r, 0.16, TAU - 0.16);
    c.closePath();
  };
  pen.form(lerpColor(tone, leafDark, 0.55), pad(1));
  pen.form(tone, pad(0.93), 0);
  for (let k = 0; k < 9; k++) {
    const a = 0.5 + k * 0.66;
    pen.line(lerpColor(tone, leafDark, 0.55), 0.03, polar(0.12, a), polar(0.62, a), polar(0.84, a + 0.09));
    pen.line(lerpColor(tone, leafDark, 0.55), 0.022, polar(0.6, a), polar(0.82, a - 0.14));
  }
  if (own > 0.8) for (const [a, r] of [[1.2, 0.5], [2.6, 0.7], [4.4, 0.55]]) {
    pen.disc(light(look, tone, 0.75), ...polar(r, a), 0.075);
    pen.disc(look.pale, polar(r, a)[0] - 0.02, polar(r, a)[1] - 0.025, 0.028);
  }
}

/** A water lily from above and a little from the side, radius 1 */
function drawLily(pen: Pen, color: string, gold: string) {
  const { look } = pen;
  for (const [r, n, tone, start] of [[1, 8, color, 0], [0.72, 7, light(look, color, 0.4), 0.3], [0.45, 5, light(look, color, 0.7), 0.1]] as const) for (let k = 0; k < n; k++) {
    const a = start + (k / n) * TAU;
    pen.form(tone, blobOf([polar(0.05, a), polar(r * 0.62, a - 0.36), polar(r, a), polar(r * 0.62, a + 0.36)]));
  }
  pen.ball(gold, 0, 0, 0.17);
  for (let k = 0; k < 6; k++) pen.disc(deep(look, gold, 0.35), ...polar(0.1, k * 1.047), 0.025);
}

/** A frog from above, 1 wide, looks up. It has decided to be patient. */
function drawFrog(pen: Pen, { look, green, gold }: Kit) {
  const skin = lerpColor(gold, green, 0.3);
  const dark = deep(look, skin, 0.35);
  for (const s of [-1, 1]) {
    pen.form(skin, blobOf([[s * 0.16, 0.1], [s * 0.42, -0.06], [s * 0.55, 0.12], [s * 0.4, 0.36], [s * 0.18, 0.36]]));
    pen.limb(skin, [[s * 0.42, 0.24], [s * 0.3, 0.42], [s * 0.5, 0.52]], [0.05, 0.045, 0.035]);
    for (const a of [-0.5, 0, 0.5]) pen.limb(skin, [[s * 0.48, 0.51], [s * (0.48 + Math.cos(a) * 0.12), 0.51 + Math.sin(a) * 0.12]], [0.022, 0.026]);
    pen.limb(skin, [[s * 0.2, -0.16], [s * 0.4, -0.24], [s * 0.42, -0.42]], [0.06, 0.05, 0.036]);
    for (const a of [-2.2, -1.6, -1]) pen.limb(skin, [[s * 0.42, -0.42], [s * 0.42 + Math.cos(a) * 0.1, -0.42 + Math.sin(a) * 0.1]], [0.02, 0.026]);
  }
  pen.form(skin, blobOf([[0, -0.52], [0.17, -0.46], [0.27, -0.27], [0.26, 0.0], [0.22, 0.24], [0, 0.4], [-0.22, 0.24], [-0.26, 0.0], [-0.27, -0.27], [-0.17, -0.46]]));
  for (const s of [-1, 1]) pen.curve(light(look, skin, 0.5), 0.03, [[s * 0.15, -0.2], [s * 0.18, 0.04], [s * 0.1, 0.27]]);
  for (const [x, y, r] of [[0.05, 0.02, 0.045], [-0.07, 0.13, 0.05], [0.04, 0.23, 0.036], [-0.05, -0.08, 0.034]]) pen.disc(dark, x, y, r, r * 0.8);
  for (const s of [-1, 1]) {
    pen.ball(skin, s * 0.175, -0.36, 0.088);
    pen.disc(gold, s * 0.18, -0.375, 0.06);
    pen.disc(look.ink, s * 0.18, -0.375, 0.045, 0.016);
    pen.form(dark, (c) => {
      c.arc(s * 0.175, -0.355, 0.075, 0, Math.PI);
      c.closePath();
    }, 0);
    pen.disc(look.ink, s * 0.035, -0.485, 0.011);
  }
}

/** A paper boat, 1.4 long, heads up */
function drawBoat(pen: Pen, { look, red }: Kit, color: string) {
  const [paper, shade] = [lerpColor(look.pale, color, 0.12), lerpColor(look.pale, look.ink, 0.26)];
  const hull = polyOf([[0, -0.78], [0.33, -0.2], [0.33, 0.26], [0, 0.72], [-0.33, 0.26], [-0.33, -0.2]]);
  pen.form(paper, hull);
  pen.clip(hull, () => {
    pen.facet(shade, [0, -0.8], [0.4, -0.2], [0.4, 0.3], [0, 0.74], [0.16, 0.2], [0.16, -0.24]);
    pen.facet(lerpColor(shade, look.ink, 0.25), [0, -0.52], [0.16, -0.16], [0.16, 0.2], [0, 0.48], [-0.16, 0.2], [-0.16, -0.16]);
  });
  // The folded middle stands up like a tent
  pen.form(paper, polyOf([[-0.02, -0.4], [-0.02, 0.36], [-0.17, 0.0]]));
  pen.form(shade, polyOf([[-0.02, -0.4], [-0.02, 0.36], [0.13, 0.0]]));
  for (const y of [-0.12, 0.02, 0.16]) pen.line(lerpColor(color, paper, 0.35), 0.025, [-0.25, y], [-0.2, y + 0.02]);
  // A ladybird is the crew
  pen.ball(red, 0.02, 0.52, 0.09, 0.105);
  pen.disc(look.ink, 0.02, 0.43, 0.05, 0.035);
  pen.line(look.ink, 0.018, [0.02, 0.44], [0.02, 0.62]);
  for (const [x, y] of [[-0.03, 0.5], [0.07, 0.5], [-0.02, 0.57], [0.06, 0.57]]) pen.disc(look.ink, x, y, 0.016);
}

function drawStrider(pen: Pen, { look, foam, shade }: Kit) {
  for (const s of [-1, 1]) for (const [ky, ex, ey] of [[-0.22, 0.2, -0.42], [0.02, 0.62, -0.12], [0.1, 0.55, 0.46]]) {
    pen.disc(shade, s * ex, ey, 0.11, 0.075);
    pen.arc(foam, 0.022, s * ex, ey, 0.12, 0.3, 2.4);
    pen.line(look.ink, 0.034, [0, ky], [s * ex * 0.6, (ky + ey) / 2 - 0.07], [s * ex, ey]);
  }
  pen.form(lerpColor(look.ink, look.pale, 0.24), blobOf([[0, -0.36], [0.075, -0.16], [0.06, 0.16], [0, 0.36], [-0.06, 0.16], [-0.075, -0.16]]));
  pen.disc(look.pale, 0, 0.02, 0.022, 0.12);
}

type Scene = 'vee' | 'frog' | 'boat' | 'traffic' | 'reed' | 'tag' | 'hero' | 'lily' | 'cross' | 'line';

// scheme-mode: semantic — bodies and wings in all colours, the pond in its nearest hues
export const dragonflyPondPatrol: PatternGenerator = {
  name: 'dragonfly-pond-patrol',
  displayName: 'Dragonfly Pond Patrol',
  description:
    'Dragonflies patrol the pond like a small air force that has never been strict. They fly in crosses, land on a patient frog, check a paper boat, dry their wings on a reed, play tag, and one directs the water striders with two blades of grass.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wingSize = getParam(options, paramDefs, 'wingSize');
    const squadron = getParam(options, paramDefs, 'squadron');
    const pond = getParam(options, paramDefs, 'pond');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);
    const seen = (x: number, y: number, r: number) => Math.abs(x) < w + r && Math.abs(y) < h + r;

    const water = lerpColor(near(look, 195, level(0.42, 0.24)), near(look, 150, level(0.44, 0.26)), 0.5);
    const kit: Kit = {
      look,
      red: near(look, 4, 0.54),
      gold: near(look, 46, 0.78),
      green: near(look, 125, 0.56),
      leaf: lerpColor(near(look, 130, level(0.62, look.single ? 0.64 : 0.46)), near(look, 50, level(0.7, look.single ? 0.66 : 0.5)), 0.28),
      leafDark: near(look, 145, level(0.34, 0.26)),
      reed: lerpColor(near(look, 130, level(0.56, 0.5)), near(look, 50, 0.6), 0.4),
      wood: near(look, 24, 0.42),
      water,
      foam: lerpColor(water, pale, level(0.42, 0.32)),
      shade: withAlpha(ink, night ? 0.42 : 0.3),
    };

    // ── Water: dark patches of depth, then rings
    pen.flat(water, -w, -h, w * 2, h * 2);
    const depth = 0.56;
    for (let j = Math.floor(-h / depth) - 1; j <= h / depth + 1; j++) for (let i = Math.floor(-w / depth) - 1; i <= w / depth + 1; i++) {
      const own = rolls(place(1, i, j), 5);
      const [x, y] = [(i + own[0]) * depth, (j + own[1]) * depth];
      const r = 0.15 + own[2] * 0.14;
      pen.form(own[3] < 0.55 ? deep(look, water, level(0.2, 0.3)) : lerpColor(water, pale, level(0.1, 0.07)), blobOf([[x - r * 1.5, y + r * 0.1], [x - r * 0.5, y - r * 0.55], [x + r * 0.8, y - r * 0.4], [x + r * 1.5, y + r * 0.15], [x + r * 0.4, y + r * 0.6], [x - r * 0.7, y + r * 0.5]]), 0);
    }
    const ringStep = 0.3;
    for (let j = Math.floor(-h / ringStep) - 1; j <= h / ringStep + 1; j++) for (let i = Math.floor(-w / ringStep) - 1; i <= w / ringStep + 1; i++) {
      const own = rolls(place(2, i, j), 5);
      const [x, y, r] = [(i + own[0]) * ringStep, (j + own[1]) * ringStep, 0.025 + own[2] * 0.05];
      if (own[3] < 0.55) for (const k of [1, 1.7, 2.4]) pen.stroke(lerpColor(water, kit.foam, 1.15 - k * 0.28), 0.0045, ballOf(x, y, r * k, r * k * 0.86));
      else pen.curve(kit.foam, 0.0045, [[x - 0.06, y], [x - 0.02, y - 0.008], [x + 0.03, y + 0.005], [x + 0.07, y - 0.002]]);
    }

    // ── Lily pads in groups, reeds on their islands
    const S = 0.345 * (0.45 + wingSize * 0.55);
    const [stepX, stepY] = [S * 2.05, S * 1.72];
    const [shiftX, shiftY] = [scene[0] * stepX, scene[1] * stepY];
    const columns = range(Math.floor((-w - shiftX) / stepX) - 2, Math.ceil((w - shiftX) / stepX) + 1);
    const rowsAt = range(Math.floor((-h - shiftY) / stepY) - 2, Math.ceil((h - shiftY) / stepY) + 1);
    const spot = (col: number, row: number, own: readonly number[]): Dot => [(col + wrapIndex(row, 2) * 0.5 + (own[0] - 0.5) * 0.22) * stepX + shiftX, (row + (own[1] - 0.5) * 0.22) * stepY + shiftY];
    const pad = (x: number, y: number, r: number, turn: number, own: number) => {
      if (!seen(x, y, r * 1.3)) return;
      pen.at(x + r * 0.09, y + r * 0.13, r, (p) => p.disc(kit.shade, 0, 0, 1));
      pen.at(x, y, r, (p) => drawPad(p, kit, own), turn, false, Math.min(0.06, 0.0045 / r));
    };
    for (const row of rowsAt) for (const col of columns) {
      const own = rolls(place(3, col, row), 12);
      const [x, y] = spot(col + 0.5, row, own);
      if (own[2] > pond * 0.95) continue;
      const r = S * (0.26 + own[3] * 0.22);
      pad(x, y, r, own[4] * TAU, own[5]);
      if (own[6] < 0.75) pad(...polar(r * 1.65, own[7] * TAU, x, y), r * (0.4 + own[8] * 0.3), own[9] * TAU, own[10]);
      if (own[11] < 0.3 && seen(x, y, r)) pen.at(...polar(r * 0.95, own[7] * TAU + 2.4, x, y), r * 0.52, (p) => drawLily(p, light(look, near(look, 345, 0.62), 0.25), kit.gold), own[4], false, 0.035);
    }

    // ── The squadron
    const SCENES: readonly Scene[] = ['vee', 'frog', 'tag', 'boat', 'frog', 'traffic', 'vee', 'reed', 'cross', 'line', 'lily', 'hero'];
    const DRESSES: readonly Dress[] = ['bands', 'dots', 'saddle', 'plain'];
    const MARKS: readonly WingMark[] = ['clear', 'band', 'tips', 'base', 'spots'];
    const first = Math.floor(scene[2] * 12);
    const strong = brights.filter((color) => distinct(water, [toned(look, color, 0.6), water], 80) !== water);
    const paints = strong.length > 1 ? strong : brights;
    const suitOf = (i: number): Suit => {
      const paint = nth(paints, i + Math.floor(scene[3] * 8));
      const body = distinct(water, [toned(look, paint, 0.6), toned(look, paint, 0.74), light(look, paint, 0.6)], 80);
      const others = range(1, brights.length).map((k) => toned(look, nth(brights, i + k + Math.floor(scene[3] * 8)), 0.62));
      const wing = light(look, others[(i & 1) % others.length], 0.8);
      return {
        body,
        band: distinct(body, [deep(look, body, 0.75), ink, pale], 90),
        eye: distinct(body, [...others, deep(look, body, 0.5)], 95),
        wing,
        mark: distinct(wing, [...others, deep(look, wing, 0.55)], 100),
        scarf: distinct(body, [kit.red, kit.gold, pale], 95),
        dress: nth(DRESSES, i),
        wingMark: nth(MARKS, i * 2 + 1),
      };
    };
    /** Heads the way of the patrol. `lift` is the height above the water. */
    const fly = (x: number, y: number, size: number, turn: number, i: number, flight: Flight, lift = 0.17) => {
      if (!seen(x, y, size)) return;
      pen.at(x + size * lift * 0.7, y + size * lift, size * (1 - lift * 0.2), (p) => drawShadow(p, flight, kit.shade), turn);
      flyers.push(() => pen.at(x, y, size, (p) => drawDragonfly(p, suitOf(i), flight), turn, false, 0.0125));
    };
    const flyers: (() => void)[] = [];
    const trail = (points: readonly Dot[]) => {
      ctx.setLineDash([0.012, 0.018]);
      pen.curve(lerpColor(water, pale, 0.75), 0.0065, points);
      ctx.setLineDash([]);
    };
    const course = (x: number, y: number) => (scene[4] - 0.5) * 2.4 + Math.sin(x * 1.3 + scene[5] * 6) * 0.55 + Math.sin(y * 1.9 + scene[6] * 6) * 0.45;

    const drawScene = (kind: Scene, x: number, y: number, col: number, row: number, own: readonly number[]) => {
      const turn = course(x, y) + (own[2] - 0.5) * 0.5;
      const i = col * 3 + row * 5;
      const at = (dx: number, dy: number): Dot => [x + (dx * Math.cos(turn) - dy * Math.sin(turn)) * S, y + (dx * Math.sin(turn) + dy * Math.cos(turn)) * S];
      const bank = (own[3] - 0.5) * 1.5;
      const beat = own[4] * 2 - 1;
      const many = squadron > 0.25 + own[5] * 0.5;
      const fine = own[6] < 0.5;
      switch (kind) {
        case 'vee':
          for (const [dx, dy, k] of [[0, -0.42, 0], [-0.62, 0.2, 1], [0.62, 0.2, 2]]) if (k === 0 || many) {
            trail([at(dx, dy + 0.42), at(dx, dy + 0.66), at(dx * 1.03, dy + 0.95)]);
            // One of them looks the other way
            fly(...at(dx, dy), S * (k ? 0.7 : 0.8), turn + (k === 2 && fine ? 0.7 : 0), i + (k ? 1 : 0), { bank: bank * 0.4, beat, scarf: k === 0 }, 0.2);
          }
          break;
        case 'cross':
          fly(x - S * 0.24, y + S * 0.16, S * 0.86, turn + 0.85, i, { bank: 0.2, beat }, 0.12);
          if (many) fly(x + S * 0.3, y - S * 0.2, S * 0.82, turn - 0.75, i + 1, { bank: -0.2, beat: -beat, scarf: fine }, 0.3);
          break;
        case 'line':
          for (const k of [2, 1, 0]) if (k === 0 || many) fly(...at(Math.sin(k * 1.8 + own[7] * 6) * 0.16, (k - 1) * 0.66), S * 0.66, turn + Math.sin(k * 2 + own[8] * 6) * 0.25, i + 1, { bank: Math.sin(k * 2.2) * 0.6, beat: k - 1, scarf: k === 0 }, 0.16);
          break;
        case 'tag': {
          const loop = range(0, 14).map((k): Dot => {
            const a = 0.6 + k * 0.42;
            return at(Math.cos(a) * 0.62 + k * 0.012, Math.sin(a) * 0.46);
          });
          trail(loop);
          fly(...at(0.44, -0.42), S * 0.74, turn - 0.9, i, { bank: -0.8, beat, curl: 1, scarf: fine }, 0.22);
          if (many) fly(...at(-0.46, 0.34), S * 0.7, turn + 0.95, i + 2, { bank: 0.8, beat: -beat, curl: -1 }, 0.22);
          break;
        }
        case 'frog':
          pad(x, y, S * 0.7, own[7] * TAU, 0.2);
          pen.at(x + S * 0.03, y + S * 0.06, S * 0.92, (p) => {
            p.at(0.03, 0.05, 1, (q) => q.disc(kit.shade, 0, 0.05, 0.42, 0.44));
            drawFrog(p, kit);
          }, (own[2] - 0.5) * 0.9, false, 0.014);
          fly(x + S * 0.03, y + S * 0.17, S * 0.62, (own[2] - 0.5) * 0.9 + (fine ? 0.35 : -0.35), i, { beat, sits: true, scarf: true }, 0.04);
          break;
        case 'boat': {
          pen.at(x, y, S * 0.98, (p) => {
            for (const s of [-1, 1]) for (const k of [0, 1]) p.curve(kit.foam, 0.02, [[s * (0.34 + k * 0.12), -0.1 + k * 0.2], [s * (0.46 + k * 0.12), 0.4 + k * 0.16], [s * (0.68 + k * 0.12), 0.86 + k * 0.1]]);
            p.at(0.08, 0.1, 1, (q) => q.form(kit.shade, polyOf([[0, -0.78], [0.33, -0.2], [0.33, 0.26], [0, 0.72], [-0.33, 0.26], [-0.33, -0.2]]), 0));
            drawBoat(p, kit, nth(brights, i));
          }, turn, false, 0.013);
          fly(...at(0.04, -0.44), S * 0.62, turn + 2.7, i, { beat, sits: true }, 0.05);
          if (many) fly(...at(-0.7, 0.22), S * 0.62, turn + 0.9, i + 1, { bank, beat: -beat, scarf: fine }, 0.18);
          break;
        }
        case 'traffic': {
          // Water striders keep their lanes
          for (const [dx, dy, k] of [[-0.62, 0.62, 0], [-0.62, 0.08, 1], [0.66, -0.5, 2], [0.66, 0.05, 3], [0.66, 0.6, 4]]) if (k < 2 || many) pen.at(...at(dx, dy), S * 0.33, (p) => drawStrider(p, kit), turn + (dx > 0 ? Math.PI : 0), false, 0.02);
          pad(x, y - S * 0.06, S * 0.42, own[7] * TAU, 0.6);
          const angle = turn + 0.2;
          flyers.push(() => pen.at(x, y, S * 0.86, (p) => {
            for (const s of [-1, 1]) p.at(s * 0.13, -0.5, 1, (q) => {
              q.form(light(look, kit.reed, 0.35), blobOf([[-0.03, 0.04], [-0.045, -0.24], [0.02, -0.56], [0.05, -0.22], [0.025, 0.04]]));
              q.line(deep(look, kit.reed, 0.3), 0.01, [0, 0], [0.012, -0.44]);
            }, s > 0 ? 1.25 : -0.2);
          }, angle, false, 0.013));
          fly(x, y, S * 0.86, angle, i, { beat: 0.3, sits: true, scarf: true }, 0.04);
          break;
        }
        case 'reed': {
          const lean = (own[7] - 0.5) * 0.9;
          pen.at(x + S * 0.12, y + S * 0.14, S, (p) => p.limb(kit.shade, [[-lean * 0.4, 0.85], [0, 0], [lean * 0.5, -0.95]], [0.045, 0.035, 0.02], 0));
          pen.at(x, y, S, (p) => {
            for (const [dx, a, tone] of [[-0.2, -0.34, 0.25], [0.24, 0.3, 0], [0.04, -0.1, 0.4], [-0.08, 0.16, 0.1]]) p.form(deep(look, kit.reed, tone), blobOf([[dx - 0.04 - lean * 0.4, 0.88], [dx - 0.05 + a * 0.4, 0.1], [dx + a * 1.5, -0.95], [dx + 0.05 + a * 0.4, 0.12], [dx + 0.04 - lean * 0.4, 0.88]]));
            p.limb(kit.reed, [[-lean * 0.4, 0.88], [0, 0], [lean * 0.5, -0.8]], [0.028, 0.024, 0.02]);
            p.limb(kit.wood, [[lean * 0.44, -0.66], [lean * 0.58, -0.98]], [0.062, 0.058]);
            p.line(kit.reed, 0.02, [lean * 0.6, -1.03], [lean * 0.66, -1.14]);
          }, 0, false, 0.013);
          fly(x, y + S * 0.12, S * 0.82, lean * 0.7, i, { beat: 0.8, sits: true }, 0.06);
          flyers.push(() => {
            for (const [dx, dy] of [[-0.42, 0.1], [-0.3, 0.32], [0.34, 0.24], [0.46, 0.02], [0.16, 0.56]]) pen.at(x + dx * S, y + dy * S, S, (p) => p.form(light(look, water, 0.7), blobOf([[0, -0.055], [0.026, 0.005], [0, 0.034], [-0.026, 0.005]])), 0, false, 0.012);
          });
          break;
        }
        case 'lily':
          pad(x - S * 0.24, y + S * 0.2, S * 0.5, own[7] * TAU, own[8]);
          pen.at(x + S * 0.06, y + S * 0.08, S * 0.5, (p) => {
            p.disc(kit.shade, 0.1, 0.14, 0.95);
            drawLily(p, light(look, near(look, 345, 0.62), 0.2), kit.gold);
          }, own[8], false, 0.026);
          fly(x + S * 0.06, y - S * 0.06, S * 0.7, turn * 0.6, i, { beat, sits: true }, 0.05);
          break;
        default:
          trail([at(0, 0.6), at(0.05, 0.8), at(-0.04, 1.05)]);
          fly(x, y, S * 1.16, turn, i, { bank: bank * 0.6, beat, scarf: true, curl: bank * 0.4 }, 0.2);
      }
    };
    for (const row of rowsAt) for (const col of columns) {
      const own = rolls(place(4, col, row), 10);
      const [x, y] = spot(col, row, own);
      if (!seen(x, y, S * 1.5)) continue;
      drawScene(nth(SCENES, col * 5 + row * 7 + first), x, y, col, row, own);
      // Late ones fly alone through the gaps
      const late = rolls(place(5, col, row), 8);
      const [lx, ly] = spot(col + 0.5, row + 0.46, late);
      if (late[2] < squadron * 0.85) fly(lx, ly, S * (0.42 + late[3] * 0.12), course(lx, ly) + (late[4] - 0.5) * 1.6, col * 2 + row * 3 + 1, { bank: late[5] - 0.5, beat: late[6] * 2 - 1 }, 0.24);
    }
    for (const draw of flyers) draw();

    // ── Reeds stand in front
    for (const row of rowsAt) for (const col of columns) {
      const own = rolls(place(6, col, row), 6);
      if (own[2] > pond * 0.34) continue;
      const [x, y] = spot(col + 0.5, row + 0.5, own);
      if (!seen(x, y - S * 0.4, S)) continue;
      pen.at(x, y + S * 0.4, S * 0.92, (p) => {
        p.disc(kit.shade, 0.05, 0.02, 0.26, 0.09);
        for (let k = -3; k < 4; k++) {
          const high = 0.5 + 0.5 * frac(own[3] * 9 + k * 0.618);
          const lean = k * 0.13 + (own[4] - 0.5) * 0.3;
          p.form(k % 2 ? deep(look, kit.reed, 0.28) : kit.reed, blobOf([[k * 0.04 - 0.02, 0.03], [k * 0.06 + lean * 0.25 - 0.03, -high * 0.5], [lean, -high], [k * 0.06 + lean * 0.25 + 0.03, -high * 0.46], [k * 0.04 + 0.02, 0.03]]));
        }
      }, 0, false, 0.014);
    }
    ctx.restore();
  },
};
