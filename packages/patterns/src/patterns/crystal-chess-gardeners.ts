import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glassTones', label: 'Glass Tones', min: 1, max: 6, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

/** Bright, light, middle and dark faces of one glass */
type Glass = readonly [string, string, string, string];

interface Garden {
  look: Look;
  line: string;
  white: string;
  leaf: string;
  leafDark: string;
  root: string;
  soil: string;
  gold: string;
  red: string;
  metal: string;
  water: string;
  blooms: readonly string[];
}

// ── Pieces, cut from glass: height and half width of every edge, from the lawn upwards ─────────

type Cut = readonly (readonly [number, number])[];
const FOOT: Cut = [[0, 0.34], [0.1, 0.34], [0.16, 0.27], [0.22, 0.29]];
const CUTS = {
  pawn: [...FOOT, [0.3, 0.17], [0.58, 0.11], [0.62, 0.2], [0.67, 0.2], [0.7, 0.13], [0.8, 0.21], [0.92, 0.21], [1.02, 0.1]],
  rook: [...FOOT, [0.32, 0.2], [0.74, 0.17], [0.8, 0.27], [0.86, 0.27], [1.06, 0.27]],
  bishop: [...FOOT, [0.32, 0.18], [0.74, 0.1], [0.78, 0.2], [0.83, 0.2], [0.86, 0.12], [1.0, 0.2], [1.12, 0.17], [1.3, 0.03]],
  queen: [...FOOT, [0.34, 0.19], [0.86, 0.1], [0.9, 0.22], [0.96, 0.22], [1.0, 0.13], [1.28, 0.27]],
  king: [...FOOT, [0.34, 0.2], [0.88, 0.12], [0.92, 0.24], [0.98, 0.24], [1.02, 0.15], [1.26, 0.25], [1.36, 0.12]],
} satisfies Record<string, Cut>;
type Kind = keyof typeof CUTS | 'knight';
const KINDS: readonly Kind[] = ['pawn', 'knight', 'queen', 'rook', 'bishop', 'king'];

function facets(pen: Pen, cut: Cut, [bright, lit, mid, dark]: Glass) {
  const outline: Dot[] = [...cut.map(([y, w]): Dot => [-w, -y]), ...[...cut].reverse().map(([y, w]): Dot => [w, -y])];
  pen.poly(mid, outline);
  for (let i = 0; i + 1 < cut.length; i++) {
    const [[y0, w0], [y1, w1]] = [cut[i], cut[i + 1]];
    const face = (a: number, b: number, color: string) => pen.facet(color, [a * w0, -y0], [b * w0, -y0], [b * w1, -y1], [a * w1, -y1]);
    const wide = w1 > w0 + 0.03;
    face(-1, -0.4, wide ? mid : lit);
    face(-0.4, 0.28, wide ? lit : bright);
    face(0.28, 0.66, wide ? dark : mid);
    face(0.66, 1, wide ? mid : dark);
  }
}

function drawPiece(pen: Pen, kind: Kind, glass: Glass, nibbled: boolean, { look }: Garden) {
  const [bright, lit, mid, dark] = glass;
  if (kind !== 'knight') facets(pen, CUTS[kind], glass);
  if (kind === 'rook') for (const x of [-0.2, 0, 0.2]) pen.poly(x < 0 ? lit : x ? dark : bright, [[x - 0.07, -1.06], [x + 0.07, -1.06], [x + 0.07, -1.19], [x - 0.07, -1.19]]);
  if (kind === 'queen') {
    for (const [x, color] of [[-0.22, lit], [-0.08, bright], [0.08, mid], [0.22, dark]] as const) {
      pen.poly(color, [[x - 0.075, -1.27], [x * 1.25, -1.47], [x + 0.075, -1.27]]);
      pen.ball(color, x * 1.25, -1.5, 0.036);
    }
  }
  if (kind === 'king') {
    pen.ball(lit, 0, -1.44, 0.085);
    pen.facet(bright, [-0.05, -1.46], [0, -1.51], [0.03, -1.44], [-0.02, -1.4]);
  }
  if (kind === 'bishop') pen.line(dark, 0.035, [0.02, -1.2], [0.13, -1.04]);
  if (kind !== 'knight') return;
  facets(pen, [...FOOT, [0.3, 0.2]], glass);
  const head: Dot[] = nibbled
    ? [[-0.2, -0.3], [-0.24, -0.62], [-0.17, -0.7], [-0.23, -0.77], [-0.16, -0.83], [-0.2, -0.93], [-0.1, -0.95], [-0.06, -1.08], [0.02, -1.02], [0.06, -1.14], [0.14, -0.98], [0.3, -0.84], [0.42, -0.68], [0.36, -0.58], [0.18, -0.62], [0.1, -0.54], [0.2, -0.3]]
    : [[-0.2, -0.3], [-0.26, -0.7], [-0.16, -0.98], [-0.04, -1.08], [-0.02, -1.24], [0.08, -1.08], [0.18, -0.98], [0.3, -0.84], [0.42, -0.68], [0.36, -0.58], [0.18, -0.62], [0.1, -0.54], [0.2, -0.3]];
  pen.poly(mid, head);
  pen.facet(bright, [0.02, -0.98], [0.16, -0.96], [0.3, -0.83], [0.12, -0.78]);
  pen.facet(lit, [0.12, -0.78], [0.3, -0.83], [0.42, -0.68], [0.36, -0.6], [0.18, -0.64]);
  pen.facet(lit, [-0.18, -0.32], [-0.16, -0.7], [-0.02, -0.94], [0.12, -0.78], [0.02, -0.56], [-0.02, -0.32]);
  pen.facet(dark, [0.02, -0.56], [0.09, -0.54], [0.18, -0.32], [0.04, -0.32]);
  pen.disc(distinct(mid, [look.ink, look.pale], 110), 0.14, -0.86, 0.028);
  pen.disc(dark, 0.36, -0.68, 0.016);
  if (nibbled) for (const [x, y] of [[-0.3, -0.72], [-0.26, -0.98], [-0.34, -0.86]]) pen.poly(lit, [[x, y], [x + 0.035, y + 0.02], [x + 0.01, y + 0.05]], 0.004);
}

// ── Plants ─────────

const leafForm = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.bezierCurveTo(-wide, -long * 0.3, -wide * 0.8, -long * 0.75, 0, -long);
  c.bezierCurveTo(wide * 0.8, -long * 0.75, wide, -long * 0.3, 0, 0);
};
function leafAt(pen: Pen, { leaf, leafDark, look }: Garden, x: number, y: number, long: number, turn: number, dark = false) {
  pen.at(x, y, 1, (p) => {
    p.form(dark ? leafDark : leaf, leafForm(long, long * 0.42));
    p.line(lerpColor(leaf, look.pale, 0.35), 0.012, [0, -long * 0.12], [0, -long * 0.8]);
  }, turn, false, pen.rim);
}
function bloom(pen: Pen, garden: Garden, x: number, y: number, r: number, color: string, kind: number) {
  pen.at(x, y, r, (p) => {
    if (kind === 0) for (let i = 0; i < 6; i++) p.ball(color, ...polar(0.62, (i / 6) * TAU + 0.3), 0.42);
    else if (kind === 1) for (let i = 0; i < 9; i++) p.at(0, 0, 1, (q) => q.form(color, leafForm(1.06, 0.36)), (i / 9) * TAU, false, p.rim);
    else {
      p.form(color, (c) => {
        c.moveTo(0, 0.9);
        c.bezierCurveTo(-1.1, 0.8, -0.9, -0.3, -0.8, -0.9);
        c.lineTo(-0.36, -0.3);
        c.lineTo(0, -1);
        c.lineTo(0.36, -0.3);
        c.lineTo(0.8, -0.9);
        c.bezierCurveTo(0.9, -0.3, 1.1, 0.8, 0, 0.9);
      });
      return;
    }
    p.ball(distinct(color, [garden.gold, garden.white, garden.line], 70), 0, 0, 0.36);
  }, 0, false, 0.06);
}

/** Roots at the foot, and what has grown on the glass since spring */
function overgrow(pen: Pen, garden: Garden, high: number, roll: number, color: string) {
  const { root, leaf } = garden;
  for (const [x, dx, dy] of [[-0.26, -0.24, 0.06], [-0.12, -0.1, 0.14], [0.12, 0.12, 0.13], [0.27, 0.22, 0.05]]) pen.limb(root, [[x, -0.04], [x + dx * 0.6, 0.02 + dy * 0.3], [x + dx, dy]], [0.034, 0.024, 0.008]);
  const side = roll < 0.5 ? -1 : 1;
  pen.stroke(leaf, 0.026, (c) => {
    c.moveTo(side * 0.24, 0);
    c.bezierCurveTo(side * 0.34, -high * 0.3, -side * 0.2, -high * 0.36, -side * 0.08, -high * 0.56);
    c.quadraticCurveTo(side * 0.02, -high * 0.68, side * 0.16, -high * 0.66);
  });
  leafAt(pen, garden, side * 0.26, -high * 0.14, 0.15, side * 1.2);
  leafAt(pen, garden, -side * 0.08, -high * 0.42, 0.15, -side * 1.1, true);
  bloom(pen, garden, side * 0.2, -high * 0.67, 0.07, color, roll < 0.3 ? 0 : 1);
}

// ── Gardeners ─────────

interface Bed {
  pen: Pen;
  garden: Garden;
  high: number;
  tone: (n: number) => string;
  wear: (n: number, change?: Partial<Wear>) => Wear;
}
const FOLK = 0.56;
/** Dungarees, a big hat, and boots */
function gardener({ pen, wear, garden }: Bed, n: number, x: number, y: number, pose: Pose, extra: Extras = {}, mirror = false, change: Partial<Wear> = {}, size = FOLK) {
  const own = wear(n, change);
  pen.at(x, y, size, (p) => drawPerson(p, own, pose, {
    ...extra,
    torso: (t) => {
      if (own.cut !== 'trousers') return;
      t.poly(own.low, [[-0.05, 0.11], [0.05, 0.11], [0.074, 0.36], [-0.074, 0.36]]);
      for (const s of [-1, 1]) t.line(own.low, 0.022, [s * 0.045, 0.12], [s * 0.05, 0.0]);
      t.disc(garden.gold, 0.03, 0.14, 0.012);
    },
  }), 0, mirror);
}
const can = ({ metal, water, line }: Garden, color: string) => (h: Pen) => h.at(0.02, 0.02, 1, (p) => {
  p.arc(line, 0.024, 0.06, 0.02, 0.08, Math.PI, TAU);
  p.line(color, 0.032, [0.13, 0.12], [0.32, -0.02]);
  p.poly(metal, [[0.29, -0.06], [0.35, 0.04], [0.38, -0.06]]);
  p.poly(color, [[-0.04, 0.02], [0.16, 0.02], [0.18, 0.18], [-0.05, 0.18]]);
  for (let i = 0; i < 4; i++) p.curve(water, 0.016, [[0.35 + i * 0.012, -0.03 + i * 0.016], [0.46 + i * 0.02, 0.02 + i * 0.03], [0.5 + i * 0.03, 0.18 + i * 0.03]]);
}, 0.25);
const shears = ({ metal, red }: Garden) => (h: Pen) => {
  for (const s of [-1, 1]) {
    h.line(red, 0.03, [-0.03, s * 0.02], [0.08, -0.05 + s * 0.02]);
    h.poly(metal, [[0.08, -0.07 + s * 0.015], [0.3, -0.16 + s * 0.06], [0.1, -0.03 + s * 0.015]]);
  }
};
const reach = (hands: readonly [Dot, Dot], more: Partial<Pose> = {}): Pose => posed({ face: 0.7, hands, arms: [1, 1], feet: [[-0.09, 0], [0.09, 0]], ...more });

function drawMole(pen: Pen, { look, line, gold, red }: Garden) {
  const fur = lerpColor(line, look.pale, 0.2);
  const pink = look.single ? look.pale : lerpColor(near(look, 8, 0.66), look.pale, 0.3);
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.2, -0.3], [s * 0.42, -0.5], [s * 0.36, -0.76]], [0.09, 0.08, 0.07]);
    pen.blob(pink, [[s * 0.28, -0.76], [s * 0.26, -0.92], [s * 0.36, -0.86], [s * 0.4, -0.96], [s * 0.46, -0.84], [s * 0.44, -0.74]]);
  }
  pen.blob(fur, [[-0.3, 0], [-0.32, -0.4], [-0.18, -0.68], [0.18, -0.68], [0.32, -0.4], [0.3, 0]]);
  for (const s of [-1, 1]) pen.arc(gold, 0.035, s * 0.12, -0.46, 0.09, 0, TAU);
  pen.line(gold, 0.03, [-0.04, -0.46], [0.04, -0.46]);
  for (const s of [-1, 1]) pen.arc(look.pale, 0.03, s * 0.12, -0.47, 0.04, 0.1, Math.PI - 0.1);
  pen.ball(pink, 0, -0.33, 0.08, 0.06);
  pen.arc(look.pale, 0.026, 0, -0.27, 0.07, 0.2 * Math.PI, 0.8 * Math.PI);
  pen.poly(red, [[0, -0.14], [-0.13, -0.2], [-0.13, -0.07]]);
  pen.poly(red, [[0, -0.14], [0.13, -0.2], [0.13, -0.07]]);
}

function drawRabbit(pen: Pen, { look, white, line }: Garden, coat: string, shard: string) {
  pen.blob(coat, [[-0.3, 0], [-0.4, -0.26], [-0.16, -0.5], [0.12, -0.5], [0.2, -0.2], [0.16, 0]]);
  pen.ball(white, -0.38, -0.12, 0.1);
  for (const x of [0, 0.13]) pen.limb(coat, [[0.08 + x, -0.72], [0.02 + x * 1.3, -1.0], [-0.02 + x * 1.7, -1.16]], [0.055, 0.065, 0.035]);
  pen.ball(coat, 0.18, -0.6, 0.21, 0.19);
  pen.disc(distinct(coat, [line, look.pale], 100), 0.24, -0.64, 0.03, 0.04);
  pen.poly(shard, [[0.32, -0.6], [0.52, -0.66], [0.46, -0.48]]);
  pen.ball(coat, 0.32, -0.48, 0.065);
  pen.disc(lerpColor(coat, look.single ? line : near(look, 5, 0.5), 0.4), 0.38, -0.6, 0.03);
}

const TALES: Record<Kind, (bed: Bed, glass: Glass) => void> = {
  // In bud, and everybody is told
  pawn: (bed) => {
    const { pen, garden, high, tone } = bed;
    pen.line(garden.leaf, 0.034, [0, -high + 0.02], [0, -high - 0.12]);
    leafAt(pen, garden, 0, -high, 0.2, -1.1);
    leafAt(pen, garden, 0, -high, 0.2, 1.1, true);
    pen.form(tone(2), (c) => {
      c.moveTo(0, -high - 0.36);
      c.bezierCurveTo(-0.16, -high - 0.2, -0.13, -high - 0.08, 0, -high - 0.07);
      c.bezierCurveTo(0.13, -high - 0.08, 0.16, -high - 0.2, 0, -high - 0.36);
    });
    pen.form(garden.leaf, (c) => {
      c.moveTo(-0.1, -high - 0.2);
      c.quadraticCurveTo(-0.13, -high - 0.05, 0, -high - 0.05);
      c.quadraticCurveTo(0.13, -high - 0.05, 0.1, -high - 0.2);
      c.quadraticCurveTo(0.04, -high - 0.1, 0, -high - 0.2);
      c.quadraticCurveTo(-0.04, -high - 0.1, -0.1, -high - 0.2);
    });
    gardener(bed, 0, 0.5, 0.06, reach([[-0.12, -0.96], [0.24, -0.9]], { arms: [-1, 1] }), { mood: 'laugh' }, true);
  },
  // Somebody has been at the mane
  knight: (bed, glass) => {
    const { pen, garden, tone } = bed;
    pen.at(-0.52, 0.08, 0.44, (p) => drawRabbit(p, garden, distinct(garden.leaf, [lerpColor(tone(1), garden.white, 0.7), garden.white], 80), glass[1]), 0, false, 0.018);
    gardener(bed, 1, 0.56, 0.08, reach([[-0.14, -0.46], [0.2, -0.92]], { face: 0.8 }), { mood: 'open' }, true);
  },
  // Watered from the left. Watered from the right
  queen: (bed) => {
    const { garden, tone } = bed;
    gardener(bed, 2, -0.62, 0.04, reach([[0.06, -0.56], [0.2, -0.62]]), { mood: 'smile', held: [null, can(garden, tone(1))] });
    gardener(bed, 3, 0.62, 0.06, reach([[0.06, -0.56], [0.2, -0.62]]), { mood: 'closed', held: [null, can(garden, tone(3))] }, true);
  },
  // The mole has made a move
  rook: (bed) => {
    gardener(bed, 4, 0.56, 0.16, reach([[-0.16, -0.94], [0.17, -0.94]], { face: 0.5, arms: [1, -1] }), { mood: 'open' }, true);
  },
  // A trim on the ladder
  bishop: (bed) => {
    const { pen, garden } = bed;
    for (const x of [0.36, 0.62]) pen.line(garden.root, 0.036, [x + 0.05, 0.1], [x - 0.05, -0.62]);
    for (let i = 0; i < 4; i++) pen.line(garden.root, 0.03, [0.4 - i * 0.022, -0.06 - i * 0.15], [0.66 - i * 0.022, -0.06 - i * 0.15]);
    gardener(bed, 5, 0.46, -0.5, reach([[0.14, -0.62], [0.22, -0.7]]), { mood: 'smile', held: [null, shears(garden)] }, true);
    for (const [x, y] of [[0.12, 0.12], [0.24, 0.17], [-0.02, 0.18]]) leafAt(pen, garden, x, y, 0.09, x * 9);
  },
  // Tied to a stake, for a straight back
  king: (bed) => {
    const { pen, garden, high } = bed;
    pen.line(garden.root, 0.045, [-0.3, 0.06], [-0.26, -high - 0.02]);
    for (const y of [0.42, 0.78]) {
      pen.line(garden.red, 0.035, [-0.3, -high * y], [y > 0.6 ? 0.13 : 0.16, -high * y + 0.01]);
      for (const s of [-1, 1]) pen.blob(garden.red, [[-0.29, -high * y], [-0.29 + s * 0.07, -high * y - 0.07], [-0.29 + s * 0.12, -high * y], [-0.29 + s * 0.07, -high * y + 0.045]]);
      pen.ball(garden.red, -0.29, -high * y, 0.028);
    }
    gardener(bed, 6, 0.48, 0.06, reach([[0.2, -0.88], [0.24, -0.5]]), {
      mood: 'smile',
      held: [null, (h) => h.line(garden.gold, 0.03, [0.03, -0.4], [0.03, 0.44])],
    }, true);
  },
};

const WIDE = 1.5;
const HIGH = 1.3;

// scheme-mode: semantic — lawn from the greenest tone, every piece in one foreground colour cut into four tones
export const crystalChessGardeners: PatternGenerator = {
  name: 'crystal-chess-gardeners',
  displayName: 'Crystal Chess Gardeners',
  description:
    'The glass chess set has been left in the garden and has taken root: a pawn is in bud, the knight has been nibbled, the queen is watered twice, the king is tied to a stake, and a mole has moved without being asked.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const glassTones = getParam(options, paramDefs, 'glassTones');
    const gardeners = getParam(options, paramDefs, 'gardeners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.292, 66);
    const [slideX, slideY, first, hop, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0062);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];

    const lawn = single ? [by(night ? 0.14 : 0.74), by(night ? 0.22 : 0.84)] : [lerpColor(near(look, 130, night ? 0.22 : 0.62), bg, 0.14), lerpColor(near(look, 125, night ? 0.29 : 0.74), bg, 0.16)];
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.6);
    const line = lerpColor(ink, near(look, 240, 0.16), single ? 0 : 0.3);
    const leaf = single ? by(night ? 0.5 : 0.36) : near(look, 130, night ? 0.44 : 0.38);
    const blooms = tonesOf(look, single ? [0.96, 0.2, 0.9, 0.3] : [0.62, 0.7, 0.56, 0.66], Math.floor(hue * 5) + 2);
    const garden: Garden = {
      look, line, white, leaf, blooms,
      leafDark: lerpColor(leaf, ink, 0.3),
      root: single ? by(night ? 0.62 : 0.2) : near(look, 28, night ? 0.5 : 0.4),
      soil: single ? by(0.3) : near(look, 24, 0.32),
      gold: single ? by(0.9) : near(look, 45, 0.76),
      red: single ? by(0.12) : near(look, 5, 0.5),
      metal: single ? by(0.8) : lerpColor(near(look, 215, 0.7), pale, 0.3),
      water: single ? white : lerpColor(near(look, 200, 0.7), white, 0.4),
    };
    const greenest = nearestHue(look.brights, 130);
    const pool = withoutColor(look.brights, greenest);
    const glasses = Array.from({ length: 6 }, (_, i): Glass => {
      const mid = single ? by([0.56, 0.9, 0.4, 0.8, 0.5, 0.7][i]) : toned(look, ring(pool, i + Math.floor(hue * 6)), [0.56, 0.62, 0.5][i % 3]);
      return [lerpColor(mid, white, 0.84), lerpColor(mid, white, 0.48), mid, lerpColor(mid, line, 0.42)];
    }).slice(0, glassTones);
    const cloth = tonesOf(look, single ? [0.95, 0.14, 0.86, 0.26, 0.98] : night ? [0.66, 0.78, 0.6, 0.72, 0.56] : [0.46, 0.4, 0.52, 0.36, 0.48], Math.floor(hue * 5) + 1);

    // The lawn has been cut in squares, seen from a slant
    const [tx, ty] = [WIDE / 2, HIGH / 2];
    pen.flat(lawn[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const j of repeats(offY, ty, halfY, ty * 2)) for (const i of repeats(offX, tx, halfX, tx * 2)) {
      if (wrapIndex(i, 2) || wrapIndex(j, 2)) continue;
      const [x, y] = [offX + i * tx, offY + j * ty];
      pen.facet(lawn[1], [x - tx, y], [x, y - ty], [x + tx, y], [x, y + ty]);
    }

    for (const row of repeats(offY, HIGH, halfY + 1.2, 0.5)) {
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      for (const col of repeats(shift, WIDE, halfX, 1)) {
        const [x, y] = [shift + col * WIDE, offY + row * HIGH + 0.1];
        if (y - 2 > halfY || y < -halfY - 0.3) continue;
        const own = rolls(placeAt(row, col), 12);
        const kind = ring(KINDS, col + row * (hop < 0.5 ? 2 : 4) + Math.floor(first * 6));
        const glass = ring(glasses, col * 2 + row * 3 + Math.floor(own[0] * 1.5));
        const mirror = own[1] < 0.5;
        const color = ring(blooms, col + row);
        // Flowers stand between the pieces
        const [fx, fy] = [x + WIDE * 0.5, y - HIGH * 0.06];
        for (const [k, dx] of [-0.13, 0.12, 0].entries()) {
          const tall = [0.32, 0.26, 0.44][k] * (0.9 + own[2 + k] * 0.3);
          pen.line(leaf, 0.026, [fx + dx * 0.5, fy + 0.04], [fx + dx, fy - tall]);
          leafAt(pen, garden, fx + dx * 0.6, fy, 0.24, (dx || 0.06) * 5, k === 1);
          bloom(pen, garden, fx + dx, fy - tall, 0.095, k === 2 ? ring(blooms, col + row + 1) : color, Math.floor(own[5 + k] * 3));
        }
        const high = (kind === 'knight' ? 1.12 : kind === 'queen' ? 1.5 : kind === 'king' ? 1.5 : CUTS[kind][CUTS[kind].length - 1][0]) * pieceSize * 0.9;
        const lifted = kind === 'rook';
        pen.disc(withAlpha(ink, 0.2), x + 0.08, y + 0.02, 0.46 * pieceSize, 0.13);
        if (lifted) {
          pen.blob(garden.soil, [[x - 0.52, y + 0.12], [x - 0.36, y - 0.1], [x, y - 0.2], [x + 0.34, y - 0.1], [x + 0.5, y + 0.12], [x, y + 0.17]]);
          for (const [dx, dy] of [[-0.44, 0.14], [0.4, 0.15], [0.1, 0.17]]) pen.ball(garden.soil, x + dx, y + dy, 0.06, 0.045);
        }
        const bed: Bed = {
          pen, garden, high,
          tone: (n) => ring(cloth, col + row * 2 + n),
          wear: (n, change = {}) => {
            const top = ring(cloth, col + row * 2 + n + Math.floor(own[9] * 3));
            const suit = wearOf(look, wearAt(row, col, n), lawn[0], { cut: 'trousers', child: false, ...change, top }, cloth);
            return { ...suit, low: distinct(top, [night ? lerpColor(near(look, 215, 0.6), pale, 0.2) : near(look, 215, 0.34), ring(cloth, n + 2), white, ink], 80), shoe: distinct(lawn[0], [garden.red, ink, white], 80), hat: n % 3 === 1 ? 'scarf' : 'straw', cap: distinct(suit.hair, [garden.gold, white], 60) };
          },
        };
        pen.at(x, y, 1, (p) => {
          p.at(0, lifted ? -0.42 : 0, pieceSize * 0.9, (q) => {
            drawPiece(q, kind, glass, kind === 'knight', garden);
            overgrow(q, garden, high / pieceSize / 0.9, own[8], color);
          }, lifted ? 0.13 : 0, false, 0.0062);
          if (lifted) p.at(0, 0.04, 0.5, (m) => drawMole(m, garden), 0, false, 0.014);
          if (own[10] < gardeners) TALES[kind]({ ...bed, pen: p }, glass);
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
