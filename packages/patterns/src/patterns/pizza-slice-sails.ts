import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sliceSize', label: 'Slice Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'toppings', label: 'Toppings', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'sea', label: 'Sea (calm to rough)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');
/** Points on an ellipse, for `blob` and `traceSmooth` */
const ringOf = (count: number, at: (t: number, i: number) => Dot): Dot[] => Array.from({ length: count }, (_, i) => at(i / count, i));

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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a', '#d9a077'] : tones([0.96, 0.74, 0.58, 0.86, 0.66, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

/** Corners of a star, or of a gear or a flower with few steps */
const starOf = (points: number, outer: number, inner: number, x = 0, y = 0, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI, x, y));

// ── People ─────────

type Mood = 'smile' | 'laugh' | 'sleep' | 'snore' | 'happy' | 'open' | 'calm' | 'sour' | 'wink' | 'puff';

interface Head {
  skin: string;
  hair: string;
  /** 0 short, 1 bun, 2 long, 3 plaits, 4 curls, 5 bob, 6 bald, 7 side parting, 8 topknot of curls */
  style: number;
  /** 0 none, 1 moustache, 2 full */
  beard: number;
  specs: boolean;
}

/** Hair behind, face, hair in front. The head has a radius of one, `face` turns it from -1 to 1. */
function drawHead(pen: Pen, { skin, hair, style, beard, specs }: Head, face: number, mood: Mood = 'smile', hat?: (pen: Pen) => void) {
  const { look } = pen;
  const way = face < 0 ? -1 : 1;
  const side = Math.abs(face) > 0.4;
  if (style === 1) pen.ball(hair, -face * 0.5, -1.18, 0.46, 0.42);
  if (style === 8) for (const [x, y, r] of [[-0.42, -1.2, 0.42], [0.42, -1.2, 0.42], [0, -1.42, 0.46]]) pen.ball(hair, x - face * 0.3, y, r);
  if (style === 3) for (const s of side ? [-way] : [-1, 1]) {
    pen.limb(hair, [[s * 0.8, 0], [s * 1.2, 0.5], [s * 1.16, 1.3]], [0.32, 0.28, 0.14]);
    pen.ball(look.pale, s * 1.17, 1.02, 0.2, 0.13, 0, 0.05);
  }
  if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.08, 1.4], [0, 1.2], [-1.08, 1.4], [-1.18, 0.5], [-1.06, -0.6]]);
  if (style === 5) pen.blob(hair, [[0, -1.1], [1.08, -0.6], [1.22, 0.2], [1.02, 0.78], [-1.02, 0.78], [-1.22, 0.2], [-1.08, -0.6]]);
  if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, ...polar(0.94, i * 0.4 + 2.72, -face * 0.06, -0.14), 0.38, 0.38, 0, pen.rim * 0.8);
  for (const s of [-1, 1]) if (!side || s !== way) pen.ball(skin, s * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  const s = face * 0.32;
  if (style === 6) for (const k of [-1, 1]) pen.blob(hair, [[k * 0.86, -0.4], [k * 1.12, 0], [k * 1, 0.36], [k * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.1);
    c.bezierCurveTo(-1.22, -1.4, 1.22, -1.4, 1.02, 0.1);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.46);
      c.quadraticCurveTo(0, -0.3, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.1);
    } else if (style === 5 || style === 3) {
      c.quadraticCurveTo(0.94, -0.34, 0.66 + s * 0.6, -0.4);
      c.quadraticCurveTo(s, -0.28, -0.66 + s * 0.6, -0.4);
      c.quadraticCurveTo(-0.94, -0.34, -1.02, 0.1);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.52);
      c.quadraticCurveTo(-0.5 + s, -0.58, -0.8 + s * 0.6, -0.26);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.1);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (face > 0 ? 1 : 1 - Math.abs(face) * 0.3), s + 0.35 * (face < 0 ? 1 : 1 - Math.abs(face) * 0.3)];
  for (const [i, x] of [a, b].entries()) {
    pen.disc(blush, x + (i ? 0.2 : -0.2) * (1 - Math.abs(face) * 0.5), 0.36, mood === 'puff' ? 0.24 : 0.17, mood === 'puff' ? 0.2 : 0.12);
    if (mood === 'sleep' || mood === 'snore') pen.arc(line, 0.09, x, -0.04, 0.15, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'laugh' || mood === 'happy' || (mood === 'wink' && i)) pen.arc(line, 0.09, x, 0.1, 0.15, 1.1 * Math.PI, 1.9 * Math.PI);
    else pen.disc(line, x, 0.02, 0.1, 0.13);
    if (specs) pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, 0.04, 0.26, 0.26, 0, 0, TAU), 0.09, line);
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, 0.02], [b - 0.24, 0.02]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const k of [-1, 1]) pen.limb(hair, [[s + k * 0.05, 0.4], [s + k * 0.34, 0.46], [s + k * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open' || mood === 'snore') pen.disc(line, s, y + 0.02, 0.14, 0.16);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.28, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.28, y - 0.1);
    c.quadraticCurveTo(s, y + 0.42, s - 0.28, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.2, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm' || mood === 'puff') pen.line(line, 0.09, [s - 0.14, y], [s + 0.14, y]);
  else if (mood === 'sleep') pen.arc(line, 0.08, s, y - 0.12, 0.16, 0.2 * Math.PI, 0.8 * Math.PI);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

const strawHat = (color: string, band: string) => (pen: Pen) => {
  pen.ball(color, 0, -0.55, 1.72, 0.36);
  pen.form(color, (c) => {
    c.moveTo(-0.86, -0.6);
    c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.86, -0.6);
    c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
  });
  pen.stroke(band, 0.17, (c) => {
    c.moveTo(-0.84, -0.7);
    c.quadraticCurveTo(0, -0.52, 0.84, -0.7);
  });
};
const sailorCap = (color: string, band: string) => (pen: Pen) => {
  pen.blob(color, [[-1.3, -0.96], [-0.9, -1.4], [0, -1.52], [0.9, -1.4], [1.3, -0.96], [0.8, -0.66], [-0.8, -0.66]]);
  pen.box(band, -0.98, -0.84, 1.96, 0.36, 0.1);
  pen.ball(band, 0, -1.5, 0.16);
};
const headScarf = (color: string, trim: string) => (pen: Pen) => {
  pen.blob(color, [[-0.9, -0.2], [-1.56, -0.06], [-1.5, 0.3], [-1.12, 0.1], [-1.24, 0.66], [-0.92, 0.6]]);
  pen.form(color, (c) => {
    c.moveTo(1.06, 0.1);
    c.bezierCurveTo(1.26, -1.46, -1.26, -1.46, -1.06, 0.1);
    c.quadraticCurveTo(-0.8, -0.56, 0, -0.6);
    c.quadraticCurveTo(0.8, -0.56, 1.06, 0.1);
  });
  for (const [x, y] of [[-0.6, -0.76], [0, -0.92], [0.6, -0.76], [-0.92, -0.34], [0.92, -0.34]]) pen.disc(trim, x, y, 0.1);
};
interface Wear extends Head {
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** A colour for hats and things, easy to tell from the hair */
  extra: string;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds, 5 an apron in the trim colour */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 15);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    extra: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 9),
    beard: own[13] < 0.12 ? 1 : own[13] < 0.24 ? 2 : 0,
    specs: own[14] < 0.16,
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.45 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.45,
    child: false,
  };
}

/** One unit tall, standing on y = 0 */
interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Turn of the face, from -1 (left) to 1 (right). Beyond a half the body is seen from the side. */
  face?: number;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  hat?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = Math.abs(face) < 0.5;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
    drawHand(pen, skin, hands[i], Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]), side);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.02, -0.036);
      c.lineTo(0.03, -0.036);
      c.lineTo(0.034, 0.08);
      c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
      c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
      c.closePath();
    }), shin + (front ? toe * 0.5 : 0), toe > 0);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt: Trace = (c) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape: Trace = (c) => traceSmooth(c, body);
  if (wear.legs === 'skirt') pen.form(top, shape);
  else {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  }
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (cloth === 5) {
    // An apron with straps
    const f = front ? 0 : way * 0.03;
    for (const k of [-1, 1]) pen.line(trim, 0.016, at(0.03, k * 0.045), at(0.32, f + k * 0.045));
    pen.poly(trim, [at(0.3, f - 0.05), at(0.3, f + 0.05), at(0.66, f + 0.07 * build), at(1.5, f + 0.09 * build), at(1.56, f), at(1.5, f - 0.09 * build), at(0.66, f - 0.07 * build)]);
  }
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.13 : 0.108;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => drawHead(head, wear, face, mood, extra.hat), lean, false, 0.13);
  arm(1);
}

/** A palm, with fingers when it is large enough to show them */
function drawHand(pen: Pen, skin: string, [x, y]: Dot, turn: number, side: number, r = 0.031) {
  if (pen.pixel * r < 6) {
    pen.ball(skin, x, y, r);
    return;
  }
  pen.at(x, y, r, (p) => {
    for (const k of [-0.6, -0.2, 0.2, 0.6]) p.limb(skin, [[0.3, k * 0.9], [1.35 - Math.abs(k) * 0.3, k * 1.15]], [0.28, 0.24]);
    p.limb(skin, [[0, side * 0.5], [0.55, side * 1.25]], [0.3, 0.24]);
    p.disc(skin, 0.1, 0, 0.92, 0.88);
    p.arc(deep(pen.look, skin, 0.72), 0.12, 0.1, 0, 0.92, Math.PI * 0.62, Math.PI * 1.38);
  }, turn, false, 0.16);
}

// ── What the pizzeria has ─────────

interface Pantry {
  cheese: string;
  sauce: string;
  crust: string;
  /** Dark spots of the oven */
  burnt: string;
  green: string;
  leaf: string;
  red: string;
  pink: string;
  purple: string;
  yellow: string;
  dark: string;
  milk: string;
  steel: string;
  wood: string;
  line: string;
}

/** A topping has a radius of about one. */
type Topping = (pen: Pen, f: Pantry) => void;
const TOPPINGS: readonly Topping[] = [
  (p, f) => { // Salami
    p.ball(f.red, 0, 0, 1, 0.94);
    p.arc(lerpColor(f.red, f.line, 0.3), 0.12, 0, 0, 0.8, 0.3, 2.2);
    for (const [x, y, r] of [[-0.4, -0.3, 0.13], [0.3, -0.45, 0.1], [0.42, 0.2, 0.14], [-0.15, 0.35, 0.12], [-0.02, -0.08, 0.09]]) p.disc(lerpColor(f.pink, f.milk, 0.3), x, y, r);
  },
  (p, f) => { // Mushroom, cut through the middle
    p.form(f.milk, (c) => {
      c.moveTo(-0.98, 0.16);
      c.bezierCurveTo(-1.06, -1.12, 1.06, -1.12, 0.98, 0.16);
      c.quadraticCurveTo(0.7, 0.34, 0.34, 0.12);
      c.quadraticCurveTo(0.3, 0.6, 0.36, 0.94);
      c.quadraticCurveTo(0, 1.1, -0.36, 0.94);
      c.quadraticCurveTo(-0.3, 0.6, -0.34, 0.12);
      c.quadraticCurveTo(-0.7, 0.34, -0.98, 0.16);
    });
    p.stroke(lerpColor(f.wood, f.milk, 0.2), 0.14, (c) => {
      c.moveTo(-0.62, 0.02);
      c.bezierCurveTo(-0.5, -0.6, 0.5, -0.6, 0.62, 0.02);
    });
  },
  (p, f) => { // Olive ring
    p.stroke(f.line, 0.62, (c) => c.ellipse(0, 0, 0.56, 0.5, 0, 0, TAU));
    p.stroke(f.dark, 0.44, (c) => c.ellipse(0, 0, 0.56, 0.5, 0, 0, TAU));
    p.arc(lerpColor(f.dark, f.milk, 0.5), 0.1, 0, -0.02, 0.62, 3.6, 4.6);
  },
  (p, f) => { // Basil
    p.form(f.leaf, (c) => {
      c.moveTo(-1.1, 0.24);
      c.bezierCurveTo(-0.7, -0.9, 0.5, -0.86, 1.14, -0.1);
      c.bezierCurveTo(0.6, 0.8, -0.6, 0.86, -1.1, 0.24);
    });
    p.curve(lerpColor(f.leaf, f.milk, 0.45), 0.11, [[-0.9, 0.2], [0, -0.02], [0.86, -0.08]]);
    for (const x of [-0.4, 0.1]) for (const s of [-1, 1]) p.line(lerpColor(f.leaf, f.milk, 0.35), 0.07, [x, 0.08], [x + 0.34, 0.06 + s * 0.4]);
  },
  (p, f) => { // Pepper ring
    p.blob(f.green, ringOf(9, (t, i) => polar(i % 3 === 0 ? 1.1 : 0.84, t * TAU)));
    p.blob(f.cheese, ringOf(9, (t, i) => polar(i % 3 === 0 ? 0.72 : 0.5, t * TAU)));
  },
  (p, f) => { // Red onion
    for (const [r, w] of [[0.95, 0.2], [0.56, 0.17]]) {
      p.arc(f.line, w + 0.16, 0, 0.3, r, Math.PI * 1.08, Math.PI * 1.92);
      p.arc(f.purple, w, 0, 0.3, r, Math.PI * 1.08, Math.PI * 1.92);
      p.arc(lerpColor(f.purple, f.milk, 0.7), w * 0.42, 0, 0.3, r - 0.03, Math.PI * 1.1, Math.PI * 1.9);
    }
  },
  (p, f) => { // Pineapple
    p.form(f.yellow, (c) => {
      c.moveTo(-0.5, 0.78);
      c.lineTo(-0.98, -0.5);
      c.quadraticCurveTo(0, -1.08, 0.98, -0.5);
      c.lineTo(0.5, 0.78);
      c.quadraticCurveTo(0, 0.5, -0.5, 0.78);
    });
    for (const x of [-0.4, 0, 0.4]) p.line(lerpColor(f.yellow, f.wood, 0.5), 0.1, [x * 0.8, 0.36], [x * 1.4, -0.56]);
  },
  (p, f) => { // Shrimp
    p.limb(f.pink, [[0.72, -0.5], [0.1, -0.78], [-0.56, -0.36], [-0.5, 0.34], [0.1, 0.62]], [0.36, 0.4, 0.38, 0.3, 0.16]);
    p.poly(f.red, [[0.08, 0.5], [0.72, 0.38], [0.6, 0.72], [0.74, 1.02], [0.12, 0.78]]);
    for (const [x, y, a] of [[0.12, -0.8, 0.2], [-0.42, -0.5, -0.7], [-0.62, 0.06, -1.5]]) p.line(lerpColor(f.pink, f.milk, 0.6), 0.1, [x - Math.cos(a + 1.5) * 0.3, y - Math.sin(a + 1.5) * 0.3], [x + Math.cos(a + 1.5) * 0.3, y + Math.sin(a + 1.5) * 0.3]);
    p.disc(f.line, 0.7, -0.6, 0.09);
  },
  (p, f) => { // Fried egg
    p.blob(f.milk, [[-1.1, -0.2], [-0.5, -0.9], [0.4, -0.78], [1.16, -0.3], [0.86, 0.6], [0.1, 0.76], [-0.66, 1], [-1.04, 0.46]]);
    p.ball(f.yellow, 0.02, -0.04, 0.44, 0.42);
    p.disc(f.milk, -0.14, -0.2, 0.12, 0.08, -0.5);
  },
  (p, f) => { // Tomato
    p.ball(f.red, 0, 0, 1);
    p.disc(lerpColor(f.red, f.milk, 0.38), 0, 0, 0.78);
    for (let i = 0; i < 4; i++) {
      const [x, y] = polar(0.42, i * 1.57 + 0.4);
      p.disc(f.red, x, y, 0.28, 0.2, i * 1.57 + 0.4);
      p.disc(f.yellow, x, y, 0.08);
    }
  },
  (p, f) => { // Maize
    for (const [x, y, a] of [[-0.5, -0.3, 0.4], [0.4, -0.5, -0.5], [0.06, 0.24, 0.1], [0.72, 0.36, 0.9], [-0.56, 0.56, -0.7]]) p.at(x, y, 0.36, (g) => g.blob(f.yellow, [[0, -0.9], [0.8, 0.2], [0.5, 0.86], [-0.5, 0.86], [-0.8, 0.2]]), a, false, 0.3);
  },
  (p, f) => { // Anchovy
    p.form(f.steel, (c) => {
      c.moveTo(-1.1, 0);
      c.bezierCurveTo(-0.6, -0.62, 0.3, -0.5, 0.78, -0.06);
      c.lineTo(1.2, -0.4);
      c.lineTo(1.12, 0.42);
      c.lineTo(0.78, 0.06);
      c.bezierCurveTo(0.3, 0.46, -0.6, 0.5, -1.1, 0);
    });
    p.disc(f.line, -0.72, -0.08, 0.1);
    p.line(lerpColor(f.steel, f.line, 0.45), 0.09, [-0.4, 0.02], [0.6, 0]);
  },
];

/** Three or four that go together; the first one is large. */
const MENUS: readonly (readonly number[])[] = [
  [0, 2, 3],
  [1, 3, 5],
  [6, 0, 10],
  [7, 3, 2],
  [8, 5, 3],
  [9, 3, 2],
  [4, 0, 1],
  [11, 2, 9],
  [1, 4, 0],
  [5, 7, 10],
  [3, 9, 1],
  [6, 4, 2],
];
/** Places on the slice: along the height (0 at the tip), across it (-1 to 1), size, which of the menu */
const PLACES = [
  [0.8, -0.44, 1.12, 0], [0.8, 0.46, 1.1, 0], [0.57, 0.02, 1.08, 0], [0.86, 0.02, 0.76, 1], [0.38, -0.12, 0.84, 1], [0.63, -0.66, 0.62, 2],
  [0.62, 0.66, 0.62, 2], [0.22, 0.12, 0.56, 2], [0.42, 0.6, 0.5, 1], [0.9, -0.84, 0.46, 1], [0.9, 0.86, 0.46, 2], [0.7, 0.0, 0.42, 2], [0.47, -0.62, 0.42, 1],
] as const;

/**
 * A slice as a sail. The tip is up, the crust is the boom at y = 0, one unit wide.
 * The wind comes from the left and fills it.
 */
const TIP: Dot = [0.2, -1.16];
const slicePath: Trace = (c) => {
  c.moveTo(-0.5, -0.01);
  c.bezierCurveTo(-0.24, -0.34, -0.02, -0.78, ...TIP);
  c.bezierCurveTo(0.52, -0.86, 0.66, -0.4, 0.54, 0);
  c.quadraticCurveTo(0.02, 0.13, -0.5, -0.01);
};
/** A place on the slice, from its height and its place across */
const onSlice = (down: number, across: number): Dot => {
  const y = TIP[1] * (1 - down);
  const left = mix(-0.5, TIP[0], (1 - down) ** 1.25);
  const right = mix(0.54, TIP[0], (1 - down) ** 2.3) + 0.05 * Math.sin(down * Math.PI);
  return [mix(left, right, 0.5 + across * 0.42), y];
};

function slice(pen: Pen, f: Pantry, menu: readonly number[], much: number, turnRoll: number) {
  const { look } = pen;
  // Threads of cheese hang from the edges
  for (const [t, side, long] of [[0.5, -1, 0.1], [0.72, -1, 0.16], [0.44, 1, 0.12], [0.66, 1, 0.2]] as const) {
    const [x, y] = onSlice(t, side * 1.12);
    pen.limb(f.cheese, [[x, y - 0.04], [x + side * 0.02, y + long * 0.5], [x + side * 0.02, y + long]], [0.05, 0.012, 0.01], pen.rim, f.line);
    pen.ball(f.cheese, x + side * 0.02, y + long + 0.02, 0.026, 0.034, 0, pen.rim, f.line);
  }
  pen.form(f.cheese, slicePath, pen.rim, f.line);
  pen.clip(slicePath, () => {
    pen.stroke(f.sauce, 0.2, (c) => {
      c.moveTo(-0.52, -0.1);
      c.quadraticCurveTo(0.02, 0.04, 0.58, -0.09);
    });
    // Shadow in the belly of the sail
    pen.form(lerpColor(f.cheese, f.crust, 0.34), (c) => {
      c.moveTo(TIP[0], TIP[1] - 0.05);
      c.bezierCurveTo(0.36, -0.8, 0.5, -0.4, 0.34, -0.1);
      c.lineTo(0.8, -0.05);
      c.lineTo(0.8, -1.2);
      c.closePath();
    }, 0);
    for (const [t, a, r] of [[0.3, 0.5, 0.05], [0.5, -0.5, 0.06], [0.72, 0.16, 0.07], [0.62, 0.86, 0.05], [0.84, -0.7, 0.06]] as const) pen.disc(lerpColor(f.cheese, f.crust, 0.5), ...onSlice(t, a), r, r * 0.7);
    pen.stroke(light(look, f.cheese, 0.6), 0.03, (c) => {
      c.moveTo(-0.36, -0.2);
      c.quadraticCurveTo(-0.1, -0.56, 0.1, -0.96);
    });
  });
  const count = Math.round(3 + much * 10);
  for (const [i, [t, a, size, which]] of PLACES.slice(0, count).entries()) {
    const kind = menu[which];
    pen.at(...onSlice(t, a * 0.86), 0.112 * size, (p) => TOPPINGS[kind](p, f), wrap(i * 2.4 + turnRoll * 6, TAU), false, 0.13);
  }
  // The crust is the boom
  const rim: Dot[] = [[-0.56, -0.02], [-0.3, 0.045], [0.02, 0.07], [0.34, 0.045], [0.6, -0.01]];
  pen.limb(f.crust, rim, [0.062, 0.08, 0.086, 0.08, 0.062], pen.rim, f.line);
  pen.curve(light(look, f.crust, 0.4), 0.026, rim.map(([x, y]): Dot => [x * 0.94, y - 0.035]));
  for (const [x, y, r] of [[-0.4, 0.045, 0.03], [-0.12, 0.085, 0.036], [0.2, 0.05, 0.028], [0.42, 0.06, 0.03]]) pen.disc(f.burnt, x, y, r, r * 0.55, -x * 0.2);
}

// ── The fleet: everything floats with y = 0 in the water ─────────

type Hull = (pen: Pen, f: Pantry, color: string) => void;
/** Portholes are slices of mushroom. */
const portholes = (pen: Pen, f: Pantry, xs: readonly number[], y: number, r = 0.056) => {
  for (const x of xs) {
    pen.ball(lerpColor(f.dark, f.steel, 0.2), x, y, r * 1.2, r * 1.2, 0, 0.014, f.line);
    pen.at(x, y + r * 0.06, r * 0.86, (p) => TOPPINGS[1](p, f), 0, false, 0.12);
  }
};
const tub = (top: number, low: number, w: number, narrow: number): Trace => (c) => {
  c.moveTo(-w, top);
  c.lineTo(w, top);
  c.bezierCurveTo(w * 0.98, low * 0.7, narrow, low, narrow * 0.9, low);
  c.lineTo(-narrow * 0.9, low);
  c.bezierCurveTo(-narrow, low, -w * 0.98, low * 0.7, -w, top);
  c.closePath();
};

const HULLS: readonly Hull[] = [
  (p, f) => { // Frying pan, the handle is the bowsprit
    p.limb(f.wood, [[0.5, -0.14], [0.8, -0.24], [1.04, -0.36]], [0.036, 0.042, 0.048], p.rim, f.line);
    p.ball(f.line, 1.0, -0.34, 0.016);
    p.form(f.dark, tub(-0.2, 0.2, 0.6, 0.42), p.rim, f.line);
    p.limb(lerpColor(f.dark, f.milk, 0.34), [[-0.6, -0.2], [0.6, -0.2]], [0.024, 0.024], p.rim, f.line);
    portholes(p, f, [-0.32, 0, 0.32], -0.06);
  },
  (p, f, color) => { // Cooking pot
    for (const s of [-1, 1]) p.stroke(f.line, 0.06, (c) => c.ellipse(s * 0.6, -0.14, 0.09, 0.065, 0, 0, TAU));
    p.form(color, (c) => c.roundRect(-0.58, -0.24, 1.16, 0.5, [0.02, 0.02, 0.16, 0.16]), p.rim, f.line);
    p.flat(light(p.look, color, 0.4), -0.56, -0.17, 1.12, 0.03);
    for (let i = 0; i < 7; i++) p.poly(light(p.look, color, 0.6), starOf(4, 0.05, 0.02, -0.45 + i * 0.15, -0.055), 0);
  },
  (p, f) => { // A colander is a brave choice
    for (const s of [-1, 1]) p.stroke(f.line, 0.05, (c) => c.ellipse(s * 0.62, -0.2, 0.08, 0.05, 0, 0, TAU));
    p.form(f.steel, tub(-0.24, 0.24, 0.62, 0.3), p.rim, f.line);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 9; i++) p.disc(f.dark, -0.48 + i * 0.12 + (j % 2) * 0.06, -0.15 + j * 0.07, 0.022);
    p.limb(light(p.look, f.steel, 0.4), [[-0.62, -0.24], [0.62, -0.24]], [0.026, 0.026], p.rim, f.line);
    // The leak
    for (const [x, d] of [[-0.42, 0.05], [0.44, 0.04]]) p.stroke(f.milk, 0.02, (c) => {
      c.moveTo(x, -0.08);
      c.quadraticCurveTo(x + Math.sign(x) * 0.16, -0.14, x + Math.sign(x) * 0.24, d);
    });
  },
  (p, f) => { // Salad bowl
    p.form(f.wood, tub(-0.24, 0.24, 0.62, 0.26), p.rim, f.line);
    for (const [y, k] of [[-0.14, 0.52], [-0.05, 0.46]]) p.curve(lerpColor(f.wood, f.line, 0.3), 0.014, [[-k, y], [0, y + 0.03], [k, y]]);
    for (const x of [-0.5, -0.3, 0.34, 0.52]) p.blob(f.leaf, [[x - 0.12, -0.22], [x - 0.08, -0.34], [x, -0.29], [x + 0.08, -0.36], [x + 0.13, -0.22]], p.rim, f.line);
    p.limb(light(p.look, f.wood, 0.3), [[-0.62, -0.23], [0.62, -0.23]], [0.03, 0.03], p.rim, f.line);
  },
  (p, f, color) => { // Tea cup
    p.stroke(f.line, 0.11, (c) => c.ellipse(-0.56, -0.08, 0.15, 0.12, 0.3, 0, TAU));
    p.stroke(f.milk, 0.065, (c) => c.ellipse(-0.56, -0.08, 0.15, 0.12, 0.3, 0, TAU));
    p.form(f.milk, tub(-0.28, 0.26, 0.56, 0.26), p.rim, f.line);
    p.clip(tub(-0.28, 0.26, 0.56, 0.26), () => {
      p.flat(color, -0.6, -0.24, 1.2, 0.05);
      for (let i = 0; i < 6; i++) p.poly(color, starOf(6, 0.056, 0.026, -0.42 + i * 0.17, -0.1), 0);
    });
  },
  (p, f, color) => { // Fluted cake tin
    const n = 11;
    for (let i = 0; i < n; i++) {
      const [a, b] = [mix(-0.62, 0.62, i / n), mix(-0.62, 0.62, (i + 1) / n)];
      p.form(i % 2 ? color : light(p.look, color, 0.35), (c) => {
        c.moveTo(a, -0.24);
        c.lineTo(b, -0.24);
        c.lineTo(b * 0.76, 0.2);
        c.lineTo(a * 0.76, 0.2);
        c.closePath();
      }, 0.014, f.line);
    }
    p.limb(light(p.look, color, 0.5), [[-0.65, -0.24], [0.65, -0.24]], [0.03, 0.03], p.rim, f.line);
  },
  (p, f, color) => { // The box it came in
    p.poly(lerpColor(f.wood, f.milk, 0.5), [[-0.66, -0.2], [-0.9, -0.42], [-0.86, -0.46], [-0.6, -0.26]], p.rim, f.line);
    p.poly(lerpColor(f.wood, f.milk, 0.62), [[-0.66, -0.24], [0.66, -0.24], [0.6, 0.2], [-0.6, 0.2]], p.rim, f.line);
    p.facet(color, [-0.65, -0.16], [0.65, -0.16], [0.638, -0.08], [-0.638, -0.08]);
    for (const x of [-0.4, 0, 0.4]) p.facet(color, [x - 0.07, -0.03], [x + 0.07, -0.03], [x, 0.1]);
  },
  (p, f) => { // A chopping board and two bottles
    for (const x of [-0.34, 0.3]) {
      p.box(lerpColor(f.green, f.milk, 0.2), x - 0.24, -0.1, 0.4, 0.17, 0.08, p.rim, f.line);
      p.box(f.wood, x + 0.15, -0.06, 0.11, 0.08, 0.02, p.rim, f.line);
    }
    p.box(light(p.look, f.wood, 0.25), -0.68, -0.2, 1.3, 0.11, 0.05, p.rim, f.line);
    p.limb(light(p.look, f.wood, 0.25), [[0.62, -0.145], [0.82, -0.15]], [0.045, 0.05], p.rim, f.line);
    p.disc(f.line, 0.79, -0.15, 0.02);
    for (const x of [-0.5, -0.2, 0.16, 0.42]) p.line(lerpColor(f.wood, f.line, 0.25), 0.014, [x, -0.16], [x + 0.16, -0.14]);
  },
  (p, f, color) => { // Sauce boat, born for this
    p.stroke(f.line, 0.09, (c) => c.arc(-0.56, -0.16, 0.13, 0.3 * Math.PI, 1.7 * Math.PI));
    p.stroke(f.milk, 0.05, (c) => c.arc(-0.56, -0.16, 0.13, 0.3 * Math.PI, 1.7 * Math.PI));
    const body: Trace = (c) => {
      c.moveTo(-0.54, -0.26);
      c.quadraticCurveTo(0.2, -0.16, 0.86, -0.42);
      c.bezierCurveTo(0.7, -0.06, 0.4, 0.24, 0.16, 0.24);
      c.lineTo(-0.2, 0.24);
      c.bezierCurveTo(-0.5, 0.2, -0.6, -0.02, -0.54, -0.26);
    };
    p.form(f.milk, body, p.rim, f.line);
    p.clip(body, () => p.stroke(color, 0.045, (c) => {
      c.moveTo(-0.6, -0.17);
      c.quadraticCurveTo(0.2, -0.07, 0.86, -0.34);
    }));
    portholes(p, f, [-0.26, 0.04], -0.03, 0.05);
  },
  (p, f, color) => { // Measuring jug
    p.stroke(f.line, 0.1, (c) => c.arc(-0.56, -0.08, 0.14, 0.45 * Math.PI, 1.5 * Math.PI));
    p.stroke(color, 0.06, (c) => c.arc(-0.56, -0.08, 0.14, 0.45 * Math.PI, 1.5 * Math.PI));
    p.form(lerpColor(f.steel, f.milk, 0.55), (c) => {
      c.moveTo(-0.54, -0.28);
      c.lineTo(0.54, -0.28);
      c.lineTo(0.68, -0.34);
      c.lineTo(0.52, -0.1);
      c.lineTo(0.46, 0.22);
      c.lineTo(-0.48, 0.22);
      c.closePath();
    }, p.rim, f.line);
    for (let i = 0; i < 4; i++) p.line(color, 0.02, [-0.34, -0.2 + i * 0.06], [i % 2 ? -0.24 : -0.14, -0.2 + i * 0.06]);
    p.poly(color, starOf(5, 0.09, 0.04, 0.16, -0.08), 0);
  },
  (p, f, color) => { // Oven glove
    p.form(color, (c) => traceSmooth(c, [[-0.66, -0.26], [-0.2, -0.23], [0.3, -0.27], [0.4, -0.44], [0.54, -0.46], [0.58, -0.24], [0.78, -0.1], [0.7, 0.14], [0.2, 0.22], [-0.6, 0.18]]), p.rim, f.line);
    p.box(f.milk, -0.76, -0.29, 0.18, 0.5, 0.05, p.rim, f.line);
    for (let i = 0; i < 5; i++) for (const s of [-1, 1]) p.line(light(p.look, color, 0.5), 0.016, [-0.44 + i * 0.22, -0.16], [-0.44 + i * 0.22 + s * 0.11, 0.06]);
  },
  (p, f, color) => { // Egg box with passengers
    for (const [i, x] of [-0.44, -0.15, 0.15, 0.44].entries()) if (i !== 1) p.ball(i % 2 ? f.milk : lerpColor(f.crust, f.milk, 0.5), x, -0.24, 0.1, 0.13, 0, p.rim, f.line);
    p.form(lerpColor(color, f.steel, 0.6), (c) => {
      c.moveTo(-0.62, -0.2);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.465 + i * 0.31, -0.1, -0.31 + i * 0.31, -0.2);
      c.lineTo(0.54, 0.2);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.405 - i * 0.27, 0.12, 0.27 - i * 0.27, 0.2);
      c.closePath();
    }, p.rim, f.line);
    for (const x of [-0.31, 0, 0.31]) p.line(lerpColor(f.line, f.steel, 0.4), 0.014, [x, -0.18], [x * 0.88, 0.1]);
  },
];

/** An olive is the wheel. */
const wheel = (pen: Pen, f: Pantry, x: number, y: number) => {
  pen.limb(f.wood, [[x, y], [x + 0.01, -0.1]], [0.018, 0.022], pen.rim, f.line);
  for (let i = 0; i < 6; i++) pen.limb(light(pen.look, f.wood, 0.45), [[x, y], polar(0.125, (i / 6) * TAU + 0.2, x, y)], [0.013, 0.017], pen.rim * 0.8, f.line);
  pen.at(x, y, 0.09, (p) => TOPPINGS[2](p, f), 0, false, 0.14);
};

interface Crew {
  wear: (child?: boolean) => Wear;
  roll: number;
}

const HELD: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.6], [0.2, -0.6]], feet: [[-0.07, 0], [0.07, 0]] };

function sailor(pen: Pen, f: Pantry, wear: Wear, x: number, size: number, pose: Partial<Pose>, extra: Extras = {}, mirror = false) {
  const { look } = pen;
  const hat = wear.style % 3 === 0 ? sailorCap(light(look, f.milk, 0.2), wear.top) : wear.style % 3 === 1 ? headScarf(wear.extra, f.milk) : wear.style % 5 === 0 ? strawHat(f.yellow, f.red) : undefined;
  pen.at(x, 0.1, size, (p) => drawPerson(p, wear, { ...HELD, ...pose }, { hat, ...extra }), 0, mirror, 0.028);
}

function gull(pen: Pen, f: Pantry, x: number, y: number, size: number, dive: number, mirror: boolean, loot: number) {
  pen.at(x, y, size, (p) => {
    const white = light(p.look, f.milk, 0.5);
    const grey = lerpColor(white, f.steel, 0.5);
    p.form(grey, (c) => {
      c.moveTo(-0.06, -0.08);
      c.bezierCurveTo(-0.1, -0.5, -0.42, -0.74, -0.86, -0.7);
      c.bezierCurveTo(-0.6, -0.56, -0.5, -0.3, -0.34, 0.02);
      c.closePath();
    }, p.rim, f.line);
    p.facet(f.dark, [-0.86, -0.7], [-0.66, -0.71], [-0.6, -0.56]);
    p.form(white, (c) => {
      c.moveTo(-0.72, 0.08);
      c.lineTo(-0.66, 0.2);
      c.bezierCurveTo(-0.3, 0.34, 0.2, 0.26, 0.42, 0.06);
      c.bezierCurveTo(0.62, 0.02, 0.62, -0.24, 0.42, -0.24);
      c.bezierCurveTo(0.24, -0.24, 0.2, -0.1, 0.02, -0.08);
      c.bezierCurveTo(-0.2, -0.06, -0.4, 0.04, -0.72, 0.08);
    }, p.rim, f.line);
    p.form(white, (c) => {
      c.moveTo(0.12, -0.04);
      c.bezierCurveTo(0.2, -0.46, 0.02, -0.92, -0.4, -1.1);
      c.bezierCurveTo(-0.3, -0.8, -0.38, -0.36, -0.26, 0.04);
      c.quadraticCurveTo(-0.06, 0.12, 0.12, -0.04);
    }, p.rim, f.line);
    p.facet(f.dark, [-0.4, -1.1], [-0.2, -0.99], [-0.31, -0.84]);
    p.poly(f.yellow, [[0.54, -0.18], [0.8, -0.1], [0.77, -0.04], [0.54, -0.04]], p.rim, f.line);
    p.disc(f.line, 0.44, -0.13, 0.034);
    if (loot < 0.6) p.at(0.82, -0.02, 0.15, (t) => TOPPINGS[[0, 7, 9, 3][Math.floor(loot * 6.6) % 4]](t, f), 0.3, false, 0.13);
  }, dive, mirror, 0.045);
}

function island(pen: Pen, f: Pantry) {
  const { look } = pen;
  // A crust that nobody wanted
  pen.form(f.crust, (c) => {
    c.moveTo(-0.92, 0.1);
    c.bezierCurveTo(-0.9, -0.3, -0.5, -0.46, 0, -0.46);
    c.bezierCurveTo(0.5, -0.46, 0.9, -0.3, 0.92, 0.1);
    c.closePath();
  }, pen.rim, f.line);
  pen.form(light(look, f.crust, 0.36), (c) => {
    c.moveTo(-0.7, -0.12);
    c.bezierCurveTo(-0.5, -0.38, 0.5, -0.38, 0.7, -0.12);
    c.bezierCurveTo(0.4, -0.28, -0.4, -0.28, -0.7, -0.12);
  }, 0);
  for (const [x, y, r] of [[-0.5, -0.1, 0.05], [-0.1, -0.2, 0.06], [0.42, -0.12, 0.05], [0.72, 0.0, 0.04], [0.14, -0.04, 0.05]]) pen.disc(f.burnt, x, y, r, r * 0.55);
  // Bread stick palm with basil leaves and olives
  pen.limb(f.wood, [[0.08, -0.4], [0.2, -0.76], [0.12, -1.14]], [0.05, 0.038, 0.034], pen.rim, f.line);
  for (let i = 1; i < 6; i++) pen.line(lerpColor(f.wood, f.line, 0.35), 0.016, [0.1 + Math.sin(i * 0.55) * 0.07, -0.4 - i * 0.12], [0.18 + Math.sin(i * 0.55) * 0.07, -0.43 - i * 0.12]);
  for (const [a, s] of [[-2.7, 0.3], [-0.4, 0.3], [-2.1, 0.32], [-1.05, 0.32], [0.3, 0.26], [2.9, 0.26]]) pen.at(...polar(s * 0.9, a, 0.12, -1.12), s, (p) => TOPPINGS[3](p, f), a + 0.1, false, 0.05);
  for (const [x, y] of [[0.04, -1.06], [0.2, -1.05], [0.12, -1.0]]) {
    pen.ball(f.dark, x, y, 0.055, 0.048, 0, pen.rim, f.line);
    pen.disc(f.red, x + 0.012, y + 0.01, 0.016);
  }
}

function castaway(pen: Pen, f: Pantry, crew: Crew) {
  island(pen, f);
  pen.at(-0.4, -0.3, 0.5, (p) => drawPerson(p, crew.wear(), { ...HELD, hands: [[-0.24, -1.06], [0.24, -1.04]], arms: [-1, 1], face: 0, mood: 'laugh' }), 0, false, 0.028);
  pen.at(0.56, -0.42, 0.13, (p) => TOPPINGS[1](p, f), 0, false, 0.12);
}

// scheme-mode: semantic — bg tints the sea, foregrounds for toppings, hulls and clothes
export const pizzaSliceSails: PatternGenerator = {
  name: 'pizza-slice-sails',
  displayName: 'Pizza Slice Sails',
  description:
    'A fleet of pots, pans and tea cups sails under curved slices of pizza. Mushrooms are portholes, an olive is the wheel, cheese threads are ropes, gulls steal toppings and one captain has eaten the sail and rows.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sliceSize = getParam(options, paramDefs, 'sliceSize');
    const toppings = getParam(options, paramDefs, 'toppings');
    const sea = getParam(options, paramDefs, 'sea');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 52);
    const [slideX, slideY, windRoll, firstHull, firstMenu, hullStep, menuStep, firstOdd] = rolls(forkRand(rand), 8);
    const boatAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const birdAt = forkPlaces(rand);
    const waveAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    // One wind for the whole picture
    ctx.scale(windRoll < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.62, 1.12];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.4];

    const line = lerpColor(ink, look.brights[0], 0.05);
    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const milk = lerpColor(pale, near(look, 45, 0.85), single ? 0 : 0.08);
    const wood = tone(30, 0.46, 0.46);
    const f: Pantry = {
      cheese: tone(47, 0.8, 0.86),
      sauce: tone(8, 0.46, 0.4),
      crust: lerpColor(tone(32, 0.62, 0.66), milk, single ? 0 : 0.2),
      burnt: lerpColor(tone(24, 0.36, 0.36), ink, 0.05),
      green: tone(120, 0.5, 0.5),
      leaf: tone(145, 0.4, 0.3),
      red: tone(4, 0.44, 0.34),
      pink: tone(14, 0.64, 0.62),
      purple: tone(312, 0.38, 0.28),
      yellow: tone(52, 0.84, 0.94),
      dark: lerpColor(ink, pale, 0.14),
      milk,
      steel: lerpColor(ink, pale, 0.62),
      wood,
      line,
    };
    const water = single ? look.brights[0] : near(look, 205, 0.5);
    const seas = night
      ? [0.18, 0.27, 0.35].map((level) => toned(look, lerpColor(bg, water, 0.6), level))
      : single ? [0.42, 0.54, 0.66].map((by) => lerpColor(ink, pale, by)) : [0.4, 0.52, 0.63].map((level) => toned(look, water, level));
    const colors = look.brights.map((color) => toned(look, color, 0.5));
    const reach = halfX + 0.2;

    /** Water line of a row, with pointed crests. `lift` moves the second line of waves. */
    const swell = (row: number, x: number, lift: number) => {
      const [phase, long] = rolls(waveAt(row, lift), 2);
      const length = 0.62 + long * 0.16;
      const crest = 1 - 2 * Math.abs(Math.sin((x / length + phase) * Math.PI)) ** 0.8;
      return -crest * (0.02 + sea * 0.075) + Math.sin(x * 1.1 + phase * 7) * (0.02 + sea * 0.05);
    };
    const step = Math.max(0.02, 2 / unit);
    const band = (row: number, y: number, lift: number, color: string) => {
      const foam = lerpColor(color, milk, night ? 0.5 : 0.75);
      pen.form(color, (c) => {
        c.moveTo(-reach, y + down);
        for (let x = -reach; x <= reach + step; x += step) c.lineTo(x, y + swell(row, x, lift));
        c.lineTo(reach, y + down);
        c.closePath();
      }, 0.05, foam);
      // Strokes that follow the wave
      for (let i = Math.floor((-halfX - 0.3) / 0.42); i * 0.42 < halfX + 0.3; i++) {
        const [dx, dy, long] = rolls(waveAt(row, lift, i), 3);
        const x = (i + dx) * 0.42;
        const drop = 0.09 + dy * 0.16;
        pen.stroke(lerpColor(color, milk, 0.34), 0.016, (c) => {
          for (let k = 0; k <= 6; k++) c.lineTo(x + (k / 6) * (0.14 + long * 0.16), y + drop + swell(row, x + (k / 6) * (0.14 + long * 0.16), lift) * 0.7);
        });
      }
    };

    const hullTurn = pick([1, 5, 7, 11], hullStep);
    const menuTurn = pick([1, 5, 7], menuStep);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const y = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      band(row, y - 0.26, 0, seas[wrap(row * 2, 3)]);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [lean, bob, turnRoll, crewRoll, sizeRoll, colorRoll] = rolls(boatAt(row, col), 6);
        if (Math.abs(x) > halfX + 1.2) continue;
        const serial = col + row * 4;
        const own = crewAt(row, col);
        let at = Math.floor(colorRoll * colors.length);
        const hullColor = colors[at];
        const crew: Crew = {
          roll: crewRoll,
          wear: (child = false) => {
            at = (at + 1) % colors.length;
            const wear = wearOf(look, own, seas[1], [...colors.slice(at), ...colors.slice(0, at)]);
            return { ...wear, child, beard: child ? 0 : wear.beard, legs: 'trousers' };
          },
        };
        const odd = wrap(serial + Math.floor(firstOdd * 9), 9);
        pen.at(x, y + swell(row, x, 1) * 0.6 + (bob - 0.5) * 0.05, 1, (boat) => {
          if (odd === 4) {
            castaway(boat, f, crew);
            return;
          }
          const hull = HULLS[wrap(serial * hullTurn + Math.floor(firstHull * 12), 12)];
          const menu = MENUS[wrap(serial * menuTurn + Math.floor(firstMenu * 12), 12)];
          const size = sliceSize * (0.98 + sizeRoll * 0.12);
          const boom = -0.5;
          const mast: Dot = [0.14 * size, boom - 1.22 * size];
          if (odd === 0) {
            // The sail was delicious. Now there are only spoons.
            boat.limb(f.crust, [[-0.02, 0], [0.02, -0.62], [0.05, -1.2]], [0.036, 0.03, 0.024], boat.rim, f.line);
            boat.limb(f.crust, [[-0.42, -0.98], [0, -0.92], [0.42, -0.99]], [0.05, 0.064, 0.05], boat.rim, f.line);
            boat.poly(f.cheese, [[-0.36, -0.9], [0.36, -0.9], [0.28, -0.82], [0.14, -0.86], [0.02, -0.78], [-0.14, -0.85], [-0.26, -0.8]], boat.rim, f.line);
            for (const [cx, cy] of [[-0.5, -0.7], [0.36, -0.62], [0.52, -0.82], [-0.3, -0.62]]) boat.disc(f.crust, cx, cy, 0.022, 0.016);
            const rower = crew.wear();
            sailor(boat, f, { ...rower, build: 1.3 }, -0.06, 0.62, { hands: [[-0.34, -0.5], [0.34, -0.5]], face: 0, mood: 'puff' }, {
              held: [
                (p) => {
                  p.limb(f.wood, [[0.1, -0.1], [-0.5, 0.46]], [0.022, 0.022], p.rim, f.line);
                  p.ball(f.wood, -0.58, 0.54, 0.09, 0.14, 0.8, p.rim, f.line);
                },
                (p) => {
                  p.limb(f.wood, [[-0.1, -0.1], [0.5, 0.46]], [0.022, 0.022], p.rim, f.line);
                  p.ball(f.wood, 0.58, 0.54, 0.09, 0.14, -0.8, p.rim, f.line);
                },
              ],
            });
            hull(boat, f, hullColor);
            return;
          }
          // Ropes of cheese, a mast of bread
          const rope = (to2: Dot, sag: number) => {
            const mid: Dot = [(mast[0] + to2[0]) / 2 - sag, (mast[1] + to2[1]) / 2 + Math.abs(sag)];
            boat.curve(line, 0.052, [mast, mid, to2]);
            boat.curve(f.cheese, 0.03, [mast, mid, to2]);
          };
          rope([-0.62, -0.2], 0.05);
          rope([0.78, -0.26], -0.06);
          boat.limb(f.crust, [[-0.1, -0.05], [-0.02, boom - 0.5], [mast[0], mast[1] - 0.08]], [0.034, 0.03, 0.022], boat.rim, f.line);
          boat.at(0, boom, size, (p) => slice(p, f, menu, toppings, turnRoll));
          // A pennant, plain and small
          boat.poly(hullColor, [[mast[0], mast[1] - 0.09], [mast[0] + 0.24, mast[1] - 0.03], [mast[0], mast[1] + 0.03]], boat.rim, f.line);
          const helm = crew.wear();
          if (crewRoll < 0.72) {
            wheel(boat, f, 0.36, -0.36);
            sailor(boat, f, helm, 0.16, 0.6, { hands: [[0.22, -0.72], [0.28, -0.6]], face: 0.7, mood: crewRoll < 0.3 ? 'happy' : 'smile' });
          } else sailor(boat, f, helm, 0.26, 0.6, { hands: [[0.12, -0.6], [0.24, -0.98]], arms: [1, -1], face: 0.7, mood: 'smile' }, { // On the lookout, a hand over the eyes
            held: [null, null],
          });
          const second = crew.wear(crewRoll > 0.5);
          sailor(boat, f, second, -0.3, second.child ? 0.5 : 0.6, crewRoll < 0.4 ? { hands: [[-0.36, -0.86], [-0.3, -0.7]], arms: [1, 1], face: -0.7, mood: 'happy' } : { hands: [[-0.26, -1.0], [0.2, -0.5]], arms: [-1, -1], face: 0, mood: 'laugh' });
          hull(boat, f, hullColor);
        }, 0.03 + (lean - 0.5) * 0.1 * (0.4 + sea) + 0.05 * sea);
      }
      band(row, y + 0.06, 1, seas[wrap(row * 2 + 1, 3)]);
      // Small things in the water, and gulls that want their share
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [what, dx, dy, dive, side, loot] = rolls(birdAt(row, col), 6);
        if (what < 0.66) gull(pen, f, x + (dx - 0.5) * 0.24, y - 0.62 - dy * 0.24, 0.42 + dive * 0.1, (dive - 0.4) * 0.6, side < 0.55, loot);
        const [bx, by] = [x + (side - 0.5) * 0.5, y + 0.2 + loot * 0.06];
        if (unit > 40) pen.at(bx, by, 0.1, (p) => TOPPINGS[[2, 9, 3, 1, 10][Math.floor(dx * 5)]](p, f), (dive - 0.5) * 0.8, false, 0.13);
        pen.stroke(lerpColor(seas[wrap(row * 2 + 1, 3)], milk, 0.5), 0.018, (c) => c.ellipse(bx, by + 0.07, 0.17, 0.035, 0, 0.1 * Math.PI, 0.9 * Math.PI));
      }
    }
    ctx.restore();
  },
};
