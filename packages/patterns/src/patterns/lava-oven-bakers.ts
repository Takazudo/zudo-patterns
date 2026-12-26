import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'caveSize', label: 'Cave Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lavaFlow', label: 'Lava Flow', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'bakers', label: 'Bakers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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
  baker(pen: Pen, color: string) {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(pen.look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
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

interface Forge {
  look: Look;
  /** From the cool edge to the hot middle */
  lava: readonly string[];
  crust: string;
  cut: string;
  flour: string;
  wood: string;
  iron: string;
  /** Rock that people stand on, and rock tables */
  stone: string;
  paints: readonly string[];
  shade: string;
}

// ── Bread ─────────

type Loaf = 'round' | 'plait' | 'stick' | 'pretzel' | 'horn' | 'pie';
const LOAVES: readonly Loaf[] = ['round', 'plait', 'horn', 'pretzel', 'stick', 'pie'];

/** One unit long, lying on y = 0 */
function loaf(pen: Pen, { look, crust, cut, lava }: Forge, kind: Loaf) {
  const dark = deep(look, crust, 0.4);
  if (kind === 'pretzel') {
    const rope = (c: Ctx) => {
      c.moveTo(-0.2, -0.06);
      c.bezierCurveTo(0.3, -0.3, 0.56, -0.62, 0.3, -0.7);
      c.bezierCurveTo(0.08, -0.76, 0.02, -0.5, 0, -0.44);
      c.bezierCurveTo(-0.02, -0.5, -0.08, -0.76, -0.3, -0.7);
      c.bezierCurveTo(-0.56, -0.62, -0.3, -0.3, 0.2, -0.06);
    };
    pen.stroke(deep(look, crust, 0.72), 0.21 + pen.rim, rope);
    pen.stroke(crust, 0.21, rope);
    for (const [x, y] of [[-0.34, -0.6], [0.33, -0.58], [-0.18, -0.68], [0.16, -0.68], [-0.14, -0.26], [0.16, -0.28], [0.02, -0.18]]) pen.disc(cut, x, y, 0.028);
  } else if (kind === 'horn') {
    pen.form(crust, (c) => {
      c.moveTo(-0.5, -0.02);
      c.bezierCurveTo(-0.44, -0.62, 0.44, -0.62, 0.5, -0.02);
      c.bezierCurveTo(0.24, -0.24, -0.24, -0.24, -0.5, -0.02);
    });
    for (const x of [-0.28, -0.1, 0.1, 0.28]) pen.line(dark, 0.035, [x * 0.8, -0.42 + Math.abs(x) * 0.3], [x * 1.08, -0.18 + Math.abs(x) * 0.12]);
  } else if (kind === 'plait') {
    for (let i = 0; i < 5; i++) pen.ball(i % 2 ? light(look, crust, 0.2) : crust, -0.36 + i * 0.18, -0.17, 0.17, 0.12, i % 2 ? 0.7 : -0.7);
  } else if (kind === 'stick') {
    pen.limb(crust, [[-0.48, -0.1], [0, -0.13], [0.48, -0.1]], [0.05, 0.11, 0.05]);
    for (const k of [-0.27, -0.09, 0.09, 0.27]) pen.line(cut, 0.045, [k - 0.05, -0.07], [k + 0.05, -0.19]);
  } else if (kind === 'pie') {
    pen.poly(light(look, crust, 0.2), [[-0.46, -0.2], [0.46, -0.2], [0.34, 0], [-0.34, 0]]);
    pen.form(crust, (c) => {
      c.moveTo(-0.5, -0.18);
      c.bezierCurveTo(-0.4, -0.52, 0.4, -0.52, 0.5, -0.18);
      c.closePath();
    });
    for (const x of [-0.2, 0, 0.2]) pen.line(lava[1], 0.045, [x - 0.05, -0.28], [x + 0.03, -0.38]);
  } else {
    pen.form(crust, (c) => {
      c.moveTo(-0.42, 0);
      c.bezierCurveTo(-0.54, -0.56, 0.54, -0.56, 0.42, 0);
      c.closePath();
    });
    pen.line(cut, 0.05, [-0.17, -0.32], [0.17, -0.14]);
    pen.line(cut, 0.05, [0.17, -0.32], [-0.17, -0.14]);
  }
}

function steam(pen: Pen, color: string, x: number, y: number, h: number) {
  for (const k of [-1, 0, 1]) pen.curve(color, 0.018, [[x + k * 0.07, y], [x + k * 0.07 + 0.03, y - h * 0.33], [x + k * 0.07 - 0.03, y - h * 0.66], [x + k * 0.07 + 0.02, y - h * (k ? 0.85 : 1.1)]]);
}

// ── Those who live here ─────────

/** One unit long, on y = 0, looks to the right */
function salamander(pen: Pen, skin: string, spot: string, mood: 'smile' | 'sleep' = 'smile') {
  const { look } = pen;
  pen.limb(skin, [[-0.18, -0.12], [-0.44, -0.08], [-0.6, -0.2], [-0.5, -0.36], [-0.4, -0.28]], [0.1, 0.07, 0.05, 0.035, 0.012]);
  for (const [x, far] of [[-0.12, 1], [0.2, 1], [-0.2, 0], [0.12, 0]]) pen.limb(far ? deep(look, skin, 0.22) : skin, [[x, -0.12], [x + 0.06, -0.03], [x + 0.14, -0.02]], [0.05, 0.035, 0.035]);
  pen.blob(skin, [[-0.24, -0.16], [0, -0.26], [0.24, -0.24], [0.28, -0.1], [0, -0.05], [-0.22, -0.07]]);
  for (const [x, y, r] of [[-0.12, -0.17, 0.04], [0.02, -0.19, 0.035], [0.13, -0.14, 0.03], [-0.36, -0.1, 0.03]]) pen.disc(spot, x, y, r);
  pen.blob(skin, [[0.16, -0.3], [0.36, -0.42], [0.58, -0.32], [0.6, -0.2], [0.4, -0.12], [0.2, -0.18]]);
  const eye = distinct(skin, [look.ink, look.pale], 90);
  if (mood === 'sleep') pen.arc(eye, 0.025, 0.41, -0.3, 0.05, 0.2, Math.PI - 0.2);
  else pen.disc(eye, 0.42, -0.3, 0.032, 0.042);
  pen.arc(eye, 0.022, 0.5, -0.27, 0.08, 0.5, 1.9);
}

/** Sits and looks to the right, one unit tall */
function dragon(pen: Pen, skin: string, belly: string, wing: string, hat: string, tongue: string) {
  const { look } = pen;
  pen.limb(skin, [[-0.14, -0.1], [-0.44, -0.04], [-0.62, -0.14], [-0.62, -0.32]], [0.13, 0.08, 0.05, 0.02]);
  pen.poly(wing, [[-0.68, -0.3], [-0.6, -0.48], [-0.54, -0.28]]);
  pen.poly(wing, [[-0.1, -0.5], [-0.42, -0.82], [-0.4, -0.62], [-0.54, -0.62], [-0.44, -0.48], [-0.52, -0.4], [-0.14, -0.32]]);
  pen.blob(skin, [[-0.14, -0.6], [0.1, -0.62], [0.22, -0.36], [0.2, -0.06], [0, 0], [-0.24, -0.04], [-0.26, -0.34]]);
  pen.blob(belly, [[0.02, -0.54], [0.14, -0.54], [0.2, -0.3], [0.16, -0.06], [0.04, -0.06], [0.03, -0.3]]);
  for (const y of [-0.42, -0.3, -0.18]) pen.line(deep(look, belly, 0.25), 0.014, [0.05, y], [0.18, y]);
  pen.blob(skin, [[-0.2, -0.24], [0, -0.28], [0.12, -0.14], [0.1, -0.02], [-0.18, -0.02]]);
  pen.blob(skin, [[-0.02, -0.08], [0.2, -0.08], [0.28, -0.02], [0, 0]]);
  for (const [x, y] of [[-0.16, -0.62], [-0.22, -0.48], [-0.12, -0.76]]) pen.poly(wing, [[x - 0.03, y + 0.07], [x - 0.09, y - 0.02], [x + 0.04, y - 0.02]]);
  pen.limb(skin, [[0.0, -0.5], [0.0, -0.76]], [0.14, 0.12]);
  pen.blob(skin, [[-0.12, -0.8], [0.02, -0.94], [0.2, -0.88], [0.42, -0.8], [0.44, -0.68], [0.24, -0.64], [0, -0.64]]);
  pen.blob(tongue, [[0.4, -0.68], [0.5, -0.66], [0.52, -0.6], [0.44, -0.62]]);
  const eye = distinct(skin, [look.ink, look.pale], 90);
  pen.arc(eye, 0.022, 0.13, -0.82, 0.045, Math.PI + 0.2, TAU - 0.2);
  pen.curve(eye, 0.018, [[0.2, -0.7], [0.32, -0.7], [0.42, -0.72]]);
  pen.disc(eye, 0.4, -0.77, 0.013);
  for (const x of [-0.1, 0.0]) pen.box(hat, x - 0.03, -0.99, 0.16, 0.09, 0.02);
  pen.blob(hat, [[-0.14, -0.98], [-0.18, -1.1], [-0.06, -1.16], [0.02, -1.18], [0.14, -1.13], [0.14, -1.0]]);
  pen.box(hat, -0.12, -0.99, 0.26, 0.08, 0.02);
  // Tastes from one claw
  pen.limb(skin, [[0.08, -0.46], [0.28, -0.42], [0.4, -0.56]], [0.07, 0.05, 0.045]);
}

/** Hangs from (0, 0) with folded wings */
function bat(pen: Pen, fur: string, wing: string) {
  const { look } = pen;
  for (const x of [-0.06, 0.06]) pen.line(look.ink, 0.04, [x, 0], [x, 0.16]);
  pen.blob(fur, [[-0.16, 0.18], [0.16, 0.18], [0.2, 0.5], [0, 0.66], [-0.2, 0.5]]);
  for (const s of [-1, 1]) pen.form(wing, (c) => {
    c.moveTo(s * 0.04, 0.12);
    c.quadraticCurveTo(s * 0.42, 0.2, s * 0.32, 0.68);
    c.quadraticCurveTo(s * 0.2, 0.56, s * 0.02, 0.56);
    c.closePath();
  });
  pen.ball(fur, 0, 0.76, 0.18, 0.17);
  for (const s of [-1, 1]) {
    pen.poly(fur, [[s * 0.06, 0.88], [s * 0.2, 1.06], [s * 0.17, 0.8]]);
    pen.arc(distinct(fur, [look.ink, look.pale], 90), 0.03, s * 0.07, 0.77, 0.035, 0.1, Math.PI - 0.1);
  }
}

// ── At work ─────────

interface Hall {
  pen: Pen;
  look: Look;
  forge: Forge;
  /** Height of the ceiling over the floor */
  roof: number;
  /** Middle of the river, under the floor */
  river: number;
  baker: (k: number, more?: Partial<Wear>) => Wear;
  guest: (k: number, more?: Partial<Wear>) => Wear;
  person: (x: number, y: number, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean, tall?: number) => void;
}
const TALL = 0.76;
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' };
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.5], [-0.1, -0.44]], feet: [[-0.13, 0], [0.13, 0]], face: 1, mood: 'smile' };

/** A table of rock with a cloth of flour on it */
function table({ pen, forge }: Hall, x: number, w: number, h = 0.32) {
  const { look, stone, flour } = forge;
  for (const s of [-1, 1]) pen.poly(deep(look, stone, 0.3), [[x + s * w * 0.4, 0.05], [x + s * w * 0.24, 0.05], [x + s * w * 0.3, -h], [x + s * w * 0.42, -h]]);
  pen.poly(light(look, stone, 0.16), [[x - w / 2, -h - 0.06], [x + w / 2, -h - 0.07], [x + w / 2 - 0.02, -h + 0.03], [x - w / 2 + 0.03, -h + 0.04]]);
  pen.disc(flour, x, -h - 0.055, w * 0.36, 0.018);
}

/** From the ceiling down to y */
function chain(pen: Pen, color: string, x: number, from: number, to: number) {
  const n = Math.max(1, Math.round((to - from) / 0.07));
  for (let i = 0; i < n; i++) {
    const y = mix(from, to, (i + 0.5) / n);
    if (i % 2) pen.line(color, 0.024, [x, y - 0.03], [x, y + 0.03]);
    else pen.stroke(color, 0.016, (c) => c.ellipse(x, y, 0.024, 0.038, 0, 0, TAU));
  }
}

const SCENES: readonly ((hall: Hall, k: number) => void)[] = [
  ({ pen, forge, person, baker, look, river }, k) => { // The pie floats on the shovel
    const [hx, hy] = [-0.12, -0.36];
    const tip: Dot = [0.4, river - 0.12];
    person(-0.3, 0.04, baker(k), { ...STAND, neck: [0.06, -0.76], hands: [[0.24, -0.52], [0.06, -0.6]], feet: [[-0.13, 0], [0.09, 0]], face: 1, mood: 'smile' });
    pen.rod(forge.wood, 0.026, [[-0.34, -0.56], [tip[0] - 0.12, tip[1] - 0.09]]);
    pen.poly(forge.iron, [[tip[0] - 0.18, tip[1] - 0.06], [tip[0] - 0.1, tip[1] - 0.12], [tip[0] + 0.24, tip[1] - 0.02], [tip[0] + 0.2, tip[1] + 0.05], [tip[0] - 0.1, tip[1] + 0.03]]);
    pen.at(tip[0] + 0.05, tip[1] - 0.02, 0.34, (p) => loaf(p, forge, 'pie'), 0.06, false, 0.036);
    steam(pen, withAlpha(look.pale, 0.75), tip[0] + 0.05, tip[1] - 0.2, 0.22);
    pen.at(hx, hy, TALL, (p) => p.ball(baker(k).skin, 0, 0, 0.045), 0, false, 0.017);
    pen.at(-0.26, -0.5, TALL, (p) => p.ball(baker(k).skin, 0, 0, 0.045), 0, false, 0.017);
  },
  ({ pen, forge, person, baker, look }, k) => { // Salamanders turn the pretzels
    pen.poly(forge.lava[1], [[-0.34, 0.07], [0.3, 0.07], [0.24, 0], [-0.28, 0]]);
    pen.poly(forge.lava[3], [[-0.24, 0.05], [0.2, 0.05], [0.16, 0.02], [-0.2, 0.02]]);
    for (const x of [-0.36, 0.32]) {
      pen.rod(forge.iron, 0.026, [[x, 0.08], [x, -0.42]]);
      pen.rod(forge.iron, 0.024, [[x - 0.05, -0.48], [x, -0.42], [x + 0.05, -0.48]]);
    }
    pen.rod(forge.iron, 0.022, [[-0.46, -0.43], [0.42, -0.43]]);
    for (let i = 0; i < 4; i++) pen.at(-0.25 + i * 0.155, -0.24, 0.23, (p) => loaf(p, forge, 'pretzel'), (i % 2 ? 1 : -1) * 0.1, false, 0.05);
    const [a, b] = [forge.paints[k % forge.paints.length], forge.paints[(k + 1) % forge.paints.length]];
    for (const [x, y, m, c, d] of [[-0.42, -0.46, false, a, b], [0.38, -0.46, true, b, a]] as const) pen.at(x, y, 0.38, (p) => salamander(p, light(look, c, 0.1), light(look, d, 0.3)), 0, m, 0.03);
    person(0.56, 0.05, baker(k, { child: true }), { ...STAND, hands: [[-0.2, -0.76], [0.2, -0.8]], arms: [-1, -1], face: -1, mood: 'laugh' }, {}, false, 0.74);
  },
  ({ pen, forge, person, baker, look }, k) => { // The dragon tests the salt
    pen.disc(forge.shade, -0.2, 0.05, 0.42, 0.05);
    pen.at(-0.16, 0.05, 0.98, (p) => dragon(p, near(look, 130, 0.52), near(look, 48, 0.78), near(look, 290, 0.5), forge.flour, near(look, 350, 0.56)), 0, false, 0.014);
    person(0.46, 0.05, baker(k), { ...STAND, neck: [-0.03, -0.78], hands: [[-0.26, -0.6], [-0.2, -0.56]], arms: [-1, -1], face: -1, mood: 'calm' }, {
      held: [(p) => {
        p.box(look.pale, -0.09, -0.13, 0.1, 0.15, 0.02);
        p.box(near(look, 210, 0.5), -0.1, -0.17, 0.12, 0.05, 0.02);
      }, null],
    });
    for (let i = 0; i < 6; i++) pen.disc(look.pale, 0.26 + (i % 3) * 0.028, -0.4 + i * 0.045, 0.011);
  },
  ({ pen, forge, person, baker, guest, look }, k) => { // This customer wears oven gloves everywhere
    const glove = near(look, 4, 0.5);
    const mitt = (p: Pen) => {
      p.blob(glove, [[-0.07, 0.05], [-0.08, -0.07], [0, -0.13], [0.08, -0.07], [0.07, 0.05]]);
      p.ball(glove, 0.09, -0.02, 0.03, 0.045, 0.5);
      p.box(look.pale, -0.075, 0.03, 0.15, 0.045, 0.015);
    };
    const wear = guest(k, { hat: 'none', style: 0, sleeve: 0.95 });
    person(-0.36, 0.05, wear, { ...STAND, hands: [[-0.24, -0.86], [0.24, -0.74]], arms: [-1, -1], mood: 'laugh' }, {
      head: (p) => {
        p.at(0, -0.72, 7.6, (q) => mitt(q), 0, false, p.rim / 7.6);
        for (const s of [-1, 1]) p.at(s * 1.02, 0.1, 5, (q) => mitt(q), s * 1.5, s < 0, p.rim / 5);
      },
    });
    for (const [x, y] of [[-0.24, -0.86], [0.24, -0.74]]) pen.at(-0.36 + x * TALL, 0.05 + y * TALL, TALL * 1.15, (p) => mitt(p), x, x < 0, 0.015);
    for (const s of [-1, 1]) pen.at(-0.36 + s * 0.09, 0.03, 0.86, (p) => mitt(p), Math.PI / 2 + (s < 0 ? Math.PI : 0), s < 0, 0.015);
    person(0.44, 0.0, baker(k + 2), { ...STAND, hands: [[-0.2, -0.5], [0.12, -0.5]], face: -1, mood: 'open' });
    pen.at(0, 0, 1, (p) => table({ pen: p, forge } as Hall, 0.22, 0.58, 0.28));
    for (let i = 0; i < 4; i++) pen.at(0.02 + i * 0.135, -0.33, 0.17, (p) => loaf(p, forge, LOAVES[(k + i) % 6]), 0, false, 0.06);
  },
  ({ pen, forge, person, baker }, k) => { // Good dough rises, and so does the baker
    const wear = baker(k);
    person(-0.02, -0.12, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.21, -0.9], [0.21, -0.94]], feet: [[-0.1, -0.06], [0.06, 0.02]], arms: [-1, -1], face: 0, mood: 'laugh' });
    const hands: readonly Dot[] = [[-0.16, -0.8], [0.16, -0.83]];
    for (const [i, [x, y, s]] of ([[-0.42, -0.8, 0.28], [0.42, -0.84, 0.3], [-0.24, -1.02, 0.28], [0.22, -1.06, 0.28]] as const).entries()) {
      const hand = hands[x < 0 ? 0 : 1];
      pen.curve(forge.cut, 0.012, [hand, [mix(hand[0], x, 0.4), mix(hand[1], y, 0.6)], [x, y - 0.03]]);
      pen.at(x, y, s, (p) => loaf(p, forge, (['round', 'horn', 'pretzel', 'plait'] as const)[(i + k) % 4]), x * 0.4, false, 0.04);
    }
    for (const [x, y] of hands) pen.at(x, y, TALL, (p) => p.ball(wear.skin, 0, 0, 0.044), 0, false, 0.017);
  },
  ({ pen, forge, person, baker, look }, k) => { // One long dough for two
    person(-0.4, 0.0, baker(k), { ...STAND, neck: [0.05, -0.77], hands: [[0.24, -0.7], [0.18, -0.62]], face: 1, mood: 'puff' });
    person(0.42, 0.0, baker(k + 1), { ...STAND, neck: [0.05, -0.77], hands: [[0.24, -0.66], [0.18, -0.58]], face: 1, mood: 'laugh' }, {}, true);
    table({ pen, forge } as Hall, 0.01, 0.62, 0.26);
    pen.limb(forge.flour, [[-0.24, -0.52], [-0.1, -0.44], [0.02, -0.42], [0.14, -0.44], [0.26, -0.48]], [0.05, 0.036, 0.045, 0.036, 0.05]);
    pen.at(0.02, -0.31, 0.3, (p) => salamander(p, forge.paints[(k + 2) % forge.paints.length], light(look, forge.paints[k % forge.paints.length], 0.3), 'sleep'), 0, k % 2 > 0, 0.036);
  },
  ({ pen, forge, person, baker, roof }, k) => { // The bread comes down by chain
    pen.ball(forge.iron, 0.2, -roof + 0.13, 0.075);
    pen.disc(forge.look.ink, 0.2, -roof + 0.13, 0.024);
    chain(pen, light(forge.look, forge.iron, 0.2), 0.28, -roof + 0.13, -0.64);
    chain(pen, light(forge.look, forge.iron, 0.2), 0.12, -roof + 0.13, -0.52);
    for (let i = 0; i < 3; i++) pen.at(0.2 + i * 0.09, -0.42, 0.22, (p) => loaf(p, forge, (['stick', 'round', 'horn'] as const)[(i + k) % 3]), (i - 1) * 0.5 - 0.6, false, 0.05);
    pen.line(forge.iron, 0.016, [0.28, -0.64], [0.12, -0.42]);
    pen.line(forge.iron, 0.016, [0.28, -0.64], [0.46, -0.42]);
    pen.poly(forge.wood, [[0.1, -0.44], [0.48, -0.44], [0.43, -0.2], [0.15, -0.2]]);
    for (const y of [-0.37, -0.29]) pen.line(deep(forge.look, forge.wood, 0.35), 0.016, [0.13, y], [0.45, y]);
    person(-0.14, 0.05, baker(k), { ...STAND, neck: [-0.04, -0.77], hands: [[0.3, -0.84], [0.32, -0.7]], feet: [[-0.13, 0], [0.09, 0]], face: 1, nod: -0.15, mood: 'puff' });
  },
  ({ pen, forge, person, baker, guest, look }, k) => { // The mountain burps sugar
    const rock = deep(look, forge.stone, 0.12);
    pen.poly(rock, [[-0.26, 0.06], [-0.1, -0.4], [0.12, -0.4], [0.28, 0.06]]);
    pen.poly(deep(look, rock, 0.25), [[0.28, 0.06], [0.12, -0.4], [0.05, -0.4], [0.1, 0.06]]);
    pen.ball(forge.lava[1], 0.01, -0.4, 0.11, 0.035);
    pen.disc(forge.lava[3], 0.01, -0.4, 0.06, 0.018);
    for (const s of [-1, 1]) pen.arc(look.pale, 0.02, s * 0.07 - 0.01, -0.22, 0.03, Math.PI, TAU);
    pen.ball(look.ink, -0.01, -0.13, 0.03, 0.026);
    for (const [x, y, r] of [[0, -0.56, 0.1], [-0.14, -0.68, 0.12], [0.14, -0.7, 0.13], [0, -0.8, 0.14], [-0.2, -0.86, 0.09], [0.22, -0.88, 0.08]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.008);
    for (let i = 0; i < 16; i++) {
      const [x, y] = [-0.5 + ((i * 7) % 16) * 0.066, -0.95 + ((i * 5) % 11) * 0.075];
      pen.flat(look.pale, x, y, 0.024, 0.024);
    }
    person(-0.44, 0.05, baker(k), { ...STAND, hands: [[-0.06, -0.92], [0.22, -0.84]], arms: [-1, -1], face: 1, mood: 'laugh' }, {
      held: [null, (p) => {
        p.arc(forge.iron, 0.04, 0.12, -0.02, 0.12, 0, Math.PI);
        p.line(look.pale, 0.03, [0.02, -0.02], [0.22, -0.02]);
      }],
    });
    const cloth = forge.paints[(k + 1) % forge.paints.length];
    const wear = guest(k + 1);
    person(0.46, 0.05, wear, { ...STAND, hands: [[-0.08, -0.64], [0.13, -0.46]], arms: [-1, -1], face: -1, mood: 'smile' });
    pen.rod(forge.wood, 0.02, [[0.4, -0.44], [0.4, -0.96]]);
    pen.form(cloth, (c) => {
      c.moveTo(0.14, -0.88);
      c.quadraticCurveTo(0.18, -1.14, 0.42, -1.14);
      c.quadraticCurveTo(0.66, -1.12, 0.7, -0.86);
      c.quadraticCurveTo(0.6, -0.92, 0.5, -0.87);
      c.quadraticCurveTo(0.42, -0.93, 0.32, -0.88);
      c.quadraticCurveTo(0.24, -0.93, 0.14, -0.88);
    });
    pen.at(0.4, -0.45, TALL, (p) => p.ball(wear.skin, 0, 0, 0.044), 0, false, 0.017);
  },
  ({ pen, forge, person, guest, look, river }, k) => { // Toast on long forks
    for (const [i, x] of [-0.36, 0, 0.36].entries()) {
      const wear = guest(k + i, { child: true });
      person(x, 0.07, wear, { ...CROSSED, hands: [[-0.06, -0.24], [0.11, -0.2]], mood: (['laugh', 'smile', 'open'] as const)[i] }, {}, false, 1.05);
      const end: Dot = [x + 0.24, river - 0.14 - (i % 2) * 0.05];
      pen.rod(forge.iron, 0.018, [[x + 0.02, -0.16], end]);
      pen.at(end[0], end[1] + 0.02, 0.17, (p) => {
        p.box(light(look, forge.crust, 0.55), -0.4, -0.7, 0.8, 0.8, [0.3, 0.3, 0.08, 0.08], 0.08);
        p.stroke(forge.crust, 0.1, (c) => c.roundRect(-0.4, -0.7, 0.8, 0.8, [0.3, 0.3, 0.08, 0.08]));
      }, 0.4, false, 0.06);
      pen.at(x + 0.085, -0.09, TALL, (p) => p.ball(wear.skin, 0, 0, 0.042), 0, false, 0.017);
    }
  },
  ({ pen, forge, person, baker, look }, k) => { // Warm floors are good for a nap, and somebody has to carry
    person(0.3, 0.04, baker(k, { hat: 'band' }), { ...WALK, hands: [[0.16, -1.1], [-0.16, -1.1]], arms: [-1, 1], mood: 'smile' });
    pen.box(forge.wood, -0.02, -0.86, 0.64, 0.045, 0.014);
    for (let i = 0; i < 4; i++) pen.at(0.08 + i * 0.145, -0.86, 0.18, (p) => loaf(p, forge, LOAVES[(k + i) % 6]), 0, false, 0.06);
    pen.at(0.3, -1.0, 0.24, (p) => loaf(p, forge, 'plait'), 0, false, 0.05);
    person(-0.34, 0.06, baker(k + 1), { ...CROSSED, nod: 0.18, mood: 'sleep' }, {}, false, 1.08);
    pen.at(-0.34, -0.13, 0.36, (p) => salamander(p, forge.paints[(k + 1) % forge.paints.length], light(look, forge.paints[(k + 2) % forge.paints.length], 0.3), 'sleep'), 0, false, 0.034);
  },
];

// scheme-mode: semantic — ink and warm foregrounds for rock, warm foregrounds for lava and bread, all foregrounds for clothes
export const lavaOvenBakers: PatternGenerator = {
  name: 'lava-oven-bakers',
  displayName: 'Lava Oven Bakers',
  description:
    'Bakers have opened a shop in the volcano: loaves rise over streams of lava, a pie floats on a shovel, small salamanders turn the pretzels, a dragon tests the salt, a customer wears oven gloves everywhere and the mountain burps sugar.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const caveSize = getParam(options, paramDefs, 'caveSize');
    const lavaFlow = getParam(options, paramDefs, 'lavaFlow');
    const bakers = getParam(options, paramDefs, 'bakers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 70);
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const deal = forkRand(rand);
    const sceneAt = dealer(SCENES, deal, 3);
    const rowAt = forkPlaces(rand);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.52 + 0.94 * caveSize, 1.02 + 0.72 * caveSize];
    const [offX, offY] = [(slideX - 0.5) * across, down * 0.2 + (slideY - 0.5) * 0.3];
    const reach = halfX + 0.3;
    const RIVER = 0.36;
    const roof = down - RIVER - 0.24;

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const paints = colors.map((color) => toned(look, color, 0.55));
    const orange = single ? look.brights[0] : lerpColor(nearestHue(look.brights, 18), nearestHue(look.brights, 45), 0.42);
    const forge: Forge = {
      look,
      lava: [near(look, 6, 0.38), toned(look, single ? look.brights[0] : lerpColor(near(look, 6, 0.5), orange, 0.4), 0.52), toned(look, orange, 0.68), near(look, 48, 0.86)],
      crust: single ? near(look, 30, 0.62) : toned(look, lerpColor(orange, near(look, 28, 0.4), 0.5), 0.55),
      cut: light(look, near(look, 44, 0.8), 0.5),
      flour: pale,
      wood: near(look, 28, 0.44),
      iron: lerpColor(ink, pale, 0.44),
      stone: toned(look, lerpColor(ink, near(look, 18, 0.4), single ? 0.3 : 0.42), 0.36),
      paints,
      shade: withAlpha(ink, 0.45),
    };
    const hues = [near(look, 280, 0.3), near(look, 12, 0.3), near(look, 230, 0.3), near(look, 330, 0.3)];
    const start = Math.floor(hueRoll * hues.length);
    const rockOf = (row: number) => toned(look, lerpColor(ink, hues[wrap(row + start, hues.length)], single ? 0.34 : 0.6), 0.13 + wrap(row, 2) * 0.03);

    const floorOf = (row: number) => offY + row * down;
    const riverOf = (row: number) => {
      const [a, b, c] = rolls(rowAt(row), 3);
      const base = floorOf(row) + RIVER;
      return (x: number) => base + 0.066 * Math.sin(x * (1.7 + c * 0.4) + a * TAU) + 0.024 * Math.sin(x * 3.4 + b * TAU);
    };
    const [first, last] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    const colsOf = (row: number) => {
      const shift = offX + wrap(row, 2) * across * 0.5;
      return { shift, from: Math.floor((-halfX - shift) / across) - 1, to: Math.ceil((halfX - shift) / across) + 1 };
    };
    const streamWidth = 0.13 + lavaFlow * 0.22;
    const falls: { x: number; row: number; w: number }[] = [];

    // Rock, caves and floors
    for (let row = first; row <= last; row++) {
      const ground = floorOf(row);
      const rock = rockOf(row);
      const { shift, from, to } = colsOf(row);
      const top = ground - down + RIVER;
      pen.flat(rock, -reach, top, reach * 2, down + 0.02);
      for (let col = from; col <= to; col++) {
        const [kind, serial, there, width, a, b, c] = rolls(cellAt(row, col), 7);
        const x = shift + col * across;
        // Plates in the rock
        for (const [px, py, s] of [[0.34, a, 0.2], [0.52, b, 0.16], [0.66, c, 0.13]]) {
          const [cx, cy] = [x + px * across, top + 0.3 + py * roof * 0.5];
          pen.poly(lerpColor(rock, pale, 0.05), [[cx - s, cy], [cx - s * 0.3, cy - s * 0.8], [cx + s * 0.8, cy - s * 0.5], [cx + s, cy + s * 0.4], [cx, cy + s * 0.7]], 0);
        }
        // An arch behind each place of work, with a glow from further inside
        const [w, h] = [across * 0.4, roof * 0.94];
        const arch = (grow: number) => (g: Ctx) => {
          g.moveTo(x - w * grow, ground);
          g.bezierCurveTo(x - w * grow * 1.06, ground - h * grow * 0.86, x - w * grow * 0.6, ground - h * grow, x, ground - h * grow * (0.98 + a * 0.06));
          g.bezierCurveTo(x + w * grow * 0.7, ground - h * grow, x + w * grow * 1.02, ground - h * grow * 0.8, x + w * grow, ground);
          g.closePath();
        };
        pen.form(lerpColor(rock, forge.lava[0], 0.3), arch(1.08));
        pen.form(lerpColor(rock, forge.lava[0], 0.62), arch(0.96), 0);
        pen.form(lerpColor(rock, forge.lava[1], 0.6), arch(0.76), 0);
        const k = Math.floor(serial * 12);
        // Something in the arch
        const roofY = ground - h;
        if (kind < 0.36) {
          for (const [i, dx] of [-0.24, 0, 0.24].entries()) {
            const drop = 0.1 + ((i * 5 + k) % 3) * 0.05;
            chain(pen, light(look, forge.iron, 0.1), x + dx, roofY + 0.04 + Math.abs(dx) * 0.2, roofY + 0.1 + drop);
            if ((i + k) % 3 === 0) pen.at(x + dx, roofY + 0.09 + drop, 0.26, (p) => bat(p, lerpColor(ink, near(look, 290, 0.5), 0.6), near(look, 290, 0.44)), 0, false, 0.036);
            else pen.at(x + dx, roofY + 0.26 + drop, 0.2, (p) => loaf(p, forge, (['pretzel', 'horn'] as const)[(i + k) % 2]), 0, false, 0.05);
          }
        } else if (kind < 0.68) {
          const shelf = roofY + roof * 0.3;
          for (let i = 0; i < 4; i++) pen.at(x - 0.21 + i * 0.14, shelf, 0.17, (p) => loaf(p, forge, LOAVES[(k + i) % 6]), 0, false, 0.06);
          pen.poly(forge.stone, [[x - 0.34, shelf], [x + 0.34, shelf], [x + 0.28, shelf + 0.06], [x - 0.3, shelf + 0.055]]);
        } else {
          for (const [i, dx] of [-0.26, -0.12, 0.04, 0.17, 0.29].entries()) pen.poly(lerpColor(rock, forge.lava[0], 0.3), [[x + dx - 0.06, roofY + 0.02 + Math.abs(dx) * 0.24], [x + dx + 0.06, roofY + 0.02 + Math.abs(dx) * 0.24], [x + dx, roofY + 0.2 + ((i * 3 + k) % 4) * 0.05]]);
        }
        if (there < lavaFlow * 0.62) falls.push({ x: x + across * 0.5, row, w: streamWidth * (0.52 + width * 0.24) });
        else {
          // A lamp on a chain where no lava falls
          const lampX = x + across * 0.5;
          chain(pen, light(look, forge.iron, 0.1), lampX, top + 0.1, ground - roof * 0.66);
          pen.disc(withAlpha(forge.lava[3], 0.16), lampX, ground - roof * 0.6, 0.22);
          pen.box(forge.lava[3], lampX - 0.045, ground - roof * 0.66, 0.09, 0.12, 0.02);
          for (const dy of [-0.67, -0.6]) pen.box(forge.iron, lampX - 0.06, ground - roof * dy * -1 + (dy === -0.6 ? 0.035 : -0.02), 0.12, 0.03, 0.01);
        }
      }
      // The floor: broken slabs with a warm edge
      const edge = lerpColor(forge.stone, forge.lava[2], 0.4);
      pen.flat(deep(look, forge.stone, 0.42), -reach, ground, reach * 2, RIVER + 0.05);
      for (let col = from * 2; col <= to * 2 + 1; col++) {
        const [a, b, c] = rolls(cellAt(row, col, 3), 3);
        const x = shift + (col * across) / 2;
        const w = across / 2;
        pen.poly(forge.stone, [[x, ground - 0.015], [x + w, ground - 0.015], [x + w + (a - 0.5) * 0.06, ground + 0.12], [x + (b - 0.5) * 0.06, ground + 0.12]]);
        pen.poly(deep(look, forge.stone, 0.3), [[x + (b - 0.5) * 0.06, ground + 0.12], [x + w + (a - 0.5) * 0.06, ground + 0.12], [x + w * 0.86, ground + 0.2 + c * 0.05], [x + w * 0.2, ground + 0.22 + a * 0.05]]);
        pen.line(edge, 0.018, [x + (b - 0.5) * 0.06 + 0.03, ground + 0.115], [x + w + (a - 0.5) * 0.06 - 0.03, ground + 0.115]);
      }
    }

    // All lava in one go, so that falls and rivers run into each other
    const rivers = (c: Ctx) => {
      for (let row = first - 1; row <= last; row++) {
        const river = riverOf(row);
        const n = Math.ceil(reach * 14);
        for (let i = 0; i <= n; i++) {
          const x = -reach + (i / n) * reach * 2;
          if (i) c.lineTo(x, river(x));
          else c.moveTo(x, river(x));
        }
      }
    };
    const fallTrace = ({ x, row }: { x: number; row: number }) => (c: Ctx) => {
      const [top, base] = [riverOf(row - 1)(x), riverOf(row)(x)];
      for (let i = 0; i <= 12; i++) {
        const y = mix(top, base, i / 12);
        c.lineTo(x + Math.sin((i / 12) * TAU * 0.95 + x * 5) * 0.045, y);
      }
    };
    const layers: readonly [string, number][] = [
      [withAlpha(forge.lava[1], 0.16), 2.1],
      [withAlpha(forge.lava[2], 0.18), 1.5],
      [ink, 1.12],
      [forge.lava[0], 1],
      [forge.lava[1], 0.76],
      [forge.lava[2], 0.48],
      [forge.lava[3], 0.2],
    ];
    for (const [color, part] of layers) {
      pen.stroke(color, streamWidth * part, rivers);
      for (const fall of falls) pen.stroke(color, fall.w * part, fallTrace(fall));
    }
    for (const { x, row, w } of falls) {
      const y = riverOf(row)(x);
      for (const [dx, dy, r] of [[-0.9, -0.12, 0.3], [0.85, -0.1, 0.34], [-0.4, -0.3, 0.22], [0.5, -0.34, 0.2], [0, 0.05, 0.4]]) pen.ball(r > 0.35 ? forge.lava[3] : forge.lava[2], x + dx * w, y + dy * w * 1.4, r * w, r * w * 0.8, 0, 0.007);
    }

    // On the river and along it
    for (let row = first - 1; row <= last; row++) {
      const river = riverOf(row);
      const { shift, from, to } = colsOf(row);
      for (let col = from; col <= to; col++) {
        const [dx, what, a, b, serial] = rolls(cellAt(row, col, 1), 5);
        const x = shift + (col - 0.32 + dx * 0.24) * across;
        const y = river(x);
        const k = Math.floor(serial * 12);
        for (let i = 0; i < 3; i++) {
          const bx = shift + (col + ((a * 7 + i * 0.33) % 1)) * across;
          pen.stroke(forge.lava[1], 0.014, (c) => c.arc(bx, river(bx) + (i - 1) * streamWidth * 0.2, 0.016 + ((i + k) % 3) * 0.01, 0, TAU));
        }
        if (what < 0.3) pen.at(x, y + 0.03, 0.42, (p) => { // Swims with a ring of dough
          p.at(0, 0, 1, (q) => salamander(q, paints[k % paints.length], light(look, paints[(k + 1) % paints.length], 0.3)));
          p.stroke(ink, 0.13, (c) => c.ellipse(0.02, -0.08, 0.26, 0.09, 0, 0, Math.PI));
          p.stroke(forge.crust, 0.09, (c) => c.ellipse(0.02, -0.08, 0.26, 0.09, 0, 0, Math.PI));
        }, 0, b < 0.5, 0.032);
        else if (what < 0.62) for (const [i, d] of [-0.13, 0.13].entries()) {
          pen.disc(withAlpha(ink, 0.35), x + d, y + 0.01, 0.1, 0.03);
          pen.at(x + d, y - 0.05 - i * 0.04, 0.22, (p) => loaf(p, forge, LOAVES[(k + i) % 5]), (i - 0.5) * 0.3, false, 0.05);
        }
        else if (what < 0.82) for (const [d, w] of [[-0.08, 0.13], [0.14, 0.09]]) pen.ball(deep(look, forge.stone, 0.2), x + d, y + d * 0.3, w, w * 0.34);
      }
    }

    // And everybody who works here
    for (let row = first; row <= last; row++) {
      const ground = floorOf(row);
      const { shift, from, to } = colsOf(row);
      const behind = rockOf(row);
      for (let col = from; col <= to; col++) {
        const [flip, serial, there] = rolls(cellAt(row, col, 2), 3);
        const x = shift + col * across;
        const k = Math.floor(serial * 24);
        if (there > bakers + 0.08) {
          pen.at(x + 0.1, ground + 0.06, 0.5, (p) => salamander(p, paints[k % paints.length], light(look, paints[(k + 1) % paints.length], 0.3), k % 2 ? 'sleep' : 'smile'), 0, flip < 0.5, 0.026);
          continue;
        }
        const guest = (n: number, more: Partial<Wear> = {}): Wear => {
          const own = crowdAt(row, col, n);
          const wear = wearOf(look, own, behind, paints);
          const [a, b, c] = rolls(own, 3);
          const top = distinct(wear.skin, [pick(paints, a), ...paints, pale], 85);
          const made: Wear = { ...wear, top, trim: distinct(top, [pick(paints, b), pale, ink], 100), low: distinct(top, [lerpColor(behind, pale, 0.46), pale], 60), shoe: lerpColor(behind, pale, 0.3), hat: pick(['none', 'scarf', 'cap', 'none'], c), moustache: more.child ? false : wear.moustache, ...more };
          return { ...made, hatColor: distinct(made.hair, [pick(paints, b), ...paints], 80) };
        };
        const hall: Hall = {
          pen,
          look,
          forge,
          roof,
          river: riverOf(row)(x) - ground,
          guest,
          baker: (n, more = {}) => ({ ...guest(n), hat: 'baker', apron: pale, legs: 'trousers', ...more, hatColor: more.hat === 'band' ? pick(paints, 0.5) : pale }),
          person: (px, py, wear, pose, extra = {}, mirror = false, tall = 1) => {
            if (py > -0.05) pen.disc(forge.shade, px, py, 0.2 * tall, 0.028);
            pen.at(px, py, TALL * tall, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.0165);
          },
        };
        pen.at(x, ground, 1, () => sceneAt(row, col)(hall, k), 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
