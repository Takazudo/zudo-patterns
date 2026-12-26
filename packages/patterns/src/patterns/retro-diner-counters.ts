import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'counterSize', label: 'Counter Size', min: 0.88, max: 1.2, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'chrome', label: 'Chrome', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.7 }),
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
  pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt);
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

const starPath = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
  c.closePath();
};

/** A drawn note of music */
function note(pen: Pen, color: string, x: number, y: number, size: number, pair = false, turn = 0.1) {
  pen.at(x, y, size, (p) => {
    const heads = pair ? [-0.35, 0.35] : [0];
    for (const hx of heads) {
      p.disc(color, hx, 0, 0.24, 0.17, -0.4);
      p.line(color, 0.08, [hx + 0.2, -0.04], [hx + 0.2, -0.95]);
    }
    if (pair) p.facet(color, [-0.19, -1], [0.59, -1], [0.59, -0.74], [-0.19, -0.74]);
    else p.curve(color, 0.12, [[0.2, -0.93], [0.36, -0.66], [0.56, -0.56], [0.5, -0.3]]);
  }, turn);
}

// ── The diner. A guest is one unit tall, the floor is y = 0. ─────────

interface Bay {
  pen: Pen;
  look: Look;
  colors: string[];
  serial: number;
  metal: string;
  cream: string;
  night: string;
  /** How far the counter stretches */
  long: number;
  chrome: number;
  here: (k: number) => boolean;
  person: (k: number, x: number, y: number, pose: Pose, extra?: Extras, change?: Partial<Wear>, size?: number) => void;
}

/** Polished metal: a bright band on top and a dark one below */
function chromeBar(pen: Pen, metal: string, points: readonly Dot[], width: number) {
  const { look } = pen;
  pen.curve(deep(look, metal, 0.7), width + pen.rim * 2, points);
  pen.curve(metal, width, points);
  pen.curve(deep(look, metal, 0.32), width * 0.3, points.map(([x, y]): Dot => [x, y + width * 0.26]));
  pen.curve(light(look, metal, 0.85), width * 0.24, points.map(([x, y]): Dot => [x, y - width * 0.18]));
}
const shine = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, (c) => starPath(c, x, y, r, 4, 0.22), 0);

const TOP = -0.74;
/** The front bulges towards us, so all its stripes are arcs */
function drawCounter({ pen, look, colors, serial, metal, cream, long, chrome }: Bay) {
  const color = ring(colors, serial);
  const other = distinct(color, [ring(colors, serial + 1), ring(colors, serial + 2), cream], 90);
  const w = 1.5 * long;
  const arc = (y: number, more = 0, sag = 0.1): Dot[] => [-1, -0.75, -0.4, 0, 0.4, 0.75, 1].map((t): Dot => [t * (w + more), y + (1 - Math.abs(t) ** 2.4) * sag]);
  const front = (c: Ctx) => {
    c.moveTo(-w, TOP);
    c.lineTo(-w + 0.04, -0.2);
    c.quadraticCurveTo(-w + 0.06, -0.06, -w + 0.24, -0.04);
    c.quadraticCurveTo(0, 0.1, w - 0.24, -0.04);
    c.quadraticCurveTo(w - 0.06, -0.06, w - 0.04, -0.2);
    c.lineTo(w, TOP);
    c.closePath();
  };
  pen.disc(withAlpha(look.ink, 0.26), 0, 0.0, w + 0.12, 0.13);
  pen.form(color, front);
  pen.clip(front, () => {
    const kind = wrapIndex(serial, 4);
    if (kind === 0) for (let i = -9; i < 10; i++) pen.flat(i % 2 ? color : other, i * 0.17 * long - 0.085 * long, TOP, 0.17 * long, 1);
    else if (kind === 1) for (let i = -4; i < 5; i++) {
      pen.ball(other, i * 0.38 * long, -0.3, 0.15, 0.17, 0, 0);
      pen.ball(cream, i * 0.38 * long, -0.3, 0.075, 0.085, 0, 0);
    } else if (kind === 2) for (let i = -6; i < 6; i++) pen.facet(other, [i * 0.28 * long, -0.08], [(i + 0.5) * 0.28 * long, -0.52], [(i + 1) * 0.28 * long, -0.08]);
    else for (let i = -5; i < 6; i++) pen.form(other, (c) => {
      const x = i * 0.32 * long;
      c.moveTo(x, -0.52);
      c.quadraticCurveTo(x + 0.03, -0.32, x + 0.15, -0.3);
      c.quadraticCurveTo(x + 0.03, -0.28, x, -0.06);
      c.quadraticCurveTo(x - 0.03, -0.28, x - 0.15, -0.3);
      c.quadraticCurveTo(x - 0.03, -0.32, x, -0.52);
    }, 0);
    pen.form(withAlpha(look.pale, 0.24), (c) => {
      c.moveTo(-w * 0.72, TOP);
      c.lineTo(-w * 0.52, TOP);
      c.lineTo(-w * 0.56, 0.1);
      c.lineTo(-w * 0.74, 0.1);
      c.closePath();
    }, 0);
    pen.form(withAlpha(look.ink, 0.16), (c) => {
      c.moveTo(w * 0.78, TOP);
      c.lineTo(w, TOP);
      c.lineTo(w, 0.1);
      c.lineTo(w * 0.8, 0.1);
      c.closePath();
    }, 0);
    // The stripes of chrome
    const stripes = Math.round(1 + chrome * 4);
    for (let i = 0; i < stripes; i++) chromeBar(pen, metal, arc(TOP + 0.17 + i * 0.062, 0.1), 0.034);
    chromeBar(pen, metal, arc(-0.1, 0.1), 0.05);
  });
  // The top
  const slab = (c: Ctx) => {
    c.moveTo(-w - 0.06, TOP - 0.13);
    c.lineTo(w + 0.06, TOP - 0.13);
    c.bezierCurveTo(w + 0.2, TOP - 0.1, w + 0.2, TOP + 0.02, w + 0.04, TOP + 0.03);
    c.quadraticCurveTo(0, TOP + 0.2, -w - 0.04, TOP + 0.03);
    c.bezierCurveTo(-w - 0.2, TOP + 0.02, -w - 0.2, TOP - 0.1, -w - 0.06, TOP - 0.13);
    c.closePath();
  };
  pen.form(cream, slab);
  pen.clip(slab, () => {
    for (let i = 0; i < 14; i++) pen.disc(lerpColor(cream, color, 0.4), (-0.96 + i * 0.148) * w, TOP - 0.05 + (i % 3) * 0.045, 0.045, 0.012);
  });
  chromeBar(pen, metal, arc(TOP + 0.055, 0.06, 0.1), 0.066);
  if (chrome > 0.45) for (const [x, y, r] of [[-0.62, -0.62, 0.1], [0.84, -0.7, 0.075]]) shine(pen, look.pale, x * w, y, r);
}

const SEAT = -0.47;
function stool({ pen, look, colors, serial, metal }: Bay, x: number, k = 0) {
  const color = ring(colors, serial + 1 + k);
  pen.disc(withAlpha(look.ink, 0.26), x + 0.03, 0.15, 0.28, 0.06);
  pen.ball(metal, x, 0.12, 0.2, 0.052);
  pen.limb(metal, [[x, 0.1], [x, SEAT + 0.08]], [0.045, 0.04]);
  pen.line(light(look, metal, 0.85), 0.022, [x - 0.016, 0.07], [x - 0.016, SEAT + 0.12]);
  chromeBar(pen, metal, [[x - 0.13, -0.12], [x, -0.09], [x + 0.13, -0.12]], 0.03);
  pen.ball(deep(look, metal, 0.1), x, SEAT + 0.07, 0.215, 0.07);
  pen.blob(color, [[x - 0.22, SEAT + 0.03], [x - 0.17, SEAT - 0.045], [x, SEAT - 0.065], [x + 0.17, SEAT - 0.045], [x + 0.22, SEAT + 0.03], [x, SEAT + 0.085]]);
  pen.curve(light(look, color, 0.5), 0.022, [[x - 0.13, SEAT - 0.02], [x, SEAT - 0.038], [x + 0.08, SEAT - 0.032]]);
}
const sitOn = (face: number, hands: readonly [Dot, Dot], more: Partial<Pose> = {}): Pose => {
  const way = face < 0 ? -1 : 1;
  return posed({ hip: [0, SEAT - 0.09], neck: [way * 0.02, SEAT - 0.41], hands, feet: [[way * 0.2, -0.12], [way * 0.12, -0.08]], face, arms: way > 0 ? [1, 1] : [-1, -1], legs: [-way, -way], ...more });
};
const LISTEN = sitOn(0.6, [[0.2, -0.78], [0.26, -0.8]]);
const listen = (face: number): Pose => (face > 0 ? LISTEN : sitOn(-0.6, [[-0.26, -0.8], [-0.2, -0.78]]));
/** Behind the counter */
const BACK = -0.36;

const glass = (pen: Pen, look: Look, drink: string, x: number, y: number, size: number, straws = 1) => pen.at(x, y, size, (p) => {
  for (let i = 0; i < straws; i++) {
    const s = straws > 1 ? (i ? 1 : -1) : 0.6;
    p.line(look.single ? look.ink : near(look, 6, 0.5), 0.07, [s * 0.06, -0.7], [s * 0.2, -1.32], [s * 0.42, -1.44]);
  }
  p.box(withAlpha(look.pale, 0.9), -0.12, -0.08, 0.24, 0.08, 0.03);
  p.poly(light(look, drink, 0.2), [[-0.3, -0.9], [0.3, -0.9], [0.16, -0.08], [-0.16, -0.08]]);
  for (const [bx, by, r] of [[-0.18, -0.96, 0.15], [0.17, -0.96, 0.15], [0, -1.08, 0.17]]) p.ball(look.pale, bx, by, r);
  p.ball(near(look, 4, 0.46), 0.02, -1.26, 0.085);
  p.line(withAlpha(look.pale, 0.7), 0.05, [-0.16, -0.76], [-0.09, -0.26]);
});
const plate = (pen: Pen, look: Look, x: number, y: number, food: number, r = 0.14) => {
  pen.ball(look.pale, x, y, r, r * 0.3);
  const color = ring([near(look, 40, 0.68), near(look, 6, 0.5), near(look, 130, 0.52), near(look, 28, 0.44)], food);
  if (food % 3 === 0) for (const k of [0, 1, 2]) pen.ball(color, x, y - 0.02 - k * 0.03, r * 0.62, r * 0.18);
  else if (food % 3 === 1) {
    pen.ball(near(look, 36, 0.6), x, y - 0.05, r * 0.62, r * 0.4);
    pen.line(color, 0.03, [x - r * 0.55, y - 0.035], [x + r * 0.55, y - 0.035]);
  } else for (const k of [-0.5, -0.2, 0.1, 0.4]) pen.line(color, 0.03, [x + k * r, y - 0.01], [x + k * r * 1.3 + 0.01, y - 0.09]);
};
const pie = (pen: Pen, look: Look, x: number, y: number, size: number, dome: boolean) => pen.at(x, y, size, (p) => {
  const crust = near(look, 32, 0.56);
  p.ball(look.pale, 0, 0, 0.62, 0.14);
  p.poly(deep(look, crust, 0.18), [[-0.5, -0.16], [0.5, -0.16], [0.4, 0.02], [-0.4, 0.02]]);
  const lid: readonly Dot[] = [[-0.54, -0.14], [-0.34, -0.36], [0, -0.44], [0.34, -0.36], [0.54, -0.14], [0, -0.08]];
  p.blob(near(look, 4, 0.48), lid);
  p.clip((c) => traceSmooth(c, lid), () => {
    for (let i = -4; i < 5; i++) {
      p.line(crust, 0.09, [i * 0.2 - 0.2, 0], [i * 0.2 + 0.2, -0.5]);
      p.line(crust, 0.09, [i * 0.2 + 0.2, 0], [i * 0.2 - 0.2, -0.5]);
    }
  });
  p.limb(crust, [[-0.54, -0.13], [0, -0.06], [0.54, -0.13]], [0.05, 0.06, 0.05]);
  if (dome) {
    p.form(withAlpha(look.pale, 0.26), (c) => {
      c.moveTo(-0.66, 0);
      c.bezierCurveTo(-0.7, -1.0, 0.7, -1.0, 0.66, 0);
      c.closePath();
    }, 0.02, light(look, look.ink, 0.5));
    p.arc(look.pale, 0.05, 0, -0.3, 0.48, 3.5, 4.3);
    p.ball(look.pale, 0, -0.78, 0.08);
  }
});

const VIEWS: readonly ((bay: Bay) => void)[] = [
  (bay) => { // three pancakes in the air
    const { pen, look, long, person, here } = bay;
    const batter = near(look, 38, 0.66);
    person(0, 0, BACK, posed({ hands: [[-0.28, -0.72], [0.36, -0.74]], arms: [1, -1] }), { mood: 'open', held: [null, (p) => {
      p.limb(look.ink, [[0, 0], [0.18, -0.03]], [0.022, 0.022]);
      p.limb(lerpColor(look.ink, look.pale, 0.2), [[0.2, -0.05], [0.5, -0.07]], [0.035, 0.035]);
    }] }, { hat: 'chef', cap: look.pale, child: false, sleeve: 1 }, 1.06);
    drawCounter(bay);
    for (const [x, y, t] of [[0.62, -1.56, 0.3], [0.24, -1.98, -0.4], [-0.34, -1.82, 0.5]]) pen.at(x, y, 1, (p) => {
      p.ball(deep(look, batter, 0.25), 0, 0.022, 0.17, 0.055);
      p.ball(batter, 0, 0, 0.17, 0.052);
      p.disc(light(look, batter, 0.45), -0.03, -0.008, 0.1, 0.025);
    }, t);
    pen.curve(withAlpha(look.pale, 0.75), 0.02, [[0.7, -1.32], [0.5, -1.82], [0.02, -2.06]]);
    pen.curve(withAlpha(look.pale, 0.75), 0.02, [[-0.06, -2.02], [-0.42, -1.72], [-0.46, -1.48]]);
    plate(pen, look, -0.5 * long, TOP - 0.03, 3, 0.18);
    glass(pen, look, near(look, 340, 0.6), 0.86 * long, TOP, 0.3);
    stool(bay, -1.02 * long);
    person(1, -1.02 * long, 0, listen(1), { mood: 'open' });
    stool(bay, 1.08 * long, 1);
    if (here(2)) person(2, 1.08 * long, 0, sitOn(-0.6, [[-0.36, -1.0], [-0.2, -0.78]]), { mood: 'laugh' });
    stool(bay, 0.32 * long, 2);
  },
  (bay) => { // a lorry driver shares a milkshake with a dog
    const { pen, look, colors, serial, long, person, here } = bay;
    if (here(2)) person(2, 0.72 * long, BACK, posed({ hands: [[-0.16, -0.5], [0.1, -0.66]], arms: [1, -1], face: -0.4 }), { mood: 'smile', held: [null, (p) => p.poly(look.pale, [[-0.08, -0.04], [0.06, -0.09], [0.1, 0.05], [-0.04, 0.1]])] }, { hat: 'band', child: false });
    drawCounter(bay);
    glass(pen, look, near(look, 340, 0.62), -0.02, TOP + 0.04, 0.52, 2);
    stool(bay, -0.52);
    person(0, -0.52, 0, sitOn(0.7, [[0.12, -0.72], [0.3, -0.76]], { neck: [0.09, SEAT - 0.4] }), { mood: 'blow' }, { hat: 'cap', child: false, wide: 1.4, cloth: 5, beard: 2, cut: 'trousers' }, 1.04);
    stool(bay, 0.56, 1);
    pen.at(0.58, SEAT - 0.03, 0.74, (p) => drawDog(p, distinct(ring(colors, serial), [near(look, 34, 0.58), look.pale], 60), near(look, 24, 0.34), near(look, 6, 0.5), 'sit'), 0, true);
    if (here(1)) {
      stool(bay, -1.2 * long, 2);
      person(1, -1.2 * long, 0, listen(1), { mood: 'smile' });
    }
    plate(pen, look, 1.06 * long, TOP - 0.02, 1, 0.17);
  },
  (bay) => { // nine plates
    const { pen, look, long, person, here, metal } = bay;
    if (here(2)) person(2, -0.74 * long, BACK, posed({ hands: [[-0.14, -0.5], [0.28, -0.98]], arms: [1, -1], face: 0.4 }), { mood: 'open' }, { hat: 'chef', cap: look.pale, child: false });
    drawCounter(bay);
    stool(bay, 1.16 * long, 1);
    if (here(1)) person(1, 1.16 * long, 0, sitOn(-0.6, [[-0.22, -0.92], [-0.18, -0.88]]), { mood: 'laugh' });
    stool(bay, -1.1 * long);
    person(3, -1.1 * long, 0, listen(1), { mood: 'open' });
    person(0, 0.12, 0.13, posed({ hip: [0, -0.48], neck: [0.02, -0.8], hands: [[-0.33, -0.76], [0.35, -0.74]], feet: [[-0.13, -0.03], [0.15, -0.09]], arms: [1, -1], legs: [1, -1] }), { mood: 'smile', hat: (h) => {
      h.ball(look.pale, 0, -1.2, 1.3, 0.3);
      h.ball(near(look, 6, 0.5), 0, -1.4, 0.72, 0.34);
      h.ball(near(look, 36, 0.62), 0, -1.62, 0.76, 0.3);
    } }, { cut: 'dress', sleeve: 0.42, hat: 'none', child: false, beard: 0 }, 1.12);
    for (const s of [-1, 1]) for (const [k, [x, y]] of [[0.21, -0.72], [0.33, -0.83], [0.48, -0.78], [0.44, -0.97]].entries()) plate(pen, look, 0.13 + s * x, y + 0.02, k + (s > 0 ? 2 : 0), 0.125);
    // Roller skates
    for (const [x, y] of [[-0.02, 0.12], [0.3, 0.06]]) {
      pen.line(metal, 0.035, [x - 0.08, y], [x + 0.08, y]);
      for (const s of [-1, 1]) pen.ball(near(look, 46, 0.72), x + s * 0.055, y + 0.045, 0.032);
    }
  },
  (bay) => { // a speech for a pie
    const { pen, look, long, person, here } = bay;
    if (here(2)) person(2, 0.84 * long, BACK, posed({ hands: [[-0.08, -0.76], [0.14, -0.56]], arms: [1, -1], face: -0.4, nod: 0.1 }), { mood: 'closed' }, { child: false, hat: 'sailor', cap: look.pale });
    drawCounter(bay);
    const glow = near(look, 48, 0.82);
    for (let i = 0; i < 9; i++) pen.line(glow, 0.035, polar(0.44, Math.PI + (i / 8) * Math.PI, 0.24, TOP - 0.14), polar(i % 2 ? 0.54 : 0.62, Math.PI + (i / 8) * Math.PI, 0.24, TOP - 0.14));
    pie(pen, look, 0.24, TOP - 0.02, 0.56, true);
    person(0, -0.44, 0.1, posed({ hands: [[-0.36, -0.88], [0.08, -0.66]], face: 0.6, arms: [1, 1] }), { mood: 'open', held: [(p) => {
      p.poly(look.pale, [[-0.1, -0.2], [0.09, -0.16], [0.05, 0.06], [-0.13, 0.02]]);
      for (const k of [0, 1, 2]) p.curve(look.ink, 0.014, Array.from({ length: 5 }, (_, i): Dot => [-0.08 + i * 0.032, -0.13 + k * 0.05 + (i % 2 ? 0.012 : 0)]));
    }, null] }, { child: false }, 1.08);
    stool(bay, 1.0 * long);
    if (here(1)) person(1, 1.0 * long, 0, sitOn(-0.6, [[-0.22, -0.86], [-0.2, -0.78]]), { mood: 'closed' });
    stool(bay, -1.16 * long, 1);
    if (here(3)) person(3, -1.16 * long, 0, listen(1), { mood: 'laugh' });
  },
  (bay) => { // a moth orders light
    const { pen, look, colors, serial, long, person, here } = bay;
    person(0, 0.64, BACK, posed({ hands: [[-0.14, -0.62], [0.08, -0.66]], arms: [1, -1], face: -0.5 }), { mood: 'calm', held: [(p) => p.box(look.pale, -0.09, -0.08, 0.15, 0.17, 0.015), (p) => p.line(near(look, 6, 0.5), 0.028, [0.04, -0.12], [-0.05, 0.02])] }, { child: false, hat: 'band' }, 1.04);
    drawCounter(bay);
    stool(bay, -0.24);
    pen.at(-0.24, SEAT - 0.02, 1, (p) => {
      const fur = lerpColor(look.pale, near(look, 34, 0.6), 0.3);
      const wing = distinct(fur, [near(look, 285, 0.52), ring(colors, serial + 2)], 70);
      for (const s of [-1, 1]) {
        const upper: readonly Dot[] = [[s * 0.08, -0.46], [s * 0.5, -0.78], [s * 0.72, -0.5], [s * 0.5, -0.12], [s * 0.12, -0.16]];
        const lower: readonly Dot[] = [[s * 0.1, -0.26], [s * 0.5, -0.16], [s * 0.5, 0.16], [s * 0.24, 0.26], [s * 0.06, 0.02]];
        p.blob(light(look, wing, 0.3), lower);
        p.blob(wing, upper);
        p.disc(fur, s * 0.46, -0.48, 0.13, 0.14);
        p.disc(look.ink, s * 0.46, -0.48, 0.07, 0.08);
        p.disc(fur, s * 0.34, 0.06, 0.06);
        p.curve(light(look, wing, 0.5), 0.03, [[s * 0.52, -0.72], [s * 0.66, -0.5], [s * 0.5, -0.2]]);
      }
      p.blob(fur, [[-0.13, -0.42], [0.13, -0.42], [0.17, -0.12], [0.1, 0.02], [-0.1, 0.02], [-0.17, -0.12]]);
      for (const y of [-0.24, -0.12]) p.curve(deep(look, fur, 0.25), 0.03, [[-0.13, y], [0, y + 0.04], [0.13, y]]);
      for (let i = 0; i < 9; i++) p.ball(light(look, fur, 0.5), -0.14 + i * 0.035, -0.42 + (i % 2) * 0.03, 0.05, 0.05, 0, 0);
      for (const s of [-1, 1]) {
        p.curve(light(look, wing, 0.45), 0.036, [[s * 0.07, -0.68], [s * 0.16, -0.88], [s * 0.34, -0.96]]);
        for (const k of [0.3, 0.55, 0.8]) p.line(light(look, wing, 0.45), 0.026, [s * (0.07 + k * 0.24), -0.7 - k * 0.27], [s * (0.13 + k * 0.24), -0.64 - k * 0.27]);
      }
      p.ball(fur, 0, -0.58, 0.17, 0.155);
      for (const s of [-1, 1]) {
        p.ball(look.ink, s * 0.075, -0.6, 0.056, 0.066, 0, 0);
        p.disc(look.pale, s * 0.075 + 0.02, -0.625, 0.02);
      }
      p.arc(look.ink, 0.018, 0, -0.52, 0.04, 0.3, 2.84);
      // One arm points at the lamp, the other holds the card with a picture of it
      p.limb(fur, [[0.13, -0.34], [0.3, -0.5], [0.34, -0.8]], [0.045, 0.04, 0.03]);
      p.limb(fur, [[-0.13, -0.32], [-0.3, -0.24], [-0.2, -0.12]], [0.045, 0.04, 0.03]);
      p.at(-0.1, -0.14, 1, (q) => {
        q.box(look.pale, -0.12, -0.16, 0.24, 0.3, 0.02);
        q.disc(near(look, 48, 0.72), 0, -0.04, 0.05);
        for (let i = 0; i < 7; i++) q.line(near(look, 48, 0.62), 0.016, polar(0.065, i * 0.898, 0, -0.04), polar(0.095, i * 0.898, 0, -0.04));
      }, -0.12);
    });
    stool(bay, 1.12 * long, 1);
    if (here(1)) person(1, 1.12 * long, 0, sitOn(-0.6, [[-0.26, -0.8], [-0.2, -0.78]]), { mood: 'open' });
    stool(bay, -1.2 * long, 2);
    if (here(2)) person(2, -1.2 * long, 0, listen(1), { mood: 'smile' });
    plate(pen, look, 0.52 * long, TOP - 0.02, 0, 0.16);
  },
  (bay) => { // a table between two benches
    const { pen, look, colors, serial, long, person, here, metal, cream } = bay;
    const color = ring(colors, serial);
    pen.disc(withAlpha(look.ink, 0.26), 0, 0.04, 1.5 * long, 0.12);
    const bench = (s: number) => {
      const [near0, far] = [s * 1.0 * long, s * 1.46 * long];
      const back = (c: Ctx) => {
        c.moveTo(near0, 0.02);
        c.lineTo(near0, -0.94);
        c.bezierCurveTo(near0, -1.24, far, -1.24, far, -0.94);
        c.lineTo(far, 0.02);
        c.closePath();
      };
      pen.form(color, back);
      pen.clip(back, () => {
        for (let i = 0; i < 4; i++) pen.line(light(look, color, 0.5), 0.05, [s * (1.055 + i * 0.12) * long, 0.1], [s * (1.055 + i * 0.12) * long, -1.3]);
        pen.flat(deep(look, color, 0.2), Math.min(near0, far), -0.12, 0.46 * long, 0.2);
      });
      chromeBar(pen, metal, [[near0, -0.94], [s * 1.08 * long, -1.12], [s * 1.23 * long, -1.17], [s * 1.38 * long, -1.12], [far, -0.94]], 0.05);
    };
    for (const s of [-1, 1]) bench(s);
    person(0, -0.78 * long, -0.02, sitOn(0.7, [[0.2, -0.82], [0.3, -0.84]]), { mood: 'laugh' });
    person(1, 0.78 * long, -0.02, sitOn(-0.7, [[-0.3, -0.94], [-0.2, -0.82]]), { mood: 'open', held: [(p) => p.line(near(look, 46, 0.72), 0.03, [-0.02, -0.02], [-0.1, -0.07]), null] });
    for (const s of [-1, 1]) {
      pen.box(color, s * 0.86 * long - 0.32, -0.46, 0.64, 0.16, 0.07);
      pen.box(metal, s * 0.86 * long - 0.28, -0.3, 0.56, 0.32, 0.03);
      chromeBar(pen, metal, [[s * 0.86 * long - 0.27, -0.14], [s * 0.86 * long + 0.27, -0.14]], 0.04);
    }
    if (here(2)) person(2, 0, -0.1, posed({ hip: [0, -0.5], neck: [0, -0.8], hands: [[-0.26, -0.72], [0.24, -0.72]], arms: [1, -1] }), { mood: 'open' }, { child: true }, 1.24);
    pen.limb(metal, [[0, -0.56], [0, 0.06]], [0.05, 0.05]);
    pen.ball(metal, 0, 0.08, 0.26, 0.06);
    pen.blob(cream, [[-0.6 * long, -0.62], [0, -0.7], [0.6 * long, -0.62], [0, -0.53]]);
    chromeBar(pen, metal, [[-0.6 * long, -0.61], [-0.3 * long, -0.55], [0, -0.535], [0.3 * long, -0.55], [0.6 * long, -0.61]], 0.05);
    plate(pen, look, -0.16, -0.62, 2, 0.17);
    glass(pen, look, near(look, 26, 0.5), 0.26, -0.58, 0.32);
  },
  (bay) => { // the music box in the corner, and nobody can sit still
    const { pen, look, colors, serial, person, here, metal, long } = bay;
    const color = ring(colors, serial);
    const arch = (w: number, top: number) => (c: Ctx) => {
      c.moveTo(-w, 0.02);
      c.lineTo(-w, top + w);
      c.arc(0, top + w, w, Math.PI, TAU);
      c.lineTo(w, 0.02);
      c.closePath();
    };
    pen.disc(withAlpha(look.ink, 0.26), 0.05, 0.03, 0.72, 0.1);
    pen.form(deep(look, color, 0.2), arch(0.62, -1.54));
    for (const [k, w] of [0.55, 0.46, 0.38].entries()) pen.form([near(look, 46, 0.78), ring(colors, serial + 1), look.pale][k], arch(w, -1.47 + k * 0.09), 0.008);
    pen.form(lerpColor(look.ink, color, 0.2), arch(0.33, -1.24));
    for (const [y, tone] of [[-0.98, 2], [-0.82, 3]] as const) {
      pen.ball(ring(colors, serial + tone), 0, y, 0.24, 0.09);
      pen.disc(look.pale, 0, y, 0.08, 0.03);
    }
    pen.box(metal, -0.5, -0.62, 1.0, 0.14, 0.03);
    for (let i = 0; i < 7; i++) pen.box(ring(colors, serial + i), -0.44 + i * 0.13, -0.585, 0.09, 0.07, 0.015, 0.006);
    pen.box(color, -0.52, -0.46, 1.04, 0.46, 0.04);
    for (let i = 0; i < 5; i++) chromeBar(pen, metal, [[-0.4, -0.38 + i * 0.08], [0.4, -0.38 + i * 0.08]], 0.034);
    const sway = (s: number): Pose => posed({ hip: [0, -0.47], hands: [[-0.34, -0.7 - (s > 0 ? 0.26 : 0)], [0.34, -0.7 - (s < 0 ? 0.26 : 0)]], feet: [[-0.17, 0], [0.14, -0.08]], face: s * 0.4, arms: [1, -1], legs: [1, -1] });
    person(0, -1.08 * long, 0.1, sway(1), { mood: 'laugh' }, { child: false }, 1.06);
    person(1, 1.06 * long, 0.1, sway(-1), { mood: 'laugh' }, {}, 1.06);
    if (here(2)) person(2, 0.7 * long, 0.18, sway(1), { mood: 'open' }, { child: true });
    const tone = distinct(bay.night, [near(look, 46, 0.8), look.pale], 90);
    note(pen, tone, -0.62, -1.62, 0.26, true);
    note(pen, tone, 0.72, -1.72, 0.24);
  },
];

/** Outside: the road at night. The pen's origin is the middle of the window, one unit is half its height. */
function outside(pen: Pen, look: Look, colors: string[], kind: number, night: string, wide: number) {
  const hill = lerpColor(night, near(look, 285, 0.5), 0.45);
  const glow = near(look, 48, 0.82);
  for (let i = 0; i < 13; i++) pen.disc(look.pale, -wide + wrapIndex(i * 37, 100) * 0.02 * wide, -0.9 + wrapIndex(i * 53, 100) * 0.011, i % 4 ? 0.025 : 0.045);
  pen.blob(hill, [[-wide * 1.2, 0.8], [-wide * 0.9, 0.12], [-wide * 0.4, 0.4], [wide * 0.1, -0.02], [wide * 0.6, 0.36], [wide * 1.2, 0.0], [wide * 1.2, 1.2], [-wide * 1.2, 1.2]], 0);
  const road = lerpColor(night, look.pale, 0.16);
  pen.facet(road, [-wide - 0.1, 0.6], [wide + 0.1, 0.6], [wide + 0.1, 1.3], [-wide - 0.1, 1.3]);
  for (let i = -4; i < 5; i++) pen.facet(glow, [i * 0.62 - 0.16, 0.84], [i * 0.62 + 0.16, 0.84], [i * 0.62 + 0.14, 0.9], [i * 0.62 - 0.18, 0.9]);
  if (kind === 0) pen.at(0.1, 0.72, 1, (p) => { // a lorry
    const color = ring(colors, 1);
    p.box(ring(colors, 3), -1.36, -0.92, 1.6, 0.8, 0.08);
    for (let i = 0; i < 4; i++) p.facet(light(look, ring(colors, 3), 0.55), [-1.2 + i * 0.4, -0.86], [-1.02 + i * 0.4, -0.86], [-1.16 + i * 0.4, -0.18], [-1.34 + i * 0.4, -0.18]);
    p.blob(color, [[0.3, -0.12], [0.3, -0.74], [0.62, -0.78], [0.8, -0.44], [1.1, -0.38], [1.14, -0.12]]);
    p.poly(glow, [[0.42, -0.66], [0.6, -0.66], [0.72, -0.42], [0.42, -0.42]]);
    p.ball(glow, 1.1, -0.26, 0.07);
    p.facet(withAlpha(glow, 0.35), [1.14, -0.3], [2.1, -0.52], [2.1, 0.1], [1.14, -0.2]);
    for (const x of [-1.02, -0.6, 0.76]) {
      p.ball(look.ink, x, -0.06, 0.18);
      p.ball(look.pale, x, -0.06, 0.07, undefined, 0, 0);
    }
  });
  else if (kind === 1) { // the moon over a cactus
    pen.ball(glow, 0.55 * wide, -0.42, 0.3);
    for (const [x, y, r] of [[0.08, -0.1, 0.07], [-0.1, 0.06, 0.05]]) pen.disc(deep(look, glow, 0.16), 0.55 * wide + x, -0.42 + y, r);
    const plant = near(look, 140, 0.4);
    pen.limb(plant, [[-0.6, 0.64], [-0.6, -0.44]], [0.13, 0.12]);
    pen.limb(plant, [[-0.6, 0.26], [-0.98, 0.18], [-0.98, -0.16]], [0.08, 0.08, 0.075]);
    pen.limb(plant, [[-0.6, 0.06], [-0.26, 0.0], [-0.26, -0.3]], [0.08, 0.08, 0.075]);
    pen.ball(near(look, 340, 0.62), -0.6, -0.56, 0.08);
  } else if (kind === 2) { // a bright arrow and a cup of light tubes
    const [a, b] = [near(look, 8, 0.62), near(look, 48, 0.8)];
    pen.line(lerpColor(night, look.pale, 0.4), 0.06, [0.0, 0.7], [0.0, 0.1]);
    pen.curve(withAlpha(a, 0.3), 0.24, [[-0.9, 0.12], [-0.3, -0.72], [0.62, -0.62], [0.86, -0.08]]);
    pen.curve(a, 0.08, [[-0.9, 0.12], [-0.3, -0.72], [0.62, -0.62], [0.86, -0.08]]);
    pen.line(a, 0.08, [0.6, -0.2], [0.9, 0.02], [1.06, -0.32]);
    pen.stroke(b, 0.07, (c) => {
      c.moveTo(-0.34, -0.32);
      c.lineTo(-0.26, 0.12);
      c.lineTo(0.2, 0.12);
      c.lineTo(0.28, -0.32);
      c.closePath();
      c.moveTo(0.28, -0.24);
      c.arc(0.28, -0.12, 0.13, -1.4, 1.4);
    });
    for (const x of [-0.16, 0.06]) pen.curve(look.pale, 0.05, [[x, -0.42], [x + 0.06, -0.5], [x, -0.58]]);
  } else { // a small car with a surfboard
    pen.at(-0.1, 0.74, 1, (p) => {
      const color = ring(colors, 2);
      p.limb(ring(colors, 4), [[-0.86, -0.66], [0, -0.72], [0.78, -0.66]], [0.02, 0.06, 0.02]);
      p.blob(color, [[-1.06, -0.08], [-1.04, -0.32], [-0.56, -0.38], [-0.36, -0.6], [0.24, -0.6], [0.46, -0.36], [0.96, -0.3], [1.02, -0.08]]);
      p.poly(glow, [[-0.4, -0.37], [-0.28, -0.53], [-0.06, -0.53], [-0.06, -0.37]]);
      p.poly(glow, [[0.02, -0.37], [0.02, -0.53], [0.2, -0.53], [0.32, -0.37]]);
      p.facet(withAlpha(glow, 0.35), [1.0, -0.24], [1.9, -0.44], [1.9, 0.1], [1.0, -0.14]);
      for (const x of [-0.62, 0.6]) {
        p.ball(look.ink, x, -0.04, 0.17);
        p.ball(look.pale, x, -0.04, 0.08, undefined, 0, 0);
      }
    });
  }
}

/** Four lamps on a rod, about 0.8 wide. The light starts at y = 0. */
function drawLamp(pen: Pen, look: Look, colors: string[], kind: number, metal: string, rod: number) {
  const color = ring(colors, kind);
  const other = distinct(color, [ring(colors, kind + 2), look.pale], 80);
  const glow = near(look, 50, 0.86);
  pen.limb(metal, [[0, -rod], [0, -0.3]], [0.016, 0.016]);
  pen.ball(glow, 0, 0.0, 0.12, 0.1);
  if (kind % 4 === 0) { // a flying saucer
    pen.blob(color, [[-0.44, -0.02], [-0.2, -0.2], [0, -0.3], [0.2, -0.2], [0.44, -0.02], [0, 0.05]]);
    pen.curve(other, 0.05, [[-0.28, -0.09], [0, -0.05], [0.28, -0.09]]);
  } else if (kind % 4 === 1) { // stripes on a tulip
    const cup: readonly Dot[] = [[-0.3, 0.02], [-0.28, -0.2], [0, -0.36], [0.28, -0.2], [0.3, 0.02], [0, 0.07]];
    pen.blob(color, cup);
    pen.clip((c) => traceSmooth(c, cup), () => {
      for (const s of [-2, 0, 2]) pen.facet(other, [0, -0.4], [s * 0.12 - 0.05, 0.1], [s * 0.12 + 0.05, 0.1]);
    });
  } else if (kind % 4 === 2) { // a globe with an orbit
    pen.ball(glow, 0, -0.12, 0.22);
    pen.stroke(color, 0.05, (c) => c.ellipse(0, -0.12, 0.42, 0.1, -0.3, 0, TAU));
    pen.stroke(other, 0.04, (c) => c.ellipse(0, -0.12, 0.42, 0.1, 0.5, 0, TAU));
    for (const [x, y] of [[0.4, -0.24], [-0.36, -0.32]]) pen.ball(color, x, y, 0.05);
  } else { // a cone in two storeys
    pen.poly(color, [[-0.36, 0.0], [-0.1, -0.2], [0.1, -0.2], [0.36, 0.0]]);
    pen.poly(other, [[-0.24, -0.16], [-0.06, -0.34], [0.06, -0.34], [0.24, -0.16]]);
  }
}

const WIDE = 3.86;
const HIGH = 3.02;

// scheme-mode: semantic — bg tints the diner, foregrounds colour counters, lamps and clothes
export const retroDinerCounters: PatternGenerator = {
  name: 'retro-diner-counters',
  displayName: 'Retro Diner Counters',
  description:
    'A roadside diner on a long night: chrome stools stand along round counters, a cook throws three pancakes, a lorry driver shares a milkshake with a dog, a waitress carries nine plates, a pie hears a speech and a moth orders light.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const long = getParam(options, paramDefs, 'counterSize');
    const chrome = getParam(options, paramDefs, 'chrome');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { night: dark, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.182, 44);
    const [slideX, slideY, first, firstTone, step, firstLamp] = rolls(forkRand(rand), 6);
    const crewAt = forkPlaces(rand);
    const bayAt = forkPlaces(rand);
    const across = WIDE * long;

    const night = single ? lerpColor(ink, pale, dark ? 0.06 : 0.14) : toned(look, lerpColor(near(look, 225, 0.2), ink, 0.35), dark ? 0.08 : 0.12);
    const metal = lerpColor(ink, pale, 0.76);
    const cream = lerpColor(pale, near(look, 42, 0.8), single ? 0 : 0.12);
    const wallOf = (row: number) => {
      const color = ring(look.brights, row + Math.floor(firstTone * 7));
      if (single) return dark ? lerpColor(bg, pale, 0.18 + wrapIndex(row, 2) * 0.08) : lerpColor(bg, ink, 0.12 + wrapIndex(row, 2) * 0.1);
      return dark ? lerpColor(ink, color, 0.32) : lerpColor(pale, color, 0.34);
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0108);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * HIGH + 1.0];
    const stride = pick([2, 3, 4], step);
    const [r0, r1] = [Math.floor((-halfY - offY) / HIGH) - 1, Math.ceil((halfY - offY) / HIGH) + 1];
    for (let row = r0; row <= r1; row++) {
      const floor = offY + row * HIGH;
      if (floor + 0.5 < -halfY || floor - HIGH > halfY) continue;
      const wall = wallOf(row);
      const shift = offX + wrapIndex(row, 2) * across * 0.5;
      const [c0, c1] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const tint = ring(look.brights, row * 2 + 1 + Math.floor(firstTone * 7));
      // Wall with a low band of tiles, and the checked floor
      pen.flat(wall, -halfX, floor - HIGH + 0.3, halfX * 2, HIGH);
      // The eaves, with a row of bulbs
      const eaves = floor - HIGH + 0.32;
      pen.box(ring(look.brights, row + 1 + Math.floor(firstTone * 7)), -halfX - 0.2, eaves, halfX * 2 + 0.4, 0.2);
      for (let k = 0; k < 2; k++) chromeBar(pen, metal, [[-halfX - 0.2, eaves + 0.01 + k * 0.18], [halfX + 0.2, eaves + 0.01 + k * 0.18]], 0.045);
      for (let i = Math.floor((-halfX - offX) / 0.28) - 1; i * 0.28 + offX < halfX + 0.2; i++) pen.ball(near(look, 50, 0.86), offX + i * 0.28, eaves + 0.1, 0.036, undefined, 0, 0.008);
      const band = single ? lerpColor(wall, ink, 0.2) : lerpColor(wall, tint, 0.45);
      pen.flat(band, -halfX, floor - 1.02, halfX * 2, 0.9);
      for (let i = Math.floor((-halfX - offX) / 0.24) - 1; i * 0.24 + offX < halfX; i++) pen.line(deep(look, band, 0.14), 0.016, [offX + i * 0.24, floor - 1.0], [offX + i * 0.24, floor - 0.14]);
      chromeBar(pen, metal, [[-halfX - 0.2, floor - 1.04], [halfX + 0.2, floor - 1.04]], 0.06);
      const [light1, dark1] = [cream, single ? lerpColor(ink, pale, 0.24) : lerpColor(ink, tint, 0.25)];
      pen.flat(light1, -halfX, floor - 0.15, halfX * 2, 0.5);
      for (const [j, [y, h]] of [[-0.15, 0.12], [-0.03, 0.16], [0.13, 0.22]].entries()) {
        for (let i = Math.floor((-halfX - offX) / 0.4) - 3; i * 0.4 + offX < halfX + 0.6; i++) if (wrapIndex(i + j, 2)) {
          const at = (k: number, yy: number) => offX + k * 0.4 - (yy - 0.0) * 0.5;
          pen.facet(dark1, [at(i, y), floor + y], [at(i + 1, y), floor + y], [at(i + 1, y + h), floor + y + h], [at(i, y + h), floor + y + h]);
        }
      }

      for (let col = c0; col <= c1; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.75) continue;
        const [own, lampRoll, tall] = rolls(bayAt(row, col), 3);
        const serial = col + row * stride + Math.floor(first * VIEWS.length);
        const tone = col * 2 + row * 3 + Math.floor(firstTone * 7);
        const colors = look.brights.map((_, i) => ring(look.brights, i + tone));
        // A large window with round corners
        const [ww, wh] = [across * 0.43, 0.56];
        const wy = floor - 1.78;
        pen.box(metal, x - ww - 0.07, wy - wh - 0.07, ww * 2 + 0.14, wh * 2 + 0.14, 0.3);
        const pane = (c: Ctx) => c.roundRect(x - ww, wy - wh, ww * 2, wh * 2, 0.24);
        pen.form(night, pane);
        pen.clip(pane, () => {
          pen.at(x + (own - 0.5) * 0.4, wy, wh, (p) => outside(p, look, colors, wrapIndex(col + row * 2 + Math.floor(firstLamp * 4), 4), night, ww / wh));
          for (const k of [-0.5, 0.36]) pen.facet(withAlpha(pale, 0.1), [x + k * ww, wy - wh], [x + (k + 0.16) * ww, wy - wh], [x + (k - 0.06) * ww, wy + wh], [x + (k - 0.22) * ww, wy + wh]);
        });
        chromeBar(pen, metal, [[x - ww + 0.1, wy + wh + 0.075], [x + ww - 0.1, wy + wh + 0.075]], 0.07);
        // Between two windows: a plant, sauce bottles on a shelf, or a clock without numbers
        const px = x + across / 2;
        const what = wrapIndex(col + row, 3);
        if (what === 0) pen.at(px, floor - 1.72, 1, (p) => {
          p.form(ring(colors, 1), (c) => starPath(c, 0, 0, 0.27, 12, 0.72));
          p.ball(cream, 0, 0, 0.17);
          for (let i = 0; i < 12; i++) p.disc(ink, ...polar(0.135, i * 0.5236), 0.012);
          p.line(ink, 0.026, [0, 0], polar(0.09, own * 6));
          p.line(ink, 0.02, [0, 0], polar(0.125, own * 6 + 2));
        });
        else if (what === 1) pen.at(px, floor - 0.02, 1, (p) => { // a machine with round sweets
          p.limb(metal, [[0, 0], [0, -0.6]], [0.05, 0.05]);
          p.ball(metal, 0, 0.02, 0.19, 0.05);
          p.box(ring(colors, 2), -0.16, -0.82, 0.32, 0.28, 0.05);
          p.ball(metal, 0, -0.68, 0.06);
          p.ball(lerpColor(pale, wall, 0.3), 0, -1.02, 0.25);
          p.clip((c) => c.arc(0, -1.02, 0.24, 0, TAU), () => {
            for (let i = 0; i < 26; i++) p.ball(ring(colors, i * 3), -0.22 + (i % 6) * 0.09 + (Math.floor(i / 6) % 2) * 0.045, -0.8 - Math.floor(i / 6) * 0.075, 0.046, undefined, 0, 0.006);
          });
          p.arc(pale, 0.03, 0, -1.02, 0.19, 3.4, 4.4);
          p.box(ring(colors, 2), -0.12, -1.33, 0.24, 0.08, 0.03);
        });
        else pen.at(px, floor - 1.3, 1, (p) => {
          p.box(metal, -0.26, 0, 0.52, 0.05, 0.015);
          for (const [bx, color, h] of [[-0.15, near(look, 6, 0.5), 0.34], [0.0, near(look, 46, 0.74), 0.3], [0.15, near(look, 140, 0.44), 0.36]] as const) {
            p.poly(color, [[bx - 0.06, 0], [bx - 0.06, -h * 0.6], [bx - 0.02, -h * 0.85], [bx - 0.02, -h], [bx + 0.02, -h], [bx + 0.02, -h * 0.85], [bx + 0.06, -h * 0.6], [bx + 0.06, 0]]);
            p.box(pale, bx - 0.045, -h * 0.5, 0.09, h * 0.26, 0.01, 0.006);
          }
        });

        // The lamp and its light
        const lampX = x + (lampRoll - 0.5) * 0.5;
        const lampY = floor - 2.0 - tall * 0.1;
        pen.form(withAlpha(near(look, 50, 0.86), dark ? 0.16 : 0.2), (c) => {
          c.moveTo(lampX - 0.2, lampY);
          c.lineTo(lampX + 0.2, lampY);
          c.lineTo(lampX + 1.15, floor + 0.06);
          c.lineTo(lampX - 1.15, floor + 0.06);
          c.closePath();
        }, 0);
        pen.at(lampX, lampY, 0.92, (p) => drawLamp(p, look, colors, wrapIndex(serial + Math.floor(firstLamp * 4), 4), metal, 0.72));
        pen.at(x, floor, 1, (p) => {
          const bay: Bay = {
            pen: p,
            look,
            colors,
            serial: tone,
            metal,
            cream,
            night,
            long,
            chrome,
            here: (k) => crewAt(row, col, 50 + k)() < guests * 1.08,
            person: (k, dx, dy, pose, extra, change, size = 1) => {
              const wear = wearOf(look, crewAt(row, col, k), band, change, look.brights);
              const s = size * (wear.child ? 0.86 : 1);
              if (pose.feet[0][1] > -0.05 && dy > -0.2) p.disc(withAlpha(ink, 0.26), dx + 0.02, dy + 0.01, 0.2 * s, 0.045);
              p.at(dx, dy, s, (q) => drawPerson(q, wear, pose, extra));
            },
          };
          ring(VIEWS, serial)(bay);
        });
      }
    }
    ctx.restore();
  },
};
