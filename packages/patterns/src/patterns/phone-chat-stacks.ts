import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.7, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chatter', label: 'Chatter', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'waiting', label: 'Waiting', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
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
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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

const nightCap = (color: string, trim: string, way = 1) => (pen: Pen) => {
  pen.form(color, (c) => {
    c.moveTo(-1.04, -0.42);
    c.bezierCurveTo(-1, -1.5, -0.1 * way, -1.9, way * 0.8, -1.62);
    c.quadraticCurveTo(way * 1.7, -1.3, way * 1.66, -0.5);
    c.quadraticCurveTo(way * 1.4, -1, 1.04 * way, -0.86);
    c.lineTo(1.04, -0.42);
    c.quadraticCurveTo(0, -0.7, -1.04, -0.42);
  });
  pen.limb(trim, [[-1.02, -0.42], [0, -0.62], [1.02, -0.42]], [0.17, 0.17, 0.17]);
  pen.ball(trim, way * 1.66, -0.36, 0.27);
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
// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
}
type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';
type Area = readonly [number, number, number, number];

function fursOf(look: Look): Fur[] {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
  const white = lerpColor(pale, tone(40, 0.85, 1), 0.06);
  const [ginger, brown, dark] = [tone(28, 0.62, 0.6), lerpColor(tone(22, 0.34, 0.34), ink, 0.15), lerpColor(ink, pale, single ? 0.16 : 0.1)];
  const [grey, sand] = [lerpColor(ink, pale, 0.56), lerpColor(tone(40, 0.74, 0.82), white, 0.35)];
  const line = lerpColor(ink, look.brights[0], 0.05);
  const make = (kind: Fur['kind'], base: string, mark: string, belly = base, tips = base, second = dark): Fur => ({ kind, base, mark, belly, tips, second, line, eye: tone(62, 0.84, 0.95), pink: tone(352, 0.66, 0.7) });
  return [
    make('tabby', ginger, lerpColor(ginger, brown, 0.6), white, white),
    make('patches', white, ginger, white, white),
    make('bib', dark, dark, white, white),
    make('tabby', grey, lerpColor(ink, pale, 0.26), lerpColor(grey, white, 0.7)),
    make('mask', sand, brown, sand, brown),
    make('spots', lerpColor(ginger, white, 0.45), brown, white),
    make('patches', white, dark, white, white, grey),
    make('plain', white, white),
  ];
}

/** Fur with its marks, and shade on the lower side */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.028, 0.021, 0.004], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.028, 0.021, 0.004], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, ringOf(7, (t, i) => polar(1 + (i % 2 ? 0.16 : -0.12), t * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    pen.form(withAlpha(fur.line, 0.15), (c) => {
      c.moveTo(x0 - 0.1, y1 - h * 0.2);
      c.quadraticCurveTo(x0 + w * 0.6, y1 - h * 0.12, x1 + 0.1, y0 + h * 0.3);
      c.lineTo(x1 + 0.1, y1 + 0.1);
      c.lineTo(x0 - 0.1, y1 + 0.1);
    }, 0);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  pen.limb(far ? lerpColor(fur.base, fur.line, 0.2) : fur.base, points, widths, pen.rim, fur.line);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    const end = tail ? -0.92 : 0.1;
    pen.line(fur.mark, 0.034, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], [x + Math.cos(a) * r * end, y + Math.sin(a) * r * end]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * 0.7);
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.3, fur.line);
    for (const k of [0.45, 0.95]) p.line(distinct(fur.tips, [fur.line, pen.look.pale], 95), 0.15, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    pen.form(kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const trace: Trace = (c) => traceSmooth(c, [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]]);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) {
    pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.11, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.11, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.23, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.04, look.ink);
  pen.curve(distinct(muzzle, [look.ink, look.pale], 95), 0.065, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(line, 0.035, [s * 0.68, 0.34 + k * 0.07], [s * 1.4, 0.3 + k * 0.2]);
}
const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, pen.rim / r);

/** From the front, feet at y = 0 */
function catSit(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0], tail = true) {
  if (tail) furLimb(pen, fur, [[0.22, -0.08], [0.5, -0.03], [0.68, -0.14], [0.6, -0.3]], [0.06, 0.06, 0.055, 0.03], true);
  pelt(pen, fur, [[0, -0.74], [0.18, -0.64], [0.28, -0.4], [0.35, -0.12], [0.26, 0], [-0.26, 0], [-0.35, -0.12], [-0.28, -0.4], [-0.18, -0.64]], [-0.36, -0.76, 0.36, 0.02], false, () => {
    if (fur.belly !== fur.base) pen.disc(fur.belly, 0, -0.42, 0.13, 0.24);
  });
  for (const s of [-1, 1]) {
    pen.curve(fur.line, 0.014, [[s * 0.2, -0.27], [s * 0.31, -0.18], [s * 0.3, -0.05]]);
    paw(pen, fur, s * 0.25, -0.035, 0.05);
  }
  for (const s of [-1, 1]) {
    furLimb(pen, fur, [[s * 0.09, -0.46], [s * 0.085, -0.24], [s * 0.075, -0.06]], [0.066, 0.056, 0.052]);
    paw(pen, fur, s * 0.07 - 0.01, -0.035);
  }
  headAt(pen, fur, 0, -0.84, 0.23, mood, 0, gaze);
}

// ── What stands in the balloons. Every picture fits into a field of 1.1 × 0.6. ─────────

interface Things {
  yellow: string;
  red: string;
  blue: string;
  green: string;
  pink: string;
  wood: string;
  grey: string;
  white: string;
  line: string;
  furs: readonly Fur[];
}
type Message = (pen: Pen, t: Things, k: number) => void;

const eyes = (pen: Pen, t: Things, x: number, y: number, gap: number, r: number) => {
  for (const s of [-1, 1]) pen.disc(t.line, x + s * gap, y, r, r * 1.2);
};
const catPicture: Message = (p, t, k) => {
  p.box(t.blue, -0.42, -0.29, 0.84, 0.58, 0.04);
  p.disc(lerpColor(t.blue, t.white, 0.3), 0, 0.02, 0.27);
  headAt(p, t.furs[wrap(k, t.furs.length)], 0, 0.04, 0.21, 'happy');
};
const nineCats: Message = (p, t, k) => {
  for (let i = 0; i < 9; i++) headAt(p, t.furs[wrap(k + 1 + i * 3, t.furs.length)], (i % 3) * 0.32 - 0.32, Math.floor(i / 3) * 0.285 - 0.27, 0.115, (['happy', 'keen', 'calm', 'sleep'] as const)[(i * 3) % 4], (i % 2 ? 1 : -1) * 0.08);
};
const waitingBirds: Message = (p, t) => {
  p.curve(t.line, 0.02, [[-0.44, 0.13], [0, 0.18], [0.44, 0.13]]);
  for (let i = 0; i < 3; i++) {
    const [x, y] = [(i - 1) * 0.28, i === 1 ? 0.03 : -0.01];
    p.at(x, y, 0.13, (b) => {
      const color = [t.blue, t.red, t.green][i];
      for (const s of [-1, 1]) b.line(t.line, 0.12, [s * 0.3, 0.8], [s * 0.3, 1.2]);
      b.poly(color, [[-0.7, -0.1], [-1.4, 0.3], [-0.7, 0.55]]);
      b.ball(color, 0, 0, 1);
      b.disc(lerpColor(color, t.white, 0.55), 0.16, 0.42, 0.56, 0.44);
      b.poly(t.yellow, [[0.84, -0.4], [1.42, -0.12], [0.88, 0.12]]);
      b.disc(t.white, 0.42, -0.3, 0.26);
      b.disc(t.line, 0.48, -0.28, 0.14);
    }, 0, i === 2);
  }
};
const cake: Message = (p, t) => {
  p.ball(t.white, -0.08, 0.24, 0.4, 0.06);
  p.poly(lerpColor(t.wood, t.yellow, 0.5), [[-0.36, -0.1], [0.24, -0.1], [0.24, 0.2], [-0.36, 0.2]]);
  p.flat(t.red, -0.35, 0.02, 0.58, 0.06);
  p.blob(t.pink, [[-0.4, -0.18], [-0.08, -0.22], [0.28, -0.18], [0.27, -0.02], [0.17, 0.02], [0.08, -0.05], [-0.04, 0.03], [-0.16, -0.05], [-0.28, 0.02], [-0.39, -0.05]]);
  p.ball(t.red, -0.08, -0.25, 0.065);
  p.limb(t.grey, [[0.44, 0.27], [0.42, -0.04]], [0.024, 0.02]);
  p.box(t.grey, 0.35, -0.1, 0.14, 0.07, 0.02);
  for (const x of [0.36, 0.41, 0.46]) p.box(t.grey, x, -0.24, 0.022, 0.16, 0.008);
};
const crumbs: Message = (p, t) => {
  p.ball(t.white, 0, 0.06, 0.4, 0.19);
  p.ball(lerpColor(t.white, t.line, 0.1), 0, 0.05, 0.27, 0.12, 0, 0);
  for (const [x, y] of [[-0.12, 0.04], [0.02, 0.09], [0.1, 0.02], [-0.02, -0.01], [0.17, 0.08]]) p.disc(t.wood, x, y, 0.026, 0.02);
  p.ball(t.red, -0.22, -0.18, 0.05);
};
const oldAnswer: Message = (p, t) => {
  // One week late: the web is ready and the beard is long
  p.stroke(lerpColor(t.line, t.white, 0.45), 0.012, (c) => {
    for (const a of [0.1, 0.55, 1.0, 1.45]) {
      c.moveTo(-0.52, -0.42);
      c.lineTo(...polar(0.36, a, -0.52, -0.42));
    }
    for (const r of [0.13, 0.22, 0.31]) for (const [i, a] of [0.1, 0.55, 1.0, 1.45].entries()) {
      const [x, y] = polar(r, a, -0.52, -0.42);
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
  });
  const hair = lerpColor(t.white, t.line, 0.2);
  p.blob(hair, [[-0.32, -0.12], [-0.16, -0.06], [0, -0.1], [0.16, -0.06], [0.32, -0.12], [0.3, 0.2], [0.16, 0.36], [0.08, 0.32], [0, 0.46], [-0.09, 0.32], [-0.18, 0.36], [-0.3, 0.2]]);
  for (const x of [-0.16, 0, 0.16]) p.curve(t.line, 0.014, [[x, 0.1], [x * 0.9 + 0.02, 0.2], [x * 0.8, 0.28]]);
  for (const s of [-1, 1]) {
    p.form(hair, (c) => {
      c.moveTo(0, -0.1);
      c.bezierCurveTo(s * 0.1, -0.2, s * 0.24, -0.02, s * 0.32, -0.12);
      c.bezierCurveTo(s * 0.26, 0.06, s * 0.08, 0.06, 0, -0.1);
    });
    p.blob(hair, [[s * 0.06, -0.33], [s * 0.17, -0.39], [s * 0.27, -0.31], [s * 0.16, -0.32]]);
    p.disc(t.line, s * 0.15, -0.23, 0.032, 0.036);
  }
  p.ball(t.red, 0, -0.14, 0.06);
};
const vase: Message = (p, t) => {
  p.poly(t.blue, [[-0.3, 0.24], [-0.34, 0.0], [-0.24, -0.08], [-0.17, 0.02], [-0.08, -0.06], [0.0, 0.05], [0.06, 0.24]]);
  p.poly(t.blue, [[0.16, 0.22], [0.2, 0.06], [0.36, 0.2]]);
  p.poly(t.blue, [[0.08, 0.02], [0.2, -0.06], [0.18, -0.16]]);
  p.curve(t.white, 0.03, [[-0.3, 0.13], [-0.14, 0.17], [0.02, 0.13]]);
  p.limb(t.green, [[0.06, 0.24], [0.3, 0.02], [0.4, -0.08]], [0.016, 0.014]);
  for (let i = 0; i < 5; i++) p.ball(t.red, ...polar(0.07, (i / 5) * TAU, 0.42, -0.13), 0.055);
  p.ball(t.yellow, 0.42, -0.13, 0.04);
};
const innocent: Message = (p, t, k) => {
  const fur = t.furs[wrap(k * 3 + 2, t.furs.length)];
  p.at(-0.02, 0.29, 0.56, (q) => catSit(q, fur, 'calm', [0.7, -0.5]), 0, false, 0.03);
  for (const [x, y, s] of [[0.34, -0.16, 0.05], [0.42, 0.0, 0.036]]) {
    p.disc(t.line, x, y, s * 0.7, s * 0.5);
    p.line(t.line, 0.018, [x + s * 0.6, y], [x + s * 0.6, y - s * 2.4]);
  }
};
const umbrella: Message = (p, t) => {
  for (const [x, y] of [[-0.42, -0.2], [-0.36, 0.06], [0.42, -0.18], [0.38, 0.1], [-0.18, -0.27], [0.2, -0.27]]) p.blob(t.blue, [[x, y - 0.06], [x + 0.03, y + 0.02], [x, y + 0.045], [x - 0.03, y + 0.02]]);
  p.curve(t.wood, 0.034, [[0, -0.1], [0, 0.2], [0.05, 0.27], [0.1, 0.2]]);
  p.form(t.red, (c) => {
    c.moveTo(-0.32, 0.04);
    c.bezierCurveTo(-0.28, -0.3, 0.28, -0.3, 0.32, 0.04);
    for (const x of [0.107, -0.107, -0.32]) c.quadraticCurveTo(x + 0.107, -0.05, x, 0.04);
  });
  p.form(t.white, (c) => {
    c.moveTo(-0.107, 0.04);
    c.quadraticCurveTo(-0.09, -0.16, 0, -0.215);
    c.quadraticCurveTo(0.09, -0.16, 0.107, 0.04);
    c.quadraticCurveTo(0, -0.05, -0.107, 0.04);
  });
};
const sunny: Message = (p, t) => {
  p.poly(lerpColor(t.yellow, t.red, 0.35), starOf(12, 0.3, 0.21, 0, 0));
  p.ball(t.yellow, 0, 0, 0.2);
  for (const s of [-1, 1]) p.box(t.line, s * 0.085 - 0.065, -0.08, 0.13, 0.085, 0.03);
  p.line(t.line, 0.02, [-0.18, -0.06], [0.18, -0.06]);
  p.arc(t.line, 0.022, 0, 0.05, 0.08, 0.3, Math.PI - 0.3);
};
const thirsty: Message = (p, t) => {
  p.poly(t.wood, [[-0.16, 0.06], [0.16, 0.06], [0.11, 0.28], [-0.11, 0.28]]);
  p.limb(t.green, [[0, 0.06], [-0.02, -0.16], [0.12, -0.24], [0.24, -0.1]], [0.02, 0.018, 0.016, 0.016]);
  p.blob(t.green, [[-0.01, -0.02], [-0.16, -0.06], [-0.24, 0.05], [-0.1, 0.04]]);
  for (let i = 0; i < 6; i++) p.ball(t.yellow, ...polar(0.075, (i / 6) * TAU, 0.27, -0.04), 0.045);
  p.ball(t.line, 0.27, -0.04, 0.045);
};
const watering: Message = (p, t) => {
  p.limb(t.blue, [[0.0, 0.14], [-0.24, 0.0], [-0.32, -0.12]], [0.05, 0.035, 0.03]);
  p.ball(t.blue, -0.33, -0.15, 0.08, 0.04, -0.6);
  p.arc(t.blue, 0.045, 0.25, 0.04, 0.12, -Math.PI / 2, Math.PI / 2);
  p.poly(t.blue, [[-0.06, -0.12], [0.24, -0.12], [0.28, 0.25], [-0.1, 0.25]]);
  p.flat(t.white, -0.07, 0.05, 0.33, 0.06);
  for (const [x, y] of [[-0.42, -0.02], [-0.36, 0.08], [-0.46, 0.14], [-0.4, 0.24]]) p.disc(t.blue, x, y, 0.02, 0.032);
};
const sunflower: Message = (p, t) => {
  p.limb(t.green, [[0, 0.42], [0, 0.1]], [0.03, 0.03]);
  for (const s of [-1, 1]) p.blob(t.green, [[0, 0.4], [s * 0.14, 0.24], [s * 0.36, 0.22], [s * 0.22, 0.38]]);
  for (let i = 0; i < 14; i++) p.ball(t.yellow, ...polar(0.24, (i / 14) * TAU, 0, -0.1), 0.115, 0.055, (i / 14) * TAU);
  p.ball(t.wood, 0, -0.1, 0.18);
  eyes(p, t, 0, -0.13, 0.07, 0.022);
  p.arc(t.line, 0.022, 0, -0.1, 0.08, 0.4, Math.PI - 0.4);
};
const ark: Message = (p, t) => {
  p.limb(t.wood, [[0, 0.16], [0, -0.38]], [0.022, 0.018]);
  p.form(t.white, (c) => {
    c.moveTo(0.04, -0.36);
    c.quadraticCurveTo(0.44, -0.16, 0.36, 0.08);
    c.lineTo(0.04, 0.08);
  });
  p.form(t.yellow, (c) => {
    c.moveTo(-0.04, -0.3);
    c.quadraticCurveTo(-0.28, -0.12, -0.3, 0.08);
    c.lineTo(-0.04, 0.08);
  });
  p.form(t.red, (c) => {
    c.moveTo(-0.44, 0.12);
    c.lineTo(0.44, 0.12);
    c.quadraticCurveTo(0.36, 0.34, 0.2, 0.34);
    c.lineTo(-0.24, 0.34);
    c.quadraticCurveTo(-0.4, 0.32, -0.44, 0.12);
  });
  for (const x of [-0.2, 0, 0.2]) p.ball(t.white, x, 0.22, 0.036);
  p.curve(t.blue, 0.04, [[-0.5, 0.36], [-0.34, 0.4], [-0.17, 0.35], [0, 0.4], [0.17, 0.35], [0.34, 0.4], [0.5, 0.36]]);
};
const asleep: Message = (p, t) => {
  for (const s of [-1, 1]) p.arc(t.line, 0.04, s * 0.17, -0.04, 0.08, 0.15 * Math.PI, 0.85 * Math.PI);
  p.disc(t.line, 0, 0.14, 0.05, 0.04);
};
/** Three messages each: the second and the third answer the one below them. `true` needs a tall balloon. */
const CHATS: readonly (readonly [Message, boolean][])[] = [
  [[catPicture, false], [nineCats, true], [innocent, false]],
  [[cake, true], [crumbs, false], [catPicture, false]],
  [[umbrella, false], [sunny, false], [ark, true]],
  [[thirsty, false], [watering, false], [sunflower, true]],
  [[vase, false], [innocent, false], [oldAnswer, true]],
];

// ── The people on the balloons. The floor is at y = 0, the next balloon stands at the left. ─────────

interface Ledge {
  pen: Pen;
  t: Things;
  wear: () => Wear;
  /** Height of the balloon beside this place */
  rise: number;
  accent: string;
}
type Life = (at: Ledge) => void;
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.44], [0.15, -0.44]], feet: [[-0.06, 0], [0.06, 0]], face: 0.2, mood: 'smile' };
const human = (at: Ledge, x: number, y: number, size: number, pose: Partial<Pose>, extra: Extras = {}, child = false) => {
  const wear = at.wear();
  at.pen.at(x, y, size, (p) => drawPerson(p, child ? { ...wear, child: true, beard: 0 } : wear, { ...STAND, ...pose }, extra), 0, false, 0.034);
};
const LIFE: readonly Life[] = [
  (at) => { // Puts up the next small balloon
    human(at, 0, 0, 0.56, { hands: [[-0.2, -1.02], [0.17, -1.02]], arms: [-1, 1], face: -0.3, mood: 'laugh' });
    at.pen.at(0, -0.65, 1, (p) => {
      p.poly(at.t.white, [[0.06, 0.04], [0.16, 0.13], [0.17, 0]]);
      p.box(at.t.white, -0.2, -0.12, 0.4, 0.19, 0.08);
      for (const x of [-0.09, 0, 0.09]) p.disc(at.t.line, x, -0.025, 0.024);
    }, -0.08);
  },
  (at) => { // Climbs to the news
    const top = -at.rise - 0.06;
    for (const x of [-0.13, 0.13]) at.pen.limb(at.t.wood, [[x, 0], [x, top]], [0.018, 0.018]);
    for (let y = -0.09; y > top; y -= 0.125) at.pen.limb(at.t.wood, [[-0.13, y], [0.13, y]], [0.014, 0.014]);
    human(at, 0, -0.14, 0.52, { hands: [[-0.2, -0.98], [0.2, -0.76]], arms: [-1, 1], feet: [[-0.11, -0.12], [0.11, 0.06]], legs: [-1, 1], face: -0.4, mood: 'open' });
  },
  (at) => { // Has sat down on a balloon and reads
    human(at, 0.02, 0.0, 0.56, { hip: [0, -0.07], neck: [0.02, -0.4], hands: [[-0.12, -0.25], [0.1, -0.24]], feet: [[-0.08, 0.17], [0.12, 0.19]], legs: [-1, 1], face: -0.3, nod: 0.2, mood: 'happy' }, { held: [null, (p) => p.box(at.t.line, -0.16, -0.12, 0.12, 0.19, 0.03)] });
  },
  (at) => { // Waits in the armchair with a cup
    const color = distinct(at.accent, [at.t.red, at.t.green, at.t.blue], 80);
    at.pen.box(color, -0.23, -0.42, 0.46, 0.4, 0.09);
    human(at, 0, -0.03, 0.54, { hip: [0, -0.24], neck: [0, -0.58], hands: [[-0.17, -0.3], [0.14, -0.44]], feet: [[-0.09, 0], [0.1, 0]], legs: [-1, 1], face: -0.2, mood: 'calm' }, { held: [null, (p) => p.box(at.t.white, -0.06, -0.12, 0.12, 0.1, 0.02)] });
    for (const s of [-1, 1]) at.pen.box(deep(at.pen.look, color, 0.1), s * 0.22 - 0.055, -0.2, 0.11, 0.2, 0.04);
  },
  (at) => { // Paints the next balloon
    at.pen.box(at.t.red, 0.12, -0.11, 0.13, 0.11, 0.02);
    human(at, 0.02, 0, 0.58, { hands: [[-0.34, -0.72], [0.18, -0.52]], arms: [-1, 1], face: -0.6, mood: 'smile' }, { held: [(p) => {
      p.limb(at.t.wood, [[0.05, 0.12], [-0.02, -0.14]], [0.02, 0.02]);
      p.box(at.t.red, -0.14, -0.24, 0.24, 0.12, 0.04);
    }, null] });
  },
  (at) => { // Grandmother and child wave to the other side
    human(at, -0.11, 0, 0.54, { hands: [[-0.2, -0.5], [0.12, -0.46]], face: 0.3, mood: 'happy' });
    human(at, 0.15, 0, 0.38, { hands: [[-0.16, -0.5], [0.24, -1.0]], arms: [-1, 1], face: 0.3, mood: 'laugh' }, {}, true);
  },
  (at) => { // Sleeps until the answer comes
    human(at, -0.24, -0.04, 0.5, { hip: [0.42, -0.1], neck: [0.12, -0.12], hands: [[0.3, -0.16], [0.36, -0.12]], feet: [[0.82, -0.06], [0.84, -0.02]], face: 0.3, mood: 'snore' }, { hat: nightCap(at.t.red, at.t.white, -1) });
    at.pen.blob(at.t.blue, [[-0.1, -0.13], [0.06, -0.17], [0.2, -0.13], [0.25, 0.0], [-0.1, 0.0]]);
    for (const [x, y, r] of [[0.02, -0.34, 0.024], [0.09, -0.44, 0.036], [0.18, -0.57, 0.05]]) at.pen.ball(at.t.white, x, y, r);
  },
  (at) => { // Brings the letters down by bucket
    human(at, -0.04, 0, 0.56, { hip: [-0.03, -0.44], neck: [0.05, -0.76], hands: [[0.24, -0.6], [0.34, -0.5]], arms: [1, 1], face: 0.7, nod: 0.12, mood: 'puff' });
    at.pen.line(at.t.line, 0.018, [0.12, -0.32], [0.28, -0.24]);
    at.pen.line(at.t.line, 0.018, [0.28, -0.24], [0.29, 0.18]);
    at.pen.box(at.t.white, 0.2, 0.13, 0.13, 0.1, 0.02);
    at.pen.poly(at.t.yellow, [[0.2, 0.18], [0.39, 0.18], [0.36, 0.36], [0.23, 0.36]]);
  },
  (at) => { // Calls over with both hands at the mouth
    human(at, 0, 0, 0.58, { hands: [[-0.1, -0.815], [0.1, -0.815]], arms: [-1, 1], face: 0, mood: 'open' });
    for (const s of [-1, 1]) for (const k of [0, 1]) at.pen.line(at.t.white, 0.024, [s * 0.18, -0.52 - k * 0.09], [s * 0.26, -0.55 - k * 0.12]);
  },
];

// scheme-mode: semantic — bg tints the flat ground, foregrounds for balloons, clothes and drawn messages
export const phoneChatStacks: PatternGenerator = {
  name: 'phone-chat-stacks',
  displayName: 'Phone Chat Stacks',
  description:
    'A long chat grows into crooked towers of balloons, left and right in turn: one cat answered with nine cats, a cake with its fork, three birds that wait as dots, an answer a week late with a beard. Small people live on the balloons and build on.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const chatter = getParam(options, paramDefs, 'chatter');
    const waiting = getParam(options, paramDefs, 'waiting');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 44);
    const [slideX, slideY, firstChat, firstWait, firstLife, firstGround, firstTalk, lean] = rolls(forkRand(rand), 8);
    const blockAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, block] = [2.02, 2.36];
    const offX = (slideX - 0.5) * across;

    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const white = lerpColor(pale, tone(45, 0.9, 1), 0.04);
    const things: Things = {
      yellow: tone(46, 0.78, 0.84),
      red: tone(6, 0.5, 0.38),
      blue: tone(214, 0.46, 0.32),
      green: tone(142, 0.48, 0.42),
      pink: tone(345, 0.7, 0.74),
      wood: tone(28, 0.52, 0.5),
      grey: lerpColor(ink, pale, 0.6),
      white,
      line: lerpColor(ink, look.brights[0], 0.05),
      furs: fursOf(look),
    };
    const suits = look.brights.map((color, i) => toned(look, color, i % 2 ? 0.6 : 0.46));
    const grounds = (single ? [0.36, 0.52, 0.42, 0.58] : [6, 214, 46, 160]).map((hue) => (single ? lerpColor(ink, pale, night ? hue * 0.55 : hue) : night ? toned(look, near(look, hue, 0.4), 0.3) : near(look, hue, hue === 46 ? 0.72 : 0.58)));
    const papers = (single ? [0.78, 0.7] : [46, 200, 345, 140]).map((hue) => (single ? lerpColor(ink, pale, hue) : lerpColor(near(look, hue, 0.8), white, 0.25)));

    const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    const groundOf = (col: number) => grounds[wrap(col + Math.floor(firstGround * grounds.length), grounds.length)];
    for (let col = from; col <= to; col++) pen.flat(groundOf(col), offX + (col - 0.5) * across - 0.01, -halfY - 0.1, across + 0.02, halfY * 2 + 0.2);
    for (let col = from; col <= to; col++) {
      const cx = offX + col * across;
      if (cx + across < -halfX || cx - across > halfX) continue;
      const ground = groundOf(col);
      const paper = distinct(ground, [papers[wrap(col + 1, papers.length)], ...papers], 90);
      const offY = (slideY + col * 0.38) * block;
      const sway = (y: number) => Math.sin(y * 1.25 + col * 2.1 + lean * TAU) * 0.09;

      // The stack, from below to above. Three balloons make one block.
      const stack: { x: number; bottom: number; tall: number; wide: number; side: number; serial: number; message: Message; loud: boolean; turn: number; own: Rand }[] = [];
      for (let row = Math.floor((-halfY - offY) / block) - 1; row <= Math.ceil((halfY - offY) / block) + 1; row++) {
        const own = blockAt(row, col);
        const chat = CHATS[wrap(-row + col * 2 + Math.floor(firstChat * 5), 5)];
        let bottom = offY + row * block;
        for (const [i, [message, big]] of chat.entries()) {
          const serial = -row * 3 + i;
          const mark = wrap((serial + col * 5) * 0.618 + firstWait, 1);
          const waits = mark < waiting * 0.5;
          const loud = waits || wrap((serial + col * 7) * 0.755 + firstTalk, 1) < chatter;
          const [shape, tip] = rolls(own, 2);
          const room = big ? 0.98 : 0.69;
          const tall = (room - 0.05) * (loud ? 1 : 0.8) * mix(0.8, 1, clamp((balloonSize - 0.7) / 0.3, 0, 1));
          const wide = (loud ? 1.22 + shape * 0.12 : 0.76) * balloonSize;
          stack.push({ x: 0, bottom, tall, wide, side: wrap(serial + col, 2) ? 1 : -1, serial, message: waits ? waitingBirds : message, loud, turn: (tip - 0.5) * 0.09, own: crowdAt(serial, col) });
          bottom -= room;
        }
      }
      stack.sort((a, b) => a.serial - b.serial);
      for (const b of stack) b.x = cx + sway(b.bottom) + b.side * (0.96 - b.wide / 2);

      const seen = stack.map((b) => b.bottom > -halfY - 0.6 && b.bottom - b.tall < halfY + 0.6);
      for (const [i, b] of stack.entries()) {
        if (!seen[i]) continue;
        const color = b.side < 0 ? white : paper;
        const middle = b.bottom - b.tall / 2;
        pen.at(b.x, middle, 1, (p) => {
          const [w, h] = [b.wide / 2, b.tall / 2];
          const r = Math.min(0.2, h * 0.7);
          p.form(color, (c) => {
            // The horn sits at the outer lower corner
            c.moveTo(-w + r, -h);
            c.lineTo(w - r, -h);
            c.quadraticCurveTo(w, -h, w, -h + r);
            c.lineTo(w, h - r);
            if (b.side > 0) {
              c.quadraticCurveTo(w, h - 0.02, w + 0.1, h + 0.03);
              c.quadraticCurveTo(w - 0.06, h + 0.05, w - 0.16, h);
            } else c.quadraticCurveTo(w, h, w - r, h);
            c.lineTo(-w + (b.side < 0 ? 0.16 : r), h);
            if (b.side < 0) {
              c.quadraticCurveTo(-w + 0.06, h + 0.05, -w - 0.1, h + 0.03);
              c.quadraticCurveTo(-w, h - 0.02, -w, h - r);
            } else c.quadraticCurveTo(-w, h, -w, h - r);
            c.lineTo(-w, -h + r);
            c.quadraticCurveTo(-w, -h, -w + r, -h);
            c.closePath();
          }, 0.03);
          p.at(0, 0, Math.min(b.wide / 1.2, b.tall / (b.tall > 0.7 ? 0.95 : 0.66)), (q) => (b.loud ? b.message : asleep)(q, things, b.serial + col * 3));
        }, b.turn);
      }
      for (const [i, b] of stack.entries()) {
        const next = stack[i + 1];
        if (!next || !seen[i]) continue;
        // The free part of the balloon's back is where the next one does not stand
        const free = 1.92 - next.wide;
        const x = cx + sway(b.bottom) + b.side * (0.96 - Math.min(free, b.wide) / 2);
        const life = LIFE[wrap(b.serial * 2 + col * 5 + Math.floor(firstLife * 9), 9)];
        pen.at(x, b.bottom - b.tall - 0.012 + b.turn * (x - b.x), 0.98, (p) => life({ pen: p, t: things, wear: () => wearOf(look, b.own, ground, suits), rise: next.tall, accent: ground }), 0, b.side < 0);
      }
    }
    ctx.restore();
  },
};
