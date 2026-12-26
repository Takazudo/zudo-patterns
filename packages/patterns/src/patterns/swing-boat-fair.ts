import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swing', label: 'Swing (gentle to wild)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'fair', label: 'Fair (quiet to crowded)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── The boats. The pen hangs at the axle, the boat is one unit below it. ─────────

/** From the axle to the edge of the boat */
const ROD = 0.9;
/** Half the length of a boat */
const HALF = 0.46;

interface Boat {
  pen: Pen;
  look: Look;
  /** The hull, its ornament and a third colour */
  hull: string;
  paint: string;
  trim: string;
  gold: string;
  tones: readonly string[];
  /** Way of the wind in the picture of the boat: hair and scarves fly there */
  wind: number;
  person: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
}

const HULLS = 8;

/** The side of a boat. Its edge is at y = 0. */
const hullTrace = (kind: number) => (c: Ctx) => {
  const high = kind % 3 === 1 ? 0.24 : kind % 3 === 2 ? 0.17 : 0.2;
  c.moveTo(-HALF, -high);
  c.quadraticCurveTo(-HALF * 0.66, 0.02, 0, 0.02);
  c.quadraticCurveTo(HALF * 0.66, 0.02, HALF, -high);
  c.bezierCurveTo(HALF * 1.02, 0.06, HALF * 0.62, 0.27, 0, 0.27);
  c.bezierCurveTo(-HALF * 0.62, 0.27, -HALF * 1.02, 0.06, -HALF, -high);
  c.closePath();
};

function hullOf({ pen, look, hull, paint, trim, gold }: Boat, kind: number) {
  const trace = hullTrace(kind);
  pen.form(hull, trace);
  pen.clip(trace, () => {
    if (kind === 0) {
      // Rays from the keel
      for (let i = -5; i <= 5; i += 1) if (i % 2) pen.facet(paint, [0, 0.42], [i * 0.115 - 0.055, -0.3], [i * 0.115 + 0.055, -0.3]);
      pen.ball(gold, 0, 0.29, 0.13);
    } else if (kind === 1) {
      // Scales
      for (let j = 0; j < 5; j++) for (let i = -6; i <= 6; i++) pen.ball((i + j) % 3 ? hull : paint, (i + (j % 2) * 0.5) * 0.095, 0.2 - j * 0.075, 0.056, 0.062, 0, 0.012);
    } else if (kind === 2) {
      // Round flowers
      for (const [x, y] of [[-0.3, 0.05], [-0.1, 0.14], [0.1, 0.14], [0.3, 0.05]]) {
        for (let i = 0; i < 7; i++) pen.disc(paint, x + Math.cos(i * 0.898) * 0.05, y + Math.sin(i * 0.898) * 0.05, 0.03);
        pen.disc(gold, x, y, 0.03);
      }
      for (const x of [-0.2, 0, 0.2]) pen.disc(trim, x, 0.225 - Math.abs(x) * 0.2, 0.018);
    } else if (kind === 3) {
      // Slanted bands
      for (let i = -4; i <= 4; i++) pen.facet(i % 2 ? paint : trim, [i * 0.14 - 0.08, -0.3], [i * 0.14 - 0.01, -0.3], [i * 0.14 + 0.09, 0.4], [i * 0.14 + 0.02, 0.4]);
    } else if (kind === 4) {
      // A wave with a curl
      pen.stroke(paint, 0.05, (c) => {
        for (let i = 0; i < 4; i++) {
          const x = -0.42 + i * 0.22;
          c.moveTo(x, 0.12);
          c.bezierCurveTo(x + 0.04, -0.02, x + 0.2, 0, x + 0.16, 0.1);
          c.bezierCurveTo(x + 0.13, 0.15, x + 0.08, 0.1, x + 0.11, 0.07);
        }
      });
      pen.stroke(gold, 0.022, (c) => {
        c.moveTo(-0.4, 0.19);
        c.quadraticCurveTo(0, 0.24, 0.4, 0.19);
      });
    } else if (kind === 5) {
      // Diamonds
      for (let i = -3; i <= 3; i++) {
        const [x, y] = [i * 0.13, 0.13 - (i * i) * 0.012];
        pen.facet(i % 2 ? paint : gold, [x, y - 0.1], [x + 0.055, y], [x, y + 0.1], [x - 0.055, y]);
        pen.disc(i % 2 ? gold : paint, x, y, 0.017);
      }
    } else if (kind === 6) {
      // An eye at each end, planks between
      for (let i = 0; i < 4; i++) pen.stroke(i % 2 ? trim : paint, 0.03, (c) => {
        c.moveTo(-0.5, -0.1 + i * 0.07);
        c.quadraticCurveTo(0, 0.17 + i * 0.05, 0.5, -0.1 + i * 0.07);
      });
      for (const s of [-1, 1]) {
        pen.ball(look.pale, s * 0.33, 0.045, 0.058);
        pen.disc(look.ink, s * 0.345, 0.05, 0.028);
      }
    } else {
      // Leaves along a stem
      pen.stroke(trim, 0.018, (c) => {
        c.moveTo(-0.42, 0.02);
        c.quadraticCurveTo(0, 0.24, 0.42, 0.02);
      });
      for (let i = -5; i <= 5; i++) {
        const [x, y] = [i * 0.075, 0.128 - (i * 0.075) ** 2 * 0.62];
        for (const s of [-1, 1]) pen.at(x, y, 1, (p) => p.disc(s > 0 ? paint : gold, 0, s * 0.045, 0.02, 0.042), s * 0.4 - i * 0.05);
      }
    }
    pen.form(withAlpha(look.ink, 0.18), (c) => {
      c.moveTo(-0.5, 0.12);
      c.quadraticCurveTo(0, 0.33, 0.5, 0.12);
      c.lineTo(0.5, 0.4);
      c.lineTo(-0.5, 0.4);
    }, 0);
  });
  const high = kind % 3 === 1 ? 0.24 : kind % 3 === 2 ? 0.17 : 0.2;
  pen.cord(gold, 0.036, (c) => {
    c.moveTo(-HALF, -high);
    c.quadraticCurveTo(-HALF * 0.66, 0.02, 0, 0.02);
    c.quadraticCurveTo(HALF * 0.66, 0.02, HALF, -high);
  }, 0.012);
  // Prow and stern: balls, curls or heads
  for (const s of [-1, 1]) {
    const [x, y] = [s * HALF, -high];
    if (kind % 4 === 0) {
      pen.stroke(gold, 0.032, (c) => {
        c.moveTo(x, y);
        c.bezierCurveTo(x + s * 0.02, y - 0.13, x - s * 0.13, y - 0.13, x - s * 0.1, y - 0.04);
      });
      pen.ball(trim, x - s * 0.095, y - 0.045, 0.026);
    } else if (kind % 4 === 1) {
      // A swan looks both ways
      pen.limb(look.pale, [[x, y + 0.03], [x + s * 0.035, y - 0.07], [x - s * 0.01, y - 0.14]], [0.042, 0.028, 0.026]);
      pen.ball(look.pale, x + s * 0.01, y - 0.155, 0.04, 0.034);
      pen.facet(near(look, 28, 0.6), [x + s * 0.04, y - 0.17], [x + s * 0.1, y - 0.14], [x + s * 0.04, y - 0.135]);
      pen.disc(look.ink, x + s * 0.02, y - 0.162, 0.008);
    } else if (kind % 4 === 2) pen.ball(trim, x, y - 0.03, 0.052);
    else pen.poly(trim, [[x - s * 0.02, y + 0.02], [x - s * 0.01, y - 0.15], [x + s * 0.13, y - 0.1], [x + s * 0.03, y - 0.06]]);
  }
}

// ── Who sits in the boats. y = 0 is the edge. People sit behind the side. ─────────

/** Sits at the left end and looks to the right. The seat is hidden by the boat. */
const SEAT: Pose = { hip: [0, -0.14], neck: [-0.05, -0.46], hands: [[0.12, -0.3], [0.16, -0.26]], feet: [[0.14, 0.12], [0.18, 0.12]], face: 0.8, arms: [-1, -1], legs: [-1, -1], mood: 'laugh' };
const SCREAM: Pose = { ...SEAT, hands: [[-0.26, -0.78], [0.22, -0.8]], arms: [1, -1], mood: 'open', face: 0.5 };
const PULL: Pose = { hip: [-0.02, -0.4], neck: [-0.1, -0.71], hands: [[0.2, -0.86], [0.22, -0.78]], feet: [[-0.1, 0], [0.14, 0]], face: 0.8, arms: [-1, -1], legs: [-1, -1], mood: 'laugh' };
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

/** A scarf in the wind, from the neck */
const scarf = ({ wind }: Boat, color: string, stripe: string) => (pen: Pen) => {
  const s = wind;
  pen.limb(color, [[0, 0.05], [s * 0.15, 0.06], [s * 0.27, 0.12], [s * 0.42, 0.07]], [0.045, 0.045, 0.05, 0.055]);
  for (const x of [0.24, 0.34]) pen.line(stripe, 0.022, [s * x, 0.065], [s * (x + 0.01), 0.155]);
};
const collar = (color: string) => (pen: Pen) => pen.limb(color, [[-0.09, 0.0], [0, 0.035], [0.09, 0.0]], [0.036, 0.042, 0.036]);

type Crew = (boat: Boat) => void;

function dog({ pen, look, tones }: Boat, x: number, y: number, turn: number, flying: boolean) {
  const coat = near(look, 32, 0.56);
  const dark = deep(look, coat, 0.35);
  pen.at(x, y, 1, (p) => {
    p.limb(coat, [[-0.13, -0.02], [-0.22, -0.09], [-0.26, -0.18]], [0.02, 0.018, 0.012]);
    for (const [ax, bx, by] of flying ? [[-0.1, -0.22, 0.09], [-0.07, -0.16, 0.13], [0.09, 0.2, 0.1], [0.12, 0.26, 0.05]] : [[-0.09, -0.1, 0.13], [-0.05, -0.05, 0.14], [0.09, 0.1, 0.14], [0.12, 0.15, 0.13]]) p.limb(coat, [[ax, 0.03], [bx, by]], [0.028, 0.022]);
    p.blob(coat, [[-0.15, -0.03], [-0.06, -0.075], [0.08, -0.075], [0.15, -0.02], [0.1, 0.06], [-0.1, 0.06]]);
    p.blob(dark, [[-0.07, -0.07], [0.03, -0.07], [0.02, 0], [-0.06, 0.01]], 0);
    p.ball(coat, 0.17, -0.1, 0.08, 0.072);
    p.ball(light(look, coat, 0.6), 0.235, -0.078, 0.05, 0.036);
    p.disc(look.ink, 0.278, -0.092, 0.017);
    p.disc(look.ink, 0.19, -0.118, 0.012);
    p.form(near(look, 2, 0.5), (c) => {
      c.moveTo(0.21, -0.056);
      c.quadraticCurveTo(0.26, -0.052, 0.265, -0.06);
      c.quadraticCurveTo(0.255, 0.01, 0.228, -0.01);
    }, 0.008);
    // Ears fly
    p.limb(dark, [[0.13, -0.15], [0.05, -0.2], [-0.03, -0.19]], [0.022, 0.032, 0.022]);
    p.limb(dark, [[0.15, -0.155], [0.1, -0.23], [0.03, -0.25]], [0.02, 0.028, 0.018]);
    p.limb(tones[0], [[0.095, -0.06], [0.13, -0.02]], [0.02, 0.02]);
  }, turn);
}

/** Five storeys, and very brave */
function cake({ pen, look, tones, paint }: Boat, x: number, y: number) {
  const cream = light(look, near(look, 20, 0.8), 0.65);
  pen.at(x, y, 1.15, (p) => {
    const tiers = [[0.2, 0], [0.15, -0.14], [0.1, -0.27]] as const;
    tiers.forEach(([r, base], i) => {
      const color = i === 1 ? light(look, tones[i % tones.length], 0.42) : cream;
      p.form(color, (c) => {
        c.moveTo(-r, base - 0.13);
        c.lineTo(-r, base);
        c.ellipse(0, base, r, r * 0.16, 0, Math.PI, 0, true);
        c.lineTo(r, base - 0.13);
        c.closePath();
      });
      p.form(tones[(i + 1) % tones.length], (c) => {
        c.ellipse(0, base - 0.13, r, r * 0.16, 0, Math.PI, 0);
        const n = 4 - (i > 1 ? 1 : 0);
        for (let k = 0; k < n; k++) {
          const w = (r * 2) / n;
          const x0 = r - k * w;
          c.bezierCurveTo(x0, base - 0.07 + (k % 2) * 0.03, x0 - w, base - 0.07 + (k % 2) * 0.03, x0 - w, base - 0.13);
        }
        c.closePath();
      });
    });
    for (const s of [-1, 1]) {
      p.disc(look.ink, s * 0.052, -0.2, 0.017);
      p.disc(near(look, 5, 0.6), s * 0.095, -0.175, 0.018);
      // Holds on with both arms
      p.limb(cream, [[s * 0.18, -0.06], [s * 0.27, -0.13], [s * 0.32, -0.04]], [0.018, 0.017, 0.02]);
    }
    p.stroke(look.ink, 0.016, (c) => {
      c.moveTo(-0.035, -0.17);
      c.quadraticCurveTo(0, -0.145, 0.035, -0.17);
    });
    p.line(paint, 0.034, [0, -0.41], [0, -0.51]);
    p.blob(near(look, 46, 0.82), [[0, -0.6], [0.03, -0.54], [0, -0.505], [-0.03, -0.54]], 0.01);
    for (const s of [-1, 1]) p.ball(near(look, 3, 0.5), s * 0.06, -0.425, 0.026);
  });
}

const CREWS: readonly Crew[] = [
  (boat) => {
    // The grandmother stands and pushes
    const { person, look, tones } = boat;
    person(0, -0.2, 0.09, PULL, { hair: lerpColor(look.ink, look.pale, 0.82), style: 2, cut: 'dress', specs: true, beard: 0, hat: 'none' }, { back: scarf(boat, tones[0], look.pale), chest: collar(tones[0]) });
    person(1, 0.22, 0.07, flipped(SCREAM), { child: true });
  },
  (boat) => {
    // The boy is green
    const { person, look, tones } = boat;
    const ill = lerpColor(near(look, 105, 0.62), look.pale, 0.12);
    person(0, -0.2, 0.06, { ...SEAT, hands: [[0.03, -0.4], [0.05, -0.45]], arms: [1, 1], face: 0.35, nod: 0.1, mood: 'sour' }, { skin: ill, child: true, top: tones[1 % tones.length], hat: 'none' });
    person(1, 0.21, 0.07, flipped(SEAT), { hat: 'none' }, { back: scarf(boat, tones[2 % tones.length], look.pale), chest: collar(tones[2 % tones.length]) });
  },
  (boat) => {
    // Two who do not notice where the sky is
    const { person, pen, look, tones } = boat;
    const near1: Pose = { hip: [0, -0.14], neck: [0.05, -0.46], hands: [[0.14, -0.3], [0.2, -0.32]], feet: [[0.1, 0.12], [0.12, 0.12]], face: 1, arms: [-1, -1], legs: [-1, -1], mood: 'closed' };
    person(0, -0.14, 0.05, near1, { hat: 'none' }, { back: scarf(boat, tones[0], look.pale), chest: collar(tones[0]) });
    person(1, 0.14, 0.05, flipped({ ...near1, hands: [[0.14, -0.28], [0.18, -0.34]] }), { hat: 'none' });
    for (const [x, y, s] of [[0, -0.6, 0.05], [0.09, -0.7, 0.032], [-0.08, -0.72, 0.026]]) pen.form(near(look, 350, 0.56), (c) => {
      c.moveTo(x, y + s);
      c.bezierCurveTo(x - s * 1.7, y - s * 0.2, x - s * 0.7, y - s * 1.3, x, y - s * 0.4);
      c.bezierCurveTo(x + s * 0.7, y - s * 1.3, x + s * 1.7, y - s * 0.2, x, y + s);
    });
  },
  (boat) => {
    // The dog flies out and is caught
    const { person } = boat;
    person(0, -0.2, 0.08, { ...PULL, hands: [[0.18, -1.02], [0.26, -0.94]], neck: [0, -0.72], mood: 'wow', face: 0.9 }, { hat: 'none' });
    dog(boat, 0.16, -0.72, -0.35, true);
    person(1, 0.25, 0.06, flipped({ ...SEAT, hands: [[-0.02, -0.84], [0.2, -0.86]], arms: [-1, -1], mood: 'open', nod: -0.2 }), { child: true });
  },
  (boat) => {
    // Only a very brave cake
    cake(boat, 0, 0.0);
  },
  (boat) => {
    // Three in a row, hands up
    const { person } = boat;
    person(0, -0.25, 0.04, { ...SCREAM, face: 0.2, mood: 'laugh' }, { child: true });
    person(1, 0, 0.09, { ...SCREAM, face: 0, mood: 'open' });
    person(2, 0.25, 0.04, { ...SCREAM, face: -0.2, mood: 'laugh' }, { child: true });
  },
  (boat) => {
    // Grandfather sleeps, the cat drives
    const { person, pen, look, trim } = boat;
    person(0, -0.18, 0.06, { ...SEAT, hands: [[0.02, -0.18], [0.1, -0.16]], nod: 0.28, mood: 'sleep' }, { style: 6, beard: 2, hair: lerpColor(look.ink, look.pale, 0.82), cut: 'trousers' });
    const fur = lerpColor(look.ink, look.pale, look.night ? 0.62 : 0.34);
    pen.at(0.24, -0.06, 1, (p) => {
      p.limb(fur, [[0.08, 0], [0.18, -0.08], [0.2, -0.24], [0.27, -0.28]], [0.022, 0.022, 0.02, 0.016]);
      p.blob(fur, [[-0.09, 0.05], [-0.06, -0.16], [0.05, -0.16], [0.1, 0.05]]);
      p.poly(fur, [[-0.12, -0.24], [-0.11, -0.37], [-0.04, -0.3], [0.04, -0.3], [0.11, -0.37], [0.1, -0.22]]);
      p.ball(fur, -0.005, -0.23, 0.108, 0.088);
      p.ball(look.pale, -0.02, -0.19, 0.045, 0.032, 0, 0);
      for (const s of [-1, 1]) {
        p.ball(near(look, 62, 0.8), -0.01 + s * 0.045, -0.245, 0.022, 0.024, 0, 0.007);
        p.disc(look.ink, -0.018 + s * 0.045, -0.245, 0.007, 0.018);
        p.line(look.pale, 0.006, [s * 0.05 - 0.01, -0.19], [s * 0.15 - 0.01, -0.2 + s * 0.005]);
      }
      p.facet(near(look, 350, 0.6), [-0.03, -0.21], [-0.005, -0.21], [-0.017, -0.195]);
      p.limb(fur, [[-0.06, -0.1], [-0.16, -0.13], [-0.19, -0.2]], [0.026, 0.024, 0.026]);
      p.limb(trim, [[-0.075, -0.14], [0, -0.12], [0.075, -0.14]], [0.018, 0.02, 0.018]);
    });
  },
  (boat) => {
    // Her hat goes ahead
    const { person, pen, look, tones, wind } = boat;
    person(0, -0.22, 0.06, { ...SEAT, hands: [[-0.12, -0.84], [0.18, -0.8]], arms: [1, -1], mood: 'wow' }, { style: 3, beard: 0, cut: 'dress' });
    person(1, 0.22, 0.06, flipped({ ...SEAT, mood: 'smile' }), {}, { back: scarf(boat, tones[1 % tones.length], look.pale), chest: collar(tones[1 % tones.length]) });
    pen.at(wind * 0.4, -0.86, 1, (p) => {
      p.ball(near(look, 44, 0.76), 0, 0, 0.15, 0.045);
      p.form(near(look, 44, 0.76), (c) => {
        c.moveTo(-0.08, -0.01);
        c.bezierCurveTo(-0.08, -0.13, 0.08, -0.13, 0.08, -0.01);
        c.quadraticCurveTo(0, 0.02, -0.08, -0.01);
      });
      p.stroke(tones[0], 0.026, (c) => {
        c.moveTo(-0.08, -0.025);
        c.quadraticCurveTo(0, 0.01, 0.08, -0.025);
      });
    }, wind * 0.5);
  },
  (boat) => {
    // Two pull against each other
    const { person } = boat;
    person(0, -0.21, 0.09, PULL);
    person(1, 0.21, 0.09, flipped({ ...PULL, mood: 'open' }));
  },
  (boat) => {
    // Soup for one, from the thermos
    const { person, pen, look, tones, trim, wind } = boat;
    person(0, -0.19, 0.06, { ...SEAT, hands: [[0.12, -0.24], [0.24, -0.34]], mood: 'calm' }, { style: 6, beard: 1, cut: 'trousers' }, { held: [null, (p) => {
      p.box(tones[0], -0.045, -0.12, 0.1, 0.1, 0.02);
      p.ctx.globalAlpha = 0.9;
      for (const [x, r] of [[0.02, 0.03], [0.12, 0.024], [0.2, 0.017]]) p.ball(near(look, 24, 0.6), x * wind, -0.17 - x * 0.35, r, undefined, 0, 0.007);
      p.ctx.globalAlpha = 1;
    }] });
    // A goose is a guest
    pen.at(0.2, 0.0, 1, (p) => {
      p.blob(look.pale, [[-0.12, 0.02], [-0.1, -0.13], [0.06, -0.12], [0.18, -0.17], [0.12, 0.03]]);
      p.limb(look.pale, [[-0.07, -0.08], [-0.1, -0.24], [-0.06, -0.38]], [0.05, 0.034, 0.036]);
      p.ball(look.pale, -0.07, -0.39, 0.056, 0.05);
      p.poly(near(look, 28, 0.6), [[-0.11, -0.415], [-0.21, -0.37], [-0.105, -0.355]]);
      p.disc(look.ink, -0.085, -0.4, 0.012);
      p.limb(trim, [[-0.12, -0.27], [-0.05, -0.26]], [0.024, 0.024]);
    });
  },
];

// ── The fair below ─────────

interface Ground {
  pen: Pen;
  look: Look;
  tones: readonly string[];
  gold: string;
}

/** Angles of the two boats on each frame, for even and odd rows. No boat meets one of the next frame. */
const TURNS: readonly (readonly (readonly [number, number])[])[] = [
  [[-76, 12], [-44, 56], [-7, 84], [180, 3]],
  [[-64, 24], [-30, 72], [-17, 48], [176, -12]],
];
const UPSIDE_DOWN = 2;

/** A tent with stripes. It stands on y = 0. */
function tent({ pen, look, gold }: Ground, x: number, wide: number, high: number, color: string, kind: number) {
  const cloth = light(look, color, 0.72);
  pen.at(x, 0, 1, (p) => {
    const [top, wall] = [-high, -high * 0.42];
    const n = 7;
    for (let i = 0; i < n; i++) {
      const [a, b] = [mix(-1, 1, i / n), mix(-1, 1, (i + 1) / n)];
      p.poly(i % 2 ? cloth : color, [[a * wide * 0.86, wall], [b * wide * 0.86, wall], [b * wide * 0.9, 0.05], [a * wide * 0.9, 0.05]], 0.007);
    }
    p.form(look.ink, (c) => {
      c.moveTo(-wide * 0.2, 0.05);
      c.quadraticCurveTo(-wide * 0.16, wall * 0.5, 0, wall * 0.84);
      c.quadraticCurveTo(wide * 0.16, wall * 0.5, wide * 0.2, 0.05);
    }, 0);
    p.form(withAlpha(near(look, 46, 0.8), 0.8), (c) => {
      c.moveTo(-wide * 0.13, 0.05);
      c.quadraticCurveTo(-wide * 0.1, wall * 0.45, 0, wall * 0.7);
      c.quadraticCurveTo(wide * 0.1, wall * 0.45, wide * 0.13, 0.05);
    }, 0);
    for (let i = 0; i < n; i++) {
      const [a, b] = [mix(-1, 1, i / n), mix(-1, 1, (i + 1) / n)];
      p.form(i % 2 ? cloth : color, (c) => {
        c.moveTo(0, top);
        c.quadraticCurveTo(a * wide * (kind % 2 ? 0.16 : 0.42), mix(top, wall, kind % 2 ? 0.72 : 0.46), a * wide, wall);
        c.quadraticCurveTo(((a + b) / 2) * wide, wall + 0.075, b * wide, wall);
        c.quadraticCurveTo(b * wide * (kind % 2 ? 0.16 : 0.42), mix(top, wall, kind % 2 ? 0.72 : 0.46), 0, top);
      }, 0.007);
    }
    p.line(look.ink, 0.012, [0, top], [0, top - 0.12]);
    p.poly(gold, [[0, top - 0.12], [0.11, top - 0.085], [0, top - 0.05]], 0.008);
  });
}

function lamp({ pen, look }: Ground, x: number, high: number) {
  const shine = near(look, 46, 0.84);
  pen.cord(lerpColor(look.ink, look.pale, 0.4), 0.02, (c) => {
    c.moveTo(x, 0.05);
    c.lineTo(x, -high);
  }, 0.008);
  for (const [r, a] of [[0.2, 0.14], [0.13, 0.22]]) pen.disc(withAlpha(shine, a), x, -high - 0.05, r);
  pen.ball(shine, x, -high - 0.05, 0.058);
}

// scheme-mode: semantic — bg tints the evening sky, foregrounds are the paint of the boats
export const swingBoatFair: PatternGenerator = {
  name: 'swing-boat-fair',
  displayName: 'Swing Boat Fair',
  description:
    'Painted swing boats fly through the evening on tall frames and bold arcs show their ways: a grandmother pushes, a boy turns green, two in love hang upside down and do not notice, a dog flies out and is caught, and one boat carries only a very brave cake.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const swing = getParam(options, paramDefs, 'swing');
    const fair = getParam(options, paramDefs, 'fair');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 62);
    const own = forkRand(rand);
    const order = shuffledOrder(own, CREWS.length - 1).map((i) => (i >= UPSIDE_DOWN ? i + 1 : i));
    const [slideX, slideY, hueRoll] = rolls(own, 3);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.7 + boatSize * 0.2, 1.88];
    /** From the axle to the ground */
    const HIGH = 1.26;

    const tones = single ? [0.5, 0.34, 0.66].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.52 : 0.5));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const gold = single ? toned(look, look.brights[0], 0.78) : near(look, 44, 0.76);
    const clothes = tones.flatMap((color, i) => [toned(look, color, i % 2 ? 0.76 : 0.34), toned(look, color, i % 2 ? 0.34 : 0.76)]);
    const steel = night ? lerpColor(ink, pale, 0.72) : pale;
    const ground: Ground = { pen, look, tones, gold };
    const hill = (row: number) => {
      const hue = at(row + Math.floor(hueRoll * 5));
      return night ? lerpColor(ink, hue, 0.24) : lerpColor(bg, hue, 0.4);
    };
    const ridge = (row: number, x: number) => Math.sin(x * 1.1 + row * 2.1) * 0.035;

    const reach = Math.ceil(halfX / across) + 2;
    const rows = Math.ceil(halfY / down) + 2;
    pen.flat(hill(-rows), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const shiftOf = (row: number) => (wrapIndex(row, 2) * 0.5 + slideX) * across;
    const turnOf = (row: number, col: number, side: number) => {
      const given = TURNS[wrapIndex(row, 2)][wrapIndex(col, 4)][side];
      const wild = clamp(0.36 + swing * 0.82, 0, 1);
      const jitter = (cellAt(row, col, side + 2)() - 0.5) * 7;
      return ((Math.abs(given) > 100 ? (swing > 0.62 ? given : -52 * wild) : given * wild) + jitter) * (Math.PI / 180);
    };

    for (let row = -rows; row <= rows; row++) {
      const floor = (row + slideY) * down + 0.7;
      if (floor < -halfY - down - 0.4 || floor > halfY + 2.6) continue;
      const shift = shiftOf(row);

      // The hill, in the light of the fair
      const slope = ctx.createLinearGradient(0, floor, 0, floor + down);
      slope.addColorStop(0, hill(row + 1));
      slope.addColorStop(1, night ? lerpColor(hill(row + 1), near(look, 26, 0.5), 0.3) : lerpColor(hill(row + 1), near(look, 36, 0.86), 0.5));
      pen.form(slope, (c) => {
        c.moveTo(-halfX - 0.2, halfY + 3);
        for (let x = -halfX - 0.2; x < halfX + 0.3; x += 0.1) c.lineTo(x, floor + ridge(row, x));
        c.lineTo(halfX + 0.3, halfY + 3);
      });

      const spots: { x: number; axle: number; col: number }[] = [];
      for (let col = -reach; col <= reach; col++) {
        const x = col * across + shift;
        spots.push({ x, axle: floor - HIGH, col });
        const [tentRoll, sizeRoll, hueTent, kindRoll, lampRoll] = rolls(cellAt(row, col, 1), 5);
        ctx.save();
        ctx.translate(0, floor + ridge(row, x + across / 2) + 0.01);
        if (tentRoll < fair) tent(ground, x + across * 0.5 + (sizeRoll - 0.5) * 0.12, 0.36 + sizeRoll * 0.1, 0.62 + kindRoll * 0.24, at(Math.floor(hueTent * 7)), Math.floor(kindRoll * 9));
        if (sizeRoll < fair * 0.9) tent(ground, x + (hueTent - 0.5) * 0.2, 0.26, 0.44, at(Math.floor(lampRoll * 7)), Math.floor(lampRoll * 9));
        for (const side of [-0.3, 0.3]) if (lampRoll < 0.3 + fair) lamp(ground, x + side * across, 0.5 + kindRoll * 0.12);
        ctx.restore();
      }
      // Strings of lamps from frame to frame
      if (fair > 0.35) for (const { x, axle } of spots) {
        const dot = (t: number): Dot => [x + t * across, axle + Math.sin(t * Math.PI) * 0.3];
        pen.stroke(withAlpha(night ? pale : ink, 0.7), 0.012, (c) => {
          for (let i = 0; i <= 14; i++) c.lineTo(...dot(i / 14));
        });
        for (let i = 1; i < 12; i++) {
          const [lx, ly] = dot(i / 12);
          pen.ball(light(look, i % 2 ? gold : at(i), 0.35), lx, ly + 0.03, 0.022, 0.03, 0, 0.008);
        }
      }

      const hullAt = (col: number, side: number, r: number) => at(col * 2 + side + r * 7 + Math.floor(hueRoll * 9));
      // The ways of the boats
      for (const { x, axle, col } of spots) for (const side of [0, 1]) {
        const turn = turnOf(row, col, side);
        const way = turn > 0 ? 1 : -1;
        const start = Math.PI / 2 - turn;
        const long = clamp(Math.abs(turn) * 1.75, 1.15, 3.7);
        const color = hullAt(col, side, row);
        const ribbon = (width: number, off: number, to: number) => (c: Ctx) => {
          for (const edge of [1, -1]) for (let i = 0; i <= 30; i++) {
            const t = (edge > 0 ? i : 30 - i) / 30;
            const angle = start + way * long * to * t;
            const r = 1.04 + off * (1 - t * 0.7) + edge * width * (1 - t) ** 0.8;
            c.lineTo(x + Math.cos(angle) * r, axle + Math.sin(angle) * r);
          }
          c.closePath();
        };
        pen.form(light(look, color, night ? 0.1 : 0.3), ribbon(0.105, 0, 1), 0.008);
        pen.form(light(look, color, 0.72), ribbon(0.026, 0.03, 0.9), 0);
      }
      // Frames
      for (const { x, axle, col } of spots) {
        const paint = at(col + row * 2 + 2);
        for (const s of [-1, 1]) {
          const [top, foot]: [Dot, Dot] = [[x + s * 0.03, axle], [x + s * 0.44, floor + ridge(row, x + s * 0.44) + 0.05]];
          pen.limb(steel, [top, foot], [0.034, 0.044]);
          for (let i = 1; i < 9; i++) {
            const [a, b] = [between(top, foot, i / 9), between(top, foot, (i + 0.45) / 9)];
            pen.facet(paint, [a[0] - 0.033, a[1] + s * 0.012], [a[0] + 0.033, a[1] - s * 0.012], [b[0] + 0.034, b[1] - s * 0.012], [b[0] - 0.034, b[1] + s * 0.012]);
          }
          pen.box(deep(look, paint, 0.2), foot[0] - 0.09, foot[1] - 0.03, 0.18, 0.06, 0.02);
        }
        pen.limb(steel, [[x - 0.32, axle + HIGH * 0.72], [x + 0.32, axle + HIGH * 0.72]], [0.022, 0.022]);
      }
      // Boats
      for (const { x, axle, col } of spots) {
        if (Math.abs(x) > halfX + 1.5) continue;
        for (const side of [0, 1]) {
          const turn = turnOf(row, col, side);
          const upside = Math.abs(turn) > 2;
          const serial = col * 2 + side + row * 7;
          const crew = upside ? UPSIDE_DOWN : order[wrapIndex(serial, order.length)];
          const hue = serial + Math.floor(hueRoll * 9);
          const hull = at(hue);
          const paint = distinct(hull, [light(look, at(hue + 1), 0.4), pale], 90);
          pen.at(x, axle, 1, (spot) => {
            for (const s of [-1, 1]) {
              const end: Dot = [s * HALF * 0.86 * boatSize, ROD - 0.06];
              spot.cord(steel, 0.026, (c) => {
                c.moveTo(0, 0);
                c.lineTo(...end);
              }, 0.011);
            }
            spot.at(0, ROD, boatSize, (p) => {
              const boat: Boat = {
                pen: p,
                look,
                hull,
                paint,
                trim: at(hue + 2),
                gold,
                tones: [at(hue + 3), at(hue + 4), at(hue + 1)],
                wind: turn > 0 ? 1 : -1,
                person: (k, px, py, pose, change = {}, extra = {}, size = 0.6) => {
                  const wear: Wear = { ...wearOf(look, crowdAt(row, col * 2 + side, k), hill(row), clothes), ...change };
                  p.at(px, py, size * (wear.child ? 0.8 : 1), (q) => drawPerson(q, wear, pose, extra), 0, false, 0.022);
                },
              };
              CREWS[crew](boat);
              hullOf(boat, wrapIndex(serial * 3 + Math.floor(hueRoll * 8), HULLS));
            });
          }, -turn);
        }
        const paint = at(col + row * 2 + 2);
        for (let i = 0; i < 8; i++) pen.disc(gold, x + Math.cos(i * 0.785) * 0.085, axle + Math.sin(i * 0.785) * 0.085, 0.026);
        pen.ball(paint, x, axle, 0.08);
        pen.ball(gold, x, axle, 0.032);
      }
      // Those who wait
      for (const { x, col } of spots) for (let k = 0; k < 3; k++) {
        const [come, where, how] = rolls(cellAt(row, col, 7 + k), 3);
        const px = x + across * (0.5 + (k - 1) * 0.17 + (where - 0.5) * 0.05);
        // Nobody stands where a boat of the next row hangs upside down
        const under = Math.round((px - shiftOf(row + 1)) / across);
        const taken = Math.abs(turnOf(row + 1, under, 0)) > 2 && Math.abs(px - shiftOf(row + 1) - under * across) < 0.66;
        const wear: Wear = { ...wearOf(look, crowdAt(row, col, 20 + k), hill(row + 1), clothes), child: k === 1 };
        const poses: readonly Pose[] = [
          { ...STAND, hands: [[-0.14, -0.46], [0.24, -0.98]], face: 0.4, nod: -0.12, mood: 'laugh' },
          { ...STAND, hands: [[-0.16, -0.52], [0.16, -0.52]], face: -0.5, nod: 0.16, mood: 'open' },
          { ...STAND, hands: [[-0.25, -0.96], [0.14, -0.46]], face: -0.4, mood: 'laugh' },
        ];
        if (come < fair * 0.85 && !taken) pen.at(px, floor + ridge(row, px) + 0.1 + k * 0.015, 0.46 * (wear.child ? 0.76 : 1), (p) => drawPerson(p, wear, poses[Math.floor(how * 3)]), 0, false, 0.03);
      }
    }
    ctx.restore();
  },
};
