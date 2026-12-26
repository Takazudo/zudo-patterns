import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'baySize', label: 'Bay Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wallColours', label: 'Wall Colours', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Tools ─────────

const roller = (paint: string, long = 0.3) => (h: Pen) => {
  h.line(near(h.look, 28, 0.5), 0.032, [0, 0.08], [0.01, -long]);
  h.line(h.look.ink, 0.02, [0.01, -long], [0.01, -long - 0.05], [0.12, -long - 0.05], [0.12, -long - 0.1]);
  h.box(paint, -0.04, -long - 0.2, 0.27, 0.11, 0.045);
};

const brush = (paint: string) => (h: Pen) => {
  h.line(near(h.look, 28, 0.5), 0.034, [0, 0.05], [0.03, -0.1]);
  h.box(h.look.pale, -0.03, -0.15, 0.13, 0.05, 0.01);
  h.poly(paint, [[-0.03, -0.15], [0.1, -0.15], [0.08, -0.26], [0, -0.24]]);
};

function bucket(pen: Pen, paint: string, x: number, y: number, s = 1) {
  pen.at(x, y, s, (p) => {
    p.arc(p.look.ink, 0.018, 0, -0.2, 0.11, Math.PI, TAU);
    p.poly(lerpColor(p.look.ink, p.look.pale, 0.72), [[-0.13, -0.21], [0.13, -0.21], [0.1, 0], [-0.1, 0]]);
    p.ball(paint, 0, -0.21, 0.13, 0.035);
    p.poly(paint, [[-0.09, -0.2], [0.01, -0.2], [-0.01, -0.09], [-0.05, -0.06], [-0.07, -0.12]], 0);
  });
}

interface Bay {
  pen: Pen;
  /** The new paint of this floor, the old wall, and what the neighbour uses */
  paint: string;
  wall: string;
  other: string;
  tone: (n: number) => string;
  wear: (n: number, change?: Partial<Wear>) => Wear;
  wood: string;
}

/** Overalls with a bib, and a hat folded from yesterday's news */
function painter({ pen, wear, paint }: Bay, n: number, pose: Pose, extra: Extras = {}, x = 0, y = 0, s = 1) {
  const own = wear(n, { cut: 'trousers', child: false });
  const paperHat = n % 2 === 0;
  pen.at(x, y, s, (p) => drawPerson(p, own, pose, {
    ...extra,
    hat: paperHat ? (h) => {
      h.poly(h.look.pale, [[-1.24, -0.46], [0, -1.5], [1.24, -0.46]]);
      h.box(h.look.pale, -1.24, -0.66, 2.48, 0.32, 0.04);
      for (const t of [-0.5, 0, 0.5]) h.line(lerpColor(h.look.pale, h.look.ink, 0.45), 0.06, [t - 0.16, -0.86], [t + 0.16, -0.86]);
    } : extra.hat,
    torso: (q) => {
      q.poly(own.low, [[-0.05, 0.1], [0.05, 0.1], [0.075, 0.36], [-0.075, 0.36]]);
      for (const side of [-1, 1]) q.line(own.low, 0.022, [side * 0.045, 0.12], [side * 0.05, 0.0]);
      for (const [a, b] of [[0.02, 0.2], [-0.03, 0.27], [0.04, 0.31]]) q.disc(paint, a, b, 0.014);
    },
  }));
}

const reach = (hands: readonly [Dot, Dot], more: Partial<Pose> = {}): Pose => posed({ face: 0.7, hands, arms: [1, 1], feet: [[-0.09, 0], [0.09, 0]], ...more });

// ── Bays: the planks are at y = 0, x runs from -0.55 to 0.55, the ceiling is at -1.2 ─────────

const SCENES: readonly ((bay: Bay) => void)[] = [
  // The long roller
  (bay) => {
    painter(bay, 0, reach([[0.12, -0.6], [0.25, -0.76]]), { mood: 'smile', held: [null, roller(bay.paint, 0.2)] }, -0.16);
    bucket(bay.pen, bay.paint, -0.42, 0);
  },
  // Somebody lives here now
  (bay) => {
    const { pen, wear, tone } = bay;
    const own = wear(1, { cut: 'trousers', child: false });
    for (const s of [-1, 1]) pen.line(pen.look.ink, 0.018, [s * 0.62, -0.98], [s * 0.42, -0.6]);
    // Asleep, with the hat over the paint on the nose
    pen.at(-0.29, -0.68, 0.115, (p) => drawHead(p, { ...own, hat: 'none', specs: false }, 0.3, false, 'closed'), -0.62);
    pen.limb(own.low, [[0.1, -0.6], [0.3, -0.72], [0.44, -0.62]], [0.06, 0.05, 0.04]);
    pen.ball(own.shoe, 0.47, -0.67, 0.036, 0.055);
    pen.form(tone(1), (c) => {
      c.moveTo(-0.46, -0.64);
      c.quadraticCurveTo(0, -0.16, 0.46, -0.64);
      c.quadraticCurveTo(0, -0.4, -0.46, -0.64);
    });
    pen.limb(own.top, [[-0.12, -0.5], [-0.06, -0.3], [-0.1, -0.2]], [0.04, 0.035, 0.03]);
    pen.ball(own.skin, -0.1, -0.17, 0.03);
    for (let i = 0; i < 3; i++) pen.arc(pen.look.pale, 0.02, -0.2 + i * 0.1, -0.88 - i * 0.07, 0.026 + i * 0.012, 0, TAU);
    bucket(pen, bay.paint, 0.26, 0, 0.9);
    pen.ball(pen.look.pale, -0.32, -0.05, 0.06, 0.05);
  },
  // Lunch goes up, and everybody below can smell it
  (bay) => {
    const { pen, wood } = bay;
    pen.line(near(pen.look, 42, 0.68), 0.024, [0.3, -1.22], [0.3, -0.5]);
    pen.arc(pen.look.ink, 0.022, 0.3, -0.42, 0.13, Math.PI, TAU);
    pen.limb(near(pen.look, 34, 0.62), [[0.24, -0.4], [0.36, -0.68]], [0.045, 0.04]);
    pen.ball(near(pen.look, 4, 0.52), 0.18, -0.42, 0.055);
    pen.poly(near(pen.look, 48, 0.76), [[0.32, -0.4], [0.44, -0.5], [0.46, -0.38]]);
    pen.poly(wood, [[0.1, -0.4], [0.5, -0.4], [0.45, -0.18], [0.15, -0.18]]);
    for (const y of [-0.34, -0.26]) pen.line(light(pen.look, wood, 0.4), 0.018, [0.13, y], [0.47, y]);
    painter(bay, 2, reach([[0.24, -0.96], [0.27, -0.74]]), { mood: 'open' }, -0.2);
  },
  // Too high for the ladder, so a bucket helps
  (bay) => {
    const { pen, wood, paint } = bay;
    for (const x of [-0.3, 0.02]) pen.line(wood, 0.04, [x, 0], [x + 0.1, -0.52]);
    for (let i = 1; i < 4; i++) pen.line(wood, 0.032, [-0.3 + i * 0.03, -i * 0.14], [0.02 + i * 0.03, -i * 0.14]);
    painter(bay, 3, reach([[-0.2, -0.56], [0.26, -0.88]], { feet: [[-0.07, 0], [0.07, 0]] }), { mood: 'smile', held: [(h) => bucket(h, paint, 0, 0.24, 0.8), brush(paint)] }, -0.04, -0.36, 0.76);
  },
  // This is not the colour that we said. It is. It is not
  (bay) => {
    const { pen, paint, other } = bay;
    painter(bay, 4, reach([[-0.12, -0.52], [0.18, -0.94]], { face: 0.6 }), { mood: 'sour', held: [null, brush(paint)] }, -0.32);
    pen.at(0.32, 0, 1, (p) => painter({ ...bay, pen: p, paint: other }, 5, reach([[-0.12, -0.52], [0.18, -0.72]], { face: 0.6 }), { mood: 'open', held: [null, brush(other)] }), 0, true);
  },
  // The pigeon signs the work
  (bay) => {
    const { pen, paint, tone } = bay;
    const coat = near(pen.look, 215, 0.56);
    // Its signature: feet, all along the wet part
    for (let i = 0; i < 5; i++) pen.at(-0.4 + i * 0.17, -0.86 - (i % 2) * 0.09, 1, (p) => {
      for (const t of [-0.6, 0, 0.6]) p.line(p.look.pale, 0.02, [0, 0.03], [Math.sin(t) * 0.07, 0.03 - Math.cos(t) * 0.07]);
    }, 1.3);
    pen.at(0.3, 0, 1.1, (p) => {
      for (const x of [-0.02, 0.06]) p.line(paint, 0.026, [x, -0.08], [x + 0.02, 0]);
      p.poly(deep(p.look, coat, 0.2), [[-0.14, -0.18], [-0.34, -0.06], [-0.1, -0.08]]);
      p.blob(coat, [[0.1, -0.3], [0.16, -0.16], [0.04, -0.06], [-0.18, -0.12], [-0.1, -0.24]]);
      p.limb(near(p.look, 150, 0.46), [[0.08, -0.26], [0.1, -0.38]], [0.075, 0.06]);
      p.ball(coat, 0.11, -0.43, 0.08);
      p.poly(near(p.look, 40, 0.68), [[0.17, -0.46], [0.27, -0.42], [0.17, -0.39]]);
      p.ball(near(p.look, 40, 0.8), 0.13, -0.44, 0.026);
      p.disc(p.look.ink, 0.133, -0.44, 0.013);
      p.box(tone(2), 0.0, -0.53, 0.18, 0.05, 0.02);
      p.disc(tone(2), 0.08, -0.55, 0.035);
    });
    painter(bay, 6, reach([[-0.13, -0.95], [0.13, -0.95]], { face: 0, arms: [1, -1] }), { mood: 'open' }, -0.28);
  },
  // A table, a lamp, a plant. The rent is good
  (bay) => {
    const { pen, tone, wood } = bay;
    const lamp = tone(2);
    pen.line(pen.look.ink, 0.018, [0.12, -1.22], [0.12, -0.98]);
    pen.poly(lamp, [[0.04, -1.0], [0.2, -1.0], [0.3, -0.84], [-0.06, -0.84]]);
    pen.box(wood, 0.0, -0.4, 0.5, 0.05, 0.02);
    for (const x of [0.06, 0.44]) pen.line(wood, 0.034, [x, -0.36], [x, 0]);
    pen.poly(tone(1), [[0.32, -0.52], [0.46, -0.52], [0.43, -0.4], [0.35, -0.4]]);
    for (const [x, y] of [[0.3, -0.66], [0.4, -0.72], [0.48, -0.64]]) pen.limb(near(pen.look, 120, 0.44), [[0.39, -0.51], [x, y]], [0.02, 0.035]);
    pen.box(pen.look.pale, 0.12, -0.48, 0.09, 0.09, 0.02);
    painter(bay, 7, { hip: [-0.02, -0.32], neck: [0, -0.63], hands: [[0.16, -0.5], [0.24, -0.52]], feet: [[0.14, 0], [0.19, 0]], face: 0.6, arms: [-1, -1], legs: [-1, -1] }, { mood: 'closed' }, -0.26);
    pen.box(tone(3), -0.42, -0.27, 0.32, 0.27, 0.03);
  },
  // Backwards, with great care, and into the bucket
  (bay) => {
    const { pen, paint } = bay;
    bucket(pen, paint, -0.24, 0, 1.24);
    painter(bay, 8, reach([[-0.28, -0.72], [0.25, -0.76]], { feet: [[-0.1, -0.12], [0.18, 0]], legs: [1, -1], neck: [-0.05, -0.79] }), { mood: 'open', held: [null, roller(paint, 0.12)] }, -0.14);
    for (const [x, y] of [[-0.46, -0.32], [-0.38, -0.42], [-0.04, -0.34], [-0.52, -0.18]]) pen.ball(paint, x, y, 0.032);
  },
];

const WIDE = 1.36;
const HIGH = 1.36;

// scheme-mode: semantic — bg tints the poles and the wood, foregrounds the paints of every bay
export const scaffoldPainterCrew: PatternGenerator = {
  name: 'scaffold-painter-crew',
  displayName: 'Scaffold Painter Crew',
  description:
    'The scaffold covers the whole street and the painters have moved in: one has a hammock, a lunch goes up by rope, each floor paints in another colour because nobody asked, and a pigeon signs the work.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const baySize = getParam(options, paramDefs, 'baySize');
    const wallColours = getParam(options, paramDefs, 'wallColours');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.236, 60) * baySize;
    const [slideX, slideY, first, stride, hue, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    // Eight paints, dark and pale by turns, so two neighbours never run together
    const paints = Array.from({ length: 8 }, (_, i) => {
      const color = ring(brights, i + Math.floor(hue * brights.length));
      if (single) return by([0.42, 0.8, 0.56, 0.9, 0.34, 0.7, 0.5, 0.84][i]);
      return toned(look, color, (night ? [0.36, 0.54, 0.42, 0.6, 0.32, 0.5, 0.4, 0.56] : [0.5, 0.74, 0.58, 0.8, 0.46, 0.68, 0.54, 0.76])[i]);
    }).slice(0, wallColours);
    const pole = single ? by(night ? 0.95 : 0.12) : lerpColor(near(look, 215, 0.3), ink, 0.4);
    const joint = single ? by(0.6) : near(look, 44, 0.7);
    const wood = single ? by(0.66) : near(look, 32, 0.6);
    const hop = pick([3, 5], stride);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const paintOf = (row: number, col: number) => ring(paints, row * 3 + Math.floor(col / 3) * 2 + Math.floor(order * 8));
    const oldOf = (row: number, col: number) => {
      const paint = paintOf(row, col);
      return distinct(paint, [ring(paints, row + Math.floor(col / 2) * 3 + 1), ring(paints, row + col + 3), lerpColor(paint, pale, 0.5), ink], 45);
    };
    pen.flat(pole, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const rows = repeats(offY, HIGH, halfY, HIGH);
    const cols = repeats(offX, WIDE, halfX, WIDE);

    for (const row of rows) for (const col of cols) {
      const [x, floor] = [offX + col * WIDE, offY + row * HIGH];
      const [, , , edge, windowRoll, drip] = rolls(placeAt(row, col), 6);
      const [paint, wall] = [paintOf(row, col), oldOf(row, col)];
      const top = floor - HIGH;
      pen.flat(wall, x - WIDE / 2 - 0.005, top, WIDE + 0.01, HIGH + 0.005);
      // A window that nobody has covered
      if (windowRoll < 0.6) {
        const wx = x + (windowRoll < 0.3 ? -0.3 : 0.3);
        pen.box(pale, wx - 0.24, top + 0.2, 0.48, 0.7, 0.02);
        pen.flat(lerpColor(near(look, 205, 0.5), ink, 0.25), wx - 0.19, top + 0.25, 0.38, 0.6);
        for (const [a, b, c, d] of [[-0.02, 0.25, 0.04, 0.6], [-0.19, 0.5, 0.38, 0.04]]) pen.flat(pale, wx + a, top + b, c, d);
      }
      // New paint in broad strokes with clear ends
      const cut = x - WIDE / 2 + WIDE * (0.34 + edge * 0.36);
      const from = drip < 0.5 ? x - WIDE / 2 - 0.005 : x + WIDE / 2 + 0.005;
      for (let i = 0; i < 5; i++) {
        const end = cut + (rolls(placeAt(row * 7 + i, col + 900), 1)[0] - 0.5) * 0.34;
        pen.form(paint, (c) => c.roundRect(Math.min(from, end), top + (i * HIGH) / 5, Math.abs(end - from), HIGH / 5 + 0.006, from < end ? [0, 0.05, 0.05, 0] : [0.05, 0, 0, 0.05]), 0);
      }
      for (const [k, long] of [[0.1, 0.16], [0.17, 0.1]]) {
        const px = Math.min(from, cut) + Math.abs(cut - from) * 0.4 + k * 2;
        pen.line(lerpColor(paint, wall, 0.5), 0.022, [px, top + 0.24], [px, top + 0.24 + long]);
      }
    }
    // Bars run crosswise behind the people
    for (const row of rows) for (const col of cols) {
      const [x, floor] = [offX + col * WIDE, offY + row * HIGH];
      const down = wrapIndex(col + row, 2) === 0;
      pen.line(pole, 0.042, [x - WIDE / 2, floor - (down ? HIGH : 0)], [x + WIDE / 2, floor - (down ? 0 : HIGH)]);
      pen.line(pole, 0.03, [x - WIDE / 2, floor - 0.5], [x + WIDE / 2, floor - 0.5]);
    }
    for (const row of rows) for (const col of cols) {
      const [x, floor] = [offX + col * WIDE, offY + row * HIGH];
      if (Math.abs(x) > halfX + 0.9) continue;
      const [here, flip, tint] = rolls(placeAt(row, col), 6);
      if (here >= crew) continue;
      const [paint, wall] = [paintOf(row, col), oldOf(row, col)];
      const own = Math.floor(tint * 8);
      const deepTones = brights.map((color, i) => toned(look, color, single ? [0.2, 0.96, 0.3][i % 3] : [0.4, 0.3, 0.48][i % 3]));
      const tone = (n: number) => distinct(paint, [ring(deepTones, own + n), ring(deepTones, own + n + 1), pale, ink], 85);
      const bay: Bay = {
        pen, paint, wall, tone, wood,
        other: ring(paints, row * 3 + Math.floor(col / 3) * 2 + Math.floor(order * 8) + 1),
        wear: (n, change = {}) => {
          const suit = wearOf(look, wearAt(row, col, n), paint, { ...change }, deepTones);
          return { ...suit, top: tone(n), low: lerpColor(pale, '#ffffff', 0.3), shoe: ink, hat: n % 3 === 1 ? 'cap' : 'none', cap: tone(n + 1), cloth: suit.cloth === 3 ? 1 : suit.cloth, trim: distinct(tone(n), [pale, ink], 80) };
        },
      };
      pen.at(x, floor - 0.045, 1.05, (p) => SCENES[wrapIndex(col + row * hop + Math.floor(first * SCENES.length), SCENES.length)]({ ...bay, pen: p }), 0, flip < 0.5);
    }
    // Planks and poles in front, joints of brass
    for (const row of rows) {
      const y = offY + row * HIGH;
      pen.box(wood, -halfX - 0.2, y - 0.045, halfX * 2 + 0.4, 0.1, 0);
      pen.line(lerpColor(wood, ink, 0.24), 0.014, [-halfX, y + 0.01], [halfX, y + 0.01]);
      for (const col of cols) pen.line(ink, 0.014, [offX + (col + 0.2) * WIDE, y - 0.04], [offX + (col + 0.2) * WIDE, y + 0.05]);
    }
    for (const col of cols) {
      const x = offX + (col + 0.5) * WIDE;
      pen.box(pole, x - 0.036, -halfY - 0.2, 0.072, halfY * 2 + 0.4, 0);
      pen.flat(lerpColor(pole, pale, 0.4), x - 0.02, -halfY - 0.2, 0.018, halfY * 2 + 0.4);
      for (const row of rows) for (const dy of [0.0, -0.5]) pen.box(joint, x - 0.06, offY + row * HIGH + dy - 0.035, 0.12, 0.075, 0.02);
    }
    ctx.restore();
  },
};
