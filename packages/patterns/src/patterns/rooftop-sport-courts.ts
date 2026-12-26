import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roofSize', label: 'Roof Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'games', label: 'Games and Players', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'city', label: 'City (tidy to cluttered)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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
  /** A cord with a dark rim */
  cord(color: string, width: number, trace: (ctx: Ctx) => void, rim = this.rim) {
    this.stroke(deep(this.look, color, 0.72), Math.max(width, 0.7 / this.pixel) + Math.max(rim, 1.2 / this.pixel), trace);
    this.stroke(color, width, trace);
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

// ── The city from above, at a slant ─────────

const TURN = 0.3;
const [COS, SIN] = [Math.cos(TURN), Math.sin(TURN)];
/** How much the ground is pressed together by the slant */
const PRESS = 0.64;
/** From the plan of the city to the picture */
const project = (u: number, v: number): Dot => [u * COS - v * SIN, (u * SIN + v * COS) * PRESS];

/** A roof reaches this far from its middle */
const [WIDE, LONG] = [0.56, 0.48];

interface Roof {
  /** Stands on the middle of the roof and is not slanted */
  pen: Pen;
  look: Look;
  /** Field, lines, a second and a third colour */
  field: string;
  line: string;
  other: string;
  tones: readonly string[];
  metal: string;
  wood: string;
  /** Draws flat on the roof */
  flat: (draw: (pen: Pen) => void) => void;
  /** Something that stands up. Things are drawn from the back to the front. */
  stand: (u: number, v: number, draw: (pen: Pen) => void, shade?: number) => void;
  person: (k: number, u: number, v: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, lift?: number) => void;
  /** A ball in the air, with its shadow on the roof */
  ball: (u: number, v: number, lift: number, color: string, size?: number) => void;
  /** Whether player `k` came */
  here: (k: number) => boolean;
}

/** Lines of a court: rectangles, straight lines and arcs in the plan of the roof */
const LINE = 0.016;
const frame = (pen: Pen, color: string, x: number, y: number, w: number, h: number) => pen.stroke(color, LINE, (c) => c.rect(x, y, w, h));
const ground = ({ flat, field, other }: Roof, inset = 0.06) => flat((p) => {
  p.flat(other, -WIDE, -LONG, WIDE * 2, LONG * 2);
  p.flat(field, -WIDE + inset, -LONG + inset, (WIDE - inset) * 2, (LONG - inset) * 2, 0.02);
});

const chimney = ({ stand, tones, look }: Roof, u: number, v: number, h = 0.26, tone = 1) => stand(u, v, (p) => {
  const brick = deep(look, tones[tone % tones.length], 0.18);
  p.poly(deep(look, brick, 0.3), [[0.05, 0.02], [0.095, -0.01], [0.095, -h - 0.03], [0.05, -h]]);
  p.box(brick, -0.06, -h, 0.11, h + 0.02);
  for (let y = -h + 0.045; y < 0; y += 0.045) p.line(deep(look, brick, 0.35), 0.006, [-0.06, y], [0.05, y]);
  p.poly(light(look, brick, 0.4), [[-0.075, -h], [0.06, -h], [0.11, -h - 0.035], [-0.025, -h - 0.035]]);
  p.disc(look.ink, 0.02, -h - 0.018, 0.04, 0.012);
}, h);

const bush = ({ stand, look }: Roof, u: number, v: number, k = 0) => stand(u, v, (p) => {
  const green = near(look, 135, 0.46);
  p.poly(near(look, 18, 0.5), [[-0.06, -0.07], [0.06, -0.07], [0.045, 0.02], [-0.045, 0.02]]);
  if (k) for (const [x, y] of [[-0.06, -0.17], [0.06, -0.18], [0, -0.23], [-0.02, -0.13]]) p.blob(green, [[0, -0.07], [x - 0.02, y + 0.03], [x, y - 0.03], [x + 0.03, y + 0.03]], 0.008);
  else for (const [x, y, r] of [[-0.05, -0.11, 0.05], [0.05, -0.11, 0.05], [0, -0.155, 0.06]]) p.ball(green, x, y, r);
}, 0.16);

/** A net between two poles */
const net = ({ stand, look, metal }: Roof, u: number, from: number, to: number, h: number, mesh: string) => {
  const [ax, ay] = project(0, from);
  const [bx, by] = project(0, to);
  stand(u, (from + to) / 2, (p) => {
    const [mx, my] = [(ax + bx) / 2, (ay + by) / 2];
    p.at(-mx, -my, 1, (q) => {
      q.form(withAlpha(mesh, 0.35), (c) => {
        c.moveTo(ax, ay - h);
        c.lineTo(bx, by - h);
        c.lineTo(bx, by - h * 0.35);
        c.lineTo(ax, ay - h * 0.35);
        c.closePath();
      }, 0);
      for (let i = 0; i <= 9; i++) {
        const [x, y] = between([ax, ay], [bx, by], i / 9);
        q.line(withAlpha(mesh, 0.9), 0.006, [x, y - h], [x, y - h * 0.35]);
      }
      for (const k of [0.35, 0.56, 0.78]) q.line(withAlpha(mesh, 0.9), 0.006, [ax, ay - h * k], [bx, by - h * k]);
      q.line(look.pale, 0.02, [ax, ay - h], [bx, by - h]);
      for (const [x, y] of [[ax, ay], [bx, by]]) q.cord(metal, 0.018, (c) => {
        c.moveTo(x, y);
        c.lineTo(x, y - h - 0.02);
      }, 0.01);
    });
  });
};

const racket = (color: string, mesh: string, turn: number) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.line(p.look.ink, 0.034, [0, 0], [0, -0.13]);
  p.ball(withAlpha(mesh, 0.75), 0, -0.24, 0.088, 0.115, 0, 0);
  p.stroke(color, 0.034, (c) => c.ellipse(0, -0.24, 0.088, 0.115, 0, 0, TAU));
}, turn);

// ── What the players do ─────────

const JUMP: Pose = { hip: [0, -0.56], neck: [0.05, -0.88], hands: [[-0.2, -0.72], [0.24, -1.16]], feet: [[-0.2, -0.24], [0.1, -0.14]], face: 0.7, arms: [1, 1], legs: [-1, -1], mood: 'laugh' };
const READY: Pose = { hip: [0, -0.42], neck: [0.05, -0.73], hands: [[0.2, -0.56], [0.28, -0.6]], feet: [[-0.16, 0], [0.15, 0]], face: 0.8, arms: [-1, -1], legs: [-1, -1] };
const HIT: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.24, -0.58], [0.25, -0.98]], feet: [[-0.17, 0], [0.17, 0]], face: 0.7, arms: [1, -1], legs: [-1, -1], mood: 'open' };
const DASH: Pose = { hip: [0, -0.46], neck: [0.1, -0.76], hands: [[-0.18, -0.58], [0.3, -0.66]], feet: [[-0.3, -0.14], [0.24, 0]], face: 0.9, arms: [1, -1], legs: [-1, -1], mood: 'laugh' };
const CHEER: Pose = { ...STAND, hands: [[-0.22, -1.02], [0.22, -1.0]], arms: [1, -1], mood: 'laugh' };
const LOOK: Pose = { ...STAND, hands: [[-0.13, -0.5], [0.12, -0.52]], face: 0.4 };
const turnRound = (pose: Pose): Pose => ({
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

type Game = (roof: Roof) => void;

const GAMES: readonly Game[] = [
  (roof) => {
    // Basketball between the chimneys
    const { flat, line, stand, person, ball, here, tones, look, metal } = roof;
    ground(roof);
    flat((p) => {
      frame(p, line, -0.48, -0.4, 0.96, 0.8);
      p.flat(withAlpha(line, 0.28), -0.48, -0.13, 0.32, 0.26);
      frame(p, line, -0.48, -0.13, 0.32, 0.26);
      p.arc(line, LINE, -0.16, 0, 0.13, -Math.PI / 2, Math.PI / 2);
      p.arc(line, LINE, -0.42, 0, 0.44, -1.1, 1.1);
      p.line(line, LINE, [0.32, -0.4], [0.32, 0.4]);
    });
    chimney(roof, 0.46, -0.36, 0.3);
    stand(-0.5, 0, (p) => {
      p.cord(metal, 0.03, (c) => {
        c.moveTo(0, 0);
        c.lineTo(0, -0.42);
      }, 0.012);
      p.poly(look.pale, [[-0.04, -0.68], [0.05, -0.58], [0.05, -0.38], [-0.04, -0.47]]);
      p.stroke(near(look, 12, 0.52), 0.024, (c) => c.ellipse(0.11, -0.44, 0.062, 0.028, 0.2, 0, TAU));
      for (const [a, b] of [[0.055, 0.08], [0.1, 0.11], [0.165, 0.14]]) p.line(look.pale, 0.008, [a, -0.43], [b, -0.33]);
    }, 0.5);
    person(0, -0.14, 0.05, turnRound(JUMP), {}, {}, 0.03);
    ball(-0.28, 0.02, 0.62, near(look, 20, 0.58), 0.045);
    person(1, 0.1, -0.2, turnRound(READY));
    if (here(2)) person(2, 0.16, 0.26, turnRound(DASH), { top: tones[1 % tones.length] });
    if (here(3)) person(3, 0.42, 0.14, CHEER, { child: true });
  },
  (roof) => {
    // A game with dancers as pieces
    const { flat, person, here, look, tones, stand, wood } = roof;
    const [dark, pale] = [deep(look, roof.field, 0.45), light(look, roof.field, 0.72)];
    flat((p) => {
      p.flat(roof.other, -WIDE, -LONG, WIDE * 2, LONG * 2);
      for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) p.flat((i + j) % 2 ? dark : pale, -0.42 + i * 0.14, -0.42 + j * 0.14, 0.142, 0.142);
      frame(p, roof.line, -0.42, -0.42, 0.84, 0.84);
    });
    const crown = (p: Pen) => p.poly(near(look, 46, 0.78), [[-0.7, -0.62], [-0.86, -1.45], [-0.36, -1.0], [0, -1.6], [0.36, -1.0], [0.86, -1.45], [0.7, -0.62]], 0.09);
    const tower = (p: Pen) => p.poly(look.pale, [[-0.7, -0.6], [-0.7, -1.6], [-0.36, -1.6], [-0.36, -1.3], [-0.16, -1.3], [-0.16, -1.6], [0.16, -1.6], [0.16, -1.3], [0.36, -1.3], [0.36, -1.6], [0.7, -1.6], [0.7, -0.6]], 0.09);
    const horse = (p: Pen) => {
      p.blob(tones[1 % tones.length], [[-0.8, -0.5], [-0.72, -1.5], [-0.1, -1.95], [0.4, -1.6], [1.15, -1.1], [0.95, -0.75], [0.3, -0.95], [0.6, -0.5]], 0.09);
      p.disc(look.ink, 0.3, -1.4, 0.1);
    };
    const swan: Pose = { hip: [0, -0.48], neck: [0.05, -0.79], hands: [[-0.26, -0.98], [0.3, -0.98]], feet: [[-0.42, -0.36], [0.02, 0]], face: 0.7, arms: [1, -1], legs: [0, 0], mood: 'closed' };
    const plie: Pose = { ...STAND, hip: [0, -0.4], neck: [0, -0.72], hands: [[-0.1, -1.0], [0.1, -1.0]], feet: [[-0.13, 0], [0.13, 0]], arms: [1, -1], legs: [1, -1], mood: 'calm' };
    const [white, black] = [{ top: look.pale, low: look.pale, trim: tones[0], cut: 'dress', cloth: 3 }, { top: deep(look, tones[0], 0.5), low: deep(look, tones[0], 0.5), trim: look.pale, cut: 'dress', cloth: 2 }] as const;
    person(0, -0.21, -0.07, swan, { ...white, hat: 'none' }, { head: crown });
    person(1, 0.1, 0.17, turnRound(swan), { ...black, hat: 'none' }, { head: crown });
    if (here(2)) person(2, 0.2, -0.36, plie, { ...black, cut: 'trousers' }, { head: tower });
    if (here(3)) person(3, -0.35, 0.21, plie, { ...white, cut: 'trousers' }, { head: horse });
    // The two who play sit high up
    const seat: Pose = { hip: [0, -0.2], neck: [0.03, -0.52], hands: [[0.14, -0.24], [0.26, -0.5]], feet: [[0.18, 0.06], [0.22, 0.08]], face: 0.8, arms: [1, 1], legs: [-1, -1], mood: 'calm' };
    for (const [k, u] of [[4, -0.5], [5, 0.5]] as const) if (here(k)) {
      stand(u, 0.02 * k - 0.1, (p) => {
        for (const x of [-0.06, 0.06]) p.cord(wood, 0.014, (c) => {
          c.moveTo(x * 1.4, 0.01);
          c.lineTo(x, -0.26);
        }, 0.01);
        p.line(wood, 0.014, [-0.08, -0.1], [0.08, -0.1]);
        p.box(wood, -0.08, -0.28, 0.16, 0.03);
      }, 0.3);
      person(k, u, 0.02 * k - 0.095, u < 0 ? seat : turnRound(seat), {}, {}, 0.24);
    }
  },
  (roof) => {
    // The gull keeps the goal
    const { flat, line, stand, person, ball, here, look, metal } = roof;
    ground(roof);
    flat((p) => {
      for (let i = 0; i < 5; i += 2) p.flat(withAlpha(line, 0.16), -0.5 + i * 0.2, -0.42, 0.2, 0.84);
      frame(p, line, -0.48, -0.4, 0.96, 0.8);
      frame(p, line, -0.48, -0.24, 0.24, 0.48);
      p.arc(line, LINE, 0.46, 0, 0.22, Math.PI / 2, Math.PI * 1.5);
      p.disc(line, -0.12, 0, 0.018);
    });
    const [a, b] = [project(0, -0.2), project(0, 0.2)];
    stand(-0.5, -0.05, (p) => {
      const h = 0.3;
      const net1 = withAlpha(look.pale, 0.7);
      for (let i = 0; i <= 6; i++) {
        const [x, y] = between(a, b, i / 6);
        p.line(net1, 0.006, [x, y - h], [x - 0.1, y - 0.03]);
        p.line(net1, 0.006, [a[0] - (i / 6) * 0.1, a[1] - h + (i / 6) * (h - 0.03)], [b[0] - (i / 6) * 0.1, b[1] - h + (i / 6) * (h - 0.03)]);
      }
      p.cord(metal, 0.022, (c) => {
        c.moveTo(...a);
        c.lineTo(a[0], a[1] - h);
        c.lineTo(b[0], b[1] - h);
        c.lineTo(...b);
      }, 0.012);
    });
    stand(-0.42, 0.02, (p) => {
      // Wings wide, feet ready
      const grey = lerpColor(look.ink, look.pale, 0.62);
      const orange = near(look, 34, 0.64);
      for (const s of [-1, 1]) {
        p.line(orange, 0.016, [s * 0.03, -0.06], [s * 0.04, 0]);
        p.line(orange, 0.02, [s * 0.04, 0], [s * 0.04 + 0.035, 0.005]);
        p.limb(grey, [[s * 0.05, -0.16], [s * 0.14, -0.22], [s * 0.22, -0.3]], [0.03, 0.036, 0.008]);
        p.disc(look.ink, s * 0.21, -0.29, 0.012);
      }
      p.ball(look.pale, 0, -0.13, 0.072, 0.085);
      p.ball(look.pale, 0.02, -0.25, 0.055);
      p.disc(look.ink, 0.038, -0.26, 0.01);
      p.poly(orange, [[0.06, -0.265], [0.13, -0.24], [0.062, -0.225]]);
      p.stroke(near(look, 5, 0.52), 0.018, (c) => {
        c.moveTo(-0.03, -0.285);
        c.quadraticCurveTo(0.02, -0.31, 0.07, -0.285);
      });
    }, 0.24);
    ball(-0.2, -0.02, 0.18, look.pale, 0.04);
    person(0, 0.02, 0.06, turnRound({ ...DASH, feet: [[-0.2, 0], [0.34, -0.22]] }));
    person(1, 0.28, -0.22, turnRound(DASH), { child: true });
    if (here(2)) person(2, 0.34, 0.24, CHEER);
    bush(roof, 0.5, -0.4);
  },
  (roof) => {
    // Round the water tank on skates
    const { flat, line, stand, person, here, look, wood, metal } = roof;
    const ice = light(look, near(look, 205, 0.7), 0.45);
    flat((p) => {
      p.flat(roof.field, -WIDE, -LONG, WIDE * 2, LONG * 2);
      p.ball(ice, 0, 0, 0.5, 0.43, 0, 0.02);
      for (const [r, from, to] of [[0.4, 0.4, 2.6], [0.36, 3.2, 5.4], [0.43, 4.4, 6.1], [0.33, 0.9, 1.9]]) p.stroke(line, 0.01, (c) => c.ellipse(0, 0, r * 1.12, r * 0.94, 0, from, to));
      p.stroke(deep(look, ice, 0.24), 0.012, (c) => c.ellipse(0.3, 0.24, 0.05, 0.03, 0.4, 0, 5));
    });
    stand(0, 0, (p) => {
      for (const [x, y] of [[-0.12, -0.03], [0.12, -0.02], [-0.07, 0.05], [0.1, 0.055]]) p.cord(metal, 0.02, (c) => {
        c.moveTo(x, y);
        c.lineTo(x * 0.92, -0.2);
      }, 0.01);
      const tank = (c: Ctx) => {
        c.moveTo(-0.17, -0.48);
        c.lineTo(-0.17, -0.2);
        c.ellipse(0, -0.2, 0.17, 0.055, 0, Math.PI, 0, true);
        c.lineTo(0.17, -0.48);
        c.closePath();
      };
      p.form(wood, tank);
      p.clip(tank, () => {
        for (let x = -0.14; x < 0.17; x += 0.047) p.line(deep(look, wood, 0.35), 0.007, [x, -0.5], [x, -0.1]);
        p.facet(withAlpha(look.ink, 0.2), [0.06, -0.5], [0.18, -0.5], [0.18, -0.1], [0.06, -0.1]);
        for (const y of [-0.4, -0.24]) p.stroke(metal, 0.016, (c) => c.ellipse(0, y, 0.17, 0.055, 0, 0, Math.PI));
      });
      p.form(roof.tones[1 % roof.tones.length], (c) => {
        c.moveTo(-0.2, -0.47);
        c.lineTo(0, -0.63);
        c.lineTo(0.2, -0.47);
        c.ellipse(0, -0.47, 0.2, 0.06, 0, 0, Math.PI);
      });
    }, 0.55);
    const glide: Pose = { hip: [-0.02, -0.44], neck: [0.1, -0.73], hands: [[-0.24, -0.76], [0.36, -0.7]], feet: [[-0.42, -0.28], [0.08, 0]], face: 0.8, arms: [1, -1], legs: [-1, -1], mood: 'laugh' };
    const blade = (p: Pen) => p.limb(near(look, 5, 0.52), [[-0.05, 0.06], [-0.2, 0.04], [-0.4, 0.1]], [0.03, 0.035, 0.025]);
    person(0, 0.08, 0.32, glide, { style: 6, beard: 2, hair: lerpColor(look.ink, look.pale, 0.8), cut: 'trousers', child: false }, { back: blade });
    if (here(1)) person(1, -0.36, 0.12, { ...DASH, mood: 'open' }, { child: true });
    if (here(2)) person(2, 0.36, -0.12, turnRound(glide), { cut: 'dress' });
    if (here(3)) person(3, -0.24, -0.3, { ...STAND, hands: [[-0.28, -0.66], [0.28, -0.64]], arms: [1, -1], hip: [0, -0.42], neck: [0.04, -0.73], legs: [1, -1], mood: 'wow' });
  },
  (roof) => {
    // Volleyball over the washing
    const { flat, line, stand, person, ball, here, look, tones, metal } = roof;
    ground(roof);
    flat((p) => {
      frame(p, line, -0.48, -0.38, 0.96, 0.76);
      for (const x of [-0.18, 0.18]) p.line(line, LINE, [x, -0.38], [x, 0.38]);
    });
    const [a, b] = [project(0, -0.42), project(0, 0.42)];
    stand(0, 0, (p) => {
      const h = 0.4;
      p.line(look.ink, 0.012, [a[0], a[1] - h], [b[0], b[1] - h]);
      const cloths = [tones[0], look.pale, tones[1 % tones.length], look.pale];
      for (let i = 0; i < 4; i++) {
        const [p0, p1] = [between(a, b, 0.04 + i * 0.24), between(a, b, 0.24 + i * 0.24)];
        const drop = 0.17 + (i % 2) * 0.05;
        p.form(cloths[i], (c) => {
          c.moveTo(p0[0], p0[1] - h);
          c.lineTo(p1[0], p1[1] - h);
          c.quadraticCurveTo(p1[0] + 0.02, p1[1] - h + drop * 0.6, p1[0] - 0.006, p1[1] - h + drop);
          c.quadraticCurveTo((p0[0] + p1[0]) / 2, p1[1] - h + drop - 0.03, p0[0] + 0.004, p0[1] - h + drop);
          c.closePath();
        }, 0.012);
        if (i % 2) p.line(tones[(i + 1) % tones.length], 0.014, [p0[0] + 0.01, p0[1] - h + drop - 0.045], [p1[0] - 0.01, p1[1] - h + drop - 0.045]);
      }
      for (const [x, y] of [a, b]) p.cord(metal, 0.02, (c) => {
        c.moveTo(x, y);
        c.lineTo(x, y - h - 0.03);
      }, 0.01);
    }, 0.3);
    ball(0.1, -0.08, 0.62, near(look, 48, 0.8), 0.045);
    person(0, 0.22, -0.06, turnRound(JUMP), {}, {}, 0.02);
    person(1, -0.24, 0.1, { ...CHEER, hip: [0, -0.43], neck: [0, -0.75], legs: [1, -1], face: 0.6, nod: -0.2 });
    if (here(2)) person(2, 0.4, 0.22, turnRound(READY));
    if (here(3)) person(3, -0.4, -0.22, READY, { child: true });
  },
  (roof) => {
    // Tennis: the ball has been on its way down for a while
    const { flat, line, stand, person, here, look, tones } = roof;
    ground(roof);
    flat((p) => {
      frame(p, line, -0.48, -0.36, 0.96, 0.72);
      for (const y of [-0.27, 0.27]) p.line(line, LINE, [-0.48, y], [0.48, y]);
      for (const x of [-0.24, 0.24]) p.line(line, LINE, [x, -0.27], [x, 0.27]);
      p.line(line, LINE, [-0.24, 0], [0.24, 0]);
    });
    net(roof, 0, -0.38, 0.38, 0.16, look.pale);
    person(0, -0.34, -0.08, { ...HIT, mood: 'wow' }, {}, { held: [null, racket(tones[0], look.pale, 0.3)] });
    person(1, 0.26, 0.4, { ...STAND, hip: [0, -0.45], neck: [0.02, -0.76], hands: [[-0.16, -0.5], [0.28, -0.98]], face: 0.3, arms: [1, -1], nod: 0.24, mood: 'open' }, {}, { held: [racket(tones[1 % tones.length], look.pale, 2.9), null] });
    if (here(2)) person(2, 0.42, 0.42, { ...LOOK, nod: -0.3, face: -0.4, mood: 'open' }, { child: true });
    // Down between the houses
    stand(0.3, LONG + 0.02, (p) => {
      for (let i = 0; i < 4; i++) p.line(withAlpha(look.pale, 0.9 - i * 0.08), 0.013, [0.04 - i * 0.002, 0.03 + i * 0.045], [0.04 - i * 0.002, 0.055 + i * 0.045]);
      p.ball(near(look, 62, 0.86), 0.035, 0.225, 0.034, undefined, 0, 0.012);
    });
  },
  (roof) => {
    // Table tennis
    const { flat, line, stand, person, ball, here, look, tones, metal } = roof;
    ground(roof);
    flat((p) => {
      for (const [x, y] of [[-0.34, -0.26], [0.34, 0.26]]) p.arc(line, LINE, x, y, 0.13, 0, TAU);
      frame(p, line, -0.46, -0.38, 0.92, 0.76);
    });
    const top = tones[1 % tones.length] === roof.field ? tones[2 % tones.length] : tones[1 % tones.length];
    stand(0, 0, (p) => {
      const corner = (u: number, v: number, z = 0.17): Dot => {
        const [x, y] = project(u, v);
        return [x, y - z];
      };
      for (const [u, v] of [[-0.2, -0.1], [0.2, -0.1], [-0.2, 0.1], [0.2, 0.1]]) p.line(metal, 0.016, corner(u, v, 0), corner(u, v));
      p.poly(top, [corner(-0.24, -0.13), corner(0.24, -0.13), corner(0.24, 0.13), corner(-0.24, 0.13)]);
      p.line(look.pale, 0.009, corner(-0.24, 0), corner(0.24, 0));
      p.poly(look.pale, [corner(0, -0.14), corner(0, 0.14), corner(0, 0.14, 0.22), corner(0, -0.14, 0.22)], 0.008);
    }, 0.17);
    const bat = (color: string) => (p: Pen) => {
      p.line(p.look.ink, 0.035, [0, 0], [0.04, -0.06]);
      p.ball(color, 0.075, -0.115, 0.066, 0.075, 0.5, 0.018);
    };
    person(0, -0.38, 0.02, { ...READY, hands: [[-0.16, -0.56], [0.28, -0.66]], arms: [1, -1] }, {}, { held: [null, bat(near(look, 5, 0.5))] });
    person(1, 0.38, 0.0, turnRound({ ...READY, hands: [[-0.16, -0.56], [0.26, -0.74]], arms: [1, -1], mood: 'laugh' }), {}, { held: [bat(near(look, 210, 0.4)), null] });
    ball(-0.12, -0.02, 0.36, look.pale, 0.024);
    if (here(2)) person(2, 0.0, -0.36, { ...LOOK, face: -0.5 }, { child: true });
    if (here(3)) person(3, 0.02, 0.38, { ...LOOK, back: true, face: 0 });
    bush(roof, 0.48, -0.38, 1);
  },
  (roof) => {
    // Hopping boxes and a long rope
    const { flat, person, here, look, tones, stand } = roof;
    ground(roof);
    flat((p) => {
      const boxes = [[-0.46, 0], [-0.32, 0], [-0.18, -0.07], [-0.18, 0.07], [-0.04, 0], [0.1, -0.07], [0.1, 0.07], [0.24, 0]];
      boxes.forEach(([x, y], i) => {
        p.flat(light(look, tones[i % tones.length], 0.4), x, y + 0.09, 0.14, 0.14);
        frame(p, roof.line, x, y + 0.09, 0.14, 0.14);
      });
      p.form(light(look, tones[0], 0.4), (c) => c.arc(0.38, 0.16, 0.1, -Math.PI / 2, Math.PI / 2), 0);
      p.arc(roof.line, LINE, 0.38, 0.16, 0.1, -Math.PI / 2, Math.PI / 2);
    });
    const hop: Pose = { hip: [0, -0.52], neck: [0.05, -0.83], hands: [[-0.32, -0.78], [0.33, -0.76]], feet: [[-0.12, -0.3], [0.03, -0.08]], face: 0.7, arms: [1, -1], legs: [-1, -1], mood: 'laugh' };
    person(0, -0.1, 0.17, hop, { child: true });
    if (here(1)) person(1, -0.46, 0.3, LOOK, { child: true });
    const [a, b] = [project(-0.34, -0.26), project(0.34, -0.26)];
    const hands = 0.17;
    stand(0, -0.27, (p) => {
      const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      p.stroke(near(look, 46, 0.76), 0.018, (c) => {
        c.moveTo(a[0] - mx + 0.06, a[1] - my - hands);
        c.bezierCurveTo(a[0] - mx + 0.2, a[1] - my - 0.62, b[0] - mx - 0.2, b[1] - my - 0.62, b[0] - mx - 0.06, b[1] - my - hands);
      });
    });
    person(2, -0.37, -0.26, { ...READY, hands: [[-0.14, -0.5], [0.24, -0.58]], arms: [1, -1] });
    person(3, 0.37, -0.26, turnRound({ ...READY, hands: [[-0.14, -0.5], [0.24, -0.58]], arms: [1, -1] }));
    if (here(4)) person(4, 0.02, -0.255, { ...hop, face: 0 }, { cut: 'dress' });
  },
  (roof) => {
    // A pool with lanes
    const { flat, person, here, look, tones, stand, metal } = roof;
    const water = light(look, near(look, 200, 0.6), 0.15);
    flat((p) => {
      p.flat(light(look, roof.other, 0.5), -WIDE, -LONG, WIDE * 2, LONG * 2);
      p.box(water, -0.44, -0.3, 0.92, 0.66, 0.03, 0.03);
      p.flat(deep(look, water, 0.25), -0.44, -0.3, 0.92, 0.05);
      for (const y of [-0.08, 0.14]) for (let i = 0; i < 15; i++) p.disc(i % 2 ? look.pale : tones[0], -0.41 + i * 0.061, y, 0.018);
      for (const [x, y] of [[-0.3, -0.18], [0.2, 0.05], [0.0, 0.26], [0.34, -0.17]]) p.curve(look.pale, 0.01, [[x, y], [x + 0.05, y - 0.02], [x + 0.1, y + 0.01], [x + 0.15, y - 0.01]]);
    });
    const swim = (k: number, u: number, v: number) => person(k, u, v, { hip: [-0.3, -0.04], neck: [0.0, -0.12], hands: [[0.3, -0.06], [-0.1, -0.36]], feet: [[-0.6, 0], [-0.6, -0.02]], face: 0.9, arms: [-1, 1], legs: [0, 0], mood: 'puff' }, { hat: 'cap', hatColor: tones[k % tones.length], cut: 'shorts' });
    swim(0, 0.08, 0.03);
    if (here(1)) swim(1, 0.3, 0.26);
    stand(-0.5, -0.16, (p) => {
      p.box(metal, -0.05, -0.2, 0.06, 0.2, 0.01);
      p.poly(look.pale, [[-0.06, -0.21], [0.2, -0.13], [0.2, -0.11], [-0.06, -0.18]]);
    }, 0.2);
    person(2, -0.38, -0.16, { hip: [0, -0.6], neck: [0.16, -0.86], hands: [[0.4, -0.98], [0.42, -0.94]], feet: [[-0.2, -0.32], [-0.18, -0.3]], face: 0.8, arms: [-1, -1], legs: [-1, -1], mood: 'closed' }, { cut: 'shorts', sleeve: 0.45 });
    stand(0.26, 0.05, (p) => {
      // A duck was here first
      p.blob(near(look, 48, 0.82), [[-0.06, -0.02], [-0.08, -0.06], [0, -0.055], [0.03, -0.12], [0.075, -0.1], [0.06, -0.05], [0.05, -0.01]]);
      p.facet(near(look, 25, 0.55), [0.07, -0.105], [0.11, -0.09], [0.07, -0.08]);
    });
    if (here(3)) person(3, 0.5, 0.42, { ...LOOK, face: -0.6 }, { child: true });
  },
  (roof) => {
    // Bowling for milk bottles
    const { flat, person, here, look, tones, stand, line, wood, ball } = roof;
    ground(roof);
    flat((p) => {
      const lane = light(look, wood, 0.35);
      for (const y of [-0.3, 0.04]) {
        p.box(lane, -0.46, y, 0.92, 0.24, 0.01, 0.014);
        for (const k of [0.08, 0.16]) p.line(deep(look, lane, 0.2), 0.007, [-0.46, y + k], [0.46, y + k]);
        p.line(line, LINE, [0.26, y], [0.26, y + 0.24]);
        p.facet(tones[0], [0.05, y + 0.12], [0.11, y + 0.09], [0.11, y + 0.15]);
      }
    });
    const bottle = (u: number, v: number, turn = 0) => stand(u, v, (p) => p.at(0, 0, 1, (q) => {
      q.form(look.pale, (c) => {
        c.moveTo(-0.028, 0);
        c.lineTo(-0.03, -0.08);
        c.quadraticCurveTo(-0.012, -0.1, -0.012, -0.13);
        c.lineTo(0.012, -0.13);
        c.quadraticCurveTo(0.012, -0.1, 0.03, -0.08);
        c.lineTo(0.028, 0);
        c.closePath();
      });
      q.box(near(look, 5, 0.52), -0.015, -0.145, 0.03, 0.025, 0.006, 0.01);
    }, turn), 0.08);
    for (const [u, v] of [[-0.32, -0.18], [-0.38, -0.23], [-0.38, -0.13], [-0.44, -0.18]]) bottle(u, v);
    for (const [u, v, t] of [[-0.32, 0.18, 0.5], [-0.39, 0.1, -0.7], [-0.4, 0.21, 1.3], [-0.44, 0.15, 0]]) bottle(u, v, t);
    ball(-0.25, 0.16, 0.02, tones[1 % tones.length], 0.055);
    ball(0.12, -0.18, 0.01, tones[2 % tones.length], 0.055);
    const throws: Pose = { hip: [0, -0.38], neck: [0.12, -0.66], hands: [[-0.24, -0.6], [0.32, -0.3]], feet: [[-0.36, -0.04], [0.14, 0]], face: 0.8, arms: [1, -1], legs: [-1, -1], mood: 'laugh' };
    person(0, 0.32, -0.16, turnRound(throws), { hair: lerpColor(look.ink, look.pale, 0.8), style: 2, cut: 'skirt', specs: true, beard: 0 });
    person(1, 0.36, 0.18, turnRound(CHEER));
    if (here(2)) person(2, 0.5, 0.0, turnRound(LOOK), { child: true });
  },
  (roof) => {
    // Small golf between the plants
    const { flat, person, here, look, tones, stand, line, ball } = roof;
    const lawn = near(look, 130, look.night ? 0.42 : 0.56);
    flat((p) => {
      p.flat(roof.field, -WIDE, -LONG, WIDE * 2, LONG * 2);
      p.blob(lawn, [[-0.44, -0.3], [-0.1, -0.38], [0.06, -0.14], [0.36, -0.2], [0.48, 0.08], [0.36, 0.34], [0.04, 0.3], [-0.12, 0.12], [-0.38, 0.14], [-0.5, -0.1]], 0.024);
      p.blob(light(look, near(look, 42, 0.8), 0.3), [[-0.02, 0.1], [0.14, 0.04], [0.2, 0.16], [0.06, 0.22]], 0.014);
      p.ball(look.ink, -0.3, -0.08, 0.04, undefined, 0, 0);
      for (let i = 0; i < 6; i++) p.line(line, LINE * 0.8, [0.27 - i * 0.09, 0.0 - i * 0.02], [0.23 - i * 0.09, -0.009 - i * 0.02]);
    });
    stand(-0.3, -0.08, (p) => {
      p.line(look.pale, 0.014, [0, 0], [0, -0.34]);
      p.poly(tones[0], [[0, -0.34], [0.14, -0.29], [0, -0.23]], 0.012);
    }, 0.34);
    // A windmill nobody gets past
    stand(-0.02, -0.18, (p) => {
      p.poly(light(look, tones[1 % tones.length], 0.3), [[-0.08, 0.03], [-0.055, -0.22], [0.055, -0.22], [0.08, 0.03]]);
      p.poly(deep(look, tones[1 % tones.length], 0.2), [[-0.075, -0.21], [0, -0.31], [0.075, -0.21]]);
      p.form(look.ink, (c) => c.arc(0, 0.03, 0.03, Math.PI, TAU), 0);
      for (let i = 0; i < 4; i++) p.at(0, -0.21, 1, (q) => q.poly(look.pale, [[-0.012, 0], [0.012, 0], [0.032, -0.17], [-0.012, -0.17]], 0.01), i * 1.571 + 0.5);
      p.ball(roof.metal, 0, -0.21, 0.016);
    }, 0.3);
    ball(0.22, 0.02, 0.0, look.pale, 0.024);
    person(0, 0.33, 0.0, { ...STAND, hip: [0.02, -0.44], neck: [-0.05, -0.75], hands: [[-0.17, -0.48], [-0.14, -0.44]], face: -0.7, arms: [1, 1], legs: [1, 1], mood: 'calm' }, {}, { held: [(p) => p.line(roof.metal, 0.022, [0, -0.06], [-0.12, 0.42], [-0.18, 0.43]), null] });
    if (here(1)) person(1, -0.42, 0.24, { ...LOOK, face: 0.7 }, {}, {});
    if (here(2)) person(2, 0.12, 0.36, CHEER, { child: true });
    bush(roof, 0.46, -0.36, 1);
    bush(roof, 0.36, -0.4);
  },
];

/** Badminton: two roofs with a gap, and the ball above it */
const OVER_THE_GAP: Game = (roof) => {
  const { flat, line, person, here, look, tones, stand } = roof;
  flat((p) => {
    for (const s of [-1, 1]) {
      const x = s < 0 ? -WIDE : 0.15;
      p.flat(roof.other, x, -LONG, WIDE - 0.15, LONG * 2);
      p.flat(roof.field, x + 0.04, -LONG + 0.05, WIDE - 0.23, LONG * 2 - 0.1, 0.01);
      frame(p, line, x + 0.07, -LONG + 0.1, WIDE - 0.29, LONG * 2 - 0.2);
      p.line(line, LINE, [x + 0.07, 0], [x + WIDE - 0.22, 0]);
    }
  });
  person(0, -0.3, -0.04, { ...HIT, mood: 'laugh' }, {}, { held: [null, racket(tones[0], look.pale, 0.35)] });
  person(1, 0.33, 0.06, turnRound({ ...HIT, neck: [-0.02, -0.77], nod: -0.15 }), {}, { held: [racket(tones[1 % tones.length], look.pale, -0.3), null] });
  if (here(2)) person(2, -0.44, 0.34, CHEER, { child: true });
  if (here(3)) person(3, 0.44, -0.32, LOOK);
  stand(0, 0.03, (p) => {
    const [a, b] = [project(-0.2, 0), project(0.24, 0)];
    p.stroke(withAlpha(look.pale, 0.85), 0.01, (c) => {
      c.setLineDash([0.03, 0.025]);
      c.moveTo(a[0], a[1] - 0.36);
      c.quadraticCurveTo(0.02, -0.92, b[0] - 0.02, b[1] - 0.42);
    });
    p.ctx.setLineDash([]);
    p.at(0.03, -0.64, 1, (q) => {
      q.poly(look.pale, [[-0.02, 0], [0.02, 0], [0.05, -0.08], [-0.05, -0.08]]);
      for (const x of [-0.02, 0.02]) q.line(look.ink, 0.006, [x * 0.5, 0], [x * 1.2, -0.08]);
      q.ball(near(look, 5, 0.52), 0, 0.006, 0.022);
    }, -1.9);
  });
};

// ── Roofs without a game ─────────

const QUIET: readonly Game[] = [
  (roof) => {
    // Garden
    const { flat, look, tones, person } = roof;
    ground(roof, 0.05);
    flat((p) => {
      for (const [x, y] of [[-0.44, -0.36], [-0.44, 0.04], [0.1, -0.36], [0.1, 0.04]]) {
        p.box(near(look, 28, 0.42), x, y, 0.36, 0.3, 0.02, 0.014);
        for (let i = 0; i < 12; i++) p.disc(i % 3 ? near(look, 130, 0.5) : tones[i % tones.length], x + 0.05 + (i % 4) * 0.087, y + 0.06 + Math.floor(i / 4) * 0.09, 0.034);
      }
    });
    person(0, 0.02, 0.2, { ...STAND, hands: [[-0.15, -0.5], [0.24, -0.56]], face: 0.6, arms: [1, -1] }, { hat: 'straw' }, { held: [null, (p) => {
      p.box(tones[0], 0, -0.02, 0.13, 0.13, 0.02);
      p.line(tones[0], 0.03, [0.12, 0.06], [0.22, -0.03]);
    }] });
  },
  (roof) => {
    // Pigeons and glass
    const { flat, look, stand, metal } = roof;
    ground(roof, 0.05);
    flat((p) => {
      const glass = light(look, near(look, 205, 0.6), 0.3);
      p.box(metal, -0.4, -0.32, 0.5, 0.4, 0.02, 0.014);
      for (let i = 0; i < 6; i++) p.flat(glass, -0.38 + (i % 3) * 0.16, -0.3 + Math.floor(i / 3) * 0.19, 0.14, 0.17);
    });
    for (const [u, v, k] of [[0.2, 0.1, 0], [0.3, 0.22, 1], [0.12, 0.28, 0], [-0.2, 0.32, 1], [0.34, -0.1, 0]]) stand(u, v, (p) => {
      const grey = lerpColor(look.ink, look.pale, k ? 0.6 : 0.42);
      p.blob(grey, [[-0.07, -0.05], [0, -0.075], [0.025, -0.11], [0.055, -0.1], [0.05, -0.05], [0.01, -0.02]]);
      p.disc(near(look, 140, 0.5), 0.034, -0.076, 0.014);
      p.disc(look.ink, 0.04, -0.1, 0.006);
      p.line(near(look, 8, 0.52), 0.008, [0.01, -0.02], [0.012, 0.005]);
    }, 0.08);
  },
  (roof) => {
    // Somebody in the sun
    const { flat, look, tones, person, stand, metal } = roof;
    ground(roof, 0.05);
    flat((p) => {
      p.box(tones[0], -0.36, -0.1, 0.3, 0.4, 0.02, 0.014);
      for (let i = 0; i < 4; i++) p.flat(look.pale, -0.36, -0.05 + i * 0.1, 0.3, 0.04);
    });
    stand(0.2, 0, (p) => {
      p.cord(metal, 0.018, (c) => {
        c.moveTo(0, 0);
        c.lineTo(0.02, -0.4);
      }, 0.01);
      for (let i = 0; i < 6; i++) p.form(i % 2 ? look.pale : tones[1 % tones.length], (c) => {
        c.moveTo(0.02, -0.5);
        c.quadraticCurveTo(mix(-0.24, 0.28, i / 6) * 0.8, -0.47, mix(-0.24, 0.28, i / 6), -0.34 + Math.sin((i / 6) * Math.PI) * 0.04);
        c.lineTo(mix(-0.24, 0.28, (i + 1) / 6), -0.34 + Math.sin(((i + 1) / 6) * Math.PI) * 0.04);
        c.quadraticCurveTo(mix(-0.24, 0.28, (i + 1) / 6) * 0.8, -0.47, 0.02, -0.5);
      }, 0.009);
    }, 0.45);
    person(0, 0.16, 0.12, { hip: [0, -0.16], neck: [-0.06, -0.46], hands: [[0.16, -0.36], [0.2, -0.3]], feet: [[0.3, -0.02], [0.34, 0]], face: 0.8, arms: [-1, -1], legs: [-1, -1], mood: 'calm' }, {}, { held: [null, (p) => p.poly(look.pale, [[-0.02, -0.08], [0.1, -0.1], [0.12, 0.03], [0, 0.05]])] });
  },
];

// scheme-mode: semantic — bg for walls and lines, foregrounds for the fields and clothes
export const rooftopSportCourts: PatternGenerator = {
  name: 'rooftop-sport-courts',
  displayName: 'Rooftop Sport Courts',
  description:
    'On flat city roofs people play basketball between chimneys, badminton over a gap, a board game with dancers as pieces and volleyball over the washing, a gull keeps the goal, an old man skates round the water tank and one ball is still falling.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roofSize = getParam(options, paramDefs, 'roofSize');
    const games = getParam(options, paramDefs, 'games');
    const city = getParam(options, paramDefs, 'city');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 84) * roofSize;
    const own = forkRand(rand);
    const all = [...GAMES, OVER_THE_GAP];
    const order = shuffledOrder(own, all.length);
    const [slideU, slideV, hueRoll] = rolls(own, 3);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [stepU, stepV] = [WIDE * 2 + 0.26, LONG * 2 + 0.3];
    // People stay nearly the same when the roofs grow
    const tall = 0.33 / roofSize ** 0.6;

    const tones = single ? [0.5, 0.32, 0.66].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.5 : 0.52));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const clothes = tones.flatMap((color, i) => [toned(look, color, i % 2 ? 0.76 : 0.3), toned(look, color, i % 2 ? 0.3 : 0.76)]);
    const metal = lerpColor(ink, pale, 0.64);
    const wood = single ? toned(look, look.brights[0], 0.56) : near(look, 30, 0.54);
    const street = night ? lerpColor(ink, at(0), 0.06) : lerpColor(ink, at(1), 0.16);
    pen.flat(street, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const reachV = Math.ceil((halfY / PRESS + halfX * SIN) / stepV) + 2;
    const reachU = Math.ceil((halfX + (halfY / PRESS) * SIN) / stepU) + 3;
    for (let row = -reachV; row <= reachV; row++) for (let col = -reachU; col <= reachU; col++) {
      const shift = (wrapIndex(row, 2) * 0.46 + slideU) * stepU;
      const [mu, mv] = [col * stepU + shift, (row + slideV) * stepV];
      const [sx, sy] = project(mu, mv);
      if (Math.abs(sx) > halfX + 0.8 || sy < -halfY - 0.6 || sy > halfY + 1.5) continue;
      const cell = cellAt(row, col);
      const [heightRoll, playRoll, quietRoll, fenceRoll, wallRoll, lineRoll, clutter] = rolls(cell, 7);
      const serial = order[wrapIndex(col + row * 5, all.length)];
      const plays = playRoll < games * 1.02;
      const game = plays ? all[serial] : pick(QUIET, quietRoll);
      const split = game === OVER_THE_GAP;
      const lift = 0.62 + (heightRoll - 0.5) * 0.24 * (0.4 + city * 0.6);
      const hueIndex = col * 2 + row * 3 + Math.floor(hueRoll * 7);
      const field = at(hueIndex);
      const other = light(look, at(hueIndex + 1 + Math.floor(lineRoll * 2)), 0.3);
      const wall = night ? toned(look, lerpColor(at(hueIndex + 2), pale, 0.2), 0.34 + wallRoll * 0.1) : lerpColor(light(look, at(hueIndex + 2), 0.55 + wallRoll * 0.2), bg, 0.2);
      const line = contrastRatio(field, pale) >= 1.6 ? pale : ink;

      // Walls with windows. They get dark towards the street.
      const parts: readonly (readonly [number, number])[] = split ? [[-WIDE, -0.15], [0.15, WIDE]] : [[-WIDE, WIDE]];
      for (const [u0, u1] of parts) {
        for (const front of [false, true]) {
          const [x, y] = front ? project(mu + u0, mv + LONG) : project(mu + u1, mv + LONG);
          const long = front ? u1 - u0 : LONG * 2;
          ctx.save();
          ctx.translate(x, y - lift);
          if (front) ctx.transform(COS, SIN * PRESS, 0, 1, 0, 0);
          else ctx.transform(SIN, -COS * PRESS, 0, 1, 0, 0);
          pen.box(front ? wall : deep(look, wall, 0.3), 0, 0, long, lift + 0.4);
          const n = Math.max(2, Math.round(long / 0.17));
          for (let j = 0; j < 4; j++) for (let i = 0; i < n; i++) {
            const lit = (i * 7 + j * 5 + serial) % 5 === 0;
            const wx = ((i + 0.5) / n) * long;
            pen.box(lit ? near(look, 48, 0.82) : lerpColor(ink, near(look, 210, 0.5), 0.4), wx - 0.036, 0.07 + j * 0.15, 0.072, 0.09, 0.005, 0.01);
            pen.flat(light(look, wall, 0.5), wx - 0.048, 0.162 + j * 0.15, 0.096, 0.014);
          }
          const dusk = ctx.createLinearGradient(0, 0, 0, 0.5);
          dusk.addColorStop(0, withAlpha(street, 0));
          dusk.addColorStop(0.35, withAlpha(street, 0.18));
          dusk.addColorStop(1, withAlpha(street, 0.92));
          pen.flat(dusk, -0.02, 0, long + 0.04, lift + 0.42);
          ctx.restore();
        }
      }

      // The roof
      pen.at(sx, sy - lift, 1, (spot) => {
        const upright: { depth: number; draw: () => void }[] = [];
        const flat = (draw: (p: Pen) => void) => {
          ctx.save();
          ctx.transform(COS, SIN * PRESS, -SIN, COS * PRESS, 0, 0);
          draw(spot);
          ctx.restore();
        };
        const edge = (c: Ctx) => {
          for (const [u0, u1] of parts) c.rect(u0, -LONG, u1 - u0, LONG * 2);
        };
        const shadow = (u: number, v: number, h: number, w: number) => flat((p) => p.clip(edge, () => p.limb(ink, [[u, v], [u + h * 0.72, v + h * 0.2]], [w, w * 0.8], 0)));
        const stand = (u: number, v: number, draw: (p: Pen) => void, shade = 0) => {
          if (shade) {
            ctx.save();
            ctx.globalAlpha = 0.26;
            shadow(u, v, shade, 0.045);
            ctx.restore();
          }
          const [x, y] = project(u, v);
          upright.push({ depth: y, draw: () => spot.at(x, y, 1, draw) });
        };
        const roof: Roof = {
          pen: spot,
          look,
          field,
          line,
          other,
          tones: [at(hueIndex + 2), at(hueIndex + 3), at(hueIndex + 4)],
          metal,
          wood,
          flat: (draw) => {
            flat(draw);
          },
          stand,
          person: (k, u, v, pose, change = {}, extra = {}, up = 0) => {
            const wear: Wear = { ...wearOf(look, crowdAt(row, col, k), field, clothes), ...change };
            const size = tall * (wear.child ? 0.78 : 1);
            const air = Math.max(0, -Math.max(pose.feet[0][1], pose.feet[1][1])) * size + up;
            ctx.save();
            ctx.globalAlpha = 0.28;
            shadow(u + air * 0.72, v + air * 0.2, size * 0.8, 0.03);
            ctx.restore();
            const [x, y] = project(u, v);
            upright.push({ depth: y + 0.004, draw: () => spot.at(x, y - up, size, (p) => drawPerson(p, wear, pose, extra), 0, false, 0.034) });
          },
          ball: (u, v, up, color, size = 0.04) => {
            flat((p) => p.disc(withAlpha(ink, 0.3), u + up * 0.72, v + up * 0.2, size));
            const [x, y] = project(u, v);
            upright.push({ depth: y + (up > 0.3 ? 0.3 : 0.002), draw: () => {
              spot.ball(color, x, y - up - size, size);
              spot.arc(withAlpha(pale, 0.8), size * 0.2, x, y - up - size, size * 0.62, 3.5, 4.6);
            } });
          },
          here: (k) => cellAt(row, col, k, 3)() < games,
        };
        game(roof);
        // Low wall around the roof
        for (const [u0, u1] of parts) flat((p) => {
          const rim = light(look, wall, 0.45);
          p.stroke(deep(look, rim, 0.72), 0.062, (c) => c.rect(u0, -LONG, u1 - u0, LONG * 2));
          p.stroke(rim, 0.042, (c) => c.rect(u0, -LONG, u1 - u0, LONG * 2));
        });
        if (!split && clutter < city) {
          chimney(roof, -0.5, -0.44, 0.2, 2);
          if (clutter < city * 0.5) stand(-0.36, -0.46, (p) => {
            p.line(ink, 0.012, [0, 0], [0, -0.34]);
            for (const [y, w] of [[-0.32, 0.07], [-0.27, 0.1], [-0.22, 0.13]]) p.line(ink, 0.01, [-w, y + 0.02], [w, y - 0.02]);
          });
        }
        if (!split && fenceRoll < 0.2 + city * 0.4) {
          // Wire fence at the back
          const [a, b] = [project(-WIDE, -LONG), project(WIDE, -LONG)];
          const wire = withAlpha(night ? pale : ink, 0.4);
          spot.at(0, 0, 1, (p) => {
            const h = 0.2;
            for (let i = 0; i < 22; i++) {
              const [q0, q1] = [between(a, b, i / 22), between(a, b, (i + 1) / 22)];
              p.line(wire, 0.005, q0, [q1[0], q1[1] - h]);
              p.line(wire, 0.005, [q0[0], q0[1] - h], q1);
            }
            for (let i = 0; i <= 5; i++) {
              const [x, y] = between(a, b, i / 5);
              p.line(metal, 0.014, [x, y], [x, y - h - 0.01]);
            }
            p.line(metal, 0.012, [a[0], a[1] - h], [b[0], b[1] - h]);
          });
        }
        upright.sort((p, q) => p.depth - q.depth);
        for (const { draw } of upright) draw();
      });
    }
    ctx.restore();
  },
};
