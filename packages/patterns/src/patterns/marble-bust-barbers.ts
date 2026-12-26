import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bustSize', label: 'Bust Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hairKinds', label: 'Hair Kinds', min: 3, max: 11, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'barbers', label: 'Barbers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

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
  cut: 'trousers' | 'shorts' | 'skirt' | 'dress' | 'coat';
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

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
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
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  // A skirt ends above the knees of somebody who sits
  const drop = Math.min(hem, Math.max(0.09, (Math.max(feet[0][1], feet[1][1]) - hip[1]) * 0.62));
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
  if (pen.pixel > 45) pen.clip(trunk, () => {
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

// ── Marble in two flat steps. The head has a radius of one. ─────────

interface Marble {
  look: Look;
  lit: string;
  shade: string;
  line: string;
}

/** Fill, the shaded right side, and a rim */
function carved(pen: Pen, { lit, shade, line }: Marble, trace: (c: Ctx) => void, from = 0.35) {
  pen.form(lit, trace, undefined, line);
  pen.clip(trace, () => pen.flat(shade, from, -5, 6, 10));
}

const curl = (pen: Pen, m: Marble, x: number, y: number, r: number) => {
  pen.form(x > 0.3 ? m.shade : m.lit, (c) => c.ellipse(x, y, r, r, 0, 0, TAU), undefined, m.line);
  if (pen.pixel * r > 5) pen.arc(m.line, r * 0.2, x, y, r * 0.42, 0.6, 5);
};

/** Behind the head, or in front of it */
function stoneHair(pen: Pen, m: Marble, kind: number, front: boolean) {
  const cap = (c: Ctx) => {
    c.moveTo(-1.0, 0.0);
    c.bezierCurveTo(-1.2, -1.5, 1.2, -1.5, 1.0, 0.0);
    c.quadraticCurveTo(0.84, -0.5, 0.3, -0.62);
    c.quadraticCurveTo(-0.5, -0.6, -1.0, 0.0);
  };
  const grooves = (list: readonly (readonly Dot[])[]) => {
    if (pen.pixel > 22) for (const points of list) pen.curve(m.line, 0.05, points);
  };
  if (kind === 0) {
    // Rows of small curls
    if (front) for (const [n, r, a] of [[9, 1.02, 0.29], [7, 0.76, 0.27]]) for (let i = 0; i < n; i++) curl(pen, m, ...polar(r, Math.PI * (1.02 + (i / (n - 1)) * 0.96), 0, -0.12), a);
  } else if (kind === 1) {
    // A tower in five floors
    if (front) {
      for (const [y, w] of [[-2.55, 0.36], [-2.2, 0.56], [-1.8, 0.74], [-1.36, 0.9], [-0.9, 1.02]]) carved(pen, m, (c) => c.ellipse(0, y, w, 0.33, 0, 0, TAU));
      curl(pen, m, 0, -2.92, 0.2);
      for (const side of [-1, 1]) curl(pen, m, side * 0.98, -0.36, 0.24);
    }
  } else if (kind === 2) {
    // Nothing on top, and he likes it
    if (front) for (const side of [-1, 1]) for (const [x, y] of [[1.0, -0.2], [1.04, 0.14]]) curl(pen, m, side * x, y, 0.2);
  } else if (kind === 3) {
    // A crest of points
    if (front) for (const [a, h] of [[-0.62, 0.7], [-0.3, 0.98], [0, 1.1], [0.3, 0.98], [0.62, 0.7]]) pen.at(Math.sin(a) * 0.92, -Math.cos(a) * 0.86, 1, (p) => carved(p, m, (c) => {
      c.moveTo(-0.22, 0.12);
      c.lineTo(0, -h);
      c.lineTo(0.22, 0.12);
      c.closePath();
    }, 0.02), a);
  } else if (kind === 4) {
    // Long waves
    if (!front) carved(pen, m, (c) => traceSmooth(c, [[0, -1.2], [1.14, -0.7], [1.3, 0.2], [1.12, 0.8], [1.44, 1.5], [0.7, 1.9], [-0.7, 1.9], [-1.44, 1.5], [-1.12, 0.8], [-1.3, 0.2], [-1.14, -0.7]]));
    else {
      carved(pen, m, (c) => {
        c.moveTo(-1.12, 0.3);
        c.bezierCurveTo(-1.36, -1.6, 1.36, -1.6, 1.12, 0.3);
        c.quadraticCurveTo(0.9, -0.5, 0, -0.94);
        c.quadraticCurveTo(-0.9, -0.5, -1.12, 0.3);
      });
      grooves([[[-0.1, -1.1], [-0.76, -0.7], [-1.04, 0]], [[0.1, -1.1], [0.76, -0.7], [1.04, 0]]]);
    }
  } else if (kind === 5) {
    // A straight fringe
    if (!front) carved(pen, m, (c) => c.roundRect(-1.16, -1.1, 2.32, 1.9, [0.9, 0.9, 0.1, 0.1]));
    else {
      carved(pen, m, (c) => {
        c.moveTo(-1.06, -0.34);
        c.bezierCurveTo(-1.16, -1.46, 1.16, -1.46, 1.06, -0.34);
        c.closePath();
      });
      grooves([-0.7, -0.35, 0, 0.35, 0.7].map((x): Dot[] => [[x * 0.8, -1.0], [x, -0.4]]));
    }
  } else if (kind === 6) {
    // A wreath over short hair
    if (front) {
      carved(pen, m, cap);
      const leaf = near(m.look, 130, 0.44);
      for (const side of [-1, 1]) for (let i = 0; i < 5; i++) pen.ball(leaf, side * (0.2 + i * 0.21), -0.92 + i * i * 0.048, 0.22, 0.1, side * (0.5 + i * 0.22));
    }
  } else if (kind === 7) {
    // Buns, one on each side and one in the middle
    if (!front) for (const [x, y, r] of [[-1.0, -0.96, 0.46], [1.0, -0.96, 0.46], [0, -1.5, 0.5]]) {
      carved(pen, m, (c) => c.arc(x, y, r, 0, TAU));
      if (pen.pixel > 22) pen.arc(m.line, 0.05, x, y, r * 0.5, 0.4, 5.2);
    }
    else carved(pen, m, cap);
  } else if (kind === 8) {
    // One great wave to the front
    if (front) {
      carved(pen, m, (c) => traceSmooth(c, [[-1.02, 0.0], [-1.14, -0.7], [-0.5, -1.4], [0.5, -1.86], [1.4, -1.5], [1.32, -1.0], [0.86, -1.1], [0.9, -0.76], [1.02, -0.1], [0.72, -0.5], [0, -0.62], [-0.76, -0.46]]));
      grooves([[[-0.84, -0.5], [-0.2, -1.1], [0.6, -1.42], [1.1, -1.3]], [[-0.5, -0.56], [0.1, -0.94], [0.76, -1.16]]]);
    }
  } else if (kind === 9) {
    // A plait over one shoulder
    if (front) {
      carved(pen, m, cap);
      grooves([[[0.4, -1.1], [-0.2, -0.84], [-0.86, -0.4]]]);
      for (let i = 0; i < 6; i++) curl(pen, m, -1.04 - (i % 2) * 0.1 + i * 0.03, 0.06 + i * 0.3, 0.24 - i * 0.012);
      pen.poly(near(m.look, 4, 0.52), [[-0.95, 1.7], [-1.26, 1.94], [-0.68, 1.94]]);
    }
  } else if (front) {
    // Only half of it is done, the rest is still a block
    carved(pen, m, (c) => {
      c.moveTo(-0.1, -0.5);
      c.lineTo(-0.06, -1.66);
      c.lineTo(1.24, -1.56);
      c.lineTo(1.3, 0.2);
      c.lineTo(0.94, 0.2);
      c.quadraticCurveTo(0.8, -0.5, -0.1, -0.5);
    }, 0.6);
    grooves([[[0.2, -1.3], [0.4, -1.1]], [[0.6, -1.36], [0.8, -1.16]], [[1.0, -1.0], [1.16, -0.8]], [[0.3, -0.9], [0.5, -0.7]], [[1.0, -0.4], [1.16, -0.2]]]);
    for (const [x, y] of [[-0.24, -0.9], [-0.6, -0.76], [-0.88, -0.48], [-1.02, -0.14], [-0.46, -1.1]]) curl(pen, m, x, y, 0.26);
  }
}

/** 0 none, 1 long curls, 2 a point, 3 a moustache, 4 square */
function stoneBeard(pen: Pen, m: Marble, kind: number) {
  if (kind === 1) for (const [y, n, w] of [[0.62, 5, 0.72], [0.94, 5, 0.74], [1.26, 4, 0.56], [1.56, 3, 0.36], [1.82, 1, 0]]) for (let i = 0; i < n; i++) curl(pen, m, n > 1 ? -w + (i * 2 * w) / (n - 1) : 0, y, 0.24);
  else if (kind === 2) {
    carved(pen, m, (c) => traceSmooth(c, [[-0.86, 0.3], [-0.4, 0.44], [0, 0.4], [0.4, 0.44], [0.86, 0.3], [0.6, 1.1], [0.1, 1.9], [-0.16, 1.8], [-0.6, 1.1]]), 0.12);
    if (pen.pixel > 22) for (const x of [-0.3, 0, 0.3]) pen.curve(m.line, 0.05, [[x * 1.4, 0.8], [x, 1.2], [x * 0.3, 1.64]]);
  } else if (kind === 4) {
    carved(pen, m, (c) => c.roundRect(-0.8, 0.4, 1.6, 1.16, [0.1, 0.1, 0.24, 0.24]), 0.2);
    if (pen.pixel > 22) for (const x of [-0.5, -0.2, 0.1, 0.4]) pen.line(m.line, 0.05, [x, 0.86], [x, 1.46]);
  }
  if (kind && kind !== 1) for (const side of [-1, 1]) carved(pen, m, (c) => traceSmooth(c, [[side * 0.02, 0.42], [side * 0.4, 0.4], [side * 0.8, 0.12], [side * 0.72, 0.5], [side * 0.3, 0.64]]), side > 0 ? 0 : 4);
}

interface Client {
  hair: number;
  beard: number;
  mood: Mood;
  /** A patterned cloth round the shoulders */
  cloth?: string;
  trim?: string;
  nod?: number;
  arm?: (pen: Pen) => void;
}

/** A bust, one unit wide at the shoulders, its foot at y = 0 */
function bust(pen: Pen, m: Marble, { hair, beard, mood, cloth, trim = m.lit, nod = 0, arm }: Client) {
  carved(pen, m, (c) => c.roundRect(-0.2, -0.13, 0.4, 0.13, 0.03), 0.05);
  arm?.(pen);
  const chest = (c: Ctx) => {
    c.moveTo(-0.12, -0.08);
    c.quadraticCurveTo(-0.34, -0.22, -0.46, -0.44);
    c.quadraticCurveTo(-0.44, -0.62, -0.14, -0.66);
    c.lineTo(0.14, -0.66);
    c.quadraticCurveTo(0.44, -0.62, 0.46, -0.44);
    c.quadraticCurveTo(0.34, -0.22, 0.12, -0.08);
    c.closePath();
  };
  carved(pen, m, chest, 0.12);
  for (const side of [-1, 1]) pen.curve(m.line, 0.014, [[side * 0.05, -0.36], [side * 0.18, -0.32], [side * 0.28, -0.4]]);
  carved(pen, m, (c) => {
    c.moveTo(-0.13, -0.6);
    c.lineTo(-0.11, -0.86);
    c.lineTo(0.11, -0.86);
    c.lineTo(0.13, -0.6);
    c.quadraticCurveTo(0, -0.52, -0.13, -0.6);
  }, 0.03);
  if (cloth) {
    const wrap = (c: Ctx) => traceSmooth(c, [[-0.14, -0.7], [0, -0.66], [0.14, -0.7], [0.44, -0.58], [0.52, -0.36], [0.36, -0.14], [0, -0.08], [-0.36, -0.14], [-0.52, -0.36], [-0.44, -0.58]]);
    pen.form(cloth, wrap);
    pen.clip(wrap, () => {
      for (let i = -5; i < 6; i++) pen.line(trim, 0.045, [i * 0.06, -0.72], [i * 0.16, 0]);
    });
    pen.curve(trim, 0.03, [[-0.15, -0.69], [0, -0.64], [0.15, -0.69]]);
  }
  pen.at(0, -1.04, 0.26, (p) => {
    stoneHair(p, m, hair, false);
    for (const side of [-1, 1]) carved(p, m, (c) => c.ellipse(side * 0.92, 0.1, 0.17, 0.25, 0, 0, TAU), side > 0 ? 0 : 4);
    const face = (c: Ctx) => traceSmooth(c, [[0, -1], [0.76, -0.68], [0.92, 0.04], [0.68, 0.7], [0.2, 1.02], [-0.2, 1.02], [-0.68, 0.7], [-0.92, 0.04], [-0.76, -0.68]]);
    carved(p, m, face, 0.42);
    // Brows run into a long straight nose; the eyes are smooth stone
    p.facet(m.shade, [0.0, -0.14], [0.15, 0.36], [-0.12, 0.36]);
    p.curve(m.line, 0.07, [[-0.6, -0.16], [-0.34, -0.26], [-0.1, -0.16], [-0.08, 0.3]]);
    p.curve(m.line, 0.07, [[0.1, -0.18], [0.34, -0.28], [0.6, -0.18]]);
    p.line(m.line, 0.06, [-0.12, 0.36], [0.13, 0.36]);
    for (const x of [-0.36, 0.36]) {
      if (mood === 'closed' || mood === 'laugh') p.arc(m.line, 0.075, x, mood === 'laugh' ? 0.12 : -0.02, 0.15, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
      else p.form(m.lit, (c) => c.ellipse(x, 0.0, 0.17, 0.1, 0, 0, TAU), 0.03, m.line);
    }
    stoneBeard(p, m, beard);
    if (mood === 'open') p.disc(m.line, 0, 0.66, 0.13, 0.15);
    else if (mood === 'sour') p.arc(m.line, 0.075, 0, 0.8, 0.2, 1.2 * Math.PI, 1.8 * Math.PI);
    else p.arc(m.line, 0.075, 0, 0.5, 0.2, 0.2 * Math.PI, 0.8 * Math.PI);
    stoneHair(p, m, hair, true);
  }, nod);
}

function plinth(pen: Pen, m: Marble, color: string, trim: string, print: number, high: number) {
  const w = 0.31;
  const block = (c: Ctx) => c.rect(-w, -high, w * 2, high);
  pen.form(color, block);
  pen.clip(block, () => {
    if (print === 0) for (let i = -4; i < 5; i += 2) pen.flat(trim, i * 0.07 - 0.035, -high, 0.07, high);
    else if (print === 1) for (let j = 0; j < 6; j++) pen.line(trim, 0.04, ...Array.from({ length: 9 }, (_, i): Dot => [-0.36 + i * 0.09, -0.1 - j * 0.15 + (i % 2) * 0.08]));
    else if (print === 2) for (let j = 0; j < 7; j++) for (let i = 0; i < 6; i++) { if ((i + j) % 2) pen.flat(trim, -w + i * 0.104, -high + j * 0.104, 0.104, 0.104); }
    else if (print === 3) for (const s of [1, 0.66, 0.34]) pen.poly(s === 0.66 ? color : trim, [[0, -high / 2 - 0.36 * s], [0.26 * s, -high / 2], [0, -high / 2 + 0.36 * s], [-0.26 * s, -high / 2]], 0);
    else for (let j = 0; j < 5; j++) for (let i = 0; i < 4; i++) pen.arc(trim, 0.03, -0.27 + i * 0.18, -0.06 - j * 0.15, 0.08, Math.PI, TAU);
  });
  for (const [y, more] of [[-high - 0.07, 0.07], [-0.09, 0.07]]) pen.box(m.lit, -w - more, y, (w + more) * 2, 0.09, 0.015);
}

// ── At work. The bust stands on its plinth at x = 0.24, the barber to the left of it. ─────────

interface Chair {
  pen: Pen;
  m: Marble;
  client: (change: Partial<Client>) => Client;
  wear: (n: number, change?: Partial<Wear>) => Wear;
  tone: (n: number) => string;
  /** Height of the plinth */
  high: number;
  working: boolean;
}

const hammer = (m: Marble) => (h: Pen) => {
  h.line(near(m.look, 28, 0.46), 0.03, [0, 0.05], [0.02, -0.16]);
  h.box(lerpColor(m.look.ink, m.look.pale, 0.42), -0.06, -0.23, 0.17, 0.08, 0.015);
};
const chisel = (m: Marble) => (h: Pen) => {
  h.line(lerpColor(m.look.ink, m.look.pale, 0.55), 0.026, [-0.02, 0], [0.12, -0.03]);
};
const comb = (color: string) => (h: Pen) => {
  h.box(color, -0.02, -0.09, 0.22, 0.045, 0.01);
  for (let i = 0; i < 6; i++) h.line(color, 0.013, [0.0 + i * 0.036, -0.06], [0.0 + i * 0.036, 0.0]);
};

function step(pen: Pen, color: string, x: number, h: number) {
  pen.box(color, x - 0.24, -h, 0.48, h, 0.02);
  pen.line(deep(pen.look, color, 0.3), 0.018, [x - 0.24, -h + 0.06], [x + 0.24, -h + 0.06]);
}

function barber({ pen, m, wear }: Chair, n: number, pose: Pose, extra: Extras, x = -0.36, y = 0, change: Partial<Wear> = {}) {
  const color = near(m.look, 210, 0.6);
  const own = wear(n, change);
  const coat = distinct(own.top, [m.look.pale, color, m.look.ink], 80);
  pen.at(x, -y, 1.14, (p) => drawPerson(p, own, pose, {
    ...extra,
    torso: (q) => {
      q.poly(coat, [[-0.05, 0.07], [0.055, 0.07], [0.09, 0.5], [-0.085, 0.5]]);
      q.line(deep(m.look, coat, 0.3), 0.012, [-0.05, 0.3], [0.06, 0.3]);
    },
  }));
}

const reachUp = (hands: readonly [Dot, Dot], more: Partial<Pose> = {}): Pose => posed({ face: 0.7, hands, arms: [1, -1], ...more });

const CHAIRS: readonly ((chair: Chair) => void)[] = [
  // Hammer, chisel, and please keep still
  (chair) => {
    const { pen, m, client, high, working, tone } = chair;
    pen.at(0.24, -high, 1, (p) => bust(p, m, client({ mood: 'closed', cloth: tone(0) })));
    if (!working) return;
    step(pen, tone(1), -0.4, 0.3);
    barber(chair, 0, reachUp([[-0.02, -1.08], [0.24, -0.98]], { neck: [0.03, -0.79] }), { mood: 'calm', held: [hammer(m), chisel(m)] }, -0.4, 0.3);
    for (const [x, y] of [[0.02, -1.96], [-0.08, -1.86], [0.0, -2.08], [-0.12, -2.02]]) pen.poly(m.lit, [[x, y], [x + 0.04, y - 0.02], [x + 0.03, y + 0.03]], 0.005);
  },
  // Like this one here, says the emperor
  (chair) => {
    const { pen, m, client, high, working, tone } = chair;
    pen.at(0.3, -high, 1, (p) => bust(p, m, client({
      hair: 6, beard: 0, mood: 'smile', nod: -0.08,
      arm: (q) => {
        q.limb(m.lit, [[-0.34, -0.42], [-0.5, -0.24], [-0.6, -0.5]], [0.09, 0.075, 0.05]);
        q.limb(m.lit, [[-0.6, -0.5], [-0.64, -0.64]], [0.024, 0.018]);
        q.limb(m.lit, [[-0.57, -0.52], [-0.52, -0.56]], [0.024, 0.018]);
      },
    })));
    if (!working) return;
    barber(chair, 1, posed({ hands: [[-0.17, -0.74], [0.17, -0.74]], face: 0.3, arms: [1, -1] }), {
      mood: 'open',
      lap: (p) => {
        p.box(near(m.look, 40, 0.56), -0.18, -0.96, 0.36, 0.44, 0.02);
        p.box(m.look.pale, -0.145, -0.925, 0.29, 0.37, 0.01);
        p.at(0, -0.68, 0.085, (h) => {
          stoneHair(h, { ...m, lit: tone(2), shade: tone(2) }, 1, true);
          h.ball(m.lit, 0, 0, 0.8, 0.9);
          for (const x of [-0.3, 0.3]) h.disc(m.line, x, 0, 0.1);
        });
      },
    }, -0.46);
  },
  // One curl has come off. Nobody has seen it
  (chair) => {
    const { pen, m, client, high, working } = chair;
    pen.at(0.26, -high, 1, (p) => {
      bust(p, m, client({ hair: 0, mood: 'sour' }));
      // The gap
      p.poly(m.shade, [[-0.3, -1.2], [-0.2, -1.24], [-0.18, -1.14], [-0.26, -1.12]]);
    });
    if (!working) return;
    barber(chair, 2, { hip: [0, -0.47], neck: [-0.02, -0.79], hands: [[-0.2, -0.45], [0.16, -0.94]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] }, { mood: 'open', held: [(h) => curl(h, m, 0, 0.02, 0.07), (h) => h.line(near(m.look, 28, 0.46), 0.028, [0, 0.08], [0.02, -0.12])] }, -0.44);
    for (const [x, y] of [[-0.1, -0.03], [0.0, -0.06], [-0.2, -0.05]]) pen.poly(m.lit, [[x, y], [x + 0.05, y - 0.02], [x + 0.04, y + 0.03]], 0.005);
  },
  // The philosopher wants only the beard done
  (chair) => {
    const { pen, m, client, high, working, tone } = chair;
    pen.at(0.24, -high, 1, (p) => {
      bust(p, m, client({ hair: 2, beard: 1, mood: 'closed', cloth: tone(0) }));
      if (working) for (const [x, y] of [[-0.17, -0.8], [0.02, -0.74], [0.18, -0.8], [-0.08, -0.62], [0.1, -0.62]]) p.box(tone(3), x - 0.06, y - 0.032, 0.12, 0.064, 0.025);
    });
    if (!working) return;
    barber(chair, 3, reachUp([[0.12, -0.92], [0.3, -0.98]], { neck: [0.04, -0.79] }), { mood: 'smile', held: [null, comb(tone(3))] }, -0.4, 0.14);
    step(pen, tone(1), -0.4, 0.14);
  },
  // A pigeon waits until it is its turn, on the head
  (chair) => {
    const { pen, m, client, high, working, tone } = chair;
    const { look } = m;
    pen.at(0.24, -high, 1, (p) => bust(p, m, client({ hair: 2, beard: 2, mood: 'sour' })));
    pen.at(0.24, -high - 1.28, 0.46, (p) => {
      const blue = near(look, 215, 0.52);
      for (const x of [-0.06, 0.08]) p.line(near(look, 8, 0.56), 0.04, [x, -0.12], [x, 0.02]);
      p.blob(blue, [[0.62, -0.24], [0.2, -0.46], [-0.16, -0.56], [-0.32, -0.3], [-0.1, -0.1], [0.24, -0.12]]);
      p.blob(light(look, blue, 0.32), [[0.46, -0.26], [0.12, -0.42], [-0.08, -0.3], [0.12, -0.18]]);
      p.limb(near(look, 150, 0.46), [[-0.16, -0.42], [-0.26, -0.7]], [0.15, 0.1]);
      p.ball(blue, -0.27, -0.74, 0.14);
      p.poly(near(look, 40, 0.72), [[-0.38, -0.79], [-0.55, -0.71], [-0.38, -0.68]]);
      p.disc(look.ink, -0.31, -0.76, 0.034);
    });
    if (!working) return;
    step(pen, tone(1), -0.42, 0.24);
    barber(chair, 4, reachUp([[-0.18, -0.5], [0.2, -1.1]], { nod: -0.24 }), { mood: 'open', held: [hammer(m), (h) => h.blob(tone(2), [[-0.04, 0.02], [0.02, -0.1], [0.16, -0.12], [0.18, 0.04], [0.06, 0.12]])] }, -0.42, 0.24);
  },
  // Dust off, look into the mirror: a masterpiece
  (chair) => {
    const { pen, m, client, high, working, tone } = chair;
    pen.at(0.26, -high, 1, (p) => bust(p, m, client({ mood: 'laugh', cloth: tone(2), nod: 0.06 })));
    if (!working) return;
    step(pen, tone(0), -0.42, 0.3);
    barber(chair, 5, reachUp([[-0.18, -0.5], [0.12, -0.9]]), {
      mood: 'laugh',
      held: [(h) => {
        // A soft brush
        h.line(near(m.look, 28, 0.46), 0.032, [0, 0.04], [-0.06, -0.12]);
        h.blob(m.look.pale, [[-0.1, -0.1], [-0.14, -0.24], [-0.06, -0.28], [0.01, -0.22], [-0.03, -0.1]]);
      }, (h) => {
        h.line(near(m.look, 40, 0.56), 0.036, [0, 0.03], [0.05, -0.1]);
        h.ball(near(m.look, 40, 0.56), 0.1, -0.23, 0.15, 0.17, 0.3);
        h.disc(lerpColor(near(m.look, 200, 0.7), m.look.pale, 0.4), 0.1, -0.23, 0.115, 0.135, 0.3);
      }],
    }, -0.42, 0.3);
  },
  // Two at once, and they do not agree
  (chair) => {
    const { pen, m, client, high, working, tone } = chair;
    pen.at(0.02, -high, 1, (p) => bust(p, m, client({ hair: 10, mood: 'open', beard: 0 })));
    if (!working) return;
    step(pen, tone(1), -0.56, 0.32);
    step(pen, tone(2), 0.62, 0.32);
    barber(chair, 6, reachUp([[-0.06, -1.06], [0.2, -0.98]]), { mood: 'sour', held: [hammer(m), chisel(m)] }, -0.56, 0.32);
    pen.at(0.62, 0, 1, (p) => barber({ ...chair, pen: p }, 7, reachUp([[-0.16, -0.5], [0.2, -1.0]]), { mood: 'sour', held: [null, comb(tone(3))] }, 0, 0.32), 0, true);
  },
];

const WIDE = 1.66;
const HIGH = 2.62;

// scheme-mode: semantic — bg tints the hall, foregrounds the marble niches, plinths and cloths, the busts stay cream
export const marbleBustBarbers: PatternGenerator = {
  name: 'marble-bust-barbers',
  displayName: 'Marble Bust Barbers',
  description:
    'The busts want modern hair and the barber needs a chisel: an emperor points at a picture, one curl has broken off and is hidden quickly, a philosopher wants only the beard done, and a pigeon waits on a head.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bustSize = getParam(options, paramDefs, 'bustSize');
    const hairKinds = getParam(options, paramDefs, 'hairKinds');
    const barbers = getParam(options, paramDefs, 'barbers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.232, 60);
    const [slideX, slideY, first, stride, hue, firstHair] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const veinAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const cream = single ? by(0.97) : lerpColor(lerpColor(pale, '#ffffff', 0.4), near(look, 42, 0.86), 0.12);
    const m: Marble = { look, lit: cream, shade: single ? by(0.78) : lerpColor(cream, near(look, 24, 0.5), 0.26), line: single ? by(0.12) : lerpColor(ink, near(look, 24, 0.4), 0.35) };
    const colors = Array.from({ length: Math.max(4, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.5, 0.34, 0.64][i % 3] : [0.48, 0.58, 0.42][i % 3]));
    const hall = single ? by(night ? 0.2 : 0.8) : lerpColor(near(look, 36, night ? 0.24 : 0.78), bg, 0.4);
    const trim = night ? lerpColor(hall, pale, 0.3) : lerpColor(hall, '#ffffff', 0.55);
    const hop = pick([2, 3, 4], stride);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    pen.flat(hall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const floor = offY + row * HIGH;
      if (floor - HIGH > halfY || floor + 0.4 < -halfY) continue;
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const cells = repeats(shift, WIDE, halfX, WIDE * 0.7);
      for (const col of cells) {
        const x = shift + col * WIDE;
        // A round-headed niche of coloured marble with veins
        const stone = lerpColor(ring(colors, col + row * 2), night || single ? ink : pale, single ? (night ? 0.45 : 0.1) : 0.18);
        const niche = (c: Ctx) => {
          c.moveTo(x - 0.7, floor);
          c.lineTo(x - 0.7, floor - 1.58);
          c.arc(x, floor - 1.58, 0.7, Math.PI, TAU);
          c.lineTo(x + 0.7, floor);
          c.closePath();
        };
        pen.form(trim, (c) => {
          c.moveTo(x - 0.79, floor);
          c.lineTo(x - 0.79, floor - 1.58);
          c.arc(x, floor - 1.58, 0.79, Math.PI, TAU);
          c.lineTo(x + 0.79, floor);
          c.closePath();
        });
        pen.form(stone, niche);
        pen.clip(niche, () => {
          pen.flat(withAlpha(ink, 0.14), x - 0.7, floor - 2.3, 0.2, 2.3);
          for (let i = 0; i < 5; i++) {
            const [a, b, c, d] = rolls(veinAt(row, col, i), 4);
            const y = floor - 0.2 - i * 0.46 - a * 0.2;
            pen.curve(lerpColor(stone, pale, 0.3), 0.012 + d * 0.022, [[x - 0.75, y], [x - 0.3 + b * 0.2, y - 0.28 + c * 0.2], [x + 0.2, y - 0.1 - a * 0.2], [x + 0.75, y - 0.5 + b * 0.3]]);
          }
          for (let i = -4; i < 5; i++) pen.line(lerpColor(stone, pale, 0.22), 0.02, [x, floor - 1.52], polar(0.8, -Math.PI / 2 + i * 0.35, x, floor - 1.52));
          pen.ball(lerpColor(stone, pale, 0.3), x, floor - 1.52, 0.16);
        });
        // Half columns between the niches
        const px = x + WIDE / 2;
        pen.box(trim, px - 0.07, floor - 2.2, 0.14, 2.2);
        pen.flat(lerpColor(trim, ink, 0.16), px + 0.02, floor - 2.2, 0.05, 2.2);
      }
      // A step with checks runs along the foot, a cornice above
      const tile = 0.21;
      pen.box(trim, -halfX - 0.2, floor, halfX * 2 + 0.4, 0.17);
      for (let i = Math.floor((-halfX - offX) / tile) - 1; offX + i * tile < halfX; i++) if (wrapIndex(i, 2)) pen.flat(lerpColor(ring(colors, row), ink, 0.12), offX + i * tile, floor + 0.05, tile, 0.12);
      pen.flat(lerpColor(hall, ink, 0.3), -halfX, floor + 0.17, halfX * 2, 0.05);
      for (const col of cells) {
        const x = shift + col * WIDE;
        if (Math.abs(x) > halfX + 1) continue;
        const [here, flip, tone, printRoll, beardRoll] = rolls(placeAt(row, col), 5);
        const serial = col + row * hop + Math.floor(first * CHAIRS.length);
        const own = Math.floor(tone * 7);
        const stone = ring(colors, col + row * 2);
        const cloth = (n: number) => distinct(stone, [ring(colors, own + n), ring(colors, own + n + 1), ring(colors, own + n + 2), pale], 60);
        const high = 0.72;
        const hair = wrapIndex(col * 3 + row * 5 + Math.floor(firstHair * 11), hairKinds);
        pen.at(x, floor + 0.1, bustSize, (p) => {
          const what = wrapIndex(serial, CHAIRS.length);
          const at = what === 6 ? 0.02 : what === 1 ? 0.3 : what === 2 || what === 5 ? 0.26 : 0.24;
          p.at(at, 0, 1, (q) => plinth(q, m, cloth(1), distinct(cloth(1), [m.lit, ink], 80), Math.floor(printRoll * 5), high));
          CHAIRS[what]({
            pen: p,
            m,
            high: high + 0.06,
            working: here < barbers,
            tone: cloth,
            client: (change) => ({ hair, beard: hair === 5 || hair === 7 || hair === 9 ? 0 : [0, 2, 0, 4, 1, 0][Math.floor(beardRoll * 6)], mood: 'smile', trim: m.lit, ...change }),
            wear: (n, change = {}) => wearOf(look, wearAt(row, col, n), stone, { cut: 'trousers', child: false, hat: 'none', sleeve: 0.45, ...change }),
          });
        }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
