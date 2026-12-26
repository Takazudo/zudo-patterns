import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'catSize', label: 'Cat Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cushionPatterns', label: 'Cushion Patterns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'naps', label: 'Naps', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Two shapes that fill the plane. A field is one unit wide; cats lie on the even fields. ─────────

/** The four sides of a cat, clockwise from the tip of an ear. A cushion gets what they leave. */
const TOP: readonly Dot[] = [[0, 0], [0.07, 0.085], [0.15, 0.115], [0.25, 0.1], [0.345, -0.035], [0.415, 0.13], [0.53, 0.05], [0.7, -0.05], [0.87, -0.055], [1, 0]];
const RIGHT: readonly Dot[] = [[1, 0], [1.07, 0.13], [1.095, 0.34], [1.09, 0.6], [1.055, 0.84], [1, 1]];
const BOTTOM: readonly Dot[] = [[1, 1], [0.87, 0.9], [0.68, 0.815], [0.48, 0.79], [0.29, 0.83], [0.13, 0.925], [0, 1]];
const LEFT: readonly Dot[] = [[0, 1], [0.005, 0.86], [-0.05, 0.7], [-0.1, 0.52], [-0.1, 0.32], [-0.045, 0.14], [0, 0]];
/** Places of the outline that stay sharp */
const SHARP = new Set(['0,0', '0.345,-0.035', '0.415,0.13', '1,0', '1,1', '0,1']);

const moved = (points: readonly Dot[], dx: number, dy: number) => points.map(([x, y]): Dot => [x + dx, y + dy]);
const backwards = (points: readonly Dot[]) => [...points].reverse();

/** A smooth side of a shape that keeps its corners; every shape that shares it draws the same line */
function side(c: Ctx, points: readonly Dot[], dx = 0, dy = 0) {
  const sharp = ([x, y]: Dot) => SHARP.has(`${Math.round((x - dx) * 1000) / 1000},${Math.round((y - dy) * 1000) / 1000}`);
  for (let i = 0; i < points.length - 1; i++) {
    const [b, d] = [points[i], points[i + 1]];
    const a = i === 0 || sharp(b) ? b : points[i - 1];
    const e = i + 2 >= points.length || sharp(d) ? d : points[i + 2];
    c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
  }
}
const catShape = (c: Ctx) => {
  c.moveTo(0, 0);
  for (const part of [TOP, RIGHT, BOTTOM, LEFT]) side(c, part);
  c.closePath();
};
const cushionShape = (c: Ctx) => {
  c.moveTo(0, 0);
  side(c, moved(backwards(BOTTOM), 0, -1), 0, -1);
  side(c, moved(backwards(LEFT), 1, 0), 1, 0);
  side(c, moved(backwards(TOP), 0, 1), 0, 1);
  side(c, moved(backwards(RIGHT), -1, 0), -1, 0);
  c.closePath();
};

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  kind: 'tabby' | 'patches' | 'plain' | 'spots' | 'mask' | 'bib' | 'rings' | 'swirl' | 'socks' | 'flecks';
}
type Mood = 'sleep' | 'happy' | 'awake' | 'yawn' | 'cross';

function fur(pen: Pen, { base, mark, second, belly, kind }: Coat, line: string) {
  pen.flat(base, -0.2, -0.2, 1.5, 1.4);
  if (kind === 'tabby') for (let i = 0; i < 7; i++) {
    const x = 0.42 + i * 0.105;
    pen.limb(mark, [[x, -0.12], [x + 0.03, 0.16], [x - 0.02 + i * 0.012, 0.36 + (i % 2) * 0.07]], [0.028, 0.024, 0.004], 0);
  }
  if (kind === 'patches') {
    pen.blob(mark, [[0.46, -0.1], [0.72, -0.12], [0.78, 0.2], [0.6, 0.34], [0.44, 0.2]], 0);
    pen.blob(second, [[0.9, 0.12], [1.2, 0.1], [1.2, 0.66], [0.94, 0.6], [0.82, 0.36]], 0);
    pen.disc(mark, 0.62, 0.66, 0.1, 0.07);
  }
  if (kind === 'spots') for (let j = 0; j < 7; j++) for (let i = 0; i < 7; i++) {
    const [x, y] = [0.44 + i * 0.12 + (j % 2) * 0.06, -0.02 + j * 0.115];
    pen.disc(mark, x, y, 0.036, 0.03);
    pen.disc(base, x + 0.004, y + 0.004, 0.015, 0.012);
  }
  if (kind === 'rings') for (let i = 0; i < 6; i++) pen.arc(mark, 0.038, 0.74, 0.42, 0.09 + i * 0.1, 0, TAU);
  if (kind === 'swirl') pen.curve(mark, 0.045, Array.from({ length: 22 }, (_, i) => polar(0.04 + i * 0.019, i * 0.6, 0.74, 0.34)));
  if (kind === 'bib') pen.disc(belly, 0.36, 0.78, 0.2, 0.2);
  if (kind === 'flecks') for (let i = 0; i < 46; i++) pen.limb(i % 3 ? mark : second, [[0.4 + wrap(i * 0.618, 1) * 0.72, -0.05 + (i / 46) * 0.94], [0.44 + wrap(i * 0.618, 1) * 0.72, -0.02 + (i / 46) * 0.94]], [0.011, 0.005], 0);
  if (kind === 'mask') pen.disc(mark, 1.06, 0.86, 0.2, 0.26);
  // Shade on the side away from the light
  pen.form(withAlpha(line, 0.15), (c) => {
    c.moveTo(1.2, 0.1);
    c.quadraticCurveTo(1.02, 0.62, 0.5, 0.7);
    c.lineTo(0.2, 1);
    c.lineTo(1.2, 1.1);
    c.closePath();
  }, 0);
}

function face(pen: Pen, coat: Coat, mood: Mood, line: string, pink: string, eye: string) {
  const { look } = pen;
  const { base, mark, second, belly, kind } = coat;
  // Head with a radius of one
  const skull: Dot[] = [[0, -0.86], [0.6, -0.76], [1, -0.22], [1.04, 0.24], [0.72, 0.72], [0, 0.9], [-0.72, 0.72], [-1.04, 0.24], [-1, -0.22], [-0.6, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace, 0);
  pen.clip(trace, () => {
    if (kind === 'tabby' || kind === 'rings' || kind === 'swirl') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.42]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.56, 0.6, 0.4);
      pen.disc(second, 0.8, -0.58, 0.44, 0.46);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.16], [0.84, 0.16]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'flecks') for (const [x, y] of [[-0.5, -0.5], [0.4, -0.56], [0.1, -0.4], [0.7, -0.2], [-0.8, 0.1]]) pen.limb(mark, [[x, y], [x + 0.12, y + 0.09]], [0.05, 0.02], 0);
    if (kind === 'mask') pen.disc(mark, 0, 0.18, 0.68, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  // The contour of the head on the body
  pen.stroke(line, 0.085, (c) => traceSmooth(c, [skull[1], skull[2], skull[3], skull[4], skull[5], skull[6]], false));
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.46, -0.04];
    const under = kind === 'patches' && s < 0 ? mark : kind === 'mask' ? mark : base;
    const dark = distinct(under, [line, look.pale], 95);
    if (mood === 'awake' || mood === 'cross') {
      pen.ball(eye, x, y, 0.25, mood === 'cross' ? 0.2 : 0.26, 0, 0.08);
      pen.disc(look.ink, x + 0.02, y + 0.02, 0.1, mood === 'cross' ? 0.17 : 0.22);
      pen.disc(look.pale, x - 0.05, y - 0.09, 0.055);
      if (mood === 'cross') pen.line(dark, 0.1, [x + s * 0.26, y - 0.36], [x - s * 0.2, y - 0.2]);
    } else {
      const up = mood !== 'sleep';
      pen.arc(dark, 0.1, x, y + (up ? 0.1 : -0.08), 0.21, up ? Math.PI * 1.1 : Math.PI * 0.1, up ? Math.PI * 1.9 : Math.PI * 0.9);
    }
  }
  const lip = distinct(muzzle, [line, look.pale], 95);
  if (mood === 'yawn') {
    pen.ball(lerpColor(pink, look.ink, 0.45), 0, 0.56, 0.26, 0.3, 0, 0.07);
    pen.disc(pink, 0, 0.7, 0.16, 0.13);
    for (const s of [-1, 1]) pen.facet(look.pale, [s * 0.16, 0.34], [s * 0.05, 0.32], [s * 0.1, 0.48]);
  } else pen.curve(lip, 0.065, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.form(pink, (c) => {
    c.moveTo(-0.14, 0.16);
    c.quadraticCurveTo(0, 0.1, 0.14, 0.16);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.32);
    c.quadraticCurveTo(-0.08, 0.3, -0.14, 0.16);
  }, 0.04, look.ink);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(lip, 0.8), 0.032, [s * 0.5, 0.38 + k * 0.07], [s * 0.94, 0.36 + k * 0.17]);
}

function catTile(pen: Pen, coat: Coat, mood: Mood, line: string, pink: string, eye: string) {
  const { look } = pen;
  pen.clip(catShape, () => {
    fur(pen, coat, line);
    // Ears
    for (const [a, b, c2] of [[[0.03, 0.05], [0.045, 0.2], [0.12, 0.14]], [[0.335, 0.015], [0.27, 0.13], [0.375, 0.15]]] as const) pen.facet(pink, a, b, c2);
    // Tail around the paws, a hind leg and the front paws
    const tip = coat.kind === 'socks' || coat.kind === 'bib' ? coat.belly : coat.kind === 'mask' ? coat.mark : coat.base;
    pen.limb(coat.kind === 'mask' ? coat.mark : coat.base, [[1.12, 0.52], [1.04, 0.8], [0.84, 0.8], [0.56, 0.68], [0.36, 0.76]], [0.075, 0.07, 0.062, 0.058, 0.04], 0.024);
    pen.limb(tip, [[0.5, 0.7], [0.36, 0.76]], [0.05, 0.038], 0);
    if (coat.kind === 'tabby' || coat.kind === 'rings' || coat.kind === 'swirl') for (const [x, y, t] of [[0.95, 0.83, 1.4], [0.8, 0.78, 1.1], [0.66, 0.72, 1.1], [0.53, 0.7, 1.5]]) pen.line(coat.mark, 0.026, polar(0.055, t, x, y), polar(-0.055, t, x, y));
    pen.curve(line, 0.018, [[0.66, 0.6], [0.68, 0.38], [0.84, 0.28], [0.99, 0.36]]);
    const paws = coat.kind === 'socks' || coat.kind === 'bib' ? coat.belly : coat.kind === 'mask' ? coat.mark : coat.base;
    for (const [x, y, t] of [[0.09, 0.86, 1.1], [0.23, 0.79, 0.5]] as const) {
      pen.ball(paws, x, y, 0.082, 0.062, t, 0.022);
      for (const k of [-0.025, 0.02]) pen.line(distinct(paws, [line, look.pale]), 0.012, polar(0.045, t, x - Math.sin(t) * k, y + Math.cos(t) * k), polar(0.074, t, x - Math.sin(t) * k, y + Math.cos(t) * k));
    }
  });
  pen.at(0.165, 0.4, 0.255, (head) => pen.clip(() => {
    // Heads end where the field ends
    pen.ctx.scale(1 / 0.255, 1 / 0.255);
    pen.ctx.translate(-0.165, -0.4);
    catShape(pen.ctx);
    pen.ctx.translate(0.165, 0.4);
    pen.ctx.scale(0.255, 0.255);
  }, () => face(head, coat, mood, line, pink, eye)), 0, false, 0.07);
}

// ── Cushions ─────────

interface Cloth {
  base: string;
  mark: string;
  second: string;
  kind: number;
}
const CLOTHS = 11;

function cushionTile(pen: Pen, { base, mark, second, kind }: Cloth, line: string, shape: (c: Ctx) => void = cushionShape) {
  pen.clip(shape, () => {
    pen.flat(base, -0.3, -0.4, 1.7, 1.7);
    if (kind === 1) for (let i = -4; i < 14; i++) pen.facet(i % 2 ? mark : base, [i * 0.13 - 0.3, -0.4], [i * 0.13 - 0.17, -0.4], [i * 0.13 + 0.05, 1.3], [i * 0.13 - 0.08, 1.3]);
    if (kind === 2) for (let j = 0; j < 9; j++) for (let i = 0; i < 8; i++) pen.disc(mark, -0.14 + i * 0.18 + (j % 2) * 0.09, -0.26 + j * 0.16, 0.05);
    if (kind === 3) for (let j = 0; j < 9; j++) for (let i = 0; i < 9; i++) if ((i + j) % 2) pen.flat(mark, -0.16 + i * 0.16, -0.26 + j * 0.16, 0.16, 0.16);
    if (kind === 4) for (let j = 0; j < 9; j++) pen.stroke(j % 2 ? mark : second, 0.055, (c) => {
      for (let i = 0; i < 12; i++) c.lineTo(-0.2 + i * 0.13, -0.22 + j * 0.17 + (i % 2) * 0.09);
    });
    if (kind === 5) for (const [x, y, r] of [[0.5, 0.42, 0.2], [0.14, 0.12, 0.1], [0.86, 0.1, 0.1], [0.2, 0.78, 0.1], [0.82, 0.74, 0.1]]) {
      for (let i = 0; i < 6; i++) pen.disc(mark, ...polar(r * 0.62, (i / 6) * TAU, x, y), r * 0.42);
      pen.disc(second, x, y, r * 0.34);
    }
    if (kind === 6) for (let j = 0; j < 8; j++) for (let i = 0; i < 9; i++) {
      const [x, y] = [-0.14 + i * 0.17 + (j % 2) * 0.085, -0.24 + j * 0.2];
      pen.facet((i + j) % 3 ? mark : second, [x, y - 0.1], [x + 0.075, y], [x, y + 0.1], [x - 0.075, y]);
    }
    if (kind === 7) for (let j = 0; j < 10; j++) for (let i = 0; i < 7; i++) pen.arc(mark, 0.03, -0.12 + i * 0.22 + (j % 2) * 0.11, -0.24 + j * 0.14, 0.1, Math.PI, TAU);
    if (kind === 8) for (const [k, r] of [0.62, 0.5, 0.38, 0.26, 0.14].entries()) pen.disc(k % 2 ? base : k % 4 ? second : mark, 0.5, 0.44, r, r * 0.92);
    if (kind === 9) {
      for (let i = 0; i < 6; i++) {
        pen.flat(withAlpha(mark, 0.6), -0.16 + i * 0.26, -0.4, 0.12, 1.8);
        pen.flat(withAlpha(mark, 0.6), -0.3, -0.24 + i * 0.26, 1.7, 0.12);
      }
      for (let i = 0; i < 6; i++) pen.flat(second, -0.05 + i * 0.26, -0.4, 0.018, 1.8);
    }
    if (kind === 10) for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
      const [x, y] = [-0.1 + i * 0.24 + (j % 2) * 0.12, -0.16 + j * 0.22];
      for (const t of [-0.6, 0.6]) pen.disc(mark, x + Math.sin(t) * 0.05, y - 0.02, 0.026, 0.07, t);
      pen.line(second, 0.018, [x, y], [x, y + 0.08]);
    }
    // Soft light, folds towards the button and the seam
    pen.form(withAlpha(line, 0.16), (c) => {
      c.moveTo(1.3, 0.1);
      c.quadraticCurveTo(0.86, 0.72, -0.1, 0.8);
      c.lineTo(-0.1, 1.4);
      c.lineTo(1.3, 1.4);
      c.closePath();
    }, 0);
    for (const a of [0.7, 2.3, 3.9, 5.4]) pen.curve(withAlpha(line, 0.55), 0.016, [polar(0.07, a, 0.5, 0.42), polar(0.15, a + 0.12, 0.5, 0.42), polar(0.23, a + 0.05, 0.5, 0.42)]);
    pen.ctx.setLineDash([0.05, 0.035]);
    pen.ctx.lineCap = 'butt';
    pen.ctx.strokeStyle = distinct(base, [second, mark, line], 60);
    pen.ctx.lineWidth = Math.max(0.13, 6 / pen.pixel);
    pen.ctx.beginPath();
    shape(pen.ctx);
    if (pen.pixel > 70) pen.ctx.stroke();
    pen.ctx.setLineDash([]);
    pen.stroke(base, 0.105, shape);
    pen.stroke(second, 0.062, shape);
  });
  pen.ball(second, 0.5, 0.42, 0.05, 0.045, 0, 0.02);
  pen.disc(line, 0.485, 0.42, 0.009);
  pen.disc(line, 0.515, 0.42, 0.009);
}

function mouse(pen: Pen, line: string, pink: string) {
  const grey = lerpColor(pen.look.ink, pen.look.pale, 0.66);
  pen.curve(line, 0.12, [[-0.7, 0.24], [-1.1, 0.4], [-1.5, 0.16], [-1.8, 0.3]]);
  pen.curve(pink, 0.06, [[-0.7, 0.24], [-1.1, 0.4], [-1.5, 0.16], [-1.8, 0.3]]);
  pen.blob(grey, [[-0.84, 0.36], [-0.66, -0.3], [0, -0.52], [0.6, -0.2], [1.12, 0.26], [0.9, 0.44], [0, 0.48]]);
  for (const x of [0.12, 0.44]) {
    pen.ball(grey, x, -0.44, 0.26);
    pen.disc(pink, x, -0.42, 0.14);
  }
  pen.disc(pink, 1.12, 0.26, 0.1);
  pen.arc(line, 0.07, 0.66, 0.04, 0.12, 0.2, Math.PI - 0.2);
}

// scheme-mode: semantic — bg behind everything, foregrounds for cushions and coats
export const catAndCushionTiles: PatternGenerator = {
  name: 'cat-and-cushion-tiles',
  displayName: 'Cat and Cushion Tiles',
  description:
    'Curled cats and plump cushions fit together without a gap: the hollow of the cat is the top of a cushion. One cat has swapped places, one yawns, a mouse sleeps on a seam, and nobody can be moved.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const catSize = getParam(options, paramDefs, 'catSize');
    const patterned = getParam(options, paramDefs, 'cushionPatterns');
    const naps = getParam(options, paramDefs, 'naps');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 46) * catSize;
    const [slideX, slideY, lean, firstCoat, firstCloth, hue, coatStep] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const turn = (lean - 0.5) * 0.5;

    const line = lerpColor(ink, near(look, 230, 0.2), 0.12);
    const tone = (level: number) => lerpColor(ink, pale, level);
    const orange = single ? tone(0.66) : lerpColor(near(look, 16, 0.6), near(look, 42, 0.72), 0.4);
    const rust = single ? tone(0.4) : near(look, 14, 0.4);
    const brown = single ? tone(0.3) : near(look, 22, 0.3);
    const cream = lerpColor(pale, single ? pale : near(look, 40, 0.8), 0.3);
    const grey = tone(0.56);
    const dark = tone(night ? 0.2 : 0.13);
    const coats: readonly Coat[] = [
      { base: orange, mark: rust, second: dark, belly: cream, kind: 'tabby' },
      { base: dark, mark: dark, second: dark, belly: pale, kind: 'socks' },
      { base: pale, mark: orange, second: dark, belly: pale, kind: 'patches' },
      { base: grey, mark: tone(0.3), second: dark, belly: tone(0.86), kind: 'swirl' },
      { base: cream, mark: brown, second: brown, belly: cream, kind: 'mask' },
      { base: single ? tone(0.74) : near(look, 40, 0.68), mark: brown, second: brown, belly: cream, kind: 'spots' },
      { base: pale, mark: pale, second: pale, belly: pale, kind: 'plain' },
      { base: brown, mark: orange, second: dark, belly: cream, kind: 'flecks' },
      { base: tone(0.74), mark: tone(0.44), second: grey, belly: pale, kind: 'rings' },
      { base: tone(0.36), mark: dark, second: dark, belly: pale, kind: 'bib' },
    ];
    const pink = single ? tone(0.72) : near(look, 355, 0.62);
    const eye = single ? tone(0.9) : near(look, 65, 0.82);
    const bright = single ? [tone(0.3), tone(0.6), tone(0.46), tone(0.82)] : look.brights.map((color) => toned(look, color, Math.max(0.36, Math.min(0.78, 0.2 + Math.log(lightness(color)) / 4))));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(turn);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const shows = pictureTest({ width, height }, { unit, angle: turn });
    const reach = Math.ceil(Math.hypot(width, height) / 2 / unit) + 2;
    const stride = pick([3, 7], coatStep);
    const stroke = Math.max(0.042, 1.6 / unit);
    const guests: (() => void)[] = [];

    for (let row = -reach; row <= reach; row++) for (let col = -reach; col <= reach; col++) {
      const [x, y] = [col + slideX, row + slideY];
      if (!shows(x + 0.5, y + 0.5, 0.95)) continue;
      const own = rolls(cellAt(row, col), 8);
      const cat = wrap(col + row, 2) === 0;
      // One pair in a while has changed places: the cat lies in the cushion's field
      const pairCol = cat ? col : col - 1;
      const swapped = wrap(pairCol * 5 + row * 3, 22) === Math.floor(hue * 11) * 2;
      const place = (col - row) / 2;
      const coat = coats[wrap(Math.floor(place) * stride + row * 4 + Math.floor(firstCoat * 10), 10)];
      const k = wrap(Math.floor(place) * 3 + row * 5 + Math.floor(firstCloth * CLOTHS), CLOTHS);
      const base = bright[wrap(Math.floor(place) + row * 2 + Math.floor(hue * 7), bright.length)];
      const others = [pale, ...bright.slice(k % bright.length), ...bright, ink];
      const mark = distinct(base, own[1] < 0.5 ? others : [...others.slice(1), pale], 95);
      const cloth: Cloth = { base, mark, second: distinct(base, [...others.slice(2).filter((color) => color !== mark), ink, pale], 80), kind: own[0] < patterned ? Math.max(1, k) : 0 };
      const mood: Mood = own[2] < naps ? 'sleep' : (['yawn', 'awake', 'happy', 'cross', 'awake'] as const)[Math.floor(own[3] * 5)];
      pen.at(x, y, 1, (tile) => {
        const shape = cat ? catShape : cushionShape;
        if (cat && !swapped) catTile(tile, coat, mood, line, pink, eye);
        else if (cat) cushionTile(tile, { ...cloth, kind: 1 + (k % 10) }, line, catShape);
        else if (!swapped) cushionTile(tile, cloth, line);
        else tile.clip(cushionShape, () => {
          // Filled to the brim with cat
          fur(tile, coat, line);
          tile.flat(coat.base, -0.3, 0.55, 1.7, 0.8);
          tile.limb(coat.base, [[0.9, 0.62], [0.72, 0.82], [0.4, 0.86], [0.16, 0.78]], [0.08, 0.075, 0.07, 0.05], 0.024);
          for (const px of [0.36, 0.62]) {
            tile.ball(coat.belly, px, 0.68, 0.085, 0.06, 0, 0.022);
            for (const d of [-0.028, 0.028]) tile.line(distinct(coat.belly, [line]), 0.012, [px + d, 0.68], [px + d, 0.73]);
          }
          for (const s of [-1, 1]) {
            tile.poly(coat.base, [[0.5 + s * 0.24, 0.24], [0.5 + s * 0.24, -0.06], [0.5 + s * 0.05, 0.1]], 0.024);
            tile.facet(pink, [0.5 + s * 0.2, 0.18], [0.5 + s * 0.21, 0.0], [0.5 + s * 0.09, 0.1]);
          }
          tile.at(0.5, 0.34, 0.27, (head) => {
            head.ball(coat.base, 0, 0, 1.02, 0.88);
            face(head, coat, 'happy', line, pink, eye);
          }, 0, false, 0.08);
        });
        tile.stroke(line, stroke, shape);
      });
      if (cat && mood === 'yawn' && !swapped) guests.push(() => {
        // The yawn goes over into the next field
        for (const [i, a] of [2.75, 3.1, 3.45].entries()) pen.line(line, 0.022, polar(0.33, a, x + 0.165, y + 0.52), polar(0.42 + (i % 2) * 0.05, a, x + 0.165, y + 0.52));
      });
      if (!cat && own[4] < 0.2) guests.push(() => {
        pen.disc(withAlpha(line, 0.3), x + 0.56, y - 0.075, 0.13, 0.025);
        pen.at(x + 0.56, y - 0.13, 0.105, (small) => mouse(small, line, pink), 0.06, own[5] < 0.5, 0.11);
      });
    }
    for (const guest of guests) guest();
    // Tassels lie on the corners, where four fields meet
    for (let row = -reach; row <= reach; row++) for (let col = -reach; col <= reach; col++) {
      const [x, y] = [col + slideX, row + slideY];
      if (wrap(col + row, 2) === 1 && shows(x, y, 0.2)) pen.ball(single ? tone(0.86) : near(look, 44, 0.76), x, y, 0.042, 0.042, 0, 0.026);
    }
    ctx.restore();
  },
};
