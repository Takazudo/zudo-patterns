import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lawnSize', label: 'Lawn Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'drawings', label: 'Drawings (stripes to pictures)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners (few to many)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── A garden is 2 * W wide and 2 * H high about its middle ─────────

const W = 0.86;
const H = 0.56;
/** Width of what a mower cuts in one go */
const CUT = 0.052;
type Trace = (ctx: Ctx) => void;
interface Garden {
  pen: Pen;
  own: readonly number[];
  color: (index: number) => string;
  who: (index: number, change?: Partial<Wear>) => Wear;
  /** Two tones for the picture, two for what is around it, and the grass that nobody has cut */
  near: readonly [string, string];
  far: readonly [string, string];
  rough: string;
  /** 0 to 1 */
  crowd: number;
}

/** Mown round and round, from the edge of a shape to its middle */
function mowInside({ pen: { ctx } }: Garden, tones: readonly [string, string], trace: Trace, rounds: number, cut = CUT) {
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  ctx.fillStyle = tones[rounds % 2];
  ctx.fill();
  ctx.lineJoin = 'round';
  for (let k = rounds; k > 0; k--) {
    ctx.beginPath();
    trace(ctx);
    ctx.lineWidth = k * cut * 2;
    ctx.strokeStyle = tones[(k - 1) % 2];
    ctx.stroke();
  }
  ctx.restore();
}
/** Mown round a shape, further and further away from it */
function mowAround({ pen: { ctx }, far }: Garden, trace: Trace, rounds = 15) {
  ctx.fillStyle = far[rounds % 2];
  ctx.fillRect(-W, -H, W * 2, H * 2);
  ctx.lineJoin = 'round';
  for (let k = rounds; k > 0; k--) {
    ctx.beginPath();
    trace(ctx);
    ctx.lineWidth = k * CUT * 2;
    ctx.strokeStyle = far[(k - 1) % 2];
    ctx.stroke();
  }
}
function mowStripes({ pen: { ctx } }: Garden, tones: readonly [string, string], angle: number, cut = CUT * 1.7) {
  ctx.save();
  ctx.rotate(angle);
  for (let i = -Math.ceil(1.1 / cut); i * cut < 1.1; i++) {
    ctx.fillStyle = tones[wrap(i, 2)];
    ctx.fillRect(i * cut, -1.1, cut + 0.004, 2.2);
  }
  ctx.restore();
}
const closed = (points: readonly Dot[]): Trace => (c) => traceSmooth(c, points);
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const all = (...traces: Trace[]): Trace => (c) => {
  for (const trace of traces) trace(c);
};

// ── Who mows ─────────

const folk = ({ pen }: Garden, wear: Wear, x: number, y: number, pose: Partial<Pose>, extra: Extras = {}, size = 0.44, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, posed(pose), extra), 0, mirror, 0.0095 / size);
const shadeOf = ({ rough, pen }: Garden) => deep(pen.look, rough, 0.3);

/** Pushes to the right */
function pushMower(garden: Garden, index: number, x: number, y: number, mirror = false, extra: Extras = {}) {
  const { pen, color, who } = garden;
  const { look } = pen;
  pen.at(x, y, 1, (p) => {
    p.disc(shadeOf(garden), 0.08, 0.0, 0.26, 0.03);
    const metal = lerpColor(look.ink, look.pale, 0.62);
    p.line(look.night ? look.pale : look.ink, 0.016, [0.07, -0.26], [0.24, -0.06]);
    p.ball(metal, 0.25, -0.052, 0.058);
    for (let i = 0; i < 3; i++) p.line(look.ink, 0.01, polar(0.045, i * 1.05, 0.25, -0.052), polar(-0.045, i * 1.05, 0.25, -0.052));
    p.box(color(index + 1), 0.2, -0.13, 0.13, 0.06, 0.02);
    for (const [dx, dy] of [[0.36, -0.1], [0.4, -0.15], [0.38, -0.05], [0.43, -0.09]]) p.line(garden.near[0], 0.011, [dx, dy], [dx + 0.018, dy - 0.02]);
    folk({ ...garden, pen: p }, who(index, { child: false }), -0.04, 0, { face: 1, hip: [-0.03, -0.46], neck: [0.05, -0.76], hands: [[0.25, -0.6], [0.27, -0.58]], feet: [[-0.2, 0], [0.08, 0]], legs: [-1, -1], arms: [1, 1] }, extra);
  }, 0, mirror);
}
function rideMower(garden: Garden, index: number, x: number, y: number, mirror = false) {
  const { pen, color, who } = garden;
  const { look } = pen;
  const paint = color(index + 2);
  const tyre = look.night ? lerpColor(look.ink, look.pale, 0.3) : look.ink;
  pen.at(x, y, 1, (p) => {
    p.disc(shadeOf(garden), 0.02, 0.005, 0.27, 0.03);
    p.box(lerpColor(look.ink, look.pale, 0.55), -0.12, -0.07, 0.24, 0.05, 0.015);
    folk({ ...garden, pen: p }, who(index, { cut: 'trousers' }), -0.1, -0.02, { face: 1, hip: [0, -0.34], neck: [-0.03, -0.66], hands: [[0.24, -0.5], [0.26, -0.48]], feet: [[0.26, -0.16], [0.3, -0.16]], legs: [-1, -1], arms: [1, 1] }, { mood: 'laugh' });
    p.blob(paint, [[0.04, -0.09], [0.06, -0.2], [0.2, -0.2], [0.27, -0.14], [0.27, -0.07], [0.06, -0.06]]);
    p.disc(near(look, 50, 0.85), 0.25, -0.14, 0.018);
    p.line(look.night ? look.pale : look.ink, 0.013, [0.04, -0.2], [0.0, -0.25]);
    p.box(paint, -0.26, -0.18, 0.18, 0.09, [0.05, 0.02, 0.02, 0.02]);
    for (const [wx, r] of [[-0.16, 0.075], [0.2, 0.052]]) {
      p.ball(tyre, wx, -r, r);
      p.disc(distinct(tyre, [paint, look.pale], 80), wx, -r, r * 0.45);
    }
  }, 0, mirror);
}
function sheep(pen: Pen, wool: string) {
  const { look } = pen;
  const dark = distinct(wool, [lerpColor(look.ink, look.pale, 0.14), look.ink], 90);
  for (const x of [-0.2, 0.16]) pen.limb(dark, [[x, -0.2], [x, 0]], [0.045, 0.04]);
  for (const grow of [pen.rim, 0]) for (const [x, y, r] of [[-0.3, -0.36, 0.17], [-0.12, -0.5, 0.18], [0.12, -0.5, 0.18], [0.28, -0.36, 0.17], [0.1, -0.26, 0.17], [-0.14, -0.26, 0.17], [0, -0.38, 0.2]]) pen.disc(grow ? deep(look, wool, 0.6) : wool, x, y, r + grow);
  for (const [x, y] of [[-0.14, -0.42], [0.1, -0.36]]) pen.arc(deep(look, wool, 0.2), 0.025, x, y, 0.07, 0.4, 3);
  pen.limb(dark, [[0.36, -0.5], [0.24, -0.46]], [0.045, 0.035]);
  pen.blob(dark, [[0.34, -0.56], [0.52, -0.5], [0.56, -0.26], [0.46, -0.16], [0.34, -0.26]]);
  pen.disc(look.pale, 0.45, -0.4, 0.026);
  for (const d of [-0.05, 0, 0.05]) pen.line(near(look, 110, 0.55), 0.022, [0.54, -0.2], [0.64, -0.2 + d]);
}
function robot(garden: Garden) {
  const { pen, color } = garden;
  const { look } = pen;
  const shell = distinct(garden.near[0], [look.pale, color(1), look.ink], 60);
  pen.disc(shadeOf(garden), 0, 0.005, 0.16, 0.022);
  pen.blob(shell, [[-0.15, -0.02], [-0.13, -0.12], [0, -0.17], [0.13, -0.12], [0.16, -0.02]]);
  pen.box(look.ink, -0.02, -0.125, 0.14, 0.06, 0.03);
  for (const x of [0.02, 0.08]) pen.arc(near(look, 190, 0.85), 0.012, x, -0.087, 0.015, Math.PI, 0);
  pen.disc(look.ink, -0.08, -0.02, 0.04);
  pen.disc(look.ink, 0.09, -0.02, 0.03);
  pen.line(shell, 0.012, [-0.06, -0.15], [-0.08, -0.24]);
  heart(pen, near(look, 350, 0.55), -0.08, -0.27, 0.03);
}
const heartShape = (x: number, y: number, r: number): Trace => (c) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
  c.closePath();
};
const heart = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, heartShape(x, y, r));

function dog(pen: Pen, coat: string, collar: string) {
  const { look } = pen;
  for (const x of [-0.3, -0.2, 0.18, 0.28]) pen.limb(coat, [[x, -0.24], [x, -0.02]], [0.05, 0.045]);
  pen.limb(coat, [[-0.32, -0.36], [-0.46, -0.54], [-0.4, -0.66]], [0.045, 0.035, 0.02]);
  pen.blob(coat, [[-0.38, -0.2], [-0.36, -0.42], [0, -0.44], [0.3, -0.46], [0.36, -0.22], [0, -0.16]]);
  pen.blob(coat, [[0.14, -0.46], [0.2, -0.74], [0.42, -0.76], [0.52, -0.62], [0.66, -0.56], [0.62, -0.44], [0.36, -0.4]]);
  pen.blob(deep(look, coat, 0.35), [[0.2, -0.74], [0.08, -0.66], [0.08, -0.46], [0.2, -0.46], [0.28, -0.62]]);
  pen.limb(collar, [[0.16, -0.44], [0.36, -0.36]], [0.03, 0.03]);
  pen.disc(look.ink, 0.65, -0.55, 0.035);
  pen.disc(distinct(coat, [look.ink, look.pale], 80), 0.4, -0.62, 0.028);
}
function hedgehog(pen: Pen) {
  const { look } = pen;
  const spines = look.single ? deep(look, look.brights[0], 0.3) : near(look, 28, 0.3);
  const face = light(look, spines, 0.55);
  pen.blob(face, [[0.1, -0.02], [0.14, -0.24], [0.34, -0.2], [0.52, -0.08], [0.4, 0]]);
  pen.poly(spines, Array.from({ length: 17 }, (_, i): Dot => polar(i % 2 ? 0.27 : 0.36, Math.PI * (1 + i / 16) - 0.1, -0.02, -0.02)));
  pen.disc(look.ink, 0.52, -0.09, 0.035);
  pen.disc(look.ink, 0.3, -0.14, 0.022);
}

const flower = (pen: Pen, color: string, x: number, y: number, r: number) => {
  for (let i = 0; i < 5; i++) pen.disc(color, ...polar(r * 0.7, i * 1.257 - 0.3, x, y), r * 0.55);
  pen.disc(distinct(color, [near(pen.look, 48, 0.8), pen.look.pale], 60), x, y, r * 0.42);
};
function tuft(pen: Pen, color: string, x: number, y: number, size: number) {
  for (const [lean, long] of [[-0.6, 0.8], [-0.2, 1.1], [0.2, 1], [0.6, 0.75]]) pen.limb(color, [[x + lean * size * 0.25, y], [x + lean * size * 0.35, y - size * long * 0.6], [x + lean * size * 0.8, y - size * long]], [size * 0.09, size * 0.07, size * 0.015], 0);
}

// ── Pictures. `lawn` is cut to the size of the garden, `life` comes on top. ─────────

interface Drawing {
  lawn: (garden: Garden) => void;
  life: (garden: Garden) => void;
}
const WHALE = closed([[-0.6, 0.06], [-0.52, -0.2], [-0.26, -0.33], [0.04, -0.27], [0.26, -0.06], [0.42, 0.02], [0.47, -0.12], [0.38, -0.29], [0.55, -0.25], [0.63, -0.32], [0.7, -0.16], [0.61, 0.06], [0.44, 0.23], [0.1, 0.33], [-0.32, 0.31]]);
const HEAD = closed([[-0.3, -0.1], [-0.24, -0.38], [0, -0.46], [0.24, -0.38], [0.3, -0.1], [0.26, 0.22], [0, 0.42], [-0.26, 0.22]]);
const CAT: Trace = (c) => {
  c.moveTo(-0.38, -0.44);
  c.lineTo(-0.16, -0.27);
  c.quadraticCurveTo(0, -0.31, 0.16, -0.27);
  c.lineTo(0.38, -0.44);
  c.bezierCurveTo(0.5, 0.08, 0.38, 0.42, 0, 0.42);
  c.bezierCurveTo(-0.38, 0.42, -0.5, 0.08, -0.38, -0.44);
  c.closePath();
};
const SNAIL = closed([[-0.62, 0.36], [-0.3, 0.22], [0.2, 0.24], [0.4, 0.02], [0.44, -0.24], [0.56, -0.3], [0.62, -0.16], [0.6, 0.12], [0.44, 0.36], [0, 0.42]]);
const FOOT = all(closed([[-0.58, 0], [-0.48, -0.17], [-0.2, -0.13], [0.06, -0.25], [0.26, -0.3], [0.36, -0.1], [0.32, 0.12], [0.16, 0.23], [-0.04, 0.12], [-0.22, 0.12], [-0.48, 0.17]]), oval(0.47, -0.23, 0.12, 0.105), oval(0.52, -0.03, 0.085, 0.07), oval(0.49, 0.11, 0.075, 0.06), oval(0.42, 0.225, 0.066, 0.052), oval(0.31, 0.31, 0.056, 0.045));
const SUN: Trace = (c) => {
  for (let i = 0; i <= 80; i++) {
    const [x, y] = polar(0.36 + Math.cos((i / 80) * TAU * 9) * 0.085, (i / 80) * TAU);
    if (i) c.lineTo(x * 1.12, y);
    else c.moveTo(x * 1.12, y);
  }
  c.closePath();
};
const DUCK = closed([[-0.56, -0.04], [-0.44, 0.02], [-0.2, -0.06], [0.04, -0.04], [0.1, -0.2], [0.14, -0.38], [0.32, -0.42], [0.42, -0.28], [0.62, -0.22], [0.6, -0.14], [0.4, -0.14], [0.38, 0.0], [0.42, 0.16], [0.28, 0.34], [-0.12, 0.38], [-0.44, 0.24]]);

const PICTURES: readonly Drawing[] = [
  {
    lawn: (g) => {
      mowAround(g, WHALE);
      mowInside(g, g.near, WHALE, 7);
      const eye = g.pen;
      eye.disc(g.rough, -0.38, -0.05, 0.035, 0.045);
      eye.curve(g.rough, 0.028, [[-0.57, 0.08], [-0.42, 0.14], [-0.26, 0.11]]);
      for (const side of [-1, 1]) eye.curve(g.near[0], CUT, [[-0.28, -0.36], [-0.28 + side * 0.04, -0.46], [-0.28 + side * 0.15, -0.5]]);
    },
    life: (g) => rideMower(g, 0, 0.36, 0.42),
  },
  // The neighbour has seen it
  {
    lawn: (g) => {
      const { pen, rough, near: inner, far } = g;
      mowAround(g, all(HEAD, oval(-0.33, 0, 0.07, 0.1), oval(0.33, 0, 0.07, 0.1)));
      for (const side of [-1, 1]) mowInside(g, inner, oval(side * 0.33, 0, 0.07, 0.1), 2);
      mowInside(g, inner, HEAD, 6);
      mowInside(g, [far[1], rough], closed([[-0.32, -0.08], [-0.3, -0.38], [0, -0.52], [0.3, -0.38], [0.32, -0.08], [0.2, -0.24], [-0.06, -0.3], [-0.24, -0.2]]), 3);
      for (const side of [-1, 1]) {
        pen.stroke(rough, 0.03, (c) => c.arc(side * 0.13, -0.05, 0.085, 0, TAU));
        pen.disc(rough, side * 0.13, -0.045, 0.028);
        mowInside(g, [far[1], rough], closed([[0, 0.15], [side * 0.12, 0.11], [side * 0.26, 0.05], [side * 0.22, 0.19], [side * 0.08, 0.23]]), 2);
      }
      pen.curve(rough, 0.028, [[-0.02, -0.02], [0.05, 0.07], [-0.02, 0.09]]);
    },
    life: (g) => {
      const { pen: { look } } = g;
      const wear = g.who(0, { style: 0, beard: 1, specs: true, child: false, cut: 'trousers', hair: distinct(g.who(0).skin, [look.hairs[0], ...look.hairs], 60) });
      folk(g, wear, -0.62, 0.28, { face: 1, hands: [[-0.16, -0.6], [0.15, -0.62]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, 1] }, { mood: 'open' });
      pushMower(g, 1, 0.5, 0.44, true, { mood: 'laugh' });
    },
  },
  {
    lawn: (g) => {
      const { pen, rough, near: inner } = g;
      mowAround(g, CAT);
      mowInside(g, inner, CAT, 8);
      for (const side of [-1, 1]) {
        mowInside(g, [rough, g.far[0]], oval(side * 0.17, -0.02, 0.085, 0.065), 1, 0.035);
        for (const d of [-0.05, 0.05]) pen.curve(rough, 0.024, [[side * 0.2, 0.16 + d * 0.4], [side * 0.36, 0.14 + d], [side * 0.54, 0.16 + d * 2]]);
        pen.curve(rough, 0.028, [[0, 0.15], [side * 0.05, 0.22], [side * 0.13, 0.2]]);
      }
      pen.facet(rough, [-0.05, 0.1], [0.05, 0.1], [0, 0.16]);
    },
    life: (g) => {
      pushMower(g, 0, -0.58, 0.44);
      if (g.crowd > 0.5) g.pen.at(0.62, 0.42, 0.24, (p) => sittingCat(p, distinct(g.far[0], [g.color(2), p.look.ink, p.look.pale], 90)), 0, true, 0.04);
    },
  },
  // Round and round, and now nobody can get out
  {
    lawn: (g) => {
      const { pen, rough, near: inner } = g;
      const { ctx } = pen;
      ctx.fillStyle = rough;
      ctx.fillRect(-W, -H, W * 2, H * 2);
      const line: Dot[] = Array.from({ length: 66 }, (_, i) => {
        const a = i * 0.36;
        return [Math.cos(a) * a * 0.0325, Math.sin(a) * a * 0.0212];
      });
      pen.curve(inner[1], 0.098, line);
      pen.curve(inner[0], 0.046, line);
      for (let i = 0; i < 14; i++) tuft(pen, deep(pen.look, rough, 0.18), ((i * 0.755) % 1) * 1.6 - 0.8, ((i * 0.57) % 1) * 1.06 - 0.46, 0.07);
    },
    life: (g) => {
      pushMower(g, 0, -0.02, 0.06, false, { mood: 'open' });
      if (g.crowd > 0.6) folk(g, g.who(1), 0.66, 0.2, { face: -1, hands: [[-0.18, -0.96], [0.12, -0.52]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, -1] }, { mood: 'laugh' });
    },
  },
  // The dog has wished for this
  {
    lawn: (g) => {
      const { pen, rough, near: inner } = g;
      mowInside(g, inner, (c) => c.rect(-W, -H, W * 2, H * 2), 10, 0.1);
      const wall = (points: readonly Dot[]) => {
        pen.line(rough, 0.052, ...points);
        pen.line(lerpColor(rough, inner[1], 0.25), 0.018, ...points.map(([x, y]): Dot => [x, y - 0.012]));
      };
      wall([[-0.42, 0.42], [-0.7, 0.42], [-0.7, -0.42], [0.7, -0.42], [0.7, 0.42], [-0.22, 0.42]]);
      wall([[-0.52, 0.42], [-0.52, -0.24], [-0.2, -0.24]]);
      wall([[-0.02, -0.42], [-0.02, -0.24], [0.52, -0.24], [0.52, 0.06]]);
      wall([[-0.34, 0.24], [-0.34, -0.06], [0.34, -0.06], [0.34, 0.24], [0.52, 0.24]]);
      wall([[-0.16, 0.42], [-0.16, 0.12]]);
      wall([[0.02, 0.24], [0.2, 0.24], [0.2, 0.1]]);
    },
    life: (g) => {
      const { pen } = g;
      const coat = distinct(g.near[0], [pen.look.single ? pen.look.brights[1] : near(pen.look, 28, 0.42), pen.look.ink, pen.look.pale], 80);
      pen.at(-0.27, 0.41, 0.23, (p) => dog(p, coat, g.color(1)), 0, false, 0.04);
      const bone = distinct(g.near[0], [pen.look.pale, pen.look.ink], 50);
      for (const grow of [0.01, 0]) for (const side of [-1, 1]) {
        const tone = grow ? deep(pen.look, bone, 0.6) : bone;
        pen.flat(tone, 0.06 - grow, 0.06 - grow, 0.1 + grow * 2, 0.026 + grow * 2);
        for (const y of [0.06, 0.088]) pen.disc(tone, 0.11 + side * 0.056, y, 0.019 + grow);
      }
      if (g.crowd > 0.35) folk(g, g.who(0), 0.44, 0.4, { face: -1, hands: [[-0.2, -0.86], [0.16, -0.5]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, -1] }, { mood: 'laugh' });
    },
  },
  // It loves the hose
  {
    lawn: (g) => {
      const shape = heartShape(0.05, 0.03, 0.34);
      mowAround(g, shape);
      mowInside(g, g.near, shape, 8);
    },
    life: (g) => {
      const { pen, color } = g;
      const { look } = pen;
      const rubber = distinct(g.near[0], [color(1), color(2), look.ink], 100);
      pen.curve(deep(look, rubber, 0.6), 0.046, [[0.86, 0.3], [0.66, 0.38], [0.5, 0.26], [0.36, 0.12]]);
      pen.curve(rubber, 0.03, [[0.86, 0.3], [0.66, 0.38], [0.5, 0.26], [0.36, 0.12]]);
      for (let i = 0; i < 4; i++) for (const [tone, wide] of [[deep(look, rubber, 0.6), 0.046], [rubber, 0.03]] as const) pen.stroke(tone, wide, (c) => c.ellipse(0.22, 0.13 - i * 0.034, 0.16 - i * 0.012, 0.07, 0, 0, TAU));
      pen.limb(near(look, 45, 0.6), [[0.2, 0.0], [0.13, -0.1], [0.04, -0.12]], [0.022, 0.02, 0.028]);
      pen.at(-0.16, 0.14, 1.15, (p) => robot({ ...g, pen: p }));
      for (const [x, y, r] of [[-0.02, -0.2, 0.035], [0.08, -0.3, 0.024], [-0.1, -0.32, 0.02]]) heart(pen, near(look, 350, 0.55), x, y, r);
      if (g.crowd > 0.55) folk(g, g.who(0), -0.66, 0.4, { face: 1, hands: [[0.08, -0.74], [0.13, -0.6]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1] }, { mood: 'open' });
    },
  },
  {
    lawn: (g) => {
      const { pen, near: inner, rough } = g;
      mowAround(g, all(SNAIL, oval(-0.12, -0.04, 0.33, 0.33)));
      mowInside(g, inner, SNAIL, 4);
      mowInside(g, inner, oval(-0.12, -0.04, 0.33, 0.33), 7);
      pen.curve(rough, 0.034, Array.from({ length: 22 }, (_, i): Dot => polar(0.31 - i * 0.0135, i * 0.62 + 1.1, -0.12, -0.04)));
      for (const x of [0.47, 0.62]) {
        pen.line(inner[0], CUT * 0.7, [0.54, -0.24], [x, -0.42]);
        pen.disc(inner[0], x, -0.43, 0.036);
      }
      pen.disc(rough, 0.55, -0.18, 0.024);
    },
    life: (g) => {
      pushMower(g, 0, -0.5, 0.48);
      if (g.crowd > 0.45) folk(g, g.who(2, { child: true, beard: 0 }), 0.68, 0.38, { face: -1, hands: [[-0.2, -0.98], [0.2, -0.94]], feet: [[-0.1, -0.06], [0.12, -0.02]], arms: [-1, 1], legs: [1, 1] }, { mood: 'laugh' }, 0.34);
    },
  },
  {
    lawn: (g) => {
      const { pen, rough, near: inner } = g;
      mowAround(g, SUN);
      mowInside(g, inner, SUN, 7);
      for (const side of [-1, 1]) pen.arc(rough, 0.028, side * 0.13, -0.04, 0.045, Math.PI * 1.1, Math.PI * 1.9);
      pen.arc(rough, 0.03, 0, 0.02, 0.15, 0.4, Math.PI - 0.4);
    },
    life: (g) => {
      rideMower(g, 0, -0.52, 0.42, true);
      if (g.crowd > 0.5) folk(g, g.who(3), 0.62, 0.1, { face: 0, hands: [[-0.27, -0.94], [0.27, -0.94]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1] }, { mood: 'laugh' });
    },
  },
  {
    lawn: (g) => {
      mowAround(g, FOOT);
      mowInside(g, g.near, FOOT, 5);
    },
    life: (g) => {
      pushMower(g, 0, 0.56, 0.48, true);
      if (g.crowd > 0.4) folk(g, g.who(1), -0.66, 0.44, { face: 1, hands: [[-0.1, -1.0], [0.1, -1.0]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, 1], neck: [-0.03, -0.78] }, { mood: 'open' });
    },
  },
  {
    lawn: (g) => {
      mowAround(g, DUCK);
      mowInside(g, g.near, DUCK, 6);
      g.pen.disc(g.rough, 0.27, -0.28, 0.028);
      g.pen.curve(g.rough, 0.03, [[-0.3, 0.08], [-0.12, 0.2], [0.12, 0.14], [0.16, 0]]);
    },
    life: (g) => {
      const { pen, color } = g;
      rideMower(g, 0, -0.42, 0.5);
      if (g.crowd > 0.3) for (const [i, x] of [0.42, 0.55, 0.67].entries()) pen.at(x, 0.48, 0.1 + (i === 0 ? 0.03 : 0), (p) => {
        const coat = distinct(g.far[0], [p.look.pale, color(1)], 60);
        p.blob(coat, [[0.7, -0.5], [0.4, -0.3], [-0.1, -0.5], [-0.2, -1.1], [-0.6, -1.1], [-0.6, -0.6], [-0.5, -0.1], [0, 0], [0.5, -0.1]]);
        p.facet(near(p.look, 38, 0.6), [-0.6, -0.95], [-0.95, -0.8], [-0.6, -0.7]);
        p.disc(p.look.ink, -0.42, -0.9, 0.08);
      }, 0, true, 0.12);
    },
  },
];

function sittingCat(pen: Pen, coat: string) {
  const { look } = pen;
  const mark = distinct(coat, [look.ink, look.pale], 85);
  pen.limb(coat, [[0.24, -0.08], [0.46, -0.04], [0.5, -0.26]], [0.055, 0.045, 0.03]);
  pen.blob(coat, [[-0.24, 0], [-0.24, -0.34], [-0.06, -0.6], [0.16, -0.5], [0.3, -0.2], [0.28, 0]]);
  pen.form(coat, (c) => {
    c.moveTo(-0.36, -1.08);
    c.lineTo(-0.18, -0.92);
    c.lineTo(0.06, -0.92);
    c.lineTo(0.24, -1.08);
    c.quadraticCurveTo(0.34, -0.48, -0.06, -0.48);
    c.quadraticCurveTo(-0.46, -0.48, -0.36, -1.08);
  });
  for (const x of [-0.19, 0.07]) pen.arc(mark, 0.035, x, -0.75, 0.055, 0.15, Math.PI - 0.15);
}

/** Lawns without a picture */
const PLAIN: readonly Drawing[] = [
  { lawn: (g) => mowStripes(g, [g.near[0], g.far[0]], (g.own[4] - 0.5) * 1.1), life: (g) => pushMower(g, 0, -0.1, 0.34) },
  // It works without being asked, and it does not work straight
  {
    lawn: (g) => {
      const { pen, rough, near: inner } = g;
      pen.flat(rough, -W, -H, W * 2, H * 2);
      const way: Dot[] = [[-0.9, 0.34], [-0.62, 0.38], [-0.46, 0.1], [-0.66, -0.2], [-0.4, -0.38], [-0.12, -0.2], [-0.2, 0.18], [0.06, 0.36], [0.26, 0.14], [0.16, -0.2], [0.4, -0.36], [0.62, -0.16], [0.46, 0.14]];
      pen.curve(inner[1], 0.21, way);
      pen.curve(inner[0], 0.1, way);
      for (let i = 0; i < 16; i++) {
        const [x, y] = [((i * 0.755) % 1) * 1.6 - 0.8, ((i * 0.57 + 0.2) % 1) * 1.0 - 0.42];
        if (way.every(([wx, wy]) => Math.hypot(wx - x, wy - y) > 0.17)) tuft(pen, deep(pen.look, rough, 0.2), x, y, 0.1);
      }
    },
    life: (g) => {
      const wool = distinct(g.near[0], [g.pen.look.pale, g.pen.look.ink], 50);
      g.pen.at(0.4, 0.26, 0.52, (p) => sheep(p, wool), 0, false, 0.02);
      if (g.crowd > 0.3) folk(g, g.who(0, { cut: 'trousers' }), -0.34, 0.44, { face: 1, hip: [0, -0.07], neck: [-0.08, -0.38], hands: [[-0.2, -0.06], [0.1, -0.3]], feet: [[0.24, 0], [0.3, -0.03]], legs: [-1, -1], arms: [-1, 1] }, { mood: 'closed' });
    },
  },
  // Round the edge and in, square by square
  { lawn: (g) => mowInside(g, [g.near[0], g.far[0]], (c) => c.roundRect(-W, -H, W * 2, H * 2, 0.1), 7, 0.084), life: (g) => rideMower(g, 0, 0.1, 0.16) },
  // Left as it is, on purpose
  {
    lawn: ({ pen, rough, color, far }) => {
      pen.flat(rough, -W, -H, W * 2, H * 2);
      for (let i = 0; i < 74; i++) {
        const [x, y] = [((i * 0.618) % 1) * 1.72 - 0.86, (i / 74) * 1.12 - 0.5];
        tuft(pen, i % 3 ? deep(pen.look, rough, 0.22) : far[1], x, y, 0.13 + ((i * 0.27) % 1) * 0.07);
        if (i % 2 === 0) {
          pen.line(far[1], 0.011, [x + 0.05, y], [x + 0.06, y - 0.17]);
          flower(pen, distinct(rough, [color(i >> 1), pen.look.pale], 80), x + 0.06, y - 0.18, 0.028 + (i % 4) * 0.004);
        }
      }
    },
    life: (g) => {
      const { pen, color } = g;
      folk(g, g.who(0, { child: false, cut: 'trousers' }), -0.2, 0.26, { face: 1, hip: [0, -0.07], neck: [-0.12, -0.37], hands: [[0.08, -0.34], [0.12, -0.34]], feet: [[0.26, 0], [0.32, 0]], legs: [-1, -1], arms: [1, 1] }, { mood: 'smile', held: [null, (p) => p.poly(color(2), [[-0.09, -0.12], [0.02, -0.08], [0.13, -0.14], [0.13, 0.06], [0.02, 0.1], [-0.09, 0.06]])] });
      for (let i = 0; i < 6; i++) tuft(pen, g.far[1], -0.36 + i * 0.09, 0.31, 0.11);
      pen.at(0.46, 0.4, 0.26, (p) => hedgehog(p), 0, false, 0.035);
      for (const [x, y, s] of [[0.3, -0.24, 0.06], [-0.5, -0.12, 0.05], [0.6, 0.02, 0.045]]) {
        const wing = distinct(g.rough, [color(3), color(1), pen.look.pale], 90);
        for (const side of [-1, 1]) {
          pen.ball(wing, x + side * s * 0.6, y - s * 0.35, s * 0.6, s * 0.48, side * -0.5, 0.009);
          pen.ball(wing, x + side * s * 0.45, y + s * 0.35, s * 0.4, s * 0.36, 0, 0.009);
        }
        pen.limb(pen.look.ink, [[x, y - s * 0.5], [x, y + s * 0.5]], [s * 0.1, s * 0.08], 0);
      }
    },
  },
  // To be continued
  {
    lawn: (g) => {
      const { pen, rough, near: inner, far } = g;
      pen.flat(rough, -W, -H, W * 2, H * 2);
      for (let i = 0; i < 8; i++) pen.flat(i % 2 ? inner[0] : far[0], -W + i * 0.13, -H, 0.132, i === 7 ? 0.72 : H * 2);
      for (let i = 0; i < 16; i++) tuft(pen, deep(pen.look, rough, 0.2), 0.32 + ((i * 0.618) % 1) * 0.54, -0.42 + (i / 16) * 0.98, 0.12);
    },
    life: (g) => {
      const { pen, color, who } = g;
      const { look } = pen;
      const cloth = color(2);
      const wood = near(look, 35, 0.5);
      const [x, y] = [-0.34, 0.34];
      for (const [a, b] of [[[-0.2, 0], [0.16, -0.24]], [[0.16, 0], [-0.24, -0.34]]] as const) pen.line(wood, 0.02, [x + a[0], y + a[1]], [x + b[0], y + b[1]]);
      pen.limb(cloth, [[x - 0.24, y - 0.33], [x - 0.08, y - 0.11], [x + 0.18, y - 0.16]], [0.022, 0.024, 0.022]);
      folk(g, who(0, { child: false, cut: 'trousers' }), x - 0.02, y - 0.06, { face: 1, hip: [0, -0.16], neck: [-0.24, -0.4], hands: [[-0.1, -0.22], [0.0, -0.2]], feet: [[0.42, 0.04], [0.46, 0.08]], legs: [-1, -1], arms: [1, 1] }, { mood: 'closed', hat: (h) => {
        h.ball(near(look, 45, 0.72), 0.2, -0.5, 1.2, 0.34, 0.3);
        h.blob(near(look, 45, 0.72), [[-0.5, -0.7], [-0.36, -1.3], [0.4, -1.3], [0.7, -0.4]]);
      } });
      // Somebody has moved into the mower
      const metal = lerpColor(look.ink, look.pale, 0.62);
      pen.line(look.night ? look.pale : look.ink, 0.016, [0.02, 0.0], [0.16, 0.2]);
      pen.ball(metal, 0.17, 0.2, 0.06);
      pen.box(color(1), 0.1, 0.1, 0.15, 0.07, 0.02);
      pen.limb(wood, [[0.1, 0.09], [0.24, 0.09]], [0.022, 0.022]);
      pen.ball(color(3), 0.17, 0.05, 0.045, 0.04);
      pen.ball(color(3), 0.21, 0.01, 0.03, 0.03);
      pen.facet(near(look, 38, 0.6), [0.235, 0], [0.27, 0.012], [0.235, 0.024]);
    },
  },
  // Chequered, for a very large game
  {
    lawn: (g) => {
      const { pen, near: inner, far } = g;
      const size = 0.193;
      for (let i = 0; i < 9; i++) for (let k = 0; k < 6; k++) pen.flat((i + k) % 2 ? inner[0] : far[0], -W + i * size, -H + k * 0.19, size + 0.004, 0.194);
      for (let i = 0; i < 9; i++) for (let k = 0; k < 6; k++) pen.flat((i + k) % 2 ? inner[1] : far[1], -W + i * size, -H + k * 0.19, size * 0.5, 0.194);
    },
    life: (g) => {
      pushMower(g, 0, 0.28, 0.4, true);
      if (g.crowd > 0.35) folk(g, g.who(1, { child: false }), -0.44, 0.2, { face: 1, hands: [[0.08, -0.72], [0.13, -0.62]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1] }, { mood: 'calm' });
    },
  },
];

// ── What stands along the fence, about 0.3 wide, foot at y = 0 ─────────

const THINGS: readonly ((garden: Garden) => void)[] = [
  // Shed
  ({ pen, color }) => {
    const { look } = pen;
    const wall = color(0);
    pen.box(wall, -0.17, -0.27, 0.34, 0.27);
    for (let i = 1; i < 6; i++) pen.line(deep(look, wall, 0.25), 0.009, [-0.17 + i * 0.057, -0.27], [-0.17 + i * 0.057, 0]);
    pen.box(deep(look, wall, 0.5), -0.05, -0.2, 0.11, 0.2);
    pen.disc(look.pale, 0.035, -0.1, 0.01);
    pen.poly(color(2), [[-0.22, -0.25], [0, -0.4], [0.22, -0.25]]);
  },
  // Washing
  ({ pen, color }) => {
    const { look } = pen;
    for (const x of [-0.24, 0.24]) pen.limb(near(look, 32, 0.5), [[x, 0], [x, -0.34]], [0.011, 0.011]);
    pen.curve(look.night ? look.pale : look.ink, 0.009, [[-0.24, -0.33], [0, -0.3], [0.24, -0.33]]);
    pen.box(color(1), -0.19, -0.31, 0.1, 0.15, 0.01);
    pen.poly(color(3), [[-0.05, -0.3], [0.07, -0.3], [0.08, -0.13], [0.02, -0.13], [0.01, -0.22], [0, -0.13], [-0.06, -0.13]]);
    pen.box(look.pale, 0.11, -0.31, 0.08, 0.1, 0.01);
  },
  // Round tree
  ({ pen }) => {
    const { look } = pen;
    pen.limb(near(look, 28, 0.36), [[0, 0], [0, -0.2]], [0.026, 0.02]);
    const green = near(look, 135, look.night ? 0.42 : 0.36);
    pen.ball(green, 0, -0.32, 0.17, 0.16);
    pen.disc(light(look, green, 0.16), -0.04, -0.36, 0.1, 0.085);
    for (const [x, y] of [[-0.06, -0.27], [0.07, -0.36], [0.03, -0.24], [-0.09, -0.38]]) pen.disc(near(look, 5, 0.52), x, y, 0.018);
  },
  // Bed of flowers
  ({ pen, color }) => {
    const { look } = pen;
    pen.ball(near(look, 28, 0.32), 0, -0.02, 0.24, 0.06);
    for (let i = 0; i < 8; i++) {
      const [x, y] = [-0.19 + i * 0.054, -0.02 + (i % 2) * 0.025];
      pen.line(near(look, 125, 0.45), 0.013, [x, y], [x, y - 0.1 - (i % 3) * 0.03]);
      flower(pen, color(i % 3), x, y - 0.11 - (i % 3) * 0.03, 0.028);
    }
  },
  // Paddling pool
  ({ pen, color }) => {
    const { look } = pen;
    pen.ball(color(1), 0, -0.04, 0.2, 0.09);
    pen.disc(near(look, 200, 0.72), 0, -0.055, 0.155, 0.055);
    pen.arc(look.pale, 0.011, -0.04, -0.055, 0.05, 0.3, 2.2);
    pen.ball(near(look, 48, 0.75), 0.06, -0.075, 0.03, 0.024);
    pen.ball(near(look, 48, 0.75), 0.085, -0.1, 0.018);
  },
  // Beans and lettuce
  ({ pen }) => {
    const { look } = pen;
    pen.ball(near(look, 28, 0.32), 0, -0.01, 0.23, 0.055);
    for (const x of [-0.16, -0.08]) {
      pen.line(near(look, 40, 0.6), 0.011, [x, 0], [x + 0.02, -0.3]);
      pen.curve(near(look, 125, 0.45), 0.018, [[x, 0], [x + 0.035, -0.07], [x - 0.02, -0.14], [x + 0.04, -0.21], [x + 0.01, -0.28]]);
    }
    for (const x of [0.03, 0.13]) for (const [dx, dy] of [[-0.03, 0], [0.03, 0], [0, -0.02]]) pen.ball(near(look, 100, 0.64), x + dx, -0.035 + dy, 0.034, 0.03, 0, 0.009);
  },
  // Gnome
  ({ pen, color }) => {
    const { look } = pen;
    const skin = look.skins[0];
    pen.blob(color(1), [[-0.07, 0], [-0.07, -0.1], [0, -0.15], [0.07, -0.1], [0.07, 0]]);
    pen.ball(skin, 0, -0.17, 0.045);
    pen.blob(look.pale, [[-0.045, -0.165], [0.045, -0.165], [0.03, -0.1], [0, -0.07], [-0.03, -0.1]], 0.009);
    pen.poly(near(look, 2, 0.48), [[-0.055, -0.185], [0.055, -0.185], [0.015, -0.33]]);
    for (const x of [-0.016, 0.016]) pen.disc(look.ink, x, -0.177, 0.007);
  },
];

export const lawnMowerDrawings: PatternGenerator = {
  name: 'lawn-mower-drawings',
  displayName: 'Lawn Mower Drawings',
  description: 'People mow pictures into their lawns: stripes, spirals, a whale, the neighbour with his moustache and a maze for the dog. A sheep does it for free, a robot has fallen in love with the hose, and one garden stays wild on purpose.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, people] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand)];
    const [slideX, slideY, firstPicture, firstPlain, firstColor] = rolls(order, 5);
    const lawnSize = getParam(options, paramDefs, 'lawnSize');
    const drawings = getParam(options, paramDefs, 'drawings');
    const crowd = getParam(options, paramDefs, 'gardeners');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), lawnSize * 0.4, 118);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const green = (tint: string, level: number) => (look.single ? toned(look, brights[0], level) : toned(look, lerpColor(nearestHue(brights, 125), tint, tint === brights[0] ? 0 : 0.26), level));
    const way = lerpColor(bg, look.single ? brights[0] : near(look, 40, night ? 0.3 : 0.85), night ? 0.22 : 0.4);
    ctx.fillStyle = way;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [stepX, stepY] = [W * 2 + 0.17, H * 2 + 0.24];
    const [cols, rows] = [Math.ceil(halfX / stepX) + 2, Math.ceil(halfY / stepY) + 2];
    const hedge = green(nearestHue(brights, 125), night ? 0.3 : 0.27);
    const leaf = light(look, hedge, night ? 0.12 : 0.16);
    const fence = night ? lerpColor(pale, ink, 0.18) : pale;

    for (let row = -rows; row <= rows; row++) {
      const y = (row + slideY - 0.5) * stepY;
      if (y < -halfY - H - 0.3 || y > halfY + H + 0.4) continue;
      const cells = Array.from({ length: cols * 2 + 1 }, (_, i) => i - cols)
        .map((col) => ({ col, x: (col + slideX - 0.5 + (wrap(row, 2) ? 0.5 : 0)) * stepX }))
        .filter(({ x }) => Math.abs(x) < halfX + W + 0.2)
        .map(({ col, x }) => {
          const own = rolls(places(col, row), 12);
          const serial = col + row * 3;
          const picture = own[0] * 0.3 + wrap(serial * 0.618 + firstPlain, 1) * 0.7 < drawings;
          const list = picture ? PICTURES : PLAIN;
          const drawing = list[wrap(col * 7 + row * 4 + Math.floor((picture ? firstPicture : firstPlain) * list.length), list.length)];
          const color = (index: number) => pool[wrap(index + col + row * 2 + Math.floor(firstColor * 7), pool.length)];
          const tint = look.single ? brights[0] : nearestHue(brights, [125, 55, 195, 90][wrap(col * 3 + row, 4)]);
          const levels = night ? [0.6, 0.53, 0.41, 0.35, 0.27] : [0.85, 0.77, 0.6, 0.53, 0.42];
          const [a, b, c, d, e] = levels.map((level) => green(tint, level));
          const pool = brights.filter((shade) => contrastRatio(shade, c) >= 1.3 && contrastRatio(shade, a) >= 1.3);
          if (pool.length < 2) pool.push(night ? pale : ink, lerpColor(ink, pale, night ? 0.85 : 0.15));
          const garden: Garden = {
            pen,
            own,
            color,
            crowd,
            near: [a, b],
            far: [c, d],
            rough: e,
            who: (index, change) => {
              const wear = wearOf(look, people(col * 8 + index, row), c, pool);
              const young = change?.child ?? wear.child;
              return { ...wear, ...(young ? { style: wear.style % 6, hair: distinct(wear.skin, [look.hairs[wrap(index + col, 5)], ...look.hairs], 55) } : {}), ...change };
            },
          };
          return { x, own, drawing, garden };
        });
      for (const { x, own, drawing, garden } of cells) {
        ctx.save();
        ctx.translate(x, y);
        // Along the fence it stays long
        pen.box(garden.rough, -W - 0.045, -H - 0.045, W * 2 + 0.09, H * 2 + 0.09, 0.08, 0);
        ctx.beginPath();
        ctx.roundRect(-W, -H, W * 2, H * 2, 0.06);
        ctx.clip();
        drawing.lawn({ ...garden, pen: new Pen(ctx, look, unit, 0.011) });
        ctx.restore();
        for (let i = 0; i < 26; i++) {
          const t = (i + own[1]) / 26;
          tuft(pen, i % 3 ? garden.rough : garden.far[1], x + (t - 0.5) * 2 * W, y + H + 0.045, 0.045 + ((i * 0.37) % 1) * 0.025);
        }
      }
      // Hedges to the left and right, a fence at the back
      for (const { x } of cells) for (const side of [-1, 1]) {
        const hx = x + side * (stepX / 2);
        for (const [grow, tone] of [[0.012, deep(look, hedge, 0.5)], [0, hedge]] as const) for (let i = 0; i < 11; i++) pen.disc(tone, hx + ((i * 0.618) % 1) * 0.02 - 0.01, y - H - 0.06 + i * 0.121, 0.078 + grow);
        for (let i = 0; i < 11; i++) pen.disc(leaf, hx - 0.02 + ((i * 0.618) % 1) * 0.03, y - H - 0.085 + i * 0.121, 0.035, 0.028);
      }
      const back = y - H - 0.06;
      // Neighbours want to know everything
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX - 1, back - 1, halfX * 2 + 2, 1);
      ctx.clip();
      for (const { x, own, garden } of cells) for (const [k, px] of [[0, -0.28], [1, 0.12]] as const) if (own[9 + k] < crowd * 0.62) folk(garden, garden.who(5 + k), x + px, back + 0.2, { face: k ? -0.6 : 0.6, hands: [[-0.13, -0.5], [0.13, -0.5]] }, { mood: k ? 'laugh' : 'open' });
      ctx.restore();
      for (const dy of [-0.1, -0.035]) pen.flat(deep(look, fence, 0.16), -halfX - 0.1, back + dy, halfX * 2 + 0.2, 0.022);
      const slat = 0.075;
      for (let i = Math.floor((-halfX - 0.1) / slat); i * slat < halfX + 0.1; i++) pen.poly(fence, [[i * slat + 0.012, back + 0.012], [i * slat + 0.012, back - 0.125], [i * slat + 0.036, back - 0.158], [i * slat + 0.06, back - 0.125], [i * slat + 0.06, back + 0.012]], 0.009);
      for (const { x, own, drawing, garden } of cells) {
        const first = Math.floor(own[5] * THINGS.length);
        for (const [k, px] of [[0, -0.66], [1, 0.66], [2, 0.36]] as const) if (k < 2 || own[6] < 0.35) pen.at(x + px, y - H + 0.06 + own[7 + k] * 0.05, 0.92, (p) => THINGS[wrap(first + k * 3, THINGS.length)]({ ...garden, pen: p }));
        pen.at(x, y, 1, (p) => drawing.life({ ...garden, pen: p }));
      }
    }
    ctx.restore();
  },
};
