import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'riverTurns', label: 'River Turns', min: 0.3, max: 1.3, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'hatSize', label: 'Hat Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'finders', label: 'Finders', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, from = 0, to = 1) => Math.max(from, Math.min(to, value));
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Strong colours of the palette, one after the other, at the given brightnesses */
const tonesOf = (look: Look, levels: readonly number[], start = 0): string[] =>
  levels.map((level, i) => (look.single ? lerpColor(look.ink, look.pale, level) : toned(look, ring(look.brights, i + start), level)));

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
    paint(color, 0);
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
    ctx.strokeStyle = color;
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'chef' | 'sailor' | 'turban' | 'beret' | 'topper' | 'brim' | 'party';

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'blow';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  cap: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full */
  beard: number;
  cut: 'trousers' | 'shorts' | 'skirt' | 'dress' | 'coat' | 'robe';
  /** Length of the sleeves, from 0 to 1 */
  sleeve: number;
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe, 5 checks, 6 leaves */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, change: Partial<Wear> = {}, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 18);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors, pale].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = pick(look.skins, own[0]);
  const top = change.top ?? distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'shorts'] as const, own[8]);
  const child = change.child ?? own[11] < 0.22;
  const old = own[13] < 0.16;
  const hair = distinct(skin, [old ? lerpColor(ink, pale, 0.74) : pick(look.hairs, own[5]), ...look.hairs, ink], 55);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    hat: 'none',
    cap: distinct(hair, [pick(colors, own[17]), ...colors, pale], 80),
    style: Math.floor(own[9] * 8),
    beard: (cut === 'trousers' || cut === 'shorts') && !child && own[12] < 0.45 ? 1 + Math.floor((own[12] / 0.45) * 2) : 0,
    cut,
    sleeve: own[16] < 0.4 ? 0.42 : 1,
    cloth: Math.floor(own[10] * 7),
    wide: 0.95 + own[14] ** 1.6 * 0.5,
    child,
    specs: own[15] < 0.15,
    ...change,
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
  /** Stretched toes */
  point?: boolean;
}

const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });

interface Extras {
  mood?: Mood;
  /** Drawn on the head (radius one), on the chest, behind the back, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  behind?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
  /** A bold print on the clothes, kept inside their outline */
  print?: (pen: Pen) => void;
  /** An animal's head instead of a person's; radius one */
  head?: (pen: Pen, face: number, mood: Mood) => void;
}

function drawHat(pen: Pen, hat: Hat, color: string, face: number, back: boolean) {
  const { look } = pen;
  const s = back ? 0 : face * 0.3;
  const dome = (low = -0.36, high = -1.55) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.12, high, 1.12, high, 1.06, low);
    c.quadraticCurveTo(0, low - 0.2, -1.06, low);
    c.closePath();
  };
  const band = distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80);
  if (hat === 'cap') {
    pen.form(color, dome());
    if (!back) pen.form(deep(look, color, 0.24), (c) => {
      c.moveTo(-0.74 + face * 0.5, -0.5);
      c.quadraticCurveTo(face * 1.3, -0.12, 0.74 + face * 0.5, -0.5);
      c.quadraticCurveTo(face * 0.8, -0.74, -0.74 + face * 0.5, -0.5);
    });
    pen.ball(deep(look, color, 0.24), 0, -1.25, 0.11, 0.08, 0, 0);
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.36, -1.8));
    pen.clip(dome(-0.36, -1.8), () => pen.curve(light(look, color, 0.5), 0.2, [[-1.1, -0.86], [0, -1.02], [1.1, -0.86]]));
    pen.limb(light(look, color, 0.4), [[-1.04, -0.42], [0, -0.58], [1.04, -0.42]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.55, 0.32);
  } else if (hat === 'straw' || hat === 'brim') {
    const flat = hat === 'straw' ? 1.7 : 1.4;
    pen.ball(color, 0, -0.52, flat, 0.34);
    const crown = (c: Ctx) => {
      c.moveTo(-0.84, -0.56);
      c.bezierCurveTo(-0.84, hat === 'straw' ? -1.6 : -1.9, 0.84, hat === 'straw' ? -1.6 : -1.9, 0.84, -0.56);
      c.quadraticCurveTo(0, -0.38, -0.84, -0.56);
      c.closePath();
    };
    pen.form(color, crown);
    pen.clip(crown, () => pen.curve(band, 0.24, [[-0.9, -0.72], [0, -0.54], [0.9, -0.72]]));
  } else if (hat === 'topper') {
    pen.ball(color, 0, -0.6, 1.36, 0.28);
    pen.form(color, (c) => {
      c.moveTo(-0.78, -0.62);
      c.lineTo(-0.86, -1.95);
      c.quadraticCurveTo(0, -2.12, 0.86, -1.95);
      c.lineTo(0.78, -0.62);
      c.quadraticCurveTo(0, -0.42, -0.78, -0.62);
      c.closePath();
    });
    pen.curve(band, 0.2, [[-0.72, -0.78], [0, -0.6], [0.72, -0.78]]);
  } else if (hat === 'chef') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.5], [0.62, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.8, -1.36, 1.6, 0.9, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.2], [x, -0.72]);
  } else if (hat === 'sailor') {
    pen.blob(color, [[-0.94, -0.72], [-1.24, -1.1], [-0.6, -1.42], [0.6, -1.42], [1.24, -1.1], [0.94, -0.72]]);
    pen.limb(band, [[-0.98, -0.46], [0, -0.62], [0.98, -0.46]], [0.15, 0.15, 0.15]);
    pen.ball(near(look, 4, 0.42), 0, -1.42, 0.18);
  } else if (hat === 'beret') {
    pen.blob(color, [[-1.0, -0.5], [-1.3 + s, -0.96], [-0.3, -1.42], [0.9 + s, -1.24], [1.3 + s, -0.76], [1.0, -0.5], [0, -0.66]]);
    pen.line(deep(look, color, 0.4), 0.12, [0, -1.4], [0.06, -1.6]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.1, -0.34], [-1.2, -1], [-0.5, -1.55], [0.5, -1.55], [1.2, -1], [1.1, -0.34], [0, -0.6]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.2, -0.5 - k * 0.32], [k * 0.14, -0.72 - k * 0.3], [1 - k * 0.08, -0.62 - k * 0.3]]);
  } else if (hat === 'scarf') {
    if (back) pen.poly(color, [[-1.06, -0.4], [-0.6, -1.2], [0.6, -1.2], [1.06, -0.4], [0, 0.7]]);
    else {
      pen.form(color, (c) => {
        c.moveTo(-1.04, 0.1);
        c.bezierCurveTo(-1.3, -1.5, 1.3, -1.5, 1.04, 0.1);
        c.quadraticCurveTo(0.7, -0.62 , s, -0.66);
        c.quadraticCurveTo(-0.7, -0.62, -1.04, 0.1);
        c.closePath();
      });
      if (pen.pixel > 12) for (const x of [-0.6, 0, 0.6]) pen.disc(band, x, -0.92 + Math.abs(x) * 0.2, 0.09);
    }
  } else if (hat === 'band') pen.curve(color, 0.24, [[-0.96, -0.32], [s * 0.5, -0.58], [0.96, -0.32]]);
  else if (hat === 'party') {
    const cone: readonly Dot[] = [[-0.56, -0.74], [0.1, -2.1], [0.62, -0.72]];
    pen.poly(color, cone);
    pen.clip((c) => cone.forEach((dot) => c.lineTo(...dot)), () => {
      for (const y of [-0.92, -1.36, -1.8]) pen.line(band, 0.14, [-0.8, y + 0.16], [0.8, y - 0.16]);
    });
    pen.ball(light(look, color, 0.6), 0.1, -2.12, 0.2);
  }
}

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs' | 'hat' | 'cap'>, face: number, back = false, mood: Mood = 'smile', more?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, beard, specs, hat, cap } = wear;
  const covered = hat === 'chef' || hat === 'turban' || hat === 'scarf';
  const style = covered && (wear.style === 1 || wear.style === 4) ? 0 : wear.style;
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
    drawHat(pen, hat, cap, face, true);
    more?.(pen);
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
  // Coloured frames with tinted glass
  const frame = distinct(skin, [near(look, 8, 0.36), near(look, 215, 0.3), line], 80);
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, mood === 'blow' ? 0.24 : 0.17, mood === 'blow' ? 0.2 : 0.12);
    if (mood === 'closed' || mood === 'laugh' || mood === 'blow') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) pen.form(withAlpha(near(look, 200, 0.55), 0.4), (c) => c.ellipse(x, eyeY + 0.02, 0.27, 0.25, 0, 0, TAU), 0.05, frame);
  }
  if (specs) pen.line(frame, 0.09, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.025);
  if (mood === 'open' || mood === 'blow') pen.disc(line, s, y + 0.02, mood === 'blow' ? 0.09 : 0.15, mood === 'blow' ? 0.09 : 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  drawHat(pen, hat, cap, face, false);
  more?.(pen);
}

/** Fewer and simpler forms, for people of a few pixels */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose, extra: Extras) {
  const { skin, hair, top, low, cut, hat, cap, child } = wear;
  if (extra.behind) pen.at(neck[0], neck[1], 1, extra.behind);
  for (const i of [0, 1]) pen.line(cut === 'trousers' || cut === 'coat' ? low : skin, 0.09, hip, feet[i]);
  if (cut !== 'trousers' && cut !== 'shorts') pen.facet(cut === 'skirt' ? low : top, [hip[0] - 0.07, hip[1] - 0.08], [hip[0] + 0.07, hip[1] - 0.08], [hip[0] + 0.15, hip[1] + (cut === 'robe' ? 0.38 : 0.24)], [hip[0] - 0.15, hip[1] + (cut === 'robe' ? 0.38 : 0.24)]);
  pen.line(top, 0.17, between(neck, hip, 0.2), between(neck, hip, 0.9));
  const size = child ? 0.13 : 0.105;
  const far = Math.hypot(neck[0] - hip[0], neck[1] - hip[1]) || 1;
  const [x, y] = [neck[0] + ((neck[0] - hip[0]) / far) * size, neck[1] + ((neck[1] - hip[1]) / far) * size];
  pen.disc(hat === 'none' ? hair : cap, x, y - size * 0.3, size * 1.1);
  pen.disc(skin, x, y + size * 0.15, size * 0.88, size * 0.84);
  if (extra.hat) pen.at(x, y, size, extra.hat);
  for (const i of [0, 1]) {
    pen.line(top, 0.07, between(neck, hip, 0.15), hands[i]);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  }
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  if (pen.pixel < 24 && !extra.head) return drawTinyPerson(pen, wear, pose, extra);
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child, sleeve } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1], point = false } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut !== 'trousers' && cut !== 'coat';
  const thick = 0.75 + wide * 0.25;
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], (bare ? [0.04, 0.034, 0.025] : [0.054, 0.046, 0.036]).map((w) => w * thick));
    if (cut === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.056 * thick, 0.056 * thick]);
    const [x, y] = foot;
    if (point) {
      const [dx, dy] = [foot[0] - knee[0], foot[1] - knee[1]];
      const far = Math.hypot(dx, dy) || 1;
      pen.limb(shoe, [foot, [x + (dx / far) * 0.08, y + (dy / far) * 0.08]], [0.032, 0.016]);
    } else if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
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
    const tone = face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top;
    if (sleeve < 0.9) pen.limb(skin, [start, joint, hand], [0.034 * thick, 0.029 * thick, 0.023]);
    if (sleeve > 0.6) pen.limb(tone, [start, joint, between(joint, hand, 0.74)], [0.042 * thick, 0.035 * thick, 0.031]);
    else if (sleeve > 0) pen.limb(tone, [start, between(start, joint, sleeve * 1.7)], [0.043 * thick, 0.041 * thick]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (extra.behind) pen.at(neck[0], neck[1], 1, extra.behind, lean);
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'robe' ? 0.41 : cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : cut === 'robe' ? 0.135 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  // A skirt ends above the knees of somebody who sits
  const drop = Math.min(hem, Math.max(0.09, (Math.max(feet[0][1], feet[1][1]) - hip[1]) * (cut === 'robe' ? 0.9 : 0.62)));
  const wave = clamp(sway * 0.6, -0.2, 0.2);
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + drop;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + wave, y);
    c.quadraticCurveTo(hip[0] + wave, y + 0.04, hip[0] + flare * wide + wave, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const trunk = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + drop, hip[0] + wave];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.08), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.06), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (extra.print) pen.clip(trunk, () => pen.at(neck[0], neck[1], 1, extra.print!, lean));
  else if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92, 1.16, 1.4, 1.64]) pen.line(trim, 0.026, on(t, -0.2), on(t, 0.2));
    if (cloth === 2) for (let i = 0; i < 40; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 5) * 0.21, ((i % 5) - 2) * 0.055 + (Math.floor(i / 5) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.2), on(0.32, 0.2), on(0.56, 0.2), on(0.56, -0.2));
    if (cloth === 5) {
      for (const t of [0.14, 0.44, 0.74, 1.04, 1.34, 1.64]) pen.line(withAlpha(trim, 0.75), 0.03, on(t, -0.2), on(t, 0.2));
      for (const a of [-0.09, -0.03, 0.03, 0.09]) pen.line(withAlpha(trim, 0.75), 0.022, on(-0.1, a), on(2, a * 1.3));
    }
    if (cloth === 6) for (let i = 0; i < 24; i++) pen.disc(trim, ...on(0.1 + Math.floor(i / 4) * 0.26, ((i % 4) - 1.5) * 0.06 + (Math.floor(i / 4) % 2) * 0.03), 0.021, 0.009, i % 2 ? 0.7 : -0.7);
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + wave, hip[1] + drop - 0.035], [hip[0] + wave, hip[1] + drop - 0.012], [hip[0] + flare * wide * 1.1 + wave, hip[1] + drop - 0.035]]));
  if (cut === 'coat') pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  if ((cut === 'trousers' || cut === 'shorts') && top !== low) pen.clip(trunk, () => pen.facet(low, on(0.88, -0.2), on(0.88, 0.2), on(1.3, 0.2), on(1.3, -0.2)));
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.128 : 0.1;
  const tilt = lean * 0.6 + nod;
  pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => {
    if (!extra.head) return drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat);
    extra.head(head, face, extra.mood ?? 'smile');
    extra.hat?.(head);
  }, tilt);
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

// ── Animals ─────────

function drawBird(pen: Pen, body: string, wing: string, beak: string, pecks = false) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.18], [x + 0.02, 0]);
  pen.blob(body, [[-0.72, -0.32], [-0.3, -0.52], [0.1, -0.6], [0.34, -0.5], [0.36, -0.28], [0.1, -0.13], [-0.26, -0.16]]);
  const [hx, hy] = pecks ? [0.5, -0.2] : [0.32, -0.7];
  pen.limb(body, [[0.2, -0.42], [hx, hy]], [0.17, 0.14]);
  pen.facet(beak, [hx + 0.1, hy - 0.07], [hx + (pecks ? 0.22 : 0.32), hy + (pecks ? 0.16 : 0.02)], [hx + 0.08, hy + 0.08]);
  pen.disc(look.ink, hx + 0.04, hy - 0.03, 0.032);
  pen.blob(wing, [[-0.62, -0.3], [-0.2, -0.5], [0.16, -0.44], [0.08, -0.26], [-0.24, -0.22]]);
}

interface Land {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  straw: string;
  wood: string;
  water: string;
  foam: string;
}
const HATS = 13;

/** A hat about one unit wide. It floats with its brim at y = 0. */
function lostHat(pen: Pen, land: Land, kind: number, color: string, band: string) {
  const { look, white, gold, straw, line } = land;
  const crown = (w: number, h: number, top = 0.8, dent = 0) => (c: Ctx) => {
    c.moveTo(-w, 0);
    c.bezierCurveTo(-w, -h * 0.5, -w * top, -h, -w * top * 0.8, -h);
    c.quadraticCurveTo(0, -h + dent, w * top * 0.8, -h);
    c.bezierCurveTo(w * top, -h, w, -h * 0.5, w, 0);
    c.quadraticCurveTo(0, 0.12, -w, 0);
    c.closePath();
  };
  const ribbon = (w: number, h: number, tone: string, trace: (c: Ctx) => void) => pen.clip(trace, () => pen.curve(tone, h, [[-w * 1.1, -h * 0.35], [0, h * 0.2], [w * 1.1, -h * 0.35]]));
  if (kind === 0) {
    // Topper
    pen.ball(color, 0, 0, 0.5, 0.13);
    const tube = (c: Ctx) => {
      c.moveTo(-0.28, 0);
      c.quadraticCurveTo(-0.25, -0.3, -0.33, -0.56);
      c.quadraticCurveTo(0, -0.64, 0.33, -0.56);
      c.quadraticCurveTo(0.25, -0.3, 0.28, 0);
      c.quadraticCurveTo(0, 0.1, -0.28, 0);
      c.closePath();
    };
    pen.form(color, tube);
    ribbon(0.3, 0.15, band, tube);
    pen.ball(deep(look, color, 0.24), 0, -0.565, 0.325, 0.055);
  } else if (kind === 1 || kind === 2) {
    // Straw with a ribbon, or a flat boater
    pen.ball(straw, 0, 0, kind === 1 ? 0.6 : 0.52, 0.15);
    pen.stroke(deep(look, straw, 0.24), 0.018, (c) => c.ellipse(0, 0.0, kind === 1 ? 0.48 : 0.42, 0.1, 0, 0, TAU));
    const top = kind === 1 ? crown(0.29, 0.36, 0.95) : crown(0.28, 0.24, 1.2);
    pen.form(straw, top);
    ribbon(0.3, 0.13, band, top);
    if (kind === 1) for (const s of [-1, 1]) pen.ball(band, 0.27 + s * 0.055, -0.03, 0.06, 0.035, s * 0.5);
  } else if (kind === 3) {
    // Beret
    pen.blob(color, [[-0.36, 0], [-0.5, -0.16], [-0.2, -0.32], [0.26, -0.3], [0.52, -0.12], [0.36, 0.02], [0, 0.07]]);
    pen.line(deep(look, color, 0.4), 0.05, [0.02, -0.31], [0.05, -0.4]);
    pen.curve(light(look, color, 0.4), 0.025, [[-0.36, -0.15], [-0.18, -0.24], [0.02, -0.25]]);
  } else if (kind === 4) {
    // Bobble hat
    const top = crown(0.34, 0.5, 0.74);
    pen.form(color, top);
    pen.clip(top, () => {
      for (const y of [-0.36, -0.2]) pen.line(band, 0.06, ...Array.from({ length: 9 }, (_, i): Dot => [-0.4 + i * 0.1, y + (i % 2 ? 0.05 : -0.05)]));
    });
    pen.limb(band, [[-0.35, -0.02], [0, 0.05], [0.35, -0.02]], [0.075, 0.075, 0.075]);
    pen.ball(white, 0, -0.55, 0.12);
  } else if (kind === 5) {
    // Bowler
    pen.limb(color, [[-0.5, -0.07], [-0.28, 0.03], [0, 0.06], [0.28, 0.03], [0.5, -0.07]], [0.045, 0.06, 0.06, 0.06, 0.045]);
    const top = crown(0.31, 0.43, 1);
    pen.form(color, top);
    ribbon(0.32, 0.13, band, top);
  } else if (kind === 6) {
    // The very wide one from the festival
    pen.form(color, (c) => {
      c.moveTo(-0.66, -0.1);
      c.quadraticCurveTo(-0.5, 0.2, 0, 0.2);
      c.quadraticCurveTo(0.5, 0.2, 0.66, -0.1);
      c.quadraticCurveTo(0.4, 0.04, 0, 0.02);
      c.quadraticCurveTo(-0.4, 0.04, -0.66, -0.1);
    });
    const top = crown(0.22, 0.5, 0.6);
    pen.form(color, top);
    ribbon(0.24, 0.13, band, top);
    for (let i = -4; i <= 4; i++) pen.ball(i % 2 ? band : white, i * 0.13, 0.155 - i * i * 0.011, 0.032);
  } else if (kind === 7) {
    // Bell shaped, with a flower
    const top = crown(0.38, 0.46, 0.86);
    pen.form(color, top);
    ribbon(0.4, 0.13, band, top);
    for (let i = 0; i < 5; i++) pen.ball(white, ...polar(0.075, (i / 5) * TAU, 0.22, -0.13), 0.052);
    pen.disc(gold, 0.22, -0.13, 0.045);
  } else if (kind === 8) {
    // Captain
    pen.blob(white, [[-0.3, -0.08], [-0.46, -0.28], [-0.2, -0.4], [0.2, -0.4], [0.46, -0.28], [0.3, -0.08]]);
    pen.limb(color, [[-0.31, -0.06], [0, 0.0], [0.31, -0.06]], [0.065, 0.065, 0.065]);
    pen.form(line, (c) => {
      c.moveTo(-0.26, 0.02);
      c.quadraticCurveTo(0, 0.2, 0.26, 0.02);
      c.quadraticCurveTo(0, 0.08, -0.26, 0.02);
    });
    pen.ball(gold, 0, -0.16, 0.055);
  } else if (kind === 9) {
    // From a birthday
    const cone: readonly Dot[] = [[-0.27, 0.02], [0.04, -0.66], [0.29, 0.02], [0, 0.07]];
    pen.poly(color, cone);
    pen.clip((c) => cone.forEach((dot) => c.lineTo(...dot)), () => {
      for (const y of [0, -0.2, -0.4]) pen.line(band, 0.07, [-0.4, y + 0.06], [0.4, y - 0.06]);
    });
    pen.ball(gold, 0.04, -0.67, 0.075);
  } else if (kind === 10) {
    // Chef
    for (const [x, y, r] of [[-0.2, -0.36, 0.16], [0.2, -0.36, 0.16], [0, -0.44, 0.19]]) pen.ball(white, x, y, r);
    pen.box(white, -0.25, -0.33, 0.5, 0.34, 0.03);
    pen.flat(white, -0.23, -0.38, 0.46, 0.12);
    pen.line(color, 0.05, [-0.24, -0.05], [0.24, -0.05]);
  } else if (kind === 11) {
    // Checked, with flaps
    const top = crown(0.32, 0.38, 1);
    pen.form(color, top);
    pen.clip(top, () => {
      for (const x of [-0.24, -0.08, 0.08, 0.24]) pen.line(withAlpha(band, 0.7), 0.04, [x, -0.5], [x * 1.2, 0.2]);
      for (const y of [-0.28, -0.12]) pen.line(withAlpha(band, 0.7), 0.04, [-0.4, y], [0.4, y]);
    });
    for (const s of [-1, 1]) pen.form(color, (c) => {
      c.moveTo(s * 0.24, 0.02);
      c.quadraticCurveTo(s * 0.52, -0.04, s * 0.54, 0.07);
      c.quadraticCurveTo(s * 0.36, 0.13, s * 0.2, 0.06);
      c.closePath();
    });
    for (const s of [-1, 1]) pen.poly(band, [[0, -0.38], [s * 0.13, -0.46], [s * 0.13, -0.33]]);
  } else {
    // Feathered
    pen.limb(color, [[-0.54, -0.14], [-0.3, 0.02], [0, 0.06], [0.32, 0.02], [0.54, -0.1]], [0.05, 0.07, 0.07, 0.07, 0.05]);
    const top = crown(0.29, 0.36, 1, 0.1);
    pen.form(color, top);
    ribbon(0.3, 0.12, band, top);
    pen.limb(white, [[0.2, -0.1], [0.34, -0.42], [0.16, -0.62], [-0.02, -0.6]], [0.03, 0.09, 0.075, 0.02]);
  }
}

function net(pen: Pen, wood: string, mesh: string, length: number) {
  pen.line(wood, 0.035, [0, 0.14], [0, -length]);
  pen.form(withAlpha(mesh, 0.55), (c) => {
    c.moveTo(-0.13, -length - 0.1);
    c.bezierCurveTo(-0.15, -length + 0.22, 0.15, -length + 0.22, 0.13, -length - 0.1);
  });
  for (const d of [-0.05, 0.05]) pen.line(mesh, 0.012, [d, -length - 0.1], [d * 0.6, -length + 0.12]);
  pen.stroke(wood, 0.03, (c) => c.ellipse(0, -length - 0.1, 0.13, 0.055, 0, 0, TAU));
}

function frog(pen: Pen, { look, line, white, gold }: Land) {
  const green = near(look, 115, 0.56);
  pen.ball(green, 0, -0.14, 0.24, 0.17);
  pen.ball(lerpColor(green, white, 0.5), 0, -0.07, 0.15, 0.09, 0, 0);
  for (const s of [-1, 1]) {
    pen.ball(green, s * 0.12, -0.3, 0.08);
    pen.ball(gold, s * 0.12, -0.31, 0.05, 0.05, 0, 0);
    pen.disc(line, s * 0.12, -0.31, 0.028);
  }
  pen.arc(line, 0.02, 0, -0.22, 0.1, 0.3, Math.PI - 0.3);
}

const HIGH = 1.36;
const LONG = 2.7;
const BED = 0.29;

// scheme-mode: semantic — fields from softened palette tones, water from the blue side, hats in the pure foregrounds
export const riverOfLostHats: PatternGenerator = {
  name: 'river-of-lost-hats',
  displayName: 'River of Lost Hats',
  description:
    'The river collects hats and takes them to the sea. One has a frog as a tenant, a top hat has run aground, a duck has found its size, and at the bend an old lady waits every day for a blue one.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const riverTurns = getParam(options, paramDefs, 'riverTurns');
    const hatSize = getParam(options, paramDefs, 'hatSize');
    const finders = getParam(options, paramDefs, 'finders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.272, 58);
    const [slideX, slideY, first, hop, hue, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0072);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 250, 0.14), single ? 0 : 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const [offX, offY] = [(slideX - 0.5) * LONG, (slideY - 0.5) * HIGH];
    const land: Land = {
      look, line, white,
      gold: single ? by(0.84) : near(look, 45, 0.76),
      red: single ? by(0.24) : near(look, 5, 0.5),
      blue: single ? by(0.16) : near(look, 220, 0.44),
      green: single ? by(0.42) : near(look, 130, 0.46),
      straw: single ? by(0.92) : lerpColor(near(look, 45, 0.82), white, 0.3),
      wood: single ? by(0.4) : lerpColor(near(look, 28, 0.44), ink, 0.1),
      water: single ? by(night ? 0.34 : 0.56) : near(look, 200, night ? 0.44 : 0.64),
      foam: lerpColor(single ? by(0.6) : near(look, 200, 0.7), white, 0.55),
    };
    const colors = tonesOf(look, single ? [0.12, 0.3, 0.94, 0.2, 0.8] : [0.46, 0.54, 0.4, 0.6, 0.5, 0.44], Math.floor(hue * 6));
    const ground = single ? by(night ? 0.2 : 0.82) : night ? lerpColor(bg, near(look, 130, 0.3), 0.45) : lerpColor(near(look, 110, 0.74), pale, 0.42);
    const crops = single
      ? [by(night ? 0.24 : 0.86), by(night ? 0.16 : 0.78), by(night ? 0.28 : 0.9)]
      : [near(look, 100, 0.72), near(look, 45, 0.8), near(look, 150, 0.68), near(look, 28, 0.76), near(look, 75, 0.8)].map((color) => (night ? lerpColor(color, bg, 0.68) : lerpColor(color, pale, 0.4)));

    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Fields with bent corners, each worked in its own direction
    const [fieldW, fieldH] = [0.98, 0.68];
    const corner = (i: number, j: number): Dot => {
      const [a, b] = rolls(placeAt(j, i, 11), 2);
      return [offX + (i + (a - 0.5) * 0.36) * fieldW, offY + (j + (b - 0.5) * 0.36 + 0.12 * Math.sin(i * 1.3)) * fieldH];
    };
    for (const j of repeats(offY, fieldH, halfY, fieldH)) for (const i of repeats(offX, fieldW, halfX, fieldW)) {
      const own = rolls(placeAt(j, i, 12), 3);
      const color = ring(crops, i * 2 + j * 3 + Math.floor(own[0] * 2));
      const plot: readonly Dot[] = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
      const trace = (c: Ctx) => {
        plot.forEach((dot, k) => c[k ? 'lineTo' : 'moveTo'](...dot));
        c.closePath();
      };
      pen.form(color, trace, 0.035, lerpColor(ground, night ? pale : land.green, night ? 0.12 : 0.3));
      const mark = lerpColor(color, night ? pale : land.green, night ? 0.12 : 0.22);
      const [cx, cy] = [(plot[0][0] + plot[2][0]) / 2, (plot[0][1] + plot[2][1]) / 2];
      if (own[1] < 0.8) pen.clip(trace, () => pen.at(cx, cy, 1, (p) => {
        if (own[1] < 0.5) for (let k = -6; k <= 6; k++) p.line(mark, 0.028, [k * 0.12, -0.8], [k * 0.12, 0.8]);
        else for (let k = 0; k < 40; k++) p.disc(mark, ((k % 8) - 3.5) * 0.16 + (Math.floor(k / 8) % 2) * 0.08, (Math.floor(k / 8) - 2) * 0.16, 0.034, 0.024);
      }, own[2] * 3));
    }

    // Rivers: a slow wave each, and arms that lead from one into the next
    const rows = repeats(offY, HIGH, halfY, HIGH);
    const phase = (row: number) => rolls(placeAt(row, 0, 13), 1)[0] * TAU;
    const swing = 0.24 * riverTurns;
    const flow = (row: number, x: number) => offY + row * HIGH + Math.sin(((x - offX) / LONG) * TAU + phase(row)) * swing + Math.sin(((x - offX) / LONG) * TAU * 2.3 + phase(row) * 2) * swing * 0.2;
    const step = pen.pixel > 90 ? 0.12 : 0.22;
    const xs = Array.from({ length: Math.ceil((halfX * 2 + 1) / step) + 1 }, (_, i) => -halfX - 0.5 + i * step);
    const arms: { from: Dot; to: Dot; points: Dot[] }[] = [];
    for (const row of rows) for (const k of repeats(offX, LONG * 1.4, halfX, LONG)) {
      const x = offX + (k + wrapIndex(row, 2) * 0.5) * LONG * 1.4;
      const [from, to]: [Dot, Dot] = [[x, flow(row, x)], [x + 0.95, flow(row + 1, x + 0.95)]];
      arms.push({ from, to, points: [from, [x + 0.3, from[1] + 0.3], [x + 0.62, (from[1] + to[1]) / 2 + 0.1], [x + 0.78, to[1] - 0.22], to] });
    }
    const bank = single ? by(night ? 0.5 : 0.96) : lerpColor(near(look, 42, 0.8), night ? bg : pale, night ? 0.4 : 0.4);
    for (const [color, extra] of [[lerpColor(bank, line, 0.35), 0.1], [bank, 0.075], [land.water, 0]] as const) {
      for (const { points } of arms) pen.curve(color, 0.24 + extra, points);
      for (const row of rows) pen.line(color, BED * 2 + extra, ...xs.map((x): Dot => [x, flow(row, x)]));
    }
    for (const { points } of arms) pen.curve(land.foam, 0.018, points.slice(1, 4).map(([x, y]): Dot => [x + 0.03, y]));
    for (const row of rows) for (const i of repeats(offX, 0.45, halfX, 0.45)) {
      const [x, lift] = [offX + i * 0.45, (wrapIndex(i * 2 + row, 5) - 2) * 0.1];
      pen.curve(land.foam, 0.018, [0, 0.09, 0.18, 0.27].map((d, k): Dot => [x + d, flow(row, x + d) + lift + (k % 2 ? 0.018 : -0.018)]));
    }

    // A few trees, one of them has caught a hat
    for (const row of rows) for (const i of repeats(offX, 1.8, halfX, 1)) {
      const own = rolls(placeAt(row, i, 21), 4);
      const x = offX + (i + 0.3 + own[0] * 0.4) * 1.8;
      const y = Math.min(flow(row, x), flow(row, x + 0.2)) + HIGH * 0.5 + 0.12;
      if (arms.some(({ points }) => points.some(([a, b]) => Math.hypot(a - x, b - y + 0.1) < 0.36))) continue;
      const leaf = night ? lerpColor(land.green, bg, 0.3) : land.green;
      pen.line(land.wood, 0.05, [x, y], [x, y - 0.2]);
      pen.ball(leaf, x, y - 0.3, 0.17, 0.19);
      pen.curve(lerpColor(leaf, white, 0.35), 0.018, [[x - 0.09, y - 0.36], [x - 0.02, y - 0.41], [x + 0.05, y - 0.39]]);
      if (own[1] < 0.4) pen.at(x + 0.04, y - 0.45, 0.36, (p) => lostHat(p, land, 1 + Math.floor(own[2] * 8), pick(colors, own[3]), white), 0.3);
    }

    const spots = repeats(offX, 0.9, halfX, 1);
    const kindOf = (row: number, i: number) => wrapIndex(i + row * (hop < 0.5 ? 3 : 4) + Math.floor(first * 9), 9);
    const wearFor = (row: number, i: number, n: number, change: Partial<Wear> = {}) => ({ ...wearOf(look, wearAt(row, i, n), ground, change), specs: false });
    // Bridges go under the people and over the water
    for (const row of rows) for (const i of spots) {
      if (kindOf(row, i) !== 4) continue;
      const x = offX + (i + 0.5) * 0.9;
      const y = flow(row, x);
      const plank = lerpColor(land.wood, white, 0.3);
      pen.at(x, y, 1, (p) => {
        p.poly(plank, [[-0.15, -0.42], [0.15, -0.42], [0.17, 0.42], [-0.17, 0.42]]);
        for (let k = 0; k < 9; k++) p.line(land.wood, 0.014, [-0.16, -0.34 + k * 0.085], [0.16, -0.34 + k * 0.085]);
        for (const s of [-1, 1]) {
          p.line(land.red, 0.035, [s * 0.16, -0.46], [s * 0.18, 0.4]);
          for (const d of [-0.44, 0, 0.38]) p.ball(land.red, s * 0.17, d, 0.035);
        }
      });
    }
    for (const row of rows) for (const i of spots) {
      const kind = kindOf(row, i);
      const own = rolls(placeAt(row, i), 8);
      const x = offX + (i + 0.5) * 0.9;
      const y = flow(row, x);
      const color = ring(colors, i + row * 2 + Math.floor(order * 6));
      const band = distinct(color, [ring(colors, i + row + 3), land.gold, white], 90);
      const size = 0.62 * hatSize;
      const float = (n: number, dx = 0, dy = 0, turn = (own[2] - 0.5) * 0.3, rider?: (p: Pen) => void) => pen.at(x + dx, y + dy + 0.08, size, (p) => {
        p.disc(land.foam, 0, 0.06, 0.66, 0.17);
        p.disc(deep(look, land.water, 0.2), 0, 0.05, 0.58, 0.13);
        lostHat(p, land, n, color, band);
        rider?.(p);
      }, turn);
      const drift = wrapIndex(i * 5 + row * 4 + Math.floor(order * HATS), HATS);
      const person = (dx: number, foot: number, n: number, pose: Pose, extra: Extras = {}, change: Partial<Wear> = {}, tall = 0.56) => {
        if (own[3 + (n % 4)] >= finders) return;
        pen.at(x + dx, foot, tall, (p) => drawPerson(p, wearFor(row, i, n, change), pose, extra));
      };
      const above = flow(row, x) - BED - 0.03;

      if (kind === 0) {
        // Upside down it is a house with a pool
        pen.at(x, y + 0.1, size * 1.12, (p) => {
          p.disc(land.foam, 0, 0.02, 0.66, 0.16);
          p.at(0, -0.04, 1, (f) => frog(f, land));
          p.form(color, (c) => {
            c.moveTo(-0.32, -0.14);
            c.quadraticCurveTo(-0.3, 0.16, -0.14, 0.18);
            c.lineTo(0.14, 0.18);
            c.quadraticCurveTo(0.3, 0.16, 0.32, -0.14);
            c.closePath();
          });
          p.line(band, 0.07, [-0.29, -0.04], [0.29, -0.04]);
          p.limb(color, [[-0.48, -0.17], [0, -0.11], [0.48, -0.17]], [0.04, 0.05, 0.04]);
        });
        person(-0.12, above, 0, posed({ hands: [[-0.3, -0.66], [0.26, -0.6]], arms: [1, -1] }), { mood: 'open' });
      } else if (kind === 1) {
        float(drift);
        // Always a little too short
        person(-0.3, above, 1, { hip: [0, -0.44], neck: [0.14, -0.72], hands: [[0.22, -0.4], [0.34, -0.46]], feet: [[-0.12, 0], [0.12, 0]], face: 0.8, arms: [-1, -1], legs: [-1, -1] }, { mood: 'calm', held: [null, (h) => h.at(0, 0, 1, (q) => net(q, land.wood, white, 0.42), 2.2)] });
      } else if (kind === 2) {
        // Every day at three, for a blue one
        float(wrapIndex(drift, 2) ? 3 : 2);
        pen.at(x + 0.02, above, 0.6, (p) => {
          p.box(land.wood, -0.3, -0.24, 0.6, 0.05);
          p.box(land.wood, -0.3, -0.48, 0.6, 0.06);
          for (const s of [-1, 1]) p.line(land.wood, 0.045, [s * 0.25, -0.46], [s * 0.25, 0]);
          drawPerson(p, wearFor(row, i, 2, { cut: 'dress', child: false, style: 1, hair: lerpColor(ink, pale, 0.78), top: land.blue, sleeve: 1, cloth: 2, trim: white }), { hip: [0, -0.28], neck: [0, -0.6], hands: [[-0.09, -0.3], [0.09, -0.3]], feet: [[-0.06, 0], [0.07, 0]], face: 0.3, arms: [1, -1] }, {
            mood: 'smile',
            lap: (q) => {
              q.ball(land.red, 0.0, -0.24, 0.11, 0.08);
              q.arc(land.gold, 0.016, 0, -0.29, 0.06, Math.PI, 0);
            },
          });
        });
      } else if (kind === 3) {
        // Aground
        pen.ball(bank, x + 0.02, y + 0.13, 0.36, 0.1);
        pen.at(x, y + 0.1, size * 1.12, (p) => lostHat(p, land, 0, single ? by(0.1) : lerpColor(line, land.blue, 0.2), land.red), 0.42);
        pen.at(x + 0.27, y + 0.13, 0.24, (p) => drawBird(p, white, land.foam, land.gold), 0, true);
        person(0.28, above, 3, posed({ hands: [[-0.24, -0.4], [0.05, -0.92]], arms: [1, 1], face: -0.7 }), { mood: 'calm' });
      } else if (kind === 4) {
        // From the bridge you see them all, and lose your own
        person(0, y + 0.12, 4, posed({ hands: [[-0.3, -0.9], [0.28, -0.6]], arms: [-1, -1], face: 0.4 }), { mood: 'open' }, { hat: 'none' });
        float(drift, 0.38, 0.06, 0.4);
      } else if (kind === 5) {
        // The duck has found its size
        pen.at(x, y + 0.13, 0.62, (p) => {
          p.disc(land.foam, 0, 0.02, 0.5, 0.11);
          p.blob(white, [[-0.44, -0.24], [-0.24, -0.16], [0.02, -0.26], [0.2, -0.22], [0.26, -0.06], [0.1, 0.05], [-0.24, 0.04], [-0.4, -0.08]]);
          p.blob(land.foam, [[-0.26, -0.1], [-0.02, -0.18], [0.1, -0.1], [-0.04, -0.02]]);
          p.limb(white, [[0.14, -0.16], [0.17, -0.36]], [0.09, 0.09]);
          p.ball(white, 0.18, -0.4, 0.13);
          p.facet(land.gold, [0.29, -0.42], [0.46, -0.36], [0.29, -0.32]);
          p.disc(line, 0.23, -0.42, 0.024);
          p.at(0.16, -0.5, 0.5, (h) => lostHat(h, land, 1 + (drift % 8), color, band), -0.12);
        });
        person(-0.24, above, 5, posed({ hands: [[-0.26, -0.6], [0.3, -0.82]], arms: [1, -1], face: 0.7 }), { mood: 'laugh' }, { child: true });
      } else if (kind === 6) {
        // The boat of the lost property office
        pen.at(x, y + 0.16, 0.62, (p) => {
          p.disc(land.foam, 0, 0.0, 0.76, 0.12);
          if (own[3] < finders) drawPerson(p, wearFor(row, i, 6, { child: false, hat: 'cap', cut: 'coat' }), { hip: [-0.24, -0.18], neck: [-0.2, -0.5], hands: [[0.02, -0.34], [0.08, -0.28]], feet: [[-0.1, 0], [0, 0]], face: 0.7, arms: [-1, -1], legs: [-1, -1] }, { mood: 'smile' });
          for (const [k, dy] of [0, 0.17, 0.34].entries()) p.at(0.3 + k * 0.03, -0.16 - dy, 0.48, (h) => {
            const tone = ring(colors, i + k + 1);
            lostHat(h, land, [5, 2, 7][k], tone, distinct(tone, [white, land.gold], 80));
          }, (k - 1) * 0.1);
          p.form(land.red, (c) => {
            c.moveTo(-0.66, -0.24);
            c.quadraticCurveTo(0, -0.08, 0.7, -0.26);
            c.quadraticCurveTo(0.54, 0.06, 0.3, 0.06);
            c.lineTo(-0.36, 0.06);
            c.quadraticCurveTo(-0.58, 0.04, -0.66, -0.24);
          });
          p.curve(white, 0.035, [[-0.6, -0.17], [0, -0.03], [0.64, -0.19]]);
          p.line(land.wood, 0.035, [0.06, -0.3], [-0.12, 0.14]);
          p.ball(land.wood, -0.13, 0.13, 0.05, 0.09, 0.4);
        });
      } else if (kind === 7) {
        float(drift, 0.12, 0.02);
        // From the landing stage, with a rod
        pen.at(x - 0.26, above + 0.12, 1, (p) => {
          for (const s of [-1, 1]) p.line(land.wood, 0.03, [s * 0.1, 0], [s * 0.1, 0.17]);
          p.box(lerpColor(land.wood, white, 0.3), -0.17, -0.05, 0.34, 0.09, 0.01);
        });
        person(-0.26, above + 0.09, 7, { hip: [0, -0.1], neck: [-0.02, -0.42], hands: [[0.16, -0.26], [0.2, -0.32]], feet: [[0.1, 0.24], [0.17, 0.26]], face: 0.8, arms: [-1, -1], legs: [-1, -1] }, { mood: 'closed', held: [null, (h) => {
          h.line(land.wood, 0.024, [-0.08, 0.06], [0.42, -0.28]);
          h.line(white, 0.01, [0.42, -0.28], [0.56, 0.5]);
        }] });
      } else {
        float(drift);
        // One fits, and it is not his
        person(0.1, above, 8, posed({ hands: [[-0.2, -1.1], [0.24, -0.5]], arms: [-1, -1], face: -0.3 }), { mood: 'laugh', hat: (h) => h.at(0, -0.62, 2.3, (q) => lostHat(q, land, wrapIndex(drift + 4, HATS), ring(colors, i + 2), ring(colors, i + 4))) });
      }
    }
    ctx.restore();
  },
};
