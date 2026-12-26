import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'scaleSize', label: 'Scale Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'goods', label: 'Goods (few to full stalls)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'balance', label: 'Balance (level to tilted)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Things ─────────

type Thing = (pen: Pen, look: Look, tones: readonly string[]) => void;

/** Every thing stands on y = 0 and is about as wide as a bowl, one unit. */
const cabbage: Thing = (pen, look) => {
  const green = near(look, 125, 0.58);
  for (const s of [-1, 1]) pen.blob(deep(look, green, 0.15), [[s * 0.05, 0], [s * 0.24, -0.06], [s * 0.25, -0.26], [s * 0.08, -0.36]]);
  pen.ball(green, 0, -0.2, 0.19);
  for (const s of [-1, 0, 1]) pen.curve(light(look, green, 0.5), 0.02, [[0, -0.03], [s * 0.08, -0.18], [s * 0.1, -0.33]]);
};

const cat: Thing = (pen, look) => {
  const fur = near(look, 28, 0.6);
  const mark = deep(look, fur, 0.35);
  pen.limb(fur, [[0.2, -0.05], [0.44, -0.02], [0.5, -0.24]], [0.05, 0.045, 0.03]);
  pen.blob(fur, [[-0.3, 0], [-0.26, -0.34], [0, -0.5], [0.24, -0.32], [0.3, 0]]);
  for (const y of [-0.3, -0.2]) pen.line(mark, 0.03, [0.13, y], [0.26, y + 0.02]);
  pen.poly(fur, [[-0.25, -0.58], [-0.24, -0.84], [-0.07, -0.72], [0.07, -0.72], [0.23, -0.84], [0.22, -0.58]]);
  pen.ball(fur, -0.01, -0.58, 0.25, 0.2);
  pen.ball(light(look, fur, 0.65), -0.01, -0.51, 0.11, 0.08, 0, 0);
  for (const x of [-0.06, 0, 0.06]) pen.line(mark, 0.024, [x, -0.76], [x * 0.8, -0.69]);
  for (const s of [-1, 1]) {
    pen.arc(look.ink, 0.02, s * 0.1, -0.6, 0.04, Math.PI * 0.1, Math.PI * 0.9);
    for (const y of [-0.52, -0.48]) pen.line(look.pale, 0.012, [s * 0.1, y], [s * 0.32, y - 0.02 + (y + 0.5)]);
  }
  pen.facet(near(look, 350, 0.55), [-0.04, -0.55], [0.02, -0.55], [-0.01, -0.515]);
  for (const x of [-0.12, 0.05]) pen.ball(light(look, fur, 0.65), x, -0.02, 0.07, 0.045);
};

const melon: Thing = (pen, look) => {
  const green = near(look, 140, 0.4);
  const trace = (c: Ctx) => c.ellipse(0, -0.27, 0.42, 0.28, 0, 0, TAU);
  pen.form(green, trace);
  pen.clip(trace, () => {
    for (const k of [-0.3, -0.1, 0.1, 0.3]) pen.curve(light(look, green, 0.45), 0.05, [[k * 0.4, -0.6], [k * 1.2, -0.27], [k * 0.4, 0.05]]);
  });
  pen.limb(near(look, 34, 0.5), [[0, -0.54], [0.04, -0.64]], [0.022, 0.018]);
};

const baby: Thing = (pen, look, tones) => {
  const skin = look.skins[3];
  const cloth = light(look, tones[0], 0.45);
  pen.blob(cloth, [[-0.46, -0.03], [-0.42, -0.24], [-0.05, -0.38], [0.3, -0.3], [0.44, -0.1], [0.3, 0]]);
  for (let i = 0; i < 7; i++) pen.disc(look.pale, -0.32 + (i % 4) * 0.16, -0.1 - (i % 2) * 0.12, 0.022);
  pen.ball(light(look, tones[1 % tones.length], 0.3), 0.26, -0.3, 0.215);
  pen.ball(skin, 0.27, -0.28, 0.17, 0.165);
  for (const s of [-1, 1]) {
    pen.arc(look.ink, 0.016, 0.27 + s * 0.065, -0.29, 0.03, 0.2, Math.PI - 0.2);
    pen.disc(withAlpha(near(look, 5, 0.6), 0.6), 0.27 + s * 0.1, -0.23, 0.028, 0.02);
  }
  pen.arc(look.ink, 0.014, 0.27, -0.23, 0.028, 0.3, Math.PI - 0.3);
  pen.curve(look.hairs[0], 0.022, [[0.27, -0.44], [0.3, -0.5], [0.34, -0.46]]);
};

const secret: Thing = (pen, look, tones) => {
  // A box with a lock. Nobody knows more.
  const chest = near(look, 28, 0.44);
  pen.box(chest, -0.28, -0.3, 0.56, 0.3, 0.03);
  pen.form(light(look, chest, 0.14), (c) => {
    c.moveTo(-0.3, -0.28);
    c.bezierCurveTo(-0.3, -0.56, 0.3, -0.56, 0.3, -0.28);
    c.closePath();
  });
  for (const x of [-0.2, 0.2]) pen.flat(tones[0], x - 0.03, -0.46, 0.06, 0.46);
  pen.box(near(look, 46, 0.78), -0.08, -0.34, 0.16, 0.16, 0.03);
  pen.disc(look.ink, 0, -0.28, 0.025);
  pen.line(look.ink, 0.022, [0, -0.28], [0, -0.22]);
};

const feather: Thing = (pen, look, tones) => {
  pen.at(0, -0.06, 1, (p) => {
    const trace = (c: Ctx) => {
      c.moveTo(-0.4, 0.02);
      c.bezierCurveTo(-0.2, -0.26, 0.24, -0.34, 0.48, -0.26);
      c.bezierCurveTo(0.34, -0.06, 0.02, 0.06, -0.4, 0.02);
    };
    p.form(tones[0], trace);
    p.clip(trace, () => {
      for (let i = 0; i < 7; i++) p.line(light(look, tones[0], 0.5), 0.022, [-0.26 + i * 0.1, -0.02 - i * 0.03], [-0.14 + i * 0.1, -0.24 - i * 0.02]);
    });
    p.curve(look.pale, 0.024, [[-0.52, 0.05], [-0.1, -0.05], [0.44, -0.25]]);
  });
};

const fish: Thing = (pen, look, tones) => {
  pen.poly(tones[0], [[0.3, -0.16], [0.56, -0.34], [0.54, 0.02]]);
  const trace = (c: Ctx) => {
    c.moveTo(-0.5, -0.15);
    c.bezierCurveTo(-0.3, -0.42, 0.14, -0.38, 0.38, -0.16);
    c.bezierCurveTo(0.14, 0.05, -0.3, 0.06, -0.5, -0.15);
  };
  pen.form(tones[0], trace);
  pen.clip(trace, () => {
    for (let i = 0; i < 12; i++) pen.arc(light(look, tones[0], 0.5), 0.018, -0.16 + (i % 4) * 0.13, -0.26 + Math.floor(i / 4) * 0.1, 0.06, -1.3, 1.3);
  });
  pen.ball(light(look, near(look, 48, 0.8), 0.4), -0.32, -0.19, 0.05);
  pen.disc(look.ink, -0.33, -0.19, 0.022);
};

const loaf: Thing = (pen, look) => {
  const crust = near(look, 32, 0.6);
  pen.blob(crust, [[-0.46, -0.04], [-0.44, -0.3], [-0.1, -0.44], [0.26, -0.4], [0.47, -0.22], [0.42, -0.02], [0, 0.01]]);
  for (const x of [-0.24, 0, 0.24]) pen.limb(light(look, crust, 0.5), [[x - 0.05, -0.36], [x + 0.06, -0.25]], [0.03, 0.028], 0.01);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.09, -0.17, 0.022, 0.03);
  pen.line(look.ink, 0.018, [-0.13, -0.225], [-0.06, -0.24]);
  pen.curve(look.ink, 0.018, [[-0.06, -0.09], [0, -0.075], [0.08, -0.105]]);
  for (const s of [-1, 1]) pen.disc(withAlpha(near(look, 5, 0.56), 0.6), s * 0.18, -0.11, 0.035, 0.022);
};

const apples: Thing = (pen, look) => {
  const red = near(look, 5, 0.5);
  for (const [x, y] of [[-0.2, -0.13], [0.2, -0.13], [0, -0.13], [-0.1, -0.31], [0.11, -0.31]]) {
    pen.ball(red, x, y, 0.13, 0.125);
    pen.arc(look.pale, 0.016, x, y, 0.08, 3.5, 4.5);
    pen.line(look.ink, 0.018, [x, y - 0.1], [x + 0.03, y - 0.17]);
  }
};

const cloud: Thing = (pen, look) => {
  const soft1 = light(look, near(look, 210, 0.7), 0.6);
  pen.form(soft1, (c) => {
    c.moveTo(-0.36, -0.06);
    c.bezierCurveTo(-0.62, -0.1, -0.54, -0.38, -0.32, -0.34);
    c.bezierCurveTo(-0.28, -0.64, 0.12, -0.62, 0.14, -0.4);
    c.bezierCurveTo(0.34, -0.5, 0.5, -0.32, 0.42, -0.22);
    c.bezierCurveTo(0.58, -0.12, 0.44, -0.02, 0.32, -0.05);
    c.closePath();
  });
  for (const s of [-1, 1]) pen.arc(look.ink, 0.018, s * 0.1 - 0.05, -0.24, 0.035, 0.1, Math.PI - 0.1);
};

const mouse: Thing = (pen, look, tones) => {
  const fur = lerpColor(look.ink, look.pale, 0.62);
  pen.curve(near(look, 10, 0.68), 0.024, [[0.14, -0.03], [0.32, 0], [0.38, -0.12]]);
  pen.blob(fur, [[-0.14, 0], [-0.12, -0.2], [0.06, -0.24], [0.17, 0]]);
  for (const s of [-1, 1]) {
    pen.ball(fur, -0.03 + s * 0.11, -0.4, 0.085);
    pen.disc(near(look, 10, 0.72), -0.03 + s * 0.11, -0.395, 0.05);
  }
  pen.ball(fur, -0.04, -0.28, 0.13, 0.11);
  for (const s of [-1, 1]) pen.disc(look.ink, -0.05 + s * 0.045, -0.3, 0.017);
  pen.disc(near(look, 350, 0.55), -0.06, -0.24, 0.02);
  pen.limb(tones[0], [[-0.13, -0.17], [0.05, -0.17]], [0.024, 0.024], 0.01);
};

const cheese: Thing = (pen, look) => {
  const gold = near(look, 48, 0.8);
  pen.poly(gold, [[-0.4, 0], [-0.4, -0.22], [0.38, -0.44], [0.42, -0.2], [0.42, 0]]);
  pen.poly(light(look, gold, 0.4), [[-0.4, -0.22], [0.12, -0.52], [0.38, -0.44]]);
  for (const [x, y, r] of [[-0.18, -0.1, 0.05], [0.08, -0.17, 0.06], [0.28, -0.08, 0.045]]) pen.disc(deep(look, gold, 0.25), x, y, r, r * 0.8);
};

const weights = (count: number): Thing => (pen, look) => {
  const iron = lerpColor(look.ink, look.pale, look.night ? 0.42 : 0.3);
  const brass = near(look, 44, 0.72);
  for (let i = 0; i < count; i++) {
    const s = 0.34 - i * 0.06;
    pen.at(-0.24 + i * 0.26, 0, s, (p) => {
      p.poly(i % 2 ? brass : iron, [[-0.42, 0], [-0.34, -0.8], [0.34, -0.8], [0.42, 0]], 0.05);
      p.stroke(i % 2 ? brass : iron, 0.13, (c) => c.arc(0, -0.94, 0.16, Math.PI * 0.9, Math.PI * 2.1));
      p.line(light(look, i % 2 ? brass : iron, 0.5), 0.07, [-0.22, -0.66], [-0.27, -0.14]);
    });
  }
};

// ── Scales. They stand on y = 0. ─────────

interface Stall {
  pen: Pen;
  look: Look;
  size: number;
  tones: readonly string[];
  brass: string;
  steel: string;
  wood: string;
  /** Tilt of a beam, with the balance control in it */
  tilt: (much: number) => number;
  person: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras) => void;
}

type Load = Thing | null;

function bowlOf({ pen, look, brass }: Stall, x: number, y: number, wide: number, load: Load, tones: readonly string[], hang = 0.36) {
  for (const s of [-1, 0.15, 1]) pen.line(deep(look, brass, 0.35), 0.012, [x, y - hang], [x + s * wide * 0.94, y]);
  if (load) pen.at(x, y + 0.012, wide * 1.42, (p) => load(p, look, tones), 0, false, 0.028);
  pen.form(brass, (c) => {
    c.moveTo(x - wide, y);
    c.bezierCurveTo(x - wide * 0.8, y + wide * 0.62, x + wide * 0.8, y + wide * 0.62, x + wide, y);
    c.quadraticCurveTo(x, y + 0.05, x - wide, y);
  });
  pen.curve(light(look, brass, 0.55), 0.016, [[x - wide * 0.72, y + 0.05], [x - wide * 0.45, y + wide * 0.27], [x - wide * 0.1, y + wide * 0.37]]);
}

/** Two bowls on a beam. Positive turns let the right one sink. */
function balance(stall: Stall, form: number, x: number, turn: number, left: Load, right: Load, wide = 0.25) {
  const { pen, look, size, tones, brass, wood, steel } = stall;
  pen.at(x, 0, size, (p) => {
    const inner = { ...stall, pen: p };
    const high = 1.02;
    const arm = 0.42;
    soft(p, 0, 0, 0.32, 0.04);
    if (form === 0) {
      // Turned column
      p.box(wood, -0.24, -0.08, 0.48, 0.08, 0.02);
      p.blob(brass, [[-0.05, -0.08], [-0.1, -0.16], [-0.04, -0.28], [-0.035, -0.6], [-0.06, -0.72], [-0.02, -high], [0.02, -high], [0.06, -0.72], [0.035, -0.6], [0.04, -0.28], [0.1, -0.16], [0.05, -0.08]]);
      p.ball(brass, 0, -high - 0.09, 0.05);
    } else if (form === 1) {
      // A bird carries the beam
      const plume = tones[2 % tones.length];
      p.box(wood, -0.2, -0.07, 0.4, 0.07, 0.02);
      for (const s of [-1, 1]) p.line(brass, 0.026, [s * 0.05, -0.36], [s * 0.05, -0.06]);
      p.blob(plume, [[-0.2, -0.3], [-0.12, -0.52], [0.06, -0.6], [0.16, -0.44], [0.08, -0.32]]);
      p.limb(plume, [[0.06, -0.5], [0.1, -0.76], [0, -high + 0.02]], [0.08, 0.05, 0.034]);
      p.limb(light(look, plume, 0.4), [[-0.16, -0.38], [0.02, -0.44]], [0.02, 0.06], 0.01);
      p.facet(brass, [0.0, -0.98], [0.12, -0.93], [0.02, -0.92]);
      p.disc(look.ink, 0.02, -0.965, 0.011);
    } else {
      // Three legs and a crown of leaves
      for (const s of [-1, 0, 1]) p.limb(wood, [[0, -high], [s * 0.1, -0.5], [s * 0.26, 0]], [0.03, 0.03, 0.034]);
      p.ball(tones[1 % tones.length], 0, -0.5, 0.075, 0.05);
      for (const a of [-0.7, 0, 0.7]) p.at(0, -high - 0.02, 1, (q) => q.ball(near(look, 130, 0.5), 0, -0.1, 0.034, 0.08), a);
    }
    const end = (s: number): Dot => [s * arm * Math.cos(turn), -high + s * arm * Math.sin(turn)];
    const [a, b] = [end(-1), end(1)];
    p.limb(brass, [a, [0, -high - 0.035], b], [0.02, 0.042, 0.02]);
    p.ball(steel, 0, -high - 0.01, 0.045);
    p.at(0, -high - 0.02, 1, (q) => q.facet(near(look, 5, 0.5), [-0.018, 0], [0.018, 0], [0, 0.2]), turn);
    bowlOf(inner, a[0], a[1] + 0.43, wide, left, tones, 0.42);
    bowlOf(inner, b[0], b[1] + 0.43, wide, right, tones, 0.42);
  });
}

/** A face without numbers. The hand turns with the load. */
const dial = ({ look }: Stall, p: Pen, x: number, y: number, r: number, hand: number) => {
  p.ball(look.pale, x, y, r);
  for (let i = 0; i < 9; i++) p.line(look.ink, r * 0.07, polar(r * 0.72, -4.1 + i * 0.63, x, y), polar(r * 0.88, -4.1 + i * 0.63, x, y));
  p.line(near(look, 5, 0.5), r * 0.13, [x, y], polar(r * 0.7, -Math.PI / 2 + hand, x, y));
  p.disc(look.ink, x, y, r * 0.12);
};

function hanging(stall: Stall, x: number, top: number, low: number, hand: number, load: Load, wide = 0.3) {
  const { pen, look, size, tones, steel, brass } = stall;
  pen.stroke(steel, 0.026, (c) => {
    c.moveTo(x, top - 0.12);
    c.lineTo(x, top);
  });
  pen.box(tones[1 % tones.length], x - 0.13 * size, top, 0.26 * size, 0.3 * size, 0.05);
  dial(stall, pen, x, top + 0.15 * size, 0.105 * size, hand);
  pen.line(steel, 0.03, [x, top + 0.3 * size], [x, low - 0.3 * size]);
  bowlOf({ ...stall, brass }, x, low, wide * size, load, tones, 0.3 * size);
  pen.ball(look.ink, x, low - 0.3 * size, 0.018);
}

function counter(stall: Stall, x: number, y: number, hand: number, load: Load, wide = 0.27) {
  const { pen, look, size, tones, steel } = stall;
  pen.at(x, y, size, (p) => {
    p.form(tones[0], (c) => {
      c.moveTo(-0.2, 0);
      c.quadraticCurveTo(-0.17, -0.3, -0.06, -0.38);
      c.lineTo(0.06, -0.38);
      c.quadraticCurveTo(0.17, -0.3, 0.2, 0);
      c.closePath();
    });
    dial(stall, p, 0, -0.17, 0.12, hand);
    if (load) p.at(0, -0.43, wide * 1.5, (q) => load(q, look, [tones[1 % tones.length], tones[2 % tones.length], tones[0]]), 0, false, 0.028);
    p.form(steel, (c) => {
      c.moveTo(-wide, -0.46);
      c.quadraticCurveTo(-wide * 0.7, -0.36, 0, -0.36);
      c.quadraticCurveTo(wide * 0.7, -0.36, wide, -0.46);
      c.quadraticCurveTo(0, -0.41, -wide, -0.46);
    });
  });
}

function table({ pen, look, wood }: Stall, x: number, wide: number, h = 0.36) {
  for (const s of [-1, 1]) pen.box(wood, x + s * (wide / 2 - 0.07) - 0.025, -h, 0.05, h, 0.01);
  pen.box(light(look, wood, 0.25), x - wide / 2, -h - 0.03, wide, 0.065, 0.015);
}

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
const WATCH: Pose = { ...STAND, hands: [[-0.15, -0.5], [0.15, -0.5]], face: 0.7 };
const POINT: Pose = { ...STAND, hands: [[-0.15, -0.5], [0.27, -0.64]], face: 0.7, mood: 'open' };
/** Sits in a bowl */
const PERCH: Pose = { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.19, -0.42], [0.19, -0.42]], feet: [[-0.1, 0.04], [0.1, 0.04]], face: 0, arms: [-1, 1], legs: [1, -1], mood: 'laugh' };

type Weighing = (stall: Stall) => void;

const WEIGHINGS: readonly Weighing[] = [
  (stall) => {
    // One cat, three cabbages
    const three: Thing = (p, look, tones) => {
      for (const [x, y] of [[-0.2, 0], [0.2, 0], [0, -0.28]]) p.at(x, y, 0.92, (q) => cabbage(q, look, tones));
    };
    stall.person(0, -0.78, 0, { ...WATCH, mood: 'wow' });
    balance(stall, 0, 0, stall.tilt(-0.34), cat, three);
    stall.person(1, 0.8, 0, flipped({ ...POINT, mood: 'laugh' }), { child: true });
  },
  (stall) => {
    // As heavy as a melon, and asleep
    balance(stall, 2, 0, stall.tilt(0.04), baby, melon, 0.27);
    stall.person(0, -0.8, 0.02, { ...WATCH, hands: [[-0.1, -0.68], [0.08, -0.68]], arms: [1, -1], mood: 'smile' }, { cut: 'dress' });
    stall.person(1, 0.8, 0.02, flipped({ ...WATCH, mood: 'calm' }), { style: 6, beard: 2, cut: 'trousers' });
  },
  (stall) => {
    // A secret and a feather
    balance(stall, 1, 0, stall.tilt(0.4), feather, secret);
    stall.person(0, 0.82, 0, flipped({ ...STAND, hands: [[-0.15, -0.5], [0.15, -0.82]], arms: [1, 1], face: 0.5, mood: 'calm' }));
    stall.person(1, -0.8, 0, { ...POINT, mood: 'wow' }, { specs: true });
  },
  (stall) => {
    // Only the foot, please
    const { pen, look, tones, steel, size } = stall;
    const grey = lerpColor(look.ink, look.pale, look.night ? 0.52 : 0.6);
    const dark = deep(look, grey, 0.2);
    for (const [x, tone] of [[-0.52, dark], [-0.02, dark], [-0.62, grey]] as const) pen.limb(tone, [[x, -0.4], [x, -0.05]], [0.11, 0.1]);
    pen.curve(dark, 0.03, [[-0.76, -0.62], [-0.86, -0.46], [-0.83, -0.3]]);
    pen.blob(grey, [[-0.78, -0.5], [-0.62, -0.88], [-0.2, -0.96], [0.1, -0.8], [0.08, -0.42], [-0.3, -0.28], [-0.66, -0.3]]);
    const cloth = (c: Ctx) => {
      c.moveTo(-0.54, -0.91);
      c.quadraticCurveTo(-0.34, -0.97, -0.14, -0.95);
      c.lineTo(-0.12, -0.5);
      c.quadraticCurveTo(-0.34, -0.42, -0.56, -0.5);
      c.closePath();
    };
    pen.form(tones[0], cloth);
    pen.clip(cloth, () => {
      for (let i = 0; i < 5; i++) pen.facet(light(look, tones[0], 0.6), [-0.56 + i * 0.1, -0.44], [-0.5 + i * 0.1, -0.58], [-0.44 + i * 0.1, -0.44]);
    });
    pen.at(0.42, 0, size, (p) => {
      p.box(tones[1 % tones.length], -0.24, -0.1, 0.48, 0.1, 0.03);
      p.box(steel, -0.27, -0.14, 0.54, 0.05, 0.02);
      p.limb(tones[1 % tones.length], [[0.25, -0.06], [0.27, -0.72]], [0.03, 0.03]);
      dial(stall, p, 0.27, -0.82, 0.14, 1.9);
    });
    pen.limb(grey, [[-0.02, -0.5], [0.2, -0.36], [0.34, -0.14 * size - 0.06]], [0.13, 0.11, 0.095]);
    for (const x of [0.28, 0.34, 0.4]) pen.disc(look.pale, x, -0.14 * size - 0.01, 0.022, 0.026);
    pen.ball(grey, 0.14, -0.82, 0.2, 0.19);
    pen.blob(dark, [[0.0, -0.98], [-0.16, -0.96], [-0.2, -0.72], [-0.06, -0.62], [0.05, -0.74]]);
    pen.limb(grey, [[0.26, -0.78], [0.38, -0.62], [0.34, -0.48], [0.44, -0.44]], [0.08, 0.055, 0.042, 0.032]);
    pen.disc(look.ink, 0.21, -0.86, 0.018);
    pen.arc(look.ink, 0.014, 0.21, -0.88, 0.035, Math.PI * 1.1, Math.PI * 1.8);
    stall.person(0, 0.96, 0.02, flipped({ ...WATCH, mood: 'open' }), { hat: 'cap' });
  },
  (stall) => {
    // The loaf lies about its weight
    const { pen, look, tones } = stall;
    table(stall, 0, 0.8);
    counter(stall, 0, -0.38, -1.7, loaf, 0.31);
    // It has help from above
    const y = -0.38 - 0.62 * stall.size;
    for (const [x, by, k] of [[-0.15, -1.32, 0], [0.13, -1.36, 1]]) {
      pen.line(look.ink, 0.01, [x * 0.5, y], [x, by + 0.12]);
      pen.ball(tones[k], x, by, 0.1, 0.125);
      pen.arc(look.pale, 0.018, x, by, 0.066, 3.5, 4.4);
    }
    stall.person(0, 0.72, 0.02, flipped({ ...WATCH, hands: [[-0.18, -0.5], [0.17, -0.5]], mood: 'sour' }), { cut: 'dress' });
    stall.person(1, -0.7, 0.02, { ...POINT, mood: 'smile' }, { hat: 'chef', hatColor: look.pale, apron: look.pale });
  },
  (stall) => {
    // A thumb too much
    const { pen, tones, look } = stall;
    const skin = look.skins[1];
    const turn = stall.tilt(0.3);
    const [ex, ey] = [(0.42 * Math.cos(turn) + 0.24) * stall.size, (-0.59 + 0.42 * Math.sin(turn)) * stall.size];
    const sx = ex + 0.36;
    stall.person(0, sx, 0, flipped({ ...STAND, hands: [[-0.15, -0.48], [(sx - ex - 0.07) / 0.92, (ey - 0.05) / 0.92]], arms: [1, -1], face: 0.5, mood: 'closed' }), { apron: deep(look, tones[0], 0.15), hat: 'straw', style: 0, beard: 1, cut: 'trousers', skin });
    balance(stall, 0, 0, turn, weights(3), apples);
    pen.at(ex + 0.07, ey - 0.05, 1, (p) => {
      p.limb(skin, [[-0.02, 0.0], [-0.055, 0.045]], [0.026, 0.024]);
      p.ball(skin, 0.01, -0.012, 0.05, 0.044);
      for (const x of [-0.016, 0.008, 0.032]) p.line(deep(look, skin, 0.45), 0.007, [x, -0.03], [x - 0.004, 0.004]);
    });
    stall.person(1, -0.78, 0, { ...POINT, mood: 'sour' }, { style: 2, beard: 0, cut: 'dress', hair: lerpColor(look.ink, look.pale, 0.82) });
  },
  (stall) => {
    // Bigger than the one who caught it
    const { pen, look } = stall;
    for (const s of [-1, 1]) pen.limb(stall.wood, [[s * 0.52, 0.02], [0, -1.4]], [0.03, 0.026]);
    hanging(stall, 0, -1.28, -0.42 + stall.tilt(0.14), 2.2, (p, l, tones) => p.at(0, -0.02, 1.35, (q) => fish(q, l, tones)), 0.31);
    stall.person(0, -0.7, 0.03, { ...STAND, hands: [[-0.36, -0.72], [0.36, -0.72]], arms: [1, -1], face: 0.2, mood: 'laugh' }, { hat: 'bobble' });
    pen.disc(withAlpha(near(look, 205, 0.6), 0.5), 0, 0.03, 0.16, 0.03);
    stall.person(1, 0.7, 0.03, flipped({ ...WATCH, mood: 'wow' }), { child: true });
  },
  (stall) => {
    // The cloud still has to rain
    const { pen, look } = stall;
    pen.limb(stall.wood, [[0.36, 0.02], [0.34, -1.4], [0.1, -1.42], [-0.05, -1.4]], [0.034, 0.03, 0.026, 0.024]);
    hanging(stall, 0, -1.3, -0.5 + stall.tilt(0.1), 0.7, cloud, 0.31);
    for (const [x, y] of [[-0.18, -0.24], [0, -0.18], [0.16, -0.27], [-0.09, -0.08], [0.1, -0.06]]) pen.blob(near(look, 205, 0.52), [[x, y - 0.045], [x + 0.022, y + 0.01], [x, y + 0.028], [x - 0.022, y + 0.01]], 0.008);
    pen.ball(near(look, 205, 0.6), 0, 0.03, 0.26, 0.04);
    stall.person(0, -0.7, 0, { ...STAND, hands: [[-0.16, -0.48], [0.18, -0.86]], arms: [1, 1], face: 0.6, mood: 'smile' }, {}, { held: [null, (p) => {
      p.line(look.ink, 0.016, [0, 0.05], [0, -0.32]);
      p.form(stall.tones[0], (c) => {
        c.moveTo(-0.28, -0.26);
        c.bezierCurveTo(-0.24, -0.5, 0.24, -0.5, 0.28, -0.26);
        c.quadraticCurveTo(0.19, -0.31, 0.09, -0.26);
        c.quadraticCurveTo(0, -0.31, -0.09, -0.26);
        c.quadraticCurveTo(-0.19, -0.31, -0.28, -0.26);
      });
    }] });
  },
  (stall) => {
    // Grandmother and child, exactly
    const { pen, look } = stall;
    const turn = stall.tilt(0.16);
    balance(stall, 2, 0, turn, null, null, 0.29);
    const at = (s: number): Dot => [s * 0.42 * stall.size * Math.cos(turn), (-1.02 + s * 0.42 * Math.sin(turn) + 0.45) * stall.size];
    pen.at(0, 0, 1, () => {
      const [ax, ay] = at(1);
      stall.person(0, ax, ay, PERCH, { style: 2, beard: 0, specs: true, cut: 'dress', hair: lerpColor(look.ink, look.pale, 0.82) });
      const [bx, by] = at(-1);
      stall.person(1, bx, by, { ...PERCH, mood: 'wow' }, { child: true });
      for (const [x, y] of [[ax, ay], [bx, by]]) bowlOf({ ...stall }, x, y - 0.01, 0.29 * stall.size, null, stall.tones, 0);
    });
    stall.person(2, -0.92, 0.03, { ...WATCH, mood: 'laugh' });
  },
  (stall) => {
    // The mouse is for the cheese
    const { pen, look, wood } = stall;
    pen.box(wood, -0.26, -0.24, 0.52, 0.24, 0.02);
    for (const y of [-0.16, -0.08]) pen.line(deep(look, wood, 0.4), 0.012, [-0.26, y], [0.26, y]);
    pen.at(0, -0.24, 0.86, (p) => balance({ ...stall, pen: p }, 1, 0, stall.tilt(-0.3), cheese, mouse, 0.25));
    stall.person(0, 0.74, 0, flipped({ ...WATCH, hands: [[-0.14, -0.46], [0.1, -0.68]], arms: [1, 1], mood: 'calm' }), { cut: 'skirt' });
  },
  (stall) => {
    // One flat scale after the other
    const { look, tones } = stall;
    table(stall, 0, 1.3);
    counter(stall, -0.38, -0.38, 0.4, apples, 0.25);
    counter({ ...stall, tones: [tones[1 % tones.length], tones[2 % tones.length], tones[0]] }, 0.36, -0.38, -0.9, cabbage, 0.25);
    stall.person(0, 0, -0.1, { ...STAND, hands: [[-0.24, -0.6], [0.24, -0.6]], arms: [1, -1], face: 0, mood: 'laugh' }, { apron: undefined, hat: 'scarf', hatColor: tones[0], cut: 'dress', trim: look.pale });
    stall.person(1, 0.88, 0.02, flipped({ ...POINT, mood: 'tongue' }), { child: true });
  },
  (stall) => {
    // The sliding weight and a very small carrot
    const { pen, look, size, brass, wood, steel, tones } = stall;
    for (const s of [-1, 1]) pen.limb(wood, [[s * 0.2, 0.02], [0, -1.18]], [0.032, 0.028]);
    const turn = stall.tilt(-0.24);
    pen.at(0, -1.12, size, (p) => {
      p.at(0, 0, 1, (q) => {
        q.limb(brass, [[-0.34, 0], [0.62, -0.02]], [0.034, 0.022]);
        for (let i = 0; i < 9; i++) q.line(look.ink, 0.01, [0.08 + i * 0.056, -0.018], [0.08 + i * 0.056, 0.01]);
        q.ball(steel, 0, 0, 0.045);
        q.line(steel, 0.02, [0.44, 0.0], [0.44, 0.08]);
        q.blob(tones[1 % tones.length], [[0.4, 0.08], [0.34, 0.2], [0.44, 0.28], [0.54, 0.2], [0.48, 0.08]]);
      }, turn);
      const [x, y] = polar(0.32, Math.PI + turn);
      bowlOf({ ...stall, pen: p }, x, y + 0.5, 0.27, (q, l) => {
        const orange = near(l, 25, 0.58);
        for (const [dx, t] of [[-0.05, -0.4], [0, 0], [0.05, 0.4]]) q.limb(near(l, 130, 0.5), [[0.24, -0.16], [0.4 + dx, -0.36 - (t ? 0 : 0.05)]], [0.024, 0.03]);
        q.limb(orange, [[0.24, -0.14], [-0.3, -0.04]], [0.09, 0.015]);
      }, tones, 0.46);
    });
    stall.person(0, 0.78, 0, flipped({ ...POINT, mood: 'smile' }), { hat: 'straw' });
    stall.person(1, -0.82, 0.02, { ...WATCH, mood: 'open', nod: -0.1 }, { cut: 'dress' });
  },
];

const PRODUCE: readonly ((look: Look) => string)[] = [
  (look) => near(look, 5, 0.52),
  (look) => near(look, 28, 0.62),
  (look) => near(look, 50, 0.8),
  (look) => near(look, 125, 0.54),
  (look) => near(look, 290, 0.42),
  (look) => near(look, 80, 0.68),
];

// scheme-mode: semantic — bg tints the square, foregrounds are the awnings and clothes
export const marketScaleWeighings: PatternGenerator = {
  name: 'market-scale-weighings',
  displayName: 'Market Scale Weighings',
  description:
    'What people put on the market scales: a cat against three cabbages, a sleeping baby against a melon, a secret against a feather, the foot of an elephant, a loaf that lies about its weight and a seller with a thumb too much.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const scaleSize = getParam(options, paramDefs, 'scaleSize');
    const goods = getParam(options, paramDefs, 'goods');
    const level = getParam(options, paramDefs, 'balance');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345, 68);
    const own = forkRand(rand);
    const order = shuffledOrder(own, WEIGHINGS.length);
    const [slideX, slideY, hueRoll] = rolls(own, 3);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.26, 1.78];

    const tones = single ? [0.5, 0.32, 0.68].map((step) => toned(look, look.brights[0], step)) : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.5));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const clothes = tones.flatMap((color, i) => [toned(look, color, i % 2 ? 0.74 : 0.32), toned(look, color, i % 2 ? 0.32 : 0.74)]);
    const wood = near(look, 28, night ? 0.44 : 0.48);
    const brass = near(look, 44, night ? 0.72 : 0.7);
    const steel = lerpColor(ink, pale, 0.68);
    const reach = Math.ceil(halfX / across) + 1;
    const rows = Math.ceil(halfY / down) + 1;

    for (let row = -rows; row <= rows; row++) {
      const floor = (row + slideY) * down + 0.4;
      if (floor < -halfY - 0.5 || floor > halfY + 1.9) continue;
      const shift = (wrapIndex(row, 2) * 0.5 + slideX) * across;
      const hue = at(row * 2 + Math.floor(hueRoll * 6));
      const back = night ? lerpColor(ink, hue, 0.2) : lerpColor(bg, hue, 0.2);
      const top = floor - down + 0.16;
      pen.flat(back, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, down);
      const stone = night ? lerpColor(ink, near(look, 32, 0.6), 0.3) : light(look, near(look, 34, 0.66), 0.5);
      pen.flat(stone, -halfX - 0.1, floor - 0.2, halfX * 2 + 0.2, 0.37);
      for (let j = 0; j < 3; j++) for (let i = Math.floor((-halfX - 0.5 - shift) / 0.36); i * 0.36 + shift < halfX + 0.4; i++) pen.disc(deep(look, stone, 0.12), (i + (j % 2) * 0.5) * 0.36 + shift, floor - 0.14 + j * 0.11, 0.15, 0.036);

      const cells: { x: number; col: number }[] = [];
      for (let col = -reach; col <= reach; col++) {
        const x = col * across + shift;
        if (Math.abs(x) < halfX + 1.6) cells.push({ x, col });
      }
      // Stalls full of fruit between the scales
      for (const { x, col } of cells) {
        const sx = x + across / 2;
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
          const [come, kindRoll] = rolls(cellAt(row, col, 3 + j * 2 + i), 2);
          const [bx, by] = [sx - 0.3 + i * 0.31, floor - 0.2 - (1 - j) * 0.3 - 0.26];
          if (come > goods * 1.1) continue;
          const color = PRODUCE[Math.floor(kindRoll * 6)](look);
          for (let k = 0; k < 9; k++) pen.ball(k % 4 ? color : light(look, color, 0.2), bx + 0.045 + (k % 4) * 0.066 + (k > 3 ? 0.033 : 0), by - 0.01 - Math.floor(k / 4) * 0.055, 0.042, 0.04, 0, 0.009);
          pen.box(wood, bx, by, 0.29, 0.25, 0.012);
          for (const y of [0.085, 0.165]) pen.line(deep(look, wood, 0.45), 0.012, [bx, by + y], [bx + 0.29, by + y]);
        }
      }
      // Awnings from end to end
      for (const { x, col } of cells) {
        const color = at(col * 2 + row + Math.floor(hueRoll * 9));
        const other = wrapIndex(col, 3) === 1 ? light(look, color, 0.6) : pale;
        const [left, wide, high] = [x - across / 2, across, 0.3];
        for (const px of [left + 0.03]) pen.box(steel, px - 0.018, top, 0.036, down - 0.32, 0);
        const n = 10;
        for (let i = 0; i < n; i++) {
          const [a, b] = [left + (wide * i) / n, left + (wide * (i + 1)) / n];
          const lean = (v: number) => (v - x) * 0.04;
          pen.form(i % 2 ? other : color, (c) => {
            c.moveTo(a - lean(a), top);
            c.lineTo(b - lean(b), top);
            c.lineTo(b, top + high);
            c.arc((a + b) / 2, top + high, (b - a) / 2, 0, Math.PI);
            c.closePath();
          }, 0.01);
        }
        pen.flat(withAlpha(ink, 0.14), left, top + high - 0.05, wide, 0.05);
      }

      for (const { x, col } of cells) {
        const flip = cellAt(row, col, 1)() < 0.5;
        const serial = col * 3 + row * 5 + Math.floor(hueRoll * 11);
        pen.at(x, floor, 1, (spot) => {
          const stall: Stall = {
            pen: spot,
            look,
            size: scaleSize,
            tones: [at(serial), at(serial + 1), at(serial + 2)],
            brass,
            steel,
            wood,
            tilt: (much) => much * clamp(level * 1.35, 0, 1.2),
            person: (k, px, py, pose, change = {}, extra = {}) => {
              const wear: Wear = { ...wearOf(look, crowdAt(row, col, k), back, clothes), ...change };
              if (py > -0.3) soft(spot, px, py + 0.005, 0.17, 0.03);
              spot.at(px, py, 0.92 * (wear.child ? 0.76 : 1), (p) => drawPerson(p, wear, pose, extra), 0, false, 0.016);
            },
          };
          WEIGHINGS[order[wrapIndex(col + row * 5, WEIGHINGS.length)]](stall);
        }, 0, flip);
      }
    }
    ctx.restore();
  },
};
