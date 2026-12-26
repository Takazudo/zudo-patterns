import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'heronSize', label: 'Heron Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'interlace', label: 'Interlace (loose to braided)', min: 0.5, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'marsh', label: 'Marsh (bare to overgrown)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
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
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, blobOf(points), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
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
}

/** Pixels per short side. Things shrink more slowly than the slider grows, so faces stay readable. */
const unitOf = (short: number, granularity: number, smallest: number) => Math.max(short / (granularity > 1 ? granularity ** 0.64 : granularity), Math.min(short, smallest));

// ── The braid ─────────

const STEP = 0.122;
const LEVELS = 3;
const LEVEL = 0.09;
const FOOT = -0.33;
const HALF = 0.0225;

interface Dress {
  neck: string;
  mark: string;
  body: string;
  wing: string;
  crest: string;
  beak: string;
  design: number;
}

/**
 * Columns at every level. Neighbours change places at even columns on even levels and at odd columns on
 * odd levels. The strand that goes right passes over at even columns and under at odd ones: that rule
 * alone makes every neck go over and under in turn, whatever crossings are left out.
 */
function braidOf(from: number, to: number, crosses: (column: number, level: number) => boolean): Map<number, number[]> {
  const ways = new Map(range(from, to).map((i): [number, number[]] => [i, [i]]));
  const at = new Map(range(from, to).map((i): [number, number] => [i, i]));
  for (let level = 0; level < LEVELS; level++) for (let column = from; column < to; column++) {
    if (wrapIndex(column + level, 2) || !crosses(column, level)) continue;
    const [a, b] = [at.get(column)!, at.get(column + 1)!];
    at.set(column, b).set(column + 1, a);
    ways.get(a)![level + 1] = column + 1;
    ways.get(b)![level + 1] = column;
  }
  for (const way of ways.values()) for (let level = 1; level <= LEVELS; level++) way[level] ??= way[level - 1];
  return ways;
}

/** One piece of a neck: an outline on both sides, no line at the ends */
function drawPiece(pen: Pen, spots: readonly [number, number, number][], dress: Dress, start: number) {
  const { look } = pen;
  const last = spots.length - 1;
  const side = (i: number, v: number, extra = 0): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const off = v * spots[i][2] + Math.sign(v) * extra;
    return [spots[i][0] - ((b[1] - a[1]) / far) * off, spots[i][1] + ((b[0] - a[0]) / far) * off];
  };
  const strip = (one: number, two: number, extra = 0) => {
    // The outline is a little shorter than the colour, so that two pieces join without a line
    const along = extra ? range(1, last - 1) : range(0, last);
    return polyOf([...along.map((i) => side(i, one, extra)), ...along.reverse().map((i) => side(i, two, extra))]);
  };
  const rim = Math.max(0.0042, 1.3 / pen.pixel);
  pen.form(deep(look, dress.neck, 0.82), strip(1, -1, rim), 0);
  pen.form(dress.neck, strip(1, -1), 0);
  pen.form(deep(look, dress.neck, 0.2), strip(-0.5, -1), 0);
  if (dress.design === 0) for (let i = 1; i < last; i += 2) {
    pen.line(dress.mark, HALF * 0.36, side(i, 0.32), side(i + 1, 0.2));
    pen.line(dress.mark, HALF * 0.3, side(i, -0.3), side(i + 1, -0.42));
  } else if (dress.design === 1) pen.line(dress.mark, HALF * 0.42, ...range(0, last).map((i) => side(i, 0.12)));
  else if (dress.design === 2) for (let i = 0; i < last; i++) {
    if ((i + start) % 2) pen.disc(dress.mark, ...side(i, 0.1), HALF * 0.34);
  } else if (dress.design === 3) for (let i = 1; i < last; i += 2) pen.line(dress.mark, HALF * 0.4, side(i, 0.8), side(i + 1, 0), side(i, -0.8));
}

// ── Herons ─────────

/** The body with its legs, 1 long. The neck starts at (0, 0), the bird looks to the right, water is at y = `water`. */
function drawBody(pen: Pen, { body, wing }: Dress, leg: string, water: number, own: number) {
  const { look } = pen;
  const legs = (x: number, up: boolean) => {
    if (up) pen.line(leg, 0.05, [x, 0.36], [x + 0.2, water * 0.62], [x - 0.12, water * 0.72]);
    else pen.line(leg, 0.05, [x, 0.34], [x + 0.03, water * 0.66], [x + 0.01, water]);
    if (!up) {
      pen.disc(leg, x + 0.03, water * 0.66, 0.042);
      pen.line(leg, 0.04, [x - 0.12, water + 0.03], [x + 0.01, water], [x + 0.17, water + 0.03]);
    }
  };
  legs(-0.52, own < 0.35);
  legs(-0.34, false);
  // Tail and body
  pen.form(deep(look, body, 0.3), blobOf([[-0.75, 0.12], [-1.18, 0.34], [-1.12, 0.46], [-0.7, 0.42]]));
  const shape = blobOf([[0.12, -0.02], [0.15, 0.14], [0.02, 0.34], [-0.3, 0.46], [-0.72, 0.42], [-0.98, 0.28], [-0.74, 0.04], [-0.36, -0.12], [-0.05, -0.12]]);
  pen.form(body, shape);
  // Wing in three rows of feathers
  const rows = [[-0.42, 0.29, 7, deep(look, wing, 0.34)], [-0.3, 0.2, 6, wing], [-0.2, 0.1, 5, light(look, wing, 0.3)]] as const;
  if (pen.pixel < 24) {
    pen.blob(wing, [[-0.2, -0.04], [-0.05, 0.12], [-0.4, 0.34], [-0.86, 0.32], [-0.6, 0.06]]);
    pen.line(deep(look, wing, 0.4), 0.05, [-0.24, 0.12], [-0.72, 0.26]);
  } else for (const [x, y, count, color] of rows) for (let k = count - 1; k >= 0; k--) {
    const [fx, fy] = [x + 0.17 - k * 0.092, y - 0.02 - k * 0.018];
    pen.form(color, blobOf([[fx + 0.06, fy - 0.07], [fx - 0.02, fy + 0.055], [fx - 0.22, fy + 0.1], [fx - 0.17, fy - 0.02]]), pen.rim * 0.7);
  }
}

/** Long plumes hang over the place where the neck leaves the body. */
function drawPlumes(pen: Pen, { neck, mark }: Dress) {
  const breast: Trace = (c) => {
    c.moveTo(-0.21, -0.06);
    c.bezierCurveTo(-0.24, 0.14, -0.16, 0.36, 0.05, 0.6);
    c.bezierCurveTo(0.17, 0.36, 0.25, 0.14, 0.21, -0.06);
  };
  pen.stroke(deep(pen.look, neck, 0.82), 0.05, breast);
  pen.form(neck, breast, 0);
  if (pen.pixel > 24) for (const x of [-1, -0.33, 0.33, 1]) pen.curve(mark, 0.02, [[x * 0.13, 0.0], [x * 0.14, 0.16], [0.03 + x * 0.05, 0.4 - Math.abs(x) * 0.06]]);
}

type Catch = 'fish' | 'reed' | 'case' | 'flower' | 'none' | 'talk';

/** The head at the end of the neck, about 1 from crest to brow, the bird looks to the right */
function drawHead(pen: Pen, { neck, mark, crest, beak }: Dress, hold: Catch, own: number) {
  const { look } = pen;
  for (const [y, long] of [[0.02, 1.15], [0.12, 0.85]]) pen.form(crest, limbOf([[-0.12, -0.2 + y], [-0.6, -0.24 + y], [-0.4 - long, -0.02 + y * 2]], [0.1, 0.075, 0.012]), pen.rim * 0.7);
  const open = hold === 'talk' ? 0.13 : 0;
  pen.at(0.4, -0.14, 1, (p) => p.poly(deep(look, beak, 0.22), [[-0.06, -0.02], [1.45, 0.05], [-0.06, 0.15]]), open);
  pen.at(0.4, -0.16, 1, (p) => p.poly(beak, [[-0.06, -0.15], [0.5, -0.09], [1.55, 0.04], [-0.06, 0.06]]), -open);
  pen.form(neck, blobOf([[-0.34, 0.24], [-0.4, -0.1], [-0.2, -0.36], [0.16, -0.38], [0.46, -0.24], [0.44, -0.02], [0.14, 0.12], [0.1, 0.3]]));
  pen.form(crest, blobOf([[-0.36, -0.12], [-0.18, -0.36], [0.16, -0.39], [0.4, -0.28], [0.1, -0.24], [-0.14, -0.14]]), 0);
  pen.ball(near(look, 48, 0.8), 0.2, -0.16, 0.105, 0.1, 0, 0.035);
  pen.disc(look.ink, 0.225, -0.155, 0.052);
  if (own < 0.3) pen.form(neck, blobOf([[0.07, -0.18], [0.1, -0.3], [0.3, -0.3], [0.33, -0.18]]), 0);
  pen.line(mark, 0.04, [0.34, -0.1], [0.5, -0.09]);
  if (hold === 'none' || hold === 'talk') return;
  pen.at(1.5, -0.1, 1, (p) => {
    if (hold === 'fish') {
      const skin = near(look, 200, 0.66);
      p.at(0, 0.34, 1, (f) => {
        f.poly(deep(look, skin, 0.25), [[-0.06, 0.36], [-0.22, 0.66], [0.02, 0.56], [0.22, 0.68], [0.08, 0.36]]);
        f.blob(skin, [[0, -0.44], [0.17, -0.18], [0.16, 0.16], [0, 0.44], [-0.16, 0.16], [-0.17, -0.18]]);
        f.disc(look.pale, 0.07, -0.24, 0.05);
        f.disc(look.ink, 0.075, -0.24, 0.026);
        for (const y of [0.0, 0.14]) f.arc(deep(look, skin, 0.4), 0.03, 0, y, 0.08, 0.1, 3);
      }, (own - 0.5) * 0.8);
      p.line(beak, 0.09, [-0.26, 0.0], [0.05, 0.05]);
    } else if (hold === 'reed') {
      const green = near(look, 110, 0.5);
      p.curve(green, 0.08, [[-0.34, 0.86], [-0.06, 0.1], [0.08, -0.66]]);
      p.limb(near(look, 28, 0.36), [[0.06, -0.56], [0.13, -1.0]], [0.095, 0.085]);
      p.line(green, 0.05, [0.14, -1.05], [0.18, -1.3]);
      p.line(beak, 0.09, [-0.26, 0.0], [0.05, 0.05]);
    } else if (hold === 'flower') {
      const petal = near(look, 350, 0.72);
      p.curve(near(look, 110, 0.5), 0.07, [[0, 0], [0.12, 0.34], [0.04, 0.7]]);
      for (const a of [-2.5, -0.64, -2.05, -1.1, -1.57]) p.form(petal, blobOf([[0, 0.04], polar(0.26, a - 0.34, 0, 0.04), polar(0.44, a, 0, 0.04), polar(0.26, a + 0.34, 0, 0.04)]), 0.03);
    } else {
      // Somebody will look for this: a spectacle case, open, with the spectacles
      const shell = near(look, 5, 0.46);
      p.at(0.0, 0.24, 1, (f) => {
        f.box(shell, -0.52, -0.38, 1.04, 0.32, [0.16, 0.16, 0.04, 0.04]);
        f.box(light(look, shell, 0.5), -0.44, -0.3, 0.88, 0.2, 0.08, 0);
        f.box(shell, -0.52, 0.02, 1.04, 0.3, [0.04, 0.04, 0.16, 0.16]);
        for (const s of [-1, 1]) f.ball(light(look, near(look, 200, 0.8), 0.5), s * 0.22, -0.04, 0.16, 0.14, 0, 0.055);
        f.line(look.ink, 0.05, [-0.07, -0.06], [0.07, -0.06]);
      }, -0.12);
    }
  });
}

// ── The marsh ─────────

/** A chick in a nest, 1 high */
function drawChick(pen: Pen, fluff: string, twig: string, count: number) {
  const { look } = pen;
  for (let k = 0; k < count; k++) pen.at((k - (count - 1) / 2) * 0.62, k % 2 ? 0.06 : 0, 1, (p) => {
    const beak = near(look, 45, 0.7);
    for (let i = 0; i < 5; i++) p.line(deep(look, fluff, 0.2), 0.045, [-0.14 + i * 0.07, -0.86], [-0.24 + i * 0.12, -1.06 - (i % 2) * 0.05]);
    p.blob(fluff, [[-0.26, -0.1], [-0.3, -0.42], [-0.24, -0.76], [0, -0.9], [0.24, -0.76], [0.3, -0.42], [0.26, -0.1]]);
    if (k % 2) p.poly(beak, [[-0.1, -0.56], [0.1, -0.56], [0, -0.36]]);
    else {
      p.poly(beak, [[-0.17, -0.54], [0, -0.72], [0.17, -0.54], [0, -0.3]]);
      p.poly(near(look, 5, 0.52), [[-0.1, -0.53], [0, -0.62], [0.1, -0.53], [0, -0.4]], 0);
    }
    for (const s of [-1, 1]) {
      p.disc(look.pale, s * 0.16, -0.66, 0.08);
      p.disc(look.ink, s * 0.15, -0.66, 0.048);
    }
  });
  const wide = 0.42 + count * 0.3;
  pen.form(deep(look, twig, 0.3), blobOf([[-wide, -0.2], [0, -0.12], [wide, -0.2], [wide * 0.8, 0.1], [0, 0.18], [-wide * 0.8, 0.1]]));
  for (let i = 0; i < 13; i++) {
    const t = -1 + i / 6;
    pen.line(i % 2 ? twig : light(look, twig, 0.3), 0.055, [t * wide * 0.96 - 0.14, -0.14 + 0.2 * frac(i * 0.618)], [t * wide * 0.86 + 0.16, 0.06 - 0.18 * frac(i * 0.7549)]);
  }
}

/** A frog on a lily leaf with a leg ring as a crown, 1 wide */
function drawKing(pen: Pen, skin: string, leaf: string) {
  const { look } = pen;
  const gold = near(look, 47, 0.74);
  pen.form(leaf, blobOf([[-0.78, 0.1], [-0.4, -0.08], [0.3, -0.1], [0.78, 0.06], [0.5, 0.24], [-0.36, 0.26]]));
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.14, 0.08], [s * 0.18, -0.24], [s * 0.4, -0.24], [s * 0.46, 0.0], [s * 0.56, 0.1]]);
    pen.limb(skin, [[s * 0.16, -0.26], [s * 0.2, -0.06], [s * 0.14, 0.1]], [0.055, 0.045, 0.055]);
  }
  pen.blob(light(look, skin, 0.5), [[-0.18, 0.06], [-0.2, -0.3], [0.2, -0.3], [0.18, 0.06]]);
  pen.form(skin, [ballOf(-0.17, -0.62, 0.105), ballOf(0.17, -0.62, 0.105), blobOf([[-0.36, -0.4], [-0.24, -0.6], [0.24, -0.6], [0.36, -0.4], [0.2, -0.24], [-0.2, -0.24]])]);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.17, -0.63, 0.072);
    pen.disc(look.ink, s * 0.17, -0.625, 0.04);
  }
  pen.curve(look.ink, 0.028, [[-0.23, -0.41], [0, -0.34], [0.23, -0.41]]);
  // The ring
  pen.poly(gold, [[-0.13, -0.68], [-0.15, -0.9], [0.15, -0.9], [0.13, -0.68]]);
  pen.ball(deep(look, gold, 0.5), 0, -0.9, 0.15, 0.045);
  for (const x of [-0.08, 0, 0.08]) pen.disc(near(look, 5, 0.5), x, -0.77, 0.024);
}

// scheme-mode: semantic — necks and wings in colours of the palette, water and reeds in its nearest hues
export const interlaceHeronMarsh: PatternGenerator = {
  name: 'interlace-heron-marsh',
  displayName: 'Interlaced Heron Marsh',
  description:
    'Herons stand so close in the marsh that their necks have become a braid. They cross over and under, each can be followed from the body to the beak, and the beaks hold fish, reeds and one spectacle case. Chicks look out below, and a frog wears a leg ring as a crown.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const heronSize = getParam(options, paramDefs, 'heronSize');
    const interlace = getParam(options, paramDefs, 'interlace');
    const marsh = getParam(options, paramDefs, 'marsh');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { brights, pale, night, ink } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90) * heronSize;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.003);

    const water = lerpColor(lerpColor(near(look, 150, level(0.84, 0.2)), near(look, 48, level(0.88, 0.2)), 0.42), bg, look.single ? 0.55 : 0.3);
    const reed = near(look, 135, level(0.6, 0.36));
    const cattail = near(look, 26, level(0.34, 0.42));
    const beaks = near(look, 42, 0.7);
    // Legs stay quiet, because the heads of the next row stand in front of them
    const leg = lerpColor(near(look, 40, level(0.5, 0.4)), water, 0.42);
    const shift = Math.floor(scene[2] * 8);
    const dresses = range(0, 6).map((i): Dress => {
      const bright = nth(brights, i + shift);
      const neck = [light(look, near(look, 210, 0.7), 0.55), toned(look, bright, 0.56), pale, toned(look, bright, 0.4), toned(look, bright, 0.7), near(look, 220, 0.34), toned(look, bright, 0.5)][i];
      const body = [near(look, 215, 0.46), toned(look, nth(brights, i + shift + 2), 0.4), light(look, near(look, 200, 0.7), 0.7), toned(look, nth(brights, i + shift + 3), 0.62), toned(look, bright, 0.46), near(look, 200, 0.5), toned(look, nth(brights, i + shift + 1), 0.7)][i];
      return {
        neck,
        mark: distinct(neck, [ink, pale, near(look, 45, 0.8)], 150),
        body,
        wing: distinct(body, [toned(look, nth(brights, i + shift + 1), 0.56), light(look, body, 0.5), deep(look, body, 0.4)], 60),
        crest: distinct(neck, [ink, near(look, 215, 0.3), pale], 140),
        beak: beaks,
        design: [0, 3, 4, 2, 1, 2, 0][i],
      };
    });

    pen.flat(water, -w, -h, w * 2, h * 2);
    const pitch = 0.685;
    const wave = 0.036;
    for (let j = Math.floor(-h / wave) - 1; j <= h / wave + 1; j++) for (let i = Math.floor(-w / 0.32) - 1; i <= w / 0.32 + 1; i++) {
      const own = rolls(place(1, i, j), 4);
      if (own[0] > 0.8) continue;
      const [x, y, long] = [(i + own[1]) * 0.32, (j + own[2]) * wave, 0.04 + own[3] * 0.12];
      pen.curve(own[3] < 0.5 ? light(look, water, level(0.45, 0.14)) : deep(look, water, 0.14), 0.006, [[x - long, y], [x - long / 3, y - 0.005], [x + long / 3, y + 0.005], [x + long, y]]);
    }

    const [r0, r1] = [Math.floor(-h / pitch - scene[0]) - 1, Math.ceil(h / pitch - scene[0]) + 1];
    for (let row = r0; row <= r1; row++) {
      const y0 = (row + scene[0]) * pitch;
      if (y0 - 0.86 > h || y0 + 0.12 < -h) continue;
      const heading = wrapIndex(row + Math.floor(scene[3] * 2), 2) ? -1 : 1;
      const off = frac(scene[1] + row * 0.37) * STEP * 2;
      const reach = Math.ceil(w / STEP / 2) * 2 + 8;
      const ways = braidOf(-reach, reach, (column, l) => rolls(place(5, column, row * 8 + l), 1)[0] < interlace * 1.02);
      // The whole braid leans and breathes a little
      const sway = (x: number, y: number) => x + Math.sin(y * 7 + x * 2.2 + scene[4] * 6 + row) * 0.022 * clamp((FOOT - y) * 6);
      const colX = (column: number) => column * STEP + off;
      const dressOf = (i: number) => nth(dresses, i * 3 + row * 2 + Math.floor(rolls(place(6, i, row), 1)[0] * 2));

      // Reeds behind
      for (let i = Math.floor(-w / 0.05) - 2; i <= w / 0.05 + 2; i++) {
        const own = rolls(place(2, i, row), 6);
        if (own[0] > marsh * 0.8) continue;
        const x = (i + own[1]) * 0.05;
        const top = 0.36 + own[2] * 0.36;
        const lean = (own[3] - 0.5) * 0.14;
        const color = own[4] < 0.5 ? reed : lerpColor(reed, water, 0.4);
        if (own[5] < 0.34) {
          pen.curve(color, 0.0065, [[x, y0], [x + lean * 0.3, y0 - top * 0.5], [x + lean, y0 - top]]);
          pen.limb(cattail, [[x + lean * 0.96, y0 - top + 0.02], [x + lean * 1.06, y0 - top - 0.055]], [0.0105, 0.0105]);
        } else pen.form(color, limbOf([[x, y0 + 0.01], [x + lean * 0.4, y0 - top * 0.5], [x + lean * 1.5, y0 - top]], [0.008, 0.0095, 0.001], 5), 0);
      }

      const visible = range(-reach + 2, reach - 2);
      // Every second heron stands a step further back
      const back = (i: number) => (wrapIndex(i, 2) ? 1 : 0);
      const chestY = (i: number) => -0.225 - back(i) * 0.06;
      const stand = (i: number) => {
        const own = rolls(place(3, i, row), 3);
        const x = colX(i);
        if (Math.abs(x) > w + 0.3) return;
        const base = back(i) ? -0.05 : 0.0;
        for (const [k, wide] of [[0, 0.05], [1, 0.08]]) pen.arc(light(look, water, level(0.6, 0.24)), 0.004, x - heading * 0.066, y0 + base + 0.05 + k * 0.004, wide, 0.25, Math.PI - 0.25);
        pen.at(x - heading * 0.012, y0 + chestY(i), 0.192, (p) => drawBody(p, dressOf(i), leg, (base - chestY(i)) / 0.192, own[0]), 0, heading < 0, 0.02);
      };
      const wide = (l: number) => HALF * mix(1.16, 0.88, l / LEVELS);
      // The bow through the places before and after, so that a neck runs on without a bend
      const bowOf = (way: readonly number[], l: number) => {
        const [a, b] = [colX(way[l]), colX(way[l + 1])];
        const [before, after] = [colX(way[Math.max(0, l - 1)]), colX(way[Math.min(LEVELS, l + 2)])];
        const [m, n] = [l ? (b - before) / 2 : 0, l < LEVELS - 1 ? (after - a) / 2 : 0];
        // Below the first level the neck comes straight up from the body
        return (at: number) => {
          const t = l ? at : Math.max(0, at);
          return (2 * t ** 3 - 3 * t * t + 1) * a + (t ** 3 - 2 * t * t + t) * m + (3 * t * t - 2 * t ** 3) * b + (t ** 3 - t * t) * n;
        };
      };
      const piece = (i: number, l: number) => {
        const way = ways.get(i)!;
        const steps = pen.pixel > 260 ? 12 : pen.pixel > 150 ? 8 : 6;
        const [a, b] = [colX(way[l]), colX(way[l + 1])];
        if (Math.min(Math.abs(a), Math.abs(b)) > w + 0.2) return;
        const bow = bowOf(way, l);
        drawPiece(pen, range(-1, steps + 1).map((k): [number, number, number] => {
          const t = k / steps;
          const y = FOOT - (l + t) * LEVEL;
          return [sway(bow(t), y), y0 + y, wide(l + t)];
        }), dressOf(i), l);
      };
      for (const i of visible) if (back(i)) stand(i);
      const root = (i: number) => {
        const [x, y] = [colX(i), chestY(i) + 0.008];
        if (Math.abs(x) > w + 0.2) return;
        drawPiece(pen, range(0, 9).map((k): [number, number, number] => [sway(x, mix(y, FOOT - 0.022, k / 9)), y0 + mix(y, FOOT - 0.022, k / 9), HALF * mix(1.16, 1.8, (1 - k / 9) ** 2)]), dressOf(i), 0);
        pen.at(x, y0 + chestY(i), 0.192, (p) => drawPlumes(p, dressOf(i)), 0, heading < 0, 0.02);
      };
      for (const i of visible) if (back(i)) root(i);
      for (const i of visible) if (!back(i)) stand(i);
      for (const i of visible) if (!back(i)) root(i);
      for (let l = 0; l < LEVELS; l++) {
        const over = (i: number) => {
          const way = ways.get(i)!;
          if (way[l] === way[l + 1]) return 0;
          const right = way[l + 1] > way[l];
          const column = Math.min(way[l], way[l + 1]);
          return right === (wrapIndex(column, 2) === 0) ? 1 : -1;
        };
        for (const turn of [-1, 0, 1]) for (const i of visible) if (over(i) === turn) piece(i, l);
      }
      // Heads, at three heights so that the beaks find room
      const order = [...visible].sort((a, b) => wrapIndex(ways.get(a)![LEVELS] * 2 + row, 3) - wrapIndex(ways.get(b)![LEVELS] * 2 + row, 3)).reverse();
      for (const i of order) {
        const column = ways.get(i)![LEVELS];
        const own = rolls(place(4, column, row), 5);
        const top = FOOT - LEVELS * LEVEL;
        const rise = wrapIndex(column * 2 + row, 3) * 0.058 + 0.02;
        const [x, y] = [sway(colX(column), top), y0 + top];
        if (Math.abs(x) > w + 0.3) continue;
        const dress = dressOf(i);
        const look2 = own[0] < 0.5 ? -1 : 1;
        const under = sway(bowOf(ways.get(i)!, LEVELS - 1)(1 - rise / 5 / LEVEL), top + rise / 5);
        drawPiece(pen, range(-1, 5).map((k): [number, number, number] => [k < 0 ? under : mix(x, x + look2 * 0.006, k / 5), y - (k / 5) * rise, HALF * 0.88]), dress, 0);
        const roll = own[1];
        const hold: Catch = roll < 0.3 ? 'fish' : roll < 0.48 ? 'reed' : roll < 0.58 ? 'case' : roll < 0.68 ? 'flower' : roll < 0.84 ? 'talk' : 'none';
        pen.at(x + look2 * 0.006, y - rise - 0.008, 0.08, (p) => drawHead(p, dress, hold, own[2]), (own[3] - 0.4) * 0.5 * look2, look2 < 0, 0.05);
      }
      // In front: nests, lilies, the king and short grass
      for (let i = Math.floor(-w / 0.22) - 1; i <= w / 0.22 + 1; i++) {
        const own = rolls(place(7, i, row), 6);
        const x = (i + own[0] * 0.5) * 0.22;
        const y = y0 + 0.05 + own[1] * 0.02;
        if (own[2] < 0.12 + marsh * 0.24) pen.at(x, y + 0.012, 0.1, (p) => drawChick(p, light(look, nth([near(look, 45, 0.76), near(look, 20, 0.66), near(look, 210, 0.7)], i), 0.35), cattail, own[3] < 0.5 ? 2 : 1), 0, false, 0.035);
        else if (own[2] < 0.24 + marsh * 0.42) pen.at(x, y + 0.012, 0.1, (p) => drawKing(p, near(look, 120, 0.56), reed), 0, own[3] < 0.5, 0.035);
        else if (own[2] < 0.3 + marsh * 0.7) pen.at(x, y, 0.1, (p) => {
          p.form(reed, blobOf([[-0.7, 0.06], [-0.3, -0.1], [0.4, -0.1], [0.7, 0.04], [0.4, 0.18], [-0.4, 0.2]]));
          const petal = near(look, 350, 0.74);
          for (const a of [-2.7, -0.44, -2.2, -0.94, -1.57]) p.form(a === -1.57 ? light(look, petal, 0.4) : petal, blobOf([[0, 0], polar(0.24, a - 0.32), polar(0.42, a), polar(0.24, a + 0.32)]), 0.03);
          p.disc(near(look, 47, 0.8), 0, -0.04, 0.09, 0.05);
        }, 0, false, 0.035);
      }
    }
    ctx.restore();
  },
};
