import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steps', label: 'Steps per Line', min: 6, max: 10, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'surprise', label: 'Surprise', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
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

// ── Shapes that can turn into each other ─────────
// Each part of a figure has one outline per stage, always with the same number of points.
// Every step of a line is truly in between. Figures stand on y = 0 and are about 0.8 high.

interface Part {
  kind: 'blob' | 'poly' | 'limb';
  stages: readonly (readonly Dot[])[];
  colors: readonly string[];
  /** Half widths along a limb, for each stage */
  widths?: readonly (readonly number[])[];
}
const OUTLINE = 28;

/** The same closed outline with evenly spread points */
function even(points: readonly Dot[], count = OUTLINE): Dot[] {
  const long = points.map((a, i) => Math.hypot(points[(i + 1) % points.length][0] - a[0], points[(i + 1) % points.length][1] - a[1]));
  const total = long.reduce((sum, l) => sum + l, 0);
  return Array.from({ length: count }, (_, k) => {
    let rest = (k / count) * total;
    let i = 0;
    while (i < points.length - 1 && rest > long[i]) rest -= long[i++];
    return between(points[i], points[(i + 1) % points.length], long[i] ? Math.min(1, rest / long[i]) : 0);
  });
}
/** Outlines begin at the top and run clockwise */
const oval = (x: number, y: number, rx: number, ry = rx, count = OUTLINE): Dot[] => Array.from({ length: count }, (_, i): Dot => {
  const a = (i / count) * TAU - Math.PI / 2;
  return [x + Math.cos(a) * rx, y + Math.sin(a) * ry];
});
const fluffy = (x: number, y: number, rx: number, ry: number): Dot[] => oval(x, y, 1, 1).map(([a, b], i): Dot => {
  const r = i % 4 === 2 ? 0.86 : i % 4 === 0 ? 1.08 : 1.02;
  return [x + (a - x) * rx * r, y + (b - y) * ry * r];
});
const spot = (x: number, y: number, count = OUTLINE): Dot[] => Array.from({ length: count }, (): Dot => [x, y]);

function drawStage(pen: Pen, parts: readonly Part[], t: number) {
  for (const { kind, stages, colors, widths } of parts) {
    const at = t * (stages.length - 1);
    const i = Math.min(stages.length - 2, Math.floor(at));
    const f = at - i;
    const points = stages[i].map((a, k) => between(a, stages[i + 1][k], f));
    const color = lerpColor(colors[i], colors[i + 1], f);
    if (kind === 'limb' && widths) {
      const w = widths[i].map((a, k) => mix(a, widths[i + 1][k], f));
      if (Math.max(...w) > 0.004) pen.limb(color, points, w);
      continue;
    }
    const size = Math.max(...points.map(([x, y]) => Math.hypot(x - points[0][0], y - points[0][1])));
    if (size < 0.012) continue;
    if (kind === 'blob') pen.blob(color, points);
    else pen.poly(color, points);
  }
}

type Tone = (hue: number, level: number) => string;
interface Cast {
  c: Tone;
  look: Look;
  skin: string;
  hair: string;
  coat: string;
  trousers: string;
}
const blob = (colors: readonly string[], ...stages: readonly (readonly Dot[])[]): Part => ({ kind: 'blob', stages, colors });
const poly = (colors: readonly string[], ...stages: readonly (readonly Dot[])[]): Part => ({ kind: 'poly', stages, colors });
const limb = (colors: readonly string[], ...stages: readonly (readonly [readonly Dot[], readonly number[]])[]): Part => ({ kind: 'limb', stages: stages.map(([points]) => points), widths: stages.map(([, w]) => w), colors });
const same = (color: string) => [color, color, color];
const flip = (points: readonly Dot[]): Dot[] => points.map(([x, y]): Dot => [-x, y]);
const none = (x: number, y: number, count: number): readonly [readonly Dot[], readonly number[]] => [spot(x, y, count), Array.from({ length: count }, () => 0)];

type Line = (cast: Cast) => readonly Part[];
const LINES: readonly Line[] = [
  ({ c, look, skin, hair, coat, trousers }) => { // Tadpole, frog, man with a tuba
    const [dark, green, gold] = [c(130, 0.34), c(110, 0.56), c(44, 0.7)];
    return [
      limb([dark, green, green], [[[-0.08, -0.15], [-0.25, -0.1], [-0.4, -0.18]], [0.08, 0.055, 0.008]], none(-0.1, -0.12, 3), none(-0.05, -0.2, 3)),
      limb([dark, green, trousers], none(-0.05, -0.1, 3), [[[-0.08, -0.12], [-0.21, -0.2], [-0.15, -0.025]], [0.06, 0.05, 0.026]], [[[-0.05, -0.28], [-0.055, -0.14], [-0.06, -0.03]], [0.05, 0.042, 0.036]]),
      limb([dark, green, trousers], none(0.08, -0.1, 3), [[[0.1, -0.16], [0.12, -0.08], [0.17, -0.02]], [0.036, 0.03, 0.026]], [[[0.05, -0.28], [0.055, -0.14], [0.06, -0.03]], [0.05, 0.042, 0.036]]),
      blob([dark, green, look.ink], spot(-0.04, -0.06), oval(-0.1, -0.02, 0.07, 0.022), oval(-0.045, -0.02, 0.06, 0.026)),
      blob([dark, green, look.ink], spot(0.08, -0.06), oval(0.2, -0.02, 0.05, 0.02), oval(0.08, -0.02, 0.06, 0.026)),
      blob([dark, green, coat], oval(0.03, -0.16, 0.16, 0.12), oval(-0.02, -0.18, 0.17, 0.13), oval(0, -0.4, 0.12, 0.17)),
      blob([dark, green, skin], oval(0.08, -0.16, 0.1, 0.09), oval(0.1, -0.31, 0.14, 0.1), oval(0.02, -0.66, 0.088, 0.1)),
      blob([dark, green, hair], spot(0.08, -0.2), oval(0.05, -0.41, 0.045), oval(-0.035, -0.71, 0.075, 0.06)),
      blob([dark, green, hair], spot(0.12, -0.2), oval(0.17, -0.41, 0.045), oval(0.035, -0.745, 0.07, 0.035)),
      blob(same(look.ink), oval(0.15, -0.18, 0.016), oval(0.18, -0.41, 0.02), oval(0.06, -0.67, 0.012)),
      limb([look.ink, look.ink, hair], [[[0.13, -0.12], [0.16, -0.115], [0.18, -0.13]], [0.004, 0.005, 0.004]], [[[0.08, -0.28], [0.15, -0.265], [0.22, -0.29]], [0.005, 0.005, 0.005]], [[[0.02, -0.61], [0.06, -0.62], [0.1, -0.61]], [0.013, 0.018, 0.013]]),
      limb(same(gold), none(0.1, -0.2, 6), none(0.12, -0.24, 6), [[[0.1, -0.58], [0.19, -0.54], [0.24, -0.3], [0.13, -0.22], [0.08, -0.36], [0.2, -0.66]], [0.012, 0.018, 0.028, 0.036, 0.042, 0.05]]),
      blob(same(gold), spot(0.12, -0.24), spot(0.14, -0.28), even([[0.24, -0.88], [0.38, -0.84], [0.28, -0.7], [0.22, -0.62], [0.17, -0.7], [0.1, -0.88]])),
      blob(same(c(44, 0.44)), spot(0.12, -0.24), spot(0.14, -0.28), oval(0.24, -0.865, 0.135, 0.03)),
      limb([dark, green, coat], none(0.05, -0.16, 3), [[[0.06, -0.2], [0.09, -0.12], [0.12, -0.03]], [0.024, 0.02, 0.018]], [[[-0.03, -0.5], [0.05, -0.36], [0.16, -0.42]], [0.042, 0.036, 0.03]]),
      blob([dark, green, skin], spot(0.08, -0.12), oval(0.13, -0.02, 0.026, 0.016), oval(0.18, -0.43, 0.032)),
    ];
  },
  ({ c, look }) => { // Comb, hedgehog
    const [red, brown, face] = [c(8, 0.56), c(26, 0.4), c(38, 0.76)];
    const spine = (i: number, count: number, r: number, long: number): readonly [readonly Dot[], readonly number[]] => {
      const a = Math.PI * (1.04 + (i / (count - 1)) * 0.78);
      const base: Dot = [-0.04 + Math.cos(a) * 0.24 * r, -0.13 + Math.sin(a) * 0.19 * r];
      return [[base, [base[0] + Math.cos(a - 0.12) * long, base[1] + Math.sin(a - 0.12) * long]], [0.024, 0.003]];
    };
    return [
      ...Array.from({ length: 12 }, (_, i) => limb([red, red, brown], [[[-0.29 + i * 0.053, -0.1], [-0.29 + i * 0.053, -0.42]], [0.013, 0.01]], [[[-0.27 + i * 0.049, -0.14], [-0.3 + i * 0.05, -0.42 + Math.abs(i - 6) * 0.012]], [0.016, 0.007]], spine(i, 12, 0.92, 0.17))),
      ...[-0.16, 0.1].map((x) => blob([red, red, face], oval(x, -0.03, 0.03, 0.02), oval(x, -0.03, 0.04, 0.026), oval(x, -0.02, 0.055, 0.026))),
      blob([red, red, brown], even([[0, -0.13], [0.32, -0.13], [0.32, -0.03], [-0.32, -0.03], [-0.32, -0.13]]), even([[0, -0.19], [0.28, -0.13], [0.3, -0.03], [-0.29, -0.03], [-0.28, -0.13]]), even([[0, -0.32], [0.2, -0.2], [0.24, -0.04], [-0.27, -0.04], [-0.22, -0.22]])),
      ...Array.from({ length: 7 }, (_, i) => limb([red, red, lerpColor(brown, look.pale, 0.25)], none(-0.2 + i * 0.06, -0.08, 2), none(-0.2 + i * 0.06, -0.1, 2), spine(i, 7, 0.46, 0.1))),
      blob([red, face, face], spot(0.28, -0.08), oval(0.27, -0.09, 0.07, 0.05), even([[0.2, -0.24], [0.3, -0.17], [0.42, -0.09], [0.32, -0.03], [0.16, -0.03], [0.14, -0.15]])),
      blob(same(look.ink), spot(0.3, -0.08), oval(0.34, -0.1, 0.012), oval(0.42, -0.1, 0.024)),
      blob(same(look.ink), spot(0.26, -0.1), oval(0.28, -0.11, 0.01), oval(0.27, -0.15, 0.016)),
    ];
  },
  ({ c, look }) => { // Cloud, sheep, jumper
    const [cloud, wool, yarn] = [lerpColor(look.pale, c(205, 0.8), 0.45), look.pale, c(12, 0.62)];
    const [rain, stripe] = [c(210, 0.5), lerpColor(look.pale, c(46, 0.8), 0.3)];
    return [
      ...[-0.2, -0.1, 0.1, 0.2].map((x, i) => limb([rain, look.ink, yarn], [[[x + 0.03, -0.24], [x, -0.14], [x - 0.02, -0.06]], [0.008, 0.016, 0.012]], [[[x, -0.24], [x, -0.12], [x, -0.02]], [0.034, 0.028, 0.03]], none(x * 0.8, -0.3 + i * 0.02, 3))),
      blob([cloud, wool, yarn], fluffy(0, -0.44, 0.32, 0.19), fluffy(-0.03, -0.34, 0.28, 0.2), even([[0, -0.62], [0.08, -0.64], [0.2, -0.57], [0.37, -0.28], [0.27, -0.2], [0.19, -0.35], [0.18, -0.04], [-0.18, -0.04], [-0.19, -0.35], [-0.27, -0.2], [-0.37, -0.28], [-0.2, -0.57], [-0.08, -0.64]])),
      ...[0, 1, 2].map((i) => limb([cloud, wool, stripe], none(0, -0.4, 2), none(0, -0.3, 2), [[[-0.16, -0.14 - i * 0.11], [0.16, -0.14 - i * 0.11]], [0.02, 0.02]])),
      blob([cloud, look.ink, lerpColor(yarn, look.ink, 0.55)], spot(0.2, -0.44), oval(0.27, -0.4, 0.085, 0.11), oval(0, -0.615, 0.075, 0.022)),
      ...[-1, 1].map((s) => blob([cloud, look.ink, yarn], spot(0.2, -0.44), oval(0.27 + s * 0.09, -0.46, 0.05, 0.024), oval(s * 0.02, -0.61, 0.012))),
      blob(same(wool), spot(0.22, -0.46), oval(0.27, -0.5, 0.06, 0.04), spot(0, -0.6)),
      blob(same(look.pale), spot(0.22, -0.44), oval(0.3, -0.41, 0.016), spot(0, -0.6)),
    ];
  },
  ({ c, look }) => { // Egg, hen, teapot
    const [shell, hen, pot] = [lerpColor(look.pale, c(38, 0.8), 0.35), c(24, 0.56), c(190, 0.52)];
    const red = c(4, 0.5);
    return [
      ...[-0.05, 0.06].map((x) => limb([shell, c(40, 0.66), pot], none(x, -0.06, 3), [[[x, -0.12], [x + 0.01, -0.04], [x + 0.06, -0.012]], [0.014, 0.012, 0.012]], none(x, -0.04, 3))),
      limb([shell, hen, pot], none(-0.08, -0.24, 5), [[[-0.12, -0.24], [-0.24, -0.34], [-0.32, -0.46], [-0.3, -0.54], [-0.24, -0.52]], [0.1, 0.085, 0.07, 0.05, 0.03]], [[[-0.14, -0.36], [-0.3, -0.42], [-0.38, -0.3], [-0.32, -0.16], [-0.16, -0.14]], [0.022, 0.024, 0.026, 0.024, 0.022]]),
      limb([shell, hen, pot], none(0.06, -0.26, 4), [[[0.08, -0.28], [0.15, -0.4], [0.18, -0.5], [0.18, -0.55]], [0.12, 0.085, 0.075, 0.07]], [[[0.13, -0.16], [0.25, -0.2], [0.29, -0.34], [0.36, -0.42]], [0.06, 0.044, 0.03, 0.028]]),
      blob([shell, red, pot], spot(0.06, -0.38), even([[0.18, -0.7], [0.23, -0.66], [0.25, -0.6], [0.1, -0.6], [0.12, -0.67]]), oval(0, -0.47, 0.034)),
      blob([shell, hen, pot], even([[0, -0.44], [0.08, -0.4], [0.15, -0.26], [0.16, -0.14], [0.1, -0.02], [-0.1, -0.02], [-0.16, -0.14], [-0.15, -0.26], [-0.08, -0.4]]), oval(-0.03, -0.25, 0.2, 0.17), oval(0, -0.21, 0.22, 0.19)),
      blob([shell, c(24, 0.4), look.pale], spot(0, -0.2), oval(-0.07, -0.25, 0.12, 0.08), oval(0, -0.2, 0.09, 0.09)),
      blob([shell, c(24, 0.4), red], spot(0, -0.2), spot(-0.07, -0.25), oval(0, -0.2, 0.05)),
      blob([shell, hen, lerpColor(pot, look.pale, 0.3)], spot(0, -0.36), spot(0, -0.36), oval(0, -0.4, 0.13, 0.032)),
      poly([shell, c(44, 0.7), pot], spot(0.08, -0.36, 3), [[0.23, -0.59], [0.34, -0.54], [0.23, -0.51]], spot(0.36, -0.42, 3)),
      blob([shell, red, pot], spot(0.08, -0.34), oval(0.24, -0.47, 0.024, 0.036), spot(0.34, -0.4)),
      blob(same(look.ink), spot(0.08, -0.36), oval(0.19, -0.57, 0.016), spot(0.3, -0.36)),
    ];
  },
  ({ c, look }) => { // Fish, bird, aeroplane
    const [fish, bird, plane] = [c(24, 0.6), c(210, 0.56), c(4, 0.54)];
    const second = [c(44, 0.74), c(210, 0.36), look.pale];
    return [
      poly(second, [[-0.17, -0.34], [-0.38, -0.5], [-0.31, -0.34], [-0.38, -0.18]], [[-0.13, -0.38], [-0.4, -0.42], [-0.36, -0.34], [-0.4, -0.28]], [[-0.2, -0.42], [-0.42, -0.64], [-0.32, -0.64], [-0.12, -0.44]]),
      blob(second, even([[0.02, -0.44], [0, -0.58], [-0.14, -0.52], [-0.12, -0.42]]), even([[0.1, -0.42], [0.06, -0.72], [-0.1, -0.7], [-0.06, -0.4]]), even([[0.14, -0.44], [0.02, -0.58], [-0.08, -0.58], [-0.02, -0.42]])),
      blob([fish, bird, plane], oval(0, -0.34, 0.23, 0.13), oval(0, -0.37, 0.2, 0.12), even([[0, -0.46], [0.2, -0.46], [0.33, -0.36], [0.24, -0.27], [0, -0.25], [-0.34, -0.36], [-0.38, -0.44], [-0.2, -0.44]])),
      poly([c(4, 0.5), c(44, 0.7), look.ink], [[0.22, -0.37], [0.27, -0.35], [0.22, -0.32]], [[0.17, -0.42], [0.33, -0.37], [0.18, -0.33]], [[0.34, -0.56], [0.375, -0.36], [0.34, -0.16]]),
      ...[0, 1, 2].map((i) => limb([look.pale, look.pale, look.pale], [[[-0.02 - i * 0.07, -0.42], [0.01 - i * 0.07, -0.34], [-0.02 - i * 0.07, -0.26]], [0.004, 0.011, 0.004]], none(-0.02 - i * 0.06, -0.36, 3), none(-0.02 - i * 0.07, -0.38, 3))),
      blob(second, even([[0.06, -0.28], [0, -0.16], [-0.1, -0.18], [-0.04, -0.3]]), even([[0.02, -0.4], [-0.08, -0.2], [-0.26, -0.16], [-0.12, -0.4]]), even([[0.1, -0.34], [-0.06, -0.12], [-0.18, -0.12], [-0.06, -0.34]])),
      ...[0, 1, 2].map((i) => blob([look.pale, look.pale, look.pale], i ? spot(0.13, -0.38) : oval(0.13, -0.38, 0.036), i ? spot(0.12, -0.42) : oval(0.12, -0.42, 0.028), oval(0.18 - i * 0.1, -0.4, 0.03))),
      blob(same(look.ink), oval(0.14, -0.38, 0.018), oval(0.13, -0.42, 0.016), spot(0.18, -0.4)),
      ...[-0.05, 0.12].map((x) => blob([fish, c(44, 0.7), look.ink], spot(x, -0.24), oval(x * 0.6 - 0.02, -0.235, 0.02, 0.014), oval(x, -0.19, 0.04))),
    ];
  },
  ({ c, look }) => { // Snail, gramophone
    const [skin, shell, wood, brass] = [c(70, 0.66), c(20, 0.54), c(24, 0.36), c(44, 0.7)];
    const curl = Array.from({ length: 11 }, (_, i): Dot => polar(0.17 * (1 - i / 11.5), 1.2 - i * 0.95, -0.05, -0.27));
    return [
      blob([skin, lerpColor(skin, wood, 0.6), wood], even([[0, -0.12], [0.18, -0.14], [0.22, -0.34], [0.32, -0.36], [0.35, -0.2], [0.28, -0.03], [-0.36, -0.02], [-0.3, -0.07]]), even([[0, -0.15], [0.18, -0.16], [0.24, -0.28], [0.32, -0.28], [0.33, -0.16], [0.28, -0.03], [-0.32, -0.02], [-0.28, -0.12]]), even([[0, -0.2], [0.26, -0.2], [0.26, -0.13], [0.28, -0.03], [0.26, -0.02], [-0.26, -0.02], [-0.28, -0.03], [-0.26, -0.2]])),
      blob(same(look.ink), spot(0, -0.1), oval(-0.02, -0.15, 0.14, 0.02), oval(0.02, -0.21, 0.2, 0.034)),
      blob([shell, lerpColor(shell, brass, 0.6), brass], oval(-0.05, -0.27, 0.22, 0.21), even([[-0.02, -0.56], [0.14, -0.6], [0.24, -0.46], [0.16, -0.32], [0.02, -0.18], [-0.18, -0.24], [-0.22, -0.42]]), even([[0.02, -0.66], [0.26, -0.84], [0.36, -0.62], [0.3, -0.42], [0.04, -0.56], [-0.02, -0.58], [-0.02, -0.64]])),
      limb([c(20, 0.36), c(30, 0.42), c(44, 0.56)], [curl, curl.map((_, i) => 0.02 - i * 0.001)], [curl.map(([x, y], i): Dot => [x * 0.8 - 0.06, y - 0.1 + i * 0.008]), curl.map(() => 0.02)], [Array.from({ length: 11 }, (_, i): Dot => i < 6 ? polar(0.17, Math.PI * (0.62 + i * 0.16), -0.02, -0.4) : [-0.02 + (i - 6) * 0.02, -0.6]), curl.map((_, i) => 0.016 + i * 0.002)]),
      ...[0, 1].map((i) => limb([skin, skin, i ? look.ink : brass], [[[0.26 + i * 0.05, -0.34], [0.27 + i * 0.06, -0.44], [0.27 + i * 0.09, -0.5]], [0.013, 0.01, 0.01]], [[[0.27 + i * 0.03, -0.26], [0.29 + i * 0.05, -0.34], [0.3 + i * 0.07, -0.38]], [0.012, 0.01, 0.01]], i ? [[[0.26, -0.12], [0.36, -0.12], [0.36, -0.19]], [0.009, 0.009, 0.012]] : [[[-0.16, -0.24], [-0.06, -0.29], [0.06, -0.23]], [0.014, 0.01, 0.009]])),
      ...[0, 1].map((i) => blob([look.pale, look.pale, i ? c(4, 0.5) : brass], oval(0.27 + i * 0.09, -0.52, 0.03), oval(0.3 + i * 0.07, -0.4, 0.028), i ? oval(0.36, -0.21, 0.022) : oval(-0.17, -0.24, 0.026))),
      ...[0, 1].map((i) => blob(same(look.ink), oval(0.28 + i * 0.09, -0.52, 0.014), oval(0.31 + i * 0.07, -0.4, 0.012), spot(i ? 0.36 : -0.17, -0.24))),
      limb([look.ink, look.ink, brass], [[[0.26, -0.24], [0.3, -0.225], [0.335, -0.25]], [0.005, 0.005, 0.005]], [[[0.27, -0.19], [0.29, -0.18], [0.31, -0.19]], [0.005, 0.005, 0.005]], [[[-0.18, -0.1], [0, -0.07], [0.18, -0.1]], [0.008, 0.01, 0.008]]),
    ];
  },
  ({ c, look }) => { // Banana, moon, boat
    const [banana, moon, hull] = [c(48, 0.76), lerpColor(c(48, 0.86), look.pale, 0.4), c(8, 0.5)];
    return [
      limb([c(24, 0.36), moon, c(24, 0.36)], [[[0.32, -0.38], [0.35, -0.42], [0.37, -0.46]], [0.026, 0.02, 0.022]], none(0.14, -0.6, 3), [[[0, -0.16], [0, -0.5], [0, -0.86]], [0.016, 0.014, 0.01]]),
      blob([banana, moon, look.pale], spot(0.1, -0.3), spot(0, -0.46), even([[0.03, -0.82], [0.2, -0.6], [0.34, -0.26], [0.03, -0.24]])),
      blob([banana, moon, c(200, 0.6)], spot(0.1, -0.3), spot(0, -0.46), even([[-0.03, -0.76], [-0.03, -0.24], [-0.26, -0.24], [-0.14, -0.5]])),
      blob([banana, moon, hull], even([[0.33, -0.4], [0.35, -0.3], [0.2, -0.08], [0, -0.03], [-0.2, -0.09], [-0.36, -0.26], [-0.2, -0.24], [0, -0.21], [0.2, -0.26]]), even([[0.17, -0.17], [0.03, -0.12], [-0.16, -0.22], [-0.25, -0.44], [-0.16, -0.64], [0.02, -0.75], [0.16, -0.74], [0.0, -0.58], [0.0, -0.32]]), even([[0.4, -0.3], [0.34, -0.12], [0.2, -0.02], [0, 0], [-0.2, -0.02], [-0.32, -0.12], [-0.38, -0.26], [-0.14, -0.2], [0.18, -0.2]])),
      ...[0, 1].map((i) => limb([c(30, 0.46), look.ink, look.pale], [[[-0.2 + i * 0.1, -0.16], [-0.04 + i * 0.08, -0.12], [0.1 + i * 0.08, -0.14]], [0.003, 0.007, 0.003]], i ? [[[-0.09, -0.3], [-0.05, -0.29], [-0.02, -0.33]], [0.006, 0.007, 0.006]] : [[[-0.14, -0.48], [-0.1, -0.46], [-0.06, -0.48]], [0.007, 0.008, 0.007]], i ? none(0, -0.1, 3) : [[[-0.3, -0.12], [0, -0.07], [0.3, -0.12]], [0.012, 0.014, 0.012]])),
      blob([c(30, 0.46), c(8, 0.7), look.pale], spot(-0.1, -0.2), oval(-0.14, -0.39, 0.028, 0.02), spot(0, -0.1)),
      poly([moon, moon, c(8, 0.5)], spot(0, -0.5, 3), spot(0, -0.6, 3), [[0, -0.88], [0.13, -0.84], [0, -0.8]]),
    ];
  },
  ({ c, look }) => { // Mushroom, umbrella, jellyfish
    const [red, blue, pink] = [c(6, 0.52), c(205, 0.5), c(320, 0.62)];
    const stem = lerpColor(look.pale, c(40, 0.8), 0.25);
    return [
      ...[-2, -1, 1, 2].map((i) => limb([stem, blue, lerpColor(pink, look.pale, 0.3)], none(i * 0.04, -0.34, 4), none(i * 0.1, -0.46, 4), [[[i * 0.08, -0.44], [i * 0.08 + 0.04, -0.3], [i * 0.08 - 0.03, -0.17], [i * 0.08 + 0.03, -0.04 - (i % 2) * 0.03]], [0.026, 0.022, 0.018, 0.006]])),
      limb([stem, c(26, 0.4), lerpColor(pink, look.pale, 0.3)], [[[0, -0.4], [0, -0.26], [0.01, -0.12], [0, -0.05]], [0.07, 0.07, 0.085, 0.095]], [[[0, -0.72], [0, -0.3], [0, -0.06], [0.1, -0.06]], [0.013, 0.013, 0.014, 0.018]], [[[0, -0.44], [-0.04, -0.3], [0.03, -0.14], [-0.02, 0]], [0.034, 0.03, 0.022, 0.006]]),
      blob([red, blue, pink], even([[0, -0.68], [0.2, -0.6], [0.3, -0.42], [0.26, -0.35], [0, -0.32], [-0.26, -0.35], [-0.3, -0.42], [-0.2, -0.6]]), even([[0, -0.74], [0.24, -0.66], [0.38, -0.42], [0.25, -0.46], [0.13, -0.42], [0, -0.47], [-0.13, -0.42], [-0.25, -0.46], [-0.38, -0.42], [-0.24, -0.66]]), even([[0, -0.78], [0.17, -0.72], [0.25, -0.54], [0.24, -0.42], [0.08, -0.44], [0, -0.41], [-0.08, -0.44], [-0.24, -0.42], [-0.25, -0.54], [-0.17, -0.72]])),
      ...[-1, 0, 1].map((i) => blob([look.pale, lerpColor(blue, look.pale, 0.55), lerpColor(pink, look.pale, 0.5)], oval(i * 0.15, -0.5 - (i ? 0 : 0.07), 0.05, 0.04), even([[i * 0.03, -0.73], [i * 0.17 + 0.06, -0.45], [i * 0.17 - 0.06, -0.45]]), oval(i * 0.13, -0.66 - (i ? 0 : 0.04), 0.03, 0.024))),
      ...[-1, 1].map((i) => blob(same(look.ink), spot(i * 0.05, -0.4), spot(i * 0.06, -0.5), oval(i * 0.075, -0.54, 0.019, 0.026))),
      limb(same(look.ink), none(0, -0.4, 3), none(0, -0.5, 3), [[[-0.04, -0.49], [0, -0.475], [0.04, -0.49]], [0.006, 0.007, 0.006]]),
    ];
  },
  ({ c, look, coat }) => { // Cactus, coat rack
    const [green, wood] = [c(130, 0.44), c(24, 0.36)];
    return [
      poly([c(18, 0.54), c(20, 0.46), wood], [[-0.15, -0.18], [0.15, -0.18], [0.1, -0.01], [-0.1, -0.01]], [[-0.13, -0.12], [0.13, -0.12], [0.14, -0.01], [-0.14, -0.01]], [[-0.03, -0.09], [0.03, -0.09], [0.2, -0.01], [-0.2, -0.01]]),
      ...[-1, 1].map((s) => limb([green, lerpColor(green, wood, 0.6), wood], [[[0, -0.34 - s * 0.05], [s * 0.18, -0.34 - s * 0.05], [s * 0.2, -0.54 - s * 0.05]], [0.05, 0.055, 0.05]], [[[0, -0.5], [s * 0.15, -0.5], [s * 0.18, -0.62]], [0.03, 0.03, 0.03]], [[[0, -0.66], [s * 0.1, -0.67], [s * 0.15, -0.76]], [0.013, 0.013, 0.016]])),
      limb([green, lerpColor(green, wood, 0.6), wood], [[[0, -0.18], [0, -0.4], [0, -0.64]], [0.085, 0.095, 0.08]], [[[0, -0.12], [0, -0.42], [0, -0.7]], [0.05, 0.05, 0.045]], [[[0, -0.06], [0, -0.45], [0, -0.84]], [0.021, 0.021, 0.02]]),
      ...Array.from({ length: 7 }, (_, i) => limb([look.pale, look.pale, wood], [[[(i % 3) * 0.055 - 0.055, -0.26 - i * 0.06], [(i % 3) * 0.055 - 0.04, -0.285 - i * 0.06]], [0.006, 0.004]], [[[(i % 3) * 0.03 - 0.03, -0.2 - i * 0.07], [(i % 3) * 0.03 - 0.02, -0.22 - i * 0.07]], [0.005, 0.003]], none(0, -0.3, 2))),
      blob([green, coat, coat], spot(0.2, -0.56), spot(0.18, -0.62), even([[0.15, -0.72], [0.24, -0.66], [0.31, -0.36], [0.27, -0.33], [0.27, -0.1], [0.06, -0.1], [0.06, -0.34], [0.02, -0.4], [0.07, -0.66]])),
      limb([green, look.pale, look.pale], none(0.2, -0.56, 3), none(0.18, -0.6, 3), [[[0.12, -0.68], [0.165, -0.56], [0.17, -0.12]], [0.007, 0.008, 0.007]]),
      blob([c(340, 0.62), c(340, 0.5), c(210, 0.4)], fluffy(0, -0.75, 0.08, 0.06), oval(0, -0.78, 0.09, 0.05), even([[-0.12, -0.9], [-0.04, -0.89], [-0.03, -0.8], [0.04, -0.78], [0.04, -0.755], [-0.31, -0.755], [-0.31, -0.78], [-0.24, -0.8], [-0.22, -0.89]])),
      limb([c(46, 0.76), c(46, 0.76), c(4, 0.52)], [[[-0.012, -0.76], [0.012, -0.76]], [0.02, 0.02]], [[[-0.04, -0.76], [0.04, -0.76]], [0.014, 0.014]], [[[-0.22, -0.81], [-0.045, -0.81]], [0.014, 0.014]]),
    ];
  },
  ({ c, look }) => { // Spider, octopus, chandelier
    const [black, purple, brass] = [lerpColor(look.ink, c(280, 0.3), 0.4), c(285, 0.56), c(44, 0.66)];
    const legs = [-3, -2, -1, 1, 2, 3];
    return [
      limb([lerpColor(look.ink, look.pale, 0.5), purple, brass], [[[0, -0.4], [0, -0.95]], [0.005, 0.005]], none(0, -0.7, 2), [[[0, -0.6], [0, -0.95]], [0.012, 0.012]]),
      ...legs.map((k) => {
        const s = Math.sign(k);
        const a = Math.abs(k);
        return limb([black, purple, brass], [[[s * 0.06, -0.3], [s * (0.14 + a * 0.05), -0.36 - a * 0.07], [s * (0.2 + a * 0.05), -0.24 - a * 0.05], [s * (0.18 + a * 0.06), -0.04 - (a - 1) * 0.05]], [0.018, 0.016, 0.014, 0.008]], [[[s * 0.05 * a, -0.3], [s * 0.085 * a, -0.16], [s * (0.07 + a * 0.08), -0.04], [s * (0.09 + a * 0.095), -0.1]], [0.055, 0.045, 0.034, 0.012]], [[[0, -0.34], [s * a * 0.06, -0.24 + a * 0.02], [s * a * 0.1, -0.26], [s * a * 0.115, -0.4]], [0.018, 0.017, 0.016, 0.018]]);
      }),
      blob([black, purple, brass], oval(0, -0.32, 0.14, 0.13), even([[0, -0.74], [0.16, -0.66], [0.2, -0.5], [0.14, -0.3], [-0.14, -0.3], [-0.2, -0.5], [-0.16, -0.66]]), even([[0, -0.66], [0.05, -0.6], [0.03, -0.52], [0.09, -0.42], [0.04, -0.3], [0, -0.22], [-0.04, -0.3], [-0.09, -0.42], [-0.03, -0.52], [-0.05, -0.6]])),
      ...legs.map((k) => limb([black, purple, look.pale], none(k * 0.09, -0.06, 2), none(k * 0.12, -0.08, 2), [[[k * 0.115, -0.42], [k * 0.115, -0.52]], [0.022, 0.022]])),
      ...legs.map((k) => blob([black, purple, c(40, 0.8)], spot(k * 0.09, -0.06), spot(k * 0.12, -0.08), even([[k * 0.115, -0.66], [k * 0.115 + 0.03, -0.58], [k * 0.115, -0.545], [k * 0.115 - 0.03, -0.58]]))),
      ...[-1, 1].map((s) => blob(same(look.pale), oval(s * 0.045, -0.33, 0.034), oval(s * 0.07, -0.46, 0.042), spot(s * 0.02, -0.44))),
      ...[-1, 1].map((s) => blob(same(look.ink), oval(s * 0.04, -0.325, 0.015), oval(s * 0.065, -0.455, 0.02), spot(s * 0.02, -0.44))),
      limb([look.pale, look.ink, brass], [[[-0.03, -0.265], [0, -0.255], [0.03, -0.265]], [0.004, 0.005, 0.004]], [[[-0.035, -0.385], [0, -0.37], [0.035, -0.385]], [0.006, 0.007, 0.006]], none(0, -0.4, 3)),
    ];
  },
  ({ c, look, skin, hair, coat, trousers }) => { // Owl, reader
    const [brown, light2] = [c(26, 0.42), lerpColor(c(36, 0.72), look.pale, 0.2)];
    return [
      ...[-1, 1].map((s) => limb([c(40, 0.66), brown, trousers], [[[s * 0.06, -0.08], [s * 0.06, -0.05], [s * 0.06, -0.02]], [0.022, 0.02, 0.026]], [[[s * 0.055, -0.14], [s * 0.06, -0.08], [s * 0.06, -0.03]], [0.036, 0.032, 0.03]], [[[s * 0.05, -0.3], [s * 0.055, -0.14], [s * 0.055, -0.03]], [0.048, 0.042, 0.036]])),
      ...[-1, 1].map((s) => blob([c(40, 0.66), c(40, 0.5), look.ink], oval(s * 0.07, -0.02, 0.05, 0.02), oval(s * 0.07, -0.02, 0.05, 0.022), oval(s * 0.075, -0.02, 0.055, 0.026))),
      blob([brown, lerpColor(brown, coat, 0.5), coat], oval(0, -0.28, 0.2, 0.23), oval(0, -0.33, 0.16, 0.2), oval(0, -0.4, 0.125, 0.17)),
      blob([light2, light2, coat], oval(0, -0.24, 0.13, 0.16), oval(0, -0.3, 0.1, 0.13), spot(0, -0.4)),
      ...[-1, 1].map((s) => poly([brown, lerpColor(brown, hair, 0.5), hair], [[s * 0.04, -0.62], [s * 0.18, -0.76], [s * 0.17, -0.54]], [[s * 0.03, -0.68], [s * 0.14, -0.79], [s * 0.14, -0.6]], [[s * 0.02, -0.76], [s * 0.08, -0.77], [s * 0.09, -0.68]])),
      blob([brown, lerpColor(brown, hair, 0.6), hair], oval(0, -0.54, 0.19, 0.13), oval(0, -0.62, 0.15, 0.13), oval(0, -0.69, 0.115, 0.11)),
      blob([light2, lerpColor(light2, skin, 0.6), skin], oval(0, -0.5, 0.1, 0.06), oval(0, -0.58, 0.1, 0.09), oval(0, -0.65, 0.088, 0.096)),
      ...[-1, 1].map((s) => blob(same(look.pale), oval(s * 0.08, -0.53, 0.07), oval(s * 0.065, -0.6, 0.05), oval(s * 0.042, -0.66, 0.034))),
      ...[-1, 1].map((s) => blob(same(look.ink), oval(s * 0.075, -0.53, 0.03), oval(s * 0.06, -0.6, 0.02), oval(s * 0.04, -0.652, 0.012))),
      poly([c(40, 0.66), c(36, 0.6), lerpColor(skin, look.ink, 0.35)], [[-0.03, -0.5], [0.03, -0.5], [0, -0.44]], [[-0.02, -0.57], [0.02, -0.57], [0, -0.53]], [[-0.02, -0.6], [0.02, -0.6], [0, -0.588]]),
      ...[-1, 1].map((s) => limb([lerpColor(brown, look.ink, 0.2), lerpColor(brown, coat, 0.6), coat], [[[s * 0.17, -0.42], [s * 0.23, -0.28], [s * 0.17, -0.12]], [0.05, 0.06, 0.012]], [[[s * 0.14, -0.46], [s * 0.21, -0.33], [s * 0.15, -0.24]], [0.045, 0.045, 0.022]], [[[s * 0.1, -0.5], [s * 0.17, -0.36], [s * 0.1, -0.34]], [0.042, 0.036, 0.03]])),
      ...[-1, 1].map((s) => poly([look.pale, look.pale, look.pale], spot(0, -0.3, 4), [[0, -0.33], [s * 0.06, -0.36], [s * 0.06, -0.28], [0, -0.25]], [[0, -0.46], [s * 0.14, -0.5], [s * 0.14, -0.33], [0, -0.29]])),
      ...[-1, 1].map((s) => poly([c(4, 0.5), c(4, 0.5), c(4, 0.5)], spot(0, -0.3, 4), [[0, -0.28], [s * 0.06, -0.31], [s * 0.06, -0.28], [0, -0.25]], [[0, -0.4], [s * 0.15, -0.44], [s * 0.15, -0.32], [0, -0.28]])),
      ...[-1, 1].map((s) => blob([brown, skin, skin], spot(s * 0.1, -0.3), oval(s * 0.1, -0.26, 0.022), oval(s * 0.12, -0.345, 0.03))),
    ];
  },
  ({ c, look, skin, hair }) => { // Penguin, cellist
    const [black, belly, cello] = [lerpColor(look.ink, look.pale, 0.16), look.pale, c(22, 0.52)];
    const dress = c(300, 0.44);
    const orange = c(30, 0.64);
    return [
      ...[-1, 1].map((s) => blob([orange, orange, look.ink], oval(s * 0.07 + 0.02, -0.02, 0.07, 0.024), oval(s * 0.07 + 0.02, -0.02, 0.065, 0.024), oval(s * 0.08 + 0.01, -0.02, 0.055, 0.024))),
      blob([black, lerpColor(black, dress, 0.5), dress], even([[0, -0.6], [0.12, -0.5], [0.17, -0.26], [0.12, -0.04], [-0.12, -0.04], [-0.17, -0.26], [-0.12, -0.5]]), even([[0, -0.58], [0.1, -0.5], [0.16, -0.24], [0.16, -0.04], [-0.16, -0.04], [-0.16, -0.24], [-0.1, -0.5]]), even([[0, -0.56], [0.1, -0.52], [0.09, -0.36], [0.22, -0.04], [-0.22, -0.04], [-0.09, -0.36], [-0.1, -0.52]])),
      blob([black, hair, hair], oval(0, -0.58, 0.125, 0.12), oval(-0.01, -0.64, 0.125, 0.13), oval(-0.02, -0.67, 0.125, 0.14)),
      blob([black, hair, hair], spot(-0.08, -0.62), oval(-0.1, -0.68, 0.05), oval(-0.1, -0.79, 0.07)),
      blob([belly, lerpColor(belly, skin, 0.6), skin], oval(0.05, -0.57, 0.06, 0.05), oval(0.03, -0.62, 0.08, 0.08), oval(0.02, -0.65, 0.088, 0.096)),
      blob(same(look.ink), oval(0.06, -0.6, 0.017), oval(0.07, -0.64, 0.015), oval(0.065, -0.665, 0.012)),
      poly([orange, orange, lerpColor(skin, look.ink, 0.35)], [[0.1, -0.58], [0.24, -0.54], [0.1, -0.52]], [[0.1, -0.62], [0.17, -0.59], [0.09, -0.58]], [[0.03, -0.61], [0.09, -0.61], [0.06, -0.59]]),
      limb([belly, cello, look.ink], none(0.06, -0.4, 2), [[[0.08, -0.4], [0.1, -0.54]], [0.012, 0.01]], [[[0.12, -0.36], [0.19, -0.76]], [0.018, 0.014]]),
      blob([belly, lerpColor(belly, cello, 0.55), cello], oval(0.03, -0.27, 0.11, 0.2), even([[0.06, -0.46], [0.13, -0.38], [0.11, -0.28], [0.16, -0.16], [0.08, -0.07], [-0.02, -0.08], [-0.06, -0.18], [0, -0.28], [-0.01, -0.4]]), even([[0.13, -0.47], [0.21, -0.42], [0.19, -0.33], [0.17, -0.29], [0.25, -0.2], [0.21, -0.07], [0.09, -0.04], [-0.02, -0.09], [-0.03, -0.22], [0.06, -0.31], [0.03, -0.37], [0.05, -0.44]])),
      ...[-1, 1].map((s) => limb([belly, cello, look.ink], none(0.04, -0.25, 3), none(0.06, -0.25, 3), [[[0.11 + s * 0.055, -0.28], [0.105 + s * 0.05, -0.21], [0.095 + s * 0.06, -0.15]], [0.004, 0.006, 0.004]])),
      limb([black, lerpColor(black, skin, 0.5), skin], [[[-0.12, -0.46], [-0.21, -0.32], [-0.24, -0.18]], [0.034, 0.04, 0.014]], [[[-0.09, -0.48], [-0.18, -0.36], [-0.1, -0.28]], [0.034, 0.034, 0.018]], [[[-0.08, -0.5], [-0.16, -0.34], [-0.05, -0.26]], [0.036, 0.03, 0.024]]),
      limb([black, look.ink, look.ink], none(-0.2, -0.2, 2), [[[-0.16, -0.3], [0.12, -0.24]], [0.007, 0.005]], [[[-0.12, -0.28], [0.36, -0.21]], [0.009, 0.006]]),
      limb([black, lerpColor(black, skin, 0.5), skin], [[[0.12, -0.46], [0.22, -0.34], [0.26, -0.2]], [0.034, 0.04, 0.014]], [[[0.09, -0.48], [0.2, -0.42], [0.14, -0.5]], [0.034, 0.03, 0.018]], [[[0.09, -0.5], [0.23, -0.5], [0.175, -0.64]], [0.036, 0.028, 0.024]]),
    ];
  },
];

// ── What stands at the end, and what lies in the ground ─────────

const chair = (pen: Pen, look: Look, color: string, kind: number) => {
  const back = deep(look, color, 0.25);
  if (kind === 2) {
    // A stool with three legs
    for (const x of [-0.13, 0, 0.13]) pen.limb(back, [[x * 0.6, -0.3], [x, -0.02]], [0.02, 0.015]);
    pen.ball(color, 0, -0.32, 0.18, 0.045);
    return;
  }
  for (const x of [-0.12, 0.17]) pen.limb(back, [[x, -0.3], [x + 0.015, -0.02]], [0.018, 0.015]);
  if (kind === 1) for (const y of [-0.72, -0.6, -0.48]) pen.limb(color, [[-0.2, y], [-0.08, y + 0.01]], [0.024, 0.024]);
  else pen.blob(color, [[-0.22, -0.78], [-0.08, -0.76], [-0.09, -0.48], [-0.2, -0.46]]);
  for (const x of [-0.19, 0.1]) pen.limb(color, [[x < 0 ? x - 0.02 : x, x < 0 ? -0.8 : -0.32], [x, -0.02]], [0.02, 0.017]);
  pen.box(color, -0.22, -0.36, 0.44, 0.065, 0.02);
  pen.blob(near(look, 4, 0.56), [[-0.18, -0.37], [-0.1, -0.41], [0.12, -0.41], [0.19, -0.37], [0, -0.355]]);
};
const fossil = (pen: Pen, color: string, kind: number) => {
  if (kind === 0) {
    pen.curve(color, 0.016, Array.from({ length: 16 }, (_, i): Dot => polar(0.065 - i * 0.0038, i * 0.75, 0, 0)));
    for (let i = 0; i < 6; i++) pen.line(color, 0.008, polar(0.045, i), polar(0.062, i));
  } else if (kind === 1) {
    pen.limb(color, [[-0.09, 0], [0.09, 0]], [0.014, 0.014], 0);
    for (const x of [-0.1, 0.1]) for (const y of [-0.018, 0.018]) pen.disc(color, x, y, 0.022);
  } else if (kind === 2) {
    pen.line(color, 0.012, [-0.11, 0], [0.07, 0]);
    for (let i = 0; i < 5; i++) pen.line(color, 0.009, [-0.07 + i * 0.03, -0.034 + i * 0.002], [-0.06 + i * 0.03, 0.034 - i * 0.002]);
    pen.blob(color, [[0.05, 0], [0.09, -0.035], [0.14, 0], [0.09, 0.035]], 0);
    pen.facet(color, [-0.1, 0], [-0.15, -0.04], [-0.15, 0.04]);
  } else {
    pen.disc(color, -0.03, 0, 0.05, 0.03, 0.3);
    pen.disc(color, 0.06, 0.02, 0.026, 0.018, -0.4);
  }
};

// scheme-mode: semantic — bg tints the bands, foregrounds colour the figures by their hue
export const oddEvolutionLines: PatternGenerator = {
  name: 'odd-evolution-lines',
  displayName: 'Odd Evolution Lines',
  description:
    'Lines of development that science has missed: a tadpole becomes a man with a tuba, a comb a hedgehog, a cloud a sheep and then a jumper. One has turned around, one skips a step, and at the end stands a chair.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const steps = Math.round(getParam(options, paramDefs, 'steps'));
    const surprise = getParam(options, paramDefs, 'surprise');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 62);
    const [slideX, slideY, firstLine, firstHue, lineStep] = rolls(forkRand(rand), 5);
    const stride = pick([1, 5, 7, 11], lineStep);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const down = 1.2;
    const across = 0.74;
    const reach = halfX + 0.1;
    const colors = look.brights;
    const offY = 0.42 + (slideY - 0.5) * 0.5;
    const hueAt = (k: number) => colors[wrap(k + Math.floor(firstHue * colors.length), colors.length)];
    const c: Tone = (hue, level) => near(look, hue, night ? Math.max(level, 0.44) : level);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const top = base + 0.2 - down;
      if (top > halfY || base + 0.2 < -halfY) continue;
      const sky = night ? toned(look, hueAt(row), 0.2) : toned(look, lerpColor(hueAt(row), pale, single ? 0.45 : 0.3), single ? 0.8 - wrap(row, 2) * 0.08 : 0.86 - wrap(row, 2) * 0.09);
      const earth = night ? toned(look, hueAt(row), single ? 0.56 : 0.33) : toned(look, hueAt(row), single ? 0.46 : 0.54);
      pen.flat(sky, -reach, top, reach * 2, down);
      // A calm sun behind the line
      const far = night ? lerpColor(sky, pale, 0.07) : lerpColor(sky, pale, 0.42);
      const [sunX, , sunR] = rolls(cellAt(row, 9999), 3);
      pen.disc(far, (sunX - 0.5) * 3.4, base, 0.7 + sunR * 0.15);

      // One line of development after the other, with a chair between them
      const span = steps + 1;
      const way = wrap(row, 2) ? -1 : 1;
      const shift = (slideX + row * 0.37) * span * across;
      const from = Math.floor((-reach - shift) / across) - 1;
      const to = Math.ceil((reach - shift) / across) + 1;
      const spots = Array.from({ length: to - from + 1 }, (_, i) => (way > 0 ? from + i : to - i));
      const casts = new Map<number, { parts: readonly Part[]; roll: readonly number[]; color: string }>();
      const lineOf = (k: number) => {
        let line = casts.get(k);
        if (!line) {
          const own = rolls(cellAt(row, k), 8);
          const skin = pick(look.skins, own[0]);
          const coat = distinct(skin, [hueAt(row + 1 + Math.floor(own[1] * colors.length)), ...colors, pale], 90);
          const cast: Cast = { c, look, skin, hair: distinct(skin, [pick(look.hairs, own[2]), ...look.hairs, ink], 60), coat, trousers: distinct(coat, [lerpColor(ink, pale, 0.2), hueAt(row + 2), pale], 80) };
          line = { parts: LINES[wrap((k * 3 + row) * stride + Math.floor(firstLine * LINES.length), LINES.length)](cast), roll: own, color: coat };
          casts.set(k, line);
        }
        return line;
      };

      pen.box(earth, -reach, base, reach * 2, 0.2, 0, 0.014);
      pen.flat(lerpColor(earth, ink, 0.18), -reach, base + 0.13, reach * 2, 0.07);
      const old = night ? lerpColor(earth, pale, 0.3) : lerpColor(earth, pale, 0.5);
      for (const col of spots) {
        const own = rolls(cellAt(row, col + 5000), 4);
        const x = col * across + shift;
        // One small mark for every step, larger towards the end
        if (own[0] < 0.62) pen.at(x + (own[1] - 0.5) * 0.4, base + 0.075, 0.8, (p) => fossil(p, old, Math.floor(own[2] * 4)), (own[3] - 0.5) * 1.2);
      }

      for (const col of spots) {
        const k = Math.floor(col / span);
        const place = way > 0 ? wrap(col, span) : span - 1 - wrap(col, span);
        const x = col * across + shift;
        const { parts, roll, color } = lineOf(k);
        pen.flat(withAlpha(ink, 0.18), x - 0.2, base + 0.012, 0.4, 0.02, 0.01);
        const at = (dx: number, dy: number, draw: (p: Pen) => void, turn = 0, mirror = way < 0) => pen.at(x + dx * way, base - dy, figureSize, draw, turn, mirror);
        if (place === steps) {
          at(0, 0, (p) => chair(p, look, distinct(sky, [color, ...colors, pale], 80), Math.floor(roll[3] * 3)));
          continue;
        }
        const t = place / (steps - 1);
        // Which one has turned around and which one skips a step. Never the first or the last.
        const turned = roll[4] < surprise ? 1 + Math.floor(roll[5] * (steps - 2)) : -1;
        const skipped = roll[6] < surprise ? 2 + Math.floor(roll[7] * (steps - 3)) : -1;
        if (place === skipped) {
          // It jumps, so that nobody stands where it should stand
          const mark = night ? lerpColor(sky, pale, 0.5) : lerpColor(sky, ink, 0.45);
          for (const [dx, dy, r] of [[-0.27, 0.05, 0.02], [-0.2, 0.13, 0.024], [-0.1, 0.18, 0.028]]) pen.disc(mark, x + dx * way, base - dy, r);
          at(0.09, 0.2, (p) => drawStage(p, parts, Math.min(1, t + 0.5 / (steps - 1))), -0.22 * way);
          continue;
        }
        at(0, 0, (p) => drawStage(p, parts, t), 0, place === turned ? way > 0 : way < 0);
      }
    }
    ctx.restore();
  },
};
