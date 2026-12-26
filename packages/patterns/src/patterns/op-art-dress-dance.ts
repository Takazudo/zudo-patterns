import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dancerSize', label: 'Dancer Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dressPattern', label: 'Dress Pattern', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ballroom', label: 'Ballroom', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

/** A star with `points` rays */
const starDots = (points: number, r: number, inner = 0.45, x = 0, y = 0, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y));

const WALK = posed({ hip: [0, -0.48], neck: [0.015, -0.81], feet: [[-0.16, 0], [0.15, 0]], legs: [-1, -1], face: 0.6, arms: [1, 1], hands: [[-0.17, -0.55], [0.18, -0.58]] });

interface Hall {
  look: Look;
  colors: readonly string[];
  wall: string;
  /** How fine the tricks on the dresses are */
  fine: number;
  serial: number;
  someone: (k: number) => Outfit;
}

type Pair = readonly [string, string];

/** Two tones that are far apart */
function pairOf({ look, colors, wall, serial }: Hall, k: number): Pair {
  const n = serial + k;
  const color = colors[wrap(n, colors.length)];
  if (wrap(n, 3) === 0) return [look.ink, look.pale];
  const dark = distinct(look.pale, [color, ...colors, look.ink], 120);
  if (wrap(n, 3) === 1) return [dark, look.pale];
  const bright = distinct(look.ink, [color, ...colors, look.pale], 130);
  return [look.ink, distinct(wall, [bright, look.pale], 30)];
}

// ── Dresses. The pattern bends with the cut. ─────────

type Cut = 'ball' | 'bell' | 'trapeze' | 'tube' | 'tulip' | 'fan';

interface Gown {
  cut: Cut;
  trick: number;
  pair: Pair;
  /** Swings to one side */
  sway?: number;
  /** How far down it goes, and how wide it is */
  long?: number;
  wide?: number;
}

const TRICKS = 13;

const halfWidth = (cut: Cut, t: number): number => {
  const top = 0.082 - 0.024 * Math.sin(Math.min(1, t / 0.42) * Math.PI * 0.5);
  if (cut === 'ball') return t < 0.24 ? 0.082 : 0.06 + 0.25 * Math.sqrt(Math.max(0, 1 - ((t - 0.64) / 0.42) ** 2));
  const below = Math.max(0, (t - 0.38) / 0.62);
  if (cut === 'bell') return top + 0.235 * Math.sin(below * Math.PI * 0.5) ** 0.85;
  if (cut === 'trapeze') return 0.084 + t * 0.135;
  if (cut === 'tube') return 0.09 + 0.018 * Math.sin(t * Math.PI);
  if (cut === 'tulip') return 0.075 + 0.14 * Math.sin(Math.min(1, t * 1.1) * Math.PI) ** 1.2 + 0.02 * t;
  return top + 0.3 * below ** 1.5;
};

/** Hangs from the shoulders of a person whose neck is at zero */
function gown(pen: Pen, { cut, trick, pair: [a, b], sway = 0, long = 0.62, wide = 1 }: Gown, fine: number, lean: Dot) {
  const { ctx } = pen;
  /** Across from -1 to 1, down from 0 to 1 */
  const at = (u: number, t: number): Dot => [lean[0] * Math.min(1, t * 1.7) + u * halfWidth(cut, t) * wide + sway * t * t * 0.2, 0.02 + t * long + (1 - u * u) * 0.045 * t];
  const steps = 14;
  const outline = (c: Ctx) => {
    for (let i = 0; i <= steps; i++) c.lineTo(...at(1, i / steps));
    for (let i = 1; i < 6; i++) c.lineTo(...at(1 - i / 3, 1));
    for (let i = steps; i >= 0; i--) c.lineTo(...at(-1, i / steps));
    c.closePath();
  };
  /** Rounds the cloth, so that things get narrower at its sides */
  const round = (u: number) => Math.sin(Math.max(-1, Math.min(1, u)) * Math.PI * 0.5);
  const patches = (color: string, trace: (patch: (u0: number, t0: number, u1: number, t1: number) => void) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace((u0, t0, u1, t1) => {
      const [x0, x1, m] = [round(u0), round(u1), (t0 + t1) / 2];
      ctx.moveTo(...at(x0, t0));
      ctx.lineTo(...at((x0 + x1) / 2, t0));
      ctx.lineTo(...at(x1, t0));
      ctx.lineTo(...at(x1, m));
      ctx.lineTo(...at(x1, t1));
      ctx.lineTo(...at((x0 + x1) / 2, t1));
      ctx.lineTo(...at(x0, t1));
      ctx.lineTo(...at(x0, m));
      ctx.closePath();
    });
    ctx.fill();
  };
  const bands = (color: string, trace: (c: Ctx) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx);
    ctx.fill();
  };
  pen.form(b, outline);
  if (trick >= TRICKS || pen.flatColor) return;
  // Never finer than the eye can follow
  const n = Math.max(3, Math.min(Math.round(8 * fine), Math.floor((halfWidth(cut, 0.8) * 2 * wide * pen.pixel) / 5)));
  const rows = Math.max(4, Math.min(Math.round(9 * fine), Math.floor((long * pen.pixel) / 6)));
  const middle = at(0, cut === 'ball' ? 0.62 : 0.6);
  const far = Math.max(long * 0.75, 0.4);
  const ribbon = (t: number, h: number, wave: (u: number) => number) => (c: Ctx) => {
    c.moveTo(...at(-1, t + wave(-1)));
    for (let i = 1; i <= 16; i++) c.lineTo(...at(round(-1 + i / 8), t + wave(-1 + i / 8)));
    for (let i = 16; i >= 0; i--) c.lineTo(...at(round(-1 + i / 8), t + h + wave(-1 + i / 8)));
    c.closePath();
  };
  pen.clip(outline, () => {
    if (trick === 0) for (let i = rows; i > 0; i--) pen.disc(i % 2 ? a : b, middle[0], middle[1], (far * i) / rows); // Rings
    else if (trick === 1) patches(a, (patch) => { // Bent checks
      for (let i = 0; i < n; i++) for (let r = 0; r < rows; r++) if ((i + r) % 2) patch(-1 + (i * 2) / n, r / rows, -1 + ((i + 1) * 2) / n, (r + 1) / rows);
    });
    else if (trick === 2) bands(a, (c) => { // Waves
      for (let r = 0; r < rows; r++) ribbon(r / rows, 0.5 / rows, (u) => (Math.sin(u * 5) * 0.7) / rows)(c);
    });
    else if (trick === 3) patches(a, (patch) => { // Stripes that part
      for (let i = 0; i < n; i++) for (let r = 0; r < 7; r++) patch(-1 + (i * 2) / n, r / 7, -1 + (i * 2 + 1) / n, (r + 1) / 7);
    });
    else if (trick === 4) bands(a, (c) => { // Rays that turn
      const count = Math.max(6, Math.round(10 * fine));
      for (let i = 0; i < count; i++) {
        const [t0, t1] = [(i / count) * TAU, ((i + 0.5) / count) * TAU];
        c.moveTo(...middle);
        c.quadraticCurveTo(...polar(far * 0.5, t0 + 0.5, ...middle), ...polar(far, t0, ...middle));
        c.lineTo(...polar(far, t1, ...middle));
        c.quadraticCurveTo(...polar(far * 0.5, t1 + 0.5, ...middle), ...middle);
      }
    });
    else if (trick === 5) bands(a, (c) => { // Dots that grow
      for (let r = 0; r < rows; r++) for (let i = 0; i <= n; i++) {
        const t = (r + 0.5) / rows;
        const [x, y] = at(round(-1 + ((i + (r % 2) * 0.5) * 2) / n), t);
        const size = ((halfWidth(cut, t) * wide) / n) * (0.35 + t * 0.55);
        c.moveTo(x + size, y);
        c.arc(x, y, size, 0, TAU);
      }
    });
    else if (trick === 6) bands(a, (c) => { // Arrows
      for (let r = -2; r < rows; r++) ribbon(r / rows, 0.5 / rows, (u) => ((1 - Math.abs(u)) * 1.9) / rows)(c);
    });
    else if (trick === 7) for (let i = rows; i > 0; i--) { // A square in a square
      const s = (far * i) / rows;
      const [x, y] = middle;
      pen.facet(i % 2 ? a : b, [x, y - s], [x + s, y], [x, y + s], [x - s, y]);
    } else if (trick === 8) patches(a, (patch) => { // Two halves that do not agree
      for (let r = 0; r < rows; r++) if (r % 2) patch(-1, r / rows, 0, (r + 1) / rows);
      else patch(0, r / rows, 1, (r + 1) / rows);
    });
    else if (trick === 9) { // Two suns
      for (const [t, turn] of [[0.3, 0], [0.92, 1]]) {
        const [x, y] = at(0, t);
        for (let i = Math.ceil(rows * 0.6); i > 0; i--) pen.clip((c) => c.rect(-1, turn ? at(0, 0.6)[1] : -1, 2, turn ? 2 : at(0, 0.6)[1] + 1), () => pen.disc((i + turn) % 2 ? a : b, x, y, (far * 1.05 * i) / Math.ceil(rows * 0.6)));
      }
    } else if (trick === 10) bands(a, (c) => { // Lightning
      const teeth = Math.max(3, Math.round(4 * fine));
      for (let r = -1; r < rows; r++) {
        const zig = (i: number, down: number): Dot => at(round(-1 + i / teeth), (r + down + (i % 2 ? 0.8 : 0)) / rows);
        c.moveTo(...zig(0, 0));
        for (let i = 1; i <= teeth * 2; i++) c.lineTo(...zig(i, 0));
        for (let i = teeth * 2; i >= 0; i--) c.lineTo(...zig(i, 0.5));
        c.closePath();
      }
    });
    else if (trick === 11) bands(a, (c) => { // Triangles that grow
      for (let r = 0; r < rows; r++) for (let i = 0; i < n; i++) {
        const u = -1 + ((i + (r % 2) * 0.5) * 2) / n;
        c.moveTo(...at(round(u), (r + 1) / rows));
        c.lineTo(...at(round(u + 1 / n), r / rows));
        c.lineTo(...at(round(u + 2 / n), (r + 1) / rows));
        c.closePath();
      }
    });
    else patches(a, (patch) => { // Steps that lean
      for (let r = 0; r < rows; r++) for (let i = -1; i < n; i++) {
        const u = -1 + ((i + (r % 4) * 0.25 + 0.1) * 2) / n;
        patch(u, r / rows, u + 1 / n, (r + 1) / rows);
      }
    });
  });
}

// ── Dancers ─────────

interface Own extends Partial<Extras> {
  size?: number;
  change?: Partial<Wear>;
  mirror?: boolean;
  lift?: number;
}

function lady(pen: Pen, hall: Hall, k: number, x: number, pose: Partial<Pose>, dress: Partial<Gown>, own: Own = {}) {
  const { serial, look, fine, wall } = hall;
  const { wear } = hall.someone(k);
  const { size = 1, lift = 0 } = own;
  const full = posed(pose);
  const made: Gown = { cut: (['bell', 'trapeze', 'fan', 'tulip', 'ball', 'tube'] as const)[wrap(serial + k, 6)], trick: wrap(serial * 2 + k * 5, TRICKS), pair: pairOf(hall, k), ...dress };
  const pin = distinct(wear.hair, [made.pair[0], hall.colors[wrap(k + serial, hall.colors.length)], look.pale], 80);
  pen.at(x, -lift, size, (p) => drawPerson(p, { ...wear, top: wear.skin, low: wear.skin, shoe: distinct(wall, [made.pair[0], look.ink, look.pale], 60), cut: 'skirt', beard: 0, child: false, style: [5, 1, 5, 4][wrap(serial + k, 4)], specs: false, ...own.change }, full, {
    mood: 'smile',
    print: () => undefined,
    lap: (q) => q.at(full.neck[0], full.neck[1], 1, (g) => gown(g, made, fine, [(full.hip[0] - full.neck[0]) * 1.1, 0])),
    hat: (h) => {
      h.limb(pin, [[-1.02, -0.36], [0, -0.74], [1.02, -0.36]], [0.13, 0.13, 0.13]);
      h.ball(pin, 0.72, -0.62, 0.24);
    },
    ...own,
  }), 0, own.mirror, pen.rim / size);
}

function gent(pen: Pen, hall: Hall, k: number, x: number, pose: Partial<Pose>, cloth: { kind?: number; pair?: Pair; size?: number } = {}, own: Own = {}) {
  const { serial, look, fine } = hall;
  const { wear } = hall.someone(k);
  const { size = 1, lift = 0 } = own;
  const [a, b] = cloth.pair ?? pairOf(hall, k);
  const print: Print = { kind: cloth.kind ?? [8, 6, 1, 9, 3, 5, 14][wrap(serial + k, 7)], base: b, a, b: a, size: (cloth.size ?? 0.075) / fine ** 0.6 };
  const paint = (p: Pen) => fill(p, print, [-0.6, -1.3, 0.6, 0.1]);
  pen.at(x, -lift, size, (p) => drawPerson(p, { ...wear, top: b, low: b, shoe: look.ink, cut: 'trousers', child: false, style: [0, 7, 6, 0][wrap(serial + k, 4)], ...own.change }, posed(pose), {
    print: paint,
    sleeves: paint,
    trousers: paint,
    mood: 'smile',
    torso: (t) => {
      t.facet(look.pale, [-0.035, -0.02], [0.035, -0.02], [0, 0.13]);
      for (const s of [-1, 1]) t.poly(a, [[0, 0.02], [s * 0.05, -0.01], [s * 0.05, 0.05]], 0.008);
    },
    ...own,
  }), 0, own.mirror, pen.rim / size);
}

const SWING: Partial<Pose> = { hands: [[-0.27, -0.94], [0.29, -0.78]], arms: [-1, 1], feet: [[-0.05, 0], [0.2, -0.12]], legs: [-1, -1], face: 0.4 };
const TWIST: Partial<Pose> = { hip: [-0.05, -0.44], neck: [0.06, -0.75], hands: [[-0.24, -0.6], [0.35, -0.68]], arms: [-1, -1], feet: [[-0.16, 0], [0.12, 0]], legs: [1, 1], face: 0.5 };

interface Scene {
  wide: number;
  draw: (pen: Pen, hall: Hall) => void;
}

const SCENES: readonly Scene[] = [
  { wide: 2.15, draw: (pen, hall) => { // So round that people walk around it
    const { look } = hall;
    lady(pen, hall, 0, 0.06, { hands: [[-0.3, -0.72], [0.3, -0.72]], arms: [1, -1], face: 0.2, feet: [[-0.05, 0], [0.05, 0]] }, { cut: 'ball', trick: 0, wide: 1.5, long: 0.76, pair: [look.ink, look.pale] }, { size: 1.12, mood: 'closed' });
    gent(pen, hall, 1, -0.78, { ...WALK, hands: [[-0.12, -0.58], [0.2, -0.62]], arms: [1, -1] }, {}, { size: 0.9, mood: 'open', held: [null, (p) => p.at(0.05, -0.03, 1, (m) => {
      m.poly(look.pale, [[-0.1, -0.06], [-0.03, -0.03], [0.04, -0.06], [0.11, -0.03], [0.11, 0.09], [0.04, 0.06], [-0.03, 0.09], [-0.1, 0.06]]);
      m.curve(near(look, 5, 0.46), 0.014, [[-0.07, 0.03], [0, -0.01], [0.05, 0.04], [0.09, 0]]);
    })] });
    lady(pen, hall, 2, 0.86, { ...WALK, hands: [[-0.17, -0.55], [0.28, -0.96]], arms: [1, 1] }, { cut: 'trapeze', long: 0.5 }, { size: 0.76, change: { child: true, style: 3 }, mood: 'open' });
  } },
  { wide: 1.55, draw: (pen, hall) => { // Whose arm is this?
    const pair = pairOf(hall, 0);
    const stripes: Print = { kind: 1, base: pair[1], a: pair[0], b: pair[0], size: 0.07 / hall.fine ** 0.6 };
    lady(pen, hall, 1, 0.24, { hip: [0, -0.46], neck: [-0.02, -0.79], hands: [[-0.33, -0.7], [-0.16, -0.98]], arms: [1, -1], face: -0.6 }, { cut: 'bell', trick: 3, pair }, { mood: 'open', change: { top: pair[1] }, sleeves: (p) => fill(p, stripes, [-0.6, -1.3, 0.6, 0]) });
    gent(pen, hall, 0, -0.24, { hands: [[0.12, -0.52], [0.3, -0.7]], arms: [-1, -1], face: 0.6, nod: 0.1 }, { kind: 1, pair, size: 0.07 }, { mood: 'sour', change: { beard: 1 } });
  } },
  { wide: 1.5, draw: (pen, hall) => { // The waiter should not look
    const { look, wall } = hall;
    const white = distinct(wall, [look.pale, look.ink], 40);
    gent(pen, hall, 0, 0, { hip: [0.06, -0.47], neck: [-0.05, -0.78], hands: [[-0.3, -0.95], [0.27, -0.84]], arms: [-1, 1], feet: [[-0.15, 0], [0.16, -0.05]], legs: [1, -1], face: 0, nod: -0.16 }, { kind: 11, pair: [look.ink, white] }, { change: { style: 0 }, mood: 'open', print: (p) => p.flat(look.ink, -0.6, -1.2, 1.2, 1.3), sleeves: () => undefined, trousers: (p) => p.flat(look.ink, -0.6, -1.2, 1.2, 1.3), held: [(p) => p.at(-0.02, -0.04, 1, (t) => {
      t.ball(near(look, 44, 0.66), 0, 0, 0.22, 0.035);
      for (const [i, x] of [-0.15, -0.03, 0.1].entries()) t.at(x, -0.01, 1, (g) => {
        g.poly(withAlpha(look.pale, 0.9), [[-0.04, -0.15], [0.04, -0.15], [0, -0.06]]);
        g.line(look.ink, 0.012, [0, -0.06], [0, 0]);
        g.disc(near(look, 5 + i * 60, 0.5), 0, -0.125, 0.026, 0.014);
      }, -0.4 + i * 0.1);
    }, -0.32), null] });
    // Everything turns
    const curl = distinct(wall, [near(look, 44, 0.66), look.pale, look.ink], 70);
    for (const [x, y, s] of [[0.14, -1.18, 0.1], [0.4, -1.08, 0.07]]) pen.stroke(curl, 0.026, (c) => {
      for (let i = 0; i < 22; i++) c.lineTo(...polar(s * (i / 21), i * 0.6, x, y));
    });
  } },
  { wide: 2.25, draw: (pen, hall) => { // One dress is plain, and it is the star
    const { look, wall } = hall;
    const red = distinct(wall, [near(look, 4, 0.46), ...hall.colors, look.ink], 90);
    pen.disc(lerpColor(wall, look.pale, look.night ? 0.2 : 0.55), 0, -0.02, 0.62, 0.09);
    lady(pen, hall, 0, 0, { hands: [[-0.26, -0.98], [0.2, -0.54]], arms: [-1, -1], feet: [[-0.04, 0], [0.12, -0.02]], face: 0.3, nod: -0.08 }, { cut: 'bell', trick: TRICKS, pair: [red, red], sway: 0.5, long: 0.68, wide: 1.1 }, { size: 1.08, mood: 'closed' });
    for (const [a, r] of [[-2.2, 0.62], [-0.9, 0.62], [-1.55, 1.42], [-2.9, 0.5]]) pen.poly(distinct(wall, [near(look, 46, 0.74), look.pale], 60), starDots(4, 0.07, 0.36, ...polar(r, a, 0, -0.75)), 0.01);
    lady(pen, hall, 1, -0.76, { hands: [[-0.07, -0.72], [0.09, -0.72]], arms: [1, -1], face: 0.6 }, { cut: 'trapeze' }, { size: 0.92, mood: 'open' });
    gent(pen, hall, 2, 0.8, { hands: [[-0.09, -0.7], [0.12, -0.5]], arms: [1, -1], face: -0.6 }, {}, { size: 0.95, mood: 'open' });
  } },
  { wide: 1.9, draw: (pen, hall) => { // Leans on one arm
    gent(pen, hall, 0, -0.28, { hip: [-0.04, -0.46], neck: [0.05, -0.78], hands: [[0.14, -0.99], [0.34, -0.62]], arms: [-1, -1], feet: [[-0.22, 0], [0.16, 0]], legs: [-1, -1], face: 0.6, nod: 0.12 });
    lady(pen, hall, 1, 0.24, { hip: [0.0, -0.44], neck: [0.27, -0.64], hands: [[0.0, -0.76], [0.55, -0.5]], arms: [1, 1], feet: [[-0.08, 0], [-0.3, -0.2]], legs: [1, 1], face: 0.2, nod: 0.5 }, { cut: 'fan', long: 0.56, wide: 0.9 }, { mood: 'laugh' });
  } },
  { wide: 1.3, draw: (pen, hall) => lady(pen, hall, 0, 0, SWING, { sway: -0.8 }, { mood: 'laugh' }) },
  { wide: 1.55, draw: (pen, hall) => { // He has found his wallpaper
    const { look, fine } = hall;
    const pair = pairOf(hall, 0);
    const size = 0.1 / fine ** 0.6;
    const print: Print = { kind: 8, base: pair[1], a: pair[0], b: pair[0], size };
    const panel = (c: Ctx) => c.roundRect(-0.62, -1.2, 1.24, 1.2, 0.02);
    pen.form(pair[1], panel);
    pen.clip(panel, () => fill(pen, print, [-0.62, -1.2, 0.62, 0]));
    pen.stroke(near(look, 40, 0.6), 0.045, panel);
    gent(pen, hall, 1, 0, { hands: [[-0.3, -0.9], [0.3, -0.9]], arms: [-1, 1], feet: [[-0.13, 0], [0.13, 0]], face: 0 }, { kind: 8, pair, size: 0.1 }, { mood: 'laugh', change: { style: 0, beard: 1 } });
  } },
  { wide: 1.75, draw: (pen, hall) => { // Twist
    lady(pen, hall, 0, -0.38, TWIST, { cut: 'trapeze', long: 0.46 }, { mood: 'laugh', change: { style: 5 } });
    pen.at(0.42, 0, 1, (p) => gent(p, hall, 1, 0, TWIST, {}, { mood: 'open' }), 0, true);
  } },
  { wide: 1.75, draw: (pen, hall) => { // The same trick, three sizes
    const trick = wrap(hall.serial * 5 + 1, TRICKS);
    for (const [i, s] of [1.04, 0.84, 0.62].entries()) lady(pen, hall, i, [-0.5, 0.12, 0.6][i], { hands: [[-0.28, -0.6], [0.28, -0.6]], arms: [-1, 1], face: -0.3, feet: [[-0.05, 0], [0.05, 0]] }, { cut: 'tulip', trick, pair: pairOf(hall, i) }, { size: s, mood: (['calm', 'smile', 'laugh'] as const)[i], change: { child: i === 2, style: 5 } });
  } },
  { wide: 1.45, draw: (pen, hall) => { // Great-grandmother leads
    const { look } = hall;
    lady(pen, hall, 0, -0.02, { ...SWING, hip: [0.02, -0.44], neck: [-0.05, -0.74], hands: [[-0.29, -0.9], [0.28, -0.98]], arms: [-1, 1] }, { cut: 'bell', trick: 6, sway: 0.6, wide: 1.1 }, { size: 0.9, mood: 'laugh', change: { style: 1, hair: lerpColor(look.pale, look.ink, 0.1), specs: true }, held: [null, (p) => {
      p.limb(near(look, 26, 0.36), [[-0.02, 0.1], [0.06, -0.3]], [0.015], 0.008);
      p.arc(near(look, 26, 0.36), 0.03, 0.02, -0.31, 0.04, Math.PI, TAU);
    }] });
  } },
];

// scheme-mode: semantic — one calm tone for each wall, the dresses in pairs of ink, pale and one colour of the palette
export const opArtDressDance: PatternGenerator = {
  name: 'op-art-dress-dance',
  displayName: 'Op Art Dress Dance',
  description:
    'Every dress is a trick for the eye: one is so round that people walk past it with a map, two partners in the same stripes cannot find their own arms, the waiter is dizzy, and the only plain dress is the star of the evening.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'dancerSize');
    const fine = getParam(options, paramDefs, 'dressPattern');
    const ballroom = getParam(options, paramDefs, 'ballroom');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const order = mixed(SCENES, forkRand(rand)).map((scene) => ({ ...scene, wide: scene.wide * mix(1, size, 0.85) * 0.88 }));
    const peopleAt = forkPlaces(rand);
    const hallAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.41, 90, 0.012);

    const colors = look.brights;
    const second = night ? pale : ink;
    const down = 1.72 * mix(1, size, 0.7);
    const offY = 0.72 + (slideY - 0.5) * 0.35;
    const reach = halfX + 0.1;
    const start = Math.floor(first * 40);
    for (const row of repeats(offY, down, halfY, 0.5)) {
      const base = offY + row * down;
      const top = base + 0.2 - down;
      const [shift, from] = rolls(hallAt(row, 0), 2);
      const wall = look.single ? lerpColor(bg, second, 0.12 + wrap(row, 2) * 0.1) : lerpColor(bg, colors[wrap(row + start, colors.length)], night ? 0.24 : 0.36);
      pen.flat(wall, -reach, top, reach * 2, down);
      // Lamps like moons
      const lit = lerpColor(wall, near(look, 48, 0.88), night ? 0.75 : 0.7);
      for (const i of repeats(shift * 1.9, 1.9, halfX, 0.5)) {
        const [there, r, long] = rolls(hallAt(row, i, 1), 3);
        if (there > ballroom) continue;
        const [x, y] = [shift * 1.9 + i * 1.9, top + 0.24 + long * 0.12];
        pen.line(lerpColor(wall, second, 0.4), 0.018, [x, top], [x, y]);
        for (const [k, grow] of [1.55, 1].entries()) pen.disc(k ? lit : withAlpha(lit, 0.35), x, y, (0.12 + r * 0.05) * grow);
      }
      // A smooth floor
      const floor = lerpColor(wall, second, night ? 0.16 : 0.2);
      pen.flat(floor, -reach, base - 0.09, reach * 2, 0.3);
      pen.flat(lerpColor(floor, pale, 0.4), -reach, base - 0.1, reach * 2, 0.022);
      for (const { item, x, index } of chain(order, (from + row * 0.29) * 15, halfX, 1.2)) {
        const own = rolls(peopleAt(index, row), 2);
        const serial = index * 2 + row * 3 + start;
        const hall: Hall = { look, colors, wall, fine, serial, someone: (k) => outfitOf(look, peopleAt(index, row, k + 1), wall, serial + k) };
        const foot = base + (index % 2 ? 0.06 : 0.0);
        pen.disc(withAlpha(ink, night ? 0.4 : 0.2), x, foot + 0.01, item.wide * 0.4, 0.028);
        pen.at(x, foot, size, (p) => item.draw(p, hall), 0, own[0] < 0.5);
      }
    }
    ctx.restore();
  },
};
