import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'riderSize', label: 'Rider Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loadKinds', label: 'Kinds of Loads', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'wireColours', label: 'Wire Colours', min: 1, max: 6, step: 1, defaultValue: 6 },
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

// ── Things bent from one wire ─────────

interface Road {
  look: Look;
  line: string;
  white: string;
  sky: string;
  earth: string;
  leaf: string;
  straw: string;
  red: string;
  colors: readonly string[];
}

/** One thick bright wire with a shine on it */
function wire(pen: Pen, road: Road, color: string, width: number, trace: (ctx: Ctx) => void) {
  pen.stroke(deep(road.look, color, 0.72), width + 0.02, trace);
  pen.stroke(color, width, trace);
  pen.ctx.save();
  pen.ctx.translate(-width * 0.12, -width * 0.2);
  pen.stroke(lerpColor(color, road.white, 0.6), width * 0.2, trace);
  pen.ctx.restore();
}

/** The loop that the wire makes at a corner */
const loop = (pen: Pen, road: Road, color: string, x: number, y: number, r = 0.036) => wire(pen, road, color, 0.026, (c) => c.arc(x, y, r, 0, TAU));

function wireWheel(pen: Pen, road: Road, color: string, x: number, y: number, r: number, turn: number) {
  const spokes = r > 0.35 ? 9 : r < 0.17 ? 4 : 6;
  for (let i = 0; i < spokes; i++) {
    const a = turn + (i / spokes) * TAU;
    pen.stroke(deep(road.look, color, 0.3), 0.018, (c) => {
      c.moveTo(x, y);
      c.lineTo(...polar(r, a, x, y));
    });
  }
  wire(pen, road, color, 0.05, (c) => c.arc(x, y, r, 0, TAU));
  loop(pen, road, color, x, y, 0.03);
}

interface Bike {
  back: Dot;
  front: Dot;
  seat: Dot;
  bar: Dot;
  crank: Dot;
}

/** Frame, fork, saddle and handlebar from one piece of wire */
function frame(pen: Pen, road: Road, color: string, { back, front, seat, bar, crank }: Bike) {
  const head: Dot = [bar[0] + 0.045, bar[1] + 0.12];
  const under: Dot = [seat[0] + 0.02, seat[1] + 0.05];
  wire(pen, road, color, 0.036, (c) => {
    c.moveTo(...back);
    c.lineTo(...crank);
    c.lineTo(...under);
    c.closePath();
    c.moveTo(...under);
    c.lineTo(...head);
    c.lineTo(...crank);
    c.moveTo(...front);
    c.lineTo(...head);
    c.lineTo(bar[0] + 0.03, bar[1] + 0.02);
    c.quadraticCurveTo(bar[0] + 0.02, bar[1] - 0.05, bar[0] - 0.06, bar[1]);
  });
  for (const spot of [crank, head, under]) loop(pen, road, color, ...spot);
  pen.limb(road.line, [[seat[0] - 0.1, seat[1] + 0.012], [seat[0], seat[1] + 0.02], [seat[0] + 0.08, seat[1] + 0.022]], [0.028, 0.026, 0.012]);
}

/** A thing for the back rack; it stands on zero, about 0.4 wide. Returns its height. */
function load(pen: Pen, road: Road, kind: number, k: number): number {
  const { look, line, white, straw, colors, leaf } = road;
  const [a, b] = [ring(colors, k), ring(colors, k + 2)];
  if (kind === 0) {
    // Baskets, one in the other
    for (let i = 0; i < 4; i++) {
      const y = -i * 0.13;
      pen.poly(i % 2 ? a : straw, [[-0.15, y], [0.15, y], [0.2, y - 0.15], [-0.2, y - 0.15]]);
      for (let j = 0; j < 5; j++) pen.facet(i % 2 ? white : line, [-0.17 + j * 0.07, y - 0.04], [-0.135 + j * 0.07, y - 0.11], [-0.1 + j * 0.07, y - 0.04]);
    }
    return 0.54;
  }
  if (kind === 1) {
    // Rolled mats
    for (const [i, [x, y]] of ([[-0.13, -0.09], [0.07, -0.09], [-0.03, -0.25]] as const).entries()) {
      const c = ring([a, straw, b], i);
      pen.ball(c, x, y, 0.1);
      pen.stroke(distinct(c, [white, line], 80), 0.016, (z) => {
        for (let q = 0; q <= 20; q++) z.lineTo(...polar(0.085 * (1 - q / 22), q * 0.63, x, y));
      });
    }
    return 0.35;
  }
  if (kind === 2) {
    // A crate with a hen
    pen.box(straw, -0.2, -0.28, 0.4, 0.28, 0.01);
    pen.flat(deep(look, straw, 0.6), -0.17, -0.22, 0.34, 0.17);
    for (let i = 0; i < 5; i++) pen.flat(straw, -0.155 + i * 0.07, -0.24, 0.028, 0.2);
    hen(pen, road, 0.02, -0.28, 0.24, white);
    return 0.5;
  }
  if (kind === 3) {
    // Pots, from the big one to the small one
    for (const [i, [y, r]] of ([[-0.13, 0.17], [-0.34, 0.12], [-0.49, 0.085]] as const).entries()) {
      const c = ring([road.red, a, b], i);
      pen.ball(c, 0, y, r, r * 0.8);
      pen.stroke(distinct(c, [white, line], 90), 0.02, (z) => {
        for (let q = 0; q <= 8; q++) z.lineTo(-r * 0.8 + (q / 8) * r * 1.6, y + (q % 2 ? -0.02 : 0.02));
      });
      pen.box(c, -r * 0.5, y - r * 0.95, r, r * 0.26, 0.01);
    }
    return 0.6;
  }
  if (kind === 4) {
    // Bananas and more bananas
    const yellow = near(look, 50, 0.76);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 5 - i; j++) pen.limb(yellow, [[-0.17 + j * 0.08 + i * 0.04, -0.03 - i * 0.12], [-0.15 + j * 0.08 + i * 0.04, -0.09 - i * 0.12], [-0.17 + j * 0.08 + i * 0.04, -0.15 - i * 0.12]], [0.016, 0.036, 0.013]);
    pen.limb(leaf, [[-0.02, -0.38], [0, -0.48]], [0.03, 0.015]);
    return 0.45;
  }
  // Folded cloth
  for (let i = 0; i < 5; i++) {
    const c = ring(colors, k + i);
    pen.box(c, -0.18 + (i % 2) * 0.02, -0.09 - i * 0.092, 0.35, 0.09, 0.02);
    const d = distinct(c, [white, line], 90);
    for (let j = 0; j < 6; j++) if (i % 2) pen.disc(d, -0.12 + j * 0.055, -0.045 - i * 0.092, 0.014);
    else pen.facet(d, [-0.155 + j * 0.055, -0.015 - i * 0.092], [-0.13 + j * 0.055, -0.075 - i * 0.092], [-0.105 + j * 0.055, -0.015 - i * 0.092]);
  }
  return 0.48;
}

/** Turned to the right, one unit high */
function hen(pen: Pen, road: Road, x: number, y: number, size: number, color: string, legs = false) {
  const { line, red, look } = road;
  pen.at(x, y, size, (p) => {
    const beak = near(look, 42, 0.68);
    if (legs) for (const s of [0.0, 0.16]) p.line(beak, 0.05, [s, -0.2], [s + 0.02, 0]);
    p.blob(color, [[-0.62, -0.78], [-0.4, -0.55], [-0.05, -0.58], [0.12, -0.92], [0.32, -1.02], [0.46, -0.86], [0.4, -0.5], [0.24, -0.2], [-0.1, -0.12], [-0.42, -0.28]]);
    p.limb(lerpColor(color, line, 0.25), [[-0.3, -0.45], [-0.08, -0.32], [0.12, -0.42]], [0.04, 0.12, 0.03]);
    for (const [a, r] of [[0.18, 0.07], [0.3, 0.085], [0.41, 0.065]]) p.ball(red, a, -1.04 - (r > 0.08 ? 0.03 : 0), r);
    p.poly(beak, [[0.43, -0.93], [0.64, -0.85], [0.43, -0.78]]);
    p.ball(red, 0.43, -0.71, 0.05, 0.075);
    p.disc(distinct(color, [line, road.white], 90), 0.33, -0.89, 0.04);
  });
}

// scheme-mode: semantic — bg tints the sky, foregrounds become wires, clothes and loads
export const wireBicycleRiders: PatternGenerator = {
  name: 'wire-bicycle-riders',
  displayName: 'Wire Bicycle Riders',
  description:
    'Bicycles bent from one long wire ride along the red road: one rider has lost a wheel and has not noticed, one carries nine cousins, a chicken does the pedalling, and the builder runs behind with pliers and good advice.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const riderSize = getParam(options, paramDefs, 'riderSize');
    const loadKinds = getParam(options, paramDefs, 'loadKinds');
    const wireColours = getParam(options, paramDefs, 'wireColours');
    const plainLook = lookOf(bg, fgColors);
    const look: Look = { ...plainLook, skins: plainLook.skins.length > 4 ? plainLook.skins.filter((_, i) => i !== 0 && i !== 5) : plainLook.skins };
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstStory, firstColor] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openFrame(ctx, options, look, unitOf(options, getParam(options, paramDefs, 'granularity'), 0.285, 78), 0.0075);

    const line = lerpColor(ink, near(look, 20, 0.12), 0.25);
    const white = lerpColor(pale, near(look, 45, 0.94), 0.2);
    const tone = (hue: number, day: number, dark = day + 0.1) => near(look, hue, night ? dark : day);
    const sky = calm(look, 48, 0.88, 0.17, 0.35);
    const earth = near(look, 14, night ? 0.36 : 0.52);
    const road: Road = {
      look, line, white, sky, earth,
      leaf: tone(125, 0.42, 0.44),
      straw: near(look, 38, night ? 0.62 : 0.68),
      red: tone(5, 0.46, 0.52),
      colors: single ? [near(look, 0, 0.36), near(look, 0, 0.6), line] : [tone(212, 0.38, 0.52), tone(5, 0.46, 0.54), tone(160, 0.42), tone(300, 0.42, 0.54), tone(24, 0.56, 0.62), tone(48, 0.68, 0.74)],
    };

    const [across, down] = [2.02, 1.86];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.9 + 0.3];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of span(halfY, down, offY, 2, 0.5)) {
      const y = offY + row * down;
      const shift = offX + (wrap(row, 2) - 0.5) * across * 0.5;
      const [back, front] = [y - 0.16, y + 0.13];
      // The road with a border of triangles
      pen.flat(earth, -halfX - 0.1, back, halfX * 2 + 0.2, front - back);
      pen.flat(lerpColor(earth, white, 0.2), -halfX - 0.1, y - 0.02, halfX * 2 + 0.2, 0.05);
      const hem = ring(road.colors, row + Math.floor(firstColor * 5));
      pen.flat(line, -halfX - 0.1, front, halfX * 2 + 0.2, 0.17);
      pen.flat(hem, -halfX - 0.1, front + 0.015, halfX * 2 + 0.2, 0.14);
      const teeth = distinct(hem, [white, line], 90);
      for (const i of span(halfX, 0.17, shift, 0.3)) {
        const x = shift + i * 0.17;
        pen.facet(teeth, [x, front + 0.14], [x + 0.085, front + 0.03], [x + 0.17, front + 0.14]);
        pen.disc(teeth, x, front + 0.045, 0.018);
      }

      // Few trees, flat and wide
      for (const col of span(halfX, across, shift, across)) {
        const [a, b, c] = rolls(placeAt(row, col, 1), 3);
        const x = shift + (col + 0.5 + (a - 0.5) * 0.1) * across;
        if (b < 0.3) continue;
        const tall = 0.95 + c * 0.2;
        const crown = lerpColor(road.leaf, sky, 0.35);
        const trunk = lerpColor(tone(20, 0.3, 0.32), sky, 0.3);
        for (const [dx, dy] of [[-0.22, 0.1], [0.02, 0], [0.24, 0.12]]) pen.limb(trunk, [[x, back + 0.01], [x + dx * 0.15, back - tall * 0.55], [x + dx, back - tall + dy]], [0.035, 0.025, 0.014], 0);
        for (const [dx, dy, r] of [[-0.24, 0.07, 0.22], [0.25, 0.09, 0.2], [0.02, -0.03, 0.29]]) pen.disc(crown, x + dx, back - tall + dy, r, r * 0.32);
      }
      for (const i of span(halfX, 0.4, shift, 0.4)) {
        const [a, b] = rolls(placeAt(row, i, 2), 2);
        pen.disc(lerpColor(earth, line, 0.3), shift + (i + a) * 0.4, y + 0.06 + b * 0.05, 0.016 + b * 0.02, 0.012);
      }

      for (const col of span(halfX, across, shift, across)) {
        const x = shift + col * across;
        const own = rolls(placeAt(row, col), 14);
        const turn = col + row * 4 + Math.floor(firstStory * 48);
        // Every second one is one of the four that everybody talks about
        const story = wrap(turn, 2) ? 4 + wrap(Math.floor(turn / 2) + row, 6) : wrap(turn / 2, 4);
        const n = col * 2 + row * 3 + Math.floor(firstColor * 30);
        const steel = distinct(sky, [ring(road.colors, wrap(n, wireColours)), night ? white : line], 55);
        const flip = own[0] < 0.35;
        const spin = own[1] * TAU;
        const kindOf = (k: number) => wrap(n + k, loadKinds);

        pen.at(x, y, riderSize, (p) => {
          const shade = (px: number, w: number) => p.disc(withAlpha(line, 0.28), px, 0.012, w, 0.03);
          const wearFor = (k: number, change: Partial<Wear> = {}): Wear => wearOf(look, placeAt(row, col, 4 + k), sky, {
            top: distinct(sky, [ring(road.colors, n + k + 2), ring(road.colors, n + k + 3), night ? white : line], 60), cloth: ring([1, 2, 5, 6, 4], n + k), sleeve: 0.4, cut: k % 3 === 2 ? 'shorts' : 'trousers', child: false,
            hat: ring<Hat>(['none', 'straw', 'band', 'cap', 'none', 'turban'], n + k), ...change,
          });
          /** A rider for that bicycle: from the saddle to the pedals and the bar */
          const rider = (bike: Bike, k: number, extra: Extras = {}, change: Partial<Wear> = {}, s = 0.84, lean = 0.1, feet?: readonly [Dot, Dot]) => {
            const to = ([px, py]: Dot): Dot => [px / s, py / s];
            const kick = 0.085;
            const [hx, hy] = to(bike.seat);
            p.at(0, 0, s, (q) => drawPerson(q, wearFor(k, change), {
              hip: [hx, hy - 0.04], neck: [hx + lean, hy - 0.335], hands: [to([bike.bar[0] - 0.02, bike.bar[1] - 0.01]), to([bike.bar[0] - 0.05, bike.bar[1] + 0.005])],
              feet: feet ? [to(feet[0]), to(feet[1])] : [to([bike.crank[0] - kick, bike.crank[1] - 0.035]), to([bike.crank[0] + kick, bike.crank[1] + 0.06])],
              face: 1, arms: [-1, -1], legs: [-1, -1],
            }, { mood: 'smile', ...extra }));
          };
          const pedals = ({ crank: [cx, cy] }: Bike) => {
            p.line(line, 0.03, [cx - 0.08, cy - 0.04], [cx + 0.08, cy + 0.06]);
            p.ball(steel, cx, cy, 0.03);
          };
          const plain: Bike = { back: [-0.44, -0.29], front: [0.44, -0.29], seat: [-0.17, -0.62], bar: [0.15, -0.76], crank: [-0.06, -0.3] };
          const rack = (from: Dot, to: Dot) => {
            wire(p, road, steel, 0.03, (c) => {
              c.moveTo(...from);
              c.lineTo(...to);
              c.lineTo(to[0] + 0.02, -0.3);
            });
          };
          const stack = (px: number, py: number, k: number, size = 1) => p.at(px, py, size, (q) => {
            const high = load(q, road, kindOf(k), n + k);
            if (own[2] < 0.6) q.at(0.01, -high, 0.72, (z) => load(z, road, kindOf(k + 1), n + k + 3));
          });

          if (story === 0) {
            // Where is the front wheel?
            shade(-0.44, 0.24);
            shade(-0.94, 0.2);
            wireWheel(p, road, steel, -0.94, -0.27, 0.24, spin);
            for (const [dy, l] of [[-0.42, 0.16], [-0.28, 0.2], [-0.14, 0.14]]) p.line(lerpColor(sky, line, 0.55), 0.018, [-0.7, dy], [-0.7 + l * 0.8, dy]);
            wireWheel(p, road, steel, -0.44, -0.27, 0.24, spin);
            frame(p, road, steel, plain);
            pedals(plain);
            loop(p, road, steel, 0.44, -0.29, 0.034);
            rider(plain, 0, { mood: 'laugh', held: [null, null] }, { hat: 'straw' });
          } else if (story === 1) {
            // Nine cousins and a tenth who pedals
            const long: Bike = { back: [-0.72, -0.25], front: [0.72, -0.25], seat: [0.22, -0.58], bar: [0.5, -0.72], crank: [0.32, -0.26] };
            shade(0, 0.9);
            for (const s of [-0.72, 0.72]) wireWheel(p, road, steel, s, -0.25, 0.22, spin);
            wire(p, road, steel, 0.034, (c) => {
              c.moveTo(-0.92, -0.5);
              c.lineTo(0.2, -0.5);
              c.moveTo(-0.72, -0.25);
              c.lineTo(-0.55, -0.5);
              c.lineTo(-0.3, -0.25);
              c.lineTo(-0.08, -0.5);
            });
            frame(p, road, steel, { ...long, back: [-0.3, -0.25] });
            wire(p, road, steel, 0.034, (c) => {
              c.moveTo(-0.72, -0.25);
              c.lineTo(0.32, -0.26);
            });
            const seats: readonly (readonly [number, number])[] = [[-0.82, 0], [-0.58, 0], [-0.34, 0], [-0.1, 0], [-0.7, 1], [-0.46, 1], [-0.22, 1], [-0.58, 2], [-0.34, 2]];
            for (const level of [2, 1, 0]) for (const [i, [px, l]] of seats.entries()) if (l === level) {
              const up = wrap(i + n, 3) === 0 || l === 2;
              p.at(px, -0.51 - l * 0.35, 0.56, (q) => drawPerson(q, wearFor(20 + i, { child: true, cut: 'shorts', hat: i % 4 ? 'none' : 'cap', beard: 0, specs: false }), { ...POSES.sitFront, ...(up ? { hands: [[-0.23, -0.6], [0.23, -0.6]] as const, arms: [-1, 1] as const } : {}) }, { mood: ring<Mood>(['laugh', 'smile', 'open'], i + n) }));
            }
            pedals(long);
            rider(long, 1, { mood: 'sour' }, { hat: 'cap' }, 0.8);
          } else if (story === 2) {
            // The chicken does the work
            const tall: Bike = { back: [-0.42, -0.29], front: [0.46, -0.29], seat: [0.06, -0.52], bar: [0.24, -0.74], crank: [0.05, -0.27] };
            shade(0, 0.7);
            for (const s of [-0.42, 0.46]) wireWheel(p, road, steel, s, -0.27, 0.24, spin);
            frame(p, road, steel, tall);
            rack([0.02, -0.52], [-0.52, -0.52]);
            p.at(-0.34, -0.55, 0.84, (q) => drawPerson(q, wearFor(2, { hat: 'straw' }), { hip: [0, -0.05], neck: [-0.14, -0.33], hands: [[-0.3, -0.12], [0.06, -0.2]], feet: [[0.2, 0.3], [0.32, 0.22]], face: 1, arms: [1, -1], legs: [-1, -1] }, { mood: 'closed' }));
            const beak = near(look, 42, 0.68);
            for (const [dx, dy] of [[-0.08, -0.03], [0.08, 0.06]]) p.line(beak, 0.026, [0.06, -0.52], [0.08 + dx, -0.4], [0.05 + dx, -0.27 + dy]);
            pedals(tall);
            hen(p, road, 0.05, -0.44, 0.48, white);
            p.limb(lerpColor(white, line, 0.2), [[0.06, -0.62], [0.16, -0.64], [0.21, -0.73]], [0.05, 0.04, 0.016]);
          } else if (story === 3) {
            // The builder with his advice
            shade(0.3, 0.6);
            shade(-0.62, 0.18);
            p.at(0.3, 0, 1, (q) => {
              for (const s of [-0.44, 0.44]) wireWheel(q, road, steel, s, -0.27, s < 0 ? 0.24 : 0.2, spin);
              frame(q, road, steel, plain);
              pedals(plain);
            });
            p.at(0.3, 0, 1, () => rider(plain, 3, { mood: 'open' }));
            p.at(-0.62, 0, 0.84, (q) => drawPerson(q, wearFor(4, { hat: 'cap', cloth: 0, cut: 'trousers' }), { ...POSES.run, hands: [[-0.2, -0.56], [0.36, -0.66]] }, {
              mood: 'open', held: [null, (h) => {
                const tool = ring(road.colors, n + 1);
                for (const s of [-1, 1]) {
                  h.limb(tool, [[-0.05 * s - 0.02, 0.1], [-0.045 * s, 0.02], [0.0, -0.06]], [0.018, 0.018, 0.016]);
                  h.limb(lerpColor(ink, pale, 0.5), [[0, -0.06], [s * 0.045, -0.13], [s * 0.012, -0.19]], [0.02, 0.022, 0.01]);
                }
              }],
            }));
            const cry = distinct(sky, [road.red, line], 60);
            for (const a of [-0.55, -0.2, 0.15]) p.line(cry, 0.024, polar(0.2, a, -0.5, -0.8), polar(0.3, a, -0.5, -0.8));
          } else if (story === 4) {
            // The high wheel
            shade(0.1, 0.4);
            shade(-0.52, 0.1);
            const high: Bike = { back: [-0.52, -0.13], front: [0.12, -0.45], seat: [0.02, -0.93], bar: [0.32, -1.06], crank: [0.12, -0.48] };
            wireWheel(p, road, steel, -0.52, -0.13, 0.1, spin);
            wireWheel(p, road, steel, 0.12, -0.45, 0.42, spin);
            wire(p, road, steel, 0.036, (c) => {
              c.moveTo(-0.52, -0.13);
              c.quadraticCurveTo(-0.42, -0.86, 0.12, -0.92);
              c.lineTo(0.12, -0.45);
              c.moveTo(0.12, -0.92);
              c.lineTo(0.34, -1.05);
            });
            loop(p, road, steel, 0.12, -0.92);
            p.limb(line, [[-0.06, -0.92], [0.02, -0.91], [0.1, -0.91]], [0.026, 0.026, 0.012]);
            pedals(high);
            rider(high, 5, { mood: 'calm' }, { hat: 'topper', cloth: 3, sleeve: 1, cut: 'trousers' }, 0.84, 0.04);
          } else if (story === 5) {
            // A goat goes by trailer
            shade(-0.05, 0.95);
            p.at(0.38, 0, 0.94, (q) => {
              for (const s of [-0.44, 0.44]) wireWheel(q, road, steel, s, -0.27, 0.24, spin);
              frame(q, road, steel, plain);
              pedals(plain);
            });
            wire(p, road, steel, 0.032, (c) => {
              c.moveTo(-0.04, -0.27);
              c.lineTo(-0.3, -0.24);
              c.lineTo(-0.3, -0.24);
              c.moveTo(-0.95, -0.24);
              c.lineTo(-0.28, -0.24);
            });
            p.at(-0.64, -0.25, 0.62, (q) => drawGoat(q, white, tone(20, 0.36, 0.4), lerpColor(ink, pale, 0.6), true));
            wire(p, road, steel, 0.03, (c) => {
              c.moveTo(-0.95, -0.24);
              c.lineTo(-0.99, -0.46);
              c.lineTo(-0.29, -0.46);
              c.lineTo(-0.3, -0.24);
              for (const q of [-0.82, -0.64, -0.46]) {
                c.moveTo(q, -0.24);
                c.lineTo(q, -0.46);
              }
            });
            wireWheel(p, road, steel, -0.62, -0.16, 0.13, spin);
            p.at(0.38, 0, 0.94, () => rider(plain, 6));
          } else if (story === 6) {
            // Three wheels and a tower in front
            shade(0.05, 0.85);
            const trike: Bike = { back: [-0.52, -0.27], front: [0.14, -0.3], seat: [-0.36, -0.6], bar: [-0.03, -0.74], crank: [-0.24, -0.29] };
            wireWheel(p, road, steel, -0.52, -0.27, 0.24, spin);
            frame(p, road, steel, trike);
            stack(0.42, -0.36, 1, 1.08);
            wire(p, road, steel, 0.034, (c) => {
              c.moveTo(0.1, -0.52);
              c.lineTo(0.12, -0.34);
              c.lineTo(0.74, -0.34);
              c.lineTo(0.78, -0.52);
            });
            for (const s of [0.24, 0.62]) wireWheel(p, road, steel, s, -0.18, 0.15, spin);
            pedals(trike);
            rider(trike, 7);
          } else if (story === 7) {
            // Only the one in front knows about the pedals
            shade(0, 0.85);
            const lead: Bike = { back: [-0.62, -0.27], front: [0.68, -0.27], seat: [0.1, -0.61], bar: [0.42, -0.75], crank: [0.2, -0.29] };
            for (const s of [-0.62, 0.68]) wireWheel(p, road, steel, s, -0.27, 0.24, spin);
            const rear: Bike = { back: [-0.62, -0.27], front: [0.2, -0.29], seat: [-0.36, -0.61], bar: [-0.05, -0.73], crank: [-0.26, -0.29] };
            frame(p, road, steel, rear);
            frame(p, road, steel, { ...lead, back: [-0.26, -0.29] });
            pedals(lead);
            rider(rear, 9, { mood: 'closed' }, {}, 0.84, -0.06, [[-0.1, -0.34], [-0.04, -0.4]]);
            rider(lead, 8, { mood: 'sour' });
          } else if (story === 8) {
            // Too much on the rack
            shade(0, 0.7);
            for (const s of [-0.44, 0.44]) wireWheel(p, road, steel, s, -0.27, 0.24, spin);
            rack([-0.15, -0.58], [-0.66, -0.58]);
            stack(-0.47, -0.6, 2, 0.95);
            frame(p, road, steel, plain);
            pedals(plain);
            rider(plain, 10);
          } else {
            // Bought for the small brother
            shade(0, 0.36);
            const small: Bike = { back: [-0.22, -0.13], front: [0.24, -0.13], seat: [-0.09, -0.34], bar: [0.14, -0.5], crank: [0, -0.16] };
            for (const s of [-0.22, 0.24]) wireWheel(p, road, steel, s, -0.13, 0.11, spin);
            frame(p, road, steel, small);
            pedals(small);
            rider(small, 11, { mood: 'smile' }, { wide: 1.2 }, 1.02, 0.08);
            p.at(-0.62, 0, 0.42, (q) => drawDog(q, tone(35, 0.6), line, road.red, 'run'));
          }
        }, 0, flip);
      }
    }
    ctx.restore();
  },
};
