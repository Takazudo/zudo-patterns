import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'handSize', label: 'Hand Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'puppetKinds', label: 'Puppet Kinds', min: 6, max: 24, step: 1, defaultValue: 24 },
  { type: 'slider', key: 'speeches', label: 'Speeches', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

/** The places of a row that can show: a thing at `i * step + shift` reaches `before` to the one side and `after` to the other */
function places(half: number, step: number, shift: number, before = step, after = before): number[] {
  const first = Math.ceil((-half - after - shift) / step);
  const count = Math.floor((half + before - shift) / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => first + i);
}
/** The entry at an index that can be negative or too large */
const ring = <T,>(list: readonly T[], index: number): T => list[wrap(Math.floor(index), list.length)];

// ── Heads of felt, radius one ─────────

interface Felt {
  hues: Hues;
  base: string;
  mark: string;
  mood: Mood;
}
const dots = (pen: Pen, { line }: Hues, y = -0.05, gap = 0.36, r = 0.13) => {
  for (const s of [-1, 1]) pen.disc(line, s * gap, y, r, r * 1.15);
};
const grin = (pen: Pen, { line }: Hues, y = 0.3, wide = 0.28) => pen.arc(line, 0.1, 0, y, wide, 0.25, Math.PI - 0.25);

const beast = (kind: Beast) => (pen: Pen, { hues, base, mood }: Felt) => {
  const { line, white, rose } = hues;
  beastHead(pen, kind, { base, light: lerpColor(base, white, 0.62), pink: rose, line, white }, 0, mood);
};
const HEADS: readonly ((pen: Pen, felt: Felt) => void)[] = [
  beast('rabbit'),
  (pen, { hues, base, mark }) => { // Lion
    for (let i = 0; i < 12; i++) pen.ball(mark, ...polar(1.02, i * 0.5236), 0.36);
    pen.ball(base, 0, 0, 0.95);
    dots(pen, hues, -0.12);
    pen.disc(hues.white, 0, 0.36, 0.44, 0.32);
    pen.facet(hues.line, [-0.2, 0.1], [0.2, 0.1], [0, 0.34]);
    grin(pen, hues, 0.36, 0.2);
  },
  beast('frog'),
  (pen, { hues, base }) => { // Robot
    pen.line(hues.line, 0.12, [0, -0.8], [0, -1.35]);
    pen.ball(hues.red, 0, -1.4, 0.2);
    pen.box(base, -0.95, -0.9, 1.9, 1.75, 0.22);
    pen.box(hues.white, -0.7, -0.5, 1.4, 0.6, 0.2);
    dots(pen, hues, -0.2, 0.34, 0.15);
    for (const x of [-0.4, -0.13, 0.14, 0.41]) pen.line(hues.line, 0.09, [x, 0.36], [x, 0.6]);
  },
  beast('fox'),
  (pen, { hues }) => { // Carrot
    for (const x of [-0.45, 0, 0.45]) pen.limb(hues.leaf, [[0, -0.7], [x * 0.7, -1.2], [x * 1.5, -1.65]], [0.16, 0.2, 0.06]);
    pen.blob(hues.orange, [[0, -0.95], [0.8, -0.7], [0.75, 0.2], [0.3, 0.95], [-0.3, 0.95], [-0.75, 0.2], [-0.8, -0.7]]);
    dots(pen, hues, -0.2, 0.32);
    grin(pen, hues, 0.1, 0.24);
  },
  beast('cat'),
  (pen, { hues, base }) => { // The one with one eye
    for (const s of [-1, 1]) pen.poly(hues.white, [[s * 0.4, -0.75], [s * 0.85, -1.35], [s * 0.85, -0.45]]);
    pen.ball(base, 0, 0, 1, 0.98);
    pen.ball(hues.white, 0, -0.18, 0.46);
    pen.disc(hues.line, 0.06, -0.14, 0.22);
    pen.form(hues.line, (c) => {
      c.arc(0, 0.4, 0.4, 0, Math.PI);
      c.closePath();
    }, 0);
    for (const x of [-0.16, 0.16]) pen.flat(hues.white, x - 0.09, 0.4, 0.18, 0.15);
  },
  beast('mouse'),
  (pen, { hues }) => { // Sun
    for (let i = 0; i < 10; i++) pen.poly(hues.orange, [polar(0.85, i * 0.628 - 0.26), polar(1.5, i * 0.628), polar(0.85, i * 0.628 + 0.26)]);
    pen.ball(hues.gold, 0, 0, 0.95);
    dots(pen, hues, -0.1);
    grin(pen, hues, 0.12, 0.34);
  },
  beast('hedgehog'),
  (pen, { hues }) => { // Toadstool
    pen.blob(hues.sand, [[-0.6, -0.2], [0.6, -0.2], [0.68, 0.7], [0, 0.98], [-0.68, 0.7]]);
    pen.form(hues.red, (c) => {
      c.moveTo(-1.25, -0.12);
      c.bezierCurveTo(-1.1, -1.65, 1.1, -1.65, 1.25, -0.12);
      c.quadraticCurveTo(0, 0.12, -1.25, -0.12);
    });
    for (const [x, y, r] of [[-0.62, -0.6, 0.2], [0.05, -0.92, 0.22], [0.66, -0.52, 0.18]]) pen.disc(hues.white, x, y, r);
    dots(pen, hues, 0.32, 0.27, 0.11);
    grin(pen, hues, 0.5, 0.2);
  },
  beast('pig'),
  (pen, { hues, base }) => { // Penguin
    pen.ball(hues.line, 0, 0, 1, 1.02);
    for (const s of [-1, 1]) pen.disc(hues.white, s * 0.36, 0.1, 0.46, 0.62);
    dots(pen, hues, -0.04, 0.32, 0.12);
    pen.poly(hues.orange, [[-0.26, 0.22], [0.26, 0.22], [0, 0.58]]);
    pen.limb(base, [[-0.75, -0.75], [0, -1.05], [0.75, -0.75]], [0.2, 0.24, 0.2]);
  },
  beast('bear'),
  (pen, { hues }) => { // Cactus with a flower
    for (const s of [-1, 1]) pen.limb(hues.green, [[s * 0.7, 0.2], [s * 1.2, 0.1], [s * 1.25, -0.4]], [0.2, 0.22, 0.2]);
    pen.blob(hues.green, [[0, -1.15], [0.68, -0.8], [0.76, 0.5], [0, 0.95], [-0.76, 0.5], [-0.68, -0.8]]);
    for (const x of [-0.45, 0, 0.45]) for (const y of [-0.62, 0.58]) pen.line(hues.white, 0.08, [x, y], [x, y + 0.16]);
    for (let i = 0; i < 5; i++) pen.disc(hues.rose, ...polar(0.24, i * 1.257, 0.1, -1.25), 0.2);
    pen.disc(hues.gold, 0.1, -1.25, 0.15);
    for (const s of [-1, 1]) pen.disc(hues.white, s * 0.3, -0.12, 0.2);
    dots(pen, hues, -0.1, 0.3, 0.1);
    pen.arc(hues.white, 0.1, 0, 0.14, 0.24, 0.25, Math.PI - 0.25);
  },
  beast('poodle'),
  (pen, { hues, base }) => { // Elephant
    for (const s of [-1, 1]) {
      pen.blob(base, [[s * 0.5, -0.8], [s * 1.3, -0.9], [s * 1.55, 0], [s * 1.1, 0.5], [s * 0.6, 0.3]]);
      pen.disc(hues.rose, s * 1.1, -0.22, 0.26, 0.36);
    }
    pen.ball(base, 0, -0.1, 0.88, 0.85);
    pen.limb(base, [[0, 0.1], [0.02, 0.7], [0.42, 1.0], [0.72, 0.75]], [0.3, 0.24, 0.2, 0.16]);
    dots(pen, hues, -0.22, 0.38, 0.12);
  },
  beast('bird'),
  (pen, { hues, base }) => { // Snail
    pen.ball(base, 0.12, -0.1, 0.95);
    pen.curve(hues.white, 0.14, [[0.75, 0.25], [0.2, 0.55], [-0.4, 0.1], [-0.1, -0.55], [0.5, -0.4], [0.45, 0.05], [0.12, 0.05]]);
    for (const x of [-0.95, -0.62]) {
      pen.line(hues.sand, 0.14, [-0.75, 0.3], [x, -0.7]);
      pen.ball(hues.white, x, -0.78, 0.2);
      pen.disc(hues.line, x - 0.02, -0.76, 0.09);
    }
    pen.limb(hues.sand, [[-0.76, 0.3], [-0.5, 0.75], [0.8, 0.86]], [0.3, 0.22, 0.12]);
    pen.arc(hues.line, 0.08, -0.82, 0.32, 0.16, 0.2, Math.PI - 0.2);
  },
  (pen, { hues }) => { // Cheese
    pen.poly(hues.gold, [[-1.05, 0.75], [-0.95, -0.2], [0.75, -1], [1.05, -0.1], [1.05, 0.75]]);
    pen.facet(lerpColor(hues.gold, hues.white, 0.45), [-0.95, -0.2], [0.75, -1], [1.05, -0.1]);
    for (const [x, y, r] of [[-0.7, 0.5, 0.14], [0.78, 0.45, 0.18], [0.3, -0.45, 0.15]]) pen.disc(hues.orange, x, y, r);
    dots(pen, hues, 0.12, 0.3, 0.12);
    grin(pen, hues, 0.32, 0.22);
  },
  (pen, { hues, base }) => { // Octopus in office
    for (const [i, x] of [-0.85, -0.4, 0.05, 0.5, 0.95].entries()) pen.limb(base, [[x * 0.7, 0.35], [x, 0.75], [x + (i % 2 ? 0.16 : -0.16), 1.05]], [0.24, 0.18, 0.1]);
    pen.ball(base, 0, -0.25, 0.92, 0.88);
    for (const s of [-1, 1]) pen.disc(hues.white, s * 0.34, -0.18, 0.24, 0.27);
    dots(pen, hues, -0.14, 0.32, 0.12);
    grin(pen, hues, 0.22, 0.2);
  },
  (pen, { hues, base }) => { // A house has a seat too
    pen.box(base, -0.8, -0.45, 1.6, 1.35, 0.04);
    pen.poly(hues.red, [[-1.1, -0.4], [0, -1.4], [1.1, -0.4]]);
    for (const s of [-1, 1]) {
      pen.box(hues.white, s * 0.4 - 0.2, -0.24, 0.4, 0.42, 0.03);
      pen.disc(hues.line, s * 0.4, -0.02, 0.12);
    }
    pen.form(hues.line, (c) => {
      c.arc(0, 0.62, 0.2, Math.PI, TAU);
      c.lineTo(0.2, 0.88);
      c.lineTo(-0.2, 0.88);
    }, 0);
  },
  (pen, { hues }) => { // Pencil, the clerk
    pen.poly(hues.sand, [[-0.6, -0.45], [0, -1.7], [0.6, -0.45]]);
    pen.facet(hues.line, [-0.2, -1.28], [0, -1.7], [0.2, -1.28]);
    pen.box(hues.gold, -0.62, -0.5, 1.24, 1.45, 0.08);
    for (const x of [-0.3, 0.3]) pen.line(hues.orange, 0.08, [x, 0.6], [x, 0.9]);
    for (const s of [-1, 1]) pen.stroke(hues.line, 0.09, (c) => c.arc(s * 0.3, -0.05, 0.24, 0, TAU));
    dots(pen, hues, -0.05, 0.3, 0.09);
    grin(pen, hues, 0.28, 0.2);
  },
];

/** A felt tube on a finger tip: hem at y = 0, head at the top, 0.2 wide */
function puppet(pen: Pen, kind: number, felt: Felt, cloth: number, coat: string, trim: string, shows: boolean) {
  const { hues } = felt;
  const [w, h] = [0.1, 0.27];
  const body: Trace = (c) => {
    c.moveTo(-w - 0.012, 0);
    c.lineTo(-w, -h + 0.05);
    c.quadraticCurveTo(-w, -h - 0.03, 0, -h - 0.03);
    c.quadraticCurveTo(w, -h - 0.03, w, -h + 0.05);
    c.lineTo(w + 0.012, 0);
    c.closePath();
  };
  for (const s of [-1, 1]) pen.limb(coat, shows && s > 0 ? [[s * 0.08, -0.18], [s * 0.17, -0.27]] : [[s * 0.08, -0.18], [s * 0.145, -0.09]], [0.034, 0.03]);
  pen.form(coat, body);
  pen.clip(body, () => {
    if (cloth === 0) for (const y of [-0.17, -0.11, -0.05]) pen.flat(trim, -0.13, y, 0.26, 0.026);
    else if (cloth === 1) for (let i = 0; i < 9; i++) pen.disc(trim, -0.07 + (i % 3) * 0.07, -0.18 + Math.floor(i / 3) * 0.062, 0.015);
    else if (cloth === 2) {
      pen.facet(trim, [-0.055, -0.3], [0.055, -0.3], [0, -0.08]);
      pen.poly(hues.red, [[-0.018, -0.18], [0.018, -0.18], [0.026, -0.07], [0, -0.035], [-0.026, -0.07]], 0.006);
    } else if (cloth === 3) for (const y of [-0.15, -0.07]) pen.line(trim, 0.024, ...Array.from({ length: 8 }, (_, i): Dot => [-0.12 + i * 0.035, y + (i % 2 ? -0.04 : 0)]));
    else if (cloth === 4) {
      pen.line(trim, 0.012, [0, -0.3], [0, 0]);
      for (const y of [-0.15, -0.1, -0.05]) pen.disc(trim, 0.026, y, 0.014);
    } else for (const x of [-0.075, -0.025, 0.025, 0.075]) pen.flat(trim, x - 0.01, -0.3, 0.02, 0.3);
  });
  // Blanket stitch along the hem
  if (pen.pixel > 70) for (let i = 0; i < 6; i++) pen.line(trim, 0.012, [-0.088 + i * 0.035, 0.002], [-0.088 + i * 0.035, -0.024]);
  pen.at(0, -h - 0.075, 0.1, (p) => HEADS[kind](p, felt), 0, false, 0.1);
}

// ── Hands ─────────

/** From the root of each finger: place, turn, length. The thumb comes last. */
const FINGERS: readonly (readonly [number, number, number, number])[] = [
  [-0.2, -0.36, -0.3, 0.5],
  [-0.068, -0.42, -0.1, 0.58],
  [0.068, -0.42, 0.1, 0.56],
  [0.2, -0.36, 0.31, 0.46],
  [0.2, -0.1, 1.02, 0.42],
];
function hand(pen: Pen, skin: string, sleeve: string, stripe: string, white: string, line: string) {
  const parts = (color: string, rim: number, edge: string) => {
    for (const [x, y, turn, long] of FINGERS) pen.limb(color, [[x * 0.6, y + 0.22], [x, y], [x + Math.sin(turn) * long, y - Math.cos(turn) * long]], [0.07, 0.072, 0.064], rim, edge);
    pen.blob(color, [[-0.24, -0.38], [0, -0.45], [0.24, -0.38], [0.24, -0.16], [0.17, 0.06], [-0.17, 0.06], [-0.24, -0.16]], rim, edge);
  };
  // Cut out with a rim of white paper
  parts(white, 0.09, white);
  parts(skin, 0.02, lerpColor(skin, line, 0.6));
  for (const [x, y, turn, long] of FINGERS) pen.limb(skin, [[x * 0.6, y + 0.24], [x, y + 0.02], [x + Math.sin(turn) * long * 0.5, y - Math.cos(turn) * long * 0.5]], [0.07, 0.07, 0.064], 0);
  const crease = lerpColor(skin, line, 0.42);
  pen.curve(crease, 0.016, [[0.2, -0.3], [0.09, -0.24], [0.06, -0.1], [0.09, 0.0]]);
  pen.curve(crease, 0.016, [[-0.19, -0.27], [-0.05, -0.25], [0.07, -0.33]]);
  pen.poly(sleeve, [[-0.21, 0.0], [0.21, 0.0], [0.27, 0.34], [-0.27, 0.34]], 0.02);
  pen.box(stripe, -0.235, -0.05, 0.47, 0.12, 0.03);
}

// scheme-mode: semantic — bg for the chamber, foregrounds for felt, sleeves and benches
export const fingerPuppetParliament: PatternGenerator = {
  name: 'finger-puppet-parliament',
  displayName: 'Finger Puppet Parliament',
  description:
    'Ten fingers, ten parties, and not one hand raised without the others. A thumb speaks far too long, a ring is the opposition, and one puppet has been put on upside down and abstains.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const handSize = getParam(options, paramDefs, 'handSize');
    const puppetKinds = Math.round(getParam(options, paramDefs, 'puppetKinds'));
    const speeches = getParam(options, paramDefs, 'speeches');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, rose, brown, sand, grey } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 92);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.54, 1.36];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const wall = single ? by(night ? 0.2 : 0.84) : night ? lerpColor(bg, plum, 0.24) : lerpColor(bg, sky, 0.6);
    const panel = single ? by(night ? 0.27 : 0.76) : lerpColor(wall, night ? pale : blue, 0.12);
    const wood = single ? by(night ? 0.42 : 0.3) : lerpColor(brown, orange, 0.12);
    const felts = single ? [by(1), by(0.55), by(0.75), by(0.9)] : [red, gold, leaf, lerpColor(blue, white, 0.35), rose, orange, lerpColor(plum, white, 0.35), sand, lerpColor(grey, white, 0.4)];
    const coats = single ? [by(0.14), by(0.45), by(0.62), by(0.25)] : [blue, red, green, gold, plum, line, orange, white];
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of places(halfY, down, offY, 1.25, 0.6)) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      // Panels of paper on the wall
      for (const col of places(halfX, across / 2, shift, 0.4)) {
        const x = shift + (col * across) / 2;
        pen.form(panel, (c) => {
          c.moveTo(x - 0.23, y + 0.1);
          c.lineTo(x - 0.23, y - 0.72);
          c.arc(x, y - 0.72, 0.23, Math.PI, TAU);
          c.lineTo(x + 0.23, y + 0.1);
        }, 0);
      }
      const cols = places(halfX, across, shift, 0.8);
      const speaks = (col: number) => rolls(cellAt(row, col, 9), 1)[0] < speeches;
      for (const col of cols) {
        const own = rolls(cellAt(row, col), 8);
        const skin = distinct(wall, [ring(look.skins, col + row * 2 + first[2] * 5), ...look.skins], 45);
        const sleeve = distinct(wall, [ring(coats, col * 3 + row + first[3] * 8), ...coats, ink], 90);
        const stripe = distinct(sleeve, [white, gold, line], 110);
        const flip = wrap(col + row, 2) === 1;
        pen.at(shift + col * across, y, handSize, (p) => {
          hand(p, skin, sleeve, stripe, white, line);
          const ringed = own[0] < 0.4 ? 1 + Math.floor(own[1] * 2.99) : -1;
          const turned = own[2] < 0.5 ? wrap(ringed + 1 + Math.floor(own[3] * 3), 4) : -1;
          FINGERS.forEach(([x, fy, turn, long], i) => {
            const mine = rolls(cellAt(row, col, i + 1), 4);
            const place = col * 5 + i + row * 11 + Math.floor(first[4] * 24);
            const kind = wrap(place * 5 + row, puppetKinds) + (puppetKinds < 24 ? Math.floor(first[5] * (25 - puppetKinds)) : 0);
            const base = ring(felts, place * 2 + mine[0] * 2);
            const coat = distinct(skin, [...coats.slice(wrap(place * 3 + Math.floor(mine[1] * 3), coats.length)), ...coats, ink, white], 90);
            const trim = distinct(coat, [white, gold, line], 110);
            p.at(x, fy, 1, (q) => {
              if (i === ringed) {
                // The ring is the opposition
                q.box(gold, -0.084, -long * 0.42, 0.168, 0.06, 0.025);
                q.poly(distinct(skin, [red, blue, ink], 90), [[-0.08, -long * 0.42 - 0.06], [-0.045, -long * 0.42 - 0.11], [0.045, -long * 0.42 - 0.11], [0.08, -long * 0.42 - 0.06], [0, -long * 0.42 + 0.03]]);
                for (const s of [-1, 1]) q.disc(white, s * 0.024, -long * 0.42 - 0.055, 0.012);
                const nail = lerpColor(skin, white, 0.55);
                q.box(nail, -0.045, -long - 0.045, 0.09, 0.1, [0.045, 0.045, 0.02, 0.02], 0.008);
                return;
              }
              const felt: Felt = { hues, base, mark: distinct(base, [orange, brown, white], 80), mood: i === 4 && speaks(col) ? 'open' : mine[2] < 0.25 ? 'sleep' : mine[2] < 0.5 ? 'shut' : 'smile' };
              const cloth = Math.floor(mine[3] * 6);
              if (i === turned) q.at(0, -long - 0.24, 0.96, (r) => puppet(r, kind, { ...felt, mood: 'smile' }, cloth, coat, trim, false), Math.PI);
              else q.at(0, -long * 0.426, 1, (r) => puppet(r, kind, felt, cloth, coat, trim, i === 4 && speaks(col)));
            }, turn);
          });
        }, 0, flip);
      }
      // The bench, with a lamp, a bell or a glass for each
      const edge = y + 0.14;
      pen.flat(wood, -halfX - 0.1, edge, halfX * 2 + 0.2, 0.34);
      pen.flat(lerpColor(wood, night ? pale : white, 0.32), -halfX - 0.1, edge - 0.03, halfX * 2 + 0.2, 0.075);
      pen.flat(lerpColor(wood, ink, 0.45), -halfX - 0.1, edge + 0.045, halfX * 2 + 0.2, 0.02);
      const inlay = lerpColor(wood, ink, 0.28);
      for (const col of places(halfX, across / 4, shift, 0.2)) pen.box(inlay, shift + (col * across) / 4 - 0.13, edge + 0.1, 0.26, 0.19, 0.02, 0);
      for (const col of cols) {
        const own = rolls(extraAt(row, col), 4);
        const flip = wrap(col + row, 2) === 1;
        const x = shift + col * across;
        // Lamps stand where two hands do not point their thumbs
        if (flip) pen.at(x + across / 2, edge, 1, (p) => {
          p.poly(withAlpha(gold, 0.3), [[-0.08, -0.24], [0.08, -0.24], [0.2, 0], [-0.2, 0]], 0);
          p.box(line, -0.07, -0.025, 0.14, 0.03, 0.012, 0);
          p.line(line, 0.024, [0, 0], [0, -0.24]);
          p.poly(distinct(wall, [green, red, ink], 90), [[-0.13, -0.22], [-0.07, -0.33], [0.07, -0.33], [0.13, -0.22]]);
        });
        else pen.at(x + across / 2, edge, 1, (p) => {
          p.box(white, -0.16, -0.045, 0.2, 0.045, 0.004);
          p.line(line, 0.008, [-0.15, -0.023], [0.03, -0.023]);
          if (own[0] < 0.5) {
            p.form(gold, (c) => {
              c.arc(0.12, -0.02, 0.065, Math.PI, TAU);
              c.closePath();
            });
            p.disc(line, 0.12, -0.09, 0.014);
          } else {
            p.box(lerpColor(sky, white, 0.4), 0.07, -0.13, 0.08, 0.12, 0.012);
            p.flat(blue, 0.08, -0.07, 0.06, 0.05);
          }
        });
        if (speaks(col)) pen.at(x + (flip ? -1 : 1) * 0.47 * handSize, y - 0.04, 1, (p) => {
          // The speech has not ended yet
          p.form(white, (c) => {
            c.moveTo(-0.1, -0.12);
            c.lineTo(0.1, -0.15);
            c.lineTo(0.1, 0.2);
            c.quadraticCurveTo(0.14, 0.42, 0.1, 0.62);
            c.lineTo(-0.1, 0.65);
            c.quadraticCurveTo(-0.06, 0.42, -0.1, 0.2);
            c.closePath();
          });
          const text = distinct(white, [blue, ink], 90);
          for (let i = 0; i < 9; i++) p.curve(text, 0.014, [[-0.065, -0.07 + i * 0.075], [-0.02, -0.085 + i * 0.075], [0.02, -0.065 + i * 0.075], [0.03 + ((i * 7) % 4) * 0.012, -0.085 + i * 0.075]]);
        });
      }
    }
    ctx.restore();
  },
};
