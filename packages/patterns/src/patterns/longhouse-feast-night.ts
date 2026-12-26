import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hallSize', label: 'Hall Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'carving', label: 'Carving', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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

interface Hall {
  look: Look;
  wall: string;
  wood: string;
  bright: string;
  fur: string;
  gold: string;
  steel: string;
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
}

/** Two bands that go over and under each other, from the origin along x */
function braid(pen: Pen, long: number, h: number, color: string, ground: string, turns: number) {
  const step = long / Math.max(1, Math.round(long / turns));
  const strand = (from: number, to: number, side: number): Dot[] => Array.from({ length: Math.ceil((to - from) / step * 8) + 1 }, (_, i): Dot => {
    const x = Math.min(to, from + (i * step) / 8);
    return [x, Math.sin((x / step) * Math.PI) * side * h * 0.36];
  });
  const paint = (points: Dot[]) => {
    pen.line(ground, h * 0.34, ...points);
    pen.line(color, h * 0.2, ...points);
  };
  paint(strand(0, long, 1));
  paint(strand(0, long, -1));
  for (let i = 0; i * step <= long; i += 2) paint(strand(Math.max(0, (i - 0.3) * step), Math.min(long, (i + 0.3) * step), 1));
  for (let i = 0; (i + 0.5) * step < long; i++) pen.disc(color, (i + 0.5) * step, 0, h * 0.09);
}

/** Woven cloth inside of a shape around the origin, `w` to each side and from y0 to y1 */
function weave(pen: Pen, kind: number, w: number, y0: number, y1: number, mark: string, other: string) {
  const row = 0.075;
  for (let j = 0; y0 + j * row < y1; j++) {
    const y = y0 + (j + 0.5) * row;
    if (kind === 0) pen.line(j % 2 ? mark : other, 0.018, ...Array.from({ length: 13 }, (_, i): Dot => [-w + (i * w) / 6, y + (i % 2 ? 0.02 : -0.02)]));
    else if (kind === 1) for (let i = -4; i <= 4; i++) pen.facet(j % 2 ? mark : other, [i * 0.07 + (j % 2) * 0.035, y - 0.034], [i * 0.07 + (j % 2) * 0.035 + 0.026, y], [i * 0.07 + (j % 2) * 0.035, y + 0.034], [i * 0.07 + (j % 2) * 0.035 - 0.026, y]);
    else if (kind === 2) for (let i = -4; i <= 4; i++) {
      if ((i + j) % 2) pen.flat(mark, i * 0.066 - 0.033, y - row / 2, 0.066, row);
    } else if (kind === 3) for (let i = -3; i <= 3; i++) {
      pen.arc(mark, 0.012, i * 0.09 + (j % 2) * 0.045, y, 0.024, 0, TAU);
      pen.disc(other, i * 0.09 + (j % 2) * 0.045, y, 0.009);
    } else if (kind === 4) pen.flat(j % 3 === 0 ? mark : j % 3 === 1 ? other : 'rgba(0,0,0,0)', -w, y - 0.012, w * 2, 0.024);
    else for (let i = -4; i <= 4; i++) pen.facet(j % 2 ? mark : other, [i * 0.07 - 0.035, y + 0.028], [i * 0.07, y - 0.03], [i * 0.07 + 0.035, y + 0.028]);
  }
}

interface Seat {
  size?: number;
  face?: number;
  nod?: number;
  mood?: Mood;
  lean?: number;
  hands?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  held?: Extras['held'];
  hat?: (pen: Pen) => void;
  /** Length of a plaited beard, 0 for none */
  plait?: number;
  fur?: boolean;
  weave?: number;
  /** Colours of cloak and sleeves, by number */
  dress?: number;
}

/** A guest behind the table. The edge of the table is y = 0. */
function guest(pen: Pen, hall: Hall, wear: Wear, x: number, seat: Seat) {
  const { look, any, gold } = hall;
  const { size = 1, face = 0, nod = 0, mood = 'smile', lean = 0, hands = [[-0.13, -0.03], [0.13, -0.03]], arms = [1, -1], plait = 0, fur = true, dress = 0 } = seat;
  const cloak = distinct(wear.skin, [any(dress), any(dress + 2), any(dress + 1)], 80);
  const sleeve = distinct(cloak, [any(dress + 1), any(dress + 3), look.pale], 90);
  const mark = distinct(cloak, [look.pale, gold, look.ink], 80);
  pen.at(x, 0, size * (wear.child ? 0.8 : 1), (p) => {
    const neck: Dot = [lean, -0.335];
    const cloth = (c: Ctx) => {
      c.moveTo(neck[0] - 0.04, -0.345);
      c.quadraticCurveTo(neck[0] - 0.15, -0.33, neck[0] * 0.8 - 0.168, -0.22);
      c.lineTo(-0.2, 0.1);
      c.lineTo(0.2, 0.1);
      c.lineTo(neck[0] * 0.8 + 0.168, -0.22);
      c.quadraticCurveTo(neck[0] + 0.15, -0.33, neck[0] + 0.04, -0.345);
      c.closePath();
    };
    p.form(cloak, cloth);
    if (p.pixel > 60) p.clip(cloth, () => weave(p, seat.weave ?? wear.cloth, 0.24, -0.3, 0.06, mark, distinct(cloak, [sleeve, mark], 60)));
    p.stroke(look.ink, p.rim, cloth);
    if (fur) p.blob(hall.fur, Array.from({ length: 18 }, (_, i): Dot => {
      const a = (i / 18) * TAU;
      const r = i % 2 ? 1 : 0.8;
      return [neck[0] + Math.cos(a) * 0.15 * r, -0.29 + Math.sin(a) * 0.062 * r];
    }));
    const head = 0.108 * (wear.child ? 1.22 : 1);
    const turn = nod + lean * 0.7;
    const at: Dot = [neck[0] + face * 0.014 + Math.sin(turn) * 0.1, neck[1] - Math.cos(turn) * 0.1];
    p.at(at[0], at[1], head, (h) => {
      if (plait) {
        h.blob(wear.hair, [[-0.8, 0.2], [-0.74, 1.1], [0, 1.5 + plait * 0.3], [0.74, 1.1], [0.8, 0.2]]);
        for (const side of [-1, 1]) {
          h.limb(wear.hair, [[side * 0.32, 1.1], [side * 0.42, 1.5 + plait * 0.5], [side * 0.3, 1.7 + plait]], [0.26, 0.24, 0.1]);
          h.box(gold, side * 0.36 - 0.2, 1.45 + plait * 0.55, 0.4, 0.2, 0.08);
        }
      }
      drawHead(h, plait ? { ...wear, beard: 2 } : wear, face, false, mood, seat.hat);
    }, turn, false, 0.125);
    if (fur && !plait) p.ball(gold, neck[0] + 0.02, -0.235, 0.026, 0.026, 0, 0.01);
    for (const i of [0, 1] as const) {
      const side = i ? 1 : -1;
      const start: Dot = [neck[0] * 0.9 + side * 0.125, -0.25];
      const reach = Math.min(1, 0.385 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
      const hand = between(start, hands[i], reach);
      const joint = elbow(start, hand, 0.195, 0.195, arms[i]);
      p.limb(sleeve, [start, joint, between(joint, hand, 0.8)], [0.05, 0.045, 0.036]);
      p.at(...between(joint, hand, 0.8), 1, (q) => q.box(gold, -0.014, -0.036, 0.028, 0.072, 0.008, 0.009), Math.atan2(hand[1] - joint[1], hand[0] - joint[0]));
      p.ball(wear.skin, hand[0], hand[1], 0.037);
      const held = seat.held?.[i];
      if (held) p.at(hand[0], hand[1], 1, held);
    }
  }, 0, false, 0.0135);
}

const HELM = (metal: string, trim: string) => (pen: Pen) => {
  pen.form(metal, (c) => {
    c.moveTo(-1.08, -0.3);
    c.bezierCurveTo(-1.1, -1.1, -0.5, -1.5, 0, -1.72);
    c.bezierCurveTo(0.5, -1.5, 1.1, -1.1, 1.08, -0.3);
    c.quadraticCurveTo(0, -0.56, -1.08, -0.3);
  });
  pen.line(trim, 0.14, [0, -1.6], [0, -0.5]);
  pen.limb(trim, [[-1.06, -0.36], [0, -0.56], [1.06, -0.36]], [0.14, 0.14, 0.14]);
};
const FURCAP = (cloth: string, fur: string) => (pen: Pen) => {
  pen.form(cloth, (c) => {
    c.moveTo(-0.9, -0.5);
    c.bezierCurveTo(-0.8, -1.5, 0.8, -1.5, 0.9, -0.5);
    c.closePath();
  });
  pen.blob(fur, Array.from({ length: 18 }, (_, i) => {
    const a = (i / 18) * TAU;
    return [Math.cos(a) * (i % 2 ? 1.24 : 1.08), -0.52 + Math.sin(a) * (i % 2 ? 0.36 : 0.24)] as Dot;
  }));
};
const BANDEAU = (color: string, dots: string) => (pen: Pen) => {
  pen.limb(color, [[-1.0, -0.4], [0, -0.62], [1.0, -0.4]], [0.14, 0.14, 0.14]);
  for (const x of [-0.6, 0, 0.6]) pen.disc(dots, x, -0.6 + Math.abs(x) * 0.18, 0.08);
};
const HOOD = (color: string, fur: string) => (pen: Pen) => {
  const ring = (c: Ctx) => {
    c.moveTo(0, -1.36);
    c.bezierCurveTo(1.5, -1.2, 1.44, 0.7, 0.8, 1.16);
    c.quadraticCurveTo(0, 1.46, -0.8, 1.16);
    c.bezierCurveTo(-1.44, 0.7, -1.5, -1.2, 0, -1.36);
    c.closePath();
    c.moveTo(0, -0.7);
    c.bezierCurveTo(-0.98, -0.66, -0.98, 0.5, -0.58, 0.82);
    c.quadraticCurveTo(0, 1.06, 0.58, 0.82);
    c.bezierCurveTo(0.98, 0.5, 0.98, -0.66, 0, -0.7);
    c.closePath();
  };
  pen.form(color, ring);
  pen.stroke(fur, 0.16, (c) => {
    c.moveTo(-0.72, 0.68);
    c.bezierCurveTo(-1.1, 0.2, -0.96, -0.72, 0, -0.76);
    c.bezierCurveTo(0.96, -0.72, 1.1, 0.2, 0.72, 0.68);
  });
};

/** A drinking horn with a metal rim, opening up and to the side */
const horn = (hall: Hall, side: number, spill = false) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.limb(hall.bright, [[-0.09, 0.09], [-0.04, 0.03], [0.03, -0.04], [0.06, -0.13]], [0.008, 0.024, 0.038, 0.05]);
  p.limb(hall.gold, [[0.055, -0.115], [0.064, -0.145]], [0.05, 0.053]);
  p.ball(hall.look.pale, 0.066, -0.15, 0.05, 0.02);
  if (spill) for (const [x, y, r] of [[0.02, -0.2, 0.014], [0.09, -0.23, 0.018], [0.13, -0.18, 0.012]]) p.disc(hall.look.pale, x, y, r);
}, 0, side < 0);

function goat(pen: Pen, hall: Hall, coat: string) {
  const { look } = hall;
  for (const [x, k] of [[-0.12, 0.2], [0.15, 0.2], [-0.17, 0], [0.1, 0]]) {
    const leg = k ? deep(look, coat, k) : coat;
    pen.limb(leg, [[x, -0.14], [x + 0.01, -0.07], [x, -0.01]], [0.028, 0.02, 0.018]);
    pen.box(look.ink, x - 0.022, -0.018, 0.044, 0.026, 0.006, 0);
  }
  pen.limb(coat, [[0.22, -0.26], [0.27, -0.31], [0.26, -0.35]], [0.03, 0.026, 0.01]);
  pen.blob(coat, [[-0.2, -0.24], [-0.04, -0.3], [0.17, -0.3], [0.23, -0.2], [0.17, -0.11], [0.08, -0.13], [-0.02, -0.09], [-0.14, -0.12], [-0.22, -0.16]]);
  pen.limb(coat, [[-0.14, -0.22], [-0.21, -0.32], [-0.24, -0.38]], [0.075, 0.055, 0.05]);
  for (const k of [0, 1]) pen.limb(lerpColor(look.pale, look.ink, 0.35 - k * 0.12), [[-0.22 + k * 0.03, -0.42], [-0.16 + k * 0.03, -0.5], [-0.08 + k * 0.03, -0.49]], [0.022, 0.016, 0.006]);
  pen.blob(coat, [[-0.18, -0.42], [-0.26, -0.44], [-0.38, -0.34], [-0.37, -0.29], [-0.28, -0.29], [-0.18, -0.33]]);
  pen.limb(coat, [[-0.18, -0.4], [-0.1, -0.38]], [0.022, 0.01]);
  pen.limb(light(look, coat, 0.5), [[-0.3, -0.29], [-0.29, -0.23], [-0.3, -0.18]], [0.022, 0.018, 0.005]);
  pen.disc(look.ink, -0.27, -0.375, 0.013, 0.016);
  pen.line(look.ink, 0.01, [-0.375, -0.31], [-0.32, -0.315]);
}

type Act = { wide: number; draw: (pen: Pen, hall: Hall, wears: Wear[]) => void };
const grown = (wear: Wear, change: Partial<Wear> = {}): Wear => ({ ...wear, child: false, ...change });

/** What happens at the endless table, always in this order */
const ACTS: readonly Act[] = [
  { // To the health of everyone
    wide: 0.96,
    draw: (pen, hall, [a, b]) => {
      guest(pen, hall, grown(a, { beard: 2 }), -0.27, { face: 0.5, lean: 0.03, mood: 'laugh', hands: [[-0.15, -0.04], [0.2, -0.52]], arms: [1, 1], plait: 0.9, held: [null, horn(hall, 1, true)], hat: HELM(hall.steel, hall.gold), size: 1.06 });
      guest(pen, hall, grown(b, { style: 9, beard: 0 }), 0.27, { face: -0.5, lean: -0.03, mood: 'open', hands: [[-0.19, -0.52], [0.14, -0.04]], arms: [-1, -1], held: [horn(hall, -1), null], dress: 2 });
    },
  },
  { // It was THIS big
    wide: 1.5,
    draw: (pen, hall, [a, b, c]) => {
      guest(pen, hall, grown(b, { beard: 0 }), -0.52, { face: 0.6, lean: -0.07, nod: -0.12, mood: 'sour', hands: [[-0.12, -0.03], [0.07, -0.14]], dress: 3 });
      guest(pen, hall, grown(c, { beard: 1 }), 0.52, { face: -0.6, lean: 0.07, nod: 0.1, mood: 'open', hands: [[-0.06, -0.04], [0.13, -0.04]], dress: 1, hat: FURCAP(hall.any(3), hall.fur) });
      guest(pen, hall, grown(a, { beard: 2, style: 7 }), 0, { mood: 'laugh', hands: [[-0.47, -0.42], [0.47, -0.42]], arms: [-1, 1], plait: 0.4, size: 1.08 });
      pen.at(0, 0.03, 1, (p) => { // This is the fish
        p.ball(hall.wood, 0, 0, 0.1, 0.034);
        p.blob(hall.steel, [[-0.04, -0.012], [0, -0.03], [0.035, -0.012], [0.056, -0.03], [0.054, 0.008], [0.035, -0.006], [0, 0.006]], 0.009);
      });
    },
  },
  { // She does this every winter
    wide: 1.16,
    draw: (pen, hall, [a, b]) => {
      guest(pen, hall, grown(a, { beard: 2, style: 8 }), -0.31, { size: 1.18, face: 0.6, lean: -0.02, nod: -0.1, mood: 'closed', hands: [[-0.17, -0.02], [0.27, -0.29]], arms: [1, 1], plait: 0.3, weave: 4, dress: 1 });
      guest(pen, hall, grown(b, { beard: 0, style: 1, hair: lerpColor(hall.look.pale, hall.look.ink, 0.18), specs: true }), 0.33, { size: 0.9, face: -0.5, mood: 'smile', hands: [[-0.35, -0.385], [0.15, -0.14]], arms: [-1, -1], dress: 3, held: [null, (p) => {
        p.box(hall.wood, -0.045, -0.09, 0.09, 0.1, 0.012);
        for (const k of [0, 1]) p.curve(hall.look.pale, 0.009, [[-0.02 + k * 0.035, -0.12], [-0.03 + k * 0.035, -0.15], [-0.015 + k * 0.035, -0.18]]);
      }] });
      for (const [x, y] of [[-0.46, -0.6], [-0.4, -0.66], [-0.2, -0.66]]) pen.blob(hall.tone(200, 0.75), [[x, y - 0.03], [x + 0.014, y], [x, y + 0.014], [x - 0.014, y]], 0.008);
    },
  },
  { // The goat has not been invited
    wide: 1.12,
    draw: (pen, hall, [a, b]) => {
      const wear = grown(a, { beard: 2 });
      guest(pen, hall, wear, -0.34, { face: 0.3, lean: -0.06, nod: -0.1, mood: 'open', hands: [[-0.3, -0.34], [0.09, -0.06]], arms: [-1, -1], plait: 0.2, dress: 2 });
      guest(pen, hall, asChild(hall.look, b), 0.36, { face: -0.6, mood: 'laugh', hands: [[-0.08, -0.12], [0.1, -0.1]], dress: 0 });
      pen.at(0.16, 0.045, 1.08, (p) => goat(p, hall, hall.look.pale));
      pen.limb(wear.hair, [[-0.33, -0.3], [-0.28, -0.24], [-0.22, -0.28]], [0.034, 0.03, 0.02]);
      pen.box(hall.gold, -0.285, -0.27, 0.036, 0.05, 0.01);
    },
  },
  { // Three songs ago he was still awake
    wide: 0.96,
    draw: (pen, hall, [a, b]) => {
      guest(pen, hall, asChild(hall.look, b, { style: 3 }), 0.24, { face: -0.6, mood: 'laugh', hands: [[-0.24, -0.23], [0.12, -0.03]], dress: 2, held: [(p) => {
        p.curve(hall.tone(125, 0.44), 0.012, [[0, 0], [-0.03, -0.05], [-0.05, -0.08]]);
        for (let i = 0; i < 5; i++) p.disc(hall.tone(340, 0.6), ...polar(0.022, i * 1.256, -0.05, -0.09), 0.015);
        p.disc(hall.gold, -0.05, -0.09, 0.012);
      }, null] });
      const wear = grown(a, { beard: 2 });
      const cloak = distinct(wear.skin, [hall.any(1), hall.any(3)], 80);
      const back = (c: Ctx) => traceSmooth(c, [[-0.46, 0.04], [-0.44, -0.16], [-0.3, -0.25], [-0.14, -0.18], [-0.06, 0.04]]);
      pen.form(cloak, back);
      pen.clip(back, () => pen.at(-0.26, 0, 1, (p) => weave(p, 1, 0.3, -0.26, 0.05, hall.look.pale, hall.gold)));
      pen.limb(distinct(cloak, [hall.any(2), hall.look.pale], 80), [[-0.42, -0.02], [-0.24, 0.02], [0.0, 0.015]], [0.05, 0.045, 0.036]);
      pen.at(-0.05, -0.1, 0.11, (h) => {
        h.blob(wear.hair, [[-0.6, 0.6], [0, 1.5], [0.5, 2.0], [0.9, 1.4], [0.7, 0.4]]);
        drawHead(h, wear, 0.2, false, 'closed');
      }, -1.15, false, 0.125);
      for (const [i, [x, y]] of ([[-0.1, -0.24], [-0.02, -0.25], [0.02, -0.18]] as const).entries()) pen.ball([hall.tone(340, 0.6), hall.gold, hall.look.pale][i], x, y, 0.022, 0.022, 0, 0.009);
      for (const [i, r] of [0.022, 0.03, 0.04].entries()) pen.stroke(hall.look.pale, 0.01, (c) => c.arc(0.05 + i * 0.05, -0.34 - i * 0.08, r, 0, TAU));
    },
  },
  { // Nobody asked for the ninth verse
    wide: 1.5,
    draw: (pen, hall, [a, b, c]) => {
      const { look, bright, wood } = hall;
      guest(pen, hall, grown(b, { beard: 2 }), -0.5, { face: 0.5, lean: -0.04, mood: 'closed', hands: [[-0.14, -0.42], [0.13, -0.42]], arms: [-1, 1], dress: 3, plait: 0.6 });
      guest(pen, hall, grown(c, { beard: 0, style: 2 }), 0.52, { face: -0.5, lean: 0.04, mood: 'sour', hands: [[-0.13, -0.43], [0.13, -0.43]], arms: [-1, 1], dress: 2, hat: BANDEAU(hall.any(0), hall.gold) });
      guest(pen, hall, grown(a, { beard: 1, style: 2 }), 0, { nod: -0.14, mood: 'open', hands: [[-0.14, -0.14], [0.12, -0.17]], dress: 0, hat: HOOD(hall.any(1), hall.fur) });
      pen.at(-0.02, -0.13, 1, (p) => { // Lyre
        p.stroke(look.ink, 0.056, (d) => { d.moveTo(-0.09, 0.06); d.bezierCurveTo(-0.17, -0.08, -0.13, -0.16, -0.08, -0.21); d.lineTo(0.08, -0.21); d.bezierCurveTo(0.13, -0.16, 0.17, -0.08, 0.09, 0.06); });
        p.stroke(bright, 0.034, (d) => { d.moveTo(-0.09, 0.06); d.bezierCurveTo(-0.17, -0.08, -0.13, -0.16, -0.08, -0.21); d.lineTo(0.08, -0.21); d.bezierCurveTo(0.13, -0.16, 0.17, -0.08, 0.09, 0.06); });
        p.box(wood, -0.1, 0.0, 0.2, 0.13, 0.05);
        for (const x of [-0.05, -0.017, 0.017, 0.05]) p.line(look.pale, 0.007, [x, -0.2], [x * 0.8, 0.08]);
      }, 0.12);
      guestHand(pen, a.skin, 0.1, -0.15);
    },
  },
  { // The feared one knits
    wide: 1.0,
    draw: (pen, hall, [a, b]) => {
      const { look, steel } = hall;
      guest(pen, hall, grown(a, { beard: 2, style: 6 }), -0.2, { size: 1.12, face: 0, nod: 0.06, mood: 'calm', hands: [[-0.09, -0.12], [0.09, -0.12]], plait: 1.3, dress: 1, weave: 5, hat: HELM(steel, hall.gold) });
      const wool = hall.any(3);
      for (const side of [-1, 1]) pen.line(look.pale, 0.014, [-0.2 + side * 0.13, -0.23], [-0.2 - side * 0.03, -0.09]);
      pen.poly(wool, [[-0.27, -0.13], [-0.13, -0.13], [-0.13, 0.06], [-0.05, 0.1], [-0.08, 0.16], [-0.24, 0.13]]);
      for (const y of [-0.08, -0.02, 0.04]) pen.line(look.pale, 0.014, [-0.265, y], [-0.135, y]);
      pen.curve(wool, 0.014, [[-0.12, -0.08], [0.02, 0.04], [0.14, 0.05], [0.24, 0.03]]);
      guest(pen, hall, asChild(hall.look, b, { style: 4 }), 0.27, { face: -0.4, mood: 'smile', hands: [[-0.09, -0.08], [0.13, -0.1]], dress: 2 });
      pen.at(0.29, 0.03, 1, (p) => {
        p.ball(wool, 0, -0.03, 0.062);
        for (const t of [-0.5, 0.3, 1.1]) p.at(0, -0.03, 1, (q) => q.arc(light(look, wool, 0.5), 0.01, -0.03, 0, 0.055, -0.9, 0.9), t);
      });
    },
  },
  { // One horn, two drinkers
    wide: 0.94,
    draw: (pen, hall, [a, b]) => {
      guest(pen, hall, grown(a, { style: 9, beard: 0 }), -0.23, { face: 0.8, lean: 0.05, nod: 0.1, mood: 'closed', hands: [[-0.12, -0.04], [0.16, -0.18]], dress: 0, hat: BANDEAU(hall.any(2), hall.gold) });
      guest(pen, hall, grown(b, { beard: 2 }), 0.25, { face: -0.8, lean: -0.05, nod: -0.1, mood: 'closed', hands: [[-0.2, -0.18], [0.13, -0.04]], dress: 3 });
      pen.at(0.0, -0.15, 1, (p) => {
        p.limb(hall.bright, [[-0.14, 0.05], [-0.07, 0.04], [0.0, 0.0], [0.02, -0.06]], [0.008, 0.026, 0.044, 0.056]);
        p.ball(hall.look.pale, 0.02, -0.075, 0.056, 0.02);
        for (const side of [-1, 1]) p.curve(side < 0 ? hall.tone(6, 0.5) : hall.tone(210, 0.5), 0.014, [[0.02, -0.07], [0.02 + side * 0.03, -0.14], [0.0 + side * 0.075, -0.19]]);
      });
      pen.at(0.01, -0.62, 0.045, (p) => p.form(hall.tone(350, 0.52), (c) => { c.moveTo(0, 0.9); c.bezierCurveTo(-1.5, -0.2, -0.7, -1.2, 0, -0.4); c.bezierCurveTo(0.7, -1.2, 1.5, -0.2, 0, 0.9); }, 0.25));
    },
  },
  { // All four of them in one bear skin
    wide: 1.06,
    draw: (pen, hall, [a, b, c]) => {
      const { fur, look } = hall;
      const hide = deep(look, fur, 0.3);
      pen.blob(hide, [[-0.5, 0.08], [-0.44, -0.34], [-0.2, -0.56], [0.12, -0.58], [0.4, -0.36], [0.5, 0.08]]);
      for (let i = 0; i < 14; i++) pen.line(light(look, hide, 0.24), 0.012, polar(0.42, 3.3 + i * 0.21, 0, 0.0), polar(0.46, 3.32 + i * 0.21, 0, 0.0));
      const wears = [asChild(hall.look, a, { style: 1 }), asChild(hall.look, b, { style: 0 }), asChild(hall.look, c, { style: 4 })];
      for (const [i, [x, y, r, f, mood]] of ([[-0.26, -0.24, 0.115, 0.4, 'smile'], [0.27, -0.22, 0.115, -0.4, 'open'], [-0.02, -0.38, 0.12, 0, 'laugh']] as const).entries()) pen.at(x, y, r, (h) => drawHead(h, wears[i], f, false, mood), 0, false, 0.12);
      pen.at(0.02, -0.12, 0.105, (h) => { // The fourth is a pig
        const pig = hall.tone(350, 0.76);
        for (const side of [-1, 1]) h.poly(pig, [[side * 0.3, -0.8], [side * 0.95, -1.1], [side * 0.92, -0.3]]);
        h.ball(pig, 0, 0, 1.06, 0.94);
        for (const side of [-1, 1]) h.disc(look.ink, side * 0.42, -0.12, 0.11, 0.14);
        h.ball(deep(look, pig, 0.15), 0, 0.26, 0.4, 0.28);
        for (const side of [-1, 1]) h.disc(look.ink, side * 0.14, 0.26, 0.06, 0.09);
      }, 0, false, 0.12);
      for (const x of [-0.3, 0.3]) pen.ball(hide, x, 0.0, 0.07, 0.04);
    },
  },
  { // The raven takes the last one
    wide: 0.9,
    draw: (pen, hall, [a, b]) => {
      const { look, tone } = hall;
      guest(pen, hall, grown(b, { beard: 0, style: 5 }), 0.24, { face: -0.5, mood: 'laugh', hands: [[-0.05, -0.1], [0.13, -0.05]], dress: 1, hat: FURCAP(hall.any(0), hall.fur) });
      guest(pen, hall, grown(a, { beard: 2 }), -0.22, { face: -0.7, mood: 'smile', hands: [[-0.17, -0.1], [0.1, -0.05]], dress: 3, plait: 0.5, held: [(p) => {
        p.line(hall.wood, 0.018, [0.02, 0.02], [-0.07, -0.1]);
        p.ball(tone(24, 0.44), -0.08, -0.12, 0.03);
      }, null] });
      pen.at(0.0, -0.42, 1, (p) => {
        const black = lerpColor(look.ink, tone(225, 0.3), 0.25);
        p.limb(black, [[0.03, 0.05], [0.09, 0.1], [0.14, 0.16]], [0.05, 0.036, 0.014]);
        p.ball(black, 0.0, 0.03, 0.07, 0.085, 0.5);
        p.ball(black, -0.035, -0.06, 0.05);
        p.poly(lerpColor(look.ink, look.pale, 0.4), [[-0.075, -0.08], [-0.15, -0.045], [-0.07, -0.035]]);
        p.ball(tone(24, 0.44), -0.155, -0.04, 0.028);
        p.disc(look.pale, -0.045, -0.07, 0.013);
        p.disc(look.ink, -0.047, -0.07, 0.007);
      });
    },
  },
  { // A baby in a shawl, and the proud aunt
    wide: 0.98,
    draw: (pen, hall, [a, b]) => {
      guest(pen, hall, grown(a, { beard: 0, style: 9 }), -0.22, { face: 0.4, nod: 0.12, mood: 'closed', hands: [[-0.1, -0.12], [0.14, -0.17]], dress: 2, fur: false });
      pen.at(-0.18, -0.13, 1, (p) => {
        const shawl = hall.any(0);
        p.blob(shawl, [[-0.14, 0.02], [-0.06, -0.07], [0.09, -0.09], [0.15, 0.0], [0.08, 0.075], [-0.07, 0.075]]);
        for (const x of [-0.08, -0.03, 0.02]) p.curve(hall.look.pale, 0.012, [[x, -0.06], [x + 0.02, 0], [x, 0.065]]);
        p.at(0.085, -0.02, 0.064, (h) => drawHead(h, asChild(hall.look, a, { style: 0 }), -0.2, false, 'closed'), 0.4, false, 0.15);
      });
      guestHand(pen, a.skin, -0.27, -0.09);
      guest(pen, hall, grown(b, { beard: 0, style: 1, hair: lerpColor(hall.look.pale, hall.look.ink, 0.22) }), 0.26, { face: -0.6, mood: 'laugh', hands: [[-0.15, -0.1], [0.12, -0.34]], arms: [1, 1], dress: 1, size: 1.06 });
    },
  },
];

const guestHand = (pen: Pen, skin: string, x: number, y: number) => pen.ball(skin, x, y, 0.037);

/** Something to eat every few inches. The pen stands on the table. */
const FOOD: readonly ((pen: Pen, hall: Hall) => void)[] = [
  (pen, { tone, look }) => {
    const crust = tone(30, 0.54);
    pen.blob(crust, [[-0.1, 0.01], [-0.09, -0.06], [0, -0.095], [0.09, -0.06], [0.1, 0.01]]);
    for (const x of [-0.045, 0, 0.045]) pen.line(light(look, crust, 0.55), 0.016, [x - 0.012, -0.065], [x + 0.012, -0.03]);
  },
  (pen, { wood, steel, look }) => {
    pen.ball(wood, 0, 0, 0.17, 0.034);
    pen.blob(steel, [[-0.13, -0.02], [-0.06, -0.055], [0.05, -0.05], [0.1, -0.022], [0.155, -0.056], [0.15, 0.012], [0.1, -0.012], [0.03, 0.006], [-0.07, 0.004]]);
    pen.disc(look.ink, -0.095, -0.026, 0.009);
    for (const x of [-0.04, 0, 0.04]) pen.arc(deep(look, steel, 0.4), 0.008, x - 0.02, -0.022, 0.024, -0.9, 0.9);
  },
  (pen, { wood, look, tone }) => {
    pen.form(wood, (c) => { c.moveTo(-0.085, -0.06); c.quadraticCurveTo(-0.07, 0.015, 0, 0.015); c.quadraticCurveTo(0.07, 0.015, 0.085, -0.06); c.closePath(); });
    pen.ball(tone(20, 0.56), 0, -0.06, 0.085, 0.024);
    pen.line(light(look, wood, 0.4), 0.018, [0.03, -0.06], [0.1, -0.14]);
    for (const k of [0, 1]) pen.curve(withAlpha(look.pale, 0.8), 0.01, [[-0.03 + k * 0.04, -0.09], [-0.045 + k * 0.04, -0.12], [-0.02 + k * 0.04, -0.15]]);
  },
  (pen, { tone, look }) => {
    const cheese = tone(48, 0.76);
    pen.poly(cheese, [[-0.1, -0.075], [0.06, -0.075], [0.1, -0.04], [0.1, 0.012], [-0.1, 0.012]]);
    for (const [x, y, r] of [[-0.05, -0.04, 0.014], [0.02, -0.015, 0.018], [0.065, -0.03, 0.01], [-0.07, -0.008, 0.009]]) pen.disc(deep(look, cheese, 0.25), x, y, r);
  },
  (pen, { tone, wood }) => {
    for (const [x, y, h] of [[-0.05, -0.04, 6], [0.04, -0.045, 6], [0.0, -0.085, 110]]) pen.ball(tone(h, 0.5), x, y, 0.04, 0.038);
    pen.form(wood, (c) => { c.moveTo(-0.1, -0.035); c.quadraticCurveTo(-0.07, 0.015, 0, 0.015); c.quadraticCurveTo(0.07, 0.015, 0.1, -0.035); c.closePath(); });
  },
  (pen, { look, tone, bright }) => {
    pen.box(bright, -0.02, -0.02, 0.04, 0.035, 0.006);
    pen.box(look.pale, -0.014, -0.13, 0.028, 0.115, 0.006);
    pen.blob(tone(44, 0.78), [[0, -0.2], [0.02, -0.155], [0, -0.13], [-0.02, -0.155]], 0.009);
  },
  (pen, { tone, look, wood }) => { // A roast that somebody has already tried
    pen.ball(wood, 0, 0, 0.15, 0.032);
    const roast = tone(18, 0.42);
    pen.blob(roast, [[-0.1, -0.01], [-0.11, -0.07], [-0.02, -0.13], [0.08, -0.1], [0.11, -0.02]]);
    pen.limb(look.pale, [[0.09, -0.06], [0.15, -0.085]], [0.013, 0.013]);
    pen.ball(look.pale, 0.16, -0.095, 0.02);
    pen.curve(light(look, roast, 0.4), 0.014, [[-0.07, -0.07], [-0.02, -0.1], [0.04, -0.09]]);
  },
];

/** Dogs below the bench. The pen stands on the floor. */
const HOUNDS: readonly ((pen: Pen, hall: Hall, coat: string) => void)[] = [
  (pen, { look }, coat) => { // Asleep
    pen.blob(coat, [[-0.24, 0], [-0.24, -0.09], [-0.1, -0.17], [0.12, -0.16], [0.25, -0.06], [0.2, 0.01]]);
    pen.limb(coat, [[0.2, -0.03], [0.3, -0.0], [0.36, -0.03]], [0.024, 0.02, 0.01]);
    pen.blob(coat, [[-0.18, -0.12], [-0.28, -0.12], [-0.38, -0.035], [-0.34, 0.01], [-0.2, 0.005]]);
    pen.blob(deep(look, coat, 0.35), [[-0.19, -0.12], [-0.14, -0.08], [-0.17, 0.0], [-0.22, -0.05]]);
    pen.arc(look.ink, 0.01, -0.28, -0.075, 0.018, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.disc(look.ink, -0.375, -0.03, 0.014);
  },
  (pen, { look, tone }, coat) => { // Something may fall
    pen.limb(coat, [[0.16, -0.02], [0.24, -0.04], [0.27, -0.12]], [0.022, 0.018, 0.01]);
    pen.blob(coat, [[0.18, 0.005], [0.16, -0.1], [0.04, -0.16], [-0.08, -0.13], [-0.08, 0.005]]);
    for (const x of [-0.07, -0.01]) pen.limb(coat, [[x, -0.1], [x - 0.01, -0.01]], [0.024, 0.022]);
    pen.blob(coat, [[-0.02, -0.12], [0.0, -0.21], [-0.08, -0.24], [-0.19, -0.23], [-0.2, -0.19], [-0.12, -0.15]]);
    pen.blob(deep(look, coat, 0.35), [[-0.02, -0.22], [0.03, -0.17], [0.0, -0.1], [-0.04, -0.16]]);
    pen.disc(look.ink, -0.09, -0.21, 0.011);
    pen.disc(look.ink, -0.195, -0.215, 0.014);
    pen.limb(tone(350, 0.56), [[-0.15, -0.17], [-0.155, -0.13]], [0.014, 0.012]);
  },
  (pen, { look }, coat) => { // Bone
    pen.blob(coat, [[-0.14, 0.005], [-0.14, -0.08], [0.02, -0.14], [0.2, -0.13], [0.28, -0.03], [0.22, 0.005]]);
    pen.limb(coat, [[0.26, -0.05], [0.33, -0.1], [0.32, -0.15]], [0.022, 0.018, 0.01]);
    pen.limb(coat, [[-0.1, -0.02], [-0.26, -0.01]], [0.024, 0.022]);
    pen.line(look.ink, 0.044, [-0.36, -0.045], [-0.2, -0.045]);
    pen.line(look.pale, 0.026, [-0.36, -0.045], [-0.2, -0.045]);
    for (const x of [-0.37, -0.19]) for (const y of [-0.06, -0.03]) pen.ball(look.pale, x, y, 0.018, 0.018, 0, 0.009);
    pen.blob(coat, [[-0.1, -0.13], [-0.18, -0.16], [-0.31, -0.07], [-0.28, -0.045], [-0.12, -0.04]]);
    pen.blob(deep(look, coat, 0.35), [[-0.12, -0.15], [-0.06, -0.11], [-0.09, -0.04], [-0.14, -0.09]]);
    pen.disc(look.ink, -0.2, -0.115, 0.011);
    pen.disc(look.ink, -0.305, -0.07, 0.014);
  },
  (pen, { look }, coat) => { // A heap of puppies
    for (const [x, y, k] of [[-0.13, -0.05, 0], [0.13, -0.05, 1], [0.0, -0.13, 2]]) {
      const color = [coat, light(look, coat, 0.35), deep(look, coat, 0.3)][k];
      pen.ball(color, x, y, 0.13, 0.062);
      pen.ball(color, x - 0.09, y - 0.03, 0.05, 0.046);
      pen.ball(deep(look, color, 0.3), x - 0.06, y - 0.03, 0.018, 0.034, 0.3, 0.008);
      pen.arc(look.ink, 0.008, x - 0.105, y - 0.035, 0.014, 0.1 * Math.PI, 0.9 * Math.PI);
      pen.disc(look.ink, x - 0.138, y - 0.02, 0.01);
    }
  },
];

/** A carved head at the end of a rafter, looking to the right */
function finial(pen: Pen, color: string, eye: string) {
  pen.blob(color, [[-0.07, 0.1], [-0.05, 0.0], [-0.07, -0.07], [-0.01, -0.13], [0.08, -0.1], [0.2, -0.09], [0.18, -0.04], [0.1, -0.03], [0.17, 0.0], [0.13, 0.03], [0.04, 0.02], [0.03, 0.1]]);
  pen.limb(color, [[-0.03, -0.1], [-0.08, -0.16], [-0.14, -0.15]], [0.02, 0.018, 0.006]);
  pen.disc(eye, 0.045, -0.075, 0.018);
}

// scheme-mode: semantic — bg tints walls and night, foregrounds dye cloaks, cloths and fire
export const longhouseFeastNight: PatternGenerator = {
  name: 'longhouse-feast-night',
  displayName: 'Longhouse Feast Night',
  description:
    'A winter feast at one endless table below carved beams. Guests in woven cloaks raise their horns, a grandmother wins at arm wrestling, a goat eats the beard of a guest, dogs wait below every bench and the fire runs the whole length of the hall.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hallSize = getParam(options, paramDefs, 'hallSize');
    const guests = getParam(options, paramDefs, 'guests');
    const carving = getParam(options, paramDefs, 'carving');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35 * hallSize, 96);
    const [slideX, slideY, firstDog] = rolls(forkRand(rand), 3);
    const rowAt = forkPlaces(rand);
    const actAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0135);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const timber = single ? lerpColor(ink, pale, 0.4) : lerpColor(near(look, 28, 0.44), near(look, 18, 0.38), 0.4);
    const wood = night ? lerpColor(timber, bg, 0.16) : timber;
    const wall = single ? (night ? lerpColor(bg, look.brights[0], 0.34) : lerpColor(bg, look.brights[0], 0.16)) : night ? lerpColor(near(look, 24, 0.26), bg, 0.2) : lerpColor(near(look, 32, 0.8), bg, 0.42);
    const sky = single ? lerpColor(ink, bg, night ? 0.5 : 0.12) : night ? lerpColor(bg, near(look, 220, 0.3), 0.36) : toned(look, near(look, 220, 0.4), 0.2);
    const floor = lerpColor(wood, ink, night ? 0.62 : 0.5);
    const dyed = colors.map((color) => toned(look, color, night ? 0.52 : 0.46));
    const fire = [near(look, 8, 0.52), near(look, 28, 0.64), near(look, 48, 0.82)];
    const stars = distinct(sky, [pale, ink], 80);

    const tall = 2.12;
    const total = ACTS.reduce((sum, act) => sum + act.wide, 0);
    const bay = 1.56;
    for (let row = Math.floor(-halfY / tall) - 2; (row + slideY) * tall < halfY + 0.3; row++) {
      const top = (row + slideY) * tall;
      if (top + tall < -halfY - 0.1) continue;
      const [shift, turn, posts] = rolls(rowAt(row, 0), 3);
      const hall: Hall = {
        look,
        wall,
        wood,
        bright: light(look, wood, 0.42),
        fur: lerpColor(pale, wood, 0.24),
        gold: single ? lerpColor(ink, pale, 0.7) : near(look, 45, 0.7),
        steel: lerpColor(pale, ink, 0.3),
        any: (k) => distinct(wall, [dyed[wrap(k + Math.floor(turn * 7), dyed.length)], dyed[wrap(k + 1 + Math.floor(turn * 7), dyed.length)], ink, pale], 70),
        tone: (hue, level) => near(look, hue, level),
      };
      pen.at(0, top, 1, (p) => {
        // Night sky with northern lights and snow
        p.flat(sky, left, -0.02, wide, 0.5);
        for (const [i, hue] of [150, 185, 290].entries()) {
          const glow = single ? look.brights[0] : near(look, hue, 0.6);
          p.stroke(withAlpha(glow, 0.32), 0.07, (c) => { for (let x = left; x < left + wide + 0.2; x += 0.1) c.lineTo(x, 0.12 + i * 0.07 + Math.sin(x * 1.7 + i * 0.8 + shift * 9) * 0.07); });
        }
        for (let i = Math.floor(left / 0.24); i * 0.24 < -left + 0.24; i++) {
          const roll = rolls(skyAt(row, i), 6);
          for (const k of [0, 1]) p.disc(stars, (i + roll[k * 3]) * 0.24, roll[k * 3 + 1] * 0.42, 0.007 + roll[k * 3 + 2] * 0.013);
        }
        // Boards behind the guests, warmer near the table
        p.flat(wall, left, 0.42, wide, 1);
        for (let i = Math.floor(left / 0.26); i * 0.26 < -left + 0.3; i++) {
          const x = (i + shift) * 0.26;
          if (wrap(i, 2)) p.flat(lerpColor(wall, night ? pale : wood, 0.07), x, 0.42, 0.26, 1);
          p.line(lerpColor(wall, ink, 0.22), 0.009, [x, 0.42], [x, 1.4]);
        }
        const first = Math.floor((left - posts * bay) / bay) - 1;
        for (let i = first; i * bay + posts * bay < -left + bay; i++) {
          const x = (i + posts) * bay;
          // Rafters cross below the sky, with snow on them and a carved head at each end
          const peak: Dot = [x + bay / 2, 0.02];
          for (const side of [-1, 1]) {
            const [foot, tip]: Dot[] = [[x + bay / 2 - side * bay / 2, 0.45], [peak[0] + side * 0.2, -0.05]];
            p.limb(wood, [foot, tip], [0.05, 0.045]);
            p.line(pale, 0.024, between([foot[0], foot[1] - 0.05], [tip[0], tip[1] - 0.05], 0.08), between([foot[0], foot[1] - 0.05], [tip[0], tip[1] - 0.05], 0.78));
            if (carving > 0) p.line(light(look, wood, 0.2 + carving * 0.35), 0.014, between(foot, tip, 0.06), between(foot, tip, 0.94));
            p.at(tip[0] + side * 0.02, tip[1] + 0.01, 1.05, (q) => finial(q, wood, hall.gold), 0.1, side < 0);
          }
          // Post
          p.box(wood, x - 0.075, 0.5, 0.15, 0.9);
          p.at(x, 0.62, 1, (q) => braid(q, 0.8, 0.13, light(look, wood, 0.18 + carving * 0.4), deep(look, wood, 0.35), 0.3 - carving * 0.17), Math.PI / 2);
          const kind = wrap(i * 3 + row, 4);
          p.at(x + bay / 2, 0.66, 1, (q) => { // Something between the posts
            if (kind === 3) { // A skin
              q.blob(hall.fur, [[-0.17, -0.05], [-0.1, -0.1], [0.1, -0.1], [0.17, -0.05], [0.13, 0.05], [0.2, 0.2], [0.08, 0.17], [0, 0.28], [-0.08, 0.17], [-0.2, 0.2], [-0.13, 0.05]]);
              return;
            }
            const paint = hall.any(kind + 1);
            q.ball(paint, 0, 0.02, 0.16);
            // Never three painted parts of six: that is the sign for radiation
            const parts = kind === 0 ? 8 : 6;
            for (let k = 0; k < parts; k++) if (kind === 0 ? k % 2 : k % 3 === 0) q.form(pale, (c) => { c.moveTo(0, 0.02); c.arc(0, 0.02, 0.145, (k / parts) * TAU, ((k + 1) / parts) * TAU); c.closePath(); }, 0);
            if (kind === 2) q.stroke(hall.gold, 0.022, (c) => c.arc(0, 0.02, 0.095, 0, TAU));
            q.ball(hall.steel, 0, 0.02, 0.045);
            for (let k = 0; k < 8; k++) q.disc(hall.gold, ...polar(0.143, k * 0.785, 0, 0.02), 0.01);
          });
        }
        // The long beam
        p.box(wood, left - 1, 0.4, wide + 2, 0.15);
        p.at(left, 0.475, 1, (q) => braid(q, wide, 0.13, light(look, wood, 0.18 + carving * 0.4), deep(look, wood, 0.35), 0.34 - carving * 0.2));
        p.line(pale, 0.022, [left, 0.4], [-left, 0.4]);
        for (let i = first; i * bay + posts * bay < -left + bay; i++) {
          const x = (i + posts) * bay;
          p.box(light(look, wood, 0.12), x - 0.1, 0.38, 0.2, 0.19, 0.02);
          p.at(x, 0.475, 1, (q) => { for (let k = 0; k < 4; k++) q.at(0, 0, 1, (z) => z.facet(light(look, wood, 0.18 + carving * 0.45), [0, -0.075], [0.022, -0.02], [0, 0], [-0.022, -0.02]), k * 1.571 + 0.785); });
        }

        // Table and guests
        const edge = 1.28;
        p.flat(lerpColor(wall, near(look, 40, 0.8), night ? 0.12 : 0.3), left, edge - 0.02, wide, 0.12);
        p.box(hall.bright, left - 1, edge - 0.03, wide + 2, 0.13);
        const from = shift * total + row * total * 0.37;
        const cycle = Math.floor((left - from) / total);
        for (let n = cycle; n * total + from < -left + 1; n++) {
          let x = n * total + from;
          for (const [k, { wide: span, draw }] of ACTS.entries()) {
            const here = x + span / 2;
            x += span;
            if (here + span < left || here - span > -left) continue;
            const [come] = rolls(actAt(row, n, k), 1);
            const wears = [0, 1, 2].map((w) => wearOf(look, wearAt(row, n, k * 3 + w), wall, dyed));
            if (come < guests) p.at(here, edge, 1, (q) => draw(q, hall, wears));
            else p.at(here, edge, 1, (q) => { // Went to look for more wood
              q.limb(hall.fur, [[-0.16, 0.02], [-0.1, -0.12], [0.1, -0.12], [0.16, 0.02]], [0.05, 0.06, 0.06, 0.05]);
              q.at(0, -0.02, 1, horn(hall, 1), 1.2);
            });
          }
        }
        p.box(hall.bright, left - 1, edge + 0.02, wide + 2, 0.1, 0, 0);
        p.line(ink, 0.0135, [left, edge + 0.12], [-left, edge + 0.12]);
        p.line(light(look, hall.bright, 0.4), 0.012, [left, edge + 0.03], [-left, edge + 0.03]);
        for (let i = Math.floor(left / 0.31) - 1; i * 0.31 < -left + 0.3; i++) {
          const [what, dx] = rolls(rowAt(row, i, 2), 2);
          p.at((i + shift + dx * 0.4) * 0.31, edge + 0.08, 0.96, (q) => FOOD[wrap(i * 3 + Math.floor(what * 2), FOOD.length)](q, hall));
        }
        // The cloth in front, one strong band
        const band = dyed[wrap(row * 2 + Math.floor(turn * dyed.length), dyed.length)];
        const motif = distinct(band, [pale, hall.gold, ink], 80);
        p.box(band, left - 1, edge + 0.12, wide + 2, 0.2);
        for (const y of [edge + 0.145, edge + 0.295]) p.line(motif, 0.012, [left, y], [-left, y]);
        for (let i = Math.floor(left / 0.2) - 1; i * 0.2 < -left + 0.3; i++) {
          const x = (i + shift) * 0.2;
          p.facet(motif, [x, edge + 0.165], [x + 0.055, edge + 0.22], [x, edge + 0.275], [x - 0.055, edge + 0.22]);
          p.facet(band, [x, edge + 0.19], [x + 0.03, edge + 0.22], [x, edge + 0.25], [x - 0.03, edge + 0.22]);
          for (const y of [edge + 0.18, edge + 0.26]) p.disc(motif, x + 0.1, y, 0.012);
          p.line(motif, 0.012, [x + 0.05, edge + 0.32], [x + 0.05, edge + 0.35]);
          p.line(motif, 0.012, [x + 0.1, edge + 0.32], [x + 0.1, edge + 0.35]);
          p.line(motif, 0.012, [x + 0.15, edge + 0.32], [x + 0.15, edge + 0.35]);
        }

        // Dogs, bench and fire
        p.flat(floor, left, edge + 0.32, wide, tall - edge - 0.3);
        const ground = edge + 0.61;
        for (let i = Math.floor(left / 0.86) - 1; i * 0.86 < -left + 0.9; i++) {
          const x = (i + shift) * 0.86;
          const kind = wrap(i + row * 2 + Math.floor(firstDog * 4), HOUNDS.length);
          const coat = distinct(floor, [[hall.fur, light(look, wood, 0.3), pale, light(look, wood, 0.55), lerpColor(pale, ink, 0.4)][wrap(i * 2 + row, 5)], pale], 90);
          p.at(x + 0.02, ground, 1, (q) => HOUNDS[kind](q, hall, coat), 0, wrap(i, 3) === 1);
          p.box(wood, x + 0.36, edge + 0.4, 0.07, 0.22, 0.01);
        }
        p.box(light(look, wood, 0.2), left - 1, edge + 0.37, wide + 2, 0.05);
        const hearth = tall - 0.035;
        for (let i = Math.floor(left / 0.19) - 1; i * 0.19 < -left + 0.2; i++) {
          const [grow, sway, log] = rolls(rowAt(row, i, 3), 3);
          const x = (i + shift) * 0.19;
          if (log < 0.5) p.limb(wood, [[x - 0.12, hearth - 0.03], [x + 0.14, hearth - 0.05]], [0.026, 0.026]);
          for (const [k, size] of [1, 0.66, 0.36].entries()) {
            const h = (0.11 + grow * 0.13) * size;
            const w = (0.075 + sway * 0.03) * size;
            const tip = (sway - 0.5) * 0.16;
            const foot = hearth - 0.02;
            p.form(fire[k], (c) => {
              c.moveTo(x - w * 0.7, foot);
              c.bezierCurveTo(x - w * 1.9, foot - h * 0.5, x + tip - w * 0.2, foot - h * 0.55, x + tip * size, foot - h * 1.25);
              c.bezierCurveTo(x + tip + w * 0.4, foot - h * 0.8, x + w * 0.5, foot - h * 0.75, x + w * 0.75, foot - h * 0.62);
              c.bezierCurveTo(x + w * 1.4, foot - h * 0.3, x + w * 1.1, foot, x + w * 0.7, foot);
              c.closePath();
            }, k ? 0 : 0.011);
          }
          if (sway > 0.6) p.disc(fire[2], x + 0.05, hearth - 0.22 - grow * 0.06, 0.01);
        }
        for (let i = Math.floor(left / 0.15) - 1; i * 0.15 < -left + 0.2; i++) {
          const [a, b] = rolls(rowAt(row, i, 4), 2);
          p.ball(lerpColor(lerpColor(pale, ink, 0.5), floor, a * 0.3), (i + shift) * 0.15, hearth + 0.012, 0.078 + b * 0.012, 0.042);
        }
      });
    }
    ctx.restore();
  },
};
