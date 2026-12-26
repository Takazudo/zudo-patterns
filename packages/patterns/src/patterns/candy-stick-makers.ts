import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ropeSize', label: 'Rope Thickness', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripes', label: 'Stripes (few to many)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'makers', label: 'Makers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Sugar ─────────

interface Sugar {
  base: string;
  /** Colour, start and width of each stripe in one turn of the twist */
  bands: readonly (readonly [string, number, number])[];
  /** Length of a turn, in half widths of the rope */
  pitch: number;
  core: string;
}

/** A soft rope with stripes that wind around it. */
function rope(pen: Pen, sugar: Sugar, points: readonly Dot[], widths: readonly number[], fine = 12) {
  const spots = sampleLimb(points, widths, fine);
  const last = spots.length - 1;
  const { look, pixel } = pen;
  const thick = Math.max(...widths);
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  // How far the twist has come at each spot. Thin rope has more turns.
  let sum = 0;
  const wound = spots.map(([x, y, w], i) => (i ? (sum += Math.hypot(x - spots[i - 1][0], y - spots[i - 1][1]) / ((w + spots[i - 1][2]) / 2) / sugar.pitch) : 0));
  const side = (v: number, more = 0) => spots.map(([x, y, w], i): Dot => [x - Math.sin(heading[i]) * (w + more) * v, y + Math.cos(heading[i]) * (w + more) * v]);
  const trace = (c: Ctx) => {
    for (const dot of side(-1)) c.lineTo(...dot);
    c.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
    for (const dot of side(1).reverse()) c.lineTo(...dot);
    c.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
    c.closePath();
  };
  pen.form(sugar.base, trace);
  let near1 = 0;
  const place = (at: number, v: number): Dot => {
    while (near1 < last - 1 && wound[near1 + 1] < at) near1++;
    while (near1 > 0 && wound[near1] > at) near1--;
    const t = (at - wound[near1]) / Math.max(1e-6, wound[near1 + 1] - wound[near1]);
    const [x, y] = between([spots[near1][0], spots[near1][1]], [spots[near1 + 1][0], spots[near1 + 1][1]], t);
    const w = mix(spots[near1][2], spots[near1 + 1][2], clamp(t));
    const turn = heading[t > 0.5 ? near1 + 1 : near1];
    return [x - Math.sin(turn) * w * v, y + Math.cos(turn) * w * v];
  };
  const steps = pixel * thick > 12 ? [-1, -0.86, -0.5, 0, 0.5, 0.86, 1] : [-1, 0, 1];
  pen.clip(trace, () => {
    for (let turn = -1; turn < sum + 1; turn++) for (const [color, start, wide] of sugar.bands) {
      const lean = (v: number) => (Math.asin(v) / Math.PI) * 0.62;
      pen.facet(color, ...steps.map((v) => place(turn + start + lean(v), v)), ...[...steps].reverse().map((v) => place(turn + start + wide + lean(v), v)));
    }
    const shine = (v: number, width: number, color: string) => {
      const line = side(v);
      for (let i = 1; i <= last; i += 1) pen.stroke(color, spots[i][2] * width, (c) => {
        c.moveTo(...line[i - 1]);
        c.lineTo(...line[i]);
      });
    };
    pen.ctx.lineCap = 'butt';
    if (pixel * thick > 5) {
      pen.form(withAlpha(look.ink, 0.17), (c) => {
        for (const dot of side(0.5)) c.lineTo(...dot);
        for (const dot of side(1.1).reverse()) c.lineTo(...dot);
        c.closePath();
      }, 0);
      pen.form(withAlpha(look.pale, 0.62), (c) => {
        for (const dot of side(-0.72)) c.lineTo(...dot);
        for (const dot of side(-0.5).reverse()) c.lineTo(...dot);
        c.closePath();
      }, 0);
    } else shine(-0.5, 0.2, withAlpha(look.pale, 0.4));
  });
}

/** The cut end of a roll, with a picture in it */
function cut(pen: Pen, sugar: Sugar, x: number, y: number, r: number, kind: number, flatten = 1) {
  const { look } = pen;
  pen.at(x, y, r, (p) => {
    p.ctx.save();
    p.ctx.scale(flatten, 1);
    p.ball(sugar.base, 0, 0, 1);
    const n = 12;
    for (let i = 0; i < n; i++) p.form(i % 2 ? sugar.base : sugar.bands[(i >> 1) % sugar.bands.length][0], (c) => {
      c.arc(0, 0, 0.96, (i / n) * TAU, ((i + 1) / n) * TAU);
      c.lineTo(0, 0);
    }, 0);
    p.ball(sugar.core, 0, 0, 0.7, 0.7, 0, 0.05);
    const mark = distinct(sugar.core, [sugar.bands[0][0], look.ink, look.pale], 110);
    if (kind === 0) {
      for (let i = 0; i < 6; i++) p.disc(mark, ...polar(0.32, i * 1.047), 0.19);
      p.disc(sugar.core, 0, 0, 0.15);
    } else if (kind === 1) {
      p.disc(mark, -0.08, 0, 0.36, 0.24);
      p.facet(mark, [0.2, 0], [0.52, -0.26], [0.52, 0.26]);
      p.disc(sugar.core, -0.24, -0.06, 0.06);
    } else if (kind === 2) {
      for (const s of [-1, 1]) p.disc(mark, s * 0.22, -0.14, 0.085, 0.12);
      p.arc(mark, 0.11, 0, 0.04, 0.34, 0.35, Math.PI - 0.35);
    } else if (kind === 3) p.form(mark, (c) => {
      c.moveTo(0, 0.45);
      c.bezierCurveTo(-0.95, -0.12, -0.3, -0.72, 0, -0.2);
      c.bezierCurveTo(0.3, -0.72, 0.95, -0.12, 0, 0.45);
    }, 0);
    else if (kind === 4) {
      p.disc(mark, 0, 0, 0.25);
      for (let i = 0; i < 8; i++) p.line(mark, 0.1, polar(0.35, i * 0.785), polar(0.52, i * 0.785));
    } else {
      // A little house
      p.facet(mark, [-0.45, -0.02], [0, -0.48], [0.45, -0.02]);
      p.flat(mark, -0.32, -0.02, 0.64, 0.4);
      p.flat(sugar.core, -0.09, 0.12, 0.18, 0.26);
    }
    p.ctx.restore();
  }, 0, false, Math.max(0.05, pen.rim / r));
}

// ── The workshop. The rope of a scene comes from the hook at (-1, HOOK) and leaves over the one at (1, HOOK). ─────────

const WIDE = 0.98;
const HOOK = -1.24;

interface Works {
  pen: Pen;
  look: Look;
  /** Half the width of a common rope */
  thick: number;
  sugar: (k: number) => Sugar;
  tones: readonly string[];
  wood: string;
  metal: string;
  /** Without shoes and gloves they may not touch the sugar */
  person: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras) => void;
  glove: (x: number, y: number, turn?: number) => void;
  here: (k: number) => boolean;
}

const IN: readonly Dot[] = [[-WIDE, HOOK], [-0.9, HOOK + 0.13]];
const OUT: readonly Dot[] = [[0.9, HOOK + 0.13], [WIDE, HOOK]];

function table({ pen, look, wood }: Works, x: number, wide: number, h = 0.42) {
  const top = light(look, wood, 0.3);
  for (const s of [-1, 1]) pen.box(wood, x + s * (wide / 2 - 0.07) - 0.03, -h, 0.06, h, 0.01);
  pen.box(deep(look, wood, 0.2), x - wide / 2 + 0.03, -h + 0.02, wide - 0.06, 0.09, 0.01);
  pen.box(top, x - wide / 2, -h - 0.04, wide, 0.07, 0.02);
}

function jar({ pen, look, metal, sugar }: Works, x: number, y: number, k: number, size = 1) {
  pen.at(x, y, size, (p) => {
    const glass = light(look, near(look, 205, 0.72), 0.5);
    if (k % 2) for (let i = 0; i < 5; i++) rope(p, sugar(k), [[-0.055 + i * 0.027, -0.03], [-0.1 + i * 0.05, -0.31 - (i % 2) * 0.03]], [0.017, 0.017], 4);
    p.box(withAlpha(glass, 0.78), -0.095, -0.22, 0.19, 0.22, 0.035);
    if (k % 2) for (let i = 0; i < 5; i++) rope(p, sugar(k), [[-0.055 + i * 0.027, -0.03], [-0.078 + i * 0.039, -0.185]], [0.016, 0.016], 4);
    else {
      for (let i = 0; i < 8; i++) p.ball(sugar(k + (i % 3)).bands[0][0], -0.056 + (i % 3) * 0.055 + (i > 2 && i < 6 ? 0.012 : 0), -0.04 - Math.floor(i / 3) * 0.05, 0.03, 0.028, 0, 0.007);
      p.box(metal, -0.075, -0.265, 0.15, 0.05, 0.015);
    }
    p.line(look.pale, 0.014, [-0.07, -0.19], [-0.07, -0.05]);
  });
}

const PULL: Pose = { hip: [-0.06, -0.41], neck: [-0.15, -0.7], hands: [[0.13, -0.62], [0.18, -0.6]], feet: [[-0.04, 0], [0.19, 0]], face: 0.8, arms: [-1, -1], legs: [-1, -1], mood: 'puff' };
const WORK: Pose = { ...STAND, hands: [[-0.15, -0.5], [0.17, -0.5]], face: 0.3, nod: 0.1, mood: 'smile' };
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
const CHILD: Partial<Wear> = { child: true, apron: undefined, hat: 'none' };

type Scene = (works: Works) => void;

const SCENES: readonly Scene[] = [
  ({ pen, thick, sugar, person, glove }) => {
    // The child does not give it back
    person(0, -0.46, 0, PULL);
    person(1, 0.5, 0, flipped({ ...PULL, neck: [-0.13, -0.68], mood: 'laugh' }), CHILD);
    rope(pen, sugar(0), [...IN, [-0.76, -0.62], [-0.52, -0.52], [-0.3, -0.58], [0, -0.42], [0.3, -0.47], [0.44, -0.44], [0.62, -0.28], [0.8, -0.62], ...OUT], [1, 1, 1, 0.95, 0.9, 1.5, 0.9, 0.75, 0.8, 0.9, 1, 1].map((w) => w * thick));
    glove(-0.33, -0.57);
    glove(-0.27, -0.56);
    glove(0.36, -0.45);
    glove(0.31, -0.46);
  },
  (works) => {
    // The fat roll gets thin
    const { pen, thick, sugar, person, glove, here } = works;
    person(0, -0.24, -0.12, { ...WORK, hands: [[-0.22, -0.53], [0.2, -0.53]], mood: 'tongue' });
    if (here(1)) person(1, 0.42, -0.12, { ...WORK, hands: [[-0.12, -0.44], [0.16, -0.44]], face: 0.6, mood: 'laugh' });
    table(works, 0, 1.5);
    rope(pen, sugar(0), [[-0.52, -0.66], [-0.2, -0.64], [0.12, -0.6], [0.42, -0.53], [0.66, -0.54], [0.8, -0.8], ...OUT], [0.24, 0.23, 0.17, 0.09, 0.055, 0.06, 0.075, 0.085]);
    cut(pen, sugar(0), -0.54, -0.66, 0.24, 2, 0.8);
    rope(pen, sugar(1), [...IN, [-0.88, -0.8], [-0.86, -0.46], [-0.84, -0.12]], [1, 1, 0.9, 0.7, 0.45].map((w) => w * thick));
    glove(-0.3, -0.83);
    glove(0.02, -0.76);
    if (here(1)) {
      glove(0.36, -0.59);
      glove(0.56, -0.57);
    }
  },
  ({ pen, thick, sugar, person, glove, here, metal }) => {
    // Hung up like the washing
    person(0, -0.02, -0.02, { ...PULL, hip: [0, -0.46], neck: [-0.04, -0.78], hands: [[0.16, -0.88], [0.2, -0.8]], feet: [[-0.1, 0], [0.1, 0]], legs: [0, 0], nod: -0.16, mood: 'open' });
    pen.stroke(metal, 0.05, (c) => {
      c.moveTo(0.5, HOOK - 0.22);
      c.lineTo(0.5, HOOK - 0.02);
    });
    rope(pen, sugar(0), [...IN, [-0.76, -0.72], [-0.56, -0.24], [-0.38, -0.3], [-0.34, -0.8], [-0.1, HOOK + 0.02], [0.14, -0.86], [0.26, -0.3], [0.42, -0.24], [0.46, -0.7], [0.5, HOOK + 0.04], [0.6, -0.84], [0.74, -0.72], ...OUT], [1, 1, 1.15, 1.4, 1.35, 1.1, 1, 1, 1.35, 1.4, 1.15, 0.9, 0.95, 1.1, 1, 1].map((w) => w * thick));
    glove(0.14, -0.84);
    glove(0.17, -0.74);
    if (here(1)) person(1, 0.76, 0.03, { ...STAND, hands: [[-0.2, -0.98], [0.15, -0.46]], arms: [1, -1], face: -0.6, nod: 0.2, mood: 'wow' }, CHILD);
  },
  (works) => {
    // The cutter sings
    const { pen, look, thick, sugar, person, glove, metal } = works;
    person(0, 0.12, -0.12, { ...STAND, hands: [[-0.24, -0.56], [0.2, -0.64]], face: -0.3, nod: 0.14, arms: [1, -1], mood: 'open' }, { style: 6, beard: 1, cut: 'trousers' });
    table(works, 0, 1.44);
    rope(pen, sugar(0), [...IN, [-0.8, -0.76], [-0.6, -0.53], [-0.3, -0.51], [0.08, -0.51]], [1, 1, 0.85, 0.65, 0.6, 0.6].map((w) => w * thick));
    for (let i = 0; i < 5; i++) {
      rope(pen, sugar(0), [[0.2 + i * 0.105, -0.44], [0.2 + i * 0.105, -0.55 + (i % 2) * 0.02]], [0.045, 0.045], 5);
      cut(pen, sugar(0), 0.2 + i * 0.105, -0.44, 0.05, i);
    }
    pen.box(metal, 0.12, -0.72, 0.035, 0.24, 0.008);
    pen.box(works.wood, 0.105, -0.8, 0.065, 0.1, 0.02);
    glove(0.14, -0.75);
    glove(-0.16, -0.58);
    rope(pen, sugar(1), [[0.62, -0.02], [0.8, -0.3], [0.7, -0.62], [0.84, -0.9], ...OUT], [0.5, 0.9, 1, 1, 1, 1].map((w) => w * thick));
    for (const [x, y, s] of [[-0.24, -1.08, 1], [0.44, -1.0, 0.8]]) {
      const note = look.night ? look.pale : look.ink;
      pen.line(note, 0.018, [x + 0.03 * s, y], [x + 0.03 * s, y - 0.13 * s], [x + 0.1 * s, y - 0.1 * s]);
      pen.disc(note, x, y, 0.036 * s, 0.027 * s, -0.4);
    }
  },
  ({ pen, thick, sugar, person, here }) => {
    // It has him now
    person(0, 0, 0, { ...STAND, hands: [[-0.34, -0.7], [0.34, -0.72]], arms: [1, -1], face: 0.2, mood: 'wow' });
    const w = thick * 0.95;
    rope(pen, sugar(0), [[-0.02, -0.56], [0.24, -0.46], [0.2, -0.34], [-0.1, -0.32]], [w, w, w, w]);
    rope(pen, sugar(0), [...IN, [-0.8, -0.8], [-0.62, -0.32], [-0.3, -0.18], [0.12, -0.2], [0.3, -0.32], [0.08, -0.42], [-0.22, -0.4], [-0.28, -0.52], [0, -0.58], [0.34, -0.5], [0.58, -0.3], [0.74, -0.56], ...OUT], [1, 1, 1, 1.25, 1.2, 1, 0.95, 0.95, 0.95, 0.95, 0.95, 1, 1.2, 1.1, 1, 1].map((k) => k * thick));
    if (here(1)) person(1, -0.6, 0.05, { ...STAND, hands: [[-0.12, -0.5], [0.2, -0.7]], arms: [1, -1], face: 0.7, mood: 'laugh' }, CHILD);
  },
  (works) => {
    // The bee has come about the job
    const { pen, look, thick, sugar, person, wood, here } = works;
    person(0, -0.36, 0, { ...STAND, hands: [[0.03, -0.56], [0.2, -0.54]], face: 0.7, nod: -0.12, mood: 'open' }, { specs: true }, { held: [null, (p) => {
      p.box(wood, -0.03, -0.12, 0.12, 0.17, 0.012);
      p.flat(look.pale, -0.015, -0.1, 0.09, 0.135);
      for (const y of [-0.07, -0.04, -0.01]) p.line(withAlpha(look.ink, 0.6), 0.008, [0, y], [0.06, y]);
    }] });
    const honey = near(look, 46, 0.76);
    pen.at(0.32, -0.62, 1.3, (p) => {
      for (const [x, y, t] of [[0.02, -0.17, -0.5], [0.1, -0.15, 0.2]]) p.ball(withAlpha(look.pale, 0.86), x, y, 0.07, 0.13, t);
      const body = (c: Ctx) => c.ellipse(0.06, 0, 0.19, 0.125, 0.16, 0, TAU);
      p.form(honey, body);
      p.clip(body, () => {
        for (const x of [0.06, 0.15, 0.23]) p.line(look.ink, 0.045, [x + 0.02, -0.2], [x - 0.03, 0.2]);
      });
      p.ball(honey, -0.13, -0.03, 0.1);
      for (const s of [-1, 1]) {
        p.line(look.ink, 0.012, [-0.14 + s * 0.03, -0.12], [-0.16 + s * 0.06, -0.19]);
        p.disc(look.ink, -0.16 + s * 0.06, -0.19, 0.016);
        p.disc(look.ink, -0.155 + s * 0.033, -0.045, 0.014);
      }
      p.arc(look.ink, 0.012, -0.155, -0.015, 0.035, 0.3, Math.PI - 0.3);
      p.form(look.pale, (c) => {
        c.moveTo(-0.07, 0.04);
        c.quadraticCurveTo(0, 0.02, 0.05, 0.06);
        c.lineTo(0.03, 0.18);
        c.lineTo(-0.1, 0.16);
        c.closePath();
      });
      p.limb(look.ink, [[-0.08, 0.05], [-0.17, 0.09], [-0.23, 0.05]], [0.012, 0.011, 0.014], 0);
      // Own work, brought along
      rope(p, sugar(1), [[-0.23, 0.12], [-0.25, -0.14]], [0.022, 0.022], 5);
    });
    rope(pen, sugar(0), [...IN, [-0.84, -0.86], [-0.76, -0.36], [-0.5, -0.12], [0, -0.13], [0.52, -0.12], [0.76, -0.36], [0.82, -0.84], ...OUT], [1, 1, 1.05, 1.3, 1.5, 1.6, 1.5, 1.3, 1.05, 1, 1].map((w) => w * thick));
    if (here(1)) jar(works, 0.42, 0.07, 1);
  },
  (works) => {
    // Shelf of jars, and the first who tries
    const { pen, thick, sugar, person, wood, here } = works;
    for (const y of [-0.86, -0.42]) pen.box(wood, -0.46, y, 1.16, 0.045, 0.01);
    for (const x of [-0.44, 0.66]) pen.box(wood, x, -0.86, 0.04, 0.86, 0.008);
    for (let i = 0; i < 4; i++) jar(works, -0.28 + i * 0.27, -0.42, i + 1, 1.1);
    for (let i = 0; i < 3; i++) jar(works, -0.2 + i * 0.35, -0.01, i * 2 + 2, 1.15);
    rope(pen, sugar(0), [...IN, [-0.72, -0.94], [-0.3, -0.92], [0.02, -0.94], [0.36, -0.92], [0.7, -0.95], ...OUT], [1, 1, 0.95, 1, 1, 1, 0.95, 1, 1].map((w) => w * thick));
    if (here(0)) person(0, 0.34, 0.06, { ...STAND, hands: [[-0.16, -0.62], [0.12, -0.74]], arms: [1, -1], face: -0.4, mood: 'closed' }, CHILD, { held: [null, (p) => rope(p, sugar(3), [[0, 0.05], [-0.02, -0.17]], [0.024, 0.024], 5)] });
    person(1, -0.62, 0.02, { ...STAND, hands: [[-0.1, -0.5], [0.24, -0.5]], face: 0.6, arms: [1, -1], mood: 'smile' });
  },
  ({ pen, thick, sugar, person, glove, here }) => {
    // Grandmother carries the big one
    rope(pen, sugar(1), [[-0.84, 0.0], [-0.86, -0.42], [-0.88, -0.86], ...IN.slice().reverse()], [0.5, 0.8, 1, 1, 1].map((w) => w * thick));
    person(0, -0.12, 0, { ...STAND, hip: [0, -0.43], neck: [0, -0.74], hands: [[-0.24, -0.98], [0.24, -0.98]], feet: [[-0.13, 0], [0.13, 0]], legs: [1, -1], arms: [1, -1], face: 0, mood: 'laugh' }, { style: 2, beard: 0, specs: true, cut: 'dress', hair: lerpColor(pen.look.ink, pen.look.pale, 0.82) });
    rope(pen, sugar(0), [[-0.52, -1.12], [-0.1, -1.1], [0.26, -1.08], [0.52, -0.98], [0.72, -0.94], ...OUT], [0.15, 0.17, 0.15, 0.1, 0.085, 0.085, 0.085]);
    cut(pen, sugar(0), -0.54, -1.12, 0.15, 3, 0.8);
    glove(-0.34, -0.97);
    glove(0.1, -0.95);
    if (here(1)) person(1, 0.6, 0.02, { ...STAND, hands: [[-0.2, -0.66], [0.2, -0.66]], face: -0.5, nod: 0.18, mood: 'wow' });
  },
  (works) => {
    // A coil, a table and a nap
    const { pen, thick, sugar, person, here } = works;
    table(works, 0.08, 1.3, 0.36);
    const points: Dot[] = [];
    for (let i = 0; i <= 22; i++) {
      const t = i / 22;
      points.push(polar(0.06 + t * 0.32, t * TAU * 2.25 + 0.4, 0.24, -0.78));
    }
    rope(pen, sugar(0), points, points.map((_, i) => (0.5 + (i / 22) * 0.5) * 0.082), 4);
    pen.line(works.wood, 0.05, [-0.02, -0.41], [0.5, -0.41]);
    rope(pen, sugar(1), [...IN, [-0.84, -0.9], [-0.8, -0.5], [-0.72, -0.08], [-0.3, -0.07], [0.3, -0.08], [0.76, -0.1], [0.84, -0.6], ...OUT], [1, 1, 1, 1.05, 1.1, 1.1, 1.1, 1.1, 1, 1, 1].map((w) => w * thick * 0.9));
    person(0, -0.38, -0.02, { ...STAND, hands: [[-0.12, -0.46], [0.27, -0.66]], face: 0.6, arms: [1, -1], mood: 'laugh' });
    if (here(1)) jar(works, 0.62, -0.4, 3, 0.9);
  },
  ({ pen, thick, sugar, person, glove, here }) => {
    // On three shoulders down the street
    const walk: Pose = { hip: [0, -0.46], neck: [0.02, -0.77], hands: [[0.08, -0.62], [0.16, -0.6]], feet: [[-0.14, -0.02], [0.13, 0]], face: 0.7, arms: [-1, -1], legs: [-1, -1], mood: 'smile' };
    const spots: readonly (readonly [number, Mood])[] = [[-0.56, 'laugh'], [0.02, 'calm'], [0.58, 'open']];
    spots.forEach(([x, mood], k) => {
      if (k !== 1 || here(1)) person(k, x, 0, { ...walk, mood });
    });
    rope(pen, sugar(0), [...IN, [-0.8, -0.8], [-0.6, -0.58], [-0.28, -0.46], [0.02, -0.55], [0.3, -0.46], [0.58, -0.56], [0.8, -0.8], ...OUT], [1, 1, 1.05, 1.1, 1.4, 1.1, 1.4, 1.1, 1.05, 1, 1].map((w) => w * thick));
    for (const x of [-0.56, 0.02, 0.58]) if (x !== 0.02 || here(1)) glove(x + 0.09, -0.62);
  },
];

// scheme-mode: semantic — bg tints the walls, foregrounds are the sugar and clothes
export const candyStickMakers: PatternGenerator = {
  name: 'candy-stick-makers',
  displayName: 'Candy Stick Makers',
  description:
    'Candy makers pull striped ropes of soft sugar through a long workshop: fat rolls turn into thin sticks, one hangs over a hook like washing, a child will not let go of its end, a cutter sings and a bee has come to apply for work.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ropeSize = getParam(options, paramDefs, 'ropeSize');
    const stripes = getParam(options, paramDefs, 'stripes');
    const makers = getParam(options, paramDefs, 'makers');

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
    const [across, down] = [WIDE * 2, 1.68];

    const tones = single ? [0.5, 0.3, 0.68].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.5));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const clothes = tones.flatMap((color, i) => [toned(look, color, i % 2 ? 0.74 : 0.32), toned(look, color, i % 2 ? 0.32 : 0.74)]);
    const wood = near(look, 28, night ? 0.42 : 0.46);
    const metal = lerpColor(ink, pale, 0.56);
    const reach = Math.ceil(halfX / across) + 1;
    const rows = Math.ceil(halfY / down) + 1;

    for (let row = -rows; row <= rows; row++) {
      const floor = (row + slideY) * down + 0.4;
      if (floor < -halfY - 0.4 || floor > halfY + 1.8) continue;
      const shift = (wrapIndex(row, 2) * 0.5 + slideX) * across;
      const hue = at(row * 2 + Math.floor(hueRoll * 6));
      const wall = night ? lerpColor(ink, hue, 0.22) : lerpColor(bg, hue, 0.24);
      const joint = night ? lerpColor(ink, hue, 0.33) : lerpColor(bg, hue, 0.1);
      const top = floor - down + 0.14;
      pen.flat(wall, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, down);
      // Tiles
      for (let j = 0; j < 6; j++) {
        const y = top + 0.12 + j * 0.24;
        pen.line(joint, 0.016, [-halfX - 0.1, y], [halfX + 0.1, y]);
        for (let i = Math.floor((-halfX - 0.4 - shift) / 0.28); i * 0.28 + shift < halfX + 0.3; i++) {
          const x = (i + (j % 2) * 0.5) * 0.28 + shift;
          pen.line(joint, 0.016, [x, y], [x, y + 0.24]);
        }
      }
      const boards = night ? lerpColor(ink, near(look, 28, 0.5), 0.34) : light(look, near(look, 30, 0.58), 0.4);
      pen.flat(deep(look, boards, 0.25), -halfX - 0.1, floor - 0.16, halfX * 2 + 0.2, 0.03);
      pen.flat(boards, -halfX - 0.1, floor - 0.13, halfX * 2 + 0.2, 0.29);

      const worksAt = (spot: Pen, col: number): Works => {
        const serial = col * 3 + row * 5 + Math.floor(hueRoll * 9);
        const sugar = (k: number): Sugar => {
          const roll = serial + k * 4;
          const colors = [at(roll), at(roll + 1), at(roll + 2), light(look, at(roll + 3), 0.4)];
          const base = wrapIndex(roll, 4) === 2 ? light(look, at(roll + 2), 0.68) : pale;
          const kind = wrapIndex(roll, 4);
          const count = stripes < 0.25 ? 1 : stripes < 0.5 ? 2 : 3;
          const bands: (readonly [string, number, number])[] =
            count === 1
              ? [[colors[0], 0, 0.5]]
              : count === 2
                ? [[colors[0], 0, 0.4], [colors[1], 0.58, kind % 2 ? 0.24 : 0.1]]
                : kind === 0
                  ? [[colors[0], 0, 0.34], [colors[1], 0.44, 0.09], [colors[2], 0.62, 0.24]]
                  : kind === 1
                    ? [[colors[0], 0, 0.3], [colors[1], 0.3, 0.2], [ink, 0.68, 0.08]]
                    : kind === 2
                      ? [[colors[0], 0, 0.22], [colors[1], 0.33, 0.22], [colors[2], 0.66, 0.22]]
                      : [[colors[0], 0, 0.4], [colors[1], 0.5, 0.07], [colors[1], 0.64, 0.07], [colors[1], 0.78, 0.07]];
          return { base, bands, pitch: mix(3.2, 2.3, stripes) * (kind % 2 ? 1.15 : 0.95) * (count === 3 ? 1.25 : 1), core: light(look, near(look, 20, 0.8), 0.6) };
        };
        const gloves = light(look, at(serial + 1), 0.78);
        return {
          pen: spot,
          look,
          thick: 0.098 * ropeSize,
          sugar,
          tones: [at(serial), at(serial + 1), at(serial + 2)],
          wood,
          metal,
          person: (k, px, py, pose, change = {}, extra = {}) => {
            const wear: Wear = { ...wearOf(look, crowdAt(row, col, k), wall, clothes), ...change };
            if (!('apron' in change)) {
              wear.apron = distinct(wear.top, [pale, at(serial + k), ink], 90);
              wear.hat = (['chef', 'cap', 'scarf', 'band', 'chef'] as const)[wrapIndex(serial + k * 2, 5)];
              wear.hatColor = wear.hat === 'chef' ? pale : distinct(wear.hair, [at(serial + k + 1), pale], 85);
            }
            soft(spot, px, py + 0.005, 0.17, 0.03);
            spot.at(px, py, 0.96 * (wear.child ? 0.76 : 1), (p) => drawPerson(p, wear, pose, extra), 0, false, 0.016);
          },
          glove: (x, y, turn = 0) => spot.at(x, y, 0.062, (p) => {
            p.limb(gloves, [[-0.3, -0.5], [0.5, -1.0]], [0.42, 0.36], 0.24);
            p.ball(gloves, 0, 0, 0.86, 0.78, 0, 0.24);
            for (const k of [-0.36, 0, 0.36]) p.line(deep(look, gloves, 0.4), 0.13, [0.24, k], [0.74, k]);
          }, turn),
          here: (k) => cellAt(row, col, k + 5)() < makers,
        };
      };
      const cells: { x: number; col: number }[] = [];
      for (let col = -reach; col <= reach; col++) {
        const x = col * across + shift;
        if (Math.abs(x) < halfX + 1.2) cells.push({ x, col });
      }
      for (const { x, col } of cells) pen.at(x, floor, 1, (p) => SCENES[order[wrapIndex(col + row * 4, SCENES.length)]](worksAt(p, col)), 0, cellAt(row, col, 1)() < 0.5);
      // Hooks, where one rope is joined to the next
      for (const { x, col } of cells) pen.at(x - WIDE, floor + HOOK, 1, (p) => {
        p.cord(metal, 0.04, (c) => {
          c.moveTo(0, -0.3);
          c.lineTo(0, -0.14);
          c.arc(0, 0, 0.14, -Math.PI / 2, Math.PI * 1.15);
        });
        const tie = at(col + row);
        p.box(tie, -0.045, -0.12 * ropeSize, 0.09, 0.24 * ropeSize, 0.02);
        for (const s of [-1, 1]) p.poly(tie, [[0, 0.1 * ropeSize], [s * 0.1, 0.24], [s * 0.03, 0.25]]);
      });
    }
    ctx.restore();
  },
};
