import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'llamaSize', label: 'Llama Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weaving', label: 'Weaving (coarse to fine)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'luggage', label: 'Luggage', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

/** Where a leg or an arm bends: two bones of given length between two ends. `side` picks the way it bends. */
function joint(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1e-6;
  const reach = clamp(far, Math.abs(upper - lower) + 1e-3, upper + lower);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  const [ux, uy] = [(to[0] - from[0]) / far, (to[1] - from[1]) / far];
  return [from[0] + ux * along - uy * out, from[1] + uy * along + ux * out];
}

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
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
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

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  skirt: boolean;
  /** Which hair, 0 to 6; 6 is a beard */
  style: number;
  /** Stripes, dots or a plain top */
  cloth: number;
}

type Mood = 'smile' | 'open' | 'closed' | 'sour';

/** Head with its centre at the origin, 0.15 tall */
function drawHead(pen: Pen, { skin, hair, style }: Pick<Wear, 'skin' | 'hair' | 'style'>, face: number, mood: Mood = 'smile') {
  const { look, pixel } = pen;
  if (style === 2 || style === 5) {
    const drop = style === 2 ? 0.17 : 0.1;
    for (const side of [-1, 1]) pen.form(hair, (c) => {
      c.moveTo(side * 0.03, -0.06);
      c.lineTo(side * 0.074, -0.03);
      c.bezierCurveTo(side * 0.105, drop * 0.5, side * 0.075, drop * 0.8, side * 0.1, drop);
      c.quadraticCurveTo(side * 0.05, drop * 1.12, side * 0.034, drop * 0.72);
      c.closePath();
    });
  }
  if (style === 3) pen.ball(hair, -face * 0.045, -0.1, 0.038);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.066, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.07, 0.026);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 6) pen.form(hair, (c) => {
    c.moveTo(-0.066, 0);
    c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0);
    c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0);
  });
  else pen.form(hair, (c) => {
    c.moveTo(-0.07, 0.012 + face * 0.014);
    c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
    c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
    c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
  });
  if (pixel < 60) return;
  const fx = face * 0.02;
  const line = look.ink;
  for (const side of [-1, 1]) {
    if (mood === 'closed') pen.arc(line, 0.0075, fx + side * 0.025, 0.002, 0.011, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(line, fx + side * 0.024, 0.005, 0.0085, 0.0105);
    pen.disc(lerpColor(skin, near(look, 8, 0.6), 0.55), fx + side * 0.041, 0.026, 0.011, 0.008);
  }
  if (style === 6) return;
  if (mood === 'open') pen.disc(line, fx, 0.038, 0.013, 0.016);
  else if (mood === 'sour') pen.arc(line, 0.0075, fx, 0.05, 0.016, 1.2 * Math.PI, 1.8 * Math.PI);
  else pen.arc(line, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

// ── Woven cloth ─────────

/** Distance from the middle of a repeat, in stitches */
const fold = (i: number, repeat: number) => Math.abs(wrapIndex(i, repeat) - repeat / 2 + 0.5);

/** Each design gives the yarn, 0 to 3, for a column and a row of stitches. */
const DESIGNS: readonly ((c: number, r: number) => number)[] = [
  // Stepped diamonds, one in the other
  (c, r) => Math.floor((Math.floor(fold(c, 12)) + Math.floor(fold(r, 12))) / 2) % 4,
  // Small and large diamonds in turns
  (c, r) => {
    const d = Math.floor(fold(c, 10)) + Math.floor(fold(r, 10));
    return d < 2 ? 1 : d < 4 ? 0 : d < 5 ? 2 : d > 7 ? 3 : 0;
  },
  // Zigzag
  (c, r) => [0, 0, 1, 2, 2, 3][wrapIndex(r + Math.floor(fold(c, 10)), 6)],
  // Rows of triangles that stand on their heads and on their feet
  (c, r) => (Math.floor(fold(c, 10)) <= wrapIndex(r, 5) ? 1 + (Math.floor(r / 5) & 1) : wrapIndex(r, 10) < 5 ? 0 : 3),
  // Hourglasses
  (c, r) => (Math.floor(fold(c, 10)) < Math.floor(fold(r, 10)) ? 1 : Math.floor(fold(c, 10)) === Math.floor(fold(r, 10)) ? 2 : 0),
  // Stripes with a row of small diamonds
  (c, r) => {
    const row = wrapIndex(r, 9);
    if (row > 6) return row === 7 ? 2 : 3;
    return fold(c, 6) + Math.abs(row - 3) < 3 ? 1 : 0;
  },
  // Steps that climb to one side
  (c, r) => (wrapIndex(c, 8) < wrapIndex(r, 4) * 2 + 2 ? 1 : wrapIndex(r, 8) < 4 ? 0 : 2),
  // Lattice of diamonds with an eye
  (c, r) => {
    const d = fold(c, 8) + fold(r, 8);
    return d < 1.5 ? 2 : Math.abs(d - 4) < 0.6 ? 1 : d > 4 ? 3 : 0;
  },
  // Broken zigzag in both directions
  (c, r) => (wrapIndex(Math.floor(fold(r, 12)) + wrapIndex(c, 6), 6) < 3 ? 1 : wrapIndex(c, 12) < 6 ? 0 : 2),
  // Birds
  (c, r) => ('0000000000100000110001111100111110001010001000000000000000'.charAt(wrapIndex(c, 9) + wrapIndex(r, 7) * 9) === '1' ? 1 + (wrapIndex(Math.floor(c / 9), 2) as number) : wrapIndex(r, 7) === 6 ? 3 : 0),
  // Large triangle that hangs from the back
  (c, r) => [1, 0, 2, 0, 1, 3][Math.floor((Math.floor(fold(c, 22)) + r) / 2) % 6],
];

/** Rows of stitches: neighbours of the same yarn are drawn as one piece, as a shuttle would lay them. */
function drawWeave(pen: Pen, design: (c: number, r: number) => number, yarns: readonly string[], x: number, y: number, wide: number, tall: number, stitch: number) {
  const cols = Math.ceil(wide / stitch / 2);
  const rows = Math.ceil(tall / stitch);
  const { ctx } = pen;
  ctx.fillStyle = yarns[0];
  ctx.fillRect(x - wide / 2, y, wide, tall);
  for (let yarn = 1; yarn < 4; yarn++) {
    ctx.fillStyle = yarns[yarn];
    ctx.beginPath();
    for (let r = 0; r < rows; r++) for (let c = -cols; c < cols; c++) {
      if (design(c, r) !== yarn) continue;
      let run = 1;
      while (c + run < cols && design(c + run, r) === yarn) run++;
      ctx.rect(x + c * stitch, y + r * stitch, run * stitch, stitch * 1.02);
      c += run;
    }
    ctx.fill();
  }
  if (stitch * pen.pixel < 4.5) return;
  pen.stroke(withAlpha(pen.look.ink, 0.22), stitch * 0.1, (c) => {
    for (let r = 1; r < rows; r++) {
      c.moveTo(x - wide / 2, y + r * stitch);
      c.lineTo(x + wide / 2, y + r * stitch);
    }
  });
}

// ── Llamas, one unit from the hoofs to the tips of the ears, facing right ─────────

type Face = 'proud' | 'smug' | 'sleepy' | 'chews' | 'shocked' | 'tongue';
interface Llama {
  fur: string;
  face: string;
  /** Tuft on the head, 0 to 3 */
  tuft: number;
  mood: Face;
  yarns: readonly string[];
  design: number;
  stitch: number;
  bell: string;
}

/** Feet of the four legs, far ones first, in moments of a walk */
const STEPS: readonly (readonly [Dot, Dot, Dot, Dot])[] = [
  [[-0.3, 0], [0.26, -0.05], [-0.12, -0.02], [0.1, 0]],
  [[-0.18, -0.04], [0.14, 0], [-0.28, 0], [0.24, -0.02]],
  [[-0.26, 0], [0.18, 0], [-0.2, 0], [0.12, 0]],
  [[-0.14, 0], [0.12, -0.06], [-0.3, -0.03], [0.22, 0]],
];

function drawLlamaHead(pen: Pen, { fur, face, tuft, mood, yarns }: Llama) {
  const { look } = pen;
  const { ink, pale } = look;
  const woolly = light(look, fur, 0.25);
  const ear = (x: number, color: string, turn: number) => pen.at(x, -0.055, 1, (p) => {
    p.form(color, blobOf([[-0.022, 0.01], [-0.034, -0.06], [-0.004, -0.13], [0.024, -0.07], [0.024, 0.01]]));
    p.form(yarns[1], polyOf([[-0.014, -0.118], [0.01, -0.118], [0.0, -0.17]]), p.rim * 0.7);
  }, turn);
  ear(0.024, deep(look, fur, 0.24), 0.22);
  pen.form(fur, blobOf([[-0.08, 0.05], [-0.075, -0.045], [-0.01, -0.08], [0.06, -0.06], [0.135, -0.012], [0.165, 0.022], [0.15, 0.058], [0.05, 0.075], [-0.02, 0.09]]));
  pen.form(face, blobOf([[0.07, -0.03], [0.135, -0.008], [0.16, 0.024], [0.146, 0.052], [0.08, 0.064], [0.055, 0.02]]), 0);
  if (pen.pixel > 55) pen.curve(yarns[1], 0.012, [[0.093, -0.034], [0.103, 0.016], [0.09, 0.064]]);
  ear(-0.034, fur, -0.12);
  if (tuft === 0) pen.form(woolly, [ballOf(-0.018, -0.078, 0.036), ballOf(0.02, -0.074, 0.034), ballOf(0.046, -0.052, 0.026), ballOf(0.002, -0.052, 0.034)]);
  else if (tuft === 1) for (const k of [0, 1, 2, 3]) pen.form(woolly, limbOf([[-0.02 + k * 0.014, -0.08], [0.03 + k * 0.016, -0.075], [0.052 + k * 0.012, -0.032 + k * 0.004]], [0.018, 0.018, 0.008]));
  else if (tuft === 2) pen.form(woolly, [limbOf([[-0.01, -0.07], [0.0, -0.13], [0.03, -0.165]], [0.034, 0.026, 0.008]), limbOf([[0.01, -0.07], [0.04, -0.11], [0.075, -0.115]], [0.028, 0.02, 0.007])]);
  else pen.form(yarns[2], [ballOf(-0.004, -0.07, 0.062, 0.018, 0.12), (c) => {
    c.moveTo(-0.046, -0.07);
    c.bezierCurveTo(-0.045, -0.135, 0.045, -0.13, 0.042, -0.062);
    c.closePath();
  }]);
  if (pen.pixel < 55) {
    pen.disc(ink, 0.048, -0.012, 0.014);
    return;
  }
  // Heavy lids make the proud look
  if (mood === 'sleepy') pen.curve(ink, 0.009, [[0.022, -0.008], [0.048, 0.006], [0.074, -0.004]]);
  else {
    const wide = mood === 'shocked';
    pen.ball(pale, 0.048, -0.01, 0.025, wide ? 0.026 : 0.021, 0, 0.007);
    pen.disc(ink, wide ? 0.05 : 0.055, -0.006, 0.012, wide ? 0.012 : 0.014);
    if (!wide) pen.form(fur, (c) => {
      c.arc(0.048, -0.014, 0.027, Math.PI * 1.02, Math.PI * 1.98);
      c.closePath();
    }, 0);
    pen.line(ink, 0.008, [0.02, wide ? -0.044 : -0.018], [0.078, wide ? -0.036 : -0.012]);
  }
  pen.line(ink, 0.007, [0.146, 0.012], [0.154, 0.02]);
  if (mood === 'shocked') pen.disc(ink, 0.124, 0.046, 0.013, 0.015);
  else if (mood === 'tongue') {
    pen.curve(ink, 0.007, [[0.15, 0.036], [0.12, 0.05], [0.09, 0.04]]);
    pen.form(near(look, 350, 0.6), limbOf([[0.118, 0.05], [0.112, 0.082]], [0.012, 0.011]), 0.006);
  } else pen.curve(ink, 0.007, [[0.153, 0.036], [0.128, 0.046], [0.1, mood === 'smug' ? 0.026 : 0.04]]);
  if (mood === 'chews') {
    pen.curve(near(look, 110, 0.5), 0.009, [[0.14, 0.044], [0.19, 0.03], [0.22, 0.055]]);
    pen.curve(near(look, 110, 0.6), 0.009, [[0.14, 0.046], [0.18, 0.07], [0.2, 0.1]]);
  }
}

const BACK = -0.62;

function drawBlanket(pen: Pen, { yarns, design, stitch, bell }: Llama, sit: boolean) {
  const low = sit ? -0.285 : -0.3;
  const cloth: Trace = (c) => {
    c.moveTo(-0.215, BACK + 0.035);
    c.quadraticCurveTo(0, BACK - 0.035, 0.165, BACK + 0.03);
    c.lineTo(0.19, low + 0.01);
    c.quadraticCurveTo(-0.02, low + 0.05, -0.235, low);
    c.closePath();
  };
  // Tassels under the hem
  for (let k = 0; k < 9; k++) {
    const x = -0.215 + k * 0.05;
    pen.form(yarns[1 + (k % 3)], limbOf([[x, low + 0.02], [x - 0.004, low + 0.062]], [0.01, 0.016]), pen.rim * 0.7);
  }
  pen.form(yarns[0], cloth);
  pen.clip(cloth, () => {
    drawWeave(pen, DESIGNS[design], yarns, -0.02, BACK - 0.03, 0.5, low - BACK + 0.09, stitch);
    for (const [dy, k] of [[0, 3], [0.022, 1]]) pen.curve(yarns[k], 0.02, [[-0.25, low - dy - 0.004], [-0.02, low + 0.036 - dy], [0.22, low + 0.002 - dy]]);
  });
  pen.stroke(pen.look.ink, pen.rim * 0.8, cloth);
  pen.form(bell, [ballOf(0.225, -0.45, 0.026), polyOf([[0.195, -0.428], [0.225, -0.47], [0.255, -0.428]])], pen.rim * 0.8);
}

function drawLlama(pen: Pen, llama: Llama, step: number, sit: boolean, cargo: ((pen: Pen) => void) | null) {
  const { look } = pen;
  const { fur, yarns, mood } = llama;
  const far = deep(look, fur, 0.24);
  const hoof = deep(look, fur, 0.65);
  const drop = sit ? 0.2 : 0;
  if (!sit) {
    const feet = STEPS[step];
    const leg = (k: number, color: string) => {
      const [x, y] = feet[k];
      const hind = k % 2 === 0;
      const top: Dot = [(hind ? -0.2 : 0.13) + (k < 2 ? 0.045 : 0), -0.36];
      const knee = joint(top, [x, y - 0.03], 0.18, 0.18, hind ? 1 : -1);
      pen.form(color, limbOf([top, knee, [x, y - 0.03]], [0.075, 0.043, 0.03]));
      pen.form(hoof, limbOf([[x - 0.004, y - 0.022], [x + 0.03, y - 0.016]], [0.024, 0.017]));
    };
    leg(0, far);
    leg(1, far);
    pen.form(fur, blobOf([[-0.24, -0.6], [-0.33, -0.6], [-0.34, -0.5], [-0.29, -0.43], [-0.22, -0.5]]));
    leg(2, fur);
    leg(3, fur);
  } else pen.at(0, drop, 1, (p) => {
    for (const [x, color] of [[-0.12, far], [0.14, fur]] as const) p.form(color, limbOf([[x, -0.27], [x + 0.13, -0.235]], [0.05, 0.04]));
    p.form(fur, limbOf([[-0.26, -0.56], [-0.34, -0.5]], [0.045, 0.034]));
  });
  pen.at(0, drop, 1, (p) => {
    // Woolly body and neck
    const wool = [
      blobOf([[-0.29, -0.42], [-0.29, -0.56], [-0.2, -0.625], [0.02, -0.605], [0.17, -0.62], [0.235, -0.52], [0.2, -0.38], [0.06, -0.31], [-0.1, -0.3], [-0.24, -0.33]]),
      limbOf([[0.16, -0.5], [0.23, -0.68], [0.245, -0.86]], [0.105, 0.072, 0.058]),
      ...[-0.25, -0.15, -0.04, 0.07, 0.16].map((x, k) => ballOf(x, -0.345 + Math.abs(k - 2) * 0.012, 0.055, 0.045)),
    ];
    p.form(fur, wool);
    if (p.pixel > 110) for (const [x, y] of [[0.2, -0.62], [0.245, -0.7], [0.19, -0.74], [0.215, -0.55], [0.26, -0.79]]) p.arc(deep(look, fur, 0.3), 0.007, x, y, 0.018, 0.15 * Math.PI, 0.9 * Math.PI);
    drawBlanket(p, llama, sit);
    if (cargo) p.at(-0.03, BACK - 0.005, 1, cargo);
    // Collar with pompoms
    for (const t of [0, 1]) for (let k = 0; k < 4; k++) p.form(yarns[1 + ((k + t) % 3)], ballOf(0.155 + k * 0.042 + t * 0.012, -0.665 - t * 0.075 + Math.sin((k / 3) * Math.PI) * 0.024, 0.022), p.rim * 0.7);
    p.at(0.265, -0.885, 1, (head) => drawLlamaHead(head, llama), mood === 'proud' ? -0.16 : mood === 'shocked' ? -0.05 : 0.05);
  });
}

// ── Luggage on the back: it stands at (0, 0) and may be 0.45 tall ─────────

interface Bag {
  look: Look;
  wood: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  yarns: readonly string[];
}
type Load = (pen: Pen, bag: Bag) => void;

const ropes = (pen: Pen, wide: number, top: number) => {
  pen.line(pen.look.pale, 0.014, [-wide, 0.03], [wide * 0.4, top]);
  pen.line(pen.look.pale, 0.014, [wide, 0.03], [-wide * 0.4, top]);
};

function drawHen(pen: Pen, x: number, y: number, size: number, body: string, comb: string, beak: string) {
  pen.at(x, y, size, (p) => {
    p.form(body, blobOf([[-0.5, -0.65], [-0.2, -0.42], [0.1, -0.55], [0.18, -0.95], [0.42, -0.95], [0.48, -0.6], [0.4, -0.15], [0, 0], [-0.4, -0.2]]));
    p.form(comb, [ballOf(0.2, -1, 0.09), ballOf(0.32, -1.04, 0.09), ballOf(0.44, -0.72, 0.07)]);
    p.form(beak, polyOf([[0.44, -0.9], [0.66, -0.8], [0.44, -0.74]]));
    p.disc(p.look.ink, 0.33, -0.84, 0.05);
    p.arc(deep(p.look, body, 0.4), 0.05, 0, -0.35, 0.16, 0.1 * Math.PI, 0.9 * Math.PI);
  }, 0, false, 0.05);
}

const LOADS: readonly Load[] = [
  // Wardrobe with a sleeve in the door
  (p, { wood, look, gold, red }) => {
    p.box(wood, -0.12, -0.4, 0.24, 0.4, 0.008);
    p.box(deep(look, wood, 0.2), -0.145, -0.43, 0.29, 0.04, 0.012);
    p.form(deep(look, wood, 0.2), blobOf([[-0.08, -0.43], [0, -0.49], [0.08, -0.43]]));
    for (const s of [-1, 1]) p.box(light(look, wood, 0.25), s * 0.055 - 0.045, -0.36, 0.09, 0.31, [0.04, 0.04, 0, 0], p.rim * 0.7);
    for (const s of [-1, 1]) p.disc(gold, s * 0.014, -0.2, 0.009);
    p.form(red, limbOf([[0.0, -0.09], [0.03, -0.03], [0.02, 0.03]], [0.014, 0.022, 0.026]));
    ropes(p, 0.15, -0.4);
  },
  // Harp
  (p, { gold, look }) => {
    p.stroke(look.ink, 0.05, (c) => traceSmooth(c, [[-0.1, 0], [-0.13, -0.38], [-0.04, -0.42], [0.05, -0.34], [0.14, -0.38]], false));
    p.stroke(gold, 0.034, (c) => traceSmooth(c, [[-0.1, 0], [-0.13, -0.38], [-0.04, -0.42], [0.05, -0.34], [0.14, -0.38]], false));
    p.form(gold, limbOf([[-0.1, 0], [0.13, -0.36]], [0.032, 0.02]));
    for (let k = 0; k < 7; k++) {
      const t = 0.1 + k * 0.12;
      p.line(look.pale, 0.005, [mix(-0.1, 0.13, t), mix(0, -0.36, t)], [-0.1 + k * 0.03, -0.39 + Math.abs(k - 2) * 0.01]);
    }
    p.ball(gold, -0.13, -0.41, 0.026);
  },
  // Hens in a crate, and one on top
  (p, { wood, gold, red, look }) => {
    p.flat(deep(look, wood, 0.6), -0.17, -0.2, 0.34, 0.2, 0.01);
    drawHen(p, -0.07, -0.02, 0.13, look.pale, red, gold);
    drawHen(p, 0.09, -0.02, 0.13, light(look, wood, 0.3), red, gold);
    for (const y of [-0.2, -0.1, -0.02]) p.box(wood, -0.18, y - 0.012, 0.36, 0.028, 0.006);
    for (const x of [-0.17, -0.085, 0, 0.085, 0.17]) p.box(wood, x - 0.009, -0.2, 0.018, 0.2, 0.004, p.rim * 0.7);
    drawHen(p, 0.02, -0.21, 0.16, look.pale, red, gold);
  },
  // Suitcases
  (p, { red, gold, blue, wood, look }) => {
    const cases = [[red, 0.36, 0.13, 0], [blue, 0.3, 0.11, 0.012], [gold, 0.24, 0.1, -0.02]] as const;
    let y = 0;
    for (const [color, wide, tall, x] of cases) {
      y -= tall;
      p.box(color, x - wide / 2, y, wide, tall - 0.004, 0.016);
      for (const s of [-1, 1]) p.flat(deep(look, color, 0.42), x + s * wide * 0.3 - 0.012, y, 0.024, tall - 0.004);
      p.box(wood, x - 0.028, y + tall * 0.35, 0.056, 0.022, 0.008, p.rim * 0.7);
    }
    p.box(light(look, wood, 0.3), -0.09, y - 0.06, 0.13, 0.058, 0.01);
  },
  // Rolled carpets
  (p, { yarns, look }) => {
    for (const [x, y, k] of [[-0.09, -0.06, 0], [0.07, -0.06, 1], [-0.01, -0.165, 2]] as const) {
      const color = yarns[1 + k];
      p.ball(color, x, y, 0.074, 0.068);
      p.curve(light(look, color, 0.65), 0.012, Array.from({ length: 12 }, (_, i) => polar(0.056 - i * 0.0046, i * 0.75, x, y)));
    }
    ropes(p, 0.17, -0.22);
  },
  // Bath tub with a duck
  (p, { blue, gold, look }) => {
    p.form(light(look, blue, 0.75), (c) => {
      c.moveTo(-0.22, -0.2);
      c.lineTo(0.22, -0.2);
      c.bezierCurveTo(0.2, 0.02, -0.2, 0.02, -0.22, -0.2);
      c.closePath();
    });
    p.form(gold, [ballOf(0.03, -0.235, 0.05, 0.036), ballOf(0.07, -0.28, 0.03)]);
    p.disc(look.ink, 0.08, -0.285, 0.006);
    p.form(near(look, 25, 0.6), polyOf([[0.095, -0.288], [0.13, -0.276], [0.095, -0.266]]), 0.005);
    p.form(light(look, blue, 0.75), limbOf([[-0.24, -0.2], [0.24, -0.2]], [0.018, 0.018]));
    p.stroke(gold, 0.018, (c) => traceSmooth(c, [[-0.17, -0.21], [-0.17, -0.3], [-0.1, -0.3], [-0.1, -0.27]], false));
  },
  // A tree in a pot
  (p, { green, wood, red, look }) => {
    p.form(deep(look, wood, 0.2), limbOf([[0, -0.08], [0.01, -0.28]], [0.02, 0.014]));
    p.form(green, [ballOf(-0.07, -0.3, 0.072), ballOf(0.075, -0.31, 0.074), ballOf(0, -0.39, 0.085), ballOf(0, -0.3, 0.06)]);
    for (const [x, y] of [[-0.08, -0.31], [0.05, -0.36], [-0.01, -0.43], [0.09, -0.28], [0.0, -0.3]]) p.ball(red, x, y, 0.018, 0.018, 0, p.rim * 0.6);
    p.form(near(look, 18, 0.5), polyOf([[-0.1, -0.12], [0.1, -0.12], [0.07, 0], [-0.07, 0]]));
    p.form(near(look, 18, 0.56), boxOf(-0.115, -0.14, 0.23, 0.035, 0.008));
  },
  // Table with its legs in the air, and a chair in it
  (p, { wood, red, look }) => {
    p.box(red, -0.075, -0.3, 0.025, 0.28, 0.006);
    p.box(red, 0.06, -0.17, 0.02, 0.15, 0.006);
    p.box(red, -0.075, -0.18, 0.155, 0.028, 0.006);
    for (const y of [-0.28, -0.24]) p.box(red, -0.075, y, 0.03, 0.014, 0.004, p.rim * 0.6);
    for (const x of [-0.17, 0.15]) p.form(wood, polyOf([[x, 0], [x + 0.022, 0], [x + 0.016, -0.24], [x + 0.004, -0.24]]));
    p.box(wood, -0.22, -0.035, 0.44, 0.035, 0.008);
    p.flat(deep(look, wood, 0.4), -0.2, -0.014, 0.4, 0.01);
  },
  // Pots and pans
  (p, { gold, blue, look, red }) => {
    p.form(gold, [ballOf(-0.08, -0.08, 0.085, 0.08), boxOf(-0.14, -0.17, 0.12, 0.03, 0.01)]);
    p.form(blue, boxOf(0.02, -0.14, 0.17, 0.14, 0.02));
    p.form(blue, limbOf([[0.01, -0.15], [0.2, -0.15]], [0.013, 0.013]));
    p.ball(look.ink, 0.105, -0.17, 0.014);
    p.form(deep(look, blue, 0.6), [ballOf(-0.02, -0.26, 0.085, 0.082), limbOf([[-0.02, -0.33], [-0.05, -0.45]], [0.014, 0.014])]);
    p.disc(light(look, blue, 0.2), -0.02, -0.26, 0.062);
    p.form(red, limbOf([[0.14, -0.17], [0.17, -0.33]], [0.012, 0.01]));
    p.form(light(look, gold, 0.4), ballOf(0.175, -0.36, 0.028, 0.038, 0.2));
  },
  // Gramophone
  (p, { wood, gold, look, red }) => {
    p.box(wood, -0.12, -0.11, 0.24, 0.11, 0.012);
    p.ball(look.ink, 0, -0.125, 0.1, 0.016);
    p.form(gold, limbOf([[-0.07, -0.12], [-0.1, -0.2], [-0.05, -0.25]], [0.013, 0.015, 0.022]));
    p.form(gold, polyOf([[-0.07, -0.23], [0.06, -0.42], [0.14, -0.26], [-0.04, -0.22]]));
    p.form(red, ballOf(0.1, -0.34, 0.09, 0.038, 1.1));
  },
  // Sacks and a cello
  (p, { wood, gold, look, green }) => {
    p.form(near(look, 14, 0.42), [ballOf(0.02, -0.09, 0.09, 0.085), ballOf(0.035, -0.21, 0.062, 0.058)]);
    p.form(look.ink, limbOf([[0.035, -0.16], [0.07, -0.42]], [0.014, 0.011]));
    p.form(wood, ballOf(0.074, -0.44, 0.02));
    for (const x of [-0.005, 0.055]) p.curve(look.ink, 0.008, [[x, -0.13], [x + 0.012, -0.16], [x + 0.004, -0.19]]);
    for (const [x, color] of [[-0.13, light(look, gold, 0.4)], [0.16, light(look, green, 0.5)]] as const) {
      p.form(color, blobOf([[x - 0.06, -0.01], [x - 0.055, -0.1], [x, -0.13], [x + 0.055, -0.1], [x + 0.06, -0.01]]));
      p.form(color, polyOf([[x - 0.026, -0.17], [x + 0.026, -0.17], [x, -0.12]]));
    }
  },
  // Standing clock and a bird cage
  (p, { wood, gold, look, blue }) => {
    p.box(wood, -0.17, -0.42, 0.13, 0.42, 0.01);
    p.poly(wood, [[-0.185, -0.41], [-0.105, -0.49], [-0.025, -0.41]]);
    p.ball(look.pale, -0.105, -0.34, 0.048);
    p.line(look.ink, 0.009, [-0.105, -0.375], [-0.105, -0.34], [-0.08, -0.33]);
    p.box(look.ink, -0.14, -0.26, 0.07, 0.2, 0.006, 0);
    p.line(gold, 0.007, [-0.105, -0.26], [-0.09, -0.14]);
    p.disc(gold, -0.088, -0.13, 0.017);
    p.form(blue, [ballOf(0.08, -0.08, 0.035, 0.03), ballOf(0.1, -0.12, 0.022), polyOf([[0.05, -0.08], [0.0, -0.05], [0.06, -0.06]])]);
    for (const k of [-2, -1, 0, 1, 2]) p.curve(gold, 0.007, [[0.08 + k * 0.036, 0], [0.08 + k * 0.036, -0.14], [0.08, -0.24]]);
    for (const y of [-0.005, -0.13]) p.line(gold, 0.011, [0.005, y], [0.155, y]);
  },
];

// ── Guides in ponchos and felt hats, one unit tall ─────────

interface Guide {
  skin: string;
  hair: string;
  hat: string;
  low: string;
  yarns: readonly string[];
  design: number;
  skirt: boolean;
  braids: boolean;
}
type Job = 'walk' | 'pull' | 'flute' | 'point' | 'child' | 'stick' | 'eat' | 'wave';
const JOBS: readonly Job[] = ['walk', 'flute', 'child', 'stick', 'point', 'eat', 'wave', 'walk'];

function drawGuide(pen: Pen, guide: Guide, job: Job, stitch: number) {
  const { look } = pen;
  const { ink, pale } = look;
  const { skin, hair, hat, low, yarns, design, skirt, braids } = guide;
  const lean = job === 'pull' ? -0.36 : job === 'eat' ? 0 : 0.03;
  const feet: readonly [Dot, Dot] = job === 'pull' ? [[0.32, 0], [0.16, 0]] : job === 'eat' ? [[0.17, 0], [0.24, 0]] : [[-0.14, 0], [0.15, 0]];
  const seat = job === 'eat' ? 0.2 : 0;
  if (seat) pen.form(deep(look, pale, 0.4), blobOf([[-0.2, 0.01], [-0.17, -0.2], [0, -0.25], [0.12, -0.18], [0.15, 0.01]]));
  for (const k of [0, 1]) {
    const [x] = feet[k];
    const knee: Dot = seat ? [0.17 + k * 0.05, -0.27] : [x * 0.65 + 0.03, -0.22];
    pen.form(skirt ? skin : k ? low : deep(look, low, 0.25), limbOf([[0.01, -0.45 + seat], knee, [x, -0.04]], [0.06, 0.045, 0.03]));
    pen.form(ink, limbOf([[x - 0.01, -0.022], [x + 0.05, -0.016]], [0.024, 0.018]), pen.rim * 0.6, pale);
  }
  if (skirt && !seat) {
    pen.form(low, (c) => {
      c.moveTo(-0.09, -0.52);
      c.quadraticCurveTo(-0.21, -0.36, -0.22, -0.16);
      c.quadraticCurveTo(0, -0.1, 0.21, -0.16);
      c.quadraticCurveTo(0.17, -0.38, 0.09, -0.52);
      c.closePath();
    });
    pen.curve(yarns[1], 0.016, [[-0.215, -0.2], [0, -0.145], [0.205, -0.2]]);
  }
  pen.at(0, -0.45 + seat, 1, (p) => {
    const arm = (elbow: Dot, hand: Dot) => {
      p.form(yarns[3], limbOf([[0.03, -0.28], elbow, between(elbow, hand, 0.7)], [0.038, 0.034, 0.028]));
      p.form(skin, [limbOf([between(elbow, hand, 0.7), hand], [0.02, 0.02]), ballOf(hand[0], hand[1], 0.026)]);
    };
    if (job === 'child') {
      // A small child looks out of a cloth on the back
      p.form(skin, ballOf(-0.15, -0.31, 0.055));
      p.form(hair, (c) => {
        c.arc(-0.15, -0.325, 0.057, Math.PI * 0.95, Math.PI * 2.05);
        c.closePath();
      });
      if (p.pixel > 90) for (const x of [-0.17, -0.13]) p.disc(ink, x, -0.3, 0.007);
      p.form(yarns[2], blobOf([[-0.05, -0.28], [-0.2, -0.27], [-0.24, -0.14], [-0.14, -0.03], [-0.03, -0.08]]));
      p.curve(yarns[1], 0.014, [[-0.22, -0.2], [-0.13, -0.12], [-0.04, -0.13]]);
    }
    if (job === 'point') arm([0.16, -0.3], [0.31, -0.37]);
    if (job === 'wave') arm([0.15, -0.36], [0.17, -0.55]);
    if (job === 'pull') arm([0.12, -0.2], [0.27, -0.13]);
    const poncho: Trace = (c) => {
      c.moveTo(-0.05, -0.35);
      c.quadraticCurveTo(-0.14, -0.3, -0.19, 0.03);
      c.lineTo(0.0, 0.1);
      c.lineTo(0.19, 0.02);
      c.quadraticCurveTo(0.13, -0.3, 0.05, -0.35);
      c.closePath();
    };
    p.form(yarns[0], poncho);
    p.clip(poncho, () => drawWeave(p, DESIGNS[design], yarns, 0, -0.36, 0.44, 0.48, stitch));
    p.stroke(ink, p.rim * 0.8, poncho);
    p.form(yarns[1], polyOf([[-0.05, -0.35], [0.05, -0.35], [0.0, -0.27]]), p.rim * 0.6);
    p.at(0.01, -0.42, 1.18, (head) => {
      if (braids) for (const s of [-1, 1]) {
        head.form(hair, limbOf([[s * 0.05, 0.01], [s * 0.066, 0.09], [s * 0.06, 0.15]], [0.02, 0.018, 0.011]));
        head.disc(yarns[1], s * 0.06, 0.15, 0.012);
      }
      drawHead(head, { skin, hair, style: 0 }, 0.8, job === 'eat' ? 'closed' : job === 'pull' ? 'sour' : 'smile');
      head.form(hat, [ballOf(0, -0.045, 0.105, 0.02, -0.04), (c) => {
        c.moveTo(-0.06, -0.045);
        c.bezierCurveTo(-0.062, -0.14, 0.06, -0.145, 0.06, -0.05);
        c.closePath();
      }]);
      head.line(yarns[1], 0.014, [-0.056, -0.066], [0.057, -0.07]);
    });
    if (job === 'flute') {
      for (let k = 0; k < 5; k++) p.form(near(look, 40, 0.7), limbOf([[0.055 + k * 0.02, -0.37], [0.055 + k * 0.02, -0.27 + k * 0.012]], [0.009, 0.009]), p.rim * 0.5);
      arm([0.15, -0.2], [0.12, -0.3]);
    } else if (job === 'stick') {
      p.line(ink, 0.024, [0.2, -0.52], [0.27, 0.42]);
      p.line(near(look, 28, 0.5), 0.014, [0.2, -0.52], [0.27, 0.42]);
      arm([0.14, -0.18], [0.225, -0.22]);
    } else if (job === 'eat') {
      p.form(near(look, 45, 0.76), limbOf([[0.14, -0.33], [0.2, -0.3]], [0.024, 0.02]));
      arm([0.15, -0.18], [0.13, -0.3]);
    } else if (job === 'walk' || job === 'child') arm([0.13, -0.16], [0.21, -0.12]);
    else if (job === 'pull') arm([0.1, -0.16], [0.25, -0.1]);
  }, lean);
}

// ── Mountains and clouds ─────────

/** A steep peak whose sides carry the same steps and diamonds as the cloth */
function drawPeak(pen: Pen, x: number, foot: number, wide: number, tall: number, color: string, snow: string, own: readonly number[]) {
  const { look } = pen;
  const top: Dot = [x + (own[0] - 0.5) * wide * 0.2, foot - tall];
  const outline = polyOf([[x - wide / 2, foot], top, [x + wide / 2, foot]]);
  const shade = deep(look, color, 0.24);
  const lit = light(look, color, 0.18);
  pen.form(color, outline, 0);
  pen.clip(outline, () => {
    const kind = Math.floor(own[1] * 4);
    const row = tall / 9;
    const n = Math.max(3, Math.round(wide / row / 1.7));
    const cell = wide / n;
    for (let r = 2; r < 9; r++) {
      const y = foot - tall + r * row;
      const tone = r % 2 ? lit : shade;
      if ((r + kind) % 3 === 0) {
        pen.flat(tone, x - wide / 2, y + row * 0.3, wide, row * 0.34);
        continue;
      }
      pen.form(tone, (c) => {
        for (let i = -n; i <= n; i++) {
          const cx = x + (i + (r % 2) / 2) * cell;
          if (Math.abs(cx - x) > wide * 0.6) continue;
          if (kind % 2) {
            // A diamond with steps
            for (const [half, rise] of [[0.4, 0.17], [0.26, 0.33], [0.12, 0.5]]) c.rect(cx - half * cell, y + row * (0.5 - rise), half * cell * 2, rise * row * 2);
          } else {
            c.moveTo(cx - cell * 0.42, y + row * 0.92);
            c.lineTo(cx, y + row * 0.08);
            c.lineTo(cx + cell * 0.42, y + row * 0.92);
            c.closePath();
          }
        }
      }, 0);
    }
    // Shadow side with a jagged ridge
    pen.form(withAlpha(look.ink, look.night ? 0.3 : 0.2), polyOf([top, [top[0] + wide * 0.03, foot - tall * 0.72], [top[0] - wide * 0.03, foot - tall * 0.5], [top[0] + wide * 0.05, foot - tall * 0.24], [top[0], foot], [x + wide / 2, foot]]), 0);
    const cap = 0.24 + own[2] * 0.08;
    const at = (t: number, s: number): Dot => [top[0] + (s < 0 ? x - wide / 2 - top[0] : x + wide / 2 - top[0]) * t * Math.abs(s), foot - tall + tall * t];
    pen.facet(snow, [top[0], foot - tall - 0.02], at(cap, 1.1), at(cap * 0.72, 0.5), at(cap * 1.12, 0.25), at(cap * 0.75, 0), at(cap * 1.15, -0.35), at(cap * 0.74, -0.62), at(cap * 0.95, -1.1));
    pen.facet(lerpColor(snow, color, 0.3), top, at(cap, 1.1), at(cap * 0.72, 0.5), at(cap * 1.12, 0.25), [top[0] + wide * 0.02, foot - tall + tall * cap * 0.7]);
  });
  pen.line(deep(look, color, 0.6), 0.0045, [x - wide / 2, foot], top, [x + wide / 2, foot]);
}

// scheme-mode: semantic — mountains and yarns in all colours, wool between brown and the pale end
export const llamaBlanketCaravan: PatternGenerator = {
  name: 'llama-blanket-caravan',
  displayName: 'Llama Blanket Caravan',
  description:
    'Proud llamas cross steep mountains in long lines under woven blankets with stepped diamonds, triangles, bells and tassels. They carry a wardrobe, a harp, hens and a bath tub, guides in ponchos lead the way, clouds lie below, and one llama refuses to go on.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const llamaSize = getParam(options, paramDefs, 'llamaSize');
    const weaving = getParam(options, paramDefs, 'weaving');
    const luggage = getParam(options, paramDefs, 'luggage');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Animals shrink more slowly than the slider grows, so the weaving stays readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0045);

    const sky = near(look, 205, level(0.84, 0.2));
    const cloud = lerpColor(sky, pale, level(0.78, 0.3));
    pen.flat(sky, -w, -h, w * 2, h * 2);
    const bag = (yarns: readonly string[]): Bag => ({ look, yarns, wood: near(look, 26, 0.48), red: near(look, 4, 0.5), gold: near(look, 45, 0.74), blue: near(look, 212, 0.44), green: near(look, 140, 0.46) });
    const wools = [lerpColor(pale, near(look, 40, 0.8), 0.2), near(look, 24, level(0.36, 0.5)), lerpColor(pale, near(look, 30, 0.6), 0.55), near(look, 215, level(0.62, 0.68)), near(look, 12, level(0.5, 0.6))];
    const S = 0.375 * llamaSize;
    const band = 0.4 + 0.38 * llamaSize;
    const shift = (scene[0] - 0.5) * band * 0.4;
    const zig = 0.62 * (0.7 + 0.3 * llamaSize);
    const first = Math.floor((-h - shift) / band) - 1;
    const last = Math.ceil((h - shift) / band) + 1;
    for (let j = first; j <= last; j++) {
      const base = shift + (j + 0.18) * band;
      if (base - band > h || base + 0.45 < -h) continue;
      const way = wrapIndex(j + Math.floor(scene[1] * 2), 2) ? 1 : -1;
      // ── Peaks behind the path
      const step = 0.42;
      const slide = rolls(place(1, j), 4);
      for (const layer of [0, 1]) for (let i = Math.floor(-w / step - slide[0]) - 2; (i - 1) * step < w; i++) {
        const own = rolls(place(2, j, layer, i), 6);
        const x = (i + slide[0] + layer * 0.5 + (own[3] - 0.5) * 0.3) * step;
        const wide = (layer ? 0.5 : 0.66) + own[4] * 0.16;
        if (x + wide < -w || x - wide > w) continue;
        const tall = band * (layer ? 0.5 + own[5] * 0.16 : 0.72 + own[5] * 0.2);
        const hue = nth(brights, i + layer * 2 + j * 3 + scene[2] * 7);
        const color = layer ? toned(look, hue, level(0.6, 0.4)) : lerpColor(toned(look, hue, level(0.72, 0.32)), sky, 0.42);
        drawPeak(pen, x, base + 0.12, wide, tall, color, layer ? pale : lerpColor(pale, sky, 0.3), own);
      }
      // ── The path goes up and down in a zigzag
      const turnAt = (k: number): Dot => {
        const own = rolls(place(3, j, k), 2);
        return [(k + slide[1] + (own[0] - 0.5) * 0.3) * zig, base + (wrapIndex(k, 2) ? -1 : 1) * (0.05 + own[1] * 0.045)];
      };
      const k0 = Math.floor(-w / zig - slide[1]) - 2;
      const turns: Dot[] = [];
      for (let k = k0; (k - 2) * zig < w; k++) turns.push(turnAt(k));
      const ground = (x: number): readonly [number, number] => {
        const i = clamp(turns.findIndex(([tx]) => tx > x), 1, turns.length - 1);
        const [a, b] = [turns[i - 1], turns[i]];
        return [mix(a[1], b[1], (x - a[0]) / (b[0] - a[0])), Math.atan2(b[1] - a[1], b[0] - a[0])];
      };
      const hue = nth(brights, j + scene[3] * 7);
      const soil = toned(look, hue, level(0.46, 0.44));
      const face: Dot[] = [...turns, [turns[turns.length - 1][0], base + 0.32], [turns[0][0], base + 0.32]];
      pen.form(soil, polyOf(face));
      pen.clip(polyOf(face), () => {
        const cell = 0.115;
        const deepSoil = deep(look, soil, 0.26);
        const paleSoil = light(look, soil, 0.3);
        for (let i = Math.floor(-w / cell) - 1; i * cell < w; i++) {
          const x = (i + 0.5) * cell;
          const [y] = ground(x);
          pen.form(i % 2 ? deepSoil : paleSoil, (c) => {
            for (const [half, rise] of [[0.42, 0.14], [0.28, 0.28], [0.14, 0.42]]) c.rect(x - half * cell, y + 0.1 - rise * cell, half * cell * 2, rise * cell * 2);
          }, 0);
          pen.form(deepSoil, polyOf([[x - cell / 2, y + 0.25], [x, y + 0.17], [x + cell / 2, y + 0.25]]), 0);
        }
        pen.line(light(look, soil, 0.55), 0.034, ...turns);
      });
      pen.line(ink, 0.005, ...turns);
      // ── The caravan
      const gap = S * 0.84;
      const size = Math.floor(scene[4] * 40);
      interface Walker { x: number; y: number; tilt: number; kind: 'guide' | 'llama' | 'sit' | 'pull'; own: number[]; i: number }
      const line: Walker[] = [];
      for (let i = Math.floor(-w / gap) - 2; (i - 2) * gap < w; i++) {
        const own = rolls(place(4, j, i), 20);
        const x = (i + slide[2] + (own[0] - 0.5) * 0.12) * gap;
        const [y, tilt] = ground(x);
        const turn = wrapIndex(way * i + j * 3 + size, 9);
        line.push({ x, y, tilt, kind: turn === 0 || turn === 5 ? 'guide' : turn === 2 ? 'sit' : turn === 3 ? 'pull' : 'llama', own, i });
      }
      const yarnsOf = (own: readonly number[]) => {
        const a = pick(brights, own[1]);
        const one = toned(look, a, 0.46);
        const two = distinct(one, [toned(look, pick(brights, own[2]), 0.72), pale], 100);
        const three = distinct(one, [toned(look, pick(brights, own[3]), 0.56), ink, pale], 90);
        return [one, two, distinct(two, [three, ink], 80), distinct(one, [toned(look, pick(brights, own[4]), 0.27), ink, pale], 70)];
      };
      const stitch = 0.03 - weaving * 0.016;
      // Ropes hang from one to the next
      for (let k = 0; k + 1 < line.length; k++) {
        const [a, b] = way > 0 ? [line[k], line[k + 1]] : [line[k + 1], line[k]];
        const from: Dot = [a.x + way * S * 0.3, a.y - S * (a.kind === 'sit' ? 0.62 : a.kind === 'llama' ? 0.78 : 0.55)];
        const to: Dot = [b.x + way * S * (b.kind === 'pull' ? -0.24 : -0.16), b.y - S * (b.kind === 'pull' ? 0.55 : 0.6)];
        pen.curve(ink, 0.006, [from, [(from[0] + to[0]) / 2, Math.max(from[1], to[1]) + (b.kind === 'pull' ? 0 : 0.04)], to]);
      }
      const loads = Math.floor(scene[5] * LOADS.length);
      for (const { x, y, tilt, kind, own, i } of line) {
        if (x < -w - S * 0.6 || x > w + S * 0.6 || y - S * 1.3 > h || y < -h - 0.05) continue;
        const yarns = yarnsOf(own);
        const design = wrapIndex(i * 3 + j * 5 + Math.floor(scene[6] * 11), DESIGNS.length);
        pen.at(x, y + 0.006, S, (p) => {
          if (kind === 'guide' || kind === 'pull') {
            const skin = pick(look.skins, own[5]);
            const hat = distinct(skin, [toned(look, pick(brights, own[6]), 0.36), ink], 90);
            const job = kind === 'pull' ? 'pull' : nth(JOBS, i + j * 3 + own[7] * 2);
            p.at(0, 0, 0.92, (q) => drawGuide(q, { skin, hair: pick(look.hairs, own[8]), hat, low: distinct(yarns[0], [toned(look, pick(brights, own[9]), 0.34), ink], 60), yarns, design, skirt: own[10] < 0.5, braids: own[10] < 0.66 }, job, stitch), 0, kind === 'pull');
            return;
          }
          const fur = nth(wools, i * 2 + j + own[11] * 2);
          const llama: Llama = {
            fur,
            face: distinct(fur, [light(look, fur, 0.55), deep(look, fur, 0.45)], 40),
            tuft: Math.floor(own[12] * 4),
            mood: kind === 'sit' ? 'proud' : pick(['proud', 'smug', 'chews', 'proud', 'sleepy', 'tongue', 'shocked'] as const, own[13]),
            yarns,
            design,
            stitch,
            bell: near(look, 46, 0.76),
          };
          const loaded = own[14] < luggage;
          drawLlama(p, llama, Math.floor(own[15] * 4), kind === 'sit', loaded ? (q) => nth(LOADS, i * 5 + j * 3 + loads)(q, bag(yarns)) : null);
        }, kind === 'guide' || kind === 'pull' ? 0 : tilt * 0.8, way < 0, 0.012);
      }
      // ── Clouds lie below the path
      for (const [layer, dy] of [[0, 0.2], [1, 0.27]]) {
        const puff = 0.2;
        const tone = layer ? cloud : lerpColor(cloud, sky, 0.45);
        const puffs: Trace[] = [];
        for (let i = Math.floor(-w / puff) - 2; (i - 1) * puff < w; i++) {
          const own = rolls(place(5, j, layer, i), 4);
          const x = (i + own[0]) * puff;
          const r = 0.06 + own[1] * 0.075;
          puffs.push(ballOf(x, base + dy * (0.8 + 0.2 * llamaSize) + own[2] * 0.04, r * 1.25, r));
        }
        const under = puffs.flatMap((_, i): Trace[] => {
          const k = Math.floor(-w / puff) - 2 + i;
          const x = (k + slide[3]) * puff;
          return [ballOf(x, base + dy + 0.13 + 0.025 * Math.sin(k * 2.1), puff * 0.72, 0.055), ballOf(x + puff * 0.5, base + dy + 0.03 + 0.02 * Math.sin(k * 1.3), puff * 0.75, 0.085)];
        });
        pen.form(tone, [...puffs, ...under], 0);
        pen.flat(tone, -w, base + dy + 0.03, w * 2, 0.1);
        if (layer && unit > 200) for (let i = Math.floor(-w / 0.34) - 1; i * 0.34 < w; i++) {
          const own = rolls(place(6, j, i), 3);
          const [x, y] = [(i + own[0]) * 0.34, base + dy + 0.02 + own[1] * 0.05];
          pen.curve(lerpColor(cloud, sky, 0.55), 0.006, Array.from({ length: 9 }, (_, k) => polar(0.05 - k * 0.005, Math.PI + k * 0.7, x, y)));
        }
      }
    }
    ctx.restore();
  },
};
