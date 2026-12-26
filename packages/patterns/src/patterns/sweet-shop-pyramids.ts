import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sweetSize', label: 'Sweet Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'abundance', label: 'Abundance', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'festival', label: 'Festival', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
  bow(pen: Pen, color: string) {
    for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
    pen.ball(color, 0, -1.14, 0.16);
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

// ── Animals ─────────

/** Someone at the side with a tail; one unit tall, looks to the right */
function smallDog(pen: Pen, fur: string, patch: string, collar: string) {
  const { look } = pen;
  pen.limb(fur, [[-0.42, -0.5], [-0.56, -0.66], [-0.54, -0.84]], [0.05, 0.045, 0.02]);
  for (const [x, far] of [[-0.24, 1], [0.32, 1], [-0.34, 0], [0.24, 0]]) pen.limb(far ? deep(look, fur, 0.2) : fur, [[x, -0.36], [x - 0.02, -0.18], [x + 0.02, -0.03]], [0.085, 0.055, 0.05]);
  const body: Dot[] = [[-0.46, -0.44], [-0.36, -0.58], [0, -0.56], [0.3, -0.62], [0.42, -0.44], [0.32, -0.26], [0, -0.24], [-0.36, -0.26]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => pen.disc(patch, -0.18, -0.52, 0.2, 0.15));
  pen.limb(fur, [[0.3, -0.5], [0.4, -0.72]], [0.13, 0.12]);
  pen.line(collar, 0.06, [0.25, -0.6], [0.48, -0.54]);
  pen.blob(fur, [[0.24, -0.88], [0.4, -1], [0.58, -0.92], [0.78, -0.8], [0.78, -0.68], [0.54, -0.64], [0.32, -0.68]]);
  pen.blob(patch, [[0.28, -0.96], [0.4, -0.92], [0.36, -0.7], [0.24, -0.6], [0.16, -0.74]]);
  pen.disc(look.ink, 0.78, -0.78, 0.05, 0.042);
  pen.disc(distinct(fur, [look.ink, look.pale], 90), 0.55, -0.84, 0.03, 0.036);
  pen.arc(distinct(fur, [look.ink, look.pale], 90), 0.022, 0.66, -0.74, 0.08, 0.2, 2.2);
}

// ── Sweets, one unit wide around their middle ─────────

interface Pantry {
  saffron: string;
  honey: string;
  brown: string;
  milk: string;
  green: string;
  pink: string;
  silver: string;
  brass: string;
  glint: string;
}

type Sweet = 'speckled' | 'glazed' | 'snow' | 'diamond' | 'layers' | 'spiral' | 'thumb' | 'cube' | 'roll' | 'drop' | 'moon' | 'coconut';
const SWEETS: readonly Sweet[] = ['speckled', 'diamond', 'glazed', 'spiral', 'layers', 'snow', 'moon', 'thumb', 'drop', 'cube', 'roll', 'coconut'];
/** These have flat sides and stand edge to edge */
const SQUARE: readonly Sweet[] = ['layers', 'cube'];

function sweet(pen: Pen, tones: Pantry, kind: Sweet, i: number) {
  const { look } = pen;
  const fine = pen.pixel > 11;
  const { saffron, honey, brown, milk, green, pink, silver, glint } = tones;
  if (kind === 'speckled') {
    pen.ball(saffron, 0, 0, 0.48);
    if (fine) for (let k = 0; k < 7; k++) pen.disc(k % 3 ? light(look, saffron, 0.4) : deep(look, saffron, 0.35), ...polar(0.14 + (k % 3) * 0.1, k * 2.4 + i), 0.05);
    pen.disc(green, 0, -0.24, 0.09, 0.055, 0.4);
  } else if (kind === 'glazed') {
    pen.ball(brown, 0, 0, 0.48);
    pen.disc(light(look, brown, 0.22), -0.04, 0.06, 0.32);
    pen.disc(glint, -0.17, -0.2, 0.11, 0.07, -0.7);
  } else if (kind === 'snow') {
    pen.ball(milk, 0, 0, 0.48);
    pen.disc(deep(look, milk, 0.1), 0.06, 0.12, 0.3, 0.24);
    pen.disc(milk, -0.02, 0.02, 0.32);
    pen.disc(saffron, 0, -0.18, 0.08);
  } else if (kind === 'diamond') {
    pen.poly(milk, [[-0.52, 0], [0, -0.44], [0.52, 0], [0, 0.44]]);
    pen.facet(silver, [-0.3, 0], [0, -0.26], [0.3, 0], [0, 0.26]);
    pen.facet(glint, [-0.3, 0], [0, -0.26], [0.06, -0.02]);
  } else if (kind === 'layers') {
    pen.box(green, -0.47, -0.44, 0.94, 0.88, 0.05);
    pen.flat(milk, -0.47, -0.02, 0.94, 0.2);
    for (const [x, y] of [[-0.22, -0.24], [0.06, -0.3], [0.28, -0.2]]) pen.disc(deep(look, green, 0.4), x, y, 0.06, 0.04, x * 4);
  } else if (kind === 'spiral') {
    const turns = (c: Ctx) => {
      for (let k = 0; k <= 34; k++) c.lineTo(...polar(0.06 + k * 0.0108, k * 0.52 + i));
    };
    pen.stroke(deep(look, saffron, 0.6), 0.2, turns);
    pen.stroke(saffron, 0.13, turns);
    if (fine) pen.stroke(light(look, saffron, 0.5), 0.03, turns);
  } else if (kind === 'thumb') {
    pen.ball(honey, 0, 0.02, 0.5, 0.42);
    pen.disc(deep(look, honey, 0.2), 0, -0.01, 0.24, 0.17);
    for (const k of [0, 1, 2]) pen.disc(green, (k - 1) * 0.09, -0.02 + (k % 2) * 0.05, 0.07, 0.04, k);
  } else if (kind === 'cube') {
    pen.box(pink, -0.46, -0.44, 0.92, 0.88, 0.05);
    pen.flat(milk, -0.46, -0.44, 0.92, 0.3, [0.05, 0.05, 0, 0]);
    pen.facet(silver, [-0.26, -0.36], [0.2, -0.38], [0.26, -0.2], [-0.2, -0.18]);
  } else if (kind === 'roll') {
    pen.ball(milk, 0, 0, 0.47);
    pen.disc(green, 0, 0, 0.33);
    pen.disc(light(look, green, 0.5), 0, 0, 0.2);
    pen.disc(brown, 0, 0, 0.09);
  } else if (kind === 'drop') {
    pen.form(milk, (c) => {
      c.moveTo(0, -0.58);
      c.bezierCurveTo(0.1, -0.3, 0.52, -0.2, 0.46, 0.18);
      c.quadraticCurveTo(0.4, 0.42, 0, 0.42);
      c.quadraticCurveTo(-0.4, 0.42, -0.46, 0.18);
      c.bezierCurveTo(-0.52, -0.2, -0.1, -0.3, 0, -0.58);
    });
    if (fine) for (const k of [-0.26, 0, 0.26]) pen.curve(deep(look, milk, 0.28), 0.045, [[k * 0.15, -0.4], [k, -0.06], [k * 0.9, 0.3]]);
  } else if (kind === 'moon') {
    pen.form(honey, (c) => {
      c.moveTo(-0.52, 0.18);
      c.bezierCurveTo(-0.44, -0.56, 0.44, -0.56, 0.52, 0.18);
      c.quadraticCurveTo(0, 0.36, -0.52, 0.18);
    });
    for (let k = 0; k < 5; k++) pen.disc(light(look, honey, 0.4), ...polar(0.36, Math.PI * (1.12 + k * 0.19), 0, 0.1), 0.055);
  } else {
    pen.ball(pink, 0, 0, 0.47);
    if (fine) for (let k = 0; k < 8; k++) pen.line(milk, 0.05, polar(0.12 + (k % 3) * 0.1, k * 2.4 + i), polar(0.2 + (k % 3) * 0.1, k * 2.4 + i + 0.4));
    else pen.disc(milk, -0.1, -0.12, 0.13);
  }
}

/** A triangle of sweets on a brass tray; the tray stands on y = 0 */
function pyramid(pen: Pen, tones: Pantry, kind: Sweet, wide: number, size: number, full: number) {
  const count = Math.max(3, Math.round(wide / size));
  const step = SQUARE.includes(kind) ? 0.9 : kind === 'diamond' ? 0.48 : kind === 'moon' ? 0.62 : 0.86;
  const s = wide / count;
  const rows = Math.max(2, Math.ceil(count * full));
  const base = -0.05 - s * 0.45;
  // Shade behind, so that no gap shows the wall
  if (kind !== 'diamond') pen.facet(deep(pen.look, { speckled: tones.saffron, glazed: tones.brown, snow: tones.milk, layers: tones.green, spiral: tones.saffron, thumb: tones.honey, cube: tones.pink, roll: tones.milk, drop: tones.milk, moon: tones.honey, coconut: tones.pink, diamond: tones.milk }[kind], 0.5), [-wide * 0.46, -0.04], [wide * 0.46, -0.04], [(wide * 0.46 * (count - rows + 0.4)) / count, base - (rows - 1) * s * step], [(-wide * 0.46 * (count - rows + 0.4)) / count, base - (rows - 1) * s * step]);
  for (let j = 0; j < rows; j++) for (let i = 0; i < count - j; i++) {
    pen.at((i - (count - j - 1) / 2) * s, base - j * s * step, s, (p) => sweet(p, tones, kind, i * 3 + j), 0, false, 0.07);
  }
  pen.form(tones.brass, (c) => {
    c.moveTo(-wide * 0.62, -0.07);
    c.lineTo(wide * 0.62, -0.07);
    c.quadraticCurveTo(wide * 0.56, 0, wide * 0.44, 0);
    c.lineTo(-wide * 0.44, 0);
    c.quadraticCurveTo(-wide * 0.56, 0, -wide * 0.62, -0.07);
  });
  pen.line(tones.glint, 0.01, [-wide * 0.5, -0.045], [-wide * 0.1, -0.045]);
}

// ── The shop ─────────

interface Shop {
  pen: Pen;
  look: Look;
  tones: Pantry;
  cloths: readonly string[];
  who: (k: number, kind: 'woman' | 'man' | 'child', more?: Partial<Wear>) => Wear;
  person: (x: number, y: number, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean, size?: number) => void;
}
const TALL = 0.8;
const COUNTER = 0.5;

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.44], [0.14, -0.44]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' };
const WALK: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.14, -0.5], [-0.08, -0.44]], feet: [[-0.12, 0], [0.12, 0]], face: 1, mood: 'smile' };

function paperBox(pen: Pen, color: string, band: string, w: number, h: number, y = 0) {
  pen.box(color, -w / 2, y - h, w, h, 0.01);
  pen.flat(band, -w * 0.09, y - h, w * 0.18, h);
  pen.box(color, -w * 0.54, y - h - 0.02, w * 1.08, 0.035, 0.008);
  for (const s of [-1, 1]) pen.ball(band, s * w * 0.13, y - h - 0.045, w * 0.12, w * 0.07, s * 0.4);
}

/** Behind the counter; the pen stands on the counter, and people come up from below */
const SELLERS: readonly ((shop: Shop, k: number) => void)[] = [
  ({ person, who, tones }, k) => { // The silver scale
    const metal = tones.silver;
    person(0, 0.26, who(k, 'man', { moustache: true, style: 0 }), { ...STAND, hands: [[-0.16, -0.5], [0.22, -1.0]], mood: 'calm' }, {
      held: [null, (p) => {
        p.line(p.look.ink, 0.02, [0, 0], [0, 0.1]);
        p.rod(metal, 0.022, [[-0.26, 0.13], [0.26, 0.09]]);
        for (const [s, y] of [[-1, 0.13], [1, 0.09]]) {
          for (const d of [-0.09, 0.09]) p.line(deep(p.look, metal, 0.4), 0.01, [s * 0.25, y], [s * 0.25 + d, y + 0.24]);
          p.form(metal, (c) => {
            c.moveTo(s * 0.25 - 0.13, y + 0.24);
            c.lineTo(s * 0.25 + 0.13, y + 0.24);
            c.quadraticCurveTo(s * 0.25, y + 0.36, s * 0.25 - 0.13, y + 0.24);
          });
        }
        for (const d of [-0.06, 0.02]) p.at(-0.25 + d, 0.32, 0.09, (q) => sweet(q, tones, 'speckled', 1), 0, false, 0.12);
        p.box(tones.brass, 0.21, 0.27, 0.08, 0.06, 0.01);
      }],
    });
  },
  ({ person, who, cloths, look }, k) => { // Ties a box
    person(0, 0.26, who(k, 'woman'), { ...STAND, hands: [[-0.1, -0.52], [0.1, -0.52]], mood: 'shut' }, { across: (p) => p.at(0, -0.38, 1, (q) => paperBox(q, cloths[k % cloths.length], look.pale, 0.24, 0.13)) });
  },
  ({ person, who, tones }, k) => { // The trays never end
    person(0, 0.26, who(k, 'man', { hat: 'wrapped' }), { ...STAND, hands: [[-0.2, -1.12], [0.2, -1.12]], arms: [1, -1], mood: 'laugh' }, {
      across: (p) => {
        p.box(tones.brass, -0.36, -1.2, 0.72, 0.05, 0.02);
        for (let i = 0; i < 6; i++) p.at(-0.25 + i * 0.1, -1.24, 0.1, (q) => sweet(q, tones, SWEETS[(k + 3) % 12], i), 0, false, 0.09);
        for (let i = 0; i < 4; i++) p.at(-0.15 + i * 0.1, -1.32, 0.1, (q) => sweet(q, tones, SWEETS[(k + 3) % 12], i), 0, false, 0.09);
      },
    });
  },
  ({ person, who, tones }, k) => { // Two share one opinion
    person(-0.15, 0.27, who(k, 'woman'), { ...STAND, hands: [[-0.12, -0.5], [0.16, -0.72]], face: 1, mood: 'smile' });
    person(0.17, 0.3, who(k + 1, 'man'), { ...STAND, hands: [[-0.1, -0.62], [0.14, -0.5]], face: -1, mood: 'laugh' }, { held: [(p) => p.at(-0.02, -0.03, 0.1, (q) => sweet(q, tones, 'thumb', 0), 0, false, 0.09), null] });
  },
  ({ person, who, tones }, k) => { // Pours honey from high up
    person(0, 0.26, who(k, 'man', { style: 6 }), { ...STAND, hands: [[-0.1, -0.52], [0.2, -1.08]], face: 0, mood: 'puff' }, {
      across: (p) => {
        p.form(tones.brass, (c) => {
          c.moveTo(-0.2, -0.56);
          c.lineTo(0.02, -0.56);
          c.quadraticCurveTo(0, -0.42, -0.09, -0.42);
          c.quadraticCurveTo(-0.18, -0.42, -0.2, -0.56);
        });
        p.curve(tones.saffron, 0.022, [[0.12, -1.08], [0.0, -0.94], [-0.08, -0.74], [-0.09, -0.55]]);
      },
      held: [null, (p) => p.poly(tones.brass, [[-0.11, -0.05], [0.07, -0.13], [0.11, 0.0], [-0.02, 0.05]])],
    });
  },
  ({ person, who }, k) => { // Rests the chin on the hand, it is early
    person(0, 0.32, who(k, 'child'), { ...STAND, neck: [0.03, -0.74], hands: [[-0.14, -0.4], [0.1, -0.72]], nod: 0.24, mood: 'sleep' });
  },
];

/** In front of the glass, about 0.8 wide, standing on y = 0 */
const CUSTOMERS: readonly ((shop: Shop, k: number) => void)[] = [
  ({ person, who }, k) => { // Noses and hands on the glass
    person(-0.24, 0, who(k, 'child'), { ...WALK, hands: [[0.17, -0.66], [0.16, -0.54]], feet: [[-0.1, 0], [0.03, 0]], mood: 'open' }, {}, false, 0.74);
    person(0.02, 0.02, who(k + 1, 'child'), { ...STAND, hands: [[-0.21, -0.98], [0.21, -0.98]], arms: [1, -1], mood: 'laugh' }, {}, false, 0.6);
    person(0.28, 0, who(k + 2, 'child'), { ...WALK, hands: [[0.16, -0.6], [0.14, -0.7]], feet: [[-0.08, 0], [0.04, 0]], mood: 'smile' }, {}, true, 0.8);
  },
  ({ person, who, tones }, k) => { // Uncle only wants to taste
    person(0, 0, who(k, 'man', { build: 1.42, moustache: true, style: 0, legs: 'robe', hem: 0.3 }), { ...STAND, hands: [[-0.17, -0.92], [0.2, -0.62]], face: 0, mood: 'shut' }, {
      held: [(p) => p.at(0.03, -0.05, 0.12, (q) => sweet(q, tones, SWEETS[k % 12], 0), 0, false, 0.08), (p) => p.at(0, -0.05, 0.12, (q) => sweet(q, tones, SWEETS[(k + 2) % 12], 0), 0, false, 0.08)],
    });
  },
  ({ person, who, cloths, look }, k) => { // Mother and child with far too many boxes
    person(-0.12, 0, who(k, 'woman'), { ...WALK, hands: [[0.2, -0.56], [0.16, -0.5]], face: 1, mood: 'laugh' }, {
      across: (p) => {
        for (const [i, dx] of [0, 0.02, -0.01].entries()) p.at(0.24 + dx, -0.48 - i * 0.14, 1, (q) => paperBox(q, cloths[(k + i) % cloths.length], look.pale, 0.24 - i * 0.03, 0.11));
      },
    });
    person(0.26, 0.02, who(k + 1, 'child'), { ...STAND, hands: [[-0.16, -0.72], [0.14, -0.48]], mood: 'smile' }, {}, false, 0.62);
  },
  ({ person, who, look, cloths }, k) => { // Grandmother knows what she wants
    person(0, 0, who(k, 'woman', { hat: 'veil', specs: cloths[k % cloths.length], hair: lerpColor(look.ink, look.pale, 0.74) }), { hip: [-0.03, -0.45], neck: [0.05, -0.74], hands: [[0.28, -0.78], [0.2, -0.44]], feet: [[-0.07, 0], [0.07, 0]], face: 1, mood: 'calm' }, {
      held: [null, (p) => p.rod(near(look, 28, 0.42), 0.024, [[-0.03, -0.06], [0.04, -0.07], [0.04, 0.44]])],
    });
  },
  ({ person, who, tones }, k) => { // Carries a pyramid on the head
    person(0, 0, who(k, 'man', { hat: 'wrapped', legs: 'robe', hem: 0.2 }), { ...STAND, hands: [[-0.14, -0.46], [0.2, -1.06]], feet: [[-0.1, 0], [0.09, 0]], mood: 'smile' }, {
      head: (p) => {
        p.at(0, -1.62, 4.2, (q) => pyramid(q, tones, SWEETS[(k + 5) % 12], 0.6, 0.15, 1), 0, false, 0.03);
      },
    });
  },
  ({ pen, person, who, tones }, k) => { // Two friends and one last piece
    person(-0.2, 0, who(k, 'woman'), { ...WALK, hands: [[0.19, -0.66], [0.02, -0.44]], face: 1, mood: 'smile' });
    person(0.2, 0, who(k + 1, 'woman', { hat: 'none' }), { ...WALK, hands: [[0.17, -0.66], [0.02, -0.44]], face: 1, mood: 'laugh' }, {}, true);
    pen.at(0, -0.53, 0.09, (p) => sweet(p, tones, SWEETS[(k + 1) % 12], 0), 0, false, 0.08);
  },
  ({ person, who }, k) => { // Father with a child on the shoulders
    person(0, 0, who(k, 'man', { hat: 'none' }), { ...STAND, hands: [[-0.1, -0.72], [0.1, -0.72]], arms: [1, -1], mood: 'smile' }, {
      back: (p) => p.at(0, 0.02, 0.72, (q) => drawPerson(q, { ...who(k + 1, 'child'), legs: 'trousers' }, { hip: [0, -0.06], neck: [0, -0.36], hands: [[-0.2, -0.58], [0.2, -0.6]], feet: [[-0.1, 0.1], [0.1, 0.1]], knees: [[-0.11, -0.02], [0.11, -0.02]], face: 0, mood: 'laugh' })),
    });
  },
  ({ pen, look, cloths, person, who }, k) => { // The dog has an idea too
    pen.at(-0.2, 0, 0.42, (p) => smallDog(p, lerpColor(near(look, 30, 0.72), look.pale, 0.3), near(look, 24, 0.42), cloths[k % cloths.length]), 0, false, 0.04);
    person(0.22, 0, who(k, 'child'), { ...STAND, hands: [[-0.18, -0.52], [0.16, -0.92]], mood: 'open' }, {}, false, 0.74);
  },
];

/** Hangs by one hand and one foot; about 0.5 high under y = 0 */
function monkey(pen: Pen, tones: Pantry) {
  const { look } = pen;
  const fur = lerpColor(look.ink, near(look, 30, 0.6), 0.55);
  const face = light(look, near(look, 28, 0.72), 0.3);
  pen.limb(fur, [[0.03, 0.34], [0.2, 0.36], [0.24, 0.2], [0.14, 0.08], [0.1, 0]], [0.018, 0.018, 0.018, 0.017, 0.016]);
  pen.limb(fur, [[-0.02, 0.18], [-0.08, 0.08], [-0.04, -0.01]], [0.034, 0.028, 0.024]);
  pen.limb(fur, [[0.02, 0.34], [0.12, 0.42], [0.06, 0.5]], [0.04, 0.032, 0.026]);
  pen.blob(fur, [[-0.05, 0.12], [0.06, 0.14], [0.1, 0.26], [0.06, 0.38], [-0.05, 0.38], [-0.1, 0.26]]);
  pen.disc(face, -0.02, 0.28, 0.05, 0.08);
  pen.limb(fur, [[-0.02, 0.36], [-0.1, 0.46], [-0.04, 0.54]], [0.042, 0.034, 0.026]);
  pen.limb(fur, [[-0.05, 0.17], [-0.16, 0.24], [-0.2, 0.36]], [0.034, 0.028, 0.024]);
  pen.at(-0.21, 0.4, 0.1, (p) => sweet(p, tones, 'speckled', 2), 0, false, 0.08);
  pen.at(0.02, 0.13, 0.1, (head) => {
    for (const s of [-1, 1]) {
      head.ball(fur, s * 1.02, -0.05, 0.36, 0.4);
      head.disc(face, s * 1.05, -0.03, 0.2, 0.24);
    }
    head.ball(fur, 0, 0, 1, 0.98);
    head.blob(face, [[0, -0.34], [0.42, -0.56], [0.72, -0.2], [0.62, 0.42], [0, 0.82], [-0.62, 0.42], [-0.72, -0.2], [-0.42, -0.56]], 0);
    for (const s of [-1, 1]) head.disc(look.ink, s * 0.3, -0.12, 0.1, 0.14);
    for (const s of [-1, 1]) head.disc(look.ink, s * 0.07, 0.18, 0.04);
    head.arc(look.ink, 0.09, 0.03, 0.24, 0.26, 0.3, Math.PI - 0.3);
  }, 0.12, false, 0.13);
}

/** An arch with cusps, from the capitals at y = 0 up to `h` */
const cusps = (w: number, h: number) => (c: Ctx) => {
  const n = 9;
  const spot = (i: number): Dot => {
    const a = Math.PI * (1 + i / n);
    return [Math.cos(a) * w, Math.sin(a) * h * (1 + 0.12 * Math.max(0, Math.sin(a) * -1 - 0.8) * 5)];
  };
  c.moveTo(-w, 1.6);
  c.lineTo(-w, 0);
  for (let i = 0; i < n; i++) {
    const [a, b] = [spot(i), spot(i + 1)];
    const m: Dot = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const far = Math.hypot(...m) || 1;
    c.quadraticCurveTo(m[0] * (1 + 0.16 / far), m[1] * (1 + 0.16 / far), ...b);
  }
  c.lineTo(w, 1.6);
  c.closePath();
};

// scheme-mode: semantic — bg and foregrounds for the walls, foregrounds for sweets and clothes
export const sweetShopPyramids: PatternGenerator = {
  name: 'sweet-shop-pyramids',
  displayName: 'Sweet Shop Pyramids',
  description:
    'A sweet shop before the festival: pyramids of round, square and diamond sweets with nuts and silver leaf stand in lit arches, a shopkeeper lifts a silver scale, an uncle tastes, children press at the glass and a monkey has a plan.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sweetSize = getParam(options, paramDefs, 'sweetSize');
    const abundance = getParam(options, paramDefs, 'abundance');
    const festival = getParam(options, paramDefs, 'festival');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 66);
    const [slideX, slideY, firstHue, firstMonkey] = rolls(forkRand(rand), 4);
    const deal = forkRand(rand);
    const sweetAt = dealer(SWEETS, deal, 5);
    const sellerAt = dealer(SELLERS, deal, 4);
    const customerAt = dealer(CUSTOMERS, deal, 3);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.56, 2.02];
    const [offX, offY] = [(slideX - 0.5) * across, down * 0.36 + (slideY - 0.5) * 0.3];
    const reach = halfX + 0.1;

    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const cloths = colors.map((color) => toned(look, color, 0.5));
    const saffron = lerpColor(near(look, 38, 0.68), near(look, 20, 0.6), 0.25);
    const tones: Pantry = {
      saffron,
      honey: lerpColor(near(look, 42, 0.76), pale, 0.2),
      brown: lerpColor(near(look, 14, 0.3), ink, 0.25),
      milk: lerpColor(pale, near(look, 42, 0.85), look.single ? 0 : 0.12),
      green: near(look, 130, look.single ? 0.5 : 0.6),
      pink: near(look, 352, look.single ? 0.72 : 0.64),
      silver: lerpColor(pale, ink, 0.2),
      brass: near(look, 44, 0.58),
      glint: lerpColor(pale, '#ffffff', 0.4),
    };
    const glass = toned(look, lerpColor(ink, near(look, 205, 0.4), 0.5), 0.16);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.22 - down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const other = colors[wrap(row + 2 + Math.floor(firstHue * 7), colors.length)];
      const front = toned(look, look.single ? colors[0] : lerpColor(hue, ink, 0.1), look.single ? 0.42 : 0.38);
      const ornament = light(look, front, 0.35);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const spring = ground - 1.16;

      // The front of the house with small flowers on it
      pen.flat(front, -reach, top, reach * 2, down);
      pen.clip((c) => c.rect(-reach, top, reach * 2, down - 0.3), () => pen.at(shift, top, 1, (p) => weave(p, 6, ornament, saffron, [-reach - shift, 0, reach - shift, 0.9], 0.13)));
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const wall = night
          ? toned(look, lerpColor(bg, colors[wrap(col + row, colors.length)], 0.5), 0.26)
          : lerpColor(bg, look.single ? hue : lerpColor(near(look, 44, 0.8), colors[wrap(col + row, colors.length)], 0.3), 0.34);
        const trace = cusps(across * 0.45, 0.5);
        pen.at(x, spring, 1, (bay) => {
          bay.form(tones.brass, trace, 0.13, light(look, other, 0.3));
          bay.form(wall, trace, 0.035, deep(look, front, 0.5));
          bay.clip(trace, () => {
            // Niches with brass pots, tiles behind the sellers
            bay.at(0, 0.02, 1, (p) => weave(p, 4, lerpColor(wall, night ? pale : colors[wrap(col + 1, colors.length)], 0.12), wall, [-across / 2, -0.6, across / 2, 0.8], 0.24));
            for (const s of [-1, 1]) {
              bay.box(deep(look, wall, 0.14), s * 0.3 - 0.11, -0.36, 0.22, 0.3, [0.11, 0.11, 0, 0], 0.01);
              bay.form(s < 0 ? tones.brass : tones.silver, (c) => {
                c.moveTo(s * 0.3 - 0.035, -0.23);
                c.quadraticCurveTo(s * 0.3 - 0.1, -0.12, s * 0.3 - 0.04, -0.07);
                c.lineTo(s * 0.3 + 0.04, -0.07);
                c.quadraticCurveTo(s * 0.3 + 0.1, -0.12, s * 0.3 + 0.035, -0.23);
                c.closePath();
              });
              bay.box(s < 0 ? tones.brass : tones.silver, s * 0.3 - 0.05, -0.25, 0.1, 0.025, 0.01);
            }
          });
        });
      }

      const shopAt = (stage: Pen, col: number, which: number): Shop => ({
        pen: stage,
        look,
        tones,
        cloths,
        who: (k, kind, more = {}) => {
          const own = crowdAt(row, col, which, k);
          const wear = wearOf(look, own, front, cloths);
          const [a, b, c] = rolls(own, 3);
          const paleCloth = distinct(wear.skin, [pale, ...cloths], 60);
          const base: Partial<Wear> =
            kind === 'woman'
              ? { legs: 'robe', hem: 0.92, drape: distinct(wear.top, [pick(cloths, a), pale, ink], 80), hat: b < 0.35 ? 'veil' : 'none', style: pick([2, 5, 1, 2], c), sleeve: 0.45, moustache: false, cloth: 1 + Math.floor(a * 9) }
              : kind === 'man'
                ? { legs: 'robe', hem: 0.18, low: distinct(wear.top, [paleCloth, ink], 60), hat: b < 0.3 ? 'wrapped' : 'none', style: c < 0.2 ? 6 : 0, sleeve: 0.95, moustache: c > 0.55, cloth: a < 0.5 ? 0 : 7 }
                : { child: true, legs: a < 0.5 ? 'robe' : 'shorts', hem: 0.1, low: distinct(wear.top, [paleCloth, ink], 60), hat: b < 0.2 ? 'bow' : 'none', style: pick([0, 5, 0, 7, 3], c), sleeve: 0.45, specs: undefined, moustache: false, hair: distinct(wear.skin, [pick(look.hairs.slice(0, 3), a), ink], 60) };
          const made = { ...wear, ...base, ...more };
          return { ...made, hatColor: distinct(made.hair, [made.drape ?? pick(cloths, a), ...cloths], 70) };
        },
        person: (px, py, wear, pose, extra = {}, mirror = false, size = 1) => {
          if (which) stage.disc(withAlpha(ink, 0.25), px, py + 0.012, 0.18 * size, 0.026);
          stage.at(px, py, TALL * size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.016);
        },
      });

      for (let col = from; col <= to; col++) {
        const [flip, serial] = rolls(cellAt(row, col), 2);
        pen.at(shift + col * across, ground - COUNTER, 1, (stage) => sellerAt(row, col)(shopAt(stage, col, 0), Math.floor(serial * 24)), 0, flip < 0.5);
      }

      // The long counter with its lit glass
      const caseTop = ground - COUNTER;
      pen.box(front, -reach, caseTop, reach * 2, COUNTER);
      for (let i = Math.floor((-reach - shift) / (across / 4)) - 1; i * (across / 4) + shift < reach; i++) {
        const [x, w] = [shift + i * (across / 4) + 0.03, across / 4 - 0.06];
        pen.form(glass, (c) => c.roundRect(x, caseTop + 0.07, w, 0.3, 0.02), 0.014, tones.brass);
        const [what, much] = rolls(cellAt(row, i, 5), 2);
        for (const [j, y] of [0.205, 0.355].entries()) {
          const kind = SWEETS[(Math.floor(what * 12) + j * 5) % 12];
          const size = 0.088 * sweetSize ** 0.6;
          const count = Math.floor((w - 0.04) / size);
          for (let n = 0; n < count; n++) if (n < Math.max(2, count * (abundance + much * 0.4))) pen.at(x + w / 2 + (n - (count - 1) / 2) * size, caseTop + y - size * 0.46, size, (p) => sweet(p, tones, kind, n), 0, false, 0.09);
          pen.flat(tones.silver, x + 0.012, caseTop + y, w - 0.024, 0.012);
        }
        for (const k of [0.16, 0.27]) pen.line(withAlpha(pale, 0.4), 0.018, [x + w * k + 0.08, caseTop + 0.09], [x + w * k - 0.01, caseTop + 0.34]);
      }
      // Tiles below, a brass edge above
      const tile = 0.128;
      pen.flat(pale, -reach, caseTop + 0.39, reach * 2, tile);
      for (let i = Math.floor((-reach - shift) / tile) - 1; i * tile + shift < reach; i++) {
        const [cx, cy] = [shift + (i + 0.5) * tile, caseTop + 0.39 + tile / 2];
        pen.facet(cloths[wrap(i, cloths.length)], [cx - tile * 0.46, cy], [cx, cy - tile * 0.46], [cx + tile * 0.46, cy], [cx, cy + tile * 0.46]);
        pen.disc(pale, cx, cy, tile * 0.13);
      }
      pen.box(tones.brass, -reach, caseTop - 0.02, reach * 2, 0.055);
      pen.line(tones.glint, 0.01, [-reach, caseTop - 0.004], [reach, caseTop - 0.004]);

      const monkeys: number[] = [];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [lift, there] = rolls(cellAt(row, col, 1), 2);
        for (const [s, which] of [[-1, 0], [1, 1]] as const) {
          const kind = sweetAt(row, col * 2 + which);
          const visited = which === 0 && wrap(col + row * 2, 3) === Math.floor(firstMonkey * 3);
          const full = Math.min(visited ? 0.56 : 1, 0.32 + abundance * 0.72 + (which ? lift : there) * 0.12);
          pen.at(x + s * 0.67, caseTop - 0.02, 1, (p) => pyramid(p, tones, kind, 0.92, 0.132 * sweetSize, full));
          if (visited) monkeys.push(x + s * 0.6);
        }
        // Columns between the bays
        const cx = x + across / 2;
        const stone = lerpColor(lerpColor(pale, other, 0.22), ink, night ? 0.12 : 0.04);
        pen.box(stone, cx - 0.075, spring, 0.15, caseTop - spring - 0.02);
        for (const k of [-0.03, 0.012]) pen.line(deep(look, stone, 0.22), 0.012, [cx + k, spring + 0.03], [cx + k, caseTop - 0.06]);
        pen.box(stone, cx - 0.12, spring - 0.05, 0.24, 0.06, 0.02);
        pen.box(stone, cx - 0.11, caseTop - 0.09, 0.22, 0.07, 0.02);
      }

      // Lamps and flowers over everything
      const lampCount = 3 + Math.round(festival * 5);
      for (let col = from; col <= to; col++) {
        const [x0, x1] = [shift + (col - 0.5) * across, shift + (col + 0.5) * across];
        const drop = 0.2 + festival * 0.08;
        const at = (t: number): Dot => [mix(x0, x1, t), spring - 0.1 + Math.sin(Math.PI * Math.min(1, Math.abs(t * 2 - 1))) * -0.06 - 0.44 * Math.sin(t * Math.PI) + drop * Math.sin(t * Math.PI * 2) ** 2];
        pen.curve(deep(look, tones.green, 0.3), 0.016, Array.from({ length: 17 }, (_, i) => at(i / 16)));
        const blooms = Math.round(12 + festival * 26);
        for (let i = 0; i <= blooms; i++) {
          const [bx, by] = at(i / blooms);
          pen.ball(i % 4 === 3 ? tones.green : i % 2 ? saffron : tones.honey, bx, by, 0.034, undefined, 0, 0.008);
        }
        for (let i = 1; i < lampCount; i++) {
          const [lx, ly] = at(i / lampCount);
          const lamp = i % 2 ? cloths[wrap(i + col, cloths.length)] : tones.honey;
          const long = 0.09 + (i % 3) * 0.05;
          const glow = ctx.createRadialGradient(lx, ly + long + 0.05, 0.02, lx, ly + long + 0.05, 0.2);
          glow.addColorStop(0, withAlpha(tones.honey, 0.6));
          glow.addColorStop(1, withAlpha(tones.honey, 0));
          pen.disc(glow, lx, ly + long + 0.05, 0.2);
          pen.line(deep(look, tones.brass, 0.4), 0.01, [lx, ly], [lx, ly + long]);
          pen.form(light(look, lamp, 0.2), (c) => {
            c.moveTo(lx - 0.03, ly + long);
            c.lineTo(lx + 0.03, ly + long);
            c.bezierCurveTo(lx + 0.085, ly + long + 0.04, lx + 0.05, ly + long + 0.11, lx, ly + long + 0.12);
            c.bezierCurveTo(lx - 0.05, ly + long + 0.11, lx - 0.085, ly + long + 0.04, lx - 0.03, ly + long);
          }, 0.01);
          pen.disc(tones.glint, lx, ly + long + 0.055, 0.02, 0.03);
          pen.line(lamp, 0.012, [lx, ly + long + 0.12], [lx, ly + long + 0.17]);
        }
      }

      // They have a plan
      for (const x of monkeys) pen.at(x, spring - 0.24, 0.9, (p) => monkey(p, tones));

      // The street
      const street = night ? toned(look, lerpColor(bg, hue, 0.35), 0.2) : lerpColor(bg, other, look.single ? 0.2 : 0.26);
      pen.box(street, -reach, ground, reach * 2, 0.24);
      for (let i = Math.floor((-reach - shift) / 0.32) - 1; i * 0.32 + shift < reach; i++) pen.line(deep(look, street, 0.16), 0.01, [shift + i * 0.32, ground + 0.24], [shift + i * 0.32 + 0.06, ground]);
      for (let col = from; col <= to; col++) for (const [slot, sx] of [-0.5, 0.02].entries()) {
        const [flip, serial, nudge] = rolls(cellAt(row, col, 3 + slot), 3);
        pen.at(shift + (col + sx) * across + (nudge - 0.5) * 0.24, ground + 0.13, 1, (stage) => customerAt(row, col * 2 + slot)(shopAt(stage, col, 1 + slot), Math.floor(serial * 24)), 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
