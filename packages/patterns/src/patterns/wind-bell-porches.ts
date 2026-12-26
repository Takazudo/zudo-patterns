import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bellSize', label: 'Bell Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'breeze', label: 'Breeze', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'porch', label: 'Porch', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── The glass bells: a radius of one, hung up at the top ─────────

interface Glaze {
  pen: Pen;
  /** The colours the picture is painted with, and the paint for its lines */
  paint: readonly string[];
  line: string;
  white: string;
}

const flower = ({ pen, white }: Glaze, x: number, y: number, r: number, color: string) => {
  pen.disc(color, x, y, r);
  pen.poly(white, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.3 : r * 0.92, (i / 10) * TAU - 0.4, x, y)), 0);
  pen.disc(white, x, y, r * 0.42);
};

const fish = ({ pen, line, white }: Glaze, x: number, y: number, size: number, color: string, turn = 0, mirror = false) => pen.at(x, y, size, (p) => {
  p.blob(color, [[-0.34, 0], [-0.72, -0.36], [-0.62, -0.02], [-0.74, 0.34]], 0);
  p.blob(color, [[0.52, 0], [0.24, -0.28], [-0.18, -0.24], [-0.44, 0], [-0.18, 0.24], [0.24, 0.26]], 0);
  p.facet(color, [0.14, -0.22], [-0.16, -0.46], [-0.2, -0.16]);
  p.facet(color, [0.06, 0.2], [-0.14, 0.44], [-0.16, 0.16]);
  p.disc(white, 0.0, 0.02, 0.13, 0.17);
  p.disc(line, 0.34, -0.05, 0.05);
}, turn, mirror);

const PICTURES: readonly ((glaze: Glaze) => void)[] = [
  // Goldfish
  (glaze) => {
    fish(glaze, 0.16, -0.18, 0.72, glaze.paint[0], -0.2);
    fish(glaze, -0.3, 0.36, 0.5, glaze.paint[1], 0.15, true);
    glaze.pen.curve(glaze.paint[2], 0.06, [[0.3, 0.72], [0.42, 0.44], [0.34, 0.2]]);
  },
  // Waves
  ({ pen, paint, white }) => {
    pen.disc(paint[1], 0.34, -0.42, 0.24);
    for (const [y, color] of [[0.02, paint[2]], [0.28, paint[0]], [0.54, paint[2]]] as const) pen.form(color, (c) => {
      c.moveTo(-1.1, 1);
      c.lineTo(-1.1, y);
      for (let i = 0; i < 4; i++) {
        const x = -1.1 + i * 0.56 + (y > 0.2 && y < 0.4 ? 0.28 : 0);
        c.quadraticCurveTo(x + 0.2, y - 0.36, x + 0.42, y - 0.16);
        c.quadraticCurveTo(x + 0.3, y - 0.12, x + 0.56, y);
      }
      c.lineTo(1.1, 1);
    }, 0);
    for (const x of [-0.5, 0.06, 0.6]) pen.arc(white, 0.05, x, 0.42, 0.2, Math.PI * 1.1, Math.PI * 1.8);
  },
  // Fireworks
  ({ pen, paint, white }) => {
    for (const [x, y, r, color] of [[-0.14, -0.14, 0.62, paint[0]], [0.44, 0.34, 0.36, paint[1]]] as const) {
      for (let i = 0; i < 12; i++) {
        pen.line(color, 0.07 * r + 0.02, polar(r * 0.34, (i / 12) * TAU, x, y), polar(r * 0.78, (i / 12) * TAU, x, y));
        pen.disc(i % 2 ? white : color, ...polar(r * 0.98, (i / 12) * TAU, x, y), 0.075 * r + 0.015);
      }
      pen.disc(white, x, y, r * 0.14);
    }
  },
  // Morning glories
  (glaze) => {
    const { pen, paint } = glaze;
    pen.curve(paint[2], 0.055, [[-0.8, 0.5], [-0.3, 0.2], [0.1, 0.42], [0.5, 0.05], [0.7, -0.4]]);
    for (const [x, y, t] of [[-0.62, 0.1, 0.4], [0.62, 0.4, 2], [0.2, -0.62, -0.4]]) pen.at(x, y, 0.3, (p) => p.blob(paint[2], [[0, 0.8], [-0.7, 0.1], [-0.5, -0.5], [0, -0.2], [0.5, -0.5], [0.7, 0.1]], 0), t);
    flower(glaze, -0.2, -0.16, 0.4, paint[0]);
    flower(glaze, 0.4, 0.02, 0.3, paint[1]);
    flower(glaze, 0, 0.5, 0.24, paint[0]);
  },
  // Melon
  ({ pen, paint, line, white }) => {
    for (const [x, y, size, turn] of [[-0.12, 0.02, 0.8, 0.3], [0.42, -0.42, 0.44, -0.5]]) pen.at(x, y, size, (p) => {
      const half = (color: string, r: number) => p.form(color, (c) => c.arc(0, -0.2, r, 0, Math.PI), 0);
      half(paint[2], 0.82);
      half(white, 0.7);
      half(paint[0], 0.61);
      for (const [sx, sy] of [[-0.34, 0], [0, 0.18], [0.32, 0], [-0.12, -0.06], [0.14, -0.02]]) p.disc(line, sx, sy, 0.04, 0.06);
    }, turn);
  },
  // A boat on its way home
  ({ pen, paint, white }) => {
    pen.facet(white, [-0.04, -0.62], [-0.04, 0.12], [-0.5, 0.12]);
    pen.facet(paint[0], [0.04, -0.52], [0.04, 0.12], [0.42, 0.12]);
    pen.facet(paint[1], [-0.56, 0.2], [0.56, 0.2], [0.36, 0.46], [-0.36, 0.46]);
    for (const y of [0.52, 0.7]) pen.curve(paint[2], 0.08, [[-0.9, y], [-0.6, y - 0.08], [-0.3, y], [0, y - 0.08], [0.3, y], [0.6, y - 0.08], [0.9, y]]);
  },
  // Dragonflies
  ({ pen, paint, white }) => {
    for (const [x, y, size, turn, color] of [[-0.1, -0.08, 0.95, 0.5, paint[0]], [0.42, 0.46, 0.55, -0.6, paint[1]]] as const) pen.at(x, y, size, (p) => {
      for (const s of [-1, 1]) for (const [a, l] of [[-0.12, 0.62], [0.3, 0.54]]) p.disc(white, ...polar(l * 0.55, s > 0 ? a : Math.PI - a, 0, -0.18), l * 0.52, 0.1, s > 0 ? a : -a);
      p.limb(color, [[0, -0.26], [0, 0.1], [0, 0.62]], [0.1, 0.06, 0.035], 0);
      p.disc(color, 0, -0.36, 0.12);
    }, turn);
  },
  // An octopus
  ({ pen, paint, line, white }) => {
    for (const [x, b] of [[-0.45, -0.3], [-0.2, -0.1], [0.1, 0.1], [0.36, 0.3]]) pen.limb(paint[0], [[x * 0.6, 0.02], [x, 0.32], [x + b, 0.56], [x + b * 1.6, 0.44]], [0.14, 0.11, 0.08, 0.05], 0);
    pen.disc(paint[0], 0, -0.2, 0.44, 0.4);
    for (const x of [-0.16, 0.16]) pen.disc(line, x, -0.12, 0.06);
    pen.arc(line, 0.04, 0, -0.02, 0.09, 0.3, Math.PI - 0.3);
    for (const [x, y, r] of [[0.62, -0.32, 0.08], [0.52, -0.56, 0.055], [-0.6, -0.4, 0.07]]) pen.arc(white, 0.035, x, y, r, 0, TAU);
  },
  // Swallows
  ({ pen, paint, white, line }) => {
    pen.disc(white, 0.3, 0.42, 0.3, 0.14);
    pen.disc(white, 0.02, 0.48, 0.34, 0.16);
    for (const [x, y, size, turn] of [[-0.12, -0.2, 0.9, -0.3], [0.44, 0.02, 0.5, 0.2]]) pen.at(x, y, size, (p) => {
      p.blob(paint[2], [[0.04, -0.06], [-0.16, -0.58], [-0.36, -0.62], [-0.22, -0.02]], 0);
      p.blob(paint[2], [[-0.02, 0.06], [-0.1, 0.5], [-0.32, 0.56], [-0.28, 0]], 0);
      p.blob(paint[2], [[0.5, 0], [0.3, -0.13], [-0.2, -0.1], [-0.72, -0.24], [-0.46, 0], [-0.72, 0.22], [-0.2, 0.1], [0.3, 0.12]], 0);
      p.disc(paint[0], 0.34, 0.03, 0.1, 0.07);
      p.disc(line, 0.38, -0.05, 0.026);
    }, turn);
  },
  // Cherries
  ({ pen, paint, white }) => {
    for (const [x, y] of [[-0.3, 0.3], [0.26, 0.38]]) {
      pen.curve(paint[2], 0.06, [[0.1, -0.6], [mix(0.1, x, 0.6), -0.2], [x, y - 0.2]]);
      pen.disc(paint[0], x, y, 0.27);
      pen.disc(white, x - 0.09, y - 0.09, 0.065);
    }
    pen.blob(paint[2], [[0.1, -0.6], [0.4, -0.66], [0.66, -0.44], [0.36, -0.36]], 0);
  },
];

const dome = (c: Ctx) => {
  c.arc(0, 0, 1, Math.PI * 0.72, Math.PI * 2.28);
  c.quadraticCurveTo(0, 0.86, Math.cos(Math.PI * 0.72), Math.sin(Math.PI * 0.72));
  c.closePath();
};

function drawBell(pen: Pen, glass: string, picture: number, glaze: Omit<Glaze, 'pen'>) {
  const { look } = pen;
  pen.form(withAlpha(glass, 0.62), dome, 0);
  pen.clip(dome, () => {
    PICTURES[picture]({ ...glaze, pen });
    pen.disc(withAlpha(look.pale, 0.3), 0, 0.72, 0.8, 0.16);
  });
  pen.stroke(look.ink, 0.05, dome);
  pen.arc(look.pale, 0.09, 0, 0, 0.8, Math.PI * 1.08, Math.PI * 1.38);
  pen.disc(look.pale, ...polar(0.8, Math.PI * 1.48), 0.05);
  pen.ball(glass, 0, -1.04, 0.13, 0.1, 0, 0.05);
}

/** A strip of paper in the wind. `away` is 0 when it hangs and 1 when it flies. */
function drawStrip(pen: Pen, colors: readonly string[], kind: number, away: number, wave: number) {
  const steps = 9;
  const long = 0.33;
  const wide = 0.046;
  const middle: [number, number, number][] = [];
  let [x, y] = [0, 0];
  for (let i = 0; i <= steps; i++) {
    const turn = Math.PI / 2 - away * (1.25 + Math.sin(i * 0.8 + wave * TAU) * 0.42);
    middle.push([x, y, turn]);
    x += (Math.cos(turn) * long) / steps;
    y += (Math.sin(turn) * long) / steps;
  }
  const edge = (i: number, side: number): Dot => polar(wide * side, middle[i][2] + Math.PI / 2, middle[i][0], middle[i][1]);
  const outline = (c: Ctx) => {
    for (let i = 0; i <= steps; i++) c.lineTo(...edge(i, 1));
    for (let i = steps; i >= 0; i--) c.lineTo(...edge(i, -1));
    c.closePath();
  };
  pen.form(colors[0], outline, 0.009, pen.look.ink);
  if (pen.pixel < 60) return;
  for (let i = 0; i < steps; i++) {
    if (kind === 0 && i % 3 !== 2) pen.facet(colors[1], edge(i, 0.9), edge(i + 1, 0.9), edge(i + 1, -0.9), edge(i, -0.9));
    if (kind === 1 && i > 0) pen.disc(colors[1], ...edge(i, i % 2 ? 0.45 : -0.45), 0.012);
    if (kind === 2) pen.facet(colors[1], edge(i, i % 2 ? 0.9 : 0), edge(i + 1, i % 2 ? 0.9 : 0), edge(i + 1, i % 2 ? 0 : -0.9), edge(i, i % 2 ? 0 : -0.9));
    if (kind === 3 && i % 2 === 0 && i < steps - 1) pen.facet(colors[1], edge(i, 0), edge(i + 1, 0.75), edge(i + 2, 0), edge(i + 1, -0.75));
  }
}

// ── The summer behind it ─────────

/** Screen tone: dots on a slanting grid, inside an outline */
function drawTone(pen: Pen, color: string, trace: (ctx: Ctx) => void, [x, y, w, h]: readonly [number, number, number, number], size = 0.3) {
  const gap = Math.max(0.03, 4.4 / pen.pixel);
  pen.clip(trace, () => pen.form(color, (c) => {
    for (let row = 0; row * gap * 0.5 < h; row++) for (let col = 0; col * gap < w; col++) {
      const [px, py] = [x + (col + (row % 2) / 2) * gap, y + row * gap * 0.5];
      c.moveTo(px + gap * size, py);
      c.arc(px, py, gap * size, 0, TAU);
    }
  }, 0));
}

/** A tower of cloud, one unit high, its foot at the origin */
function drawTower(pen: Pen, color: string, tone: string, line: string, own: readonly number[]) {
  const heaps: [number, number, number][] = [[-0.34, -0.12, 0.2], [0.34, -0.1, 0.19], [-0.2, -0.36, 0.22], [0.2, -0.34, 0.23 + own[0] * 0.04], [-0.12, -0.62, 0.19 + own[1] * 0.04], [0.12, -0.66, 0.17], [own[2] * 0.16 - 0.08, -0.84, 0.15]];
  const trace = (c: Ctx) => {
    for (const [x, y, r] of heaps) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
    c.rect(-0.34, -0.32, 0.68, 0.36);
  };
  pen.stroke(line, 0.02, (c) => {
    for (const [x, y, r] of heaps) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  });
  pen.form(color, trace, 0);
  drawTone(pen, tone, (c) => {
    for (const [x, y, r] of heaps) {
      c.moveTo(x + r * 1.08, y + r * 0.2);
      c.arc(x + r * 0.3, y + r * 0.3, r * 0.78, 0, TAU);
    }
  }, [-0.3, -0.92, 0.86, 0.95]);
  for (const [x, y, r] of heaps.slice(2)) pen.arc(line, 0.014, x, y, r * 0.98, Math.PI * 1.2, Math.PI * 1.62);
}

function drawStorm(pen: Pen, color: string, tone: string, flash: string, rain: string) {
  const trace = (c: Ctx) => traceSmooth(c, [[-0.62, -0.42], [-0.56, -0.66], [-0.3, -0.72], [-0.12, -0.92], [0.18, -0.88], [0.32, -0.7], [0.58, -0.66], [0.62, -0.42], [0.3, -0.36], [-0.3, -0.36]]);
  for (let i = 0; i < 9; i++) pen.line(rain, 0.012, [-0.42 + i * 0.105, -0.36], [-0.5 + i * 0.105, -0.06 - (i % 3) * 0.06]);
  pen.form(color, trace, 0.012);
  drawTone(pen, tone, trace, [-0.62, -0.62, 1.26, 0.3]);
  pen.poly(flash, [[0.06, -0.42], [-0.08, -0.2], [0.01, -0.2], [-0.07, 0], [0.14, -0.27], [0.05, -0.27], [0.16, -0.42]], 0.012);
}

function drawSunflower(pen: Pen, high: number, petal: string, heart: string, leaf: string, turn: number) {
  pen.limb(leaf, [[0, 0], [0.02, -high * 0.5], [0, -high]], [0.014, 0.013, 0.012], 0.008);
  for (const [s, y] of [[1, 0.28], [-1, 0.45], [1, 0.64]]) pen.blob(leaf, [[0.01, -high * y], [s * 0.07, -high * y - 0.07], [s * 0.18, -high * y - 0.04], [s * 0.1, -high * y + 0.03]], 0.008);
  pen.at(0, -high, 0.135, (p) => {
    for (let i = 0; i < 14; i++) p.at(0, 0, 1, (q) => q.blob(petal, [[0.4, -0.13], [0.8, -0.13], [1.02, 0], [0.8, 0.13], [0.4, 0.13]], 0.05), (i / 14) * TAU);
    p.ball(heart, 0, 0, 0.52, 0.52, 0, 0.05);
    if (p.pixel > 24) for (const [r, n] of [[0.16, 5], [0.36, 10]]) for (let i = 0; i < n; i++) p.disc(petal, ...polar(r, (i / n) * TAU), 0.045);
  }, turn);
}

/** A blind of reed, one wide, hung up at the origin */
function drawBlind(pen: Pen, reed: string, thread: string, wide: number, long: number) {
  pen.box(reed, 0, 0, wide, long, 0, 0.01);
  const gap = Math.max(0.026, 3 / pen.pixel);
  for (let y = gap; y < long; y += gap) pen.line(deep(pen.look, reed, 0.24), 0.006, [0.004, y], [wide - 0.004, y]);
  for (const x of [0.16, 0.5, 0.84]) pen.line(thread, 0.012, [wide * x, 0], [wide * x, long]);
  pen.box(deep(pen.look, reed, 0.3), -0.012, long - 0.014, wide + 0.024, 0.034, 0.015, 0.009);
}

// ── On the porch: its boards lie at y = 0 ─────────

interface Scene {
  pen: Pen;
  look: Look;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  tint: (k: number, level: number) => string;
  busy: (k: number) => boolean;
  wood: string;
  fur: string;
  leaf: string;
  grey: string;
}

const HIGH = 0.56;

function person({ pen, wear }: Scene, x: number, y: number, k: number, pose: Partial<Pose>, { size = 1, change, extra, mirror = false, turn = 0 }: { size?: number; change?: Partial<Wear>; extra?: Extras; mirror?: boolean; turn?: number } = {}) {
  const grown = wear(k, change);
  pen.at(x, y, HIGH * size, (p) => drawPerson(p, size < 0.8 ? young(grown) : grown, posed(pose), extra), turn, mirror);
}

/** On the edge of the boards, legs over the garden */
const EDGE: Partial<Pose> = { hip: [0, -0.08], neck: [0, -0.4], hands: [[-0.13, -0.07], [0.13, -0.07]], feet: [[-0.07, 0.29], [0.08, 0.31]], face: 0 };
const SITTING: Partial<Pose> = { hip: [0, -0.09], neck: [0.02, -0.42], hands: [[0.2, -0.24], [0.26, -0.18]], feet: [[0.22, -0.03], [0.28, -0.01]], face: 0.8, legs: [-1, -1] };
const BELLY: Partial<Pose> = { hip: [-0.36, -0.09], neck: [-0.02, -0.24], hands: [[0.12, -0.25], [0.09, -0.24]], feet: [[-0.62, -0.4], [-0.72, -0.3]], arms: [-1, -1], legs: [1, 1], face: 0.9, nod: -0.85 };

const fan = (color: string, mark: string, stick: string) => (h: Pen) => {
  h.line(stick, 0.03, [0, 0.04], [0, -0.12]);
  h.ball(color, 0, -0.26, 0.17, 0.155);
  h.arc(mark, 0.025, 0, -0.17, 0.12, Math.PI * 1.2, Math.PI * 1.8);
  h.arc(mark, 0.025, 0, -0.1, 0.12, Math.PI * 1.25, Math.PI * 1.75);
};

const melon = (red: string, green: string, white: string, seed: string) => (h: Pen) => {
  h.form(green, (c) => c.arc(0, -0.06, 0.17, 0, Math.PI));
  h.form(white, (c) => c.arc(0, -0.06, 0.145, 0, Math.PI), 0);
  h.form(red, (c) => c.arc(0, -0.06, 0.125, 0, Math.PI), 0);
  for (const x of [-0.06, 0, 0.06]) h.disc(seed, x, -0.01, 0.01, 0.015);
};

/** The pig that keeps the gnats away */
function drawPig(pen: Pen, clay: string, smoke: string) {
  const { look } = pen;
  for (const x of [-0.08, 0.07]) pen.box(clay, x - 0.016, -0.035, 0.034, 0.035, 0.008, 0.008);
  pen.ball(clay, 0, -0.1, 0.13, 0.085, 0, 0.009);
  pen.facet(deep(look, clay, 0.2), [0.05, -0.17], [0.1, -0.2], [0.1, -0.14]);
  pen.ball(deep(look, clay, 0.55), 0.115, -0.1, 0.034, 0.05, 0, 0.009);
  pen.disc(look.ink, 0.055, -0.12, 0.009);
  pen.curve(smoke, 0.013, [[0.13, -0.14], [0.17, -0.22], [0.12, -0.3], [0.17, -0.38], [0.14, -0.45]]);
}

const ACTS: readonly ((scene: Scene) => void)[] = [
  // Melon ice
  (scene) => {
    const { pen, look, tint, leaf } = scene;
    person(scene, -0.14, 0, 0, { ...EDGE, hands: [[-0.06, -0.24], [0.13, -0.3]], arms: [1, -1], mood: 'laugh' }, { size: 0.86, extra: { held: [(h) => {
      h.ball(light(look, leaf, 0.35), 0.03, -0.1, 0.11, 0.1);
      h.form(withAlpha(look.pale, 0.85), (c) => {
        c.moveTo(-0.11, -0.09);
        c.quadraticCurveTo(0.03, 0.08, 0.17, -0.09);
        c.closePath();
      }, 0.014, look.ink);
    }, (h) => h.line(tint(2, 0.4), 0.018, [-0.05, 0.02], [0.03, -0.07])] } });
    if (scene.busy(0)) person(scene, 0.3, 0, 1, { ...EDGE, face: -0.5, mood: 'open', hands: [[-0.14, -0.06], [0.08, -0.26]] }, { size: 0.72, extra: { held: [null, melon(tint(0, 0.52), leaf, look.pale, look.ink)] } });
  },
  // Asleep with the fan
  (scene) => {
    const { pen, tint, grey, wood, look } = scene;
    pen.box(tint(1, 0.6), -0.52, -0.09, 0.2, 0.085, 0.04, 0.01);
    person(scene, 0.12, -0.06, 0, { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.14, -0.62], [0.13, -0.6]], feet: [[0.16, -0.2], [0, -0.02]], arms: [-1, -1], legs: [-1, -1], face: 0.85, mood: 'sleep', nod: 0.12 }, { turn: -Math.PI / 2, change: { hair: grey, style: 6, beard: 2, legs: 'trousers' }, extra: { held: [null, (h) => h.at(0, 0, 1, fan(tint(0, 0.55), look.pale, wood), 1.3)] } });
    if (scene.busy(0)) pen.at(0.4, 0, 1, (p) => drawPig(p, light(look, tint(2, 0.6), 0.4), look.pale));
  },
  // The cat does not let that hang there
  (scene) => {
    const { pen, look, fur, wood } = scene;
    pen.box(wood, -0.16, -0.16, 0.32, 0.035, 0.01, 0.009);
    for (const x of [-0.13, 0.11]) pen.box(wood, x, -0.13, 0.025, 0.13, 0, 0.009);
    pen.at(0, -0.155, 0.36, (p) => drawCat(p, fur, look.ink, 'reach', -0.25), 0, false, 0.032);
    if (scene.busy(0)) person(scene, 0.38, 0, 1, { ...SITTING, mood: 'laugh', hands: [[0.12, -0.3], [0.17, -0.27]] }, { mirror: true, size: 0.9, change: { cloth: 2 } });
  },
  // Feet in the tub
  (scene) => {
    const { pen, look, tint, wood } = scene;
    person(scene, 0, 0, 0, { ...EDGE, feet: [[-0.06, 0.25], [0.07, 0.25]], hands: [[-0.14, -0.07], [0.19, -0.42]], arms: [1, -1], mood: 'shut' }, { change: { legs: 'shorts', beard: 0 }, extra: { held: [null, fan(tint(2, 0.6), look.pale, wood)] } });
    pen.ball(near(look, 200, 0.68), 0, 0.12, 0.155, 0.035, 0, 0.009);
    pen.form(light(look, wood, 0.25), (c) => {
      c.moveTo(-0.155, 0.12);
      c.quadraticCurveTo(0, 0.17, 0.155, 0.12);
      c.lineTo(0.135, 0.205);
      c.quadraticCurveTo(0, 0.235, -0.135, 0.205);
      c.closePath();
    }, 0.009);
    if (scene.busy(0)) {
      pen.ball(look.pale, 0.36, -0.01, 0.15, 0.03, 0, 0.009);
      for (const [x, t] of [[0.29, -0.15], [0.42, 0.12]]) pen.at(x, -0.09, 0.62, melon(tint(0, 0.52), scene.leaf, look.pale, look.ink), t, false, 0.016);
    }
  },
  // A song for the electric fan
  (scene) => {
    const { pen, look, tint } = scene;
    person(scene, -0.22, 0, 0, { ...SITTING, neck: [0.08, -0.41], hands: [[0.08, -0.1], [0.12, -0.08]], mood: 'open' }, { size: 0.92, change: { style: 3 } });
    const shell = tint(1, 0.55);
    pen.box(shell, 0.17, -0.035, 0.2, 0.035, 0.012, 0.009);
    pen.line(shell, 0.028, [0.27, -0.03], [0.27, -0.16]);
    pen.ball(withAlpha(look.pale, 0.7), 0.25, -0.29, 0.1, 0.145, 0, 0.012);
    for (const t of [0.4, 2.5, 4.6]) pen.at(0.25, -0.29, 1, (p) => p.disc(shell, 0.028, 0, 0.055, 0.032), t);
    for (const r of [0.45, 0.75]) pen.stroke(look.ink, 0.006, (c) => c.ellipse(0.25, -0.29, 0.1 * r, 0.145 * r, 0, 0, TAU));
    pen.ball(shell, 0.25, -0.29, 0.02, 0.026, 0, 0.008);
    for (const y of [-0.36, -0.29, -0.22]) pen.curve(look.pale, 0.011, [[0.12, y], [0.07, y - 0.012], [0.02, y + 0.008]]);
  },
  // One more has to go up
  (scene) => {
    const { pen, wood } = scene;
    pen.box(wood, -0.17, -0.2, 0.34, 0.035, 0.01, 0.009);
    for (const x of [-0.14, 0.11]) pen.box(wood, x, -0.17, 0.03, 0.17, 0, 0.009);
    person(scene, 0, -0.2, 0, { hands: [[-0.06, -1.08], [0.12, -1.06]], face: 0.4, nod: -0.25, arms: [1, 1], feet: [[-0.07, 0], [0.09, -0.04]] }, { size: 0.94, change: { legs: 'trousers' } });
    if (scene.busy(0)) person(scene, 0.34, 0, 1, { hands: [[-0.16, -0.66], [0.16, -0.66]], face: -0.7, nod: 0.15, mood: 'open' }, { size: 0.7 });
  },
  // A book, and nothing else to do
  (scene) => {
    const { pen, look, tint } = scene;
    person(scene, 0.02, 0, 0, { ...BELLY, mood: 'calm' }, { size: 0.84 });
    pen.poly(look.pale, [[0.1, -0.015], [0.17, -0.055], [0.25, -0.02], [0.33, -0.055], [0.4, -0.015], [0.25, 0.015]], 0.009);
    pen.line(look.ink, 0.007, [0.25, -0.02], [0.25, 0.012]);
    if (scene.busy(0)) pen.at(-0.42, 0, 1, (p) => drawPig(p, light(look, tint(1, 0.6), 0.4), look.pale), 0, true);
  },
  // Something is on its way
  (scene) => {
    const { tint } = scene;
    person(scene, -0.1, 0, 0, { hands: [[-0.1, -0.46], [0.3, -0.76]], face: 0.8, nod: -0.1, mood: 'open', arms: [-1, -1] }, { change: { legs: 'gown', beard: 0, cloth: 2, low: tint(1, 0.5) } });
    if (scene.busy(0)) person(scene, 0.2, 0, 1, { hands: [[-0.14, -0.56], [0.12, -0.72]], face: 0.7, nod: -0.2 }, { size: 0.7 });
  },
];

const ROOF = -1.38;
const UNDER = 0.27;
const DOWN = UNDER - ROOF;
const CELL = 0.98;
const APART = 0.42;

// scheme-mode: semantic — sky and wood from the palette, the pictures on the glass from its strong colours
export const windBellPorches: PatternGenerator = {
  name: 'wind-bell-porches',
  displayName: 'Wind Bell Porches',
  description:
    'Glass wind bells painted with goldfish, waves and fireworks swing under porch roofs on a summer afternoon, their paper strips flying. A girl eats melon ice, a grandfather sleeps with his fan, a cat bats at a bell, and a storm is on its way.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bellSize = getParam(options, paramDefs, 'bellSize');
    const breeze = getParam(options, paramDefs, 'breeze');
    const porch = getParam(options, paramDefs, 'porch');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 92);
    const [slideX, slideY, side, first, step, picture, stormy] = rolls(forkRand(rand), 7);
    const stride = pick([1, 3, 5, 7], step);
    const cellAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const bellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    const blue = single ? brights[0] : nearestHue(brights, 205);
    const sky = night ? lerpColor(toned(look, blue, 0.26), bg, 0.3) : lerpColor(toned(look, blue, 0.74), pale, single ? 0.35 : 0.2);
    const cloud = night ? lerpColor(sky, pale, 0.62) : lerpColor(pale, sky, 0.05);
    const tone = night ? lerpColor(cloud, sky, 0.5) : lerpColor(sky, cloud, 0.12);
    const outline = night ? lerpColor(sky, ink, 0.5) : deep(look, sky, 0.6);
    const brown = single ? toned(look, brights[0], 0.42) : near(look, 26, 0.42);
    const wood = night ? toned(look, brown, 0.4) : brown;
    const board = lerpColor(wood, pale, night ? 0.24 : 0.42);
    const roof = night ? toned(look, blue, 0.16) : toned(look, blue, 0.24);
    const leaf = single ? toned(look, brights[0], 0.44) : near(look, 130, 0.42);
    const reed = lerpColor(near(look, 56, 0.66), pale, 0.25);
    const yellow = near(look, 46, 0.72);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(side < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * CELL, 0.52 + (slideY - 0.5) * 0.4];
    const [top, bottom] = [Math.floor((-halfY - offY - UNDER) / DOWN), Math.ceil((halfY - offY - ROOF) / DOWN)];

    for (let row = top; row <= bottom; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row * 0.37, 1) * CELL;
      const [from, to] = [Math.floor((-halfX - shift) / CELL) - 1, Math.ceil((halfX - shift) / CELL) + 1];
      const each = (draw: (cell: Pen, col: number) => void) => {
        for (let col = from; col <= to; col++) pen.at(shift + col * CELL, y, 1, (cell) => draw(cell, col));
      };
      const isStorm = (col: number) => wrap(col + row * 3 + Math.floor(stormy * 6), 6) === 0;
      pen.flat(sky, -halfX - 0.1, y + ROOF, halfX * 2 + 0.2, DOWN);
      each((cell, col) => {
        const own = rolls(skyAt(row, col), 9);
        if (isStorm(col)) return;
        cell.at((own[3] - 0.5) * 0.4, -0.02, 0.78 + own[4] * 0.34, (p) => drawTower(p, cloud, tone, outline, own));
      });
      each((cell, col) => {
        if (isStorm(col)) cell.at(0.05, -0.18, 1.12, (p) => drawStorm(p, night ? lerpColor(sky, ink, 0.35) : toned(look, blue, 0.42), night ? lerpColor(sky, ink, 0.8) : toned(look, blue, 0.26), yellow, night ? lerpColor(sky, pale, 0.5) : toned(look, blue, 0.5)));
      });
      // The garden, and a blind here and there
      each((cell, col) => {
        const own = rolls(skyAt(row, col, 1), 9);
        for (let i = 0; i < 7; i++) cell.ball(i % 2 ? leaf : deep(look, leaf, 0.2), -0.45 + i * 0.15, 0.01, 0.12, 0.09 + own[i % 5] * 0.05, 0, 0.009);
        if (own[0] < 0.62) for (let i = 0; i < 3; i++) cell.at(-0.3 + i * 0.2 + own[6] * 0.2, 0, 1, (p) => drawSunflower(p, 0.5 + own[1 + i] * 0.26, yellow, deep(look, near(look, 24, 0.3), 0.2), leaf, 0.2));
        if (own[7] < 0.34) cell.at(0.2, -1.2, 1, (p) => drawBlind(p, reed, near(look, 350, 0.5), 0.52, 0.42 + own[8] * 0.2));
      });
      // Posts and boards
      for (let col = from; col <= to; col++) if (wrap(col, 3) === 0) {
        const x = shift + (col - 0.5) * CELL;
        pen.box(wood, x - 0.045, y - 1.25, 0.09, 1.26, 0, 0.01);
        pen.flat(deep(look, wood, 0.25), x + 0.015, y - 1.24, 0.025, 1.24);
      }
      pen.flat(night ? lerpColor(sky, ink, 0.55) : toned(look, leaf, 0.27), -halfX - 0.1, y + 0.07, halfX * 2 + 0.2, UNDER - 0.07);
      pen.box(board, -halfX - 0.1, y - 0.035, halfX * 2 + 0.2, 0.06, 0, 0.01);
      pen.box(lerpColor(board, wood, 0.55), -halfX - 0.1, y + 0.025, halfX * 2 + 0.2, 0.045, 0, 0.01);
      each((cell, col) => {
        const own = rolls(skyAt(row, col, 2), 4);
        for (const [i, x] of [-0.36, 0.02, 0.34].entries()) cell.line(deep(look, board, 0.3), 0.006, [x + own[i] * 0.1, -0.03], [x + own[i] * 0.1, 0.02]);
        for (const [x, r] of [[-0.3, 0.1], [0.22, 0.13], [0.42, 0.07]]) cell.ball(lerpColor(lerpColor(ink, pale, 0.55), sky, 0.2), x + own[3] * 0.1, UNDER, r, 0.05, 0, 0.009);
        cell.at(-0.02 + own[3] * 0.1, UNDER, 1, (p) => {
          for (const t of [-0.5, -0.15, 0.2, 0.5]) p.limb(leaf, [[0, 0], [t * 0.06, -0.06], [t * 0.16, -0.1]], [0.012, 0.01, 0.003], 0.007);
        });
      });
      // Who is at home
      each((cell, col) => {
        const own = rolls(cellAt(row, col), 4);
        const serial = (col + row * 3) * stride + Math.floor(first * ACTS.length);
        const act = isStorm(col - 1) ? 7 : wrap(serial, ACTS.length);
        if (own[0] > porch + 0.2) return;
        const tint = (k: number, level: number) => toned(look, brights[wrap(serial + k, brights.length)], level);
        ACTS[act]({
          pen: cell,
          look,
          wear: (k, change) => ({ ...wearOf(look, wearAt(row, col, k), sky), ...change }),
          tint,
          busy: (k) => own[1 + k] < porch + 0.05,
          wood: lerpColor(wood, pale, 0.15),
          fur: lerpColor(near(look, 28, 0.6), pale, own[3] * 0.5),
          leaf,
          grey: look.hairs[look.hairs.length - 1],
        });
      });
      // The wind can be seen
      const blow = breeze * 0.92;
      for (let k = Math.floor((-halfX - shift) / 1.3) - 1; k <= (halfX - shift) / 1.3; k++) {
        const own = rolls(skyAt(row, k, 3), 4);
        if (own[0] > breeze * 1.2) continue;
        const [x, wy, long] = [shift + (k + own[1]) * 1.3, y - 0.62 + own[2] * 0.28, 0.25 + own[3] * 0.3];
        pen.curve(cloud, 0.014, [[x, wy], [x + long * 0.5, wy - 0.03], [x + long, wy + 0.01], [x + long + 0.05, wy - 0.05], [x + long, wy - 0.07]]);
      }
      // Under the roof they hang
      for (let k = Math.floor((-halfX - shift) / APART) - 2; k <= (halfX - shift) / APART + 1; k++) {
        const own = rolls(bellAt(row, k), 9);
        const serial = k * 3 + row * 7 + Math.floor(picture * PICTURES.length);
        const r = 0.168 * bellSize * (0.92 + own[1] * 0.16);
        const drop = wrap(k, 2) ? 0.09 : 0.2;
        const sway = -blow * (0.1 + own[2] * 0.16);
        pen.at(shift + k * APART + (own[0] - 0.5) * 0.05, y - 1.24, 1, (hung) => {
          const middle = drop + r;
          hung.line(ink, 0.009, [0, 0], [0, middle - r]);
          const hues = [0, 1, 2].map((i) => brights[wrap(serial + Math.floor(own[3] * 3) + i, brights.length)]);
          const glass = toned(look, blue, night ? 0.62 : 0.8);
          // The clapper and its strip
          hung.line(ink, 0.008, [0, middle], [blow * 0.03, middle + r * 1.12]);
          hung.at(blow * 0.03, middle + r * 1.12, 1, (p) => drawStrip(p, [light(look, toned(look, hues[1], 0.62), 0.2), toned(look, hues[2], 0.42)], Math.floor(own[4] * 4), blow * (0.75 + own[5] * 0.35), own[6]));
          const paint = single ? [toned(look, hues[0], 0.4), toned(look, hues[1], 0.55), toned(look, hues[2], 0.3)] : [toned(look, hues[0], 0.5), toned(look, distinct(hues[0], hues.slice(1), 60), 0.62), toned(look, hues[2], 0.42)];
          hung.at(0, middle, r, (p) => drawBell(p, glass, wrap(serial, PICTURES.length), { paint, line: ink, white: pale }), 0, side < 0.5, 0.05);
          hung.ball(paint[0], blow * 0.028, middle + r * 1.02, 0.017, 0.017, 0, 0.007);
        }, sway);
      }
      // The eaves
      pen.box(wood, -halfX - 0.1, y - 1.255, halfX * 2 + 0.2, 0.05, 0, 0.01);
      pen.flat(roof, -halfX - 0.1, y + ROOF - 0.02, halfX * 2 + 0.2, 0.13);
      const tile = 0.15;
      for (let k = Math.floor((-halfX - shift) / tile) - 1; k <= (halfX - shift) / tile + 1; k++) {
        const x = shift + k * tile;
        pen.box(lerpColor(roof, pale, 0.16), x - 0.055, y + ROOF - 0.02, 0.11, 0.11, 0, 0.009);
        pen.ball(lerpColor(roof, pale, 0.3), x, y + ROOF + 0.1, 0.055, 0.045, 0, 0.009);
        pen.disc(roof, x, y + ROOF + 0.1, 0.026, 0.021);
      }
    }
    ctx.restore();
  },
};
