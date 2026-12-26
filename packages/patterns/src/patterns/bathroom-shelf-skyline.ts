import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bottleSize', label: 'Bottle Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'city', label: 'City Lights and Depth', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'residents', label: 'Residents', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Bottles are towers ─────────

interface Town {
  /** Strong colours for bottles, never empty */
  colors: readonly string[];
  first: number;
  white: string;
  line: string;
  lamp: string;
  dark: string;
  steel: string;
  wood: string;
  red: string;
  pink: string;
  green: string;
  water: string;
  fur: string;
  /** Share of windows with a light */
  lit: number;
  wear: () => Wear;
  /** Whether resident number k is at home */
  home: (k: number) => boolean;
}
const hueOf = (t: Town, i: number) => t.colors[wrap(t.first + i, t.colors.length)];

/** Outlines stand on y = 0, one unit is the full height. `w` is half the width. */
type Form = (c: Ctx, w: number, h: number) => void;
const FORMS: Record<string, Form> = {
  square: (c, w, h) => {
    c.moveTo(-w, 0);
    c.lineTo(-w, -h * 0.72);
    c.quadraticCurveTo(-w, -h * 0.86, -w * 0.36, -h * 0.88);
    c.lineTo(w * 0.36, -h * 0.88);
    c.quadraticCurveTo(w, -h * 0.86, w, -h * 0.72);
    c.lineTo(w, 0);
    c.closePath();
  },
  slim: (c, w, h) => {
    c.moveTo(-w, 0);
    c.lineTo(-w * 0.9, -h * 0.56);
    c.quadraticCurveTo(-w * 0.8, -h * 0.72, -w * 0.36, -h * 0.78);
    c.lineTo(w * 0.36, -h * 0.78);
    c.quadraticCurveTo(w * 0.8, -h * 0.72, w * 0.9, -h * 0.56);
    c.lineTo(w, 0);
    c.closePath();
  },
  round: (c, w, h) => {
    c.moveTo(-w * 0.5, 0);
    c.bezierCurveTo(-w * 1.4, -h * 0.12, -w * 1.3, -h * 0.72, -w * 0.3, -h * 0.76);
    c.lineTo(w * 0.3, -h * 0.76);
    c.bezierCurveTo(w * 1.3, -h * 0.72, w * 1.4, -h * 0.12, w * 0.5, 0);
    c.closePath();
  },
  jar: (c, w, h) => c.roundRect(-w, -h * 0.8, w * 2, h * 0.8, w * 0.16),
  can: (c, w, h) => c.roundRect(-w, -h * 0.84, w * 2, h * 0.84, [w * 0.7, w * 0.7, 0, 0]),
  tube: (c, w, h) => {
    c.moveTo(-w * 0.62, -h * 0.12);
    c.lineTo(-w, -h);
    c.lineTo(w, -h);
    c.lineTo(w * 0.62, -h * 0.12);
    c.closePath();
  },
  gable: (c, w, h) => {
    c.moveTo(-w, 0);
    c.lineTo(-w, -h * 0.56);
    c.lineTo(-w * 0.3, -h * 0.84);
    c.lineTo(w * 0.3, -h * 0.84);
    c.lineTo(w, -h * 0.56);
    c.lineTo(w, 0);
    c.closePath();
  },
  waist: (c, w, h) => {
    c.moveTo(-w, 0);
    c.bezierCurveTo(-w * 1.05, -h * 0.3, -w * 0.5, -h * 0.34, -w * 0.62, -h * 0.5);
    c.bezierCurveTo(-w * 0.76, -h * 0.64, -w * 0.9, -h * 0.74, -w * 0.32, -h * 0.8);
    c.lineTo(w * 0.32, -h * 0.8);
    c.bezierCurveTo(w * 0.9, -h * 0.74, w * 0.76, -h * 0.64, w * 0.62, -h * 0.5);
    c.bezierCurveTo(w * 0.5, -h * 0.34, w * 1.05, -h * 0.3, w, 0);
    c.closePath();
  },
};

/** What sits on top; the pen stands at the upper end of the neck. */
const CAPS: Record<string, (pen: Pen, color: string, t: Town, w: number) => void> = {
  screw: (p, color, t, w) => {
    p.box(color, -w * 0.46, -0.1, w * 0.92, 0.12, 0.02, p.rim, t.line);
    for (const k of [-0.22, 0, 0.22]) p.line(lerpColor(color, t.line, 0.4), 0.012, [k * w, -0.08], [k * w, 0]);
  },
  pump: (p, color, t, w) => {
    p.box(t.white, -0.02, -0.17, 0.04, 0.12, 0, p.rim, t.line);
    p.box(color, -w * 0.4, -0.06, w * 0.8, 0.07, 0.015, p.rim, t.line);
    p.poly(color, [[-0.07, -0.25], [0.2, -0.23], [0.22, -0.16], [0.17, -0.18], [-0.07, -0.16]], p.rim, t.line);
  },
  ball: (p, color, t) => {
    p.box(t.steel, -0.045, -0.05, 0.09, 0.06, 0, p.rim, t.line);
    p.ball(color, 0, -0.12, 0.085, 0.085, 0, p.rim, t.line);
    p.arc(t.white, 0.016, 0, -0.12, 0.05, 3.4, 4.6);
  },
  spire: (p, color, t, w) => p.poly(color, [[-w * 0.4, 0.01], [-w * 0.22, -0.3], [w * 0.22, -0.3], [w * 0.4, 0.01]], p.rim, t.line),
  dome: (p, color, t, w) => p.form(color, (c) => {
    c.moveTo(-w * 0.8, 0.01);
    c.bezierCurveTo(-w * 0.8, -0.2, w * 0.8, -0.2, w * 0.8, 0.01);
    c.closePath();
  }, p.rim, t.line),
  lid: (p, color, t, w) => {
    p.box(color, -w * 1.08, -0.1, w * 2.16, 0.11, 0.025, p.rim, t.line);
    p.flat(lerpColor(color, t.white, 0.4), -w * 0.98, -0.08, w * 1.96, 0.02);
  },
  spray: (p, color, t) => {
    p.box(t.steel, -0.07, -0.05, 0.14, 0.06, 0.01, p.rim, t.line);
    p.box(color, -0.05, -0.13, 0.1, 0.09, 0.025, p.rim, t.line);
    p.disc(t.line, 0.028, -0.1, 0.012);
  },
  bulb: (p, color, t) => { // An atomiser with its ball of cloth
    p.box(t.steel, -0.04, -0.1, 0.08, 0.11, 0.01, p.rim, t.line);
    p.curve(t.line, 0.022, [[0.03, -0.07], [0.16, -0.11], [0.22, -0.02]]);
    p.ball(color, 0.24, 0.05, 0.075, 0.095, 0.2, p.rim, t.line);
    p.poly(t.steel, [[-0.04, -0.09], [-0.11, -0.1], [-0.11, -0.04], [-0.04, -0.05]], p.rim, t.line);
  },
  dropper: (p, color, t) => {
    p.box(t.white, -0.06, -0.06, 0.12, 0.07, 0.01, p.rim, t.line);
    p.blob(color, [[-0.04, -0.06], [-0.055, -0.16], [0, -0.22], [0.055, -0.16], [0.04, -0.06]], p.rim, t.line);
  },
  none: () => {},
};
const TOPS: Record<string, number> = { square: 0.88, slim: 0.78, round: 0.76, jar: 0.8, can: 0.84, tube: 1, gable: 0.84, waist: 0.8 };

/** Labels in no language: a sun, waves, a leaf, dots, stripes, a zigzag */
function label(pen: Pen, t: Town, kind: number, w: number, y: number, h: number, paper: string, mark: string) {
  pen.box(paper, -w, y - h / 2, w * 2, h, 0, pen.rim * 0.7, t.line);
  const r = Math.min(w, h * 0.5) * 0.62;
  if (kind === 0) {
    for (let i = 0; i < 8; i++) pen.line(mark, r * 0.2, polar(r * 0.8, (i / 8) * TAU, 0, y), polar(r * 1.24, (i / 8) * TAU, 0, y));
    pen.disc(mark, 0, y, r * 0.6);
  }
  if (kind === 1) for (const k of [-0.24, 0.04, 0.32]) pen.stroke(mark, h * 0.09, (c) => {
    c.moveTo(-w, y + k * h);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(-w + (i + 0.5) * w * 0.5, y + k * h + (i % 2 ? 1 : -1) * h * 0.16, -w + (i + 1) * w * 0.5, y + k * h);
  });
  if (kind === 2) for (const s of [-1, 1]) {
    pen.disc(mark, s * r * 0.56, y - r * 0.1, r * 0.7, r * 0.34, -s * 0.7);
    pen.line(mark, r * 0.16, [0, y + r * 1.1], [0, y]);
  }
  if (kind === 3) for (let i = 0; i < 6; i++) pen.disc(mark, ((i % 3) - 1) * w * 0.58, y + (i < 3 ? -1 : 1) * h * 0.2, Math.min(w * 0.2, h * 0.14));
  if (kind === 4) for (const k of [-0.6, -0.2, 0.2, 0.6]) pen.flat(mark, k * w - w * 0.1, y - h * 0.4, w * 0.2, h * 0.8);
  if (kind === 5) pen.stroke(mark, h * 0.13, (c) => {
    for (let i = 0; i <= 6; i++) c.lineTo(-w * 0.9 + i * w * 0.3, y + (i % 2 ? -1 : 1) * h * 0.2);
  });
}

/** Rows of windows. Which are lit depends only on their number. */
function windows(pen: Pen, t: Pick<Town, 'lit' | 'lamp'>, off: string, seed: number, x: number, y: number, cols: number, rows: number, gap = 0.085, round = false) {
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const on = wrap((i * 7 + j * 11 + seed * 5) * 0.618, 1) < t.lit;
    const [wx, wy] = [x + (i - (cols - 1) / 2) * gap, y + j * gap * 1.12];
    if (round) pen.disc(on ? t.lamp : off, wx, wy, gap * 0.33);
    else pen.flat(on ? t.lamp : off, wx - gap * 0.31, wy - gap * 0.36, gap * 0.62, gap * 0.76, gap * 0.1);
  }
}

interface Tower {
  form: keyof typeof FORMS;
  cap: keyof typeof CAPS;
  x: number;
  w: number;
  h: number;
  hue: number;
  mark: number;
  /** Label, at a share of the height. The windows are above and below it. */
  at?: number;
}
function tower(pen: Pen, t: Town, { form, cap, x, w, h, hue, mark, at = 0.36 }: Tower) {
  const { look } = pen;
  const color = hueOf(t, hue);
  const second = distinct(color, [hueOf(t, hue + 2), hueOf(t, hue + 1), t.white], 90);
  pen.at(x, 0, 1, (p) => {
    const shape: Trace = (c) => FORMS[form](c, w, h);
    if (form === 'tube') p.box(second, -w * 0.5, -h * 0.13, w, h * 0.13, 0.015, p.rim, t.line);
    else p.at(0, -h * TOPS[form], 1, (c) => CAPS[cap](c, second, t, w));
    p.form(color, shape, p.rim, t.line);
    p.clip(shape, () => {
      p.flat(lerpColor(color, look.ink, 0.2), w * 0.62, -h * 1.1, w, h * 1.2);
      const off = lerpColor(color, look.ink, 0.42);
      const cols = Math.max(2, Math.round((w * 2 - 0.05) / 0.085));
      const [high, low] = [h * TOPS[form] * 0.88, h * (at + 0.14)];
      const rows = Math.max(1, Math.floor((high - low) / 0.095));
      windows(p, t, off, hue + mark, 0, -high + 0.05, cols, rows, 0.085, mark % 3 === 1);
      if (form !== 'tube') windows(p, t, off, hue + mark + 3, 0, -h * (at - 0.14) + 0.045, cols, Math.max(0, Math.floor((h * (at - 0.14) - 0.05) / 0.095)));
      label(p, t, mark % 6, w * 0.86, -h * at, h * 0.24, t.white, distinct(t.white, [second, color, t.line], 90));
      p.limb(lerpColor(color, t.white, 0.6), [[-w * 0.8, -h * 0.62], [-w * 0.8, -h * 0.2]], [0.012, 0.012], 0);
    });
    if (form === 'tube') p.box(lerpColor(color, t.white, 0.4), -w * 1.02, -h - 0.02, w * 2.04, 0.06, 0.01, p.rim, t.line);
    else if (w > 0.13) { // The front door
      p.form(t.dark, (c) => {
        c.moveTo(-0.045, 0);
        c.lineTo(-0.045, -0.07);
        c.bezierCurveTo(-0.045, -0.13, 0.045, -0.13, 0.045, -0.07);
        c.lineTo(0.045, 0);
      }, 0.012, t.line);
      p.disc(t.lamp, 0.022, -0.05, 0.009);
    }
  });
}

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.44], [0.15, -0.44]], feet: [[-0.06, 0], [0.06, 0]] };
const WALK: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.14, -0.5], [0.17, -0.52]], feet: [[-0.15, -0.02], [0.14, 0]], face: 0.8 };
function resident(pen: Pen, t: Town, k: number, x: number, y: number, pose: Partial<Pose> = {}, extra: Extras = {}, mirror = false, size = 0.36) {
  const wear = t.wear();
  if (t.home(k)) pen.at(x, y, size, (p) => drawPerson(p, wear, { ...STAND, ...pose }, extra), 0, mirror, 0.04);
}
function mouse(pen: Pen, t: Town, x: number, size: number, mirror = false, foam = false) {
  pen.at(x, 0, size, (p) => {
    p.curve(t.pink, 0.05, [[0.2, -0.08], [0.5, -0.03], [0.62, -0.24]]);
    p.blob(t.fur, [[0, -0.62], [0.24, -0.4], [0.28, -0.08], [0, 0], [-0.28, -0.08], [-0.24, -0.4]], 0.05, t.line);
    p.disc(t.white, 0, -0.24, 0.14, 0.18);
    for (const s of [-1, 1]) {
      p.ball(t.fur, s * 0.25, -0.98, 0.17, 0.17, 0, 0.05, t.line);
      p.disc(t.pink, s * 0.25, -0.98, 0.1);
      p.ball(t.pink, s * 0.13, -0.02, 0.11, 0.05, 0, 0.04, t.line);
    }
    p.blob(t.fur, [[0, -1.0], [0.26, -0.84], [0.2, -0.6], [0, -0.5], [-0.2, -0.6], [-0.26, -0.84]], 0.05, t.line);
    for (const s of [-1, 1]) p.disc(t.line, s * 0.1, -0.8, 0.034, 0.045);
    if (foam) for (const [fx, fy, r] of [[-0.16, -0.62, 0.1], [0.16, -0.62, 0.1], [0, -0.54, 0.13], [-0.08, -0.46, 0.09], [0.09, -0.46, 0.09]]) p.ball(t.white, fx, fy, r, r, 0, 0.03, t.line);
    p.disc(t.pink, 0, -0.69, 0.055, 0.045);
    if (foam) { // A razor in one paw
      p.limb(t.red, [[0.44, -0.5], [0.24, -0.64]], [0.03, 0.03], 0.04, t.line);
      p.box(t.steel, 0.14, -0.74, 0.13, 0.17, 0.02, 0.035, t.line);
      p.limb(t.fur, [[0.2, -0.36], [0.36, -0.34], [0.42, -0.48]], [0.06, 0.05, 0.05], 0.045, t.line);
    } else for (const s of [-1, 1]) p.limb(t.fur, [[s * 0.2, -0.38], [s * 0.24, -0.26], [s * 0.1, -0.24]], [0.05, 0.045, 0.045], 0.04, t.line);
  }, 0, mirror);
}

// ── Streets. Each is two units wide, from -1 to 1. ─────────

type Street = (pen: Pen, t: Town) => void;
const STREETS: readonly Street[] = [
  (p, t) => { // Toothbrushes wait for the tram
    tower(p, t, { form: 'square', cap: 'screw', x: -0.8, w: 0.17, h: 1.02, hue: 0, mark: 0 });
    for (const [i, [x, h]] of ([[-0.5, 0.8], [-0.33, 0.94], [-0.17, 0.72]] as const).entries()) {
      const color = hueOf(t, i * 2 + 1);
      p.limb(color, [[x, -0.04], [x + 0.012, -h * 0.5], [x, -h * 0.72]], [0.045, 0.036, 0.026], p.rim, t.line);
      p.box(color, x - 0.045, -h, 0.09, h * 0.3, 0.035, p.rim, t.line);
      for (let k = 0; k < 4; k++) p.box(k % 2 ? t.white : lerpColor(t.water, t.white, 0.35), x + 0.035, -h + 0.02 + k * h * 0.062, 0.1, h * 0.056, 0.01, 0.01, t.line);
      for (const s of [-1, 1]) p.disc(t.line, x + s * 0.016, -h * 0.42, 0.01, 0.014);
      p.arc(t.line, 0.01, x, -h * 0.39, 0.02, 0.4, 2.7);
      for (const s of [-1, 1]) p.box(t.line, x + s * 0.026 - 0.026, -0.025, 0.05, 0.03, 0.01, 0);
    }
    // The tram was a soap box
    p.line(t.line, 0.018, [0.02, -0.68], [0.98, -0.68]);
    p.curve(t.line, 0.016, [[0.5, -0.5], [0.42, -0.6], [0.52, -0.68]]);
    p.box(t.red, 0.06, -0.5, 0.86, 0.42, 0.06, p.rim, t.line);
    p.flat(t.white, 0.07, -0.2, 0.84, 0.04);
    for (let k = 0; k < 4; k++) {
      p.box(t.lamp, 0.11 + k * 0.2, -0.44, 0.15, 0.17, 0.02, 0.014, t.line);
      const wear = t.wear();
      if (t.home(k)) p.clip((c) => c.rect(0.11 + k * 0.2, -0.44, 0.15, 0.17), () => p.at(0.185 + k * 0.2, -0.32, 0.055, (q) => {
        q.disc(wear.top, 0, 1.8, 1.4, 1);
        drawHead(q, wear, 0.3, 'smile');
      }, 0, false, 0.14));
    }
    for (const x of [0.24, 0.74]) {
      p.ball(t.dark, x, -0.05, 0.06, 0.06, 0, p.rim, t.line);
      p.disc(t.steel, x, -0.05, 0.025);
    }
  },
  (p, t) => { // A tube bends down for a talk
    tower(p, t, { form: 'round', cap: 'ball', x: -0.72, w: 0.2, h: 0.74, hue: 1, mark: 1 });
    p.limb(hueOf(t, 4), [[-0.12, 0], [-0.16, -0.5], [-0.02, -0.9], [0.24, -0.92], [0.36, -0.68]], [0.2, 0.18, 0.15, 0.13, 0.11], p.rim, t.line);
    for (const [x, y, r] of [[-0.17, -0.42, 0.1], [-0.15, -0.22, 0.05], [-0.13, -0.62, 0.05]]) p.disc(t.white, x, y, r);
    windows(p, t, lerpColor(hueOf(t, 4), t.line, 0.4), 2, -0.13, -0.12, 3, 1);
    p.at(0.38, -0.62, 1, (c) => {
      c.box(t.white, -0.09, -0.04, 0.18, 0.12, 0.02, c.rim, t.line);
    }, -0.36);
    for (const s of [0, 1]) {
      p.ball(t.white, 0.18 + s * 0.13, -0.86 + s * 0.05, 0.05, 0.055, 0, 0.014, t.line);
      p.disc(t.line, 0.195 + s * 0.13, -0.835 + s * 0.05, 0.022);
    }
    resident(p, t, 0, 0.44, 0, { hands: [[-0.2, -0.98], [0.18, -0.9]], arms: [-1, 1], face: 0, nod: 0.1, mood: 'laugh' });
    tower(p, t, { form: 'tube', cap: 'none', x: 0.82, w: 0.17, h: 0.98, hue: 2, mark: 3, at: 0.5 });
    resident(p, t, 1, -0.44, 0, WALK);
  },
  (p, t) => { // The comb is a bridge
    tower(p, t, { form: 'gable', cap: 'dropper', x: -0.76, w: 0.19, h: 0.86, hue: 3, mark: 2 });
    tower(p, t, { form: 'can', cap: 'spray', x: 0.78, w: 0.17, h: 1.02, hue: 5, mark: 4 });
    const color = hueOf(t, 0);
    for (let i = 0; i < 19; i++) p.box(color, -0.54 + i * 0.06, -0.44, 0.028, 0.22, 0.01, 0.012, t.line);
    p.box(color, -0.62, -0.56, 1.24, 0.14, 0.05, p.rim, t.line);
    for (let i = 0; i < 7; i++) p.disc(lerpColor(color, t.white, 0.6), -0.48 + i * 0.16, -0.49, 0.02);
    resident(p, t, 0, -0.34, -0.56, WALK);
    resident(p, t, 1, 0.02, -0.56, { ...WALK, mood: 'happy' }, {}, true);
    // A cotton bud is a lamp
    p.line(t.line, 0.022, [0.36, -0.56], [0.36, -0.86]);
    p.ball(t.lamp, 0.36, -0.88, 0.045, 0.06, 0, p.rim, t.line);
    // Under it, a bath plug on its lead
    resident(p, t, 2, 0.3, 0, { hands: [[-0.3, -0.5], [0.14, -0.44]], face: -0.8 });
    p.curve(t.line, 0.012, [[0.19, -0.18], [0.0, -0.08], [-0.16, -0.12]]);
    mouse(p, t, -0.24, 0.24);
  },
  (p, t) => { // The soap dish is the harbour
    tower(p, t, { form: 'slim', cap: 'spire', x: -0.82, w: 0.15, h: 1.0, hue: 2, mark: 5 });
    p.form(t.water, (c) => {
      c.moveTo(-0.54, -0.16);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.45 + i * 0.18, i % 2 ? -0.21 : -0.13, -0.36 + i * 0.18, -0.16);
      c.lineTo(0.54, -0.02);
      c.lineTo(-0.54, -0.02);
    }, 0);
    p.limb(t.wood, [[-0.16, -0.22], [-0.16, -0.7]], [0.014, 0.012], 0.016, t.line);
    p.poly(t.white, [[-0.13, -0.68], [0.14, -0.34], [-0.13, -0.32]], p.rim, t.line);
    p.poly(t.pink, [[-0.19, -0.6], [-0.36, -0.32], [-0.19, -0.32]], p.rim, t.line);
    p.box(hueOf(t, 5), -0.38, -0.3, 0.5, 0.17, 0.06, p.rim, t.line);
    p.disc(lerpColor(hueOf(t, 5), t.white, 0.5), -0.13, -0.215, 0.13, 0.045);
    p.at(0.32, -0.14, 0.14, (d) => {
      d.form(t.lamp, (c) => {
        c.moveTo(-0.62, -0.42);
        c.bezierCurveTo(-0.66, 0.24, 0.5, 0.3, 0.5, -0.24);
        c.bezierCurveTo(0.2, -0.36, -0.2, -0.1, -0.62, -0.42);
      }, 0.1, t.line);
      d.ball(t.lamp, 0.24, -0.6, 0.34, 0.33, 0, 0.1, t.line);
      d.poly(t.red, [[0.52, -0.68], [0.88, -0.54], [0.52, -0.42]], 0.08, t.line);
      d.disc(t.line, 0.34, -0.68, 0.07);
    });
    p.form(t.white, (c) => {
      c.moveTo(-0.62, -0.16);
      c.quadraticCurveTo(-0.5, -0.1, 0, -0.1);
      c.quadraticCurveTo(0.5, -0.1, 0.62, -0.16);
      c.quadraticCurveTo(0.56, 0, 0.42, 0);
      c.lineTo(-0.42, 0);
      c.quadraticCurveTo(-0.56, 0, -0.62, -0.16);
    }, p.rim, t.line);
    // A roll-on is the lighthouse
    p.poly(t.white, [[0.7, 0], [0.75, -0.62], [0.95, -0.62], [1.0, 0]], p.rim, t.line);
    for (const y of [-0.14, -0.4]) p.facet(t.red, [0.71 - y * 0.08, y], [0.99 + y * 0.08, y], [0.98 + y * 0.08, y - 0.12], [0.72 - y * 0.08, y - 0.12]);
    p.ball(t.lamp, 0.85, -0.68, 0.1, 0.1, 0, p.rim, t.line);
    p.facet(withAlpha(t.lamp, 0.4), [0.76, -0.72], [0.1, -0.98], [0.04, -0.74], [0.76, -0.64]);
    resident(p, t, 0, 0.5, -0.12, { hands: [[-0.2, -1.0], [0.16, -0.5]], arms: [-1, -1], face: -0.2, mood: 'happy' }, {}, false, 0.3);
  },
  (p, t) => { // The mouse shaves
    p.form(t.white, (c) => { // The can lets off steam
      for (const [x, y, r] of [[-0.86, -0.98, 0.1], [-0.72, -1.05, 0.13], [-0.58, -0.98, 0.1]]) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, p.rim, t.line);
    tower(p, t, { form: 'can', cap: 'spray', x: -0.76, w: 0.18, h: 0.94, hue: 4, mark: 0 });
    // Hand mirror
    p.limb(hueOf(t, 1), [[-0.26, 0], [-0.26, -0.32]], [0.036, 0.03], p.rim, t.line);
    p.ball(hueOf(t, 1), -0.26, -0.54, 0.2, 0.24, 0, p.rim, t.line);
    p.disc(lerpColor(t.water, t.white, 0.5), -0.26, -0.54, 0.15, 0.19);
    p.curve(t.white, 0.022, [[-0.36, -0.52], [-0.33, -0.62], [-0.26, -0.68]]);
    mouse(p, t, 0.14, 0.52, false, true);
    // A shaving brush is the tree
    p.blob(t.wood, [[0.46, -0.42], [0.42, -0.72], [0.5, -0.94], [0.62, -0.98], [0.74, -0.94], [0.82, -0.72], [0.78, -0.42]], p.rim, t.line);
    for (const k of [-0.1, 0, 0.1]) p.line(lerpColor(t.wood, t.white, 0.5), 0.016, [0.62 + k * 0.7, -0.5], [0.62 + k * 1.3, -0.82]);
    p.blob(hueOf(t, 3), [[0.46, 0], [0.5, -0.16], [0.56, -0.26], [0.48, -0.36], [0.5, -0.44], [0.74, -0.44], [0.76, -0.36], [0.68, -0.26], [0.74, -0.16], [0.78, 0]], p.rim, t.line);
    resident(p, t, 0, 0.95, 0, { hip: [-0.02, -0.46], hands: [[-0.2, -0.62], [-0.26, -0.54]], face: -0.8, mood: 'open' });
  },
  (p, t) => { // The old quarter: flacons with a roof garden
    tower(p, t, { form: 'waist', cap: 'bulb', x: -0.74, w: 0.21, h: 0.92, hue: 5, mark: 3 });
    tower(p, t, { form: 'jar', cap: 'lid', x: -0.14, w: 0.26, h: 0.56, hue: 0, mark: 2, at: 0.36 });
    for (const [x, h] of [[-0.32, 0.12], [0.06, 0.16]]) {
      p.box(t.wood, x - 0.05, -0.62, 0.1, 0.07, 0.01, 0.014, t.line);
      for (const s of [-1, 0, 1]) p.disc(t.green, x + s * 0.04, -0.63 - h * (s ? 0.5 : 0.8), 0.036, 0.06, s * 0.6);
    }
    resident(p, t, 0, -0.13, -0.55, { hands: [[-0.3, -0.62], [0.2, -0.5]], face: -0.5, mood: 'happy' }, { held: [(h) => {
      h.box(t.steel, -0.16, -0.06, 0.16, 0.13, 0.02, 0.03, t.line);
      h.line(t.line, 0.03, [-0.16, 0], [-0.28, -0.08]);
    }, null] }, false, 0.33);
    tower(p, t, { form: 'square', cap: 'pump', x: 0.42, w: 0.2, h: 0.98, hue: 3, mark: 1 });
    tower(p, t, { form: 'round', cap: 'dropper', x: 0.84, w: 0.15, h: 0.62, hue: 1, mark: 4 });
  },
  (p, t) => { // Washing day between a beaker and a stack of jars
    for (const [i, [x, turn]] of ([[-0.78, -0.12], [-0.66, 0.1]] as const).entries()) p.at(x, -0.3, 1, (b) => {
      b.limb(hueOf(t, i + 1), [[0, 0], [0, -0.5]], [0.026, 0.02], b.rim, t.line);
      b.box(hueOf(t, i + 1), -0.035, -0.78, 0.07, 0.28, 0.03, b.rim, t.line);
      for (let k = 0; k < 4; k++) b.box(t.white, 0.028, -0.76 + k * 0.06, 0.08, 0.05, 0.01, 0.01, t.line);
    }, turn);
    p.poly(hueOf(t, 4), [[-0.94, -0.44], [-0.5, -0.44], [-0.54, 0], [-0.9, 0]], p.rim, t.line);
    windows(p, t, lerpColor(hueOf(t, 4), t.line, 0.4), 1, -0.72, -0.36, 4, 3);
    for (const [y, w, i] of [[0, 0.22, 2], [-0.3, 0.19, 5], [-0.58, 0.15, 0]] as const) p.at(0.62, y, 1, (j) => {
      j.box(hueOf(t, i), -w, -0.22, w * 2, 0.22, 0.03, j.rim, t.line);
      windows(j, t, lerpColor(hueOf(t, i), t.line, 0.4), i, 0, -0.11, Math.round(w * 21), 1, 0.085, i === 5);
      j.box(t.white, -w * 1.04, -0.285, w * 2.08, 0.07, 0.02, j.rim, t.line);
    });
    mouse(p, t, 0.62, 0.3);
    p.curve(t.line, 0.012, [[-0.5, -0.4], [-0.06, -0.33], [0.44, -0.42]]);
    for (const [i, x] of [-0.34, -0.12, 0.12, 0.31].entries()) {
      if (i % 2) p.box(hueOf(t, i), x - 0.06, -0.345, 0.12, 0.16, 0.01, 0.014, t.line);
      else p.poly(hueOf(t, i + 3), [[x - 0.03, -0.35], [x + 0.03, -0.35], [x + 0.03, -0.22], [x + 0.1, -0.17], [x + 0.06, -0.13], [x - 0.03, -0.18]], 0.014, t.line);
    }
    resident(p, t, 0, -0.22, 0, { hands: [[-0.06, -0.94], [0.16, -0.5]], arms: [-1, -1], face: 0.3 }, {}, false, 0.32);
    resident(p, t, 1, 0.16, 0, WALK, {}, true, 0.32);
  },
  (p, t) => { // Under the tap it always rains
    tower(p, t, { form: 'gable', cap: 'screw', x: -0.8, w: 0.17, h: 0.78, hue: 1, mark: 5 });
    // A hairbrush is the church, a roll of paper the round tower
    p.limb(hueOf(t, 5), [[-0.38, 0], [-0.38, -0.36]], [0.05, 0.04], p.rim, t.line);
    p.box(hueOf(t, 5), -0.52, -1.02, 0.28, 0.7, 0.13, p.rim, t.line);
    p.flat(t.white, -0.46, -0.94, 0.16, 0.54, 0.07);
    for (let j = 0; j < 6; j++) for (let i = 0; i < 2; i++) p.disc(t.line, -0.41 + i * 0.065, -0.88 + j * 0.085, 0.014);
    p.limb(t.steel, [[0.66, -1.38], [0.66, -0.98], [0.34, -0.96], [0.2, -0.86], [0.2, -0.76]], [0.06, 0.06, 0.055, 0.055, 0.06], p.rim, t.line);
    for (const s of [-1, 1]) p.limb(t.steel, [[0.5, -1.03], [0.5 + s * 0.11, -1.09]], [0.026, 0.034], p.rim, t.line);
    p.ball(t.red, 0.5, -1.05, 0.034, 0.034, 0, 0.014, t.line);
    for (const [x, y] of [[0.2, -0.64], [0.12, -0.55], [0.27, -0.56]]) p.form(t.water, (c) => {
      c.moveTo(x, y - 0.06);
      c.bezierCurveTo(x + 0.05, y + 0.02, x + 0.02, y + 0.05, x, y + 0.05);
      c.bezierCurveTo(x - 0.02, y + 0.05, x - 0.05, y + 0.02, x, y - 0.06);
    }, 0.012, t.line);
    resident(p, t, 0, 0.16, 0, { hands: [[-0.14, -0.5], [0.14, -0.78]], face: 0.2, mood: 'calm' }, { held: [null, (h) => {
      h.line(t.line, 0.035, [0, 0.16], [0, -0.56]);
      h.form(t.red, (c) => {
        c.moveTo(-0.46, -0.5);
        c.bezierCurveTo(-0.4, -0.86, 0.4, -0.86, 0.46, -0.5);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.345 - i * 0.23, -0.6, 0.23 - i * 0.23, -0.5);
      }, 0.04, t.line);
    }] });
    p.box(t.white, 0.58, -0.44, 0.36, 0.44, 0.02, p.rim, t.line);
    p.ball(t.white, 0.76, -0.44, 0.18, 0.06, 0, p.rim, t.line);
    p.ball(t.wood, 0.76, -0.44, 0.06, 0.022, 0, 0.012, t.line);
    windows(p, t, lerpColor(t.white, t.line, 0.25), 4, 0.76, -0.31, 3, 3);
  },
];

// scheme-mode: semantic — bg tints the evening tiles, foregrounds for bottles, labels and clothes
export const bathroomShelfSkyline: PatternGenerator = {
  name: 'bathroom-shelf-skyline',
  displayName: 'Bathroom Shelf Skyline',
  description:
    'In the evening the shelf over the basin is a city. Bottles are towers with lit windows, toothbrushes wait for the tram, a comb is a bridge, a mouse shaves, the soap dish is a harbour and rain comes from the tap.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const city = getParam(options, paramDefs, 'city');
    const residents = getParam(options, paramDefs, 'residents');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29 * getParam(options, paramDefs, 'bottleSize'), 58);
    const [slideX, slideY, firstStreet, streetStep, firstHue, firstSky] = rolls(forkRand(rand), 6);
    const streetAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const backAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.1, 1.44];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.5];

    const line = lerpColor(ink, look.brights[0], 0.05);
    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const white = lerpColor(pale, tone(45, 0.9, 1), 0.05);
    // Dusk in both light and dark palettes
    const skies = (single ? [0.24, 0.32, 0.28] : [225, 285, 200]).map((hue, i) => (single ? lerpColor(ink, pale, night ? hue * 0.7 : hue) : toned(look, lerpColor(night ? bg : ink, near(look, hue, 0.4), 0.72), (night ? 0.2 : 0.29) + (i % 2) * 0.05)));
    const colors = single ? [0.62, 0.8, 0.5, 0.72, 0.9].map((by) => lerpColor(ink, pale, by)) : look.brights.map((color, i) => toned(look, color, i % 2 ? 0.6 : 0.52));
    const base = {
      colors: single ? [...colors, colors[1]] : colors,
      white,
      line,
      lamp: tone(48, 0.86, 0.98),
      dark: lerpColor(ink, pale, 0.14),
      steel: lerpColor(ink, pale, 0.7),
      wood: tone(28, 0.54, 0.5),
      red: tone(6, 0.5, 0.42),
      pink: tone(350, 0.7, 0.76),
      green: tone(135, 0.52, 0.44),
      water: tone(205, 0.62, 0.62),
      fur: lerpColor(ink, pale, 0.62),
      lit: 0.25 + city * 0.7,
    };
    const board = tone(30, 0.66, 0.72);
    const turn = pick([1, 3, 5, 7], streetStep);
    const kinds = Object.keys(FORMS) as (keyof typeof FORMS)[];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const y = offY + row * down;
      const shift = offX + row * across * 0.37;
      const sky = skies[wrap(row + Math.floor(firstSky * 3), 3)];
      pen.flat(sky, -halfX - 0.1, y - down + 0.105, halfX * 2 + 0.2, down - 0.09);
      // Tiles are the sky
      pen.stroke(lerpColor(sky, pale, 0.12), 0.016, (c) => {
        const first = Math.ceil((-halfX - shift) / 0.24);
        for (let i = first; shift + i * 0.24 < halfX; i++) {
          c.moveTo(shift + i * 0.24, y - down + 0.11);
          c.lineTo(shift + i * 0.24, y);
        }
        for (let k = 1; k * 0.24 < down; k++) {
          c.moveTo(-halfX, y - k * 0.24);
          c.lineTo(halfX, y - k * 0.24);
        }
      });
      pen.flat(withAlpha(ink, 0.3), -halfX - 0.1, y - down + 0.105, halfX * 2 + 0.2, 0.05);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const own = rolls(backAt(row, col), 34);
        // The mirror is the moon
        if (wrap(col * 2 + row, 3) === 0) {
          const [mx, my] = [x + (own[0] - 0.5) * 0.9, y - down + 0.42];
          pen.ball(lerpColor(base.steel, sky, 0.2), mx, my, 0.33, 0.33, 0, 0.018, line);
          pen.disc(lerpColor(base.lamp, white, 0.45), mx, my, 0.275);
          for (const k of [0, 0.1]) pen.line(white, 0.03, [mx - 0.14 + k, my + 0.06], [mx + 0.02 + k, my - 0.14]);
          pen.arc(lerpColor(base.lamp, base.wood, 0.4), 0.018, mx + 0.06, my + 0.08, 0.07, 0.3, 2.6);
        }
        // Two streets further back
        for (const far of [0, 1]) for (let k = 0; k < 5; k++) {
          const at = 1 + far * 15 + k * 3;
          const w = 0.13 + own[at] * 0.08;
          const h = (far ? 0.72 : 0.98) + own[at + 1] * 0.26;
          if (wrap((k + col * 5 + far * 2) * 0.618, 1) > 0.25 + city * 0.8) continue;
          const form = kinds[Math.floor(own[at + 2] * kinds.length)];
          const color = lerpColor(sky, lerpColor(colors[wrap(k + far * 2 + col, colors.length)], sky, 0.5), far ? 0.72 : 0.36);
          pen.at(x - 0.9 + k * 0.42 + far * 0.2, y, 1, (p) => {
            const top = h * TOPS[form];
            p.flat(color, -w * 0.32, -top - 0.12, w * 0.64, 0.14, 0.02);
            p.form(color, (c) => FORMS[form](c, w, h), 0);
            if (far) windows(p, base, lerpColor(color, sky, 0.5), k * 3 + col, 0, -top * 0.72, 3, 4, 0.075);
          });
        }
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [hueRoll, side] = rolls(streetAt(row, col), 2);
        const serial = col + row * 3;
        const crowd = crowdAt(row, col);
        const town: Town = {
          ...base,
          first: Math.floor((hueRoll + firstHue) * 6),
          wear: () => wearOf(look, crowd, sky, look.brights.map((color) => toned(look, color, 0.56))),
          home: (k) => wrap((serial * 3 + k) * 0.618 + firstHue, 1) < residents,
        };
        pen.at(x, y, 1, (p) => STREETS[wrap(serial * turn + Math.floor(firstStreet * 8), 8)](p, town), 0, side < 0.5);
      }
      // The board
      pen.flat(board, -halfX - 0.1, y - 0.004, halfX * 2 + 0.2, 0.1);
      pen.flat(lerpColor(board, white, 0.45), -halfX - 0.1, y - 0.004, halfX * 2 + 0.2, 0.026);
      pen.flat(line, -halfX - 0.1, y + 0.092, halfX * 2 + 0.2, 0.018);
    }
    ctx.restore();
  },
};
