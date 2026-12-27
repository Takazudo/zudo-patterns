import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'umbrellaSize', label: 'Umbrella Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothDesigns', label: 'Cloth Designs', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** One step of a walk to the right; `phase` runs from 0 to 1 */
const stride = (phase: number, change: Partial<Pose> = {}, wide = 0.13): Pose => {
  const swing = Math.cos(phase * TAU);
  const lift = Math.abs(Math.sin(phase * TAU)) * 0.05;
  return { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-swing * 0.14, -0.5], [swing * 0.14, -0.5]], feet: [[swing * wide, swing > 0 ? 0 : -lift], [-swing * wide, swing > 0 ? -lift : 0]], face: 0.75, arms: [-1, -1], legs: [-1, -1], ...change };
};

// ── Animals ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

function drawHen(pen: Pen, body: string, red: string, gold: string) {
  const { look } = pen;
  pen.blob(body, [[-0.5, -0.62], [-0.3, -0.42], [0.06, -0.44], [0.16, -0.8], [0.34, -0.82], [0.42, -0.5], [0.3, -0.14], [-0.02, -0.02], [-0.32, -0.12]]);
  pen.blob(deep(look, body, 0.2), [[-0.28, -0.34], [0.04, -0.36], [0.06, -0.16], [-0.14, -0.14]]);
  for (const [x, y] of [[0.16, -0.86], [0.25, -0.9], [0.33, -0.84]] as const) pen.disc(red, x, y, 0.06);
  pen.poly(gold, [[0.38, -0.72], [0.54, -0.66], [0.38, -0.6]], 0.02);
  pen.disc(look.ink, 0.28, -0.7, 0.035);
}

/** Colours of one bolt of cloth, and its design */
interface Bolt {
  a: string;
  b: string;
  c: string;
  design: number;
}
const DESIGNS = 12;

/** A bold printed cloth over a rectangle. The repeat stays in place, so parts of it fit together. */
function printed(pen: Pen, { a, b, c, design }: Bolt, x0: number, y0: number, x1: number, y1: number, size = 1) {
  const step = 0.3 * size;
  pen.flat(a, x0, y0, x1 - x0, y1 - y0);
  if (design === 1 || design === 8) {
    // Chevrons and waves run through
    const s = step * 0.66;
    for (let r = Math.floor(y0 / s) - 1; r * s < y1 + s; r++) {
      const spots: Dot[] = [];
      for (let i = Math.floor(x0 / (step / 2)) - 1; i * (step / 2) < x1 + step; i++) spots.push([(i * step) / 2, r * s + (wrapIndex(i, 2) ? s * 0.34 : -s * 0.34)]);
      if (design === 1) pen.line(wrapIndex(r, 2) ? b : c, s * 0.52, ...spots);
      else {
        pen.curve(b, s * 0.5, spots);
        pen.curve(c, s * 0.14, spots);
      }
    }
    return;
  }
  for (let r = Math.floor(y0 / step) - 1; r * step < y1 + step; r++) for (let i = Math.floor(x0 / step) - 1; i * step < x1 + step; i++) {
    const odd = wrapIndex(i + r, 2);
    pen.at((i + 0.5) * step, (r + 0.5) * step, step, (p) => {
      if (design === 0) {
        p.disc(b, 0, 0, 0.45);
        p.disc(a, 0, 0, 0.32);
        p.disc(c, 0, 0, 0.2);
      } else if (design === 2) {
        const turn = odd ? 0.8 : -0.8;
        p.disc(odd ? b : c, 0, 0, 0.56, 0.24, turn);
        p.line(a, 0.06, polar(-0.44, turn), polar(0.44, turn));
      } else if (design === 3) {
        p.flat(b, -0.5, -0.5, 0.34, 1);
        for (const y of [-0.25, 0.25]) p.disc(c, 0.18, y, 0.15);
      } else if (design === 4) {
        p.facet(b, [-0.5, 0], [0, -0.5], [0.5, 0], [0, 0.5]);
        p.facet(c, [-0.24, 0], [0, -0.24], [0.24, 0], [0, 0.24]);
      } else if (design === 5) {
        for (const [d, color] of [[0.52, b], [0.36, a], [0.2, c]] as const) {
          p.ctx.beginPath();
          p.ctx.arc(0, 0.42, d, Math.PI, 0);
          p.ctx.fillStyle = color;
          p.ctx.fill();
        }
      } else if (design === 6) {
        for (let k = 0; k < 5; k++) p.disc(odd ? b : c, ...polar(0.27, (k / 5) * TAU - 1.57), 0.21);
        p.disc(odd ? c : b, 0, 0, 0.17);
      } else if (design === 7) {
        p.facet(b, [-0.5, 0.5], [0, -0.5], [0.5, 0.5]);
        p.facet(c, [-0.24, 0.5], [0, 0.02], [0.24, 0.5]);
      } else if (design === 9) {
        p.disc(b, 0, 0, 0.4, 0.27, odd ? 1.57 : 0);
        p.line(c, 0.1, odd ? [0, -0.26] : [-0.26, 0], odd ? [0, 0.26] : [0.26, 0]);
      } else if (design === 10) {
        for (let k = 0; k < 4; k++) p.line(odd ? b : c, 0.15, polar(-0.4, (k / 4) * Math.PI), polar(0.4, (k / 4) * Math.PI));
        p.disc(a, 0, 0, 0.13);
      } else {
        // Snail shells
        p.stroke(odd ? b : c, 0.13, (k) => {
          for (let t = 0; t <= 14; t++) k[t ? 'lineTo' : 'moveTo'](...polar(0.04 + t * 0.026, t * 0.8 + (odd ? 0 : 3)));
        });
      }
    });
  }
}

const HEM = -0.86;
/** An umbrella 1.6 wide, seen from the front */
function umbrella(pen: Pen, bolt: Bolt, line: string, gold: string) {
  const wide = 0.8;
  pen.line(lerpColor(gold, line, 0.5), 0.045, [0, -1.3], [0, 0]);
  const n = 6;
  const rib = (i: number): Dot => [-wide + (i / n) * wide * 2, HEM + 0.035 * Math.abs(i - n / 2) - 0.05];
  const dome = (c: Ctx) => {
    c.moveTo(...rib(0));
    c.bezierCurveTo(-wide * 0.86, -1.24, -wide * 0.42, -1.42, 0, -1.43);
    c.bezierCurveTo(wide * 0.42, -1.42, wide * 0.86, -1.24, ...rib(n));
    for (let i = n; i > 0; i--) {
      const [a, b] = [rib(i), rib(i - 1)];
      c.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.1, ...b);
    }
    c.closePath();
  };
  pen.form(bolt.a, dome, pen.rim, lerpColor(bolt.a, line, 0.75));
  pen.clip(dome, () => {
    printed(pen, bolt, -wide, -1.46, wide, HEM + 0.12);
    // Folds between the ribs: one side of each lies in the shade
    for (let i = 0; i < n; i++) {
      const [a, b] = [rib(i), rib(i + 1)];
      const bulge = (d: Dot): Dot => [d[0] * 0.86, -1.22];
      pen.ctx.beginPath();
      pen.ctx.moveTo(0, -1.43);
      pen.ctx.quadraticCurveTo(...bulge(b), b[0], b[1] + 0.1);
      pen.ctx.lineTo(mix(a[0], b[0], 0.55), b[1] + 0.12);
      pen.ctx.quadraticCurveTo(...bulge([mix(a[0], b[0], 0.55), 0]), 0, -1.43);
      pen.ctx.fillStyle = withAlpha(line, i < n / 2 ? 0.08 : 0.2);
      pen.ctx.fill();
    }
    for (let i = 1; i < n; i++) pen.stroke(lerpColor(bolt.a, line, 0.6), 0.012, (c) => {
      c.moveTo(0, -1.43);
      c.quadraticCurveTo(rib(i)[0] * 0.86, -1.22, ...rib(i));
    });
  });
  for (let i = 0; i <= n; i++) pen.ball(gold, rib(i)[0], rib(i)[1] + 0.015, 0.022);
  pen.ball(gold, 0, -1.45, 0.035, 0.05);
}

/** Everything below the umbrella, in the darker tones of its cloth */
function shade(pen: Pen, bolt: Bolt, dim: (color: string) => string) {
  const dark = { a: dim(bolt.a), b: dim(bolt.b), c: dim(bolt.c), design: bolt.design };
  const area = (c: Ctx) => {
    c.moveTo(-0.77, HEM - 0.05);
    c.lineTo(-0.77, -0.02);
    c.bezierCurveTo(-0.74, 0.17, 0.74, 0.17, 0.77, -0.02);
    c.lineTo(0.77, HEM - 0.05);
    c.closePath();
  };
  pen.clip(area, () => printed(pen, dark, -0.8, HEM - 0.05, 0.8, 0.16));
}

interface Stall {
  pen: Pen;
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  wood: string;
  green: string;
  col: number;
  bolt: Bolt;
  next: Bolt;
  wear: (n: number, change?: Partial<Wear>) => Wear;
  cloth: (n: number) => string;
}
const SMALL = 0.62;

/** Clothes that have taken on the cloth above */
function dyed({ bolt, pen }: Stall): Pick<Extras, 'print'> {
  if (pen.pixel < 64) return {};
  return { print: (p) => printed(p, bolt, -0.4, -0.1, 0.4, 0.8, 0.46) };
}

function table(stall: Stall, x: number, wide: number, goods: number) {
  const { pen, look, wood, gold, red, green, white, line } = stall;
  const front = stall.cloth(goods);
  for (const s of [-1, 1]) pen.line(deep(look, wood, 0.4), 0.035, [x + s * (wide / 2 - 0.05), -0.2], [x + s * (wide / 2 - 0.05), 0.06]);
  pen.box(front, x - wide / 2, -0.27, wide, 0.2, 0.01);
  for (let i = 0; i < 5; i++) pen.facet(stall.cloth(goods + 1), [x - wide / 2 + (i * wide) / 5, -0.07], [x - wide / 2 + ((i + 1) * wide) / 5, -0.07], [x - wide / 2 + ((i + 0.5) * wide) / 5, -0.02]);
  pen.box(wood, x - wide / 2 - 0.03, -0.31, wide + 0.06, 0.05, 0.01);
  const top = -0.31;
  if (goods % 4 === 0) {
    // A mountain of oranges, one of limes
    for (const [cx, color] of [[x - wide * 0.24, near(look, 28, 0.6)], [x + wide * 0.24, green]] as const) for (const [dx, dy] of [[0, -0.13], [-0.045, -0.085], [0.045, -0.085], [-0.09, -0.04], [0, -0.04], [0.09, -0.04]]) pen.ball(color, cx + dx, top + dy, 0.046);
  } else if (goods % 4 === 1) {
    for (const [dx, color, tall] of [[-0.3, red, 0.16], [0, gold, 0.22], [0.3, stall.cloth(goods + 2), 0.14]] as const) {
      pen.blob(color, [[x + dx * wide - 0.03, top - tall], [x + dx * wide + 0.03, top - tall], [x + dx * wide + 0.08, top - tall * 0.45], [x + dx * wide + 0.045, top], [x + dx * wide - 0.045, top], [x + dx * wide - 0.08, top - tall * 0.45]]);
      pen.line(white, 0.016, [x + dx * wide - 0.07, top - tall * 0.5], [x + dx * wide + 0.07, top - tall * 0.5]);
    }
  } else if (goods % 4 === 2) {
    // Melons, one of them open
    for (const dx of [-0.3, 0.05]) {
      pen.ball(green, x + dx * wide, top - 0.075, 0.105, 0.08);
      for (const d of [-0.04, 0.02]) pen.curve(deep(look, green, 0.45), 0.018, [[x + dx * wide + d, top - 0.145], [x + dx * wide + d * 1.9, top - 0.07], [x + dx * wide + d, top - 0.005]]);
    }
    pen.form(green, (c) => {
      c.arc(x + 0.34 * wide, top - 0.1, 0.1, 0, Math.PI);
      c.closePath();
    });
    pen.form(red, (c) => {
      c.arc(x + 0.34 * wide, top - 0.1, 0.075, 0, Math.PI);
      c.closePath();
    }, 0);
    for (const d of [-0.035, 0, 0.035]) pen.disc(line, x + 0.34 * wide + d, top - 0.075, 0.008, 0.013);
  } else {
    // Bolts of cloth, seen from the end
    for (let i = 0; i < 4; i++) {
      const color = stall.cloth(goods + i);
      pen.ball(color, x + (i - 1.5) * wide * 0.23, top - 0.065, 0.065);
      pen.arc(white, 0.012, x + (i - 1.5) * wide * 0.23, top - 0.065, 0.035, 0, 5);
    }
  }
}

function dogOf(pen: Pen, body: (p: Pen) => void, base: string, line: string, collar: string) {
  const trunk: Dot[] = [[-0.34, -0.44], [0, -0.42], [0.22, -0.5], [0.34, -0.72], [0.42, -0.86], [0.56, -0.84], [0.62, -0.72], [0.8, -0.66], [0.8, -0.56], [0.58, -0.52], [0.46, -0.34], [0.36, -0.22], [0, -0.2], [-0.36, -0.2]];
  const shape = (c: Ctx) => {
    traceSmooth(c, trunk);
    for (const [x, to] of [[-0.3, -0.36], [-0.18, -0.14], [0.2, 0.16], [0.33, 0.4]]) {
      c.moveTo(x - 0.065, -0.3);
      c.lineTo(to - 0.045, 0);
      c.lineTo(to + 0.045, 0);
      c.lineTo(x + 0.065, -0.3);
      c.closePath();
    }
    c.moveTo(-0.3, -0.42);
    c.quadraticCurveTo(-0.6, -0.5, -0.58, -0.78);
    c.lineTo(-0.5, -0.78);
    c.quadraticCurveTo(-0.5, -0.56, -0.28, -0.34);
    c.closePath();
  };
  pen.form(base, shape, pen.rim * 2, line);
  pen.clip(shape, () => body(pen));
  pen.blob(deep(pen.look, base, 0.4), [[0.36, -0.84], [0.46, -0.82], [0.44, -0.6], [0.36, -0.5], [0.3, -0.64]]);
  pen.disc(line, 0.56, -0.73, 0.026, 0.034);
  pen.disc(line, 0.8, -0.63, 0.04, 0.034);
  pen.line(collar, 0.05, [0.26, -0.5], [0.42, -0.4]);
}

const SCENES: readonly ((stall: Stall) => void)[] = [
  // The seller stands here since the morning and has turned the same
  (stall) => {
    const { pen, wear, cloth } = stall;
    pen.at(-0.26, -0.02, SMALL, (p) => drawPerson(p, wear(0, { cut: 'robe', top: stall.bolt.a, hat: 'turban', cap: stall.bolt.b, child: false }), posed({ hands: [[-0.3, -0.62], [0.24, -0.6]], arms: [1, -1], face: 0.3 }), { ...dyed(stall), mood: 'laugh' }));
    table(stall, -0.16, 0.74, 0);
    pen.at(0.48, 0.06, SMALL, (p) => drawPerson(p, wear(1, { cut: 'dress' }), posed({ face: -0.8, hands: [[-0.26, -0.58], [0.12, -0.5]], arms: [1, -1] }), { mood: 'open', behind: () => undefined, held: [(h) => h.ball(stall.gold, 0, -0.04, 0.055), (h) => basket(h, cloth(2), stall.wood)] }));
  },
  // The dog goes from dots to leaves, one step at a time
  (stall) => {
    const { pen, wear } = stall;
    pen.at(-0.06, -0.02, SMALL, (p) => drawPerson(p, wear(2, { child: false }), posed({ hands: [[-0.26, -0.56], [0.3, -0.84]], arms: [1, -1], face: 0.5 }), { mood: 'open' }));
    table(stall, -0.1, 0.6, 3);
  },
  // Only the shade was in his price range
  (stall) => {
    const { pen, wear, bolt, line } = stall;
    table(stall, -0.36, 0.52, 1);
    pen.at(0.26, 0.05, SMALL, (p) => drawPerson(p, wear(3, { cut: 'trousers', child: false, hat: 'none' }), stride(0.25, { hands: [[-0.3, -0.44], [0.2, -0.5]], arms: [-1, -1] }), { mood: 'laugh', held: [(h) => h.at(-0.16, 0.06, 1, (r) => {
      // Rolled up under the arm
      const roll = (c: Ctx) => c.rect(-0.42, -0.095, 0.72, 0.19);
      r.form(bolt.a, roll);
      r.clip(roll, () => printed(r, { ...bolt, a: lerpColor(bolt.a, line, 0.35), b: lerpColor(bolt.b, line, 0.35), c: lerpColor(bolt.c, line, 0.35) }, -0.44, -0.1, 0.32, 0.1, 0.46));
      r.ball(lerpColor(bolt.a, line, 0.5), 0.3, 0, 0.05, 0.095);
      r.arc(bolt.c, 0.014, 0.3, 0, 0.03, 0, 5);
    }, -0.22), null] }));
  },
  // Two sisters try the shade on
  (stall) => {
    const { pen, wear } = stall;
    for (const s of [-1, 1]) pen.at(s * 0.3, 0.03, SMALL, (p) => drawPerson(p, wear(4 + s, { cut: 'dress', top: stall.bolt.a, hat: s < 0 ? 'scarf' : 'none', cap: stall.bolt.b, child: false }), posed({ hands: s < 0 ? [[-0.24, -0.4], [0.28, -0.62]] : [[-0.28, -0.62], [0.24, -0.4]], arms: [1, -1], face: -s * 0.6 }), { ...dyed(stall), mood: s < 0 ? 'laugh' : 'smile' }));
    pen.at(0, 0.1, 0.44, (p) => drawPerson(p, wear(7, { child: true, cut: 'shorts' }), posed({ hands: [[-0.24, -0.94], [0.24, -0.94]], arms: [-1, 1] }), { mood: 'open' }));
  },
  // A hen has laid by the cloth above
  (stall) => {
    const { pen, wear, bolt, white, line, wood } = stall;
    pen.at(-0.3, 0.03, SMALL, (p) => drawPerson(p, wear(8, { child: false }), posed({ hands: [[-0.16, -0.5], [0.3, -0.56]], face: 0.8, arms: [1, -1] }), { mood: 'open', held: [null, (h) => egg(h, bolt, line, 0, -0.08, 0.075)] }));
    pen.blob(wood, [[0.08, -0.1], [0.62, -0.1], [0.56, 0.08], [0.14, 0.08]]);
    for (const [x, y] of [[0.2, -0.11], [0.35, -0.13], [0.5, -0.11]]) egg(pen, bolt, line, x, y, 0.075);
    pen.at(0.36, -0.15, 0.4, (p) => drawHen(p, white, stall.red, stall.gold));
  },
  // Melons, and a cat that is not for sale
  (stall) => {
    const { pen, wear, look } = stall;
    pen.at(0.22, -0.02, SMALL, (p) => drawPerson(p, wear(10, { cut: 'coat', hat: 'cap', child: false }), posed({ hands: [[-0.26, -0.58], [0.26, -0.58]], arms: [1, -1] }), { mood: 'closed' }));
    table(stall, 0.12, 0.84, 2);
    pen.at(-0.5, 0.08, 0.44, (p) => {
      drawCat(p, light(look, near(look, 40, 0.74), 0.2), stall.line, 'sit');
    }, 0, true);
  },
];

function basket(pen: Pen, color: string, wood: string) {
  pen.arc(wood, 0.018, 0, 0.09, 0.09, Math.PI, 0);
  pen.box(color, -0.1, 0.09, 0.2, 0.12, [0.01, 0.01, 0.05, 0.05]);
}
function egg(pen: Pen, bolt: Bolt, line: string, x: number, y: number, r: number) {
  const shell = (c: Ctx) => c.ellipse(x, y, r * 0.8, r, 0, 0, TAU);
  pen.form(bolt.a, shell, pen.rim, line);
  if (r * pen.pixel > 5) pen.clip(shell, () => printed(pen, bolt, x - r, y - r, x + r, y + r, 0.28));
}

/** Between two stalls, so it is drawn after both of them */
function changingDog(stall: Stall) {
  const { pen } = stall;
  pen.at(0.7, 0.03, 0.6, (p) => dogOf(p, (d) => {
    printed(d, stall.bolt, -0.7, -0.95, 0.14, 0.02, d.pixel < 60 ? 1 : 0.52);
    printed(d, stall.next, 0.14, -0.95, 0.9, 0.02, d.pixel < 60 ? 1 : 0.52);
  }, light(stall.look, stall.bolt.a, 0.3), stall.line, stall.red));
}

const WIDE = 1.5;
const HIGH = 1.47;

// scheme-mode: semantic — three foregrounds for every cloth, its shade is the same mixed with the ink
export const ankaraUmbrellaMarket: PatternGenerator = {
  name: 'ankara-umbrella-market',
  displayName: 'Ankara Umbrella Market',
  description:
    'Each umbrella on the market is a bolt of bold cloth, and the shade below has the same design. A seller has turned the same, a dog changes on its way to the next stall, the eggs match, and one has bought only the shade.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const umbrellaSize = getParam(options, paramDefs, 'umbrellaSize');
    const clothDesigns = getParam(options, paramDefs, 'clothDesigns');
    const crowd = getParam(options, paramDefs, 'crowd');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.268, 60) * umbrellaSize;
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
    const [offX, offY] = [(slideX - 0.5) * WIDE, 0.55 + (slideY - 0.5) * 0.9];
    const gold = single ? by(0.84) : near(look, 45, 0.76);
    const red = single ? by(0.24) : near(look, 6, 0.5);
    const wood = single ? by(0.5) : lerpColor(near(look, 28, 0.5), ink, 0.1);
    const green = single ? by(0.4) : near(look, 120, 0.5);
    const earth = single ? by(night ? 0.3 : 0.82) : night ? lerpColor(near(look, 24, 0.36), bg, 0.35) : lerpColor(near(look, 36, 0.8), pale, 0.45);
    const tones = tonesOf(look, single ? [0.2, 0.44, 0.1, 0.56, 0.32, 0.66] : [0.5, 0.42, 0.58, 0.46, 0.54, 0.4], Math.floor(hue * 6));
    const brightest = single ? [by(0.96), by(0.8)] : [white, gold, lerpColor(near(look, 30, 0.72), white, 0.2)];
    const boltOf = (n: number): Bolt => {
      const base = ring(tones, n + Math.floor(order * 6));
      const other = distinct(base, [ring(tones, n + 2 + Math.floor(order * 6)), ring(tones, n + 3), ink], 95);
      const flash = distinct(base, [ring(brightest, n), pale, gold], 95);
      const flip = wrapIndex(n, 4) === 1;
      return { a: flip ? flash : base, b: flip ? base : flash, c: other, design: wrapIndex(wrapIndex(n, Math.round(clothDesigns)) + Math.floor(order * DESIGNS), DESIGNS) };
    };
    const dim = (color: string) => lerpColor(color, line, night ? 0.46 : 0.32);

    pen.flat(earth, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const boltAt = (row: number, col: number) => boltOf(col + row * (hop < 0.5 ? 5 : 7));
    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const y = offY + row * HIGH;
      if (y - 1.5 > halfY || y + 0.2 < -halfY) continue;
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const cols = repeats(shift, WIDE, halfX, WIDE);
      pen.flat(lerpColor(earth, wrapIndex(row, 2) ? pale : line, 0.1), -halfX - 0.1, y - 0.5, halfX * 2 + 0.2, HIGH);
      for (const col of cols) pen.at(shift + col * WIDE, y, 1, (p) => shade(p, boltAt(row, col), dim));
      // The umbrellas stand behind their stalls, so nobody loses the head
      for (const col of cols) pen.at(shift + col * WIDE, y, 1, (p) => umbrella(p, boltAt(row, col), line, gold));
      const dogs: Stall[] = [];
      for (const col of cols) {
        const x = shift + col * WIDE;
        if (Math.abs(x) > halfX + 1.2) continue;
        const own = rolls(placeAt(row, col), 4);
        const bolt = boltAt(row, col);
        const stall: Stall = {
          pen, look, line, white, gold, red, wood, green, col, bolt,
          next: boltAt(row, col + 1),
          cloth: (n) => ring(tones, col + row + n),
          wear: (n, change = {}) => ({ ...wearOf(look, wearAt(row, col, n + 5), dim(bolt.a), { cloth: 0, ...change }, [...brightest, ...tones]), specs: false }),
        };
        pen.at(x, y, 1, (p) => {
          const here = { ...stall, pen: p };
          const scene = wrapIndex(col + row * (first < 0.5 ? 2 : 4) + Math.floor(first * 12), SCENES.length);
          if (own[0] < crowd) SCENES[scene](here);
          else table(here, 0, 0.8, wrapIndex(col, 4));
          if (own[0] < crowd && scene === 1) dogs.push(stall);
        });
      }
      for (const stall of dogs) pen.at(shift + stall.col * WIDE, y, 1, (p) => changingDog({ ...stall, pen: p }));
    }
    ctx.restore();
  },
};
