import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'floorSize', label: 'Floor Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dancing', label: 'Dancing', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'elegance', label: 'Elegance', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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
  dancing: number;
  elegance: number;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  /** Dark cloth for tails */
  suit: (k: number) => string;
  wears: Wear[];
}

const TALL = 0.86;

interface Who extends Partial<Wear> {
  extra?: Extras;
  size?: number;
  /** 'gown' hangs in a bell, 'spin' stands out like a plate, 'tails' is for the coat */
  dress?: 'gown' | 'spin' | 'tails';
  /** Where the hem swings to */
  swing?: number;
}

function gown(p: Pen, kit: Kit, color: string, trim: string, [x, y]: Dot, swing: number, wide: number) {
  const { look, elegance } = kit;
  const w = mix(0.19, 0.31, elegance) * (0.8 + wide * 0.2);
  const hem = mix(-0.13, -0.015, elegance);
  const at = (t: number, by: number): Dot => [mix(x, x + swing, t) + by * mix(0.075 * wide, w, t ** 0.8), mix(y - 0.045, hem, t)];
  const trace = (c: Ctx) => {
    c.moveTo(...at(0, -1));
    c.bezierCurveTo(...at(0.3, -1.25), ...at(0.7, -0.85), ...at(1, -1));
    for (let i = 0; i < 5; i++) {
      const [a, b] = [at(1, -1 + i * 0.4 + 0.2), at(1, -1 + (i + 1) * 0.4)];
      const drop = Math.sin(((i + 1) / 5) * Math.PI) * 0.035;
      c.quadraticCurveTo(a[0], a[1] + 0.05 + drop, b[0], b[1] + drop);
    }
    c.bezierCurveTo(...at(0.7, 0.85), ...at(0.3, 1.25), ...at(0, 1));
    c.closePath();
  };
  p.form(color, trace);
  p.clip(trace, () => {
    for (const by of [-0.6, 0.62]) p.facet(deep(look, color, 0.2), at(0.12, by * 0.8), at(1.1, by - 0.13), at(1.1, by + 0.13));
    p.facet(light(look, color, 0.24), at(0.12, -0.05), at(1.12, -0.2), at(1.12, 0.12));
    p.curve(trim, 0.03, [at(0.86, -1.1), [at(0.9, -0.5)[0], at(0.94, 0)[1]], [at(0.9, 0)[0], at(0.97, 0)[1]], [at(0.9, 0.5)[0], at(0.94, 0)[1]], at(0.86, 1.1)]);
  });
  p.line(trim, 0.028, at(0, -1), at(0, 1));
}

/** In a fast turn the skirt becomes a circle */
function plateSkirt(p: Pen, kit: Kit, color: string, trim: string, [x, y]: Dot, wide: number) {
  const { look, dancing, elegance } = kit;
  const r = mix(0.28, 0.45, elegance * 0.6 + dancing * 0.4);
  const cy = y + 0.12;
  p.ball(deep(look, color, 0.42), x, cy + 0.03, r * 0.95, r * 0.4);
  p.ball(light(look, trim, 0.2), x, cy + 0.01, r * 0.98, r * 0.39);
  p.ball(color, x, cy - 0.02, r, r * 0.38);
  p.stroke(trim, 0.022, (c) => c.ellipse(x, cy - 0.02, r * 0.86, r * 0.32, 0, 0, TAU));
  for (let i = 0; i < 12; i++) {
    const turn = i * 0.5236 + 0.2;
    p.stroke(deep(look, color, 0.26), 0.016, (c) => { c.moveTo(x + Math.cos(turn) * 0.08, cy - 0.05 + Math.sin(turn) * 0.03); c.quadraticCurveTo(x + Math.cos(turn + 0.3) * r * 0.5, cy - 0.04 + Math.sin(turn + 0.3) * r * 0.2, x + Math.cos(turn + 0.5) * r * 0.82, cy - 0.02 + Math.sin(turn + 0.5) * r * 0.31); });
  }
  p.poly(color, [[x - 0.075 * wide, y - 0.05], [x + 0.075 * wide, y - 0.05], [x + 0.13 * wide, cy - 0.03], [x - 0.13 * wide, cy - 0.03]], 0);
  p.line(trim, 0.028, [x - 0.074 * wide, y - 0.05], [x + 0.074 * wide, y - 0.05]);
}

function dancer(pen: Pen, kit: Kit, k: number, x: number, y: number, change: Partial<Pose>, who: Who = {}, turn = 0) {
  const { look } = kit;
  const { extra = {}, size = TALL, dress, swing = 0, ...worn } = who;
  const own = kit.wears[k % kit.wears.length];
  const cloth: Partial<Wear> = dress === 'tails' ? { cut: 'trousers', top: kit.suit(k), low: kit.suit(k), trim: look.pale, cloth: 3, shoe: look.ink } : dress ? { cut: 'skirt', top: kit.any(k), low: kit.any(k), trim: distinct(kit.any(k), [look.pale, kit.any(k + 1), look.ink], 85), beard: 0, cloth: 0 } : {};
  const wear = worn.child ? asChild(look, { ...own, ...cloth }, worn) : { ...own, child: false, ...cloth, ...worn };
  const s = size * (wear.child ? 0.8 : 1);
  const pose = posed(change);
  const { hip, neck, face, feet } = pose;
  pen.at(x, y, s, (p) => {
    if (dress === 'tails' && kit.elegance > 0.35) for (const i of [0, 1]) { // The tails fly behind
      const way = face < 0 ? 1 : -1;
      p.blob(deep(look, wear.top, 0.25), [[hip[0] + way * 0.02, hip[1] - 0.06], [hip[0] + way * (0.1 + kit.dancing * 0.05), hip[1] + 0.02], [hip[0] + way * (0.13 + kit.dancing * 0.12 + i * 0.05), hip[1] + 0.22 - i * 0.05 - kit.dancing * 0.05], [hip[0] + way * 0.03, hip[1] + 0.1]]);
    }
    drawPerson(p, wear, pose, { ...extra, torso: (q) => {
      if (dress === 'tails') for (const side of [-1, 1]) q.poly(distinct(look.pale, [kit.any(k + 1), look.ink], 100), [[face * 0.025, 0.025], [face * 0.025 + side * 0.042, 0.004], [face * 0.025 + side * 0.042, 0.046]], 0.008);
      else if (dress && kit.elegance > 0.4) for (let i = -2; i <= 2; i++) q.disc(look.pale, i * 0.017 + face * 0.01, 0.022 - Math.abs(i) * 0.008, 0.011);
      extra.torso?.(q);
    }, lap: (q) => {
      if (dress === 'gown') gown(q, kit, wear.top, wear.trim, hip, swing + ((feet[0][0] + feet[1][0]) / 2 - hip[0]) * 0.5, wear.wide);
      if (dress === 'spin') plateSkirt(q, kit, wear.top, wear.trim, hip, wear.wide);
      extra.lap?.(q);
    } });
  }, turn, false, 0.0125 / s);
}

const old = (look: Look): Partial<Wear> => ({ hair: lerpColor(look.ink, look.pale, 0.84) });

/** Two who face each other: hands high behind, one hand on the waist, one on the shoulder */
const LEADS: Partial<Pose> = { hip: [0, -0.47], neck: [0.01, -0.79], face: 0.7, hands: [[0.205, -0.85], [0.29, -0.6]], feet: [[-0.15, -0.03], [0.09, 0]], arms: [1, 1], legs: [-1, -1] };
const FOLLOWS: Partial<Pose> = { hip: [0, -0.47], neck: [0.01, -0.78], face: -0.7, hands: [[-0.28, -0.72], [-0.205, -0.85]], feet: [[-0.06, 0], [0.12, -0.03]], arms: [-1, -1], legs: [1, 1] };

const floorShade = (pen: Pen, kit: Kit, r: number, x = 0) => pen.disc(withAlpha(kit.look.ink, 0.46), x + 0.07, 0.02, r, r * 0.27);

function sparkle(pen: Pen, kit: Kit, x: number, y: number, r: number) {
  pen.poly(kit.tone(45, 0.78), Array.from({ length: 8 }, (_, i): Dot => polar(i % 2 ? r * 0.35 : r, i * 0.785, x, y)), 0.01);
}

interface Act {
  wide: number;
  draw: (pen: Pen, kit: Kit) => void;
}

/** Everybody on the floor, always in this order */
const ACTS: readonly Act[] = [
  { wide: 1.2, draw: (pen, kit) => { // A waltz as it should be
    floorShade(pen, kit, 0.46);
    dancer(pen, kit, 0, -0.18, 0, LEADS, { dress: 'tails', extra: { mood: 'smile' } });
    dancer(pen, kit, 1, 0.18, 0.02, FOLLOWS, { dress: 'gown', style: 1, swing: 0.12 * kit.dancing, extra: { mood: 'closed' } });
  } },
  { wide: 1.15, draw: (pen, kit) => { // She was asked to count to three
    const { look } = kit;
    const fur = lerpColor(kit.wood, kit.tone(28, 0.5), 0.3);
    floorShade(pen, kit, 0.44);
    pen.at(0.2, 0, 1.12, (p) => {
      for (const s of [-1, 1]) p.limb(fur, [[s * 0.08, -0.22], [s * 0.12 + 0.03 * kit.dancing, -0.04 - (s > 0 ? 0.09 * kit.dancing : 0)]], [0.08, 0.065]);
      p.limb(fur, [[-0.14, -0.5], [-0.3, -0.52], [-0.36, -0.66]], [0.07, 0.055, 0.05]);
      p.blob(fur, [[0, -0.66], [0.17, -0.5], [0.21, -0.26], [0, -0.13], [-0.21, -0.26], [-0.17, -0.5]]);
      p.disc(light(look, fur, 0.4), 0, -0.34, 0.12, 0.15);
      p.limb(fur, [[0.15, -0.5], [0.28, -0.42], [0.31, -0.56]], [0.07, 0.055, 0.05]);
      for (const s of [-1, 1]) p.ball(fur, s * 0.12, -0.88, 0.055);
      p.ball(fur, 0, -0.76, 0.155, 0.14);
      p.ball(light(look, fur, 0.5), -0.03, -0.71, 0.07, 0.055, 0, 0.008);
      p.disc(look.ink, -0.035, -0.74, 0.024, 0.017);
      for (const s of [-1, 1]) p.disc(look.ink, s * 0.055 - 0.03, -0.795, 0.014, 0.018);
      p.disc(look.ink, -0.03, -0.69, 0.012, 0.014);
      for (const s of [-1, 1]) p.poly(kit.any(1), [[0, -0.6], [s * 0.09, -0.65], [s * 0.09, -0.55]]);
      p.ball(kit.any(0), 0, -0.6, 0.022);
    });
    dancer(pen, kit, 0, -0.34, 0.02, { neck: [-0.01, -0.79], face: 0.6, hands: [[-0.16, -0.5], [0.24, -0.98]], arms: [1, 1] }, { cut: 'skirt', style: 1, beard: 0, specs: true, extra: { mood: 'open', held: [null, (p) => p.line(kit.wood, 0.018, [-0.02, 0.05], [0.04, -0.16])] } });
  } },
  { wide: 1.2, draw: (pen, kit) => { // Round like a plate
    floorShade(pen, kit, 0.5, 0.08);
    dancer(pen, kit, 1, 0.1, 0.02, { hip: [0, -0.47], neck: [0, -0.79], face: -0.3, hands: [[-0.1, -1.09], [0.3, -0.76]], feet: [[-0.04, 0], [0.06, -0.05]], arms: [-1, 1], legs: [0, 1] }, { dress: 'spin', style: 9, extra: { mood: 'laugh' } });
    dancer(pen, kit, 0, -0.29, 0, { ...LEADS, hands: [[-0.2, -0.56], [0.31, -1.08]], arms: [1, 1] }, { dress: 'tails', style: 4, extra: { mood: 'smile' } });
  } },
  { wide: 0.95, draw: (pen, kit) => { // Across the board like a knight
    const { look } = kit;
    floorShade(pen, kit, 0.24);
    dancer(pen, kit, 0, 0, 0, { hip: [0, -0.48], neck: [0.03, -0.8], face: 0.7, hands: [[-0.14, -0.5], [0.24, -0.97]], feet: [[-0.2, -0.04], [0.17, 0]], arms: [1, 1], legs: [-1, -1] }, { cut: 'trousers', top: look.pale, low: kit.suit(0), cloth: 0, trim: kit.any(0), beard: 1, style: 7, wide: 1, extra: { mood: 'closed', torso: (p) => { for (const s of [-1, 1]) p.poly(kit.any(0), [[0.02, 0.025], [0.02 + s * 0.042, 0.0], [0.02 + s * 0.042, 0.05]], 0.008); }, held: [(p) => p.poly(look.pale, [[-0.04, 0], [0.05, 0], [0.04, 0.16], [-0.03, 0.15]], 0.01), (p) => {
      p.ball(kit.steel, 0, -0.045, 0.21, 0.032);
      for (const [i, a] of [-0.11, 0, 0.11].entries()) { p.line(look.pale, 0.014, [a, -0.06], [a, -0.13]); p.poly(light(look, kit.any(i), 0.2), [[a - 0.035, -0.22], [a + 0.035, -0.22], [a + 0.02, -0.12], [a - 0.02, -0.12]], 0.009); }
    }] } });
  } },
  { wide: 1.1, draw: (pen, kit) => { // Nobody dances better than these two
    const { look } = kit;
    floorShade(pen, kit, 0.44);
    dancer(pen, kit, 0, -0.14, 0, { ...LEADS, neck: [0.04, -0.77], nod: 0.12, hands: [[0.17, -0.8], [0.26, -0.58]] }, { ...old(look), dress: 'tails', style: 6, beard: 1, extra: { mood: 'closed' } });
    dancer(pen, kit, 1, 0.15, 0.02, { ...FOLLOWS, neck: [-0.03, -0.75], nod: -0.12, hands: [[-0.24, -0.68], [-0.17, -0.8]] }, { ...old(look), dress: 'gown', style: 1, specs: true, wide: 1.3, swing: 0.1 * kit.dancing, extra: { mood: 'closed' } });
    for (const [x, y, r] of [[-0.42, -1.0, 0.055], [0.42, -1.04, 0.07], [0.5, -0.82, 0.04]]) sparkle(pen, kit, x, y, r);
  } },
  { wide: 1.15, draw: (pen, kit) => { // He sees mostly her belt
    floorShade(pen, kit, 0.42);
    dancer(pen, kit, 1, 0.14, 0, { ...FOLLOWS, nod: -0.2, hands: [[-0.26, -0.55], [-0.29, -0.62]] }, { dress: 'gown', size: 1.08, wide: 0.95, style: 8, swing: 0.1 * kit.dancing, extra: { mood: 'smile' } });
    dancer(pen, kit, 0, -0.26, 0.03, { ...LEADS, nod: -0.25, hands: [[0.12, -1.09], [0.3, -0.74]] }, { dress: 'tails', size: 0.62, wide: 1.6, beard: 1, extra: { mood: 'laugh' } });
  } },
  { wide: 1.2, draw: (pen, kit) => { // Two gowns need more room
    floorShade(pen, kit, 0.54);
    dancer(pen, kit, 0, -0.21, 0, { ...LEADS, hands: [[0.243, -0.86], [0.3, -0.66]] }, { dress: 'gown', style: 4, swing: -0.1 * kit.dancing, extra: { mood: 'laugh' } });
    dancer(pen, kit, 1, 0.21, 0.02, { ...FOLLOWS, hands: [[-0.3, -0.66], [-0.243, -0.86]] }, { dress: 'gown', style: 5, wide: 1.4, swing: 0.1 * kit.dancing, extra: { mood: 'smile' } });
  } },
  { wide: 1.2, draw: (pen, kit) => { // Four wheels turn best
    const { look } = kit;
    floorShade(pen, kit, 0.46);
    dancer(pen, kit, 0, -0.27, 0, { ...LEADS, neck: [0.04, -0.78], hands: [[-0.24, -0.62], [0.28, -0.88]], arms: [1, 1] }, { dress: 'tails', beard: 2, extra: { mood: 'smile' } });
    pen.box(kit.any(2), 0.37, -0.48, 0.05, 0.28, 0.02);
    dancer(pen, kit, 1, 0.24, 0.03, { hip: [0, -0.35], neck: [0, -0.66], face: -0.5, hands: [[-0.31, -0.98], [0.3, -0.84]], feet: [[-0.26, -0.08], [-0.2, -0.07]], arms: [-1, 1], legs: [1, 1] }, { dress: 'tails', cut: 'dress', top: kit.any(1), trim: look.pale, cloth: 2, style: 2, beard: 0, extra: { mood: 'laugh' } });
    pen.arc(look.ink, 0.045, 0.27, -0.16, 0.17, 0, TAU);
    pen.arc(kit.steel, 0.022, 0.27, -0.16, 0.17, 0, TAU);
    for (let i = 0; i < 5; i++) pen.line(kit.steel, 0.01, polar(0.16, i * 0.628, 0.27, -0.16), polar(-0.16, i * 0.628, 0.27, -0.16));
  } },
  { wide: 1.35, draw: (pen, kit) => { // Trust
    const { look } = kit;
    floorShade(pen, kit, 0.5);
    dancer(pen, kit, 1, 0.16, 0.02, { hip: [-0.02, -0.44], neck: [0.27, -0.58], face: -0.3, nod: 0.35, hands: [[0.04, -0.82], [0.54, -0.46]], feet: [[-0.16, 0], [-0.03, 0]], arms: [1, 1], legs: [1, 1] }, { dress: 'gown', style: 2, wide: 1, swing: -0.16, extra: { mood: 'laugh', hat: (p) => p.ball(kit.any(2), -0.7, -0.6, 0.3, 0.26, 0, 0.08) } });
    dancer(pen, kit, 0, -0.18, 0, { hip: [-0.04, -0.45], neck: [0.13, -0.74], face: 0.7, nod: 0.2, hands: [[0.36, -0.88], [0.4, -0.56]], feet: [[-0.24, 0], [0.1, 0.01]], arms: [1, 1], legs: [-1, -1] }, { dress: 'tails', style: 8, extra: { mood: 'smile', torso: (p) => p.ball(kit.any(0), 0.05, 0.1, 0.024) } });
    if (look.single) sparkle(pen, kit, 0.5, -0.9, 0.05);
  } },
  { wide: 1, draw: (pen, kit) => { // On his shoes she knows every step
    const { look } = kit;
    floorShade(pen, kit, 0.32);
    dancer(pen, kit, 0, -0.1, 0, { ...LEADS, neck: [0.05, -0.76], nod: 0.25, hands: [[0.16, -0.5], [0.21, -0.53]], arms: [1, 1], feet: [[-0.1, 0], [0.13, 0]] }, { ...old(look), dress: 'tails', wide: 1.5, beard: 2, style: 6, extra: { mood: 'laugh' } });
    dancer(pen, kit, 1, 0.17, -0.02, { ...FOLLOWS, nod: -0.2, hands: [[-0.21, -0.74], [-0.16, -0.72]], feet: [[-0.12, 0], [0.0, 0]] }, { child: true, dress: 'gown', style: 3, size: 0.72, extra: { mood: 'laugh' } });
  } },
  { wide: 1.15, draw: (pen, kit) => { // In step since the first evening
    floorShade(pen, kit, 0.38);
    dancer(pen, kit, 0, -0.17, 0, LEADS, { dress: 'tails', style: 7, beard: 0, extra: { mood: 'closed' } });
    dancer(pen, kit, 3, 0.19, 0.02, { ...FOLLOWS, feet: [[-0.09, 0], [0.17, -0.03]] }, { dress: 'tails', style: 0, beard: 2, wide: 1.3, extra: { mood: 'smile' } });
  } },
  { wide: 1.05, draw: (pen, kit) => { // The coat stand never says no
    const { look } = kit;
    floorShade(pen, kit, 0.36);
    pen.at(0.2, 0, 1, (p) => {
      for (const s of [-1, 0.3, 1]) p.line(kit.wood, 0.03, [0, -0.1], [s * 0.15, 0.01]);
      p.line(kit.wood, 0.04, [0, -0.08], [0, -0.98]);
      for (const s of [-1, 1]) p.curve(kit.wood, 0.028, [[0, -0.84], [s * 0.12, -0.84], [s * 0.15, -0.95]]);
      p.blob(kit.any(2), [[-0.13, -0.8], [0.13, -0.8], [0.18, -0.36], [0, -0.32], [-0.17, -0.36]]);
      p.line(look.pale, 0.02, [0, -0.78], [0, -0.38]);
      p.at(0, -0.86, 0.12, (q) => HATS.straw(kit.tone(45, 0.74), kit.any(0))(q), 0.1);
    }, 0.2 * kit.dancing);
    dancer(pen, kit, 0, -0.18, 0.02, { ...LEADS, hands: [[0.24, -0.84], [0.28, -0.6]] }, { dress: 'tails', style: 6, beard: 0, wide: 1, extra: { mood: 'closed' } });
  } },
  { wide: 1.15, draw: (pen, kit) => { // His arms just reach
    const { look } = kit;
    floorShade(pen, kit, 0.5);
    dancer(pen, kit, 0, -0.24, 0, { ...LEADS, hands: [[0.255, -0.86], [0.32, -0.64]] }, { dress: 'tails', wide: 0.9, specs: true, style: 4, beard: 0, extra: { mood: 'smile' } });
    dancer(pen, kit, 1, 0.19, 0.02, { ...FOLLOWS, hands: [[-0.3, -0.72], [-0.2, -0.86]] }, { dress: 'gown', wide: 1.8, style: 0, swing: 0.1 * kit.dancing, extra: { mood: 'laugh', hat: HATS.scarf(kit.any(3), look.pale) } });
  } },
  { wide: 0.95, draw: (pen, kit) => { // Her shoes have the evening off
    const { look } = kit;
    floorShade(pen, kit, 0.32);
    pen.box(kit.any(2), -0.16, -0.68, 0.32, 0.38, [0.12, 0.12, 0, 0]);
    for (const x of [-0.14, 0.14]) pen.line(kit.wood, 0.035, [x, -0.26], [x, 0.01]);
    dancer(pen, kit, 0, 0, 0.01, { hip: [0, -0.36], neck: [0, -0.67], face: 0.2, hands: [[-0.12, -0.46], [0.19, -0.6]], feet: [[-0.09, -0.02], [0.12, -0.05]], arms: [1, 1], legs: [0, 0] }, { dress: 'gown', style: 9, extra: { mood: 'smile', held: [(p) => { p.ball(look.pale, 0.03, 0, 0.09, 0.025); p.poly(kit.tone(350, 0.66), [[-0.03, -0.02], [0.09, -0.02], [0.07, -0.1], [-0.02, -0.08]], 0.01); }, (p) => p.line(kit.steel, 0.014, [-0.02, 0.04], [-0.01, -0.08])] } });
    for (const x of [0.27, 0.37]) pen.poly(kit.any(1), [[x - 0.04, 0.03], [x + 0.05, 0.03], [x + 0.03, 0.0], [x - 0.02, -0.02], [x - 0.04, -0.04]], 0.01);
  } },
  { wide: 1.75, draw: (pen, kit) => { // The band has a small stage
    const { look } = kit;
    pen.disc(withAlpha(look.ink, 0.46), 0.07, 0.07, 0.84, 0.16);
    const stage = kit.any(3);
    pen.box(deep(look, stage, 0.35), -0.78, -0.1, 1.56, 0.17, 0.02);
    for (let i = 0; i < 8; i++) pen.arc(kit.tone(45, 0.74), 0.016, -0.68 + i * 0.194, -0.06, 0.09, 0.15, Math.PI - 0.15);
    pen.poly(stage, [[-0.78, -0.09], [-0.68, -0.23], [0.68, -0.23], [0.78, -0.09]]);
    dancer(pen, kit, 0, -0.46, -0.13, { face: 0.4, nod: 0.25, hands: [[-0.2, -0.76], [0.08, -0.6]], arms: [-1, -1] }, { dress: 'tails', size: 0.8, extra: { mood: 'closed' } });
    pen.at(-0.54, -0.74, 1, (p) => { p.ball(kit.wood, 0.02, 0, 0.07, 0.045); p.ball(kit.wood, -0.05, 0.01, 0.05, 0.036); p.line(look.ink, 0.018, [0.02, 0], [-0.14, 0.05]); p.line(look.pale, 0.013, [0.12, 0.1], [-0.06, -0.13]); }, 0);
    dancer(pen, kit, 1, 0.02, -0.13, { hip: [0, -0.34], neck: [0, -0.66], hands: [[-0.13, -0.56], [0.2, -0.36]], feet: [[-0.17, 0], [0.17, 0]], arms: [-1, -1], legs: [1, -1] }, { dress: 'gown', size: 0.84, style: 5, extra: { mood: 'closed' } });
    pen.at(0.03, -0.17, 1, (p) => { p.line(kit.wood, 0.035, [0, -0.28], [-0.13, -0.68]); p.blob(kit.wood, [[0, -0.36], [0.1, -0.3], [0.07, -0.2], [0.13, -0.08], [0, 0], [-0.13, -0.08], [-0.07, -0.2], [-0.1, -0.3]]); p.line(look.ink, 0.012, [-0.06, -0.46], [0, -0.06]); p.line(look.pale, 0.014, [-0.16, -0.18], [0.24, -0.15]); });
    dancer(pen, kit, 2, 0.48, -0.13, { face: -0.4, hands: [[-0.09, -0.62], [0.06, -0.52]], arms: [1, -1] }, { dress: 'tails', size: 0.8, wide: 1.6, style: 6, extra: { mood: 'laugh', lap: (p) => { p.ball(kit.any(0), 0.0, -0.58, 0.14, 0.13); for (let i = -2; i <= 2; i++) p.line(look.pale, 0.014, [i * 0.03, -0.69], [i * 0.03, -0.47]); p.box(kit.any(1), -0.17, -0.7, 0.06, 0.24, 0.012); p.box(kit.any(1), 0.11, -0.7, 0.06, 0.24, 0.012); } } });
  } },
  { wide: 0.75, draw: (pen, kit) => { // A column with somebody who only came for the biscuits
    const { look } = kit;
    const stone = lerpColor(look.pale, kit.any(1), 0.16);
    pen.disc(withAlpha(look.ink, 0.46), 0.1, 0.02, 0.32, 0.09);
    pen.box(deep(look, stone, 0.2), -0.24, -0.1, 0.48, 0.13, 0.015);
    pen.box(stone, -0.2, -0.17, 0.4, 0.08, 0.03);
    pen.box(stone, -0.155, -1.12, 0.31, 0.96);
    for (const x of [-0.08, 0, 0.08]) pen.line(deep(look, stone, 0.26), 0.02, [x, -1.08], [x, -0.2]);
    pen.flat(withAlpha(look.ink, 0.16), 0.06, -1.12, 0.095, 0.96);
    pen.box(kit.tone(45, 0.7), -0.21, -1.2, 0.42, 0.09, 0.02);
    for (const s of [-1, 1]) pen.ball(kit.tone(45, 0.7), s * 0.2, -1.14, 0.055);
    const fur = lerpColor(look.ink, look.pale, 0.24);
    pen.at(0.27, 0.05, 1, (p) => { p.limb(fur, [[-0.06, -0.02], [-0.16, 0], [-0.18, -0.08]], [0.018, 0.016, 0.012]); p.blob(fur, [[-0.08, 0], [-0.06, -0.12], [0, -0.19], [0.07, -0.12], [0.08, 0]]); p.poly(fur, [[-0.055, -0.23], [-0.05, -0.31], [0, -0.26]]); p.poly(fur, [[0.02, -0.26], [0.065, -0.31], [0.07, -0.23]]); p.ball(fur, 0.01, -0.21, 0.07, 0.06); for (const x of [-0.015, 0.035]) p.disc(kit.tone(55, 0.8), x, -0.215, 0.013); p.poly(kit.any(0), [[0, -0.14], [-0.05, -0.17], [-0.05, -0.11]], 0.008); p.poly(kit.any(0), [[0, -0.14], [0.05, -0.17], [0.05, -0.11]], 0.008); });
  } },
];

const TOTAL = ACTS.reduce((sum, act) => sum + act.wide, 0);

// scheme-mode: semantic — ink and pale make the checks, foregrounds are gowns, tails and light
export const checkeredBallroomDancers: PatternGenerator = {
  name: 'checkered-ballroom-dancers',
  displayName: 'Checkered Ballroom Dancers',
  description:
    'A ball on black and white checks: gowns turn into circles, tails fly, and the oldest pair is the best of all. A teacher counts to three for a bear, one man leads the coat stand, and the waiter crosses the floor like a chess piece.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const floorSize = getParam(options, paramDefs, 'floorSize');
    const dancing = getParam(options, paramDefs, 'dancing');
    const elegance = getParam(options, paramDefs, 'elegance');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.325, 95);
    const [slideX, slideY, shift, firstLight] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0125);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const level = (color: string) => Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)));
    const strong = colors.map((color) => toned(look, color, Math.max(night ? 0.52 : 0.44, Math.min(0.7, level(color)))));
    const wood = single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 28, 0.56), near(look, 20, 0.44), 0.4);
    const warm = single ? pale : near(look, 45, 0.8);

    // The checks lie on their corners, seen from the balcony
    const [tileX, tileY] = [0.98 * floorSize, 0.56 * floorSize];
    const [white, black] = [lerpColor(pale, ink, night ? 0.24 : 0.03), lerpColor(ink, pale, night ? 0.06 : 0.13)];
    pen.flat(white, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let j = Math.floor(-halfY / tileY) - 2; j * tileY < halfY + tileY * 2; j++) for (let i = Math.floor(-halfX / tileX) - 2; i * tileX < halfX + tileX * 2; i++) {
      const [x, y] = [(i + slideX) * tileX, (j + slideY) * tileY];
      pen.facet(black, [x, y - tileY / 2], [x + tileX / 2, y], [x, y + tileY / 2], [x - tileX / 2, y]);
      pen.line(lerpColor(black, pale, 0.16), 0.014, [x - tileX * 0.36, y - tileY * 0.03], [x - tileX * 0.03, y - tileY * 0.36]);
      pen.line(lerpColor(white, ink, 0.12), 0.012, [x + tileX * 0.14, y - tileY * 0.47], [x + tileX * 0.47, y - tileY * 0.14]);
    }
    // Light of the chandeliers
    const lamp = 2.5;
    for (let j = Math.floor(-halfY / 1.5) - 2; j * 1.5 < halfY + 3; j++) for (let i = Math.floor(-halfX / lamp) - 2; i * lamp < halfX + lamp * 2; i++) {
      const [x, y] = [(i + firstLight + wrap(j, 2) * 0.5) * lamp, (j + slideY) * 1.5];
      for (const r of [0.86, 0.62]) pen.disc(withAlpha(warm, night ? 0.13 : 0.24), x, y, r, r * 0.5);
      for (let k = 0; k < 10; k++) { const [a, b] = polar(1, k * 0.628, 0, 0); pen.disc(withAlpha(warm, 0.55), x + a * 0.98, y + b * 0.49, 0.03, 0.019); }
    }

    const step = 0.94;
    for (let row = Math.floor(-halfY / step) - 1; (row + slideY) * step < halfY + 1.3; row++) {
      const y = (row + slideY) * step + 0.3;
      const start = wrap(slideX + shift * 0.1, 1) * TOTAL + row * TOTAL * 0.39;
      for (let round = Math.floor((-halfX - 1 - start) / TOTAL) - 1; round * TOTAL + start < halfX + 1; round++) {
        let x = round * TOTAL + start;
        for (const [k, act] of ACTS.entries()) {
          const middle = x + act.wide / 2;
          x += act.wide;
          if (Math.abs(middle) > halfX + act.wide * 0.6) continue;
          const own = rolls(placeAt(round * ACTS.length + k, row), 4);
          const turn = Math.floor(own[0] * strong.length);
          const kit: Kit = {
            look, wood, dancing, elegance,
            steel: lerpColor(ink, pale, 0.76),
            any: (m) => strong[wrap(m + turn, strong.length)],
            tone: (h, l) => near(look, h, l),
            suit: (m) => toned(look, strong[wrap(m * 2 + turn + 1, strong.length)], night ? 0.36 : 0.26),
            wears: [0, 1, 2, 3].map((w) => wearOf(look, wearAt(round * ACTS.length + k, row, w), black, strong)),
          };
          pen.at(middle, y + (own[1] - 0.5) * 0.12, 1, (p) => act.draw(p, kit), (own[2] - 0.5) * 0.12 * dancing * (act.wide > 1.5 || act.wide < 0.8 ? 0 : 1));
        }
      }
    }
    ctx.restore();
  },
};
