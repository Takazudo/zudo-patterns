import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plaitSize', label: 'Plait Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bulbKinds', label: 'Bulb Kinds', min: 2, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'plaiters', label: 'Plaiters', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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

// ── Heads of animals, with a radius of one. `face` turns them from -1 to 1. ─────────

interface Fur {
  base: string;
  /** Stripes, ears, muzzle marks */
  mark: string;
  belly: string;
}

/** Two eyes, open or shut */
function beastEyes(pen: Pen, color: string, x: number, y: number, gap: number, mood: Mood, r = 0.1) {
  for (const side of [-1, 1]) {
    const ex = x + side * gap;
    if (mood === 'closed' || mood === 'blow') pen.arc(color, r * 0.9, ex, y - r * 0.5, r * 1.5, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'laugh') pen.arc(color, r * 0.9, ex, y + r * 0.6, r * 1.5, 1.1 * Math.PI, 1.9 * Math.PI);
    else {
      pen.disc(color, ex, y, r, r * 1.3);
      if (pen.pixel > 26) pen.disc(pen.look.pale, ex + r * 0.32, y - r * 0.5, r * 0.34);
      if (mood === 'sour') pen.line(color, r * 0.7, [ex - side * r * 1.4, y - r * 1.4], [ex + side * r * 1.4, y - r * 2.4]);
    }
  }
}

/** A mouth below (x, y), as the mood wants it */
function beastMouth(pen: Pen, color: string, x: number, y: number, size: number, mood: Mood) {
  const { look } = pen;
  const tongue = near(look, 356, 0.6);
  if (mood === 'open') {
    pen.disc(look.ink, x, y + size * 0.7, size * 0.72, size * 0.86);
    pen.clip((c) => c.ellipse(x, y + size * 0.7, size * 0.72, size * 0.86, 0, 0, TAU), () => pen.disc(tongue, x, y + size * 1.4, size * 0.56, size * 0.42));
  } else if (mood === 'laugh') {
    const trace = (c: Ctx) => {
      c.moveTo(x - size, y);
      c.quadraticCurveTo(x, y + size * 0.3, x + size, y);
      c.quadraticCurveTo(x + size * 0.4, y + size * 1.5, x, y + size * 1.4);
      c.quadraticCurveTo(x - size * 0.4, y + size * 1.5, x - size, y);
    };
    pen.form(look.ink, trace, 0);
    pen.clip(trace, () => pen.disc(tongue, x, y + size * 1.3, size * 0.6, size * 0.4));
  } else if (mood === 'sour') pen.arc(color, 0.075, x, y + size, size * 0.6, 1.15 * Math.PI, 1.85 * Math.PI);
  else if (mood === 'blow') pen.disc(color, x, y + size * 0.5, size * 0.24);
  else for (const side of [-1, 1]) pen.arc(color, 0.075, x + side * size * 0.42, y, size * 0.42, 0.08 * Math.PI, 0.92 * Math.PI);
}

function catHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood) {
  const s = face * 0.32;
  const line = inkOn(pen.look, base);
  for (const side of [-1, 1]) {
    pen.poly(base, [[side * 0.98, -0.16], [side * 0.86, -1.24], [side * 0.2, -0.82]]);
    pen.facet(near(pen.look, 356, 0.66), [side * 0.82, -0.6], [side * 0.78, -1.0], [side * 0.46, -0.8]);
  }
  const round: readonly Dot[] = [[0, -0.86], [0.76, -0.66], [1.08, 0.06], [0.8, 0.72], [0, 0.9], [-0.8, 0.72], [-1.08, 0.06], [-0.76, -0.66]];
  pen.blob(base, round);
  pen.clip((c) => traceSmooth(c, round), () => {
    for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [s + x, -1], [s + x * 0.8, -0.5]);
    pen.disc(belly, s, 0.66, 0.5, 0.44);
  });
  beastEyes(pen, line, s, 0, 0.42, mood, 0.12);
  pen.blob(near(pen.look, 356, 0.56), [[s - 0.11, 0.28], [s + 0.11, 0.28], [s, 0.4]], 0);
  beastMouth(pen, inkOn(pen.look, belly), s, 0.42, 0.22, mood);
  if (pen.pixel > 18) for (const side of [-1, 1]) for (const y of [0.34, 0.5]) pen.line(line, 0.035, [side * 0.62 + s * 0.6, y], [side * 1.26 + s * 0.3, y + (y - 0.44) * 0.8]);
}

/** Zebras, donkeys and horses with a long face */
function zebraHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood, striped = true) {
  const s = face * 0.3;
  const line = inkOn(pen.look, belly);
  for (const side of [-1, 1]) pen.limb(base, [[side * 0.5, -0.7], [side * 0.72, -1.14], [side * 0.74, -1.5]], [0.17, 0.2, 0.06]);
  pen.limb(mark, [[0, -0.6], [0, -1.24]], [0.24, 0.17]);
  const long: readonly Dot[] = [[0, -0.98], [0.66, -0.72], [0.74, -0.06], [0.52 + s, 0.62], [0.5 + s, 1.08], [s, 1.26], [-0.5 + s, 1.08], [-0.52 + s, 0.62], [-0.74, -0.06], [-0.66, -0.72]];
  pen.blob(base, long);
  pen.clip((c) => traceSmooth(c, long), () => {
    if (striped) {
      for (const side of [-1, 1]) for (const y of [-0.62, -0.28, 0.24, 0.5]) pen.facet(mark, [side * 0.9, y - 0.14], [side * 0.16 + s * 0.5, y + 0.06], [side * 0.9, y + 0.06]);
      pen.facet(mark, [-0.12, -1.1], [s * 0.3, -0.36], [0.12, -1.1]);
    }
    pen.disc(belly, s, 1.0, 0.62, 0.44);
  });
  beastEyes(pen, inkOn(pen.look, base), s * 0.7, -0.12, 0.42, mood, 0.12);
  for (const side of [-1, 1]) pen.disc(line, s + side * 0.2, 0.78, 0.07, 0.05);
  beastMouth(pen, line, s, 0.94, 0.26, mood);
}

// ── Plaits. They run along x, and each has its own bulbs. ─────────

interface Goods {
  look: Look;
  straw: string;
  leaf: string;
  white: string;
  violet: string;
  golden: string;
  red: string;
  wood: string;
  cloths: readonly string[];
}

/** One bulb of radius one with its tip at the top */
function bulb(pen: Pen, goods: Goods, kind: number) {
  const { look, white, violet, golden, red } = goods;
  if (kind === 2 || kind === 5) {
    // An onion
    const skin = kind === 2 ? golden : red;
    const dark = deep(look, skin, 0.26);
    pen.form(skin, (c) => {
      c.moveTo(0, -1.3);
      c.bezierCurveTo(0.14, -0.8, 1.04, -0.72, 1.04, 0.1);
      c.bezierCurveTo(1.04, 0.72, 0.5, 0.96, 0, 0.98);
      c.bezierCurveTo(-0.5, 0.96, -1.04, 0.72, -1.04, 0.1);
      c.bezierCurveTo(-1.04, -0.72, -0.14, -0.8, 0, -1.3);
    });
    if (pen.pixel > 9) for (const x of [-0.6, 0, 0.6]) pen.curve(dark, 0.07, [[x * 0.1, -0.92], [x * 1.1, -0.1], [x * 0.4, 0.86]]);
    pen.disc(light(look, skin, 0.7), -0.5, -0.24, 0.13, 0.26, 0.4);
    return;
  }
  const skin = kind === 1 ? violet : kind === 3 ? lerpColor(white, golden, 0.3) : white;
  const streak = kind === 1 ? lerpColor(violet, white, 0.62) : kind === 3 ? golden : violet;
  pen.form(skin, (c) => {
    c.moveTo(-0.16, -1.36);
    c.quadraticCurveTo(-0.14, -0.72, -0.66, -0.5);
    c.bezierCurveTo(-1.28, -0.14, -1.06, 0.82, -0.3, 0.82);
    c.quadraticCurveTo(0, 1.02, 0.3, 0.82);
    c.bezierCurveTo(1.06, 0.82, 1.28, -0.14, 0.66, -0.5);
    c.quadraticCurveTo(0.14, -0.72, 0.16, -1.36);
    c.closePath();
  });
  if (pen.pixel > 9) for (const x of [-0.62, -0.2, 0.2, 0.62]) pen.curve(streak, 0.09, [[x * 0.3, -0.66], [x * 1.12, -0.04], [x * 0.7, 0.62]]);
  pen.disc(deep(look, skin, 0.4), 0, 0.86, 0.17, 0.08);
}

interface PlaitForm {
  strands: readonly string[];
  bulbs: number | null;
  /** Bulbs on both sides, or ribbons between */
  ribbon?: string;
}

const plaitForms = (goods: Goods): PlaitForm[] => [
  { strands: [goods.straw, lerpColor(goods.straw, goods.leaf, 0.25)], bulbs: 0 },
  { strands: [goods.straw, lerpColor(goods.straw, goods.look.ink, 0.16)], bulbs: 1 },
  { strands: [lerpColor(goods.straw, goods.golden, 0.35), goods.straw], bulbs: 2 },
  { strands: [goods.cloths[0], goods.white, goods.cloths[1]], bulbs: null, ribbon: goods.golden },
  { strands: [goods.leaf, lerpColor(goods.leaf, goods.straw, 0.45)], bulbs: 3 },
  { strands: [goods.straw, goods.cloths[2]], bulbs: 5 },
];

/** A thick plait from one end to the other; every strand goes over the last one */
function plait(pen: Pen, goods: Goods, form: PlaitForm, x0: number, x1: number, w: number, from: number, bend: (x: number) => number) {
  const { look } = goods;
  const step = w * 0.42;
  const i0 = Math.floor((x0 - from) / step) - 2;
  const i1 = Math.ceil((x1 - from) / step) + 2;
  const turnAt = (x: number) => Math.atan2(bend(x + 0.05) - bend(x - 0.05), 0.1);
  if (form.bulbs !== null) for (let i = i0; i <= i1; i++) if (wrapIndex(i, 2) === 0) {
    // One bulb up, one down, and always a little askew
    const side = wrapIndex(i, 4) ? 1 : -1;
    const x = from + i * step;
    pen.at(x, bend(x), 1, (p) => p.at(0.05 * w, side * w * 0.66, w * 0.42, (q) => bulb(q, goods, form.bulbs ?? 0), side > 0 ? -0.24 : Math.PI + 0.24), turnAt(x));
  }
  for (let i = i0; i <= i1; i++) {
    const side = wrapIndex(i, 2) ? 1 : -1;
    const x = from + i * step;
    const color = ring(form.strands, i);
    pen.at(x, bend(x), 1, (p) => {
      const lobe: readonly Dot[] = [[-w * 0.5, -side * w * 0.42], [-w * 0.1, -side * w * 0.46], [w * 0.44, side * w * 0.04], [w * 0.5, side * w * 0.36], [w * 0.1, side * w * 0.3], [-w * 0.36, -side * w * 0.08]];
      p.blob(color, lobe);
      if (p.pixel * w > 14) p.curve(deep(look, color, 0.24), w * 0.03, [[-w * 0.36, -side * w * 0.3], [0, -side * w * 0.14], [w * 0.38, side * w * 0.22]]);
    }, turnAt(x));
  }
  if (form.ribbon) for (let i = i0; i <= i1; i++) if (wrapIndex(i, 5) === 0) {
    const x = from + i * step;
    pen.at(x, bend(x), w, (p) => {
      for (const s of [-1, 1]) p.poly(form.ribbon ?? goods.white, [[0, 0], [s * 0.42, -0.34], [s * 0.42, 0.34]]);
      p.ball(form.ribbon ?? goods.white, 0, 0, 0.13);
    }, turnAt(x));
  }
}

/** A small plait along any line: hair, a tail, or work in progress */
function tress(pen: Pen, color: string, points: readonly Dot[], w: number, bow?: string) {
  const { look } = pen;
  const spots = sampleLimb(points, [0], 24);
  const step = w * 0.8;
  let walked = 0;
  let count = 0;
  for (let i = 1; i < spots.length; i++) {
    const [ax, ay] = spots[i - 1];
    const [x, y] = spots[i];
    walked += Math.hypot(x - ax, y - ay);
    if (walked < step * count) continue;
    const side = count++ % 2 ? 1 : -1;
    pen.at(x, y, w, (p) => p.blob(side > 0 ? color : light(look, color, 0.13), [[-0.7, -side * 0.42], [0, -side * 0.46], [0.7, side * 0.1], [0.62, side * 0.5], [0, side * 0.34]]), Math.atan2(y - ay, x - ax));
  }
  const [ex, ey] = spots[spots.length - 1];
  if (bow) pen.at(ex, ey, w * 1.3, (p) => {
    for (const s of [-1, 1]) p.poly(bow, [[0, 0], [s * 0.7, -0.5], [s * 0.7, 0.5]]);
  });
}

function crate(pen: Pen, goods: Goods, x: number, w: number, kind: number) {
  const { look, wood } = goods;
  for (const [i, row] of [[0, -0.34], [1, -0.26]]) for (let k = 0; k < 4 - i; k++) pen.at(x + (k - (3 - i) / 2) * w * 0.25, row - (i ? 0 : 0.03), w * 0.15, (p) => bulb(p, goods, kind), (k - 1.4) * 0.3);
  pen.box(wood, x - w / 2, -0.26, w, 0.26, 0.015);
  for (const y of [-0.175, -0.09]) pen.line(deep(look, wood, 0.4), 0.016, [x - w / 2, y], [x + w / 2, y]);
  for (const side of [-1, 1]) pen.box(light(look, wood, 0.18), x + side * w * 0.42 - 0.025, -0.27, 0.05, 0.27, 0.01);
}

// ── The ladies. A cell is about 1.3 wide and high, the ground is y = 0. ─────────

interface Booth {
  pen: Pen;
  goods: Goods;
  look: Look;
  serial: number;
  lady: (k: number, change?: Partial<Wear>) => Wear;
}

/** Two long plaits over the shoulders and an apron */
function lady(booth: Booth, x: number, wear: Wear, pose: Pose, extra: Extras = {}, size = 1.12, flip = false) {
  const { pen, goods } = booth;
  pen.disc(withAlpha(goods.look.ink, 0.24), x, 0.005, 0.22 * size, 0.04);
  pen.at(x, 0, size, (p) => drawPerson(p, wear, pose, {
    ...extra,
    torso: (q) => {
      q.form(goods.white, (c) => {
        c.moveTo(-0.055, 0.08);
        c.lineTo(0.055, 0.08);
        c.quadraticCurveTo(0.07, 0.24, 0.12, 0.54);
        c.quadraticCurveTo(0, 0.58, -0.12, 0.54);
        c.quadraticCurveTo(-0.07, 0.24, -0.055, 0.08);
      });
      extra.torso?.(q);
      if (wear.hat === 'scarf') for (const side of [-1, 1]) tress(q, wear.hair, [[side * 0.085, -0.05], [side * 0.115, 0.08], [side * 0.095, 0.26]], 0.05, wear.cap);
    },
  }), 0, flip);
}

const stand = (hands: readonly [Dot, Dot], face: number, more: Partial<Pose> = {}): Pose => posed({ hands, face, ...more });

const BOOTHS: readonly ((booth: Booth) => void)[] = [
  // Plaits, and watches something else
  (booth) => {
    const { pen, goods, serial } = booth;
    crate(pen, goods, 0.4, 0.5, serial % 2 ? 0 : 1);
    lady(booth, -0.2, booth.lady(0), stand([[-0.07, -0.6], [0.09, -0.62]], 0.5), {
      lap: (p) => tress(p, goods.straw, [[0.01, -0.62], [0.03, -0.4], [0.0, -0.12]], 0.09),
    });
    pen.at(-0.2, 0, 1.12, (p) => {
      for (const [x, y, k] of [[-0.05, -0.36, 0], [0.09, -0.27, 0], [-0.05, -0.16, 0]]) p.at(x, y, 0.062, (q) => bulb(q, goods, k), x < 0 ? 0.7 : -0.7);
    });
  },
  // They plait each other, and it has become one plait
  (booth) => {
    const { pen, goods } = booth;
    const [a, b] = [booth.lady(1, { hat: 'none', style: 0 }), booth.lady(2, { hat: 'none', style: 7 })];
    lady(booth, -0.38, a, stand([[0.04, -0.62], [0.2, -0.56]], 0.8, { arms: [1, -1] }), { mood: 'laugh' }, 1.1);
    lady(booth, 0.38, b, stand([[-0.2, -0.56], [-0.04, -0.62]], -0.8, { arms: [1, -1] }), { mood: 'smile' }, 1.06);
    tress(pen, a.hair, [[-0.42, -0.86], [-0.3, -0.6], [-0.1, -0.52], [0.02, -0.55]], 0.085);
    tress(pen, b.hair, [[0.44, -0.84], [0.3, -0.58], [0.12, -0.5], [0.0, -0.55]], 0.085);
    pen.at(0, -0.54, 0.11, (p) => {
      for (const s of [-1, 1]) p.poly(goods.cloths[0], [[0, 0], [s * 0.9, -0.6], [s * 0.9, 0.6]]);
      p.ball(goods.cloths[0], 0, 0, 0.26);
    });
  },
  // The donkey sleeps through it
  (booth) => {
    const { pen, goods, look } = booth;
    const coat = lerpColor(lerpColor(look.ink, look.pale, 0.55), near(look, 25, 0.5), 0.3);
    const dark = deep(look, coat, 0.45);
    lady(booth, 0.24, booth.lady(3), stand([[-0.16, -0.52], [0.0, -0.5]], -0.6), { mood: 'closed' }, 1.12);
    pen.blob(coat, [[-0.3, -0.36], [0.1, -0.4], [0.46, -0.32], [0.58, -0.12], [0.5, 0], [-0.3, 0]]);
    pen.limb(coat, [[0.4, -0.06], [0.2, -0.03], [0.06, -0.03]], [0.06, 0.045, 0.04]);
    pen.ball(dark, 0.03, -0.03, 0.045, 0.04);
    tress(pen, dark, [[0.54, -0.22], [0.66, -0.12], [0.6, 0.02]], 0.07, goods.cloths[1]);
    pen.at(-0.38, -0.32, 0.2, (p) => zebraHead(p, { base: coat, mark: dark, belly: lerpColor(coat, look.pale, 0.6) }, 0.2, 'closed', false), -0.14);
    tress(pen, dark, [[-0.3, -0.56], [-0.1, -0.52], [0.06, -0.56]], 0.08, goods.cloths[2]);
    tress(pen, dark, [[-0.46, -0.54], [-0.62, -0.44], [-0.6, -0.26]], 0.07, goods.cloths[0]);
  },
  // One plait has become a ladder and somebody has eloped
  (booth) => {
    const { pen, goods } = booth;
    for (const x of [-0.17, 0.17]) tress(pen, goods.straw, [[x, -1.5], [x + 0.02, -0.7], [x, -0.02]], 0.085);
    for (let i = 0; i < 6; i++) tress(pen, goods.leaf, [[-0.17, -0.14 - i * 0.22], [0.17, -0.14 - i * 0.22]], 0.06);
    const runaway = booth.lady(4, { cut: 'skirt', hat: 'scarf' });
    pen.at(0, -0.34, 1.02, (p) => drawPerson(p, runaway, { hip: [-0.02, -0.38], neck: [0.0, -0.7], hands: [[-0.17, -0.92], [0.28, -0.52]], feet: [[-0.08, -0.02], [0.1, -0.16]], face: 0.6, arms: [1, -1], legs: [-1, -1] }, {
      mood: 'laugh',
      held: [null, (h) => {
        h.box(goods.cloths[1], -0.13, 0.04, 0.26, 0.19, 0.02);
        h.arc(goods.look.ink, 0.02, 0, 0.04, 0.05, Math.PI, TAU);
        for (const x of [-0.06, 0.06]) h.line(goods.golden, 0.02, [x, 0.05], [x, 0.22]);
      }],
    }));
    crate(pen, goods, -0.44, 0.34, 2);
    // The one who stays behind waves with her head cloth
    lady(booth, 0.47, booth.lady(5), stand([[-0.12, -0.44], [0.12, -0.96]], -0.6, { arms: [1, 1] }), { mood: 'open', held: [null, (h) => h.blob(goods.white, [[0, 0], [0.12, -0.08], [0.17, 0.04], [0.08, 0.12]])] }, 0.98);
  },
  // A vampire asks for a small one, a very small one
  (booth) => {
    const { pen, goods, look, serial } = booth;
    const count = booth.lady(6, { cut: 'trousers', hat: 'none', style: 7, beard: 0, child: false });
    const grey = lerpColor(look.pale, near(look, 210, 0.6), 0.22);
    const dark = lerpColor(look.ink, near(look, 270, 0.2), 0.35);
    const cape = near(look, 350, 0.42);
    const him: Wear = { ...count, skin: grey, hair: look.ink, top: dark, low: dark, trim: goods.white, cloth: 3, sleeve: 1, wide: 0.95, shoe: look.ink, specs: false };
    pen.at(-0.36, 0, 1.24, (p) => {
      p.form(dark, (c) => {
        c.moveTo(-0.09, -0.8);
        c.quadraticCurveTo(-0.24, -0.4, -0.27, -0.03);
        c.quadraticCurveTo(0, 0.04, 0.24, -0.03);
        c.quadraticCurveTo(0.2, -0.4, 0.09, -0.8);
        c.closePath();
      });
      for (const s of [-1, 1]) p.poly(cape, [[s * 0.03, -0.74], [s * 0.18, -0.9], [s * 0.13, -0.68]]);
      drawPerson(p, him, { hip: [0, -0.47], neck: [0, -0.79], hands: [[0.03, -0.72], [0.2, -0.58]], feet: [[-0.06, 0], [0.06, 0]], face: 0.4, arms: [1, -1], legs: [0, 0] }, {
        mood: 'sour',
        hat: (h) => {
          h.facet(look.ink, [-0.4, -0.84], [0.16, -0.2], [0.6, -0.84]);
          for (const x of [0.0, 0.26]) h.facet(goods.white, [x - 0.07, 0.62], [x, 0.84], [x + 0.07, 0.62]);
        },
        held: [(h) => h.blob(goods.white, [[-0.05, -0.05], [0.06, -0.07], [0.07, 0.08], [-0.03, 0.1]]), null],
      });
    });
    lady(booth, 0.36, booth.lady(7), stand([[-0.27, -0.62], [0.13, -0.5]], -0.7, { arms: [1, 1] }), {
      mood: 'laugh',
      held: [(h) => {
        h.line(goods.straw, 0.02, [0, 0], [0, 0.1]);
        h.at(0, 0.13, 0.042, (q) => bulb(q, goods, 0));
      }, null],
    });
    if (serial % 2) crate(pen, goods, 0.02, 0.3, 1);
  },
  // Onions: nobody plaits them without a tear
  (booth) => {
    const { pen, goods, look } = booth;
    lady(booth, 0, booth.lady(8), stand([[-0.2, -0.46], [0.2, -0.46]], 0), {
      mood: 'open',
      hat: (h) => {
        const tear = lerpColor(near(look, 205, 0.72), look.pale, 0.2);
        for (const s of [-1, 1]) for (const [x, y] of [[0.42, 0.34], [0.62, 0.72], [1.1, 0.5]]) h.ball(tear, s * x, y, 0.1, 0.15, 0, 0.04);
      },
    });
    crate(pen, goods, -0.4, 0.42, 2);
    crate(pen, goods, 0.42, 0.42, 5);
    pen.at(0, 0, 1, (p) => {
      for (const [x, y, k] of [[-0.12, -0.5, 2], [0.0, -0.46, 5], [0.12, -0.5, 2], [-0.24, -0.53, 5], [0.24, -0.53, 2]]) p.at(x, y, 0.085, (q) => bulb(q, goods, k), x);
    });
  },
  // Her own hair went twice round the crate, a cat holds the end
  (booth) => {
    const { pen, goods, look } = booth;
    const wear = booth.lady(9, { hat: 'band' });
    crate(pen, goods, 0.36, 0.48, 3);
    tress(pen, wear.hair, [[-0.2, -1.12], [0.04, -0.86], [0.12, -0.5], [0.42, -0.42], [0.62, -0.2], [0.36, -0.08], [0.06, -0.14]], 0.105, goods.cloths[0]);
    lady(booth, -0.26, wear, stand([[-0.1, -0.62], [0.24, -0.62]], 0.4), { mood: 'closed' });
    const fur = near(look, 28, 0.56);
    pen.at(0.1, 0, 0.36, (p) => {
      p.limb(fur, [[0.26, -0.08], [0.5, -0.12], [0.52, -0.42]], [0.07, 0.06, 0.04]);
      p.blob(fur, [[0, -0.62], [0.26, -0.3], [0.28, 0], [-0.28, 0], [-0.26, -0.3]]);
      p.at(0, -0.72, 0.3, (q) => catHead(q, { base: fur, mark: deep(look, fur, 0.35), belly: look.pale }, 0.2, 'laugh'));
    });
  },
];

const CELL = 1.72;

// scheme-mode: semantic — bg tints the walls, foregrounds the dresses and ribbons, garlic stays pale, violet and golden
export const plaitedGarlicLadies: PatternGenerator = {
  name: 'plaited-garlic-ladies',
  displayName: 'Plaited Garlic Ladies',
  description:
    'The garlic ladies plait everything they can reach: garlic, onions, their own hair and a sleeping donkey. One plait has become a ladder and somebody has eloped, and a vampire asks for a small one.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plaitSize = getParam(options, paramDefs, 'plaitSize');
    const bulbKinds = getParam(options, paramDefs, 'bulbKinds');
    const plaiters = getParam(options, paramDefs, 'plaiters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.228, 60);
    const [slideX, slideY, first, stride, hue, firstForm] = rolls(forkRand(rand), 6);
    const wearAt = forkPlaces(rand);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const cloths = Array.from({ length: Math.max(3, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.6, 0.4, 0.75][i % 3] : [0.5, 0.6, 0.44][i % 3]));
    const goods: Goods = {
      look,
      straw: single ? by(0.7) : lerpColor(near(look, 44, 0.76), pale, 0.25),
      leaf: single ? by(0.5) : near(look, 110, 0.56),
      white: lerpColor(pale, '#ffffff', 0.4),
      violet: single ? by(0.45) : near(look, 300, 0.52),
      golden: single ? by(0.62) : near(look, 38, 0.66),
      red: single ? by(0.32) : near(look, 350, 0.44),
      wood: single ? by(0.36) : near(look, 26, 0.42),
      cloths,
    };
    const forms = plaitForms(goods);
    const formOf = (n: number) => forms[wrapIndex(n + Math.floor(firstForm * bulbKinds), bulbKinds)];
    const wide = 0.36 * plaitSize;
    const [offX, offY] = [(slideX - 0.5) * CELL, (slideY - 0.5) * CELL];
    const walls = single ? [by(night ? 0.18 : 0.84), by(night ? 0.26 : 0.74)] : [0, 1, 2, 3].map((i) => lerpColor(toned(look, ring(cloths, i), night ? 0.24 : 0.74), bg, 0.34));
    const hop = pick([2, 3, 4], stride);
    const rows = repeats(offY, CELL, halfY, CELL);
    const cols = repeats(offX, CELL, halfX, CELL);

    // Behind everything: boards and a beam over every row
    for (const row of rows) for (const col of cols) {
      const [x, y] = [offX + col * CELL, offY + row * CELL];
      const wall = ring(walls, col + row * 2);
      pen.flat(wall, x - 0.01, y - 0.01, CELL + 0.02, CELL + 0.02);
      for (let i = 1; i < 5; i++) pen.line(lerpColor(wall, ink, 0.14), 0.014, [x + (i * CELL) / 5, y], [x + (i * CELL) / 5, y + CELL]);
      pen.flat(lerpColor(wall, ink, 0.24), x, y + CELL - 0.34, CELL, 0.34);
    }
    for (const row of rows) {
      const y = offY + row * CELL;
      pen.box(goods.wood, -halfX - 0.2, y - 0.3, halfX * 2 + 0.4, 0.17);
      pen.line(light(look, goods.wood, 0.25), 0.02, [-halfX, y - 0.26], [halfX, y - 0.26]);
    }
    // The ladies stand in the openings
    for (const row of rows) for (const col of cols) {
      const [x, y] = [offX + (col + 0.5) * CELL, offY + (row + 1) * CELL - 0.24];
      if (Math.abs(x) > halfX + 0.8 || y < -halfY - 0.1 || y - 1.5 > halfY) continue;
      const serial = col + row * hop + Math.floor(first * BOOTHS.length);
      const [here, flip] = rolls(placeAt(row, col), 2);
      const wall = ring(walls, col + row * 2);
      pen.at(x, y, 1, (p) => {
        if (here > plaiters) {
          crate(p, goods, -0.28, 0.5, wrapIndex(serial, bulbKinds) === 3 ? 0 : wrapIndex(serial, 6));
          crate(p, goods, 0.3, 0.5, 1);
          p.at(0, -0.36, 1, (q) => crate(q, goods, 0, 0.5, 2));
          return;
        }
        ring(BOOTHS, serial)({
          pen: p,
          goods,
          look,
          serial: Math.abs(serial),
          lady: (k, change = {}) => {
            const wear = wearOf(look, wearAt(row, col, k), wall, { beard: 0, child: false, hat: 'scarf', cut: 'dress', style: 0, specs: false });
            const cap = distinct(wear.top, [ring(cloths, k + col), ring(cloths, k + col + 1), ...cloths, pale, ink], 70);
            return { ...wear, cap, cloth: [0, 2, 6, 1, 5][k % 5], ...change };
          },
        });
      }, 0, flip < 0.5);
    }

    // Plaits go down and across: over, under, over, under
    const swing = (n: number, t: number) => 0.045 * Math.sin((t / CELL) * TAU + n * 1.7);
    const down = (col: number, y0: number, y1: number) => {
      ctx.save();
      ctx.translate(offX + col * CELL, 0);
      ctx.rotate(Math.PI / 2);
      plait(pen, goods, formOf(col * 2 + 1), y0, y1, wide, offY, (y) => -swing(col, y));
      ctx.restore();
    };
    const across = (row: number, x0: number, x1: number) => {
      ctx.save();
      ctx.translate(0, offY + row * CELL);
      plait(pen, goods, formOf(row * 2 + (bulbKinds > 3 ? 2 : 0)), x0, x1, wide, offX, (x) => swing(row + 0.5, x));
      ctx.restore();
    };
    const reach = wide * 1.3;
    for (const col of cols) if (Math.abs(offX + col * CELL) < halfX + 0.6) down(col, -halfY - 0.2, halfY + 0.2);
    for (const row of rows) if (Math.abs(offY + row * CELL) < halfY + 0.6) across(row, -halfX - 0.2, halfX + 0.2);
    for (const row of rows) for (const col of cols) {
      const [x, y] = [offX + col * CELL, offY + row * CELL];
      if (wrapIndex(row + col, 2) || Math.abs(x) > halfX + 0.6 || Math.abs(y) > halfY + 0.6) continue;
      pen.clip((c) => c.rect(x - reach, y - reach, reach * 2, reach * 2), () => down(col, y - reach, y + reach));
    }
    ctx.restore();
  },
};
