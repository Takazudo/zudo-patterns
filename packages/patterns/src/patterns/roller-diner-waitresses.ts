import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'counterRows', label: 'Counter Rows', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'orderSize', label: 'Order Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'skaters', label: 'Skaters', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

const starPath = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
  c.closePath();
};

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

/** Dogs: 0 hanging ears, 1 standing ears, 2 a poodle */
function dogHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood, kind = 0) {
  const s = face * 0.34;
  const line = inkOn(pen.look, belly);
  if (kind === 1) for (const side of [-1, 1]) pen.poly(mark, [[side * 0.92, -0.2], [side * 0.86, -1.3], [side * 0.22, -0.8]]);
  if (kind === 2) for (const side of [-1, 1]) for (const [x, y, r] of [[1.02, -0.1, 0.36], [1.12, 0.4, 0.4]]) pen.ball(base, side * x, y, r);
  pen.blob(base, [[0, -0.92], [0.72, -0.7], [0.96, 0.02], [0.72, 0.7], [0, 0.94], [-0.72, 0.7], [-0.96, 0.02], [-0.72, -0.7]]);
  if (kind === 2) for (const [x, y, r] of [[-0.46, -0.92, 0.38], [0.46, -0.92, 0.38], [0, -1.2, 0.48]]) pen.ball(base, x, y, r);
  if (kind === 0) {
    pen.disc(mark, s + 0.4, -0.12, 0.32, 0.38);
    for (const side of [-1, 1]) pen.limb(mark, [[side * 0.66, -0.7], [side * 1.12, -0.26], [side * 1.1, 0.42]], [0.14, 0.26, 0.2]);
  }
  pen.disc(belly, s, 0.48, 0.46, 0.38);
  beastEyes(pen, distinct(mark, [line, pen.look.pale], 60), s, -0.08, 0.38, mood, 0.11);
  pen.disc(line, s * 1.1, 0.26, 0.19, 0.14);
  beastMouth(pen, line, s, 0.44, 0.24, mood);
}

/** Bears and other round ones; a mask makes a meerkat or a badger of it */
function bearHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood, mask = false) {
  const s = face * 0.32;
  for (const side of [-1, 1]) {
    pen.ball(mask ? mark : base, side * 0.76, -0.66, mask ? 0.24 : 0.36);
    if (!mask) pen.disc(mark, side * 0.76, -0.66, 0.2);
  }
  pen.blob(base, [[0, -0.96], [0.74, -0.7], [1, 0.06], [0.74, 0.72], [0, 0.96], [-0.74, 0.72], [-1, 0.06], [-0.74, -0.7]]);
  if (mask) for (const side of [-1, 1]) pen.disc(lerpColor(mark, base, 0.5), s + side * 0.42, -0.06, 0.28, 0.22, side * 0.4);
  pen.disc(belly, s, 0.42, 0.44, 0.38);
  beastEyes(pen, mask ? pen.look.ink : inkOn(pen.look, base), s, -0.08, 0.4, mood, 0.11);
  const line = inkOn(pen.look, belly);
  pen.disc(line, s * 1.1, 0.22, 0.18, 0.13);
  beastMouth(pen, line, s, 0.4, 0.23, mood);
}

// ── The kitchen. Everything stands on (0, 0). ─────────

interface Diner {
  look: Look;
  cream: string;
  metal: string;
  bun: string;
  colors: readonly string[];
  /** Size of everything that is ordered */
  order: number;
}

/** A tall glass with cream, a cherry and a straw */
function shake(pen: Pen, { look, cream, metal }: Diner, flavour: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.line(near(look, 4, 0.52), 0.05, [0.04, -0.7], [0.15, -1.0], [0.26, -1.02]);
    p.poly(lerpColor(flavour, cream, 0.22), [[-0.2, -0.66], [0.2, -0.66], [0.12, -0.1], [-0.12, -0.1]]);
    p.facet(lerpColor(flavour, cream, 0.68), [-0.14, -0.62], [-0.07, -0.62], [-0.05, -0.14], [-0.09, -0.14]);
    p.box(metal, -0.04, -0.12, 0.08, 0.1);
    p.box(metal, -0.14, -0.045, 0.28, 0.05, 0.02);
    p.blob(cream, [[-0.23, -0.64], [-0.2, -0.78], [-0.04, -0.84], [0.0, -0.92], [0.09, -0.8], [0.22, -0.74], [0.23, -0.63], [0, -0.6]]);
    p.ball(near(look, 356, 0.46), -0.02, -0.92, 0.065);
  }, turn);
}

function burger(pen: Pen, { look, cream, bun }: Diner, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.box(bun, -0.3, -0.13, 0.6, 0.13, [0.02, 0.02, 0.08, 0.08]);
    p.box(near(look, 16, 0.24), -0.33, -0.23, 0.66, 0.11, 0.05);
    p.poly(near(look, 46, 0.8), [[-0.33, -0.24], [0.33, -0.24], [0.2, -0.15], [0.08, -0.22], [-0.1, -0.13], [-0.2, -0.22]]);
    p.curve(near(look, 120, 0.52), 0.07, [[-0.33, -0.26], [-0.22, -0.23], [-0.11, -0.28], [0, -0.23], [0.11, -0.28], [0.22, -0.23], [0.33, -0.26]]);
    p.form(bun, (c) => {
      c.moveTo(-0.32, -0.29);
      c.bezierCurveTo(-0.32, -0.68, 0.32, -0.68, 0.32, -0.29);
      c.closePath();
    });
    for (const [a, b] of [[-0.15, -0.44], [0.02, -0.51], [0.17, -0.42], [0.02, -0.39]]) p.disc(cream, a, b, 0.03, 0.018, a);
  }, turn);
}

function pie(pen: Pen, { cream, metal, bun }: Diner, fill: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.ball(metal, 0, 0, 0.42, 0.05);
    p.poly(bun, [[-0.36, -0.13], [0.36, -0.13], [0.28, 0], [-0.28, 0]]);
    p.form(fill, (c) => {
      c.moveTo(-0.33, -0.13);
      c.quadraticCurveTo(0, -0.36, 0.33, -0.13);
      c.closePath();
    });
    for (let i = 0; i < 5; i++) p.ball(cream, -0.28 + i * 0.14, -0.16 - (i % 4 ? 0.055 : 0), 0.07, 0.06);
  });
}

const tray = (pen: Pen, { metal }: Diner, w: number) => pen.box(metal, -w / 2, -0.022, w, 0.035, 0.015);

/** What a hand holds up: 0 two shakes, 1 a burger, 2 a pie, 3 eleven glasses */
function order(pen: Pen, diner: Diner, what: number, k: number, tilt = 0) {
  const { colors, order: size } = diner;
  pen.at(0, -0.04, 1, (p) => {
    if (what === 3) {
      tray(p, diner, 0.68);
      const layers = [[5, 0], [3, 0.2], [2, 0.4], [1, 0.6]] as const;
      for (const [n, up] of layers) {
        if (up) p.box(diner.metal, -n * 0.075, -0.03 - up * size, n * 0.15, 0.022, 0.01);
        for (let i = 0; i < n; i++) shake(p, diner, ring(colors, i + n + k), (i - (n - 1) / 2) * 0.13, -0.025 - up * size, 0.235 * size);
      }
      return;
    }
    tray(p, diner, 0.46);
    if (what === 0) for (const [i, x] of [-0.13, 0.03, 0.15].entries()) shake(p, diner, ring(colors, k + i), x, -0.02, (i === 1 ? 0.4 : 0.32) * size);
    else if (what === 1) {
      burger(p, diner, -0.05, -0.02, 0.42 * size);
      shake(p, diner, ring(colors, k), 0.16, -0.02, 0.32 * size);
    } else pie(p, diner, ring(colors, k + 1), 0, -0.02, 0.46 * size);
  }, tilt);
}

/** A boot on four wheels, the ankle is at (0, 0) */
function skate(pen: Pen, boot: string, wheel: string, turn: number, way: number) {
  pen.at(0, 0, 1, (p) => {
    p.poly(boot, [[-0.045, -0.06], [0.04, -0.06], [0.045, -0.005], [0.1, 0.02], [0.105, 0.05], [-0.05, 0.05]]);
    p.line(wheel, 0.016, [-0.035, -0.035], [0.035, -0.035]);
    p.box(p.look.ink, -0.055, 0.048, 0.165, 0.018, 0.006);
    for (const x of [-0.028, 0.08]) {
      p.ball(wheel, x, 0.085, 0.031);
      p.disc(p.look.pale, x, 0.085, 0.011);
    }
  }, turn, way < 0);
}

interface Roller {
  pose: Pose;
  /** Turn of each boot */
  boots?: readonly [number, number];
}

function roller(pen: Pen, wear: Wear, { pose, boots = [0, 0] }: Roller, extra: Extras = {}, dress = true) {
  const { look } = pen;
  const wheel = distinct(look.pale, [near(look, 4, 0.5), look.ink], 80);
  const up: Pose = { ...pose, feet: [[pose.feet[0][0], pose.feet[0][1] - 0.075], [pose.feet[1][0], pose.feet[1][1] - 0.075]] };
  const way = pose.face < 0 ? -1 : 1;
  drawPerson(pen, wear, up, {
    ...extra,
    torso: (q) => {
      if (dress) {
        // Apron and collar
        q.form(look.pale, (c) => {
          c.moveTo(-0.06, 0.24);
          c.lineTo(0.06, 0.24);
          c.quadraticCurveTo(0.12, 0.32, 0.1, 0.46);
          c.quadraticCurveTo(0, 0.5, -0.1, 0.46);
          c.quadraticCurveTo(-0.12, 0.32, -0.06, 0.24);
        });
        for (const side of [-1, 1]) q.poly(look.pale, [[0, 0.03], [side * 0.075, -0.01], [side * 0.065, 0.075]]);
      }
      extra.torso?.(q);
    },
    hat: (h) => {
      if (dress) h.poly(look.pale, [[-0.62, -0.78], [-0.42, -1.28], [0, -1.4], [0.42, -1.28], [0.62, -0.78], [0, -0.98]]);
      extra.hat?.(h);
    },
  });
  for (const i of [0, 1] as const) pen.at(up.feet[i][0], up.feet[i][1], 1, (p) => skate(p, look.pale, wheel, boots[i], way));
}

function swoosh(pen: Pen, color: string, ...points: Dot[]) {
  pen.curve(color, 0.022, points);
}

interface Spot {
  pen: Pen;
  diner: Diner;
  k: number;
  wax: string;
  wear: (n: number, change?: Partial<Wear>) => Wear;
}

const SCENES: readonly ((spot: Spot) => void)[] = [
  // Full speed, tray in front
  ({ pen, diner, k, wax, wear }) => {
    for (const y of [-0.2, -0.36, -0.52]) swoosh(pen, wax, [-0.72 + y * 0.2, y], [-0.36, y - 0.02]);
    roller(pen, wear(0), { pose: { hip: [-0.04, -0.52], neck: [0.12, -0.82], hands: [[-0.22, -0.72], [0.36, -0.96]], feet: [[-0.44, -0.24], [0.1, 0]], face: 0.8, arms: [1, -1], legs: [-1, -1] }, boots: [0.9, 0] }, { mood: 'smile', held: [null, (h) => order(h, diner, 0, k, -0.08)] });
  },
  // Freshly waxed. The burger draws a perfect curve
  ({ pen, diner, k, wax, wear }) => {
    pen.ball(diner.colors[0], -0.52, -0.09, 0.12, 0.1);
    pen.box(diner.metal, -0.62, -0.23, 0.2, 0.05, 0.02);
    roller(pen, wear(1), { pose: { hip: [-0.02, -0.3], neck: [-0.24, -0.5], hands: [[-0.44, -0.78], [0.04, -0.82]], feet: [[0.34, -0.5], [0.42, -0.26]], face: 0.6, nod: 0.3, arms: [1, 1], legs: [-1, -1] }, boots: [-0.9, -0.6] }, { mood: 'open' });
    const at = (t: number): Dot => [mix(0.0, 1.1, t), -0.9 - Math.sin(t * Math.PI) * 0.52];
    for (let i = 0; i < 7; i++) pen.line(wax, 0.024, at(i / 10), at((i + 0.5) / 10));
    burger(pen, diner, ...at(0.8), 0.52 * diner.order, 0.6);
    pen.at(0.36, -0.98, 1, (p) => tray(p, diner, 0.36), -0.7);
    shake(pen, diner, ring(diner.colors, k), -0.5, -1.0, 0.34 * diner.order, -0.6);
    for (const [x, y] of [[-0.62, -0.86], [-0.68, -1.06], [-0.42, -1.4]]) pen.disc(diner.cream, x, y, 0.03);
  },
  // Eleven glasses, and she counts them again
  ({ pen, diner, k, wear }) => {
    roller(pen, wear(2), { pose: { hip: [0, -0.52], neck: [-0.02, -0.84], hands: [[-0.2, -0.56], [0.13, -1.12]], feet: [[-0.1, 0], [0.12, 0]], face: 0.3, nod: 0.1, arms: [1, 1], legs: [1, -1] } }, { mood: 'open', held: [null, (h) => order(h, diner, 3, k, 0.05)] });
  },
  // The poodle has learned it by watching
  ({ pen, diner, k, wax }) => {
    const { look } = diner;
    const fur = lerpColor(look.pale, near(look, 340, 0.7), 0.35);
    for (const y of [-0.3, -0.46]) swoosh(pen, wax, [-0.78, y], [-0.52, y - 0.02]);
    pen.limb(fur, [[-0.34, -0.5], [-0.5, -0.66]], [0.03, 0.025]);
    pen.ball(fur, -0.54, -0.72, 0.085);
    const legs: readonly (readonly [Dot, Dot, number])[] = [[[-0.28, -0.42], [-0.48, -0.16], 0.4], [[0.14, -0.42], [0.36, -0.22], -0.3], [[-0.2, -0.4], [-0.12, -0.075], 0], [[0.2, -0.42], [0.14, -0.075], 0]];
    for (const [from, to, turn] of legs) {
      pen.limb(fur, [from, to], [0.06, 0.028]);
      pen.ball(fur, mix(from[0], to[0], 0.66), mix(from[1], to[1], 0.66), 0.07);
      pen.at(to[0], to[1], 0.9, (p) => skate(p, ring(diner.colors, k), look.pale, turn, 1));
    }
    pen.limb(fur, [[-0.28, -0.5], [0.16, -0.52]], [0.1, 0.12]);
    for (const [x, y, r] of [[0.2, -0.58, 0.15], [0.12, -0.46, 0.13], [0.28, -0.5, 0.12], [-0.3, -0.5, 0.12]]) pen.ball(fur, x, y, r);
    pen.line(near(look, 4, 0.5), 0.05, [0.2, -0.7], [0.4, -0.7]);
    pen.at(0.33, -0.88, 0.2, (p) => {
      dogHead(p, { base: fur, mark: fur, belly: look.pale }, 0.7, 'laugh', 2);
      for (const s of [-1, 1]) p.poly(ring(diner.colors, k + 1), [[0, -1.6], [s * 0.6, -1.95], [s * 0.6, -1.3]]);
    });
  },
  // Served in passing: he only had to open his mouth
  ({ pen, diner, k, wax, wear }) => {
    const { look, metal } = diner;
    pen.limb(metal, [[-0.42, 0], [-0.42, -0.36]], [0.035, 0.035]);
    pen.ball(metal, -0.42, 0, 0.16, 0.035);
    pen.box(ring(diner.colors, k + 2), -0.6, -0.45, 0.36, 0.1, 0.05);
    const bear = near(look, 24, 0.36);
    const guest = wear(3, { cut: 'trousers', skin: bear, cloth: 1, child: false });
    pen.at(-0.42, 0, 1.06, (p) => drawPerson(p, guest, { hip: [0, -0.45], neck: [0.01, -0.77], hands: [[0.08, -0.52], [0.22, -0.56]], feet: [[0.17, -0.12], [0.21, -0.1]], face: 0.7, arms: [-1, -1], legs: [-1, -1] }, { mood: 'open', head: (h, f, m) => h.at(0, 0, 1.15, (q) => bearHead(q, { base: bear, mark: deep(look, bear, 0.3), belly: near(look, 36, 0.74) }, f, m)) }));
    for (const y of [-0.3, -0.5]) swoosh(pen, wax, [0.72, y], [1.0, y]);
    roller(pen, wear(4), { pose: { hip: [0.42, -0.5], neck: [0.26, -0.79], hands: [[-0.05, -0.86], [0.48, -1.04]], feet: [[0.32, 0], [0.76, -0.2]], face: -0.8, arms: [1, -1], legs: [1, 1] }, boots: [0, -0.7] }, { mood: 'laugh', held: [(h) => pie(h, diner, ring(diner.colors, k), -0.04, -0.03, 0.36 * diner.order), (h) => order(h, diner, 0, k + 2)] });
  },
  // On one leg with two trays
  ({ pen, diner, k, wear }) => {
    roller(pen, wear(5), { pose: { hip: [0, -0.53], neck: [0.17, -0.79], hands: [[-0.14, -1.04], [0.46, -1.0]], feet: [[-0.48, -0.56], [0.02, 0]], face: 0.7, nod: -0.1, arms: [1, -1], legs: [1, 0] }, boots: [1.5, 0] }, { mood: 'closed', held: [(h) => order(h, diner, 2, k), (h) => order(h, diner, 1, k)] });
  },
  // A child holds on and is served as well
  ({ pen, diner, k, wax, wear }) => {
    swoosh(pen, wax, [-0.9, -0.24], [-0.68, -0.26]);
    roller(pen, wear(6), { pose: { hip: [0.18, -0.52], neck: [0.3, -0.83], hands: [[0.0, -0.6], [0.52, -1.0]], feet: [[-0.04, -0.03], [0.36, 0]], face: 0.8, arms: [1, -1], legs: [-1, -1] }, boots: [0.3, 0] }, { mood: 'smile', held: [null, (h) => order(h, diner, 1, k)] });
    pen.at(-0.42, 0, 0.76, (p) => roller(p, wear(7, { child: true, cut: 'shorts', hat: 'cap' }), { pose: { hip: [0, -0.46], neck: [0.02, -0.76], hands: [[-0.12, -0.86], [0.42, -0.72]], feet: [[-0.2, -0.1], [0.1, 0]], face: 0.6, arms: [1, -1], legs: [-1, -1] }, boots: [0.5, 0] }, { mood: 'laugh', held: [(h) => shake(h, diner, ring(diner.colors, k + 1), 0, 0.08, 0.36), null] }, false));
  },
  // The cook comes too, his pancake is already on the way
  ({ pen, diner, wax, wear }) => {
    const { look, bun } = diner;
    const cook = wear(8, { cut: 'trousers', top: look.pale, cloth: 0, hat: 'chef', cap: look.pale, wide: 1.4, beard: 1, sleeve: 1 });
    for (const y of [-0.24, -0.42]) swoosh(pen, wax, [-0.76, y], [-0.46, y]);
    roller(pen, cook, { pose: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[-0.3, -0.62], [0.36, -0.68]], feet: [[-0.3, 0], [0.26, 0]], face: 0.7, arms: [1, -1], legs: [-1, 1] } }, {
      mood: 'laugh',
      held: [null, (h) => {
        h.line(look.ink, 0.035, [0, 0], [0.12, -0.02]);
        h.form(look.ink, (c) => c.ellipse(0.27, -0.02, 0.17, 0.05, 0, 0, TAU));
      }],
    }, false);
    pen.ball(bun, 0.62, -1.06, 0.17, 0.08, -0.4);
    pen.disc(near(look, 46, 0.82), 0.62, -1.075, 0.04, 0.025, -0.4);
    swoosh(pen, wax, [0.6, -0.8], [0.6, -0.92]);
  },
];

const WIDE = 1.42;
const HIGH = 2.42;

// scheme-mode: semantic — bg tints walls and tiles, foregrounds dresses, stools and milkshakes
export const rollerDinerWaitresses: PatternGenerator = {
  name: 'roller-diner-waitresses',
  displayName: 'Roller Diner Waitresses',
  description:
    'The waitresses bring the shakes on roller skates and the floor has just been waxed: a burger flies in a perfect curve, one tray holds eleven glasses, a poodle has learned to skate, and a bear is served in passing.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const counterRows = getParam(options, paramDefs, 'counterRows');
    const orderSize = getParam(options, paramDefs, 'orderSize');
    const skaters = getParam(options, paramDefs, 'skaters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 62);
    const [slideX, slideY, first, stride, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const high = HIGH / counterRows;
    const by = (level: number) => lerpColor(ink, pale, level);
    const colors = Array.from({ length: Math.max(4, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.6, 0.42, 0.75][i % 3] : [0.56, 0.66, 0.5][i % 3]));
    const diner: Diner = {
      look,
      cream: single ? pale : lerpColor(pale, near(look, 46, 0.86), 0.16),
      metal: by(0.78),
      bun: single ? by(0.6) : near(look, 32, 0.62),
      colors,
      order: orderSize,
    };
    const wax = night ? lerpColor(pale, near(look, 190, 0.7), 0.3) : lerpColor(pale, '#ffffff', 0.4);
    const hop = pick([3, 5], stride);
    const [offX, offY] = [(slideX - 0.5) * WIDE * 2, (slideY - 0.5) * high];

    for (const row of repeats(offY, high, halfY, high)) {
      const floor = offY + row * high;
      if (floor - high > halfY || floor + 0.8 < -halfY) continue;
      const tint = ring(colors, row + Math.floor(first * 5));
      const wall = single ? by(night ? 0.2 + wrapIndex(row, 2) * 0.08 : 0.82 - wrapIndex(row, 2) * 0.08) : lerpColor(toned(look, tint, night ? 0.26 : 0.76), bg, 0.3);
      const accent = ring(colors, row + 1 + Math.floor(first * 5));
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const tall = high - 0.62;
      const roof = floor - high + 0.4;
      pen.flat(wall, -halfX, roof, halfX * 2, high);
      // A scalloped blind and round lamps
      pen.flat(diner.metal, -halfX, roof, halfX * 2, 0.05);
      for (let i = Math.floor((-halfX - shift) / 0.2) - 1; shift + i * 0.2 < halfX; i++) pen.form(wrapIndex(i, 2) ? diner.cream : accent, (c) => {
        const x = shift + i * 0.2;
        c.moveTo(x, roof + 0.05);
        c.lineTo(x + 0.2, roof + 0.05);
        c.lineTo(x + 0.2, roof + 0.14);
        c.arc(x + 0.1, roof + 0.14, 0.1, 0, Math.PI);
        c.closePath();
      }, 0.006);
      // Round signs with a star, a glass or a pie, and loose bold curves
      for (const col of repeats(shift, WIDE, halfX, WIDE)) {
        const x = shift + (col + 0.5) * WIDE;
        const y = floor - tall + 0.34;
        const what = wrapIndex(col + row, 3);
        const plate = ring(colors, col + row * 2);
        if (what === 0) {
          pen.form(lerpColor(wall, plate, 0.7), (c) => starPath(c, x, y, 0.4, 12, 0.72));
          pen.ball(diner.cream, x, y, 0.25);
          pen.at(x, y + 0.2, 0.36, (p) => shake(p, diner, plate, 0, 0, 1));
        } else if (what === 1) {
          pen.box(lerpColor(wall, plate, 0.7), x - 0.44, y - 0.24, 0.88, 0.48, 0.24);
          pen.box(diner.cream, x - 0.37, y - 0.17, 0.74, 0.34, 0.17);
          burger(pen, diner, x, y + 0.14, 0.5);
        } else for (const [dx, dy, r] of [[-0.3, 0.02, 0.2], [0.04, -0.12, 0.26], [0.36, 0.06, 0.17]]) {
          pen.arc(lerpColor(wall, plate, 0.6), 0.055, x + dx, y + dy, r, 0, TAU);
          pen.disc(lerpColor(wall, ring(colors, col + 2), 0.55), x + dx, y + dy, r * 0.5);
        }
      }
      // The counter: chrome bands, bold stripes, stools in front
      const [top, foot] = [floor - 0.98, floor - 0.3];
      const front = single ? by(night ? 0.46 : 0.5) : accent;
      pen.flat(front, -halfX, top, halfX * 2, foot - top);
      const stripe = distinct(front, [diner.cream, ink], 70);
      for (let i = Math.floor((-halfX - shift) / 0.24) - 1; shift + i * 0.24 < halfX; i++) if (wrapIndex(i, 2)) pen.flat(lerpColor(front, stripe, 0.75), shift + i * 0.24, top + 0.1, 0.24, foot - top - 0.18);
      for (const [y, h] of [[top - 0.05, 0.12], [foot - 0.12, 0.05], [foot - 0.04, 0.06]]) {
        pen.box(diner.metal, -halfX - 0.2, y, halfX * 2 + 0.4, h);
        pen.flat(lerpColor(diner.metal, '#ffffff', 0.6), -halfX, y + h * 0.2, halfX * 2, h * 0.22);
      }
      // Tiles run away from us; the waxed floor shines
      const [light1, dark1] = [diner.cream, single ? by(night ? 0.36 : 0.3) : lerpColor(toned(look, ring(colors, row + 2 + Math.floor(first * 5)), 0.36), ink, 0.1)];
      pen.flat(light1, -halfX, foot, halfX * 2, floor + 0.42 - foot);
      const lanes: readonly (readonly [number, number])[] = [[0, 0.1], [0.1, 0.14], [0.24, 0.18], [0.42, 0.31]];
      for (const [j, [y, h]] of lanes.entries()) for (let i = Math.floor((-halfX - offX) / 0.42) - 3; offX + i * 0.42 < halfX + 1; i++) if (wrapIndex(i + j, 2)) {
        const at = (n: number, v: number) => offX + n * 0.42 - v * 0.7;
        pen.facet(dark1, [at(i, y), foot + y], [at(i + 1, y), foot + y], [at(i + 1, y + h), foot + y + h], [at(i, y + h), foot + y + h]);
      }
      const cells = repeats(shift, WIDE, halfX, WIDE);
      for (const col of cells) {
        const x = shift + (col + 0.5) * WIDE;
        const sx = x - WIDE * 0.5;
        const seat = ring(colors, col + row);
        pen.limb(diner.metal, [[sx, foot + 0.06], [sx, foot - 0.32]], [0.035, 0.035]);
        pen.ball(diner.metal, sx, foot + 0.06, 0.15, 0.035);
        pen.box(seat, sx - 0.18, foot - 0.42, 0.36, 0.11, 0.055);
        pen.flat(diner.metal, sx - 0.16, foot - 0.34, 0.32, 0.03, 0.01);
        // Things on the counter
        const [thing, dx, tone] = rolls(placeAt(row, col, 1), 3);
        const at = sx + (dx - 0.5) * 0.3;
        if (thing < 0.4) shake(pen, diner, pick(colors, tone), at, top - 0.05, 0.34 * orderSize);
        else if (thing < 0.7) pie(pen, diner, pick(colors, tone), at, top - 0.05, 0.42 * orderSize);
        else burger(pen, diner, at, top - 0.05, 0.4 * orderSize);
      }
      for (const col of cells) {
        const x = shift + (col + 0.5) * WIDE;
        const [here, flip, tone, dy] = rolls(placeAt(row, col), 4);
        if (Math.abs(x) > halfX + 1.3) continue;
        const serial = col + row * hop + Math.floor(first * SCENES.length);
        if (here > skaters) continue;
        const y = floor + 0.13 + dy * 0.14;
        pen.disc(withAlpha(ink, 0.3), x, y + 0.02, 0.46, 0.05);
        for (const [sx, sy, r] of [[-0.5, 0.06, 0.05], [0.56, 0.02, 0.065]]) pen.form(wax, (c) => starPath(c, x + sx, y + sy, r, 4, 0.22), 0);
        pen.at(x, y, 1.16, (p) => ring(SCENES, serial)({
          pen: p,
          diner,
          k: Math.floor(tone * 6),
          wax,
          wear: (n, change = {}) => {
            const base = wearOf(look, wearAt(row, col, n), front, { cut: 'dress', beard: 0, child: false, specs: false, hat: 'none', sleeve: 0.42 });
            const dress = distinct(base.skin, [ring(colors, col + row * 2 + n), base.top, pale], 80);
            return { ...base, top: dress, trim: distinct(dress, [diner.cream, ink], 80), cloth: [0, 2, 1, 5][Math.abs(serial + n) % 4], ...change };
          },
        }), 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
