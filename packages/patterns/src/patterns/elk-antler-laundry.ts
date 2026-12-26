import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'elkSize', label: 'Elk Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'washing', label: 'Washing', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'wind', label: 'Wind', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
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
  const rims = distinct(skin, [near(look, 44, 0.66), near(look, 5, 0.4), look.ink, look.pale], 70);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 205, 0.4), 0.55), (c) => c.ellipse(x, eyeY + 0.02, 0.25, 0.25, 0, 0, TAU), 0.09, rims);
    }
  }
  if (specs) pen.line(rims, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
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
    } else drawHead(head, child && wear.style === 6 ? { ...wear, style: 0 } : wear, face, back, extra.mood ?? 'smile', extra.hat);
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

/** Leaves on a stem */
function sprig(pen: Pen, x: number, y: number, long: number, turn: number, color: string, count = 7) {
  pen.at(x, y, long, (p) => {
    p.curve(deep(p.look, color, 0.3), 0.05, [[0, 0], [0.05, -0.5], [0, -1]]);
    for (let i = 0; i < count; i++) {
      const t = 0.18 + (i / count) * 0.8;
      const k = i % 2 ? 1 : -1;
      p.ball(color, 0.04 + k * 0.17 * (1.2 - t * 0.6), -t - 0.06, 0.17 * (1.2 - t * 0.6), 0.075, -k * 0.6, p.rim);
    }
  }, turn, false, 0.03);
}

// ── Laying out ─────────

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

interface Print {
  /** Number of the fabric */
  kind: number;
  base: string;
  a: string;
  b: string;
  size: number;
}

/** A person's clothes with the print on them */
interface Outfit {
  wear: Wear;
  print: Print;
}

/** A print whose colours are easy to tell from each other */
function printOf({ pale, ink }: Look, colors: readonly string[], base: string, kind: number, roll: number, size = 0.07): Print {
  const from = Math.floor(roll * colors.length);
  const a = distinct(base, [pick([pale, colors[from]], (roll * 7) % 1), ...colors.slice(from), pale, ink], 95);
  return { kind, base, a, b: distinct(base, [...colors.filter((color) => color !== a), pale, ink], 70), size };
}

const PRINTS = [0, 1, 12, 5, 4, 7, 9, 2, 3, 6, 10, 15, 11, 14, 8, 13];

function outfitOf(look: Look, rand: Rand, behind: string, serial = 0, colors: readonly string[] = look.brights): Outfit {
  const wear = wearOf(look, rand, behind, colors);
  const own = rolls(rand, 3);
  return { wear, print: printOf(look, colors, wear.top, PRINTS[wrap(serial * 5 + Math.floor(own[0] * 3), PRINTS.length)], own[1], 0.062 + own[2] * 0.03) };
}

const fill = (pen: Pen, { kind, base, a, b, size }: Print, area: Area) => fabric(pen, kind, area, base, a, b, size);

/** The print on the body, for `drawPerson` */
const worn = (print: Print, sleeves = false): Pick<Extras, 'print' | 'sleeves'> => ({
  print: (pen) => fill(pen, print, [-0.45, -1.1, 0.45, 0]),
  sleeves: sleeves ? (pen) => fill(pen, print, [-0.45, -1.2, 0.45, 0]) : undefined,
});

type HatKind = 'bowler' | 'fedora' | 'top' | 'boater' | 'beret' | 'wrap' | 'scarf' | 'cap' | 'knit' | 'straw' | 'cook' | 'none';

/** Hats sit on a head of radius one */
function drawHat(pen: Pen, kind: HatKind, color: string, band: string, tilt = 0.12) {
  if (kind === 'none') return;
  if (kind === 'scarf') {
    for (const k of [-1, 1]) pen.blob(color, [[0, 1.02], [k * 0.5, 1.12], [k * 0.44, 1.52], [k * 0.12, 1.3]]);
    pen.form(color, (c) => {
      c.moveTo(-0.62, 0.98);
      c.bezierCurveTo(-1.5, 0.5, -1.4, -1.32, 0, -1.3);
      c.bezierCurveTo(1.4, -1.32, 1.5, 0.5, 0.62, 0.98);
      c.bezierCurveTo(1.12, 0.2, 0.9, -0.6, 0, -0.6);
      c.bezierCurveTo(-0.9, -0.6, -1.12, 0.2, -0.62, 0.98);
      c.closePath();
    });
    for (const [x, y] of [[-0.82, -0.62], [-0.3, -0.94], [0.3, -0.94], [0.82, -0.62], [1.1, 0], [-1.1, 0]]) pen.disc(band, x, y, 0.11);
    return;
  }
  pen.at(0, -0.5, 1, (p) => {
    if (kind === 'cap' || kind === 'knit' || kind === 'cook') {
      if (kind === 'cook') {
        for (const [x, y, r] of [[-0.6, -0.95, 0.52], [0.6, -0.95, 0.5], [0, -1.2, 0.6]]) p.ball(color, x, y, r);
        p.box(color, -0.82, -0.9, 1.64, 0.9, 0.12);
        p.flat(color, -0.7, -1.05, 1.4, 0.4);
        return;
      }
      p.form(color, (c) => {
        c.moveTo(-1.04, 0.1);
        c.bezierCurveTo(-1.1, -1.12, 1.1, -1.12, 1.04, 0.1);
        c.quadraticCurveTo(0, -0.16, -1.04, 0.1);
      });
      if (kind === 'knit') {
        p.limb(band, [[-1, 0], [0, -0.16], [1, 0]], [0.19, 0.19, 0.19]);
        p.ball(band, 0, -0.98, 0.3);
      } else p.limb(band, [[0.1, -0.06], [0.9, -0.06], [1.55, 0.12]], [0.1, 0.13, 0.05]);
      return;
    }
    if (kind === 'beret') {
      p.blob(color, [[-1.05, 0], [-1.3, -0.5], [-0.3, -0.95], [0.9, -0.75], [1.05, -0.1], [0, -0.2]]);
      p.line(deep(p.look, color, 0.5), 0.12, [-0.1, -0.88], [0, -1.08]);
      return;
    }
    if (kind === 'wrap') {
      p.blob(color, [[-1.1, 0.12], [-1.15, -0.6], [-0.5, -1.25], [0.5, -1.35], [1.2, -0.8], [1.08, 0.08], [0, -0.22]]);
      for (const k of [0, 1, 2]) p.curve(band, 0.1, [[-1 + k * 0.2, -0.05 - k * 0.36], [0, -0.45 - k * 0.32], [1 - k * 0.04, -0.1 - k * 0.42]]);
      p.blob(color, [[0.3, -1.1], [0.2, -1.8], [0.75, -1.9], [0.7, -1.4], [1.3, -1.6], [1.35, -1.1], [0.7, -0.9]]);
      return;
    }
    const high = kind === 'top' ? 1.5 : kind === 'boater' ? 0.62 : kind === 'straw' ? 0.8 : kind === 'bowler' ? 0.92 : 0.95;
    const brim = kind === 'bowler' ? 1.34 : kind === 'fedora' ? 1.62 : kind === 'straw' ? 1.95 : 1.5;
    p.form(color, (c) => {
      if (kind === 'top') {
        c.moveTo(-0.84, 0);
        c.lineTo(-0.94, -high);
        c.lineTo(0.94, -high);
        c.lineTo(0.84, 0);
      } else if (kind === 'boater') c.rect(-0.86, -high, 1.72, high);
      else if (kind === 'bowler') c.ellipse(0, 0, 0.94, high, 0, Math.PI, TAU);
      else {
        c.moveTo(-0.9, 0);
        c.bezierCurveTo(-0.9, -high * 1.1, -0.5, -high * 1.15, 0, -high * 0.8);
        c.bezierCurveTo(0.5, -high * 1.15, 0.9, -high * 1.1, 0.9, 0);
      }
      c.closePath();
    });
    p.flat(band, -0.87, -0.36, 1.74, 0.26);
    p.form(color, (c) => {
      const lift = kind === 'boater' || kind === 'top' ? 0 : 0.16;
      c.moveTo(-brim, -lift);
      c.quadraticCurveTo(0, 0.3, brim, -lift);
      c.quadraticCurveTo(brim * 0.7, 0.02 - lift, 0.8, -0.1);
      c.lineTo(-0.8, -0.1);
      c.quadraticCurveTo(-brim * 0.7, 0.02 - lift, -brim, -lift);
      c.closePath();
    });
  }, tilt);
}

const RUN = posed({ hip: [0, -0.46], neck: [0.09, -0.77], feet: [[-0.3, -0.12], [0.2, 0]], legs: [-1, -1], face: 0.8, arms: [-1, -1], hands: [[-0.13, -0.6], [0.29, -0.68]] });

interface Meadow {
  look: Look;
  colors: readonly string[];
  sky: string;
  grass: string;
  washing: number;
  /** How far the washing swings to the right, in radians */
  swing: number;
  serial: number;
  someone: (k: number) => Outfit;
}

// ── Washing. Every piece hangs from zero. ─────────

/** Knitted bands, or a woven print, in the colours of the palette */
function knitted(pen: Pen, { look, colors, sky }: Meadow, k: number, area: Area) {
  const base = distinct(sky, [pick([colors[wrap(k, colors.length)], look.pale, colors[wrap(k + 2, colors.length)]], wrap(k * 0.618, 1)), ...colors, look.pale], 85);
  const a = distinct(base, [wrap(k, 3) ? look.pale : colors[wrap(k + 1, colors.length)], look.pale, look.ink], 90);
  const b = distinct(base, [colors[wrap(k + 3, colors.length)], look.pale, look.ink], 80);
  const plan = wrap(k * 7, 12);
  if (plan < 7) return () => fabric(pen, [1, 12, 9, 8, 0, 3, 6][plan], area, base, a, b, 0.085);
  return () => {
    const [x0, y0, x1, y1] = area;
    pen.flat(base, x0, y0, x1 - x0, y1 - y0);
    for (let y = y0, i = 0; y < y1; i++) {
      const h = [0.07, 0.022, 0.085, 0.022][i % 4];
      if (i % 2) pen.flat(b, x0, y, x1 - x0, h * 0.7);
      else for (let x = Math.floor(x0 / 0.07) * 0.07; x < x1; x += 0.07) {
        if ((plan + i / 2) % 3 < 1) pen.facet(a, [x, y + h / 2], [x + 0.03, y], [x + 0.06, y + h / 2], [x + 0.03, y + h]);
        else if ((plan + i / 2) % 3 < 2) pen.facet(a, [x, y + h], [x + 0.035, y], [x + 0.07, y + h]);
        else for (const [dx, dy] of [[0.015, 0], [0.045, 0], [0.03, h / 3], [0.015, (h * 2) / 3], [0.045, (h * 2) / 3]]) pen.flat(a, x + dx - 0.008, y + dy, 0.017, h / 3);
      }
      y += h + 0.012;
    }
  };
}

const CLOTHES: Record<string, { wide: number; points: readonly Dot[]; smooth?: boolean }> = {
  sweater: { wide: 0.36, points: [[-0.1, 0], [-0.04, 0.025], [0.04, 0.025], [0.1, 0], [0.2, 0.17], [0.17, 0.3], [0.115, 0.27], [0.1, 0.16], [0.105, 0.36], [-0.105, 0.36], [-0.1, 0.16], [-0.115, 0.27], [-0.17, 0.3], [-0.2, 0.17]] },
  pants: { wide: 0.2, points: [[-0.09, 0], [0.09, 0], [0.1, 0.3], [0.085, 0.74], [0.02, 0.74], [0.005, 0.18], [-0.02, 0.74], [-0.085, 0.74], [-0.1, 0.3]] },
  sock: { wide: 0.17, points: [[-0.05, 0], [0.05, 0], [0.05, 0.19], [0.1, 0.24], [0.14, 0.29], [0.1, 0.33], [0.0, 0.32], [-0.055, 0.24]] },
  mitten: { wide: 0.16, points: [[-0.05, 0], [0.05, 0], [0.055, 0.08], [0.1, 0.09], [0.105, 0.14], [0.06, 0.16], [0.045, 0.24], [0, 0.27], [-0.05, 0.23], [-0.06, 0.1]], smooth: true },
  dress: { wide: 0.3, points: [[-0.08, 0], [-0.03, 0.05], [0.03, 0.05], [0.08, 0], [0.08, 0.16], [0.18, 0.45], [-0.18, 0.45], [-0.08, 0.16]] },
  scarf: { wide: 0.12, points: [[-0.04, 0], [0.04, 0], [0.045, 0.25], [0.035, 0.5], [-0.045, 0.5], [-0.035, 0.25]] },
  towel: { wide: 0.28, points: [[-0.13, 0], [0, 0.02], [0.13, 0], [0.13, 0.36], [0, 0.34], [-0.13, 0.36]] },
  cap: { wide: 0.18, points: [[-0.01, 0], [0.02, 0], [0.08, 0.12], [0.09, 0.22], [-0.09, 0.22], [-0.08, 0.1]], smooth: true },
};
const PIECES = ['sweater', 'sock', 'pants', 'mitten', 'dress', 'scarf', 'towel', 'cap', 'sock'] as const;

function garment(pen: Pen, meadow: Meadow, kind: (typeof PIECES)[number], k: number, x: number, y: number, swing: number) {
  const { look } = meadow;
  pen.at(x, y, 1.2, (p) => {
    const { points, smooth } = CLOTHES[kind];
    // The wind bends the lower part more than the upper one
    const blown = points.map(([px, py]): Dot => [px + py * py * swing * 0.7, py]);
    const trace = (c: Ctx) => {
      if (smooth) traceSmooth(c, blown);
      else {
        for (const point of blown) c.lineTo(...point);
        c.closePath();
      }
    };
    p.form(look.pale, trace, 0.014, deep(look, meadow.colors[wrap(k, meadow.colors.length)], 0.7));
    p.clip(trace, () => {
      knitted(p, meadow, k, [-0.3, -0.02, 0.7, 0.8])();
      p.flat(withAlpha(look.ink, 0.14), 0.03, 0, 0.7, 0.8);
    });
    const { wide } = CLOTHES[kind];
    for (const s of wide > 0.25 ? [-1, 1] : [0]) p.box(near(look, 38, 0.7), s * Math.min(0.08, wide * 0.28) - 0.012, -0.035, 0.024, 0.06, 0.008, 0.007);
  }, -swing * 0.5);
}

// ── Elk ─────────

const PALM: readonly Dot[] = [[0.05, -0.1], [0.22, -0.13], [0.42, -0.02], [0.68, -0.04], [0.86, -0.2], [0.98, -0.44], [0.83, -0.36], [0.82, -0.62], [0.68, -0.42], [0.6, -0.68], [0.5, -0.42], [0.38, -0.62], [0.33, -0.34], [0.2, -0.44], [0.18, -0.24], [0.05, -0.2]];
/** Where washing hangs from an antler */
const HOOKS: readonly Dot[] = [[0.27, -0.09], [0.45, -0.0], [0.66, -0.03], [0.85, -0.17]];

interface ElkOwn {
  mood?: Mood;
  /** Length of a step */
  step?: number;
  /** Where the head is held */
  head?: Dot;
  /** Something on the back */
  load?: (pen: Pen) => void;
  /** Leaves these hooks free */
  free?: number;
}

/** An elk that looks right with its face turned to us; about 1.9 high with its antlers, feet at zero */
function drawElk(pen: Pen, meadow: Meadow, fur: string, own: ElkOwn = {}) {
  const { look, swing, washing, serial } = meadow;
  const { mood = 'calm', step = 0.02, head = [0.6, -1.16], free = -1 } = own;
  const dark = deep(look, fur, 0.3);
  const soft = lerpColor(fur, look.pale, 0.42);
  const horn = distinct(meadow.sky, [look.single ? toned(look, look.brights[0], look.night ? 0.8 : 0.5) : lerpColor(near(look, 38, 0.74), look.pale, 0.3), near(look, 36, 0.3)], 34);
  for (const [x, k, far] of [[-0.42, 1, 1], [0.28, -1, 1], [-0.56, -1, 0], [0.4, 1, 0]] as const) {
    const foot = x + k * step * 2;
    pen.limb(far ? dark : fur, [[x, -0.7], [x + k * step + (x < 0 ? 0.05 : 0), -0.38], [foot, -0.06]], [0.12, 0.055, 0.042]);
    pen.limb(far ? deep(look, soft, 0.3) : soft, [[mix(x, foot, 0.62), -0.32], [foot, -0.06]], [0.038, 0.036], 0);
    pen.box(look.ink, foot - 0.045, -0.07, 0.11, 0.07, [0.02, 0.04, 0, 0]);
  }
  pen.limb(fur, [[-0.68, -0.92], [-0.77, -0.8]], [0.05, 0.03]);
  // Neck, then the body with its high shoulders
  pen.limb(fur, [[0.3, -0.92], [head[0] - 0.05, head[1] + 0.08]], [0.24, 0.15]);
  pen.blob(fur, [[-0.7, -0.94], [-0.4, -1.05], [0.02, -1.04], [0.3, -1.2], [0.5, -1.04], [0.52, -0.72], [0.36, -0.54], [-0.1, -0.46], [-0.52, -0.54], [-0.74, -0.72]]);
  pen.curve(dark, 0.02, [[0.28, -0.98], [0.2, -0.76], [0.3, -0.58]]);
  pen.curve(dark, 0.02, [[-0.42, -0.94], [-0.54, -0.76], [-0.46, -0.58]]);
  own.load?.(pen);
  pen.at(head[0], head[1], 1, (p) => {
    for (const s of [-1, 1]) {
      const palm = PALM.map(([x, y]): Dot => [s * x, y - 0.06]);
      p.form(horn, (c) => traceSmooth(c, palm));
      p.curve(deep(look, horn, 0.25), 0.014, [[s * 0.2, -0.27], [s * 0.42, -0.24], [s * 0.7, -0.24]]);
      p.blob(fur, [[s * 0.1, -0.14], [s * 0.24, -0.2], [s * 0.35, -0.1], [s * 0.24, -0.03], [s * 0.1, -0.05]]);
    }
    // The bell under the chin, the long face and the broad nose
    p.blob(dark, [[-0.07, 0.36], [0.07, 0.36], [0.05, 0.54], [0, 0.6], [-0.05, 0.54]]);
    p.blob(fur, [[0, -0.22], [0.12, -0.17], [0.13, 0], [0.12, 0.2], [0.17, 0.34], [0.1, 0.44], [0, 0.46], [-0.1, 0.44], [-0.17, 0.34], [-0.12, 0.2], [-0.13, 0], [-0.12, -0.17]]);
    p.blob(soft, [[0, 0.18], [0.11, 0.24], [0.145, 0.34], [0.08, 0.42], [0, 0.435], [-0.08, 0.42], [-0.145, 0.34], [-0.11, 0.24]], 0);
    const line = distinct(fur, [look.ink, look.pale], 50);
    for (const s of [-1, 1]) {
      p.disc(look.ink, s * 0.075, 0.29, 0.022, 0.016, s * 0.5);
      if (mood === 'closed' || mood === 'laugh') p.arc(line, 0.016, s * 0.075, mood === 'laugh' ? 0.02 : 0, 0.03, mood === 'laugh' ? Math.PI : 0, mood === 'laugh' ? TAU : Math.PI);
      else p.disc(line, s * 0.078, 0.005, 0.02, 0.026);
    }
    if (mood === 'open') p.disc(look.ink, 0, 0.385, 0.03, 0.025);
    else p.arc(look.ink, 0.013, 0, 0.32, 0.06, 0.2 * Math.PI, 0.8 * Math.PI);
    // Washing on every hook
    for (const s of [-1, 1]) HOOKS.forEach(([x, y], i) => {
      const n = (s > 0 ? 4 : 0) + i;
      // Nothing blows into the face
      if (i === 0 && s * swing < -0.15) return;
      if (n === free || wrap(n * 0.618 + serial * 0.37, 1) > washing) return;
      garment(p, meadow, PIECES[wrap(serial * 2 + n * 4, PIECES.length)], serial * 3 + n, s * x, y - 0.05, swing * (0.8 + wrap(n * 0.37, 1) * 0.4));
    });
  });
}

// ── People and trolls ─────────

const peg = (look: Look) => (pen: Pen) => pen.box(near(look, 38, 0.72), -0.012, -0.05, 0.024, 0.07, 0.006, 0.007);

function basket(pen: Pen, look: Look, color: string, w: number, h: number) {
  const trace = (c: Ctx) => {
    c.moveTo(-w / 2, -h);
    c.lineTo(w / 2, -h);
    c.lineTo(w * 0.4, 0);
    c.lineTo(-w * 0.4, 0);
    c.closePath();
  };
  pen.form(color, trace);
  pen.clip(trace, () => fabric(pen, 8, [-w / 2, -h, w / 2, 0], color, deep(look, color, 0.22), look.pale, 0.045));
  pen.box(color, -w * 0.54, -h - 0.02, w * 1.08, 0.045, 0.015);
}

/** A troll with a large nose who wears a barrel, because his only cloth is in the wash */
function troll(pen: Pen, meadow: Meadow, pose: Pose, own: Pick<Extras, 'held' | 'mood'>, small = false) {
  const { look, colors, grass, serial } = meadow;
  const skin = distinct(grass, [near(look, [95, 30, 200][wrap(serial, 3)], 0.62), near(look, 30, 0.75), look.pale], 60);
  const hair = distinct(skin, [near(look, 20, 0.3), look.ink, look.pale], 70);
  const wood = near(look, 28, 0.5);
  const wear: Wear = { skin, hair, top: skin, low: skin, trim: hair, shoe: skin, style: 0, beard: 0, cut: 'trousers', cloth: 0, wide: 1.5, child: true, specs: false };
  drawPerson(pen, wear, pose, {
    ...own,
    tail: (p) => {
      p.curve(skin, 0.03, [[-0.06, 0], [-0.26, 0.12], [-0.34, -0.04]]);
      p.blob(hair, [[-0.36, 0], [-0.42, -0.14], [-0.34, -0.2], [-0.28, -0.08]]);
    },
    torso: (p) => {
      if (small) return p.box(colors[wrap(serial, colors.length)], -0.12, 0.05, 0.24, 0.36, 0.05);
      p.blob(wood, [[-0.15, 0.08], [0.15, 0.08], [0.19, 0.26], [0.15, 0.46], [-0.15, 0.46], [-0.19, 0.26]]);
      for (const x of [-0.08, 0, 0.08]) p.line(deep(look, wood, 0.35), 0.012, [x, 0.08], [x * 1.25, 0.27], [x, 0.46]);
      for (const y of [0.13, 0.4]) p.limb(lerpColor(look.ink, look.pale, 0.35), [[-0.165, y], [0, y + 0.02], [0.165, y]], [0.016, 0.016], 0);
    },
    skull: (h) => {
      for (const s of [-1, 1]) h.blob(skin, [[s * 0.7, -0.3], [s * 1.5, -0.6], [s * 1.3, 0.1], [s * 0.8, 0.3]]);
      for (let i = 0; i < 9; i++) h.poly(hair, [polar(0.8, Math.PI + (i / 8) * Math.PI - 0.24, 0, -0.1), polar(1.6 + (i % 2) * 0.35, Math.PI + (i / 8) * Math.PI, 0, -0.1), polar(0.8, Math.PI + (i / 8) * Math.PI + 0.24, 0, -0.1)]);
      h.ball(skin, 0, 0.05, 1, 0.95);
      h.blob(hair, [[-0.9, -0.3], [-0.6, -0.9], [0, -1], [0.6, -0.9], [0.9, -0.3], [0.4, -0.52], [0, -0.36], [-0.4, -0.52]]);
      const s = pose.face * 0.3;
      for (const k of [-1, 1]) h.disc(look.ink, s + k * 0.36, -0.04, 0.1, 0.13);
      h.arc(look.ink, 0.1, s, 0.42, 0.34, 0.15 * Math.PI, 0.85 * Math.PI);
      h.poly(look.pale, [[s - 0.24, 0.66], [s - 0.1, 0.72], [s - 0.16, 0.46]], 0.05);
      h.ball(lerpColor(skin, near(look, 8, 0.5), look.single ? 0 : 0.35), s * 1.5, 0.26, 0.34, 0.27);
    },
  });
}

interface Scene {
  wide: number;
  draw: (pen: Pen, meadow: Meadow, elk: (k: number) => string) => void;
}
const helper = (pen: Pen, meadow: Meadow, k: number, x: number, pose: Pose, extra: Extras = {}, change: Partial<Wear> = {}, size = 0.84, mirror = false) => {
  const { wear, print } = meadow.someone(k);
  pen.at(x, 0.02, size, (p) => drawPerson(p, { ...wear, ...change }, pose, { ...worn(print), ...extra }), 0, mirror, pen.rim / size);
};

const SCENES: readonly Scene[] = [
  { wide: 2.25, draw: (pen, m, elk) => { // One more shirt, says the ladder
    const { look } = m;
    pen.at(-0.3, 0, 1, (p) => drawElk(p, m, elk(0), { free: 7, mood: 'closed' }));
    const wood = near(look, 34, 0.62);
    for (const s of [-1, 1]) pen.line(wood, 0.03, [1.02 + s * 0.1, 0.02], [0.94 + s * 0.06, -0.92]);
    for (let i = 1; i < 6; i++) pen.line(wood, 0.024, [1.01 - i * 0.012 - 0.09, -i * 0.15], [1.01 - i * 0.012 + 0.09, -i * 0.15]);
    pen.at(0.97, -0.44, 1, (p) => helper(p, m, 0, 0, posed({ hands: [[-0.2, -1.0], [-0.02, -1.02]], arms: [-1, 1], face: -0.4, back: false }), { mood: 'smile', hat: (h) => drawHat(h, 'scarf', m.colors[0], look.pale) }, { cut: 'dress', beard: 0 }, 0.74));
  } },
  { wide: 2.5, draw: (pen, m, elk) => { // The girl runs with the pegs
    const { look } = m;
    pen.at(-0.42, 0, 1, (p) => drawElk(p, m, elk(0), { step: 0.09, mood: 'laugh', head: [0.62, -1.2] }));
    helper(pen, m, 1, -1.32, posed({ hands: [[-0.2, -0.6], [0.26, -0.62]], arms: [1, -1] }, RUN), { mood: 'open', held: [null, (p) => p.at(0, 0.1, 1, (q) => {
      for (let i = 0; i < 6; i++) q.at(-0.07 + i * 0.028, -0.12, 1, peg(look), (i - 2.5) * 0.2);
      basket(q, look, near(look, 40, 0.66), 0.24, 0.13);
    })] }, { child: true, beard: 0, cut: 'dress', style: 3 }, 0.76);
    for (let i = 0; i < 5; i++) pen.at(-1.45 - i * 0.1, -0.5 - wrap(i * 0.618, 1) * 0.34, 1, peg(look), i * 1.4);
  } },
  { wide: 2.6, draw: (pen, m, elk) => { // The only cloth of a troll
    const { look } = m;
    pen.at(-0.52, 0, 1, (p) => drawElk(p, m, elk(0), { free: 7 }));
    pen.at(0.94, 0.02, 0.92, (p) => troll(p, m, posed({ hands: [[-0.31, -0.84], [0.17, -0.5]], arms: [-1, -1], face: -0.4, legs: [1, -1], feet: [[-0.1, 0], [0.1, 0]] }), { held: [(q) => garment(q, m, 'towel', 5, 0, 0.02, m.swing * 0.4), null] }), 0, false, 0.017);
  } },
  { wide: 2.4, draw: (pen, m, elk) => { // The tub
    const { look, colors } = m;
    pen.at(-0.5, 0, 1, (p) => drawElk(p, m, elk(0), { head: [0.58, -1.12], mood: 'closed', load: (q) => q.at(-0.3, -1.02, 0.5, (c) => { // A cat has found the warm place
      const fur = distinct(m.sky, [near(look, 30, 0.7), look.ink, look.pale], 70);
      c.limb(fur, [[-0.4, 0], [-0.62, 0.1], [-0.6, 0.34]], [0.06, 0.05, 0.04]);
      c.blob(fur, [[-0.46, 0.02], [-0.3, -0.24], [0.1, -0.26], [0.34, -0.06], [0.3, 0.04]]);
      c.at(0.3, -0.18, 0.2, (h) => drawBeast(h, 'cat', coatOf(look, fur), 0.3, 'closed'), 0.1, false, 0.1);
    }) }));
    helper(pen, m, 2, 0.98, posed({ hip: [0.08, -0.44], neck: [-0.07, -0.72], hands: [[-0.26, -0.46], [-0.2, -0.44]], arms: [1, 1], face: -0.6, feet: [[0, 0], [0.18, 0]], legs: [1, 1], nod: -0.1 }), { mood: 'smile' }, { cut: 'trousers' });
    const wood = near(look, 30, 0.56);
    for (const [x, y, r] of [[0.6, -0.36, 0.09], [0.74, -0.4, 0.1], [0.88, -0.36, 0.08]]) pen.ball(lerpColor(look.pale, near(look, 205, 0.8), 0.2), x, y, r, r, 0, 0.008);
    pen.poly(wood, [[0.46, -0.34], [1.02, -0.34], [0.96, 0.04], [0.52, 0.04]]);
    for (const x of [0.6, 0.74, 0.88]) pen.line(deep(look, wood, 0.35), 0.012, [x, -0.33], [x, 0.03]);
    pen.flat(colors[0], 0.47, -0.2, 0.54, 0.045);
  } },
  { wide: 2.7, draw: (pen, m, elk) => { // Two fold a sheet, the elk helps
    const { look } = m;
    pen.at(-0.6, 0, 1, (p) => drawElk(p, m, elk(0), { mood: 'laugh', step: 0.05 }));
    helper(pen, m, 3, 0.62, posed({ hands: [[0.24, -0.56], [0.26, -0.64]], face: 0.6, arms: [-1, -1] }), { mood: 'smile' }, { cut: 'skirt', beard: 0 }, 0.8);
    helper(pen, m, 4, 1.24, posed({ hands: [[0.24, -0.56], [0.26, -0.64]], face: 0.6, arms: [-1, -1] }), { mood: 'closed' }, {}, 0.8, true);
    const sheet: Dot[] = [[0.83, -0.52], [0.93, -0.45], [1.03, -0.52], [1.03, -0.36], [0.93, -0.28], [0.83, -0.36]];
    pen.poly(look.pale, sheet, 0.012);
    pen.clip((c) => sheet.forEach((d) => c.lineTo(...d)), () => fabric(pen, 0, [0.8, -0.56, 1.06, -0.26], look.pale, m.colors[1 % m.colors.length], m.colors[0], 0.07));
  } },
  { wide: 2.3, draw: (pen, m, elk) => { // A treat for standing still
    const { look } = m;
    pen.at(-0.4, 0, 1, (p) => drawElk(p, m, elk(0), { mood: 'open', head: [0.62, -1.06] }));
    helper(pen, m, 5, 0.86, posed({ hands: [[-0.3, -0.7], [0.17, -0.5]], arms: [-1, -1], face: -0.6 }), { mood: 'smile', hat: (h) => drawHat(h, 'knit', m.colors[wrap(m.serial, m.colors.length)], look.pale), held: [(p) => {
      p.limb(near(look, 24, 0.58), [[0.02, 0], [-0.13, -0.05]], [0.026, 0.008], 0.009);
      p.at(0.03, 0, 0.09, (q) => sprig(q, 0, 0, 1.2, 1.2, near(look, 125, 0.5), 5));
    }, null] }, { hair: lerpColor(look.ink, look.pale, 0.84), beard: 2, cut: 'coat' });
  } },
  { wide: 2.2, draw: (pen, m, elk) => { // Birds count the socks
    const { look, colors } = m;
    pen.at(-0.24, 0, 1, (p) => drawElk(p, m, elk(0), { head: [0.5, -1.2], load: (q) => [[-0.5, 0], [-0.26, 1], [-0.02, 2]].forEach(([x, k]) => {
      const tone = distinct(m.sky, [colors[wrap(k, colors.length)], ...colors, look.pale], 80);
      q.at(x, -1.02, 0.3, (b) => plumpBird(b, tone, deep(look, tone, 0.25), near(look, 42, 0.74), { mood: k === 1 ? 'closed' : 'smile' }), 0, k === 2, 0.04);
    }) }));
    pen.at(-1.02, 0.02, 0.62, (p) => troll(p, m, posed({ hands: [[-0.26, -0.86], [0.28, -0.84]], arms: [-1, 1], face: 0.3, legs: [1, -1], feet: [[-0.1, 0], [0.1, 0]] }), {}, true), 0, false, 0.022);
  } },
  { wide: 2.4, draw: (pen, m, elk) => { // Off they go with somebody's trousers
    const { look } = m;
    pen.at(-0.1, 0, 1, (p) => drawElk(p, m, elk(0), { step: 0.11, mood: 'smile' }));
    helper(pen, m, 6, -1.02, posed({ hands: [[0.16, -0.86], [0.27, -0.8]], arms: [1, 1] }, RUN), { mood: 'open' }, { low: look.pale, cut: 'trousers', beard: 1 }, 0.84);
  } },
];

function birch(pen: Pen, look: Look, bark: string, leaf: string, x: number, y: number, h: number, w: number, roll: number) {
  pen.limb(bark, [[x, y], [x + (roll - 0.5) * 0.12, y - h / 2], [x + (roll - 0.5) * 0.05, y - h]], [w, w * 0.8, w * 0.62], 0);
  const mark = lerpColor(bark, look.ink, 0.68);
  for (let i = 0; i < 9; i++) {
    const s = i % 2 ? 1 : -1;
    const my = y - 0.12 - i * h * 0.105;
    pen.facet(mark, [x + s * w * 1.0 + (roll - 0.5) * 0.08, my - 0.022], [x - s * w * 0.1 + (roll - 0.5) * 0.08, my], [x + s * w * 1.0 + (roll - 0.5) * 0.08, my + 0.026]);
  }
  for (let i = 0; i < 26; i++) {
    const [dx, dy] = [Math.sin(i * 2.4 + roll * 6) * 0.42 * wrap(i * 0.37 + 0.3, 1), wrap(i * 0.618, 1) * h * 0.36];
    pen.ball(leaf, x + dx, y - h * 0.72 - dy, 0.062, 0.036, i, 0);
  }
}

// scheme-mode: semantic — a low light sky from bg, meadow greens, and the palette in full on the washing
export const elkAntlerLaundry: PatternGenerator = {
  name: 'elk-antler-laundry',
  displayName: 'Elk Antler Laundry',
  description:
    'On washing day the elk stand still: shirts, socks and very long underpants hang on their antlers, a troll in a barrel brings his only cloth, the wind starts, and a girl runs after them with the pegs.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const elkSize = getParam(options, paramDefs, 'elkSize');
    const washing = getParam(options, paramDefs, 'washing');
    const wind = getParam(options, paramDefs, 'wind');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, furRoll] = rolls(forkRand(rand), 3);
    const order = mixed(SCENES, forkRand(rand));
    const peopleAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.31, 72, 0.013);

    const colors = look.brights;
    const down = 2.16;
    const offY = 0.86 + (slideY - 0.5) * 0.5;
    const reach = halfX + 0.1;
    const second = night ? pale : ink;
    const glow = look.single ? lerpColor(bg, second, 0.06) : lerpColor(bg, near(look, 30, 0.72), night ? 0.16 : 0.26);
    const sky = look.single ? lerpColor(bg, second, night ? 0.02 : 0.1) : lerpColor(bg, near(look, 205, night ? 0.4 : 0.6), night ? 0.16 : 0.26);
    const grass = look.single ? lerpColor(bg, second, 0.2) : lerpColor(near(look, 115, night ? 0.26 : 0.62), bg, 0.25);
    const furs = (look.single ? [0.42, 0.56, 0.34] : night ? [0.46, 0.56, 0.4] : [0.42, 0.5, 0.42]).map((level, i) => toned(look, look.single ? colors[0] : near(look, [26, 16, 36][i], 0.4), level));
    const barn = look.single ? toned(look, colors[0], night ? 0.36 : 0.7) : lerpColor(near(look, 6, night ? 0.32 : 0.5), sky, 0.22);

    for (const row of repeats(offY, down, halfY, 1)) {
      const base = offY + row * down;
      const top = base + 0.22 - down;
      const [shift, from, sunRoll] = rolls(landAt(row, 0, 5), 3);
      pen.flat(sky, -reach, top, reach * 2, down);
      pen.flat(lerpColor(sky, glow, 0.5), -reach, base - 1.5, reach * 2, 1.4);
      pen.flat(glow, -reach, base - 1.0, reach * 2, 0.9);
      // A low sun, hills, red houses and birches
      for (const i of repeats(sunRoll * 5, 5.2, halfX, 1)) {
        const sun = look.single ? lerpColor(glow, second, 0.3) : near(look, 40, night ? 0.6 : 0.78);
        pen.disc(lerpColor(glow, sun, 0.3), sunRoll * 5 + i * 5.2, base - 0.72, 0.62);
        pen.disc(lerpColor(glow, sun, 0.7), sunRoll * 5 + i * 5.2, base - 0.72, 0.42);
      }
      for (const i of repeats(shift, 1.5, halfX, 1.5)) {
        const [a, b] = rolls(landAt(row, i, 1), 2);
        pen.disc(lerpColor(glow, grass, 0.4), shift + (i + a * 0.6) * 1.5, base - 0.1, 1.2, 0.36 + b * 0.36);
      }
      pen.flat(lerpColor(grass, glow, 0.25), -reach, base - 0.3, reach * 2, 0.4);
      for (const i of repeats(shift * 2, 2.7, halfX, 1)) {
        const [dx, tone] = rolls(landAt(row, i, 2), 2);
        pen.at(shift * 2 + (i + dx * 0.4) * 2.7, base - 0.24, 0.9, (p) => {
          const wall = lerpColor(barn, ink, tone * 0.12);
          const trim = lerpColor(pale, sky, night ? 0.45 : 0.1);
          p.facet(wall, [-0.44, 0], [-0.44, -0.5], [0, -0.86], [0.44, -0.5], [0.44, 0]);
          for (const x of [-0.44, 0.4]) p.flat(trim, x, -0.5, 0.04, 0.5);
          p.line(lerpColor(ink, sky, 0.35), 0.07, [-0.52, -0.46], [0, -0.9], [0.52, -0.46]);
          for (const x of [-0.22, 0.2]) {
            p.flat(trim, x - 0.09, -0.4, 0.18, 0.2);
            p.flat(near(look, 48, night ? 0.8 : 0.7), x - 0.065, -0.375, 0.13, 0.15);
            p.flat(trim, x - 0.01, -0.4, 0.02, 0.2);
          }
          p.flat(trim, -0.08, -0.72, 0.16, 0.13);
        });
      }
      const bark = lerpColor(pale, sky, night ? 0.4 : 0.05);
      const leaf = look.single ? lerpColor(sky, second, 0.24) : lerpColor(near(look, 110, night ? 0.46 : 0.56), sky, 0.3);
      pen.clip((c) => c.rect(-reach, top, reach * 2, down), () => {
        for (const i of repeats(shift * 1.3, 1.15, halfX, 0.7)) {
          const [dx, w, roll] = rolls(landAt(row, i, 3), 3);
          birch(pen, look, bark, leaf, shift * 1.3 + (i + dx * 0.6) * 1.15, base - 0.12, down - 0.2, 0.05 + w * 0.035, roll);
        }
      });
      pen.form(grass, (c) => {
        c.moveTo(-reach, base + 0.3);
        c.lineTo(-reach, base - 0.12);
        for (const i of repeats(shift, 1.1, halfX, 1.2)) c.quadraticCurveTo(shift + (i + 0.5) * 1.1, base - (i % 2 ? 0.2 : 0.1), shift + (i + 1) * 1.1, base - 0.14);
        c.lineTo(reach + 1.3, base + 0.3);
        c.closePath();
      }, 0);
      for (const i of repeats(shift, 0.3, halfX)) {
        const [a, b, c] = rolls(landAt(row, i, 4), 3);
        const [gx, gy] = [shift + (i + a) * 0.3, base - 0.04 + b * 0.22];
        for (const t of [-1, 0, 1]) pen.line(lerpColor(grass, c < 0.5 ? ink : pale, 0.2), 0.014, [gx, gy], [gx + t * 0.03, gy - 0.07]);
        if (c > 0.72) pen.disc(distinct(grass, [pale, ...colors], 70), gx + 0.09, gy - 0.02, 0.022);
      }

      for (const { item, x, index } of chain(order.map((scene) => ({ ...scene, wide: scene.wide * mix(1, elkSize, 0.6) })), from * 14, halfX, 1.6)) {
        const [side, drop] = rolls(peopleAt(index, row), 2);
        const serial = index * 2 + row * 5;
        const mirror = side < 0.5;
        const meadow: Meadow = {
          look, colors, sky: glow, grass, washing, serial,
          swing: (0.03 + wind * 1.25) * (mirror ? -1 : 1),
          someone: (k) => outfitOf(look, peopleAt(index, row, k + 1), glow, serial + k),
        };
        const foot = base + 0.02 + drop * 0.07;
        pen.disc(withAlpha(ink, night ? 0.4 : 0.2), x, foot + 0.01, item.wide * 0.4, 0.045);
        pen.at(x, foot, elkSize, (p) => item.draw(p, meadow, (k) => furs[wrap(serial + k + Math.floor(furRoll * 3), 3)]), 0, mirror);
      }
      // Leaves and a lost sock ride on the wind
      for (const i of repeats(shift * 3, 0.9, halfX)) {
        const [a, b, c, tone] = rolls(landAt(row, i, 6), 4);
        if (a > wind) continue;
        const [lx, ly] = [shift * 3 + (i + b) * 0.9, base - 0.5 - c * 1.2];
        pen.ball(distinct(glow, [pick(colors, tone), pale], 70), lx, ly, 0.05, 0.022, b * 3, 0.008);
        pen.curve(withAlpha(pale, night ? 0.4 : 0.8), 0.014, [[lx - 0.36, ly + 0.05], [lx - 0.22, ly - 0.01], [lx - 0.08, ly + 0.03]]);
      }
    }
    ctx.restore();
  },
};
