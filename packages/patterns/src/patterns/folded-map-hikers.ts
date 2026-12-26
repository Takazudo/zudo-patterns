import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'foldSize', label: 'Fold Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'terrain', label: 'Terrain (flat to mountains)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'hikers', label: 'Hikers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'talk';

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
    if (mood === 'closed' || mood === 'talk' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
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
  if (mood === 'open' || mood === 'talk') pen.disc(line, s, y + 0.02, 0.15, 0.17);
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

/** How steep the folds go up and down, as the rise for each step to the side */
const STEEP = 0.46;

interface Camp {
  pen: Pen;
  look: Look;
  colors: readonly string[];
  people: readonly Wear[];
  water: string;
  paper: string;
  print: string;
  /** 1 where the fold is a peak, -1 where it is a crease */
  sign: 1 | -1;
}
type Scene = (camp: Camp) => void;
/** The height of the paper beside the middle of the fold */
const ground = ({ sign }: Camp, x: number) => Math.abs(x) * STEEP * sign;
/** Draws what is printed, so that it bends over the fold */
function onPaper({ pen, sign }: Camp, draw: (pen: Pen) => void) {
  for (const side of [-1, 1]) pen.clip((c) => c.rect(side < 0 ? -9 : 0, -9, 9, 18), () => {
    pen.ctx.transform(1, side * STEEP * sign, 0, 1, 0, 0);
    draw(pen);
  });
}

const SIT: Pose = { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.18, -0.22], [0.2, -0.18]], feet: [[0.3, 0.0], [0.34, 0.03]], face: 0.5, arms: [-1, -1], legs: [-1, -1] };
const CLIMB: Pose = { hip: [0, -0.42], neck: [0.12, -0.71], hands: [[0.3, -0.62], [0.34, -0.5]], feet: [[-0.16, 0.03], [0.14, -0.05]], face: 0.6, arms: [-1, -1], legs: [-1, -1] };
const HIGH = 0.66;
interface Gear extends Extras { size?: number; mirror?: boolean; pack?: boolean; lift?: number; turn?: number }
/** One hiker with a pack and a hat, with the feet on the fold */
function hiker(camp: Camp, n: number, x: number, pose: Pose, gear: Gear = {}) {
  const { pen, look, people, colors } = camp;
  const wear = people[n % people.length];
  const { size = HIGH, mirror = false, pack = true, lift = 0, turn = 0, ...extra } = gear;
  const bag = distinct(wear.top, [colors[(n * 2 + 1) % colors.length], ...colors], 90);
  const hat = n % 3;
  pen.at(x, ground(camp, x) - lift, size, (p) => {
    const [nx, ny] = pose.neck;
    const lean = Math.atan2(nx - pose.hip[0], pose.hip[1] - ny);
    if (pack && !pose.back) p.at(nx, ny, 1, (q) => {
      const side = pose.face > 0.2 ? -0.1 : pose.face < -0.2 ? 0.1 : 0;
      q.ball(camp.paper, side, -0.03, side ? 0.07 : 0.13, 0.045);
      q.box(bag, side - (side ? 0.085 : 0.125), 0, side ? 0.17 : 0.25, 0.3, 0.05);
      if (side) q.box(light(look, bag, 0.3), side - 0.075 + (side < 0 ? -0.03 : 0.07), 0.13, 0.09, 0.12, 0.03);
    }, lean);
    drawPerson(p, wear, pose, {
      hat: (h) => {
        const felt = distinct(wear.hair, [bag, ...colors], 90);
        if (hat === 0) {
          h.blob(felt, [[-0.98, -0.42], [-0.78, -1.16], [0, -1.42], [0.78, -1.16], [0.98, -0.42], [0, -0.6]]);
          h.ball(look.pale, 0, -1.44, 0.26);
        } else if (hat === 1) {
          h.ball(felt, 0, -0.56, 1.5, 0.3);
          h.blob(felt, [[-0.8, -0.6], [-0.56, -1.3], [0.56, -1.3], [0.8, -0.6]]);
          h.line(look.pale, 0.16, [-0.74, -0.78], [0.74, -0.78]);
        } else h.line(felt, 0.34, [-0.94, -0.5], [0, -0.66], [0.94, -0.5]);
      },
      ...extra,
    });
    if (pack && pose.back) p.at(nx, ny, 1, (q) => {
      q.ball(camp.paper, 0, -0.01, 0.12, 0.045);
      q.box(bag, -0.105, 0.03, 0.21, 0.27, 0.05);
      q.box(light(look, bag, 0.3), -0.07, 0.15, 0.14, 0.11, 0.03);
    }, lean);
  }, turn, mirror);
}
/** A stick from the hand to the ground */
const stick = (length = 0.5) => (pen: Pen) => {
  pen.line(pen.look.ink, 0.034, [0, -0.08], [0.05, length]);
  pen.line(near(pen.look, 40, 0.7), 0.018, [0, -0.07], [0.05, length - 0.02]);
};
/** A map of the map, open or badly folded */
function sheet(pen: Pen, camp: Camp, w: number, h: number) {
  const { look } = pen;
  for (let i = 0; i < 4; i++) {
    const [a, b] = [-w / 2 + (i * w) / 4, -w / 2 + ((i + 1) * w) / 4];
    const [p, q] = i % 2 ? [-0.04, 0.02] : [0.02, -0.04];
    pen.poly(i % 2 ? camp.paper : deep(look, camp.paper, 0.16), [[a, p], [b, q], [b, q + h], [a, p + h]], 0.016);
  }
  pen.curve(near(look, 12, 0.5), 0.022, [[-w * 0.42, h * 0.7], [-w * 0.1, h * 0.35], [w * 0.14, h * 0.65], [w * 0.4, h * 0.28]]);
}
const rope = (pen: Pen, points: readonly Dot[]) => {
  pen.curve(pen.look.ink, 0.044, points);
  pen.curve(near(pen.look, 30, 0.66), 0.024, points);
};
function lake(camp: Camp, rx: number, ry: number, y: number) {
  const { look, water } = camp;
  onPaper(camp, (p) => {
    const edge = Array.from({ length: 12 }, (_, i) => polar(1 + Math.sin(i * 2.4 + 0.5) * 0.17, (i / 12) * TAU)).map(([a, b]): Dot => [a * rx + 0.1, y + b * ry]);
    p.blob(light(look, water, 0.45), edge.map(([a, b]): Dot => [a * 1.1, y + (b - y) * 1.16]), 0.016);
    p.blob(water, edge, 0.018);
    p.stroke(light(look, water, 0.4), 0.018, (c) => c.ellipse(0.1, y, rx * 0.74, ry * 0.66, 0, 0, TAU));
    for (const [a, b] of [[-0.4, 0.3], [0.36, -0.2], [0.42, 0.42]]) p.curve(look.pale, 0.024, [[a * rx - 0.1, y + b * ry], [a * rx - 0.03, y + b * ry - 0.03], [a * rx + 0.04, y + b * ry], [a * rx + 0.11, y + b * ry - 0.03]]);
  });
}

const PEAKS: readonly Scene[] = [
  // An island, says one. Coffee, says the other
  (camp) => {
    const { look } = camp;
    const coffee = near(look, 24, look.night ? 0.66 : 0.36);
    onPaper(camp, (p) => p.at(0.27, -0.02, 1, (q) => {
      q.disc(withAlpha(coffee, 0.34), 0, 0.52, 0.52, 0.4);
      q.stroke(coffee, 0.085, (c) => c.ellipse(0, 0.52, 0.52, 0.4, 0, 0.3, TAU - 0.1));
      q.stroke(withAlpha(coffee, 0.6), 0.03, (c) => c.ellipse(0.02, 0.53, 0.42, 0.31, 0, 0, TAU));
      q.blob(coffee, [[-0.16, 0.42], [0.06, 0.36], [0.2, 0.5], [0.08, 0.64], [-0.14, 0.6]], 0);
      for (const [x, y, r] of [[0.68, 0.72, 0.05], [0.62, 0.88, 0.03], [-0.62, 0.84, 0.045]]) q.disc(coffee, x, y, r);
    }));
    hiker(camp, 0, -0.42, posed({ hands: [[-0.17, -0.62], [0.27, -0.42]], face: 0.6, arms: [-1, 1] }), { mood: 'talk' });
    hiker(camp, 1, 0.42, posed({ hands: [[0.17, -0.44], [0.24, -0.46]], face: 0.6, arms: [-1, -1] }), { mood: 'sour', mirror: true, held: [null, (p) => {
      p.box(look.pale, -0.05, -0.1, 0.12, 0.12, 0.02);
      p.disc(coffee, 0.01, -0.09, 0.045, 0.016);
    }] });
  },
  // Three on a rope up to the highest fold
  (camp) => {
    const { pen, look, colors, paper } = camp;
    pen.line(look.ink, 0.034, [0.04, 0.02], [0.04, -0.92]);
    pen.poly(distinct(paper, [near(look, 12, 0.5), ...colors]), [[0.05, -0.92], [0.44, -0.79], [0.05, -0.66]], 0.02);
    rope(pen, [[-0.7, ground(camp, 0.7) - 0.29], [-0.54, ground(camp, 0.54) - 0.22], [-0.36, ground(camp, 0.36) - 0.3]]);
    rope(pen, [[-0.36, ground(camp, 0.36) - 0.3], [-0.14, -0.13], [0.2, -0.3]]);
    hiker(camp, 0, -0.74, CLIMB, { mood: 'open', size: 0.6 });
    hiker(camp, 1, -0.36, CLIMB, { mood: 'smile', size: 0.6 });
    hiker(camp, 2, 0.24, posed({ hands: [[-0.23, -1.04], [0.23, -1.04]], face: 0, arms: [1, -1] }), { mood: 'laugh', lift: -0.02 });
  },
  // The tent leans on the ridge
  (camp) => {
    const { pen, look, colors, people } = camp;
    const cloth = distinct(camp.paper, [colors[Math.floor(people[0].style) % colors.length], ...colors], 90);
    pen.poly(cloth, [[-0.56, ground(camp, 0.56)], [-0.2, -0.56], [0.24, -0.6], [0.5, ground(camp, 0.5)], [0, 0.04]], 0.026);
    pen.poly(deep(look, cloth, 0.28), [[-0.56, ground(camp, 0.56)], [-0.2, -0.56], [0.0, 0.03]], 0.026);
    pen.poly(look.ink, [[-0.38, ground(camp, 0.38)], [-0.2, -0.36], [-0.09, 0.05]], 0.01);
    pen.poly(light(look, cloth, 0.35), [[-0.2, -0.38], [-0.08, 0.05], [0.02, -0.02]], 0.014);
    for (const x of [-0.72, 0.68]) pen.line(look.pale, 0.016, [x < 0 ? -0.2 : 0.24, -0.57], [x, ground(camp, x)]);
    hiker(camp, 2, 0.74, posed({ hands: [[0.12, -0.6], [0.2, -0.56]], face: 0.4, arms: [-1, -1] }), { mirror: true, pack: false, mood: 'closed', held: [null, (p) => {
      p.box(colors[1 % colors.length], -0.04, -0.09, 0.11, 0.11, 0.02);
      for (const x of [-0.01, 0.05]) p.curve(look.pale, 0.018, [[x, -0.14], [x + 0.03, -0.2], [x - 0.01, -0.26], [x + 0.02, -0.32]]);
    }] });
  },
  // Which way is the right way round?
  (camp) => {
    hiker(camp, 0, -0.32, posed({ hands: [[-0.2, -0.56], [0.2, -0.56]], face: 0, nod: 0.12 }), { mood: 'sour', lift: 0.02 });
    camp.pen.at(-0.32, ground(camp, 0.32) - 0.42, 0.68, (p) => {
      sheet(p, camp, 0.6, 0.34);
      for (const side of [-1, 1]) for (const y of [0.03, 0.075, 0.12]) p.ball(camp.people[0].skin, side * 0.29, y, 0.042, 0.024, 0, 0.012);
    });
    hiker(camp, 1, 0.4, posed({ hands: [[-0.24, -0.98], [0.3, -0.72]], face: 0.4, arms: [-1, 1] }), { mood: 'talk' });
  },
  // It has to be flat again by Monday
  (camp) => {
    const { pen, look, colors } = camp;
    const iron = colors[2 % colors.length];
    pen.at(0.33, ground(camp, 0.33) - 0.01, 0.92, (p) => {
      p.poly(lerpColor(look.pale, look.ink, 0.25), [[-0.36, 0], [0.42, 0], [0.34, -0.09], [-0.36, -0.09]], 0.026);
      p.form(iron, (c) => {
        c.moveTo(-0.34, -0.09);
        c.lineTo(0.34, -0.09);
        c.quadraticCurveTo(0.2, -0.32, -0.06, -0.34);
        c.lineTo(-0.34, -0.34);
        c.closePath();
      }, 0.026);
      p.curve(look.ink, 0.075, [[-0.3, -0.34], [-0.28, -0.52], [0.04, -0.52], [0.08, -0.34]]);
      for (const x of [0.46, 0.58]) p.curve(look.pale, 0.034, [[x, -0.06], [x + 0.07, -0.18], [x, -0.3], [x + 0.06, -0.42]]);
    }, Math.atan(STEEP));
    hiker(camp, 0, -0.06, posed({ hip: [-0.06, -0.44], neck: [0.1, -0.73], hands: [[0.38, -0.56], [0.4, -0.5]], feet: [[-0.26, 0.09], [0.12, 0.03]], face: 0.6, arms: [1, 1], legs: [-1, -1] }), { mood: 'sour', lift: 0.02 });
    hiker(camp, 2, -0.72, posed({ hands: [[-0.17, -0.5], [0.12, -0.78]], face: 0.5, arms: [1, 1] }), { mood: 'laugh', size: 0.6 });
  },
  // Please stand a little further back
  (camp) => {
    const { look } = camp;
    hiker(camp, 0, -0.5, posed({ hands: [[0.14, -0.88], [0.18, -0.86]], face: 0.5, arms: [-1, -1] }), { held: [null, (p) => {
      p.box(look.ink, -0.1, -0.07, 0.18, 0.12, 0.02);
      p.ball(light(look, look.ink, 0.5), 0.1, -0.01, 0.034, 0.05);
    }] });
    hiker(camp, 1, 0.24, posed({ hands: [[-0.25, -1.0], [0.25, -1.0]], face: 0 }), { mood: 'laugh', lift: -0.04 });
    hiker(camp, 2, 0.64, posed({ hands: [[-0.18, -0.6], [0.26, -0.98]], face: -0.2, arms: [1, -1] }), { mood: 'smile', size: 0.58, lift: -0.05 });
  },
  // The goat was here first
  (camp) => {
    const { pen, look } = camp;
    const [coat, horn] = [distinct(camp.paper, [look.pale, light(look, near(look, 30, 0.5), 0.3)], 60), near(look, 34, 0.42)];
    pen.at(0.02, 0, 0.94, (p) => {
      for (const [x, y] of [[-0.17, 0.08], [-0.08, 0.04], [0.1, 0.05], [0.19, 0.09]]) p.limb(coat, [[x * 0.95, -0.22], [x, y]], [0.036, 0.026], 0.022);
      p.blob(coat, [[-0.26, -0.36], [0, -0.38], [0.24, -0.44], [0.27, -0.22], [0, -0.15], [-0.25, -0.18]], 0.024);
      p.limb(coat, [[-0.24, -0.34], [-0.33, -0.42]], [0.034, 0.02], 0.02);
      p.limb(coat, [[0.2, -0.34], [0.28, -0.56]], [0.09, 0.07], 0.024);
      for (const d of [0, 0.06]) p.curve(horn, 0.04, [[0.26 + d, -0.68], [0.2 + d, -0.82], [0.08 + d, -0.84]]);
      p.blob(coat, [[0.2, -0.68], [0.33, -0.7], [0.47, -0.53], [0.4, -0.47], [0.24, -0.52]], 0.024);
      p.ball(coat, 0.18, -0.62, 0.07, 0.034, 0.3, 0.02);
      p.disc(look.ink, 0.34, -0.61, 0.022);
      p.poly(coat, [[0.34, -0.48], [0.42, -0.47], [0.37, -0.37]], 0.016);
      p.line(near(look, 130, 0.5), 0.03, [0.44, -0.5], [0.53, -0.45]);
    });
    hiker(camp, 0, -0.72, CLIMB, { mood: 'open' });
    hiker(camp, 1, 0.72, posed({ hands: [[0.12, -0.44], [0.3, -0.6]], face: 0.6, arms: [-1, -1] }), { mirror: true, mood: 'smile', held: [null, (p) => {
      p.ball(near(look, 12, 0.5), 0.02, -0.04, 0.05);
      p.line(near(look, 130, 0.5), 0.022, [0.02, -0.08], [0.05, -0.13]);
    }] });
  },
  // Somebody left a pin here, for later
  (camp) => {
    const { pen, look, colors, paper } = camp;
    const red = distinct(paper, [near(look, 6, 0.5), ...colors]);
    pen.disc(withAlpha(look.ink, 0.25), 0.16, 0.09, 0.2, 0.05, 0.4);
    pen.line(look.ink, 0.06, [0, 0.03], [0.02, -0.42]);
    pen.line(look.pale, 0.022, [0, 0.02], [0.02, -0.42]);
    pen.ball(red, 0.03, -0.66, 0.29, 0.29, 0, 0.026);
    pen.disc(light(look, red, 0.6), -0.07, -0.77, 0.075, 0.05, -0.7);
    hiker(camp, 0, -0.5, posed({ hands: [[-0.15, -0.46], [0.29, -0.76]], face: 0.6, arms: [1, 1], nod: -0.1 }), { mood: 'open', held: [stick(0.48), null] });
    hiker(camp, 1, 0.56, posed({ hands: [[0.12, -0.95], [0.16, -0.5]], face: 0.6, arms: [-1, -1], nod: -0.1 }), { mirror: true, mood: 'calm' });
  },
];

const CREASES: readonly Scene[] = [
  // Lunch on the lake. It holds, it is paper
  (camp) => {
    const { pen, look, colors } = camp;
    lake(camp, 0.74, 0.32, 0.12);
    pen.poly(distinct(camp.water, [colors[0], ...colors], 90), [[-0.24, 0.0], [0.24, 0.0], [0.34, 0.17], [-0.34, 0.17]], 0.02);
    for (const x of [-0.12, 0.06]) pen.line(look.pale, 0.024, [x, 0.01], [x * 1.3, 0.16]);
    hiker(camp, 0, -0.36, SIT, { mood: 'laugh', lift: -0.22, pack: false });
    hiker(camp, 1, 0.36, SIT, { mood: 'open', lift: -0.22, pack: false, mirror: true });
    pen.box(near(look, 28, 0.5), -0.1, -0.01, 0.19, 0.12, 0.02, 0.02);
    pen.ball(near(look, 40, 0.72), -0.03, -0.03, 0.08, 0.04, -0.3, 0.018);
    pen.box(near(look, 130, 0.42), 0.12, -0.08, 0.05, 0.18, 0.02, 0.018);
  },
  // Into the crease, head first
  (camp) => {
    const { pen, look, people } = camp;
    const own = people[2 % people.length];
    pen.blob(look.ink, [[-0.3, -0.13], [0, -0.05], [0.3, -0.13], [0.2, 0.06], [0, 0.11], [-0.2, 0.06]], 0.02);
    for (const [x, tip, knee] of [[-0.06, -0.2, -0.17], [0.07, 0.17, 0.2]]) {
      pen.limb(own.low === look.ink ? own.top : own.low, [[x, 0.05], [knee, -0.2], [tip, -0.44]], [0.05, 0.04, 0.032], 0.02);
      pen.form(near(look, 25, 0.4), (c) => {
        c.moveTo(tip - 0.045, -0.41);
        c.lineTo(tip + 0.045, -0.41);
        c.lineTo(tip + 0.05, -0.5);
        c.quadraticCurveTo(tip + 0.14, -0.52, tip + 0.14, -0.55);
        c.lineTo(tip - 0.05, -0.55);
        c.closePath();
      }, 0.02);
    }
    pen.at(-0.3, -0.27, 0.13, (p) => {
      p.ball(near(look, 46, 0.72), 0, 0, 1.4, 0.4, 0.5, 0.12);
      p.ball(near(look, 46, 0.72), 0.14, -0.26, 0.74, 0.56, 0.5, 0.12);
    });
    hiker(camp, 0, 0.6, posed({ hip: [0.02, -0.4], neck: [0.14, -0.68], hands: [[0.36, -0.48], [0.38, -0.4]], feet: [[-0.1, -0.03], [0.12, 0.05]], face: 0.6, arms: [-1, -1], legs: [-1, -1] }), { mirror: true, mood: 'open' });
  },
  // A plank is quicker than down and up
  (camp) => {
    const { pen, look } = camp;
    const y = ground(camp, 0.7) - 0.02;
    pen.box(near(look, 32, 0.55), -0.8, y, 1.6, 0.075, 0.01, 0.022);
    for (const x of [-0.5, 0.1, 0.46]) pen.line(deep(look, near(look, 32, 0.55), 0.4), 0.014, [x, y + 0.035], [x + 0.18, y + 0.04]);
    pen.at(0, y, 1, (p) => {
      const flat = { ...camp, pen: p, sign: 1 as const };
      hiker(flat, 0, 0, posed({ hands: [[-0.33, -0.72], [0.33, -0.78]], feet: [[-0.04, 0], [0.12, 0.0]], face: 0.3, arms: [1, -1] }), { mood: 'calm' });
    });
  },
  // Up again, with help
  (camp) => {
    const { pen } = camp;
    hiker(camp, 0, 0.62, posed({ hip: [0.08, -0.42], neck: [0.0, -0.72], hands: [[-0.22, -0.56], [-0.28, -0.5]], feet: [[-0.1, 0.05], [0.16, -0.08]], face: -0.6, arms: [1, 1], legs: [1, 1] }), { mood: 'sour' });
    rope(pen, [[0.46, ground(camp, 0.46) - 0.44], [0.2, -0.52], [-0.02, -0.52]]);
    hiker(camp, 1, -0.2, posed({ hip: [-0.02, -0.42], neck: [0.06, -0.72], hands: [[0.24, -0.74], [0.28, -0.66]], feet: [[-0.12, 0.05], [0.14, 0.12]], face: 0.6, arms: [-1, -1], legs: [-1, -1] }), { mood: 'open' });
  },
  // The crease is the best bed on the whole tour
  (camp) => {
    const { pen, look, people, colors } = camp;
    const bag = distinct(camp.paper, [colors[3 % colors.length], ...colors], 90);
    pen.at(0, 0, 1, (p) => {
      p.limb(bag, [[-0.36, -0.2], [0, -0.09], [0.52, -0.28]], [0.13, 0.15, 0.09], 0.024);
      for (const [x, y] of [[-0.1, -0.12], [0.1, -0.13], [0.3, -0.2]]) p.line(light(look, bag, 0.4), 0.026, [x, y - 0.11], [x + 0.03, y + 0.1]);
      p.ball(look.pale, -0.52, -0.3, 0.17, 0.09, 0.45, 0.022);
      p.at(-0.47, -0.38, 0.125, (q) => drawHead(q, people[0], 0.2, false, 'closed'), -0.75);
      for (const [x, y, r] of [[-0.28, -0.58, 0.026], [-0.18, -0.68, 0.038], [-0.05, -0.8, 0.055]]) p.ball(look.pale, x, y, r, r, 0, 0.014);
    });
  },
];

// scheme-mode: semantic
export const foldedMapHikers: PatternGenerator = {
  name: 'folded-map-hikers',
  displayName: 'Folded Map Hikers',
  description:
    'Hikers are lost in the middle of a giant folded map. They climb over the folds like ridges, fall into the crease, have lunch on a lake and argue about a coffee stain that looks like an island. Nobody will ever fold it again as it was.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const foldSize = getParam(options, paramDefs, 'foldSize');
    const terrain = getParam(options, paramDefs, 'terrain');
    const crowd = getParam(options, paramDefs, 'hikers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.178, 46);
    const setup = forkRand(rand);
    const [slideX, slideY, riverRoll, pathRoll] = rolls(setup, 4);
    const waves = Array.from({ length: 6 }, () => rolls(setup, 3));
    const deck = (count: number) => rolls(setup, count).map((roll, i) => [roll, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const peakDeck = deck(PEAKS.length);
    const creaseDeck = deck(CREASES.length);
    const foldAt = forkPlaces(rand);
    const printAt = forkPlaces(rand);
    const campAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const strong = single ? [0.25, 0.5, 0.75].map((t) => lerpColor(ink, pale, t)) : look.brights.map((color) => toned(look, color, Math.max(0.36, Math.min(0.66, Math.log(lightness(color)) / Math.log(21)))));
    const tint = (hue: number, level: number, by: number) => (single ? lerpColor(ink, pale, level) : lerpColor(near(look, hue, level), pale, by));
    const land = night
      ? [tint(140, 0.36, 0), tint(110, 0.42, 0.02), tint(50, 0.46, 0.04), tint(32, 0.5, 0.06), tint(22, 0.58, 0.1)]
      : [tint(140, 0.74, 0.3), tint(110, 0.8, 0.42), tint(48, 0.84, 0.42), tint(34, 0.76, 0.3), tint(20, 0.68, 0.24)];
    const water = single ? lerpColor(ink, pale, night ? 0.3 : 0.52) : near(look, 205, night ? 0.42 : 0.56);
    const paper = night ? lerpColor(land[1], pale, 0.75) : lerpColor(land[2], pale, 0.65);
    const wood = single ? lerpColor(ink, pale, night ? 0.62 : 0.38) : near(look, 140, night ? 0.56 : 0.44);
    const trail = single ? (night ? pale : ink) : near(look, 8, night ? 0.66 : 0.48);
    const contour = night ? 0.3 : 0.4;

    // The land, as it was before anybody folded it
    const riverX = (n: number, y: number) => (n + riverRoll) * 6.3 + Math.sin(y * 0.9 + n * 2 + riverRoll * 9) * 0.5 + Math.sin(y * 0.41 + n) * 0.6;
    const pathY = (n: number, x: number) => (n + pathRoll) * 2.7 + Math.sin(x * 0.8 + n * 2.6 + pathRoll * 9) * 0.55 + Math.sin(x * 1.9 + n) * 0.16;
    const toRiver = (x: number, y: number) => {
      const n = Math.round(x / 6.3 - riverRoll);
      return Math.min(Math.abs(x - riverX(n, y)), Math.abs(x - riverX(n + 1, y)), Math.abs(x - riverX(n - 1, y)));
    };
    const waveSum = (x: number, y: number, from: number) => {
      let sum = 0;
      for (let i = from; i < from + 3; i++) {
        const [a, b, c] = waves[i];
        const [angle, often] = [a * TAU, 1.15 + b * 1.1];
        sum += Math.sin((x * Math.cos(angle) + y * Math.sin(angle)) * often + c * TAU);
      }
      return sum / 2.1;
    };
    const heightAt = (x: number, y: number) => {
      const near1 = Math.min(1, toRiver(x, y) / 1.1);
      return mix(-0.3, waveSum(x, y, 0) * (0.25 + terrain * 1.05) + terrain * 0.16, near1);
    };

    const [foldW, foldH] = [1.62 * foldSize, 1.92 * foldSize];
    const [rise, lean] = [foldW * STEEP, foldW * 0.2];
    const [offX, offY] = [(slideX - 0.5) * foldW * 2, (slideY - 0.5) * foldH];
    const corner = (i: number, j: number): Dot => [offX + i * foldW + (wrap(j, 2) - 0.5) * lean, offY + j * foldH + (wrap(i, 2) - 0.5) * rise];
    const [i0, i1] = [Math.floor((-halfX - offX - lean) / foldW) - 1, Math.ceil((halfX - offX + lean) / foldW) + 1];
    const [j0, j1] = [Math.floor((-halfY - offY - rise) / foldH) - 1, Math.ceil((halfY - offY + rise) / foldH) + 1];

    const levels = [-0.52, -0.05, 0.32, 0.68, 1.02];
    const between1 = [-0.3, 0.14, 0.5, 0.85, 1.2];
    const parts = Math.max(5, Math.min(14, Math.round((foldW * unit) / 9)));
    const [cellW, cellH] = [foldW / parts, foldH / parts];
    const printing = foldW * unit > 60;

    const printFold = (i: number, j: number) => {
      const [jumpX, jumpY] = rolls(foldAt(i, j, 0), 2).map((roll) => (roll - 0.5) * 0.15);
      const [x0, y0] = [i * foldW, j * foldH];
      pen.flat(water, x0 - 0.1, y0 - 0.1, foldW + 0.2, foldH + 0.2);
      ctx.translate(jumpX, jumpY);
      const heights = Array.from({ length: parts + 3 }, (_, n) => Array.from({ length: parts + 3 }, (_, m) => heightAt(x0 + (m - 1) * cellW, y0 + (n - 1) * cellH)));
      /** All of the land above a level, and the line around it */
      const above = (level: number, color: string | null, line: string, thick: number) => {
        const lines: [Dot, Dot][] = [];
        ctx.beginPath();
        for (let n = 0; n < parts + 2; n++) for (let m = 0; m < parts + 2; m++) {
          const around = [heights[n][m], heights[n][m + 1], heights[n + 1][m + 1], heights[n + 1][m]];
          if (Math.max(...around) < level) continue;
          const [x, y] = [x0 + (m - 1) * cellW, y0 + (n - 1) * cellH];
          const spots: Dot[] = [[x, y], [x + cellW, y], [x + cellW, y + cellH], [x, y + cellH]];
          const shape: Dot[] = [];
          const cuts: Dot[] = [];
          for (let s = 0; s < 4; s++) {
            const [a, b] = [around[s], around[(s + 1) % 4]];
            if (a >= level) shape.push(spots[s]);
            if (a >= level !== b >= level) {
              const cut = between(spots[s], spots[(s + 1) % 4], (level - a) / (b - a));
              shape.push(cut);
              cuts.push(cut);
            }
          }
          shape.forEach(([px, py], s) => (s ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
          ctx.closePath();
          for (let s = 0; s + 1 < cuts.length; s += 2) lines.push([cuts[s], cuts[s + 1]]);
        }
        if (color) {
          ctx.fillStyle = color;
          ctx.fill();
        }
        pen.stroke(line, thick, (c) => {
          for (const [a, b] of lines) {
            c.moveTo(...a);
            c.lineTo(...b);
          }
        });
      };
      for (const [n, level] of levels.entries()) {
        const line = n ? withAlpha(lerpColor(land[n], ink, night ? 0.7 : 0.62), contour + 0.25) : withAlpha(lerpColor(water, ink, 0.5), 0.9);
        above(level, land[n], line, n ? 0.02 : 0.03);
        if (printing) above(between1[n], null, withAlpha(lerpColor(land[n], ink, 0.6), contour), 0.012);
      }
      // Rivers, with a pale bank
      const steps = Array.from({ length: 13 }, (_, n) => y0 - 0.2 + (n * (foldH + 0.4)) / 12);
      for (let n = Math.floor(x0 / 6.3 - riverRoll) - 1; n <= Math.ceil((x0 + foldW) / 6.3 - riverRoll) + 1; n++) {
        const way = steps.map((y): Dot => [riverX(n, y), y]);
        if (way.every(([x]) => x < x0 - 0.3 || x > x0 + foldW + 0.3)) continue;
        pen.curve(light(look, water, 0.55), 0.24, way);
        pen.curve(water, 0.17, way);
        pen.curve(light(look, water, 0.4), 0.02, way);
      }
      // Woods and houses
      if (printing) for (let n = Math.floor((y0 - 0.2) / 0.27); n <= (y0 + foldH + 0.2) / 0.27; n++) for (let m = Math.floor((x0 - 0.2) / 0.27); m <= (x0 + foldW + 0.2) / 0.27; m++) {
        const [a, b, c] = rolls(printAt(m, n, 0), 3);
        const [x, y] = [(m + a * 0.6) * 0.27, (n + b * 0.6) * 0.27];
        const [high, woods] = [heightAt(x, y), waveSum(x, y, 3)];
        const toPath = Math.min(...[-1, 0, 1].map((d) => Math.abs(y - pathY(Math.round(y / 2.7 - pathRoll) + d, x))));
        if (high < -0.42 || toRiver(x, y) < 0.24 || toPath < 0.13) continue;
        if (woods > 0.35 && high < 0.85) {
          if (high < 0.2) {
            pen.line(deep(look, wood, 0.5), 0.022, [x, y + 0.02], [x, y + 0.1]);
            pen.disc(wood, x, y - 0.02, 0.066 + c * 0.02);
          } else pen.facet(wood, [x, y - 0.13 - c * 0.03], [x + 0.072, y + 0.07], [x - 0.072, y + 0.07]);
        } else if (toPath < 0.32 && c < 0.28 && high < 0.6) {
          pen.flat(night ? paper : pale, x - 0.06, y - 0.03, 0.12, 0.09);
          pen.facet(trail, [x - 0.085, y - 0.025], [x, y - 0.12], [x + 0.085, y - 0.025]);
        }
      }
      // Paths in dashes, each at its place in the flat map
      for (let n = Math.floor(y0 / 2.7 - pathRoll) - 1; n <= Math.ceil((y0 + foldH) / 2.7 - pathRoll) + 1; n++) for (let m = Math.floor((x0 - 0.2) / 0.2); m <= (x0 + foldW + 0.2) / 0.2; m++) {
        const [a, b] = [m * 0.2, m * 0.2 + 0.125];
        const [ya, yb] = [pathY(n, a), pathY(n, b)];
        if (ya < y0 - 0.3 || ya > y0 + foldH + 0.3) continue;
        pen.line(night ? ink : pale, 0.085, [a, ya], [b, yb]);
        pen.line(trail, 0.05, [a, ya], [b, yb]);
      }
    };

    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
      const [a, b, c, d] = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
      const xs = [a[0], b[0], c[0], d[0]];
      const ys = [a[1], b[1], c[1], d[1]];
      if (Math.max(...xs) < -halfX || Math.min(...xs) > halfX || Math.max(...ys) < -halfY || Math.min(...ys) > halfY) continue;
      const area = (c2: Ctx) => {
        c2.moveTo(...a);
        for (const spot of [b, c, d]) c2.lineTo(...spot);
        c2.closePath();
      };
      pen.clip(area, () => {
        const [slopeY, slopeX] = [(b[1] - a[1]) / foldW, (d[0] - a[0]) / foldH];
        ctx.save();
        ctx.transform(1, slopeY, slopeX, 1, a[0] - i * foldW - slopeX * j * foldH, a[1] - j * foldH - slopeY * i * foldW);
        printFold(i, j);
        ctx.restore();
        // Light comes from the left: the folds that fall to the right are dark
        const dark = wrap(i, 2) === 0;
        const fill = (color: string, ...spots: Dot[]) => pen.facet(color, ...spots);
        fill(dark ? withAlpha(ink, night ? 0.36 : 0.27) : withAlpha(pale, night ? 0.1 : 0.2), a, b, c, d);
        const strip = (color: string, from: number, to: number) => fill(color, between(a, b, from), between(a, b, to), between(d, c, to), between(d, c, from));
        if (dark) {
          strip(withAlpha(ink, 0.1), 0.72, 1);
          strip(withAlpha(ink, 0.12), 0.88, 1);
        } else {
          strip(withAlpha(ink, 0.12), 0, 0.09);
          strip(withAlpha(pale, 0.2), 0.86, 1);
        }
        // Each row lies a little over the next one
        for (const deepness of [0.05, 0.11]) fill(withAlpha(ink, 0.13), a, b, between(b, c, deepness), between(a, d, deepness));
        fill(withAlpha(pale, night ? 0.12 : 0.3), between(a, d, 0.94), between(b, c, 0.94), c, d);
      });
    }
    // The folds themselves, with worn corners
    for (let i = i0; i <= i1; i++) {
      const way = Array.from({ length: j1 - j0 + 1 }, (_, n) => corner(i, j0 + n));
      pen.line(withAlpha(ink, wrap(i, 2) ? 0.75 : 0.3), wrap(i, 2) ? 0.03 : 0.02, ...way);
      if (!wrap(i, 2)) pen.line(withAlpha(pale, 0.85), 0.022, ...way.map(([x, y]): Dot => [x - 0.018, y]));
    }
    for (let j = j0; j <= j1; j++) {
      const way = Array.from({ length: i1 - i0 + 1 }, (_, n) => corner(i0 + n, j));
      pen.line(ink, 0.034, ...way.map(([x, y]): Dot => [x, y + 0.012]));
      pen.line(night ? paper : pale, 0.03, ...way.map(([x, y]): Dot => [x, y - 0.014]));
      for (const [n, [x, y]] of way.entries()) {
        const [a, b] = rolls(foldAt(i0 + n, j, 1), 2);
        if (a < 0.55) pen.blob(night ? paper : pale, [[x - 0.07 - b * 0.05, y + 0.01], [x, y - 0.06], [x + 0.09, y], [x + 0.01, y + 0.06 + b * 0.04]], 0);
      }
    }

    // Everybody who is lost here
    const share = mix(1, foldSize, 0.75);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const own = campAt(i, j, 0);
      const [here] = rolls(own, 1);
      const people = [0, 1, 2].map(() => wearOf(look, own, land[1], strong));
      const crease = wrap(i, 2) === 1;
      if (here > (crease ? crowd * 0.86 : 0.1 + crowd)) continue;
      const [x, y] = corner(i, j);
      if (x < -halfX - 1.6 || x > halfX + 1.6 || y < -halfY - 1.6 || y > halfY + 1.8) continue;
      const pair = Math.floor(i / 2);
      const scene = crease ? CREASES[creaseDeck[wrap(pair + j * 2, creaseDeck.length)]] : PEAKS[peakDeck[wrap(pair + j * 3, peakDeck.length)]];
      const order = [...strong.keys()].map((k) => strong[wrap(k + i + j * 2, strong.length)]);
      pen.at(x, y, share, (p) => scene({ pen: p, look, colors: order, people, water, paper, print: trail, sign: crease ? -1 : 1 }), 0, false, 0.02);
    }
    ctx.restore();
  },
};
