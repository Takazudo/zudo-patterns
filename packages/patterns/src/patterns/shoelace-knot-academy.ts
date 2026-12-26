import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'laceWidth', label: 'Lace Width', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bows', label: 'Bows', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'pupils', label: 'Pupils', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

const starPath = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
  c.closePath();
};

// ── Laces: flat woven bands. A pupil is one unit tall. ─────────

interface Lace {
  color: string;
  mark: string;
  width: number;
}

/** A woven band with a dark rim and slanted threads, thinned out when it is small */
function lace(pen: Pen, { color, mark, width }: Lace, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  const { ctx, pixel, rim } = pen;
  const trace = () => {
    ctx.beginPath();
    traceSmooth(ctx, points, false);
    ctx.stroke();
  };
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = deep(pen.look, color, 0.74);
  ctx.lineWidth = Math.max(width + rim * 2, width + 1.2 / pixel);
  trace();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  trace();
  if (width * pixel < 5) return;
  const spots = sampleLimb(points, [width], 8);
  let due = width * 0.5;
  for (let i = 1; i < spots.length; i++) {
    const [[x0, y0], [x1, y1]] = [spots[i - 1], spots[i]];
    const far = Math.hypot(x1 - x0, y1 - y0);
    if (far < 1e-6) continue;
    const [ux, uy] = [(x1 - x0) / far, (y1 - y0) / far];
    for (; due < far; due += width * 0.82) {
      const [x, y] = [x0 + ux * due, y0 + uy * due];
      const [a, b] = [width * 0.2, width * 0.3];
      pen.line(mark, width * 0.17, [x - ux * a + uy * b, y - uy * a - ux * b], [x + ux * a, y + uy * a], [x - ux * a - uy * b, y - uy * a + ux * b]);
    }
    due -= far;
  }
}
/** The hard tip of a lace */
const tip = (pen: Pen, { width }: Lace, x: number, y: number, turn: number) => pen.at(x, y, 1, (p) => p.box(lerpColor(p.look.ink, p.look.pale, 0.74), -0.02, -width * 0.36, width * 1.5, width * 0.72, width * 0.2), turn);

/** Draws a band along x, y in the order of z, so that it runs clean over and under itself */
function weave(pen: Pen, bands: readonly { band: Lace; path: (t: number) => readonly [number, number, number]; from: number; to: number; parts: number }[]) {
  const pieces = bands.flatMap(({ band, path, from, to, parts }) => Array.from({ length: parts }, (_, i) => {
    const step = (to - from) / parts;
    const points = [-0.12, 0.22, 0.5, 0.78, 1.12].map((k) => path(from + (i + k) * step));
    return { band, z: points[2][2], points: points.map(([x, y]): Dot => [x, y]) };
  }));
  pieces.sort((a, b) => a.z - b.z);
  for (const { band, points } of pieces) lace(pen, band, points, 'butt');
}

/** Three masterpieces for the wall, radius about one */
const KNOTS: readonly ((t: number) => readonly [number, number, number])[] = [
  (t) => [(Math.sin(t) + 2 * Math.sin(2 * t)) * 0.33, (Math.cos(t) - 2 * Math.cos(2 * t)) * -0.33, -Math.sin(3 * t)],
  (t) => [(2 + Math.cos(2 * t)) * Math.cos(3 * t) * 0.33, (2 + Math.cos(2 * t)) * Math.sin(3 * t) * 0.33, Math.sin(4 * t)],
  (t) => [Math.cos(2 * t) * (0.72 + 0.28 * Math.cos(5 * t)), Math.sin(2 * t) * (0.72 + 0.28 * Math.cos(5 * t)), Math.sin(5 * t)],
];

/** A bow about two units wide. `lift` turns the loops upwards, up to the ears of a rabbit. */
function bow(pen: Pen, band: Lace, x: number, y: number, size: number, lift = 0.25, ends = true, turn = 0) {
  pen.at(x, y, size, (p) => {
    const own = { ...band, width: band.width / size };
    const inside = { ...own, color: deep(p.look, own.color, 0.3), mark: deep(p.look, own.color, 0.45) };
    if (ends) for (const s of [-1, 1]) {
      const end: Dot[] = [[0, 0.04], [s * 0.24, 0.36], [s * 0.2, 0.66], [s * 0.44, 0.94]];
      lace(p, own, end);
      tip(p, own, s * 0.45, 0.95, s > 0 ? 0.85 : 2.29);
    }
    for (const s of [-1, 1]) p.at(0, 0, 1, (q) => {
      lace(q, inside, [[0, 0], [0.42, 0.18], [0.86, 0.22], [1.04, 0.02]]);
      lace(q, own, [[0, 0], [0.36, -0.28], [0.82, -0.36], [1.05, -0.12], [1.0, 0.06]]);
    }, s * -lift, s < 0);
    p.at(0, 0, 1, (q) => {
      const w = own.width;
      q.blob(own.color, [[-w * 0.75, -w * 0.8], [w * 0.75, -w * 0.8], [w * 0.95, 0], [w * 0.7, w * 0.85], [-w * 0.7, w * 0.85], [-w * 0.95, 0]]);
      for (const k of [-0.3, 0.3]) q.line(own.mark, w * 0.17, [k * w, -w * 0.45], [k * w * 0.8, w * 0.5]);
    });
  }, turn);
}

// ── Shoes and boots. They stand on y = 0. ─────────

interface Shoe {
  color: string;
  trim: string;
  sole: string;
  band: Lace;
  /** What decorates it */
  print: number;
}
const print = (pen: Pen, { color, trim }: Shoe, kind: number, w: number, h: number) => {
  const soft = light(pen.look, color, 0.3);
  if (kind === 1) for (let i = 0; i < 40; i++) pen.disc(soft, -w + (i % 6) * w * 0.4 + (Math.floor(i / 6) % 2) * w * 0.2, -0.2 - Math.floor(i / 6) * 0.32, 0.055);
  else if (kind === 2) for (let i = -3; i < 8; i++) pen.line(soft, 0.09, [-w - 0.2, -i * 0.36], [w + 0.2, -i * 0.36 - 0.6]);
  else if (kind === 3) {
    for (let i = 0; i < 9; i++) pen.line(withAlpha(trim, 0.4), 0.1, [-w + i * 0.3, 0], [-w + i * 0.3, -h]);
    for (let i = 0; i < 9; i++) pen.line(withAlpha(trim, 0.4), 0.1, [-w, -i * 0.3], [w + 0.4, -i * 0.3]);
  } else if (kind === 4) for (const [x, y, r] of [[-0.42, -1.5, 0.12], [0.44, -1.12, 0.12], [-0.4, -0.5, 0.13], [0.42, -0.42, 0.12], [-0.44, -1.02, 0.09], [0.46, -1.72, 0.1]]) {
    for (let i = 0; i < 5; i++) pen.disc(trim, ...polar(r * 0.7, i * 1.257, x, y), r * 0.5);
    pen.disc(soft, x, y, r * 0.4);
  }
};
const eyelet = (pen: Pen, x: number, y: number) => {
  pen.ball(lerpColor(pen.look.ink, pen.look.pale, 0.7), x, y, 0.062);
  pen.disc(pen.look.ink, x, y, 0.028);
};

/** A boot from the front. `rows` of eyelets decide how high it is. */
function frontBoot(pen: Pen, shoe: Shoe, rows: number, undone: boolean) {
  const { look } = pen;
  const { color, trim, sole } = shoe;
  const band = { ...shoe.band, width: shoe.band.width * 0.72 };
  const top = -0.98 - rows * 0.215;
  const vamp: readonly Dot[] = [[-0.56, -0.08], [-0.66, -0.42], [-0.5, -0.86], [0, -1.02], [0.5, -0.86], [0.66, -0.42], [0.56, -0.08]];
  const shaft = (c: Ctx) => {
    c.moveTo(-0.5, -0.72);
    c.quadraticCurveTo(-0.5, -1.2, -0.6, top);
    c.quadraticCurveTo(0, top + 0.24, 0.6, top);
    c.quadraticCurveTo(0.5, -1.2, 0.5, -0.72);
    c.closePath();
  };
  pen.ball(deep(look, color, 0.62), 0, top, 0.6, 0.14);
  pen.box(sole, -0.64, -0.2, 1.28, 0.2, 0.07);
  for (let i = 0; i < 7; i++) pen.line(deep(look, sole, 0.4), 0.02, [-0.5 + i * 0.165, -0.08], [-0.5 + i * 0.165, -0.01]);
  pen.form(color, shaft);
  pen.clip(shaft, () => print(pen, shoe, shoe.print, 0.7, 2.4));
  pen.blob(color, vamp);
  pen.clip((c) => traceSmooth(c, vamp), () => {
    print(pen, shoe, shoe.print, 0.7, 1);
    pen.ball(trim, 0, -0.02, 0.62, 0.5);
    for (const x of [-0.3, -0.1, 0.1, 0.3]) pen.disc(light(look, trim, 0.4), x, -0.36 + x * x * 0.7, 0.026);
  });
  // Tongue, then the edges with their eyelets
  pen.blob(light(look, color, 0.4), [[-0.17, -0.8], [-0.24, -1.4], [-0.29, top - 0.16], [0, top - 0.3], [0.29, top - 0.16], [0.24, -1.4], [0.17, -0.8], [0, -0.72]]);
  for (const s of [-1, 1]) pen.limb(deep(look, color, 0.22), [[s * 0.26, -0.84], [s * 0.34, -1.3], [s * 0.42, top + 0.1]], [0.07, 0.085, 0.08]);
  const hole = (i: number, s: number): Dot => [s * (0.25 + i * 0.03), -0.92 - i * 0.215];
  for (let i = 0; i <= rows; i++) for (const s of [-1, 1]) eyelet(pen, ...hole(i, s));
  const last = undone ? Math.max(1, rows - 2) : rows;
  lace(pen, band, [hole(0, -1), hole(0, 1)]);
  for (let i = 0; i < last; i++) for (const s of i % 2 ? [-1, 1] : [1, -1]) lace(pen, band, [hole(i, s), hole(i + 1, -s)]);
  return { knot: [0, hole(last, 1)[1] - 0.02] as Dot, mouth: [0, top] as Dot, side: hole(rows, 1) };
}

/** A shoe from the side with its toe on the right. `high` is the height of the shaft. */
function sideShoe(pen: Pen, shoe: Shoe, high: number, heel: 0 | 1 | 2) {
  const { look } = pen;
  const { color, trim, sole } = shoe;
  const band = { ...shoe.band, width: shoe.band.width * 0.78 };
  const lift = heel === 2 ? 0.34 : heel ? 0.2 : 0.16;
  const front: readonly Dot[] = [[0.14, -high], [0.16, -high * 0.72 - 0.12], [0.36, -0.98], [0.66, -0.72]];
  const upper = (c: Ctx) => {
    c.moveTo(-0.62, -lift);
    c.bezierCurveTo(-0.78, -0.7, -0.54, -0.8, -0.62, -high);
    c.quadraticCurveTo(-0.24, -high + 0.13, front[0][0], front[0][1]);
    c.bezierCurveTo(0.14, -high * 0.7, 0.2, -1.0, 0.66, -0.76);
    c.bezierCurveTo(1.16, -0.72, 1.34, -0.4, 1.18, -0.12);
    c.closePath();
  };
  pen.limb(light(look, color, 0.4), [[0.5, -0.9], [0.24, -1.05], [0.17, -high * 0.8], [0.24, -high - 0.16]], [0.07, 0.09, 0.1, 0.11]);
  pen.ball(deep(look, color, 0.62), -0.24, -high, 0.38, 0.1);
  if (heel === 0) pen.box(sole, -0.7, -0.24, 1.92, 0.24, [0.06, 0.1, 0.12, 0.06]);
  else {
    pen.poly(sole, heel === 2 ? [[-0.68, -lift - 0.04], [-0.2, -lift + 0.04], [-0.34, 0], [-0.56, 0]] : [[-0.68, -lift - 0.04], [-0.12, -lift], [-0.16, 0], [-0.62, 0]]);
    pen.poly(sole, [[-0.66, -lift - 0.08], [-0.1, -lift], [0.3, -0.12], [1.2, -0.14], [1.2, 0], [0.3, 0], [-0.1, -lift + 0.12], [-0.66, -lift + 0.04]]);
  }
  pen.form(color, upper);
  pen.clip(upper, () => {
    pen.at(0, 0, 1, (p) => print(p, shoe, shoe.print, 1.2, 2.4));
    pen.ball(trim, 1.16, -0.16, 0.42, 0.44);
    pen.ball(trim, -0.76, -0.3, 0.34, 0.46);
    for (const [x, y] of [[0.8, -0.42], [0.76, -0.24], [-0.4, -0.5], [-0.38, -0.3]]) pen.disc(light(look, trim, 0.4), x, y, 0.026);
    pen.limb(deep(look, color, 0.22), front.map(([x, y]): Dot => [x - 0.2, y + 0.13]), [0.12, 0.12, 0.12, 0.1]);
    if (heel === 0) pen.line(light(look, trim, 0.7), 0.05, [-0.7, -0.18], [1.3, -0.18]);
  });
  const rows = high > 1.5 ? 5 : 3;
  const along = (t: number): Dot => {
    const k = clamp(t) * (front.length - 1);
    const i = Math.min(front.length - 2, Math.floor(k));
    return between(front[i], front[i + 1], k - i);
  };
  const hole = (i: number): Dot => {
    const [x, y] = along(0.94 - (i / rows) * 0.88);
    return [x - 0.22, y + 0.15];
  };
  const edge = (i: number): Dot => {
    const [x, y] = along(0.94 - (i / rows) * 0.88);
    return [x + 0.03, y + 0.01];
  };
  for (let i = 0; i <= rows; i++) eyelet(pen, ...hole(i));
  for (let i = 0; i < rows; i++) {
    lace(pen, band, [edge(i), hole(i + 1)]);
    lace(pen, band, [hole(i), edge(i + 1)]);
  }
  return { knot: hole(rows), mouth: [-0.24, -high] as Dot, side: edge(rows) };
}

// ── Lessons ─────────

interface Room {
  pen: Pen;
  look: Look;
  colors: string[];
  serial: number;
  wood: string;
  /** From few and small to many and large */
  bows: number;
  shoe: (k: number, change?: Partial<Shoe>) => Shoe;
  here: (k: number) => boolean;
  person: (k: number, x: number, y: number, pose: Pose, extra?: Extras, change?: Partial<Wear>, size?: number) => void;
}
const SIT = posed({ hip: [0, -0.05], neck: [0, -0.37], feet: [[-0.08, 0.34], [0.08, 0.34]], hands: [[-0.14, -0.14], [0.14, -0.14]], legs: [1, -1] });
const PULL = posed({ hip: [-0.1, -0.44], neck: [-0.24, -0.72], hands: [[0.12, -0.62], [0.2, -0.58]], feet: [[0.1, 0], [-0.06, 0]], face: 0.8, arms: [1, 1], legs: [-1, -1] });

const boot = (pen: Pen, x: number, size: number, draw: (pen: Pen) => { knot: Dot; mouth: Dot; side: Dot }) => {
  let marks = { knot: [0, 0] as Dot, mouth: [0, 0] as Dot, side: [0, 0] as Dot };
  pen.at(x, 0, size, (p) => {
    p.disc(withAlpha(p.look.ink, 0.2), 0.1, 0.0, 0.9, 0.1);
    marks = draw(p);
  });
  const place = ([px, py]: Dot): Dot => [x + px * size, py * size];
  return { knot: place(marks.knot), mouth: place(marks.mouth), side: place(marks.side) };
};
function ladder(pen: Pen, wood: string, from: Dot, to: Dot) {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const [ux, uy] = [(to[0] - from[0]) / far, (to[1] - from[1]) / far];
  const n = Math.floor(far / 0.19);
  for (let i = 1; i < n; i++) {
    const [x, y] = [from[0] + ux * i * 0.19, from[1] + uy * i * 0.19];
    pen.limb(light(pen.look, wood, 0.2), [[x + uy * 0.15, y - ux * 0.15], [x - uy * 0.15, y + ux * 0.15]], [0.022, 0.022]);
  }
  for (const s of [-1, 1]) pen.limb(wood, [[from[0] + s * uy * 0.16, from[1] - s * ux * 0.16], [to[0] + s * uy * 0.16, to[1] - s * ux * 0.16]], [0.032, 0.032]);
}
/** A sheet with a drawn plan: a loop, a bow or an arrow around a string */
function plan(pen: Pen, look: Look, kind: number, w: number, h: number, dark = false) {
  const [sheet, line] = dark ? [lerpColor(look.ink, near(look, 150, 0.4), 0.45), look.pale] : [lerpColor(look.pale, '#ffffff', 0.35), look.ink];
  const mark = dark ? near(look, 45, 0.76) : near(look, 6, 0.48);
  pen.box(sheet, -w / 2, -h / 2, w, h, 0.02);
  pen.at(0, 0, Math.min(w, h), (p) => {
    if (kind % 3 === 0) p.curve(line, 0.05, [[-0.36, 0.3], [0.14, -0.06], [0.2, -0.3], [0, -0.38], [-0.2, -0.3], [-0.14, -0.06], [0.36, 0.3]]);
    else if (kind % 3 === 1) {
      for (const s of [-1, 1]) {
        p.curve(line, 0.05, [[0, 0], [s * 0.22, -0.26], [s * 0.42, -0.12], [s * 0.2, 0.06], [0, 0]]);
        p.curve(line, 0.05, [[0, 0], [s * 0.1, 0.18], [s * 0.26, 0.34]]);
      }
    } else {
      p.curve(line, 0.05, [[-0.4, 0.16], [-0.1, 0.2], [0.18, 0], [0.04, -0.26], [-0.16, -0.1], [0, 0.18], [0.4, 0.2]]);
    }
    p.arc(mark, 0.05, 0, -0.02, 0.42, -1.1, 0.1);
    p.facet(mark, [0.34, 0.0], [0.52, 0.02], [0.4, 0.16]);
  });
}
const rabbit = (pen: Pen, look: Look, fur: string, mood = 0) => {
  const rose = near(look, 350, 0.66);
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.07, -0.52], [s * 0.11, -0.74], [s * 0.1, -0.94]], [0.05, 0.065, 0.045]);
    pen.limb(rose, [[s * 0.08, -0.6], [s * 0.105, -0.86]], [0.022, 0.026], 0);
  }
  pen.ball(fur, 0, -0.17, 0.17, 0.18);
  pen.disc(light(look, fur, 0.5), 0, -0.14, 0.1, 0.12);
  for (const s of [-1, 1]) pen.ball(fur, s * 0.11, -0.03, 0.09, 0.045);
  pen.ball(fur, 0, -0.44, 0.17, 0.15);
  const line = inkOn(look, fur);
  for (const s of [-1, 1]) pen.disc(line, s * 0.07, -0.46, 0.02, 0.028);
  pen.facet(rose, [-0.025, -0.42], [0.025, -0.42], [0, -0.39]);
  if (mood) pen.disc(line, 0, -0.35, 0.025, 0.03);
  else pen.arc(line, 0.014, 0, -0.38, 0.04, 0.3, 2.84);
};

const LESSONS: readonly ((room: Room) => void)[] = [
  (room) => { // the ears of the rabbit
    const { pen, look, person, here, shoe, bows } = room;
    const one = shoe(0);
    const { knot, mouth } = boot(pen, -0.72, 0.98, (p) => frontBoot(p, one, 5, false));
    pen.at(mouth[0] + 0.05, mouth[1] + 0.1, 0.0001 + 0.86, (p) => p.clip((c) => c.rect(-1, -2, 2, 2), () => rabbit(p, look, look.pale)));
    bow(pen, one.band, knot[0], knot[1], 0.5 + bows * 0.12, 0.2);
    // Two loops held up like ears
    const band = shoe(1).band;
    const ear = (s: number): Dot[] => [[0.55 + s * 0.27, -0.9], [0.55 + s * 0.5, -1.3], [0.55 + s * 0.38, -1.76], [0.55 + s * 0.17, -1.42], [0.55 + s * 0.24, -0.9]];
    for (const s of [-1, 1]) lace(pen, band, ear(s));
    for (const s of [-1, 1]) lace(pen, band, [[0.55 + s * 0.27, -0.88], [0.55 + s * 0.36, -0.5], [0.55 + s * 0.42, -0.1], [0.55 + s * 0.2, 0.02]]);
    person(0, 0.55, 0, posed({ hands: [[-0.28, -0.98], [0.28, -0.98]], arms: [1, -1] }), { mood: 'open' }, { child: false, specs: true, hat: 'none' });
    if (here(1)) person(1, 1.14, 0.02, posed({ hands: [[-0.24, -1.04], [0.24, -1.04]], arms: [1, -1], face: -0.4 }), { mood: 'smile' }, { child: true });
    if (here(2)) person(2, 0.02, 0.05, posed({ hands: [[-0.1, -0.5], [0.12, -0.66]], face: 0.6, back: true }), {}, { child: true });
  },
  (room) => { // tied to the chair
    const { pen, look, person, here, shoe, wood, bows, colors, serial } = room;
    const one = shoe(0);
    const { knot } = boot(pen, -0.52, 0.94, (p) => sideShoe(p, one, 1.78, 1));
    bow(pen, one.band, knot[0] + 0.02, knot[1] + 0.06, 0.44 + bows * 0.12, 0.1);
    const band = shoe(2).band;
    const seat = light(look, wood, 0.15);
    for (const x of [0.66, 1.1]) pen.limb(seat, [[x, -1.02], [x, 0]], [0.035, 0.035]);
    for (const y of [-0.98, -0.8]) pen.limb(seat, [[0.66, y], [1.1, y]], [0.04, 0.04]);
    pen.box(seat, 0.6, -0.42, 0.56, 0.08, 0.02);
    person(0, 0.88, -0.4, posed({ hands: [[-0.1, -0.12], [0.1, -0.12]] }, SIT), { mood: 'open' }, { cut: 'trousers', sleeve: 1 });
    for (const [i, y] of [-0.7, -0.58, -0.46].entries()) lace(pen, band, [[0.62, y + 0.02], [0.88, y + 0.08], [1.14, y - 0.02 + i * 0.01]]);
    lace(pen, band, [[0.68, -0.18], [0.88, -0.1], [1.08, -0.2]]);
    bow(pen, band, 0.88, -0.5, 0.34, 0.2);
    if (here(1)) person(1, 0.28, 0.04, posed({ hands: [[-0.12, -0.6], [0.06, -0.72]], face: 0.6, arms: [1, 1] }), { mood: 'laugh', held: [null, (p) => p.at(0.02, -0.06, 1, (q) => plan(q, look, serial, 0.24, 0.3), 0.2)] }, { child: true });
    pen.at(1.34, 0.03, 0.4, (p) => drawCat(p, distinct(colors[0], [look.pale, look.ink], 70), look.ink, 'sit'), 0, true);
  },
  (room) => { // a bow like a door
    const { pen, look, person, here, shoe } = room;
    const one = shoe(0);
    const wide = { ...one.band, width: one.band.width * 1.7 };
    boot(pen, -0.7, 0.92, (p) => sideShoe(p, one, 1.16, 0));
    const inside = { ...wide, color: deep(look, wide.color, 0.3), mark: deep(look, wide.color, 0.45) };
    // The far side of the loop, the walker, then the near side
    lace(pen, inside, [[-0.52, -1.16], [-0.1, -1.72], [0.55, -1.8], [0.98, -1.3], [1.04, -0.6], [0.92, -0.06]]);
    person(0, 0.52, 0.0, posed({ hands: [[-0.22, -0.54], [0.26, -0.72]], feet: [[-0.14, 0], [0.16, 0]], face: 0.8, arms: [1, -1], legs: [-1, -1] }), { mood: 'smile' });
    lace(pen, wide, [[-0.52, -1.16], [-0.24, -0.9], [0.02, -0.4], [0.18, -0.02], [0.6, 0.06], [0.93, -0.04]]);
    lace(pen, wide, [[-0.52, -1.16], [-0.72, -1.72], [-1.18, -1.86], [-1.3, -1.44], [-0.9, -1.2], [-0.52, -1.16]]);
    lace(pen, wide, [[-0.52, -1.16], [-0.84, -0.86], [-0.96, -0.42]]);
    tip(pen, wide, -0.96, -0.42, 1.7);
    pen.at(-0.52, -1.16, 1, (p) => p.blob(wide.color, [[-0.18, -0.15], [0.14, -0.18], [0.2, 0.08], [0.06, 0.2], [-0.16, 0.14]]));
    pen.ball(near(look, 45, 0.7), 0.26, -0.46, 0.045);
    if (here(1)) person(1, 1.3, 0.03, posed({ hands: [[-0.26, -0.62], [0.12, -0.42]], face: -0.7, arms: [1, -1] }), { mood: 'open' }, { child: true });
    if (here(2)) person(2, -0.94, -1.92, posed({ hands: [[-0.16, -0.12], [0.18, -0.42]], face: 0.3 }, SIT), { mood: 'laugh' }, { child: true });
  },
  (room) => { // a centipede takes private lessons
    const { pen, look, colors, serial, person, here, shoe, bows } = room;
    const one = shoe(0);
    const { knot } = boot(pen, 0.62, 0.9, (p) => frontBoot(p, one, 4, false));
    bow(pen, one.band, knot[0], knot[1], 0.48 + bows * 0.12, 0.15);
    const body = near(look, 130, 0.55);
    const path: Dot[] = Array.from({ length: 13 }, (_, i): Dot => [-1.36 + Math.min(i, 10.4) * 0.17, -0.27 - 0.035 * Math.sin(i * 1.1) - Math.max(0, i - 8) ** 1.35 * 0.13]);
    path.forEach(([x, y], i) => {
      if (i > 9) return;
      for (const s of [-1, 1]) {
        const foot: Dot = [x + s * 0.055, s < 0 ? -0.02 : 0.04];
        pen.line(deep(look, body, 0.5), 0.035, [x, y + 0.08], foot);
        const color = ring(colors, i + serial);
        pen.blob(color, [[foot[0] - 0.05, -0.1 + foot[1]], [foot[0] + 0.03, -0.1 + foot[1]], [foot[0] + 0.1, -0.03 + foot[1]], [foot[0] + 0.09, foot[1] + 0.01], [foot[0] - 0.05, foot[1] + 0.01]]);
        if (s > 0) for (const t of [-1, 1]) pen.curve(look.pale, 0.018, [[foot[0] + 0.02, foot[1] - 0.09], [foot[0] + 0.02 + t * 0.06, foot[1] - 0.14], [foot[0] + 0.02 + t * 0.05, foot[1] - 0.08], [foot[0] + 0.02, foot[1] - 0.09]]);
      }
    });
    pen.limb(body, path, [0.07, ...path.slice(2).map(() => 0.13), 0.13]);
    path.forEach(([x, y], i) => i % 2 && pen.at(x, y, 1, (p) => p.disc(light(look, body, 0.45), 0, 0, 0.055, 0.115), i > 8 ? 1.2 : 0));
    const [hx, hy] = path[path.length - 1];
    pen.at(hx + 0.06, hy - 0.14, 0.2, (p) => {
      for (const s of [-1, 1]) p.curve(deep(look, body, 0.5), 0.12, [[s * 0.4, -0.7], [s * 0.6, -1.3], [s * 0.95, -1.5]]);
      p.ball(body, 0, 0, 1, 0.92);
      const line = inkOn(look, body);
      for (const s of [-1, 1]) {
        p.disc(line, 0.12 + s * 0.36, -0.1, 0.13, 0.18);
        p.form(withAlpha(near(look, 200, 0.55), 0.4), (c) => c.arc(0.12 + s * 0.36, -0.1, 0.32, 0, TAU), 0.07, near(look, 8, 0.4));
      }
      p.arc(line, 0.1, 0.12, 0.24, 0.24, 0.3, Math.PI - 0.3);
    });
    person(0, -1.16, 0.1, posed({ hands: [[-0.14, -0.4], [0.3, -0.78]], face: 0.6, arms: [1, 1] }), { mood: 'open', held: [null, (p) => p.line(deep(look, near(look, 28, 0.4), 0.2), 0.026, [-0.02, 0.03], [0.4, -0.3])] }, { child: false });
    if (here(1)) person(1, 1.3, 0.05, posed({ hands: [[-0.1, -0.62], [0.1, -0.62]], arms: [1, -1], face: -0.6 }), { mood: 'smile' }, { child: true });
    pen.at(-0.42, -1.5, 1, (p) => plan(p, look, 1, 0.74, 0.6, true), -0.04);
  },
  (room) => { // threading high up, on a ladder
    const { pen, person, here, shoe, wood } = room;
    const one = shoe(0);
    const { knot, side, mouth } = boot(pen, -0.14, 1.04, (p) => frontBoot(p, one, 6, true));
    ladder(pen, wood, [0.96, 0.02], [0.6, -1.64]);
    lace(pen, one.band, [knot, [-0.46, -1.32], [-0.94, -1.12], [-1.12, -0.6]]);
    lace(pen, one.band, [[side[0], side[1] + 0.02], [0.28, -1.7], [0.44, -1.86]]);
    person(0, 0.78, -0.86, posed({ hands: [[-0.34, -0.98], [-0.18, -0.7]], face: -0.6, feet: [[-0.06, 0], [0.12, -0.18]], arms: [1, 1], legs: [1, 1] }), { mood: 'calm' });
    person(1, -1.06, 0.03, posed({ hip: [0.08, -0.44], neck: [0.16, -0.74], hands: [[-0.06, -0.66], [-0.02, -0.52]], feet: [[-0.12, 0], [0.06, 0]], face: 0.7, arms: [1, 1], legs: [-1, -1] }), { mood: 'blow' });
    if (here(2)) person(2, mouth[0] - 0.26, mouth[1] + 0.02, posed({ hands: [[-0.18, -0.16], [0.18, -0.5]] }, SIT), { mood: 'laugh' }, { child: true });
  },
  (room) => { // three pull until it is tight
    const { pen, look, person, here, shoe } = room;
    const one = shoe(0);
    const { side, mouth } = boot(pen, -0.98, 0.86, (p) => sideShoe(p, one, 1.5, 2));
    lace(pen, one.band, [side, [0.0, -0.98], [0.56, -0.66], [1.0, -0.6], [1.3, -0.62], [1.42, -0.3], [1.2, 0.0], [1.44, 0.06]]);
    tip(pen, one.band, 1.44, 0.06, 0.1);
    for (const [k, x] of [[0, 0.28], [1, 0.72], [2, 1.16]]) if (k === 0 || here(k)) person(k, x + 0.1, 0.02 + k * 0.02, { ...PULL, hands: [[-0.24, -0.72 + k * 0.05], [-0.14, -0.68 + k * 0.04]], hip: [0.1, -0.44], neck: [0.22, -0.7], face: -0.8, arms: [-1, -1], legs: [1, 1], feet: [[-0.14, 0], [0.04, 0]] }, { mood: k === 1 ? 'blow' : 'closed' }, { child: k === 2 });
    // Somebody looks out of the shoe and gives the beat
    pen.clip((c) => c.rect(-3, -4, 4, 4.05 + mouth[1]), () => person(3, mouth[0], mouth[1] + 0.52, posed({ hands: [[-0.28, -0.9], [0.28, -0.98]], arms: [1, -1] }), { mood: 'open', held: [null, (p) => p.line(near(look, 6, 0.46), 0.03, [-0.02, 0.05], [0.08, -0.2])] }));
  },
  (room) => { // a swing on a lace, a nap in a shoe
    const { pen, look, person, here, shoe, bows, wood } = room;
    const [one, two] = [shoe(0), shoe(1)];
    const a = boot(pen, -0.82, 0.8, (p) => frontBoot(p, one, 5, false));
    bow(pen, one.band, a.knot[0], a.knot[1], 0.42 + bows * 0.1, 0.2);
    person(1, a.mouth[0], a.mouth[1] + 0.3, posed({ hip: [0, -0.1], neck: [0.03, -0.36], hands: [[-0.26, -0.3], [0.28, -0.3]], feet: [[-0.03, -0.1], [0.03, -0.1]] }), { mood: 'closed' });
    pen.at(a.mouth[0], a.mouth[1], 0.8, (p) => {
      p.form(one.color, (c) => {
        c.moveTo(-0.6, 0);
        c.quadraticCurveTo(0, 0.24, 0.6, 0);
        c.lineTo(0.58, 0.2);
        c.quadraticCurveTo(0, 0.42, -0.58, 0.2);
        c.closePath();
      });
    });
    const band = two.band;
    pen.limb(wood, [[0.2, 0], [0.34, -1.72]], [0.045, 0.04]);
    pen.limb(wood, [[1.36, 0], [1.2, -1.72]], [0.045, 0.04]);
    pen.limb(wood, [[0.22, -1.68], [1.32, -1.68]], [0.05, 0.05]);
    for (const s of [-1, 1]) lace(pen, band, [[0.77 + s * 0.22, -1.68], [0.86 + s * 0.2, -0.56]]);
    pen.box(light(look, wood, 0.2), 0.6, -0.58, 0.52, 0.07, 0.02);
    person(0, 0.86, -0.56, posed({ hands: [[-0.2, -0.42], [0.2, -0.42]], feet: [[0.12, 0.26], [0.26, 0.2]], face: 0.5, arms: [1, -1], legs: [-1, -1] }, SIT), { mood: 'laugh' }, { child: true });
    if (here(2)) person(2, 0.1, 0.05, posed({ hands: [[-0.12, -0.4], [0.2, -0.66]], face: 0.5 }), { mood: 'smile' });
  },
  (room) => { // the examination: a perfect bow and a prize
    const { pen, look, person, here, shoe, bows, wood } = room;
    const one = shoe(0);
    const { knot } = boot(pen, 0.42, 0.98, (p) => frontBoot(p, one, 4, false));
    bow(pen, { ...one.band, width: one.band.width * 1.25 }, knot[0], knot[1] - 0.05, 0.66 + bows * 0.24, 0.35);
    person(0, -0.82, 0, posed({ hands: [[-0.16, -0.38], [0.24, -0.72]], face: 0.4, arms: [1, 1] }), { mood: 'smile', held: [(p) => p.at(-0.04, 0.02, 1, (q) => plan(q, look, 1, 0.26, 0.3), -0.1), (p) => {
      p.line(near(look, 6, 0.44), 0.03, [0, 0], [0.04, 0.12]);
      p.form(near(look, 45, 0.7), (c) => starPath(c, 0.04, 0.17, 0.09, 8, 0.7));
    }] }, { child: false, hat: 'topper' });
    if (here(1)) person(1, -0.32, 0.04, posed({ hands: [[-0.26, -1.0], [0.26, -1.02]], arms: [1, -1] }), { mood: 'laugh' }, { child: true });
    if (here(2)) person(2, 1.3, 0.03, posed({ hands: [[-0.03, -0.62], [0.04, -0.64]], face: -0.6, arms: [1, -1] }), { mood: 'laugh' });
    ladder(pen, wood, [-1.44, 0.02], [-1.24, -1.5]);
    person(3, -1.34, -0.78, posed({ back: true, hands: [[-0.1, -1.1], [0.16, -0.7]], feet: [[-0.05, 0], [0.07, -0.18]], arms: [-1, 1], legs: [1, -1] }), {}, { child: true });
  },
];
const WIDE = 3.06;
const HIGH = 3.0;

// scheme-mode: semantic — bg tints the walls, foregrounds colour shoes, laces and clothes
export const shoelaceKnotAcademy: PatternGenerator = {
  name: 'shoelace-knot-academy',
  displayName: 'Shoelace Knot Academy',
  description:
    'At the academy for shoelaces large boots stand on tables: a teacher shows the ears of the rabbit, one pupil is tied to the chair, one bow is as big as a door, three pull a lace tight and a centipede takes private lessons.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const laceWidth = getParam(options, paramDefs, 'laceWidth');
    const bows = getParam(options, paramDefs, 'bows');
    const pupils = getParam(options, paramDefs, 'pupils');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 42);
    const [slideX, slideY, first, firstTone, step, firstKnot] = rolls(forkRand(rand), 6);
    const crewAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);

    const wall = (row: number) => {
      const color = single ? pale : ring(look.brights, row + Math.floor(firstTone * 7));
      return night ? lerpColor(bg, color, single ? 0.1 + wrapIndex(row, 2) * 0.05 : 0.2) : lerpColor(bg, single ? ink : color, single ? 0.12 + wrapIndex(row, 2) * 0.08 : 0.24);
    };
    const wood = single ? lerpColor(ink, pale, night ? 0.36 : 0.42) : lerpColor(near(look, 28, 0.44), ink, 0.08);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const stride = pick([3, 5, 11], step);
    const [r0, r1] = [Math.floor((-halfY - offY) / HIGH) - 1, Math.ceil((halfY - offY) / HIGH) + 1];
    for (let row = r0; row <= r1; row++) {
      const floor = offY + row * HIGH;
      if (floor + 0.7 < -halfY || floor - HIGH > halfY) continue;
      const paper = wall(row);
      // Wallpaper with eyelets and crosses
      pen.flat(paper, -halfX, floor - HIGH + 0.51, halfX * 2, HIGH - 0.4);
      const soft = lerpColor(paper, night ? pale : ink, 0.1);
      for (let j = 0; j < 7; j++) for (let i = Math.floor((-halfX - offX) / 0.52) - 1; i * 0.52 + offX < halfX + 0.5; i++) {
        const [x, y] = [offX + (i + (j % 2) * 0.5) * 0.52, floor - 2.44 + j * 0.4];
        if (j % 2) pen.arc(soft, 0.045, x, y, 0.065, 0, TAU);
        else for (const s of [-1, 1]) pen.line(soft, 0.045, [x - 0.08, y - s * 0.08], [x + 0.08, y + s * 0.08]);
      }
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const [c0, c1] = [Math.floor((-halfX - shift) / WIDE) - 1, Math.ceil((halfX - shift) / WIDE) + 1];
      const toneOf = (col: number) => col * 2 + row * 3 + Math.floor(firstTone * 7);
      const bandOf = (tone: number, behind: readonly string[], size = 1): Lace => {
        const options = [ring(look.brights, tone), ring(look.brights, tone + 1), pale, ring(look.brights, tone + 2), ink];
        const color = options.find((one) => behind.every((other) => contrastRatio(one, other) > 1.42)) ?? distinct(behind[0], options);
        return { color, mark: distinct(color, [ring(look.brights, tone + 3), pale, ink], 100), width: 0.125 * laceWidth * size };
      };
      // On the wall: masterpieces and plans, and laces that hang from peg to peg
      for (let col = c0; col <= c1; col++) {
        const x = shift + (col + 0.5) * WIDE;
        const [roll, other] = rolls(wallAt(row, col), 2);
        const hang = bandOf(toneOf(col) + 1, [paper]);
        lace(pen, hang, [[x, floor - 2.42], [x + WIDE * 0.25, floor - 2.02 - other * 0.2], [x + WIDE * 0.75, floor - 2.02 - other * 0.1], [x + WIDE, floor - 2.42]]);
        if (roll < 0.35 + bows * 0.5) weave(pen, [{ band: { ...bandOf(toneOf(col) + 2, [paper], 0.95) }, path: (t) => {
          const [kx, ky, z] = ring(KNOTS, col + row + Math.floor(firstKnot * 3))(t);
          return [x + kx * 0.46, floor - 1.78 + ky * 0.46, z];
        }, from: 0, to: TAU, parts: 30 }]);
        else pen.at(x, floor - 1.78, 1, (p) => plan(p, look, col + row, 0.8, 0.66, true), (other - 0.5) * 0.1);
        pen.ball(wood, x, floor - 2.4, 0.07);
      }
      // The table: its edge is a plait of three laces
      pen.box(light(look, wood, 0.22), -halfX - 0.2, floor - 0.07, halfX * 2 + 0.4, 0.16);
      pen.box(wood, -halfX - 0.2, floor + 0.09, halfX * 2 + 0.4, 0.42);
      const wave = 1.16;
      const [t0, t1] = [Math.floor((-halfX - offX) / wave) - 1, Math.ceil((halfX - offX) / wave) + 1];
      const strands = [0, 1, 2].map((k) => {
        const color = single ? [pale, lerpColor(ink, pale, 0.6), ink][k] : distinct(wood, [ring(look.brights, row * 2 + k + Math.floor(firstTone * 5)), pale, ink], 60);
        return { band: { color, mark: distinct(color, [pale, ink], 90), width: 0.105 * laceWidth }, path: (t: number) => {
          const a = t * TAU + (k * TAU) / 3;
          return [offX + t * wave, floor + 0.3 + Math.sin(a) * 0.115, Math.sin(2 * a)] as const;
        }, from: t0, to: t1, parts: (t1 - t0) * 12 };
      });
      weave(pen, strands);

      for (let col = c0; col <= c1; col++) {
        const x = shift + col * WIDE;
        if (Math.abs(x) > halfX + 2.2) continue;
        const serial = col + row * stride + Math.floor(first * LESSONS.length);
        const tone = toneOf(col);
        const colors = look.brights.map((_, i) => ring(look.brights, i + tone));
        pen.at(x, floor - 0.02, 1, (p) => {
          const room: Room = {
            pen: p,
            look,
            colors,
            serial,
            wood,
            bows,
            shoe: (k, change) => {
              const color = distinct(paper, [ring(look.brights, tone + k * 2), ring(look.brights, tone + k * 2 + 1), ink], 70);
              const trim = distinct(color, [ring(look.brights, tone + k * 2 + 2), pale, ink], 80);
              return { color, trim, sole: distinct(color, [lerpColor(ink, pale, 0.12), pale], 70), band: bandOf(tone + k + 3, [color, paper]), print: wrapIndex(serial * 3 + k, 5), ...change };
            },
            here: (k) => crewAt(row, col, 50 + k)() < pupils * 1.08,
            person: (k, px, py, pose, extra, change, size = 0.92) => {
              const wear = wearOf(look, crewAt(row, col, k), paper, change, look.brights);
              const big = size * (wear.child ? 0.76 : 1);
              if (pose.feet[0][1] <= 0.01) p.disc(withAlpha(ink, 0.2), px + 0.02, py + 0.01, 0.17 * big, 0.04);
              p.at(px, py, big, (q) => drawPerson(q, wear, pose, extra));
            },
          };
          ring(LESSONS, serial)(room);
        });
      }
    }
    ctx.restore();
  },
};
