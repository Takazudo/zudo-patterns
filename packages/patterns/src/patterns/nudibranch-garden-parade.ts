import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slugSize', label: 'Slug Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'frills', label: 'Frills', min: 0.4, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'reef', label: 'Reef', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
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

// ── Slugs: 1 long, the head to the right, up is negative ─────────

interface Gown {
  main: string;
  /** Hem of the frills and tips of the horns */
  edge: string;
  /** Second line of the hem, and the ornament on the back */
  trim: string;
  spot: string;
}
/** A place on the slug: `t` from tail (0) to head (1), `v` above the ground it crawls on */
type Frame = (t: number, v: number) => Dot;

const PROFILE = [0.02, 0.08, 0.142, 0.178, 0.196, 0.198, 0.192, 0.18, 0.168, 0.18, 0.21];
const heightAt = (t: number) => {
  const at = clamp(t) * (PROFILE.length - 1);
  const i = Math.min(PROFILE.length - 2, Math.floor(at));
  return mix(PROFILE[i], PROFILE[i + 1], at - i);
};

/** Folds of cloth between a fixed line and a wavy hem. `hem` takes how far out it goes, 1 is the full width. */
function drawRuffle(pen: Pen, base: (t: number) => Dot, hem: (t: number, out: number) => Dot, folds: number, colors: readonly [string, string, string], seed: number) {
  const step = 1 / folds;
  const small = pen.pixel < 75;
  const lobe = (i: number, out: number, spread: number): Trace => {
    const [a, b] = [i * step, (i + 1) * step];
    const s = spread * step;
    const long = out * (0.92 + 0.16 * frac(seed * 7 + i * 0.618));
    if (small) return polyOf([base(a), hem(a - s, long * 0.86), hem((a + b) / 2, long * 1.04), hem(b + s, long * 0.86), base(b)]);
    return blobOf([base(a), hem(a - s * 0.5, long * 0.5), hem(a - s, long * 0.88), hem((a + b) / 2, long * 1.04), hem(b + s, long * 0.88), hem(b + s * 0.5, long * 0.5), base(b)]);
  };
  const [main, line, edge] = colors;
  const fine = pen.pixel > 90;
  // Every second fold lies in front. Folds of one kind never touch, so one path draws them all.
  for (const front of [false, true]) {
    const tone = (color: string) => (front ? color : deep(pen.look, color, 0.26));
    const spread = front ? 0.42 : 0.1;
    const own = range(0, folds - 1).filter((i) => (i % 2 === 0) === front);
    const lobes = (out: number, share: number) => own.map((i) => lobe(i, out, spread * share));
    pen.form(tone(edge), lobes(1, 1), pen.rim * 0.8);
    if (fine) pen.form(tone(line), lobes(0.84, 0.86), 0);
    pen.form(tone(main), lobes(fine ? 0.72 : 0.8, 0.78), 0);
    if (front && pen.pixel > 200) for (const i of own) {
      const [a, b] = [(i + 0.32) * step, (i + 0.68) * step];
      for (const [t, out] of [[a, 0.5], [b, 0.58]]) pen.line(deep(pen.look, main, 0.28), 0.004, base(t), hem(t, out));
      for (const k of [0.1, 0.36, 0.64, 0.9]) pen.disc(edge, ...hem((i - 0.2 + k * 1.4) * step, 0.74), 0.0055);
    }
  }
}

type Motif = (pen: Pen, at: Frame, gown: Gown, own: number) => void;
const motifs = {
  spots: (p, at, { trim, spot }, own) => {
    for (let i = 0; i < 15; i++) {
      const [x, y] = at(0.08 + i * 0.058, heightAt(0.08 + i * 0.058) * (0.32 + 0.5 * frac(own + i * 0.618)));
      const r = 0.012 + 0.012 * frac(own * 3 + i * 0.41);
      p.disc(trim, x, y, r * 1.55);
      p.disc(spot, x, y, r * 0.85);
    }
  },
  stripes: (p, at, { trim, spot }) => {
    for (const [k, color, wide] of [[0.92, trim, 0.022], [0.7, spot, 0.012], [0.5, trim, 0.02], [0.28, spot, 0.012]] as const) p.curve(color, wide, range(0, 10).map((i) => at(i / 10, heightAt(i / 10) * k)));
  },
  bands: (p, at, { trim, spot }) => {
    for (let i = 0; i < 12; i++) {
      const t = 0.06 + i * 0.078;
      p.curve(i % 2 ? trim : spot, i % 2 ? 0.03 : 0.012, [at(t, -0.02), at(t + 0.025, heightAt(t) * 0.5), at(t, heightAt(t) + 0.02)]);
    }
  },
  rosettes: (p, at, { trim, spot }, own) => {
    for (let i = 0; i < 9; i++) {
      const [x, y] = at(0.1 + i * 0.095, heightAt(0.1 + i * 0.095) * (0.42 + 0.3 * (i % 2)));
      for (let k = 0; k < 6; k++) p.disc(trim, ...polar(0.025, k * 1.047 + own * 6 + i, x, y), 0.0125);
      p.disc(spot, x, y, 0.014);
    }
  },
  net: (p, at, { trim }) => {
    for (let i = -2; i < 17; i++) for (const s of [-1, 1]) p.line(trim, 0.0085, at(i * 0.066 + 0.02, 0), at(i * 0.066 + 0.02 + s * 0.11, 0.2));
  },
  chevrons: (p, at, { trim, spot }) => {
    for (let i = 0; i < 12; i++) {
      const t = i * 0.082;
      p.stroke(i % 2 ? spot : trim, 0.017, polylineOf([at(t, 0.0), at(t + 0.06, heightAt(t) * 0.52), at(t, heightAt(t) + 0.02)]));
    }
  },
  scales: (p, at, { trim, spot, main }) => {
    for (const row of [2, 1, 0]) for (let i = 0; i < 16; i++) {
      const t = 0.03 + (i + (row % 2) * 0.5) * 0.062;
      const [x, y] = at(t, heightAt(t) * (0.22 + row * 0.3));
      p.disc(trim, x, y, 0.034);
      p.disc(row % 2 ? spot : main, x, y + 0.006, 0.025);
    }
  },
  targets: (p, at, { trim, spot, edge }) => {
    for (let i = 0; i < 5; i++) {
      const t = 0.14 + i * 0.17;
      const [x, y] = at(t, heightAt(t) * 0.55);
      for (const [k, color] of [[1, edge], [0.74, trim], [0.46, spot], [0.2, edge]] as const) p.disc(color, x, y, 0.062 * k, 0.056 * k);
    }
  },
  waves: (p, at, { trim, spot }) => {
    for (const [k, color] of [[0.75, trim], [0.4, spot]] as const) p.curve(color, 0.02, range(0, 26).map((i) => at(i / 26, heightAt(i / 26) * k + (i % 2 ? 0.02 : -0.02))));
  },
  confetti: (p, at, { trim, spot, edge }, own) => {
    for (let i = 0; i < 34; i++) {
      const t = 0.05 + frac(own + i * 0.7549) * 0.88;
      const [x, y] = at(t, heightAt(t) * (0.15 + 0.75 * frac(own * 5 + i * 0.5698)));
      const a = i * 2.4;
      p.line([trim, spot, edge][i % 3], 0.011, polar(0.013, a, x, y), polar(0.013, a + Math.PI, x, y));
    }
  },
} satisfies Record<string, Motif>;

const polylineOf = (points: readonly Dot[]): Trace => (c) => points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));

type Horn = 'candle' | 'club' | 'fan' | 'curl';
type Gill = 'plume' | 'flower' | 'fern' | 'pom';
type Build = 'skirt' | 'flames' | 'tufts' | 'bumps';

/** One horn of about 0.17, growing up from (0, 0) */
function drawHorn(pen: Pen, kind: Horn, { main, edge, trim, spot }: Gown, glow: string) {
  if (kind === 'candle') {
    pen.disc(withAlpha(glow, 0.28), 0, -0.2, 0.062);
    pen.limb(edge, [[0, 0.01], [0.006, -0.07], [0, -0.15]], [0.019, 0.017, 0.014]);
    if (pen.pixel > 80) for (let k = 0; k < 4; k++) pen.line(trim, 0.009, [-0.012, -0.03 - k * 0.032], [0.015, -0.037 - k * 0.032]);
    pen.form(glow, blobOf([[0, -0.245], [0.017, -0.195], [0, -0.16], [-0.017, -0.195]]), pen.rim * 0.6);
    pen.disc(pen.look.pale, 0, -0.182, 0.007, 0.011);
  } else if (kind === 'club') {
    pen.limb(main, [[0, 0.01], [0, -0.06]], [0.013, 0.012]);
    pen.limb(edge, [[0, -0.06], [0.008, -0.11], [0.012, -0.165]], [0.017, 0.028, 0.008]);
    if (pen.pixel > 80) for (let k = 0; k < 4; k++) pen.line(trim, 0.0065, [-0.015, -0.068 - k * 0.022], [0.03, -0.076 - k * 0.022]);
  } else if (kind === 'fan') {
    pen.limb(main, [[0, 0.01], [0, -0.09]], [0.013, 0.01]);
    for (const a of [-0.9, 0.9, -0.45, 0.45, 0]) pen.form(a ? edge : trim, blobOf([[0, -0.07], polar(0.06, a - 1.85, 0, -0.07), polar(0.095, a - Math.PI / 2, 0, -0.07), polar(0.06, a - 1.29, 0, -0.07)]), pen.rim * 0.6);
  } else {
    pen.limb(edge, [[0, 0.01], [0.012, -0.08], [-0.004, -0.14], [0.03, -0.175], [0.054, -0.145], [0.036, -0.122]], [0.018, 0.015, 0.013, 0.012, 0.01, 0.007]);
    if (pen.pixel > 80) for (let k = 0; k < 3; k++) pen.disc(spot, 0.006, -0.03 - k * 0.035, 0.007);
  }
}

/** A tuft of gills around (0, 0), about 0.16 high */
function drawGill(pen: Pen, kind: Gill, { edge, trim, spot, main }: Gown) {
  if (kind === 'pom') {
    for (const [x, y, r] of [[-0.06, -0.05, 0.036], [0.06, -0.05, 0.036], [-0.034, -0.1, 0.04], [0.036, -0.1, 0.04], [0, -0.06, 0.044], [0, -0.135, 0.034]]) {
      pen.ball(edge, x, y, r, r, 0, pen.rim * 0.7);
      pen.disc(trim, x - r * 0.2, y - r * 0.2, r * 0.42);
    }
    return;
  }
  for (const a of [-1.15, 1.15, -0.75, 0.75, -0.36, 0.36, 0]) pen.at(0, 0, 1, (leaf) => {
    const long = 0.165 - Math.abs(a) * 0.035;
    if (kind === 'flower') {
      leaf.form(a ? edge : trim, blobOf([[0, 0], [0.032, -long * 0.6], [0, -long], [-0.032, -long * 0.6]]), leaf.rim * 0.7);
      leaf.line(spot, 0.008, [0, -0.03], [0, -long * 0.7]);
    } else if (kind === 'plume') {
      leaf.form(edge, blobOf([[-0.006, 0], [-0.026, -long * 0.55], [-0.018, -long * 0.92], [0.012, -long * 1.02], [0.024, -long * 0.6], [0.006, 0]]), leaf.rim * 0.7);
      leaf.line(main, 0.007, [0, 0], [0, -long * 0.86]);
      if (leaf.pixel > 140) for (const y of [0.35, 0.52, 0.69]) for (const s of [-1, 1]) leaf.line(trim, 0.005, [0, -long * y], [s * 0.017, -long * (y + 0.13)]);
    } else {
      leaf.curve(deep(leaf.look, edge, 0.35), 0.022, [[0, 0], [0, -long]]);
      leaf.curve(edge, 0.012, [[0, 0], [0, -long]]);
      for (const y of [0.42, 0.62, 0.82, 1]) for (const s of [-1, 1]) leaf.disc(y > 0.9 ? spot : edge, s * 0.018 * (1.45 - y), -long * y, 0.011);
    }
  }, a);
}

interface Slug {
  gown: Gown;
  build: Build;
  motif: keyof typeof motifs;
  horn: Horn;
  gill: Gill;
  mood: number;
}

function drawSlug(pen: Pen, slug: Slug, at: Frame, frills: number, glow: string, own: number) {
  const { gown, build, motif, horn, gill, mood } = slug;
  const { main, edge, trim, spot } = gown;
  const { look } = pen;
  const spine = [0, 0.1, 0.25, 0.45, 0.65, 0.8, 0.9, 0.965];
  const centres: Dot[] = spine.map((t, i) => (i > 5 ? at(t, i === 6 ? 0.125 : 0.16) : at(t, heightAt(t) / 2)));
  const widths = [0.01, 0.038, 0.076, 0.098, 0.095, 0.084, 0.08, 0.078];
  const body = limbOf(centres, widths, pen.pixel < 75 ? 3 : 6);
  const skirt = build === 'skirt';
  const folds = 2 * Math.round((4 + frills * 4) * (pen.pixel < 75 ? 0.62 : 1)) + 1;
  const reach = 0.135 * frills;
  const along = (t: number) => mix(0.02, 0.86, t);
  // Far hem: the frill on the other side of the body
  if (skirt) drawRuffle(pen, (t) => at(along(t), heightAt(along(t)) * 0.7), (t, out) => at(along(t) - 0.02, heightAt(along(t)) * mix(0.7, 0.98, out) + reach * 0.62 * out), folds, [deep(look, main, 0.16), deep(look, trim, 0.16), deep(look, edge, 0.1)], own);
  if (build === 'flames') for (const far of [true, false]) for (let i = 0; i < 12; i++) {
    if (!far) break;
    drawFlame(pen, at(0.08 + i * 0.066, heightAt(0.08 + i * 0.066) * 0.8), 0.13 + 0.07 * frills * (0.6 + 0.6 * Math.sin((i / 11) * Math.PI)), -0.55 + i * 0.06, gown, true);
  }
  if (build === 'tufts') for (let i = 0; i < 6; i++) drawTuft(pen, at(0.12 + i * 0.13, heightAt(0.12 + i * 0.13) * 0.92), 0.1 + 0.075 * frills * (i % 2 ? 0.75 : 1.1), gown, (i % 2 ? 0.2 : -0.12) - 0.15);
  if (build !== 'flames' && build !== 'tufts') pen.at(...at(0.2, heightAt(0.2) * 0.86), 0.7 + frills * 0.36, (g) => drawGill(g, gill, gown), -0.3);
  // The far horn stands behind the head
  pen.at(...at(0.925, 0.2), 0.98, (h) => drawHorn(h, horn, gown, glow), -0.2);
  pen.form(main, body);
  pen.clip(body, () => {
    if (pen.pixel > 40) pen.form(deep(look, main, 0.2), limbOf(centres.map(([x, y]): Dot => [x, y + 0.075]), widths), 0);
    motifs[motif](pen, at, gown, own);
    pen.curve(withAlpha(look.pale, 0.35), 0.014, range(3, 8).map((i) => at(i / 10, heightAt(i / 10) * 0.93)));
  });
  if (build === 'bumps') for (const [row, k] of [[0, 0.95], [1, 0.55]]) for (let i = 0; i < 9; i++) {
    const t = 0.07 + (i + row * 0.5) * 0.088;
    const r = (0.022 + 0.011 * ((i + row) % 2)) * (0.65 + frills * 0.35);
    const [x, y] = at(t, heightAt(t) * k);
    pen.ball(row ? edge : trim, x, y, r, r * 0.9, 0, pen.rim * 0.8);
    pen.disc(row ? spot : edge, x - r * 0.15, y - r * 0.3, r * 0.42);
  }
  if (build === 'flames') for (let i = 0; i < 11; i++) drawFlame(pen, at(0.11 + i * 0.066, heightAt(0.11 + i * 0.066) * 0.42), 0.1 + 0.05 * frills * (0.6 + 0.6 * Math.sin((i / 10) * Math.PI)), -0.75 + i * 0.07, gown, false);
  const hem = skirt ? 1 : 0.42;
  drawRuffle(pen, (t) => at(along(t), heightAt(along(t)) * 0.36 * hem), (t, out) => at(along(t) - 0.012, mix(heightAt(along(t)) * 0.36 * hem, -0.012 - reach * 0.5 * hem, out)), folds, [main, trim, edge], own * 3);
  // Head: a soft muzzle with two feelers and a tiny face
  const [hx, hy] = at(0.97, 0.152);
  for (const [dx, dy, a] of [[0.055, 0.02, 0.35], [0.05, 0.045, 0.75]]) pen.limb(edge, [[hx + dx - 0.02, hy + dy], polar(0.05, a, hx + dx, hy + dy), polar(0.075, a - 0.5, hx + dx, hy + dy)], [0.017, 0.013, 0.007], pen.rim * 0.8);
  pen.form(light(look, main, 0.16), blobOf([[hx - 0.066, hy - 0.056], [hx + 0.005, hy - 0.084], [hx + 0.07, hy - 0.044], [hx + 0.078, hy + 0.018], [hx + 0.032, hy + 0.062], [hx - 0.05, hy + 0.05]]), 0);
  if (pen.pixel > 60) {
    pen.arc(look.ink, 0.0085, hx + 0.04, hy + 0.002, 0.026, 0.15, 1.35);
    if (mood < 0.45) pen.arc(look.ink, 0.01, hx + 0.016, hy - 0.022, 0.016, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(look.ink, hx + 0.018, hy - 0.02, 0.0135, 0.016);
      pen.disc(look.pale, hx + 0.0225, hy - 0.026, 0.005);
    }
    pen.disc(withAlpha(edge, 0.55), hx - 0.012, hy + 0.012, 0.013, 0.009);
  }
  pen.at(...at(0.965, 0.205), 1.06, (h) => drawHorn(h, horn, gown, glow), 0.12);
}

function drawFlame(pen: Pen, from: Dot, long: number, lean: number, { main, edge, spot }: Gown, far: boolean) {
  pen.at(...from, 1, (p) => {
    const tone = (color: string) => (far ? deep(pen.look, color, 0.2) : color);
    const limb = (share: number): Dot[] => [[0, 0], [0.012, -long * 0.5 * share], [-0.006, -long * share]];
    p.limb(tone(edge), limb(1), [0.017, 0.022, 0.006]);
    p.limb(tone(spot), limb(0.78), [0.016, 0.02, 0.019], 0);
    p.limb(tone(light(pen.look, main, 0.2)), limb(0.6), [0.016, 0.02, 0.02], 0);
  }, lean);
}

function drawTuft(pen: Pen, from: Dot, high: number, { edge, trim, spot, main }: Gown, lean: number) {
  pen.at(...from, high, (p) => {
    for (const s of [-0.75, 0.75, 0]) p.limb(main, [[0, 0.1], [s * 0.2, -0.45], [s * 0.62, -0.8]], [0.13, 0.09, 0.06], 0.09);
    for (const [x, y, r] of [[-0.5, -0.8, 0.27], [0.5, -0.8, 0.27], [-0.25, -1.12, 0.26], [0.26, -1.12, 0.26], [0, -0.82, 0.3]]) {
      p.ball(edge, x, y, r, r, 0, 0.09);
      p.disc(trim, x - r * 0.25, y - r * 0.25, r * 0.42);
      p.disc(spot, x + r * 0.35, y + r * 0.25, r * 0.2);
    }
  }, lean, false);
}

/** A shrimp on its hind legs, 1 high, claws up at about (0.3, -0.95) */
function drawShrimp(pen: Pen, color: string, look: Look) {
  const stripe = light(look, color, 0.65);
  for (const [x, a] of [[-0.1, 0.35], [0.0, 0.1], [0.1, -0.2]]) pen.line(deep(look, color, 0.3), 0.035, [x, -0.3], [x + a * 0.25, -0.12], [x + a * 0.1, 0]);
  const spine: Dot[] = [[-0.42, -0.02], [-0.32, -0.16], [-0.12, -0.3], [0.03, -0.48], [0.08, -0.68]];
  pen.form(color, [blobOf([[-0.36, -0.06], [-0.56, -0.1], [-0.62, 0.02], [-0.5, 0.06]]), limbOf(spine, [0.06, 0.1, 0.13, 0.15, 0.12])]);
  pen.clip(limbOf(spine, [0.06, 0.1, 0.13, 0.15, 0.12]), () => {
    for (const [x, y, a] of [[-0.33, -0.16, 0.9], [-0.2, -0.27, 0.8], [-0.06, -0.38, 0.6], [0.04, -0.54, 0.2]]) pen.line(stripe, 0.05, polar(0.2, a, x, y), polar(0.2, a + Math.PI, x, y));
  });
  for (const [ex, ey] of [[0.5, -1.02], [0.36, -1.08]]) pen.curve(color, 0.02, [[0.14, -0.74], [ex - 0.12, ey + 0.02], [ex + 0.18, ey + 0.3], [ex + 0.2, ey + 0.55]]);
  pen.line(look.ink, 0.03, [0.12, -0.72], [0.18, -0.79]);
  pen.disc(look.ink, 0.19, -0.8, 0.042);
  pen.disc(look.pale, 0.2, -0.815, 0.014);
  for (const [x, y] of [[0.26, -0.98], [0.4, -0.9]]) {
    pen.limb(color, [[0.08, -0.56], [0.27, -0.6], [x, y + 0.08]], [0.03, 0.032, 0.03]);
    pen.form(color, [limbOf([[x, y + 0.06], [x - 0.05, y - 0.03]], [0.035, 0.018]), limbOf([[x, y + 0.06], [x + 0.06, y - 0.02]], [0.035, 0.018])]);
  }
}

// ── The reef: quiet things that grow, 1 high on (0, 0) ─────────

type Growth = (pen: Pen, tones: readonly [string, string, string], own: number) => void;
const GROWTHS: readonly Growth[] = [
  // Tube sponges
  (p, [main, dark, soft], own) => {
    for (const [x, high, wide] of [[-0.3, 0.68, 0.12], [0.28, 0.8, 0.13], [0, 1, 0.15], [-0.14, 0.42, 0.11], [0.17, 0.4, 0.1]]) {
      const lean = x * (0.5 + own * 0.5);
      p.limb(main, [[x * 0.6, 0.06], [x + lean * 0.2, -high * 0.5], [x + lean * 0.5, -high]], [wide * 0.72, wide * 0.86, wide]);
      p.ball(soft, x + lean * 0.5, -high, wide * 1.02, wide * 0.46, lean * 0.4);
      p.disc(dark, x + lean * 0.5, -high, wide * 0.68, wide * 0.26, lean * 0.4);
      if (p.pixel > 50) for (let k = 1; k < 4; k++) p.disc(dark, x + lean * 0.24 * k * 0.5 + (k % 2 ? 0.03 : -0.04), -high * k * 0.22, 0.02);
    }
  },
  // Sea fan
  (p, [main, dark, soft], own) => {
    const fan = blobOf([[0, 0], [-0.4, -0.34], [-0.52, -0.72], [-0.24, -1], [0.1, -1.04], [0.44, -0.84], [0.5, -0.42]]);
    p.form(main, fan);
    if (p.pixel < 50) {
      for (let k = -1; k < 2; k++) p.line(dark, 0.03, [0, 0], [k * 0.28, -0.86 + Math.abs(k) * 0.1]);
      p.curve(soft, 0.026, [[-0.38, -0.5], [0, -0.62], [0.4, -0.52]]);
    } else p.clip(fan, () => {
      for (let k = -4; k < 5; k++) p.curve(dark, 0.022, [[0, 0], [k * 0.07, -0.36], [k * 0.15 + own * 0.05, -1.1]]);
      for (let k = 1; k < 8; k++) p.curve(soft, 0.016, [[-0.6, -k * 0.15 + 0.08], [0, -k * 0.15 - 0.06], [0.6, -k * 0.15 + 0.08]]);
    });
    p.limb(dark, [[0, 0.08], [0, -0.2]], [0.06, 0.035], 0);
  },
  // Branching soft coral
  (p, [main, , soft], own) => {
    const branch = (x: number, y: number, a: number, long: number, depth: number) => {
      const [ex, ey] = polar(long, a, x, y);
      p.limb(main, [[x, y], [(x + ex) / 2 + 0.03, (y + ey) / 2], [ex, ey]], [0.03 + depth * 0.022, 0.028 + depth * 0.018, 0.04 + depth * 0.008]);
      if (depth === 0) p.disc(soft, ex, ey, 0.034);
      else for (const s of [-1, 1]) branch(ex, ey, a + s * (0.42 + own * 0.16), long * 0.72, depth - 1);
    };
    branch(0, 0.05, -Math.PI / 2, 0.4, p.pixel < 50 ? 1 : 2);
  },
  // Brain coral
  (p, [main, dark], own) => {
    const dome: Trace = (c) => {
      c.moveTo(-0.62, 0.06);
      c.bezierCurveTo(-0.66, -0.72, 0.66, -0.72, 0.62, 0.06);
      c.closePath();
    };
    p.form(main, dome);
    if (p.pixel < 50) for (const k of [0.16, 0.34]) p.curve(dark, 0.04, [[-0.4 + k * 0.4, -k], [-0.1, -k - 0.06], [0.14, -k + 0.02], [0.4 - k * 0.4, -k]]);
    else p.clip(dome, () => {
      for (let k = 0; k < 6; k++) p.curve(dark, 0.032, range(0, 9).map((i): Dot => [-0.65 + i * 0.145, -0.02 - k * 0.11 + (i % 2 ? 0.035 : -0.035) + Math.sin(i + own * 6 + k * 2) * 0.03]));
    });
  },
  // Sea grass
  (p, [main, dark, soft], own) => {
    const blades = p.pixel < 50 ? 2 : 3;
    for (let k = -blades; k <= blades; k++) {
      const [high, lean] = [0.6 + 0.4 * frac(own + k * 0.618), k * 0.12];
      p.form(k % 2 ? dark : k === 0 ? soft : main, blobOf([[k * 0.05 - 0.03, 0.04], [k * 0.09 - 0.05, -high * 0.5], [lean + 0.12, -high], [k * 0.09 + 0.05, -high * 0.45], [k * 0.05 + 0.03, 0.04]]), p.rim * 0.6);
    }
  },
];

// scheme-mode: semantic — gowns in every colour of the palette, the reef stays close to the water
export const nudibranchGardenParade: PatternGenerator = {
  name: 'nudibranch-garden-parade',
  displayName: 'Nudibranch Garden Parade',
  description:
    'Sea slugs in evening dress crawl over the terraces of a reef garden: lace frills, horns like candles, feather gills, rosettes and stripes. Two shrimps carry a train, one slug has eaten blue sponge and turned blue, and one of them is only a rock.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slugSize = getParam(options, paramDefs, 'slugSize');
    const frills = getParam(options, paramDefs, 'frills');
    const reef = getParam(options, paramDefs, 'reef');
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

    const long = 0.57 * slugSize;
    const [stepX, stepY] = [long * 1.13, long * 0.61];
    const sea = lerpColor(lerpColor(near(look, 195, level(0.8, 0.2)), near(look, 160, level(0.86, 0.22)), 0.45), bg, look.single ? 0.55 : 0.3);
    const sand = lerpColor(near(look, 40, level(0.86, 0.36)), sea, level(0.35, 0.5));
    const rock = lerpColor(lerpColor(near(look, 210, level(0.6, 0.3)), near(look, 155, level(0.64, 0.3)), 0.5), sea, look.single ? 0.55 : 0.3);
    const glow = near(look, 45, 0.84);
    const lane = (row: number, x: number) => {
      const wave = scene[0] * 6 + row * 1.9;
      return (row + scene[1]) * stepY + Math.sin(x * (1.7 + scene[6]) + scene[0] * 6 + row * 0.55) * 0.062 + Math.sin(x * 4.6 + wave * 2.3) * 0.018;
    };

    const gowns = range(0, 11).map((i): Gown => {
      const main = toned(look, nth(brights, i + Math.floor(scene[2] * 8)), [0.52, 0.4, 0.66, 0.46, 0.6, 0.36][i % 6] * level(1, 1.05));
      const others = range(1, brights.length).map((k) => nth(brights, i + k * (i % 2 ? 1 : 2) + Math.floor(scene[2] * 8)));
      const edge = i % 3 === 2 ? distinct(main, [near(look, 45, 0.82), pale]) : light(look, main, 0.82);
      const trim = distinct(main, [...others.map((color) => toned(look, color, i % 2 ? 0.74 : 0.3)), pale, ink], 85);
      return { main, edge, trim, spot: distinct(trim, [pale, ink, ...others], 90) };
    });
    const builds: readonly [Build, keyof typeof motifs, Horn, Gill][] = [
      ['skirt', 'spots', 'candle', 'plume'], ['flames', 'stripes', 'curl', 'pom'], ['skirt', 'rosettes', 'club', 'flower'], ['bumps', 'bands', 'candle', 'fern'],
      ['skirt', 'net', 'fan', 'plume'], ['tufts', 'confetti', 'club', 'pom'], ['skirt', 'targets', 'curl', 'fern'], ['skirt', 'chevrons', 'candle', 'flower'],
      ['flames', 'spots', 'candle', 'pom'], ['skirt', 'scales', 'club', 'plume'], ['bumps', 'waves', 'fan', 'flower'], ['skirt', 'stripes', 'candle', 'fern'],
    ];
    const slugOf = (i: number, mood: number): Slug => {
      const k = wrapIndex(i, 12);
      const [build, motif, horn, gill] = builds[k];
      return { gown: gowns[k], build, motif, horn, gill, mood };
    };
    type Act = number | 'train' | 'room' | 'blue' | 'rock' | 'family';
    const ACTS: readonly Act[] = [0, 1, 'room', 'train', 3, 4, 'blue', 5, 2, 'rock', 6, 8, 'family', 9, 7, 10];
    const quiet = (hue: number, own: number): [string, string, string] => {
      const main = lerpColor(near(look, hue, level(0.62, 0.38)), sea, level(0.5, 0.42) - own * 0.12);
      return [main, deep(look, main, level(0.26, 0.4)), light(look, main, level(0.4, 0.2))];
    };

    pen.flat(sea, -w, -h, w * 2, h * 2);
    const [r0, r1] = [Math.floor(-h / stepY - scene[1]) - 1, Math.ceil(h / stepY - scene[1]) + 1];
    for (let row = r0; row <= r1; row++) {
      const ground = (x: number) => lane(row, x);
      const xs = range(Math.floor(-w / 0.07) - 1, Math.ceil(w / 0.07) + 1).map((i) => i * 0.07);
      // Two terraces deep is enough, the next ones cover the rest
      const floor = (row + scene[1] + 2.4) * stepY + 0.1;
      const front = (drop: number): Trace => (c) => {
        xs.forEach((x, i) => (i ? c.lineTo(x, ground(x) + drop) : c.moveTo(x, ground(x) + drop)));
        c.lineTo(w + 0.2, floor);
        c.lineTo(-w - 0.2, floor);
        c.closePath();
      };
      // Things that grow at the back of the terrace
      const growStep = 0.15 * slugSize;
      for (let i = Math.floor(-w / growStep) - 2; i <= w / growStep + 2; i++) {
        const own = rolls(place(1, i, row), 7);
        if (own[0] > 0.25 + reef * 0.75) continue;
        const x = (i + own[1] * 0.7) * growStep;
        if (ground(x) < -h || ground(x) > h + long * 0.6) continue;
        const kind = Math.floor(own[2] * GROWTHS.length);
        const size = long * (0.3 + own[3] * 0.26) * (kind === 3 ? 0.72 : 1);
        pen.at(x, ground(x) - 0.005, size, (p) => GROWTHS[kind](p, quiet([350, 285, 150, 30, 130][(kind + Math.floor(own[4] * 2)) % 5], own[5]), own[6]), 0, own[5] < 0.5, 0.022);
      }
      // The terrace: a sandy top, ripples and a rock face with holes
      pen.form(sand, front(-0.022), 0.004, deep(look, sand, 0.5));
      pen.form(lerpColor(sand, rock, 0.45), front(0.05), 0);
      pen.form(rock, front(0.066), 0);
      const pebble = 0.09;
      for (let i = Math.floor(-w / pebble) - 2; i <= w / pebble + 2; i++) {
        const own = rolls(place(2, i, row), 6);
        const x = (i + own[0]) * pebble;
        const y = ground(x);
        if (i % 2) pen.curve(deep(look, sand, 0.2), 0.005, [[x - 0.04, ground(x - 0.04) + 0.016], [x, y + 0.008 + own[1] * 0.01], [x + 0.04, ground(x + 0.04) + 0.016]]);
        pen.disc(deep(look, rock, 0.24), x, y + 0.1 + own[2] * 0.16, 0.008 + own[3] * 0.014, 0.006 + own[3] * 0.009);
        if (own[4] < reef * 0.5 && unit > 60) pen.at(x, y + 0.05 + own[5] * 0.02, 0.028, (p) => {
          const shell = quiet(own[4] * 3000, 0.9)[2];
          p.form(shell, (c) => {
            c.moveTo(0, 0.5);
            c.lineTo(-0.75, -0.1);
            c.quadraticCurveTo(-0.5, -0.7, 0, -0.72);
            c.quadraticCurveTo(0.5, -0.7, 0.75, -0.1);
            c.closePath();
          }, 0.12);
          for (const s of [-0.4, 0, 0.4]) p.line(deep(look, shell, 0.35), 0.07, [0, 0.4], [s, -0.55]);
        }, own[5] * 2 - 1);
      }

      // The parade, every second terrace the other way round
      const heading = wrapIndex(row, 2) ? -1 : 1;
      const shift = (heading > 0 ? scene[3] : scene[4]) * stepX;
      const reach = Math.ceil(w / stepX) + 2;
      for (let q = -reach; q <= reach; q++) {
        // From the last to the first, so that every head lies on the train of the next one
        const x = heading * (q * stepX + shift);
        if (Math.abs(x) > w + long * 1.5 || ground(x) < -h - long * 0.4 || ground(x) > h + long * 0.75) continue;
        const own = rolls(place(3, q, row), 6);
        const act = nth(ACTS, q + row * 5 + Math.floor(scene[5] * ACTS.length));
        if (act === 'room') continue;
        const crawl = (cx: number, size: number, slug: Slug | 'rock', seed: number) => pen.at(cx, ground(cx) + 0.012, size, (p) => {
          const local = (t: number) => (ground(cx + heading * t * size) - ground(cx)) / size;
          const at: Frame = (t, v) => {
            const s = (local(t - 0.48) - local(t - 0.52)) / 0.04;
            const far = Math.hypot(1, s);
            return [t - 0.5 + (s * v) / far, local(t - 0.5) - v / far + Math.sin(t * 7 + seed * 6) * 0.006];
          };
          p.form(withAlpha(ink, 0.2), blobOf([at(-0.02, -0.02), at(0.3, -0.01), at(0.7, -0.01), at(1.03, -0.02), at(0.7, -0.085), at(0.3, -0.085)]), 0);
          if (slug === 'rock') drawRock(p, at);
          else {
            if (act === 'train') drawTrain(p, slug, at);
            drawSlug(p, slug, at, frills, glow, seed);
          }
        }, 0, heading < 0, 0.011);
        const drawRock = (p: Pen, at: Frame) => {
          const stone = near(look, 215, level(0.5, 0.52));
          const lump = blobOf([at(0.03, 0), at(0.05, 0.1), at(0.2, 0.15), at(0.38, 0.2), at(0.6, 0.18), at(0.74, 0.16), at(0.86, 0.24), at(0.98, 0.21), at(1.02, 0.08), at(0.96, -0.03), at(0.5, -0.045)]);
          for (const [t, a] of [[0.86, -0.25], [0.95, 0.15]]) p.at(...at(t, 0.2), 0.22, (g) => GROWTHS[4](g, quiet(130, 1), own[4]), a, false, 0.04);
          p.form(stone, lump);
          p.clip(lump, () => {
            p.form(deep(look, stone, 0.22), blobOf([at(-0.05, 0.02), at(0.3, 0.05), at(0.7, 0.03), at(1.1, 0.06), at(1, -0.1), at(0, -0.1)]), 0);
            p.form(light(look, stone, 0.22), blobOf([at(0.16, 0.12), at(0.36, 0.165), at(0.56, 0.15), at(0.4, 0.125)]), 0);
            p.line(deep(look, stone, 0.5), 0.009, at(0.6, 0.2), at(0.64, 0.12), at(0.61, 0.07), at(0.66, 0.02));
            p.line(deep(look, stone, 0.5), 0.007, at(0.25, 0.16), at(0.23, 0.1), at(0.27, 0.06));
            for (const [t, v, r] of [[0.12, 0.05, 0.012], [0.47, 0.08, 0.016], [0.52, 0.05, 0.009], [0.8, 0.09, 0.014], [0.9, 0.13, 0.01]]) p.disc(deep(look, stone, 0.35), ...at(t, v), r);
          });
          for (const [t, v] of [[0.32, 0.18], [0.37, 0.19], [0.345, 0.155]]) {
            p.ball(pale, ...at(t, v), 0.018, 0.016, 0, 0.008);
            p.disc(deep(look, stone, 0.5), ...at(t, v), 0.006);
          }
        };
        const drawTrain = (p: Pen, slug: Slug, at: Frame) => {
          const { main, edge, trim } = slug.gown;
          // The cloth hangs from the tail and from the claws of both shrimps
          const lift = (t: number) => (t > -0.42 ? mix(0.05, 0.17, clamp(-t / 0.42) ** 1.3) - 0.05 * Math.sin((clamp(-t / 0.42)) * Math.PI) : 0.17 - 0.06 * Math.sin(clamp((-t - 0.42) / 0.4) * Math.PI));
          const run = (t: number) => mix(-0.86, 0.07, t);
          p.at(...at(-0.8, -0.005), 0.27, (s) => drawShrimp(s, near(look, 8, 0.56), look), 0, false, 0.05);
          const sheet = (drop: number): Trace => blobOf([...range(0, 12).map((i) => at(run(i / 12), lift(run(i / 12)))), ...range(0, 12).map((i) => at(run(1 - i / 12), lift(run(1 - i / 12)) - drop))]);
          p.form(main, sheet(0.075));
          p.clip(sheet(0.075), () => {
            for (let i = 0; i < 26; i++) p.disc(i % 2 ? trim : edge, ...at(-0.86 + i * 0.037, lift(-0.86 + i * 0.037) - 0.025 - (i % 2) * 0.026), 0.012);
          });
          drawRuffle(p, (t) => at(run(t), lift(run(t)) - 0.062), (t, out) => at(run(t), lift(run(t)) - 0.062 - (0.045 + 0.06 * frills) * out), 19, [main, trim, edge], own[4]);
          p.at(...at(-0.45, -0.03), 0.27, (s) => drawShrimp(s, near(look, 8, 0.56), look), 0, false, 0.05);
        };
        if (act === 'family') {
          const slug = slugOf(q * 3 + row, 0.6);
          crawl(x + heading * long * 0.14, long * 0.74, slug, own[0]);
          for (const [k, dx] of [[0, -0.37], [1, -0.56]]) crawl(x + heading * long * dx, long * 0.235, { ...slug, build: k ? 'bumps' : 'skirt', gill: 'pom', mood: 1 }, own[1 + k]);
        } else if (act === 'rock') {
          crawl(x - heading * long * 0.08, long * 0.76, 'rock', own[0]);
          crawl(x + heading * long * 0.46, long * 0.26, { ...slugOf(3 + row, 1), gill: 'plume' }, own[1]);
        } else if (act === 'blue') {
          const blue = near(look, 215, 0.5);
          const gown: Gown = { main: blue, edge: light(look, blue, 0.55), trim: deep(look, blue, 0.4), spot: light(look, blue, 0.8) };
          // The sponge with a bite
          pen.at(x + heading * long * 0.52, ground(x + heading * long * 0.52) + 0.006, long * 0.3, (p) => {
            const lump: Trace = (c) => {
              traceSmooth(c, [[-0.42, 0.05], [-0.5, -0.36], [-0.32, -0.86], [0.02, -1], [0.36, -0.84], [0.5, -0.4], [0.42, 0.05]]);
              for (const [bx, by, r] of [[-0.42, -0.66, 0.2], [-0.5, -0.38, 0.17]]) {
                c.moveTo(bx + r, by);
                c.arc(bx, by, r, 0, TAU, true);
              }
            };
            p.ctx.save();
            p.form(blue, blobOf([[-0.42, 0.05], [-0.2, -0.3], [-0.2, -0.62], [-0.28, -0.84], [0.02, -1], [0.36, -0.84], [0.5, -0.4], [0.42, 0.05]]));
            p.clip(lump, () => {
              for (const [sx, sy, r] of [[0.05, -0.74, 0.09], [0.26, -0.52, 0.07], [0.02, -0.4, 0.06], [0.24, -0.2, 0.08], [-0.08, -0.14, 0.05]]) p.disc(deep(look, blue, 0.45), sx, sy, r, r * 0.8);
            });
            p.ctx.restore();
            for (const [cx, cy, r] of [[-0.52, -0.02, 0.06], [-0.68, 0.0, 0.045], [-0.4, 0.05, 0.05]]) p.ball(blue, cx, cy, r, r, 0, 0.02);
          }, 0, heading < 0, 0.035);
          crawl(x - heading * long * 0.08, long * 0.94, { gown, build: 'skirt', motif: 'spots', horn: 'club', gill: 'plume', mood: 0.2 }, own[0]);
        } else crawl(x, long * (act === 'train' ? 0.96 : 1), slugOf(act === 'train' ? 11 : act, own[3]), own[0]);
      }
    }
    // Bubbles and a few small fish that came to watch
    const cell = 0.3;
    for (let i = Math.floor(-w / cell) - 1; i <= w / cell + 1; i++) for (let j = Math.floor(-h / cell) - 1; j <= h / cell + 1; j++) {
      const own = rolls(place(4, i, j), 6);
      const [x, y] = [(i + own[1]) * cell, (j + own[2]) * cell];
      if (own[0] < 0.24 * reef) for (let k = 0; k < 3; k++) {
        pen.stroke(withAlpha(pale, 0.75), 0.0035, ballOf(x + Math.sin(k * 2 + own[3] * 6) * 0.014, y - k * 0.03, 0.006 + k * 0.0025));
      }
    }
    ctx.restore();
  },
};
