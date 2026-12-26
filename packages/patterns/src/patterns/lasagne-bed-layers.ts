import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'layerHeight', label: 'Layer Height', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'filling', label: 'Filling', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'sleepers', label: 'Sleepers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Hats sit on a head with a radius of one. */
const cookHat = (color: string) => (pen: Pen) => {
  for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.62, -1.42, 0.5], [0, -1.68, 0.6]]) pen.ball(color, x, y, r);
  pen.box(color, -0.84, -1.34, 1.68, 0.84, 0.1);
  pen.flat(color, -0.7, -1.5, 1.4, 0.4);
  for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(pen.look, color, 0.22), 0.06, [x, -1.24], [x + 0.02, -0.82]);
};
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

// ── The pantry ─────────

interface Pantry {
  pasta: string;
  tomato: string;
  basil: string;
  spinach: string;
  cheese: string;
  milk: string;
  ham: string;
  purple: string;
  crust: string;
  line: string;
}

/** One place in bed or between the beds. The pen stands on the sheet, y goes up to about -0.7. */
interface Spot {
  pen: Pen;
  look: Look;
  food: Pantry;
  room: string;
  rand: Rand;
  /** Clothes for the next cook */
  cook: (child?: boolean) => Wear;
  /** Roll that decides on blanket and pillow */
  kind: number;
}

type Blanket = 'basil' | 'cheese' | 'ham' | 'ravioli' | 'spinach' | 'salami';
const BLANKETS: readonly Blanket[] = ['basil', 'cheese', 'ham', 'ravioli', 'spinach', 'salami'];

/** A body under a cover. It starts at the shoulders and hangs over the edge of the bed. */
function blanket({ food, look }: Spot, pen: Pen, kind: Blanket, from: number, to: number, high = 0.26) {
  const w = to - from;
  const at = (t: number, y: number): Dot => [from + w * t, y];
  const top: Dot[] = [at(0, -0.06), at(0.05, -high * 0.9), at(0.24, -high * 1.04), at(0.5, -high * 0.84), at(0.76, -high * 0.74), at(0.9, -high * 1.06), at(1, -high * 0.7)];
  const hem = (count: number, low: number, deepness: number): Dot[] => Array.from({ length: count }, (_, i) => at(1.02 - (i / (count - 1)) * 1.04, low + (i % 2 ? deepness : 0)));
  const outline: Record<Blanket, Dot[]> = {
    basil: [...top, at(1.16, -0.02), at(0.94, 0.1), at(0.66, 0.13), at(0.3, 0.12), at(0.02, 0.06)],
    spinach: [...top, ...hem(9, 0.07, 0.05)],
    cheese: [...top, at(1.03, 0.08), at(0.98, 0.17), at(0.92, 0.09), at(0.6, 0.08), at(0.52, 0.15), at(0.44, 0.08), at(0.1, 0.08), at(0.02, 0.14), at(-0.02, 0.05)],
    ham: [...top, at(1.03, 0.06), at(0.8, 0.12), at(0.5, 0.09), at(0.2, 0.13), at(-0.01, 0.06)],
    ravioli: [...top, ...hem(13, 0.09, 0.03)],
    salami: [...top, at(1.02, 0.08), at(0.5, 0.12), at(0, 0.08)],
  };
  const color = { basil: food.basil, spinach: food.spinach, cheese: food.cheese, ham: food.ham, ravioli: light(look, food.pasta, 0.35), salami: food.tomato }[kind];
  const trace: Trace = (c) => traceSmooth(c, outline[kind]);
  const shade = deep(look, color, 0.24);
  pen.form(color, trace, pen.rim, food.line);
  pen.clip(trace, () => {
    // The shadow side of the body
    pen.blob(shade, [at(-0.1, -0.03), at(0.3, 0.0), at(0.7, -0.02), at(1.2, -0.08), at(1.2, 0.3), at(-0.1, 0.3)], 0);
    if (kind === 'basil' || kind === 'spinach') {
      const vein = light(look, color, 0.36);
      pen.curve(vein, 0.022, [at(-0.02, -0.12), at(0.4, -0.08), at(0.8, -0.1), at(1.12, -0.04)]);
      for (let i = 0; i < 5; i++) for (const s of [-1, 1]) pen.curve(vein, 0.012, [at(0.1 + i * 0.18, -0.1), at(0.18 + i * 0.18, -0.1 + s * 0.08), at(0.27 + i * 0.18, -0.1 + s * 0.19)]);
    } else if (kind === 'cheese') for (const [t, y, r] of [[0.16, -0.14, 0.04], [0.4, -0.06, 0.055], [0.62, -0.13, 0.035], [0.8, 0.0, 0.05], [0.24, 0.04, 0.03], [0.93, -0.18, 0.03]]) {
      pen.disc(deep(look, color, 0.36), ...at(t, y), r, r * 0.8);
      pen.disc(shade, at(t, y)[0] + r * 0.2, y + r * 0.2, r * 0.75, r * 0.6);
    } else if (kind === 'ham') {
      pen.curve(food.milk, 0.045, outline.ham, true);
      for (const t of [0.24, 0.52, 0.8]) pen.curve(light(look, color, 0.5), 0.016, [at(t, -0.2), at(t + 0.05, -0.1), at(t - 0.02, 0.02)]);
    } else if (kind === 'ravioli') {
      for (let j = 0; j < 3; j++) for (let i = 0; i < 6; i++) pen.ball(j % 2 === i % 2 ? food.basil : food.tomato, ...at(0.09 + i * 0.17, -0.2 + j * 0.12), 0.034, 0.03, 0, 0.01, food.line);
      for (let i = 0; i < 6; i++) pen.line(shade, 0.012, at(0.175 + i * 0.17, -0.4), at(0.175 + i * 0.17, 0.2));
      for (const y of [-0.14, -0.02]) pen.line(shade, 0.012, at(-0.1, y), at(1.1, y));
    } else for (let j = 0; j < 3; j++) for (let i = 0; i < 6; i++) pen.disc(j % 2 ? food.milk : light(look, food.ham, 0.4), ...at(0.06 + i * 0.18 + (j % 2) * 0.08, -0.21 + j * 0.11), 0.026, 0.02, i);
  });
}

function pillow({ food, look }: Spot, pen: Pen, kind: number, x: number, y: number) {
  if (kind % 3 === 0) {
    // A cushion of filled pasta with a crimped rim
    const w = 0.21;
    const h = 0.13;
    const rim: Dot[] = [];
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * TAU;
      const [cx, cy] = [Math.cos(a), Math.sin(a)];
      const square = 1 / Math.max(Math.abs(cx), Math.abs(cy)) ** 0.72;
      rim.push([x + cx * w * square * (i % 2 ? 1.05 : 0.95), y + cy * h * square * (i % 2 ? 1.06 : 0.94)]);
    }
    pen.poly(light(look, food.pasta, 0.5), rim, pen.rim, food.line);
    pen.ball(light(look, food.pasta, 0.7), x, y - 0.005, 0.15, 0.085, 0, 0.01, deep(look, food.pasta, 0.3));
  } else if (kind % 3 === 1) {
    pen.ball(food.milk, x, y, 0.21, 0.13, -0.05, pen.rim, food.line);
    pen.disc(deep(look, food.milk, 0.1), x + 0.02, y + 0.05, 0.15, 0.05);
  } else {
    pen.blob(food.milk, [[x - 0.22, y - 0.1], [x, y - 0.125], [x + 0.22, y - 0.1], [x + 0.2, y + 0.02], [x + 0.22, y + 0.11], [x, y + 0.12], [x - 0.22, y + 0.11], [x - 0.2, y]], pen.rim, food.line);
    for (const k of [-0.1, 0, 0.1]) pen.line(food.tomato, 0.018, [x + k, y - 0.105], [x + k, y + 0.1]);
  }
}

const hatOf = ({ look, food }: Spot, wear: Wear, roll: number, way = -1) => (roll < 0.45 ? cookHat(lerpColor(look.pale, look.bg, look.night ? 0 : 0.2)) : roll < 0.85 ? nightCap(wear.extra, food.milk, way) : undefined);

interface Sleep {
  x?: number;
  kind?: number;
  mood?: Mood;
  /** An arm on the cover, and what it holds */
  hug?: (pen: Pen) => void;
  arm?: boolean;
  feet?: boolean;
  child?: boolean;
  to?: number;
}

/** Someone in bed, head on the left */
function sleeper(spot: Spot, { x = 0, kind = spot.kind, mood = 'sleep', hug, arm = false, feet = false, child = false, to = child ? 0.36 : 0.62 }: Sleep = {}) {
  const { pen, rand, look } = spot;
  const wear = spot.cook(child);
  const [hatRoll, pillowRoll] = rolls(rand, 2);
  const r = child ? 0.105 : 0.12;
  pen.at(x, 0, 1, (p) => {
    pillow(spot, p, Math.floor(pillowRoll * 3), -0.5, -0.1);
    p.at(-0.4, -0.2, r, (head) => drawHead(head, { ...wear, specs: false }, 0.1, mood, hatOf(spot, wear, hatRoll)), -1.05, false, 0.12);
    // Collar of the pyjamas
    p.limb(wear.top, [[-0.26, -0.14], [-0.14, -0.14]], [0.075, 0.1]);
    if (feet) for (const [dx, dy] of [[0.04, -0.13], [0.08, -0.05]]) {
      p.limb(wear.skin, [[to - 0.06, dy], [to + dx, dy]], [0.036, 0.036]);
      p.ball(wear.skin, to + dx + 0.03, dy - 0.03, 0.036, 0.07);
      if (p.pixel > 90) for (const k of [-0.03, 0, 0.03]) p.disc(deep(look, wear.skin, 0.3), to + dx + 0.045, dy - 0.05 + k, 0.008);
    }
    blanket(spot, p, pick(BLANKETS, (kind * 0.618) % 1), -0.22, to, child ? 0.2 : 0.26);
    if (hug) p.at(0.02, -0.28, 1, hug);
    if (arm || hug) {
      p.limb(wear.top, [[-0.2, -0.17], [-0.1, -0.32], [0.05, -0.27]], [0.045, 0.042, 0.036]);
      drawHand(p, wear.skin, [0.085, -0.262], 0.2, 1, 0.032);
    }
  });
}

const tomato = (food: Pantry, look: Look, r: number) => (pen: Pen) => {
  pen.ball(food.tomato, 0, 0, r * 1.08, r * 0.94, 0, pen.rim, food.line);
  pen.disc(light(look, food.tomato, 0.45), -r * 0.42, -r * 0.36, r * 0.26, r * 0.16, -0.6);
  pen.poly(food.basil, starOf(5, r * 0.62, r * 0.2, r * 0.06, -r * 0.72), 0.008, food.line);
};

function mushroom(pen: Pen, food: Pantry, x: number, y: number, size: number, cap: string, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.form(cap, (c) => {
      c.moveTo(-0.5, -0.34);
      c.bezierCurveTo(-0.52, -1.02, 0.52, -1.02, 0.5, -0.34);
      c.quadraticCurveTo(0.34, -0.26, 0.17, -0.38);
      c.lineTo(0.15, -0.02);
      c.quadraticCurveTo(0, 0.06, -0.15, -0.02);
      c.lineTo(-0.17, -0.38);
      c.quadraticCurveTo(-0.34, -0.26, -0.5, -0.34);
    }, 0.06, food.line);
    p.stroke(lerpColor(cap, food.line, 0.3), 0.05, (c) => {
      c.moveTo(-0.3, -0.48);
      c.quadraticCurveTo(0, -0.76, 0.3, -0.48);
    });
  }, turn);
}

const LYING: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.16, -0.5]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
const cook = (spot: Spot, x: number, y: number, size: number, pose: Partial<Pose>, held?: Extras['held'], child = false, mirror = false) => {
  const wear = spot.cook(child);
  const [apron] = rolls(spot.rand, 1);
  const white = lerpColor(spot.look.pale, spot.look.bg, spot.look.night ? 0 : 0.2);
  if (apron < 0.7) Object.assign(wear, { cloth: 5, trim: distinct(wear.top, [white, spot.food.tomato], 60) });
  spot.pen.at(x, y, size, (p) => drawPerson(p, wear, { ...LYING, ...pose }, { hat: child ? nightCap(wear.extra, spot.food.milk) : cookHat(white), held }), 0, mirror, 0.024);
};

type Scene = (spot: Spot) => void;
/** People asleep. They come more often than the others. */
const ASLEEP: readonly Scene[] = [
  (s) => sleeper(s, { arm: true }),
  (s) => sleeper(s, { hug: tomato(s.food, s.look, 0.12) }), // The tomato is a hot-water bottle
  (s) => sleeper(s, { feet: true, to: 0.52 }),
  (s) => { // Three children under one cover
    const hands: [number, string][] = [];
    for (const [i, x] of [-0.42, -0.02, 0.38].entries()) {
      const wear = s.cook(true);
      if (i < 2) hands.push([x + 0.17, wear.skin]);
      const [hat] = rolls(s.rand, 1);
      pillow(s, s.pen, i + s.kind, x, -0.12);
      s.pen.at(x, -0.24 - (i % 2) * 0.02, 0.112, (head) => drawHead(head, { ...wear, specs: false, beard: 0 }, (i - 1) * 0.3, i === 1 ? 'happy' : 'sleep', hatOf(s, wear, hat, i === 1 ? 1 : -1)), (i - 1) * 0.22, false, 0.12);
    }
    blanket(s, s.pen, pick(BLANKETS, (s.kind * 0.618) % 1), -0.64, 0.6, 0.15);
    for (const [x, skin] of hands) s.pen.ball(skin, x, -0.14, 0.034, 0.03);
  },
  (s) => { // Snores until the cover lifts
    sleeper(s, { mood: 'snore', arm: true });
    const air = lerpColor(s.food.milk, s.room, 0.15);
    for (const [x, y, r] of [[-0.24, -0.42, 0.03], [-0.13, -0.52, 0.045], [0.04, -0.58, 0.062]]) s.pen.ball(air, x, y, r, r, 0, 0.012, s.food.line);
  },
  (s) => { // Two heads, one bed
    const wear = s.cook();
    const [hat] = rolls(s.rand, 1);
    pillow(s, s.pen, s.kind + 1, 0.56, -0.1);
    s.pen.at(0.48, -0.2, 0.12, (head) => drawHead(head, { ...wear, specs: false }, -0.1, 'sleep', hatOf(s, wear, hat, 1)), 1.05, false, 0.12);
    sleeper(s, { to: 0.36, arm: true });
  },
];

const AWAKE: readonly Scene[] = [
  (s) => { // Tucks a friend in
    sleeper(s, { x: -0.1, mood: 'happy' });
    cook(s, 0.6, 0.02, 0.74, { hip: [0.12, -0.45], neck: [-0.1, -0.7], hands: [[-0.42, -0.42], [-0.36, -0.36]], feet: [[0.04, 0], [0.2, 0]], face: -1, mood: 'happy', nod: 0.2 });
  },
  (s) => { // Stirs the sauce for tomorrow
    const { pen, food, look } = s;
    cook(s, -0.24, 0.02, 0.76, { hands: [[0.08, -0.62], [0.32, -0.68]], arms: [-1, -1], face: 0.7, feet: [[-0.1, 0], [0.06, 0]], mood: 'smile' }, [null, (p) => p.limb(food.crust, [[-0.04, -0.2], [0.12, 0.34]], [0.016, 0.018])]);
    pen.form(lerpColor(look.ink, look.pale, 0.3), (c) => {
      c.moveTo(-0.02, -0.28);
      c.lineTo(0.46, -0.28);
      c.bezierCurveTo(0.46, -0.02, 0.4, 0.02, 0.22, 0.02);
      c.bezierCurveTo(0.04, 0.02, -0.02, -0.02, -0.02, -0.28);
    }, pen.rim, food.line);
    pen.ball(food.tomato, 0.22, -0.28, 0.24, 0.05, 0, pen.rim, food.line);
    for (const [x, r] of [[0.12, 0.03], [0.24, 0.042], [0.34, 0.026]]) pen.ball(light(look, food.tomato, 0.3), x, -0.3, r, r * 0.8, 0, 0.01);
    pen.line(lerpColor(look.ink, look.pale, 0.55), 0.02, [0.05, -0.19], [0.07, -0.1]);
    for (const k of [0, 1]) pen.curve(lerpColor(food.milk, s.room, 0.3), 0.02, [[0.16 + k * 0.14, -0.4], [0.2 + k * 0.14, -0.47], [0.14 + k * 0.14, -0.54], [0.19 + k * 0.14, -0.62]]);
  },
  (s) => { // Climbs up a ladder of bread sticks and spaghetti
    const { pen, food } = s;
    for (const x of [-0.2, 0.06]) pen.limb(food.pasta, [[x, 0.03], [x + 0.02, -0.4], [x, -0.84]], [0.018, 0.018, 0.018], pen.rim, food.line);
    for (let i = 0; i < 7; i++) pen.limb(food.crust, [[-0.24, -0.06 - i * 0.12], [0.11, -0.07 - i * 0.12]], [0.018, 0.018], pen.rim, food.line);
    cook(s, -0.06, -0.12, 0.7, { hip: [0, -0.42], neck: [0.03, -0.72], hands: [[-0.14, -0.94], [0.16, -0.8]], feet: [[-0.1, -0.1], [0.1, 0.02]], legs: [-1, 1], face: 0.2, mood: 'laugh' });
    sleeper(s, { x: 0.72, child: true, kind: s.kind + 2 });
  },
  (s) => { // A last page of the cook book by the light of a mushroom
    const { pen, food, look } = s;
    const glow = near(look, 50, 0.85);
    for (const [r, a] of [[0.36, 0.12], [0.25, 0.18]]) pen.disc(withAlpha(glow, a), 0.62, -0.36, r);
    sleeper(s, { mood: 'calm', arm: true });
    pen.at(0.12, -0.36, 1, (p) => {
      p.poly(food.tomato, [[-0.15, -0.14], [0, -0.1], [0.15, -0.14], [0.15, 0.08], [0, 0.12], [-0.15, 0.08]], pen.rim, food.line);
      for (const k of [-1, 1]) p.poly(food.milk, [[0, -0.09], [k * 0.13, -0.13], [k * 0.13, 0.055], [0, 0.095]], 0.01, food.line);
      for (const k of [-1, 1]) for (const y of [-0.06, -0.02, 0.02]) p.line(lerpColor(food.milk, food.line, 0.5), 0.009, [k * 0.03, y], [k * 0.105, y - 0.022]);
    }, -0.1);
    mushroom(pen, food, 0.66, 0.02, 0.44, glow);
  },
  (s) => { // Parmesan falls like snow
    const { pen, food, look } = s;
    cook(s, 0.3, 0.02, 0.76, { hands: [[-0.26, -0.7], [-0.2, -0.86]], face: -0.6, arms: [1, 1], mood: 'laugh' }, [
      (p) => {
        p.box(lerpColor(look.ink, look.pale, 0.62), -0.16, -0.04, 0.24, 0.1, 0.02);
        for (let i = 0; i < 5; i++) p.disc(look.ink, -0.13 + i * 0.045, 0.012, 0.012);
      },
      (p) => p.poly(light(look, food.cheese, 0.3), [[-0.12, 0], [0.02, -0.1], [0.08, 0.02], [-0.06, 0.08]]),
    ]);
    for (let i = 0; i < 16; i++) pen.disc(light(look, food.cheese, 0.45), -0.46 + ((i * 0.618) % 1) * 0.62, -0.44 + ((i * 0.37) % 1) * 0.42, 0.018, 0.01, i);
    pen.blob(light(look, food.cheese, 0.45), [[-0.52, 0.02], [-0.36, -0.08], [-0.14, -0.13], [0.06, -0.06], [0.16, 0.02]]);
    const wear = s.cook(true);
    pen.at(-0.42, -0.16, 0.1, (head) => drawHead(head, { ...wear, specs: false }, 0.6, 'happy', nightCap(wear.extra, food.milk, -1)), -0.1, false, 0.12);
    pen.blob(light(look, food.cheese, 0.45), [[-0.62, 0.02], [-0.5, -0.08], [-0.34, -0.09], [-0.2, 0.02]]);
  },
  (s) => { // The oven door is the sunset
    const { pen, food, look } = s;
    const [w, h] = [0.74, 0.54];
    const frame = lerpColor(look.ink, look.pale, 0.3);
    pen.box(frame, -w / 2 - 0.05, -h - 0.13, w + 0.1, h + 0.1, 0.09, pen.rim, food.line);
    const glass: Trace = (c) => c.roundRect(-w / 2 + 0.02, -h - 0.06, w - 0.04, h - 0.04, 0.06);
    pen.form(near(look, 24, 0.5), glass, 0.014, food.line);
    pen.clip(glass, () => {
      const [cx, cy] = [0, -0.2];
      for (const [r, hue, tone] of [[0.44, 18, 0.56], [0.34, 28, 0.64], [0.24, 40, 0.74], [0.15, 50, 0.88]]) pen.disc(near(look, hue, tone), cx, cy, r);
      pen.flat(near(look, 8, 0.36), -w, cy, w * 2, 0.5);
      for (const [y, k] of [[-0.15, 0.2], [-0.11, 0.13], [-0.07, 0.07]]) pen.line(near(look, 44, 0.74), 0.014, [-k, y], [k, y]);
      // The rack
      for (let i = 0; i < 9; i++) pen.line(frame, 0.012, [-w / 2 + i * 0.092, -0.29], [-w / 2 + i * 0.092, -0.25]);
      pen.line(frame, 0.018, [-w, -0.27], [w, -0.27]);
    });
    pen.limb(lerpColor(look.ink, look.pale, 0.7), [[-0.2, -h - 0.095], [0.2, -h - 0.095]], [0.016, 0.016]);
    cook(s, -0.44, 0.04, 0.68, { hip: [0, -0.2], neck: [-0.01, -0.52], hands: [[0.14, -0.2], [0.2, -0.22]], feet: [[0.26, -0.02], [0.32, 0]], legs: [-1, -1], face: 0.7, mood: 'happy' });
    cook(s, 0.5, 0.04, 0.6, { hip: [0, -0.2], neck: [-0.01, -0.52], hands: [[0.1, -0.24], [0.16, -0.5]], feet: [[0.26, -0.02], [0.32, 0]], legs: [-1, -1], face: 0.7, mood: 'happy' }, undefined, true, true);
  },
];

// scheme-mode: semantic — bg tints the pale fillings, foregrounds for pasta, sauce, vegetables and pyjamas
export const lasagneBedLayers: PatternGenerator = {
  name: 'lasagne-bed-layers',
  displayName: 'Lasagne Bed Layers',
  description:
    'Wavy sheets of pasta with frilled edges are bunk beds for small cooks. They sleep under basil and cheese with a tomato as a hot-water bottle, tuck each other in, stir, climb and watch the sunset in the oven door.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const layerHeight = getParam(options, paramDefs, 'layerHeight');
    const filling = getParam(options, paramDefs, 'filling');
    const sleepers = getParam(options, paramDefs, 'sleepers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 56);
    const [slideX, slideY, firstRoom, firstScene, firstKind, firstEmpty, sceneStep] = rolls(forkRand(rand), 7);
    const spotAt = forkPlaces(rand);
    const sauceAt = forkPlaces(rand);
    const waveAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const down = 0.98 * layerHeight + 0.18;
    const across = 1.52;
    const [offX, offY] = [(slideX - 0.5) * across, (0.42 + (slideY - 0.5) * 0.5) * down];

    const line = lerpColor(ink, look.brights[0], 0.05);
    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const food: Pantry = {
      pasta: tone(46, 0.74, 0.88),
      tomato: tone(6, 0.44, 0.34),
      basil: tone(140, 0.44, 0.44),
      spinach: tone(150, 0.32, 0.26),
      cheese: tone(48, 0.82, 0.78),
      milk: lerpColor(pale, near(look, 45, 0.85), single ? 0 : 0.14),
      ham: tone(8, 0.66, 0.66),
      purple: tone(300, 0.34, 0.2),
      crust: tone(32, 0.54, 0.56),
      line,
    };
    // The rooms between the sheets, dark enough for faces and pillows to stand out
    const level = night ? 0.27 : 0.36;
    const rooms = single
      ? [0.3, 0.42, 0.2].map((by) => lerpColor(ink, pale, night ? by * 0.7 : by + 0.1))
      : [near(look, 4, level), near(look, 150, level), near(look, 300, level - 0.03), near(look, 212, level)].map((color) => lerpColor(color, ink, 0.06));
    const sauces = [food.tomato, food.milk, food.basil, food.cheese, light(look, food.tomato, 0.24)];

    const slotOf = (row: number, x: number) => Math.round((x - offX) / across - wrap(row, 2) * 0.5);
    const centre = (row: number, slot: number) => offX + (slot + wrap(row, 2) * 0.5) * across;
    /** The upper side of a sheet. It gives way under each bed. */
    const sheet = (row: number, x: number) => {
      const [phase, tall] = rolls(waveAt(row), 2);
      let y = offY + row * down + Math.sin(x * 1.35 + phase * TAU) * (0.05 + tall * 0.035) + Math.sin(x * 2.9 + phase * 9) * 0.014;
      const slot = slotOf(row, x);
      for (const near0 of [slot - 1, slot, slot + 1]) {
        const heavy = 0.05 + 0.05 * spotAt(row, near0)();
        y += heavy * Math.exp(-(((x - centre(row, near0)) / 0.5) ** 2));
      }
      return y;
    };
    const step = Math.max(0.035, 2.5 / unit);
    const xs: number[] = [];
    for (let x = -halfX - 0.2; x <= halfX + 0.2 + step; x += step) xs.push(x);

    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    const lastRow = Math.ceil((halfY - offY) / down) + 1;
    const roomOf = (row: number) => rooms[wrap(row + Math.floor(firstRoom * 12), rooms.length)];
    for (let row = firstRow; row <= lastRow; row++) {
      const room = roomOf(row);
      const above = xs.map((x) => sheet(row - 1, x));
      const here = xs.map((x) => sheet(row, x));
      // The room, down to under the next sheet
      pen.form(room, (c) => {
        xs.forEach((x, i) => c.lineTo(x, above[i]));
        for (let i = xs.length - 1; i >= 0; i--) c.lineTo(xs[i], here[i] + 0.2);
        c.closePath();
      }, 0);

      // Vegetables lie at the back of the bed
      const veg = lerpColor(room, pale, night ? 0.16 : 0.2);
      const vegStep = 0.36;
      for (let i = Math.floor((-halfX - offX) / vegStep) - 1; i * vegStep + offX < halfX + 0.5; i++) {
        const [there, what, size, lift, turn] = rolls(sauceAt(row, i), 5);
        if (there > filling) continue;
        const x = offX + (i + turn * 0.5) * vegStep;
        const y = sheet(row, x) - 0.06 - lift * 0.42 * layerHeight;
        const r = 0.1 + size * 0.07;
        const [dark, high] = [lerpColor(room, ink, 0.2), lerpColor(veg, pale, 0.24)];
        if (what < 0.26) { // Slice of tomato
          pen.disc(veg, x, y, r);
          pen.disc(lerpColor(room, pale, 0.08), x, y, r * 0.82);
          for (let k = 0; k < 5; k++) pen.disc(veg, ...polar(r * 0.46, (k / 5) * TAU + turn * 6, x, y), r * 0.24, r * 0.15, (k / 5) * TAU + turn * 6);
        } else if (what < 0.5) { // Courgette
          pen.disc(dark, x, y, r);
          pen.disc(veg, x, y, r * 0.86);
          for (let k = 0; k < 7; k++) pen.disc(high, ...polar(r * 0.42, (k / 7) * TAU, x, y), r * 0.13, r * 0.06, (k / 7) * TAU);
        } else if (what < 0.68) mushroom(new Pen(ctx, look, unit, 0), { ...food, line: dark }, x, y + r * 0.6, r * 2.1, veg, (turn - 0.5) * 1.4);
        else if (what < 0.84) for (let k = 0; k < 4; k++) pen.disc(k % 2 ? veg : high, x + (k - 1.5) * r * 0.78, y + (k % 2) * r * 0.7, r * 0.42);
        else pen.form(veg, (c) => {
          c.moveTo(x - r * 1.3, y);
          c.quadraticCurveTo(x, y - r * 1.1, x + r * 1.3, y + r * 0.1);
          c.quadraticCurveTo(x, y + r * 0.9, x - r * 1.3, y);
        }, 0);
      }

    }

    for (let row = firstRow; row <= lastRow; row++) {
      const room = roomOf(row);
      const above = xs.map((x) => sheet(row - 1, x));
      // Sauce and cheese come out under the sheet above and hang into the room
      const sauce = sauces[wrap(row * 3 + Math.floor(firstRoom * 12), sauces.length)];
      const cover = contrastRatio(sauce, room) >= 1.25 ? sauce : light(look, sauce, 0.4);
      const lump = 0.19;
      const from = Math.floor((-halfX - offX) / lump) - 2;
      const to = Math.ceil((halfX - offX) / lump) + 2;
      const drops = Array.from({ length: to - from + 1 }, (_, k): [number, number, number] => {
        const [long, deepRoll, shift] = rolls(sauceAt(row, k + from, 7), 3);
        const x = offX + (k + from + shift * 0.3) * lump;
        // Now and then many threads hang side by side, like a curtain
        const group = Math.floor((k + from) / 6);
        const [curtain] = rolls(sauceAt(row, group, 8), 1);
        const middle = Math.sin(((wrap(k + from, 6) + 0.5) / 6) * Math.PI);
        const hangs = curtain < filling * 0.42 ? 0.08 + (0.6 + deepRoll * 0.4) * middle * 0.34 * layerHeight : long < filling * 0.16 ? 0.08 + deepRoll * 0.2 * layerHeight : 0;
        return [x, sheet(row - 1, x) + 0.36 + deepRoll * 0.035 + hangs, 0.055 + shift * 0.02];
      });
      pen.form(cover, (c) => {
        c.moveTo(xs[0], above[0]);
        let [px, py] = [drops[0][0] - lump / 2, drops[0][1] - 0.05];
        c.lineTo(px, py);
        drops.forEach(([x, y, w], k) => {
          const next = drops[Math.min(drops.length - 1, k + 1)];
          const nx = (x + next[0]) / 2 + (k === drops.length - 1 ? lump / 2 : 0);
          const ny = Math.min(sheet(row - 1, nx) + 0.335, y);
          c.bezierCurveTo(px + 0.02, py, x - w, py, x - w * 0.8, y - w * 0.7);
          c.quadraticCurveTo(x - w * 0.6, y, x, y);
          c.quadraticCurveTo(x + w * 0.6, y, x + w * 0.8, y - w * 0.7);
          c.bezierCurveTo(x + w, ny, nx - 0.02, ny, nx, ny);
          [px, py] = [nx, ny];
        });
        c.lineTo(xs[xs.length - 1], above[above.length - 1]);
        for (let i = xs.length - 1; i >= 0; i--) c.lineTo(xs[i], above[i]);
        c.closePath();
      }, pen.rim, line);
      for (const [x, y, w] of drops) if (y - sheet(row - 1, x) > 0.44) pen.line(light(look, cover, 0.5), 0.016, [x - w * 0.35, y - 0.1], [x - w * 0.35, y - 0.05]);
      // Peas, carrots and olives in the sauce
      const bit = 0.21;
      if (unit > 40) for (let i = Math.floor((-halfX - offX) / bit) - 1; i * bit + offX < halfX + 0.2; i++) {
        const [there, what, shift] = rolls(sauceAt(row, i, 9), 3);
        if (there > filling) continue;
        const x = offX + (i + shift * 0.7) * bit;
        const y = sheet(row - 1, x) + 0.315;
        const tint = [food.basil, food.crust, food.purple, food.ham, food.spinach][Math.floor(what * 5)];
        const color = contrastRatio(tint, cover) >= 1.3 ? tint : food.milk;
        if (what < 0.4) for (const k of [0, 1]) pen.ball(color, x + k * 0.05, y + k * 0.008, 0.026, 0.026, 0, 0.009, line);
        else pen.ball(color, x, y, 0.046, 0.022, (shift - 0.5) * 0.6, 0.009, line);
      }
    }

    for (let row = firstRow; row <= lastRow; row++) {
      const room = roomOf(row);
      const here = xs.map((x) => sheet(row, x));
      // The sheet, with a frill in two layers
      const period = 0.205;
      const rim = (x: number) => sheet(row, x);
      const frill = (low: number, high: number, phase: number, color: string) => {
        const [k0, k1] = [Math.floor((-halfX - 0.2) / period) - 2, Math.ceil((halfX + 0.2) / period) + 1];
        const at = (k: number) => (k + phase) * period;
        const wide = (k: number) => 0.85 + 0.3 * wrap(k * 0.618 + row * 0.31, 1);
        pen.form(color, (c) => {
          xs.forEach((x, i) => c.lineTo(x, here[i] + (phase ? 0.04 : 0)));
          c.lineTo(at(k1), rim(at(k1)) + low);
          for (let k = k1 - 1; k >= k0; k--) {
            const [a, b, y] = [at(k), at(k + 1), rim(at(k + 0.5)) + low + high * wide(k)];
            c.bezierCurveTo(b - period * 0.02, y, a + period * 0.02, y, a, rim(a) + low);
          }
          c.closePath();
        }, pen.rim, line);
        if (phase) return;
        const [shade, shine] = [deep(look, color, 0.24), light(look, color, 0.5)];
        pen.stroke(shine, 0.026, (c) => xs.forEach((x, i) => c.lineTo(x, here[i] + 0.027)));
        for (let k = k0; k < k1; k++) {
          // Folds run up from the hollows, bright ones from the bellies
          const [a, b] = [at(k), at(k + 0.42)];
          pen.stroke(shade, 0.018, (c) => {
            c.moveTo(a, rim(a) + low - 0.004);
            c.quadraticCurveTo(a - 0.004, rim(a) + low * 0.66, a + 0.03, rim(a) + low * 0.44);
          });
          if (unit > 90) pen.stroke(shine, 0.013, (c) => {
            c.moveTo(b, rim(b) + low + high * 0.5);
            c.quadraticCurveTo(b + 0.012, rim(b) + low * 0.9, b + 0.03, rim(b) + low * 0.7);
          });
        }
      };
      const green = wrap(row + Math.floor(firstKind * 7), 4) === 0;
      const pasta = green ? lerpColor(food.pasta, food.basil, 0.42) : wrap(row, 2) ? food.pasta : lerpColor(food.pasta, food.crust, 0.2);
      frill(0.18, 0.1, 0.5, deep(look, pasta, 0.24));
      frill(0.14, 0.1, 0, pasta);

      // Who is at home on this sheet
      const [a, b] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
      for (let col = a; col <= b; col++) {
        const x = centre(row, col);
        if (Math.abs(x) > halfX + 1.1) continue;
        const own = spotAt(row, col, 1);
        const [side, clothRoll] = rolls(own, 2);
        const serial = col + row * 3;
        const kind = wrap(serial + Math.floor(firstKind * 6), 60);
        const slope = (sheet(row, x + 0.4) - sheet(row, x - 0.4)) / 0.8;
        const colors = look.brights.map((color) => toned(look, color, night ? 0.6 : 0.56));
        let turn = Math.floor(clothRoll * colors.length);
        const present = wrap(serial * 0.618 + firstEmpty, 1) < sleepers;
        const awake = wrap(serial, 5) === 2 || wrap(serial, 5) === 4;
        const list = awake ? AWAKE : ASLEEP;
        const order = Math.floor(serial / 5) * 2 + (wrap(serial, 5) === 4 ? 1 : 0);
        const scene = awake ? AWAKE[wrap(order * (sceneStep < 0.5 ? 1 : 5) + Math.floor(firstScene * 6), 6)] : list[wrap(serial * 5 + Math.floor(firstScene * 6) + row, list.length)];
        pen.at(x, sheet(row, x) + 0.012, 1, (p) => {
          const spot: Spot = {
            pen: p,
            look,
            food,
            room,
            rand: own,
            kind,
            cook: (child = false) => {
              const wear = wearOf(look, own, room, [...colors.slice(turn), ...colors.slice(0, turn)]);
              turn = (turn + 2) % colors.length;
              return { ...wear, child, beard: child ? 0 : wear.beard };
            },
          };
          if (present) scene(spot);
          else {
            // A bed that is made, and waits
            pillow(spot, p, kind, -0.46, -0.11);
            blanket(spot, p, pick(BLANKETS, (kind * 0.618) % 1), -0.28, 0.6, 0.12);
          }
        }, Math.atan(slope) * 0.8, side < 0.5);
      }
    }
    ctx.restore();
  },
};
