import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'palmSize', label: 'Palm Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'shore', label: 'Life on the Shore', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  cut: 'trousers' | 'skirt' | 'dress' | 'coat' | 'shorts';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe, 5 checks, 6 zigzag */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
  /** Mittens or gloves */
  glove?: string;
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
    cloth: Math.floor(own[10] * 7),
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
  /** Where the knees are, for those who sit with crossed legs */
  knees?: readonly [Dot, Dot];
  /** Skirts and coats spread on the ground instead of hanging down */
  seated?: boolean;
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
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1], knees, seated = false } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress' || cut === 'shorts';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = knees ? knees[i] : legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
    if (cut === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.056, 0.056]);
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
    pen.ball(wear.glove ?? skin, hand[0], hand[1], wear.glove ? 0.037 : 0.031);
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
  const hem = (cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0) * (seated ? 0.3 : 1);
  const flare = seated ? 0.2 : cut === 'coat' ? 0.105 : 0.16;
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
    if (cloth === 5) {
      for (const t of [0.25, 0.75]) pen.line(trim, 0.036, on(t, -0.13), on(t, 0.13));
      for (const x of [-0.045, 0.045]) pen.line(trim, 0.024, on(0, x), on(1.1, x));
    }
    if (cloth === 6) for (const t of [0.24, 0.6]) pen.line(trim, 0.024, ...[-3, -2, -1, 0, 1, 2, 3].map((k) => on(t + (k % 2 ? 0.14 : 0), k * 0.036)));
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

/** On the ground with the legs straight out to the right */
const LEGS_OUT: Pose = { hip: [-0.02, -0.075], neck: [-0.07, -0.39], hands: [[0.08, -0.16], [0.14, -0.2]], feet: [[0.38, 0.0], [0.42, 0.02]], face: 0.75, arms: [-1, -1], legs: [-1, -1], seated: true };

/** Side view, sits, looks right, one unit is the height of a grown-up person */
function sittingDog(pen: Pen, fur: string, patch: string, collar: string, mood: 'calm' | 'happy' = 'happy') {
  const { look } = pen;
  pen.limb(fur, [[-0.16, -0.04], [-0.28, -0.08], [-0.3, -0.2]], [0.026, 0.024, 0.014]);
  pen.blob(fur, [[-0.18, 0], [-0.2, -0.14], [-0.08, -0.32], [0.06, -0.34], [0.12, -0.16], [0.09, 0]]);
  pen.ball(fur, -0.09, -0.07, 0.1, 0.075);
  for (const x of [0.02, 0.08]) pen.limb(fur, [[x, -0.2], [x + 0.02, -0.02]], [0.034, 0.03]);
  pen.limb(collar, [[-0.06, -0.33], [0.09, -0.31]], [0.026, 0.026]);
  pen.at(0.03, -0.44, 1, (p) => {
    p.blob(fur, [[-0.11, -0.11], [0.03, -0.14], [0.1, -0.05], [0.21, 0], [0.2, 0.07], [0.05, 0.1], [-0.09, 0.09]]);
    if (mood === 'happy') p.blob(near(look, 355, 0.6), [[0.09, 0.07], [0.15, 0.07], [0.15, 0.14], [0.11, 0.14]], 0.008);
    p.blob(patch, [[-0.07, -0.12], [0.0, -0.09], [-0.01, 0.09], [-0.09, 0.12], [-0.13, 0.0]]);
    p.disc(look.ink, 0.205, 0.015, 0.026, 0.022);
    p.disc(look.ink, 0.065, -0.035, 0.016, 0.02);
    p.arc(look.ink, 0.012, 0.13, 0.035, 0.045, 0.2, 2.2);
  });
}

/** Sits and looks at us */
function sittingCat(pen: Pen, fur: string, stripes: string, awake = true) {
  const { look } = pen;
  pen.limb(fur, [[-0.12, -0.03], [-0.25, -0.03], [-0.27, -0.15], [-0.2, -0.22]], [0.026, 0.026, 0.022, 0.018]);
  pen.blob(fur, [[-0.15, 0], [-0.16, -0.18], [-0.06, -0.34], [0.07, -0.34], [0.13, -0.15], [0.12, 0]]);
  for (const x of [0.02, 0.085]) pen.limb(fur, [[x, -0.14], [x + 0.005, -0.015]], [0.027, 0.026]);
  for (const y of [-0.11, -0.18, -0.25]) pen.curve(stripes, 0.02, [[-0.15, y], [-0.09, y - 0.02], [-0.045, y + 0.01]]);
  pen.at(0.04, -0.43, 0.125, (h) => {
    for (const s of [-1, 1]) h.poly(fur, [[s * 0.9, -0.4], [s * 0.86, -1.36], [s * 0.2, -0.86]], 0.1);
    h.ball(fur, 0, 0, 1.06, 0.92, 0, 0.1);
    for (const x of [-0.3, 0, 0.3]) h.line(stripes, 0.13, [x, -0.84], [x * 0.8, -0.5]);
    for (const s of [-1, 1]) {
      if (awake) h.disc(look.ink, s * 0.42, -0.08, 0.12, 0.17);
      else h.arc(look.ink, 0.12, s * 0.42, -0.1, 0.17, 0.1 * Math.PI, 0.9 * Math.PI);
    }
    h.disc(look.ink, 0, 0.2, 0.12, 0.09);
    h.curve(look.ink, 0.09, [[-0.26, 0.42], [-0.1, 0.46], [0, 0.32], [0.1, 0.46], [0.26, 0.42]]);
  });
}

/** Creeps to the right with its house */
function snail(pen: Pen, body: string, shell: string, swirl: string) {
  const { look } = pen;
  pen.blob(body, [[-0.62, 0], [-0.36, -0.14], [0.2, -0.16], [0.32, -0.5], [0.5, -0.6], [0.6, -0.44], [0.5, 0]]);
  pen.ball(shell, -0.1, -0.46, 0.38, 0.38);
  pen.curve(swirl, 0.055, Array.from({ length: 17 }, (_, i) => polar(0.31 - i * 0.0175, i * 0.72 + 1, -0.1, -0.46)));
  for (const [x, dx] of [[0.44, 0], [0.54, 0.05]]) {
    pen.line(body, 0.05, [x, -0.56], [x + dx, -0.8]);
    pen.disc(look.ink, x + dx, -0.82, 0.042);
  }
  pen.arc(look.ink, 0.024, 0.5, -0.42, 0.06, 0.2, 2);
}

/** Makes somebody a child: a large head and no grey hair */
const young = (look: Look, wear: Wear, change: Partial<Wear> = {}): Wear => {
  const hairs = look.hairs.slice(0, -1);
  return { ...wear, hair: distinct(wear.skin, [hairs[(wear.style * 3) % hairs.length], ...hairs], 55), child: true, beard: 0, specs: false, ...change };
};

/** Straw hat with a ribbon, on a head of radius one */
const strawHat = (color: string, band: string) => (h: Pen) => {
  h.ball(color, 0, -0.55, 1.6, 0.36);
  h.form(color, (c) => c.ellipse(0, -0.62, 0.86, 0.74, 0, Math.PI, TAU));
  h.line(band, 0.2, [-0.84, -0.7], [0.84, -0.7]);
};

/** A crab, from the front */
function crab(pen: Pen, shell: string, claws: readonly [Dot, Dot] = [[-0.5, -0.5], [0.5, -0.5]]) {
  const { look } = pen;
  for (const s of [-1, 1]) for (const [x, y] of [[0.52, -0.02], [0.44, 0.0], [0.34, 0.01]]) pen.line(deep(look, shell, 0.25), 0.045, [s * 0.22, -0.18], [s * (x + 0.02), -0.2], [s * x, y]);
  for (const [i, s] of [-1, 1].entries()) {
    const [cx, cy] = claws[i];
    pen.limb(shell, [[s * 0.24, -0.24], [s * 0.42, -0.26], [cx, cy + 0.08]], [0.045, 0.045, 0.04]);
    pen.form(shell, (c) => {
      c.moveTo(cx, cy - 0.02);
      c.arc(cx, cy - 0.02, 0.14, -Math.PI / 2 + 0.45, Math.PI * 1.5 - 0.35);
      c.closePath();
    });
  }
  pen.blob(shell, [[-0.32, -0.2], [-0.24, -0.36], [0, -0.41], [0.24, -0.36], [0.32, -0.2], [0.18, -0.07], [-0.18, -0.07]]);
  for (const s of [-1, 1]) {
    pen.line(shell, 0.035, [s * 0.09, -0.36], [s * 0.1, -0.48]);
    pen.disc(look.pale, s * 0.1, -0.5, 0.055);
    pen.disc(look.ink, s * 0.1 + 0.01, -0.5, 0.028);
  }
  pen.arc(look.ink, 0.022, 0, -0.24, 0.09, 0.15 * Math.PI, 0.85 * Math.PI);
}

type Tint = (hue: number, level: number) => string;
type Guest = (behind: string, change?: Partial<Wear>) => Wear;
interface Site {
  pen: Pen;
  tint: Tint;
  guest: Guest;
  nut: string;
  /** Height of the ground below this place, for ropes and yarn */
  drop: number;
}

const coconut = (p: Pen, color: string, x: number, y: number, r = 0.12) => {
  p.ball(color, x, y, r, r * 1.08);
  p.disc(light(p.look, color, 0.4), x - r * 0.34, y - r * 0.4, r * 0.26);
};
const basket = (p: Pen, tint: Tint, nut: string, w = 0.26) => {
  const cane = tint(38, 0.62);
  for (const [x, y] of [[-0.5, -0.02], [0.5, -0.02], [0, -0.12]]) coconut(p, nut, x * w, y * w * 2 - 0.02, w * 0.42);
  p.poly(cane, [[-w, 0], [w, 0], [w * 0.76, w * 1.05], [-w * 0.76, w * 1.05]]);
  for (const k of [0.32, 0.68]) p.line(deep(p.look, cane, 0.35), 0.02, [-w * (1 - k * 0.24), w * 1.05 * k], [w * (1 - k * 0.24), w * 1.05 * k]);
  for (const k of [-0.5, 0, 0.5]) p.line(deep(p.look, cane, 0.35), 0.016, [k * w, 0.02], [k * w * 0.8, w]);
};
const bareHead = { child: false } as const;

function monkey(pen: Pen, fur: string, hands: readonly [Dot, Dot], mood: 'asks' | 'glad' = 'glad') {
  const { look } = pen;
  const face = light(look, fur, 0.62);
  pen.curve(look.ink, 0.075, [[0.1, -0.06], [0.42, 0.02], [0.5, -0.3], [0.34, -0.4], [0.32, -0.24]]);
  pen.curve(fur, 0.048, [[0.1, -0.06], [0.42, 0.02], [0.5, -0.3], [0.34, -0.4], [0.32, -0.24]]);
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.1, -0.1], [s * 0.26, -0.2], [s * 0.2, 0.02]], [0.06, 0.05, 0.036]);
    pen.ball(face, s * 0.23, 0.03, 0.06, 0.034);
  }
  pen.blob(fur, [[-0.15, -0.02], [-0.13, -0.36], [0, -0.44], [0.13, -0.36], [0.15, -0.02], [0, 0.03]]);
  pen.ball(face, 0, -0.17, 0.09, 0.13, 0, 0);
  for (const [i, s] of [-1, 1].entries()) {
    const start: Dot = [s * 0.11, -0.36];
    pen.limb(fur, [start, elbow(start, hands[i], 0.2, 0.2, s), hands[i]], [0.045, 0.036, 0.03]);
    pen.ball(face, hands[i][0], hands[i][1], 0.042);
  }
  for (const s of [-1, 1]) { pen.ball(fur, s * 0.2, -0.6, 0.075); pen.disc(face, s * 0.2, -0.6, 0.04); }
  pen.ball(fur, 0, -0.62, 0.19, 0.18);
  pen.blob(face, [[0, -0.7], [0.1, -0.74], [0.14, -0.62], [0.12, -0.5], [0, -0.46], [-0.12, -0.5], [-0.14, -0.62], [-0.1, -0.74]], 0);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.058, -0.64, 0.02, 0.026);
  if (mood === 'asks') pen.arc(look.ink, 0.018, 0, -0.5, 0.05, Math.PI * 1.15, Math.PI * 1.85);
  else pen.arc(look.ink, 0.018, 0, -0.565, 0.055, Math.PI * 0.12, Math.PI * 0.88);
}

/** Stands and looks to the right */
function goat(pen: Pen, coat: string, patch: string, chews: string) {
  const { look } = pen;
  for (const [x, foot] of [[-0.24, -0.27], [-0.12, -0.1], [0.14, 0.13], [0.24, 0.27]]) pen.limb(x === -0.12 || x === 0.14 ? deep(look, coat, 0.2) : coat, [[x, -0.3], [foot, -0.03]], [0.05, 0.03]);
  pen.blob(coat, [[-0.36, -0.5], [-0.2, -0.6], [0.14, -0.58], [0.34, -0.5], [0.3, -0.26], [0, -0.22], [-0.32, -0.26]]);
  pen.disc(patch, -0.12, -0.44, 0.13, 0.1);
  pen.limb(coat, [[-0.34, -0.5], [-0.44, -0.6]], [0.035, 0.02]);
  pen.limb(coat, [[0.24, -0.46], [0.36, -0.7]], [0.12, 0.09]);
  for (const s of [0, 1]) pen.curve(tones(look), 0.055 - s * 0.014, [[0.32 + s * 0.05, -0.86], [0.24 + s * 0.05, -1.04], [0.1 + s * 0.05, -1.08]]);
  pen.blob(coat, [[0.24, -0.82], [0.38, -0.9], [0.52, -0.8], [0.66, -0.66], [0.6, -0.58], [0.42, -0.6], [0.28, -0.68]]);
  pen.blob(patch, [[0.28, -0.8], [0.12, -0.78], [0.08, -0.7], [0.24, -0.72]]);
  pen.poly(look.pale, [[0.5, -0.59], [0.58, -0.58], [0.52, -0.42]]);
  pen.disc(look.ink, 0.44, -0.77, 0.026, 0.032);
  pen.limb(chews, [[0.62, -0.61], [0.74, -0.54], [0.8, -0.44]], [0.03, 0.04, 0.012]);
}
const tones = (look: Look) => lerpColor(look.pale, look.ink, 0.45);

/** Seen from the side, with the feet against a trunk that goes up through the origin */
const CLIMBS: Pose = { hip: [0.27, -0.36], neck: [0.2, -0.7], hands: [[-0.02, -0.9], [0.0, -0.62]], feet: [[0.1, -0.16], [0.09, 0.02]], knees: [[0.36, -0.12], [0.3, -0.02]], face: -0.75, arms: [1, 1], seated: false };
const climber = (p: Pen, wear: Wear, rope: string, mood: Mood, extra: Extras = {}, change: Partial<Pose> = {}) => {
  p.curve(rope, 0.035, [[-0.12, -0.42], [0.02, -0.34], [0.3, -0.38]]);
  drawPerson(p, wear, { ...CLIMBS, ...change }, { mood, ...extra });
};
/** On top of a trunk, legs left and right of it */
const PERCH: Pose = { hip: [0, -0.08], neck: [0, -0.42], hands: [[-0.2, -0.12], [0.2, -0.12]], feet: [[-0.17, 0.3], [0.17, 0.3]], knees: [[-0.2, 0.0], [0.2, 0.0]], face: 0, arms: [1, -1], seated: true };

/** In a crown. The origin is the top of the trunk. */
const TOP: readonly ((site: Site) => void)[] = [
  ({ pen, guest, nut, tint }) => { // Look out below
    drawPerson(pen, guest(tint(140, 0.5), { ...bareHead, cut: 'shorts' }), { ...PERCH, hands: [[-0.2, -0.78], [0.02, -0.88]], arms: [-1, 1], nod: 0.08 }, { mood: 'laugh' });
    coconut(pen, nut, -0.12, -0.96, 0.14);
    for (const [x, y] of [[0.52, 0.5], [0.5, 1.15]]) {
      for (const k of [-0.07, 0.07]) pen.line(withAlpha(pen.look.pale, 0.9), 0.025, [x + k, y - 0.42], [x + k, y - 0.2]);
      coconut(pen, nut, x, y, 0.12);
    }
  },
  ({ pen, guest, tint }) => { // The paper, because it is quiet up here
    const { look } = pen;
    drawPerson(pen, guest(tint(140, 0.5), { ...bareHead, specs: true, cut: 'trousers' }), { ...PERCH, feet: [[0.26, 0.2], [0.17, 0.3]], knees: [[-0.06, 0.04], [0.2, 0.0]], hands: [[-0.25, -0.3], [0.25, -0.3]] }, { mood: 'calm', hat: strawHat(tint(45, 0.78), tint(4, 0.5)) });
    for (const s of [-1, 1]) {
      pen.poly(s < 0 ? look.pale : deep(look, look.pale, 0.1), [[0, -0.38], [s * 0.28, -0.44], [s * 0.28, -0.1], [0, -0.05]]);
      for (const y of [-0.31, -0.26, -0.21, -0.16]) pen.line(lerpColor(look.pale, look.ink, 0.5), 0.014, [s * 0.05, y + 0.02], [s * 0.23, y - 0.02]);
    }
    pen.poly(tint(200, 0.5), [[-0.23, -0.4], [-0.08, -0.37], [-0.08, -0.26], [-0.23, -0.28]], 0.008);
  },
  ({ pen, tint, guest }) => { // The monkey asks for a wage
    const { look } = pen;
    drawPerson(pen, guest(tint(140, 0.5), { ...bareHead, cut: 'shorts' }), { ...PERCH, hands: [[-0.28, -0.24], [0.3, -0.22]], arms: [1, -1], face: 0.5 }, { mood: 'open' });
    for (const s of [-1, 1]) pen.poly(look.pale, [[s * 0.07, -0.08], [s * 0.16, -0.07], [s * 0.14, 0.04], [s * 0.07, 0.03]]);
    pen.at(0.78, 0.0, 0.86, (p) => {
      monkey(p, tint(28, 0.42), [[-0.36, -0.38], [0.24, -0.3]], 'asks');
      p.form(tint(4, 0.52), (c) => { c.moveTo(-0.17, -0.74); c.bezierCurveTo(-0.16, -0.94, 0.16, -0.94, 0.17, -0.74); c.closePath(); });
      p.box(tint(45, 0.75), 0.14, -0.3, 0.2, 0.22, 0.05);
      p.line(look.ink, 0.02, [0.17, -0.22], [0.31, -0.22]);
    });
  },
  ({ pen, tint }) => { // The goat has the helmet on
    const { look } = pen;
    pen.at(-0.06, 0.02, 1.02, (p) => {
      goat(p, look.pale, tint(28, 0.45), tint(130, 0.55));
      p.form(tint(45, 0.74), (c) => { c.moveTo(0.18, -0.82); c.bezierCurveTo(0.18, -1.14, 0.56, -1.14, 0.58, -0.84); c.closePath(); });
      p.line(tint(45, 0.74), 0.06, [0.16, -0.82], [0.68, -0.83]);
      p.line(tint(4, 0.52), 0.05, [0.38, -1.04], [0.39, -0.86]);
      p.line(look.ink, 0.016, [0.3, -0.8], [0.4, -0.58]);
    });
  },
  ({ pen, tint, guest, drop }) => { // Knitting. The wool has gone on ahead.
    const { look } = pen;
    const wool = tint(345, 0.64);
    pen.curve(wool, 0.026, [[0.08, -0.12], [0.3, 0.5], [0.22, drop * 0.5], [0.36, drop - 0.1]]);
    pen.ball(wool, 0.36, drop, 0.13);
    for (const k of [-0.05, 0.03]) pen.curve(deep(look, wool, 0.35), 0.014, [[0.26, drop + k], [0.36, drop + k + 0.05], [0.46, drop + k]]);
    drawPerson(pen, { ...guest(tint(140, 0.5), { ...bareHead, cut: 'dress', style: 1, beard: 0, specs: true }), hair: lerpColor(look.pale, look.ink, 0.2) }, { ...PERCH, hands: [[-0.1, -0.24], [0.1, -0.24]] }, { mood: 'closed' });
    pen.poly(wool, [[-0.09, -0.22], [0.09, -0.22], [0.12, 0.16], [-0.12, 0.16]]);
    for (const y of [-0.12, -0.02, 0.08]) pen.line(look.pale, 0.024, [-0.09, y], [-0.03, y + 0.04], [0.03, y], [0.09, y + 0.04]);
    for (const s of [-1, 1]) pen.line(look.ink, 0.018, [s * 0.16, -0.36], [s * -0.03, -0.2]);
  },
  ({ pen, tint, guest }) => { // Land, and more sea
    const { look } = pen;
    drawPerson(pen, young(look, guest(tint(140, 0.5)), { cut: 'shorts' }), { ...PERCH, face: 0.7, hands: [[0.2, -0.5], [0.3, -0.52]], arms: [1, 1] }, { mood: 'open' });
    pen.at(0.15, -0.55, 1, (p) => { p.box(tint(4, 0.5), 0, -0.05, 0.2, 0.1, 0.01); p.box(tint(45, 0.74), 0.18, -0.065, 0.2, 0.13, 0.01); }, -0.08);
  },
  ({ pen, tint, guest, nut }) => { // One nut is under discussion with a parrot
    const { look } = pen;
    drawPerson(pen, guest(tint(140, 0.5), { ...bareHead, cut: 'skirt' }), { ...PERCH, hands: [[-0.16, -0.16], [0.3, -0.36]], face: 0.4 }, { mood: 'laugh', hat: (h) => { h.form(tint(4, 0.52), (c) => { c.moveTo(-1.04, 0.0); c.bezierCurveTo(-1.1, -1.4, 1.1, -1.4, 1.04, 0.0); c.quadraticCurveTo(0, -0.62, -1.04, 0.0); }); h.ball(tint(4, 0.52), -1.14, 0.02, 0.26, 0.18); } });
    coconut(pen, nut, 0.31, -0.46, 0.12);
    pen.at(0.72, -0.1, 0.62, (p) => {
      p.limb(tint(210, 0.45), [[-0.02, -0.2], [0.18, 0.3]], [0.09, 0.03]);
      p.blob(tint(4, 0.52), [[-0.24, -0.6], [-0.08, -0.82], [0.12, -0.72], [0.2, -0.36], [0.1, -0.02], [-0.12, -0.08], [-0.2, -0.34]]);
      p.blob(tint(45, 0.75), [[0.02, -0.5], [0.22, -0.4], [0.16, -0.02], [0.02, -0.18]]);
      p.disc(look.pale, -0.11, -0.64, 0.085);
      p.disc(look.ink, -0.13, -0.64, 0.032);
      p.blob(look.ink, [[-0.22, -0.66], [-0.36, -0.58], [-0.32, -0.44], [-0.21, -0.52]]);
    });
  },
  ({ pen, tint, guest }) => { // Rescuing the cat, who likes it here
    pen.at(0.02, 0.02, 0.9, (p) => sittingCat(p, tint(30, 0.62), pen.look.pale, false));
    pen.at(0.18, 0.72, 0.92, (p) => climber(p, guest(tint(200, 0.5), { ...bareHead, cut: 'shorts' }), tint(35, 0.6), 'open', {}, { hands: [[-0.06, -0.98], [0.02, -0.66]] }));
  },
];

/** On the way up or down. The trunk is x = 0 and the body is to the right of it. */
const HALFWAY: readonly ((site: Site) => void)[] = [
  ({ pen, guest, tint }) => climber(pen, guest(tint(200, 0.55), { ...bareHead, cut: 'shorts' }), tint(35, 0.6), 'smile', { hat: (h) => { h.line(tint(4, 0.52), 0.3, [-0.98, -0.42], [0, -0.62], [0.98, -0.42]); h.poly(tint(4, 0.52), [[0.9, -0.5], [1.5, -0.7], [1.36, -0.1]]); } }),
  ({ pen, tint }) => pen.at(0.17, -0.2, 0.62, (p) => { crab(p, tint(6, 0.54), [[-0.44, -0.56], [0.5, -0.5]]); p.curve(tint(45, 0.75), 0.05, [[-0.32, -0.12], [0, -0.06], [0.32, -0.12]]); }, Math.PI / 2),
  ({ pen, guest, tint, nut }) => { // With a basket on the back
    pen.at(0.4, -0.6, 0.9, (p) => basket(p, tint, nut, 0.17), -0.3);
    climber(pen, guest(tint(200, 0.55), { ...bareHead, cut: 'shorts' }), tint(35, 0.6), 'laugh', { hat: strawHat(tint(45, 0.78), tint(200, 0.45)) });
  },
  ({ pen, tint, nut }) => pen.at(0.13, -0.14, 0.9, (p) => { monkey(p, tint(24, 0.36), [[-0.2, -0.5], [0.24, -0.2]]); coconut(p, nut, 0.28, -0.22, 0.13); }),
  ({ pen, guest, tint }) => climber(pen, young(pen.look, guest(tint(200, 0.55)), { cut: 'shorts' }), tint(35, 0.6), 'open'),
  ({ pen, tint }) => pen.at(0.13, -0.1, 0.52, (p) => { snail(p, tint(45, 0.7), tint(345, 0.6), pen.look.pale); }, -Math.PI / 2, false),
];

/** On the sand; the origin is the ground */
const BELOW: readonly ((site: Site) => void)[] = [
  ({ pen, guest, tint, nut }) => { // Caught
    const { look } = pen;
    drawPerson(pen, guest(tint(45, 0.75), { ...bareHead, cut: 'shorts' }), { ...posed({ hands: [[0.1, -0.72], [0.26, -0.98]], arms: [1, 1], feet: [[-0.14, 0], [0.12, 0]] }), face: 0.6, nod: -0.12 }, { mood: 'laugh' });
    pen.line(tint(30, 0.45), 0.04, [0.02, -0.52], [0.42, -1.32]);
    pen.form(withAlpha(look.pale, 0.55), (c) => { c.moveTo(0.3, -1.42); c.quadraticCurveTo(0.42, -0.92, 0.66, -0.98); c.quadraticCurveTo(0.86, -1.1, 0.82, -1.46); c.closePath(); });
    coconut(pen, nut, 0.6, -1.14, 0.13);
    for (const k of [0.42, 0.54, 0.66]) pen.line(look.pale, 0.014, [k - 0.04, -1.42], [k + 0.06, -1.02]);
    pen.stroke(tint(4, 0.52), 0.045, (c) => c.ellipse(0.56, -1.44, 0.27, 0.08, 0, 0, TAU));
  },
  ({ pen, guest, tint, nut }) => { // The whole harvest on one head
    drawPerson(pen, guest(tint(45, 0.75), { ...bareHead, cut: 'dress', beard: 0 }), posed({ hands: [[-0.17, -0.5], [0.2, -1.04]], arms: [1, 1] }), { mood: 'smile' });
    pen.at(0, -1.26, 1, (p) => basket(p, tint, nut, 0.26));
  },
  ({ pen, guest, tint, nut }) => { // Somebody has to count
    for (const [x, y] of [[0.16, -0.11], [0.4, -0.11], [0.64, -0.11], [0.28, -0.31], [0.52, -0.31], [0.4, -0.51]]) coconut(pen, nut, x, y, 0.125);
    pen.at(-0.22, 0, 0.72, (p) => drawPerson(p, young(p.look, guest(tint(45, 0.75)), { cut: 'shorts' }), posed({ hands: [[-0.15, -0.44], [0.28, -0.62]], arms: [1, 1], face: 0.7 }), { mood: 'open' }));
  },
  ({ pen, guest, tint }) => { // Who has seen the helmet?
    const { look } = pen;
    drawPerson(pen, guest(tint(45, 0.75), { ...bareHead, style: 0, beard: 1, cut: 'trousers' }), posed({ hands: [[-0.12, -0.98], [0.12, -0.98]], arms: [-1, 1] }), { mood: 'sour' });
    for (const s of [-1, 1]) pen.line(distinct(tint(45, 0.75), [look.ink, look.pale], 60), 0.026, [s * 0.2, -1.14], [s * 0.28, -1.24]);
  },
  ({ pen, guest, tint, nut }) => { // First customer
    pen.at(0, 0, 0.95, (p) => {
      drawPerson(p, guest(tint(45, 0.75), { ...bareHead, cut: 'shorts', cloth: 2 }), { ...LEGS_OUT, hands: [[0.1, -0.3], [0.14, -0.28]] }, { mood: 'closed' });
      coconut(p, nut, 0.14, -0.32, 0.11);
      p.line(tint(4, 0.52), 0.022, [0.12, -0.4], [0.06, -0.52]);
    });
  },
  ({ pen, tint }) => pen.at(0, 0, 0.8, (p) => sittingDog(p, p.look.pale, tint(25, 0.35), tint(4, 0.52))),
  ({ pen, guest, tint, nut }) => { // Two with a cloth, for the big ones
    const cloth = tint(290, 0.5);
    for (const s of [-1, 1]) pen.at(s * 0.46, 0, 0.9, (p) => drawPerson(p, guest(tint(45, 0.75), { ...bareHead, cut: s < 0 ? 'skirt' : 'shorts' }), { ...posed({ hands: [[0.14, -0.66], [0.2, -0.64]], arms: [1, 1] }), face: 0.6, nod: -0.2 }, { mood: s < 0 ? 'laugh' : 'open' }), 0, s > 0);
    pen.form(cloth, (c) => { c.moveTo(-0.3, -0.6); c.quadraticCurveTo(0, -0.3, 0.3, -0.6); c.quadraticCurveTo(0.24, -0.26, 0, -0.24); c.quadraticCurveTo(-0.24, -0.26, -0.3, -0.6); });
    for (const x of [-0.12, 0, 0.12]) pen.disc(pen.look.pale, x, -0.33 - Math.abs(x) * 0.4, 0.026);
    coconut(pen, nut, 0.03, -0.96, 0.13);
    for (const k of [-0.06, 0.1]) pen.line(pen.look.pale, 0.02, [k, -0.62], [k, -0.76]);
  },
];

// scheme-mode: semantic — leaves are green tints, sea, sand and sky are tints, cloth takes the foreground colours
export const coconutPalmClimbers: PatternGenerator = {
  name: 'coconut-palm-climbers',
  displayName: 'Coconut Palm Climbers',
  description:
    'Tall ringed palm trunks cross in front of a shining sea, and work goes on high in the crowns: one throws a nut, one reads the paper, a monkey asks for a wage, a goat has put on the helmet and a crab climbs too.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const palmSize = getParam(options, paramDefs, 'palmSize');
    const harvest = getParam(options, paramDefs, 'harvest');
    const shore = getParam(options, paramDefs, 'shore');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.152 * palmSize, 58);
    const tint: Tint = (hue, level) => near(look, hue, level);
    const [slide, turnTop, turnHalf, turnBelow, sunAt] = rolls(forkRand(rand), 5);
    const palmAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);
    const sandAt = forkPlaces(rand);

    const frame = enterVisibleFrame(ctx, options);
    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [frame.width / 2 / unit, frame.height / 2 / unit];

    const sky = night ? lerpColor(ink, tint(230, 0.4), 0.42) : lerpColor(pale, tint(45, 0.85), single ? 0 : 0.35);
    const sea = [0.62, 0.54, 0.46].map((level) => tint(200, night ? level - (single ? 0.3 : 0.2) : level + (single ? 0.22 : 0)));
    const sand = night ? lerpColor(ink, lerpColor(tint(290, 0.45), tint(35, 0.55), 0.5), 0.62) : lerpColor(tint(42, 0.8), pale, single ? 0.7 : 0.22);
    const greens = [tint(140, night ? 0.42 : 0.34), tint(140, night ? 0.56 : 0.46), tint(120, night ? 0.68 : 0.58)];
    const barks = [tint(28, night ? 0.6 : 0.5), tint(22, night ? 0.5 : 0.4), tint(35, night ? 0.68 : 0.6)];
    const nuts = [tint(32, 0.5), tint(85, 0.6), tint(45, 0.72)];
    const guestOf = (stream: Rand): Guest => (behind, change = {}) => {
      const wear = wearOf(look, stream, behind);
      return { ...wear, cloth: wear.cloth === 0 || wear.cloth === 3 ? 6 : wear.cloth, ...change };
    };

    const leaf = (p: Pen, color: string, angle: number, long: number, hang: number) => {
      const end = polar(long, angle);
      const mid = polar(long * 0.6, angle);
      const spine = (t: number): Dot => {
        const [b, c] = [2 * t * (1 - t), t * t];
        return [b * mid[0] + c * end[0], b * (mid[1] - long * 0.16) + c * (end[1] + hang * long)];
      };
      const teeth = 8;
      const side = (s: number): Dot[] => {
        const dots: Dot[] = [];
        for (let i = 0; i < teeth; i++) {
          const t = 0.1 + (i / teeth) * 0.86;
          const [here, next] = [spine(t), spine(Math.min(1, t + 0.09))];
          const run = Math.hypot(next[0] - here[0], next[1] - here[1]) || 1;
          const [nx, ny] = [(-(next[1] - here[1]) / run) * s, ((next[0] - here[0]) / run) * s];
          const wide = long * 0.27 * Math.sin(Math.PI * (0.16 + t * 0.78)) ** 0.8 * (t > 0.7 ? 1 - (t - 0.7) * 1.9 : 1);
          dots.push([here[0] + nx * wide * 0.2, here[1] + ny * wide * 0.2]);
          const out = spine(Math.min(1.02, t + 0.13));
          dots.push([out[0] + nx * wide, out[1] + ny * wide]);
        }
        return dots;
      };
      const [up, low] = [side(-1), side(1)];
      const tip = spine(1.12);
      p.poly(color, [[0, 0], ...up, tip, ...low.reverse()]);
      p.poly(deep(look, color, 0.24), [[0, 0], spine(0.3), spine(0.6), spine(0.85), tip, ...low], 0);
      p.curve(light(look, color, 0.42), 0.026, [[0, 0], spine(0.3), spine(0.6), spine(0.94)]);
    };

    const tiers = Math.max(1, Math.round((halfY * 2) / 6.3));
    const tall = (halfY * 2) / tiers;
    for (let tier = 0; tier < tiers; tier++) {
      const top = -halfY + tier * tall;
      const ground = top + tall - 0.5;
      const horizon = top + tall * 0.42;
      const beach = ground - 0.62;
      // ── Sky, sea, sand
      pen.flat(sky, -halfX - 1, top - 0.02, halfX * 2 + 2, tall + 0.04);
      const sunX = (wrapIndex(Math.floor(sunAt * 97) + tier * 41, 97) / 97 - 0.5) * halfX * 1.3;
      const sun = night ? lerpColor(pale, tint(45, 0.8), 0.4) : light(look, tint(45, 0.76), 0.1);
      pen.disc(withAlpha(sun, 0.3), sunX, horizon - 0.34, 1.35);
      pen.disc(sun, sunX, horizon - 0.34, 0.95);
      for (let i = Math.floor(-halfX / 3.4) - 1; i <= halfX / 3.4 + 1; i++) {
        const [dx, dy, size, kind] = rolls(seaAt(i, tier * 10 + 1), 4);
        const [x, y] = [(i + 0.2 + dx * 0.6) * 3.4, top + 0.3 + dy * tall * 0.26];
        if (kind < 0.5) pen.limb(light(look, sky, night ? 0.14 : 0.6), [[x - 0.6 - size * 0.4, y], [x + 0.6 + size * 0.4, y]], [0.1, 0.1], 0);
        // Islands with a small hill
        const isle = tint(150, night ? 0.32 : 0.52);
        pen.form(light(look, isle, night ? 0 : 0.35), (c) => { c.moveTo(x - 0.9, horizon + 0.02); c.quadraticCurveTo(x - 0.2, horizon - 0.7 * size - 0.24, x + 0.2, horizon - 0.2); c.quadraticCurveTo(x + 0.5, horizon - 0.36, x + 1.1, horizon + 0.02); c.closePath(); }, 0);
      }
      for (const [k, color] of sea.entries()) pen.flat(color, -halfX - 1, mix(horizon, beach, k / 3), halfX * 2 + 2, (beach - horizon) / 3 + 0.2);
      // The path of light, and glitter everywhere
      const shine = night ? sun : pale;
      for (let k = 0; k < 11; k++) {
        const [dx, w] = rolls(seaAt(k, tier * 10 + 2), 2);
        const y = mix(horizon + 0.07, beach - 0.2, k / 11);
        pen.line(shine, 0.05, [sunX - 0.3 - w * 0.55 + dx * 0.2, y], [sunX + 0.3 + w * 0.5 + dx * 0.2, y]);
      }
      for (let i = Math.floor(-halfX / 0.8) - 1; i <= halfX / 0.8 + 1; i++) for (let k = 0; k < 6; k++) {
        const [dx, dy, w, show] = rolls(seaAt(i, tier * 10 + 1000 + k), 4);
        if (show > 0.72) continue;
        const [x, y] = [(i + dx) * 0.8, mix(horizon + 0.08, beach - 0.1, (k + dy * 0.8) / 6)];
        pen.line(withAlpha(pale, night ? 0.35 : 0.6), 0.024 + k * 0.003, [x, y], [x + 0.12 + w * 0.26, y]);
      }
      // Boats, and huts that stand in the water
      for (let i = Math.floor(-halfX / 2.3) - 1; i <= halfX / 2.3 + 1; i++) {
        const [show, dx, dy, kind, hue] = rolls(seaAt(i, tier * 10 + 3), 5);
        if (show > shore * 1.05) continue;
        const x = (i + 0.2 + dx * 0.6) * 2.3;
        const cloth = tint([4, 45, 290, 200][Math.floor(hue * 4)], 0.56);
        if (wrapIndex(i, 3) === 0) {
          pen.at(x, beach + 0.1, 1, (p) => {
            const wood = tint(28, 0.42);
            for (const k of [-0.5, -0.18, 0.18, 0.5]) p.line(wood, 0.05, [k, -0.5], [k * 1.06, 0.04]);
            p.box(wood, -0.68, -0.54, 1.36, 0.07, 0.01);
            p.box(tint(38, 0.62), -0.52, -1.02, 1.04, 0.48, 0.01);
            for (const k of [-0.38, -0.26, -0.14, 0.24, 0.36, 0.46]) p.line(deep(look, tint(38, 0.62), 0.28), 0.016, [k, -1], [k, -0.56]);
            p.box(ink, -0.06, -0.92, 0.24, 0.38, 0.01);
            p.poly(cloth, [[-0.06, -0.92], [0.06, -0.92], [0.0, -0.58], [-0.06, -0.58]]);
            const thatch = tint(35, night ? 0.6 : 0.5);
            p.poly(thatch, [[-0.44, -1.5], [0.44, -1.5], [0.8, -0.94], [-0.8, -0.94]]);
            for (let k = 0; k < 9; k++) p.line(deep(look, thatch, 0.3), 0.016, [-0.4 + k * 0.1, -1.46], [-0.72 + k * 0.18, -0.96]);
            p.limb(cloth, [[-0.48, -1.51], [0.48, -1.51]], [0.05, 0.05]);
          });
        } else {
          const y = mix(horizon + 0.5, beach - 0.3, kind);
          pen.at(x, y, mix(0.62, 0.95, kind), (p) => {
            p.line(tint(28, 0.4), 0.035, [-0.02, 0], [0.04, -1.12]);
            const sail = (c: Ctx) => { c.moveTo(-0.46, -0.16); c.quadraticCurveTo(-0.3, -0.8, 0.36, -1.22); c.quadraticCurveTo(0.5, -0.6, 0.34, -0.1); c.quadraticCurveTo(-0.06, -0.24, -0.46, -0.16); };
            p.form(cloth, sail);
            p.clip(sail, () => { for (const k of [0, 0.3, 0.6]) p.line(pale, 0.075, [-0.6, -0.36 - k * 0.8], [0.2, -0.5 - k], [0.6, -0.3 - k]); });
            p.form(tint(24, 0.38), (c) => { c.moveTo(-0.62, -0.12); c.quadraticCurveTo(0, 0.02, 0.62, -0.14); c.quadraticCurveTo(0.46, 0.14, 0.28, 0.14); c.lineTo(-0.3, 0.14); c.quadraticCurveTo(-0.48, 0.12, -0.62, -0.12); });
            p.line(pale, 0.03, [-0.52, 0.16], [0.5, 0.16]);
          }, 0, hue < 0.5);
        }
      }
      const edge = (c: Ctx, y: number) => {
        c.moveTo(-halfX - 1, y);
        for (let x = -halfX - 1; x < halfX + 1.4; x += 1.4) c.quadraticCurveTo(x + 0.7, y - 0.14, x + 1.4, y);
      };
      pen.form(pale, (c) => { edge(c, beach - 0.06); c.lineTo(halfX + 2, beach + 0.4); c.lineTo(-halfX - 1, beach + 0.4); c.closePath(); }, 0);
      pen.form(sand, (c) => { edge(c, beach + 0.04); c.lineTo(halfX + 3, top + tall + 0.02); c.lineTo(-halfX - 1, top + tall + 0.02); c.closePath(); }, 0);

      // ── Palms: crowns at even distances, trunks lean to the left and right and cross
      const gap = 1.72;
      const many = Math.ceil(halfX / gap) + 2;
      const palms = Array.from({ length: many * 2 + 1 }, (_, k) => {
        const i = k - many;
        const own = palmAt(i, tier);
        const [dx, dy, lean, bend, tone, show, showHalf, where] = rolls(own, 8);
        const stream = forkRand(own);
        const odd = wrapIndex(i + tier, 2);
        const crown: Dot = [(i + slide + (dx - 0.5) * 0.24) * gap, top + mix(1.16, 1.36, dy) + (odd ? tall * 0.17 : 0)];
        const way = wrapIndex(i, 4) < 2 ? 1 : -1;
        const foot: Dot = [crown[0] + (odd ? 1 : -1) * way * mix(0.5, 1.7, lean), ground + 0.12 + bend * 0.2];
        const pull: Dot = [foot[0] + (crown[0] - foot[0]) * mix(0.05, 0.25, bend), mix(foot[1], crown[1], 0.55)];
        const at = (t: number): Dot => {
          const [a, b, c] = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
          return [a * foot[0] + b * pull[0] + c * crown[0], a * foot[1] + b * pull[1] + c * crown[1]];
        };
        return { i, own, stream, crown, foot, at, tone, show, showHalf, where, bark: barks[wrapIndex(i * 2 + tier, 3)], nut: nuts[wrapIndex(i + tier, 3)] };
      }).filter(({ crown, foot }) => Math.min(crown[0], foot[0]) < halfX + 1.8 && Math.max(crown[0], foot[0]) > -halfX - 1.8);

      for (const { at, bark, foot } of palms) {
        pen.disc(withAlpha(ink, 0.18), foot[0] + 0.2, foot[1] + 0.02, 0.5, 0.08);
        const steps = 12;
        const half = (t: number) => 0.2 - 0.09 * t + 0.09 * Math.max(0, 1 - t * 9);
        const dots = Array.from({ length: steps + 1 }, (_, k) => at(k / steps));
        const rim = (s: number): Dot[] => dots.map(([x, y], k) => {
          const [a, b] = [at(Math.max(0, k / steps - 0.02)), at(Math.min(1, k / steps + 0.02))];
          const run = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const w = half(k / steps) * s;
          return [x - ((b[1] - a[1]) / run) * w, y + ((b[0] - a[0]) / run) * w];
        });
        const [l, r] = [rim(1), rim(-1)];
        const trace = (c: Ctx) => {
          for (const [x, y] of l) c.lineTo(x, y);
          for (const [x, y] of [...r].reverse()) c.lineTo(x, y);
          c.closePath();
        };
        pen.form(bark, trace);
        pen.clip(trace, () => {
          const rings = 24;
          for (let k = 0; k <= rings; k++) {
            const t = k / rings;
            const [here, next] = [at(t), at(Math.min(1, t + 0.02))];
            const run = Math.hypot(next[0] - here[0], next[1] - here[1]) || 1;
            const [ux, uy] = [(next[0] - here[0]) / run, (next[1] - here[1]) / run];
            const w = half(t) * 1.1;
            const across = (s: number, up: number): Dot => [here[0] - uy * w * s + ux * up, here[1] + ux * w * s + uy * up];
            pen.curve(k % 2 ? deep(look, bark, 0.42) : light(look, bark, 0.4), k % 2 ? 0.05 : 0.036, [across(-1, 0.05), across(0, -0.03), across(1, 0.05)]);
          }
        });
        for (const s of [-0.24, -0.08, 0.1, 0.26]) pen.line(greens[1], 0.03, [foot[0] + s, foot[1] + 0.03], [foot[0] + s * 1.5, foot[1] - 0.14]);
      }

      // ── Halfway up
      for (const { i, stream, at, showHalf, where, nut, crown, foot } of palms) {
        const own = forkRand(stream);
        if (showHalf > harvest * 0.82) continue;
        const t = mix(0.27, 0.47, where);
        const [here, next] = [at(t), at(t + 0.05)];
        const angle = Math.atan2(next[0] - here[0], -(next[1] - here[1]));
        const kind = wrapIndex(i * 5 + tier * 3 + Math.floor(turnHalf * HALFWAY.length), HALFWAY.length);
        pen.at(here[0], here[1], 0.98, (p) => HALFWAY[kind]({ pen: p, tint, guest: guestOf(own), nut, drop: 0 }), angle, crown[0] > foot[0]);
      }

      // ── Crowns
      for (const { i, own, stream, crown, show, nut, foot } of [...palms].sort((a, b) => a.crown[1] - b.crown[1])) {
        const leaves = forkRand(own);
        const guest = guestOf(forkRand(stream));
        const turns = rolls(leaves, 13);
        const busy = show < harvest * 1.05;
        pen.at(crown[0], crown[1], 1, (p) => {
          const count = 11;
          for (const back of [true, false]) for (let k = 0; k < count; k++) {
            if (back !== (k % 2 === 0)) continue;
            const angle = mix(-Math.PI - 0.62, 0.62, k / (count - 1)) + (turns[k] - 0.5) * 0.16;
            const flat = Math.abs(Math.cos(angle));
            leaf(p, back ? greens[0] : greens[1 + wrapIndex(k >> 1, 2)], angle, mix(1.18, 1.42, turns[(k + 3) % 13]) * (back ? 1.04 : 0.96), 0.08 + flat * 0.42);
          }
          const bunch = 2 + Math.round(harvest * 4);
          for (const s of [-1, 1]) for (let k = 0; k < bunch; k++) coconut(p, k % 3 === 2 ? light(look, nut, 0.2) : nut, s * (0.18 + (k % 3) * 0.17), 0.12 + Math.floor(k / 3) * 0.18 + (k % 3 === 1 ? 0.07 : 0), 0.125);
          p.ball(greens[1], 0, 0.0, 0.17, 0.13);
          if (!busy) return;
          const kind = wrapIndex(i * 3 + tier * 5 + Math.floor(turnTop * TOP.length), TOP.length);
          // A rope with a basket, on the side where the trunk is not
          if (kind % 3 === 1) {
            const s = foot[0] > crown[0] ? -1 : 1;
            const low = 1.1 + turns[11] * 0.9;
            p.line(tint(38, 0.66), 0.03, [s * 0.62, -0.1], [s * 0.62, low]);
            for (const k of [-0.2, 0.2]) p.line(tint(38, 0.66), 0.02, [s * 0.62, low - 0.22], [s * 0.62 + k, low + 0.02]);
            p.at(s * 0.62, low, 1, (q) => basket(q, tint, nut, 0.22));
          }
          TOP[kind]({ pen: p, tint, guest, nut, drop: ground + 0.02 - crown[1] });
        });
      }

      // ── On the sand
      for (let i = Math.floor(-halfX / 1.5) - 1; i <= halfX / 1.5 + 1; i++) {
        const own = sandAt(i, tier);
        const [show, dx, flip, dy, stone] = rolls(own, 5);
        const guest = guestOf(forkRand(own));
        const x = (i + 0.5 + (dx - 0.5) * 0.3) * 1.5;
        for (const s of [0.2, 0.62]) pen.curve(deep(look, sand, 0.16), 0.018, [[x + s, ground + 0.24 - s * 0.6 + stone * 0.2], [x + s + 0.18, ground + 0.21 - s * 0.6 + stone * 0.2], [x + s + 0.36, ground + 0.24 - s * 0.6 + stone * 0.2]]);
        if (show > 0.12 + shore * 0.78) continue;
        const y = ground + 0.14 + dy * 0.16;
        pen.disc(withAlpha(ink, 0.2), x + 0.05, y, 0.34, 0.05);
        const kind = wrapIndex(i * 3 + tier * 2 + Math.floor(turnBelow * BELOW.length), BELOW.length);
        pen.at(x, y, 0.94, (p) => BELOW[kind]({ pen: p, tint, guest, nut: nuts[wrapIndex(i, 3)], drop: 0 }), 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
