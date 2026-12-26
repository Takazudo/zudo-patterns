import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'breeze', label: 'Breeze', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'rooftops', label: 'People on the Roofs', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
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

// ── The town leans back: x goes right, depth goes up and to the right, height goes straight up. ─────────

const [SLIP, SINK] = [0.38, 0.56];
/** The place of a point on a flat roof */
const spot = (u: number, v: number): Dot => [u + v * SLIP, -v * SINK];

function onFloor(pen: Pen, draw: (pen: Pen) => void) {
  pen.ctx.save();
  pen.ctx.transform(1, 0, SLIP, -SINK, 0, 0);
  draw(pen);
  pen.ctx.restore();
}

/** The wall on the right hand; there x is the depth */
function onSide(pen: Pen, x: number, draw: (pen: Pen) => void) {
  pen.ctx.save();
  pen.ctx.transform(SLIP, -SINK, 0, 1, x, 0);
  draw(pen);
  pen.ctx.restore();
}

interface Kit {
  look: Look;
  wall: string;
  plaster: string;
  gloom: string;
  lamp: string;
  floor: string;
  wood: string;
  /** Strong colours, one after the other, that differ from the roof */
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  breeze: number;
  wears: Wear[];
  /** A number between 0 and 1 for each small choice of this house */
  own: number[];
}

/** A window with a pointed arch, its foot in the middle of the lower edge */
const arch = (c: Ctx, x: number, y: number, w: number, h: number) => {
  c.moveTo(x - w / 2, y);
  c.lineTo(x - w / 2, y - h + w * 0.7);
  c.quadraticCurveTo(x - w / 2, y - h + w * 0.18, x, y - h);
  c.quadraticCurveTo(x + w / 2, y - h + w * 0.18, x + w / 2, y - h + w * 0.7);
  c.lineTo(x + w / 2, y);
  c.closePath();
};

/** Bands of ornament in the plaster, w long and h high, from the upper left corner */
function frieze(pen: Pen, kind: number, w: number, h: number, color: string) {
  const n = Math.max(2, Math.round(w / (h * 1.1)));
  const s = w / n;
  pen.line(color, 0.013, [0, 0], [w, 0]);
  pen.line(color, 0.013, [0, h], [w, h]);
  for (let i = 0; i < n; i++) {
    const x = (i + 0.5) * s;
    if (kind === 0) {
      pen.facet(color, [x, h * 0.14], [x + s * 0.36, h * 0.5], [x, h * 0.86], [x - s * 0.36, h * 0.5]);
      pen.disc(pen.look.pale, x, h * 0.5, h * 0.1);
    } else if (kind === 1) {
      pen.facet(color, [x - s / 2, h], [x, h * 0.16], [x + s / 2, h]);
      pen.disc(color, x - s / 2, h * 0.28, h * 0.09);
    } else if (kind === 2) {
      pen.stroke(color, 0.02, (c) => arch(c, x, h, s * 0.7, h * 0.84));
      pen.disc(color, x, h * 0.66, h * 0.12);
    } else if (kind === 3) {
      for (let k = 0; k < 4; k++) pen.at(x, h / 2, h * 0.42, (p) => p.facet(color, [0, -1], [0.26, -0.26], [0, 0], [-0.26, -0.26]), k * Math.PI / 2);
      pen.disc(color, x - s / 2, h * 0.5, h * 0.1);
    } else {
      pen.flat(color, x - s * 0.42, h * 0.52, s * 0.42, h * 0.34);
      pen.flat(color, x, h * 0.16, s * 0.42, h * 0.34);
    }
  }
}

/** A pierced screen */
function screen(pen: Pen, x: number, y: number, w: number, h: number, back: string, bars: string, kind: number) {
  pen.form(back, (c) => arch(c, x, y, w, h));
  pen.clip((c) => arch(c, x, y, w, h), () => {
    const s = w / 3;
    for (let j = 0; j * s < h + s; j++) for (let i = -2; i <= 2; i++) {
      const [cx, cy] = [x + i * s + (j % 2) * s * 0.5, y - j * s * 0.86];
      if (kind === 0) pen.arc(bars, 0.012, cx, cy, s * 0.44, 0, TAU);
      else if (kind === 1) pen.line(bars, 0.012, [cx - s / 2, cy], [cx, cy - s * 0.86], [cx + s / 2, cy], [cx, cy + s * 0.86], [cx - s / 2, cy]);
      else for (const a of [0, 1.047, 2.094]) pen.line(bars, 0.012, polar(s * 0.5, a, cx, cy), polar(-s * 0.5, a, cx, cy));
    }
  });
  pen.stroke(pen.look.ink, 0.012, (c) => arch(c, x, y, w, h));
}

// ── Six kinds of wind towers. Each stands with its front left corner at the origin. ─────────

const slot = (pen: Pen, x: number, foot: number, w: number, h: number, kit: Kit, pointed = true) => {
  pen.form(kit.gloom, (c) => (pointed ? arch(c, x, foot, w, h) : c.rect(x - w / 2, foot - h, w, h)), 0.01);
  pen.line(kit.plaster, 0.014, [x, foot], [x, foot - h * 0.8]);
};

/** A block with a drawing on its two walls. `face` gets the width and whether it lies in the shade. */
function block(pen: Pen, w: number, d: number, h: number, color: string, face?: (pen: Pen, w: number, shade: boolean) => void) {
  const { look } = pen;
  onSide(pen, w, (p) => {
    p.form(deep(look, color, 0.24), (c) => c.rect(0, -h, d, h));
    face?.(p, d, true);
  });
  pen.form(color, (c) => c.rect(0, -h, w, h));
  face?.(pen, w, false);
  pen.poly(light(look, color, 0.34), [[0, -h], [w, -h], [w + d * SLIP, -h - d * SINK], [d * SLIP, -h - d * SINK]]);
}

const TOWERS: readonly ((pen: Pen, kit: Kit) => Dot)[] = [
  (pen, kit) => { // The classic one with beams
    const [w, d, h] = [0.4, 0.4, 1.12];
    block(pen, w, d, h, kit.wall, (p, wide, shade) => {
      const line = shade ? deep(kit.look, kit.plaster, 0.24) : kit.plaster;
      p.at(0.02, -h + 0.62, 1, (q) => frieze(q, 0, wide - 0.04, 0.12, line));
      for (let i = 0; i < 3; i++) slot(p, (i + 0.5) * (wide / 3), -0.56, wide * 0.2, 0.46, kit);
      p.at(0.02, -0.3, 1, (q) => frieze(q, 1, wide - 0.04, 0.09, line));
      for (const y of [-0.66, -0.98]) for (let i = 0; i < 4; i++) p.ball(kit.wood, (i + 0.5) * (wide / 4) * 0.96 + 0.01, y + 0.13, 0.02, 0.02, 0, 0.009);
    });
    pen.at(-0.03, -h, 1, (p) => block(p, w + 0.06, d + 0.06, 0.06, light(kit.look, kit.wall, 0.2)));
    for (const y of [-0.74, -0.96]) pen.line(kit.wood, 0.022, [-0.12, y], [0.0, y]);
    return [w / 2, -h - 0.12];
  },
  (pen, kit) => { // Twins who share a bridge
    pen.at(0.02, 0, 1, (p) => p.at(0.36, -0.12, 1, (q) => block(q, 0.22, 0.26, 1.08, light(kit.look, kit.wall, 0.12), (r, wide) => {
      for (const y of [-0.5, -0.78]) for (let i = 0; i < 2; i++) slot(r, (i + 0.5) * (wide / 2), y, wide * 0.28, 0.23, kit);
      r.at(0.015, -0.42, 1, (s) => frieze(s, 3, wide - 0.03, 0.1, kit.plaster));
    })));
    pen.box(kit.wall, 0.16, -0.62, 0.26, 0.1);
    for (let i = 0; i < 4; i++) pen.line(kit.plaster, 0.014, [0.24 + i * 0.045, -0.6], [0.24 + i * 0.045, -0.54]);
    block(pen, 0.24, 0.26, 0.92, kit.wall, (p, wide) => {
      for (let i = 0; i < 2; i++) slot(p, (i + 0.5) * (wide / 2), -0.44, wide * 0.28, 0.4, kit);
      p.at(0.015, -0.38, 1, (q) => frieze(q, 4, wide - 0.03, 0.09, kit.plaster));
    });
    for (const [x, y, w] of [[-0.02, -0.92, 0.28], [0.36, -1.2, 0.26]]) pen.at(x, y, 1, (p) => block(p, w, 0.28, 0.045, light(kit.look, kit.wall, 0.25)));
    return [0.5, -1.36];
  },
  (pen, kit) => { // Eight sides and a dome
    const { look } = kit;
    const color = light(look, kit.wall, 0.2);
    const h = 0.86;
    const xs = [0.0, 0.12, 0.38, 0.5];
    for (let i = 0; i < 3; i++) {
      const [a, b] = [xs[i], xs[i + 1]];
      const lift = [0.05, 0, 0.05];
      pen.poly([color, light(look, color, 0.14), deep(look, color, 0.22)][i], [[a, -(i ? 0 : 0.05)], [b, -(i === 2 ? 0.05 : 0)], [b, -h - (i === 2 ? 0.05 : 0)], [a, -h - (i ? 0 : 0.05)]]);
      if (i === 1) {
        for (const x of [0.185, 0.315]) slot(pen, x, -0.42, 0.075, 0.36, kit);
        pen.at(a + 0.01, -0.35, 1, (p) => frieze(p, 3, b - a - 0.02, 0.12, kit.plaster));
      } else slot(pen, (a + b) / 2, -0.42 - lift[i] / 2, 0.05, 0.36, kit);
    }
    pen.blob(light(look, color, 0.24), [[-0.03, -h - 0.05], [0.12, -h + 0.02], [0.38, -h + 0.02], [0.53, -h - 0.05], [0.42, -h - 0.11], [0.08, -h - 0.11]]);
    const dome = (c: Ctx) => {
      c.moveTo(0.05, -h - 0.06);
      c.bezierCurveTo(0.0, -h - 0.27, 0.16, -h - 0.32, 0.25, -h - 0.4);
      c.bezierCurveTo(0.34, -h - 0.32, 0.5, -h - 0.27, 0.45, -h - 0.06);
      c.quadraticCurveTo(0.25, -h + 0.01, 0.05, -h - 0.06);
    };
    const tile = kit.tone(185, 0.5);
    pen.form(tile, dome);
    pen.clip(dome, () => {
      for (const k of [-0.16, -0.08, 0, 0.08, 0.16]) pen.curve(light(look, tile, 0.4), 0.014, [[0.25 + k, -h], [0.25 + k * 1.1, -h - 0.16], [0.25, -h - 0.4]]);
      pen.flat(withAlpha(look.ink, 0.16), 0.36, -h - 0.5, 0.2, 0.6);
    });
    pen.ball(kit.tone(46, 0.72), 0.25, -h - 0.43, 0.028);
    return [0.25, -h - 0.46];
  },
  (pen, kit) => { // Wide, for a very large family
    const [w, d, h] = [0.84, 0.3, 0.7];
    block(pen, w, d, h, kit.wall, (p, wide, shade) => {
      const n = shade ? 2 : 6;
      for (let i = 0; i < n; i++) slot(p, (i + 0.5) * (wide / n), -0.24, (wide / n) * 0.56, 0.34, kit);
      p.at(0.02, -0.18, 1, (q) => frieze(q, 1, wide - 0.04, 0.1, kit.plaster));
    });
    pen.at(-0.03, -h, 1, (p) => block(p, w + 0.06, d + 0.04, 0.05, light(kit.look, kit.wall, 0.25)));
    for (let i = 0; i < 7; i++) pen.form(kit.wall, (c) => arch(c, 0.03 + i * 0.13, -h - 0.05, 0.08, 0.1));
    return [w * 0.5, -h - 0.17];
  },
  (pen, kit) => { // Three steps of stars
    const { look } = kit;
    for (const [i, [x, y, w, h]] of ([[0, 0, 0.54, 0.4], [0.075, -0.4, 0.42, 0.36], [0.15, -0.76, 0.3, 0.3]] as const).entries()) pen.at(x, y - i * 0.03, 1, (p) => block(p, w, w * 0.62, h, lerpColor(kit.wall, kit.tone(16, 0.6), i * 0.12), (q, wide, shade) => {
      if (!i) {
        q.at(0.02, -h + 0.06, 1, (r) => frieze(r, 2, wide - 0.04, 0.14, kit.plaster));
        return;
      }
      const inner = (c: Ctx) => c.rect(wide * 0.12, -h + 0.05, wide * 0.76, h - 0.1);
      q.form(kit.gloom, inner, 0.01);
      q.clip(inner, () => {
        const s = 0.15;
        for (let a = 0; a < 4; a++) for (let b = 0; b < 3; b++) q.at(wide * 0.12 + 0.04 + a * s, -h + 0.1 + b * s, s * 0.56, (r) => {
          for (const t of [0, Math.PI / 4]) r.at(0, 0, 1, (z) => z.stroke(shade ? deep(look, kit.plaster, 0.2) : kit.plaster, 0.13, (c) => c.rect(-0.66, -0.66, 1.32, 1.32)), t);
        });
      });
    }));
    return [0.36, -1.24];
  },
  (pen, kit) => { // Round, with a coloured band that climbs
    const { look } = kit;
    const color = light(look, kit.wall, 0.28);
    const [r, h] = [0.2, 1.06];
    const body = (c: Ctx) => {
      c.moveTo(0, -0.05);
      c.lineTo(0.02, -h);
      c.lineTo(r * 2 - 0.02, -h);
      c.lineTo(r * 2, -0.05);
      c.quadraticCurveTo(r, 0.05, 0, -0.05);
    };
    pen.form(color, body);
    pen.clip(body, () => {
      for (let i = 0; i < 5; i++) {
        const y = -0.02 - i * 0.12;
        pen.poly(kit.any(i % 2 ? 1 : 0), [[-0.02, y], [r * 2 + 0.02, y - 0.1], [r * 2 + 0.02, y - 0.15], [-0.02, y - 0.05]], 0.008);
      }
      pen.flat(withAlpha(look.ink, 0.15), r * 1.45, -h, r, h + 0.1);
    });
    for (const [x, w] of [[0.07, 0.05], [0.155, 0.075], [0.26, 0.07], [0.34, 0.045]]) slot(pen, x, -0.66, w, 0.32, kit);
    pen.ball(light(look, color, 0.4), r, -h, r + 0.03, 0.06);
    pen.form(color, (c) => {
      c.moveTo(0.06, -h - 0.01);
      c.bezierCurveTo(0.08, -h - 0.2, 0.32, -h - 0.2, 0.34, -h - 0.01);
      c.quadraticCurveTo(r, -h + 0.03, 0.06, -h - 0.01);
    });
    return [r, -h - 0.15];
  },
];

// ── Life on the roofs. The pen stands at the front left corner of a roof of 1.4 by 1. ─────────

const SIZE = 0.52;

function guest(pen: Pen, kit: Kit, k: number, u: number, v: number, pose: Partial<Pose>, extra: Extras = {}, change: Partial<Wear> = {}) {
  const [x, y] = spot(u, v);
  pen.disc(withAlpha(kit.look.ink, 0.16), x + 0.04, y + 0.005, 0.1, 0.03);
  pen.at(x, y, SIZE * (change.child ?? kit.wears[k].child ? 0.74 : 1), (p) => drawPerson(p, change.child ? asChild(kit.look, kit.wears[k], change) : { ...kit.wears[k], ...change }, posed(pose), extra), 0, false, 0.024);
}

/** Legs crossed on a rug, a wide cloth over the knees */
function sitter(pen: Pen, kit: Kit, k: number, u: number, v: number, pose: Partial<Pose>, extra: Extras = {}, change: Partial<Wear> = {}) {
  const wear = change.child ? asChild(kit.look, kit.wears[k], { cut: 'trousers', ...change }) : { ...kit.wears[k], cut: 'trousers' as const, ...change };
  const [x, y] = spot(u, v);
  pen.disc(withAlpha(kit.look.ink, 0.16), x + 0.03, y, 0.15, 0.04);
  pen.at(x, y, SIZE * (wear.child ? 0.78 : 1), (p) => {
    drawPerson(p, wear, posed({ hip: [0, -0.1], neck: [0, -0.41], feet: [[-0.03, -0.03], [0.03, -0.03]], legs: [0, 0], ...pose }), {
      ...extra,
      lap: (q) => {
        for (const side of [-1, 1]) q.ball(wear.skin, side * 0.07, 0.012, 0.045, 0.022, side * 0.2);
        q.blob(wear.low, [[-0.08, -0.14], [0.08, -0.14], [0.24, -0.05], [0.2, 0.015], [0.06, -0.01], [0, -0.025], [-0.06, -0.01], [-0.2, 0.015], [-0.24, -0.05]]);
        q.curve(deep(kit.look, wear.low, 0.35), 0.014, [[-0.16, -0.03], [-0.05, -0.06], [0, -0.05]]);
        q.curve(deep(kit.look, wear.low, 0.35), 0.014, [[0.16, -0.03], [0.05, -0.06], [0, -0.05]]);
        extra.lap?.(q);
      },
    });
  }, 0, false, 0.024);
}

function rug(pen: Pen, kit: Kit, u: number, v: number, w: number, d: number, k: number) {
  const { look, any } = kit;
  const color = any(k);
  const mark = distinct(color, [any(k + 2), look.pale, look.ink], 80);
  const trim = distinct(color, [look.pale, any(k + 1), look.ink], 70);
  onFloor(pen, (p) => {
    for (let i = 0; i <= 12; i++) for (const x of [u - 0.03, u + w]) p.line(trim, 0.01, [x, v + (i / 12) * d], [x + 0.03, v + (i / 12) * d]);
    p.box(color, u, v, w, d, 0);
    p.stroke(trim, 0.018, (c) => c.rect(u + 0.035, v + 0.035, w - 0.07, d - 0.07));
    const n = Math.round(w / 0.17);
    for (let i = 0; i < n; i++) {
      const [x, y] = [u + 0.06 + (i + 0.5) * ((w - 0.12) / n), v + d / 2];
      p.facet(mark, [x, y - d * 0.3], [x + 0.066, y], [x, y + d * 0.3], [x - 0.066, y]);
      p.facet(trim, [x, y - d * 0.13], [x + 0.028, y], [x, y + d * 0.13], [x - 0.028, y]);
    }
  });
}

/** Somebody asleep below a thin sheet, the head on the left */
function sleeper(pen: Pen, kit: Kit, k: number, u: number, v: number, sheet: number, foot = false) {
  const { look, any } = kit;
  const wear = kit.wears[k];
  const long = wear.child ? 0.5 : 0.68;
  onFloor(pen, (p) => p.box(light(look, any(sheet + 1), 0.55), u, v, long + 0.1, 0.25, 0.03));
  const [x, y] = spot(u, v + 0.12);
  pen.box(look.pale, x + 0.0, y - 0.075, 0.14, 0.12, 0.04);
  pen.at(x + 0.085, y - 0.035, 0.058, (h) => drawHead(h, wear, 0.3, false, 'closed'), -1.25, false, 0.13);
  if (foot) for (const [dx, dy] of [[0, 0], [0.012, -0.035]]) pen.limb(wear.skin, [[x + long - 0.05 + dx, y + dy], [x + long + 0.04 + dx, y - 0.005 + dy], [x + long + 0.045 + dx, y - 0.045 + dy]], [0.016, 0.016, 0.012]);
  const cloth = any(sheet);
  const flap = kit.breeze * 0.07;
  const cover = (c: Ctx) => traceSmooth(c, [[x + 0.16, y - 0.09], [x + 0.32, y - 0.1], [x + long * 0.66, y - 0.085], [x + long * 0.86, y - 0.1], [x + long + 0.0, y - 0.04 - flap * 0.4], [x + long + 0.02 + flap, y + 0.05 - flap], [x + long * 0.6, y + 0.085], [x + 0.18, y + 0.08], [x + 0.13, y]]);
  pen.form(cloth, cover);
  pen.clip(cover, () => {
    const mark = distinct(cloth, [light(look, cloth, 0.6), any(sheet + 2), look.ink], 60);
    if (sheet % 2) for (let i = 0; i < 9; i++) pen.curve(mark, 0.018, [[x + 0.17 + i * 0.07, y - 0.12], [x + 0.19 + i * 0.07, y - 0.02], [x + 0.17 + i * 0.07, y + 0.1]]);
    else for (let i = 0; i < 22; i++) pen.disc(mark, x + 0.17 + (i % 8) * 0.07 + (Math.floor(i / 8) % 2) * 0.035, y - 0.065 + Math.floor(i / 8) * 0.055, 0.012);
  });
  pen.curve(deep(look, cloth, 0.35), 0.01, [[x + 0.2, y - 0.03], [x + 0.36, y - 0.045], [x + long * 0.8, y - 0.03]]);
}

const teapot = (pen: Pen, color: string) => {
  pen.curve(color, 0.02, [[-0.05, -0.08], [-0.095, -0.07], [-0.09, -0.03], [-0.05, -0.02]]);
  pen.limb(color, [[0.04, -0.03], [0.08, -0.05], [0.1, -0.1]], [0.018, 0.013, 0.009]);
  pen.ball(color, 0, -0.05, 0.058, 0.052);
  pen.ball(color, 0, -0.105, 0.03, 0.013);
  pen.ball(color, 0, -0.125, 0.012);
};
const glass = (color: string) => (pen: Pen) => {
  pen.poly(color, [[-0.026, -0.05], [0.026, -0.05], [0.017, 0.02], [-0.017, 0.02]], 0.012);
};
function melon(pen: Pen, kit: Kit, x: number, y: number, r: number) {
  const green = kit.tone(125, 0.46);
  pen.ball(green, x, y, r * 1.15, r);
  for (const k of [-0.6, 0, 0.6]) pen.curve(deep(kit.look, green, 0.5), r * 0.2, [[x + k * r * 0.5, y - r * 0.88], [x + k * r * 1.2, y], [x + k * r * 0.5, y + r * 0.88]]);
}
function pigeon(pen: Pen, x: number, y: number, size: number, color: string, turn: number, up: boolean) {
  pen.at(x, y, size, (p) => {
    const rear = deep(p.look, color, 0.22);
    p.poly(rear, up ? [[-0.02, 0], [-0.1, -0.2], [0.02, -0.24], [0.06, -0.02]] : [[-0.02, 0], [-0.12, 0.14], [0.0, 0.17], [0.06, 0.01]]);
    p.limb(color, [[-0.2, 0.0], [-0.04, 0.01], [0.1, -0.02]], [0.03, 0.05, 0.035]);
    p.ball(color, 0.14, -0.045, 0.036);
    p.facet(p.look.ink, [0.17, -0.055], [0.205, -0.036], [0.168, -0.03]);
    p.disc(p.look.ink, 0.15, -0.052, 0.008);
    p.poly(color, up ? [[-0.05, 0], [-0.17, -0.16], [-0.04, -0.23], [0.06, 0]] : [[-0.05, 0.0], [-0.18, 0.11], [-0.07, 0.17], [0.06, 0.02]]);
  }, turn);
}

type Scene = (pen: Pen, kit: Kit) => void;

const cat = (pen: Pen, kit: Kit, x: number, y: number, size: number, color: string) => pen.at(x, y, size, (p) => {
  const blow = kit.breeze * 0.12;
  p.limb(color, [[0.24, -0.03], [0.4, -0.05], [0.52, -0.02 - blow]], [0.05, 0.045, 0.03]);
  p.blob(color, [[-0.2, -0.02], [-0.22, -0.2], [-0.05, -0.27], [0.16, -0.23], [0.28, -0.08], [0.2, 0.02], [-0.1, 0.03]]);
  for (const k of [0, 1, 2]) p.curve(deep(kit.look, color, 0.3), 0.022, [[0.0 + k * 0.08, -0.24 + k * 0.02], [0.02 + k * 0.08, -0.17 + k * 0.02], [-0.01 + k * 0.08, -0.12 + k * 0.02]]);
  p.at(-0.18, -0.2, 0.13, (h) => {
    for (const side of [-1, 1]) h.poly(color, [[side * 0.12, -0.8], [side * 0.8, -1.4], [side * 0.98, -0.3]]);
    h.ball(color, 0, 0, 1.1, 0.95);
    const line = distinct(color, [kit.look.ink, kit.look.pale], 80);
    for (const side of [-1, 1]) h.arc(line, 0.12, side * 0.42, -0.1, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
    h.disc(kit.tone(350, 0.55), 0, 0.22, 0.13, 0.09);
    h.curve(line, 0.09, [[-0.26, 0.46], [-0.1, 0.54], [0, 0.36], [0.1, 0.54], [0.26, 0.46]]);
    for (const side of [-1, 1]) for (const dy of [0.2, 0.4]) h.line(line, 0.05, [side * 0.7, dy], [side * 1.4 + blow * 2, dy - 0.1]);
  }, 0, false, 0.12);
  for (const x2 of [-0.24, -0.1]) p.ball(color, x2, 0.01, 0.05, 0.028);
}, 0, false, 0.026);

/** Scenes in a fixed order: the melon needs a neighbour on both sides of the lane. `tower` is the kind and its corner. */
const SCENES: readonly { tower?: readonly [number, number, number]; draw: Scene }[] = [
  { // Tea
    tower: [0, 0.72, 0.52],
    draw: (pen, kit) => {
      const { look, tone } = kit;
      rug(pen, kit, 0.14, 0.12, 0.98, 0.5, 0);
      sitter(pen, kit, 0, 0.26, 0.4, { face: 0.6, hands: [[0.02, -0.2], [0.17, -0.3]], arms: [1, -1] }, { held: [null, glass(tone(28, 0.6))], hat: HATS.turban(kit.any(3), tone(46, 0.72)) }, { child: false });
      onFloor(pen, (p) => p.ball(tone(46, 0.72), 0.62, 0.32, 0.17, 0.15));
      const [x, y] = spot(0.6, 0.32);
      pen.at(x + 0.02, y + 0.01, 1, (p) => teapot(p, look.pale));
      for (const [dx, dy] of [[-0.09, 0.0], [0.13, -0.01], [-0.06, 0.05]]) pen.at(x + dx, y + dy, 0.62, glass(tone(28, 0.6)));
      sitter(pen, kit, 1, 0.98, 0.34, { face: -0.6, hands: [[-0.18, -0.34], [0.05, -0.18]], arms: [1, -1] }, { mood: 'laugh', held: [glass(tone(28, 0.6)), null] }, { child: false });
    },
  },
  { // Too hot to sleep inside
    draw: (pen, kit) => {
      sleeper(pen, kit, 0, 0.12, 0.66, 1);
      sleeper(pen, { ...kit, wears: kit.wears.map((wear) => asChild(kit.look, wear)) }, 1, 0.3, 0.38, 2, true);
      sleeper(pen, kit, 2, 0.12, 0.1, 5, true);
      const [x, y] = spot(1.2, 0.72);
      pen.at(x, y, 1, (p) => { // A jug of water stands ready
        p.disc(withAlpha(kit.look.ink, 0.16), 0.03, 0.0, 0.08, 0.024);
        p.blob(kit.tone(18, 0.5), [[-0.03, -0.21], [0.03, -0.21], [0.03, -0.15], [0.075, -0.08], [0.04, 0], [-0.04, 0], [-0.075, -0.08], [-0.03, -0.15]]);
        p.curve(kit.tone(18, 0.5), 0.016, [[0.03, -0.19], [0.08, -0.16], [0.06, -0.1]]);
      });
    },
  },
  { // The pigeons come home
    tower: [2, 0.12, 0.55],
    draw: (pen, kit) => {
      const { look, tone, breeze } = kit;
      pen.at(...spot(1.02, 0.56), 1, (p) => {
        p.box(kit.wood, -0.17, -0.42, 0.34, 0.42, 0.01);
        for (const y of [-0.33, -0.17]) for (const x of [-0.085, 0.085]) {
          p.form(kit.gloom, (c) => arch(c, x, y + 0.06, 0.09, 0.11), 0.01);
          p.line(light(look, kit.wood, 0.4), 0.014, [x - 0.06, y + 0.066], [x + 0.06, y + 0.066]);
        }
        p.poly(kit.any(2), [[-0.21, -0.41], [0, -0.56], [0.21, -0.41]]);
        p.ball(look.pale, 0.085, -0.15, 0.026);
      });
      guest(pen, kit, 0, 0.62, 0.22, { face: 0.5, nod: -0.25, hands: [[-0.1, -0.5], [0.13, -1.0]], arms: [1, -1], feet: [[-0.07, 0], [0.07, 0]] }, {
        mood: 'open',
        held: [null, (p) => {
          p.line(kit.wood, 0.03, [-0.06, 0.24], [0.2, -0.78]);
          p.blob(kit.any(4), [[0.19, -0.74], [0.36, -0.78 - breeze * 0.05], [0.5 + breeze * 0.1, -0.7], [0.48 + breeze * 0.1, -0.58], [0.34, -0.62 - breeze * 0.05], [0.15, -0.58]]);
        }],
      }, { child: false });
      const [x, y] = spot(0.8, 0.5);
      for (const [i, [dx, dy, t]] of ([[-0.12, -0.72, -0.2], [0.12, -0.84, 0.1], [0.38, -0.78, 0.25], [0.02, -0.98, -0.1], [0.3, -1.0, 0.15]] as const).entries()) pigeon(pen, x + dx, y + dy, 0.62, i % 3 ? look.pale : tone(220, 0.72), t, i % 2 === 0);
    },
  },
  { // A lute, and the aunt who cannot sit still
    draw: (pen, kit) => {
      const { look, tone, wood } = kit;
      rug(pen, kit, 0.12, 0.5, 0.72, 0.36, 3);
      sitter(pen, kit, 0, 0.36, 0.62, { face: 0.4, nod: 0.14, hands: [[0.0, -0.24], [0.24, -0.38]], arms: [1, -1] }, {
        mood: 'closed',
        lap: (p) => p.at(0.03, -0.2, 1, (q) => {
          const belly = lerpColor(wood, look.pale, 0.3);
          q.limb(wood, [[0.08, 0], [0.32, 0]], [0.024, 0.02]);
          q.limb(wood, [[0.31, 0], [0.33, 0.08]], [0.02, 0.014]);
          q.blob(belly, [[-0.17, 0], [-0.12, -0.1], [0, -0.1], [0.12, -0.02], [0.12, 0.02], [0, 0.1], [-0.12, 0.1]]);
          q.disc(look.ink, -0.02, 0, 0.032);
          for (const y of [-0.01, 0.01]) q.line(look.pale, 0.006, [-0.12, y], [0.32, y]);
        }, -0.42),
      }, { child: false });
      sitter(pen, kit, 1, 0.76, 0.66, { face: -0.4, hands: [[-0.04, -0.3], [0.03, -0.3]], arms: [1, -1] }, { mood: 'open' }, { child: true, beard: 0 });
      guest(pen, kit, 2, 1.06, 0.26, { neck: [0.03, -0.77], face: -0.3, hands: [[-0.22, -0.98], [0.26, -0.92]], arms: [1, -1], feet: [[-0.08, 0], [0.1, -0.06]], legs: [1, -1], nod: 0.1 }, { mood: 'laugh', held: [null, (p) => p.limb(tone(340, 0.58), [[0, 0], [0.1, -0.06 - kit.breeze * 0.1], [0.22, 0.02], [0.32, -0.06 - kit.breeze * 0.1]], [0.012, 0.05, 0.055, 0.02])] }, { cut: 'dress', cloth: 5, beard: 0, child: false, wide: 1.35, style: 1 });
    },
  },
  { // Here comes the melon
    tower: [3, 0.1, 0.62],
    draw: (pen, kit) => {
      for (const [u, v, r] of [[0.2, 0.3, 0.07], [0.36, 0.36, 0.062], [0.28, 0.18, 0.066], [0.5, 0.22, 0.058]]) {
        const [x, y] = spot(u, v);
        pen.disc(withAlpha(kit.look.ink, 0.16), x + 0.03, y + r * 0.6, r * 1.3, r * 0.4);
        melon(pen, kit, x, y, r);
      }
      guest(pen, kit, 1, 0.78, 0.4, { face: 0.7, hands: [[0.14, -0.5], [0.2, -0.56]], arms: [-1, -1] }, { mood: 'open', held: [null, (p) => melon(p, kit, 0.02, -0.02, 0.1)] });
      guest(pen, kit, 0, 1.2, 0.3, { hip: [-0.02, -0.46], neck: [0.12, -0.74], face: 0.9, nod: 0.1, hands: [[0.4, -0.62], [0.42, -0.56]], arms: [-1, -1], feet: [[-0.16, 0], [0.04, 0]], legs: [0, -1] }, { held: [null, (p) => melon(p, kit, 0.09, 0.0, 0.13)], hat: HATS.cap(kit.any(2), 0.4) }, { child: false, cut: 'trousers' });
    },
  },
  { // … and here it has to be caught
    draw: (pen, kit) => {
      const { look } = kit;
      guest(pen, kit, 0, 0.12, 0.3, { hip: [0.02, -0.46], neck: [-0.1, -0.75], face: -0.9, nod: -0.08, hands: [[-0.36, -0.62], [-0.38, -0.7]], arms: [1, 1], feet: [[-0.02, 0], [0.17, 0]], legs: [1, 0] }, { mood: 'laugh' }, { child: false });
      rug(pen, kit, 0.5, 0.28, 0.76, 0.46, 5);
      const slice = (x: number, y: number, t: number, s = 1) => pen.at(x, y, s, (p) => {
        p.form(kit.tone(125, 0.46), (c) => { c.arc(0, 0, 0.09, 0, Math.PI); c.closePath(); }, 0.011);
        p.form(kit.tone(4, 0.56), (c) => { c.arc(0, 0, 0.068, 0, Math.PI); c.closePath(); }, 0);
        for (const k of [-0.03, 0.0, 0.03]) p.disc(look.ink, k, 0.025, 0.007);
      }, t);
      sitter(pen, kit, 1, 0.7, 0.5, { face: 0.3, hands: [[-0.05, -0.36], [0.07, -0.36]], arms: [1, -1] }, { lap: (p) => p.at(0.01, -0.36, 1.5, (q) => {
        q.form(kit.tone(125, 0.46), (c) => { c.arc(0, 0, 0.09, 0, Math.PI); c.closePath(); }, 0.014);
        q.form(kit.tone(4, 0.56), (c) => { c.arc(0, 0, 0.068, 0, Math.PI); c.closePath(); }, 0);
      }) }, { child: true, beard: 0 });
      sitter(pen, kit, 2, 1.04, 0.5, { face: -0.5, hands: [[-0.12, -0.2], [0.12, -0.18]], arms: [1, -1] }, { mood: 'smile' }, { child: false });
      slice(...spot(0.8, 0.32), 0.1);
      slice(...spot(0.98, 0.34), -0.15);
    },
  },
  { // The best corner has been taken
    tower: [4, 0.62, 0.5],
    draw: (pen, kit) => {
      const { look, tone, breeze } = kit;
      const [x, y] = spot(0.82, 0.28);
      for (let i = 0; i < 3; i++) pen.curve(withAlpha(look.pale, 0.75), 0.016, [[x + 0.1 + i * 0.05, y - 0.52 + i * 0.05], [x - 0.02 + i * 0.07, y - 0.4 + i * 0.03], [x + 0.1 + i * 0.05, y - 0.3 + i * 0.02], [x + 0.02 + i * 0.05 - breeze * 0.05, y - 0.22]]);
      pen.box(kit.any(1), x - 0.27, y - 0.06, 0.6, 0.13, 0.05);
      for (const dx of [-0.27, 0.33]) pen.ball(tone(46, 0.72), x + dx, y + 0.05, 0.024);
      cat(pen, kit, x, y - 0.05, 0.86, tone(28, 0.62));
      guest(pen, kit, 0, 0.12, 0.44, { face: 0.7, hands: [[-0.1, -0.55], [0.09, -0.56]], arms: [1, -1] }, { mood: 'sour' }, { child: false });
      guest(pen, kit, 1, 0.32, 0.34, { face: 0.7, hands: [[-0.13, -0.47], [0.27, -0.62]], arms: [1, -1] }, { mood: 'open' }, { child: false });
      guest(pen, kit, 2, 0.26, 0.12, { face: 0.6, hands: [[-0.1, -0.5], [0.1, -0.5]] }, { mood: 'sour' }, { child: true, beard: 0 });
    },
  },
  { // A game since 1971
    draw: (pen, kit) => {
      const { look, tone, wood } = kit;
      const [x, y] = spot(0.66, 0.4);
      guest(pen, kit, 2, 0.72, 0.72, { face: 0, nod: 0.12, hands: [[-0.07, -0.5], [0.05, -0.68]], arms: [1, -1] }, { mood: 'calm' }, { child: false });
      sitter(pen, kit, 0, 0.2, 0.46, { face: 0.8, nod: 0.15, hands: [[0.1, -0.2], [0.13, -0.34]], arms: [1, 1] }, { mood: 'calm', hat: HATS.cap(kit.any(0), 0.6) }, { child: false, beard: 2 });
      sitter(pen, kit, 1, 1.04, 0.4, { face: -0.8, neck: [-0.02, -0.41], hands: [[-0.28, -0.24], [0.1, -0.2]], arms: [1, -1] }, { mood: 'laugh' }, { child: false, beard: 1, style: 6 });
      pen.box(wood, x - 0.16, y - 0.12, 0.36, 0.16, 0.012);
      pen.poly(light(look, wood, 0.55), [[x - 0.17, y - 0.12], [x + 0.21, y - 0.12], [x + 0.27, y - 0.22], [x - 0.1, y - 0.22]]);
      for (let i = 0; i < 6; i++) pen.facet(i % 2 ? tone(6, 0.46) : look.ink, [x - 0.14 + i * 0.056, y - 0.125], [x - 0.095 + i * 0.056, y - 0.125], [x - 0.095 + i * 0.056, y - 0.175]);
      for (const [dx, dy, c] of [[-0.06, -0.19, look.pale], [0.06, -0.2, look.ink], [0.16, -0.18, look.pale]] as const) pen.ball(c, x + dx, y + dy, 0.018, 0.012, 0, 0.008);
    },
  },
  { // Kite
    tower: [5, 0.78, 0.6],
    draw: (pen, kit) => {
      const { look, tone, breeze } = kit;
      const [x, y] = spot(0.3, 0.3);
      const [kx, ky] = [x + 0.24 + breeze * 0.05, y - 0.98 - breeze * 0.12];
      pen.curve(look.pale, 0.009, [[x + 0.1, y - 0.36], [x + 0.2, y - 0.62], [kx, ky]]);
      pen.at(kx, ky, 1, (p) => {
        for (const [i, t] of [0.0, 0.33, 0.66, 1].entries()) p.at(-0.05 + t * 0.24, 0.24 + Math.sin(t * 6) * 0.05 * (0.4 + breeze), 1, (q) => {
          for (const side of [-1, 1]) q.poly(kit.any(i), [[0, 0], [side * 0.036, -0.022], [side * 0.036, 0.022]], 0.008);
        }, 0.6);
        p.poly(kit.any(0), [[0, -0.2], [0.14, -0.03], [0, 0.2], [-0.14, -0.03]]);
        p.facet(tone(46, 0.74), [0, -0.19], [0.13, -0.03], [0, -0.03]);
        p.facet(tone(46, 0.74), [0, 0.19], [-0.13, -0.03], [0, -0.03]);
      }, 0.3);
      guest(pen, kit, 0, 0.3, 0.3, { face: 0.4, nod: -0.24, neck: [-0.03, -0.77], hands: [[-0.02, -0.62], [0.18, -0.96]], arms: [1, -1], feet: [[-0.1, 0], [0.08, 0]] }, { mood: 'laugh' }, { child: true, beard: 0 });
      guest(pen, kit, 1, 0.66, 0.24, { face: -0.4, nod: -0.16, hands: [[-0.13, -0.47], [0.11, -0.86]], arms: [1, -1] }, { mood: 'smile' }, { child: false });
      onFloor(pen, (p) => p.box(look.pale, 0.86, 0.16, 0.34, 0.2, 0.02));
      cat(pen, kit, ...spot(1.0, 0.2), 0.5, look.night ? look.pale : look.ink);
    },
  },
  { // The end of the story is not for small children
    draw: (pen, kit) => {
      const { look, tone } = kit;
      rug(pen, kit, 0.1, 0.3, 1.14, 0.5, 2);
      const [x, y] = spot(0.62, 0.48);
      for (const r of [0.2, 0.32, 0.44]) pen.disc(withAlpha(kit.lamp, 0.16), x, y - 0.1, r, r * 0.76);
      sitter(pen, kit, 0, 0.24, 0.52, { face: 0.7, hands: [[-0.06, -0.62], [0.26, -0.56]], arms: [-1, -1], neck: [0.03, -0.41] }, { mood: 'open', hat: HATS.scarf(kit.any(1), look.pale) }, { child: false, beard: 0, wide: 1.4 });
      pen.box(tone(46, 0.62), x - 0.06, y - 0.03, 0.12, 0.035, 0.01);
      pen.form(kit.lamp, (c) => arch(c, x, y - 0.03, 0.1, 0.19));
      pen.line(tone(46, 0.62), 0.014, [x, y - 0.03], [x, y - 0.2]);
      pen.arc(tone(46, 0.62), 0.014, x, y - 0.24, 0.026, 0, TAU);
      sitter(pen, kit, 1, 0.92, 0.66, { face: -0.6, hands: [[-0.05, -0.45], [0.05, -0.45]], arms: [1, -1] }, { mood: 'open' }, { child: true, beard: 0 });
      sitter(pen, kit, 2, 1.12, 0.42, { face: -0.6, hands: [[-0.09, -0.5], [0.09, -0.5]], arms: [1, -1] }, { mood: 'open' }, { child: true, beard: 0, style: 3 });
      sitter(pen, { ...kit, wears: [...kit.wears].reverse() }, 1, 0.8, 0.34, { face: -0.6, hands: [[-0.12, -0.18], [0.12, -0.18]] }, { mood: 'laugh' }, { child: true, beard: 0, style: 4 });
    },
  },
  { // Feet in the bucket
    tower: [1, 0.66, 0.6],
    draw: (pen, kit) => {
      const { look, tone, wood, breeze } = kit;
      const [x, y] = spot(0.42, 0.42);
      pen.at(x, y, 1, (p) => { // A stool, and a very large fan
        p.box(wood, -0.1, -0.15, 0.2, 0.15, 0.01);
        p.at(-0.01, -0.1, SIZE, (q) => drawPerson(q, { ...kit.wears[0], child: false, cut: 'trousers', wide: 1.4 }, posed({ hip: [0, -0.1], neck: [-0.03, -0.41], face: 0.5, nod: -0.1, hands: [[-0.12, -0.2], [0.18, -0.52]], feet: [[0.25, 0.24], [0.33, 0.24]], legs: [-1, -1], arms: [1, -1] }), {
          mood: 'closed',
          held: [null, (r) => r.at(0, 0, 1, (s) => {
            s.line(wood, 0.026, [0, 0.05], [0, -0.1]);
            for (let i = -3; i <= 3; i++) s.at(0, -0.08, 1, (l) => l.blob(tone(120, 0.5), [[0, 0], [0.036, -0.14], [0, -0.3], [-0.036, -0.14]]), i * 0.24);
          }, 0.5 + breeze * 0.2)],
        }), 0, false, 0.024);
        p.box(tone(200, 0.5), 0.05, -0.06, 0.2, 0.13, [0.01, 0.01, 0.04, 0.04]);
        p.ball(tone(195, 0.75), 0.15, -0.06, 0.1, 0.028);
      });
      sitter(pen, kit, 1, 0.98, 0.26, { face: -0.4, hands: [[-0.09, -0.56], [0.1, -0.2]], arms: [-1, -1], nod: -0.2 }, { mood: 'closed', held: [(p) => {
        p.box(tone(18, 0.5), -0.04, -0.12, 0.08, 0.13, 0.03);
        p.line(look.pale, 0.016, [-0.03, -0.06], [0.03, -0.06]);
      }, null] }, { child: false });
      melon(pen, kit, ...spot(0.14, 0.16), 0.075);
    },
  },
  { // Somebody still has to bring the bed
    draw: (pen, kit) => {
      const { look, wood } = kit;
      onFloor(pen, (p) => {
        p.box(kit.gloom, 0.6, 0.38, 0.46, 0.4, 0.01);
        for (const k of [0.44, 0.52, 0.6]) p.line(wood, 0.03, [0.62, k], [1.04, k]);
      });
      const [x, y] = spot(0.86, 0.46);
      const hole = (c: Ctx) => c.rect(x - 1, y - 2, 2, 2);
      pen.clip(hole, () => pen.at(x, y + 0.24, SIZE, (p) => drawPerson(p, { ...kit.wears[0], child: false }, posed({ face: -0.4, hands: [[-0.2, -0.98], [0.2, -0.98]], arms: [1, -1] }), { mood: 'sour' }), 0, false, 0.024));
      pen.at(x - 0.02, y - 0.36, 1, (p) => {
        const tick = light(look, kit.any(3), 0.75);
        p.blob(look.pale, [[-0.1, -0.07], [0.0, -0.15], [0.14, -0.13], [0.2, -0.05], [0.04, -0.03]]);
        const bed = (c: Ctx) => traceSmooth(c, [[-0.42, 0.06], [-0.24, -0.05], [0, -0.075], [0.24, -0.05], [0.42, 0.06], [0.44, 0.15], [0.38, 0.17], [0.22, 0.08], [0, 0.055], [-0.22, 0.08], [-0.38, 0.17], [-0.44, 0.15]]);
        p.form(tick, bed);
        p.clip(bed, () => { for (const dy of [-0.04, 0.005, 0.05]) p.curve(kit.any(3), 0.02, [[-0.46, 0.15 + dy], [-0.24, 0.02 + dy], [0, -0.01 + dy], [0.24, 0.02 + dy], [0.46, 0.15 + dy]]); });
        for (const [dx, dy] of [[-0.3, 0.02], [-0.1, -0.03], [0.1, -0.03], [0.3, 0.02]]) p.disc(look.ink, dx, dy + 0.02, 0.012);
      });
      guest(pen, kit, 1, 0.24, 0.5, { face: 0.7, hands: [[-0.12, -0.48], [0.28, -0.72]], arms: [1, -1] }, { mood: 'open' });
      sleeper(pen, kit, 2, 0.24, 0.06, 4);
    },
  },
];

// scheme-mode: semantic — bg tints the plaster, foregrounds colour rugs, sheets, clothes and tiles
export const windTowerRooftops: PatternGenerator = {
  name: 'wind-tower-rooftops',
  displayName: 'Wind Tower Rooftops',
  description:
    'A hot evening on the flat roofs of an old desert town. Six kinds of wind towers catch the breeze while people drink tea, sleep below thin sheets, fly pigeons, play the lute and hand a melon over the lane. A cat has the best corner.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towerSize = getParam(options, paramDefs, 'towerSize');
    const breeze = getParam(options, paramDefs, 'breeze');
    const lively = getParam(options, paramDefs, 'rooftops');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36 * towerSize, 96);
    const [slideX, slideY, firstScene, firstHue] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const strong = colors.map((color) => toned(look, color, night ? 0.56 : 0.48));
    const grounds = single
      ? [0.66, 0.78, 0.58].map((by) => lerpColor(night ? ink : pale, look.brights[0], night ? by * 0.7 : (1 - by) * 1.1))
      : [[34, 0.74], [22, 0.68], [44, 0.8], [14, 0.72], [30, 0.84]].map(([hue, level]) => (night ? lerpColor(near(look, hue, level * 0.52), bg, 0.12) : lerpColor(near(look, hue, level), bg, 0.36)));
    const gloom = night ? lerpColor(ink, bg, 0.3) : lerpColor(ink, near(look, 20, 0.3), 0.3);
    const lamp = single ? pale : near(look, 48, 0.84);
    const wood = single ? lerpColor(ink, pale, night ? 0.5 : 0.36) : lerpColor(near(look, 30, 0.42), ink, 0.1);
    pen.flat(gloom, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [across, down, deepness, ledge] = [1.56, 1.6, 0.98, 0.075];
    for (let row = Math.floor((-halfY - 1) / down) - 1; row * down - 1.9 < halfY + down; row++) {
      const base = (row + slideY) * down;
      if (base - 2.4 > halfY || base + 1.3 < -halfY) continue;
      const shift = (row * 0.41 + slideX) * across;
      for (let col = Math.floor((-halfX - shift) / across) - 2; col * across + shift < halfX + 0.3; col++) {
        const sceneOf = (c: number) => wrap(c + row * 5 + Math.floor(firstScene * SCENES.length), SCENES.length);
        const index = sceneOf(col);
        // Who catches the melon lives as high as the one who hands it over
        const [lift] = rolls(placeAt(row, col - (index === 5 ? 1 : 0), 1), 1);
        const own = rolls(placeAt(row, col), 12);
        const [x, y] = [col * across + shift, base - lift * 0.24];
        const wide = across - 0.12;
        const wall = grounds[wrap(col * 2 + row * 3 + Math.floor(firstHue * 5), grounds.length)];
        const floor = night ? lerpColor(wall, ink, 0.2) : light(look, wall, 0.42);
        const kit: Kit = {
          look,
          wall,
          plaster: night ? light(look, wall, 0.36) : light(look, wall, 0.62),
          gloom,
          lamp,
          floor,
          wood,
          any: (k) => distinct(floor, [strong[wrap(k + Math.floor(own[0] * strong.length), strong.length)], strong[wrap(k + 1 + Math.floor(own[0] * strong.length), strong.length)], ink, pale], 74),
          tone: (hue, level) => near(look, hue, level),
          breeze,
          wears: [0, 1, 2].map((k) => wearOf(look, wearAt(row, col, k), floor, strong)),
          own,
        };
        const drop = 1.7;
        pen.at(x, y, 1, (house) => {
          // Two walls and what is on them
          onSide(house, wide, (p) => {
            p.form(deep(look, wall, night ? 0.36 : 0.3), (c) => c.rect(0, -ledge, deepness, drop));
            for (const [v, z] of [[0.3, 0.6], [0.7, 0.6]]) p.form(gloom, (c) => arch(c, v, z, 0.16, 0.26), 0.01);
          });
          house.form(wall, (c) => c.rect(0, -ledge, wide, drop));
          const band = Math.floor(own[1] * 5);
          house.at(0.04, 0.04, 1, (p) => frieze(p, band, wide - 0.08, 0.15, kit.plaster));
          for (let i = 0; i < 9; i++) house.ball(wood, 0.1 + i * ((wide - 0.2) / 8), 0.255, 0.022, 0.022, 0, 0.009);
          const lit = [own[2], own[3], own[4]].map((roll) => roll < 0.55);
          for (const [i, wx] of [0.24, 0.72, 1.2].entries()) {
            if (i === 1 && own[5] < 0.42) { // A rug hangs out to air
              const color = kit.any(4);
              const mark = distinct(color, [pale, kit.any(1), ink], 80);
              house.box(color, wx - 0.17, -ledge + 0.01, 0.34, 0.66, 0.006);
              house.stroke(mark, 0.016, (c) => c.rect(wx - 0.14, -ledge + 0.04, 0.28, 0.6));
              for (const dy of [0.1, 0.28, 0.46]) {
                house.facet(mark, [wx, dy - 0.075], [wx + 0.1, dy], [wx, dy + 0.075], [wx - 0.1, dy]);
                house.facet(color, [wx, dy - 0.035], [wx + 0.05, dy], [wx, dy + 0.035], [wx - 0.05, dy]);
              }
              for (let k = 0; k < 10; k++) house.line(mark, 0.01, [wx - 0.155 + k * 0.0345, 0.595], [wx - 0.155 + k * 0.0345, 0.635]);
            } else {
              house.form(kit.plaster, (c) => arch(c, wx, 0.86, 0.34, 0.54), 0.01);
              screen(house, wx, 0.84, 0.26, 0.45, lit[i] ? lamp : gloom, lit[i] ? deep(look, wall, 0.45) : kit.plaster, (band + i) % 3);
              house.box(kit.plaster, wx - 0.19, 0.85, 0.38, 0.05, 0.01);
            }
          }
          house.at(0.04, 1.0, 1, (p) => frieze(p, (band + 2) % 5, wide - 0.08, 0.13, kit.plaster));

          // The roof and its low wall
          onFloor(house, (p) => {
            p.form(floor, (c) => c.rect(0, 0, wide, deepness));
            for (let k = 1; k < 5; k++) p.line(deep(look, floor, 0.1), 0.01, [0, k * 0.2], [wide, k * 0.2]);
            for (let k = 1; k < 7; k++) p.line(deep(look, floor, 0.1), 0.01, [k * 0.2, 0], [k * 0.2, deepness]);
          });
          const back = spot(0, deepness);
          house.poly(deep(look, wall, 0.1), [[0, 0], back, [back[0], back[1] - ledge], [0, -ledge]]);
          house.box(light(look, wall, 0.14), back[0], back[1] - ledge, wide, ledge);
          house.line(kit.plaster, 0.03, [0, -ledge], [back[0], back[1] - ledge], [back[0] + wide, back[1] - ledge]);

          const { tower, draw } = SCENES[index];
          if (tower) {
            const [kind, u, v] = tower;
            house.at(...spot(u, v), 0.94, (p) => {
              const [tx, ty] = TOWERS[kind](p, { ...kit, wall: light(look, wall, night ? 0.16 : 0.42), plaster: night ? light(look, wall, 0.5) : lerpColor(wall, ink, 0.12) });
              // Ribbons show which way the air goes
              const long = 0.14 + breeze * 1.05;
              p.line(wood, 0.018, [tx, ty + 0.06], [tx, ty - 0.12]);
              for (const [i, rise] of [-0.02, 0.05, 0.12].entries()) {
                const sag = (1 - breeze) * 0.3;
                const points: Dot[] = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => [tx + t * long * (1 - i * 0.12), ty - 0.12 + rise * 0.6 + sag * t + Math.sin(t * 9 + i * 0.9 + own[6] * 6) * 0.05 * (0.3 + t) * (0.4 + breeze) - t * breeze * 0.06]);
                p.limb(strong[wrap(i * 2 + index, strong.length)], points, [0.013, 0.02, 0.021, 0.019, 0.013, 0.004], 0.01);
              }
            });
          }
          if (own[7] < lively) draw(house, kit);
          else { // Only a jar and yesterday's cushions
            const [jx, jy] = spot(1.16, 0.3);
            house.disc(withAlpha(ink, 0.16), jx + 0.03, jy, 0.12, 0.035);
            house.blob(kit.tone(18, 0.52), [[-0.05, -0.3], [0.05, -0.3], [0.05, -0.24], [0.11, -0.13], [0.06, 0], [-0.06, 0], [-0.11, -0.13], [-0.05, -0.24]].map(([a, b]): Dot => [jx + a, jy + b]));
            for (const [k, u] of [0.3, 0.52].entries()) {
              const [cx, cy] = spot(u, 0.26);
              house.box(kit.any(k), cx - 0.1, cy - 0.09, 0.2, 0.11, 0.04);
            }
          }
          // The wall in front of everybody's feet
          house.box(wall, 0, -ledge, wide, ledge + 0.012, 0, 0);
          house.line(ink, 0.012, [0, -ledge], [0, 0.02]);
          house.line(kit.plaster, 0.036, [0, -ledge], [wide, -ledge], [spot(wide, deepness)[0], spot(wide, deepness)[1] - ledge]);
          house.line(ink, 0.011, [0, -ledge - 0.02], [wide, -ledge - 0.02]);
          house.line(ink, 0.011, [0, -ledge + 0.02], [wide, -ledge + 0.02]);
        });
        // Lamps on a string over the lane
        if (own[8] < 0.6) {
          const [a, b]: Dot[] = [[x + wide - 0.3, y + 0.34], [x + across + 0.3, y + 0.34 + (lift - 0.5) * 0.1]];
          pen.curve(ink, 0.01, [a, [(a[0] + b[0]) / 2, a[1] + 0.14], b]);
          for (const [k, t] of [0.12, 0.37, 0.63, 0.88].entries()) {
            const [lx, ly] = [mix(a[0], b[0], t), a[1] + 0.14 * (1 - (2 * t - 1) ** 2)];
            pen.disc(withAlpha(lamp, 0.24), lx, ly + 0.05, 0.09);
            pen.ball(k % 2 ? lamp : strong[wrap(k + col, strong.length)], lx, ly + 0.05, 0.034, 0.045);
          }
        }
      }
    }
    ctx.restore();
  },
};
