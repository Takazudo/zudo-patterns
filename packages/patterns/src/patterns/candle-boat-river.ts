import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'candles', label: 'Candles', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'river', label: 'River', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, inside?: () => void) {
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
    if (inside && !flatColor) {
      ctx.save();
      ctx.clip();
      inside();
      ctx.restore();
    }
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
  cut: 'trousers' | 'skirt' | 'dress' | 'coat' | 'jacket';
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
  /** Another head than a human one, radius one */
  skull?: (pen: Pen) => void;
  /** Behind everything, standing at the hip */
  tail?: (pen: Pen) => void;
  /** Cloth on the body and the skirt */
  print?: (pen: Pen) => void;
  /** Cloth on the arms and on the legs */
  sleeves?: (pen: Pen) => void;
  trousers?: (pen: Pen) => void;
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
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036], pen.rim, extra.trousers && !bare ? () => extra.trousers?.(pen) : undefined);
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
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031], pen.rim, extra.sleeves && (() => extra.sleeves?.(pen)));
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  if (extra.tail) pen.at(hip[0], hip[1], 1, extra.tail);
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'jacket' ? 0.075 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : cut === 'jacket' ? 0.098 : 0.16;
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
  if (extra.print) pen.clip(trunk, () => extra.print?.(pen));
  else if (pen.pixel > 45) pen.clip(trunk, () => {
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
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => {
    if (extra.skull) {
      extra.skull(head);
      extra.hat?.(head);
    } else drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat);
  }, tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}



// ── Cloth ─────────

type Area = readonly [number, number, number, number];

/** Fills an area with one of sixteen prints. Call it inside a clip. */
function fabric(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, base: string, a: string, b: string, size: number) {
  const { ctx } = pen;
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const s = Math.max(size, 5 / pen.pixel);
  const [c0, c1, r0, r1] = [Math.floor(x0 / s), Math.ceil(x1 / s), Math.floor(y0 / s), Math.ceil(y1 / s)];
  const cells = (color: string, step: number, trace: (ctx: Ctx, x: number, y: number, c: number, r: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = Math.floor(r0 / step) * step; r <= r1; r += step) for (let c = Math.floor(c0 / step) * step; c <= c1; c += step) trace(ctx, c * s, r * s, c, r);
    ctx.fill();
  };
  const across = (color: string, width: number, at: number, upright: boolean) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (upright) for (let c = c0 - 1; c <= c1; c++) ctx.rect((c + at) * s, y0, width * s, y1 - y0);
    else for (let r = r0 - 1; r <= r1; r++) ctx.rect(x0, (r + at) * s, x1 - x0, width * s);
    ctx.fill();
  };
  const dot = (color: string, radius: number, dx = 0.5, dy = 0.5) => cells(color, 1, (c, x, y, i, j) => {
    const cx = x + (dx + (wrap(j, 2) ? 0.5 : 0)) * s;
    c.moveTo(cx + radius * s, y + dy * s);
    c.arc(cx, y + dy * s, radius * s, 0, TAU);
    void i;
  });
  const path = (color: string, width: number, trace: (c: Ctx, r: number) => void) => pen.stroke(color, width * s, (c) => {
    for (let r = r0 - 1; r <= r1; r++) trace(c, r);
  });
  if (kind === 0) { // Window panes
    across(a, 0.16, 0.4, true);
    across(a, 0.16, 0.4, false);
  } else if (kind === 1) { // Broad stripes
    across(a, 0.46, 0, true);
    across(b, 0.12, 0.66, true);
  } else if (kind === 2) { // Slanted stripes
    const run = Math.ceil((y1 - y0) / s) + 1;
    ctx.fillStyle = a;
    ctx.beginPath();
    for (let c = c0 - run; c <= c1; c++) {
      ctx.moveTo(c * s, y1);
      ctx.lineTo((c + 0.5) * s, y1);
      ctx.lineTo((c + 0.5) * s + (y1 - y0), y0);
      ctx.lineTo(c * s + (y1 - y0), y0);
      ctx.closePath();
    }
    ctx.fill();
  } else if (kind === 3) dot(a, 0.27);
  else if (kind === 4) cells(a, 1, (c, x, y) => { // Dog's tooth
    c.rect(x, y, s * 0.5, s * 0.5);
    c.moveTo(x + s * 0.5, y);
    c.lineTo(x + s, y - s * 0.5);
    c.lineTo(x + s, y - s * 0.25);
    c.lineTo(x + s * 0.5, y + s * 0.25);
    c.closePath();
    c.moveTo(x, y + s * 0.5);
    c.lineTo(x - s * 0.5, y + s);
    c.lineTo(x - s * 0.25, y + s);
    c.lineTo(x + s * 0.25, y + s * 0.5);
    c.closePath();
  });
  else if (kind === 5) { // Diamonds with a thread
    cells(a, 1, (c, x, y, i, j) => {
      if (wrap(i + j, 2)) return;
      c.moveTo(x + s * 0.5, y - s * 0.5);
      c.lineTo(x + s, y + s * 0.5);
      c.lineTo(x + s * 0.5, y + s * 1.5);
      c.lineTo(x, y + s * 0.5);
      c.closePath();
    });
    dot(b, 0.1);
  } else if (kind === 6) path(a, 0.3, (c, r) => { // Waves
    c.moveTo((c0 - 1) * s, (r + 0.5) * s);
    for (let i = c0 - 1; i <= c1; i++) c.quadraticCurveTo((i + 0.5) * s, (r + (wrap(i, 2) ? 0 : 1)) * s, (i + 1) * s, (r + 0.5) * s);
  });
  else if (kind === 7) { // Rings
    dot(a, 0.44);
    dot(base, 0.3);
    dot(b, 0.17);
  } else if (kind === 8) cells(a, 1, (c, x, y, i, j) => {
    if (wrap(i + j, 2)) c.rect(x, y, s, s);
  });
  else if (kind === 9) path(a, 0.28, (c, r) => { // Zigzag
    c.moveTo((c0 - 1) * s, (r + (wrap(c0 - 1, 2) ? 0.8 : 0.2)) * s);
    for (let i = c0; i <= c1 + 1; i++) c.lineTo(i * s, (r + (wrap(i, 2) ? 0.8 : 0.2)) * s);
  });
  else if (kind === 10) { // Flowers
    for (let k = 0; k < 5; k++) dot(a, 0.17, 0.5 + Math.cos(k * 1.257) * 0.23, 0.5 + Math.sin(k * 1.257) * 0.23);
    dot(b, 0.13);
  } else if (kind === 11) across(a, 0.12, 0.44, true);
  else if (kind === 12) { // Tartan
    across(withAlpha(a, 0.7), 0.42, 0, true);
    across(withAlpha(a, 0.7), 0.42, 0, false);
    across(b, 0.07, 0.68, true);
    across(b, 0.07, 0.68, false);
  } else if (kind === 13) cells(a, 1, (c, x, y, i, j) => { // Leaves
    const way = wrap(i + j, 2) ? 1 : -1;
    const [cx, cy] = [x + s * 0.5, y + s * 0.5];
    c.moveTo(cx - way * s * 0.36, cy + s * 0.36);
    c.quadraticCurveTo(cx - way * s * 0.36, cy - s * 0.3, cx + way * s * 0.36, cy - s * 0.36);
    c.quadraticCurveTo(cx + way * s * 0.36, cy + s * 0.3, cx - way * s * 0.36, cy + s * 0.36);
  });
  else if (kind === 14) { // Scales
    path(a, 0.16, (c, r) => {
      const off = wrap(r, 2) ? 0.5 : 0;
      for (let i = c0 - 1; i <= c1; i++) {
        c.moveTo((i + off) * s, r * s);
        c.arc((i + 0.5 + off) * s, r * s, s * 0.5, Math.PI, 0, true);
      }
    });
    dot(b, 0.12, 0.5, 0.16);
  } else { // Triangles
    cells(a, 1, (c, x, y, i, j) => {
      const way = wrap(j, 2) ? 0.5 : 0;
      c.moveTo(x + s * way, y + s * 0.92);
      c.lineTo(x + s * (way + 0.5), y + s * 0.08);
      c.lineTo(x + s * (way + 1), y + s * 0.92);
      c.closePath();
      void i;
    });
    dot(b, 0.1, 0.5, 0.68);
  }
}

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'pig' | 'frog' | 'bear' | 'rabbit' | 'goat' | 'donkey' | 'sheep';

interface Coat {
  fur: string;
  /** Stripes, patches and the like */
  mark: string;
  /** Muzzle and belly */
  soft: string;
  /** Nose and inside of the ears */
  pink: string;
}

/** An animal's head of radius one. `face` turns it from -1 to 1. */
function drawBeast(pen: Pen, kind: Beast, { fur, mark, soft, pink }: Coat, face = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 90);
  const s = face * 0.28;
  const sides = [-1, 1] as const;
  let [eyeY, gap, noseY] = [-0.06, 0.4, 0.28];
  if (kind === 'mouse') {
    for (const k of sides) {
      pen.ball(fur, k * 0.86 - s * 0.4, -0.78, 0.6, 0.62);
      pen.disc(pink, k * 0.86 - s * 0.4, -0.74, 0.38, 0.4);
    }
    pen.blob(fur, [[0, -0.92], [0.8, -0.5], [0.86, 0.16], [0.4 + s, 0.78], [s * 1.4, 0.98], [-0.4 + s, 0.78], [-0.86, 0.16], [-0.8, -0.5]]);
    pen.disc(soft, s * 1.3, 0.56, 0.42, 0.34);
    noseY = 0.42;
  } else if (kind === 'cat') {
    for (const k of sides) {
      pen.poly(fur, [[k * 0.98, 0], [k * 0.98, -1.34], [k * 0.2, -0.8]]);
      pen.facet(pink, [k * 0.84, -0.5], [k * 0.86, -1.06], [k * 0.5, -0.8]);
    }
    pen.ball(fur, 0, 0.02, 1.06, 0.9);
    for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + s, -0.8], [x * 0.8 + s, -0.48]);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.2, 0.42, 0.26, 0.22);
  } else if (kind === 'dog') {
    pen.ball(fur, 0, 0, 0.92, 0.96);
    pen.disc(mark, 0.42 + s, -0.12, 0.38, 0.44);
    for (const k of sides) pen.blob(mark, [[k * 0.6, -0.86], [k * 1.12, -0.7], [k * 1.32, 0.1], [k * 1.06, 0.56], [k * 0.82, 0.1]]);
    pen.disc(soft, s * 1.3, 0.44, 0.52, 0.42);
    noseY = 0.24;
  } else if (kind === 'pig') {
    for (const k of sides) pen.blob(fur, [[k * 0.34, -0.8], [k * 0.7, -1.28], [k * 1.14, -1.02], [k * 0.94, -0.42]]);
    pen.ball(fur, 0, 0, 1.02, 0.94);
    pen.ball(mark, s * 1.5, 0.32, 0.44, 0.32);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.32, 0.07, 0.11);
    [eyeY, gap, noseY] = [-0.18, 0.46, 9];
  } else if (kind === 'frog') {
    for (const k of sides) pen.ball(fur, k * 0.56 + s * 0.6, -0.62, 0.42, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.8);
    pen.disc(soft, s * 0.6, 0.42, 0.84, 0.38);
    for (const k of sides) {
      const x = k * 0.56 + s * 0.6;
      if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, -0.62, 0.22, 0.1, Math.PI - 0.1);
      else {
        pen.disc(near(look, 52, 0.86), x, -0.64, 0.29, 0.29);
        pen.disc(look.ink, x + s * 0.4, -0.62, 0.17, 0.2);
        pen.disc(look.pale, x + s * 0.4 + 0.06, -0.7, 0.06, 0.06);
      }
      pen.disc(line, s * 1.4 + k * 0.12, -0.12, 0.05, 0.04);
    }
    const y = 0.16;
    if (mood === 'open') pen.ball(deep(look, pink, 0.4), s, y + 0.18, 0.4, 0.22, 0, 0.08);
    else if (mood === 'sour') pen.arc(line, 0.1, s, y + 0.72, 0.7, 1.28 * Math.PI, 1.72 * Math.PI);
    else pen.arc(line, 0.1, s, y - 0.62, 0.92, 0.2 * Math.PI, 0.8 * Math.PI);
    return;
  } else if (kind === 'bear') {
    for (const k of sides) {
      pen.ball(fur, k * 0.72, -0.76, 0.36, 0.36);
      pen.disc(pink, k * 0.72, -0.74, 0.19, 0.19);
    }
    pen.ball(fur, 0, 0, 1, 0.94);
    pen.disc(soft, s * 1.3, 0.4, 0.46, 0.38);
    noseY = 0.24;
  } else if (kind === 'rabbit') {
    for (const k of sides) {
      pen.blob(fur, [[k * 0.12, -0.7], [k * 0.2, -1.8], [k * 0.52, -2.1], [k * 0.72, -1.7], [k * 0.62, -0.6]]);
      pen.blob(pink, [[k * 0.28, -0.9], [k * 0.34, -1.6], [k * 0.5, -1.8], [k * 0.56, -1.5], [k * 0.48, -0.8]], 0);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.18, 0.44, 0.24, 0.2);
  } else {
    // Long faces
    const wool = kind === 'sheep';
    const up = kind === 'donkey';
    for (const k of sides) {
      if (kind === 'goat') pen.limb(mark, [[k * 0.26, -0.7], [k * 0.44, -1.5], [k * 0.86, -1.86]], [0.18, 0.14, 0.05]);
      if (up) {
        pen.blob(fur, [[k * 0.2, -0.7], [k * 0.3, -1.6], [k * 0.62, -2.06], [k * 0.86, -1.5], [k * 0.62, -0.5]]);
        pen.blob(pink, [[k * 0.38, -0.9], [k * 0.46, -1.5], [k * 0.61, -1.76], [k * 0.7, -1.4], [k * 0.54, -0.8]], 0);
      } else pen.blob(fur, [[k * 0.5, -0.5], [k * 1.2, -0.62], [k * 1.44, -0.26], [k * 0.66, -0.14]]);
    }
    pen.blob(fur, [[0, -0.9], [0.66, -0.64], [0.72, 0], [0.5 + s, 0.8], [s * 1.6, 1.12], [-0.5 + s, 0.8], [-0.72, 0], [-0.66, -0.64]]);
    pen.disc(soft, s * 1.5, 0.76, 0.46, 0.32);
    if (kind === 'goat') pen.blob(soft, [[s * 1.5 - 0.2, 1], [s * 1.5 + 0.2, 1], [s * 1.7, 1.62]]);
    if (wool) for (const [x, y, r] of [[-0.62, -0.62, 0.36], [0.62, -0.62, 0.36], [-0.3, -0.92, 0.4], [0.32, -0.92, 0.4], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, pen.rim * 0.7);
    if (up) pen.blob(mark, [[-0.26, -0.7], [0, -1.24], [0.26, -0.7], [0.1 + s, -0.36]]);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.66, 0.055, 0.08);
    [eyeY, gap, noseY] = [-0.16, 0.42, 9];
  }
  for (const k of sides) {
    const x = s + k * gap;
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.15, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else {
      pen.disc(line, x, eyeY, 0.12, 0.155);
      pen.disc(distinct(line, [look.pale, look.ink], 90), x + 0.04, eyeY - 0.055, 0.04, 0.045);
    }
  }
  const m = s * 1.4;
  if (noseY < 5) {
    const dark = kind === 'dog' || kind === 'bear' ? look.ink : pink;
    pen.blob(dark, [[m - 0.15, noseY - 0.06], [m, noseY - 0.1], [m + 0.15, noseY - 0.06], [m, noseY + 0.1]], 0.05);
    const dim = distinct(soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, noseY + 0.3, 0.13, 0.15);
    else for (const k of sides) pen.arc(dim, 0.07, m + k * 0.13, noseY + 0.14, 0.13, mood === 'sour' ? 1.1 * Math.PI : 0.05, mood === 'sour' ? 1.9 * Math.PI : Math.PI - 0.05);
  } else {
    const y = kind === 'pig' ? 0.72 : 0.9;
    const dim = distinct(kind === 'pig' ? fur : soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, y, 0.15, 0.11);
    else pen.arc(dim, 0.08, m, y - 0.2, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  if (kind === 'cat' || kind === 'mouse') for (const k of sides) for (const y of [-0.06, 0.1]) pen.line(line, 0.035, [m + k * 0.42, noseY + 0.1 + y * 0.4], [m + k * 0.98, noseY + 0.06 + y * 1.6]);
}

/** Ways to lay a cat's coat on its body */
const coatOf = (look: Look, fur: string, mark?: string): Coat => ({
  fur,
  mark: mark ?? deep(look, fur, 0.34),
  soft: lerpColor(fur, look.pale, 0.62),
  pink: look.single ? lerpColor(fur, look.pale, 0.4) : near(look, 8, 0.62),
});

/** A cat that sits, about one unit tall, tail to the right */
function sitCat(pen: Pen, coat: Coat, face = 0.3, mood: Mood = 'smile', hat?: (pen: Pen) => void) {
  const { fur, mark, soft } = coat;
  pen.limb(fur, [[0.2, -0.08], [0.46, -0.06], [0.56, -0.26], [0.46, -0.44]], [0.07, 0.065, 0.055, 0.04]);
  const body: Dot[] = [[0, -0.66], [0.16, -0.5], [0.3, -0.18], [0.26, -0.01], [0, 0], [-0.26, -0.01], [-0.3, -0.18], [-0.16, -0.5]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(soft, 0, -0.36, 0.12, 0.2);
    for (const k of [-1, 1]) for (const y of [-0.2, -0.3, -0.4]) pen.line(mark, 0.03, [k * 0.34, y], [k * 0.18, y - 0.03]);
  });
  for (const k of [-1, 1]) pen.limb(fur, [[k * 0.08, -0.34], [k * 0.08, -0.03]], [0.055, 0.05]);
  for (const k of [-1, 1]) pen.ball(soft, k * 0.09, -0.02, 0.07, 0.04);
  pen.at(0, -0.76, 0.235, (h) => {
    drawBeast(h, 'cat', coat, face, mood);
    hat?.(h);
  }, 0, false, pen.rim / 0.235);
}

/** A round bird that looks right, about one unit long, feet at zero */
function plumpBird(pen: Pen, color: string, wing: string, beak: string, own: { comb?: string; mood?: Mood; tail?: number } = {}) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.2], [x, 0], [x + 0.09, 0]);
  pen.blob(wing, [[-0.24, -0.36], [-0.62, -0.5 - (own.tail ?? 0)], [-0.6, -0.34 - (own.tail ?? 0) * 0.6], [-0.3, -0.2]]);
  if (own.comb) for (const [x, y] of [[0.17, -0.92], [0.27, -0.95], [0.36, -0.9]]) pen.ball(own.comb, x, y, 0.06, 0.08);
  pen.poly(beak, [[0.4, -0.82], [0.58, -0.74], [0.4, -0.68]]);
  pen.blob(color, [[0.26, -0.92], [0.42, -0.8], [0.4, -0.6], [0.4, -0.36], [0.14, -0.14], [-0.2, -0.18], [-0.38, -0.4], [-0.1, -0.52], [0.1, -0.7], [0.14, -0.86]]);
  if (own.comb) pen.blob(own.comb, [[0.38, -0.68], [0.44, -0.6], [0.38, -0.52], [0.34, -0.6]]);
  pen.blob(wing, [[0.18, -0.46], [0.08, -0.26], [-0.2, -0.22], [-0.44, -0.36], [-0.12, -0.52]]);
  const line = distinct(color, [look.ink, look.pale], 90);
  if (own.mood === 'closed') pen.arc(line, 0.025, 0.3, -0.79, 0.04, 0.1, Math.PI - 0.1);
  else pen.disc(line, 0.3, -0.78, 0.035, 0.04);
}


/** Where drawing happens: about the middle of the canvas, in units of the thing that matters */
function openScene(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, unit };
}

/** The list in another order, the same for the same numbers */
function mixed<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  const order = rolls(rand, list.length);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(order[i] * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Counts through the repeats of a pattern that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

// ── Paper boats ─────────

interface Dusk {
  look: Look;
  water: string;
  flame: string;
  glow: string;
  white: string;
  green: string;
  wood: string;
  any: (k: number) => string;
  person: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
}

/** A folded boat, one unit long, waterline at zero */
function paperBoat(pen: Pen, dusk: Dusk, kind: number, k: number, lit: boolean) {
  const { look, flame, white, any } = dusk;
  const paper = kind % 3 === 2 ? any(k) : lerpColor(white, any(k), kind % 3 ? 0.3 : 0.06);
  const print = distinct(paper, [any(k), any(k + 1), look.ink], 80);
  const second = distinct(paper, [any(k + 2), look.ink, look.pale], 60);
  pen.poly(deep(look, paper, 0.3), [[-0.5, -0.24], [0.5, -0.24], [0.3, 0], [-0.3, 0]]);
  // The fold in the middle, and a candle before it
  pen.poly(lit ? light(look, paper, 0.4) : deep(look, paper, 0.12), [[-0.24, -0.06], [0.02, -0.44], [0.28, -0.06]]);
  pen.facet(deep(look, paper, 0.16), [0.02, -0.42], [0.27, -0.07], [0.02, -0.07]);
  pen.box(white, -0.06, -0.36, 0.12, 0.32, 0.02);
  pen.line(look.ink, 0.02, [0, -0.36], [0.005, -0.41]);
  if (lit) {
    pen.blob(flame, [[0.01, -0.63], [0.065, -0.48], [0.005, -0.38], [-0.06, -0.48]], 0.014);
    pen.disc(white, 0.003, -0.455, 0.026, 0.045);
  } else pen.curve(withAlpha(look.pale, 0.7), 0.02, [[0.005, -0.42], [0.04, -0.5], [-0.01, -0.58], [0.03, -0.66]]);
  const hull: Dot[] = [[-0.56, -0.28], [-0.2, -0.13], [0.2, -0.13], [0.56, -0.28], [0.34, 0.06], [-0.34, 0.06]];
  const trace = (c: Ctx) => {
    for (const p of hull) c.lineTo(...p);
    c.closePath();
  };
  pen.form(paper, trace);
  pen.clip(trace, () => {
    fabric(pen, [1, 3, 9, 10, 14, 2, 7, 6, 15, 5][kind % 10], [-0.6, -0.3, 0.6, 0.08], paper, print, second, 0.13);
    pen.facet(withAlpha(look.ink, 0.16), [0.2, -0.14], [0.6, -0.3], [0.34, 0.08], [0.1, 0.08]);
  });
  pen.form('rgba(0,0,0,0)', trace, 0);
  pen.stroke(deep(look, paper, 0.72), pen.rim, trace);
}

/** What the water gives back: bands that get shorter */
function mirrorBands(pen: Pen, dusk: Dusk, lit: boolean, amount: number, roll: number) {
  const count = 2 + Math.round(amount * 4);
  const tone = lit ? lerpColor(dusk.glow, dusk.white, 0.2) : lerpColor(dusk.water, dusk.look.pale, 0.45);
  for (let i = 0; i < count; i++) {
    const wide = 0.42 * (1 - i / (count + 1.4));
    const x = Math.sin(i * 2.2 + roll * 6) * 0.07;
    pen.limb(withAlpha(tone, lit ? 0.85 - i * 0.1 : 0.4), [[x - wide, 0.14 + i * 0.085], [x + wide, 0.14 + i * 0.085]], [0.017, 0.017], 0);
  }
}

type Travel = (pen: Pen, dusk: Dusk, own: readonly number[], boat: (pen: Pen, x: number, y: number, k: number, lit: boolean, turn?: number, size?: number) => void) => void;

const TRAVELS: readonly Travel[] = [
  (pen, _d, _o, boat) => boat(pen, 0, 0, 0, true),
  (pen, d, _o, boat) => { // One is in a hurry
    boat(pen, -0.3, -0.13, 1, true, 0, 0.82);
    for (const y of [0.0, 0.08]) pen.curve(withAlpha(d.look.pale, 0.8), 0.026, [[-0.5 - y, 0.12 + y], [-0.26, 0.17 + y], [-0.04, 0.14 + y]]);
    boat(pen, 0.34, 0.12, 0, true, -0.12);
  },
  (pen, d, _o, boat) => { // Two have joined
    boat(pen, -0.36, 0, 0, true, 0.04, 0.9);
    boat(pen, 0.36, 0.02, 1, true, -0.04, 0.9);
    pen.curve(d.white, 0.022, [[-0.12, -0.1], [0, -0.02], [0.12, -0.1]]);
    pen.form(d.any(2), (c) => {
      c.moveTo(0, 0.02);
      c.bezierCurveTo(-0.12, -0.08, -0.06, -0.17, 0, -0.1);
      c.bezierCurveTo(0.06, -0.17, 0.12, -0.08, 0, 0.02);
    }, 0.012);
  },
  (pen, d, _o, boat) => { // The captain
    const { look } = d;
    const coat = coatOf(look, d.green);
    pen.at(0.27, -0.04, 1, (f) => {
      f.blob(coat.fur, [[-0.12, 0], [-0.13, -0.16], [0, -0.26], [0.13, -0.16], [0.12, 0]]);
      f.disc(coat.soft, 0, -0.08, 0.07, 0.09);
      f.limb(coat.fur, [[0.1, -0.16], [0.2, -0.24], [0.1, -0.34]], [0.026, 0.022, 0.02]);
      f.at(0, -0.3, 0.14, (h) => {
        drawBeast(h, 'frog', coat, 0.3, 'smile');
        h.box(d.white, -0.8, -1.36, 1.5, 0.5, 0.16);
        h.box(look.ink, -0.8, -1.02, 1.8, 0.2, 0.08);
      }, 0, false, 0.09);
    });
    boat(pen, 0, 0, 0, true);
  },
  (pen, d, _o, boat) => { // A fish below a second moon
    const { look } = d;
    boat(pen, 0.05, -0.06, 0, true);
    const skin = look.single ? lerpColor(d.water, look.pale, 0.6) : near(look, 22, 0.58);
    pen.at(-0.24, 0.42, 0.42, (f) => {
      f.poly(skin, [[-0.42, 0.06], [-0.78, -0.18], [-0.7, 0.1], [-0.8, 0.34]]);
      f.blob(skin, [[-0.46, 0.06], [-0.1, -0.24], [0.34, -0.16], [0.5, 0.04], [0.3, 0.2], [-0.1, 0.26]]);
      for (const x of [-0.24, -0.06, 0.1]) f.arc(deep(look, skin, 0.4), 0.04, x - 0.06, 0.02, 0.12, -1, 1);
      f.disc(d.white, 0.3, -0.05, 0.09);
      f.disc(look.ink, 0.32, -0.08, 0.05);
    }, -0.5, false, 0.04);
    for (const [x, y, r] of [[0.02, 0.22, 0.024], [0.08, 0.14, 0.017]]) pen.arc(look.pale, 0.012, x, y, r, 0, TAU);
  },
  (pen, d, _o, boat) => { // The neighbour helps with a light
    boat(pen, -0.33, 0, 1, false, 0.16, 0.92);
    boat(pen, 0.33, 0, 0, true, -0.2, 0.92);
    for (const a of [-2.2, -1.57, -0.94]) pen.limb(d.glow, [polar(0.1, a, 0.02, -0.56), polar(0.19, a, 0.02, -0.56)], [0.01, 0.015], 0);
  },
  (pen, d, _o, boat) => { // A duckling thinks this is its family
    boat(pen, -0.18, 0, 0, true);
    const yellow = near(d.look, 50, 0.8);
    pen.at(0.52, 0.12, 0.34, (b) => b.clip((c) => c.rect(-1, -1.2, 2, 1.06), () => plumpBird(b, yellow, deep(d.look, yellow, 0.16), near(d.look, 18, 0.55))), 0, true, 0.05);
    pen.curve(withAlpha(d.look.pale, 0.8), 0.02, [[0.36, 0.1], [0.5, 0.13], [0.66, 0.1]]);
  },
];

// ── People on the banks. Feet at zero, water at about 0.3 below ─────────

type Family = (pen: Pen, dusk: Dusk, boat: (pen: Pen, x: number, y: number, k: number, lit: boolean, turn?: number, size?: number) => void) => void;

const FAMILIES: readonly Family[] = [
  (pen, d, boat) => { // Puts it on the water, slowly
    pen.at(0.44, 0, 0.98, (p) => d.person(p, 2, { hands: [[-0.14, -0.62], [0.12, -0.48]], face: -0.4, feet: [[-0.07, 0], [0.07, 0]] }, { child: false }));
    pen.at(-0.14, 0.12, 1, (p) => d.person(p, 1, { hip: [-0.04, -0.2], neck: [0.06, -0.5], hands: [[0.1, -0.06], [0.24, -0.08]], arms: [-1, -1], face: 0.5, nod: 0.14, feet: [[-0.16, 0], [0.12, 0]], legs: [-1, -1] }, { child: false }, { mood: 'closed' }));
    boat(pen, 0.14, 0.14, 0, true, 0, 0.6);
  },
  (pen, d, boat) => { // He whispers something to his
    pen.limb(d.any(1), [[-0.62, 0.05], [-0.36, 0.02], [-0.1, 0.0]], [0.05, 0.06, 0.08]);
    pen.limb(d.any(1), [[-0.36, 0.04], [-0.5, -0.12], [-0.46, -0.24]], [0.055, 0.045, 0.035]);
    pen.ball(d.look.ink, -0.45, -0.27, 0.045, 0.035, 0.4);
    pen.at(-0.02, 0.08, 0.98, (p) => d.person(p, 1, { hip: [-0.18, -0.07], neck: [0.0, -0.18], hands: [[0.12, -0.02], [0.17, -0.2]], arms: [1, 1], face: 0.7, nod: -0.7, feet: [[-0.24, -0.02], [-0.2, -0.02]], legs: [1, 1] }, { child: true, cut: 'trousers', style: 0, beard: 0 }, { mood: 'open' }));
    boat(pen, 0.42, 0.14, 0, true, 0, 0.58);
  },
  (pen, d, boat) => { // Grandmother has the matches
    pen.at(-0.2, 0, 1, (p) => d.person(p, 1, { neck: [0.02, -0.76], hands: [[-0.1, -0.5], [0.22, -0.6]], arms: [1, 1], face: 0.5, feet: [[-0.07, 0], [0.07, 0]] }, { child: false, cut: 'dress', style: 1, beard: 0, specs: true, hair: distinct(d.look.skins[1], [lerpColor(d.look.pale, d.look.ink, 0.14)], 0) }, { mood: 'smile', held: [null, (h) => {
      h.line(d.wood, 0.018, [0, 0], [0.1, -0.05]);
      h.blob(d.flame, [[0.12, -0.15], [0.15, -0.08], [0.11, -0.04], [0.08, -0.08]], 0.01);
    }] }));
    pen.at(0.26, 0, 1, (p) => d.person(p, 2, { hands: [[-0.12, -0.48], [0.1, -0.48]], arms: [1, -1], face: -0.4 }, { child: true, beard: 0 }, { mood: 'laugh', lap: (q) => boat(q, 0, -0.42, 0, false, 0, 0.42) }));
  },
  (pen, d) => { // The best place is on father's shoulders
    pen.at(0, 0, 1.02, (p) => {
      d.person(p, 1, { hands: [[-0.09, -0.72], [0.09, -0.72]], arms: [1, -1], face: 0.2 }, { child: false, cut: 'trousers', style: 0 }, { mood: 'smile' });
      p.at(0.02, -0.98, 0.74, (q) => d.person(q, 2, { hip: [0, 0], neck: [0, -0.3], hands: [[-0.2, -0.5], [0.24, -0.58]], arms: [-1, 1], face: 0.2, feet: [[-0.14, 0.3], [0.14, 0.3]], legs: [1, -1] }, { child: true, beard: 0, cut: 'trousers' }, { mood: 'laugh' }));
    });
  },
  (pen, d) => { // Two sit close and say nothing
    for (const [x, k, face] of [[-0.13, 1, 0.3], [0.13, 2, -0.3]] as const) pen.at(x, 0.02, 0.98, (p) => d.person(p, k, { hip: [0, -0.1], neck: [-x * 0.25, -0.42], hands: [[-0.12, -0.16], [0.12, -0.16]], face, nod: -face * 0.24, feet: [[-0.09, 0.02], [0.07, 0.03]], legs: [1, -1] }, { child: false, cut: 'trousers' }, { mood: k > 1 ? 'closed' : 'smile' }));
  },
  (pen, d, boat) => { // Still folding, and the next one is waiting
    pen.at(0, 0.02, 1, (p) => d.person(p, 1, { hip: [0, -0.09], neck: [0, -0.4], hands: [[-0.07, -0.24], [0.07, -0.24]], arms: [1, -1], face: 0, nod: 0.1, feet: [[0.17, 0], [-0.17, 0]], legs: [-1, 1] }, { child: false, cut: 'trousers' }, { mood: 'calm', lap: (q) => q.poly(d.white, [[-0.1, -0.2], [0, -0.33], [0.1, -0.2]]) }));
    boat(pen, 0.38, 0.03, 1, false, 0.1, 0.44);
    boat(pen, -0.38, 0.03, 2, false, -0.06, 0.44);
  },
  (pen, d) => { // The cat likes the fish better
    pen.at(-0.1, 0.04, 0.66, (c) => sitCat(c, coatOf(d.look, distinct(d.green, [near(d.look, 28, 0.62), d.look.pale], 60)), 0.5));
    pen.at(0.34, 0, 0.94, (p) => d.person(p, 1, { hands: [[-0.2, -0.6], [0.14, -0.48]], face: -0.3 }, { child: true, beard: 0, style: 3 }, { mood: 'open' }));
  },
  (pen, d) => { // Waves after the one that is far away already
    pen.at(-0.14, 0, 1, (p) => d.person(p, 1, { hands: [[-0.16, -0.48], [0.24, -1.02]], arms: [1, 1], face: 0.4 }, { child: false, cut: 'coat' }, { mood: 'smile' }));
    pen.at(0.24, 0, 0.96, (p) => d.person(p, 2, { hands: [[-0.14, -0.48], [0.22, -0.96]], arms: [1, 1], face: 0.5 }, { child: true, beard: 0 }, { mood: 'laugh' }));
  },
];

// scheme-mode: semantic — deep water from the cool colours, banks from the green ones, warm light in clear steps
export const candleBoatRiver: PatternGenerator = {
  name: 'candle-boat-river',
  displayName: 'Candle Boat River',
  description:
    'At dusk every family puts a paper boat with a candle on the river: one overtakes, two have joined, a frog travels as captain, a fish looks up at a second moon, one candle is lit again by its neighbour, and a boy whispers something to his boat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const candles = getParam(options, paramDefs, 'candles');
    const river = getParam(options, paramDefs, 'river');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, bend, firstTravel, firstFamily] = rolls(forkRand(rand), 5);
    const travels = mixed(TRAVELS, forkRand(rand));
    const families = mixed(FAMILIES, forkRand(rand));
    const boatAt = forkPlaces(rand);
    const bankAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.33, 78, 0.013);

    const colors = look.brights;
    const one = colors[0];
    const water = look.single ? toned(look, one, 0.22) : lerpColor(near(look, 220, night ? 0.2 : 0.3), bg, night ? 0.24 : 0.04);
    const green = look.single ? toned(look, one, 0.46) : near(look, 130, night ? 0.4 : 0.48);
    const bank = lerpColor(green, water, 0.16);
    const flame = look.single ? toned(look, one, 0.86) : near(look, 42, 0.76);
    const glow = lerpColor(flame, pale, 0.4);
    const white = lerpColor(pale, '#ffffff', 0.3);
    const wood = look.single ? toned(look, one, 0.34) : lerpColor(near(look, 18, 0.42), ink, 0.1);
    const things = look.single ? [toned(look, one, 0.9), toned(look, one, 0.34), toned(look, one, 0.66)] : colors;
    const duskOf = (c: number, r: number, k0: number, behind: string): Dusk => ({
      look,
      water,
      flame,
      glow,
      white,
      green,
      wood,
      any: (k) => things[wrap(k0 + k, things.length)],
      person: (p, k, pose, change = {}, extra = {}) => drawPerson(p, { ...wearOf(look, peopleAt(c, r, k), behind, things), ...change }, posed(pose), extra),
    });

    const period = 2.72;
    const wide = 1.72;
    const baseX = (slideX - 0.5) * 4;
    const baseY = (slideY - 0.5) * period;
    const flow = (x: number) => Math.sin(x * 0.72 + bend * TAU) * 0.24 + Math.sin(x * 0.31 + bend * 9) * 0.14;
    const slope = (x: number) => (flow(x + 0.05) - flow(x - 0.05)) * 10;
    const rows = repeats(baseY, period, halfY, period);
    const line = (c: Ctx, y: number, from: number, to: number) => {
      const steps = Math.ceil(Math.abs(to - from) / 0.24);
      for (let i = 0; i <= steps; i++) {
        const x = mix(from, to, i / steps);
        c.lineTo(x, y + flow(x));
      }
    };
    const edge = halfX + 0.3;

    // ── The river, with long bands that follow its bends
    pen.flat(water, -edge, -halfY - 0.1, edge * 2, halfY * 2 + 0.2);
    for (const r of rows) {
      const top = baseY + r * period;
      const bands = Math.round(3 + river * 6);
      for (let i = 0; i < bands; i++) {
        const y = top + 0.1 + ((i + 0.5) / bands) * (wide - 0.1);
        const tone = lerpColor(water, i % 2 ? pale : near(look, 200, 0.5), 0.1 + river * 0.12);
        for (const s of repeats(baseX + i * 0.7, 1.5, halfX, 1.6)) {
          const x = baseX + i * 0.7 + s * 1.5;
          const long = 0.5 + 0.36 * Math.sin(s * 2.1 + i * 1.7);
          pen.limb(tone, [[x - long, y + flow(x - long)], [x, y + flow(x)], [x + long, y + flow(x + long)]], [0.008, 0.03, 0.008], 0);
        }
      }
    }

    // ── Bridges
    const bridges: { x: number; r: number }[] = [];
    for (const r of rows) for (const b of repeats(baseX, 7.4, halfX, 2)) bridges.push({ x: baseX + (b + wrap(r, 2) * 0.5) * 7.4 + 1.2, r });
    const nearBridge = (x: number, r: number, far: number) => bridges.some((bridge) => bridge.r === r && Math.abs(bridge.x - x) < far);

    // ── Boats on two or three lines
    interface Spot { x: number; y: number; c: number; r: number; lane: number; own: number[] }
    const spots: Spot[] = [];
    const step = 1.24;
    for (const r of rows) for (let lane = 0; lane < 2; lane++) for (const c of repeats(baseX, step, halfX, 1)) {
      const own = rolls(boatAt(c, r * 2 + lane), 7);
      const x = baseX + (c + lane * 0.5 + (own[0] - 0.5) * 0.24) * step;
      const y = baseY + r * period + 0.62 + lane * 0.62 + flow(x) + (own[1] - 0.5) * 0.12;
      if (Math.abs(x) > halfX + 0.9 || y < -halfY - 0.8 || y > halfY + 0.9 || nearBridge(x, r, lane ? 0.5 : 1.5)) continue;
      spots.push({ x, y, c, r, lane, own });
    }
    spots.sort((a, b) => a.y - b.y);
    const travelOf = ({ c, r, lane }: Spot) => travels[wrap(c + r * 3 + lane * 4 + Math.floor(firstTravel * 60), travels.length)];
    const sizeOf = 0.62 * boatSize;
    for (const { x, y, own } of spots) if (own[2] < candles) for (const [size, by] of [[0.74, 0.16], [0.54, 0.26], [0.35, 0.55]]) pen.disc(withAlpha(glow, by), x, y - 0.12, size * boatSize, size * 0.82 * boatSize);
    for (const spot of spots) {
      const { x, y, c, r, own } = spot;
      const burning = own[2] < candles;
      const dusk = duskOf(c, r * 2 + spot.lane, Math.floor(own[3] * things.length) + c, water);
      const boat = (p: Pen, bx: number, by: number, k: number, lit: boolean, turn = 0, size = 1) => p.at(bx, by, size, (q) => {
        mirrorBands(q, dusk, lit && burning, river, own[4]);
        q.at(0, 0, 1, (b) => paperBoat(b, dusk, Math.floor(own[5] * 10) + k * 3, k, lit && burning), turn);
      });
      pen.at(x, y, sizeOf, (p) => travelOf(spot)(p, dusk, own, boat), slope(x) * 0.5, own[6] < 0.35);
    }

    // ── Bridges with people, drawn after the bank behind them
    const drawBridge = (x: number, r: number) => {
      const y = baseY + r * period + 1.24 + flow(x);
      const own = rolls(bankAt(Math.round(x * 3), r, 5), 4);
      const dusk = duskOf(Math.round(x * 7), r + 700, Math.floor(own[0] * 7), water);
      const deck = (u: number): Dot => [x + u, y - 0.62 + u * u * 0.36];
      const us = Array.from({ length: 13 }, (_, i) => -1.24 + i * (2.48 / 12));
      const tone = distinct(water, [wood, light(look, wood, 0.3), pale], 60);
      for (const [i, u] of [-0.55, 0, 0.55].entries()) pen.at(...deck(u), 0.66, (p) => dusk.person(p, i + 1, { hands: [[-0.15, -0.5], i === 1 ? [0.22, -0.96] : [0.15, -0.5]], arms: i === 1 ? [1, 1] : [1, -1], face: [0.4, 0, -0.4][i] }, { child: i === 1, beard: 0 }, { mood: (['smile', 'laugh', 'closed'] as const)[i] }));
      pen.poly(tone, [...us.map(deck), ...[...us].reverse().map((u): Dot => [x + u * 0.98, y - 0.44 + u * u * 0.4])]);
      for (const u of us) pen.limb(tone, [deck(u), [deck(u)[0], deck(u)[1] - 0.24]], [0.018, 0.018]);
      pen.curve(deep(look, tone, 0.7), 0.066, us.map((u): Dot => [deck(u)[0], deck(u)[1] - 0.25]));
      pen.curve(light(look, tone, 0.2), 0.042, us.map((u): Dot => [deck(u)[0], deck(u)[1] - 0.25]));
      for (const u of [-1.24, 1.24]) { // Lanterns at both ends
        const [lx, ly] = deck(u);
        pen.limb(tone, [[lx, ly + 0.4], [lx, ly - 0.42]], [0.04, 0.034]);
        for (const [size, by] of [[0.34, 0.16], [0.24, 0.26]]) pen.disc(withAlpha(glow, by), lx, ly - 0.56, size);
        pen.box(flame, lx - 0.075, ly - 0.66, 0.15, 0.2, 0.04);
        pen.poly(tone, [[lx - 0.12, ly - 0.65], [lx + 0.12, ly - 0.65], [lx, ly - 0.77]]);
      }
    };

    // ── Banks, reeds and families
    for (const r of rows) {
      const top = baseY + r * period - (period - wide);
      const shape = (dy0: number, dy1: number) => (c: Ctx) => {
        line(c, top + dy0, -edge, edge);
        line(c, top + dy1, edge, -edge);
        c.closePath();
      };
      pen.form(lerpColor(bank, ink, 0.4), shape(-0.02, period - wide + 0.08));
      pen.form(bank, shape(0, period - wide - 0.02), 0);
      const lighter = lerpColor(bank, pale, 0.16);
      for (const c of repeats(baseX, 0.34, halfX)) {
        const [a, b, d] = rolls(bankAt(c, r, 1), 3);
        const x = baseX + (c + a) * 0.34;
        const y = top + 0.16 + b * 0.72 + flow(x);
        if (d < 0.62) for (const k of [-1, 0, 1]) pen.line(lighter, 0.018, [x, y], [x + k * 0.035, y - 0.09 + Math.abs(k) * 0.02]);
        else pen.ball(d < 0.8 ? white : flame, x, y, 0.026, 0.024, 0, 0);
      }
      for (const c of repeats(baseX, 1.06, halfX, 1)) {
        const own = rolls(bankAt(c, r, 2), 6);
        const x = baseX + (c + 0.5 + (own[0] - 0.5) * 0.16) * 1.06;
        const y = top + 0.62 + flow(x);
        const dusk = duskOf(c, r + 300, Math.floor(own[1] * things.length), bank);
        const boat = (p: Pen, bx: number, by: number, k: number, lit: boolean, turn = 0, size = 1) => {
          if (lit) for (const [s, a] of [[0.62, 0.18], [0.42, 0.3]]) p.disc(withAlpha(glow, a), bx, by - 0.2 * size, s * size);
          p.at(bx, by, size, (q) => paperBoat(q, dusk, Math.floor(own[2] * 10) + k * 3, k, lit), turn);
        };
        if (own[3] < 0.86) {
          pen.disc(withAlpha(ink, 0.24), x, y + 0.01, 0.36, 0.05);
          pen.at(x, y, 0.84, (p) => families[wrap(c + r * 3 + Math.floor(firstFamily * 60), families.length)](p, dusk, boat), 0, own[4] < 0.5);
        } else for (let i = 0; i < 5; i++) { // Reeds
          const k = i - 2;
          pen.limb(lerpColor(green, pale, 0.12), [[x + k * 0.07, y + 0.24], [x + k * 0.1, y - 0.2], [x + k * 0.18, y - 0.56 + Math.abs(k) * 0.08]], [0.02, 0.016, 0.008]);
          if (i % 2) pen.limb(wood, [[x + k * 0.15, y - 0.4 + Math.abs(k) * 0.08], [x + k * 0.19, y - 0.6 + Math.abs(k) * 0.08]], [0.04, 0.034]);
        }
      }
      for (const bridge of bridges) if (bridge.r === r && Math.abs(bridge.x) < halfX + 1.7) drawBridge(bridge.x, r);
    }
    ctx.restore();
  },
};
