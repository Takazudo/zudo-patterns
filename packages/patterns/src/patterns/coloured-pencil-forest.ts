import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pencilSize', label: 'Pencil Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pencilTones', label: 'Pencil Tones', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'animals', label: 'Animals', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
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

// ── People, one unit tall, standing on y = 0 ─────────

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

// ── Small animals ─────────

interface Pelt extends Fur {
  mark: string;
  kind: 'plain' | 'spots' | 'stripes' | 'socks';
}
/** Four legs on y = 0, looks to the right, about one unit long */
function fourLegs(pen: Pen, head: Beast, pelt: Pelt, gait: 'stand' | 'run' | 'leap' | 'sit' | 'lie', mood: Mood = 'smile') {
  const { look } = pen;
  const { base, mark, kind } = pelt;
  const far = deep(look, base, 0.2);
  const bushy = head === 'fox';
  const tail = (points: readonly Dot[]) => {
    pen.limb(base, points, bushy ? [0.05, 0.12, 0.1, 0.02] : [0.045, 0.04, 0.035, 0.025]);
    if (bushy) pen.limb(pelt.white, points.slice(-2), [0.075, 0.02], 0);
  };
  const paw = kind === 'socks' || bushy ? mark : base;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, [0.075, 0.05, 0.042]);
    pen.limb(color === far ? deep(look, paw, 0.2) : paw, points.slice(-2).map((point, i) => (i ? point : between(point, points[points.length - 1], 0.45))), [0.045, 0.045]);
  };
  const face = (x: number, y: number, turn = 0) => pen.at(x, y, 0.21, (p) => beastHead(p, head, pelt, 1, mood), turn, false, pen.rim / 0.21);
  const body = (points: readonly Dot[]) => {
    pen.blob(base, points);
    pen.clip((c) => traceSmooth(c, points), () => {
      if (kind === 'spots') for (const [x, y, r] of [[-0.24, -0.5, 0.12], [0.08, -0.44, 0.09], [0.24, -0.56, 0.07]]) pen.disc(mark, x, y, r, r * 0.86);
      if (kind === 'stripes') for (let i = 0; i < 5; i++) pen.limb(mark, [[-0.3 + i * 0.14, -0.75], [-0.27 + i * 0.14, -0.42]], [0.03, 0.008], 0);
      if (kind === 'socks' || bushy) pen.disc(pelt.light, 0.36, -0.34, 0.16, 0.2);
    });
  };
  if (gait === 'sit') {
    tail([[-0.2, -0.08], [-0.42, -0.06], [-0.5, -0.24], [-0.42, -0.4]]);
    leg(far, [[0.12, -0.34], [0.16, -0.16], [0.16, -0.03]]);
    body([[0.02, -0.64], [0.2, -0.56], [0.2, -0.3], [0.08, -0.04], [-0.2, 0], [-0.3, -0.16], [-0.18, -0.4]]);
    leg(base, [[0.1, -0.36], [0.1, -0.16], [0.12, -0.03]]);
    pen.limb(base, [[-0.12, -0.12], [0.02, -0.03]], [0.1, 0.045]);
    face(0.12, -0.74);
    return;
  }
  if (gait === 'lie') {
    tail([[-0.36, -0.1], [-0.52, -0.04], [-0.62, -0.06], [-0.7, -0.1]]);
    body([[-0.36, -0.22], [0, -0.26], [0.32, -0.26], [0.4, -0.1], [0.3, 0], [-0.34, 0], [-0.44, -0.1]]);
    for (const x of [0.3, 0.42]) pen.limb(paw, [[x - 0.12, -0.05], [x + 0.08, -0.03]], [0.05, 0.045]);
    face(0.38, -0.27, 0.08);
    return;
  }
  const up = gait === 'leap' ? -0.1 : 0;
  tail(gait === 'stand' ? [[-0.38, -0.5], [-0.54, -0.56], [-0.6, -0.74], [-0.56, -0.86]] : [[-0.38, -0.52 + up], [-0.58, -0.6 + up], [-0.76, -0.56 + up], [-0.9, -0.62 + up]]);
  const [hind, fore]: readonly [readonly Dot[], readonly Dot[]] = gait === 'stand' ? [[[-0.28, -0.4], [-0.34, -0.2], [-0.28, -0.03]], [[0.26, -0.38], [0.28, -0.2], [0.27, -0.03]]] : gait === 'run' ? [[[-0.28, -0.42], [-0.42, -0.24], [-0.6, -0.12]], [[0.26, -0.4], [0.42, -0.26], [0.58, -0.12]]] : [[[-0.28, -0.5], [-0.46, -0.38], [-0.66, -0.3]], [[0.26, -0.5], [0.4, -0.44], [0.62, -0.42]]];
  const other = (points: readonly Dot[], dx: number): Dot[] => points.map(([x, y], i) => [x + dx * (i / 2), y]);
  leg(far, other(hind, gait === 'run' ? 0.32 : 0.12));
  leg(far, other(fore, gait === 'run' ? -0.3 : -0.12));
  body([[-0.38, -0.56 + up], [0, -0.58 + up], [0.34, -0.66 + up], [0.44, -0.5 + up], [0.3, -0.32 + up], [0, -0.32 + up], [-0.32, -0.3 + up], [-0.44, -0.42 + up]]);
  leg(base, hind);
  leg(base, fore);
  face(0.48, -0.76 + up);
}
function smallBird(pen: Pen, body: string, wing: string, beak: string, line: string, white: string, pecks = false) {
  for (const x of [-0.04, 0.1]) pen.line(line, 0.05, [x, -0.2], [x, 0], [x + 0.1, 0]);
  pen.poly(wing, [[-0.26, -0.42], [-0.66, -0.36], [-0.62, -0.24], [-0.2, -0.24]]);
  const head: Dot = pecks ? [0.42, -0.24] : [0.26, -0.68];
  pen.limb(body, [[0.14, -0.4], head], [0.16, 0.13]);
  pen.blob(body, [[-0.34, -0.42], [0, -0.58], [0.3, -0.5], [0.3, -0.26], [0.04, -0.14], [-0.26, -0.24]]);
  pen.blob(wing, [[-0.3, -0.42], [0, -0.48], [0.14, -0.36], [-0.04, -0.24], [-0.3, -0.28]]);
  pen.poly(beak, pecks ? [[0.48, -0.16], [0.56, -0.04], [0.38, -0.14]] : [[0.37, -0.72], [0.54, -0.66], [0.37, -0.62]]);
  pen.disc(white, head[0] + 0.04, head[1] - 0.03, 0.045);
  pen.disc(line, head[0] + 0.05, head[1] - 0.03, 0.026);
}
/** The places of a row that can show: a thing at `i * step + shift` reaches `before` to the one side and `after` to the other */
function places(half: number, step: number, shift: number, before = step, after = before): number[] {
  const first = Math.ceil((-half - after - shift) / step);
  const count = Math.floor((half + before - shift) / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => first + i);
}
/** The entry at an index that can be negative or too large */
const ring = <T,>(list: readonly T[], index: number): T => list[wrap(Math.floor(index), list.length)];

// ── Trunks ─────────

interface Trunk {
  color: string;
  wood: string;
  /** 0 two bands, 1 plain with a stripe, 2 dots, 3 chevrons, 4 a metal ring */
  design: number;
  band: string;
}
/** A pencil that stands in the ground at y = 0, with its point at -tall */
function pencil(pen: Pen, { line, white, grey }: Hues, { color, wood, design, band }: Trunk, wide: number, tall: number) {
  const w = wide / 2;
  const neck = -tall + wide * 1.5;
  const tip = wide * 0.5;
  // Wood, cut in arcs
  pen.poly(wood, [[-w, neck], [0, -tall], [w, neck]]);
  pen.poly(color, [[(-w * tip) / (wide * 1.5), -tall + tip], [0, -tall], [(w * tip) / (wide * 1.5), -tall + tip]]);
  pen.form(color, (c) => {
    c.moveTo(-w, 0);
    c.lineTo(-w, neck);
    for (const k of [-1, 0, 1]) c.quadraticCurveTo((k * wide) / 3, neck - wide * 0.24, ((k + 0.5) * wide) / 3, neck);
    c.lineTo(w, 0);
    c.closePath();
  });
  // Three faces of the six
  pen.flat(lerpColor(color, white, 0.24), -w + wide * 0.04, neck + 0.03, wide * 0.25, -neck - 0.03);
  pen.flat(lerpColor(color, line, 0.2), w - wide * 0.3, neck + 0.03, wide * 0.27, -neck - 0.03);
  for (const x of [-wide / 6, wide / 6]) pen.line(lerpColor(color, line, 0.45), 0.012, [x, neck], [x, 0]);
  const at = neck * 0.55;
  if (design === 0) for (const y of [0, 0.11]) pen.flat(band, -w, at + y, wide, 0.06);
  else if (design === 1) pen.flat(band, -w, at - 0.1, wide, 0.3);
  else if (design === 2) for (let i = 0; i < 4; i++) pen.disc(band, (i % 2 ? 0.12 : -0.12) * wide, at + i * 0.12 - 0.15, wide * 0.13);
  else if (design === 3) for (const y of [0, 0.12, 0.24]) pen.line(band, 0.05, [-w, at + y], [0, at + y - 0.08], [w, at + y]);
  else {
    pen.flat(grey, -w, at, wide, 0.16);
    for (const y of [0.03, 0.08, 0.13]) pen.flat(lerpColor(grey, white, 0.5), -w, at + y, wide, 0.018);
  }
}
/** A shaving, rolled into a flower on a stem; feet at y = 0 */
function shaving(pen: Pen, wood: string, color: string, stem: string, line: string, tall: number) {
  pen.curve(stem, 0.024, [[0, 0], [0.03, -tall * 0.5], [0, -tall]]);
  pen.limb(stem, [[0.02, -tall * 0.3], [0.11, -tall * 0.55], [0.17, -tall * 0.5]], [0.008, 0.028, 0.006], 0);
  pen.at(0, -tall, 1, (p) => {
    // A fan with a zigzag edge
    const n = 14;
    const edge = Array.from({ length: n + 1 }, (_, i) => polar(i % 2 ? 0.2 : 0.165, -2.9 + (i / n) * 5.4));
    p.poly(color, [[0.02, 0.01], ...edge]);
    p.poly(wood, [[0.02, 0.01], ...edge.map(([x, y]): Dot => [x * 0.78, y * 0.78])], 0);
    for (let i = 1; i < n; i += 2) p.line(lerpColor(wood, line, 0.3), 0.01, between([0, 0], edge[i], 0.2), between([0, 0], edge[i], 0.74));
    p.ball(lerpColor(wood, line, 0.45), 0.01, 0, 0.034, 0.034, 0, 0.008);
  });
}
/** Hatching: lines of one crayon in one direction, as somebody in a hurry would */
function hatch(pen: Pen, color: string, spots: readonly Dot[], long: number, lean: number, width: number) {
  pen.stroke(color, width, (c) => {
    for (const [x, y] of spots) {
      c.moveTo(x - lean * long, y + long / 2);
      c.lineTo(x + lean * long, y - long / 2);
    }
  });
}

// scheme-mode: semantic — bg tints the paper, foregrounds for pencils, leaves and animals
export const colouredPencilForest: PatternGenerator = {
  name: 'coloured-pencil-forest',
  displayName: 'Coloured Pencil Forest',
  description:
    'The forest is sharpened every spring. A woodpecker works as the sharpener, the shavings are flowers, a deer has been coloured only to the knee, and a red one is always the first to be short.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pencilSize = getParam(options, paramDefs, 'pencilSize');
    const pencilTones = Math.round(getParam(options, paramDefs, 'pencilTones'));
    const animals = getParam(options, paramDefs, 'animals');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, rose, brown, sand, grey } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 80);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.36, 1.84];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const paper = single ? by(night ? 0.12 : 0.95) : night ? lerpColor(ink, blue, 0.18) : lerpColor(pale, white, 0.6);
    const pencilLine = lerpColor(paper, night ? pale : ink, 0.2);
    const wood = single ? by(0.86) : lerpColor(sand, orange, 0.16);
    const woods = distinct(paper, [wood, lerpColor(wood, brown, 0.35)], 30);
    const tones = single
      ? [by(0.3), by(0.6), by(0.45), by(0.76), by(0.2), by(0.52)]
      : [red, green, gold, blue, orange, plum, leaf, lerpColor(blue, sky, 0.5), rose, lerpColor(red, ink, 0.35), lerpColor(green, blue, 0.45), lerpColor(gold, orange, 0.5)];
    const toneAt = (index: number) => ring(tones, wrap(index, Math.min(pencilTones, 12)) + (pencilTones < 12 ? Math.floor(first[2] * (13 - pencilTones)) : 0));

    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const wide = 0.24 * pencilSize;
    for (const row of places(halfY, down, offY, 2.2, 0.35)) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = places(halfX, across, shift, 1.4, 1.5);
      // The thin ones behind are only sketched
      for (const i of places(halfX, 0.295, shift, 0.3)) {
        const [a, b] = rolls(extraAt(row, i, 1), 2);
        if (wrap(i, 2) === 0) continue;
        const [x, tall] = [shift + (i + a * 0.4) * 0.295, 1.15 + b * 0.4];
        pen.line(pencilLine, 0.016, [x - 0.06, y - 0.2], [x - 0.06, y - tall + 0.17], [x, y - tall], [x + 0.06, y - tall + 0.17], [x + 0.06, y - 0.2]);
        pen.line(pencilLine, 0.012, [x - 0.06, y - tall + 0.17], [x + 0.06, y - tall + 0.17]);
      }
      // Grass, hatched
      const ground = single ? by(night ? 0.45 : 0.66) : lerpColor(leaf, paper, 0.12);
      const deepGround = single ? by(night ? 0.34 : 0.5) : lerpColor(green, paper, 0.1);
      const blades = places(halfX, 0.075, shift, 0.2);
      const wave = (x: number) => Math.sin(x * 2.1 + row) * 0.045;
      hatch(pen, ground, blades.map((i): Dot => [shift + i * 0.075, y - 0.02 + wave(shift + i * 0.075)]), 0.34, 0.24, 0.04);
      hatch(pen, deepGround, blades.filter((i) => wrap(i, 9) < 5).map((i): Dot => [shift + i * 0.075, y + 0.08 + wave(shift + i * 0.075)]), 0.2, 0.24, 0.036);

      const step = across / 5;
      for (const col of cols) for (let k = 0; k < 5; k++) {
        const own = rolls(cellAt(row, col * 5 + k), 6);
        const index = col * 5 + k;
        const place = index * 5 + row * 7 + Math.floor(first[3] * 12);
        // One is red and has been used most
        const short = k === 4;
        const x = shift + col * across + (k - 2) * step + (own[0] - 0.5) * 0.05;
        const tall = short ? 0.62 + own[1] * 0.08 : 1.22 + own[1] * 0.42;
        const color = distinct(paper, [short ? red : toneAt(place), night ? pale : ink], 50);
        // Leaves are what the crayon left in the air
        if (!short) {
          const leafTone = distinct(paper, [toneAt(place + 3), color], 50);
          const turn = own[2] < 0.5 ? -1 : 1;
          for (const [side, up] of [[-1, 0.1], [1, 0.3], [-1, 0.48]] as const) {
            const [lx, ly] = [x + side * turn * (wide / 2 + 0.05), y - tall + wide * 1.5 + up];
            hatch(pen, leafTone, Array.from({ length: 5 }, (_, i): Dot => [lx + side * turn * i * 0.034, ly + Math.abs(i - 2) * 0.012]), 0.17 - Math.abs(own[3] - 0.5) * 0.04, 0.3, 0.026);
          }
        }
        pen.at(x, y + 0.06 + (k % 2) * 0.03, 1, (p) => pencil(p, hues, { color, wood: woods, design: short ? 0 : wrap(index * 2 + row + Math.floor(first[5] * 5), 5), band: distinct(color, [ring([woods, gold, line], index + row), woods, line], 90) }, wide * (0.92 + own[4] * 0.16), tall), (own[5] - 0.5) * 0.03);
      }
      for (const col of cols) {
        const own = rolls(cellAt(row, col, 1), 6);
        const x = shift + col * across;
        // Flowers fell from the sharpener
        for (const [k, dx] of [-1.06, -0.62, -0.18, 0.26, 0.7, 1.0].entries()) {
          const [a, b] = rolls(extraAt(row, col * 6 + k, 2), 2);
          const petal = distinct(paper, [toneAt(col * 6 + k * 5 + row), red], 60);
          pen.at(x + dx + (a - 0.5) * 0.12, y + 0.13, 0.78 + b * 0.3, (p) => shaving(p, woods, petal, deepGround, line, 0.17 + b * 0.09), (a - 0.5) * 0.3, b < 0.5);
        }
        // The woodpecker sharpens the third pencil
        const kind = wrap(col + row + Math.floor(first[4] * 3), 3);
        const pecks = rolls(extraAt(row, col, 7), 2);
        if (pecks[0] < animals) pen.at(x - 0.47 + 0.0 + wide * 0.42 + 0.16, y - 0.84 - pecks[1] * 0.1, 1, (p) => {
          const coat = distinct(paper, [night ? white : line, white], 80);
          p.limb(coat, [[0.05, 0.12], [0.08, 0.3]], [0.05, 0.025]);
          p.blob(coat, [[-0.02, -0.16], [0.1, -0.12], [0.13, 0.06], [0.05, 0.19], [-0.06, 0.1], [-0.07, -0.06]]);
          for (const t of [-0.03, 0.03, 0.09]) p.line(distinct(coat, [white, line], 80), 0.022, [0.02, t], [0.11, t - 0.02]);
          p.ball(coat, -0.02, -0.2, 0.085);
          p.ball(white, -0.05, -0.17, 0.05, 0.045, 0, 0);
          p.poly(red, [[-0.08, -0.26], [0.02, -0.36], [0.05, -0.31], [0.13, -0.28], [0.06, -0.2]]);
          p.poly(gold, [[-0.09, -0.225], [-0.21, -0.18], [-0.09, -0.16]]);
          p.ball(white, -0.035, -0.215, 0.028, 0.03, 0, 0.007);
          p.disc(line, -0.042, -0.213, 0.014);
          // Curls fly
          for (const [cx, cy, turn] of [[-0.25, -0.04, 0.2], [-0.13, 0.13, 1.4], [-0.3, 0.13, -0.7]]) p.at(cx, cy, 1, (q) => {
            q.poly(red, [[-0.06, 0.02], [-0.03, -0.045], [0.02, -0.03], [0.06, -0.05], [0.065, 0.02], [0.02, 0.0]], 0.009);
            q.poly(woods, [[-0.045, 0.02], [-0.02, -0.022], [0.02, -0.01], [0.05, -0.025], [0.055, 0.025], [0.02, 0.03]], 0);
          }, turn);
        });
        /** Drawn twice: as an outline on the paper, and in colour as far as somebody got */
        const half = (dx: number, dy: number, size: number, tone: string, reach: (c: Ctx) => void, draw: (p: Pen, base: string, light: string, edge: string) => void, mirror = false) => pen.at(x + dx, y + dy, size, (p) => {
          const blank = night ? lerpColor(paper, pale, 0.16) : lerpColor(paper, white, 0.6);
          draw(p, blank, blank, night ? pale : line);
          p.clip(reach, () => draw(p, tone, lerpColor(tone, white, 0.65), line));
        }, 0, mirror);
        const beast = (head: Beast, gait: 'stand' | 'run' | 'leap' | 'sit' | 'lie', mark: Pelt['kind'], mood: Mood) => (p: Pen, base: string, pelt: string, edge: string) => {
          p.ctx.save();
          fourLegs(p, head, { base, light: pelt, pink: base === pelt ? pelt : rose, line: edge, white: base === pelt ? pelt : white, mark: base === pelt ? pelt : distinct(base, [brown, white], 60), kind: mark }, gait, mood);
          p.ctx.restore();
        };
        const furs = single ? [by(0.55), by(0.4), by(0.7)] : [orange, lerpColor(brown, orange, 0.45), lerpColor(sand, orange, 0.5), lerpColor(grey, blue, 0.2)];
        const furOf = (index: number) => distinct(paper, [ring(furs, index + first[5] * 4), brown], 60);
        const seen = (k: number) => rolls(extraAt(row, col, 10 + k), 1)[0] < animals;
        if (kind === 0) {
          // The deer, down to the knee
          if (seen(0)) half(0.16, 0.12, 0.98, furOf(col), (c) => c.rect(-1, -2, 2, 1.77), (p, base, pelt, edge) => {
            for (const [lx, far] of [[-0.2, 1], [0.24, 1], [-0.32, 0], [0.14, 0]]) {
              const tone = far ? lerpColor(base, edge, 0.16) : base;
              p.limb(tone, [[lx, -0.46], [lx + 0.02, -0.24], [lx, 0]], [0.062, 0.034, 0.03], p.rim, edge);
            }
            p.limb(base, [[-0.3, -0.56], [0, -0.53], [0.2, -0.6]], [0.14, 0.125, 0.135], p.rim, edge);
            p.limb(base, [[0.2, -0.64], [0.32, -0.84], [0.35, -0.98]], [0.11, 0.075, 0.07], p.rim, edge);
            for (const s of [-1, 1]) {
              p.curve(edge, 0.05, [[0.36 + s * 0.04, -1.06], [0.36 + s * 0.15, -1.2], [0.36 + s * 0.13, -1.36]]);
              p.curve(base === pelt ? pelt : sand, 0.026, [[0.36 + s * 0.04, -1.06], [0.36 + s * 0.15, -1.2], [0.36 + s * 0.13, -1.36]]);
              p.line(edge, 0.036, [0.36 + s * 0.14, -1.15], [0.36 + s * 0.24, -1.23]);
              p.ball(base, 0.36 + s * 0.13, -1.02, 0.07, 0.034, s * -0.35, p.rim, edge);
            }
            p.blob(base, [[0.27, -1.06], [0.42, -1.06], [0.5, -0.94], [0.52, -0.87], [0.42, -0.85], [0.28, -0.92]], p.rim, edge);
            p.disc(edge, 0.5, -0.9, 0.03, 0.025);
            p.disc(edge, 0.39, -0.99, 0.02, 0.024);
            p.arc(edge, 0.013, 0.43, -0.9, 0.035, 0.3, Math.PI - 0.4);
            for (const [sx, sy] of [[-0.3, -0.63], [-0.16, -0.6], [-0.02, -0.62], [-0.22, -0.51], [-0.06, -0.5]]) p.disc(pelt, sx, sy, 0.026);
          }, own[2] < 0.5);
          if (seen(1)) half(-0.84, 0.14, 0.52, furOf(col + 2), (c) => c.rect(-0.02, -2, 2, 3), beast('rabbit', 'sit', 'plain', 'smile'));
        } else if (kind === 1) {
          if (seen(0)) half(0.2, 0.14, 0.66, furOf(0), (c) => c.rect(-0.14, -2, 2, 3), beast('fox', 'stand', 'socks', 'smile'), own[2] < 0.5);
          if (seen(1)) half(-0.8, 0.15, 0.62, furOf(1), (c) => c.rect(-1, -0.52, 3, 1), beast('bear', 'sit', 'plain', 'smile'), true);
        } else {
          if (seen(0)) half(0.22, 0.14, 0.6, furOf(2), (c) => c.rect(-2, -2, 2.05, 3), beast('cat', 'stand', 'stripes', 'smile'), own[2] < 0.5);
          if (seen(1)) half(-0.8, 0.14, 0.56, furOf(3), (c) => c.rect(-2, -0.44, 3, 1), beast('mouse', 'sit', 'plain', 'shut'));
        }
        // On the short red one somebody has moved in
        if (seen(2)) {
          const top = distinct(paper, [ring([gold, sky, white], col), blue], 60);
          pen.at(x + step * 2 - 0.02, y - 0.55, 0.36, (p) => smallBird(p, top, lerpColor(top, line, 0.25), orange, line, white));
        }
      }
    }
    ctx.restore();
  },
};
