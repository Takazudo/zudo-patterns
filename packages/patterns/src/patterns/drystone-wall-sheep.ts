import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gaps', label: 'Life in the Gaps', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'sheep', label: 'Sheep', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Height of the laid stones and of the upright ones on top */
const BODY = 0.6;
const COPING = 0.17;
const TOP = BODY + COPING;

// ── Sheep, with the feet at y = 0 ─────────

interface Fleece {
  wool: string;
  curl: string;
  skin: string;
  /** Eyes, gold with a flat pupil */
  gaze: string;
  /** Mouth and closed eyes */
  line: string;
}
type SheepMood = 'calm' | 'asleep' | 'surprised';

/** A cloud of wool along an outline */
function woolly(pen: Pen, wool: string, outline: readonly Dot[], bump: number) {
  const spots = sampleLimb([...outline, outline[0]], [bump], 5);
  const middle: Dot = [outline.reduce((sum, p) => sum + p[0], 0) / outline.length, outline.reduce((sum, p) => sum + p[1], 0) / outline.length];
  pen.form(wool, (c) => {
    let [x0, y0] = spots[0];
    spots.forEach(([x, y], i) => {
      if (i && i < spots.length - 1 && Math.hypot(x - x0, y - y0) < bump * 1.25) return;
      const out = Math.atan2(y - middle[1], x - middle[0]);
      c.arc(x, y, bump, out - 1.35, out + 1.35);
      [x0, y0] = [x, y];
    });
    c.closePath();
  });
  pen.form(wool, (c) => traceSmooth(c, outline), 0);
}

const curls = (pen: Pen, color: string, spots: readonly Dot[], r: number) => {
  spots.forEach(([x, y], i) => pen.arc(color, r * 0.36, x, y, r, i * 1.7, i * 1.7 + 3.5));
};

/** A long calm face, with the middle between the eyes at the origin and a radius of one */
function sheepFace(pen: Pen, { wool, curl, skin, line, gaze }: Fleece, mood: SheepMood, front = false) {
  if (front) {
    for (const side of [-1, 1]) pen.blob(skin, [[side * 0.5, -0.36], [side * 1.2, -0.42], [side * 1.75, 0.02], [side * 1.3, 0.26], [side * 0.6, 0.12]]);
    pen.blob(skin, [[0, -0.9], [0.7, -0.6], [0.7, 0.2], [0.5, 1.12], [0, 1.36], [-0.5, 1.12], [-0.7, 0.2], [-0.7, -0.6]]);
  } else {
    pen.blob(skin, [[-0.5, -0.4], [-1.05, -0.62], [-1.75, -0.2], [-1.35, 0.14], [-0.6, 0.1]]);
    pen.blob(skin, [[-0.72, -0.5], [0, -0.94], [0.66, -0.6], [1.08, 0.3], [1.42, 0.98], [1.06, 1.42], [0.5, 1.26], [-0.2, 0.7], [-0.78, 0.4]]);
  }
  woolly(pen, wool, front ? [[-0.5, -0.8], [0, -1.12], [0.5, -0.8], [0, -0.62]] : [[-0.7, -0.7], [-0.1, -1.1], [0.42, -0.86], [-0.1, -0.6]], 0.3);
  curls(pen, curl, front ? [[0, -0.9]] : [[-0.2, -0.86]], 0.17);
  const eyes: readonly Dot[] = front ? [[-0.36, -0.04], [0.36, -0.04]] : [[0.14, -0.02]];
  for (const [x, y] of eyes) {
    if (mood === 'asleep') pen.arc(line, 0.12, x, y, 0.18, 0.05 * Math.PI, 0.95 * Math.PI);
    else {
      const open = mood === 'calm' ? 0.12 : 0.16;
      pen.disc(gaze, x, y, 0.2, open);
      pen.line(pen.look.ink, 0.075, [x - 0.08, y + 0.01], [x + 0.08, y + 0.01]);
      if (mood === 'calm') pen.arc(deep(pen.look, skin, 0.5), 0.09, x, y + 0.06, 0.24, 1.15 * Math.PI, 1.85 * Math.PI);
    }
  }
  if (front) {
    for (const side of [-1, 1]) pen.disc(line, side * 0.14, 0.88, 0.06, 0.05);
    pen.arc(line, 0.08, 0, 0.86, 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
  } else {
    pen.disc(line, 1.2, 0.92, 0.07, 0.06);
    pen.curve(line, 0.08, [[1.18, 1.2], [0.94, 1.14], [0.78, 0.94]]);
  }
}

const WOOL: readonly Dot[] = [[-0.26, -0.3], [-0.16, -0.44], [0.02, -0.47], [0.2, -0.43], [0.27, -0.29], [0.2, -0.16], [0, -0.12], [-0.2, -0.16]];
const CURLS: readonly Dot[] = [[-0.16, -0.32], [-0.04, -0.4], [0.1, -0.36], [0.02, -0.26], [-0.12, -0.21], [0.16, -0.24]];

/** Stands or grazes, looking to the right */
function standingSheep(pen: Pen, fleece: Fleece, mood: SheepMood = 'calm', head: Dot = [0.31, -0.44], turn = 0, step = 0) {
  const far = lerpColor(fleece.skin, pen.look.ink, 0.25);
  for (const [x, dx, tone] of [[-0.12, step, far], [0.16, -step, far], [-0.17, -step, fleece.skin], [0.11, step, fleece.skin]] as const) pen.limb(tone, [[x, -0.2], [x + dx * 0.4, -0.1], [x + dx, -0.015]], [0.032, 0.024, 0.024]);
  pen.ball(fleece.wool, -0.29, -0.31, 0.05, 0.065, 0.3);
  woolly(pen, fleece.wool, WOOL, 0.06);
  curls(pen, fleece.curl, CURLS, 0.032);
  pen.at(head[0], head[1], 0.105, (h) => sheepFace(h, fleece, mood), turn, false, 0.13);
}

function lyingSheep(pen: Pen, fleece: Fleece, mood: SheepMood = 'asleep') {
  for (const x of [-0.12, 0.14]) pen.limb(fleece.skin, [[x, -0.05], [x + 0.13, -0.022]], [0.028, 0.024]);
  woolly(pen, fleece.wool, WOOL.map(([x, y]) => [x * 1.06, (y + 0.1) * 0.86] as Dot), 0.058);
  curls(pen, fleece.curl, CURLS.map(([x, y]) => [x, (y + 0.1) * 0.86] as Dot), 0.032);
  pen.at(0.31, -0.23, 0.105, (h) => sheepFace(h, fleece, mood), 0.35, false, 0.13);
}

/** Looks over the wall, with both front legs on this side. The top of the wall is at y = 0. */
function climbingSheep(pen: Pen, fleece: Fleece, mood: SheepMood, out: number) {
  woolly(pen, fleece.wool, [[-0.23, 0.02], [-0.22, -0.2], [-0.1, -0.33 - out], [0.1, -0.33 - out], [0.22, -0.2], [0.23, 0.02], [0, 0.07]], 0.06);
  curls(pen, fleece.curl, [[-0.14, -0.1], [0.15, -0.14], [-0.12, -0.24], [0.12, -0.26], [0, -0.02]], 0.032);
  for (const side of [-1, 1]) {
    pen.limb(fleece.skin, [[side * 0.12, -0.03], [side * 0.14, 0.09], [side * 0.11, 0.2]], [0.036, 0.028, 0.026]);
    pen.limb(lerpColor(fleece.skin, pen.look.ink, 0.5), [[side * 0.11, 0.195], [side * 0.11, 0.225]], [0.03, 0.032]);
  }
  pen.at(0, -0.24 - out, 0.12, (h) => sheepFace(h, fleece, mood, true), 0, false, 0.12);
}

function leapingSheep(pen: Pen, fleece: Fleece) {
  pen.at(0, 0, 1, (p) => {
    for (const [x, y, dx, dy] of [[0.15, -0.2, 0.2, 0.02], [0.1, -0.16, 0.16, 0.08], [-0.17, -0.2, -0.2, 0.1], [-0.13, -0.17, -0.16, 0.14]]) p.limb(fleece.skin, [[x, y], [x + dx * 0.5, y + dy * 0.2], [x + dx, y + dy]], [0.032, 0.025, 0.023]);
    p.ball(fleece.wool, -0.29, -0.35, 0.05, 0.065, 0.3);
    woolly(p, fleece.wool, WOOL, 0.06);
    curls(p, fleece.curl, CURLS, 0.032);
    p.at(0.33, -0.43, 0.105, (h) => sheepFace(h, fleece, 'surprised'), -0.2, false, 0.13);
  }, -0.22);
}

// ── Stones ─────────

interface Rock {
  look: Look;
  tones: string[];
  joint: string;
  moss: string;
}

/** A stone with soft corners, lit from the upper left */
function drawStone(pen: Pen, corners: readonly Dot[], color: string, rock: Rock, roll: number, mossy: boolean) {
  const { look, moss } = rock;
  const n = corners.length;
  const middle: Dot = [corners.reduce((s, p) => s + p[0], 0) / n, corners.reduce((s, p) => s + p[1], 0) / n];
  const shape = (inset: number, dx = 0, dy = 0) => (c: Ctx) => {
    const at = corners.map((p) => between(p, middle, inset));
    const start = between(at[0], at[1], 0.5);
    c.moveTo(start[0] + dx, start[1] + dy);
    for (let i = 1; i <= n; i++) {
      const [a, b] = [at[i % n], at[(i + 1) % n]];
      const r = Math.min(0.03, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.34, Math.hypot(at[i - 1][0] - a[0], at[i - 1][1] - a[1]) * 0.34);
      c.arcTo(a[0] + dx, a[1] + dy, b[0] + dx, b[1] + dy, r);
    }
    c.closePath();
  };
  pen.form(lerpColor(color, look.ink, 0.3), shape(0), 0.01);
  if (pen.pixel < 60) {
    pen.form(color, shape(0.06, 0, -0.004), 0);
    return;
  }
  pen.clip(shape(0), () => {
    pen.form(color, shape(0.03, -0.007, -0.011), 0);
    pen.form(lerpColor(color, look.pale, 0.2), shape(0.2, -0.012, -0.018), 0);
    pen.form(color, shape(0.22, 0.006, 0.008), 0);
    const [x, y] = [mix(corners[0][0], corners[1][0], 0.2 + roll * 0.5), middle[1]];
    if (roll < 0.5) pen.line(lerpColor(color, look.ink, 0.26), 0.007, [x, y - 0.01], [x + 0.05, y + 0.008], [x + 0.08, y]);
    else for (const [dx, dy] of [[0, 0], [0.034, 0.014], [0.012, -0.018]]) pen.disc(lerpColor(color, look.ink, 0.22), x + dx, y + dy, 0.0055);
    if (mossy) pen.limb(moss, [between(corners[0], corners[1], 0.08), between(corners[0], corners[1], 0.45), between(corners[0], corners[1], 0.8)], [0.02, 0.032, 0.012], 0);
  });
}

/** Everything that depends on the place along a wall: y of the ground, and the way from wall to picture */
interface Course {
  ground: (x: number) => number;
  on: (x: number, up: number) => Dot;
}

// ── Life in the gaps. The hole is 0.3 wide and 0.2 high around the origin. ─────────

interface Nook {
  look: Look;
  hole: string;
  stone: string;
  moss: string;
  tone: (hue: number, level: number) => string;
  /** Colours that stand out from the stones */
  any: (k: number) => string;
  warm: string;
}
type Tenant = { hole?: 'round' | 'low' | 'none'; draw: (pen: Pen, nook: Nook) => void };

const eye = (pen: Pen, x: number, y: number, r: number) => {
  pen.disc(pen.look.ink, x, y, r);
  pen.disc(pen.look.pale, x - r * 0.3, y - r * 0.35, r * 0.34);
};

const wren = (pen: Pen, tone: string, belly: string, beak: string, sings = false) => {
  pen.limb(tone, [[-0.09, -0.06], [-0.16, -0.18]], [0.03, 0.022]);
  for (const x of [-0.01, 0.035]) pen.line(beak, 0.012, [x, 0], [x, 0.045]);
  pen.blob(tone, [[-0.11, -0.05], [-0.04, -0.13], [0.05, -0.17], [0.12, -0.11], [0.09, -0.01], [0, 0.03], [-0.08, 0.01]]);
  pen.disc(belly, 0.05, -0.035, 0.055, 0.045);
  for (const k of [0, 1, 2]) pen.line(lerpColor(tone, pen.look.ink, 0.4), 0.009, [-0.06 + k * 0.02, -0.07 + k * 0.024], [0.01 + k * 0.01, -0.075 + k * 0.026]);
  if (sings) {
    pen.facet(beak, [0.11, -0.13], [0.19, -0.18], [0.12, -0.105]);
    pen.facet(beak, [0.115, -0.105], [0.18, -0.1], [0.105, -0.085]);
  } else pen.facet(beak, [0.113, -0.125], [0.185, -0.105], [0.11, -0.09]);
  pen.line(belly, 0.012, [0.035, -0.135], [0.085, -0.128]);
  eye(pen, 0.075, -0.112, 0.014);
};

const TENANTS: readonly Tenant[] = [
  { // A wren feeds its children
    draw: (pen, { look, tone, any }) => {
      const straw = tone(44, 0.6);
      for (const [x, y] of [[-0.06, 0.0], [0.0, -0.025], [0.06, 0.0]]) {
        pen.ball(lerpColor(tone(26, 0.5), look.pale, 0.3), x, y + 0.03, 0.03);
        pen.facet(tone(46, 0.75), [x - 0.022, y - 0.028], [x + 0.022, y - 0.028], [x, y + 0.02]);
        pen.facet(any(0), [x - 0.012, y - 0.026], [x + 0.012, y - 0.026], [x, y + 0.008]);
      }
      pen.blob(straw, [[-0.12, 0.03], [0, 0.055], [0.12, 0.03], [0.09, 0.1], [-0.09, 0.1]]);
      for (let i = 0; i < 6; i++) pen.line(lerpColor(straw, look.ink, 0.4), 0.008, [-0.1 + i * 0.035, 0.05], [-0.06 + i * 0.032, 0.085]);
      pen.at(-0.21, 0.02, 0.9, (p) => wren(p, tone(26, 0.42), tone(40, 0.8), tone(40, 0.4)));
    },
  },
  { // A weasel wants to know who is there
    draw: (pen, { look, tone }) => {
      const fur = tone(24, 0.5);
      const chest = lerpColor(look.pale, tone(40, 0.8), 0.2);
      pen.limb(fur, [[-0.05, 0.08], [-0.03, -0.06], [0.06, -0.16], [0.1, -0.24]], [0.05, 0.052, 0.045, 0.04]);
      pen.limb(chest, [[-0.02, 0.06], [0.0, -0.05], [0.08, -0.15], [0.13, -0.215]], [0.022, 0.026, 0.024, 0.02], 0);
      for (const x of [0.055, 0.125]) pen.ball(fur, x, -0.325, 0.02);
      pen.blob(fur, [[0.04, -0.27], [0.08, -0.33], [0.15, -0.32], [0.225, -0.255], [0.17, -0.225], [0.08, -0.22]]);
      pen.disc(chest, 0.16, -0.238, 0.034, 0.014, 0.1);
      pen.disc(look.ink, 0.22, -0.258, 0.014);
      eye(pen, 0.135, -0.283, 0.014);
      for (const [x, y] of [[0.05, -0.06], [-0.01, 0.0]]) pen.limb(fur, [[x, y], [x + 0.07, y + 0.05]], [0.018, 0.014]);
    },
  },
  { // A mouse at home
    hole: 'round',
    draw: (pen, { look, tone, any, warm }) => {
      pen.disc(warm, 0, 0.01, 0.1, 0.095);
      const fur = tone(30, 0.6);
      pen.curve(fur, 0.014, [[-0.04, 0.08], [-0.13, 0.1], [-0.17, 0.07]]);
      pen.blob(fur, [[-0.05, 0.1], [-0.045, 0.02], [0, -0.02], [0.045, 0.02], [0.05, 0.1]]);
      for (const side of [-1, 1]) {
        pen.ball(fur, side * 0.045, -0.075, 0.032);
        pen.disc(tone(350, 0.66), side * 0.045, -0.075, 0.018);
      }
      pen.blob(fur, [[0, -0.075], [0.045, -0.05], [0.035, 0], [0, 0.025], [-0.035, 0], [-0.045, -0.05]]);
      for (const side of [-1, 1]) eye(pen, side * 0.018, -0.033, 0.009);
      pen.disc(look.ink, 0, 0.012, 0.008);
      pen.box(any(1), -0.045, 0.045, 0.09, 0.05, 0.008, 0.01);
      // The door stands open
      pen.poly(any(0), [[0.11, -0.1], [0.2, -0.13], [0.2, 0.13], [0.11, 0.1]], 0.014);
      pen.disc(warm, 0.18, 0.0, 0.01);
      pen.disc(warm, -0.17, -0.06, 0.055);
      pen.box(look.ink, -0.195, -0.11, 0.05, 0.02, 0.005, 0);
      pen.box(warm, -0.19, -0.09, 0.04, 0.05, 0.005, 0.01);
    },
  },
  { // A toad under its umbrella
    hole: 'low',
    draw: (pen, { look, tone, any }) => {
      const skin = tone(90, 0.44);
      pen.line(look.pale, 0.02, [0.13, 0.09], [0.12, -0.16]);
      pen.form(any(0), (c) => {
        c.moveTo(-0.04, -0.13);
        c.quadraticCurveTo(0.12, -0.33, 0.28, -0.13);
        c.quadraticCurveTo(0.12, -0.17, -0.04, -0.13);
      });
      for (const [x, y] of [[0.06, -0.19], [0.14, -0.225], [0.2, -0.175]]) pen.disc(look.pale, x, y, 0.014);
      pen.blob(skin, [[-0.13, 0.09], [-0.12, -0.02], [-0.05, -0.06], [0.05, -0.055], [0.1, 0], [0.11, 0.09]]);
      for (const side of [-1, 1]) {
        pen.ball(skin, side * 0.055 - 0.01, -0.06, 0.032);
        eye(pen, side * 0.055 - 0.01, -0.063, 0.016);
        pen.blob(skin, [[side * 0.08, 0.02], [side * 0.15, 0.06], [side * 0.13, 0.1], [side * 0.05, 0.1]]);
      }
      pen.curve(look.ink, 0.011, [[-0.08, 0.0], [-0.01, 0.022], [0.06, 0.0]]);
      pen.disc(lerpColor(skin, look.pale, 0.45), -0.01, 0.06, 0.055, 0.028);
      for (const [x, y] of [[-0.09, 0.03], [0.07, 0.035], [-0.04, -0.03]]) pen.disc(lerpColor(skin, look.ink, 0.35), x, y, 0.008);
    },
  },
  { // A small owl who was asleep until now
    hole: 'round',
    draw: (pen, { look, tone }) => {
      const coat = tone(28, 0.46);
      pen.blob(coat, [[-0.09, 0.12], [-0.095, -0.06], [-0.05, -0.12], [0.05, -0.12], [0.095, -0.06], [0.09, 0.12]]);
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) pen.disc(look.pale, (i - 1) * 0.046 + (j % 2) * 0.02, 0.03 + j * 0.032, 0.0095);
      for (const side of [-1, 1]) pen.ball(lerpColor(look.pale, coat, 0.15), side * 0.038, -0.052, 0.038, 0.04, 0, 0.01);
      pen.disc(tone(48, 0.76), -0.038, -0.052, 0.024);
      pen.disc(look.ink, -0.038, -0.052, 0.013);
      pen.arc(look.ink, 0.012, 0.038, -0.056, 0.018, 0.1 * Math.PI, 0.9 * Math.PI);
      for (const side of [-1, 1]) pen.line(lerpColor(coat, look.ink, 0.5), 0.016, [side * 0.01, -0.09], [side * 0.07, -0.115]);
      pen.facet(tone(40, 0.6), [-0.012, -0.04], [0.012, -0.04], [0, -0.008]);
      for (const x of [-0.045, 0.04]) for (const k of [-1, 0, 1]) pen.line(tone(40, 0.6), 0.013, [x, 0.105], [x + k * 0.016, 0.13]);
    },
  },
  { // Three hedgehogs in one bed
    hole: 'low',
    draw: (pen, { look, tone }) => {
      const spines = tone(24, 0.34);
      const face2 = tone(34, 0.74);
      for (const [x, y, s] of [[0.09, 0.03, 0.8], [-0.03, 0.035, 1]]) pen.at(x, y, s, (p) => {
        p.form(spines, (c) => {
          for (let i = 0; i <= 12; i++) {
            const a = Math.PI + (i / 12) * Math.PI * 1.05;
            c.lineTo(...polar(0.1, a - 0.1, 0, 0.05));
            c.lineTo(...polar(0.128, a, 0, 0.05));
          }
          c.closePath();
        });
        for (const [a, r] of [[3.6, 0.07], [4.2, 0.08], [4.8, 0.07], [5.4, 0.08], [4.5, 0.045]]) p.line(lerpColor(spines, look.pale, 0.4), 0.009, polar(r, a, 0, 0.05), polar(r + 0.024, a, 0, 0.05));
        p.blob(face2, [[-0.05, 0.06], [-0.075, 0.0], [-0.12, 0.015], [-0.165, 0.045], [-0.12, 0.066]]);
        p.disc(look.ink, -0.165, 0.042, 0.012);
        p.arc(look.ink, 0.01, -0.1, 0.02, 0.013, 0.1 * Math.PI, 0.9 * Math.PI);
      });
      for (let i = 0; i < 7; i++) pen.at(-0.14 + i * 0.045, 0.1, 1, (p) => p.disc(i % 2 ? tone(40, 0.6) : tone(16, 0.44), 0, 0, 0.032, 0.013), (i % 3) * 0.5 - 0.5);
    },
  },
  { // A web that has caught the morning
    draw: (pen, { look, tone }) => {
      const thread = withAlpha(look.pale, 0.85);
      const spokes = Array.from({ length: 8 }, (_, i) => polar(i % 2 ? 0.16 : 0.135, i * 0.785 + 0.3, 0.01, -0.01));
      for (const end of spokes) pen.line(thread, 0.006, [0.01, -0.01], end);
      for (const k of [0.3, 0.55, 0.8]) pen.stroke(thread, 0.006, (c) => {
        spokes.forEach((end, i) => {
          const [a, b] = [between([0.01, -0.01], end, k), between([0.01, -0.01], spokes[(i + 1) % 8], k)];
          if (!i) c.moveTo(...a);
          c.quadraticCurveTo(...between(between(a, b, 0.5), [0.01, -0.01], 0.16), ...b);
        });
      });
      for (const [i, k] of [[0, 0.55], [2, 0.8], [3, 0.3], [5, 0.55], [6, 0.8], [7, 0.3]]) pen.disc(look.pale, ...between([0.01, -0.01], spokes[i], k), 0.009);
      const body = tone(280, 0.36);
      for (const side of [-1, 1]) for (const k of [-0.5, 0, 0.5]) pen.curve(body, 0.009, [[0.06, 0.03], [0.06 + side * 0.035, 0.015 + k * 0.03], [0.06 + side * 0.05, 0.04 + k * 0.05]]);
      pen.ball(body, 0.06, 0.035, 0.026, 0.03, 0, 0.009);
      pen.disc(look.pale, 0.06, 0.04, 0.008);
    },
  },
  { // Bumblebees with a front garden
    hole: 'round',
    draw: (pen, { look, tone }) => {
      const bee = (x: number, y: number, s: number, turn: number) => pen.at(x, y, s, (p) => {
        for (const t of [-0.7, 0.1]) p.at(0, -0.03, 1, (w) => w.ball(withAlpha(look.pale, 0.9), 0, -0.035, 0.02, 0.038, 0, 0.007), t);
        const body = (c: Ctx) => c.ellipse(0, 0, 0.055, 0.04, 0, 0, TAU);
        p.form(tone(46, 0.75), body, 0.01);
        p.clip(body, () => { for (const k of [-0.03, 0.012]) p.flat(look.ink, k, -0.05, 0.02, 0.1); });
        p.disc(look.ink, 0.055, -0.004, 0.022);
      }, turn);
      bee(0.02, 0.03, 1.05, 0);
      bee(-0.18, -0.13, 1, 0.2);
      bee(0.2, -0.18, 0.9, -0.3);
      pen.curve(withAlpha(look.pale, 0.8), 0.008, [[-0.13, -0.12], [-0.05, -0.17], [0.04, -0.12], [0.14, -0.16]]);
      for (const [x, k] of [[-0.12, 0], [-0.07, 1], [0.1, 1], [0.14, 0]]) {
        pen.line(tone(130, 0.42), 0.01, [x, 0.12], [x * 1.05, 0.06]);
        for (let i = 0; i < 5; i++) pen.disc(k ? tone(330, 0.6) : look.pale, ...polar(0.017, i * 1.256, x * 1.05, 0.05), 0.012);
        pen.disc(tone(46, 0.75), x * 1.05, 0.05, 0.009);
      }
    },
  },
  { // Somebody has lost a glove
    hole: 'none',
    draw: (pen, { look, any }) => {
      const wool = any(0);
      pen.at(0, 0.02, 1.15, (p) => {
        const hand = (c: Ctx) => {
          c.moveTo(-0.055, 0.1);
          c.lineTo(-0.06, -0.04);
          for (let i = 0; i < 4; i++) {
            const x = -0.06 + i * 0.032;
            const tall = [0.12, 0.155, 0.15, 0.115][i];
            c.lineTo(x, -tall);
            c.arc(x + 0.015, -tall, 0.015, Math.PI, 0);
            c.lineTo(x + 0.031, -0.05);
          }
          c.lineTo(0.066, 0.0);
          c.lineTo(0.105, -0.045);
          c.arc(0.118, -0.032, 0.017, -2.4, 0.8);
          c.lineTo(0.07, 0.06);
          c.lineTo(0.06, 0.1);
          c.closePath();
        };
        p.form(wool, hand);
        p.clip(hand, () => { for (const y of [-0.03, 0.01]) p.flat(light(look, wool, 0.7), -0.1, y, 0.2, 0.016); });
        p.box(light(look, wool, 0.7), -0.065, 0.07, 0.135, 0.06, 0.012, 0.012);
        for (const x of [-0.04, -0.012, 0.016, 0.044]) p.line(wool, 0.01, [x, 0.08], [x, 0.12]);
      }, -0.16);
    },
  },
  { // A lizard in the sun
    hole: 'none',
    draw: (pen, { look, tone }) => {
      const skin = tone(140, 0.44);
      pen.disc(withAlpha(near(look, 50, 0.9), 0.45), 0.02, 0, 0.27, 0.14);
      for (const [x, y, dx, dy] of [[-0.05, 0, -0.06, -0.075], [-0.04, 0.01, -0.02, 0.085], [0.09, -0.01, 0.05, -0.08], [0.08, 0.01, 0.07, 0.075]]) {
        pen.curve(skin, 0.022, [[x, y], [x + dx * 0.9, y + dy * 0.4], [x + dx, y + dy]]);
        for (const k of [-0.5, 0, 0.5]) pen.line(skin, 0.007, [x + dx, y + dy], [x + dx + k * 0.03, y + dy + Math.sign(dy) * 0.02]);
      }
      pen.limb(skin, [[-0.3, 0.06], [-0.2, 0.05], [-0.1, 0.0], [0.02, -0.005], [0.12, 0.0], [0.17, -0.01]], [0.004, 0.014, 0.027, 0.037, 0.031, 0.024]);
      pen.blob(skin, [[0.14, -0.035], [0.2, -0.04], [0.26, -0.015], [0.2, 0.025], [0.14, 0.02]]);
      pen.curve(lerpColor(skin, look.pale, 0.55), 0.011, [[-0.18, 0.04], [-0.08, -0.008], [0.03, -0.014], [0.13, -0.01]]);
      for (let i = 0; i < 5; i++) pen.disc(look.ink, -0.1 + i * 0.045, 0.012, 0.007);
      pen.arc(look.ink, 0.01, 0.205, -0.018, 0.012, 0.1 * Math.PI, 0.9 * Math.PI);
    },
  },
  { // A snail family on a long journey
    hole: 'none',
    draw: (pen, { look, tone, any }) => {
      pen.curve(withAlpha(look.pale, 0.6), 0.022, [[-0.36, 0.09], [-0.28, 0.06], [-0.2, 0.085]]);
      for (const [x, y, s, k] of [[0.12, 0.05, 1, 0], [-0.07, 0.06, 0.7, 1], [-0.19, 0.075, 0.46, 2]]) pen.at(x, y, s, (p) => {
        const body = lerpColor(tone(36, 0.7), look.pale, 0.2);
        p.limb(body, [[-0.12, 0.012], [0.02, 0.01], [0.1, -0.01], [0.13, -0.07]], [0.008, 0.022, 0.022, 0.022]);
        for (const dx of [0.01, 0.045]) {
          p.line(body, 0.01, [0.13, -0.085], [0.12 + dx, -0.135]);
          p.disc(look.ink, 0.12 + dx, -0.137, 0.009);
        }
        p.ball(any(k), -0.01, -0.06, 0.075);
        p.stroke(light(look, any(k), 0.6), 0.013, (c) => { for (let i = 0; i <= 16; i++) c.lineTo(...polar(0.004 + i * 0.0036, i * 0.56, -0.01, -0.06)); });
      });
    },
  },
  { // The builder's lunch
    hole: 'low',
    draw: (pen, { look, any, tone }) => {
      pen.box(any(1), -0.12, -0.12, 0.09, 0.21, 0.02);
      pen.flat(light(look, any(1), 0.6), -0.12, -0.05, 0.09, 0.03);
      pen.box(look.pale, -0.11, -0.165, 0.07, 0.05, 0.012);
      pen.poly(tone(36, 0.7), [[0.0, 0.09], [0.15, 0.09], [0.075, -0.03]]);
      pen.line(tone(120, 0.45), 0.018, [0.02, 0.075], [0.13, 0.075]);
      pen.line(any(0), 0.014, [0.035, 0.05], [0.115, 0.05]);
      for (let i = 0; i < 4; i++) {
        const [x, y] = [0.17 + i * 0.05, 0.096];
        for (const dx of [-0.014, 0, 0.014]) pen.disc(look.ink, x + dx, y, 0.0085);
        if (i === 0) pen.facet(tone(36, 0.7), [x - 0.02, y - 0.012], [x + 0.02, y - 0.012], [x, y - 0.045]);
      }
    },
  },
];

// ── The one who builds the wall ─────────

interface Site {
  look: Look;
  wear: Wear;
  stone: string;
  tone: (hue: number, level: number) => string;
  any: (k: number) => string;
  rock: Rock;
}

const heldStone = (rock: Rock, w = 0.13, h = 0.09) => (pen: Pen) => drawStone(pen, [[-w, -h * 0.7], [w * 0.8, -h], [w, h * 0.5], [-w * 0.7, h]], rock.tones[1], rock, 0.7, false);

function stonePile(pen: Pen, { rock }: Site, x: number, y: number) {
  const spots: readonly (readonly [number, number, number, number])[] = [[-0.2, -0.06, 0.13, 0.07], [0.06, -0.055, 0.14, 0.06], [0.27, -0.05, 0.09, 0.055], [-0.1, -0.17, 0.13, 0.06], [0.14, -0.165, 0.12, 0.06], [0.02, -0.27, 0.13, 0.055]];
  spots.forEach(([dx, dy, w, h], i) => drawStone(pen, [[x + dx - w, y + dy - h * 0.6], [x + dx + w * 0.7, y + dy - h], [x + dx + w, y + dy + h * 0.6], [x + dx - w * 0.8, y + dy + h]], rock.tones[i % rock.tones.length], rock, (i * 0.37) % 1, i === 5));
}

function dog(pen: Pen, x: number, y: number, look: Look, dark: string, sits: boolean) {
  pen.at(x, y, 1, (p) => {
    const white = look.pale;
    if (sits) {
      p.limb(dark, [[-0.12, -0.04], [-0.24, -0.03], [-0.3, -0.08]], [0.028, 0.03, 0.02]);
      p.blob(dark, [[-0.15, 0], [-0.13, -0.16], [-0.02, -0.33], [0.08, -0.32], [0.1, -0.1], [0.08, 0]]);
      p.blob(white, [[0.02, -0.29], [0.095, -0.28], [0.09, -0.12], [0.04, -0.12]], 0);
      for (const dx of [0.02, 0.075]) p.limb(white, [[dx, -0.14], [dx + 0.01, -0.02]], [0.022, 0.022]);
      p.blob(dark, [[-0.02, -0.36], [0.04, -0.45], [0.12, -0.43], [0.2, -0.36], [0.14, -0.31], [0.04, -0.3]]);
      p.blob(white, [[0.1, -0.43], [0.14, -0.41], [0.21, -0.36], [0.14, -0.315], [0.11, -0.35]], 0);
      p.disc(look.ink, 0.208, -0.36, 0.016);
      p.blob(dark, [[0.02, -0.43], [-0.05, -0.41], [-0.055, -0.32], [0.0, -0.34]]);
      eye(p, 0.095, -0.385, 0.012);
    } else {
      p.blob(dark, [[-0.24, -0.02], [-0.22, -0.13], [0, -0.16], [0.16, -0.1], [0.16, 0], [-0.1, 0.01]]);
      p.limb(white, [[0.1, -0.02], [0.24, -0.015]], [0.022, 0.02]);
      p.blob(dark, [[0.1, -0.12], [0.18, -0.17], [0.28, -0.09], [0.32, -0.04], [0.2, -0.02]]);
      p.blob(white, [[0.2, -0.13], [0.33, -0.05], [0.24, -0.025]], 0);
      p.disc(look.ink, 0.325, -0.052, 0.015);
      p.arc(look.ink, 0.01, 0.2, -0.09, 0.014, 0.1 * Math.PI, 0.9 * Math.PI);
    }
  });
}

const BUILDERS: readonly ((pen: Pen, site: Site) => void)[] = [
  (pen, site) => { // Has looked at this stone since breakfast
    const { look, wear, rock, any } = site;
    stonePile(pen, site, 0, 0.02);
    pen.at(0.02, -0.28, 0.9, (p) => drawPerson(p, wear, posed({ hip: [0, 0], neck: [0.05, -0.3], face: 0.8, nod: 0.22, hands: [[0.12, -0.24], [0.3, -0.13]], feet: [[0.17, 0.28], [0.26, 0.3]], legs: [-1, -1], arms: [-1, -1] }), {
      mood: 'calm',
      hat: HATS.cap(any(2), 0.8),
      held: [null, (h) => h.at(0.09, -0.02, 1, heldStone(rock))],
    }), 0, false, 0.022);
    for (const [x, y, r] of [[0.28, -0.76, 0.02], [0.37, -0.83, 0.032]]) pen.ball(look.pale, x, y, r, r, 0, 0.01);
    pen.ball(look.pale, 0.58, -0.94, 0.17, 0.11, 0, 0.012);
    drawStone(pen, [[0.49, -0.98], [0.65, -0.99], [0.68, -0.91], [0.51, -0.89]], rock.tones[1], rock, 0.7, false);
    dog(pen, -0.52, 0.03, look, lerpColor(look.ink, look.hairs[1], 0.4), true);
  },
  (pen, site) => { // Which way up?
    const { look, wear, rock, any } = site;
    pen.at(0, 0.02, 0.94, (p) => drawPerson(p, wear, posed({ face: -0.6, nod: -0.12, hands: [[-0.26, -0.56], [0.12, -0.88]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1] }), {
      mood: 'calm',
      hat: HATS.straw(near(look, 46, 0.72), any(1)),
      held: [(h) => h.at(-0.06, -0.03, 1, heldStone(rock, 0.14, 0.1), 0.4), null],
    }), 0, false, 0.022);
    stonePile(pen, site, 0.48, 0.03);
    pen.curve(look.pale, 0.014, [[0.12, -1.02], [0.17, -1.09], [0.23, -1.06], [0.22, -1.0], [0.17, -0.97]]);
    pen.disc(look.pale, 0.165, -0.925, 0.012);
  },
  (pen, site) => { // The dog keeps an eye on the break
    const { look, wear, any } = site;
    stonePile(pen, site, -0.56, 0.03);
    pen.at(0, 0.0, 0.94, (p) => drawPerson(p, wear, posed({ hip: [0, -0.07], neck: [-0.1, -0.36], face: 0.4, nod: 0.2, hands: [[0.02, -0.12], [0.08, -0.13]], feet: [[0.38, 0.02], [0.42, 0.03]], legs: [-1, -1], arms: [1, -1] }), {
      mood: 'closed',
      hat: (h) => h.at(0.5, 0.42, 1, HATS.straw(near(look, 46, 0.72), any(1)), 0.4),
    }), 0, false, 0.022);
    dog(pen, 0.72, 0.03, look, lerpColor(look.ink, look.hairs[1], 0.4), true);
    for (const [x, y, r] of [[0.12, -0.6, 0.022], [0.19, -0.7, 0.03], [0.28, -0.82, 0.04]]) pen.arc(look.pale, 0.014, x, y, r, 0, TAU);
  },
  (pen, site) => { // Two at one very large stone
    const { look, wear, rock, any, tone } = site;
    const other = { ...wear, top: any(1), hair: look.hairs[3 % look.hairs.length], style: 1, beard: 0, skin: look.skins[1 % look.skins.length] };
    pen.at(-0.33, 0.02, 0.94, (p) => drawPerson(p, wear, posed({ face: 0.8, neck: [0.08, -0.74], hands: [[0.24, -0.5], [0.2, -0.42]], feet: [[-0.12, 0], [0.06, 0]], arms: [-1, -1] }), { mood: 'sour', hat: HATS.cap(any(2), 0.8) }), 0, false, 0.022);
    pen.at(0.33, 0.02, 0.94, (p) => drawPerson(p, { ...other, cloth: 1 }, posed({ face: -0.8, neck: [-0.08, -0.74], hands: [[-0.2, -0.42], [-0.24, -0.5]], feet: [[-0.06, 0], [0.12, 0]], arms: [1, 1] }), { mood: 'open' }), 0, false, 0.022);
    drawStone(pen, [[-0.2, -0.56], [0.17, -0.6], [0.21, -0.32], [-0.17, -0.3]], tone(0, 0) && rock.tones[1], rock, 0.7, true);
    for (const side of [-1, 1]) pen.ball(side < 0 ? wear.skin : other.skin, side * 0.17, -0.38, 0.032, 0.03, 0, 0.012);
  },
];

// ── The meadow ─────────

const tuft = (pen: Pen, x: number, y: number, s: number, color: string) => {
  for (const [dx, h] of [[-0.05, 0.08], [-0.02, 0.13], [0.015, 0.11], [0.05, 0.07]]) pen.facet(color, [x + dx * s - 0.012 * s, y], [x + dx * s * 1.6, y - h * s], [x + dx * s + 0.012 * s, y]);
};

function fern(pen: Pen, x: number, y: number, s: number, color: string) {
  for (const turn of [-0.85, -0.3, 0.3, 0.85]) pen.at(x, y, s, (p) => {
    p.curve(color, 0.012, [[0, 0], [0.01, -0.14], [0.04, -0.27]]);
    for (let i = 1; i < 7; i++) for (const side of [-1, 1]) p.disc(color, 0.004 + i * 0.004 + side * 0.022, -i * 0.04, 0.032 - i * 0.003, 0.011, side * 0.5);
  }, turn);
}

function foxglove(pen: Pen, x: number, y: number, s: number, green: string, color: string) {
  pen.at(x, y, s, (p) => {
    p.curve(green, 0.02, [[0, 0], [0.01, -0.3], [0.03, -0.62]]);
    for (const side of [-1, 1]) p.blob(green, [[0, -0.02], [side * 0.08, -0.12], [side * 0.17, -0.12], [side * 0.1, -0.02]], 0.01);
    for (let i = 5; i >= 0; i--) for (const side of [-1, 1]) p.at(0.012 + i * 0.003, -0.2 - i * 0.068, 1 - i * 0.12, (b) => b.form(color, (c) => {
      c.moveTo(0, -0.02);
      c.quadraticCurveTo(0.06, -0.03, 0.07, 0.03);
      c.lineTo(0.088, 0.055);
      c.quadraticCurveTo(0.04, 0.075, 0.018, 0.045);
      c.closePath();
    }, 0.01), 0, side < 0);
  });
}

// scheme-mode: semantic — bg tints the hills, foregrounds for stone, moss, clothes and flowers
export const drystoneWallSheep: PatternGenerator = {
  name: 'drystone-wall-sheep',
  displayName: 'Drystone Wall Sheep',
  description:
    'Dry stone walls run over the hills with a wren, a weasel, a lost glove and a lizard in their gaps. Sheep climb over, sheep serve as stones, and the builder looks at one stone for a very long time.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const gaps = getParam(options, paramDefs, 'gaps');
    const flock = getParam(options, paramDefs, 'sheep');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 96);
    const [slideX, slideY, firstTenant, firstTop, firstBuilder, firstHill, stepRoll] = rolls(forkRand(rand), 7);
    const stoneAt = forkPlaces(rand);
    const lifeAt = forkPlaces(rand);
    const hillAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const green = look.single ? toned(look, colors[0], 0.5) : near(look, 125, night ? 0.44 : 0.5);
    const greyBase = look.single ? lerpColor(ink, pale, night ? 0.5 : 0.66) : lerpColor(lerpColor(ink, pale, night ? 0.52 : 0.66), near(look, 34, 0.6), 0.22);
    const rock: Rock = {
      look,
      tones: [greyBase, lerpColor(greyBase, pale, 0.24), lerpColor(greyBase, ink, 0.16), lerpColor(greyBase, near(look, 26, 0.5), look.single ? 0 : 0.26), lerpColor(greyBase, near(look, 215, 0.5), look.single ? 0 : 0.2), lerpColor(greyBase, pale, 0.42)],
      joint: lerpColor(ink, greyBase, 0.14),
      moss: look.single ? lerpColor(greyBase, ink, 0.4) : near(look, 100, night ? 0.5 : 0.46),
    };
    const fleeces: Fleece[] = [0.0, 0.16, 0.05].map((by, i) => {
      const wool = lerpColor(lerpColor(pale, near(look, 44, 0.8), look.single ? 0 : 0.18), ink, by);
      const skin = i === 1 ? lerpColor(ink, near(look, 24, 0.4), look.single ? 0.1 : 0.5) : lerpColor(ink, pale, 0.14);
      return { wool, curl: lerpColor(wool, ink, 0.3), skin, gaze: distinct(skin, [near(look, 46, 0.72), pale, ink], 90), line: distinct(skin, [lerpColor(skin, pale, 0.42), ink], 60) };
    });
    const nook: Nook = {
      look,
      hole: lerpColor(ink, greyBase, 0.05),
      stone: greyBase,
      moss: rock.moss,
      tone: (hue, level) => distinct(greyBase, [near(look, hue, level), near(look, hue, level > 0.5 ? level - 0.26 : level + 0.26), level > 0.6 ? pale : ink], 52),
      any: (k) => {
        const strong = colors.map((color) => toned(look, color, night ? 0.46 : 0.42));
        return distinct(greyBase, [strong[k % strong.length], strong[(k + 1) % strong.length], ink, pale], 80);
      },
      warm: lerpColor(near(look, 48, 0.86), pale, 0.25),
    };
    const down = 1.78;
    const [offX, offY] = [slideX * 6, 0.62 + (slideY - 0.5) * 0.36];
    const step = pick([1, 5, 7], stepRoll);
    const reach = halfX + 0.3;

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const [p1, p2, p3, tint, tint2] = rolls(hillAt(row, 0, 1), 5);
      const ground = (x: number) => base + 0.085 * Math.sin(x * 1.05 + p1 * TAU) + 0.03 * Math.sin(x * 2.3 + p2 * TAU);
      const slope = (x: number) => Math.atan2(ground(x + 0.05) - ground(x - 0.05), 0.1);
      const crest = (x: number) => base - 1.4 + 0.1 * Math.sin(x * 0.8 + p3 * TAU) + 0.04 * Math.sin(x * 1.9 + p1 * TAU);
      const { on }: Course = { ground, on: (x, up) => [x, ground(x) - up] };
      if (base - 1.7 > halfY || base + 0.5 < -halfY) continue;
      const spread = (width2: number, extra: number) => {
        const from = Math.floor((-halfX - extra - offX) / width2);
        const to = Math.ceil((halfX + extra - offX) / width2);
        return Array.from({ length: to - from + 1 }, (_, i) => from + i);
      };

      // ── The hill behind, with small walls and far sheep
      const hue = colors[wrap(row + Math.floor(firstHill * 7), colors.length)];
      const hill = night ? toned(look, lerpColor(green, hue, 0.4 * tint), 0.22 + tint2 * 0.06) : toned(look, lerpColor(green, hue, 0.12 + 0.32 * tint), look.single ? 0.8 : 0.68 + tint2 * 0.08);
      const land = (line: (x: number) => number, color: string, rim: number) => pen.form(color, (c) => {
        for (let x = -reach; x <= reach + 0.1; x += 0.12) c.lineTo(x, line(x));
        c.lineTo(reach + 0.2, base + 1.4);
        c.lineTo(-reach, base + 1.4);
        c.closePath();
      }, rim);
      land(crest, hill, 0.014);
      const farStone = lerpColor(hill, greyBase, night ? 0.6 : 0.75);
      for (const k of [0, 1]) {
        const swing = (x: number) => crest(x) + 0.17 + k * 0.2 + 0.06 * Math.sin(x * 1.4 + p2 * 6 + k * 2);
        for (const i of spread(0.075, 0.1)) {
          const x = offX + i * 0.075;
          pen.flat(i % 3 ? farStone : lerpColor(farStone, ink, 0.16), x, swing(x) - 0.04 - (wrap(i * 7, 3)) * 0.004, 0.066, 0.045, 0.01);
        }
      }
      for (const i of spread(0.52, 0.3)) {
        const [there, dx, dy, who] = rolls(hillAt(row, i, 2), 4);
        const x = offX + (i + dx) * 0.52;
        if (there < flock * 0.7) pen.at(x, crest(x) + 0.17 + dy * 0.2, 0.24, (p) => standingSheep(p, fleeces[Math.floor(who * 3)], 'calm', who < 0.5 ? [0.3, -0.14] : undefined, who < 0.5 ? 0.5 : 0), 0, dx < 0.5, 0.03);
        else if (there > 0.9) {
          // A thorn tree, bent by the wind
          pen.at(x, crest(x) + 0.14, 1 + dy * 0.4, (p) => {
            const leaf = lerpColor(green, ink, 0.24);
            p.limb(lerpColor(ink, hill, 0.3), [[0, 0], [0.01, -0.08], [0.07, -0.17], [0.16, -0.24]], [0.022, 0.016, 0.013, 0.008], 0.01);
            p.limb(lerpColor(ink, hill, 0.3), [[0.02, -0.1], [-0.02, -0.18]], [0.011, 0.007], 0);
            for (const [bx, by, r] of [[-0.03, -0.2, 0.05], [0.04, -0.25, 0.07], [0.14, -0.28, 0.08], [0.24, -0.27, 0.065], [0.32, -0.25, 0.045], [0.18, -0.21, 0.05]]) p.ball(leaf, bx, by, r, r * 0.74, 0, 0.012);
            for (const [bx, by, r] of [[0.04, -0.25, 0.06], [0.14, -0.28, 0.07], [0.24, -0.27, 0.055], [0.12, -0.23, 0.05]]) p.disc(leaf, bx, by, r, r * 0.72);
            for (const [bx, by] of [[0.0, -0.25], [0.12, -0.31], [0.22, -0.28]]) p.arc(lerpColor(leaf, pale, 0.3), 0.01, bx, by + 0.02, 0.035, 3.6, 5.6);
          }, 0, who < 0.5);
        }
      }
      const meadow = night ? toned(look, lerpColor(hill, green, 0.5), 0.3) : toned(look, lerpColor(hill, green, 0.55), look.single ? 0.7 : 0.58);
      const crown = colors.map((color) => distinct(meadow, [toned(look, color, night ? 0.56 : 0.46), pale], 70));
      land((x) => ground(x) - 0.12, meadow, 0);

      // ── Who stands on the wall, and which part of them is behind it
      const tops = spread(1.12, 0.6).map((i) => {
        const own = lifeAt(row, i, 3);
        const [there, dx, who, turn] = rolls(own, 4);
        return { x: offX + (i + 0.24 + dx * 0.52) * 1.12, there: there < flock, act: wrap(i * 3 + row * 2 + Math.floor(firstTop * 7), 7), fleece: fleeces[Math.floor(who * 3)], turn: turn < 0.5 };
      });
      for (const { x, there, act, fleece, turn } of tops) {
        if (there && act === 4) pen.at(x, ground(x) - TOP - 0.18, 1, (p) => leapingSheep(p, fleece), 0, turn);
      }

      // ── The wall
      const wallTop = (x: number) => ground(x) - BODY;
      pen.form(rock.joint, (c) => {
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, wallTop(x));
        for (let x = reach + 0.1; x >= -reach; x -= 0.1) c.lineTo(x, ground(x) + 0.03);
        c.closePath();
      }, 0.016);
      const courses = Math.max(3, Math.round(BODY / (0.118 * stoneSize)));
      const heights = Array.from({ length: courses }, (_, k) => 1.3 - (k / courses) * 0.55);
      const sum = heights.reduce((a, b) => a + b, 0);
      let level = 0;
      const levels = [0, ...heights.map((h) => (level += (h / sum) * BODY))];
      const bend = (k: number, x: number) => (k === 0 || k === courses ? 0 : 0.013 * Math.sin(x * 5.3 + k * 2.4 + p1 * 9) + 0.009 * Math.sin(x * 11 + k * 4.1));
      const lay = (x0: number, x1: number, k0: number, k1: number, own: Rand, key: number) => {
        const [tone, roll, moss, a, b, c, d] = rolls(own, 7);
        const g = 0.005;
        const wild = 0.016 * Math.min(1, stoneSize);
        const corner = (x: number, k: number, dy: number, wx: number): Dot => on(x + (wx - 0.5) * wild, levels[k] + bend(k, x) + dy);
        drawStone(pen, [corner(x0 + g, k1, -g, a), corner(x1 - g, k1, -g, b), corner(x1 - g, k0, g, c), corner(x0 + g, k0, g, d)], rock.tones[Math.floor(tone * rock.tones.length)], rock, roll, moss < 0.13 + (key === courses - 1 ? 0.14 : 0));
      };
      for (let k = 0; k < courses; k++) {
        const wide = 0.225 * stoneSize * (0.86 + ((k * 5) % 4) * 0.12);
        const joint = (i: number) => offX + (i + (k % 2) * 0.5 + (stoneAt(row, k, i, 1)() - 0.5) * 0.56) * wide;
        for (const i of spread(wide, 0.2)) lay(joint(i), joint(i + 1), k, k + 1, stoneAt(row, k, i), k);
      }
      // Large ones over two courses, and long ones that hold the wall together
      const wideCell = 0.92 * stoneSize;
      for (const i of spread(wideCell, 0.4)) {
        const own = stoneAt(row, 40, i);
        const [dx, k, w, there] = rolls(own, 4);
        const x = offX + (i + dx * 0.5) * wideCell;
        const low = Math.floor(k * (courses - 1));
        if (there < 0.72) {
          const [right, above] = [x + (0.24 + w * 0.1) * stoneSize, Math.min(courses, low + 2)];
          pen.facet(rock.joint, on(x - 0.007, levels[above] + bend(above, x) + 0.006), on(right + 0.007, levels[above] + bend(above, right) + 0.006), on(right + 0.007, levels[low] + bend(low, right) - 0.004), on(x - 0.007, levels[low] + bend(low, x) - 0.004));
          lay(x, right, low, above, own, low);
        }
        const mid = Math.floor(courses / 2);
        const x2 = x + 0.46 * wideCell;
        const [a, b] = [on(x2, levels[mid]), on(x2 + 0.36 * stoneSize, levels[mid])];
        pen.facet(withAlpha(ink, 0.4), a, b, [b[0], b[1] + 0.035], [a[0], a[1] + 0.035]);
        lay(x2 - 0.02, x2 + 0.38 * stoneSize, mid, mid + 1, own, mid);
      }

      // Upright stones on top
      const thick = 0.098 * stoneSize;
      for (const i of spread(thick, 0.2)) {
        const own = stoneAt(row, 41, i);
        const [tall, lean, tone, roll, moss] = rolls(own, 5);
        const [x, h] = [offX + i * thick, COPING * (0.78 + tall * 0.34)];
        const t = (lean - 0.35) * 0.06;
        drawStone(pen, [on(x + t + 0.006, BODY + h), on(x + t + thick - 0.006, BODY + h - 0.012), on(x + thick - 0.004, BODY + 0.002), on(x + 0.004, BODY + 0.002)], rock.tones[Math.floor(tone * rock.tones.length)], rock, roll, moss < 0.2);
      }

      // ── Who lives in the wall
      const cell = 0.74;
      for (const i of spread(cell, 0.4)) {
        const own = lifeAt(row, i, 1);
        const [there, dx, up, turn, who] = rolls(own, 5);
        const x = offX + (i + 0.3 + dx * 0.4) * cell;
        const y = ground(x) - 0.17 - up * 0.24;
        const kind = wrap((i + row * 5) * step + Math.floor(firstTenant * 13), 13);
        const tilt = slope(x);
        if (kind === 12 || (wrap(i + row, 5) === 3 && there < flock)) {
          // Sheep who have been built in
          if (there >= flock) continue;
          const fleece = fleeces[Math.floor(who * 3)];
          pen.at(x, ground(x) - 0.3, 1, (p) => {
            const block: readonly Dot[] = [[-0.3, -0.13], [-0.1, -0.15], [0.14, -0.15], [0.3, -0.12], [0.31, 0.06], [0.28, 0.14], [0, 0.155], [-0.28, 0.14], [-0.31, 0.02]];
            p.blob(rock.joint, block.map(([a, b]) => [a * 1.1, b * 1.16] as Dot), 0.012);
            const fill = (c: Ctx) => c.roundRect(-0.3, -0.14, 0.6, 0.285, 0.07);
            p.form(fleece.wool, fill);
            curls(p, fleece.curl, [[-0.22, -0.07], [-0.12, 0.0], [-0.22, 0.07], [-0.02, -0.08], [-0.08, 0.09], [0.06, 0.02], [0.02, 0.1]], 0.036);
            for (const [lx, ly] of [[-0.2, 0.13], [0.05, 0.13]]) p.limb(fleece.skin, [[lx, ly], [lx + 0.08, ly - 0.002]], [0.022, 0.02]);
            p.at(0.2, -0.02, 0.095, (h) => sheepFace(h, fleece, who * 7 % 1 < 0.5 ? 'asleep' : 'calm', true), 0, false, 0.13);
          }, tilt, turn < 0.5);
          continue;
        }
        if (there > gaps) continue;
        const tenant = TENANTS[kind % TENANTS.length];
        pen.at(x, y, 1, (p) => {
          const round = tenant.hole === 'round';
          const low = tenant.hole === 'low';
          if (tenant.hole !== 'none') {
            // Fitted stones around a dark place
            p.box(rock.joint, -0.22, -0.18, 0.44, 0.34, 0.03, 0);
            for (const side of [-1, 1]) drawStone(p, [[side * 0.15 - 0.055, -0.1], [side * 0.15 + 0.055, -0.1], [side * 0.16 + 0.055, 0.1], [side * 0.16 - 0.055, 0.1]], rock.tones[side < 0 ? 0 : 2], rock, turn, false);
            drawStone(p, [[-0.24, -0.18], [0.22, -0.19], [0.24, -0.105], [-0.23, -0.1]], rock.tones[1], rock, 0.8, dx < 0.5);
            drawStone(p, [[-0.22, 0.1], [0.23, 0.1], [0.22, 0.17], [-0.23, 0.17]], rock.tones[3], rock, 0.3, false);
            if (round) p.ball(nook.hole, 0, 0.005, 0.115, 0.115, 0, 0.012);
            else p.box(nook.hole, -0.14, low ? -0.08 : -0.1, 0.28, low ? 0.18 : 0.2, 0.05, 0.012);
          }
          tenant.draw(p, nook);
        }, tilt, turn < 0.5 && kind !== 8);
      }

      // ── Over the wall, on the wall
      for (const { x, there, act, fleece, turn } of tops) {
        if (!there) {
          pen.at(x, ground(x) - TOP + 0.01, 0.95, (p) => wren(p, nook.tone(26, 0.42), nook.tone(40, 0.8), nook.tone(40, 0.4), true), 0, turn);
          for (const [dx, dy] of [[0.24, -0.3], [0.36, -0.42]]) {
            const nx = x + (turn ? -dx : dx);
            pen.disc(pale, nx, ground(x) - TOP + dy + 0.1, 0.024, 0.018, -0.3);
            pen.line(pale, 0.012, [nx + 0.022, ground(x) - TOP + dy + 0.1], [nx + 0.022, ground(x) - TOP + dy], [nx + 0.055, ground(x) - TOP + dy + 0.02]);
          }
          continue;
        }
        const tilt = slope(x);
        const y = ground(x) - TOP + 0.02;
        if (act === 0 || act === 5) pen.at(x, y + 0.02, 1, (p) => climbingSheep(p, fleece, act ? 'surprised' : 'calm', act ? -0.05 : 0.02), tilt);
        else if (act === 1) pen.at(x, y, 1, (p) => standingSheep(p, fleece, 'calm', undefined, 0, 0.03), tilt, turn);
        else if (act === 2) pen.at(x, y + 0.02, 1, (p) => lyingSheep(p, fleece), tilt, turn);
        else if (act === 3) {
          // Two friends stand on each other to see more
          pen.at(x, y, 0.86, (p) => {
            standingSheep(p, fleece);
            p.at(-0.03, -0.45, 0.74, (q) => standingSheep(q, fleeces[(fleeces.indexOf(fleece) + 1) % 3], 'surprised', undefined, -0.15));
          }, tilt, turn);
        } else if (act === 6) for (const k of [0, 1, 2]) pen.at(x + (k - 1) * 0.36 * (turn ? -1 : 1), ground(x + (k - 1) * 0.36 * (turn ? -1 : 1)) - TOP + 0.02, 0.62 + k * 0.1, (p) => standingSheep(p, fleeces[(k + 1) % 3], k ? 'calm' : 'surprised', undefined, 0, 0.05), tilt, turn);
      }

      // ── In the grass before the wall
      const front = (x: number) => ground(x) + 0.05;
      for (const i of spread(0.27, 0.2)) {
        const [what, dx, s, hueRoll] = rolls(hillAt(row, i, 3), 4);
        const x = offX + (i + dx) * 0.27;
        const y = ground(x) + 0.03;
        if (what < 0.16) fern(pen, x, y, 0.8 + s * 0.6, lerpColor(green, ink, 0.24));
        else if (what < 0.25) foxglove(pen, x, y, 0.7 + s * 0.4, lerpColor(green, ink, 0.2), crown[Math.floor(hueRoll * crown.length)]);
        else tuft(pen, x, y, 0.8 + s * 0.7, lerpColor(meadow, green, 0.75));
      }
      for (const i of spread(0.19, 0.2)) {
        const [there, dx, dy, hueRoll] = rolls(hillAt(row, i, 4), 4);
        const x = offX + (i + dx) * 0.19;
        const y = ground(x) + 0.09 + dy * 0.26;
        if (there < 0.45) tuft(pen, x, y, 0.5 + hueRoll * 0.4, lerpColor(meadow, green, 0.6));
        else if (there < 0.7) for (let k = 0; k < 5; k++) pen.disc(crown[Math.floor(hueRoll * crown.length)], ...polar(0.014, k * 1.256, x, y), 0.01);
      }
      for (const i of spread(1.66, 1)) {
        const own = lifeAt(row, i, 7);
        const [there, dx, who, turn] = rolls(own, 4);
        const x = offX + (i + 0.3 + dx * 0.4) * 1.66;
        const fleece = fleeces[Math.floor(who * 3)];
        if (wrap(i + row, 2) === 0) {
          const strong = colors.map((color) => toned(look, color, night ? 0.5 : 0.42));
          const wear = { ...wearOf(look, own, greyBase, strong), child: false, cut: 'trousers' as const };
          pen.at(x, front(x) + 0.06, 0.86, (p) => {
            p.disc(withAlpha(ink, 0.2), 0, 0.03, 0.56, 0.05);
            BUILDERS[wrap((i + row) / 2 + row + Math.floor(firstBuilder * 4), 4)](p, { look, wear, stone: greyBase, tone: nook.tone, any: nook.any, rock });
          }, 0, turn < 0.5);
        } else if (there < flock) {
          pen.disc(withAlpha(ink, 0.18), x, front(x) + 0.13, 0.3, 0.035);
          if (who < 0.45) pen.at(x, front(x) + 0.13, 1, (p) => standingSheep(p, fleece, 'calm', [0.35, -0.13], 0.55), 0, turn < 0.5);
          else pen.at(x, front(x) + 0.13, 0.96, (p) => lyingSheep(p, fleece, 'calm'), 0, turn < 0.5);
          pen.at(x + (turn < 0.5 ? 0.44 : -0.44), front(x) + 0.17, 0.55, (p) => standingSheep(p, fleeces[(Math.floor(who * 3) + 1) % 3], 'surprised', undefined, 0, 0.05), 0, turn >= 0.5);
        }
      }
    }
    ctx.restore();
  },
};
