import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flatSize', label: 'Flat Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hens', label: 'Hens', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'houseLife', label: 'House Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Five petals around a middle */
function flower(pen: Pen, x: number, y: number, r: number, color: string, middle: string) {
  for (let k = 0; k < 5; k++) pen.ball(color, ...polar(r * 0.58, k * 1.257 - 1.57, x, y), r * 0.42, r * 0.42, 0, pen.rim * 0.7);
  pen.disc(middle, x, y, r * 0.34);
}

/** A star with `points` rays */
const starDots = (points: number, r: number, inner = 0.45, x = 0, y = 0, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y));

/** A note of music, about one unit high */
function note(pen: Pen, x: number, y: number, size: number, color: string, pair = false, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.disc(color, 0, 0, 0.2, 0.15, -0.4);
    p.line(color, 0.09, [0.17, -0.04], [0.17, -0.85]);
    if (pair) {
      p.disc(color, 0.6, -0.08, 0.2, 0.15, -0.4);
      p.line(color, 0.09, [0.77, -0.12], [0.77, -0.93]);
      p.line(color, 0.17, [0.19, -0.82], [0.75, -0.9]);
    } else p.curve(color, 0.11, [[0.18, -0.82], [0.46, -0.6], [0.42, -0.34]]);
  }, turn);
}

// ── Hens, one unit tall, looking right, feet at zero ─────────

interface Breed {
  plume: string;
  neck: string;
  wing: string;
  tail: string;
  print: Print | null;
  comb: 'saw' | 'crest' | 'rose' | 'curls';
  /** Feathers on the feet */
  boots: boolean;
  wide: number;
}

const BREEDS = 10;

function breedOf(look: Look, colors: readonly string[], k: number, behind: string): Breed {
  const { pale, ink } = look;
  const far = (list: readonly string[]) => distinct(behind, [...list, pale, ink], 75);
  const [white, black] = [far([pale]), far([lerpColor(ink, pale, 0.1)])];
  const brown = far([near(look, 24, 0.5)]);
  const gold = far([near(look, 42, 0.68)]);
  const blue = far([near(look, 215, 0.55)]);
  const loud = far([colors[wrap(k, colors.length)], ...colors]);
  const cloth = (kind: number, base: string, a: string, size = 0.13): Print => ({ kind, base, a: distinct(base, [a, pale, ink], 70), b: distinct(base, [ink, pale], 60), size });
  const kind = wrap(k, BREEDS);
  if (kind === 0) return { plume: white, neck: white, wing: lerpColor(white, ink, 0.12), tail: white, print: null, comb: 'saw', boots: false, wide: 1 };
  if (kind === 1) return { plume: gold, neck: brown, wing: brown, tail: black, print: cloth(14, gold, ink, 0.15), comb: 'saw', boots: false, wide: 1.06 };
  if (kind === 2) return { plume: black, neck: black, wing: lerpColor(black, pale, 0.18), tail: black, print: cloth(3, black, pale, 0.12), comb: 'crest', boots: false, wide: 0.92 };
  if (kind === 3) return { plume: white, neck: black, wing: white, tail: black, print: cloth(9, white, ink, 0.13), comb: 'rose', boots: false, wide: 1.08 };
  if (kind === 4) return { plume: brown, neck: gold, wing: deep(look, brown, 0.25), tail: deep(look, brown, 0.4), print: null, comb: 'rose', boots: true, wide: 1.16 };
  if (kind === 5) return { plume: blue, neck: deep(look, blue, 0.35), wing: lerpColor(blue, pale, 0.25), tail: deep(look, blue, 0.35), print: cloth(14, blue, ink, 0.17), comb: 'saw', boots: false, wide: 1 };
  if (kind === 6) return { plume: loud, neck: light(look, loud, 0.45), wing: deep(look, loud, 0.25), tail: deep(look, loud, 0.3), print: cloth(3, loud, pale, 0.15), comb: 'curls', boots: true, wide: 1.05 };
  if (kind === 7) return { plume: white, neck: gold, wing: gold, tail: black, print: cloth(13, white, brown, 0.16), comb: 'crest', boots: false, wide: 1 };
  if (kind === 8) return { plume: black, neck: gold, wing: deep(look, gold, 0.2), tail: black, print: cloth(6, black, gold, 0.13), comb: 'saw', boots: false, wide: 0.98 };
  return { plume: loud, neck: white, wing: light(look, loud, 0.35), tail: white, print: cloth(9, loud, pale, 0.15), comb: 'rose', boots: true, wide: 1.1 };
}

interface HenWay {
  mood?: Mood;
  /** On its nest, in a tub, behind a sill */
  sits?: boolean;
  cock?: boolean;
  nod?: number;
  hat?: (pen: Pen) => void;
  specs?: boolean;
  /** Seen a little from the front, so that both eyes show */
  front?: boolean;
  /** Lifts a wing to this place */
  wing?: Dot;
}

function hen(pen: Pen, breed: Breed, way: HenWay = {}) {
  const { look } = pen;
  const { plume, neck, wing, tail, print, comb, boots, wide } = breed;
  const { mood = 'smile', sits = false, cock = false, nod = 0, front = true } = way;
  const red = near(look, 4, 0.44);
  const beak = near(look, 42, 0.68);
  if (!sits) for (const x of [-0.08, 0.13]) {
    pen.line(deep(look, beak, 0.55), 0.075, [x, -0.2], [x, -0.02], [x + 0.11, -0.01]);
    pen.line(beak, 0.05, [x, -0.2], [x, -0.02], [x + 0.11, -0.01]);
    if (boots) pen.blob(plume, [[x - 0.08, -0.22], [x + 0.08, -0.22], [x + 0.12, -0.04], [x - 0.02, 0.01], [x - 0.13, -0.04]]);
  }
  if (cock) for (let i = 0; i < 5; i++) {
    const h = -1.18 + i * 0.17;
    pen.limb(i % 2 ? tail : deep(look, near(look, 170, 0.4), 0.1), [[-0.26, -0.5], [-0.46 - i * 0.03, h], [-0.76 - i * 0.05, h + 0.12], [-0.86, h + 0.42]], [0.07, 0.085, 0.065, 0.02]);
  } else for (const [x, y, t] of [[-0.44, -0.86, -0.5], [-0.52, -0.74, -0.85], [-0.55, -0.6, -1.2]]) pen.ball(tail, x, y, 0.1, 0.24, t);
  const body: Dot[] = [[0.12, -0.98], [0.28, -1.03], [0.41, -0.9], [0.42, -0.68], [0.47 * wide, -0.44], [0.3 * wide, -0.18], [0, -0.1], [-0.3 * wide, -0.17], [-0.5 * wide, -0.42], [-0.46, -0.68], [-0.24, -0.6], [0, -0.68], [0.08, -0.82]];
  pen.blob(plume, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    if (print) fill(pen, print, [-0.65, -0.95, 0.6, 0]);
    pen.form(neck, (c) => { // Feathers of the neck, with points
      c.moveTo(-0.06, -1.2);
      c.lineTo(0.6, -1.2);
      c.lineTo(0.6, -0.56);
      for (const [x, y] of [[0.44, -0.64], [0.36, -0.5], [0.28, -0.6], [0.2, -0.48], [0.12, -0.6], [0.02, -0.52], [-0.02, -0.68]]) c.lineTo(x, y);
      c.closePath();
    }, 0.016);
  });
  pen.at(0.25, -0.86, 1, (p) => {
    const crest = distinct(plume, [plume === look.pale ? look.pale : light(look, neck, 0.4)], 0);
    if (comb === 'saw') for (const [x, y, r] of [[-0.09, -0.2, 0.06], [0.01, -0.25, 0.075], [0.11, -0.22, 0.065]]) p.ball(red, x, y, r * (cock ? 1.4 : 1), r * (cock ? 1.9 : 1.3));
    else if (comb === 'rose') p.blob(red, [[-0.1, -0.15], [-0.04, -0.24], [0.08, -0.26], [0.18, -0.18], [0.1, -0.11]]);
    else if (comb === 'crest') for (let i = 0; i < 7; i++) p.ball(crest, ...polar(0.13, Math.PI + 0.2 + i * 0.46, -0.0, -0.17), 0.09, 0.09, 0, p.rim * 0.7);
    else for (const [x, y] of [[-0.12, -0.16], [-0.03, -0.24], [0.08, -0.24], [0.02, -0.16]]) p.stroke(red, 0.05, (c) => c.arc(x, y, 0.045, 0, TAU));
    if (comb === 'crest') p.disc(crest, 0, -0.17, 0.13);
    for (const dy of [0, 1]) p.ball(red, 0.2, 0.05 + dy * 0.02, 0.045, 0.08 * (cock ? 1.5 : 1), 0.1);
    if (mood === 'open') {
      p.poly(beak, [[0.12, -0.08], [0.32, -0.12], [0.14, 0]]);
      p.poly(beak, [[0.12, 0.0], [0.29, 0.07], [0.12, 0.07]]);
    } else p.poly(beak, [[0.12, -0.08], [0.33, 0.0], [0.12, 0.06]]);
    p.disc(lerpColor(red, look.pale, 0.35), -0.01, 0.045, 0.045, 0.03);
    for (const x of front ? [-0.05, 0.085] : [0.03]) {
      if (mood === 'closed' || mood === 'laugh') p.arc(distinct(neck, [look.ink, look.pale], 100), 0.028, x, -0.05, 0.035, mood === 'laugh' ? Math.PI : 0, mood === 'laugh' ? TAU : Math.PI);
      else {
        p.disc(look.pale, x, -0.06, 0.05, 0.055);
        p.disc(look.ink, x + 0.012, -0.055, 0.028, 0.034);
      }
      if (way.specs) p.form(withAlpha(near(look, 205, 0.4), 0.45), (c) => c.arc(x, -0.05, 0.065, 0, TAU), 0.026, near(look, 5, 0.4));
    }
    way.hat?.(p);
  }, nod);
  if (way.wing) pen.limb(wing, [[-0.06, -0.48], [(way.wing[0] - 0.06) / 2 + 0.06, way.wing[1] / 2 - 0.16], way.wing], [0.15, 0.12, 0.05]);
  else {
    pen.blob(wing, [[0.2, -0.5], [0.12, -0.28], [-0.14, -0.2], [-0.46, -0.36], [-0.3, -0.5], [-0.06, -0.58]]);
    if (pen.pixel > 40) for (const [x, y] of [[-0.3, -0.36], [-0.15, -0.31], [0, -0.33]]) pen.arc(deep(look, wing, 0.5), 0.02, x, y, 0.07, 0.2, 2.6);
  }
}

function chick(pen: Pen, x: number, y: number, size: number, tone: string, own: { mirror?: boolean; mood?: Mood; hat?: string } = {}) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    for (const k of [-0.12, 0.12]) p.line(near(look, 24, 0.5), 0.07, [k, -0.14], [k, 0], [k + 0.1, 0]);
    p.ball(tone, 0, -0.36, 0.34, 0.27);
    p.ball(tone, 0.12, -0.72, 0.26, 0.25);
    p.disc(tone, 0.06, -0.5, 0.2);
    p.poly(near(look, 24, 0.55), [[0.34, -0.78], [0.56, -0.7], [0.34, -0.62]]);
    p.blob(deep(look, tone, 0.16), [[0.06, -0.42], [-0.02, -0.22], [-0.26, -0.3], [-0.14, -0.46]], 0.04);
    if (own.mood === 'closed') p.arc(look.ink, 0.05, 0.18, -0.76, 0.06, 0, Math.PI);
    else p.disc(look.ink, 0.18, -0.76, 0.05, 0.06);
    if (own.hat) {
      p.form(own.hat, (c) => c.arc(0.1, -0.86, 0.24, Math.PI, TAU));
      p.ball(own.hat, 0.1, -1.13, 0.07);
    }
  }, 0, own.mirror, 0.05);
}

function egg(pen: Pen, x: number, y: number, r: number, print: Print | null, base: string, turn = 0) {
  pen.at(x, y, r, (p) => {
    const shape: Dot[] = [[0, -1.25], [0.62, -0.62], [0.84, 0.1], [0.5, 0.82], [0, 1], [-0.5, 0.82], [-0.84, 0.1], [-0.62, -0.62]];
    p.blob(base, shape);
    if (print && p.pixel > 8) p.clip((c) => traceSmooth(c, shape), () => fill(p, { ...print, size: 0.55 }, [-1, -1.4, 1, 1.1]));
  }, turn, false, 0.12);
}

// ── Flats. One is 1.2 wide and 1 high; the floor is at zero. ─────────

interface Flat {
  look: Look;
  colors: readonly string[];
  wall: string;
  wood: string;
  serial: number;
  breed: (k: number) => Breed;
  here: boolean;
  busy: boolean;
  chickTone: string;
}

const toneOf = ({ look, colors, wall, serial }: Flat, k: number) => distinct(wall, [colors[wrap(serial + k, colors.length)], ...colors, look.pale, look.ink], 80);
const eggPrint = (flat: Flat, k: number): Print => printOf(flat.look, flat.colors, k % 3 ? flat.look.pale : toneOf(flat, k), PRINTS[wrap(k * 3 + flat.serial, PRINTS.length)], wrap(k * 0.37, 1), 0.5);
const eggAt = (pen: Pen, flat: Flat, k: number, x: number, y: number, r = 0.075, turn = 0) => {
  const print = eggPrint(flat, k);
  egg(pen, x, y, r, print, print.base, turn);
};

function nest(pen: Pen, look: Look, x: number, y: number, w: number) {
  const straw = near(look, 46, 0.7);
  pen.blob(straw, [[x - w, y - 0.1], [x - w * 0.6, y], [x + w * 0.6, y], [x + w, y - 0.1], [x + w * 0.5, y - 0.15], [x - w * 0.5, y - 0.15]]);
  for (let i = 0; i < 9; i++) pen.line(i % 2 ? deep(look, straw, 0.35) : light(look, straw, 0.4), 0.014, [x - w + i * w * 0.24, y - 0.13 + (i % 3) * 0.03], [x - w + i * w * 0.24 + 0.1, y - 0.04 - (i % 2) * 0.07]);
}

function curtains(pen: Pen, color: string, shut = 0.2, print?: Print) {
  for (const s of [-1, 1]) {
    const trace = (c: Ctx) => {
      c.moveTo(s * 0.57, -0.95);
      c.lineTo(s * (0.57 - shut * 1.2), -0.95);
      c.quadraticCurveTo(s * (0.55 - shut * 0.9), -0.6, s * (0.57 - shut * 0.55), -0.36);
      c.lineTo(s * 0.57, -0.36);
      c.closePath();
    };
    pen.form(color, trace);
    if (print) pen.clip(trace, () => fill(pen, print, [-0.6, -1, 0.6, -0.3]));
    else for (const x of [0.52, 0.45]) pen.line(deep(pen.look, color, 0.3), 0.014, [s * x, -0.93], [s * (x + 0.02), -0.4]);
  }
}

const cup = (pen: Pen, color: string, x: number, y: number) => {
  pen.arc(color, 0.018, x + 0.045, y - 0.035, 0.025, -1.5, 1.5);
  pen.box(color, x - 0.045, y - 0.07, 0.09, 0.07, [0, 0, 0.03, 0.03], 0.01);
};

const HOME = 0.68;

const FLATS: readonly ((pen: Pen, flat: Flat) => void)[] = [
  (pen, flat) => { // Always at the window, she misses nothing
    const { look } = flat;
    pen.at(-0.08, 0.02, 0.86, (p) => hen(p, flat.breed(0), { sits: true, nod: 0.05, wing: [0.44, -0.72] }));
    for (const k of [0, 1]) pen.limb(look.ink, [[0.24, -0.78 + k * 0.07], [0.42, -0.76 + k * 0.09]], [0.03, 0.045]);
    for (const k of [0, 1]) pen.disc(near(look, 205, 0.7), 0.45, -0.755 + k * 0.09, 0.02, 0.035);
    curtains(pen, toneOf(flat, 1), 0.2, printOf(look, flat.colors, toneOf(flat, 1), 3, 0.3, 0.1));
    pen.box(light(look, flat.wood, 0.5), -0.58, -0.28, 1.16, 0.29, 0.01);
    for (let i = 0; i < 5; i++) flower(pen, -0.46 + i * 0.23, -0.3, 0.075, toneOf(flat, i), look.pale);
  },
  (pen, flat) => { // The lodger is a goose
    const { look } = flat;
    const white = distinct(flat.wall, [look.pale, look.ink], 40);
    const orange = near(look, 28, 0.58);
    for (const x of [0.16, 0.32]) pen.line(orange, 0.045, [x, -0.16], [x, 0], [x - 0.09, 0]);
    pen.blob(white, [[0.02, -0.34], [0.2, -0.46], [0.44, -0.44], [0.57, -0.5], [0.52, -0.24], [0.28, -0.12], [0.08, -0.16]]);
    pen.limb(white, [[0.12, -0.32], [0.2, -0.56], [0.12, -0.8], [0.02, -0.84]], [0.1, 0.055, 0.05, 0.05]);
    pen.ball(white, 0.0, -0.83, 0.085, 0.075);
    pen.poly(orange, [[-0.06, -0.87], [-0.21, -0.79], [-0.06, -0.77]]);
    pen.disc(look.ink, -0.02, -0.85, 0.017);
    pen.blob(lerpColor(white, look.ink, 0.12), [[0.18, -0.36], [0.44, -0.38], [0.48, -0.28], [0.26, -0.2]]);
    pen.at(0.01, -0.9, 0.09, (h) => h.at(0, 0.4, 1, (q) => drawHat(q, 'fedora', toneOf(flat, 2), look.pale)), 0, false, 0.1);
    const bag = toneOf(flat, 3);
    pen.arc(look.ink, 0.022, -0.06, -0.2, 0.05, Math.PI, TAU);
    pen.box(bag, -0.19, -0.2, 0.26, 0.2, 0.02);
    for (const x of [-0.14, 0.0]) pen.flat(look.pale, x, -0.2, 0.025, 0.2);
    pen.at(-0.36, 0, 0.55, (p) => hen(p, flat.breed(0), { mood: 'open' }));
  },
  (pen, flat) => { // Somebody lays at night
    const { look } = flat;
    pen.flat(lerpColor(look.ink, near(look, 225, 0.35), 0.45), -0.59, -0.99, 1.18, 0.98);
    pen.disc(near(look, 48, 0.86), 0.36, -0.76, 0.12);
    pen.disc(lerpColor(look.ink, near(look, 225, 0.35), 0.45), 0.41, -0.79, 0.1);
    for (const [x, y] of [[-0.45, -0.85], [-0.2, -0.76], [0.1, -0.88], [-0.48, -0.55], [0.5, -0.5]]) pen.poly(near(look, 48, 0.86), starDots(4, 0.035, 0.4, x, y), 0);
    for (let i = 0; i < 9; i++) {
      const row = i < 4 ? 0 : i < 7 ? 1 : 2;
      const col = i - [0, 4, 7][row];
      eggAt(pen, flat, i, 0.1 + row * 0.065 + col * 0.13, -0.08 - row * 0.12, 0.075, (i % 3) * 0.3 - 0.3);
    }
    nest(pen, look, -0.26, 0, 0.32);
    pen.at(-0.26, -0.03, 0.72, (p) => hen(p, flat.breed(1), { sits: true, mood: 'closed', hat: (h) => {
      const cap = toneOf(flat, 1);
      h.blob(cap, [[-0.14, -0.12], [0.02, -0.2], [0.13, -0.14], [0.1, -0.3], [-0.12, -0.38], [-0.34, -0.24], [-0.16, -0.24]]);
      h.ball(look.pale, -0.36, -0.22, 0.05);
    } }));
  },
  (pen, flat) => { // Knits warm things for eggs
    const { look } = flat;
    const seat = deep(look, flat.wood, 0.25);
    pen.arc(seat, 0.04, -0.12, -0.42, 0.42, 0.7, 2.6);
    pen.limb(seat, [[-0.42, -0.12], [-0.5, -0.72]], [0.03, 0.035]);
    pen.at(-0.13, -0.05, 0.74, (p) => hen(p, flat.breed(0), { sits: true, specs: true, wing: [0.42, -0.42] }));
    const wool = toneOf(flat, 1);
    pen.poly(wool, [[0.14, -0.42], [0.36, -0.4], [0.33, -0.12], [0.16, -0.14]]);
    for (const s of [-1, 1]) pen.line(light(look, look.ink, 0.7), 0.02, [0.24 + s * 0.16, -0.5], [0.24 - s * 0.05, -0.36]);
    pen.curve(wool, 0.02, [[0.2, -0.14], [0.26, -0.04], [0.42, -0.06]]);
    pen.ball(wool, 0.44, -0.08, 0.08);
    for (const a of [-0.5, 0.3]) pen.arc(light(look, wool, 0.5), 0.014, 0.44, -0.08, 0.045, a, a + 2.4);
    pen.box(flat.wood, 0.28, -0.72, 0.3, 0.035, 0.01);
    for (const [i, x] of [0.36, 0.5].entries()) {
      eggAt(pen, flat, i + 2, x, -0.8, 0.065);
      pen.form(toneOf(flat, i + 2), (c) => c.arc(x, -0.83, 0.06, Math.PI, TAU));
    }
  },
  (pen, flat) => { // Bath day
    const { look } = flat;
    const tub = toneOf(flat, 0);
    pen.line(light(look, look.ink, 0.6), 0.03, [0.46, 0], [0.46, -0.84], [0.28, -0.88]);
    pen.poly(light(look, look.ink, 0.6), [[0.2, -0.88], [0.34, -0.9], [0.36, -0.82], [0.16, -0.8]]);
    for (const x of [0.18, 0.25, 0.32]) pen.line(near(look, 205, 0.6), 0.016, [x, -0.77], [x - 0.03, -0.4]);
    pen.at(-0.08, -0.12, 0.78, (p) => hen(p, flat.breed(0), { sits: true, mood: 'laugh', hat: (h) => {
      h.form(toneOf(flat, 2), (c) => c.arc(0, -0.12, 0.17, Math.PI, TAU));
      h.limb(look.pale, [[-0.17, -0.12], [0.17, -0.12]], [0.03], 0.012);
    } }));
    for (const [x, y, r] of [[-0.42, -0.4, 0.09], [-0.28, -0.43, 0.07], [0.3, -0.42, 0.09], [0.16, -0.4, 0.07], [-0.12, -0.38, 0.08], [0.02, -0.38, 0.07], [-0.46, -0.62, 0.05], [0.04, -0.94, 0.04]]) pen.ball(look.pale, x, y, r, r, 0, 0.008);
    pen.form(tub, (c) => {
      c.moveTo(-0.54, -0.36);
      c.lineTo(0.42, -0.36);
      c.quadraticCurveTo(0.4, -0.04, 0.2, -0.05);
      c.lineTo(-0.32, -0.05);
      c.quadraticCurveTo(-0.52, -0.04, -0.54, -0.36);
    });
    pen.box(look.pale, -0.57, -0.4, 1.02, 0.06, 0.03);
    for (const x of [-0.3, 0.18]) pen.ball(look.ink, x, -0.025, 0.04, 0.03);
    chick(pen, 0.26, -0.38, 0.2, flat.chickTone);
  },
  (pen, flat) => { // Scales, every afternoon
    const { look } = flat;
    pen.at(-0.28, 0, 0.76, (p) => hen(p, flat.breed(0), { mood: 'open', nod: -0.14, wing: [0.5, -0.52] }));
    const box = distinct(flat.wall, [deep(look, toneOf(flat, 1), 0.35), look.ink, look.pale], 60);
    pen.box(box, 0.22, -0.64, 0.34, 0.64, 0.02);
    pen.box(box, 0.06, -0.38, 0.4, 0.08, 0.01);
    pen.flat(look.pale, 0.075, -0.39, 0.3, 0.045);
    for (let i = 0; i < 5; i++) pen.flat(look.ink, 0.1 + i * 0.055, -0.39, 0.022, 0.026);
    pen.limb(box, [[0.1, -0.3], [0.1, 0]], [0.02], 0.01);
    chick(pen, 0.36, -0.64, 0.24, flat.chickTone, { mirror: true });
    note(pen, 0.0, -0.78, 0.17, toneOf(flat, 2), true, -0.1);
    note(pen, -0.46, -0.8, 0.14, toneOf(flat, 3));
  },
  (pen, flat) => { // Bunk beds
    const { look } = flat;
    for (const x of [-0.52, 0.28]) pen.box(flat.wood, x, -0.92, 0.05, 0.92, 0.01);
    for (let k = 0; k < 3; k++) {
      const y = -0.06 - k * 0.3;
      const cloth = toneOf(flat, k);
      pen.box(look.pale, -0.47, y - 0.13, 0.17, 0.09, 0.04);
      chick(pen, -0.36, y - 0.02, 0.24, flat.chickTone, { mood: k === 1 ? 'smile' : 'closed', hat: toneOf(flat, k + 1) });
      const trace = (c: Ctx) => c.roundRect(-0.28, y - 0.15, 0.55, 0.13, [0.06, 0.03, 0, 0]);
      pen.form(cloth, trace);
      pen.clip(trace, () => fill(pen, printOf(look, flat.colors, cloth, PRINTS[wrap(k + flat.serial, 8)], 0.4, 0.09), [-0.3, y - 0.16, 0.3, y]));
      pen.box(flat.wood, -0.52, y - 0.03, 0.85, 0.045, 0.01);
    }
    pen.at(0.42, 0, 0.5, (p) => hen(p, flat.breed(0), { mood: 'smile' }), 0, true);
  },
  (pen, flat) => { // Tea for two
    const { look } = flat;
    pen.at(-0.36, 0, 0.64, (p) => hen(p, flat.breed(0), { mood: 'laugh' }));
    pen.at(0.38, 0, 0.66, (p) => hen(p, flat.breed(1), { mood: 'open' }), 0, true);
    const cloth = toneOf(flat, 0);
    pen.line(look.ink, 0.04, [0.01, -0.3], [0.01, 0]);
    const trace = (c: Ctx) => {
      c.moveTo(-0.2, -0.32);
      c.lineTo(0.22, -0.32);
      c.lineTo(0.26, -0.14);
      c.lineTo(-0.24, -0.14);
      c.closePath();
    };
    pen.form(cloth, trace);
    pen.clip(trace, () => fill(pen, printOf(look, flat.colors, cloth, 8, 0.2, 0.07), [-0.3, -0.34, 0.3, -0.1]));
    cup(pen, look.pale, -0.11, -0.32);
    cup(pen, look.pale, 0.12, -0.32);
    lamp(pen, flat, 0);
  },
  (pen, flat) => { // Paints what it knows best
    const { look } = flat;
    for (const s of [-1, 1]) pen.limb(flat.wood, [[0.3, -0.7], [0.3 + s * 0.17, 0]], [0.018], 0.01);
    pen.box(look.pale, 0.1, -0.72, 0.42, 0.48, 0.01);
    eggAt(pen, flat, 1, 0.31, -0.46, 0.15);
    pen.at(-0.26, 0, 0.76, (p) => hen(p, flat.breed(0), { wing: [0.44, -0.6], hat: (h) => h.at(0, 0, 0.17, (q) => drawHat(q, 'beret', toneOf(flat, 1), look.ink), 0, false, 0.08) }));
    pen.line(look.ink, 0.024, [0.03, -0.44], [0.2, -0.54]);
    for (const [i, x] of [-0.02, 0.1].entries()) pen.box(toneOf(flat, i + 2), x, -0.1, 0.1, 0.1, 0.01);
  },
  (pen, flat) => { // Curlers in every feather
    const { look } = flat;
    pen.ball(distinct(flat.wall, [near(look, 44, 0.6), look.pale], 40), 0.34, -0.54, 0.2, 0.28);
    pen.disc(near(look, 200, 0.8), 0.34, -0.54, 0.155, 0.235);
    pen.line(look.pale, 0.03, [0.27, -0.46], [0.38, -0.66]);
    pen.box(flat.wood, 0.12, -0.24, 0.45, 0.24, 0.015);
    pen.box(light(look, flat.wood, 0.3), 0.16, -0.2, 0.37, 0.07, 0.01);
    for (const [i, x] of [0.18, 0.3].entries()) pen.box(toneOf(flat, i + 2), x, -0.34, 0.06, 0.1, 0.015);
    pen.at(-0.26, 0, 0.78, (p) => hen(p, { ...flat.breed(0), comb: 'rose' }, { mood: 'calm', wing: [0.36, -0.94], hat: (h) => {
      for (const [i, [x, y, t]] of ([[-0.13, -0.13, -0.8], [-0.07, -0.22, -0.4], [0.05, -0.25, 0.1], [0.15, -0.18, 0.6]] as const).entries()) h.at(x, y, 1, (q) => q.box(toneOf(flat, i), -0.055, -0.035, 0.11, 0.07, 0.02), t);
    } }));
  },
  (pen, flat) => { // More leaves than flat
    const { look } = flat;
    const green = distinct(flat.wall, [near(look, 130, 0.44), look.pale], 60);
    for (const [x, h, k] of [[0.18, 0.5, 1], [0.34, 0.76, 2], [0.5, 0.42, 3]]) {
      sprig(pen, x, -0.14, h * 0.95, (k - 2) * 0.16, green, 8);
      pen.poly(toneOf(flat, k), [[x - 0.08, -0.17], [x + 0.08, -0.17], [x + 0.055, 0], [x - 0.055, 0]]);
    }
    for (const x of [-0.42, -0.1]) {
      pen.line(look.ink, 0.012, [x, -0.98], [x, -0.86]);
      pen.ball(toneOf(flat, 1), x, -0.84, 0.07, 0.05);
      for (const s of [-1, 0, 1]) pen.limb(green, [[x + s * 0.03, -0.84], [x + s * 0.11, -0.76], [x + s * 0.12, -0.66]], [0.02, 0.025, 0.012], 0.008);
    }
    pen.at(-0.3, 0, 0.7, (p) => hen(p, flat.breed(0), { wing: [0.42, -0.5] }));
    pen.poly(toneOf(flat, 4), [[-0.04, -0.46], [0.09, -0.46], [0.08, -0.3], [-0.03, -0.3]]);
    pen.line(toneOf(flat, 4), 0.03, [0.08, -0.36], [0.19, -0.46]);
    for (const [x, y] of [[0.21, -0.4], [0.24, -0.33], [0.2, -0.3]]) pen.disc(near(look, 205, 0.55), x, y, 0.015, 0.02);
  },
  (pen, flat) => { // Strong hen
    const { look } = flat;
    pen.at(0, 0, 0.72, (p) => hen(p, flat.breed(0), { mood: 'sour', nod: -0.1, wing: [-0.02, -0.98], hat: (h) => h.limb(toneOf(flat, 1), [[-0.15, -0.13], [0.15, -0.13]], [0.032], 0.012) }));
    pen.line(look.ink, 0.034, [-0.5, -0.8], [0.48, -0.8]);
    for (const s of [-1, 1]) for (const [k, h] of [[0.43, 0.15], [0.51, 0.11]]) pen.box(toneOf(flat, 2), s * k - 0.05, -0.78 - h, 0.07, h * 2, 0.02);
    for (const [i, x] of [-0.46, 0.38, 0.52].entries()) chick(pen, x, 0, 0.22, flat.chickTone, { mirror: i > 0 });
  },
  (pen, flat) => { // Corn soup
    const { look } = flat;
    const stove = distinct(flat.wall, [look.pale, look.ink], 50);
    pen.box(stove, 0.06, -0.38, 0.5, 0.38, 0.02);
    pen.box(look.ink, 0.13, -0.27, 0.36, 0.2, 0.02);
    pen.disc(near(look, 24, 0.6), 0.31, -0.15, 0.12, 0.06);
    pen.box(toneOf(flat, 1), 0.16, -0.58, 0.32, 0.2, [0.01, 0.01, 0.05, 0.05]);
    for (const x of [0.22, 0.32, 0.42]) pen.disc(near(look, 48, 0.8), x, -0.6, 0.045, 0.035);
    for (const x of [0.24, 0.38]) pen.curve(lerpColor(flat.wall, look.pale, 0.6), 0.03, [[x, -0.66], [x + 0.04, -0.74], [x, -0.82], [x + 0.03, -0.92]]);
    pen.at(-0.26, 0, 0.72, (p) => hen(p, flat.breed(0), { wing: [0.5, -0.8], hat: (h) => h.at(-0.01, -0.09, 0.14, (q) => drawHat(q, 'cook', look.pale, look.pale), -0.1, false, 0.09) }));
    pen.limb(flat.wood, [[0.12, -0.66], [0.28, -0.5]], [0.016], 0.008);
  },
  (pen, flat) => { // A whole Sunday in bed
    const { look } = flat;
    const cloth = toneOf(flat, 0);
    pen.box(flat.wood, -0.56, -0.56, 0.07, 0.56, 0.02);
    pen.box(flat.wood, 0.48, -0.34, 0.07, 0.34, 0.02);
    pen.box(look.pale, -0.49, -0.38, 0.98, 0.26, 0.05);
    pen.ball(look.pale, -0.32, -0.44, 0.16, 0.08);
    pen.at(-0.2, -0.1, 0.64, (p) => hen(p, flat.breed(1), { sits: true, mood: 'closed', nod: -0.12 }));
    const trace = (c: Ctx) => {
      c.moveTo(-0.38, -0.1);
      c.quadraticCurveTo(-0.38, -0.44, -0.04, -0.42);
      c.quadraticCurveTo(0.3, -0.44, 0.47, -0.36);
      c.lineTo(0.47, -0.1);
      c.closePath();
    };
    pen.form(cloth, trace);
    pen.clip(trace, () => fill(pen, printOf(look, flat.colors, cloth, PRINTS[wrap(flat.serial, 10)], 0.6, 0.13), [-0.5, -0.5, 0.5, 0]));
    pen.box(look.pale, 0.2, -0.86, 0.3, 0.26, 0.01);
    eggAt(pen, flat, 2, 0.35, -0.72, 0.085);
  },
  (pen, flat) => { // Everybody watches the worm
    const { look } = flat;
    pen.box(look.ink, 0.12, -0.74, 0.44, 0.4, 0.04);
    pen.flat(near(look, 200, 0.75), 0.16, -0.7, 0.36, 0.32, 0.03);
    pen.curve(near(look, 6, 0.6), 0.05, [[0.2, -0.46], [0.26, -0.56], [0.34, -0.46], [0.42, -0.58], [0.47, -0.54]]);
    pen.box(flat.wood, 0.1, -0.34, 0.48, 0.34, 0.02);
    for (const s of [-1, 1]) pen.line(look.ink, 0.016, [0.34, -0.74], [0.34 + s * 0.1, -0.9]);
    pen.at(-0.24, 0, 0.7, (p) => hen(p, flat.breed(0), { mood: 'open' }));
    for (const [i, x] of [-0.5, -0.02, 0.1].entries()) chick(pen, x, 0, 0.24, flat.chickTone, { hat: i === 1 ? toneOf(flat, 1) : undefined });
  },
];

function lamp(pen: Pen, flat: Flat, x: number) {
  const { look } = flat;
  pen.line(look.ink, 0.014, [x, -0.99], [x, -0.82]);
  pen.disc(withAlpha(near(look, 48, 0.86), 0.35), x, -0.7, 0.17);
  pen.form(toneOf(flat, 3), (c) => {
    c.moveTo(x - 0.13, -0.7);
    c.quadraticCurveTo(x, -0.95, x + 0.13, -0.7);
    c.closePath();
  });
}

// ── The house ─────────

const [WIDE, SHAFT, FLOORS, COLUMNS] = [1.24, 1.0, 3, 5];
const GROUP = WIDE * COLUMNS + SHAFT;

function flatBox(pen: Pen, flat: Flat, k: number) {
  const { look, wall, wood } = flat;
  const shade = deep(look, wall, 0.14);
  pen.flat(wall, -0.6, -1, 1.2, 1);
  for (let i = 0; i < 4; i++) pen.flat(shade, -0.6, -0.99 + i * 0.25, 1.2, 0.014);
  pen.flat(lerpColor(wall, near(look, 46, 0.7), 0.5), -0.6, -0.05, 1.2, 0.05);
  if (!flat.here) { // Nobody at home
    eggAt(pen, flat, 0, -0.06, -0.12, 0.09, -0.2);
    eggAt(pen, flat, 1, 0.12, -0.12, 0.09, 0.2);
    nest(pen, look, 0.03, 0, 0.3);
    curtains(pen, toneOf(flat, 1), 0.3);
  } else if (!flat.busy) {
    nest(pen, look, 0, 0, 0.4);
    pen.at(0, -0.03, HOME + 0.06, (p) => hen(p, flat.breed(0), { sits: true, mood: 'closed' }));
    curtains(pen, toneOf(flat, 1), 0.14);
  } else pen.clip((c) => c.rect(-0.6, -1, 1.2, 1), () => pen.at(0.03, 0, 1, (p) => FLATS[k](p, flat)));
  if (wrap(flat.serial, 3) === 0) pen.stroke(withAlpha(distinct(wall, [look.pale, look.ink], 60), 0.8), 0.012, (c) => { // Wire
    for (let i = 0; i < 12; i++) {
      c.moveTo(-0.6 + i * 0.1, 0);
      c.lineTo(-0.5 + i * 0.1, -0.17);
      c.moveTo(-0.5 + i * 0.1, 0);
      c.lineTo(-0.6 + i * 0.1, -0.17);
    }
    c.moveTo(-0.6, -0.17);
    c.lineTo(0.6, -0.17);
  });
  // Straw, and wire along the front
  for (let i = 0; i < 8; i++) pen.line(near(look, 46, 0.72), 0.014, [-0.58 + i * 0.155, -0.02], [-0.5 + i * 0.155, -0.07 + (i % 3) * 0.03]);
  pen.stroke(deep(look, wood, 0.35), 0.075, (c) => c.rect(-0.62, -1.0, 1.24, 1.0));
  pen.stroke(wood, 0.05, (c) => c.rect(-0.62, -1.0, 1.24, 1.0));
}

function fox(pen: Pen, flat: Flat) {
  const { look } = flat;
  const fur = distinct(flat.wall, [near(look, 22, 0.55), look.pale, look.ink], 60);
  const suit = distinct(fur, [near(look, 220, 0.34), ...flat.colors, look.pale], 80);
  const wear: Wear = { skin: fur, hair: fur, top: suit, low: suit, trim: look.pale, shoe: look.ink, style: 0, beard: 0, cut: 'trousers', cloth: 0, wide: 1, child: false, specs: false };
  drawPerson(pen, wear, posed({ hands: [[0.2, -0.64], [0.26, -0.6]], arms: [-1, -1], face: 0.7 }), {
    print: (p) => fill(p, { kind: 11, base: suit, a: light(look, suit, 0.4), b: look.pale, size: 0.05 }, [-0.3, -1, 0.3, 0]),
    tail: (t) => {
      t.limb(fur, [[-0.04, 0], [-0.24, 0.1], [-0.36, -0.08], [-0.3, -0.26]], [0.03, 0.08, 0.09, 0.02]);
      t.disc(look.pale, -0.31, -0.2, 0.035, 0.06, 0.2);
    },
    skull: (h) => {
      for (const k of [-1, 1]) {
        h.poly(fur, [[k * 0.95, -0.2], [k * 0.9, -1.45], [k * 0.15, -0.75]]);
        h.facet(look.ink, [k * 0.82, -0.75], [k * 0.86, -1.25], [k * 0.5, -0.9]);
      }
      h.blob(fur, [[0, -0.9], [0.8, -0.6], [1, 0.05], [0.7, 0.55], [0.85, 0.85], [-0.4, 0.75], [-0.95, 0.1], [-0.8, -0.6]]);
      h.blob(look.pale, [[0.25, 0.15], [0.95, 0.3], [1.35, 0.5], [0.8, 0.84], [-0.3, 0.68]], 0);
      h.disc(look.ink, 1.3, 0.46, 0.15, 0.13);
      for (const x of [-0.05, 0.62]) h.disc(look.ink, x, -0.06, 0.11, 0.15);
      h.arc(look.ink, 0.08, 0.7, 0.45, 0.26, 0.4, 1.9);
    },
    held: [null, (p) => {
      for (const s of [-1, 0, 1]) p.line(near(look, 130, 0.42), 0.02, [s * 0.02, 0.06], [s * 0.07, -0.12]);
      p.poly(look.pale, [[-0.08, -0.06], [0.08, -0.06], [0.02, 0.1], [-0.02, 0.1]]);
      for (const [i, [x, y]] of ([[-0.08, -0.12], [0.08, -0.12], [0, -0.18], [0, -0.09]] as const).entries()) flower(p, x, y, 0.065, toneOf(flat, i), look.pale);
    }],
  });
}

function entrance(pen: Pen, flat: Flat) {
  const { look } = flat;
  const door = toneOf(flat, 2);
  pen.flat(flat.wall, -0.6, -1, 1.2, 1);
  pen.box(look.pale, -0.02, -0.92, 0.56, 0.92, [0.28, 0.28, 0, 0]);
  pen.box(door, 0.03, -0.86, 0.46, 0.86, [0.23, 0.23, 0, 0]);
  pen.disc(near(look, 200, 0.75), 0.26, -0.62, 0.11, 0.11);
  pen.line(look.pale, 0.02, [0.26, -0.73], [0.26, -0.51]);
  pen.ball(near(look, 46, 0.7), 0.1, -0.36, 0.025);
  // Name plates with pictures: who lives here
  pen.box(look.pale, -0.54, -0.9, 0.44, 0.44, 0.02);
  for (let i = 0; i < 6; i++) {
    const [x, y] = [-0.44 + (i % 2) * 0.22, -0.82 + Math.floor(i / 2) * 0.14];
    if (i % 3 === 0) eggAt(pen, flat, i, x - 0.02, y + 0.005, 0.04);
    else if (i % 3 === 1) pen.poly(toneOf(flat, i), starDots(5, 0.05, 0.5, x - 0.02, y));
    else flower(pen, x - 0.02, y, 0.055, toneOf(flat, i), look.pale);
    pen.ball(near(look, 46, 0.7), x + 0.07, y, 0.018, 0.018, 0, 0.006);
  }
  pen.stroke(deep(look, flat.wood, 0.35), 0.075, (c) => c.rect(-0.62, -1.0, 1.24, 1.0));
  pen.stroke(flat.wood, 0.05, (c) => c.rect(-0.62, -1.0, 1.24, 1.0));
}

function shaft(pen: Pen, flat: Flat, sky: string, farmer: Outfit) {
  const { look, wood } = flat;
  const plank = light(look, wood, 0.3);
  pen.flat(deep(look, sky, 0.16), -SHAFT / 2, -FLOORS, SHAFT, FLOORS);
  for (let k = 0; k < FLOORS; k++) {
    const s = k % 2 ? -1 : 1;
    const [y0, y1] = [-k, -k - 0.98];
    pen.limb(plank, [[-s * 0.4, y0 - 0.02], [s * 0.4, y1]], [0.045]);
    for (let i = 1; i < 9; i++) {
      const [x, y] = between([-s * 0.4, y0 - 0.02], [s * 0.4, y1], i / 9);
      pen.line(deep(look, wood, 0.35), 0.022, [x - 0.035, y - 0.03], [x + 0.035, y + 0.03]);
    }
    pen.box(wood, s > 0 ? 0.24 : -0.52, y1 - 0.02, 0.28, 0.06, 0.01);
    if (k > 0) for (const t of k === 1 ? [0.36, 0.56, 0.74] : [0.5]) {
      const [x, y] = between([-s * 0.4, y0 - 0.02], [s * 0.4, y1], t);
      if (k === 1) chick(pen, x, y - 0.05, 0.25, flat.chickTone, { mirror: s < 0, hat: t > 0.7 ? toneOf(flat, 1) : undefined });
      else pen.at(x, y - 0.05, 0.6, (p) => hen(p, flat.breed(2), { mood: 'laugh' }), 0, s < 0);
    }
  }
  // The farmer comes for the eggs
  person(pen, flat, farmer, 0.02, 0, 0.98, { hands: [[-0.24, -0.62], [0.27, -0.58]], arms: [-1, -1], face: 0.4 }, {
    hat: (h) => drawHat(h, 'straw', near(look, 46, 0.7), toneOf(flat, 1)),
    held: [(p) => eggAt(p, flat, 4, 0, -0.07, 0.06), (p) => basket(p, flat)],
  }, { child: false, cut: 'trousers' });
}

function basket(pen: Pen, flat: Flat) {
  const { look } = flat;
  const straw = near(look, 36, 0.58);
  pen.arc(straw, 0.026, 0, 0.09, 0.09, Math.PI, TAU);
  for (const [i, x] of [-0.07, 0.02, 0.09].entries()) eggAt(pen, flat, i + 5, x, 0.08, 0.05);
  pen.poly(straw, [[-0.14, 0.1], [0.14, 0.1], [0.1, 0.24], [-0.1, 0.24]]);
  pen.line(deep(look, straw, 0.4), 0.014, [-0.12, 0.16], [0.12, 0.16]);
}

function person(pen: Pen, { look }: Flat, { wear, print }: Outfit, x: number, y: number, size: number, pose: Partial<Pose>, own: Partial<Extras>, change: Partial<Wear> = {}) {
  void look;
  pen.at(x, y, size, (p) => drawPerson(p, { ...wear, ...change }, posed(pose), { ...worn(print), ...own }), 0, false, pen.rim / size);
}

// scheme-mode: semantic — flats and curtains take the palette in turn, straw and wood come from its warm end, the sky from the background
export const chickenCoopFlats: PatternGenerator = {
  name: 'chicken-coop-flats',
  displayName: 'Chicken Coop Flats',
  description:
    'Hens live in a block of flats: one is always at the window, one has a goose as a lodger, somebody lays at night, the cock practises on the roof, and a fox with flowers reads the names at the door.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hens = getParam(options, paramDefs, 'hens');
    const houseLife = getParam(options, paramDefs, 'houseLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const order = mixed(FLATS.map((_, k) => k), forkRand(rand));
    const flatAt = forkPlaces(rand);
    const roofAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.28 * getParam(options, paramDefs, 'flatSize'), 66, 0.014);

    const colors = look.brights;
    const second = night ? pale : ink;
    const down = 4.22;
    const offY = 1.6 + (slideY - 0.5) * 1.2;
    const reach = halfX + 0.1;
    const wood = near(look, 28, night ? 0.46 : 0.54);
    const chickTone = near(look, 50, 0.82);
    for (const row of repeats(offY, down, halfY, 0.6)) {
      const base = offY + row * down;
      const sky = look.single ? lerpColor(bg, second, 0.06) : lerpColor(bg, colors[wrap(row + Math.floor(hueRoll * 9), colors.length)], night ? 0.14 : 0.24);
      pen.flat(sky, -reach, base + 0.24 - down, reach * 2, down);
      const from = (slideX + row * 0.43) * GROUP;
      const groups = repeats(from, GROUP, halfX, 1);
      const roof = base - FLOORS;
      const flatOf = (col: number, floor: number, wallRoll: number): Flat => {
        const own = rolls(flatAt(col, floor, row), 3);
        const serial = col + floor * 7 + row * 3;
        const tint = colors[wrap(col * 2 + floor * 3 + row + Math.floor(wallRoll * 3), colors.length)];
        const wall = look.single ? lerpColor(bg, second, 0.1 + wrap(col + floor, 3) * 0.09) : lerpColor(lerpColor(bg, pale, night ? 0 : 0.3), tint, night ? 0.3 : 0.42);
        return { look, colors, wall, wood, serial, breed: (k) => breedOf(look, colors, serial * 3 + k * 4 + Math.floor(own[0] * 2), wall), here: own[1] < hens, busy: own[2] < houseLife, chickTone };
      };
      for (const g of groups) {
        const left = from + g * GROUP;
        if (left > halfX + 1 || left + GROUP < -halfX - 1) continue;
        const own = rolls(roofAt(g, row), 4);
        pen.at(left, roof, 1, (p) => rooftop(p, flatOf(g * 5 + 2, 5, 0), sky, own));
        for (let c = 0; c < COLUMNS; c++) for (let f = 0; f < FLOORS; f++) {
          const x = left + (c + 0.5) * WIDE;
          if (x < -halfX - 0.8 || x > halfX + 0.8) continue;
          const col = g * COLUMNS + c;
          const flat = flatOf(col, f, own[0]);
          const scene = order[wrap(col + f * 6 + row * 4, order.length)];
          pen.at(x, base - f, 1, (p) => {
            if (f === 0 && c === 1) entrance(p, flat);
            else flatBox(p, flat, scene);
          });
        }
        pen.at(left + COLUMNS * WIDE + SHAFT / 2, base, 1, (p) => shaft(p, flatOf(g * COLUMNS + 40, 0, 0), sky, outfitOf(look, peopleAt(g, row, 0), deep(look, sky, 0.16), g)));
      }
      // Ground, and those who stand on it
      const ground = look.single ? lerpColor(bg, second, 0.2) : lerpColor(lerpColor(bg, near(look, 110, 0.5), 0.5), second, 0.06);
      pen.flat(ground, -reach, base + 0.02, reach * 2, 0.23);
      for (const i of repeats(0, 0.3, halfX)) pen.poly(deep(look, ground, 0.2), [[i * 0.3, base + 0.16], [i * 0.3 + 0.02, base + 0.07 + wrap(i, 3) * 0.02], [i * 0.3 + 0.05, base + 0.16]], 0);
      for (const g of groups) {
        const left = from + g * GROUP;
        const flat = flatOf(g * COLUMNS + 1, 0, 0);
        pen.at(left, base + 0.09, 1, (p) => {
          p.at(WIDE * 1.5 - 0.42, 0, 0.98, (q) => fox(q, flat));
          for (const [i, x] of [0.3, 3.05, 4.5, 5.75].entries()) chick(p, x, 0.02, 0.26, chickTone, { mirror: i % 2 > 0, hat: i === 1 ? toneOf(flat, i) : undefined });
          person(p, flat, outfitOf(look, peopleAt(g, row, 1), flat.wall, g + 2), WIDE * 2 + 0.02, 0, 0.72, { hands: [[-0.15, -0.44], [0.2, -0.46]], face: 0.4 }, { held: [null, (h) => basket(h, flat)], mood: 'laugh' }, { child: true, beard: 0 });
          person(p, flat, outfitOf(look, peopleAt(g, row, 2), flat.wall, g + 4), WIDE * 4 + 0.02, 0, 0.9, { hands: [[-0.26, -0.56], [0.14, -0.5]], arms: [-1, -1], face: -0.4, nod: -0.05 }, {
            mood: 'open',
            hat: (h) => drawHat(h, 'scarf', toneOf(flat, 3), pale),
            held: [(h) => {
              for (const [dx, dy] of [[-0.03, 0.08], [-0.08, 0.16], [0.0, 0.2], [-0.05, 0.3], [-0.12, 0.38], [-0.02, 0.44]]) h.disc(near(look, 46, 0.72), dx, dy, 0.014);
            }, (h) => h.poly(near(look, 36, 0.58), [[-0.08, -0.02], [0.08, -0.02], [0.06, 0.14], [-0.06, 0.14]])],
          }, { child: false, beard: 0, cut: 'dress' });
        });
      }
      // Feathers in the air
      for (const i of repeats(slideX, 1.35, halfX)) {
        const [dx, dy, t, tone] = rolls(roofAt(i, row, 7), 4);
        pen.at((i + slideX + dx * 0.7) * 1.35, roof - 0.15 - dy * 0.75, 0.12, (p) => {
          p.blob(tone < 0.5 ? pale : pick(colors, tone * 2 - 1), [[0, -1], [0.34, -0.2], [0.2, 0.6], [0, 0.8], [-0.24, 0.5], [-0.3, -0.3]]);
          p.line(ink, 0.08, [0, -0.6], [0, 1.1]);
        }, t * 5, false, 0.1);
      }
    }
    ctx.restore();
  },
};

function rooftop(pen: Pen, flat: Flat, sky: string, own: number[]) {
  const { look, wood } = flat;
  const far = GROUP;
  const sun = lerpColor(near(look, 48, 0.85), sky, 0.25);
  pen.disc(sun, 3.1, -0.42, 0.62);
  // Washing: warm things for eggs and chicks
  const line = distinct(sky, [look.ink, look.pale], 60);
  for (const x of [0.5, 2.1]) pen.box(wood, x - 0.025, -0.78, 0.05, 0.8);
  pen.curve(line, 0.016, [[0.5, -0.74], [1.3, -0.62], [2.1, -0.74]]);
  for (let i = 0; i < 6; i++) {
    const x = 0.68 + i * 0.25;
    const y = -0.735 + Math.sin(((x - 0.5) / 1.6) * Math.PI) * 0.11;
    const tone = distinct(sky, [flat.colors[wrap(i + flat.serial, flat.colors.length)], ...flat.colors, look.pale], 70);
    if (i % 3 === 0) pen.poly(tone, [[x - 0.07, y], [x + 0.03, y], [x + 0.03, y + 0.2], [x + 0.13, y + 0.24], [x + 0.11, y + 0.31], [x - 0.07, y + 0.27]]);
    else if (i % 3 === 1) {
      const trace = (c: Ctx) => c.rect(x - 0.1, y, 0.2, 0.3);
      pen.form(tone, trace);
      pen.clip(trace, () => fill(pen, printOf(look, flat.colors, tone, PRINTS[wrap(i * 2, 10)], own[1], 0.07), [x - 0.1, y, x + 0.1, y + 0.3]));
    } else pen.form(tone, (c) => {
      c.moveTo(x - 0.08, y);
      c.lineTo(x + 0.08, y);
      c.arc(x, y + 0.08, 0.085, 0, Math.PI);
      c.closePath();
    });
  }
  // The cock practises
  const breed: Breed = { ...breedOf(look, flat.colors, 7, sky), comb: 'saw', plume: distinct(sun, [near(look, 5, 0.42), look.ink, look.pale], 70), print: null, neck: near(look, 40, 0.64), wing: near(look, 215, 0.36), tail: near(look, 5, 0.36), wide: 0.94 };
  pen.at(3.0, -0.04, 0.82, (p) => hen(p, breed, { cock: true, mood: 'open', nod: -0.35 }), -0.05);
  pen.line(line, 0.03, [3.72, -0.04], [3.72, -0.46]);
  for (const s of [-1, 1]) pen.line(line, 0.03, [3.72, -0.12], [3.72 + s * 0.12, -0.03]);
  pen.poly(look.pale, [[3.56, -0.72], [3.86, -0.68], [3.9, -0.4], [3.6, -0.42]]);
  for (const k of [0, 1]) note(pen, 3.66 + k * 0.12, -0.49 + k * 0.01, 0.15, look.ink);
  const tones = [0, 1, 2].map((k) => distinct(sky, [flat.colors[wrap(k, flat.colors.length)], look.ink, look.pale], 90));
  note(pen, 3.4, -0.82, 0.2, tones[0], true, 0.1);
  note(pen, 4.08, -0.78, 0.19, tones[1], false, -0.1);
  note(pen, 4.34, -0.6, 0.16, tones[2], true, 0.12);
  // Chimney, and a vane with a hen that points at the weather
  pen.box(near(look, 10, 0.45), 4.75, -0.5, 0.24, 0.5, 0.01);
  pen.box(deep(look, near(look, 10, 0.45), 0.2), 4.71, -0.56, 0.32, 0.08, 0.01);
  for (const [x, y, r] of [[4.9, -0.68, 0.07], [5.0, -0.8, 0.09], [5.16, -0.9, 0.1]]) pen.disc(lerpColor(sky, look.pale, 0.55), x, y, r);
  pen.line(line, 0.026, [5.7, 0], [5.7, -0.6]);
  pen.poly(tones[1], [[5.42, -0.45], [5.94, -0.45], [5.94, -0.51], [6.06, -0.42], [5.94, -0.34], [5.94, -0.4], [5.42, -0.4]]);
  pen.at(5.68, -0.5, 0.34, (p) => p.blob(tones[0], [[0.12, -0.98], [0.28, -1.03], [0.5, -0.86], [0.42, -0.68], [0.47, -0.44], [0.3, -0.18], [0, -0.1], [-0.3, -0.17], [-0.7, -0.9], [-0.46, -0.68], [-0.24, -0.6], [0.08, -0.82]]), 0, false, 0.04);
  // The edge of the roof
  pen.box(deep(look, wood, 0.15), -0.08, -0.05, far + 0.02, 0.1, 0.01);
  for (let i = 0; i < 24; i++) pen.form(i % 2 ? near(look, 10, 0.45) : light(look, near(look, 10, 0.45), 0.25), (c) => {
    c.rect(-0.02 + i * (far / 24), -0.02, far / 24, 0.06);
    c.arc(-0.02 + (i + 0.5) * (far / 24), 0.04, far / 48, 0, Math.PI);
  }, 0.008);
}
