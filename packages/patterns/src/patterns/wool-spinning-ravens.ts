import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ravenSize', label: 'Raven Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'threads', label: 'Threads', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'wool', label: 'Wool', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Lays things of different widths side by side, over and over, and returns those that can show */
function chain<T extends { wide: number }>(items: readonly T[], from: number, halfX: number, margin = 1): { item: T; x: number; index: number }[] {
  const period = items.reduce((sum, { wide }) => sum + wide, 0);
  const result: { item: T; x: number; index: number }[] = [];
  for (let lap = Math.floor((-halfX - margin - from) / period) - 1; from + lap * period < halfX + margin; lap++) {
    let left = from + lap * period;
    items.forEach((item, i) => {
      const x = left + item.wide / 2;
      left += item.wide;
      if (x > -halfX - margin && x < halfX + margin) result.push({ item, x, index: lap * items.length + i });
    });
  }
  return result;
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

// ── Ravens and wool ─────────

interface Hall {
  look: Look;
  sky: string;
  feather: string;
  /** Edges and small lines on the feathers */
  shine: string;
  beak: string;
  wood: string;
  yarns: readonly string[];
  wool: number;
  dressed: (k: number) => Wear;
  yarn: (k: number) => string;
}

/** A ball of yarn of radius r */
function yarnBall(pen: Pen, color: string, x: number, y: number, r: number, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.ball(color, 0, 0, 1, 1);
    p.clip((c) => c.arc(0, 0, 0.98, 0, TAU), () => {
      const [dark, pale] = [deep(p.look, color, 0.32), light(p.look, color, 0.42)];
      for (const k of [-0.6, -0.2, 0.2, 0.6]) p.stroke(dark, 0.09, (c) => c.ellipse(k * 1.6, 0.3, 0.9, 1.4, 0.6, 0, TAU));
      p.disc(color, 0.12, -0.24, 0.7, 0.62);
      for (const k of [-0.36, 0, 0.36]) p.stroke(k ? dark : pale, 0.09, (c) => c.ellipse(0.12, -0.24 + k, 0.86, 0.26, -0.5, Math.PI, TAU));
    });
  }, turn, false, 0.09);
}

/** The curl that ends wings, tails and posts */
function snail(pen: Pen, color: string, x: number, y: number, r: number, way: number, width = r * 0.34) {
  pen.stroke(color, width, (c) => {
    for (let i = 0; i <= 22; i++) {
      const t = i / 22;
      c.lineTo(...polar(r * (1 - t * 0.86), way * (t * 9.2) - Math.PI / 2, x, y));
    }
  });
}

interface RavenPose {
  /** Turn of the body, and of the head against it */
  lean?: number;
  nod?: number;
  open?: boolean;
  shut?: boolean;
  /** The near wing: closed, or stretched out like an arm to this place */
  wing?: Dot;
  /** Second wing behind the body */
  far?: Dot;
  fly?: boolean;
  held?: (pen: Pen) => void;
  hat?: (pen: Pen) => void;
}

/** A large raven looking right, about one unit tall, feet at zero */
function drawRaven(pen: Pen, hall: Hall, tone: number, pose: RavenPose = {}) {
  const { look, feather, shine, beak, yarn } = hall;
  const { lean = 0, nod = 0, open = false, shut = false, wing, far, fly = false } = pose;
  const a = yarn(tone);
  const b = yarn(tone + 1);
  const claw = (x: number, y: number) => {
    for (const k of [-1, 0, 1]) pen.limb(beak, [[x, y], [x + k * 0.05 + 0.02, y + 0.045]], [0.016, 0.01], 0.008);
  };
  if (!fly) for (const x of [-0.07, 0.07]) {
    pen.limb(beak, [[x, -0.24], [x + 0.01, -0.03]], [0.022, 0.017]);
    claw(x + 0.01, -0.04);
  }
  /** Black on black needs an edge of its own */
  const lit = (p: Pen) => new Pen(p.ctx, { ...look, ink: shine }, p.pixel, p.rim);
  /** A wing used as an arm: bands, then long feathers as fingers */
  const arm = (from: Dot, to: Dot, color: string) => {
    const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
    pen.at(from[0], from[1], 1, (plain) => {
      const p = lit(plain);
      for (const k of [-1, 0, 1]) p.limb(color, [[long * 0.6, k * 0.03], [long + 0.02 - Math.abs(k) * 0.03, k * 0.055]], [0.034, 0.018]);
      const shape: Dot[] = [[-0.08, -0.06], [long * 0.4, -0.11], [long * 0.78, -0.06], [long * 0.8, 0.05], [long * 0.4, 0.12], [-0.06, 0.08]];
      p.blob(color, shape);
      p.clip((c) => traceSmooth(c, shape), () => {
        p.line(a, 0.05, [long * 0.34, -0.2], [long * 0.38, 0.2]);
        p.line(b, 0.035, [long * 0.56, -0.2], [long * 0.58, 0.2]);
      });
      snail(p, shine, 0.02, 0, 0.055, 1, 0.017);
    }, turn);
  };
  pen.at(0, -0.24, 1, (p) => {
    p.at(0, 0.24, 1, (q) => {
      const f = lit(q);
      if (far) arm([0.0, -0.52], far, deep(look, feather, 0.3));
      // Tail
      for (const [i, y] of [-0.16, -0.23, -0.3].entries()) f.limb(feather, [[-0.16, -0.34], [-0.36, y], [-0.56 + i * 0.03, y + 0.03 - i * 0.03]], [0.08, 0.055, 0.03]);
      const body: Dot[] = [[0.12, -0.72], [0.24, -0.56], [0.23, -0.34], [0.06, -0.18], [-0.14, -0.2], [-0.27, -0.33], [-0.14, -0.52], [-0.02, -0.7]];
      f.blob(feather, body);
      q.clip((c) => traceSmooth(c, body), () => {
        for (const [y, tint] of [[-0.6, a], [-0.545, b]] as const) q.curve(tint, 0.04, [[-0.16, y - 0.05], [0.08, y + 0.05], [0.32, y - 0.02]]);
        for (let i = 0; i < 3; i++) q.arc(shine, 0.014, 0.17, -0.42 + i * 0.075, 0.05, 0.4, 2.4);
      });
      // Head and beak
      q.at(0.1, -0.76, 1, (h) => {
        const way = open ? 0.17 : 0.03;
        h.poly(beak, [[0.12, -0.02], [0.4, 0.05 + way * 0.5], [0.14, 0.07]]);
        h.form(beak, (c) => {
          c.moveTo(0.1, -0.09);
          c.quadraticCurveTo(0.34, -0.1 - way * 0.4, 0.43, 0.05 - way * 0.5);
          c.quadraticCurveTo(0.26, 0.01 - way * 0.2, 0.1, 0.03);
          c.closePath();
        });
        lit(h).blob(feather, [[-0.12, 0.08], [-0.13, -0.08], [0, -0.17], [0.13, -0.1], [0.17, 0], [0.12, 0.09], [0, 0.13]]);
        for (const k of [0, 1, 2]) lit(h).limb(feather, [[-0.06 + k * 0.03, -0.13], [-0.13 + k * 0.05, -0.23 - k * 0.012]], [0.02, 0.007], 0.01);
        if (shut) h.arc(shine, 0.018, 0.055, -0.04, 0.035, 0.1, Math.PI - 0.1);
        else {
          h.ball(look.night ? near(look, 48, 0.86) : lerpColor(near(look, 48, 0.8), look.pale, 0.3), 0.055, -0.035, 0.042, 0.042, 0, 0.01);
          h.disc(look.ink, 0.064, -0.033, 0.02);
        }
        pose.hat?.(h);
      }, nod);
      if (wing) arm([-0.02, -0.5], wing, feather);
      else {
        // Closed: bands and a curl on the shoulder
        const shape: Dot[] = [[0.1, -0.54], [0.12, -0.36], [-0.06, -0.24], [-0.4, -0.2], [-0.5, -0.24], [-0.26, -0.4], [-0.12, -0.55], [0, -0.6]];
        f.blob(feather, shape);
        q.clip((c) => traceSmooth(c, shape), () => {
          q.line(a, 0.05, [-0.2, -0.6], [-0.12, -0.1]);
          q.line(b, 0.035, [-0.28, -0.6], [-0.2, -0.1]);
          for (const k of [0, 1, 2]) q.line(shine, 0.014, [-0.24, -0.33 + k * 0.045], [-0.46, -0.25 + k * 0.024]);
        });
        snail(q, shine, 0, -0.44, 0.085, 1, 0.024);
      }
      pose.held?.(q);
    });
  }, lean);
}

const spindle = (pen: Pen, hall: Hall, x: number, y: number, tone: string, turn = 0) => pen.at(x, y, 1, (p) => {
  p.limb(hall.wood, [[0, -0.2], [0, 0.2]], [0.011, 0.013]);
  p.ball(hall.wood, 0, 0.14, 0.075, 0.024);
  p.blob(tone, [[0, -0.13], [0.055, -0.02], [0.065, 0.1], [0, 0.13], [-0.065, 0.1], [-0.055, -0.02]]);
  for (const k of [-0.05, 0.01, 0.07]) p.line(deep(p.look, tone, 0.35), 0.012, [-0.05, k + 0.012], [0.05, k - 0.012]);
}, turn);
const thread = (pen: Pen, color: string, points: readonly Dot[]) => {
  pen.curve(deep(pen.look, color, 0.6), 0.036, points);
  pen.curve(color, 0.02, points);
};

interface Scene {
  wide: number;
  /** Stands on the ridge at zero; a warp of `threads` hangs above */
  draw: (pen: Pen, hall: Hall) => void;
}

const SCENES: readonly Scene[] = [
  { wide: 1.02, draw: (pen, hall) => { // The first one spins
    const y = hall.yarn(0);
    thread(pen, y, [[0.36, -0.52], [0.42, -0.8], [0.3, -1.12]]);
    pen.at(-0.08, 0, 1, (p) => drawRaven(p, hall, 0, { nod: 0.1, wing: [0.38, -0.5], shut: true }));
    spindle(pen, hall, 0.36, -0.3, y, 0.05);
  } },
  { wide: 1.0, draw: (pen, hall) => { // The second one winds a ball as large as itself
    const y = hall.yarn(1);
    pen.at(-0.26, 0, 0.94, (p) => drawRaven(p, hall, 2, { wing: [0.32, -0.6], nod: 0.16 }));
    yarnBall(pen, y, 0.26, -0.24, 0.16 + hall.wool * 0.12, 0.3);
    thread(pen, y, [[0.3, -0.46], [0.4, -0.8], [0.24, -1.1]]);
  } },
  { wide: 1.2, draw: (pen, hall) => { // A sock for the mast
    const [y, z] = [hall.yarn(0), hall.yarn(2)];
    pen.limb(hall.wood, [[0.36, 0.06], [0.36, -1.0]], [0.032, 0.024]);
    pen.ball(hall.yarn(1), 0.36, -1.03, 0.04, 0.04);
    const sock: Dot[] = [[0.24, -0.86], [0.48, -0.86], [0.47, -0.5], [0.52, -0.36], [0.66, -0.31], [0.64, -0.21], [0.44, -0.2], [0.27, -0.27], [0.25, -0.5]];
    pen.blob(y, sock);
    pen.clip((c) => traceSmooth(c, sock), () => {
      for (const k of [-0.86, -0.7, -0.54]) pen.flat(z, 0.2, k, 0.4, 0.075);
      for (const k of [-0.66, -0.5, -0.34]) for (let i = 0; i < 6; i++) pen.line(deep(pen.look, y, 0.3), 0.012, [0.24 + i * 0.05, k], [0.265 + i * 0.05, k + 0.03], [0.29 + i * 0.05, k]);
      pen.disc(z, 0.66, -0.26, 0.09, 0.09);
    });
    pen.at(-0.24, 0, 0.94, (p) => drawRaven(p, hall, 1, { wing: [0.42, -0.62], far: [0.38, -0.72], nod: 0.06, held: (q) => {
      for (const k of [0, 1]) q.limb(hall.look.pale, [[0.34, -0.72 + k * 0.1], [0.56, -0.66 - k * 0.1]], [0.01, 0.008], 0.008);
    } }));
  } },
  { wide: 1.12, draw: (pen, hall) => { // He waits for his jumper
    const { look, wood, yarn } = hall;
    const own = hall.dressed(0);
    const cloak = distinct(hall.sky, [yarn(1), look.pale], 60);
    pen.box(wood, -0.34, -0.34, 0.66, 0.07, 0.02);
    for (const k of [-1, 1]) {
      pen.box(wood, k * 0.29 - 0.03, -0.3, 0.07, 0.3, 0.01);
      pen.ball(yarn(1), k * 0.29 + 0.005, -0.37, 0.045, 0.045);
    }
    pen.blob(cloak, [[-0.09, -0.8], [0.09, -0.8], [0.2, -0.5], [0.27, -0.12], [0, -0.06], [-0.27, -0.12], [-0.2, -0.5]]);
    pen.at(0, 0, 1.06, (p) => drawPerson(p, { ...own, cut: 'trousers', cloth: 0, wide: 1.4, beard: 0, style: 2, child: false, specs: false, hair: lerpColor(look.ink, look.pale, 0.84) }, posed({ hip: [0, -0.33], neck: [0, -0.7], hands: [[-0.16, -0.36], [0.16, -0.36]], feet: [[-0.13, 0], [0.13, 0]], legs: [1, -1], face: 0.15 }), { mood: 'calm', hat: (h) => {
      const hair = lerpColor(look.ink, look.pale, 0.84);
      h.blob(hair, [[-0.92, 0.2], [-0.5, 0.5], [0.05, 0.4], [0.6, 0.5], [0.94, 0.2], [0.9, 1.1], [0.42, 2.1], [0.05, 2.4], [-0.36, 2.1], [-0.86, 1.1]]);
      for (const k of [-0.4, 0.05, 0.5]) h.curve(deep(look, hair, 0.24), 0.08, [[k, 0.9], [k * 0.8, 1.4], [k * 0.5, 1.9]]);
      h.disc(deep(look, hair, 0.6), 0.05, 0.66, 0.2, 0.09);
      // The patch over one eye, under a wide hat
      h.line(look.ink, 0.09, [-0.92, -0.3], [0.96, 0.02]);
      h.ball(look.ink, 0.42, 0.02, 0.25, 0.23, 0, 0);
      h.ball(yarn(0), 0, -0.52, 1.7, 0.3, 0.06);
      h.form(yarn(0), (c) => {
        c.moveTo(-0.9, -0.56);
        c.quadraticCurveTo(-0.5, -1.9, 0.3, -1.76);
        c.quadraticCurveTo(0.86, -1.4, 0.9, -0.5);
        c.closePath();
      });
    } }));
    // What there is of it so far
    const [a, b] = [yarn(2), yarn(3)];
    const knit: Dot[] = [[-0.2, -0.4], [0.2, -0.4], [0.18, -0.12], [-0.18, -0.12]];
    pen.poly(a, knit);
    pen.clip((c) => knit.forEach((p) => c.lineTo(...p)), () => fabric(pen, 9, [-0.24, -0.4, 0.24, -0.1], a, b, look.pale, 0.075));
    for (const k of [-1, 1]) pen.ball(own.skin, k * 0.17, -0.38, 0.034);
    thread(pen, a, [[0.18, -0.13], [0.34, -0.04], [0.48, -0.1]]);
  } },
  { wide: 1.12, draw: (pen, hall) => { // Thin and pleased
    const { look, yarn } = hall;
    const skin = lerpColor(look.pale, look.single ? look.ink : near(look, 10, 0.6), look.single ? 0.12 : 0.28);
    const face = lerpColor(look.ink, look.pale, 0.2);
    pen.at(-0.04, 0, 0.92, (p) => {
      for (const [x, k] of [[-0.2, 1], [0.16, -1], [-0.26, -1], [0.22, 1]] as const) p.limb(face, [[x, -0.36], [x + k * 0.03, -0.03]], [0.034, 0.022]);
      p.blob(skin, [[-0.32, -0.5], [-0.05, -0.46], [0.24, -0.54], [0.34, -0.4], [0.2, -0.28], [-0.05, -0.32], [-0.28, -0.28], [-0.38, -0.38]]);
      for (const x of [-0.14, -0.05, 0.04]) p.arc(deep(look, skin, 0.24), 0.012, x, -0.39, 0.06, 1.2, 2.3);
      p.limb(skin, [[-0.34, -0.42], [-0.44, -0.38]], [0.03, 0.02]);
      p.limb(skin, [[0.26, -0.46], [0.38, -0.7]], [0.075, 0.055]);
      const tuft = distinct(hall.sky, [look.pale, yarn(0)], 40);
      p.at(0.42, -0.78, 0.17, (h) => drawBeast(h, 'sheep', { fur: face, mark: tuft, soft: lerpColor(face, look.pale, 0.3), pink: skin }, 0.7, 'closed'), 0, false, 0.08);
      // It wears a scarf of its own
      p.limb(yarn(0), [[0.28, -0.6], [0.44, -0.58]], [0.04, 0.04]);
      p.limb(yarn(0), [[0.3, -0.58], [0.26, -0.36]], [0.036, 0.04]);
    });
    if (hall.wool > 0.4) for (const [x, r] of [[-0.44, 0.1], [0.42, 0.075]]) yarnBall(pen, yarn(x < 0 ? 1 : 2), x, -r + 0.01, r, x);
  } },
  { wide: 1.05, draw: (pen, hall) => { // Asleep on the best wool
    const n = hall.wool;
    for (const [i, [x, y, r]] of ([[-0.26, 0.14, 0.15], [0.26, 0.14, 0.15], [0, 0.15, 0.16], [-0.13, 0.36, 0.14], [0.14, 0.36, 0.14]] as const).entries()) yarnBall(pen, hall.yarn(i), x, -y * (0.7 + n * 0.3) + 0.01, r * (0.7 + n * 0.3), i);
    pen.at(-0.02, -0.36 * (0.7 + n * 0.3) - 0.03, 0.82, (p) => {
      p.ctx.translate(0, 0.16);
      drawRaven(p, hall, 3, { shut: true, nod: 0.5, lean: 0.08, fly: true, hat: (h) => {
        h.blob(hall.yarn(1), [[-0.13, -0.08], [-0.06, -0.24], [0.1, -0.26], [0.13, -0.12]]);
        h.limb(hall.yarn(1), [[-0.02, -0.22], [-0.16, -0.24], [-0.22, -0.12]], [0.05, 0.035, 0.012]);
        h.ball(hall.look.pale, -0.23, -0.1, 0.036);
      } });
    });
  } },
  { wide: 1.2, draw: (pen, hall) => { // Two in cloaks hold the skein
    const { look, yarn, dressed, sky } = hall;
    const y = yarn(0);
    for (const [k, i] of [[-1, 0], [1, 1]] as const) pen.at(k * 0.34, 0, 0.98, (p) => {
      const wear = { ...dressed(i), cut: 'dress' as const, child: false, beard: i ? 2 : 0, style: i ? 0 : 3 };
      const cloak = distinct(sky, [yarn(i + 1), look.pale], 60);
      p.blob(cloak, [[-0.06, -0.82], [0.05, -0.82], [0.04, -0.4], [0.0, -0.06], [-0.26, -0.08], [-0.2, -0.5]]);
      drawPerson(p, wear, posed({ hands: [[0.22, -0.7], [0.26, -0.6]], face: 0.6, arms: [-1, -1] }), { mood: i ? 'laugh' : 'smile' });
      p.ball(near(look, 46, 0.76), 0.0, -0.76, 0.028, 0.028);
    }, 0, k > 0);
    for (const [j, dy] of [0, 0.035, 0.07].entries()) for (const [tone, w] of [[deep(look, y, 0.6), 0.034], [j === 1 ? light(look, y, 0.3) : y, 0.02]] as const) {
      pen.curve(tone, w, [[-0.13, -0.68], [0, -0.7 + dy * 0.5], [0.13, -0.68]]);
      pen.curve(tone, w, [[-0.13, -0.66], [-0.07, -0.46 + dy], [0, -0.42 + dy], [0.07, -0.46 + dy], [0.13, -0.66]]);
    }
  } },
  { wide: 1.42, draw: (pen, hall) => { // They do not agree on the colour
    pen.at(-0.42, 0, 0.9, (p) => drawRaven(p, hall, 1, { open: true, nod: -0.2, wing: [0.2, -0.74], held: (q) => yarnBall(q, hall.yarn(0), 0.22, -0.8, 0.075) }));
    pen.at(0.42, 0, 0.9, (p) => drawRaven(p, hall, 3, { open: true, nod: -0.1, wing: [0.22, -0.6], held: (q) => yarnBall(q, hall.yarn(2), 0.24, -0.66, 0.075, 1) }), 0, true);
  } },
  { wide: 1.0, draw: (pen, hall) => { // This one knits for itself
    const [y, z] = [hall.yarn(0), hall.yarn(2)];
    pen.at(-0.1, 0, 0.98, (p) => drawRaven(p, hall, 1, { nod: 0.24, shut: true, wing: [0.34, -0.42], held: (q) => {
      q.limb(y, [[0.02, -0.68], [0.16, -0.62], [0.28, -0.66]], [0.055, 0.06, 0.05]);
      const scarf: Dot[] = [[0.14, -0.6], [0.26, -0.6], [0.4, -0.3], [0.44, -0.04], [0.3, 0.0], [0.27, -0.26]];
      q.blob(y, scarf);
      q.clip((c) => traceSmooth(c, scarf), () => {
        for (const k of [-0.5, -0.36, -0.22, -0.08]) q.line(z, 0.05, [0, k], [0.6, k - 0.05]);
      });
      for (const k of [-1, 1]) q.limb(hall.look.pale, [[0.36 - k * 0.12, 0.02], [0.38 + k * 0.14, -0.12]], [0.011, 0.008], 0.008);
    } }));
    thread(pen, y, [[0.34, -0.04], [0.42, -0.4], [0.34, -0.8], [0.4, -1.12]]);
  } },
  { wide: 1.12, draw: (pen, hall) => { // Lands with the next thread
    const y = hall.yarn(0);
    pen.at(0, -0.2, 0.9, (p) => drawRaven(p, hall, 2, { fly: true, lean: -0.3, wing: [-0.36, -0.98], far: [0.16, -1.06] }));
    thread(pen, y, [[0.34, -0.96], [0.46, -0.62], [0.3, -0.34], [0.4, -0.06]]);
    yarnBall(pen, y, 0.4, -0.09, 0.1);
  } },
  { wide: 0.72, draw: (pen, hall) => { // A carved post with a dragon's curl, wound with wool
    const { wood, yarn, look } = hall;
    pen.limb(wood, [[0, 0], [0, -0.5], [0.02, -0.82]], [0.075, 0.066, 0.056]);
    pen.limb(wood, [[0.02, -0.8], [0.12, -0.98], [0.28, -0.94]], [0.06, 0.07, 0.035]);
    pen.poly(wood, [[0.02, -0.94], [-0.06, -1.1], [0.1, -1.0]]);
    pen.disc(look.pale, 0.13, -0.98, 0.022);
    snail(pen, deep(look, wood, 0.5), 0, -0.68, 0.045, -1, 0.02);
    for (let i = 0; i < 3 + Math.round(hall.wool * 5); i++) pen.limb(yarn(Math.floor(i / 3)), [[-0.082, -0.08 - i * 0.056], [0.082, -0.1 - i * 0.056]], [0.026, 0.026], 0.01);
    pen.at(-0.24, 0, 0.3, (p) => plumpBird(p, hall.feather, deep(look, hall.feather, 0.3), hall.beak, {}), 0, false, 0.04);
  } },
];

/**
 * Strands that cross over and under in one long braid. Each crossing has one strand
 * above and one below, and every strand takes turns.
 */
function drawBraid(pen: Pen, strands: readonly { color: string; phase: number }[], halfX: number, y: number, high: number, wave: number, width: number, shift: number) {
  const { ctx, look } = pen;
  const count = strands.length;
  // Two strands meet where their angles add up to half a turn. These are the angles between
  // the crossings where a strand changes from above to below, starting with a piece above.
  const joints = count === 2 ? [-90, 90, 270] : count === 3 ? [0, 90, 180, 270, 360] : [-22.5, 22.5, 90, 157.5, 202.5, 270, 337.5];
  const at = (x: number, phase: number) => y + Math.sin((x / wave + phase) * TAU) * high;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (const above of [false, true]) for (const { color, phase } of strands) {
    const start = -phase * wave;
    for (const lap of repeats(start + shift, wave, halfX)) for (let j = above ? 0 : 1; j + 1 < joints.length; j += 2) {
      const [a, b] = [start + (lap + joints[j] / 360) * wave - 0.004, start + (lap + joints[j + 1] / 360) * wave + 0.004];
      const steps = Math.ceil((b - a) / wave * 30);
      for (const [tone, wide] of [[deep(look, color, 0.72), width + 0.03], [color, width], [light(look, color, 0.5), width * 0.2]] as const) {
        ctx.strokeStyle = tone;
        ctx.lineWidth = wide;
        ctx.beginPath();
        for (let k = 0; k <= steps; k++) ctx.lineTo(mix(a, b, k / steps) + shift, at(mix(a, b, k / steps), phase));
        ctx.stroke();
      }
    }
  }
}

// scheme-mode: semantic — a northern sky from the background, yarn in every colour
export const woolSpinningRavens: PatternGenerator = {
  name: 'wool-spinning-ravens',
  displayName: 'Wool Spinning Ravens',
  description:
    'Two ravens were sent out for news and came back with wool. Now they all spin on the turf roofs, threads weave over and under across the sky, a mast gets a sock, an old one-eyed god waits for his jumper, and a sheep looks thin and pleased.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'ravenSize');
    const threads = getParam(options, paramDefs, 'threads');
    const wool = getParam(options, paramDefs, 'wool');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, skyRoll] = rolls(forkRand(rand), 3);
    const order = mixed(SCENES, forkRand(rand));
    const peopleAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.385, 88, 0.013);

    const colors = look.brights;
    const down = 1.62;
    const offY = 0.5 + (slideY - 0.5) * 0.5;
    const skyHue = look.single ? colors[0] : nearestHue(colors, pick([205, 165, 265], skyRoll));
    const sky = lerpColor(toned(look, skyHue, night ? 0.3 : 0.74), bg, night ? 0.24 : 0.34);
    const feather = night ? lerpColor(ink, colors[0], look.single ? 0.06 : 0.1) : lerpColor(ink, skyHue, 0.08);
    const yarns = (look.single ? [toned(look, colors[0], 0.9), toned(look, colors[0], night ? 0.6 : 0.4), toned(look, colors[0], 0.7), pale] : [...colors.map((color) => toned(look, color, night ? 0.66 : 0.52)), lerpColor(pale, bg, 0.1)]).map((color) => distinct(feather, [color, pale], 60));
    const wood = look.single ? toned(look, colors[0], 0.36) : near(look, 28, night ? 0.44 : 0.4);
    const turf = lerpColor(look.single ? toned(look, colors[0], 0.44) : near(look, 115, night ? 0.36 : 0.5), sky, 0.12);
    const reach = halfX + 0.1;
    for (const row of repeats(offY, down, halfY)) {
      const base = offY + row * down;
      const top = base + 0.42 - down;
      const [shiftRoll, from] = rolls(landAt(row, 0, 9), 2);
      pen.flat(sky, -reach, top, reach * 2, down);
      // Hills, and houses below their turf
      const shift = (shiftRoll + slideX) * 2;
      for (const [k, tone] of [[0, 0.16], [1, 0.3]] as const) pen.form(lerpColor(sky, night ? pale : skyHue, tone * (night ? 0.4 : 0.9)), (c) => {
        c.moveTo(-reach - 1.4, base + 0.1);
        for (const i of repeats(shift + k * 0.6, 1.3, halfX, 1.4)) {
          const x = shift + k * 0.6 + i * 1.3;
          const h = 0.5 - k * 0.2 + wrap(i, 3) * 0.08;
          c.bezierCurveTo(x + 0.3, base - 0.04, x + 0.4, base - h, x + 0.65, base - h);
          c.bezierCurveTo(x + 0.9, base - h, x + 1.0, base - 0.04, x + 1.3, base - 0.04);
        }
        c.lineTo(reach + 3, base + 0.1);
        c.closePath();
      }, 0);
      const count = threads < 0.5 ? 2 : threads < 0.78 ? 3 : 4;
      const tone0 = Math.floor(shiftRoll * yarns.length);
      drawBraid(pen, Array.from({ length: count }, (_, k) => ({ color: yarns[wrap(tone0 + k, yarns.length)], phase: k / count })), halfX, top + 0.235, 0.11 + threads * 0.045, 1.5, (0.05 + threads * 0.026) * (count === 4 ? 0.82 : 1), shift);

      const wall = lerpColor(wood, ink, night ? 0.1 : 0.16);
      pen.flat(wall, -reach, base + 0.12, reach * 2, 0.34);
      for (const i of repeats(shift, 0.12, halfX)) pen.line(lerpColor(wall, ink, 0.4), 0.012, [shift + i * 0.12, base + 0.14], [shift + i * 0.12, base + 0.42]);
      for (const i of repeats(shift, 1.1, halfX)) {
        const x = shift + i * 1.1;
        pen.box(lerpColor(near(look, 46, 0.84), pale, 0.3), x + 0.3, base + 0.2, 0.2, 0.15, 0.02);
        pen.line(wall, 0.024, [x + 0.4, base + 0.2], [x + 0.4, base + 0.35]);
        const carved = lerpColor(wood, pale, 0.4);
        for (const k of [0, 1, 2]) pen.stroke(carved, 0.02, (c) => c.roundRect(x + 0.66 + k * 0.12, base + 0.22, 0.12, 0.12, 0.05));
        for (const k of [0, 1, 2]) pen.disc(carved, x + 0.72 + k * 0.12, base + 0.28, 0.018);
      }
      pen.form(turf, (c) => {
        c.moveTo(-reach - 0.3, base - 0.02);
        c.lineTo(reach + 0.3, base - 0.02);
        for (const i of repeats(shift, 0.16, halfX, 0.4).reverse()) {
          c.lineTo(shift + (i + 1) * 0.16, base + 0.1);
          c.quadraticCurveTo(shift + (i + 0.5) * 0.16, base + 0.22, shift + i * 0.16, base + 0.1);
        }
        c.closePath();
      });
      for (const i of repeats(shift, 0.23, halfX)) {
        const [a, b] = rolls(landAt(row, i, 3), 2);
        const x = shift + (i + a) * 0.23;
        for (const k of [-1, 0, 1]) pen.line(lerpColor(turf, pale, 0.3), 0.014, [x, base + 0.05 + b * 0.05], [x + k * 0.03, base + b * 0.05]);
      }
      pen.line(lerpColor(turf, pale, 0.34), 0.02, [-reach, base - 0.012], [reach, base - 0.012]);

      for (const { item, x, index } of chain(order.map((scene) => ({ ...scene, wide: scene.wide * size * 0.97 })), from * 4 + row * 3.3, halfX, 0.9)) {
        const own = rolls(peopleAt(index, row), 4);
        const first = Math.floor(own[0] * yarns.length);
        const hall: Hall = {
          look,
          sky,
          feather,
          shine: lerpColor(feather, pale, night ? 0.62 : 0.5),
          beak: look.single ? toned(look, colors[0], 0.62) : near(look, 40, 0.62),
          wood,
          yarns,
          wool,
          yarn: (k) => yarns[wrap(first + k, yarns.length)],
          dressed: (k) => wearOf(look, peopleAt(index, row, k + 1), sky),
        };
        pen.at(x, base, size, (p) => item.draw(p, hall), 0, own[1] < 0.5);
        if (own[2] < wool) yarnBall(pen, hall.yarn(2), x + item.wide / 2, base - 0.035, 0.05 + own[3] * 0.03, own[3] * 6);
      }
    }
    ctx.restore();
  },
};
