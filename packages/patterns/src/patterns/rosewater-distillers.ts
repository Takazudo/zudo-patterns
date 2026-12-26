import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'kettleSize', label: 'Kettle Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'roses', label: 'Roses', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'valley', label: 'Valley', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

/** An animal on four legs, looking right, about one unit long, with its back at 0.6 */
function fourLegs(pen: Pen, kind: Beast, coat: Coat, own: { mood?: Mood; step?: number; load?: (pen: Pen) => void; hat?: (pen: Pen) => void; low?: boolean } = {}) {
  const { fur, mark, soft } = coat;
  const { mood = 'smile', step = 0.05, low = false } = own;
  const short = kind === 'pig' || kind === 'sheep' ? 0.1 : 0;
  const legs = kind === 'sheep' ? fur : fur;
  const top = -0.62 + short;
  for (const [x, k, far] of [[-0.24, 1, 1], [0.24, -1, 1], [-0.32, -1, 0], [0.3, 1, 0]] as const) {
    pen.limb(far ? deep(pen.look, legs, 0.2) : legs, [[x, top + 0.24], [x + k * step * 0.5 - 0.02, top / 2 + 0.06], [x + k * step, -0.04]], [0.07, 0.045, 0.036]);
    pen.box(deep(pen.look, mark, 0.3), x + k * step - 0.045, -0.05, 0.1, 0.05, [0.02, 0.03, 0, 0]);
  }
  if (kind === 'pig') pen.curve(fur, 0.035, [[-0.44, top + 0.12], [-0.54, top + 0.04], [-0.5, top - 0.04], [-0.46, top + 0.03], [-0.58, top + 0.02]]);
  else if (kind === 'donkey') pen.limb(mark, [[-0.42, top + 0.06], [-0.54, top + 0.2], [-0.54, top + 0.42]], [0.03, 0.022, 0.05]);
  else if (kind === 'dog') pen.limb(fur, [[-0.4, top + 0.08], [-0.54, top - 0.06], [-0.5, top - 0.22]], [0.045, 0.036, 0.02]);
  else pen.limb(kind === 'sheep' ? mark : fur, [[-0.42, top + 0.06], [-0.52, top + 0.1]], [0.05, 0.03]);
  const [hx, hy] = low ? [0.62, top + 0.2] : [0.58, top - 0.22];
  if (kind !== 'pig') pen.limb(kind === 'sheep' ? mark : fur, [[0.3, top + 0.14], [hx - 0.06, hy + 0.06]], [0.13, 0.09]);
  if (kind === 'sheep') {
    for (let i = 0; i < 10; i++) pen.ball(mark, Math.cos(i * 0.63) * 0.34, top + 0.15 + Math.sin(i * 0.63) * 0.15, 0.13, 0.12);
    pen.disc(mark, 0, top + 0.15, 0.38, 0.18);
  } else {
    const wide = kind === 'pig' ? 0.24 : 0.17;
    pen.blob(fur, [[-0.42, top + 0.06], [-0.1, top], [0.32, top - 0.02], [0.44, top + 0.16], [0.28, top + wide * 1.8], [-0.1, top + wide * 2], [-0.4, top + wide * 1.7], [-0.47, top + 0.2]]);
    pen.disc(soft, 0, top + wide * 1.7, 0.24, 0.05);
  }
  own.load?.(pen);
  pen.at(hx + (kind === 'pig' ? -0.12 : 0), hy + (kind === 'pig' ? 0.24 : 0), kind === 'pig' ? 0.2 : 0.17, (h) => {
    drawBeast(h, kind, coat, 0.8, mood);
    own.hat?.(h);
  }, 0.08, false, pen.rim / 0.17);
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

// ── Roses ─────────

function rose(pen: Pen, x: number, y: number, r: number, color: string, turn: number) {
  const { look } = pen;
  const small = pen.pixel * r < 9;
  const [dark, pale] = [deep(look, color, 0.34), light(look, color, 0.34)];
  if (small) {
    pen.disc(color, x, y, r);
    pen.arc(dark, r * 0.2, x, y, r * 0.42, turn, turn + 4.2);
    return;
  }
  pen.form(color, (c) => {
    for (let k = 0; k < 5; k++) {
      const [px, py] = polar(r * 0.46, turn + k * 1.257, x, y);
      c.moveTo(px + r * 0.6, py);
      c.arc(px, py, r * 0.6, 0, TAU);
    }
  });
  for (let k = 0; k < 5; k++) pen.arc(k % 2 ? pale : dark, r * 0.1, ...polar(r * 0.32, turn + k * 1.257, x, y), r * 0.52, turn + k * 1.257 - 0.9, turn + k * 1.257 + 0.9);
  pen.disc(dark, x, y, r * 0.44);
  pen.stroke(pale, r * 0.13, (c) => {
    for (let i = 0; i <= 16; i++) c.lineTo(...polar(r * (0.05 + i * 0.021), turn + i * 0.62, x, y));
  });
}

// ── Kettles, feet at zero ─────────

interface Metal {
  copper: string;
  dark: string;
  shine: string;
  inlay: string;
}

/** Outlines of four kettles, their right halves from the foot up to the neck */
const BELLIES: readonly { points: readonly Dot[]; neck: number }[] = [
  { points: [[0.2, 0], [0.38, -0.16], [0.42, -0.34], [0.33, -0.54], [0.14, -0.68]], neck: -0.68 },
  { points: [[0.3, 0], [0.43, -0.12], [0.4, -0.3], [0.24, -0.52], [0.13, -0.76]], neck: -0.76 },
  { points: [[0.22, 0], [0.36, -0.1], [0.36, -0.22], [0.27, -0.33], [0.35, -0.46], [0.29, -0.6], [0.13, -0.7]], neck: -0.7 },
  { points: [[0.18, 0], [0.45, -0.18], [0.46, -0.3], [0.2, -0.5], [0.12, -0.62]], neck: -0.62 },
];

function kettle(pen: Pen, shape: number, art: number, { copper, dark, shine, inlay }: Metal, stove: string, tile: string, flame: string) {
  const { look } = pen;
  // The stove
  pen.box(stove, -0.42, -0.3, 0.84, 0.3, 0.02);
  for (let i = 0; i < 7; i++) pen.poly(i % 2 ? tile : light(look, stove, 0.4), [[-0.36 + i * 0.12, -0.29], [-0.3 + i * 0.12, -0.24], [-0.36 + i * 0.12, -0.19], [-0.42 + i * 0.12, -0.24]].map(([x, y]): Dot => [Math.max(-0.41, Math.min(0.41, x)), y]), 0);
  pen.form(deep(look, stove, 0.75), (c) => {
    c.moveTo(-0.14, 0);
    c.lineTo(-0.14, -0.08);
    c.quadraticCurveTo(-0.1, -0.16, 0, -0.18);
    c.quadraticCurveTo(0.1, -0.16, 0.14, -0.08);
    c.lineTo(0.14, 0);
    c.closePath();
  });
  for (const [x, h] of [[-0.07, 0.09], [0.06, 0.08], [0, 0.13]] as const) pen.blob(flame, [[x - 0.045, 0], [x - 0.03, -h * 0.5], [x, -h], [x + 0.03, -h * 0.5], [x + 0.045, 0]], 0);

  const { points, neck } = BELLIES[shape % BELLIES.length];
  const at = -0.28;
  // The pipe that carries the steam to the jar
  const head = neck + at;
  pen.limb(copper, [[0.04, head - 0.2], [0.3, head - 0.24], [0.52, head + 0.06], [0.62, -0.3]], [0.07, 0.055, 0.045, 0.036]);
  pen.curve(shine, 0.018, [[0.1, head - 0.23], [0.3, head - 0.25], [0.5, head + 0.03]]);
  for (const [x, y, t] of [[0.32, head - 0.23, 0.4], [0.56, head + 0.18, 1.35]] as const) pen.at(x, y, 1, (p) => p.box(inlay, -0.02, -0.065, 0.04, 0.13, 0.012), t);
  const outline: Dot[] = [...points.map(([x, y]): Dot => [x, y + at]), ...[...points].reverse().map(([x, y]): Dot => [-x, y + at])];
  const belly = (c: Ctx) => {
    const half = points.length;
    c.moveTo(-points[0][0], at);
    c.lineTo(points[0][0], at);
    for (let i = 1; i < outline.length; i++) {
      const [a, b] = [outline[i - 1], outline[i]];
      if (i === half) {
        c.lineTo(...b);
        continue;
      }
      const side = i < half ? 1 : -1;
      c.quadraticCurveTo((a[0] + b[0]) / 2 + side * 0.025, (a[1] + b[1]) / 2, ...b);
    }
    c.closePath();
  };
  pen.form(copper, belly);
  pen.clip(belly, () => {
    pen.facet(withAlpha(dark, 0.45), [0.2, 0], [0.5, 0], [0.5, -1.2], [0.24, -1.2]);
    // Engraved bands
    const high = -neck;
    [0.12, 0.42, 0.7].forEach((t, i) => {
      const [y, h] = [at - high * t, high * 0.2];
      pen.flat(i === 1 ? inlay : dark, -0.5, y - h, 1, h);
      const tone = i === 1 ? dark : inlay;
      const kind = (art + i) % 5;
      const n = 11;
      for (let k = 0; k < n; k++) {
        const x = -0.5 + ((k + 0.5) / n) * 1;
        if (kind === 0) pen.facet(tone, [x - 0.045, y - 0.015], [x, y - h + 0.015], [x + 0.045, y - 0.015]);
        else if (kind === 1) pen.disc(tone, x, y - h / 2, 0.03);
        else if (kind === 2) {
          pen.facet(tone, [x, y - 0.01], [x + 0.04, y - h / 2], [x, y - h + 0.01], [x - 0.04, y - h / 2]);
          pen.disc(copper, x, y - h / 2, 0.013);
        } else if (kind === 3) pen.arc(tone, 0.02, x, y - 0.02, 0.036, Math.PI, TAU);
        else for (const way of [-1, 1]) pen.disc(tone, x + way * 0.02, y - h / 2, 0.034, 0.014, way * 0.8);
      }
      for (const edge of [y, y - h]) pen.line(shine, 0.016, [-0.5, edge], [0.5, edge]);
    });
    pen.limb(withAlpha(shine, 0.75), [[-0.26, at - 0.16], [-0.27, at - high * 0.42], [-0.17, at - high * 0.72]], [0.018, 0.026, 0.014], 0);
  });
  // The helmet, shaped like an onion
  pen.box(inlay, -0.17, head - 0.05, 0.34, 0.07, 0.02);
  pen.form(copper, (c) => {
    c.moveTo(-0.15, head - 0.05);
    c.bezierCurveTo(-0.3, head - 0.2, -0.12, head - 0.3, 0, head - 0.44);
    c.bezierCurveTo(0.12, head - 0.3, 0.3, head - 0.2, 0.15, head - 0.05);
    c.closePath();
  });
  for (const x of [-0.08, 0, 0.08]) pen.curve(dark, 0.014, [[x, head - 0.07], [x * 1.5, head - 0.18], [x * 0.2, head - 0.36]]);
  pen.curve(shine, 0.02, [[-0.14, head - 0.1], [-0.16, head - 0.17], [-0.08, head - 0.26]]);
  pen.ball(inlay, 0, head - 0.46, 0.035);
}

/** Steam in curls, from zero upwards */
function steam(pen: Pen, color: string, form: number, tint: string) {
  const spiral = (x: number, y: number, r: number, way: number, from: Dot): Dot[] => [from, [mix(from[0], x, 0.4) - way * 0.05, mix(from[1], y, 0.6)], ...Array.from({ length: 9 }, (_, i) => polar(r * (1 - i / 11), Math.PI * (way > 0 ? 1 : 0) + way * i * 0.72, x, y))];
  const [a, b] = form % 2 ? [1, -1] : [-1, 1];
  const lines: { points: Dot[]; w: number }[] = [
    { points: spiral(a * 0.17, -0.38, 0.12, a, [0, 0]), w: 0.036 },
    { points: spiral(b * 0.15, -0.6, 0.1, b, [a * 0.03, -0.22]), w: 0.03 },
  ];
  if (form === 3) { // One of them has become a rose
    pen.curve(color, 0.05, [[0, 0], [-0.07, -0.13], [0.04, -0.26], [0, -0.34]]);
    for (const k of [-1, 1]) pen.disc(color, k * 0.1, -0.22, 0.09, 0.036, -k * 0.5);
    rose(pen, 0, -0.52, 0.21, tint, 0.3);
    return;
  }
  for (const { points, w } of lines) pen.curve(deep(pen.look, color, 0.5), w + 0.026, points);
  for (const { points, w } of lines) pen.curve(color, w, points);
}

// ── Everybody at work ─────────

interface Works {
  look: Look;
  metal: Metal;
  white: string;
  leaf: string;
  petal: (k: number) => string;
  any: (k: number) => string;
  wood: string;
  person: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
}
type Task = { wide: number; draw: (pen: Pen, works: Works) => void };

const basketOf = (pen: Pen, w: Works, x: number, y: number, wide: number, heap: number) => {
  const tone = light(w.look, w.wood, 0.42);
  for (let i = 0; i < heap; i++) rose(pen, x + (((i * 5) % 4) - 1.5) * wide * 0.23, y - wide * 0.52 - (i % 3) * wide * 0.12, wide * 0.19, w.petal(i), i);
  pen.form(tone, (c) => {
    c.moveTo(x - wide * 0.5, y - wide * 0.46);
    c.quadraticCurveTo(x, y - wide * 0.34, x + wide * 0.5, y - wide * 0.46);
    c.lineTo(x + wide * 0.36, y);
    c.quadraticCurveTo(x, y + wide * 0.08, x - wide * 0.36, y);
    c.closePath();
  });
  for (const t of [0.16, 0.3]) pen.curve(deep(w.look, tone, 0.35), wide * 0.04, [[x - wide * (0.36 + t * 0.3), y - wide * t], [x, y - wide * (t - 0.1)], [x + wide * (0.36 + t * 0.3), y - wide * t]]);
};
const bottle = (pen: Pen, x: number, y: number, tall: number, color: string, cap: string) => {
  pen.blob(color, [[x - tall * 0.05, y - tall * 0.8], [x + tall * 0.05, y - tall * 0.8], [x + tall * 0.08, y - tall * 0.55], [x + tall * 0.26, y - tall * 0.26], [x + tall * 0.17, y], [x - tall * 0.17, y], [x - tall * 0.26, y - tall * 0.26], [x - tall * 0.08, y - tall * 0.55]]);
  pen.ball(cap, x, y - tall * 0.9, tall * 0.09, tall * 0.12);
  pen.disc(light(pen.look, color, 0.6), x - tall * 0.1, y - tall * 0.28, tall * 0.04, tall * 0.1);
};
const cap = (color: string, trim: string) => (h: Pen) => {
  h.form(color, (c) => {
    c.moveTo(-0.92, -0.42);
    c.quadraticCurveTo(-0.86, -1.3, 0, -1.32);
    c.quadraticCurveTo(0.86, -1.3, 0.92, -0.42);
    c.quadraticCurveTo(0, -0.7, -0.92, -0.42);
  });
  h.curve(trim, 0.15, [[-0.86, -0.54], [0, -0.8], [0.86, -0.54]]);
};

const TASKS: readonly Task[] = [
  { wide: 1.05, draw: (pen, w) => { // A hill of petals on four legs
    const fur = lerpColor(near(w.look, 28, 0.5), lerpColor(w.look.ink, w.look.pale, 0.5), 0.6);
    pen.at(0, 0, 0.92, (p) => fourLegs(p, 'donkey', { fur, mark: deep(w.look, fur, 0.45), soft: light(w.look, fur, 0.6), pink: near(w.look, 8, 0.62) }, { mood: 'closed', step: 0.08, load: (q) => {
      q.blob(w.any(0), [[-0.4, -0.62], [0.24, -0.64], [0.27, -0.3], [0, -0.22], [-0.38, -0.3]]);
      q.line(w.metal.inlay, 0.03, [-0.36, -0.36], [0.24, -0.36]);
      const spots: Dot[] = [[-0.32, -0.68], [-0.1, -0.7], [0.14, -0.7], [-0.24, -0.86], [0, -0.9], [0.18, -0.84], [-0.12, -1.04], [0.06, -1.06], [-0.02, -1.2]];
      spots.forEach(([x, y], i) => rose(q, x, y, 0.145, w.petal(i), i * 1.3));
    } }));
  } },
  { wide: 0.75, draw: (pen, w) => { // The master smells
    pen.at(-0.1, 0, 1, (p) => w.person(p, 1, { hands: [[-0.15, -0.5], [0.13, -0.8]], arms: [1, 1], face: 0.5, nod: -0.14 }, { child: false, cut: 'coat', beard: 2, style: 0, hair: distinct(w.look.skins[1], [lerpColor(w.look.pale, w.look.ink, 0.14)], 0) }, { mood: 'closed', hat: cap(w.any(1), w.metal.inlay), held: [null, (q) => bottle(q, 0.03, 0.03, 0.24, near(w.look, 350, 0.6), w.metal.inlay)] }));
    for (const [x, y] of [[0.2, -1.02], [0.34, -0.9]]) pen.curve(w.white, 0.022, [[x, y], [x + 0.07, y - 0.08], [x + 0.01, y - 0.16], [x + 0.08, y - 0.24]]);
  } },
  { wide: 1.25, draw: (pen, w) => { // One drop, four carriers
    for (const [x, k] of [[-0.36, 1], [0.24, 2]] as const) pen.at(x, -0.06, 0.74, (p) => w.person(p, k, { hands: [[-0.1, -0.98], [0.14, -0.98]], arms: [-1, 1], face: 0.6, feet: [[-0.12, 0], [0.1, 0]], legs: [-1, -1] }, { child: true, beard: 0 }));
    pen.limb(w.wood, [[-0.62, -0.79], [0.62, -0.79]], [0.022, 0.022]);
    for (const [x, k] of [[-0.24, 3], [0.38, 4]] as const) pen.at(x, 0.02, 0.76, (p) => w.person(p, k, { hands: [[-0.1, -1.02], [0.14, -1.02]], arms: [-1, 1], face: 0.6, feet: [[-0.1, 0], [0.13, 0]], legs: [-1, -1] }, { child: true, beard: 0 }, { mood: k > 3 ? 'open' : 'smile' }));
    pen.box(w.any(0), -0.6, -0.84, 1.2, 0.05, 0.02);
    const tear = near(w.look, 200, 0.74);
    pen.blob(tear, [[0, -1.46], [0.09, -1.24], [0.2, -1.04], [0.14, -0.88], [0, -0.84], [-0.14, -0.88], [-0.2, -1.04], [-0.09, -1.24]]);
    pen.curve(w.white, 0.034, [[-0.1, -1.1], [-0.12, -1.0], [-0.06, -0.92]]);
  } },
  { wide: 0.95, draw: (pen, w) => { // The bee has applied for a job
    pen.at(-0.26, 0, 0.98, (p) => w.person(p, 1, { hands: [[-0.1, -0.52], [0.16, -0.54]], arms: [1, -1], face: 0.5 }, { child: false, specs: true, cut: 'jacket' }, { mood: 'calm', hat: cap(w.any(1), w.white) }));
    pen.box(w.wood, -0.38, -0.46, 0.5, 0.06, 0.015);
    pen.box(light(w.look, w.wood, 0.25), -0.34, -0.4, 0.42, 0.4);
    pen.at(-0.13, -0.2, 0.3, (p) => rose(p, 0, 0, 0.3, w.petal(1), 0));
    pen.at(0.32, -0.66, 1, (p) => {
      const yellow = near(w.look, 46, 0.76);
      for (const [x, t] of [[-0.02, 0.3], [0.09, 0.8]]) p.ball(withAlpha(w.white, 0.85), x, -0.2, 0.075, 0.14, t);
      const body = (c: Ctx) => c.ellipse(0.02, 0, 0.2, 0.145, 0.15, 0, TAU);
      p.form(yellow, body);
      p.clip(body, () => {
        for (const x of [0.02, 0.14]) p.flat(w.look.ink, x, -0.2, 0.06, 0.4);
      });
      p.disc(w.look.ink, -0.1, -0.03, 0.02, 0.026);
      p.arc(w.look.ink, 0.014, -0.11, 0.03, 0.035, 0.2, 2.6);
      for (const k of [0, 1]) p.curve(w.look.ink, 0.014, [[-0.1, -0.12], [-0.13 - k * 0.04, -0.2], [-0.17 - k * 0.05, -0.2]]);
      p.box(w.white, -0.27, -0.02, 0.13, 0.16, 0.01);
      p.at(-0.205, 0.06, 0.1, (q) => rose(q, 0, 0, 0.4, w.petal(0), 1));
      p.box(w.any(2), 0.0, 0.13, 0.15, 0.12, 0.02);
    });
  } },
  { wide: 0.9, draw: (pen, w) => { // The cat smells wonderful and hates it
    const fur = distinct(w.any(0), [near(w.look, 28, 0.56), lerpColor(w.look.ink, w.look.pale, 0.6), w.look.pale], 60);
    pen.at(0.24, 0, 0.82, (p) => sitCat(p, coatOf(w.look, fur), -0.2, 'sour', (h) => {
      for (const [x, y] of [[-0.6, -0.86], [0, -1.02], [0.6, -0.86]]) rose(h, x, y, 0.34, w.petal(1), x);
    }));
    for (const x of [-0.02, 0.5]) pen.curve(light(w.look, w.petal(0), 0.3), 0.024, [[x, -0.72], [x + 0.06, -0.8], [x, -0.88], [x + 0.06, -0.96]]);
    pen.at(-0.26, 0, 0.8, (p) => w.person(p, 1, { hands: [[-0.14, -0.5], [0.2, -0.72]], arms: [1, 1], face: 0.5 }, { child: true, beard: 0 }, { mood: 'laugh', held: [null, (q) => q.at(0.02, 0, 1, (z) => bottle(z, 0, 0.02, 0.2, w.petal(2), w.metal.inlay), 0.7)] }));
  } },
  { wide: 0.9, draw: (pen, w) => { // Grandmother sorts petals
    pen.at(-0.1, -0.1, 0.96, (p) => {
      p.box(w.any(1), -0.28, -0.03, 0.56, 0.14, 0.05);
      w.person(p, 1, { hip: [0, -0.1], neck: [0, -0.42], feet: [[0.14, -0.01], [-0.14, -0.01]], legs: [-1, 1], hands: [[-0.13, -0.2], [0.17, -0.3]], arms: [1, -1], face: 0.2 }, { child: false, cut: 'trousers', beard: 0, style: 1, specs: true, hair: lerpColor(w.look.pale, w.look.ink, 0.16) }, { mood: 'smile' });
    });
    basketOf(pen, w, 0.34, 0, 0.36, 8);
    for (const [x, y] of [[-0.42, -0.02], [0.08, 0], [-0.3, 0.02]]) pen.disc(w.petal(0), x, y, 0.035, 0.022, x * 5);
  } },
  { wide: 0.7, draw: (pen, w) => { // The harvest on the head
    pen.at(-0.02, 0, 0.98, (p) => w.person(p, 1, { hands: [[-0.17, -1.06], [0.19, -0.5]], arms: [-1, -1], face: 0.4, feet: [[-0.09, 0], [0.1, 0]], legs: [-1, -1] }, { child: false, cut: 'dress', beard: 0 }));
    basketOf(pen, w, -0.02, -1.0, 0.42, 9);
  } },
  { wide: 0.95, draw: (pen, w) => { // Bottles for the whole valley
    pen.at(0.02, 0, 0.98, (p) => w.person(p, 1, { hands: [[-0.2, -0.6], [0.22, -0.84]], arms: [1, 1], face: 0 }, { child: false, cut: 'coat', beard: 1 }, { mood: 'laugh', hat: cap(w.any(2), w.metal.inlay), held: [null, (q) => bottle(q, 0, 0.03, 0.22, w.petal(0), w.metal.inlay)] }));
    pen.box(w.any(0), -0.44, -0.42, 0.88, 0.42, 0.02);
    pen.box(light(w.look, w.wood, 0.3), -0.48, -0.46, 0.96, 0.06, 0.02);
    for (let i = 0; i < 4; i++) pen.arc(w.metal.inlay, 0.02, -0.33 + i * 0.22, -0.36, 0.1, 0.1, Math.PI - 0.1);
    [-0.36, -0.2, 0.2, 0.36].forEach((x, i) => bottle(pen, x, -0.46, [0.26, 0.2, 0.24, 0.3][i], [w.petal(1), w.leaf, w.petal(0), near(w.look, 205, 0.6)][i], w.metal.inlay));
  } },
  { wide: 0.9, draw: (pen, w) => { // One stirs with a long spoon, the small one tastes the air
    pen.at(-0.18, 0, 0.96, (p) => w.person(p, 1, { hands: [[0, -0.6], [0.22, -0.68]], arms: [1, -1], face: 0.5, neck: [0.04, -0.78] }, { child: false, cut: 'skirt', beard: 0, style: 2 }, { mood: 'smile' }));
    pen.at(0.34, 0, 0.7, (p) => w.person(p, 2, { hands: [[-0.15, -0.5], [0.15, -0.5]], face: -0.5, nod: -0.2 }, { child: true, beard: 0 }, { mood: 'closed' }));
    pen.limb(w.wood, [[-0.26, -0.44], [0.16, -0.78]], [0.014, 0.014]);
    pen.ball(w.wood, 0.2, -0.81, 0.07, 0.05, -0.7);
    rose(pen, 0.2, -0.87, 0.06, w.petal(1), 0);
  } },
];

// scheme-mode: semantic — copper and roses in the colours of the palette
export const rosewaterDistillers: PatternGenerator = {
  name: 'rosewater-distillers',
  displayName: 'Rosewater Distillers',
  description:
    'In the valley of roses the copper kettles sing: donkeys arrive under hills of petals, a master smells with closed eyes, one drop is carried by four, a bee has applied for a job, a cat smells wonderful and hates it, and the steam forms a rose.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kettleSize = getParam(options, paramDefs, 'kettleSize');
    const roses = getParam(options, paramDefs, 'roses');
    const valley = getParam(options, paramDefs, 'valley');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstTask, bend, tileRoll] = rolls(forkRand(rand), 5);
    const tasks = mixed(TASKS, forkRand(rand));
    const kettleAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const roseAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.25, 74, 0.013);

    const one = look.brights[0];
    const mono = (hue: number, level: number) => (look.single ? toned(look, one, level) : near(look, hue, level));
    const white = lerpColor(pale, '#ffffff', 0.3);
    const copper = look.single ? toned(look, one, 0.62) : lerpColor(near(look, 20, 0.56), near(look, 34, 0.56), 0.35);
    const metal: Metal = { copper, dark: deep(look, copper, 0.5), shine: light(look, copper, 0.55), inlay: mono(46, 0.8) };
    const leaf = mono(140, night ? 0.4 : 0.46);
    const petals = [mono(350, 0.52), mono(350, 0.78), mono(8, 0.64), white];
    const wood = lerpColor(mono(26, 0.4), ink, 0.1);
    const grounds = [0, 1, 2].map((i) => lerpColor(mono([42, 350, 165][i], (night ? [0.3, 0.26, 0.24] : [0.86, 0.84, 0.76])[i]), bg, 0.24));
    const tiles = [0, 1, 2].map((i) => {
      const base = mono([205, 170, 230][i], [0.4, 0.5, 0.34][i]);
      return { base, a: white, b: [mono(46, 0.76), mono(8, 0.56), mono(350, 0.7)][i], kind: [10, 13, 7][i] };
    });

    const [stepX, stepY] = [1.7, 2.04];
    const [baseX, baseY] = [slideX * stepX, slideY * stepY];
    const lift = 0.06 + valley * 0.2;
    const flow = (x: number, r: number) => Math.sin(x * 0.82 + bend * TAU + r * 1.9) * lift + Math.sin(x * 0.37 + r) * lift * 0.5;
    const edge = Math.ceil((halfX + 0.4) / 0.2) * 0.2;
    const hill = (r: number, dy: number) => (c: Ctx) => {
      const y = baseY + r * stepY + dy;
      for (let i = -Math.round(edge / 0.2); i <= Math.round(edge / 0.2); i++) c.lineTo(i * 0.2, y + flow(i * 0.2, r));
      c.lineTo(edge, y + stepY + 1.4);
      c.lineTo(-edge, y + stepY + 1.4);
      c.closePath();
    };
    const roseRow = (r: number, dy: number, gap: number, size: number, share: number, id: number, faint: number, ground: string) => {
      for (const c of repeats(baseX, gap, halfX, gap * 2)) {
        const own = rolls(roseAt(c, r, id), 4);
        const x = baseX + (c + 0.5 + (own[0] - 0.5) * 0.24) * gap;
        const y = baseY + r * stepY + dy + flow(x, r) + (own[1] - 0.5) * size * 0.5;
        if (y < -halfY - 0.4 || y > halfY + 0.4) continue;
        const green = faint ? lerpColor(leaf, ground, faint) : light(look, leaf, 0.16);
        for (const k of [-1, 1]) pen.ball(green, x + k * gap * 0.4, y + size * 0.4, gap * 0.26, size * 0.32, k * 0.5, faint ? 0 : pen.rim * 0.7);
        const color = petals[Math.floor(own[2] * petals.length)];
        if (own[3] < share) rose(pen, x, y, size * (0.85 + own[2] * 0.3), faint ? lerpColor(color, ground, faint) : color, own[0] * 6);
      }
    };

    pen.flat(grounds[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const r of repeats(baseY, stepY, halfY, stepY)) {
      const y = baseY + r * stepY;
      if (y - stepY > halfY + 0.4 || y < -halfY - 0.8) continue;
      const ground = grounds[wrap(r, 3)];
      const colX = (c: number) => baseX + (c + wrap(r, 2) / 2) * stepX;
      const cols = repeats(baseX + (wrap(r, 2) * stepX) / 2, stepX, halfX, stepX);
      // ── The hill behind, planted in rows
      pen.form(ground, hill(r, -stepY + 0.42), 0);
      for (const [dy, i] of [[-1.36, 0], [-1.08, 1], [-0.8, 2]] as const) roseRow(r, dy, 0.31, 0.075 + i * 0.008, roses, 10 + i, 0.42, ground);
      // ── Pointed arches with tiles
      for (const c of cols) {
        const x = colX(c);
        const foot = y + flow(x, r);
        const { base, a, b, kind } = tiles[wrap(c + r + Math.floor(tileRoll * 3), 3)];
        const arch = (more: number) => (k: Ctx) => {
          const w = 0.54 + more;
          k.moveTo(x - w, foot);
          k.lineTo(x - w, foot - 1.0);
          k.bezierCurveTo(x - w, foot - 1.34, x - w * 0.42, foot - 1.42, x, foot - 1.7 - more * 1.3);
          k.bezierCurveTo(x + w * 0.42, foot - 1.42, x + w, foot - 1.34, x + w, foot - 1.0);
          k.lineTo(x + w, foot);
          k.closePath();
        };
        pen.form(distinct(ground, [white, metal.inlay, ink], 40), arch(0.11));
        pen.form(base, arch(0.02));
        pen.clip(arch(0), () => {
          fabric(pen, kind, [x - 0.56, foot - 1.75, x + 0.56, foot], base, lerpColor(a, base, 0.22), b, 0.22);
          pen.stroke(b, 0.05, arch(-0.035));
        });
        for (let i = 0; i < 4; i++) for (const k of [-1, 1]) pen.disc(base, x + k * 0.595, foot - 0.14 - i * 0.26, 0.03);
      }
      // ── The hedge
      pen.form(leaf, (k) => {
        const n = Math.ceil(edge / 0.16);
        for (let i = -n; i <= n; i++) {
          const x = i * 0.16;
          k.arc(x, y - 0.24 + flow(x, r) + (wrap(i, 3) - 1) * 0.02, 0.105, Math.PI, 0);
        }
        k.lineTo(edge, y + 0.4);
        k.lineTo(-edge, y + 0.4);
        k.closePath();
      });
      roseRow(r, -0.2, 0.25, 0.09, roses, 1, 0, leaf);
      const path = lerpColor(grounds[wrap(r + 1, 3)], mono(34, night ? 0.4 : 0.7), 0.5);
      pen.form(path, hill(r, -0.06));
      // ── Kettles
      for (const c of cols) {
        const own = rolls(kettleAt(c, r), 5);
        const x = colX(c);
        if (Math.abs(x) > halfX + 1.1) continue;
        const foot = y + flow(x, r);
        const mirror = own[0] < 0.5;
        const shape = wrap(c + r * 2, 4);
        const size = 0.92 * kettleSize;
        pen.disc(withAlpha(ink, 0.18), x, foot + 0.04, 0.56, 0.06);
        const way = mirror ? -1 : 1;
        const top = foot + 0.04 + (BELLIES[shape].neck - 0.28 - 0.5) * size;
        pen.at(x, top, 1.15, (p) => steam(p, white, shape, petals[1]));
        pen.at(x, foot + 0.04, size, (p) => kettle(p, shape, Math.floor(own[1] * 5), metal, lerpColor(mono(14, 0.5), ink, 0.1), tiles[Math.floor(own[2] * 3)].base, mono(38, 0.76)), 0, mirror);
        // The jar for what drips out of the pipe
        pen.at(x + way * 0.62 * size, foot + 0.07, 0.36, (p) => {
          const glaze = tiles[wrap(c + r + 1, 3)];
          p.blob(glaze.base, [[-0.2, -0.78], [0.2, -0.78], [0.26, -0.62], [0.42, -0.34], [0.26, 0], [-0.26, 0], [-0.42, -0.34], [-0.26, -0.62]]);
          for (const k of [-0.2, 0, 0.2]) p.disc(glaze.b, k, -0.34, 0.07);
          p.line(white, 0.05, [-0.3, -0.5], [0.3, -0.5]);
        }, 0, false, 0.036);
      }
      // ── The people of the valley
      for (const c of cols) {
        const own = rolls(peopleAt(c, r), 3);
        const x = colX(c) + stepX / 2;
        if (Math.abs(x) > halfX + 0.9) continue;
        const foot = y + 0.24 + flow(x, r);
        const start = Math.floor(own[0] * 20);
        const task = tasks[wrap(c + r * 4 + Math.floor(firstTask * 45), tasks.length)];
        pen.disc(withAlpha(ink, 0.18), x, foot, task.wide * 0.42, 0.05);
        pen.at(x, foot, 0.8, (p) => task.draw(p, {
          look,
          metal,
          white,
          leaf,
          wood,
          petal: (k) => petals[wrap(start + k, petals.length)],
          any: (k) => distinct(path, [look.brights[wrap(start + k, look.brights.length)], look.brights[wrap(start + k + 1, look.brights.length)], white, ink], 70),
          person: (q, k, pose, change = {}, extra = {}) => {
            const wear = wearOf(look, peopleAt(c, r, k), leaf);
            drawPerson(q, { ...wear, ...(change.child ? { hair: distinct(wear.skin, [look.hairs[wrap(c + k, 5)], look.hairs[0], look.hairs[4]], 55) } : {}), ...change }, posed(pose), extra);
          },
        }), 0, own[1] < 0.5);
      }
      // ── Roses at the edge of the path
      roseRow(r, 0.36, 0.34, 0.08, roses * 0.8, 2, 0, leaf);
    }
    ctx.restore();
  },
};
