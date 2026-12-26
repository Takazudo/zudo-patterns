import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'athleteSize', label: 'Athlete Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'exercises', label: 'Exercises', min: 4, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'columns', label: 'Columns', min: 1, max: 5, step: 1, defaultValue: 3 },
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

const wrap = (value: number, count: number) => ((value % count) + count) % count;

/** Poses with feet at y = 0 and one unit of height, turned to the right where they are turned */
const POSES = {
  stand: { hip: [0, -0.47], neck: [0, -0.77], hands: [[-0.14, -0.5], [0.14, -0.5]], feet: [[-0.06, 0], [0.06, 0]], face: 0, legs: [0, 0] },
  hips: { hip: [0, -0.47], neck: [0, -0.77], hands: [[-0.1, -0.5], [0.1, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0, legs: [0, 0] },
  cheer: { hip: [0, -0.47], neck: [0, -0.77], hands: [[-0.2, -1.02], [0.2, -1.02]], feet: [[-0.09, 0], [0.09, 0]], face: 0, arms: [-1, 1], legs: [0, 0] },
  walk: { hip: [0, -0.46], neck: [0.03, -0.76], hands: [[-0.13, -0.52], [0.18, -0.54]], feet: [[-0.15, -0.02], [0.14, 0]], face: 1, arms: [-1, -1] },
  run: { hip: [0, -0.46], neck: [0.09, -0.74], hands: [[-0.12, -0.54], [0.33, -0.66]], feet: [[-0.3, -0.16], [0.2, 0]], face: 1, arms: [1, -1] },
  sit: { hip: [0, -0.06], neck: [-0.01, -0.36], hands: [[0.12, -0.14], [0.17, -0.12]], feet: [[0.3, 0.02], [0.36, 0.02]], face: 1, arms: [-1, -1] },
  sitFront: { hip: [0, -0.07], neck: [0, -0.37], hands: [[-0.12, -0.12], [0.12, -0.12]], feet: [[-0.1, 0.22], [0.1, 0.22]], face: 0, legs: [1, -1] },
  chair: { hip: [0, -0.26], neck: [0, -0.56], hands: [[0.14, -0.34], [0.19, -0.33]], feet: [[0.16, 0], [0.22, 0]], face: 1, arms: [-1, -1] },
  bend: { hip: [-0.08, -0.44], neck: [0.13, -0.64], hands: [[0.24, -0.36], [0.28, -0.34]], feet: [[-0.1, 0], [0.08, 0]], face: 1, arms: [-1, -1] },
  kneel: { hip: [-0.04, -0.24], neck: [0.05, -0.53], hands: [[0.22, -0.26], [0.26, -0.24]], feet: [[-0.24, -0.02], [0.13, 0]], face: 1, arms: [-1, -1] },
  push: { hip: [-0.12, -0.44], neck: [0.08, -0.68], hands: [[0.34, -0.62], [0.36, -0.56]], feet: [[-0.36, 0], [-0.04, 0]], face: 1, arms: [-1, -1] },
  pull: { hip: [-0.02, -0.4], neck: [-0.17, -0.66], hands: [[0.12, -0.6], [0.14, -0.56]], feet: [[0.12, 0], [0.24, 0]], face: 1, arms: [-1, -1] },
  lie: { hip: [0, -0.07], neck: [-0.3, -0.08], hands: [[-0.14, -0.12], [-0.1, -0.12]], feet: [[0.4, -0.01], [0.43, 0]], face: 0 },
} satisfies Record<string, Pose>;

/** Turned to the right, about one unit long, feet at zero */
function drawGoat(pen: Pen, coat: string, dark: string, horn: string, chews = false) {
  const { look } = pen;
  const far = deep(look, coat, 0.24);
  for (const [x, to] of [[-0.28, -0.36], [0.2, 0.3]]) pen.limb(far, [[x, -0.34], [to, -0.18], [to, 0]], [0.06, 0.04, 0.03]);
  pen.limb(coat, [[-0.38, -0.56], [-0.5, -0.7]], [0.05, 0.03]);
  pen.blob(coat, [[-0.42, -0.6], [0, -0.58], [0.3, -0.7], [0.36, -0.4], [0, -0.28], [-0.4, -0.32]]);
  for (const [x, to] of [[-0.3, -0.24], [0.24, 0.16]]) pen.limb(coat, [[x, -0.36], [to, -0.18], [to, 0]], [0.07, 0.04, 0.03]);
  pen.limb(coat, [[0.24, -0.54], [0.4, -0.86]], [0.12, 0.09]);
  pen.limb(coat, [[0.2, -0.48], [0.4, -0.86]], [0.1, 0.076], 0);
  pen.limb(horn, [[0.4, -0.96], [0.33, -1.16], [0.14, -1.2]], [0.045, 0.035, 0.015]);
  pen.facet(deep(look, coat, 0.45), [0.52, -0.76], [0.64, -0.76], [0.57, -0.56]);
  pen.blob(coat, [[0.3, -0.94], [0.44, -1.02], [0.68, -0.84], [0.66, -0.74], [0.44, -0.74], [0.32, -0.8]]);
  pen.limb(far, [[0.36, -0.88], [0.22, -0.8]], [0.035, 0.025]);
  pen.disc(dark, 0.48, -0.89, 0.026, 0.034);
  if (chews) pen.arc(dark, 0.02, 0.62, -0.79, 0.05, 0.5, 2.4);
}

/** Turned to the right, feet at zero, the head at 1.15 */
function drawGoose(pen: Pen, body: string, beak: string, wing: string, flaps = false) {
  const { look } = pen;
  for (const x of [-0.08, 0.08]) {
    pen.limb(beak, [[x, -0.26], [x, -0.03]], [0.025, 0.022]);
    pen.limb(beak, [[x - 0.02, -0.02], [x + 0.11, -0.01]], [0.02, 0.035]);
  }
  pen.limb(body, [[0.2, -0.46], [0.3, -0.76], [0.26, -1.04]], [0.15, 0.075, 0.08]);
  pen.blob(body, [[-0.6, -0.62], [-0.3, -0.62], [0.05, -0.64], [0.32, -0.5], [0.3, -0.3], [0, -0.17], [-0.32, -0.24]]);
  pen.limb(body, [[0.2, -0.46], [0.3, -0.76], [0.26, -1.04]], [0.135, 0.062, 0.067], 0);
  pen.poly(beak, [[0.36, -1.14], [0.58, -1.04], [0.35, -0.99]]);
  pen.ball(body, 0.28, -1.07, 0.115, 0.1);
  pen.disc(distinct(body, [look.ink, look.pale], 90), 0.31, -1.09, 0.024);
  if (flaps) pen.blob(wing, [[0.1, -0.5], [-0.1, -0.9], [-0.42, -1.16], [-0.44, -0.98], [-0.62, -0.96], [-0.5, -0.78], [-0.56, -0.66], [-0.2, -0.36]]);
  else pen.blob(wing, [[0.12, -0.5], [0.02, -0.3], [-0.3, -0.32], [-0.52, -0.52], [-0.2, -0.6]]);
}

/** Turned to the right, feet at zero; the head shows its whole face */
function drawLion(pen: Pen, fur: string, mane: string, pose: 'sit' | 'walk' | 'lie', mood: 'calm' | 'glad' | 'shut' = 'glad') {
  const { look } = pen;
  const far = deep(look, fur, 0.2);
  const tuft = (x: number, y: number) => pen.ball(mane, x, y, 0.09, 0.11, 0.4);
  let head: Dot = [0.34, -0.86];
  if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.54, -0.08], [-0.66, -0.36]], [0.045, 0.04, 0.035]);
    tuft(-0.66, -0.42);
    pen.limb(far, [[0.16, -0.5], [0.26, -0.05]], [0.1, 0.075]);
    pen.blob(fur, [[-0.4, -0.02], [-0.44, -0.3], [-0.2, -0.66], [0.06, -0.86], [0.28, -0.7], [0.24, -0.3], [0.14, -0.02]]);
    pen.ball(fur, -0.2, -0.17, 0.25, 0.17);
    pen.limb(fur, [[0.12, -0.5], [0.14, -0.05]], [0.1, 0.075]);
    for (const x of [-0.06, 0.18, 0.31]) pen.ball(fur, x, -0.04, 0.1, 0.05);
    head = [0.14, -0.98];
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.46, -0.58], [-0.68, -0.6], [-0.72, -0.9]], [0.045, 0.04, 0.035]);
    tuft(-0.72, -0.95);
    for (const [x, to] of [[-0.36, -0.46], [0.2, 0.34]]) pen.limb(far, [[x, -0.42], [to, -0.05]], [0.1, 0.07]);
    pen.blob(fur, [[-0.5, -0.62], [-0.1, -0.64], [0.3, -0.74], [0.4, -0.44], [0, -0.32], [-0.46, -0.32]]);
    for (const [x, to] of [[-0.36, -0.28], [0.22, 0.14]]) {
      pen.limb(fur, [[x, -0.42], [to, -0.05]], [0.11, 0.075]);
      pen.ball(fur, to + 0.04, -0.04, 0.1, 0.05);
    }
  } else {
    pen.limb(fur, [[-0.46, -0.16], [-0.72, -0.1], [-0.86, -0.24]], [0.045, 0.04, 0.035]);
    tuft(-0.9, -0.28);
    pen.blob(fur, [[-0.56, -0.02], [-0.6, -0.26], [-0.2, -0.4], [0.24, -0.42], [0.36, -0.02]]);
    pen.ball(fur, -0.34, -0.17, 0.22, 0.17);
    for (const y of [-0.04, -0.09]) pen.limb(fur, [[0.2, y - 0.02], [0.56, y]], [0.07, 0.055]);
    head = [0.3, -0.5];
  }
  pen.at(head[0], head[1], 0.25, (h) => {
    const dark = distinct(fur, [look.ink, look.pale], 90);
    h.blob(mane, Array.from({ length: 24 }, (_, i): Dot => polar(i % 2 ? 1.62 : 1.34, (i * TAU) / 24)));
    for (const s of [-1, 1]) {
      h.ball(fur, s * 0.78, -0.82, 0.3);
      h.disc(mane, s * 0.78, -0.82, 0.15);
    }
    h.blob(fur, [[0, -0.98], [0.76, -0.7], [0.94, 0], [0.62, 0.68], [0, 0.9], [-0.62, 0.68], [-0.94, 0], [-0.76, -0.7]]);
    const snout = light(look, fur, 0.5);
    for (const s of [-1, 1]) h.disc(snout, s * 0.24, 0.42, 0.34, 0.28);
    for (const s of [-1, 1]) {
      if (mood === 'calm') h.disc(dark, s * 0.4, -0.1, 0.11, 0.15);
      else h.arc(dark, 0.11, s * 0.4, mood === 'glad' ? 0 : -0.14, 0.16, (mood === 'glad' ? 1.1 : 0.1) * Math.PI, (mood === 'glad' ? 1.9 : 0.9) * Math.PI);
    }
    h.poly(dark, [[-0.2, 0.12], [0.2, 0.12], [0, 0.34]], 0.02);
    h.curve(dark, 0.08, [[-0.32, 0.5], [-0.14, 0.58], [0, 0.4], [0.14, 0.58], [0.32, 0.5]]);
  });
}

/** A colour for large quiet areas: it keeps the brightness of the paper */
const calm = (look: Look, hue: number, day: number, night: number, paper = 0.3) => lerpColor(near(look, hue, look.night ? night : day), look.bg, look.single ? 0 : paper);

interface Frame {
  pen: Pen;
  /** Half of the picture in drawing units; the origin is in its middle */
  halfX: number;
  halfY: number;
}

/** Puts the origin in the middle and sets the size of a unit. The caller restores the context. */
function openFrame(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Frame {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** The numbers `i` for which `offset + i * step` lies within `half` plus a margin of the middle */
function span(half: number, step: number, offset: number, before = step, after = before): number[] {
  const from = Math.floor((-half - after - offset) / step);
  const to = Math.ceil((half + before - offset) / step);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

/** A pigeon, a sparrow or a gull: about one unit long */
function drawBird(pen: Pen, body: string, wing: string, beak: string, pecks = false) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.18], [x + 0.02, 0]);
  pen.blob(body, [[-0.72, -0.32], [-0.3, -0.52], [0.1, -0.6], [0.34, -0.5], [0.36, -0.28], [0.1, -0.13], [-0.26, -0.16]]);
  const [hx, hy] = pecks ? [0.5, -0.2] : [0.32, -0.7];
  pen.limb(body, [[0.2, -0.42], [hx, hy]], [0.17, 0.14]);
  pen.facet(beak, [hx + 0.1, hy - 0.07], [hx + (pecks ? 0.22 : 0.32), hy + (pecks ? 0.16 : 0.02)], [hx + 0.08, hy + 0.08]);
  pen.disc(look.ink, hx + 0.04, hy - 0.03, 0.032);
  pen.blob(wing, [[-0.62, -0.3], [-0.2, -0.5], [0.16, -0.44], [0.08, -0.26], [-0.24, -0.22]]);
}

const PLANS = 14;

/** Fills a box with one of fourteen bold plans; `step` is the size of a repeat. The caller clips. */
function weave(pen: Pen, kind: number, [x0, y0, w, h]: readonly [number, number, number, number], step: number, a: string, b: string) {
  const plan = wrap(kind, PLANS);
  const cols = Math.max(1, Math.round(w / step));
  const rows = Math.max(1, Math.round(h / step));
  const [dx, dy] = [w / cols, h / rows];
  const s = Math.min(dx, dy);
  if (plan === 1 || plan === 8) {
    for (let j = 0; j < rows; j++) for (const [k, tone] of [[0.3, a], [0.75, b]] as const) {
      const y = y0 + (j + k) * dy;
      const dots = Array.from({ length: cols * 2 + 1 }, (_, i): Dot => [x0 + (i * dx) / 2, y + (i % 2 ? -0.2 : 0.2) * dy]);
      if (plan === 1) pen.line(tone, s * 0.17, ...dots);
      else pen.curve(tone, s * 0.17, dots);
    }
    return;
  }
  if (plan === 10) {
    for (let i = 0; i < cols; i++) {
      const x = x0 + (i + 0.5) * dx;
      pen.flat(i % 2 ? b : a, x - dx * 0.3, y0, dx * 0.6, h);
      if (i % 2 === 0) for (let j = 0; j < rows * 2; j++) pen.flat(b, x - dx * 0.18, y0 + (j + 0.3) * dy * 0.5, dx * 0.36, dy * 0.2);
    }
    return;
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const [x, y] = [x0 + (i + 0.5) * dx, y0 + (j + 0.5) * dy];
    const even = (i + j) % 2 === 0;
    const tone = even ? a : b;
    if (plan === 0) {
      pen.facet(tone, [x, y - s * 0.48], [x + s * 0.48, y], [x, y + s * 0.48], [x - s * 0.48, y]);
      pen.facet(even ? b : a, [x, y - s * 0.2], [x + s * 0.2, y], [x, y + s * 0.2], [x - s * 0.2, y]);
    } else if (plan === 2) {
      pen.disc(tone, x, y, s * 0.44);
      pen.arc(even ? b : a, s * 0.1, x, y, s * 0.25, 0, TAU);
    } else if (plan === 3) {
      pen.facet(a, [x - dx / 2, y + dy * 0.42], [x, y - dy * 0.42], [x + dx / 2, y + dy * 0.42]);
      pen.facet(b, [x - dx * 0.2, y + dy * 0.42], [x, y], [x + dx * 0.2, y + dy * 0.42]);
    } else if (plan === 4) {
      if (even) pen.flat(a, x - dx / 2, y - dy / 2, dx, dy);
      else pen.disc(b, x, y, s * 0.2);
    } else if (plan === 5) {
      pen.disc(tone, x - dx * 0.22, y - dy * 0.22, s * 0.17);
      pen.disc(tone, x + dx * 0.22, y + dy * 0.22, s * 0.17);
    } else if (plan === 6) {
      for (const side of [-1, 1]) pen.disc(tone, x + side * dx * 0.2, y, s * 0.36, s * 0.13, side * 0.85);
      pen.line(b, s * 0.07, [x, y - dy / 2], [x, y + dy / 2]);
    } else if (plan === 7) {
      for (const k of [-0.32, 0, 0.32]) {
        if (even) pen.line(a, s * 0.13, [x + k * dx, y - dy * 0.36], [x + k * dx, y + dy * 0.36]);
        else pen.line(b, s * 0.13, [x - dx * 0.36, y + k * dy], [x + dx * 0.36, y + k * dy]);
      }
    } else if (plan === 9) {
      pen.form(tone, (c) => {
        for (let k = 0; k < 16; k++) c.lineTo(...polar(s * (k % 2 ? 0.22 : 0.48), (k * Math.PI) / 8, x, y));
        c.closePath();
      }, 0);
    } else if (plan === 11) {
      pen.form(tone, (c) => {
        c.moveTo(x - s * 0.44, y - s * 0.2);
        c.quadraticCurveTo(x, y - s * 0.02, x + s * 0.02, y);
        c.quadraticCurveTo(x + s * 0.2, y - s * 0.34, x + s * 0.46, y);
        c.quadraticCurveTo(x + s * 0.2, y + s * 0.34, x + s * 0.02, y);
        c.quadraticCurveTo(x, y + s * 0.02, x - s * 0.44, y + s * 0.2);
        c.closePath();
      }, 0);
    } else if (plan === 12) {
      pen.facet(tone, [x - dx * 0.4, y - dy * 0.42], [x + dx * 0.4, y - dy * 0.42], [x, y]);
      pen.facet(tone, [x - dx * 0.4, y + dy * 0.42], [x + dx * 0.4, y + dy * 0.42], [x, y]);
    } else {
      pen.stroke(a, s * 0.09, (c) => c.rect(x - dx / 2, y - dy / 2, dx, dy));
      pen.disc(b, x, y, s * 0.24);
    }
  }
}

// ── The arena ─────────

interface Arena {
  look: Look;
  line: string;
  white: string;
  stone: string;
  stoneDark: string;
  stoneLight: string;
  hollow: string;
  sand: string;
  shade: string;
  metal: string;
  metalDark: string;
  wood: string;
  colors: readonly string[];
}

/** An open helmet with a crest that runs from the front to the back; the head has a radius of one */
function helmet(pen: Pen, arena: Arena, color: string, metal: string, face: number, kind: number) {
  const { look, line } = arena;
  const way = face < 0 ? -1 : 1;
  const second = distinct(color, [arena.white, line], 90);
  if (kind === 0) {
    // A brush from ear to ear
    const crest = (c: Ctx) => {
      c.moveTo(-1.25, -0.5);
      c.bezierCurveTo(-1.5, -2.5, 1.5, -2.5, 1.25, -0.5);
      c.closePath();
    };
    pen.form(color, crest);
    pen.clip(crest, () => {
      for (let i = 0; i < 9; i++) if (i % 2) pen.facet(second, [0, -0.4], polar(2.6, Math.PI + (i / 9) * Math.PI), polar(2.6, Math.PI + ((i + 1) / 9) * Math.PI));
    });
  } else if (kind === 1) {
    // A mane that falls down the back
    const crest = (c: Ctx) => {
      c.moveTo(way * 0.9, -1.0);
      c.bezierCurveTo(way * 0.8, -2.3, -way * 1.4, -2.3, -way * 1.9, -0.3);
      c.quadraticCurveTo(-way * 1.9, 0.4, -way * 1.6, 0.7);
      c.quadraticCurveTo(-way * 1.2, -0.4, -way * 0.8, -0.7);
      c.closePath();
    };
    pen.form(color, crest);
    pen.clip(crest, () => {
      for (let i = 0; i < 8; i++) pen.line(second, 0.16, polar(0.8, -0.5 - i * 0.36), polar(2.6, -0.4 - i * 0.36));
    });
  } else for (const [x, h] of [[-0.5, 0.75], [0, 1], [0.5, 0.75]]) {
    // Three feathers
    pen.blob(x ? color : second, [[x * 0.7, -0.9], [x * 1.3 - 0.24, -1.2 - h * 0.5], [x * 1.7, -1.1 - h], [x * 1.3 + 0.24, -1.2 - h * 0.5]]);
  }
  pen.form(metal, (c) => {
    c.moveTo(-1.12, 0.62);
    c.bezierCurveTo(-1.3, -1.6, 1.3, -1.6, 1.12, 0.62);
    c.quadraticCurveTo(0.84, 0.7, 0.72, 0.34);
    c.lineTo(0.78 + face * 0.1, -0.34);
    c.quadraticCurveTo(face * 0.3, -0.52, -0.78 + face * 0.1, -0.34);
    c.lineTo(-0.72, 0.34);
    c.quadraticCurveTo(-0.84, 0.7, -1.12, 0.62);
    c.closePath();
  });
  pen.curve(arena.metalDark, 0.12, [[-0.98, -0.44], [face * 0.3, -0.68], [0.98, -0.44]]);
}

/** A shield of radius one with one of the plans; round, long or a half moon */
function shield(pen: Pen, arena: Arena, k: number, kind = 0) {
  const { colors, white, line, metal } = arena;
  const base = ring(colors, k);
  const a = distinct(base, [ring(colors, k + 2), white, line], 100);
  const b = distinct(base, [white, metal, line], 100);
  const trace = (c: Ctx) => {
    if (kind === 1) c.roundRect(-0.72, -1.15, 1.44, 2.3, 0.28);
    else c.arc(0, 0, 1, 0, TAU);
  };
  pen.form(metal, trace);
  const inner = (c: Ctx) => {
    if (kind === 1) c.roundRect(-0.6, -1.02, 1.2, 2.04, 0.2);
    else c.arc(0, 0, 0.86, 0, TAU);
  };
  pen.form(base, inner, 0);
  pen.clip(inner, () => {
    const plan = wrap(k, 7);
    if (plan === 0) for (let i = 0; i < 8; i++) pen.facet(a, [0, 0], polar(1.6, (i / 8) * TAU), polar(1.6, ((i + 0.5) / 8) * TAU));
    else if (plan === 1) for (const r of [0.86, 0.5]) pen.arc(a, 0.17, 0, 0, r, 0, TAU);
    else if (plan === 2) for (const y of [-0.9, -0.3, 0.3, 0.9]) pen.line(y < 0 ? a : b, 0.2, [-1, y - 0.14], [-0.5, y + 0.14], [0, y - 0.14], [0.5, y + 0.14], [1, y - 0.14]);
    else if (plan === 3) weave(pen, 9, [-0.9, -1.05, 1.8, 2.1], 0.62, a, b);
    else if (plan === 4) for (let i = 0; i < 6; i++) pen.disc(i % 2 ? a : b, ...polar(0.55, (i / 6) * TAU), 0.2);
    else if (plan === 5) {
      pen.facet(a, [0, 0], [-1.3, -1.3], [1.3, -1.3]);
      pen.facet(a, [0, 0], [-1.3, 1.3], [1.3, 1.3]);
    } else for (let i = 0; i < 10; i++) pen.limb(a, [polar(0.2, (i / 10) * TAU), polar(0.6, (i / 10) * TAU + 0.35), polar(1.1, (i / 10) * TAU + 0.5)], [0.04, 0.09, 0.15], 0);
  });
  pen.ball(metal, 0, 0, 0.24);
  pen.disc(white, -0.07, -0.08, 0.07);
}

function cake(pen: Pen, arena: Arena, color: string) {
  pen.ball(arena.white, 0, 0, 0.23, 0.045);
  pen.box(near(arena.look, 34, 0.68), -0.17, -0.17, 0.34, 0.16, 0.03);
  pen.blob(color, [[-0.18, -0.2], [0, -0.23], [0.18, -0.2], [0.19, -0.13], [0.1, -0.08], [0.02, -0.13], [-0.07, -0.07], [-0.19, -0.12]]);
  pen.ball(near(arena.look, 4, 0.42), 0, -0.25, 0.034);
}

function dumbBell(pen: Pen, arena: Arena, w: number, k: number) {
  pen.line(arena.line, 0.05, [-w, 0], [w, 0]);
  pen.line(arena.wood, 0.03, [-w, 0], [w, 0]);
  // Two jars are the weights
  for (const s of [-1, 1]) pen.at(s * w, 0, 0.2, (p) => {
    p.blob(ring(arena.colors, k), [[-0.3, -0.85], [0.3, -0.85], [0.24, -0.6], [0.62, -0.1], [0.3, 0.7], [0.26, 0.9], [-0.26, 0.9], [-0.3, 0.7], [-0.62, -0.1], [-0.24, -0.6]]);
    p.line(arena.white, 0.13, [-0.52, 0], [0.52, 0]);
    for (const q of [-1, 1]) p.arc(arena.line, 0.09, q * 0.42, -0.5, 0.2, q > 0 ? -1.8 : 1.3, q > 0 ? 1.8 : 5);
  });
}

// scheme-mode: semantic — bg tints the sand, foregrounds become shields, crests and tunics
export const gladiatorGymClass: PatternGenerator = {
  name: 'gladiator-gym-class',
  displayName: 'Gladiator Gym Class',
  description:
    'Gladiators get in shape for the summer: one lifts a goose, one hides from the lion, who only wants the ball, the trainer has a whistle and a cold, two rest behind their shields and eat cake, and others skip rope below the arches.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'athleteSize');
    const exercises = getParam(options, paramDefs, 'exercises');
    const columns = getParam(options, paramDefs, 'columns');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstStory, firstColor] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openFrame(ctx, options, look, unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 78), 0.0068);

    const line = lerpColor(ink, near(look, 20, 0.15), 0.2);
    const white = lerpColor(pale, near(look, 45, 0.9), 0.2);
    const sand = calm(look, 38, 0.74, 0.27, 0.15);
    const stone = calm(look, 30, 0.86, 0.44, single ? 0 : 0.35);
    const arena: Arena = {
      look, line, white, sand, stone,
      stoneDark: lerpColor(stone, ink, 0.3),
      stoneLight: lerpColor(stone, pale, night ? 0.3 : 0.6),
      hollow: night ? near(look, 20, 0.07) : near(look, 14, 0.36),
      shade: lerpColor(sand, ink, night ? 0.5 : 0.26),
      metal: near(look, 45, 0.66),
      metalDark: near(look, 30, 0.34),
      wood: near(look, 28, 0.42),
      colors: single ? [near(look, 0, 0.3), near(look, 0, 0.62), white, near(look, 0, 0.45)] : [near(look, 6, 0.4), near(look, 215, 0.3), near(look, 150, 0.38), near(look, 45, 0.64), near(look, 300, 0.36), white],
    };

    const [across, down] = [1.2, 1.3];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.8];
    pen.flat(sand, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of span(halfY, down, offY, 1.35, 0.3)) {
      const y = offY + row * down;
      const shift = offX + (wrap(row, 2) - 0.5) * across * 0.5;
      const [top, foot] = [y - 0.98, y - 0.2];

      // ── The wall with its arches
      pen.flat(arena.stone, -halfX - 0.1, top, halfX * 2 + 0.2, foot - top);
      const wide = (across * 2) / (columns + 1);
      const [open, spring] = [wide * 0.34, Math.max(top + 0.3, foot - 0.4)];
      for (const i of span(halfX, wide, shift, wide)) {
        const x = shift + i * wide;
        const r = Math.min(open, 0.3);
        const arch = (c: Ctx) => {
          c.moveTo(x - open, foot + 0.01);
          c.lineTo(x - open, spring);
          c.ellipse(x, spring, open, r, 0, Math.PI, TAU);
          c.lineTo(x + open, foot + 0.01);
          c.closePath();
        };
        pen.stroke(arena.stoneLight, 0.09, (c) => c.ellipse(x, spring, open + 0.045, r + 0.045, 0, Math.PI, TAU));
        pen.form(arena.hollow, arch);
        const [guest, tone, lean] = rolls(placeAt(row, i, 60), 3);
        pen.clip(arch, () => {
          pen.flat(lerpColor(arena.hollow, ink, 0.35), x - open, spring - r, open * 0.5, 1);
          if (guest < 0.34) {
            // A curtain
            const cloth = ring(arena.colors, Math.floor(tone * 9));
            for (const s of [-1, 1]) pen.blob(cloth, [[x + s * open * 1.1, spring - r], [x + s * open * 0.1, spring - r * 0.9], [x + s * open * 0.5, spring + 0.12], [x + s * open * 0.7, foot], [x + s * open * 1.2, foot]]);
          } else if (guest < 0.6) {
            // Somebody looks on
            pen.at(x + (lean - 0.5) * open, foot + 0.02, 0.5, (p) => drawPerson(p, wearOf(look, placeAt(row, i, 61), arena.hollow, { cut: 'dress' }), lean < 0.5 ? POSES.cheer as Pose : POSES.hips as Pose, { mood: 'laugh' }));
          }
        });
        // A column between two arches
        const cx = x + wide / 2;
        const w = Math.min(0.055, wide * 0.12);
        pen.box(arena.stoneLight, cx - w, spring - 0.02, w * 2, foot - spring + 0.02);
        for (const k of [-0.4, 0.3]) pen.line(arena.stoneDark, 0.01, [cx + k * w, spring + 0.05], [cx + k * w, foot - 0.04]);
        pen.box(arena.stoneLight, cx - w * 1.6, spring - 0.07, w * 3.2, 0.06, 0.015);
        pen.box(arena.stoneLight, cx - w * 1.6, foot - 0.05, w * 3.2, 0.06, 0.015);
      }
      pen.box(arena.stoneLight, -halfX - 0.1, top - 0.05, halfX * 2 + 0.2, 0.09);
      for (const i of span(halfX, 0.16, shift)) pen.flat(arena.stoneDark, shift + i * 0.16, top + 0.045, 0.08, 0.04);
      pen.flat(lerpColor(sand, arena.shade, 0.45), -halfX - 0.1, foot, halfX * 2 + 0.2, 0.09);

      // Shields wait at the wall
      for (const col of span(halfX, across, shift)) {
        const [chance, two, tone] = rolls(placeAt(row, col, 40), 3);
        if (chance < 0.65) for (const s of two < 0.5 ? [0] : [0, 1]) pen.at(shift + (col - 0.5) * across + s * 0.13, y - 0.24 + s * 0.05, 0.135, (p) => shield(p, arena, Math.floor(tone * 40) + s * 2, 0));
      }

      // ── The class
      for (const col of span(halfX, across, shift, across * 0.6)) {
        const x = shift + col * across;
        const own = rolls(placeAt(row, col), 8);
        const story = wrap(col + row * 4 + Math.floor(firstStory * 10), exercises);
        const n = col * 3 + row * 5 + Math.floor(firstColor * 40);
        const at = (dx: number, dy: number, s: number, draw: (p: Pen) => void, mirror = false) => pen.at(x + dx, y + dy, s, draw, 0, mirror);
        const long = (dx: number, w = 0.2, dy = 0.01) => pen.blob(arena.shade, [[x + dx - w * 0.7, y + dy - 0.02], [x + dx + w * 0.6, y + dy - 0.035], [x + dx + w * 1.7, y + dy + 0.055], [x + dx + w * 1.9, y + dy + 0.1], [x + dx + w * 0.5, y + dy + 0.045]], 0);
        const tall = 0.66 * size;
        const athlete = (k: number, dx: number, pose: Pose, extra: Extras & { crest?: number; dy?: number; stout?: number } = {}, mirror = false) => {
          const color = ring(arena.colors, n + k);
          const wear = wearOf(look, placeAt(row, col, k), sand, {
            top: distinct(sand, [color, ring(arena.colors, n + k + 1), white], 90), cut: 'skirt', cloth: 4, child: false, specs: false, sleeve: 0.35, style: 0,
            shoe: arena.wood, wide: extra.stout ?? [0.95, 1.3, 1.1][wrap(n + k, 3)],
          });
          wear.low = distinct(wear.skin, [ring(arena.colors, n + k + 2), white, line], 100);
          const metal = distinct(wear.skin, [arena.metal, lerpColor(ink, pale, 0.7), line], 60);
          at(dx, extra.dy ?? 0, tall, (p) => drawPerson(p, wear, pose, { ...extra, hat: (h) => helmet(h, arena, distinct(metal, [ring(arena.colors, n + k + 3), line], 80), metal, pose.face, extra.crest ?? wrap(n + k, 3)) }), mirror);
        };
        const flip = own[0] < 0.5;

        if (story === 0) {
          // The goose is the weight
          long(0, 0.24);
          at(0.0, -0.9 * tall, 0.46, (p) => drawGoose(p, white, near(look, 28, 0.6), light(look, line, 0.8)), flip);
          athlete(1, 0, { ...POSES.cheer, hands: [[-0.16, -0.98], [0.16, -0.98]], feet: [[-0.15, 0], [0.15, 0]], hip: [0, -0.42], neck: [0, -0.72], legs: [1, -1] }, { mood: 'blow', stout: 1.35, crest: 2 });
        } else if (story === 1) {
          // The lion only wants the ball
          long(0.12, 0.34);
          at(0.1, 0, 0.62, (p) => drawLion(p, near(look, 40, night ? 0.6 : 0.66), near(look, 16, 0.34), 'walk', 'glad'));
          long(0.55, 0.08, 0.04);
          at(0.58, -0.03, 0.095, (p) => shield(p, { ...arena, metal: white }, 0, 0));
          athlete(1, -0.45, { ...POSES.bend, face: 1, hip: [-0.02, -0.34], neck: [0.03, -0.62], hands: [[0.12, -0.45], [0.14, -0.4]], feet: [[-0.08, 0], [0.1, 0]] }, { mood: 'open', crest: 1 });
          at(-0.33, -0.19, 0.17, (p) => shield(p, arena, n + 1, 1));
        } else if (story === 2) {
          // The trainer blows the whistle and the nose
          long(0, 0.18);
          at(0, 0, 0.7 * size, (p) => drawPerson(p, wearOf(look, placeAt(row, col, 2), sand, { cut: 'coat', top: distinct(sand, [white, line], 90), trim: arena.colors[0], cloth: 0, style: 6, beard: 0, child: false, wide: 1.4, specs: false }), { ...POSES.hips, hands: [[-0.28, -0.66], [0.17, -0.5]], arms: [1, -1] }, {
            mood: 'blow',
            hat: (h) => {
              h.disc(near(look, 2, 0.48), 0, 0.24, 0.2, 0.17);
              h.limb(arena.colors[1], [[-0.7, 1.02], [0, 1.2], [0.7, 1.02]], [0.28, 0.3, 0.28]);
              h.box(arena.metal, -0.14, 0.44, 0.5, 0.26, 0.1);
              h.ball(arena.metal, 0.42, 0.52, 0.2);
            },
            held: [(h) => h.blob(white, [[-0.12, -0.02], [0.02, -0.1], [0.08, 0.06], [0.02, 0.2], [-0.06, 0.12], [-0.14, 0.22]]), null],
          }));
          for (const a of [-0.5, -0.2, 0.1]) pen.line(arena.colors[0], 0.022, polar(0.24, a, x + 0.02, y - 0.6), polar(0.33, a, x + 0.02, y - 0.6));
          for (let i = 0; i < 3; i++) {
            long(0.42 + i * 0.12, 0.035);
            at(0.42 + i * 0.12, 0, 0.24, (p) => drawBird(p, arena.colors[3], arena.wood, arena.colors[0], i === 1), true);
          }
        } else if (story === 3) {
          // Nobody sees the cake
          long(0, 0.44);
          for (const s of [-1, 1]) athlete(s + 4, -s * 0.2, { ...POSES.sit, hip: [0, -0.2], neck: [0.02, -0.5], hands: [[0.1, -0.34], [0.2, -0.36]], feet: [[0.18, 0], [0.24, 0]] }, { mood: s < 0 ? 'laugh' : 'smile', held: [null, (h) => h.poly(near(look, 34, 0.7), [[-0.03, 0.02], [0.1, -0.02], [0.03, -0.09]])] }, s < 0);
          at(0, -0.04, 0.8, (p) => cake(p, arena, near(look, 345, 0.72)));
          at(-0.47, -0.2, 0.19, (p) => shield(p, arena, n, 1));
          at(0.47, -0.2, 0.19, (p) => shield(p, arena, n + 3, 1));
        } else if (story === 4) {
          // Two on one bar
          for (const s of [-1, 1]) long(s * 0.2);
          for (const s of [-1, 1]) athlete(s + 6, s * 0.2, { ...POSES.cheer, hands: [[-0.1, -1.04], [0.1, -1.04]], feet: [[-0.1, 0], [0.1, 0]] }, { mood: s < 0 ? 'blow' : 'laugh' });
          at(0, -1.05 * tall, 1, (p) => dumbBell(p, arena, 0.44, n));
        } else if (story === 5) {
          // Skips over a rope
          long(0, 0.16, 0.03);
          at(0, 0, tall, (p) => p.stroke(arena.colors[0], 0.03, (c) => {
            c.moveTo(-0.24, -0.64);
            c.bezierCurveTo(-0.75, 0.2, 0.75, 0.2, 0.24, -0.64);
          }));
          athlete(1, 0, { ...POSES.stand, hands: [[-0.24, -0.52], [0.24, -0.52]], feet: [[-0.1, -0.04], [0.1, -0.04]], legs: [1, -1], hip: [0, -0.45] }, { mood: 'laugh', dy: -0.1 });
        } else if (story === 6) {
          // A hen counts how often he comes up
          long(0.05, 0.36);
          athlete(1, -0.06, { hip: [-0.12, -0.26], neck: [0.19, -0.36], hands: [[0.24, -0.03], [0.32, -0.02]], feet: [[-0.56, -0.02], [-0.52, 0]], face: 1, nod: -0.75, arms: [-1, -1], legs: [0, 0] }, { mood: 'blow' }, flip);
          at(flip ? 0.02 : -0.14, -0.36 * tall, 0.3, (p) => drawBird(p, white, arena.metal, arena.colors[0]), flip);
        } else if (story === 7) {
          // Hoops on arms and hips
          long(0, 0.2);
          athlete(1, 0, { ...POSES.cheer, hands: [[-0.28, -0.88], [0.28, -0.88]], hip: [0.05, -0.46], feet: [[-0.12, 0], [0.12, 0]] }, { mood: 'laugh' });
          for (const [hx, hy, rx, ry, c] of [[0.03, -0.46, 0.3, 0.09, 0], [-0.28, -0.92, 0.16, 0.12, 3], [0.28, -0.92, 0.16, 0.12, 2]]) at(hx * tall, hy * tall, tall, (p) => {
            for (const [tone, w] of [[line, 0.055], [distinct(sand, [ring(arena.colors, n + c), white], 80), 0.034]] as const) p.stroke(tone, w, (k) => k.ellipse(0, 0, rx, ry, hx, hy === -0.46 ? -0.3 : 0, hy === -0.46 ? Math.PI + 0.3 : TAU));
          });
        } else if (story === 8) {
          // Pulls at a rope, and a goat pulls back
          long(-0.3, 0.2);
          long(0.34, 0.24);
          pen.line(line, 0.035, [x - 0.24, y - 0.37], [x + 0.32, y - 0.33]);
          pen.line(white, 0.02, [x - 0.24, y - 0.37], [x + 0.32, y - 0.33]);
          athlete(1, -0.36, { ...POSES.pull, hands: [[0.14, -0.58], [0.2, -0.56]] }, { mood: 'open' });
          at(0.42, 0, 0.5, (p) => drawGoat(p, white, line, arena.wood), true);
        } else {
          // Bends down and nearly gets there
          for (const s of [-1, 1]) long(s * 0.22);
          athlete(1, -0.24, { hip: [-0.08, -0.47], neck: [0.17, -0.5], hands: [[0.2, -0.2], [0.24, -0.18]], feet: [[-0.03, 0], [0.03, 0]], face: 1, nod: 0.5, legs: [0, 0], arms: [0.5, 0.5] }, { mood: 'closed' });
          athlete(2, 0.26, { ...POSES.cheer, hip: [0.04, -0.47], neck: [-0.04, -0.76], hands: [[-0.2, -1], [-0.1, -1.06]], arms: [1, 1] }, { mood: 'smile' });
        }
      }
    }
    ctx.restore();
  },
};
