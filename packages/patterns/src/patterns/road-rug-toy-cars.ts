import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roadWidth', label: 'Road Width', min: 0.28, max: 0.46, step: 0.02, defaultValue: 0.36 },
  { type: 'slider', key: 'town', label: 'Town', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'playthings', label: 'Playthings', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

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
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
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

/** Points along a smooth line, with a width at each of them. */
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
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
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

/** The palette's strong colours, none of them too dark or too pale for a painted thing */
function paintsOf(look: Look, low = 0.36, high = 0.74): string[] {
  const { ink, pale, brights, single } = look;
  if (single) return [0.36, 0.66, 0.5].map((level) => toned(look, brights[0], level));
  const span = Math.log(lightness(pale) / lightness(ink)) + 0.001;
  return brights.map((color) => toned(look, color, Math.max(low, Math.min(high, Math.log(lightness(color) / lightness(ink)) / span))));
}

// ── A rug of square fields: roads through their middles, a block of town on every corner ─────────

/** Rows of fields on one rug, and the floor between two rugs */
const ROWS = 3;
const FLOOR = 0.62;
/** Light falls from the upper left */
const SHADE: Dot = [0.035, 0.05];

interface Yard {
  look: Look;
  line: string;
  colors: readonly string[];
  a: string;
  b: string;
  c: string;
  grass: string;
  leaf: string;
  gold: string;
  red: string;
  wood: string;
  water: string;
  sleeve: string;
  skin: string;
  /** How far the thing itself is turned */
  turn: number;
}
type Drawing = (pen: Pen, yard: Yard) => void;

/** The shadow of a shape, always to the same side */
function under(pen: Pen, { look, turn }: Yard, trace: (c: Ctx) => void, high = 1) {
  const [x, y] = [SHADE[0] * high, SHADE[1] * high];
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x * Math.cos(turn) + y * Math.sin(turn), y * Math.cos(turn) - x * Math.sin(turn));
  pen.form(withAlpha(look.ink, 0.3), trace, 0);
  ctx.restore();
}

// ── Woven into the rug: flat, without shade ─────────

const tree = (pen: Pen, { look, leaf, wood }: Yard, x: number, y: number, size = 1) => {
  pen.flat(wood, x - 0.012 * size, y, 0.024 * size, 0.07 * size);
  pen.disc(leaf, x, y - 0.03 * size, 0.062 * size, 0.07 * size);
  pen.disc(light(look, leaf, 0.24), x - 0.015 * size, y - 0.045 * size, 0.032 * size);
};
const house = (pen: Pen, yard: Yard, x: number, y: number, w: number, h: number, wall: string, roof: string) => {
  const { line, look } = yard;
  pen.flat(wall, x - w / 2, y - h, w, h);
  pen.facet(roof, [x - w / 2 - 0.025, y - h], [x, y - h - w * 0.5], [x + w / 2 + 0.025, y - h]);
  pen.flat(line, x - 0.024, y - 0.085, 0.048, 0.085);
  for (const s of [-1, 1]) pen.flat(look.pale, x + s * w * 0.3 - 0.02, y - h + 0.03, 0.04, 0.045);
};
const TOWN: readonly Drawing[] = [
  // The fire station
  (pen, { look, red, line, gold, steel = look.pale }: Yard & { steel?: string }) => {
    pen.flat(red, -0.25, -0.14, 0.5, 0.33);
    pen.flat(deep(look, red, 0.3), -0.25, -0.17, 0.5, 0.04);
    for (const x of [-0.2, 0.02]) {
      pen.flat(look.pale, x, -0.02, 0.18, 0.21, [0.09, 0.09, 0, 0]);
      for (const y of [0.06, 0.11, 0.16]) pen.flat(line, x + 0.02, y, 0.14, 0.012);
    }
    pen.flat(red, 0.08, -0.27, 0.13, 0.14);
    pen.disc(gold, 0.145, -0.2, 0.034);
    for (const x of [-0.19, -0.07]) pen.line(steel, 0.016, [x, -0.18], [x, -0.29]);
    for (const y of [-0.21, -0.25]) pen.line(steel, 0.016, [-0.19, y], [-0.07, y]);
  },
  // The pond
  (pen, { look, water, gold, leaf }) => {
    pen.blob(lerpColor(gold, look.pale, 0.4), [[-0.28, -0.02], [-0.16, -0.2], [0.06, -0.17], [0.25, -0.18], [0.29, 0.04], [0.14, 0.21], [-0.08, 0.17], [-0.24, 0.17]], 0);
    pen.blob(water, [[-0.24, -0.01], [-0.14, -0.16], [0.06, -0.13], [0.22, -0.14], [0.25, 0.03], [0.12, 0.17], [-0.08, 0.13], [-0.2, 0.13]], 0);
    for (const [x, y] of [[-0.1, -0.06], [0.08, 0.05]]) {
      pen.disc(look.pale, x, y, 0.05, 0.034);
      pen.disc(look.pale, x + 0.04, y - 0.035, 0.024);
      pen.disc(gold, x + 0.068, y - 0.03, 0.014, 0.008);
    }
    for (const [x, y] of [[0.15, -0.07], [-0.13, 0.07]]) pen.disc(leaf, x, y, 0.036, 0.024);
  },
  // The farm
  (pen, yard) => {
    const { look, a, gold, leaf, wood } = yard;
    for (let i = 0; i < 6; i++) pen.flat(i % 2 ? leaf : gold, -0.28 + i * 0.047, -0.02, 0.047, 0.23);
    house(pen, yard, 0.13, 0.07, 0.24, 0.17, a, deep(look, a, 0.4));
    for (const s of [-1, 1]) pen.line(look.pale, 0.014, [0.13 - s * 0.024, -0.015], [0.13 + s * 0.024, 0.07]);
    for (let i = 0; i < 5; i++) pen.flat(wood, 0.02 + i * 0.056, 0.13, 0.014, 0.08);
    pen.flat(wood, 0.01, 0.155, 0.27, 0.014);
    pen.disc(look.pale, -0.18, -0.12, 0.05, 0.035);
    pen.disc(yard.line, -0.13, -0.13, 0.02);
  },
  // A street of houses
  (pen, yard) => {
    const { a, b, c, look } = yard;
    house(pen, yard, -0.18, 0.17, 0.16, 0.18, b, a);
    house(pen, yard, 0.01, 0.17, 0.17, 0.25, light(look, c, 0.4), b);
    house(pen, yard, 0.2, 0.17, 0.15, 0.15, a, c);
    tree(pen, yard, -0.2, -0.14);
  },
  // The park
  (pen, yard) => {
    const { look, red, wood, gold } = yard;
    pen.disc(lerpColor(gold, look.pale, 0.35), 0, 0, 0.25, 0.22);
    pen.disc(yard.grass, 0, 0, 0.19, 0.16);
    for (const [x, y] of [[-0.12, -0.12], [0.14, -0.08], [-0.15, 0.09], [0.1, 0.11]]) tree(pen, yard, x, y, 1.05);
    for (let i = 0; i < 6; i++) pen.disc(red, ...polar(0.036, (i / 6) * TAU), 0.018);
    pen.disc(gold, 0, 0, 0.02);
    pen.flat(wood, -0.05, 0.12, 0.1, 0.02);
  },
  // The windmill
  (pen, yard) => {
    const { look, a, b } = yard;
    pen.facet(light(look, a, 0.4), [-0.09, 0.2], [-0.06, -0.06], [0.06, -0.06], [0.09, 0.2]);
    pen.facet(b, [-0.075, -0.05], [0, -0.13], [0.075, -0.05]);
    for (let i = 0; i < 4; i++) {
      const t = 0.5 + (i / 4) * TAU;
      pen.at(0, -0.05, 1, (s) => s.flat(look.pale, 0.02, 0, 0.2, 0.05), t);
      pen.line(yard.line, 0.014, [0, -0.05], polar(0.22, t, 0, -0.05));
    }
    for (const [x, y] of [[-0.2, 0.17], [-0.15, 0.2], [0.17, 0.18], [0.22, 0.15]]) pen.disc(yard.red, x, y, 0.026);
  },
  // The playground
  (pen, { look, a, b, red, gold, wood }) => {
    pen.flat(lerpColor(gold, look.pale, 0.35), -0.26, -0.2, 0.52, 0.41, 0.07);
    for (const x of [-0.2, 0.02]) pen.line(wood, 0.018, [x, 0.06], [x + 0.04, -0.14]);
    pen.line(wood, 0.018, [-0.16, -0.14], [0.06, -0.14]);
    for (const x of [-0.1, 0.0]) {
      pen.line(look.ink, 0.009, [x, -0.14], [x, 0.0]);
      pen.flat(red, x - 0.025, 0, 0.05, 0.016);
    }
    pen.line(b, 0.05, [0.1, -0.08], [0.16, 0.05], [0.23, 0.09]);
    pen.flat(a, -0.2, 0.1, 0.13, 0.08);
    pen.disc(red, 0.05, 0.14, 0.032);
  },
  // Market day
  (pen, yard) => {
    const { look, a, b, c, red, gold, wood } = yard;
    for (const [x, y, tone] of [[-0.14, 0.0, a], [0.14, -0.06, b], [0.02, 0.2, c]] as const) {
      pen.flat(wood, x - 0.09, y - 0.02, 0.18, 0.055);
      for (let i = 0; i < 5; i++) pen.disc([red, gold, yard.leaf][i % 3], x - 0.07 + i * 0.035, y - 0.02, 0.017);
      for (let i = 0; i < 6; i++) pen.flat(i % 2 ? look.pale : tone, x - 0.108 + i * 0.036, y - 0.14, 0.036, 0.06, [0, 0, 0.018, 0.018]);
      for (const s of [-1, 1]) pen.line(wood, 0.01, [x + s * 0.09, y - 0.09], [x + s * 0.09, y]);
    }
  },
  // A castle of its own
  (pen, { look, a, b, line }) => {
    const wall = light(look, a, 0.35);
    pen.flat(wall, -0.2, -0.05, 0.4, 0.24);
    for (const x of [-0.24, 0.12]) {
      pen.flat(wall, x, -0.13, 0.12, 0.32);
      pen.facet(b, [x - 0.02, -0.13], [x + 0.06, -0.26], [x + 0.14, -0.13]);
      pen.flat(line, x + 0.045, -0.06, 0.03, 0.05, 0.015);
    }
    for (let i = 0; i < 3; i++) pen.flat(wall, -0.1 + i * 0.075, -0.085, 0.045, 0.04);
    pen.flat(line, -0.05, 0.07, 0.1, 0.12, [0.05, 0.05, 0, 0]);
  },
  // The wood
  (pen, yard) => {
    for (const [x, y, s] of [[-0.18, -0.12, 1.1], [0.03, -0.15, 1.3], [0.2, -0.08, 1.1], [-0.1, 0.03, 1.4], [0.12, 0.06, 1.3], [-0.2, 0.13, 1.1], [0.02, 0.17, 1.1]]) tree(pen, yard, x, y, s);
  },
];

// ── Real things on the rug, with light and shade ─────────

/** A ball or stick with a light on the upper left */
const gleam = (pen: Pen, tone: string, x: number, y: number, r: number) => pen.disc(light(pen.look, tone, 0.6), x, y, r, r * 0.7, -0.6);
const boxy = (pen: Pen, yard: Yard, tone: string, x: number, y: number, w: number, h: number, r: number, high = 1) => {
  under(pen, yard, (c) => c.roundRect(x, y, w, h, r), high);
  pen.box(deep(pen.look, tone, 0.3), x, y, w, h, r);
  pen.box(tone, x + w * 0.03, y + h * 0.05, w * 0.94, h * 0.84, r * 0.9, 0);
  pen.flat(light(pen.look, tone, 0.45), x + r, y + h * 0.1, w - r * 2, Math.min(0.014, h * 0.1), 0.007);
};
const THINGS: readonly Drawing[] = [
  // A mug, still warm
  (pen, yard) => {
    const { look, a, wood } = yard;
    under(pen, yard, (c) => c.ellipse(0, 0, 0.21, 0.21, 0, 0, TAU), 2);
    pen.stroke(deep(look, a, 0.72), 0.085, (c) => c.arc(0.22, 0.05, 0.075, 0, TAU));
    pen.stroke(a, 0.055, (c) => c.arc(0.22, 0.05, 0.075, 0, TAU));
    pen.ball(a, 0, 0, 0.2);
    pen.ball(light(look, a, 0.4), 0, 0, 0.17, 0.17, 0, 0);
    pen.disc(deep(look, wood, 0.35), 0, 0, 0.15);
    pen.curve(light(look, wood, 0.6), 0.016, [[-0.07, -0.02], [-0.02, -0.06], [0.05, -0.04], [0.06, 0.03], [0, 0.05]]);
  },
  // Building bricks
  (pen, yard) => {
    const { a, b, c, red } = yard;
    for (const [x, y, w, h, tone, t] of [[-0.16, 0.08, 0.17, 0.17, a, 0.2], [0.12, 0.12, 0.24, 0.12, b, -0.3], [-0.02, -0.13, 0.17, 0.17, c, -0.12]] as const) pen.at(x, y, 1, (p) => boxy(p, { ...yard, turn: yard.turn + t }, tone, -w / 2, -h / 2, w, h, 0.02, 1.6), t);
    under(pen, yard, (p) => p.arc(0.2, -0.08, 0.07, 0, TAU));
    pen.ball(red, 0.2, -0.08, 0.07);
    gleam(pen, red, 0.18, -0.1, 0.02);
  },
  // Crayons
  (pen, yard) => {
    const { a, b, red } = yard;
    for (const [x, y, t, tone] of [[-0.03, -0.12, 0.3, a], [0.02, 0.02, -0.25, red], [-0.04, 0.16, 0.08, b]] as const) pen.at(x, y, 1, (p) => {
      const own = { ...yard, turn: yard.turn + t };
      under(p, own, (c) => c.roundRect(-0.2, -0.035, 0.42, 0.07, 0.02));
      p.poly(tone, [[0.14, -0.035], [0.23, -0.012], [0.23, 0.012], [0.14, 0.035]]);
      p.box(tone, -0.2, -0.036, 0.35, 0.072, 0.012);
      p.flat(light(p.look, tone, 0.5), -0.13, -0.036, 0.2, 0.072);
      p.flat(deep(p.look, tone, 0.3), -0.2, 0.016, 0.35, 0.018);
    }, t);
  },
  // Wool
  (pen, yard) => {
    const { look, c } = yard;
    pen.curve(c, 0.022, [[0.12, 0.12], [0.24, 0.16], [0.16, 0.26], [0.02, 0.22], [-0.1, 0.28]]);
    under(pen, yard, (p) => p.arc(-0.02, -0.02, 0.19, 0, TAU), 2);
    pen.ball(c, -0.02, -0.02, 0.19);
    pen.clip((p) => p.arc(-0.02, -0.02, 0.19, 0, TAU), () => {
      for (let i = -3; i < 4; i++) {
        pen.curve(deep(look, c, 0.28), 0.014, [[-0.22, i * 0.055 - 0.04], [-0.05, i * 0.055 - 0.09], [0.12, i * 0.055 + 0.02]]);
        if (i > -1) pen.curve(light(look, c, 0.4), 0.014, [[-0.04 + i * 0.05, -0.2], [0.05 + i * 0.05, -0.02], [-0.02 + i * 0.05, 0.18]]);
      }
    });
  },
  // An open picture book
  (pen, yard) => {
    const { look, a, red, leaf, water, gold } = yard;
    boxy(pen, yard, a, -0.29, -0.19, 0.58, 0.39, 0.02, 1.2);
    for (const s of [-1, 1]) pen.form(look.pale, (c) => {
      c.moveTo(0, -0.16);
      c.quadraticCurveTo(s * 0.12, -0.2, s * 0.26, -0.165);
      c.lineTo(s * 0.26, 0.155);
      c.quadraticCurveTo(s * 0.12, 0.12, 0, 0.16);
      c.closePath();
    }, 0.012);
    pen.flat(light(look, water, 0.4), -0.23, -0.13, 0.19, 0.22);
    pen.disc(gold, -0.09, -0.08, 0.026);
    pen.facet(red, [-0.2, 0.05], [-0.16, -0.03], [-0.12, 0.05]);
    pen.flat(leaf, -0.23, 0.05, 0.19, 0.04);
    for (const [x, y] of [[0.09, -0.07], [0.17, -0.02], [0.1, 0.05]]) pen.disc([red, gold, leaf][Math.round(x * 100) % 3], x, y, 0.032);
  },
  // Somebody is looking for these
  (pen, yard) => {
    const { line, look, b } = yard;
    for (const [tone, dx, dy] of [[withAlpha(look.ink, 0.28), 0.035, 0.045], [b, 0, 0]] as const) {
      for (const s of [-1, 1]) {
        pen.arc(tone, 0.032, s * 0.12 + dx, dy, 0.09, 0, TAU);
        pen.curve(tone, 0.026, [[s * 0.21 + dx, dy - 0.02], [s * 0.25 + dx, dy - 0.12], [s * 0.1 + dx, dy - 0.2]]);
      }
      pen.arc(tone, 0.026, dx, dy, 0.035, Math.PI, TAU);
    }
    for (const s of [-1, 1]) pen.disc(withAlpha(look.pale, 0.45), s * 0.12, 0, 0.08);
    for (const s of [-1, 1]) pen.line(line, 0.008, [s * 0.12 - 0.03, 0.03], [s * 0.12 + 0.03, -0.04]);
  },
  // A banana, for later
  (pen, yard) => {
    const { gold, look, wood } = yard;
    const shape: readonly Dot[] = [[-0.22, -0.12], [-0.12, 0.05], [0.05, 0.1], [0.23, 0.02]];
    under(pen, yard, (c) => traceSmooth(c, [[-0.25, -0.12], [-0.16, 0.1], [0.05, 0.17], [0.25, 0.04], [0.04, 0.03], [-0.12, -0.05]]), 1.4);
    pen.limb(gold, shape, [0.025, 0.065, 0.07, 0.025]);
    pen.curve(deep(look, gold, 0.25), 0.014, [[-0.2, -0.08], [-0.1, 0.075], [0.06, 0.12], [0.21, 0.04]]);
    pen.disc(wood, -0.23, -0.14, 0.026);
    pen.disc(wood, 0.25, 0.01, 0.018);
  },
  // Breakfast
  (pen, yard) => {
    const { look, b, gold } = yard;
    under(pen, yard, (c) => c.arc(0, 0, 0.23, 0, TAU), 1.8);
    pen.ball(b, 0, 0, 0.23);
    pen.disc(light(look, b, 0.35), 0, 0, 0.2);
    pen.disc(look.pale, 0, 0, 0.17);
    for (let i = 0; i < 9; i++) pen.arc(deep(look, gold, i % 2 ? 0 : 0.2), 0.018, ...polar(i ? 0.105 : 0, i * 0.785), 0.024, 0, TAU);
    pen.limb(lerpColor(look.ink, look.pale, 0.7), [[0.03, 0.05], [0.3, 0.24]], [0.03, 0.018], 0.018);
  },
  // Dice show how far to drive
  (pen, yard) => {
    const { look, red } = yard;
    for (const [x, y, t, tone, dots] of [[-0.1, -0.05, 0.3, look.pale, 5], [0.12, 0.09, -0.2, red, 3]] as const) pen.at(x, y, 1, (p) => {
      boxy(p, { ...yard, turn: yard.turn + t }, tone, -0.09, -0.09, 0.18, 0.18, 0.035, 1.6);
      for (const [u, v] of ([[0, 0], [-1, -1], [1, 1], [1, -1], [-1, 1]] as const).slice(0, dots)) p.disc(tone === red ? look.pale : look.ink, u * 0.045, v * 0.045 - 0.005, 0.017);
    }, t);
  },
  // The sofa stands here
  (pen, yard) => {
    const { look, wood, a, b, gold } = yard;
    pen.flat(withAlpha(look.ink, 0.26), -0.36, -0.2, 0.84, 0.36, 0.1);
    pen.ball(deep(look, wood, 0.3), 0, 0.24, 0.09, 0.06);
    pen.poly(deep(look, wood, 0.1), [[-0.085, 0.24], [-0.13, -0.05], [0.13, -0.05], [0.085, 0.24]]);
    pen.flat(light(look, wood, 0.3), -0.07, 0, 0.03, 0.22);
    pen.box(a, -0.42, -0.42, 0.84, 0.42, 0.1);
    pen.clip((c) => c.roundRect(-0.42, -0.42, 0.84, 0.42, 0.1), () => {
      for (let i = 0; i < 9; i++) pen.flat(light(look, a, 0.24), -0.4 + i * 0.1, -0.42, 0.03, 0.42);
    });
    pen.box(b, -0.2, -0.38, 0.34, 0.25, 0.07);
    pen.disc(deep(look, b, 0.35), -0.03, -0.255, 0.02);
    for (let i = 0; i < 14; i++) pen.line(gold, 0.022, [-0.37 + i * 0.057, -0.02], [-0.37 + i * 0.057, 0.05]);
  },
  // An apple with one bite
  (pen, yard) => {
    const { red, wood, leaf, look } = yard;
    under(pen, yard, (c) => c.arc(0, 0.01, 0.16, 0, TAU), 1.8);
    pen.blob(red, [[0, -0.12], [0.12, -0.15], [0.18, -0.02], [0.1, 0.15], [0, 0.13], [-0.1, 0.15], [-0.18, -0.02], [-0.12, -0.15]]);
    pen.blob(light(look, yard.gold, 0.6), [[0.19, -0.07], [0.09, -0.05], [0.08, 0.05], [0.17, 0.07]], 0.014);
    gleam(pen, red, -0.09, -0.06, 0.035);
    pen.line(wood, 0.022, [0, -0.11], [0.02, -0.2]);
    pen.blob(leaf, [[0.02, -0.17], [0.09, -0.23], [0.14, -0.19], [0.07, -0.15]], 0.012);
  },
];

// ── Vehicles from above, the front to the right, about 0.42 long ─────────

const wheels = (pen: Pen, line: string, xs: readonly number[], w: number) => {
  for (const x of xs) for (const s of [-1, 1]) pen.flat(line, x - 0.032, s * w - 0.018, 0.064, 0.036, 0.012);
};
const VEHICLES: readonly Drawing[] = [
  // A round little car
  (pen, yard) => {
    const { a, line, look } = yard;
    wheels(pen, line, [-0.1, 0.1], 0.078);
    boxy(pen, yard, a, -0.17, -0.075, 0.34, 0.15, 0.06);
    pen.box(light(look, yard.water, 0.4), -0.095, -0.056, 0.17, 0.112, 0.035, 0.012);
    pen.box(light(look, a, 0.2), -0.065, -0.056, 0.095, 0.112, 0.02, 0.012);
  },
  // The bus
  (pen, yard) => {
    const { b, line, look } = yard;
    wheels(pen, line, [-0.14, 0.14], 0.085);
    boxy(pen, yard, b, -0.23, -0.083, 0.46, 0.166, 0.035, 1.4);
    pen.flat(light(look, yard.water, 0.4), 0.17, -0.065, 0.03, 0.13, 0.01);
    for (let i = 0; i < 4; i++) pen.box(light(look, b, 0.4), -0.19 + i * 0.085, -0.045, 0.06, 0.09, 0.015, 0.01);
  },
  // Long wood
  (pen, yard) => {
    const { a, wood, line, look } = yard;
    wheels(pen, line, [-0.16, -0.06, 0.15], 0.082);
    boxy(pen, yard, deep(look, a, 0.3), -0.23, -0.07, 0.34, 0.14, 0.02);
    for (const y of [-0.045, 0, 0.045]) pen.limb(wood, [[-0.24, y], [0.07, y]], [0.024, 0.024], 0.012);
    boxy(pen, yard, a, 0.1, -0.078, 0.13, 0.156, 0.03, 1.2);
    pen.flat(light(look, yard.water, 0.4), 0.175, -0.055, 0.028, 0.11, 0.01);
  },
  // To the rescue
  (pen, yard) => {
    const { red, line, look, gold } = yard;
    wheels(pen, line, [-0.14, 0.14], 0.085);
    boxy(pen, yard, red, -0.23, -0.083, 0.46, 0.166, 0.025, 1.4);
    for (const y of [-0.032, 0.032]) pen.line(look.pale, 0.014, [-0.24, y], [0.1, y]);
    for (let i = 0; i < 7; i++) pen.line(look.pale, 0.012, [-0.22 + i * 0.05, -0.032], [-0.22 + i * 0.05, 0.032]);
    pen.flat(light(look, yard.water, 0.4), 0.18, -0.06, 0.028, 0.12, 0.01);
    pen.disc(gold, 0.14, 0, 0.026);
  },
  // The tractor
  (pen, yard) => {
    const { leaf, line, gold, look } = yard;
    for (const s of [-1, 1]) {
      pen.box(line, -0.17, s * 0.095 - 0.03, 0.16, 0.06, 0.02, 0.01);
      pen.flat(gold, -0.11, s * 0.095 - 0.012, 0.04, 0.024);
      pen.flat(line, 0.09, s * 0.07 - 0.018, 0.08, 0.036, 0.01);
    }
    boxy(pen, yard, leaf, -0.15, -0.055, 0.34, 0.11, 0.025);
    pen.box(light(look, leaf, 0.35), -0.13, -0.05, 0.13, 0.1, 0.02, 0.012);
    pen.disc(line, 0.09, 0, 0.016);
  },
  // Faster than allowed
  (pen, yard) => {
    const { c, line, look } = yard;
    wheels(pen, line, [-0.13, 0.12], 0.088);
    under(pen, yard, (p) => p.ellipse(0, 0, 0.21, 0.06, 0, 0, TAU));
    pen.blob(c, [[-0.2, -0.055], [0, -0.065], [0.17, -0.035], [0.22, 0], [0.17, 0.035], [0, 0.065], [-0.2, 0.055]]);
    pen.box(c, -0.23, -0.085, 0.05, 0.17, 0.012);
    pen.flat(look.pale, -0.18, -0.018, 0.37, 0.036);
    pen.ball(line, -0.03, 0, 0.042, 0.036, 0, 0);
    pen.disc(yard.gold, -0.035, 0, 0.026);
  },
  // Ice for everybody
  (pen, yard) => {
    const { look, b, red, gold, line } = yard;
    wheels(pen, line, [-0.13, 0.12], 0.085);
    boxy(pen, yard, look.pale, -0.2, -0.08, 0.39, 0.16, 0.035, 1.3);
    for (let i = 0; i < 4; i++) pen.flat(i % 2 ? red : b, -0.18 + i * 0.045, -0.07, 0.045, 0.14);
    pen.facet(gold, [0.02, -0.03], [0.1, 0], [0.02, 0.03]);
    pen.ball(light(look, red, 0.4), 0.015, 0, 0.036, 0.036, 0, 0.01);
    pen.flat(light(look, yard.water, 0.4), 0.135, -0.058, 0.028, 0.116, 0.01);
  },
  // Digs where it wants
  (pen, yard) => {
    const { gold, line, look } = yard;
    for (const s of [-1, 1]) pen.box(line, -0.17, s * 0.08 - 0.025, 0.27, 0.05, 0.025, 0.01);
    boxy(pen, yard, gold, -0.16, -0.07, 0.22, 0.14, 0.03, 1.3);
    pen.box(light(look, yard.water, 0.4), -0.04, -0.06, 0.08, 0.06, 0.015, 0.012);
    pen.limb(gold, [[0.0, 0.035], [0.13, 0.05], [0.21, 0.0]], [0.026, 0.022, 0.018], 0.014);
    pen.poly(deep(look, gold, 0.45), [[0.19, -0.05], [0.26, -0.04], [0.26, 0.05], [0.19, 0.04]], 0.014);
  },
];

/** Asleep on the crossing, seen from above */
const sleepingCat: Drawing = (pen, yard) => {
  const { look, line } = yard;
  const fur = near(look, 30, 0.66);
  const dark = deep(look, fur, 0.42);
  const body: readonly Dot[] = [[-0.36, 0.02], [-0.24, -0.24], [0.06, -0.29], [0.32, -0.14], [0.36, 0.1], [0.16, 0.26], [-0.16, 0.26]];
  under(pen, yard, (c) => traceSmooth(c, body), 2);
  pen.blob(fur, body, 0.022);
  for (const [x, y] of [[-0.16, -0.25], [0, -0.28], [0.15, -0.24], [0.27, -0.14]]) pen.limb(dark, [[x, y + 0.01], [x * 0.75, y * 0.55]], [0.024, 0.01], 0);
  pen.limb(fur, [[0.33, 0.06], [0.24, 0.27], [-0.02, 0.32], [-0.24, 0.24]], [0.06, 0.055, 0.05, 0.04], 0.022);
  for (const [x, y] of [[0.24, 0.27], [0.08, 0.315], [-0.08, 0.3]]) pen.line(dark, 0.034, [x, y - 0.03], [x + 0.01, y + 0.03]);
  pen.at(-0.2, 0.05, 0.19, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.3], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.3], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    for (const s of [-1, 1]) h.arc(line, 0.12, s * 0.42, -0.04, 0.2, 0.2, Math.PI - 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    for (const s of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(line, 0.05, [s * 0.55, dy], [s * 1.2, dy + (dy - 0.32)]);
  }, -0.2, false, 0.11);
  pen.limb(fur, [[-0.02, 0.2], [-0.16, 0.24]], [0.045, 0.045], 0.018);
};
/** The road goes through it, from left to right */
const sockTunnel: Drawing = (pen, yard) => {
  const { look, a, line, red } = yard;
  const shape: readonly Dot[] = [[-0.36, -0.23], [0.02, -0.22], [0.3, -0.24], [0.33, 0], [0.31, 0.23], [0.02, 0.22], [-0.12, 0.26], [-0.2, 0.46], [-0.42, 0.44], [-0.44, 0.2], [-0.38, 0]];
  under(pen, yard, (c) => traceSmooth(c, shape), 2);
  pen.blob(a, shape, 0.022);
  pen.clip((c) => traceSmooth(c, shape), () => {
    for (let i = 0; i < 5; i++) pen.flat(i % 2 ? look.pale : red, -0.24 + i * 0.09, -0.3, 0.045, 0.55);
    pen.disc(red, -0.36, 0.46, 0.17);
    pen.flat(withAlpha(look.ink, 0.16), -0.5, 0.12, 0.9, 0.4);
    pen.flat(withAlpha(look.pale, 0.28), -0.4, -0.17, 0.8, 0.035);
  });
  pen.box(light(look, a, 0.3), 0.24, -0.25, 0.11, 0.5, 0.04, 0.02);
  for (let i = 0; i < 6; i++) pen.line(deep(look, a, 0.2), 0.01, [0.26, -0.2 + i * 0.08], [0.33, -0.2 + i * 0.08]);
  pen.ball(line, 0.355, 0, 0.035, 0.18, 0, 0.012);
  pen.ball(line, -0.4, 0.0, 0.03, 0.14, 0.05, 0.012);
};
/** Plans something large */
const planningHand: Drawing = (pen, yard) => {
  const { look, skin, sleeve, b } = yard;
  const arm: readonly Dot[] = [[0.62, -0.66], [0.4, -0.42], [0.22, -0.22]];
  under(pen, yard, (c) => {
    c.moveTo(0.52, -0.76);
    c.lineTo(0.08, -0.28);
    c.lineTo(0.3, -0.08);
    c.lineTo(0.76, -0.54);
    c.closePath();
  }, 3);
  // An arch, big enough for everybody
  pen.at(-0.06, 0.08, 1, (p) => {
    const arch = (c: Ctx) => {
      c.moveTo(-0.3, 0.17);
      c.lineTo(-0.3, -0.17);
      c.lineTo(0.3, -0.17);
      c.lineTo(0.3, 0.17);
      c.lineTo(0.15, 0.17);
      c.arc(0, 0.17, 0.15, 0, Math.PI, true);
      c.closePath();
    };
    under(p, { ...yard, turn: yard.turn - 0.2 }, arch, 3);
    p.poly(deep(look, b, 0.35), [[-0.3, -0.17], [-0.25, -0.22], [0.35, -0.22], [0.35, 0.12], [0.3, 0.17], [0.3, -0.17]]);
    p.form(b, arch, 0.02);
    p.line(light(look, b, 0.45), 0.018, [-0.26, -0.14], [0.26, -0.14]);
  }, -0.2);
  const fold = deep(look, skin, 0.3);
  for (const [i, to] of ([[-0.1, 0.06], [-0.01, 0.12], [0.08, 0.14]] as const).entries()) pen.limb(skin, [[0.1 + i * 0.05, -0.18 + i * 0.05], [to[0] + 0.01, to[1] - 0.14], to], [0.052, 0.045, 0.036], 0.018);
  pen.blob(skin, [[0.06, -0.2], [0.2, -0.32], [0.34, -0.2], [0.26, -0.04], [0.12, -0.05]], 0.018);
  pen.limb(skin, [[0.12, -0.24], [-0.04, -0.24], [-0.14, -0.14]], [0.055, 0.045, 0.036], 0.018);
  pen.disc(light(look, skin, 0.5), -0.135, -0.135, 0.02);
  for (const [x, y] of [[0.12, -0.12], [0.18, -0.08]]) pen.line(fold, 0.01, [x, y], [x + 0.03, y + 0.02]);
  // Its owner lies on the rug
  const trousers = distinct(sleeve, [...yard.colors].reverse(), 80);
  const back: readonly Dot[] = [[0.66, -0.76], [0.88, -0.94], [1.1, -1.12]];
  for (const to of [[1.42, -1.6], [1.62, -1.38]] as const) {
    under(pen, yard, (c) => c.ellipse(to[0] - 0.14, to[1] + 0.13, 0.3, 0.1, -0.75, 0, TAU), 2);
    pen.limb(trousers, [[1.1, -1.14], [to[0] - 0.12, to[1] + 0.16], to], [0.13, 0.1, 0.075], 0.022);
    pen.limb(look.pale, [to, [to[0] + 0.11, to[1] - 0.07]], [0.07, 0.055], 0.018);
  }
  pen.limb(sleeve, [[0.7, -0.92], [0.44, -1.1], [0.26, -0.96]], [0.12, 0.1, 0.08], 0.022);
  pen.ball(skin, 0.23, -0.92, 0.07);
  under(pen, yard, (c) => c.ellipse(0.9, -0.92, 0.36, 0.2, -0.7, 0, TAU), 2);
  pen.limb(sleeve, [arm[0], arm[1], [0.29, -0.29]], [0.15, 0.13, 0.115], 0.022);
  pen.limb(sleeve, back, [0.23, 0.22, 0.17], 0.022);
  pen.limb(sleeve, [between(arm[0], arm[1], -0.1), between(arm[0], arm[1], 0.5)], [0.148, 0.138], 0);
  for (const t of [-0.75, -0.4, -0.05, 0.3, 0.65]) {
    const [x, y] = between([0.62, -0.66], [0.32, -0.32], t);
    const wide = t < 0 ? 0.13 : 0.09;
    pen.line(light(look, sleeve, 0.45), 0.034, [x - wide, y - wide], [x + wide, y + wide]);
  }
  const hair = distinct(sleeve, look.hairs, 60);
  pen.ball(skin, 0.45, -0.72, 0.16, 0.14, 0.8);
  pen.ball(hair, 0.51, -0.79, 0.2, 0.19);
  for (const t of [1.6, 2.4, 3.2]) pen.curve(light(look, hair, 0.25), 0.016, [[0.55, -0.83], polar(0.1, t, 0.53, -0.8), polar(0.17, t + 0.2, 0.51, -0.79)]);
};
const biscuit: Drawing = (pen, yard) => {
  const { look, gold, wood } = yard;
  const dough = lerpColor(gold, wood, 0.35);
  const edge = Array.from({ length: 24 }, (_, i): Dot => polar(i % 2 ? 0.2 : 0.22, (i / 24) * TAU));
  under(pen, yard, (c) => traceSmooth(c, edge), 1.4);
  pen.blob(dough, edge, 0.018);
  pen.disc(light(look, dough, 0.2), -0.01, -0.012, 0.165);
  for (const [x, y] of [[-0.08, -0.07], [0.05, -0.1], [0.1, 0.02], [-0.02, 0.02], [-0.1, 0.07], [0.04, 0.11]]) pen.ball(deep(look, wood, 0.5), x, y, 0.026, 0.022, 0.4, 0);
  for (const [x, y] of [[0.25, 0.13], [0.21, 0.2], [-0.26, 0.14]]) pen.disc(dough, x, y, 0.018);
};

// scheme-mode: semantic — bg tints the rug's meadows, foregrounds paint town and toys
export const roadRugToyCars: PatternGenerator = {
  name: 'road-rug-toy-cars',
  displayName: 'Road Rug Toy Cars',
  description:
    'A play rug with a woven town comes to life: wooden cars queue behind a sleeping cat, a sock is the tunnel, a biscuit blocks the bridge between two rugs, and a large hand has plans.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roadWidth = getParam(options, paramDefs, 'roadWidth');
    const town = getParam(options, paramDefs, 'town');
    const playthings = getParam(options, paramDefs, 'playthings');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 88);
    const [slideX, slideY, firstTown, firstThing, firstStory] = rolls(forkRand(rand), 5);
    const roadAt = forkPlaces(rand);
    const blockAt = forkPlaces(rand);
    const carAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = paintsOf(look, 0.38, 0.74);
    const green = look.single ? look.brights[0] : nearestHue(look.brights, 140);
    const grass = night ? lerpColor(toned(look, green, 0.34), bg, 0.3) : lerpColor(toned(look, green, 0.72), bg, 0.36);
    const asphalt = night ? lerpColor(ink, pale, 0.16) : lerpColor(toned(look, bg, 0.46), ink, 0.1);
    const kerb = lerpColor(grass, pale, night ? 0.4 : 0.6);
    const wood = lerpColor(near(look, 28, 0.5), near(look, 36, 0.62), 0.4);
    const base: Omit<Yard, 'a' | 'b' | 'c' | 'turn'> = {
      look,
      line,
      colors,
      grass,
      leaf: toned(look, green, night ? 0.52 : 0.42),
      gold: near(look, 45, 0.76),
      red: near(look, 5, 0.5),
      wood,
      water: near(look, 210, 0.58),
      sleeve: colors[0],
      skin: look.skins[0],
    };
    const yardOf = (roll: number, behind: string, turn = 0): Yard => {
      const a = distinct(behind, [...colors.slice(Math.floor(roll * colors.length)), ...colors, pale], 80);
      const b = distinct(a, [...colors.slice(Math.floor((roll * 7) % 1 * colors.length)), ...colors, pale], 80);
      return { ...base, a, b, c: distinct(b, [...colors, pale].reverse(), 80), turn };
    };

    const period = ROWS + FLOOR;
    const [offX, offY] = [slideX - 0.5, (slideY - 0.5) * period];
    const xOf = (col: number) => col + offX;
    const yOf = (row: number) => row + Math.floor(row / ROWS) * FLOOR + offY;
    const [col0, col1] = [Math.floor(-halfX - offX) - 3, Math.ceil(halfX - offX) + 1];
    const rows: number[] = [];
    for (let rug = Math.floor((-halfY - offY - 1) / period); rug * period + offY < halfY + 2.4; rug++) for (let r = 0; r < ROWS; r++) {
      const row = rug * ROWS + r;
      if (yOf(row) > -halfY - 1.3 && yOf(row) < halfY + 2.4) rows.push(row);
    }
    const lastOf = (row: number) => wrap(row, ROWS) === ROWS - 1;
    // Stories on crossings: 0 cat, 1 sock, 2 hand
    const tale = (row: number, col: number): number => {
      const place = wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
      return place === 0 ? wrap(row, 3) : -1;
    };
    /** A road from this field to the one on the right, or to the one below */
    const bridge = (row: number, col: number) => lastOf(row) && wrap(col + Math.floor(row / ROWS) * 2, 4) === 1;
    const right = (row: number, col: number): boolean => roadAt(row, col, 1)() < 0.76 || tale(row, col) >= 0 || tale(row, col + 1) >= 0;
    const below = (row: number, col: number): boolean => (lastOf(row) ? bridge(row, col) : roadAt(row, col, 2)() < 0.66 || tale(row, col) === 0 || tale(row + 1, col) === 0);
    /** Which of its sides a field's road reaches: right, down, left, up */
    const sidesOf = (row: number, col: number) => [right(row, col), below(row, col), right(row, col - 1), below(row - 1, col)];
    const WAYS: readonly Dot[] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

    // ── Floor, rugs and fringes ─────────
    pen.flat(lerpColor(wood, pale, night ? 0.05 : 0.3), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const rugs = [...new Set(rows.map((row) => Math.floor(row / ROWS)))];
    for (const rug of rugs) {
      const top = yOf(rug * ROWS) - 0.5;
      const tone = lerpColor(wood, pale, night ? 0.05 : 0.3);
      for (const y of [top - FLOOR + 0.2, top - 0.2]) pen.line(deep(look, tone, 0.3), 0.012, [-halfX - 0.1, y], [halfX + 0.1, y]);
      for (let col = col0; col <= col1; col++) pen.line(deep(look, tone, 0.3), 0.012, [xOf(col), top - FLOOR + 0.2], [xOf(col), top - 0.2]);
    }
    const thread = lerpColor(pale, near(look, 45, 0.76), 0.25);
    for (const rug of rugs) {
      const top = yOf(rug * ROWS) - 0.5;
      pen.flat(withAlpha(ink, 0.25), -halfX - 0.1, top, halfX * 2 + 0.2, ROWS + 0.07);
      for (let i = Math.floor((-halfX - offX) / 0.07); i * 0.07 + offX < halfX + 0.1; i++) {
        const x = i * 0.07 + offX;
        const lean = (roadAt(i, rug, 9)() - 0.5) * 0.05;
        pen.line(thread, 0.034, [x, top + 0.02], [x + lean, top - 0.13]);
        pen.line(thread, 0.034, [x, top + ROWS - 0.02], [x - lean, top + ROWS + 0.13]);
      }
      pen.flat(grass, -halfX - 0.1, top, halfX * 2 + 0.2, ROWS);
      for (const y of [top, top + ROWS - 0.05]) pen.flat(near(look, 5, 0.5), -halfX - 0.1, y, halfX * 2 + 0.2, 0.05);
    }

    // ── Town, one block on each corner ─────────
    for (const row of rows) for (let col = col0; col <= col1; col++) {
      const [x, y] = [xOf(col), yOf(row)];
      // The corner below on the right is inside the rug
      const [field, shade] = rolls(blockAt(row, col, 2), 2);
      if (!lastOf(row)) {
        const kind = wrap(col * 3 + row * 7 + Math.floor(firstTown * TOWN.length), TOWN.length);
        const roll = blockAt(row, col)();
        if (field < 0.55) pen.flat(lerpColor(grass, colors[Math.floor(shade * colors.length)], 0.3), x + 0.2, y + 0.2, 0.6, 0.6, 0.12);
        if (roll < town) pen.at(x + 0.5, y + 0.5, 1.02, (p) => TOWN[kind](p, yardOf(shade, grass)));
        else tree(pen, yardOf(0, grass), x + 0.5, y + 0.52, 1.3);
      }
      const own = yardOf(0, grass);
      if (!right(row, col)) for (const [dx, dy, s] of [[-0.07, -0.02, 1.3], [0.08, 0.05, 1.1]]) tree(pen, own, x + 0.5 + dx, y + dy, s);
      if (!lastOf(row) && !below(row, col)) for (const [dx, dy, s] of [[-0.09, 0, 1.1], [0.05, 0.03, 1.4]]) tree(pen, own, x + dx, y + 0.5 + dy, s);
    }

    // ── Roads: they meet in the middle of every side ─────────
    const roads = (color: string, wide: number, dashed = false) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = wide;
      ctx.lineCap = dashed ? 'butt' : 'round';
      ctx.lineJoin = 'round';
      if (dashed) ctx.setLineDash([0.0785, 0.0785]);
      for (const row of rows) for (let col = col0; col <= col1; col++) {
        const [x, y] = [xOf(col), yOf(row)];
        const sides = sidesOf(row, col);
        const open = [0, 1, 2, 3].filter((i) => sides[i]);
        ctx.beginPath();
        if (open.length === 2 && (open[1] - open[0]) % 2 === 1) {
          const [a, b] = [WAYS[open[0]], WAYS[open[1]]];
          ctx.moveTo(x + a[0] / 2, y + a[1] / 2);
          ctx.arcTo(x, y, x + b[0] / 2, y + b[1] / 2, 0.5);
          ctx.lineTo(x + b[0] / 2, y + b[1] / 2);
        } else for (const i of open) {
          ctx.moveTo(x + WAYS[i][0] / 2, y + WAYS[i][1] / 2);
          ctx.lineTo(x + (dashed && open.length > 2 ? WAYS[i][0] * roadWidth * 0.95 : 0), y + (dashed && open.length > 2 ? WAYS[i][1] * roadWidth * 0.95 : 0));
        }
        ctx.stroke();
        // A road that ends has a place to turn
        if (open.length === 1 && !dashed) pen.disc(color, x, y, wide * 0.72);
      }
      ctx.setLineDash([]);
    };
    roads(kerb, roadWidth + 0.055);
    roads(asphalt, roadWidth);
    roads(lerpColor(asphalt, pale, 0.75), 0.018, true);
    for (const row of rows) for (let col = col0; col <= col1; col++) {
      const sides = sidesOf(row, col);
      if (sides.filter(Boolean).length < 3) continue;
      sides.forEach((on, i) => {
        if (on) pen.at(xOf(col), yOf(row), 1, (p) => {
          for (let k = 0; k < 5; k++) p.flat(lerpColor(asphalt, pale, 0.75), roadWidth * 0.62, (k - 2) * roadWidth * 0.19 - 0.016, 0.075, 0.032);
        }, (i * Math.PI) / 2);
      });
    }
    // The weave: ribs across the whole rug
    const rib = Math.max(0.036, 3 / unit);
    ctx.lineCap = 'butt';
    for (const rug of rugs) {
      const top = yOf(rug * ROWS) - 0.5;
      ctx.beginPath();
      for (let i = 0; i * rib < ROWS; i++) {
        ctx.moveTo(-halfX - 0.1, top + i * rib);
        ctx.lineTo(halfX + 0.1, top + i * rib);
      }
      ctx.strokeStyle = withAlpha(ink, 0.13);
      ctx.lineWidth = rib * 0.3;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(pale, 0.12);
      ctx.setLineDash([rib * 1.1, rib * 1.1]);
      ctx.lineDashOffset = -halfX - 0.1 - offX;
      ctx.translate(0, rib / 2);
      ctx.stroke();
      ctx.translate(0, -rib / 2);
      ctx.setLineDash([]);
    }

    // ── Bridges of wood from rug to rug ─────────
    for (const row of rows) if (lastOf(row)) for (let col = col0; col <= col1; col++) {
      if (!bridge(row, col)) continue;
      const w = roadWidth + 0.1;
      pen.at(xOf(col), yOf(row) + 0.5 + FLOOR / 2, 1, (p) => {
        const yard = yardOf(0.3, wood);
        under(p, yard, (c) => c.rect(-w / 2, -FLOOR / 2 - 0.12, w, FLOOR + 0.24), 1.6);
        for (let i = 0; i < 9; i++) p.box(i % 2 ? light(look, wood, 0.24) : light(look, wood, 0.12), -w / 2, -FLOOR / 2 - 0.12 + (i * (FLOOR + 0.24)) / 9, w, (FLOOR + 0.24) / 9, 0.01, 0.012);
        for (const s of [-1, 1]) p.box(yard.a, s * (w / 2) - 0.03, -FLOOR / 2 - 0.15, 0.06, FLOOR + 0.3, 0.02);
      });
    }

    // ── Vehicles, one place on every way out of a field ─────────
    const lane = roadWidth * 0.24;
    const drive = (row: number, col: number, i: number, x: number, y: number, turn: number, out = lane) => {
      const [kind, roll, , slip] = rolls(carAt(row, col, i), 4);
      const at: Dot = [x - Math.sin(turn) * out, y + Math.cos(turn) * out];
      pen.at(at[0], at[1], 0.86 + (roadWidth - 0.36) * 0.9, (p) => VEHICLES[Math.floor(kind * VEHICLES.length)](p, yardOf(roll, asphalt, turn + (slip - 0.5) * 0.12)), turn + (slip - 0.5) * 0.12);
    };
    for (const row of rows) for (let col = col0; col <= col1; col++) {
      const [x, y] = [xOf(col), yOf(row)];
      const sides = sidesOf(row, col);
      const open = [0, 1, 2, 3].filter((i) => sides[i]);
      const own = tale(row, col);
      const bend = open.length === 2 && (open[1] - open[0]) % 2 === 1;
      if (bend) {
        const [there, way] = rolls(carAt(row, col, 20), 2);
        if (there < playthings * 0.7) {
          // On the arc around the corner between both sides
          const [a, b] = [WAYS[open[0]], WAYS[open[1]]];
          const [cx, cy] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          const l = Math.hypot(cx, cy);
          const out = 0.5 - lane * (way < 0.5 ? 1 : -1);
          const turn = Math.atan2(-cx, cy) + (way < 0.5 ? Math.PI : 0);
          drive(row, col, 4, x + cx - (cx / l) * out, y + cy - (cy / l) * out, turn, 0);
        }
        continue;
      }
      for (const i of open) {
        const [there, way] = rolls(carAt(row, col, 10 + i), 2);
        const next: Dot = i === 0 ? [row, col + 1] : i === 1 ? [row + 1, col] : i === 2 ? [row, col - 1] : [row - 1, col];
        const jam = own === 0 || tale(next[0], next[1]) === 0;
        if (own > 0 || there > playthings * (jam ? 1.1 : 0.62)) continue;
        // Everybody waits for the cat
        const outward = own === 0 ? false : jam ? true : way < 0.5;
        const far = own === 0 ? 0.52 : 0.3;
        drive(row, col, i, x + WAYS[i][0] * far, y + WAYS[i][1] * far, (i * Math.PI) / 2 + (outward ? 0 : Math.PI));
      }
    }

    // ── Things that nobody has tidied away ─────────
    for (const row of rows) for (let col = col0; col <= col1; col++) {
      const [x, y] = [xOf(col), yOf(row)];
      const [there, turn, roll] = rolls(blockAt(row, col, 5), 3);
      const own = tale(row, col);
      if (own >= 0 && blockAt(row, col, 6)() < 0.3 + playthings) {
        const lean = own === 2 ? 0 : (turn - 0.5) * 0.3;
        pen.at(x, y, own === 1 ? (roadWidth + 0.06) / 0.42 : 1, (p) => [sleepingCat, sockTunnel, planningHand][own](p, { ...yardOf(roll, asphalt, lean), sleeve: colors[Math.floor(roll * colors.length)], skin: pick(look.skins, turn) }), own === 1 ? 0 : lean);
      }
      if (bridge(row, col) && blockAt(row, col, 7)() < playthings) pen.at(x + 0.02, y + 0.5 + FLOOR / 2, 1, (p) => biscuit(p, yardOf(roll, wood)));
      if (!lastOf(row) && there < playthings * 0.5) {
        const kind = wrap(col * 4 + row * 3 + Math.floor(firstThing * THINGS.length), THINGS.length);
        const lean = kind === 9 ? 0 : (turn - 0.5) * 1.2;
        pen.at(x + 0.5, y + 0.5, 1, (p) => THINGS[kind](p, yardOf(roll, grass, lean)), lean);
      }
    }
    ctx.restore();
  },
};
