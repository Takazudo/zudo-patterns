import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'camelSize', label: 'Camel Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'books', label: 'Books', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'dunes', label: 'Dune Height', min: 0.4, max: 1.3, step: 0.05, defaultValue: 1 },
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
  sky: string;
  sand: string;
  shade: string;
  wood: string;
  gold: string;
  coat: string;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  wears: Wear[];
  books: number;
  /** Small choices of this place */
  own: number[];
}

/** Rows of triangles and diamonds inside of a shape. The pen stands in its upper left corner. */
function print(pen: Pen, kind: number, w: number, h: number, one: string, two: string, s = 0.1) {
  const rows = Math.ceil(h / s) + 1;
  const cols = Math.ceil(w / s) + 1;
  for (let j = 0; j < rows; j++) for (let i = -1; i < cols; i++) {
    const [x, y] = [i * s, j * s];
    const odd = (i + j) % 2 !== 0;
    if (kind === 0) pen.facet(j % 2 ? two : one, [x, y + s * 0.92], [x + s / 2, y + s * 0.1], [x + s, y + s * 0.92]);
    else if (kind === 1) {
      const cx = x + s / 2 + (j % 2) * (s / 2);
      pen.facet(one, [cx, y - s * 0.42], [cx + s * 0.42, y + s / 2], [cx, y + s * 1.42], [cx - s * 0.42, y + s / 2]);
      pen.facet(two, [cx, y + s * 0.08], [cx + s * 0.18, y + s / 2], [cx, y + s * 0.92], [cx - s * 0.18, y + s / 2]);
    } else if (kind === 2) {
      pen.facet(odd ? one : two, [x, y], [x + s, y], [x, y + s]);
    } else if (kind === 3) {
      pen.facet(one, [x + s * 0.08, y + s * 0.08], [x + s * 0.92, y + s * 0.08], [x + s / 2, y + s * 0.5]);
      pen.facet(two, [x + s * 0.08, y + s * 0.92], [x + s * 0.92, y + s * 0.92], [x + s / 2, y + s * 0.5]);
    } else if (kind === 4) {
      if (j % 2) pen.facet(one, [x, y + s], [x + s / 2, y], [x + s, y + s]);
      else pen.facet(two, [x + s / 2, y + s * 0.15], [x + s * 0.8, y + s / 2], [x + s / 2, y + s * 0.85], [x + s * 0.2, y + s / 2]);
    } else {
      pen.facet(odd ? one : two, [x, y], [x + s / 2, y + s / 2], [x, y + s]);
      pen.facet(odd ? one : two, [x + s, y], [x + s / 2, y + s / 2], [x + s, y + s]);
    }
  }
}

/** A cloth with a print and a fringe, cut to a shape */
function cloth(pen: Pen, kit: Kit, k: number, kind: number, points: readonly Dot[], s = 0.1) {
  const { look, any, gold } = kit;
  const color = any(k);
  const one = distinct(color, [look.pale, gold, look.ink], 90);
  const two = distinct(color, [any(k + 2), any(k + 1), gold, look.ink], 80);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const shape = (c: Ctx) => points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  pen.poly(color, points);
  pen.clip(shape, () => pen.at(x0, y0, 1, (p) => print(p, kind, Math.max(...xs) - x0, Math.max(...ys) - y0, one, two, s)));
  pen.stroke(look.ink, pen.rim, (c) => { shape(c); c.closePath(); });
}

// ── Camels, cut from triangles. They walk to the right; the pen stands between their feet. ─────────

type Temper = 'proud' | 'sleepy' | 'cross' | 'happy';

const LEGS: readonly (readonly [hip: number, foot: number, far: boolean])[] = [[-0.36, -0.5, true], [0.36, 0.44, true], [-0.4, -0.3, false], [0.32, 0.22, false]];

const legShape = ([hip, foot]: readonly [number, number, boolean]): Dot[] => {
  const knee = (hip + foot) / 2 + (hip < 0 ? -0.03 : 0.03);
  return [[hip - 0.1, -0.5], [hip + 0.1, -0.5], [knee + 0.032, -0.22], [foot + 0.024, -0.03], [foot + 0.055, 0], [foot - 0.035, 0], [foot - 0.022, -0.03], [knee - 0.032, -0.22]];
};
const TRUNK: readonly Dot[] = [[-0.52, -0.5], [-0.32, -0.86], [-0.12, -0.63], [0.1, -0.63], [0.28, -0.86], [0.46, -0.56], [0.48, -0.36], [0.1, -0.3], [-0.44, -0.34]];
const NECK: readonly Dot[] = [[0.36, -0.62], [0.52, -0.56], [0.62, -0.68], [0.62, -0.94], [0.75, -0.94], [0.78, -0.62], [0.62, -0.4], [0.42, -0.36]];
const HEAD: readonly Dot[] = [[0.6, -0.98], [0.7, -1.06], [0.82, -1.02], [0.98, -0.92], [0.96, -0.85], [0.84, -0.84], [0.72, -0.86], [0.62, -0.9]];

function camel(pen: Pen, kit: Kit, mood: Temper, extra: { head?: (pen: Pen) => void } = {}) {
  const { look, coat } = kit;
  const [dark, pale] = [deep(look, coat, 0.22), light(look, coat, 0.24)];
  for (const leg of LEGS) if (leg[2]) pen.poly(deep(look, coat, 0.36), legShape(leg));
  pen.line(coat, 0.024, [-0.5, -0.5], [-0.58, -0.38], [-0.56, -0.26]);
  pen.facet(look.ink, [-0.6, -0.28], [-0.52, -0.28], [-0.56, -0.16]);
  pen.poly(coat, NECK);
  pen.facet(dark, [0.42, -0.36], [0.62, -0.4], [0.78, -0.62], [0.62, -0.68], [0.52, -0.56]);
  pen.facet(pale, [0.62, -0.94], [0.75, -0.94], [0.62, -0.68]);
  pen.stroke(look.ink, pen.rim * 0.7, (c) => { NECK.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); });
  for (const leg of LEGS) if (!leg[2]) {
    pen.poly(coat, legShape(leg));
    const [a, , c, d, , , e] = legShape(leg);
    pen.facet(dark, a, c, d, e);
    pen.stroke(look.ink, pen.rim * 0.7, (z) => { legShape(leg).forEach(([x, y], i) => (i ? z.lineTo(x, y) : z.moveTo(x, y))); z.closePath(); });
  }
  pen.poly(coat, TRUNK);
  pen.facet(pale, [-0.52, -0.5], [-0.32, -0.86], [-0.3, -0.5]);
  pen.facet(dark, [-0.32, -0.86], [-0.12, -0.63], [-0.3, -0.5]);
  pen.facet(pale, [0.1, -0.63], [0.28, -0.86], [0.26, -0.5]);
  pen.facet(dark, [0.28, -0.86], [0.46, -0.56], [0.26, -0.5]);
  pen.facet(dark, [-0.44, -0.34], [0.1, -0.3], [0.48, -0.36], [0.1, -0.44]);
  pen.stroke(look.ink, pen.rim * 0.7, (c) => { TRUNK.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); });
  // Tufts on the humps
  for (const x of [-0.32, 0.28]) pen.facet(look.ink, [x - 0.04, -0.82], [x + 0.005, -0.92], [x + 0.045, -0.82]);
  pen.at(0, 0, 1, (p) => {
    p.poly(coat, [[0.63, -1.02], [0.58, -1.1], [0.69, -1.06]]);
    p.poly(coat, HEAD);
    p.facet(pale, [0.7, -1.06], [0.82, -1.02], [0.98, -0.92], [0.74, -0.96]);
    p.stroke(look.ink, p.rim * 0.7, (c) => { HEAD.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); });
    const line = look.ink;
    if (mood === 'sleepy') p.arc(line, 0.014, 0.77, -0.98, 0.026, 0.05 * Math.PI, 0.95 * Math.PI);
    else {
      p.disc(line, 0.77, -0.965, 0.018, 0.021);
      if (mood === 'proud') p.line(line, 0.016, [0.735, -0.985], [0.805, -0.978]);
      if (mood === 'cross') p.line(line, 0.018, [0.735, -1.01], [0.81, -0.975]);
      for (const dx of [0, 0.02]) p.line(line, 0.008, [0.74 - dx * 0.4, -0.985], [0.72 - dx, -1.0 + dx * 0.4]);
    }
    p.disc(line, 0.94, -0.905, 0.009);
    if (mood === 'happy') p.curve(line, 0.012, [[0.95, -0.865], [0.89, -0.862], [0.84, -0.89]]);
    else if (mood === 'cross') p.curve(line, 0.012, [[0.95, -0.862], [0.9, -0.878], [0.85, -0.862]]);
    else p.line(line, 0.012, [0.95, -0.868], [0.86, -0.872]);
    // Halter
    const strap = kit.any(1);
    p.line(strap, 0.02, [0.875, -0.985], [0.86, -0.85]);
    p.line(strap, 0.02, [0.865, -0.93], [0.66, -0.93]);
    for (const [i, x] of [0.665, 0.7, 0.735].entries()) p.facet(kit.any(i + 2), [x - 0.02, -0.92], [x + 0.02, -0.92], [x, -0.83]);
    extra.head?.(p);
  });
}

/** The same animal as one flat shape, for the long shadow */
function camelShade(pen: Pen, color: string) {
  for (const leg of LEGS) pen.facet(color, ...legShape(leg));
  pen.facet(color, ...TRUNK);
  pen.facet(color, ...NECK);
  pen.facet(color, ...HEAD);
}

const saddle = (pen: Pen, kit: Kit, k: number, kind: number) => {
  cloth(pen, kit, k, kind, [[-0.36, -0.72], [-0.12, -0.64], [0.1, -0.64], [0.32, -0.72], [0.38, -0.36], [0.28, -0.26], [0.18, -0.36], [0.08, -0.26], [-0.02, -0.36], [-0.12, -0.26], [-0.22, -0.36], [-0.32, -0.26], [-0.42, -0.36]], 0.092);
  for (const x of [-0.32, -0.12, 0.08, 0.28]) {
    pen.line(kit.gold, 0.012, [x, -0.26], [x, -0.22]);
    pen.facet(kit.gold, [x - 0.018, -0.18], [x, -0.23], [x + 0.018, -0.18]);
  }
};

/** Shelves full of books without a word on them. x, y is the upper left corner. */
function shelves(pen: Pen, kit: Kit, x: number, y: number, w: number, rows: number, seed: number) {
  const { look, wood, any } = kit;
  const h = 0.19;
  pen.box(wood, x - 0.025, y - 0.02, w + 0.05, rows * h + 0.04, 0.008);
  for (let j = 0; j < rows; j++) {
    pen.flat(deep(look, wood, 0.55), x, y + j * h, w, h - 0.02);
    let at = x + 0.006;
    for (let i = 0; i < 20; i++) {
      const roll = wrap(Math.sin((i * 12.9898 + j * 78.233 + seed * 37.719)) * 43758.5453, 1);
      const thick = 0.026 + roll * 0.026;
      if (at + thick > x + w - 0.004) break;
      const tall = 0.1 + wrap(roll * 7, 1) * 0.055;
      if (wrap(roll * 31, 1) < kit.books) {
        const color = any(Math.floor(roll * 60));
        const lean = wrap(roll * 13, 1) > 0.88 ? 0.02 : 0;
        pen.poly(color, [[at + lean, y + (j + 1) * h - 0.02 - tall], [at + thick + lean, y + (j + 1) * h - 0.02 - tall], [at + thick, y + (j + 1) * h - 0.02], [at, y + (j + 1) * h - 0.02]], 0.008);
        if (thick > 0.036) pen.flat(distinct(color, [kit.gold, look.pale], 70), at + 0.006 + lean * 0.7, y + (j + 1) * h - tall, thick - 0.012, 0.014);
      }
      at += thick + 0.003;
    }
  }
}

function stack(pen: Pen, kit: Kit, x: number, y: number, count: number, w = 0.16, from = 0) {
  for (let i = 0; i < count; i++) {
    const [dx, size] = [Math.sin(i * 5.1 + from) * 0.016, w * (0.84 + 0.16 * Math.cos(i * 3.3 + from))];
    const color = kit.any(i + from);
    pen.box(color, x - size / 2 + dx, y - (i + 1) * 0.044, size, 0.042, 0.006, 0.01);
    pen.flat(kit.look.pale, x + size / 2 + dx - 0.022, y - (i + 1) * 0.044 + 0.011, 0.018, 0.02);
  }
}

/** An open book held in front of somebody; the pen stands at its spine */
const openBook = (kit: Kit, k: number, size = 1) => (pen: Pen) => pen.at(0, 0, size, (p) => {
  p.poly(kit.any(k), [[0, 0.03], [-0.115, 0.0], [-0.115, -0.12], [0, -0.09], [0.115, -0.12], [0.115, 0.0]]);
  p.poly(kit.look.pale, [[0, 0.014], [-0.1, -0.012], [-0.1, -0.13], [0, -0.1], [0.1, -0.13], [0.1, -0.012]], 0.009);
  p.line(kit.look.ink, 0.008, [0, 0.014], [0, -0.1]);
  for (const side of [-1, 1]) for (const y of [-0.09, -0.066, -0.042]) p.line(lerpColor(kit.look.pale, kit.look.ink, 0.4), 0.007, [side * 0.02, y + 0.008], [side * 0.082, y - 0.012]);
});

/** The back of a book in front of a face */
const coverBook = (kit: Kit, k: number, size = 1) => (pen: Pen) => pen.at(0, 0, size, (p) => {
  const color = kit.any(k);
  p.poly(kit.look.pale, [[0, 0.02], [-0.1, 0], [-0.1, -0.14], [0, -0.115], [0.1, -0.14], [0.1, 0]], 0.009);
  p.poly(color, [[0, 0.03], [-0.108, 0.008], [-0.108, -0.128], [0, -0.1], [0.108, -0.128], [0.108, 0.008]]);
  p.line(deep(kit.look, color, 0.4), 0.012, [0, 0.03], [0, -0.1]);
  for (const side of [-1, 1]) p.facet(distinct(color, [kit.gold, kit.look.pale], 70), [side * 0.054, -0.1], [side * 0.08, -0.054], [side * 0.054, -0.01], [side * 0.028, -0.054]);
});

const TALL = 0.62;
function folk(pen: Pen, kit: Kit, k: number, x: number, y: number, pose: Partial<Pose>, extra: Extras = {}, change: Partial<Wear> = {}, size = TALL) {
  const wear = change.child ? asChild(kit.look, kit.wears[k], change) : { ...kit.wears[k], child: false, ...change };
  pen.at(x, y, size * (wear.child ? 0.76 : 1), (p) => drawPerson(p, wear, posed(pose), extra), 0, false, 0.0135 / size);
}

/** A tent cut from triangles, open in front */
function tent(pen: Pen, kit: Kit, x: number, y: number, w: number, h: number, k: number, kind: number, inside?: (pen: Pen) => void) {
  const { look, wood } = kit;
  pen.line(wood, 0.024, [x, y - h - 0.1], [x, y - h + 0.04]);
  pen.poly(kit.any(k + 1), [[x, y - h - 0.1], [x + 0.13, y - h - 0.06], [x, y - h - 0.02]]);
  cloth(pen, kit, k, kind, [[x, y - h], [x + w / 2, y], [x - w / 2, y]], 0.11);
  const mouth: readonly Dot[] = [[x, y - h * 0.68], [x + w * 0.24, y], [x - w * 0.24, y]];
  pen.poly(deep(look, kit.any(k), 0.6), mouth);
  if (inside) pen.clip((c) => { c.rect(x - w, y - h * 2, w * 2, h * 2); }, () => inside(pen));
  for (const side of [-1, 1]) pen.poly(light(look, kit.any(k), 0.35), [[x, y - h * 0.7], [x + side * w * 0.25, y], [x + side * w * 0.34, y], [x + side * w * 0.17, y - h * 0.34]]);
}

type Item = { wide: number; camel?: boolean; draw: (pen: Pen, kit: Kit) => void };

/** The caravan, always in this order. Camels are tied to each other. */
const ITEMS: readonly Item[] = [
  { // Novels
    wide: 1.62,
    camel: true,
    draw: (pen, kit) => {
      camel(pen, kit, 'proud');
      saddle(pen, kit, 0, 0);
      shelves(pen, kit, -0.24, -1.26, 0.44, 3, 1);
      pen.poly(kit.any(3), [[-0.34, -1.27], [-0.02, -1.45], [0.3, -1.27]]);
      for (let i = 0; i < 5; i++) pen.facet(kit.gold, [-0.28 + i * 0.105, -1.285], [-0.23 + i * 0.105, -1.35 - (i === 2 ? 0.04 : 0)], [-0.18 + i * 0.105, -1.285]);
    },
  },
  { // At last
    wide: 1.05,
    draw: (pen, kit) => {
      folk(pen, kit, 0, -0.26, 0.02, { hip: [0, -0.48], neck: [-0.09, -0.77], face: -0.8, hands: [[-0.34, -0.98], [0.1, -1.0]], arms: [1, -1], feet: [[-0.2, -0.05], [0.22, -0.12]], legs: [1, 1] }, { mood: 'laugh' }, { child: true });
      folk(pen, kit, 1, 0.08, 0.05, { hip: [0, -0.46], neck: [-0.08, -0.75], face: -0.7, hands: [[-0.36, -0.7], [0.16, -0.62]], arms: [1, 1], feet: [[-0.16, 0], [0.2, -0.16]], legs: [1, 1] }, { mood: 'open', held: [(p) => p.at(-0.02, 0.02, 1.1, coverBook(kit, 2)), null] }, { child: true, style: 3, cut: 'dress' });
      folk(pen, kit, 2, 0.38, 0.0, { neck: [-0.05, -0.77], face: -0.7, hands: [[-0.26, -0.86], [0.13, -0.5]], arms: [1, -1], feet: [[-0.12, 0], [0.1, 0]], legs: [1, 0] }, { mood: 'laugh', hat: HATS.scarf(kit.any(4), kit.gold) }, { cut: 'coat', beard: 0 });
    },
  },
  { // Reading room on the first floor
    wide: 1.62,
    camel: true,
    draw: (pen, kit) => {
      camel(pen, kit, 'happy');
      saddle(pen, kit, 2, 1);
      pen.box(kit.wood, -0.42, -0.92, 0.8, 0.06, 0.012);
      tent(pen, kit, -0.02, -0.92, 0.86, 0.56, 1, 2, (p) => {
        folk(p, kit, 0, 0.0, -0.98, { hip: [0, 0], neck: [0, -0.3], hands: [[-0.09, -0.13], [0.09, -0.13]], feet: [[-0.02, 0.06], [0.02, 0.06]], legs: [0, 0] }, { mood: 'open', lap: coverBook(kit, 5, 1.7) }, { child: true }, 0.7);
      });
    },
  },
  { // She has eaten a chapter
    wide: 0.96,
    draw: (pen, kit) => {
      const { look } = kit;
      const hair = light(look, kit.coat, 0.75);
      pen.at(-0.06, 0.03, 1, (p) => {
        for (const [x, far] of [[-0.18, 1], [0.12, 1], [-0.24, 0], [0.06, 0]]) p.poly(far ? deep(look, hair, 0.3) : hair, [[x - 0.04, -0.24], [x + 0.05, -0.24], [x + 0.02, 0], [x - 0.02, 0]]);
        p.poly(hair, [[-0.32, -0.36], [-0.2, -0.43], [0.12, -0.42], [0.2, -0.32], [0.1, -0.2], [-0.26, -0.19]]);
        p.facet(deep(look, hair, 0.16), [-0.26, -0.19], [0.1, -0.2], [0.02, -0.29]);
        p.poly(hair, [[-0.31, -0.36], [-0.4, -0.44], [-0.28, -0.4]]);
        p.poly(hair, [[0.08, -0.42], [0.2, -0.32], [0.3, -0.52], [0.2, -0.58]]);
        p.poly(hair, [[0.18, -0.6], [0.3, -0.62], [0.44, -0.5], [0.4, -0.45], [0.26, -0.46]]);
        for (const dx of [0, 0.045]) p.line(deep(look, hair, 0.55), 0.026, [0.24 + dx, -0.61], [0.19 + dx, -0.72], [0.1 + dx, -0.75]);
        p.poly(hair, [[0.2, -0.58], [0.1, -0.56], [0.18, -0.52]]);
        p.facet(light(look, hair, 0.6), [0.32, -0.46], [0.38, -0.46], [0.33, -0.34]);
        p.disc(look.ink, 0.305, -0.555, 0.014);
        for (const [x, y, t] of [[0.5, -0.47, 0.2], [0.47, -0.41, 0.9]]) p.at(x, y, 1, (q) => {
          q.poly(look.pale, [[-0.07, -0.05], [0.07, -0.06], [0.05, -0.02], [0.08, 0.02], [0.05, 0.05], [-0.07, 0.05]], 0.01);
          for (const dy of [-0.025, 0, 0.025]) q.line(lerpColor(look.pale, look.ink, 0.45), 0.007, [-0.05, dy], [0.03, dy]);
        }, t);
      });
      pen.at(0.36, 0.04, 1, openBook(kit, 3, 1.1));
      for (const [x, y, t] of [[0.32, -0.76, 0.5], [0.12, -0.95, -0.3], [0.46, -1.0, 0.9]]) pen.at(x, y, 1, (p) => {
        p.poly(look.pale, [[-0.055, -0.07], [0.05, -0.06], [0.06, 0.06], [-0.05, 0.07]], 0.01);
        for (const dy of [-0.03, 0, 0.03]) p.line(lerpColor(look.pale, look.ink, 0.45), 0.007, [-0.033, dy], [0.035, dy]);
      }, t);
    },
  },
  { // The best ones are always at the top
    wide: 1.62,
    camel: true,
    draw: (pen, kit) => {
      const { wood, look } = kit;
      camel(pen, kit, 'cross');
      saddle(pen, kit, 4, 4);
      shelves(pen, kit, -0.12, -1.42, 0.36, 4, 5);
      pen.poly(kit.any(2), [[-0.18, -1.43], [0.06, -1.53], [0.3, -1.43]]);
      const [a, b]: Dot[] = [[-0.46, -0.62], [-0.16, -1.36]];
      for (const d of [-0.05, 0.05]) pen.line(look.ink, 0.034, [a[0] + d, a[1]], [b[0] + d, b[1]]);
      for (const d of [-0.05, 0.05]) pen.line(light(look, wood, 0.4), 0.02, [a[0] + d, a[1]], [b[0] + d, b[1]]);
      for (let i = 1; i < 7; i++) {
        const [x, y] = between(a, b, i / 7);
        pen.line(light(look, wood, 0.4), 0.018, [x - 0.05, y], [x + 0.05, y]);
      }
      folk(pen, kit, 0, -0.34, -0.86, { hip: [0.02, -0.46], neck: [0.1, -0.76], face: 0.8, nod: -0.1, hands: [[0.28, -0.7], [0.36, -0.94]], arms: [-1, -1], feet: [[-0.03, 0], [0.06, -0.12]], legs: [-1, -1] }, { mood: 'open', hat: HATS.turban(kit.any(0), kit.gold) }, { cut: 'trousers' }, 0.5);
    },
  },
  { // Only one more page
    wide: 1.0,
    draw: (pen, kit) => {
      tent(pen, kit, 0.06, 0.02, 0.92, 0.86, 3, 3, (p) => {
        folk(p, kit, 0, 0.06, -0.08, { hip: [0, 0], neck: [0.02, -0.31], face: 0.3, nod: 0.16, hands: [[-0.09, -0.16], [0.09, -0.16]], feet: [[-0.02, 0.06], [0.02, 0.06]], legs: [0, 0] }, { mood: 'calm', lap: openBook(kit, 0, 1.2) }, { specs: true }, 0.74);
      });
      stack(pen, kit, -0.38, 0.06, 5, 0.17, 2);
      stack(pen, kit, 0.44, 0.08, 3, 0.16, 6);
      pen.at(-0.38, -0.16, 1, (p) => { // Lantern
        p.disc(withAlpha(kit.gold, 0.3), 0, -0.06, 0.13);
        p.poly(kit.gold, [[-0.045, 0], [-0.045, -0.09], [0, -0.13], [0.045, -0.09], [0.045, 0]]);
        p.facet(kit.look.pale, [-0.022, -0.02], [0, -0.09], [0.022, -0.02]);
      });
    },
  },
  { // He can hold it himself
    wide: 1.7,
    camel: true,
    draw: (pen, kit) => {
      const { look, wood } = kit;
      camel(pen, kit, 'happy', { head: (p) => {
        p.ball(withAlpha(look.pale, 0.4), 0.775, -0.965, 0.055, 0.055, 0, 0.014);
        p.line(look.ink, 0.012, [0.72, -0.97], [0.65, -1.0]);
      } });
      pen.line(wood, 0.022, [0.6, -0.72], [0.9, -0.74], [1.1, -0.9]);
      pen.at(1.1, -0.9, 0.92, openBook(kit, 0, 1.15), 0.24);
      saddle(pen, kit, 1, 5);
      for (const [x, n, f] of [[-0.21, 9, 0], [-0.02, 12, 3], [0.17, 8, 7]]) stack(pen, kit, x, -0.7 + Math.abs(x) * -0.1, n, 0.17, f);
      pen.curve(kit.gold, 0.018, [[-0.32, -0.68], [-0.02, -1.26], [0.28, -0.7]]);
      const fez = kit.any(4);
      pen.at(-0.02, -1.23, 1, (p) => { // Somebody small has the best view
        p.ball(look.ink, 0, -0.05, 0.05, 0.055);
        for (const side of [-1, 1]) p.facet(look.ink, [side * 0.01, -0.11], [side * 0.05, -0.17], [side * 0.05, -0.08]);
        p.ball(look.ink, 0, -0.1, 0.045, 0.04, 0, 0);
        for (const side of [-1, 1]) p.disc(kit.gold, side * 0.018, -0.105, 0.009);
        p.limb(look.ink, [[0.03, -0.02], [0.09, 0.0], [0.1, -0.06]], [0.014, 0.012, 0.008], 0);
        p.poly(fez, [[-0.024, -0.138], [0.024, -0.138], [0.018, -0.175], [-0.018, -0.175]], 0.008);
      });
    },
  },
  { // A small one for beginners
    wide: 1.24,
    draw: (pen, kit) => {
      pen.at(-0.2, 0.02, 0.62, (p) => {
        camel(p, { ...kit, coat: light(kit.look, kit.coat, 0.3) }, 'happy');
        cloth(p, kit, 5, 3, [[-0.3, -0.76], [-0.12, -0.64], [0.1, -0.64], [0.28, -0.76], [0.3, -0.4], [0, -0.28], [-0.32, -0.4]], 0.12);
        stack(p, kit, -0.01, -0.64, 4, 0.24, 4);
      }, 0, false, 0.02);
      folk(pen, kit, 0, 0.48, 0.03, { face: -0.8, neck: [-0.04, -0.77], nod: 0.06, hands: [[-0.22, -0.72], [0.1, -0.5]], arms: [1, -1] }, { mood: 'smile', held: [(p) => p.at(-0.02, 0, 1.1, coverBook(kit, 1)), null], hat: HATS.straw(kit.gold, kit.any(0)) }, { child: true });
    },
  },
  { // The atlas has no other place
    wide: 1.62,
    camel: true,
    draw: (pen, kit) => {
      const { look } = kit;
      camel(pen, kit, 'cross');
      const cover = kit.any(0);
      const open: readonly Dot[] = [[-0.62, -0.46], [-0.02, -1.12], [0.58, -0.46], [0.5, -0.36], [-0.02, -0.92], [-0.54, -0.36]];
      pen.poly(cover, [[-0.66, -0.48], [-0.02, -1.2], [0.62, -0.48], [0.52, -0.34], [-0.02, -0.92], [-0.56, -0.34]]);
      pen.poly(look.pale, open, 0.01);
      for (const k of [0.3, 0.6]) pen.line(lerpColor(look.pale, look.ink, 0.4), 0.009, between(open[0], open[5], k), between(open[1], open[4], k), between(open[2], open[3], k));
      const band = distinct(cover, [kit.gold, look.pale], 80);
      for (let i = 0; i < 5; i++) for (const side of [-1, 1]) {
        const [x, y] = [-0.02 + side * (0.07 + i * 0.125), -1.13 + i * 0.145];
        pen.facet(band, [x, y - 0.018], [x + side * 0.05, y + 0.044], [x + side * 0.012, y + 0.036]);
      }
      folk(pen, kit, 0, -0.02, -1.14, { hip: [0, 0], neck: [0.03, -0.31], face: 0.6, hands: [[-0.12, -0.1], [0.28, -0.42]], arms: [1, -1], feet: [[-0.2, 0.28], [0.22, 0.28]], legs: [1, -1] }, { mood: 'open', hat: HATS.turban(kit.any(3), kit.gold) }, { cut: 'trousers' }, 0.6);
    },
  },
  { // The desk. Two days late is not a problem.
    wide: 1.3,
    draw: (pen, kit) => {
      const { look, wood } = kit;
      pen.line(wood, 0.03, [-0.26, 0], [-0.26, -1.16]);
      pen.poly(kit.any(2), [[-0.26, -1.36], [0.24, -1.06], [-0.76, -1.06]]);
      for (const [a, b] of [[-0.6, -0.42], [-0.26, -0.1]]) pen.facet(light(look, kit.any(2), 0.6), [-0.26, -1.35], [a, -1.066], [b, -1.066]);
      for (let i = 0; i < 8; i++) pen.poly(i % 2 ? kit.any(2) : light(look, kit.any(2), 0.6), [[-0.76 + i * 0.125, -1.06], [-0.635 + i * 0.125, -1.06], [-0.7 + i * 0.125, -0.98]], 0.01);
      folk(pen, kit, 0, -0.32, -0.2, { hip: [0, -0.12], neck: [0.02, -0.44], face: 0.6, hands: [[-0.06, -0.26], [0.24, -0.4]], arms: [1, -1], feet: [[-0.02, 0], [0.02, 0]], legs: [0, 0] }, { mood: 'smile', held: [null, (p) => { p.box(wood, -0.03, -0.06, 0.06, 0.09, 0.012); p.box(look.ink, -0.045, 0.03, 0.09, 0.025, 0.004, 0); }] }, { specs: true, style: 1 }, 0.72);
      cloth(pen, kit, 5, 0, [[-0.66, -0.3], [0.06, -0.3], [0.06, 0.02], [-0.66, 0.02]], 0.12);
      pen.box(wood, -0.7, -0.34, 0.8, 0.05, 0.01);
      stack(pen, kit, -0.56, -0.34, 4, 0.16, 1);
      pen.at(-0.02, -0.34, 1, openBook(kit, 1, 0.7));
      folk(pen, kit, 1, 0.36, 0.02, { face: -0.7, nod: 0.12, hands: [[-0.22, -0.56], [0.1, -0.52]], arms: [1, -1] }, { mood: 'sour', held: [(p) => p.box(kit.any(6), -0.09, -0.06, 0.15, 0.1, 0.01), null] }, { child: true });

    },
  },
  { // Maps and the whole world
    wide: 1.62,
    camel: true,
    draw: (pen, kit) => {
      const { look, tone, gold } = kit;
      camel(pen, kit, 'proud');
      saddle(pen, kit, 3, 2);
      for (const [i, [x, t]] of ([[-0.34, -0.5], [-0.28, -0.3], [-0.22, -0.12]] as const).entries()) pen.at(x, -0.66, 1, (p) => {
        p.box(i % 2 ? look.pale : lerpColor(look.pale, kit.wood, 0.3), -0.032, -0.56 + i * 0.05, 0.064, 0.56, 0.02);
        p.disc(lerpColor(look.pale, look.ink, 0.5), 0, -0.55 + i * 0.05, 0.018, 0.009);
        p.box(kit.any(i), -0.036, -0.3, 0.072, 0.04, 0.004, 0.009);
      }, t);
      const sea = tone(205, 0.56);
      pen.line(gold, 0.03, [0.1, -0.64], [0.1, -0.78]);
      pen.arc(gold, 0.028, 0.1, -1.06, 0.31, -0.5, 2.1);
      pen.ball(sea, 0.1, -1.06, 0.265);
      pen.clip((c) => c.arc(0.1, -1.06, 0.265, 0, TAU), () => {
        const land = tone(95, 0.56);
        pen.facet(land, [-0.12, -1.24], [0.06, -1.3], [0.08, -1.14], [-0.02, -1.0], [-0.08, -1.1]);
        pen.facet(land, [0.12, -1.0], [0.26, -1.1], [0.36, -0.98], [0.22, -0.8], [0.14, -0.9]);
        pen.facet(land, [-0.1, -0.92], [0.02, -0.9], [-0.02, -0.8]);
        pen.facet(withAlpha(look.ink, 0.16), [0.3, -1.4], [0.5, -1.4], [0.5, -0.7], [0.1, -0.76], [0.26, -0.95]);
      });
      pen.stroke(look.ink, pen.rim, (c) => c.arc(0.1, -1.06, 0.265, 0, TAU));
    },
  },
  { // Asleep on page two
    wide: 1.5,
    draw: (pen, kit) => {
      const { look, coat } = kit;
      const [dark, pale] = [deep(look, coat, 0.22), light(look, coat, 0.24)];
      pen.at(0.02, 0.05, 1, (p) => {
        p.poly(coat, [[0.36, -0.3], [0.56, -0.36], [0.62, -0.6], [0.74, -0.58], [0.72, -0.26], [0.52, -0.08]]);
        p.poly(coat, [[-0.6, -0.04], [-0.56, -0.26], [-0.36, -0.54], [-0.16, -0.34], [0.08, -0.34], [0.26, -0.54], [0.46, -0.28], [0.52, -0.04]]);
        p.facet(pale, [-0.56, -0.26], [-0.36, -0.54], [-0.3, -0.14]);
        p.facet(dark, [-0.36, -0.54], [-0.16, -0.34], [-0.3, -0.14]);
        p.facet(pale, [0.08, -0.34], [0.26, -0.54], [0.26, -0.14]);
        p.facet(dark, [0.26, -0.54], [0.46, -0.28], [0.26, -0.14]);
        for (const x of [-0.36, 0.26]) p.facet(look.ink, [x - 0.04, -0.5], [x + 0.005, -0.6], [x + 0.045, -0.5]);
        p.poly(dark, [[0.3, -0.04], [0.42, -0.13], [0.66, -0.04], [0.66, 0.0], [0.3, 0.0]]);
        p.poly(dark, [[-0.6, -0.04], [-0.44, -0.14], [-0.2, -0.04], [-0.2, 0.0], [-0.6, 0.0]]);
        p.at(-0.04, 0.36, 1, (q) => {
          q.poly(coat, [[0.63, -1.02], [0.58, -1.1], [0.69, -1.06]]);
          q.poly(coat, HEAD);
          q.arc(look.ink, 0.014, 0.77, -0.98, 0.026, 0.05 * Math.PI, 0.95 * Math.PI);
          q.disc(look.ink, 0.94, -0.905, 0.009);
          q.curve(look.ink, 0.012, [[0.95, -0.865], [0.89, -0.862], [0.84, -0.89]]);
        });
      });
      // The reader leans on the warm side, the book is the roof
      folk(pen, kit, 0, 0.02, -0.02, { hip: [0, 0], neck: [-0.16, -0.27], face: 0.4, nod: -0.3, hands: [[0.02, -0.14], [0.08, -0.12]], arms: [1, -1], feet: [[0.4, 0.09], [0.44, 0.1]], legs: [-1, -1] }, { mood: 'closed' }, { cut: 'trousers' }, 0.72);
      pen.at(-0.16, -0.27, 1, (p) => {
        p.poly(kit.any(2), [[-0.13, 0.05], [-0.01, -0.09], [0.13, 0.03], [0.1, 0.06], [-0.01, -0.045], [-0.1, 0.08]]);
        p.poly(look.pale, [[-0.105, 0.05], [-0.01, -0.05], [0.105, 0.035], [0.08, 0.05], [-0.01, -0.02], [-0.085, 0.066]], 0.008);
      }, 0.0);
      for (const [i, r] of [0.018, 0.028, 0.04].entries()) pen.arc(distinct(kit.sky, [look.ink, look.pale], 90), 0.011, 0.84 + i * 0.05, -0.76 - i * 0.1, r, 0, TAU);
    },
  },
  { // Children to the left, children to the right
    wide: 1.62,
    camel: true,
    draw: (pen, kit) => {
      const { wood, look } = kit;
      camel(pen, kit, 'sleepy');
      saddle(pen, kit, 5, 0);
      const straw = light(look, wood, 0.42);
      for (const [k, x, style] of [[0, -0.27, 4], [1, 0.23, 3]]) {
        folk(pen, kit, k, x, -0.44, { hip: [0, -0.2], neck: [0, -0.52], face: k ? -0.5 : 0.5, nod: k ? -0.1 : 0.1, hands: [[-0.11, -0.52], [0.11, -0.52]], feet: [[-0.02, 0], [0.02, 0]], legs: [0, 0] }, { mood: k ? 'laugh' : 'open', lap: (p) => p.at(0, -0.44, 1.5, coverBook(kit, k * 3 + 1)) }, { child: true, style }, 0.78);
        pen.poly(straw, [[x - 0.21, -0.68], [x + 0.21, -0.68], [x + 0.16, -0.38], [x - 0.16, -0.38]]);
        for (let j = 0; j < 3; j++) for (let i = 0; i < 6; i++) if ((i + j) % 2) pen.facet(deep(look, straw, 0.26), [x - 0.18 + i * 0.066, -0.6 + j * 0.08], [x - 0.147 + i * 0.062, -0.65 + j * 0.08], [x - 0.115 + i * 0.062, -0.6 + j * 0.08], [x - 0.147 + i * 0.062, -0.56 + j * 0.08]);
        pen.line(kit.gold, 0.02, [x - 0.2, -0.65], [x + 0.2, -0.65]);
      }
    },
  },
  { // The foxes know this one, and want it again
    wide: 1.1,
    draw: (pen, kit) => {
      const { look, tone } = kit;
      const fur = lerpColor(tone(32, 0.72), look.pale, 0.2);
      folk(pen, kit, 0, -0.26, 0.0, { hip: [0, -0.02], neck: [0.04, -0.33], face: 0.7, nod: 0.1, hands: [[0.14, -0.22], [0.2, -0.22]], arms: [1, -1], feet: [[0.26, 0.05], [0.32, 0.06]], legs: [-1, -1] }, { mood: 'open', held: [null, (p) => p.at(-0.02, 0.0, 1.2, openBook(kit, 2))] }, { child: true, style: 9, cut: 'trousers' }, 0.9);
      for (const [x, y, s] of [[0.2, 0.0, 1], [0.44, 0.05, 0.84]]) pen.at(x, y, s, (p) => {
        p.poly(fur, [[0.05, 0], [0.22, -0.04], [0.28, -0.16], [0.16, -0.14], [0.06, -0.08]]);
        p.facet(look.ink, [0.28, -0.16], [0.21, -0.15], [0.245, -0.09]);
        p.poly(fur, [[-0.09, 0], [-0.05, -0.2], [0.03, -0.2], [0.11, 0]]);
        p.facet(look.pale, [-0.06, -0.01], [-0.03, -0.17], [0.0, -0.01]);
        for (const side of [-1, 1]) {
          p.poly(fur, [[side * 0.02 - 0.02, -0.29], [side * 0.14 - 0.02, -0.46], [side * 0.11 - 0.02, -0.25]]);
          p.facet(tone(350, 0.66), [side * 0.045 - 0.02, -0.3], [side * 0.115 - 0.02, -0.41], [side * 0.095 - 0.02, -0.28]);
        }
        p.poly(fur, [[-0.13, -0.27], [-0.02, -0.33], [0.09, -0.27], [-0.02, -0.16]]);
        for (const side of [-1, 1]) p.disc(look.ink, side * 0.045 - 0.02, -0.262, 0.012, 0.015);
        p.disc(look.ink, -0.02, -0.175, 0.014, 0.011);
      });
    },
  },
];

// scheme-mode: semantic — bg tints sky and sand, foregrounds dye cloths, tents and books
export const camelLibraryCaravan: PatternGenerator = {
  name: 'camel-library-caravan',
  displayName: 'Camel Library Caravan',
  description:
    'A library crosses the desert on camels cut from triangles: shelves between the humps, a reading tent, an atlas as large as a saddle and a globe. Children run to meet it, foxes listen to a story and a goat has eaten a chapter.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const camelSize = getParam(options, paramDefs, 'camelSize');
    const books = getParam(options, paramDefs, 'books');
    const dunes = getParam(options, paramDefs, 'dunes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34 * camelSize, 92);
    const [slideX, slideY, firstHue] = rolls(forkRand(rand), 3);
    const rowAt = forkPlaces(rand);
    const itemAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0135);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const strong = colors.map((color) => toned(look, color, night ? 0.54 : 0.45));
    const wood = single ? lerpColor(ink, pale, 0.4) : lerpColor(near(look, 28, 0.42), near(look, 18, 0.36), 0.4);
    const sand = single ? lerpColor(bg, look.brights[0], night ? 0.36 : 0.16) : night ? lerpColor(near(look, 34, 0.36), bg, 0.3) : lerpColor(near(look, 38, 0.82), bg, 0.3);
    const airs = [340, 190, 44, 270].map((hue) => (single ? lerpColor(bg, look.brights[0], night ? 0.1 : 0.05) : lerpColor(bg, near(look, hue, night ? 0.3 : 0.8), night ? 0.36 : 0.5)));

    const total = ITEMS.reduce((sum, item) => sum + item.wide, 0);
    const [above, ground] = [1.6, 0.3];
    const down = above + ground;
    for (let row = Math.floor(-halfY / down) - 2; (row + slideY - 1) * down < halfY + 0.2; row++) {
      const base = (row + slideY) * down;
      if (base < -halfY - 0.4) continue;
      const [shift, sunAt, hue, slip] = rolls(rowAt(row, 0), 4);
      const sky = airs[wrap(row + Math.floor(firstHue * 4), airs.length)];
      pen.at(0, base, 1, (p) => {
        // Sky and a sun with corners
        p.flat(sky, left, -above, wide, above);
        const sun = (sunAt - 0.5) * 6.6;
        const glow = single ? look.brights[0] : near(look, night ? 48 : 20, night ? 0.82 : 0.62);
        for (let i = Math.floor((left - sun) / 6.6) - 1; i * 6.6 + sun < -left + 1; i++) p.at(i * 6.6 + sun, -1.08, 1, (q) => {
          for (let k = 0; k < 16; k++) q.facet(lerpColor(sky, glow, 0.5), polar(0.36, (k / 16) * TAU - 0.13), polar(k % 2 ? 0.5 : 0.62, (k / 16) * TAU), polar(0.36, (k / 16) * TAU + 0.13));
          q.facet(lerpColor(sky, glow, 0.85), ...Array.from({ length: 16 }, (_, k) => polar(0.33, (k / 16) * TAU + 0.196)));
        });
        // Dunes: one side in the light, one in the shade, in two depths
        for (const depth of [0, 1]) {
          const step = depth ? 1.3 : 0.92;
          const tone = depth ? sand : lerpColor(sand, sky, 0.5);
          for (let i = Math.floor(left / step) - 2; i * step < -left + step * 2; i++) {
            const own = rolls(rowAt(row, i, 1 + depth), 4);
            const [x, h, w] = [(i + shift + depth * 0.37) * step, (depth ? 0.42 + own[0] * 0.34 : 0.72 + own[0] * 0.34) * dunes, step * (0.86 + own[1] * 0.3)];
            const peak: Dot = [x + (own[2] - 0.5) * step * 0.5, -h];
            const [lit, dim] = [light(look, tone, night ? 0.1 : 0.24), lerpColor(tone, single ? look.brights[0] : near(look, 16, night ? 0.3 : 0.52), 0.22)];
            const [a, b]: Dot[] = [[x - w, 0], [x + w, 0]];
            const foot: Dot = [peak[0] + w * 0.24, 0];
            p.facet(lit, a, peak, foot);
            p.facet(dim, peak, b, foot);
            if (depth) {
              const band = strong[wrap(i * 2 + row, strong.length)];
              const levels = 5;
              for (let k = 0; k < levels; k++) {
                const [top, low] = [(k + 0.12) / levels, (k + 0.96) / levels];
                for (let m = 0; m <= k; m++) {
                  const [u, v] = [between(between(peak, a, low), between(peak, foot, low), (m + 0.06) / (k + 1)), between(between(peak, a, low), between(peak, foot, low), (m + 0.94) / (k + 1))];
                  const tip = k ? between(between(peak, a, top), between(peak, foot, top), Math.min(1, (m + 0.5) / (k + 1))) : between(peak, between(u, v, 0.5), 0.3);
                  if ((m + k) % 3 !== 2) p.facet(lerpColor(lit, (m + k) % 3 ? band : dim, (m + k) % 3 ? 0.4 : 0.6), u, tip, v);
                }
              }
              p.line(lerpColor(dim, ink, 0.3), 0.01, a, peak, b);
              if (own[3] < 0.55) { // A cloth in the wind
                p.line(wood, 0.018, peak, [peak[0], peak[1] - 0.26]);
                const flag = strong[wrap(i + 2, strong.length)];
                p.poly(flag, [[peak[0], peak[1] - 0.26], [peak[0] + 0.26, peak[1] - 0.2], [peak[0], peak[1] - 0.12]], 0.01);
                p.facet(distinct(flag, [pale, ink], 80), [peak[0] + 0.02, peak[1] - 0.225], [peak[0] + 0.14, peak[1] - 0.195], [peak[0] + 0.02, peak[1] - 0.155]);
              }
            }
          }
        }
        // The way
        const way = lerpColor(sand, single ? look.brights[0] : near(look, 26, night ? 0.4 : 0.64), night ? 0.3 : 0.34);
        const shade = lerpColor(way, ink, 0.32);
        p.flat(way, left, -0.06, wide, ground + 0.07);
        for (let i = Math.floor(left / 0.17) - 1; i * 0.17 < -left + 0.2; i++) p.facet(lerpColor(way, ink, 0.14), [(i + shift) * 0.17, ground + 0.01], [(i + 0.5 + shift) * 0.17, ground - 0.08], [(i + 1 + shift) * 0.17, ground + 0.01]);

        const from = shift * total + row * total * 0.41;
        const cast = (draw: (pen: Pen) => void) => {
          p.ctx.save();
          p.ctx.transform(1, 0, -0.85, -0.2, 0, 0);
          draw(p);
          p.ctx.restore();
        };
        const places: { x: number; item: Item; kit: Kit; k: number }[] = [];
        for (let n = Math.floor((left - from) / total) - 1; n * total + from < -left + 1.5; n++) {
          let x = n * total + from;
          for (const [k, item] of ITEMS.entries()) {
            const at = x + item.wide / 2;
            x += item.wide;
            if (at + 1.6 < left || at - 1.6 > -left) continue;
            const own = rolls(itemAt(row, n, k), 4);
            const coats = single ? [lerpColor(ink, pale, 0.5), lerpColor(ink, pale, 0.66)] : [near(look, 30, night ? 0.62 : 0.56), lerpColor(near(look, 32, 0.6), pale, 0.4), lerpColor(near(look, 18, 0.44), wood, 0.5), lerpColor(near(look, 40, 0.66), wood, 0.24)];
            const start = Math.floor(own[0] * strong.length) + k;
            const kit: Kit = {
              look,
              sky,
              sand,
              shade,
              wood,
              gold: single ? lerpColor(ink, pale, 0.72) : near(look, 45, 0.72),
              coat: coats[wrap(k + Math.floor(hue * 4) + row, coats.length)],
              any: (m) => strong[wrap(m + start, strong.length)],
              tone: (h, level) => near(look, h, level),
              wears: [0, 1, 2].map((w) => wearOf(look, wearAt(row, n, k * 3 + w), sand, strong)),
              books,
              own,
            };
            places.push({ x: at + (own[1] - 0.5) * 0.06, item, kit, k });
          }
        }
        for (const { x, item } of places) {
          p.at(x, 0.1, 1, () => cast((q) => {
            if (item.camel) {
              camelShade(q, shade);
              q.facet(shade, [-0.3, -0.6], [-0.26, -1.25], [0.24, -1.25], [0.28, -0.6]);
            } else q.facet(shade, [-item.wide * 0.3, 0], [-item.wide * 0.2, -0.56], [0, -0.7], [item.wide * 0.2, -0.5], [item.wide * 0.3, 0]);
          }));
        }
        // One rope for all of them
        for (const [i, { x, kit, item }] of places.entries()) {
          const next = places.slice(i + 1).find((other) => other.item.camel);
          if (item.camel && next && next.x - x < 4) p.curve(kit.gold, 0.014, [[x + 0.84, -0.78], [(x + next.x) / 2 + 0.14, -0.2 + slip * 0.06], [next.x - 0.5, -0.38]]);
        }
        for (const { x, item, kit } of places) p.at(x, 0.1, 1, (q) => item.draw(q, kit));
        p.line(deep(look, way, 0.4), 0.014, [left, ground], [-left, ground]);
      });
    }
    ctx.restore();
  },
};
