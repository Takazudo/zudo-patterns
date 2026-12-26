import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'domeSize', label: 'Dome Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'instruments', label: 'Instruments', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'nightSky', label: 'Night Sky', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Instruments ─────────

interface Metal {
  brass: string;
  steel: string;
  wood: string;
  glass: string;
  lit: string;
}

/** Four long points and four short ones */
function bigStar(pen: Pen, color: string, x: number, y: number, r: number, turn = 0) {
  pen.poly(color, Array.from({ length: 16 }, (_, i) => polar(i % 2 ? r * 0.2 : i % 4 ? r * 0.55 : r, turn + (i * TAU) / 16, x, y)), 0);
}

function cog(pen: Pen, color: string, hole: string, x: number, y: number, r: number, teeth: number, turn = 0) {
  pen.form(color, (c) => {
    for (let i = 0; i < teeth; i++) for (const [k, far] of [[0, 1], [0.28, 1.18], [0.56, 1.18], [0.84, 1]]) c.lineTo(...polar(r * far, turn + ((i + k) / teeth) * TAU, x, y));
    c.closePath();
  }, 0.008);
  pen.disc(hole, x, y, r * 0.72);
  for (let i = 0; i < 3; i++) pen.line(color, r * 0.16, polar(r * 0.8, turn + (i * Math.PI) / 3, x, y), polar(-r * 0.8, turn + (i * Math.PI) / 3, x, y));
  pen.ball(color, x, y, r * 0.22, r * 0.22, 0, 0.006);
}

type ScopeKind = 'long' | 'short' | 'twin' | 'frame';

/** A telescope that looks along the x axis; its mount sits at the origin. */
function drawScope(pen: Pen, metal: Metal, kind: ScopeKind, tube: string, long: number) {
  const { look } = pen;
  const { brass, glass, steel } = metal;
  const ring = (x: number, w: number, wide = 0.022) => pen.box(brass, x, -w - 0.008, wide, w * 2 + 0.016, 0.004, 0.007);
  const barrel = (y: number, scale: number) => {
    const w = (a: number) => a * scale;
    pen.poly(tube, [[-0.1, y - w(0.036)], [long * 0.5, y - w(0.05)], [long * 0.5, y + w(0.05)], [-0.1, y + w(0.036)]], 0.009);
    pen.poly(tube, [[long * 0.5, y - w(0.062)], [long, y - w(0.078)], [long, y + w(0.078)], [long * 0.5, y + w(0.062)]], 0.009);
    pen.facet(withAlpha(look.pale, 0.35), [-0.1, y - w(0.022)], [long, y - w(0.052)], [long, y - w(0.03)], [-0.1, y - w(0.01)]);
    pen.facet(withAlpha(look.ink, 0.22), [-0.1, y + w(0.036)], [-0.1, y + w(0.014)], [long, y + w(0.034)], [long, y + w(0.078)], [long * 0.5, y + w(0.062)]);
    pen.box(brass, long * 0.5 - 0.012, y - w(0.068), 0.026, w(0.136), 0.004, 0.007);
    pen.box(brass, long - 0.012, y - w(0.088), 0.03, w(0.176), 0.006, 0.007);
    pen.ball(glass, long + 0.02, y, 0.012, w(0.074), 0, 0.007);
    pen.box(steel, -0.17, y - w(0.022), 0.08, w(0.044), 0.004, 0.007);
    pen.box(brass, -0.2, y - w(0.03), 0.032, w(0.06), 0.006, 0.007);
  };
  if (kind === 'long') {
    barrel(0, 1);
    pen.box(brass, 0.06, -0.082, 0.17, 0.024, 0.01, 0.007);
    for (const x of [0.09, 0.18]) pen.line(look.ink, 0.01, [x, -0.06], [x, -0.04]);
    ring(0.02, 0.043);
  } else if (kind === 'twin') {
    barrel(-0.046, 0.62);
    barrel(0.046, 0.62);
    ring(0.04, 0.085, 0.03);
  } else if (kind === 'short') {
    pen.box(tube, -0.1, -0.105, long * 0.72, 0.21, 0.02, 0.01);
    pen.flat(withAlpha(look.pale, 0.3), -0.08, -0.075, long * 0.68, 0.028, 0.01);
    pen.flat(withAlpha(look.ink, 0.22), -0.08, 0.05, long * 0.68, 0.05, 0.01);
    for (const x of [-0.06, 0.08, long * 0.72 - 0.13]) pen.box(brass, x, -0.114, 0.028, 0.228, 0.005, 0.007);
    pen.ball(glass, long * 0.72 - 0.1, 0, 0.022, 0.1, 0, 0.008);
    pen.box(steel, -0.19, -0.03, 0.09, 0.06, 0.006, 0.007);
  } else {
    // An open frame with a mirror at its foot
    pen.box(tube, -0.1, -0.115, 0.17, 0.23, 0.015, 0.01);
    for (const [a, b] of [[-0.1, 0], [0, 0.1], [0.1, 0], [0, -0.1], [-0.1, -0.1], [0.1, 0.1]]) pen.line(steel, 0.013, [0.07, a], [long * 0.86, b]);
    pen.box(brass, long * 0.86 - 0.02, -0.118, 0.04, 0.236, 0.006, 0.008);
    pen.box(brass, 0.05, -0.12, 0.03, 0.24, 0.006, 0.008);
    pen.ball(glass, long * 0.86 + 0.02, 0, 0.012, 0.045, 0, 0.006);
    pen.box(steel, -0.19, -0.026, 0.09, 0.052, 0.006, 0.007);
  }
}

// ── The sky ─────────

function drawComet(pen: Pen, tails: readonly string[], core: string, size: number) {
  tails.forEach((color, i) => pen.form(color, (c) => {
    const w = 0.1 - i * 0.028;
    c.moveTo(0, -w);
    c.quadraticCurveTo(0.35, -w * 1.7, 0.92 - i * 0.2, -0.16 + i * 0.05);
    c.quadraticCurveTo(0.6, -0.01, 0.72 - i * 0.16, 0.09 - i * 0.02);
    c.quadraticCurveTo(0.3, w * 1.4, 0, w);
    c.closePath();
  }, 0));
  pen.disc(core, 0, 0, 0.085);
  bigStar(pen, core, 0, 0, 0.17 * size, 0.2);
}

interface Place {
  pen: Pen;
  look: Look;
  metal: Metal;
  own: readonly number[];
  wear: (k: number, change?: Partial<Wear>) => Wear;
  hue: (k: number, level: number) => string;
  /** More than the telescope alone */
  rich: boolean;
}

const SIZE = 0.3;

function person({ pen, wear }: Place, x: number, y: number, k: number, pose: Partial<Pose>, { size = 1, change, extra }: { size?: number; change?: Partial<Wear>; extra?: Extras } = {}) {
  const grown = wear(k, change);
  pen.at(x, y, SIZE * size, (p) => drawPerson(p, size < 0.8 ? young(grown) : grown, posed(pose), extra), 0, false, 0.026);
}

const SEATED: Partial<Pose> = { hip: [0, -0.26], neck: [0.02, -0.6], hands: [[0.16, -0.42], [0.2, -0.44]], feet: [[0.24, 0], [0.28, 0]], face: 0.6, legs: [-1, -1], arms: [1, 1] };

interface Story {
  scope: ScopeKind;
  tube: number;
  /** Direction of the telescope, from the x axis */
  angle: number;
  long?: number;
  /** What it looks at, at the end of its line of sight */
  target: (place: Place) => void;
  /** On the telescope itself, drawn in its own direction */
  on?: (place: Place, long: number) => void;
  observer: Partial<Pose>;
  /** Down on the floor */
  floor: (place: Place) => void;
}

const steam = (pen: Pen, color: string, x: number, y: number) => {
  for (const dx of [-0.012, 0.014]) pen.curve(color, 0.007, [[x + dx, y], [x + dx + 0.012, y - 0.025], [x + dx - 0.006, y - 0.05], [x + dx + 0.008, y - 0.075]]);
};

const desk = ({ pen, metal, hue }: Place, x: number) => {
  pen.box(metal.wood, x - 0.13, -0.14, 0.26, 0.022, 0.004, 0.008);
  for (const dx of [-0.11, 0.09]) pen.box(metal.wood, x + dx, -0.12, 0.022, 0.12, 0, 0.007);
  // A globe and a pile of books
  pen.line(metal.brass, 0.012, [x - 0.06, -0.14], [x - 0.06, -0.17]);
  pen.ball(hue(3, 0.5), x - 0.06, -0.205, 0.042, 0.042, 0, 0.008);
  pen.arc(metal.brass, 0.01, x - 0.06, -0.205, 0.054, -0.6, 2);
  for (const [i, w] of [0.09, 0.076, 0.082].entries()) pen.box(hue(i + 1, 0.46), x + 0.02 + i * 0.004, -0.158 - i * 0.02, w, 0.019, 0.003, 0.006);
};

const STORIES: readonly Story[] = [
  { // A comet
    scope: 'long',
    tube: 0,
    angle: -2.34,
    target: ({ pen, hue, look }) => pen.at(-0.62, -1.16, 0.72, (sky) => drawComet(sky, [hue(1, 0.42), hue(1, 0.6), lerpColor(hue(1, 0.6), look.pale, 0.6)], look.pale, 1), -0.32),
    observer: { hands: [[0.02, -0.66], [-0.2, -0.76]], face: -0.75, mood: 'open', nod: -0.1 },
    floor: (place) => {
      desk(place, -0.24);
      person(place, 0.02, 0, 1, { hands: [[-0.2, -0.86], [0.1, -0.46]], face: -0.6, nod: 0.1, arms: [-1, -1] });
    },
  },
  { // The neighbour on the moon waves back
    scope: 'twin',
    tube: 1,
    angle: -2.22,
    target: (place) => {
      const { pen, look, hue, metal } = place;
      const moon = lerpColor(look.pale, near(look, 46, 0.86), look.single ? 0 : 0.35);
      pen.disc(withAlpha(moon, 0.18), -0.5, -1.18, 0.28);
      pen.ball(moon, -0.5, -1.18, 0.2, 0.2, 0, 0.01);
      for (const [x, y, r] of [[-0.58, -1.12, 0.035], [-0.43, -1.09, 0.028], [-0.5, -1.05, 0.02], [-0.6, -1.23, 0.022]]) pen.disc(lerpColor(moon, look.ink, 0.16), x, y, r);
      person(place, -0.47, -1.36, 5, { hands: [[-0.26, -0.98], [0.24, -0.96]], arms: [1, -1], mood: 'laugh' }, { size: 0.66 });
      pen.line(metal.steel, 0.01, [-0.6, -1.33], [-0.63, -1.44]);
      pen.facet(hue(2, 0.55), [-0.63, -1.44], [-0.71, -1.41], [-0.62, -1.385]);
    },
    observer: { hands: [[-0.22, -0.9], [0.24, -0.98]], face: -0.6, mood: 'laugh', arms: [-1, -1] },
    floor: (place) => {
      person(place, -0.26, 0, 1, { hands: [[-0.2, -1], [0.18, -0.98]], face: -0.4, mood: 'laugh', arms: [1, -1] }, { size: 0.72 });
      person(place, -0.06, 0, 2, { hands: [[-0.1, -0.5], [0.06, -0.62]], face: -0.6 });
    },
  },
  { // There is a monster on the moon, or a moth on the lens
    scope: 'long',
    tube: 2,
    angle: -2.42,
    target: ({ pen, look, hue }) => {
      bigStar(pen, lerpColor(look.pale, hue(1, 0.7), 0.3), -0.42, -1.4, 0.1, 0.1);
      bigStar(pen, look.pale, -0.12, -1.33, 0.06, 0.3);
    },
    on: ({ pen, look, hue }, long) => pen.at(long + 0.035, 0, 0.36, (moth) => {
      const [wing, dot] = [hue(3, 0.66), look.pale];
      for (const side of [-1, 1]) moth.at(0, 0, 1, (w) => {
        w.blob(wing, [[0, -0.02], [0.2, -0.3], [0.5, -0.32], [0.5, -0.08], [0.32, 0.04], [0.36, 0.26], [0.16, 0.28], [0.02, 0.12]], 0.03);
        w.disc(dot, 0.36, -0.18, 0.07);
        w.disc(look.ink, 0.36, -0.18, 0.034);
        w.curve(deep(look, wing, 0.35), 0.035, [[0.12, 0.2], [0.22, 0.14], [0.3, 0.2]]);
      }, 0, side < 0);
      moth.ball(light(look, wing, 0.5), 0, 0.04, 0.05, 0.17, 0, 0.03);
      moth.ball(light(look, wing, 0.7), 0, -0.14, 0.06, 0.06, 0, 0.03);
      for (const s of [-1, 1]) moth.curve(look.ink, 0.024, [[s * 0.02, -0.19], [s * 0.07, -0.28], [s * 0.15, -0.31]]);
    }, Math.PI / 2 + 0.3),
    observer: { neck: [0.06, -0.77], hands: [[-0.12, -0.98], [0.2, -0.98]], feet: [[-0.04, 0], [0.12, 0]], face: -0.6, mood: 'open', arms: [1, -1] },
    floor: (place) => {
      const { pen, look, metal } = place;
      pen.box(metal.wood, -0.36, -0.3, 0.17, 0.3, 0.005, 0.009);
      for (const y of [-0.2, -0.1]) pen.line(deep(look, metal.wood, 0.5), 0.008, [-0.36, y], [-0.19, y]);
      for (let i = 0; i < 9; i++) pen.flat(place.hue(i, 0.5), -0.35 + (i % 3) * 0.05, -0.292 + Math.floor(i / 3) * 0.1, 0.034, 0.082, 0.003);
      person(place, -0.04, 0, 1, { hands: [[-0.1, -0.52], [0.05, -0.9]], arms: [1, -1], face: -0.5, mood: 'laugh' });
    },
  },
  { // Cocoa first
    scope: 'frame',
    tube: 3,
    angle: -2.1,
    target: ({ pen, look, hue, own }) => {
      // Nobody sees the shooting stars
      for (const [x, y, s] of [[-0.42, -1.22, 1], [-0.2, -1.36, 0.7], [-0.62, -1.02, 0.6]]) {
        pen.facet(withAlpha(hue(2, 0.7), 0.75), [x, y - 0.012 * s], [x + 0.34 * s, y - 0.15 * s - own[2] * 0.03], [x, y + 0.012 * s]);
        bigStar(pen, look.pale, x, y, 0.075 * s, 0.3);
      }
    },
    observer: { ...SEATED, hip: [0.04, -0.2], neck: [0.04, -0.54], feet: [[-0.26, -0.02], [-0.2, 0.02]], hands: [[-0.1, -0.36], [0.12, -0.24]], face: -0.4, mood: 'sleep', legs: [1, 1] },
    floor: (place) => {
      const { pen, look, hue, metal } = place;
      const seat = hue(1, 0.46);
      pen.box(seat, -0.34, -0.29, 0.21, 0.29, [0.07, 0.07, 0.01, 0.01], 0.01);
      person(place, -0.22, -0.02, 1, { ...SEATED, hip: [0, -0.25], neck: [-0.02, -0.6], hands: [[0.16, -0.62], [0.13, -0.64]], face: 0.5, mood: 'shut' }, { change: { style: 6, beard: 2, hair: lerpColor(look.ink, look.pale, 0.82), specs: undefined, legs: 'trousers', cloth: 0 } });
      pen.box(seat, -0.36, -0.13, 0.07, 0.13, [0.03, 0.03, 0.01, 0.01], 0.01);
      pen.box(look.pale, -0.19, -0.235, 0.05, 0.045, [0.004, 0.004, 0.016, 0.016], 0.008);
      steam(pen, look.pale, -0.163, -0.245);
      pen.box(metal.wood, 0.02, -0.1, 0.1, 0.018, 0.004, 0.007);
      pen.line(metal.wood, 0.016, [0.07, -0.09], [0.07, 0]);
      pen.box(metal.steel, 0.04, -0.16, 0.055, 0.06, [0.014, 0.014, 0.006, 0.006], 0.008);
    },
  },
  { // The dome is turned by hand, or rather by paw
    scope: 'short',
    tube: 4,
    angle: -2.3,
    long: 0.72,
    target: ({ pen, look, hue }) => {
      // A planet with a ring
      const planet = hue(2, 0.6);
      pen.ball(planet, -0.52, -1.14, 0.125, 0.125, 0, 0.01);
      pen.clip((c) => c.arc(-0.52, -1.14, 0.125, 0, TAU), () => {
        for (const [y, w] of [[-1.2, 0.03], [-1.12, 0.045]]) pen.line(light(look, planet, 0.35), w, [-0.7, y], [-0.34, y - 0.03]);
      });
      pen.stroke(lerpColor(look.pale, planet, 0.25), 0.026, (c) => c.ellipse(-0.52, -1.14, 0.235, 0.062, -0.3, -0.35, Math.PI + 0.35));
    },
    observer: { hands: [[-0.04, -0.62], [-0.22, -0.78]], face: -0.75, nod: -0.06, mood: 'smile' },
    floor: ({ pen, look, metal, hue }) => {
      cog(pen, metal.brass, deep(look, metal.wood, 0.4), -0.1, -0.21, 0.13, 13, 0.1);
      cog(pen, metal.steel, deep(look, metal.wood, 0.4), 0.075, -0.09, 0.065, 9, 0.2);
      pen.line(metal.brass, 0.014, [-0.1, -0.21], [-0.22, -0.28]);
      pen.line(hue(1, 0.5), 0.022, [-0.22, -0.31], [-0.22, -0.25]);
      pen.at(-0.32, 0, 0.27, (cat) => drawCat(cat, lerpColor(near(look, 28, 0.6), look.pale, 0.1), look.ink, 'reach'), 0, false, 0.045);
    },
  },
  { // The dance in the valley is much closer
    scope: 'long',
    tube: 5,
    angle: -3.5,
    target: (place) => {
      const { pen, look, hue, metal } = place;
      pen.at(-0.71, 0.06, 1, (spot) => {
        const here = { ...place, pen: spot };
        spot.disc(withAlpha(metal.lit, 0.35), 0, 0.02, 0.25, 0.07);
        for (const x of [-0.19, 0.19]) spot.line(metal.wood, 0.012, [x, 0.02], [x, -0.29]);
        spot.curve(look.pale, 0.006, [[-0.19, -0.29], [0, -0.24], [0.19, -0.29]]);
        for (let i = 0; i < 5; i++) spot.ball(hue(i, 0.7), -0.14 + i * 0.07, -0.232 - Math.abs(i - 2) * 0.012, 0.017, 0.02, 0, 0.006);
        person(here, -0.07, 0.02, 6, { hands: [[-0.2, -0.9], [0.24, -0.7]], feet: [[-0.16, -0.04], [0.06, 0]], arms: [1, -1], mood: 'laugh' }, { size: 0.62 });
        person(here, 0.06, 0.02, 7, { hands: [[-0.24, -0.7], [0.2, -0.92]], feet: [[-0.05, 0], [0.17, -0.06]], arms: [1, -1], mood: 'laugh' }, { size: 0.62, change: { legs: 'skirt', beard: 0 } });
      });
    },
    observer: { neck: [-0.06, -0.76], hands: [[-0.2, -0.62], [-0.26, -0.66]], face: -0.8, mood: 'laugh' },
    floor: (place) => {
      desk(place, -0.02);
      person(place, -0.27, 0, 1, { hands: [[-0.09, -0.6], [0.1, -0.62]], arms: [-1, 1], face: 0.5, mood: 'sour' });
    },
  },
  { // Everybody wants to see
    scope: 'frame',
    tube: 6,
    angle: -2.32,
    target: ({ pen, look, hue }) => {
      // A picture made of stars: a snail
      const dots: Dot[] = [[-0.78, -1.02], [-0.62, -0.99], [-0.44, -1.0], [-0.34, -1.12], [-0.38, -1.28], [-0.52, -1.34], [-0.63, -1.25], [-0.6, -1.14], [-0.5, -1.13], [-0.48, -1.21]];
      pen.line(withAlpha(hue(1, 0.7), 0.9), 0.011, ...dots);
      dots.forEach(([x, y], i) => bigStar(pen, look.pale, x, y, i % 3 ? 0.042 : 0.066, i));
    },
    observer: { hands: [[-0.02, -0.64], [-0.2, -0.78]], face: -0.75, mood: 'smile' },
    floor: (place) => {
      person(place, -0.33, 0, 1, { hands: [[-0.06, -0.94], [0.08, -0.94]], arms: [-1, 1], face: 0.4 });
      person(place, -0.33, -0.23, 2, { hip: [0, -0.36], neck: [0, -0.68], hands: [[-0.2, -0.9], [0.24, -0.9]], feet: [[-0.1, -0.1], [0.1, -0.1]], face: 0.5, mood: 'laugh', arms: [1, -1] }, { size: 0.72, change: { legs: 'trousers' } });
      person(place, -0.13, 0, 3, { hands: [[-0.09, -0.48], [0.2, -0.82]], face: 0.6, arms: [1, 1] }, { size: 0.74 });
      person(place, 0.06, 0, 4, { hands: [[-0.1, -0.48], [0.1, -0.48]], face: 0.5 });
    },
  },
  { // An owl looks in from the wrong end
    scope: 'short',
    tube: 7,
    angle: -2.4,
    long: 0.72,
    target: ({ pen, look, hue }) => {
      bigStar(pen, look.pale, -0.24, -1.36, 0.1, 0);
      pen.at(-0.66, -1.32, 0.4, (sky) => drawComet(sky, [hue(2, 0.5), hue(2, 0.66)], look.pale, 0.8), -0.5);
    },
    on: ({ pen, look, metal }, long) => pen.at(long * 0.72 - 0.06, -0.06, 0.24, (owl) => {
      const body = lerpColor(metal.wood, look.pale, 0.25);
      owl.blob(body, [[0, -0.74], [0.26, -0.6], [0.32, -0.2], [0.16, 0.1], [-0.16, 0.1], [-0.32, -0.2], [-0.26, -0.6]], 0.03);
      for (const s of [-1, 1]) {
        owl.poly(body, [[s * 0.08, -0.7], [s * 0.26, -0.86], [s * 0.28, -0.56]], 0.03);
        owl.ball(look.pale, s * 0.13, -0.5, 0.13, 0.13, 0, 0.025);
        owl.disc(look.ink, s * 0.13 + 0.03, -0.47, 0.065);
        owl.blob(deep(look, body, 0.3), [[s * 0.3, -0.36], [s * 0.36, -0.1], [s * 0.2, 0.06], [s * 0.2, -0.2]], 0.02);
      }
      owl.facet(metal.brass, [-0.05, -0.43], [0.05, -0.43], [0, -0.32]);
      for (const x of [-0.08, 0, 0.08]) owl.disc(deep(look, body, 0.3), x, -0.14, 0.025);
    }, Math.PI / 2 + 0.86),
    observer: { hands: [[-0.12, -0.92], [0.13, -0.92]], face: -0.4, mood: 'open', arms: [1, -1] },
    floor: (place) => {
      desk(place, -0.24);
      person(place, 0.02, 0, 1, { neck: [-0.02, -0.77], hands: [[-0.24, -0.58], [0.1, -0.48]], face: -0.7, arms: [-1, -1] });
    },
  },
];

const VALLEY = 5;

// ── The dome, cut open on its left side ─────────

interface Shell {
  wall: string;
  roof: string;
  rib: string;
  inside: string;
  stripe: string;
}

const R = 0.5;
const DRUM = 0.4;

function drawDome(place: Place, story: Story, shell: Shell) {
  const { pen, look, metal, own, rich } = place;
  const { wall, roof, rib, inside, stripe } = shell;
  const long = story.long ?? 0.66;
  const pivot: Dot = [-0.01, -0.63];
  const [dx, dy] = [Math.cos(story.angle), Math.sin(story.angle)];
  const dusk = lerpColor(deep(look, inside, 0.3), look.brights[0], 0.12);
  const cut = 0.31;
  // The room, with the light of a lamp in steps
  const room = (c: Ctx) => {
    c.moveTo(-R, 0);
    c.lineTo(-R, -DRUM);
    c.arc(0, -DRUM, R, Math.PI, TAU);
    c.lineTo(R, 0);
    c.closePath();
  };
  pen.form(dusk, room, 0.02);
  pen.clip(room, () => {
    pen.disc(lerpColor(dusk, inside, 0.5), -0.06, -0.3, 0.42);
    pen.disc(inside, -0.06, -0.26, 0.28);
    for (const k of [-0.86, -0.5, 0, 0.5]) pen.stroke(withAlpha(look.ink, 0.22), 0.012, (c) => {
      c.moveTo(R * k, 0);
      c.lineTo(R * k, -DRUM);
      c.quadraticCurveTo(R * k, -DRUM - R * 0.75, 0, -DRUM - R);
    });
    // The toothed ring on which the dome turns
    pen.flat(metal.steel, -R, -DRUM - 0.016, R * 2, 0.034);
    for (let i = 0; i < 26; i++) pen.flat(deep(look, metal.steel, 0.5), -R + 0.008 + i * 0.04, -DRUM + 0.004, 0.02, 0.018);
  });
  // The floor
  pen.box(metal.wood, -R - 0.02, -0.012, R * 2 + 0.04, 0.034, 0.004, 0.009);
  // A gallery with stairs
  const deck = -0.3;
  pen.box(metal.wood, 0.1, deck, 0.3, 0.024, 0.003, 0.008);
  for (const x of [0.16, 0.25]) pen.line(metal.steel, 0.014, [x, deck - 0.05], [x + 0.02, 0]);
  for (let i = 0; i < 5; i++) pen.line(metal.steel, 0.012, [0.162 + i * 0.004, -0.26 + i * 0.055], [0.252 + i * 0.004, -0.26 + i * 0.055]);
  // Pillar and wheels
  pen.poly(metal.steel, [[-0.06, 0], [-0.03, -0.55], [0.03, -0.55], [0.06, 0]], 0.009);
  if (rich) {
    cog(pen, metal.brass, dusk, -0.005, -0.44, 0.062, 11, own[1]);
    cog(pen, deep(look, metal.brass, 0.2), dusk, -0.09, -0.5, 0.042, 8, own[2]);
    // A lamp and a clock without figures
    pen.line(look.ink, 0.007, [-0.3, -0.75], [-0.3, -0.6]);
    pen.poly(stripe, [[-0.34, -0.555], [-0.315, -0.61], [-0.285, -0.61], [-0.26, -0.555]], 0.008);
    pen.disc(metal.lit, -0.3, -0.548, 0.02);
    pen.ball(look.pale, -0.4, -0.47, 0.042, 0.042, 0, 0.01);
    pen.line(look.ink, 0.007, [-0.4, -0.495], [-0.4, -0.47], [-0.383, -0.46]);
  }
  story.floor({ ...place });
  person(place, 0.215, deck, 0, story.observer);
  // The mount and the telescope
  pen.ball(metal.brass, ...pivot, 0.062, 0.062, 0, 0.01);
  pen.at(pivot[0], pivot[1], 1, (scope) => {
    drawScope(scope, metal, story.scope, place.hue(story.tube, look.single ? 0.7 : 0.58), long);
    story.on?.({ ...place, pen: scope }, long);
  }, story.angle, false);
  pen.ball(metal.brass, ...pivot, 0.03, 0.03, 0, 0.008);

  // The shell: a thick edge where it was cut, with a gap for the telescope
  const thick = 0.034;
  const gap = Math.atan2(pivot[1] + dy * 0.47 + DRUM, pivot[0] + dx * 0.47);
  const slit = gap > 0 ? gap - TAU : gap;
  const open = 0.27;
  const low = slit < -Math.PI + 0.05;
  const seam = (from: number, to: number) => {
    if (to - from < 0.02) return;
    pen.form(roof, (c) => {
      c.arc(0, -DRUM, R + thick / 2, from, to);
      c.arc(0, -DRUM, R - thick / 2, to, from, true);
      c.closePath();
    }, 0.01);
  };
  if (low) {
    seam(-Math.PI, 0);
    pen.box(wall, -R - thick / 2, -0.24, thick, 0.24, 0, 0.01);
  } else {
    seam(-Math.PI, slit - open);
    seam(slit + open, 0);
    pen.box(wall, -R - thick / 2, -DRUM, thick, DRUM, 0, 0.01);
    // The shutters stand open
    for (const side of [-1, 1]) {
      const at = polar(R + 0.02, slit + side * open, 0, -DRUM);
      pen.at(at[0], at[1], 1, (s) => s.box(roof, 0, -0.014, 0.13, 0.028, 0.006, 0.009), slit + side * open + side * 0.24);
    }
  }
  // Outside, from the cut to the right edge
  const bulge = (k: number) => (c: Ctx) => {
    // A rib is half an ellipse from the foot of the dome to its top
    c.ellipse(0, -DRUM, R * k, R, 0, 0, -Math.PI / 2, true);
  };
  const skin = (c: Ctx) => {
    c.moveTo(R * cut * 2, -DRUM);
    c.ellipse(0, -DRUM, R * cut * 2, R, 0, 0, -Math.PI / 2 + 0.28, true);
    c.ellipse(0, -DRUM, R + thick / 2, R + thick / 2, 0, -Math.PI / 2 + 0.1, 0);
    c.closePath();
  };
  pen.form(roof, skin, 0.012);
  pen.clip(skin, () => {
    pen.facet(withAlpha(look.ink, 0.16), [0.44, 0], [0.36, -1], [0.7, -1], [0.7, 0]);
    for (const k of [0.75, 0.9]) pen.stroke(rib, 0.018, bulge(k));
    for (const y of [-0.52, -0.66]) pen.stroke(rib, 0.01, (c) => {
      c.moveTo(0, y + 0.03);
      c.quadraticCurveTo(0.36, y + 0.03, 0.56, y);
    });
  });
  pen.stroke(light(look, roof, 0.6), 0.014, (c) => c.ellipse(0, -DRUM, R * cut * 2, R, 0, 0, -Math.PI / 2 + 0.3, true));
  const side = (c: Ctx) => c.rect(R * cut * 2, -DRUM, R * (1 - cut * 2) + thick / 2, DRUM);
  pen.form(wall, side, 0.012);
  pen.clip(side, () => {
    pen.flat(withAlpha(look.ink, 0.14), 0.45, -DRUM, 0.2, DRUM);
    pen.flat(stripe, 0, -0.07, 0.6, 0.028);
  });
  pen.form(metal.lit, (c) => {
    c.moveTo(0.36, -0.12);
    c.lineTo(0.36, -0.24);
    c.arc(0.4, -0.24, 0.04, Math.PI, TAU);
    c.lineTo(0.44, -0.12);
    c.closePath();
  }, 0.013);
  pen.line(deep(look, wall, 0.6), 0.009, [0.4, -0.28], [0.4, -0.12]);
  pen.line(deep(look, wall, 0.6), 0.009, [0.36, -0.2], [0.44, -0.2]);
  pen.box(stripe, R * cut * 2 - 0.01, -DRUM - 0.02, R * (1 - cut * 2) + 0.05, 0.04, 0.005, 0.01);
}

/** A closed dome far away */
function drawFarDome(pen: Pen, wall: string, rib: string, gap: string, lit: string) {
  pen.box(wall, -0.46, -0.36, 0.92, 0.4, 0, 0.03);
  pen.form(wall, (c) => c.arc(0, -0.36, 0.5, Math.PI, TAU), 0.03);
  for (const k of [-0.7, 0.05, 0.7]) pen.stroke(rib, 0.035, (c) => c.ellipse(0, -0.36, 0.5 * Math.abs(k), 0.5, 0, k < 0 ? Math.PI : 0, -Math.PI / 2, k > 0));
  pen.form(gap, (c) => {
    c.moveTo(-0.3, -0.38);
    c.quadraticCurveTo(-0.28, -0.72, -0.02, -0.86);
    c.lineTo(-0.12, -0.8);
    c.quadraticCurveTo(-0.08, -0.6, -0.06, -0.38);
    c.closePath();
  }, 0);
  pen.limb(rib, [[-0.16, -0.5], [-0.44, -0.92]], [0.05, 0.07], 0.03);
  pen.flat(lit, 0.16, -0.24, 0.14, 0.16, 0.02);
}

const ACROSS = 1.38;
const DOWN = 1.9;

// scheme-mode: semantic — a night from the palette's blue, domes and paths of stars in the foreground colours
export const observatoryDomeNights: PatternGenerator = {
  name: 'observatory-dome-nights',
  displayName: 'Observatory Dome Nights',
  description:
    'Observatories on a mountain ridge, cut open to show wheels, stairs and telescopes: they look at a comet, at a neighbour on the moon, at a moth on the lens and at a dance in the valley, while a cat turns the dome and the professor has cocoa.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const domeSize = getParam(options, paramDefs, 'domeSize');
    const instruments = getParam(options, paramDefs, 'instruments');
    const nightSky = getParam(options, paramDefs, 'nightSky');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.425, 84);
    const [slideX, slideY, firstStory, firstHue, storyStep] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 5, 7], storyStep);
    const cellAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const blue = single ? look.brights[0] : nearestHue(look.brights, 222);
    const sky = look.night ? lerpColor(bg, blue, single ? 0.1 : 0.22) : lerpColor(ink, blue, single ? 0.12 : 0.62);
    const haze = lerpColor(sky, blue, look.night ? 0.24 : single ? 0.16 : 0.5);
    const rock = lerpColor(ink, blue, single ? 0.34 : 0.22);
    const mist = lerpColor(sky, pale, look.night ? 0.22 : 0.3);
    const colors = single ? [look.brights[0], look.brights[2], look.brights[1]] : look.brights;
    const metal: Metal = {
      brass: near(look, 42, 0.68),
      steel: lerpColor(ink, pale, 0.56),
      wood: lerpColor(near(look, 26, 0.42), ink, 0.1),
      glass: lerpColor(pale, near(look, 200, 0.7), 0.35),
      lit: lerpColor(near(look, 46, 0.86), pale, 0.35),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * ACROSS, 0.62 + (slideY - 0.5) * 0.4];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [top, bottom] = [Math.floor((-halfY - offY) / DOWN), Math.ceil((halfY - offY + 0.1) / DOWN)];
    const strip = (row: number) => {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      return { ground: offY + row * DOWN, shift, from: Math.floor((-halfX - shift) / ACROSS) - 1, to: Math.ceil((halfX - shift) / ACROSS) + 1 };
    };

    // Sky and mountains, from below, so that the mist of one ridge hangs over the next sky
    for (let row = bottom; row >= top; row--) {
      const { ground, shift, from, to } = strip(row);
      // Paths of the stars around their pole
      for (let i = Math.floor(from / 2); i <= Math.ceil(to / 2); i++) {
        const px = shift + (i * 2 + 0.5) * ACROSS;
        const py = ground - 1.02;
        for (let ring = 0; ring < 11; ring++) {
          const own = rolls(skyAt(row, i, ring), 5);
          const r = 0.13 + ring * 0.115;
          const color = lerpColor(toned(look, colors[wrap(ring + Math.floor(firstHue * 7), colors.length)], single ? 0.62 : 0.58), sky, 0.18);
          const long = (1.1 + own[1] * 1.2) * (0.3 + nightSky * 0.8);
          for (const part of [0, 1]) {
            const start = own[0] * TAU + part * (Math.PI + own[2] * 0.6);
            pen.arc(color, 0.012 + nightSky * 0.014, px, py, r, start, start + long);
            if (own[3 + part] < nightSky) bigStar(pen, pale, ...polar(r, start + long, px, py), 0.036 + own[4 - part] * 0.034, own[2] * 2);
          }
        }
        bigStar(pen, pale, px, py, 0.1, 0);
      }
      // Far peaks with small domes
      for (let i = from; i <= to; i++) {
        const own = rolls(skyAt(row, i, 40), 4);
        const [x, h] = [shift + (i + 0.5) * ACROSS + (own[0] - 0.5) * 0.3, 0.42 + own[1] * 0.16];
        for (const [dx, k] of [[-0.55, 0.72], [0, 1], [0.6, 0.62]]) {
          pen.facet(haze, [x + dx - 0.5, ground + 0.1], [x + dx - 0.06, ground - h * k], [x + dx + 0.06, ground - h * k], [x + dx + 0.5, ground + 0.1]);
          pen.facet(lerpColor(haze, sky, 0.4), [x + dx + 0.04, ground + 0.1], [x + dx, ground - h * k * 0.5], [x + dx + 0.06, ground - h * k], [x + dx + 0.5, ground + 0.1]);
        }
        pen.at(x, ground - h + 0.02, 0.21, (far) => drawFarDome(far, lerpColor(haze, pale, 0.42), lerpColor(haze, ink, 0.3), sky, metal.lit), 0, own[2] < 0.5, 0.035);
      }
      // The ridge itself
      const edge: Dot[] = [];
      for (let i = from; i <= to; i++) {
        const x = shift + i * ACROSS;
        const own = rolls(skyAt(row, i, 41), 2);
        edge.push([x - 0.58, ground + 0.01], [x + 0.56, ground + 0.01], [x + 0.64, ground + 0.07 + own[0] * 0.03], [x + 0.78, ground + 0.07 + own[1] * 0.03]);
      }
      pen.poly(rock, [[edge[0][0], ground + 0.42], ...edge, [edge[edge.length - 1][0], ground + 0.42]], 0.012);
      for (let i = from * 3; i <= to * 3; i++) {
        const own = rolls(skyAt(row, i, 42), 3);
        const x = shift + (i + own[0]) * (ACROSS / 3);
        const w = 0.14 + own[1] * 0.16;
        pen.facet(lerpColor(rock, haze, 0.55), [x, ground + 0.07], [x + w * 0.9, ground + 0.4], [x - w * 0.35, ground + 0.4]);
        pen.facet(lerpColor(rock, ink, 0.4), [x, ground + 0.07], [x - w * 0.35, ground + 0.4], [x - w * 0.9, ground + 0.4]);
      }
      // A sea of mist under it
      for (const [lift, color] of [[0, lerpColor(mist, rock, 0.5)], [0.07, lerpColor(mist, sky, 0.15)]] as const) pen.form(color, (c) => {
        const step = 0.4;
        const [a, b] = [Math.floor((-halfX - shift) / step) - 1, Math.ceil((halfX - shift) / step) + 1];
        const at = (i: number) => shift + (i + lift * 6) * step;
        c.moveTo(at(a), ground + 0.34 + lift);
        for (let i = a; i < b; i++) c.ellipse(at(i) + step / 2, ground + 0.34 + lift, step * 0.54, 0.09 + skyAt(row, i, 43)() * 0.1, 0, Math.PI, TAU);
        for (let i = b; i > a; i--) c.quadraticCurveTo(at(i) - step / 2, ground + 0.44 + lift * 0.6 + skyAt(row, i, 44)() * 0.12, at(i) - step, ground + 0.4 + lift * 0.5);
        c.closePath();
      }, 0);
    }

    const storyAt = (row: number, col: number) => wrap((col + row * 3) * stride + Math.floor(firstStory * STORIES.length), STORIES.length);
    const turned = (row: number, col: number) => cellAt(row, col)() < 0.42;
    for (let row = top; row <= bottom; row++) {
      const { ground, shift, from, to } = strip(row);
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        if (Math.abs(x) > halfX + 1.2) continue;
        const own = rolls(cellAt(row, col), 8);
        const serial = col + row * 3;
        const story = STORIES[storyAt(row, col)];
        const tone = serial + Math.floor(firstHue * 7);
        const hue = (k: number, level: number) => toned(look, colors[wrap(tone + k, colors.length)], level);
        const roof = lerpColor(hue(0, 0.62), pale, single ? 0.2 : 0.22);
        const inside = lerpColor(near(look, 42, 0.76), pale, 0.3);
        const shell: Shell = {
          wall: lerpColor(pale, hue(0, 0.6), 0.16),
          roof,
          rib: deep(look, roof, 0.42),
          inside,
          stripe: hue(1, 0.5),
        };
        pen.at(x, ground, domeSize, (spot) => {
          const place: Place = {
            pen: spot,
            look,
            metal,
            own,
            hue,
            wear: (k, change) => ({ ...wearOf(look, crowdAt(row, col, k), k > 4 ? sky : inside, colors.map((color) => toned(look, color, single ? 0.4 : 0.42))), ...change }),
            rich: own[3] < instruments * 1.1,
          };
          story.target(place);
          drawDome(place, story, shell);
        }, 0, turned(row, col));
        // Between the domes: small telescopes, visitors and a lamp
        const beside = shift + (col + 0.5) * ACROSS;
        // The dance in the valley needs the place for itself
        const taken = (storyAt(row, col) === VALLEY && turned(row, col)) || (storyAt(row, col + 1) === VALLEY && !turned(row, col + 1));
        if (!taken && own[4] < instruments * 1.1) pen.at(beside, ground + 0.09, 1, (spot) => {
          const place: Place = {
            pen: spot,
            look,
            metal,
            own,
            hue,
            wear: (k, change) => ({ ...wearOf(look, crowdAt(row, col, k + 20), rock, colors.map((color) => toned(look, color, 0.56))), hat: own[6] < 0.5 ? hatBobble(hue(k, 0.6), pale) : undefined, ...change }),
            rich: true,
          };
          if (own[5] < 0.6) {
            for (const foot of [-0.05, 0.01, 0.07]) spot.line(metal.wood, 0.012, [0.01, -0.17], [foot, 0]);
            spot.at(0.01, -0.19, 0.42, (scope) => drawScope(scope, metal, own[5] < 0.3 ? 'long' : 'short', hue(2, 0.6), 0.5), -2.5);
            person(place, 0.13, 0, 0, { neck: [-0.05, -0.75], hands: [[-0.16, -0.56], [-0.1, -0.5]], face: -0.75, nod: -0.1 }, { size: 0.86 });
          } else {
            person(place, -0.06, 0, 0, { hands: [[-0.1, -0.48], [0.16, -0.84]], face: 0.3, nod: 0.1, arms: [1, -1] }, { size: 0.9 });
            person(place, 0.07, 0.01, 1, { hands: [[-0.1, -0.5], [0.12, -0.6]], face: 0.4 }, { size: 0.7 });
          }
        }, 0, own[7] < 0.5);
      }
    }
    ctx.restore();
  },
};
