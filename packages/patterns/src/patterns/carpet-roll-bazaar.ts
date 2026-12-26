import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rollSize', label: 'Roll Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play (plain to wild)', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'hall', label: 'Hall (quiet to crowded)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Cloth ─────────

/** Leads from the plane of a cloth to the picture, so that a print bends with the cloth */
type Lay = (s: number, t: number) => Dot;
const PRINTS = 13;

/** Adds a shape to the path. Its edges are bent by the cloth. */
function traceOn(ctx: Ctx, lay: Lay, points: readonly Dot[], steps = 2) {
  points.forEach((from, i) => {
    const to = points[(i + 1) % points.length];
    for (let k = 0; k < steps; k++) {
      const spot = lay(...between(from, to, k / steps));
      if (i + k === 0) ctx.moveTo(...spot);
      else ctx.lineTo(...spot);
    }
  });
  ctx.closePath();
}

/** A printed or woven cloth of `wide` by `long` squares, drawn over a base that is already there */
function drawPrint(pen: Pen, kind: number, colors: readonly string[], lay: Lay, wide: number, long: number) {
  const { ctx } = pen;
  const shapes = (color: string, trace: (add: (...points: Dot[]) => void) => void) => {
    ctx.beginPath();
    trace((...points) => traceOn(ctx, lay, points));
    ctx.fillStyle = color;
    ctx.fill();
  };
  const round = (s: number, t: number, r: number, corners = 8, inner = 1): Dot[] => Array.from({ length: corners }, (_, i) => polar(i % 2 ? r * inner : r, (i / corners) * TAU - Math.PI / 2, s, t));
  const [a, b, c] = [colors[0], colors[1 % colors.length], colors[2 % colors.length]];
  const cells = (use: (i: number, j: number) => void, step = 1) => {
    for (let j = 0; j < long / step; j++) for (let i = 0; i < wide / step; i++) use(i, j);
  };
  if (kind === 0) for (let j = 0; j < long; j++) shapes([a, b, c][j % 3], (add) => add([0, j + 0.12], [wide, j + 0.12], [wide, j + (j % 3 ? 0.42 : 0.68)], [0, j + (j % 3 ? 0.42 : 0.68)]));
  else if (kind === 1) for (let i = 0; i < wide * 2; i++) shapes([a, b][i % 2], (add) => {
    for (let j = 0; j < long; j++) add([i / 2 + 0.06, j], [i / 2 + (i % 2 ? 0.2 : 0.34), j], [i / 2 + (i % 2 ? 0.2 : 0.34), j + 1.02], [i / 2 + 0.06, j + 1.02]);
  });
  else if (kind === 2) shapes(a, (add) => cells((i, j) => (i + j) % 2 && add([i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1])));
  else if (kind === 3) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add(...round(i + 0.5, j + 0.5, k ? 0.2 : 0.32))));
  else if (kind === 4) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => {
    const r = k ? 0.24 : 0.5;
    add([i + 0.5, j + 0.5 - r], [i + 0.5 + r, j + 0.5], [i + 0.5, j + 0.5 + r], [i + 0.5 - r, j + 0.5]);
  }));
  else if (kind === 5) for (let j = -1; j < long; j++) shapes([a, b, c][wrap(j, 3)], (add) => {
    for (let i = 0; i < wide; i++) add([i, j + 0.5], [i + 0.5, j], [i + 1, j + 0.5], [i + 1, j + 0.92], [i + 0.5, j + 0.42], [i, j + 0.92]);
  });
  else if (kind === 6) cells((i, j) => {
    const k = (i * 5 + j * 3 + ((i * j) % 4)) % 4;
    if (k < 3) shapes([a, b, c][k], (add) => add([i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]));
    shapes([b, c, a, a][k], (add) => (k % 2 ? add(...round(i + 0.5, j + 0.5, 0.26)) : add([i + 0.2, j + 0.2], [i + 0.8, j + 0.8], [i + 0.2, j + 0.8])));
  });
  else if (kind === 7) for (const [k, r] of [[0, 0.5], [1, 0.3], [2, 0.13]]) shapes([a, b, c][k], (add) => cells((i, j) => {
    const x = i + (j % 2 ? 0.5 : 0);
    add(...Array.from({ length: 7 }, (_, n) => polar(r, (n / 6) * Math.PI, x + 0.5, j + 0.1)));
  }));
  else if (kind === 8) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add([i + 0.08, j + 0.9], [i + 0.5, j + 0.12], [i + 0.92, j + 0.9])));
  else if (kind === 9) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => {
    if ((i + j) % 2 !== k) return;
    for (const t of [0.12, 0.42, 0.72]) add(...((k ? [[i + 0.08, j + t], [i + 0.92, j + t], [i + 0.92, j + t + 0.17], [i + 0.08, j + t + 0.17]] : [[i + t, j + 0.08], [i + t + 0.17, j + 0.08], [i + t + 0.17, j + 0.92], [i + t, j + 0.92]]) as Dot[]));
  }));
  else if (kind === 10) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add(...round(i + 0.5, j + 0.5, 0.44, 10, 0.45))));
  else if (kind === 11) for (const side of [-1, 1]) shapes(side < 0 ? a : b, (add) => cells((i, j) => {
    const x = i + 0.5;
    add([x, j + 0.95], [x + side * 0.12, j + 0.5], [x + side * 0.42, j + 0.12], [x + side * 0.4, j + 0.6]);
  }));
  else {
    for (let j = 0; j < long; j++) shapes(withAlpha(a, 0.62), (add) => add([0, j + 0.1], [wide, j + 0.1], [wide, j + 0.56], [0, j + 0.56]));
    for (let i = 0; i < wide; i++) shapes(withAlpha(a, 0.62), (add) => {
      for (let j = 0; j < long; j++) add([i + 0.1, j], [i + 0.56, j], [i + 0.56, j + 1.02], [i + 0.1, j + 1.02]);
    });
    for (let j = 0; j < long; j++) shapes(b, (add) => add([0, j + 0.74], [wide, j + 0.74], [wide, j + 0.84], [0, j + 0.84]));
    for (let i = 0; i < wide; i++) shapes(b, (add) => {
      for (let j = 0; j < long; j++) add([i + 0.74, j], [i + 0.84, j], [i + 0.84, j + 1.02], [i + 0.74, j + 1.02]);
    });
  }
}

// ── Carpets ─────────

interface Design {
  ground: string;
  field: string;
  inks: readonly string[];
  border: number;
  print: number;
  /** What lies in the middle, 0 is nothing */
  medal: number;
  /** Has a pattern all over */
  rich: boolean;
}

/** A carpet of `w` by `h`. `lay` leads from it (0 to 1 both ways) to the picture, so that it can lie, hang and fold. */
function drawCarpet(pen: Pen, design: Design, lay: Lay, w: number, h: number, fringe = true) {
  const { ctx, look } = pen;
  const { ground, field, inks, border, print, medal, rich } = design;
  const edge = Math.min(0.17, w * 0.13, h * 0.2);
  const [bs, bt] = [edge / w, edge / h];
  const quad = (s0: number, t0: number, s1: number, t1: number): Dot[] => [[s0, t0], [s1, t0], [s1, t1], [s0, t1]];
  const shapes = (color: string, all: readonly (readonly Dot[])[], steps = 1) => {
    if (all.length === 0) return;
    ctx.beginPath();
    for (const points of all) traceOn(ctx, lay, points, steps);
    ctx.fillStyle = color;
    ctx.fill();
  };
  if (fringe) for (const [t, by] of [[0, 0.04], [1, -0.04]]) for (let i = 0; i <= w / 0.075; i++) {
    const s = Math.min(1, 0.012 + (i * 0.075) / w);
    const [a, b] = [lay(s, t), lay(s, t + by)];
    const far = Math.max(0.001, Math.hypot(a[0] - b[0], a[1] - b[1]));
    pen.line(look.pale, 0.02, a, [a[0] + ((a[0] - b[0]) / far) * 0.075, a[1] + ((a[1] - b[1]) / far) * 0.075]);
  }
  pen.form(ground, (c) => traceOn(c, lay, quad(0, 0, 1, 1), 10));
  // The border goes round in small squares
  const [nx, ny] = [Math.max(3, Math.round(w / edge)), Math.max(3, Math.round(h / edge))];
  const parts: Dot[][][] = [[], []];
  const cell = (i: number, j: number, k: number, inward: number) => {
    const at = (x: number, y: number): Dot => {
      const [px, py] = inward === 0 ? [x, y] : inward === 1 ? [1 - y, x] : inward === 2 ? [1 - x, 1 - y] : [y, 1 - x];
      return [((i + 0.5) / nx) + (px - 0.5) * bs * 0.8, ((j + 0.5) / ny) + (py - 0.5) * bt * 0.8];
    };
    const own = parts[k % 2];
    if (border === 0) own.push([at(0, 0), at(1, 0), at(0.5, 1)]);
    else if (border === 1) own.push([at(0.5, 0), at(1, 0.5), at(0.5, 1), at(0, 0.5)]);
    else if (border === 2) own.push(Array.from({ length: 8 }, (_, n) => at(0.5 + Math.cos((n / 8) * TAU) * 0.38, 0.5 + Math.sin((n / 8) * TAU) * 0.38)));
    else if (border === 3) own.push([at(0.05, 0.05), at(0.95, 0.05), at(0.95, 0.95), at(0.05, 0.95)]);
    else if (border === 4) own.push(k % 2 ? [at(-0.1, 0), at(1.1, 0), at(0.5, 1)] : [at(-0.1, 1), at(1.1, 1), at(0.5, 0)]);
    else own.push([at(0, 0), at(1, 0), at(1, 0.34), at(0.78, 0.34), at(0.78, 0.67), at(0.62, 0.67), at(0.62, 1), at(0.38, 1), at(0.38, 0.67), at(0.22, 0.67), at(0.22, 0.34), at(0, 0.34)]);
  };
  for (let i = 0; i < nx; i++) {
    cell(i, 0, i, 0);
    cell(i, ny - 1, i + ny, 2);
  }
  for (let j = 1; j < ny - 1; j++) {
    cell(0, j, j, 3);
    cell(nx - 1, j, j + nx, 1);
  }
  if (rich) for (const k of [0, 1]) shapes(inks[k], parts[k]);
  const [gs, gt] = [bs * 1.02, bt * 1.02];
  shapes(rich ? inks[2] : inks[0], [quad(gs, gt, 1 - gs, 1 - gt)], 10);
  const [fs, ft] = [bs * 1.24, bt * 1.24];
  shapes(field, [quad(fs, ft, 1 - fs, 1 - ft)], 10);
  const [inW, inH] = [w - edge * 2.48, h - edge * 2.48];
  if (rich) {
    const [wide, long] = [Math.max(3, Math.round(inW / 0.19)), Math.max(2, Math.round(inH / 0.19))];
    drawPrint(pen, print, inks, (s, t) => lay(fs + (s / wide) * (1 - fs * 2), ft + (Math.min(t, long) / long) * (1 - ft * 2)), wide, long);
  }
  // Shapes in the middle, in steps like all knotted things
  const step = Math.min(inW, inH) * 0.5;
  const ring = (x: number, y: number, r: number, corners: number, inner = 1): Dot[] => Array.from({ length: corners }, (_, n) => {
    const [dx, dy] = polar(n % 2 ? r * inner : r, (n / corners) * TAU);
    return [0.5 + (x + dx) / w, 0.5 + (y + dy) / h];
  });
  const middle = (x: number, r: number) => {
    const [corners, inner] = medal === 1 ? [4, 1] : medal === 2 ? [16, 0.72] : [8, 1];
    for (const [n, color] of [ground, inks[0], field, inks[1]].entries()) shapes(color, [ring(x, 0, r * (1 - n * 0.24), corners, inner)], 3);
  };
  if (medal > 0 && medal < 4) {
    middle(0, step * 0.9);
    if (inW > inH * 1.7) for (const side of [-1, 1]) middle(side * inW * 0.33, step * 0.55);
  }
}
/** Straight up on the wall, or held by two people */
const flat = (x: number, y: number, w: number, h: number, wave = 0): Lay => (s, t) => [x + s * w, y + t * h + Math.sin(s * 9) * wave * t];
/** On the floor, wider towards us, with small waves */
const lying = (x: number, y: number, w: number, h: number, wave = 0): Lay => (s, t) => [x + (s - 0.5) * w * (0.86 + t * 0.14) + (t - 0.5) * 0.1, y - (1 - t) * h - Math.max(0, Math.sin(s * 7 + 1)) * wave];

function drawSpiral(pen: Pen, { ground, field, inks }: Design, x: number, y: number, r: number, squash = 1, turn = 0) {
  pen.ball(field, x, y, r, r * squash);
  const points = Array.from({ length: 46 }, (_, i): Dot => {
    const [dx, dy] = polar(r * (0.95 - (i / 45) * 0.88), turn + (i / 45) * TAU * 3.1);
    return [x + dx, y + dy * squash];
  });
  pen.line(distinct(field, [ground, inks[0], inks[1]], 80), r * 0.15, ...points);
}
/** Lies on the floor, its end towards us */
function lyingRoll(pen: Pen, design: Design, x: number, y: number, r: number, [dx, dy]: Dot, turn = 0) {
  pen.limb(design.ground, [[x + dx, y + dy], [x, y]], [r * 0.96, r]);
  const far = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / far, dx / far];
  for (const [n, t] of [0.3, 0.42, 0.72, 0.84].entries()) {
    const [cx, cy] = [x + dx * t, y + dy * t];
    pen.curve(design.inks[n % 2], r * 0.12, [[cx + nx * r * 0.95, cy + ny * r * 0.95], [cx + (dx / far) * r * 0.45, cy + (dy / far) * r * 0.45], [cx - nx * r * 0.95, cy - ny * r * 0.95]]);
  }
  drawSpiral(pen, design, x, y, r, 1, turn);
}
/** Stands like a column. `y` is the floor. */
function standingRoll(pen: Pen, design: Design, x: number, y: number, r: number, high: number, k: number) {
  const body = (c: Ctx) => {
    c.moveTo(x - r, y - high);
    c.lineTo(x - r, y);
    c.quadraticCurveTo(x, y + r * 0.5, x + r, y);
    c.lineTo(x + r, y - high);
    c.closePath();
  };
  const band = (color: string, from: number, to: number) => pen.form(color, (c) => {
    c.moveTo(x - r, y - from);
    c.quadraticCurveTo(x, y - from + r * 0.5, x + r, y - from);
    c.lineTo(x + r, y - to);
    c.quadraticCurveTo(x, y - to + r * 0.5, x - r, y - to);
    c.closePath();
  }, 0);
  pen.form(design.ground, body);
  pen.clip(body, () => {
    for (let t = 0.12, n = k; t < high; n++) {
      const tall = 0.1 + (n % 3) * 0.06;
      if (n % 3 !== 1) band(design.inks[n % 2], t, t + tall);
      else if (design.rich) for (let i = 0; i < 5; i++) {
        const [px, bend] = [x + ((i - 2) / 2.2) * r, (1 - ((i - 2) / 2.2) ** 2) * r * 0.25];
        pen.facet(design.inks[2], [px, y - t - tall * 1.05 + bend], [px + r * 0.2, y - t - tall * 0.5 + bend], [px, y - t + bend], [px - r * 0.2, y - t - tall * 0.5 + bend]);
      }
      t += tall + 0.05 + (n % 2) * 0.05;
    }
    pen.flat(withAlpha(pen.look.ink, 0.2), x + r * 0.45, y - high, r, high + r);
    pen.flat(withAlpha(pen.look.pale, 0.16), x - r * 0.75, y - high, r * 0.36, high + r);
  });
  const rope = y - high * 0.72;
  pen.curve(pen.look.pale, 0.026, [[x - r, rope], [x, rope + r * 0.27], [x + r, rope]]);
  drawSpiral(pen, design, x, y - high, r, 0.36, k);
}
/** Folded carpets on top of each other */
function pile(pen: Pen, designs: readonly Design[], x: number, y: number, w: number, k: number) {
  designs.forEach((design, n) => {
    const [dx, tall] = [Math.sin(n * 2.4 + k) * 0.05, 0.13];
    const top = y - (n + 1) * tall;
    for (let i = 0; i < 4; i++) pen.line(pen.look.pale, 0.016, [x + dx + w / 2 - 0.02, top + 0.03 + i * 0.025], [x + dx + w / 2 + 0.06, top + 0.035 + i * 0.025]);
    pen.box(design.ground, x + dx - w / 2, top, w, tall, [0.06, 0.02, 0.02, 0.06]);
    pen.line(deep(pen.look, design.ground, 0.4), 0.014, [x + dx - w / 2 + 0.07, top + tall / 2], [x + dx + w / 2, top + tall / 2]);
    for (let i = 0; i < 7; i++) pen.disc(design.inks[i % 2], x + dx - w * 0.36 + i * w * 0.13, top + tall * 0.26, 0.026, 0.022);
  });
}
/** Rolls that lie on each other, the largest number below */
function hill(pen: Pen, design: (k: number) => Design, x: number, y: number, r: number, rows: number, by: Dot, k: number) {
  for (let row = 0; row < rows; row++) for (let i = 0; i < rows - row; i++) {
    lyingRoll(pen, design(k + row * 3 + i), x + (i - (rows - row - 1) / 2) * r * 2.04, y - r - row * r * 1.76, r, by, k + row * 2 + i * 1.7);
  }
}

// ── What goes on in the hall. A bay is 3.3 wide with its middle at x = 0; people stand on y = 0 or a little higher. ─────────

interface Bay {
  pen: Pen;
  look: Look;
  people: readonly Wear[];
  design: (k: number) => Design;
  /** Size of the rolls */
  size: number;
  k: number;
}
const WALK: Pose = { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-0.15, -0.5], [0.17, -0.52]], feet: [[-0.13, -0.01], [0.13, 0]], face: 0.5, arms: [-1, -1], legs: [-1, -1] };
const CROSS_LEGGED: Pose = { hip: [0, -0.09], neck: [0, -0.42], hands: [[-0.17, -0.14], [0.17, -0.14]], feet: [[0.1, -0.0], [-0.1, 0.01]], face: 0, arms: [1, -1], legs: [1, -1] };
const grown = (wear: Wear): Wear => ({ ...wear, child: false });
const young = (look: Look, wear: Wear, cut: Wear['cut'] = 'trousers'): Wear => ({ ...wear, cut, child: true, beard: 0, style: wear.style === 6 ? 4 : wear.style, hair: wear.hair === look.hairs[5] ? look.hairs[0] : wear.hair });
const person = (pen: Pen, x: number, y: number, wear: Wear, pose: Pose, extra?: Extras, mirror = false, size = 1) => {
  pen.disc(withAlpha(pen.look.ink, 0.2), x, y + 0.01, 0.24 * size, 0.06 * size);
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);
};
const glass = (pen: Pen, x: number, y: number) => {
  pen.blob(withAlpha(pen.look.pale, 0.9), [[x - 0.03, y - 0.09], [x + 0.03, y - 0.09], [x + 0.018, y - 0.05], [x + 0.028, y], [x - 0.028, y], [x - 0.018, y - 0.05]], 0.012);
  pen.disc(near(pen.look, 20, 0.45), x, y - 0.03, 0.02, 0.022);
};

type Scene = (bay: Bay) => void;
const SCENES: readonly Scene[] = [
  // One carpet comes down the stairs on its own
  ({ pen, look, people, design, size, k }) => {
    const stone = lerpColor(look.night ? lerpColor(look.ink, look.pale, 0.42) : look.pale, near(look, 30, 0.6), 0.25);
    const steps = 9;
    const at = (t: number): Dot => [mix(0.62, 1.12, t), mix(-2.15, -0.42, t)];
    for (let i = 0; i < steps; i++) {
      const [[half, y], [, y2]] = [at(i / steps), at((i + 1) / steps)];
      pen.box(i % 2 ? stone : lerpColor(stone, look.ink, 0.06), -half - 0.04, y, half * 2 + 0.08, (y2 - y) * 0.45, 0.01, 0.016);
      pen.flat(lerpColor(stone, look.ink, 0.32), -half, y + (y2 - y) * 0.45, half * 2, (y2 - y) * 0.58);
    }
    const runner = design(k);
    const lay: Lay = (s, t) => [(s - 0.5) * at(t)[0] * 1.24, at(t)[1]];
    drawCarpet(pen, runner, lay, 1.05, 2.6, false);
    pen.clip((c) => traceOn(c, lay, [[0, 0], [1, 0], [1, 1], [0, 1]], 6), () => {
      for (let i = 0; i < steps; i++) pen.flat(withAlpha(look.ink, 0.24), -1.4, mix(at(i / steps)[1], at((i + 1) / steps)[1], 0.45), 2.8, 0.1);
    });
    const r = 0.2 * size;
    pen.box(runner.ground, -0.76, -0.42 - r, 1.46, r * 2, r * 0.3);
    for (const [n, x] of [-0.66, -0.5, -0.12, 0.04, 0.4, 0.56].entries()) pen.flat(runner.inks[n % 2], x, -0.41 - r, 0.07, r * 2 - 0.02);
    pen.flat(withAlpha(look.ink, 0.2), -0.75, -0.42 + r * 0.35, 1.44, r * 0.6);
    pen.ball(runner.field, 0.72, -0.42, r * 0.42, r);
    drawSpiral(pen, runner, 0.72, -0.42, r * 0.98, 1, 0);
    person(pen, 0.42, -0.02, grown(people[0]), posed({ hip: [0, -0.62], neck: [0.03, -0.93], hands: [[-0.26, -1.16], [0.3, -1.14]], feet: [[-0.2, -0.38], [0.22, -0.3]], face: 0.3, arms: [1, -1], legs: [1, -1] }), { mood: 'open' });
    person(pen, -0.78, -0.62, young(look, people[1]), posed({ hands: [[-0.22, -0.92], [0.22, -0.96]], feet: [[-0.15, -0.02], [0.13, -0.06]] }, WALK), { mood: 'laugh' }, false, 0.72);
  },
  // Rolls like columns, and one who carries another
  ({ pen, look, people, design, size, k }) => {
    for (const [n, [x, h]] of ([[-0.95, 1.62], [-0.5, 1.9], [0.0, 1.5], [0.5, 1.8], [0.98, 1.4]] as const).entries()) standingRoll(pen, design(k + n), x, -0.55, 0.23 * size, h, k + n);
    for (const [n, [x, h]] of ([[-0.72, 1.05], [-0.24, 0.88]] as const).entries()) standingRoll(pen, design(k + n + 5), x, -0.3, 0.21 * size, h, k + n + 2);
    pen.disc(withAlpha(look.ink, 0.2), 0.62, 0, 0.3, 0.07);
    pen.at(0.62, 0, 1, (p) => {
      p.at(0.0, -0.94, 1, (q) => {
        q.box(design(k + 8).ground, -0.72, -0.13, 1.42, 0.26, 0.05);
        for (const [n, x] of [-0.56, -0.42, 0.28, 0.42].entries()) q.flat(design(k + 8).inks[n % 2], x, -0.125, 0.07, 0.25);
        drawSpiral(q, design(k + 8), 0.72, 0, 0.13, 1, 1);
      }, -0.12);
      drawPerson(p, grown(people[0]), posed({ hands: [[-0.17, -0.94], [0.17, -0.98]], neck: [0.02, -0.76], arms: [1, -1] }, WALK), { mood: 'calm' });
    });
    // Somebody plays hide and seek
    pen.at(-0.48, -0.86, 0.1, (h) => drawHead(h, young(look, people[1]), 0.5, false, 'laugh'), 0.25, false, 0.13);
    for (const y of [-0.62, -0.5]) pen.ball(people[1].skin, -0.5, y, 0.036, 0.03);
  },
  // A hill of rolls, and a king of the hill
  ({ pen, look, people, design, size, k }) => {
    const r = 0.27 * size;
    hill(pen, design, 0.06, -0.12, r, 4, [0.34, -0.3], k);
    const top = -0.12 - r * 2 - r * 1.76 * 3;
    pen.at(0.08, top + 0.03, 0.92, (p) => drawPerson(p, young(look, people[0]), posed({ hip: [0, -0.06], neck: [0, -0.38], hands: [[-0.24, -0.62], [0.24, -0.62]], feet: [[-0.13, 0.22], [0.14, 0.22]], arms: [-1, 1], legs: [1, -1] }), { mood: 'laugh', hat: (h) => {
      h.poly(near(look, 46, 0.72), [[-0.7, -0.66], [-0.8, -1.5], [-0.35, -1.1], [0, -1.6], [0.35, -1.1], [0.8, -1.5], [0.7, -0.66]]);
    } }));
    person(pen, -1.18, -0.02, grown(people[1]), posed({ hands: [[-0.14, -0.42], [0.24, -0.9]], face: 0.6, arms: [1, -1] }), { mood: 'open' });
  },
  // This customer has been sitting here for a week
  ({ pen, look, people, design, k }) => {
    drawCarpet(pen, design(k), lying(0, 0.02, 2.5, 0.56), 2.4, 1.1);
    pen.at(-0.2, -0.24, 1.08, (p) => {
      p.ball(design(k + 2).ground, 0, -0.03, 0.34, 0.1);
      drawPerson(p, { ...grown(people[0]), beard: 2, cut: 'trousers' }, posed({ hands: [[-0.18, -0.16], [0.17, -0.36]] }, CROSS_LEGGED), { mood: 'closed', held: [null, (q) => glass(q, 0.0, -0.01)] });
    });
    // Seven days of tea
    for (let i = 0; i < 7; i++) glass(pen, 0.3 + (i % 4) * 0.1 + (i > 3 ? 0.05 : 0), -0.2 + (i > 3 ? 0.08 : 0));
    person(pen, 0.98, -0.16, grown(people[1]), posed({ hands: [[-0.26, -0.64], [0.2, -0.66]], face: -0.5, arms: [1, -1] }), { mood: 'sour', torso: (t) => t.line(near(look, 46, 0.75), 0.022, [-0.05, 0.02], [0, 0.2], [0.05, 0.02]) });
    pen.at(-1.02, -0.1, 1, (p) => {
      pile(p, [design(k + 4), design(k + 5), design(k + 6)], 0, 0, 0.62, k);
      catAt(p, distinct(design(k + 6).ground, [near(look, 28, 0.6), look.pale, look.ink], 90), 0, -0.38, 0.62, true);
    });
  },
  // Two show it, nobody can see them
  ({ pen, look, people, design, k }) => {
    for (const [n, x] of [-0.78, 0.78].entries()) pen.at(x, -0.18, 1, (p) => drawPerson(p, grown(people[n]), posed({ hands: [[-0.1, -0.96], [0.1, -0.96]], arms: [-1, 1] }), { mood: n ? 'calm' : 'smile' }));
    drawCarpet(pen, design(k), flat(-1.06, -1.16, 2.12, 0.94, 0.02), 2.12, 0.94);
    for (const [n, x] of [-0.9, -0.66, 0.66, 0.9].entries()) for (const dx of [-0.024, 0, 0.024]) pen.ball(people[n > 1 ? 1 : 0].skin, x + dx, -1.14, 0.018, 0.034, 0, 0.012);
    person(pen, 0.2, 0.06, { ...grown(people[2]), cut: 'coat' }, posed({ hands: [[-0.12, -0.44], [0.13, -0.7]], back: true }), { hat: (h) => {
      h.ball(distinct(people[2].hair, [design(k + 3).ground, look.pale], 60), 0, -0.6, 1.4, 0.34);
      h.blob(distinct(people[2].hair, [design(k + 3).ground, look.pale], 60), [[-0.82, -0.6], [-0.7, -1.3], [0.7, -1.3], [0.82, -0.6]]);
    } });
  },
  // Tea is brought over peaks of wool
  ({ pen, look, people, design, k }) => {
    const wool = [look.pale, design(k).ground, design(k + 1).ground, lerpColor(look.pale, near(look, 40, 0.6), 0.35)];
    for (const [n, [x, h, w]] of ([[-0.85, 0.8, 0.62], [0.75, 0.72, 0.7], [-0.05, 1.12, 0.72]] as const).entries()) {
      const points = Array.from({ length: 13 }, (_, i): Dot => {
        const a = Math.PI + (i / 12) * Math.PI;
        return [x + Math.cos(a) * w * (1 + (i % 2) * 0.09), -0.1 + Math.sin(a) * h * (1 + (i % 2) * 0.07)];
      });
      const base = wool[(n + 1) % 4];
      pen.blob(base, [...points, [x + w * 0.9, 0], [x - w * 0.9, 0]]);
      for (let i = 0; i < 9; i++) pen.arc(deep(look, base, 0.3), 0.022, x - w * 0.55 + (i % 3) * w * 0.55 + (i > 5 ? 0.06 : 0), -0.2 - Math.floor(i / 3) * h * 0.26, 0.09, Math.PI * 1.1, TAU * 0.98);
    }
    person(pen, -0.02, -1.14, grown(people[0]), posed({ hands: [[-0.26, -0.72], [0.23, -0.9]], arms: [1, 1] }, WALK), { mood: 'smile' });
    pen.at(0.26, -2.07, 1, (p) => {
      p.ball(near(look, 46, 0.7), 0, 0, 0.26, 0.05);
      for (const x of [-0.16, -0.05, 0.17]) glass(p, x, -0.01);
      p.blob(near(look, 46, 0.8), [[0.02, -0.03], [0.0, -0.16], [0.06, -0.24], [0.13, -0.16], [0.11, -0.03]]);
      p.curve(near(look, 46, 0.8), 0.022, [[0.0, -0.12], [-0.06, -0.14], [-0.08, -0.21]]);
    });
    person(pen, -1.12, 0.03, young(look, people[1], 'dress'), posed({ hands: [[-0.1, -0.5], [0.26, -0.88]], face: 0.5 }), { mood: 'open' }, false, 0.78);
    person(pen, 0.98, 0.02, grown(people[2]), posed({ hands: [[0.02, -0.26], [0.2, -0.3]], hip: [0, -0.24], neck: [0, -0.56], feet: [[-0.18, 0], [-0.06, 0.02]], face: -0.4, arms: [-1, -1], legs: [1, 1] }), { mood: 'closed' });
  },
  // The cat has claws and an opinion
  ({ pen, look, people, design, k }) => {
    const hung = design(k);
    pen.line(near(look, 28, 0.36), 0.06, [-1.0, -1.98], [0.72, -1.98]);
    drawCarpet(pen, hung, flat(-0.88, -1.94, 1.46, 1.5, 0.015), 1.46, 1.5);
    const fur = distinct(hung.ground, [near(look, 28, 0.62), look.pale, look.ink], 100);
    // Threads hang out where the claws have been
    for (const x of [0.28, 0.36, 0.44]) pen.line(distinct(hung.field, [look.ink, look.pale], 80), 0.022, [x, -1.24], [x - 0.02, -0.86]);
    pen.at(0.52, -0.1, 1.15, (p) => {
      p.limb(fur, [[0.14, -0.06], [0.34, -0.12], [0.4, -0.4]], [0.05, 0.05, 0.03]);
      for (const x of [-0.02, 0.12]) p.limb(fur, [[x, -0.2], [x + 0.02, 0]], [0.07, 0.05]);
      p.blob(fur, [[-0.06, -0.62], [0.12, -0.58], [0.22, -0.2], [0.14, -0.04], [-0.06, -0.06], [-0.12, -0.34]]);
      for (const [x, y] of [[-0.16, -0.94], [-0.08, -1.02]]) p.limb(fur, [[0.02, -0.56], [(x - 0.02) / 2 - 0.04, -0.76], [x, y]], [0.05, 0.045, 0.042]);
      for (const side of [-1, 1]) p.poly(fur, [[0.06 + side * 0.04, -0.82], [0.06 + side * 0.15, -0.97], [0.06 + side * 0.17, -0.74]]);
      p.ball(fur, 0.06, -0.7, 0.18, 0.155);
      const dark = distinct(fur, [look.ink, look.pale], 90);
      for (const side of [-1, 1]) {
        p.disc(dark, 0.03 + side * 0.07, -0.71, 0.02, 0.026);
        p.line(dark, 0.02, [0.03 + side * 0.03, -0.77], [0.03 + side * 0.11, -0.8]);
        for (const y of [-0.65, -0.62]) p.line(dark, 0.01, [0.03 + side * 0.09, y], [0.03 + side * 0.22, y + (y + 0.635) * 1.4]);
      }
      p.arc(dark, 0.018, 0.03, -0.59, 0.045, 1.2 * Math.PI, 1.8 * Math.PI);
      for (const y of [-0.4, -0.3, -0.2]) p.line(deep(look, fur, 0.35), 0.026, [0.1, y], [0.19, y + 0.03]);
    });
    person(pen, 1.2, -0.02, grown(people[0]), posed({ hands: [[-0.19, -1.0], [0.19, -1.0]], face: -0.3, arms: [-1, 1] }), { mood: 'open' });
    person(pen, -1.12, 0.0, grown(people[1]), posed({ hands: [[0.02, -0.56], [0.08, -0.6]], face: 0.5, arms: [-1, -1] }), { mood: 'laugh' });
  },
  // Out with the moth
  ({ pen, look, people, design, size, k }) => {
    hill(pen, design, -0.95, -0.16, 0.24 * size, 2, [-0.26, -0.26], k + 4);
    const moth = distinct(look.ink, [near(look, 40, 0.8), look.pale], 90);
    pen.at(0.74, -1.62, 1.1, (p) => {
      for (const side of [-1, 1]) {
        p.blob(design(k + 2).ground, [[side * 0.03, 0.02], [side * 0.24, 0.06], [side * 0.26, 0.24], [side * 0.1, 0.2]]);
        p.blob(moth, [[side * 0.03, -0.06], [side * 0.22, -0.28], [side * 0.42, -0.22], [side * 0.36, 0.02], [side * 0.12, 0.1]]);
        p.ball(design(k + 3).ground, side * 0.27, -0.12, 0.065, 0.065, 0, 0.016);
        p.disc(look.pale, side * 0.27, -0.12, 0.026);
        p.curve(look.ink, 0.018, [[side * 0.02, -0.2], [side * 0.05, -0.32], [side * 0.13, -0.36]]);
      }
      p.limb(lerpColor(moth, look.ink, 0.3), [[0, -0.06], [0, 0.2]], [0.06, 0.035]);
      p.ball(lerpColor(moth, look.ink, 0.15), 0, -0.14, 0.085, 0.08);
      for (const side of [-1, 1]) p.disc(look.ink, side * 0.03, -0.15, 0.014, 0.02);
      p.arc(look.ink, 0.012, 0, -0.1, 0.025, 1.15 * Math.PI, 1.85 * Math.PI);
      // It was allowed to pack a sock
      p.line(near(look, 28, 0.4), 0.02, [0.1, 0.12], [0.34, 0.34]);
      p.ball(design(k + 5).ground, 0.36, 0.36, 0.075, 0.07);
    }, 0.16);
    for (const [r, a] of [[0.6, 2.2], [0.74, 2.35], [0.62, 2.55]]) pen.line(distinct(look.ink, [look.pale], 0), 0.024, polar(r, a, 0.74, -1.62), polar(r + 0.16, a, 0.74, -1.62));
    person(pen, 0.1, -0.02, { ...grown(people[0]), cut: 'dress', beard: 0 }, posed({ hands: [[0.12, -1.0], [0.26, -0.86]], neck: [0.05, -0.78], arms: [-1, -1], face: 0.6, nod: -0.16 }, WALK), { mood: 'sour', held: [null, (q) => {
      q.line(near(look, 34, 0.5), 0.036, [-0.12, 0.26], [0.12, -0.36]);
      q.poly(near(look, 46, 0.72), [[0.06, -0.36], [0.18, -0.32], [0.3, -0.56], [0.06, -0.64]]);
      for (const t of [0.3, 0.6]) q.line(near(look, 34, 0.45), 0.014, [0.08 + t * 0.09, -0.36], [0.08 + t * 0.2, -0.6]);
    }] });
    person(pen, 1.18, 0.0, young(look, people[1], 'skirt'), posed({ hands: [[-0.14, -0.96], [0.15, -0.46]], face: -0.3, nod: -0.2, arms: [1, -1] }), { mood: 'smile' }, false, 0.76);
  },
  // This one is only sold with a rope
  ({ pen, look, people, design, k }) => {
    pen.disc(withAlpha(look.ink, 0.22), -0.1, -0.12, 1.0, 0.13);
    const rug = design(k);
    const lay: Lay = (s, t) => [-0.12 + (s - 0.5) * 2.1 + (t - 0.5) * 0.2, -0.98 + Math.sin(s * 5.6 + 0.5) * 0.09 + (t - 0.5) * 0.42];
    pen.curve(near(look, 40, 0.6), 0.03, [[0.95, -0.98], [1.1, -0.6], [1.12, -0.72]]);
    drawCarpet(pen, rug, lay, 2.0, 0.9);
    pen.at(-0.2, -0.95, 0.95, (p) => drawPerson(p, grown(people[0]), posed({ hands: [[-0.26, -0.5], [0.27, -0.52]], arms: [1, -1] }, CROSS_LEGGED), { mood: 'open' }));
    pen.at(0.32, -0.93, 0.76, (p) => drawPerson(p, young(look, people[2]), posed({ hands: [[-0.2, -0.74], [0.22, -0.76]], arms: [-1, 1] }, CROSS_LEGGED), { mood: 'laugh' }));
    person(pen, 1.22, 0.02, grown(people[1]), posed({ hands: [[-0.1, -0.74], [-0.02, -0.66]], neck: [0.06, -0.77], face: -0.5, arms: [1, 1], legs: [1, 1], feet: [[-0.14, 0], [0.1, 0]] }), { mood: 'calm' });
    for (const x of [-0.95, -0.7, -0.45]) pen.line(look.pale, 0.022, [x, -0.52], [x - 0.02, -0.34]);
  },
  // Knot by knot, it will be ready in spring
  ({ pen, look, people, design, k }) => {
    const wood = near(look, 28, 0.36);
    for (const x of [-0.98, 0.9]) pen.box(wood, x - 0.05, -2.02, 0.12, 1.9, 0.03);
    for (const y of [-1.96, -0.42]) pen.box(wood, -1.1, y, 2.18, 0.12, 0.05);
    for (let i = 0; i < 22; i++) pen.line(look.pale, 0.02, [-0.8 + i * 0.073, -1.84], [-0.8 + i * 0.073, -1.0]);
    drawCarpet(pen, design(k), flat(-0.84, -1.12, 1.62, 0.72), 1.62, 0.72, false);
    for (let i = 0; i < 6; i++) pen.ball(design(k + i).ground, -0.66 + i * 0.27, -1.8, 0.06, 0.09);
    pen.box(wood, -0.72, -0.16, 1.4, 0.08, 0.03);
    for (const x of [-0.6, 0.55]) pen.box(wood, x, -0.1, 0.07, 0.14, 0.01);
    for (const [n, x] of [-0.36, 0.34].entries()) pen.at(x, 0.1, 1, (p) => drawPerson(p, { ...grown(people[n]), cut: n ? 'dress' : 'skirt', beard: 0, style: n ? 1 : 3 }, posed({ hip: [0, -0.3], neck: [0, -0.62], hands: [[-0.2, -0.86], [0.17, -0.92]], feet: [[-0.07, 0], [0.07, 0]], back: true, arms: [-1, 1] })));
    for (const [x, c] of [[-1.12, 1], [1.14, 2], [1.0, 4]]) pen.ball(design(k + c).ground, x, -0.06, 0.1);
  },
  // Rolled up by mistake
  ({ pen, look, people, design, size, k }) => {
    const r = 0.25 * size;
    const y = -0.14 - r;
    for (const [dx, dy] of [[0, 0.03], [0.02, -0.07]]) pen.at(1.02 + dx, y + dy, 1, (p) => {
      p.limb(people[0].low, [[-0.1, 0], [0.18, 0]], [0.055, 0.045]);
      p.ball(people[0].shoe, 0.23, -0.03, 0.04, 0.075);
    });
    person(pen, 0.42, -0.5, grown(people[2]), posed({ hands: [[-0.15, -0.84], [0.17, -0.86]], face: 0.1, arms: [-1, 1] }), { mood: 'open' });
    const own = design(k);
    pen.box(own.ground, -1.0, y - r, 2.02, r * 2, [0.06, 0.12, 0.12, 0.06]);
    for (const [n, x] of [-0.8, -0.64, -0.2, -0.04, 0.4, 0.56, 0.86].entries()) pen.flat(own.inks[n % 2], x, y - r + 0.012, 0.08, r * 2 - 0.024);
    pen.flat(withAlpha(look.ink, 0.2), -1.0, y + r * 0.35, 2.02, r * 0.6);
    drawSpiral(pen, own, -1.0, y, r * 0.99, 1, 2);
    pen.at(-1.06, y - 0.02, 0.125, (h) => drawHead(h, grown(people[0]), -0.3, false, 'open'), -0.35, false, 0.12);
    person(pen, -0.38, 0.06, young(look, people[1]), posed({ hands: [[-0.17, -0.44], [0.16, -0.44]], face: -0.4 }), { mood: 'laugh' }, false, 0.76);
  },
];

function catAt(pen: Pen, color: string, x: number, y: number, size: number, asleep: boolean) {
  pen.at(x, y, size, (p) => {
    const dark = distinct(color, [p.look.ink, p.look.pale], 90);
    p.blob(color, [[-0.4, -0.02], [-0.42, -0.24], [-0.1, -0.36], [0.28, -0.28], [0.4, -0.06], [0.2, 0.02]]);
    p.limb(color, [[0.34, -0.06], [0.1, -0.01], [-0.14, -0.03]], [0.05, 0.05, 0.035]);
    for (const side of [-1, 1]) p.poly(color, [[-0.3 + side * 0.03, -0.38], [-0.3 + side * 0.14, -0.5], [-0.3 + side * 0.15, -0.28]]);
    p.ball(color, -0.3, -0.24, 0.17, 0.145);
    for (const side of [-1, 1]) {
      if (asleep) p.arc(dark, 0.02, -0.32 + side * 0.07, -0.26, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
      else p.disc(dark, -0.32 + side * 0.07, -0.25, 0.02);
    }
    p.disc(near(p.look, 5, 0.5), -0.32, -0.2, 0.022, 0.016);
  }, 0, false, 0.05);
}

/** Pierced lamps, `y` is where the chain begins */
function lamp(pen: Pen, x: number, y: number, long: number, color: string, kind: number) {
  const { look } = pen;
  const glow = lerpColor(near(look, 46, 0.88), look.pale, 0.3);
  const cy = y + long;
  pen.line(deep(look, near(look, 40, 0.5), 0.3), 0.022, [x, y], [x, cy - 0.2]);
  for (const [r, a] of [[0.4, 0.12], [0.29, 0.18]]) pen.disc(withAlpha(glow, a), x, cy, r);
  const shape: Dot[] = kind === 0 ? [[0, -0.24], [0.1, -0.12], [0.19, 0.02], [0.12, 0.16], [0, 0.26], [-0.12, 0.16], [-0.19, 0.02], [-0.1, -0.12]] : kind === 1 ? [[0, -0.2], [0.17, -0.12], [0.2, 0.04], [0.11, 0.16], [-0.11, 0.16], [-0.2, 0.04], [-0.17, -0.12]] : [[0, -0.24], [0.12, -0.14], [0.1, 0.0], [0.17, 0.12], [0, 0.22], [-0.17, 0.12], [-0.1, 0.0], [-0.12, -0.14]];
  const placed = shape.map(([dx, dy]): Dot => [x + dx, cy + dy]);
  pen.blob(color, placed);
  pen.clip((c) => traceSmooth(c, placed), () => {
    for (let j = 0; j < 4; j++) for (let i = -2; i <= 2; i++) pen.facet(glow, [x + i * 0.085 + (j % 2) * 0.042, cy - 0.17 + j * 0.105], [x + i * 0.085 + (j % 2) * 0.042 + 0.032, cy - 0.12 + j * 0.105], [x + i * 0.085 + (j % 2) * 0.042, cy - 0.07 + j * 0.105], [x + i * 0.085 + (j % 2) * 0.042 - 0.032, cy - 0.12 + j * 0.105]);
  });
  pen.ball(near(look, 44, 0.65), x, cy - 0.22, 0.06, 0.035);
}

/** A pointed arch around x, from the floor up */
const traceArch = (ctx: Ctx, x: number, floor: number, half: number, spring: number, top: number) => {
  ctx.moveTo(x - half, floor);
  ctx.lineTo(x - half, spring);
  ctx.bezierCurveTo(x - half * 1.04, mix(spring, top, 0.6), x - half * 0.45, mix(spring, top, 0.86), x, top);
  ctx.bezierCurveTo(x + half * 0.45, mix(spring, top, 0.86), x + half * 1.04, mix(spring, top, 0.6), x + half, spring);
  ctx.lineTo(x + half, floor);
  ctx.closePath();
};

// scheme-mode: semantic
export const carpetRollBazaar: PatternGenerator = {
  name: 'carpet-roll-bazaar',
  displayName: 'Carpet Roll Bazaar',
  description:
    'The hall of a carpet seller: rolls stand like columns and lie in hills with bold spiral ends, one unrolls down the stairs, a customer has been sitting on the same one for a week, tea comes over peaks of wool, the cat has an opinion and a moth is thrown out.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'rollSize');
    const play = getParam(options, paramDefs, 'patternPlay');
    const crowd = getParam(options, paramDefs, 'hall');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 46);
    const setup = forkRand(rand);
    const [slideX, slideY, firstHue, firstPrint] = rolls(setup, 4);
    const order = rolls(setup, SCENES.length).map((roll, i) => [roll, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const bayAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.3, 3.06];
    const [offX, offY] = [(slideX - 0.5) * across * 4, (slideY - 0.5) * down * 0.6 + 1.3];

    const hues = single ? [0.3, 0.52, 0.72, 0.42].map((t) => lerpColor(ink, pale, t)) : look.brights.map((color) => toned(look, color, Math.max(0.34, Math.min(0.66, Math.log(lightness(color)) / Math.log(21)))));
    const from = Math.floor(firstHue * hues.length);
    const hue = (k: number) => hues[wrap(k + from, hues.length)];
    const wall = single ? (night ? lerpColor(ink, pale, 0.2) : lerpColor(pale, ink, 0.07)) : night ? lerpColor(bg, near(look, 25, 0.5), 0.3) : lerpColor(pale, near(look, 32, 0.7), 0.3);
    const inner = single ? lerpColor(ink, pale, 0.12) : lerpColor(toned(look, near(look, 225, 0.24), 0.17), ink, night ? 0.3 : 0.1);
    const floor = single ? lerpColor(ink, pale, night ? 0.4 : 0.66) : lerpColor(toned(look, near(look, 26, 0.5), 0.5), wall, 0.35);
    const design = (k: number): Design => {
      const ground = hue(k * 3 + Math.floor(k / 3));
      const field = distinct(ground, [hue(k * 3 + Math.floor(k / 3) + 1 + (k % 2)), pale, ink], 85);
      const rest = [pale, ...hues, ink].filter((color) => color !== ground && color !== field);
      const first = distinct(ground, k % 2 || rest.length < 2 ? rest : rest.slice(1), 95);
      const second = distinct(field, [...rest.filter((color) => color !== first), pale, ink], 85);
      return {
        ground,
        field,
        inks: [distinct(field, [first, pale, ink], 70), second, distinct(field, [pale, ...rest], 95)],
        border: wrap(k + Math.floor(firstPrint * 6), 6),
        print: wrap(k * 5 + Math.floor(firstPrint * PRINTS), PRINTS),
        medal: wrap(k * 3 + Math.floor(k / 4), 5),
        rich: wrap(k * 7, 20) / 20 < play,
      };
    };

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + row * across * 0.5;
      const [top, edge] = [base - down + 0.1, base - 0.72];
      pen.flat(wall, -halfX, top, halfX * 2, down);
      pen.flat(floor, -halfX, edge, halfX * 2, 0.84);
      const tile = lerpColor(floor, ink, 0.14);
      const [first, last] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let i = first * 4; i <= last * 4; i++) for (let j = 0; j < 3; j++) if (wrap(i + j, 2)) {
        const [x, step] = [shift + (i * across) / 4, across / 4];
        const lean = (y: number) => (y - edge) * 0.35;
        const [y0, y1] = [edge + j * 0.27, edge + (j + 1) * 0.27];
        pen.facet(tile, [x + lean(y0), y0], [x + step + lean(y0), y0], [x + step + lean(y1), y1], [x + lean(y1), y1]);
      }
      pen.flat(lerpColor(floor, ink, 0.45), -halfX, edge - 0.03, halfX * 2, 0.05);

      // The beam that carries the floor above
      const beam = single ? lerpColor(ink, pale, 0.24) : toned(look, hue(row * 2 + 1), 0.3);
      pen.box(beam, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, 0.2, 0);
      for (let i = first * 11; i <= last * 11; i++) {
        const x = shift + (i * across) / 11;
        pen.facet(near(look, 44, 0.75), [x, top + 0.01], [x + 0.08, top + 0.08], [x, top + 0.15], [x - 0.08, top + 0.08]);
      }
      for (let i = first; i <= last; i++) {
        const x = shift + i * across;
        const [half, spring, peak] = [1.24, edge - 0.96, edge - 1.86];
        // The bands of the arch
        const n = 15;
        pen.form(hue(i + row), (c) => traceArch(c, x, edge, half + 0.16, spring, peak - 0.17));
        pen.clip((c) => traceArch(c, x, edge, half + 0.16, spring, peak - 0.17), () => {
          for (let b = 0; b < n; b += 2) {
            const [a0, a1] = [Math.PI + (b / n) * Math.PI, Math.PI + ((b + 1) / n) * Math.PI];
            pen.facet(pale, [x, spring + 0.1], polar(3, a0, x, spring + 0.1), polar(3, a1, x, spring + 0.1));
          }
          for (let b = 0; b < 4; b += 2) pen.flat(pale, x - half - 0.2, spring + 0.1 + b * 0.27, half * 2 + 0.4, 0.27);
        });
        const inside = (c: Ctx) => traceArch(c, x, edge, half, spring, peak);
        pen.form(inner, inside);
        // The next room: an arch behind the arch, and more rolls in the dark
        pen.clip(inside, () => {
          const far = lerpColor(inner, pale, 0.14);
          pen.form(far, (c) => traceArch(c, x + 0.1, edge, 0.72, edge - 0.8, edge - 1.56), 0);
          const farther = lerpColor(inner, near(look, 40, 0.7), 0.42);
          pen.form(farther, (c) => traceArch(c, x + 0.1, edge, 0.58, edge - 0.78, edge - 1.4), 0);
          for (let b = 0; b < 9; b++) {
            const [bx, bh] = [x - 1.12 + b * 0.28, 0.62 + wrap(b * 5 + i * 3, 4) * 0.12];
            const muted = lerpColor(hue(b + i), inner, 0.52);
            pen.flat(muted, bx - 0.12, edge - bh, 0.24, bh);
            for (const t of [0.25, 0.6]) pen.flat(lerpColor(muted, pale, 0.25), bx - 0.12, edge - bh * t, 0.24, 0.06);
            pen.disc(lerpColor(muted, pale, 0.3), bx, edge - bh, 0.12, 0.045);
            pen.disc(muted, bx, edge - bh, 0.06, 0.022);
          }
        });
      }
      for (let i = first; i <= last; i++) {
        const x = shift + i * across;
        const own = bayAt(row, i);
        const people = [0, 1, 2].map(() => wearOf(look, own, inner));
        const [here, kindRoll, lampRoll, hangs, front, frontRoll] = rolls(own, 6);
        const k = i * 5 + row * 7 + 200;
        // Between two arches hangs a carpet, below it stand rolls
        const between = x + across / 2;
        drawCarpet(pen, design(k + 3), flat(between - 0.31, edge - 1.86, 0.62, 1.26), 0.62, 1.26);
        pen.line(near(look, 28, 0.36), 0.04, [between - 0.38, edge - 1.87], [between + 0.38, edge - 1.87]);
        if (hangs < crowd + 0.2) lamp(pen, x - 1.26 + Math.floor(lampRoll * 2) * 2.52, top + 0.18, 0.34 + lampRoll * 0.16, hue(k + 1), Math.floor(kindRoll * 3));
        const which = order[wrap(i + row * 4, order.length)];
        const bay = (p: Pen): Bay => ({ pen: p, look, people, design, size, k });
        if ([3, 4, 7, 8, 10].includes(which)) lamp(pen, x, edge - 1.85, 0.36, hue(k + 2), Math.floor(kindRoll * 3));
        pen.at(x, base - 0.1, 1, (p) => {
          if (here < crowd + 0.12) SCENES[which](bay(p));
          else {
            // Nobody is here, only carpets
            pile(p, [0, 1, 2, 3, 4, 5].map((n) => design(k + n)), -0.62, -0.2, 0.9, k);
            hill(p, design, 0.6, -0.16, 0.25 * size, 2, [0.3, -0.26], k + 7);
          }
        });
        // In front, close to us
        if (front < 0.5 + crowd * 0.5) pen.at(between, base + 0.06, 1, (p) => {
          p.disc(withAlpha(ink, 0.2), 0, 0, 0.7, 0.08);
          if (frontRoll < 0.62) hill(p, design, 0.02, 0.02, 0.23 * size, 2, [frontRoll < 0.3 ? 0.24 : -0.24, -0.2], k + 11);
          else pile(p, [0, 1, 2, 3].map((n) => design(k + n + 12)), 0, 0.02, 0.86, k);
        });
      }
    }
    ctx.restore();
  },
};
