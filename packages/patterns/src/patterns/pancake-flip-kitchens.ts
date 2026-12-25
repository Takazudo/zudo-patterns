import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pancakeSize', label: 'Pancake Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flipping', label: 'Flipping', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'chefs', label: 'Chefs', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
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
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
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
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full, 3 none but the mouth sits lower */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 16);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = colors.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = distinct(behind, [pick(look.skins, own[0]), ...look.skins], 40);
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'trousers'] as const, own[8]);
  const child = own[11] < 0.22;
  return {
    skin,
    hair: distinct(skin, [pick(look.hairs, own[5]), ...look.hairs, ink], 55),
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    style: Math.floor(own[9] * 8),
    beard: cut === 'trousers' && !child && own[12] < 0.4 ? 1 + Math.floor(own[13] * 2) : 0,
    cut,
    cloth: Math.floor(own[10] * 5),
    wide: 0.95 + own[14] * 0.4,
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

const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };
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
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
    }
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
  const shoulders = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
  };
  const trunk = (c: Ctx) => {
    shoulders(c);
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
  const size = child ? 0.128 : 0.1;
  const tilt = lean * 0.6 + nod;
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

// ── Pancakes ─────────

interface Batter {
  /** Pale edge, golden middle, brown ring, dark spots, syrup */
  edge: string;
  gold: string;
  brown: string;
  dark: string;
  syrup: string;
}
function batterOf(look: Look): Batter {
  const warm = look.single ? look.brights[2] : lerpColor(near(look, 45, 0.76), near(look, 22, 0.66), 0.32);
  const toast = look.single ? look.brights[1] : lerpColor(near(look, 40, 0.5), near(look, 12, 0.4), 0.4);
  return {
    edge: lerpColor(warm, look.pale, 0.6),
    gold: warm,
    brown: lerpColor(warm, toast, 0.62),
    dark: deep(look, toast, 0.24),
    syrup: look.single ? deep(look, look.brights[1], 0.35) : toned(look, near(look, 15, 0.3), 0.27),
  };
}

const wobbly = (r: number, seed: number, count = 14): Dot[] => Array.from({ length: count }, (_, i) => polar(r * (1 + 0.035 * Math.sin(i * 2.3 + seed * 7)), (i / count) * TAU));

/** The browned side of a pancake with a radius of one: rings and spots */
function brownSide(p: Pen, { edge, gold, brown, dark }: Batter, seed: number) {
  const { ctx } = p;
  const inside = (color: string, r: number) => p.blob(color, wobbly(r, seed + r), 0);
  inside(edge, 0.985);
  inside(brown, 0.86);
  inside(gold, 0.66);
  if (p.pixel < 8) return;
  p.stroke(brown, 0.055, (c) => traceSmooth(c, wobbly(0.44, seed + 2, 11)));
  p.stroke(withAlpha(dark, 0.5), 0.045, (c) => c.arc(0, 0, 0.77, seed * 5, seed * 5 + 2.2));
  p.stroke(withAlpha(dark, 0.5), 0.045, (c) => c.arc(0, 0, 0.75, seed * 5 + 3, seed * 5 + 4.6));
  ctx.fillStyle = p.flatColor ?? withAlpha(dark, 0.62);
  ctx.beginPath();
  for (let i = 0; i < 13; i++) {
    const [x, y] = polar(0.17 + 0.5 * Math.sqrt(((i * 0.618 + seed) % 1)), i * 2.4 + seed * 9);
    const r = 0.035 + ((i * 0.37 + seed) % 1) * 0.055;
    ctx.moveTo(x + r, y);
    ctx.ellipse(x, y, r, r * 0.8, i, 0, TAU);
  }
  ctx.fill();
  p.stroke(withAlpha(p.look.pale, 0.55), 0.06, (c) => c.arc(0, 0, 0.6, 3.5, 4.5));
}

/**
 * A pancake in the air. `view`: 0 and 1 from the front, 2 tilted, 3 almost flat,
 * 4 seen from the edge and bent, 5 folded.
 */
function drawPancake(pen: Pen, batter: Batter, x: number, y: number, r: number, view: number, turn: number, seed: number) {
  pen.at(x, y, r, (p) => {
    const { ctx } = p;
    const rim = Math.max(0.07, 1.4 / p.pixel);
    if (view === 4) {
      const points: Dot[] = [[-1, 0.26], [-0.5, -0.06], [0, -0.16], [0.5, -0.06], [1, 0.26]];
      p.limb(batter.edge, points, [0.12, 0.17, 0.18, 0.17, 0.12], rim);
      p.curve(batter.brown, 0.13, points.map(([a, b]): Dot => [a * 0.97, b - 0.07]));
      p.curve(batter.dark, 0.04, points.map(([a, b]): Dot => [a * 0.9, b - 0.11]));
      return;
    }
    if (view === 5) {
      p.form(batter.edge, (c) => c.ellipse(0.04, -0.06, 1, 0.92, -0.14, Math.PI, TAU), rim);
      p.flat(batter.edge, -0.9, -0.12, 1.86, 0.16);
      p.stroke(batter.gold, 0.1, (c) => c.ellipse(0.04, -0.06, 0.8, 0.72, -0.14, Math.PI * 1.08, Math.PI * 1.9));
      const half = (c: Ctx) => {
        c.moveTo(-0.98, -0.02);
        c.quadraticCurveTo(0, 0.12, 0.98, -0.12);
        c.bezierCurveTo(1.0, 0.56, 0.54, 0.86, 0, 0.86);
        c.bezierCurveTo(-0.56, 0.86, -1, 0.5, -0.98, -0.02);
      };
      p.form(batter.edge, half, rim);
      p.clip(half, () => p.at(0, -0.06, 0.95, (q) => brownSide(q, batter, seed)));
      return;
    }
    const flat = [1, 0.96, 0.66, 0.4][view] ?? 1;
    const thick = 0.24 * Math.sqrt(1 - flat * flat);
    const ellipse = (c: Ctx, dy: number) => c.ellipse(0, dy, 1, flat, 0, 0, TAU);
    if (thick > 0.02) p.form(batter.edge, (c) => {
      c.ellipse(0, thick, 1, flat, 0, 0, Math.PI);
      c.ellipse(0, 0, 1, flat, 0, Math.PI, TAU);
      c.closePath();
    }, rim);
    else p.form(batter.edge, (c) => ellipse(c, 0), rim);
    ctx.save();
    ctx.scale(1, flat);
    brownSide(p, batter, seed);
    ctx.restore();
  }, turn);
}

/** A pancake that hangs over something round, `w` wide to each side */
function drape(pen: Pen, batter: Batter, x: number, y: number, w: number, tall: number, seed: number) {
  const shape = (c: Ctx) => {
    c.moveTo(x - w, y + tall * 0.7);
    c.bezierCurveTo(x - w * 1.02, y - tall * 0.5, x - w * 0.5, y - tall * 0.62, x, y - tall * 0.62);
    c.bezierCurveTo(x + w * 0.5, y - tall * 0.62, x + w * 1.02, y - tall * 0.5, x + w, y + tall * 0.55);
    c.quadraticCurveTo(x + w * 0.86, y + tall * 1.02, x + w * 0.62, y + tall * 0.46);
    c.quadraticCurveTo(x + w * 0.3, y + tall * 0.2, x + w * 0.06, y + tall * 0.42);
    c.quadraticCurveTo(x - w * 0.28, y + tall * 0.8, x - w * 0.5, y + tall * 0.44);
    c.quadraticCurveTo(x - w * 0.86, y + tall * 1.2, x - w, y + tall * 0.7);
    c.closePath();
  };
  pen.form(batter.edge, shape);
  pen.clip(shape, () => pen.at(x, y - tall * 0.02, w * 0.98, (p) => {
    p.ctx.scale(1, tall / w);
    brownSide(p, batter, seed);
  }));
}

/** What lies on top of a stack: 0 berries, 1 butter, 2 cream with a cherry, 3 a sock, 4 a strawberry and leaves */
function drawTopping(pen: Pen, kind: number, x: number, y: number, r: number) {
  const { look } = pen;
  const red = near(look, 2, 0.5);
  pen.at(x, y, r, (p) => {
    if (kind === 0) for (const [bx, by, c] of [[-0.42, 0, 0], [0.4, 0.02, 1], [0, 0.08, 1], [-0.2, -0.24, 1], [0.2, -0.22, 0], [0, -0.46, 0]] as const) {
      const berry = c ? near(look, 215, 0.38) : near(look, 285, 0.42);
      p.ball(berry, bx, by, 0.24, 0.23, 0, 0.06);
      p.disc(light(look, berry, 0.5), bx - 0.07, by - 0.08, 0.06);
    }
    if (kind === 1) {
      p.poly(light(look, near(look, 48, 0.86), 0.3), [[-0.44, -0.12], [0.02, -0.34], [0.48, -0.14], [0.48, 0.12], [0.02, 0.32], [-0.44, 0.1]], 0.06);
      p.facet(light(look, near(look, 48, 0.86), 0.66), [-0.42, -0.11], [0.02, -0.32], [0.46, -0.13], [0.02, 0.06]);
    }
    if (kind === 2) {
      const cream = lerpColor(look.pale, '#ffffff', 0.35);
      p.blob(cream, [[-0.62, 0.12], [-0.5, -0.16], [0, -0.24], [0.5, -0.16], [0.62, 0.12], [0, 0.26]], 0.06);
      p.blob(cream, [[-0.4, -0.16], [-0.28, -0.42], [0.06, -0.72], [0.3, -0.4], [0.4, -0.16], [0, -0.06]], 0.06);
      p.ball(red, 0.08, -0.72, 0.17, 0.16, 0, 0.05);
      p.curve(near(look, 140, 0.36), 0.05, [[0.08, -0.86], [0.16, -1.08], [0.32, -1.16]]);
    }
    if (kind === 3) {
      const wool = near(look, 285, 0.5);
      p.blob(wool, [[-0.24, -0.92], [0.22, -0.9], [0.24, -0.3], [0.62, -0.1], [0.62, 0.18], [0.1, 0.22], [-0.24, 0.02]], 0.06);
      for (const dy of [-0.7, -0.46]) p.line(look.pale, 0.09, [-0.22, dy], [0.21, dy + 0.02]);
      p.flat(light(look, wool, 0.5), -0.27, -1.0, 0.52, 0.15, 0.06);
      p.ball(light(look, wool, 0.5), 0.52, 0.04, 0.13, 0.15, 0, 0);
    }
    if (kind === 4) {
      p.blob(red, [[-0.34, -0.36], [0, -0.44], [0.34, -0.36], [0.26, 0], [0, 0.22], [-0.26, 0]], 0.06);
      for (const [sx, sy] of [[-0.15, -0.2], [0.13, -0.22], [0, -0.04]]) p.disc(look.pale, sx, sy, 0.035, 0.05);
      for (const a of [-2.4, -1.57, -0.7]) p.limb(near(look, 140, 0.4), [[0, -0.4], polar(0.36, a, 0, -0.4)], [0.08, 0.03], 0.04);
    }
  });
}

/** A leaning tower with syrup; answers where its top is. */
function drawStack(pen: Pen, batter: Batter, x: number, y: number, r: number, count: number, lean: number, topping: number, seed: number): Dot {
  const thick = r * 0.27;
  const at = (i: number): Dot => [x + lean * r * (i / count) ** 1.6 * 1.3 + Math.sin(i * 1.7 + seed * 9) * r * 0.06, y - r * 0.2 - i * thick * 1.02];
  for (let i = 0; i < count; i++) {
    const [px, py] = at(i);
    const w = r * (0.95 + 0.07 * Math.sin(i * 2.6 + seed * 5));
    pen.form(batter.edge, (c) => {
      c.moveTo(px - w, py - thick / 2);
      c.quadraticCurveTo(px - w * 1.08, py + thick * 0.24, px - w * 0.86, py + thick * 0.5);
      c.quadraticCurveTo(px, py + thick * 1.5, px + w * 0.86, py + thick * 0.5);
      c.quadraticCurveTo(px + w * 1.08, py + thick * 0.24, px + w, py - thick / 2);
      c.closePath();
    });
    pen.stroke(batter.brown, thick * 0.34, (c) => c.ellipse(px, py - thick * 0.42, w * 0.97, r * 0.28, 0, 0.16, Math.PI - 0.16));
    pen.ball(batter.brown, px, py - thick / 2, w, r * 0.27);
  }
  const [tx, ty] = at(count - 1);
  const face = ty - thick / 2;
  pen.disc(batter.gold, tx, face, r * 0.74, r * 0.18);
  const run = [0.9, 1.9, 1.2, 2.6, 0.7];
  pen.form(batter.syrup, (c) => {
    c.moveTo(tx - r * 0.72, face - r * 0.02);
    c.bezierCurveTo(tx - r * 0.5, face - r * 0.2, tx + r * 0.5, face - r * 0.2, tx + r * 0.72, face - r * 0.02);
    for (let i = 0; i < 5; i++) {
      const [a, b] = [0.8 - i * 0.32, 0.8 - (i + 1) * 0.32];
      const back = lean * -0.05 * r;
      const long = thick * run[(i + Math.floor(seed * 5)) % 5];
      const low = face + r * 0.22 * Math.sqrt(1 - ((a + b) / 2) ** 2) + long;
      c.bezierCurveTo(tx + a * r * 1.04, low, tx + a * r * 0.9 + back, low + thick * 0.4, tx + ((a + b) / 2) * r + back, low + thick * 0.4);
      c.bezierCurveTo(tx + b * r * 1.06 + back, low + thick * 0.4, tx + b * r * 1.04, low, tx + b * r, face + r * 0.24 * Math.sqrt(Math.max(0, 1 - b * b)) + (i === 4 ? 0 : thick * 0.3));
    }
    c.closePath();
  }, pen.rim * 0.7);
  pen.stroke(light(pen.look, batter.syrup, 0.45), r * 0.05, (c) => c.ellipse(tx, face, r * 0.52, r * 0.12, 0, 3.4, 4.8));
  drawTopping(pen, topping, tx, face - r * 0.04, r * 0.44);
  return [tx, face - r * 0.12];
}

// ── The kitchen ─────────

interface Kit {
  look: Look;
  batter: Batter;
  own: readonly number[];
  rand: Rand;
  tint: (hue: number, level: number) => string;
  wall: string;
  size: number;
}
/** Draws a place in the kitchen and answers where pancakes start and land. */
interface Place {
  wide: number;
  /** Somebody works here */
  cook: boolean;
  points: (size: number) => readonly Dot[];
  draw: (pen: Pen, kit: Kit) => void;
}

const soft = (pen: Pen, x: number, w: number) => pen.disc(withAlpha(pen.look.ink, 0.26), x, 0.02, w, w * 0.14);
const iron = (look: Look) => lerpColor(look.ink, look.pale, 0.12);

/** A pan seen from slightly above. The hand holds its handle at the origin. */
function drawPan(pen: Pen, batter: Batter, r: number, full = false, seed = 0.3) {
  const { look } = pen;
  const metal = iron(look);
  pen.limb(near(look, 5, 0.46), [[-0.05, 0.01], [0.1, -0.01]], [0.02, 0.018]);
  pen.limb(metal, [[0.09, -0.01], [0.17, -0.02]], [0.013, 0.013]);
  const x = 0.16 + r;
  pen.form(metal, (c) => {
    c.moveTo(x - r, -0.035);
    c.quadraticCurveTo(x - r * 0.9, r * 0.36, x, r * 0.38);
    c.quadraticCurveTo(x + r * 0.9, r * 0.36, x + r, -0.035);
    c.closePath();
  });
  pen.ball(lerpColor(look.ink, look.pale, 0.34), x, -0.035, r, r * 0.26);
  pen.disc(metal, x, -0.03, r * 0.88, r * 0.2);
  if (full) drawPancake(pen, batter, x, -0.05, r * 0.82, 3, 0, seed);
}
const toque = (tall: number) => (head: Pen) => {
  const cloth = lerpColor(head.look.pale, '#ffffff', 0.35);
  head.blob(cloth, [[-0.72, -0.7], [-1.15, -1.2 - tall * 0.5], [-0.78, -1.5 - tall], [-0.1, -1.6 - tall], [0.6, -1.56 - tall], [1.16, -1.2 - tall * 0.6], [0.72, -0.7]]);
  for (const x of [-0.3, 0.12, 0.5]) head.curve(lerpColor(cloth, head.look.ink, 0.2), 0.07, [[x, -0.95], [x * 1.2, -1.15 - tall * 0.5]]);
  head.box(cloth, -0.86, -0.96, 1.72, 0.44, 0.1);
};
const kerchief = (color: string) => (head: Pen) => {
  head.blob(color, [[-1.05, -0.3], [-0.92, -0.92], [0, -1.24], [0.92, -0.92], [1.05, -0.3], [0, -0.6]]);
  for (const [x, y] of [[-0.55, -0.72], [0, -0.92], [0.55, -0.72]]) head.disc(head.look.pale, x, y, 0.11);
  head.blob(color, [[0.95, -0.36], [1.4, -0.62], [1.36, -0.2], [1.5, 0.1], [1.05, -0.12]]);
};
const paperHat = (color: string) => (head: Pen) => {
  head.poly(color, [[-1.0, -0.5], [1.0, -0.5], [0.8, -1.2], [-0.8, -1.2]]);
  head.line(head.look.pale, 0.12, [-0.94, -0.7], [0.94, -0.7]);
};
const apron = (color: string, trim: string) => (body: Pen) => {
  body.blob(color, [[-0.05, 0.09], [0.05, 0.09], [0.07, 0.2], [0.095, 0.44], [0, 0.48], [-0.095, 0.44], [-0.07, 0.2]]);
  body.box(trim, -0.045, 0.27, 0.09, 0.07, [0, 0, 0.03, 0.03], 0.01);
  for (const side of [-1, 1]) body.line(color, 0.018, [side * 0.045, 0.1], [side * 0.035, 0.0]);
};
const cookOf = ({ look, rand, wall }: Kit, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, rand, wall), child: false, ...change });
const apronOf = ({ look }: Kit, wear: Wear) => {
  const cloth = distinct(wear.top, [lerpColor(look.pale, '#ffffff', 0.2), look.ink], 70);
  return apron(cloth, distinct(cloth, [near(look, 5, 0.5), look.ink], 90));
};

function drawCat(pen: Pen, fur: string, x: number, y: number, size: number, open = false) {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 90);
  pen.at(x, y, size, (p) => {
    p.limb(fur, [[-0.24, -0.08], [-0.52, -0.06], [-0.54, -0.36], [-0.42, -0.46]], [0.06, 0.06, 0.05, 0.03]);
    p.blob(fur, [[-0.2, -0.56], [0.2, -0.56], [0.3, -0.2], [0.26, 0], [-0.26, 0], [-0.3, -0.2]]);
    p.blob(fur, [[-0.3, -1.06], [-0.12, -0.96], [0.12, -0.96], [0.3, -1.06], [0.34, -0.72], [0.18, -0.52], [-0.18, -0.52], [-0.34, -0.72]]);
    for (const side of [-1, 1]) {
      if (open) p.disc(line, side * 0.14, -0.77, 0.045, 0.065);
      else p.arc(line, 0.035, side * 0.14, -0.74, 0.06, Math.PI + 0.3, TAU - 0.3);
      for (const k of [0, 1]) p.line(line, 0.016, [side * 0.18, -0.66 + k * 0.05], [side * 0.42, -0.7 + k * 0.1]);
    }
    p.facet(look.single ? line : near(look, 6, 0.6), [-0.04, -0.69], [0.04, -0.69], [0, -0.64]);
    p.arc(line, 0.028, 0, -0.64, 0.05, 0.3, Math.PI - 0.3);
  });
}
function drawTable(pen: Pen, { look, own }: Kit, half: number, tall: number) {
  const cloth = distinct(own[8] < 0.5 ? look.pale : look.ink, [pick(look.brights, own[4]), look.pale], 70);
  soft(pen, 0, half);
  pen.limb(near(look, 25, 0.36), [[0, 0], [0, -tall]], [0.034, 0.034]);
  pen.limb(near(look, 25, 0.36), [[-0.12, 0], [0, -0.08], [0.12, 0]], [0.022, 0.03, 0.022]);
  pen.form(cloth, (c) => {
    c.moveTo(-half, -tall);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(-half + (i + 0.5) * half * 0.4, -tall + 0.2, -half + (i + 1) * half * 0.4, -tall + (i === 4 ? 0 : 0.1));
    c.closePath();
  });
  pen.ball(cloth, 0, -tall, half, half * 0.18);
  pen.stroke(light(look, cloth, 0.5), 0.014, (c) => c.ellipse(0, -tall, half * 0.84, half * 0.14, 0, 0, TAU));
}
const drawPlate = (pen: Pen, x: number, y: number, r: number) => {
  pen.ball(lerpColor(pen.look.pale, pen.look.ink, 0.08), x, y, r, r * 0.24);
  pen.disc(lerpColor(pen.look.pale, '#ffffff', 0.4), x, y - r * 0.03, r * 0.74, r * 0.15);
};

const PLACES: readonly Place[] = [
  { wide: 1.5, cook: true, points: () => [], draw: (pen, kit) => { // Grandmother flips six at once and looks elsewhere
    const { look, batter, size, tint } = kit;
    soft(pen, -0.34, 0.2);
    const wear = cookOf(kit, { hair: look.hairs[5], style: 1, beard: 0, cut: 'dress', specs: true, cloth: 2 });
    pen.at(-0.36, 0, 0.98, (p) => drawPerson(p, wear, posed({ hands: [[0.14, -0.5], [0.25, -0.53]], feet: [[-0.07, 0], [0.07, 0]], face: -0.75, arms: [-1, -1] }), { mood: 'closed', torso: apronOf(kit, wear) }));
    const [x, y] = [0.26, -0.53];
    pen.limb(tint(5, 0.46), [[-0.14, y + 0.01], [0.0, y - 0.005]], [0.022, 0.02]);
    pen.form(iron(look), (c) => { c.moveTo(x - 0.36, y - 0.04); c.quadraticCurveTo(x - 0.32, y + 0.08, x, y + 0.085); c.quadraticCurveTo(x + 0.32, y + 0.08, x + 0.36, y - 0.04); c.closePath(); });
    pen.ball(lerpColor(look.ink, look.pale, 0.34), x, y - 0.04, 0.36, 0.075);
    pen.disc(iron(look), x, y - 0.036, 0.32, 0.055);
    // Two bows of three pancakes over the pan
    const spots: Dot[] = [[-0.42, 0.56], [0, 0.42], [0.42, 0.56], [-0.27, 0.86], [0.12, 0.8], [0.44, 0.9]];
    for (const [i, [dx, dy]] of spots.entries()) {
      const [px, py] = [x + dx * 0.98, y - dy];
      pen.ctx.setLineDash([0.03, 0.035]);
      pen.curve(withAlpha(distinct(kit.wall, [look.pale, look.ink], 90), 0.8), 0.014, [[x + dx * 0.4, y - 0.08], [x + dx * 0.72, y - dy * 0.5], [px, py]]);
      pen.ctx.setLineDash([]);
      drawPancake(pen, batter, px, py, 0.135 * size, [2, 0, 4, 0, 5, 2][i], dx * 1.4 + i, (kit.own[1] + i * 0.17) % 1);
    }
  } },
  { wide: 0.95, cook: true, points: () => [[0.36, -0.7]], draw: (pen, kit) => { // The chef with the tall hat
    soft(pen, 0, 0.18);
    const wear = cookOf(kit, { beard: 1, cut: 'trousers', cloth: 0, wide: 1.3 });
    drawPerson(pen, wear, posed({ hands: [[-0.13, -0.47], [0.13, -0.66]], face: 0.5, arms: [1, -1], neck: [-0.02, -0.79] }), { mood: 'smile', hat: toque(1.1), torso: apronOf(kit, wear), held: [null, (h) => h.at(0, 0, 0.94, (p) => drawPan(p, kit.batter, 0.155, true, kit.own[2]))] });
  } },
  { wide: 0.86, cook: false, points: (size) => [[0.1, -0.44 - 9 * 0.052 * size]], draw: (pen, kit) => { // The leaning tower
    drawTable(pen, kit, 0.34, 0.42);
    drawPlate(pen, 0, -0.43, 0.27);
    drawStack(pen, kit.batter, 0, -0.43, 0.185 * kit.size, 9, kit.own[3] < 0.5 ? 0.6 : -0.6, Math.floor(kit.own[5] * 5), kit.own[1]);
    pen.box(kit.batter.syrup, 0.2, -0.56, 0.08, 0.13, 0.02);
    pen.box(near(kit.look, 5, 0.5), 0.215, -0.59, 0.05, 0.035, 0.01);
  } },
  { wide: 0.86, cook: true, points: () => [[0.4, -0.78]], draw: (pen, kit) => { // A child with a pan that is far too large
    soft(pen, -0.08, 0.22);
    const wood = near(kit.look, 30, 0.5);
    for (const x of [-0.22, 0.06]) pen.limb(wood, [[x - 0.02, 0], [x + 0.02, -0.24]], [0.018, 0.018]);
    pen.box(wood, -0.26, -0.27, 0.38, 0.045, 0.015);
    const wear = cookOf(kit, { child: true, style: 3, beard: 0, cut: 'dress' });
    pen.at(-0.08, -0.26, 0.74, (p) => drawPerson(p, wear, posed({ hands: [[0.12, -0.6], [0.2, -0.61]], face: 0.6, arms: [-1, -1], neck: [-0.04, -0.77] }), { mood: 'laugh', hat: paperHat(near(kit.look, 5, 0.5)), torso: apronOf(kit, wear) }));
    pen.at(0.06, -0.71, 1.1, (p) => drawPan(p, kit.batter, 0.2), -0.12);
  } },
  { wide: 0.9, cook: true, points: () => [[-0.34, -0.62]], draw: (pen, kit) => { // One landed on the head
    soft(pen, 0, 0.18);
    const wear = cookOf(kit, { specs: false, beard: 0, style: 0 });
    drawPerson(pen, wear, posed({ hands: [[-0.2, -0.6], [0.32, -0.74]], feet: [[-0.12, 0], [0.1, 0]], neck: [0.02, -0.79], face: 0, arms: [1, 1] }), { mood: 'open', torso: apronOf(kit, wear), hat: (h) => drape(h, kit.batter, 0, -0.36, 1.5, 1.24, kit.own[2]) });
    pen.at(-0.2, -0.6, 0.94, (p) => drawPan(p, kit.batter, 0.15), 0.08, true);
  } },
  { wide: 0.78, cook: false, points: () => [[0.02, -1.14]], draw: (pen, kit) => { // The cat on the fridge has a new beret
    const { look, own, batter, tint, wall } = kit;
    const door = distinct(wall, [pick([tint(200, 0.76), tint(140, 0.7), look.pale], own[4]), look.pale, tint(5, 0.5)], 60);
    soft(pen, 0, 0.32);
    pen.box(door, -0.27, -0.72, 0.54, 0.7, 0.05);
    pen.line(deep(look, door, 0.45), 0.014, [-0.26, -0.46], [0.26, -0.46]);
    for (const y of [-0.58, -0.32]) pen.limb(lerpColor(look.ink, look.pale, 0.5), [[0.19, y - 0.05], [0.19, y + 0.05]], [0.014, 0.014], 0.01);
    pen.box(look.pale, -0.18, -0.4, 0.15, 0.13, 0.005, 0.01);
    pen.ball(tint(45, 0.74), -0.1, -0.34, 0.035, 0.035, 0, 0.01);
    for (const x of [-0.2, 0.2]) pen.flat(look.ink, x - 0.03, -0.02, 0.06, 0.04);
    drawCat(pen, distinct(wall, [pick([look.ink, tint(30, 0.6), look.pale], own[2]), look.pale], 80), 0, -0.72, 0.36);
    drape(pen, batter, 0.01, -1.08, 0.17 * Math.sqrt(kit.size), 0.1, own[1]);
  } },
  { wide: 1.02, cook: true, points: () => [[0.38, -1.02]], draw: (pen, kit) => { // Pancake tennis
    soft(pen, -0.06, 0.2);
    const wear = cookOf(kit, { cut: 'skirt', style: 3, beard: 0 });
    drawPerson(pen, wear, posed({ hip: [-0.06, -0.49], neck: [0.0, -0.8], hands: [[-0.28, -0.62], [0.24, -0.96]], feet: [[-0.34, -0.14], [0.02, 0]], face: 0.8, arms: [1, 1], legs: [-1, 1] }), { mood: 'open', hat: kerchief(near(kit.look, 5, 0.5)) });
    pen.at(0.25, -0.98, 1, (p) => {
      p.limb(near(kit.look, 5, 0.46), [[-0.03, 0.03], [0.06, -0.06]], [0.02, 0.018]);
      p.ball(iron(kit.look), 0.16, -0.16, 0.15, 0.15);
      p.ball(lerpColor(kit.look.ink, kit.look.pale, 0.3), 0.155, -0.165, 0.115, 0.115, 0, 0.01);
      p.arc(kit.look.pale, 0.014, 0.155, -0.165, 0.09, 3.4, 4.6);
    });
  } },
  { wide: 0.84, cook: false, points: () => [[0, -1.12]], draw: (pen, kit) => { // One hangs on the lamp, and the dog waits below
    const { look, own, batter, tint, wall } = kit;
    const shadeColor = distinct(wall, [tint(5, 0.5), tint(140, 0.42), look.pale], 90);
    pen.line(look.ink, 0.018, [0, -1.62], [0, -1.14]);
    pen.poly(withAlpha(near(look, 48, 0.9), 0.3), [[-0.2, -0.88], [0.2, -0.88], [0.42, 0], [-0.42, 0]], 0);
    pen.ball(near(look, 48, 0.9), 0, -0.88, 0.07, 0.06);
    pen.form(shadeColor, (c) => { c.moveTo(-0.26, -0.88); c.bezierCurveTo(-0.24, -1.06, -0.1, -1.14, 0, -1.14); c.bezierCurveTo(0.1, -1.14, 0.24, -1.06, 0.26, -0.88); c.quadraticCurveTo(0, -0.82, -0.26, -0.88); });
    drape(pen, batter, 0, -1.06, 0.215 * Math.sqrt(kit.size), 0.14, own[1]);
    const fur = distinct(wall, [pick([look.pale, tint(30, 0.6), tint(25, 0.34)], own[2]), look.pale, look.ink], 80);
    const patch = distinct(fur, [tint(25, 0.32), look.pale], 60);
    soft(pen, 0, 0.2);
    pen.limb(fur, [[-0.16, -0.08], [-0.3, -0.12], [-0.34, -0.28]], [0.03, 0.026, 0.014]);
    pen.blob(fur, [[-0.18, -0.02], [-0.17, -0.2], [-0.05, -0.38], [0.09, -0.38], [0.13, -0.18], [0.13, 0], [-0.1, 0.01]]);
    pen.limb(fur, [[0.06, -0.28], [0.1, -0.14], [0.1, -0.01]], [0.042, 0.034, 0.03]);
    pen.limb(tint(5, 0.5), [[-0.03, -0.38], [0.04, -0.35], [0.11, -0.38]], [0.018, 0.018, 0.018]);
    // The nose points up at the lamp
    pen.blob(fur, [[-0.09, -0.46], [-0.06, -0.58], [0.04, -0.62], [0.12, -0.72], [0.2, -0.7], [0.18, -0.58], [0.13, -0.42], [0.0, -0.38]]);
    pen.blob(patch, [[-0.08, -0.55], [-0.02, -0.5], [-0.05, -0.36], [-0.14, -0.32], [-0.15, -0.44]]);
    pen.disc(look.ink, 0.04, -0.54, 0.015, 0.02);
    pen.ball(look.ink, 0.17, -0.72, 0.024, 0.02, 0, 0);
    pen.limb(tint(350, 0.6), [[0.16, -0.58], [0.21, -0.54], [0.21, -0.48]], [0.02, 0.022, 0.018], 0.01);
  } },
  { wide: 0.92, cook: true, points: (size) => [[0.28, -0.74 - 6 * 0.036 * size]], draw: (pen, kit) => { // The waiter on roller skates
    const { look, tint } = kit;
    soft(pen, 0, 0.22);
    const wear = cookOf(kit, { cut: 'trousers', cloth: 3, beard: 1 });
    drawPerson(pen, wear, posed({ hip: [-0.02, -0.53], neck: [-0.08, -0.84], hands: [[-0.32, -0.7], [0.18, -0.7]], feet: [[-0.26, -0.13], [0.06, -0.07]], face: 0.7, arms: [1, -1], legs: [-1, -1] }), { mood: 'open' });
    for (const [x, y] of [[-0.29, -0.09], [-0.2, -0.09], [0.04, -0.025], [0.14, -0.025]]) pen.ball(tint(5, 0.5), x, y, 0.026);
    pen.ball(lerpColor(look.pale, look.ink, 0.24), 0.26, -0.73, 0.22, 0.05);
    drawStack(pen, kit.batter, 0.26, -0.73, 0.135 * kit.size, 6, 0.9, Math.floor(kit.own[5] * 5 + 2) % 5, kit.own[1]);
    for (const k of [0, 1, 2]) pen.line(withAlpha(distinct(kit.wall, [look.pale, look.ink], 90), 0.7), 0.016, [-0.44 - k * 0.02, -0.5 + k * 0.1], [-0.34, -0.5 + k * 0.1]);
  } },
  { wide: 1, cook: true, points: () => [], draw: (pen, kit) => { // The juggler
    const { look, batter, size, own } = kit;
    soft(pen, 0, 0.18);
    const wear = cookOf(kit, { cloth: 1, cut: 'trousers' });
    drawPerson(pen, wear, posed({ hands: [[-0.27, -0.66], [0.27, -0.66]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, -1], face: 0.15, nod: -0.05 }), { mood: 'laugh', hat: toque(0.3) });
    pen.ctx.setLineDash([0.03, 0.035]);
    pen.stroke(withAlpha(distinct(kit.wall, [look.pale, look.ink], 90), 0.8), 0.014, (c) => c.ellipse(0, -0.92, 0.35, 0.42, 0, Math.PI * 0.86, Math.PI * 2.14));
    pen.ctx.setLineDash([]);
    for (const [i, a] of [-2.85, -2.05, -1.2, -0.35].entries()) drawPancake(pen, batter, Math.cos(a) * 0.35, -0.92 + Math.sin(a) * 0.42, 0.125 * size, [2, 0, 5, 4][i], a * 2, (own[1] + i * 0.21) % 1);
  } },
  { wide: 1.12, cook: true, points: () => [[-0.3, -0.72], [0.3, -0.72]], draw: (pen, kit) => { // A bear at the stove
    const { look, tint, own, batter, wall } = kit;
    const fur = distinct(wall, [tint(25, 0.36), look.ink, look.pale], 70);
    const snout = distinct(fur, [tint(35, 0.76), look.pale], 80);
    soft(pen, 0, 0.5);
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.13, -1.02, 0.056);
      pen.disc(snout, side * 0.13, -1.02, 0.028);
      pen.limb(fur, [[side * 0.14, -0.72], [side * 0.27, -0.62], [side * 0.28, -0.74]], [0.06, 0.05, 0.044]);
    }
    pen.blob(fur, [[-0.17, -0.78], [0.17, -0.78], [0.24, -0.4], [-0.24, -0.4]]);
    pen.blob(lerpColor(look.pale, '#ffffff', 0.2), [[-0.08, -0.7], [0.08, -0.7], [0.15, -0.4], [-0.15, -0.4]]);
    pen.ball(fur, 0, -0.92, 0.18, 0.16);
    pen.ball(snout, 0, -0.87, 0.085, 0.066);
    pen.disc(look.ink, 0, -0.9, 0.03, 0.021);
    pen.arc(look.ink, 0.012, 0, -0.88, 0.036, 0.3, Math.PI - 0.3);
    for (const side of [-1, 1]) pen.disc(distinct(fur, [look.ink, look.pale], 90), side * 0.075, -0.95, 0.015, 0.019);
    const metal = distinct(wall, [pick([tint(5, 0.5), tint(212, 0.42), look.pale], own[4]), look.pale], 90);
    pen.box(metal, -0.46, -0.46, 0.92, 0.46, 0.03);
    pen.box(iron(look), -0.48, -0.5, 0.96, 0.06, 0.02);
    pen.box(iron(look), -0.32, -0.29, 0.64, 0.22, 0.03);
    pen.ball(near(look, 40, 0.74), 0, -0.13, 0.22, 0.05, 0, 0);
    for (const x of [-0.18, -0.06, 0.06, 0.18]) pen.blob(near(look, 25, 0.62), [[x - 0.03, -0.12], [x, -0.22], [x + 0.03, -0.12]], 0);
    for (const x of [-0.36, -0.12, 0.12, 0.36]) pen.ball(lerpColor(look.pale, look.ink, 0.2), x, -0.37, 0.028, 0.028, 0, 0.01);
    for (const side of [-1, 1]) pen.at(side * 0.27, -0.72, 0.8, (p) => drawPan(p, batter, 0.15), 0.06 * side, side < 0);
  } },
  { wide: 0.94, cook: true, points: () => [[0.36, -1.18]], draw: (pen, kit) => { // Somebody on a ladder with a net
    const { look, tint, batter, own } = kit;
    const wood = tint(35, 0.62);
    soft(pen, 0, 0.26);
    for (const side of [-1, 1]) pen.limb(wood, [[-0.06 + side * 0.2, 0], [-0.06 + side * 0.08, -0.5]], [0.018, 0.016]);
    for (const y of [-0.12, -0.26, -0.4]) pen.limb(wood, [[-0.06 - 0.2 - y * 0.24, y], [-0.06 + 0.2 + y * 0.24, y]], [0.014, 0.014]);
    const wear = cookOf(kit, { cut: 'trousers' });
    pen.at(-0.06, -0.42, 0.8, (p) => drawPerson(p, wear, posed({ hands: [[0.14, -0.62], [0.27, -0.76]], feet: [[-0.07, 0], [0.07, 0]], face: 0.7, arms: [-1, -1] }), { mood: 'open', hat: kerchief(tint(140, 0.42)), torso: apronOf(kit, wear) }));
    pen.limb(tint(25, 0.36), [[0.02, -0.88], [0.24, -1.1]], [0.014, 0.014]);
    pen.form(withAlpha(look.pale, 0.55), (c) => { c.moveTo(0.22, -1.18); c.quadraticCurveTo(0.28, -0.84, 0.42, -0.86); c.quadraticCurveTo(0.52, -0.9, 0.5, -1.16); });
    drawPancake(pen, batter, 0.38, -0.99, 0.1, 5, 0.4, own[1]);
    for (const [a, b] of [[0.28, 0.33], [0.36, 0.4], [0.44, 0.45]]) pen.line(withAlpha(look.ink, 0.4), 0.01, [a, -1.15], [b, -0.87]);
    pen.stroke(tint(5, 0.5), 0.028, (c) => c.ellipse(0.36, -1.17, 0.145, 0.05, 0, 0, TAU));
  } },
  { wide: 0.76, cook: true, points: () => [[0.02, -1.02]], draw: (pen, kit) => { // Breakfast in the high chair
    const { look, tint, batter, own, wall } = kit;
    const wood = distinct(wall, [tint(30, 0.52), look.pale], 60);
    soft(pen, 0, 0.26);
    for (const side of [-1, 1]) pen.limb(wood, [[side * 0.25, 0], [side * 0.16, -0.46]], [0.02, 0.02]);
    pen.limb(wood, [[-0.21, -0.18], [0.21, -0.18]], [0.014, 0.014]);
    pen.box(wood, -0.17, -0.86, 0.34, 0.44, 0.06);
    const wear = cookOf(kit, { style: 0, beard: 0, specs: false, cloth: 1 });
    pen.blob(wear.top, [[-0.13, -0.62], [0.13, -0.62], [0.16, -0.42], [-0.16, -0.42]]);
    for (const side of [-1, 1]) {
      pen.limb(wear.top, [[side * 0.1, -0.6], [side * 0.22, -0.58], [side * 0.27, -0.7]], [0.036, 0.032, 0.028]);
      pen.ball(wear.skin, side * 0.27, -0.72, 0.034);
    }
    pen.at(0, -0.76, 0.165, (h) => drawHead(h, wear, 0, false, 'laugh', (c) => drape(c, batter, 0.1, -0.72, 0.96, 0.5, own[1])), 0.08, false, 0.1);
    pen.limb(lerpColor(look.pale, look.ink, 0.3), [[0.27, -0.72], [0.32, -0.88]], [0.012, 0.012]);
    pen.ball(lerpColor(look.pale, look.ink, 0.3), 0.33, -0.91, 0.032, 0.044, 0.3);
    pen.ball(wood, 0, -0.44, 0.3, 0.06);
    pen.disc(batter.syrup, -0.12, -0.45, 0.08, 0.022);
    drawTopping(pen, 0, 0.1, -0.47, 0.09);
  } },
  { wide: 0.92, cook: true, points: () => [], draw: (pen, kit) => { // Mixing, with great energy
    const { look, tint, batter, wall, own } = kit;
    soft(pen, 0, 0.18);
    const wear = cookOf(kit, { style: 4, cut: 'coat' });
    const bowl = distinct(wear.top, [tint(212, 0.5), tint(5, 0.5), look.pale], 90);
    drawPerson(pen, wear, posed({ hands: [[-0.12, -0.55], [0.13, -0.72]], face: 0.2, arms: [1, 1], nod: 0.1 }), { mood: 'closed', hat: paperHat(tint(5, 0.5)), lap: (p) => {
      p.form(bowl, (c) => { c.moveTo(-0.2, -0.62); c.quadraticCurveTo(-0.16, -0.4, 0, -0.4); c.quadraticCurveTo(0.16, -0.4, 0.2, -0.62); c.closePath(); });
      p.ball(batter.edge, 0, -0.62, 0.2, 0.05);
      for (const dy of [-0.55]) p.curve(look.pale, 0.022, [[-0.16, dy], [0, dy + 0.035], [0.16, dy]]);
      p.limb(lerpColor(look.pale, look.ink, 0.4), [[0.05, -0.63], [0.13, -0.8]], [0.014, 0.014]);
    } });
    for (const [x, y, r] of [[-0.24, -0.72, 0.034], [-0.31, -0.86, 0.022], [0.26, -0.68, 0.03], [0.33, -0.84, 0.02], [-0.16, -0.7, 0.02], [0.36, -0.58, 0.018]]) pen.ball(distinct(wall, [batter.edge, batter.brown], 40), x, y, r);
    if (own[3] < 0.5) for (const x of [-0.36, -0.28]) pen.ball(look.pale, x, -0.03, 0.036, 0.045);
  } },
  { wide: 0.94, cook: true, points: () => [[-0.33, -0.6], [0.34, -0.84]], draw: (pen, kit) => { // The kitchen robot
    const { look, tint, batter, wall, own } = kit;
    const metal = distinct(wall, [pick([tint(200, 0.66), tint(140, 0.6), look.pale], own[4]), look.pale], 60);
    const joint = lerpColor(look.ink, look.pale, 0.4);
    soft(pen, 0, 0.24);
    for (const side of [-1, 1]) {
      pen.limb(joint, [[side * 0.09, -0.3], [side * 0.09, -0.04]], [0.03, 0.03]);
      pen.box(metal, side * 0.09 - 0.07, -0.07, 0.14, 0.07, [0.03, 0.03, 0, 0]);
      const hand: Dot = side < 0 ? [-0.18, -0.6] : [0.18, -0.83];
      pen.limb(joint, [[side * 0.16, -0.62], [side * 0.27, side < 0 ? -0.46 : -0.62], hand], [0.024, 0.024, 0.024]);
      for (const t of [0.3, 0.6]) pen.ball(metal, ...between([side * 0.27, side < 0 ? -0.46 : -0.62], hand, t), 0.032);
    }
    pen.box(metal, -0.18, -0.7, 0.36, 0.42, 0.05);
    pen.box(lerpColor(look.pale, look.ink, 0.12), -0.11, -0.6, 0.22, 0.14, 0.02, 0.012);
    for (const [k, x] of [-0.06, 0, 0.06].entries()) pen.ball([tint(5, 0.52), tint(45, 0.74), tint(140, 0.5)][k], x, -0.38, 0.022, 0.022, 0, 0.01);
    pen.poly(look.ink, [[-0.05, -0.51], [0.0, -0.57], [0.05, -0.51]], 0);
    pen.box(joint, -0.04, -0.75, 0.08, 0.06);
    pen.box(metal, -0.15, -0.96, 0.3, 0.22, 0.05);
    for (const side of [-1, 1]) {
      pen.ball(look.pale, side * 0.07, -0.87, 0.045, 0.045, 0, 0.012);
      pen.disc(look.ink, side * 0.07 + 0.01, -0.875, 0.018);
    }
    pen.line(look.ink, 0.014, [-0.05, -0.79], [0.05, -0.79]);
    pen.at(0, -0.88, 0.12, toque(0.4));
    pen.at(-0.18, -0.6, 0.85, (p) => drawPan(p, batter, 0.14, true, own[1]), 0, true);
    pen.at(0.18, -0.83, 0.85, (p) => drawPan(p, batter, 0.14));
  } },
  { wide: 0.96, cook: true, points: () => [[-0.32, -0.55]], draw: (pen, kit) => { // Reads the recipe and catches behind the back
    const { look, tint, batter } = kit;
    soft(pen, 0, 0.18);
    const wear = cookOf(kit, { specs: true, cut: 'trousers', wide: 1.3 });
    drawPerson(pen, wear, posed({ hands: [[-0.2, -0.53], [0.24, -0.66]], face: 0.75, arms: [-1, -1], nod: 0.12, feet: [[-0.09, 0], [0.07, 0]] }), { mood: 'calm', hat: toque(0.6), torso: apronOf(kit, wear), held: [(h) => {
      drawPlate(h, -0.13, -0.02, 0.17);
      drawPancake(h, batter, -0.13, -0.05, 0.12, 3, 0, 0.4);
    }, (h) => {
      const cover = distinct(wear.skin, [tint(5, 0.5), tint(212, 0.42)], 90);
      h.poly(cover, [[-0.02, -0.02], [0.05, -0.16], [0.2, -0.13], [0.12, 0.04]]);
      h.poly(look.pale, [[-0.02, -0.02], [0.05, -0.16], [-0.04, -0.21], [-0.12, -0.06]]);
      for (const k of [0, 1, 2]) h.line(cover, 0.01, [-0.075 + k * 0.024, -0.08 - k * 0.035], [-0.02 + k * 0.024, -0.05 - k * 0.035]);
    }] });
  } },
  { wide: 1.12, cook: true, points: (size) => [[0.3, -0.3 - 0.02 * size]], draw: (pen, kit) => { // Tired cook, warm blanket
    const { look, tint, batter, own, size } = kit;
    soft(pen, 0, 0.5);
    const sack = lerpColor(look.pale, tint(35, 0.7), 0.3);
    pen.blob(sack, [[-0.5, 0], [-0.52, -0.22], [-0.4, -0.36], [-0.2, -0.34], [-0.14, -0.14], [-0.16, 0]]);
    pen.blob(sack, [[-0.46, -0.32], [-0.52, -0.42], [-0.38, -0.38], [-0.3, -0.44], [-0.28, -0.32]]);
    pen.ball(tint(140, 0.46), -0.34, -0.17, 0.06, 0.06, 0, 0);
    const wear = cookOf(kit, { cut: 'trousers', specs: false });
    drawPerson(pen, wear, { hip: [0.1, -0.1], neck: [-0.18, -0.26], hands: [[0.04, -0.2], [0.14, -0.2]], feet: [[0.5, 0], [0.54, -0.02]], face: 0.3, arms: [1, 1], legs: [-1, -1] }, { mood: 'closed', hat: toque(0.5) });
    drape(pen, batter, 0.14, -0.16, 0.27 * Math.sqrt(size), 0.16, own[1]);
    for (const k of [0, 1, 2]) pen.ball(look.pale, -0.12 + k * 0.08, -0.56 - k * 0.12, 0.018 + k * 0.012);
  } },
];
/** For kitchens with fewer cooks */
const THINGS: readonly Place['draw'][] = [
  (pen, kit) => {
    drawTable(pen, kit, 0.32, 0.42);
    drawPlate(pen, 0, -0.43, 0.25);
    drawStack(pen, kit.batter, 0, -0.43, 0.17 * kit.size, 5 + Math.floor(kit.own[6] * 5), kit.own[3] - 0.5, Math.floor(kit.own[5] * 5), kit.own[1]);
  },
  (pen, kit) => {
    const { look, tint, own, wall } = kit;
    const wood = distinct(wall, [pick([tint(212, 0.44), tint(140, 0.42), tint(5, 0.5)], own[4]), look.pale], 80);
    soft(pen, 0, 0.34);
    pen.box(wood, -0.33, -0.46, 0.66, 0.46, 0.02);
    for (const x of [-0.29, 0.02]) pen.box(light(look, wood, 0.2), x, -0.4, 0.27, 0.35, 0.02, 0.012);
    for (const x of [-0.05, 0.05]) pen.ball(tint(45, 0.72), x, -0.23, 0.018);
    pen.box(tint(30, 0.6), -0.37, -0.51, 0.74, 0.06, 0.015);
    for (const x of [-0.24, -0.16, -0.2]) pen.ball(look.pale, x, x === -0.2 ? -0.6 : -0.55, 0.04, 0.05);
    pen.blob(lerpColor(look.pale, tint(200, 0.7), 0.3), [[0.04, -0.52], [0.0, -0.68], [0.05, -0.8], [0.19, -0.8], [0.22, -0.68], [0.2, -0.52]]);
    pen.arc(look.ink, 0.02, 0.23, -0.68, 0.06, -1.6, 1.6);
  },
];

// scheme-mode: semantic — golden pancakes before a cool kitchen wall
export const pancakeFlipKitchens: PatternGenerator = {
  name: 'pancake-flip-kitchens',
  displayName: 'Pancake Flip Kitchens',
  description:
    'Pancakes fly in high arcs through the kitchen, from pan to pan and onto a cat, a lamp and a cook. Stacks lean, syrup runs, a bear works at the stove and a grandmother flips six at once without looking.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pancakeSize = getParam(options, paramDefs, 'pancakeSize');
    const flipping = getParam(options, paramDefs, 'flipping');
    const chefs = getParam(options, paramDefs, 'chefs');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.41, 100);
    const [slideY, first, strideRoll, hueRoll, floorRoll] = rolls(forkRand(rand), 5);
    const rowAt = forkPlaces(rand);
    const placeAt = forkPlaces(rand);
    const arcAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tint = (hue: number, level: number) => near(look, hue, level);
    const batter = batterOf(look);

    const down = 1.7;
    const offY = mix(0.62, 0.98, slideY);
    const count = PLACES.length;
    const period = PLACES.reduce((sum, { wide }) => sum + wide, 0);
    const stride = pick([1, 3, 5, 7], strideRoll);
    const hues = [205, 140, 350, 285];
    const flights: (() => void)[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; offY + row * down < halfY + down; row++) {
      const base = offY + row * down;
      const [shift] = rolls(rowAt(row), 1);
      const wall = look.single ? lerpColor(bg, ink, night ? 0 : wrap(row, 2) ? 0.16 : 0.08) : toned(look, nearestHue(look.brights, hues[wrap(row + Math.floor(hueRoll * 4), 4)]), night ? 0.24 : 0.68);
      const top = base - down + 0.16;
      const line = withAlpha(distinct(wall, [pale, ink], 100), night || !look.single ? 0.85 : 0.7);

      // ── Wall with tiles below and plates above
      pen.flat(wall, -halfX - 0.1, top - 0.1, halfX * 2 + 0.2, down);
      const tiles = lerpColor(wall, pale, night ? 0.1 : 0.34);
      pen.flat(tiles, -halfX - 0.1, base - 0.66, halfX * 2 + 0.2, 0.66);
      const grid = 0.165;
      pen.stroke(wall, 0.012, (c) => {
        for (let y = 1; y < 4; y++) { c.moveTo(-halfX - 0.1, base - y * grid); c.lineTo(halfX + 0.1, base - y * grid); }
        for (let i = Math.floor((-halfX - shift) / grid); shift + i * grid < halfX; i++) { c.moveTo(shift + i * grid, base - 0.66); c.lineTo(shift + i * grid, base); }
      });
      const border = lerpColor(wall, ink, night ? 0.4 : 0.24);
      pen.flat(border, -halfX - 0.1, base - 0.7, halfX * 2 + 0.2, 0.05);
      const faint = lerpColor(wall, pale, night ? 0.1 : 0.22);
      const gap = 0.62;
      for (let i = Math.floor((-halfX - shift * gap) / gap) - 1; shift * gap + i * gap < halfX + 0.4; i++) {
        const [size, dy] = rolls(arcAt(i, row, 1), 2);
        const [x, y, r] = [(shift + i) * gap, base - 1.12 + (dy - 0.5) * 0.34, 0.11 + size * 0.1];
        for (const [k, tone] of [[1, faint], [0.8, wall], [0.66, faint], [0.3, wall]] as const) pen.disc(tone, x, y, r * k);
      }
      // ── Floor and the ceiling below it
      const plank = distinct(tiles, [toned(look, nearestHue(look.brights, pick([25, 5, 215], floorRoll)), night ? 0.34 : 0.4), ink], 40);
      pen.flat(plank, -halfX - 0.1, base, halfX * 2 + 0.2, 0.17);
      const check = lerpColor(plank, pale, 0.72);
      for (let i = Math.floor((-halfX - shift) / 0.2); shift + i * 0.2 < halfX; i++) for (const k of [0, 1]) if (wrap(i + k, 2)) pen.facet(check, [shift + i * 0.2 - k * 0.02, base + k * 0.055], [shift + (i + 1) * 0.2 - k * 0.02, base + k * 0.055], [shift + (i + 1) * 0.2 - (k + 1) * 0.02, base + (k + 1) * 0.055], [shift + i * 0.2 - (k + 1) * 0.02, base + (k + 1) * 0.055]);
      pen.flat(deep(look, plank, 0.55), -halfX - 0.1, base + 0.11, halfX * 2 + 0.2, 0.08);

      // ── The places of this kitchen. They repeat after a long row.
      const order = Array.from({ length: count }, (_, i) => (i * stride + Math.floor(first * count) + wrap(row, count) * 7) % count);
      const from = (shift - 0.5) * 1.4 - PLACES[order[0]].wide / 2;
      let previous: { x: number; points: readonly Dot[]; mirror: boolean } | undefined;
      for (let lap = Math.floor((-halfX - from) / period) - 1; from + lap * period < halfX + 2; lap++) {
        let left = from + lap * period;
        for (const [i, kind] of order.entries()) {
          const place = PLACES[kind];
          const x = left + place.wide / 2;
          left += place.wide;
          if (x < -halfX - 2.6 || x > halfX + 2.6) continue;
          const own = rolls(placeAt(lap * count + i, row), 10);
          const kit: Kit = { look, batter, own, rand: placeAt(lap * count + i, row, 1), tint, wall: tiles, size: pancakeSize };
          const works = !place.cook || own[7] < chefs;
          const mirror = kind === 7 ? false : own[0] < 0.5;
          const points = works ? place.points(pancakeSize) : own[9] < 0.6 ? [[0, -1.0] as Dot] : [];
          if (Math.abs(x) < halfX + 1) pen.at(x, base + 0.03, 1, (p) => (works ? place.draw(p, kit) : THINGS[own[9] < 0.6 ? 0 : 1](p, kit)), 0, mirror);
          const here = { x, points, mirror };
          const start = previous;
          previous = here.points.length > 0 ? here : previous;
          if (!start || here.points.length === 0) continue;
          // ── A flight from the place before to this one
          const [busy, lift, seed, spin, amount] = rolls(arcAt(lap * count + i, row), 5);
          if (busy > 0.35 + flipping * 0.75) continue;
          const spot = (at: { x: number; points: readonly Dot[]; mirror: boolean }, last: boolean): Dot => {
            const list = at.points.map(([px, py]): Dot => [at.x + (at.mirror ? -px : px), base + 0.03 + py]).sort((a, b) => a[0] - b[0]);
            return last ? list[list.length - 1] : list[0];
          };
          const [a, b] = [spot(start, true), spot(here, false)];
          const reach = Math.abs(b[0] - a[0]);
          if (reach < 0.25 || reach > 4.4) continue;
          const peak = base - 1.42 - lift * 0.08;
          const height = (a[1] + b[1]) / 2 - peak;
          const way = (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) - 4 * height * t * (1 - t)];
          const many = Math.max(1, Math.round((1.2 + reach * 2.1) * mix(0.35, 1.05, flipping) * mix(0.85, 1.1, amount)));
          flights.push(() => {
            ctx.setLineDash([0.035, 0.04]);
            pen.curve(line, 0.016, Array.from({ length: 15 }, (_, k) => way(0.05 + (k / 14) * 0.9)));
            ctx.setLineDash([]);
            for (let k = 0; k < many; k++) {
              const t = (k + 0.8) / (many + 0.6);
              const [px, py] = way(t);
              const view = [0, 2, 5, 1, 4, 3][wrap(k * 2 + Math.floor(seed * 6) + (k > 2 ? 1 : 0), 6)];
              drawPancake(pen, batter, px, py, 0.166 * pancakeSize * mix(0.92, 1.08, (seed * 7 + k * 0.37) % 1), view, (spin - 0.5) * 5 + k * 1.1, (seed + k * 0.23) % 1);
              // Berries that could not hold on, and one sock
              if (k === 1 && wrap(i + row * 3 + lap, 6) === 0) drawTopping(pen, 3, ...way(Math.min(0.97, t + 0.5 / (many + 0.6))), 0.1);
              else if (k % 3 === 1) for (const d of [0.05, 0.1]) pen.ball(d < 0.07 ? tint(5, 0.5) : tint(215, 0.38), ...way(Math.min(0.97, t + d + 0.1 / Math.max(0.6, reach))), 0.024);
            }
          });
        }
      }
    }
    for (const fly of flights) fly();
    ctx.restore();
  },
};
