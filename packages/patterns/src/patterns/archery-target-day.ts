import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'targetSize', label: 'Target Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'arrows', label: 'Arrows', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'meadow', label: 'Meadow', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** About one unit long, feet at y = 0, turned to the right */
function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  });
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
  } else {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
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

// ── Targets ─────────

interface Paints {
  look: Look;
  colors: string[];
  wood: string;
  straw: string;
  red: string;
  cream: string;
  grass: string;
  shade: string;
  leaf: string;
}

type Face = (pen: Pen, tones: readonly string[], eye: string) => void;

const wheel = (pen: Pen, color: string, r: number, count: number, shape: (p: Pen, i: number) => void) => {
  for (let i = 0; i < count; i++) pen.at(0, 0, 1, (p) => p.at(0, -r, 1, (q) => shape(q, i), 0, false, pen.rim * 0.5), (i / count) * TAU, false, pen.rim * 0.5);
  return color;
};
const wavy = (r: number, depth: number, count: number) => (c: Ctx) => {
  for (let i = 0; i < count * 8; i++) c.lineTo(...polar(r + Math.cos((i / 8) * TAU) * depth, (i / (count * 8)) * TAU));
  c.closePath();
};

/** Invented rings, each inside a circle of radius one */
const FACES: readonly Face[] = [
  // Broad plain rings with one thin line
  (pen, [a, b, c], eye) => {
    [a, b, c, b, a].forEach((tone, i) => pen.disc(tone, 0, 0, 1 - i * 0.18));
    pen.arc(c, 0.035, 0, 0, 0.91, 0, TAU);
    pen.disc(eye, 0, 0, 0.13);
  },
  // A sun: rays run from the middle ring to the edge
  (pen, [a, b, c], eye) => {
    pen.disc(b, 0, 0, 1);
    pen.form(a, (x) => starPath(x, 0, 0, 0.98, 16, 0.66), 0);
    pen.disc(c, 0, 0, 0.62);
    pen.disc(b, 0, 0, 0.49);
    pen.disc(a, 0, 0, 0.35);
    pen.disc(eye, 0, 0, 0.17);
  },
  // Petals in two rounds
  (pen, [a, b, c], eye) => {
    pen.disc(a, 0, 0, 1);
    wheel(pen, b, 0.72, 12, (p) => p.disc(b, 0, 0, 0.17, 0.26));
    wheel(pen, c, 0.72, 12, (p) => p.disc(c, 0, 0.06, 0.07, 0.13));
    pen.disc(b, 0, 0, 0.5);
    wheel(pen, a, 0.3, 8, (p) => p.disc(a, 0, 0, 0.1, 0.16));
    pen.disc(eye, 0, 0, 0.17);
  },
  // Rings of checks
  (pen, [a, b, c], eye) => {
    pen.disc(b, 0, 0, 1);
    [[1, 0.8, 0], [0.8, 0.6, 1]].forEach(([r1, r0, odd]) => {
      for (let i = odd; i < 24; i += 2) pen.form(a, (x) => {
        x.arc(0, 0, r1, (i / 24) * TAU, ((i + 1) / 24) * TAU);
        x.arc(0, 0, r0, ((i + 1) / 24) * TAU, (i / 24) * TAU, true);
      }, 0);
    });
    pen.disc(c, 0, 0, 0.6);
    pen.disc(b, 0, 0, 0.42);
    pen.disc(c, 0, 0, 0.26);
    pen.disc(eye, 0, 0, 0.13);
  },
  // Scallops
  (pen, [a, b, c], eye) => {
    pen.disc(b, 0, 0, 1);
    pen.form(c, wavy(0.84, 0.07, 14), 0);
    pen.form(a, wavy(0.66, 0.06, 12), 0);
    pen.form(b, wavy(0.47, 0.055, 9), 0);
    pen.form(c, wavy(0.28, 0.05, 7), 0);
    pen.disc(eye, 0, 0, 0.15);
  },
  // Star in star
  (pen, [a, b, c], eye) => {
    pen.disc(a, 0, 0, 1);
    pen.disc(b, 0, 0, 0.84);
    pen.form(c, (x) => starPath(x, 0, 0, 0.82, 8, 0.62), 0);
    pen.form(b, (x) => starPath(x, 0, 0, 0.6, 8, 0.62, 0), 0);
    pen.form(a, (x) => starPath(x, 0, 0, 0.4, 8, 0.62), 0);
    pen.disc(eye, 0, 0, 0.16);
  },
  // Beads between the rings
  (pen, [a, b, c], eye) => {
    pen.disc(c, 0, 0, 1);
    wheel(pen, b, 0.86, 22, (p) => p.disc(b, 0, 0, 0.07));
    pen.disc(b, 0, 0, 0.72);
    pen.disc(a, 0, 0, 0.6);
    wheel(pen, b, 0.46, 12, (p) => p.disc(b, 0, 0, 0.065));
    pen.disc(b, 0, 0, 0.32);
    pen.disc(eye, 0, 0, 0.17);
  },
  // A pinwheel that seems to turn
  (pen, [a, b, c], eye) => {
    pen.disc(a, 0, 0, 1);
    pen.disc(b, 0, 0, 0.86);
    for (let i = 0; i < 10; i++) pen.form(c, (x) => {
      const t = (i / 10) * TAU;
      x.moveTo(0, 0);
      x.quadraticCurveTo(...polar(0.55, t + 0.5), ...polar(0.86, t));
      x.lineTo(...polar(0.86, t + 0.32));
      x.quadraticCurveTo(...polar(0.55, t + 0.82), 0, 0);
    }, 0);
    pen.disc(b, 0, 0, 0.32);
    pen.disc(a, 0, 0, 0.23);
    pen.disc(eye, 0, 0, 0.13);
  },
];

/** An arrow with a rubber cup. The pen's origin is the cup, the shaft runs off to `turn`. */
function drawArrow(pen: Pen, paints: Paints, x: number, y: number, turn: number, size = 1, feather = 0) {
  const { look, wood, red } = paints;
  const color = ring(paints.colors, feather);
  pen.at(x, y, size, (p) => {
    p.line(deep(look, wood, 0.7), 0.026, [0.02, 0], [0.4, 0]);
    p.line(light(look, wood, 0.4), 0.013, [0.02, 0], [0.4, 0]);
    for (const side of [-1, 1]) p.poly(side < 0 ? color : light(look, color, 0.35), [[0.29, 0], [0.33, side * 0.042], [0.43, side * 0.042], [0.4, 0]], 0.006);
    p.form(red, (c) => {
      c.moveTo(-0.004, -0.044);
      c.quadraticCurveTo(0.012, -0.012, 0.055, -0.014);
      c.lineTo(0.055, 0.014);
      c.quadraticCurveTo(0.012, 0.012, -0.004, 0.044);
      c.quadraticCurveTo(-0.016, 0, -0.004, -0.044);
    }, 0.007);
  }, turn);
}

interface Spot {
  x: number;
  y: number;
  turn: number;
}

/** A straw target on its stand. The middle is at y = -height. */
function drawTarget(pen: Pen, paints: Paints, x: number, height: number, r: number, face: number, tone: number, spots: readonly Spot[], stand: 'legs' | 'bales' | 'none' = 'legs') {
  const { look, wood, straw, colors, red, cream } = paints;
  const y = -height;
  pen.disc(paints.shade, x + 0.05, 0.02, r * 1.25, 0.07);
  if (stand === 'legs') {
    pen.limb(deep(look, wood, 0.3), [[x + 0.02, y - r * 0.5], [x + r * 0.35, -0.03]], [0.02, 0.022]);
    for (const side of [-1, 1]) pen.limb(wood, [[x + side * 0.05, y - r * 0.9], [x + side * r * 0.82, 0.02]], [0.022, 0.026]);
    pen.limb(wood, [[x - r * 0.62, -height * 0.3], [x + r * 0.62, -height * 0.3]], [0.018, 0.018]);
  } else if (stand === 'bales') {
    for (const [bx, by, w] of [[-0.24, 0, 0.44], [0.24, 0, 0.44], [0, -0.23, 0.46]]) {
      pen.box(straw, x + bx - w / 2, by - 0.23, w, 0.23, 0.03);
      for (let i = 0; i < 9; i++) pen.line(deep(look, straw, 0.3), 0.008, [x + bx - w / 2 + 0.04 + i * 0.045, by - 0.19 + (i % 3) * 0.05], [x + bx - w / 2 + 0.07 + i * 0.045, by - 0.17 + (i % 3) * 0.05]);
      for (const s of [-0.28, 0.28]) pen.line(red, 0.014, [x + bx + s * w, by - 0.225], [x + bx + s * w, by - 0.005]);
    }
  }
  const rope = r * 1.14;
  pen.ball(deep(look, straw, 0.34), x + 0.045, y + 0.012, rope);
  pen.ball(straw, x, y, rope);
  const coils = Math.round(r * 88);
  for (let i = 0; i < coils; i++) pen.line(deep(look, straw, 0.4), 0.009, polar(r * 1.03, (i / coils) * TAU, x, y), polar(rope * 0.99, ((i + 0.7) / coils) * TAU, x, y));
  const base = [ring(colors, tone), cream, ring(colors, tone + 1)];
  const tones = [base[0], distinct(base[0], [cream, look.ink], 90), distinct(base[0], [base[2], ...colors, look.ink], 90)];
  pen.at(x, y, r, (p) => {
    p.disc(tones[0], 0, 0, 1.01);
    p.clip((c) => c.arc(0, 0, 1.01, 0, TAU), () => FACES[face % FACES.length](p, tones, distinct(tones[1], [red, look.ink], 90)));
    p.arc(deep(look, tones[0], 0.74), 0.03, 0, 0, 1.01, 0, TAU);
    // The shade in the lower right
    p.clip((c) => c.arc(0, 0, 1, 0, TAU), () => p.form(withAlpha(look.ink, 0.13), (c) => {
      c.arc(0, 0, 1.02, 0, TAU);
      c.arc(-0.14, -0.16, 1.02, 0, TAU, true);
    }, 0));
  });
  spots.forEach((spot, i) => {
    const [ax, ay] = [x + spot.x * r, y + spot.y * r];
    pen.line(withAlpha(look.ink, 0.3), 0.018, [ax + 0.01, ay + 0.02], [ax + Math.cos(spot.turn) * 0.24 + 0.05, ay + Math.sin(spot.turn) * 0.24 + 0.09]);
    drawArrow(pen, paints, ax, ay, spot.turn, 0.8, i + tone);
  });
}

// ── The club ─────────

/** What a scene works with. Its place is about 2.3 wide, with the ground at y = 0. */
interface Stage {
  pen: Pen;
  paints: Paints;
  /** Size of the targets */
  size: number;
  face: number;
  /** How many of the arrows there are */
  some: <T>(list: readonly T[]) => T[];
  wear: (k: number, change?: Partial<Wear>) => Wear;
  person: (x: number, y: number, size: number, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean) => void;
}

const HOLD = 0.3;
/** An archer in side view, aiming to the right; `aim` tilts bow and arms */
function archer(stage: Stage, x: number, y: number, size: number, wear: Wear, aim = 0, change: Partial<Pose> = {}, extra: Extras = {}, loaded = true, mirror = false) {
  const { paints } = stage;
  const { look, wood } = paints;
  const [sx, sy] = change.neck ? [change.neck[0], change.neck[1] + 0.008] : [0.01, -0.782];
  const turn = (dx: number, dy: number): Dot => [sx + dx * Math.cos(aim) - dy * Math.sin(aim), sy + dx * Math.sin(aim) + dy * Math.cos(aim)];
  const [far, close] = [turn(HOLD, 0), turn(0.055, 0)];
  const bow = ring(paints.colors, Math.round(size * 100));
  stage.person(x, y, size, wear, { hip: [-0.02, -0.47], neck: [0.01, -0.79], hands: [far, close], feet: [[0.1, 0], [-0.12, 0]], face: 0.85, arms: [1, -1], legs: [-1, -1], ...change }, {
    ...extra,
    held: [(p) => p.at(0, 0, 1, (q) => {
      // Bow and string, bent by the pull
      const pull = loaded ? 0.055 - HOLD : -0.06;
      for (const s of [-1, 1]) q.line(look.night ? look.pale : deep(look, wood, 0.6), 0.008, [-0.075, s * 0.3], [pull, -0.005]);
      const shape: readonly Dot[] = [[-0.075, -0.3], [-0.05, -0.27], [0.0, -0.16], [0.03, 0], [0.0, 0.16], [-0.05, 0.27], [-0.075, 0.3]];
      q.limb(distinct(paints.grass, [bow, look.ink], 80), shape, [0.007, 0.013, 0.017, 0.019, 0.017, 0.013, 0.007]);
      if (loaded) drawArrow(q, paints, 0.14, -0.005, Math.PI, 0.96, Math.round(size * 100) + 1);
      q.ball(wear.skin, 0, 0, 0.032);
    }, aim), null],
  }, mirror);
}

/** A flying arrow with the path it came along */
function flight(stage: Stage, from: Dot, to: Dot, high: number, at: number, feather: number) {
  const { pen, paints } = stage;
  const place = (t: number): Dot => [mix(from[0], to[0], t), mix(from[1], to[1], t) - Math.sin(t * Math.PI) * high];
  const count = 13;
  for (let i = 1; i < count * at - 1.6; i++) {
    const [a, b] = [place(i / count), place((i + 0.45) / count)];
    pen.line(withAlpha(paints.look.night ? paints.look.pale : paints.look.ink, 0.42), 0.013, a, b);
  }
  const [a, b] = [place(at), place(at - 0.02)];
  drawArrow(pen, paints, a[0], a[1], Math.atan2(b[1] - a[1], b[0] - a[0]), 0.86, feather);
}

const wobble = (pen: Pen, color: string, x: number, y: number, r: number) => {
  for (const k of [0, 1]) for (const s of [-1, 1]) pen.arc(color, 0.01, x, y, r + k * 0.035, (s < 0 ? Math.PI : 0) - 0.4, (s < 0 ? Math.PI : 0) + 0.4);
};

function drawCloud(pen: Pen, color: string, line: string, w: number) {
  pen.form(color, (c) => {
    c.arc(-w * 0.68, -w * 0.12, w * 0.28, Math.PI * 0.5, Math.PI * 1.55);
    c.arc(-w * 0.14, -w * 0.32, w * 0.42, Math.PI * 1.05, Math.PI * 1.82);
    c.arc(w * 0.58, -w * 0.16, w * 0.32, Math.PI * 1.35, Math.PI * 0.5);
    c.closePath();
  }, pen.rim, line);
  pen.curve(line, 0.01, [[-w * 0.8, -w * 0.06], [-w * 0.72, -w * 0.18], [-w * 0.6, -w * 0.2]]);
}

function drawCake(pen: Pen, { look, red, cream, straw }: Paints, w: number) {
  const tall = w * 0.62;
  pen.ball(light(look, straw, 0.5), 0, 0, w * 0.78, w * 0.14);
  for (const [k, tone] of [[0, straw], [1, red], [2, straw]] as const) pen.box(light(look, tone, 0.25), -w / 2, -tall * (0.34 * (k + 1)), w, tall * 0.35, 0.01);
  pen.form(cream, (c) => {
    c.moveTo(-w * 0.53, -tall * 0.98);
    c.quadraticCurveTo(0, -tall * 1.2, w * 0.53, -tall * 0.98);
    for (let i = 0; i < 6; i++) c.quadraticCurveTo(w * (0.53 - (i + 0.5) * 0.177), -tall * (i % 2 ? 0.34 : 0.6), w * (0.53 - (i + 1) * 0.177), -tall * 0.9);
    c.closePath();
  });
  for (const x of [-0.34, -0.1, 0.34]) pen.ball(red, x * w, -tall * 1.12, w * 0.07);
}

const BY_HAND: Pose = { hip: [0, -0.47], neck: [0.01, -0.79], hands: [[-0.17, -0.5], [0.12, -0.5]], feet: [[-0.07, 0], [0.07, 0]], face: 0.6, arms: [1, 1], legs: [-1, -1] };

/** Draws the scene, and says from where to where an arrow can fly in it */
type Scene = (stage: Stage) => readonly [Dot, Dot] | void;
const SCENES: readonly Scene[] = [
  // The grandmother always hits the middle
  (stage) => {
    const { pen, paints, size, face, some, wear } = stage;
    const cluster = [[0.02, 0.03, 2.9], [-0.05, -0.05, 3.5], [0.07, -0.07, 3.8], [-0.04, 0.09, 2.6], [0.1, 0.05, 2.3], [-0.1, 0.01, 3.15], [0.03, -0.12, 4.1]];
    drawTarget(pen, paints, 0.6, 0.58, 0.4 * size, face, 0, some(cluster).map(([x, y, turn]) => ({ x, y, turn })));
    // Her cups
    for (const [i, x] of [-1.12, -0.96].entries()) {
      pen.box(paints.wood, x - 0.05, -0.05, 0.1, 0.05, 0.01);
      pen.box(paints.straw, x - 0.012, -0.12 + i * 0.05, 0.024, 0.08 - i * 0.05);
      pen.form(paints.straw, (c) => {
        c.moveTo(x - 0.06, -0.24 + i * 0.05);
        c.lineTo(x + 0.06, -0.24 + i * 0.05);
        c.quadraticCurveTo(x + 0.05, -0.1, x, -0.09);
        c.quadraticCurveTo(x - 0.05, -0.1, x - 0.06, -0.24 + i * 0.05);
      });
      for (const s of [-1, 1]) pen.arc(deep(paints.look, paints.straw, 0.4), 0.014, x + s * 0.06, -0.19 + i * 0.05, 0.03, s < 0 ? 1.6 : -1.6, s < 0 ? 4.7 : 1.6);
    }
    const lady = wear(0, { child: false, style: 1, beard: 0, cut: 'dress', specs: true, hat: 'none', wide: 1.2, cloth: 2 });
    lady.hair = distinct(lady.skin, [lerpColor(paints.look.ink, paints.look.pale, 0.78), paints.look.ink], 50);
    archer(stage, -0.6, 0.02, 0.62, lady, 0.02, {}, { mood: 'calm' });
    return [[-0.32, -0.58], [0.4, -0.62]];
  },
  // The boy hits everything else
  (stage) => {
    const { pen, paints, size, face, some, wear, person } = stage;
    drawTarget(pen, paints, 0.78, 0.52, 0.35 * size, face, 1, []);
    const { look, red } = paints;
    const spots: readonly (() => void)[] = [
      () => drawArrow(pen, paints, 0.98, -0.1, 2.7, 0.8, 1),
      () => drawArrow(pen, paints, -0.02, -0.075, 3.4, 0.8, 2),
      () => drawArrow(pen, paints, 0.44, -0.0, 3.9, 0.8, 3),
    ];
    // The watering can
    pen.at(0.02, 0.02, 0.2, (p) => {
      p.limb(paints.leaf, [[0.4, -0.3], [0.8, -0.7], [0.96, -0.74]], [0.08, 0.06, 0.1]);
      p.box(paints.leaf, -0.42, -0.72, 0.9, 0.72, 0.08);
      p.arc(deep(look, paints.leaf, 0.4), 0.08, 0, -0.72, 0.36, Math.PI, TAU);
    });
    some(spots).forEach((draw) => draw());
    const man = wear(1, { child: false, hat: 'straw', cap: paints.straw, beard: 1, cut: 'trousers', specs: false });
    person(0.32, -0.05, 0.62, man, { ...BY_HAND, face: -0.6, hands: [[-0.17, -0.55], [0.13, -0.92]], arms: [1, -1] }, { mood: 'open', hat: (h) => h.at(-0.72, -1.12, 1, (p) => {
      drawArrow(p, paints, 0, 0, 3.55, 4.4, 4);
      p.disc(red, 0, 0, 0.17);
    }) });
    archer(stage, -0.72, 0.03, 0.46, wear(0, { child: true, style: 0, hat: 'none', cut: 'shorts', cloth: 1 }), -0.12, {}, { mood: 'laugh' });
    return [[-0.5, -0.44], [0.5, -0.86]];
  },
  // The mole has painted his hill
  (stage) => {
    const { pen, paints, size, face, some, wear } = stage;
    const { look, wood, straw, colors, cream } = paints;
    const r = 0.52 * size;
    const earth = lerpColor(wood, look.ink, 0.25);
    const x = 0.55;
    pen.disc(paints.shade, x + 0.06, 0.03, r * 1.5, 0.09);
    // He looks out behind his work
    pen.at(x, -r * 1.27, 0.42, (p) => {
      const fur = lerpColor(look.ink, look.pale, look.night ? 0.42 : 0.24);
      p.limb(fur, [[-0.26, 0.2], [-0.46, -0.12], [-0.6, -0.34]], [0.1, 0.09, 0.08]);
      p.blob(fur, [[-0.34, 0.4], [-0.3, -0.3], [0, -0.58], [0.3, -0.3], [0.34, 0.4]]);
      p.ball(near(look, 350, 0.62), 0.02, -0.2, 0.1, 0.08);
      for (const s of [-1, 1]) p.arc(inkOn(look, fur), 0.035, s * 0.15, -0.33, 0.055, 0.15, Math.PI - 0.15);
      for (const s of [-1, 1]) for (const k of [0, 1]) p.line(inkOn(look, fur), 0.014, [s * 0.13, -0.17 + k * 0.05], [s * 0.36, -0.2 + k * 0.1]);
      p.form(straw, (c) => {
        c.moveTo(-0.34, -0.4);
        c.bezierCurveTo(-0.3, -0.82, 0.3, -0.82, 0.34, -0.4);
        c.closePath();
      });
      p.box(straw, -0.42, -0.45, 0.84, 0.07, 0.03);
      // The brush
      p.at(-0.62, -0.38, 1, (q) => {
        q.limb(wood, [[0, 0.16], [0, -0.24]], [0.025, 0.025]);
        q.form(ring(colors, face), (c) => {
          c.moveTo(-0.06, -0.24);
          c.quadraticCurveTo(-0.07, -0.42, 0.02, -0.5);
          c.quadraticCurveTo(0.08, -0.38, 0.06, -0.24);
          c.closePath();
        });
      }, -0.4);
    });
    const hill = (k: number) => (c: Ctx) => {
      const [w, h] = [r * 1.32 * k, r * 1.05 * k];
      c.moveTo(x - w, 0.03);
      c.bezierCurveTo(x - w * 0.72, -h * 0.5, x - w * 0.5, -h, x, -h);
      c.bezierCurveTo(x + w * 0.5, -h, x + w * 0.72, -h * 0.5, x + w, 0.03);
      c.quadraticCurveTo(x, 0.12 * k, x - w, 0.03);
      c.closePath();
    };
    pen.form(earth, hill(1.14));
    pen.clip(hill(1.14), () => {
      const tones = [ring(colors, face), cream, ring(colors, face + 1), cream, paints.red];
      tones.forEach((tone, i) => pen.ball(tone, x, -r * 0.42, r * (0.98 - i * 0.2), r * (0.66 - i * 0.135), 0, 0.005));
    });
    for (const [dx, s] of [[-1.34, 0.06], [-1.12, 0.045], [1.26, 0.06], [1.45, 0.04]]) pen.ball(earth, x + dx * r, 0.03, s, s * 0.7);
    some([[0.06, -0.4, 3.6], [-0.28, -0.52, 3.2]]).forEach(([dx, dy, turn], i) => drawArrow(pen, paints, x + dx * r, dy * r, turn, 0.8, i));
    archer(stage, -0.68, 0.02, 0.6, wear(0, { child: false, hat: 'turban', cut: 'trousers' }), 0.12, {}, { mood: 'smile' }, false);
    return [[-0.38, -0.5], [0.4, -0.56]];
  },
  // Somebody has hit a cloud
  (stage) => {
    const { pen, paints, size, face, some, wear, person } = stage;
    const { look } = paints;
    drawTarget(pen, paints, 0.82, 0.46, 0.3 * size, face, 2, some([[0.5, -0.3, 3.5]]).map(([x, y, turn]) => ({ x, y, turn })), 'bales');
    pen.disc(paints.shade, 0.02, 0.04, 0.4, 0.075);
    pen.at(0.02, -0.84, 1, (p) => {
      const white = look.night ? lerpColor(look.ink, look.pale, 0.82) : look.pale;
      drawCloud(p, white, lerpColor(white, look.ink, 0.6), 0.42);
      const ink = inkOn(look, white);
      for (const x of [-0.12, 0.08]) p.disc(ink, x, -0.13, 0.017, 0.022);
      p.disc(ink, -0.02, -0.055, 0.025, 0.028);
      for (const [i, x] of [-0.24, 0.0, 0.2].entries()) p.form(near(look, 210, 0.5), (c) => {
        const y = 0.16 + (i % 2) * 0.07;
        c.moveTo(x, y);
        c.quadraticCurveTo(x + 0.04, y + 0.07, x, y + 0.085);
        c.quadraticCurveTo(x - 0.04, y + 0.07, x, y);
      }, 0.005);
      wobble(p, lerpColor(look.ink, look.pale, look.night ? 0.8 : 0.3), 0, -0.1, 0.5);
      drawArrow(p, paints, -0.24, -0.02, 2.36, 0.86, 2);
    });
    archer(stage, -0.72, 0.02, 0.6, wear(0, { child: false }), -0.5, { nod: -0.22 }, { mood: 'open' }, false);
    person(-1.1, -0.03, 0.44, wear(1, { child: true }), { ...BY_HAND, hands: [[-0.2, -1.0], [0.26, -1.0]], nod: -0.25 }, { mood: 'laugh' });
  },
  // An archer who rolls
  (stage) => {
    const { pen, paints, size, face, some, wear } = stage;
    const { look } = paints;
    drawTarget(pen, paints, 0.62, 0.6, 0.41 * size, face, 3, some([[0.16, -0.1, 3.4], [-0.3, 0.26, 2.8], [0.06, 0.42, 2.5]]).map(([x, y, turn]) => ({ x, y, turn })));
    const metal = lerpColor(look.ink, look.pale, 0.62);
    const frame = ring(paints.colors, face + 1);
    pen.disc(paints.shade, -0.62, 0.02, 0.34, 0.06);
    archer(stage, -0.66, 0.02, 0.62, wear(0, { child: false, cut: 'trousers' }), 0, { hip: [-0.04, -0.34], neck: [0.0, -0.66], feet: [[0.28, -0.09], [0.24, -0.08]], legs: [-1, -1] }, {
      mood: 'smile',
      behind: (p) => p.limb(frame, [[-0.13, 0.02], [-0.11, 0.36], [0.14, 0.38]], [0.022, 0.026, 0.024]),
      lap: (p) => {
        p.arc(deep(look, frame, 0.5), 0.05, -0.06, -0.19, 0.185, 0, TAU);
        p.arc(metal, 0.022, -0.06, -0.19, 0.185, 0, TAU);
        for (let i = 0; i < 8; i++) p.line(metal, 0.008, [-0.06, -0.19], polar(0.18, i * 0.785 + 0.2, -0.06, -0.19));
        p.ball(frame, -0.06, -0.19, 0.035);
        p.arc(metal, 0.03, 0.26, -0.05, 0.045, 0, TAU);
        p.line(metal, 0.022, [0.1, -0.32], [0.24, -0.08], [0.33, -0.06]);
      },
    });
    return [[-0.34, -0.48], [0.36, -0.7]];
  },
  // One bow for two
  (stage) => {
    const { pen, paints, size, face, some, wear, person } = stage;
    drawTarget(pen, paints, 0.66, 0.56, 0.37 * size, face, 4, some([[-0.62, -0.4, 3.5], [0.2, 0.3, 2.9]]).map(([x, y, turn]) => ({ x, y, turn })));
    const big = wear(1, { child: false, cut: 'trousers', wide: 1.4, beard: 2 });
    person(-0.68, 0.02, 0.62, big, { ...BY_HAND, face: 0.7, hands: [[0.1, -0.78], [0.02, -0.7]], arms: [-1, 1] }, { mood: 'closed' });
    archer(stage, -0.7, -0.42, 0.42, wear(0, { child: true, cut: 'shorts' }), 0.16, { hip: [-0.02, -0.38], neck: [-0.01, -0.7], feet: [[0.24, -0.12], [0.2, -0.06]], legs: [-1, -1] }, { mood: 'laugh' });
    return [[-0.42, -0.7], [0.4, -0.66]];
  },
  // The cake was not a target
  (stage) => {
    const { pen, paints, size, face, some, wear, person } = stage;
    const { look, red, cream } = paints;
    drawTarget(pen, paints, -0.72, 0.62, 0.38 * size, face, 5, some([[0.3, 0.2, -0.3], [-0.2, -0.36, 0.3]]).map(([x, y, turn]) => ({ x, y, turn })));
    const baker = wear(0, { child: false, hat: 'chef', cap: light(look, cream, 0.6), cut: 'dress', beard: 0 });
    person(0.36, -0.07, 0.62, baker, posed({ hands: [[-0.16, -0.97], [0.16, -0.97]], arms: [-1, 1], face: 0.2 }), { mood: 'open' });
    pen.disc(paints.shade, 0.6, 0.05, 0.62, 0.07);
    for (const x of [0.16, 1.02]) pen.limb(paints.wood, [[x, -0.24], [x, 0.03]], [0.02, 0.02]);
    const cloth = (c: Ctx) => {
      c.moveTo(0.06, -0.3);
      c.lineTo(1.12, -0.3);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(1.12 - (i + 0.5) * 0.177, -0.08, 1.12 - (i + 1) * 0.177, -0.15);
      c.closePath();
    };
    pen.form(cream, cloth);
    pen.clip(cloth, () => {
      for (let i = 0; i < 7; i++) pen.flat(withAlpha(red, 0.8), 0.06 + i * 0.16, -0.32, 0.07, 0.3);
      pen.flat(withAlpha(red, 0.5), 0, -0.24, 1.2, 0.055);
    });
    pen.at(0.64, -0.3, 1, (p) => drawCake(p, paints, 0.36));
    for (const [i, x] of [0.2, 1.0].entries()) {
      pen.form(withAlpha(ring(paints.colors, face + i), 0.85), (c) => {
        c.moveTo(x - 0.045, -0.44);
        c.lineTo(x + 0.045, -0.44);
        c.lineTo(x + 0.03, -0.3);
        c.lineTo(x - 0.03, -0.3);
        c.closePath();
      });
      pen.line(look.night ? look.pale : look.ink, 0.01, [x, -0.32], [x + 0.03, -0.52]);
    }
    drawArrow(pen, paints, 0.72, -0.53, -0.62, 0.95, 1);
    wobble(pen, lerpColor(look.ink, look.pale, look.night ? 0.8 : 0.3), 0.64, -0.42, 0.26);
  },
  // The dog brings them all back
  (stage) => {
    const { pen, paints, size, face, some, wear, person } = stage;
    const { look } = paints;
    drawTarget(pen, paints, -0.66, 0.54, 0.37 * size, face, 6, some([[0.5, 0.1, -0.2], [-0.1, 0.55, 0.4]]).map(([x, y, turn]) => ({ x, y, turn })));
    pen.disc(paints.shade, 0.24, 0.04, 0.32, 0.05);
    const fur = lerpColor(paints.straw, look.pale, 0.35);
    pen.at(0.2, 0.03, 0.46, (p) => drawDog(p, fur, deep(look, paints.wood, 0.25), paints.red, 'run', (m) => {
      some([-0.3, -0.12, 0.06, 0.24]).forEach((turn, i) => {
        drawArrow(m, paints, 0.0 + Math.cos(turn) * 0.4, Math.sin(turn) * 0.4, turn + Math.PI, 1.9, i);
      });
    }));
    person(0.86, 0.0, 0.52, wear(0, { child: true, hat: 'cap' }), { hip: [-0.02, -0.46], neck: [-0.06, -0.77], hands: [[-0.34, -0.76], [0.12, -0.6]], feet: [[-0.2, -0.02], [0.2, -0.1]], face: -0.8, arms: [-1, 1], legs: [1, 1] }, { mood: 'laugh' });
  },
  // Two of the committee measure
  (stage) => {
    const { pen, paints, size, face, some, wear, person } = stage;
    const { look, straw } = paints;
    const r = 0.42 * size;
    drawTarget(pen, paints, 0.1, 0.6, r, face, 7, some([[0.62, 0.02, 0.5], [-0.3, -0.5, 0.9]]).map(([x, y, turn]) => ({ x, y, turn })));
    pen.line(deep(look, straw, 0.72), 0.036, [0.1, -0.6], [0.1 + r * 0.62, -0.59]);
    pen.line(near(look, 50, 0.8), 0.024, [0.1, -0.6], [0.1 + r * 0.62, -0.59]);
    for (let i = 1; i < 8; i++) pen.line(look.ink, 0.006, [0.1 + (r * 0.62 * i) / 8, -0.608], [0.1 + (r * 0.62 * i) / 8, -0.598]);
    person(-0.6, 0.03, 0.62, wear(0, { child: false, specs: true, cut: 'coat', hat: 'brim' }), { ...BY_HAND, hands: [[0.36, -0.97], [0.3, -0.9]], arms: [-1, 1], neck: [0.06, -0.78] }, { mood: 'calm' });
    person(0.84, 0.03, 0.6, wear(1, { child: false, cut: 'skirt', hat: 'none' }), { ...BY_HAND, face: -0.7, hands: [[-0.16, -0.62], [0.06, -0.6]], arms: [1, 1], nod: -0.05 }, {
      mood: 'smile',
      held: [(p) => {
        p.box(look.pale, -0.1, -0.13, 0.17, 0.2, 0.01);
        for (const y of [-0.09, -0.05, -0.01]) p.line(lerpColor(look.ink, look.pale, 0.3), 0.01, [-0.075, y], [0.02 + y * 0.3, y]);
      }, (p) => p.line(paints.red, 0.02, [-0.05, 0.05], [0.03, -0.09])],
    });
  },
  // A target that walks away
  (stage) => {
    const { pen, paints, size, face, some, wear } = stage;
    const { look, leaf } = paints;
    const r = 0.36 * size;
    const skin = lerpColor(leaf, look.pale, look.night ? 0.3 : 0.35);
    pen.disc(paints.shade, 0.62, 0.03, r * 1.6, 0.07);
    for (const dx of [-0.7, 0.62]) pen.limb(deep(look, skin, 0.24), [[0.62 + dx * r, -0.2], [0.62 + (dx + 0.12) * r, 0]], [0.07, 0.06]);
    pen.limb(skin, [[0.62 + r * 0.9, -0.24], [0.62 + r * 1.36, -0.34], [0.62 + r * 1.62, -0.46]], [0.07, 0.06, 0.06]);
    pen.ball(skin, 0.62 + r * 1.7, -0.5, 0.11, 0.09);
    const line = inkOn(look, skin);
    pen.arc(line, 0.014, 0.62 + r * 1.76, -0.52, 0.022, Math.PI, TAU);
    pen.arc(line, 0.012, 0.62 + r * 1.8, -0.49, 0.04, 0.3, 1.8);
    pen.limb(skin, [[0.62 - r * 1.0, -0.12], [0.62 - r * 1.4, -0.06]], [0.05, 0.012]);
    drawTarget(pen, paints, 0.62, r * 0.9 + 0.06, r, face, 8, some([[-0.45, -0.3, 3.6], [0.3, -0.6, 4.1]]).map(([x, y, turn]) => ({ x, y, turn })), 'none');
    for (const dx of [-0.5, 0.42]) pen.limb(skin, [[0.62 + dx * r, -0.12], [0.62 + (dx - 0.1) * r, 0.02]], [0.07, 0.065]);
    for (const k of [0, 1, 2]) pen.line(withAlpha(look.night ? look.pale : look.ink, 0.45), 0.012, [0.62 - r * (1.5 + (k % 2) * 0.16), -0.2 - k * 0.1], [0.62 - r * (1.9 + (k % 2) * 0.16), -0.2 - k * 0.1]);
    archer(stage, -0.72, 0.02, 0.62, wear(0, { child: false, cut: 'coat', hat: 'beret' }), 0.1, { neck: [0.03, -0.78] }, { mood: 'open' });
    return [[-0.4, -0.52], [0.3, -0.5]];
  },
  // The painter of targets
  (stage) => {
    const { pen, paints, size, face, wear, person } = stage;
    const { look, colors, wood } = paints;
    drawTarget(pen, paints, 0.12, 0.6, 0.43 * size, face, 9, []);
    person(0.86, 0.02, 0.6, wear(0, { child: false, hat: 'scarf', cut: 'trousers', cloth: 0 }), { ...BY_HAND, face: -0.75, hands: [[-0.36, -0.86], [0.12, -0.56]], arms: [1, -1] }, {
      mood: 'smile',
      held: [(p) => {
        p.limb(wood, [[0.06, 0.03], [-0.11, -0.05]], [0.012, 0.014]);
        p.form(ring(colors, face + 9), (c) => c.ellipse(-0.15, -0.07, 0.05, 0.03, 0.4, 0, TAU));
      }, (p) => {
        p.ball(wood, 0.04, 0.03, 0.12, 0.075);
        for (const [i, a] of [3.4, 4.3, 5.2, 6.1].entries()) p.disc(ring(colors, i), ...polar(0.065, a, 0.04, 0.03), 0.024);
      }],
    });
    for (const [i, x] of [-0.62, -0.42].entries()) {
      pen.box(lerpColor(look.ink, look.pale, 0.6), x - 0.08, -0.15, 0.16, 0.17, 0.02);
      pen.ball(ring(colors, face + 9 + i), x, -0.15, 0.08, 0.025);
      pen.form(ring(colors, face + 9 + i), (c) => {
        c.moveTo(x - 0.06, -0.14);
        c.quadraticCurveTo(x - 0.05, -0.04, x - 0.03, -0.05);
        c.quadraticCurveTo(x - 0.01, -0.07, x, -0.13);
        c.closePath();
      }, 0);
    }
    pen.at(-0.86, 0.03, 0.36, (p) => drawCat(p, lerpColor(look.ink, look.pale, look.night ? 0.55 : 0.2), inkOn(look, lerpColor(look.ink, look.pale, look.night ? 0.55 : 0.2)), 'sit'));
  },
  // Seen from behind, with a quiver
  (stage) => {
    const { pen, paints, size, face, some, wear, person } = stage;
    const { look, wood, colors } = paints;
    drawTarget(pen, paints, 0.7, 0.6, 0.4 * size, face, 10, some([[0.0, 0.3, 2.5], [0.36, -0.2, 3.7]]).map(([x, y, turn]) => ({ x, y, turn })), 'bales');
    const quiver = (color: string) => (p: Pen) => p.at(0.0, 0.15, 1, (q) => {
      for (const [i, x] of [-0.03, 0.005, 0.035].entries()) {
        q.line(wood, 0.012, [x, -0.1], [x * 1.4, -0.24]);
        q.poly(ring(colors, i), [[x * 1.4 - 0.02, -0.19], [x * 1.4 - 0.02, -0.27], [x * 1.4 + 0.02, -0.27], [x * 1.4 + 0.02, -0.19]], 0.004);
      }
      q.box(color, -0.055, -0.13, 0.11, 0.28, [0.02, 0.02, 0.05, 0.05]);
      q.flat(light(look, color, 0.45), -0.055, -0.09, 0.11, 0.03);
    }, 0.66);
    const [a, b] = [wear(0, { child: false, cloth: 0 }), wear(1, { child: true })];
    person(-0.8, 0.02, 0.62, a, { ...BY_HAND, face: 0.2, back: true, hands: [[-0.17, -0.5], [0.24, -0.95]], arms: [1, 1] }, { torso: quiver(distinct(a.top, [paints.red, ...colors, look.pale], 90)) });
    person(-0.36, 0.05, 0.5, b, { ...BY_HAND, face: 0.2, back: true, hands: [[-0.2, -0.6], [0.2, -0.6]], arms: [1, -1] }, { torso: quiver(distinct(b.top, [paints.red, ...colors, look.pale], 90)) });
  },
];

/** Flowers, tufts and small targets on sticks */
function drawPlant(pen: Pen, { look, leaf, colors, cream, wood }: Paints, kind: number, tone: number) {
  const bloom = ring(colors, tone);
  if (kind === 0) for (const [dx, h] of [[-0.05, 0.08], [0, 0.12], [0.05, 0.07]]) pen.line(leaf, 0.014, [dx * 0.4, 0], [dx, -h]);
  else if (kind === 1) for (const [dx, h, s] of [[-0.07, 0.13, 1], [0.05, 0.19, 1.15], [0.14, 0.1, 0.8]]) {
    pen.line(leaf, 0.012, [dx * 0.3, 0], [dx, -h]);
    for (let i = 0; i < 6; i++) pen.disc(cream, ...polar(0.03 * s, i * 1.047, dx, -h), 0.018 * s);
    pen.disc(bloom, dx, -h, 0.018 * s);
  } else if (kind === 2) for (const [dx, h] of [[-0.06, 0.12], [0.06, 0.17]]) {
    pen.line(leaf, 0.012, [dx * 0.3, 0], [dx, -h]);
    pen.form(bloom, (c) => {
      c.moveTo(dx - 0.035, -h - 0.045);
      c.lineTo(dx - 0.012, -h - 0.025);
      c.lineTo(dx, -h - 0.055);
      c.lineTo(dx + 0.012, -h - 0.025);
      c.lineTo(dx + 0.035, -h - 0.045);
      c.quadraticCurveTo(dx + 0.035, -h + 0.02, dx, -h + 0.02);
      c.quadraticCurveTo(dx - 0.035, -h + 0.02, dx - 0.035, -h - 0.045);
    }, 0.005);
  } else {
    pen.line(deep(look, wood, 0.2), 0.022, [0, 0], [0, -0.2]);
    [bloom, cream, bloom, cream].forEach((color, i) => pen.ball(color, 0, -0.27, 0.13 - i * 0.034, undefined, 0, i ? 0 : undefined));
  }
}

// scheme-mode: semantic — bg tints the meadow, foregrounds paint rings, feathers and clothes
export const archeryTargetDay: PatternGenerator = {
  name: 'archery-target-day',
  displayName: 'Archery Target Day',
  description:
    'Open day of the archery club: painted straw targets stand on the meadow like suns, rubber-cupped arrows hit a hat, a cake and a cloud, a grandmother never misses, and a mole has turned his hill into a target.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const targetSize = getParam(options, paramDefs, 'targetSize');
    const share = getParam(options, paramDefs, 'arrows');
    const meadow = getParam(options, paramDefs, 'meadow');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.365, 70);
    const [slideX, slideY, firstScene, firstFace, step, firstTone] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const plantAt = forkPlaces(rand);
    const arrowAt = forkPlaces(rand);

    const green = single ? look.brights[0] : near(look, 128, night ? 0.28 : 0.7);
    const grass = lerpColor(green, bg, night ? 0.34 : 0.3);
    const colors = (single ? [lerpColor(ink, pale, 0.12), lerpColor(ink, pale, 0.4), lerpColor(ink, pale, 0.24)] : look.brights).map((color) => (contrastRatio(color, grass) < 1.25 ? toned(look, color, night ? 0.7 : 0.32) : color));
    const paints: Paints = {
      look,
      colors,
      wood: single ? lerpColor(ink, pale, 0.45) : lerpColor(near(look, 28, 0.42), ink, 0.12),
      straw: single ? lerpColor(ink, pale, 0.78) : near(look, 44, 0.72),
      red: single ? lerpColor(ink, pale, night ? 0.5 : 0.1) : near(look, 6, 0.42),
      cream: lerpColor(pale, bg, 0.12),
      grass,
      shade: withAlpha(ink, night ? 0.42 : 0.24),
      leaf: single ? lerpColor(ink, pale, night ? 0.62 : 0.36) : near(look, 135, night ? 0.5 : 0.4),
    };
    if (contrastRatio(paints.cream, ink) < 2) paints.cream = pale;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0095);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.5, 1.12];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.3];

    // The mown meadow in soft waves
    const band = 0.3;
    const roll = (x: number) => Math.sin(x * 0.9 + offX) * 0.09 + Math.sin(x * 0.37 + 2) * 0.12;
    const light1 = lerpColor(grass, night ? pale : bg, night ? 0.07 : 0.2 + meadow * 0.16);
    pen.flat(grass, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let i = Math.floor((-halfY - offY) / band / 2) - 1; i * band * 2 + offY < halfY + 0.4; i++) {
      const y = i * band * 2 + offY;
      pen.form(light1, (c) => {
        for (let x = -halfX - 0.2; x <= halfX + 0.2; x += 0.2) c.lineTo(x, y + roll(x));
        for (let x = halfX + 0.2; x >= -halfX - 0.2; x -= 0.2) c.lineTo(x, y + band + roll(x));
        c.closePath();
      }, 0);
    }

    const stride = pick([1, 5, 7, 11], step);
    const [top, bottom] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY + 1.2 - offY) / down)];
    for (let row = top; row <= bottom; row++) {
      const ground = offY + row * down;
      const shift = offX + wrapIndex(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - 1.4 - shift) / across), Math.ceil((halfX + 1.4 - shift) / across)];
      // Plants behind and between
      for (let i = Math.floor((-halfX - 0.3) / 0.29); i * 0.29 < halfX + 0.3; i++) {
        const [there, dx, dy, kind, tone, size] = rolls(plantAt(row, i), 6);
        const x = i * 0.29 + dx * 0.26;
        const y = ground - 0.72 + dy * 0.62;
        if (there < meadow * 0.86) pen.at(x, y + roll(x), 0.85 + size * 0.4, (p) => drawPlant(p, paints, kind < 0.42 ? 0 : kind < 0.72 ? 1 : 2, Math.floor(tone * 7)));
      }
      for (let col = from; col <= to; col++) {
        const [dx, dy, turn] = rolls(placeAt(row, col), 3);
        const [bx, by] = [shift + (col + 0.5) * across, ground - 0.46];
        const [mini, tone] = rolls(plantAt(row, col, 7), 2);
        if (mini < 0.4 + meadow * 0.4) pen.at(bx + (dx - 0.5) * 0.4, by + dy * 0.2, 1.1, (p) => drawPlant(p, paints, 3, Math.floor(tone * 7)));
        const serial = col + row * 5;
        const scene = ring(SCENES, serial * stride + Math.floor(firstScene * SCENES.length));
        const arrowRand = rolls(arrowAt(row, col), 8);
        pen.at(shift + col * across, ground + dy * 0.08, 1, (spot) => {
          const stage: Stage = {
            pen: spot,
            paints: { ...paints, colors: colors.map((_, i) => ring(colors, i + serial + Math.floor(firstTone * 7))) },
            size: targetSize,
            face: wrapIndex(serial * 3 + Math.floor(firstFace * 8), 8),
            some: (list) => list.filter((_, i) => i === 0 ? share > 0.25 : arrowRand[i % 8] < share * 1.15),
            wear: (k, change) => wearOf(look, crowdAt(row, col, k), grass, change, colors),
            person: (x, y, size, wear, pose, extra, mirror = false) => {
              spot.disc(paints.shade, x + 0.02, y + 0.01, 0.13 * size * 1.5, 0.05 * size);
              spot.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);
            },
          };
          const path = scene(stage);
          if (path && share > 0.25 + arrowRand[7] * 0.4) flight(stage, path[0], path[1], 0.36, 0.5 + arrowRand[6] * 0.3, serial);
        }, 0, turn < 0.5);
      }
    }
    ctx.restore();
  },
};
