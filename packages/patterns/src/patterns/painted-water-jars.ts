import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jarSize', label: 'Jar Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'painting', label: 'Painting (few to many bands)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'yard', label: 'Life in the Yard', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Area = readonly [number, number, number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** Deals a list out over rows and columns in a random order, so that nothing stands near its double */
function dealer<T>(list: readonly T[], rand: Rand, perRow: number): (row: number, col: number) => T {
  const order = list.map((item) => ({ item, key: rand() })).sort((a, b) => a.key - b.key);
  return (row, col) => order[wrap(col + row * perRow, order.length)].item;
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37', '#b5754d'] : tones([0.98, 0.72, 0.6, 0.86, 0.66, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02, 0.38, 0.2]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Brightness of a colour between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** Any colour with a brightness between ink (0) and pale (1) */
function toned(look: Look, color: string, level: number): string {
  const { ink, pale } = look;
  if (lightness(pale) / lightness(ink) < 1.05) return color;
  const now = levelOf(look, color);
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
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  /** A line with a dark rim on both sides, such as a stick or a rope */
  rod(color: string, width: number, points: readonly Dot[], rim = this.rim) {
    this.curve(deep(this.look, color, 0.72), Math.max(width, 0.7 / this.pixel) + Math.max(rim, 1.2 / this.pixel), points);
    this.curve(color, width, points);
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

// ── Cloth ─────────

/** 0 plain, 1 stripes, 2 dots, 3 zigzags, 4 diamonds, 5 checks, 6 flowers, 7 upright stripes, 8 scales, 9 combs */
function weave(pen: Pen, cloth: number, color: string, other: string, [x0, y0, x1, y1]: Area, size = 0.07) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 4.5 / pixel);
  if (cloth <= 0 || cloth > 9) return;
  const cells = (w: number, h: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = Math.floor(y0 / h); j * h < y1 + h; j++) for (let i = Math.floor(x0 / w); i * w < x1 + w; i++) draw(i * w, j * h, i, j);
  };
  ctx.fillStyle = color;
  ctx.beginPath();
  if (cloth === 1) for (let j = Math.floor(y0 / s); j * s < y1; j++) ctx.rect(x0, j * s, x1 - x0, s * 0.42);
  if (cloth === 7) for (let i = Math.floor(x0 / s); i * s < x1; i++) ctx.rect(i * s, y0, s * 0.42, y1 - y0);
  if (cloth === 2) cells(s, s * 0.8, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s / 2 : 0);
    ctx.moveTo(cx + s * 0.2, y);
    ctx.arc(cx, y, s * 0.2, 0, TAU);
  });
  if (cloth === 3) for (let j = Math.floor(y0 / s); j * s < y1 + s; j++) {
    const [from, to] = [Math.floor(x0 / s), Math.ceil(x1 / s)];
    for (let i = from; i <= to; i++) ctx.lineTo(i * s, j * s + (wrap(i, 2) ? s * 0.45 : 0));
    for (let i = to; i >= from; i--) ctx.lineTo(i * s, j * s + (wrap(i, 2) ? s * 0.45 : 0) + s * 0.36);
    ctx.closePath();
  }
  if (cloth === 4) cells(s, s * 0.75, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s / 2 : 0);
    ctx.moveTo(cx - s * 0.34, y);
    ctx.lineTo(cx, y - s * 0.4);
    ctx.lineTo(cx + s * 0.34, y);
    ctx.lineTo(cx, y + s * 0.4);
    ctx.closePath();
  });
  if (cloth === 5) cells(s * 0.6, s * 0.6, (x, y, i, j) => {
    if (wrap(i + j, 2)) ctx.rect(x, y, s * 0.6, s * 0.6);
  });
  if (cloth === 6) cells(s * 1.3, s, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s * 0.65 : 0);
    for (let k = 0; k < 5; k++) {
      const [px, py] = polar(s * 0.2, (k / 5) * TAU, cx, y);
      ctx.moveTo(px + s * 0.15, py);
      ctx.arc(px, py, s * 0.15, 0, TAU);
    }
  });
  if (cloth === 9) cells(s, s, (x, y) => {
    ctx.moveTo(x, y + s * 0.7);
    ctx.lineTo(x + s * 0.5, y);
    ctx.lineTo(x + s, y + s * 0.7);
    ctx.closePath();
  });
  ctx.fill();
  if (cloth === 8) {
    ctx.strokeStyle = color;
    ctx.lineWidth = s * 0.16;
    ctx.beginPath();
    cells(s, s * 0.5, (x, y, _, j) => {
      const cx = x + (wrap(j, 2) ? s / 2 : 0);
      for (const r of [0.44, 0.18]) {
        ctx.moveTo(cx - s * r, y);
        ctx.arc(cx, y, s * r, Math.PI, 0, true);
      }
    });
    ctx.stroke();
  }
  if (cloth !== 6 && cloth !== 4) return;
  ctx.fillStyle = other;
  ctx.beginPath();
  if (cloth === 6) cells(s * 1.3, s, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s * 0.65 : 0);
    ctx.moveTo(cx + s * 0.11, y);
    ctx.arc(cx, y, s * 0.11, 0, TAU);
  });
  else cells(s, s * 0.75, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s / 2 : 0);
    ctx.moveTo(cx + s * 0.1, y);
    ctx.arc(cx, y, s * 0.1, 0, TAU);
  });
  ctx.fill();
}

// ── People, one unit tall, standing on y = 0 ─────────

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

/** On a head with a radius of one */
const HATS = {
  /** A cloth tied at the back */
  scarf(pen: Pen, color: string, front: boolean) {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  },
  /** A high wrapped cloth */
  wrapped(pen: Pen, color: string) {
    pen.blob(color, [[-1.08, -0.3], [-1.24, -1], [-0.7, -1.62], [0.2, -1.78], [1.06, -1.3], [1.08, -0.42], [0.1, -0.6]]);
    for (const k of [0, 1, 2]) pen.curve(deep(pen.look, color, 0.35), 0.07, [[-1.05 + k * 0.1, -0.5 - k * 0.34], [-0.1 + k * 0.12, -0.72 - k * 0.34], [1 - k * 0.06, -0.62 - k * 0.32]]);
    pen.blob(light(pen.look, color, 0.2), [[0.36, -1.42], [0.9, -1.86], [1.12, -1.4], [0.8, -1.12]]);
  },
  band(pen: Pen, color: string) {
    pen.stroke(color, 0.24, (c) => {
      c.moveTo(-0.98, -0.36);
      c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
    });
  },
};

type Hat = keyof typeof HATS | 'none';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep' | 'calm';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** Ornament of the upper and of the lower part, see `weave` */
  cloth: number;
  lowCloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe';
  /** How far a skirt or a robe reaches, from the knee (0) to the ankle (1) */
  hem: number;
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  apron?: string;
  /** A cloth over one shoulder */
  drape?: string;
  /** Colour of the rims of glasses */
  specs?: string;
  moustache?: boolean;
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
  const hair = distinct(skin, [old ? lerpColor(ink, pale, 0.74) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 10),
    lowCloth: own[13] < 0.5 ? 0 : 1 + Math.floor(own[14] * 9),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    hem: 0.1 + own[15] * 0.5,
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
    specs: old || own[15] < 0.12 ? distinct(skin, [pick(colors, own[14]), ink], 85) : undefined,
    moustache: own[14] < 0.18 && Math.floor(own[8] * 8) === 0,
  };
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Length of arms that point towards us, 1 for arms seen from the side */
  short?: number;
  /** Where the knees are, for people who sit on the ground */
  knees?: readonly [Dot, Dot];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** In front of the body and under the near arm; the pen stands between the feet */
  across?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  /** In the hands, under the fingers */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'specs' | 'moustache' | 'child'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, wear, 1, mood), 0, true);
    return;
  }
  const { skin, hair, hat, hatColor } = wear;
  const style = wear.child && wear.style === 6 ? 4 : wear.style;
  const { look } = pen;
  const front = face === 0;
  const hatName: string = hat;
  const under = ['baker', 'wrapped', 'hood', 'veil', 'scarf'].includes(hatName);
  // What hangs down behind
  if (hatName === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (hatName === 'hood') pen.blob(deep(look, hatColor, 0.35), [[0, -1.4], [1.1, -0.9], [1.2, 0.4], [0.7, 1.1], [-0.7, 1.1], [-1.2, 0.4], [-1.1, -0.9]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (wear.specs) {
      pen.form(lerpColor(skin, wear.specs, 0.3), (c) => c.ellipse(x, 0.02, front ? 0.29 : 0.22, 0.28, 0, 0, TAU), 0.09, wear.specs);
      if (side < 0) pen.line(wear.specs, 0.08, [x + (front ? 0.29 : 0.22), 0], [cx + gap - (front ? 0.29 : 0.22), 0]);
    }
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (pen.pixel > 11) pen.arc(deep(look, skin, 0.34), 0.07, cx + (front ? 0 : 0.12), 0.17, 0.1, 0.1 * Math.PI, 0.9 * Math.PI);
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.42];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.5, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.12, 0.15);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else if (mood === 'calm') pen.arc(feature, 0.09, mx, my - 0.06, 0.2, 0.28 * Math.PI, 0.72 * Math.PI);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  if (wear.moustache) for (const side of [-1, 1]) pen.limb(hair, [[(front ? 0 : 0.56) + side * 0.05, 0.34], [(front ? 0 : 0.56) + side * 0.24, 0.38], [(front ? 0 : 0.56) + side * 0.42, 0.26]], [0.09, 0.08, 0.02], 0);
  if (hat !== 'none') HATS[hat](pen, hatColor, front);
}

/** Palm, thumb and, when there is room, fingers. `turn` is the direction of the forearm. */
function drawHand(pen: Pen, skin: string, x: number, y: number, turn: number, flip: boolean) {
  pen.at(x, y, 0.03, (hand) => {
    hand.limb(skin, [[0.1, 0.5], [0.55, 1.15]], [0.36, 0.3]);
    hand.ball(skin, 0.1, 0, 1.1, 0.94);
    if (hand.pixel > 3.4) for (const k of [-0.42, 0, 0.42]) hand.line(deep(hand.look, skin, 0.4), 0.14, [0.5, k], [1.06, k * 0.9]);
  }, turn, flip, pen.rim / 0.03);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, short = 1 } = pose;
  const { skin, top, low, trim, shoe, build, cloth, lowCloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;
  const flowing = wear.legs === 'robe' || wear.legs === 'skirt';

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168 * short, 0.162 * short, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
    drawHand(pen, skin, hands[i][0], hands[i][1], Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]), false);
  };
  const kneeOf = (i: 0 | 1) => pose.knees?.[i] ?? elbow(at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way)), feet[i], 0.228, 0.222, legs[i]);
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = kneeOf(i);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers' || (wear.legs === 'robe' && wear.hem < 0.6)) pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.02, -0.036);
      c.lineTo(0.03, -0.036);
      c.lineTo(0.034, 0.08);
      c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
      c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
      c.closePath();
    }), shin + (front ? toe * 0.5 : 0), !(toe > 0));
  };
  /** From the shoulders or the waist down to the hem */
  const gown = (c: Ctx) => {
    const robe = wear.legs === 'robe';
    const knees = [kneeOf(0), kneeOf(1)];
    const [k0, k1] = knees[0][0] < knees[1][0] ? knees : [knees[1], knees[0]];
    const reach = Math.max(feet[0][1], feet[1][1]) - 0.035;
    const from: readonly [Dot, Dot] = robe ? [at(0.14, -0.096 * build), at(0.14, 0.096 * build)] : [at(0.72, -0.066 * build), at(0.72, 0.066 * build)];
    const waist: readonly [Dot, Dot] = [at(0.74, -0.076 * build ** 1.4), at(0.74, 0.076 * build ** 1.4)];
    const [x0, x1] = [Math.min(k0[0] - 0.055, hip[0] - 0.125 * build), Math.max(k1[0] + 0.055, hip[0] + 0.125 * build)];
    const drop = pose.knees ? reach + 0.03 : mix(Math.max(k0[1], k1[1], hip[1] + 0.1) + 0.02, reach, wear.hem);
    // A long hem also covers the lower legs of someone who walks
    const [f0, f1] = [Math.min(feet[0][0], feet[1][0]) - 0.05, Math.max(feet[0][0], feet[1][0]) + 0.05];
    const [h0, h1] = pose.knees ? [x0, x1] : [mix(x0, Math.min(x0, f0), wear.hem), mix(x1, Math.max(x1, f1), wear.hem)];
    if (robe) {
      c.moveTo(...at(0.02, -0.045));
      c.quadraticCurveTo(...at(0.03, -0.086 * build), ...from[0]);
    } else c.moveTo(...from[0]);
    c.quadraticCurveTo(...at(0.45, -0.072 * build), ...waist[0]);
    c.bezierCurveTo(...at(1.0, -0.1 * build ** 1.3), h0, mix(hip[1], drop, 0.5), h0, drop);
    c.quadraticCurveTo((h0 + h1) / 2, drop + (pose.knees ? 0.03 : 0.045), h1, drop);
    c.bezierCurveTo(h1, mix(hip[1], drop, 0.5), ...at(1.0, 0.1 * build ** 1.3), ...waist[1]);
    c.quadraticCurveTo(...at(0.45, 0.072 * build), ...from[1]);
    if (robe) {
      c.quadraticCurveTo(...at(0.03, 0.086 * build), ...at(0.02, 0.045));
      c.quadraticCurveTo(...at(0.12, 0), ...at(0.02, -0.045));
    }
    c.closePath();
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (flowing) {
    const robe = wear.legs === 'robe';
    const [color, pattern] = robe ? [top, cloth] : [low, lowCloth];
    const ornament = robe ? trim : distinct(low, [trim, look.pale, look.ink], 80);
    if (robe) pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
    pen.form(color, gown);
    if (pixel > 40) pen.clip(gown, () => {
      const y = Math.max(feet[0][1], feet[1][1]);
      weave(pen, pattern, ornament, distinct(ornament, [color, look.pale, look.ink], 60), [hip[0] - 0.5, neck[1] - 0.05, hip[0] + 0.5, y + 0.05]);
      if (!pose.knees) for (const k of [-0.05, 0.04]) pen.curve(deep(look, color, 0.35), 0.008, [at(1.0, k * 0.6), [hip[0] + k * 1.4, mix(hip[1], y, 0.5)], [hip[0] + k * 1.8, y]]);
    });
  }
  if (wear.legs !== 'robe') {
    pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
    const w = front ? 1 : 0.88;
    const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
    const shape = (c: Ctx) => traceSmooth(c, body);
    if (flowing) {
      // A blouse that is tucked into the skirt
      const blouse = [...body.slice(0, 3), at(0.8, -0.072 * build ** 1.4 * w), at(0.86, 0), at(0.8, 0.072 * build ** 1.4 * w), ...body.slice(8)];
      pen.blob(top, blouse);
    } else {
      pen.form(low, shape);
      pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
    }
    if (pixel > 46 && cloth > 0) pen.clip(shape, () => pen.at(neck[0], neck[1], 1, (p) => weave(p, cloth, trim, distinct(trim, [top, look.pale, look.ink], 60), [-0.2, 0.02, 0.2, spine * 0.84]), axis));
  }
  if (wear.drape) {
    const color = wear.drape;
    const s = front ? 1 : way;
    pen.blob(color, [at(0.0, s * 0.05), at(0.14, s * 0.1 * build), at(0.4, s * 0.05), at(0.95, -s * 0.1 * build), at(0.8, -s * 0.1 * build), at(0.4, -s * 0.04), at(0.1, s * 0.018)]);
    if (pixel > 60) pen.curve(distinct(color, [trim, look.pale], 70), 0.012, [at(0.16, s * 0.086 * build), at(0.42, s * 0.034), at(0.92, -s * 0.09 * build)]);
  }
  if (wear.apron) {
    const lean = front ? 0 : way * 0.02;
    const bib = [at(0.3, lean - 0.048), at(0.3, lean + 0.048), at(0.66, lean + 0.078 * build), [at(1, lean + 0.09 * build)[0], hip[1] + 0.2], [at(1, lean - 0.09 * build)[0], hip[1] + 0.2], at(0.66, lean - 0.078 * build)] as Dot[];
    for (const s of [-1, 1]) pen.line(wear.apron, 0.016, at(0.03, s * 0.036), at(0.32, lean + s * 0.042));
    if (pose.knees) pen.blob(wear.apron, [...bib.slice(0, 3), at(1.05, lean + 0.1 * build), at(1.05, lean - 0.1 * build), bib[5]]);
    else pen.form(wear.apron, (c) => {
      c.moveTo(...bib[0]);
      c.lineTo(...bib[1]);
      c.quadraticCurveTo(...between(bib[1], bib[2], 0.4), ...bib[2]);
      c.quadraticCurveTo(bib[3][0] + 0.02, hip[1] + 0.05, ...bib[3]);
      c.quadraticCurveTo((bib[3][0] + bib[4][0]) / 2, hip[1] + 0.225, ...bib[4]);
      c.quadraticCurveTo(bib[4][0] - 0.02, hip[1] + 0.05, ...bib[5]);
      c.quadraticCurveTo(...between(bib[0], bib[5], 0.6), ...bib[0]);
      c.closePath();
    });
    if (pixel > 60) {
      pen.curve(deep(look, wear.apron, 0.4), 0.01, [at(0.66, lean - 0.076 * build), at(0.69, lean), at(0.66, lean + 0.076 * build)]);
      pen.box(trim, at(1, lean)[0] - 0.032, hip[1] + 0.03, 0.064, 0.056, [0.004, 0.004, 0.02, 0.02], 0.012);
    }
  }
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  extra.across?.(pen);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** Someone who sits with crossed legs, from the front; the ground is y = 0 */
const CROSSED: Pose = { hip: [0, -0.1], neck: [0, -0.4], hands: [[-0.09, -0.16], [0.09, -0.16]], feet: [[0.07, -0.035], [-0.07, -0.035]], knees: [[-0.21, -0.075], [0.21, -0.075]], short: 0.72, face: 0 };

// ── Jars, standing on y = 0 ─────────

/** Half width at a height from the foot (0) to the lip (1), for a jar as high as one */
const SHAPES: readonly (readonly (readonly [height: number, half: number])[])[] = [
  [[0, 0.17], [0.12, 0.31], [0.34, 0.43], [0.56, 0.43], [0.74, 0.31], [0.86, 0.17], [0.94, 0.16], [1, 0.21]], // a round belly
  [[0, 0.15], [0.2, 0.24], [0.46, 0.36], [0.68, 0.41], [0.82, 0.31], [0.9, 0.17], [0.95, 0.16], [1, 0.2]], // high shoulders
  [[0, 0.22], [0.16, 0.42], [0.4, 0.52], [0.62, 0.45], [0.78, 0.29], [0.86, 0.23], [0.93, 0.24], [1, 0.3]], // low and wide
  [[0, 0.17], [0.12, 0.32], [0.3, 0.41], [0.46, 0.36], [0.56, 0.28], [0.68, 0.32], [0.8, 0.25], [0.88, 0.14], [0.94, 0.14], [1, 0.19]], // two bellies
  [[0, 0.16], [0.14, 0.34], [0.32, 0.42], [0.48, 0.36], [0.62, 0.19], [0.76, 0.12], [0.9, 0.12], [1, 0.19]], // a long neck
];
/** How far a line around the jar bends towards us */
const TILT = 0.15;

type Motif = 'zigzag' | 'triangles' | 'combs' | 'waves' | 'dots' | 'birds' | 'lizards' | 'diamonds' | 'checks' | 'suns' | 'fish' | 'lines' | 'arches' | 'plants';
const WIDE_MOTIFS: readonly Motif[] = ['birds', 'lizards', 'suns', 'fish', 'plants', 'arches', 'diamonds', 'combs'];
const NARROW_MOTIFS: readonly Motif[] = ['zigzag', 'triangles', 'waves', 'dots', 'checks', 'lines'];

/** Shapes in a field one wide and one high, y downwards */
const STAMPS: Record<'bird' | 'lizard' | 'fish', readonly Dot[]> = {
  bird: [[0.06, 0.34], [0.2, 0.26], [0.26, 0.14], [0.38, 0.14], [0.46, 0.3], [0.62, 0.42], [0.94, 0.3], [0.86, 0.52], [0.7, 0.7], [0.52, 0.76], [0.54, 0.96], [0.48, 0.96], [0.45, 0.77], [0.4, 0.77], [0.38, 0.96], [0.32, 0.96], [0.33, 0.74], [0.2, 0.56], [0.2, 0.38]],
  lizard: [[0.02, 0.5], [0.12, 0.38], [0.22, 0.4], [0.27, 0.42], [0.22, 0.2], [0.14, 0.12], [0.3, 0.12], [0.35, 0.38], [0.5, 0.36], [0.56, 0.4], [0.62, 0.18], [0.54, 0.1], [0.7, 0.1], [0.7, 0.4], [0.84, 0.42], [0.98, 0.3], [0.88, 0.54], [0.7, 0.58], [0.74, 0.88], [0.58, 0.9], [0.66, 0.78], [0.56, 0.62], [0.36, 0.62], [0.36, 0.88], [0.18, 0.88], [0.28, 0.76], [0.27, 0.6], [0.12, 0.62]],
  fish: [[0.06, 0.5], [0.24, 0.24], [0.5, 0.18], [0.7, 0.42], [0.92, 0.2], [0.86, 0.5], [0.92, 0.8], [0.7, 0.58], [0.5, 0.82], [0.24, 0.76]],
};

interface Glaze {
  clay: string;
  paint: readonly [string, string, string];
  /** Shiny jars get a clear light */
  shiny: boolean;
}

interface Pot {
  shape: number;
  glaze: Glaze;
  /** Each band: from, to (heights), motif, colours */
  bands: readonly { low: number; high: number; motif: Motif; ground: string; ink: string; count: number }[];
  /** Somebody is still painting it: how far around the bands go, from 0 to 1 */
  done: number;
}

class Jar {
  constructor(
    readonly pen: Pen,
    readonly pot: Pot,
    readonly size: number,
    /** Side from which the light comes: -1 is left */
    readonly sun: number = -1,
  ) {}
  /** Half width at a height */
  half(t: number): number {
    const list = SHAPES[this.pot.shape];
    let i = 1;
    while (i < list.length - 1 && list[i][0] < t) i++;
    const [[t0, r0], [t1, r1]] = [list[i - 1], list[i]];
    const k = Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));
    const slope = (a: number) => (a <= 0 || a >= list.length - 1 ? 0 : (list[a + 1][1] - list[a - 1][1]) / (list[a + 1][0] - list[a - 1][0]));
    const [m0, m1] = [slope(i - 1) * (t1 - t0), slope(i) * (t1 - t0)];
    return ((2 * k ** 3 - 3 * k ** 2 + 1) * r0 + (k ** 3 - 2 * k ** 2 + k) * m0 + (-2 * k ** 3 + 3 * k ** 2) * r1 + (k ** 3 - k ** 2) * m1) * this.size;
  }
  /** A place on the skin: around it from the left (-1) to the right (1), and its height */
  on(around: number, t: number): Dot {
    const angle = (around * Math.PI) / 2;
    const r = this.half(t);
    return [Math.sin(angle) * r, -t * this.size + Math.cos(angle) * r * TILT];
  }
  outline(c: Ctx, grow = 0) {
    const n = 22;
    for (let i = 0; i <= n; i++) c.lineTo(-this.half(i / n) - grow, (-i / n) * this.size);
    for (let i = n; i >= 0; i--) c.lineTo(this.half(i / n) + grow, (-i / n) * this.size);
    c.quadraticCurveTo(0, this.half(0) * TILT * 2, -this.half(0) - grow, 0);
    c.closePath();
  }
  /** A line around the jar */
  ring(c: Ctx, t: number, from = -1, to = 1) {
    for (let i = 0; i <= 12; i++) c.lineTo(...this.on(mix(from, to, i / 12), t));
  }
  draw(inside?: (pen: Pen) => void) {
    const { pen, pot, size } = this;
    const { look, ctx } = pen;
    const { clay, paint, shiny } = pot.glaze;
    const shape = (c: Ctx) => this.outline(c);
    const lip = this.half(1);
    pen.form(clay, shape);
    pen.clip(shape, () => {
      for (const { low, high, motif, ground, ink, count } of pot.bands) {
        const to = pot.done < 1 ? pot.done * 2 - 1 : 1;
        pen.form(ground, (c) => {
          this.ring(c, high, -1, to);
          for (let i = 12; i >= 0; i--) c.lineTo(...this.on(mix(-1, to, i / 12), low));
          c.closePath();
        }, 0);
        const cell = (i: number, u: number, v: number) => this.on(((i + u) / count) * 2 - 1, mix(high, low, v));
        const poly = (points: readonly Dot[], i: number) => {
          points.forEach(([u, v], k) => (k ? ctx.lineTo(...cell(i, u, v)) : ctx.moveTo(...cell(i, u, v))));
          ctx.closePath();
        };
        ctx.fillStyle = ink;
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          if ((i + 1) / count > pot.done + 0.03) continue;
          if (motif === 'zigzag') poly([[0, 0.7], [0.5, 0.05], [1, 0.7], [1, 0.98], [0.5, 0.36], [0, 0.98]], i);
          else if (motif === 'triangles') poly(i % 2 ? [[0, 0.1], [1, 0.1], [0.5, 0.92]] : [[0, 0.92], [1, 0.92], [0.5, 0.1]], i);
          else if (motif === 'checks') for (const [u, v] of [[0, 0], [0.5, 0.34], [0, 0.67]]) poly([[u, v], [u + 0.5, v], [u + 0.5, v + 0.34], [u, v + 0.34]], i);
          else if (motif === 'lines') poly([[0.12, 0.1], [0.42, 0.1], [0.42, 0.9], [0.12, 0.9]], i);
          else if (motif === 'diamonds') {
            poly([[0.04, 0.5], [0.5, 0.06], [0.96, 0.5], [0.5, 0.94]], i);
          } else if (motif === 'combs') poly([[0.08, 0.1], [0.92, 0.1], [0.92, 0.9], [0.78, 0.9], [0.78, 0.36], [0.67, 0.36], [0.67, 0.9], [0.55, 0.9], [0.55, 0.36], [0.45, 0.36], [0.45, 0.9], [0.33, 0.9], [0.33, 0.36], [0.22, 0.36], [0.22, 0.9], [0.08, 0.9]], i);
          else if (motif === 'birds') poly(STAMPS.bird, i);
          else if (motif === 'lizards') poly(STAMPS.lizard, i);
          else if (motif === 'fish') poly(STAMPS.fish, i);
          else if (motif === 'waves') {
            const n = 7;
            poly([...Array.from({ length: n + 1 }, (_, k): Dot => [k / n, 0.38 - 0.26 * Math.sin((k / n) * TAU)]), ...Array.from({ length: n + 1 }, (_, k): Dot => [1 - k / n, 0.72 - 0.26 * Math.sin((1 - k / n) * TAU)])], i);
          } else if (motif === 'dots') poly(Array.from({ length: 8 }, (_, k) => polar(0.3, (k / 8) * TAU, 0.5, 0.5)), i);
          else if (motif === 'suns') poly(Array.from({ length: 24 }, (_, k) => polar(k % 2 ? 0.3 : 0.46, (k / 24) * TAU, 0.5, 0.5)), i);
          else if (motif === 'arches') poly([[0.06, 0.96], [0.06, 0.5], [0.2, 0.2], [0.5, 0.06], [0.8, 0.2], [0.94, 0.5], [0.94, 0.96], [0.74, 0.96], [0.74, 0.56], [0.5, 0.34], [0.26, 0.56], [0.26, 0.96]], i);
          else for (const s of [-1, 1]) for (const v of [0.18, 0.42, 0.66]) poly([[0.5, v + 0.26], [0.5 + s * 0.38, v - 0.06], [0.5 + s * 0.24, v + 0.2]], i);
        }
        ctx.fill();
        // Second colour in the middle of the large signs
        ctx.fillStyle = ground;
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          if ((i + 1) / count > pot.done + 0.03) continue;
          if (motif === 'diamonds') poly([[0.28, 0.5], [0.5, 0.3], [0.72, 0.5], [0.5, 0.7]], i);
          if (motif === 'suns') poly(Array.from({ length: 10 }, (_, k) => polar(0.17, (k / 10) * TAU, 0.5, 0.5)), i);
          if (motif === 'fish') for (const u of [0.36, 0.5]) poly([[u, 0.32], [u + 0.06, 0.32], [u + 0.06, 0.68], [u, 0.68]], i);
          if (motif === 'birds') poly(Array.from({ length: 6 }, (_, k) => polar(0.045, (k / 6) * TAU, 0.3, 0.25)), i);
        }
        ctx.fill();
        for (const t of [low, high]) pen.stroke(paint[2], 0.014 * size, (c) => this.ring(c, t, -1, to));
      }
      const far = -this.sun;
      ctx.fillStyle = withAlpha(look.ink, 0.2);
      ctx.beginPath();
      for (let i = 0; i <= 14; i++) ctx.lineTo(far * this.half(i / 14) * 0.46, (-i / 14) * size + this.half(i / 14) * 0.1);
      for (let i = 14; i >= 0; i--) ctx.lineTo(far * this.half(i / 14) * 1.1, (-i / 14) * size);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i <= 14; i++) ctx.lineTo(far * this.half(i / 14) * 0.78, (-i / 14) * size + this.half(i / 14) * 0.06);
      for (let i = 14; i >= 0; i--) ctx.lineTo(far * this.half(i / 14) * 1.1, (-i / 14) * size);
      ctx.closePath();
      ctx.fill();
      if (shiny) {
        const peak = SHAPES[pot.shape].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
        pen.curve(withAlpha(light(look, clay, 0.9), 0.75), 0.035 * size, [this.on(-0.6 * far, peak + 0.13), this.on(-0.68 * far, peak), this.on(-0.66 * far, peak - 0.12)]);
        pen.disc(withAlpha(light(look, clay, 0.9), 0.75), ...this.on(-0.55 * far, peak + 0.2), 0.022 * size);
      }
    });
    // The mouth
    const rim = light(look, clay, 0.16);
    pen.ball(rim, 0, -size, lip * 1.04, lip * 0.3);
    pen.disc(deep(look, clay, 0.78), 0, -size + lip * 0.02, lip * 0.84, lip * 0.21);
    if (inside) {
      pen.clip((c) => {
        c.rect(-size, -size * 2, size * 2, size);
        c.ellipse(0, -size + lip * 0.02, lip * 0.84, lip * 0.21, 0, 0, Math.PI);
      }, () => pen.at(0, -size + lip * 0.1, 1, inside));
    }
  }
}

function frog(pen: Pen) {
  const { look } = pen;
  const skin = near(look, 125, look.single ? 0.6 : 0.56);
  pen.blob(skin, [[-0.42, 0.2], [-0.44, -0.2], [-0.2, -0.42], [0.2, -0.42], [0.44, -0.2], [0.42, 0.2]]);
  for (const s of [-1, 1]) {
    pen.ball(skin, s * 0.24, -0.42, 0.15);
    pen.ball(near(look, 48, 0.85), s * 0.24, -0.43, 0.095, undefined, 0, 0.02);
    pen.disc(look.ink, s * 0.24, -0.43, 0.07, 0.035);
    pen.limb(skin, [[s * 0.36, 0.06], [s * 0.5, 0.0], [s * 0.52, 0.1]], [0.06, 0.05, 0.05]);
    for (const k of [-1, 0, 1]) pen.line(skin, 0.045, [s * 0.52, 0.1], [s * 0.52 + k * 0.06, 0.18]);
  }
  pen.arc(look.ink, 0.03, 0, -0.26, 0.24, 0.25, Math.PI - 0.25);
  pen.disc(light(look, skin, 0.5), 0, 0.06, 0.24, 0.12);
}

function hen(pen: Pen, feather: string, wing: string) {
  const { look } = pen;
  const red = near(look, 5, 0.46);
  for (const x of [-0.04, 0.08]) pen.line(near(look, 42, 0.6), 0.035, [x, -0.16], [x + 0.01, 0], [x + 0.08, 0]);
  pen.blob(wing, [[-0.3, -0.4], [-0.52, -0.72], [-0.6, -0.5], [-0.56, -0.34], [-0.34, -0.22]]);
  pen.poly(near(look, 42, 0.7), [[0.4, -0.76], [0.54, -0.7], [0.4, -0.65]]);
  for (const x of [0.2, 0.29, 0.37]) pen.ball(red, x, -0.86, 0.055);
  pen.blob(feather, [[-0.42, -0.42], [-0.2, -0.48], [0.04, -0.52], [0.14, -0.78], [0.3, -0.86], [0.42, -0.74], [0.36, -0.5], [0.28, -0.24], [0, -0.12], [-0.28, -0.18]]);
  pen.blob(wing, [[-0.24, -0.38], [0, -0.44], [0.12, -0.32], [-0.04, -0.2], [-0.2, -0.24]]);
  pen.ball(red, 0.38, -0.6, 0.035, 0.06);
  pen.disc(distinct(feather, [look.ink, look.pale], 90), 0.29, -0.73, 0.028);
}

/** Looks to the right, one unit tall */
function goat(pen: Pen, coat: string, patch: string) {
  const { look } = pen;
  const horn = lerpColor(look.ink, look.pale, 0.5);
  for (const [x, far] of [[-0.26, 1], [0.3, 1], [-0.36, 0], [0.2, 0]]) {
    pen.limb(far ? deep(look, coat, 0.2) : coat, [[x, -0.4], [x + 0.01, -0.2], [x, -0.03]], [0.08, 0.045, 0.04]);
    pen.flat(look.ink, x - 0.045, -0.05, 0.09, 0.05, 0.015);
  }
  pen.limb(coat, [[-0.44, -0.6], [-0.56, -0.72], [-0.52, -0.84]], [0.05, 0.04, 0.02]);
  const body: Dot[] = [[-0.48, -0.5], [-0.36, -0.66], [0, -0.64], [0.32, -0.68], [0.4, -0.46], [0.28, -0.3], [0, -0.26], [-0.36, -0.3]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => pen.disc(patch, -0.1, -0.6, 0.22, 0.18));
  pen.limb(horn, [[0.46, -1.02], [0.38, -1.2], [0.22, -1.24]], [0.045, 0.04, 0.015]);
  pen.limb(coat, [[0.3, -0.56], [0.42, -0.86]], [0.13, 0.1]);
  pen.blob(coat, [[0.36, -1.0], [0.54, -1.06], [0.72, -0.88], [0.76, -0.76], [0.6, -0.74], [0.4, -0.8]]);
  pen.limb(patch, [[0.38, -0.96], [0.22, -0.94], [0.16, -0.84]], [0.05, 0.055, 0.02]);
  pen.disc(distinct(coat, [look.ink, look.pale], 90), 0.54, -0.93, 0.03);
  pen.limb(patch, [[0.6, -0.76], [0.6, -0.62]], [0.05, 0.012]);
}

// ── People in the yard ─────────

interface Yard {
  pen: Pen;
  look: Look;
  paints: readonly string[];
  wood: string;
  who: (k: number, kind: 'woman' | 'man' | 'child', more?: Partial<Wear>) => Wear;
  person: (x: number, y: number, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean, size?: number) => void;
  /** Another jar of the yard, by number */
  jar: (x: number, y: number, size: number, k: number, more?: Partial<Pot>, inside?: (pen: Pen) => void) => Jar;
}
const TALL = 0.8;
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' };
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.5], [-0.1, -0.44]], feet: [[-0.13, 0], [0.13, 0]], face: 1, mood: 'smile' };
const KNEEL: Pose = { hip: [-0.08, -0.17], neck: [0.02, -0.47], hands: [[0.24, -0.44], [0.16, -0.3]], feet: [[-0.2, -0.03], [-0.22, -0.02]], knees: [[0.12, -0.06], [0.1, -0.05]], face: 1, mood: 'calm' };

const brush = (color: string, wood: string, turn = 0) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.rod(wood, 0.016, [[-0.05, 0.03], [0.09, -0.05]]);
  p.limb(color, [[0.09, -0.05], [0.13, -0.075]], [0.017, 0.006], 0.01);
}, turn);

function bowlOf(pen: Pen, clay: string, paint: string, x: number, y: number, w: number) {
  pen.form(clay, (c) => {
    c.moveTo(x - w / 2, y - w * 0.34);
    c.quadraticCurveTo(x - w * 0.42, y, x - w * 0.18, y);
    c.lineTo(x + w * 0.18, y);
    c.quadraticCurveTo(x + w * 0.42, y, x + w / 2, y - w * 0.34);
    c.closePath();
  });
  pen.ball(light(pen.look, clay, 0.2), x, y - w * 0.34, w / 2, w * 0.14);
  pen.disc(paint, x, y - w * 0.33, w * 0.4, w * 0.095);
}

/** At a large jar, which stands at x = 0 and is about 0.45 wide to each side */
const AT_JAR: readonly { size: number; shape?: number; done?: number; inside?: (pen: Pen, look: Look) => void; draw: (yard: Yard, k: number, size: number) => void }[] = [
  { // So large that it needs a ladder
    size: 1.34,
    shape: 0,
    done: 0.7,
    draw: ({ pen, wood, person, who, paints }, k, size) => {
      const [foot, tip]: [Dot, Dot] = [[0.58 * size, 0.07], [0.2 * size, -1.0 * size]];
      for (const d of [-0.05, 0.05]) pen.rod(wood, 0.026, [[foot[0] + d, foot[1]], [tip[0] + d, tip[1]]]);
      for (let i = 1; i < 11; i++) {
        const [x, y] = between(foot, tip, i / 11);
        pen.rod(wood, 0.018, [[x - 0.05, y], [x + 0.05, y]]);
      }
      const [x, y] = between(foot, tip, 0.42);
      person(x + 0.02, y, who(k, 'woman'), { hip: [0.0, -0.45], neck: [0.03, -0.76], hands: [[0.27, -0.88], [0.18, -0.62]], feet: [[0.02, -0.08], [-0.04, 0.02]], face: 1, mood: 'smile' }, { held: [brush(paints[k % paints.length], wood), null] }, true, 0.94);
      person(foot[0] + 0.26, 0.09, who(k + 1, 'man'), { ...WALK, hands: [[0.24, -0.62], [0.22, -0.54]], feet: [[-0.1, 0], [0.08, 0]], nod: -0.3, mood: 'open' }, {}, true);
    },
  },
  { // Paints with a long brush
    size: 1.06,
    done: 0.7,
    draw: ({ pen, person, who, paints, wood }, k, size) => {
      const color = paints[(k + 1) % paints.length];
      person(0.6 * size, 0.06, who(k, 'woman'), { ...STAND, neck: [0.04, -0.77], hands: [[0.28, -0.68], [0.05, -0.42]], face: 1, mood: 'calm' }, { held: [brush(color, wood), (p) => bowlOf(p, light(p.look, wood, 0.3), color, 0.02, 0.05, 0.13)] }, true);
      void pen;
    },
  },
  { // Fingers paint as well
    size: 0.98,
    done: 0.64,
    draw: ({ person, who, paints, pen }, k, size) => {
      person(0.52 * size, 0.07, who(k, 'child'), { ...WALK, hands: [[0.26, -0.66], [-0.1, -0.44]], feet: [[-0.08, 0], [0.07, 0]], mood: 'laugh' }, {}, true, 0.78);
      person(-0.56 * size, 0.08, who(k + 1, 'child'), { ...STAND, hands: [[-0.2, -0.94], [0.18, -0.62]], mood: 'laugh' }, {}, false, 0.68);
      for (const [i, [x, y]] of ([[0.22, -0.52], [0.27, -0.44], [0.2, -0.36]] as const).entries()) for (const d of [0, 1, 2, 3]) pen.disc(paints[(k + i) % paints.length], x * size + d * 0.022 - 0.03, y * size - (d === 1 || d === 2 ? 0.03 : 0.015), 0.011, 0.02);
    },
  },
  { // A frog lives inside
    size: 0.92,
    shape: 2,
    inside: (pen) => pen.at(0, 0.02, 0.42, (p) => frog(p), 0, false, 0.03),
    draw: ({ person, who }, k, size) => {
      person(0.66 * size, 0.06, who(k, 'child'), { ...STAND, hands: [[-0.12, -0.74], [0.15, -0.46]], face: -1, mood: 'open' }, {}, false, 0.84);
    },
  },
  { // Who is in there?
    size: 0.9,
    shape: 2,
    inside: undefined,
    draw: ({ person, who, pen }, k, size) => {
      const lip = 0.3 * size;
      pen.clip((c) => {
        c.rect(-1, -2.2, 2, 2.2 - size + 0.005);
        c.ellipse(0, -size, lip * 0.84, lip * 0.21, 0, 0, Math.PI);
      }, () => person(0, -size + 0.3, who(k, 'child', { hat: 'none' }), { ...STAND, hands: [[-0.16, -0.46], [0.16, -0.46]], mood: 'laugh' }, {}, false, 0.86));
      for (const s of [-1, 1]) for (const i of [0, 1, 2]) pen.limb(who(k, 'child').skin, [[s * (0.13 + i * 0.026), -size - 0.01], [s * (0.13 + i * 0.026), -size + 0.05]], [0.012, 0.011]);
      person(-0.7 * size, 0.06, who(k + 1, 'woman'), { ...STAND, hands: [[-0.2, -0.76], [0.13, -0.46]], arms: [-1, -1], mood: 'open' });
    },
  },
  { // The master looks very closely
    size: 1.1,
    shape: 1,
    draw: ({ person, who, paints, look }, k, size) => {
      const wear = who(k, 'man', { specs: paints[(k + 2) % paints.length], style: 6 });
      person(-0.6 * size, 0.06, { ...wear, hair: distinct(wear.skin, [lerpColor(look.ink, look.pale, 0.78), look.ink], 60) }, { hip: [-0.06, -0.45], neck: [0.09, -0.72], hands: [[-0.06, -0.42], [-0.12, -0.44]], feet: [[-0.1, 0], [0.02, 0]], arms: [-1, -1], face: 1, mood: 'calm' });
    },
  },
  { // The hen thinks it is a nest
    size: 0.96,
    shape: 3,
    draw: ({ pen, person, who, look, paints }, k, size) => {
      pen.at(0, -size - 0.0, 0.36, (p) => hen(p, light(look, paints[k % paints.length], 0.5), paints[k % paints.length]), 0, k % 2 > 0, 0.03);
      person(0.6 * size, 0.06, who(k, 'woman'), { ...STAND, neck: [0.03, -0.77], hands: [[0.2, -1.0], [0.14, -0.46]], face: 1, mood: 'laugh' }, {}, true);
    },
  },
];

/** Between two large jars, about one unit wide */
const BESIDE: readonly ((yard: Yard, k: number) => void)[] = [
  ({ pen, person, who, paints, wood, look }, k) => { // Women mix colours
    person(-0.3, 0, who(k, 'woman'), { ...CROSSED, hands: [[-0.06, -0.16], [0.1, -0.2]], mood: 'laugh' }, {}, false, 1.05);
    person(0.32, 0.01, who(k + 1, 'woman'), { ...CROSSED, face: -1, mood: 'smile' }, {}, false, 1.05);
    for (let i = 0; i < 5; i++) bowlOf(pen, i % 2 ? wood : light(look, wood, 0.35), paints[(k + i) % paints.length], -0.36 + i * 0.18, 0.13 - (i % 2) * 0.05, 0.16);
    pen.rod(wood, 0.026, [[-0.18, 0.03], [-0.1, -0.16]]);
  },
  ({ person, who, jar }, k) => { // Carries a jar home on her head
    person(-0.14, 0.05, who(k, 'woman', { hat: 'wrapped' }), { ...WALK, hands: [[0.16, -1.12], [-0.12, -0.44]], arms: [-1, 1] });
    jar(-0.1, -0.86, 0.34, k + 3);
    person(0.3, 0.06, who(k + 1, 'child'), { ...WALK, hands: [[0.02, -0.98], [-0.1, -0.44]], arms: [-1, 1], mood: 'laugh' }, {}, false, 0.72);
    jar(0.33, -0.5, 0.2, k + 5);
  },
  ({ pen, person, who, jar, paints, wood }, k) => { // Smooths a small one
    jar(0.08, 0.06, 0.52, k + 2, { done: 0.4 });
    person(-0.36, 0.05, who(k, 'man'), KNEEL, { held: [brush(paints[k % paints.length], wood), null] }, false, 1.1);
    jar(0.44, 0.09, 0.3, k + 4);
    void pen;
  },
  ({ pen, person, who, jar, wood }, k) => { // Two carry one on a pole, very slowly
    person(-0.42, 0.05, who(k, 'man'), { ...WALK, hands: [[0.12, -0.84], [-0.06, -0.84]], arms: [-1, 1], mood: 'puff' });
    person(0.42, 0.05, who(k + 1, 'man'), { ...WALK, hands: [[0.12, -0.84], [-0.06, -0.84]], arms: [-1, 1], mood: 'puff' });
    jar(0, -0.12, 0.42, k + 1);
    for (const s of [-1, 1]) pen.line(light(pen.look, wood, 0.4), 0.018, [0, -0.66], [s * 0.1, -0.5]);
    pen.rod(wood, 0.034, [[-0.62, -0.68], [0, -0.64], [0.62, -0.68]]);
  },
  ({ pen, jar, look, paints }, k) => { // Hen with children among the little ones
    jar(-0.34, 0, 0.44, k + 1);
    jar(0.36, -0.02, 0.5, k + 6);
    jar(0.02, 0.05, 0.36, k + 2);
    pen.at(-0.08, 0.16, 0.24, (p) => hen(p, light(look, paints[(k + 1) % paints.length], 0.6), paints[(k + 1) % paints.length]), 0, false, 0.04);
    for (let i = 0; i < 3; i++) pen.at(0.14 + i * 0.11, 0.17 - (i % 2) * 0.02, 0.1, (p) => {
      p.ball(near(look, 48, 0.8), 0, -0.36, 0.42, 0.34);
      p.ball(near(look, 48, 0.8), 0.24, -0.72, 0.24);
      p.disc(look.ink, 0.32, -0.76, 0.05);
      p.facet(near(look, 24, 0.55), [0.44, -0.76], [0.64, -0.68], [0.44, -0.62]);
    }, 0, true, 0.09);
  },
  ({ pen, look, person, who, jar, paints }, k) => { // The goat eats the shawl
    pen.at(-0.24, 0.05, 0.56, (p) => goat(p, light(look, near(look, 30, 0.6), 0.6), near(look, 22, 0.36)), 0, false, 0.03);
    person(0.42, 0.05, who(k, 'woman'), { ...STAND, hands: [[-0.16, -0.68], [0.18, -0.84]], face: -1, mood: 'open' });
    const cloth = paints[k % paints.length];
    pen.limb(cloth, [[0.18, -0.4], [0.24, -0.34], [0.34, -0.48]], [0.03, 0.05, 0.03]);
    jar(-0.56, 0.03, 0.36, k + 2);
  },
  ({ person, who, jar, look, pen }, k) => { // Baby takes a bath
    pen.disc(withAlpha(look.ink, 0.2), 0.12, 0.05, 0.42, 0.06);
    person(-0.44, 0.05, who(k, 'woman'), { ...KNEEL, hands: [[0.3, -0.38], [0.26, -0.42]], mood: 'shut' }, {}, false, 1.1);
    pen.at(0.12, -0.08, 0.6, (p) => drawPerson(p, who(k + 1, 'child', { hat: 'none', style: 0 }), { ...STAND, hip: [0, -0.1], neck: [0, -0.36], hands: [[-0.3, -0.6], [0.3, -0.6]], arms: [-1, -1], feet: [[-0.03, -0.02], [0.03, -0.02]], mood: 'laugh' }), 0, false, 0.018);
    jar(0.12, 0.05, 0.3, k, { shape: 2, bands: [] });
    const foam = lerpColor(look.pale, near(look, 205, 0.8), look.single ? 0 : 0.15);
    for (const [x, y, r] of [[-0.02, -0.27, 0.04], [0.05, -0.29, 0.05], [0.13, -0.28, 0.045], [0.21, -0.29, 0.05], [0.27, -0.26, 0.035], [0.3, -0.42, 0.025], [0.36, -0.52, 0.018]]) pen.ball(foam, x, y, r, undefined, 0, 0.008);
  },
];

/** A flat crown on a bent trunk, in the light from the left; its foot is at y = 0 */
function shadeTree(pen: Pen, leaf: string, bark: string, h: number) {
  const { look } = pen;
  pen.limb(bark, [[0, 0.02], [0.03, -h * 0.4], [-0.02, -h * 0.72]], [0.07, 0.05, 0.045]);
  for (const [x, y] of [[-0.42, -0.94], [0.36, -0.96], [-0.1, -1.06]]) pen.limb(bark, [[0, -h * 0.6], [x * 0.5, -h * 0.78], [x, y * h]], [0.045, 0.032, 0.014]);
  for (const [x, y, w, tone] of [[-0.42, -0.94, 0.42, 0], [0.4, -0.98, 0.44, 0], [-0.02, -1.12, 0.5, 1]] as const) {
    pen.form(tone ? light(look, leaf, 0.12) : leaf, (c) => {
      c.moveTo(x - w, y * h + 0.07);
      for (let i = 0; i < 6; i++) {
        const a = Math.PI * (1 + i / 6);
        const b = Math.PI * (1 + (i + 1) / 6);
        const [ex, ey] = [x + Math.cos(b) * w, y * h + 0.07 + Math.sin(b) * 0.22];
        const [mx, my] = [x + Math.cos((a + b) / 2) * w * 1.18, y * h + 0.07 + Math.sin((a + b) / 2) * 0.3];
        c.quadraticCurveTo(mx, my, ex, ey);
      }
      c.quadraticCurveTo(x, y * h + 0.15, x - w, y * h + 0.07);
    });
    for (let i = 0; i < 5; i++) pen.arc(light(look, leaf, 0.32), 0.012, x - w * 0.5 + i * w * 0.25, y * h - 0.02 + (i % 2) * 0.05, 0.05, Math.PI * 1.1, Math.PI * 1.7);
  }
}

// scheme-mode: semantic — bg and warm foregrounds for the yard, all foregrounds for paint and cloth
export const paintedWaterJars: PatternGenerator = {
  name: 'painted-water-jars',
  displayName: 'Painted Water Jars',
  description:
    'Big clay water jars stand in a shady yard, painted with birds, combs, waves and lizards that run around the belly. Women mix colours, children draw with a finger, a frog lives inside one and the largest needs a ladder.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jarSize = getParam(options, paramDefs, 'jarSize');
    const painting = getParam(options, paramDefs, 'painting');
    const yard = getParam(options, paramDefs, 'yard');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 72);
    const [slideX, slideY, wallRow] = rolls(forkRand(rand), 3);
    const deal = forkRand(rand);
    const atJar = dealer(AT_JAR, deal, 3);
    const beside = dealer(BESIDE, deal, 4);
    const cellAt = forkPlaces(rand);
    const potAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.98 * jarSize + 1.12, 0.92 * jarSize + 0.62];
    const [offX, offY] = [(slideX - 0.5) * across, down * 0.34 + (slideY - 0.5) * 0.3];
    const reach = halfX + 0.1;

    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const paints = colors.map((color) => toned(look, color, 0.5));
    const sand = night
      ? toned(look, lerpColor(bg, near(look, 34, 0.6), 0.42), 0.2)
      : lerpColor(bg, look.single ? colors[0] : near(look, 38, 0.7), look.single ? 0.2 : 0.46);
    const wood = near(look, 28, 0.4);
    const clays = [
      lerpColor(near(look, 14, 0.46), near(look, 32, 0.5), 0.32),
      lerpColor(ink, near(look, 14, 0.4), 0.22),
      lerpColor(pale, near(look, 36, 0.74), look.single ? 0.12 : 0.34),
      near(look, 38, 0.62),
      lerpColor(near(look, 10, 0.34), ink, 0.12),
    ].map((color) => (contrastRatio(color, sand) < 1.25 ? toned(look, color, night ? 0.5 : 0.36) : color));

    const makePot = (own: Rand): Pot => {
      const [shape, tone, gloss, extra, order, a, b] = rolls(own, 7);
      const clay = pick(clays, tone);
      const strong = [ink, pale, ...paints];
      const first = distinct(clay, [strong[Math.floor(a * strong.length)], pale, ink], 110);
      const second = distinct(first, [strong[Math.floor(b * strong.length)], pale, ink, ...paints], 120);
      const dark = distinct(clay, [ink, pale], 90);
      const count = Math.max(1, Math.round(painting * 4 + extra * 1.2));
      const list = SHAPES[Math.floor(shape * SHAPES.length)];
      const peak = list.reduce((x, y) => (y[1] > x[1] ? y : x))[0];
      // A wide band over the belly, narrow ones above and below it
      const spots = [[peak - 0.13, peak + 0.14, 1], [peak + 0.17, peak + 0.255, 0], [peak - 0.25, peak - 0.16, 0], [0.88, 0.955, 0], [peak - 0.33, peak - 0.28, 0]] as const;
      const motifs = rolls(own, 5);
      return {
        shape: Math.floor(shape * SHAPES.length),
        glaze: { clay, paint: [first, second, dark], shiny: gloss < 0.5 },
        done: 1,
        bands: spots.slice(0, count).filter(([low]) => low > 0.03).map(([low, high, wide], i) => {
          const motif = wide ? pick(WIDE_MOTIFS, motifs[i]) : pick(NARROW_MOTIFS, motifs[i]);
          const swap = (i + Math.floor(order * 2)) % 2 === 1;
          return {
            low,
            high,
            motif,
            ground: swap ? first : i ? clay : second,
            ink: swap ? second : i ? distinct(clay, [first, dark], 100) : first,
            count: motif === 'lizards' ? 3 : wide ? 5 : motif === 'waves' ? 6 : motif === 'zigzag' || motif === 'triangles' ? 9 : 11,
          };
        }),
      };
    };

    // One wide yard: first the ground of all rows, then everything from the back to the front
    pen.flat(sand, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    const [from, to] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY) / down) + 1];
    const rake = lerpColor(sand, night ? pale : near(look, 20, 0.4), night ? 0.1 : 0.16);
    const shade = night ? withAlpha(ink, 0.45) : withAlpha(lerpColor(ink, near(look, 280, 0.3), look.single ? 0 : 0.4), 0.28);
    for (let row = from; row <= to; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [first, last] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Raked arcs in the sand
      for (let col = first; col <= last; col++) for (const [dx, dy, turn] of [[0.5, 0.26, 0], [0.02, 0.3, Math.PI]] as const) {
        const x = shift + (col + dx) * across;
        for (let i = 0; i < 4; i++) pen.stroke(rake, 0.014, (c) => c.ellipse(x, ground + dy, 0.16 + i * 0.09, 0.05 + i * 0.03, turn, Math.PI, TAU));
      }
      const walled = wrap(row + Math.floor(wallRow * 2), 2) === 0;
      if (walled) {
        // A low wall with a painted edge
        const wallTone = night ? toned(look, lerpColor(bg, near(look, 16, 0.4), 0.6), 0.3) : lerpColor(near(look, 16, 0.6), bg, look.single ? 0.55 : 0.36);
        const [top, base] = [ground - 0.86, ground - 0.24];
        pen.box(wallTone, -reach, top, reach * 2, base - top, 0);
        pen.box(light(look, wallTone, 0.3), -reach, top - 0.035, reach * 2, 0.07, 0);
        pen.clip((c) => c.rect(-reach, top + 0.36, reach * 2, 0.24), () => pen.at(shift, top + 0.36, 1, (p) => weave(p, 9, lerpColor(wallTone, night ? pale : ink, 0.3), wallTone, [-reach - shift, 0, reach - shift, 0.24], 0.24)));
        pen.line(lerpColor(wallTone, night ? pale : ink, 0.3), 0.016, [-reach, top + 0.34], [reach, top + 0.34]);
        for (let i = Math.floor((-reach - shift) / 0.2); i * 0.2 + shift < reach; i++) pen.disc(lerpColor(wallTone, pale, 0.5), shift + i * 0.2, top + 0.26, 0.022);
        pen.flat(shade, -reach, base, reach * 2, 0.06);
      }

      const placeAt = (stage: Pen, col: number, which: number, sun = -1): Yard => ({
        pen: stage,
        look,
        paints,
        wood,
        who: (k, kind, more = {}) => {
          const own = crowdAt(row, col, which, k);
          const wear = wearOf(look, own, sand, paints);
          const [a, b, c, d] = rolls(own, 4);
          const skin = pick([look.skins[1], look.skins[2], look.skins[4], look.skins[5], look.skins[2]], d);
          const top = distinct(skin, [distinct(sand, [wear.top, ...paints, pale], 70), ...paints, pale, ink], 85);
          const base: Partial<Wear> =
            kind === 'woman'
              ? { legs: 'robe', hem: 0.86, hat: b < 0.72 ? 'wrapped' : 'none', style: pick([2, 5, 0, 4], c), sleeve: 0.45, cloth: 1 + Math.floor(a * 9), moustache: false }
              : kind === 'man'
                ? { legs: 'robe', hem: 0.05, low: distinct(top, [pale, ink], 60), hat: b < 0.3 ? 'band' : 'none', style: c < 0.25 ? 6 : 0, sleeve: 0.95, cloth: 1 + Math.floor(a * 9) }
                : { child: true, legs: a < 0.5 ? 'shorts' : 'robe', hem: 0.05, low: distinct(top, [pale, ink], 60), hat: 'none', style: pick([0, 5, 0, 2], c), sleeve: 0.45, cloth: 1 + Math.floor(a * 9), specs: undefined, moustache: false };
          const made = { ...wear, skin, top, trim: distinct(top, [pick(paints, a), pale, ...paints, ink], 100), hair: distinct(skin, [pick(look.hairs.slice(0, 3), c), ink, pale], 45), ...base, ...more };
          return { ...made, hatColor: b < 0.4 ? made.top : distinct(made.hair, [pick(paints, c), ...paints], 80) };
        },
        person: (px, py, wear, pose, extra = {}, mirror = false, size = 1) => {
          stage.disc(shade, px - sun * 0.09 * size, py + 0.015, 0.22 * size, 0.032);
          stage.at(px, py, TALL * size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.016);
        },
        jar: (px, py, size, k, more = {}, inside) => {
          const jar = new Jar(stage, { ...makePot(potAt(row, col, which, k)), ...more }, size, sun);
          if (py > -0.05) stage.disc(shade, px - sun * size * 0.26, py + 0.02, size * 0.62, size * 0.08);
          stage.at(px, py, 1, (p) => new Jar(p, jar.pot, size, sun).draw(inside));
          return jar;
        },
      });

      for (let col = first; col <= last; col++) {
        const x = shift + col * across;
        const [flip, serial, grow, there] = rolls(cellAt(row, col), 4);
        const k = Math.floor(serial * 24);
        // Trees and smaller jars stand behind
        const mid = x + across * 0.5;
        const [tree, treeSize, bx] = rolls(cellAt(row, col, 1), 3);
        if (tree < 0.36) {
          pen.disc(shade, mid + 0.24, ground - 0.1, 0.8, 0.14);
          pen.at(mid, ground - 0.16, 1, (p) => shadeTree(p, near(look, 130, look.single ? 0.4 : 0.42), near(look, 22, 0.32), 0.92 + treeSize * 0.18), 0, treeSize < 0.5);
        } else {
          const back = placeAt(pen, col, 4);
          for (const [i, dx] of [-0.3, 0.02, 0.32].entries()) if (i !== 1 || bx < 0.7) back.jar(mid + dx, ground - 0.14 - (i % 2) * 0.05, (0.46 + ((i * 5 + k) % 4) * 0.05) * (0.5 + jarSize * 0.5), i);
        }
        const scene = atJar(row, col);
        const size = scene.size * jarSize * (0.96 + grow * 0.08);
        pen.at(x, ground, 1, (stage) => {
          const place = placeAt(stage, col, 0, flip < 0.5 ? 1 : -1);
          const pot: Partial<Pot> = { ...(scene.shape === undefined ? {} : { shape: scene.shape }), ...(scene.done && there < yard + 0.1 ? { done: scene.done } : {}) };
          if (scene.shape !== undefined) {
            // The bands follow the shape that the scene needs
            const own = makePot(potAt(row, col, 0, 0));
            const peak = (n: number) => SHAPES[n].reduce((p, q) => (q[1] > p[1] ? q : p))[0];
            const move = peak(scene.shape) - peak(own.shape);
            pot.bands = own.bands.map((band) => (band.high > 0.93 && band.low > 0.85 ? band : { ...band, low: band.low + move, high: band.high + move })).filter((band) => band.low > 0.03 && band.high < 0.96);
          }
          place.jar(0, 0, size, 0, pot, scene.inside && ((p) => scene.inside?.(p, look)));
          if (there < yard + 0.1) scene.draw(place, k + 1, size);
        }, 0, flip < 0.5);
      }
      for (let col = first; col <= last; col++) {
        const x = shift + (col + 0.5) * across;
        const [flip, serial, there] = rolls(cellAt(row, col, 2), 3);
        pen.at(x, ground + 0.12, 1, (stage) => {
          const place = placeAt(stage, col, 1, flip < 0.5 ? 1 : -1);
          const k = Math.floor(serial * 24);
          const mat = paints[wrap(col + row, paints.length)];
          if (there < 0.05 + yard) {
            const flat = (c: Ctx) => {
              c.moveTo(-0.5, -0.1);
              c.lineTo(0.5, -0.1);
              c.lineTo(0.6, 0.16);
              c.lineTo(-0.6, 0.16);
              c.closePath();
            };
            if (beside(row, col) === BESIDE[0] || wrap(col + row, 3) === 0) {
              stage.form(mat, flat);
              stage.clip(flat, () => weave(stage, 1 + (k % 9), distinct(mat, [pale, ...paints], 80), mat, [-0.6, -0.1, 0.6, 0.16], 0.12));
            }
            beside(row, col)(place, k);
          } else for (const [i, dx] of [-0.26, 0.2].entries()) place.jar(dx, i * 0.05, 0.44 - i * 0.1, i + 8);
        }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
