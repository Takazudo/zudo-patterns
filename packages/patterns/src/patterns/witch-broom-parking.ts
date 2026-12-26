import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'broomSize', label: 'Broom Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'racks', label: 'Full Racks', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'witches', label: 'Witches', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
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

interface Kit {
  look: Look;
  back: string;
  wood: string;
  twig: string;
  gold: string;
  steel: string;
  lamp: string;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  wears: Wear[];
  /** The witches of this place are here */
  company: boolean;
}

/** A pointed hat for a head of radius one */
const POINTED = (color: string, band: string, bend: number, kind = 0) => (pen: Pen) => {
  const cone = (c: Ctx) => {
    c.moveTo(-0.92, -0.62);
    c.bezierCurveTo(-0.62, -1.3, -0.5 + bend * 0.2, -1.9, bend * 0.5, -2.3);
    c.quadraticCurveTo(bend * 0.9, -2.8, bend * 1.7, -2.62);
    c.quadraticCurveTo(bend * 1.0, -2.3, 0.44 + bend * 0.3, -1.9);
    c.bezierCurveTo(0.62, -1.4, 0.76, -1.1, 0.92, -0.62);
    c.closePath();
  };
  pen.ball(deep(pen.look, color, 0.16), 0, -0.6, 1.85, 0.36);
  pen.form(color, cone);
  pen.clip(cone, () => {
    if (kind === 1) for (const y of [-1.3, -1.7, -2.1, -2.5]) pen.line(band, 0.13, [-1.2, y + 0.12], [1.8, y - 0.16]);
    if (kind === 2) for (const [x, y] of [[-0.4, -1.15], [0.3, -1.3], [-0.05, -1.62], [0.2, -2.0], [bend * 0.6, -2.4]]) pen.disc(band, x, y, 0.11);
    if (kind === 3) for (const [x, y] of [[-0.3, -1.25], [0.28, -1.6], [bend * 0.3, -2.1]]) pen.at(x, y, 0.22, (p) => p.poly(band, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.45 : 1, (i / 10) * TAU - 1.57)), 0));
  });
  pen.limb(band, [[-0.88, -0.74], [0, -0.6], [0.88, -0.74]], [0.13, 0.13, 0.13]);
};

interface Broom {
  long?: number;
  /** Shape of the bundle: 0 round, 1 slim, 2 wide, 3 flat, 4 wild */
  kind?: number;
  handle?: string;
  band?: string;
  twig?: string;
  thick?: number;
}

/** Where the bundle ends and the handle begins */
const NECK = [0.32, 0.4, 0.3, 0.22, 0.34];

/** A broom that stands on its twigs at the origin */
function broom(pen: Pen, kit: Kit, { long = 1, kind = 0, handle = kit.wood, band = kit.any(0), twig = kit.twig, thick = 1 }: Broom) {
  const { look } = pen;
  const neck = NECK[kind];
  pen.limb(handle, [[0, -neck + 0.06], [0.004, -(neck + long) / 2], [0, -long]], [0.021 * thick, 0.018 * thick, 0.02 * thick]);
  pen.line(light(look, handle, 0.4), 0.007, [-0.006, -neck - 0.05], [-0.004, -long + 0.05]);
  const w = [0.075, 0.05, 0.1, 0.085, 0.085][kind];
  const shape: Dot[] = kind === 3
    ? [[-w, 0], [-w * 0.98, -0.12], [-0.03, -neck], [0.03, -neck], [w * 0.98, -0.12], [w, 0]]
    : [[-w * 0.72, 0], [-w, -0.12], [-w * 0.7, -neck * 0.66], [-0.022, -neck], [0.022, -neck], [w * 0.7, -neck * 0.66], [w, -0.12], [w * 0.72, 0], [w * 0.24, 0.012], [-w * 0.24, 0.008]];
  if (kind === 4) for (const [x, y] of [[-0.1, -0.02], [-0.12, -0.09], [0.11, -0.05], [0.12, -0.13], [0.06, 0.02], [-0.05, 0.025]]) pen.line(deep(look, twig, 0.2), 0.012, [x * 0.4, -0.2], [x, y]);
  if (kind === 3) pen.poly(twig, shape);
  else pen.blob(twig, shape);
  for (const k of [-0.66, -0.33, 0, 0.33, 0.66]) pen.curve(deep(look, twig, k ? 0.36 : 0.22), 0.009, [[k * 0.02, -neck + 0.06], [k * w * 0.9, -neck * 0.5], [k * w * 0.9, -0.02]]);
  for (const y of [neck - 0.035, neck - 0.075]) pen.box(band, -0.032 - (neck - y) * 0.12, -y - 0.014, 0.064 + (neck - y) * 0.24, 0.026, 0.008, 0.009);
}

const star = (pen: Pen, color: string, x: number, y: number, r: number) => pen.at(x, y, r, (p) => p.poly(color, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.45 : 1, (i / 10) * TAU - 1.57)), 0));

function leaf(pen: Pen, x: number, y: number, size: number, turn: number, color: string) {
  pen.at(x, y, size, (p) => {
    p.poly(color, [[0, -1], [0.3, -0.5], [0.9, -0.55], [0.6, 0], [0.75, 0.5], [0.2, 0.4], [0, 0.6], [-0.2, 0.4], [-0.75, 0.5], [-0.6, 0], [-0.9, -0.55], [-0.3, -0.5]], 0.14);
    p.line(deep(p.look, color, 0.35), 0.12, [0, -0.5], [0, 1.1]);
  }, turn);
}

const grown = (wear: Wear, change: Partial<Wear> = {}): Wear => ({ ...wear, child: false, beard: 0, cut: 'dress', ...change });

function witch(pen: Pen, kit: Kit, wear: Wear, x: number, size: number, pose: Partial<Pose>, extra: Extras = {}, hat: readonly [number, number, number] = [0, 0.5, 0], cape = true) {
  const cloth = kit.any(hat[0]);
  const hem = kit.any(hat[0] + 1);
  pen.disc(withAlpha(kit.look.ink, 0.18), x + 0.02, 0.012, 0.15 * size, 0.028);
  pen.at(x, 0, size, (p) => drawPerson(p, wear, posed(pose), {
    hat: POINTED(cloth, distinct(cloth, [hem, kit.gold, kit.look.pale], 80), hat[1], hat[2]),
    ...(cape ? { cape: (q: Pen) => {
      const back = (c: Ctx) => {
        c.moveTo(-0.07, 0.01);
        c.bezierCurveTo(-0.16, 0.12, -0.2, 0.4, -0.25, 0.68);
        c.quadraticCurveTo(-0.12, 0.62, -0.04, 0.69);
        c.quadraticCurveTo(0.08, 0.62, 0.23, 0.67);
        c.bezierCurveTo(0.19, 0.4, 0.16, 0.12, 0.07, 0.01);
        c.closePath();
      };
      q.form(cloth, back);
      const mark = distinct(cloth, [hem, kit.gold, kit.look.pale], 80);
      q.clip(back, () => {
        for (let j = 0; j < 6; j++) for (let i = -2; i < 3; i++) {
          const [px, py] = [i * 0.12 + (j % 2) * 0.06, 0.1 + j * 0.11];
          if (hat[2] === 3) star(q, mark, px, py, 0.026);
          else if (hat[2] === 1) q.line(mark, 0.014, [px - 0.05, py + 0.03], [px, py - 0.03], [px + 0.05, py + 0.03]);
          else q.disc(mark, px, py, 0.016);
        }
      });
    } } : {}),
    ...extra,
  }), 0, false, 0.0145 / size);
}

const lantern = (pen: Pen, kit: Kit, x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
  for (const r of [0.22, 0.15]) p.disc(withAlpha(kit.lamp, 0.2), 0, 0.09, r);
  p.arc(kit.look.ink, 0.012, 0, 0.005, 0.03, Math.PI, TAU);
  p.box(kit.lamp, -0.045, 0.03, 0.09, 0.11, 0.012);
  p.poly(kit.steel, [[-0.06, 0.035], [0, -0.005], [0.06, 0.035]]);
  p.box(kit.steel, -0.055, 0.135, 0.11, 0.022, 0.006);
  p.line(kit.look.ink, 0.01, [0, 0.035], [0, 0.135]);
});

function cat(pen: Pen, kit: Kit, fur: string, hat?: (pen: Pen) => void) {
  const line = distinct(fur, [kit.look.ink, kit.look.pale], 90);
  for (const side of [-1, 1]) pen.poly(fur, [[side * 0.12, -0.75], [side * 0.82, -1.4], [side * 0.98, -0.3]]);
  pen.ball(fur, 0, 0, 1.08, 0.94);
  for (const side of [-1, 1]) {
    pen.ball(kit.tone(60, 0.8), side * 0.42, -0.1, 0.23, 0.2, 0, 0.05);
    pen.disc(kit.look.ink, side * 0.42, -0.1, 0.07, 0.17);
    for (const dy of [0.24, 0.42]) pen.line(line, 0.05, [side * 0.6, dy], [side * 1.3, dy - 0.06]);
  }
  pen.disc(kit.tone(350, 0.6), 0, 0.24, 0.12, 0.08);
  pen.curve(line, 0.09, [[-0.24, 0.46], [-0.1, 0.54], [0, 0.38], [0.1, 0.54], [0.24, 0.46]]);
  hat?.(pen);
}

type Item = { wide: number; draw: (pen: Pen, kit: Kit) => void };

/** Between two runs of common brooms stands something that is not common, always in this order. */
const ITEMS: readonly Item[] = [
  { // It must be here somewhere
    wide: 0.62,
    draw: (pen, kit) => {
      if (!kit.company) return lantern(pen, kit, 0, -0.24, 1.3);
      witch(pen, kit, grown(kit.wears[0], { specs: true }), -0.07, 0.98, { face: 0.6, nod: 0.1, hands: [[-0.17, -0.55], [0.25, -0.62]], arms: [1, -1], feet: [[-0.07, 0], [0.08, 0]] }, {
        mood: 'open',
        held: [(p) => {
          p.at(-0.02, 0.02, 1, (q) => {
            q.box(kit.look.pale, -0.08, -0.12, 0.15, 0.2, 0.008);
            for (let i = 0; i < 4; i++) {
              q.disc(i === 3 ? kit.tone(6, 0.5) : kit.look.ink, -0.05, -0.085 + i * 0.043, 0.011);
              q.line(kit.look.ink, 0.01, [-0.025, -0.085 + i * 0.043], [0.045, -0.085 + i * 0.043]);
            }
          }, -0.2);
        }, (p) => lantern(p, kit, 0.02, 0.02, 0.95)],
      }, [0, 0.6, 2]);
    },
  },
  { // First broom, with small wheels
    wide: 0.42,
    draw: (pen, kit) => {
      pen.at(0, -0.03, 1, (p) => {
        broom(p, kit, { long: 0.62, kind: 0, handle: kit.any(1), band: kit.gold, twig: kit.twig });
        p.line(kit.steel, 0.022, [-0.13, -0.03], [0.13, -0.03]);
        for (const side of [-1, 1]) {
          p.ball(kit.look.ink, side * 0.145, 0.0, 0.05);
          p.ball(kit.any(2), side * 0.145, 0.0, 0.024, 0.024, 0, 0.008);
          for (const [i, y] of [0.02, 0.07, 0.12].entries()) p.curve(kit.any(i), 0.014, [[side * 0.05, -0.53], [side * 0.1, -0.52 + y * 0.6], [side * (0.13 - i * 0.02), -0.48 + y]]);
        }
        p.line(kit.any(2), 0.03, [-0.06, -0.53], [0.06, -0.53]);
        p.ball(kit.gold, 0.0, -0.45, 0.036, 0.032);
      }, 0.08);
    },
  },
  { // Travels like at home
    wide: 1.12,
    draw: (pen, kit) => {
      const { look, wood, gold } = kit;
      for (const x of [-0.42, 0.34]) for (const s of [-1, 1]) pen.line(deep(look, wood, 0.2), 0.034, [x, -0.3], [x + s * 0.09, 0]);
      pen.at(0.52, -0.31, 1, (p) => broom(p, kit, { long: 1.06, kind: 2, band: kit.any(3) }), -Math.PI / 2);
      const cloth = kit.any(1);
      pen.box(deep(look, cloth, 0.16), -0.32, -0.72, 0.62, 0.36, [0.09, 0.09, 0, 0]);
      for (let i = 0; i < 4; i++) for (const y of [-0.64, -0.55]) pen.disc(gold, -0.22 + i * 0.14, y, 0.012);
      pen.box(cloth, -0.3, -0.48, 0.58, 0.14, 0.04);
      for (const side of [-1, 1]) pen.box(cloth, side < 0 ? -0.39 : 0.27, -0.58, 0.1, 0.25, 0.045);
      pen.at(-0.52, -0.33, 1, (p) => { // Reading lamp
        p.line(gold, 0.018, [0, 0], [0, -0.42]);
        p.disc(withAlpha(kit.lamp, 0.26), 0, -0.42, 0.2);
        p.poly(kit.lamp, [[-0.05, -0.52], [0.05, -0.52], [0.09, -0.4], [-0.09, -0.4]]);
      });
      if (!kit.company) {
        pen.at(-0.02, -0.52, 0.09, (p) => cat(p, kit, look.ink), 0, false, 0.13);
        return;
      }
      pen.at(-0.02, -0.46, 0.84, (p) => drawPerson(p, { ...grown(kit.wears[0]), cut: 'trousers' }, posed({ hip: [0, 0], neck: [-0.07, -0.29], face: 0.5, nod: 0.12, hands: [[0.09, -0.16], [0.15, -0.19]], feet: [[0.28, 0.02], [0.32, -0.03]], legs: [-1, -1], arms: [1, -1] }), {
        mood: 'closed',
        hat: POINTED(kit.any(3), gold, 0.9, 3),
        held: [null, (q) => { q.ball(look.pale, 0.0, -0.03, 0.035, 0.032); q.curve(withAlpha(look.ink, 0.35), 0.01, [[0, -0.08], [-0.015, -0.11], [0.01, -0.14]]); }],
      }), 0, false, 0.017);
    },
  },
  { // Do not touch
    wide: 0.62,
    draw: (pen, kit) => {
      const { look, steel } = kit;
      const fur = kit.twig;
      pen.at(-0.05, 0, 1, (p) => {
        p.limb(kit.wood, [[0.02, -0.38], [0.1, -0.7], [0.03, -1.0]], [0.022, 0.02, 0.02]);
        for (const [x, y] of [[-0.18, -0.2], [-0.16, -0.32], [0.2, -0.26], [0.17, -0.12], [-0.12, 0.0], [0.12, 0.01]]) p.line(deep(look, fur, 0.2), 0.016, [x * 0.5, -0.2], [x, y]);
        p.blob(fur, [[-0.13, 0], [-0.16, -0.16], [-0.1, -0.33], [0.02, -0.42], [0.12, -0.32], [0.16, -0.14], [0.13, 0]]);
        for (const side of [-1, 1]) {
          p.ball(kit.tone(52, 0.84), side * 0.055, -0.27, 0.036, 0.032, 0, 0.01);
          p.disc(look.ink, side * 0.05, -0.265, 0.013);
          p.line(look.ink, 0.02, [side * 0.02, -0.29], [side * 0.1, -0.32]);
        }
        p.blob(look.ink, [[-0.11, -0.17], [0, -0.2], [0.11, -0.17], [0.09, -0.06], [0, -0.03], [-0.09, -0.06]], 0);
        for (let i = 0; i < 5; i++) {
          p.facet(look.pale, [-0.095 + i * 0.04, -0.18], [-0.063 + i * 0.04, -0.18], [-0.079 + i * 0.04, -0.125]);
          p.facet(look.pale, [-0.085 + i * 0.036, -0.05], [-0.055 + i * 0.036, -0.05], [-0.07 + i * 0.036, -0.1]);
        }
        p.box(kit.tone(6, 0.5), -0.075, -0.4, 0.17, 0.045, 0.02);
      }, 0.05);
      pen.box(steel, 0.21, -0.3, 0.04, 0.32, 0.01);
      for (let i = 0; i < 5; i++) pen.stroke(deep(look, steel, 0.25), 0.012, (c) => c.ellipse(0.06 + i * 0.038, -0.36 + Math.sin(i * 0.8) * 0.04 + i * 0.012, 0.022, 0.014, i % 2 ? 0.5 : -0.4, 0, TAU));
    },
  },
  { // The office
    wide: 1.24,
    draw: (pen, kit) => {
      const { look, wood, gold } = kit;
      const paint = kit.any(2);
      pen.box(deep(look, paint, 0.12), -0.44, -0.86, 0.6, 0.86, 0.01);
      pen.box(lerpColor(kit.lamp, look.pale, 0.2), -0.38, -0.78, 0.48, 0.38, 0.01);
      const fur = lerpColor(look.ink, look.pale, 0.08);
      pen.blob(fur, [[-0.28, -0.4], [-0.25, -0.54], [-0.14, -0.6], [-0.03, -0.54], [0, -0.4]]);
      pen.at(-0.14, -0.62, 0.115, (p) => cat(p, kit, fur, (h) => {
        h.box(kit.any(0), -0.7, -1.42, 1.4, 0.62, 0.2);
        h.poly(gold, [[-0.9, -0.86], [0.9, -0.86], [0.66, -0.66], [-0.66, -0.66]], 0.1);
      }), 0, false, 0.12);
      pen.limb(fur, [[-0.02, -0.5], [0.08, -0.5], [0.16, -0.44]], [0.03, 0.028, 0.03]);
      pen.box(wood, -0.48, -0.42, 0.7, 0.05, 0.01);
      for (let i = 0; i < 6; i++) pen.box(i % 2 ? paint : light(look, paint, 0.5), -0.42 + i * 0.093, -0.36, 0.093, 0.35, 0, 0.009);
      for (let i = 0; i < 7; i++) pen.form(i % 2 ? look.pale : kit.any(0), (c) => {
        const x = -0.52 + i * 0.11;
        c.moveTo(x + 0.03 * (i - 3) * -0.4, -1.02);
        c.lineTo(x + 0.11 + 0.03 * (i - 2) * -0.4, -1.02);
        c.lineTo(x + 0.11, -0.86);
        c.arc(x + 0.055, -0.86, 0.055, 0, Math.PI);
        c.closePath();
      });
      pen.ball(kit.steel, -0.34, -0.45, 0.034, 0.03);
      pen.curve(kit.tone(46, 0.8), 0.036, [[0.17, -0.45], [0.23, -0.38], [0.2, -0.26], [0.26, -0.16]]);
      for (const y of [-0.38, -0.28]) pen.line(look.ink, 0.008, [0.2, y], [0.24, y]);
      if (kit.company) witch(pen, kit, grown(kit.wears[1], { wide: 1.4 }), 0.42, 0.92, { face: -0.6, hands: [[-0.17, -0.5], [0.15, -0.5]], arms: [1, -1] }, { mood: 'sour', held: [null, (p) => { p.box(kit.any(3), -0.02, 0, 0.13, 0.12, 0.03); p.arc(look.ink, 0.012, 0.045, 0, 0.034, Math.PI, TAU); }] }, [4, -0.6, 1]);
    },
  },
  { // Goes to the market
    wide: 0.44,
    draw: (pen, kit) => {
      const { look, tone } = kit;
      pen.at(0, 0, 1, (p) => {
        broom(p, kit, { long: 1.0, kind: 0, band: kit.any(1) });
        const straw = lerpColor(kit.wood, look.pale, 0.45);
        for (const [x, y, c, r] of [[-0.09, -0.72, tone(28, 0.6), 0.07], [0.03, -0.75, tone(120, 0.46), 0.05], [0.1, -0.71, tone(340, 0.5), 0.045]] as const) p.ball(c, x, y, r, r * 0.9);
        p.line(tone(120, 0.4), 0.018, [-0.09, -0.78], [-0.08, -0.82]);
        for (const k of [-0.13, -0.05]) p.curve(deep(look, tone(28, 0.6), 0.25), 0.009, [[-0.09, -0.785], [k, -0.73], [-0.09, -0.67]]);
        p.poly(straw, [[-0.17, -0.71], [0.17, -0.71], [0.13, -0.52], [-0.13, -0.52]]);
        for (const y of [-0.665, -0.615, -0.565]) p.line(deep(look, straw, 0.3), 0.01, [-0.15, y], [0.15, y]);
        for (let i = 0; i < 7; i++) p.line(deep(look, straw, 0.3), 0.01, [-0.13 + i * 0.043, -0.7], [-0.11 + i * 0.036, -0.53]);
      }, 0.05);
    },
  },
  { // Two hold on to the same one
    wide: 1.16,
    draw: (pen, kit) => {
      if (kit.company) {
        witch(pen, kit, grown(kit.wears[0], { wide: 0.95 }), -0.36, 1.08, { hip: [0.03, -0.46], neck: [-0.07, -0.76], face: 0.8, hands: [[0.19, -0.62], [0.24, -0.56]], arms: [-1, -1], feet: [[-0.03, 0], [0.18, 0]], legs: [0, -1] }, { mood: 'sour' }, [1, -0.7, 0], false);
        witch(pen, kit, grown(kit.wears[1], { wide: 1.5, cut: 'coat' }), 0.4, 0.82, { hip: [-0.03, -0.46], neck: [0.08, -0.75], face: -0.8, hands: [[-0.26, -0.7], [-0.2, -0.62]], arms: [1, 1], feet: [[-0.19, 0], [0.03, 0]], legs: [1, 0] }, { mood: 'sour' }, [3, 0.8, 1], false);
        for (const [x, y] of [[-0.12, -1.06], [0.0, -1.12], [0.12, -1.06]]) pen.line(kit.look.ink, 0.014, [x, y], [x * 1.35, y - 0.05]);
      }
      pen.at(0.02, -0.03, 1, (p) => broom(p, kit, { long: 0.98, kind: 1, handle: kit.any(5), band: kit.gold }), 0.1);
      if (kit.company) for (const [x, y, k] of [[-0.14, -0.66, 0], [-0.1, -0.6, 0], [0.17, -0.58, 1], [0.22, -0.5, 1]]) if (x > -0.12 && x < 0.19) pen.ball(kit.wears[k].skin, x + (k ? -0.06 : 0.13), y, 0.032);
    },
  },
  { // Fast, says the owner
    wide: 0.5,
    draw: (pen, kit) => {
      const { look, steel, tone } = kit;
      pen.at(0, 0, 1, (p) => {
        for (const side of [-1, 1]) p.limb(steel, [[side * 0.05, -0.5], [side * 0.1, -0.3], [side * 0.12, -0.04]], [0.018, 0.026, 0.034]);
        broom(p, kit, { long: 1.02, kind: 1, handle: tone(6, 0.5), band: steel, thick: 1.5, twig: deep(look, kit.twig, 0.3) });
        for (const side of [-1, 1]) p.facet(tone(46, 0.76), [side * 0.004, -0.42], [side * 0.026, -0.56], [side * 0.006, -0.5], [side * 0.02, -0.68], [0, -0.58]);
        p.poly(kit.any(2), [[-0.17, -0.43], [0.17, -0.43], [0.15, -0.36], [-0.15, -0.36]]);
        for (const side of [-1, 1]) {
          p.ball(steel, side * 0.075, -0.92, 0.055);
          p.ball(kit.lamp, side * 0.075, -0.92, 0.036, 0.036, 0, 0.008);
        }
        p.box(look.ink, -0.06, -0.8, 0.12, 0.05, 0.02, 0);
      }, -0.05);
    },
  },
  { // Somebody loves this one
    wide: 0.44,
    draw: (pen, kit) => {
      const { look } = kit;
      const wool = kit.any(3);
      pen.at(0, 0, 1, (p) => {
        broom(p, kit, { long: 1.0, kind: 0 });
        const sock = (c: Ctx) => {
          c.moveTo(-0.12, 0.0);
          c.bezierCurveTo(-0.14, -0.2, -0.09, -0.34, -0.045, -0.48);
          c.lineTo(-0.04, -0.8);
          c.lineTo(0.04, -0.8);
          c.lineTo(0.045, -0.48);
          c.bezierCurveTo(0.09, -0.34, 0.14, -0.2, 0.12, 0.0);
          c.closePath();
        };
        p.form(wool, sock);
        p.clip(sock, () => {
          for (let j = 0; j < 9; j++) p.line(j % 3 ? light(look, wool, 0.6) : kit.any(4), 0.022, ...Array.from({ length: 13 }, (_, i): Dot => [-0.18 + i * 0.03, -0.05 - j * 0.085 + (i % 2) * 0.026]));
        });
        p.box(kit.any(4), -0.055, -0.86, 0.11, 0.07, 0.02);
        p.ball(kit.any(4), 0, -1.02, 0.055);
        for (const side of [-1, 1]) p.ball(light(look, wool, 0.5), side * 0.15, -0.36 + side * 0.02, 0.03);
        p.curve(light(look, wool, 0.5), 0.012, [[-0.15, -0.34], [0, -0.44], [0.15, -0.34]]);
      }, -0.06);
    },
  },
  { // Never again with the frog at the front
    wide: 0.5,
    draw: (pen, kit) => {
      const { look, tone } = kit;
      pen.line(ink(kit), 0.05, [0, -0.3], [0.03, -0.45], [-0.1, -0.55], [0.1, -0.68], [-0.04, -0.8], [0.05, -0.98]);
      pen.line(kit.wood, 0.034, [0, -0.3], [0.03, -0.45], [-0.1, -0.55], [0.1, -0.68], [-0.04, -0.8], [0.05, -0.98]);
      pen.at(0, 0, 1, (p) => broom(p, kit, { long: 0.34, kind: 4, band: kit.any(1) }));
      for (const [x, y, t] of [[0.1, -0.68, 0.4], [-0.1, -0.55, -0.7]]) pen.at(x, y, 1, (p) => {
        p.box(look.pale, -0.07, -0.026, 0.14, 0.052, 0.024);
        for (const k of [-0.01, 0.012]) for (const m of [-0.01, 0.01]) p.disc(tone(350, 0.6), k, m, 0.005);
      }, t);
      const green = tone(110, 0.5);
      pen.at(0.17, 0.0, 1, (p) => { // He says nothing
        p.ball(green, 0, -0.05, 0.085, 0.056);
        for (const side of [-1, 1]) {
          p.ball(green, side * 0.075, -0.015, 0.036, 0.018);
          p.ball(green, side * 0.04, -0.105, 0.028);
          p.disc(look.ink, side * 0.04, -0.108, 0.012);
        }
        p.curve(look.ink, 0.01, [[-0.05, -0.05], [0, -0.035], [0.05, -0.05]]);
      });
    },
  },
  { // This was not a parking place
    wide: 0.98,
    draw: (pen, kit) => {
      const { look, tone, steel } = kit;
      const yellow = tone(48, 0.76);
      pen.at(0.18, 0, 1, (p) => broom(p, kit, { long: 1.0, kind: 2, handle: kit.any(4), band: kit.any(2) }), 0.04);
      pen.at(0.18, -0.16, 1, (p) => {
        p.box(yellow, -0.17, -0.08, 0.34, 0.16, 0.03);
        for (let i = 0; i < 4; i++) p.facet(look.ink, [-0.15 + i * 0.085, 0.07], [-0.12 + i * 0.085, 0.07], [-0.07 + i * 0.085, -0.07], [-0.1 + i * 0.085, -0.07]);
        p.arc(look.ink, 0.05, 0.1, -0.09, 0.05, Math.PI, TAU);
        p.arc(steel, 0.028, 0.1, -0.09, 0.05, Math.PI, TAU);
        p.box(kit.gold, 0.03, -0.1, 0.14, 0.12, 0.02);
        p.disc(look.ink, 0.1, -0.05, 0.018);
        p.line(look.ink, 0.014, [0.1, -0.05], [0.1, -0.01]);
      });
      pen.at(0.2, -0.78, 1, (p) => { // The bill
        p.box(look.pale, -0.05, 0, 0.1, 0.15, 0.006);
        for (const y of [0.04, 0.07, 0.1]) p.line(look.ink, 0.008, [-0.03, y], [0.03, y]);
      }, 0.14);
      if (kit.company) witch(pen, kit, grown(kit.wears[0], { cut: 'coat' }), -0.24, 1.0, { neck: [-0.02, -0.77], face: 0.6, hands: [[-0.27, -0.94], [0.26, -0.9]], arms: [-1, 1], feet: [[-0.09, 0], [0.08, 0]], nod: -0.06 }, { mood: 'open' }, [5, -0.5, 3]);
    },
  },
  { // It also does the stairs
    wide: 0.56,
    draw: (pen, kit) => {
      const { look, steel } = kit;
      const shell = kit.any(1);
      pen.curve(look.ink, 0.056, [[-0.1, -0.12], [-0.24, -0.34], [-0.16, -0.62], [0.02, -0.9]]);
      pen.curve(steel, 0.034, [[-0.1, -0.12], [-0.24, -0.34], [-0.16, -0.62], [0.02, -0.9]]);
      for (let i = 0; i < 12; i++) {
        const t = i / 12;
        pen.disc(deep(look, steel, 0.35), mix(-0.15, -0.05, t) - Math.sin(t * 3.1) * 0.09, -0.18 - t * 0.66, 0.008, 0.018);
      }
      pen.limb(steel, [[0.02, -0.9], [0.14, -0.5], [0.2, -0.06]], [0.022, 0.022, 0.022]);
      pen.poly(shell, [[0.12, -0.05], [0.28, -0.05], [0.31, 0], [0.09, 0]]);
      pen.blob(shell, [[-0.2, -0.03], [-0.2, -0.14], [-0.08, -0.22], [0.06, -0.16], [0.08, -0.03]]);
      pen.line(light(look, shell, 0.6), 0.02, [-0.16, -0.12], [0.04, -0.12]);
      for (const x of [-0.13, 0.02]) pen.ball(look.ink, x, -0.02, 0.036);
      pen.at(-0.05, -0.2, 0.07, (p) => POINTED(kit.any(3), kit.gold, 0.7, 2)(p), 0, false, 0.15);
    },
  },
  { // Grandmother holds, he pushes off
    wide: 0.96,
    draw: (pen, kit) => {
      if (!kit.company) return lantern(pen, kit, 0.1, -0.24, 1.3);
      const small = asChild(kit.look, kit.wears[1], { cut: 'trousers' });
      witch(pen, kit, grown(kit.wears[0], { style: 1, hair: lerpColor(kit.look.pale, kit.look.ink, 0.2) }), -0.24, 0.96, { hip: [-0.02, -0.46], neck: [0.05, -0.76], face: 0.8, nod: 0.14, hands: [[0.1, -0.44], [0.26, -0.5]], arms: [1, -1], feet: [[-0.1, 0], [0.08, 0]] }, { mood: 'laugh' }, [2, -0.6, 2]);
      pen.at(0.26, -0.3, 1, (p) => {
        p.at(-0.24, 0.05, 1, (q) => broom(q, { ...kit, wood: kit.any(4) }, { long: 0.62, kind: 0, band: kit.gold }), Math.PI / 2 - 0.1);
        p.at(0.0, 0.03, 0.72, (q) => drawPerson(q, small, posed({ hip: [0, -0.02], neck: [0.06, -0.32], face: 0.9, hands: [[0.2, -0.13], [0.26, -0.12]], feet: [[-0.13, 0.28], [0.12, 0.3]], legs: [-1, -1], arms: [-1, -1] }), { mood: 'open', hat: POINTED(kit.any(1), kit.gold, -0.8, 3) }), 0, false, 0.02);
      });
    },
  },
  { // Do not wake it
    wide: 0.46,
    draw: (pen, kit) => {
      const { look } = kit;
      pen.at(0, 0, 1, (p) => {
        broom(p, kit, { long: 0.94, kind: 0, handle: kit.any(6), band: kit.any(0) });
        p.at(0, -0.93, 1, (q) => {
          const cap = kit.any(2);
          q.form(cap, (c) => { c.moveTo(-0.06, 0.05); c.bezierCurveTo(-0.07, -0.1, 0.04, -0.14, 0.13, -0.05); c.quadraticCurveTo(0.17, 0.02, 0.15, 0.09); c.quadraticCurveTo(0.11, 0.0, 0.06, 0.05); c.closePath(); });
          for (const [x, y] of [[-0.01, -0.02], [0.05, -0.05]]) q.disc(light(look, cap, 0.6), x, y, 0.012);
          q.limb(look.pale, [[-0.07, 0.055], [0.07, 0.055]], [0.022, 0.022]);
          q.ball(look.pale, 0.15, 0.1, 0.028);
        });
        for (const side of [-1, 1]) p.arc(look.ink, 0.012, side * 0.035, -0.2, 0.018, 0.1 * Math.PI, 0.9 * Math.PI);
        p.disc(look.ink, 0, -0.13, 0.014, 0.018);
        p.poly(kit.any(1), [[-0.12, -0.08], [0.12, -0.08], [0.14, 0.02], [-0.14, 0.02]]);
        for (let i = 0; i < 4; i++) p.disc(look.pale, -0.08 + i * 0.054, -0.035, 0.014);
      }, 0.07);
      for (const [i, r] of [0.018, 0.027, 0.038].entries()) pen.arc(distinct(kit.back, [look.ink, look.pale], 90), 0.011, -0.12 - i * 0.06, -1.0 - i * 0.1, r, 0, TAU);
    },
  },
  { // Has stood here for so long
    wide: 0.6,
    draw: (pen, kit) => {
      const { look, tone } = kit;
      const green = tone(125, 0.46);
      for (const [x, y] of [[-0.12, 0.03], [0.13, 0.03], [0.04, 0.045]]) pen.limb(kit.wood, [[0, -0.05], [x * 0.7, -0.01], [x, y]], [0.024, 0.018, 0.006]);
      pen.at(0, 0, 1, (p) => {
        broom(p, kit, { long: 0.92, kind: 0, band: kit.any(0) });
        for (const [x, y, t] of [[0.12, -0.56, 0.8], [-0.13, -0.66, -0.8], [0.13, -0.8, 0.7], [-0.09, -0.9, -0.5], [0.05, -0.98, 0.3]]) {
          p.limb(kit.wood, [[0, y + 0.06], [x, y]], [0.012, 0.006]);
          p.at(x, y, 1, (q) => {
            for (const a of [-0.7, 0.1, 0.9]) q.at(0, 0, 1, (r) => r.blob(green, [[0, 0.02], [0.03, -0.04], [0, -0.1], [-0.03, -0.04]], 0.01), a);
            for (let i = 0; i < 5; i++) q.disc(tone(340, 0.66), ...polar(0.022, i * 1.256), 0.017);
            q.disc(kit.gold, 0, 0, 0.011);
          }, t);
        }
        // Tenants
        p.blob(deep(look, kit.twig, 0.25), [[-0.12, -0.22], [0, -0.26], [0.12, -0.22], [0.08, -0.14], [-0.08, -0.14]]);
        p.ball(kit.any(3), 0.0, -0.27, 0.05, 0.042);
        p.ball(kit.any(3), -0.045, -0.315, 0.03);
        p.facet(tone(36, 0.62), [-0.07, -0.325], [-0.105, -0.31], [-0.07, -0.3]);
        p.disc(look.ink, -0.053, -0.322, 0.007);
      });
    },
  },
  { // A flask of tea on the small bench
    wide: 1.1,
    draw: (pen, kit) => {
      const { look, wood, steel } = kit;
      for (const x of [-0.42, 0.42]) pen.box(deep(look, wood, 0.2), x - 0.03, -0.27, 0.06, 0.27, 0.008);
      if (kit.company) for (const [k, x, f] of [[0, -0.24, 0.6], [1, 0.24, -0.6]]) {
        const wear = { ...grown(kit.wears[k]), cut: 'trousers' as const, wide: k ? 1.4 : 1 };
        pen.at(x, -0.3, 0.94, (p) => drawPerson(p, wear, posed({ hip: [0, 0], neck: [f * 0.03, -0.31], face: f, hands: [[-0.1 + f * 0.1, -0.16], [0.1 + f * 0.12, -0.18]], feet: [[f * 0.12, 0.31], [f * 0.2, 0.31]], legs: [-Math.sign(f), -Math.sign(f)], arms: [1, -1] }), {
          mood: k ? 'laugh' : 'open',
          hat: POINTED(kit.any(k * 2 + 1), kit.gold, k ? 0.7 : -0.7, k ? 1 : 3),
          held: k ? [(q) => q.ball(look.pale, 0, -0.03, 0.036, 0.034), null] : [null, (q) => q.ball(look.pale, 0, -0.03, 0.036, 0.034)],
        }), 0, false, 0.0155);
      }
      pen.box(wood, -0.5, -0.31, 1.0, 0.055, 0.012);
      pen.box(kit.any(5), -0.04, -0.48, 0.08, 0.17, 0.02);
      pen.box(steel, -0.032, -0.53, 0.064, 0.055, 0.012);
    },
  },
  { // Only the feet of the mechanic can be seen
    wide: 1.14,
    draw: (pen, kit) => {
      const { look, steel, tone } = kit;
      if (kit.company) {
        for (const [i, dy] of [-0.03, 0.0].entries()) pen.limb(kit.any(2), [[-0.1, -0.06 + dy], [0.12, -0.07 + dy], [0.34 + i * 0.03, -0.05 + dy]], [0.05, 0.045, 0.04]);
        for (const x of [0.38, 0.45]) pen.blob(look.ink, [[x - 0.03, 0.01], [x - 0.03, -0.12], [x + 0.03, -0.13], [x + 0.045, 0.01]]);
      }
      for (const x of [-0.42, 0.24]) for (const s of [-1, 1]) pen.line(steel, 0.028, [x, -0.22], [x + s * 0.08, 0]);
      pen.at(-0.52, -0.23, 1, (p) => broom(p, kit, { long: 1.0, kind: 2, handle: kit.any(0), band: kit.any(4) }), Math.PI / 2);
      pen.at(0.02, -0.215, 0.1, (p) => POINTED(kit.any(5), kit.gold, 0.7, 3)(p), 0, false, 0.14);
      pen.at(-0.28, 0.0, 1, (p) => {
        p.box(tone(6, 0.5), -0.11, -0.12, 0.22, 0.12, 0.012);
        p.arc(look.ink, 0.016, 0, -0.12, 0.04, Math.PI, TAU);
        p.line(steel, 0.022, [0.06, -0.12], [0.1, -0.2]);
      });
    },
  },
  { // Rides in front, sees everything
    wide: 0.86,
    draw: (pen, kit) => {
      const { look, steel, wood } = kit;
      pen.at(0.16, 0, 1, (p) => broom(p, kit, { long: 1.04, kind: 0, band: kit.any(5) }), 0.05);
      pen.line(steel, 0.026, [-0.1, -0.2], [0.16, -0.24]);
      const fur = lerpColor(wood, look.pale, 0.4);
      pen.limb(fur, [[-0.14, -0.24], [-0.14, -0.42]], [0.075, 0.06]);
      pen.at(-0.15, -0.5, 0.115, (h) => {
        for (const side of [-1, 1]) h.blob(deep(look, fur, 0.4), [[side * 0.7, -0.6], [side * 1.24, -0.3], [side * 1.2, 0.6], [side * 0.86, 0.3]]);
        h.ball(fur, 0, 0, 1, 0.98);
        h.ball(look.pale, 0, 0.42, 0.46, 0.38, 0, 0);
        h.disc(look.ink, 0, 0.24, 0.17, 0.12);
        h.curve(look.ink, 0.08, [[-0.22, 0.52], [-0.08, 0.58], [0, 0.44], [0.08, 0.58], [0.22, 0.52]]);
        h.line(kit.any(1), 0.2, [-1, -0.3], [1, -0.3]);
        for (const side of [-1, 1]) h.ball(kit.tone(200, 0.74), side * 0.42, -0.2, 0.36, 0.32, 0, 0.1);
        h.form(kit.any(1), (c) => { c.moveTo(-0.95, -0.5); c.bezierCurveTo(-0.9, -1.3, 0.9, -1.3, 0.95, -0.5); c.quadraticCurveTo(0, -0.75, -0.95, -0.5); });
      }, 0, false, 0.12);
      pen.blob(kit.any(3), [[-0.38, -0.3], [-0.06, -0.31], [0.05, -0.22], [0.0, -0.06], [-0.24, -0.04], [-0.38, -0.14]]);
      pen.line(light(look, kit.any(3), 0.6), 0.02, [-0.36, -0.2], [0.02, -0.2]);
      pen.ball(look.ink, -0.17, -0.02, 0.06);
      pen.ball(steel, -0.17, -0.02, 0.028, 0.028, 0, 0.008);
    },
  },
];
const ink = (kit: Kit) => kit.look.ink;
const RUNS = [7, 5, 8, 6, 5, 7];
const PLACE = 0.118;

/** Whoever is in the air above the racks. Flies to the right. */
const FLIERS: readonly ((pen: Pen, kit: Kit) => void)[] = [
  (pen, kit) => { // Much too late
    const { look } = kit;
    pen.at(-0.5, 0.05, 1, (p) => broom(p, kit, { long: 1.12, kind: 4, band: kit.any(1) }), Math.PI / 2 - 0.14);
    const cloth = kit.any(3);
    pen.at(-0.02, 0.0, 0.8, (p) => {
      p.blob(cloth, [[0.1, -0.28], [-0.12, -0.24], [-0.34, -0.3], [-0.6, -0.2], [-0.5, -0.14], [-0.62, -0.06], [-0.36, -0.06], [-0.08, -0.06]]);
      for (const [x, y] of [[-0.2, -0.2], [-0.36, -0.18], [-0.46, -0.24], [-0.3, -0.1]]) star(p, kit.gold, x, y, 0.028);
      drawPerson(p, { ...grown(kit.wears[2], { style: 2 }), cut: 'trousers' }, posed({ hip: [-0.06, -0.03], neck: [0.16, -0.27], face: 0.9, nod: -0.16, hands: [[0.32, -0.04], [0.38, -0.07]], feet: [[-0.26, 0.2], [-0.32, 0.12]], legs: [1, 1], arms: [-1, -1] }), { mood: 'open' });
    }, 0, false, 0.018);
    pen.at(-0.42, -0.32, 0.085, (p) => POINTED(kit.any(1), kit.gold, 0.6, 1)(p), -0.7, false, 0.15);
    for (const y of [-0.12, 0.02, 0.14]) pen.line(withAlpha(look.pale, 0.8), 0.016, [-0.78 - y * 0.6, y], [-1.02 - y * 0.6, y + 0.03]);
  },
  (pen, kit) => { // It has left without its owner
    pen.at(-0.4, 0.06, 1, (p) => broom(p, kit, { long: 0.96, kind: 0, handle: kit.any(5), band: kit.gold }), Math.PI / 2 - 0.1);
    pen.at(0.1, -0.05, 0.085, (p) => cat(p, kit, lerpColor(kit.look.pale, kit.wood, 0.3)), 0, false, 0.13);
    const fur = lerpColor(kit.look.pale, kit.wood, 0.3);
    pen.limb(fur, [[-0.12, -0.03], [-0.22, -0.06], [-0.26, -0.16]], [0.024, 0.02, 0.014]);
    pen.blob(fur, [[-0.14, 0.03], [-0.13, -0.06], [0.0, -0.08], [0.05, 0.02]]);
    pen.at(0.1, -0.05, 0.085, (p) => cat(p, kit, fur), 0, false, 0.13);
  },
  (pen, kit) => { // Three of a kind
    const skin = lerpColor(ink(kit), kit.tone(270, 0.3), 0.4);
    for (const [x, y, s] of [[-0.3, 0.02, 1], [0.05, -0.1, 0.8], [0.32, 0.06, 0.9]]) pen.at(x, y, s, (p) => {
      for (const side of [-1, 1]) p.poly(skin, [[side * 0.03, -0.02], [side * 0.1, -0.08], [side * 0.22, -0.06], [side * 0.17, 0.0], [side * 0.15, 0.05], [side * 0.1, 0.02], [side * 0.06, 0.06], [side * 0.03, 0.03]]);
      p.ball(skin, 0, 0, 0.045, 0.05);
      for (const side of [-1, 1]) {
        p.facet(skin, [side * 0.01, -0.04], [side * 0.036, -0.085], [side * 0.04, -0.02]);
        p.disc(kit.lamp, side * 0.016, -0.01, 0.009);
      }
    });
  },
  (pen, kit) => { // Two sisters with one licence
    pen.at(-0.52, 0.05, 1, (p) => broom(p, kit, { long: 1.12, kind: 0, handle: kit.any(2), band: kit.gold }), Math.PI / 2 - 0.05);
    for (const [k, x, up] of [[1, -0.2, -0.12], [0, 0.14, 0.12]]) pen.at(x, -0.03, 0.72, (p) => drawPerson(p, asChild(kit.look, kit.wears[k], { cut: 'trousers', style: k ? 3 : 9 }), posed({ hip: [0, -0.02], neck: [0.05, -0.32], face: 0.9, hands: k ? [[-0.12, -0.56], [0.26, -0.24]] : [[0.18, -0.1], [0.24, -0.08]], feet: [[-0.1, 0.28], [0.12, 0.27 + up * 0.1]], legs: [-1, -1], arms: [-1, -1] }), { mood: k ? 'laugh' : 'closed', hat: POINTED(kit.any(k * 2 + 4), kit.gold, k ? -0.8 : -0.5, k + 1) }), 0, false, 0.02);
  },
  (pen, kit) => { // Post for the cat
    const { look, tone } = kit;
    const plume = lerpColor(kit.wood, look.pale, 0.3);
    for (const side of [-1, 1]) pen.blob(plume, [[side * 0.05, -0.06], [side * 0.2, -0.2], [side * 0.4, -0.16], [side * 0.36, -0.08], [side * 0.28, -0.04], [side * 0.22, 0.04], [side * 0.06, 0.06]]);
    for (const side of [-1, 1]) for (const k of [0, 1, 2]) pen.curve(deep(look, plume, 0.3), 0.011, [[side * (0.12 + k * 0.08), -0.12], [side * (0.14 + k * 0.08), -0.06], [side * (0.12 + k * 0.08), -0.01]]);
    pen.ball(plume, 0, 0, 0.1, 0.13);
    for (let i = 0; i < 6; i++) pen.arc(deep(look, plume, 0.3), 0.01, -0.035 + (i % 3) * 0.035, 0.02 + Math.floor(i / 3) * 0.05, 0.016, 0, Math.PI);
    for (const side of [-1, 1]) {
      pen.ball(look.pale, side * 0.04, -0.07, 0.042, 0.042, 0, 0.01);
      pen.disc(look.ink, side * 0.036, -0.07, 0.018);
      pen.facet(plume, [side * 0.03, -0.12], [side * 0.1, -0.17], [side * 0.08, -0.08]);
    }
    pen.poly(tone(36, 0.62), [[-0.014, -0.055], [0.014, -0.055], [0, -0.02]], 0.008);
    pen.line(look.ink, 0.01, [0, 0.12], [0, 0.2]);
    pen.box(lerpColor(kit.wood, look.pale, 0.55), -0.07, 0.19, 0.14, 0.1, 0.01);
    pen.line(tone(6, 0.5), 0.016, [0, 0.19], [0, 0.29]);
    pen.line(tone(6, 0.5), 0.016, [-0.07, 0.235], [0.07, 0.235]);
  },
];

// scheme-mode: semantic — bg for the evening air, foregrounds for cloaks, brooms and leaves
export const witchBroomParking: PatternGenerator = {
  name: 'witch-broom-parking',
  displayName: 'Witch Broom Parking',
  description:
    'Hundreds of brooms lean in the racks on a windy autumn evening: one with small wheels, one with a sofa, one that bites and one that has begun to flower. Witches look for theirs, a cat sells tickets, and somebody arrives much too late.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const broomSize = getParam(options, paramDefs, 'broomSize');
    const full = getParam(options, paramDefs, 'racks');
    const witches = getParam(options, paramDefs, 'witches');

    const look = lookOf(bg, fgColors);
    const { ink: dark, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36 * broomSize, 96);
    const [slideX, slideY] = rolls(forkRand(rand), 2);
    const rowAt = forkPlaces(rand);
    const itemAt = forkPlaces(rand);
    const broomAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0135);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const strong = colors.map((color) => toned(look, color, night ? 0.54 : 0.46));
    const wood = single ? lerpColor(dark, pale, 0.44) : lerpColor(near(look, 28, 0.46), near(look, 20, 0.4), 0.4);
    const airs = [270, 25, 200, 340].map((hue) => (single ? lerpColor(bg, look.brights[0], 0.12) : lerpColor(bg, near(look, hue, night ? 0.4 : 0.8), night ? 0.34 : 0.44)));
    const lamp = single ? pale : near(look, 46, 0.84);
    const autumn = single ? strong : [near(look, 12, 0.52), near(look, 32, 0.6), near(look, 46, 0.7), near(look, 80, 0.5)];

    const total = ITEMS.reduce((sum, item, k) => sum + item.wide + RUNS[k % RUNS.length] * PLACE, 0);
    const down = 1.86;
    for (let row = Math.floor(-halfY / down) - 2; (row + slideY - 1) * down < halfY + 0.2; row++) {
      const base = (row + slideY) * down;
      if (base < -halfY - 0.3) continue;
      const [shift, hue, moonAt, lean] = rolls(rowAt(row, 0), 4);
      const back = airs[wrap(row + Math.floor(slideX * 4), airs.length)];
      const kitOf = (start: number, company: boolean, wears: Wear[]): Kit => ({
        look,
        back,
        wood: distinct(back, [wood, light(look, wood, 0.4)], 60),
        twig: single ? lerpColor(dark, pale, 0.56) : lerpColor(near(look, 38, 0.6), near(look, 28, 0.5), 0.4),
        gold: single ? lerpColor(dark, pale, 0.72) : near(look, 45, 0.7),
        steel: lerpColor(pale, dark, 0.34),
        lamp,
        any: (k) => distinct(back, [strong[wrap(k + start, strong.length)], strong[wrap(k + start + 1, strong.length)], dark, pale], 72),
        tone: (h, level) => near(look, h, level),
        wears,
        company,
      });
      pen.at(0, base, 1, (p) => {
        // Air, moon, crooked roofs
        p.flat(back, left, -down + 0.14, wide, down);
        const moon = (moonAt - 0.5) * 5.4;
        for (let i = Math.floor((left - moon) / 5.4) - 1; i * 5.4 + moon < -left + 1; i++) {
          p.disc(lerpColor(back, lamp, 0.36), i * 5.4 + moon, -1.16, 0.5);
          p.disc(lerpColor(back, lamp, 0.8), i * 5.4 + moon, -1.16, 0.4);
          for (const [x, y, r] of [[-0.14, -0.1, 0.07], [0.1, 0.06, 0.1], [0.12, -0.2, 0.05]]) p.disc(lerpColor(back, lamp, 0.62), i * 5.4 + moon + x, -1.16 + y, r);
        }
        const far = lerpColor(back, night ? pale : dark, night ? 0.1 : 0.15);
        for (let i = Math.floor(left / 0.5) - 1; i * 0.5 < -left + 0.5; i++) {
          const [h, w, bend, lit] = rolls(rowAt(row, i, 1), 4);
          const [x, y] = [(i + shift) * 0.5, -0.86 - h * 0.34];
          p.flat(far, x, y, 0.3 + w * 0.2, 1);
          p.facet(far, [x - 0.02, y + 0.01], [x + 0.02 + bend * 0.26, y - 0.24 - w * 0.16], [x + 0.32 + w * 0.2, y + 0.01]);
          p.flat(far, x + 0.2, y - 0.2, 0.05, 0.2);
          if (lit > 0.4) p.flat(lerpColor(far, lamp, 0.8), x + 0.12, y + 0.1, 0.07, 0.1, [0.03, 0.03, 0, 0]);
        }
        // Lamps on a string
        for (let i = Math.floor(left / 1.3) - 1; i * 1.3 < -left + 1.3; i++) {
          const x = (i + lean) * 1.3;
          p.curve(dark, 0.011, [[x, -1.64], [x + 0.65, -1.5], [x + 1.3, -1.64]]);
          for (const [k, t] of [0.12, 0.37, 0.63, 0.88].entries()) {
            const [lx, ly] = [x + t * 1.3, -1.64 + 0.14 * (1 - (2 * t - 1) ** 2)];
            p.disc(withAlpha(lamp, 0.26), lx, ly + 0.07, 0.11);
            if ((k + i) % 2) p.ball(autumn[wrap(k + i, autumn.length)], lx, ly + 0.065, 0.055, 0.046);
            else p.box(lamp, lx - 0.036, ly + 0.012, 0.072, 0.095, 0.02);
            p.box(dark, lx - 0.02, ly, 0.04, 0.02, 0.004, 0);
          }
        }
        // Ground with leaves
        const earth = lerpColor(back, wood, night ? 0.3 : 0.42);
        p.flat(earth, left, -0.1, wide, 0.26);
        p.line(deep(look, earth, 0.3), 0.012, [left, -0.1], [-left, -0.1]);
        for (let i = Math.floor(left / 0.2) - 1; i * 0.2 < -left + 0.2; i++) for (const j of [0, 1]) p.box(lerpColor(earth, j ? pale : dark, 0.1), (i + (j ? 0.5 : 0) + shift) * 0.2, -0.09 + j * 0.115, 0.185, 0.1, 0.03, 0);
        p.flat(deep(look, earth, 0.5), left, 0.125, wide, 0.04);

        // Racks: runs of common brooms and the special ones between them
        const from = shift * total + row * total * 0.38;
        for (let n = Math.floor((left - from) / total); n * total + from < -left + 1; n++) {
          let x = n * total + from;
          for (const [k, item] of ITEMS.entries()) {
            const run = RUNS[k % RUNS.length];
            const start = x;
            x += run * PLACE;
            const middle = x + item.wide / 2;
            x += item.wide;
            if (x + 0.6 < left || start - 0.6 > -left) continue;
            const [hold, tint] = rolls(itemAt(row, n, k), 2);
            const tilt = (k % 2 ? 0.1 : -0.1) + (tint - 0.5) * 0.06;
            const plain = kitOf(Math.floor(tint * 40), true, []);
            for (let i = 0; i < run; i++) {
              const own = rolls(broomAt(row, n, k * 10 + i), 6);
              if (own[0] >= full) continue;
              const long = 0.92 + own[1] * 0.2;
              p.at(start + (i + 0.5) * PLACE, 0.0 - own[2] * 0.03, 1, (q) => broom(q, plain, { long, kind: Math.floor(own[3] * 5), handle: own[4] < 0.42 ? plain.wood : plain.any(Math.floor(own[4] * 20)), band: plain.any(Math.floor(own[5] * 9)), thick: 0.9 + own[2] * 0.4, twig: own[5] < 0.3 ? deep(look, plain.twig, 0.22) : own[5] > 0.75 ? light(look, plain.twig, 0.24) : plain.twig }), tilt + (own[1] - 0.5) * 0.06);
            }
            // The rail holds them
            const rail = light(look, plain.wood, 0.22);
            p.box(rail, start - 0.03, -0.62, run * PLACE + 0.06, 0.055, 0.012);
            for (let i = 0; i < run; i++) p.disc(plain.any(i), start + (i + 0.5) * PLACE, -0.592, 0.015);
            for (const end of [start - 0.02, start + run * PLACE + 0.02]) {
              p.box(rail, end - 0.028, -0.72, 0.056, 0.76, 0.01);
              p.ball(plain.gold, end, -0.74, 0.036);
            }
            const kit = kitOf(Math.floor(tint * 40) + k, hold < witches, [0, 1].map((w) => wearOf(look, wearAt(row, n, k * 3 + w), back, strong)));
            p.disc(withAlpha(dark, 0.14), middle, 0.02, item.wide * 0.42, 0.03);
            p.at(middle, 0.02, 1, (q) => item.draw(q, kit));
          }
        }
        // In the air
        for (let i = Math.floor(left / 2.3) - 1; i * 2.3 < -left + 2; i++) {
          const own = rolls(rowAt(row, i, 2), 4);
          const kind = wrap(i * 2 + row * 3 + Math.floor(slideX * 5), FLIERS.length);
          if (own[0] >= witches + 0.1) continue;
          const kit = kitOf(Math.floor(own[1] * 40), true, [0, 1, 2].map((w) => wearOf(look, wearAt(row, i, 900 + w), back, strong)));
          p.at((i + 0.5 + (own[2] - 0.5) * 0.3) * 2.3, -1.3 + own[3] * 0.06, kind ? 0.9 : 0.94, (q) => FLIERS[kind](q, kit), kind === 2 ? 0 : -0.04, false, 0.0145);
        }
        for (let i = Math.floor(left / 0.3) - 1; i * 0.3 < -left + 0.3; i++) {
          const own = rolls(rowAt(row, i, 3), 5);
          leaf(p, (i + own[0]) * 0.3, own[4] < 0.55 ? 0.02 + own[1] * 0.09 : -0.2 - own[1] * 1.2, 0.03 + own[2] * 0.016, own[3] * TAU, autumn[Math.floor(own[2] * autumn.length)]);
        }
      });
    }
    ctx.restore();
  },
};
