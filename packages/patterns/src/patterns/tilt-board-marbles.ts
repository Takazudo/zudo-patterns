import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boardSize', label: 'Board Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'walls', label: 'Walls', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'marbles', label: 'Marbles', min: 1, max: 5, step: 1, defaultValue: 3 },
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

// ── Maze ─────────

const [COLS, ROWS] = [7, 5];
/** Width of a lane */
const CELL = 0.225;
const [WIDE, HIGH] = [COLS * CELL, ROWS * CELL];
/** The middle of a cell, seen from the middle of the board */
const spot = (cell: number): Dot => [((cell % COLS) + 0.5) * CELL - WIDE / 2, (Math.floor(cell / COLS) + 0.5) * CELL - HIGH / 2];

/** Pairs of neighbours: first those side by side, then those one above the other */
const PAIRS: readonly (readonly [number, number])[] = Array.from({ length: COLS * ROWS }, (_, i) => i).flatMap((i) => {
  const list: [number, number][] = [];
  if (i % COLS < COLS - 1) list.push([i, i + 1]);
  if (i < COLS * (ROWS - 1)) list.push([i, i + COLS]);
  return list;
});

interface Maze {
  walls: readonly (readonly [Dot, Dot])[];
  /** From the start to the goal */
  way: readonly number[];
  /** Cells beside the way */
  aside: readonly number[];
}

/** Every cell can be reached, and the goal is as far from the start as it gets. */
function mazeOf(own: readonly number[], density: number): Maze {
  const home = Array.from({ length: COLS * ROWS }, (_, i) => i);
  const root = (i: number): number => (home[i] === i ? i : root(home[i]));
  const open: number[][] = home.map(() => []);
  const walls: [Dot, Dot][] = [];
  for (const k of PAIRS.map((_, i) => i).sort((a, b) => own[a] - own[b])) {
    const [a, b] = PAIRS[k];
    if (root(a) !== root(b)) {
      home[root(a)] = root(b);
      open[a].push(b);
      open[b].push(a);
    } else if (own[PAIRS.length + (k % 40)] < density) {
      const [x, y] = spot(b);
      walls.push(b === a + 1 ? [[x - CELL / 2, y - CELL / 2], [x - CELL / 2, y + CELL / 2]] : [[x - CELL / 2, y - CELL / 2], [x + CELL / 2, y - CELL / 2]]);
    }
  }
  // Pieces in one line become one wall
  const joined: [Dot, Dot][] = [];
  for (const flat of [true, false]) {
    const [along, over] = flat ? [0, 1] : [1, 0];
    const line = walls.filter(([a, b]) => (a[1] === b[1]) === flat).sort(([a], [b]) => a[over] - b[over] || a[along] - b[along]);
    for (const wall of line) {
      const last = joined.at(-1);
      if (last && (last[0][1] === last[1][1]) === flat && last[0][over] === wall[0][over] && Math.abs(last[1][along] - wall[0][along]) < 0.001) last[1] = wall[1];
      else joined.push([wall[0], wall[1]]);
    }
  }
  const walk = (start: number): number[] => {
    const from = new Map<number, number>([[start, -1]]);
    const queue = [start];
    for (const cell of queue) for (const next of open[cell]) if (!from.has(next)) {
      from.set(next, cell);
      queue.push(next);
    }
    const way: number[] = [];
    for (let cell = queue[queue.length - 1]; cell >= 0; cell = from.get(cell) ?? -1) way.push(cell);
    return way.reverse();
  };
  const way = walk(walk(0).at(-1) ?? 0);
  const aside = home.map((_, i) => i).filter((i) => !way.includes(i)).sort((a, b) => own[a] - own[b]);
  return { walls: joined, way, aside };
}

// ── Boards ─────────

interface Kit {
  look: Look;
  wood: string;
  floor: string;
  steel: string;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  wears: Wear[];
}

interface Who extends Partial<Wear> {
  extra?: Extras;
  size?: number;
}

function person(pen: Pen, kit: Kit, k: number, x: number, y: number, pose: Partial<Pose>, who: Who = {}, mirror = false) {
  const { extra = {}, size = 0.36, ...change } = who;
  const wear = change.child ? asChild(kit.look, kit.wears[k], change) : { ...kit.wears[k], child: false, ...change };
  const s = size * (wear.child ? 0.78 : 1);
  pen.disc(withAlpha(kit.look.ink, 0.34), x + 0.03, y + 0.005, s * 0.24, s * 0.08);
  pen.at(x, y, s, (p) => drawPerson(p, wear, posed(pose), extra), 0, mirror, 0.009 / s);
}

const RUN: Partial<Pose> = { hip: [0, -0.46], neck: [0.07, -0.76], face: 0.6, hands: [[-0.24, -0.62], [0.28, -0.78]], feet: [[-0.3, -0.16], [0.2, -0.02]], arms: [-1, 1], legs: [-1, -1] };
const SCARED: Partial<Pose> = { ...RUN, face: -0.4, hands: [[-0.2, -1.04], [0.28, -1.02]], arms: [-1, 1] };

/** Glass with a swirl inside; the light goes through and falls on the board */
function marble(pen: Pen, kit: Kit, x: number, y: number, r: number, k: number, turn: number) {
  const { look } = kit;
  const [glass, swirl, other] = [kit.any(k), light(look, kit.any(k + 1), 0.3), kit.any(k + 2)];
  pen.disc(withAlpha(look.ink, 0.4), x + r * 0.5, y + r * 0.55, r, r * 0.92);
  pen.disc(withAlpha(light(look, glass, 0.6), 0.75), x + r * 0.78, y + r * 0.8, r * 0.42, r * 0.36);
  pen.ball(lerpColor(glass, look.pale, 0.26), x, y, r);
  pen.clip((c) => c.arc(x, y, r, 0, TAU), () => pen.at(x, y, r, (p) => {
    p.disc(deep(look, glass, 0.26), 0.1, 0.14, 1.1);
    p.disc(lerpColor(glass, look.pale, 0.16), -0.14, -0.16, 0.94);
    p.blob(swirl, [[-1, -0.1], [-0.4, -0.52], [0.2, -0.1], [0.96, -0.36], [0.9, 0.1], [0.2, 0.34], [-0.4, -0.06], [-0.9, 0.3]], 0);
    p.blob(other, [[-0.8, 0.36], [-0.3, 0.1], [0.2, 0.44], [0.8, 0.3], [0.2, 0.68], [-0.4, 0.4]], 0);
  }, turn));
  pen.disc(look.pale, x - r * 0.38, y - r * 0.42, r * 0.24, r * 0.17, -0.7);
  pen.disc(look.pale, x + r * 0.4, y + r * 0.46, r * 0.09);
}

function hole(pen: Pen, kit: Kit, [x, y]: Dot, r: number, ring?: string) {
  const { look } = kit;
  if (ring) pen.ball(ring, x, y, r + 0.026, r + 0.026, 0, 0.012);
  pen.disc(deep(look, kit.floor, 0.4), x, y, r + 0.008);
  pen.disc(lerpColor(look.night ? look.bg : look.ink, look.ink, 0.6), x + 0.006, y + 0.008, r);
  pen.arc(light(look, kit.floor, 0.4), 0.01, x, y, r + 0.006, 0.15 * Math.PI, 0.75 * Math.PI);
}

interface Scene {
  /** The place at step `i` of the way, counted from the start, or from the goal when negative */
  on: (i: number) => Dot;
  /** True when the way goes to the left there */
  left: (i: number) => boolean;
  side: (i: number) => Dot;
  /** Draw something at its depth */
  put: (y: number, draw: () => void) => void;
  roll: (at: Dot, r?: number, k?: number) => void;
}

/** What happens on a board, always in this order. The leading marble is at step 4 of the way. */
const SCENES: readonly ((pen: Pen, kit: Kit, scene: Scene) => void)[] = [
  (pen, kit, { on, left, put, roll }) => { // Run!
    roll(on(4), 0.092);
    for (const [i, step] of [6, 7, 9].entries()) {
      const [x, y] = on(step);
      put(y + 0.06, () => person(pen, kit, i, x, y + 0.07, i === 1 ? RUN : SCARED, { child: i === 1, extra: { mood: i === 1 ? 'laugh' : 'open' } }, left(step)));
    }
  },
  (pen, kit, { on, left, put, roll }) => { // Nothing gets past her
    roll(on(-4), 0.085);
    const [x, y] = on(-2);
    put(y + 0.07, () => person(pen, kit, 0, x, y + 0.08, { hip: [0, -0.4], neck: [0, -0.7], hands: [[-0.31, -0.84], [0.31, -0.84]], feet: [[-0.18, 0], [0.18, 0]], arms: [-1, 1], legs: [1, -1] }, { cut: 'trousers', beard: 0, style: 3, cloth: 4, size: 0.42, extra: { mood: 'calm', hat: HATS.cap(kit.any(1)), held: [(p) => p.ball(kit.any(0), 0, 0, 0.075, 0.085), (p) => p.ball(kit.any(0), 0, 0, 0.075, 0.085)] } }, left(-2)));
    const [a, b] = on(2);
    put(b + 0.07, () => person(pen, kit, 1, a, b + 0.08, { hands: [[-0.24, -1.04], [0.24, -1.04]], arms: [-1, 1] }, { child: true, extra: { mood: 'laugh' } }));
  },
  (pen, kit, { on, side, put, roll }) => { // It only wants to look
    const { look } = kit;
    const [x, y] = on(4);
    roll([x, y], 0.095);
    put(y + 0.01, () => { for (const s of [-1, 1]) { pen.ball(look.pale, x + s * 0.034, y - 0.02, 0.03, 0.034, 0, 0.008); pen.disc(look.ink, x + s * 0.034 + 0.01, y - 0.024, 0.014); } pen.arc(look.ink, 0.011, x, y + 0.02, 0.026, 0.3, 2.8); });
    const [a, b] = on(5);
    put(b + 0.05, () => {
      pen.disc(withAlpha(look.ink, 0.34), a + 0.04, b + 0.06, 0.08, 0.03);
      pen.limb(kit.tone(130, 0.42), [[a, b], [a + 0.01, b - 0.12]], [0.009, 0.009], 0.005);
      for (let i = 0; i < 6; i++) pen.ball(kit.tone(345, 0.6), a + 0.01 + Math.cos(i * 1.047) * 0.045, b - 0.15 + Math.sin(i * 1.047) * 0.045, 0.03, 0.03, 0, 0.007);
      pen.disc(kit.tone(45, 0.74), a + 0.01, b - 0.15, 0.028);
      pen.poly(kit.tone(15, 0.5), [[a - 0.05, b - 0.01], [a + 0.05, b - 0.01], [a + 0.035, b + 0.065], [a - 0.035, b + 0.065]], 0.009);
    });
    const [c, d] = side(1);
    put(d + 0.06, () => person(pen, kit, 0, c, d + 0.08, { hands: [[-0.13, -0.42], [0.24, -0.72]], face: 0.4, arms: [1, 1] }, { extra: { mood: 'smile' } }));
  },
  (pen, kit, { on, side, left, put }) => { // One of them is an egg
    const { look } = kit;
    const [x, y] = on(4);
    put(y + 0.05, () => {
      pen.disc(withAlpha(look.ink, 0.36), x + 0.04, y + 0.05, 0.085, 0.06);
      pen.at(x, y, 1, (p) => { const shell = lerpColor(look.pale, kit.tone(25, 0.7), 0.25); p.blob(shell, [[0, -0.115], [0.066, -0.04], [0.078, 0.036], [0, 0.092], [-0.078, 0.036], [-0.066, -0.04]], 0.01); for (const [a, b] of [[0.02, -0.05], [-0.03, 0.02], [0.03, 0.04]]) p.disc(deep(look, shell, 0.25), a, b, 0.008); p.disc(look.pale, -0.026, -0.044, 0.016, 0.022, 0.4); }, left(4) ? -0.8 : 0.8);
    });
    const [a, b] = on(2);
    put(b + 0.07, () => { // Its mother is behind it
      pen.disc(withAlpha(look.ink, 0.34), a + 0.03, b + 0.07, 0.1, 0.035);
      pen.at(a, b + 0.07, 0.62, (p) => {
        const red = kit.tone(8, 0.5);
        for (const s of [-0.04, 0.05]) p.line(kit.tone(44, 0.6), 0.02, [s, -0.12], [s + 0.02, 0], [s + 0.07, 0]);
        p.blob(look.pale, [[-0.24, -0.38], [-0.12, -0.27], [0.06, -0.3], [0.1, -0.46], [0.2, -0.46], [0.21, -0.24], [0.1, -0.1], [-0.1, -0.1], [-0.2, -0.2]], 0.018);
        p.blob(deep(look, look.pale, 0.16), [[-0.13, -0.24], [0.06, -0.24], [-0.02, -0.14]], 0.012);
        for (const [q, w] of [[0.1, -0.5], [0.15, -0.53], [0.2, -0.5]]) p.disc(red, q, w, 0.03);
        p.poly(kit.tone(44, 0.64), [[0.21, -0.44], [0.29, -0.4], [0.21, -0.37]], 0.012);
        p.disc(red, 0.2, -0.34, 0.022, 0.035);
        p.disc(look.ink, 0.165, -0.43, 0.014);
      }, 0, left(2), 0.018);
    });
    const [c, d] = side(1);
    put(d + 0.06, () => person(pen, kit, 0, c, d + 0.08, { hands: [[-0.12, -0.82], [0.12, -0.82]], arms: [1, -1] }, { child: true, extra: { mood: 'open' } }));
  },
  (pen, kit, { on, side, put, roll }) => { // At home in a dead end
    const { look } = kit;
    roll(on(5), 0.085);
    const [x, y] = side(0);
    put(y + 0.06, () => {
      pen.disc(withAlpha(look.ink, 0.34), x + 0.05, y + 0.07, 0.13, 0.045);
      const wall = lerpColor(look.pale, kit.any(1), 0.2);
      pen.box(wall, x - 0.095, y - 0.11, 0.19, 0.18, 0, 0.01);
      pen.poly(kit.any(0), [[x - 0.125, y - 0.1], [x, y - 0.24], [x + 0.125, y - 0.1]], 0.01);
      pen.box(kit.any(2), x - 0.065, y - 0.03, 0.055, 0.1, [0.02, 0.02, 0, 0], 0.008);
      pen.box(kit.tone(45, 0.78), x + 0.02, y - 0.055, 0.045, 0.045, 0, 0.008);
    });
    const [a, b] = side(1);
    put(b + 0.06, () => person(pen, kit, 0, a, b + 0.08, { hands: [[-0.13, -0.44], [0.25, -1.02]], arms: [1, 1] }, { extra: { mood: 'laugh' } }));
    const [c, d] = side(2);
    put(d + 0.05, () => { // Washing day
      for (const s of [-0.1, 0.1]) pen.line(kit.wood, 0.014, [c + s, d + 0.07], [c + s, d - 0.13]);
      pen.curve(look.ink, 0.007, [[c - 0.1, d - 0.12], [c, d - 0.1], [c + 0.1, d - 0.12]]);
      pen.box(kit.any(0), c - 0.075, d - 0.105, 0.055, 0.08, 0.004, 0.008);
      pen.poly(kit.any(2), [[c + 0.005, d - 0.105], [c + 0.07, d - 0.108], [c + 0.08, d - 0.02], [c + 0.045, d - 0.02], [c + 0.038, d - 0.065], [c + 0.03, d - 0.02], [c - 0.004, d - 0.02]], 0.008);
    });
  },
  (pen, kit, { on, left, put, roll }) => { // A walk before supper
    const [x, y] = on(4);
    const [a, b] = on(5);
    roll([x, y], 0.082);
    put(y + 0.02, () => { pen.arc(kit.any(0), 0.018, x, y, 0.083, -0.6, 2.2); pen.curve(kit.look.ink, 0.01, [[x, y - 0.05], between([x, y], [a, b - 0.1], 0.5), [a, b - 0.12]]); });
    put(b + 0.07, () => person(pen, kit, 0, a, b + 0.08, { ...RUN, hands: [[-0.2, -0.58], [0.2, -0.56]], feet: [[-0.14, -0.02], [0.13, 0]] }, { cut: 'coat', extra: { mood: 'smile', hat: HATS.straw(kit.tone(45, 0.74), kit.any(1)) } }, left(5)));
    const [c, d] = on(8);
    put(d + 0.05, () => snail(pen, kit, c, d + 0.07, left(8)));
  },
  (pen, kit, { on, side, put, roll }) => { // Nothing has bitten so far
    const { look } = kit;
    roll(on(4), 0.085);
    const [x, y] = side(0);
    put(y - 0.02, () => hole(pen, kit, [x + 0.02, y + 0.03], 0.075));
    put(y + 0.02, () => {
      person(pen, kit, 0, x - 0.13, y - 0.0, { hip: [0, -0.2], neck: [0, -0.5], face: 0.6, hands: [[0.12, -0.36], [0.22, -0.4]], feet: [[0.2, -0.02], [0.28, 0.02]], arms: [-1, -1], legs: [-1, -1] }, { cut: 'trousers', beard: 2, extra: { mood: 'calm', hat: HATS.straw(kit.tone(45, 0.72), kit.any(0)) } });
      pen.curve(kit.wood, 0.013, [[x - 0.07, y - 0.13], [x + 0.02, y - 0.24], [x + 0.07, y - 0.25]]);
      pen.line(look.ink, 0.006, [x + 0.07, y - 0.25], [x + 0.04, y + 0.03]);
    });
    const [a, b] = side(1);
    put(b + 0.05, () => cat(pen, kit, a, b + 0.06));
  },
  (pen, kit, { on, left, put, roll }) => { // Back up, all together
    const [x, y] = on(5);
    roll([x, y], 0.1);
    for (const [i, step] of [6, 7].entries()) {
      const [a, b] = between(on(step), [x, y], 0.28);
      put(b + 0.07, () => person(pen, kit, i, a, b + 0.08, { hip: [-0.06, -0.42], neck: [0.13, -0.66], face: 0.8, hands: [[0.34, -0.7], [0.4, -0.56]], feet: [[-0.3, 0], [0.03, 0]], arms: [1, 1], legs: [-1, -1] }, { cut: 'trousers', extra: { mood: 'sour' } }, !left(step)));
    }
    const [c, d] = on(2);
    put(d + 0.06, () => person(pen, kit, 2, c, d + 0.08, { hands: [[-0.26, -0.98], [0.26, -0.98]], arms: [-1, 1] }, { child: true, extra: { mood: 'open' } }));
  },
  (pen, kit, { on, side, put, roll }) => { // From here one can see the end
    const { look } = kit;
    roll(on(4), 0.085);
    const [x, y] = side(0);
    put(y + 0.06, () => {
      for (const s of [-0.05, 0.05]) pen.line(kit.wood, 0.016, [x + s, y + 0.08], [x + s * 0.8, y - 0.14]);
      for (const h of [0.04, -0.02, -0.08]) pen.line(kit.wood, 0.013, [x - 0.048, y + h], [x + 0.048, y + h]);
      person(pen, kit, 0, x, y - 0.09, { face: 0.5, hands: [[-0.2, -0.58], [0.17, -0.89]], arms: [1, 1] }, { size: 0.34, extra: { mood: 'open', held: [null, (p) => { p.box(kit.any(1), -0.03, -0.035, 0.24, 0.07, 0.01); p.flat(look.pale, 0.16, -0.035, 0.04, 0.07); }] } });
    });
    const [a, b] = side(1);
    put(b + 0.06, () => person(pen, kit, 1, a, b + 0.08, { hip: [0, -0.2], neck: [0, -0.5], hands: [[-0.16, -0.24], [0.2, -0.36]], feet: [[-0.2, 0], [0.2, 0]], arms: [1, -1], legs: [1, -1] }, { child: true, cut: 'trousers', extra: { mood: 'smile', held: [null, (p) => p.ball(kit.any(0), 0.03, -0.02, 0.07)] } }));
  },
];

function snail(pen: Pen, kit: Kit, x: number, y: number, mirror: boolean) {
  const { look } = kit;
  pen.disc(withAlpha(look.ink, 0.34), x + 0.03, y, 0.1, 0.03);
  pen.at(x, y, 1, (p) => {
    const skin = lerpColor(kit.wood, look.pale, 0.4);
    p.limb(skin, [[-0.1, -0.01], [0.04, -0.015], [0.09, -0.08]], [0.012, 0.026, 0.024], 0.01);
    for (const s of [0.08, 0.115]) { p.line(skin, 0.01, [0.09, -0.09], [s, -0.145]); p.disc(look.ink, s, -0.15, 0.009); }
    p.ball(kit.any(1), -0.01, -0.075, 0.066, 0.062, 0, 0.01);
    p.arc(look.pale, 0.013, -0.01, -0.075, 0.034, 0, 4.8);
    p.line(look.pale, 0.02, [0.065, -0.05], [0.1, -0.06]);
  }, 0, mirror);
}

function cat(pen: Pen, kit: Kit, x: number, y: number) {
  const { look } = kit;
  const fur = lerpColor(kit.tone(30, 0.55), look.pale, look.single ? 0.35 : 0.12);
  pen.disc(withAlpha(look.ink, 0.34), x + 0.02, y, 0.11, 0.035);
  pen.blob(fur, [[-0.09, 0], [-0.09, -0.06], [0, -0.09], [0.09, -0.05], [0.09, 0.0]].map(([a, b]): Dot => [x + a, y + b]), 0.01);
  pen.poly(fur, [[x + 0.035, y - 0.07], [x + 0.045, y - 0.115], [x + 0.07, y - 0.085]], 0.009);
  pen.poly(fur, [[x + 0.085, y - 0.08], [x + 0.115, y - 0.11], [x + 0.115, y - 0.055]], 0.009);
  pen.ball(fur, x + 0.076, y - 0.045, 0.046, 0.04, 0, 0.01);
  for (const s of [0.06, 0.094]) pen.arc(look.ink, 0.007, x + s, y - 0.05, 0.009, 0.1, 3);
  pen.limb(fur, [[x - 0.07, y - 0.005], [x - 0.02, y + 0.018], [x + 0.05, y + 0.008]], [0.015, 0.015, 0.01], 0.009);
}

const FRAME = 0.095;
const LIFT = 0.13;
/** How far down the left and the right hand hold it, so that the hands of neighbours do not meet */
const GRIP = [-0.02, 0.24];

function board(pen: Pen, kit: Kit, own: readonly number[], density: number, count: number, story: number, sleeve: string, skin: string) {
  const { look } = kit;
  const maze = mazeOf(own, density);
  const [w, h] = [WIDE + FRAME * 2, HIGH + FRAME * 2];
  const paint = kit.any(0);
  const turn = (own[100] - 0.5) * 0.2;
  const shear = (own[101] - 0.5) * 0.14;
  const plane = (p: Pen, dy: number, draw: () => void) => {
    const { ctx } = p;
    ctx.save();
    ctx.translate(0, dy);
    ctx.transform(Math.cos(turn), Math.sin(turn), -Math.sin(turn) + shear, Math.cos(turn) * 0.95, 0, 0);
    draw();
    ctx.restore();
  };
  plane(pen, 0, () => pen.flat(withAlpha(look.ink, 0.36), -w / 2 + 0.06 + own[102] * 0.05, -h / 2 + 0.2, w + 0.02, h + 0.05, 0.08));

  // Two large hands hold the frame
  for (const s of [-1, 1]) plane(pen, 0, () => {
    const [x, y] = [(s * w) / 2, GRIP[s < 0 ? 0 : 1]];
    pen.limb(sleeve, [[x + s * 0.14, 1.3], [x + s * 0.135, y + 0.42]], [0.112, 0.1]);
    pen.limb(light(look, sleeve, 0.45), [[x + s * 0.135, y + 0.42], [x + s * 0.133, y + 0.37]], [0.112, 0.112]);
    pen.limb(skin, [[x + s * 0.13, y + 0.31], [x + s * 0.115, y + 0.12], [x + s * 0.03, y - 0.02]], [0.07, 0.092, 0.085]);
    for (let i = 0; i < 3; i++) pen.limb(skin, [[x + s * (0.15 - i * 0.012), y + 0.06 - i * 0.055], [x + s * 0.09, y - 0.04 - i * 0.07], [x - s * 0.05, y - 0.07 - i * 0.075]], [0.045, 0.042, 0.04]);
  });
  // Real thickness
  for (const dy of [LIFT, LIFT * 0.5]) plane(pen, dy, () => pen.box(deep(look, kit.wood, 0.42), -w / 2, -h / 2, w, h, 0.07));
  plane(pen, 0, () => {
    pen.box(kit.wood, -w / 2, -h / 2, w, h, 0.07);
    for (let i = 0; i < 5; i++) pen.line(deep(look, kit.wood, 0.2), 0.009, [-w / 2 + 0.1 + own[i] * 0.4, -h / 2 + 0.025 + i * 0.011], [w / 2 - 0.1 - own[i + 5] * 0.5, -h / 2 + 0.025 + i * 0.011]);
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { pen.ball(kit.steel, x * (w / 2 - 0.045), y * (h / 2 - 0.045), 0.02, 0.02, 0, 0.007); }
    pen.box(kit.floor, -WIDE / 2, -HIGH / 2, WIDE, HIGH, 0.02);
    pen.clip((c) => c.rect(-WIDE / 2, -HIGH / 2, WIDE, HIGH), () => {
      for (let i = 0; i < 4; i++) pen.line(deep(look, kit.floor, 0.12), 0.008, [-WIDE / 2, (i / 4 - 0.5 + 0.12) * HIGH], [WIDE / 2, (i / 4 - 0.5 + 0.12) * HIGH]);
      // The frame throws its shade on the board
      pen.flat(withAlpha(look.ink, 0.26), -WIDE / 2, -HIGH / 2, WIDE, 0.045);
      pen.flat(withAlpha(look.ink, 0.26), -WIDE / 2, -HIGH / 2, 0.035, HIGH);
      const { way, aside } = maze;
      const at = (i: number): number => way[Math.max(0, Math.min(way.length - 1, i < 0 ? way.length + i : i))];
      // The trace of the marble so far
      pen.stroke(withAlpha(look.pale, 0.8), 0.03, (c) => { for (let i = 0; i <= Math.min(4, way.length - 2); i++) c.lineTo(...spot(way[i])); });
      for (const cell of aside.slice(3, 6)) hole(pen, kit, spot(cell), 0.07);
      hole(pen, kit, spot(at(-1)), 0.082, kit.tone(45, 0.72));
    });
    {
      const { way, aside } = maze;
      const at = (i: number): number => way[Math.max(0, Math.min(way.length - 1, i < 0 ? way.length + i : i))];
      const things: { y: number; draw: () => void }[] = [];
      const top = distinct(kit.floor, [paint, kit.any(1), look.ink], 80);
      for (const [a, b] of maze.walls) things.push({ y: b[1], draw: () => {
        const [flat, tall] = [a[1] === b[1], 0.05];
        const [x0, y0] = [a[0] - 0.018, a[1] - 0.018 - tall * 0.6];
        const [bw, bh] = flat ? [b[0] - a[0] + 0.036, 0.036] : [0.036, b[1] - a[1] + 0.036];
        pen.flat(withAlpha(look.ink, 0.26), x0 + 0.03, y0 + tall + 0.012, bw + 0.012, bh + 0.02);
        pen.box(deep(look, top, 0.42), x0, y0 + 0.01, bw, bh + tall, 0.008, 0.009);
        pen.flat(light(look, top, 0.12), x0, y0, bw, bh, 0.008);
      } });
      const put = (y: number, draw: () => void) => { things.push({ y, draw }); };
      const roll = ([x, y]: Dot, r = 0.08, k = 1) => put(y + 0.04, () => marble(pen, kit, x, y, r, k, own[90 + k] * 3));
      const scene: Scene = { on: (i) => spot(at(i)), left: (i) => spot(at(i + (i === -1 ? 0 : 1)))[0] < spot(at(i))[0], side: (i) => spot(aside[i % Math.max(1, aside.length)] ?? 0), put, roll };
      SCENES[story](pen, kit, scene);
      // Others wait at the start or have their own plans
      const free = [way[0], ...aside.slice(6), way[1]];
      for (let i = 1; i < count; i++) roll(spot(free[(i - 1) % free.length]), 0.07 + own[95 + i] * 0.012, i + 1);
      things.sort((a, b) => a.y - b.y);
      for (const thing of things) thing.draw();
    }
    for (const s of [-1, 1]) {
      const [x, y] = [(s * w) / 2, GRIP[s < 0 ? 0 : 1]];
      pen.limb(skin, [[x + s * 0.09, y + 0.16], [x + s * 0.02, y + 0.09], [x - s * 0.065, y + 0.05]], [0.055, 0.046, 0.037]);
      pen.ball(light(look, skin, 0.4), x - s * 0.07, y + 0.047, 0.024, 0.018, s * 0.5, 0.006);
    }
  });
}

// scheme-mode: semantic — bg tints the table, foregrounds paint walls, marbles and sleeves
export const tiltBoardMarbles: PatternGenerator = {
  name: 'tilt-board-marbles',
  displayName: 'Tilt Board Marbles',
  description:
    'Large hands tilt wooden boards, and glass marbles roll the long way round between low walls. Small people live in the mazes: they run ahead, guard a hole and hang out the washing. One marble stopped to look, and one of them is an egg.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boardSize = getParam(options, paramDefs, 'boardSize');
    const walls = getParam(options, paramDefs, 'walls');
    const marbles = Math.round(getParam(options, paramDefs, 'marbles'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.325, 100) * boardSize;
    const [slideX, slideY, firstStory, clothHue] = rolls(forkRand(rand), 4);
    const boardAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0125);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const level = (color: string) => Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)));
    const strong = colors.map((color) => toned(look, color, Math.max(night ? 0.5 : 0.42, Math.min(0.7, level(color)))));
    const wood = single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 28, 0.58), near(look, 20, 0.46), 0.4);
    const cloth = single ? lerpColor(ink, look.brights[0], night ? 0.3 : 0.75) : lerpColor(near(look, [170, 350, 215][Math.floor(clothHue * 3)], night ? 0.28 : 0.6), bg, night ? 0.2 : 0.12);

    // A tablecloth with broad stripes
    pen.flat(cloth, -halfX, -halfY, halfX * 2, halfY * 2);
    const stripe = 0.46;
    for (let i = Math.floor(-halfX / stripe) - 2; i * stripe < halfX + stripe; i++) if (wrap(i, 2)) pen.flat(lerpColor(cloth, night ? ink : pale, 0.24), (i + slideX * 2) * stripe, -halfY, stripe, halfY * 2);

    const [stepX, stepY] = [2.26, 1.52];
    for (let row = Math.floor(-halfY / stepY) - 2; (row + slideY) * stepY < halfY + 1; row++) for (let col = Math.floor(-halfX / stepX) - 2; col * stepX < halfX + stepX * 2; col++) {
      const own = rolls(boardAt(col, row), 104);
      const x = (col + slideX + wrap(row, 2) * 0.5) * stepX + (own[99] - 0.5) * 0.1;
      const y = (row + slideY) * stepY;
      if (Math.abs(x) > halfX + 1.5) continue;
      const turn = col + row * 2;
      const floor = single ? toned(look, look.brights[0], night ? 0.5 : 0.84) : lerpColor(toned(look, strong[wrap(turn + 2, strong.length)], night ? 0.36 : 0.86), near(look, 38, night ? 0.42 : 0.84), 0.55);
      const kit: Kit = {
        look, wood, floor,
        steel: lerpColor(ink, pale, 0.7),
        any: (k) => strong[wrap(k + turn, strong.length)],
        tone: (h, l) => near(look, h, l),
        wears: [0, 1, 2].map((k) => wearOf(look, wearAt(col, row, k), floor, [...strong, pale])),
      };
      const skin = distinct(cloth, [look.skins[wrap(col * 2 + row * 3, look.skins.length)], ...look.skins], 40);
      const sleeve = distinct(cloth, [strong[wrap(turn + 1, strong.length)], ...strong, pale], 75);
      const story = wrap(col * 2 + row * 5 + Math.floor(firstStory * SCENES.length), SCENES.length);
      pen.at(x, y, 1, (p) => board(p, kit, own, walls, marbles, story, sleeve, skin));
    }
    ctx.restore();
  },
};
