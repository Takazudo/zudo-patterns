import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'castleSize', label: 'Castle Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bounce', label: 'Bounce', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'jumpers', label: 'Jumpers', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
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

interface Kit {
  look: Look;
  sky: string;
  grass: string;
  wood: string;
  /** Bright rubber */
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  wears: Wear[];
  /** Is there somebody at this place? */
  here: (k: number) => boolean;
  bounce: number;
}

/** A tube full of air: pinched at its seams, with a shade below or on the right and light on the other side. Draw it upwards or to the right. */
function puff(pen: Pen, color: string, points: readonly Dot[], widths: readonly number[], seams: number) {
  const { look, ctx } = pen;
  const steps = Math.max(4, Math.ceil((seams * 7) / (points.length - 1)));
  const raw = sampleLimb(points, widths, steps);
  const last = raw.length - 1;
  const spots = raw.map(([x, y, w], i): [number, number, number, number] => {
    const [a, b] = [raw[Math.max(0, i - 1)], raw[Math.min(last, i + 1)]];
    const swell = Math.abs(Math.sin((i / last) * Math.PI * seams));
    return [x, y, w * (0.84 + 0.16 * Math.min(1, swell * 1.7)), Math.atan2(b[1] - a[1], b[0] - a[0])];
  });
  const at = ([x, y, w, turn]: readonly [number, number, number, number], share: number): Dot => [x - Math.sin(turn) * w * share, y + Math.cos(turn) * w * share];
  const outline = (c: Ctx) => {
    c.moveTo(...at(spots[0], -1));
    for (const spot of spots) c.lineTo(...at(spot, -1));
    const end = spots[last];
    c.arc(end[0], end[1], end[2], end[3] - Math.PI / 2, end[3] + Math.PI / 2);
    for (let i = last; i >= 0; i--) c.lineTo(...at(spots[i], 1));
    const start = spots[0];
    c.arc(start[0], start[1], start[2], start[3] + Math.PI / 2, start[3] + Math.PI * 1.5);
    c.closePath();
  };
  pen.form(color, outline);
  pen.clip(outline, () => {
    pen.facet(deep(look, color, 0.24), ...spots.map((spot) => at(spot, 0.42)), ...spots.map((spot) => at(spot, 1.1)).reverse());
  });
  for (let k = 0; k <= seams; k++) {
    const i = Math.round((k / seams) * last);
    if (k > 0 && k < seams) {
      const spot = spots[i];
      const bow = spot[2] * 0.3;
      ctx.lineCap = 'round';
      pen.curve(deep(look, color, 0.46), 0.011, [at(spot, -1), [spot[0] + Math.cos(spot[3]) * bow, spot[1] + Math.sin(spot[3]) * bow], at(spot, 1)]);
    }
    if (k < seams) {
      const [from, to] = [Math.round(((k + 0.26) / seams) * last), Math.round(((k + 0.74) / seams) * last)];
      if (to > from) pen.line(light(look, color, 0.62), Math.min(0.05, spots[from][2] * 0.26), ...spots.slice(from, to + 1).map((spot) => at(spot, -0.52)));
    }
  }
}

/** A round roof full of air on top of a bent tower */
function roof(pen: Pen, kit: Kit, k: number, at: Dot, turn: number, r: number, flag = true) {
  const { look } = kit;
  pen.at(at[0], at[1], r, (p) => {
    const color = kit.any(k);
    if (flag) {
      p.line(look.ink, 0.09, [0, -2.2], [0, -3]);
      p.poly(kit.any(k + 2), [[0, -3], [1.05, -2.72], [0, -2.42]]);
    }
    p.blob(color, [[-1.5, 0.05], [-1.02, -0.8], [-0.5, -1.5], [0, -2.3], [0.5, -1.5], [1.02, -0.8], [1.5, 0.05], [0, 0.34]]);
    p.facet(deep(look, color, 0.24), [0.1, -2.1], [0.46, -1.5], [0.98, -0.8], [1.42, 0.0], [0.7, 0.2], [0.56, -0.7]);
    for (const x of [-0.62, 0.5]) p.curve(deep(look, color, 0.46), 0.07, [[0, -2.1], [x * 0.62, -1.1], [x, 0.18]]);
    p.curve(light(look, color, 0.62), 0.2, [[-0.52, -1.1], [-0.82, -0.66], [-1.04, -0.2]]);
  }, turn, false, pen.rim / r);
}

/** A tower that bends under too much fun */
function tower(pen: Pen, kit: Kit, k: number, points: readonly Dot[], r: number, seams: number, flag = true) {
  const [a, b] = [points[points.length - 2], points[points.length - 1]];
  const turn = Math.atan2(b[0] - a[0], a[1] - b[1]);
  puff(pen, kit.any(k), points, points.map(() => r), seams);
  pen.at(b[0], b[1], 1, (p) => {
    puff(p, kit.any(k + 1), [[-r * 1.25, 0], [r * 1.25, 0]], [r * 0.55, r * 0.55], 4);
    roof(p, kit, k + 3, [0, -r * 0.6], 0, r * 0.92, flag);
  }, turn);
}

/** The mattress: a row of fat pillows in front and a soft floor behind them */
function mattress(pen: Pen, kit: Kit, k: number, w: number, h: number, back = 0.24) {
  const { look } = kit;
  const floor = light(look, kit.any(k + 2), 0.34);
  pen.poly(floor, [[-w / 2, -h], [w / 2, -h], [w / 2 - 0.1, -h - back], [-w / 2 + 0.1, -h - back]]);
  for (const t of [0.34, 0.68]) pen.line(deep(look, floor, 0.3), 0.01, [-w / 2 + 0.1 * t, -h - back * t], [w / 2 - 0.1 * t, -h - back * t]);
  const n = Math.round(w / 0.27);
  const s = w / n;
  for (let i = 0; i < n; i++) puff(pen, kit.any(k + (i % 2)), [[-w / 2 + (i + 0.5) * s, -s * 0.46], [-w / 2 + (i + 0.5) * s, -h + s * 0.2]], [s * 0.5, s * 0.5], 1);
}

/** Tubes side by side, as a wall */
function wall(pen: Pen, kit: Kit, k: number, x0: number, x1: number, y: number, h: number, lean = 0, r = 0.13) {
  const n = Math.max(2, Math.round((x1 - x0) / (r * 1.8)));
  const s = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    const x = x0 + (i + 0.5) * s;
    puff(pen, kit.any(k + (i % 2)), [[x, y], [x + lean * 0.3, y - h * 0.55], [x + lean, y - h - (i % 2 ? 0 : 0.1)]], [s * 0.54, s * 0.54, s * 0.54], 4);
  }
}

type Jump = 'star' | 'tuck' | 'split' | 'swim' | 'sit' | 'land' | 'fall' | 'run' | 'dance';

const JUMPS: Record<Jump, Pose> = {
  star: posed({ hands: [[-0.25, -1.04], [0.25, -1.04]], feet: [[-0.27, -0.16], [0.27, -0.16]], arms: [1, -1], legs: [0, 0] }),
  tuck: posed({ hip: [-0.03, -0.42], neck: [0.05, -0.7], hands: [[0.15, -0.44], [0.17, -0.42]], feet: [[0.1, -0.24], [0.14, -0.22]], face: 0.6, arms: [1, -1], legs: [-1, -1] }),
  split: posed({ hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.29, -0.64], [0.29, -0.64]], feet: [[-0.38, -0.54], [0.38, -0.54]], arms: [1, -1], legs: [0, 0] }),
  swim: posed({ hands: [[-0.1, -1.08], [0.16, -1.08]], feet: [[-0.1, -0.02], [0.12, -0.1]], face: 0.5, legs: [0, 1] }),
  sit: posed({ hip: [0, -0.24], neck: [-0.03, -0.55], hands: [[-0.24, -0.78], [0.22, -0.78]], feet: [[0.28, -0.24], [0.34, -0.2]], face: 0.4, arms: [1, -1], legs: [-1, -1] }),
  land: posed({ hip: [0, -0.32], neck: [0.05, -0.62], hands: [[-0.2, -0.72], [0.28, -0.66]], feet: [[-0.12, 0], [0.12, 0]], face: 0.4, arms: [1, 1], legs: [-1, -1] }),
  fall: posed({ hip: [0, -0.44], neck: [-0.05, -0.74], hands: [[-0.31, -0.92], [0.2, -0.96]], feet: [[0.13, -0.13], [0.33, -0.36]], face: 0.3, arms: [1, -1], legs: [-1, -1] }),
  run: posed({ neck: [0.05, -0.77], hands: [[-0.16, -0.6], [0.2, -0.66]], feet: [[-0.24, -0.12], [0.18, 0]], face: 0.7, arms: [-1, -1], legs: [-1, -1] }),
  dance: posed({ neck: [-0.03, -0.77], hands: [[-0.26, -0.94], [0.24, -0.66]], feet: [[-0.04, 0], [0.24, -0.24]], face: 0.2, arms: [1, -1], legs: [0, -1] }),
};

interface Who extends Partial<Wear> {
  mood?: Mood;
  hat?: (pen: Pen) => void;
  held?: Extras['held'];
  lap?: Extras['lap'];
  size?: number;
  mirror?: boolean;
  /** Boots or shoes stay on */
  shod?: boolean;
}

/** Somebody at a place. Up in the air everything goes higher with more bounce. */
function jumper(pen: Pen, kit: Kit, k: number, x: number, ground: number, up: number, jump: Jump | Pose, turn = 0, who: Who = {}) {
  if (up > 0 && !kit.here(k)) return;
  const { mood = up > 0 ? 'laugh' : 'smile', hat, held, lap, size = 0.62, mirror = false, shod = false, ...change } = who;
  const base = kit.wears[k % kit.wears.length];
  const sock = shod ? {} : { shoe: distinct(base.low, [kit.any(k), kit.any(k + 3), kit.look.pale], 80) };
  const wear = change.child ? asChild(kit.look, { ...base, ...sock }, change) : { ...base, child: false, ...sock, ...change };
  const s = size * (wear.child ? 0.8 : 1);
  const y = ground - up * mix(0.3, 1, kit.bounce);
  pen.at(x, y, s, (p) => p.at(0, -0.46, 1, (q) => q.at(0, 0.46, 1, (z) => drawPerson(z, wear, typeof jump === 'string' ? JUMPS[jump] : jump, { mood, hat, held, lap })), turn), 0, mirror, 0.0125 / s);
}

const old = (look: Look): Partial<Wear> => ({ hair: lerpColor(look.ink, look.pale, 0.8), child: false });

/** Everybody left their shoes here */
function shoes(pen: Pen, kit: Kit, x: number, y: number, pairs: number) {
  const { look } = kit;
  const mat = kit.any(3);
  pen.poly(deep(look, mat, 0.2), [[x - 0.05, y - 0.08], [x + pairs * 0.17 + 0.02, y - 0.08], [x + pairs * 0.17 + 0.06, y + 0.05], [x - 0.09, y + 0.05]]);
  for (let i = 0; i < pairs; i++) for (const side of [0, 1]) {
    const color = distinct(mat, [kit.any(i * 2 + 1), kit.any(i + 2), look.pale], 80);
    const [a, b] = [x + 0.035 + i * 0.17 + side * 0.062, y - 0.02 + (i % 3) * 0.008 + side * 0.006];
    pen.blob(color, [[a - 0.02, b - 0.036], [a + 0.012, b - 0.05], [a + 0.026, b - 0.01], [a + 0.024, b + 0.026], [a, b + 0.036], [a - 0.022, b + 0.022]]);
    pen.disc(look.ink, a + 0.002, b - 0.026, 0.013, 0.012);
    if (i % 2) pen.line(look.pale, 0.008, [a - 0.012, b + 0.004], [a + 0.014, b + 0.002]);
  }
}

function rope(pen: Pen, kit: Kit, a: Dot, b: Dot) {
  pen.line(lerpColor(kit.look.ink, kit.wood, 0.3), 0.013, a, b);
  pen.poly(kit.wood, [[b[0] - 0.02, b[1] - 0.05], [b[0] + 0.02, b[1] - 0.05], [b[0] + 0.006, b[1] + 0.04], [b[0] - 0.006, b[1] + 0.04]]);
}

const eye = (pen: Pen, look: Look, x: number, y: number, r: number, dx = 0.3) => {
  pen.ball(look.pale, x, y, r);
  pen.disc(look.ink, x + r * dx, y + r * 0.1, r * 0.52);
  pen.disc(look.pale, x + r * (dx - 0.16), y - r * 0.14, r * 0.17);
};

type Place = { wide: number; shade: number; draw: (pen: Pen, kit: Kit) => void };

/** The row of castles, always in this order */
const PLACES: readonly Place[] = [
  { // Four towers and the grandparents
    wide: 2.9,
    shade: 1.35,
    draw: (pen, kit) => {
      const { look } = kit;
      const b = mix(0.3, 1, kit.bounce);
      rope(pen, kit, [-0.7, -1.3], [-1.44, 0.02]);
      rope(pen, kit, [0.95, -1.3], [1.46, 0.02]);
      tower(pen, kit, 1, [[-0.66, -0.4], [-0.7, -0.86], [-0.6 + 0.1 * b, -1.26]], 0.14, 5);
      tower(pen, kit, 2, [[0.66, -0.4], [0.72, -0.86], [0.66 + 0.16 * b, -1.24]], 0.14, 5);
      wall(pen, kit, 0, -0.62, 0.62, -0.44, 0.44);
      mattress(pen, kit, 0, 2.3, 0.34);
      jumper(pen, kit, 0, -0.3, -0.46, 0, 'land', 0, { child: true, mood: 'open' });
      jumper(pen, kit, 1, 0.32, -0.46, 0, 'land', 0, { mirror: true, mood: 'laugh' });
      jumper(pen, kit, 2, -0.04, -0.5, 0.4, 'tuck', 0.3, { child: true });
      tower(pen, kit, 0, [[-1.02, -0.22], [-1.1, -0.72], [-0.98, -1.14], [-0.98 + 0.34 * b, -1.42]], 0.18, 6);
      tower(pen, kit, 3, [[1.02, -0.22], [1.08, -0.7], [1.16, -1.12], [1.12 - 0.28 * b, -1.48]], 0.18, 6);
      jumper(pen, kit, 3, -0.16, -0.5, 1.3, 'star', -0.22, { ...old(look), cut: 'dress', style: 1, specs: true, beard: 0 });
      jumper(pen, kit, 4, 0.32, -0.5, 0.94, 'split', 0.16, { ...old(look), cut: 'trousers', style: 6, beard: 1 });
      shoes(pen, kit, -0.62, 0.17, 7);
    },
  },
  { // Not in there, please
    wide: 1.12,
    shade: 0.42,
    draw: (pen, kit) => {
      const { look, wood, tone } = kit;
      pen.box(wood, -0.03, -0.66, 0.06, 0.68, 0.01);
      pen.ball(look.pale, 0, -0.74, 0.2);
      pen.blob(tone(28, 0.4), [[-0.1, -0.68], [-0.11, -0.76], [-0.05, -0.83], [0.04, -0.82], [0.08, -0.74], [0.14, -0.7], [0.08, -0.67]], 0.008);
      for (let i = 0; i < 6; i++) pen.line(look.ink, 0.01, [-0.08 + i * 0.022, -0.78 - Math.sin(i * 0.6) * 0.03], [-0.12 + i * 0.026, -0.83 - Math.sin(i * 0.6) * 0.035]);
      const red = tone(5, 0.48);
      pen.arc(red, 0.04, 0, -0.74, 0.18, 0, TAU);
      pen.line(red, 0.04, [-0.125, -0.865], [0.125, -0.615]);
      jumper(pen, kit, 1, 0.36, 0.02, 0, posed({ face: -0.7, nod: -0.12, hands: [[0.0, -0.5], [0.22, -0.62]], arms: [1, -1] }), 0, { mood: 'sour', hat: HATS.cap(kit.any(2), -1), shod: true, size: 0.72, cut: 'trousers' });
      pen.at(-0.34, 0.07, 1.15, (p) => { // He even brought socks
        const coat = tone(28, 0.34);
        for (let i = 0; i < 13; i++) {
          const t = -2.7 + i * 0.25;
          p.poly(i % 2 ? coat : light(look, coat, 0.35), [[-0.02 + Math.cos(t - 0.12) * 0.13, -0.18 + Math.sin(t - 0.12) * 0.15], [-0.04 + Math.cos(t) * 0.235, -0.2 + Math.sin(t) * 0.25], [-0.02 + Math.cos(t + 0.12) * 0.13, -0.18 + Math.sin(t + 0.12) * 0.15]].map(([x, y]): Dot => [x - 0.03, y]));
        }
        p.ball(light(look, coat, 0.6), 0, -0.16, 0.125, 0.16);
        p.blob(light(look, coat, 0.6), [[-0.09, -0.3], [-0.02, -0.4], [0.08, -0.36], [0.19, -0.27], [0.08, -0.22], [-0.04, -0.22]]);
        p.disc(look.ink, 0.195, -0.275, 0.022);
        p.disc(look.ink, 0.075, -0.312, 0.015);
        p.arc(look.ink, 0.01, 0.11, -0.225, 0.028, 1.15 * Math.PI, 1.9 * Math.PI);
        for (const x of [-0.06, 0.07]) {
          p.box(kit.any(1), x - 0.03, -0.055, 0.06, 0.05, 0.02);
          p.box(kit.any(1), x - 0.03, -0.022, 0.1, 0.04, 0.02);
          p.line(look.pale, 0.012, [x - 0.026, -0.034], [x + 0.026, -0.034]);
        }
        p.limb(light(look, coat, 0.6), [[0.05, -0.17], [0.13, -0.13], [0.18, -0.18]], [0.024, 0.02, 0.018]);
      });
    },
  },
  { // Down the tongue of the dragon
    wide: 3.3,
    shade: 1.5,
    draw: (pen, kit) => {
      const { look, tone } = kit;
      const skin = kit.any(1);
      const wing = kit.any(3);
      for (let i = 0; i < 4; i++) puff(pen, kit.any(i % 2 ? 0 : 2), [[-1.5 + i * 0.16, -0.1 - i * 0.2], [-0.9 + i * 0.05, -0.1 - i * 0.2]], [0.11, 0.11], 3);
      pen.blob(wing, [[-0.5, -0.8], [-0.72, -1.34], [-0.52, -1.66], [-0.3, -1.4], [-0.14, -1.56], [0.0, -1.2], [-0.1, -0.86]]);
      for (const [x, y] of [[-0.54, -1.56], [-0.18, -1.46]]) pen.curve(deep(look, wing, 0.44), 0.012, [[-0.28, -0.88], [(x - 0.28) / 2 - 0.02, (y - 0.88) / 2], [x, y]]);
      pen.curve(light(look, wing, 0.62), 0.04, [[-0.6, -1.1], [-0.63, -1.28], [-0.56, -1.44]]);
      const body: Dot[] = [[-1.55, -0.92], [-1.56, -0.52], [-1.2, -0.26], [-0.62, -0.42], [-0.1, -0.56], [0.12, -0.96], [0.08, -1.4]];
      const spikes = sampleLimb(body, [0.06, 0.12, 0.22, 0.34, 0.32, 0.21, 0.17], 4);
      for (let i = 3; i < spikes.length - 1; i += 2) {
        const [x, y, w] = spikes[i];
        const turn = Math.atan2(spikes[i + 1][1] - spikes[i - 1][1], spikes[i + 1][0] - spikes[i - 1][0]);
        pen.at(x + Math.sin(turn) * w * 0.9, y - Math.cos(turn) * w * 0.9, 1, (p) => p.blob(wing, [[-0.09, 0.05], [-0.03, -0.1], [0, -0.17], [0.05, -0.09], [0.09, 0.05]]), turn);
      }
      puff(pen, skin, body, [0.06, 0.12, 0.22, 0.34, 0.32, 0.21, 0.17], 13);
      for (const [x, s] of [[-0.95, 0], [-0.2, 1]]) puff(pen, skin, [[x, -0.08], [x + 0.03 * s, -0.3]], [0.15, 0.17], 1);
      // The slide
      const [top, low]: Dot[] = [[0.62, -1.24], [1.5, -0.12]];
      const tongue = tone(355, 0.56);
      const lane: Dot[] = [top, [0.86, -0.96], [1.12, -0.44], low];
      puff(pen, deep(look, tongue, 0.12), lane.map(([x, y]): Dot => [x + 0.02, y - 0.13]), [0.05, 0.055, 0.06, 0.06], 7);
      pen.limb(light(look, tongue, 0.2), lane.map(([x, y]): Dot => [x - 0.02, y - 0.02]), [0.12, 0.13, 0.15, 0.16]);
      jumper(pen, kit, 5, 1.05, -0.5, 0, posed({ hip: [0, -0.06], neck: [-0.12, -0.35], face: 0.6, hands: [[-0.34, -0.58], [0.1, -0.64]], feet: [[0.28, 0.2], [0.33, 0.15]], arms: [1, -1], legs: [0, 0] }), 0, { child: true, mood: 'laugh' });
      puff(pen, tongue, lane.map(([x, y]): Dot => [x - 0.1, y + 0.1]), [0.05, 0.055, 0.06, 0.06], 7);
      // Head
      pen.at(0.16, -1.5, 1.12, (p) => {
        for (const side of [-1, 1]) p.blob(wing, [[-0.1 + side * 0.09, -0.16], [-0.16 + side * 0.12, -0.42], [-0.02 + side * 0.08, -0.2]]);
        p.blob(deep(look, tone(355, 0.4), 0.4), [[0.0, 0.06], [0.42, -0.08], [0.46, 0.2], [0.1, 0.24]]);
        p.limb(tongue, [[0.12, 0.13], [0.34, 0.12], [0.44, 0.26]], [0.07, 0.08, 0.09]);
        p.blob(skin, [[-0.2, -0.02], [-0.16, -0.24], [0.06, -0.3], [0.28, -0.2], [0.52, -0.2], [0.58, -0.04], [0.42, 0.04], [0.14, 0.06], [-0.04, 0.12]]);
        p.blob(skin, [[-0.18, 0.04], [0.0, 0.1], [0.12, 0.2], [0.3, 0.22], [0.36, 0.3], [0.2, 0.36], [-0.06, 0.28], [-0.2, 0.16]]);
        p.curve(light(look, skin, 0.62), 0.036, [[-0.08, -0.2], [0.04, -0.24], [0.16, -0.2]]);
        p.disc(look.ink, 0.49, -0.12, 0.022, 0.016);
        eye(p, look, 0.13, -0.17, 0.07);
        for (const x of [0.3, 0.42]) p.poly(look.pale, [[x - 0.03, 0.03], [x + 0.03, 0.02], [x + 0.005, 0.1]], 0.009);
      });
      jumper(pen, kit, 6, -0.62, -0.76, 0, posed({ hip: [0, -0.08], neck: [0.02, -0.38], face: 0.5, hands: [[-0.24, -0.6], [0.24, -0.62]], feet: [[-0.06, 0.12], [0.16, 0.12]], arms: [1, -1], legs: [0, 0] }), 0, { child: true, mood: 'laugh' });
      jumper(pen, kit, 7, -1.36, -0.32, 0, 'run', 0, { mood: 'open' });
      jumper(pen, kit, 1, -1.02, -0.72, 0, 'run', 0, { child: true, mood: 'laugh' });
      jumper(pen, kit, 2, -0.32, -0.78, 0.86, 'split', -0.2, { child: true });
      jumper(pen, kit, 8, 0.86, -0.7, 0.98, 'fall', 0.3, { mood: 'open' });
      shoes(pen, kit, 0.2, 0.18, 5);
    },
  },
  { // As long as he holds the plug
    wide: 1.5,
    shade: 0.55,
    draw: (pen, kit) => {
      const { look, wood, tone } = kit;
      pen.box(wood, 0.5, -0.86, 0.07, 0.9, 0.01);
      pen.box(look.pale, 0.42, -0.7, 0.16, 0.2, 0.03);
      const cable: Dot[] = [[0.26, -0.6], [0.16, -0.2], [0.02, 0.1], [-0.2, -0.02], [-0.34, 0.12], [-0.5, -0.06]];
      pen.curve(look.ink, 0.024, cable);
      const metal = kit.any(4);
      puff(pen, kit.any(0), [[-0.76, -0.2], [-0.9, -0.24], [-1.06, -0.16]], [0.1, 0.11, 0.13], 4);
      pen.box(metal, -0.74, -0.4, 0.32, 0.42, 0.04);
      pen.ball(deep(look, metal, 0.5), -0.58, -0.2, 0.12);
      for (let i = 0; i < 5; i++) pen.disc(light(look, metal, 0.5), -0.58 + Math.cos(i * 1.257) * 0.06, -0.2 + Math.sin(i * 1.257) * 0.06, 0.045, 0.025, i * 1.257);
      pen.box(wood, -0.04, -0.24, 0.26, 0.05, 0.012);
      for (const x of [-0.01, 0.18]) pen.line(deep(look, wood, 0.3), 0.026, [x, -0.2], [x, 0.03]);
      jumper(pen, kit, 0, 0.08, 0.02, 0, posed({ hip: [0, -0.36], neck: [0.07, -0.66], face: 0.6, nod: 0.05, hands: [[0.36, -0.8], [0.38, -0.86]], feet: [[0.14, 0], [0.24, 0]], arms: [-1, -1], legs: [-1, -1] }), 0, { mood: 'sour', shod: true, size: 0.74, cut: 'trousers', style: 7 });
      pen.box(look.ink, 0.35, -0.67, 0.08, 0.06, 0.014);
      for (const [x, y] of [[0.12, -0.92], [0.02, -0.86], [0.2, -0.86]]) pen.blob(tone(205, 0.74), [[x, y - 0.03], [x + 0.016, y], [x, y + 0.016], [x - 0.016, y]], 0.006);
      pen.at(-0.24, 0.08, 1, (p) => { // The dog loves cables
        const fur = lerpColor(wood, look.pale, 0.4);
        p.limb(fur, [[-0.16, -0.18], [-0.26, -0.26], [-0.28, -0.36]], [0.022, 0.02, 0.014]);
        for (const x of [-0.12, 0.06]) p.box(fur, x - 0.025, -0.12, 0.05, 0.13, 0.02);
        p.limb(fur, [[-0.13, -0.16], [0.06, -0.17]], [0.07, 0.075]);
        p.ball(fur, 0.13, -0.24, 0.075, 0.068);
        p.ball(fur, 0.2, -0.21, 0.05, 0.036);
        p.blob(deep(look, wood, 0.3), [[0.07, -0.29], [0.03, -0.18], [0.09, -0.16], [0.12, -0.27]]);
        p.disc(look.ink, 0.245, -0.225, 0.017);
        p.disc(look.ink, 0.155, -0.26, 0.011);
      });
    },
  },
  { // The bakery holds the wall
    wide: 3.2,
    shade: 1.5,
    draw: (pen, kit) => {
      const { look, tone, wood } = kit;
      const b = mix(0.4, 1, kit.bounce);
      const brick = lerpColor(tone(20, 0.6), look.pale, 0.25);
      pen.poly(deep(look, tone(10, 0.42), 0.1), [[0.36, -1.18], [0.54, -1.5], [1.5, -1.5], [1.58, -1.18]]);
      pen.box(brick, 1.28, -1.66, 0.14, 0.3, 0.01);
      pen.box(brick, 0.44, -1.2, 1.08, 1.22, 0.01);
      for (let j = 0; j < 9; j++) for (let i = 0; i < 5; i++) if ((i * 3 + j) % 4 === 0) pen.flat(deep(look, brick, 0.16), 0.48 + i * 0.2 + (j % 2) * 0.06, -1.14 + j * 0.125, 0.12, 0.05, 0.008);
      pen.box(tone(48, 0.78), 0.96, -0.72, 0.5, 0.44, 0.02);
      for (const y of [-0.52, -0.32]) {
        pen.line(wood, 0.024, [0.97, y + 0.03], [1.45, y + 0.03]);
        for (let i = 0; i < 4; i++) pen.ball(tone(30, y < -0.4 ? 0.5 : 0.6), 1.03 + i * 0.12, y - 0.01, 0.055, 0.04, 0, 0.009);
      }
      pen.box(deep(look, wood, 0.24), 0.54, -0.7, 0.32, 0.72, 0.02);
      const stripes = kit.any(4);
      for (let i = 0; i < 9; i++) pen.form(i % 2 ? look.pale : stripes, (c) => { const x = 0.46 + i * 0.118; c.moveTo(x + 0.02, -0.96); c.lineTo(x + 0.138, -0.96); c.lineTo(x + 0.13, -0.78); c.quadraticCurveTo(x + 0.06, -0.72, x, -0.78); c.closePath(); }, 0.01);
      // The castle
      rope(pen, kit, [-1.2, -1.1], [-1.6, 0.03]);
      wall(pen, kit, 1, -1.1, 0.0, -0.44, 0.62, 0.16 * b);
      mattress(pen, kit, 2, 1.86, 0.34);
      jumper(pen, kit, 1, -0.2, -0.46, 0, 'land', 0, { child: true, mirror: true });
      jumper(pen, kit, 2, -0.62, -0.5, 0.44, 'sit', -0.1, { mood: 'open' });
      tower(pen, kit, 4, [[-1.12, -0.22], [-1.2, -0.74], [-1.12, -1.2], [-1.02 + 0.12 * b, -1.52]], 0.17, 6);
      const push = 0.36 * b;
      puff(pen, kit.any(1), [[0.12, -0.22], [0.1 + push * 0.24, -0.74], [0.22 + push * 0.8, -1.22], [0.42 + push * 1.6, -1.62]], [0.19, 0.19, 0.19, 0.18], 7);
      pen.at(0.42 + push * 1.6, -1.62, 1, (p) => {
        puff(p, kit.any(2), [[-0.24, 0], [0.24, 0]], [0.1, 0.1], 4);
        roof(p, kit, 0, [0, -0.1], 0, 0.17);
      }, 0.3 + 0.62 * b);
      jumper(pen, kit, 3, 0.62, 0.05, 0, posed({ hip: [0.08, -0.46], neck: [0.0, -0.76], face: -0.7, nod: 0.04, hands: [[-0.31, -0.84], [-0.29, -0.7]], feet: [[0.02, 0], [0.26, 0]], arms: [1, 1], legs: [1, 1] }), 0, { mood: 'open', shod: true, size: 0.76, cut: 'coat', top: look.pale, trim: kit.any(1), cloth: 0, hat: (p) => {
        p.blob(look.pale, [[-0.86, -0.5], [-1.24, -1.3], [-0.6, -1.86], [0.0, -1.7], [0.7, -1.86], [1.24, -1.24], [0.86, -0.5]]);
        p.box(look.pale, -0.92, -0.82, 1.84, 0.4, 0.1);
      } });
      jumper(pen, kit, 4, 0.02, -0.5, 0.86, 'swim', -1.1, { child: true });
      jumper(pen, kit, 8, -0.4, -0.5, 1.36, 'dance', -0.3, { ...old(look), style: 8, cut: 'skirt', beard: 0, mood: 'smile' });
      for (const [x, y, t] of [[1.02, -1.86, 0.4], [1.3, -1.98, -0.5], [0.94, -2.02, 1.2]]) pen.at(x, y, 1, (p) => { // Fresh bread learns to jump
        p.ball(tone(32, 0.56), 0, 0, 0.085, 0.045);
        for (const dx of [-0.035, 0, 0.035]) p.line(light(look, tone(32, 0.56), 0.5), 0.01, [dx - 0.012, -0.02], [dx + 0.012, 0.014]);
      }, t);
      shoes(pen, kit, -1.1, 0.19, 6);
    },
  },
  { // Eight arms, no waiting
    wide: 3.0,
    shade: 1.45,
    draw: (pen, kit) => {
      const { look } = kit;
      const skin = kit.any(3);
      const b = mix(0.2, 1, kit.bounce);
      const arm = (points: Dot[], r: readonly number[], seams: number) => puff(pen, skin, points, r, seams);
      arm([[-0.3, -0.92], [-0.8, -0.98], [-1.06, -1.4], [-1.32 + 0.1 * b, -1.52], [-1.42, -1.3]], [0.16, 0.14, 0.12, 0.09, 0.05], 10);
      arm([[0.3, -0.92], [0.8, -0.96], [1.1, -1.32], [1.38 - 0.1 * b, -1.42], [1.46, -1.2]], [0.16, 0.14, 0.12, 0.09, 0.05], 10);
      mattress(pen, { ...kit, any: (m) => kit.any(m + 1) }, 3, 2.24, 0.3, 0.3);
      jumper(pen, kit, 5, -0.72, -0.42, 0.18, 'star', 0.1, { child: true });
      jumper(pen, kit, 6, 0.74, -0.42, 0.24, 'tuck', -0.4, { child: true, mirror: true });
      const head: Dot[] = [[-0.36, -0.7], [-0.46, -1.14], [-0.3, -1.52], [0, -1.62], [0.3, -1.52], [0.46, -1.14], [0.36, -0.7], [0, -0.58]];
      pen.blob(skin, head);
      pen.clip((c) => traceSmooth(c, head), () => {
        pen.blob(deep(look, skin, 0.24), [[0.12, -1.7], [0.24, -1.3], [0.2, -0.9], [0.06, -0.56], [0.6, -0.5], [0.7, -1.4]], 0);
        for (const x of [-0.24, 0.24]) pen.curve(deep(look, skin, 0.46), 0.012, [[0, -1.62], [x * 1.1, -1.34], [x, -0.6]]);
        for (const [x, y, r] of [[-0.24, -1.42, 0.05], [0.06, -1.52, 0.04], [0.3, -1.34, 0.055], [-0.06, -1.36, 0.03]]) pen.disc(deep(look, skin, 0.34), x, y, r);
      });
      pen.curve(light(look, skin, 0.62), 0.045, [[-0.36, -1.02], [-0.37, -1.18], [-0.3, -1.34]]);
      eye(pen, look, -0.14, -1.06, 0.09, 0.2);
      eye(pen, look, 0.14, -1.06, 0.09, -0.2);
      pen.arc(look.ink, 0.018, 0, -0.9, 0.09, 0.12 * Math.PI, 0.88 * Math.PI);
      arm([[-0.26, -0.78], [-0.6, -0.62], [-0.98, -0.34], [-1.3, -0.12], [-1.42, -0.3], [-1.28, -0.4]], [0.15, 0.15, 0.14, 0.11, 0.07, 0.04], 11);
      arm([[-0.12, -0.72], [-0.3, -0.42], [-0.42, -0.12], [-0.62, -0.02], [-0.7, -0.16]], [0.13, 0.13, 0.12, 0.09, 0.045], 8);
      arm([[0.12, -0.72], [0.3, -0.42], [0.42, -0.12], [0.62, -0.02], [0.7, -0.16]], [0.13, 0.13, 0.12, 0.09, 0.045], 8);
      arm([[0.26, -0.78], [0.6, -0.62], [0.98, -0.34], [1.3, -0.12], [1.44, -0.3], [1.3, -0.4]], [0.15, 0.15, 0.14, 0.11, 0.07, 0.04], 11);
      jumper(pen, kit, 7, -1.04, -0.56, 0.98, 'star', -0.4, { child: true });
      jumper(pen, kit, 0, 0.0, -0.9, 0.98, 'split', 0.1, { cut: 'trousers' });
      jumper(pen, kit, 8, 1.04, -0.6, 1.0, 'fall', 0.6, {});
      shoes(pen, kit, -0.4, 0.21, 5);
    },
  },
  { // A cake for everybody
    wide: 2.7,
    shade: 1.3,
    draw: (pen, kit) => {
      const { look, tone } = kit;
      const b = mix(0.2, 1, kit.bounce);
      const cream = light(look, kit.any(0), 0.62);
      const tier = (w: number, y: number, h: number, k: number) => {
        puff(pen, kit.any(k), [[-w / 2, y - h * 0.26], [w / 2, y - h * 0.26]], [h * 0.3, h * 0.3], Math.round(w * 5));
        puff(pen, kit.any(k), [[-w / 2, y - h * 0.72], [w / 2, y - h * 0.72]], [h * 0.3, h * 0.3], Math.round(w * 5));
        pen.form(cream, (c) => {
          const n = Math.round(w * 4.4);
          const s = (w + h * 0.4) / n;
          const x0 = -w / 2 - h * 0.2;
          c.moveTo(x0, y - h);
          for (let i = 0; i < n; i++) {
            const drop = 0.07 + ((i * 7) % 4) * 0.032;
            c.bezierCurveTo(x0 + i * s, y - h + drop * 1.6, x0 + (i + 1) * s, y - h + drop * 1.6, x0 + (i + 1) * s, y - h + 0.02);
          }
          c.quadraticCurveTo(x0 + w + h * 0.44, y - h - 0.13, x0 + w * 0.9, y - h - 0.13);
          c.lineTo(x0 + w * 0.1, y - h - 0.13);
          c.quadraticCurveTo(x0 - 0.02, y - h - 0.13, x0, y - h);
        });
      };
      const candle = (x: number, y: number, h: number, bend: number, k: number) => {
        const top: Dot = [x + bend * b, y - h];
        puff(pen, kit.any(k), [[x, y], [x + bend * 0.2 * b, y - h * 0.55], top], [0.085, 0.085, 0.085], 5);
        pen.at(top[0], top[1] - 0.06, 1, (p) => {
          p.blob(tone(46, 0.76), [[0, 0.02], [-0.085, -0.08], [-0.05, -0.18], [0.02, -0.3], [0.075, -0.15], [0.085, -0.07]]);
          p.disc(tone(20, 0.6), 0, -0.07, 0.036, 0.055);
        }, bend * b * 1.2);
      };
      tier(2.1, 0.02, 0.44, 1);
      jumper(pen, kit, 1, -0.86, -0.5, 0.2, 'star', 0.14, { child: true });
      candle(0.84, -0.5, 0.56, 0.2, 2);
      tier(1.3, -0.5, 0.4, 3);
      candle(-0.46, -0.98, 0.5, -0.2, 4);
      jumper(pen, kit, 2, 0.5, -1.0, 0.34, 'swim', 1.0, { child: true });
      tier(0.62, -0.98, 0.34, 2);
      candle(0.0, -1.38, 0.46, 0.14, 0);
      jumper(pen, kit, 3, -0.1, -0.5, 0, posed({ hip: [0, 0], neck: [0, -0.31], hands: [[-0.2, -0.04], [0.22, -0.5]], feet: [[-0.1, 0.36], [0.12, 0.34]], legs: [0, 0], arms: [1, -1] }), 0, { ...old(look), cut: 'trousers', style: 0, mood: 'laugh' });
      jumper(pen, kit, 4, -1.06, -0.5, 1.2, 'tuck', -0.7, {});
      shoes(pen, kit, 0.1, 0.18, 6);
    },
  },
  { // Room for everybody in the whale
    wide: 3.2,
    shade: 1.55,
    draw: (pen, kit) => {
      const { look, tone } = kit;
      const b = mix(0.3, 1, kit.bounce);
      const skin = kit.any(2);
      const water = tone(200, 0.76);
      for (const side of [-1, 1]) puff(pen, water, side < 0 ? [[-0.5, -0.82], [-0.05, -1.22], [0.12, -1.56 * mix(0.9, 1, b)], [0.02 - 0.16, -1.76], [-0.24, -1.6]].reverse().map(([x, y]): Dot => [x, y]) : [[0.18, -1.0], [0.24, -1.5], [0.48, -1.74], [0.64, -1.52]], side < 0 ? [0.04, 0.07, 0.09, 0.09, 0.09] : [0.1, 0.1, 0.09, 0.05], 6);
      for (const side of [-1, 1]) pen.at(-1.3, -1.02, 1, (p) => {
        p.blob(skin, [[0, 0.1], [side * 0.12, -0.12], [side * 0.36, -0.28], [side * 0.34, -0.04], [side * 0.1, 0.12]]);
        p.curve(light(look, skin, 0.62), 0.03, [[side * 0.14, -0.08], [side * 0.26, -0.16]]);
      }, -0.3);
      puff(pen, skin, [[-1.3, -0.98], [-1.24, -0.6], [-0.92, -0.42]], [0.1, 0.16, 0.26], 5);
      const body: Dot[] = [[-1.16, -0.3], [-0.86, -0.72], [-0.3, -1.0], [0.4, -1.1], [1.02, -0.98], [1.3, -0.66], [1.3, -0.1], [0.6, 0.03], [-0.6, 0.03]];
      pen.blob(skin, body);
      pen.clip((c) => traceSmooth(c, body), () => {
        pen.blob(light(look, skin, 0.66), [[-1.0, 0.1], [-0.5, -0.24], [0.3, -0.36], [0.62, -0.3], [1.5, 0.0], [1.4, 0.2]], 0);
        for (let i = 0; i < 9; i++) pen.curve(deep(look, skin, 0.3), 0.012, [[-0.8 + i * 0.2, 0.06], [-0.84 + i * 0.2, -0.12], [-0.78 + i * 0.21, -0.22 - i * 0.018]]);
        for (const x of [-0.72, -0.28, 0.2]) pen.curve(deep(look, skin, 0.4), 0.012, [[x, -1.1], [x - 0.08, -0.7], [x - 0.05, -0.28]]);
      });
      for (const [a, c, d] of [[[-0.6, -0.76], [-0.46, -0.84], [-0.3, -0.89]], [[0.02, -0.98], [0.2, -1.0], [0.4, -0.99]]] as const) pen.curve(light(look, skin, 0.62), 0.045, [[a[0], a[1]], [c[0], c[1]], [d[0], d[1]]]);
      // Open wide
      const mouth: Dot[] = [[0.56, -0.44], [0.9, -0.66], [1.34, -0.66], [1.42, -0.36], [1.34, -0.14], [0.9, -0.1], [0.62, -0.2]];
      pen.blob(deep(look, tone(355, 0.4), 0.45), mouth);
      pen.clip((c) => traceSmooth(c, mouth), () => {
        pen.blob(tone(355, 0.6), [[0.66, -0.1], [0.9, -0.24], [1.24, -0.24], [1.5, -0.12], [1.2, 0.02]]);
        jumper(pen, kit, 5, 0.9, -0.2, 0.0, 'land', 0, { child: true, mood: 'laugh', size: 0.52 });
      });
      jumper(pen, kit, 6, 1.24, -0.12, 0, 'dance', 0, { child: true, mood: 'open', size: 0.52 });
      eye(pen, look, 0.46, -0.72, 0.075);
      jumper(pen, kit, 7, -0.66, -0.74, 0.34, 'run', 0, {});
      jumper(pen, kit, 0, 0.36, -1.66, 0, posed({ hip: [0, 0], neck: [-0.02, -0.31], face: 0.3, hands: [[-0.24, -0.52], [0.25, -0.5]], feet: [[0.14, 0.26], [0.22, 0.24]], arms: [1, -1], legs: [-1, -1] }), 0, { ...old(look), cut: 'dress', style: 1, beard: 0, mood: 'laugh' });
      jumper(pen, kit, 1, 1.02, -1.08, 0.36, 'star', 0.3, { child: true });
      shoes(pen, kit, -0.9, 0.19, 7);
    },
  },
];

// scheme-mode: semantic — bg tints sky and meadow, foregrounds are the rubber of the castles
export const bouncyCastleJumpers: PatternGenerator = {
  name: 'bouncy-castle-jumpers',
  displayName: 'Bouncy Castle Jumpers',
  description:
    'Bouncy castles that are really too large: towers bend, a dragon has a slide for a tongue, a wall leans on the bakery and grandparents in socks fly high. A hedgehog may not go in, and one man has to hold the plug.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const castleSize = getParam(options, paramDefs, 'castleSize');
    const bounce = getParam(options, paramDefs, 'bounce');
    const jumpers = getParam(options, paramDefs, 'jumpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.275 * castleSize, 78);
    const [slideX, slideY, firstHue] = rolls(forkRand(rand), 3);
    const rowAt = forkPlaces(rand);
    const hereAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0145);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    /** As it is in the palette, only never close to black or white */
    const level = (color: string) => Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)));
    const rubber = colors.map((color) => toned(look, color, Math.max(night ? 0.5 : 0.42, Math.min(0.7, level(color)))));
    const strong = colors.map((color) => toned(look, color, night ? 0.5 : 0.42));
    const wood = single ? lerpColor(ink, pale, 0.45) : lerpColor(near(look, 28, 0.5), near(look, 20, 0.42), 0.4);
    const grass = single ? lerpColor(bg, look.brights[0], night ? 0.34 : 0.26) : lerpColor(near(look, 135, night ? 0.32 : 0.7), bg, night ? 0.2 : 0.3);
    const skies = [205, 340, 44, 270].map((hue) => (single ? lerpColor(bg, look.brights[0], night ? 0.1 : 0.05) : lerpColor(bg, near(look, hue, night ? 0.3 : 0.82), night ? 0.36 : 0.5)));

    const total = PLACES.reduce((sum, place) => sum + place.wide, 0);
    const [above, front] = [2.2, 0.36];
    const down = above + front;
    for (let row = Math.floor(-halfY / down) - 2; (row + slideY - 1) * down < halfY + 0.3; row++) {
      const base = (row + slideY) * down;
      if (base < -halfY - 0.5) continue;
      const [shift, cloudAt, hue] = rolls(rowAt(row, 0), 3);
      const sky = skies[wrap(row + Math.floor(firstHue * 4), skies.length)];
      pen.at(0, base, 1, (p) => {
        p.flat(sky, left, -above, wide, above);
        // Clouds have the same shape as the castles
        const cloud = night ? light(look, sky, 0.14) : lerpColor(sky, pale, 0.6);
        for (let i = Math.floor(left / 2.7) - 2; i * 2.7 < -left + 2.7; i++) {
          const [a, b, c] = rolls(rowAt(row, i, 1), 3);
          p.at((i + cloudAt + a * 0.5) * 2.7, -1.5 - b * 0.42, 0.8 + c * 0.5, (q) => {
            for (const [x, y, r] of [[-0.3, 0, 0.13], [-0.1, -0.09, 0.19], [0.14, -0.04, 0.16], [0.34, 0.02, 0.11]]) q.disc(cloud, x, y, r);
            q.flat(cloud, -0.42, -0.02, 0.86, 0.15, 0.07);
          });
        }
        // Hills
        const hill = lerpColor(grass, sky, 0.55);
        for (const [k, high, tone] of [[0, 0.62, lerpColor(hill, sky, 0.35)], [1, 0.36, hill]] as const) {
          for (let i = Math.floor(left / 1.9) - 2; i * 1.9 < -left + 2.2; i++) p.disc(tone, (i + shift + k * 0.5) * 1.9, 0.05, 1.35, high);
        }
        p.flat(grass, left, -0.09, wide, front + 0.1);
        for (let i = Math.floor(left / 0.31) - 1; i * 0.31 < -left + 0.31; i++) {
          const [a, b] = rolls(rowAt(row, i, 2), 2);
          const [x, y] = [(i + a) * 0.31, -0.02 + b * 0.32];
          for (const d of [-0.02, 0, 0.02]) p.line(deep(look, grass, 0.26), 0.011, [x + d * 0.4, y], [x + d * 1.6, y - 0.05 + Math.abs(d)]);
        }
        const start = wrap(slideX + shift * 0.1, 1) * total + row * total * 0.39;
        const spots: { x: number; k: number; n: number }[] = [];
        for (let n = Math.floor((left - start) / total) - 1; n * total + start < -left + 2; n++) {
          let x = n * total + start;
          for (const [k, place] of PLACES.entries()) {
            const at = x + place.wide / 2;
            x += place.wide;
            if (at + 1.9 > left && at - 1.9 < -left) spots.push({ x: at, k, n });
          }
        }
        for (const { x, k } of spots) p.disc(deep(look, grass, 0.32), x + 0.1, 0.05, PLACES[k].shade, 0.1);
        for (const { x, k, n } of spots) {
          const own = rolls(hereAt(row, n, k), 10);
          const turn = k * 2 + Math.floor(hue * rubber.length);
          const kit: Kit = {
            look,
            sky,
            grass,
            wood,
            any: (m) => rubber[wrap(m + turn, rubber.length)],
            tone: (h, level) => near(look, h, level),
            wears: Array.from({ length: 9 }, (_, w) => wearOf(look, wearAt(row, n, k * 9 + w), sky, strong)),
            here: (m) => own[m] < jumpers,
            bounce,
          };
          p.at(x, 0, 1, (q) => PLACES[k].draw(q, kit));
        }
        p.line(deep(look, grass, 0.4), 0.014, [left, front], [-left, front]);
      });
    }
    ctx.restore();
  },
};
