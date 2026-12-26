import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ovenSize', label: 'Oven Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'brickwork', label: 'Brickwork (large to fine bricks)', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'baking', label: 'Baking', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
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
  /** A high wrapped cloth */
  wrapped(pen: Pen, color: string) {
    pen.blob(color, [[-1.08, -0.3], [-1.24, -1], [-0.7, -1.62], [0.2, -1.78], [1.06, -1.3], [1.08, -0.42], [0.1, -0.6]]);
    for (const k of [0, 1, 2]) pen.curve(deep(pen.look, color, 0.35), 0.07, [[-1.05 + k * 0.1, -0.5 - k * 0.34], [-0.1 + k * 0.12, -0.72 - k * 0.34], [1 - k * 0.06, -0.62 - k * 0.32]]);
    pen.blob(light(pen.look, color, 0.2), [[0.36, -1.42], [0.9, -1.86], [1.12, -1.4], [0.8, -1.12]]);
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

/** One unit long, looks to the right */
function hedgehog(pen: Pen, spines: string, face: string) {
  const { look } = pen;
  for (const x of [-0.2, 0.16]) pen.ball(deep(look, face, 0.2), x, -0.02, 0.07, 0.04);
  pen.blob(face, [[0.1, -0.36], [0.3, -0.28], [0.5, -0.12], [0.5, -0.06], [0.3, -0.02], [0, -0.02]]);
  pen.form(spines, (c) => {
    c.moveTo(0.26, -0.03);
    for (let i = 0; i <= 11; i++) {
      const a = -0.55 - (i / 11) * 2.7;
      const [bx, by] = polar(1, a);
      const [tx, ty] = polar(1.24, a - 0.1);
      c.lineTo(-0.08 + bx * 0.38, -0.1 + by * 0.3);
      c.lineTo(-0.08 + tx * 0.38, -0.1 + ty * 0.3);
    }
    c.lineTo(-0.44, -0.03);
    c.closePath();
  });
  for (let i = 0; i < 9; i++) {
    const [x, y] = [-0.34 + (i % 5) * 0.12 + (i > 4 ? 0.06 : 0), i > 4 ? -0.26 : -0.14];
    pen.line(light(look, spines, 0.45), 0.02, [x, y], [x - 0.05, y - 0.06]);
  }
  pen.disc(look.ink, 0.5, -0.1, 0.035);
  pen.disc(distinct(face, [look.ink, look.pale], 90), 0.32, -0.18, 0.026);
  pen.ball(face, 0.16, -0.27, 0.06);
}

// ── Bread ─────────

interface Oven {
  crust: string;
  cut: string;
  flour: string;
  /** From the hottest to the coldest */
  fire: readonly string[];
  bricks: readonly string[];
  mortar: string;
  wood: string;
  steel: string;
  stone: string;
  apron: string;
  cloths: readonly string[];
}

type Loaf = 'round' | 'hedgehog' | 'moon' | 'plait' | 'stick' | 'sun' | 'snail';
const LOAVES: readonly Loaf[] = ['hedgehog', 'moon', 'round', 'plait', 'sun', 'stick', 'snail'];

/** One unit long, lying on y = 0 */
function loaf(pen: Pen, { crust, cut }: Oven, kind: Loaf) {
  const { look } = pen;
  const dark = deep(look, crust, 0.38);
  if (kind === 'hedgehog') hedgehog(pen, dark, crust);
  else if (kind === 'moon') {
    pen.form(crust, (c) => {
      c.moveTo(-0.46, -0.52);
      c.bezierCurveTo(-0.62, 0.2, 0.62, 0.2, 0.46, -0.52);
      c.bezierCurveTo(0.3, -0.14, -0.3, -0.14, -0.46, -0.52);
    });
    for (const k of [-0.28, -0.1, 0.1, 0.28]) pen.line(cut, 0.05, [k, -0.2 + Math.abs(k) * 0.12], [k * 1.15, -0.06 - Math.abs(k) * 0.3]);
  } else if (kind === 'plait') {
    for (let i = 0; i < 5; i++) pen.ball(i % 2 ? light(look, crust, 0.18) : crust, -0.36 + i * 0.18, -0.17, 0.17, 0.12, i % 2 ? 0.7 : -0.7);
  } else if (kind === 'sun') {
    for (let i = 0; i < 9; i++) pen.ball(crust, ...polar(0.24, (i / 9) * TAU, 0, -0.32), 0.12);
    pen.ball(light(look, crust, 0.2), 0, -0.32, 0.18);
    for (const k of [-0.07, 0.07]) pen.disc(dark, k, -0.35, 0.02, 0.026);
    pen.arc(dark, 0.02, 0, -0.31, 0.07, 0.4, Math.PI - 0.4);
  } else if (kind === 'stick') {
    pen.limb(crust, [[-0.48, -0.1], [0, -0.13], [0.48, -0.1]], [0.05, 0.11, 0.05]);
    for (const k of [-0.27, -0.09, 0.09, 0.27]) pen.line(cut, 0.045, [k - 0.05, -0.07], [k + 0.05, -0.19]);
  } else if (kind === 'snail') {
    pen.ball(crust, 0, -0.25, 0.3, 0.25);
    pen.stroke(dark, 0.04, (c) => {
      for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.03 + i * 0.0085, i * 0.52, 0, -0.25));
    });
  } else {
    pen.form(crust, (c) => {
      c.moveTo(-0.4, 0);
      c.bezierCurveTo(-0.52, -0.52, 0.52, -0.52, 0.4, 0);
      c.closePath();
    });
    pen.line(cut, 0.05, [-0.16, -0.3], [0.16, -0.14]);
    pen.line(cut, 0.05, [0.16, -0.3], [-0.16, -0.14]);
  }
}

function steam(pen: Pen, color: string, x: number, y: number, h: number) {
  for (const k of [-1, 0, 1]) pen.curve(color, 0.018, [[x + k * 0.07, y], [x + k * 0.07 + 0.03, y - h * 0.33], [x + k * 0.07 - 0.03, y - h * 0.66], [x + k * 0.07 + 0.02, y - h * (k ? 0.85 : 1.1)]]);
}

/** A round basket with a rim, `w` wide, with loaves in it */
function basket(pen: Pen, oven: Oven, w: number, kinds: readonly Loaf[]) {
  const { wood } = oven;
  kinds.forEach((kind, i) => pen.at(mix(-w * 0.3, w * 0.3, kinds.length > 1 ? i / (kinds.length - 1) : 0.5), -w * 0.42, w * 0.52, (p) => loaf(p, oven, kind), (i - 1) * 0.2, false, 0.05));
  const trace = (c: Ctx) => {
    c.moveTo(-w * 0.5, -w * 0.46);
    c.lineTo(w * 0.5, -w * 0.46);
    c.quadraticCurveTo(w * 0.44, 0, w * 0.34, 0);
    c.lineTo(-w * 0.34, 0);
    c.quadraticCurveTo(-w * 0.44, 0, -w * 0.5, -w * 0.46);
  };
  pen.form(wood, trace);
  pen.clip(trace, () => {
    const s = w * 0.12;
    for (let j = 0; j < 5; j++) for (let i = -5; i <= 5; i++) if ((i + j) % 2 === 0) pen.flat(deep(pen.look, wood, 0.3), i * s - s / 2, -w * 0.46 + j * s, s, s * 0.5, s * 0.2);
  });
  pen.box(light(pen.look, wood, 0.25), -w * 0.54, -w * 0.52, w * 1.08, w * 0.09, w * 0.045);
}

// ── Ovens, about one unit wide, standing on y = 0 ─────────

interface Form {
  /** Outline of the brickwork */
  body: (c: Ctx) => void;
  /** Middle of the sill, half width and height of each mouth */
  mouths: readonly (readonly [number, number, number, number])[];
  /** Radius that holds everything, for the rings of bricks */
  reach: number;
  chimney: readonly [x: number, y: number, w: number];
  top?: (pen: Pen, oven: Oven, k: number) => void;
}

const FORMS: readonly Form[] = [
  { // A beehive
    body: (c) => {
      c.moveTo(-0.56, 0);
      c.bezierCurveTo(-0.62, -1.24, 0.62, -1.24, 0.56, 0);
      c.closePath();
    },
    mouths: [[0, -0.26, 0.24, 0.32]],
    reach: 0.86,
    chimney: [0, -0.86, 0.2],
  },
  { // Two mouths, one roof
    body: (c) => {
      c.moveTo(-0.68, 0);
      c.bezierCurveTo(-0.74, -1.0, -0.2, -0.98, 0, -0.78);
      c.bezierCurveTo(0.2, -0.98, 0.74, -1.0, 0.68, 0);
      c.closePath();
    },
    mouths: [[-0.34, -0.26, 0.19, 0.27], [0.34, -0.26, 0.19, 0.27]],
    reach: 0.72,
    chimney: [0, -0.74, 0.2],
  },
  { // An onion with a collar
    body: (c) => {
      c.moveTo(-0.44, 0);
      c.bezierCurveTo(-0.8, -0.5, -0.4, -0.86, -0.12, -0.98);
      c.quadraticCurveTo(-0.04, -1.04, 0, -1.2);
      c.quadraticCurveTo(0.04, -1.04, 0.12, -0.98);
      c.bezierCurveTo(0.4, -0.86, 0.8, -0.5, 0.44, 0);
      c.closePath();
    },
    mouths: [[0, -0.24, 0.22, 0.34]],
    reach: 1,
    chimney: [0.32, -0.6, 0.15],
    top: (pen, { steel }) => pen.ball(steel, 0, -1.2, 0.05),
  },
  { // A tower with two floors
    body: (c) => {
      c.moveTo(-0.56, 0);
      c.lineTo(-0.52, -0.84);
      c.bezierCurveTo(-0.48, -1.24, 0.48, -1.24, 0.52, -0.84);
      c.lineTo(0.56, 0);
      c.closePath();
    },
    mouths: [[0, -0.2, 0.23, 0.29], [-0.25, -0.72, 0.13, 0.19], [0.25, -0.72, 0.13, 0.19]],
    reach: 0.98,
    chimney: [0, -1.1, 0.18],
  },
  { // Low and wide, with a warm place on top
    body: (c) => {
      c.moveTo(-0.66, 0);
      c.lineTo(-0.64, -0.56);
      c.quadraticCurveTo(-0.62, -0.8, -0.4, -0.8);
      c.lineTo(0.4, -0.8);
      c.quadraticCurveTo(0.62, -0.8, 0.64, -0.56);
      c.lineTo(0.66, 0);
      c.closePath();
    },
    mouths: [[0, -0.24, 0.3, 0.32]],
    reach: 0.92,
    chimney: [0.46, -0.74, 0.16],
    top: (pen, _, k) => {
      const { look } = pen;
      const [fur, mark] = ([[near(look, 24, 0.6), near(look, 14, 0.4)], [lerpColor(look.ink, look.pale, 0.62), lerpColor(look.ink, look.pale, 0.3)], [look.pale, near(look, 28, 0.55)]] as const)[k % 3];
      pen.at(-0.12, -0.8, 0.52, (cat) => sleepingCat(cat, fur, mark), 0, k % 2 > 0, 0.04);
    },
  },
  { // A bottle
    body: (c) => {
      c.moveTo(-0.58, 0);
      c.bezierCurveTo(-0.6, -0.6, -0.34, -0.72, -0.2, -0.9);
      c.quadraticCurveTo(-0.13, -1, -0.13, -1.2);
      c.lineTo(0.13, -1.2);
      c.quadraticCurveTo(0.13, -1, 0.2, -0.9);
      c.bezierCurveTo(0.34, -0.72, 0.6, -0.6, 0.58, 0);
      c.closePath();
    },
    mouths: [[0, -0.24, 0.23, 0.32]],
    reach: 1.02,
    chimney: [0, -1.18, 0.2],
  },
  { // A giant who yawns
    body: (c) => {
      c.moveTo(-0.6, 0);
      c.bezierCurveTo(-0.68, -0.5, -0.62, -0.84, -0.46, -0.92);
      c.lineTo(-0.44, -1.12);
      c.lineTo(-0.24, -1.0);
      c.quadraticCurveTo(0, -1.06, 0.24, -1.0);
      c.lineTo(0.44, -1.12);
      c.lineTo(0.46, -0.92);
      c.bezierCurveTo(0.62, -0.84, 0.68, -0.5, 0.6, 0);
      c.closePath();
    },
    mouths: [[0, -0.2, 0.28, 0.34]],
    reach: 1.05,
    chimney: [0, -1.0, 0.16],
    top: (pen, { stone }) => {
      const { look } = pen;
      for (const s of [-1, 1]) {
        pen.form(stone, (c) => {
          c.moveTo(s * 0.12, -0.72);
          c.quadraticCurveTo(s * 0.24, -0.88, s * 0.38, -0.72);
          c.quadraticCurveTo(s * 0.24, -0.66, s * 0.12, -0.72);
        });
        pen.arc(look.ink, 0.022, s * 0.25, -0.8, 0.1, 0.35, Math.PI - 0.35);
      }
      pen.ball(stone, 0, -0.63, 0.06, 0.04);
    },
  },
];

/** Rings of bricks around the mouths, brighter where the fire shines on them */
function brickRings(pen: Pen, oven: Oven, { mouths, reach }: Form, course: number, k: number) {
  const { ctx } = pen;
  const tones = oven.bricks.length;
  const [gap, length] = [Math.max(course * 0.13, 0.9 / pen.pixel), course * 2.1];
  for (const [index, [mx, my, mw]] of mouths.entries()) {
    const others = mouths.filter((_, i) => i !== index);
    const paths = oven.bricks.map(() => [] as (() => void)[]);
    const cy = my - 0.04;
    for (let ring = 0; mw + 0.03 + ring * course < reach; ring++) {
      const [r0, r1] = [mw + 0.03 + ring * course, Math.max(mw + 0.03 + ring * course, mw + 0.03 + (ring + 1) * course - gap)];
      const count = Math.max(8, Math.round((TAU * r0) / length));
      for (let i = 0; i < count; i++) {
        const a0 = ((i + (ring % 2) * 0.5) / count) * TAU;
        const a1 = a0 + TAU / count - gap / r0;
        const middle = polar((r0 + r1) / 2, (a0 + a1) / 2, mx, cy);
        // Each mouth has the bricks that are closest to it
        if (middle[1] > 0.05 || others.some(([ox, oy, ow]) => Math.hypot(middle[0] - ox, middle[1] - oy) - ow < Math.hypot(middle[0] - mx, middle[1] - cy) - mw)) continue;
        const heat = (ring + ((i * 7 + ring * 5 + k * 3) % 6) / 5 - 0.4) * course * 6;
        paths[Math.max(0, Math.min(tones - 1, Math.floor(heat)))].push(() => {
          ctx.moveTo(...polar(r0, a0, mx, cy));
          ctx.arc(mx, cy, r0, a0, a1);
          ctx.arc(mx, cy, r1, a1, a0, true);
          ctx.closePath();
        });
      }
    }
    paths.forEach((list, tone) => {
      ctx.fillStyle = oven.bricks[tone];
      ctx.beginPath();
      for (const add of list) add();
      ctx.fill();
    });
  }
}

const arch = (x: number, y: number, w: number, h: number) => (c: Ctx) => {
  c.moveTo(x - w, y);
  c.lineTo(x - w, y - h + w);
  c.arc(x, y - h + w, w, Math.PI, 0);
  c.lineTo(x + w, y);
  c.closePath();
};

function drawOven(pen: Pen, oven: Oven, form: Form, course: number, k: number, baking: number, ceiling: number) {
  const { look } = pen;
  const { fire, stone, mortar, bricks } = oven;
  const [cx, cy, cw] = form.chimney;
  pen.box(bricks[bricks.length - 1], cx - cw / 2, ceiling, cw, cy - ceiling + 0.1);
  for (let y = cy, i = 0; y > ceiling; y -= course, i++) pen.line(mortar, 0.012, [cx - cw / 2, y], [cx + cw / 2, y]);
  pen.box(stone, cx - cw * 0.66, ceiling + 0.1, cw * 1.32, 0.06, 0.015);
  pen.form(mortar, form.body);
  pen.clip(form.body, () => brickRings(pen, oven, form, course, k));
  form.top?.(pen, oven, k);
  form.mouths.forEach(([x, y, w, h], m) => {
    const trace = arch(x, y, w, h);
    pen.form(deep(look, fire[3], 0.62), trace, 0.05, fire[1]);
    pen.clip(trace, () => {
      pen.disc(deep(look, fire[3], 0.25), x, y, w * 1.05, h * 0.86);
      for (const [size, tone] of [[1, 2], [0.7, 1], [0.4, 0]] as const) pen.form(fire[tone], (c) => {
        c.moveTo(x - w * size, y + 0.02);
        for (let i = 0; i < 5; i++) {
          const [a, b] = [x - w * size + (i * w * size * 2) / 5, x - w * size + ((i + 1) * w * size * 2) / 5];
          const tall = h * size * (0.56 + 0.3 * Math.sin(i * 2.3 + k + m * 2) + (i === 2 ? 0.2 : 0));
          c.quadraticCurveTo(a, y - tall * 0.5, (a + b) / 2 + 0.01, y - tall);
          c.quadraticCurveTo(b, y - tall * 0.5, b, y + 0.02);
        }
        c.closePath();
      }, 0);
      const count = baking > 0.45 ? 2 : 1;
      for (let i = 0; i < count; i++) pen.at(x + (count > 1 ? (i - 0.5) * w * 0.92 : 0), y, w * 0.94, (p) => loaf(p, oven, LOAVES[(k + i * 2 + m * 3) % LOAVES.length]), 0, false, 0.06);
    });
    // Firewood below the sill
    const low = Math.asin(Math.min(1, (0.035 - y) / (w + 0.015)));
    const store = (c: Ctx) => {
      c.arc(x, y - 0.04, w + 0.015, 0.1, low);
      c.arc(x, y - 0.04, w + 0.015, Math.PI - low, Math.PI - 0.1);
    };
    const logs = [oven.wood, light(look, oven.wood, 0.22), deep(look, oven.wood, 0.2)];
    pen.clip(store, () => {
      const r = 0.062;
      for (let j = 0; j < 5; j++) for (let i = -4; i <= 4; i++) {
        const [lx, ly] = [x + (i + (j % 2) / 2) * r * 2, y + 0.09 + j * r * 1.75];
        if (ly > 0.05 || (j === 0 && (i + k) % 3 === 0)) continue;
        pen.ball(logs[wrap(i * 2 + j + k, 3)], lx, ly, r * 0.94, undefined, 0, 0.012);
        for (const ring of [0.3, 0.62]) pen.arc(deep(look, oven.wood, 0.45), 0.008, lx, ly, r * ring, 0, TAU);
      }
    });
    pen.box(stone, x - w - 0.07, y - 0.012, w * 2 + 0.14, 0.055, 0.015);
  });
}

// ── The bakers ─────────

interface Shop {
  pen: Pen;
  look: Look;
  oven: Oven;
  baking: number;
  /** Steam and flour in the air */
  mist: string;
  baker: (k: number, more?: Partial<Wear>) => Wear;
  person: (x: number, y: number, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean, size?: number) => void;
}
const TALL = 0.66;

/** A long shovel in the plane of a person, with something on its blade */
const shovel = (oven: Oven, from: Dot, to: Dot, load?: (pen: Pen) => void) => (pen: Pen) => {
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  pen.at(from[0], from[1], 1, (p) => {
    p.rod(oven.wood, 0.024, [[0, 0], [long - 0.2, 0]]);
    p.form(light(p.look, oven.wood, 0.3), (c) => {
      c.moveTo(long - 0.26, -0.012);
      c.quadraticCurveTo(long - 0.2, -0.02, long - 0.14, -0.026);
      c.lineTo(long + 0.16, -0.02);
      c.lineTo(long + 0.16, 0.012);
      c.lineTo(long - 0.14, 0.02);
      c.closePath();
    });
    if (load) p.at(long, -0.02, 1, load);
  }, turn);
};

/** In front of an oven; the mouth is at x = 0 and the ground at y = 0. Wide ovens get more room. */
const AT_OVEN: readonly ((shop: Shop, k: number) => void)[] = [
  ({ person, baker, oven }, k) => { // Pushes a hedgehog in
    const wear = baker(k);
    person(-0.62, 0.05, wear, { hip: [-0.02, -0.46], neck: [0.06, -0.77], hands: [[0.3, -0.56], [0.06, -0.5]], feet: [[-0.16, 0], [0.12, 0]], face: 1, mood: 'calm' }, {
      across: shovel(oven, [-0.44, -0.44], [0.86, -0.6], (p) => p.at(0, 0, 0.3, (q) => loaf(q, oven, LOAVES[k % 7]), 0, false, 0.05)),
    });
  },
  ({ person, baker, oven, pen, mist }, k) => { // Takes a moon out, very hot
    const wear = baker(k);
    person(0.66, 0.05, wear, { hip: [-0.04, -0.46], neck: [-0.1, -0.77], hands: [[0.24, -0.6], [0.0, -0.5]], feet: [[-0.12, 0], [0.16, 0]], face: 1, mood: 'laugh' }, {
      across: shovel(oven, [-0.4, -0.4], [0.72, -0.68], (p) => p.at(0, 0, 0.34, (q) => loaf(q, oven, LOAVES[(k + 1) % 7]), 0, false, 0.05)),
    }, true);
    steam(pen, mist, 0.18, -0.6, 0.2);
  },
  ({ person, baker, oven }, k) => { // Two carry the longest loaf
    person(-0.5, 0.06, baker(k), { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.12, -0.6], [0.04, -0.58]], feet: [[-0.12, 0], [0.1, 0]], face: 1, mood: 'smile' });
    person(0.5, 0.06, baker(k + 3), { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.12, -0.6], [0.04, -0.58]], feet: [[-0.12, 0], [0.1, 0]], face: 1, mood: 'open' }, {}, true);
  },
  ({ person, baker, oven, pen }, k) => { // A child on a box looks in
    pen.box(oven.wood, -0.62, -0.1, 0.26, 0.16, 0.01);
    pen.line(deep(pen.look, oven.wood, 0.4), 0.012, [-0.61, -0.02], [-0.37, -0.02]);
    person(-0.48, -0.1, baker(k, { child: true }), { hip: [-0.06, -0.44], neck: [0.06, -0.7], hands: [[0.24, -0.52], [0.2, -0.46]], feet: [[-0.1, 0], [0.06, 0]], face: 1, mood: 'open' }, {}, false, 0.72);
    person(0.62, 0.05, baker(k + 4), { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.42], [0.18, -0.88]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' }, {
      held: [null, (p) => {
        p.rod(oven.wood, 0.02, [[0.0, 0.7], [0, -0.3]]);
        p.box(light(p.look, oven.wood, 0.3), -0.09, -0.5, 0.18, 0.24, 0.05);
      }],
    });
  },
  ({ person, baker, oven }, k) => { // Three at once on a shovel for giants
    person(-0.68, 0.05, baker(k), { hip: [-0.04, -0.46], neck: [-0.1, -0.76], hands: [[0.24, -0.58], [0.02, -0.52]], feet: [[-0.18, 0], [0.14, 0]], face: 1, mood: 'puff' }, {
      across: shovel(oven, [-0.36, -0.44], [0.9, -0.62], (p) => {
        for (const [i, x] of [-0.12, 0.1].entries()) p.at(x, 0, 0.22, (q) => loaf(q, oven, LOAVES[(k + i * 3) % 7]), 0, false, 0.06);
        p.at(-0.01, -0.09, 0.2, (q) => loaf(q, oven, 'round'), 0, false, 0.06);
      }),
    });
  },
];

/** Between two ovens, about 0.6 wide */
const BETWEEN: readonly ((shop: Shop, k: number) => void)[] = [
  ({ pen, look, oven, person, baker, mist }, k) => { // Kneads until the flour flies
    person(0, 0, baker(k), { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.12, -0.44], [0.12, -0.44]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' });
    for (const [x, y, r] of [[-0.24, -0.46, 0.05], [0.25, -0.52, 0.06], [0.33, -0.4, 0.035], [-0.33, -0.38, 0.04]]) pen.disc(mist, x, y, r);
    pen.blob(oven.flour, [[-0.17, -0.26], [-0.14, -0.33], [0, -0.35], [0.14, -0.33], [0.17, -0.26]]);
    for (const x of [-0.27, 0.25]) pen.box(deep(look, oven.wood, 0.2), x - 0.02, -0.24, 0.045, 0.28);
    pen.box(oven.wood, -0.35, -0.27, 0.7, 0.055, 0.012);
    pen.box(light(look, oven.wood, 0.3), 0.16, -0.31, 0.15, 0.042, 0.02);
  },
  ({ pen, look, oven, person, baker, mist }, k) => { // Sleeps standing
    const wear = baker(k, { hat: 'baker' });
    person(0, 0.04, wear, { hip: [0, -0.46], neck: [0.05, -0.76], hands: [[0.2, -0.68], [0.2, -0.6]], feet: [[-0.06, 0], [0.06, 0]], face: 1, nod: 0.42, mood: 'sleep' }, {
      across: (p) => {
        p.rod(oven.wood, 0.028, [[0.2, 0], [0.2, -0.86]]);
        p.box(light(look, oven.wood, 0.3), 0.11, -1.14, 0.18, 0.32, 0.05);
      },
    });
    for (const [x, y, r] of [[0.2, -0.66, 0.025], [0.27, -0.75, 0.038], [0.35, -0.87, 0.055]]) pen.ball(mist, x, y, r, undefined, 0, 0.008);
  },
  ({ pen, look, oven, mist }, k) => { // Flour ghosts on their shelf
    pen.box(oven.wood, -0.34, -0.62, 0.68, 0.045, 0.01);
    for (const x of [-0.25, 0.25]) pen.poly(deep(look, oven.wood, 0.3), [[x - 0.02, -0.57], [x + 0.02, -0.57], [x, -0.48]]);
    for (const [i, [x, h]] of ([[-0.21, 0.2], [0.0, 0.27], [0.21, 0.17]] as const).entries()) pen.at(x, -0.62, h, (p) => {
      p.form(oven.flour, (c) => {
        c.moveTo(-0.36, 0.16);
        c.bezierCurveTo(-0.5, -0.5, -0.36, -1, 0, -1);
        c.bezierCurveTo(0.36, -1, 0.5, -0.5, 0.36, 0.16);
        c.quadraticCurveTo(0.24, 0.32, 0.12, 0.12);
        c.quadraticCurveTo(0, 0.36, -0.12, 0.12);
        c.quadraticCurveTo(-0.24, 0.32, -0.36, 0.16);
      });
      const line = distinct(oven.flour, [look.ink, look.pale], 90);
      for (const s of [-1, 1]) p.disc(line, s * 0.13, -0.62, 0.05, 0.08);
      if ((k + i) % 2) p.disc(line, 0, -0.42, 0.06, 0.08);
      else p.arc(line, 0.04, 0, -0.48, 0.11, 0.3, Math.PI - 0.3);
      for (const s of [-1, 1]) p.disc(near(look, 8, 0.7), s * 0.25, -0.48, 0.07, 0.045);
    }, 0, false, 0.05);
    for (const [x, r, tone] of [[-0.17, 0.15, 0], [0.16, 0.17, 1]] as const) {
      pen.form(tone ? light(look, oven.wood, 0.55) : light(look, oven.wood, 0.42), (c) => {
        c.moveTo(x - r, 0.04);
        c.quadraticCurveTo(x - r * 1.2, -0.2, x - r * 0.55, -0.3);
        c.quadraticCurveTo(x - r * 0.9, -0.37, x - r * 0.6, -0.4);
        c.quadraticCurveTo(x, -0.36, x + r * 0.6, -0.4);
        c.quadraticCurveTo(x + r * 0.9, -0.37, x + r * 0.55, -0.3);
        c.quadraticCurveTo(x + r * 1.2, -0.2, x + r, 0.04);
        c.closePath();
      });
      pen.line(oven.cloths[tone], 0.02, [x - r * 0.52, -0.3], [x + r * 0.52, -0.3]);
      for (let i = 0; i < 3; i++) pen.disc(oven.cloths[tone], x + (i - 1) * 0.055, -0.13, 0.017, 0.045, (i - 1) * 0.5);
    }
    for (const x of [-0.02, 0.3]) pen.disc(mist, x, 0.05, 0.08, 0.02);
  },
  ({ pen, look, oven }, k) => { // Birds wait in a line
    const colors = [...oven.cloths, look.pale];
    for (let i = 0; i < 4; i++) {
      const color = colors[(k + i) % colors.length];
      pen.at(-0.3 + i * 0.2, 0.05, 0.19 + ((i + k) % 3) * 0.035, (p) => {
        smallBird(p, color, light(look, color, 0.6), near(look, 42, 0.68));
        if ((i + k) % 2) {
          p.arc(deep(look, oven.wood, 0.3), 0.05, 0.62, -0.42, 0.14, Math.PI, TAU);
          p.box(oven.wood, 0.46, -0.44, 0.32, 0.22, 0.05);
        }
        if (i === 1) p.poly(near(look, 4, 0.5), [[0.02, -0.62], [0.4, -0.7], [0.36, -0.56], [0.1, -0.48], [-0.08, -0.36]]);
      }, 0, false, 0.05);
    }
    pen.at(0, -0.62, 1, (p) => { // A window with the moon, still
      p.form(deep(look, near(look, 215, 0.2), 0.2), (c) => c.roundRect(-0.2, -0.24, 0.4, 0.4, [0.2, 0.2, 0.01, 0.01]), 0.03, oven.wood);
      p.disc(near(look, 48, 0.86), 0.05, -0.06, 0.085);
      p.disc(deep(look, near(look, 215, 0.2), 0.2), 0.085, -0.085, 0.075);
      for (const [x, y] of [[-0.11, -0.1], [-0.05, 0.07], [0.12, 0.09]]) p.disc(look.pale, x, y, 0.011);
      p.line(oven.wood, 0.02, [0, -0.24], [0, 0.16]);
      p.line(oven.wood, 0.02, [-0.2, 0], [0.2, 0]);
      p.box(oven.stone, -0.24, 0.15, 0.48, 0.04, 0.01);
    });
  },
  ({ pen, look, oven }, k) => { // A mountain of baskets
    pen.at(-0.17, 0.05, 1, (p) => basket(p, oven, 0.36, [LOAVES[k % 7], LOAVES[(k + 2) % 7]]));
    pen.at(0.19, 0.05, 1, (p) => basket(p, oven, 0.34, ['stick', 'round']));
    pen.at(0.02, -0.14, 1, (p) => basket(p, oven, 0.36, [LOAVES[(k + 1) % 7], LOAVES[(k + 4) % 7], 'round']));
    pen.at(0.3, 0.07, 0.1, (p) => { // A mouse with a crumb
      const fur = lerpColor(look.ink, look.pale, 0.55);
      p.limb(near(look, 350, 0.6), [[-0.5, -0.1], [-0.9, -0.2], [-1.2, 0]], [0.05, 0.04, 0.02]);
      p.blob(fur, [[-0.6, -0.1], [-0.4, -0.6], [0.2, -0.7], [0.7, -0.3], [0.5, 0], [-0.4, 0]]);
      p.ball(fur, 0.05, -0.75, 0.24);
      p.disc(look.ink, 0.4, -0.42, 0.07);
      p.disc(near(look, 350, 0.55), 0.74, -0.27, 0.07);
    }, 0, false, 0.1);
  },
  ({ pen, look, oven, person, baker }, k) => { // The dough has grown over night
    person(-0.2, 0.02, baker(k), { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.26, -0.66], [0.2, -0.58]], feet: [[-0.12, 0], [0.06, 0]], face: 1, mood: 'open' });
    pen.blob(oven.flour, [[-0.08, -0.16], [-0.04, -0.42], [0.06, -0.52], [0.18, -0.58], [0.3, -0.5], [0.4, -0.34], [0.46, -0.1], [0.4, 0.05], [0.32, -0.1], [0.1, -0.16]]);
    pen.arc(deep(look, oven.flour, 0.25), 0.012, 0.12, -0.38, 0.07, Math.PI, TAU);
    pen.arc(deep(look, oven.flour, 0.25), 0.012, 0.28, -0.32, 0.05, Math.PI, TAU);
    pen.form(oven.steel, (c) => {
      c.moveTo(-0.06, -0.2);
      c.lineTo(0.38, -0.2);
      c.quadraticCurveTo(0.34, 0.05, 0.24, 0.05);
      c.lineTo(0.08, 0.05);
      c.quadraticCurveTo(-0.02, 0.05, -0.06, -0.2);
    });
    pen.blob(oven.flour, [[0.24, -0.24], [0.4, -0.22], [0.42, -0.02], [0.36, 0.05], [0.31, -0.06], [0.26, -0.1]]);
  },
  ({ pen, oven, person, baker }, k) => { // Carries a tray on the head
    person(0.02, 0.05, baker(k, { hat: 'wrapped' }), { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.17, -1.1], [0.17, -1.1]], feet: [[-0.12, 0], [0.1, 0]], arms: [1, -1], face: 0, mood: 'smile' });
    pen.at(0.02, -0.68, 1, (p) => {
      p.box(oven.wood, -0.33, -0.035, 0.66, 0.045, 0.014);
      for (let i = 0; i < 4; i++) p.at(-0.225 + i * 0.15, -0.03, 0.17, (q) => loaf(q, oven, LOAVES[(k + i) % 7]), 0, false, 0.07);
    });
  },
  ({ pen, look, oven, person, baker }, k) => { // Grandmother tastes, the clock says four
    pen.at(0.2, -0.7, 0.15, (p) => {
      p.ball(oven.wood, 0, 0, 1.2);
      p.disc(look.pale, 0, 0, 0.98);
      for (let i = 0; i < 12; i++) p.line(look.ink, 0.07, polar(0.78, (i / 12) * TAU), polar(0.9, (i / 12) * TAU));
      p.line(look.ink, 0.14, [0, 0], [0, -0.7]);
      p.line(look.ink, 0.17, [0, 0], polar(0.48, Math.PI / 6));
    }, 0, false, 0.08);
    const wear = baker(k, { hat: 'scarf', style: 2, legs: 'skirt', hem: 0.7, build: 1.25, specs: oven.cloths[0] });
    person(-0.12, 0.03, { ...wear, hair: distinct(wear.skin, [lerpColor(look.ink, look.pale, 0.74), look.ink], 60) }, { hip: [0, -0.44], neck: [0.02, -0.74], hands: [[0.16, -0.68], [0.24, -0.5]], feet: [[-0.06, 0], [0.07, 0]], face: 1, mood: 'shut' }, {
      held: [(p) => p.at(0.02, 0.0, 0.16, (q) => loaf(q, oven, 'sun'), 0, false, 0.07), null],
    });
    pen.at(0.18, 0.06, 1, (p) => basket(p, oven, 0.28, ['moon', 'stick']));
  },
];

/** What hangs from the beams: a string of rings, pans, onions or herbs */
const HANGINGS = 4;
function hangings(pen: Pen, oven: Oven, kind: number, k: number) {
  const { look } = pen;
  const { steel, cloths, crust } = oven;
  if (kind === 0) {
    pen.curve(deep(look, steel, 0.3), 0.012, [[-0.3, 0], [0, 0.1], [0.3, 0]]);
    for (let i = 0; i < 6; i++) {
      const [x, y] = [-0.24 + i * 0.096, 0.13 - Math.abs(i - 2.5) * 0.026];
      pen.arc(deep(look, crust, 0.6), 0.046, x, y, 0.042, 0, TAU);
      pen.arc(i % 2 ? light(look, crust, 0.2) : crust, 0.03, x, y, 0.042, 0, TAU);
    }
    return;
  }
  for (const [i, x] of [-0.2, 0, 0.2].entries()) {
    const long = 0.05 + ((i * 5 + k) % 3) * 0.035;
    pen.line(deep(look, steel, 0.3), 0.012, [x, 0], [x, long]);
    if (kind === 1) {
      pen.box(steel, x - 0.012, long, 0.024, 0.09, 0.01);
      pen.ball(i === 1 ? cloths[k % cloths.length] : steel, x, long + 0.14, 0.066);
      pen.disc(deep(look, i === 1 ? cloths[k % cloths.length] : steel, 0.22), x, long + 0.14, 0.048);
    } else if (kind === 2) for (let j = 0; j < 4; j++) pen.ball(lerpColor(near(look, 30, 0.6), look.pale, j * 0.12), x + (j % 2 ? 0.026 : -0.026), long + 0.03 + j * 0.045, 0.034);
    else for (let j = -2; j <= 2; j++) pen.limb(near(look, 130, 0.42 + (j % 2) * 0.06), [[x, long], [x + j * 0.028, long + 0.08], [x + j * 0.036, long + 0.17]], [0.008, 0.018, 0.004], 0.008);
  }
}

/** Loaves and jars on a board */
function breadShelf(pen: Pen, oven: Oven, k: number) {
  const { look } = pen;
  for (let i = 0; i < 4; i++) {
    const x = -0.225 + i * 0.15;
    if ((i + k) % 3 === 0) {
      const color = oven.cloths[(k + i) % oven.cloths.length];
      pen.box(color, x - 0.045, -0.13, 0.09, 0.13, 0.02);
      pen.box(light(look, oven.wood, 0.3), x - 0.05, -0.155, 0.1, 0.03, 0.01);
      pen.flat(oven.flour, x - 0.03, -0.09, 0.06, 0.045, 0.008);
    } else pen.at(x, 0, 0.16, (p) => loaf(p, oven, LOAVES[(k + i) % LOAVES.length]), 0, false, 0.07);
  }
  pen.box(oven.wood, -0.33, 0, 0.66, 0.04, 0.01);
  for (const x of [-0.24, 0.24]) pen.poly(deep(look, oven.wood, 0.3), [[x - 0.02, 0.04], [x + 0.02, 0.04], [x, 0.11]]);
}

const [GHOSTS, BIRDS, CLOCK] = [BETWEEN[2], BETWEEN[3], BETWEEN[BETWEEN.length - 1]];

// scheme-mode: semantic — bg tints the walls, foregrounds are bricks, fire and clothes
export const brickOvenBakehouse: PatternGenerator = {
  name: 'brick-oven-bakehouse',
  displayName: 'Brick Oven Bakehouse',
  description:
    'Domed brick ovens glow at four in the morning. Bakers push long shovels, loaves come out as hedgehogs and moons, flour ghosts sit on a shelf, a cat has the warmest bricks and one baker sleeps standing.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ovenSize = getParam(options, paramDefs, 'ovenSize');
    const brickwork = getParam(options, paramDefs, 'brickwork');
    const baking = getParam(options, paramDefs, 'baking');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 74);
    const [slideX, slideY, firstHue] = rolls(forkRand(rand), 3);
    const deal = forkRand(rand);
    const formAt = dealer(FORMS, deal, 3);
    const jobAt = dealer(AT_OVEN, deal, 2);
    const sceneAt = dealer(BETWEEN, deal, 3);
    const cellAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.14 * ovenSize + 0.74, 1.36 * ovenSize + 0.26];
    const [offX, offY] = [(slideX - 0.5) * across, down * 0.38 + (slideY - 0.5) * 0.2];
    const course = 0.094 / brickwork;

    const [red, amber] = [near(look, 8, 0.42), near(look, 40, 0.7)];
    const fire = [near(look, 50, 0.9), lerpColor(near(look, 40, 0.74), near(look, 20, 0.66), 0.35), lerpColor(red, amber, 0.35), red];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const oven: Oven = {
      crust: lerpColor(near(look, 32, 0.6), near(look, 18, 0.5), 0.25),
      cut: lerpColor(near(look, 45, 0.86), pale, 0.4),
      flour: lerpColor(pale, near(look, 40, 0.85), look.single ? 0 : 0.08),
      fire,
      bricks: [lerpColor(fire[1], fire[0], 0.25), fire[2], lerpColor(red, amber, 0.12), toned(look, red, 0.33), toned(look, red, 0.27), toned(look, lerpColor(red, near(look, 280, 0.3), 0.3), 0.22)],
      mortar: toned(look, lerpColor(red, ink, 0.4), 0.13),
      wood: toned(look, near(look, 30, 0.5), 0.42),
      steel: lerpColor(ink, pale, 0.58),
      stone: lerpColor(lerpColor(ink, pale, 0.66), near(look, 30, 0.6), look.single ? 0 : 0.2),
      apron: lerpColor(pale, colors[0], 0.04),
      cloths: colors.map((color) => toned(look, color, 0.55)),
    };
    const floorTone = lerpColor(ink, pale, 0.42);
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down); row++) {
      const ground = offY + row * down;
      const top = ground + 0.16 - down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const wall = toned(look, lerpColor(ink, look.single ? hue : lerpColor(hue, near(look, 230, 0.3), 0.35), 0.5), 0.15);
      const seam = lerpColor(wall, ink, 0.4);
      const warm = lerpColor(wall, look.single ? pale : hue, 0.13);

      // The wall behind, laid in a plain bond
      pen.flat(wall, -reach, top, reach * 2, down);
      const [bw, bh] = [course * 2.6, course * 1.15];
      ctx.fillStyle = warm;
      ctx.beginPath();
      for (let j = 0; j * bh < down; j++) for (let i = Math.floor((-reach - shift) / bw) - 1; i * bw + shift < reach; i++) {
        if (wrap(i * 7 + j * 11 + i * j, 5) > 1) ctx.rect(shift + (i + (j % 2) / 2) * bw + 0.008, top + j * bh + 0.008, bw - 0.016, bh - 0.016);
      }
      ctx.fill();
      ctx.beginPath();
      for (let j = 1; j * bh < down; j++) {
        ctx.moveTo(-reach, top + j * bh);
        ctx.lineTo(reach, top + j * bh);
      }
      ctx.strokeStyle = seam;
      ctx.lineWidth = Math.max(0.01, 0.6 / unit);
      ctx.stroke();

      // A beam with tools above, a stone floor below
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const glow = (x: number, y: number, r: number, strength: number) => {
        const light = ctx.createRadialGradient(x, y, r * 0.2, x, y, r);
        light.addColorStop(0, withAlpha(fire[1], strength));
        light.addColorStop(1, withAlpha(fire[1], 0));
        pen.flat(light, x - r, Math.max(top, y - r), r * 2, Math.min(r * 2, ground + 0.16 - Math.max(top, y - r)));
      };
      pen.box(floorTone, -reach, ground - 0.09, reach * 2, 0.26, 0);
      const slab = 0.34;
      for (let j = 0; j < 2; j++) for (let i = Math.floor((-reach - shift) / slab) - 1; i * slab + shift < reach; i++) {
        const x = shift + (i + j * 0.5) * slab;
        pen.flat(lerpColor(floorTone, wrap(i * 3 + j, 4) ? pale : ink, 0.12), x + 0.01, ground - 0.075 + j * 0.115, slab - 0.02, 0.1, 0.012);
      }
      for (let col = from; col <= to; col++) glow(shift + col * across, ground - 0.3 * ovenSize, 1.15 * ovenSize, 0.5);

      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [flip, serial, grow] = rolls(cellAt(row, col), 3);
        const size = ovenSize * (0.88 + grow * 0.2);
        pen.at(x, ground, size, (p) => drawOven(p, oven, formAt(row, col), course / size, Math.floor(serial * 6) + 1, baking, (top - ground) / size), 0, flip < 0.5);
      }
      pen.box(oven.wood, -reach, top - 0.02, reach * 2, 0.1, 0);
      pen.line(light(look, oven.wood, 0.3), 0.012, [-reach, top + 0.012], [reach, top + 0.012]);
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [what, tone, serial] = rolls(cellAt(row, col, 1), 3);
        pen.at(x, top + 0.07, 1, (p) => hangings(p, oven, Math.floor(what * HANGINGS), Math.floor(tone * 12)));
        const scene = sceneAt(row, col);
        if (scene !== GHOSTS && scene !== BIRDS && scene !== CLOCK) pen.at(x, ground - 0.86, 1, (p) => breadShelf(p, oven, Math.floor(serial * 12)));
      }

      const shopAt = (stage: Pen, row2: number, col: number, which: number): Shop => ({
        pen: stage,
        look,
        oven,
        baking,
        mist: withAlpha(oven.flour, 0.75),
        baker: (k, more = {}) => {
          const own = crewAt(row2, col, which, k);
          const wear = wearOf(look, own, wall, oven.cloths);
          const [hat, sleeve] = rolls(own, 2);
          return {
            ...wear,
            style: wear.style === 4 ? 0 : wear.style,
            hat: hat < 0.6 ? 'baker' : hat < 0.8 ? 'scarf' : 'cap',
            hatColor: hat < 0.6 ? oven.apron : wear.hatColor,
            apron: oven.apron,
            top: distinct(oven.apron, [wear.top, ...oven.cloths, ink], 85),
            sleeve: sleeve < 0.5 ? 0.45 : 0.95,
            legs: wear.legs === 'shorts' ? 'trousers' : wear.legs,
            ...more,
          };
        },
        person: (px, py, wear, pose, extra = {}, mirror = false, size = 1) => {
          stage.disc(withAlpha(ink, 0.35), px, py + 0.01, 0.17 * size, 0.028);
          stage.at(px, py, TALL * size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.018);
        },
      });
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [flip, there, serial] = rolls(cellAt(row, col, 2), 3);
        const k = Math.floor(serial * 20);
        if (there < 0.35 + baking * 0.72) pen.at(x, ground + 0.0, 1, (stage) => sceneAt(row, col)(shopAt(stage, row, col, 0), k), 0, flip < 0.5);
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [flip, there, serial] = rolls(cellAt(row, col, 3), 3);
        const k = Math.floor(serial * 20);
        if (there >= baking * 1.05 - 0.05) continue;
        pen.at(x, ground + 0.07, 1, (stage) => {
          const job = jobAt(row, col);
          job(shopAt(stage, row, col, 1), k);
          if (job === AT_OVEN[2]) {
            stage.at(0, -0.36, 1, (p) => {
              p.limb(oven.crust, [[-0.6, 0], [0, 0.02], [0.6, 0]], [0.035, 0.06, 0.035]);
              for (let i = -4; i <= 4; i++) p.line(oven.cut, 0.018, [i * 0.115 - 0.03, 0.035], [i * 0.115 + 0.03, -0.035]);
            });
            const shop = shopAt(stage, row, col, 1);
            for (const [who, hx, turn] of [[k, -0.4, -0.5], [k + 3, 0.4, Math.PI + 0.5]] as const) stage.at(hx, -0.34, TALL, (p) => drawHand(p, shop.baker(who).skin, 0, 0, turn, false), 0, false, 0.018);
          }
        }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
