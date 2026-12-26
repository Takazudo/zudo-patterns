import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'soleSize', label: 'Sandal Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strapPattern', label: 'Strap Pattern (plain to rich)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** The numbers from `first` to `last` in an order of their own */
function shuffledOrder(rand: Rand, count: number): number[] {
  const keys = rolls(rand, count);
  return keys.map((_, i) => i).sort((a, b) => keys[a] - keys[b]);
}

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
    brights: single ? tones([0.6, 0.34, 0.78]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a5840', '#e3ab82', '#74483a', '#b0764f'] : tones([0.98, 0.76, 0.64, 0.88, 0.7, 0.82]),
    hairs: warm ? ['#33252a', '#6b4027', '#26211f', '#b0622f', '#d9a24e', '#4a3029'] : tones(night ? [0.3, 0.44, 0.22, 0.36, 0.5, 0.26] : [0.08, 0.3, 0.02, 0.36, 0.42, 0.16]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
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
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 4);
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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

const soft = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.2, alpha = 0.24) => pen.disc(withAlpha(pen.look.ink, alpha), x, y, rx, ry);

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'open' | 'closed' | 'calm' | 'sour' | 'tongue' | 'sleep' | 'wow' | 'puff';
type HatName = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'veil' | 'turban' | 'helmet' | 'chef' | 'beret' | 'topper' | 'bow' | 'visor';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: HatName;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald on top, 7 bob, 8 quiff */
  style: number;
  /** 0 none, 1 moustache, 2 full beard */
  beard: number;
  specs: boolean;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  cut: 'trousers' | 'shorts' | 'skirt' | 'dress';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.9 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  apron?: string;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 16);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const old = own[3] < 0.16;
  const hair = distinct(skin, [old ? lerpColor(ink, pale, 0.76) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  const style = Math.floor(own[8] * 9);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style,
    beard: style === 0 || style === 6 || style === 8 ? (own[12] < 0.3 ? 1 : own[12] < 0.55 ? 2 : 0) : 0,
    specs: own[13] < 0.2,
    cloth: Math.floor(own[9] * 5),
    cut: style === 0 || style === 6 || style === 8 ? (own[10] < 0.2 ? 'shorts' : 'trousers') : own[10] < 0.28 ? 'skirt' : own[10] < 0.55 ? 'dress' : 'trousers',
    sleeve: own[11] < 0.35 ? 0.45 : 0.95,
    build: 0.92 + own[14] ** 2 * 0.42,
    child: false,
  };
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1, 0 for straight */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1), or between */
  face?: number;
  back?: boolean;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
}

const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm; same place */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arms in front */
  lap?: (pen: Pen) => void;
}

const HATS: Record<HatName, (pen: Pen, color: string, trim: string, face: number) => void> = {
  none: () => undefined,
  cap: (pen, color, trim, face) => {
    pen.form(color, (c) => {
      c.moveTo(-1.06, -0.36);
      c.bezierCurveTo(-1.1, -1.5, 1.1, -1.5, 1.06, -0.36);
      c.quadraticCurveTo(0, -0.64, -1.06, -0.36);
    });
    pen.form(deep(pen.look, color, 0.24), (c) => {
      const s = face * 0.7;
      c.moveTo(s - 0.72 + Math.abs(s) * 0.4, -0.52);
      c.quadraticCurveTo(s * 1.5, -0.12, s + 0.72 - Math.abs(s) * 0.4 + s * 0.4, -0.5);
      c.quadraticCurveTo(s, -0.8, s - 0.72 + Math.abs(s) * 0.4, -0.52);
    });
    pen.disc(trim, face * 0.2, -1.2, 0.14, 0.1);
  },
  straw: (pen, color, trim, face) => {
    pen.ball(color, 0, -0.52, 1.8, 0.36, face * -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.88, -0.56);
      c.bezierCurveTo(-0.86, -1.6, 0.86, -1.6, 0.88, -0.56);
      c.quadraticCurveTo(0, -0.38, -0.88, -0.56);
    });
    pen.stroke(trim, 0.2, (c) => {
      c.moveTo(-0.84, -0.7);
      c.quadraticCurveTo(0, -0.5, 0.84, -0.7);
    });
  },
  bobble: (pen, color, trim) => {
    pen.form(color, (c) => {
      c.moveTo(-1.06, -0.34);
      c.bezierCurveTo(-1.1, -1.66, 1.1, -1.66, 1.06, -0.34);
      c.closePath();
    });
    pen.limb(trim, [[-1.02, -0.4], [0, -0.56], [1.02, -0.4]], [0.17, 0.18, 0.17]);
    pen.ball(trim, 0, -1.46, 0.3);
  },
  band: (pen, color) => pen.stroke(color, 0.24, (c) => {
    c.moveTo(-1, -0.3);
    c.quadraticCurveTo(0, -0.7, 1, -0.3);
  }),
  scarf: (pen, color, trim) => {
    pen.form(color, (c) => {
      c.moveTo(-1.04, 0.16);
      c.bezierCurveTo(-1.3, -1.5, 1.3, -1.5, 1.04, 0.16);
      c.quadraticCurveTo(0.84, -0.42, 0, -0.6);
      c.quadraticCurveTo(-0.84, -0.42, -1.04, 0.16);
    });
    for (const [x, y] of [[-0.5, -0.86], [0, -1], [0.5, -0.86]]) pen.disc(trim, x, y, 0.09);
  },
  veil: (pen, color) => {
    pen.form(color, (c) => {
      c.moveTo(0, -1.2);
      c.bezierCurveTo(1.5, -1.1, 1.24, 0.5, 1.16, 1.3);
      c.quadraticCurveTo(0, 1.72, -1.16, 1.3);
      c.bezierCurveTo(-1.24, 0.5, -1.5, -1.1, 0, -1.2);
      c.moveTo(0, -0.66);
      c.bezierCurveTo(-0.72, -0.62, -0.92, 0.1, -0.7, 0.6);
      c.quadraticCurveTo(-0.42, 1.0, 0, 1.0);
      c.quadraticCurveTo(0.42, 1.0, 0.7, 0.6);
      c.bezierCurveTo(0.92, 0.1, 0.72, -0.62, 0, -0.66);
    });
    pen.curve(deep(pen.look, color, 0.3), 0.06, [[-0.8, 0.9], [-0.1, 1.24], [0.86, 1.06]]);
  },
  turban: (pen, color) => {
    pen.blob(color, [[-1.1, -0.28], [-1.24, -0.86], [-0.6, -1.5], [0.5, -1.54], [1.24, -0.9], [1.1, -0.28], [0, -0.6]]);
    for (const k of [0, 1, 2]) pen.curve(deep(pen.look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.5 - k * 0.3], [-0.1 + k * 0.16, -0.72 - k * 0.3], [1 - k * 0.06, -0.62 - k * 0.3]]);
  },
  helmet: (pen, color, trim) => {
    pen.form(color, (c) => {
      c.moveTo(-1.1, -0.26);
      c.bezierCurveTo(-1.14, -1.6, 1.14, -1.6, 1.1, -0.26);
      c.quadraticCurveTo(0, -0.5, -1.1, -0.26);
    });
    pen.stroke(trim, 0.2, (c) => {
      c.moveTo(0, -1.24);
      c.lineTo(0, -0.44);
    });
  },
  chef: (pen, color) => {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.84, -1.34, 1.68, 0.9, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(pen.look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.8]);
  },
  beret: (pen, color) => {
    pen.blob(color, [[-1.0, -0.46], [-1.34, -0.92], [-0.6, -1.36], [0.6, -1.3], [1.2, -0.86], [0.96, -0.44], [0, -0.62]]);
    pen.line(deep(pen.look, color, 0.5), 0.1, [0.05, -1.3], [0.12, -1.56]);
  },
  topper: (pen, color, trim) => {
    pen.box(color, -0.74, -1.9, 1.48, 1.3, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.34, -0.72, 2.68, 0.22, 0.1);
    pen.flat(trim, -0.7, -0.98, 1.4, 0.24);
  },
  bow: (pen, color) => {
    for (const side of [-1, 1]) pen.poly(color, [[0.3, -1.06], [0.3 + side * 0.6, -1.4], [0.3 + side * 0.6, -0.76]]);
    pen.ball(color, 0.3, -1.07, 0.16);
  },
  visor: (pen, color, _, face) => {
    pen.stroke(color, 0.2, (c) => {
      c.moveTo(-1, -0.3);
      c.quadraticCurveTo(0, -0.62, 1, -0.3);
    });
    pen.form(color, (c) => {
      const s = face * 0.6;
      c.moveTo(s - 0.76, -0.46);
      c.quadraticCurveTo(s * 1.5, 0, s + 0.76, -0.46);
      c.quadraticCurveTo(s, -0.62, s - 0.76, -0.46);
    });
  },
};

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs' | 'hat' | 'hatColor' | 'trim'>, face: number, back: boolean, mood: Mood, extra?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, beard, specs, hat, hatColor } = wear;
  const covered = hat === 'veil';
  const style = covered ? 0 : wear.style;
  const way = face < 0 ? -1 : 1;
  const topped = hat === 'chef' || hat === 'turban' || hat === 'helmet' || hat === 'cap' || hat === 'bobble' || hat === 'topper';
  const hatTrim = distinct(hatColor, [wear.trim, look.pale, look.ink], 90);
  if (style === 2 && !topped) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) pen.limb(hair, [[-way * 0.7, -0.5], [-way * 1.45, -0.3], [-way * 1.52, 0.72]], [0.3, 0.36, 0.1]);
  if (!back) {
    if (style === 5) for (const side of face ? [-way] : [-1, 1]) {
      pen.limb(hair, [[side * 0.8, 0.1], [side * 1.18, 0.7], [side * 1.12, 1.4]], [0.3, 0.27, 0.13]);
      pen.ball(look.pale, side * 1.13, 1.16, 0.18, 0.12, 0, 0.05);
    }
    if (style === 1) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 7) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.92, -0.16 + Math.sin(i * 0.4 + 2.72) * (topped ? 0.6 : 0.92), 0.36, 0.36, 0, pen.rim * 0.8);
  }
  if (!covered) for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 1 ? 1.36 : style === 7 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    HATS[hat](pen, hatColor, hatTrim, 0);
    extra?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else if (style === 8) pen.blob(hair, [[-1.02, 0.02], [-0.98, -0.7], [-0.4, -1.12], [0.3 + s, -1.46], [0.98 + s * 0.4, -1.3], [0.92, -0.8], [1.02, 0], [0.8, -0.44], [0.2 + s, -0.56], [-0.7, -0.4]]);
  else if (!covered) pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 1 || style === 5) {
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
  const gap = (side: number) => s + side * 0.35 * (1 - (side * face > 0 ? Math.abs(face) * 0.26 : 0));
  const [a, b] = [gap(-1), gap(1)];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    const out = x < s ? -1 : 1;
    pen.disc(blush, x + out * 0.2 * (1 - Math.abs(face) * 0.5), 0.36, mood === 'puff' ? 0.24 : 0.17, mood === 'puff' ? 0.2 : 0.12);
    if (mood === 'laugh') pen.arc(line, 0.09, x, eyeY + 0.08, 0.14, 1.1 * Math.PI, 1.9 * Math.PI);
    else if (mood === 'closed' || mood === 'sleep') pen.arc(line, 0.09, x, eyeY - 0.06, 0.14, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (mood === 'wow') pen.arc(line, 0.07, x, -0.12, 0.17, 1.2 * Math.PI, 1.8 * Math.PI);
    if (mood === 'sour' || mood === 'tongue') pen.line(line, 0.08, [x - 0.15, -0.24 - (mood === 'sour' ? -out * 0.06 : 0.04)], [x + 0.15, -0.24 + (mood === 'sour' ? -out * 0.06 : -0.04)]);
    if (specs) pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open' || mood === 'wow') pen.disc(line, s, y + 0.02, 0.14, 0.17);
  else if (mood === 'puff') pen.disc(line, s, y, 0.08, 0.08);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm' || mood === 'sleep') pen.line(line, 0.09, [s - 0.13, y], [s + 0.13, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  if (mood === 'tongue') pen.form(near(look, 355, 0.56), (c) => {
    c.moveTo(s + 0.02, y + 0.03);
    c.lineTo(s + 0.24, y - 0.02);
    c.quadraticCurveTo(s + 0.34, y + 0.32, s + 0.18, y + 0.32);
    c.quadraticCurveTo(s + 0.04, y + 0.3, s + 0.02, y + 0.03);
  }, 0.05);
  HATS[hat](pen, hatColor, hatTrim, face);
  extra?.(pen);
}

/** A hand at the end of an arm that comes from `angle`. Large ones show thumb and fingers. */
function drawHand(pen: Pen, skin: string, x: number, y: number, angle: number, side: number) {
  if (pen.pixel < 130) {
    pen.ball(skin, x, y, 0.03);
    return;
  }
  pen.at(x, y, 0.03, (p) => {
    p.limb(skin, [[-0.2, -side * 0.5], [0.4, -side * 1.15]], [0.36, 0.3], p.rim);
    p.form(skin, (c) => c.roundRect(-0.9, -0.92, 2.1, 1.84, 0.8));
    const line = deep(pen.look, skin, 0.45);
    for (const k of [-0.42, 0, 0.42]) p.line(line, 0.13, [0.5, k], [1.1, k]);
  }, angle, false, Math.max(0.3, pen.rim / 0.034));
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 0, back = false, nod = 0, mood = 'smile', arms = [1, -1], legs = [0, 0] } = pose;
  const { skin, top, low, trim, shoe, build, cloth, cut, child, sleeve, apron } = wear;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * build, neck[1] + uy * along - (ux / spine) * across * build];
  const slim = 1 - Math.abs(face) * 0.24;
  const lean = Math.atan2(-ux, uy);
  const thick = 0.86 + (build - 1) * 0.6 + 0.14;

  const leg = (i: 0 | 1, far: boolean) => {
    const start = on(1, (i ? 1 : -1) * 0.038);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.23, 0.225, legs[i]) : between(start, foot, 0.5);
    const cloths = far ? deep(look, low, 0.14) : low;
    if (cut === 'trousers') pen.limb(cloths, [start, knee, foot], [0.056 * thick, 0.047 * thick, 0.036]);
    else {
      pen.limb(skin, [start, knee, foot], [0.045 * thick, 0.034 * thick, 0.025]);
      if (cut === 'shorts') pen.limb(cloths, [start, between(start, knee, 0.85)], [0.058 * thick, 0.054 * thick]);
    }
    const [x, y] = foot;
    const shin = Math.atan2(foot[1] - knee[1], foot[0] - knee[0]) - Math.PI / 2;
    pen.at(x, y, 1, (p) => {
      if (Math.abs(face) < 0.3) p.ball(shoe, i ? 0.012 : -0.012, 0.014, 0.046, 0.03);
      else p.form(shoe, (c) => {
        const w = face < 0 ? -1 : 1;
        c.moveTo(-w * 0.042, -0.012);
        c.lineTo(w * 0.02, -0.016);
        c.quadraticCurveTo(w * 0.09, 0, w * 0.088, 0.034);
        c.lineTo(-w * 0.042, 0.034);
        c.closePath();
      });
    }, Math.abs(shin) > 0.5 ? shin : 0);
  };
  const arm = (i: 0 | 1, far: boolean) => {
    const start = on(0.14, (i ? 1 : -1) * 0.078 * slim);
    const joint = elbow(start, hands[i], 0.165, 0.16, arms[i]);
    const reach = Math.min(1, 0.324 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    const tone = far ? deep(look, top, 0.16) : top;
    if (sleeve < 0.9) pen.limb(skin, [start, joint, hand], [0.034 * thick, 0.03 * thick, 0.022]);
    pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hand, 0.76)] : [start, between(start, joint, sleeve * 1.8)], [0.044 * thick, 0.037 * thick, 0.031]);
    const angle = Math.atan2(hand[1] - joint[1], hand[0] - joint[0]);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
    drawHand(pen, skin, hand[0], hand[1], angle, i ? 1 : -1);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, lean);
  const [rear, near1] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0, false);
    arm(1, false);
  } else if (face) arm(rear, true);
  leg(rear, Math.abs(face) > 0.3);
  leg(near1, false);
  const [w0, w1] = [0.08 * slim, 0.074 * slim * (0.6 + build * 0.4)];
  const hem = cut === 'dress' ? 0.27 : cut === 'skirt' ? 0.2 : 0;
  const mid = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  // A hem follows the knees, so that people can sit in it
  const seat = hip[1] > Math.max(feet[0][1], feet[1][1]) - 0.36;
  const sway = seat ? Math.sign(mid) * 0.16 : clamp(mid * 0.5, -0.12, 0.12);
  const drop = seat ? hem * 0.45 : hem;
  const [hx, hy] = [hip[0] + sway, hip[1] + drop];
  const flare = 0.15 * build;
  const skirtSide = (c: Ctx, from: number) => {
    c.quadraticCurveTo(hip[0] + 0.088 * build, hip[1] + 0.02, hx + flare, hy);
    c.quadraticCurveTo(hx, hy + 0.045, hx - flare, hy);
    c.quadraticCurveTo(hip[0] - 0.088 * build, hip[1] + 0.02, ...on(from, -w1 * 0.94));
  };
  const trunk = (c: Ctx) => {
    c.moveTo(...on(0.07, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.07, w0));
    if (cut === 'dress') {
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      skirtSide(c, 0.74);
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.04), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.02), ...on(0.07, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (pixel > 45 && cloth > 0) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92, 1.2, 1.5, 1.8]) pen.line(trim, 0.026, on(t, -0.2), on(t, 0.2));
    if (cloth === 2) for (let i = 0; i < 35; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 5) * 0.21, ((i % 5) - 2) * 0.055 + (Math.floor(i / 5) % 2) * 0.026), 0.012);
    if (cloth === 3) pen.facet(trim, on(0.32, -0.14), on(0.32, 0.14), on(0.54, 0.14), on(0.54, -0.14));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [t, x] = [0.24 + Math.floor(i / 3) * 0.3, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, on(t - 0.11, x), on(t, x + 0.028), on(t + 0.11, x), on(t, x - 0.028));
    }
  });
  if (cut === 'skirt') pen.form(low, (c) => {
    c.moveTo(...on(0.76, w1 * 0.94));
    skirtSide(c, 0.76);
    c.closePath();
  });
  if (cut === 'dress' && pixel > 45) pen.clip(trunk, () => pen.curve(trim, 0.024, [[hx - flare * 1.1, hy - 0.03], [hx, hy - 0.008], [hx + flare * 1.1, hy - 0.03]]));
  if (apron && !back) {
    const s = face * 0.02;
    const low1 = seat ? 1.1 : 1.7;
    const bib = (c: Ctx) => {
      c.moveTo(...on(0.2, -0.04 + s));
      c.lineTo(...on(0.2, 0.04 + s));
      c.quadraticCurveTo(...on(0.5, 0.05 + s), ...on(0.62, 0.075 * slim));
      c.lineTo(...on(low1, 0.09 * slim + sway * 0.3));
      c.quadraticCurveTo(...on(low1 + 0.12, sway * 0.3), ...on(low1, -0.09 * slim + sway * 0.3));
      c.lineTo(...on(0.62, -0.075 * slim));
      c.quadraticCurveTo(...on(0.5, -0.05 + s), ...on(0.2, -0.04 + s));
      c.closePath();
    };
    for (const k of [-1, 1]) pen.line(apron, 0.014, on(0.22, k * 0.036 + s), on(0, k * 0.03 + s * 0.6));
    pen.form(apron, bib);
    pen.line(deep(look, apron, 0.3), 0.012, on(0.66, -0.074 * slim), on(0.66, 0.074 * slim));
  }
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.03, 0.029], 0);
  const size = child ? 0.13 : 0.103;
  const tilt = lean * 0.6 + nod;
  pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => drawHead(head, child ? { ...wear, beard: 0, style: wear.style === 6 ? 4 : wear.style } : wear, face, back, mood, extra.head), tilt, false, Math.max(0.1, pen.rim / size));
  if (!back) {
    if (!face) arm(0, false);
    arm(face ? near1 : 1, false);
  }
}

// ── Sandals. The toes point up, a sandal is one unit long. ─────────

interface Leather {
  look: Look;
  /** Footbed, strap, second strap colour, marks on the straps, rubber */
  bed: string;
  strap: string;
  second: string;
  mark: string;
  rubber: string;
  /** How rich the straps are, 0 to 1 */
  rich: number;
}

const DESIGNS = 12;
const TREADS = 10;

const outline = (c: Ctx) => traceSmooth(c, [[-0.02, -0.5], [0.13, -0.42], [0.185, -0.24], [0.15, -0.02], [0.125, 0.2], [0.13, 0.38], [0.0, 0.5], [-0.13, 0.39], [-0.12, 0.2], [-0.135, 0], [-0.18, -0.24], [-0.14, -0.42]]);

/** A strap with a pattern that runs along it */
function band(pen: Pen, { look, mark, rich }: Leather, color: string, points: readonly Dot[], width: number, kind: number) {
  pen.limb(color, points, points.map(() => width), 0.016);
  if (rich < 0.08 || pen.pixel < 12) return;
  const spots = sampleLimb(points, points.map(() => width), 12);
  const every = rich > 0.45 ? 2 : 4;
  const w = width * (0.5 + rich * 0.4);
  if (rich > 0.6) for (const side of [-0.78, 0.78]) pen.stroke(light(look, color, 0.5), 0.007, (c) => {
    spots.forEach(([x, y], i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
      const t = Math.atan2(b[1] - a[1], b[0] - a[0]);
      c.lineTo(x - Math.sin(t) * width * side, y + Math.cos(t) * width * side);
    });
  });
  for (let i = every - 1; i < spots.length - 1; i += every) {
    const [a, b] = [spots[i - 1], spots[i + 1]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    pen.at(spots[i][0], spots[i][1], w, (p) => {
      if (kind === 0) p.disc(mark, 0, 0, 0.5);
      else if (kind === 1) p.facet(mark, [-0.6, 0.8], [0, -0.8], [0.6, 0.8]);
      else if (kind === 2) p.facet(mark, [0, -0.85], [0.6, 0], [0, 0.85], [-0.6, 0]);
      else if (kind === 3) p.line(mark, 0.42, [-0.3, -0.8], [0.3, 0.8]);
      else if (kind === 4) p.line(mark, 0.34, [-0.7, 0.6], [0, -0.6], [0.7, 0.6]);
      else {
        p.disc(mark, 0, 0, 0.62);
        p.disc(color, 0, 0, 0.28);
      }
    }, turn);
  }
}

function sandalTop(pen: Pen, leather: Leather, design: number) {
  const { look, bed, strap, second, rubber } = leather;
  pen.form(rubber, outline);
  pen.at(0, 0, 0.9, (p) => {
    p.form(bed, outline, 0.008);
    p.ball(deep(look, bed, 0.18), 0, -0.25, 0.11, 0.13, 0, 0);
    p.ball(deep(look, bed, 0.18), 0, 0.33, 0.075, 0.09, 0, 0);
  });
  if (pen.pixel > 60) {
    pen.ctx.setLineDash([0.018, 0.022]);
    pen.at(0, 0, 0.945, (p) => p.stroke(look.pale, 0.009, outline));
    pen.ctx.setLineDash([]);
  }
  const strip = (points: readonly Dot[], width = 0.034, color = strap, kind = design) => band(pen, leather, color, points, width, kind % 6);
  const heel = () => strip([[-0.13, 0.24], [0, 0.17], [0.13, 0.24]], 0.03, second, design + 1);
  if (design === 0) {
    strip([[-0.15, 0.04], [-0.1, -0.14], [0, -0.31]], 0.04);
    strip([[0.15, 0.04], [0.1, -0.14], [0, -0.31]], 0.04);
    pen.ball(second, 0, -0.31, 0.035);
  } else if (design === 1) {
    strip([[-0.18, -0.28], [0.02, -0.17], [0.15, 0]], 0.045);
    strip([[0.18, -0.28], [-0.02, -0.17], [-0.15, 0]], 0.045, second, 3);
    heel();
  } else if (design === 2) {
    strip([[-0.18, -0.24], [0, -0.3], [0.18, -0.24]], 0.062);
    strip([[-0.15, -0.02], [0, -0.09], [0.15, -0.02]], 0.062, second, 1);
  } else if (design === 3) {
    for (const [y, x, i] of [[-0.31, 0.17, 0], [-0.18, 0.18, 1], [-0.05, 0.15, 2]]) strip([[-x, y], [0, y - 0.05], [x, y]], 0.036, i % 2 ? second : strap, i + 1);
    heel();
  } else if (design === 4) {
    strip([[0, -0.34], [0, -0.1], [0, 0.14]], 0.04);
    strip([[-0.18, -0.22], [0, -0.27], [0.18, -0.22]], 0.036, second, 0);
    strip([[-0.13, 0.18], [0, 0.11], [0.13, 0.18]], 0.036, second, 0);
  } else if (design === 5) {
    for (const y of [-0.3, -0.12]) for (const s of [-1, 1]) strip([[-s * 0.17, y], [0, y + 0.08], [s * 0.15, y + 0.17]], 0.027, s > 0 ? strap : second, 0);
    heel();
  } else if (design === 6) strip([[-0.17, -0.16], [0, -0.23], [0.17, -0.16]], 0.125);
  else if (design === 7) {
    pen.stroke(deep(look, strap, 0.7), 0.062, (c) => c.ellipse(-0.06, -0.36, 0.05, 0.045, 0, 0, TAU));
    pen.stroke(strap, 0.04, (c) => c.ellipse(-0.06, -0.36, 0.05, 0.045, 0, 0, TAU));
    strip([[-0.17, -0.2], [0, -0.13], [0.15, 0.02]], 0.05);
    strip([[-0.13, 0.2], [0, 0.12], [0.13, 0.2]], 0.045, second, 2);
  } else if (design === 8) {
    for (let i = -5; i <= 5; i++) pen.line(i % 2 ? second : strap, 0.024, [i * 0.031, -0.2], [i * 0.036, -0.05 - Math.abs(i) * 0.008]);
    strip([[-0.18, -0.2], [0, -0.27], [0.18, -0.2]], 0.058, strap, 2);
    heel();
  } else if (design === 9) {
    strip([[-0.14, 0.08], [-0.09, -0.1], [0, -0.33]], 0.03);
    strip([[0.14, 0.08], [0.09, -0.1], [0, -0.33]], 0.03);
    for (let i = 0; i < 8; i++) pen.ball(i % 2 ? second : strap, ...polar(0.075, i * 0.785, 0, -0.16), 0.036, 0.036, 0, 0.01);
    pen.ball(leather.mark, 0, -0.16, 0.045, 0.045, 0, 0.01);
  } else if (design === 10) {
    for (let i = 0; i < 4; i++) for (const s of [-1, 1]) strip([[s * 0.17, -0.34 + i * 0.1], [-s * 0.15, -0.2 + i * 0.1]], 0.02, (i + (s > 0 ? 1 : 0)) % 2 ? strap : second, 0);
  } else {
    for (let i = 0; i < 3; i++) strip([[-0.17, -0.12 + i * 0.12], [0, -0.23 + i * 0.12], [0.17, -0.31 + i * 0.12]], 0.038, i === 1 ? second : strap, 4 - i);
  }
}

/** What a sole prints. It fills the place of a sole. */
function tread(pen: Pen, kind: number, color: string, other: string) {
  const bars = (from: number, to: number) => {
    for (let y = from; y < to; y += 0.062) pen.line(other, 0.024, [-0.085, y], [0, y - 0.035], [0.085, y]);
  };
  const star = (x: number, y: number, r: number) => pen.form(color, (c) => {
    for (let i = 0; i < 16; i++) c.lineTo(...polar(i % 2 ? r * 0.5 : r, i * 0.3927 + 0.2, x, y));
    c.closePath();
  }, 0);
  const fish = (x: number, y: number, r: number) => {
    pen.form(color, (c) => {
      c.moveTo(x, y - r);
      c.quadraticCurveTo(x + r * 1.05, y - r * 0.1, x, y + r * 0.55);
      c.lineTo(x + r * 0.62, y + r * 1.15);
      c.lineTo(x - r * 0.62, y + r * 1.15);
      c.lineTo(x, y + r * 0.55);
      c.quadraticCurveTo(x - r * 1.05, y - r * 0.1, x, y - r);
    }, 0);
    pen.disc(other, x + r * 0.16, y - r * 0.45, r * 0.13);
  };
  const bird = (x: number, y: number, r: number) => {
    for (const a of [-0.6, 0, 0.6]) pen.line(color, r * 0.3, [x, y + r * 0.3], [x + Math.sin(a) * r * 1.3, y + r * 0.3 - Math.cos(a) * r * 1.3]);
    pen.line(color, r * 0.3, [x, y + r * 0.3], [x, y + r]);
  };
  if (kind === 0) {
    star(0, -0.24, 0.13);
    bars(0.02, 0.18);
    star(0, 0.33, 0.085);
  } else if (kind === 1) {
    fish(0, -0.24, 0.125);
    bars(0.05, 0.2);
    fish(0, 0.32, 0.08);
  } else if (kind === 2) {
    // Combs
    for (const [y, h, w] of [[-0.36, 0.2, 0.11], [0.22, 0.17, 0.085]]) {
      pen.box(color, -w, y, w * 2, 0.055, 0.02, 0);
      for (let i = 0; i < 6; i++) pen.line(color, 0.02, [-w + 0.012 + i * (w * 2 - 0.024) * 0.2, y + 0.04], [-w + 0.012 + i * (w * 2 - 0.024) * 0.2, y + h]);
    }
    bars(-0.04, 0.14);
  } else if (kind === 3) {
    bird(-0.055, -0.3, 0.07);
    bird(0.06, -0.17, 0.07);
    bird(-0.02, 0.05, 0.06);
    bird(0, 0.32, 0.07);
  } else if (kind === 4) {
    // A path that winds in
    for (const [y, r] of [[-0.23, 0.125], [0.32, 0.085]]) pen.stroke(color, r * 0.26, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar((r * i) / 30, i * 0.46, 0, y));
    });
    bars(0.03, 0.18);
  } else if (kind === 5) {
    for (let i = 0; i < 9; i++) pen.stroke(i % 3 === 1 ? other : color, 0.034, (c) => {
      const y = -0.38 + i * 0.095;
      const w = i > 3 && i < 7 ? 0.09 : 0.115;
      c.moveTo(-w, y);
      c.bezierCurveTo(-w * 0.4, y - 0.08, w * 0.4, y + 0.08, w, y);
    });
  } else if (kind === 6) {
    // A twig
    pen.line(color, 0.026, [0, -0.38], [0, 0.4]);
    for (let i = 0; i < 6; i++) for (const s of [-1, 1]) pen.disc(i % 2 ? other : color, s * 0.058, -0.28 + i * 0.12, 0.024, 0.05, s * 0.75);
  } else if (kind === 7) {
    // Suns
    for (const [y, r] of [[-0.23, 0.066], [0.32, 0.045]]) {
      pen.disc(color, 0, y, r);
      for (let i = 0; i < 10; i++) pen.line(color, r * 0.3, polar(r * 1.35, i * 0.628, 0, y), polar(r * 1.95, i * 0.628, 0, y));
    }
    bars(0.02, 0.18);
  } else if (kind === 8) {
    for (let j = 0; j < 8; j++) for (let i = -1; i <= 1; i++) {
      const [x, y] = [(i + (j % 2) * 0.5) * 0.085, -0.36 + j * 0.105];
      if (Math.abs(x) < 0.12) pen.facet((i + j) % 2 ? other : color, [x, y - 0.05], [x + 0.036, y], [x, y + 0.05], [x - 0.036, y]);
    }
  } else {
    // A turtle
    pen.disc(color, 0, -0.22, 0.09, 0.105);
    for (const [x, y] of [[-0.09, -0.31], [0.09, -0.31], [-0.09, -0.13], [0.09, -0.13], [0, -0.355]]) pen.disc(color, x, y, 0.032);
    for (const [x, y] of [[0, -0.27], [-0.04, -0.2], [0.04, -0.2]]) pen.disc(other, x, y, 0.024);
    bars(0.03, 0.18);
    pen.disc(color, 0, 0.32, 0.075);
    pen.disc(other, 0, 0.32, 0.03);
  }
}

function soleUnder(pen: Pen, { look, rubber, strap, bed }: Leather, kind: number) {
  pen.form(rubber, outline);
  pen.at(0, 0, 0.88, (p) => p.stroke(light(look, rubber, 0.3), 0.014, outline));
  tread(pen, kind, light(look, strap, 0.2), light(look, bed, 0.2));
}

/** From the side, toes to the right. y = 0 is the ground. */
function sandalSide(pen: Pen, leather: Leather, design: number) {
  const { look, bed, strap, second, rubber } = leather;
  const tall = design % 3 === 1 ? 0.13 : 0.085;
  const arch = (x0: number, x1: number, h: number, w: number, color: string, kind: number) => {
    pen.limb(deep(look, color, 0.4), [[x0 + 0.05, -tall - 0.01], [(x0 + x1) / 2 + 0.05, -h * 1.02], [x1 + 0.05, -tall]], [w * 0.8, w * 0.7, w * 0.8], 0.014);
    band(pen, leather, color, [[x0, -tall + 0.02], [(x0 + x1) / 2 - 0.01, -h], [x1, -tall + 0.02]], w, kind % 6);
  };
  if (design % 2) arch(-0.4, -0.16, 0.42, 0.032, second, design + 2);
  arch(-0.06, 0.2, 0.34, design % 4 === 2 ? 0.06 : 0.04, strap, design);
  arch(0.16, 0.38, 0.25, 0.036, second, design + 1);
  pen.form(rubber, (c) => {
    c.moveTo(-0.48, -tall);
    c.quadraticCurveTo(0, -tall + 0.03, 0.42, -tall - 0.02);
    c.quadraticCurveTo(0.53, -tall - 0.03, 0.49, -0.03);
    c.quadraticCurveTo(0.46, 0, 0.4, 0);
    c.lineTo(-0.46, 0);
    c.quadraticCurveTo(-0.51, -0.04, -0.48, -tall);
  });
  pen.curve(bed, 0.032, [[-0.46, -tall], [0, -tall + 0.02], [0.45, -tall - 0.02]]);
  pen.curve(strap, 0.018, [[-0.44, -tall * 0.45], [0, -tall * 0.4], [0.44, -tall * 0.5]]);
}

// ── Scenes. The pen stands on the sand. ─────────

interface Yard {
  pen: Pen;
  look: Look;
  tones: readonly string[];
  wood: string;
  leather: (k: number) => Leather;
  design: (k: number) => number;
  /** A sandal that lies on the ground */
  lay: (k: number, x: number, y: number, size: number, turn: number, mirror?: boolean) => void;
  /** A sole that stands or lies with the tread to us */
  sole: (k: number, x: number, y: number, size: number, turn: number) => void;
  side: (k: number, x: number, y: number, size: number, turn?: number, mirror?: boolean) => void;
  person: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras) => void;
  here: (k: number) => boolean;
}

const SIT: Pose = { hip: [0, -0.2], neck: [0.05, -0.52], hands: [[0.2, -0.3], [0.24, -0.3]], feet: [[0.24, 0], [0.3, 0]], face: 0.7, arms: [-1, -1], legs: [-1, -1], mood: 'smile' };
const KNEEL: Pose = { hip: [0, -0.17], neck: [0.08, -0.48], hands: [[0.28, -0.24], [0.3, -0.2]], feet: [[-0.14, 0], [0.16, 0]], face: 0.8, arms: [-1, -1], legs: [1, -1], mood: 'calm' };
const flipped = (pose: Pose): Pose => ({
  ...pose,
  hip: [-pose.hip[0], pose.hip[1]],
  neck: [-pose.neck[0], pose.neck[1]],
  hands: [[-pose.hands[1][0], pose.hands[1][1]], [-pose.hands[0][0], pose.hands[0][1]]],
  feet: [[-pose.feet[1][0], pose.feet[1][1]], [-pose.feet[0][0], pose.feet[0][1]]],
  face: -(pose.face ?? 0),
  arms: pose.arms && [-pose.arms[1], -pose.arms[0]],
  legs: pose.legs && [-pose.legs[1], -pose.legs[0]],
  nod: -(pose.nod ?? 0),
});

function tyre({ pen, look }: Yard, x: number, y: number, r: number) {
  const rubber = lerpColor(look.ink, look.pale, look.night ? 0.24 : 0.12);
  pen.form(rubber, (c) => {
    c.ellipse(x, y - r * 0.42, r, r * 0.46, 0, Math.PI, 0);
    c.lineTo(x + r, y);
    c.ellipse(x, y, r, r * 0.46, 0, 0, Math.PI);
    c.closePath();
  });
  for (let i = 0; i < 9; i++) {
    const a = 0.25 + i * 0.33;
    pen.line(light(look, rubber, 0.35), 0.014, [x + Math.cos(a) * r * 0.98, y + Math.sin(a) * r * 0.45 - 0.01], [x + Math.cos(a + 0.12) * r * 0.98, y + Math.sin(a + 0.12) * r * 0.45 - r * 0.36]);
  }
  pen.ball(light(look, rubber, 0.16), x, y - r * 0.42, r, r * 0.46);
  pen.ball(look.ink, x, y - r * 0.42, r * 0.56, r * 0.25);
}

function stool({ pen, wood }: Yard, x: number, y: number, h = 0.13) {
  for (const s of [-1, 1]) pen.line(wood, 0.024, [x + s * 0.06, y - h], [x + s * 0.09, y]);
  pen.box(wood, x - 0.1, y - h - 0.03, 0.2, 0.045, 0.015);
}

type Scene = (yard: Yard) => void;

const SCENES: readonly Scene[] = [
  ({ person, here, lay }) => {
    // She has to dance before she can decide
    lay(3, -0.42, 0.02, 0.4, -0.5);
    lay(4, 0.46, -0.02, 0.4, 0.7);
    person(0, 0, 0, { hip: [0.02, -0.47], neck: [-0.04, -0.78], hands: [[-0.3, -0.92], [0.24, -0.98]], feet: [[-0.03, 0], [0.26, -0.2]], face: -0.4, arms: [1, -1], legs: [1, 1], nod: -0.15, mood: 'laugh' }, { cut: 'dress' });
    if (here(1)) person(1, -0.66, -0.12, { ...STAND, hands: [[0.08, -0.62], [0.13, -0.6]], arms: [1, 1], face: 0.7, mood: 'open' }, { child: true });
  },
  (yard) => {
    // Soles come out of old tyres
    const { pen, person, here, sole, look, wood } = yard;
    tyre(yard, -0.5, 0, 0.27);
    tyre(yard, -0.5, -0.12, 0.25);
    tyre(yard, -0.48, -0.23, 0.26);
    stool(yard, 0.06, 0);
    person(0, 0.06, 0.03, { ...SIT, hands: [[0.2, -0.3], [0.26, -0.52]], arms: [-1, -1], mood: 'tongue' }, { hat: 'cap', apron: deep(look, wood, 0.2), specs: true }, { held: [null, (p) => {
      p.line(wood, 0.03, [0, 0.02], [0.05, -0.16]);
      p.box(lerpColor(look.ink, look.pale, 0.6), -0.02, -0.23, 0.17, 0.075, 0.015);
    }] });
    pen.box(wood, 0.3, -0.16, 0.3, 0.17, 0.03);
    sole(5, 0.45, -0.2, 0.34, 1.5);
    if (here(1)) person(1, 0.7, -0.02, { ...STAND, hands: [[-0.2, -0.64], [0.14, -0.46]], arms: [1, -1], face: -0.7 });
  },
  (yard) => {
    // The wall of soles
    const { pen, person, here, sole, wood } = yard;
    for (const x of [-0.72, 0.34]) pen.limb(wood, [[x, 0.03], [x, -0.86]], [0.026, 0.024]);
    for (const y of [-0.8, -0.4]) pen.limb(wood, [[-0.78, y], [0.4, y]], [0.02, 0.02]);
    for (let i = 0; i < 8; i++) sole(i + 2, -0.57 + (i % 4) * 0.255, i < 4 ? -0.6 : -0.2, 0.36, (i % 3 - 1) * 0.05);
    person(0, 0.58, 0.04, { ...STAND, hands: [[-0.24, -0.66], [0.15, -0.5]], arms: [1, -1], face: -0.6, mood: 'open' }, { cut: 'dress' });
    if (here(1)) person(1, -0.86, 0.1, { ...STAND, hands: [[-0.13, -0.5], [0.24, -0.4]], face: 0.7 }, { child: true });
  },
  ({ pen, person, look, tones }) => {
    // He follows a track of birds
    const dust = withAlpha(look.ink, 0.42);
    for (let i = 0; i < 6; i++) pen.at(-0.04 + i * 0.105, 0.1 - Math.sin(i * 0.5) * 0.06 + (i % 2) * 0.05, 0.05, (p) => {
      for (const a of [-0.6, 0, 0.6]) p.line(dust, 0.24, [0, 0], [Math.cos(a), Math.sin(a) * 0.7]);
      p.line(dust, 0.24, [0, 0], [-0.7, 0]);
    });
    person(0, -0.3, 0.02, { hip: [0, -0.36], neck: [0.17, -0.6], hands: [[0.2, -0.3], [0.32, -0.36]], feet: [[-0.13, 0], [0.12, 0]], face: 0.8, arms: [1, -1], legs: [-1, -1], nod: 0.22, mood: 'wow' }, { child: true, style: 0, beard: 0, cut: 'shorts' });
    for (const [x, y, k] of [[0.6, 0, 0], [0.42, -0.16, 1]]) pen.at(x, y, 1, (p) => {
      const coat = k ? tones[1 % tones.length] : tones[0];
      for (const s of [-0.03, 0.03]) p.line(near(look, 30, 0.6), 0.014, [s, -0.05], [s + 0.01, 0]);
      p.blob(coat, [[-0.14, -0.13], [-0.03, -0.17], [0.06, -0.25], [0.12, -0.2], [0.09, -0.08], [-0.02, -0.04]]);
      p.facet(near(look, 40, 0.74), [0.115, -0.22], [0.185, -0.19], [0.115, -0.175]);
      p.disc(look.ink, 0.075, -0.205, 0.012);
      p.limb(light(look, coat, 0.35), [[-0.09, -0.11], [0.02, -0.1]], [0.012, 0.03], 0.008);
    });
  },
  ({ pen, person, here, look, side, tones }) => {
    // The stork wants a pair
    const red = near(look, 14, 0.52);
    pen.at(0.1, 0, 1, (p) => {
      p.line(red, 0.024, [-0.03, -0.36], [-0.05, -0.02]);
      p.line(red, 0.024, [0.05, -0.36], [0.14, -0.22], [0.05, -0.1]);
      p.blob(look.pale, [[-0.3, -0.36], [-0.12, -0.54], [0.1, -0.55], [0.16, -0.42], [0.02, -0.32]]);
      p.blob(look.ink, [[-0.34, -0.33], [-0.18, -0.45], [-0.04, -0.4], [-0.16, -0.32]]);
      p.limb(look.pale, [[0.1, -0.48], [0.18, -0.62], [0.12, -0.76]], [0.06, 0.036, 0.04]);
      p.ball(look.pale, 0.135, -0.8, 0.065, 0.058);
      p.poly(red, [[0.18, -0.83], [0.46, -0.72], [0.18, -0.775]]);
      p.disc(look.ink, 0.15, -0.815, 0.013);
      p.limb(tones[0], [[0.1, -0.66], [0.2, -0.65]], [0.026, 0.026]);
    });
    side(1, 0.09, 0.03, 0.25);
    side(1, 0.42, 0.06, 0.25);
    person(0, -0.5, 0, { ...KNEEL, hands: [[0.28, -0.4], [0.32, -0.34]], nod: -0.1, mood: 'laugh' }, { apron: deep(look, tones[1 % tones.length], 0.2) });
    if (here(1)) person(1, 0.7, -0.04, { ...STAND, face: -0.6, mood: 'wow' });
  },
  ({ pen, person, here, look, side, tones }) => {
    // The goat has four
    const coat = light(look, near(look, 30, 0.6), 0.5);
    const dark = deep(look, near(look, 28, 0.44), 0.1);
    for (const [x, y, k] of [[-0.24, -0.03, 0], [0.2, -0.03, 1]]) {
      pen.limb(deep(look, coat, 0.2), [[x, -0.3], [x, y - 0.06]], [0.045, 0.03]);
      side(k + 6, x + 0.02, y, 0.21);
    }
    pen.at(0, 0, 1, (p) => {
      p.limb(coat, [[-0.3, -0.46], [-0.38, -0.54]], [0.03, 0.02]);
      p.blob(coat, [[-0.32, -0.44], [-0.1, -0.51], [0.16, -0.5], [0.3, -0.42], [0.26, -0.25], [0, -0.21], [-0.28, -0.24]]);
      p.blob(dark, [[-0.16, -0.5], [0.04, -0.505], [0.05, -0.36], [-0.1, -0.32]], 0);
      p.limb(coat, [[0.22, -0.42], [0.34, -0.6]], [0.09, 0.07]);
      for (const x of [0.31, 0.37]) p.limb(lerpColor(look.ink, look.pale, 0.5), [[x, -0.7], [x - 0.04, -0.84], [x - 0.13, -0.86]], [0.022, 0.018, 0.007]);
      p.blob(coat, [[0.27, -0.7], [0.38, -0.72], [0.52, -0.6], [0.5, -0.53], [0.33, -0.56]]);
      p.limb(coat, [[0.29, -0.67], [0.18, -0.65]], [0.03, 0.014]);
      p.facet(dark, [0.4, -0.545], [0.47, -0.54], [0.42, -0.42]);
      p.disc(look.ink, 0.4, -0.655, 0.014);
      p.disc(look.ink, 0.505, -0.59, 0.009);
      p.line(look.ink, 0.01, [0.49, -0.55], [0.43, -0.565]);
      p.limb(tones[0], [[0.21, -0.53], [0.36, -0.49]], [0.024, 0.024]);
      p.ball(near(look, 46, 0.76), 0.3, -0.475, 0.032);
    });
    for (const [x, k] of [[-0.14, 2], [0.32, 3]]) {
      pen.limb(coat, [[x, -0.3], [x, -0.02]], [0.045, 0.03]);
      side(k + 6, x + 0.02, 0.05, 0.21);
    }
    if (here(0)) person(0, -0.62, 0.02, { ...STAND, hands: [[-0.2, -0.95], [0.2, -0.62]], arms: [1, -1], face: 0.6, mood: 'laugh' }, { child: true });
  },
  ({ person, here, lay, side, pen, look }) => {
    // Somewhere in the heap is the other one
    pen.disc(withAlpha(look.ink, 0.2), 0, 0.06, 0.66, 0.13);
    for (const [k, x, y, t] of [[0, -0.42, 0.0, 0.3], [1, 0.4, 0.0, -0.35], [2, -0.12, 0.04, -0.12], [3, 0.16, 0.02, 0.2], [4, -0.26, -0.15, -0.3], [5, 0.24, -0.16, 0.36], [6, 0.0, -0.17, 0.05], [7, -0.04, -0.33, -0.2]]) side(k, x, y, 0.44, t, k % 2 === 0);
    person(0, 0.06, -0.2, { hip: [0, -0.4], neck: [-0.1, -0.68], hands: [[-0.3, -0.42], [0.18, -0.96]], feet: [[-0.1, 0], [0.1, 0]], face: -0.4, arms: [1, -1], mood: 'laugh' }, {}, { held: [null, (p) => p.line(look.pale, 0.02, [0, 0], [0.01, -0.03])] });
    lay(8, 0.21, -0.98, 0.3, 0.3);
    if (here(1)) person(1, -0.7, 0.04, { ...KNEEL, mood: 'tongue' }, { child: true });
  },
  (yard) => {
    // Does it fit?
    const { person, side, pen, look, tones } = yard;
    stool(yard, -0.32, 0, 0.18);
    person(0, -0.32, 0, { hip: [0, -0.26], neck: [-0.05, -0.57], hands: [[-0.16, -0.3], [0.12, -0.36]], feet: [[0.14, 0], [0.42, -0.16]], face: 0.7, arms: [1, 1], legs: [-1, 0], mood: 'laugh' }, { cut: 'dress' });
    person(1, 0.32, 0.04, flipped({ ...KNEEL, hands: [[0.24, -0.26], [0.3, -0.16]], mood: 'calm' }), { hat: 'none', beard: 2, style: 6, cut: 'trousers', apron: deep(look, tones[0], 0.2), hair: lerpColor(look.ink, look.pale, 0.8) });
    side(2, 0.05, -0.09, 0.24, -0.15);
    side(2, 0.62, 0.06, 0.3);
    pen.box(near(look, 26, 0.5), 0.6, -0.3, 0.26, 0.2, 0.03);
    for (const x of [0.65, 0.72, 0.79]) pen.line(lerpColor(look.ink, look.pale, 0.6), 0.02, [x, -0.3], [x + 0.01, -0.4]);
  },
  ({ pen, person, here, look, tones, wood }) => {
    // Straps on the line
    for (const s of [-1, 1]) pen.limb(wood, [[s * 0.66, 0.03], [s * 0.64, -0.92]], [0.026, 0.022]);
    pen.line(look.ink, 0.014, [-0.64, -0.88], [0, -0.84], [0.64, -0.88]);
    for (let i = 0; i < 9; i++) {
      const [x, h] = [-0.54 + i * 0.135, 0.34 + ((i * 5) % 4) * 0.06];
      const color = i % 4 === 3 ? look.pale : tones[i % tones.length];
      pen.box(color, x - 0.045, -0.86, 0.09, h, [0, 0, 0.02, 0.02], 0.012);
      for (let y = 0; y < h - 0.08; y += 0.085) pen.facet(i % 4 === 3 ? tones[0] : light(look, color, 0.6), [x - 0.034, -0.82 + y], [x + 0.034, -0.82 + y], [x, -0.765 + y]);
    }
    person(0, -0.24, 0.06, { ...STAND, hands: [[-0.27, -0.96], [0.27, -0.94]], arms: [1, -1], face: 0.4, nod: -0.12 }, { cut: 'dress', hat: 'scarf' });
    if (here(1)) person(1, 0.34, 0.1, { ...STAND, hands: [[-0.28, -0.6], [0.14, -0.5]], arms: [-1, -1], face: -0.6, mood: 'open' });
  },
  ({ person, here, side }) => {
    // This one or that one
    person(0, 0, 0.02, { ...STAND, hands: [[-0.29, -0.76], [0.29, -0.7]], arms: [1, -1], face: 0.3, nod: 0.1, mood: 'calm' }, { style: 6, beard: 1, cut: 'trousers', specs: true });
    side(9, -0.3, -0.56, 0.36, -0.12, true);
    side(4, 0.3, -0.5, 0.36, 0.12);
    if (here(1)) person(1, 0.6, -0.04, { ...STAND, hands: [[-0.16, -0.5], [0.15, -0.5]], face: -0.7, mood: 'sour' }, { cut: 'skirt' });
  },
  ({ person, here, side, pen, look }) => {
    // Fits a whole child
    person(0, -0.06, -0.1, { hip: [0, -0.12], neck: [-0.05, -0.42], hands: [[-0.28, -0.6], [0.24, -0.62]], feet: [[0.12, 0], [0.16, 0]], face: 0.4, arms: [1, -1], legs: [-1, -1], mood: 'laugh' }, { child: true });
    side(10, 0, 0.06, 1.05);
    if (here(1)) person(1, 0.7, 0.0, { ...STAND, hands: [[-0.26, -0.44], [-0.24, -0.4]], neck: [0.06, -0.78], arms: [1, 1], face: -0.6, mood: 'puff' });
    pen.line(look.ink, 0.014, [0.5, -0.1], [0.55, -0.24]);
  },
  ({ person, tones }) => {
    // Mother and child try them on the way
    const walk: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.16, -0.5], [0.2, -0.46]], feet: [[-0.15, -0.03], [0.14, 0]], face: 0.7, arms: [1, -1], legs: [-1, -1], mood: 'smile' };
    person(0, -0.14, 0, walk, { cut: 'dress', hat: 'scarf' }, { back: (p) => p.limb(tones[0], [[-0.1, 0.06], [-0.13, 0.18], [-0.08, 0.28]], [0.06, 0.09, 0.05]) });
    person(1, 0.25, 0.03, { ...walk, hands: [[-0.26, -0.72], [0.2, -0.6]], feet: [[-0.18, -0.12], [0.1, 0]], mood: 'laugh' }, { child: true });
  },
];

// scheme-mode: semantic — bg tints the sand, foregrounds are the straps and clothes
export const sandalMakerSoles: PatternGenerator = {
  name: 'sandal-maker-soles',
  displayName: 'Sandal Maker Soles',
  description:
    'A sandal maker cuts soles from old tyres and ties bright straps: every sole prints stars, fish or combs in the dust, a boy follows a track of birds, a stork wants a pair, a goat has four, and one customer has to dance before deciding.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const soleSize = getParam(options, paramDefs, 'soleSize');
    const strapPattern = getParam(options, paramDefs, 'strapPattern');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 72);
    const own = forkRand(rand);
    const order = shuffledOrder(own, SCENES.length);
    const [slideX, slideY, hueRoll] = rolls(own, 3);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.3, 1.2];

    const tones = single ? [0.5, 0.32, 0.68].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.5));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const clothes = tones.flatMap((color, i) => [toned(look, color, i % 2 ? 0.76 : 0.34), toned(look, color, i % 2 ? 0.34 : 0.76)]);
    const sand = night ? lerpColor(ink, near(look, 28, 0.5), 0.36) : lerpColor(bg, near(look, 38, 0.76), 0.4);
    const print = night ? lerpColor(sand, pale, 0.4) : deep(look, sand, 0.42);
    const wood = near(look, 28, night ? 0.5 : 0.44);
    const rubber = lerpColor(ink, pale, night ? 0.2 : 0.14);
    pen.flat(sand, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const reach = Math.ceil(halfX / across) + 2;
    const rows = Math.ceil(halfY / down) + 2;
    const squash = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (p: Pen) => void) => (p: Pen) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(1, 0.74);
      p.at(0, 0, size, draw, turn, mirror, 0.018);
      ctx.restore();
    };
    for (let row = -rows; row <= rows; row++) {
      const base = (row + slideY) * down;
      if (base < -halfY - 1 || base > halfY + 1.4) continue;
      const shift = (wrapIndex(row, 2) * 0.5 + slideX) * across;
      // Tracks run between the rows and everybody leaves another sign
      const wave = (x: number) => base + 0.53 + Math.sin(x * 1.7 + row * 1.9) * 0.07;
      const first = Math.floor((-halfX - 0.4 - shift) / 0.26);
      const last = Math.ceil((halfX + 0.4 - shift) / 0.26);
      for (let i = first; i <= last; i++) {
        const x = i * 0.26 + shift;
        const kind = wrapIndex(Math.floor(i / 9) * 3 + row * 4 + Math.floor(hueRoll * 10), TREADS);
        const turn = Math.PI / 2 + Math.cos(x * 1.7 + row * 1.9) * 0.12;
        squash(x, wave(x) + (wrapIndex(i, 2) - 0.5) * 0.2, 0.41, turn, false, (p) => {
          p.form(withAlpha(print, 0.5), outline, 0);
          tread(p, kind, print, print);
        })(pen);
      }
    }
    for (let row = -rows; row <= rows; row++) {
      const base = (row + slideY) * down;
      if (base < -halfY - 1 || base > halfY + 1.4) continue;
      const shift = (wrapIndex(row, 2) * 0.5 + slideX) * across;
      const stage: { x: number; mirror: boolean; play: (p: Pen) => void }[] = [];
      for (let col = -reach; col <= reach; col++) {
        const x = col * across + shift;
        if (Math.abs(x) > halfX + 1.8) continue;
        const serial = wrapIndex(col + row * 5, SCENES.length);
        const [mirrorRoll, matRoll, tiltA, tiltB] = rolls(cellAt(row, col), 4);
        const leather = (k: number): Leather => {
          const hue = serial * 2 + k * 3 + Math.floor(hueRoll * 11);
          const strap = at(hue);
          return {
            look,
            bed: single ? toned(look, look.brights[0], 0.76) : near(look, 34, wrapIndex(k, 2) ? 0.7 : 0.62),
            strap,
            second: at(hue + 1 + wrapIndex(k, 2)),
            mark: distinct(strap, [pale, ink], 120),
            rubber,
            rich: strapPattern,
          };
        };
        const design = (k: number) => wrapIndex(serial * 5 + k * 7, DESIGNS);
        const yardOf = (spot: Pen): Yard => {
          const lay = (k: number, px: number, py: number, size: number, turn: number, mirror = false) => {
            const big = size * soleSize;
            squash(px + 0.02, py + big * 0.07, big, turn, mirror, (p) => p.form(ink, outline))(spot);
            squash(px, py, big, turn, mirror, (p) => sandalTop(p, leather(k), design(k)))(spot);
          };
          return {
            pen: spot,
            look,
            tones: [at(serial), at(serial + 1), at(serial + 2)],
            wood,
            leather,
            design,
            lay,
            sole: (k, px, py, size, turn) => spot.at(px, py, size, (p) => soleUnder(p, leather(k), wrapIndex(k + serial, TREADS)), turn, false, 0.024),
            side: (k, px, py, size, turn = 0, mirror = false) => spot.at(px, py, size, (p) => sandalSide(p, leather(k), design(k)), turn, mirror, 0.024),
            person: (k, px, py, pose, change = {}, extra = {}) => {
              const wear: Wear = { ...wearOf(look, crowdAt(row, col, k), sand, clothes), ...change };
              wear.shoe = wear.skin;
              soft(spot, px, py + 0.005, 0.17, 0.034);
              spot.at(px, py, 0.86 * (wear.child ? 0.78 : 1), (p) => {
                drawPerson(p, wear, pose, extra);
                // Bare feet in sandals
                const side = pose.face ?? 0;
                for (const [fx, fy] of pose.feet) {
                  const w = side < 0 ? -1 : 1;
                  if (Math.abs(side) < 0.3) p.line(rubber, 0.018, [fx - 0.044, fy + 0.008], [fx + 0.044, fy + 0.008]);
                  else p.line(rubber, 0.02, [fx - w * 0.044, fy + 0.006], [fx + w * 0.09, fy + 0.006]);
                  p.line(leather(k).strap, 0.018, [fx + (Math.abs(side) < 0.3 ? -0.03 : w * 0.024), fy - 0.03], [fx + (Math.abs(side) < 0.3 ? 0.03 : w * 0.05), fy - 0.004]);
                }
              }, 0, false, 0.017);
            },
            here: (k) => cellAt(row, col, k + 5)() < customers,
          };
        };
        pen.at(x, base, 1, (spot) => {
          const { lay } = yardOf(spot);
          // The mat with the big pair
          const matX = (matRoll - 0.5) * 0.1 + across / 2;
          const mat = at(serial + 3 + Math.floor(matRoll * 3));
          spot.at(matX, 0.03, 1.2, (p) => {
            const [w, h] = [0.44, 0.27];
            const sheet = (c: Ctx) => {
              c.moveTo(-w * 0.94, -h);
              c.lineTo(w * 0.94, -h);
              c.lineTo(w * 1.06, h);
              c.lineTo(-w * 1.06, h);
              c.closePath();
            };
            p.form(light(look, mat, night ? 0.06 : 0.3), sheet);
            p.clip(sheet, () => {
              const mark = light(look, mat, 0.72);
              for (const s of [-1, 1]) {
                p.flat(deep(look, mat, 0.25), s * w * 0.86 - 0.055, -h, 0.11, h * 2);
                for (let i = -3; i <= 3; i++) {
                  const y = i * 0.08;
                  if (serial % 3 === 0) p.facet(mark, [s * w * 0.86 - 0.04, y + 0.03], [s * w * 0.86, y - 0.035], [s * w * 0.86 + 0.04, y + 0.03]);
                  else if (serial % 3 === 1) p.facet(mark, [s * w * 0.86, y - 0.035], [s * w * 0.86 + 0.035, y], [s * w * 0.86, y + 0.035], [s * w * 0.86 - 0.035, y]);
                  else p.line(mark, 0.018, [s * w * 0.86 - 0.04, y + 0.02], [s * w * 0.86, y - 0.02], [s * w * 0.86 + 0.04, y + 0.02]);
                }
              }
            });
            for (const s of [-1, 1]) for (let i = 0; i < 7; i++) p.line(mat, 0.014, [s * w * (0.95 + i * 0.018), -h + 0.04 + i * 0.08], [s * w * (1.05 + i * 0.018), -h + 0.05 + i * 0.08]);
          });
          const spin = (tiltA - 0.5) * 0.7;
          lay(0, matX - 0.18, 0.04, 0.8, spin - 0.12, true);
          if (tiltB < 0.62) lay(0, matX + 0.19, 0.03, 0.8, spin + 0.14);
          else squash(matX + 0.19, 0.03, 0.8 * soleSize, spin + 0.3, false, (p) => soleUnder(p, leather(0), wrapIndex(serial, TREADS)))(spot);
          stage.push({ x, mirror: mirrorRoll < 0.5, play: (p) => SCENES[order[serial]](yardOf(p)) });
        });
      }
      for (const { x, mirror, play } of stage) pen.at(x, base, 1, play, 0, mirror);
    }
    ctx.restore();
  },
};
