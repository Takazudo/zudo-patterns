import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sparkSize', label: 'Spark Size', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lightTrails', label: 'Light Trails', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'artists', label: 'Artists', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
const hatBobble = (color: string, ball: string) => (head: Pen) => {
  head.form(color, domeOf(-0.4, -1.7));
  head.limb(light(head.look, color, 0.4), [[-1.02, -0.42], [0, -0.6], [1.02, -0.42]], [0.17, 0.17, 0.17]);
  head.ball(ball, 0, -1.5, 0.3);
};
const hatScarf = (color: string) => (head: Pen) => {
  head.form(color, (c) => {
    c.moveTo(1.02, 0.3);
    c.bezierCurveTo(1.5, -1.6, -1.5, -1.6, -1.02, 0.3);
    c.quadraticCurveTo(-0.86, -0.4, 0, -0.6);
    c.quadraticCurveTo(0.86, -0.4, 1.02, 0.3);
  });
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

// ── Light ─────────

interface Glow {
  color: string;
  /** The hot middle of a line */
  core: string;
  /** Size of the stars */
  spark: number;
  /** Strength of the lines, 0.3 to 1 */
  trail: number;
}

/** Thin pointed rays that cross in one point */
function star(pen: Pen, { color, core }: Glow, x: number, y: number, r: number, turn: number, rays = 4) {
  const points = (long: number, short: number, from: number) => Array.from({ length: rays * 2 }, (_, i) => polar(i % 2 ? short : long, from + (i * Math.PI) / rays, x, y));
  pen.poly(color, points(r * 0.68, r * 0.2, turn + Math.PI / rays), 0);
  pen.poly(core, points(r, r * 0.16, turn), 0);
}

/** The bright star at the end of a sparkler */
function flame(pen: Pen, glow: Glow, [x, y]: Dot, turn: number) {
  const r = 0.1 * glow.spark;
  pen.disc(withAlpha(glow.color, 0.2), x, y, r * 1.25);
  pen.disc(withAlpha(glow.color, 0.3), x, y, r * 0.8);
  star(pen, glow, x, y, r * 1.3, turn, 6);
  pen.disc(glow.core, x, y, r * 0.34);
  for (let i = 0; i < 7; i++) pen.disc(i % 2 ? glow.core : glow.color, ...polar(r * (1.2 + (i % 3) * 0.32), turn + i * 0.92, x, y), 0.007);
}

/** A line of light: a wide halo, a coloured band, a hot middle and small stars that cross on it */
function trail(pen: Pen, glow: Glow, points: readonly Dot[], own: readonly number[]) {
  const { color, core, spark, trail: power } = glow;
  const wide = 0.55 + power * 0.65;
  if (power > 0.55) pen.curve(withAlpha(color, (power - 0.45) * 0.9), 0.011, points.map(([x, y]): Dot => [x + 0.034, y + 0.028]));
  pen.curve(withAlpha(color, 0.12 + power * 0.14), 0.085 * wide, points);
  pen.curve(color, 0.038 * wide, points);
  pen.curve(core, 0.015 * wide, points);
  const spots = sampleLimb(points, [1], 8);
  let walked = own[0] * 0.1;
  let count = 0;
  for (let i = 1; i < spots.length; i++) {
    const [x, y] = spots[i];
    walked += Math.hypot(x - spots[i - 1][0], y - spots[i - 1][1]);
    if (walked < 0.1) continue;
    walked -= 0.1;
    const roll = own[wrap(count++, own.length)];
    star(pen, glow, x, y, (count % 3 ? 0.036 + roll * 0.022 : 0.066 + roll * 0.03) * spark, roll * 3);
    if (count % 2) pen.disc(color, x + (roll - 0.5) * 0.12, y + 0.045 + own[wrap(count + 3, own.length)] * 0.06, 0.006);
  }
}

// ── The people ─────────

const TALL = 0.44;

interface Night {
  pen: Pen;
  look: Look;
  glow: (k: number) => Glow;
  own: readonly number[];
  /** Colour of the hill, and of the light on edges */
  hill: string;
  lit: string;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  tint: (k: number, level?: number) => string;
  fur: string;
  /** Whether helpers and onlookers come along */
  crowd: boolean;
}

/** Draws something dark with a lit edge on the side of the light */
function litUp(pen: Pen, lit: string, dx: number, dy: number, draw: (pen: Pen) => void) {
  pen.ctx.save();
  pen.ctx.translate(dx, dy);
  pen.shade(lit, draw);
  pen.ctx.restore();
  draw(pen);
}

function person(night: Night, x: number, y: number, k: number, pose: Partial<Pose>, { size = 1, change, extra, from = 1 }: { size?: number; change?: Partial<Wear>; extra?: Extras; from?: number } = {}) {
  const grown = night.wear(k, change);
  const wear = size < 0.8 ? young(grown) : grown;
  litUp(night.pen, night.lit, from * 0.0065, -0.0065, (pen) => pen.at(x, y, TALL * size, (p) => drawPerson(p, wear, posed(pose), extra), 0, false, 0.02));
}

/** Somebody whose sparkler has just come to `tip` */
function artist(night: Night, tip: Dot, dir: number, k: number, { size = 1, y = 0, gap = 0.17, change, pose, own = 0 }: { size?: number; y?: number; gap?: number; change?: Partial<Wear>; pose?: Partial<Pose>; own?: number } = {}) {
  const tall = TALL * size;
  const x = tip[0] - dir * gap;
  const shoulder: Dot = [x, y - 0.73 * tall];
  const far = Math.hypot(tip[0] - shoulder[0], tip[1] - shoulder[1]);
  const reach = Math.min(0.325 * tall, Math.max(0.12 * tall, far - 0.07));
  const hand = between(shoulder, tip, reach / far);
  night.pen.line(night.tint(5, 0.55), 0.011, hand, tip);
  const local: Dot = [(hand[0] - x) / tall, (hand[1] - y) / tall];
  person(night, x, y, k, {
    neck: [-dir * 0.015, -0.78],
    hands: [[-dir * 0.13, -0.5], local],
    feet: dir > 0 ? [[-0.1, 0], [0.07, 0]] : [[0.1, 0], [-0.07, 0]],
    face: dir * 0.72,
    nod: -dir * 0.14,
    arms: [dir, dir],
    ...pose,
  }, { size, change, from: dir });
  flame(night.pen, night.glow(k), tip, own);
}

const watch = (dir: number, more: Partial<Pose> = {}): Partial<Pose> => ({ hands: [[-0.1, -0.46], [dir * 0.24, -0.8]], face: dir * 0.7, nod: -dir * 0.16, arms: [1, dir], ...more });
const clap: Partial<Pose> = { hands: [[-0.03, -0.66], [0.03, -0.68]], face: 0, mood: 'laugh', nod: 0.08 };

interface Scene {
  /** What is left behind by the sparkler, line by line */
  lines: readonly (readonly Dot[])[];
  /** Which of the lines have a second colour */
  other?: readonly number[];
  before?: (night: Night) => void;
  people: (night: Night) => void;
}

const wheel = (x: number, y: number, r: number): Dot[] => Array.from({ length: 11 }, (_, i) => polar(r, i * 0.628 + 0.5, x, y));
const spiral = (x: number, y: number, r: number, turns: number, from = 0): Dot[] => Array.from({ length: Math.ceil(turns * 8) + 1 }, (_, i) => polar(r * (1 - (i / (turns * 8)) * 0.86), from + (i * Math.PI) / 4, x, y));

const SCENES: readonly Scene[] = [
  { // A dog of light with a real dog that is not convinced
    lines: [
      [[0.33, -0.42], [0.4, -0.62], [0.35, -0.82], [0.27, -0.76], [0.27, -0.64], [0.1, -0.62], [-0.08, -0.64], [-0.14, -0.72], [-0.17, -0.9], [-0.27, -0.9], [-0.33, -0.8], [-0.47, -0.74], [-0.46, -0.65], [-0.3, -0.63], [-0.24, -0.53], [-0.25, -0.33], [-0.32, -0.28], [-0.18, -0.28], [-0.13, -0.45], [0.06, -0.44], [0.12, -0.29], [0.06, -0.26], [0.2, -0.26], [0.27, -0.45], [0.27, -0.6]],
      [[-0.17, -0.89], [-0.09, -0.8], [-0.1, -0.68], [-0.17, -0.7]],
    ],
    people: (night) => {
      artist(night, [0.33, -0.42], -1, 0, { gap: 0.15 });
      litUp(night.pen, night.lit, -0.006, -0.006, (pen) => pen.at(-0.12, 0.02, 0.2, (dog) => drawDog(dog, night.fur, night.look.ink, night.tint(4, 0.6), 'sit'), 0, true, 0.05));
      if (night.crowd) person(night, -0.36, 0.01, 1, watch(1), { size: 0.72 });
    },
  },
  { // A crown for a father who has fallen asleep
    lines: [
      [[0.17, -0.44], [0.13, -0.66]],
      [[0.13, -0.66], [0.27, -0.94]],
      [[0.27, -0.94], [0.06, -0.78]],
      [[0.06, -0.78], [-0.1, -1.02]],
      [[-0.1, -1.02], [-0.24, -0.78]],
      [[-0.24, -0.78], [-0.45, -0.9]],
      [[-0.45, -0.9], [-0.34, -0.6]],
      [[-0.34, -0.6], [-0.34, -0.47], [-0.1, -0.41], [0.17, -0.44]],
      [[-0.32, -0.55], [-0.08, -0.5], [0.14, -0.54]],
    ],
    other: [8],
    people: (night) => {
      const { pen, tint } = night;
      const wood = tint(3, 0.42);
      litUp(pen, night.lit, 0.005, -0.006, (p) => {
        p.line(wood, 0.024, [-0.31, -0.32], [0.08, 0.0]);
        p.line(wood, 0.024, [-0.24, 0.0], [0.04, -0.13]);
        p.poly(tint(1, 0.4), [[-0.31, -0.33], [-0.26, -0.35], [-0.05, -0.11], [0.1, -0.13], [0.1, -0.1], [-0.07, -0.07]], 0.008);
      });
      person(night, -0.05, 0, 0, { hip: [0, -0.27], neck: [-0.27, -0.5], hands: [[0.02, -0.4], [-0.02, -0.36]], feet: [[0.34, -0.02], [0.4, 0]], face: 0.45, nod: 0.35, mood: 'sleep', legs: [-1, -1], arms: [1, 1] }, { change: { build: 1.3, legs: 'trousers', style: 6, beard: 1, hat: undefined } });
      litUp(pen, night.lit, -0.005, -0.006, (p) => {
        p.box(tint(3, 0.46), 0.22, -0.12, 0.16, 0.02, 0.005, 0.008);
        for (const x of [0.24, 0.35]) p.line(wood, 0.016, [x, -0.1], [x + (x < 0.3 ? -0.01 : 0.01), 0]);
      });
      artist(night, [0.17, -0.44], -1, 1, { size: 0.72, y: -0.12, gap: 0.13, pose: { mood: 'laugh' } });
      if (night.crowd) person(night, 0.47, 0.01, 2, watch(-1, { hands: [[0.02, -0.7], [-0.06, -0.7]] }));
    },
  },
  { // A ship on its own small sea
    lines: [
      [[0.33, -0.44], [0.24, -0.35], [-0.2, -0.35], [-0.34, -0.5], [-0.1, -0.49], [0.16, -0.49], [0.35, -0.52]],
      [[-0.02, -0.5], [-0.02, -0.72], [-0.02, -0.98]],
      [[0.01, -0.95], [0.18, -0.78], [0.23, -0.56], [0.1, -0.57], [0.02, -0.57]],
      [[-0.05, -0.92], [-0.18, -0.78], [-0.26, -0.57], [-0.14, -0.57], [-0.06, -0.57]],
      [[-0.02, -0.98], [0.06, -1.02], [0.14, -0.96]],
      [[-0.46, -0.27], [-0.38, -0.31], [-0.3, -0.25], [-0.22, -0.3], [-0.14, -0.24], [-0.06, -0.29], [0.02, -0.24], [0.1, -0.29], [0.18, -0.25]],
    ],
    other: [2, 3, 5],
    people: (night) => {
      artist(night, [0.33, -0.44], -1, 0, { gap: 0.13 });
      person(night, -0.3, 0.02, 1, { hands: [[-0.09, -0.66], [0.12, -0.8]], face: 0.4, nod: -0.1, arms: [1, 1] }, { size: 0.76, extra: { held: [null, (hand) => hand.at(0, 0, 1, (h) => { h.line(night.tint(5, 0.6), 0.03, [0, 0.02], [0.14, -0.05]); h.disc(night.lit, 0.15, -0.055, 0.03); })] } });
      if (night.crowd) person(night, -0.05, 0.03, 2, clap, { size: 0.6 });
    },
  },
  { // A heart that did not work
    lines: [
      [[-0.02, -0.74], [-0.1, -0.93], [-0.26, -0.96], [-0.36, -0.82], [-0.27, -0.6], [-0.12, -0.45], [-0.04, -0.33], [0.06, -0.46], [0.2, -0.5], [0.13, -0.6], [0.28, -0.66], [0.38, -0.83], [0.31, -0.98], [0.22, -0.92], [0.17, -1.03], [0.09, -0.86]],
      [[0.42, -0.62], [0.48, -0.52], [0.42, -0.43]],
    ],
    other: [1],
    people: (night) => {
      const { pen, tint } = night;
      person(night, 0.27, 0.01, 0, { neck: [0.01, -0.78], hands: [[-0.1, -0.5], [0.1, -0.98]], face: -0.5, nod: 0.12, mood: 'sour', arms: [1, -1] }, { from: -1 });
      person(night, -0.22, 0.01, 1, { hands: [[-0.02, -0.68], [0.05, -0.9]], face: 0.6, mood: 'laugh', nod: 0.04, arms: [1, -1] });
      litUp(pen, night.lit, 0.004, -0.004, (p) => p.line(tint(5, 0.5), 0.011, [0.13, 0.0], [0.03, 0.02]));
      flame(pen, night.glow(2), [0.02, 0.02], 0.4);
      if (night.crowd) litUp(pen, night.lit, -0.004, -0.005, (p) => p.at(0.44, 0.03, 0.15, (cat) => drawCat(cat, night.fur, night.look.ink, 'sit'), 0, true, 0.06));
    },
  },
  { // Grandmother signs with a whale
    lines: [
      [[0.3, -0.42], [0.18, -0.36], [-0.14, -0.35], [-0.38, -0.44], [-0.46, -0.6], [-0.38, -0.76], [-0.16, -0.82], [0.06, -0.74], [0.2, -0.6], [0.32, -0.62], [0.36, -0.78], [0.28, -0.92], [0.4, -0.88], [0.45, -0.97], [0.47, -0.82], [0.42, -0.66], [0.38, -0.52], [0.3, -0.42]],
      [[-0.2, -0.86], [-0.21, -0.98], [-0.32, -1.03], [-0.38, -0.95]],
      [[-0.2, -0.86], [-0.17, -1.0], [-0.06, -1.03], [-0.02, -0.94]],
      [[-0.45, -0.56], [-0.34, -0.53], [-0.25, -0.58]],
      [[-0.32, -0.68], [-0.29, -0.7], [-0.26, -0.67]],
      [[-0.08, -0.5], [0.02, -0.4], [0.08, -0.46], [0.02, -0.55]],
    ],
    other: [1, 2],
    people: (night) => {
      const { tint } = night;
      const grey = night.look.single ? night.look.pale : lerpColor(night.look.ink, night.look.pale, 0.8);
      artist(night, [0.3, -0.42], -1, 0, { gap: 0.14, change: { style: 2, hair: grey, beard: 0, specs: tint(3, 0.7), legs: 'gown', build: 1.2, hat: undefined, child: false } });
      if (night.crowd) {
        person(night, -0.28, 0.02, 1, watch(1), { size: 0.76 });
        person(night, -0.08, 0.02, 2, clap, { size: 0.62 });
      }
    },
  },
  { // Two of them write one line together
    lines: [
      [[-0.33, -0.44], [-0.42, -0.62], [-0.38, -0.86], [-0.22, -0.92], [-0.17, -0.74], [-0.3, -0.68], [-0.27, -0.56], [-0.1, -0.52], [-0.02, -0.66], [-0.1, -0.76], [-0.13, -0.92], [0.02, -1.02], [0.16, -0.92], [0.1, -0.76], [0.02, -0.64], [0.12, -0.53], [0.28, -0.6], [0.23, -0.72], [0.17, -0.82], [0.26, -0.94], [0.4, -0.86], [0.43, -0.64], [0.34, -0.44]],
    ],
    people: (night) => {
      artist(night, [-0.33, -0.44], -1, 0, { gap: -0.13, pose: { face: 0.6, mood: 'laugh' } });
      artist(night, [0.34, -0.44], 1, 1, { gap: -0.13, pose: { face: -0.6, mood: 'laugh' } });
      if (night.crowd) person(night, 0.01, 0.02, 2, { hands: [[-0.2, -0.98], [0.2, -0.98]], face: 0, mood: 'open', nod: 0, arms: [-1, 1] }, { size: 0.68 });
    },
  },
  { // The cat jumps for a spark that is long gone
    lines: [
      [[0.34, -0.43], [0.37, -0.66], [0.31, -0.92], [0.2, -0.94], [0.14, -0.72], [0.09, -0.52], [0.02, -0.54], [-0.02, -0.72], [-0.07, -0.84], [-0.14, -0.76], [-0.18, -0.62], [-0.23, -0.6]],
    ],
    before: ({ pen, glow }) => {
      const { color } = glow(0);
      // The place where it was
      for (let i = 0; i < 12; i++) {
        const angle = (i / 12) * TAU;
        pen.line(withAlpha(color, 0.5), 0.008, polar(0.045, angle, -0.31, -0.62), polar(0.07, angle, -0.31, -0.62));
      }
    },
    people: (night) => {
      litUp(night.pen, night.lit, 0.005, -0.006, (p) => p.at(-0.4, 0.01, 0.31, (cat) => drawCat(cat, night.fur, night.look.ink, 'reach', -0.2), 0, false, 0.04));
      artist(night, [0.34, -0.43], 1, 0, { gap: 0.13, pose: { hands: [[-0.12, -0.5], [0.2, -0.92]] } });
      if (night.crowd) person(night, -0.06, 0.02, 1, watch(-1, { mood: 'laugh' }), { size: 0.72, from: -1 });
    },
  },
  { // An umbrella against no rain at all
    lines: [
      [[0.04, -0.44], [0.03, -0.6], [0.03, -0.94]],
      [[-0.41, -0.62], [-0.33, -0.83], [-0.15, -0.94], [0.03, -0.97], [0.22, -0.93], [0.38, -0.81], [0.45, -0.62], [0.36, -0.69], [0.27, -0.62], [0.16, -0.69], [0.03, -0.62], [-0.1, -0.69], [-0.21, -0.62], [-0.32, -0.69], [-0.41, -0.62]],
      [[0.03, -0.95], [-0.12, -0.82], [-0.21, -0.63]],
      [[0.03, -0.95], [0.18, -0.82], [0.27, -0.63]],
      [[0.03, -0.97], [0.03, -1.04]],
    ],
    other: [2, 3],
    people: (night) => {
      artist(night, [0.04, -0.44], 1, 0, { gap: 0.11, pose: { face: 0.2, nod: 0, mood: 'calm' } });
      person(night, 0.24, 0.02, 1, { hands: [[-0.1, -0.68], [0.12, -0.46]], face: -0.4, nod: 0.1 }, { size: 0.7, from: -1 });
      if (night.crowd) litUp(night.pen, night.lit, 0.004, -0.005, (p) => p.at(-0.28, 0.02, 0.2, (dog) => drawDog(dog, night.fur, night.look.ink, night.tint(1, 0.6), 'sit'), 0, false, 0.05));
    },
  },
  { // A snail, slow even at the speed of light
    lines: [
      [[-0.32, -0.42], [-0.42, -0.36], [-0.3, -0.31], [0.1, -0.31], [0.32, -0.34], [0.41, -0.5], [0.38, -0.68], [0.3, -0.62], [0.27, -0.46], [0.18, -0.42]],
      spiral(-0.06, -0.62, 0.3, 2.6, 1.3),
      [[0.38, -0.69], [0.36, -0.8], [0.32, -0.88]],
      [[0.41, -0.68], [0.45, -0.78], [0.47, -0.86]],
    ],
    other: [1],
    people: (night) => {
      artist(night, [-0.32, -0.42], 1, 0, { gap: 0.13 });
      if (night.crowd) person(night, 0.34, 0.02, 1, watch(-1, { hands: [[-0.2, -0.86], [0.09, -0.46]], arms: [-1, -1] }), { size: 0.76, from: -1 });
    },
  },
  { // Someone gets a pair of wings
    lines: [
      [[0.36, -0.43], [0.24, -0.3], [0.1, -0.36], [0.07, -0.5], [0.2, -0.52], [0.36, -0.58], [0.46, -0.78], [0.36, -0.95], [0.18, -0.86], [0.07, -0.6]],
      [[-0.07, -0.6], [-0.18, -0.86], [-0.36, -0.95], [-0.46, -0.78], [-0.36, -0.58], [-0.2, -0.52], [-0.07, -0.5], [-0.1, -0.36], [-0.24, -0.3], [-0.34, -0.4], [-0.3, -0.5]],
      [[0.26, -0.7], [0.34, -0.76], [0.36, -0.84], [0.28, -0.8], [0.26, -0.7]],
      [[-0.26, -0.7], [-0.34, -0.76], [-0.36, -0.84], [-0.28, -0.8], [-0.26, -0.7]],
    ],
    other: [2, 3],
    people: (night) => {
      person(night, 0, -0.16, 0, { hands: [[-0.34, -0.86], [0.34, -0.86]], feet: [[-0.09, -0.06], [0.13, -0.12]], arms: [1, -1], mood: 'laugh' }, { size: 0.78, change: { legs: 'skirt', beard: 0 } });
      night.pen.disc(withAlpha(night.look.ink, 0.35), 0, 0.0, 0.12, 0.018);
      artist(night, [0.36, -0.43], -1, 1, { gap: 0.12 });
    },
  },
  { // A bicycle that only stands
    lines: [
      wheel(-0.24, -0.52, 0.17),
      wheel(0.25, -0.52, 0.17),
      [[-0.24, -0.52], [-0.12, -0.78]],
      [[-0.12, -0.78], [0.16, -0.76]],
      [[0.16, -0.76], [0.02, -0.52]],
      [[0.02, -0.52], [-0.12, -0.78], [-0.15, -0.87]],
      [[-0.22, -0.88], [-0.15, -0.88], [-0.07, -0.87]],
      [[-0.24, -0.52], [0.02, -0.52]],
      [[0.25, -0.52], [0.14, -0.84], [0.07, -0.93], [0.2, -0.95]],
      [[0.33, -0.38], [0.4, -0.4], [0.43, -0.45]],
    ],
    other: [2, 3, 4, 5, 7, 8],
    people: (night) => {
      artist(night, [0.43, -0.45], -1, 0, { gap: 0.03, pose: { hands: [[0.12, -0.5], [-0.05, -1.02]], face: -0.6 } });
      if (night.crowd) person(night, -0.1, 0.02, 1, { hands: [[-0.17, -0.66], [0.17, -0.66]], face: 0.3, arms: [1, -1], nod: -0.1, mood: 'open' }, { size: 0.72 });
    },
  },
  { // A hare that listens
    lines: [
      [[-0.3, -0.42], [-0.22, -0.3], [0.04, -0.28], [0.28, -0.3], [0.34, -0.46], [0.25, -0.6], [0.06, -0.62], [-0.08, -0.6], [-0.04, -0.72], [0.1, -0.86], [0.16, -1.02], [0.04, -1.0], [-0.08, -0.82], [-0.14, -0.76], [-0.16, -0.92], [-0.2, -1.05], [-0.28, -0.98], [-0.24, -0.76], [-0.36, -0.68], [-0.4, -0.58], [-0.28, -0.52], [-0.2, -0.44], [-0.17, -0.31]],
      [[0.33, -0.42], [0.41, -0.46], [0.42, -0.37], [0.34, -0.36]],
      [[0.2, -0.3], [0.12, -0.4], [0.18, -0.5], [0.27, -0.47]],
      [[-0.3, -0.63], [-0.27, -0.65], [-0.25, -0.62]],
    ],
    other: [1, 2],
    people: (night) => {
      artist(night, [-0.3, -0.42], 1, 0, { gap: 0.13, size: 0.94 });
      if (night.crowd) person(night, 0.24, 0.02, 1, { hip: [0, -0.2], neck: [-0.02, -0.52], hands: [[-0.24, -0.32], [0.1, -0.02]], feet: [[-0.28, 0], [-0.22, 0.01]], face: -0.6, nod: 0.24, legs: [1, 1], arms: [-1, -1] }, { from: -1 });
    },
  },
];

// ── Trees ─────────

function drawTree(pen: Pen, color: string, trunk: string, kind: number, own: readonly number[]) {
  pen.line(trunk, 0.03, [0, 0.02], [0, -0.3]);
  if (kind < 0.5) pen.blob(color, [[0, -0.86], [0.13, -0.6], [0.17, -0.34], [0, -0.22], [-0.17, -0.34], [-0.13, -0.6]], 0);
  else for (const [x, y, r] of [[-0.15, -0.36, 0.14], [0.15, -0.38, 0.15], [0, -0.55 - own[0] * 0.08, 0.2]]) pen.disc(color, x, y, r);
}

const ACROSS = 1.12;
const DOWN = 1.16;

// scheme-mode: semantic — a night made of the darkest tones, light in the foreground colours
export const sparklerNightDrawings: PatternGenerator = {
  name: 'sparkler-night-drawings',
  displayName: 'Sparkler Night Drawings',
  description:
    'People write with sparklers in the dark, in lines of light with small crossing stars: a dog, a ship, a crown over a sleeping father, wings, a heart that did not work, and a cat jumps for a spark that is long gone.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sparkSize = getParam(options, paramDefs, 'sparkSize');
    const lightTrails = getParam(options, paramDefs, 'lightTrails');
    const artists = getParam(options, paramDefs, 'artists');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 78);
    const [slideX, slideY, firstScene, firstHue, sceneStep] = rolls(forkRand(rand), 5);
    const stride = pick([1, 5, 7, 11], sceneStep);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const parkAt = forkPlaces(rand);

    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 232);
    const base = look.night ? bg : ink;
    const sky = lerpColor(base, blue, look.single ? 0.05 : 0.14);
    const haze = lerpColor(base, blue, look.single ? 0.2 : 0.34);
    const lines = (look.single ? [look.brights[0], pale, look.brights[2]] : look.brights).map((color) => toned(look, color, look.single ? 0.72 : 0.66));
    const cloths = look.single ? [0.2, 0.32, 0.44].map((by) => lerpColor(ink, pale, by)) : look.brights.map((color) => lerpColor(toned(look, color, 0.4), sky, 0.18));
    const lit = lerpColor(pale, near(look, 45, 0.85), look.single ? 0 : 0.4);
    const furs = [lerpColor(ink, pale, 0.62), lerpColor(near(look, 28, 0.56), sky, 0.15), lerpColor(ink, pale, 0.4), lerpColor(pale, sky, 0.12)];
    const people: Look = { ...look, skins: look.skins.map((skin) => lerpColor(skin, sky, 0.2)) };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * ACROSS, 0.36 + (slideY - 0.5) * 0.4];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / DOWN); row <= Math.ceil((halfY - offY + 0.1) / DOWN); row++) {
      const ground = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5 + (cellAt(row, 999)() - 0.5) * 0.3;
      const rise = (x: number) => ground + Math.sin(x * 1.25 + row * 2.1) * 0.035;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      const hill = (lift: number, color: string, edge?: string) => pen.form(color, (c) => {
        c.moveTo(-halfX - 0.2, ground + DOWN + 0.4);
        for (let x = -halfX - 0.2; x < halfX + 0.3; x += 0.12) c.lineTo(x, rise(x) + lift);
        c.lineTo(halfX + 0.3, ground + DOWN + 0.4);
        c.closePath();
      }, edge ? 0.012 : 0, edge);
      // Far trees, then the hill
      for (let i = from * 3; i <= to * 3; i++) {
        const own = rolls(parkAt(row, i), 4);
        if (own[0] < 0.42) continue;
        const x = shift + (i + own[1] - 0.5) * (ACROSS / 3);
        pen.at(x, rise(x) - 0.03, 0.42 + own[2] * 0.3, (tree) => drawTree(tree, haze, haze, own[3], own));
      }
      hill(-0.035, lerpColor(haze, sky, 0.35));
      const near2 = lerpColor(lerpColor(sky, near(look, 140, 0.35), look.single ? 0.18 : 0.3), ink, 0.1);
      hill(0, near2);
      hill(0.2, lerpColor(near2, sky, 0.45));
      hill(0.42, sky);
      // Grass that catches a little light
      for (let i = from * 5; i <= to * 5; i++) {
        const own = rolls(parkAt(row, i, 1), 3);
        const x = shift + (i + own[0]) * (ACROSS / 5);
        const y = rise(x) + 0.07 + own[1] * 0.13;
        for (const s of [-1, 0, 1]) pen.line(haze, 0.009, [x + s * 0.016, y], [x + s * 0.034, y - 0.045 + Math.abs(s) * 0.012]);
      }
      // Far stars
      for (let i = from * 4; i <= to * 4; i++) {
        const own = rolls(parkAt(row, i, 2), 4);
        const [x, y] = [shift + (i + own[0]) * (ACROSS / 4), ground - 0.62 - own[1] * 0.5];
        pen.disc(lerpColor(sky, pale, 0.5), x, y, 0.004 + own[2] * 0.005);
      }

      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        const own = rolls(cellAt(row, col), 12);
        const serial = col + row * 5;
        const scene = SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const hue = serial + Math.floor(firstHue * 7);
        const glow = (k: number): Glow => ({ color: lines[wrap(hue + k, lines.length)], core: pale, spark: sparkSize, trail: lightTrails });
        const mirror = own[10] < 0.5;
        pen.at(x, rise(x) + 0.05, 1, (spot) => {
          const night: Night = {
            pen: spot,
            look,
            glow,
            own,
            hill: near2,
            lit,
            tint: (k, level = 0.4) => toned(look, look.brights[wrap(hue + k, look.brights.length)], level),
            wear: (k, change) => {
              const wear = wearOf(people, crowdAt(row, col, k), near2, cloths);
              const warm = own[wrap(k + 4, 9)];
              if (warm < 0.3) wear.hat = hatBobble(cloths[wrap(hue + k + 1, cloths.length)], cloths[wrap(hue + k + 2, cloths.length)]);
              else if (warm < 0.45) wear.hat = hatScarf(cloths[wrap(hue + k + 1, cloths.length)]);
              wear.sleeve = 0.95;
              return { ...wear, ...change };
            },
            fur: pick(furs, own[9]),
            crowd: own[11] < artists,
          };
          // The hill in front of a drawing takes a little of its light
          for (const [r, a] of [[0.46, 0.1], [0.3, 0.12]]) spot.disc(withAlpha(glow(0).color, a), 0, 0.03, r, r * 0.13);
          scene.lines.forEach((line, i) => trail(spot, glow(scene.other?.includes(i) ? 1 : 0), line, own));
          scene.before?.(night);
          scene.people(night);
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
