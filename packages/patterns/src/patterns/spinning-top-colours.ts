import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'topSize', label: 'Top Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spin', label: 'Spin', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'patterns', label: 'Patterns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

const hatNight = (color: string, ball: string, side = 1) => (head: Pen) => {
  head.form(color, (c) => {
    c.moveTo(-side * 1.02, -0.36);
    c.bezierCurveTo(-side * 0.9, -1.5, side * 0.2, -1.95, side * 1.5, -1.2);
    c.quadraticCurveTo(side * 1.74, -0.8, side * 1.6, -0.3);
    c.quadraticCurveTo(side * 1.3, -0.9, side * 1.02, -0.36);
    c.quadraticCurveTo(0, -0.62, -side * 1.02, -0.36);
  });
  head.limb(light(head.look, color, 0.5), [[-1, -0.38], [0, -0.58], [1, -0.38]], [0.15, 0.15, 0.15]);
  head.ball(ball, side * 1.62, -0.16, 0.26);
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

// ── What is painted on the tops, on a disc with a radius of one ─────────

/** What the eye makes of colours that pass by quickly: their light is added, not their paint */
function whirled(colors: readonly string[]): string {
  const sum = [0, 0, 0];
  for (const color of colors) hexToRgb(color).forEach((part, i) => (sum[i] += part * part));
  return `#${sum.map((part) => Math.round(Math.sqrt(part / colors.length)).toString(16).padStart(2, '0')).join('')}`;
}

interface Design {
  /** Which colour lies at a place, for the disc at rest */
  at: (r: number, turn: number) => number;
  paint: (pen: Pen, colors: readonly string[]) => void;
}

const sector = (pen: Pen, color: string, r: number, from: number, to: number) => pen.form(color, (c) => {
  c.moveTo(0, 0);
  c.arc(0, 0, r, from, to);
  c.closePath();
}, 0);

/** Rings of sectors from the rim inwards: [outer radius, number of sectors, colours in turn] */
type Band = readonly [number, number, readonly number[]];
const banded = (bands: readonly Band[]): Design => ({
  at: (r, turn) => {
    const [, count, order] = [...bands].reverse().find(([outer]) => r <= outer) ?? bands[0];
    return order[Math.floor((wrap(turn, TAU) / TAU) * count) % order.length];
  },
  paint: (pen, colors) => {
    for (const [outer, count, order] of bands) for (let i = 0; i < count; i++) sector(pen, colors[order[i % order.length]], outer, (i / count) * TAU, ((i + 1) / count) * TAU + 0.01);
  },
});

/** Leaves of colour 1 on colour 0. `wide` says how much of its share a leaf fills at a radius. */
const leaved = (count: number, wide: (r: number) => number, bend: number, middle: number): Design => {
  const part = TAU / count;
  const bent = (r: number) => bend * r;
  return {
    at: (r, turn) => (r < middle ? 2 : Math.abs(wrap(turn - bent(r) + part / 2, part) - part / 2) < (wide(r) * part) / 2 ? 1 : 0),
    paint: (pen, colors) => {
      pen.disc(colors[0], 0, 0, 1);
      const steps = 14;
      for (let k = 0; k < count; k++) pen.form(colors[1], (c) => {
        for (let i = 0; i <= steps; i++) c.lineTo(...polar(i / steps, k * part + bent(i / steps) - (wide(i / steps) * part) / 2));
        for (let i = steps; i >= 0; i--) c.lineTo(...polar(i / steps, k * part + bent(i / steps) + (wide(i / steps) * part) / 2));
      }, 0);
      pen.disc(colors[2], 0, 0, middle);
    },
  };
};

/** Discs of the given size on a circle: [radius of the circle, size, number, colour] */
type Beads = readonly [number, number, number, number];
const beaded = (circles: readonly Beads[]): Design => ({
  at: (r, turn) => {
    const [x, y] = polar(r, turn);
    for (const [away, size, count, color] of circles) for (let i = 0; i < count; i++) {
      const [bx, by] = polar(away, (i / count) * TAU);
      if (Math.hypot(x - bx, y - by) < size) return color;
    }
    return 0;
  },
  paint: (pen, colors) => {
    pen.disc(colors[0], 0, 0, 1);
    for (const [away, size, count, color] of circles) for (let i = 0; i < count; i++) pen.disc(colors[color], ...polar(away, (i / count) * TAU), size);
  },
});

const striped: Design = {
  at: (r, turn) => [1, 0, 2, 0, 1, 0, 2, 0][wrap(Math.floor(r * Math.cos(turn) * 4 + 4), 8)],
  paint: (pen, colors) => pen.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
    [1, 0, 2, 0, 1, 0, 2, 0].forEach((color, i) => pen.flat(colors[color], -1 + i / 4, -1, 0.26, 2));
  }),
};

/** A plain rim keeps its colour while the rest turns into something else */
const rimmed = (inner: Design, color: number, from = 0.84): Design => ({
  at: (r, turn) => (r > from ? color : inner.at(r / from, turn)),
  paint: (pen, colors) => {
    pen.disc(colors[color], 0, 0, 1);
    pen.at(0, 0, from, (p) => inner.paint(p, colors));
  },
});

const DESIGNS: readonly Design[] = [
  banded([[1, 8, [0, 1]], [0.78, 1, [2]], [0.62, 6, [3, 1]], [0.36, 1, [0]]]),
  rimmed(leaved(6, (r) => Math.sin(Math.PI * Math.min(1, r)) * 0.95, 0, 0.2), 3),
  rimmed(striped, 3, 0.88),
  banded([[1, 1, [1]], [0.86, 12, [0, 2]], [0.66, 1, [3]], [0.54, 8, [1, 0]], [0.32, 1, [2]]]),
  rimmed(leaved(5, (r) => Math.max(0, Math.min(1, (0.96 - r) / 0.55)), 0, 0.22), 2),
  rimmed(leaved(4, (r) => 0.24 + r * 0.45, 1.9, 0.24), 1, 0.9),
  beaded([[0.72, 0.2, 7, 1], [0.34, 0.15, 4, 2]]),
  banded([[1, 3, [0, 1, 2]], [0.6, 1, [2]], [0.46, 3, [3, 0, 1]], [0.22, 1, [1]]]),
  rimmed(leaved(8, (r) => (r > 0.55 ? 0.75 : 0.25), 0, 0.24), 0),
];
const TWO_COLOURS = banded([[1, 1, [0]], [0.88, 2, [0, 1]], [0.26, 1, [1]]]);

/** Rings that are really what the colours of the disc at rest add up to */
function drawWhirl(pen: Pen, { at }: Design, colors: readonly string[]) {
  const steps = 12;
  let last = '';
  for (let i = steps; i > 0; i--) {
    const seen = whirled(Array.from({ length: 60 }, (_, k) => colors[at((i - 0.5) / steps, (k / 60) * TAU)]));
    if (seen !== last) pen.disc(seen, 0, 0, i / steps);
    last = seen;
  }
}

function drawBird(pen: Pen, color: string, line: string) {
  pen.facet(color, [-0.3, 0.04], [-0.66, 0.2], [-0.34, -0.12]);
  pen.blob(color, [[-0.36, -0.02], [0, -0.22], [0.26, -0.3], [0.36, -0.04], [0.12, 0.24], [-0.2, 0.18]], 0);
  pen.disc(color, 0.28, -0.24, 0.2);
  pen.facet(line, [0.44, -0.32], [0.66, -0.22], [0.45, -0.16]);
  pen.disc(line, 0.32, -0.29, 0.045);
  pen.curve(line, 0.05, [[-0.2, -0.04], [0, 0.08], [0.18, -0.04]]);
}

function drawCage(pen: Pen, color: string) {
  pen.stroke(color, 0.065, (c) => {
    c.moveTo(-0.5, 0.46);
    c.lineTo(-0.5, -0.1);
    c.bezierCurveTo(-0.46, -0.78, 0.46, -0.78, 0.5, -0.1);
    c.lineTo(0.5, 0.46);
  });
  for (const x of [-0.25, 0, 0.25]) pen.line(color, 0.045, [x, 0.46], [x, -0.56 + Math.abs(x) * 0.4]);
  pen.line(color, 0.11, [-0.58, 0.48], [0.58, 0.48]);
  pen.arc(color, 0.05, 0, -0.7, 0.09, 0, TAU);
}

// ── The tops themselves: the disc has a radius of one, the tip stands at the origin ─────────

interface Top {
  design: Design | 'bird';
  colors: readonly string[];
  wood: string;
  soft: string;
}

const FLAT = 0.52;
const RISE = Math.sqrt(1 - FLAT * FLAT);
/** Height of the disc over the tip */
const LEGS = 1.12;

function drawFace(pen: Pen, { design, colors, soft }: Top, moving: boolean, turn: number) {
  const { look } = pen;
  if (design === 'bird') {
    pen.disc(colors[2], 0, 0, 1);
    pen.disc(lerpColor(look.pale, colors[2], 0.12), 0, 0, 0.88);
    if (moving) {
      pen.at(0, 0.12, 0.72, (p) => drawBird(p, colors[0], look.ink));
      pen.at(0, 0.12, 1.12, (p) => drawCage(p, deep(look, colors[1], 0.2)));
    } else {
      pen.at(-0.42, 0.02, 0.56, (p) => drawBird(p, colors[0], look.ink));
      pen.at(0.42, 0.05, 0.62, (p) => drawCage(p, deep(look, colors[1], 0.2)));
    }
  } else if (moving) drawWhirl(pen, design, colors);
  else pen.at(0, 0, 1, (p) => design.paint(p, colors), turn);
  if (moving) for (const [r, from, long] of [[0.93, 2.7, 0.9], [0.66, 3.3, 0.7], [0.8, 0.1, 0.6]]) pen.arc(withAlpha(soft, 0.6), 0.055, 0, 0, r, from, from + long);
}

/** Stands on its tip and turns */
function drawSpinning(pen: Pen, top: Top, lean: number, floor: string, dusk: string) {
  const { wood, soft } = top;
  const { look } = pen;
  const body = light(look, top.colors[3], 0.12);
  const peg = top.design === 'bird' ? 0.4 : 1;
  pen.disc(dusk, 0.3 + lean * 1.1, -0.06, 0.92, 0.36, lean * 0.12);
  pen.at(0, 0, 1, (p) => {
    p.form(body, (c) => {
      c.moveTo(-0.94, -LEGS * RISE + 0.12);
      c.quadraticCurveTo(-0.5, -0.24, 0, 0);
      c.quadraticCurveTo(0.5, -0.24, 0.94, -LEGS * RISE + 0.12);
      c.closePath();
    });
    p.facet(deep(look, body, 0.3), [0.14, -0.4], [0.92, -LEGS * RISE + 0.2], [0.5, -0.32], [0, -0.01]);
    p.facet(wood, [-0.2, -0.12], [0.2, -0.12], [0, 0.01]);
    p.at(0, -LEGS * RISE, 1, (disc) => {
      disc.ball(deep(look, top.colors[0], 0.4), 0, 0.075, 1, FLAT);
      disc.ball(top.colors[0], 0, 0, 1, FLAT);
      pen.ctx.save();
      pen.ctx.scale(1, FLAT);
      drawFace(disc, top, true, 0);
      pen.ctx.restore();
      disc.limb(wood, [[0, 0], [0, -0.55 * peg]], [0.1 * peg ** 0.5, 0.075 * peg ** 0.5]);
      disc.ball(light(look, wood, 0.4), 0, -0.57 * peg, 0.1 * peg ** 0.5, 0.07 * peg ** 0.5);
    });
    // Soft arcs round the rim
    for (const [r, side] of [[1.17, -1], [1.32, -1], [1.17, 1], [1.32, 1]]) p.stroke(lerpColor(soft, floor, 0.35), 0.055, (c) => c.ellipse(0, -LEGS * RISE, r, r * FLAT, 0, side > 0 ? -0.5 : Math.PI - 0.32 - (r - 1) * 0.4, side > 0 ? 0.32 + (r - 1) * 0.4 : Math.PI + 0.5));
  }, lean);
}

/** Lies on its side and shows what is painted on it */
function drawResting(pen: Pen, top: Top, lean: number, dusk: string) {
  const { wood } = top;
  const { look } = pen;
  const side = lean < 0 ? -1 : 1;
  pen.disc(dusk, side * 0.24, -0.02, 1.02, 0.26);
  pen.at(0, -0.9, 0.96, (p) => {
    p.form(light(look, top.colors[3], 0.12), (c) => {
      c.moveTo(0.1, -0.86);
      c.quadraticCurveTo(0.9, -0.5, 1.25, 0);
      c.quadraticCurveTo(0.9, 0.5, 0.1, 0.86);
      c.closePath();
    });
    p.ball(deep(look, top.colors[0], 0.4), 0.09, 0, 0.88, 0.97);
    p.ball(top.colors[0], 0, 0, 0.88, 0.97);
    pen.ctx.save();
    pen.ctx.scale(0.88, 0.97);
    pen.ctx.rotate(-Math.abs(lean));
    drawFace(p, top, false, top.design === 'bird' ? 0 : lean * 4);
    pen.ctx.restore();
    p.limb(wood, [[0, 0], [-0.3, 0.04]], [0.1, 0.085]);
    p.ball(light(look, wood, 0.4), -0.31, 0.04, 0.085, 0.1);
  }, Math.abs(lean), side < 0);
}

// ── Everybody else ─────────

interface Scene {
  pen: Pen;
  look: Look;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  tint: (k: number, level: number) => string;
  /** The big one, its twin at rest and smaller ones: place, radius and how it leans */
  spin: (x: number, y: number, r: number, k: number, lean?: number) => boolean;
  rest: (x: number, y: number, r: number, k: number, lean?: number) => void;
  topSize: number;
  dusk: string;
  wood: string;
  fur: string;
}

const HIGH = 0.62;

function person({ pen, wear, dusk }: Scene, x: number, y: number, k: number, pose: Partial<Pose>, { size = 1, change, extra, mirror = false, turn = 0 }: { size?: number; change?: Partial<Wear>; extra?: Extras; mirror?: boolean; turn?: number } = {}) {
  const grown = wear(k, change);
  const lying = (pose.hip?.[1] ?? -0.46) > -0.2;
  pen.disc(dusk, x + (lying ? (mirror ? 0.12 : -0.12) * size : 0.03), y, (lying ? 0.32 : 0.15) * size, 0.035 * size + 0.01);
  pen.at(x, y, HIGH * size, (p) => drawPerson(p, size < 0.8 ? young(grown) : grown, posed(pose), extra), turn, mirror);
}

/** On the belly, chin in the hands, feet in the air */
const FLOOR: Partial<Pose> = { hip: [-0.36, -0.09], neck: [-0.02, -0.24], hands: [[0.12, -0.25], [0.09, -0.24]], feet: [[-0.62, -0.4], [-0.72, -0.3]], arms: [-1, -1], legs: [1, 1], face: 0.9, nod: -0.85 };
/** The same, but on the elbows and one hand stretched out */
const REACH: Partial<Pose> = { ...FLOOR, hands: [[0.13, -0.02], [0.3, -0.16]], mood: 'open' };
const SQUAT: Partial<Pose> = { hip: [-0.1, -0.24], neck: [0.03, -0.54], hands: [[0.2, -0.3], [0.32, -0.3]], feet: [[-0.06, 0], [0.08, 0]], legs: [-1, -1], face: 0.9, nod: 0.1 };
const KNEEL: Partial<Pose> = { hip: [0, -0.24], neck: [0, -0.56], hands: [[-0.1, -0.2], [0.1, -0.2]], feet: [[-0.13, -0.01], [0.13, -0.01]], face: 0 };

function drawGlass(pen: Pen, drink: string, straw: string, tip = 0) {
  const { look } = pen;
  pen.at(0, 0, 1, (p) => {
    p.line(straw, 0.02, [0.02, -0.08], [0.09, -0.27]);
    p.form(withAlpha(look.pale, 0.62), (c) => {
      c.moveTo(-0.07, -0.2);
      c.lineTo(-0.052, 0);
      c.lineTo(0.052, 0);
      c.lineTo(0.07, -0.2);
      c.closePath();
    }, 0.012, look.ink);
    p.facet(drink, [-0.062, -0.13], [-0.05, -0.008], [0.05, -0.008], [0.062, -0.13]);
    p.line(look.pale, 0.014, [-0.035, -0.11], [-0.028, -0.03]);
  }, tip);
}

interface Act {
  /** Middle and radius of the round rug */
  rug: readonly [number, number, number];
  draw: (scene: Scene) => void;
}

const SCENES: readonly Act[] = [
  // Nose to nose with it
  { rug: [0.12, 0.1, 0.62], draw: (scene) => {
    scene.rest(0.6, -0.1, 0.17, 0, 0.5);
    scene.spin(0.12, 0.1, 0.38, 0, 0.05);
    person(scene, -0.4, 0.26, 0, { ...FLOOR, mood: 'open' }, { size: 0.79 });
    person(scene, 0.62, 0.34, 1, FLOOR, { size: 0.79, mirror: true });
    scene.spin(0.2, 0.42, 0.11, 2, -0.14);
  } },
  // One staggers through the glasses
  { rug: [0.05, 0.36, 0.86], draw: (scene) => {
    const { pen, tint, look, dusk, wood } = scene;
    person(scene, -0.3, -0.12, 0, { hands: [[-0.2, -0.92], [0.2, -0.92]], face: 0.3, mood: 'open', arms: [-1, 1] });
    pen.disc(dusk, 0.12, 0.34, 0.72, 0.14);
    for (const x of [-0.42, 0.52]) pen.limb(deep(look, wood, 0.3), [[x, 0.05], [x * 1.12, 0.34]], [0.035, 0.024]);
    pen.ball(deep(look, wood, 0.25), 0.05, 0.11, 0.72, 0.21);
    pen.ball(wood, 0.05, 0.06, 0.72, 0.21);
    pen.disc(light(look, wood, 0.16), 0.05, 0.05, 0.6, 0.155);
    // Its way over the table
    pen.curve(lerpColor(look.pale, wood, 0.2), 0.016, [[-0.5, 0.06], [-0.32, 0.14], [-0.2, 0.04], [-0.04, 0.15], [0.12, 0.09]]);
    pen.disc(withAlpha(tint(1, 0.6), 0.85), 0.5, 0.13, 0.15, 0.04);
    pen.at(0.44, 0.13, 1, (p) => drawGlass(p, tint(1, 0.6), tint(2, 0.5), 1.32));
    pen.at(-0.44, 0.07, 1, (p) => drawGlass(p, tint(2, 0.6), tint(0, 0.5)));
    pen.at(-0.17, 0.0, 1, (p) => drawGlass(p, tint(0, 0.62), tint(1, 0.5), -0.24));
    scene.spin(0.15, 0.1, 0.2, 0, 0.36);
    scene.rest(0.72, 0.42, 0.16, 0, -0.4);
  } },
  // This one sleeps upright
  { rug: [0.1, 0.16, 0.62], draw: (scene) => {
    const { pen, tint, look } = scene;
    person(scene, -0.5, 0.12, 0, { ...SQUAT, hands: [[0.12, -0.24], [0.13, -0.545]], arms: [1, 1], mood: 'calm' }, { size: 0.95 });
    const awake = !scene.spin(0.1, 0.16, 0.4, 0, 0);
    if (!awake) pen.at(0.1, 0.16 - 0.4 * scene.topSize * (LEGS * RISE + 0.5), 0.095, hatNight(tint(1, 0.5), look.pale), 0, false, 0.1);
    person(scene, 0.6, 0.32, 1, { ...FLOOR, mood: 'shut' }, { size: 0.72, mirror: true });
    scene.rest(0.62, -0.12, 0.16, 0, 0.4);
  } },
  // The bird and its cage
  { rug: [0.02, 0.2, 0.64], draw: (scene) => {
    person(scene, 0.62, 0.06, 0, { hands: [[-0.14, -0.44], [0.3, -0.5]], neck: [0.04, -0.77], face: 0.8, nod: 0.25, mood: 'laugh', arms: [-1, 1] }, { mirror: true });
    scene.spin(0.02, 0.2, 0.42, -1, 0.04);
    scene.rest(-0.62, 0.3, 0.21, -1, -0.32);
    scene.spin(0.6, 0.38, 0.12, 2, 0.2);
  } },
  // Off the string
  { rug: [0.24, 0.2, 0.56], draw: (scene) => {
    const { pen, look } = scene;
    const string = lerpColor(look.pale, scene.wood, 0.25);
    person(scene, -0.52, 0.16, 0, { hands: [[-0.2, -0.56], [0.32, -0.62]], neck: [0.05, -0.77], feet: [[-0.16, 0], [0.16, 0]], face: 0.8, nod: 0.15, arms: [-1, 1] });
    pen.curve(string, 0.014, [[-0.32, -0.22], [-0.16, -0.34], [-0.04, -0.14], [0.08, -0.28], [0.2, -0.2]]);
    scene.spin(0.24, 0.2, 0.35, 0, 0.16);
    scene.rest(-0.18, 0.4, 0.15, 0, 0.45);
    person(scene, 0.62, 0.4, 1, REACH, { size: 0.79, mirror: true });
  } },
  // Small ones between two fingers
  { rug: [0.05, 0.18, 0.6], draw: (scene) => {
    person(scene, -0.56, 0.08, 0, { ...SQUAT, hands: [[0.14, -0.24], [0.34, -0.22]], mood: 'smile' });
    scene.spin(-0.24, 0.1, 0.13, 0, -0.06);
    scene.spin(0.02, 0.32, 0.22, 1, 0.1);
    scene.spin(0.24, -0.02, 0.2, 2, -0.12);
    scene.rest(-0.42, 0.4, 0.15, 1, 0.4);
    person(scene, 0.64, 0.2, 1, { ...KNEEL, mood: 'laugh', hands: [[-0.16, -0.42], [0.16, -0.42]] }, { size: 0.76 });
  } },
  // It has made the cat quite dizzy
  { rug: [-0.2, 0.18, 0.58], draw: (scene) => {
    const { pen, look, fur } = scene;
    scene.spin(-0.2, 0.18, 0.38, 0, -0.1);
    pen.disc(scene.dusk, 0.44, 0.22, 0.17, 0.035);
    pen.at(0.44, 0.22, 0.4, (p) => drawCat(p, fur, look.ink, 'sit', -0.35), 0, true, 0.03);
    for (const [x, y] of [[0.28, -0.29], [0.41, -0.34], [0.54, -0.29]]) pen.at(x, y, 0.035, (p) => p.poly(near(look, 46, 0.76), Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.45 : 1, (i / 10) * TAU - Math.PI / 2))), 0, false, 0.2);
    person(scene, -0.56, 0.4, 0, FLOOR, { size: 0.79 });
    scene.rest(0.7, 0.42, 0.17, 0, -0.5);
    scene.spin(0.72, -0.06, 0.14, 3, 0.1);
  } },
  // She turns as well
  { rug: [0.3, 0.16, 0.56], draw: (scene) => {
    const { pen, wear } = scene;
    const dress = wear(0, { legs: 'gown', beard: 0, cloth: 0 });
    pen.disc(scene.dusk, -0.3, 0.2, 0.32, 0.07);
    pen.at(-0.36, 0.2, 0.7, (p) => {
      drawPerson(p, { ...dress, legs: 'trousers', low: dress.skin }, posed({ hands: [[-0.3, -0.9], [0.3, -0.9]], feet: [[-0.03, 0], [0.05, -0.06]], face: 0, mood: 'laugh', arms: [1, -1] }));
      const tones = [dress.low, whirled([dress.low, dress.trim]), dress.trim, whirled([dress.trim, dress.top]), dress.top];
      tones.forEach((tone, i) => p.ball(tone, 0, -0.3 - i * 0.045, 0.38 - i * 0.068, 0.135 - i * 0.02));
    });
    scene.spin(0.32, 0.16, 0.34, 0, 0.08);
    person(scene, 0.62, 0.42, 1, FLOOR, { size: 0.79, mirror: true });
    scene.rest(-0.62, 0.4, 0.17, 0, 0.4);
  } },
];

const ACROSS = 1.72;
const DOWN = 1.02;

// scheme-mode: semantic — a quiet floor from the background, the tops from the foreground colours
export const spinningTopColours: PatternGenerator = {
  name: 'spinning-top-colours',
  displayName: 'Spinning Top Colours',
  description:
    'Spinning tops change as they turn: stripes become rings, two colours make a third, and a painted bird gets into its cage. One sleeps upright, one staggers through the glasses, and children lie on the floor to see it at eye level.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const topSize = getParam(options, paramDefs, 'topSize');
    const spinning = getParam(options, paramDefs, 'spin');
    const patterns = getParam(options, paramDefs, 'patterns');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.48, 90);
    const [slideX, slideY, hue, first, step] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 5, 7], step);
    const cellAt = forkPlaces(rand);
    const topAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    const start = Math.floor(hue * brights.length);
    const floor = night ? lerpColor(bg, brights[start], single ? 0.1 : 0.16) : lerpColor(bg, brights[start], single ? 0.12 : 0.2);
    const board = lerpColor(floor, night ? pale : ink, 0.055);
    const dusk = night ? lerpColor(floor, ink, 0.55) : deep(look, floor, 0.24);
    const wood = single ? toned(look, brights[0], 0.62) : lerpColor(near(look, 32, 0.6), pale, 0.18);
    const fur = lerpColor(near(look, 28, 0.58), pale, 0.12);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * 0.4];
    pen.flat(floor, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [top, bottom] = [Math.floor((-halfY - offY - 0.6) / DOWN), Math.ceil((halfY - offY + 0.9) / DOWN)];

    // Boards, quiet enough to lie on
    for (let row = top * 3; row <= bottom * 3; row++) {
      const y = offY + (row * DOWN) / 3;
      const [gap] = rolls(cellAt(row, 7000), 1);
      pen.flat(board, -halfX - 0.1, y, halfX * 2 + 0.2, 0.012);
      for (let x = Math.floor(-halfX / 2.6) - 1; x <= halfX / 2.6 + 1; x++) pen.flat(board, (x + gap) * 2.6, y - DOWN / 3, 0.012, DOWN / 3);
    }

    for (const layer of ['rugs', 'tops'] as const) for (let row = top; row <= bottom; row++) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const [flip, moveX] = rolls(cellAt(row, col), 2);
        const serial = (col + row * 3) * stride + Math.floor(first * SCENES.length);
        pen.at(shift + col * ACROSS + (moveX - 0.5) * 0.08, offY + row * DOWN, 1, (p) => {
          const act = SCENES[wrap(serial, SCENES.length)];
          if (layer === 'rugs') {
            const [x, y, r] = act.rug;
            const wool = lerpColor(floor, toned(look, brights[wrap(serial, brights.length)], night ? 0.4 : 0.62), night ? 0.36 : 0.42);
            for (const [size, tone] of [[1, wool], [0.88, lerpColor(wool, floor, 0.6)], [0.8, wool], [0.46, lerpColor(wool, floor, 0.3)]] as const) p.disc(tone, x, y, r * size, r * size * 0.42);
            return;
          }
          const topOf = (k: number): { top: Top; own: number[] } => {
            const own = rolls(topAt(row, col, Math.max(0, k)), 5);
            const from = Math.floor(own[0] * brights.length);
            const plain = own[2] > patterns + 0.12;
            const base = toned(look, brights[from % brights.length], night ? 0.58 : 0.48);
            const second = distinct(base, [toned(look, brights[(from + 1) % brights.length], 0.72), toned(look, brights[(from + 2) % brights.length], 0.6), pale, ink], 90);
            const third = distinct(second, [pale, toned(look, brights[(from + 3) % brights.length], 0.34), ink], 90);
            const design = k < 0 ? 'bird' : plain ? TWO_COLOURS : DESIGNS[wrap(serial + k * 4 + Math.floor(own[1] * 3), DESIGNS.length)];
            return { top: { design, colors: [base, second, third, toned(look, brights[(from + 2) % brights.length], 0.44)], wood, soft: pale }, own };
          };
          const scene: Scene = {
            pen: p,
            look,
            wear: (k, change) => ({ ...wearOf(look, wearAt(row, col, k), floor), ...change }),
            tint: (k, level) => toned(look, brights[wrap(serial + k, brights.length)], level),
            spin: (x, y, r, k, lean = 0) => {
              const { top: it, own } = topOf(k);
              const moving = own[3] < spinning + 0.3;
              if (moving && r < 0.28) for (const wide of [1.75, 1.45]) p.stroke(board, 0.02, (c) => c.ellipse(x, y - 0.01, r * wide * topSize, r * wide * topSize * 0.42, 0, 0.35 - wide, 2.9 - wide * 0.4));
              p.at(x, y, r * topSize, (s) => (moving ? drawSpinning(s, it, lean, floor, dusk) : drawResting(s, it, own[4] < 0.5 ? 0.35 : -0.35, dusk)), 0, false, 0.012 / r);
              return moving;
            },
            rest: (x, y, r, k, lean = 0.4) => p.at(x, y, r * topSize, (s) => drawResting(s, topOf(k).top, lean, dusk), 0, false, 0.012 / r),
            topSize,
            dusk,
            wood,
            fur,
          };
          act.draw(scene);
        }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
