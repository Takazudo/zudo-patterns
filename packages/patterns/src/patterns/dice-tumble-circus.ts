import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'diceSize', label: 'Dice Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tumbling', label: 'Tumbling', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'acts', label: 'Acts', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Dice ─────────

interface Paint {
  body: string;
  dot: string;
  /** On which side it came to lie: with 0 the one is on top and the five in front */
  lie?: number;
  /** Draws a dot in another way. The pen stands at its middle, one die is one unit wide. */
  mark?: (pen: Pen, face: number, index: number) => void;
}

type Turn = readonly [yaw: number, pitch: number, roll: number];
type Spot3 = readonly [number, number, number];

/** Where the dots of each face are, in steps of a quarter of the die */
const PIPS: readonly (readonly Dot[])[] = [
  [],
  [[0, 0]],
  [[-1, -1], [1, 1]],
  [[-1, -1], [0, 0], [1, 1]],
  [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]],
  [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
];

/** The faces of a die: value, outward normal and the two directions on it. Opposite faces add up to seven. */
const FACES: readonly (readonly [number, Spot3, Spot3, Spot3])[] = [
  [1, [0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [6, [0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [5, [0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [2, [0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  [3, [1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [4, [-1, 0, 0], [0, 0, 1], [0, 1, 0]],
];

/** How far the eye looks down on the ring */
const DOWN = 0.42;
/** Turns the die so that it stands on one corner */
const TIP = -0.9553;

function turned([x, y, z]: Spot3, [yaw, pitch, roll]: Turn): Spot3 {
  [x, z] = [x * Math.cos(yaw) + z * Math.sin(yaw), z * Math.cos(yaw) - x * Math.sin(yaw)];
  const tilt = pitch + DOWN;
  [y, z] = [y * Math.cos(tilt) + z * Math.sin(tilt), z * Math.cos(tilt) - y * Math.sin(tilt)];
  return [x * Math.cos(roll) - y * Math.sin(roll), y * Math.cos(roll) + x * Math.sin(roll), z];
}

/** A true cube with rounded corners. `y` is its lowest point, or its middle when it flies. */
function drawDie(pen: Pen, x: number, y: number, size: number, turn: Turn, paint: Paint, flies = false) {
  const { look } = pen;
  const { body, dot, mark, lie = 0 } = paint;
  /** Changes the three axes in a circle, so that other numbers are seen */
  const rolled = (v: Spot3): Spot3 => [v[lie], v[(lie + 1) % 3], v[(lie + 2) % 3]];
  const corners = [-0.5, 0.5].flatMap((a) => [-0.5, 0.5].flatMap((b) => [-0.5, 0.5].map((c): Dot => { const [px, py] = turned([a, b, c], turn); return [px, py]; })));
  const low = Math.max(...corners.map((corner) => corner[1]));
  pen.at(x, flies ? y : y - low * size * 0.96, size, (p) => {
    // The outline: the corners in the order of their angle, only those on the rim
    const far = Math.max(...corners.map(([a, b]) => Math.hypot(a, b)));
    const rim = corners.filter(([a, b]) => Math.hypot(a, b) > far * 0.35).sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
    const hull = rim.filter((c, i) => {
      const [a, b] = [rim[(i + rim.length - 1) % rim.length], rim[(i + 1) % rim.length]];
      return (c[0] - a[0]) * (b[1] - c[1]) - (c[1] - a[1]) * (b[0] - c[0]) > 0.001;
    }).map(([a, b]): Dot => [a * 0.9, b * 0.9]);
    const trace = (c: Ctx) => { for (const point of hull) c.lineTo(...point); c.closePath(); };
    p.stroke(deep(look, body, 0.72), 0.1 + p.rim * 2, trace);
    p.form(light(look, body, 0.3), trace, 0.1, light(look, body, 0.3));
    for (const [value, normal, right, below] of FACES) {
      const [nx, ny, nz] = turned(rolled(normal), turn);
      if (nz < 0.03) continue;
      const [[ax, ay], [bx, by]] = [turned(rolled(right), turn), turned(rolled(below), turn)];
      // Light comes from the upper left
      const shine = -ny * 0.75 - nx * 0.45 + nz * 0.25;
      const tone = shine > 0.55 ? light(look, body, 0.14) : shine > 0.12 ? deep(look, body, 0.1) : deep(look, body, 0.3);
      p.ctx.save();
      p.ctx.transform(ax, ay, bx, by, nx * 0.5, ny * 0.5);
      p.flat(tone, -0.475, -0.475, 0.95, 0.95, 0.13);
      for (const [i, [px, py]] of PIPS[value].entries()) {
        if (mark) p.at(px * 0.25, py * 0.25, 1, (q) => mark(q, value, i));
        else p.disc(dot, px * 0.25, py * 0.25, value === 1 ? 0.15 : 0.098);
      }
      p.ctx.restore();
    }
  }, 0, false, 0.0135 / size);
}

// ── Circus ─────────

interface Kit {
  look: Look;
  wood: string;
  steel: string;
  floor: string;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  /** A die in the colour that comes next */
  paint: (k: number, change?: Partial<Paint>) => Paint;
  /** Between -1 and 1, and nothing when nobody tumbles */
  swing: (k: number) => number;
  /** Size of a die */
  big: number;
  tumbling: number;
  wears: Wear[];
}

const TALL = 0.8;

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

const shadow = (pen: Pen, kit: Kit, x: number, y: number, r: number) => pen.disc(lerpColor(kit.floor, kit.look.ink, 0.42), x, y, r, r * 0.34);

/** A thin arm with a white glove */
function glove(pen: Pen, kit: Kit, ...points: Dot[]) {
  pen.curve(kit.look.night ? lerpColor(kit.look.ink, kit.look.pale, 0.1) : kit.look.ink, 0.03, points);
  const [x, y] = points[points.length - 1];
  pen.ball(kit.look.pale, x, y, 0.042);
}

/** A thin leg with a shoe; `way` is where the toes point */
function shoe(pen: Pen, kit: Kit, color: string, way: number, ...points: Dot[]) {
  pen.curve(kit.look.ink, 0.032, points);
  const [x, y] = points[points.length - 1];
  pen.blob(color, [[x - way * 0.04, y - 0.035], [x + way * 0.02, y - 0.04], [x + way * 0.1, y - 0.005], [x + way * 0.09, y + 0.025], [x - way * 0.04, y + 0.025]]);
}

/** A little hat that sits on a die */
const topHat = (pen: Pen, kit: Kit, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => { p.box(kit.look.ink, -0.09, -0.2, 0.18, 0.19, [0.02, 0.02, 0, 0], 0.02); p.flat(kit.any(2), -0.09, -0.065, 0.18, 0.045); p.box(kit.look.ink, -0.16, -0.025, 0.32, 0.035, 0.015, 0.02); }, turn);

/** A round stand with a star band */
function podium(pen: Pen, kit: Kit, x: number, y: number, r: number, high: number, k: number) {
  const { look } = kit;
  shadow(pen, kit, x + 0.05, y + 0.02, r * 1.2);
  const [side, top] = [kit.any(k), light(look, kit.any(k), 0.42)];
  const trace = (c: Ctx) => { c.moveTo(x - r * 0.86, y - high); c.lineTo(x - r, y); c.quadraticCurveTo(x, y + r * 0.5, x + r, y); c.lineTo(x + r * 0.86, y - high); c.closePath(); };
  pen.form(side, trace);
  pen.clip(trace, () => { for (let i = -3; i <= 3; i++) if (i % 2) pen.facet(look.pale, [x + (i - 0.5) * r * 0.27, y - high], [x + (i + 0.5) * r * 0.27, y - high], [x + (i + 0.5) * r * 0.33, y + r * 0.4], [x + (i - 0.5) * r * 0.33, y + r * 0.4]); });
  pen.ball(top, x, y - high, r * 0.88, r * 0.3);
}

/** Dots that hop over the floor: a dashed path and the dot at its end */
function hopping(pen: Pen, kit: Kit, color: string, from: Dot, ...ends: Dot[]) {
  let last = from;
  for (const [i, end] of ends.entries()) {
    const high = 0.2 / (i + 1);
    for (let t = 0.15; t < 0.95; t += 0.2) pen.disc(lerpColor(kit.floor, color, 0.7), mix(last[0], end[0], t), mix(last[1], end[1], t) - Math.sin(t * Math.PI) * high, 0.012);
    last = end;
  }
  shadow(pen, kit, last[0], last[1] + 0.02, 0.055);
  pen.ball(color, last[0], last[1] - 0.03, 0.05);
}

/** Every act of the evening, always in this order. The floor is at y = 0, the ring is 1.3 wide. */
const ACTS: readonly ((pen: Pen, kit: Kit) => void)[] = [
  (pen, kit) => { // On one corner, on a ball
    const { look, big } = kit;
    shadow(pen, kit, 0.04, 0.03, 0.3);
    const color = kit.any(1);
    pen.ball(color, 0, -0.21, 0.23);
    pen.clip((c) => c.arc(0, -0.21, 0.23, 0, TAU), () => { for (const x of [-0.17, 0.02, 0.2]) pen.stroke(look.pale, 0.055, (c) => c.ellipse(x * 0.4, -0.21, Math.abs(x) + 0.03, 0.26, 0.3, 0, TAU)); });
    const tilt = kit.swing(0) * 0.16;
    glove(pen, kit, [-0.2, -0.75], [-0.36, -0.72], [-0.45, -0.85]);
    glove(pen, kit, [0.2, -0.75], [0.35, -0.78], [0.42, -0.68]);
    drawDie(pen, 0, -0.43, 0.42 * big, [0.785, TIP, tilt], kit.paint(0));
    pen.line(kit.wood, 0.018, [-0.45, -0.8], [-0.45, -1.08]);
    pen.form(kit.any(3), (c) => { c.arc(-0.45, -1.02, 0.19, Math.PI, TAU); c.quadraticCurveTo(-0.32, -1.06, -0.386, -1.02); c.quadraticCurveTo(-0.45, -1.06, -0.514, -1.02); c.quadraticCurveTo(-0.58, -1.06, -0.64, -1.02); });
  },
  (pen, kit) => { // Through the burning ring, which is only paper
    const { look, big } = kit;
    shadow(pen, kit, 0.02, 0.03, 0.24);
    shadow(pen, kit, 0.44, 0.07, 0.16);
    pen.limb(kit.wood, [[0, -0.12], [0, 0.02]], [0.03, 0.03]);
    pen.box(kit.wood, -0.17, 0.0, 0.34, 0.05, 0.02);
    const flame = (r: number, n: number, color: string, wave: number) => pen.blob(color, Array.from({ length: n * 2 }, (_, i): Dot => { const [a, b] = polar(r + (i % 2 ? 0.1 + (i % 3) * wave : 0), (i / n) * Math.PI - 0.4); return [a * 0.72, b - 0.52]; }));
    flame(0.38, 13, kit.tone(12, 0.5), 0.03);
    flame(0.37, 13, kit.tone(44, 0.72), 0.004);
    pen.ball(lerpColor(kit.floor, look.ink, 0.5), 0, -0.52, 0.255, 0.355);
    const [x, y] = [0.3 + kit.tumbling * 0.12, -0.6 + kit.swing(1) * 0.05];
    for (const [i, dy] of [-0.1, 0.03, 0.16].entries()) pen.line(look.pale, 0.02, [-0.5 + i * 0.05, -0.5 + dy], [x - 0.36, y + dy * 0.8]);
    drawDie(pen, x, y, 0.38 * big, [0.5, 0.35 * kit.tumbling, 0.35 + kit.tumbling * 0.4], kit.paint(1), true);
    // The near half of the ring goes around the die
    pen.stroke(kit.any(4), 0.05, (c) => c.ellipse(0, -0.52, 0.27, 0.375, 0, 0.5 * Math.PI, 1.5 * Math.PI));
  },
  (pen, kit) => { // A tower, for now
    const { big } = kit;
    shadow(pen, kit, 0.06, 0.02, 0.32);
    let y = 0.04;
    for (let i = 0; i < 5; i++) {
      const size = [0.36, 0.31, 0.27, 0.23, 0.19][i] * Math.min(1.1, big);
      const lean = kit.swing(i + 1) * 0.05 * i;
      drawDie(pen, lean, y, size, [0.4 + i * 0.85, 0, kit.swing(i + 4) * 0.07 * i], kit.paint(i));
      y -= size * 0.915;
    }
    topHat(pen, kit, kit.swing(5) * 0.2, y - 0.03, 0.7, kit.swing(3) * 0.3);
  },
  (pen, kit) => { // One dot is missing, and the seal has it
    const { look, big } = kit;
    const fur = lerpColor(kit.tone(215, 0.36), look.ink, 0.15);
    shadow(pen, kit, -0.28, 0.03, 0.3);
    drawDie(pen, -0.3, 0.05, 0.44 * big, [0.32, 0, 0], kit.paint(2, { lie: 0, mark: (p, face, i) => {
      const { dot, body } = kit.paint(2);
      if (face === 5 && i === 4) p.arc(deep(look, body, 0.5), 0.025, 0, 0, 0.09, 0, TAU);
      else p.disc(dot, 0, 0, face === 1 ? 0.15 : 0.098);
    } }));
    podium(pen, kit, 0.34, 0.06, 0.24, 0.16, 3);
    pen.limb(fur, [[0.3, -0.16], [0.52, -0.12], [0.62, -0.22]], [0.07, 0.05, 0.02]);
    pen.poly(fur, [[0.56, -0.2], [0.72, -0.3], [0.7, -0.17]]);
    pen.blob(fur, [[0.17, -0.12], [0.18, -0.36], [0.22, -0.56], [0.33, -0.64], [0.42, -0.54], [0.45, -0.32], [0.5, -0.12], [0.34, -0.08]]);
    pen.blob(light(look, fur, 0.4), [[0.2, -0.14], [0.21, -0.36], [0.28, -0.46], [0.33, -0.3], [0.33, -0.13]], 0);
    pen.limb(fur, [[0.4, -0.34], [0.48, -0.2], [0.44, -0.12]], [0.03, 0.045, 0.02]);
    pen.ball(fur, 0.23, -0.68, 0.055, 0.075, -0.3);
    pen.disc(look.ink, 0.21, -0.75, 0.025, 0.018);
    pen.disc(look.pale, 0.31, -0.58, 0.026);
    pen.disc(look.ink, 0.306, -0.584, 0.015);
    pen.ball(kit.paint(2).dot, 0.2, -0.82, 0.055);
  },
  (pen, kit) => { // This one has flowers for dots
    const { look, big } = kit;
    shadow(pen, kit, 0.2, 0.03, 0.34);
    drawDie(pen, 0.2, 0.05, 0.52 * big, [0.62, 0, kit.swing(2) * 0.05], kit.paint(3, { body: kit.tone(130, 0.52), mark: (p, face, i) => {
      const petal = i % 2 ? look.pale : kit.tone([345, 45][face % 2], 0.66);
      const r = face === 1 ? 1.5 : 1;
      for (let k = 0; k < 6; k++) p.disc(petal, Math.cos(k * 1.047) * 0.065 * r, Math.sin(k * 1.047) * 0.065 * r, 0.045 * r);
      p.disc(kit.tone(i % 2 ? 45 : 20, 0.55), 0, 0, 0.04 * r);
    } }));
    person(pen, kit, 0, -0.42, 0.06, { face: 0.7, neck: [0.03, -0.77], hands: [[-0.14, -0.5], [0.22, -0.74]], arms: [1, 1], legs: [-1, -1] }, { extra: { held: [null, (p) => {
      const can = kit.any(0);
      p.line(can, 0.03, [0.12, 0.02], [0.24, -0.06]);
      p.box(can, -0.03, -0.05, 0.17, 0.15, 0.02);
      for (const k of [0, 1, 2]) p.disc(kit.tone(205, 0.72), 0.27 + k * 0.02, 0.0 + k * 0.05, 0.013, 0.02);
    }] } });
  },
  (pen, kit) => { // She says that she is one too
    const { look, big } = kit;
    podium(pen, kit, 0.06, 0.05, 0.3, 0.13, 2);
    const red = kit.tone(5, 0.48);
    const dark = lerpColor(look.ink, look.pale, 0.06);
    for (const [x, way] of [[-0.02, -1], [0.14, 1]] as const) pen.limb(dark, [[x, -0.2], [x + way * 0.03, -0.12]], [0.022, 0.028]);
    pen.ball(red, 0.06, -0.42, 0.27, 0.27);
    pen.line(dark, 0.024, [0.06, -0.62], [0.06, -0.16]);
    for (const [x, y, r] of [[-0.08, -0.53, 0.045], [0.2, -0.53, 0.045], [-0.09, -0.3, 0.045], [0.21, -0.3, 0.045], [-0.12, -0.42, 0.03], [0.24, -0.42, 0.03]]) pen.disc(dark, x, y, r);
    pen.form(dark, (c) => c.ellipse(0.06, -0.62, 0.17, 0.13, 0, Math.PI, TAU));
    pen.ball(dark, 0.06, -0.69, 0.13, 0.11);
    for (const s of [-1, 1]) {
      pen.curve(dark, 0.018, [[0.06 + s * 0.05, -0.78], [0.06 + s * 0.08, -0.87], [0.06 + s * 0.14, -0.9]]);
      pen.disc(red, 0.06 + s * 0.14, -0.9, 0.022);
      pen.disc(look.pale, 0.06 + s * 0.05, -0.7, 0.034);
      pen.disc(look.ink, 0.06 + s * 0.045, -0.7, 0.016);
      pen.limb(dark, [[0.06 + s * 0.24, -0.46], [0.06 + s * 0.36, -0.42], [0.06 + s * 0.42, -0.55]], [0.02, 0.018, 0.02]);
    }
    pen.arc(look.pale, 0.014, 0.06, -0.67, 0.04, 0.2, Math.PI - 0.2);
    shadow(pen, kit, -0.46, 0.06, 0.15);
    drawDie(pen, -0.46, 0.08, 0.25 * big, [0.4, 0, -0.1], kit.paint(4));
    shadow(pen, kit, 0.54, 0.03, 0.13);
    drawDie(pen, 0.54, 0.05, 0.2 * big, [1.1, 0, 0.1], kit.paint(1));
  },
  (pen, kit) => { // Over the wire
    const { look, big } = kit;
    for (const s of [-1, 1]) {
      shadow(pen, kit, s * 0.54, 0.05, 0.13);
      pen.line(kit.wood, 0.04, [s * 0.62, 0.05], [s * 0.54, -0.42], [s * 0.46, 0.05]);
      pen.ball(kit.any(1), s * 0.54, -0.44, 0.045);
    }
    shadow(pen, kit, 0.05, 0.04, 0.2);
    pen.curve(look.ink, 0.018, [[-0.54, -0.43], [0.04, -0.34], [0.54, -0.43]]);
    shoe(pen, kit, kit.any(3), 1, [-0.02, -0.52], [-0.08, -0.44], [-0.06, -0.37]);
    shoe(pen, kit, kit.any(3), 1, [0.1, -0.52], [0.17, -0.46], [0.14, -0.37]);
    drawDie(pen, 0.04, -0.48, 0.38 * big, [0.6, 0, kit.swing(3) * 0.22], kit.paint(0));
    pen.line(kit.any(4), 0.028, [-0.5, -0.76 + kit.swing(3) * 0.1], [0.58, -0.72 - kit.swing(3) * 0.1]);
    for (const x of [-0.17, 0.27]) pen.ball(look.pale, x, -0.74, 0.042);
  },
  (pen, kit) => { // Strong
    const { look, big } = kit;
    shadow(pen, kit, 0, 0.04, 0.3);
    shoe(pen, kit, kit.any(0), -1, [-0.1, -0.16], [-0.16, -0.08], [-0.13, 0.03]);
    shoe(pen, kit, kit.any(0), 1, [0.1, -0.16], [0.16, -0.08], [0.13, 0.03]);
    const y = -0.82;
    glove(pen, kit, [-0.18, -0.42], [-0.34, -0.5], [-0.2, y]);
    glove(pen, kit, [0.18, -0.42], [0.34, -0.5], [0.2, y]);
    drawDie(pen, 0, -0.1, 0.44 * big, [0.3, 0, 0], kit.paint(4));
    pen.curve(kit.steel, 0.035, [[-0.5, y + 0.05], [0, y - 0.02], [0.5, y + 0.05]]);
    for (const x of [-0.2, 0.2]) pen.ball(look.pale, x, y + 0.01, 0.045);
    drawDie(pen, -0.5, y + 0.05, 0.26 * big, [0.7, 0.3, kit.swing(1) * 0.3], kit.paint(1), true);
    drawDie(pen, 0.5, y + 0.05, 0.26 * big, [1.2, 0.3, kit.swing(2) * 0.3], kit.paint(1), true);
  },
  (pen, kit) => { // Six at once
    const { big, tumbling } = kit;
    shadow(pen, kit, 0, 0.04, 0.26);
    person(pen, kit, 0, 0, 0.05, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.25, -0.66], [0.25, -0.66]], feet: [[-0.11, 0], [0.11, 0]], arms: [-1, 1], legs: [1, -1], face: 0.2 }, { size: 0.76, cut: 'trousers', cloth: 5, extra: { mood: 'open', hat: (p) => { for (const s of [-1, 1]) { p.limb(kit.any(s + 1), [[s * 0.3, -0.7], [s * 1.0, -1.35], [s * 1.6, -0.7]], [0.5, 0.36, 0.08]); p.ball(kit.tone(45, 0.75), s * 1.6, -0.62, 0.17, 0.17, 0, 0.06); } } } });
    for (let i = 0; i < 6; i++) {
      const [x, y] = polar(1, Math.PI * (1.02 + i * 0.192));
      drawDie(pen, x * 0.44, -0.55 + y * 0.52, 0.17 * big, [i * 1.3, i * tumbling, i * 0.7 * tumbling], kit.paint(i), true);
    }
  },
  (pen, kit) => { // Out of the cannon
    const { look, big, tumbling } = kit;
    shadow(pen, kit, -0.26, 0.05, 0.34);
    const smoke = lerpColor(look.pale, kit.floor, 0.12);
    pen.at(-0.3, -0.24, 1, (p) => {
      p.form(kit.any(2), (c) => { c.moveTo(-0.16, -0.14); c.lineTo(0.38, -0.18); c.lineTo(0.38, 0.18); c.lineTo(-0.16, 0.14); c.quadraticCurveTo(-0.34, 0, -0.16, -0.14); c.closePath(); });
      for (const x of [-0.06, 0.12]) p.facet(look.pale, [x, -0.15], [x + 0.07, -0.155], [x + 0.07, 0.155], [x, 0.15]);
      p.ball(lerpColor(look.ink, look.pale, 0.12), 0.38, 0, 0.06, 0.19);
    }, -0.62);
    pen.ball(kit.wood, -0.34, -0.12, 0.16);
    for (let i = 0; i < 4; i++) { const [a, b] = polar(0.14, i * 0.785 + 0.2); pen.line(deep(look, kit.wood, 0.5), 0.022, [-0.34 + a, -0.12 + b], [-0.34 - a, -0.12 - b]); }
    pen.ball(kit.any(0), -0.34, -0.12, 0.04);
    for (const [x, y, r] of [[0.06, -0.5, 0.08], [0.17, -0.46, 0.06], [0.05, -0.62, 0.055], [0.22, -0.58, 0.05]]) pen.disc(smoke, x, y, r);
    drawDie(pen, 0.38, -0.8 - tumbling * 0.05, 0.36 * big, [0.6, 0.4 * tumbling, 0.5 * tumbling], kit.paint(3), true);
    // Goggles on for safety, and a cape
    pen.poly(kit.any(1), [[0.27, -0.64], [0.12, -0.72], [0.02, -0.7], [0.12, -0.82], [0.06, -0.9], [0.22, -0.86]]);
    person(pen, kit, 1, -0.6, 0.09, { hands: [[-0.17, -0.9], [0.17, -0.9]], arms: [-1, 1] }, { child: true, size: 0.72, extra: { mood: 'closed' } });
  },
  (pen, kit) => { // One comes down, one goes up
    const { big, tumbling } = kit;
    shadow(pen, kit, 0, 0.05, 0.48);
    pen.poly(kit.any(0), [[-0.1, 0.05], [0, -0.17], [0.1, 0.05]]);
    pen.line(deep(kit.look, kit.wood, 0.6), 0.075, [-0.52, 0.0], [0.52, -0.3]);
    pen.line(kit.wood, 0.05, [-0.52, 0.0], [0.52, -0.3]);
    drawDie(pen, -0.4, -0.05, 0.42 * big, [0.35, 0, -0.27], kit.paint(1));
    const y = -0.62 - tumbling * 0.22;
    for (const x of [0.38, 0.46, 0.54]) pen.line(kit.look.pale, 0.016, [x, -0.38], [x, y + 0.2]);
    glove(pen, kit, [0.38, y], [0.28, y - 0.04], [0.26, y - 0.16]);
    glove(pen, kit, [0.54, y], [0.62, y - 0.04], [0.63, y - 0.16]);
    drawDie(pen, 0.46, y, 0.23 * big, [0.8, 0.2, 0.3 * tumbling], kit.paint(2), true);
  },
  (pen, kit) => { // Ladies and gentlemen
    const { look, big } = kit;
    const red = kit.tone(355, 0.46);
    shadow(pen, kit, -0.24, 0.04, 0.2);
    shadow(pen, kit, 0.34, 0.04, 0.24);
    person(pen, kit, 0, -0.26, 0.05, { hip: [-0.01, -0.46], neck: [0, -0.78], face: 0.4, hands: [[-0.28, -0.92], [0.27, -0.7]], feet: [[-0.1, 0], [0.08, 0]], arms: [-1, 1] }, { size: 0.88, cut: 'coat', top: red, trim: kit.tone(45, 0.72), low: look.pale, shoe: look.ink, style: 9, beard: 0, cloth: 3, extra: { mood: 'laugh', hat: HATS.top(lerpColor(look.ink, look.pale, 0.08), red), held: [(p) => { p.line(look.pale, 0.014, [0, 0.03], [-0.02, -0.2]); p.ball(kit.tone(45, 0.72), -0.022, -0.21, 0.02); }, null] } });
    shoe(pen, kit, kit.any(3), 1, [0.3, -0.16], [0.28, -0.08], [0.28, 0.04]);
    shoe(pen, kit, kit.any(3), 1, [0.42, -0.16], [0.46, -0.08], [0.44, 0.04]);
    drawDie(pen, 0.36, -0.1, 0.36 * big, [0.5, 0, -0.32], kit.paint(0));
    glove(pen, kit, [0.52, -0.3], [0.62, -0.22], [0.52, -0.16]);
    topHat(pen, kit, 0.24, -0.5, 0.95, -0.42);
  },
  (pen, kit) => { // One wheel is plenty
    const { look, big } = kit;
    shadow(pen, kit, 0.02, 0.04, 0.24);
    pen.arc(look.ink, 0.05, 0, -0.16, 0.19, 0, TAU);
    pen.arc(kit.any(2), 0.02, 0, -0.16, 0.16, 0, TAU);
    for (let i = 0; i < 5; i++) { const [a, b] = polar(0.16, i * 0.628); pen.line(kit.steel, 0.01, [a, -0.16 + b], [-a, -0.16 - b]); }
    pen.line(kit.steel, 0.035, [0, -0.16], [0, -0.44]);
    const tilt = kit.swing(6) * 0.2;
    drawDie(pen, 0, -0.42, 0.42 * big, [0.55, 0, tilt], kit.paint(2));
    shoe(pen, kit, kit.any(4), 1, [-0.12, -0.46], [-0.22, -0.32], [-0.08, -0.22]);
    shoe(pen, kit, kit.any(4), 1, [0.13, -0.46], [0.24, -0.26], [0.08, -0.09]);
    glove(pen, kit, [-0.22, -0.62], [-0.38, -0.6], [-0.52, -0.76]);
    glove(pen, kit, [0.23, -0.62], [0.4, -0.62], [0.52, -0.52]);
    topHat(pen, kit, tilt * 1.8, -0.86 - (big - 1) * 0.42, 0.9, tilt);
  },
  (pen, kit) => { // Upside down everything looks the same to a die
    const { big } = kit;
    podium(pen, kit, 0, 0.05, 0.32, 0.17, 4);
    const lean = kit.swing(2) * 0.18;
    glove(pen, kit, [-0.12, -0.34], [-0.24, -0.27], [-0.18, -0.16]);
    glove(pen, kit, [0.12, -0.34], [0.24, -0.27], [0.18, -0.16]);
    shoe(pen, kit, kit.any(1), -1, [-0.09, -0.68], [-0.19, -0.8], [-0.14, -0.95]);
    shoe(pen, kit, kit.any(1), 1, [0.09, -0.68], [0.24, -0.76], [0.32, -0.9]);
    drawDie(pen, 0, -0.27, 0.42 * big, [0.75, 0, lean], kit.paint(3));
    hopping(pen, kit, kit.paint(3).dot, [0.24, -0.4], [0.42, 0.04], [0.55, 0.08]);
  },
  (pen, kit) => { // She rides two
    const { big } = kit;
    shadow(pen, kit, 0, 0.04, 0.42);
    drawDie(pen, -0.23, 0.05, 0.35 * big, [0.4, 0, -0.09 - kit.tumbling * 0.12], kit.paint(4));
    drawDie(pen, 0.23, 0.05, 0.35 * big, [0.9, 0, 0.09 + kit.tumbling * 0.12], kit.paint(0));
    const y = -0.31 * big;
    person(pen, kit, 0, 0, y, { hip: [0, -0.38], neck: [0, -0.7], hands: [[-0.3, -0.8], [0.3, -0.8]], feet: [[-0.26, 0], [0.26, 0]], arms: [-1, 1], legs: [1, -1] }, { size: 0.76, cut: 'skirt', cloth: 5, extra: { mood: 'laugh', held: [(p) => p.limb(kit.any(2), [[0, 0], [-0.1, 0.1], [-0.06, 0.2], [-0.16, 0.3]], [0.012, 0.02, 0.02, 0.01], 0.008), (p) => p.limb(kit.any(2), [[0, 0], [0.1, 0.1], [0.06, 0.2], [0.16, 0.3]], [0.012, 0.02, 0.02, 0.01], 0.008)] } });
  },
  (pen, kit) => { // Nobody asked the one below
    const { look, big } = kit;
    const hide = lerpColor(kit.tone(215, 0.58), look.pale, 0.12);
    const dark = deep(look, hide, 0.2);
    shadow(pen, kit, 0, 0.04, 0.34);
    drawDie(pen, 0, 0.05, 0.36 * big, [0.45, 0, 0], kit.paint(1));
    const y = 0.05 - 0.37 * big;
    pen.at(0, y, 1, (p) => {
      p.curve(dark, 0.022, [[-0.26, -0.36], [-0.38, -0.34], [-0.4, -0.22]]);
      p.limb(dark, [[-0.16, -0.24], [-0.32, -0.14], [-0.38, -0.05]], [0.075, 0.065, 0.06]);
      p.limb(dark, [[0.14, -0.3], [0.3, -0.2], [0.4, -0.18]], [0.07, 0.06, 0.055]);
      p.limb(hide, [[-0.04, -0.22], [0, -0.04]], [0.09, 0.07]);
      p.blob(hide, [[-0.28, -0.3], [-0.22, -0.48], [0, -0.54], [0.2, -0.46], [0.24, -0.3], [0.08, -0.18], [-0.16, -0.18]]);
      p.blob(kit.any(0), [[-0.16, -0.51], [0.03, -0.55], [0.09, -0.34], [-0.1, -0.3]]);
      p.disc(kit.tone(45, 0.74), -0.035, -0.43, 0.045);
      p.limb(hide, [[0.34, -0.42], [0.5, -0.4], [0.55, -0.54], [0.48, -0.66]], [0.07, 0.045, 0.034, 0.028]);
      p.ball(hide, 0.27, -0.48, 0.15, 0.14);
      p.blob(dark, [[0.2, -0.58], [0.06, -0.6], [0.02, -0.44], [0.1, -0.34], [0.2, -0.4]]);
      p.disc(look.ink, 0.33, -0.51, 0.017);
      p.arc(look.ink, 0.013, 0.34, -0.42, 0.04, 0.5, 2.2);
      p.ball(kit.any(2), 0.26, -0.63, 0.06, 0.035);
    }, kit.swing(5) * 0.1);
  },
  (pen, kit) => { // After every act
    const { look, big } = kit;
    shadow(pen, kit, -0.2, 0.05, 0.22);
    person(pen, kit, 0, -0.24, 0.06, { hip: [-0.05, -0.46], neck: [0.04, -0.75], face: 0.8, nod: 0.15, hands: [[0.1, -0.6], [0.24, -0.42]], feet: [[-0.13, 0], [0.08, 0]], arms: [1, 1], legs: [-1, -1] }, { cut: 'trousers', extra: { mood: 'calm', hat: HATS.cap(kit.any(3), 1), lap: (p) => { p.line(kit.wood, 0.025, [0.02, -0.76], [0.38, -0.1]); p.poly(kit.tone(45, 0.66), [[0.33, -0.13], [0.42, -0.17], [0.54, 0.0], [0.38, 0.03]]); } } });
    for (const [i, [x, y]] of ([[0.32, 0.06], [0.42, 0.08], [0.52, 0.05], [0.37, 0.0], [0.47, 0.0], [0.42, -0.06], [0.58, 0.1], [0.27, 0.12]] as const).entries()) pen.ball([look.ink, look.pale, kit.any(i)][i % 3], x, y, 0.048);
    drawDie(pen, 0.42, -0.56 - kit.tumbling * 0.1, 0.26 * big, [0.6, 0.5, kit.swing(4) * 0.8], { ...kit.paint(2), mark: (p, face, i) => { if ((face + i) % 3 === 0) p.disc(kit.paint(2).dot, 0, 0, 0.098); else p.arc(deep(look, kit.paint(2).body, 0.4), 0.02, 0, 0, 0.09, 0, TAU); } }, true);
  },
  (pen, kit) => { // On the swing
    const { look, big } = kit;
    shadow(pen, kit, 0, 0.04, 0.26);
    const tilt = kit.swing(1) * 0.2;
    pen.at(0, -1.12, 1, (p) => {
      for (const x of [-0.24, 0.24]) p.line(look.pale, 0.018, [x, 0], [x, 0.8]);
      p.line(kit.wood, 0.045, [-0.29, 0.8], [0.29, 0.8]);
      shoe(p, kit, kit.any(3), 1, [-0.05, 0.76], [0.1, 0.8], [0.06, 0.94]);
      shoe(p, kit, kit.any(3), 1, [0.08, 0.76], [0.26, 0.8], [0.26, 0.92]);
      drawDie(p, 0, 0.79, 0.4 * big, [0.6, 0, 0], kit.paint(4));
      for (const x of [-0.24, 0.24]) p.ball(look.pale, x, 0.5, 0.042);
      p.line(kit.wood, 0.04, [-0.32, 0], [0.32, 0]);
    }, tilt);
    pen.line(kit.wood, 0.05, [-0.44, 0.05], [-0.38, -1.12], [0.38, -1.12], [0.44, 0.05]);
  },
];

// scheme-mode: semantic — bg tints the ground, foregrounds paint rings, dice and clothes
export const diceTumbleCircus: PatternGenerator = {
  name: 'dice-tumble-circus',
  displayName: 'Dice Tumble Circus',
  description:
    'A small circus where the dice are the acrobats: they stand on one corner, fly through a paper fire and ride one wheel. A seal keeps the dot that a five has lost, and a ladybird insists that she is a die too.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const diceSize = getParam(options, paramDefs, 'diceSize');
    const tumbling = getParam(options, paramDefs, 'tumbling');
    const acts = getParam(options, paramDefs, 'acts');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335, 95);
    const [slideX, slideY, firstAct, groundHue] = rolls(forkRand(rand), 4);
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
    const ground = single ? lerpColor(ink, look.brights[0], night ? 0.2 : 0.42) : lerpColor(near(look, [355, 215, 285][Math.floor(groundHue * 3)], night ? 0.24 : 0.36), ink, 0.14);

    // Large dots all over the ground
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    const [stepX, stepY] = [1.56, 0.93];
    const dotStep = stepX / 4;
    const dotRow = stepY / 3;
    for (let j = Math.floor(-halfY / dotRow) - 3; j * dotRow < halfY + dotRow * 3; j++) for (let i = Math.floor(-halfX / dotStep) - 3; i * dotStep < halfX + dotStep * 3; i++) {
      pen.disc(lerpColor(ground, pale, 0.13), (i + slideX * 4 + wrap(j, 2) * 0.5) * dotStep, (j + slideY * 3) * dotRow, 0.115, 0.075);
    }

    const sand = single ? toned(look, look.brights[0], night ? 0.42 : 0.7) : null;
    for (let row = Math.floor(-halfY / stepY) - 2; (row + slideY) * stepY < halfY + 1.4; row++) {
      const y = (row + slideY) * stepY;
      const first = Math.floor(-halfX / stepX) - 2;
      const last = Math.ceil(halfX / stepX) + 1;
      const places = Array.from({ length: last - first + 1 }, (_, k) => {
        const col = first + k;
        return { col, x: (col + slideX + wrap(row, 2) * 0.5) * stepX };
      }).filter(({ x }) => Math.abs(x) < halfX + 0.95);
      const wears = (col: number, k: number, behind: string) => wearOf(look, wearAt(col, row, k), behind, [...strong, pale]);

      // The crowd sits in the gap between two rings
      for (const { col, x } of places) {
        const own = rolls(placeAt(col, row, 5), 12);
        for (let k = 0; k < 3; k++) {
          const [cx, cy] = [x + stepX / 2 + (k - 1) * 0.2, y - 0.2 + (k % 2) * 0.05];
          if (own[k] < 0.22) {
            const body = strong[Math.floor(own[k + 3] * strong.length)];
            drawDie(pen, cx, cy + 0.06, 0.19, [0.4 + own[k + 6], 0, (own[k + 9] - 0.5) * 0.3], { body, dot: distinct(body, [pale, ink], 120) });
            continue;
          }
          const wear = wears(col, k + 4, ground);
          pen.blob(wear.top, [[cx - 0.1, cy + 0.12], [cx - 0.085, cy], [cx, cy - 0.04], [cx + 0.085, cy], [cx + 0.1, cy + 0.12]]);
          pen.at(cx, cy - 0.08, 0.082, (p) => drawHead(p, wear, (own[k + 6] - 0.5) * 1.2, false, pick(['smile', 'open', 'laugh'] as const, own[k + 9]), own[k + 3] < 0.2 ? HATS.cap(strong[k % strong.length], 0) : undefined), 0, false, 0.15);
        }
      }
      for (const { col, x } of places) {
        const own = rolls(placeAt(col, row, 0), 14);
        const color = strong[wrap(col + row * 2, strong.length)];
        const floor = sand ? lerpColor(sand, pale, wrap(col, 2) * 0.18) : lerpColor(toned(look, color, night ? 0.4 : 0.84), near(look, 40, night ? 0.36 : 0.86), 0.3);
        // The ring and its padded edge
        const [rx, ry] = [0.72, 0.31];
        pen.disc(lerpColor(ground, ink, 0.4), x + 0.03, y + 0.09, rx + 0.02, ry + 0.02);
        pen.ball(deep(look, color, 0.25), x, y + 0.065, rx, ry);
        pen.ball(color, x, y, rx, ry);
        for (let i = 0; i < 24; i += 2) {
          const [a, b] = [(i / 24) * TAU, ((i + 1) / 24) * TAU];
          const at = (turn: number, by: number): Dot => [x + Math.cos(turn) * (rx - by), y + Math.sin(turn) * (ry - by * 0.62)];
          pen.facet(distinct(color, [pale, ink], 90), at(a, 0.006), at((a + b) / 2, 0.004), at(b, 0.006), at(b, 0.085), at((a + b) / 2, 0.083), at(a, 0.085));
        }
        pen.ball(floor, x, y + 0.01, rx - 0.09, ry - 0.06);
        for (let i = 0; i < 5; i++) pen.disc(lerpColor(floor, i % 2 ? ink : pale, 0.2), x + (own[i + 4] - 0.5) * 1.0, y + (own[i + 9] - 0.5) * 0.3, 0.02 + own[i + 4] * 0.02, 0.013 + own[i + 4] * 0.012);

        const turn = Math.floor(own[1] * strong.length);
        const paint = (k: number, change: Partial<Paint> = {}): Paint => {
          const body = k % 2 === 0 && !night ? pale : k % 3 === 2 ? pale : distinct(floor, [strong[wrap(turn + k, strong.length)], ...strong, ink], 75);
          return { body, dot: distinct(body, body === pale ? [strong[wrap(turn + k + 1, strong.length)], ink] : [pale, ink], 150), lie: wrap(turn + k, 3), ...change };
        };
        const kit: Kit = {
          look, wood, floor, paint, tumbling,
          steel: lerpColor(ink, pale, 0.55),
          any: (k) => strong[wrap(k + turn, strong.length)],
          tone: (h, l) => near(look, h, l),
          swing: (k) => (rolls(placeAt(col, row, 1), 8)[k % 8] * 2 - 1) * tumbling,
          big: diceSize,
          wears: [0, 1].map((k) => wears(col, k, floor)),
        };
        if (own[0] < acts) pen.at(x, y, 1, (p) => ACTS[wrap(col * 5 + row * 7 + Math.floor(firstAct * ACTS.length), ACTS.length)](p, kit));
        else {
          // Only a small one that still practises
          shadow(pen, kit, x + 0.03, y + 0.03, 0.17);
          drawDie(pen, x, y + 0.05, 0.27 * diceSize, [own[2] * 3, 0, 0], paint(wrap(col, 3)));
          hopping(pen, { ...kit, floor }, paint(1).dot, [x + 0.12, y - 0.1], [x + 0.3, y + 0.06], [x + 0.42, y + 0.02]);
        }
      }
    }
    ctx.restore();
  },
};
