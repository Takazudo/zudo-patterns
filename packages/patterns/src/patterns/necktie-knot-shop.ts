import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tieSize', label: 'Tie Width', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knots', label: 'Knots (hanging to tangled)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Ties ─────────

interface Tie {
  ground: string;
  mark: string;
  second: string;
  kind: number;
}

const PRINTS = 16;

/** One repeat of a print. x runs along the tie, the edges are at y = -1 and 1. */
function printOne(p: Pen, { mark, second, kind }: Tie, i: number) {
  const odd = i % 2 !== 0;
  if (kind === 0) {
    p.facet(mark, [-0.6, 1.1], [0.1, 1.1], [0.9, -1.1], [0.2, -1.1]);
    p.line(second, 0.12, [0.5, 1.1], [1.3, -1.1]);
  } else if (kind === 1) for (const [x, y] of [[-0.38, -0.5], [0.38, 0], [-0.38, 0.5]]) p.disc(odd ? mark : second, x, y, 0.25);
  else if (kind === 2) {
    p.facet(mark, [0, -0.85], [0.68, 0], [0, 0.85], [-0.68, 0]);
    p.facet(second, [0, -0.4], [0.32, 0], [0, 0.4], [-0.32, 0]);
  } else if (kind === 3) p.stroke(odd ? second : mark, 0.32, (c) => {
    for (let k = 0; k <= 4; k++) c.lineTo(k % 2 ? 0.45 : -0.35, -1.1 + k * 0.55);
  });
  else if (kind === 4) for (let k = 0; k < 4; k++) p.flat((k + i) % 2 ? mark : second, (k % 2) * 0.75 - 0.75, -1 + k * 0.5, 0.75, 0.5);
  else if (kind === 5) for (const [y, color] of [[-0.55, mark], [0, second], [0.55, mark]] as const) p.stroke(color, 0.2, (c) => {
    c.moveTo(-0.78, y);
    c.bezierCurveTo(-0.4, y - 0.5, 0.4, y + 0.5, 0.78, y);
  });
  else if (kind === 6) for (const y of [-0.6, 0, 0.6]) p.facet(y ? mark : second, [-0.5, y - 0.27], [0.45, y], [-0.5, y + 0.27]);
  else if (kind === 7) {
    p.arc(mark, 0.2, 0, odd ? 0.3 : -0.3, 0.42, 0, TAU);
    p.disc(second, 0, odd ? 0.3 : -0.3, 0.17);
    p.disc(mark, 0, odd ? -0.65 : 0.65, 0.13);
  } else if (kind === 8) {
    p.disc(mark, -0.1, 0, 0.5, 0.38);
    p.facet(mark, [0.25, 0], [0.7, -0.42], [0.7, 0.42]);
    p.disc(second, -0.32, -0.08, 0.1);
  } else if (kind === 9) {
    p.line(second, 0.12, [-0.8, 0], [0.8, 0]);
    for (const s of [-1, 1]) p.disc(mark, 0, s * 0.42, 0.42, 0.2, s * -0.8);
  } else if (kind === 10) {
    p.flat(mark, -0.8, -0.62, 1.6, 0.34);
    p.flat(second, -0.8, -0.1, 1.6, 0.2);
    p.flat(mark, -0.8, 0.28, 1.6, 0.34);
  } else if (kind === 11) {
    p.line(mark, 0.3, [-0.42, 0], [0.42, 0]);
    p.line(mark, 0.3, [0, -0.5], [0, 0.5]);
    for (const s of [-1, 1]) p.disc(second, 0.72, s * 0.62, 0.14);
  } else if (kind === 12) for (const s of [-1, 1]) p.form(s > 0 ? mark : second, (c) => {
    c.moveTo(-0.5, s * 0.42);
    c.quadraticCurveTo(0.2, s * 0.42 - 0.62, 0.42, s * 0.42);
    c.quadraticCurveTo(0.2, s * 0.42 + 0.62, -0.5, s * 0.42);
  }, 0);
  else if (kind === 13) {
    p.flat(mark, -0.45, -1.1, 0.55, 2.2);
    p.flat(second, 0.35, -1.1, 0.16, 2.2);
  } else if (kind === 14) for (const y of [-0.66, 0, 0.66]) {
    p.disc(mark, -0.2, y + (odd ? 0.33 : 0), 0.5, 0.31);
    p.disc(second, -0.36, y + (odd ? 0.33 : 0), 0.3, 0.17);
  } else {
    for (let k = 0; k < 5; k++) p.disc(mark, ...polar(0.36, k * 1.257, 0, odd ? 0.25 : -0.25), 0.25);
    p.disc(second, 0, odd ? 0.25 : -0.25, 0.2);
  }
}

interface Way {
  /** Position, heading and length so far */
  spots: readonly { x: number; y: number; turn: number; at: number }[];
  long: number;
}

function wayOf(points: readonly Dot[]): Way {
  let long = 0;
  const lengths = points.map(([x, y], i) => (i ? (long += Math.hypot(x - points[i - 1][0], y - points[i - 1][1])) : 0));
  const spots = points.map(([x, y], i) => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
    return { x, y, turn: Math.atan2(b[1] - a[1], b[0] - a[0]), at: lengths[i] };
  });
  return { spots, long };
}

const smooth = (points: readonly Dot[], steps = 10): Dot[] => sampleLimb(points, points.map(() => 1), steps).map(([x, y]) => [x, y]);

/** Draws a tie along its way, or only a part of it that lies on top. */
function ribbon(pen: Pen, way: Way, half: number, tie: Tie, from = 0, to = way.long, pointed = false) {
  const part = way.spots.filter(({ at }) => at >= from - 0.001 && at <= to + 0.001);
  if (part.length < 2) return;
  const whole = from <= 0 && to >= way.long;
  const wide = (at: number) => half * (pointed ? mix(0.62, 1.12, clamp(at / way.long)) : 1);
  const edge = (side: number) => part.map(({ x, y, turn, at }): Dot => [x - Math.sin(turn) * wide(at) * side, y + Math.cos(turn) * wide(at) * side]);
  const [left, right] = [edge(-1), edge(1)];
  const end = part[part.length - 1];
  const tip: Dot[] = whole && pointed ? [[end.x + Math.cos(end.turn) * half * 1.15, end.y + Math.sin(end.turn) * half * 1.15]] : [];
  const trace = (c: Ctx) => {
    for (const dot of [...left, ...tip, ...[...right].reverse()]) c.lineTo(...dot);
    c.closePath();
  };
  const dark = deep(pen.look, tie.ground, 0.72);
  if (whole) pen.form(tie.ground, trace);
  else {
    for (const side of [left, right]) pen.line(dark, pen.rim * 1.15, ...side);
    pen.form(tie.ground, trace, 0);
  }
  if (pen.pixel * half > 3.4) pen.clip(trace, () => {
    const step = half * 1.55;
    for (let i = Math.floor(from / step); i * step <= to + half * 1.6; i++) {
      const at = i * step;
      const next = way.spots.findIndex((spot) => spot.at >= at);
      const spot = next < 0 ? end : way.spots[next];
      const over = at - spot.at;
      pen.at(spot.x + Math.cos(spot.turn) * over, spot.y + Math.sin(spot.turn) * over, wide(Math.min(at, way.long)), (p) => printOne(p, tie, i), spot.turn, false, 0);
    }
  });
  for (const s of [-1, 1]) if (pen.pixel * half > 7) pen.line(withAlpha(s < 0 ? pen.look.pale : pen.look.ink, 0.25), half * 0.16, ...part.map(({ x, y, turn, at }): Dot => [x - Math.sin(turn) * wide(at) * 0.84 * s, y + Math.cos(turn) * wide(at) * 0.84 * s]));
}

interface Strand {
  way: Way;
  half: number;
  tie: Tie;
  pointed?: boolean;
}

/** Ties that go over and under each other in turn, their own loops included */
function weave(pen: Pen, strands: readonly Strand[]) {
  for (const { way, half, tie, pointed } of strands) ribbon(pen, way, half, tie, 0, way.long, pointed);
  const visits: { strand: number; at: number; mate: number; wide: number }[] = [];
  strands.forEach((a, i) => strands.forEach((b, j) => {
    if (j < i) return;
    for (let m = 0; m < a.way.spots.length - 1; m++) for (let n = i === j ? m + 3 : 0; n < b.way.spots.length - 1; n++) {
      const [p, q, r, s] = [a.way.spots[m], a.way.spots[m + 1], b.way.spots[n], b.way.spots[n + 1]];
      const cross = (q.x - p.x) * (s.y - r.y) - (q.y - p.y) * (s.x - r.x);
      if (Math.abs(cross) < 1e-9) continue;
      const t = ((r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x)) / cross;
      const u = ((r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x)) / cross;
      if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
      const wide = Math.min(2.4, 1.25 / Math.max(0.3, Math.abs(Math.sin(p.turn - r.turn))));
      const mate = visits.length;
      visits.push({ strand: i, at: mix(p.at, q.at, t), mate: mate + 1, wide }, { strand: j, at: mix(r.at, s.at, u), mate, wide });
    }
  }));
  const above = new Array<boolean | undefined>(visits.length).fill(undefined);
  strands.forEach((_, i) => {
    const along = visits.map((visit, k) => ({ ...visit, k })).filter(({ strand }) => strand === i).sort((a, b) => a.at - b.at);
    let up = i % 2 === 0;
    for (const { k, mate } of along) {
      if (above[k] === undefined) {
        above[k] = up;
        above[mate] = !up;
      }
      up = !above[k];
    }
  });
  visits.forEach(({ strand, at, wide }, k) => {
    const { way, half, tie, pointed } = strands[strand];
    if (above[k]) ribbon(pen, way, half, tie, Math.max(0.0001, at - half * wide), Math.min(way.long - 0.0001, at + half * wide), pointed);
  });
}

/** A knot with an odd number of crossings. Both ends hang from the rail above. */
function knotWay(crossings: number, radius: number, x: number, y: number, top: number): Way {
  const points: Dot[] = [];
  const gap = 0.2;
  const n = crossings * 22;
  for (let i = 0; i <= n; i++) {
    const t = mix(gap, 2 * TAU - gap, i / n);
    const r = (radius * (2 + Math.cos((crossings * t) / 2))) / 3;
    points.push(polar(r, t - Math.PI / 2, x, y));
  }
  const [a, b] = [points[0], points[points.length - 1]];
  const tail = (from: Dot, side: number) => smooth([[x + side * 0.14, top], [x + side * 0.12, mix(top, from[1], 0.5)], from], 8).slice(0, -1);
  const left = a[0] < x ? -1 : 1;
  return wayOf([...tail(a, left), ...points, ...tail(b, -left).reverse()]);
}

// ── The shop ─────────

interface Shop {
  pen: Pen;
  look: Look;
  half: number;
  tie: (k: number) => Tie;
  tones: readonly string[];
  wood: string;
  gold: string;
  person: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
  here: (k: number) => boolean;
}

/** A knotted tie that somebody wears. The knot is at the origin. */
const worn = (tie: Tie, long = 0.26, half = 0.034) => (p: Pen) => {
  ribbon(p, wayOf(smooth([[0, 0.03], [0.004, long * 0.5], [0, long]], 4)), half, tie, 0, undefined, true);
  p.poly(tie.ground, [[-0.034, 0.002], [0.034, 0.002], [0.02, 0.055], [-0.02, 0.055]]);
};

const bow = (p: Pen, tie: Tie, x: number, y: number, size: number) => p.at(x, y, size, (q) => {
  for (const s of [-1, 1]) {
    const wing = (c: Ctx) => {
      c.moveTo(0, -0.12);
      c.bezierCurveTo(s * 0.3, -0.42, s * 0.8, -0.5, s, -0.4);
      c.quadraticCurveTo(s * 0.86, 0, s, 0.4);
      c.bezierCurveTo(s * 0.8, 0.5, s * 0.3, 0.42, 0, 0.12);
    };
    q.form(tie.ground, wing);
    q.clip(wing, () => {
      for (const at of [0.3, 0.8]) q.at(s * at, 0, 0.42, (r) => printOne(r, tie, at > 0.5 ? 1 : 0), 0, false, 0);
    });
  }
  q.box(tie.second, -0.15, -0.19, 0.3, 0.38, 0.09);
}, 0, false, Math.max(0.05, p.rim / size));

type Group = (shop: Shop, x: number, wild: number) => void;

/** What hangs from the rail at y = 0 */
const GROUPS: readonly Group[] = [
  ({ pen, half, tie }, x) => {
    for (const [k, dx, long] of [[0, -0.24, 0.72], [1, 0, 0.9], [2, 0.24, 0.62]]) {
      ribbon(pen, wayOf(smooth([[x + dx - half * 0.5, 0.42], [x + dx - half * 0.4, 0.1], [x + dx, -0.02]], 6)), half * 0.7, tie(k));
      ribbon(pen, wayOf(smooth([[x + dx, -0.03], [x + dx + 0.012, long * 0.5], [x + dx, long]], 8)), half, tie(k), 0, undefined, true);
    }
  },
  ({ pen, half, tie }, x, wild) => {
    // One tie, tied for good
    const crossings = wild < 0.4 ? 3 : wild < 0.75 ? 5 : 7;
    weave(pen, [{ way: knotWay(crossings, 0.35, x, 0.6, -0.02), half: half * (crossings > 5 ? 0.62 : crossings > 3 ? 0.76 : 0.94), tie: tie(3) }]);
  },
  ({ pen, half, tie }, x, wild) => {
    // A plait of three
    const turns = 0.9 + wild * 0.5;
    weave(pen, [0, 1, 2].map((k) => {
      const points: Dot[] = [];
      for (let i = 0; i <= 40; i++) {
        const t = i / 40;
        points.push([x + Math.sin((t * turns + k / 3) * TAU) * 0.2, mix(-0.02, 0.98 - k * 0.05, t)]);
      }
      return { way: wayOf(points), half: half * 0.74, tie: tie(k + 4), pointed: true };
    }));
  },
  ({ pen, half, tie }, x) => {
    // Two loops that hold each other
    const loop = (dx: number, top: number, low: number, wide: number) => wayOf(smooth([[x + dx - 0.1, top], [x + dx - wide, mix(top, low, 0.55)], [x + dx, low], [x + dx + wide, mix(top, low, 0.55)], [x + dx + 0.1, top]], 12));
    weave(pen, [
      { way: loop(-0.13, -0.02, 0.72, 0.24), half: half * 0.8, tie: tie(7) },
      { way: loop(0.13, -0.02, 0.6, 0.22), half: half * 0.8, tie: tie(8) },
    ]);
  },
  ({ pen, look, half, tie, gold }, x) => {
    // Nobody minds the snake
    const skin: Tie = { ground: near(look, 130, 0.48), mark: near(look, 60, 0.76), second: look.ink, kind: 2 };
    ribbon(pen, wayOf(smooth([[x + 0.3, -0.03], [x + 0.32, 0.4], [x + 0.26, 0.7]], 10)), half * 0.8, tie(9), 0, undefined, true);
    const body = wayOf(smooth([[x - 0.34, 0.5], [x - 0.36, 0.2], [x - 0.27, -0.09], [x - 0.15, 0.2], [x - 0.12, 0.62], [x + 0.06, 0.74], [x + 0.14, 0.42], [x + 0.02, 0.24], [x - 0.02, 0.44]], 9));
    weave(pen, [{ way: body, half: half * 0.62, tie: skin }]);
    pen.limb(skin.ground, [[x - 0.34, 0.48], [x - 0.33, 0.62], [x - 0.27, 0.7]], [half * 0.58, half * 0.36, 0.006]);
    pen.at(x - 0.02, 0.5, 1, (p) => {
      p.line(near(look, 5, 0.52), 0.014, [0, 0.07], [0, 0.17], [-0.025, 0.21]);
      p.line(near(look, 5, 0.52), 0.014, [0, 0.17], [0.025, 0.21]);
      p.blob(skin.ground, [[-0.06, -0.08], [-0.095, 0.03], [-0.04, 0.11], [0.04, 0.11], [0.095, 0.03], [0.06, -0.08]]);
      for (const s of [-1, 1]) {
        p.ball(gold, s * 0.045, 0.0, 0.024);
        p.disc(look.ink, s * 0.045, 0.004, 0.009, 0.018);
      }
    });
  },
];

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

function drawers({ pen, look, wood, gold, tie }: Shop, x: number, wide: number, floors: number) {
  const h = 0.17;
  pen.box(wood, x - wide / 2, -floors * h - 0.03, wide, floors * h + 0.03, 0.02);
  for (let j = 0; j < floors; j++) for (let i = 0; i < 2; i++) {
    const [dx, dy] = [x - wide / 2 + 0.02 + (i * (wide - 0.02)) / 2, -floors * h + j * h];
    const open = (i + j * 3) % 4 === 1;
    if (open) for (let k = 0; k < 3; k++) {
      const { ground, second } = tie(10 + k);
      pen.ball(ground, dx + 0.05 + k * 0.072, dy + 0.02, 0.042);
      pen.arc(second, 0.012, dx + 0.05 + k * 0.072, dy + 0.02, 0.018, 0, 5);
    }
    pen.box(light(look, wood, open ? 0.32 : 0.16), dx, dy + (open ? 0.045 : 0.012), wide / 2 - 0.03, h - (open ? 0.05 : 0.03), 0.012);
    pen.ball(gold, dx + wide / 4 - 0.015, dy + h * 0.56, 0.015);
  }
}

function mirror({ pen, look, gold }: Shop, x: number, high: number, wide: number) {
  const glass = light(look, near(look, 205, 0.66), 0.4);
  for (const s of [-1, 1]) pen.line(gold, 0.03, [x + s * wide * 0.6, 0], [x + s * wide * 0.3, -high * 0.5]);
  pen.ball(gold, x, -high * 0.56, wide * 0.62, high * 0.46);
  pen.ball(glass, x, -high * 0.56, wide * 0.5, high * 0.4);
  pen.line(look.pale, 0.02, [x - wide * 0.26, -high * 0.5], [x + wide * 0.05, -high * 0.8]);
}

type Scene = (shop: Shop) => void;

const SCENES: readonly Scene[] = [
  ({ pen, person, half, tie }) => {
    // He has tied the whole shop
    person(0, 0, 0, { ...STAND, hands: [[-0.3, -0.62], [0.3, -0.62]], face: 0, arms: [1, -1], mood: 'wow' }, { cloth: 0 });
    for (const [k, y, w] of [[0, -0.22, 0.21], [1, -0.35, 0.23], [2, -0.48, 0.21]]) ribbon(pen, wayOf(smooth([[-0.5 - k * 0.08, y + 0.12], [-w, y + 0.05], [0, y - 0.03], [w, y + 0.03], [0.5 + k * 0.06, y - 0.1]], 8)), half * 0.72, tie(k + 1));
    weave(pen, [{ way: wayOf(smooth([[-0.56, -0.02], [-0.2, -0.3], [0.16, -0.5], [0.28, -0.3], [0, -0.16], [-0.27, -0.32], [-0.14, -0.52], [0.24, -0.26], [0.58, -0.02]], 9)), half: half * 0.7, tie: tie(5) }]);
  },
  (shop) => {
    // A very long man, a very short tie
    const { person, here, tie, tones, look } = shop;
    person(0, 0.1, 0, { hip: [0, -0.55], neck: [0, -0.96], hands: [[-0.13, -0.56], [0.13, -0.56]], feet: [[-0.05, 0], [0.05, 0]], face: -0.3, nod: 0.12, mood: 'calm' }, { cut: 'trousers', style: 8, beard: 0, build: 0.94, cloth: 0, hat: 'none' }, { chest: worn(tie(1), 0.085, 0.036) }, 1.2);
    person(1, -0.36, 0, { ...STAND, hands: [[-0.16, -0.5], [0.28, -0.78]], face: 0.7, nod: -0.24, arms: [1, -1], mood: 'open' }, { cut: 'dress', apron: tones[0], hair: lerpColor(look.ink, look.pale, 0.8), style: 2, beard: 0 });
    if (here(2)) drawers(shop, 0.58, 0.42, 2);
  },
  (shop) => {
    // The giraffe and the measure of patience
    const { pen, look, tie, person, here, wood } = shop;
    const coat = near(look, 42, 0.74);
    const spot = near(look, 26, 0.44);
    const neck: Dot[] = [[0.12, -0.42], [0.2, -0.8], [0.22, -1.2]];
    for (const [x, tone] of [[-0.2, 1], [0.16, 1], [-0.12, 0], [0.24, 0]]) pen.limb(tone ? deep(look, coat, 0.2) : coat, [[x, -0.4], [x + 0.01, -0.02]], [0.045, 0.03]);
    const trunk = (c: Ctx) => traceSmooth(c, [[-0.3, -0.42], [-0.18, -0.6], [0.14, -0.62], [0.28, -0.46], [0.18, -0.32], [-0.2, -0.3]]);
    pen.form(coat, trunk);
    pen.limb(coat, neck, [0.105, 0.075, 0.06]);
    for (const [x, y, r] of [[-0.18, -0.46, 0.055], [-0.05, -0.53, 0.05], [0.0, -0.4, 0.05], [0.12, -0.5, 0.05], [0.15, -0.68, 0.036], [0.215, -0.79, 0.032], [0.18, -0.9, 0.03], [0.24, -1.0, 0.028]]) pen.blob(spot, [[x - r, y], [x, y - r * 0.9], [x + r, y - r * 0.2], [x + r * 0.4, y + r]], 0);
    pen.at(0.23, -1.24, 1, (p) => {
      for (const s of [-0.035, 0.04]) {
        p.line(coat, 0.024, [s, -0.04], [s * 1.3, -0.13]);
        p.ball(spot, s * 1.3, -0.14, 0.02);
      }
      p.limb(coat, [[-0.05, -0.02], [-0.15, -0.045]], [0.028, 0.012]);
      p.blob(coat, [[-0.07, -0.04], [0.04, -0.08], [0.16, 0.0], [0.15, 0.07], [0.02, 0.07], [-0.07, 0.05]]);
      p.ball(light(look, coat, 0.5), 0.13, 0.035, 0.055, 0.045);
      p.disc(look.ink, 0.15, 0.02, 0.009);
      p.disc(look.ink, 0.03, -0.015, 0.014);
      p.line(look.ink, 0.01, [0.09, 0.06], [0.15, 0.062]);
    });
    pen.at(0.2, -1.06, 1, worn(tie(2), 0.66, 0.055), 0.08);
    // The tape, without a number
    pen.stroke(near(look, 58, 0.84), 0.036, (c) => {
      c.moveTo(0.08, -1.12);
      c.quadraticCurveTo(0.02, -0.8, -0.06, -0.62);
      c.quadraticCurveTo(-0.3, -0.7, -0.36, -0.3);
    });
    for (let i = 0; i < 9; i++) pen.line(look.ink, 0.007, [0.055 - i * 0.012, -1.06 + i * 0.05], [0.078 - i * 0.012, -1.055 + i * 0.05]);
    if (here(0)) {
      for (const s of [-1, 1]) pen.line(wood, 0.026, [-0.46 + s * 0.07, 0], [-0.46 + s * 0.05, -0.36]);
      for (const y of [-0.08, -0.2, -0.32]) pen.line(wood, 0.024, [-0.52, y], [-0.4, y]);
      person(0, -0.46, -0.33, { ...STAND, hands: [[-0.14, -0.46], [0.27, -0.72]], face: 0.7, nod: -0.16, arms: [1, -1], mood: 'laugh' }, { specs: true }, {}, 0.8);
    }
  },
  (shop) => {
    // A mouse with a bow, and a good look at it
    const { pen, look, tie } = shop;
    drawers(shop, 0, 0.62, 3);
    const fur = lerpColor(look.ink, look.pale, 0.62);
    pen.at(-0.12, -0.54, 1.25, (p) => {
      p.stroke(near(look, 10, 0.68), 0.018, (c) => {
        c.moveTo(-0.08, -0.03);
        c.bezierCurveTo(-0.24, 0.02, -0.2, -0.16, -0.27, -0.14);
      });
      p.blob(fur, [[-0.11, 0], [-0.08, -0.17], [0.07, -0.17], [0.1, 0]]);
      for (const s of [-1, 1]) {
        p.ball(near(look, 10, 0.4), s * 0.045, 0, 0.04, 0.02);
        p.ball(fur, s * 0.095, -0.37, 0.075);
        p.ball(near(look, 10, 0.7), s * 0.095, -0.365, 0.046);
      }
      p.blob(fur, [[-0.1, -0.29], [0, -0.35], [0.1, -0.28], [0.06, -0.18], [0.02, -0.16], [-0.06, -0.18]]);
      for (const s of [-1, 1]) {
        p.disc(look.ink, 0.01 + s * 0.04, -0.265, 0.014);
        p.line(look.ink, 0.006, [0.02 + s * 0.02, -0.21], [0.02 + s * 0.13, -0.215]);
      }
      p.disc(near(look, 355, 0.55), 0.02, -0.215, 0.018);
      bow(p, tie(0), 0, -0.145, 0.13);
      p.limb(fur, [[0.07, -0.13], [0.12, -0.1], [0.06, -0.08]], [0.02, 0.018, 0.018]);
    });
    pen.at(0.2, -0.54, 1, (p) => mirror({ ...shop, pen: p }, 0, 0.52, 0.28));
  },
  ({ pen, person, half, tie, look, tones }) => {
    // The seller does it with his eyes closed
    person(0, -0.25, 0, { ...STAND, hands: [[0.22, -0.72], [0.28, -0.6]], face: 0.8, arms: [-1, -1], mood: 'closed' }, { hat: 'none', style: 6, beard: 1, cut: 'trousers', apron: deep(look, tones[1 % tones.length], 0.2) });
    person(1, 0.26, 0, { ...STAND, hands: [[-0.1, -0.46], [0.15, -0.44]], face: -0.7, nod: 0.1, mood: 'puff' }, { cloth: 0 });
    weave(pen, [{ way: wayOf(smooth([[0.18, -0.69], [0.06, -0.52], [-0.05, -0.62], [0.05, -0.76], [0.14, -0.62], [0.06, -0.42], [0.07, -0.2], [0.05, -0.06]], 10)), half: half * 0.55, tie: tie(2), pointed: true }]);
  },
  (shop) => {
    // Third stage, in front of the glass
    const { person, pen, half, tie } = shop;
    mirror(shop, 0.36, 1.02, 0.44);
    person(0, -0.14, 0, { ...STAND, hands: [[-0.07, -0.58], [0.1, -0.68]], face: 0.4, arms: [1, -1], nod: 0.1, mood: 'tongue' }, { cut: 'skirt', cloth: 0 });
    weave(pen, [{ way: wayOf(smooth([[-0.23, -0.67], [-0.12, -0.56], [0.0, -0.44], [-0.08, -0.34], [-0.2, -0.42], [-0.1, -0.52], [-0.04, -0.4], [-0.09, -0.1]], 10)), half: half * 0.55, tie: tie(6), pointed: true }]);
  },
  ({ pen, person, here, half, tie }) => {
    // Pull!
    const pull: Pose = { hip: [-0.08, -0.4], neck: [-0.17, -0.68], hands: [[0.13, -0.6], [0.18, -0.56]], feet: [[-0.02, 0], [0.2, 0]], face: 0.8, arms: [-1, -1], legs: [-1, -1], mood: 'puff' };
    person(0, -0.44, 0, pull);
    person(1, 0.44, 0, flipped({ ...pull, mood: 'laugh' }));
    const wave = (s: number): Way => wayOf(smooth([[-0.3, -0.5 + s * 0.02], [-0.16, -0.5 + s * 0.11], [0, -0.5 - s * 0.1], [0.16, -0.5 + s * 0.11], [0.3, -0.5 + s * 0.02]], 10));
    weave(pen, [{ way: wave(1), half: half * 0.62, tie: tie(0) }, { way: wave(-1), half: half * 0.62, tie: tie(3) }]);
    if (here(2)) person(2, 0, -0.02, { ...STAND, hands: [[-0.1, -0.24], [0.1, -0.24]], hip: [0, -0.15], neck: [0, -0.4], feet: [[-0.12, 0], [0.12, 0]], legs: [1, -1], mood: 'wow' }, { child: true });
  },
  ({ pen, person, here, look, tie, gold }) => {
    // The dog is going to the office
    const coat = near(look, 28, 0.6);
    const dark = deep(look, coat, 0.4);
    pen.at(0.14, 0, 1.15, (p) => {
      p.limb(coat, [[-0.16, -0.08], [-0.27, -0.14], [-0.28, -0.26]], [0.03, 0.026, 0.016]);
      p.blob(coat, [[-0.2, 0], [-0.17, -0.2], [-0.04, -0.42], [0.09, -0.42], [0.12, -0.2], [0.13, 0]]);
      for (const x of [0.02, 0.11]) p.limb(coat, [[x, -0.2], [x + 0.01, -0.02]], [0.04, 0.036]);
      p.ball(coat, 0.04, -0.52, 0.135, 0.12);
      p.ball(light(look, coat, 0.6), 0.1, -0.475, 0.075, 0.06);
      p.disc(look.ink, 0.135, -0.505, 0.026, 0.02);
      for (const [x, s] of [[-0.02, 1], [0.1, 1]]) p.disc(look.ink, x, -0.55, 0.015 * s);
      p.limb(dark, [[-0.05, -0.61], [-0.13, -0.55], [-0.12, -0.42]], [0.034, 0.05, 0.034]);
      p.line(look.ink, 0.01, [0.13, -0.46], [0.07, -0.44]);
      p.at(0.05, -0.41, 1, worn(tie(4), 0.3, 0.05));
      p.box(dark, 0.17, -0.18, 0.24, 0.18, 0.025);
      p.box(gold, 0.27, -0.13, 0.04, 0.03, 0.008);
    });
    if (here(0)) person(0, -0.34, 0, { ...STAND, hands: [[-0.2, -0.7], [0.24, -0.42]], arms: [1, -1], face: 0.6, nod: 0.12, mood: 'laugh' }, { cut: 'dress' });
  },
  ({ pen, person, here, half, tie }) => {
    // All of these, please
    for (let k = 0; k < 5; k++) ribbon(pen, wayOf(smooth([[-0.24 + k * 0.05, -0.5], [-0.3 + k * 0.13, -0.26], [-0.34 + k * 0.16, -0.02 - (k % 2) * 0.05]], 7)), half * 0.64, tie(k), 0, undefined, true);
    person(0, -0.06, 0, { ...STAND, hands: [[0.12, -0.52], [0.16, -0.56]], face: 0.5, arms: [1, -1], mood: 'laugh' }, { cut: 'trousers', hat: 'beret' });
    for (let k = 0; k < 5; k++) ribbon(pen, wayOf(smooth([[-0.16 + k * 0.012, -0.57 - k * 0.012], [0.02 + k * 0.03, -0.6 - k * 0.02], [0.16 + k * 0.035, -0.5 - k * 0.02], [0.17 + k * 0.05, -0.2 - (k % 3) * 0.05]], 7)), half * 0.6, tie(k + 6), 0, undefined, true);
    if (here(1)) person(1, 0.52, 0, { ...STAND, hands: [[-0.26, -0.5], [0.15, -0.46]], arms: [1, -1], face: -0.7, mood: 'sour' });
  },
];

// scheme-mode: semantic — bg tints the walls, foregrounds are the ties
export const necktieKnotShop: PatternGenerator = {
  name: 'necktie-knot-shop',
  displayName: 'Necktie Knot Shop',
  description:
    'Broad printed ties hang, plait and knot over and under each other in a tie shop: a snake hangs among them, a customer has tied up everything, a very long man needs a very short one, a giraffe is measured and a mouse tries a bow.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tieSize = getParam(options, paramDefs, 'tieSize');
    const knots = getParam(options, paramDefs, 'knots');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 72);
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
    const [across, down] = [1.62, 1.86];
    /** From the floor to the rail */
    const RAIL = 1.5;

    const tones = single ? [0.5, 0.3, 0.7].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.54 : 0.48));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const clothes = tones.flatMap((color, i) => [toned(look, color, i % 2 ? 0.78 : 0.3), toned(look, color, i % 2 ? 0.3 : 0.78)]);
    const wood = near(look, 28, night ? 0.42 : 0.46);
    const gold = near(look, 44, 0.74);
    const reach = Math.ceil(halfX / across) + 1;
    const rows = Math.ceil(halfY / down) + 1;

    for (let row = -rows; row <= rows; row++) {
      const floor = (row + slideY) * down + 0.4;
      if (floor < -halfY - 0.4 || floor > halfY + 1.8) continue;
      const shift = (wrapIndex(row, 2) * 0.5 + slideX) * across;
      const hue = at(row + Math.floor(hueRoll * 6));
      const wall = night ? lerpColor(ink, hue, 0.2) : lerpColor(bg, hue, 0.2);
      const top = floor - down + 0.13;
      pen.flat(wall, -halfX - 0.1, top - 0.03, halfX * 2 + 0.2, down);
      const paper = night ? lerpColor(ink, hue, 0.29) : lerpColor(bg, hue, 0.31);
      const firstStripe = Math.floor((-halfX - 0.2 - shift) / 0.27);
      for (let i = firstStripe; i * 0.27 + shift < halfX + 0.2; i++) pen.flat(paper, i * 0.27 + shift, top, 0.135, down - 0.3);
      pen.flat(night ? lerpColor(ink, near(look, 28, 0.5), 0.3) : light(look, near(look, 30, 0.6), 0.42), -halfX - 0.1, floor - 0.16, halfX * 2 + 0.2, 0.32);
      pen.flat(light(look, wood, 0.2), -halfX - 0.1, floor - 0.19, halfX * 2 + 0.2, 0.035);

      const cells: { x: number; col: number }[] = [];
      for (let col = -reach; col <= reach; col++) {
        const x = col * across + shift;
        if (Math.abs(x) < halfX + 1.1) cells.push({ x, col });
      }
      const shopAt = (spot: Pen, col: number, side: number): Shop => ({
        pen: spot,
        look,
        half: 0.082 * tieSize,
        tie: (k) => {
          const roll = wrapIndex(col, 36) * 7 + row * 5 + side * 9 + k * 5 + Math.floor(hueRoll * 13);
          const ground = wrapIndex(roll, 7) === 3 ? pale : wrapIndex(roll, 9) === 5 ? lerpColor(ink, at(roll), 0.24) : at(roll);
          return {
            ground,
            mark: distinct(ground, [light(look, at(roll + 2), wrapIndex(roll, 2) ? 0.5 : 0), pale, ink], 110),
            second: distinct(ground, [at(roll + 1), pale, ink], 100),
            kind: wrapIndex(col * 5 + row * 3 + side * 7 + k * 3 + Math.floor(hueRoll * 16), PRINTS),
          };
        },
        tones: [at(col + row), at(col + row + 1), at(col + row + 2)],
        wood,
        gold,
        person: (k, px, py, pose, change = {}, extra = {}, size = 1) => {
          const wear: Wear = { ...wearOf(look, crowdAt(row, col, k), wall, clothes), ...change };
          const { ground, mark, second, kind } = shopAt(spot, col, 2).tie(k + 3);
          // Everybody has a tie by now
          const chest = extra.chest ?? (pose.back || wear.apron || wear.cloth === 0 ? undefined : worn({ ground, mark, second, kind }, 0.24, 0.036));
          soft(spot, px, py + 0.005, 0.17, 0.03);
          spot.at(px, py, 0.92 * size * (wear.child ? 0.78 : 1), (p) => drawPerson(p, wear, pose, { ...extra, chest }), 0, false, 0.016);
        },
        here: (k) => cellAt(row, col, k + 5)() < customers,
      });

      // Rail with its brackets
      const rail = floor - RAIL;
      for (const { x } of cells) for (const dx of [-0.405, 0.405]) pen.box(deep(look, wood, 0.2), x + dx - 0.02, rail - 0.16, 0.04, 0.15, 0.01);
      pen.flat(deep(look, wood, 0.72), -halfX - 0.1, rail - 0.037, halfX * 2 + 0.2, 0.074);
      pen.flat(gold, -halfX - 0.1, rail - 0.026, halfX * 2 + 0.2, 0.052);
      for (const { x, col } of cells) for (const side of [0, 1]) {
        const [kindRoll, wild, knotRoll] = rolls(cellAt(row, col, side + 1), 3);
        const slot = wrapIndex(col * 2 + side + row * 3, 9);
        const kind = slot === 4 ? 4 : knotRoll < knots ? 1 + wrapIndex(col * 2 + side + Math.floor(kindRoll * 1.6), 3) : 0;
        pen.at(x + (side - 0.5) * 0.81, rail, 1, (p) => GROUPS[kind](shopAt(p, col, side), 0, clamp(wild * 0.5 + knots * 0.55)));
      }
      // Customers
      for (const { x, col } of cells) {
        const flip = cellAt(row, col, 4)() < 0.5;
        pen.at(x, floor, 1, (p) => SCENES[order[wrapIndex(col + row * 4, SCENES.length)]](shopAt(p, col, 2)), 0, flip);
      }
    }
    ctx.restore();
  },
};
