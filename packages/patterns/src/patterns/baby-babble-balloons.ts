import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'babble', label: 'Babble', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'families', label: 'Families', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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

// ── Babies. One unit is about as high as a baby that sits. ─────────

interface Baby {
  skin: string;
  hair: string;
  /** 0 a few strands, 1 one curl, 2 two puffs, 3 a fringe, 4 curls, 5 a cap with ears */
  style: number;
  suit: string;
  trim: string;
  line: string;
  white: string;
  /** 0 plain, 1 stripes, 2 dots, 3 a bib */
  cloth: number;
}
type BabyMood = 'talk' | 'laugh' | 'wonder' | 'no' | 'sly';

function babyHead(pen: Pen, b: Baby, x: number, y: number, mood: BabyMood, look = 0, tilt = 0) {
  pen.at(x, y, 0.3, (p) => {
    const { skin, hair, line, white } = b;
    if (b.style === 2) for (const s of [-1, 1]) p.ball(hair, s * 0.78, -0.82, 0.32);
    if (b.style === 4) for (let i = 0; i < 9; i++) p.ball(hair, ...polar(0.9, Math.PI * (1.04 + i * 0.115), 0, -0.1), 0.3);
    if (b.style === 5) for (const s of [-1, 1]) {
      p.ball(b.suit, s * 0.7, -0.92, 0.34);
      p.disc(b.trim, s * 0.7, -0.92, 0.17);
    }
    for (const s of [-1, 1]) p.ball(skin, s * 1.04 - look * 0.1, 0.12, 0.17, 0.2);
    p.blob(skin, [[0, -0.96], [0.72, -0.72], [1.02, -0.06], [0.94, 0.56], [0.46, 0.9], [-0.46, 0.9], [-0.94, 0.56], [-1.02, -0.06], [-0.72, -0.72]]);
    if (b.style === 0) for (const k of [-0.24, 0, 0.24]) p.curve(hair, 0.09, [[k * 0.5, -0.86], [k * 1.2, -1.08], [k * 2.2 + 0.08, -1.2]]);
    if (b.style === 1) p.curve(hair, 0.13, [[-0.1, -0.8], [-0.16, -1.14], [0.16, -1.26], [0.22, -1.02], [0.04, -1.0]]);
    if (b.style > 1) p.form(b.style === 5 ? b.suit : hair, (c) => {
      c.moveTo(-1.04, -0.06);
      c.bezierCurveTo(-1.0, -1.34, 1.0, -1.34, 1.04, -0.06);
      if (b.style === 3) for (let i = 0; i < 5; i++) c.lineTo(0.84 - i * 0.42, i % 2 ? -0.34 : -0.52);
      c.quadraticCurveTo(0, b.style === 5 ? -0.78 : -0.86, -1.04, -0.06);
    });
    const face = distinct(skin, [line, white], 55);
    const s = look * 0.24;
    for (const k of [-1, 1]) {
      const ex = s + k * 0.42;
      p.disc(lerpColor(skin, pen.look.single ? line : near(pen.look, 6, 0.5), 0.26), s * 1.1 + k * 0.62, 0.42, 0.2, 0.15);
      if (mood === 'laugh') p.arc(face, 0.09, ex, 0.12, 0.15, Math.PI * 1.1, Math.PI * 1.9);
      else {
        p.disc(face, ex, 0.04, 0.125, 0.16);
        p.disc(white, ex - 0.03, -0.03, 0.05);
      }
      if (mood === 'no') p.line(face, 0.08, [ex - k * 0.16, -0.18], [ex + k * 0.16, -0.32]);
      if (mood === 'wonder') p.arc(face, 0.07, ex, -0.2, 0.15, Math.PI * 1.2, Math.PI * 1.8);
      if (mood === 'sly' && k > 0) p.line(face, 0.08, [ex - 0.16, -0.2], [ex + 0.18, -0.3]);
    }
    p.disc(lerpColor(skin, line, 0.2), s * 1.3, 0.24, 0.09, 0.07);
    if (mood === 'no') p.arc(face, 0.08, s, 0.66, 0.14, Math.PI * 1.15, Math.PI * 1.85);
    else if (mood === 'sly') p.curve(face, 0.08, [[s - 0.16, 0.5], [s, 0.56], [s + 0.2, 0.46]]);
    else if (mood === 'wonder') p.disc(face, s, 0.52, 0.1, 0.13);
    else p.form(face, (c) => {
      c.moveTo(s - 0.24, 0.42);
      c.quadraticCurveTo(s, 0.48, s + 0.24, 0.42);
      c.quadraticCurveTo(s, 0.92, s - 0.24, 0.42);
    }, 0);
  }, tilt, false, pen.rim / 0.3);
}
/** Marks on the romper, cut off at its edge */
function romper(pen: Pen, b: Baby, points: readonly Dot[]) {
  const shape: Trace = (c) => traceSmooth(c, points);
  pen.form(b.suit, shape);
  pen.clip(shape, () => {
    if (b.cloth === 1) for (let y = -0.62; y < 0.05; y += 0.12) pen.line(b.trim, 0.045, [-0.6, y], [0.6, y]);
    if (b.cloth === 2) for (let j = 0; j < 6; j++) for (let i = -4; i <= 4; i++) pen.disc(b.trim, (i + (j % 2) * 0.5) * 0.14, -0.58 + j * 0.115, 0.028);
  });
}
const babyArm = (pen: Pen, b: Baby, from: Dot, to: Dot, held?: (pen: Pen) => void) => {
  const middle: Dot = [(from[0] + to[0]) / 2 + (to[0] - from[0]) * 0.12, (from[1] + to[1]) / 2 + 0.05];
  if (held) pen.at(to[0], to[1], 1, held);
  pen.ball(b.skin, to[0], to[1], 0.062);
  pen.limb(b.suit, [from, middle, between(middle, to, 0.7)], [0.085, 0.078, 0.066]);
};

type Way = 'sit' | 'crawl' | 'chair' | 'belly' | 'stand';
function baby(pen: Pen, b: Baby, way: Way, mood: BabyMood, held?: (pen: Pen) => void) {
  if (way === 'crawl') {
    pen.limb(b.suit, [[-0.36, -0.26], [-0.3, -0.08], [-0.52, -0.05]], [0.14, 0.1, 0.075]);
    pen.ball(b.trim, -0.58, -0.055, 0.085, 0.07);
    babyArm(pen, b, [0.16, -0.3], [0.1, -0.06]);
    romper(pen, b, [[-0.5, -0.3], [-0.4, -0.5], [-0.12, -0.5], [0.2, -0.52], [0.34, -0.36], [0.2, -0.18], [-0.12, -0.16], [-0.42, -0.14]]);
    babyArm(pen, b, [0.24, -0.32], [0.34, -0.06], held);
    babyHead(pen, b, 0.32, -0.66, mood, 0.5, 0.06);
    return;
  }
  if (way === 'belly') {
    for (const [x, y] of [[-0.62, -0.4], [-0.5, -0.46]]) {
      pen.limb(b.suit, [[-0.34, -0.12], [-0.56, -0.14], [x, y + 0.06]], [0.12, 0.085, 0.07]);
      pen.ball(b.trim, x, y, 0.075, 0.085);
    }
    romper(pen, b, [[-0.46, -0.04], [-0.44, -0.26], [-0.16, -0.32], [0.18, -0.36], [0.3, -0.16], [0.2, 0], [-0.3, 0.01]]);
    babyArm(pen, b, [0.06, -0.2], [0.02, -0.04]);
    babyArm(pen, b, [0.22, -0.2], [0.44, -0.06], held);
    babyHead(pen, b, 0.24, -0.52, mood, 0.4, 0.04);
    return;
  }
  if (way === 'chair') {
    for (const s of [-1, 1]) pen.limb(b.trim, [[s * 0.2, -0.3], [s * 0.36, 0]], [0.036, 0.036]);
    pen.box(b.trim, -0.3, -0.86, 0.6, 0.6, 0.12);
  }
  if (way === 'stand') for (const s of [-1, 1]) {
    pen.limb(b.suit, [[s * 0.11, -0.2], [s * 0.14, -0.05]], [0.1, 0.08]);
    pen.ball(b.trim, s * 0.17, -0.03, 0.1, 0.06);
  }
  const up = way === 'chair' ? -0.24 : way === 'stand' ? -0.1 : 0;
  pen.at(0, up, 1, (p) => {
    romper(p, b, [[0, -0.56], [0.18, -0.48], [0.26, -0.22], [0.24, 0], [-0.24, 0], [-0.26, -0.22], [-0.18, -0.48]]);
    if (way === 'sit') for (const s of [-1, 1]) {
      p.limb(b.suit, [[s * 0.16, -0.1], [s * 0.34, -0.1], [s * 0.36, -0.07]], [0.11, 0.095, 0.085]);
      p.ball(b.trim, s * 0.42, -0.1, 0.085, 0.11, s * 0.3);
    }
    if (b.cloth === 3) {
      p.blob(b.white, [[-0.14, -0.52], [0.14, -0.52], [0.17, -0.34], [0, -0.24], [-0.17, -0.34]]);
      p.disc(b.trim, 0, -0.36, 0.045);
    }
    babyHead(p, b, 0, -0.78, mood, 0, mood === 'no' ? -0.1 : 0.05);
    babyArm(p, b, [-0.17, -0.44], mood === 'no' ? [-0.12, -0.24] : mood === 'laugh' ? [-0.42, -0.62] : [-0.36, -0.3]);
    babyArm(p, b, [0.17, -0.44], mood === 'no' ? [0.14, -0.28] : [0.42, -0.5], held);
  });
  if (way === 'chair') {
    pen.box(b.white, -0.42, -0.42, 0.84, 0.09, 0.03);
    pen.ball(b.trim, -0.18, -0.46, 0.13, 0.06);
  }
}

// ── What they say. Pictures fit into a field of 1 × 0.6. ─────────

interface Words {
  yellow: string;
  red: string;
  blue: string;
  green: string;
  pink: string;
  wood: string;
  grey: string;
  white: string;
  dark: string;
  line: string;
}
type Say = (pen: Pen, w: Words) => void;
const duck = (pen: Pen, w: Words, x: number, y: number, size: number, mirror = false, color = w.yellow) => pen.at(x, y, size, (p) => {
  p.form(color, (c) => {
    c.moveTo(-0.62, -0.42);
    c.bezierCurveTo(-0.66, 0.24, 0.5, 0.3, 0.5, -0.24);
    c.bezierCurveTo(0.2, -0.36, -0.2, -0.1, -0.62, -0.42);
  }, 0.1, w.line);
  p.ball(color, 0.24, -0.6, 0.34, 0.33, 0, 0.1, w.line);
  p.poly(w.red, [[0.52, -0.68], [0.88, -0.54], [0.52, -0.42]], 0.08, w.line);
  p.disc(w.line, 0.34, -0.68, 0.07);
}, 0, mirror);
const cog = (pen: Pen, color: string, hole: string, x: number, y: number, r: number, teeth: number, turn = 0) => {
  pen.poly(color, Array.from({ length: teeth * 4 }, (_, i) => polar(i % 4 < 2 ? r : r * 0.78, ((i + 0.5) / (teeth * 4)) * TAU + turn, x, y)));
  pen.ball(hole, x, y, r * 0.34);
};
const biscuit = (pen: Pen, w: Words, x: number, y: number, r: number) => {
  pen.ball(lerpColor(w.wood, w.yellow, 0.5), x, y, r);
  for (const [a, d, s] of [[0.4, 0.5, 0.13], [1.8, 0.6, 0.11], [3.1, 0.45, 0.14], [4.4, 0.62, 0.12], [5.4, 0.3, 0.11]]) pen.disc(w.dark, ...polar(r * d, a, x, y), r * s);
};

const BABBLE: readonly Say[] = [
  (p, w) => { // Ducks, nothing but ducks
    for (const [x, y, s, m] of [[-0.3, -0.12, 0.12, 0], [0.02, -0.16, 0.13, 0], [0.32, -0.1, 0.12, 1], [-0.42, 0.14, 0.13, 1], [-0.14, 0.12, 0.15, 0], [0.18, 0.14, 0.14, 0], [0.44, 0.16, 0.11, 1], [0, 0.32, 0.1, 0]]) duck(p, w, x, y, s, m === 1);
  },
  (p, w) => { // The plan of an engine, exact in every part
    p.box(w.blue, -0.46, -0.26, 0.92, 0.52, 0.02);
    p.stroke(lerpColor(w.blue, w.white, 0.3), 0.008, (c) => {
      for (let i = 1; i < 9; i++) {
        c.moveTo(-0.46 + i * 0.102, -0.26);
        c.lineTo(-0.46 + i * 0.102, 0.26);
      }
      for (let i = 1; i < 5; i++) {
        c.moveTo(-0.46, -0.26 + i * 0.104);
        c.lineTo(0.46, -0.26 + i * 0.104);
      }
    });
    cog(p, w.white, w.blue, -0.22, 0.04, 0.14, 8);
    cog(p, w.yellow, w.blue, 0.0, -0.08, 0.1, 6, 0.3);
    p.box(w.white, 0.12, -0.12, 0.24, 0.2, 0.02);
    p.box(w.red, 0.17, -0.2, 0.06, 0.08, 0.01);
    for (const x of [0.18, 0.3]) p.ball(w.dark, x, 0.13, 0.055);
    p.curve(w.white, 0.018, [[-0.22, 0.21], [0.02, 0.23], [0.2, 0.21]]);
    p.poly(w.white, [[0.18, 0.18], [0.25, 0.21], [0.18, 0.24]], 0);
  },
  (p, w) => { // One round, red no
    p.ball(w.red, 0, 0, 0.29);
    for (const s of [-1, 1]) {
      p.line(w.line, 0.036, [s * 0.05, -0.05], [s * 0.18, -0.12]);
      p.disc(w.line, s * 0.11, 0.0, 0.03);
      p.arc(w.red, 0.034, 0, 0, 0.38, s > 0 ? -0.5 : Math.PI - 0.5, s > 0 ? 0.5 : Math.PI + 0.5);
    }
    p.arc(w.line, 0.036, 0, 0.18, 0.08, Math.PI * 1.1, Math.PI * 1.9);
  },
  (p, w) => { // The bottle flies to the moon
    p.ball(w.yellow, 0.28, -0.12, 0.15);
    for (const [x, y, r] of [[0.24, -0.16, 0.03], [0.34, -0.1, 0.024], [0.26, -0.05, 0.02]]) p.disc(lerpColor(w.yellow, w.wood, 0.5), x, y, r);
    p.at(-0.14, 0.06, 0.5, (b) => {
      b.poly(w.red, [[-0.12, 0.3], [0, 0.56], [0.12, 0.3]]);
      for (const s of [-1, 1]) b.poly(w.blue, [[s * 0.14, 0.06], [s * 0.32, 0.32], [s * 0.14, 0.28]]);
      b.box(w.white, -0.16, -0.24, 0.32, 0.56, 0.06);
      b.flat(lerpColor(w.pink, w.white, 0.3), -0.14, 0.0, 0.28, 0.3, 0.04);
      b.box(w.blue, -0.18, -0.34, 0.36, 0.12, 0.03);
      b.blob(w.wood, [[-0.1, -0.34], [-0.05, -0.5], [0, -0.56], [0.05, -0.5], [0.1, -0.34]]);
    }, 0.95);
    for (const [x, y] of [[-0.36, -0.18], [-0.04, -0.24], [0.42, 0.14], [0.16, 0.2]]) p.poly(w.yellow, starOf(5, 0.036, 0.016, x, y), 0);
  },
  (p, w) => { // The story of the sock
    p.at(-0.06, 0.02, 0.56, (s) => {
      s.blob(w.green, [[-0.2, -0.5], [0.12, -0.5], [0.14, -0.06], [0.44, 0.12], [0.44, 0.36], [0.2, 0.44], [-0.12, 0.3], [-0.22, 0.02]]);
      s.box(w.white, -0.25, -0.56, 0.42, 0.16, 0.05);
      for (const x of [0.16, 0.34]) {
        s.ball(w.white, x, 0.08, 0.09);
        s.disc(w.line, x + 0.02, 0.09, 0.045);
      }
      s.curve(w.line, 0.04, [[0.24, 0.28], [0.34, 0.3], [0.42, 0.24]]);
      s.line(w.yellow, 0.07, [-0.2, -0.22], [0.12, -0.22]);
      s.line(w.yellow, 0.07, [-0.2, -0.06], [0.12, -0.06]);
    });
    for (const [x, y] of [[-0.38, 0.12], [-0.36, -0.08], [0.32, -0.16]]) p.curve(w.red, 0.024, [[x - 0.05, y], [x, y - 0.05], [x + 0.05, y]]);
  },
  (p, w) => { // The porridge volcano
    p.form(w.wood, (c) => {
      c.moveTo(-0.4, 0.22);
      c.lineTo(-0.12, -0.1);
      c.lineTo(0.12, -0.1);
      c.lineTo(0.4, 0.22);
      c.closePath();
    });
    p.blob(w.white, [[-0.14, -0.1], [-0.12, -0.26], [0, -0.32], [0.13, -0.25], [0.14, -0.1], [0.2, 0.06], [0.1, 0.04], [0.02, 0.12], [-0.08, 0.02], [-0.2, 0.08]]);
    for (const [x, y, r] of [[-0.26, -0.22, 0.04], [0.26, -0.24, 0.045], [0.34, -0.06, 0.03], [-0.34, -0.06, 0.03]]) p.ball(w.white, x, y, r);
    for (const [x, y] of [[-0.18, 0.16], [0.06, 0.17], [0.24, 0.16]]) p.disc(w.red, x, y, 0.028);
  },
  (p, w) => { // A whale lives in the bath
    p.form(w.blue, (c) => {
      c.moveTo(-0.38, 0.06);
      c.bezierCurveTo(-0.36, -0.24, 0.1, -0.26, 0.22, 0.02);
      c.bezierCurveTo(0.28, 0.0, 0.32, -0.08, 0.3, -0.16);
      c.lineTo(0.4, -0.1);
      c.lineTo(0.48, -0.18);
      c.bezierCurveTo(0.48, 0.04, 0.34, 0.22, 0.12, 0.22);
      c.lineTo(-0.24, 0.22);
      c.quadraticCurveTo(-0.38, 0.2, -0.38, 0.06);
    });
    p.disc(w.white, -0.22, 0.16, 0.15, 0.05);
    p.disc(w.line, -0.22, 0.02, 0.024);
    for (const s of [-1, 1]) p.curve(w.blue, 0.03, [[-0.12, -0.2], [-0.12 + s * 0.03, -0.3], [-0.12 + s * 0.1, -0.28]]);
    duck(p, w, 0.08, -0.12, 0.08);
  },
  (p, w) => { // It was the dog
    p.at(0, 0.02, 0.28, (d) => {
      for (const s of [-1, 1]) d.blob(w.wood, [[s * 0.6, -0.7], [s * 1.06, -0.4], [s * 1.1, 0.4], [s * 0.76, 0.3]]);
      d.blob(lerpColor(w.wood, w.white, 0.6), [[0, -0.86], [0.7, -0.6], [0.8, 0.2], [0.5, 0.8], [-0.5, 0.8], [-0.8, 0.2], [-0.7, -0.6]]);
      d.disc(w.wood, 0.36, -0.2, 0.28, 0.34);
      for (const s of [-1, 1]) d.disc(w.line, s * 0.34, -0.16, 0.1, 0.13);
      d.ball(w.line, 0, 0.2, 0.2, 0.14);
      d.blob(w.pink, [[-0.14, 0.44], [0.14, 0.44], [0.12, 0.86], [-0.12, 0.86]]);
      d.arc(w.line, 0.07, 0, 0.24, 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
    });
    for (const s of [-1, 1]) for (const k of [-0.12, 0.06]) p.line(w.red, 0.024, [s * 0.38, k], [s * 0.47, k - 0.03]);
  },
  (p, w) => { // All at once
    p.stroke(w.red, 0.034, (c) => {
      for (let i = 0; i <= 90; i++) {
        const t = i / 90;
        const [x, y] = polar(0.05 + t * 0.2, t * TAU * 3.4);
        c.lineTo(x * 1.5 + Math.sin(i * 0.9) * 0.012, y + Math.cos(i * 1.3) * 0.012);
      }
    });
    for (const [x, y, k] of [[-0.42, -0.08, 0], [0.42, 0.04, 1], [-0.32, 0.2, 2], [0.34, -0.2, 3]]) p.poly([w.yellow, w.blue, w.green, w.pink][k], k % 2 ? starOf(5, 0.07, 0.03, x, y) : starOf(4, 0.07, 0.035, x, y), 0.014);
  },
];
/** What grown-ups understand */
const ANSWERS: readonly Say[] = [
  (p, w) => { // A boot?
    p.at(-0.08, 0.02, 0.62, (b) => {
      b.form(w.dark, (c) => {
        c.moveTo(-0.22, -0.4);
        c.lineTo(0.12, -0.4);
        c.bezierCurveTo(0.12, -0.04, 0.2, -0.04, 0.4, 0.02);
        c.bezierCurveTo(0.56, 0.08, 0.54, 0.3, 0.5, 0.32);
        c.lineTo(-0.22, 0.32);
        c.closePath();
      });
      b.box(w.red, -0.26, -0.46, 0.42, 0.12, 0.04);
      b.flat(w.wood, -0.22, 0.28, 0.72, 0.06);
      for (const y of [-0.26, -0.14, -0.02]) b.line(w.white, 0.03, [0.0, y], [0.12, y + 0.02]);
    });
  },
  (p, w) => { // Broccoli, of course
    p.limb(w.grey, [[-0.4, 0.2], [0.0, 0.1]], [0.025, 0.02]);
    p.ball(w.grey, 0.12, 0.08, 0.17, 0.09, -0.2);
    p.limb(lerpColor(w.green, w.white, 0.4), [[0.12, 0.08], [0.13, -0.08]], [0.05, 0.05]);
    for (const [x, y, r] of [[0.02, -0.1, 0.08], [0.13, -0.17, 0.095], [0.24, -0.1, 0.08], [0.13, -0.07, 0.07]]) p.ball(w.green, x, y, r);
  },
  (p, w) => { // Time for bed?
    p.box(w.wood, -0.4, -0.16, 0.06, 0.4, 0.02);
    p.box(w.wood, 0.34, -0.02, 0.06, 0.26, 0.02);
    p.ball(w.white, -0.22, -0.0, 0.12, 0.07);
    p.box(w.blue, -0.34, 0.02, 0.68, 0.15, 0.05);
    for (const x of [-0.2, 0, 0.2]) p.poly(w.yellow, starOf(5, 0.045, 0.02, x, 0.1), 0);
    p.ball(w.yellow, 0.18, -0.18, 0.09);
  },
  (p, w) => { // A teddy with a bow
    for (const s of [-1, 1]) p.ball(w.wood, s * 0.16, -0.18, 0.075);
    p.ball(w.wood, 0, -0.03, 0.22, 0.2);
    p.ball(lerpColor(w.wood, w.white, 0.6), 0, 0.05, 0.1, 0.075);
    for (const s of [-1, 1]) {
      p.disc(w.line, s * 0.09, -0.07, 0.022);
      p.poly(w.red, [[0, 0.22], [s * 0.14, 0.15], [s * 0.14, 0.3]]);
    }
    p.disc(w.line, 0, 0.025, 0.028, 0.02);
  },
];
/** The cat explains: a duck is a fish. */
const TRANSLATION: Say = (p, w) => {
  duck(p, w, -0.28, 0.08, 0.19);
  for (const y of [-0.035, 0.045]) p.line(w.line, 0.03, [-0.06, y], [0.07, y]);
  p.poly(w.blue, [[0.18, 0], [0.12, -0.11], [0.14, 0.12]]);
  p.ball(w.blue, 0.31, 0, 0.16, 0.11);
  p.disc(w.white, 0.38, -0.03, 0.03);
  p.disc(w.line, 0.385, -0.03, 0.014);
};

// scheme-mode: semantic — bg tints the walls, foregrounds for rompers, rugs and drawn words
export const babyBabbleBalloons: PatternGenerator = {
  name: 'baby-babble-balloons',
  displayName: 'Baby Babble Balloons',
  description:
    'What babies really say, in large wobbly balloons: ducks and more ducks, the exact plan of an engine, one round red no, a deal about a biscuit. Fathers and grandmothers answer with the wrong picture and the cat translates.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const babble = getParam(options, paramDefs, 'babble');
    const families = getParam(options, paramDefs, 'families');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.245, 46);
    const [slideX, slideY, firstSay, firstBaby, firstWall, sayStep, firstRole, firstSuit] = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.36, 1.6];
    const [offX, offY] = [(slideX - 0.5) * across, 0.3 + (slideY - 0.5) * 0.5];

    const line = lerpColor(ink, look.brights[0], 0.05);
    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const white = lerpColor(pale, tone(45, 0.9, 1), 0.04);
    const words: Words = {
      yellow: tone(48, 0.82, 0.88),
      red: tone(6, 0.5, 0.36),
      blue: tone(214, 0.46, 0.34),
      green: tone(140, 0.5, 0.42),
      pink: tone(345, 0.68, 0.7),
      wood: tone(28, 0.54, 0.52),
      grey: lerpColor(ink, pale, 0.62),
      white,
      dark: lerpColor(ink, tone(20, 0.3, 0.2), 0.4),
      line,
    };
    const suits = look.brights.map((color, i) => toned(look, color, i % 2 ? 0.62 : 0.5));
    const walls = (single ? [0.5, 0.62, 0.42] : [200, 345, 150, 48]).map((hue) => (single ? lerpColor(ink, pale, night ? hue * 0.6 : hue) : night ? toned(look, lerpColor(bg, near(look, hue, 0.4), 0.55), 0.26) : lerpColor(near(look, hue, 0.66), pale, 0.25)));
    const papers = [white, lerpColor(words.yellow, white, 0.55), white, lerpColor(words.pink, white, 0.6), lerpColor(tone(200, 0.75, 0.8), white, 0.55)];
    const furs = fursOf(look);
    const turn = pick([1, 2, 4, 5], sayStep);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const y = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wall = walls[wrap(row + Math.floor(firstWall * walls.length), walls.length)];
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      pen.flat(wall, -halfX - 0.1, y - down + 0.1, halfX * 2 + 0.2, down);
      const mark = lerpColor(wall, pale, night ? 0.1 : 0.32);
      pen.stroke(mark, 0.03, (c) => {
        for (let k = Math.floor((-halfX - shift) / 0.34); k * 0.34 + shift < halfX + 0.2; k++) for (const [j, py] of [-1.3, -1.0, -0.7, -0.4].entries()) {
          const px = shift + (k + (j % 2) * 0.5) * 0.34;
          c.moveTo(px + 0.035, y + py);
          c.arc(px, y + py, 0.035, 0, TAU);
        }
      });
      const boards = tone(30, night ? 0.42 : 0.68, 0.72);
      pen.flat(boards, -halfX - 0.1, y - 0.12, halfX * 2 + 0.2, 0.22);
      pen.flat(lerpColor(boards, white, 0.5), -halfX - 0.1, y - 0.145, halfX * 2 + 0.2, 0.04);

      const spots = Array.from({ length: to - from + 1 }, (_, k) => {
        const col = from + k;
        const own = rolls(cellAt(row, col), 8);
        const serial = col + row * 3;
        // Every third place is for a grown-up or the cat, some others for a pair.
        const role = wrap(col + row + Math.floor(firstRole * 3), 3);
        const grown = role === 2 && wrap(serial * 0.618 + firstWall, 1) < families;
        const cat = grown && wrap(row * 2 + Math.floor(col / 3), 4) === 0;
        const pair = role === 0 && wrap(row + Math.floor(col / 3), 2) === 0;
        return { col, own, serial, grown, cat, pair, x: shift + col * across };
      });
      // Rugs first, then all of them, then the balloons: words go over everything
      for (const { serial, x } of spots) {
        const color = suits[wrap(serial * 2 + Math.floor(firstSuit * 7), suits.length)];
        const rug: Trace = (c) => c.ellipse(x, y - 0.01, 0.6, 0.095, 0, 0, TAU);
        pen.form(color, rug);
        pen.clip(rug, () => {
          pen.stroke(lerpColor(color, white, 0.6), 0.03, (c) => c.ellipse(x, y - 0.01, 0.52, 0.066, 0, 0, TAU));
          for (let k = -5; k <= 5; k++) if (serial % 2) pen.disc(lerpColor(color, white, 0.6), x + k * 0.1, y - 0.01, 0.022, 0.013);
        });
      }
      const babyOf = (own: Rand, k: number): Baby => {
        const [skinRoll, hairRoll, clothRoll] = rolls(own, 3);
        const skin = look.skins[wrap(k + Math.floor(firstBaby * 6), look.skins.length)];
        const suit = distinct(skin, [...suits.slice(wrap(k, suits.length)), ...suits, white], 75);
        return {
          skin,
          suit,
          hair: distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs], 60),
          style: wrap(k * 5 + Math.floor(skinRoll * 2), 6),
          trim: distinct(suit, [suits[wrap(k + 2, suits.length)], white, line], 90),
          line,
          white,
          cloth: Math.floor(clothRoll * 4),
        };
      };
      for (const { col, own, serial, grown, cat, pair, x } of spots) {
        const crowd = crowdAt(row, col);
        const mirror = own[0] < 0.5;
        const mood = pick(['talk', 'talk', 'laugh', 'wonder', 'sly'] as const, own[1]);
        const way = (['sit', 'crawl', 'chair', 'sit', 'belly', 'stand'] as const)[wrap(serial, 6)];
        const b = babyOf(crowd, serial);
        const spoon = (q: Pen) => {
          q.limb(words.grey, [[-0.03, 0.12], [0.03, -0.12]], [0.018, 0.018]);
          q.ball(words.grey, 0.045, -0.18, 0.05, 0.068, 0.2);
        };
        const rattle = (q: Pen) => {
          q.limb(white, [[0, 0.1], [0.02, -0.1]], [0.02, 0.02]);
          q.ball(words.red, 0.03, -0.16, 0.075);
          q.line(white, 0.03, [-0.04, -0.16], [0.1, -0.16]);
        };
        pen.at(x, y, 1, (p) => {
          if (cat) {
            p.at(0, 0, 0.6, (q) => catSit(q, furs[wrap(serial, furs.length)], 'keen'), 0, mirror, 0.04);
            return;
          }
          if (grown) {
            const wear = wearOf(look, crowd, wall, suits);
            p.at(-0.2, 0, 0.94, (q) => drawPerson(q, { ...wear, legs: 'trousers' }, { hip: [0, -0.11], neck: [0.02, -0.43], hands: [[-0.27, -0.28], [0.3, -0.42]], feet: [[-0.16, 0.0], [0.17, 0.0]], arms: [1, 1], legs: [1, -1], face: 0.3, nod: 0.06, mood: pick(['happy', 'smile', 'open'] as const, own[2]) }), 0, mirror, 0.026);
            p.at(mirror ? -0.52 : 0.36, 0.02, 0.44, (q) => baby(q, b, 'sit', 'wonder'), 0, false, 0.05);
            return;
          }
          if (pair) { // An understanding about the biscuit
            const other = babyOf(crowd, serial + 3);
            p.at(-0.3, 0, 0.56, (q) => baby(q, b, 'sit', 'sly'), 0.03, false, 0.042);
            p.at(0.32, 0, 0.56, (q) => baby(q, other, 'sit', 'talk'), -0.03, true, 0.042);
            return;
          }
          // Building blocks have no letters
          if (way !== 'chair') for (const [k, [bx, by, s]] of ([[0.5, 0, 0.17], [0.36, 0.03, 0.15], [0.45, -0.17, 0.14]] as const).entries()) {
            if (k === 2 && own[3] < 0.4) continue;
            const sx = (mirror ? 1 : -1) * bx;
            p.box([words.red, words.yellow, words.blue][k], sx - s / 2, by - s, s, s, 0.02);
            if (k === 1) p.disc(white, sx, by - s / 2, s * 0.26);
            else p.facet(white, [sx, by - s * 0.8], [sx + s * 0.3, by - s * 0.24], [sx - s * 0.3, by - s * 0.24]);
          }
          const no = wrap(serial * turn + Math.floor(firstSay * 9), 9) === 2;
          p.at(0, 0, 0.6, (q) => baby(q, b, no && way !== 'crawl' && way !== 'belly' ? 'sit' : way, no ? 'no' : mood, way === 'chair' ? spoon : own[4] < 0.45 && !no ? rattle : undefined), 0, mirror, 0.038);
        });
      }
      for (const { own, serial, grown, cat, pair, x } of spots) {
        const loud = grown || pair || wrap(serial * 0.618 + firstSay, 1) < babble;
        const mirror = own[0] < 0.5;
        const [rx, ry] = loud ? [(0.63 + own[2] * 0.06) * balloonSize, (0.42 + own[1] * 0.03) * balloonSize] : [0.3 * balloonSize, 0.21 * balloonSize];
        const [cx, cy] = [x + (own[5] - 0.5) * 0.06, y - 1.1 + (own[6] - 0.5) * 0.05 - (loud ? 0 : 0.02)];
        const paper = grown || cat ? white : papers[wrap(serial, papers.length)];
        const side = mirror ? -1 : 1;
        const edge = ringOf(14, (t, i) => polar(1 + Math.sin(i * 2.6 + own[7] * 9) * 0.045, t * TAU)).map(([ex, ey]): Dot => [cx + ex * rx, cy + ey * ry]);
        const tails: Dot[] = pair ? [[x - 0.24, y - 0.61], [x + 0.26, y - 0.61]] : grown && !cat ? [[x - side * 0.1, y - 0.68]] : [[x + side * 0.29, y - (wrap(serial, 6) === 2 || wrap(serial, 6) === 5 ? 0.68 : 0.58)]];
        const draw = (color: string, rim: number) => {
          for (const [tx, ty] of tails) pen.form(color, (c) => {
            const root = cx + clamp((tx - cx) * 0.7, -rx * 0.45, rx * 0.45);
            c.moveTo(root - 0.11, cy + ry * 0.7);
            c.quadraticCurveTo(tx - 0.03, ty - 0.08, tx, ty);
            c.quadraticCurveTo(root + 0.08, ty - 0.12, root + 0.12, cy + ry * 0.7);
            c.closePath();
          }, rim, line);
          pen.blob(color, edge, rim, line);
        };
        draw(paper, 0.062);
        draw(paper, 0);
        pen.arc(lerpColor(paper, line, 0.14), 0.022, cx, cy, Math.min(rx, ry) * 0.9, 0.2, 0.9);
        pen.at(cx, cy, loud ? 1.12 * balloonSize : 0.5 * balloonSize, (p) => {
          if (cat) TRANSLATION(p, words);
          else if (grown) ANSWERS[wrap(serial, ANSWERS.length)](p, words);
          else if (pair) {
            biscuit(p, words, 0, -0.01, 0.23);
            for (const s of [-1, 1]) p.poly(words.red, [[s * 0.42, -0.1], [s * 0.29, 0], [s * 0.42, 0.1]]);
          } else if (loud) BABBLE[wrap(serial * turn + Math.floor(firstSay * 9), 9)](p, words);
          else p.curve(line, 0.06, [[-0.36, 0.04], [-0.18, -0.14], [0, 0.1], [0.16, -0.12], [0.36, 0.06]]);
        }, 0, false, 0.02);
      }
    }
    ctx.restore();
  },
};
