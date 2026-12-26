import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'argument', label: 'Argument (polite to furious)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'peace', label: 'Peace (how soon they make up)', min: 0, max: 1, step: 0.05, defaultValue: 0.25 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const fract = (value: number) => value - Math.floor(value);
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

// ── Cats and dogs. They look to the right, stand on y = 0 and are about one unit tall. ─────────

type Kind = 'cat' | 'dog';
interface Coat {
  base: string;
  mark: string;
  belly: string;
  collar: string;
  pattern: 'plain' | 'stripes' | 'patches' | 'mask' | 'bib';
  /** Dogs: hanging, pointed or long ears */
  ear: 0 | 1 | 2;
  /** Dogs: length of the snout. Cats: roundness of the head. */
  nose: number;
  size: number;
}
type Temper = 'shout' | 'smug' | 'angry' | 'yawn' | 'soft' | 'hurt';

function eyeAndBrow(pen: Pen, x: number, y: number, temper: Temper, on: string, side: number) {
  const ink = distinct(on, [pen.look.ink, pen.look.pale], 95);
  if (temper === 'smug') pen.line(ink, 0.11, [x - 0.17, y - 0.02], [x, y + 0.05], [x + 0.17, y - 0.02]);
  else if (temper === 'yawn' || temper === 'soft') pen.arc(ink, 0.1, x, y + (temper === 'yawn' ? 0.1 : -0.06), 0.16, temper === 'yawn' ? Math.PI * 1.1 : Math.PI * 0.1, temper === 'yawn' ? Math.PI * 1.9 : Math.PI * 0.9);
  else {
    pen.disc(ink, x, y, 0.125, 0.16);
    pen.disc(distinct(ink, [pen.look.pale, pen.look.ink]), x + 0.04, y - 0.06, 0.045);
  }
  if (temper === 'shout' || temper === 'angry') pen.line(ink, 0.1, [x - side * 0.2, y - 0.34], [x + side * 0.17, y - 0.2]);
  if (temper === 'hurt') pen.line(ink, 0.09, [x - side * 0.18, y - 0.2], [x + side * 0.14, y - 0.33]);
}

/** Radius of about one, the face is turned to the right */
function catFace(pen: Pen, coat: Coat, temper: Temper) {
  const { look } = pen;
  const { base, mark, belly, pattern } = coat;
  const flat = temper === 'shout' || temper === 'angry' ? 0.22 : 0;
  const pink = lerpColor(near(look, 4, 0.6), look.pale, 0.2);
  for (const s of [-1, 1]) {
    const tone = pattern === 'mask' || (pattern === 'patches' && s < 0) ? mark : base;
    pen.poly(tone, [[s * 0.92 + 0.05, -0.12], [s * (0.96 + flat) + 0.04, -1.22 + flat * 1.6], [s * 0.2 + 0.05, -0.78]]);
    pen.facet(pink, [s * 0.76 + 0.05, -0.46], [s * (0.86 + flat * 0.8) + 0.04, -0.96 + flat * 1.4], [s * 0.4 + 0.05, -0.72]);
  }
  const skull: Dot[] = [[0, -0.86], [0.62, -0.74], [1.0, -0.2], [1.02, 0.24], [0.66, 0.7], [0, 0.82], [-0.66, 0.7], [-1.02, 0.24], [-1.0, -0.2], [-0.62, -0.74]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (pattern === 'stripes') {
      for (const x of [-0.14, 0.14, 0.42]) pen.limb(mark, [[x, -1], [x * 0.9 + 0.02, -0.5]], [0.09, 0.02], 0);
      for (const s of [-1, 1]) for (const y of [0.02, 0.3]) pen.limb(mark, [[s * 1.15, y - 0.06], [s * 0.72, y + 0.04]], [0.08, 0.02], 0);
    }
    if (pattern === 'patches') pen.disc(mark, -0.55, -0.45, 0.62, 0.6);
    if (pattern === 'mask') pen.disc(mark, 0.24, 0.18, 0.66, 0.6);
    if (pattern === 'bib') pen.facet(belly, [0.2, -0.5], [0.62, 0.2], [1.0, 1.0], [-0.5, 1.0], [-0.14, 0.2]);
  });
  const muzzle = pattern === 'mask' ? lerpColor(mark, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, 0.26 + s * 0.19, 0.34, 0.28, 0.24);
  const under = pattern === 'mask' ? mark : base;
  for (const s of [-1, 1]) eyeAndBrow(pen, 0.24 + s * 0.43, -0.08, temper, pattern === 'patches' && s < 0 ? mark : under, -s);
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  if (temper === 'yawn' || temper === 'shout') {
    const [wide, tall] = temper === 'yawn' ? [0.32, 0.5] : [0.3, 0.34];
    pen.form(lerpColor(near(look, 4, 0.36), look.ink, 0.3), (c) => c.ellipse(0.27, 0.42 + tall * 0.5, wide, tall, 0, 0, TAU), 0.07);
    pen.disc(pink, 0.27, 0.48 + tall * 0.85, wide * 0.66, tall * 0.42);
    for (const s of [-1, 1]) pen.facet(look.pale, [0.27 + s * wide * 0.74, 0.42 + tall * 0.02], [0.27 + s * wide * 0.3, 0.42 - tall * 0.2], [0.27 + s * wide * 0.5, 0.44 + tall * 0.36]);
  } else if (temper === 'angry' || temper === 'hurt') pen.line(lip, 0.065, [0.08, 0.55], [0.27, 0.46], [0.46, 0.55]);
  else pen.curve(lip, 0.065, [[0.02, 0.4], [0.15, 0.5], [0.27, 0.36], [0.4, 0.5], [0.53, 0.4]]);
  pen.blob(pink, [[0.14, 0.16], [0.4, 0.16], [0.27, 0.32]], 0.04);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(distinct(base, [look.ink, look.pale], 60), 0.8), 0.035, [0.27 + s * 0.4, 0.34 + k * 0.07], [0.27 + s * 1.05, 0.32 + k * 0.2]);
}

function dogFace(pen: Pen, coat: Coat, temper: Temper) {
  const { look } = pen;
  const { base, mark, belly, pattern, ear, nose } = coat;
  const lap = (s: number, front: boolean) => {
    const tone = front ? mark : lerpColor(mark, look.ink, 0.15);
    if (ear === 1) pen.poly(tone, [[s * 0.2 - 0.12, -0.72], [s * 0.74 - 0.2, -1.42], [s * 0.86 - 0.1, -0.4]]);
    else pen.blob(tone, [[s * 0.4 - 0.2, -0.76], [s * 0.96 - 0.16, -0.66], [s * 1.14 - 0.16, 0.0], [s * 0.98 - 0.12, ear === 2 ? 0.95 : 0.5], [s * 0.66 - 0.1, ear === 2 ? 0.8 : 0.36], [s * 0.6 - 0.12, -0.1]]);
  };
  if (ear !== 1) lap(1, false);
  else for (const s of [-1, 1]) lap(s, true);
  const open = temper === 'shout' || temper === 'yawn';
  const long = 0.72 * nose;
  if (open) {
    const drop = temper === 'yawn' ? 0.42 : 0.3;
    pen.blob(belly, [[0.1, 0.4], [0.5, 0.62 + drop * 0.6], [0.5 + long * 0.86, 0.5 + drop], [0.42 + long * 0.8, 0.74 + drop], [0.1, 0.86]]);
    pen.blob(lerpColor(near(look, 4, 0.36), look.ink, 0.3), [[0.2, 0.3], [0.6 + long * 0.7, 0.28], [0.46 + long * 0.74, 0.5 + drop], [0.3, 0.6 + drop * 0.3]], 0);
    pen.blob(lerpColor(near(look, 4, 0.6), look.pale, 0.2), [[0.34, 0.6], [0.5 + long * 0.5, 0.42 + drop * 0.8], [0.5 + long * 0.76, 0.46 + drop * 0.9], [0.5 + long * 0.4, 0.62 + drop * 0.8]], 0);
  }
  const skull: Dot[] = [[-0.1, -0.88], [0.5, -0.7], [0.78, -0.2], [0.74, 0.4], [0.3, 0.78], [-0.36, 0.78], [-0.86, 0.34], [-0.92, -0.24], [-0.62, -0.72]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (pattern === 'patches') pen.disc(mark, -0.02, -0.3, 0.42, 0.5);
    if (pattern === 'bib' || pattern === 'mask') pen.limb(belly, [[0.34, -1], [0.42, -0.3], [0.6, 0.3]], [0.1, 0.13, 0.3], 0);
    if (pattern === 'stripes') for (const x of [-0.7, -0.45]) pen.limb(mark, [[x, -0.9], [x - 0.05, -0.2]], [0.07, 0.03], 0);
  });
  pen.blob(belly, [[0.16, 0.02], [0.5, -0.12], [0.6 + long, -0.02], [0.74 + long, 0.24], [0.56 + long, 0.48], [0.4, 0.56], [0.14, 0.42]]);
  pen.blob(look.ink, [[0.5 + long, -0.1], [0.82 + long, -0.06], [0.8 + long, 0.14], [0.6 + long, 0.16]], 0);
  pen.disc(lerpColor(look.ink, look.pale, 0.5), 0.62 + long, -0.02, 0.06, 0.035);
  const lip = distinct(belly, [look.ink, look.pale], 95);
  if (!open) {
    if (temper === 'angry' || temper === 'hurt') pen.curve(lip, 0.07, [[0.36, 0.46], [0.5 + long * 0.4, 0.3], [0.6 + long, 0.36]]);
    else pen.curve(lip, 0.07, [[0.3, 0.24], [0.48 + long * 0.3, 0.42], [0.62 + long * 0.9, 0.28]]);
  }
  eyeAndBrow(pen, 0.02, -0.2, temper, pattern === 'patches' ? mark : base, 1);
  eyeAndBrow(pen, 0.52, -0.26, temper, base, 1);
  if (ear !== 1) lap(-1, true);
}

type Stance = 'point' | 'arch' | 'push' | 'away' | 'sit' | 'plead';

function pet(pen: Pen, kind: Kind, coat: Coat, stance: Stance, temper: Temper, heat: number) {
  if (stance === 'away') {
    // It turns its back, and the nose goes up
    pet(pen, kind, coat, 'sit', temper, heat);
    return;
  }
  const { look } = pen;
  const { base, mark, belly, collar, pattern } = coat;
  const cat = kind === 'cat';
  const far = lerpColor(base, look.ink, 0.2);
  const foot = pattern === 'bib' || pattern === 'patches' ? belly : pattern === 'mask' ? mark : base;
  const leg = (points: readonly Dot[], back = false) => {
    pen.limb(back ? far : base, points, [0.085, 0.06, 0.052]);
    const [x, y] = points[points.length - 1];
    pen.ball(back ? lerpColor(foot, look.ink, 0.2) : foot, x + 0.02, y - 0.035, 0.072, 0.05);
  };
  const paw = (points: readonly Dot[], back = false) => {
    pen.limb(back ? far : base, points, [0.078, 0.06, 0.052]);
    pen.ball(back ? lerpColor(foot, look.ink, 0.2) : foot, ...points[points.length - 1], 0.062);
  };
  const tail = (points: readonly Dot[], puffed = 0) => {
    const wide = cat ? 0.036 + puffed * 0.05 : 0.045;
    pen.limb(cat && pattern === 'mask' ? mark : base, points, cat ? [wide * 0.8, wide * 1.1, wide * 1.2, wide * 0.8] : [0.055, 0.045, 0.035, 0.016]);
    if (cat && pattern === 'stripes') for (const t of [1, 2]) pen.disc(mark, points[t][0], points[t][1], wide * 0.9, wide * 0.5);
  };
  const body = (points: readonly Dot[], chest: Dot) => {
    const trace = (c: Ctx) => traceSmooth(c, points);
    pen.form(base, trace);
    pen.clip(trace, () => {
      if (belly !== base) pen.disc(belly, chest[0], chest[1], 0.12, 0.2);
      const [x0, x1] = [Math.min(...points.map(([x]) => x)), Math.max(...points.map(([x]) => x))];
      const [y0, y1] = [Math.min(...points.map(([, y]) => y)), Math.max(...points.map(([, y]) => y))];
      if (pattern === 'stripes') for (let i = 0; i < 5; i++) pen.limb(mark, [[x0 - 0.02, y0 + (y1 - y0) * (0.12 + i * 0.18)], [x0 + (x1 - x0) * 0.42, y0 + (y1 - y0) * (0.16 + i * 0.18)]], [0.03, 0.006], 0);
      if (pattern === 'patches') for (const [u, v, r] of [[0.12, 0.28, 0.14], [0.34, 0.8, 0.13], [0.6, 0.08, 0.1]]) pen.disc(mark, mix(x0, x1, u), mix(y0, y1, v), r, r * 0.85);
    });
  };
  const head = (x: number, y: number, turn: number) => {
    pen.limb(collar, [[x - 0.11, y + 0.155], [x + 0.02, y + 0.19], [x + 0.12, y + 0.16]], [0.024, 0.024, 0.024]);
    pen.disc(lerpColor(near(look, 46, 0.8), look.pale, 0.2), x + 0.03, y + 0.225, 0.028);
    pen.at(x, y, cat ? 0.2 : 0.205, (face) => (cat ? catFace : dogFace)(face, coat, temper), turn, false, 0.075);
  };
  if (stance === 'arch') {
    if (cat) {
      tail([[-0.38, -0.5], [-0.5, -0.72], [-0.46, -0.98], [-0.36, -1.12]], heat);
      leg([[-0.26, -0.45], [-0.24, -0.22], [-0.22, 0]], true);
      leg([[0.24, -0.45], [0.2, -0.22], [0.2, 0]], true);
      // Every hair stands up
      if (heat > 0.4) for (let i = 0; i < 9; i++) {
        const [x, y] = polar(0.4, -Math.PI * (0.92 - i * 0.095), -0.03, -0.42);
        pen.facet(distinct(base, [mark, far], 30), [x - 0.035, y + 0.06], [x + (x + 0.03) * 0.14 * heat, y - 0.08 * heat], [x + 0.045, y + 0.06]);
      }
      body([[-0.42, -0.42], [-0.34, -0.66], [-0.04, -0.82], [0.24, -0.66], [0.36, -0.44], [0.2, -0.3], [-0.02, -0.44], [-0.24, -0.28]], [0.2, -0.4]);
      leg([[-0.32, -0.42], [-0.35, -0.2], [-0.36, 0]]);
      leg([[0.28, -0.44], [0.3, -0.22], [0.32, 0]]);
      head(0.42, -0.66, 0.1);
    } else {
      // Chest down, tail up
      tail([[-0.38, -0.56], [-0.5, -0.7], [-0.48, -0.86], [-0.42, -0.96]]);
      leg([[-0.22, -0.4], [-0.26, -0.2], [-0.18, 0]], true);
      paw([[0.2, -0.24], [0.26, -0.08], [0.46, -0.05]], true);
      body([[-0.44, -0.46], [-0.34, -0.64], [-0.08, -0.56], [0.2, -0.42], [0.34, -0.24], [0.24, -0.08], [0, -0.16], [-0.24, -0.28]], [0.22, -0.2]);
      leg([[-0.32, -0.44], [-0.4, -0.22], [-0.32, 0]]);
      paw([[0.14, -0.22], [0.16, -0.05], [0.38, -0.05]]);
      head(0.36, -0.46, -0.12);
    }
    return;
  }
  if (stance === 'push') {
    // Up on the hind legs
    tail([[-0.16, -0.2], [-0.34, -0.1], [-0.44, -0.24], [-0.38, -0.42]], cat ? heat * 0.6 : 0);
    leg([[0.06, -0.26], [0.14, -0.12], [0.1, 0]], true);
    paw([[0.2, -0.64], [0.34, -0.66], [0.46, -0.82]], true);
    body([[-0.16, -0.12], [-0.2, -0.34], [-0.02, -0.68], [0.12, -0.8], [0.24, -0.66], [0.18, -0.34], [0.08, -0.12]], [0.14, -0.44]);
    leg([[-0.08, -0.24], [-0.14, -0.1], [-0.08, 0]]);
    head(0.2, -0.92, 0.06);
    paw([[0.1, -0.62], [0.26, -0.56], [0.42, -0.66]]);
    return;
  }
  // Sitting
  tail([[-0.24, -0.08], [-0.42, -0.03], [-0.52, -0.16], [-0.46, -0.32]], cat ? heat * 0.4 : 0);
  const reach = stance === 'point';
  if (stance === 'plead') paw([[0.16, -0.5], [0.3, -0.42], [0.34, -0.6]], true);
  else leg([[0.14, -0.44], [0.2, -0.22], [0.2, 0]], true);
  body([[-0.28, 0], [-0.32, -0.22], [-0.18, -0.5], [-0.02, -0.68], [0.16, -0.62], [0.2, -0.36], [0.12, 0]], [0.14, -0.42]);
  pen.curve(lerpColor(base, look.ink, 0.62), 0.02, [[-0.06, -0.28], [0.03, -0.18], [0, -0.05]]);
  pen.ball(foot, 0.03, -0.04, 0.1, 0.05);
  head(0.08, -0.84, temper === 'smug' ? -0.28 : temper === 'yawn' ? -0.3 : 0.02);
  if (reach) paw([[0.06, -0.54], [0.24, -0.5], [0.48, -0.56 - heat * 0.1]]);
  else if (stance === 'plead') paw([[0.06, -0.5], [0.22, -0.38], [0.27, -0.56]]);
  else leg([[0.07, -0.46], [0.11, -0.22], [0.11, 0]]);
}

/** Both under one blanket, back to back with the rain */
function cuddle(pen: Pen, cat: Coat, dog: Coat, wool: string, stripe: string) {
  const { look } = pen;
  pen.limb(cat.base, [[-0.62, -0.06], [-0.8, -0.05], [-0.84, -0.18], [-0.74, -0.24]], [0.05, 0.045, 0.042, 0.03]);
  const pile: Dot[] = [[-0.72, 0], [-0.7, -0.26], [-0.44, -0.44], [0, -0.46], [0.44, -0.46], [0.72, -0.28], [0.76, 0]];
  const trace = (c: Ctx) => traceSmooth(c, pile);
  pen.at(-0.2, -0.56, 0.21, (face) => catFace(face, cat, 'soft'), 0.2, false, 0.075);
  pen.at(0.24, -0.6, 0.215, (face) => dogFace(face, dog, 'soft'), 0.16, true, 0.075);
  pen.form(wool, trace);
  pen.clip(trace, () => {
    for (let i = -4; i <= 4; i++) pen.limb(stripe, [[i * 0.19 - 0.04, -0.5], [i * 0.21, -0.2], [i * 0.23, 0.04]], [0.026, 0.026, 0.026], 0);
    pen.limb(stripe, [[-0.9, -0.12], [0, -0.17], [0.9, -0.12]], [0.03, 0.03, 0.03], 0);
  });
  for (let i = -7; i <= 7; i++) pen.line(lerpColor(wool, look.pale, 0.4), 0.022, [i * 0.1, 0], [i * 0.1, 0.045]);
  for (const [x, tone] of [[-0.34, cat.base], [0.36, dog.base]] as const) pen.ball(tone, x, -0.02, 0.08, 0.05);
}

// ── What they say. Each picture fits about -1 to 1 across and -0.75 to 0.75 down. ─────────

interface Said {
  pen: Pen;
  kind: Kind;
  paper: string;
  ink: string;
  colors: readonly string[];
}

const pawPrint = (pen: Pen, color: string, x: number, y: number, r: number, turn = 0) => pen.at(x, y, r, (p) => {
  p.blob(color, [[0, -0.1], [0.6, 0.35], [0.4, 0.8], [0, 0.66], [-0.4, 0.8], [-0.6, 0.35]], 0);
  for (const [px, py] of [[-0.72, -0.12], [-0.28, -0.58], [0.28, -0.58], [0.72, -0.12]]) p.disc(color, px, py, 0.22, 0.29);
}, turn);

function boneShape(pen: Pen, color: string, x: number, y: number, long: number, thick: number, turn: number, rim?: number) {
  pen.at(x, y, 1, (p) => p.form(color, (c) => {
    c.moveTo(-long, -thick);
    c.lineTo(long, -thick);
    c.arc(long + thick * 0.7, -thick * 1.5, thick * 1.25, Math.PI * 0.8, Math.PI * 0.32);
    c.arc(long + thick * 0.7, thick * 1.5, thick * 1.25, -Math.PI * 0.32, -Math.PI * 0.8);
    c.lineTo(-long, thick);
    c.arc(-long - thick * 0.7, thick * 1.5, thick * 1.25, -Math.PI * 0.2, Math.PI * 1.32);
    c.arc(-long - thick * 0.7, -thick * 1.5, thick * 1.25, Math.PI * 0.68, Math.PI * 0.2);
    c.closePath();
  }, rim), turn);
}

function fish(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.at(x, y, r, (p) => {
    p.poly(color, [[0.7, 0], [1.25, -0.45], [1.25, 0.45]]);
    p.blob(color, [[-1, 0], [-0.3, -0.5], [0.8, 0], [-0.3, 0.5]]);
    p.disc(p.look.ink, -0.6, -0.08, 0.09);
  });
}

function littleBird(pen: Pen, color: string, wing: string, beak: string, x: number, y: number, r: number, laugh = false) {
  pen.at(x, y, r, (p) => {
    p.poly(wing, [[-0.7, 0], [-1.45, -0.35], [-1.3, 0.2]]);
    p.poly(beak, laugh ? [[0.75, -0.4], [1.3, -0.62], [0.95, -0.28], [1.25, -0.08], [0.72, -0.12]] : [[0.75, -0.4], [1.25, -0.22], [0.75, -0.06]]);
    p.blob(color, [[-0.9, 0.05], [-0.3, -0.5], [0.3, -0.95], [0.86, -0.5], [0.6, 0.3], [0, 0.65], [-0.6, 0.45]]);
    p.blob(wing, [[-0.6, 0.0], [0.1, -0.25], [0.3, 0.1], [-0.2, 0.38]]);
    if (laugh) p.arc(p.look.ink, 0.11, 0.45, -0.42, 0.13, Math.PI * 1.1, Math.PI * 1.9);
    else p.disc(p.look.ink, 0.45, -0.46, 0.1);
    for (const s of [0, 0.25]) p.line(beak, 0.09, [-0.05 + s, 0.62], [-0.05 + s, 0.95]);
  });
}

const TOPICS: Record<string, (said: Said) => void> = {
  bowl: ({ pen, kind, ink, colors }) => {
    const [a, b, c] = colors;
    const full = kind === 'dog';
    if (full) for (let j = 0; j < 4; j++) for (let i = 0; i <= 6 - j; i++) pen.ball((i + j) % 2 ? b : lerpColor(b, ink, 0.25), -0.6 + j * 0.1 + i * 0.2, 0.04 - j * 0.17, 0.13, 0.11);
    pen.poly(full ? a : c, [[-0.82, 0.05], [0.82, 0.05], [1.0, 0.62], [-1.0, 0.62]]);
    if (!full) {
      pen.ball(ink, 0, 0.05, 0.82, 0.16);
      pen.line(ink, 0.06, [-0.4, -0.35], [-0.55, -0.6]);
      pen.line(ink, 0.06, [0, -0.38], [0, -0.68]);
      pen.line(ink, 0.06, [0.4, -0.35], [0.55, -0.6]);
      fish(pen, pen.look.pale, -0.02, 0.36, 0.2);
    } else {
      pen.box(lerpColor(a, pen.look.pale, 0.3), -0.9, 0.0, 1.8, 0.12, 0.06);
      boneShape(pen, pen.look.pale, 0, 0.38, 0.2, 0.06, 0);
    }
  },
  sofa: ({ pen, kind, ink, colors }) => {
    const [a, b] = colors;
    const cut = kind === 'cat' ? 0.55 : -0.55;
    const color = kind === 'cat' ? a : b;
    const none = lerpColor(color, pen.look.pale, 0.72);
    for (const [from, to, tone] of [[-1, cut, kind === 'cat' ? color : none], [cut, 1, kind === 'cat' ? none : color]] as const) {
      pen.clip((c) => c.rect(from, -1, to - from, 2), () => {
        pen.box(tone, -0.82, -0.5, 1.64, 0.8, 0.16);
        pen.box(tone, -0.8, 0.02, 0.8, 0.3, 0.08);
        pen.box(tone, 0, 0.02, 0.8, 0.3, 0.08);
        for (const s of [-1, 1]) pen.box(tone, s * 0.86 - 0.14, -0.16, 0.28, 0.62, 0.12);
        pen.box(tone, -0.76, 0.3, 1.52, 0.16, 0.03);
        for (const s of [-0.7, 0.62]) pen.box(ink, s, 0.46, 0.09, 0.14, 0.02);
      });
    }
    for (let y = -0.72; y < 0.7; y += 0.24) pen.line(ink, 0.085, [cut, y], [cut, y + 0.12]);
    pawPrint(pen, pen.look.pale, kind === 'cat' ? -0.2 : 0.2, -0.16, 0.2);
  },
  bird: ({ pen, kind, ink, colors }) => {
    const [a, b, c] = colors;
    const s = kind === 'cat' ? 1 : -1;
    pen.at(0, 0, 1, (p) => {
      // My eye, and the way it looked
      p.form(p.look.pale, (g) => {
        g.moveTo(-1.02, -0.06);
        g.quadraticCurveTo(-0.7, -0.44, -0.36, -0.06);
        g.quadraticCurveTo(-0.7, 0.3, -1.02, -0.06);
      });
      p.disc(kind === 'cat' ? b : c, -0.69, -0.06, 0.19);
      p.disc(ink, -0.66, -0.06, kind === 'cat' ? 0.055 : 0.1, kind === 'cat' ? 0.17 : 0.1);
      for (let i = 0; i < 3; i++) p.line(ink, 0.07, [-0.22 + i * 0.16, -0.06], [-0.14 + i * 0.16, -0.06]);
      p.line(c, 0.09, [0.2, 0.42], [1.02, 0.36]);
      littleBird(p, a, b, lerpColor(b, ink, 0.3), 0.58, 0.02, 0.36);
    }, 0, s < 0);
  },
  bone: ({ pen, kind, ink, colors }) => {
    const [a, b] = colors;
    if (kind === 'dog') boneShape(pen, pen.look.pale, 0, 0, 0.86, 0.24, -0.28);
    else {
      // From here it is a small one
      boneShape(pen, pen.look.pale, 0.3, 0.42, 0.13, 0.045, -0.1);
      pen.limb(a, [[-0.9, 0.5], [-0.62, 0.5], [-0.55, 0.1], [-0.55, -0.1]], [0.1, 0.12, 0.13, 0.12]);
      pen.ball(a, -0.5, -0.3, 0.24);
      for (const x of [-0.66, -0.36]) pen.poly(a, [[x - 0.1, -0.44], [x + (x < -0.5 ? -0.06 : 0.06), -0.72], [x + 0.1, -0.48]]);
      pen.arc(ink, 0.05, -0.46, -0.3, 0.09, 0.1, Math.PI - 0.1);
      pen.line(b, 0.07, [0.08, 0.02], [0.08, 0.2]);
      pen.line(b, 0.07, [0.54, 0.02], [0.54, 0.2]);
      pen.line(b, 0.05, [0.1, 0.11], [0.52, 0.11]);
    }
  },
  ball: ({ pen, kind, ink, colors }) => {
    const [a, b] = colors;
    if (kind === 'cat') {
      pen.curve(a, 0.08, [[0.3, 0.45], [0.7, 0.55], [0.9, 0.35], [1.02, 0.55]]);
      pen.ball(a, -0.1, 0, 0.58);
      pen.clip((c) => c.arc(-0.1, 0, 0.56, 0, TAU), () => {
        for (const [turn, tone] of [[0.4, lerpColor(a, pen.look.pale, 0.45)], [-0.7, lerpColor(a, ink, 0.35)], [1.4, lerpColor(a, pen.look.pale, 0.45)]] as const) pen.at(-0.1, 0, 1, (p) => {
          for (let i = -1; i <= 1; i++) p.curve(tone, 0.055, [[-0.7, i * 0.15 - 0.2], [0, i * 0.15], [0.7, i * 0.15 - 0.2]]);
        }, turn);
      });
    } else {
      pen.ball(b, 0, 0, 0.58);
      pen.clip((c) => c.arc(0, 0, 0.56, 0, TAU), () => {
        pen.limb(pen.look.pale, [[-0.7, 0.2], [0, -0.05], [0.7, -0.3]], [0.16, 0.2, 0.16], 0);
        pen.disc(a, 0.02, -0.06, 0.12);
      });
      for (const k of [0, 1]) pen.arc(ink, 0.06, 0, 0, 0.72 + k * 0.14, Math.PI * 0.6, Math.PI * 0.85);
    }
  },
  vase: ({ pen, kind, ink, colors }) => {
    const [a, b, c] = colors;
    // The broken vase, with the print of the other one
    pen.poly(a, [[-0.3, 0.6], [-0.42, 0.2], [-0.28, 0.02], [-0.12, 0.18], [0.04, -0.04], [0.2, 0.16], [0.36, 0.06], [0.4, 0.26], [0.28, 0.6]]);
    pen.line(pen.look.pale, 0.07, [-0.34, 0.36], [0.34, 0.36]);
    pen.poly(a, [[-0.62, -0.1], [-0.34, -0.22], [-0.42, 0.02]]);
    pen.poly(a, [[0.44, -0.12], [0.62, -0.32], [0.74, -0.06]]);
    pen.poly(a, [[0.6, 0.6], [0.72, 0.4], [0.9, 0.6]]);
    for (const [x, y, turn] of [[-0.12, -0.3, -0.5], [0.2, -0.34, 0.5]]) {
      pen.line(b, 0.06, [x * 0.4, 0.05], [x, y]);
      for (let k = 0; k < 5; k++) pen.disc(c, ...polar(0.12, k * 1.257 + turn, x, y - 0.06), 0.09);
      pen.disc(ink, x, y - 0.06, 0.06);
    }
    const other = kind === 'cat' ? 0.27 : 0.2;
    pawPrint(pen, ink, -0.78, 0.4, other, -0.2);
    if (kind === 'cat') pawPrint(pen, ink, 0.76, 0.12, other * 0.8, 0.3);
  },
  night: ({ pen, kind, ink, colors }) => {
    const [a, b, c] = colors;
    const moon = lerpColor(b, pen.look.pale, 0.35);
    if (kind === 'dog') {
      pen.ball(moon, 0.4, -0.2, 0.42);
      for (const [x, y, r] of [[0.28, -0.34, 0.08], [0.55, -0.1, 0.1], [0.36, 0.02, 0.05]]) pen.disc(lerpColor(moon, ink, 0.2), x, y, r);
      for (const [x, y] of [[-0.7, 0.1], [-0.25, 0.42], [-0.35, -0.34]]) {
        pen.disc(ink, x, y, 0.12, 0.09, -0.4);
        pen.line(ink, 0.06, [x + 0.1, y - 0.02], [x + 0.1, y - 0.4], [x + 0.28, y - 0.32]);
      }
    } else {
      // Somebody would like to sleep
      pen.box(c, -0.95, 0.1, 1.9, 0.36, 0.08);
      pen.blob(pen.look.pale, [[-0.9, 0.08], [-0.86, -0.16], [-0.5, -0.2], [-0.3, 0.08]]);
      pen.ball(a, -0.5, -0.2, 0.22);
      for (const x of [-0.64, -0.36]) pen.poly(a, [[x - 0.09, -0.32], [x, -0.58], [x + 0.09, -0.34]]);
      for (const x of [-0.58, -0.42]) pen.line(ink, 0.045, [x - 0.05, -0.2], [x + 0.05, -0.16]);
      pen.blob(b, [[-0.36, 0.2], [-0.2, -0.12], [0.4, -0.18], [0.94, -0.02], [0.95, 0.42], [-0.36, 0.42]]);
      for (const x of [-0.85, 0.77]) pen.box(ink, x, 0.46, 0.09, 0.16, 0.02);
      for (const [x, y] of [[0.2, -0.52], [0.62, -0.46]]) pen.poly(lerpColor(b, ink, 0.1), [[x, y - 0.2], [x + 0.07, y - 0.05], [x + 0.21, y - 0.02], [x + 0.07, y + 0.05], [x, y + 0.2], [x - 0.07, y + 0.05], [x - 0.21, y - 0.02], [x - 0.07, y - 0.05]]);
    }
  },
  yawn: ({ pen, kind, ink, colors }) => {
    const [a, b, c] = colors;
    if (kind === 'cat') {
      // A moon, and a cushion below it
      pen.form(lerpColor(b, pen.look.pale, 0.3), (g) => {
        g.arc(0.05, -0.2, 0.5, Math.PI * 0.35, Math.PI * 1.65);
        g.quadraticCurveTo(-0.2, -0.2, 0.05 + 0.5 * Math.cos(Math.PI * 0.35), -0.2 + 0.5 * Math.sin(Math.PI * 0.35));
      });
      pen.blob(a, [[-0.8, 0.4], [-0.86, 0.68], [0, 0.6], [0.86, 0.68], [0.8, 0.4], [0, 0.46]]);
    } else {
      pen.box(c, -0.8, 0.1, 1.6, 0.46, 0.22);
      pen.ball(lerpColor(c, ink, 0.35), 0, 0.14, 0.66, 0.16);
      pen.blob(a, [[-0.5, 0.14], [0, 0.04], [0.5, 0.14], [0, 0.26]]);
      for (const [x, y, r] of [[-0.3, -0.24, 0.09], [0, -0.42, 0.13], [0.42, -0.56, 0.19]]) pen.stroke(ink, 0.065, (g) => g.arc(x, y, r, 0, TAU));
    }
  },
  rain: ({ pen, ink, colors }) => {
    const [a, b, c] = colors;
    // The same rain and the same blanket in both balloons
    pen.form(lerpColor(ink, pen.look.pale, 0.45), (g) => {
      g.moveTo(-0.66, -0.24);
      g.arc(-0.42, -0.4, 0.24, Math.PI * 0.75, Math.PI * 1.6);
      g.arc(0, -0.5, 0.3, Math.PI * 1.1, Math.PI * 1.9);
      g.arc(0.44, -0.38, 0.23, Math.PI * 1.4, Math.PI * 0.3);
      g.closePath();
    });
    for (let i = 0; i < 6; i++) pen.line(c, 0.065, [-0.52 + i * 0.22, -0.1 + (i % 2) * 0.05], [-0.58 + i * 0.22, 0.09 + (i % 2) * 0.05]);
    const hill: Dot[] = [[-0.8, 0.68], [-0.66, 0.38], [-0.2, 0.26], [0.3, 0.26], [0.7, 0.4], [0.8, 0.68]];
    for (const x of [-0.42, -0.16]) pen.poly(ink, [[x - 0.09, 0.36], [x, 0.1], [x + 0.1, 0.36]]);
    for (const x of [0.12, 0.46]) pen.blob(b, [[x - 0.06, 0.12], [x + 0.08, 0.14], [x + 0.12, 0.42], [x - 0.08, 0.42]]);
    pen.blob(a, hill);
    pen.clip((g) => traceSmooth(g, hill), () => [-0.6, -0.2, 0.2, 0.6].forEach((x) => pen.line(pen.look.pale, 0.07, [x, 0.1], [x * 1.1, 0.8])));
  },
};

interface Chapter {
  topic: keyof typeof TOPICS;
  cat: readonly [Stance, Temper];
  dog: readonly [Stance, Temper];
  /** Who pushes the own balloon to the front */
  loud: Kind;
}
const STORY: readonly Chapter[] = [
  { topic: 'bowl', cat: ['point', 'shout'], dog: ['sit', 'smug'], loud: 'cat' },
  { topic: 'sofa', cat: ['away', 'smug'], dog: ['push', 'shout'], loud: 'dog' },
  { topic: 'bird', cat: ['push', 'shout'], dog: ['push', 'shout'], loud: 'cat' },
  { topic: 'bone', cat: ['sit', 'smug'], dog: ['arch', 'shout'], loud: 'dog' },
  { topic: 'ball', cat: ['arch', 'shout'], dog: ['arch', 'angry'], loud: 'cat' },
  { topic: 'vase', cat: ['plead', 'hurt'], dog: ['plead', 'hurt'], loud: 'dog' },
  { topic: 'night', cat: ['arch', 'angry'], dog: ['sit', 'yawn'], loud: 'cat' },
  { topic: 'yawn', cat: ['sit', 'yawn'], dog: ['sit', 'yawn'], loud: 'dog' },
  { topic: 'rain', cat: ['sit', 'soft'], dog: ['sit', 'soft'], loud: 'cat' },
];

/** A balloon with hard corners. The more anger, the longer its points. */
function sharpBalloon(w: number, h: number, rage: number, roll: number): Dot[] {
  const corners: Dot[] = [[-0.96, -0.72], [-0.3, -0.9], [0.42, -0.78], [0.98, -0.86], [1.02, 0.1], [0.86, 0.84], [0.1, 0.78], [-0.66, 0.92], [-1.04, 0.2]];
  if (rage < 0.35) return corners.map(([x, y]) => [x * w, y * h]);
  return corners.flatMap(([x, y], i): Dot[] => {
    const [nx, ny] = corners[(i + 1) % corners.length];
    const grow = 1 + rage * (0.1 + 0.14 * fract(roll * 9 + i * 0.37));
    return [[x * w * grow, y * h * grow], [((x + nx) / 2) * w * 0.94, ((y + ny) / 2) * h * 0.94]];
  });
}

// scheme-mode: semantic — bg is the paper between the pictures, foregrounds for walls, fur and balloons
export const catDogArgument: PatternGenerator = {
  name: 'cat-dog-argument',
  displayName: 'Cat and Dog Argument',
  description:
    'A cat and a dog argue in drawn balloons, picture after picture: a full bowl against an empty one, a line across the sofa, a bird both saw first, a huge bone and a yawn, until both balloons show the same rain and blanket.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const argument = getParam(options, paramDefs, 'argument');
    const peace = getParam(options, paramDefs, 'peace');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 66);
    const [slideX, slideY, firstHue, firstDog, firstCoat, firstChapter] = rolls(forkRand(rand), 6);
    const pairAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.08, 1.12];
    const [offX, offY] = [(slideX - 0.5) * across, 0.53 + (slideY - 0.5) * 0.3];

    const cream = lerpColor(pale, near(look, 42, 0.8), single ? 0 : 0.22);
    const dark = lerpColor(ink, near(look, 220, 0.3), night ? 0.4 : 0.16);
    const grey = lerpColor(ink, pale, 0.56);
    const orange = lerpColor(near(look, 20, 0.56), near(look, 42, 0.7), 0.55);
    const brown = lerpColor(near(look, 24, 0.36), ink, 0.12);
    const sand = lerpColor(near(look, 38, 0.72), pale, 0.42);
    const rust = near(look, 18, 0.46);
    const strong = single ? [look.brights[0], look.brights[1]] : look.brights.map((color) => toned(look, color, Math.max(0.36, Math.min(0.68, night ? 0.6 : 0.5))));
    const collarAt = (k: number, on: string) => distinct(on, [strong[wrap(k, strong.length)], strong[wrap(k + 2, strong.length)], pale, ink], 80);
    const make = (base: string, mark: string, belly: string, pattern: Coat['pattern'], k: number, ear: 0 | 1 | 2 = 0, nose = 1, size = 1): Coat => ({ base, mark, belly, pattern, ear, nose, size, collar: collarAt(k, base) });
    const cats = [
      make(orange, rust, pale, 'stripes', 1), make(dark, dark, pale, 'bib', 2), make(cream, brown, cream, 'mask', 3), make(grey, lerpColor(ink, pale, 0.26), pale, 'stripes', 4),
      make(pale, orange, pale, 'patches', 5), make(dark, dark, dark, 'plain', 6), make(sand, brown, pale, 'stripes', 0), make(pale, pale, pale, 'plain', 1), make(lerpColor(grey, near(look, 215, 0.5), 0.4), grey, lerpColor(grey, pale, 0.5), 'plain', 2),
    ];
    const dogs = [
      make(pale, brown, pale, 'patches', 3, 0, 1, 1.02), make(sand, lerpColor(rust, orange, 0.5), pale, 'plain', 4, 2, 0.9, 1.06), make(dark, dark, orange, 'bib', 5, 1, 1.1, 1.08), make(brown, lerpColor(brown, ink, 0.3), lerpColor(brown, pale, 0.5), 'plain', 6, 2, 1.15, 1),
      make(orange, orange, pale, 'bib', 0, 1, 0.95, 0.98), make(grey, dark, pale, 'mask', 1, 1, 1, 1.1), make(cream, dark, cream, 'patches', 2, 0, 0.7, 0.96), make(lerpColor(rust, ink, 0.1), rust, lerpColor(rust, pale, 0.55), 'plain', 3, 0, 1.2, 0.92), make(pale, grey, pale, 'patches', 4, 2, 0.85, 1.04),
    ];
    // At least the last chapter ends in peace
    const calmFrom = STORY.length - 1 - Math.max(0, Math.round(peace * 4 - 0.6));
    const wallOf = (k: number) => {
      const hue = strong[wrap(k, strong.length)];
      return night ? toned(look, lerpColor(bg, hue, 0.62), 0.27) : single ? lerpColor(bg, hue, [0.2, 0.42][wrap(k, 2)]) : lerpColor(bg, hue, 0.5);
    };

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX - wrap(row, 2) * 0.24;
      for (let col = Math.floor((-halfX - 1 - shift) / across); col <= Math.ceil((halfX + 1 - shift) / across); col++) {
        // Each picture is drawn about its own middle, some of them the other way round
        const x = 0;
        // The story goes on in the next line
        const serial = col + row * 5 + Math.floor(firstChapter * STORY.length);
        const chapter = wrap(serial, STORY.length);
        const calm = chapter >= calmFrom;
        const { topic, cat: catDoes, dog: dogDoes, loud } = STORY[chapter];
        const told = calm ? 'rain' : topic;
        const [tilt, lean, wobble, burst, side] = rolls(pairAt(row, col), 5);
        const heat = calm ? 0 : argument * (topic === 'yawn' ? 0.25 : 1) * (1 - (peace * chapter) / 10);
        const pairSerial = serial * 4 + Math.floor(firstCoat * 9);
        const catCoat = cats[wrap(pairSerial + row, cats.length)];
        const dogCoat = dogs[wrap(serial * 5 + row + Math.floor(firstDog * 9), dogs.length)];
        const [left, top, w, h] = [x - across / 2 + 0.018, ground + 0.1 - down + 0.036, across - 0.036, down - 0.036];
        const [catWall, dogWall] = [wallOf(serial + Math.floor(firstHue * 7)), wallOf(serial + 3 + Math.floor(firstHue * 7))];

        pen.at(shift + col * across, 0, 1, (p) => {
          p.clip((c) => c.roundRect(left, top, w, h, 0.03), () => {
            // Two walls with a torn border, or one wall and one rain
            const share = calm ? 2 : 0;
            p.flat(catWall, left, top, w, h);
            if (!share) {
              const teeth = Array.from({ length: 9 }, (_, i): Dot => [x + (0.12 - i * 0.03) + (i % 2 ? 1 : -1) * 0.035 * (0.4 + heat), top - 0.02 + (i / 8) * (h + 0.04)]);
              p.facet(dogWall, ...teeth, [left + w + 0.1, top + h + 0.1], [left + w + 0.1, top - 0.1]);
              p.line(lerpColor(ink, catWall, 0.1), 0.014, ...teeth);
              const beams = lerpColor(catWall, night ? ink : pale, 0.22);
              const beams2 = lerpColor(dogWall, night ? ink : pale, 0.22);
              if (heat > 0.45) p.clip((c) => c.rect(left, top, w, h - 0.28), () => {
                for (let i = 0; i < 7; i++) {
                  const a = Math.PI * (0.62 + i * 0.125);
                  p.facet(beams, [x - 0.02, ground - 0.34], polar(1.5, a, x, ground - 0.34), polar(1.5, a + 0.13, x, ground - 0.34));
                  const b = -Math.PI * (0.4 - i * 0.12);
                  p.facet(beams2, [x + 0.1, ground - 0.34], polar(1.5, b, x + 0.1, ground - 0.34), polar(1.5, b + 0.13, x + 0.1, ground - 0.34));
                }
                p.line(lerpColor(ink, catWall, 0.1), 0.014, ...teeth);
              });
            } else for (let i = 0; i < 26; i++) {
              const [rx, ry] = [left + fract(i * 0.381 + wobble) * w, top + fract(i * 0.219 + burst) * (h - 0.2)];
              p.line(lerpColor(catWall, pale, night ? 0.35 : 0.6), 0.011, [rx, ry], [rx - 0.02, ry + 0.075]);
            }
            const floorTone = lerpColor(ink, catWall, night ? 0.35 : 0.62);
            p.form(floorTone, (c) => c.rect(left - 0.1, ground - 0.075, w + 0.2, 0.3));
            for (let i = 0; i < 5; i++) p.line(lerpColor(floorTone, ink, 0.3), 0.008, [left + (i + 0.5) * 0.26 - 0.05, ground - 0.07], [left + (i + 0.5) * 0.28 - 0.1, ground + 0.12]);
            p.disc(withAlpha(ink, 0.25), x, ground + 0.045, 0.42, 0.028);
          });
          p.stroke(ink, 0.017, (c) => c.roundRect(left, top, w, h, 0.03));

          // The pair
          const size = 0.4;
          if (calm) p.at(x, ground + 0.03, 0.46, (q) => cuddle(q, catCoat, dogCoat, strong[wrap(serial, strong.length)], distinct(strong[wrap(serial, strong.length)], [cream, ink], 90)), 0, false, 0.034);
          else {
            const near1 = 0.05 * heat;
            const [catX, dogX] = [x - 0.31 + near1 * 0.5 - (catDoes[0] === 'away' ? 0.04 : 0), x + 0.31 - near1 * 0.5];
            p.at(catX, ground + 0.03, size, (q) => pet(q, 'cat', catCoat, catDoes[0], catDoes[1], heat), 0, catDoes[0] === 'away', 0.036);
            p.at(dogX, ground + 0.03, size * dogCoat.size, (q) => pet(q, 'dog', dogCoat, dogDoes[0], dogDoes[1], heat), 0, dogDoes[0] !== 'away', 0.036);
            if (topic === 'ball') p.at(x + 0.01, ground - 0.02, 0.09, (q) => {
              q.ball(strong[wrap(serial + 1, strong.length)], 0, 0, 0.7);
              q.arc(pale, 0.16, 0, 0, 0.36, 0.3, 2.4);
            }, 0, false, 0.15);
            if (topic === 'vase') for (const [dx, r] of [[-0.05, 0.03], [0.02, 0.045], [0.075, 0.028]]) p.poly(strong[wrap(serial, strong.length)], [[x + dx - r, ground + 0.05], [x + dx, ground + 0.05 - r * 1.8], [x + dx + r, ground + 0.05]]);
            if (topic === 'bowl') p.poly(strong[wrap(serial + 2, strong.length)], [[x - 0.07, ground - 0.02], [x + 0.07, ground - 0.02], [x + 0.095, ground + 0.055], [x - 0.095, ground + 0.055]]);
          }

          // The balloons push each other
          const push = 0.02 + heat * 0.035;
          const speak = (kind: Kind) => {
            const s = kind === 'cat' ? -1 : 1;
            const front = loud === kind;
            const grow = balloonSize * (front ? 1 + heat * 0.08 : 0.97);
            const [bw, bh] = [0.292 * grow, 0.232 * grow];
            const cx = x + s * (0.24 - (front ? push : 0));
            const cy = ground - 0.75 + (front ? 0.03 : -0.045) + (tilt - 0.5) * 0.03;
            const paper = calm ? cream : kind === 'cat' ? lerpColor(pale, catWall, night ? 0 : 0.06) : lerpColor(cream, dogWall, 0.12);
            const turn = s * (front ? 1 : -0.5) * (0.03 + heat * 0.09) * (0.6 + lean * 0.8);
            const mouth: Dot = calm ? [x + s * 0.12, ground - 0.42] : [x + s * 0.2, ground - 0.4];
            const tail = (c: Ctx) => {
              const foot = cy + bh * 0.7;
              c.moveTo(cx - 0.07, foot);
              c.quadraticCurveTo((cx - 0.07 + mouth[0]) / 2 + s * 0.03, (foot + mouth[1]) / 2, mouth[0], mouth[1]);
              c.quadraticCurveTo((cx + 0.07 + mouth[0]) / 2 + s * 0.03, (foot + mouth[1]) / 2, cx + 0.07, foot);
              c.closePath();
            };
            p.form(paper, tail, 0.024, ink);
            p.at(cx, cy, 1, (q) => {
              const shape = (c: Ctx) => {
                if (kind === 'dog' || calm) c.roundRect(-bw, -bh, bw * 2, bh * 2, Math.min(bw, bh) * 0.86);
                else {
                  for (const point of sharpBalloon(bw, bh, heat, burst)) c.lineTo(...point);
                  c.closePath();
                }
              };
              q.ctx.save();
              q.ctx.translate(0.014, 0.018);
              q.form(withAlpha(ink, 0.35), shape, 0);
              q.ctx.restore();
              q.form(paper, shape, 0.024, ink);
            }, turn);
            p.form(paper, tail, 0);
            const colors = [strong[wrap(serial + 1, strong.length)], strong[wrap(serial + 3, strong.length)], strong[wrap(serial + 5, strong.length)]].map((color) => distinct(paper, [color, lerpColor(color, ink, 0.35), ink], 70));
            const water = distinct(paper, [near(look, 210, 0.45), near(look, 210, 0.3), ink], 90);
            // The balloon behind keeps its picture on the side that stays in view
            const [aside, small] = front ? [0, 1] : [0.05 + push * 0.6, 0.86];
            p.at(cx + s * aside * grow, cy, 0.232 * grow * small, (q) => TOPICS[told]({ pen: q, kind, paper, ink, colors: told === 'rain' ? [colors[0], colors[1], water] : colors }), turn, false, 0.055);
          };
          if (loud === 'cat') {
            speak('dog');
            speak('cat');
          } else {
            speak('cat');
            speak('dog');
          }
          if (topic === 'bird' && !calm) littleBird(p, near(look, 210, 0.56), near(look, 46, 0.78), near(look, 24, 0.55), x + 0.02, top + 0.06, 0.056, true);
        }, 0, side < 0.35);
      }
    }
    ctx.restore();
  },
};
