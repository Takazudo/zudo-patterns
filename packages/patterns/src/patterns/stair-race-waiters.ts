import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stairSize', label: 'Stair Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'race', label: 'Race', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'trays', label: 'Trays', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

/** A step goes this far to the side and this far up; the light tread and the dark riser share the height. */
const [RUN_X, RISE] = [0.172, 0.158];
const TREAD = 0.072;
/** Steps in one flight, and the width of a step */
const FLIGHT = 8;
const BROAD = 0.56;

interface Kit {
  look: Look;
  wood: string;
  steel: string;
  wall: string;
  race: number;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  wears: Wear[];
}

const TALL = 0.74;

interface Who extends Partial<Wear> {
  extra?: Extras;
  size?: number;
  apron?: boolean;
}

/** On the way up the front foot is on the next step, on the way down it is on the one below. */
const climb = (race: number): Partial<Pose> => ({ hip: [0.06, -0.52], neck: [0.12 + race * 0.09, -0.82 + race * 0.02], face: 0.6, feet: [[-0.09 - race * 0.12, 0.05 - race * 0.1], [0.23, -0.21]], legs: [-1, -1], arms: [1, 1] });
const descend = (race: number): Partial<Pose> => ({ hip: [0, -0.44], neck: [-0.03 - race * 0.05, -0.75], face: 0.6, feet: [[-0.13 - race * 0.08, -0.05 - race * 0.1], [0.2, 0.18]], legs: [-1, -1], arms: [1, 1] });

function waiter(pen: Pen, kit: Kit, k: number, pose: Partial<Pose>, who: Who = {}) {
  const { look } = kit;
  const { extra = {}, size = TALL, apron = true, ...change } = who;
  const own = kit.wears[k];
  const dress: Partial<Wear> = { top: look.pale, trim: kit.any(k), low: own.cut === 'skirt' || own.cut === 'dress' ? kit.any(k) : lerpColor(look.ink, look.pale, 0.12), cut: own.cut === 'dress' || own.cut === 'skirt' ? 'skirt' : 'trousers', cloth: 0 };
  const wear = change.child ? asChild(look, { ...own, ...dress }, change) : { ...own, child: false, ...dress, ...change };
  const s = size * (wear.child ? 0.82 : 1);
  const full = posed(pose);
  const { hip, neck, face } = full;
  pen.at(0, 0, s, (p) => drawPerson(p, wear, full, { ...extra, torso: (q) => {
    if (!change.top) { // A waistcoat and a bow tie
      const w = 0.075 * wear.wide;
      for (const side of [-1, 1]) q.facet(kit.any(k), [side * w, 0.02], [side * 0.035 + face * 0.015, 0.0], [face * 0.02 + side * 0.004, 0.17], [face * 0.02 + side * 0.004, 0.31], [side * w * 0.96, 0.31]);
    }
    for (const side of [-1, 1]) q.poly(distinct(look.pale, [kit.any(k + 1), look.ink], 100), [[face * 0.02, 0.025], [face * 0.02 + side * 0.045, 0.002], [face * 0.02 + side * 0.045, 0.05]], 0.008);
    extra.torso?.(q);
  }, lap: (q) => {
    if (apron) {
      const [x, y] = hip;
      const w = 0.078 * wear.wide;
      q.poly(lerpColor(look.pale, look.ink, 0.07), [[x - w * 0.8 + face * 0.02, y - 0.02], [x + w * 1.02, y - 0.02], [x + w * 1.45 + (full.feet[1][0] - x) * 0.2, y + 0.24], [x - w * 0.75 + (full.feet[0][0] - x) * 0.12, y + 0.25]]);
      q.line(kit.any(k), 0.022, [x - w * 0.86, y - 0.02], [x + w * 1.04, y - 0.02]);
    }
    extra.lap?.(q);
  } }), (neck[0] - hip[0]) * 0.1, false, 0.0125 / s);
}

const old = (look: Look): Partial<Wear> => ({ hair: lerpColor(look.ink, look.pale, 0.82) });

// ── What stands on the trays. The pen is at the hand below the tray. ─────────

const plate = (pen: Pen, kit: Kit, r = 0.24) => { pen.ball(kit.steel, 0, -0.045, r, r * 0.16); pen.disc(light(kit.look, kit.steel, 0.5), 0, -0.052, r * 0.86, r * 0.1); };
const steam = (pen: Pen, kit: Kit, x: number, y: number) => pen.curve(withAlpha(kit.look.pale, 0.85), 0.018, [[x, y], [x - 0.035, y - 0.06], [x, y - 0.12], [x - 0.04, y - 0.19]]);
const cup = (pen: Pen, color: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => { p.arc(color, 0.018, 0.06, -0.04, 0.03, -1.5, 1.7); p.form(color, (c) => { c.moveTo(-0.06, -0.08); c.lineTo(0.06, -0.08); c.quadraticCurveTo(0.055, 0, 0.02, 0); c.lineTo(-0.02, 0); c.quadraticCurveTo(-0.055, 0, -0.06, -0.08); }); }, turn);
const drops = (pen: Pen, color: string, list: readonly Dot[]) => { for (const [i, [x, y]] of list.entries()) pen.ball(color, x, y, 0.022 + (i % 3) * 0.008, 0.028 + (i % 2) * 0.008, -0.5, 0.009); };

const SOUP = (pen: Pen, kit: Kit) => {
  const { look, race } = kit;
  plate(pen, kit);
  const soup = kit.tone(25, 0.6);
  pen.form(kit.any(2), (c) => { c.moveTo(-0.17, -0.2); c.lineTo(0.17, -0.2); c.quadraticCurveTo(0.16, -0.06, 0.05, -0.055); c.lineTo(-0.05, -0.055); c.quadraticCurveTo(-0.16, -0.06, -0.17, -0.2); });
  pen.line(look.pale, 0.02, [-0.14, -0.14], [0.14, -0.14]);
  pen.ball(soup, 0, -0.2, 0.17, 0.035);
  for (const x of [-0.06, 0.07]) steam(pen, kit, x, -0.27);
  // The wave that did not stay in the bowl
  pen.blob(soup, [[-0.16, -0.2], [-0.2 - race * 0.07, -0.29], [-0.25 - race * 0.12, -0.27], [-0.21 - race * 0.05, -0.2], [-0.13, -0.17]]);
  drops(pen, soup, [[-0.3 - race * 0.1, -0.34], [-0.37 - race * 0.14, -0.25], [-0.34 - race * 0.1, -0.13]]);
};
const GLASSES = (pen: Pen, kit: Kit) => {
  const { look, race } = kit;
  plate(pen, kit);
  let y = -0.06;
  for (const [level, count] of [4, 3, 2, 1].entries()) {
    for (let i = 0; i < count; i++) {
      const x = (i - (count - 1) / 2) * 0.105 - level * level * 0.014 * race;
      const drink = kit.any(i + level);
      pen.line(look.pale, 0.014, [x, y], [x, y - 0.06]);
      pen.line(look.pale, 0.014, [x - 0.028, y], [x + 0.028, y]);
      pen.poly(light(look, drink, 0.25), [[x - 0.045, y - 0.13], [x + 0.045, y - 0.13], [x + 0.02, y - 0.06], [x - 0.02, y - 0.06]], 0.01);
      pen.line(look.pale, 0.014, [x - 0.045, y - 0.135], [x + 0.045, y - 0.135]);
    }
    y -= 0.137;
  }
};
const JELLY = (pen: Pen, kit: Kit) => {
  const { look, race } = kit;
  plate(pen, kit);
  const lean = -0.1 * race;
  for (const [i, [w, h]] of ([[0.17, 0], [0.13, 0.11], [0.085, 0.21]] as const).entries()) {
    const color = [kit.tone(350, 0.58), kit.tone(100, 0.62), kit.tone(45, 0.7)][i];
    pen.blob(color, [[lean * h * 4 - w, -0.06 - h], [lean * (h + 0.1) * 4 - w * 0.86, -0.17 - h], [lean * (h + 0.1) * 4 + w * 0.86, -0.17 - h], [lean * h * 4 + w, -0.06 - h]]);
    pen.curve(light(look, color, 0.6), 0.018, [[lean * h * 4 - w * 0.6, -0.08 - h], [lean * (h + 0.1) * 4 - w * 0.55, -0.15 - h]]);
  }
  pen.ball(kit.tone(355, 0.46), lean * 1.35, -0.415, 0.035);
  for (const s of [-1, 1]) pen.curve(look.pale, 0.014, [[s * 0.25, -0.12], [s * 0.28, -0.19], [s * 0.25, -0.26]]);
};
const TEA_PARTY = (pen: Pen, kit: Kit) => {
  const { look } = kit;
  plate(pen, kit, 0.4);
  const cloth = kit.any(2);
  pen.at(-0.25, -0.06, 0.4, (p) => drawPerson(p, asChild(look, kit.wears[1], { cut: 'dress', style: 3 }), posed({ hip: [0, -0.2], neck: [0, -0.52], face: 0.4, hands: [[-0.1, -0.3], [0.24, -0.5]], feet: [[0.16, -0.02], [0.22, 0]], legs: [-1, -1], arms: [1, 1] }), { mood: 'laugh', held: [null, (q) => cup(q, look.pale, 0, 0.02, 1.2)] }), 0, false, 0.026);
  pen.at(0.26, -0.06, 1, (p) => { // The bear was invited first
    const fur = lerpColor(kit.wood, kit.tone(30, 0.5), 0.3);
    for (const s of [-1, 1]) { p.ball(fur, s * 0.05, -0.26, 0.026); p.ball(fur, s * 0.055, -0.02, 0.035, 0.028); }
    p.ball(fur, 0, -0.08, 0.07, 0.08);
    p.ball(fur, 0, -0.2, 0.065, 0.06);
    p.disc(light(look, fur, 0.5), 0, -0.18, 0.03, 0.024);
    p.disc(look.ink, 0, -0.19, 0.011);
    for (const s of [-1, 1]) p.disc(look.ink, s * 0.026, -0.215, 0.009);
  });
  pen.poly(cloth, [[-0.12, -0.17], [0.13, -0.17], [0.15, -0.05], [-0.14, -0.05]]);
  pen.ball(look.pale, 0, -0.17, 0.135, 0.025);
  pen.ball(kit.any(1), 0, -0.22, 0.055, 0.045);
  pen.curve(kit.any(1), 0.018, [[0.05, -0.215], [0.08, -0.23], [0.09, -0.26]]);
  pen.disc(kit.any(1), 0, -0.275, 0.013);
};
const PANCAKES = (pen: Pen, kit: Kit) => {
  plate(pen, kit);
  const dough = kit.tone(38, 0.64);
  for (let i = 0; i < 6; i++) pen.ball(i % 2 ? deep(kit.look, dough, 0.14) : dough, (i % 3 - 1) * 0.012, -0.075 - i * 0.038, 0.16, 0.034);
  const high = 0.14 + kit.race * 0.16;
  for (const x of [-0.08, 0.05]) pen.line(kit.look.pale, 0.014, [x, -0.32], [x, -0.29 - high * 0.6]);
  pen.ball(dough, -0.03, -0.3 - high, 0.16, 0.045, -0.35);
  pen.box(kit.tone(50, 0.82), -0.07, -0.41 - high, 0.07, 0.05, 0.01, 0.01);
};
const LOBSTER = (pen: Pen, kit: Kit) => {
  const { look } = kit;
  plate(pen, kit, 0.27);
  const red = kit.tone(8, 0.5);
  pen.at(0, -0.09, 1, (p) => {
    p.limb(red, [[-0.05, -0.02], [-0.17, -0.03], [-0.24, -0.1]], [0.05, 0.036, 0.02]);
    p.poly(red, [[-0.21, -0.08], [-0.33, -0.12], [-0.26, -0.19]]);
    for (const x of [0, 0.05, 0.1]) p.line(red, 0.015, [x, -0.01], [x + 0.03, 0.035]);
    p.ball(red, 0.05, -0.05, 0.1, 0.055, -0.3);
    for (const [x, y] of [[0.18, -0.24], [0.02, -0.29]]) {
      p.line(red, 0.025, [0.09, -0.09], [x - 0.02, y + 0.09]);
      p.ball(red, x - 0.022, y, 0.03, 0.055, -0.3);
      p.ball(red, x + 0.035, y + 0.01, 0.022, 0.048, 0.3);
    }
    for (const x of [0.11, 0.15]) { p.disc(look.pale, x, -0.12, 0.02); p.disc(look.ink, x + 0.006, -0.12, 0.01); }
  });
};
const CLOCHE = (pen: Pen, kit: Kit) => {
  const { look } = kit;
  plate(pen, kit, 0.27);
  pen.form(kit.steel, (c) => { c.moveTo(-0.21, -0.06); c.bezierCurveTo(-0.21, -0.36, 0.21, -0.36, 0.21, -0.06); c.closePath(); });
  pen.curve(look.pale, 0.026, [[-0.15, -0.12], [-0.12, -0.2], [-0.05, -0.245]]);
  pen.ball(kit.tone(45, 0.7), 0, -0.31, 0.03);
};
const CAKE = (pen: Pen, kit: Kit, whole = true) => {
  const { look } = kit;
  if (whole) plate(pen, kit);
  for (const [i, w] of [0.17, 0.125, 0.08].entries()) {
    const y = -0.06 - i * 0.105;
    pen.box(i % 2 ? kit.any(2) : kit.tone(350, 0.68), -w, y - 0.1, w * 2, 0.1, 0.012);
    pen.blob(look.pale, [[-w, y - 0.1], [-w * 0.8, y - 0.045], [-w * 0.4, y - 0.075], [0, y - 0.04], [w * 0.45, y - 0.075], [w * 0.8, y - 0.045], [w, y - 0.1]], 0.009);
  }
  pen.ball(kit.tone(355, 0.46), 0, -0.405, 0.034);
};
const COUPES = (pen: Pen, kit: Kit) => {
  const { look } = kit;
  plate(pen, kit);
  for (const [i, x] of [-0.12, 0.1].entries()) {
    for (const [k, [a, b]] of ([[-0.05, -0.24], [0.05, -0.24], [0, -0.3]] as const).entries()) pen.ball([kit.tone(350, 0.68), look.pale, kit.tone(145, 0.66)][(k + i) % 3], x + a, b, 0.05);
    pen.poly(light(look, kit.tone(205, 0.72), 0.3), [[x - 0.1, -0.22], [x + 0.1, -0.22], [x + 0.025, -0.11], [x - 0.025, -0.11]]);
    pen.line(look.pale, 0.02, [x, -0.11], [x, -0.06]);
    pen.poly(kit.wood, [[x + 0.02, -0.34], [x + 0.09, -0.41], [x + 0.06, -0.31]], 0.008);
  }
};
const CUPS = (pen: Pen, kit: Kit) => {
  const { look, race } = kit;
  plate(pen, kit);
  cup(pen, look.pale, 0.08, -0.06, 1.2);
  cup(pen, kit.any(1), -0.03, -0.17 - race * 0.12, 1.2, -0.5);
  cup(pen, look.pale, -0.2, -0.24 - race * 0.16, 1.2, -1.3);
  drops(pen, kit.wood, [[-0.3, -0.36 - race * 0.12], [-0.12, -0.36 - race * 0.12], [-0.36, -0.2 - race * 0.12]]);
};

type Act = (pen: Pen, kit: Kit) => void;

/** Tray high on one hand */
const carry = (kit: Kit, up: boolean, load: Act, change: Partial<Pose> = {}): [Partial<Pose>, Extras] => {
  const pose = { ...(up ? climb(kit.race) : descend(kit.race)), ...change };
  const neck = pose.neck ?? STAND.neck;
  return [{ ...pose, hands: change.hands ?? [[neck[0] - 0.25, neck[1] + 0.2], [neck[0] + 0.27, neck[1] - 0.12]] }, { held: [null, (p) => load(p, kit)] }];
};

/** Up they go, always in this order */
const UPS: readonly Act[] = [
  (pen, kit) => { const [pose, extra] = carry(kit, true, SOUP); waiter(pen, kit, 0, pose, { cut: 'trousers', beard: 1, wide: 1.5, extra: { ...extra, mood: 'open' } }); },
  (pen, kit) => { const [pose, extra] = carry(kit, true, GLASSES); waiter(pen, kit, 0, pose, { style: 1, beard: 0, extra: { ...extra, mood: 'calm' } }); },
  (pen, kit) => { // Nobody has told them about tables
    const { race } = kit;
    waiter(pen, kit, 0, { ...climb(race), face: 0.3, hands: [[-0.08, -1.02], [0.3, -1.02]], arms: [-1, 1] }, { cut: 'trousers', style: 7, beard: 2, wide: 1.6, extra: { mood: 'smile', held: [null, null], lap: () => {} } });
    pen.at(0.08, -0.79, 0.9, (p) => TEA_PARTY(p, kit), 0.02);
  },
  (pen, kit) => { const [pose, extra] = carry(kit, true, LOBSTER); waiter(pen, kit, 0, pose, { beard: 0, style: 9, extra: { ...extra, mood: 'open' } }); },
  (pen, kit) => { // He has never been in a hurry
    const { look } = kit;
    const [pose, extra] = carry({ ...kit, race: 0 }, true, (p, k) => { plate(p, k, 0.17); cup(p, look.pale, 0, -0.06, 1.3); steam(p, k, 0.0, -0.2); });
    waiter(pen, kit, 0, pose, { ...old(look), cut: 'trousers', style: 6, beard: 1, wide: 0.95, extra: { ...extra, mood: 'closed' } });
  },
  (pen, kit) => { // One for each hand
    waiter(pen, kit, 0, { ...climb(kit.race), hands: [[-0.17, -1.0], [0.42, -0.94]], arms: [-1, 1] }, { style: 3, beard: 0, extra: { mood: 'laugh', held: [(p) => p.at(-0.02, 0, 0.8, (q) => COUPES(q, kit)), (p) => p.at(0.02, 0, 0.8, (q) => JELLY(q, kit))] } });
  },
  (pen, kit) => { const [pose, extra] = carry(kit, true, PANCAKES); waiter(pen, kit, 0, pose, { cut: 'trousers', style: 4, beard: 0, extra: { ...extra, mood: 'open' } }); },
  (pen, kit) => { const [pose, extra] = carry(kit, true, JELLY); waiter(pen, kit, 0, pose, { child: true, style: 5, extra: { ...extra, mood: 'laugh' } }); },
  (pen, kit) => { // The cook wants his pan back
    const { look } = kit;
    waiter(pen, kit, 0, { ...climb(kit.race), hands: [[-0.14, -1.02], [0.44, -0.86]], arms: [-1, 1] }, { cut: 'trousers', top: look.pale, beard: 1, style: 0, wide: 1.6, extra: { mood: 'open', hat: (p) => { p.blob(look.pale, [[-1, -0.9], [-1.3, -1.6], [-0.6, -2.1], [0, -1.9], [0.7, -2.1], [1.3, -1.5], [1, -0.9]]); p.box(look.pale, -0.95, -1.0, 1.9, 0.5, 0.1); }, held: [(p) => { p.line(kit.wood, 0.03, [0, 0.03], [-0.02, -0.1]); p.ball(kit.steel, -0.03, -0.17, 0.05, 0.075); }, null] } });
  },
];

/** And down again */
const DOWNS: readonly Act[] = [
  (pen, kit) => { // In the lead, with the lightest load
    const { look } = kit;
    waiter(pen, kit, 0, { ...descend(kit.race), nod: 0.1, hands: [[-0.36, -0.72], [0.28, -0.7]], arms: [1, 1] }, { cut: 'skirt', style: 2, beard: 0, extra: { mood: 'calm', held: [null, (p) => { p.line(kit.steel, 0.02, [-0.02, 0], [0.16, -0.01]); p.ball(kit.steel, 0.21, -0.01, 0.06, 0.022); p.ball(lerpColor(look.pale, kit.tone(25, 0.7), 0.2), 0.21, -0.065, 0.045, 0.06); }] } });
    pen.poly(kit.any(1), [[-0.06, -0.56], [-0.26, -0.6], [-0.34, -0.55], [-0.22, -0.52], [-0.3, -0.47], [-0.06, -0.5]]);
  },
  (pen, kit) => { // Much faster than stairs
    pen.at(0.27, -0.13, 1, (p) => waiter(p, kit, 0, { hip: [-0.04, -0.28], neck: [-0.12, -0.58], face: 0.6, hands: [[-0.36, -0.76], [0.17, -0.78]], feet: [[0.3, 0.05], [0.36, 0.1]], legs: [-1, -1], arms: [-1, 1] }, { cut: 'trousers', style: 8, beard: 0, extra: { mood: 'laugh', held: [null, (q) => CLOCHE(q, kit)] } }));
    for (const [x, y] of [[-0.38, -0.5], [-0.42, -0.38], [-0.36, -0.26]]) pen.line(kit.look.pale, 0.018, [x, y], [x + 0.15, y + 0.13]);
  },
  (pen, kit) => { // It is still in the air
    const { race } = kit;
    waiter(pen, kit, 0, { ...descend(race), neck: [0.06, -0.72], nod: -0.2, hands: [[0.12, -0.98], [0.38, -0.82]], arms: [-1, 1] }, { cut: 'trousers', beard: 0, wide: 1.3, extra: { mood: 'open' } });
    pen.at(0.32, -0.8 - race * 0.04, 0.72, (p) => CAKE(p, kit, false), 0.35 + race * 0.3);
    pen.ball(kit.steel, 0.42, -0.52, 0.17, 0.04, 0.6);
  },
  (pen, kit) => { // She trips nobody, she says
    const { look } = kit;
    const fur = lerpColor(kit.tone(30, 0.54), look.pale, look.single ? 0.3 : 0.08);
    pen.at(0.02, 0.01, 1.25, (p) => {
      p.limb(fur, [[-0.13, -0.05], [-0.25, -0.06], [-0.28, -0.17]], [0.026, 0.024, 0.02]);
      p.blob(fur, [[-0.16, 0], [-0.17, -0.1], [-0.02, -0.16], [0.12, -0.13], [0.15, 0]]);
      for (const x of [-0.08, -0.03]) p.line(deep(look, fur, 0.4), 0.016, [x, -0.145], [x + 0.01, -0.09]);
      p.poly(fur, [[0.06, -0.21], [0.075, -0.31], [0.13, -0.25]]);
      p.poly(fur, [[0.17, -0.25], [0.225, -0.31], [0.235, -0.2]]);
      p.ball(fur, 0.145, -0.17, 0.095, 0.085);
      for (const x of [0.11, 0.18]) p.disc(look.ink, x, -0.185, 0.013, 0.018);
      p.arc(look.ink, 0.01, 0.133, -0.145, 0.014, 0, Math.PI);
      p.arc(look.ink, 0.01, 0.161, -0.145, 0.014, 0, Math.PI);
      p.limb(fur, [[0.1, -0.02], [0.24, 0.0]], [0.025, 0.022]);
    });
  },
  (pen, kit) => { // Over the cat, to be safe
    const [pose, extra] = carry(kit, false, CUPS, { hip: [0, -0.62], neck: [0.02, -0.92], feet: [[-0.3, -0.34], [0.3, -0.2]] });
    pen.disc(withAlpha(kit.look.ink, 0.36), 0.02, 0.01, 0.17, 0.035);
    waiter(pen, kit, 0, pose, { cut: 'trousers', beard: 2, extra: { ...extra, mood: 'open' } });
  },
  (pen, kit) => { const [pose, extra] = carry(kit, false, CAKE); waiter(pen, kit, 0, pose, { cut: 'skirt', style: 4, beard: 0, wide: 1.4, extra: { ...extra, mood: 'smile' } }); },
  (pen, kit) => { // On the way he makes friends
    const { look } = kit;
    const [pose, extra] = carry(kit, false, (p, k) => { plate(p, k); for (let i = 0; i < 7; i++) { p.ball(k.tone(32, 0.58), -0.14 + (i % 4) * 0.09 + (i > 3 ? 0.045 : 0), i > 3 ? -0.125 : -0.075, 0.05, 0.035); p.disc(look.ink, -0.14 + (i % 4) * 0.09 + (i > 3 ? 0.045 : 0), i > 3 ? -0.13 : -0.08, 0.011); } });
    waiter(pen, kit, 0, pose, { child: true, cut: 'trousers', style: 0, extra: { ...extra, mood: 'smile' } });
  },
  (pen, kit) => { const [pose, extra] = carry(kit, false, COUPES); waiter(pen, kit, 0, pose, { ...old(kit.look), style: 1, beard: 0, cut: 'skirt', specs: true, extra: { ...extra, mood: 'laugh' } }); },
];

// scheme-mode: semantic — bg tints the wall, foregrounds paint the risers, waistcoats and food
export const stairRaceWaiters: PatternGenerator = {
  name: 'stair-race-waiters',
  displayName: 'Stair Race Waiters',
  description:
    'Up and down a thousand steps: waiters race with soup, wobbling jelly, a tower of glasses and a whole tea party on their trays. In the lead is a woman with an egg on a spoon. One takes the rail, and the cat has tripped nobody, it says.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stairSize = getParam(options, paramDefs, 'stairSize');
    const race = getParam(options, paramDefs, 'race');
    const trays = getParam(options, paramDefs, 'trays');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 95) * stairSize;
    const [slideX, slideY, firstAct, wallHue, firstColor] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0125);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const level = (color: string) => Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)));
    const strong = colors.map((color) => toned(look, color, Math.max(night ? 0.5 : 0.42, Math.min(0.7, level(color)))));
    const wood = single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 28, 0.56), near(look, 20, 0.44), 0.4);
    const wall = single ? lerpColor(ink, look.brights[0], night ? 0.24 : 0.7) : lerpColor(near(look, [45, 165, 350][Math.floor(wallHue * 3)], night ? 0.24 : 0.68), night ? ink : pale, 0.16);
    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);

    const period = FLIGHT * 2;
    const step = 1.34;
    const high = FLIGHT * RISE;
    const shiftX = slideX * period * RUN_X;
    const from = Math.floor((-halfX - shiftX) / RUN_X) - 4;
    const to = Math.ceil((halfX - shiftX) / RUN_X) + 4;
    /** How many steps above the valley */
    const upAt = (i: number) => FLIGHT - Math.abs(wrap(i, period) - FLIGHT);
    for (let row = Math.floor(-halfY / step) - 2; (row + slideY) * step < halfY + high + 0.6; row++) {
      const base = (row + slideY) * step + high / 2;
      const seat = (i: number): Dot => [shiftX + i * RUN_X, base - upAt(i) * RISE];
      const order = Array.from({ length: to - from + 1 }, (_, k) => from + k).sort((a, b) => upAt(b) - upAt(a) || a - b);
      const riser = distinct(wall, [strong[wrap(row + Math.floor(firstColor * strong.length), strong.length)], ...strong], 70);
      // The flights that go up lie in the light
      const [lit, shaded] = [deep(look, riser, 0.1), deep(look, riser, 0.42)];
      const stone = night ? lerpColor(pale, ink, 0.12) : pale;
      const half = BROAD / 2;

      for (const i of order) pen.flat(lerpColor(wall, ink, 0.26), seat(i)[0] - half + 0.06, seat(i)[1] + 0.06, BROAD, RISE + 0.1);
      for (const i of order) {
        const [x, y] = seat(i);
        const rising = wrap(i, period) <= FLIGHT;
        pen.box(rising ? lit : shaded, x - half, y, BROAD, RISE + 0.03, 0.004);
        pen.box(rising ? stone : deep(look, stone, 0.12), x - half - 0.012, y - TREAD / 2, BROAD + 0.024, TREAD, 0.012);
      }
      // The rail runs along the upper side of the flights
      const brass = kitTone(look, 44, 0.66);
      for (let k = Math.floor(from / period) - 1; k * period < to; k++) {
        const top = k * period + FLIGHT;
        const line = [5, 4, 3, 2, 1, 0].map((n): Dot => [seat(top - n)[0] - half + 0.03, seat(top - n)[1]]).concat([0, 1, 2, 3, 4, 5].map((n): Dot => [seat(top + n)[0] + half - 0.03, seat(top + n)[1]]));
        for (const [x, y] of line) pen.line(deep(look, brass, 0.3), 0.014, [x, y], [x, y - 0.3]);
        const rail = line.map(([x, y]): Dot => [x, y - 0.3]);
        pen.line(deep(look, brass, 0.72), 0.052, ...rail);
        pen.line(brass, 0.03, ...rail);
        for (const [x, y] of [rail[0], rail[rail.length - 1]]) pen.ball(brass, x, y - 0.02, 0.042);
      }

      const people: { y: number; draw: () => void }[] = [];
      // Three on every two flights: two on the way up or down, one at the turn
      for (let k = Math.floor(from / period) - 1; k * period < to + period; k++) for (const [n, at] of [1, 5, 10, 14].entries()) {
        const i = k * period + at;
        const [x, y] = seat(i);
        if (Math.abs(x) > halfX + 0.8) continue;
        const own = rolls(placeAt(k * 4 + n, row), 6);
        const up = at < FLIGHT;
        const turn = Math.floor(own[1] * strong.length);
        const kit: Kit = {
          look, wood, wall, race,
          steel: lerpColor(ink, pale, 0.74),
          any: (m) => strong[wrap(m + turn, strong.length)],
          tone: (h, l) => near(look, h, l),
          wears: [0, 1].map((w) => wearOf(look, wearAt(k * 4 + n, row, w), wall, [...strong, pale])),
        };
        people.push({ y, draw: () => {
          pen.disc(withAlpha(ink, 0.34), x + 0.02, y + 0.005, 0.17, 0.03);
          if (own[0] >= trays) { // Somebody has put this down for a moment
            pen.at(x, y + 0.02, 0.8, (p) => { if (n % 2) CUPS(p, { ...kit, race: 0 }); else CLOCHE(p, kit); });
            return;
          }
          const list = up ? UPS : DOWNS;
          const first = Math.floor(firstAct * list.length);
          const act = list[wrap(k * 2 + (n % 2) + row * 3 + first, list.length)];
          // Speed is a few lines in the air
          for (let q = 0; q < 3; q++) if (own[q + 3] < race) pen.line(withAlpha(pale, 0.8), 0.016, [x - 0.3 - q * 0.02, y - 0.2 - q * 0.12 + (up ? 0.1 : -0.12)], [x - 0.44 - own[q + 3] * 0.1, y - 0.2 - q * 0.12 + (up ? 0.1 : -0.12) + (up ? 0.1 : -0.1)]);
          pen.at(x, y, 1, (p) => act(p, kit));
        } });
      }
      people.sort((a, b) => a.y - b.y);
      for (const who of people) who.draw();
    }
    ctx.restore();
  },
};

/** The palette's own metal */
const kitTone = (look: Look, hue: number, level: number) => (look.single ? lerpColor(look.ink, look.pale, 0.8) : near(look, hue, level));
