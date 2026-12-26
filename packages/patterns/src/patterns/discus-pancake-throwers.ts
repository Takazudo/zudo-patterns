import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'discSize', label: 'Pancake Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'throwerSize', label: 'Thrower Size', min: 0.88, max: 1.15, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'columns', label: 'Columns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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

/** About one unit long, feet at y = 0, turned to the right. `run` stretches the legs. */
function drawDog(pen: Pen, fur: string, dark: string, collar: string, pose: 'sit' | 'walk' | 'run' = 'walk', mouth?: (pen: Pen) => void) {
  const { look } = pen;
  const far = deep(look, fur, 0.22);
  const step = pose === 'run' ? 0.26 : 0.08;
  if (pose === 'sit') {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    const lift = pose === 'run' ? -0.08 : 0;
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    pen.limb(far, [[-0.34, -0.36], [-0.34 - step, lift]], [0.08, 0.05]);
    pen.limb(far, [[0.24, -0.36], [0.28 + step, lift]], [0.08, 0.05]);
    const body: readonly Dot[] = [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]];
    pen.blob(fur, body);
    pen.clip((c) => traceSmooth(c, body), () => pen.disc(dark, -0.12, -0.56, 0.18, 0.14));
    pen.limb(fur, [[-0.32, -0.38], [-0.24 - step * 0.6, 0]], [0.085, 0.05]);
    pen.limb(fur, [[0.28, -0.38], [0.18 + step * 1.6, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = pose === 'sit' ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  const nose = inkOn(look, fur);
  pen.disc(nose, hx + 0.42, hy, 0.05, 0.04);
  pen.disc(nose, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(dark, [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
  if (mouth) pen.at(hx + 0.4, hy + 0.12, 1, mouth);
}

// ── The stadium. Everybody is about one unit tall and stands on y = 0. ─────────

interface Tones {
  dough: string;
  crust: string;
  butter: string;
  marble: string;
  line: string;
}

/** A pancake with a dark rim and bold spots; `flat` squeezes it as it flies */
function pancake(pen: Pen, { dough, crust, butter }: Tones, x: number, y: number, r: number, turn = 0, flat = 1) {
  pen.at(x, y, r, (p) => {
    p.ball(crust, 0, 0, 1, flat);
    p.disc(dough, 0, -0.05 * flat, 0.86, flat * 0.84);
    for (const [a, b, s] of [[-0.42, -0.3, 0.17], [0.3, -0.46, 0.13], [0.5, 0.16, 0.16], [-0.12, 0.46, 0.17], [-0.6, 0.24, 0.1], [0.04, -0.04, 0.12]]) p.disc(crust, a, b * flat, s, s * flat);
    if (flat > 0.7) p.at(0.16, -0.12, 1, (q) => q.box(butter, -0.17, -0.13, 0.34, 0.26, 0.05), 0.4);
  }, turn, false, 0.06);
}

/** One end holds the pancake, the body has just let go or is about to */
interface Throw {
  pose: Pose;
  /** The hand with the pancake, or none when it is in the air */
  hand?: 0 | 1;
  mood: Mood;
  /** Turn of the pancake in the hand */
  tilt?: number;
}

const THROWS: readonly Throw[] = [
  // Bent low, the arm swung far back: the classic one
  { pose: { hip: [-0.08, -0.44], neck: [0.1, -0.7], hands: [[-0.2, -0.86], [0.16, -0.36]], feet: [[-0.3, -0.02], [0.08, 0]], face: 0.9, nod: 0.2, arms: [1, -1], legs: [-1, -1] }, hand: 0, mood: 'calm' },
  // The arm is out and the back leg flies
  { pose: { hip: [0.02, -0.47], neck: [0.2, -0.76], hands: [[-0.06, -0.62], [0.52, -0.9]], feet: [[-0.42, -0.3], [0.08, 0]], face: 0.9, arms: [1, 1], legs: [1, -1] }, mood: 'open' },
  // Turning on one toe
  { pose: { hip: [0, -0.5], neck: [0, -0.82], hands: [[-0.34, -0.74], [0.34, -0.8]], feet: [[-0.02, 0], [0.18, -0.3]], face: 0.3, arms: [1, -1], legs: [0, -1] }, hand: 1, mood: 'closed' },
  // Over the head with both hands
  { pose: { hip: [-0.02, -0.48], neck: [-0.08, -0.79], hands: [[-0.18, -1.13], [0.06, -1.15]], feet: [[-0.2, 0], [0.16, 0]], face: 0.5, nod: -0.2, arms: [-1, 1], legs: [-1, -1] }, hand: 1, mood: 'blow' },
  // On one knee
  { pose: { hip: [-0.06, -0.3], neck: [0.0, -0.62], hands: [[-0.34, -0.66], [0.26, -0.58]], feet: [[-0.34, -0.01], [0.16, 0]], face: 0.9, arms: [1, -1], legs: [-1, -1] }, hand: 0, mood: 'calm', tilt: 1 },
  // A leap
  { pose: { hip: [0, -0.62], neck: [0.1, -0.92], hands: [[-0.22, -0.82], [0.38, -1.12]], feet: [[-0.38, -0.36], [0.34, -0.38]], face: 0.9, arms: [1, 1], legs: [1, -1], point: true }, mood: 'laugh' },
  // Leaning far back
  { pose: { hip: [0.06, -0.46], neck: [-0.14, -0.72], hands: [[-0.46, -0.72], [0.18, -0.82]], feet: [[-0.16, 0], [0.3, -0.08]], face: 0.7, nod: 0.2, arms: [1, -1], legs: [-1, -1] }, hand: 0, mood: 'open', tilt: 0.6 },
  // Through the legs
  { pose: { hip: [-0.04, -0.46], neck: [0.2, -0.62], hands: [[0.0, -0.32], [0.1, -0.34]], feet: [[-0.24, 0], [0.22, 0]], face: 0.9, nod: 0.5, arms: [1, 1], legs: [1, -1] }, hand: 1, mood: 'blow' },
  // It spins on a finger
  { pose: { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.13, -0.44], [0.22, -1.08]], feet: [[-0.07, 0], [0.07, 0]], face: 0, arms: [1, 1], legs: [0, 0] }, hand: 1, mood: 'smile', tilt: 1.4 },
  // The long step after the throw
  { pose: { hip: [0, -0.34], neck: [0.14, -0.63], hands: [[-0.2, -0.76], [0.46, -0.66]], feet: [[-0.4, -0.02], [0.3, 0]], face: 0.9, arms: [1, -1], legs: [-1, -1] }, mood: 'laugh' },
];

function laurel(pen: Pen, color: string) {
  for (const side of [-1, 1]) for (const k of [0, 1, 2, 3]) pen.disc(color, side * (0.24 + k * 0.24), -0.78 + k * k * 0.052, 0.2, 0.1, side * (0.5 + k * 0.26));
}

/** A key band between two lines, `long` units from x = 0 to the right */
function keyBand(pen: Pen, color: string, x0: number, x1: number, y: number, h: number, from: number) {
  const step = h * 1.5;
  for (let i = Math.floor((x0 - from) / step); from + i * step < x1; i++) {
    const x = from + i * step;
    pen.line(color, h * 0.13, [x, y + h], [x, y], [x + step * 0.78, y], [x + step * 0.78, y + h * 0.7], [x + step * 0.36, y + h * 0.7], [x + step * 0.36, y + h * 0.36]);
    pen.line(color, h * 0.13, [x, y + h], [x + step, y + h]);
  }
}

function column(pen: Pen, { marble }: Tones, high: number, order: number) {
  const { look } = pen;
  const shade = lerpColor(marble, look.ink, 0.16);
  const w = 0.17;
  const shaft = (c: Ctx) => {
    c.moveTo(-w, 0);
    c.quadraticCurveTo(-w * 1.04, -high * 0.5, -w * 0.82, -high);
    c.lineTo(w * 0.82, -high);
    c.quadraticCurveTo(w * 1.04, -high * 0.5, w, 0);
    c.closePath();
  };
  pen.form(marble, shaft);
  pen.clip(shaft, () => {
    for (let k = -2; k < 3; k++) pen.line(shade, 0.022, [k * w * 0.42, 0], [k * w * 0.35, -high]);
    pen.flat(withAlpha(look.ink, 0.12), w * 0.4, -high, w, high);
  });
  for (const [y, more, h] of [[0, 0.07, 0.08], [-0.07, 0.03, 0.06]]) pen.box(marble, -w - more, y - h, (w + more) * 2, h, 0.02);
  if (order) {
    pen.box(marble, -w * 1.2, -high - 0.07, w * 2.4, 0.12, 0.04);
    for (const side of [-1, 1]) {
      pen.ball(marble, side * w * 1.24, -high + 0.02, 0.085);
      pen.arc(shade, 0.022, side * w * 1.24, -high + 0.02, 0.045, 0, 5);
    }
  } else pen.poly(marble, [[-w * 0.84, -high], [-w * 1.4, -high - 0.1], [w * 1.4, -high - 0.1], [w * 0.84, -high]]);
  pen.box(marble, -w * 1.6, -high - 0.16, w * 3.2, 0.08, 0.015);
}

const HIGH = 2.5;
const WIDE = 1.14;
/** Which place shows a story: the judge, the statue, the dog on its step, the cook */
const PLACES = [0, 'judge', 1, 5, 'statue', 2, 3, 'dog', 9, 6, 'cook', 7, 4, 8] as const;

// scheme-mode: semantic — bg tints steps and marble, foregrounds the track and the tunics, pancakes stay golden
export const discusPancakeThrowers: PatternGenerator = {
  name: 'discus-pancake-throwers',
  displayName: 'Discus Pancake Throwers',
  description:
    'The discus is lost and the cook has helped out: pancakes fly over the stadium in long arcs, a judge measures and eats, a statue has caught one with the arm it has left, and a dog wins without having entered.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const discSize = getParam(options, paramDefs, 'discSize');
    const throwerSize = getParam(options, paramDefs, 'throwerSize');
    const columns = getParam(options, paramDefs, 'columns');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 60);
    const [slideX, slideY, first, stride, tone] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const clay = single ? by(night ? 0.3 : 0.56) : near(look, 14, night ? 0.36 : 0.5);
    const tones: Tones = {
      dough: single ? by(0.86) : near(look, 42, 0.8),
      crust: single ? by(0.4) : near(look, 26, 0.44),
      butter: single ? pale : lerpColor(near(look, 50, 0.92), pale, 0.4),
      marble: single ? by(0.94) : lerpColor(lerpColor(pale, '#ffffff', 0.3), near(look, 40, 0.8), 0.06),
      line: lerpColor(ink, clay, 0.15),
    };
    const stone = single ? by(night ? 0.52 : 0.8) : lerpColor(near(look, 40, 0.78), night ? near(look, 20, 0.5) : pale, 0.55);
    const riser = lerpColor(stone, ink, 0.2);
    const dark = single ? by(0.1) : lerpColor(ink, near(look, 225, 0.2), 0.4);
    const air = single ? by(night ? 0.16 : 0.68) : near(look, 210, night ? 0.22 : 0.6);
    const hop = pick([3, 5, 9, 11], stride);

    for (const row of repeats((slideY - 0.5) * HIGH, HIGH, halfY, HIGH)) {
      const floor = (slideY - 0.5) * HIGH + row * HIGH;
      if (floor - HIGH > halfY || floor + 0.5 < -halfY) continue;
      const shift = (slideX - 0.5) * WIDE + wrapIndex(row, 2) * 0.5 * WIDE;
      // Air, then two steps full of people, then the track
      pen.flat(air, -halfX, floor - HIGH + 0.2, halfX * 2, HIGH);
      pen.flat(lerpColor(air, stone, 0.6), -halfX, floor - 1.68, halfX * 2, 0.06);
      for (const tier of [0, 1]) {
        const top = floor - 1.1 + tier * 0.42;
        for (const col of repeats(shift + tier * 0.2, 0.4, halfX, 0.4)) {
          const x = shift + tier * 0.2 + col * 0.4;
          const at = crowdAt(row, tier, col);
          const [here, cheer, up, sway, gap] = rolls(at, 5);
          const own = wearOf(look, at, tier ? stone : air);
          const wear = { ...own, top: lerpColor(own.top, tier ? stone : air, 0.34), trim: lerpColor(own.trim, stone, 0.3) };
          if (here < 0.1) continue;
          pen.at(x + (gap - 0.5) * 0.08, top + 0.03, 1, (p) => {
            // Shoulders, one arm in the air
            if (up < 0.5) {
              const side = cheer < 0.5 ? -1 : 1;
              p.limb(wear.skin, [[side * 0.1, -0.14], [side * 0.2, -0.26], [side * 0.17, -0.42]], [0.034, 0.03, 0.026]);
              p.limb(wear.top, [[side * 0.09, -0.13], [side * 0.17, -0.22]], [0.045, 0.045]);
            }
            p.form(wear.top, (c) => {
              c.moveTo(-0.17, 0.02);
              c.quadraticCurveTo(-0.17, -0.2, 0, -0.2);
              c.quadraticCurveTo(0.17, -0.2, 0.17, 0.02);
              c.closePath();
            });
            p.line(wear.trim, 0.03, [-0.1, -0.16], [0.12, 0.0]);
            p.at(0, -0.31, 0.12, (h) => drawHead(h, { ...wear, specs: false, hat: 'none' }, (sway - 0.5) * 1.6, false, pick(['open', 'laugh', 'smile', 'open'] as const, cheer), up > 0.8 ? (q) => laurel(q, near(look, 130, 0.42)) : undefined));
          });
        }
        pen.box(stone, -halfX - 0.2, top, halfX * 2 + 0.4, 0.14, 0);
        pen.flat(riser, -halfX - 0.2, top + 0.14, halfX * 2 + 0.4, 0.3);
      }
      // They are far away
      pen.flat(withAlpha(stone, 0.34), -halfX, floor - 1.62, halfX * 2, 1.3);
      // The wall of the track with its key band
      pen.box(dark, -halfX - 0.2, floor - 0.34, halfX * 2 + 0.4, 0.3);
      keyBand(pen, single ? pale : near(look, 38, 0.78), -halfX - 0.2, halfX + 0.2, floor - 0.28, 0.17, shift);
      pen.flat(clay, -halfX - 0.2, floor - 0.06, halfX * 2 + 0.4, 0.62);
      for (const k of [0.13, 0.24]) pen.line(lerpColor(clay, pale, 0.45), 0.02, [-halfX, floor + k], [halfX, floor + k]);

      // Columns with a beam of their own stand between the steps and the track
      for (const col of repeats(shift, WIDE * 2, halfX, WIDE)) {
        const [chance, kind] = rolls(placeAt(row, col, 1), 2);
        if (chance > columns) continue;
        const x = shift + (col * 2 + 0.5) * WIDE;
        pen.at(x, floor - 0.06, 1, (p) => column(p, tones, kind < 0.3 ? 0.8 : 1.5, kind < 0.6 ? 1 : 0));
      }

      const later: (() => void)[] = [];
      for (const col of repeats(shift, WIDE, halfX, WIDE * 3)) {
        const x = shift + col * WIDE;
        const [bend, long, spot, mirrorRoll, reach] = rolls(placeAt(row, col), 5);
        const what = ring(PLACES, col + row * hop + Math.floor(first * PLACES.length));
        const wear = wearOf(look, wearAt(row, col), air, { child: false });
        const tunic = distinct(wear.skin, [toned(look, ring(brights, col + row * 2 + Math.floor(tone * 7)), 0.5), wear.top, pale, ink], 85);
        const athlete: Wear = { ...wear, top: tunic, trim: distinct(tunic, [pale, near(look, 44, 0.8), ink], 90), cut: 'dress', sleeve: 0, cloth: [0, 4, 0, 1][Math.floor(long * 4)], beard: reach < 0.24 ? 2 : 0, specs: false, hat: 'none', shoe: near(look, 26, 0.34) };
        const foot = floor + 0.08 + bend * 0.05;
        const flip = mirrorRoll < 0.35;
        const size = throwerSize * 1.2;
        const seen = Math.abs(x) < halfX + 1;
        const shade = lerpColor(clay, ink, 0.3);
        if (typeof what === 'number') {
          const { pose, hand, mood, tilt = 0 } = THROWS[what];
          if (seen) {
            pen.disc(shade, x, foot + 0.01, 0.34, 0.045);
            pen.at(x, foot, size, (p) => drawPerson(p, athlete, pose, {
              mood,
              hat: (h) => (reach < 0.5 ? laurel(h, near(look, 130, 0.42)) : drawHat(h, 'band', athlete.trim, pose.face, false)),
              held: hand === undefined ? undefined : hand ? [null, (h) => pancake(h, tones, 0.02, what === 8 ? -0.14 : what === 3 ? -0.08 : -0.02, 0.15 * discSize, tilt * 0.4, what === 8 ? 0.36 : 1)] : [(h) => pancake(h, tones, -0.02, -0.03, 0.15 * discSize, tilt, 1), null],
            }), 0, flip);
          }
          // Its flight: a long arc over the others, the pancake turns on the way
          const way = flip ? -1 : 1;
          const far = 1.7 + long * 1.3;
          const peak = 1.05 + reach * 0.5;
          const from: Dot = [x + way * 0.46, floor - 1.08];
          const at = (t: number): Dot => [from[0] + way * far * t, from[1] - peak * 0.62 * 4 * t * (1 - t)];
          const t = hand === undefined ? 0.4 + spot * 0.3 : 0.34 + spot * 0.5;
          later.push(() => {
            const steps = 11;
            for (let i = 0; i < steps; i++) if (i / steps < t - 0.08) pen.line(tones.butter, 0.022, at((i / steps)), at((i + 0.5) / steps));
            const [px, py] = at(t);
            pancake(pen, tones, px, py, 0.23 * discSize, way * (t - 0.5) * 1.2 + (spot - 0.5) * 0.5, 0.5 + long * 0.46);
          });
          continue;
        }
        if (!seen) continue;
        pen.disc(shade, x, foot + 0.01, 0.36, 0.05);
        pen.at(x, foot, 1.16, (p) => {
          if (what === 'judge') {
            // Measures with one hand and eats with the other
            const robe: Wear = { ...wear, top: tones.marble, trim: near(look, 350, 0.4), cut: 'coat', cloth: 0, sleeve: 0.5, beard: 2, style: 6, hair: lerpColor(ink, pale, 0.76), hat: 'none' };
            p.line(near(look, 46, 0.78), 0.045, [0.2, -0.42], [0.36, -0.02], [0.62, -0.02]);
            for (let i = 0; i < 4; i++) p.line(ink, 0.012, [0.4 + i * 0.06, -0.04], [0.4 + i * 0.06, 0]);
            drawPerson(p, robe, { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.2, -0.72], [0.2, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: -0.4, arms: [1, -1], legs: [0, 0] }, {
              mood: 'closed',
              torso: (q) => q.limb(near(look, 350, 0.42), [[-0.07, 0.02], [0.02, 0.18], [0.09, 0.4]], [0.028, 0.03, 0.03]),
              held: [(h) => {
                pancake(h, tones, -0.03, -0.05, 0.14 * discSize);
                for (const [a, b] of [[0.08, -0.14], [0.03, -0.19]]) h.disc(tones.marble, a, b, 0.045);
              }, (h) => h.ball(near(look, 4, 0.46), 0, 0, 0.055)],
            });
          } else if (what === 'statue') {
            // One arm is long gone, the other one was just right
            const grey = lerpColor(tones.marble, ink, 0.06);
            const carved: Wear = { ...wear, skin: grey, hair: lerpColor(grey, ink, 0.12), top: lerpColor(grey, pale, 0.5), low: grey, trim: lerpColor(grey, ink, 0.24), shoe: grey, cut: 'dress', sleeve: 0, cloth: 1, beard: 2, style: 4, specs: false, hat: 'none' };
            p.box(dark, -0.3, -0.32, 0.6, 0.34, 0.02);
            p.box(tones.marble, -0.35, -0.38, 0.7, 0.09, 0.02);
            keyBand(p, near(look, 38, 0.78), -0.2, 0.14, -0.22, 0.13, -0.22);
            p.at(0, -0.36, 1.06, (q) => {
              drawPerson(q, carved, { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.08, -0.73], [0.24, -1.04]], feet: [[-0.06, 0], [0.07, 0]], face: 0.4, arms: [1, 1], legs: [0, 0] }, { mood: 'calm', held: [null, (h) => pancake(h, tones, 0.02, -0.09, 0.2 * discSize, -0.2, 0.8)] });
              // The break at the shoulder
              q.disc(lerpColor(grey, ink, 0.34), -0.1, -0.69, 0.035, 0.045);
              q.line(lerpColor(grey, ink, 0.4), 0.012, [0.02, -0.7], [-0.02, -0.6], [0.03, -0.54]);
            });
          } else if (what === 'dog') {
            // Nobody saw it enter
            p.box(tones.marble, -0.44, -0.2, 0.3, 0.22, 0.01);
            p.box(tones.marble, 0.14, -0.14, 0.3, 0.16, 0.01);
            p.box(tones.marble, -0.22, -0.34, 0.44, 0.36, 0.01);
            p.poly(near(look, 46, 0.7), [[0, -0.27], [0.035, -0.17], [0, -0.06], [-0.035, -0.17]]);
            const fur = distinct(air, [pale, near(look, 26, 0.36)], 90);
            p.at(-0.02, -0.34, 0.76, (q) => {
              drawDog(q, fur, near(look, 24, 0.32), near(look, 4, 0.5), 'sit', (m) => pancake(m, tones, 0.08, 0.08, 0.26 * discSize, 0.3, 0.7));
              q.at(0.12, -1.06, 0.26, (h) => laurel(h, near(look, 130, 0.42)));
            });
          } else {
            // The cook has plenty more
            const cook: Wear = { ...wear, top: tones.marble, trim: near(look, 4, 0.5), cut: 'dress', sleeve: 0.45, cloth: 0, wide: 1.3, hat: 'chef', cap: tones.marble };
            p.box(clay, 0.1, -0.36, 0.44, 0.38, 0.02);
            p.box(dark, 0.18, -0.24, 0.28, 0.24, [0.12, 0.12, 0, 0]);
            for (const [fx, fh] of [[0.26, 0.12], [0.34, 0.17], [0.4, 0.1]]) p.poly(near(look, 40, 0.74), [[fx - 0.05, 0], [fx, -fh], [fx + 0.05, 0]], 0);
            for (let i = 0; i < 5; i++) pancake(p, tones, 0.42 + (i % 2) * 0.02, -0.38 - i * 0.045, 0.13, 0, 0.36);
            drawPerson(p, cook, { hip: [-0.18, -0.47], neck: [-0.18, -0.78], hands: [[-0.32, -0.5], [0.08, -0.62]], feet: [[-0.25, 0], [-0.11, 0]], face: 0.6, arms: [1, -1], legs: [0, 0] }, {
              mood: 'laugh',
              held: [null, (h) => {
                h.line(dark, 0.035, [0, 0], [0.12, -0.02]);
                h.form(dark, (c) => c.ellipse(0.24, -0.03, 0.14, 0.045, 0, 0, TAU));
              }],
            });
            pancake(p, tones, 0.3, -1.04, 0.16 * discSize, 0.5, 0.6);
            for (const k of [-0.08, 0.06]) p.line(tones.butter, 0.016, [0.3 + k, -0.86], [0.3 + k, -0.74]);
          }
        }, 0, what === 'cook' && flip);
      }
      for (const draw of later) draw();
    }
    ctx.restore();
  },
};
