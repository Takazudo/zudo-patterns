import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pressSize', label: 'Press Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

/** Counts through the repeats of a pattern that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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

const SIT = posed({ hip: [0, -0.24], neck: [0.01, -0.56], feet: [[0.22, 0], [0.27, 0]], legs: [-1, -1], face: 0.6, arms: [-1, -1], hands: [[0.18, -0.36], [0.22, -0.36]] });

interface Yard {
  look: Look;
  colors: readonly string[];
  wall: string;
  oil: string;
  stone: string;
  wood: string;
  serial: number;
  harvest: number;
  someone: (k: number) => Outfit;
  here: (k: number) => boolean;
}

const toneOf = ({ look, colors, serial }: Yard, ground: string, k: number, far = 70) => distinct(ground, [colors[wrap(serial + k, colors.length)], ...colors, look.ink, look.pale], far);
const olive = ({ look }: Yard, k: number) => (wrap(k, 3) === 0 ? near(look, 300, 0.26) : near(look, 90, wrap(k, 3) === 1 ? 0.4 : 0.52));

// ── Things ─────────

/** A jar one unit tall on zero, with bold painted bands */
function jar(pen: Pen, yard: Yard, k: number, round = 1, full = true) {
  const { look } = yard;
  const clay = distinct(yard.wall, [near(look, 18, 0.5), look.ink], 45);
  const paint = distinct(clay, [wrap(k, 2) ? look.pale : look.ink, look.pale, look.ink], 90);
  const other = distinct(clay, [yard.colors[wrap(yard.serial + k, yard.colors.length)], look.pale, look.ink], 70);
  for (const s of [-1, 1]) pen.stroke(look.ink, 0.085, (c) => c.ellipse(s * 0.2 * round, -0.74, 0.13, 0.15, 0, 0, TAU));
  for (const s of [-1, 1]) pen.stroke(clay, 0.055, (c) => c.ellipse(s * 0.2 * round, -0.74, 0.13, 0.15, 0, 0, TAU));
  const body: Dot[] = [[-0.12, 0], [-0.24 * round, -0.2], [-0.33 * round, -0.45], [-0.2 * round, -0.66], [-0.12, -0.8], [-0.17, -0.94], [0.17, -0.94], [0.12, -0.8], [0.2 * round, -0.66], [0.33 * round, -0.45], [0.24 * round, -0.2], [0.12, 0]];
  pen.blob(clay, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.flat(paint, -0.5, -0.64, 1, 0.055);
    pen.flat(paint, -0.5, -0.3, 1, 0.055);
    pen.flat(other, -0.5, -0.17, 1, 0.09);
    const kind = wrap(k, 5);
    for (let i = -3; i < 4; i++) {
      const x = i * 0.13 * round;
      if (kind === 0) pen.stroke(paint, 0.04, (c) => c.arc(x, -0.44, 0.065, Math.PI * (i % 2 ? 1 : 0), Math.PI * (i % 2 ? 2 : 1)));
      else if (kind === 1) pen.facet(paint, [x - 0.06, -0.34], [x, -0.55], [x + 0.06, -0.34]);
      else if (kind === 2) pen.disc(paint, x, -0.445, 0.045, 0.075, 0.4);
      else if (kind === 3) pen.disc(i % 2 ? other : paint, x, -0.445, 0.055);
      else pen.line(paint, 0.04, [x - 0.05, -0.35], [x + 0.05, -0.54]);
    }
  });
  pen.ball(deep(look, clay, 0.5), 0, -0.93, 0.15, 0.035);
  if (full) pen.disc(yard.oil, 0, -0.925, 0.11, 0.022);
}

/** A leafy branch with olives, from the origin to the right */
function branch(pen: Pen, yard: Yard, long: number, bend: number, roll: number) {
  const { look, harvest } = yard;
  const leaf = near(look, 115, 0.42);
  const at = (t: number): Dot => [t * long, -Math.sin(t * Math.PI) * bend];
  pen.curve(deep(look, leaf, 0.3), 0.022, [at(0), at(0.5), at(1)]);
  const count = Math.round(long / 0.115);
  for (let i = 1; i <= count; i++) {
    const [x, y] = at(i / count);
    for (const s of [-1, 1]) {
      const turn = s * 0.75;
      pen.disc(s > 0 ? leaf : light(look, leaf, 0.24), x + Math.cos(turn) * 0.075, y + Math.sin(turn) * 0.075, 0.085, 0.03, turn);
    }
    if (wrap(i * 0.618 + roll, 1) < harvest * 0.75) pen.ball(olive(yard, i), x - 0.01, y + 0.07, 0.034, 0.043, 0, 0.007);
  }
}

/** Oil runs, flat and with a bright line in it */
function flow(pen: Pen, { oil, look }: Yard, w: number, ...dots: Dot[]) {
  pen.limb(oil, dots, [w, w * 0.9, w], 0.008);
  pen.curve(light(look, oil, 0.6), w * 0.5, dots.map(([x, y]): Dot => [x - w * 0.35, y]));
}

function basket(pen: Pen, yard: Yard, x: number, y: number, s: number) {
  const { look, wood } = yard;
  const straw = near(look, 40, 0.62);
  pen.at(x, y, s, (p) => {
    for (let i = 0; i < 11; i++) if (i / 11 < yard.harvest) p.ball(olive(yard, i), -0.3 + (i % 6) * 0.12 + (i > 5 ? 0.06 : 0), -0.46 - (i > 5 ? 0.09 : 0), 0.075, 0.08);
    const trace = (c: Ctx) => {
      c.moveTo(-0.4, -0.44);
      c.lineTo(0.4, -0.44);
      c.lineTo(0.3, 0);
      c.lineTo(-0.3, 0);
      c.closePath();
    };
    p.form(straw, trace);
    p.clip(trace, () => {
      for (let j = 0; j < 4; j++) for (let i = -4; i < 5; i++) if ((i + j) % 2) p.flat(wood, i * 0.1 - 0.05, -0.44 + j * 0.11, 0.1, 0.11);
    });
  }, 0, false, pen.rim / s);
}

const worker = (pen: Pen, yard: Yard, k: number, pose: Partial<Pose>, extra: Extras = {}, change: Partial<Wear> = {}) => {
  const { wear, print } = yard.someone(k);
  drawPerson(pen, { ...wear, cut: 'dress', low: wear.top, ...change }, posed(pose), { ...worn(print), ...extra });
};

const advice = (pen: Pen, { look }: Yard, x: number, y: number, w: number, h: number, tail: number) => {
  pen.box(look.pale, x, y, w, h, 0.09);
  pen.facet(look.pale, [x + (tail < 0 ? 0.08 : w - 0.2), y + h - 0.012], [x + (tail < 0 ? 0.2 : w - 0.08), y + h - 0.012], [x + (tail < 0 ? 0.03 : w - 0.03), y + h + 0.1]);
};

// ── Scenes. The floor is at zero, a worker is 0.8 tall. ─────────

type Scene = (pen: Pen, yard: Yard) => void;
const P = 0.74;

const mill: Scene = (pen, yard) => {
  const { look, stone, wood, oil, harvest } = yard;
  const dark = deep(look, stone, 0.3);
  pen.disc(withAlpha(look.ink, 0.18), 0, 0.02, 1.25, 0.12);
  // Basin
  pen.box(dark, -0.72, -0.34, 1.2, 0.34, [0.02, 0.02, 0.1, 0.1]);
  for (let i = 0; i < 6; i++) pen.facet(toneOf(yard, dark, i % 2 ? 1 : 2), [-0.7 + i * 0.2, -0.08], [-0.6 + i * 0.2, -0.24], [-0.5 + i * 0.2, -0.08]);
  pen.form(stone, (c) => c.ellipse(-0.12, -0.36, 0.72, 0.17, 0, 0, TAU));
  pen.form(deep(look, near(look, 85, 0.36), 0.1), (c) => c.ellipse(-0.12, -0.36, 0.6, 0.12, 0, 0, TAU));
  for (let i = 0; i < 26; i++) {
    const a = i * 2.4;
    const r = Math.sqrt((i + 0.5) / 26);
    if (wrap(i * 0.618, 1) < harvest) pen.ball(olive(yard, i), -0.12 + Math.cos(a) * r * 0.54, -0.37 + Math.sin(a) * r * 0.09, 0.034, 0.03, 0, 0.006);
  }
  pen.limb(wood, [[-0.12, -0.36], [-0.12, -1.34]], [0.065, 0.055]);
  pen.limb(wood, [[-0.75, -0.82], [1.36, -0.62]], [0.04, 0.034]);
  // The wheel: bold rings and a hub
  pen.at(-0.36, -0.78, 0.46, (p) => {
    p.ball(dark, 0.14, 0, 1, 1);
    p.ball(stone, 0, 0, 1);
    p.arc(toneOf(yard, stone, 0), 0.17, 0, 0, 0.84, 0, TAU);
    p.stroke(dark, 0.05, (c) => {
      for (let i = 0; i < 16; i++) {
        c.moveTo(...polar(0.32, (i / 16) * TAU));
        c.lineTo(...polar(0.68, (i / 16) * TAU));
      }
    });
    p.ball(toneOf(yard, stone, 1), 0, 0, 0.28);
    p.ball(wood, 0, 0, 0.12);
  }, 0, false, 0.026);
  flow(pen, yard, 0.034, [-0.66, -0.26], [-0.8, -0.22], [-0.84, -0.02]);
  pen.disc(oil, -0.86, 0.02, 0.2, 0.045);
  // The donkey goes round and thinks of the sea
  const coat = coatOf(look, distinct(yard.wall, [lerpColor(look.ink, look.pale, 0.55), look.ink], 40));
  pen.at(1.02, 0.04, 0.86, (p) => fourLegs(p, 'donkey', coat, {
    mood: 'closed', step: 0.11,
    load: (q) => {
      const trace = (c: Ctx) => c.roundRect(-0.24, -0.66, 0.42, 0.34, [0.05, 0.05, 0.08, 0.08]);
      const blanket = toneOf(yard, coat.fur, 0);
      q.form(blanket, trace);
      q.clip(trace, () => fill(q, printOf(look, yard.colors, blanket, PRINTS[wrap(yard.serial, 9)], 0.3, 0.09), [-0.3, -0.7, 0.3, -0.2]));
      q.line(wood, 0.05, [0.36, -0.72], [0.38, -0.36]);
    },
  }));
  for (const [x, y, r] of [[1.42, -1.02, 0.03], [1.36, -1.12, 0.045]]) pen.ball(look.pale, x, y, r);
  const cloud: Dot[] = [[0.62, -1.38], [0.72, -1.56], [0.96, -1.6], [1.2, -1.6], [1.42, -1.54], [1.5, -1.36], [1.38, -1.2], [1.1, -1.18], [0.78, -1.2]];
  pen.blob(look.pale, cloud);
  pen.clip((c) => traceSmooth(c, cloud), () => {
    const sea = near(look, 208, 0.52);
    pen.flat(sea, 0.5, -1.34, 1.1, 0.3);
    for (let i = 0; i < 6; i++) pen.arc(look.pale, 0.02, 0.68 + i * 0.16, -1.29, 0.06, 0.2, Math.PI - 0.2);
    pen.disc(near(look, 46, 0.72), 1.3, -1.46, 0.06);
  });
  pen.poly(near(look, 5, 0.5), [[0.86, -1.37], [1.12, -1.37], [1.06, -1.3], [0.92, -1.3]], 0.008);
  pen.poly(toneOf(yard, look.pale, 3), [[0.98, -1.54], [1.1, -1.4], [0.98, -1.4]], 0.008);
  if (yard.here(0)) pen.at(-1.02, 0.06, P, (p) => worker(p, yard, 0, { hip: [-0.02, -0.46], neck: [0.06, -0.78], arms: [1, 1], hands: [[0.2, -0.8], [0.36, -0.74]], face: 0.6 }, { mood: 'smile', held: [null, (h) => basket(h, yard, 0.05, 0.12, 0.42)] }));
};

const press: Scene = (pen, yard) => {
  const { look, stone, wood, oil } = yard;
  pen.disc(withAlpha(look.ink, 0.18), 0, 0.02, 0.95, 0.09);
  for (const s of [-1, 1]) {
    pen.box(wood, s * 0.56 - 0.075, -1.5, 0.15, 1.5, 0.02);
    for (const y of [-1.2, -0.9, -0.6, -0.3]) pen.facet(light(look, wood, 0.4), [s * 0.56 - 0.045, y], [s * 0.56, y - 0.07], [s * 0.56 + 0.045, y], [s * 0.56, y + 0.07]);
  }
  pen.box(wood, -0.74, -1.62, 1.48, 0.2, 0.03);
  for (let i = 0; i < 7; i++) pen.disc(light(look, wood, 0.4), -0.6 + i * 0.2, -1.52, 0.035);
  // The screw
  const screw = near(look, 34, 0.6);
  pen.box(screw, -0.1, -1.76, 0.2, 0.98, 0.02);
  for (let i = 0; i < 9; i++) pen.line(deep(look, screw, 0.4), 0.032, [-0.1, -1.72 + i * 0.1], [0.1, -1.66 + i * 0.1]);
  pen.box(wood, -0.74, -1.62, 1.48, 0.2, 0.03);
  for (let i = 0; i < 7; i++) if (i !== 3) pen.disc(light(look, wood, 0.4), -0.6 + i * 0.2, -1.52, 0.035);
  pen.box(wood, -0.42, -0.86, 0.84, 0.12, 0.03);
  // Round baskets, one on the other
  for (let i = 0; i < 5; i++) {
    const y = -0.24 - i * 0.1;
    const mat = toneOf(yard, wood, i, 50);
    pen.box(mat, -0.39 + (i % 2) * 0.012, y - 0.1, 0.78, 0.1, 0.05);
    const mark = distinct(mat, [look.pale, look.ink], 80);
    for (let k = -4; k < 5; k++) pen.line(mark, 0.018, [k * 0.08 - 0.02, y - 0.085], [k * 0.08 + 0.02, y - 0.015]);
    if (i) for (const x of [-0.28, 0.02, 0.3]) pen.disc(oil, x + (i % 2) * 0.06, y + 0.01, 0.024, 0.04);
  }
  pen.box(stone, -0.52, -0.24, 1.04, 0.24, 0.03);
  pen.flat(oil, -0.46, -0.235, 0.92, 0.045);
  flow(pen, yard, 0.036, [0.4, -0.21], [0.62, -0.2], [0.68, 0.04]);
  pen.form(deep(look, stone, 0.35), (c) => c.ellipse(0.7, 0.07, 0.22, 0.06, 0, 0, TAU));
  pen.disc(oil, 0.7, 0.062, 0.17, 0.038);
  // The bar goes through the screw, and two push it
  pen.limb(near(look, 26, 0.36), [[-0.86, -0.97], [0.86, -0.97]], [0.036, 0.036]);
  for (const x of [-1.0, 1.08]) pen.box(deep(look, stone, 0.15), x - 0.24, -0.12, 0.48, 0.2, 0.03);
  if (yard.here(1)) pen.at(-0.94, -0.11, P * 1.04, (p) => worker(p, yard, 1, { hip: [-0.1, -0.45], neck: [0.06, -0.8], feet: [[-0.32, 0], [0.02, 0]], legs: [-1, -1], arms: [1, 1], hands: [[0.2, -1.2], [0.32, -1.2]], face: 0.7 }, { mood: 'sour' }, { child: false }));
  if (yard.here(2)) pen.at(1.02, -0.11, P * 1.04, (p) => worker(p, yard, 2, { hip: [0.1, -0.45], neck: [-0.06, -0.8], feet: [[-0.02, 0], [0.32, 0]], legs: [1, 1], arms: [-1, -1], hands: [[-0.36, -1.2], [-0.22, -1.2]], face: -0.7 }, { mood: 'open' }, { child: false }));
};

const jars: Scene = (pen, yard) => {
  const { look, stone, oil, wood } = yard;
  pen.disc(withAlpha(look.ink, 0.16), 0, 0.03, 1.2, 0.09);
  // A basin with a spout; the first drop is for the cat
  pen.box(stone, 0.52, -0.92, 0.62, 0.3, [0.03, 0.03, 0.1, 0.1]);
  pen.box(deep(look, stone, 0.25), 0.68, -0.64, 0.32, 0.64, 0.02);
  for (let i = 0; i < 4; i++) pen.disc(toneOf(yard, stone, 2), 0.62 + i * 0.14, -0.76, 0.045);
  pen.flat(oil, 0.56, -0.92, 0.54, 0.05);
  pen.limb(deep(look, stone, 0.15), [[0.54, -0.8], [0.4, -0.76]], [0.045, 0.034]);
  flow(pen, yard, 0.02, [0.39, -0.75], [0.37, -0.7], [0.37, -0.62]);
  pen.blob(oil, [[0.37, -0.56], [0.4, -0.5], [0.37, -0.465], [0.34, -0.5]], 0.008);
  const cat = coatOf(look, distinct(yard.wall, [near(look, 28, 0.62), look.ink], 40));
  pen.at(0.33, 0.06, 0.52, (p) => sitCat(p, cat, 0.1, 'open'));
  // They stand in line for their share
  for (const [i, [x, s, r]] of ([[-0.02, 0.62, 0.9], [-0.36, 0.76, 1], [-0.76, 0.66, 1.15]] as const).entries()) pen.at(x, 0.06 - (i % 2) * 0.03, s, (p) => jar(p, yard, i, r, i > 0), 0, false, 0.018);
  // The uncle
  if (yard.here(3)) {
    pen.box(wood, -1.46, -0.28, 0.44, 0.32, 0.03);
    const { wear, print } = yard.someone(3);
    pen.at(-1.22, 0.05, P, (p) => drawPerson(p, { ...wear, child: false, cut: 'trousers', hair: lerpColor(look.ink, look.pale, 0.82), beard: 2, wide: 1.25 }, { ...SIT, arms: [1, 1], hands: [[-0.06, -0.48], [0.28, -1.0]] }, { ...worn(print), mood: 'open', held: [null, (h) => h.limb(wear.skin, [[0, 0], [0.02, -0.1]], [0.022, 0.016], 0.008)] }));
    advice(pen, yard, -1.04, -1.32, 0.5, 0.32, -1);
    pen.disc(oil, -0.9, -1.15, 0.045, 0.06);
    for (const x of [-0.79, -0.7, -0.61]) pen.disc(look.ink, x, -1.15, 0.022);
  }
};

const grove: Scene = (pen, yard) => {
  const { look, harvest, wood } = yard;
  const bark = near(look, 30, 0.4);
  const leaf = near(look, 110, 0.44);
  pen.disc(withAlpha(look.ink, 0.18), 0, 0.03, 0.95, 0.08);
  // A cloth below the tree
  const cloth = toneOf(yard, yard.wall, 1);
  pen.poly(cloth, [[-0.92, 0.09], [-0.7, -0.05], [0.72, -0.05], [0.92, 0.09]]);
  for (let i = 0; i < 9; i++) if (wrap(i * 0.618, 1) < harvest) pen.ball(olive(yard, i), -0.66 + i * 0.165, 0.02 + (i % 2) * 0.03, 0.034, 0.03, 0, 0.007);
    pen.limb(bark, [[0.06, -0.5], [0.3, -0.76], [0.42, -1.0]], [0.075, 0.055, 0.03]);
  pen.limb(bark, [[0, -0.58], [-0.3, -0.8], [-0.44, -1.02]], [0.07, 0.05, 0.03]);
  pen.blob(bark, [[-0.24, 0.03], [-0.13, -0.16], [-0.15, -0.42], [-0.07, -0.66], [-0.08, -0.9], [0.06, -0.9], [0.09, -0.64], [0.13, -0.4], [0.1, -0.16], [0.25, 0.03], [0.04, -0.01]]);
  pen.ball(deep(look, bark, 0.5), 0.0, -0.34, 0.035, 0.055, 0.3);
  for (const [x, y, r] of [[-0.5, -1.08, 0.3], [0.5, -1.06, 0.3], [0, -1.24, 0.38]]) pen.ball(leaf, x, y, r, r * 0.76);
  for (const [n, [x, y, r]] of [[-0.5, -1.08, 0.3], [0.5, -1.06, 0.3], [0, -1.24, 0.38]].entries()) for (let i = 0; i < 16; i++) {
    const [dx, dy] = polar(Math.sqrt((i + 0.5) / 16) * r * 0.9, i * 2.4 + n);
    if (i % 3 === 0) {
      if (wrap(i * 0.618 + n * 0.3, 1) < harvest) pen.ball(olive(yard, i / 3 + n), x + dx, y + dy * 0.76, 0.036, 0.044, 0, 0.007);
    } else pen.disc(i % 2 ? light(look, leaf, 0.3) : deep(look, leaf, 0.2), x + dx, y + dy * 0.76, 0.075, 0.026, i * 1.1);
  }
  if (yard.here(4)) {
    for (const x of [0.62, 0.86]) pen.line(wood, 0.034, [x + 0.1, 0.06], [x - 0.12, -1.0]);
    for (let i = 1; i < 7; i++) pen.line(wood, 0.028, [0.72 - i * 0.031, 0.06 - i * 0.15], [0.96 - i * 0.031, 0.06 - i * 0.15]);
    pen.at(0.74, -0.38, 0.62, (p) => worker(p, yard, 4, { feet: [[-0.08, 0], [0.08, -0.1]], legs: [-1, 1], arms: [-1, -1], hands: [[-0.34, -1.02], [0.18, -0.52]], face: -0.6 }, { mood: 'laugh', held: [(h) => h.ball(olive(yard, 1), 0, -0.05, 0.045, 0.055), null] }, { child: false }));
  }
  if (yard.here(5)) {
    pen.at(-0.84, 0.08, P, (p) => {
      p.line(near(look, 40, 0.56), 0.03, [-0.02, -0.5], [0.42, -1.36]);
      worker(p, yard, 5, { neck: [0.02, -0.8], feet: [[-0.16, 0], [0.12, 0]], legs: [-1, -1], arms: [1, 1], hands: [[0.03, -0.6], [0.26, -1.05]], face: 0.6 }, { mood: 'open' });
    });
    basket(pen, yard, -0.42, 0.1, 0.4);
  }
};

const slide: Scene = (pen, yard) => {
  const { look, oil } = yard;
  pen.form(oil, (c) => {
    c.moveTo(-0.9, 0.05);
    c.bezierCurveTo(-0.7, -0.06, 0.3, -0.05, 0.72, -0.02);
    c.bezierCurveTo(1.0, 0.03, 0.7, 0.14, 0.2, 0.11);
    c.bezierCurveTo(-0.1, 0.09, -0.4, 0.17, -0.8, 0.12);
    c.bezierCurveTo(-0.96, 0.1, -0.98, 0.08, -0.9, 0.05);
  }, 0.008);
  pen.curve(light(look, oil, 0.65), 0.022, [[-0.7, 0.06], [-0.2, 0.03], [0.4, 0.05]]);
  if (yard.here(6)) {
    pen.at(-0.12, 0.05, P * 1.1, (p) => worker(p, yard, 6, { hip: [-0.12, -0.36], neck: [-0.26, -0.64], feet: [[0.12, -0.02], [0.28, -0.16]], legs: [-1, -1], arms: [-1, 1], hands: [[-0.52, -0.84], [0.06, -0.92]], face: 0.4 }, { mood: 'laugh' }, { child: true, beard: 0 }));
    for (const [y, a, b] of [[-0.62, -0.86, -0.56], [-0.44, -0.94, -0.52], [-0.26, -0.8, -0.44]]) pen.line(look.pale, 0.024, [a, y], [b, y]);
  }
  if (yard.here(7)) pen.at(0.66, 0.07, P * 1.04, (p) => {
    worker(p, yard, 7, { hip: [0, -0.46], neck: [0, -0.8], feet: [[-0.09, 0], [0.12, 0]], arms: [-1, 1], hands: [[-0.22, -1.12], [0.24, -0.98]], face: -0.4 }, { mood: 'open' }, { child: false });
    p.at(0, -1.06, 0.42, (q) => jar(q, yard, 4, 1.1), -0.1, false, 0.028);
  });
};

const SCENES: readonly { wide: number; draw: Scene }[] = [
  { wide: 3.4, draw: mill },
  { wide: 2.95, draw: jars },
  { wide: 2.1, draw: grove },
  { wide: 2.62, draw: press },
  { wide: 2.0, draw: slide },
];

// scheme-mode: semantic — warm walls, stone and clay, oil always in gold, tunics in the full palette
export const oliveOilPress: PatternGenerator = {
  name: 'olive-oil-press',
  displayName: 'Olive Oil Press',
  description:
    'At the old oil press a donkey goes round and thinks of the sea, an uncle only gives advice, the jars stand in line for their share, a boy slides over the floor, and the first drop is for the cat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'pressSize');
    const harvest = getParam(options, paramDefs, 'harvest');
    const workers = getParam(options, paramDefs, 'workers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const workAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.38, 110, 0.012);

    const colors = look.brights;
    const start = Math.floor(first * 40);
    const down = 2.42;
    const offY = 0.86 + (slideY - 0.5) * 0.5;
    const reach = halfX + 0.1;
    const oil = single ? near(look, 48, 0.7) : lerpColor(near(look, 48, 0.72), pale, 0.06);
    const stone = lerpColor(ink, pale, night ? 0.66 : 0.72);
    const wood = near(look, 28, 0.4);
    for (const row of repeats(offY, down, halfY, 0.6)) {
      const base = offY + row * down;
      const [from, shift] = rolls(wallAt(row, 0), 2);
      const wall = single ? lerpColor(bg, night ? pale : ink, 0.06) : lerpColor(bg, near(look, [40, 205, 18][wrap(row + start, 3)], 0.72), night ? 0.13 : 0.28);
      const yard: Yard = { look, colors, wall, oil, stone, wood, serial: row + start, harvest, someone: (k) => outfitOf(look, workAt(row, 0, k), wall), here: () => true };
      const top = base + 0.28 - down;
      pen.flat(wall, -reach, top, reach * 2, down);
      // Hills with little trees
      const hill = lerpColor(wall, single ? (night ? pale : ink) : near(look, 100, 0.5), 0.2);
      for (const i of repeats(shift, 1.1, halfX, 1.4)) {
        const [h] = rolls(wallAt(row, i, 1), 1);
        const x = shift + i * 1.1;
        pen.disc(hill, x, base + 0.06, 0.98, 0.44 + h * 0.3);
        for (const [dx, s] of [[-0.24, 0.09], [0.02, 0.12], [0.27, 0.085]]) pen.disc(lerpColor(hill, single ? ink : near(look, 110, 0.35), 0.3), x + dx, base - 0.4 - h * 0.28, s, s * 0.8);
      }
      const floor = lerpColor(lerpColor(bg, single ? (night ? pale : ink) : near(look, 30, 0.62), night ? 0.3 : 0.44), ink, night ? 0.12 : 0.02);
      pen.flat(floor, -reach, base - 0.06, reach * 2, 0.36);
      for (const i of repeats(shift, 0.62, halfX)) pen.line(deep(look, floor, 0.14), 0.014, [shift + i * 0.62, base - 0.06], [shift + i * 0.62 - 0.12, base + 0.3]);
      const scenes = chain(SCENES, (slideX + from) * 13.1, halfX, 1.7);
      // Columns between the scenes
      for (const { item, x, index } of scenes) {
        const cx = x + item.wide / 2;
        const shaft = lerpColor(wall, pale, night ? 0.4 : 0.75);
        pen.box(shaft, cx - 0.1, top + 0.2, 0.2, base - top - 0.2, 0);
        for (const dx of [-0.045, 0, 0.045]) pen.line(deep(look, shaft, 0.2), 0.013, [cx + dx, top + 0.36], [cx + dx, base - 0.12]);
        const mark = distinct(shaft, [colors[wrap(index + row + start, colors.length)], ...colors, ink], 60);
        pen.box(mark, cx - 0.17, top + 0.26, 0.34, 0.08, 0.02);
        pen.box(shaft, cx - 0.15, base - 0.12, 0.3, 0.12, 0.02);
        pen.flat(mark, cx - 0.1, top + 0.4, 0.2, 0.05);
      }
      // Olive branches along the beam
      pen.box(lerpColor(wood, wall, 0.1), -reach - 0.1, top - 0.02, reach * 2 + 0.2, 0.2, 0);
      for (const i of repeats(shift, 0.28, halfX)) pen.facet(i % 2 ? pale : oil, [shift + i * 0.28 - 0.1, top + 0.08], [shift + i * 0.28, top + 0.02], [shift + i * 0.28 + 0.1, top + 0.08], [shift + i * 0.28, top + 0.14]);
      for (const i of repeats(shift, 0.78, halfX, 0.7)) {
        const [roll] = rolls(wallAt(row, i, 2), 1);
        pen.at(shift + i * 0.78, top + 0.22, 1, (p) => branch(p, yard, 0.7, -0.1, roll));
      }
      for (const { item, x, index } of scenes) {
        const own: Yard = {
          ...yard,
          serial: index + row * 2 + start,
          someone: (k) => outfitOf(look, workAt(row, index, k + 1), wall, index + k),
          here: (k) => rolls(workAt(row, index, 100 + k), 1)[0] < workers,
        };
        pen.at(x, base, size, (p) => item.draw(p, own));
      }
    }
    ctx.restore();
  },
};
