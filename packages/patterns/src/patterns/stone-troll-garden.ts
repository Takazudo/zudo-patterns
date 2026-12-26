import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'trolls', label: 'Trolls', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gardenLife', label: 'Garden Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Trolls of stone ─────────

interface Garden {
  look: Look;
  line: string;
  white: string;
  lawn: string;
  moss: string;
  fern: string;
  brown: string;
  colors: readonly string[];
}

/** Light, middle and dark side of a stone */
type Tones = readonly [string, string, string];

/** A cut stone: every side of the outline becomes a face that runs to the pivot */
function boulder(pen: Pen, [high, middle, low]: Tones, points: readonly Dot[], pivot: Dot, rim?: number) {
  pen.poly(middle, points, rim);
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    const [nx, ny] = [b[1] - a[1], a[0] - b[0]];
    const long = Math.hypot(nx, ny) || 1;
    // The light comes from above and a little from the left
    const lit = (-nx * 0.5 - ny * 0.86) / long;
    pen.facet(lit > 0.45 ? high : lit < -0.12 ? low : lerpColor(middle, lit > 0.15 ? high : low, 0.25), a, b, pivot);
  });
  points.forEach((a, i) => {
    if (i % 2 === 0) pen.line(lerpColor(high, middle, 0.35), 0.008, a, between(a, pivot, 0.9));
  });
}

const shifted = (points: readonly Dot[], x: number, y: number, s = 1, sy = s): Dot[] => points.map(([a, b]) => [x + a * s, y + b * sy]);

const LUMP: readonly Dot[] = [[-0.5, 0.42], [-0.62, 0.02], [-0.42, -0.42], [-0.02, -0.58], [0.4, -0.44], [0.62, -0.02], [0.48, 0.44], [0, 0.52]];

function mushroom(pen: Pen, garden: Garden, x: number, y: number, s: number, color: string) {
  pen.at(x, y, s, (p) => {
    p.box(garden.white, -0.13, -0.42, 0.26, 0.44, 0.1);
    p.form(color, (c) => {
      c.ellipse(0, -0.38, 0.46, 0.42, 0, Math.PI, TAU);
      c.closePath();
    });
    for (const [a, b, r] of [[-0.22, -0.52, 0.07], [0.06, -0.66, 0.08], [0.26, -0.5, 0.06]]) p.disc(garden.white, a, b, r);
  });
}

function fern(pen: Pen, garden: Garden, x: number, y: number, s: number, turn: number) {
  pen.at(x, y, s, (p) => {
    for (const a of [-1, -0.45, 0.1, 0.65]) {
      const tip = polar(0.62, -Math.PI / 2 + a);
      const mid = polar(0.36, -Math.PI / 2 + a * 0.6);
      p.curve(garden.fern, 0.05, [[0, 0], mid, tip]);
      for (let i = 1; i < 6; i++) {
        const [fx, fy] = i < 3 ? between([0, 0], mid, i / 3) : between(mid, tip, (i - 3) / 3);
        for (const k of [-1, 1]) p.limb(garden.fern, [[fx, fy], polar(0.17 - i * 0.018, -Math.PI / 2 + a + k, fx, fy)], [0.03, 0.01], 0);
      }
    }
  }, turn);
}

/** Moss over the top of a head: a row of round bumps */
function moss(pen: Pen, garden: Garden, x: number, y: number, w: number, tint: string) {
  const bumps = [[-0.46, 0.12, 0.15], [-0.32, -0.06, 0.18], [-0.1, -0.15, 0.2], [0.14, -0.14, 0.19], [0.34, -0.03, 0.17], [0.47, 0.14, 0.13]] as const;
  for (const [a, b, r] of bumps) pen.ball(tint, x + a * w, y + b * w, r * w);
  for (const [a, b, r] of bumps) pen.disc(tint, x + a * w * 0.93, y + (b + 0.04) * w, r * w);
  for (const [a, b] of [[-0.3, -0.1], [-0.05, -0.2], [0.2, -0.17], [0.38, 0]]) pen.disc(lerpColor(tint, garden.white, 0.3), x + a * w, y + b * w, 0.045 * w);
}

type Sleep = 'asleep' | 'yawn' | 'peek';

/** The face, on a head of about one unit; the nose is the largest part of it */
function trollFace(pen: Pen, garden: Garden, tones: Tones, mood: Sleep) {
  const { line, white } = garden;
  const dark = deep(garden.look, tones[2], 0.6);
  if (mood === 'yawn') {
    pen.ball(dark, 0.02, 0.32, 0.23, 0.2);
    for (const x of [-0.1, 0.12]) pen.poly(white, [[x - 0.05, 0.14], [x + 0.05, 0.14], [x, 0.24]], 0.006);
  } else pen.line(dark, 0.04, [-0.2, 0.32], [0, 0.35], [0.22, 0.29]);
  for (const s of [-1, 1]) {
    const x = s * 0.25;
    if (mood === 'peek') {
      pen.ball(white, x, -0.04, 0.1, 0.105);
      pen.disc(line, x + 0.04, -0.02, 0.05);
      pen.poly(tones[0], [[x - 0.14, -0.05], [x + 0.14, -0.05], [x + 0.13, -0.17], [x - 0.13, -0.17]]);
    } else pen.arc(dark, 0.042, x, -0.06, 0.095, 0.15, Math.PI - 0.15);
    // Heavy brows
    pen.poly(tones[1], [[x - 0.17, -0.12 + s * 0.02], [x + 0.17, -0.12 - s * 0.02], [x + 0.13, -0.24], [x - 0.13, -0.24]]);
  }
  boulder(pen, tones, [[-0.13, 0.16], [-0.16, 0.04], [-0.06, -0.16], [0.06, -0.16], [0.17, 0.04], [0.13, 0.17], [0, 0.22]], [-0.01, 0.05]);
}

interface Coat {
  hair: number;
  tint: string;
  cap: string;
}

function trollHead(pen: Pen, garden: Garden, tones: Tones, x: number, y: number, s: number, mood: Sleep, coat: Coat, turn = 0) {
  pen.at(x, y, s, (p) => {
    for (const k of [-1, 1]) boulder(p, tones, [[k * 0.46, -0.1], [k * 0.72, -0.2], [k * 0.7, 0.08], [k * 0.48, 0.16]], [k * 0.58, -0.02]);
    boulder(p, tones, [[-0.44, 0.38], [-0.54, 0], [-0.4, -0.38], [0, -0.48], [0.4, -0.38], [0.54, 0], [0.44, 0.38], [0, 0.52]], [-0.05, 0]);
    trollFace(p, garden, tones, mood);
    if (coat.hair === 1) for (const [a, b, t] of [[-0.3, -0.34, -0.5], [0.28, -0.34, 0.5], [0, -0.42, 0]]) fern(p, garden, a, b, 0.72, t);
    if (coat.hair !== 1 || turn !== 0) moss(p, garden, 0, -0.32, 0.92, coat.tint);
    if (coat.hair === 2) for (const [a, b, q] of [[-0.26, -0.42, 0.42], [0.06, -0.48, 0.56], [0.34, -0.38, 0.36]]) mushroom(p, garden, a, b, q, coat.cap);
    if (coat.hair === 3) for (let i = 0; i < 6; i++) {
      const [a, b] = [-0.4 + i * 0.16, -0.44 - (i % 2) * 0.1];
      for (let k = 0; k < 5; k++) p.disc(i % 2 ? garden.white : coat.cap, ...polar(0.05, (k / 5) * TAU, a, b), 0.04);
      p.disc(near(garden.look, 48, 0.8), a, b, 0.03);
    }
  }, turn);
}

/** An arm from big stones */
function stoneArm(pen: Pen, tones: Tones, from: Dot, joint: Dot, to: Dot, w = 0.13) {
  for (const [a, b] of [[from, joint], [joint, to]] as const) {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const long = Math.hypot(dx, dy) || 1;
    const [px, py] = [(-dy / long) * w, (dx / long) * w];
    boulder(pen, tones, [[a[0] + px * 0.8, a[1] + py * 0.8], [a[0] - px * 0.8, a[1] - py * 0.8], [(a[0] + b[0]) / 2 - px, (a[1] + b[1]) / 2 - py], [b[0] - px * 0.7, b[1] - py * 0.7], [b[0] + px * 0.7, b[1] + py * 0.7], [(a[0] + b[0]) / 2 + px, (a[1] + b[1]) / 2 + py]], between(a, b, 0.5));
  }
  boulder(pen, tones, shifted(LUMP, to[0], to[1], w * 1.35), [to[0], to[1] - 0.02]);
}

/** A troll that sits; the ground is at zero, it is about 1.15 high */
function sittingTroll(pen: Pen, garden: Garden, tones: Tones, mood: Sleep, coat: Coat, hands: readonly [Dot, Dot], tilt = 0) {
  boulder(pen, tones, [[-0.42, 0], [-0.52, -0.26], [-0.4, -0.58], [-0.16, -0.72], [0.18, -0.72], [0.42, -0.56], [0.52, -0.24], [0.44, 0]], [-0.04, -0.34]);
  // A coat of moss over the shoulders
  for (const [x, y, r] of [[-0.38, -0.55, 0.1], [-0.28, -0.63, 0.1], [0.3, -0.62, 0.1], [0.4, -0.52, 0.09]]) pen.disc(coat.tint, x, y, r);
  for (const s of [-1, 1]) {
    boulder(pen, tones, shifted(LUMP, s * 0.3, -0.15, 0.32), [s * 0.3 - 0.02, -0.18]);
    boulder(pen, tones, [[s * 0.18, 0.03], [s * 0.2, -0.09], [s * 0.34, -0.14], [s * 0.5, -0.07], [s * 0.52, 0.03]], [s * 0.35, -0.03]);
  }
  trollHead(pen, garden, tones, tilt * 0.3, -0.82, 0.62, mood, coat, tilt);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    stoneArm(pen, tones, [s * 0.4, -0.52], [s * (Math.abs(hands[i][0]) > 0.4 ? 0.6 : 0.56), hands[i][1] < -0.6 ? -0.62 : -0.32], hands[i], 0.095);
  }
}

/** A troll that lies on its side, head to the left */
function lyingTroll(pen: Pen, garden: Garden, tones: Tones, coat: Coat) {
  boulder(pen, tones, [[0.3, 0], [0.26, -0.24], [0.44, -0.38], [0.62, -0.26], [0.66, 0]], [0.46, -0.16]);
  boulder(pen, tones, [[-0.34, 0], [-0.36, -0.36], [-0.14, -0.6], [0.16, -0.62], [0.42, -0.42], [0.5, -0.14], [0.44, 0]], [0.02, -0.3]);
  for (const [x, y, r] of [[-0.12, -0.56, 0.1], [0.02, -0.61, 0.12], [0.18, -0.57, 0.1], [0.3, -0.48, 0.08]]) pen.disc(coat.tint, x, y, r);
  boulder(pen, tones, [[0.5, 0.03], [0.5, -0.13], [0.62, -0.2], [0.76, -0.13], [0.78, 0.03]], [0.63, -0.06]);
  trollHead(pen, garden, tones, -0.42, -0.34, 0.6, 'asleep', coat, -0.22);
  stoneArm(pen, tones, [0.02, -0.3], [-0.06, -0.08], [-0.36, -0.03], 0.085);
}

/** It has walked half the way and hopes that nobody looks */
function sneakingTroll(pen: Pen, garden: Garden, tones: Tones, coat: Coat) {
  stoneArm(pen, tones, [-0.24, -0.72], [-0.44, -0.6], [-0.52, -0.78], 0.08);
  for (const [a, b, c] of [[[-0.14, -0.4], [-0.2, -0.2], [-0.34, -0.05]], [[0.14, -0.4], [0.3, -0.26], [0.28, -0.05]]] as const) {
    boulder(pen, tones, [[a[0] - 0.1, a[1]], [a[0] + 0.1, a[1]], [b[0] + 0.11, b[1]], [c[0] + 0.08, c[1]], [c[0] - 0.09, c[1]], [b[0] - 0.1, b[1]]], b);
    boulder(pen, tones, [[c[0] - 0.12, c[1] + 0.06], [c[0] - 0.1, c[1] - 0.06], [c[0] + 0.1, c[1] - 0.07], [c[0] + 0.22, c[1] + 0.06]], [c[0], c[1]]);
  }
  boulder(pen, tones, [[-0.28, -0.32], [-0.34, -0.58], [-0.22, -0.82], [0.1, -0.86], [0.32, -0.68], [0.34, -0.42], [0.2, -0.3]], [-0.03, -0.56]);
  for (const [x, y, r] of [[-0.24, -0.74, 0.08], [-0.16, -0.81, 0.09]]) pen.disc(coat.tint, x, y, r);
  trollHead(pen, garden, tones, 0.12, -0.94, 0.52, 'peek', coat, 0.06);
  stoneArm(pen, tones, [0.24, -0.66], [0.46, -0.56], [0.5, -0.74], 0.08);
}

// scheme-mode: semantic — bg tints the lawn, foregrounds become flowers, caps and visitors
export const stoneTrollGarden: PatternGenerator = {
  name: 'stone-troll-garden',
  displayName: 'Stone Troll Garden',
  description:
    'They stayed out until the sun came up, and now they are the stones of the garden: one still holds his sausage, moss makes a good coat, the gardener cuts their hair, and at night two of them have swapped their places.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const share = getParam(options, paramDefs, 'trolls');
    const life = getParam(options, paramDefs, 'gardenLife');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstStory, firstColor, wind] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openFrame(ctx, options, look, unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 80), 0.0072);

    const line = lerpColor(ink, near(look, 260, 0.12), 0.25);
    const white = lerpColor(pale, near(look, 45, 0.94), 0.2);
    const tone = (hue: number, day: number, dark = day + 0.04) => near(look, hue, night ? dark : day);
    const lawn = calm(look, 110, 0.74, 0.21, 0.12);
    const garden: Garden = {
      look, line, white, lawn,
      moss: tone(100, 0.46, 0.44),
      fern: tone(140, 0.38, 0.52),
      brown: tone(20, 0.36, 0.4),
      colors: single ? [near(look, 0, 0.4), near(look, 0, 0.64), white] : [tone(3, 0.49, 0.54), tone(46, 0.72), tone(212, 0.4, 0.52), tone(300, 0.46, 0.54), tone(22, 0.6), tone(345, 0.7, 0.66)],
    };
    // Grey, and grey with a hint of something
    const grey = (hue: number, by: number, level: number): Tones => {
      const at = (l: number) => lerpColor(lerpColor(ink, pale, l), near(look, hue, l), by);
      return [at(level + 0.17), at(level), at(level - 0.17)];
    };
    const drop = night ? 0.08 : 0;
    const rocks = [grey(220, 0.18, 0.6 - drop), grey(30, 0.3, 0.66 - drop), grey(260, 0.22, 0.5 - drop), grey(12, 0.24, 0.58 - drop), grey(200, 0.1, 0.72 - drop)];
    const gravel = lerpColor(lawn, near(look, 42, night ? 0.5 : 0.9), night ? 0.55 : 0.8);
    const mosses = [garden.moss, tone(130, 0.44, 0.42), tone(70, 0.58, 0.5)];

    const [across, down] = [1.5, 1.42];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.7 + 0.15];
    pen.flat(lawn, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of span(halfY, down, offY, 1.6, 0.8)) {
      const y = offY + row * down;
      const shift = offX + wrap(row, 2) * 0.5 * across;
      // A calm path between two rows
      const path = (x: number) => y + 0.23 + Math.sin(((x - offX) / across + row * 0.4 + wind) * (TAU / 4)) * 0.07;
      const run = (c: Ctx) => {
        for (let x = -halfX - 0.3; x <= halfX + 0.4; x += 0.15) c.lineTo(x, path(x));
      };
      pen.stroke(deep(look, gravel, 0.25), 0.29, run);
      pen.stroke(gravel, 0.25, run);
      for (const i of span(halfX, 0.22, shift, 0.3)) {
        const [a, b] = rolls(placeAt(row, i, 1), 2);
        pen.disc(deep(look, gravel, 0.2), shift + (i + a) * 0.22, path(shift + (i + a) * 0.22) + (b - 0.5) * 0.18, 0.018, 0.012);
      }
      const cols = span(halfX, across, shift, across);

      for (const col of cols) {
        const x = shift + col * across;
        const own = rolls(placeAt(row, col), 16);
        const story = wrap(col + row * 5 + Math.floor(firstStory * 8), 8);
        const n = col * 2 + row * 3 + Math.floor(firstColor * 30);
        const flip = own[0] < 0.5 && story !== 6;
        const side = flip ? -1 : 1;
        const tones = ring(rocks, n);
        const coat: Coat = { hair: story === 4 ? 1 : wrap(n + row, 4), tint: ring(mosses, n + 1), cap: ring(garden.colors, n) };
        const person = (px: number, py: number, s: number, k: number, pose: Pose, extra: Extras = {}, mirror = false, change: Partial<Wear> = {}) => pen.at(px, py, s, (p) => drawPerson(p, wearOf(look, placeAt(row, col, 4 + k), lawn, {
          top: distinct(lawn, [ring(garden.colors, n + k), ring(garden.colors, n + k + 1), white], 70), ...change,
        }), pose, extra), 0, mirror);

        // Beds of flowers between the stones
        const bx = x + across / 2;
        const by = y - 0.16 - own[1] * 0.1;
        if (own[2] < 0.75) {
          pen.ball(lerpColor(garden.brown, lawn, night ? 0.35 : 0.2), bx, by, 0.24, 0.1);
          for (let i = 0; i < 7; i++) {
            const [fx, fy] = [bx - 0.18 + i * 0.06, by - 0.05 + (i % 2) * 0.07];
            pen.line(garden.fern, 0.018, [fx, fy + 0.03], [fx, fy - 0.12]);
            const c = distinct(lawn, [ring(garden.colors, n + (i % 3)), white], 50);
            for (let k = 0; k < 5; k++) pen.disc(c, ...polar(0.032, (k / 5) * TAU, fx, fy - 0.14), 0.026);
            pen.disc(near(look, 48, 0.82), fx, fy - 0.14, 0.017);
          }
        } else {
          pen.at(bx, by + 0.05, 0.3, (p) => {
            boulder(p, ring(rocks, n + 2), LUMP, [-0.05, -0.1]);
            p.disc(ring(mosses, n), -0.1, -0.48, 0.2, 0.1);
          });
        }

        // ── The stones that are not only stones
        const base = y + 0.03;
        pen.disc(withAlpha(line, 0.24), x, base, 0.68 * stoneSize, 0.07);
        const awake = story === 0 || story === 4 || story === 6 || story === 2 || own[3] < share;
        const troll = (draw: (p: Pen) => void) => pen.at(x, base, stoneSize, draw, 0, flip);
        if (!awake) {
          // Only a stone. Or is it?
          troll((p) => {
            boulder(p, tones, shifted(LUMP, 0, -0.42, 0.95, 0.86), [-0.08, -0.5]);
            boulder(p, ring(rocks, n + 1), shifted(LUMP, 0.5, -0.16, 0.4, 0.36), [0.48, -0.2]);
            moss(p, garden, 0, -0.82, 0.62, coat.tint);
          });
        } else if (story === 0) {
          // Breakfast has been ready for some hundred years
          troll((p) => {
            sittingTroll(p, garden, tones, 'asleep', coat, [[-0.4, -0.2], [0.6, -0.62]]);
            p.limb(garden.brown, [[0.52, -0.3], [0.66, -0.9]], [0.024, 0.018]);
            p.at(0.68, -0.98, 1, (q) => {
              q.limb(tone(8, 0.42, 0.48), [[-0.22, 0.04], [0, -0.05], [0.22, 0.03]], [0.062, 0.072, 0.062]);
              for (const k of [-0.1, 0, 0.1]) q.line(lerpColor(tone(8, 0.42, 0.48), white, 0.45), 0.018, [k - 0.02, -0.06], [k + 0.02, 0.02]);
            }, -0.25);
          });
        } else if (story === 1 || story === 5) {
          troll((p) => lyingTroll(p, garden, tones, coat));
        } else if (story === 2) {
          troll((p) => sittingTroll(p, garden, tones, 'yawn', coat, [[-0.56, -1.0], [0.56, -1.0]], 0.06));
        } else if (story === 3) {
          troll((p) => sittingTroll(p, garden, tones, 'asleep', coat, [[-0.4, -0.2], [0.27, -0.55]], 0.16));
        } else if (story === 4) {
          // Only a little off the top
          troll((p) => sittingTroll(p, garden, tones, 'peek', coat, [[-0.4, -0.2], [0.4, -0.2]]));
          const lx = x + side * 0.56;
          for (const s of [-0.07, 0.07]) pen.line(line, 0.03, [lx + s, base + 0.05], [lx + s * 0.8, base - 0.66]);
          for (let i = 0; i < 5; i++) pen.line(line, 0.022, [lx - 0.065, base - 0.08 - i * 0.13], [lx + 0.065, base - 0.08 - i * 0.13]);
          person(lx, base - 0.6, 0.5, 1, { ...POSES.stand, hands: [[0.2, -0.86], [0.26, -0.78]], face: 1, arms: [-1, -1] }, {
            mood: 'smile', held: [null, (h) => {
              const steel = lerpColor(ink, pale, 0.72);
              h.limb(steel, [[0, 0], [0.2, -0.14]], [0.016, 0.01]);
              h.limb(steel, [[0, -0.05], [0.22, -0.04]], [0.016, 0.01]);
              for (const [a, b] of [[-0.04, 0.03], [-0.06, -0.05]]) h.arc(garden.colors[0], 0.024, a, b, 0.035, 0, TAU);
            }],
          }, !flip, { hat: 'straw', cut: 'trousers', child: false, sleeve: 0.5 });
          for (const [dx, dy] of [[0.36, -0.42], [0.28, -0.24], [0.42, -0.14]]) pen.limb(garden.fern, [[x + side * dx, base + dy], [x + side * (dx + 0.06), base + dy + 0.05]], [0.018, 0.006], 0);
        } else if (story === 6) {
          // Its place is empty; it goes on tiptoe to the other one
          const [hx, hy] = [x - 0.4, base - 0.02];
          pen.ball(lerpColor(garden.brown, lawn, 0.25), hx, hy, 0.28, 0.1);
          pen.disc(lerpColor(garden.brown, line, 0.35), hx + 0.02, hy + 0.012, 0.22, 0.066);
          for (const [i, dx] of [-0.36, -0.12, 0.12, 0.32].entries()) for (const k of [-0.5, 0, 0.5]) pen.line(garden.fern, 0.018, [hx + dx, hy + (i % 2 ? 0.12 : 0.08)], [hx + dx + k * 0.06, hy + (i % 2 ? 0.02 : -0.02)]);
          pen.at(x + 0.24, base, 0.98 * stoneSize, (p) => sneakingTroll(p, garden, tones, coat));
        } else {
          troll((p) => sittingTroll(p, garden, tones, own[4] < 0.5 ? 'asleep' : 'peek', coat, [[-0.18, -0.36], [0.2, -0.34]]));
        }

        // ── Who visits
        if (own[5] < life) {
          const px = x + side * 0.02;
          const walk = path(px + 0.3) + 0.05;
          if (story === 2) person(x - side * 0.6, walk, 0.5, 2, { ...POSES.stand, hands: [[0.08, -0.82], [0.14, -0.8]], face: 1, arms: [-1, -1] }, {
            mood: 'smile', held: [null, (h) => {
              h.box(line, -0.06, -0.075, 0.15, 0.11, 0.015);
              h.ball(lerpColor(ink, pale, 0.7), 0.1, -0.02, 0.035, 0.04);
              h.disc(garden.colors[1], -0.03, -0.09, 0.018);
            }],
          }, flip, { child: false, hat: 'straw' });
          else if (story === 1) {
            // A picnic in the shade
            const [cx, cy] = [x + side * 0.12, walk - 0.02];
            pen.poly(white, [[cx - 0.3, cy - 0.06], [cx + 0.26, cy - 0.06], [cx + 0.34, cy + 0.08], [cx - 0.36, cy + 0.08]]);
            for (let i = 0; i < 4; i++) pen.facet(garden.colors[0], [cx - 0.27 + i * 0.15, cy - 0.06], [cx - 0.2 + i * 0.15, cy - 0.06], [cx - 0.23 + i * 0.17, cy + 0.08], [cx - 0.32 + i * 0.17, cy + 0.08]);
            pen.ball(near(look, 35, 0.62), cx, cy - 0.03, 0.08, 0.05);
            person(cx - 0.32, cy + 0.03, 0.46, 3, { ...POSES.sit }, { mood: 'laugh' }, false);
            person(cx + 0.36, cy + 0.03, 0.42, 4, { ...POSES.sit }, { mood: 'smile' }, true, { child: true });
          } else if (story === 3) person(x + side * 0.36, base - 0.2, 0.36, 5, { ...POSES.sitFront, hands: [[-0.2, -0.62], [0.2, -0.12]], arms: [-1, -1] }, { mood: 'laugh' }, false, { child: true });
          else if (story === 5) pen.at(x + side * 0.12, base - 0.63 * stoneSize, 0.4, (p) => drawCat(p, distinct(lawn, [tone(28, 0.6), line], 50), line, 'sleep'), 0, flip);
          else if (story === 6) person(x - 0.62, walk + 0.02, 0.48, 6, { ...POSES.stand, hands: [[-0.1, -0.5], [0.09, -0.84]], face: 1, arms: [-1, -1] }, { mood: 'open' }, false, { child: false, specs: true });
          else if (story === 7) for (const [i, k] of [-1, 1].entries()) pen.at(x + k * 0.3 * stoneSize, base - 0.32 * stoneSize, 0.2, (p) => drawBird(p, distinct(lawn, [ring(garden.colors, n + i), white], 70), line, near(look, 40, 0.7)), 0, k > 0);
          else if (story === 0) pen.at(x + side * 0.62, walk + 0.02, 0.42, (p) => drawDog(p, tone(32, 0.6), line, garden.colors[0], 'sit'), 0, flip);
        }
        if (own[6] < life * 0.7 && story !== 2 && story !== 6) mushroom(pen, garden, x - side * 0.64, base + 0.02, 0.24, ring(garden.colors, n + 1));
      }
    }
    ctx.restore();
  },
};
