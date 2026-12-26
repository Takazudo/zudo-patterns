import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shopSize', label: 'Shop Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'capes', label: 'Stripes of a Cape', min: 5, max: 17, step: 2, defaultValue: 11 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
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

// ── The shop ─────────

interface Shop {
  look: Look;
  wall: string;
  steel: string;
  gold: string;
  /** Two colours of the cape */
  cape: readonly [string, string];
  /** Clothes and hair of the one in the chair */
  wear: Wear;
  stripes: number;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
}

/** The customer sits at x = 0 with the middle of the head at this height */
const HEAD_Y = -0.97;
const HEAD = 0.165;

const capeEdge = (side: number, open = 1): readonly Dot[] => [[side * 0.085, -0.83], [side * 0.23, -0.755], [side * 0.36 * open, -0.52], [side * 0.47 * open, -0.2]];

/** The striped cloth hangs from the neck like a tent */
function drawCape(pen: Pen, { look, cape, stripes }: Shop, open = 1) {
  const [one, two] = cape;
  const left = capeEdge(-1, open);
  const right = capeEdge(1, open);
  const trace = (c: Ctx) => {
    c.moveTo(...left[0]);
    c.quadraticCurveTo(left[1][0], left[1][1] - 0.03, left[2][0], left[2][1]);
    c.quadraticCurveTo(left[2][0] - 0.06 * open, -0.36, ...left[3]);
    const folds = 5;
    for (let i = 0; i < folds; i++) {
      const [a, b] = [mix(left[3][0], right[3][0], i / folds), mix(left[3][0], right[3][0], (i + 1) / folds)];
      const drop = (t: number) => -0.2 + 0.07 * Math.sin(t * Math.PI);
      c.quadraticCurveTo((a + b) / 2, drop((i + 0.5) / folds) + 0.05, b, drop((i + 1) / folds));
    }
    c.quadraticCurveTo(right[2][0] + 0.06 * open, -0.36, ...right[2]);
    c.quadraticCurveTo(right[1][0], right[1][1] - 0.03, ...right[0]);
    c.closePath();
  };
  pen.form(one, trace);
  pen.clip(trace, () => {
    /** A line from the neck to the hem, at a share from left (-1) to right (1) */
    const ray = (s: number): Dot[] => [[s * 0.075, -0.88], [s * 0.19, -0.76], [s * 0.34 * open, -0.5], [s * 0.46 * open, -0.24], [s * 0.52 * open, -0.05]];
    for (let i = 0; i < stripes; i += 2) {
      const [a, b] = [ray((i / stripes) * 2 - 1), ray(((i + 1) / stripes) * 2 - 1)];
      pen.form(two, (c) => {
        traceSmooth(c, a, false);
        for (const point of [...b].reverse()) c.lineTo(...point);
        c.closePath();
      }, 0);
    }
    // Knees under the cloth, and the side away from the light
    pen.facet(withAlpha(look.ink, 0.13), [0.12, -0.9], [0.3, -0.5], [0.24, 0], [0.6, 0], [0.6, -0.9]);
    for (const x of [-0.16, 0.14]) pen.curve(withAlpha(look.ink, 0.28), 0.014, [[x * 0.8, -0.5], [x * 1.5, -0.46], [x * 1.75, -0.34], [x * 1.7, -0.12]]);
  });
  // The collar
  pen.limb(two, [[-0.095, -0.835], [0, -0.8], [0.095, -0.835]], [0.026, 0.03, 0.026]);
}

function chairBase(pen: Pen, { look, steel }: Shop) {
  pen.disc(withAlpha(look.ink, 0.25), 0, 0.03, 0.42, 0.06);
  pen.ball(steel, 0, 0.01, 0.25, 0.045);
  pen.box(steel, -0.05, -0.2, 0.1, 0.2, 0.02);
  pen.line(light(look, steel, 0.6), 0.018, [-0.022, -0.18], [-0.022, -0.03]);
  pen.box(steel, -0.17, -0.085, 0.34, 0.035, 0.015);
}

function chairBack(pen: Pen, { look, steel }: Shop, seat: string) {
  pen.box(steel, -0.035, -1.02, 0.07, 0.24, 0.01);
  pen.box(seat, -0.15, -1.13, 0.3, 0.14, 0.05);
  pen.box(seat, -0.27, -0.86, 0.54, 0.6, 0.09);
  for (const side of [-1, 1]) {
    pen.box(steel, side * 0.43 - 0.03, -0.46, 0.06, 0.24, 0.02);
    pen.box(seat, side * 0.43 - 0.055, -0.5, 0.11, 0.07, 0.03);
  }
  pen.curve(light(look, seat, 0.4), 0.014, [[-0.22, -0.74], [-0.2, -0.82], [-0.1, -0.83]]);
}

const shoes = (pen: Pen, color: string, x = 0.085, y = -0.1) => {
  for (const side of [-1, 1]) pen.box(color, side * x - 0.055, y - 0.035, 0.11, 0.07, [0.03, 0.03, 0.02, 0.02]);
};

/** The head of the customer, from the front or from behind */
const headAt = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0) => pen.at(x, y, size, draw, turn, false, 0.1);

// ── Tools ─────────

const scissors = (steel: string, handle: string, turn = 0.5) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  for (const side of [-1, 1]) {
    p.line(steel, 0.02, [0, 0], [side * 0.022, -0.13]);
    p.arc(handle, 0.014, side * 0.026, 0.035, 0.022, 0, TAU);
  }
}, turn);
const comb = (color: string, turn = 0.3) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.box(color, -0.012, -0.15, 0.022, 0.16, 0.006, 0.01);
  for (let i = 0; i < 8; i++) p.line(color, 0.008, [0.01, -0.145 + i * 0.018], [0.045, -0.145 + i * 0.018]);
}, turn);
const razor = (steel: string, handle: string) => (pen: Pen) => {
  pen.line(handle, 0.024, [-0.02, 0.05], [0.02, 0]);
  pen.poly(steel, [[0.02, 0], [0.13, -0.05], [0.14, -0.015], [0.04, 0.035]], 0.01);
};
const spray = (color: string, cloud: string) => (pen: Pen) => {
  pen.box(color, -0.03, -0.1, 0.06, 0.13, 0.015);
  pen.box(pen.look.pale, -0.018, -0.13, 0.036, 0.03, 0.008, 0.01);
  for (const [x, y, r] of [[-0.08, -0.13, 0.025], [-0.13, -0.16, 0.035], [-0.13, -0.1, 0.03], [-0.19, -0.13, 0.045]]) pen.disc(cloud, x, y, r);
};

/** Who works at the chair: from which side, with which hands and tools (in the plane of the chair) */
interface Helper {
  side: -1 | 1;
  /** Where the two hands go, the rear one first */
  hands: readonly [Dot, Dot];
  held?: (shop: Shop) => readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  mood?: Mood;
  /** Stands on a step */
  up?: number;
  far?: number;
}

const BARBER = 1.3;

function drawBarber(pen: Pen, shop: Shop, wear: Wear, { side, hands, held, mood, up = 0, far = 0.56 }: Helper) {
  const { look, any } = shop;
  if (up) {
    pen.box(any(3), side * far - 0.16, 0.04 - up, 0.32, up, 0.02);
    pen.flat(deep(look, any(3), 0.3), side * far - 0.16, 0.04 - up * 0.55, 0.32, 0.02);
  }
  const place = (hand: Dot): Dot => [(hand[0] - side * far) / BARBER, (hand[1] + up - 0.03) / BARBER];
  const pair = held?.(shop) ?? [scissors(shop.steel, any(1), -side * 0.7), comb(shop.gold, -side * 0.9)];
  // The hand on the left of the drawing comes first
  const [left, right] = side < 0 ? [0, 1] : [1, 0];
  const apron = distinct(wear.top, [look.pale, any(0), look.ink], 90);
  pen.at(side * far, 0.03 - up, BARBER, (p) => drawPerson(p, wear, posed({ face: -side * 0.75, hands: [place(hands[left]), place(hands[right])], feet: [[-0.07, 0], [0.07, 0.01]], legs: [0, 0], arms: [side < 0 ? -1 : 1, side < 0 ? -1 : 1], neck: [-side * 0.02, -0.78] }), {
    mood,
    held: [pair[left], pair[right]],
    torso: (t) => {
      // An apron with thin stripes
      const cloth = (c: Ctx) => {
        c.moveTo(-0.045, 0.07);
        c.lineTo(0.045, 0.07);
        c.lineTo(0.07, 0.2);
        c.lineTo(0.1, 0.52);
        c.lineTo(-0.1, 0.52);
        c.lineTo(-0.07, 0.2);
        c.closePath();
      };
      t.form(apron, cloth, 0.014);
      t.clip(cloth, () => { for (const x of [-0.075, -0.025, 0.025, 0.075]) t.line(distinct(apron, [any(2), look.ink], 80), 0.014, [x, 0], [x, 0.6]); });
    },
  }), 0, false, 0.022);
}

// ── Customers ─────────

interface Customer {
  /** The whole front, with the cape; the pen stands at the chair */
  front: (pen: Pen, shop: Shop) => void;
  /** The same head from behind, in the mirror; the head has a radius of one */
  rear?: (pen: Pen, shop: Shop) => void;
  helpers: readonly Helper[];
  /** The chair leans back */
  tilt?: number;
  /** Changes of clothes and hair */
  wear?: (shop: Omit<Shop, 'wear'>, wear: Wear) => Partial<Wear>;
}

const face = (pen: Pen, shop: Shop, mood: Mood, turn = 0, over?: (pen: Pen) => void, size = HEAD, y = HEAD_Y) => {
  headAt(pen, 0, y, size, (head) => drawHead(head, shop.wear, turn, false, mood, over));
};
const seated = (pen: Pen, shop: Shop, open = 1) => {
  shoes(pen, shop.wear.shoe);
  pen.limb(shop.wear.skin, [[0, -0.86], [0, -0.78]], [0.055, 0.06], 0);
  drawCape(pen, shop, open);
};
const hairLines = (pen: Pen, color: string, lines: readonly (readonly Dot[])[], width: number) => {
  for (const points of lines) pen.curve(color, width, points);
};

/** Fur in a wild or a combed star around a head of radius one */
function mane(pen: Pen, color: string, tips: string, wild: boolean) {
  const rings = wild ? [[2.5, 17, tips], [2.0, 15, color], [1.55, 13, lerpColor(color, tips, 0.4)]] as const : [[1.95, 12, tips], [1.6, 11, color]] as const;
  for (const [r, n, tone] of rings) {
    if (wild) pen.form(tone, (c) => {
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU - 1.57;
        const long = r * (1 + ((i * 7) % 5) * 0.06);
        c.lineTo(...polar(r * 0.72, a - TAU / n / 2));
        c.quadraticCurveTo(...polar(r * 0.86, a - 0.05), ...polar(long, a + ((i * 3) % 4 - 1.5) * 0.07));
      }
      c.closePath();
    });
    else for (let i = 0; i < n; i++) {
      const [x, y] = polar(r * 0.8, (i / n) * TAU - 1.57);
      pen.ball(tone, x, y, r * 0.27);
      pen.arc(deep(pen.look, tone, 0.35), 0.07, x, y, r * 0.13, i, i + 4.6);
    }
  }
}

function lionFace(pen: Pen, fur: string, mood: 'grumpy' | 'proud') {
  const { look } = pen;
  for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.8, -0.82, 0.34);
    pen.disc(deep(look, fur, 0.3), side * 0.8, -0.8, 0.17);
  }
  pen.blob(fur, [[0, -1.06], [0.86, -0.7], [1, 0.1], [0.66, 0.84], [0, 1.02], [-0.66, 0.84], [-1, 0.1], [-0.86, -0.7]]);
  const line = distinct(fur, [look.ink, look.pale], 90);
  for (const side of [-1, 1]) {
    if (mood === 'proud') pen.arc(line, 0.1, side * 0.4, -0.12, 0.17, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(line, side * 0.4, -0.08, 0.12, 0.15);
      pen.line(line, 0.11, [side * 0.18, -0.3], [side * 0.6, -0.46]);
    }
    pen.ball(light(look, fur, 0.62), side * 0.25, 0.46, 0.3, 0.24, 0, 0.05);
    for (const y of [0.4, 0.56]) pen.line(line, 0.035, [side * 0.42, y], [side * 0.9, y - 0.08 + (y - 0.4)]);
  }
  pen.form(line, (c) => {
    c.moveTo(-0.22, 0.14);
    c.quadraticCurveTo(0, 0.06, 0.22, 0.14);
    c.quadraticCurveTo(0.1, 0.38, 0, 0.38);
    c.quadraticCurveTo(-0.1, 0.38, -0.22, 0.14);
  }, 0);
  if (mood === 'proud') pen.arc(line, 0.09, 0, 0.52, 0.28, 0.15 * Math.PI, 0.85 * Math.PI);
  else pen.arc(line, 0.09, 0, 0.94, 0.26, 1.2 * Math.PI, 1.8 * Math.PI);
}

const lionTones = ({ look }: Shop) => {
  const coat = look.single ? lerpColor(look.ink, look.pale, 0.66) : lerpColor(near(look, 40, 0.72), look.pale, 0.12);
  return [coat, look.single ? lerpColor(look.ink, look.pale, 0.3) : lerpColor(near(look, 24, 0.44), near(look, 12, 0.4), 0.4), look.single ? lerpColor(look.ink, look.pale, 0.16) : lerpColor(near(look, 16, 0.32), look.ink, 0.2)] as const;
};

const poodleFur = ({ look, wall, tone }: Shop) => distinct(wall, [look.single ? look.pale : lerpColor(tone(340, 0.78), look.pale, 0.5), look.pale, tone(340, 0.5)], 40);

const CUSTOMERS: readonly Customer[] = [
  { // A beard that needs two barbers
    wear: () => ({ style: 6, beard: 0, child: false }),
    helpers: [
      { side: -1, hands: [[-0.33, -0.66], [-0.3, -0.42]], far: 0.68, mood: 'calm' },
      { side: 1, hands: [[0.34, -0.7], [0.32, -0.46]], far: 0.68, mood: 'open', held: (shop) => [comb(shop.any(0), -0.5), scissors(shop.steel, shop.any(1), -1)] },
    ],
    front: (pen, shop) => {
      const { look, wear } = shop;
      seated(pen, shop);
      face(pen, shop, 'closed');
      const strand = light(look, wear.hair, 0.3);
      pen.blob(wear.hair, [[-0.158, -0.96], [-0.11, -0.905], [0, -0.92], [0.11, -0.905], [0.158, -0.96], [0.27, -0.74], [0.35, -0.5], [0.31, -0.28], [0.2, -0.1], [0.1, -0.13], [0, -0.05], [-0.12, -0.13], [-0.22, -0.1], [-0.31, -0.28], [-0.35, -0.5], [-0.27, -0.74]]);
      hairLines(pen, strand, [-0.82, -0.5, -0.17, 0.17, 0.5, 0.82].map((s) => [[s * 0.11, -0.86], [s * 0.26, -0.64], [s * 0.31 + 0.02, -0.42], [s * 0.22, -0.18]] as Dot[]), 0.014);
      for (const side of [-1, 1]) pen.limb(light(look, wear.hair, 0.16), [[side * 0.01, -0.91], [side * 0.09, -0.9], [side * 0.17, -0.95]], [0.026, 0.026, 0.006], 0.012);
      pen.arc(distinct(wear.hair, [wear.skin, look.pale], 60), 0.02, 0, -0.875, 0.035, 0.15 * Math.PI, 0.85 * Math.PI);
      // A small bird has moved in
      const bird = distinct(wear.hair, [shop.tone(200, 0.62), look.pale], 90);
      pen.ball(deep(look, wear.hair, 0.4), 0.13, -0.42, 0.075, 0.06);
      pen.ball(bird, 0.13, -0.44, 0.042);
      pen.disc(look.ink, 0.12, -0.45, 0.009);
      pen.facet(shop.gold, [0.092, -0.45], [0.055, -0.438], [0.094, -0.427]);
      pen.at(-0.06, -0.24, 1, comb(shop.gold, 0.9));
    },
  },
  { // The lion before
    helpers: [{ side: -1, hands: [[-0.3, -1.2], [-0.42, -0.92]], far: 0.72, mood: 'open', held: (shop) => [comb(shop.any(0), 0.6), null] }],
    front: (pen, shop) => {
      const [coat, hair, tips] = lionTones(shop);
      for (const side of [-1, 1]) pen.ball(coat, side * 0.1, -0.1, 0.085, 0.05);
      drawCape(pen, shop);
      headAt(pen, 0, HEAD_Y, HEAD * 1.06, (head) => {
        mane(head, hair, tips, true);
        lionFace(head, coat, 'grumpy');
        // What the savanna left behind
        for (const [x, y, k] of [[-1.7, -0.9, 0], [1.6, -1.2, 1], [1.9, 0.5, 0]] as const) head.blob(k ? shop.tone(46, 0.74) : shop.tone(130, 0.45), [[x, y], [x + 0.3, y - 0.18], [x + 0.6, y], [x + 0.3, y + 0.18]]);
      });
    },
    rear: (pen, shop) => {
      const [, hair, tips] = lionTones(shop);
      mane(pen, hair, tips, true);
      pen.disc(hair, 0, 0, 1.2);
      hairLines(pen, tips, [[[0, -0.8], [0.1, 0], [0, 0.8]], [[-0.6, -0.6], [-0.7, 0.1], [-0.5, 0.8]], [[0.6, -0.6], [0.7, 0.1], [0.5, 0.8]]], 0.07);
    },
  },
  { // The lion after
    helpers: [{ side: 1, hands: [[0.38, -1.1], [0.46, -0.86]], far: 0.72, mood: 'laugh', held: (shop) => [null, spray(shop.any(2), withAlpha(shop.look.pale, 0.8))] }],
    front: (pen, shop) => {
      const [coat, hair] = lionTones(shop);
      for (const side of [-1, 1]) pen.ball(coat, side * 0.1, -0.1, 0.085, 0.05);
      drawCape(pen, shop);
      headAt(pen, 0, HEAD_Y, HEAD * 1.06, (head) => {
        mane(head, light(shop.look, hair, 0.12), hair, false);
        lionFace(head, coat, 'proud');
        const bow = distinct(hair, [shop.tone(330, 0.56), shop.tone(200, 0.6), shop.look.pale], 80);
        for (const side of [-1, 1]) head.poly(bow, [[0.62, -1.5], [0.62 + side * 0.62, -1.86], [0.62 + side * 0.62, -1.14]]);
        head.ball(bow, 0.62, -1.5, 0.17);
      });
    },
    rear: (pen, shop) => {
      const [, hair] = lionTones(shop);
      mane(pen, light(shop.look, hair, 0.12), hair, false);
      pen.disc(hair, 0, 0, 1.24);
      for (let i = 0; i < 7; i++) pen.arc(deep(shop.look, hair, 0.4), 0.07, ...polar(i ? 0.72 : 0, i * 1.05), 0.26, i, i + 4.6);
    },
  },
  { // A child on a board
    wear: () => ({ child: true, beard: 0, specs: false, style: 5 }),
    helpers: [{ side: -1, hands: [[-0.17, -1.1], [-0.2, -0.93]] }],
    front: (pen, shop) => {
      const { look, wear, any } = shop;
      pen.box(shop.tone(34, 0.56), -0.52, -0.5, 1.04, 0.075, 0.015);
      for (const side of [-1, 1]) {
        pen.limb(wear.skin, [[side * 0.09, -0.36], [side * 0.1, -0.22]], [0.036, 0.03]);
        pen.box(look.pale, side * 0.1 - 0.036, -0.25, 0.072, 0.06, 0.01);
        pen.box(any(1), side * 0.1 - 0.05, -0.2, 0.1, 0.075, [0.03, 0.03, 0.02, 0.02]);
      }
      pen.at(0, -0.16, 0.84, (p) => {
        p.limb(wear.skin, [[0, -0.86], [0, -0.78]], [0.055, 0.06], 0);
        drawCape(p, shop, 0.76);
      });
      face(pen, shop, 'smile', 0, undefined, HEAD * 0.98, -0.985);
      // A lollipop for a brave one
      pen.line(look.pale, 0.018, [0.2, -0.56], [0.24, -0.72]);
      pen.ball(wear.skin, 0.2, -0.56, 0.036);
      pen.ball(any(0), 0.25, -0.77, 0.062);
      pen.stroke(light(look, any(0), 0.7), 0.014, (c) => { for (let i = 0; i <= 14; i++) c.lineTo(...polar(0.004 + i * 0.0034, i * 0.62, 0.25, -0.77)); });
    },
  },
  { // A poodle gives orders
    helpers: [{ side: -1, hands: [[-0.36, -0.86], [-0.3, -0.74]], far: 0.66, mood: 'sour', held: (shop) => [(p) => {
      p.box(shop.look.pale, -0.06, -0.09, 0.12, 0.15, 0.008, 0.01);
      for (const y of [-0.05, -0.02, 0.01]) p.line(shop.look.ink, 0.008, [-0.04, y], [0.035, y]);
    }, (p) => p.line(shop.any(0), 0.02, [0.01, 0.02], [-0.03, -0.09])] }],
    front: (pen, shop) => {
      const { look, any } = shop;
      const fur = poodleFur(shop);
      const shade = deep(look, fur, 0.2);
      const pompon = (p: Pen, x: number, y: number, r: number) => {
        p.form(fur, (c) => {
          for (let i = 0; i < 9; i++) c.arc(x + Math.cos(i * 0.698) * r * 0.72, y + Math.sin(i * 0.698) * r * 0.72, r * 0.36, i * 0.698 - 1.1, i * 0.698 + 1.1);
          c.closePath();
        });
        for (const [dx, dy] of [[-0.3, -0.2], [0.24, 0.1], [-0.1, 0.36]]) p.arc(shade, r * 0.09, x + dx * r, y + dy * r, r * 0.2, 0.5, 3.4);
      };
      for (const side of [-1, 1]) pompon(pen, side * 0.12, -0.1, 0.075);
      drawCape(pen, shop);
      pen.limb(fur, [[0.2, -0.66], [0.38, -0.72], [0.45, -0.96]], [0.045, 0.036, 0.03]);
      pompon(pen, 0.45, -0.97, 0.085);
      // It conducts the whole haircut
      pen.line(shop.gold, 0.02, [0.47, -0.92], [0.27, -1.2]);
      pen.disc(look.pale, 0.27, -1.2, 0.02);
      for (const side of [-1, 1]) pompon(pen, side * 0.2, -0.95, 0.12);
      pompon(pen, 0, -1.19, 0.2);
      headAt(pen, 0, HEAD_Y, HEAD * 0.78, (head) => {
        head.blob(fur, [[0, -0.95], [0.66, -0.56], [0.74, 0.1], [0.4, 0.96], [0, 1.1], [-0.4, 0.96], [-0.74, 0.1], [-0.66, -0.56]]);
        for (const side of [-1, 1]) {
          head.disc(look.ink, side * 0.33, -0.1, 0.12, 0.15);
          head.line(look.ink, 0.1, [side * 0.16, -0.4], [side * 0.52, -0.5]);
        }
        head.ball(look.ink, 0, 0.5, 0.2, 0.15);
        head.disc(look.ink, 0, 0.88, 0.15, 0.13);
        head.limb(any(0), [[-0.42, 1.2], [0, 1.36], [0.42, 1.2]], [0.12, 0.13, 0.12]);
      });
      // This, but larger
      bubble(pen, look.pale, 0.42, -1.36, 0.17, 0.12, [0.22, -1.12]);
      pen.ball(any(1), 0.42, -1.39, 0.055, 0.05, 0, 0.01);
      for (const side of [-1, 1]) pen.ball(any(1), 0.42 + side * 0.075, -1.34, 0.036, 0.036, 0, 0.01);
    },
    rear: (pen, shop) => {
      const { look } = shop;
      const fur = poodleFur(shop);
      for (const [x, y, r] of [[-1.1, 0.2, 0.7], [1.1, 0.2, 0.7], [0, 0.1, 1], [0, -1.2, 1.15]]) pen.ball(fur, x, y, r);
      for (const [x, y] of [[-0.4, -1.3], [0.3, -1.6], [0.2, -0.9], [-0.2, 0.2], [0.4, 0.4]]) pen.arc(deep(look, fur, 0.25), 0.08, x, y, 0.24, 0.5, 3.4);
    },
  },
  { // One single hair, cut with great care
    wear: (shop) => ({ style: 6, beard: 1, child: false, hair: lerpColor(shop.look.ink, shop.look.pale, 0.74), specs: false }),
    helpers: [{ side: -1, hands: [[-0.05, -1.3], [-0.12, -1.14]], far: 0.5, up: 0.12, mood: 'calm', held: (shop) => [scissors(shop.steel, shop.any(0), 1.3), (p) => {
      p.line(shop.gold, 0.02, [0, 0], [0.03, -0.07]);
      p.ball(withAlpha(near(shop.look, 200, 0.8), 0.5), 0.05, -0.13, 0.065, 0.065, 0, 0.016);
    }] }],
    front: (pen, shop) => {
      seated(pen, shop);
      face(pen, shop, 'open');
      pen.disc(withAlpha(shop.look.pale, 0.5), -0.06, -1.08, 0.036, 0.018, -0.5);
      pen.curve(shop.look.ink, 0.013, [[0.01, -1.13], [0.0, -1.22], [0.05, -1.28], [0.03, -1.35]]);
    },
  },
  { // A large round afro, shaped with a pick
    wear: (shop) => ({ style: 0, beard: 0, child: false, specs: false, skin: shop.look.skins[2 % shop.look.skins.length], hair: shop.look.hairs[0] }),
    helpers: [{ side: 1, hands: [[0.27, -1.24], [0.3, -0.98]], far: 0.62, held: (shop) => [(p) => {
      p.line(shop.gold, 0.03, [0.05, 0.05], [0.02, -0.02]);
      for (const k of [-1, 0, 1]) p.line(shop.gold, 0.01, [0.02 + k * 0.016, -0.02], [-0.03 + k * 0.016, -0.12]);
    }, null] }],
    front: (pen, shop) => {
      const { look, wear, gold } = shop;
      shoes(pen, wear.shoe);
      const edge = light(look, wear.hair, 0.16);
      const puff = (c: Ctx) => {
        for (let i = 0; i < 22; i++) {
          const a = (i / 22) * TAU;
          c.arc(Math.cos(a) * 0.285, -1.03 + Math.sin(a) * 0.27, 0.05, a - 1.3, a + 1.3);
        }
        c.closePath();
      };
      pen.form(wear.hair, puff);
      for (let i = 0; i < 26; i++) pen.arc(edge, 0.011, ...polar(0.13 + ((i * 37) % 17) * 0.009, i * 2.4, 0, -1.04), 0.022, i, i + 3.6);
      pen.limb(wear.skin, [[0, -0.86], [0, -0.78]], [0.055, 0.06], 0);
      drawCape(pen, shop);
      headAt(pen, 0, HEAD_Y + 0.02, HEAD * 0.95, (head) => {
        drawHead(head, { ...wear, style: 6, hair: wear.hair }, 0, false, 'closed');
        head.blob(wear.hair, [[-0.98, 0], [-1.04, -0.8], [0, -1.24], [1.04, -0.8], [0.98, 0], [0.76, -0.46], [0, -0.66], [-0.76, -0.46]], 0);
        for (const side of [-1, 1]) head.arc(gold, 0.09, side * 0.98, 0.56, 0.2, 0, TAU);
      });
    },
    rear: (pen, { look, wear }) => {
      pen.form(wear.hair, (c) => {
        for (let i = 0; i < 22; i++) c.arc(Math.cos((i / 22) * TAU) * 1.72, -0.35 + Math.sin((i / 22) * TAU) * 1.62, 0.3, (i / 22) * TAU - 1.3, (i / 22) * TAU + 1.3);
        c.closePath();
      });
      for (let i = 0; i < 24; i++) pen.arc(light(look, wear.hair, 0.16), 0.07, ...polar(0.2 + ((i * 37) % 17) * 0.08, i * 2.4, 0, -0.35), 0.14, i, i + 3.6);
    },
  },
  { // Many braids with beads, and it takes all afternoon
    wear: (shop) => ({ style: 0, beard: 0, child: false, specs: false, skin: shop.look.skins[4 % shop.look.skins.length], hair: shop.look.hairs[2] }),
    helpers: [
      { side: -1, hands: [[-0.4, -0.94], [-0.33, -0.78]], far: 0.7, held: () => [null, null] },
      { side: 1, hands: [[0.38, -0.98], [0.32, -0.76]], far: 0.7, mood: 'laugh', held: () => [null, null] },
    ],
    front: (pen, shop) => {
      const { look, wear, any } = shop;
      seated(pen, shop);
      const beads = [any(0), look.pale, any(2)];
      const braid = (points: readonly Dot[], k: number) => {
        pen.limb(wear.hair, points, [0.024, 0.024, 0.016], 0.01);
        const spots = sampleLimb(points, [0.02], 7);
        spots.forEach(([x, y], i) => i % 2 && pen.line(light(look, wear.hair, 0.28), 0.008, [x - 0.014, y - 0.01], [x + 0.014, y + 0.01]));
        const [ex, ey] = points[points.length - 1];
        pen.ball(beads[k % 3], ex, ey, 0.024, 0.024, 0, 0.009);
      };
      for (const side of [-1, 1]) {
        for (let i = 0; i < 4; i++) braid([[side * (0.06 + i * 0.03), -1.09], [side * (0.18 + i * 0.012), -0.94], [side * (0.12 + i * 0.05), -0.62 + i * 0.03]], i + (side > 0 ? 1 : 0));
        braid([[side * 0.1, -1.1], [side * 0.24, -1.05], [side * 0.39, -0.94]], 1);
      }
      face(pen, shop, 'smile', 0, (head) => {
        for (const x of [-0.5, -0.17, 0.17, 0.5]) head.curve(light(look, wear.hair, 0.28), 0.06, [[x * 0.7, -0.6], [x * 0.8, -0.86], [x * 0.5, -1.04]]);
      });
      for (let i = 0; i < 3; i++) pen.disc(beads[i], -0.05 + i * 0.05, -1.13 - (i === 1 ? 0.012 : 0), 0.016);
    },
    rear: (pen, { look, wear, any }) => {
      drawHead(pen, wear, 0, true, 'smile');
      for (let i = 0; i < 7; i++) {
        const x = (i - 3) * 0.3;
        pen.limb(wear.hair, [[x * 0.7, -0.4], [x, 0.6], [x * 1.1, 1.7]], [0.15, 0.15, 0.1]);
        pen.disc([any(0), look.pale, any(2)][i % 3], x * 1.1, 1.8, 0.15);
      }
    },
  },
  { // Foam up to the ears
    tilt: 0.13,
    wear: () => ({ child: false, beard: 0, style: 7, specs: false }),
    helpers: [{ side: -1, hands: [[-0.17, -0.9], [-0.3, -0.74]], held: (shop) => [razor(shop.steel, shop.any(0)), (p) => {
      p.box(shop.any(2), -0.05, -0.05, 0.1, 0.09, [0.01, 0.01, 0.04, 0.04]);
      for (const [x, r] of [[-0.03, 0.03], [0.02, 0.036]]) p.ball(shop.look.pale, x, -0.06, r, r, 0, 0.01);
    }] }],
    front: (pen, shop) => {
      seated(pen, shop);
      face(pen, shop, 'closed');
      const foam = shop.look.pale;
      pen.form(foam, (c) => {
        const dots: readonly (readonly [number, number, number])[] = [[-0.15, -0.95, 0.045], [-0.135, -0.87, 0.055], [-0.07, -0.81, 0.06], [0.01, -0.79, 0.062], [0.09, -0.82, 0.056], [0.14, -0.88, 0.05], [0.15, -0.95, 0.042], [0.06, -0.92, 0.042], [-0.06, -0.92, 0.042], [0, -0.86, 0.06]];
        for (const [x, y, r] of dots) {
          c.moveTo(x + r, y);
          c.arc(x, y, r, 0, TAU);
        }
      });
      pen.disc(foam, 0, -0.87, 0.12, 0.055);
      pen.arc(deep(shop.look, foam, 0.55), 0.015, 0, -0.9, 0.04, 0.15 * Math.PI, 0.85 * Math.PI);
      pen.ball(foam, 0.012, -0.945, 0.024, 0.02, 0, 0.008);
      pen.at(-0.2, -0.79, 1, (p) => razor(shop.steel, shop.any(0))(p));
    },
  },
  { // Rollers under a warm hood
    wear: (shop) => ({ style: 0, beard: 0, child: false, specs: true, hair: lerpColor(shop.look.ink, shop.look.pale, 0.76) }),
    helpers: [],
    front: (pen, shop) => {
      const { look, wear, any, steel } = shop;
      pen.line(steel, 0.036, [0.34, 0], [0.34, -1.3], [0.12, -1.4]);
      pen.disc(withAlpha(near(look, 40, 0.85), 0.4), 0, -1.1, 0.33, 0.26);
      seated(pen, shop);
      face(pen, shop, 'smile');
      for (const [x, y] of [[-0.13, -1.05], [-0.075, -1.115], [0, -1.135], [0.075, -1.115], [0.13, -1.05]]) {
        pen.ball(any(0), x, y, 0.045, 0.034, x * 4, 0.012);
        pen.line(light(look, any(0), 0.6), 0.01, [x - 0.02, y], [x + 0.02, y]);
      }
      const hood = any(1);
      pen.form(hood, (c) => {
        c.moveTo(-0.25, -1.08);
        c.bezierCurveTo(-0.27, -1.5, 0.27, -1.5, 0.25, -1.08);
        c.quadraticCurveTo(0, -1.2, -0.25, -1.08);
      });
      pen.curve(light(look, hood, 0.6), 0.02, [[-0.18, -1.2], [-0.14, -1.31], [-0.05, -1.36]]);
      for (const x of [-0.06, 0.02, 0.1]) pen.line(deep(look, hood, 0.4), 0.014, [x, -1.3], [x + 0.03, -1.3]);
      // A magazine about dogs
      for (const side of [-1, 1]) pen.poly(side < 0 ? look.pale : light(look, any(2), 0.2), [[0, -0.5], [side * 0.21, -0.55], [side * 0.22, -0.32], [0, -0.27]]);
      pen.ball(any(2), -0.11, -0.44, 0.045, 0.038, 0, 0.01);
      for (const y of [-0.36, -0.33]) pen.line(look.ink, 0.008, [-0.17, y - 0.01], [-0.05, y + 0.01]);
      for (const side of [-1, 1]) pen.ball(wear.skin, side * 0.21, -0.4, 0.035);
    },
  },
  { // A hot towel and complete peace
    tilt: 0.18,
    wear: () => ({ child: false, beard: 0, style: 0, specs: false }),
    helpers: [{ side: 1, hands: [[0.2, -1.03], [0.24, -0.86]], held: () => [null, null], mood: 'calm' }],
    front: (pen, shop) => {
      const { look, any, wear } = shop;
      seated(pen, shop);
      face(pen, shop, 'closed');
      const cloth = distinct(wear.skin, [look.pale, any(1)], 40);
      const mark = distinct(cloth, [any(0), any(1)], 90);
      const chin = (c: Ctx) => traceSmooth(c, [[-0.18, -0.96], [0, -0.9], [0.18, -0.96], [0.2, -0.85], [0.13, -0.75], [0, -0.72], [-0.13, -0.75], [-0.2, -0.85]]);
      pen.form(cloth, chin);
      pen.clip(chin, () => { for (const y of [-0.87, -0.79]) pen.curve(mark, 0.024, [[-0.22, y - 0.03], [0, y + 0.02], [0.22, y - 0.03]]); });
      const top = (c: Ctx) => traceSmooth(c, [[-0.19, -1.02], [-0.18, -1.13], [-0.06, -1.2], [0.08, -1.19], [0.19, -1.12], [0.19, -1.02], [0, -1.06]]);
      pen.form(cloth, top);
      pen.clip(top, () => { for (const y of [-1.16, -1.09]) pen.curve(mark, 0.024, [[-0.22, y + 0.03], [0, y - 0.01], [0.22, y + 0.03]]); });
      pen.ball(wear.skin, 0, -0.92, 0.03, 0.026, 0, 0.01);
      for (const x of [-0.1, 0.02, 0.13]) pen.curve(withAlpha(look.pale, 0.85), 0.016, [[x, -1.24], [x + 0.03, -1.3], [x - 0.01, -1.36], [x + 0.025, -1.42]]);
    },
  },
  { // Higher, please
    wear: (shop) => ({ child: false, beard: 0, style: 0, specs: false, hair: distinct(shop.wall, [shop.tone(330, 0.5), shop.tone(150, 0.45), shop.look.ink], 100) }),
    helpers: [{ side: 1, hands: [[0.17, -1.4], [0.3, -1.16]], far: 0.54, up: 0.24, mood: 'open', held: (shop) => [null, spray(shop.any(1), withAlpha(shop.look.pale, 0.85))] }],
    front: (pen, shop) => {
      const { look, wear } = shop;
      seated(pen, shop);
      face(pen, shop, 'calm');
      const spikes: readonly Dot[] = [[-0.155, -0.99], [-0.25, -1.2], [-0.13, -1.14], [-0.15, -1.42], [-0.05, -1.2], [0, -1.55], [0.06, -1.2], [0.16, -1.42], [0.13, -1.14], [0.25, -1.2], [0.155, -0.99], [0.08, -1.06], [0, -1.035], [-0.08, -1.06]];
      pen.poly(wear.hair, spikes);
      hairLines(pen, light(look, wear.hair, 0.4), [[[-0.13, -1.34], [-0.11, -1.2], [-0.09, -1.1]], [[0, -1.46], [0, -1.28], [0, -1.1]], [[0.14, -1.34], [0.11, -1.2], [0.09, -1.1]]], 0.014);
    },
    rear: (pen, { look, wear }) => {
      drawHead(pen, wear, 0, true, 'smile');
      pen.poly(wear.hair, [[-0.96, -0.1], [-1.4, -1.3], [-0.75, -0.95], [-0.8, -2.4], [-0.25, -1.3], [0, -3], [0.3, -1.3], [0.9, -2.4], [0.75, -0.95], [1.4, -1.3], [0.96, -0.1], [0, 0.4]]);
      for (const x of [-0.5, 0, 0.5]) pen.line(light(look, wear.hair, 0.4), 0.07, [x, -0.2], [x * 1.2, -1.5]);
    },
  },
  { // A sheep, half finished
    helpers: [{ side: -1, hands: [[-0.17, -1.02], [-0.26, -0.8]], far: 0.6, mood: 'calm', held: (shop) => [(p) => {
      p.box(shop.any(1), -0.035, -0.05, 0.13, 0.06, 0.02);
      p.flat(shop.steel, 0.09, -0.05, 0.025, 0.06);
    }, null] }],
    front: (pen, shop) => {
      const { look } = shop;
      const wool = distinct(shop.wall, [lerpColor(look.pale, near(look, 45, 0.8), 0.14), look.pale, lerpColor(look.ink, look.pale, 0.6)], 30);
      const skin = look.single ? lerpColor(look.ink, look.pale, 0.7) : lerpColor(toned(look, near(look, 20, 0.6), 0.66), look.pale, 0.35);
      for (const side of [-1, 1]) pen.box(lerpColor(look.ink, look.pale, 0.24), side * 0.1 - 0.04, -0.16, 0.08, 0.08, 0.02);
      drawCape(pen, shop);
      headAt(pen, 0, HEAD_Y, HEAD, (head) => {
        const ears = () => {
          for (const side of [-1, 1]) head.blob(skin, [[side * 0.5, -0.3], [side * 1.2, -0.42], [side * 1.86, 0.02], [side * 1.4, 0.34], [side * 0.6, 0.12]]);
        };
        ears();
        head.blob(skin, [[0, -0.94], [0.68, -0.6], [0.7, 0.2], [0.5, 1], [0, 1.2], [-0.5, 1], [-0.7, 0.2], [-0.68, -0.6]]);
        const line = distinct(skin, [look.ink, look.pale], 90);
        head.ball(light(look, skin, 0.4), 0, 0.72, 0.46, 0.38, 0, 0.05);
        // Wool on one side only
        for (const [x, y, r] of [[1.0, -0.72, 0.46], [0.72, -1.2, 0.5], [0.22, -1.42, 0.5], [0.5, -0.86, 0.48], [0.12, -1.04, 0.4]]) head.ball(wool, x, y, r);
        for (const [x, y] of [[0.8, -1.16], [0.24, -1.3], [0.98, -0.6]]) head.arc(deep(look, wool, 0.3), 0.07, x, y, 0.2, 0.4, 3.6);
        for (const x of [-0.5, -0.3, -0.1]) head.line(wool, 0.06, [x, -0.72], [x - 0.03, -0.86]);
        for (const side of [-1, 1]) head.arc(line, 0.1, side * 0.34, -0.06, 0.15, 0.1 * Math.PI, 0.9 * Math.PI);
        head.facet(line, [-0.16, 0.5], [0.16, 0.5], [0, 0.68]);
        head.arc(line, 0.08, 0, 0.66, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
      });
    },
    rear: (pen, { look }) => {
      const wool = lerpColor(look.pale, near(look, 45, 0.8), 0.14);
      pen.ball(look.single ? lerpColor(look.ink, look.pale, 0.7) : lerpColor(toned(look, near(look, 20, 0.6), 0.66), look.pale, 0.35), 0, 0, 0.9, 1);
      for (const [x, y, r] of [[-0.9, -0.5, 0.5], [-0.6, -1.1, 0.55], [-0.1, -1.2, 0.5], [-0.9, 0.2, 0.5], [-0.4, -0.3, 0.6], [-0.4, 0.5, 0.5]]) pen.ball(wool, x, y, r);
    },
  },
  { // Fast asleep, with the cat of the shop
    wear: () => ({ child: false, beard: 2, style: 0, specs: false }),
    helpers: [{ side: -1, hands: [[-0.15, -1.13], [-0.2, -0.96]], mood: 'smile' }],
    front: (pen, shop) => {
      const { look, tone } = shop;
      seated(pen, shop);
      face(pen, shop, 'closed');
      const fur = distinct(shop.cape[0], [tone(28, 0.56), look.ink, look.pale], 80);
      pen.limb(fur, [[0.14, -0.36], [0.25, -0.34], [0.27, -0.22], [0.2, -0.16]], [0.03, 0.03, 0.03, 0.022]);
      pen.blob(fur, [[-0.2, -0.36], [-0.12, -0.49], [0.06, -0.5], [0.18, -0.4], [0.16, -0.3], [-0.16, -0.29]]);
      for (const y of [0.02, 0.07, 0.12]) pen.curve(deep(look, fur, 0.35), 0.014, [[y - 0.02, -0.48], [y, -0.43], [y - 0.01, -0.39]]);
      pen.at(-0.17, -0.4, 0.085, (head) => {
        for (const side of [-1, 1]) head.poly(fur, [[side * 0.2, -0.75], [side * 0.86, -1.36], [side * 0.92, -0.4]]);
        head.ball(fur, 0, 0, 1.06, 0.92);
        for (const side of [-1, 1]) head.arc(distinct(fur, [look.ink, look.pale], 90), 0.12, side * 0.42, -0.12, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
        head.disc(near(look, 350, 0.5), 0, 0.22, 0.12, 0.09);
      }, 0, false, 0.14);
      for (const [x, y, r] of [[0.2, -1.13, 0.022], [0.27, -1.23, 0.032], [0.35, -1.36, 0.042]]) pen.arc(look.pale, 0.014, x, y, r, 0, TAU);
    },
  },
];

function bubble(pen: Pen, color: string, x: number, y: number, rx: number, ry: number, tip: Dot) {
  pen.form(color, (c) => {
    const to = Math.atan2(tip[1] - y, tip[0] - x);
    c.ellipse(x, y, rx, ry, 0, to + 0.24, to - 0.24 + TAU);
    c.lineTo(...tip);
    c.closePath();
  });
}

// ── Things on the wall ─────────

function barberPole(pen: Pen, x: number, y: number, h: number, shop: Pick<Shop, 'look' | 'steel' | 'gold'>, phase: number) {
  const { look, gold } = shop;
  const r = 0.062;
  const colors = [near(look, 4, 0.46), look.pale, near(look, 215, look.night ? 0.5 : 0.36), look.pale];
  pen.box(gold, x - r * 1.35, y - 0.07, r * 2.7, 0.07, 0.02);
  pen.box(gold, x - r * 1.35, y + h, r * 2.7, 0.07, 0.02);
  pen.ball(gold, x, y - 0.12, r * 0.95);
  pen.ball(gold, x, y + h + 0.1, r * 0.55, r * 0.5);
  const tube = (c: Ctx) => c.rect(x - r, y, r * 2, h);
  pen.form(look.pale, tube);
  pen.clip(tube, () => {
    const step = 0.085;
    for (let i = -3; i * step < h + 0.1; i++) pen.facet(colors[wrap(i, 4)], [x - r, y + (i + phase) * step + 0.12], [x + r, y + (i + phase) * step], [x + r, y + (i + 1 + phase) * step], [x - r, y + (i + 1 + phase) * step + 0.12]);
    pen.flat(withAlpha(look.pale, 0.35), x - r * 0.6, y, r * 0.4, h);
    pen.flat(withAlpha(look.ink, 0.16), x + r * 0.4, y, r * 0.6, h);
  });
}

function bottle(pen: Pen, x: number, y: number, kind: number, color: string, look: Look) {
  const label = light(look, color, 0.7);
  if (kind === 0) {
    pen.box(color, x - 0.035, y - 0.14, 0.07, 0.14, 0.02, 0.012);
    pen.box(look.ink, x - 0.014, y - 0.185, 0.028, 0.045, 0.006, 0);
    pen.flat(label, x - 0.035, y - 0.095, 0.07, 0.05);
  } else if (kind === 1) {
    pen.blob(color, [[x, y - 0.13], [x + 0.045, y - 0.07], [x + 0.04, y], [x - 0.04, y], [x - 0.045, y - 0.07]], 0.012);
    pen.line(color, 0.024, [x, y - 0.12], [x, y - 0.17]);
    pen.ball(near(look, 6, 0.5), x + 0.035, y - 0.18, 0.024, 0.02, 0, 0.008);
  } else if (kind === 2) {
    // Combs in a glass
    for (const [dx, turn] of [[-0.012, -0.2], [0.012, 0.14], [0, 0.34]]) pen.at(x + dx, y - 0.03, 1, (p) => p.box(turn > 0.2 ? color : look.ink, -0.009, -0.17, 0.018, 0.17, 0.004, 0.006), turn);
    pen.box(withAlpha(near(look, 195, 0.72), 0.75), x - 0.034, y - 0.11, 0.068, 0.11, 0.01, 0.01);
  } else if (kind === 3) {
    pen.box(color, x - 0.05, y - 0.06, 0.1, 0.06, 0.012, 0.012);
    pen.box(light(look, color, 0.4), x - 0.055, y - 0.082, 0.11, 0.026, 0.008, 0.01);
  } else {
    pen.box(color, x - 0.026, y - 0.17, 0.052, 0.17, [0.022, 0.022, 0.006, 0.006], 0.012);
    for (const k of [0.05, 0.11]) pen.flat(label, x - 0.026, y - k - 0.02, 0.052, 0.02);
  }
}

const MIRRORS: readonly ((c: Ctx, w: number, h: number) => void)[] = [
  (c, w, h) => c.roundRect(-w / 2, -h, w, h, [w / 2, w / 2, 0.02, 0.02]),
  (c, w, h) => c.ellipse(0, -h / 2, w / 2, h / 2, 0, 0, TAU),
  (c, w, h) => c.roundRect(-w / 2, -h, w, h, 0.09),
];

// scheme-mode: semantic — bg for the walls, foregrounds for capes, poles and clothes
export const barberShopMirrors: PatternGenerator = {
  name: 'barber-shop-mirrors',
  displayName: 'Barber Shop Mirrors',
  description:
    'A long barber shop full of striped capes and striped poles: a beard for two barbers, a lion before and after, a child on a board, a poodle who gives orders, and mirrors that show every head from behind.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shopSize = getParam(options, paramDefs, 'shopSize');
    const stripes = Math.round(getParam(options, paramDefs, 'capes'));
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37 * shopSize, 82);
    const [slideX, slideY, firstOne, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const floorAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const steel = lerpColor(pale, ink, night ? 0.36 : 0.28);
    const gold = look.single ? lerpColor(ink, pale, 0.7) : near(look, 45, 0.68);
    const [down, across] = [2.02, 1.58];
    const [offX, offY] = [(slideX - 0.5) * across, 0.86 + (slideY - 0.5) * 0.3];
    // Neighbours in the list stay neighbours: before and after belong together
    const step = stepRoll < 0.5 ? 1 : -1;
    const reach = halfX + 0.2;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.3 - down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const other = colors[wrap(row + Math.floor(firstHue * 7) + 2, colors.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.55), 0.22) : lerpColor(bg, hue, look.single ? 0.14 : 0.3);
      const dado = night ? toned(look, lerpColor(bg, other, 0.6), 0.32) : lerpColor(bg, other, look.single ? 0.4 : 0.55);
      pen.flat(wall, -reach, top, reach * 2, down);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Thin stripes on the paper, boards below
      for (let i = Math.floor((-reach - shift) / 0.142); i * 0.142 + shift < reach; i++) pen.flat(lerpColor(wall, pale, night ? 0.07 : 0.24), shift + i * 0.142, top, 0.05, down - 0.3);
      pen.flat(dado, -reach, ground - 0.56, reach * 2, 0.4);
      for (let i = Math.floor((-reach - shift) / 0.142); i * 0.142 + shift < reach; i++) pen.flat(lerpColor(dado, ink, 0.18), shift + i * 0.142, ground - 0.52, 0.071, 0.36);
      pen.box(lerpColor(dado, pale, 0.4), -reach, ground - 0.585, reach * 2, 0.05, 0, 0.012);
      // The floor
      const tile = night ? toned(look, lerpColor(bg, pale, 0.4), 0.42) : lerpColor(bg, pale, 0.5);
      const dark = night ? toned(look, lerpColor(bg, hue, 0.4), 0.2) : lerpColor(ink, hue, 0.3);
      pen.flat(tile, -reach, ground - 0.18, reach * 2, 0.5);
      for (let j = 0; j < 3; j++) {
        const [y0, y1] = [[-0.18, -0.06], [-0.06, 0.1], [0.1, 0.32]][j];
        const wide = 0.24;
        for (let i = Math.floor((-reach * 1.3 - shift) / wide); i * wide + shift < reach * 1.3; i++) {
          if (wrap(i + j, 2)) continue;
          pen.flat(withAlpha(dark, night ? 0.9 : 0.82), shift + i * wide, ground + y0, wide, y1 - y0);
        }
      }
      pen.box(lerpColor(dado, ink, 0.3), -reach, ground - 0.2, reach * 2, 0.045, 0, 0.01);

      const stations = Array.from({ length: to - from + 1 }, (_, i) => from + i).map((col) => {
        const own = placeAt(row, col);
        const [present, capeRoll, second, shape, mirrorRoll, seatRoll, lean] = rolls(own, 7);
        const customer = CUSTOMERS[wrap(col * step + row * 5 + Math.floor(firstOne * CUSTOMERS.length), CUSTOMERS.length)];
        const strong = colors.map((color) => toned(look, color, night ? 0.44 : 0.4));
        const one = strong[wrap(col * 2 + row + Math.floor(capeRoll * 2), strong.length)];
        const two = second < 0.7 ? distinct(one, [pale, ink], 100) : distinct(one, [toned(look, colors[wrap(col + 1, colors.length)], 0.78), pale], 110);
        const base: Omit<Shop, 'wear'> = {
          look,
          wall,
          steel,
          gold,
          cape: [one, two],
          stripes,
          any: (k) => distinct(wall, [strong[wrap(col * 2 + row + 1 + k, strong.length)], strong[wrap(col + k, strong.length)], ink, pale], 80),
          tone: (h, level) => distinct(wall, [near(look, h, level), near(look, h, level > 0.55 ? level - 0.24 : level + 0.24), ink, pale], 60),
        };
        const cloths = strong.filter((color) => color !== one);
        const wear = { ...wearOf(look, own, wall, cloths.length > 0 ? cloths : strong) };
        const shop: Shop = { ...base, wear: { ...wear, ...customer.wear?.(base, wear) } };
        return { x: shift + col * across, own, present: present < customers, customer, shop, shape, mirror: mirrorRoll < 0.5, phase: wrap(col, 4) * 0.5, seat: strong[wrap(Math.floor(seatRoll * 7) + col, strong.length)], lean };
      });

      // Mirrors, shelves and poles
      for (const { x, shop, customer, present, shape, mirror, own, phase, seat } of stations) {
        if (x < -halfX - 1.2 || x > halfX + 1.2) continue;
        // The glass hangs on the side where nobody stands
        const side = (mirror ? -1 : 1) * -(customer.helpers[0]?.side ?? -1);
        const [mw, mh] = [0.68, 0.86];
        const [mx, my] = [x + side * 0.45, ground - 0.66];
        const trace = MIRRORS[Math.floor(shape * 3)];
        const frame = Math.floor(shape * 9) % 3 === 0 ? gold : shop.any(4);
        const glass = lerpColor(pale, near(look, 200, 0.7), night ? 0.5 : 0.3);
        pen.at(mx, my, 1, (m) => {
          m.form(frame, (c) => {
            c.save();
            c.translate(0, 0.045);
            trace(c, mw + 0.1, mh + 0.09);
            c.restore();
          });
          m.form(glass, (c) => trace(c, mw, mh), 0.012);
          m.clip((c) => trace(c, mw, mh), () => {
            // The shop from the other side: wall, lamp, barber and the back of the head
            m.flat(lerpColor(glass, hue, 0.24), -0.4, -0.3, 0.8, 0.3);
            m.line(lerpColor(glass, ink, 0.3), 0.012, [-0.4, -0.3], [0.4, -0.3]);
            if (present) {
              const hx = -side * 0.02;
              m.at(hx, -0.0, 0.92, (p) => {
                p.limb(shop.wear.skin, [[0, -0.32], [0, -0.2]], [0.05, 0.055], 0);
                p.at(0, 0.62, 1, (q) => drawCape(q, shop, 0.8));
                headAt(p, 0, -0.35, HEAD * 0.9, (head) => (customer.rear ? customer.rear(head, shop) : drawHead(head, shop.wear, 0, true, 'smile')));
              });
            } else m.box(seat, -0.17, -0.36, 0.34, 0.4, 0.06);
            m.facet(withAlpha(pale, 0.35), [-0.34, -0.42], [-0.02, -0.9], [0.1, -0.9], [-0.34, -0.24]);
            m.facet(withAlpha(pale, 0.35), [0.02, 0], [0.36, -0.52], [0.36, -0.44], [0.08, 0]);
          });
          if (Math.floor(shape * 3) === 2) for (let i = 0; i < 6; i++) for (const s of [-1, 1]) m.ball(near(look, 50, 0.9), s * (mw / 2 + 0.024), -mh + 0.06 + i * 0.145, 0.024, 0.024, 0, 0.008);
        });
        pen.box(shop.any(4), mx - 0.36, ground - 0.62, 0.72, 0.045, 0.01);
        for (let i = 0; i < 4; i++) {
          const [kind, tint, there] = rolls(own, 3);
          if (there < 0.9) bottle(pen, mx + side * (0.32 - i * 0.12), ground - 0.62, Math.floor(kind * 5), distinct(glass, [colors[Math.floor(tint * colors.length)], ...colors], 80), look);
        }
        barberPole(pen, x - side * 0.4, ground - 1.5, 0.4, shop, phase);
      }

      // Those who work and those who sit
      for (const { x, shop, customer, present, own, mirror, seat, lean } of stations) {
        if (x < -halfX - 1.3 || x > halfX + 1.3) continue;
        const first = rolls(own, 2);
        const jackets = colors.map((color) => toned(look, color, night ? 0.56 : 0.46));
        const staff = [0, 1].map(() => ({ ...wearOf(look, own, wall, jackets), child: false, cut: 'trousers' as const, wide: 1.05 }));
        pen.at(x, ground, 1, (spot) => {
          chairBase(spot, shop);
          if (!present) {
            chairBack(spot, shop, seat);
            spot.box(seat, -0.36, -0.42, 0.72, 0.14, 0.05);
            // A folded cape waits
            spot.box(shop.cape[0], -0.2, -0.49, 0.4, 0.08, 0.02);
            for (const k of [-0.12, 0, 0.12]) spot.flat(shop.cape[1], k - 0.03, -0.49, 0.06, 0.08);
            return;
          }
          const helpers = customer.helpers;
          spot.at(0, -0.2, 1, (p) => p.at(0, 0.2, 1, (q) => {
            chairBack(q, shop, seat);
            customer.front(q, shop);
          }), (customer.tilt ?? 0) * (helpers[0]?.side ?? 1) * -1 + (lean - 0.5) * 0.03);
          helpers.forEach((helper, i) => drawBarber(spot, shop, staff[i], helper));
          // What fell down
          const hair = shop.wear.hair;
          for (let i = 0; i < 5; i++) spot.arc(distinct(tile, [hair, ink], 60), 0.014, -0.36 + i * 0.17 + first[0] * 0.05, 0.09 + ((i * 7) % 3) * 0.035, 0.03, i + first[1] * 3, i + first[1] * 3 + 3.6);
        }, 0, mirror && customer.helpers.length > 0);
      }

      // Between the chairs: a broom, a cat with a curl, towels
      for (let col = from; col <= to; col++) {
        const own = floorAt(row, col);
        const [tint, turn, dx] = rolls(own, 3);
        const what = wrap(col * 2 + row + Math.floor(firstHue * 5), 5);
        const x = shift + (col + 0.5) * across + (dx - 0.5) * 0.1;
        const cloth = distinct(wall, [colors[Math.floor(tint * colors.length)], ...colors], 80);
        if (what === 0) {
          const child = asChild(look, wearOf(look, own, dado));
          pen.at(x, ground + 0.2, 0.86, (p) => {
            p.blob(distinct(tile, [look.hairs[0], ink], 60), [[0.24, 0.02], [0.3, -0.06], [0.42, -0.08], [0.52, -0.03], [0.54, 0.03]]);
            drawPerson(p, child, posed({ face: 0.7, hands: [[0.1, -0.5], [0.2, -0.62]], feet: [[-0.09, 0], [0.06, 0]], arms: [-1, -1], neck: [0.02, -0.78] }), {
              held: [null, (h) => {
                h.line(gold, 0.024, [-0.06, -0.3], [0.14, 0.52]);
                h.poly(near(look, 45, 0.6), [[0.12, 0.48], [0.17, 0.47], [0.25, 0.62], [0.1, 0.64]]);
              }],
            });
          }, 0, turn < 0.5, 0.022);
        } else if (what === 1) {
          // Towels in stripes on a rail
          pen.line(steel, 0.026, [x - 0.18, ground - 0.02], [x - 0.18, ground - 0.62]);
          pen.line(steel, 0.026, [x + 0.18, ground - 0.02], [x + 0.18, ground - 0.62]);
          pen.line(steel, 0.026, [x - 0.18, ground - 0.62], [x + 0.18, ground - 0.62]);
          for (const [k, w, h] of [[-0.09, 0.15, 0.36], [0.085, 0.14, 0.28]]) {
            pen.box(pale, x + k - w / 2, ground - 0.64, w, h, 0.012);
            for (const s of [0.08, 0.16, 0.24]) if (s < h) pen.flat(k < 0 ? cloth : deep(look, cloth, 0.25), x + k - w / 2, ground - 0.64 + s, w, 0.036);
          }
        } else if (what === 2) {
          const fur = distinct(tile, [near(look, 28, 0.5), ink], 70);
          pen.at(x, ground + 0.2, 0.36, (p) => {
            p.limb(fur, [[-0.3, -0.1], [-0.62, -0.16], [-0.6, -0.56]], [0.07, 0.07, 0.05]);
            p.blob(fur, [[-0.36, 0], [-0.32, -0.5], [0, -0.86], [0.24, -0.6], [0.3, 0]]);
            p.at(0.1, -0.98, 0.3, (head) => {
              for (const side of [-1, 1]) head.poly(fur, [[side * 0.2, -0.75], [side * 0.8, -1.4], [side * 0.92, -0.4]]);
              head.ball(fur, 0, 0, 1.06, 0.92);
              const line = distinct(fur, [look.ink, look.pale], 90);
              for (const side of [-1, 1]) head.disc(line, side * 0.4 + 0.1, -0.08, 0.13, 0.19);
              head.disc(near(look, 350, 0.56), 0.1, 0.26, 0.12, 0.09);
            }, 0, false, 0.14);
            p.limb(fur, [[0.22, -0.4], [0.5, -0.36], [0.62, -0.12]], [0.09, 0.075, 0.07]);
            p.arc(distinct(tile, [look.hairs[1], ink], 60), 0.05, 0.72, -0.09, 0.09, 0.4, 5.4);
          }, 0, turn < 0.5, 0.05);
        } else if (what === 3) {
          // The next one has waited since spring
          const hair = distinct(wall, [near(look, 26, 0.5), ...look.hairs], 60);
          pen.box(cloth, x - 0.17, ground - 0.2, 0.34, 0.07, 0.03);
          for (const s of [-1, 1]) pen.line(steel, 0.024, [x + s * 0.12, ground - 0.13], [x + s * 0.15, ground + 0.1]);
          for (const s of [-1, 1]) pen.box(cloth, x + s * 0.07 - 0.05, ground + 0.13, 0.1, 0.06, [0.03, 0.03, 0.01, 0.01]);
          pen.form(hair, (c) => {
            c.moveTo(x, ground - 0.86);
            c.bezierCurveTo(x + 0.2, ground - 0.88, x + 0.2, ground - 0.4, x + 0.27, ground + 0.04);
            for (let i = 0; i < 6; i++) c.quadraticCurveTo(x + 0.225 - i * 0.09, ground + 0.15 - (i % 2) * 0.03, x + 0.18 - i * 0.09, ground + 0.06);
            c.bezierCurveTo(x - 0.2, ground - 0.4, x - 0.2, ground - 0.88, x, ground - 0.86);
          });
          for (const s of [-0.8, -0.45, -0.1, 0.25, 0.6, 0.9]) pen.curve(light(look, hair, 0.3), 0.013, [[x + s * 0.06, ground - 0.8], [x + s * 0.15, ground - 0.4], [x + s * 0.22, ground + 0.03]]);
          pen.ball(distinct(hair, [look.skins[0], pale], 60), x, ground - 0.62, 0.034, 0.028, 0, 0.01);
          for (const s of [-1, 1]) pen.ball(withAlpha(near(look, 200, 0.75), 0.6), x + s * 0.058, ground - 0.68, 0.045, 0.045, 0, 0.014);
        } else {
          pen.box(cloth, x - 0.13, ground - 0.24, 0.26, 0.28, [0.02, 0.02, 0.05, 0.05]);
          pen.curve(deep(look, cloth, 0.3), 0.014, [[x - 0.1, ground - 0.12], [x, ground - 0.1], [x + 0.1, ground - 0.12]]);
          const green = near(look, 140, night ? 0.5 : 0.42);
          for (let i = 0; i < 7; i++) pen.at(x, ground - 0.24, 1, (p) => p.blob(i % 2 ? green : light(look, green, 0.2), [[0, 0], [-0.05, -0.2], [0, -0.42 - (i % 3) * 0.05], [0.05, -0.2]], 0.014), (i - 3) * 0.3);
        }
      }

      // A striped awning ends the row
      const awning = toned(look, other, night ? 0.44 : 0.42);
      for (let i = Math.floor((-reach - shift) / 0.142) - 1; i * 0.142 + shift < reach; i++) pen.form(wrap(i, 2) ? pale : awning, (c) => {
        const x = shift + i * 0.142;
        c.moveTo(x, top - 0.02);
        c.lineTo(x + 0.142, top - 0.02);
        c.lineTo(x + 0.142, top + 0.12);
        c.arc(x + 0.071, top + 0.12, 0.071, 0, Math.PI);
        c.closePath();
      }, 0.012);
      pen.box(gold, -reach, top - 0.03, reach * 2, 0.04, 0, 0.01);
    }
    ctx.restore();
  },
};
