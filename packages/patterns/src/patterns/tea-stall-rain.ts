import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stallSize', label: 'Stall Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rain', label: 'Rain', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** Five petals around a middle */
function flower(pen: Pen, x: number, y: number, r: number, color: string, middle: string) {
  for (let k = 0; k < 5; k++) pen.ball(color, ...polar(r * 0.58, k * 1.257 - 1.57, x, y), r * 0.42, r * 0.42, 0, pen.rim * 0.7);
  pen.disc(middle, x, y, r * 0.34);
}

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

const WALK = posed({ hip: [0, -0.48], neck: [0.015, -0.81], feet: [[-0.16, 0], [0.15, 0]], legs: [-1, -1], face: 0.6, arms: [1, 1], hands: [[-0.17, -0.55], [0.18, -0.58]] });

interface Street {
  look: Look;
  colors: readonly string[];
  /** Cool colour of the wet street, and the warm one under the roofs */
  cool: string;
  warm: string;
  tea: string;
  water: string;
  serial: number;
  someone: (k: number) => Outfit;
  here: (k: number) => boolean;
}

const toneOf = ({ look, colors, serial }: Street, k: number, behind: string) => distinct(behind, [colors[wrap(serial + k, colors.length)], ...colors, look.pale, look.ink], 85);
const HATS: readonly HatKind[] = ['none', 'wrap', 'scarf', 'none', 'cap', 'wrap', 'none', 'scarf'];

interface Own extends Partial<Extras> {
  size?: number;
  change?: Partial<Wear>;
  hatKind?: HatKind;
  mirror?: boolean;
}

function person(pen: Pen, street: Street, k: number, x: number, y: number, pose: Partial<Pose>, own: Own = {}, base: Pose = STAND) {
  const { look, serial } = street;
  const { wear, print } = street.someone(k);
  const size = own.size ?? 1;
  const kind = own.hatKind ?? HATS[wrap(serial * 3 + k, HATS.length)];
  const cloth = distinct(wear.top, [street.colors[wrap(serial + k * 2, street.colors.length)], look.pale], 60);
  pen.at(x, y, size, (p) => drawPerson(p, { ...wear, child: false, ...own.change }, posed(pose, base), {
    ...worn(print),
    hat: (h) => drawHat(h, kind, cloth, distinct(cloth, [look.pale, look.ink], 60), 0.06),
    ...own,
  }), 0, own.mirror, pen.rim / size);
}

/** A small glass of tea, standing at zero */
function glass(pen: Pen, { look, tea }: Street, x = 0, y = 0, s = 1) {
  pen.at(x, y, s, (p) => {
    p.poly(look.pale, [[-0.045, -0.13], [0.045, -0.13], [0.034, 0], [-0.034, 0]], 0.012);
    p.facet(tea, [-0.034, -0.095], [0.034, -0.095], [0.026, -0.01], [-0.026, -0.01]);
  }, 0, false, pen.rim / s);
}

function steam(pen: Pen, color: string, x: number, y: number, s = 1) {
  for (const k of [-1, 1]) pen.curve(color, 0.022 * s, [[x + k * 0.03 * s, y], [x + k * 0.03 * s + 0.03 * s, y - 0.07 * s], [x + k * 0.03 * s - 0.02 * s, y - 0.14 * s], [x + k * 0.03 * s + 0.02 * s, y - 0.21 * s]]);
}

const drinks = (street: Street): NonNullable<Own['held']> => [null, (p) => {
  glass(p, street, 0.02, 0.03, 0.95);
  steam(p, withAlpha(street.look.pale, 0.85), 0.02, -0.13, 0.7);
}];

/** Tea in one long arc, with light on it */
function pour(pen: Pen, { look, tea }: Street, from: Dot, top: Dot, to: Dot) {
  const trace = (c: Ctx) => {
    c.moveTo(...from);
    c.quadraticCurveTo(...top, ...to);
  };
  pen.stroke(deep(look, tea, 0.55), 0.062, trace);
  pen.stroke(tea, 0.042, trace);
  pen.stroke(light(look, tea, 0.55), 0.012, trace);
}

function kettle(pen: Pen, { look }: Street, x: number, y: number, s: number, color: string, turn = 0) {
  pen.at(x, y, s, (p) => {
    p.stroke(look.ink, 0.05, (c) => c.arc(0, -0.2, 0.17, Math.PI, TAU));
    p.limb(color, [[0.14, -0.08], [0.28, -0.16], [0.36, -0.27]], [0.05, 0.035, 0.025]);
    p.form(color, (c) => {
      c.moveTo(-0.16, -0.24);
      c.lineTo(0.16, -0.24);
      c.quadraticCurveTo(0.3, 0, 0.16, 0.04);
      c.lineTo(-0.16, 0.04);
      c.quadraticCurveTo(-0.3, 0, -0.16, -0.24);
    });
    p.disc(light(look, color, 0.6), -0.12, -0.1, 0.03, 0.07);
    p.ball(look.ink, 0, -0.27, 0.035);
  }, turn, false, pen.rim / s);
}

function umbrella(pen: Pen, street: Street, x: number, y: number, r: number, color: string, turn = 0, stick = 0.55) {
  const { look } = street;
  pen.at(x, y, 1, (p) => {
    p.line(look.ink, 0.026, [0, -r * 0.8], [0, stick - 0.04]);
    p.arc(look.ink, 0.026, 0.035, stick - 0.04, 0.035, 0, Math.PI);
    const other = distinct(color, [look.pale, look.ink], 60);
    for (let i = 0; i < 6; i++) p.form(i % 2 ? other : color, (c) => {
      const [a, b] = [-1 + i / 3, -1 + (i + 1) / 3];
      c.moveTo(0, -r * 0.86);
      c.quadraticCurveTo(a * r * 0.8, -r * 0.72, a * r, 0);
      c.quadraticCurveTo(((a + b) / 2) * r, -r * 0.17, b * r, 0);
      c.quadraticCurveTo(b * r * 0.8, -r * 0.72, 0, -r * 0.86);
    });
    p.ball(look.ink, 0, -r * 0.9, 0.025);
  }, turn);
}

function radio(pen: Pen, street: Street, x: number, y: number, s: number) {
  const { look } = street;
  const color = toneOf(street, 3, street.warm);
  pen.at(x, y, s, (p) => {
    p.line(look.ink, 0.024, [0.2, -0.36], [0.36, -0.66]);
    p.arc(look.ink, 0.034, 0, -0.34, 0.12, Math.PI, TAU);
    p.box(color, -0.3, -0.36, 0.6, 0.36, 0.05);
    p.ball(look.pale, -0.13, -0.18, 0.115);
    for (const r of [0.075, 0.035]) p.arc(look.ink, 0.018, -0.13, -0.18, r, 0, TAU);
    p.flat(look.pale, 0.05, -0.29, 0.19, 0.09, 0.02);
    p.line(near(look, 5, 0.46), 0.02, [0.13, -0.28], [0.13, -0.21]);
    for (const k of [0.09, 0.2]) p.ball(look.pale, k, -0.1, 0.035, 0.035, 0, 0.012);
  }, 0, false, pen.rim / s);
}

// ── Large guests ─────────

/** Looks right, 1.3 long, back at 0.95 */
function cow(pen: Pen, street: Street) {
  const { look } = street;
  const hide = distinct(street.warm, [look.pale, look.ink], 30);
  const patch = distinct(hide, [near(look, 22, 0.42), look.ink, look.pale], 80);
  const pink = near(look, 8, 0.66);
  for (const [x, far] of [[-0.38, 1], [0.3, 1], [-0.52, 0], [0.42, 0]] as const) {
    pen.limb(far ? deep(look, hide, 0.2) : hide, [[x, -0.5], [x + 0.01, -0.25], [x, -0.05]], [0.09, 0.058, 0.05]);
    pen.box(look.ink, x - 0.06, -0.07, 0.12, 0.07, 0.02);
  }
  pen.limb(hide, [[-0.62, -0.8], [-0.73, -0.6], [-0.7, -0.38]], [0.025, 0.02, 0.018]);
  pen.ball(patch, -0.7, -0.33, 0.045, 0.08);
  const body: Dot[] = [[-0.6, -0.9], [-0.2, -0.93], [0.1, -0.88], [0.46, -0.98], [0.62, -0.7], [0.5, -0.4], [0, -0.3], [-0.45, -0.36], [-0.68, -0.6]];
  pen.blob(hide, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.blob(patch, [[-0.5, -1], [-0.2, -1], [-0.16, -0.7], [-0.4, -0.58], [-0.6, -0.74]], 0);
    pen.blob(patch, [[0.12, -0.6], [0.36, -0.66], [0.4, -0.4], [0.16, -0.32]], 0);
  });
  pen.at(0.68, -0.98, 0.24, (h) => {
    for (const k of [-1, 1]) {
      h.limb(look.pale, [[k * 0.45, -0.75], [k * 0.95, -1.05], [k * 0.9, -1.55]], [0.17, 0.13, 0.04]);
      h.blob(hide, [[k * 0.6, -0.5], [k * 1.3, -0.75], [k * 1.5, -0.35], [k * 0.75, -0.15]]);
    }
    h.blob(hide, [[0, -0.95], [0.72, -0.7], [0.7, 0.1], [0.52, 0.85], [0, 1.1], [-0.52, 0.85], [-0.7, 0.1], [-0.72, -0.7]]);
    h.blob(patch, [[0.1, -0.85], [0.66, -0.66], [0.62, 0], [0.3, 0.12]], 0);
    h.ball(pink, 0, 0.8, 0.62, 0.4);
    for (const k of [-1, 1]) {
      h.disc(look.ink, k * 0.22, 0.74, 0.08, 0.11);
      h.disc(k > 0 ? look.pale : hide, k * 0.36, -0.14, 0.2, 0.22);
      h.disc(look.ink, k * 0.36, -0.1, 0.11, 0.15);
    }
    h.arc(look.ink, 0.07, 0, 0.8, 0.24, 0.3, Math.PI - 0.3);
  }, 0, false, pen.rim / 0.24);
  for (let i = 0; i < 7; i++) flower(pen, ...polar(0.27, 0.5 + i * 0.36, 0.62, -0.78), 0.062, toneOf(street, i, hide), look.pale);
}

/** Looks left, holds an umbrella with its trunk */
function elephant(pen: Pen, street: Street) {
  const { look, water, cool } = street;
  const hide = distinct(cool, [near(look, 230, 0.62), near(look, 230, 0.4), look.pale, look.ink], 45);
  const dark = deep(look, hide, 0.2);
  for (const [x, far] of [[-0.28, 1], [0.42, 1], [-0.42, 0], [0.56, 0]] as const) {
    pen.limb(far ? dark : hide, [[x, -0.6], [x, -0.1]], [0.15, 0.125]);
    if (!far) for (const k of [-0.07, 0, 0.07]) pen.disc(look.pale, x + k, -0.02, 0.028, 0.03);
  }
  pen.limb(dark, [[0.7, -0.95], [0.84, -0.7], [0.82, -0.5]], [0.03, 0.022, 0.03]);
  pen.blob(hide, [[-0.5, -1.05], [0, -1.32], [0.5, -1.22], [0.78, -0.9], [0.72, -0.5], [0.3, -0.34], [-0.3, -0.36], [-0.58, -0.6]]);
  const cloth = toneOf(street, 1, hide);
  const saddle = (c: Ctx) => {
    c.moveTo(-0.18, -1.31);
    c.quadraticCurveTo(0.16, -1.38, 0.5, -1.25);
    c.lineTo(0.52, -0.66);
    c.quadraticCurveTo(0.16, -0.56, -0.2, -0.66);
    c.closePath();
  };
  pen.form(cloth, saddle);
  pen.clip(saddle, () => {
    fill(pen, printOf(look, street.colors, cloth, PRINTS[wrap(street.serial, 8)], 0.3, 0.16), [-0.25, -1.4, 0.6, -0.5]);
    pen.stroke(near(look, 46, 0.72), 0.12, saddle);
  });
  for (let i = 0; i < 6; i++) pen.ball(near(look, 46, 0.72), -0.17 + i * 0.136, -0.6 + Math.abs(i - 2.5) * -0.015, 0.035);
  // The trunk goes up
  pen.limb(hide, [[-0.72, -0.98], [-0.98, -0.82], [-1.12, -1.0], [-1.08, -1.22], [-1.16, -1.3]], [0.16, 0.11, 0.08, 0.06, 0.045]);
  pen.blob(hide, [[-0.6, -1.42], [-0.38, -1.2], [-0.42, -0.9], [-0.64, -0.76], [-0.86, -0.88], [-0.9, -1.16], [-0.8, -1.38]]);
  pen.limb(look.pale, [[-0.76, -0.8], [-0.86, -0.68], [-0.98, -0.66]], [0.035, 0.03, 0.012]);
  pen.blob(deep(look, hide, 0.12), [[-0.52, -1.3], [-0.24, -1.32], [-0.12, -1.02], [-0.24, -0.74], [-0.44, -0.82], [-0.54, -1.04]]);
  pen.arc(look.ink, 0.024, -0.72, -1.1, 0.045, 0.1, Math.PI - 0.1);
  for (const [x, y] of [[-0.62, -1.3], [-0.72, -1.27], [-0.52, -1.32]]) pen.ball(near(look, 46, 0.72), x, y, 0.035);
  for (const [x, y] of [[-0.3, -0.62], [-0.12, -0.42], [0.2, -0.42], [0.6, -0.7], [-0.58, -0.62], [0.34, -0.28], [-0.05, -0.24]]) pen.blob(light(look, water, 0.4), [[x, y - 0.07], [x + 0.03, y + 0.01], [x, y + 0.035], [x - 0.03, y + 0.01]], 0.008);
}

// ── Stalls ─────────

const EAVE = -1.52;

/** The hut around zero, 2.9 wide. `behind` and `before` are what stands in it and at its counter. */
function stall(pen: Pen, street: Street, behind: (pen: Pen) => void, before: (pen: Pen) => void) {
  const { look, warm, colors, serial } = street;
  const wood = near(look, 26, 0.42);
  pen.flat(warm, -1.4, EAVE, 2.8, -EAVE);
  const glow = lerpColor(warm, near(look, 48, 0.88), 0.55);
  for (const x of [-0.95, 0.95]) pen.disc(glow, x, -1.18, 0.36);
  // Shelf with glasses and tins
  pen.flat(wood, -0.56, -1.12, 1.12, 0.035);
  for (let i = 0; i < 8; i++) {
    const x = -0.48 + i * 0.137;
    if (wrap(i + serial, 3)) pen.box(toneOf(street, i, warm), x - 0.045, -1.27, 0.09, 0.15, 0.01, 0.01);
    else glass(pen, street, x, -1.12, 0.9);
  }
  behind(pen);
  // Counter
  const cloth = toneOf(street, 2, warm);
  const front = (c: Ctx) => c.rect(-0.52, -0.5, 1.04, 0.5);
  pen.form(cloth, front);
  pen.clip(front, () => fill(pen, printOf(look, colors, cloth, PRINTS[wrap(serial * 3, 10)], 0.4, 0.15), [-0.52, -0.5, 0.52, 0]));
  pen.box(wood, -0.6, -0.56, 1.2, 0.07, 0.01);
  before(pen);
  for (const x of [-1.38, 1.38]) pen.limb(wood, [[x, 0], [x, EAVE - 0.05]], [0.035]);
  // Lamps
  for (const x of [-0.95, 0.95]) {
    pen.line(look.ink, 0.014, [x, EAVE], [x, EAVE + 0.16]);
    pen.ball(near(look, 48, 0.88), x, EAVE + 0.27, 0.065, 0.08);
    pen.box(look.ink, x - 0.05, EAVE + 0.15, 0.1, 0.05, 0.01, 0);
  }
  // Roof out of patches
  const roof: Dot[] = [[-1.58, EAVE + 0.04], [-1.18, EAVE - 0.42], [1.18, EAVE - 0.42], [1.58, EAVE + 0.04]];
  const trace = (c: Ctx) => {
    for (const dot of roof) c.lineTo(...dot);
    c.closePath();
  };
  const plain = toneOf(street, 0, street.cool);
  pen.form(plain, trace);
  pen.clip(trace, () => {
    for (let i = 0; i < 7; i++) {
      const [x0, x1] = [-1.6 + i * 0.457, -1.6 + (i + 1) * 0.457];
      const y = EAVE - 0.18 - wrap(i * 3 + serial, 4) * 0.03;
      const [a, b] = [toneOf(street, i, plain), toneOf(street, i + 2, street.cool)];
      const patch = (print: Print, area: Area) => pen.clip((c) => c.rect(area[0], area[1], area[2] - area[0], area[3] - area[1]), () => fill(pen, print, area));
      patch(printOf(look, colors, a, PRINTS[wrap(i * 3 + serial, 12)], 0.3, 0.13), [x0, y, x1, EAVE + 0.1]);
      if (i % 2) patch(printOf(look, colors, b, PRINTS[wrap(i * 5 + serial + 2, 12)], 0.7, 0.12), [x0, EAVE - 0.5, x1, y]);
      else pen.flat(b, x0, EAVE - 0.5, x1 - x0, y - EAVE + 0.5);
      pen.line(look.ink, 0.014, [x0, y], [x1, y]);
      pen.line(look.ink, 0.014, [x1, EAVE - 0.5], [x1, EAVE + 0.1]);
    }
  });
  pen.stroke(deep(look, plain, 0.7), 0.02, trace);
  for (let i = 0; i < 12; i++) pen.form(i % 2 ? look.pale : plain, (c) => {
    const w = 3.16 / 12;
    c.moveTo(-1.58 + i * w, EAVE + 0.03);
    c.lineTo(-1.58 + (i + 1) * w, EAVE + 0.03);
    c.arc(-1.58 + (i + 0.5) * w, EAVE + 0.03, w / 2, 0, Math.PI);
    c.closePath();
  });
  // Water runs off the corners
  for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(light(look, street.water, 0.4), 0.02, [s * (1.6 + k * 0.07), EAVE + 0.12 + k * 0.1], [s * (1.6 + k * 0.07), EAVE + 0.4 + k * 0.32]);
}

interface Scene {
  wide: number;
  roof?: boolean;
  /** Nothing keeps the rain off */
  wet?: boolean;
  draw: (pen: Pen, street: Street) => void;
}

const KID: Partial<Wear> = { child: true, beard: 0 };
const SCENES: readonly Scene[] = [
  { wide: 3.35, roof: true, draw: (pen, street) => { // From very high
    const { look } = street;
    stall(pen, street, (p) => {
      person(p, street, 0, -0.26, -0.16, { hands: [[-0.15, -0.46], [0.24, -1.0]], arms: [1, 1], face: -0.3, nod: -0.06 }, { mood: 'laugh', hatKind: 'wrap', change: { beard: 1, cut: 'trousers' }, held: [null, (h) => kettle(h, street, 0.04, 0.03, 0.62, near(look, 46, 0.66), 0.6)] });
    }, (p) => {
      if (street.here(1)) person(p, street, 1, -0.78, 0, { hands: [[-0.13, -0.5], [0.12, -0.64]], arms: [1, -1], face: 0.5 }, { held: drinks(street) });
      if (street.here(2)) person(p, street, 2, -1.12, 0.03, { hands: [[-0.14, -0.46], [0.13, -0.64]], arms: [1, -1], face: 0.3 }, { size: 0.72, change: KID, mood: 'open', held: drinks(street) });
      if (street.here(3)) person(p, street, 3, 0.86, 0, { hands: [[-0.12, -0.64], [0.14, -0.46]], arms: [1, -1], face: -0.5 }, { held: [drinks(street)[1], null] });
      if (street.here(4)) person(p, street, 4, 1.18, 0.04, { hands: [[-0.12, -0.62], [0.13, -0.5]], face: -0.3 }, { size: 0.86, mood: 'closed', change: { cut: 'dress', beard: 0 }, held: [drinks(street)[1], null] });
      glass(p, street, 0.44, -0.55, 1.3);
      pour(p, street, [0.28, -1.16], [0.62, -1.42], [0.44, -0.64]);
      steam(p, withAlpha(look.pale, 0.85), 0.36, -0.74);
      for (const x of [-0.08, 0.04, 0.16]) glass(p, street, x, -0.55, 0.95);
      if (street.here(5)) person(p, street, 5, -0.36, 0.06, { hands: [[-0.13, -0.46], [0.2, -0.66]], arms: [1, -1], face: 0.4, nod: -0.1 }, { size: 0.62, change: KID, mood: 'open' });
    });
  } },
  { wide: 3.45, roof: true, draw: (pen, street) => { // Half of the roof is for the cow
    const { look } = street;
    stall(pen, street, (p) => {
      person(p, street, 0, -0.34, -0.1, { hands: [[-0.26, -0.62], [0.2, -0.56]], arms: [-1, -1], face: 0.6 }, { mood: 'calm', hatKind: 'scarf', change: { cut: 'dress', beard: 0 }, held: [(h) => kettle(h, street, -0.03, 0.03, 0.55, toneOf(street, 4, street.warm)), (h) => glass(h, street, 0.02, 0.03)] });
      if (street.here(1)) person(p, street, 1, 0.24, -0.06, { hands: [[-0.14, -0.5], [0.14, -0.5]], face: 0.4 }, { mood: 'sour', size: 0.98 });
      if (street.here(2)) person(p, street, 2, 0.74, -0.1, { hands: [[-0.14, -0.5], [0.14, -0.5]], face: -0.4 }, { mood: 'open', size: 1.02 });
    }, (p) => {
      p.disc(withAlpha(look.ink, 0.2), 0.62, 0.05, 0.75, 0.04);
      p.at(0.46, 0.05, 1, (q) => cow(q, street));
      if (street.here(3)) person(p, street, 3, -0.8, 0, { hands: [[-0.13, -0.46], [0.12, -0.64]], arms: [1, -1], face: 0.4 }, { held: drinks(street) });
      if (street.here(4)) person(p, street, 4, -1.14, 0.03, { hands: [[-0.13, -0.5], [0.1, -0.64]], arms: [1, -1], face: 0.5 }, { size: 0.9, mood: 'closed', change: { cut: 'dress', beard: 0, hair: lerpColor(look.pale, look.ink, 0.15), style: 1 }, hatKind: 'none', held: drinks(street) });
      if (street.here(5)) person(p, street, 5, -0.36, 0.07, { hands: [[-0.14, -0.44], [0.24, -0.7]], arms: [1, -1], face: 0.6 }, { size: 0.64, change: KID, mood: 'laugh', held: [null, (h) => sprig(h, 0, 0.02, 0.2, 0.7, near(look, 130, 0.46), 5)] });
    });
  } },
  { wide: 3.35, roof: true, draw: (pen, street) => { // The radio plays for everybody
    const { look, warm } = street;
    stall(pen, street, (p) => {
      person(p, street, 0, 0.18, -0.12, { hands: [[-0.22, -0.92], [0.25, -0.94]], arms: [-1, 1], face: -0.3, nod: 0.12 }, { mood: 'laugh', hatKind: 'cap', change: { beard: 2, cut: 'trousers' }, held: [(h) => glass(h, street, 0, 0.0), (h) => glass(h, street, 0, 0.0)] });
    }, (p) => {
      radio(p, street, -0.26, -0.56, 0.8);
      const tone = distinct(warm, [near(look, 5, 0.42), look.ink, look.pale], 90);
      note(p, -0.5, -1.02, 0.2, tone, true, -0.1);
      note(p, -0.22, -1.28, 0.17, tone);
      if (street.here(1)) person(p, street, 1, -0.84, 0, { hands: [[-0.24, -0.96], [0.25, -0.7]], arms: [-1, 1], face: 0.5, nod: 0.12, feet: [[-0.1, 0], [0.17, -0.07]], legs: [-1, -1] }, { mood: 'laugh' });
      if (street.here(2)) person(p, street, 2, -1.2, 0.04, { hands: [[-0.2, -0.7], [0.2, -0.9]], arms: [-1, 1], face: 0.4, nod: -0.1 }, { size: 0.66, change: KID, mood: 'laugh' });
      if (street.here(3)) person(p, street, 3, 0.8, 0, { hands: [[-0.24, -0.72], [0.2, -0.96]], arms: [-1, 1], face: -0.5, nod: -0.1, feet: [[-0.16, -0.06], [0.08, 0]], legs: [1, 1] }, { mood: 'open', change: { cut: 'dress', beard: 0 } });
      if (street.here(4)) person(p, street, 4, 1.17, 0.03, { hands: [[-0.12, -0.64], [0.14, -0.46]], arms: [1, -1], face: -0.4 }, { size: 0.92, mood: 'closed', change: { beard: 2, cut: 'coat', hair: lerpColor(look.pale, look.ink, 0.15) }, held: [drinks(street)[1], null] });
      glass(p, street, 0.42, -0.55, 0.95);
    });
  } },
  { wide: 1.75, wet: true, draw: (pen, street) => { // A bucket is a hat
    const { look, cool } = street;
    const frame = toneOf(street, 1, cool);
    for (const x of [-0.42, 0.42]) {
      pen.stroke(look.ink, 0.05, (c) => c.arc(x, -0.25, 0.23, 0, TAU));
      pen.stroke(lerpColor(look.ink, look.pale, 0.6), 0.014, (c) => {
        for (let i = 0; i < 8; i++) {
          c.moveTo(x, -0.25);
          c.lineTo(...polar(0.21, (i / 8) * TAU, x, -0.25));
        }
      });
    }
    const tin = lerpColor(look.ink, look.pale, 0.72);
    person(pen, street, 0, -0.08, 0, { hip: [-0.05, -0.66], neck: [0.07, -0.96], hands: [[0.32, -0.78], [0.35, -0.74]], arms: [-1, -1], feet: [[-0.02, -0.18], [0.12, -0.3]], legs: [-1, -1], face: 0.7 }, { mood: 'smile', change: { cut: 'trousers' }, hat: (h) => {
      h.poly(tin, [[-1.15, -0.25], [1.2, -0.25], [0.86, -1.75], [-0.8, -1.75]]);
      h.line(look.ink, 0.1, [-1.06, -0.6], [1.12, -0.6]);
      h.stroke(look.ink, 0.1, (c) => c.arc(0.04, -0.3, 1.1, 0.35, Math.PI - 0.35));
    } });
    pen.limb(frame, [[-0.42, -0.25], [-0.02, -0.24], [0.3, -0.62]], [0.02], 0.012);
    pen.limb(frame, [[-0.02, -0.24], [-0.14, -0.62], [0.3, -0.62]], [0.018], 0.012);
    pen.limb(frame, [[0.42, -0.25], [0.28, -0.74], [0.18, -0.78]], [0.018], 0.012);
    for (const [x, y] of [[-0.72, -0.12], [-0.8, -0.24], [-0.68, -0.32], [0.72, -0.08]]) pen.blob(light(look, street.water, 0.4), [[x - 0.05, y], [x, y - 0.03], [x + 0.05, y + 0.02], [x, y + 0.03]], 0.008);
  } },
  { wide: 2.75, draw: (pen, street) => { // The bride waits, the elephant is wet
    const { look } = street;
    pen.disc(withAlpha(look.ink, 0.2), 0.45, 0.02, 0.9, 0.05);
    pen.at(0.52, 0, 1, (p) => elephant(p, street));
    const red = near(look, 2, 0.42);
    const gold = near(look, 46, 0.74);
    person(pen, street, 0, -0.88, 0.02, { hands: [[-0.1, -0.56], [0.1, -0.56]], arms: [1, -1], face: 0.3 }, { mood: 'calm', change: { cut: 'dress', top: red, low: red, trim: gold, beard: 0, style: 2, specs: false, wide: 1.25 }, print: (p) => fill(p, { kind: 10, base: red, a: gold, b: look.pale, size: 0.11 }, [-0.45, -1, 0.45, 0]), hat: (h) => {
      drawHat(h, 'scarf', red, gold);
      h.ball(gold, 0.08, -0.52, 0.14, 0.18, 0, 0.05);
    }, held: [null, (p) => {
      for (const [i, [x, y]] of ([[-0.13, -0.05], [-0.05, -0.1], [-0.09, 0.03]] as const).entries()) flower(p, x, y, 0.06, toneOf(street, i + 1, red), look.pale);
    }] });
    umbrella(pen, street, -0.72, -1.25, 0.46, toneOf(street, 2, street.cool), -0.08, 0.05);
  } },
  { wide: 1.35, draw: (pen, street) => { // Two under one umbrella
    person(pen, street, 0, -0.2, 0, { hands: [[-0.14, -0.48], [0.17, -0.66]], arms: [1, -1], face: 0.4 }, { mood: 'closed' });
    person(pen, street, 1, 0.24, 0.02, { hands: [[-0.17, -0.64], [0.15, -0.48]], arms: [1, -1], face: -0.4 }, { mood: 'smile', size: 0.94, change: { cut: 'dress', beard: 0 } });
    umbrella(pen, street, 0.02, -1.12, 0.62, toneOf(street, 0, street.cool), 0, 0.54);
  } },
  { wide: 1.1, wet: true, draw: (pen, street) => { // Best puddle of the street
    const { look, water } = street;
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.blob(light(look, water, 0.12), [[s * (0.16 + k * 0.1), -0.02], [s * (0.24 + k * 0.12), -0.2 - k * 0.04], [s * (0.3 + k * 0.12), -0.16 - k * 0.04], [s * (0.24 + k * 0.1), 0.0]], 0.014);
    person(pen, street, 0, 0, -0.14, { hands: [[-0.26, -0.92], [0.26, -0.92]], arms: [-1, 1], feet: [[-0.15, -0.05], [0.15, -0.05]], legs: [1, -1], face: 0.2 }, { size: 0.76, change: { ...KID, cut: 'trousers', shoe: near(look, 48, 0.7) }, mood: 'laugh', hatKind: 'none' });
  } },
  { wide: 1.3, draw: (pen, street) => { // Tea to the houses
    const { look } = street;
    person(pen, street, 0, 0, 0, { hands: [[-0.2, -0.98], [0.24, -0.64]], arms: [-1, -1], face: 0.6 }, { mood: 'open', change: { cut: 'trousers' }, held: [null, (p) => {
      p.box(near(look, 26, 0.42), -0.12, 0.0, 0.32, 0.035, 0.01);
      for (const x of [-0.05, 0.04, 0.13]) glass(p, street, x, 0, 0.9);
      p.stroke(look.ink, 0.016, (c) => {
        c.moveTo(-0.1, 0.01);
        c.lineTo(0, -0.2);
        c.lineTo(0.18, 0.01);
      });
    }] }, WALK);
    umbrella(pen, street, -0.12, -1.28, 0.5, toneOf(street, 3, street.cool), 0.08, 0.32);
  } },
];

// scheme-mode: semantic — the street and its houses in the cool end of the palette, the stalls in the warm one, roofs and clothes in full colour
export const teaStallRain: PatternGenerator = {
  name: 'tea-stall-rain',
  displayName: 'Tea Stall Rain',
  description:
    'Rain falls and the whole street stands under one tea stall: tea is poured from very high, a cow takes half of the roof, a cyclist wears a bucket, a bride waits with a wet elephant, and the radio plays for everybody.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'stallSize');
    const crowd = getParam(options, paramDefs, 'crowd');
    const rain = getParam(options, paramDefs, 'rain');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const [roofs, others] = [mixed(SCENES.filter(({ roof }) => roof), forkRand(rand)), mixed(SCENES.filter(({ roof }) => !roof), forkRand(rand))];
    // One or two scenes in the rain between two roofs
    const order = [roofs[0], others[0], others[1], roofs[1], others[2], roofs[2], others[3], others[4]].map((scene) => ({ ...scene, wide: scene.wide * size }));
    const peopleAt = forkPlaces(rand);
    const townAt = forkPlaces(rand);
    const rainAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.345, 82, 0.012);

    const colors = look.brights;
    const second = night ? pale : ink;
    const down = 2.2 * mix(1, size, 0.85);
    const offY = 0.95 + (slideY - 0.5) * 0.4;
    const reach = halfX + 0.1;
    const water = near(look, 208, night ? 0.6 : 0.62);
    const drop = distinct(lerpColor(bg, water, 0.4), [light(look, water, 0.55), pale, ink], 40);
    for (const row of repeats(offY, down, halfY, 0.6)) {
      const base = offY + row * down;
      const top = base + 0.28 - down;
      const [shift] = rolls(townAt(row, 0, 5), 1);
      const cool = look.single ? lerpColor(bg, second, 0.12) : lerpColor(lerpColor(bg, near(look, [205, 235, 180][wrap(row, 3)], 0.5), night ? 0.26 : 0.42), ink, night ? 0.1 : 0.04);
      const warm = look.single ? lerpColor(bg, pale, night ? 0.35 : 0.6) : lerpColor(lerpColor(bg, near(look, [38, 20, 48][wrap(row, 3)], 0.7), night ? 0.5 : 0.55), pale, night ? 0.05 : 0.2);
      pen.flat(cool, -reach, top, reach * 2, down);
      // Wet houses
      for (const i of repeats(shift, 0.86, halfX)) {
        const own = rolls(townAt(row, i), 3);
        const x = shift + i * 0.86;
        const h = 1.2 + own[0] * 0.5;
        const wall = lerpColor(cool, second, 0.07 + own[1] * 0.07);
        pen.flat(wall, x, base - h * down * 0.46, 0.8, h * down * 0.46);
        for (const wx of [0.14, 0.46]) for (const wy of [0, 1]) pen.flat(wrap(i + wy * 2 + (wx > 0.2 ? 1 : 0), 4) ? lerpColor(wall, second, 0.12) : lerpColor(wall, near(look, 48, 0.86), 0.6), x + wx, base - h * down * 0.46 + 0.12 + wy * 0.36, 0.2, 0.26, [0.1, 0.1, 0, 0]);
      }
      const street: Street = { look, colors, cool, warm, tea: near(look, 26, 0.46), water, serial: 0, someone: (k) => outfitOf(look, peopleAt(row, k, 0), cool), here: () => true };
      // Rain, in clear slanted lines
      const strokes = (layer: number, step: number, width: number, long: number, color: string) => pen.stroke(color, width, (c) => {
        for (const i of repeats(0, step, halfX)) for (let r = 0; r < 5; r++) {
          const [dx, dy, there] = rolls(rainAt(i, row * 8 + r, layer), 3);
          if (there > rain) continue;
          const [x, y] = [(i + dx * 0.8) * step, top + ((r + dy * 0.8) / 5) * down];
          c.moveTo(x, y);
          c.lineTo(x - long * 0.26, Math.min(base + 0.2, y + long));
        }
      });
      strokes(0, 0.2, 0.018, 0.26, drop);
      const ground = lerpColor(cool, second, night ? 0.1 : 0.16);
      pen.flat(ground, -reach, base - 0.06, reach * 2, 0.35);
      pen.flat(lerpColor(ground, pale, 0.25), -reach, base - 0.075, reach * 2, 0.03);
      const scenes = chain(order, (slideX + row * 0.37) * 14, halfX, 1.8).map(({ item, x, index }) => {
        const own = rolls(peopleAt(index, row), 8);
        const serial = index * 2 + row * 3 + Math.floor(first * 11);
        const here: Street = { ...street, serial, someone: (k) => outfitOf(look, peopleAt(index, row, k + 1), item.roof ? warm : cool, serial + k), here: (k) => own[1 + k] < crowd };
        return { item, x, here, own };
      });
      // Puddles show the roofs and lamps upside down
      for (const { item, x, here } of scenes) {
        const w = item.wide * 0.4;
        const trace = (c: Ctx) => traceSmooth(c, [[x - w, base + 0.13], [x - w * 0.5, base + 0.07], [x + w * 0.4, base + 0.06], [x + w, base + 0.12], [x + w * 0.5, base + 0.2], [x - w * 0.4, base + 0.21]]);
        const sheet = lerpColor(ground, water, 0.55);
        pen.form(sheet, trace, 0.012);
        pen.clip(trace, () => {
          if (item.roof) for (let i = 0; i < 7; i++) pen.flat(lerpColor(sheet, i % 2 ? warm : toneOf(here, i, cool), 0.6), x - w + (i * w * 2) / 7 + 0.03, base, (w * 2) / 7 - 0.06, 0.3);
          else for (const dx of [-0.12, 0.1]) pen.flat(lerpColor(sheet, toneOf(here, 1, cool), 0.5), x + dx * item.wide, base, 0.12 * item.wide, 0.3);
          pen.stroke(light(look, water, 0.6), 0.012, (c) => {
            for (const dx of [-0.6, 0, 0.55]) {
              c.moveTo(x + dx * w + 0.12, base + 0.14);
              c.ellipse(x + dx * w, base + 0.14, 0.12, 0.025, 0, 0, TAU);
            }
          });
        });
      }
      for (const roof of [true, false]) for (const { item, x, here, own } of scenes) if (!!item.roof === roof) pen.at(x, base + (roof ? 0 : 0.07), size, (p) => item.draw(p, here), 0, own[0] < 0.5);
      // Some rain falls in front of the wet ones
      for (const { item, x } of scenes) if (item.wet) pen.clip((c) => c.rect(x - item.wide * 0.46, top, item.wide * 0.92, down), () => {
        pen.stroke(withAlpha(drop, 0.8), 0.016, (c) => {
          for (let i = 0; i < 9; i++) {
            const [dx, dy, there] = rolls(rainAt(Math.round(x * 10), row, 50 + i), 3);
            if (there > rain) continue;
            const [px, py] = [x + (dx - 0.4) * item.wide, base - 0.2 - dy * 1.5];
            c.moveTo(px, py);
            c.lineTo(px - 0.07, py + 0.27);
          }
        });
      });
    }
    ctx.restore();
  },
};
