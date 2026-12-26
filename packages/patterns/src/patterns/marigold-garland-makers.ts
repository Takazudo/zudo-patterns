import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'garlandSize', label: 'Garland Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flowers', label: 'Flowers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'market', label: 'Market', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** The end of a long cloth over the hair; `drawHead` adds the part behind */
  veil(pen: Pen, color: string, front: boolean) {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.0 : 0.7, -0.5);
      c.bezierCurveTo(0.9, -1.45, -0.8, -1.5, -1.14, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -1.1, 1.0);
      c.quadraticCurveTo(front ? -0.9 : -0.6, 0, front ? -0.8 : -0.42, -0.36);
      c.quadraticCurveTo(0.1, -0.9, front ? 1.0 : 0.7, -0.5);
    });
    pen.curve(light(pen.look, color, 0.55), 0.09, [[front ? 0.86 : 0.6, -0.6], [0.1, -0.86], [front ? -0.74 : -0.36, -0.44], [front ? -0.98 : -0.66, 0.2], [-1.0, 0.86]]);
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

// ── Animals ─────────

/** From the front, one unit tall */
function sittingCat(pen: Pen, fur: string, mark: string, awake = true) {
  const { look } = pen;
  pen.limb(fur, [[0.2, -0.06], [0.4, -0.05], [0.44, -0.24], [0.36, -0.36]], [0.05, 0.05, 0.045, 0.03]);
  const body: Dot[] = [[0, -0.66], [0.15, -0.56], [0.23, -0.34], [0.27, -0.1], [0.2, 0], [-0.2, 0], [-0.27, -0.1], [-0.23, -0.34], [-0.15, -0.56]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) pen.limb(mark, [[s * 0.3, -0.46 + i * 0.11], [s * 0.16, -0.44 + i * 0.11], [s * 0.09, -0.46 + i * 0.11]], [0.024, 0.018, 0.003], 0);
    pen.disc(light(look, fur, 0.55), 0, -0.34, 0.09, 0.2);
  });
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.075, -0.34], [s * 0.07, -0.05]], [0.052, 0.045]);
    pen.ball(light(look, fur, 0.4), s * 0.08, -0.03, 0.062, 0.036);
  }
  pen.at(0, -0.76, 0.2, (head) => {
    for (const s of [-1, 1]) {
      head.poly(fur, [[s * 0.98, 0], [s * 0.98, -1.24], [s * 0.18, -0.76]]);
      head.facet(near(look, 350, 0.62), [s * 0.84, -0.4], [s * 0.86, -0.98], [s * 0.42, -0.72]);
    }
    head.ball(fur, 0, 0, 1.08, 0.88);
    for (const x of [-0.26, 0, 0.26]) head.limb(mark, [[x, -0.84], [x * 0.8, -0.44]], [0.08, 0.03], 0);
    const line = distinct(fur, [look.ink, look.pale], 80);
    for (const s of [-1, 1]) {
      if (awake) {
        head.ball(near(look, 62, 0.84), s * 0.44, -0.04, 0.23, 0.24, 0, 0.09);
        head.disc(look.ink, s * 0.44, -0.04, 0.09, 0.19);
      } else head.arc(line, 0.1, s * 0.42, -0.08, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
      for (const k of [0, 1]) head.line(line, 0.045, [s * 0.62, 0.3 + k * 0.12], [s * 1.4, 0.2 + k * 0.32]);
    }
    head.disc(near(look, 350, 0.56), 0, 0.24, 0.12, 0.08);
    head.curve(line, 0.07, [[-0.22, 0.4], [-0.1, 0.48], [0, 0.34], [0.1, 0.48], [0.22, 0.4]]);
  }, 0, false, 0.12);
}

/** A small round bird that looks to the right, about one unit long */
function smallBird(pen: Pen, color: string, belly: string, beak: string, legs = true) {
  const { look } = pen;
  if (legs) for (const x of [-0.04, 0.1]) pen.line(deep(look, beak, 0.4), 0.035, [x, -0.2], [x + 0.02, 0], [x + 0.1, 0]);
  pen.poly(deep(look, color, 0.25), [[-0.28, -0.36], [-0.68, -0.5], [-0.62, -0.32], [-0.24, -0.22]]);
  const body: Dot[] = [[-0.34, -0.36], [-0.12, -0.56], [0.06, -0.74], [0.26, -0.78], [0.4, -0.62], [0.36, -0.36], [0.18, -0.16], [-0.12, -0.16]];
  pen.poly(beak, [[0.38, -0.68], [0.6, -0.59], [0.38, -0.54]]);
  pen.blob(color, body);
  pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, 0.24, -0.26, 0.24, 0.22));
  pen.blob(deep(look, color, 0.25), [[-0.3, -0.36], [-0.08, -0.5], [0.1, -0.38], [-0.02, -0.24], [-0.24, -0.26]]);
  pen.disc(distinct(color, [look.ink, look.pale], 90), 0.26, -0.64, 0.04, 0.045);
}

// ── Flowers ─────────

interface Bed {
  orange: string;
  yellow: string;
  red: string;
  white: string;
  leaf: string;
  string: string;
  wicker: string;
  brass: string;
  sack: string;
  cloths: readonly string[];
}
type Bloom = 'orange' | 'yellow' | 'red' | 'white' | 'leaf';

/** Orders of blossoms, buds and leaves along a string */
const STRINGS: readonly (readonly Bloom[])[] = [
  ['orange'],
  ['orange', 'orange', 'orange', 'yellow'],
  ['yellow', 'yellow', 'leaf'],
  ['orange', 'white', 'white', 'white'],
  ['red', 'orange'],
  ['yellow', 'orange', 'red', 'orange'],
  ['orange', 'orange', 'leaf', 'white', 'leaf'],
];

/** A full round blossom with frilled petals */
function blossom(pen: Pen, bed: Bed, kind: Bloom, x: number, y: number, r: number, turn: number) {
  const { ctx, look, pixel } = pen;
  const color = bed[kind];
  const px = r * pixel;
  if (kind === 'leaf') {
    for (const s of [-1, 1]) pen.at(x, y, r, (p) => p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.5, -0.75, 1.5, -0.1);
      c.quadraticCurveTo(0.6, 0.55, 0, 0);
    }, 0.14), turn + (s > 0 ? 0 : Math.PI));
    return;
  }
  if (kind === 'white') {
    pen.ball(color, x, y, r * 0.66, undefined, 0, r * 0.14);
    if (px > 5) pen.disc(deep(look, color, 0.14), x + r * 0.12, y + r * 0.14, r * 0.34);
    return;
  }
  const frill = (outer: number, count: number, by: number) => {
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const [a, b, c] = [polar(outer * 0.88, by + (i / count) * TAU, x, y), polar(outer * 1.22, by + ((i + 0.5) / count) * TAU, x, y), polar(outer * 0.88, by + ((i + 1) / count) * TAU, x, y)];
      if (i === 0) ctx.moveTo(...a);
      ctx.quadraticCurveTo(...b, ...c);
    }
    ctx.closePath();
  };
  if (px < 3) {
    pen.disc(color, x, y, r);
    return;
  }
  frill(r, px > 9 ? 11 : 7, turn);
  ctx.lineWidth = Math.max(r * 0.16, 1.1 / pixel);
  ctx.strokeStyle = deep(look, color, 0.66);
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  if (px > 5) {
    frill(r * 0.7, 8, turn + 0.4);
    ctx.fillStyle = light(look, color, 0.24);
    ctx.fill();
  }
  frill(r * 0.42, 6, turn + 0.9);
  ctx.fillStyle = deep(look, color, 0.24);
  ctx.fill();
}

/** Evenly spaced places along a line of points */
function spaced(points: readonly Dot[], gap: number): [Dot, number][] {
  const spots = sampleLimb(points, [0], points.length > 6 ? 5 : 12);
  const result: [Dot, number][] = [];
  let left = 0;
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (left <= long && long > 0) {
      result.push([[mix(a[0], b[0], left / long), mix(a[1], b[1], left / long)], Math.atan2(b[1] - a[1], b[0] - a[0])]);
      left += gap;
    }
    left -= long;
  }
  return result;
}

/** A thick string of flowers */
function garland(pen: Pen, bed: Bed, points: readonly Dot[], r: number, string: number) {
  const order = STRINGS[wrap(string, STRINGS.length)];
  // On small pictures the blossoms stay round and get fewer
  const size = Math.max(r, 2.6 / pen.pixel);
  const spots = spaced(points, size * 1.62);
  pen.curve(bed.string, size * 0.4, points);
  const draw = (leaves: boolean) => spots.forEach(([[x, y], heading], i) => {
    const kind = order[i % order.length];
    if ((kind === 'leaf') === leaves) blossom(pen, bed, kind, x, y, size, kind === 'leaf' ? heading + Math.PI / 2 : i * 1.7);
  });
  draw(true);
  draw(false);
}

/** A hill of loose flowers, standing on y = 0 */
function heap(pen: Pen, bed: Bed, w: number, h: number, r: number, kind: Bloom, k: number) {
  const { look } = pen;
  const size = Math.max(r, 2.8 / pen.pixel);
  pen.form(deep(look, bed[kind], 0.5), (c) => {
    c.moveTo(-w / 2, 0);
    c.bezierCurveTo(-w * 0.36, -h * 0.5, -w * 0.24, -h, 0, -h);
    c.bezierCurveTo(w * 0.24, -h, w * 0.36, -h * 0.5, w / 2, 0);
    c.closePath();
  });
  const rows = Math.ceil(h / (size * 1.35));
  for (let j = rows; j >= 0; j--) {
    const y = -h * (j / rows);
    // The outline of the hill at this height
    const half = (w / 2) * Math.sqrt(Math.max(0, 1 - j / rows)) ** 1.25;
    const count = Math.max(1, Math.round((half * 2) / (size * 1.7)));
    for (let i = 0; i < count; i++) {
      const x = count === 1 ? 0 : mix(-half, half, i / (count - 1));
      const odd = (i * 7 + j * 5 + k) % 9;
      blossom(pen, bed, odd === 0 ? (kind === 'yellow' ? 'orange' : 'yellow') : kind, x + ((j % 2) - 0.5) * size * 0.7, y - size * 0.3, size * (0.92 + ((i + j) % 3) * 0.07), i + j * 2);
    }
  }
}

/** A flat basket seen a little from above */
function bowl(pen: Pen, bed: Bed, w: number, kind: Bloom, r: number, k: number) {
  const { look } = pen;
  const { wicker } = bed;
  const trace = (c: Ctx) => {
    c.moveTo(-w / 2, -w * 0.26);
    c.quadraticCurveTo(-w * 0.46, 0, -w * 0.28, 0);
    c.lineTo(w * 0.28, 0);
    c.quadraticCurveTo(w * 0.46, 0, w / 2, -w * 0.26);
    c.closePath();
  };
  pen.form(wicker, trace);
  pen.clip(trace, () => {
    for (let i = 0; i < 16; i++) pen.line(deep(look, wicker, 0.35), w * 0.014, [-w / 2 + (i * w) / 15, -w * 0.3], [-w * 0.3 + (i * w * 0.6) / 15, 0]);
    pen.flat(light(look, wicker, 0.25), -w, -w * 0.12, w * 2, w * 0.05);
  });
  pen.ball(light(look, wicker, 0.2), 0, -w * 0.27, w * 0.53, w * 0.13);
  const size = Math.max(r, 2.8 / pen.pixel);
  const count = Math.max(3, Math.round((w * 0.9) / (size * 1.6)));
  for (let j = 0; j < 3; j++) for (let i = 0; i < count - (j ? j - 1 : 1); i++) {
    const wide = count - (j ? j - 1 : 1);
    blossom(pen, bed, (i + j + k) % 6 === 0 ? 'yellow' : kind, ((i - (wide - 1) / 2) / count) * w * 0.94, -w * (0.31 + (2 - j) * 0.055) + j * w * 0.03, size, i + j);
  }
}

// ── People and the others ─────────

interface Market {
  pen: Pen;
  look: Look;
  bed: Bed;
  /** Radius of a blossom on a long garland */
  r: number;
  flowers: number;
  who: (k: number, kind: 'woman' | 'man' | 'child', more?: Partial<Wear>) => Wear;
  person: (x: number, y: number, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean, size?: number) => void;
}
const TALL = 0.92;
const SIT_SIDE: Pose = { hip: [-0.06, -0.1], neck: [0.0, -0.4], hands: [[0.17, -0.24], [0.14, -0.2]], feet: [[0.1, -0.03], [0.02, -0.03]], knees: [[0.2, -0.11], [0.19, -0.07]], face: 1, nod: 0.16, mood: 'calm' };
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' };
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.5], [-0.1, -0.44]], feet: [[-0.14, 0], [0.13, 0]], face: 1, mood: 'smile' };

/** A short string between two hands that runs down to the ground */
const threading = ({ bed }: Market, k: number, side = 0) => (pen: Pen) => {
  garland(pen, bed, side ? [[0.16, -0.22], [0.22, -0.12], [0.3, -0.04], [0.42, -0.02]] : [[-0.09, -0.15], [0, -0.1], [0.09, -0.15]], 0.032, k);
  if (!side) garland(pen, bed, [[0.09, -0.16], [0.2, -0.08], [0.3, -0.02], [0.42, 0]], 0.032, k);
};

const SCENES: readonly ((market: Market, k: number) => void)[] = [
  (market, k) => { // A circle of four around a hill
    const { pen, person, who, bed, r, flowers } = market;
    person(-0.24, -0.14, who(k, 'woman'), { ...CROSSED, mood: 'calm' });
    person(0.26, -0.15, who(k + 1, 'man'), { ...CROSSED, mood: 'laugh' });
    pen.at(0.02, 0.03, 1, (p) => heap(p, bed, 0.62, 0.22 + flowers * 0.16, r * 0.62, 'orange', k));
    person(-0.6, 0.05, who(k + 2, 'woman', { hat: 'veil' }), SIT_SIDE, { across: threading(market, k, 1) });
    person(0.62, 0.05, who(k + 3, 'man', { hat: 'wrapped' }), { ...SIT_SIDE, mood: 'smile' }, { across: threading(market, k + 2, 1) }, true);
  },
  ({ pen, look, bed, r, person, who }, k) => { // The buffalo has been decorated in its sleep
    const hide = lerpColor(lerpColor(look.ink, look.pale, 0.3), near(look, 250, 0.3), look.single ? 0 : 0.25);
    const horn = lerpColor(look.ink, look.pale, 0.62);
    pen.limb(hide, [[-0.72, -0.2], [-0.84, -0.12], [-0.86, 0.02]], [0.025, 0.018, 0.012]);
    pen.blob(hide, [[-0.76, -0.14], [-0.7, -0.36], [-0.44, -0.47], [-0.1, -0.44], [0.12, -0.52], [0.34, -0.4], [0.36, -0.12], [0.24, 0.02], [-0.6, 0.02]]);
    for (const [a, b] of [[-0.5, -0.22], [0.0, 0.26]]) pen.limb(hide, [[a, -0.12], [mix(a, b, 0.6), -0.02], [b, 0.0]], [0.09, 0.05, 0.035]);
    pen.line(deep(look, hide, 0.4), 0.014, [-0.62, -0.02], [-0.44, -0.2], [-0.36, -0.12]);
    garland(pen, bed, [[0.06, -0.5], [0.0, -0.26], [0.1, -0.04]], r * 0.6, 1);
    garland(pen, bed, [[0.18, -0.52], [0.16, -0.26], [0.28, -0.04]], r * 0.6, 4);
    garland(pen, bed, [[-0.44, -0.47], [-0.5, -0.28], [-0.4, -0.08]], r * 0.55, 2);
    pen.at(0.52, -0.2, 0.2, (head) => {
      for (const s of [-1, 1]) head.limb(horn, [[s * 0.5, -0.6], [s * 1.5, -0.8], [s * 1.9, -1.5], [s * 1.4, -1.8]], [0.24, 0.22, 0.15, 0.05], 0.07);
      for (const s of [-1, 1]) head.blob(hide, [[s * 0.7, -0.4], [s * 1.5, -0.34], [s * 1.3, 0.02], [s * 0.8, -0.06]], 0.07);
      head.blob(hide, [[0, -0.95], [0.72, -0.66], [0.6, 0.2], [0.62, 0.8], [0, 1.06], [-0.62, 0.8], [-0.6, 0.2], [-0.72, -0.66]], 0.07);
      head.blob(light(look, hide, 0.35), [[0, 0.36], [0.56, 0.5], [0.56, 0.86], [0, 1.02], [-0.56, 0.86], [-0.56, 0.5]], 0.05);
      for (const s of [-1, 1]) {
        head.disc(look.ink, s * 0.24, 0.66, 0.09, 0.07);
        head.arc(light(look, hide, 0.75), 0.09, s * 0.36, -0.12, 0.19, 0.2, Math.PI - 0.2);
      }
      head.arc(look.ink, 0.07, 0, 0.7, 0.2, 0.5, Math.PI - 0.5);
      garland(head, bed, [[-0.66, -0.66], [0, -0.42], [0.66, -0.66]], 0.17, 3);
    }, 0.1);
    pen.at(-0.32, -0.45, 0.16, (p) => smallBird(p, look.pale, bed.yellow, bed.orange));
    person(-1.02, 0.04, who(k, 'child'), { ...CROSSED, mood: 'laugh' }, {}, false, 0.8);
  },
  ({ pen, look, bed, r, person, who, flowers }, k) => { // Somewhere in there is a bicycle
    const steel = lerpColor(look.ink, look.pale, 0.55);
    const frame = bed.cloths[k % bed.cloths.length];
    for (const x of [-0.36, 0.36]) {
      pen.arc(deep(look, steel, 0.7), 0.045, x, -0.2, 0.2, 0, TAU);
      pen.arc(light(look, steel, 0.4), 0.014, x, -0.2, 0.185, 0, TAU);
      for (let i = 0; i < 10; i++) pen.line(light(look, steel, 0.4), 0.007, [x, -0.2], polar(0.18, (i / 10) * TAU, x, -0.2));
    }
    pen.rod(frame, 0.026, [[-0.36, -0.2], [-0.08, -0.22]]);
    pen.rod(frame, 0.026, [[-0.08, -0.22], [0.26, -0.52]]);
    pen.rod(frame, 0.026, [[0.36, -0.2], [0.24, -0.66]]);
    pen.rod(steel, 0.024, [[0.24, -0.66], [0.3, -0.72], [0.4, -0.68]]);
    pen.ball(steel, -0.08, -0.22, 0.045);
    pen.at(-0.14, -0.4, 1, (p) => heap(p, bed, 0.84, 0.36 + flowers * 0.22, r * 0.72, 'orange', k));
    pen.at(-0.14, -0.42, 1, (p) => {
      garland(p, bed, [[-0.44, 0.02], [-0.2, 0.16], [0.02, 0.02]], r * 0.62, 2);
      garland(p, bed, [[-0.02, 0.02], [0.18, 0.13], [0.4, 0.0]], r * 0.62, 3);
    });
    person(0.62, 0.04, who(k, 'man'), { hip: [0.03, -0.46], neck: [-0.02, -0.77], hands: [[0.24, -0.75], [0.22, -0.7]], feet: [[-0.15, 0], [0.12, 0]], face: 1, mood: 'puff' }, {}, true, 0.96);
  },
  (market, k) => { // The longest one, worn twice, is not finished yet
    const { pen, bed, r, person, who } = market;
    garland(pen, bed, [[-0.34, -0.04], [-0.12, 0.05], [0.12, -0.03], [0.36, 0.05], [0.5, -0.06]], r * 0.66, k);
    person(0.52, 0.02, who(k, 'child', { hat: 'none' }), { ...STAND, hands: [[-0.2, -0.92], [0.2, -0.92]], mood: 'laugh' }, {
      across: (p) => {
        garland(p, bed, [[-0.13, -0.72], [-0.12, -0.44], [0, -0.32], [0.12, -0.44], [0.13, -0.72]], 0.05, k);
        garland(p, bed, [[-0.09, -0.74], [-0.06, -0.58], [0, -0.52], [0.06, -0.58], [0.09, -0.74]], 0.05, k + 1);
      },
    }, false, 0.74);
    person(-0.44, 0.04, who(k + 1, 'woman'), { ...SIT_SIDE, mood: 'shut' }, { across: threading(market, k, 1) });
    pen.at(-0.02, -0.12, 1, (p) => bowl(p, bed, 0.42, 'yellow', r * 0.56, k));
  },
  ({ pen, look, bed, r, person, who }, k) => { // Carries a whole curtain on a pole
    person(0, 0.03, who(k, 'man', { hat: 'wrapped' }), { ...WALK, hands: [[0.2, -0.78], [-0.16, -0.76]], arms: [-1, 1], mood: 'puff' }, {
      across: (p) => p.rod(near(look, 34, 0.5), 0.028, [[-0.72, -0.76], [0, -0.82], [0.72, -0.76]]),
    });
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) {
      const x = s * (0.34 + i * 0.14);
      garland(pen, bed, [[x - 0.045, -0.7], [x - 0.05, -0.36 + i * 0.05], [x, -0.26 + i * 0.05], [x + 0.05, -0.36 + i * 0.05], [x + 0.045, -0.7]], r * 0.5, k + i);
    }
  },
  ({ pen, look, bed, person, who }, k) => { // Tea before the sun comes
    person(-0.3, 0.02, who(k, 'man', { style: 6, hat: 'scarf' }), { ...SIT_SIDE, hands: [[0.12, -0.32], [0.2, -0.36]], nod: 0, mood: 'shut' }, {
      held: [null, (p) => {
        p.poly(look.pale, [[-0.028, -0.05], [0.028, -0.05], [0.02, 0.03], [-0.02, 0.03]]);
        p.flat(near(look, 26, 0.42), -0.024, -0.036, 0.048, 0.02);
      }],
    });
    person(0.34, 0.02, who(k + 1, 'woman'), { ...STAND, hands: [[-0.2, -0.62], [0.13, -0.44]], mood: 'smile' }, {
      held: [(p) => {
        p.arc(deep(look, bed.brass, 0.5), 0.016, -0.02, 0.02, 0.075, Math.PI, TAU);
        p.poly(bed.brass, [[-0.1, 0.12], [-0.2, 0.04], [-0.18, 0.02], [-0.07, 0.06]]);
        p.ball(bed.brass, -0.02, 0.1, 0.095, 0.08);
        p.box(bed.brass, -0.05, 0.01, 0.06, 0.025, 0.01);
      }, null],
    });
    pen.box(deep(look, bed.wicker, 0.15), -0.06, -0.12, 0.24, 0.13, 0.015);
    for (const x of [0.0, 0.06, 0.12]) pen.poly(look.pale, [[x - 0.022, -0.18], [x + 0.022, -0.18], [x + 0.016, -0.12], [x - 0.016, -0.12]]);
  },
  ({ pen, look, bed, r, person, who, flowers }, k) => { // Asleep on the sacks, and two ears in the flowers
    for (const [x, y, s] of [[-0.46, 0.02, 1], [-0.1, 0.03, 1.08], [-0.28, -0.17, 1]] as const) pen.at(x, y, s, (p) => {
      p.blob(bed.sack, [[-0.21, -0.02], [-0.22, -0.17], [-0.06, -0.24], [0.12, -0.22], [0.23, -0.12], [0.2, 0.01]]);
      p.curve(deep(look, bed.sack, 0.3), 0.01, [[-0.12, -0.04], [0, -0.08], [0.13, -0.05]]);
    });
    person(-0.3, -0.36, who(k, 'man', { legs: 'robe', hem: 0.3 }), { hip: [0.08, -0.05], neck: [-0.2, -0.14], hands: [[-0.02, -0.12], [-0.02, -0.05]], feet: [[0.48, -0.02], [0.46, 0.06]], knees: [[0.26, -0.14], [0.27, -0.03]], face: 0, nod: 0.3, mood: 'sleep' });
    pen.at(0.5, 0.03, 1, (p) => {
      p.at(0.05, -0.16 - flowers * 0.13, 0.42, (q) => sittingCat(q, lerpColor(look.ink, look.pale, 0.62), lerpColor(look.ink, look.pale, 0.34)), 0, false, 0.04);
      heap(p, bed, 0.72, 0.18 + flowers * 0.16, r * 0.66, 'yellow', k);
    });
  },
  ({ pen, look, bed, r, person, who }, k) => { // Flowers weigh nothing
    const steel = lerpColor(look.ink, look.pale, 0.66);
    pen.rod(deep(look, bed.wicker, 0.2), 0.03, [[0, 0.02], [0, -0.92]]);
    pen.rod(steel, 0.026, [[-0.5, -0.8], [0.5, -0.94]]);
    for (const [x, y, side] of [[-0.48, -0.8, -1], [0.48, -0.94, 1]] as const) {
      const low = side < 0 ? -0.12 : -0.36;
      for (const d of [-0.17, 0.17]) pen.line(steel, 0.01, [x, y], [x + d, low - 0.05]);
      if (side < 0) person(x, low + 0.015, who(k, 'child'), { ...CROSSED, hands: [[-0.17, -0.5], [0.17, -0.5]], short: 1, mood: 'laugh' }, {}, false, 0.62);
      else pen.at(x, low - 0.03, 1, (p) => heap(p, bed, 0.42, 0.34, r * 0.6, 'orange', k));
      pen.form(bed.brass, (c) => {
        c.moveTo(x - 0.23, low - 0.05);
        c.lineTo(x + 0.23, low - 0.05);
        c.quadraticCurveTo(x, low + 0.1, x - 0.23, low - 0.05);
      });
    }
    person(0.12, 0.05, who(k + 1, 'woman', { hat: 'veil' }), { ...STAND, hands: [[-0.15, -0.44], [0.16, -0.7]], mood: 'open' });
  },
  ({ pen, bed, r, person, who }, k) => { // Baskets on the heads, petals in the air
    person(-0.36, 0.03, who(k, 'woman'), { ...STAND, hands: [[-0.17, -1.08], [0.14, -0.46]], feet: [[-0.1, 0], [0.09, 0]] }, { head: (p) => p.at(0, -0.92, 4.6, (q) => bowl(q, bed, 0.62, 'orange', r * 0.6, k), 0, false, 0.03) }, false, 0.92);
    person(0.12, 0.05, who(k + 1, 'child'), { ...STAND, hands: [[-0.22, -0.98], [0.22, -1]], mood: 'laugh' }, {}, false, 0.68);
    person(0.52, 0.03, who(k + 2, 'child'), { ...WALK, hands: [[0.22, -0.9], [-0.14, -0.6]], mood: 'open' }, {}, true, 0.76);
    for (let i = 0; i < 9; i++) blossom(pen, bed, (['orange', 'yellow', 'white', 'red'] as const)[(i + k) % 4], ...polar(0.26 + (i % 3) * 0.09, Math.PI * (1.05 + i * 0.112), 0.16, -0.52), r * 0.36, i);
  },
  (market, k) => { // Grandmother is faster than all of them
    const { pen, bed, r, person, who, look } = market;
    person(0, -0.1, who(k, 'woman', { hat: 'veil', specs: bed.cloths[k % bed.cloths.length], hair: lerpColor(look.ink, look.pale, 0.74) }), { ...CROSSED, hands: [[-0.13, -0.28], [0.13, -0.24]], mood: 'smile' });
    garland(pen, bed, [[-0.12, -0.34], [-0.02, -0.24], [0.12, -0.31]], r * 0.45, k);
    // Three rings are ready
    for (const [x, s] of [[-0.52, 1], [0.54, 2], [-0.02, 3]] as const) {
      for (const lift of [0, 0.075]) garland(pen, bed, Array.from({ length: 13 }, (_, i): Dot => polar(1, (i / 12) * TAU)).map(([a, b]): Dot => [x + a * 0.19, -0.03 - lift + b * 0.075]), r * 0.55, k + s);
    }
    person(0.98, 0.02, who(k + 1, 'man'), { ...SIT_SIDE, mood: 'open' }, { across: threading(market, k, 1) }, true);
  },
];

// scheme-mode: semantic — the deepest foreground hue for the ground, warm ones for the flowers
export const marigoldGarlandMakers: PatternGenerator = {
  name: 'marigold-garland-makers',
  displayName: 'Marigold Garland Makers',
  description:
    'Before dawn the flower market is awake: makers sit in circles and thread marigolds, thick garlands swing from beams and lie on a sleeping buffalo, a bicycle has vanished under its load and a small boy wears the longest one twice.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const garlandSize = getParam(options, paramDefs, 'garlandSize');
    const flowers = getParam(options, paramDefs, 'flowers');
    const market = getParam(options, paramDefs, 'market');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 70);
    const [slideX, slideY, tint] = rolls(forkRand(rand), 3);
    const sceneAt = dealer(SCENES, forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.16, 1.7];
    const [offX, offY] = [(slideX - 0.5) * across, down * 0.36 + (slideY - 0.5) * 0.24];
    const reach = halfX + 0.1;
    const r = 0.068 * garlandSize;

    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const cloths = colors.map((color) => toned(look, color, night ? 0.62 : 0.56));
    const warm = [nearestHue(colors, 40), nearestHue(colors, 10)];
    const blend = lerpColor(warm[0], warm[1], 0.42);
    const bed: Bed = {
      orange: look.single ? near(look, 36, 0.64) : toned(look, blend, Math.max(0.56, Math.min(0.72, levelOf(look, blend)))),
      yellow: look.single ? near(look, 46, 0.84) : lerpColor(near(look, 46, 0.8), warm[0], 0.4),
      red: look.single ? near(look, 8, 0.44) : lerpColor(warm[1], ink, 0.12),
      white: lerpColor(pale, '#ffffff', 0.3),
      leaf: near(look, 130, look.single ? 0.4 : 0.46),
      string: toned(look, near(look, 120, 0.4), 0.26),
      wicker: near(look, 34, 0.5),
      brass: near(look, 44, 0.66),
      sack: lerpColor(near(look, 36, 0.7), lerpColor(ink, pale, 0.66), 0.5),
      cloths,
    };
    // The coolest colours stand for the hour before the sun
    const cool = look.single ? colors : [205, 280, 160].map((hue) => nearestHue(colors, hue));
    const first = Math.floor(tint * 3);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.2 - down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = cool[wrap(row + first, cool.length)];
      const air = toned(look, lerpColor(hue, ink, 0.12), look.single ? 0.2 : 0.24);
      const mist = lerpColor(air, look.single ? pale : hue, 0.18);
      const floor = lerpColor(toned(look, hue, look.single ? 0.32 : 0.36), pale, 0.06);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      pen.flat(air, -reach, top, reach * 2, down);
      // Hills of flowers far behind, in the colour of the air
      const far = 0.72;
      for (let i = Math.floor((-halfX - shift) / far) - 1; i * far + shift < halfX + 1; i++) {
        const [a, b, c] = rolls(cellAt(row, i, 9), 3);
        const [x, w, h] = [shift + i * far + a * 0.2, 0.6 + b * 0.3, 0.42 + c * 0.42];
        pen.form(lerpColor(mist, bed.orange, 0.14), (p) => {
          p.moveTo(x - w, ground - 0.2);
          p.bezierCurveTo(x - w * 0.5, ground - 0.2 - h * 0.6, x - w * 0.3, ground - 0.2 - h, x, ground - 0.2 - h);
          p.bezierCurveTo(x + w * 0.3, ground - 0.2 - h, x + w * 0.5, ground - 0.2 - h * 0.6, x + w, ground - 0.2);
          p.closePath();
        }, 0);
        for (let k = 0; k < 9; k++) pen.disc(lerpColor(mist, bed.orange, 0.3), x + ((k % 3) - 1) * 0.15 + (Math.floor(k / 3) % 2) * 0.07, ground - 0.3 - Math.floor(k / 3) * 0.1, 0.028);
      }
      pen.box(floor, -reach, ground - 0.24, reach * 2, 0.46);
      for (let i = Math.floor((-halfX - shift) / 0.3) - 1; i * 0.3 + shift < halfX; i++) {
        const [a, b, c] = rolls(cellAt(row, i, 8), 3);
        const [x, y] = [shift + (i + a) * 0.3, ground - 0.18 + b * 0.36];
        if (c < 0.4 + flowers * 0.5) blossom(pen, bed, pick(['orange', 'yellow', 'orange', 'white'], c * 1.1), x, y, r * 0.3, a * 6);
        else pen.line(deep(look, floor, 0.2), 0.012, [x - 0.05, y], [x + 0.05, y]);
      }

      // The beam with its garlands: long chains at the posts, loops in between
      const beam = top + 0.13;
      const bamboo = lerpColor(near(look, 40, 0.6), bed.leaf, 0.2);
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        pen.rod(bamboo, 0.055, [[x, ground - 0.2], [x, beam]]);
        for (const t of [0.25, 0.5, 0.75]) pen.line(deep(look, bamboo, 0.35), 0.014, [x - 0.026, mix(ground - 0.2, beam, t)], [x + 0.026, mix(ground - 0.2, beam, t)]);
      }
      const layers = 1 + Math.round(flowers * 2);
      for (let col = from; col <= to; col++) {
        const x0 = shift + (col - 0.5) * across;
        const [a, b, c, d] = rolls(cellAt(row, col, 2), 4);
        // Between the posts
        const loop = (t0: number, t1: number, drop: number, string: number, size = r) => {
          const [l, w] = [x0 + across * t0, across * (t1 - t0)];
          garland(pen, bed, [0, 0.1, 0.25, 0.42, 0.58, 0.75, 0.9, 1].map((t): Dot => [l + w * (0.5 - 0.5 * Math.cos(t * Math.PI)), beam + drop * Math.sin(t * Math.PI) ** 0.8]), size, string);
        };
        const strings = Math.floor(a * 7);
        // A lamp that has been burning all night
        const [lx, ly] = [x0 + across * (0.5 + (d - 0.5) * 0.1), beam + 0.3];
        const glow = ctx.createRadialGradient(lx, ly, 0.03, lx, ly, 0.62);
        glow.addColorStop(0, withAlpha(bed.yellow, 0.55));
        glow.addColorStop(1, withAlpha(bed.yellow, 0));
        pen.disc(glow, lx, ly, 0.62);
        pen.line(ink, 0.012, [lx, beam], [lx, ly - 0.08]);
        if (layers > 2) loop(0.02, 0.98, 0.52 + b * 0.08, strings, r * 1.08);
        if (layers > 1) for (const [t0, t1, i] of [[0.02, 0.5, 1], [0.5, 0.98, 2]]) loop(t0, t1, 0.36 + (i === 1 ? c : b) * 0.08, strings + i + 1);
        else loop(0.02, 0.98, 0.4 + b * 0.1, strings, r * 1.08);
        for (const [t0, t1, i] of [[0.02, 0.34, 1], [0.34, 0.66, 2], [0.66, 0.98, 3]]) loop(t0, t1, 0.17, strings + i + 3, r * 0.86);
        pen.poly(bed.brass, [[lx - 0.05, ly - 0.09], [lx + 0.05, ly - 0.09], [lx + 0.1, ly - 0.01], [lx - 0.1, ly - 0.01]]);
        pen.ball(lerpColor(bed.yellow, pale, 0.6), lx, ly + 0.03, 0.055, undefined, 0, 0.01);
        // Chains along the post
        const chains = 1 + Math.round(flowers * 2);
        for (let i = 0; i < chains; i++) {
          const dx = (i - (chains - 1) / 2) * r * 2.3;
          const long = 0.5 + wrap(i * 3 + Math.floor(c * 5), 3) * 0.12 + flowers * 0.14;
          garland(pen, bed, [[x0 + dx, beam], [x0 + dx * 1.05, beam + long * 0.5], [x0 + dx * 1.05, beam + long]], r * 0.92, strings + i * 2);
          blossom(pen, bed, 'red', x0 + dx * 1.05, beam + long + r * 0.4, r * 1.12, i);
        }
      }
      pen.rod(bamboo, 0.06, [[-reach, beam], [0, beam], [reach, beam]]);

      // Mats and people
      for (let col = from; col <= to; col++) {
        const [flip, serial, there] = rolls(cellAt(row, col), 3);
        const x = shift + col * across;
        const mat = cloths[wrap(col + row * 2, cloths.length)];
        const flat = (c: Ctx) => {
          c.moveTo(x - 0.86, ground - 0.19);
          c.lineTo(x + 0.86, ground - 0.19);
          c.lineTo(x + 0.98, ground + 0.12);
          c.lineTo(x - 0.98, ground + 0.12);
          c.closePath();
        };
        pen.form(toned(look, mat, 0.42), flat);
        pen.clip(flat, () => pen.at(x, ground, 1, (p) => weave(p, 1 + wrap(col * 5 + row * 3, 9), lerpColor(toned(look, mat, 0.42), pale, 0.22), toned(look, mat, 0.42), [-1, -0.2, 1, 0.14], 0.13)));
        pen.at(x, ground, 1, (stage) => {
          const k = Math.floor(serial * 24);
          const place: Market = {
            pen: stage,
            look,
            bed,
            r,
            flowers,
            who: (n, kind, more = {}) => {
              const own = crowdAt(row, col, n);
              const wear = wearOf(look, own, floor, cloths);
              const [a, b, c] = rolls(own, 3);
              const paleCloth = distinct(wear.skin, [pale, ...cloths], 60);
              const base: Partial<Wear> =
                kind === 'woman'
                  ? { legs: 'robe', hem: 0.92, drape: distinct(wear.top, [pick(cloths, a), pale, ink], 80), hat: b < 0.3 ? 'veil' : 'none', style: pick([2, 5, 1, 2], c), sleeve: 0.45, moustache: false, cloth: 1 + Math.floor(a * 9) }
                  : kind === 'man'
                    ? { legs: 'robe', hem: 0.18, low: distinct(wear.top, [paleCloth, ink], 60), hat: b < 0.35 ? 'wrapped' : 'none', style: c < 0.2 ? 6 : 0, sleeve: 0.95, moustache: c > 0.5, cloth: a < 0.4 ? 0 : a < 0.7 ? 7 : 5 }
                    : { child: true, legs: a < 0.5 ? 'robe' : 'shorts', hem: 0.1, low: distinct(wear.top, [paleCloth, ink], 60), hat: 'none', style: pick([0, 5, 0, 7, 3], c), sleeve: 0.45, specs: undefined, moustache: false, hair: distinct(wear.skin, [pick(look.hairs.slice(0, 3), a), ink], 60) };
              const made = { ...wear, ...base, ...more };
              return { ...made, hatColor: distinct(made.hair, [made.drape ?? pick(cloths, a), ...cloths], 70) };
            },
            person: (px, py, wear, pose, extra = {}, mirror = false, size = 1) => {
              stage.disc(withAlpha(ink, 0.3), px, py + 0.01, 0.2 * size, 0.03);
              stage.at(px, py, TALL * size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.016);
            },
          };
          if (there < 0.12 + market) sceneAt(row, col)(place, k);
          else {
            stage.at(-0.42, 0.04, 1, (p) => heap(p, bed, 0.8, 0.3 + flowers * 0.24, r * 0.72, 'orange', k));
            stage.at(0.4, 0.05, 1, (p) => bowl(p, bed, 0.62, 'yellow', r * 0.62, k));
          }
        }, 0, flip < 0.5);
      }

      // Between the mats: baskets seen from above, and hills
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [what, kind, serial] = rolls(cellAt(row, col, 1), 3);
        const bloom = pick(['orange', 'yellow', 'red', 'orange'] as const, kind);
        if (what < 0.5 + flowers * 0.2) pen.at(x, ground + 0.04, 1, (p) => heap(p, bed, 0.5 + flowers * 0.2, 0.2 + flowers * 0.28, r * 0.7, bloom, Math.floor(serial * 9)));
        else for (const s of [-1, 1]) pen.at(x + s * 0.17, ground + 0.05 - (s < 0 ? 0.08 : 0), 1, (p) => bowl(p, bed, 0.4, s < 0 ? bloom : 'white', r * 0.52, Math.floor(serial * 9)));
      }

    }
    ctx.restore();
  },
};
