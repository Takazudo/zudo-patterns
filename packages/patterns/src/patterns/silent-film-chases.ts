import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chase', label: 'Chase', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'frames', label: 'Frames', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37', '#b5764e'] : tones([0.98, 0.72, 0.86, 0.6, 0.92]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e', '#cfc6ba'] : tones([0.1, 0.32, 0.03, 0.42, 0.8]),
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
    /** Everything in this one colour, for shadows and lit edges */
    readonly ghost?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, ghost } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, ghost));
    ctx.restore();
  }
  /** The same place, but everything in one colour */
  shade(color: string, draw: (pen: Pen) => void) {
    draw(new Pen(this.ctx, this.look, this.pixel, this.rim, color));
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, ghost } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = ghost ?? edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = ghost ?? color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, ghost } = this;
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
    if (rim > 0) paint(ghost ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    if (!ghost || rim <= 0) paint(ghost ?? color, 0);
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
    ctx.strokeStyle = this.ghost ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    if (this.ghost) return;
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'calm' | 'sour' | 'sleep';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald, 7 bob */
  style: number;
  /** 0 none, 1 a moustache, 2 a full beard */
  beard: number;
  /** Colour of the glasses */
  specs?: string;
  /** Sits on the head, which has a radius of one */
  hat?: (head: Pen) => void;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'gown';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 14);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const style = Math.floor(own[7] * 8);
  const legs = own[11] < 0.3 ? 'skirt' : own[11] < 0.5 ? 'shorts' : 'trousers';
  const beard = style === 0 && own[8] < 0.5 ? (own[8] < 0.25 ? 1 : 2) : style === 6 ? (own[8] < 0.6 ? 2 : 1) : 0;
  return {
    skin,
    hair: distinct(skin, [own[3] < 0.14 ? lerpColor(ink, pale, 0.76) : pick(look.hairs, own[4]), ...look.hairs, ink], 60),
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [pick(colors, own[6]), ink, pale], 60), ink, pale], 60),
    style,
    beard: legs === 'skirt' ? 0 : beard,
    specs: own[9] < 0.18 ? distinct(skin, [pick(colors, own[5]), ink, pale], 85) : undefined,
    cloth: Math.floor(own[10] * 5),
    legs,
    sleeve: own[12] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[13] ** 2 * 0.42,
    child: false,
  };
}

/** The same clothes on a child */
const young = (wear: Wear): Wear => ({ ...wear, child: true, beard: 0, style: wear.style === 6 ? 0 : wear.style });

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: number;
  /** Seen from behind */
  back?: boolean;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
}

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.47], [0.13, -0.47]], feet: [[-0.05, 0], [0.05, 0]], face: 0 };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** The head has a radius of one. `face` goes from -1, to the left, to 1, to the right. */
function drawHead(pen: Pen, { skin, hair, style, beard, specs, hat }: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs' | 'hat'>, face = 0, mood: Mood = 'smile', back = false) {
  const { look } = pen;
  const way = face < 0 ? -1 : 1;
  const s = face * 0.34;
  // What hangs down behind
  if (style === 2) pen.ball(hair, -face * 0.5, -1.14, 0.46, 0.42);
  if (style === 3) pen.limb(hair, face ? [[-way * 0.7, -0.6], [-way * 1.5, -0.4], [-way * 1.62, 0.7]] : [[0.5, -0.8], [1.3, -0.5], [1.36, 0.6]], [0.3, 0.36, 0.1]);
  if (style === 5) for (const side of face ? [-way] : [-1, 1]) pen.limb(hair, [[side * 0.78, 0.1], [side * 1.18, 0.75], [side * 1.1, 1.5]], [0.3, 0.28, 0.14]);
  if (!back) {
    if (style === 1) pen.blob(hair, [[-s, -1.12], [1.04 - s, -0.6], [1.18 - s, 0.5], [1.02 - s, 1.42], [-s, 1.2], [-1.02 - s, 1.42], [-1.18 - s, 0.5], [-1.04 - s, -0.6]]);
    if (style === 7) pen.blob(hair, [[0, -1.12], [1.06, -0.6], [1.2, 0.2], [1, 0.8], [-1, 0.8], [-1.2, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 10; i++) pen.ball(hair, ...polar(0.92, 2.7 + i * 0.44, 0, -0.14), 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (Math.abs(face) < 0.3 || side !== way) pen.ball(skin, side * 0.96 - face * 0.2, 0.12, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.66, 0.76], [s * 0.3, 1.02], [-0.66, 0.76], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 1 ? 1.4 : style === 7 ? 0.86 : style === 6 ? 0.5 : 0.62;
    if (style === 6) pen.blob(hair, [[-1, -0.1], [-0.6, 0.12], [0.6, 0.12], [1, -0.1], [0.86, 0.5], [0, 0.66], [-0.86, 0.5]]);
    else if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    hat?.(pen);
    return;
  }
  if (style === 6) for (const side of [-1, 1]) {
    if (Math.abs(face) < 0.3 || side !== way) pen.blob(hair, [[side * 0.84 - s * 0.2, -0.42], [side * 1.12 - s * 0.3, 0], [side - s * 0.3, 0.36], [side * 0.8 - s * 0.3, 0.06]]);
  }
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, face > 0.3 ? 0.42 : 0.1);
    c.bezierCurveTo(-1.24, -1.4, 1.24, -1.4, 1.02, face < -0.3 ? 0.42 : 0.1);
    if (face < -0.3) c.quadraticCurveTo(0.66, 0.42, 0.62, 0);
    if (style === 7 || style === 5) {
      c.quadraticCurveTo(0.86, -0.32, 0.6 + s * 0.6, -0.36);
      c.quadraticCurveTo(s, -0.2, -0.6 + s * 0.6, -0.36);
    } else {
      c.quadraticCurveTo(0.84, -0.34, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.4 + s, -0.5, -0.72 + s * 0.6, -0.26);
    }
    if (face > 0.3) c.quadraticCurveTo(-0.6, 0.42, -1.02, 0.42);
    else c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.1);
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.26);
  const closer = 1 - Math.abs(face) * 0.22;
  for (const side of [-1, 1]) {
    const x = s * 1.2 + side * 0.35 * closer;
    pen.disc(blush, x + side * 0.18 * closer, 0.36, 0.18, 0.13);
    if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') pen.arc(line, 0.1, x, mood === 'sleep' ? -0.05 : 0.09, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(line, x, 0.02, 0.1, 0.135);
    if (specs) pen.form(withAlpha(near(look, 200, 0.75), 0.4), (c) => c.arc(x, 0.03, 0.27, 0, TAU), 0.1, specs);
  }
  if (specs) pen.line(specs, 0.09, [s * 1.2 - 0.1, 0.02], [s * 1.2 + 0.1, 0.02]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.75, 0.24, 0.11, 0.08);
  const [mx, my] = [s * 1.3, beard ? 0.72 : 0.56];
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.1], [-0.6 + s, 0.48], [s * 1.3, 0.4], [0.6 + s, 0.48], [0.96, 0.1], [0.82, 0.96], [s, 1.42], [-0.82, 0.96]]);
    pen.disc(skin, mx, 0.7, 0.28, 0.16);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[mx + side * 0.06, 0.42], [mx + side * 0.32, 0.48], [mx + side * 0.56, 0.3]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, mx, my + 0.04, 0.14, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(mx - 0.28, my - 0.1);
    c.quadraticCurveTo(mx, my - 0.02, mx + 0.28, my - 0.1);
    c.quadraticCurveTo(mx, my + 0.42, mx - 0.28, my - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.1, mx, my + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm' || mood === 'sleep') pen.line(line, 0.1, [mx - 0.13, my], [mx + 0.13, my]);
  else pen.arc(line, 0.1, mx, my - 0.18, 0.25, 0.18 * Math.PI, 0.82 * Math.PI);
  hat?.(pen);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, back = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = Math.abs(face) < 0.6;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = (wear.child ? 1.12 : 0.86) + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.078 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.046 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.036 * thin];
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
  const long = wear.legs === 'gown';
  if (long || wear.legs === 'skirt') {
    // The hem swings with the knees, that of a gown with the feet
    const knees = ([0, 1] as const).map((i) => {
      const knee = elbow(hip, feet[i], 0.228, 0.222, legs[i]);
      return long ? between(knee, feet[i], 0.78) : knee;
    });
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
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
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.132 : 0.108;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => drawHead(head, wear, face, mood, back), lean, false, 0.13);
  arm(1);
}

// ── Hats, for a head with a radius of one ─────────

const domeOf = (low = -0.42, high = -1.5) => (c: Ctx) => {
  c.moveTo(-1.06, low);
  c.bezierCurveTo(-1.1, high, 1.08, high, 1.06, low);
  c.quadraticCurveTo(0, low - 0.24, -1.06, low);
};
const hatCap = (color: string, face = 0) => (head: Pen) => {
  head.form(color, domeOf());
  head.at(face * 0.75, -0.52, 1, (peak) => peak.form(deep(head.look, color, 0.2), (c) => {
    c.moveTo(-0.72, -0.04);
    c.quadraticCurveTo(0, 0.34, 0.72, -0.04);
    c.quadraticCurveTo(0, -0.26, -0.72, -0.04);
  }));
};
const hatStraw = (color: string, band: string) => (head: Pen) => {
  head.ball(color, 0, -0.55, 1.7, 0.36);
  head.form(color, (c) => {
    c.moveTo(-0.86, -0.6);
    c.bezierCurveTo(-0.84, -1.6, 0.84, -1.6, 0.86, -0.6);
    c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
  });
  head.stroke(band, 0.18, (c) => {
    c.moveTo(-0.84, -0.74);
    c.quadraticCurveTo(0, -0.54, 0.84, -0.74);
  });
};
const hatTop = (color: string, band: string) => (head: Pen) => {
  head.box(color, -0.74, -1.85, 1.48, 1.25, [0.12, 0.12, 0, 0]);
  head.flat(band, -0.7, -1, 1.4, 0.24);
  head.box(color, -1.3, -0.76, 2.6, 0.22, 0.11);
};
const hatHelmet = (color: string, badge: string) => (head: Pen) => {
  head.form(color, domeOf(-0.3, -1.9));
  head.ball(color, 0, -1.56, 0.17);
  head.limb(deep(head.look, color, 0.25), [[-1.2, -0.3], [0, -0.52], [1.2, -0.3]], [0.11, 0.13, 0.11]);
  head.disc(badge, 0, -0.92, 0.24, 0.28);
};

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

/** A cat's head with a radius of one */
function drawCatHead(pen: Pen, fur: string, dark: string, mood: 'open' | 'shut' | 'back' = 'open') {
  pen.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
  pen.ball(fur, 0, 0, 1.02, 0.86);
  pen.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
  if (mood === 'back') return;
  for (const side of [-1, 1]) {
    if (mood === 'shut') pen.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else pen.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    if (pen.pixel > 16) for (const dy of [0.22, 0.42]) pen.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }
  pen.facet(near(pen.look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
}

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach', nod = 0) {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => drawCatHead(h, fur, dark, shut ? 'shut' : 'open'), nod, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

function drawDog(pen: Pen, fur: string, dark: string, collar: string, pose: 'stand' | 'sit' | 'run' = 'stand') {
  const { look } = pen;
  if (pose === 'sit') {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    const run = pose === 'run';
    const hind = run ? [-0.78, -0.6] : [-0.46, -0.24];
    const fore = run ? [0.78, 0.62] : [0.36, 0.18];
    const lift = run ? -0.12 : 0;
    pen.limb(fur, run ? [[-0.42, -0.52], [-0.68, -0.6], [-0.86, -0.78]] : [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    pen.limb(deep(look, fur, 0.22), [[-0.34, -0.36], [hind[0], lift]], [0.08, 0.05]);
    pen.limb(deep(look, fur, 0.22), [[0.24, -0.36], [fore[0], lift]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    pen.limb(fur, [[-0.32, -0.38], [hind[1], lift * 0.4]], [0.085, 0.05]);
    pen.limb(fur, [[0.28, -0.38], [fore[1], lift * 0.6]], [0.085, 0.05]);
  }
  const [hx, hy] = pose === 'sit' ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

// ── One picture of the film: the ground lies at y = 0, the chase goes to the right ─────────

const HALF = 0.76;
const SKY = -0.8;
const FRONT = 0.2;
const ACROSS = HALF * 2 + 0.1;
/** Rows of holes above and below */
const EDGE = 0.15;
const DOWN = FRONT - SKY + EDGE * 2 + 0.08;

interface Shot {
  pen: Pen;
  look: Look;
  /** The few tones of this picture, from dark to light, and one stronger colour */
  coal: string;
  grey: string;
  milk: string;
  spark: string;
  second: string;
  wood: string;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  police: (k: number) => Wear;
  busy: (k: number) => boolean;
}

const HIGH = 0.5;

const person = ({ pen }: Shot, wear: Wear, x: number, y: number, pose: Partial<Pose>, { size = 1, extra, mirror = false, turn = 0 }: { size?: number; extra?: Extras; mirror?: boolean; turn?: number } = {}) =>
  pen.at(x, y, HIGH * size, (p) => drawPerson(p, wear, posed(pose), extra), turn, mirror);

const RUN: Partial<Pose> = { hip: [-0.04, -0.47], neck: [0.09, -0.77], hands: [[-0.16, -0.56], [0.33, -0.62]], feet: [[-0.36, -0.2], [0.24, -0.06]], arms: [-1, -1], legs: [-1, -1], face: 0.85, nod: -0.08 };
const RUN_BACK: Partial<Pose> = { ...RUN, hands: [[0.32, -0.6], [-0.18, -0.6]], feet: [[0.22, -0.1], [-0.34, -0.26]] };
const DRIVEN: Partial<Pose> = { ...RUN, hands: [[-0.12, -1.02], [0.26, -1.06]], feet: [[-0.36, -0.28], [0.3, -0.18]], mood: 'open', arms: [1, 1] };
/** Holds on to something and flies behind it */
const TRAIL: Partial<Pose> = { hip: [-0.22, -0.42], neck: [0.08, -0.5], hands: [[0.36, -0.56], [0.37, -0.5]], feet: [[-0.62, -0.54], [-0.66, -0.4]], arms: [-1, -1], legs: [1, 1], face: 0.85, nod: -0.75, mood: 'open' };

const stick = (color: string) => (h: Pen) => h.line(color, 0.05, [0, 0.03], [0.04, -0.25]);

function drawWheel(pen: Pen, color: string, x: number, y: number, r: number, width = 0.02, spokes = 8) {
  pen.stroke(color, width, (c) => c.arc(x, y, r, 0, TAU));
  for (let i = 0; i < spokes; i++) pen.line(color, width * 0.32, [x, y], polar(r, (i / spokes) * TAU + 0.2, x, y));
  pen.disc(color, x, y, r * 0.18);
}

/** Lines behind what is fast, and what its feet throw up */
function drawHaste({ pen, milk }: Shot, x: number, y: number, long: number, dust = 1) {
  if (pen.ghost) return;
  for (const [dy, share] of [[0, 1], [0.09, 0.6], [0.18, 0.85]]) pen.line(milk, 0.013, [x - long * share, y - dy], [x - long * 0.1, y - dy]);
  for (const [dx, dy, r] of [[0.02, -0.02, 0.045], [-0.07, -0.035, 0.035], [-0.15, -0.015, 0.024]]) pen.ball(milk, x + dx * dust, dy, r * dust, r * 0.85 * dust, 0, 0.008);
}

function drawSausages(pen: Pen, color: string, line: string, points: readonly Dot[]) {
  pen.curve(line, 0.008, points);
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b] = [between(points[i], points[i + 1], 0.12), between(points[i], points[i + 1], 0.88)];
    const mid: Dot = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.012];
    pen.limb(color, [a, mid, b], [0.02, 0.026, 0.02], 0.009);
  }
}

function drawPie(pen: Pen, crust: string, cream: string) {
  pen.poly(crust, [[-1, -0.1], [1, -0.1], [0.72, 0.36], [-0.72, 0.36]], 0.09);
  pen.blob(cream, [[-0.98, -0.08], [-0.7, -0.42], [-0.3, -0.4], [0, -0.78], [0.34, -0.42], [0.72, -0.4], [0.98, -0.08], [0, 0.06]], 0.09);
}

const SHOTS: readonly ((shot: Shot) => void)[] = [
  // Five on one bicycle
  (shot) => {
    const { pen, coal, police } = shot;
    const s = 0.8;
    const rider = HIGH * s;
    drawHaste(shot, -0.5, -0.16, 0.22);
    person(shot, police(4), -0.46, -0.05, TRAIL, { size: s });
    person(shot, police(3), -0.23, -0.27, { hands: [[0.3, -0.62], [0.34, -0.58]], neck: [0.04, -0.77], face: 0.8, mood: 'open' }, { size: s });
    for (const x of [-0.24, 0.22]) drawWheel(pen, coal, x, -0.135, 0.13);
    pen.line(coal, 0.022, [-0.24, -0.135], [-0.08, -0.31], [0.15, -0.31], [0.0, -0.13], [-0.08, -0.31]);
    pen.line(coal, 0.022, [-0.24, -0.135], [0, -0.13]);
    pen.line(coal, 0.022, [0.22, -0.135], [0.14, -0.36], [0.09, -0.38]);
    pen.line(coal, 0.03, [-0.13, -0.33], [-0.03, -0.33]);
    person(shot, police(0), -0.08, -0.335 + rider * 0.46, { neck: [0.13, -0.75], hands: [[0.4, -0.58], [0.42, -0.55]], feet: [[0.1, 0.06], [0.24, -0.06]], face: 0.85, legs: [-1, -1], mood: 'sour' }, { size: s });
    person(shot, police(1), 0.19, -0.37 + rider * 0.46, { neck: [-0.03, -0.77], hands: [[0.22, -0.98], [-0.2, -0.5]], feet: [[0.34, -0.34], [0.38, -0.22]], face: 0.85, legs: [-1, -1], arms: [-1, 1], mood: 'laugh' }, { size: s, extra: { held: [stick(shot.wood), null] } });
    person(shot, police(2), -0.2, -0.56 + rider * 0.42, { neck: [0.03, -0.77], hands: [[0.32, -0.9], [0.1, -0.38]], feet: [[0.17, -0.2], [0.19, -0.16]], face: 0.85, legs: [-1, -1], arms: [-1, 1] }, { size: s });
  },
  // The concert goes on
  (shot) => {
    const { pen, look, coal, milk, wood, wear, spark } = shot;
    drawHaste(shot, -0.5, -0.2, 0.2);
    for (const x of [0.05, 0.42]) drawWheel(pen, coal, x, -0.05, 0.05, 0.02, 4);
    pen.box(wood, -0.02, -0.52, 0.5, 0.43, 0.02);
    pen.box(light(look, wood, 0.22), 0.03, -0.46, 0.4, 0.13, 0.015, 0.008);
    pen.box(deep(look, wood, 0.25), -0.05, -0.555, 0.56, 0.045, 0.015);
    pen.poly(wood, [[-0.16, -0.3], [0, -0.33], [0, -0.23], [-0.14, -0.24]]);
    pen.box(milk, -0.17, -0.33, 0.17, 0.035, 0.005, 0.008);
    for (const x of [-0.14, -0.1, -0.06]) pen.flat(coal, x, -0.33, 0.016, 0.018);
    drawWheel(pen, coal, -0.36, -0.05, 0.05, 0.02, 4);
    pen.line(coal, 0.025, [-0.36, -0.08], [-0.36, -0.2]);
    pen.box(spark, -0.45, -0.235, 0.18, 0.045, 0.02);
    person(shot, wear(0, { legs: 'trousers', style: 1, low: coal }), -0.36, -0.01, { hip: [0, -0.5], neck: [0.05, -0.8], hands: [[0.4, -0.66], [0.42, -0.7]], feet: [[0.32, -0.16], [0.36, -0.08]], legs: [-1, -1], arms: [-1, -1], mood: 'shut', nod: -0.1 }, {});
    pen.at(0.3, -0.55, 0.26, (p) => drawCat(p, milk, coal, 'sit', 0.1), 0, false, 0.036);
    if (shot.busy(0)) person(shot, wear(1), 0.68, 0.02, { ...RUN_BACK, mood: 'open' }, { size: 0.92 });
  },
  // Up and down
  (shot) => {
    const { pen, coal, milk, wood, wear, police, look } = shot;
    pen.box(shot.spark, -0.09, -0.3, 0.18, 0.3, 0.03);
    for (const y of [-0.24, -0.08]) pen.line(coal, 0.018, [-0.09, y], [0.09, y]);
    const [a, b]: [Dot, Dot] = [[-0.68, -0.13], [0.66, -0.53]];
    person(shot, wear(0, { legs: 'trousers' }), 0.6, 0.01, { hands: [[-0.06, -1.06], [0.08, -1.1]], hip: [0.08, -0.45], feet: [[0.3, -0.12], [0.04, -0.02]], face: -0.6, mood: 'open', arms: [1, -1], legs: [-1, -1] }, { size: 0.96 });
    for (const dy of [-0.05, 0.035]) pen.line(light(look, wood, 0.25), 0.026, [a[0], a[1] + dy], [b[0], b[1] + dy]);
    for (let i = 1; i < 12; i++) {
      const [x, y] = between(a, b, i / 12);
      pen.line(light(look, wood, 0.25), 0.017, [x, y - 0.05], [x, y + 0.035]);
    }
    person(shot, police(0), -0.52, 0.04, { hip: [0, -0.48], neck: [0.02, -0.79], hands: [[-0.06, -0.44], [0.2, -0.48]], feet: [[-0.1, -0.1], [0.2, -0.12]], face: 0.7, mood: 'open', legs: [1, -1] }, { size: 0.96 });
    if (!pen.ghost) for (const [x, y, from] of [[0, -0.3, -0.62], [0, -0.3, 2.5]]) for (const r of [0.74, 0.8]) pen.arc(milk, 0.012, x, y, r, from, from + 0.24);
    if (shot.busy(0)) person(shot, wear(1), 0.12, 0.1, { hip: [-0.12, -0.26], neck: [0.02, -0.54], hands: [[-0.02, -0.72], [0.1, -0.74]], feet: [[-0.06, 0], [0.12, 0]], face: 0.4, legs: [-1, -1], arms: [1, 1], nod: 0.2, mood: 'open' }, { size: 0.86 });
  },
  // The pie is on its way
  (shot) => {
    const { pen, coal, milk, wood, look, wear, police, second } = shot;
    pen.box(wood, -0.74, -0.2, 0.26, 0.03, 0.01);
    for (const x of [-0.71, -0.53]) pen.line(wood, 0.022, [x, -0.17], [x, 0]);
    for (const [x, y] of [[-0.67, -0.215], [-0.55, -0.215], [-0.61, -0.29]]) pen.at(x, y, 0.06, (p) => drawPie(p, light(look, wood, 0.25), milk));
    const cook = wear(0, { top: milk, low: coal, legs: 'trousers', cloth: 0 });
    person(shot, { ...cook, hat: (h) => h.form(milk, (c) => {
      c.moveTo(-0.8, -0.5);
      c.bezierCurveTo(-1.6, -1.7, -0.6, -2, 0, -1.7);
      c.bezierCurveTo(0.6, -2, 1.6, -1.7, 0.8, -0.5);
      c.closePath();
    }) }, -0.32, 0.03, { hip: [-0.02, -0.46], neck: [0.09, -0.76], hands: [[-0.26, -0.62], [0.42, -0.84]], feet: [[-0.24, -0.02], [0.2, 0]], arms: [1, 1], legs: [-1, -1], face: 0.85, mood: 'laugh' });
    if (!pen.ghost) for (const [dy, l] of [[-0.05, 0.13], [0, 0.19], [0.05, 0.13]]) pen.line(milk, 0.012, [0.14 - l, -0.53 + dy], [0.12, -0.55 + dy]);
    pen.at(0.22, -0.55, 0.085, (p) => drawPie(p, light(look, wood, 0.25), milk), 0.35);
    // The one before has arrived
    person(shot, police(1), 0.52, 0.03, { hip: [0.04, -0.46], neck: [0.1, -0.77], hands: [[-0.16, -0.72], [0.36, -0.68]], feet: [[-0.1, 0], [0.24, -0.08]], face: -0.6, mood: 'open', arms: [1, -1] });
    pen.blob(milk, [[0.51, -0.455], [0.57, -0.485], [0.61, -0.45], [0.6, -0.4], [0.61, -0.34], [0.56, -0.36], [0.52, -0.33], [0.49, -0.38]], 0.009);
    if (!pen.ghost) for (const x of [0.53, 0.565]) pen.disc(coal, x, -0.425, 0.008);
    pen.disc(second, 0.545, -0.405, 0.012);
  },
  // She overtakes them all
  (shot) => {
    const { pen, look, coal, milk, wood, wear, spark, second } = shot;
    drawHaste(shot, -0.44, -0.3, 0.3, 1.3);
    person(shot, wear(1, { legs: 'skirt', beard: 0, top: milk }), -0.42, -0.01, TRAIL, { size: 0.94 });
    pen.line(coal, 0.022, [-0.22, -0.28], [-0.1, -0.34]);
    const cane = light(look, wood, 0.3);
    pen.blob(cane, [[-0.18, -0.56], [-0.08, -0.5], [-0.02, -0.28], [0.22, -0.26], [0.36, -0.12], [0.3, -0.09], [-0.12, -0.1], [-0.2, -0.3]]);
    pen.clip((c) => traceSmooth(c, [[-0.18, -0.56], [-0.08, -0.5], [-0.02, -0.28], [0.22, -0.26], [0.36, -0.12], [0.3, -0.09], [-0.12, -0.1], [-0.2, -0.3]]), () => {
      for (let i = 0; i < 12; i++) for (const s of [-1, 1]) pen.line(wood, 0.006, [-0.3 + i * 0.07, -0.6], [-0.3 + i * 0.07 + s * 0.5, -0.05]);
    });
    person(shot, wear(0, { legs: 'gown', beard: 0, style: 2, top: spark, low: spark, trim: milk, hat: (h) => {
      hatStraw(milk, second)(h);
      h.blob(second, [[-0.5, -1.1], [-1.2, -1.9], [-2.1, -1.8], [-1.5, -1.4], [-0.6, -0.8]]);
    } }), 0.02, -0.03, { hip: [-0.06, -0.46], neck: [0, -0.78], hands: [[0.44, -0.56], [0.42, -0.92]], feet: [[0.44, -0.24], [0.48, -0.2]], legs: [-1, -1], arms: [-1, -1], mood: 'laugh' }, { extra: { held: [null, (h) => {
      h.line(wood, 0.026, [-0.06, 0.02], [0.42, -0.14]);
      h.poly(coal, [[0.06, -0.06], [0.2, -0.13], [0.44, -0.15], [0.22, -0.02]]);
    }] } });
    pen.line(coal, 0.02, [0.23, -0.31], [0.36, -0.08]);
    drawWheel(pen, coal, -0.06, -0.16, 0.155, 0.022, 10);
    drawWheel(pen, coal, 0.37, -0.07, 0.065, 0.02, 6);
  },
  // Who has the sausage
  (shot) => {
    const { pen, look, coal, milk, wear, spark, wood } = shot;
    drawHaste(shot, -0.52, -0.2, 0.2);
    person(shot, wear(0, { legs: 'trousers', build: 1.4, beard: 1, style: 6, cloth: 1 }), -0.36, 0.02, { ...DRIVEN, mood: 'sour' }, { extra: { chest: (p) => p.form(milk, (c) => {
      c.moveTo(0.0, 0.1);
      c.lineTo(0.11, 0.1);
      c.lineTo(0.16, 0.5);
      c.lineTo(-0.06, 0.5);
      c.closePath();
    }), held: [null, (h) => h.box(light(look, wood, 0.3), -0.025, -0.24, 0.05, 0.24, 0.025)] } });
    const fur = lerpColor(milk, wood, 0.4);
    drawSausages(pen, spark, coal, [[0.66, -0.28], [0.56, -0.38], [0.42, -0.42], [0.28, -0.38], [0.14, -0.4], [0.0, -0.34], [-0.1, -0.24]]);
    pen.at(0.42, 0, 0.44, (p) => drawDog(p, fur, coal, spark, 'run'), 0, false, 0.03);
    if (!pen.ghost) for (const x of [0.12, 0.2]) pen.line(milk, 0.012, [x - 0.1, -0.12 - x * 0.2], [x + 0.02, -0.12 - x * 0.2]);
  },
  // Over the barrel
  (shot) => {
    const { pen, police, wood, spark, coal } = shot;
    drawHaste(shot, -0.62, -0.2, 0.14);
    person(shot, police(0), -0.5, 0.02, RUN, { extra: { held: [null, stick(wood)] } });
    person(shot, police(1), 0.02, -0.26, { ...DRIVEN, feet: [[-0.38, -0.34], [0.36, -0.3]] }, { extra: { held: [stick(wood), null] } });
    pen.ball(spark, 0, -0.12, 0.13, 0.12);
    pen.ball(light(shot.look, spark, 0.3), 0.04, -0.12, 0.085, 0.105, 0, 0.009);
    for (const a of [0.3, 1.6, 2.9]) pen.arc(coal, 0.012, 0, -0.12, 0.155, a, a + 0.5);
    if (shot.busy(0)) person(shot, police(2), 0.52, 0.03, { hip: [-0.12, -0.36], neck: [0.16, -0.38], hands: [[0.42, -0.24], [0.44, -0.16]], feet: [[-0.4, -0.56], [-0.46, -0.38]], arms: [-1, -1], legs: [1, 1], face: 0.85, nod: -0.7, mood: 'open' });
  },
  // Not one plate broken so far
  (shot) => {
    const { pen, coal, milk, wear, police, spark } = shot;
    if (shot.busy(0)) person(shot, police(0), -0.52, 0.02, { ...RUN_BACK, mood: 'sour' });
    drawHaste(shot, -0.12, -0.18, 0.18);
    person(shot, wear(0, { top: coal, low: coal, trim: milk, legs: 'trousers', cloth: 0, hat: undefined }), 0.1, 0.02, { ...RUN, hands: [[0.3, -0.62], [0.34, -0.56]], mood: 'open' }, { extra: { chest: (p) => p.facet(milk, [0.03, 0.06], [0.1, 0.08], [0.07, 0.3]) } });
    let x = 0.29;
    for (let i = 0; i < 11; i++) {
      x += Math.sin(i * 0.55 + 0.4) * 0.018;
      pen.ball(i % 3 === 1 ? spark : milk, x, -0.29 - i * 0.042, 0.105, 0.026, Math.sin(i * 0.9) * 0.1, 0.009);
    }
    pen.ball(milk, x + 0.17, -0.82, 0.095, 0.03, -0.6, 0.009);
    pen.ball(milk, 0.62, -0.56, 0.09, 0.034, 0.7, 0.009);
    if (!pen.ghost) for (const [px, py] of [[0.7, -0.68], [0.52, -0.67]]) pen.line(milk, 0.011, [px, py], [px + (px > 0.6 ? 0.03 : -0.02), py - 0.06]);
  },
  // On rails
  (shot) => {
    const { pen, coal, wood, wear, spark, milk } = shot;
    drawHaste(shot, -0.5, -0.16, 0.2);
    pen.line(coal, 0.02, [-HALF, 0.015], [HALF, 0.015]);
    const [a, b]: [Dot, Dot] = [[-0.29, -0.31], [0.29, -0.5]];
    person(shot, wear(0, { legs: 'trousers' }), -0.4, -0.13, { hip: [-0.1, -0.4], neck: [0.06, -0.64], hands: [[0.2, -0.38], [0.24, -0.36]], face: 0.85, legs: [-1, -1], mood: 'laugh' }, { size: 0.9 });
    person(shot, wear(1, { legs: 'skirt', beard: 0 }), 0.4, -0.13, { hip: [0, -0.48], neck: [-0.03, -0.8], hands: [[0.2, -0.82], [0.24, -0.8]], face: 0.85, mood: 'open', arms: [1, 1] }, { size: 0.9, mirror: true });
    pen.poly(wood, [[-0.07, -0.14], [-0.03, -0.42], [0.03, -0.42], [0.07, -0.14]]);
    pen.line(coal, 0.028, a, b);
    for (const [x, y] of [a, b]) pen.line(spark, 0.036, [x, y - 0.02], [x, y + 0.02]);
    pen.box(spark, -0.52, -0.155, 1.04, 0.05, 0.01);
    for (const x of [-0.34, 0.34]) {
      drawWheel(pen, coal, x, -0.075, 0.075, 0.024, 6);
      pen.disc(milk, x, -0.075, 0.016);
    }
  },
  // Straight through
  (shot) => {
    const { pen, look, coal, milk, wear, police } = shot;
    const man = wear(0, { legs: 'trousers', hat: undefined });
    person(shot, wear(1, { legs: 'trousers' }), -0.62, 0.02, { hands: [[0.16, -0.5], [0.2, -0.46]], face: 0.85, mood: 'open', feet: [[-0.08, 0], [0.08, 0]] }, { size: 0.96 });
    const glass = lerpColor(milk, near(look, 200, 0.8), 0.45);
    pen.box(glass, -0.5, -0.66, 0.62, 0.62, 0.01, 0.014);
    if (!pen.ghost) {
      for (const [x, w] of [[-0.44, 0.04], [-0.36, 0.015]]) pen.facet(milk, [x + 0.12, -0.65], [x + 0.12 + w, -0.65], [x + w - 0.1, -0.05], [x - 0.1, -0.05]);
      pen.shade(deep(look, glass, 0.62), (ghost) => ghost.at(-0.2, -0.06, HIGH * 0.98, (p) => drawPerson(p, man, posed(DRIVEN)), 0, false, 0.05));
      for (const [from, to] of [[[-0.02, -0.52], [0.08, -0.62]], [[-0.04, -0.2], [0.08, -0.1]], [[-0.36, -0.56], [-0.45, -0.64]], [[-0.38, -0.18], [-0.47, -0.1]]] as [Dot, Dot][]) pen.line(coal, 0.007, from, to);
    }
    person(shot, police(1), 0.17, 0.03, { hands: [[-0.2, -0.5], [-0.17, -0.44]], face: 0.4, mood: 'open', feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1] }, { size: 0.96 });
    person(shot, man, 0.56, 0.02, DRIVEN);
    if (!pen.ghost) for (const [x, y, t] of [[0.38, -0.36, 0.4], [0.33, -0.2, 1.4], [0.4, -0.1, 2.4]]) pen.at(x, y, 0.035, (p) => p.facet(glass, [-0.8, 0.5], [0.2, -0.9], [0.9, 0.5]), t);
  },
];

// ── What they run past ─────────

interface Scenery {
  pen: Pen;
  look: Look;
  far: string;
  near: string;
  lit: string;
  own: readonly number[];
}

const SCENERY: readonly ((scenery: Scenery) => void)[] = [
  // A street
  ({ pen, far, near: front, lit, own }) => {
    let x = -HALF - own[0] * 0.2;
    for (let i = 0; x < HALF; i++) {
      const [w, h] = [0.24 + own[i % 6] * 0.14, 0.4 + own[(i + 2) % 6] * 0.26];
      const tone = i % 2 ? far : front;
      pen.flat(tone, x, -h, w + 0.005, h);
      if (i % 3 === 0) pen.facet(tone, [x - 0.02, -h], [x + w / 2, -h - 0.13], [x + w + 0.02, -h]);
      else pen.flat(tone, x - 0.015, -h - 0.02, w + 0.03, 0.035);
      for (let r = 0; r < 3; r++) for (const k of [0.25, 0.68]) if (-h + 0.08 + r * 0.16 < -0.12) pen.flat(lit, x + w * k - 0.03, -h + 0.07 + r * 0.16, 0.06, 0.085);
      x += w;
    }
  },
  // A park
  ({ pen, far, near: front, own }) => {
    for (let i = 0; i < 4; i++) {
      const x = -0.62 + i * 0.4 + own[i] * 0.1;
      pen.flat(i % 2 ? front : far, x - 0.018, -0.34, 0.036, 0.34);
      if (own[5] < 0.5) pen.facet(i % 2 ? front : far, [x - 0.12, -0.12], [x, -0.68 - own[i] * 0.08], [x + 0.12, -0.12]);
      else for (const [dx, dy, r] of [[0, -0.5, 0.15], [-0.1, -0.38, 0.11], [0.1, -0.38, 0.11]]) pen.disc(i % 2 ? front : far, x + dx, dy, r);
    }
    pen.flat(front, -HALF, -0.13, HALF * 2, 0.02);
    for (let i = 0; i < 16; i++) pen.flat(front, -HALF + 0.03 + i * 0.1, -0.17, 0.02, 0.17);
  },
  // Out in the country
  ({ pen, far, near: front, lit, own }) => {
    pen.disc(lit, 0.42 - own[0] * 0.9, -0.55, 0.13);
    pen.form(far, (c) => {
      c.moveTo(-HALF, 0);
      c.lineTo(-HALF, -0.22);
      c.bezierCurveTo(-0.4, -0.5, -0.2, -0.16, 0.1, -0.22);
      c.bezierCurveTo(0.4, -0.42, 0.6, -0.3, HALF, -0.16);
      c.lineTo(HALF, 0);
    }, 0);
    for (const x of [-0.5, 0.0, 0.5]) {
      pen.flat(front, x - 0.012, -0.66, 0.024, 0.66);
      pen.flat(front, x - 0.09, -0.62, 0.18, 0.022);
      for (const s of [-0.075, 0.075]) pen.curve(front, 0.007, [[x + s, -0.62], [x + s + 0.25, -0.55], [x + s + 0.5, -0.62]]);
    }
  },
  // By the sea
  ({ pen, far, near: front, lit, own }) => {
    pen.flat(far, -HALF, -0.24, HALF * 2, 0.24);
    for (let i = 0; i < 9; i++) pen.flat(lit, -0.7 + ((i * 0.37 + own[1]) % 1.4), -0.2 + (i % 3) * 0.055, 0.1, 0.01);
    const x = own[2] * 0.8 - 0.4;
    pen.facet(front, [x - 0.17, -0.27], [x + 0.17, -0.27], [x + 0.12, -0.2], [x - 0.12, -0.2]);
    pen.facet(lit, [x - 0.01, -0.62], [x - 0.01, -0.29], [x - 0.15, -0.29]);
    pen.facet(front, [x + 0.015, -0.56], [x + 0.015, -0.29], [x + 0.13, -0.29]);
    for (const cx of [-0.46, 0.4]) for (const [dx, dy, r] of [[0, 0, 0.09], [0.1, 0.01, 0.07], [-0.1, 0.015, 0.065]]) pen.disc(lit, cx + dx + own[3] * 0.1, -0.64 + dy, r, r * 0.7);
  },
];

// scheme-mode: semantic — every picture is dyed in one palette colour, as old films were
export const silentFilmChases: PatternGenerator = {
  name: 'silent-film-chases',
  displayName: 'Silent Film Chases',
  description:
    'A chase runs through the dyed pictures of an old silent film and across their borders: five policemen on one bicycle, a piano on wheels, a ladder that turns, a pie on its way, a lady in a fast bath chair and a dog with stolen sausages.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const chase = getParam(options, paramDefs, 'chase');
    const frames = getParam(options, paramDefs, 'frames');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.415, 82);
    const [slideX, slideY, side, first, step, hue, slope] = rolls(forkRand(rand), 7);
    const stride = pick([1, 3, 7, 9], step);
    const shotAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const dirtAt = forkPlaces(rand);

    const film = night ? lerpColor(bg, pale, 0.2) : lerpColor(ink, bg, 0.06);
    const table = night ? bg : lerpColor(bg, ink, 0.05);
    const tilt = (slope - 0.5) * 0.12;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(tilt);
    ctx.scale(side < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const reach = Math.abs(Math.sin(tilt));
    const [halfX, halfY] = [(width / 2 + (height / 2) * reach) / unit, (height / 2 + (width / 2) * reach) / unit];
    const [offX, offY] = [(slideX - 0.5) * ACROSS, 0.3 + (slideY - 0.5) * 0.5];
    pen.flat(table, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [top, bottom] = [Math.floor((-halfY - offY - FRONT - EDGE) / DOWN), Math.ceil((halfY - offY - SKY + EDGE + 0.2) / DOWN)];

    for (let row = top; row <= bottom; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row * 0.41, 1) * ACROSS;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      pen.flat(film, -halfX - 0.1, y + SKY - EDGE, halfX * 2 + 0.2, FRONT - SKY + EDGE * 2);
      const gap = ACROSS / 8;
      for (let k = from * 8; k <= to * 8; k++) for (const hy of [SKY - EDGE * 0.62, FRONT + EDGE * 0.62]) pen.flat(table, shift + k * gap - 0.045, y + hy - 0.034, 0.09, 0.068, 0.02);

      for (const layer of ['pictures', 'chase'] as const) for (let col = from; col <= to; col++) {
        const own = rolls(shotAt(row, col), 12);
        const serial = (col - row * 3) * stride + Math.floor(first * SHOTS.length);
        const dye = brights[wrap(col + row * 2 + Math.floor(hue * brights.length), brights.length)];
        const other = distinct(dye, [brights[wrap(col + row * 2 + 2 + Math.floor(hue * brights.length), brights.length)], ...brights], 80);
        const air = night ? toned(look, dye, 0.54) : lerpColor(toned(look, dye, 0.76), pale, 0.25);
        const ground = night ? toned(look, dye, 0.38) : toned(look, dye, 0.58);
        const coal = single ? toned(look, dye, 0.08) : deep(look, toned(look, dye, 0.2), 0.45);
        const milk = lerpColor(pale, dye, single ? 0.04 : 0.1);
        const wood = toned(look, single ? dye : lerpColor(dye, near(look, 28, 0.42), 0.6), 0.36);
        const act = SHOTS[wrap(serial, SHOTS.length)];
        const people: Look = { ...look, skins: look.skins.map((skin) => lerpColor(skin, air, 0.12)) };
        const spark = toned(look, other, night ? 0.5 : 0.44);
        const second = toned(look, dye, 0.36);
        const wear = (k: number, change?: Partial<Wear>): Wear => {
          const clothes = rolls(wearAt(row, col, k + 20), 2);
          const color = pick([spark, milk, second, coal], clothes[1]);
          const it = wearOf(people, wearAt(row, col, k), air, [color, coal, milk, spark]);
          const hat = pick([hatCap(distinct(it.hair, [coal, spark, milk], 50)), hatStraw(milk, spark), hatTop(coal, spark), undefined], clothes[0]);
          return { ...it, shoe: coal, specs: undefined, hat: it.legs === 'skirt' ? undefined : hat, ...change };
        };
        const police = (k: number): Wear => ({ ...wearOf(people, wearAt(row, col, k + 40), air), top: coal, low: deep(look, coal, 0.3), trim: milk, shoe: deep(look, coal, 0.5), cloth: 0, legs: 'trousers', specs: undefined, sleeve: 0.95, hat: hatHelmet(coal, milk) });
        const shotFor = (p: Pen): Shot => ({ pen: p, look, coal, grey: ground, milk, spark, second, wood, wear, police, busy: (k) => own[10 + k] < chase + 0.05 });
        const picture = (c: Ctx) => c.roundRect(-HALF, SKY, HALF * 2, FRONT - SKY, 0.1);
        pen.at(shift + col * ACROSS, y, 1, (frame) => {
          if (layer === 'pictures') {
            frame.form(air, picture, 0);
            frame.clip(picture, () => {
              const lit = lerpColor(air, milk, 0.55);
              frame.disc(lerpColor(air, milk, 0.22), 0, -0.3, 0.62, 0.5);
              if (own[0] < frames + 0.12) SCENERY[act === SHOTS[8] ? 2 : wrap(serial * 3 + row, SCENERY.length)]({ pen: frame, look, far: lerpColor(air, ground, 0.42), near: lerpColor(air, ground, 0.72), lit, own: own.slice(1, 7) });
              frame.flat(ground, -HALF, -0.005, HALF * 2, FRONT + 0.02);
              // The sun stands low
              frame.ctx.save();
              frame.ctx.transform(1, 0, 0.75, -0.3, 0, 0);
              const dark = new Pen(ctx, look, unit, 0.011, lerpColor(ground, ink, night ? 0.42 : 0.36));
              dark.at(0, 0, figureSize, (p) => act(shotFor(p)));
              frame.ctx.restore();
              // The film has been shown often
              const dirt = rolls(dirtAt(row, col), 18);
              for (let i = 0; i < 6; i++) if (dirt[i * 3 + 2] < frames * 0.8) {
                const [x, sy] = [mix(-0.72, 0.72, dirt[i * 3]), mix(SKY, 0, dirt[i * 3 + 1])];
                if (i < 2) frame.line(lit, 0.007, [x, SKY], [x + 0.012, FRONT]);
                else frame.disc(lit, x, sy, 0.012, 0.008, x * 3);
              }
            });
            frame.stroke(lerpColor(film, milk, 0.3), 0.012, picture);
            return;
          }
          frame.at(0, 0, figureSize, (p) => act(shotFor(p)));
          // One more, on the way to the next picture
          if (own[7] < chase * 0.55) {
            const late = shotFor(frame);
            const running = own[8] < 0.55 ? police(5) : wear(5);
            person(late, own[9] < 0.3 ? young(running) : running, HALF + 0.05, 0.1, own[8] < 0.3 ? DRIVEN : own[8] < 0.7 ? RUN : RUN_BACK, { size: (own[9] < 0.3 ? 0.72 : 0.94) * figureSize, extra: { held: [null, own[8] < 0.55 ? stick(wood) : null] } });
          }
        });
      }
    }
    ctx.restore();
  },
};
