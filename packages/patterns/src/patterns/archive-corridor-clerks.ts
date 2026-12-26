import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'corridorWidth', label: 'Corridor Width', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cabinets', label: 'Cabinets (low and tidy to high and full)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'clerks', label: 'Clerks', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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

const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
  c.moveTo(-1.06, low);
  c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
  c.quadraticCurveTo(0, low - 0.22, -1.06, low);
};

/** On a head with a radius of one */
const HATS = {
  cap(pen: Pen, color: string, front: boolean) {
    pen.form(color, dome());
    pen.form(deep(pen.look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  },
  bobble(pen: Pen, color: string) {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(pen.look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(pen.look, color, 0.5), 0, -1.5, 0.3);
  },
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

/** Rolled up, about one unit long */
function sleepingCat(pen: Pen, fur: string, mark: string) {
  const { look } = pen;
  const body: Dot[] = [[-0.48, -0.08], [-0.46, -0.24], [-0.24, -0.37], [0.06, -0.38], [0.32, -0.28], [0.42, -0.1], [0.36, 0], [-0.4, 0]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (let i = 0; i < 5; i++) pen.limb(mark, [[-0.34 + i * 0.13, -0.44], [-0.31 + i * 0.13, -0.28], [-0.34 + i * 0.13, -0.18]], [0.026, 0.022, 0.004], 0);
  });
  pen.limb(fur, [[-0.42, -0.08], [-0.3, -0.03], [-0.02, -0.03], [0.14, -0.05]], [0.05, 0.055, 0.05, 0.03]);
  pen.at(0.32, -0.17, 0.165, (head) => {
    for (const s of [-1, 1]) head.poly(fur, [[s * 0.95, -0.1], [s * 0.92, -1.2], [s * 0.2, -0.8]]);
    head.ball(fur, 0, 0, 1.06, 0.86);
    const line = distinct(fur, [look.ink, look.pale], 80);
    for (const s of [-1, 1]) head.arc(line, 0.1, s * 0.42, -0.08, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
    head.disc(near(look, 350, 0.6), 0, 0.2, 0.12, 0.08);
    head.curve(line, 0.07, [[-0.2, 0.34], [-0.08, 0.42], [0, 0.3], [0.08, 0.42], [0.2, 0.34]]);
    for (const s of [-1, 1]) for (const k of [0, 1]) head.line(line, 0.045, [s * 0.6, 0.26 + k * 0.12], [s * 1.3, 0.18 + k * 0.3]);
  }, 0.12, false, 0.13);
}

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

// ── The view from above, at a slant ─────────

const [ACROSS, DOWN] = [0.78, 0.6];
/** A place on the floor plan, `h` over the floor. `u` runs to the lower right, `v` to the lower left. */
const plan = (u: number, v: number, h = 0): Dot => [(u - v) * ACROSS, (u + v) * DOWN - h];

interface Office {
  look: Look;
  paints: readonly string[];
  paper: string;
  wood: string;
  steel: string;
  gold: string;
  leaf: string;
  shade: string;
  card: string;
}

/** A box on the plan with its nearest corner at (u, v) */
function block(pen: Pen, color: string, u: number, v: number, w: number, d: number, h: number, base = 0, rim?: number) {
  const { look } = pen;
  pen.poly(color, [plan(u - w, v, base), plan(u, v, base), plan(u, v, base + h), plan(u - w, v, base + h)], rim);
  pen.poly(deep(look, color, 0.22), [plan(u, v, base), plan(u, v - d, base), plan(u, v - d, base + h), plan(u, v, base + h)], rim);
  pen.poly(light(look, color, 0.22), [plan(u - w, v, base + h), plan(u, v, base + h), plan(u, v - d, base + h), plan(u - w, v - d, base + h)], rim);
}

/** A sheet with lines that nobody can read */
function sheet(pen: Pen, { paper, look }: Office, x: number, y: number, s: number, turn: number) {
  pen.at(x, y, s, (p) => {
    p.poly(paper, [[-0.4, -0.28], [0.36, -0.32], [0.42, 0.26], [-0.36, 0.3]]);
    for (const k of [-0.12, 0.02, 0.15]) p.line(lerpColor(look.ink, paper, 0.55), 0.05, [-0.24, k], [0.24, k - 0.02]);
  }, turn, false, 0.05);
}

/** Folders and sheets in a pile */
function pile(pen: Pen, office: Office, x: number, y: number, count: number, w: number, k: number) {
  for (let i = 0; i < count; i++) {
    const shift = (((i * 7 + k * 3) % 5) - 2) * 0.008;
    const color = (i + k) % 3 === 0 ? office.paper : (i + k) % 3 === 1 ? office.card : office.paints[(i + k) % office.paints.length];
    pen.box(color, x - w / 2 + shift, y - (i + 1) * 0.036, w, 0.036, 0.008);
  }
}

function plant(pen: Pen, { leaf, paints, look }: Office, x: number, y: number, s: number, k: number) {
  pen.at(x, y, s, (p) => {
    for (const [tx, ty] of [[-0.42, -0.6], [0.42, -0.64], [-0.24, -0.92], [0.22, -0.96], [0, -1.08]]) p.form(ty < -0.8 ? leaf : deep(look, leaf, 0.2), (c) => {
      c.moveTo(0, -0.3);
      c.quadraticCurveTo(tx * 0.3 - 0.1, ty * 0.8, tx, ty);
      c.quadraticCurveTo(tx * 0.6 + 0.12, ty * 0.6, 0, -0.3);
    });
    p.poly(paints[k % paints.length], [[-0.22, -0.34], [0.22, -0.34], [0.16, 0], [-0.16, 0]]);
  }, 0, false, 0.05);
}

/** A desk lamp or a lamp on a stand; the light itself lies on the floor */
function lamp(pen: Pen, { leaf, gold, steel }: Office, x: number, y: number, h: number) {
  pen.ball(steel, x, y, 0.05, 0.02);
  pen.rod(steel, 0.014, [[x, y], [x, y - h]]);
  pen.disc(gold, x, y - h + 0.02, 0.05, 0.03);
  pen.form(leaf, (c) => {
    c.moveTo(x - 0.1, y - h + 0.02);
    c.quadraticCurveTo(x - 0.07, y - h - 0.09, x, y - h - 0.09);
    c.quadraticCurveTo(x + 0.07, y - h - 0.09, x + 0.1, y - h + 0.02);
    c.closePath();
  });
}

function ghost(pen: Pen, { look, rose }: { look: Look; rose: string }) {
  pen.form(look.pale, (c) => {
    c.moveTo(-0.26, 0);
    c.bezierCurveTo(-0.3, -0.5, -0.26, -0.92, 0.02, -0.92);
    c.bezierCurveTo(0.3, -0.92, 0.28, -0.5, 0.3, -0.04);
    c.quadraticCurveTo(0.2, -0.12, 0.12, 0.02);
    c.quadraticCurveTo(0.02, -0.12, -0.06, 0.04);
    c.quadraticCurveTo(-0.16, -0.1, -0.26, 0);
  });
  for (const s of [-1, 1]) {
    pen.disc(look.ink, 0.06 + s * 0.09, -0.62, 0.032, 0.046);
    pen.disc(withAlpha(rose, 0.7), 0.06 + s * 0.16, -0.53, 0.04, 0.026);
  }
  pen.ball(look.ink, 0.06, -0.52, 0.03, 0.036, 0, 0);
}

// ── In the corridors ─────────

interface Cell {
  pen: Pen;
  look: Look;
  office: Office;
  clerk: (k: number, more?: Partial<Wear>) => Wear;
  person: (x: number, y: number, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean, tall?: number) => void;
}
const TALL = 0.62;
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' };
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.5], [-0.1, -0.44]], feet: [[-0.13, 0], [0.13, 0]], face: 1, mood: 'smile' };

/** On wheels, moves to the right */
function trolley(pen: Pen, office: Office, k: number) {
  for (const x of [-0.17, 0.17]) {
    pen.ball(pen.look.ink, x, -0.03, 0.035);
    pen.disc(office.steel, x, -0.03, 0.013);
  }
  pen.box(office.paints[k % office.paints.length], -0.24, -0.11, 0.48, 0.05, 0.01);
}

const SCENES: readonly ((cell: Cell, k: number) => void)[] = [
  ({ pen, office, clerk, look }, k) => { // One has a bed
    block(pen, office.wood, 0.3, 0.17, 0.62, 0.34, 0.1);
    block(pen, look.pale, 0.28, 0.16, 0.58, 0.32, 0.06, 0.1);
    const [hx, hy] = plan(-0.2, 0.0, 0.2);
    pen.ball(look.pale, hx - 0.02, hy + 0.01, 0.13, 0.075);
    pen.at(hx + 0.02, hy - 0.03, 0.085, (p) => drawHead(p, { ...clerk(k, { hat: 'bobble' }), specs: undefined }, 0, 'sleep'), -0.3, false, 0.12);
    const quilt = office.paints[k % office.paints.length];
    const top: Dot[] = [plan(-0.08, 0.18, 0.18), plan(0.3, 0.18, 0.18), plan(0.3, -0.18, 0.18), plan(-0.08, -0.18, 0.18)];
    pen.poly(deep(look, quilt, 0.2), [plan(-0.08, 0.19, 0.18), plan(0.3, 0.19, 0.18), plan(0.3, 0.19, 0.03), plan(-0.08, 0.19, 0.05)]);
    pen.poly(deep(look, quilt, 0.35), [plan(0.31, 0.19, 0.18), plan(0.31, -0.18, 0.18), plan(0.31, -0.18, 0.04), plan(0.31, 0.19, 0.03)]);
    pen.poly(quilt, top);
    pen.clip((c) => top.forEach((dot) => c.lineTo(...dot)), () => weave(pen, 3, light(look, quilt, 0.7), quilt, [-0.4, -0.4, 0.5, 0.3], 0.13));
  },
  ({ pen, office, clerk, person, look }, k) => { // One has a tent
    const cloth = office.paints[(k + 1) % office.paints.length];
    pen.disc(office.shade, 0.06, 0.02, 0.42, 0.08);
    pen.poly(deep(look, cloth, 0.3), [[0.06, -0.5], [0.4, -0.12], [0.3, 0.02], [0.14, 0.06]]);
    pen.poly(cloth, [[0.0, -0.52], [-0.34, 0.06], [0.26, 0.08]]);
    pen.poly(deep(look, cloth, 0.75), [[0.0, -0.4], [-0.16, 0.065], [0.14, 0.075]]);
    pen.clip((c) => [[0, -0.42], [-0.18, 0.07], [0.16, 0.08]].forEach(([x, y]) => c.lineTo(x, y)), () => person(-0.01, 0.2, clerk(k), { ...STAND, mood: 'open' }, {}, false, 0.74));
    pen.poly(light(look, cloth, 0.25), [[0, -0.42], [0.14, 0.07], [0.22, 0.03]]);
    pen.line(look.ink, 0.012, [0, -0.52], [0.0, -0.58]);
    lamp(pen, office, -0.36, 0.14, 0.18);
  },
  ({ pen, office, clerk, person }, k) => { // The trolley race is on
    pen.at(0.14, 0.06, 1, (p) => trolley(p, office, k));
    person(0.14, -0.03, clerk(k, { hat: 'cap' }), { ...CROSSED, face: 1, hands: [[0.24, -0.5], [-0.24, -0.52]], short: undefined, arms: [-1, 1], mood: 'laugh' }, {}, false, 0.94);
    person(-0.24, 0.07, clerk(k + 1), { hip: [-0.1, -0.42], neck: [0.08, -0.7], hands: [[0.3, -0.52], [0.26, -0.5]], feet: [[-0.32, -0.04], [0.02, 0]], face: 1, mood: 'puff' });
    for (const y of [-0.32, -0.2, -0.08]) pen.line(withAlpha(office.paper, 0.9), 0.014, [-0.46, y], [-0.36 - (y === -0.2 ? 0.03 : 0), y]);
  },
  ({ pen, office, look }, k) => { // A ghost files itself
    pen.disc(office.shade, 0, 0.06, 0.2, 0.04);
    pen.at(0.02, 0.0, 0.62, (p) => {
      ghost(p, { look, rose: near(look, 350, 0.6) });
      p.poly(office.card, [[0.02, -0.4], [0.18, -0.46], [0.24, -0.4], [0.44, -0.4], [0.44, -0.08], [0.04, -0.06]]);
      p.limb(look.pale, [[-0.12, -0.38], [0.02, -0.2], [0.14, -0.22]], [0.06, 0.05, 0.045]);
      p.flat(office.paints[k % office.paints.length], 0.12, -0.3, 0.2, 0.05);
    }, -0.06, k % 2 > 0, 0.024);
    sheet(pen, office, -0.26, 0.1, 0.16, 0.4);
  },
  ({ pen, office, clerk, person, look }, k) => { // Since Monday this boy looks for the exit
    const wear = clerk(k, { child: true, legs: 'shorts', hat: 'cap' });
    const bag = office.paints[(k + 2) % office.paints.length];
    person(0, 0.05, wear, { ...STAND, hands: [[0.1, -0.86], [0.18, -0.5]], arms: [-1, -1], face: 1, mood: 'open' }, { back: (p) => p.box(bag, -0.26, 0.02, 0.2, 0.28, 0.05) }, false, 0.86);
    pen.at(0.17, -0.2, 0.2, (p) => {
      p.poly(office.paper, [[-0.4, -0.3], [-0.12, -0.38], [0.14, -0.28], [0.42, -0.36], [0.42, 0.28], [0.14, 0.34], [-0.12, 0.26], [-0.4, 0.34]]);
      p.line(near(look, 5, 0.5), 0.07, [-0.28, 0.14], [-0.1, 0.12], [-0.1, -0.12], [0.12, -0.1], [0.12, 0.14], [0.3, 0.1]);
    }, 0.1, false, 0.06);
  },
  ({ pen, office, clerk, person }, k) => { // A desk, and more work
    person(0.02, -0.02, clerk(k, { specs: office.paints[k % office.paints.length] }), { ...STAND, hands: [[-0.12, -0.52], [0.14, -0.52]], short: 0.8, mood: 'calm' });
    block(pen, office.wood, 0.24, 0.24, 0.5, 0.26, 0.2);
    for (const a of [-0.2, 0.0]) pen.poly(light(pen.look, office.wood, 0.14), [plan(a, 0.245, 0.17), plan(a + 0.17, 0.245, 0.17), plan(a + 0.17, 0.245, 0.05), plan(a, 0.245, 0.05)]);
    pile(pen, office, -0.2, -0.13, 5 + (k % 4), 0.16, k);
    sheet(pen, office, 0.04, -0.13, 0.17, 0.2);
    lamp(pen, office, 0.26, -0.13, 0.2);
  },
  ({ pen, office, clerk, person }, k) => { // Carries everything at once
    person(0, 0.06, clerk(k), { ...WALK, hands: [[0.24, -0.46], [0.2, -0.44]], nod: -0.1, mood: 'puff' });
    pile(pen, office, 0.17, -0.22, 11, 0.22, k);
    pen.at(0.13, -0.225, TALL, (p) => p.ball(clerk(k).skin, 0, 0, 0.05), 0, false, 0.018);
    sheet(pen, office, 0.32, -0.62, 0.13, 0.7);
    sheet(pen, office, -0.24, 0.12, 0.14, -0.3);
  },
  ({ pen, office, clerk, person }, k) => { // Up on the ladder
    for (const x of [-0.08, 0.09]) pen.rod(office.wood, 0.024, [[x + 0.02, 0.08], [x + 0.08, -0.62]]);
    for (let i = 0; i < 6; i++) pen.rod(office.wood, 0.018, [[-0.055 + i * 0.01, -0.02 - i * 0.11], [0.115 + i * 0.01, -0.02 - i * 0.11]]);
    person(0.05, -0.2, clerk(k), { ...STAND, hands: [[-0.24, -0.82], [0.12, -0.56]], arms: [-1, -1], face: -1, mood: 'smile' }, { held: [(p) => p.poly(office.card, [[-0.2, -0.12], [0.02, -0.15], [0.05, 0.05], [-0.17, 0.08]]), null] }, false, 0.92);
    pile(pen, office, 0.3, 0.12, 4, 0.2, k);
  },
  ({ pen, clerk, person, office }, k) => { // They have not met for eleven years
    person(-0.17, 0.05, clerk(k), { ...WALK, hands: [[0.24, -0.68], [0.2, -0.6]], mood: 'laugh' });
    person(0.19, 0.05, clerk(k + 1), { ...WALK, hands: [[0.24, -0.64], [0.2, -0.7]], mood: 'laugh' }, {}, true);
    sheet(pen, office, 0.02, 0.13, 0.15, 0.5);
  },
  ({ pen, office, clerk, person, look }, k) => { // Grandmother knits, the wool comes from the string
    const chair = office.paints[(k + 1) % office.paints.length];
    pen.disc(office.shade, 0.04, 0.05, 0.28, 0.06);
    pen.box(chair, -0.2, -0.48, 0.4, 0.46, [0.12, 0.12, 0.03, 0.03]);
    const wear = clerk(k, { style: 2, legs: 'skirt', hem: 0.8, specs: office.gold, hat: 'none' });
    person(0, 0.06, { ...wear, hair: distinct(wear.skin, [lerpColor(look.ink, look.pale, 0.78), look.ink], 60) }, { hip: [0, -0.26], neck: [0, -0.58], hands: [[-0.07, -0.34], [0.07, -0.34]], feet: [[-0.06, 0], [0.06, 0]], knees: [[-0.1, -0.2], [0.1, -0.2]], short: 0.7, face: 0, mood: 'smile' });
    for (const s of [-1, 1]) pen.box(deep(look, chair, 0.14), s * 0.2 - 0.045, -0.2, 0.09, 0.22, 0.03);
    const wool = office.paints[(k + 3) % office.paints.length];
    pen.box(wool, -0.07, -0.16, 0.14, 0.13, 0.01);
    for (const s of [-1, 1]) pen.rod(office.gold, 0.012, [[s * -0.02, -0.15], [s * 0.12, -0.25]]);
    pen.ball(wool, 0.3, 0.09, 0.055);
    pen.curve(wool, 0.012, [[0.06, -0.05], [0.16, 0.08], [0.27, 0.12]]);
  },
  ({ pen, office, clerk, person }, k) => { // The beard shows how long
    const wear = clerk(k, { style: 6, hat: k % 2 ? 'band' : 'none' });
    const beard = distinct(wear.skin, [lerpColor(pen.look.ink, pen.look.pale, 0.84), pen.look.ink], 60);
    person(0, 0.04, { ...wear, hair: beard }, { ...STAND, hands: [[-0.12, -0.56], [0.12, -0.56]], short: 0.8, mood: 'calm' });
    pen.form(beard, (c) => {
      c.moveTo(-0.055, -0.5);
      c.bezierCurveTo(-0.12, -0.3, -0.08, -0.1, -0.14, 0.02);
      c.quadraticCurveTo(-0.24, 0.14, -0.36, 0.1);
      c.quadraticCurveTo(-0.24, 0.2, -0.04, 0.12);
      c.bezierCurveTo(0.08, 0.02, 0.1, -0.3, 0.055, -0.5);
      c.quadraticCurveTo(0, -0.46, -0.055, -0.5);
    });
    for (const d of [-0.02, 0.025]) pen.curve(deep(pen.look, beard, 0.25), 0.01, [[d, -0.42], [d - 0.01, -0.2], [d - 0.05, 0.02]]);
    pen.at(-0.09, -0.2, 0.1, (p) => {
      p.poly(office.paints[k % office.paints.length], [[-0.6, -0.35], [0.6, 0.35], [0.6, -0.35], [-0.6, 0.35]]);
    }, 0, false, 0.12);
    sheet(pen, office, 0.24, 0.1, 0.15, 0.2);
  },
  ({ pen, office, clerk, person, look }, k) => { // Sees over the cabinets
    const wear = clerk(k);
    person(-0.02, 0.05, wear, { ...STAND, neck: [0.04, -0.77], hands: [[0.17, -0.7], [0.19, -0.6]], face: 1, mood: 'open' });
    pen.rod(office.steel, 0.05, [[0.06, -0.52], [0.15, -0.52]]);
    pen.rod(office.steel, 0.05, [[0.15, -0.5], [0.15, -0.94]]);
    pen.rod(office.steel, 0.05, [[0.15, -0.94], [0.24, -0.94]]);
    pen.ball(near(look, 205, 0.7), 0.26, -0.94, 0.02, 0.034);
    for (const [x, y] of [[0.115, -0.43], [0.12, -0.37]]) pen.at(x, y, TALL, (p) => p.ball(wear.skin, 0.05, 0, 0.044), 0, false, 0.018);
    void office;
  },
  ({ pen, office, clerk, person, look }, k) => { // Something grows out of the files
    plant(pen, office, 0.2, 0.08, 0.5, k + 1);
    person(-0.12, 0.05, clerk(k), { ...STAND, neck: [0.04, -0.77], hands: [[0.24, -0.62], [0.18, -0.52]], face: 1, mood: 'smile' });
    const can = office.paints[(k + 2) % office.paints.length];
    pen.limb(can, [[0.03, -0.3], [0.08, -0.34], [0.12, -0.36]], [0.012, 0.009, 0.012]);
    pen.box(can, -0.045, -0.35, 0.09, 0.08, 0.01);
    for (const x of [0.14, 0.16, 0.18]) pen.disc(near(look, 205, 0.62), x, -0.34 + (x - 0.14) * 1.4, 0.008, 0.014);
  },
  ({ pen, office, clerk, person, look }, k) => { // The explorer and a dog that knows the way
    person(-0.14, 0.03, clerk(k, { hat: 'scarf' }), { ...WALK, hands: [[0.24, -0.64], [-0.1, -0.46]], mood: 'smile' }, {
      back: (p) => {
        p.box(office.leaf, -0.28, 0, 0.22, 0.32, 0.06);
        p.box(office.gold, -0.3, -0.1, 0.26, 0.11, 0.05);
      },
    });
    pen.disc(withAlpha(office.gold, 0.4), 0.02, -0.33, 0.1);
    pen.rod(look.ink, 0.01, [[0.01, -0.36], [0.02, -0.31]]);
    pen.box(office.gold, -0.01, -0.32, 0.06, 0.08, 0.015);
    pen.at(0.22, 0.09, 0.36, (p) => smallDog(p, look.pale, office.wood, office.paints[k % office.paints.length]), 0, false, 0.032);
  },
  ({ pen, office, clerk, person, look }, k) => { // Lunch on the carpet
    const cloth = office.paints[k % office.paints.length];
    const rug: Dot[] = [plan(-0.2, 0.26), plan(0.32, 0.26), plan(0.32, -0.18), plan(-0.2, -0.18)];
    pen.poly(cloth, rug);
    pen.clip((c) => rug.forEach((dot) => c.lineTo(...dot)), () => weave(pen, 3, light(look, cloth, 0.65), cloth, [-0.5, -0.3, 0.5, 0.4], 0.12));
    person(-0.17, 0.0, clerk(k), { ...CROSSED, hands: [[-0.08, -0.28], [0.12, -0.36]], mood: 'laugh' }, {}, false, 1.05);
    person(0.19, 0.0, clerk(k + 1), { ...CROSSED, face: -1, mood: 'smile' }, {}, false, 1.05);
    pen.ball(look.pale, 0.02, 0.1, 0.08, 0.035);
    pen.poly(near(look, 44, 0.76), [[-0.03, 0.09], [0.06, 0.1], [0.02, 0.03]]);
    pen.box(near(look, 5, 0.5), 0.13, 0.04, 0.045, 0.09, 0.012);
  },
  ({ pen, office, clerk, person, look }, k) => { // Air mail
    person(-0.06, 0.05, clerk(k), { ...STAND, neck: [0.02, -0.78], hands: [[0.26, -0.92], [-0.16, -0.5]], face: 1, mood: 'laugh' });
    for (const [x, y, s] of [[0.24, -0.66, 0.2], [0.4, -0.46, 0.14]]) pen.at(x, y, s, (p) => {
      p.poly(office.paper, [[-0.5, 0.06], [0.6, -0.16], [-0.3, 0.3]]);
      p.poly(deep(look, office.paper, 0.25), [[-0.5, 0.06], [0.6, -0.16], [-0.44, -0.2]]);
    }, s > 0.15 ? -0.3 : 0.2, false, 0.05);
    pile(pen, office, 0.24, 0.12, 5, 0.18, k);
  },
];

/** The string ends here */
function coffee({ pen, office, look, person, clerk }: Cell, k: number) {
  block(pen, office.wood, 0.22, 0.2, 0.42, 0.3, 0.22);
  const metal = office.paints[(k + 1) % office.paints.length];
  pen.box(metal, -0.14, -0.5, 0.22, 0.3, [0.05, 0.05, 0.01, 0.01]);
  pen.flat(deep(look, metal, 0.6), -0.1, -0.36, 0.14, 0.13, 0.01);
  pen.disc(office.gold, -0.03, -0.44, 0.022);
  pen.box(look.pale, -0.065, -0.29, 0.07, 0.065, [0, 0, 0.02, 0.02]);
  for (const [x, y] of [[0.14, -0.19], [0.19, -0.16]]) pen.box(look.pale, x, y, 0.055, 0.05, [0, 0, 0.015, 0.015]);
  for (const x of [-0.06, -0.02]) pen.curve(withAlpha(look.ink, 0.5), 0.012, [[x, -0.52], [x + 0.02, -0.58], [x - 0.01, -0.64]]);
  person(-0.31, 0.08, clerk(k), { ...STAND, hands: [[0.14, -0.68], [0.13, -0.46]], face: 1, mood: 'shut' }, { held: [(p) => p.box(look.pale, -0.02, -0.06, 0.09, 0.08, [0, 0, 0.03, 0.03]), null] });
}

/** What stands around where nobody is */
const THINGS: readonly ((cell: Cell, k: number) => void)[] = [
  ({ pen, office }, k) => {
    pile(pen, office, -0.12, 0.05, 6, 0.24, k);
    pile(pen, office, 0.16, 0.1, 3, 0.22, k + 1);
  },
  ({ pen, office }, k) => plant(pen, office, 0, 0.08, 0.5, k),
  ({ pen, office, look }, k) => {
    pile(pen, office, 0.02, 0.08, 4, 0.36, k);
    pen.at(0.02, -0.06, 0.4, (p) => sleepingCat(p, pick([look.pale, near(look, 26, 0.6), lerpColor(look.ink, look.pale, 0.5)], (k % 3) / 3), office.wood), 0, k % 2 > 0, 0.034);
  },
];

// ── Cabinets ─────────

type Face = (a: number, h: number) => Dot;

const FRONTS = 4;
/** One side of a cabinet; `a` runs along it and `h` up, both from 0 to 1 */
function cabinetFront(pen: Pen, office: Office, face: Face, body: string, kind: number, k: number, full: number) {
  const { look, paints, paper, card, gold } = office;
  const quad = (color: string, a0: number, h0: number, a1: number, h1: number, rim = 0.006) => pen.poly(color, [face(a0, h0), face(a1, h0), face(a1, h1), face(a0, h1)], rim);
  const [cols, rows] = [[4, 3], [3, 2], [1, 2], [6, 3]][kind % FRONTS];
  if (kind % FRONTS === 2) { // Shelves with folders
    for (let row = 0; row < rows; row++) {
      const [h0, h1] = [0.08 + row * 0.46, 0.46 + row * 0.46];
      quad(deep(look, body, 0.6), 0.04, h0, 0.96, h1);
      for (let i = 0; i < 13; i++) {
        if ((i * 5 + k + row * 3) % 11 > 2 + full * 9) continue;
        const color = [paints[(i + k) % paints.length], card, paper, lerpColor(body, paints[(i * 3 + k) % paints.length], 0.6)][(i * 7 + row) % 4];
        quad(color, 0.05 + i * 0.07, h0, 0.05 + i * 0.07 + 0.062, h0 + 0.24 + ((i * 3 + k) % 4) * 0.035, 0.004);
      }
    }
    return;
  }
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
    const [w, h] = [0.94 / cols, 0.9 / rows];
    const [a, b] = [0.03 + col * w, 0.05 + row * h];
    const n = (col * 5 + row * 3 + k) % 13;
    const open = n < full * 3.2 && row > 0;
    if (kind % FRONTS === 3) { // Rolls in their holes
      quad(deep(look, body, 0.6), a + 0.01, b + 0.02, a + w - 0.01, b + h - 0.02, 0.004);
      const [x, y] = face(a + w / 2, b + h / 2);
      if (n < 3 + full * 8) {
        pen.ball(n % 4 ? paper : card, x, y, 0.032, 0.036, 0, 0.006);
        pen.disc(deep(look, body, 0.4), x, y, 0.013, 0.016);
      }
      continue;
    }
    quad(open ? light(look, body, 0.3) : light(look, body, 0.12), a + 0.012, b + 0.02, a + w - 0.012, b + h - 0.02);
    const [mx, my] = face(a + w / 2, b + h * 0.5);
    if (open) { // Papers look out
      const [lx, ly] = face(a + 0.03, b + h - 0.03);
      const [rx, ry] = face(a + w - 0.03, b + h - 0.03);
      pen.poly(paper, [[lx, ly], [lx + (rx - lx) * 0.1, ly - 0.07 + (ry - ly) * 0.1], [lx + (rx - lx) * 0.6, ly - 0.06 + (ry - ly) * 0.6], [lx + (rx - lx) * 0.6, ly + (ry - ly) * 0.6]], 0.006);
      pen.poly(paints[n % paints.length], [[lx + (rx - lx) * 0.45, ly + (ry - ly) * 0.45], [lx + (rx - lx) * 0.5, ly - 0.05 + (ry - ly) * 0.5], [lx + (rx - lx) * 0.95, ly - 0.05 + (ry - ly) * 0.95], [rx, ry]], 0.006);
    }
    quad(paper, a + w * 0.3, b + h * 0.56, a + w * 0.7, b + h * 0.76, 0);
    pen.ball(gold, mx, my + 0.02, 0.013, 0.01, 0, 0.004);
  }
}

// scheme-mode: semantic — bg for the floor, quiet mixes of ink and foregrounds for cabinets, bright foregrounds for people and folders
export const archiveCorridorClerks: PatternGenerator = {
  name: 'archive-corridor-clerks',
  displayName: 'Archive Corridor Clerks',
  description:
    'An archive so large that its clerks have not been seen for years: cabinets form a true maze, one clerk has a bed, one a tent, a trolley race is on, a string leads to the coffee, a ghost files itself and a boy looks for the exit.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const corridorWidth = getParam(options, paramDefs, 'corridorWidth');
    const cabinets = getParam(options, paramDefs, 'cabinets');
    const clerks = getParam(options, paramDefs, 'clerks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34, 72);
    const [slideX, slideY] = rolls(forkRand(rand), 2);
    const deal = forkRand(rand);
    const sceneAt = dealer(SCENES, deal, 3);
    const cellAt = forkPlaces(rand);
    const wayAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const blockAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // One cell is a corridor and the cabinet behind it
    const thick = 0.2;
    const size = 0.86 * corridorWidth + thick;
    const tall = 0.24 + cabinets * 0.2;
    const [offX, offY] = [(slideX - 0.5) * size, (slideY - 0.5) * size];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const paints = colors.map((color) => toned(look, color, 0.54));
    const office: Office = {
      look,
      paints,
      paper: pale,
      wood: near(look, 28, 0.44),
      steel: lerpColor(ink, pale, 0.5),
      gold: near(look, 46, 0.76),
      leaf: near(look, 140, 0.46),
      shade: withAlpha(ink, night ? 0.4 : 0.26),
      card: light(look, near(look, 38, 0.66), 0.35),
    };
    const quiet = [near(look, 160, 0.46), near(look, 30, 0.46), near(look, 215, 0.46)].map((color, i) => toned(look, lerpColor(color, lerpColor(ink, pale, 0.5), 0.5), (night ? 0.42 : 0.52) + i * 0.035));
    const floor = night ? lerpColor(bg, near(look, 32, 0.5), 0.2) : lerpColor(bg, near(look, 34, 0.62), single ? 0.14 : 0.3);
    const carpet = toned(look, lerpColor(near(look, 2, 0.4), lerpColor(ink, pale, 0.4), single ? 0 : 0.34), night ? 0.3 : 0.38);
    const twine = distinct(carpet, [near(look, 50, 0.82), pale], 120);

    const at = (u: number, v: number, h = 0): Dot => {
      const [x, y] = plan(u * size, v * size, h);
      return [x + offX, y + offY];
    };
    /** Every cell has exactly one opening to the back, on the left or on the right: so all ways are one tree without a circle */
    const goesUp = (i: number, j: number) => wayAt(i, j)() < 0.5;
    const back = (i: number, j: number): Dot => (goesUp(i, j) ? [i, j - 1] : [i - 1, j]);

    const [dFrom, dTo] = [Math.floor((-halfY - offY) / (DOWN * size)) - 2, Math.ceil((halfY - offY + tall) / (DOWN * size)) + 2];
    const [eFrom, eTo] = [Math.floor((-halfX - offX) / (ACROSS * size)) - 2, Math.ceil((halfX - offX) / (ACROSS * size)) + 2];
    const cells: Dot[] = [];
    for (let d = dFrom; d <= dTo; d++) for (let e = eFrom; e <= eTo; e++) if (wrap(d + e, 2) === 0) cells.push([(d + e) / 2, (d - e) / 2]);

    // The floor with its boards
    pen.flat(floor, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    pen.stroke(lerpColor(floor, night ? pale : ink, 0.13), 0.01, (c) => {
      for (const [i, j] of cells) for (let n = 0; n < 5; n++) {
        const [ax, ay] = at(i, j + n / 5);
        const [bx, by] = at(i + 1, j + n / 5);
        c.moveTo(ax, ay);
        c.lineTo(bx, by);
      }
    });
    // The carpet lies on every way
    const strips = (wide: number) => (c: Ctx) => {
      for (const [i, j] of cells) {
        const [bi, bj] = back(i, j);
        const [a0, a1, b0, b1] = [Math.min(i, bi) + 0.5 - wide, Math.max(i, bi) + 0.5 + wide, Math.min(j, bj) + 0.5 - wide, Math.max(j, bj) + 0.5 + wide];
        c.moveTo(...at(a0, b0));
        for (const [a, b] of [[a1, b0], [a1, b1], [a0, b1]]) c.lineTo(...at(a, b));
        c.closePath();
      }
    };
    for (const [color, wide] of [[deep(look, carpet, 0.35), 0.235], [office.gold, 0.21], [carpet, 0.18]] as const) pen.form(color, strips(wide), 0);
    pen.stroke(lerpColor(carpet, office.gold, 0.4), 0.016, (c) => {
      for (const [i, j] of cells) {
        const [bi, bj] = back(i, j);
        for (const t of [0, 0.25, 0.5, 0.75]) {
          const [u, v] = [mix(i, bi, t) + 0.5, mix(j, bj, t) + 0.5];
          for (const [n, [a, b]] of ([[0, -0.07], [0.07, 0], [0, 0.07], [-0.07, 0]] as const).entries()) {
            if (n) c.lineTo(...at(u + a, v + b));
            else c.moveTo(...at(u + a, v + b));
          }
          c.closePath();
        }
      }
    });

    // Strings start in one cell of each block and follow the way back to the coffee
    const pots = new Set<string>();
    const walkers = new Set<string>();
    const strings: Dot[][] = [];
    const SPAN = 5;
    const spans = (from: number, to: number) => Array.from({ length: Math.floor(to / SPAN) - Math.floor(from / SPAN) + 3 }, (_, n) => Math.floor(from / SPAN) - 1 + n);
    const [iFrom, iTo, jFrom, jTo] = [(dFrom + eFrom) / 2, (dTo + eTo) / 2, (dFrom - eTo) / 2, (dTo - eFrom) / 2];
    for (const bi of spans(iFrom, iTo)) for (const bj of spans(jFrom, jTo)) {
      const [a, b] = rolls(blockAt(bi, bj), 2);
      let cell: Dot = [bi * SPAN + Math.floor(a * SPAN), bj * SPAN + Math.floor(b * SPAN)];
      walkers.add(cell.join());
      const way: Dot[] = [cell];
      for (let n = 0; n < 6; n++) {
        cell = back(...cell);
        way.push(cell);
      }
      pots.add(cell.join());
      strings.push(way);
    }
    for (const way of strings) {
      const spots = way.flatMap(([i, j], n): Dot[] => {
        const sway = n % 2 ? 0.09 : -0.09;
        const next = way[n + 1];
        return next ? [at(i + 0.5 + sway, j + 0.5 + sway * 0.6), at((i + next[0]) / 2 + 0.5, (j + next[1]) / 2 + 0.5)] : [at(i + 0.5, j + 0.5)];
      });
      pen.curve(deep(look, carpet, 0.6), 0.046, spots);
      pen.curve(twine, 0.028, spots);
    }

    // Light on the floor
    for (const [i, j] of cells) {
      const [there] = rolls(cellAt(i, j, 1), 1);
      if (there < 0.34) pen.disc(withAlpha(office.gold, night ? 0.24 : 0.26), ...at(i + 0.5, j + 0.5), 0.52 * size, 0.38 * size);
    }

    // Everything that stands, from the back to the front
    const t = thick / size / 2;
    for (const [i, j] of cells) {
      const own = cellAt(i, j);
      const [kindRoll, tone, serial, there, flip, stuff, spot] = rolls(own, 7);
      const k = Math.floor(serial * 24);
      const body = quiet[Math.floor(tone * quiet.length)];
      const [x, y] = at(i + 0.5, j + 0.5);
      if (Math.abs(x) > halfX + 1.4 || y < -halfY - 1.2 || y > halfY + 1.6) continue;
      const up = goesUp(i, j);
      const kind = Math.floor(kindRoll * FRONTS);

      // The shadow of the cabinet, then the cabinet along the closed side
      const [u0, u1, v0, v1] = up ? [i - t, i + t, j + t, j + 1 - t] : [i + t, i + 1 - t, j - t, j + t];
      const wall = (color: string, a0: number, a1: number, b0: number, b1: number) => {
        pen.poly(color, [at(a0, b1), at(a1, b1), at(a1, b1, tall), at(a0, b1, tall)], 0.008);
        pen.poly(deep(look, color, 0.24), [at(a1, b1), at(a1, b0), at(a1, b0, tall), at(a1, b1, tall)], 0.008);
        pen.poly(light(look, color, 0.34), [at(a0, b1, tall), at(a1, b1, tall), at(a1, b0, tall), at(a0, b0, tall)], 0.008);
      };
      pen.facet(office.shade, at(i - t, j + t), at(i + t, j + t), at(up ? i + t + 0.12 : i + 1, up ? j + 1 : j + t + 0.1), at(up ? i + t : i, up ? j + 1 : j + t + 0.1));
      const post = lerpColor(body, ink, 0.1);
      wall(post, i - t, i + t, j - t, j + t);
      wall(body, u0, u1, v0, v1);
      if (up) cabinetFront(pen, office, (a, h) => at(u1, mix(v1, v0, a), h * tall), deep(look, body, 0.24), kind, k, cabinets);
      else cabinetFront(pen, office, (a, h) => at(mix(u0, u1, a), v1, h * tall), body, kind, k, cabinets);
      // Things on top
      const [tx, ty] = at((u0 + u1) / 2, (v0 + v1) / 2, tall);
      if (stuff < cabinets * 0.3) pile(pen, office, tx, ty + 0.03, 2 + (k % 5), 0.17, k);
      else if (stuff < cabinets * 0.42) plant(pen, office, tx, ty + 0.02, 0.3, k);
      else if (stuff < cabinets * 0.52) pen.at(tx, ty + 0.03, 0.34, (p) => sleepingCat(p, pick([pale, near(look, 26, 0.6), lerpColor(ink, pale, 0.4)], (k % 3) / 3), office.wood), 0, k % 2 > 0, 0.036);
      else if (stuff < cabinets * 0.62) {
        pen.ball(near(look, 205, 0.6), tx, ty - 0.1, 0.075);
        pen.blob(office.leaf, [[tx - 0.04, ty - 0.14], [tx + 0.02, ty - 0.13], [tx + 0.03, ty - 0.08], [tx - 0.03, ty - 0.07]], 0);
        pen.arc(office.gold, 0.014, tx, ty - 0.1, 0.09, -0.6, 2.2);
        pen.rod(office.gold, 0.016, [[tx, ty], [tx, ty - 0.02]]);
      } else if (stuff > 0.86) lamp(pen, office, ...at(i, j, tall - 0.01), 0.18);

      const cell: Cell = {
        pen,
        look,
        office,
        clerk: (n, more = {}) => {
          const mine = crowdAt(i, j, n);
          const wear = wearOf(look, mine, floor, paints);
          const [a, b, c] = rolls(mine, 3);
          const top = distinct(wear.skin, [distinct(floor, [pick(paints, a), ...paints], 80), ...paints, pale], 85);
          const made: Wear = { ...wear, top, trim: distinct(top, [pale, pick(paints, b), ink], 100), low: distinct(top, [lerpColor(ink, near(look, 230, 0.4), 0.5), pale], 60), hat: c < 0.18 ? 'cap' : c < 0.3 ? 'band' : 'none', legs: wear.legs === 'robe' ? 'trousers' : wear.legs, moustache: more.child ? false : wear.moustache, ...more };
          return { ...made, hatColor: distinct(made.hair, [pick(paints, b), ...paints], 80) };
        },
        person: (px, py, wear, pose, extra = {}, mirror = false, scale = 1) => {
          pen.disc(office.shade, px + 0.03, py, 0.17 * scale, 0.045);
          pen.at(px, py, TALL * scale, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.0175);
        },
      };
      const [cx, cy] = at(i + 0.47, j + 0.47);
      const name = [i, j].join();
      pen.at(cx, cy, 1, () => {
        if (pots.has(name)) coffee(cell, k);
        else if (there < clerks + 0.02) {
          if (walkers.has(name)) { // Follows the string
            const wear = cell.clerk(k);
            cell.person(0, 0.05, wear, { ...WALK, neck: [0.08, -0.74], hands: [[0.24, -0.4], [0.16, -0.36]], nod: 0.2, mood: 'open' });
            pen.curve(twine, 0.016, [[0.14, -0.2], [0.2, -0.06], [0.12, 0.05], [0, 0.03]]);
          } else sceneAt(i + j, Math.floor((i - j) / 2))(cell, k);
        } else if (spot < 0.7) THINGS[k % THINGS.length](cell, k);
      }, 0, flip < 0.5);
    }
    ctx.restore();
  },
};
