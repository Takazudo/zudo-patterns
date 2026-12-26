import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cupSize', label: 'Cup Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stacking', label: 'Stacking (low to daring)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Cups: one unit high, the middle of the lower edge on the origin ─────────

interface Print {
  paper: string;
  mark: string;
  second: string;
  /** Eleven printed patterns */
  kind: number;
}

const [MOUTH, FOOT, TILT] = [0.44, 0.31, 0.2];

/** A tapered cylinder seen a little from above. Upside down it shows its foot, upright its dark inside. */
function drawCup(pen: Pen, { paper, mark, second, kind }: Print, upright = false) {
  const { look, ctx } = pen;
  const [high, low] = upright ? [MOUTH, FOOT] : [FOOT, MOUTH];
  /** A place on the wall: around from -1 to 1, and down from 0 to 1 */
  const on = (around: number, down: number): Dot => {
    const [angle, r] = [clamp(around, -1, 1) * Math.PI * 0.5, mix(high, low, down)];
    return [Math.sin(angle) * r, down - 1 + Math.cos(angle) * r * TILT];
  };
  const wall = (c: Ctx) => {
    c.moveTo(-high, -1);
    c.lineTo(-low, 0);
    c.ellipse(0, 0, low, low * TILT, 0, Math.PI, 0, true);
    c.lineTo(high, -1);
    c.ellipse(0, -1, high, high * TILT, 0, 0, Math.PI, true);
    c.closePath();
  };
  pen.form(paper, wall);
  /** A strip of the wall between two heights */
  const hoop = (color: string, from: number, to: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i <= 8; i++) ctx.lineTo(...on(i / 4 - 1, from));
    for (let i = 8; i >= 0; i--) ctx.lineTo(...on(i / 4 - 1, to));
    ctx.fill();
  };
  const patch = (color: string, ...spots: Dot[]) => pen.facet(color, ...spots.map(([a, d]) => on(a, d)));
  const fine = pen.pixel > 15;
  if (kind === 0) for (let i = -4; i <= 4; i += 2) patch(mark, [i / 4.5 - 0.11, 0], [i / 4.5 + 0.11, 0], [i / 4.5 + 0.11, 1], [i / 4.5 - 0.11, 1]);
  else if (kind === 1) for (const [a, b, c] of [[0.12, 0.3, mark], [0.42, 0.54, second], [0.66, 0.84, mark]] as const) hoop(c, a, b);
  else if (kind === 2) {
    for (let j = 0; j < (fine ? 4 : 2); j++) for (let i = -2; i <= 2; i++) {
      const a = (i + (j % 2) * 0.5) * 0.42;
      if (Math.abs(a) < 0.92) pen.disc(j % 2 ? second : mark, ...on(a, 0.16 + j * (fine ? 0.23 : 0.4)), 0.062 * Math.cos(a * 1.5) + 0.012, 0.066);
    }
  } else if (kind === 3) pen.clip(wall, () => {
    for (const [d, c] of [[0.26, mark], [0.52, second], [0.78, mark]] as const) pen.stroke(c, 0.085, (path) => {
      for (let i = 0; i <= 12; i++) path.lineTo(...on(i / 6 - 1, d + (i % 2 ? 0.075 : -0.075)));
    });
  });
  else if (kind === 4) {
    hoop(mark, 0.5, 1);
    for (let i = -3; i <= 3; i++) pen.disc(mark, ...on(i * 0.3, 0.5), 0.075 * Math.cos(i * 0.42) + 0.01, 0.075);
    hoop(second, 0.76, 0.84);
  } else if (kind === 5) {
    for (let j = 0; j < 3; j++) for (let i = -3; i <= 3; i++) {
      const [a, d] = [(i + (j % 2) * 0.5) * 0.38, 0.17 + j * 0.33];
      patch(j % 2 ? second : mark, [a, d - 0.165], [a + 0.19, d], [a, d + 0.165], [a - 0.19, d]);
    }
  } else if (kind === 6) {
    for (let j = 0; j < 4; j++) for (let i = -3; i <= 3; i++) if ((i + j) % 2 === 0) patch(mark, [i * 0.3 - 0.15, j / 4], [i * 0.3 + 0.15, j / 4], [i * 0.3 + 0.15, (j + 1) / 4], [i * 0.3 - 0.15, (j + 1) / 4]);
  } else if (kind === 7) for (let i = -4; i <= 4; i++) patch(i % 2 ? second : mark, [i * 0.34 - 0.36, 0], [i * 0.34 - 0.2, 0], [i * 0.34 + 0.32, 1], [i * 0.34 + 0.16, 1]);
  else if (kind === 8) {
    for (let i = -3; i <= 3; i++) patch(i % 2 ? second : mark, [i * 0.3, 0.16], [i * 0.3 + 0.15, 1], [i * 0.3 - 0.15, 1]);
  } else if (kind === 9) pen.clip(wall, () => {
    for (const [a, d, r] of [[0, 0.46, 0.15], [-0.72, 0.3, 0.1], [0.72, 0.3, 0.1], [-0.62, 0.78, 0.1], [0.62, 0.78, 0.1]]) {
      const [x, y] = on(a, d);
      const lean = Math.cos(a * 1.4);
      if (fine) for (let k = 0; k < 6; k++) pen.disc(mark, x + Math.cos(k * 1.047) * r * lean, y + Math.sin(k * 1.047) * r, r * 0.56 * lean, r * 0.56);
      else pen.disc(mark, x, y, r * 1.3 * lean, r * 1.3);
      pen.disc(second, x, y, r * 0.5 * lean, r * 0.5);
    }
  });
  else for (const d of [0.22, 0.46, 0.7]) for (let i = -2; i <= 2; i++) pen.stroke(i % 2 ? second : mark, 0.05, (c) => c.ellipse(...on(i * 0.37, d), 0.09 * Math.cos(i * 0.5) + 0.01, 0.1, 0, 0, Math.PI));
  // Light from the left
  patch(withAlpha(look.ink, 0.2), [0.34, 0], [1, 0], [1, 1], [0.34, 1]);
  patch(withAlpha(look.ink, 0.16), [0.68, 0], [1, 0], [1, 1], [0.68, 1]);
  if (fine) patch(withAlpha(look.pale, 0.5), [-0.74, 0.08], [-0.56, 0.08], [-0.56, 0.9], [-0.74, 0.9]);
  const lip = light(look, paper, 0.6);
  if (upright) {
    pen.ball(lip, 0, -1, high, high * TILT);
    pen.ball(lerpColor(look.ink, paper, 0.24), 0, -0.99, high * 0.86, high * TILT * 0.78, 0, 0);
    pen.form(lerpColor(look.ink, paper, 0.44), (c) => {
      c.ellipse(0, -0.99, high * 0.86, high * TILT * 0.78, 0, 0.1, Math.PI * 0.6);
      c.ellipse(0, -1.02, high * 0.86, high * TILT * 0.7, 0, Math.PI * 0.6, 0.1, true);
    }, 0);
  } else {
    // The rolled edge at the mouth, and the foot with its hollow
    pen.stroke(deep(look, paper, 0.72), 0.075, (c) => c.ellipse(0, -0.02, low, low * TILT, 0, 0, Math.PI));
    pen.stroke(lip, 0.05, (c) => c.ellipse(0, -0.02, low, low * TILT, 0, 0, Math.PI));
    pen.ball(lip, 0, -1, high, high * TILT);
    pen.ball(deep(look, paper, 0.2), 0, -0.985, high * 0.8, high * TILT * 0.72, 0, fine ? 0.012 : 0);
  }
}

// ── Scenes. The pen stands on the floor in the middle of the group. ─────────

type Place = readonly [number, number];

interface Site {
  pen: Pen;
  look: Look;
  /** Height of a cup */
  cup: number;
  /** Rows of a common pyramid */
  levels: number;
  daring: number;
  prints: readonly Print[];
  tones: readonly string[];
  wood: string;
  metal: string;
  /** Roll for how two or three prints are arranged */
  order: number;
  person: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
  /** Whether helper `k` came today */
  here: (k: number) => boolean;
}

const cupAt = ({ pen, cup, prints }: Site, print: number, x: number, y: number, { turn = 0, size = 1, upright = false } = {}) => pen.at(x, y, cup * size, (p) => drawCup(p, prints[wrapIndex(print, prints.length)], upright), turn, false, 0.045);

/** Which print a cup gets: by rows, by diagonals, or every third */
const arranged = (order: number, level: number, i: number) => (order < 0.35 ? level : order < 0.7 ? i : i + level * 2) % 3;

const STEP = 0.9;
/** A pyramid. Returns the place for the next cup on top. */
function pyramid(site: Site, x: number, levels: number, { missing = 0, base = 0 } = {}): Dot {
  const { pen, cup, order, look } = site;
  pen.facet(withAlpha(look.ink, 0.17), [x - levels * STEP * cup * 0.5, base], [x + levels * STEP * cup * 0.5, base], [x + levels * STEP * cup * 0.5 + levels * cup * 0.62, base - levels * cup * 0.2], [x + levels * cup * 0.52, base - levels * cup * 0.22]);
  soft(pen, x, base + 0.012, levels * STEP * cup * 0.55, cup * 0.17);
  for (let level = 0; level < levels - missing; level++) for (let i = 0; i < levels - level; i++) cupAt(site, arranged(order, level, i), x + (i - (levels - level - 1) / 2) * STEP * cup, base - level * cup * 0.985);
  return [x, base - (levels - missing) * cup * 0.985];
}

const board = (site: Site, x: number, y: number, w: number) => {
  site.pen.box(light(site.look, site.wood, 0.3), x - w / 2, y - 0.03, w, 0.045, 0.006);
  site.pen.flat(deep(site.look, site.wood, 0.2), x - w / 2, y + 0.002, w, 0.013);
};

function stepladder({ pen, look, wood }: Site, x: number, h: number, w = 0.3) {
  for (const s of [-1, 1]) pen.limb(deep(look, wood, 0.3), [[x + 0.05, -h], [x + 0.05 + s * w * 0.42 + 0.12, -0.03]], [0.013, 0.015]);
  const steps = Math.max(2, Math.round(h / 0.15));
  for (let i = 1; i <= steps; i++) {
    const [y, t] = [(-h * i) / steps, i / steps];
    pen.box(light(look, wood, 0.25), x - w * mix(0.5, 0.36, t), y, w * mix(1, 0.72, t), 0.03, 0.006, 0.01);
  }
  for (const s of [-1, 1]) pen.limb(wood, [[x + s * w * 0.36, -h], [x + s * w * 0.52, 0.02]], [0.015, 0.017]);
}

/** A stack of cups that sit in each other, along a line */
function sleeve(site: Site, from: Dot, turn: number, count: number, print: number, bend = 0) {
  let [x, y] = from;
  let angle = turn;
  for (let i = 0; i < count; i++) {
    cupAt(site, print + (i % 3), x, y, { turn: angle });
    x += Math.sin(angle) * site.cup * 0.3;
    y -= Math.cos(angle) * site.cup * 0.3;
    angle += bend;
  }
  return [x, y] as Dot;
}

/** Cups that fly in one curve, with the way they came */
function flight(site: Site, start: Dot, reach: Dot, rise: number, count: number, print: number, from = 0.12) {
  const at = (t: number): Dot => [mix(start[0], reach[0], t), mix(start[1], reach[1], t) - rise * 4 * t * (1 - t)];
  site.pen.stroke(withAlpha(distinct(site.look.bg, [site.look.ink, site.look.pale]), 0.35), 0.012, (c) => {
    for (let i = 0; i <= 14; i++) c.lineTo(...at((i / 14) * 0.96));
  });
  for (let i = 0; i < count; i++) {
    const t = from + ((i + 0.5) / count) * (1 - from);
    cupAt(site, print + i, ...at(t), { turn: t * 5.4 + i * 1.3, upright: i % 2 === 0 });
  }
}

const REACH_UP: Pose = { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-0.12, -0.52], [0.16, -1.08]], feet: [[-0.05, 0], [0.07, 0]], face: 0.8, arms: [1, 1], legs: [0, 0] };
const KNEEL: Pose = { hip: [-0.06, -0.24], neck: [0.03, -0.55], hands: [[0.28, -0.3], [0.32, -0.2]], feet: [[-0.3, 0], [0.1, 0]], face: 0.8, arms: [-1, -1], legs: [1, -1] };
const CARRY: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[0.2, -0.56], [0.22, -0.5]], feet: [[-0.12, 0], [0.13, 0]], face: 0.9, arms: [1, -1], legs: [-1, -1] };

type Scene = (site: Site) => void;

const SCENES: readonly Scene[] = [
  (site) => {
    // The last cup, with the tongue out
    const { cup, levels, person, here } = site;
    const [x, y] = pyramid(site, -0.12, levels, { missing: 1 });
    const stand = Math.max(0.3, -y - 0.62);
    if (here(1)) person(1, -0.98, 0.05, { ...CARRY, mood: 'open', nod: -0.3 }, {}, { held: [null, (p) => site.pen === p || p.at(0.02, -0.02, 1, (q) => sleeve({ ...site, pen: q }, [0, 0], 0, 3, 1))] });
    const lx = x + levels * cup * 0.2 + 0.5;
    stepladder(site, lx, stand);
    const reach: Dot = [(x - lx + 0.05) / 0.86, (y - cup * 0.5 + stand) / 0.86];
    person(0, lx, -stand, { ...REACH_UP, hands: [[-0.2, -0.62], reach], neck: [-0.05, -0.77], face: -0.9, mood: 'tongue', arms: [1, -1] }, { style: 5, cut: 'dress', hat: 'none', beard: 0, specs: false }, {}, 0.86);
    cupAt(site, 0, x, y - 0.012);
  },
  (site) => {
    // The cat has a plan, on paper
    const { pen, look, cup, levels, metal } = site;
    pyramid(site, 0.2, Math.max(3, levels - 1));
    const fur = lerpColor(look.ink, look.pale, look.night ? 0.36 : 0.12);
    const eye = near(look, 62, 0.84);
    pen.at(-0.72, 0.05, 0.84, (p) => {
      soft(p, 0, 0, 0.36, 0.05);
      p.limb(fur, [[-0.2, -0.08], [-0.46, -0.04], [-0.56, -0.24], [-0.46, -0.42]], [0.05, 0.05, 0.045, 0.025]);
      p.blob(fur, [[0, -0.52], [0.14, -0.46], [0.2, -0.22], [0.24, -0.02], [-0.24, -0.02], [-0.26, -0.2], [-0.14, -0.46]]);
      p.limb(fur, [[0.1, -0.36], [0.3, -0.24], [0.5, -0.2]], [0.055, 0.045, 0.04]);
      p.ball(look.pale, 0.53, -0.2, 0.05, 0.042);
      for (const s of [-1, 1]) p.poly(fur, [[0.02 + s * 0.2, -0.62], [0.02 + s * 0.19, -0.92], [0.02 + s * 0.04, -0.78]]);
      p.ball(fur, 0.02, -0.64, 0.23, 0.18);
      for (const s of [-1, 1]) {
        p.ball(eye, 0.05 + s * 0.095, -0.665, 0.055, 0.045, 0, 0.01);
        p.disc(look.ink, 0.07 + s * 0.095, -0.665, 0.018, 0.038);
        for (const k of [-1, 1]) p.line(withAlpha(look.pale, 0.8), 0.009, [0.05 + s * 0.1, -0.585], [0.05 + s * 0.34, -0.585 + k * 0.03]);
      }
      p.disc(near(look, 355, 0.68), 0.05, -0.605, 0.022, 0.016);
      p.curve(look.pale, 0.012, [[-0.02, -0.565], [0.02, -0.545], [0.05, -0.575], [0.08, -0.545], [0.13, -0.57]]);
      // The plan: a paw, an arrow and a heap
      p.at(-0.34, -0.42, 1, (q) => {
        q.poly(light(look, near(look, 205, 0.62), 0.45), [[-0.26, -0.2], [0.24, -0.26], [0.27, 0.14], [-0.22, 0.2]]);
        const draw = deep(look, near(look, 205, 0.4), 0.35);
        for (const [a, b] of [[-0.02, 0.04], [0.09, 0.03], [0.2, 0.02], [0.03, -0.06], [0.14, -0.07], [0.08, -0.16]]) q.stroke(draw, 0.014, (c) => {
          for (const [dx, dy] of [[-0.03, -0.04], [0.03, -0.04], [0.045, 0.045], [-0.045, 0.045]]) c.lineTo(a + dx, b + dy);
          c.closePath();
        });
        q.line(near(look, 5, 0.5), 0.022, [-0.17, 0.02], [-0.08, 0.02]);
        q.line(near(look, 5, 0.5), 0.022, [-0.12, -0.02], [-0.08, 0.02], [-0.12, 0.06]);
      }, 0.05);
      p.limb(fur, [[-0.1, -0.38], [-0.24, -0.26], [-0.16, -0.28]], [0.055, 0.045, 0.04]);
      p.ball(metal, 0.02, -0.46, 0.03);
    }, 0, false, 0.02);
    if (site.here(2)) site.person(3, 0.98 + cup * 0.3, 0.05, { ...KNEEL, face: -0.8, hip: [0.06, -0.24], neck: [-0.02, -0.55], hands: [[-0.26, -0.22], [-0.22, -0.16]], arms: [1, 1], feet: [[-0.1, 0], [0.3, 0]], legs: [1, -1], mood: 'calm' }, { child: true });
  },
  (site) => {
    // The professor and the arch
    const { pen, look, cup, wood, person, daring } = site;
    const r = 0.5 + daring * 0.1;
    const count = Math.round((Math.PI * r) / (cup * 0.93));
    soft(pen, 0, 0.01, r + cup * 0.8, 0.05);
    for (const s of [-1, 1]) for (const k of [0, 1]) cupAt(site, k, s * r, -k * cup * 0.985);
    const lift = cup * 1.97;
    // Boards carry the arch until the last cup is in
    pen.stroke(deep(look, wood, 0.4), 0.05, (c) => c.arc(0, -lift, r - cup * 0.62, Math.PI, TAU));
    pen.stroke(wood, 0.03, (c) => c.arc(0, -lift, r - cup * 0.62, Math.PI, TAU));
    for (const a of [-2.4, -1.57, -0.74]) pen.line(wood, 0.026, [0, -lift + 0.02], polar(r - cup * 0.64, a, 0, -lift));
    pen.line(wood, 0.03, [0, 0], [0, -lift]);
    for (let i = 0; i < count; i++) {
      const a = Math.PI + ((i + 0.5) / count) * Math.PI;
      const top = i === Math.floor(count / 2);
      const [x, y] = polar(r + (top ? cup * 0.5 : 0), a, 0, -lift);
      cupAt(site, i, ...polar(-cup * 0.5, a, x, y), { turn: a + Math.PI / 2, size: 0.98 });
    }
    const hx = -r - 0.42;
    person(0, hx, 0.06, { ...STAND, hands: [[-0.22, -0.62], [0.2, -0.92]], face: 0.8, arms: [1, -1], mood: 'open' }, { style: 6, beard: 2, specs: true, hair: lerpColor(look.ink, look.pale, 0.8), child: false, cut: 'trousers' }, {
      held: [
        (p) => {
          p.poly(look.pale, [[-0.2, -0.13], [0.02, -0.17], [0.06, 0.12], [-0.16, 0.16]]);
          p.arc(near(look, 210, 0.4), 0.014, -0.07, 0.04, 0.07, Math.PI, TAU);
          p.line(near(look, 210, 0.4), 0.012, [-0.15, 0.05], [0.01, 0.03]);
        },
        (p) => p.limb(site.metal, [[0, 0], [0.12, -0.16]], [0.01, 0.006]),
      ],
    });
    if (site.here(3)) person(4, r + 0.4, 0.05, { ...REACH_UP, face: -0.8, hands: [[-0.2, -0.98], [-0.14, -0.9]], arms: [-1, -1], mood: 'smile' });
  },
  (site) => {
    // A team that does not breathe
    const { cup, levels, person, here } = site;
    softBase(site, 0.02, 4);
    let y = 0;
    const rows = Math.max(3, levels - 1);
    for (let level = 0; level < rows; level++) {
      const n = level < 2 ? 4 : level < 4 ? 3 : 2;
      for (let i = 0; i < n; i++) cupAt(site, level, 0.02 + (i - (n - 1) / 2) * cup * 1.02 + Math.sin(level * 2.1) * 0.014, y);
      y -= cup * 0.985;
      board(site, 0.02 + Math.sin(level * 1.7) * 0.018, y - 0.004, n * cup * 1.05);
      y -= 0.03;
    }
    cupAt(site, 2, 0.02, y + 0.01);
    person(0, -0.68, 0.05, { ...STAND, hands: [[-0.07, -0.82], [0.07, -0.81]], arms: [1, -1], face: 0.5, mood: 'puff' });
    person(1, 0.74, 0.04, { ...STAND, hands: [[-0.32, -0.7], [-0.26, -0.56]], arms: [-1, -1], face: -0.8, hip: [0.03, -0.45], legs: [1, 1], mood: 'puff' });
    if (here(2)) person(2, -1.02, 0.09, { ...STAND, hands: [[-0.1, -0.5], [0.05, -0.8]], arms: [1, -1], face: 0.9, mood: 'puff' }, { child: true }, {}, 0.78);
    if (here(4)) person(3, 1.06, 0.1, { ...STAND, hands: [[-0.07, -0.8], [0.07, -0.82]], arms: [1, -1], face: -0.4, mood: 'closed' });
  },
  (site) => {
    // One cup is let to a spider
    const { pen, look, cup, levels, here, person, prints, tones, metal } = site;
    pyramid(site, 0.42, Math.max(3, levels - 2));
    const big = cup * 3;
    soft(pen, -0.42, 0.02, big * 0.5, 0.05);
    const home = { ...prints[1], kind: 1 };
    pen.at(-0.42, 0.02, big, (p) => {
      drawCup(p, home);
      const glass = near(look, 48, 0.84);
      for (const x of [-0.21, 0.13]) {
        p.box(look.pale, x - 0.075, -0.74, 0.15, 0.2, 0.02);
        p.box(glass, x - 0.055, -0.72, 0.11, 0.16, 0.01, 0.01);
        for (const s of [-1, 1]) p.facet(tones[2 % tones.length], [x + s * 0.055, -0.72], [x + s * 0.055, -0.6], [x, -0.72]);
      }
      p.form(deep(look, tones[0], 0.2), (c) => {
        c.moveTo(-0.11, 0.05);
        c.lineTo(-0.11, -0.2);
        c.arc(-0.01, -0.2, 0.1, Math.PI, TAU);
        c.lineTo(0.09, 0.05);
        c.closePath();
      });
      p.ball(metal, 0.055, -0.1, 0.014);
      p.box(metal, 0.19, -0.18, 0.1, 0.06, 0.01);
      // Bell pull and a small chimney
      p.box(prints[2 % prints.length].mark, 0.05, -1.2, 0.09, 0.2, 0.01);
    }, 0, false, 0.02);
    const [sx, sy] = [-0.42 - big * 0.6, -big * 0.62];
    pen.line(withAlpha(distinct(look.bg, [look.pale, look.ink], 60), 0.9), 0.009, [-0.42 - big * 0.26, -big * 1.0], [sx, sy - 0.1]);
    pen.at(sx, sy, 0.12, (p) => {
      const body = lerpColor(look.ink, tones[1 % tones.length], look.night ? 0.6 : 0.3);
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) p.curve(deep(look, body, 0.5), 0.09, [[s * 0.4, -0.2 + i * 0.2], [s * (0.95 + (i % 3) * 0.12), -0.5 + i * 0.34], [s * (1.05 + (i % 2) * 0.2), 0.05 + i * 0.36]]);
      p.ball(body, 0, 0, 0.62, 0.56);
      for (const s of [-1, 1]) {
        p.disc(look.pale, s * 0.2, -0.08, 0.13, 0.16);
        p.disc(look.ink, s * 0.18, -0.06, 0.06, 0.08);
      }
      p.arc(look.pale, 0.07, 0, 0.1, 0.17, 0.3, 2.8);
      p.poly(tones[0], [[-0.4, -0.5], [0.4, -0.5], [0.26, -0.98], [-0.26, -0.98]]);
      p.box(tones[0], -0.56, -0.58, 1.12, 0.13, 0.05);
    }, 0, false, 0.07);
    if (here(1)) person(1, 1.02, 0.06, { ...KNEEL, face: -0.8, hip: [0.06, -0.24], neck: [-0.03, -0.55], hands: [[-0.24, -0.36], [-0.2, -0.24]], arms: [1, 1], feet: [[-0.1, 0], [0.3, 0]], legs: [1, -1] }, { child: true });
    if (here(3)) person(5, -0.02, 0.12, { ...KNEEL, face: -0.8, hip: [0.06, -0.2], neck: [-0.04, -0.5], hands: [[-0.3, -0.3], [-0.2, -0.16]], arms: [1, 1], feet: [[-0.1, 0], [0.28, 0]], legs: [1, -1], mood: 'open' }, { child: true }, { held: [(p) => p.poly(p.look.pale, [[-0.12, -0.07], [0.04, -0.07], [0.04, 0.03], [-0.12, 0.03]]), null] }, 0.8);
  },
  (site) => {
    // Everything falls
    const { cup, levels, person, here, daring, pen, look } = site;
    const left = -0.3;
    softBase(site, left, levels - 1);
    for (let level = 0; level < Math.max(2, levels - 2); level++) for (let i = 0; i < levels - 1 - level * 2; i++) {
      const lean = level * 0.05 + i * 0.012;
      cupAt(site, arranged(site.order, level, i), left + (i - (levels - 2) / 2) * STEP * cup + level * cup * 0.36, -level * cup * 0.97, { turn: lean * (level ? 1.6 : 0.4) });
    }
    const tall = -Math.max(2, levels - 2) * cup;
    const many = 3 + Math.round(daring * 2);
    flight(site, [left, tall], [1.28, 0.0], 0.42, many, 0, 0.06);
    flight(site, [left + 0.1, tall * 0.8], [0.86, 0.1], 0.18, many - 1, 1, 0.2);
    flight(site, [left - 0.05, tall], [-1.08, 0.02], 0.3, many - 1, 2, 0.16);
    person(0, 0.52, 0.12, { hip: [-0.02, -0.45], neck: [0.07, -0.75], hands: [[-0.2, -1.0], [0.26, -1.02]], feet: [[-0.26, -0.06], [0.2, 0]], face: 0.7, arms: [1, -1], legs: [-1, -1], mood: 'wow' }, { child: true });
    if (here(2)) person(1, -0.98, 0.12, { ...STAND, hands: [[-0.13, -0.92], [0.13, -0.92]], arms: [1, -1], mood: 'wow' });
    if (here(4)) {
      // The ball did it
      pen.ball(site.tones[0], 0.98, 0.09, 0.1);
      pen.stroke(look.pale, 0.03, (c) => c.ellipse(0.98, 0.09, 0.04, 0.1, 0.3, 0, TAU));
    }
  },
  (site) => {
    // A round tower with somebody in it
    const { pen, look, cup, levels, person, order } = site;
    const r = 0.44;
    const n = Math.round((TAU * r) / (cup * 0.98));
    soft(pen, 0, 0.02, r + cup * 0.6, r * 0.42);
    const rows = Math.max(3, levels - 2);
    const ring = (level: number, behind: boolean) => {
      const spots = Array.from({ length: n }, (_, i) => ({ i, a: ((i + (level % 2) * 0.5) / n) * TAU })).filter(({ a }) => Math.sin(a) < 0.06 === behind);
      spots.sort((p, q) => Math.sin(p.a) - Math.sin(q.a));
      for (const { i, a } of spots) cupAt(site, arranged(order, level, i), Math.cos(a) * r, Math.sin(a) * r * 0.3 - level * cup * 0.985);
    };
    for (let level = 0; level < rows; level++) ring(level, true);
    const lift = Math.max(0, (rows * cup - 0.5) * 0.9);
    pen.box(deep(look, site.wood, 0.2), -0.1, -lift, 0.2, lift, 0);
    person(0, 0, -lift, { ...STAND, hands: [[-0.26, -0.98], [0.28, -0.84]], arms: [1, -1], mood: 'laugh' }, { child: true, hat: 'none' }, {
      head: (p) => p.poly(near(look, 46, 0.76), [[-0.6, -0.72], [-0.7, -1.4], [-0.3, -1.04], [0, -1.5], [0.3, -1.04], [0.7, -1.4], [0.6, -0.72]], 0.09),
      held: [null, (p) => {
        p.line(site.wood, 0.016, [0, 0.04], [0.02, -0.34]);
        p.poly(site.tones[0], [[0.02, -0.34], [0.2, -0.3], [0.03, -0.2]], 0.012);
      }],
    }, 0.86);
    for (let level = 0; level < rows; level++) ring(level, false);
    if (site.here(2)) person(1, -0.92, 0.1, { ...CARRY, mood: 'smile' }, {}, { held: [null, (p) => sleeve({ ...site, pen: p }, [0.02, -0.02], 0, 3, 0)] });
    if (site.here(4)) person(4, 0.94, 0.08, { ...STAND, hands: [[-0.16, -0.94], [0.13, -0.5]], arms: [1, -1], face: -0.7, mood: 'laugh' });
  },
  (site) => {
    // Cups in cups: a very long stack that bends
    const { pen, look, cup, daring, person, here, levels } = site;
    soft(pen, -0.2, 0.01, 0.2, 0.04);
    const count = Math.round((1.25 + daring * 0.45) / (cup * 0.3));
    const bend = 0.95 / count;
    sleeve(site, [-0.2, 0], -0.12, count, 0, bend);
    pyramid(site, 0.86, Math.max(3, levels - 3), { base: 0.06 });
    person(0, -0.58, 0.06, { ...STAND, hands: [[0.2, -0.94], [0.26, -0.62]], arms: [1, -1], face: 0.8, nod: -0.2, hip: [-0.05, -0.46], legs: [-1, -1], mood: 'calm' }, { hair: lerpColor(look.ink, look.pale, 0.8), specs: true });
    if (here(1)) person(1, 0.2, 0.08, { ...STAND, hands: [[-0.2, -0.86], [0.24, -1.04]], arms: [1, -1], face: 0.6, nod: -0.25, mood: 'wow' }, { child: true });
    if (here(3)) person(2, -1.0, 0.08, { ...KNEEL, mood: 'laugh' }, { child: true }, {}, 0.8);
  },
  (site) => {
    // Somebody on wheels brings more, and a baby makes music
    const { pen, look, cup, person, metal, tones, levels, here } = site;
    pyramid(site, 0.5, levels - 1);
    soft(pen, -0.55, 0.08, 0.34, 0.05);
    person(0, -0.6, 0.02, { hip: [-0.02, -0.34], neck: [-0.05, -0.66], hands: [[0.2, -0.42], [0.16, -0.36]], feet: [[0.26, -0.06], [0.3, -0.03]], face: 0.8, arms: [-1, -1], legs: [-1, -1], mood: 'smile' }, { cut: 'trousers' }, {
      back: (p) => p.box(tones[1 % tones.length], -0.15, 0.02, 0.07, 0.3, 0.03),
      lap: () => sleeve(site, [-0.6 + 0.24 * 0.9, 0.02 - 0.36 * 0.9], 0.06, Math.round(0.42 / (cup * 0.3)), 1, 0.01),
    });
    for (const [x, y, r] of [[-0.62, -0.13, 0.2], [-0.3, 0.02, 0.055]]) {
      pen.stroke(look.ink, 0.045, (c) => c.arc(x, y, r, 0, TAU));
      pen.stroke(metal, 0.02, (c) => c.arc(x, y, r * 0.86, 0, TAU));
      for (let i = 0; i < 6; i++) pen.line(metal, 0.009, [x, y], polar(r * 0.86, i * 1.047 + 0.3, x, y));
      pen.ball(metal, x, y, 0.024);
    }
    if (here(2)) {
      for (const [i, x] of [-0.12, 0.06, 0.24].entries()) cupAt(site, i, x, 0.2, { size: 0.85 });
      person(1, -0.02, 0.3, { hip: [0, -0.12], neck: [0, -0.4], hands: [[-0.2, -0.36], [0.2, -0.44]], feet: [[-0.2, -0.02], [0.2, -0.02]], arms: [1, -1], legs: [1, -1], mood: 'laugh' }, { child: true, style: 0, beard: 0, specs: false, cut: 'shorts' }, { held: [(p) => p.limb(site.wood, [[0, 0], [0.05, 0.14]], [0.01, 0.014]), (p) => p.limb(site.wood, [[0, 0], [-0.03, 0.15]], [0.01, 0.014])] }, 0.62);
    }
    if (here(3)) person(3, 1.12, 0.05, { ...REACH_UP, face: -0.8, hands: [[-0.24, -0.98], [0.12, -0.5]], arms: [-1, -1] });
  },
  (site) => {
    // On the shoulders of the other
    const { cup, person, levels, here, look, tones } = site;
    const [x, y] = pyramid(site, 0.12, levels + 1, { missing: 1 });
    cupAt(site, 0, x, y);
    const hx = -0.62 - cup * 0.6;
    person(1, hx, -0.56, { hip: [0, -0.16], neck: [0.03, -0.48], hands: [[-0.26, -0.5], [0.32, -0.6]], feet: [[-0.02, 0], [0.02, 0]], arms: [1, -1], face: 0.8, mood: 'laugh' }, { child: true, cut: 'trousers' }, { held: [null, (p) => cupAt({ ...site, pen: p }, 1, 0.08, 0.05)] }, 0.8);
    // The legs hang down over the chest, held at the ankles
    const legs = (p: Pen) => {
      for (const s of [-1, 1]) {
        p.limb(tones[1 % tones.length], [[s * 0.1, -0.06], [s * 0.125, 0.05], [s * 0.095, 0.2]], [0.05, 0.05, 0.038]);
        p.limb(look.pale, [[s * 0.085, 0.23], [s * 0.115, 0.245]], [0.04, 0.036]);
      }
    };
    person(0, hx, 0.05, { ...STAND, hands: [[-0.125, -0.63], [0.125, -0.63]], arms: [1, -1], face: 0.4, mood: 'puff' }, {}, { chest: legs });
    if (here(3)) person(3, 1.02, 0.07, { ...KNEEL, face: -0.8, hip: [0.06, -0.24], neck: [-0.03, -0.55], hands: [[-0.28, -0.3], [-0.26, -0.2]], arms: [1, 1], feet: [[-0.1, 0], [0.3, 0]], legs: [1, -1] });
  },
];
function softBase({ pen, cup }: Site, x: number, wide: number) {
  soft(pen, x, 0.012, wide * STEP * cup * 0.58, cup * 0.2);
}
const RUGS: readonly Place[] = [[1.1, 0.24], [0.98, 0.21], [1.14, 0.26]];

// scheme-mode: semantic — bg for the floor, foregrounds for prints and clothes
export const paperCupPyramids: PatternGenerator = {
  name: 'paper-cup-pyramids',
  displayName: 'Paper Cup Pyramids',
  description:
    'Printed paper cups pile up everywhere: a girl sets the last one with her tongue out, a cat has a plan, a professor builds an arch, a team holds its breath, a spider rents a cup, and somewhere everything is falling.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cupSize = getParam(options, paramDefs, 'cupSize');
    const stacking = getParam(options, paramDefs, 'stacking');
    const builders = getParam(options, paramDefs, 'builders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 80);
    const own = forkRand(rand);
    const order = shuffledOrder(own, SCENES.length);
    const [slideX, slideY, hueRoll] = rolls(own, 3);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.42, 1.08];
    const offX = (slideX - 0.5) * across;
    const offY = 0.5 + (slideY - 0.5) * 0.3;
    const reach = halfX + 0.1;

    const tones = single ? [0.5, 0.3, 0.72].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.62 : 0.54));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const wood = single ? toned(look, look.brights[0], 0.6) : near(look, 34, 0.62);
    const metal = lerpColor(ink, pale, 0.66);
    const floor = night ? toned(look, lerpColor(bg, at(0), 0.3), 0.16) : lerpColor(bg, at(Math.floor(hueRoll * 7)), single ? 0.12 : 0.2);

    pen.flat(floor, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY + 1.7) / down); row++) {
      const ground = offY + row * down;
      const shift = offX + (wrapIndex(row, 2) ? across * 0.5 : 0);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Boards of the floor, and a rug below each group
      for (let i = Math.floor((-halfX - shift) / 0.7) - 1; shift + i * 0.7 < halfX + 0.7; i++) for (const k of [0, 1]) pen.line(lerpColor(floor, night ? pale : ink, 0.13), 0.011, [shift + (i + k * 0.4) * 0.7, ground - 0.42 + k * 0.6], [shift + (i + k * 0.4) * 0.7 + 0.48, ground - 0.42 + k * 0.6]);
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const rug = lerpColor(floor, at(col + row * 2 + 1), single ? 0.22 : 0.4);
        const [rx, ry] = RUGS[wrapIndex(col + row, RUGS.length)];
        pen.ball(rug, x, ground + 0.05, rx, ry, 0, 0.012);
        pen.stroke(lerpColor(rug, night ? pale : light(look, bg, 0.8), 0.55), 0.028, (c) => c.ellipse(x, ground + 0.05, rx * 0.93, ry * 0.88, 0, 0, TAU));
      }
      // Small heaps between the groups
      for (let col = from; col <= to; col++) {
        const [dx, kindRoll, tint, there] = rolls(cellAt(row, col, 1), 4);
        const x = shift + (col + 0.5) * across + (dx - 0.5) * 0.3;
        const small = 0.17 * cupSize;
        const prints = [0, 1].map((k): Print => {
          const main = at(col + row + k + Math.floor(tint * 5));
          return { paper: k ? main : pale, mark: k ? distinct(main, [pale, ink], 90) : distinct(pale, [main, ink], 70), second: k ? distinct(main, [ink, pale], 90) : distinct(pale, [at(col + row + 3), ink], 70), kind: Math.floor(kindRoll * 11 + k * 5) % 11 };
        });
        const rows2 = there < 0.45 ? 3 : there < 0.8 ? 4 : 1;
        const y = ground - 0.32;
        soft(pen, x, y + 0.012, rows2 * small * 0.52, small * 0.18);
        for (let level = 0; level < rows2; level++) for (let i = 0; i < rows2 - level; i++) pen.at(x + (i - (rows2 - level - 1) / 2) * STEP * small, y - level * small * 0.985, small, (p) => drawCup(p, prints[(level + (tint < 0.5 ? i : 0)) % 2]), 0, false, 0.045);
        if (rows2 === 1 || tint > 0.6) {
          soft(pen, x + rows2 * small * 0.5 + 0.2, y + 0.07, small * 0.6, small * 0.14);
          pen.at(x + rows2 * small * 0.5 + 0.12, y - 0.005, small, (p) => drawCup(p, prints[1], true), 1.68, false, 0.045);
        }
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [orderRoll, side, kindRoll, printRoll] = rolls(cellAt(row, col), 4);
        const serial = wrapIndex(col + row * 3, SCENES.length);
        const cup = 0.215 * cupSize;
        const prints = [0, 1, 2].map((k): Print => {
          const main = at(col + row * 2 + k + Math.floor(printRoll * 4));
          const pale1 = lerpColor(pale, main, 0.06);
          const inverse = k === 1;
          const other = at(col + row * 2 + k + 2 + Math.floor(printRoll * 4));
          return {
            paper: inverse ? main : pale1,
            mark: inverse ? distinct(main, [pale1, ink], 90) : distinct(pale1, [main, ink], 70),
            second: inverse ? distinct(main, [light(look, other, 0.3), pale1, ink], 90) : distinct(pale1, [other, main, ink], 70),
            kind: Math.floor(kindRoll * 11 + k * 4 + (k === 2 ? 3 : 0)) % 11,
          };
        });
        const mirror = side < 0.5;
        pen.at(x, ground, 1, (spot) => {
          const site: Site = {
            pen: spot,
            look,
            cup,
            levels: 4 + Math.round(stacking * 3),
            daring: stacking,
            prints,
            tones: [at(col + row), at(col + row + 1), at(col + row + 2)],
            wood,
            metal,
            order: orderRoll,
            here: (k) => cellAt(row, col, k, 5)() < builders,
            person: (k, px, py, pose, change = {}, extra = {}, size = 0.92) => {
              const wear: Wear = { ...wearOf(look, crowdAt(row, col, k), floor, tones), ...change };
              const kid = wear.child ? 0.82 : 1;
              if (py > -0.3) soft(spot, px + 0.01, py + 0.008, 0.15, 0.028);
              spot.at(px, py, 0.8 * size * kid, (p) => drawPerson(p, wear, pose, extra), 0, false, 0.017);
            },
          };
          SCENES[order[serial]](site);
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
