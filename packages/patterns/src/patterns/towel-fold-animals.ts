import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towelSize', label: 'Towel Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folding', label: 'Folds and Stripes', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'hotel', label: 'Hotel Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
const towelTurban = (color: string, trim: string) => (pen: Pen) => {
  pen.blob(color, [[-1.1, -0.3], [-1.24, -0.94], [-0.66, -1.6], [0.2, -1.86], [0.96, -1.5], [1.2, -0.86], [1.06, -0.28], [0.1, -0.6]]);
  pen.curve(trim, 0.09, [[-0.98, -0.44], [-0.2, -0.98], [0.5, -1.72]]);
  pen.curve(trim, 0.09, [[1, -0.42], [0.44, -0.8], [-0.24, -0.98]]);
  pen.curve(deep(pen.look, color, 0.3), 0.05, [[-1.04, -0.9], [-0.5, -1.2], [0.06, -1.74]]);
};
const peakCap = (color: string, way = 1) => (pen: Pen) => {
  pen.form(color, (c) => {
    c.moveTo(-1.06, -0.4);
    c.bezierCurveTo(-1.1, -1.52, 1.1, -1.52, 1.06, -0.4);
    c.quadraticCurveTo(0, -0.66, -1.06, -0.4);
  });
  pen.form(deep(pen.look, color, 0.22), (c) => {
    c.moveTo(-0.3 * way, -0.58);
    c.quadraticCurveTo(way * 1.1, -0.72, way * 1.62, -0.32);
    c.quadraticCurveTo(way * 0.9, -0.38, -0.3 * way, -0.36);
    c.closePath();
  });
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

// ── Terry cloth ─────────

interface Cloth {
  base: string;
  shade: string;
  light: string;
  stripe: string;
  line: string;
  /** 0 to 1, how many stripes and creases */
  folding: number;
}
/** Points around a fold: x0, y0, x1, y1 */
type Box4 = readonly [number, number, number, number];

/** The short pile of the towel: small loops, all in one path */
function pile(pen: Pen, t: Cloth, [x0, y0, x1, y1]: Box4) {
  const gap = 0.062;
  if (pen.pixel * gap < 7) return;
  pen.stroke(t.shade, 0.0095, (c) => {
    for (let j = 0; y0 + j * gap < y1; j++) for (let i = 0; x0 + i * gap < x1; i++) {
      const [x, y] = [x0 + (i + (j % 2) * 0.5) * gap, y0 + j * gap];
      c.moveTo(x, y);
      c.quadraticCurveTo(x + 0.01, y + 0.016, x + 0.021, y);
    }
  });
}

const boxOf = (points: readonly Dot[], more = 0): Box4 => [
  Math.min(...points.map(([x]) => x)) - more, Math.min(...points.map(([, y]) => y)) - more, Math.max(...points.map(([x]) => x)) + more, Math.max(...points.map(([, y]) => y)) + more,
];

/** A soft fold of thick cloth, with light on the left and shade on the right */
function fold(pen: Pen, t: Cloth, points: readonly Dot[], inside?: () => void) {
  const box = boxOf(points);
  const [x0, y0, x1, y1] = box;
  const [w, h] = [x1 - x0, y1 - y0];
  const trace: Trace = (c) => traceSmooth(c, points);
  pen.form(t.base, trace, pen.rim, t.line);
  pen.clip(trace, () => {
    pen.form(t.shade, (c) => {
      c.moveTo(x1 + 0.1, y0 + h * 0.1);
      c.quadraticCurveTo(x0 + w * 0.74, y0 + h * 0.72, x0 - 0.1, y1 - h * 0.08);
      c.lineTo(x0 - 0.1, y1 + 0.1);
      c.lineTo(x1 + 0.1, y1 + 0.1);
    }, 0);
    pen.curve(t.light, 0.05, [[x0 + w * 0.12, y0 + h * 0.6], [x0 + w * 0.2, y0 + h * 0.26], [x0 + w * 0.44, y0 + h * 0.1]]);
    pile(pen, t, box);
    inside?.();
  });
}

/** A rolled towel along a line. Bands of stripes sit at these shares of its length. */
function roll(pen: Pen, t: Cloth, points: readonly Dot[], widths: readonly number[], bands: readonly number[] = []) {
  const spots = sampleLimb(points, widths, 6);
  pen.limb(t.base, points, widths, pen.rim, t.line);
  // Shade on the lower side
  const under = spots.map(([x, y, r]): Dot => [x + r * 0.3, y + r * 0.42]);
  pen.limb(t.shade, under, spots.map(([, , r]) => r * 0.46), 0);
  pen.curve(t.light, Math.max(...widths) * 0.26, spots.slice(1, -1).map(([x, y, r]): Dot => [x - r * 0.42, y - r * 0.42]));
  for (const band of bands.slice(0, Math.ceil(bands.length * (0.2 + t.folding)))) {
    const i = clamp(Math.round(band * (spots.length - 1)), 1, spots.length - 2);
    const [x, y, r] = spots[i];
    const a = Math.atan2(spots[i + 1][1] - spots[i - 1][1], spots[i + 1][0] - spots[i - 1][0]);
    for (const [off, w] of [[-0.24, 0.3], [0.24, 0.16]]) {
      const [cx, cy] = [x + Math.cos(a) * r * off, y + Math.sin(a) * r * off];
      pen.line(t.stripe, r * w, polar(r * 0.92, a + Math.PI / 2, cx, cy), polar(r * 0.92, a - Math.PI / 2, cx, cy));
    }
  }
}
/** The end of a roll */
function snailEnd(pen: Pen, t: Cloth, x: number, y: number, r: number, turns = 2.2) {
  pen.ball(t.base, x, y, r, r, 0, pen.rim, t.line);
  pen.form(t.shade, (c) => {
    c.arc(x, y, r * 0.98, -0.2, 2.4);
    c.closePath();
  }, 0);
  pen.stroke(t.line, 0.016, (c) => {
    for (let i = 0; i <= turns * 20; i++) c.lineTo(...polar(r * (1 - i / (turns * 20.5)), 0.6 + (i / 20) * TAU, x, y));
  });
}
const button = (pen: Pen, t: Cloth, x: number, y: number, r = 0.026) => {
  pen.disc(t.line, x, y, r);
  pen.disc(t.light, x - r * 0.3, y - r * 0.35, r * 0.34);
};
/** Creases of the folded layers */
const creases = (pen: Pen, t: Cloth, lines: readonly (readonly Dot[])[]) => {
  for (const line of lines.slice(0, Math.ceil(lines.length * (0.3 + t.folding * 0.8)))) pen.curve(lerpColor(t.shade, t.line, 0.4), 0.014, line);
};
/** A hem with woven stripes across a fold */
const hem = (pen: Pen, t: Cloth, a: Dot, b: Dot) => {
  if (t.folding < 0.25) return;
  pen.line(t.stripe, 0.034, a, b);
  pen.line(t.stripe, 0.014, [a[0], a[1] - 0.036], [b[0], b[1] - 0.036]);
};

// ── The animals. They stand on y = 0 and are about one unit wide. ─────────

type Animal = (pen: Pen, t: Cloth) => void;
const swan: Animal = (p, t) => {
  fold(p, t, [[-0.1, -0.02], [0.02, -0.2], [0.3, -0.3], [0.56, -0.5], [0.52, -0.2], [0.36, 0], [0.1, 0.01]], () => creases(p, t, [[[0.1, -0.04], [0.32, -0.16], [0.5, -0.38]], [[0.18, -0.02], [0.38, -0.1], [0.5, -0.22]]]));
  fold(p, t, [[-0.2, 0], [-0.24, -0.14], [-0.02, -0.24], [0.26, -0.24], [0.42, -0.34], [0.36, -0.08], [0.24, 0.01]], () => hem(p, t, [0.12, -0.3], [0.28, 0.04]));
  roll(p, t, [[-0.1, -0.1], [-0.26, -0.26], [-0.18, -0.5], [-0.12, -0.7], [-0.26, -0.82], [-0.42, -0.72]], [0.1, 0.085, 0.07, 0.062, 0.058, 0.03], [0.3, 0.6]);
  button(p, t, -0.31, -0.8, 0.018);
};
const elephant: Animal = (p, t) => {
  fold(p, t, [[-0.1, -0.1], [-0.02, -0.5], [0.24, -0.6], [0.5, -0.46], [0.56, -0.14], [0.5, -0.02], [0, -0.02]], () => hem(p, t, [0.38, -0.7], [0.36, 0.05]));
  for (const x of [0.12, 0.42]) {
    roll(p, t, [[x, -0.26], [x, -0.08]], [0.12, 0.12], [0.7]);
    snailEnd(p, t, x, -0.08, 0.1);
  }
  for (const s of [-1, 1]) fold(p, t, [[-0.18 + s * 0.08, -0.72], [-0.18 + s * 0.3, -0.86], [-0.18 + s * 0.46, -0.66], [-0.18 + s * 0.38, -0.38], [-0.18 + s * 0.14, -0.34]], () => hem(p, t, [-0.18 + s * 0.36, -0.9], [-0.18 + s * 0.3, -0.3]));
  fold(p, t, [[-0.18, -0.82], [-0.02, -0.74], [0.02, -0.52], [-0.08, -0.32], [-0.28, -0.32], [-0.38, -0.52], [-0.34, -0.74]]);
  roll(p, t, [[-0.18, -0.46], [-0.24, -0.2], [-0.42, -0.12], [-0.58, -0.24], [-0.56, -0.42]], [0.12, 0.1, 0.085, 0.07, 0.055], [0.3, 0.55, 0.8]);
  for (const s of [-1, 1]) button(p, t, -0.18 + s * 0.09, -0.6);
};
/** Hangs from y = -1 */
const monkey: Animal = (p, t) => {
  roll(p, t, [[-0.06, -0.42], [-0.16, -0.7], [-0.02, -1.0]], [0.075, 0.066, 0.06], [0.7]);
  for (const s of [-1, 1]) roll(p, t, [[s * 0.06, -0.24], [s * 0.2, -0.1], [s * 0.12, 0.06], [s * 0.2, 0.1]], [0.09, 0.075, 0.07, 0.05], [0.6]);
  roll(p, t, [[0.08, -0.4], [0.3, -0.36], [0.4, -0.54]], [0.075, 0.066, 0.055], [0.7]);
  fold(p, t, [[0, -0.52], [0.13, -0.42], [0.15, -0.24], [0, -0.14], [-0.15, -0.24], [-0.13, -0.42]], () => hem(p, t, [-0.2, -0.28], [0.2, -0.28]));
  for (const s of [-1, 1]) snailEnd(p, t, s * 0.2, -0.62, 0.075, 1.4);
  fold(p, t, [[0, -0.84], [0.17, -0.76], [0.19, -0.6], [0.1, -0.46], [-0.1, -0.46], [-0.19, -0.6], [-0.17, -0.76]]);
  p.ball(t.light, 0, -0.55, 0.12, 0.085, 0, 0.014, t.line);
  p.curve(t.line, 0.016, [[-0.06, -0.55], [0, -0.52], [0.06, -0.55]]);
  for (const s of [-1, 1]) p.box(t.line, s * 0.075 - 0.062, -0.715, 0.124, 0.08, 0.03, 0);
  p.line(t.line, 0.02, [-0.18, -0.69], [0.18, -0.69]);
};
/** Only the upper half: the rest is in the bath */
const lobster: Animal = (p, t) => {
  for (const s of [-1, 1]) {
    p.curve(t.line, 0.016, [[s * 0.06, -0.62], [s * 0.16, -0.9], [s * 0.36, -0.96]]);
    roll(p, t, [[s * 0.12, -0.26], [s * 0.38, -0.3], [s * 0.42, -0.52]], [0.07, 0.065, 0.06], [0.4]);
    fold(p, t, [[s * 0.34, -0.5], [s * 0.26, -0.72], [s * 0.36, -0.88], [s * 0.42, -0.7], [s * 0.5, -0.88], [s * 0.6, -0.7], [s * 0.5, -0.5]]);
  }
  fold(p, t, [[0, -0.68], [0.16, -0.58], [0.2, -0.3], [0.16, 0.04], [-0.16, 0.04], [-0.2, -0.3], [-0.16, -0.58]], () => {
    for (const y of [-0.26, -0.12, 0.02]) hem(p, t, [-0.24, y], [0.24, y]);
  });
  for (const s of [-1, 1]) button(p, t, s * 0.08, -0.5, 0.032);
  p.arc(t.line, 0.018, 0, -0.42, 0.06, 0.4, 2.7);
};
const dog: Animal = (p, t) => {
  roll(p, t, [[0.3, -0.1], [0.5, -0.16], [0.54, -0.34]], [0.07, 0.06, 0.04], [0.7]);
  fold(p, t, [[0.04, -0.58], [0.26, -0.44], [0.38, -0.14], [0.3, 0], [-0.22, 0], [-0.24, -0.2], [-0.12, -0.5]], () => creases(p, t, [[[0.14, -0.02], [0.12, -0.18], [0.26, -0.24]]]));
  for (const x of [-0.17, 0.04]) {
    roll(p, t, [[x, -0.36], [x, -0.07]], [0.08, 0.08], [0.6]);
    snailEnd(p, t, x - 0.02, -0.07, 0.078, 1.6);
  }
  fold(p, t, [[-0.06, -0.92], [0.12, -0.84], [0.16, -0.64], [0.02, -0.5], [-0.24, -0.46], [-0.38, -0.54], [-0.34, -0.66], [-0.22, -0.72], [-0.18, -0.86]]);
  for (const [x, s] of [[0.13, 1], [-0.15, -1]] as const) fold(p, t, [[x, -0.88], [x + s * 0.12, -0.78], [x + s * 0.15, -0.54], [x + s * 0.05, -0.46], [x - s * 0.02, -0.62]], () => hem(p, t, [x - 0.2, -0.56], [x + 0.2, -0.56]));
  button(p, t, -0.06, -0.72);
  p.ball(t.line, -0.36, -0.6, 0.042, 0.034, 0, 0);
  p.curve(t.line, 0.016, [[-0.32, -0.52], [-0.22, -0.5], [-0.12, -0.54]]);
};
const rabbit: Animal = (p, t) => {
  for (const [s, tip] of [[-1, -0.24], [1, 0.3]] as const) roll(p, t, [[s * 0.08, -0.6], [s * 0.12, -0.86], [tip, -1.08]], [0.075, 0.08, 0.035], [0.5]);
  fold(p, t, [[0, -0.46], [0.24, -0.34], [0.32, -0.1], [0.22, 0], [-0.22, 0], [-0.32, -0.1], [-0.24, -0.34]], () => hem(p, t, [-0.4, -0.24], [0.4, -0.24]));
  for (const s of [-1, 1]) snailEnd(p, t, s * 0.18, -0.06, 0.09, 1.8);
  fold(p, t, [[0, -0.72], [0.18, -0.64], [0.23, -0.48], [0.12, -0.34], [-0.12, -0.34], [-0.23, -0.48], [-0.18, -0.64]]);
  for (const s of [-1, 1]) button(p, t, s * 0.1, -0.54);
  p.poly(t.stripe, [[-0.03, -0.48], [0.03, -0.48], [0, -0.445]], 0.01, t.line);
};
const snake: Animal = (p, t) => {
  for (const [y, w] of [[-0.09, 0.42], [-0.25, 0.32]]) roll(p, t, [[-w, y], [0, y + 0.02], [w, y]], [0.1, 0.105, 0.1], [0.1, 0.3, 0.5, 0.7, 0.9]);
  snailEnd(p, t, 0.44, -0.09, 0.1);
  roll(p, t, [[0.24, -0.38], [0.02, -0.42], [-0.12, -0.56], [0.0, -0.76], [-0.08, -0.94], [-0.28, -0.92]], [0.08, 0.09, 0.085, 0.08, 0.085, 0.07], [0.15, 0.32, 0.5, 0.66]);
  button(p, t, -0.17, -0.96, 0.022);
  p.stroke(t.stripe, 0.02, (c) => {
    c.moveTo(-0.34, -0.9);
    c.lineTo(-0.44, -0.88);
    c.lineTo(-0.5, -0.92);
    c.moveTo(-0.44, -0.88);
    c.lineTo(-0.49, -0.84);
  });
};
const peacock: Animal = (p, t) => {
  // A pleated fan
  const n = 13;
  for (let i = 0; i < n; i++) {
    const [a, b] = [mix(-3.02, -0.12, i / n), mix(-3.02, -0.12, (i + 1) / n)];
    p.form(i % 2 ? t.base : t.light, (c) => {
      c.moveTo(0.06, -0.08);
      c.lineTo(...polar(0.72, a, 0.06, -0.12));
      c.quadraticCurveTo(...polar(0.8, (a + b) / 2, 0.06, -0.12), ...polar(0.72, b, 0.06, -0.12));
      c.closePath();
    }, 0.014, t.line);
    if (t.folding > (i % 2 ? 0.2 : 0.5)) {
      p.disc(t.stripe, ...polar(0.62, (a + b) / 2, 0.06, -0.12), 0.05);
      p.disc(t.light, ...polar(0.62, (a + b) / 2, 0.06, -0.12), 0.02);
    }
    p.line(t.stripe, 0.026, polar(0.46, a + 0.02, 0.06, -0.12), polar(0.46, b - 0.02, 0.06, -0.12));
  }
  roll(p, t, [[0.08, -0.06], [-0.08, -0.16], [-0.02, -0.38], [-0.06, -0.54], [-0.16, -0.5]], [0.14, 0.13, 0.08, 0.07, 0.04], [0.45]);
  button(p, t, -0.09, -0.55, 0.02);
  for (const k of [-0.05, 0.01, 0.07]) {
    p.line(t.line, 0.012, [-0.05, -0.6], [-0.05 + k, -0.7]);
    p.disc(t.stripe, -0.05 + k, -0.71, 0.018);
  }
};
const snail: Animal = (p, t) => {
  roll(p, t, [[0.52, -0.05], [0.0, -0.06], [-0.32, -0.1], [-0.44, -0.3], [-0.42, -0.44]], [0.045, 0.075, 0.09, 0.08, 0.085], [0.5, 0.7]);
  for (const s of [-1, 1]) {
    p.line(t.line, 0.022, [-0.44 + s * 0.03, -0.5], [-0.46 + s * 0.09, -0.66]);
    button(p, t, -0.46 + s * 0.09, -0.67, 0.032);
  }
  snailEnd(p, t, 0.1, -0.36, 0.32, 3.2);
  for (const a of [3.4, 4.2, 5.0]) if (t.folding > 0.3) p.line(t.stripe, 0.03, polar(0.24, a, 0.1, -0.36), polar(0.3, a, 0.1, -0.36));
  p.arc(t.line, 0.016, -0.47, -0.42, 0.04, 0.5, 2.6);
};
const crocodile: Animal = (p, t) => {
  roll(p, t, [[0.24, -0.12], [0.6, -0.1], [0.86, -0.2], [0.94, -0.36]], [0.13, 0.1, 0.06, 0.025], [0.3, 0.5, 0.7]);
  fold(p, t, [[-0.3, -0.04], [-0.28, -0.26], [0.0, -0.32], [0.3, -0.26], [0.36, -0.04], [0, 0]], () => {
    for (const x of [-0.12, 0.06, 0.24]) hem(p, t, [x, -0.36], [x + 0.03, 0.04]);
  });
  for (const x of [-0.2, 0.26]) snailEnd(p, t, x, -0.06, 0.08, 1.6);
  roll(p, t, [[-0.28, -0.12], [-0.56, -0.08], [-0.8, -0.08]], [0.08, 0.06, 0.045], [0.6]);
  roll(p, t, [[-0.26, -0.26], [-0.56, -0.24], [-0.84, -0.3]], [0.1, 0.07, 0.055], [0.7]);
  for (let i = 0; i < 6; i++) p.poly(t.light, [[-0.78 + i * 0.075, -0.235 + i * 0.008], [-0.72 + i * 0.075, -0.228 + i * 0.008], [-0.75 + i * 0.075, -0.165]], 0.01, t.line);
  snailEnd(p, t, -0.32, -0.38, 0.07, 1);
  button(p, t, -0.32, -0.38, 0.032);
};
const giraffe: Animal = (p, t) => {
  for (const x of [0.02, 0.18, 0.36]) roll(p, t, [[x, -0.36], [x, -0.05]], [0.062, 0.058], [0.7]);
  fold(p, t, [[-0.08, -0.3], [-0.04, -0.52], [0.2, -0.58], [0.44, -0.5], [0.46, -0.32], [0.2, -0.26]], () => hem(p, t, [0.26, -0.62], [0.26, -0.2]));
  roll(p, t, [[0.02, -0.42], [-0.1, -0.74], [-0.14, -1.06]], [0.11, 0.08, 0.07], [0.2, 0.42, 0.62, 0.8]);
  roll(p, t, [[-0.12, -1.08], [-0.26, -1.06], [-0.38, -1.0]], [0.085, 0.07, 0.055]);
  for (const s of [-1, 1]) {
    p.line(t.line, 0.022, [-0.12 + s * 0.03, -1.14], [-0.12 + s * 0.05, -1.24]);
    p.disc(t.stripe, -0.12 + s * 0.05, -1.25, 0.026);
  }
  p.blob(t.base, [[-0.05, -1.1], [0.1, -1.18], [0.12, -1.08], [-0.02, -1.04]], p.rim, t.line);
  button(p, t, -0.2, -1.1, 0.022);
};
const turtle: Animal = (p, t) => {
  for (const x of [-0.28, 0.3]) snailEnd(p, t, x, -0.07, 0.09, 1.6);
  roll(p, t, [[-0.2, -0.14], [-0.44, -0.16], [-0.54, -0.28]], [0.08, 0.08, 0.1], [0.4]);
  fold(p, t, [[-0.42, -0.1], [-0.34, -0.36], [0, -0.52], [0.34, -0.36], [0.44, -0.1], [0, -0.06]], () => {
    creases(p, t, [[[-0.16, -0.5], [-0.2, -0.28], [-0.24, -0.06]], [[0.16, -0.5], [0.2, -0.28], [0.26, -0.06]], [[-0.4, -0.27], [0, -0.33], [0.4, -0.27]]]);
    hem(p, t, [-0.5, -0.12], [0.5, -0.12]);
  });
  button(p, t, -0.58, -0.32, 0.024);
  p.curve(t.line, 0.015, [[-0.62, -0.23], [-0.57, -0.21], [-0.51, -0.23]]);
};

// ── The hotel ─────────

interface Hotel {
  towel: (i: number) => Cloth;
  /** Bold covers */
  cover: (i: number) => string;
  white: string;
  line: string;
  wood: string;
  gold: string;
  dark: string;
  water: string;
  red: string;
  folding: number;
  size: number;
  /** Whether guest number k is in */
  guest: (k: number) => boolean;
  wear: () => Wear;
}
/** A towel animal, larger or smaller with the control */
const put = (pen: Pen, h: Hotel, animal: Animal, i: number, x: number, y: number, size = 0.8, mirror = false, turn = 0) => pen.at(x, y, size * h.size, (p) => animal(p, h.towel(i)), turn, mirror, pen.rim / size);

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.44], [0.15, -0.44]], feet: [[-0.06, 0], [0.06, 0]] };
function person(pen: Pen, h: Hotel, k: number, x: number, y: number, pose: Partial<Pose>, extra: Extras = {}, size = 0.86, clothes: Partial<Wear> = {}, mirror = false) {
  const wear = { ...h.wear(), ...clothes };
  if (h.guest(k)) pen.at(x, y, size, (p) => drawPerson(p, wear, { ...STAND, ...pose }, extra), 0, mirror, 0.022);
}
const maid = (h: Hotel): Partial<Wear> => ({ top: h.dark, low: h.dark, trim: h.white, cloth: 5, legs: 'trousers', sleeve: 0.45, beard: 0 });
const tiara = (h: Hotel) => (pen: Pen) => pen.form(h.white, (c) => {
  c.moveTo(-0.72, -0.72);
  for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.6 + i * 0.4, -1.3, -0.36 + i * 0.36, -0.92 + Math.abs(i - 1.5) * 0.08);
  c.quadraticCurveTo(0, -0.7, -0.72, -0.72);
}, 0.1, h.line);
/** A thick bathrobe: long, closed, with a collar */
const robe = (h: Hotel, color: string): { clothes: Partial<Wear>; chest: (pen: Pen) => void } => ({
  clothes: { top: color, low: color, legs: 'skirt', sleeve: 0.95, cloth: 0, trim: h.white },
  chest: (p) => {
    p.curve(h.white, 0.034, [[-0.05, 0.0], [0.0, 0.16], [0.05, 0.32]]);
    p.curve(h.white, 0.034, [[0.05, 0.0], [0.02, 0.1], [0.0, 0.16]]);
    p.line(h.white, 0.03, [-0.08, 0.26], [0.08, 0.26]);
  },
});

function bed(pen: Pen, h: Hotel, i: number, from: number, to: number) {
  const top = -0.36;
  pen.box(h.wood, from - 0.05, -0.82, 0.1, 0.82, 0.04, pen.rim, h.line);
  pen.box(h.wood, to - 0.03, -0.5, 0.08, 0.5, 0.03, pen.rim, h.line);
  pen.blob(h.white, [[from + 0.06, top], [from + 0.05, top - 0.13], [from + 0.22, top - 0.18], [from + 0.42, top - 0.12], [from + 0.42, top]], pen.rim, h.line);
  const cover = h.cover(i);
  const [a, b] = [from + 0.05, to - 0.03];
  const cloth: Trace = (c) => {
    c.moveTo(a, top + 0.03);
    c.quadraticCurveTo((a + b) / 2, top - 0.03, b, top + 0.03);
    c.lineTo(b, -0.06);
    for (let k = 0; k < 6; k++) c.quadraticCurveTo(b - ((k + 0.5) / 6) * (b - a), k % 2 ? -0.1 : -0.02, b - ((k + 1) / 6) * (b - a), -0.06);
    c.closePath();
  };
  pen.form(cover, cloth, pen.rim, h.line);
  pen.clip(cloth, () => {
    const mark = lerpColor(cover, h.white, 0.55);
    const second = distinct(cover, [h.cover(i + 2), h.gold, h.dark], 80);
    const kind = wrap(i, 4);
    if (kind === 0) for (let x = a; x < b + 0.2; x += 0.2) pen.facet(mark, [x, -0.45], [x + 0.1, -0.45], [x + 0.02, 0], [x - 0.08, 0]);
    if (kind === 1) for (let j = 0; j < 3; j++) for (let x = a + (j % 2) * 0.09; x < b; x += 0.18) {
      pen.disc(j % 2 ? second : mark, x, -0.29 + j * 0.11, 0.045);
    }
    if (kind === 2) for (let j = 0; j < 2; j++) for (let x = a; x < b + 0.1; x += 0.17) pen.facet((j + Math.round(x / 0.17)) % 2 ? second : mark, [x, -0.38 + j * 0.17], [x + 0.085, -0.295 + j * 0.17], [x, -0.21 + j * 0.17], [x - 0.085, -0.295 + j * 0.17]);
    if (kind === 3) for (let j = 0; j < 3; j++) pen.stroke(j % 2 ? second : mark, 0.045, (c) => {
      for (let k = 0; a + k * 0.1 < b + 0.1; k++) c.lineTo(a + k * 0.1, -0.29 + j * 0.105 + (k % 2) * 0.05);
    });
    pen.flat(h.white, a - 0.1, top - 0.06, b - a + 0.2, 0.09);
  });
}
function lamp(pen: Pen, h: Hotel, x: number, long = 0.24) {
  pen.line(h.line, 0.022, [x, -1.36], [x, -1.36 + long]);
  pen.disc(withAlpha(h.gold, 0.28), x, -1.3 + long, 0.42, 0.34);
  pen.form(h.gold, (c) => {
    c.moveTo(x - 0.09, -1.36 + long);
    c.lineTo(x + 0.09, -1.36 + long);
    c.lineTo(x + 0.2, -1.2 + long);
    c.lineTo(x - 0.2, -1.2 + long);
    c.closePath();
  }, pen.rim, h.line);
}
function nightWindow(pen: Pen, h: Hotel, x: number) {
  pen.box(h.dark, x - 0.24, -1.14, 0.48, 0.54, 0.02, 0.05, h.wood);
  pen.disc(h.gold, x + 0.07, -0.95, 0.085);
  for (const [dx, dy] of [[-0.14, -1.02], [-0.06, -0.84], [0.14, -0.76]]) pen.disc(h.white, x + dx, dy, 0.013);
  pen.line(h.wood, 0.022, [x, -1.14], [x, -0.6]);
  for (const s of [-1, 1]) pen.form(h.cover(1), (c) => {
    c.moveTo(x + s * 0.32, -1.2);
    c.lineTo(x + s * 0.12, -1.2);
    c.quadraticCurveTo(x + s * 0.14, -0.86, x + s * 0.27, -0.8);
    c.lineTo(x + s * 0.32, -0.52);
    c.closePath();
  }, pen.rim, h.line);
}

type Room = (pen: Pen, h: Hotel) => void;
/** Rooms go from -1.05 to 1.05 and up to -1.36. */
const ROOMS: readonly Room[] = [
  (p, h) => { // Two swans make a heart, the maid winks
    lamp(p, h, -0.3, 0.1);
    bed(p, h, 0, -0.98, 0.5);
    put(p, h, swan, 0, 0.12, -0.35, 0.82);
    put(p, h, swan, 0, -0.52, -0.35, 0.82, true);
    person(p, h, 0, 0.78, 0, { hands: [[-0.17, -0.52], [0.17, -0.52]], face: -0.3, mood: 'wink' }, { hat: tiara(h), held: [null, (g) => {
      for (const [i, y] of [0, -0.07, -0.14].entries()) g.box(h.towel(i + 1).base, -0.36, y - 0.06, 0.38, 0.065, 0.03, 0.02, h.line);
    }] }, 0.96, maid(h));
  },
  (p, h) => { // An elephant on the bed
    nightWindow(p, h, -0.62);
    bed(p, h, 1, -0.98, 0.98);
    put(p, h, elephant, 1, 0.02, -0.35, 1.0);
    person(p, h, 0, 0.76, -0.36, { hip: [0, -0.2], neck: [0.02, -0.52], hands: [[-0.16, -0.7], [0.18, -0.66]], arms: [-1, 1], feet: [[-0.36, -0.02], [-0.28, 0.0]], legs: [1, 1], face: -0.6, mood: 'open' }, {}, 0.8, { cloth: 1 });
  },
  (p, h) => { // The monkey found the lamp
    lamp(p, h, 0.1, 0.12);
    bed(p, h, 2, -0.98, 0.98);
    person(p, h, 0, -0.62, -0.3, { hip: [0, -0.12], neck: [0.02, -0.44], hands: [[-0.14, -0.2], [0.18, -0.2]], feet: [[0.3, 0.02], [0.36, 0.04]], legs: [1, 1], face: 0.5, mood: 'laugh' }, { hat: nightCap(h.red, h.white, 1) }, 0.84, { cloth: 2 });
    p.box(h.cover(2), -0.86, -0.36, 0.72, 0.12, 0.05, p.rim, h.line);
    put(p, h, monkey, 2, 0.16, -0.36, 0.76);
    put(p, h, turtle, 4, 0.66, -0.35, 0.54);
  },
  (p, h) => { // A lobster in the bath, and no towel that dares
    for (const x of [-0.75, -0.2]) p.ball(lerpColor(h.water, h.white, 0.6), x, -1.12, 0.05, 0.05, 0, 0.012, h.line);
    p.disc(lerpColor(h.water, h.white, 0.3), -0.36, -0.42, 0.62, 0.13);
    put(p, h, lobster, 3, -0.36, -0.34, 0.86);
    p.form(h.white, (c) => {
      c.moveTo(-1.0, -0.46);
      c.bezierCurveTo(-0.96, -0.02, -0.8, -0.06, -0.36, -0.06);
      c.bezierCurveTo(0.08, -0.06, 0.24, -0.02, 0.28, -0.46);
      c.closePath();
    }, p.rim, h.line);
    p.limb(h.white, [[-1.02, -0.47], [0.3, -0.47]], [0.036, 0.036], p.rim, h.line);
    for (const [x, r] of [[-0.86, 0.07], [-0.74, 0.09], [-0.62, 0.06], [0.0, 0.07], [0.12, 0.09]]) p.ball(h.white, x, -0.5, r, r, 0, 0.014, h.water);
    for (const x of [-0.78, 0.06]) p.ball(h.gold, x, -0.04, 0.05, 0.05, 0, p.rim, h.line);
    const own = robe(h, h.cover(3));
    person(p, h, 0, 0.72, 0, { hands: [[-0.13, -0.6], [0.13, -0.6]], face: -0.4, mood: 'sour' }, { chest: own.chest }, 0.94, own.clothes);
    for (const [x, y] of [[0.52, -0.94], [0.92, -0.98], [0.56, -0.3], [0.9, -0.36]]) p.ball(h.water, x, y, 0.018, 0.028, 0, 0.01, h.line);
  },
  (p, h) => { // Peacock, and nobody dares to pull the cover
    lamp(p, h, -0.72, 0.16);
    bed(p, h, 3, -0.98, 0.98);
    put(p, h, peacock, 4, 0.26, -0.35, 1.0);
    p.at(-0.72, -0.56, 0.11, (q) => drawHead(q, { ...h.wear(), beard: 0 }, 0.4, 'sleep', nightCap(h.cover(1), h.white, -1)), 0, false, 0.12);
    p.blob(h.cover(3), [[-0.96, -0.34], [-0.94, -0.46], [-0.7, -0.48], [-0.4, -0.42], [-0.26, -0.33]], p.rim, h.line);
  },
  (p, h) => { // A crocodile, and two eyes under the pillow
    nightWindow(p, h, 0.62);
    bed(p, h, 0, -0.98, 0.98);
    const wear = h.wear();
    if (h.guest(0)) {
      p.at(-0.68, -0.6, 0.13, (q) => drawHead(q, { ...wear, beard: 0 }, 0.4, 'open'), 0, false, 0.12);
      p.blob(h.cover(0), [[-0.98, -0.32], [-0.94, -0.52], [-0.7, -0.555], [-0.46, -0.5], [-0.4, -0.32]], p.rim, h.line);
      for (const x of [-0.82, -0.56]) p.ball(wear.skin, x, -0.54, 0.045, 0.036, 0, 0.016);
    }
    put(p, h, crocodile, 5, 0.34, -0.35, 0.76);
  },
  (p, h) => { // The trolley: clean towels, still quiet, and a giraffe
    p.box(h.white, -0.98, -0.52, 0.9, 0.42, 0.03, p.rim, h.line);
    p.flat(h.cover(1), -0.97, -0.44, 0.88, 0.08);
    for (const x of [-0.84, -0.22]) p.ball(h.dark, x, -0.05, 0.05, 0.05, 0, p.rim, h.line);
    for (const [i, x] of [-0.86, -0.7].entries()) snailEnd(p, h.towel(i), x, -0.6, 0.075);
    snailEnd(p, h.towel(2), -0.78, -0.73, 0.075);
    for (let i = 0; i < 4; i++) {
      const t = h.towel(i + 1);
      p.box(t.base, -0.52, -0.6 - i * 0.085, 0.38, 0.085, 0.035, p.rim, h.line);
      p.flat(t.stripe, -0.24, -0.59 - i * 0.085, 0.03, 0.066);
    }
    put(p, h, giraffe, 6, 0.62, 0, 0.96, true);
    person(p, h, 0, 0.14, 0, { hip: [0, -0.46], neck: [-0.03, -0.78], hands: [[-0.24, -0.56], [-0.22, -0.52]], face: -0.7, mood: 'wink' }, { hat: tiara(h) }, 0.92, maid(h));
  },
  (p, h) => { // The slow race
    nightWindow(p, h, 0);
    put(p, h, snail, 0, -0.62, 0, 0.8);
    put(p, h, turtle, 3, 0.2, 0, 0.8);
    person(p, h, 0, 0.84, 0, { hands: [[-0.22, -1.04], [0.2, -1.02]], arms: [-1, 1], face: -0.3, mood: 'laugh' }, {}, 0.9, { cloth: 4 });
  },
  (p, h) => { // Good dog, and a snake that came out of the suitcase
    lamp(p, h, -0.56, 0.12);
    put(p, h, dog, 2, -0.64, 0, 0.92);
    p.box(h.wood, 0.08, -0.26, 0.86, 0.26, 0.04, p.rim, h.line);
    for (const x of [0.24, 0.78]) p.flat(h.gold, x - 0.03, -0.25, 0.06, 0.24);
    p.poly(lerpColor(h.wood, h.dark, 0.3), [[0.12, -0.26], [0.08, -0.64], [0.9, -0.64], [0.9, -0.26]], p.rim, h.line);
    put(p, h, snake, 5, 0.5, -0.24, 0.84);
    person(p, h, 0, -0.1, 0, { hip: [-0.02, -0.46], neck: [-0.05, -0.78], hands: [[-0.2, -0.98], [0.14, -0.96]], arms: [-1, 1], face: 0.4, mood: 'open' }, { hat: peakCap(h.red, 1) }, 0.84, { top: h.red, low: h.dark, trim: h.gold, cloth: 1, legs: 'trousers', sleeve: 0.95 });
  },
  (p, h) => { // Rabbits, everywhere rabbits
    bed(p, h, 2, -0.98, 0.98);
    put(p, h, rabbit, 1, -0.24, -0.35, 0.8);
    put(p, h, rabbit, 4, 0.26, -0.35, 0.66, true);
    put(p, h, rabbit, 6, 0.66, -0.35, 0.56);
    lamp(p, h, 0.52, 0.06);
    const own = robe(h, h.cover(0));
    person(p, h, 0, -0.74, -0.34, { hip: [0, -0.16], neck: [0.02, -0.48], hands: [[0.12, -0.3], [0.2, -0.32]], feet: [[0.26, 0.3], [0.34, 0.32]], face: 0.6, mood: 'happy' }, { chest: own.chest, hat: towelTurban(h.white, h.water) }, 0.84, { ...own.clothes, legs: 'trousers' });
  },
];

// scheme-mode: semantic — bg tints the wallpapers, foregrounds for covers, towels and clothes
export const towelFoldAnimals: PatternGenerator = {
  name: 'towel-fold-animals',
  displayName: 'Towel Fold Animals',
  description:
    'At night the folded hotel towels wake up. Swans make a heart on the bed, an elephant lifts its terry trunk, a monkey hangs from the lamp, a lobster takes the bath, a wet guest dares not dry off and the maid winks.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towelSize = getParam(options, paramDefs, 'towelSize');
    const folding = getParam(options, paramDefs, 'folding');
    const hotel = getParam(options, paramDefs, 'hotel');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 56);
    const [slideX, slideY, firstRoom, roomStep, firstWall, firstTowel, firstCover] = rolls(forkRand(rand), 7);
    const roomAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.16, 1.46];
    const [offX, offY] = [(slideX - 0.5) * across, 0.55 + (slideY - 0.5) * 0.5];

    const line = lerpColor(ink, look.brights[0], 0.05);
    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const white = lerpColor(pale, tone(45, 0.9, 1), 0.04);
    const cloth = (base: string, stripe: string): Cloth => ({ base, stripe, line, folding, shade: lerpColor(base, single ? ink : lerpColor(ink, tone(260, 0.4, 0.4), 0.4), 0.2), light: lerpColor(base, white, 0.6) });
    const red = tone(6, 0.52, 0.44);
    const blue = tone(212, 0.48, 0.34);
    const towels = [
      cloth(white, blue),
      cloth(lerpColor(tone(205, 0.72, 0.8), white, 0.3), white),
      cloth(lerpColor(tone(46, 0.8, 0.86), white, 0.3), red),
      cloth(red, lerpColor(white, red, 0.1)),
      cloth(lerpColor(tone(345, 0.72, 0.74), white, 0.2), white),
      cloth(tone(140, 0.62, 0.62), tone(48, 0.86, 0.96)),
      cloth(lerpColor(white, tone(36, 0.7, 0.8), 0.3), tone(28, 0.5, 0.4)),
    ];
    const covers = look.brights.map((color) => toned(look, color, 0.46));
    // Quiet walls, so that the towels stand out
    const walls = (single ? [0.36, 0.46, 0.4] : [225, 330, 165, 270]).map((hue, i) => (single ? lerpColor(ink, pale, night ? hue * 0.6 : hue) : lerpColor(toned(look, near(look, hue, 0.4), night ? 0.26 : 0.42 + (i % 2) * 0.04), lerpColor(ink, pale, night ? 0.22 : 0.42), 0.35)));
    const floor = tone(24, night ? 0.34 : 0.4, 0.3);
    const turn = pick([1, 3, 7, 9], roomStep);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const y = offY + row * down;
      const shift = offX + row * across * 0.42;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const x = shift + col * across;
        const [side, towelRoll] = rolls(roomAt(row, col), 2);
        if (Math.abs(x) > halfX + across * 0.6) continue;
        const serial = col + row * 3;
        const wall = walls[wrap(col + row * 2 + Math.floor(firstWall * walls.length), walls.length)];
        const crowd = crowdAt(row, col);
        const h: Hotel = {
          towel: (i) => towels[wrap(i + Math.floor((firstTowel + towelRoll) * 7), 7)],
          cover: (i) => covers[wrap(i + serial + Math.floor(firstCover * covers.length), covers.length)],
          white,
          line,
          wood: tone(28, 0.52, 0.5),
          gold: tone(48, 0.84, 0.94),
          dark: lerpColor(ink, tone(225, 0.35, 0.2), 0.35),
          water: tone(200, 0.68, 0.66),
          red,
          folding,
          size: towelSize,
          guest: (k) => wrap((serial * 3 + k) * 0.618 + firstWall, 1) < hotel,
          wear: () => wearOf(look, crowd, wall, look.brights.map((color) => toned(look, color, 0.6))),
        };
        pen.at(x, y, 1, (p) => {
          p.flat(wall, -across / 2, -down + 0.08, across, down);
          // Wallpaper
          const mark = lerpColor(wall, pale, 0.13);
          const kind = wrap(col + row * 2, 3);
          p.stroke(mark, kind === 0 ? 0.06 : 0.022, (c) => {
            if (kind === 0) for (let k = -4; k <= 4; k++) {
              c.moveTo(k * 0.24, -down + 0.08);
              c.lineTo(k * 0.24, -0.1);
            } else for (let j = 0; j < 6; j++) for (let k = -5; k <= 5; k++) {
              const [px, py] = [(k + (j % 2) * 0.5) * 0.2, -1.26 + j * 0.2];
              if (kind === 1) {
                c.moveTo(px - 0.04, py);
                c.quadraticCurveTo(px, py - 0.07, px + 0.04, py);
              } else {
                c.moveTo(px, py - 0.04);
                c.lineTo(px + 0.03, py);
                c.lineTo(px, py + 0.04);
                c.lineTo(px - 0.03, py);
                c.closePath();
              }
            }
          });
          p.flat(floor, -across / 2, -0.1, across, 0.2);
          p.flat(lerpColor(floor, white, 0.4), -across / 2, -0.115, across, 0.03);
          p.clip((c) => c.rect(-across / 2, -down + 0.08, across, down), () => ROOMS[wrap(serial * turn + Math.floor(firstRoom * 10), 10)](p, h));
        }, 0, side < 0.5);
      }
      // Walls and ceilings
      const beam = lerpColor(tone(35, 0.74, 0.86), white, 0.4);
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) pen.box(beam, shift + (col + 0.5) * across - 0.035, y - down + 0.06, 0.07, down, 0, 0.016, line);
      pen.box(beam, -halfX - 0.2, y + 0.03, halfX * 2 + 0.4, 0.07, 0, 0.016, line);
    }
    ctx.restore();
  },
};
