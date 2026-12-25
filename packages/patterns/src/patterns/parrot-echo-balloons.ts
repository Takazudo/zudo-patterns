import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'parrotSize', label: 'Parrot Size', type: 'slider', min: 0.75, max: 1.45, step: 0.05, defaultValue: 1 },
  { key: 'chatter', label: 'Chatter', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { key: 'nonsense', label: 'Nonsense', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

// ── The messages ────────────────────────────────
// A message is a chain of four drawings in a box from -0.5 to 0.5. Neighbours in a chain share their outline and their colours: only the meaning slips.

interface Inks {
  /** The colour that goes through the whole chain, then two helpers */
  a: string;
  b: string;
  c: string;
  dark: string;
  paper: string;
}
type Sketch = (pen: Pen, inks: Inks) => void;

const eyeAt = (pen: Pen, { dark, paper }: Inks, x: number, y: number, r: number) => {
  pen.disc(paper, x, y, r * 1.7);
  pen.disc(dark, x + r * 0.3, y, r);
};

const waves = (pen: Pen, color: string, y: number, from = -0.46, to = 0.46) =>
  pen.curve(color, 0.035, Array.from({ length: 9 }, (_, i): Dot => [mix(from, to, i / 8), y + (i % 2 ? 0.03 : -0.02)]));

/** Half a disc with its flat side down: umbrella, mushroom, jellyfish */
const dome = (rx: number, top: number, bottom: number, scallops = 0): Trace => (c) => {
  c.moveTo(-rx, bottom);
  c.bezierCurveTo(-rx, top - (bottom - top) * 0.28, rx, top - (bottom - top) * 0.28, rx, bottom);
  if (scallops === 0) c.quadraticCurveTo(0, bottom + 0.09, -rx, bottom);
  for (let i = 0; i < scallops; i++) {
    const [x0, x1] = [mix(rx, -rx, i / scallops), mix(rx, -rx, (i + 1) / scallops)];
    c.quadraticCurveTo((x0 + x1) / 2, bottom - 0.09, x1, bottom);
  }
  c.closePath();
};

/** A bow like a banana with both tips up */
const crescent: Trace = (c) => {
  c.moveTo(-0.45, -0.16);
  c.bezierCurveTo(-0.38, 0.42, 0.38, 0.42, 0.45, -0.16);
  c.bezierCurveTo(0.26, 0.1, -0.26, 0.1, -0.45, -0.16);
  c.closePath();
};

/** A long cone with its tip down: carrot, wafer, torch, bouquet */
const cone = (top: number, r = 0.2): Trace => (c) => {
  c.moveTo(-r, top);
  c.quadraticCurveTo(0, top - 0.05, r, top);
  c.lineTo(0.03, 0.46);
  c.quadraticCurveTo(0, 0.5, -0.03, 0.46);
  c.closePath();
};

const PUFF: readonly (readonly [number, number, number])[] = [[-0.26, 0.02, 0.15], [0.27, 0.03, 0.14], [-0.12, -0.13, 0.17], [0.12, -0.12, 0.18], [0, 0.06, 0.17]];
const puff = (y: number, size = 1): Trace[] => PUFF.map(([px, py, r]) => ballOf(px * size, py * size + y, r * size));

const ring = (count: number, r: number, draw: (x: number, y: number, angle: number, i: number) => void) => {
  for (let i = 0; i < count; i++) draw(...polar(r, (i / count) * TAU - 0.4), (i / count) * TAU - 0.4, i);
};

const CHAINS: readonly (readonly Sketch[])[] = [
  // Fish, boat, hat, volcano
  [
    (pen, inks) => {
      const { a, b, dark } = inks;
      pen.poly(b, [[-0.04, -0.16], [0.02, -0.4], [0.2, -0.16]]);
      pen.poly(a, [[-0.2, 0], [-0.48, -0.24], [-0.4, 0.01], [-0.48, 0.25]]);
      pen.blob(a, [[0.44, 0.02], [0.22, -0.21], [-0.1, -0.19], [-0.3, 0], [-0.1, 0.2], [0.22, 0.24]]);
      eyeAt(pen, inks, 0.25, -0.04, 0.035);
      pen.arc(dark, 0.028, 0.06, 0.02, 0.15, -0.9, 0.9);
      for (const x of [-0.06, -0.18]) pen.arc(b, 0.035, x - 0.06, 0.01, 0.1, -0.9, 0.9);
    },
    (pen, { a, b, c, dark }) => {
      pen.poly(b, [[-0.02, -0.44], [0.32, 0.02], [-0.02, 0.02]]);
      pen.poly(b, [[-0.08, -0.3], [-0.08, 0.02], [-0.3, 0.02]]);
      pen.line(dark, 0.035, [-0.05, -0.46], [-0.05, 0.08]);
      pen.form(a, (p) => {
        p.moveTo(-0.46, 0.06);
        p.lineTo(0.46, 0.06);
        p.quadraticCurveTo(0.34, 0.33, 0.18, 0.33);
        p.lineTo(-0.2, 0.33);
        p.quadraticCurveTo(-0.36, 0.3, -0.46, 0.06);
      });
      waves(pen, c, 0.39);
    },
    (pen, { a, b, c }) => {
      pen.ball(a, 0, 0.2, 0.46, 0.13);
      pen.form(a, (p) => {
        p.moveTo(-0.26, 0.19);
        p.quadraticCurveTo(-0.12, -0.1, -0.06, -0.44);
        p.quadraticCurveTo(0.14, -0.4, 0.2, -0.3);
        p.quadraticCurveTo(0.08, -0.3, 0.1, -0.2);
        p.quadraticCurveTo(0.2, 0.04, 0.26, 0.19);
        p.quadraticCurveTo(0, 0.28, -0.26, 0.19);
      });
      pen.poly(b, [[-0.25, 0.17], [-0.2, 0.05], [0, 0.1], [0.2, 0.05], [0.25, 0.17], [0, 0.23]]);
      pen.ball(c, 0.01, 0.155, 0.045);
    },
    (pen, { a, b, c, dark }) => {
      for (const [x, y, r] of [[0.02, -0.3, 0.08], [0.13, -0.38, 0.1], [-0.08, -0.4, 0.075]] as const) pen.ball(c, x, y, r);
      pen.poly(a, [[-0.47, 0.36], [-0.13, -0.17], [0.13, -0.17], [0.47, 0.36]]);
      pen.form(b, (p) => {
        p.moveTo(-0.14, -0.17);
        p.quadraticCurveTo(0, -0.24, 0.14, -0.17);
        p.lineTo(0.22, 0.08);
        p.quadraticCurveTo(0.16, 0.13, 0.12, 0);
        p.quadraticCurveTo(0.07, 0, 0.04, 0.22);
        p.quadraticCurveTo(-0.02, 0.27, -0.03, 0.06);
        p.quadraticCurveTo(-0.1, -0.02, -0.16, 0.05);
        p.quadraticCurveTo(-0.2, 0.02, -0.14, -0.17);
      });
      pen.line(dark, 0.028, [-0.26, 0.24], [-0.2, 0.14]);
      pen.line(dark, 0.028, [0.24, 0.29], [0.19, 0.2]);
    },
  ],
  // Umbrella, mushroom, jellyfish, air balloon
  [
    (pen, { a, b, dark }) => {
      pen.line(dark, 0.05, [0, -0.4], [0, 0.3]);
      pen.stroke(dark, 0.05, (p) => p.arc(0.08, 0.32, 0.08, Math.PI, 0, true));
      pen.form(a, dome(0.44, -0.34, 0.06, 4));
      pen.form(b, (p) => {
        p.moveTo(0, -0.33);
        p.quadraticCurveTo(-0.2, -0.24, -0.22, 0.06);
        p.quadraticCurveTo(-0.11, -0.03, 0, 0.06);
        p.closePath();
      });
      pen.form(b, (p) => {
        p.moveTo(0, -0.33);
        p.quadraticCurveTo(0.4, -0.3, 0.44, 0.06);
        p.quadraticCurveTo(0.33, -0.03, 0.22, 0.06);
        p.quadraticCurveTo(0.2, -0.24, 0, -0.33);
      });
    },
    (pen, inks) => {
      const { a, b, paper } = inks;
      pen.form(light(pen.look, b, 0.6), (p) => {
        p.moveTo(-0.13, 0);
        p.quadraticCurveTo(-0.08, 0.2, -0.19, 0.42);
        p.lineTo(0.19, 0.42);
        p.quadraticCurveTo(0.08, 0.2, 0.13, 0);
        p.closePath();
      });
      pen.form(a, dome(0.44, -0.34, 0.06));
      for (const [x, y, r] of [[-0.22, -0.1, 0.075], [0.02, -0.24, 0.07], [0.24, -0.08, 0.085], [0.02, -0.02, 0.05]] as const) pen.disc(paper, x, y, r, r * 0.85);
      pen.line(deep(pen.look, b, 0.2), 0.035, [-0.4, 0.43], [0.4, 0.43]);
    },
    (pen, inks) => {
      const { a, b, dark } = inks;
      for (const x of [-0.3, -0.15, 0, 0.15, 0.3]) pen.curve(b, 0.055, [[x, 0.02], [x + 0.05, 0.15], [x - 0.04, 0.28], [x + 0.03, 0.43]]);
      pen.form(a, dome(0.4, -0.34, 0.05));
      for (const x of [-0.13, 0.13]) eyeAt(pen, inks, x, -0.12, 0.034);
      pen.arc(dark, 0.028, 0, -0.07, 0.06, 0.4, Math.PI - 0.4);
    },
    (pen, { a, b, c, dark }) => {
      for (const x of [-1, 1]) pen.line(dark, 0.022, [x * 0.16, 0.12], [x * 0.08, 0.32]);
      const skin: Trace = (p) => {
        p.moveTo(-0.38, -0.16);
        p.bezierCurveTo(-0.38, -0.58, 0.38, -0.58, 0.38, -0.16);
        p.quadraticCurveTo(0.34, 0.06, 0.12, 0.18);
        p.lineTo(-0.12, 0.18);
        p.quadraticCurveTo(-0.34, 0.06, -0.38, -0.16);
      };
      pen.form(a, skin);
      pen.form(b, (p) => {
        p.moveTo(0, -0.47);
        p.bezierCurveTo(-0.22, -0.4, -0.2, 0, -0.06, 0.18);
        p.lineTo(0.06, 0.18);
        p.bezierCurveTo(0.2, 0, 0.22, -0.4, 0, -0.47);
      }, 0);
      pen.box(c, -0.11, 0.29, 0.22, 0.16, 0.03);
    },
  ],
  // Sun, flower, lion, big wheel
  [
    (pen, { a, b, dark }) => {
      ring(10, 0.35, (x, y, angle) => pen.at(x, y, 1, (p) => p.poly(b, [[-0.06, -0.085], [0.12, 0], [-0.06, 0.085]]), angle));
      pen.ball(a, 0, 0, 0.27);
      for (const x of [-0.09, 0.09]) pen.disc(dark, x, -0.05, 0.03, 0.04);
      pen.arc(dark, 0.03, 0, 0.02, 0.12, 0.35, Math.PI - 0.35);
    },
    (pen, { a, b, c, dark }) => {
      pen.curve(deep(pen.look, c, 0.15), 0.05, [[0, 0.1], [0.02, 0.32], [-0.02, 0.49]]);
      pen.blob(c, [[0, 0.44], [0.14, 0.32], [0.3, 0.36], [0.16, 0.45]]);
      ring(10, 0.25, (x, y, angle) => pen.ball(b, x, y - 0.07, 0.12, 0.075, angle));
      pen.ball(a, 0, -0.07, 0.17);
      for (const x of [-0.06, 0.06]) pen.disc(dark, x, -0.1, 0.022, 0.03);
      pen.arc(dark, 0.025, 0, -0.06, 0.07, 0.35, Math.PI - 0.35);
    },
    (pen, inks) => {
      const { a, b, dark } = inks;
      ring(10, 0.29, (x, y) => pen.ball(b, x, y, 0.13));
      pen.disc(b, 0, 0, 0.28);
      for (const x of [-0.2, 0.2]) pen.ball(a, x, -0.2, 0.075);
      pen.ball(a, 0, 0.01, 0.25);
      for (const x of [-0.1, 0.1]) eyeAt(pen, inks, x, -0.05, 0.028);
      pen.poly(dark, [[-0.055, 0.05], [0.055, 0.05], [0, 0.11]], 0);
      for (const x of [-1, 1]) pen.arc(dark, 0.025, x * 0.045, 0.11, 0.045, x < 0 ? 0.2 : 0, x < 0 ? Math.PI : Math.PI - 0.2);
    },
    (pen, { a, b, c, dark }) => {
      for (const x of [-1, 1]) pen.line(dark, 0.045, [0, 0], [x * 0.24, 0.47]);
      ring(10, 0.32, (x, y) => pen.line(dark, 0.018, [0, 0], [x, y]));
      pen.arc(dark, 0.075, 0, 0, 0.32);
      pen.arc(a, 0.045, 0, 0, 0.32);
      ring(10, 0.35, (x, y, _, i) => pen.box(i % 2 ? b : c, x - 0.065, y - 0.045, 0.13, 0.11, [0.01, 0.01, 0.05, 0.05]));
      pen.ball(a, 0, 0, 0.08);
    },
  ],
  // Banana, moon, croissant, long ship
  [
    (pen, { a, dark }) => {
      pen.form(a, crescent);
      pen.curve(deep(pen.look, a, 0.35), 0.028, [[-0.38, -0.02], [-0.2, 0.16], [0.04, 0.2], [0.26, 0.12]]);
      pen.box(dark, 0.4, -0.27, 0.085, 0.13, 0.02, 0);
      pen.disc(dark, -0.445, -0.15, 0.035);
      for (const [x, y] of [[-0.12, 0.12], [0.1, 0.13], [0.02, 0.1]] as const) pen.disc(deep(pen.look, a, 0.4), x, y, 0.022, 0.014);
    },
    (pen, { a, b, c, dark }) => {
      pen.at(0.06, 0.02, 1, (p) => p.form(a, crescent), 1.2);
      pen.arc(dark, 0.03, -0.12, -0.04, 0.05, 0.1, Math.PI - 0.1);
      pen.arc(dark, 0.025, -0.1, 0.12, 0.05, -0.2, 1.6);
      pen.disc(b, -0.17, 0.05, 0.045, 0.03);
      pen.form(b, (p) => {
        p.moveTo(0.16, -0.27);
        p.quadraticCurveTo(-0.02, -0.52, -0.2, -0.26);
        p.quadraticCurveTo(-0.36, -0.2, -0.38, 0);
        p.quadraticCurveTo(-0.26, -0.1, -0.12, -0.1);
        p.closePath();
      });
      pen.limb(c, [[-0.13, -0.1], [0.17, -0.27]], [0.04, 0.04]);
      pen.ball(c, -0.38, 0.03, 0.055);
    },
    (pen, { a, dark }) => {
      const roll = deep(pen.look, a, 0.4);
      pen.at(0, 0.04, 1, (p) => {
        p.form(a, crescent);
        for (const [x, y, r, turn] of [[-0.3, 0.05, 0.12, 0.9], [0.3, 0.05, 0.12, -0.9], [-0.15, 0.14, 0.15, 0.4], [0.15, 0.14, 0.15, -0.4], [0, 0.16, 0.15, 0]] as const) {
          p.ball(a, x, y, r * 0.82, r * 1.15, turn);
          p.at(x, y, 1, (q) => q.curve(roll, 0.022, [[-0.02, -r * 0.8], [0.03, 0], [-0.02, r * 0.8]]), turn);
        }
      }, Math.PI);
      for (const x of [-0.14, 0.02, 0.18]) pen.curve(dark, 0.022, [[x, 0.26], [x + 0.03, 0.31], [x - 0.02, 0.37], [x + 0.01, 0.43]]);
    },
    (pen, { a, b, c, dark, paper }) => {
      pen.line(dark, 0.035, [0.02, -0.46], [0.02, 0.1]);
      const sail = blobOf([[-0.2, -0.38], [0.22, -0.38], [0.27, -0.18], [0.22, 0.02], [-0.2, 0.02], [-0.15, -0.18]]);
      pen.form(paper, sail);
      pen.clip(sail, () => {
        for (const x of [-0.15, 0.02, 0.19]) pen.flat(b, x - 0.03, -0.45, 0.085, 0.55);
      });
      pen.at(0, 0.1, 1, (p) => p.form(a, crescent));
      pen.ball(a, 0.42, -0.13, 0.075, 0.06);
      pen.disc(dark, 0.44, -0.145, 0.016);
      pen.curve(deep(pen.look, a, 0.1), 0.045, [[-0.44, -0.04], [-0.47, -0.14], [-0.39, -0.17], [-0.38, -0.1]]);
      for (const x of [-0.22, -0.07, 0.08, 0.23]) pen.ball(x === -0.07 || x === 0.23 ? b : c, x, 0.17 - x * x, 0.07);
      waves(pen, dark, 0.41);
    },
  ],
  // Apple, strawberry, ladybird, car
  [
    (pen, { a, c, dark, paper }) => {
      pen.blob(a, [[0, -0.18], [0.2, -0.26], [0.39, -0.1], [0.36, 0.18], [0.16, 0.42], [0, 0.38], [-0.16, 0.42], [-0.36, 0.18], [-0.39, -0.1], [-0.2, -0.26]]);
      pen.curve(dark, 0.045, [[0, -0.17], [0.02, -0.3], [0.07, -0.42]]);
      pen.blob(c, [[0.05, -0.27], [0.18, -0.42], [0.36, -0.4], [0.22, -0.27]]);
      pen.at(-0.23, -0.02, 1, (p) => p.disc(light(p.look, paper, 0.4), 0, 0, 0.045, 0.1), 0.3);
    },
    (pen, { a, c, paper }) => {
      pen.blob(a, [[0, -0.2], [0.24, -0.24], [0.37, -0.06], [0.26, 0.2], [0, 0.45], [-0.26, 0.2], [-0.37, -0.06], [-0.24, -0.24]]);
      for (const [x, y] of [[-0.22, -0.02], [0, 0], [0.22, -0.02], [-0.12, 0.13], [0.12, 0.13], [0, 0.26]] as const) pen.disc(paper, x, y, 0.024, 0.038);
      pen.poly(c, [[0, -0.36], [0.07, -0.26], [0.27, -0.33], [0.2, -0.2], [0.3, -0.1], [0.12, -0.13], [0, -0.02], [-0.12, -0.13], [-0.3, -0.1], [-0.2, -0.2], [-0.27, -0.33], [-0.07, -0.26]]);
    },
    (pen, inks) => {
      const { a, dark } = inks;
      for (const x of [-0.2, 0.02, 0.24]) pen.line(dark, 0.05, [x, 0.2], [x - 0.04, 0.38]);
      for (const x of [0.36, 0.44]) pen.curve(dark, 0.028, [[0.34, -0.1], [x, -0.24], [x + 0.03, -0.32]]);
      pen.ball(dark, 0.33, 0.06, 0.15, 0.16, 0, 0);
      eyeAt(pen, inks, 0.37, 0, 0.03);
      const shell = dome(0.34, -0.3, 0.23);
      pen.at(-0.08, 0, 1, (p) => {
        p.form(a, shell);
        for (const [x, y, r] of [[-0.18, 0.02, 0.06], [0.02, -0.18, 0.065], [0.04, 0.09, 0.055], [0.2, -0.03, 0.055]] as const) p.disc(dark, x, y, r);
      });
    },
    (pen, inks) => {
      const { a, b, c, dark, paper } = inks;
      const shell = dome(0.3, -0.3, 0.14);
      pen.form(a, [(p) => {
        p.moveTo(-0.47, 0.24);
        p.quadraticCurveTo(-0.46, 0.04, -0.3, 0.02);
        p.lineTo(0.3, 0.02);
        p.quadraticCurveTo(0.47, 0.04, 0.47, 0.24);
        p.closePath();
      }, shell]);
      pen.form(light(pen.look, c, 0.5), (p) => {
        p.moveTo(-0.23, 0);
        p.quadraticCurveTo(-0.19, -0.2, -0.03, -0.24);
        p.lineTo(-0.03, 0);
        p.closePath();
        p.moveTo(0.23, 0);
        p.quadraticCurveTo(0.19, -0.2, 0.03, -0.24);
        p.lineTo(0.03, 0);
        p.closePath();
      });
      pen.disc(b, 0.42, 0.13, 0.035, 0.05);
      for (const x of [-0.25, 0.25]) {
        pen.ball(dark, x, 0.25, 0.13, 0.13, 0, 0);
        pen.disc(paper, x, 0.25, 0.06);
      }
    },
  ],
  // Carrot, ice cream, torch, bouquet
  [
    (pen, { a, c }) => {
      for (const [x, y] of [[-0.17, -0.38], [0, -0.47], [0.17, -0.38]] as const) pen.limb(c, [[0, -0.12], [x * 0.7, y * 0.7], [x, y]], [0.03, 0.055, 0.025]);
      pen.form(a, cone(-0.13));
      for (const [x, y, w] of [[-0.15, 0, 0.12], [0.05, 0.1, 0.1], [-0.1, 0.2, 0.1]] as const) pen.line(deep(pen.look, a, 0.4), 0.028, [x, y], [x + w, y + 0.01]);
    },
    (pen, { a, b, c }) => {
      const wafer = cone(-0.08);
      pen.form(a, wafer);
      pen.clip(wafer, () => {
        for (const k of [-2, -1, 0, 1, 2, 3]) for (const side of [-1, 1]) pen.line(deep(pen.look, a, 0.35), 0.022, [side * (k * 0.11 - 0.3), -0.1], [side * (k * 0.11), 0.4]);
      });
      pen.ball(b, 0, -0.12, 0.22, 0.13);
      pen.ball(light(pen.look, b, 0.5), 0.01, -0.25, 0.165, 0.11);
      pen.ball(b, 0, -0.36, 0.1, 0.08);
      pen.ball(c, 0.02, -0.45, 0.045);
    },
    (pen, { a, b, c, dark }) => {
      pen.form(b, (p) => {
        p.moveTo(-0.17, -0.1);
        p.quadraticCurveTo(-0.28, -0.26, -0.14, -0.4);
        p.quadraticCurveTo(-0.1, -0.3, -0.04, -0.3);
        p.quadraticCurveTo(0, -0.42, 0.06, -0.49);
        p.quadraticCurveTo(0.08, -0.36, 0.17, -0.3);
        p.quadraticCurveTo(0.27, -0.2, 0.17, -0.1);
        p.closePath();
      });
      pen.form(c, (p) => {
        p.moveTo(-0.08, -0.1);
        p.quadraticCurveTo(-0.1, -0.24, 0.02, -0.32);
        p.quadraticCurveTo(0.14, -0.2, 0.08, -0.1);
        p.closePath();
      }, 0);
      pen.form(a, cone(-0.06));
      pen.limb(a, [[-0.2, -0.07], [0.2, -0.07]], [0.05, 0.05]);
      pen.line(dark, 0.03, [-0.13, 0.12], [0.13, 0.12]);
      pen.line(dark, 0.03, [-0.1, 0.2], [0.1, 0.2]);
    },
    (pen, { a, b, c, paper }) => {
      for (const [x, y] of [[-0.28, -0.1], [0.28, -0.1], [-0.14, -0.4], [0.16, -0.4]] as const) pen.blob(c, [[0, -0.05], [x * 0.8 - y * 0.2, y * 0.6], [x, y], [x * 0.6 + y * 0.2, y * 0.8]]);
      for (const [x, y, k] of [[-0.18, -0.2, 0], [0.18, -0.2, 1], [0, -0.33, 0], [0, -0.13, 1]] as const) {
        const petal = k ? b : light(pen.look, a, 0.45);
        pen.form(petal, Array.from({ length: 5 }, (_, i) => ballOf(...polar(0.065, i * 1.2566 - 0.6, x, y), 0.055)));
        pen.disc(k ? paper : b, x, y, 0.035);
      }
      pen.form(a, cone(-0.03, 0.24));
      pen.poly(light(pen.look, a, 0.4), [[-0.24, -0.04], [0.06, 0.4], [0.24, -0.04], [0.02, 0.06]]);
      pen.ball(b, 0.01, 0.27, 0.05, 0.035);
    },
  ],
  // Cloud, sheep, popcorn, cook's hat
  [
    (pen, { a, b }) => {
      pen.form(light(pen.look, b, 0.72), puff(-0.1, 1.08), pen.rim * 1.4);
      for (const [x, y] of [[-0.24, 0.24], [-0.06, 0.32], [0.12, 0.24], [0.28, 0.33]] as const) pen.form(a, (p) => {
        p.moveTo(x + 0.03, y - 0.1);
        p.quadraticCurveTo(x + 0.07, y + 0.05, x, y + 0.06);
        p.quadraticCurveTo(x - 0.06, y + 0.03, x + 0.03, y - 0.1);
      });
    },
    (pen, inks) => {
      const { a, b, dark } = inks;
      for (const x of [-0.24, -0.1, 0.1, 0.22]) pen.line(dark, 0.06, [x, 0.14], [x, 0.4]);
      pen.form(light(pen.look, b, 0.72), puff(-0.02, 1.08), pen.rim * 1.4);
      pen.ball(a, 0.44, -0.12, 0.05, 0.08, 1.1);
      pen.ball(a, 0.35, -0.04, 0.1, 0.13, -0.35);
      eyeAt(pen, inks, 0.37, -0.07, 0.024);
      pen.arc(dark, 0.022, 0.37, 0.01, 0.04, 0.4, 2);
    },
    (pen, { a, b, paper }) => {
      pen.form(light(pen.look, b, 0.72), puff(-0.14, 0.94), pen.rim * 1.4);
      const tub = polyOf([[-0.3, -0.06], [0.3, -0.06], [0.22, 0.44], [-0.22, 0.44]]);
      pen.form(paper, tub);
      for (const i of [-2, 0, 2]) pen.facet(a, [i * 0.12 - 0.06, -0.06], [i * 0.12 + 0.06, -0.06], [i * 0.088 + 0.044, 0.44], [i * 0.088 - 0.044, 0.44]);
      for (const [x, y] of [[-0.4, 0.38], [0.38, 0.28]] as const) pen.form(light(pen.look, b, 0.72), [ballOf(x, y, 0.045), ballOf(x + 0.05, y + 0.02, 0.04), ballOf(x + 0.01, y + 0.05, 0.04)]);
    },
    (pen, { a, b, dark }) => {
      pen.form(light(pen.look, b, 0.72), [...puff(-0.17, 0.98), boxOf(-0.21, -0.12, 0.42, 0.24)], pen.rim * 1.4);
      for (const x of [-0.09, 0.03, 0.13]) pen.line(deep(pen.look, b, 0.05), 0.02, [x, -0.06], [x - 0.01, 0.06]);
      pen.limb(a, [[-0.22, 0.12], [0.22, 0.12]], [0.055, 0.055]);
      pen.form(dark, (p) => {
        p.moveTo(0, 0.31);
        p.bezierCurveTo(0.1, 0.22, 0.2, 0.36, 0.33, 0.25);
        p.bezierCurveTo(0.3, 0.46, 0.08, 0.46, 0, 0.36);
        p.bezierCurveTo(-0.08, 0.46, -0.3, 0.46, -0.33, 0.25);
        p.bezierCurveTo(-0.2, 0.36, -0.1, 0.22, 0, 0.31);
      }, 0);
    },
  ],
  // House, robot, bus, suitcase
  [
    (pen, { a, b, c, dark }) => {
      pen.box(dark, 0.14, -0.42, 0.09, 0.2, 0, 0);
      pen.box(b, -0.3, -0.12, 0.6, 0.54, 0.02);
      pen.poly(a, [[-0.42, -0.09], [0, -0.46], [0.42, -0.09]]);
      for (const x of [-0.21, 0.07]) pen.box(c, x, 0, 0.14, 0.13, 0.015);
      pen.box(a, -0.075, 0.2, 0.15, 0.22, [0.07, 0.07, 0, 0]);
    },
    (pen, inks) => {
      const { a, b, c, dark, paper } = inks;
      pen.line(dark, 0.035, [0, -0.24], [0, -0.38]);
      pen.ball(c, 0, -0.41, 0.06);
      for (const x of [-1, 1]) pen.box(b, x * 0.36 - 0.05, -0.02, 0.1, 0.2, 0.03);
      pen.box(a, -0.31, -0.24, 0.62, 0.6, 0.06);
      for (const x of [-0.14, 0.14]) {
        pen.ball(c, x, -0.05, 0.09);
        pen.disc(dark, x + 0.02, -0.05, 0.035);
      }
      pen.box(paper, -0.18, 0.15, 0.36, 0.12, 0.02);
      for (const x of [-0.09, 0, 0.09]) pen.line(dark, 0.022, [x, 0.15], [x, 0.27]);
    },
    (pen, { a, b, c, dark, paper }) => {
      for (const x of [-0.27, 0.13]) pen.box(dark, x, 0.3, 0.14, 0.16, 0.03, 0);
      for (const x of [-1, 1]) pen.box(dark, x * 0.39 - 0.03, -0.16, 0.06, 0.15, 0.02, 0);
      pen.box(a, -0.33, -0.4, 0.66, 0.77, [0.12, 0.12, 0.05, 0.05]);
      pen.box(light(pen.look, c, 0.55), -0.26, -0.24, 0.52, 0.28, 0.04);
      pen.line(dark, 0.025, [0, -0.24], [0, 0.04]);
      pen.flat(b, -0.33, 0.08, 0.66, 0.05);
      for (const x of [-0.2, 0.2]) pen.ball(paper, x, 0.22, 0.07);
      pen.line(dark, 0.03, [-0.08, 0.22], [0.08, 0.22]);
    },
    (pen, { a, b, c, dark, paper }) => {
      pen.stroke(dark, 0.06, (p) => p.roundRect(-0.13, -0.38, 0.26, 0.2, 0.06));
      pen.box(a, -0.42, -0.24, 0.84, 0.62, 0.08);
      for (const x of [-0.27, 0.19]) pen.flat(b, x, -0.23, 0.08, 0.6);
      for (const x of [-0.23, 0.23]) pen.ball(paper, x, -0.06, 0.05);
      pen.ball(c, 0.02, 0.17, 0.09);
      pen.poly(paper, [[-0.14, -0.14], [0.1, -0.17], [0.12, -0.02], [-0.12, 0.01]], 0.02);
    },
  ],
  // Snail, elephant, teapot, watering can
  [
    (pen, inks) => {
      const { a, b, dark } = inks;
      for (const x of [0.38, 0.47]) pen.line(dark, 0.028, [0.37, -0.1], [x, -0.34]);
      pen.form(b, (p) => {
        p.moveTo(-0.48, 0.36);
        p.quadraticCurveTo(-0.1, 0.14, 0.2, 0.14);
        p.quadraticCurveTo(0.25, -0.02, 0.27, -0.12);
        p.quadraticCurveTo(0.37, -0.25, 0.46, -0.08);
        p.quadraticCurveTo(0.44, 0.3, 0.3, 0.36);
        p.closePath();
      });
      eyeAt(pen, inks, 0.38, -0.08, 0.022);
      pen.ball(a, -0.07, -0.03, 0.29);
      pen.curve(dark, 0.035, Array.from({ length: 13 }, (_, i): Dot => polar(0.25 - i * 0.019, i * 0.9 + 0.6, -0.07, -0.03)));
    },
    (pen, inks) => {
      const { a, b, dark } = inks;
      pen.curve(dark, 0.028, [[-0.34, -0.05], [-0.43, 0.04], [-0.42, 0.16]]);
      for (const x of [-0.24, -0.1, 0.06]) pen.box(a, x - 0.055, 0.12, 0.12, 0.28, 0.04);
      pen.form(a, [ballOf(-0.09, -0.01, 0.28, 0.24), ballOf(0.16, -0.08, 0.17), limbOf([[0.22, -0.06], [0.34, 0.12], [0.42, -0.06], [0.4, -0.26]], [0.1, 0.065, 0.05, 0.045])]);
      pen.ball(b, 0.06, -0.08, 0.12, 0.16, 0.2);
      eyeAt(pen, inks, 0.23, -0.12, 0.024);
    },
    (pen, { a, b, c, dark }) => {
      pen.stroke(dark, 0.115, (p) => p.arc(-0.33, 0.02, 0.12, 1, 5.3));
      pen.stroke(a, 0.06, (p) => p.arc(-0.33, 0.02, 0.12, 1, 5.3));
      pen.form(a, [ballOf(-0.05, 0.05, 0.3, 0.26), limbOf([[0.18, 0.12], [0.32, 0.03], [0.43, -0.2]], [0.09, 0.055, 0.04])]);
      pen.box(a, -0.17, 0.27, 0.24, 0.08, 0.02);
      pen.ball(b, -0.05, -0.19, 0.17, 0.06);
      pen.ball(c, -0.05, -0.28, 0.05);
      for (const x of [-0.18, -0.05, 0.08]) pen.disc(b, x, 0.08, 0.042);
    },
    (pen, { a, b, c, dark }) => {
      pen.stroke(dark, 0.115, (p) => p.arc(-0.1, -0.14, 0.2, Math.PI * 0.75, Math.PI * 1.95));
      pen.stroke(b, 0.06, (p) => p.arc(-0.1, -0.14, 0.2, Math.PI * 0.75, Math.PI * 1.95));
      pen.form(a, [boxOf(-0.36, -0.08, 0.48, 0.46, 0.05), limbOf([[0.08, 0.26], [0.36, -0.16]], [0.06, 0.035])]);
      pen.at(0.385, -0.2, 1, (p) => p.ball(b, 0, 0, 0.045, 0.1), -0.55);
      pen.flat(b, -0.36, 0.08, 0.48, 0.07);
      for (const [x, y] of [[0.4, 0.04], [0.47, 0.16], [0.36, 0.22], [0.44, 0.33]] as const) pen.disc(c, x, y, 0.026, 0.042);
    },
  ],
  // Lolly, racket, magnifier, banjo
  [
    (pen, { a, b, c, paper }) => pen.at(0, 0, 1, (p) => {
      p.box(b, -0.03, 0.08, 0.06, 0.44, 0.02);
      p.ball(a, 0, -0.18, 0.27);
      p.curve(paper, 0.055, Array.from({ length: 13 }, (_, i): Dot => polar(0.22 - i * 0.017, i * 0.85, 0, -0.18)));
      for (const x of [-1, 1]) p.poly(c, [[0, 0.17], [x * 0.14, 0.09], [x * 0.14, 0.25]]);
    }, 0.6),
    (pen, { a, b, paper, dark }) => pen.at(0, 0, 1, (p) => {
      p.box(b, -0.045, 0.2, 0.09, 0.32, 0.03);
      p.poly(a, [[-0.13, 0.03], [0.13, 0.03], [0.035, 0.24], [-0.035, 0.24]]);
      const net = ballOf(0, -0.18, 0.23, 0.27);
      p.form(paper, net);
      p.clip(net, () => {
        for (const k of [-2, -1, 0, 1, 2]) {
          p.line(dark, 0.016, [k * 0.085, -0.5], [k * 0.085, 0.12]);
          p.line(dark, 0.016, [-0.25, k * 0.095 - 0.18], [0.25, k * 0.095 - 0.18]);
        }
      });
      p.stroke(a, 0.06, net);
    }, 0.6),
    (pen, inks) => pen.at(0, 0, 1, (p) => {
      const { a, b, c, dark } = inks;
      p.box(b, -0.055, 0.14, 0.11, 0.38, 0.05);
      p.ball(light(p.look, c, 0.65), 0, -0.18, 0.26);
      p.at(0, -0.17, 1, (q) => {
        for (const x of [-0.09, 0, 0.09]) q.line(dark, 0.022, [x, -0.1], [x, 0.1]);
        q.form(dark, [ballOf(-0.1, 0, 0.055, 0.04), ballOf(0, 0, 0.05, 0.04), ballOf(0.1, 0, 0.055, 0.05)], 0);
      }, -0.6);
      p.arc(a, 0.075, 0, -0.18, 0.26);
      p.arc(light(p.look, c, 0.95), 0.03, 0, -0.18, 0.18, 3.4, 4.3);
    }, 0.6),
    (pen, { a, b, c, paper, dark }) => pen.at(0, 0, 1, (p) => {
      p.ball(a, 0, 0.17, 0.27);
      p.ball(paper, 0, 0.17, 0.2);
      for (const y of [-0.42, -0.34]) for (const x of [-1, 1]) p.disc(c, x * 0.085, y, 0.03);
      p.box(b, -0.05, -0.5, 0.1, 0.62, 0.02);
      for (const x of [-0.022, 0.022]) p.line(dark, 0.014, [x, -0.44], [x, 0.28]);
      p.line(dark, 0.04, [-0.07, 0.29], [0.07, 0.29]);
    }, 0.6),
  ],
];

// ── Balloons ────────────────────────────────

type Pose = 'talk' | 'whisper' | 'doubt' | 'shout' | 'eat';

/** Points of a closed line about the origin, drawn from its radius at every angle */
const roundOf = (count: number, radius: (angle: number, i: number) => Dot): Dot[] => Array.from({ length: count }, (_, i) => radius((i / count) * TAU, i));

/** The balloon of a mood with its middle at the origin. `tip` is the beak it comes from. */
function drawBalloon(pen: Pen, pose: Pose, paper: string, tip: Dot, own: readonly number[]) {
  const { look, pixel } = pen;
  const [rx, ry] = [0.27, 0.2];
  const root: Dot = [tip[0] * 0.35 - 0.02, ry * 0.72];
  const spike: Trace = (c) => {
    c.moveTo(root[0] - 0.055, root[1]);
    c.quadraticCurveTo(root[0] - 0.02, mix(root[1], tip[1], 0.6), ...tip);
    c.quadraticCurveTo(root[0] + 0.06, mix(root[1], tip[1], 0.5), root[0] + 0.055, root[1]);
    c.closePath();
  };
  if (pose === 'whisper') {
    const shape = ballOf(0, 0, rx * 0.94, ry * 0.94);
    pen.form(paper, [shape, spike], 0);
    const { ctx } = pen;
    ctx.save();
    ctx.setLineDash(pixel > 45 ? [0.034, 0.03] : [0.06, 0.05]);
    pen.stroke(look.ink, 0.013, shape);
    ctx.restore();
    for (const [t, r] of [[0.3, 0.022], [0.62, 0.016], [0.9, 0.011]] as const) pen.disc(look.ink, ...between(root, tip, t), r * 0.7);
    return;
  }
  if (pose === 'doubt') {
    const wave = blobOf(roundOf(36, (angle, i) => {
      const r = 1 + 0.07 * Math.cos((i % 4) * (Math.PI / 2) + own[0] * TAU);
      return [Math.cos(angle) * rx * r, Math.sin(angle) * ry * r];
    }));
    const [dx, dy] = [tip[0] - root[0], tip[1] - root[1]];
    const wiggle = (t: number, by: number): Dot => [root[0] + dx * t + by, root[1] + dy * t];
    pen.form(paper, [wave, limbOf([root, wiggle(0.35, 0.03), wiggle(0.7, -0.025), tip], [0.045, 0.026, 0.017, 0.004], pixel > 70 ? 5 : 3)]);
    return;
  }
  if (pose === 'shout') {
    const spikes = 15;
    const star = polyOf(roundOf(spikes * 2, (angle, i) => {
      const r = i % 2 ? 0.93 : 1.2 + 0.2 * frac(own[1] * 13 + i * 0.37);
      return [Math.cos(angle) * rx * r, Math.sin(angle) * ry * r];
    }));
    pen.form(paper, [star, polyOf([[root[0] - 0.07, root[1]], tip, [root[0] + 0.07, root[1]]])], pen.rim * 1.5);
    return;
  }
  if (pose === 'eat') {
    // A line from the middle outwards ends early where a bite was taken.
    const bites: readonly (readonly [number, number, number])[] = [[0.11, 0.2, 0.078], [0.2, 0.14, 0.07], [0.02, 0.215, 0.055]];
    pen.form(paper, polyOf(roundOf(pixel > 45 ? 72 : 36, (angle) => {
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      let far = 1 / Math.hypot(cos / rx, sin / ry);
      for (const [x, y, r] of bites) {
        const along = cos * x + sin * y;
        const inside = along * along - (x * x + y * y - r * r);
        if (along > 0 && inside > 0) far = Math.min(far, along - Math.sqrt(inside));
      }
      return [cos * far, sin * far];
    })));
    return;
  }
  const square = own[2] < 0.35;
  pen.form(paper, [square ? boxOf(-rx * 0.96, -ry * 0.94, rx * 1.92, ry * 1.88, 0.07) : ballOf(0, 0, rx, ry), spike]);
}

// ── Parrots. The feet stand at the origin, the head is half a unit above. ──────────────

interface Coat {
  body: string;
  belly: string;
  head: string;
  /** Bare or coloured skin round the eye, and a spot on the cheek */
  face: string | null;
  cheek: string | null;
  /** Shoulder, middle and long feathers */
  wing: readonly [string, string, string];
  tail: readonly [string, string];
  beak: string;
  crest: 'none' | 'fan' | 'tuft' | 'wild';
  crestColor: string;
  mark: 'none' | 'scales' | 'bars' | 'specks' | 'stripes';
  length: number;
  plump: number;
  size: number;
}

function coatsOf(look: Look): Coat[] {
  const { night, single } = look;
  const hue = (at: number, day: number, dark = day) => near(look, at, night ? dark : day);
  const grey = (at: number) => lerpColor(toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 220), at), lerpColor(look.ink, look.pale, at), 0.72);
  const red = hue(4, 0.5, 0.58);
  const gold = hue(46, 0.82, 0.84);
  const blue = hue(212, 0.44, 0.58);
  const green = hue(125, 0.5, 0.58);
  const orange = hue(24, 0.66, 0.7);
  const violet = hue(285, 0.4, 0.52);
  const snow = grey(0.96);
  const soot = grey(night ? 0.3 : 0.16);
  const horn = grey(night ? 0.42 : 0.3);
  const ivory = hue(40, 0.92);
  const base = { face: null, cheek: null, crest: 'none', crestColor: gold, mark: 'none', length: 0.3, plump: 1, size: 1 } as const;
  return [
    { ...base, body: red, belly: red, head: red, face: snow, wing: [red, gold, blue], tail: [red, blue], beak: ivory, mark: 'stripes', length: 0.44, size: 1.08 },
    { ...base, body: blue, belly: gold, head: blue, face: snow, wing: [blue, deep(look, blue, 0.2), deep(look, blue, 0.4)], tail: [blue, gold], beak: soot, mark: 'stripes', length: 0.44, size: 1.08 },
    { ...base, body: snow, belly: snow, head: snow, wing: [snow, grey(0.86), grey(0.76)], tail: [snow, gold], beak: horn, crest: 'fan', length: 0.2, plump: 1.12, size: 1.04 },
    { ...base, body: grey(0.6), belly: grey(0.76), head: grey(0.68), face: snow, wing: [grey(0.6), grey(0.5), grey(0.36)], tail: [red, deep(look, red, 0.25)], beak: soot, mark: 'scales', length: 0.19, plump: 1.08 },
    { ...base, body: grey(0.7), belly: grey(0.84), head: gold, cheek: orange, wing: [snow, grey(0.62), grey(0.48)], tail: [grey(0.56), grey(0.74)], beak: horn, crest: 'tuft', length: 0.38, plump: 0.88, size: 0.93 },
    { ...base, body: green, belly: light(look, green, 0.3), head: gold, cheek: blue, wing: [gold, green, deep(look, green, 0.45)], tail: [blue, green], beak: orange, mark: 'bars', length: 0.38, plump: 0.9, size: 0.9 },
    { ...base, body: green, belly: light(look, green, 0.25), head: orange, face: snow, wing: [green, deep(look, green, 0.25), blue], tail: [blue, orange], beak: red, length: 0.14, plump: 1.22, size: 0.88 },
    { ...base, body: green, belly: orange, head: blue, wing: [green, deep(look, green, 0.2), deep(look, blue, 0.2)], tail: [green, gold], beak: red, mark: 'bars', length: 0.34, size: 0.96 },
    { ...base, body: violet, belly: blue, head: red, wing: [red, violet, blue], tail: [red, orange], beak: soot, length: 0.24, plump: 1.08 },
    { ...base, body: hue(95, 0.56, 0.6), belly: hue(75, 0.76, 0.76), head: hue(85, 0.68, 0.7), face: hue(60, 0.86), wing: [hue(95, 0.56, 0.6), hue(105, 0.44, 0.5), hue(115, 0.34, 0.42)], tail: [hue(105, 0.42, 0.5), hue(75, 0.7)], beak: grey(0.8), mark: 'specks', length: 0.17, plump: 1.34, size: 1.02 },
    { ...base, body: single ? grey(0.4) : hue(228, 0.34, 0.5), belly: hue(228, 0.42, 0.56), head: hue(228, 0.36, 0.52), cheek: gold, wing: [hue(228, 0.34, 0.5), hue(228, 0.27, 0.42), hue(228, 0.2, 0.34)], tail: [hue(228, 0.32, 0.46), hue(228, 0.5, 0.62)], beak: soot, length: 0.46, size: 1.1 },
    { ...base, body: soot, belly: grey(night ? 0.4 : 0.26), head: soot, cheek: red, wing: [soot, grey(night ? 0.38 : 0.24), grey(night ? 0.24 : 0.1)], tail: [soot, red], beak: horn, crest: 'wild', crestColor: soot, length: 0.24, size: 1.04 },
  ];
}

/** Feathers of an open wing, fanned round a shoulder; `angle` is where the middle one points. */
function drawFan(pen: Pen, { wing }: Coat, x: number, y: number, angle: number, long: number, most = 5) {
  const count = pen.pixel > 45 ? most : Math.min(most, 4);
  for (let i = 0; i < count; i++) {
    const at = angle + (i / (count - 1) - 0.5) * 1.35;
    const far = long * (1 - 0.32 * Math.abs(i / (count - 1) - 0.42));
    pen.limb(wing[2 - (i % 2)], [polar(long * 0.2, at, x, y), polar(far * 0.72, at + 0.03, x, y), polar(far * 1.08, at + 0.16, x, y)], [0.022, 0.038, 0.01]);
  }
  const at = (far: number, turn: number) => polar(long * far, angle + turn, x, y);
  pen.blob(wing[0], [at(-0.1, 0), at(0.24, -1), at(0.56, -0.5), at(0.5, -0.2), at(0.63, 0.02), at(0.5, 0.24), at(0.54, 0.52), at(0.24, 1)]);
}

interface Face {
  open: number;
  eye: 'wide' | 'half' | 'happy' | 'squeezed' | 'doubt';
  /** Where the pupil goes */
  gaze: Dot;
  crest: number;
}

/** A head about the origin that looks to the right */
function drawParrotHead(pen: Pen, coat: Coat, { open, eye, gaze, crest }: Face) {
  const { look, pixel } = pen;
  const { ink, pale } = look;
  const { head, face, cheek, beak, crestColor, mark } = coat;
  if (coat.crest === 'fan') for (let i = 0; i < 5; i++) {
    const at = mix(-2.75, -1.5 - crest * 0.1, i / 4) + (1 - crest) * -0.25;
    const long = 0.17 + 0.05 * crest - Math.abs(i - 2.4) * 0.014;
    pen.limb(crestColor, [polar(0.05, at, -0.01, -0.03), polar(long * 0.72, at, -0.01, -0.03), polar(long + 0.04, at + 0.32, -0.01, -0.03)], [0.026, 0.026, 0.012]);
  }
  if (coat.crest === 'tuft') for (let i = 0; i < 3; i++) {
    const at = -1.62 - i * 0.24 - (1 - crest) * 0.25;
    pen.limb(i === 1 ? coat.wing[1] : head, [polar(0.07, at), polar(0.17, at), polar(0.25 - i * 0.02, at - 0.35)], [0.026, 0.016, 0.006]);
  }
  if (coat.crest === 'wild') for (let i = 0; i < 7; i++) {
    const at = mix(-2.9, -1.35, i / 6);
    pen.limb(i % 2 ? lerpColor(crestColor, pale, 0.18) : crestColor, [polar(0.06, at), polar(0.16 + (i % 3) * 0.02, at), polar(0.23 + (i % 3) * 0.035 + crest * 0.03, at - 0.28)], [0.022, 0.014, 0.005]);
  }
  pen.ball(head, 0, 0, 0.112, 0.11);
  if (face) {
    pen.patch(face, [[0.095, -0.035], [0.05, -0.065], [0.0, -0.045], [-0.02, 0.01], [0.02, 0.065], [0.075, 0.06]]);
    if (mark === 'stripes' && pixel > 60) for (const y of [0.018, 0.036, 0.054]) pen.line(deep(look, head, 0.1), 0.006, [0.0 + y * 0.3, y], [0.062, y - 0.004]);
  }
  if (cheek) pen.disc(cheek, 0.02, 0.05, 0.034, 0.03);
  if (coat.crest === 'none' && mark === 'bars' && pixel > 60) for (const x of [-0.05, -0.072, -0.092]) pen.arc(deep(look, head, 0.5), 0.008, x + 0.09, 0, 0.09, 2.7, 3.7);
  // Mouth, then the lower and the upper half of the beak
  if (open > 0.1) pen.facet(deep(look, near(look, 0, 0.5), 0.3), [0.07, -0.02], [0.13, -0.02 - open * 0.03], [0.12, 0.05 + open * 0.07], [0.06, 0.06]);
  pen.at(0.07, 0.035, 1, (p) => p.form(deep(look, beak, 0.12), (c) => {
    c.moveTo(-0.012, -0.012);
    c.quadraticCurveTo(0.06, 0.002, 0.08, 0.034);
    c.quadraticCurveTo(0.03, 0.062, -0.016, 0.03);
    c.closePath();
  }), open * 0.62);
  pen.at(0.075, -0.02, 1, (p) => p.form(beak, (c) => {
    c.moveTo(-0.008, -0.062);
    c.bezierCurveTo(0.09, -0.085, 0.145, -0.01, 0.108, 0.098);
    c.quadraticCurveTo(0.088, 0.05, 0.012, 0.05);
    c.quadraticCurveTo(-0.022, 0, -0.008, -0.062);
  }), -open * 0.36);
  // Eye
  const [ex, ey] = [0.035, -0.03];
  if (eye === 'happy' || eye === 'squeezed') {
    const line = distinct(face ?? head, [ink, pale]);
    if (eye === 'happy') pen.arc(line, 0.013, ex, ey + 0.012, 0.022, Math.PI * 1.1, Math.PI * 1.9);
    else pen.line(line, 0.013, [ex - 0.022, ey - 0.02], [ex + 0.016, ey], [ex - 0.022, ey + 0.018]);
    return;
  }
  pen.ball(pale, ex, ey, 0.031, 0.031, 0, 0.012);
  pen.disc(ink, ex + gaze[0] * 0.013, ey + gaze[1] * 0.013, 0.0155);
  if (pixel < 60) return;
  pen.disc(pale, ex + gaze[0] * 0.013 + 0.005, ey + gaze[1] * 0.013 - 0.006, 0.005);
  if (eye === 'half') pen.form(deep(look, head, 0.12), (c) => c.arc(ex, ey, 0.032, Math.PI, 0), 0.008);
  if (eye === 'doubt') pen.curve(distinct(head, [ink, pale]), 0.014, [[ex - 0.036, ey - 0.052], [ex, ey - 0.075], [ex + 0.036, ey - 0.062]]);
}

const FACES: Record<Pose, Omit<Face, 'gaze'>> = {
  talk: { open: 0.55, eye: 'wide', crest: 0.4 },
  whisper: { open: 0.2, eye: 'half', crest: 0.1 },
  doubt: { open: 0, eye: 'doubt', crest: 0.2 },
  shout: { open: 1, eye: 'squeezed', crest: 1 },
  eat: { open: 0.25, eye: 'happy', crest: 0.3 },
};

function drawParrot(pen: Pen, coat: Coat, pose: Pose, paper: string, own: readonly number[]) {
  const { look, pixel } = pen;
  const { body, belly, wing, tail, plump, length, mark } = coat;
  const fine = pixel > 60;
  // Tail behind the perch
  for (const [k, by] of [[1, -0.35], [1, 0.3], [0, 0]] as const) {
    if (pixel < 45 && by > 0) continue;
    const at = 1.92 + by * 0.42;
    pen.limb(tail[k], [[-0.05, -0.06], polar(length * 0.55, at, -0.05, -0.04), polar(length * (k ? 0.86 : 1), at + 0.06, -0.05, -0.04)], [0.045, 0.04, 0.022]);
  }
  if (pose === 'shout') drawFan(pen, coat, -0.05, -0.28, -2.75, 0.33);
  // Body
  const wide = (x: number) => x * plump;
  pen.blob(body, [[wide(-0.07), -0.4], [wide(-0.145), -0.26], [wide(-0.145), -0.1], [wide(-0.06), 0.015], [wide(0.05), 0], [wide(0.125), -0.12], [wide(0.115), -0.27], [wide(0.07), -0.39]]);
  pen.patch(belly, [[wide(0.07), -0.33], [wide(0.108), -0.22], [wide(0.105), -0.12], [wide(0.04), -0.018], [wide(-0.02), -0.05], [wide(0.02), -0.2]]);
  if (fine && mark === 'scales') for (let i = 0; i < 9; i++) pen.arc(deep(look, belly, 0.25), 0.008, wide(0.03 + (i % 3) * 0.032 - Math.floor(i / 3) * 0.012), -0.27 + Math.floor(i / 3) * 0.075 + (i % 2) * 0.02, 0.018, 0.2, Math.PI - 0.2);
  if (fine && mark === 'bars') for (const y of [-0.27, -0.21, -0.15, -0.09]) pen.curve(deep(look, belly, 0.35), 0.01, [[wide(0.02), y - 0.01], [wide(0.06), y + 0.008], [wide(0.1), y - 0.012]]);
  if (fine && mark === 'specks') for (let i = 0; i < 8; i++) pen.disc(deep(look, belly, 0.3), wide(0.01 + frac(i * 0.618) * 0.08), -0.3 + i * 0.033, 0.009, 0.014);
  // Toes round the perch
  for (const x of [-0.045, 0.035]) for (const k of pixel > 45 ? [0, 1] : [0.5]) pen.limb(coat.beak === look.pale ? look.ink : deep(look, coat.beak, 0.1), [[wide(x) + k * 0.026, -0.015], [wide(x) + k * 0.028 + 0.006, 0.03]], [0.014, 0.011], pen.rim * 0.7);
  // The near wing, folded or busy
  const folded = () => {
    pen.limb(wing[2], [[wide(-0.05), -0.24], [wide(-0.12), -0.08], [wide(-0.13) - 0.02, 0.09]], [0.06, 0.055, 0.014]);
    pen.limb(wing[1], [[wide(-0.04), -0.26], [wide(-0.095), -0.12], [wide(-0.1), 0.01]], [0.065, 0.055, 0.018]);
    pen.ball(wing[0], wide(-0.045), -0.265, 0.072, 0.098, 0.35);
    if (fine) for (const y of [-0.06, -0.02]) pen.line(deep(look, wing[1], 0.35), 0.007, [wide(-0.11), y], [wide(-0.07), y + 0.012]);
  };
  const [hx, hy] = [wide(0.02), -0.425];
  if (pose === 'doubt') {
    folded();
    pen.at(hx, hy, 1, (p) => drawParrotHead(p, coat, { ...FACES.doubt, gaze: [0.5, -0.8] }), own[0] < 0.5 ? 0.18 : 0.3, true);
    // A wing tip at the chin
    drawFan(pen, coat, wide(0.06), -0.2, -1.95, 0.17, 3);
    return;
  }
  if (pose === 'shout') {
    pen.at(hx + 0.01, hy - 0.01, 1, (p) => drawParrotHead(p, coat, { ...FACES.shout, gaze: [0, 0] }), -0.42);
    drawFan(pen, coat, wide(-0.03), -0.25, 0.42, 0.33);
    return;
  }
  if (pose === 'whisper') {
    folded();
    pen.at(hx + 0.02, hy + 0.012, 1, (p) => drawParrotHead(p, coat, { ...FACES.whisper, gaze: [0.6, 0.3] }), 0.12);
    drawFan(pen, coat, wide(0.08), -0.24, -0.62, 0.25, 4);
    return;
  }
  folded();
  if (pose === 'eat') {
    pen.at(hx, hy, 1, (p) => {
      p.poly(paper, [[0.12, -0.045], [0.19, -0.1], [0.24, -0.03], [0.2, 0.035], [0.13, 0.03]]);
      drawParrotHead(p, coat, { ...FACES.eat, gaze: [0, 0] });
    }, -0.3);
    for (const [x, y, r] of [[0.26, -0.34, 0.017], [0.21, -0.24, 0.014], [0.29, -0.2, 0.012], [0.24, -0.12, 0.015]] as const) pen.poly(paper, [[x - r, y], [x, y - r * 1.3], [x + r, y + r * 0.4], [x, y + r]], 0.008);
    drawFan(pen, coat, wide(0.0), -0.17, 0.35, 0.18, 3);
    return;
  }
  pen.at(hx, hy, 1, (p) => drawParrotHead(p, coat, { ...FACES.talk, gaze: [0.6, own[1] < 0.5 ? -0.3 : 0.3] }), (own[0] - 0.5) * 0.3 - 0.08);
  drawFan(pen, coat, wide(0.04), -0.24, own[2] < 0.5 ? 0.1 : 0.75, 0.24, 4);
}

// ── Between two messages ────────────────────────────────

function drawChick(pen: Pen, color: string, beak: string, open: boolean, turn = 0) {
  const { look } = pen;
  pen.at(0, 0, 1, (p) => {
    p.ball(color, 0, -0.07, 0.072, 0.075);
    p.ball(color, 0.01, -0.165, 0.058);
    for (const k of [-0.03, 0, 0.03]) p.line(deep(look, color, 0.3), 0.009, [0.0 + k * 0.4, -0.215], [k * 1.3 - 0.01, -0.262]);
    if (open) {
      p.poly(beak, [[0.045, -0.185], [0.115, -0.22], [0.075, -0.165]], 0.012);
      p.poly(beak, [[0.045, -0.155], [0.105, -0.115], [0.075, -0.165]], 0.012);
    } else p.poly(beak, [[0.055, -0.19], [0.115, -0.16], [0.055, -0.14]], 0.012);
    p.disc(look.ink, 0.028, -0.18, 0.012);
    p.ball(deep(look, color, 0.12), -0.03, -0.075, 0.034, 0.045, 0.4, 0.012);
  }, turn);
}

/** Things that stand where one message ends and the next begins */
function drawBreak(pen: Pen, kind: number, colors: readonly string[], coats: readonly Coat[], own: readonly number[]) {
  const { look, pixel } = pen;
  const { ink, pale } = look;
  const [a, b, c] = colors;
  const beak = near(look, 42, 0.78);
  if (kind === 0) {
    // A nest full of beaks
    for (const [x, turn, k] of [[-0.13, -0.35, 0], [0.13, 0.3, 1], [0, 0, 2]] as const) pen.at(x, -0.09 - (k === 2 ? 0.03 : 0), 1.15, (p) => drawChick(p, nth(colors, k), beak, true, turn));
    const twig = near(look, 34, 0.46);
    pen.form(twig, (p) => {
      p.moveTo(-0.27, -0.16);
      p.quadraticCurveTo(0, -0.1, 0.27, -0.16);
      p.bezierCurveTo(0.25, 0.09, -0.25, 0.09, -0.27, -0.16);
    });
    for (let i = 0; i < 7; i++) pen.curve(i % 2 ? deep(look, twig, 0.35) : light(look, twig, 0.4), 0.013, [[-0.24 + i * 0.03, -0.12 + (i % 3) * 0.03], [-0.02 + i * 0.012, -0.05 + (i % 4) * 0.02], [0.14 + (i % 3) * 0.04, -0.13 + (i % 4) * 0.03]]);
    return;
  }
  if (kind === 1) {
    // An owl with ear warmers has heard enough
    const [coat, soft] = [near(look, 28, look.night ? 0.52 : 0.42), near(look, 38, 0.8)];
    pen.at(0, 0, 1.28, (p) => {
      p.limb(coat, [[0, -0.04], [0, 0.13]], [0.075, 0.05]);
      p.blob(coat, [[0, -0.44], [0.13, -0.42], [0.165, -0.24], [0.13, -0.03], [0, 0.015], [-0.13, -0.03], [-0.165, -0.24], [-0.13, -0.42]]);
      p.patch(soft, [[0, -0.24], [0.09, -0.19], [0.085, -0.05], [0, -0.01], [-0.085, -0.05], [-0.09, -0.19]]);
      if (pixel > 45) for (let i = 0; i < 6; i++) p.arc(deep(look, soft, 0.35), 0.009, (i % 3) * 0.052 - 0.052, -0.15 + Math.floor(i / 3) * 0.06, 0.02, 0.2, Math.PI - 0.2);
      for (const side of [-1, 1]) {
        p.ball(soft, side * 0.062, -0.325, 0.066, 0.066, 0, 0.01);
        p.arc(ink, 0.013, side * 0.062, -0.332, 0.034, 0.15, Math.PI - 0.15);
        p.line(ink, 0.016, [side * 0.02, -0.375], [side * 0.105, -0.402]);
        p.limb(deep(look, coat, 0.25), [[side * 0.13, -0.26], [side * 0.165, -0.14], [side * 0.12, -0.02]], [0.03, 0.045, 0.018]);
        for (const k of [0, 1]) p.limb(beak, [[side * 0.045 + k * 0.024 - 0.012, -0.005], [side * 0.045 + k * 0.026 - 0.012, 0.025]], [0.011, 0.009], 0.012);
      }
      p.poly(beak, [[-0.022, -0.31], [0.022, -0.31], [0, -0.262]], 0.012);
      p.stroke(deep(look, a, 0.5), 0.04, (t) => t.arc(0, -0.335, 0.165, Math.PI * 1.04, Math.PI * 1.96));
      p.stroke(a, 0.022, (t) => t.arc(0, -0.335, 0.165, Math.PI * 1.04, Math.PI * 1.96));
      for (const side of [-1, 1]) p.ball(b, side * 0.165, -0.32, 0.045, 0.066);
    });
    return;
  }
  if (kind === 2) {
    // The only one that repeats without mistakes
    pen.box(near(look, 28, 0.42), -0.19, -0.13, 0.38, 0.14, 0.02);
    pen.box(near(look, 38, 0.66), -0.13, -0.1, 0.26, 0.07, 0.01);
    pen.ball(ink, -0.02, -0.15, 0.17, 0.035);
    pen.disc(a, -0.02, -0.15, 0.05, 0.012);
    pen.limb(near(look, 46, 0.72), [[-0.13, -0.15], [-0.17, -0.3], [-0.08, -0.4], [0.04, -0.46]], [0.014, 0.017, 0.028, 0.05]);
    const horn: Trace = (p) => {
      p.moveTo(-0.02, -0.4);
      p.quadraticCurveTo(0.12, -0.42, 0.22, -0.3);
      p.lineTo(0.0, -0.76);
      p.quadraticCurveTo(-0.0, -0.58, -0.07, -0.47);
      p.closePath();
    };
    pen.form(b, horn);
    pen.at(0.115, -0.535, 1, (p) => {
      p.ball(b, 0, 0, 0.09, 0.265, 0);
      p.disc(deep(look, b, 0.45), 0.01, 0, 0.06, 0.2);
      p.disc(deep(look, b, 0.7), 0.0, 0.01, 0.025, 0.08);
    }, -0.44);
    if (own[0] < 0.6) for (const k of [0, 1, 2]) pen.arc(c, 0.018, 0.1, -0.52, 0.2 + k * 0.055, -0.85 + k * 0.05, 0.05 - k * 0.05);
    return;
  }
  // Asleep, with the head under a wing
  const coat = pick(coats, own[1]);
  pen.at(0, 0, 1.16, (p) => {
    const { body, wing, tail, plump } = coat;
    p.limb(tail[0], [[-0.06, -0.05], [-0.13, 0.12], [-0.15, 0.22]], [0.045, 0.036, 0.02]);
    p.blob(body, [[-0.06, -0.33], [-0.15 * plump, -0.22], [-0.14 * plump, -0.05], [0, 0.015], [0.12 * plump, -0.05], [0.13 * plump, -0.22], [0.07, -0.33]]);
    p.ball(coat.head, 0.02, -0.29, 0.095, 0.085);
    p.arc(distinct(coat.head, [ink, pale]), 0.012, 0.06, -0.3, 0.02, 0.1, Math.PI - 0.1);
    p.limb(wing[2], [[-0.07, -0.18], [-0.12, -0.05], [-0.12, 0.08]], [0.055, 0.05, 0.015]);
    p.limb(wing[0], [[-0.09, -0.2], [0.03, -0.17], [0.12, -0.24]], [0.055, 0.075, 0.035]);
    for (const x of [-0.03, 0.03]) p.limb(beak, [[x, -0.005], [x, 0.03]], [0.012, 0.01], 0.012);
    // Even the dream gets passed on.
    for (const [x, y, r] of [[0.13, -0.42, 0.018], [0.16, -0.48, 0.026]] as const) p.ball(pale, x, y, r, r, 0, 0.014);
    p.form(pale, puff(0, 0.36).map((trace): Trace => (t) => {
      t.translate(0.1, -0.6);
      trace(t);
      t.translate(-0.1, 0.6);
    }), 0.02);
    p.curve(a, 0.02, Array.from({ length: 9 }, (_, i): Dot => polar(0.055 - i * 0.0055, i * 1.1, 0.1, -0.6)));
  });
}

/** Big quiet leaves behind everything */
function drawLeaf(pen: Pen, color: string, rib: string, kind: number) {
  if (kind === 0) {
    pen.form(color, (c) => {
      c.moveTo(0, 0.52);
      c.bezierCurveTo(-0.5, 0.42, -0.5, -0.16, 0, -0.56);
      c.bezierCurveTo(0.5, -0.16, 0.5, 0.42, 0, 0.52);
    }, 0);
    pen.curve(rib, 0.018, [[0, 0.6], [0.02, 0], [0, -0.5]]);
    for (const y of [-0.2, 0, 0.2]) for (const side of [-1, 1]) pen.curve(rib, 0.01, [[0.01, y + 0.12], [side * 0.18, y + 0.02], [side * 0.3, y - 0.1]]);
    return;
  }
  const count = kind === 1 ? 6 : pen.pixel > 60 ? 9 : 7;
  for (let i = 0; i < count; i++) for (const side of [-1, 1]) {
    const y = mix(0.42, -0.5, i / (count - 1));
    const long = (kind === 1 ? 0.5 : 0.42) * Math.sin(((i + 1.2) / (count + 1)) * Math.PI) ** 0.7;
    pen.limb(color, [[0, y], [side * long * 0.6, y - 0.09], [side * long, y - (kind === 1 ? 0.04 : 0.22)]], kind === 1 ? [0.06, 0.07, 0.02] : [0.03, 0.036, 0.008], 0);
  }
  pen.curve(rib, 0.02, [[0, 0.62], [0.02, 0], [0, -0.54]]);
}

// ── Pattern ────────────────────────────────

/** Moods of the four birds of a message, from the one who starts it to the last */
const CASTS: readonly (readonly Pose[])[] = [
  ['talk', 'doubt', 'shout', 'eat'],
  ['whisper', 'talk', 'doubt', 'shout'],
  ['talk', 'whisper', 'shout', 'doubt'],
  ['whisper', 'doubt', 'talk', 'eat'],
  ['talk', 'shout', 'doubt', 'eat'],
];

// scheme-mode: every colour comes from the palette, plumages and drawings take the hues that fit them best
export const parrotEchoBalloons: PatternGenerator = {
  name: 'parrot-echo-balloons',
  displayName: 'Parrot Echo Balloons',
  description:
    'Parrots on a vine pass on a drawing from balloon to balloon, and it slips a little every time: a fish becomes a boat, the boat a hat, the hat a volcano. Some whisper, some doubt, one shouts, and one simply eats its balloon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const parrotSize = getParam(options, paramDefs, 'parrotSize');
    const chatter = getParam(options, paramDefs, 'chatter');
    const nonsense = getParam(options, paramDefs, 'nonsense');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 12);

    const look = lookOf(bg, fgColors);
    const { night, brights, ink, pale } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Birds shrink more slowly than the slider grows, so the drawings stay readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84)) * 0.34 * parrotSize;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.011);

    // ── Air and big leaves
    const jungle = near(look, [165, 195, 140, 175][Math.floor(scene[2] * 4)], 0.6);
    const air = toned(look, lerpColor(bg, jungle, level(0.9, 0.55)), level(0.7, 0.17));
    ctx.fillStyle = air;
    ctx.fillRect(-w, -h, w * 2, h * 2);
    const shades = [level(0.63, 0.22), level(0.75, 0.13), level(0.66, 0.26)].map((at) => toned(look, lerpColor(bg, jungle, level(0.95, 0.7)), at));
    const side = 0.92;
    for (let j = Math.floor(-h / side) - 1; j * side < h + side; j++) for (let i = Math.floor(-w / side) - 1; i * side < w + side; i++) {
      const own = rolls(place(1, j, i), 6);
      const tone = pick(shades, own[0]);
      pen.at((i + 0.5 + (own[1] - 0.5) * 0.7) * side, (j + 0.5 + (own[2] - 0.5) * 0.7) * side, 0.85 + own[3] * 0.5, (p) => drawLeaf(p, tone, lerpColor(tone, air, 0.6), Math.floor(own[4] * 3)), own[5] * TAU);
    }

    // ── Rows of birds: a large one, then a smaller one that reads the other way
    const coats = coatsOf(look);
    const vivid = brights.map((color) => toned(look, color, 0.52));
    const vine = near(look, 95, level(0.34, 0.5));
    const leaf = near(look, 125, level(0.46, 0.6));
    const slot = 0.64;
    const [tall, low] = [1.12 * 1.13, 0.9 * 1.13];
    const turn = Math.floor(scene[3] * 60);
    const shiftY = scene[4] * (tall + low);
    const first = Math.floor((-h - shiftY) / (tall + low)) * 2 - 2;
    for (let j = first; ; j++) {
      const big = wrapIndex(j, 2) === 0;
      const y0 = Math.floor(j / 2) * (tall + low) + (big ? 0 : low) + shiftY;
      if (y0 - 1.2 > h) break;
      if (y0 < -h - 0.7) continue;
      const size = big ? 1.12 : 0.9;
      const row = rolls(place(2, j), 6);
      const step = slot * size;
      const start = (row[0] - 0.5) * step * 5;
      const sway = (x: number) => Math.sin(x * 1.15 + row[1] * TAU) * 0.05 + Math.sin(x * 2.7 + row[2] * TAU) * 0.022;
      const from = Math.floor((-w - start) / step) - 2;
      const to = Math.ceil((w - start) / step) + 2;

      // Vine with leaves and flowers
      const thin = 0.25;
      const along = Array.from({ length: Math.ceil((w * 2) / thin) + 5 }, (_, i): Dot => {
        const x = (Math.floor(-w / thin) - 2 + i) * thin;
        return [x, y0 + sway(x) + 0.018];
      });
      pen.curve(deep(look, vine, 0.6), 0.066 * size, along);
      pen.curve(vine, 0.044 * size, along);
      for (let i = from * 2; i <= to * 2; i++) {
        const own = rolls(place(3, j, i), 6);
        const x = start + (i / 2 + (own[0] - 0.5) * 0.3) * step;
        const y = y0 + sway(x) + 0.02;
        pen.at(x, y, (0.8 + own[1] * 0.5) * size, (p) => {
          p.form(i % 2 ? leaf : light(look, leaf, 0.2), (c) => {
            c.moveTo(0, 0);
            c.quadraticCurveTo(0.09, -0.04, 0.17, 0.03);
            c.quadraticCurveTo(0.07, 0.08, 0, 0);
          });
          if (own[2] < 0.25) p.form(pick(vivid, own[3]), Array.from({ length: 5 }, (_, k) => ballOf(...polar(0.032, k * 1.2566, 0.01, 0.03), 0.026)));
        }, own[4] < 0.5 ? 0.5 + own[5] * 0.9 : Math.PI - 0.5 - own[5] * 0.9);
      }

      // Birds first, balloons over them
      const balloons: (() => void)[] = [];
      for (let i = from; i <= to; i++) {
        const x = start + i * step;
        const y = y0 + sway(x);
        // The place in the message, counted in the direction in which it travels
        const at = big ? wrapIndex(i, 5) : 4 - wrapIndex(i, 5);
        const message = Math.floor(i / 5);
        const own = rolls(place(4, j, i), 12);
        const talk = rolls(place(5, j, message), 14);
        const chain = CHAINS[wrapIndex(message * 3 + j * 4 + turn, CHAINS.length)];
        const colors = [0, 1, 2].map((k) => vivid[wrapIndex(Math.floor(talk[0] * vivid.length) + k * (1 + Math.floor(talk[1] * 2)), vivid.length)]);
        if (at === 4) {
          if (y - size > h || y + size * 0.4 < -h) continue;
          pen.at(x, y, size, (p) => drawBreak(p, wrapIndex(message + j * 3 + turn, 4), colors, coats, own), 0, !big);
          continue;
        }
        const cast = nth(CASTS, message * 2 + j + turn);
        // Quiet birds say it plainly.
        const pose = cast[at] === 'talk' && own[8] < (chatter - 0.8) * 2.5 ? 'shout' : own[0] < chatter * 1.25 || cast[at] === 'eat' ? cast[at] : 'talk';
        const coat = coats[wrapIndex(i * 5 + j * 7 + turn, coats.length)];
        const paper = lerpColor(toned(look, pale, 0.97), pick(brights, own[1]), 0.07);
        if (y - size * 0.85 < h && y + size * 0.6 > -h) pen.at(x, y, size * (0.96 + own[2] * 0.08), (p) => p.at(0, 0, coat.size, (q) => drawParrot(q, coat, pose, paper, own.slice(3))), 0, !big);

        // How far the message has slipped when it gets here
        let slip = 0;
        for (let k = 1; k <= at; k++) if (talk[2 + k] < 0.1 + nonsense * 1.5) slip++;
        const drift = Math.max(0, nonsense - 0.6) * 2.5;
        const [a, b, c] = [0, 1, 2].map((k) => (talk[7 + k] < drift ? nth(vivid, Math.floor(talk[0] * 9) + k + at) : colors[k]));
        const inks: Inks = { a: distinct(paper, [a, deep(look, a, 0.35), ink], 90), b: distinct(a, [b, light(look, a, 0.5), deep(look, a, 0.4)], 60), c: distinct(b, [c, light(look, b, 0.55), deep(look, b, 0.45)], 60), dark: toned(look, ink, night ? 0.06 : 0.1), paper };
        const lift = pose === 'shout' ? 0.03 : pose === 'eat' ? -0.06 : 0;
        const [bx, by] = [0.15 + (own[9] - 0.5) * 0.04, -0.82 - lift + (own[10] - 0.5) * 0.05];
        const scale = (pose === 'shout' ? 1.14 : pose === 'whisper' ? 0.9 : 1) * (0.84 + chatter * 0.2);
        const beakTip: Dot = pose === 'doubt' ? [-0.12, -0.5] : pose === 'shout' ? [0.21, -0.55] : [0.23, -0.47];
        if (y - size * 1.25 < h && y - size * 0.4 > -h) balloons.push(() => pen.at(x, y, size, (p) => p.at(bx, by, scale, (q) => {
          drawBalloon(q, pose, paper, [(beakTip[0] - bx) / scale, (beakTip[1] - by) / scale], own.slice(3));
          // Echoes that sit on the balloon
          if (own[3] < chatter * 0.6 && pose !== 'shout' && pose !== 'doubt') q.at((own[4] - 0.5) * 0.2, -0.185, 0.72, (r) => drawChick(r, nth(vivid, Math.floor(own[5] * 9)), near(look, 42, 0.78), own[6] < 0.6), 0, own[7] < 0.4);
          q.at(0, pose === 'eat' ? -0.03 : 0, pose === 'shout' ? 0.36 : pose === 'eat' ? 0.29 : 0.33, (r) => chain[slip](r, inks), (own[11] - 0.5) * (0.12 + drift * 0.5), false, 0.03);
        }), 0, !big));
      }
      for (const draw of balloons) draw();
    }
    ctx.restore();
  },
};
