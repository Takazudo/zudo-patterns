import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'courtSize', label: 'Court Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chalk', label: 'Chalk', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'hoppers', label: 'Hoppers', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Things shrink more slowly than the granularity grows and hardly below `smallest`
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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** How far two colours lie from each other, 0 to 441 */
function apart(one: string, other: string): number {
  const [a, b] = [hexToRgb(one), hexToRgb(other)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
const distinct = (base: string, candidates: readonly string[], far = 105): string => candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);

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
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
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
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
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

// ── People, one unit tall, feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting, 8 quiff, 9 plait */
  style: number;
  /** 0 none, 1 moustache, 2 full */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
  /** 0 plain, 1 stripes, 2 dots, 3 a deep neckline in another colour, 4 one broad stripe, 5 diamonds */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 17);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = colors.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = distinct(behind, [pick(look.skins, own[0]), ...look.skins], 40);
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'trousers'] as const, own[8]);
  const child = own[11] < 0.2;
  const grey = !child && own[16] < 0.16;
  return {
    skin,
    hair: distinct(skin, [grey ? lerpColor(ink, pale, 0.78) : pick(look.hairs, own[5]), ...look.hairs, ink], 55),
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    style: Math.floor(own[9] * 10),
    beard: (cut === 'trousers' || cut === 'coat') && !child && own[12] < 0.45 ? 1 + Math.floor(own[13] * 2) : 0,
    cut,
    cloth: Math.floor(own[10] * 6),
    wide: 0.95 + own[14] * 0.45,
    child,
    specs: own[15] < 0.16,
  };
}

/** The same person as a child: no beard, no bald head and no grey hair */
const asChild = (look: Look, wear: Wear, change: Partial<Wear> = {}): Wear => ({
  ...wear,
  child: true,
  beard: 0,
  style: wear.style === 6 ? 0 : wear.style,
  hair: wear.hair === lerpColor(look.ink, look.pale, 0.78) ? distinct(wear.skin, [...look.hairs, look.ink], 55) : wear.hair,
  ...change,
});

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The hand on the left (or behind), then the one on the right (or in front) */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** -1 looks left, 0 at us, 1 right */
  face: number;
  /** Seen from behind */
  back?: boolean;
  nod?: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
}

const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

interface Extras {
  mood?: Mood;
  /** Drawn on the head (radius one), on the chest, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
  /** Behind the whole person; the pen stands at the neck */
  cape?: (pen: Pen) => void;
}

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>, face: number, back: boolean, mood: Mood, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, style, beard, specs } = wear;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    if (style === 9) pen.limb(hair, [[0, 0.3], [0.06, 1], [0, 1.9]], [0.34, 0.28, 0.1]);
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else if (style === 8) pen.blob(hair, [[-1.02, 0.1], [-1.12, -0.6], [-0.5, -1.14], [0.3, -1.6], [1.02, -1.34], [1.06, -0.72], [0.98, 0.04], [0.8, -0.42], [0, -0.52], [-0.78, -0.4]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7 || style === 9) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  if (style === 9) {
    pen.limb(hair, [[-way * 0.84, 0.2], [-way * 1.05, 0.9], [-way * 0.86, 1.72]], [0.24, 0.27, 0.12]);
    for (const y of [0.62, 0.96, 1.3]) pen.line(deep(look, hair, 0.4), 0.05, [-way * 1.2, y - 0.08], [-way * 0.78, y + 0.1]);
  }
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, s, y + 0.02, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1] } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
    const [x, y] = foot;
    if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
    else pen.form(shoe, (c) => {
      const w = face < 0 ? -1 : 1;
      c.moveTo(x - w * 0.042, y - 0.01);
      c.lineTo(x + w * 0.02, y - 0.014);
      c.quadraticCurveTo(x + w * 0.095, y, x + w * 0.09, y + 0.035);
      c.lineTo(x - w * 0.042, y + 0.035);
      c.closePath();
    });
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.14, (i ? 1 : -1) * 0.076 * slim);
    const joint = elbow(start, hands[i], 0.16, 0.16, arms[i]);
    const reach = Math.min(1, 0.318 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  if (extra.cape) pen.at(neck[0], neck[1], 1, extra.cape, lean);
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + hem;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + sway * 0.6, y + 0.04, hip[0] + flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const trunk = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + hem, hip[0] + sway * 0.6];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.04), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.02), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92]) pen.line(trim, 0.026, on(t, -0.13), on(t, 0.13));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 3) * 0.21, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.13), on(0.32, 0.13), on(0.56, 0.13), on(0.56, -0.13));
    if (cloth === 5) for (let i = 0; i < 9; i++) {
      const [t, w] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, on(t - 0.11, w), on(t, w + 0.026), on(t + 0.11, w), on(t, w - 0.026));
    }
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035], [hip[0] + sway * 0.6, hip[1] + hem - 0.012], [hip[0] + flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035]]));
  if (cut === 'coat') {
    pen.line(deep(look, top, 0.45), 0.012, on(0.7, 0), [hip[0] + sway * 0.6, hip[1] + hem + 0.015]);
    pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  }
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.132 : 0.108;
  const tilt = lean * 0.6 + nod;
  pen.at(neck[0] + Math.sin(tilt) * size * 1.12 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.12, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt, false, Math.max(0.1, pen.rim / size));
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

/** Hats for a head of radius one */
const HATS = {
  cap: (color: string, face = 0) => (pen: Pen) => {
    pen.form(color, (c) => {
      c.moveTo(-1.08, -0.34);
      c.bezierCurveTo(-1.12, -1.5, 1.12, -1.5, 1.08, -0.34);
      c.quadraticCurveTo(0, -0.6, -1.08, -0.34);
    });
    pen.form(deep(pen.look, color, 0.2), (c) => {
      const x = face * 0.75;
      c.moveTo(x - 0.72, -0.46);
      c.quadraticCurveTo(x, -0.86, x + 0.72, -0.46);
      c.quadraticCurveTo(x + face * 0.5, -0.16, x - 0.72, -0.46);
    });
  },
  straw: (color: string, band: string) => (pen: Pen) => {
    pen.ball(color, 0, -0.5, 1.72, 0.36);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.54);
      c.bezierCurveTo(-0.86, -1.6, 0.86, -1.6, 0.86, -0.54);
      c.quadraticCurveTo(0, -0.36, -0.86, -0.54);
    });
    pen.stroke(band, 0.17, (c) => {
      c.moveTo(-0.84, -0.68);
      c.quadraticCurveTo(0, -0.48, 0.84, -0.68);
    });
  },
  bobble: (color: string, trim: string) => (pen: Pen) => {
    pen.form(color, (c) => {
      c.moveTo(-1.06, -0.34);
      c.bezierCurveTo(-1.06, -1.72, 1.06, -1.72, 1.06, -0.34);
      c.quadraticCurveTo(0, -0.54, -1.06, -0.34);
    });
    pen.limb(trim, [[-1.02, -0.4], [0, -0.56], [1.02, -0.4]], [0.16, 0.16, 0.16]);
    pen.ball(trim, 0, -1.5, 0.3);
  },
  scarf: (color: string, trim: string) => (pen: Pen) => {
    const ring = (c: Ctx) => {
      c.moveTo(0, -1.22);
      c.bezierCurveTo(1.5, -1.2, 1.4, 0.6, 0.72, 1.06);
      c.quadraticCurveTo(0, 1.4, -0.72, 1.06);
      c.bezierCurveTo(-1.4, 0.6, -1.5, -1.2, 0, -1.22);
      c.closePath();
      c.moveTo(0, -0.62);
      c.bezierCurveTo(-0.95, -0.6, -0.95, 0.5, -0.56, 0.8);
      c.quadraticCurveTo(0, 1.06, 0.56, 0.8);
      c.bezierCurveTo(0.95, 0.5, 0.95, -0.6, 0, -0.62);
      c.closePath();
    };
    pen.form(color, ring);
    pen.stroke(trim, 0.09, (c) => {
      c.moveTo(-0.9, -0.44);
      c.bezierCurveTo(-0.5, -0.98, 0.5, -0.98, 0.9, -0.44);
    });
  },
  turban: (color: string, jewel: string) => (pen: Pen) => {
    pen.blob(color, [[-1.14, -0.3], [-1.24, -0.96], [-0.5, -1.5], [0.46, -1.52], [1.22, -0.98], [1.12, -0.3], [0, -0.54]]);
    for (const k of [0, 1, 2]) pen.curve(deep(pen.look, color, 0.32), 0.07, [[-1.06 + k * 0.26, -0.46 - k * 0.32], [-0.06 + k * 0.1, -0.72 - k * 0.27], [1.04 - k * 0.1, -0.6 - k * 0.3]]);
    pen.ball(jewel, 0, -0.68, 0.15, 0.18, 0, 0.05);
  },
  beret: (color: string) => (pen: Pen) => {
    pen.blob(color, [[-1.02, -0.42], [-1.3, -0.86], [-0.5, -1.32], [0.6, -1.22], [1.34, -0.72], [0.98, -0.42], [0, -0.62]]);
    pen.line(color, 0.14, [0.02, -1.24], [0.1, -1.5]);
  },
  top: (color: string, band: string) => (pen: Pen) => {
    pen.box(color, -0.74, -1.9, 1.48, 1.32, [0.14, 0.14, 0, 0]);
    pen.box(color, -1.28, -0.7, 2.56, 0.2, 0.1);
    pen.flat(band, -0.72, -0.98, 1.44, 0.24);
  },
};

/** The square is seen from above at a slant: a step to the back goes up and a little to the left. */
const [SLANT, FLAT] = [0.2, 0.62];
const seen = (u: number, v: number): Dot => [u + v * SLANT, v * FLAT];

interface Kit {
  look: Look;
  ground: string;
  wood: string;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  wears: Wear[];
}

// ── Chalk ─────────

/** A line of chalk: it wobbles, gets thin and misses a piece here and there. */
function chalkLine(pen: Pen, color: string, a: Dot, b: Dot, width: number, own: readonly number[], from: number, rubbed: number) {
  const parts = 6;
  let last = a;
  for (let i = 0; i < parts; i++) {
    const roll = own[(from + i) % own.length];
    const next: Dot = i === parts - 1 ? b : [mix(a[0], b[0], (i + 1) / parts) + (roll - 0.5) * 0.012, mix(a[1], b[1], (i + 1) / parts) + (own[(from + i + 5) % own.length] - 0.5) * 0.012];
    if (roll >= rubbed) pen.line(color, width * (0.72 + own[(from + i * 3 + 2) % own.length] * 0.5), last, next);
    last = next;
  }
}

/** Small drawings for the boxes, about 0.3 wide, always in chalk */
const DOODLES: readonly ((pen: Pen, color: string, two: string) => void)[] = [
  (p, c, d) => { p.arc(c, 0.022, 0, 0, 0.065, 0, TAU); for (let i = 0; i < 8; i++) p.line(d, 0.02, polar(0.095, i * 0.785), polar(0.14, i * 0.785)); },
  (p, c, d) => { p.curve(c, 0.022, [[-0.13, 0.0], [-0.02, -0.075], [0.08, 0], [0.14, 0.06]]); p.curve(c, 0.022, [[-0.13, 0.0], [-0.02, 0.075], [0.08, 0], [0.14, -0.06]]); p.line(c, 0.022, [0.14, -0.06], [0.14, 0.06]); p.disc(d, -0.07, -0.012, 0.014); },
  (p, c) => p.curve(c, 0.026, [[0, 0.11], [-0.12, -0.02], [-0.09, -0.1], [-0.02, -0.09], [0, -0.04], [0.02, -0.09], [0.09, -0.1], [0.12, -0.02]], true),
  (p, c, d) => { for (let i = 0; i < 5; i++) { const [x, y] = polar(0.075, i * 1.257 - 1.57); p.arc(c, 0.02, x, y, 0.042, 0, TAU); } p.disc(d, 0, 0, 0.032); },
  (p, c) => { const spiral: Dot[] = []; for (let i = 0; i < 18; i++) spiral.push(polar(0.012 + i * 0.0076, i * 0.75)); p.curve(c, 0.022, spiral); },
  (p, c) => p.stroke(c, 0.022, (x) => { for (let i = 0; i < 10; i++) { const [a, b] = polar(i % 2 ? 0.058 : 0.135, (i / 10) * TAU - 1.57); if (i) x.lineTo(a, b); else x.moveTo(a, b); } x.closePath(); }),
  (p, c, d) => { p.arc(c, 0.022, 0, 0.02, 0.1, 0, TAU); for (const s of [-1, 1]) { p.line(c, 0.022, [s * 0.09, -0.02], [s * 0.095, -0.13], [s * 0.03, -0.08]); p.disc(d, s * 0.036, 0, 0.013); for (const y of [0.03, 0.055]) p.line(d, 0.011, [s * 0.05, y], [s * 0.15, y - 0.01]); } p.disc(d, 0, 0.035, 0.012); },
  (p, c, d) => { p.arc(c, 0.022, 0, 0.0, 0.125, Math.PI, TAU); p.curve(c, 0.022, [[-0.125, 0], [-0.06, -0.025], [0, 0], [0.06, -0.025], [0.125, 0]]); p.curve(d, 0.022, [[0, 0], [0, 0.11], [-0.03, 0.135], [-0.055, 0.11]]); },
  (p, c, d) => { p.line(c, 0.022, [-0.13, 0.03], [0.13, 0.03], [0.08, 0.1], [-0.08, 0.1], [-0.13, 0.03]); p.line(d, 0.022, [0, 0.03], [0, -0.13], [0.1, -0.01], [0, -0.01]); },
  (p, c, d) => { p.line(c, 0.022, [-0.12, 0.08], [-0.12, -0.08], [-0.05, 0.0], [0, -0.1], [0.05, 0.0], [0.12, -0.08], [0.12, 0.08], [-0.12, 0.08]); p.disc(d, 0, 0.04, 0.015); },
  (p, c, d) => { p.arc(c, 0.022, 0, 0, 0.11, Math.PI, TAU); p.line(c, 0.022, [-0.11, 0], [0.11, 0]); p.line(c, 0.022, [-0.035, 0], [-0.035, 0.11], [0.035, 0.11], [0.035, 0]); for (const x of [-0.05, 0.01, 0.055]) p.disc(d, x, -0.045 - (x === 0.01 ? 0.025 : 0), 0.014); },
  (p, c, d) => { p.curve(c, 0.022, [[-0.14, 0.09], [0.05, 0.09], [0.13, 0.02], [0.13, -0.05]]); p.arc(c, 0.022, -0.02, 0.0, 0.085, 0, TAU); p.arc(d, 0.018, -0.02, 0.0, 0.042, 0.3, 5); p.line(d, 0.015, [0.13, -0.05], [0.11, -0.12]); p.line(d, 0.015, [0.13, -0.05], [0.16, -0.11]); },
  (p, c, d) => { p.curve(c, 0.022, [[0, 0.13], [-0.1, 0.02], [0, -0.13], [0.1, 0.02]], true); p.line(d, 0.018, [0, 0.13], [0, -0.08]); for (const y of [0.05, -0.01]) p.line(d, 0.014, [-0.045, y - 0.035], [0, y], [0.045, y - 0.035]); },
  (p, c, d) => { p.arc(c, 0.022, 0, 0, 0.11, 0, TAU); for (const s of [-1, 1]) p.disc(d, s * 0.04, -0.03, 0.015); p.arc(d, 0.02, 0, 0.01, 0.055, 0.3, 2.84); },
];

// ── Courts ─────────

/** Where a chain goes in a block of seven by five boxes. All blocks fit together. */
interface Block {
  /** Boxes, [column, row, height of the step] */
  boxes: readonly (readonly [number, number, number?])[];
  /** Round ends: [column, row, direction], 1 closes to the back, -1 to the front */
  homes: readonly (readonly [number, number, number])[];
  /** Where somebody hops */
  hops: readonly (readonly [number, number, number?])[];
  prop?: 'dog' | 'steps';
}

const line = (from: number, to: number, row: number): [number, number][] => Array.from({ length: to - from + 1 }, (_, i) => [from + i, row]);

const BLOCKS: readonly Block[] = [
  { boxes: [...line(0, 6, 2), [3, 0], [3, 1], [3, 3], [3, 4]], homes: [], hops: [[1, 2], [5, 2], [3, 4]] },
  { boxes: [[0, 2], [1, 2], [1, 1], [2, 1], [3, 1], [3, 0], [3, 4], [3, 3], [4, 3], [5, 3], [5, 2], [6, 2]], homes: [], hops: [[1, 1], [5, 3], [3, 3]] },
  { boxes: [...line(0, 1, 2), ...line(1, 5, 1), ...line(5, 6, 2), [3, 0], [3, 4]], homes: [[3, 4, 1]], hops: [[1, 1], [5, 1], [3, 4]], prop: 'dog' },
  { boxes: [[0, 2], [1, 2], [2, 1.5], [2, 2.5], [3, 2], [4, 1.5], [4, 2.5], [5, 2], [6, 2], [3, 0], [3, 4]], homes: [[3, 0, -1], [3, 4, 1]], hops: [[2, 2], [5, 2], [3, 4]] },
  { boxes: [[0, 2], [1, 2], [1, 3], [2, 3], [3, 3], [3, 4], [3, 0], [3, 1], [4, 1], [5, 1], [5, 2], [6, 2]], homes: [], hops: [[1, 3], [5, 1], [3, 1]] },
  { boxes: [[0, 2], [1, 2, 0.13], [2, 2, 0.26], [3, 2, 0.39], [4, 2, 0.26], [5, 2, 0.13], [6, 2], [3, 0], [3, 4]], homes: [[3, 0, -1], [3, 4, 1]], hops: [[1, 2, 0.13], [3, 2, 0.39], [5, 2, 0.13]], prop: 'steps' },
];

const TALL = 0.84;

interface Who extends Partial<Wear> {
  extra?: Extras;
  size?: number;
}

function person(pen: Pen, kit: Kit, k: number, x: number, y: number, pose: Partial<Pose>, who: Who = {}, turn = 0) {
  const { extra = {}, size = TALL, ...change } = who;
  const wear = change.child ? asChild(kit.look, kit.wears[k], change) : { ...kit.wears[k], child: false, ...change };
  const s = size * (wear.child ? 0.78 : 1);
  pen.at(x, y, s, (p) => drawPerson(p, wear, posed(pose), extra), turn, false, 0.0135 / s);
}

const old = (look: Look): Partial<Wear> => ({ hair: lerpColor(look.ink, look.pale, 0.8), child: false });

/** On one leg, in the air, on both */
const HOP: Partial<Pose> = { hip: [0, -0.46], neck: [0.04, -0.76], face: 0.5, hands: [[-0.28, -0.74], [0.32, -0.78]], feet: [[-0.13, -0.16], [0.05, 0]], arms: [1, 1], legs: [-1, -1] };
const LEAP: Partial<Pose> = { hip: [0, -0.48], neck: [0.05, -0.78], face: 0.6, hands: [[-0.26, -0.98], [0.33, -0.92]], feet: [[-0.3, -0.2], [0.27, -0.12]], arms: [-1, 1], legs: [-1, -1] };
const BOTH: Partial<Pose> = { hip: [0, -0.42], neck: [0, -0.73], hands: [[-0.28, -0.9], [0.28, -0.9]], feet: [[-0.17, 0], [0.17, 0]], arms: [-1, 1], legs: [1, -1] };

interface Hopper {
  /** How high they are at this moment */
  up: number;
  shade?: number;
  draw: (pen: Pen, kit: Kit) => void;
}

/** End of a spoke of the wheelchair */
const spoke = (r: number, turn: number): Dot => [Math.cos(turn) * r - 0.03, Math.sin(turn) * r - 0.17];

/** Everybody who could not resist, always in this order */
const HOPPERS: readonly Hopper[] = [
  { up: 0.17, draw: (pen, kit) => person(pen, kit, 0, 0, 0, HOP, { child: true, style: 3, extra: { mood: 'laugh' } }) },
  { // The post has to wait
    up: 0.2,
    draw: (pen, kit) => {
      const { look } = kit;
      const blue = kit.tone(215, 0.4);
      person(pen, kit, 0, 0, 0, LEAP, { cut: 'trousers', top: blue, low: deep(look, blue, 0.4), trim: kit.tone(46, 0.72), cloth: 0, extra: { mood: 'laugh', hat: HATS.cap(blue, 1) } });
      pen.line(kit.wood, 0.03, [0.0, -0.62], [-0.2, -0.42]);
      pen.box(kit.wood, -0.36, -0.44, 0.24, 0.2, 0.03);
      pen.poly(light(look, kit.wood, 0.2), [[-0.37, -0.44], [-0.11, -0.44], [-0.14, -0.33], [-0.34, -0.33]]);
      for (const [x, y, t] of [[-0.42, -0.62, 0.5], [-0.24, -0.74, -0.3], [-0.52, -0.4, -0.7]]) pen.at(x, y, 1, (p) => { p.box(look.pale, -0.065, -0.042, 0.13, 0.085, 0.006); p.line(look.ink, 0.009, [-0.06, -0.038], [0, 0.012], [0.06, -0.038]); }, t);
    },
  },
  { // On the way to somebody
    up: 0.12,
    draw: (pen, kit) => {
      const { look } = kit;
      const dress = look.pale;
      pen.blob(lerpColor(dress, look.ink, 0.12), [[-0.02, -0.76], [-0.2, -0.72], [-0.5, -0.42], [-0.66, -0.3], [-0.46, -0.26], [-0.2, -0.36], [-0.04, -0.5]]);
      person(pen, kit, 0, 0, 0, { ...HOP, hands: [[-0.22, -0.4], [0.3, -0.86]] }, { cut: 'dress', top: dress, trim: lerpColor(dress, look.ink, 0.2), cloth: 0, style: 1, beard: 0, specs: false, extra: { mood: 'laugh', hat: (p) => { for (const x of [-0.6, -0.2, 0.2, 0.6]) p.ball(x % 0.4 ? kit.tone(350, 0.62) : dress, x, -0.86 - (0.6 - Math.abs(x)) * 0.3, 0.2, 0.2, 0, 0.06); }, held: [null, (p) => { for (const [a, b, c] of [[0, -0.05, 0], [-0.05, -0.02, 1], [0.05, -0.03, 2]]) p.ball(kit.any(c), a, b, 0.045); p.poly(kit.tone(130, 0.44), [[-0.02, 0], [0.02, 0], [0.0, 0.1]]); }] } });
    },
  },
  { // In step
    up: 0.18,
    shade: 0.3,
    draw: (pen, kit) => {
      const same: Who = { child: true, top: kit.any(0), low: kit.any(2), trim: kit.look.pale, cloth: 1, cut: 'dress', style: 9, specs: false, extra: { mood: 'laugh' } };
      const twin = { ...kit, wears: [kit.wears[0], kit.wears[0]] };
      person(pen, twin, 0, -0.2, -0.03, HOP, same);
      person(pen, twin, 1, 0.22, 0.02, HOP, same);
    },
  },
  { // On foot today
    up: 0.05,
    shade: 0.12,
    draw: (pen, kit) => {
      const { look } = kit;
      const grey = lerpColor(kit.tone(215, 0.56), look.pale, 0.2);
      for (const [a, b] of [[0.02, -0.03], [0.08, -0.08]]) pen.line(kit.tone(10, 0.56), 0.022, [a - 0.02, -0.14], [a, b], [a + 0.05, b + 0.01]);
      pen.blob(grey, [[-0.26, -0.16], [-0.1, -0.31], [0.08, -0.32], [0.17, -0.44], [0.25, -0.44], [0.27, -0.34], [0.2, -0.18], [0.04, -0.11]]);
      pen.blob(deep(look, grey, 0.26), [[-0.24, -0.17], [-0.06, -0.27], [0.08, -0.24], [0.0, -0.15]]);
      pen.blob(kit.tone(150, 0.5), [[0.14, -0.36], [0.18, -0.41], [0.26, -0.38], [0.25, -0.3], [0.16, -0.29]], 0);
      pen.ball(grey, 0.22, -0.46, 0.066, 0.06);
      pen.poly(kit.tone(44, 0.6), [[0.27, -0.48], [0.35, -0.45], [0.27, -0.43]]);
      pen.disc(look.ink, 0.235, -0.47, 0.015);
    },
  },
  { // Shopping can fly
    up: 0.14,
    draw: (pen, kit) => {
      const { look } = kit;
      person(pen, kit, 0, 0, 0, { ...HOP, hands: [[-0.3, -0.62], [0.33, -0.7]] }, { ...old(look), cut: 'coat', style: 1, beard: 0, specs: true, wide: 1.3, extra: { mood: 'smile', held: [null, (p) => {
        const bag = kit.any(1);
        p.line(look.ink, 0.014, [0, 0], [0.03, 0.09]);
        p.poly(bag, [[-0.06, 0.08], [0.14, 0.05], [0.16, 0.25], [-0.03, 0.28]]);
      }] } });
      for (const [i, [x, y]] of ([[0.32, -0.78], [0.44, -0.86], [0.24, -0.92]] as const).entries()) pen.ball(kit.tone([30, 110, 5][i], 0.6), x, y, 0.04);
    },
  },
  { // Between two meetings
    up: 0.22,
    draw: (pen, kit) => {
      const { look } = kit;
      const suit = lerpColor(look.ink, kit.tone(215, 0.4), 0.4);
      person(pen, kit, 0, 0, 0, LEAP, { cut: 'trousers', top: suit, low: suit, trim: look.pale, cloth: 3, style: 7, shoe: kit.wood, extra: { mood: 'open', torso: (p) => p.poly(kit.tone(5, 0.5), [[-0.015, 0.02], [0.02, 0.01], [-0.08, 0.06], [-0.2, 0.02], [-0.21, 0.07], [-0.08, 0.1]]), held: [(p) => { p.box(kit.wood, -0.13, -0.02, 0.23, 0.16, 0.02); p.arc(look.ink, 0.016, 0, -0.02, 0.04, Math.PI, TAU); }, null] } });
    },
  },
  { up: 0.1, draw: (pen, kit) => person(pen, kit, 0, 0, 0, BOTH, { child: true, style: 4, extra: { mood: 'laugh' } }) },
  { // The court goes on as long as she has chalk
    up: 0,
    shade: 0.26,
    draw: (pen, kit) => {
      person(pen, kit, 0, 0, 0.03, { hip: [-0.05, -0.23], neck: [0.12, -0.47], face: 0.8, nod: 0.2, hands: [[0.06, -0.16], [0.4, -0.05]], feet: [[-0.22, 0], [0.1, 0]], arms: [1, 1], legs: [-1, -1] }, { child: true, cut: 'trousers', style: 5, extra: { mood: 'calm', held: [null, (p) => p.box(kit.any(0), 0.0, -0.02, 0.09, 0.034, 0.01)] } });
    },
  },
  { // Exactly on the line
    up: 0,
    shade: 0.4,
    draw: (pen, kit) => {
      const { look } = kit;
      pen.blob(lerpColor(look.ink, look.pale, 0.62), [[-0.07, 0.03], [-0.05, -0.03], [0.03, -0.04], [0.08, 0.0], [0.05, 0.04]]);
      person(pen, kit, 0, -0.32, 0.03, { hip: [-0.06, -0.42], neck: [0.12, -0.64], face: 0.8, nod: 0.34, hands: [[0.08, -0.36], [0.28, -0.42]], feet: [[-0.1, 0], [0.04, 0]], arms: [1, 1], legs: [-1, -1] }, { child: true, extra: { mood: 'open', held: [null, (p) => { p.line(kit.wood, 0.024, [0, 0], [0.05, 0.08]); p.ball(withAlpha(look.pale, 0.55), 0.09, 0.14, 0.065, 0.065, 0, 0.02); }] } });
      person(pen, kit, 1, 0.34, 0.01, { hip: [0.06, -0.43], neck: [-0.1, -0.66], face: -0.8, nod: -0.3, hands: [[-0.26, -0.4], [0.1, -0.42]], feet: [[-0.05, 0], [0.1, 0]], arms: [-1, -1], legs: [1, 1] }, { child: true, style: 9, extra: { mood: 'sour' } });
    },
  },
  { // Nobody said that it needs feet
    up: 0,
    shade: 0.26,
    draw: (pen, kit) => {
      const { look } = kit;
      const steel = lerpColor(look.ink, look.pale, 0.55);
      pen.box(kit.any(1), -0.2, -0.5, 0.06, 0.32, 0.02);
      person(pen, kit, 0, 0, -0.02, { hip: [0, -0.33], neck: [-0.02, -0.64], face: 0.6, hands: [[-0.26, -0.86], [0.3, -0.86]], feet: [[0.22, -0.08], [0.27, -0.08]], arms: [-1, 1], legs: [-1, -1] }, { cut: 'trousers', extra: { mood: 'laugh' } });
      pen.box(kit.any(1), -0.16, -0.28, 0.32, 0.05, 0.02);
      pen.line(look.ink, 0.03, [0.14, -0.26], [0.2, -0.06], [0.28, -0.05]);
      pen.arc(look.ink, 0.036, -0.03, -0.17, 0.18, 0, TAU);
      pen.arc(steel, 0.016, -0.03, -0.17, 0.14, 0, TAU);
      for (let i = 0; i < 4; i++) pen.line(steel, 0.01, spoke(0.17, i * 0.785), spoke(-0.17, i * 0.785));
      pen.arc(look.ink, 0.024, 0.18, -0.06, 0.05, 0, TAU);
    },
  },
  { // Soup of the day, a little later
    up: 0.13,
    draw: (pen, kit) => {
      const { look } = kit;
      person(pen, kit, 0, 0, 0, { ...HOP, hands: [[-0.28, -0.6], [0.3, -0.94]] }, { cut: 'coat', top: look.pale, trim: kit.any(0), cloth: 0, wide: 1.4, beard: 1, extra: { mood: 'smile', hat: (p) => {
        p.blob(look.pale, [[-0.86, -0.5], [-1.24, -1.3], [-0.6, -1.86], [0.0, -1.7], [0.7, -1.86], [1.24, -1.24], [0.86, -0.5]]);
        p.box(look.pale, -0.92, -0.82, 1.84, 0.4, 0.1);
      }, held: [null, (p) => { p.ball(lerpColor(look.ink, look.pale, 0.5), 0.02, -0.05, 0.14, 0.03); p.form(kit.any(1), (c) => { c.arc(0.02, -0.07, 0.1, Math.PI, TAU); c.closePath(); }); p.disc(look.pale, 0.02, -0.185, 0.016); }] } });
    },
  },
  { up: 0.22, draw: (pen, kit) => person(pen, kit, 0, 0, 0, LEAP, { child: true, style: 9, extra: { mood: 'open' } }) },
  { // Two generations at once
    up: 0.1,
    draw: (pen, kit) => {
      const { look } = kit;
      person(pen, kit, 0, 0, 0, BOTH, { cut: 'trousers', beard: 2, style: 0, extra: { mood: 'smile' } });
      const sling = kit.any(2);
      pen.blob(sling, [[-0.1, -0.52], [-0.1, -0.38], [0, -0.33], [0.1, -0.38], [0.1, -0.52], [0, -0.55]]);
      for (const s of [-1, 1]) pen.line(sling, 0.03, [s * 0.06, -0.61], [s * 0.09, -0.5]);
      pen.at(0, -0.56, 0.075, (p) => drawHead(p, { ...asChild(look, kit.wears[1]), style: 0, specs: false }, 0, false, 'open'), 0, false, 0.14);
    },
  },
  { // The dance school is closed today
    up: 0.24,
    draw: (pen, kit) => {
      const { look } = kit;
      person(pen, kit, 0, 0, 0, { hip: [0, -0.48], neck: [0.02, -0.79], face: 0.3, hands: [[-0.06, -1.08], [0.1, -1.08]], feet: [[-0.42, -0.36], [0.42, -0.34]], arms: [-1, 1], legs: [0, 0] }, { cut: 'trousers', top: kit.tone(350, 0.6), low: light(look, kit.tone(350, 0.6), 0.5), cloth: 0, style: 1, beard: 0, extra: { mood: 'closed' } });
      pen.poly(light(look, kit.tone(350, 0.6), 0.4), Array.from({ length: 13 }, (_, i): Dot => { const [x, y] = polar(i % 2 ? 0.22 : 0.27, Math.PI * (1.04 - i * 0.09)); return [x, y * 0.32 - 0.4]; }).concat([[0.06, -0.44], [-0.06, -0.44]]));
    },
  },
  { // For his knees, he says
    up: 0.09,
    draw: (pen, kit) => {
      const { look } = kit;
      person(pen, kit, 0, 0, 0, HOP, { ...old(look), cut: 'trousers', style: 6, beard: 1, extra: { mood: 'laugh', held: [(p) => p.line(kit.wood, 0.03, [0.03, -0.02], [-0.26, 0.2]), null] } });
    },
  },
  { // Still hot
    up: 0.2,
    draw: (pen, kit) => {
      const { look } = kit;
      const red = kit.tone(5, 0.48);
      person(pen, kit, 0, 0, 0, { ...LEAP, hands: [[-0.28, -0.7], [0.18, -1.04]] }, { cut: 'trousers', top: red, trim: look.pale, cloth: 4, extra: { mood: 'open', hat: HATS.cap(red, 1), held: [null, (p) => { for (let i = 0; i < 4; i++) p.box(i % 2 ? look.pale : lerpColor(look.pale, kit.wood, 0.3), -0.17 + (i % 2) * 0.02, -0.07 - i * 0.055, 0.33, 0.05, 0.006); }] } });
    },
  },
  { up: 0.16, draw: (pen, kit) => person(pen, kit, 0, 0, 0, HOP, { cut: 'skirt', beard: 0, wide: 1.4, extra: { mood: 'laugh', hat: HATS.scarf(kit.any(1), kit.look.pale) } }) },
  { // Cats take two boxes at once
    up: 0.14,
    shade: 0.26,
    draw: (pen, kit) => {
      const { look } = kit;
      const fur = kit.tone(30, 0.62);
      pen.limb(fur, [[-0.24, -0.2], [-0.4, -0.3], [-0.42, -0.46]], [0.026, 0.026, 0.02]);
      for (const [a, b] of [[[-0.2, -0.14], [-0.36, 0.0]], [[0.16, -0.14], [0.34, -0.04]], [[-0.16, -0.13], [-0.28, 0.03]], [[0.2, -0.13], [0.38, -0.12]]] as Dot[][]) pen.limb(fur, [a, b], [0.036, 0.026]);
      pen.limb(fur, [[-0.22, -0.18], [0, -0.21], [0.2, -0.19]], [0.09, 0.075, 0.085]);
      for (const x of [-0.12, -0.02, 0.08]) pen.line(deep(look, fur, 0.4), 0.02, [x, -0.28], [x + 0.01, -0.2]);
      pen.ball(fur, 0.32, -0.3, 0.092, 0.082);
      for (const x of [0.27, 0.36]) pen.poly(fur, [[x - 0.03, -0.35], [x + 0.005, -0.44], [x + 0.035, -0.35]]);
      for (const x of [0.32, 0.38]) pen.disc(look.ink, x, -0.31, 0.012, 0.015);
      pen.disc(look.ink, 0.36, -0.28, 0.01);
    },
  },
  { // First day with real shoes
    up: 0,
    shade: 0.13,
    draw: (pen, kit) => person(pen, kit, 0, 0, 0, { nod: 0.1, hands: [[-0.2, -0.66], [0.2, -0.66]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1] }, { child: true, size: 0.62, style: 0, extra: { mood: 'open', hat: HATS.bobble(kit.any(0), kit.look.pale) } }),
  },
  { up: 0.18, draw: (pen, kit) => person(pen, kit, 0, 0, 0, LEAP, { cut: 'dress', style: 2, beard: 0, extra: { mood: 'smile' } }) },
];

/** He was here before the court */
function dog(pen: Pen, kit: Kit) {
  const { look, wood } = kit;
  const fur = lerpColor(wood, look.pale, 0.45);
  pen.limb(fur, [[0.4, -0.05], [0.56, -0.02], [0.6, -0.12]], [0.035, 0.03, 0.018]);
  pen.blob(fur, [[-0.4, 0.04], [-0.38, -0.2], [-0.14, -0.33], [0.2, -0.32], [0.42, -0.18], [0.44, 0.03], [0, 0.08]]);
  pen.blob(deep(look, wood, 0.2), [[0.04, -0.3], [0.24, -0.29], [0.3, -0.16], [0.14, -0.1], [0.02, -0.18]], 0);
  pen.limb(fur, [[-0.24, 0.02], [-0.5, 0.05]], [0.05, 0.042]);
  pen.limb(fur, [[0.28, 0.02], [0.08, 0.06]], [0.056, 0.044]);
  pen.ball(fur, -0.36, -0.1, 0.15, 0.125);
  pen.ball(fur, -0.5, -0.045, 0.09, 0.066);
  pen.ball(look.ink, -0.575, -0.065, 0.03, 0.024, 0, 0);
  pen.blob(deep(look, wood, 0.3), [[-0.3, -0.2], [-0.2, -0.16], [-0.18, 0.0], [-0.27, 0.02], [-0.33, -0.1]]);
  pen.arc(look.ink, 0.014, -0.42, -0.11, 0.03, 0.1 * Math.PI, 0.9 * Math.PI);
}

// scheme-mode: semantic — bg tints the paving, foregrounds are the coloured chalks and clothes
export const hopscotchCourtChains: PatternGenerator = {
  name: 'hopscotch-court-chains',
  displayName: 'Hopscotch Court Chains',
  description:
    'Hopscotch courts grow over the whole square: they cross, turn corners, climb steps and go around a sleeping dog. A postman, a bride, twins in step and a pigeon cannot resist, and one stone landed exactly on the line.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const courtSize = getParam(options, paramDefs, 'courtSize');
    const chalk = getParam(options, paramDefs, 'chalk');
    const hoppers = getParam(options, paramDefs, 'hoppers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 90);
    const [slideX, slideY, firstBlock, firstHopper, groundHue] = rolls(forkRand(rand), 5);
    const slabAt = forkPlaces(rand);
    const boxAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0135);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const level = (color: string) => Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)));
    const strong = colors.map((color) => toned(look, color, Math.max(night ? 0.52 : 0.42, Math.min(0.72, level(color)))));
    const wood = single ? lerpColor(ink, pale, 0.45) : lerpColor(near(look, 28, 0.5), near(look, 20, 0.42), 0.4);
    // Dark enough for chalk in every palette
    const ground = single ? lerpColor(ink, look.brights[0], night ? 0.24 : 0.5) : lerpColor(near(look, [205, 285, 165][Math.floor(groundHue * 3)], night ? 0.26 : 0.36), lerpColor(ink, pale, night ? 0.1 : 0.3), 0.34);
    const chalks = [lerpColor(pale, ground, 0.06), ...colors.map((color) => lerpColor(toned(look, color, 0.74), ground, 0.08))];

    const s = 0.475 * courtSize;
    const [wideBlock, deepBlock] = [7 * s, 5 * s];

    // Everything that lies flat is drawn on the ground itself
    ctx.save();
    ctx.transform(1, 0, SLANT, FLAT, 0, 0);
    const [reachU, reachV] = [halfX + halfY * SLANT + 0.4, halfY / FLAT + 0.2];
    const slab = 0.92;
    for (let j = Math.floor(-reachV / slab) - 2; j * slab < reachV + slab; j++) for (let i = Math.floor(-reachU / slab) - 2; i * slab < reachU + slab; i++) {
      const [a, b] = rolls(slabAt(i, j), 2);
      const [x, y] = [(i + slideX + wrap(j, 2) * 0.5) * slab, (j + slideY) * slab];
      pen.flat(a < 0.5 ? lerpColor(ground, ink, a * 0.24) : lerpColor(ground, pale, (a - 0.5) * 0.12), x, y, slab + 0.01, slab + 0.01);
      pen.line(lerpColor(ground, ink, 0.42), 0.016, [x, y + slab], [x, y], [x + slab, y]);
      if (b < 0.3) pen.line(lerpColor(ground, ink, 0.3), 0.01, [x + 0.2 + b, y + 0.2], [x + 0.36, y + 0.3 + b], [x + 0.4 + b * 0.6, y + 0.52]);
      if (b > 0.7) for (const [dx, dy] of [[0.24, 0.7], [0.6, 0.3], [0.76, 0.62]]) pen.disc(lerpColor(ground, pale, 0.12), x + dx * b, y + dy, 0.014);
    }

    interface Thing { depth: number; draw: () => void }
    const things: Thing[] = [];
    const blocks: { col: number; row: number; u: number; v: number; block: Block }[] = [];
    for (let row = Math.floor(-reachV / deepBlock) - 2; (row + slideY) * deepBlock < reachV + 1.6; row++) for (let col = Math.floor(-reachU / wideBlock) - 2; (col + slideX) * wideBlock < reachU + 0.4; col++) {
      const [u, v] = [(col + slideX) * wideBlock, (row + slideY) * deepBlock];
      if (u + wideBlock < -reachU || v + deepBlock < -reachV) continue;
      blocks.push({ col, row, u, v, block: BLOCKS[wrap(col * 2 + row * 3 + col * row + Math.floor(firstBlock * BLOCKS.length), BLOCKS.length)] });
    }

    const chalkBox = (p: Pen, own: readonly number[], x: number, y: number, home: number) => {
      const line1 = chalks[own[0] < 0.55 ? 0 : 1 + Math.floor(own[1] * colors.length)];
      const fill = chalks[Math.floor(own[2] * chalks.length)];
      const m = s * 0.03;
      const [a, b, c, d]: Dot[] = [[x + m, y + m], [x + s - m, y + m], [x + s - m, y + s - m], [x + m, y + s - m]];
      const rubbed = 0.16 - chalk * 0.12;
      if (own[3] < 0.2 + chalk * 0.5) { // Coloured in, with some haste
        p.flat(lerpColor(ground, fill, 0.2 + chalk * 0.16), x + s * 0.09, y + s * 0.09, s * 0.82, s * 0.82, s * 0.06);
        for (let i = 0; i < 6; i++) {
          const t = (i + 0.6 + own[4 + i] * 0.4) / 6;
          p.line(lerpColor(ground, fill, 0.4 + chalk * 0.22), 0.02, [x + s * (0.12 + Math.max(0, t * 1.5 - 0.76)), y + s * (0.12 + Math.min(0.76, t * 1.5))], [x + s * (0.12 + Math.min(0.76, t * 1.5)), y + s * (0.12 + Math.max(0, t * 1.5 - 0.76))]);
        }
      }
      for (const [k, [from, to]] of [[a, b], [b, c], [c, d], [d, a]].entries()) chalkLine(p, line1, from, to, 0.034, own, k * 5, rubbed);
      if (home) {
        const arch: Dot[] = Array.from({ length: 9 }, (_, i): Dot => [x + s / 2 - Math.cos((i / 8) * Math.PI) * (s / 2 - m), (home > 0 ? y : y + s) - home * Math.sin((i / 8) * Math.PI) * s * 0.62]);
        for (let i = 0; i < 8; i++) if (own[i + 6] > rubbed) p.line(line1, 0.034, arch[i], arch[i + 1]);
        p.arc(chalks[1], 0.022, x + s / 2, (home > 0 ? y : y + s) - home * s * 0.24, 0.05, 0, TAU);
      }
      if (own[10] < 0.5 + chalk * 0.4) {
        const doodle = DOODLES[Math.floor(own[11] * DOODLES.length)];
        const main = distinct(lerpColor(ground, fill, 0.4), [chalks[0], chalks[1 + Math.floor(own[12] * colors.length)]], 60);
        p.at(x + s / 2, y + s / 2, s * 2.3, (q) => doodle(q, main, chalks[1 + Math.floor(own[13] * colors.length)]), (own[14] - 0.5) * 0.5);
      }
    };

    for (const { col, row, u, v, block } of blocks) {
      for (const [k, [i, j, high]] of block.boxes.entries()) {
        if (high) continue;
        const home = block.homes.find(([a, b]) => a === i && b === j);
        chalkBox(pen, rolls(boxAt(col, row, k), 16), u + i * s, v + j * s, home ? home[2] : 0);
      }
      // Loose drawings where no court goes
      const [a, b, c, d] = rolls(boxAt(col, row, 90), 4);
      const quiet: Dot = [u + (b < 0.5 ? 1.4 : 5.6) * s, v + 4.2 * s];
      if (a < 0.4 + chalk * 0.6) pen.at(quiet[0], quiet[1], 1.7, (p) => DOODLES[Math.floor(c * DOODLES.length)](p, chalks[1 + Math.floor(d * colors.length)], chalks[0]), (d - 0.5) * 0.8);
    }
    ctx.restore();

    for (const { col, row, u, v, block } of blocks) {
      const kitOf = (k: number): Kit => {
        const [hue] = rolls(wearAt(col, row, k * 3 + 2), 1);
        const turn = Math.floor(hue * strong.length);
        return { look, ground, wood, any: (m) => strong[wrap(m + turn, strong.length)], tone: (h, l) => near(look, h, l), wears: [0, 1].map((w) => wearOf(look, wearAt(col, row, k * 3 + w), ground, [...strong, pale])) };
      };
      if (block.prop === 'steps') {
        const stone = night ? lerpColor(ground, pale, 0.3) : lerpColor(ground, pale, 0.5);
        for (const [i, high] of [[1, 0.13], [5, 0.13], [2, 0.26], [4, 0.26], [3, 0.39]]) {
          things.push({ depth: v + 3 * s - 0.02 + high * 0.01, draw: () => {
            const corner = (a: number, b: number): Dot => { const [x, y] = seen(u + (i + a) * s, v + (2 + b) * s); return [x, y - high]; };
            const [x0, y0] = corner(-0.02, 1.08);
            const [x1] = corner(1.02, 1.08);
            pen.box(deep(look, stone, 0.34), x0, y0, x1 - x0, high, 0.004);
            pen.poly(stone, [corner(-0.02, -0.08), corner(1.02, -0.08), corner(1.02, 1.08), corner(-0.02, 1.08)]);
            ctx.save();
            const [gx, gy] = seen(u + i * s, v + 2 * s);
            ctx.translate(gx, gy - high);
            ctx.transform(1, 0, SLANT, FLAT, 0, 0);
            const own = rolls(boxAt(col, row, i + 40), 16);
            const chalkTone = chalks[1 + Math.floor(own[1] * colors.length)];
            const edge = distinct(stone, [ink, ground], 60);
            pen.flat(lerpColor(stone, chalkTone, 0.4), s * 0.1, s * 0.1, s * 0.8, s * 0.8, s * 0.06);
            for (const [k, [from, to]] of ([[[0.05, 0.05], [0.95, 0.05]], [[0.95, 0.05], [0.95, 0.95]], [[0.95, 0.95], [0.05, 0.95]], [[0.05, 0.95], [0.05, 0.05]]] as Dot[][]).entries()) chalkLine(pen, night ? chalks[0] : lerpColor(edge, stone, 0.1), [from[0] * s, from[1] * s], [to[0] * s, to[1] * s], 0.03, own, k * 5, 0.05);
            pen.at(s / 2, s / 2, s * 2.3, (p) => DOODLES[Math.floor(own[11] * DOODLES.length)](p, night ? chalks[0] : lerpColor(edge, stone, 0.1), deep(look, chalkTone, 0.3)));
            ctx.restore();
          } });
        }
      }
      if (block.prop === 'dog') {
        const [x, y] = seen(u + 3.5 * s, v + 2.75 * s);
        things.push({ depth: v + 2.8 * s, draw: () => {
          pen.disc(lerpColor(ground, ink, 0.5), x + 0.08, y + 0.05, 0.58, 0.09);
          pen.at(x, y, 1.05 * courtSize, (p) => dog(p, kitOf(9)));
        } });
      }
      const order = wrap(col + row * 3 + Math.floor(firstHopper * 7), 7) * 3;
      for (const [slot, [i, j, high = 0]] of block.hops.entries()) {
        const [own, turn] = rolls(wearAt(col, row, slot + 60), 2);
        const hopper = HOPPERS[wrap(order + slot, HOPPERS.length)];
        const at = { u: u + (i + 0.5) * s, v: v + (j + 0.62) * s };
        const [x, y] = seen(at.u, at.v);
        things.push({ depth: at.v + high * 3, draw: () => {
          if (own >= hoppers) { // Only a stone waits in this box
            pen.disc(lerpColor(ground, ink, 0.5), x + 0.03, y - high + 0.02, 0.08, 0.03);
            pen.blob(lerpColor(ink, pale, 0.62), [[x - 0.07, y - high + 0.02], [x - 0.05, y - high - 0.04], [x + 0.03, y - high - 0.05], [x + 0.08, y - high], [x + 0.04, y - high + 0.035]]);
            return;
          }
          const shade = (hopper.shade ?? 0.2) * (1 - hopper.up * 0.8);
          pen.disc(lerpColor(high ? lerpColor(ground, pale, 0.4) : ground, ink, 0.56), x + 0.04 + hopper.up * 0.12, y - high + 0.015, shade, shade * 0.3);
          pen.at(x, y - high - hopper.up * 0.85, 0.94, (p) => hopper.draw(p, kitOf(slot)), (turn - 0.5) * hopper.up * 0.5);
        } });
      }
      // Sticks of chalk that somebody dropped
      const lost = rolls(boxAt(col, row, 91), 9);
      for (let k = 0; k < 3; k++) {
        const [cu, cv] = [u + ([0.6, 5.5, 6.4][k] + lost[k] * 0.5) * s, v + ([0.5, 0.55, 3.7][k] + lost[k + 3] * 0.6) * s];
        const [x, y] = seen(cu, cv);
        things.push({ depth: cv, draw: () => {
          if (k === 1 && lost[8] < 0.5) { // The whole box
            pen.disc(lerpColor(ground, ink, 0.5), x + 0.05, y + 0.03, 0.19, 0.05);
            const box = strong[Math.floor(lost[7] * strong.length)];
            pen.poly(deep(look, box, 0.5), [[x - 0.13, y - 0.13], [x + 0.15, y - 0.13], [x + 0.13, y - 0.05], [x - 0.15, y - 0.05]]);
            for (let i = 0; i < 6; i++) pen.box(chalks[i % chalks.length], x - 0.125 + i * 0.044, y - 0.16 + (i % 3) * 0.018, 0.034, 0.12, 0.01, 0.009);
            pen.box(box, x - 0.15, y - 0.06, 0.28, 0.1, 0.01);
            return;
          }
          pen.disc(lerpColor(ground, ink, 0.5), x + 0.015, y + 0.022, 0.075, 0.018);
          pen.at(x, y, 1, (p) => { p.box(chalks[1 + Math.floor(lost[k + 6] * colors.length)], -0.07, -0.02, 0.14, 0.036, 0.014, 0.01); p.disc(pale, 0.062, -0.002, 0.008, 0.015); }, (lost[k] - 0.5) * 1.4);
        } });
      }
    }
    things.sort((a, b) => a.depth - b.depth);
    for (const thing of things) thing.draw();
    ctx.restore();
  },
};
