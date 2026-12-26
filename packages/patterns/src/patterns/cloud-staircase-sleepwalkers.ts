import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stairSize', label: 'Stair Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clouds', label: 'Clouds', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'sleepers', label: 'Sleepers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── The stairs: solid blocks, with their depth to the upper right ─────────

const STEPS = 7;
const TREAD = 0.13;
const RISE = 0.09;
const LANDING = 0.54;
const RUN = STEPS * TREAD;
/** One flight up, a landing, one flight down, a landing */
const PERIOD = 2 * (RUN + LANDING);
const TOP = STEPS * RISE;
/** The width of the stairs, as it shows on the picture */
const DEPTH: Dot = [0.16, -0.11];
/** So many widths lie between the two zigzags of a row */
const APART = 4;
const THICK = 0.15;

interface Stone {
  /** Seen from above, from the front and from the side */
  light: string;
  middle: string;
  dark: string;
  line: string;
}

/** Corners of the steps of one period, from the lower landing on, as [x, height] */
const PROFILE: readonly Dot[] = [
  [0, 0],
  [LANDING, 0],
  ...Array.from({ length: STEPS }, (_, i): Dot[] => [[LANDING + i * TREAD, (i + 1) * RISE], [LANDING + (i + 1) * TREAD, (i + 1) * RISE]]).flat(),
  [LANDING * 2 + RUN, TOP],
  ...Array.from({ length: STEPS }, (_, i): Dot[] => [[LANDING * 2 + RUN + i * TREAD, TOP - (i + 1) * RISE], [LANDING * 2 + RUN + (i + 1) * TREAD, TOP - (i + 1) * RISE]]).flat(),
];

/** One period of a zigzag, with its lower landing at the origin */
function drawZigzag(pen: Pen, stone: Stone, rail: string | null) {
  const { light: high, middle, dark, line } = stone;
  const [dx, dy] = DEPTH;
  const rim = 0.007;
  // Treads and risers
  for (let i = 0; i < PROFILE.length - 1; i++) {
    const [[ax, ah], [bx, bh]] = [PROFILE[i], PROFILE[i + 1]];
    if (ah === bh && bx > ax) pen.form(high, (c) => {
      c.moveTo(ax, -ah);
      c.lineTo(bx, -ah);
      c.lineTo(bx + dx, -ah + dy);
      c.lineTo(ax + dx, -ah + dy);
      c.closePath();
    }, rim, line);
    else if (bh < ah) pen.form(dark, (c) => {
      c.moveTo(ax, -ah);
      c.lineTo(ax + dx, -ah + dy);
      c.lineTo(ax + dx, -bh + dy);
      c.lineTo(ax, -bh);
      c.closePath();
    }, rim, line);
  }
  if (rail) {
    // On the far side, so that nobody is hidden
    const at = (x: number, h: number): Dot => [x + dx * 0.92, -h + dy * 0.92];
    const [a, b, c, d] = [LANDING - 0.02, LANDING + RUN, LANDING * 2 + RUN, LANDING * 2 + RUN * 2];
    for (let i = 0; i <= STEPS; i += 1) {
      const h = Math.min(TOP, i * RISE + RISE);
      pen.line(rail, 0.012, at(a + i * TREAD + TREAD * 0.5, h), at(a + i * TREAD + TREAD * 0.5, h + 0.19));
      pen.line(rail, 0.012, at(c + i * TREAD - TREAD * 0.5, TOP - i * RISE), at(c + i * TREAD - TREAD * 0.5, TOP - i * RISE + 0.19));
    }
    pen.line(rail, 0.024, at(a - 0.06, 0.2), at(b, TOP + 0.2), at(c, TOP + 0.2), at(d + 0.04, 0.2));
  }
  // The front, in one piece
  const under = (c: Ctx) => {
    c.moveTo(0, 0);
    for (const [x, h] of PROFILE) c.lineTo(x, -h);
    c.lineTo(PERIOD, 0);
    c.lineTo(PERIOD, THICK);
    c.lineTo(LANDING * 2 + RUN * 2 - 0.05, THICK);
    c.lineTo(LANDING * 2 + RUN - 0.05, THICK - TOP);
    c.lineTo(LANDING + RUN + 0.05, THICK - TOP);
    c.lineTo(LANDING + 0.05, THICK);
    c.lineTo(0, THICK);
    c.closePath();
  };
  pen.form(middle, under, rim, line);
  pen.clip(under, () => {
    for (let i = 0; i < PROFILE.length - 1; i++) {
      const [[ax, ah], [bx, bh]] = [PROFILE[i], PROFILE[i + 1]];
      if (ah !== bh) pen.line(withAlpha(line, 0.35), 0.006, [bh > ah ? bx : ax, -Math.min(ah, bh)], [bh > ah ? bx : ax, -Math.min(ah, bh) + 0.4]);
    }
    pen.stroke(withAlpha(dark, 0.75), 0.045, (c) => {
      c.moveTo(0, THICK);
      c.lineTo(LANDING + 0.05, THICK);
      c.lineTo(LANDING + RUN + 0.05, THICK - TOP);
      c.lineTo(LANDING * 2 + RUN - 0.05, THICK - TOP);
      c.lineTo(LANDING * 2 + RUN * 2 - 0.05, THICK);
      c.lineTo(PERIOD, THICK);
    });
  });
}

/** From a lower landing in front to an upper landing behind */
function drawCrossing(pen: Pen, { light: high, middle, dark, line }: Stone) {
  const wide = 0.34;
  const [sx, sy] = [(DEPTH[0] * (APART - 1)) / STEPS, (DEPTH[1] * (APART - 1)) / STEPS];
  for (let i = STEPS - 1; i >= 0; i--) {
    const [x, y] = [0.1 + DEPTH[0] + i * sx, DEPTH[1] + i * sy - (i + 1) * RISE];
    pen.form(dark, (c) => {
      c.moveTo(x + wide, y);
      c.lineTo(x + wide + sx, y + sy);
      c.lineTo(x + wide + sx, y + sy + 0.24);
      c.lineTo(x + wide, y + 0.24);
      c.closePath();
    }, 0.007, line);
    pen.form(high, (c) => {
      c.moveTo(x, y);
      c.lineTo(x + wide, y);
      c.lineTo(x + wide + sx, y + sy);
      c.lineTo(x + sx, y + sy);
      c.closePath();
    }, 0.007, line);
    pen.form(middle, (c) => c.rect(x, y, wide, 0.24), 0.007, line);
  }
}

// ── Clouds, moon and what is up there ─────────

function drawCloud(pen: Pen, color: string, shade: string, wide: number, own: readonly number[]) {
  const trace = (c: Ctx) => {
    c.moveTo(-wide, 0);
    c.arc(-wide * 0.74, -wide * 0.14, wide * (0.2 + own[0] * 0.06), Math.PI * 0.75, Math.PI * 1.62);
    c.arc(-wide * 0.3, -wide * 0.3, wide * (0.27 + own[1] * 0.08), Math.PI * 0.98, Math.PI * 1.72);
    c.arc(wide * 0.22, -wide * 0.34, wide * (0.31 + own[2] * 0.07), Math.PI * 1.12, Math.PI * 1.9);
    c.arc(wide * 0.72, -wide * 0.13, wide * (0.21 + own[3] * 0.06), Math.PI * 1.3, Math.PI * 0.32);
    c.lineTo(wide * 0.9, wide * 0.05);
    c.quadraticCurveTo(0, wide * 0.12, -wide * 0.88, wide * 0.05);
    c.closePath();
  };
  pen.form(color, trace, 0);
  pen.clip(trace, () => {
    pen.disc(shade, wide * 0.2, wide * 0.2, wide * 1.1, wide * 0.24);
    pen.arc(shade, wide * 0.045, wide * 0.24, -wide * 0.3, wide * 0.2, Math.PI * 1.15, Math.PI * 1.7);
    pen.arc(shade, wide * 0.045, -wide * 0.32, -wide * 0.24, wide * 0.17, Math.PI * 1.1, Math.PI * 1.6);
  });
}

/** The moon sleeps too, but it holds on to something. */
function drawMoon(pen: Pen, color: string, line: string, blush: string, cap: string, ball: string) {
  for (const [r, a] of [[0.46, 0.14], [0.4, 0.2]]) pen.disc(withAlpha(color, a), 0, 0, r);
  pen.ball(color, 0, 0, 0.32, 0.32, 0, 0.008);
  for (const [x, y, r] of [[-0.2, 0.1, 0.04], [0.21, -0.03, 0.03], [0.1, 0.21, 0.035]]) pen.disc(lerpColor(color, line, 0.12), x, y, r);
  for (const side of [-1, 1]) {
    pen.arc(line, 0.014, side * 0.1, -0.02, 0.05, 0.15, Math.PI - 0.15);
    pen.disc(blush, side * 0.17, 0.075, 0.042, 0.028);
  }
  pen.arc(line, 0.014, 0, 0.09, 0.04, 0.15 * Math.PI, 0.85 * Math.PI);
  pen.at(0, 0, 0.32, hatNight(cap, ball), 0, false, 0.03);
}

function drawHorse(pen: Pen, coat: string, mane: string, blanket: string, dots: string) {
  const { look } = pen;
  const far = deep(look, coat, 0.2);
  const hoof = deep(look, coat, 0.6);
  const leg = (x: number, tone: string, bend: number) => {
    pen.limb(tone, [[x, -0.4], [x + bend, -0.2], [x, -0.03]], [0.06, 0.036, 0.03]);
    pen.box(hoof, x - 0.04, -0.05, 0.085, 0.05, [0.02, 0.02, 0, 0]);
  };
  leg(-0.22, far, -0.03);
  leg(0.22, far, 0.03);
  pen.limb(mane, [[-0.4, -0.58], [-0.5, -0.4], [-0.47, -0.16]], [0.03, 0.055, 0.015]);
  // The back hangs through, the head hangs down
  pen.limb(coat, [[0.24, -0.52], [0.42, -0.5], [0.52, -0.36]], [0.13, 0.095, 0.07]);
  pen.blob(coat, [[-0.4, -0.62], [-0.2, -0.6], [0, -0.55], [0.22, -0.63], [0.36, -0.52], [0.3, -0.33], [0, -0.27], [-0.32, -0.31], [-0.44, -0.46]]);
  leg(-0.32, coat, -0.03);
  leg(0.3, coat, 0.03);
  const cloth: Dot[] = [[-0.24, -0.62], [0, -0.57], [0.14, -0.61], [0.16, -0.34], [-0.04, -0.3], [-0.25, -0.33]];
  pen.blob(blanket, cloth);
  pen.clip((c) => traceSmooth(c, cloth), () => {
    for (let i = 0; i < 12; i++) pen.disc(dots, -0.2 + (i % 4) * 0.11, -0.54 + Math.floor(i / 4) * 0.1, 0.022);
  });
  pen.poly(coat, [[0.44, -0.46], [0.42, -0.58], [0.52, -0.48]]);
  pen.blob(coat, [[0.44, -0.46], [0.56, -0.46], [0.63, -0.3], [0.67, -0.17], [0.6, -0.1], [0.53, -0.14], [0.46, -0.3]]);
  pen.arc(look.ink, 0.017, 0.555, -0.35, 0.03, 0.2, Math.PI - 0.1);
  pen.disc(look.ink, 0.63, -0.16, 0.011);
  pen.limb(mane, [[0.3, -0.64], [0.4, -0.56], [0.45, -0.42]], [0.03, 0.05, 0.02]);
  pen.limb(mane, [[0.47, -0.5], [0.55, -0.42]], [0.03, 0.02]);
}

// ── People in pyjamas ─────────

interface Dream {
  pen: Pen;
  look: Look;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  tint: (k: number, level: number) => string;
  wood: string;
  steel: string;
  cloud: string;
  shade: string;
}

const HIGH = 0.43;
const SLEEP: Pose = posed({ neck: [0.02, -0.78], hands: [[0.28, -0.72], [0.31, -0.68]], feet: [[-0.13, -0.02], [0.13, 0]], face: 0.8, mood: 'sleep', arms: [1, 1], legs: [-1, -1], nod: 0.05 });

function person(dream: Dream, x: number, y: number, k: number, pose: Partial<Pose> = {}, { size = 1, change, extra, turn = 0 }: { size?: number; change?: Partial<Wear>; extra?: Extras; turn?: number } = {}) {
  const grown = dream.wear(k, change);
  const wear = size < 0.8 ? young(grown) : grown;
  const full = posed(pose, SLEEP);
  dream.pen.at(x, y, HIGH * size, (p) => {
    drawPerson(p, wear, full, extra);
    // The pattern goes on over the legs
    if (wear.legs !== 'trousers' || wear.cloth === 0 || p.pixel < 60) return;
    const way = (full.face ?? 1) < 0 ? -1 : 1;
    for (const i of [0, 1] as const) {
      const hip: Dot = [full.hip[0] + (i ? 0.022 : -0.022) * way, full.hip[1]];
      const knee = elbow(hip, full.feet[i], 0.228, 0.222, (full.legs ?? [-1, -1])[i]);
      for (const [a, b, t] of [[hip, knee, 0.4], [hip, knee, 0.85], [knee, full.feet[i], 0.3], [knee, full.feet[i], 0.7]] as const) {
        const [px, py] = between(a, b, t);
        const across = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
        if (wear.cloth === 1) p.line(wear.trim, 0.024, polar(0.034, across, px, py), polar(-0.034, across, px, py));
        else p.disc(wear.trim, px, py, 0.015);
      }
    }
  }, turn);
}

type Held = (dream: Dream) => (pen: Pen) => void;
const HELD = {
  pillow: ({ look, tint }) => (h) => {
    const slip = lerpColor(look.pale, tint(2, 0.7), 0.35);
    h.blob(slip, [[-0.2, -0.19], [0, -0.16], [0.2, -0.2], [0.17, 0], [0.21, 0.19], [0, 0.16], [-0.2, 0.2], [-0.17, 0]]);
    for (const x of [-0.08, 0, 0.08]) h.line(tint(2, 0.55), 0.016, [x, -0.13], [x, 0.13]);
  },
  pan: ({ look, steel }) => (h) => {
    h.line(deep(look, steel, 0.5), 0.034, [0, 0], [0.2, -0.05]);
    h.ball(deep(look, steel, 0.45), 0.34, -0.08, 0.16, 0.055, -0.1);
    h.ball(look.pale, 0.34, -0.1, 0.1, 0.034, -0.1, 0.012);
    h.disc(near(look, 44, 0.7), 0.35, -0.108, 0.042, 0.022, -0.1);
  },
  candle: ({ look, steel }) => (h) => {
    const flame = near(look, 44, 0.76);
    h.disc(withAlpha(flame, 0.28), 0.03, -0.25, 0.16);
    h.ball(steel, 0.03, 0, 0.09, 0.03);
    h.box(look.pale, 0, -0.16, 0.06, 0.16, 0.01);
    h.blob(flame, [[0.03, -0.33], [0.066, -0.23], [0.03, -0.18], [-0.006, -0.23]], 0.014);
  },
  teddy: ({ look }) => (h) => {
    const fur = lerpColor(near(look, 28, 0.5), look.pale, 0.12);
    for (const [x, y] of [[-0.05, 0.3], [0.09, 0.3]]) h.ball(fur, x, y, 0.045, 0.065);
    h.limb(fur, [[0, 0], [0.02, 0.1]], [0.03, 0.04]);
    h.ball(fur, 0.02, 0.2, 0.085, 0.105);
    h.limb(fur, [[0.08, 0.16], [0.14, 0.24]], [0.03, 0.034]);
    for (const x of [-0.05, 0.09]) h.ball(fur, x, 0.0, 0.034);
    h.ball(fur, 0.02, 0.06, 0.08, 0.075);
    h.disc(light(look, fur, 0.5), 0.02, 0.085, 0.034, 0.026);
    for (const x of [-0.01, 0.05]) h.disc(look.ink, x, 0.05, 0.011);
  },
  umbrella: ({ look, tint, wood }) => (h) => {
    const [a, b] = [tint(1, 0.55), distinct(tint(1, 0.55), [tint(3, 0.7), look.pale], 80)];
    h.line(wood, 0.026, [0, 0.1], [0, -0.52]);
    h.form(a, (c) => {
      c.moveTo(-0.36, -0.36);
      c.bezierCurveTo(-0.3, -0.72, 0.3, -0.72, 0.36, -0.36);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.27 - i * 0.18, -0.42, 0.18 - i * 0.18, -0.36);
      c.closePath();
    });
    h.facet(b, [0, -0.62], [-0.17, -0.38], [-0.02, -0.4]);
    h.facet(b, [0, -0.62], [0.17, -0.38], [0.32, -0.42]);
  },
  clock: ({ look, tint }) => (h) => {
    const shell = tint(1, 0.55);
    for (const s of [-1, 1]) h.ball(shell, 0.06 + s * 0.055, -0.17, 0.04);
    h.ball(shell, 0.06, -0.07, 0.105);
    h.disc(look.pale, 0.06, -0.07, 0.078);
    h.line(look.ink, 0.016, [0.06, -0.12], [0.06, -0.07], [0.095, -0.055]);
  },
  brush: ({ look, tint }) => (h) => {
    h.line(tint(2, 0.6), 0.028, [0.06, 0.03], [-0.08, -0.02]);
    h.line(look.pale, 0.03, [-0.09, -0.04], [-0.06, -0.03]);
  },
  bowl: ({ look, tint }) => (h) => {
    h.disc(withAlpha(near(look, 200, 0.7), 0.5), 0.05, -0.07, 0.14);
    h.stroke(look.pale, 0.018, (c) => c.arc(0.05, -0.07, 0.14, -1.1, Math.PI + 1.1));
    h.ball(look.pale, 0.05, -0.195, 0.066, 0.018, 0, 0.012);
    const fish = tint(0, 0.55);
    h.blob(fish, [[0, -0.05], [0.06, -0.09], [0.11, -0.05], [0.06, -0.015]], 0);
    h.facet(fish, [0.01, -0.05], [-0.04, -0.09], [-0.04, -0.01]);
  },
} satisfies Record<string, Held>;

interface Walker {
  pose?: Partial<Pose>;
  held?: Held;
  size?: number;
  /** Drawn behind, with the pen on the ground */
  trail?: (dream: Dream) => void;
  change?: Partial<Wear>;
}

const WALKERS: readonly Walker[] = [
  {},
  { held: HELD.pillow, pose: { hands: [[0.17, -0.6], [0.15, -0.62]] } },
  { held: HELD.pan, pose: { hands: [[0.24, -0.76], [0.2, -0.6]] } },
  { held: HELD.teddy, size: 0.72, pose: { hands: [[0.3, -0.7], [-0.1, -0.42]], arms: [1, -1] } },
  { held: HELD.candle, pose: { hands: [[0.12, -0.5], [0.27, -0.64]] }, change: { legs: 'gown', beard: 0 } },
  {
    // The blanket comes too
    pose: { hands: [[0.3, -0.72], [-0.13, -0.6]], arms: [1, -1] },
    trail: ({ pen, tint, look }) => {
      const wool = tint(2, 0.6);
      const cloth: Dot[] = [[-0.03, -0.27], [-0.1, -0.24], [-0.16, -0.06], [-0.34, 0.0], [-0.38, 0.03], [-0.2, 0.04], [-0.06, 0.0]];
      pen.blob(wool, cloth, 0.01);
      pen.clip((c) => traceSmooth(c, cloth), () => {
        for (const x of [-0.3, -0.22, -0.14]) pen.line(light(look, wool, 0.5), 0.016, [x, 0.06], [x + 0.1, -0.2]);
      });
    },
  },
  { held: HELD.umbrella, pose: { hands: [[-0.1, -0.46], [0.16, -0.72]], arms: [-1, 1] } },
  { held: HELD.brush, pose: { hands: [[-0.06, -0.46], [0.12, -0.8]], arms: [-1, 1] } },
  { held: HELD.clock, pose: { hands: [[0.16, -0.62], [0.19, -0.6]] } },
  { held: HELD.bowl, pose: { hands: [[0.17, -0.6], [0.2, -0.58]] }, change: { legs: 'gown', beard: 0 } },
  { size: 0.74, pose: { hands: [[0.29, -0.76], [0.3, -0.7]] } },
];

interface Story {
  /** Needs the next step as well */
  long?: boolean;
  /** Stands on a landing that is about half a unit wide */
  draw: (dream: Dream) => void;
}

const STORIES: readonly Story[] = [
  { // A door that belongs to no house
    draw: (dream) => {
      const { pen, look, tint, wood } = dream;
      const night = lerpColor(look.ink, near(look, 235, 0.2), 0.5);
      pen.box(wood, 0.02, -0.62, 0.3, 0.62, [0.02, 0.02, 0, 0], 0.01);
      pen.flat(night, 0.05, -0.585, 0.24, 0.585);
      for (const [x, y] of [[0.24, -0.5], [0.2, -0.36], [0.26, -0.24], [0.21, -0.14]]) pen.disc(look.pale, x, y, 0.009);
      const leaf = tint(1, 0.5);
      pen.poly(leaf, [[0.05, -0.585], [0.19, -0.62], [0.19, 0.045], [0.05, 0]], 0.01);
      for (const [y, h] of [[-0.53, 0.2], [-0.27, 0.2]]) pen.poly(deep(look, leaf, 0.2), [[0.075, y], [0.165, y - 0.016], [0.165, y + h + 0.012], [0.075, y + h]], 0.006);
      pen.disc(near(look, 46, 0.76), 0.17, -0.28, 0.014);
      person(dream, -0.16, 0.01, 0, { hands: [[0.24, -0.62], [0.36, -0.68]] });
    },
  },
  { // A child leads a very tired horse
    long: true,
    draw: (dream) => {
      const { pen, look, tint } = dream;
      const coat = lerpColor(look.pale, near(look, 26, 0.5), look.single ? 0.2 : 0.4);
      pen.at(-0.12, 0, 0.62, (p) => drawHorse(p, coat, deep(look, coat, 0.5), tint(1, 0.58), tint(3, 0.78)), 0, false, 0.017);
      pen.curve(tint(2, 0.5), 0.009, [[0.28, -0.13], [0.35, -0.05], [0.4, -0.16]]);
      person(dream, 0.41, 0.01, 0, { hands: [[0.27, -0.72], [-0.05, -0.5]], arms: [1, 1] }, { size: 0.74 });
    },
  },
  { // Somebody irons the edge of a cloud
    draw: (dream) => {
      const { pen, look, tint, steel, cloud, shade } = dream;
      for (const [a, b] of [[0.06, 0.24], [0.24, 0.06]]) pen.line(steel, 0.014, [a, -0.2], [b, 0]);
      pen.box(tint(2, 0.5), -0.03, -0.225, 0.4, 0.03, 0.015, 0.009);
      pen.at(0.27, -0.2, 1, (p) => {
        const wave: Dot[] = [[-0.2, -0.035], [0.02, -0.05], [0.12, -0.13], [0.26, -0.11], [0.31, 0.0], [0.24, 0.1], [0.1, 0.06], [0.06, 0.0], [-0.2, -0.005]];
        p.blob(cloud, wave, 0.009);
        p.curve(shade, 0.018, [[0.08, -0.03], [0.17, 0.02], [0.25, 0.0]]);
      });
      person(dream, -0.13, 0.01, 0, { hands: [[0.15, -0.6], [0.46, -0.6]] }, {
        extra: { held: [null, (h) => {
          h.form(tint(0, 0.5), (c) => {
            c.moveTo(-0.13, 0.05);
            c.quadraticCurveTo(-0.1, -0.06, 0.04, -0.05);
            c.quadraticCurveTo(0.17, -0.02, 0.2, 0.05);
            c.closePath();
          });
          h.line(look.ink, 0.032, [-0.08, -0.08], [0.05, -0.08]);
        }] },
      });
      for (const x of [0.12, 0.17]) pen.curve(look.pale, 0.008, [[x, -0.34], [x + 0.015, -0.38], [x, -0.42], [x + 0.012, -0.46]]);
    },
  },
  { // The cat has the bed for itself
    draw: ({ pen, look, tint, wood }) => {
      pen.box(wood, -0.29, -0.34, 0.035, 0.34, [0.015, 0.015, 0, 0], 0.009);
      pen.box(wood, 0.27, -0.25, 0.035, 0.25, [0.015, 0.015, 0, 0], 0.009);
      pen.box(wood, -0.27, -0.1, 0.56, 0.045, 0, 0.009);
      pen.box(look.pale, -0.25, -0.16, 0.52, 0.065, 0.02, 0.009);
      pen.box(lerpColor(look.pale, tint(2, 0.7), 0.2), -0.25, -0.22, 0.15, 0.07, 0.03, 0.009);
      const quilt = tint(1, 0.55);
      const cover: Dot[] = [[-0.1, -0.18], [0.02, -0.22], [0.2, -0.2], [0.28, -0.17], [0.28, -0.06], [0.1, -0.045], [-0.08, -0.06]];
      pen.blob(quilt, cover, 0.009);
      pen.clip((c) => traceSmooth(c, cover), () => {
        for (let i = 0; i < 10; i++) pen.facet(tint(i % 3 ? 3 : 0, 0.7), ...([[0, -0.03], [0.03, 0], [0, 0.03], [-0.03, 0]] as const).map(([a, b]): Dot => [-0.06 + (i % 5) * 0.08 + a, -0.16 + Math.floor(i / 5) * 0.07 + b]));
      });
      pen.at(0.1, -0.2, 0.27, (cat) => drawCat(cat, near(look, 28, 0.6), look.ink, 'sleep'), 0, true, 0.04);
    },
  },
  { // Rain is made by hand here
    draw: (dream) => {
      const { pen, look, tint, cloud, shade } = dream;
      pen.at(0.24, -0.03, 1, (p) => drawCloud(p, cloud, shade, 0.16, [0.5, 0.2, 0.7, 0.4]));
      for (let i = 0; i < 6; i++) pen.line(near(look, 205, 0.6), 0.009, [0.15 + (i % 3) * 0.045, -0.24 + Math.floor(i / 3) * 0.06], [0.16 + (i % 3) * 0.047, -0.21 + Math.floor(i / 3) * 0.06]);
      person(dream, -0.13, 0.01, 0, { hands: [[0.14, -0.6], [0.28, -0.66]] }, {
        change: { legs: 'gown', beard: 0 },
        extra: { held: [null, (h) => {
          const can = tint(1, 0.52);
          h.limb(can, [[0.12, 0.02], [0.24, 0], [0.34, 0.06]], [0.026, 0.02, 0.018]);
          h.box(can, -0.04, -0.05, 0.19, 0.15, 0.02);
          h.arc(can, 0.026, 0.05, -0.05, 0.075, Math.PI, TAU);
          h.limb(can, [[0.33, 0.03], [0.37, 0.1]], [0.03, 0.045]);
        }] },
      });
    },
  },
  { // Two go hand in hand
    draw: (dream) => {
      person(dream, -0.13, 0.0, 0, { hands: [[-0.12, -0.46], [0.26, -0.52]], arms: [-1, 1] });
      person(dream, 0.14, 0.01, 1, { hands: [[-0.37, -0.54], [0.3, -0.72]], arms: [-1, 1] }, { change: { legs: 'gown', beard: 0 } });
    },
  },
];

const DOWN = 1.38;
/** How far each row is moved along, so that the arch of one makes room for the moon of the next */
const MOVED = [0, 0.13, -0.05, 0.09, -0.11];

// scheme-mode: semantic — the sky from the background, stairs and pyjamas from the foreground colours
export const cloudStaircaseSleepwalkers: PatternGenerator = {
  name: 'cloud-staircase-sleepwalkers',
  displayName: 'Cloud Staircase Sleepwalkers',
  description:
    'Sleepwalkers in patterned pyjamas climb block stairs that zigzag and cross between round clouds: one carries a pillow, one a frying pan, a child leads a very tired horse, somebody irons a cloud, and the moon holds on to the railing.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stairSize = getParam(options, paramDefs, 'stairSize');
    const cloudiness = getParam(options, paramDefs, 'clouds');
    const sleepers = getParam(options, paramDefs, 'sleepers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 84);
    const [slideX, slideY, firstHue, firstStory, firstWalker, step] = rolls(forkRand(rand), 6);
    const stride = pick([1, 5], step);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const cloudAt = forkPlaces(rand);

    const colors = single ? [look.brights[0], look.brights[2], look.brights[1]] : look.brights;
    const blue = single ? look.brights[0] : nearestHue(look.brights, 235);
    const sky = night ? lerpColor(bg, blue, single ? 0.08 : 0.2) : lerpColor(bg, blue, single ? 0.24 : 0.3);
    const cloud = night ? lerpColor(sky, pale, 0.4) : lerpColor(pale, sky, 0.06);
    const shade = night ? lerpColor(sky, pale, 0.3) : lerpColor(pale, sky, 0.55);
    const stoneOf = (k: number, far: number): Stone => {
      const hue = colors[wrap(k, colors.length)];
      const base = toned(look, hue, night ? 0.5 : 0.56);
      const fade = (color: string) => lerpColor(color, sky, far);
      return { light: fade(lerpColor(base, pale, 0.62)), middle: fade(lerpColor(base, pale, 0.12)), dark: fade(deep(look, base, 0.36)), line: fade(deep(look, base, 0.74)) };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const S = stairSize;
    const [across, down] = [PERIOD * S, DOWN * (0.45 + S * 0.55)];
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.4];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const wearAt = (row: number, col: number, spot: number, far: number) => (k: number, change?: Partial<Wear>): Wear => {
      const own = crowdAt(row, col, spot * 8 + k);
      const people: Look = far ? { ...look, skins: look.skins.map((skin) => lerpColor(skin, sky, far)), hairs: look.hairs.map((hair) => lerpColor(hair, sky, far)) } : look;
      const wear = wearOf(people, own, sky, colors.map((color) => lerpColor(toned(look, color, night ? 0.66 : 0.5), sky, far)));
      const [capped, slipper, pattern] = rolls(own, 3);
      const cap = distinct(wear.hair, [wear.top, wear.trim], 60);
      return {
        ...wear,
        low: wear.top,
        cloth: pick([1, 2, 4, 1, 2], pattern),
        shoe: slipper < 0.5 ? wear.skin : wear.trim,
        sleeve: 0.95,
        legs: wear.legs === 'skirt' && slipper < 0.55 ? 'gown' : 'trousers',
        beard: wear.legs === 'skirt' ? 0 : wear.beard,
        specs: undefined,
        hat: capped < 0.55 ? hatNight(cap, distinct(cap, [wear.trim, pale], 60), -1) : undefined,
        ...change,
      };
    };

    const dreamFor = (p: Pen, row: number, col: number, spot: number, far: number): Dream => ({
      pen: p,
      look,
      wear: wearAt(row, col, spot, far),
      tint: (k, level) => lerpColor(toned(look, colors[wrap(row * 2 + col + 1 + k + spot, colors.length)], level), sky, far),
      wood: lerpColor(deep(look, near(look, 28, 0.45), 0.1), sky, far),
      steel: lerpColor(lerpColor(ink, pale, 0.6), sky, far),
      cloud,
      shade,
    });
    const sleeper = (dream: Dream, { pose, held, size, trail, change }: Walker) => {
      trail?.(dream);
      person(dream, 0, 0, 0, pose, { size, change, extra: held ? { held: [null, held(dream)] } : undefined });
    };

    const [top, bottom] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY + 1.3 * S) / down)];
    for (let row = top; row <= bottom; row++) {
      const ground = offY + row * down;
      const shift = offX + MOVED[wrap(row, MOVED.length)] * across;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 2, Math.ceil((halfX - shift) / across) + 1];
      const tone = row * 2 + Math.floor(firstHue * 7);
      const drift = (i: number, layer: number, x: number, y: number, wide: number, color: string, dark: string) => {
        const own = rolls(cloudAt(row, i, layer), 7);
        if (own[4] > cloudiness * 1.25) return;
        pen.at(x + (own[5] - 0.5) * 0.3, y + (own[6] - 0.5) * 0.1, 1, (p) => drawCloud(p, color, dark, wide * (0.65 + cloudiness * 0.45) * (0.85 + own[5] * 0.3), own), 0, own[6] < 0.5);
      };
      // Far away, between two rows, more stairs and more sleepers
      const small = 0.56 * S;
      const [fromFar, toFar] = [Math.floor((-halfX - shift) / (PERIOD * small)) - 1, Math.ceil((halfX - shift) / (PERIOD * small))];
      for (let col = fromFar; col <= toFar; col++) {
        const [x, y] = [shift + (col + 0.3) * PERIOD * small, ground - down * 0.5];
        pen.at(x, y, small, (p) => drawZigzag(p, stoneOf(tone + 2, 0.5), null), 0, false, 0.012);
        for (const [spot, along, up] of [[0, 3.5, 4], [1, STEPS + LANDING / TREAD + 2.5, STEPS - 3], [2, STEPS * 2 + LANDING / TREAD * 2 - 2, 0]] as const) {
          const own = rolls(crowdAt(row, col, 60 + spot), 1);
          if (own[0] > sleepers * 0.85) continue;
          const walker = WALKERS[Math.floor((own[0] / 0.86) * WALKERS.length)];
          pen.at(x + (LANDING + along * TREAD + DEPTH[0] * 0.5) * small, y - (up * RISE - DEPTH[1] * 0.5) * small, 0.6, (p) => sleeper(dreamFor(p, row, col, 20 + spot, 0.42), walker));
        }
        if (wrap(col, 2) === 0) drift(col, 5, x + small * 0.3, y + 0.12, 0.26, lerpColor(cloud, sky, 0.55), lerpColor(shade, sky, 0.55));
      }
      // The zigzag behind, half a period further
      const back: Dot = [DEPTH[0] * APART * S, DEPTH[1] * APART * S];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const far = stoneOf(tone + 1, 0.3);
        const bx = x + back[0] - across / 2;
        drift(col, 0, x + across * 0.36, ground - 0.66 * S - 0.34, 0.4, lerpColor(cloud, sky, 0.4), lerpColor(shade, sky, 0.4));
        pen.at(bx, ground + back[1], S, (p) => drawZigzag(p, far, null), 0, false, 0.011);
        for (const [spot, along, up] of [[0, 1.5, 2], [1, 5.5, 6], [2, STEPS + LANDING / TREAD + 4.5, STEPS - 5]] as const) {
          const own = rolls(crowdAt(row, col, 90 + spot), 2);
          if (own[0] > sleepers * 0.8) continue;
          const walker = WALKERS[wrap(Math.floor(own[1] * WALKERS.length), WALKERS.length)];
          pen.at(bx + (LANDING + along * TREAD + DEPTH[0] * 0.5) * S, ground + back[1] - (up * RISE - DEPTH[1] * 0.5) * S, 0.92, (p) => sleeper(dreamFor(p, row, col, 10 + spot, 0.24), walker));
        }
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        pen.at(x, ground, S, (p) => drawCrossing(p, stoneOf(tone + 2, 0.12)), 0, false, 0.011);
        drift(col, 1, x + across * 0.72 + 0.2, ground - 0.02, 0.44, lerpColor(cloud, sky, 0.16), lerpColor(shade, sky, 0.16));
      }
      // The zigzag in front, with the company
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const own = rolls(cellAt(row, col), 8);
        const serial = col + row * 2;
        const moonHere = wrap(col + row, 2) === 0;
        const rail = lerpColor(pale, near(look, 42, 0.66), single ? 0.3 : 0.55);
        const moon = lerpColor(pale, near(look, 46, 0.84), single ? 0.1 : 0.4);
        const railing = single ? rail : night ? rail : deep(look, near(look, 26, 0.4), 0.15);
        const place = (px: number, h: number): Dot => [x + (px + DEPTH[0] * 0.42) * S, ground - (h - DEPTH[1] * 0.42) * S];
        if (moonHere) {
          const [mx, my] = place(LANDING * 1.5 + RUN + 0.02, TOP);
          const rim = my - (0.2 - DEPTH[1] * 0.5) * S;
          pen.at(mx, rim - 0.18, 0.86, (p) => {
            drawMoon(p, moon, ink, lerpColor(moon, near(look, 6, 0.5), 0.45), toned(look, colors[wrap(tone + 3, colors.length)], 0.55), pale);
            for (const side of [-1, 1]) p.limb(moon, [[side * 0.3, 0.08], [side * 0.36, 0.17], [side * 0.26, 0.205]], [0.028, 0.026, 0.026], 0.009);
          });
        }
        pen.at(x, ground, S, (p) => drawZigzag(p, stoneOf(tone, 0), railing), 0, false, 0.011);
        const dreamAt = (p: Pen, spot: number) => dreamFor(p, row, col, spot, 0);
        if (moonHere) {
          const [mx, my] = place(LANDING * 1.5 + RUN + 0.02, TOP);
          const rim = my - (0.2 - DEPTH[1] * 0.5) * S;
          // Small hands on the handrail
          for (const side of [-1, 1]) for (const k of [-1, 0, 1]) pen.ball(moon, mx + side * 0.225 + k * 0.026, rim + 0.004, 0.016, 0.027, 0, 0.007);
        }
        // On the landings: a story each
        const story = (n: number) => STORIES[wrap((serial * 2 + n) * stride + Math.floor(firstStory * STORIES.length), STORIES.length)];
        if (!moonHere) {
          const [sx, sy] = place(LANDING * 1.5 + RUN - 0.03, TOP);
          pen.at(sx, sy, 1, (p) => story(0).draw(dreamAt(p, 0)), 0, own[0] < 0.4 && !story(0).long);
        }
        const [lx, ly] = place(LANDING * 0.5 - 0.02, 0);
        pen.at(lx, ly, 1, (p) => story(1).draw(dreamAt(p, 1)), 0, own[1] < 0.4 && !story(1).long);
        // On the steps
        for (const [spot, along, up, away] of [[2, 1.5, 2, 1], [3, 4.5, 5, 1], [4, STEPS + LANDING / TREAD + 1.5, STEPS - 2, 1], [5, STEPS + LANDING / TREAD + 4.5, STEPS - 5, 0]] as const) {
          const roll = own[spot];
          if (roll > sleepers * 1.12 || (spot === 2 && story(1).long) || (spot === 4 && !moonHere && story(0).long)) continue;
          const walker = WALKERS[wrap(serial * 4 + spot + Math.floor(firstWalker * WALKERS.length), WALKERS.length)];
          const [px, py] = place(LANDING + along * TREAD, up * RISE);
          pen.at(px, py, 1, (p) => sleeper(dreamAt(p, spot), walker), 0, !away && roll < 0.5);
        }
      }
      // Clouds in front of the feet of the stairs
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        drift(col, 2, x + LANDING * 0.4 * S, ground + 0.3, 0.42, cloud, shade);
        drift(col, 3, x + (LANDING * 1.5 + RUN) * S, ground - 0.05, 0.36, cloud, shade);
        drift(col, 4, x + (LANDING * 2 + RUN * 1.9) * S, ground + 0.42, 0.26, lerpColor(cloud, sky, 0.2), lerpColor(shade, sky, 0.2));
      }
    }
    ctx.restore();
  },
};
