import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sackSize', label: 'Sack Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sleeperKinds', label: 'Sleeper Kinds', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';
// ── Tones ─────────

/** The colours a scene is painted with: palette colours near a hue, or steps of the single one */
function huesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, mono: number) => (single ? by(mono) : near(look, hue, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  const brown = single ? by(0.32) : lerpColor(near(look, 24, 0.36), ink, 0.12);
  return {
    white,
    line: lerpColor(ink, tone(20, 0.2, 0.1), 0.25),
    red: tone(4, 0.5, 0.42),
    orange: single ? by(0.66) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5),
    gold: tone(44, 0.7, 0.78),
    green: tone(152, 0.42, 0.36),
    leaf: tone(130, 0.54, 0.54),
    blue: tone(212, 0.4, 0.28),
    sky: lerpColor(tone(205, 0.72, 0.84), white, single ? 0 : 0.2),
    plum: tone(310, 0.42, 0.48),
    rose: tone(352, 0.7, 0.72),
    brown,
    sand: lerpColor(tone(38, 0.8, 0.88), white, single ? 0 : 0.3),
    grey: by(0.56),
    dark: lerpColor(ink, brown, 0.22),
  };
}
type Hues = ReturnType<typeof huesOf>;
// ── Animal heads, radius one ─────────

type Beast = 'rabbit' | 'mouse' | 'fox' | 'dog' | 'bear' | 'cat' | 'frog' | 'mole' | 'pig' | 'hedgehog' | 'bird' | 'poodle';
interface Fur {
  base: string;
  /** Muzzle, cheeks, inner side */
  light: string;
  /** Inside of the ears, nose */
  pink: string;
  line: string;
  white: string;
}
/** Eyes, from small dots to closed arcs */
function beastEyes(pen: Pen, { base, line, white }: Fur, mood: Mood, x: number, y: number, gap: number, size = 0.15) {
  const feature = distinct(base, [line, white], 95);
  for (const s of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh') pen.arc(feature, 0.1, x + s * gap, y + 0.08, size * 1.25, Math.PI * 1.1, Math.PI * 1.9);
    else if (mood === 'sleep') pen.arc(feature, 0.1, x + s * gap, y - 0.06, size * 1.25, Math.PI * 0.1, Math.PI * 0.9);
    else {
      pen.ball(white, x + s * gap, y, size * 1.5, size * 1.65, 0, 0.06);
      pen.disc(line, x + s * gap + 0.04, y + 0.02, size, size * 1.15);
      if (pen.pixel > 9) pen.disc(white, x + s * gap - 0.01, y - 0.05, size * 0.34);
    }
  }
}
/** Looks to us (0) or a little to the right (1). Mirror the pen for the left. */
function beastHead(pen: Pen, kind: Beast, fur: Fur, face: number, mood: Mood = 'smile') {
  const { base, light: pale, pink, line } = fur;
  const s = face * 0.26;
  const mouth = (x: number, y: number, on: string) => {
    const lip = distinct(on, [line, fur.white], 95);
    if (mood === 'open' || mood === 'laugh') {
      pen.ball(line, x, y + 0.12, 0.17, mood === 'laugh' ? 0.2 : 0.16, 0, 0);
      pen.disc(pink, x, y + 0.2, 0.1, 0.07);
    } else pen.curve(lip, 0.08, [[x - 0.24, y + 0.03], [x - 0.12, y + 0.12], [x, y], [x + 0.12, y + 0.12], [x + 0.24, y + 0.03]]);
  };
  if (kind === 'rabbit') {
    for (const [x, tip, turn] of [[-0.42, -0.62, 0], [0.36, 0.5 - s, 1]]) {
      pen.limb(base, [[x, -0.6], [x + (tip - x) * 0.5, -1.5], [tip, -2.15]], [0.22, 0.32, 0.12]);
      pen.limb(pink, [[x, -0.8], [x + (tip - x) * 0.5, -1.5], [tip, -2]], [0.08, 0.15, 0.04 + turn * 0], 0);
    }
    pen.ball(base, 0, 0, 1, 0.94);
    for (const k of [-1, 1]) pen.disc(pale, s + k * 0.24, 0.4, 0.33, 0.28);
    mouth(s, 0.38, pale);
    if (mood !== 'open' && mood !== 'laugh') pen.box(fur.white, s - 0.12, 0.5, 0.24, 0.22, 0.05, 0.05);
    pen.disc(pink, s, 0.24, 0.14, 0.1);
    beastEyes(pen, fur, mood, s, -0.12, 0.44);
  } else if (kind === 'mouse') {
    for (const [x, y] of [[-0.82, -0.72], [0.78 - s * 0.6, -0.76]]) {
      pen.ball(base, x, y, 0.6);
      pen.disc(pink, x, y, 0.38);
    }
    pen.blob(base, [[-0.9, -0.2], [0, -0.9], [0.9, -0.2], [0.62 + s, 0.55], [s * 1.6, 0.9], [-0.62 + s * 0.5, 0.55]]);
    mouth(s * 1.4, 0.55, base);
    pen.ball(pink, s * 1.6, 0.42, 0.17, 0.14, 0, 0.06);
    beastEyes(pen, fur, mood, s, -0.1, 0.38, 0.13);
  } else if (kind === 'fox' || kind === 'cat') {
    for (const k of [-1, 1]) {
      pen.poly(base, [[k * 0.2, -0.7], [k * 0.86 - s * 0.3, -1.5], [k * 1, -0.16]]);
      pen.facet(kind === 'fox' ? line : pink, [k * 0.46, -0.84], [k * 0.82 - s * 0.3, -1.34], [k * 0.84, -0.6]);
    }
    const skull: Dot[] = kind === 'fox' ? [[0, -0.86], [0.7, -0.66], [1.06, 0], [0.6 + s, 0.55], [s * 1.7, 1.05], [-0.6 + s * 0.6, 0.55], [-1.06, 0], [-0.7, -0.66]] : [[0, -0.88], [0.62, -0.76], [1.04, 0], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0], [-0.62, -0.76]];
    pen.blob(base, skull);
    pen.clip((c) => traceSmooth(c, skull), () => {
      if (kind === 'fox') for (const k of [-1, 1]) pen.blob(pale, [[k * 1.2, 0.05], [k * 0.5 + s, 0.16], [s * 1.6, 0.5], [s * 1.6, 1.3], [k * 1.2, 1]], 0);
      else for (const k of [-1, 1]) pen.disc(pale, s + k * 0.2, 0.36, 0.3, 0.25);
    });
    if (kind === 'fox') pen.ball(line, s * 1.7, 0.86, 0.17, 0.13, 0, 0);
    else {
      mouth(s, 0.34, pale);
      pen.disc(pink, s, 0.22, 0.14, 0.1);
    }
    beastEyes(pen, fur, mood, s, -0.06, 0.42, 0.14);
  } else if (kind === 'frog') {
    for (const k of [-1, 1]) pen.ball(base, s + k * 0.52, -0.72, 0.4);
    pen.blob(base, [[0, -0.72], [0.8, -0.5], [1.12, 0.16], [0.7, 0.72], [0, 0.84], [-0.7, 0.72], [-1.12, 0.16], [-0.8, -0.5]]);
    pen.clip((c) => c.ellipse(0, 0.1, 1.1, 0.78, 0, 0, TAU), () => pen.disc(pale, s * 0.6, 0.86, 0.9, 0.5));
    beastEyes(pen, fur, mood, s, -0.74, 0.52, 0.16);
    if (mood === 'open' || mood === 'laugh') pen.ball(line, s, 0.3, 0.36, 0.2, 0, 0);
    else pen.curve(line, 0.09, [[s - 0.66, 0.12], [s - 0.3, 0.32], [s + 0.3, 0.32], [s + 0.66, 0.12]]);
    for (const k of [-1, 1]) pen.disc(pink, s + k * 0.78, 0.28, 0.13, 0.1);
  } else if (kind === 'mole') {
    pen.blob(base, [[0, -0.95], [0.75, -0.7], [1, 0], [0.7 + s, 0.55], [s * 1.8, 0.8], [-0.7, 0.62], [-1, 0], [-0.75, -0.7]]);
    pen.disc(pale, s * 1.5, 0.42, 0.48, 0.34);
    mouth(s * 1.6, 0.6, pale);
    pen.ball(pink, s * 1.8, 0.3, 0.27, 0.22, 0, 0.07);
    for (const k of [-1, 1]) {
      pen.stroke(fur.white, 0.11, (c) => c.arc(s + k * 0.38, -0.2, 0.27, 0, TAU));
      pen.disc(distinct(base, [line, fur.white], 95), s + k * 0.38, -0.18, 0.08);
    }
  } else if (kind === 'pig') {
    for (const k of [-1, 1]) pen.poly(deep(pen.look, base, 0.12), [[k * 0.3, -0.74], [k * 1.06, -1.16], [k * 0.94, -0.3]]);
    pen.ball(base, 0, 0, 1, 0.94);
    pen.ball(pink, s * 1.2, 0.3, 0.42, 0.32, 0, 0.07);
    for (const k of [-1, 1]) pen.disc(line, s * 1.2 + k * 0.15, 0.3, 0.07, 0.11);
    pen.arc(line, 0.08, s * 1.2, 0.5, 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
    beastEyes(pen, fur, mood, s, -0.2, 0.44, 0.13);
  } else if (kind === 'hedgehog') {
    const spikes: Dot[] = Array.from({ length: 26 }, (_, i) => polar(i % 2 ? 1.02 : 1.42, Math.PI * (0.8 + (i / 25) * 1.4), 0, -0.05));
    pen.poly(line, spikes);
    pen.blob(base, [[0, -0.6], [0.7, -0.4], [0.9, 0.15], [0.5 + s, 0.6], [s * 2, 0.72], [-0.5, 0.7], [-0.9, 0.15], [-0.7, -0.4]]);
    mouth(s * 1.3, 0.5, base);
    pen.ball(line, s * 2, 0.4, 0.17, 0.14, 0, 0);
    beastEyes(pen, fur, mood, s, 0, 0.36, 0.12);
  } else if (kind === 'bird') {
    pen.limb(base, [[-0.1, -0.7], [-0.2, -1.2], [-0.5, -1.4]], [0.2, 0.14, 0.05]);
    pen.ball(base, 0, 0, 1);
    pen.disc(pale, s * 1.2, 0.36, 0.6, 0.5);
    beastEyes(pen, fur, mood, s, -0.1, 0.42, 0.14);
    pen.poly(pink, [[s - 0.24, 0.12], [s + 0.24, 0.12], [s * 2.2, 0.56]]);
  } else {
    // Dogs and bears
    const curly = kind === 'poodle';
    if (kind === 'bear') for (const k of [-1, 1]) {
      pen.ball(base, k * 0.74, -0.74, 0.36);
      pen.disc(pale, k * 0.74, -0.72, 0.19);
    }
    pen.ball(base, 0, 0, 1, 0.94);
    if (kind === 'dog') for (const k of [-1, 1]) pen.blob(deep(pen.look, base, 0.42), [[k * 0.5, -0.86], [k * 1.06, -0.76], [k * 1.32, 0.2], [k * 1.04, 0.56], [k * 0.8, -0.1]]);
    if (curly) {
      for (const k of [-1, 1]) for (const [x, y, r] of [[1.02, -0.1, 0.34], [1.12, 0.32, 0.38]]) pen.ball(base, k * x, y, r);
      for (const [x, y, r] of [[-0.5, -0.92, 0.42], [0.5, -0.92, 0.42], [0, -1.16, 0.52]]) pen.ball(base, x, y, r);
    }
    pen.ball(pale, s * 1.1, 0.36, 0.48, 0.38, 0, 0.05);
    mouth(s * 1.1, 0.4, pale);
    pen.ball(line, s * 1.2, 0.18, 0.2, 0.15, 0, 0);
    beastEyes(pen, fur, mood, s, -0.2, 0.4, 0.13);
  }
}
interface Nap {
  /** 0 potato, 1 onion, 2 carrot, 3 turnip, 4 beetroot, 5 garlic, 6 pumpkin, 7 radish */
  kind: number;
  mood: 'sleep' | 'snore' | 'dream' | 'peep';
  cap: string | undefined;
  trim: string;
  moustache: boolean;
}
/** A sleeper about one unit high and wide, with its middle at (0, 0) */
function sleeper(pen: Pen, hues: Hues, n: Nap) {
  const { white, line, orange, gold, red, plum, leaf, green, rose, brown, sand } = hues;
  const { single, ink, pale } = pen.look;
  const by = (k: number) => lerpColor(ink, pale, k);
  const color = single ? by([0.66, 0.9, 0.5, 0.8, 0.3, 0.97, 0.58, 0.42][n.kind]) : [lerpColor(brown, sand, 0.6), lerpColor(orange, gold, 0.55), orange, lerpColor(plum, white, 0.55), lerpColor(red, plum, 0.6), lerpColor(white, rose, 0.12), lerpColor(orange, red, 0.25), lerpColor(red, rose, 0.3)][n.kind];
  const shade = lerpColor(color, line, 0.3);
  const leaves = (count: number, long: number, top: number) => {
    for (let i = 0; i < count; i++) {
      const a = (i - (count - 1) / 2) * 0.42;
      pen.limb(i % 2 ? leaf : green, [[a * 0.1, top + 0.05], [Math.sin(a) * long * 0.6, top - long * 0.55], [Math.sin(a) * long * 1.1, top - long]], [0.045, 0.085, 0.02], 0.045);
    }
  };
  if (n.kind === 0) {
    pen.blob(color, [[-0.44, -0.12], [-0.22, -0.46], [0.16, -0.47], [0.44, -0.2], [0.46, 0.22], [0.2, 0.48], [-0.22, 0.46], [-0.47, 0.2]]);
    for (const [x, y] of [[-0.3, -0.25], [0.3, -0.26], [0.34, 0.24], [-0.28, 0.32]]) pen.disc(shade, x, y, 0.045, 0.028);
    pen.limb(leaf, [[0.12, -0.44], [0.18, -0.6]], [0.035, 0.02], 0.03);
  } else if (n.kind === 1) {
    pen.blob(color, [[0, -0.6], [0.1, -0.44], [0.4, -0.26], [0.48, 0.1], [0.28, 0.44], [0, 0.5], [-0.28, 0.44], [-0.48, 0.1], [-0.4, -0.26], [-0.1, -0.44]]);
    for (const s of [-1, 1]) pen.curve(shade, 0.026, [[s * 0.03, -0.5], [s * 0.36, -0.12], [s * 0.3, 0.38]]);
    for (const dx of [-0.05, 0.04]) pen.line(shade, 0.03, [0, -0.56], [dx * 1.6, -0.72]);
  } else if (n.kind === 2) {
    leaves(5, 0.42, -0.4);
    pen.blob(color, [[-0.32, -0.42], [0, -0.5], [0.32, -0.42], [0.38, -0.1], [0.24, 0.5], [0.0, 0.95], [-0.24, 0.5], [-0.38, -0.1]]);
    for (const [x, y] of [[-0.26, -0.28], [0.27, -0.32], [0.18, 0.32]]) pen.line(shade, 0.03, [x - 0.06, y], [x + 0.06, y]);
  } else if (n.kind === 3) {
    leaves(3, 0.34, -0.38);
    const root: Trace = (c) => traceSmooth(c, [[-0.46, -0.1], [-0.2, -0.44], [0.2, -0.44], [0.46, -0.1], [0.3, 0.3], [0, 0.6], [-0.3, 0.3]]);
    pen.form(lerpColor(color, white, 0.55), root);
    pen.clip(root, () => pen.disc(color, 0, -0.5, 0.62, 0.4));
  } else if (n.kind === 4) {
    leaves(4, 0.4, -0.38);
    pen.ball(color, 0, 0.02, 0.45, 0.44);
    pen.limb(color, [[0, 0.4], [0.04, 0.62]], [0.07, 0.015]);
  } else if (n.kind === 5) {
    pen.blob(color, [[0.02, -0.68], [0.1, -0.42], [0.36, -0.2], [0.46, 0.16], [0.24, 0.44], [0, 0.4], [-0.24, 0.44], [-0.46, 0.16], [-0.36, -0.2], [-0.08, -0.42]]);
    for (const s of [-1, 1]) pen.curve(shade, 0.026, [[s * 0.04, -0.42], [s * 0.26, -0.12], [s * 0.24, 0.4]]);
  } else if (n.kind === 6) {
    pen.box(green, -0.06, -0.62, 0.12, 0.2, 0.04);
    for (const [x, r] of [[-0.3, 0.24], [0.3, 0.24], [-0.14, 0.28], [0.14, 0.28], [0, 0.22]]) pen.ball(color, x, 0.02, r, 0.44, 0, 0.034);
  } else {
    leaves(3, 0.44, -0.36);
    pen.ball(color, 0, 0, 0.42, 0.42);
    pen.limb(white, [[0, 0.36], [0.02, 0.62]], [0.09, 0.015]);
    pen.disc(lerpColor(color, white, 0.5), -0.22, -0.18, 0.07, 0.1, 0.5);
  }
  // Closed eyes and warm cheeks
  const face = distinct(color, [line, white], 95);
  for (const s of [-1, 1]) {
    pen.disc(lerpColor(color, distinct(color, [red, rose, white], 50), 0.45), s * 0.27, 0.12, 0.075, 0.05);
    if (n.mood === 'peep' && s > 0) {
      pen.ball(white, 0.14, -0.02, 0.075, 0.08, 0, 0.024, line);
      pen.disc(line, 0.155, -0.01, 0.036);
    } else pen.arc(face, 0.044, s * 0.15, -0.03, 0.075, n.mood === 'dream' ? Math.PI + 0.15 : 0.15, n.mood === 'dream' ? TAU - 0.15 : Math.PI - 0.15);
  }
  if (n.moustache) for (const s of [-1, 1]) pen.limb(line, [[s * 0.02, 0.13], [s * 0.15, 0.16], [s * 0.28, 0.06]], [0.05, 0.05, 0.012], 0);
  else if (n.mood === 'snore') pen.disc(face, 0, 0.18, 0.07, 0.085);
  else pen.arc(face, 0.036, 0, 0.12, 0.07, 0.25, Math.PI - 0.25);
  if (n.mood === 'snore') pen.ball(withAlpha(white, 0.8), 0.2, 0.16, 0.13, undefined, 0, 0.022, hues.sky);
  if (n.cap) {
    // A sleeping cap with a bobble
    pen.blob(n.cap, [[-0.4, -0.26], [-0.26, -0.56], [0.14, -0.72], [0.5, -0.56], [0.58, -0.3], [0.44, -0.4], [0.38, -0.24], [0, -0.34]]);
    pen.clip((c) => traceSmooth(c, [[-0.4, -0.26], [-0.26, -0.56], [0.14, -0.72], [0.5, -0.56], [0.58, -0.3], [0.44, -0.4], [0.38, -0.24], [0, -0.34]]), () => {
      for (const x of [-0.24, -0.02, 0.2, 0.42]) pen.line(n.trim, 0.075, [x, -0.2], [x + 0.12, -0.8]);
    });
    pen.limb(n.trim, [[-0.4, -0.23], [0, -0.33], [0.4, -0.23]], [0.055]);
    pen.ball(n.trim, 0.58, -0.26, 0.09);
  }
}

// scheme-mode: semantic — bg tints the cellar wall, foregrounds for sacks and sleepers
export const potatoSackNappers: PatternGenerator = {
  name: 'potato-sack-nappers',
  displayName: 'Potato Sack Nappers',
  description:
    'In the cellar the potatoes nap in heaps and one of them snores. An onion has slipped in with a false moustache, two carrots keep watch, and a mouse reads the good night story.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sackSize = getParam(options, paramDefs, 'sackSize');
    const kinds = Math.round(getParam(options, paramDefs, 'sleeperKinds'));
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const hues = huesOf(look);
    const { white, line, red, gold, green, blue, sand, brown, grey, rose, dark } = hues;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36 * sackSize, 70);
    const [slideX, slideY, firstSack, firstNap, firstGuest] = rolls(forkRand(rand), 5);
    const sackAt = forkPlaces(rand);
    const napAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.98, 0.94];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const cellar = single ? lerpColor(ink, pale, 0.1) : lerpColor(lerpColor(dark, blue, 0.3), bg, 0.08);
    pen.flat(cellar, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cloths = single ? [0.84, 0.7, 0.92].map((k) => lerpColor(ink, pale, k)) : [lerpColor(sand, brown, 0.22), lerpColor(sand, white, 0.1), lerpColor(brown, sand, 0.42), lerpColor(sand, gold, 0.3)];
    const bright = single ? [0.2, 0.4].map((k) => lerpColor(ink, pale, k)) : [red, blue, green, red];

    const caps = single ? bright : [blue, green, hues.plum];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.4 < halfY; row++) {
      const base = row * down + offY + 0.62;
      if (base < -halfY - 0.1) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const cols = Array.from({ length: Math.ceil((halfX * 2) / across) + 4 }, (_, i) => from + i);
      // First everybody in the sacks, then the sacks in front of them
      for (const col of cols) {
        const x = shift + col * across;
        pen.form(lerpColor(cellar, line, 0.4), (c) => c.ellipse(x, base - 0.62, 0.39, 0.13, 0, 0, TAU), 0);
        const own = rolls(sackAt(row, col), 6);
        const nap = (k: number, dx: number, dy: number, size: number, turn: number) => {
          const mine = rolls(napAt(row, col, k), 4);
          const kind = Math.min(kinds - 1, wrap(col * 5 + row * 3 + k * 3 + Math.floor(firstNap * 8), kinds));
          const capColor = caps[wrap(col + k + row, caps.length)];
          pen.at(x + dx, base + dy, size, (p) => sleeper(p, hues, {
            kind,
            mood: pick(['sleep', 'snore', 'dream', 'sleep', 'peep'] as const, mine[0]),
            cap: mine[1] < 0.24 && kind !== 2 ? capColor : undefined,
            trim: distinct(capColor, [gold, line, white], 90),
            moustache: kind === 1 && mine[2] < 0.75,
          }), turn + (mine[3] - 0.5) * 0.3, false, 0.04);
        };
        nap(0, -0.2, -0.88, 0.32, -0.2);
        nap(1, 0.2, -0.9, 0.32, 0.22);
        nap(2, 0.0, -0.98, 0.3, 0.05);
        nap(3, -0.26, -0.7, 0.35, -0.3);
        nap(4, 0.26, -0.71, 0.35, 0.3);
        nap(5, 0.0, -0.74, 0.38, (own[5] - 0.5) * 0.3);
      }
      for (const col of cols) {
        const x = shift + col * across;
        const own = rolls(sackAt(row, col), 6);
        const cloth = cloths[wrap(col + row * 2 + Math.floor(firstSack * 4), cloths.length)];
        const stripe = distinct(cloth, [bright[wrap(col * 2 + row + Math.floor(firstSack * 4), bright.length)], ...bright, ink], 80);
        const design = wrap(col * 3 + row * 2 + Math.floor(firstSack * 6), 6);
        pen.at(x, base, 1, (p) => {
          const sack: Trace = (c) => {
            c.moveTo(-0.4, -0.62);
            c.bezierCurveTo(-0.42, -0.48, -0.53, -0.4, -0.52, -0.18);
            c.bezierCurveTo(-0.51, 0.04, -0.44, 0.1, 0, 0.09);
            c.bezierCurveTo(0.44, 0.1, 0.51, 0.04, 0.52, -0.18);
            c.bezierCurveTo(0.53, -0.4, 0.42, -0.48, 0.4, -0.62);
            c.quadraticCurveTo(0, -0.46, -0.4, -0.62);
            c.closePath();
          };
          p.form(cloth, sack, 0.026, line);
          p.clip(sack, () => {
            // Coarse threads
            const thread = lerpColor(cloth, line, 0.14);
            if (p.pixel > 60) {
              for (let i = -9; i <= 9; i++) p.line(thread, 0.01, [i * 0.057, -0.64], [i * 0.062, 0.1]);
              for (let i = 0; i < 12; i++) p.line(thread, 0.01, [-0.54, -0.6 + i * 0.06], [0.54, -0.6 + i * 0.06]);
            }
            if (design === 0) for (const dx of [-0.25, 0, 0.25]) p.stroke(stripe, dx ? 0.06 : 0.12, (c) => {
              c.moveTo(dx * 0.9, -0.64);
              c.quadraticCurveTo(dx * 1.6, -0.2, dx * 1.05, 0.1);
            });
            else if (design === 1) for (const [y, w] of [[-0.36, 0.05], [-0.24, 0.11], [-0.12, 0.05]]) p.curve(stripe, w, [[-0.56, y - 0.05], [0, y + 0.06], [0.56, y - 0.05]]);
            else if (design === 2) p.stroke(stripe, 0.07, (c) => {
              for (const y of [-0.38, -0.2]) for (let i = 0; i <= 10; i++) {
                const point: Dot = [-0.55 + i * 0.11, y + (i % 2 ? 0.055 : -0.055)];
                if (i) c.lineTo(...point);
                else c.moveTo(...point);
              }
            });
            else if (design === 3) {
              p.ball(stripe, 0, -0.24, 0.24, 0.22, 0, 0);
              p.ball(cloth, 0, -0.24, 0.17, 0.155, 0, 0);
              p.at(0, -0.23, 0.2, (q) => q.blob(stripe, [[-0.5, 0], [-0.25, -0.4], [0.2, -0.42], [0.5, -0.1], [0.35, 0.35], [-0.25, 0.4]], 0));
            } else if (design === 4) for (let i = 0; i < 3; i++) for (let k = -3; k <= 3; k++) p.poly(stripe, [[k * 0.18 - 0.07 + (i % 2) * 0.09, -0.36 + i * 0.15], [k * 0.18 + (i % 2) * 0.09, -0.44 + i * 0.15], [k * 0.18 + 0.07 + (i % 2) * 0.09, -0.36 + i * 0.15], [k * 0.18 + (i % 2) * 0.09, -0.28 + i * 0.15]], 0);
            else {
              for (const dx of [-0.16, 0.16]) p.line(stripe, 0.055, [dx, -0.64], [dx * 1.2, 0.1]);
              for (const y of [-0.34, -0.12]) p.line(stripe, 0.055, [-0.56, y], [0.56, y]);
            }
            p.disc(withAlpha(line, 0.16), 0, 0.12, 0.6, 0.12);
            if (own[0] < 0.3) {
              const patch = distinct(cloth, [gold, bright[wrap(col + 1, bright.length)], white], 60);
              p.box(patch, 0.18, -0.14, 0.15, 0.14, 0.01, 0.014, line);
              for (const [a, b] of [[0.18, -0.09], [0.18, -0.03], [0.33, -0.09], [0.33, -0.03]]) p.line(line, 0.012, [a - 0.02, b], [a + 0.02, b]);
            }
          });
          // The rolled rim
          p.stroke(line, 0.125, (c) => {
            c.moveTo(-0.39, -0.62);
            c.quadraticCurveTo(0, -0.46, 0.39, -0.62);
          });
          p.stroke(lerpColor(cloth, white, 0.35), 0.092, (c) => {
            c.moveTo(-0.39, -0.62);
            c.quadraticCurveTo(0, -0.46, 0.39, -0.62);
          });
          if (p.pixel > 50) for (let i = 0; i < 9; i++) p.line(lerpColor(cloth, line, 0.3), 0.012, [-0.36 + i * 0.09, -0.62 + 0.076 * (1 - ((i - 4) / 4) ** 2)], [-0.34 + i * 0.09, -0.56 + 0.076 * (1 - ((i - 4) / 4) ** 2)]);
        });
      }
      for (const col of cols) {
        // Guests stand in front of a sack, between two of the next row
        const x = shift + col * across;
        const own = rolls(sackAt(row, col, 1), 3);
        if (own[0] >= visitors) continue;
        const guest = wrap(col + row * 2 + Math.floor(firstGuest * 3), 3);
        pen.at(x, base + 0.13, 1.2, (p) => {
          if (guest === 0) {
            // The mouse with the good night story
            const fur: Fur = { base: lerpColor(grey, white, 0.35), light: white, pink: rose, line, white };
            p.curve(rose, 0.02, [[0.08, -0.04], [0.2, -0.02], [0.24, -0.14]]);
            p.blob(fur.base, [[-0.09, 0], [-0.1, -0.14], [0, -0.22], [0.1, -0.14], [0.09, 0]]);
            p.at(0, -0.29, 0.1, (h) => beastHead(h, 'mouse', fur, 0, 'smile'), 0, false, 0.14);
            p.poly(bright[0], [[-0.14, -0.17], [0, -0.13], [0.14, -0.17], [0.14, -0.05], [0, -0.01], [-0.14, -0.05]], 0.016);
            for (const s of [-1, 1]) {
              p.poly(white, [[0, -0.135], [s * 0.125, -0.17], [s * 0.125, -0.065], [0, -0.03]], 0.01);
              for (const y of [-0.12, -0.095, -0.07]) p.line(grey, 0.008, [s * 0.025, y], [s * 0.1, y - 0.02]);
            }
          } else if (guest === 1) {
            // Two carrots keep watch, one lantern for both
            for (const s of [-1, 1]) p.at(s * 0.09, -0.24, 0.24, (q) => sleeper(q, hues, { kind: 2, mood: s < 0 ? 'peep' : 'sleep', cap: undefined, trim: white, moustache: false }), s * 0.08, false, 0.05);
            p.disc(withAlpha(gold, 0.4), 0, -0.08, 0.13);
            p.arc(line, 0.014, 0, -0.14, 0.04, Math.PI, TAU);
            p.box(gold, -0.045, -0.14, 0.09, 0.12, 0.02, 0.018, line);
            p.disc(white, 0, -0.08, 0.02, 0.034);
          } else {
            // A candle in a bottle
            p.disc(withAlpha(gold, 0.3), 0, -0.42, 0.14);
            p.blob(green, [[-0.07, 0], [-0.075, -0.13], [-0.03, -0.2], [-0.025, -0.28], [0.025, -0.28], [0.03, -0.2], [0.075, -0.13], [0.07, 0]]);
            p.box(white, -0.022, -0.38, 0.044, 0.11, 0.008);
            p.limb(gold, [[0, -0.41], [0.005, -0.47]], [0.022, 0.004], 0.01);
          }
        });
      }
    }
    ctx.restore();
  },
};
