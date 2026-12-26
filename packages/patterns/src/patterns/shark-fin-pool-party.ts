import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'finSize', label: 'Fin Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'party', label: 'Party', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'water', label: 'Water', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Every place in the water holds one triangle, about one unit high, on y = 0 ─────────

interface Spot {
  pen: Pen;
  look: Look;
  colors: string[];
  serial: number;
  shark: string;
  belly: string;
  foam: string;
  party: number;
  wear: (k: number, change?: Partial<Wear>) => Wear;
}
const finPath = (c: Ctx) => {
  c.moveTo(-0.52, 0.02);
  c.bezierCurveTo(-0.34, -0.36, -0.16, -0.82, 0.24, -1.0);
  c.bezierCurveTo(0.2, -0.66, 0.24, -0.3, 0.46, 0.02);
  c.closePath();
};
const ripple = ({ pen, foam }: Spot, r: number, front = true, x = 0) => {
  for (const [k, w] of [[1, 0.045], [1.28, 0.03]]) pen.stroke(withAlpha(foam, k > 1 ? 0.7 : 1), w, (c) => c.ellipse(x, 0.03, r * k, r * 0.2 * k, 0, front ? 0.1 : Math.PI, front ? Math.PI - 0.1 : TAU));
};
function drawFin({ pen, look, shark }: Spot) {
  pen.form(shark, finPath);
  pen.clip(finPath, () => {
    pen.form(light(look, shark, 0.2), (c) => {
      c.moveTo(-0.5, 0);
      c.bezierCurveTo(-0.32, -0.36, -0.14, -0.82, 0.24, -1.0);
      c.bezierCurveTo(-0.02, -0.72, -0.16, -0.4, -0.28, 0.02);
      c.closePath();
    }, 0);
    for (const y of [-0.24, -0.38, -0.52]) pen.line(deep(look, shark, 0.35), 0.03, [0.12 - y * 0.02, y], [0.34 + y * 0.14, y + 0.05]);
  });
}
const partyHat = (pen: Pen, color: string, mark: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  const cone: readonly Dot[] = [[-0.46, 0], [0, -1], [0.46, 0]];
  p.poly(color, cone);
  p.clip((c) => cone.forEach((dot) => c.lineTo(...dot)), () => {
    for (const k of [-0.16, -0.5, -0.84]) p.line(mark, 0.13, [-0.6, k + 0.1], [0.6, k - 0.1]);
  });
  p.ball(light(p.look, mark, 0.2), 0, -1, 0.13);
}, turn);

/** A friendly shark at the surface, its head on the right */
function drawShark(spot: Spot, more: { hat?: boolean; held?: (pen: Pen) => void; ring?: string; mood?: 'smile' | 'laugh' | 'blow' }) {
  const { pen, look, shark, belly, colors, serial } = spot;
  const { hat, held, ring: tube, mood = 'smile' } = more;
  pen.poly(shark, [[-0.98, 0.02], [-1.12, -0.38], [-0.86, -0.22], [-0.72, 0.02]]);
  drawFin(spot);
  const body: readonly Dot[] = [[-0.66, 0.06], [-0.4, -0.16], [0.02, -0.24], [0.34, -0.36], [0.56, -0.6], [0.86, -0.64], [1.12, -0.48], [1.08, -0.32], [0.86, -0.18], [0.72, 0.06], [0, 0.1]];
  pen.blob(shark, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.blob(belly, [[1.2, -0.36], [0.92, -0.32], [0.62, -0.28], [0.42, -0.08], [0.34, 0.2], [0.9, 0.2], [1.2, 0]], 0);
    for (const x of [0.2, 0.28, 0.36]) pen.arc(deep(look, shark, 0.45), 0.028, x - 0.1, -0.12, 0.16, -0.6, 0.5);
  });
  const line = look.ink;
  if (mood === 'blow') pen.disc(line, 0.96, -0.3, 0.05, 0.045);
  else {
    const mouth = (c: Ctx) => {
      c.moveTo(0.58, -0.3);
      c.quadraticCurveTo(0.84, -0.22, 1.02, -0.36);
      c.quadraticCurveTo(0.88, mood === 'laugh' ? 0.02 : -0.1, 0.58, -0.3);
      c.closePath();
    };
    pen.form(line, mouth, 0);
    pen.clip(mouth, () => {
      for (let i = 0; i < 5; i++) pen.facet(look.pale, [0.6 + i * 0.09, -0.32], [0.69 + i * 0.09, -0.34], [0.65 + i * 0.09, -0.21]);
    });
  }
  pen.disc(look.pale, 0.72, -0.46, 0.075);
  pen.disc(line, 0.735, -0.455, 0.042, 0.05);
  pen.disc(near(look, 0, 0.6), 0.57, -0.36, 0.055, 0.036);
  if (hat) partyHat(pen, ring(colors, serial), look.pale, 0.62, -0.62, 0.36, -0.16);
  if (tube) {
    pen.limb(tube, [[-0.6, -0.02], [-0.2, 0.08], [0.3, 0.08], [0.78, -0.02]], [0.13, 0.14, 0.14, 0.13]);
    for (const x of [-0.42, -0.06, 0.3, 0.64]) pen.limb(look.pale, [[x, -0.05 - Math.abs(x) * 0.02], [x + 0.03, 0.17 - Math.abs(x) * 0.1]], [0.045, 0.045], 0);
  }
  if (held) {
    pen.limb(shark, [[0.32, 0.02], [0.52, 0.02], [0.86, -0.08]], [0.1, 0.1, 0.05]);
    pen.at(0.92, -0.12, 1, held);
  }
  ripple(spot, 0.78, true, 0.05);
}

/** Someone in the water up to the hips. The body stands behind the ripple. */
function bather(spot: Spot, k: number, x: number, pose: Pose, extra: Extras = {}, change: Partial<Wear> = {}, size = 1, depth = 0.42) {
  const { pen } = spot;
  const wear = spot.wear(k, change);
  const s = size * (wear.child ? 0.82 : 1);
  pen.clip((c) => c.rect(-2, -3, 4, 3.05), () => pen.at(x, depth * s, s, (p) => drawPerson(p, wear, pose, extra)));
}

const TRIANGLES: readonly ((spot: Spot) => void)[] = [
  (spot) => { // only a fin, for now
    drawFin(spot);
    ripple(spot, 0.62);
  },
  (spot) => { // may I come too? With flowers
    const { look, colors, serial } = spot;
    drawShark(spot, { held: (p) => {
      for (const [dx, dy, k] of [[-0.1, -0.3, 0], [0.06, -0.4, 1], [0.2, -0.28, 2]]) {
        p.line(near(look, 130, 0.42), 0.03, [0.02, 0], [dx, dy]);
        for (let i = 0; i < 5; i++) p.disc(ring(colors, serial + k), ...polar(0.06, i * 1.257, dx, dy), 0.05);
        p.disc(look.pale, dx, dy, 0.034);
      }
      p.poly(look.pale, [[-0.09, -0.16], [0.15, -0.16], [0.03, 0.08]]);
    } });
  },
  (spot) => { // a boy with a fin on his back
    const { pen, look, shark } = spot;
    const wear = spot.wear(0, { child: true, hat: 'none', beard: 0, style: 0 });
    pen.at(0.06, -0.06, 0.78, (p) => {
      p.form(shark, finPath);
      for (const y of [-0.3, -0.46]) p.line(deep(look, shark, 0.35), 0.03, [0.12, y], [0.3, y + 0.05]);
    });
    pen.limb(wear.skin, [[-0.46, -0.02], [-0.86, -0.08], [-1.0, -0.2]], [0.075, 0.055, 0.04]);
    pen.limb(wear.top, [[-0.5, -0.02], [0.1, -0.1], [0.42, -0.16]], [0.11, 0.14, 0.13]);
    pen.line(look.pale, 0.05, [-0.1, -0.22], [-0.04, 0.06]);
    pen.limb(wear.skin, [[0.4, -0.12], [0.72, -0.06], [1.0, -0.14]], [0.055, 0.05, 0.045]);
    pen.at(0.58, -0.36, 0.2, (p) => drawHead(p, wear, 0.6, false, 'laugh'));
    ripple(spot, 0.8);
  },
  (spot) => { // a paper hat for the whole head
    const { look, colors, serial } = spot;
    bather(spot, 0, 0, posed({ hands: [[-0.36, -0.56], [0.36, -0.56]], arms: [1, -1] }), { mood: 'smile', hat: (h) => {
      const sheet = lerpColor(look.pale, ring(colors, serial), 0.14);
      h.poly(sheet, [[-2.0, -0.42], [0, -3.3], [2.0, -0.42]]);
      h.poly(light(look, sheet, 0.4), [[-2.1, -0.4], [-1.86, -1.0], [1.86, -1.0], [2.1, -0.4]]);
      h.line(deep(look, sheet, 0.3), 0.07, [0, -3.2], [0, -1.02]);
      h.form(ring(colors, serial + 1), (c) => starPath(c, 0, -1.7, 0.42), 0);
    } }, { hat: 'none' }, 1.5, 0.6);
    ripple(spot, 0.5);
  },
  (spot) => drawShark(spot, { hat: true, mood: 'laugh', held: (p) => { // brings a present
    const color = ring(spot.colors, spot.serial + 2);
    p.box(color, -0.12, -0.24, 0.28, 0.24, 0.02);
    p.line(spot.look.pale, 0.05, [0.02, -0.23], [0.02, -0.01]);
    for (const s of [-1, 1]) p.ball(spot.look.pale, 0.02 + s * 0.06, -0.29, 0.06, 0.04, s * 0.5);
  } }),
  (spot) => { // a sandwich as large as a person
    const { pen, look, colors, serial } = spot;
    const [bread, crust] = [lerpColor(near(look, 40, 0.8), look.pale, 0.55), near(look, 30, 0.48)];
    pen.ball(ring(colors, serial), 0, -0.02, 0.78, 0.15);
    pen.ball(light(look, ring(colors, serial), 0.5), 0, -0.05, 0.62, 0.09);
    pen.poly(crust, [[-0.56, -0.08], [0.06, -1.02], [0.6, -0.08]]);
    pen.poly(bread, [[-0.42, -0.14], [0.06, -0.88], [0.47, -0.14]], 0);
    for (const [dy, color] of [[0, near(look, 130, 0.55)], [0.055, near(look, 6, 0.5)], [0.11, near(look, 46, 0.76)]] as const) pen.line(color, 0.05, [0.12 + dy * 0.4, -1.0 + dy], [0.66 - dy * 0.3, -0.1 + dy * 0.3]);
    for (const [x, y] of [[-0.12, -0.3], [0.08, -0.48], [0.2, -0.26], [0.04, -0.68]]) pen.disc(deep(look, bread, 0.2), x, y, 0.028, 0.02);
    bather(spot, 0, -0.72, posed({ hands: [[0.1, -0.62], [0.26, -0.74]], face: 0.7, arms: [1, 1] }), { mood: 'open' }, {}, 1.2, 0.56);
    ripple(spot, 0.82, true, -0.06);
  },
  (spot) => { // a tent on a raft, and someone at home
    const { pen, look, colors, serial } = spot;
    const color = ring(colors, serial);
    for (const [k, y] of [-0.02, 0.05].entries()) pen.limb(near(look, 30, k ? 0.42 : 0.5), [[-0.76, y], [0.76, y]], [0.05, 0.05]);
    const side: readonly Dot[] = [[-0.62, -0.06], [0, -1.02], [0.62, -0.06]];
    pen.poly(color, side);
    pen.clip((c) => side.forEach((dot) => c.lineTo(...dot)), () => {
      for (const x of [-0.75, -0.45, -0.15, 0.15, 0.45, 0.75]) pen.facet(light(look, color, 0.7), [0, -1.04], [x - 0.075, 0], [x + 0.075, 0]);
    });
    pen.poly(deep(look, color, 0.7), [[-0.26, -0.06], [0, -0.74], [0.26, -0.06]]);
    pen.at(0, -0.24, 0.16, (p) => drawHead(p, spot.wear(0, { hat: 'none' }), 0, false, 'smile'));
    for (const s of [-1, 1]) pen.poly(light(look, color, 0.4), [[0, -0.76], [s * 0.28, -0.06], [s * 0.4, -0.06]]);
    ripple(spot, 0.82);
  },
  (spot) => { // stands in line with the others, a swimming ring around the middle
    drawShark(spot, { ring: ring(spot.colors, spot.serial + 1), mood: 'laugh', hat: spot.party > 0.6 });
  },
  (spot) => { // the head is under water, the legs make the triangle
    const { pen, look } = spot;
    const wear = spot.wear(0);
    for (const s of [-1, 1]) {
      pen.limb(wear.skin, [[s * 0.3, 0.02], [s * 0.18, -0.42], [s * 0.05, -0.86]], [0.085, 0.07, 0.05]);
      pen.limb(wear.skin, [[s * 0.05, -0.88], [s * 0.17, -0.97]], [0.045, 0.03]);
    }
    pen.limb(wear.top, [[-0.32, 0.03], [0.32, 0.03]], [0.12, 0.12]);
    pen.clip((c) => c.rect(-1, 0.05, 2, 0.4), () => pen.disc(withAlpha(look.ink, 0.12), 0, 0.1, 0.4, 0.1));
    ripple(spot, 0.52);
  },
  (spot) => { // a slice of melon for two
    const { look } = spot;
    bather(spot, 0, 0, posed({ hands: [[-0.3, -0.96], [0.3, -0.96]], arms: [1, -1] }), { mood: 'laugh', hat: (h) => h.at(0, -1.25, 1, (q) => {
      const slice: readonly Dot[] = [[-2.3, 0], [0, -3.0], [2.3, 0], [1.2, 0.5], [0, 0.66], [-1.2, 0.5]];
      q.poly(near(look, 130, 0.42), slice);
      q.poly(look.pale, slice.map(([x, y]): Dot => [x * 0.9, y * 0.88 - 0.1]), 0);
      q.poly(near(look, 4, 0.52), slice.map(([x, y]): Dot => [x * 0.82, y * 0.8 - 0.18]), 0);
      for (const [x, y] of [[0, -1.6], [-0.56, -0.86], [0.56, -0.86], [0, -0.5], [-1.1, -0.2], [1.1, -0.2]]) q.disc(look.ink, x, y, 0.1, 0.16);
    }) }, { child: true, hat: 'none' }, 1.75, 0.6);
    ripple(spot, 0.5);
  },
  (spot) => drawShark(spot, { mood: 'blow', held: (p) => { // knows how to blow the paper snake
    const color = ring(spot.colors, spot.serial + 3);
    p.limb(color, [[0.06, -0.15], [0.34, -0.2]], [0.03, 0.045]);
    p.curve(color, 0.05, Array.from({ length: 12 }, (_, i): Dot => polar(0.12 - i * 0.009, 1.57 - i * 0.6, 0.38, -0.32)));
  }, hat: spot.party > 0.4 }),
  (spot) => { // a parasol keeps the sun off a floating bed
    const { pen, look, colors, serial } = spot;
    const color = ring(colors, serial + 1);
    pen.limb(ring(colors, serial), [[-0.78, 0.0], [0.78, 0.0]], [0.09, 0.09]);
    for (let i = -4; i < 5; i++) pen.line(light(look, ring(colors, serial), 0.6), 0.035, [i * 0.17, -0.07], [i * 0.17, 0.07]);
    const wear = spot.wear(0, { style: 1 });
    pen.limb(wear.skin, [[0.1, -0.12], [0.42, -0.26], [0.72, -0.1]], [0.06, 0.05, 0.035]);
    pen.limb(wear.top, [[-0.34, -0.17], [0.14, -0.14]], [0.09, 0.095]);
    pen.limb(wear.skin, [[-0.28, -0.18], [-0.06, -0.26], [0.1, -0.18]], [0.035, 0.03, 0.028]);
    pen.at(-0.56, -0.26, 0.16, (p) => drawHead(p, wear, 0.2, false, 'closed'), -0.5);
    pen.line(look.pale, 0.05, [0.06, -0.06], [0.06, -1.08]);
    const shade: readonly Dot[] = [[-0.66, -0.52], [0.06, -1.06], [0.78, -0.52]];
    pen.poly(color, shade);
    for (const k of [-1, 1]) pen.facet(light(look, color, 0.65), [0.06, -1.05], [0.06 + k * 0.14, -0.53], [0.06 + k * 0.42, -0.53]);
    ripple(spot, 0.84);
  },
  (spot) => { // a duck that came as a party hat
    const { pen, look, colors, serial } = spot;
    const yellow = near(look, 46, 0.76);
    pen.blob(yellow, [[-0.56, -0.3], [-0.3, -0.24], [0.06, -0.32], [0.4, -0.18], [0.4, 0.04], [-0.3, 0.06], [-0.48, -0.1]]);
    pen.blob(deep(look, yellow, 0.15), [[-0.3, -0.2], [0.04, -0.22], [0.16, -0.08], [-0.1, 0]]);
    pen.ball(yellow, 0.26, -0.46, 0.23);
    pen.poly(near(look, 14, 0.52), [[0.44, -0.5], [0.72, -0.42], [0.44, -0.34]]);
    pen.disc(look.ink, 0.34, -0.5, 0.034, 0.042);
    partyHat(pen, ring(colors, serial), look.pale, 0.22, -0.64, 0.5, -0.1);
    ripple(spot, 0.56);
  },
  (spot) => { // a ball goes from nose to nose
    const { pen, look, colors, serial } = spot;
    drawShark(spot, { mood: 'smile' });
    pen.at(1.0, -0.82, 0.21, (p) => {
      p.ball(look.pale, 0, 0, 1);
      p.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
        for (let i = 0; i < 3; i++) p.form(ring(colors, serial + i), (c) => {
          c.moveTo(-0.2, -0.3);
          c.arc(-0.2, -0.3, 1.8, i * 2.09, i * 2.09 + 1.05);
          c.closePath();
        }, 0);
      });
    }, 0.4);
  },
  (spot) => { // a small boat with a large sail
    const { pen, look, colors, serial } = spot;
    const color = ring(colors, serial + 2);
    pen.line(look.pale, 0.05, [0.02, -0.1], [0.02, -1.08]);
    pen.poly(color, [[0.07, -1.04], [0.62, -0.26], [0.07, -0.26]]);
    pen.poly(look.pale, [[-0.04, -0.9], [-0.44, -0.26], [-0.04, -0.26]]);
    pen.form(light(look, color, 0.2), (c) => c.arc(0.24, -0.46, 0.08, 0, TAU), 0);
    pen.at(-0.3, -0.36, 0.17, (p) => drawHead(p, spot.wear(0, { child: true, beard: 0, hat: 'sailor', cap: look.pale }), 0.4, false, 'smile'));
    pen.poly(ring(colors, serial), [[-0.74, -0.24], [0.74, -0.24], [0.5, 0.06], [-0.5, 0.06]]);
    pen.line(look.pale, 0.05, [-0.66, -0.16], [0.66, -0.16]);
    ripple(spot, 0.7);
  },
  (spot) => { // hand in fin
    const { pen, colors, serial } = spot;
    drawShark(spot, { hat: true, held: (p) => p.limb(spot.shark, [[-0.06, 0.02], [0.1, -0.12], [0.18, -0.28]], [0.05, 0.06, 0.04]) });
    bather(spot, 0, 1.42, posed({ hands: [[-0.27, -0.76], [0.2, -0.56]], face: -0.5, arms: [1, -1] }), { mood: 'laugh' }, { child: true }, 1.45, 0.56);
    ripple(spot, 0.3, true, 1.42);
    note(pen, ring(colors, serial + 1), 1.02, -0.94, 0.2);
  },
  (spot) => { // a book like a roof
    const { pen, look, colors, serial } = spot;
    bather(spot, 0, 0, posed({ hands: [[-0.3, -0.95], [0.3, -0.95]], arms: [1, -1] }), { mood: 'closed', hat: (h) => h.at(0, -0.72, 1, (q) => {
      const cover = ring(colors, serial);
      q.poly(cover, [[-2.0, 0.24], [0, -2.2], [2.0, 0.24], [1.72, 0.44], [0, -1.6], [-1.72, 0.44]]);
      q.poly(look.pale, [[-1.62, 0.36], [0, -1.62], [1.62, 0.36], [1.5, 0.5], [0, -1.2], [-1.5, 0.5]]);
    }) }, { hat: 'none', style: 6 }, 1.5, 0.6);
    pen.limb(ring(colors, serial + 1), [[-0.46, -0.02], [0, 0.07], [0.46, -0.02]], [0.12, 0.13, 0.12]);
    for (const x of [-0.26, 0.0, 0.26]) pen.line(look.pale, 0.06, [x, -0.04], [x + 0.02, 0.15 - Math.abs(x) * 0.2]);
    ripple(spot, 0.56);
  },
  (spot) => { // the very old shark in the pool for children
    const { pen, look, colors, serial, shark, belly } = spot;
    const old = lerpColor(shark, look.pale, 0.3);
    pen.at(-0.06, -0.12, 0.96, (p) => {
      p.form(old, finPath);
      p.line(deep(look, old, 0.4), 0.03, [0.1, -0.5], [0.3, -0.46]);
    }, -0.24);
    const body: readonly Dot[] = [[-0.34, 0.0], [-0.36, -0.4], [-0.2, -0.76], [0.1, -0.9], [0.4, -0.74], [0.52, -0.4], [0.48, 0.0]];
    pen.blob(old, body);
    pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, 0.1, -0.2, 0.32, 0.34));
    for (const s of [-1, 1]) {
      const x = 0.1 + s * 0.16;
      pen.arc(look.ink, 0.03, x, -0.64, 0.05, 0.2, Math.PI - 0.2);
      pen.form(withAlpha(near(look, 200, 0.6), 0.4), (c) => c.arc(x, -0.62, 0.115, 0, TAU), 0.02, near(look, 8, 0.46));
      pen.limb(look.pale, [[0.1 + s * 0.02, -0.46], [0.1 + s * 0.16, -0.43], [0.1 + s * 0.28, -0.5]], [0.04, 0.045, 0.015]);
    }
    pen.arc(look.ink, 0.03, 0.1, -0.46, 0.16, 0.3, Math.PI - 0.3);
    pen.at(0.1, -0.7, 0.24, (p) => drawHat(p, 'straw', near(look, 46, 0.78), 0, false));
    const tub = ring(colors, serial);
    pen.limb(shark, [[0.42, -0.24], [0.62, -0.18], [0.74, -0.34]], [0.075, 0.065, 0.05]);
    pen.poly(withAlpha(look.pale, 0.9), [[0.66, -0.58], [0.92, -0.58], [0.86, -0.28], [0.72, -0.28]]);
    pen.facet(near(look, 20, 0.6), [0.68, -0.48], [0.9, -0.48], [0.855, -0.3], [0.725, -0.3]);
    pen.line(ring(colors, serial + 2), 0.03, [0.78, -0.4], [0.7, -0.76]);
    pen.poly(ring(colors, serial + 1), [[0.74, -0.64], [0.9, -0.82], [1.02, -0.62]]);
    pen.limb(tub, [[-0.66, -0.06], [0.06, 0.04], [0.8, -0.06]], [0.14, 0.15, 0.14]);
    for (const x of [-0.5, -0.22, 0.08, 0.38, 0.66]) pen.limb(look.pale, [[x, -0.15 + Math.abs(x - 0.06) * -0.02], [x + 0.02, 0.12 - Math.abs(x - 0.06) * 0.12]], [0.045, 0.045], 0);
    ripple(spot, 0.86, true, 0.06);
  },
];
/** The order in the water: fins that all look alike, and between them everything else */
const ORDER = [0, 1, 3, 0, 7, 5, 2, 0, 4, 9, 6, 13, 8, 0, 17, 11, 15, 12, 0, 10, 16, 1, 14, 0, 4, 3, 7, 2, 9];

const ACROSS = 2.02;
const DOWN = 1.28;
/** Rows of water between two edges of the pool */
const ROWS = 3;
const DECK = 1.5;

// scheme-mode: semantic — bg decides day or night, foregrounds colour the water, the party and the bathing suits
export const sharkFinPoolParty: PatternGenerator = {
  name: 'shark-fin-pool-party',
  displayName: 'Shark Fin Pool Party',
  description:
    'A pool party with triangles in the water: some are sharks who only want to be invited, others are paper hats, a sandwich, a tent or a boy with a fin on his back, and a very old shark sits in the small pool with a drink.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const finSize = getParam(options, paramDefs, 'finSize');
    const party = getParam(options, paramDefs, 'party');
    const waves = getParam(options, paramDefs, 'water');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.176, 44);
    const [slideX, slideY, first, firstTone, step] = rolls(forkRand(rand), 5);
    const spotAt = forkPlaces(rand);
    const deckAt = forkPlaces(rand);

    const water = single ? lerpColor(ink, pale, night ? 0.24 : 0.7) : toned(look, lerpColor(near(look, 200, 0.5), near(look, 160, 0.5), 0.4), night ? 0.3 : 0.62);
    const shark = single ? lerpColor(ink, pale, night ? 0.62 : 0.2) : toned(look, lerpColor(near(look, 215, 0.3), ink, 0.3), night ? 0.52 : 0.24);
    const foam = lerpColor(water, pale, night ? 0.6 : 0.8);
    const bright = look.brights.filter((color) => contrastRatio(color, water) > 1.25);
    const colors = bright.length > 1 ? bright : [...look.brights, pale];
    const tile = single ? lerpColor(ink, pale, night ? 0.4 : 0.92) : lerpColor(pale, near(look, 30, 0.7), night ? 0.5 : 0.16);
    const deck = night && !single ? lerpColor(ink, near(look, 285, 0.6), 0.5) : night ? deep(look, tile, 0.4) : tile;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0115);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const round = ROWS * DOWN + DECK + 0.12;
    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * round];

    // Water: a mosaic of flat triangles, with threads of light
    pen.flat(water, -halfX, -halfY, halfX * 2, halfY * 2);
    const [low, high] = [deep(look, water, 0.05 + waves * 0.08), lerpColor(water, pale, 0.04 + waves * 0.12)];
    const [tw, th] = [ACROSS / 4, DOWN / 2];
    for (let j = Math.floor((-halfY - offY) / th) - 1; j * th + offY < halfY; j++) for (let i = Math.floor((-halfX - offX) / tw) - 2; i * tw + offX < halfX + tw; i++) {
      const [x, y] = [offX + (i + wrapIndex(j, 2) * 0.5) * tw, offY + j * th];
      pen.facet(wrapIndex(i + j, 3) ? low : high, [x, y + th], [x + tw / 2, y], [x + tw, y + th]);
    }
    if (waves > 0.3) for (let j = Math.floor((-halfY - offY) / th) - 1; j * th + offY < halfY; j++) {
      pen.stroke(withAlpha(pale, 0.1 + waves * 0.34), 0.026, (c) => {
        for (let i = Math.floor(-halfX / 0.9) - 1; i * 0.9 < halfX + 1; i++) {
          const [x, y] = [offX + i * 0.9 + wrapIndex(j, 3) * 0.3, offY + (j + 0.5) * th];
          c.moveTo(x, y);
          c.quadraticCurveTo(x + 0.12, y - 0.08, x + 0.24, y);
          c.quadraticCurveTo(x + 0.36, y + 0.08, x + 0.48, y);
        }
      });
    }

    const stride = pick([7, 11, 13], step);
    const wearFor = (own: Rand, behind: string) => (change: Partial<Wear> = {}) => {
      const top = pick(colors, own());
      const suit = wearOf(look, own, behind, { cut: 'shorts', sleeve: own() < 0.3 ? 0.42 : 0, hat: pick<Hat>(['none', 'band', 'none', 'cap', 'party', 'none', 'scarf'], own()), ...change }, colors);
      const whole = own() < 0.7;
      const shown = change.top ?? distinct(suit.skin, [top, suit.top, ...colors, pale], 80);
      return { ...suit, top: shown, low: whole ? shown : distinct(suit.skin, [suit.low, ink], 60), trim: distinct(shown, [suit.trim, pale], 80), shoe: suit.skin };
    };
    const rows: { y: number; row: number }[] = [];
    const [b0, b1] = [Math.floor((-halfY - offY) / round) - 1, Math.ceil((halfY - offY) / round)];
    for (let band = b0; band <= b1; band++) {
      const top = offY + band * round;
      if (top > halfY + 2 || top + round < -halfY - 1) continue;
      // The edge of the pool: tiles, a step, and everybody who is not in the water
      pen.flat(deck, -halfX, top, halfX * 2, DECK);
      const joint = deep(look, deck, 0.16);
      for (let i = Math.floor((-halfX - offX) / 0.5) - 1; i * 0.5 + offX < halfX; i++) for (const j of [0, 1, 2]) {
        const x = offX + i * 0.5;
        if (wrapIndex(i + j, 2)) pen.facet(lerpColor(deck, look.single ? ink : near(look, 200, 0.5), 0.16), [x, top + j * 0.5], [x + 0.5, top + j * 0.5], [x, top + j * 0.5 + 0.5]);
        pen.line(joint, 0.014, [x, top + j * 0.5], [x + 0.5, top + j * 0.5]);
      }
      for (const [y, h, color] of [[top - 0.06, 0.12, foam], [top + DECK - 0.1, 0.16, foam], [top + DECK + 0.06, 0.14, deep(look, water, 0.4)]] as const) pen.box(color, -halfX - 0.2, y, halfX * 2 + 0.4, h, 0);
      for (let i = Math.floor((-halfX - offX) / 0.26) - 1; i * 0.26 + offX < halfX; i++) pen.flat(ring(colors, wrapIndex(i, 2) + band), offX + i * 0.26, top + DECK + 0.085, 0.15, 0.09);
      const [c0, c1] = [Math.floor((-halfX - offX) / ACROSS) - 1, Math.ceil((halfX - offX) / ACROSS) + 1];
      for (let col = c0; col <= c1; col++) {
        const own = rolls(deckAt(band, col), 4);
        const x = offX + (col + 0.5) * ACROSS;
        const y = top + DECK - 0.2;
        const serial = col * 3 + band * 2 + Math.floor(firstTone * 7);
        const guest = (k: number, dx: number, dy: number, pose: Pose, extra?: Extras, change?: Partial<Wear>, size = 1) => {
          const wear = wearFor(deckAt(band, col, k + 1), deck)(change);
          const s = size * (wear.child ? 0.8 : 1);
          pen.disc(withAlpha(ink, 0.22), x + dx + 0.03, y + dy + 0.01, 0.2 * s, 0.05);
          pen.at(x + dx, y + dy, s, (p) => drawPerson(p, wear, pose, extra));
        };
        const color = ring(colors, serial);
        const kind = wrapIndex(col + band * 2 + Math.floor(first * 5), 5);
        const towel = (dx: number, dy: number, w: number, tone: string) => pen.at(x + dx, y + dy, 1, (p) => {
          const cloth: readonly Dot[] = [[-w / 2, -0.2], [w / 2, -0.2], [w / 2 + 0.12, 0.14], [-w / 2 + 0.12, 0.14]];
          p.poly(tone, cloth);
          p.clip((c) => cloth.forEach((dot) => c.lineTo(...dot)), () => {
            for (let i = -4; i < 5; i++) p.facet(light(look, tone, 0.65), [i * 0.24 - 0.1, 0.2], [i * 0.24, -0.24], [i * 0.24 + 0.1, 0.2]);
          });
        });
        if (kind === 0) { // a table with sandwiches in triangles
          guest(0, -0.62, -0.16, posed({ hands: [[-0.12, -0.44], [0.26, -0.6]], face: 0.5, arms: [1, -1] }), { mood: 'open' });
          guest(1, 0.66, -0.14, posed({ hands: [[-0.26, -0.72], [0.12, -0.44]], face: -0.5, arms: [1, -1] }), { mood: 'smile', held: [(p) => p.poly(lerpColor(near(look, 40, 0.8), pale, 0.4), [[-0.09, 0.02], [0, -0.15], [0.09, 0.02]]), null] });
          for (const s of [-1, 1]) pen.limb(near(look, 30, 0.42), [[x + s * 0.32, y - 0.38], [x + s * 0.36, y + 0.04]], [0.03, 0.03]);
          pen.box(color, x - 0.46, y - 0.46, 0.92, 0.14, 0.03);
          for (let i = 0; i < 5; i++) pen.facet(light(look, color, 0.65), [x - 0.44 + i * 0.18, y - 0.32], [x - 0.35 + i * 0.18, y - 0.45], [x - 0.26 + i * 0.18, y - 0.32]);
          for (const [i, [dx, dy]] of [[-0.24, 0], [0.0, 0], [0.24, 0], [-0.12, -0.17], [0.12, -0.17], [0, -0.34]].entries()) pen.poly(i % 2 ? near(look, 40, 0.72) : lerpColor(near(look, 40, 0.8), pale, 0.5), [[x + dx - 0.12, y - 0.47 + dy], [x + dx, y - 0.65 + dy], [x + dx + 0.12, y - 0.47 + dy]]);
        } else if (kind === 1) { // two dance
          guest(0, -0.34, 0, posed({ hands: [[-0.34, -0.88], [0.24, -0.62]], feet: [[-0.16, 0], [0.12, -0.06]], face: 0.4, arms: [1, -1], legs: [1, -1] }), { mood: 'laugh' });
          guest(1, 0.34, 0.02, posed({ hands: [[-0.22, -0.62], [0.34, -0.94]], feet: [[-0.1, -0.05], [0.16, 0]], face: -0.4, arms: [1, -1], legs: [1, -1] }), { mood: 'laugh' }, { hat: 'party' });
          note(pen, color, x + 0.02, y - 1.0, 0.2, true);
        } else if (kind === 2) { // a towel in the sun
          towel(0, -0.12, 1.3, color);
          const wear = wearFor(deckAt(band, col, 1), color)({ hat: 'straw', style: 0 });
          pen.limb(wear.skin, [[x + 0.14, y - 0.24], [x + 0.44, y - 0.44], [x + 0.6, y - 0.16]], [0.055, 0.045, 0.035]);
          pen.limb(wear.top, [[x - 0.26, y - 0.24], [x + 0.18, y - 0.23]], [0.085, 0.08]);
          pen.at(x - 0.46, y - 0.34, 0.15, (p) => drawHead(p, wear, 0.2, false, 'closed'), -0.35);
          guest(2, 0.86, -0.02, posed({ hands: [[-0.34, -0.42], [0.3, -0.42]], face: -0.4, arms: [1, -1] }), { mood: 'open', lap: (p) => {
            p.limb(ring(colors, serial + 1), [[-0.2, 0.0], [0, 0.05], [0.2, 0.0]], [0.07, 0.08, 0.07]);
            for (const s of [-0.12, 0.04, 0.16]) p.line(pale, 0.04, [s, -0.03], [s, 0.11]);
          } }, { child: true });
        } else if (kind === 3) { // a shark is asked in, with a letter
          guest(0, -0.3, 0.02, posed({ hands: [[-0.16, -0.5], [0.34, -0.66]], face: 0.6, arms: [1, 1] }), { mood: 'smile', held: [null, (p) => {
            p.box(pale, -0.02, -0.12, 0.26, 0.17, 0.015);
            p.line(near(look, 6, 0.5), 0.02, [0, -0.1], [0.11, -0.02], [0.22, -0.1]);
          }] });
          pen.at(x + 0.62, y + 0.1, 0.8, (p) => {
            const spot: Spot = { pen: p, look, colors, serial, shark, belly: lerpColor(pale, shark, 0.1), foam, party, wear: () => wearFor(deckAt(band, col, 4), deck)() };
            p.clip((c) => c.rect(-1.6, -2, 3.2, 2.06), () => p.at(0, 0, 1, (q) => drawShark({ ...spot, pen: q }, { mood: 'laugh', hat: party > 0.5 }), 0, true));
          });
        } else { // the band of one: a gramophone, and somebody jumps in
          guest(0, 0.46, -0.3, posed({ hands: [[-0.3, -1.0], [0.3, -1.0]], feet: [[-0.16, -0.12], [0.18, -0.16]], arms: [1, -1], legs: [1, -1] }), { mood: 'laugh' });
          pen.box(near(look, 30, 0.44), x - 0.62, y - 0.3, 0.44, 0.28, 0.03);
          pen.limb(near(look, 46, 0.7), [[x - 0.4, y - 0.3], [x - 0.36, y - 0.5], [x - 0.5, y - 0.6]], [0.03, 0.035, 0.04]);
          pen.poly(near(look, 46, 0.76), [[x - 0.44, y - 0.54], [x - 0.5, y - 0.66], [x - 0.92, y - 1.0], [x - 0.62, y - 0.28 - 0.18]]);
          pen.ball(deep(look, near(look, 46, 0.6), 0.4), x - 0.78, y - 0.74, 0.12, 0.28, -0.42);
        }
        // Garlands of small triangles above the edge
        if (own[0] < 0.1 + party) {
          const [ga, gb] = [x - ACROSS / 2, x + ACROSS / 2];
          const gy = top + 0.02;
          const hang = (t: number) => gy + Math.sin(t * Math.PI) * 0.2;
          pen.curve(ink, 0.024, [0, 0.25, 0.5, 0.75, 1].map((t): Dot => [mix(ga, gb, t), hang(t)]));
          for (let i = 0; i < 8; i++) {
            const t = (i + 0.5) / 8;
            const gx = mix(ga, gb, t);
            pen.poly(ring(colors, i + serial), [[gx - 0.095, hang(t - 0.04)], [gx + 0.095, hang(t + 0.04)], [gx, hang(t) + 0.24]]);
          }
        }
      }
      for (let r = 0; r < ROWS; r++) rows.push({ y: top + DECK + (r + 0.9) * DOWN, row: band * ROWS + r });
    }

    // The triangles in the water, row by row
    for (const { y, row } of rows) {
      if (y < -halfY - 0.4 || y > halfY + 1.4) continue;
      const shift = offX + wrapIndex(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col * ACROSS + shift < halfX + 1.6; col++) {
        const serial = col + row * stride + Math.floor(first * ORDER.length);
        const [dx, tone] = rolls(spotAt(row, col), 2);
        const x = shift + col * ACROSS + (dx - 0.5) * 0.12;
        const which = ring(ORDER, serial);
        const start = Math.floor(tone * colors.length);
        // Under the surface lies what belongs to a fin
        if (which === 0) pen.disc(deep(look, water, 0.22), x - 0.02, y + 0.14, 0.86 * finSize, 0.16 * finSize);
        pen.at(x, y, 0.92 * finSize, (p) => {
          ring(TRIANGLES, which)({
            pen: p,
            look,
            colors,
            serial: start,
            shark,
            belly: lerpColor(pale, shark, 0.1),
            foam,
            party,
            wear: (k, change) => wearFor(spotAt(row, col, k + 1), water)(change),
          });
        }, 0, [1, 4, 13].includes(which) && wrapIndex(row, 2) === 1);
      }
    }
    // Paper confetti drifts over everything
    for (let i = 0; i < 46; i++) {
      const [px, py, turn, tone] = rolls(deckAt(900, i), 4);
      if (i > party * 46) continue;
      const [x, y] = [(px - 0.5) * 12, (py - 0.5) * 7];
      if (Math.abs(x) < halfX && Math.abs(y) < halfY) pen.at(x, y, 0.06, (p) => p.poly(ring([...colors, pale], Math.floor(tone * 9)), [[-0.7, 0.5], [0, -0.7], [0.7, 0.5]]), turn * 6);
    }
    ctx.restore();
  },
};
