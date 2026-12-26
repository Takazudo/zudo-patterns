import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'skaterSize', label: 'Skater Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loops', label: 'Loops', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'party', label: 'Party', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

interface Kit {
  look: Look;
  wood: string;
  steel: string;
  floor: string;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  wears: Wear[];
}

const TALL = 0.86;
/** The feet stand this much higher because of the wheels */
const WHEELS = 0.075;

/** A boot with four wheels, two of them seen. The pen stands at the ankle. */
function skate(pen: Pen, kit: Kit, color: string, way: number, turn = 0) {
  const { look } = kit;
  pen.at(0, 0, 1, (p) => {
    for (const x of [-0.035, 0.065]) {
      p.ball(kit.any(color === kit.any(0) ? 1 : 0), way * x, 0.06, 0.03);
      p.disc(look.pale, way * x, 0.06, 0.011);
    }
    p.line(kit.steel, 0.018, [way * -0.045, 0.028], [way * 0.085, 0.028]);
    p.blob(color, [[way * -0.05, -0.07], [way * 0.028, -0.07], [way * 0.04, -0.025], [way * 0.1, -0.008], [way * 0.1, 0.02], [way * -0.05, 0.02]]);
    p.ball(kit.any(color === kit.any(2) ? 3 : 2), way * 0.112, 0.014, 0.017, 0.017, 0, 0.006);
  }, turn);
}

interface Who extends Partial<Wear> {
  extra?: Extras;
  size?: number;
  /** How each foot is tipped */
  tip?: readonly [number, number];
}

/** Somebody on wheels: the skates and the wide trouser legs go over the person */
function skater(pen: Pen, kit: Kit, k: number, x: number, y: number, change: Partial<Pose>, who: Who = {}, turn = 0) {
  const { extra = {}, size = TALL, tip = [0, 0], ...worn } = who;
  const pose = posed({ face: 0.5, legs: [-1, -1], ...change });
  const wear = worn.child ? asChild(kit.look, kit.wears[k], worn) : { ...kit.wears[k], child: false, ...worn };
  const s = size * (wear.child ? 0.8 : 1);
  pen.at(x, y - WHEELS * s, s, (p) => {
    const boot = distinct(kit.floor, [kit.look.pale, kit.any(k + 1), kit.look.ink], 90);
    const { hip, neck, feet, legs = [-1, -1], face } = pose;
    const boots = () => {
      for (const i of [0, 1] as const) {
        const [fx, fy] = feet[i];
        p.at(fx, fy - 0.02, 1, (q) => skate(q, kit, boot, face < 0 ? -1 : 1, tip[i]));
        if (wear.cut !== 'trousers') continue;
        const spine = Math.hypot(hip[0] - neck[0], hip[1] - neck[1]) || 1;
        const side = (i ? 1 : -1) * 0.036 * wear.wide;
        const start: Dot = [hip[0] + ((hip[1] - neck[1]) / spine) * side, hip[1] - ((hip[0] - neck[0]) / spine) * side];
        const foot: Dot = [fx, fy - 0.035];
        const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
        const heading = Math.atan2(foot[1] - knee[1], foot[0] - knee[0]);
        const [dx, dy] = [Math.sin(heading), -Math.cos(heading)];
        const end = between(knee, foot, 0.9);
        const trace = (c: Ctx) => {
          c.moveTo(knee[0] + dx * 0.045, knee[1] + dy * 0.045);
          c.quadraticCurveTo(...between(knee, [end[0] + dx * 0.05, end[1] + dy * 0.05], 0.6), end[0] + dx * 0.1, end[1] + dy * 0.1);
          c.lineTo(end[0] - dx * 0.1, end[1] - dy * 0.1);
          c.quadraticCurveTo(...between(knee, [end[0] - dx * 0.05, end[1] - dy * 0.05], 0.6), knee[0] - dx * 0.045, knee[1] - dy * 0.045);
          c.closePath();
        };
        p.form(wear.low, trace);
        p.disc(wear.low, ...knee, 0.046);
        p.line(wear.trim, 0.022, [end[0] + dx * 0.085 - dy * 0.02, end[1] + dy * 0.085 - dx * 0.02], [end[0] - dx * 0.085 - dy * 0.02, end[1] - dy * 0.085 - dx * 0.02]);
      }
    };
    drawPerson(p, { ...wear, shoe: boot }, pose, { ...extra, lap: (q) => { boots(); extra.lap?.(q); } });
  }, turn, false, 0.0135 / s);
}

const old = (look: Look): Partial<Wear> => ({ hair: lerpColor(look.ink, look.pale, 0.84), child: false });

/** Easy going, both feet on the floor */
const ROLL: Partial<Pose> = { hip: [-0.02, -0.46], neck: [0.05, -0.76], hands: [[-0.26, -0.66], [0.33, -0.7]], feet: [[-0.17, 0], [0.14, 0]], arms: [1, -1] };
/** Pushing off with the foot behind */
const PUSH: Partial<Pose> = { hip: [0, -0.45], neck: [0.1, -0.73], hands: [[-0.2, -0.58], [0.38, -0.78]], feet: [[-0.33, -0.1], [0.08, 0]], arms: [1, -1] };

/** Everybody on the floor tonight, always in this order. They all roll to the right. */
const SKATERS: readonly ((pen: Pen, kit: Kit) => void)[] = [
  (pen, kit) => skater(pen, kit, 0, 0, 0, { ...PUSH, hands: [[-0.26, -0.82], [0.4, -0.86]], arms: [-1, 1] }, { cut: 'trousers', style: 4, beard: 0, cloth: 3, tip: [0.5, 0], extra: { mood: 'laugh' } }),
  (pen, kit) => { // Milkshakes on wheels
    const { look } = kit;
    skater(pen, kit, 0, 0, 0, { ...ROLL, hands: [[-0.17, -0.5], [0.3, -0.92]], arms: [1, 1] }, { cut: 'trousers', top: look.pale, low: lerpColor(look.ink, look.pale, 0.12), trim: kit.any(0), cloth: 0, style: 7, beard: 1, extra: { mood: 'smile', torso: (p) => { for (const s of [-1, 1]) p.poly(kit.any(0), [[0.01, 0.03], [0.01 + s * 0.055, 0.0], [0.01 + s * 0.055, 0.06]]); }, held: [null, (p) => {
      p.ball(kit.steel, 0.02, -0.035, 0.22, 0.03);
      for (const [i, x] of [-0.1, 0.03, 0.15].entries()) {
        const milk = [kit.tone(350, 0.7), kit.tone(45, 0.78), kit.tone(150, 0.7)][i];
        p.line(kit.any(i), 0.016, [x + 0.01, -0.2], [x + 0.045, -0.31]);
        for (const [a, b] of [[-0.025, -0.2], [0.025, -0.2], [0, -0.225]]) p.disc(look.pale, x + a, b, 0.03);
        p.poly(milk, [[x - 0.05, -0.19], [x + 0.05, -0.19], [x + 0.03, -0.05], [x - 0.03, -0.05]]);
        p.ball(kit.tone(355, 0.46), x, -0.255, 0.018, 0.018, 0, 0.006);
      }
    }] } });
  },
  (pen, kit) => { // He falls, but his hair stays as it is
    const { look } = kit;
    const hair = look.single ? lerpColor(look.ink, look.pale, 0.2) : lerpColor(look.ink, kit.tone(20, 0.3), 0.4);
    skater(pen, kit, 0, 0.1, -0.13, { hip: [0, -0.24], neck: [-0.24, -0.42], face: 0.5, nod: 0.3, hands: [[-0.42, -0.72], [0.02, -0.72]], feet: [[0.34, -0.4], [0.42, -0.16]], arms: [1, 1] }, { cut: 'trousers', top: kit.tone(300, 0.6), low: look.pale, trim: kit.tone(45, 0.76), cloth: 3, beard: 1, style: 6, hair, specs: false, tip: [-1.1, -0.7], extra: { mood: 'open', hat: (p) => {
      p.blob(hair, [[-1.05, 0.1], [-1.75, -0.4], [-1.9, -1.5], [-0.9, -2.35], [0.6, -2.4], [1.75, -1.8], [1.75, -0.8], [1.02, -0.3], [0.5, -0.62], [-0.6, -0.55]]);
      for (const [a, b] of [[-1.1, -1.4], [-0.2, -1.8], [0.8, -1.7]]) p.arc(light(look, hair, 0.3), 0.1, a, b, 0.42, 3.4, 5.4);
    } } });
    for (const [x, y] of [[-0.34, -0.18], [-0.26, -0.08]]) pen.arc(look.pale, 0.016, x + 0.1, y, 0.12, 2.2, 3.6);
  },
  (pen, kit) => { // Hand in hand in hand
    const { look } = kit;
    const wears = [kit.wears[1], { ...kit.wears[0], top: kit.any(3) }, { ...kit.wears[1], top: kit.any(1), skin: look.skins[2], hair: look.hairs[0] }];
    const more = { ...kit, wears };
    const heads: Who[] = [{ child: true, style: 3 }, { child: true, style: 0, extra: { hat: HATS.bobble(kit.any(2), look.pale) } }, { child: true, style: 5 }];
    for (const [i, x] of [-0.42, 0, 0.42].entries()) skater(pen, more, i, x, i === 1 ? 0.03 : 0, { ...ROLL, hip: [-0.04, -0.44], neck: [0.02, -0.74], hands: [[-0.31, -0.6], [0.31, -0.6]], feet: [[-0.13, i % 2 ? -0.07 : 0], [0.1, 0]], arms: [-1, 1] }, { ...heads[i], size: 0.84, extra: { ...heads[i].extra, mood: i === 1 ? 'open' : 'laugh' } });
  },
  (pen, kit) => { // Round and round
    const { look } = kit;
    for (const [r, y] of [[0.34, -0.16], [0.4, -0.4], [0.32, -0.64]]) pen.stroke(look.pale, 0.018, (c) => c.ellipse(0, y, r, r * 0.26, 0, 2.6, 4.9));
    skater(pen, kit, 0, 0, 0, { hip: [0, -0.47], neck: [0, -0.78], face: 0.2, hands: [[-0.07, -1.09], [0.07, -1.09]], feet: [[-0.05, -0.02], [0.05, 0]], arms: [-1, 1], legs: [0, 0] }, { cut: 'dress', style: 1, beard: 0, cloth: 2, extra: { mood: 'closed' } });
    for (const [r, y] of [[0.34, -0.16], [0.4, -0.4], [0.32, -0.64]]) pen.stroke(look.pale, 0.018, (c) => c.ellipse(0, y, r, r * 0.26, 0, 0.5, 1.9));
  },
  (pen, kit) => { // Every Friday for fifty years
    const { look } = kit;
    skater(pen, kit, 1, 0.23, -0.02, { ...ROLL, hands: [[-0.16, -0.62], [0.3, -0.84]], arms: [1, 1] }, { ...old(look), cut: 'dress', style: 1, beard: 0, wide: 1.3, specs: true, extra: { mood: 'laugh' } });
    skater(pen, kit, 0, -0.2, 0.03, { ...ROLL, hands: [[-0.28, -0.8], [0.27, -0.58]], arms: [-1, -1] }, { ...old(look), cut: 'trousers', style: 6, beard: 1, cloth: 5, extra: { mood: 'closed' } });
  },
  (pen, kit) => skater(pen, kit, 0, 0, 0, { hip: [-0.1, -0.22], neck: [0.06, -0.49], hands: [[-0.16, -0.62], [0.36, -0.5]], feet: [[-0.03, 0], [0.4, -0.15]], arms: [-1, -1], legs: [-1, -1] }, { cut: 'trousers', style: 9, beard: 0, cloth: 4, tip: [0, -0.3], extra: { mood: 'laugh' } }),
  (pen, kit) => { // Nobody taught her
    const { look } = kit;
    const fur = look.single ? lerpColor(look.ink, look.pale, 0.72) : lerpColor(kit.wood, look.pale, 0.42);
    const dark = deep(look, fur, 0.45);
    for (const [i, x] of [-0.22, -0.12, 0.17, 0.27].entries()) {
      pen.limb(i % 2 ? fur : deep(look, fur, 0.2), [[x * 0.9, -0.32], [x, -0.1]], [0.05, 0.034]);
      pen.at(x, -0.06, 0.8, (p) => skate(p, kit, kit.any(i), 1));
    }
    pen.limb(fur, [[-0.26, -0.38], [-0.4, -0.5], [-0.38, -0.62]], [0.04, 0.03, 0.016]);
    pen.blob(fur, [[-0.31, -0.36], [-0.2, -0.47], [0.1, -0.46], [0.3, -0.42], [0.32, -0.28], [0.1, -0.23], [-0.22, -0.23]]);
    pen.blob(dark, [[-0.18, -0.46], [0.02, -0.46], [-0.02, -0.33], [-0.16, -0.35]], 0);
    pen.ball(fur, 0.34, -0.54, 0.13, 0.12);
    pen.ball(fur, 0.45, -0.49, 0.08, 0.055);
    pen.disc(look.ink, 0.515, -0.51, 0.025, 0.02);
    pen.blob(dark, [[0.26, -0.64], [0.16, -0.66], [0.02, -0.62], [0.12, -0.54], [0.24, -0.52]]);
    pen.box(look.ink, 0.33, -0.6, 0.13, 0.055, 0.02);
    pen.arc(look.ink, 0.013, 0.43, -0.47, 0.035, 0.3, 2.6);
    pen.line(kit.any(1), 0.035, [0.23, -0.48], [0.32, -0.41]);
  },
  (pen, kit) => { // The music comes along
    const { look } = kit;
    const box = kit.any(2);
    skater(pen, kit, 0, 0, 0, { ...PUSH, hands: [[-0.16, -0.94], [0.32, -0.62]], arms: [-1, -1] }, { cut: 'trousers', cloth: 1, tip: [0.5, 0], specs: true, extra: { mood: 'smile', hat: HATS.cap(kit.any(0), 0.6) } });
    pen.at(-0.17, -0.94, 1, (p) => {
      p.arc(look.ink, 0.02, 0, -0.1, 0.1, Math.PI, TAU);
      p.box(box, -0.2, -0.1, 0.35, 0.2, 0.025);
      for (const x of [-0.12, 0.07]) { p.ball(lerpColor(look.ink, look.pale, 0.1), x, 0.02, 0.055); p.disc(look.pale, x, 0.02, 0.02); }
      p.flat(look.pale, -0.12, -0.075, 0.19, 0.03);
    }, -0.12);
    for (const [x, y] of [[-0.46, -1.02], [-0.56, -0.8]]) { pen.ball(look.pale, x, y, 0.034, 0.026, -0.3, 0); pen.line(look.pale, 0.016, [x + 0.03, y], [x + 0.03, y - 0.13], [x + 0.08, y - 0.1]); }
  },
  (pen, kit) => skater(pen, kit, 0, 0, 0, { hip: [0, -0.46], neck: [0.27, -0.6], face: 0.8, nod: -0.4, hands: [[0.12, -0.86], [0.57, -0.7]], feet: [[-0.42, -0.58], [0.03, 0]], arms: [-1, 1], legs: [1, -1] }, { cut: 'trousers', style: 1, beard: 0, wide: 1, tip: [1.4, 0], extra: { mood: 'closed' } }),
  (pen, kit) => { // Well padded
    const { look } = kit;
    const cushion = kit.any(1);
    pen.at(-0.17, -0.42, 1, (p) => { p.blob(cushion, [[-0.13, -0.13], [0.1, -0.11], [0.12, 0.12], [-0.12, 0.13]]); for (const [x, y] of [[-0.06, -0.05], [0.04, 0.04], [-0.05, 0.07], [0.05, -0.05]]) p.disc(look.pale, x, y, 0.017); }, 0.2);
    skater(pen, kit, 0, 0, 0, { hip: [-0.05, -0.42], neck: [0.03, -0.7], hands: [[-0.3, -0.68], [0.33, -0.66]], feet: [[-0.21, 0], [0.2, 0]], arms: [-1, 1], legs: [1, -1] }, { child: true, cut: 'trousers', size: 0.92, extra: { mood: 'open', hat: (p) => { p.form(kit.any(3), (c) => { c.moveTo(-1.12, -0.24); c.bezierCurveTo(-1.2, -1.6, 1.2, -1.6, 1.12, -0.24); c.quadraticCurveTo(0, -0.6, -1.12, -0.24); }); for (const x of [-0.5, 0, 0.5]) p.line(look.pale, 0.12, [x, -1.12 + Math.abs(x) * 0.2], [x * 1.1, -0.7]); } } });
    pen.line(cushion, 0.03, [-0.12, -0.41], [0.03, -0.4]);
  },
  (pen, kit) => { // Under the arm and round
    skater(pen, kit, 1, 0.24, 0, { ...ROLL, hip: [0, -0.47], neck: [-0.02, -0.78], face: -0.5, hands: [[-0.2, -1.03], [0.28, -0.6]], feet: [[-0.1, 0], [0.12, -0.04]], arms: [1, -1], legs: [1, 1] }, { cut: 'dress', style: 2, beard: 0, cloth: 4, extra: { mood: 'laugh' } });
    skater(pen, kit, 0, -0.24, 0.02, { ...ROLL, hands: [[-0.28, -0.6], [0.3, -1.03]], arms: [1, 1] }, { cut: 'trousers', beard: 2, style: 0, wide: 1.4, cloth: 3, extra: { mood: 'smile' } });
  },
  (pen, kit) => { // The handbag is part of the figure
    const { look } = kit;
    skater(pen, kit, 0, 0, 0, { ...PUSH, hands: [[-0.35, -0.72], [0.36, -0.82]], feet: [[-0.3, -0.16], [0.06, 0]], arms: [1, 1] }, { ...old(look), cut: 'skirt', style: 4, beard: 0, wide: 1.4, cloth: 2, tip: [0.6, 0], specs: false, extra: { mood: 'smile', hat: (p) => { for (const x of [-0.2, 0.5]) p.box(look.ink, x - 0.26, -0.18, 0.52, 0.4, 0.14, 0.04); p.line(look.ink, 0.1, [-0.3, -0.12], [0.6, -0.12]); }, held: [(p) => { p.line(look.ink, 0.013, [0, 0], [-0.1, 0.06]); p.box(kit.any(2), -0.24, 0.02, 0.17, 0.13, 0.025); p.disc(look.pale, -0.155, 0.05, 0.016); }, null] } });
  },
  (pen, kit) => { // The floor is his
    const { look } = kit;
    const suit = look.pale;
    skater(pen, kit, 0, 0, 0, { hip: [-0.05, -0.45], neck: [0, -0.76], face: 0.4, hands: [[-0.14, -0.44], [0.26, -1.04]], feet: [[-0.18, 0], [0.2, 0]], arms: [1, 1], legs: [1, -1] }, { cut: 'trousers', top: suit, low: suit, trim: kit.any(0), cloth: 3, style: 4, beard: 1, wide: 1.55, extra: { mood: 'closed', lap: (p) => { p.line(kit.tone(45, 0.7), 0.035, [-0.15, -0.46], [0.05, -0.45]); p.disc(look.ink, -0.05, -0.455, 0.018); } } });
    for (const [x, y, r] of [[0.32, -1.02, 0.06], [-0.32, -0.86, 0.045], [-0.38, -0.4, 0.035]]) for (const t of [0, 0.785]) pen.line(kit.tone(45, 0.8), 0.014, polar(r * (t ? 0.5 : 1), t, x, y), polar(-r * (t ? 0.5 : 1), t, x, y), [x, y], polar(r * (t ? 0.5 : 1), t + Math.PI / 2, x, y), polar(-r * (t ? 0.5 : 1), t + Math.PI / 2, x, y));
  },
  (pen, kit) => { // The fastest wheels of the evening
    const { look } = kit;
    pen.box(kit.any(1), -0.22, -0.5, 0.06, 0.3, 0.02);
    skater(pen, kit, 0, 0, 0.05, { hip: [0, -0.33], neck: [0.03, -0.64], face: 0.6, hands: [[-0.26, -0.86], [0.33, -0.84]], feet: [[0.24, -0.08], [0.29, -0.08]], arms: [-1, 1] }, { cut: 'trousers', style: 2, beard: 0, extra: { mood: 'laugh' } });
    pen.box(kit.any(1), -0.18, -0.28, 0.32, 0.05, 0.02);
    const [x, y] = [-0.04, -0.17];
    pen.ball(lerpColor(kit.floor, look.pale, 0.24), x, y, 0.17, 0.17, 0, 0);
    for (let i = 0; i < 12; i++) pen.arc(kit.any(i), 0.04, x, y, 0.17, (i / 12) * TAU, ((i + 0.72) / 12) * TAU);
    for (let i = 0; i < 4; i++) pen.line(look.pale, 0.01, polar(0.14, i * 0.785, x, y), polar(-0.14, i * 0.785, x, y));
  },
  (pen, kit) => { // Too fast for the ice cream
    const { look } = kit;
    skater(pen, kit, 0, 0, 0, { ...ROLL, hands: [[-0.24, -0.7], [0.32, -0.84]], arms: [1, 1] }, { child: true, cut: 'dress', style: 3, extra: { mood: 'open', held: [null, (p) => p.poly(kit.wood, [[-0.045, -0.06], [0.045, -0.06], [0, 0.08]])] } });
    for (const [i, [x, y]] of ([[0.1, -0.98], [-0.05, -1.05], [-0.2, -1.03]] as const).entries()) pen.ball([kit.tone(350, 0.7), look.pale, kit.tone(140, 0.66)][i], x, y, 0.055);
    for (const y of [-0.93, -0.99]) pen.line(look.pale, 0.014, [-0.34, y], [-0.28, y]);
  },
  (pen, kit) => { // The little one sleeps best at this speed
    const { look } = kit;
    skater(pen, kit, 0, -0.26, 0, { ...PUSH, neck: [0.07, -0.74], hands: [[0.2, -0.56], [0.28, -0.56]], feet: [[-0.26, -0.08], [0.06, 0]], arms: [-1, -1] }, { cut: 'trousers', tip: [0.4, 0], extra: { mood: 'smile' } });
    const color = kit.any(3);
    pen.line(look.ink, 0.025, [0.0, -0.49], [0.1, -0.42], [0.2, -0.3]);
    pen.ball(lerpColor(look.skins[1], look.pale, 0.1), 0.42, -0.42, 0.075);
    pen.arc(look.ink, 0.012, 0.42, -0.42, 0.025, 0.2, 2.9);
    pen.form(color, (c) => { c.moveTo(0.1, -0.4); c.lineTo(0.56, -0.4); c.quadraticCurveTo(0.54, -0.16, 0.32, -0.16); c.quadraticCurveTo(0.12, -0.16, 0.1, -0.4); });
    pen.form(deep(look, color, 0.2), (c) => { c.moveTo(0.34, -0.4); c.arc(0.34, -0.4, 0.24, Math.PI, Math.PI * 1.62); c.closePath(); });
    for (const x of [0.2, 0.45]) { pen.ball(look.pale, x, -0.09, 0.075); pen.disc(kit.any(0), x, -0.09, 0.03); }
  },
  (pen, kit) => { // Not steering
    const { look } = kit;
    const fur = lerpColor(kit.tone(30, 0.56), look.pale, look.single ? 0.35 : 0.1);
    pen.at(0, -0.17, 2.7, (p) => skate(p, kit, kit.any(0), 1));
    pen.limb(fur, [[-0.12, -0.36], [-0.28, -0.4], [-0.3, -0.56]], [0.035, 0.03, 0.024]);
    pen.blob(fur, [[-0.14, -0.33], [-0.1, -0.5], [0.0, -0.56], [0.1, -0.5], [0.1, -0.34]]);
    pen.poly(fur, [[-0.05, -0.62], [-0.04, -0.75], [0.04, -0.68]]);
    pen.poly(fur, [[0.08, -0.68], [0.15, -0.75], [0.17, -0.62]]);
    pen.ball(fur, 0.06, -0.59, 0.115, 0.1);
    for (const x of [0.02, 0.11]) pen.arc(look.ink, 0.014, x, -0.6, 0.022, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.poly(kit.tone(355, 0.6), [[0.05, -0.57], [0.08, -0.57], [0.065, -0.553]], 0.004);
    for (const s of [-1, 1]) for (const y of [-0.555, -0.535]) pen.line(look.pale, 0.007, [0.065 + s * 0.05, y], [0.065 + s * 0.14, y - 0.012]);
  },
];

// scheme-mode: semantic — bg tints the floor, foregrounds are the bands of the track and the clothes
export const rollerDiscoLoops: PatternGenerator = {
  name: 'roller-disco-loops',
  displayName: 'Roller Disco Loops',
  description:
    'Friday night at the roller disco: striped tracks roll across the floor in loops and carry wide trousers, a chain of children and milkshakes on a tray. A man with a very large hairdo falls slowly, and a cat rides in a skate.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const skaterSize = getParam(options, paramDefs, 'skaterSize');
    const loops = getParam(options, paramDefs, 'loops');
    const party = getParam(options, paramDefs, 'party');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 90);
    const [slideX, slideY, firstSkater, floorHue, firstColor] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0135);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const level = (color: string) => Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)));
    const strong = colors.map((color) => toned(look, color, Math.max(night ? 0.5 : 0.42, Math.min(0.72, level(color)))));
    const wood = single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 28, 0.56), near(look, 20, 0.44), 0.4);
    const floor = single ? lerpColor(ink, look.brights[0], night ? 0.16 : 0.26) : lerpColor(near(look, [225, 285, 200][Math.floor(floorHue * 3)], night ? 0.2 : 0.26), ink, 0.3);
    pen.flat(floor, -halfX, -halfY, halfX * 2, halfY * 2);

    // The track: a wheel that rolls along and draws loops
    const [period, step] = [2.04, 1.12];
    const [loopX, loopY] = [mix(0.12, 0.92, loops), mix(0.17, 0.45, loops)];
    const stripes = 5;
    const stripe = 0.075;
    const track = (row: number, t: number): Dot => [(t + slideX + row * 0.06) * period - Math.sin(t * TAU) * loopX, (row + slideY) * step + Math.cos(t * TAU) * loopY];
    /** The way to the side on the floor, flattened like everything on it */
    const across = (row: number, t: number, by: number): Dot => {
      const [[x0, y0], [x1, y1], [x, y]] = [track(row, t - 0.004), track(row, t + 0.004), track(row, t)];
      const [dx, dy] = [x1 - x0, (y1 - y0) / 0.6];
      const far = Math.hypot(dx, dy) || 1;
      return [x - (dy / far) * by, y + (dx / far) * by * 0.6];
    };

    const things: { y: number; draw: () => void }[] = [];
    for (let row = Math.floor(-halfY / step) - 2; (row + slideY) * step < halfY + 1.5; row++) {
      const from = Math.floor(-halfX / period - slideX - row * 0.06) - 1;
      const to = Math.ceil(halfX / period - slideX - row * 0.06) + 1;
      const shift = Math.floor(firstColor * strong.length) + row;
      const band = (t0: number, t1: number, inner: number, outer: number, color: string) => {
        const steps = 14;
        const edge = (by: number) => Array.from({ length: steps + 1 }, (_, i) => across(row, mix(t0, t1, i / steps), by));
        pen.poly(color, [...edge(inner), ...edge(outer).reverse()], 0);
      };
      const half = (stripes * stripe) / 2;
      // Coloured light falls on the floor between the tracks
      for (let k = from; k <= to; k++) {
        const own = rolls(placeAt(k, row, 1), 9);
        for (let i = 0; i < 3; i++) pen.disc(lerpColor(floor, strong[Math.floor(own[i] * strong.length)], 0.3), (k + slideX + row * 0.06 + 0.3 + own[i + 3] * 0.4) * period, (row + slideY + 0.12 + own[i + 6] * 0.3) * step, 0.07 + own[i] * 0.09, 0.042 + own[i] * 0.054);
      }
      // The part at the back goes first, so that the loops close over it
      for (let k = from; k <= to; k++) for (const [a, b] of [[0.25, 0.5], [0.5, 0.75], [-0.25, 0], [0, 0.25]]) {
        const [t0, t1] = [k + a - 0.008, k + b + 0.008];
        band(k + a, k + b, -half - 0.03, half + 0.03, lerpColor(floor, ink, 0.6));
        for (let s = 0; s < stripes; s++) band(t0, t1, -half + s * stripe, -half + (s + 1) * stripe + 0.002, s === 2 && strong.length < 5 ? pale : strong[wrap(s + shift, strong.length)]);
      }

      for (let slot = from * 2 - 1; slot <= to * 2 + 1; slot++) {
        const t = slot / 2;
        const [x, y] = track(row, t);
        if (Math.abs(x) > halfX + 0.9) continue;
        const own = rolls(placeAt(slot, row, 0), 6);
        const front = wrap(slot, 2) === 0;
        /** In front the loops run backwards */
        const back = front && loopX * TAU > period;
        // What the wheels leave behind
        for (const by of [-0.07, 0.07]) for (let i = 0; i < 9; i++) {
          const [t0, t1] = [t - 0.03 - i * 0.022, t - 0.03 - (i + 1) * 0.022];
          things.push({ y: -Infinity, draw: () => pen.line(withAlpha(pale, 0.85 - i * 0.09), 0.026, across(row, t0, by), across(row, t1, by)) });
        }
        things.push({ y, draw: () => {
          pen.disc(withAlpha(ink, 0.42), x, y + 0.01, 0.34 * skaterSize, 0.085);
          const turn = Math.floor(own[1] * strong.length);
          const kit: Kit = {
            look, wood, floor,
            steel: lerpColor(ink, pale, 0.66),
            any: (k) => strong[wrap(k + turn, strong.length)],
            tone: (h, l) => near(look, h, l),
            wears: [0, 1].map((k) => wearOf(look, wearAt(slot, row, k), floor, [...strong, pale])),
          };
          if (own[0] >= party) { // Somebody lost a skate, and it goes on alone
            pen.at(x, y - 0.1, 1.5 * skaterSize, (p) => skate(p, kit, kit.any(0), 1), 0, back);
            return;
          }
          const who = SKATERS[wrap(slot * 5 + row * 7 + Math.floor(firstSkater * SKATERS.length), SKATERS.length)];
          pen.at(x, y + 0.02, skaterSize, (p) => who(p, kit), (own[2] - 0.5) * 0.1, back);
        } });
      }
    }
    things.sort((a, b) => a.y - b.y);
    for (const thing of things) thing.draw();
    ctx.restore();
  },
};
