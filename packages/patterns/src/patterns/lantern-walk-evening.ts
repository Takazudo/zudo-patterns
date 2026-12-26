import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lanternSize', label: 'Lantern Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'walkers', label: 'Walkers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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
  hood(pen: Pen, color: string, front: boolean) {
    pen.form(color, (c) => {
      c.moveTo(front ? -0.7 : -0.1, 0.98);
      c.bezierCurveTo(-1.6, 0.9, -1.5, -1.5, front ? 0 : -0.2, -1.5);
      c.bezierCurveTo(front ? 1.5 : 0.8, -1.5, front ? 1.6 : 1.1, 0.9 - (front ? 0 : 1.4), front ? 0.7 : 0.9, front ? 0.98 : -0.62);
      c.bezierCurveTo(front ? 1.24 : 0.2, front ? 0.4 : -0.9, front ? 0.9 : -0.3, front ? -0.78 : -0.5, front ? 0 : -0.3, front ? -0.8 : 0);
      c.bezierCurveTo(front ? -0.9 : -0.3, front ? -0.78 : 0.4, front ? -1.24 : -0.3, front ? 0.4 : 0.7, front ? -0.7 : -0.1, 0.98);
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

// ── Animals ─────────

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

// ── Lanterns ─────────

interface Paper {
  look: Look;
  /** Lit paper */
  main: string;
  other: string;
  sun: string;
  leaf: string;
  rose: string;
  /** Wire, frames and cut lines */
  wire: string;
  /** The flame behind the paper */
  core: string;
}

/** The light in the middle of a lantern */
const flame = (pen: Pen, { core }: Paper, x: number, y: number, rx: number, ry = rx) => {
  pen.disc(withAlpha(core, 0.42), x, y, rx, ry);
  pen.disc(withAlpha(core, 0.62), x, y, rx * 0.58, ry * 0.58);
};

const spikes = (x: number, y: number, r: number, tip: number, count: number, from = 0, to = TAU): Dot[] =>
  Array.from({ length: count * 2 + 1 }, (_, i) => polar(i % 2 ? tip : r, mix(from, to, i / (count * 2)), x, y));

const starDots = (x: number, y: number, r: number, inner = 0.48): Dot[] => Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * inner : r, -Math.PI / 2 + (i / 10) * TAU, x, y));

/** A calm face for things that have none */
function face(pen: Pen, color: string, x: number, y: number, s: number, shut = false) {
  for (const d of [-1, 1]) {
    if (shut) pen.arc(color, 0.18 * s, x + d * 0.5 * s, y - 0.1 * s, 0.26 * s, 0.2, Math.PI - 0.2);
    else pen.disc(color, x + d * 0.5 * s, y, 0.14 * s, 0.2 * s);
  }
  pen.arc(color, 0.16 * s, x, y + 0.2 * s, 0.34 * s, 0.35, Math.PI - 0.35);
}

/** Each hangs from the point (0, 0) and is about one unit high */
const LANTERNS: readonly ((pen: Pen, paper: Paper) => void)[] = [
  (pen, c) => { // A fish
    pen.poly(c.other, [[0.3, 0.52], [0.62, 0.22], [0.54, 0.54], [0.64, 0.86]]);
    pen.poly(c.other, [[-0.12, 0.28], [0.06, 0.04], [0.22, 0.3]]);
    const body: Dot[] = [[-0.56, 0.56], [-0.36, 0.3], [0.0, 0.22], [0.3, 0.42], [0.4, 0.54], [0.3, 0.68], [0, 0.88], [-0.36, 0.8]];
    pen.blob(c.main, body);
    pen.clip((g) => traceSmooth(g, body), () => {
      flame(pen, c, 0.02, 0.56, 0.32, 0.26);
      for (const x of [-0.08, 0.08, 0.24]) for (let i = 0; i < 4; i++) pen.arc(c.wire, 0.02, x, 0.31 + i * 0.16 + (x > 0 && x < 0.2 ? 0.08 : 0), 0.08, -Math.PI / 2, Math.PI / 2);
      pen.stroke(c.wire, 0.026, (g) => g.arc(-0.52, 0.55, 0.28, -0.9, 0.9));
    });
    pen.ball(c.core, -0.38, 0.48, 0.055);
    pen.disc(c.look.ink, -0.39, 0.485, 0.028);
    pen.arc(c.look.ink, 0.022, -0.5, 0.6, 0.08, 0.2, 1.5);
    pen.poly(c.sun, [[-0.02, 0.6], [0.16, 0.72], [0.0, 0.74]]);
  },
  (pen, c) => { // A house
    pen.box(c.rose, 0.16, 0.04, 0.12, 0.24, 0.01);
    pen.box(c.main, -0.34, 0.42, 0.68, 0.56, 0.02);
    flame(pen, c, 0, 0.7, 0.3, 0.25);
    pen.poly(c.rose, [[-0.46, 0.46], [0, 0.08], [0.46, 0.46]]);
    for (const [x, y] of [[-0.14, 0.4], [0.02, 0.4], [0.18, 0.4], [-0.06, 0.29], [0.1, 0.29]]) pen.arc(c.wire, 0.02, x, y - 0.06, 0.07, 0, Math.PI);
    for (const x of [-0.24, 0.08]) {
      pen.box(c.core, x, 0.54, 0.16, 0.18, 0.02);
      pen.line(c.wire, 0.022, [x + 0.08, 0.54], [x + 0.08, 0.72]);
      pen.line(c.wire, 0.022, [x, 0.63], [x + 0.16, 0.63]);
    }
    pen.box(c.other, -0.05, 0.76, 0.12, 0.22, [0.05, 0.05, 0, 0]);
  },
  (pen, c) => { // A hedgehog
    pen.poly(c.other, spikes(0.06, 0.6, 0.36, 0.5, 13, Math.PI * 0.86, Math.PI * 2.12));
    pen.form(c.main, (g) => {
      g.moveTo(-0.24, 0.42);
      g.quadraticCurveTo(-0.44, 0.6, -0.62, 0.74);
      g.quadraticCurveTo(-0.6, 0.86, -0.4, 0.88);
      g.lineTo(0.4, 0.88);
      g.quadraticCurveTo(0.46, 0.78, 0.4, 0.68);
      g.quadraticCurveTo(0, 0.86, -0.24, 0.42);
    });
    flame(pen, c, 0.06, 0.5, 0.26, 0.2);
    for (const [x, y] of [[-0.12, 0.42], [0.04, 0.34], [0.22, 0.42], [0.02, 0.54], [0.2, 0.6], [0.34, 0.54]]) pen.line(c.wire, 0.024, [x, y], [x + 0.05, y - 0.09]);
    pen.disc(c.look.ink, -0.6, 0.76, 0.045);
    pen.disc(c.look.ink, -0.34, 0.66, 0.032);
    for (const x of [-0.22, 0.24]) pen.ball(c.main, x, 0.9, 0.09, 0.05);
  },
  (pen, c) => { // A milk carton with a cut-out moon and drops
    pen.poly(c.other, [[0.24, 0.36], [0.38, 0.3], [0.38, 0.9], [0.24, 0.98]]);
    pen.box(c.main, -0.3, 0.36, 0.54, 0.62, 0.01);
    pen.poly(c.core, [[-0.3, 0.36], [-0.24, 0.16], [0.3, 0.16], [0.24, 0.36]]);
    pen.poly(c.other, [[0.3, 0.16], [0.38, 0.3], [0.24, 0.36]]);
    pen.box(c.rose, -0.26, 0.05, 0.58, 0.12, 0.01);
    flame(pen, c, -0.03, 0.66, 0.24, 0.24);
    pen.form(c.look.pale, (g) => {
      g.moveTo(-0.3, 0.98);
      g.lineTo(-0.3, 0.84);
      g.quadraticCurveTo(-0.2, 0.74, -0.12, 0.84);
      g.quadraticCurveTo(-0.03, 0.92, 0.06, 0.82);
      g.quadraticCurveTo(0.14, 0.74, 0.24, 0.84);
      g.lineTo(0.24, 0.98);
      g.closePath();
    });
    for (const [x, y] of [[-0.17, 0.5], [0.0, 0.62], [0.13, 0.48]]) pen.form(c.other, (g) => {
      g.moveTo(x, y - 0.09);
      g.quadraticCurveTo(x + 0.1, y + 0.05, x, y + 0.06);
      g.quadraticCurveTo(x - 0.1, y + 0.05, x, y - 0.09);
    }, 0.012);
  },
  (pen, c) => { // An owl
    for (const s of [-1, 1]) pen.facet(c.other, [s * 0.34, 0.28], [s * 0.36, 0.02], [s * 0.08, 0.16]);
    pen.blob(c.main, [[-0.34, 0.26], [0, 0.14], [0.34, 0.26], [0.4, 0.64], [0.2, 0.96], [-0.2, 0.96], [-0.4, 0.64]]);
    flame(pen, c, 0, 0.74, 0.22, 0.2);
    for (const s of [-1, 1]) {
      pen.blob(c.other, [[s * 0.36, 0.44], [s * 0.5, 0.7], [s * 0.34, 0.92], [s * 0.26, 0.68]]);
      pen.ball(c.sun, s * 0.17, 0.4, 0.15);
      pen.disc(c.look.ink, s * 0.15, 0.41, 0.07);
    }
    pen.poly(c.rose, [[-0.06, 0.46], [0.06, 0.46], [0, 0.58]]);
    for (const [x, y] of [[-0.1, 0.7], [0.04, 0.7], [-0.03, 0.8], [0.11, 0.8], [-0.16, 0.8]]) pen.arc(c.wire, 0.022, x + 0.02, y, 0.05, 0, Math.PI);
  },
  (pen, c) => { // A snail
    pen.limb(c.other, [[0.44, 0.92], [0.1, 0.9], [-0.34, 0.9], [-0.48, 0.66]], [0.03, 0.09, 0.1, 0.09]);
    for (const x of [-0.56, -0.44]) {
      pen.rod(c.other, 0.03, [[-0.48, 0.62], [x, 0.42]]);
      pen.ball(c.sun, x, 0.4, 0.035);
    }
    pen.ball(c.main, 0.06, 0.5, 0.4, 0.38);
    flame(pen, c, 0.06, 0.5, 0.26);
    pen.stroke(c.wire, 0.034, (g) => {
      for (let i = 0; i <= 44; i++) {
        const [x, y] = polar(0.36 * (1 - i / 46), 0.6 + i * 0.32, 0.06, 0.5);
        g.lineTo(x, y);
      }
    });
    pen.disc(c.look.ink, -0.5, 0.68, 0.024);
  },
  (pen, c) => { // The moon
    const trace = (g: Ctx) => {
      g.arc(-0.02, 0.52, 0.46, Math.PI * 0.28, Math.PI * 1.62);
      g.quadraticCurveTo(-0.18, 0.5, 0.29, 0.86);
      g.closePath();
    };
    pen.form(c.sun, trace);
    pen.clip(trace, () => flame(pen, c, -0.26, 0.52, 0.24, 0.36));
    pen.arc(c.look.ink, 0.026, -0.18, 0.5, 0.07, 0.2, Math.PI - 0.2);
    pen.arc(c.look.ink, 0.024, -0.12, 0.66, 0.07, 0.3, 2.2);
    pen.disc(withAlpha(c.rose, 0.7), -0.28, 0.62, 0.06, 0.04);
    pen.line(c.wire, 0.018, [0.12, 0.1], [0.22, 0.3]);
    pen.poly(c.rose, starDots(0.24, 0.42, 0.14));
  },
  (pen, c) => { // The sun
    pen.poly(c.rose, spikes(0, 0.54, 0.34, 0.5, 14));
    pen.ball(c.sun, 0, 0.54, 0.32);
    flame(pen, c, 0, 0.54, 0.24);
    for (const s of [-1, 1]) pen.disc(withAlpha(c.rose, 0.7), s * 0.2, 0.6, 0.055, 0.04);
    face(pen, c.look.ink, 0, 0.5, 0.2);
  },
  (pen, c) => { // A paper ball with stripes
    const ball = (g: Ctx) => g.ellipse(0, 0.54, 0.43, 0.42, 0, 0, TAU);
    pen.form(c.main, ball);
    pen.clip(ball, () => {
      for (const [x, w] of [[-0.31, 0.07], [0, 0.17], [0.31, 0.07]]) pen.disc(c.other, x, 0.54, w, 0.44);
      flame(pen, c, 0, 0.58, 0.3);
      for (const y of [0.24, 0.38, 0.54, 0.7, 0.84]) pen.stroke(withAlpha(c.wire, 0.6), 0.016, (g) => g.ellipse(0, y - 0.05, 0.44, 0.09, 0, 0, Math.PI));
    });
    for (const y of [0.1, 0.92]) pen.box(c.look.ink, -0.14, y, 0.28, 0.06, 0.02);
  },
  (pen, c) => { // A whale
    for (const s of [-1, 1]) pen.curve(c.core, 0.045, [[-0.12, 0.34], [-0.12 + s * 0.05, 0.16], [-0.12 + s * 0.19, 0.14], [-0.12 + s * 0.24, 0.24]]);
    pen.poly(c.other, [[0.36, 0.52], [0.42, 0.22], [0.52, 0.34], [0.68, 0.26], [0.56, 0.6]]);
    const body: Dot[] = [[-0.54, 0.62], [-0.44, 0.4], [-0.16, 0.32], [0.16, 0.44], [0.42, 0.44], [0.5, 0.56], [0.3, 0.84], [-0.1, 0.94], [-0.44, 0.84]];
    pen.blob(c.main, body);
    pen.clip((g) => traceSmooth(g, body), () => {
      pen.disc(c.look.pale, -0.16, 0.98, 0.5, 0.2);
      for (const x of [-0.4, -0.28, -0.16, -0.04, 0.08]) pen.line(c.wire, 0.02, [x, 0.8], [x + 0.03, 1]);
      flame(pen, c, 0.02, 0.6, 0.26, 0.2);
    });
    pen.disc(c.look.ink, -0.36, 0.6, 0.032);
    pen.arc(c.look.ink, 0.022, -0.44, 0.66, 0.08, 0.2, 1.6);
  },
  (pen, c) => { // A mushroom
    pen.form(c.look.pale, (g) => {
      g.moveTo(-0.13, 0.5);
      g.quadraticCurveTo(-0.12, 0.8, -0.2, 0.96);
      g.lineTo(0.2, 0.96);
      g.quadraticCurveTo(0.12, 0.8, 0.13, 0.5);
      g.closePath();
    });
    face(pen, c.look.ink, 0, 0.74, 0.13);
    const cap = (g: Ctx) => {
      g.moveTo(-0.5, 0.56);
      g.bezierCurveTo(-0.48, -0.02, 0.48, -0.02, 0.5, 0.56);
      g.quadraticCurveTo(0, 0.68, -0.5, 0.56);
    };
    pen.form(c.rose, cap);
    pen.clip(cap, () => {
      flame(pen, c, 0, 0.4, 0.28, 0.2);
      for (const [x, y, r] of [[-0.28, 0.42, 0.08], [0.02, 0.24, 0.09], [0.3, 0.44, 0.08], [0.02, 0.5, 0.06], [-0.18, 0.2, 0.05], [0.22, 0.22, 0.05]]) pen.ball(c.core, x, y, r, r * 0.86);
    });
  },
  (pen, c) => { // A rocket
    for (const s of [-1, 1]) pen.poly(c.rose, [[s * 0.18, 0.56], [s * 0.42, 0.82], [s * 0.38, 0.94], [s * 0.16, 0.82]]);
    pen.poly(c.sun, [[-0.13, 0.84], [-0.08, 1.02], [0, 0.94], [0.08, 1.02], [0.13, 0.84]]);
    const hull = (g: Ctx) => {
      g.moveTo(-0.2, 0.84);
      g.bezierCurveTo(-0.32, 0.5, -0.2, 0.18, 0, 0.02);
      g.bezierCurveTo(0.2, 0.18, 0.32, 0.5, 0.2, 0.84);
      g.closePath();
    };
    pen.form(c.main, hull);
    pen.clip(hull, () => {
      pen.flat(c.rose, -0.3, 0, 0.6, 0.24);
      flame(pen, c, 0, 0.56, 0.22, 0.26);
      pen.line(c.wire, 0.022, [-0.3, 0.24], [0.3, 0.24]);
      pen.flat(c.other, -0.3, 0.72, 0.6, 0.06);
    });
    pen.ball(c.other, 0, 0.44, 0.11);
    pen.ball(c.core, 0, 0.44, 0.07);
  },
  (pen, c) => { // A little ship
    pen.rod(c.wire, 0.03, [[0, 0.06], [0, 0.72]]);
    pen.form(c.sun, (g) => {
      g.moveTo(0.04, 0.12);
      g.quadraticCurveTo(0.44, 0.3, 0.42, 0.64);
      g.lineTo(0.04, 0.64);
      g.closePath();
    });
    pen.form(c.rose, (g) => {
      g.moveTo(-0.04, 0.18);
      g.quadraticCurveTo(-0.34, 0.36, -0.34, 0.64);
      g.lineTo(-0.04, 0.64);
      g.closePath();
    });
    flame(pen, c, 0.17, 0.46, 0.13, 0.15);
    pen.form(c.main, (g) => {
      g.moveTo(-0.54, 0.7);
      g.lineTo(0.54, 0.7);
      g.quadraticCurveTo(0.4, 0.98, 0.26, 0.98);
      g.lineTo(-0.3, 0.98);
      g.quadraticCurveTo(-0.44, 0.94, -0.54, 0.7);
    });
    for (const x of [-0.26, -0.02, 0.22]) pen.ball(c.core, x, 0.83, 0.055);
  },
  (pen, c) => { // Folded paper with cut-out diamonds
    pen.box(c.main, -0.29, 0.14, 0.58, 0.74, 0.03);
    flame(pen, c, 0, 0.52, 0.24, 0.3);
    for (let i = 1; i < 5; i++) pen.line(withAlpha(c.wire, 0.55), 0.018, [-0.29, 0.14 + i * 0.148], [0.29, 0.14 + i * 0.148]);
    for (const [x, y, k] of [[-0.15, 0.3, 0], [0.15, 0.3, 1], [0, 0.51, 2], [-0.15, 0.72, 1], [0.15, 0.72, 0]]) pen.poly([c.other, c.rose, c.sun][k], [[x, y - 0.11], [x + 0.09, y], [x, y + 0.11], [x - 0.09, y]], 0.014);
    for (const y of [0.08, 0.86]) pen.box(c.other, -0.33, y, 0.66, 0.09, 0.02);
    for (const x of [-0.24, -0.12, 0, 0.12, 0.24]) pen.line(c.rose, 0.026, [x, 0.95], [x, 1.06]);
  },
  (pen, c) => { // A cat
    for (const s of [-1, 1]) {
      pen.poly(c.main, [[s * 0.38, 0.4], [s * 0.4, 0.06], [s * 0.1, 0.24]]);
      pen.facet(c.rose, [s * 0.32, 0.3], [s * 0.34, 0.15], [s * 0.18, 0.25]);
    }
    pen.ball(c.main, 0, 0.58, 0.45, 0.36);
    flame(pen, c, 0, 0.62, 0.3, 0.24);
    for (const x of [-0.1, 0, 0.1]) pen.line(c.other, 0.04, [x, 0.24], [x * 0.8, 0.36]);
    for (const s of [-1, 1]) {
      pen.ball(c.leaf, s * 0.19, 0.55, 0.075, 0.09);
      pen.disc(c.look.ink, s * 0.19, 0.55, 0.026, 0.075);
      for (const y of [0.68, 0.75]) pen.line(c.wire, 0.018, [s * 0.18, y - 0.01], [s * 0.42, y + (y - 0.71)]);
      pen.arc(c.look.ink, 0.024, s * 0.05, 0.71, 0.05, 0.1, Math.PI - 0.1);
    }
    pen.facet(c.rose, [-0.04, 0.65], [0.04, 0.65], [0, 0.7]);
  },
];

// ── The walk ─────────

const TALL = 0.66;
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.22, -0.6], [-0.1, -0.44]], feet: [[-0.13, 0], [0.13, 0]], face: 1, mood: 'smile' };
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' };

interface Walk {
  pen: Pen;
  look: Look;
  /** Size of a lantern */
  size: number;
  paints: readonly string[];
  wood: string;
  warm: string;
  who: (k: number, more?: Partial<Wear>) => Wear;
  person: (x: number, wear: Wear, pose: Pose, extra?: Extras, tall?: number, mirror?: boolean) => void;
  paper: (k: number) => Paper;
  /** Lantern number `k` on a stick that is held at (x, y); the tip is `up` higher and `out` to the front */
  carry: (k: number, x: number, y: number, out: number, up: number, size?: number) => void;
  hang: (k: number, x: number, y: number, size?: number) => void;
}

/** Someone with a lantern on a stick. `tall` is 1 for a grown-up */
function bearer(walk: Walk, k: number, x: number, tall: number, more: Partial<Wear> = {}, pose: Partial<Pose> = {}, lantern = k, extra: Extras = {}) {
  const t = TALL * tall;
  const reach = walk.size * 0.98 + 0.34 - t * 0.6;
  walk.person(x, walk.who(k, { child: tall < 0.85, ...more }), { ...WALK, ...pose }, extra, tall);
  walk.carry(lantern, x + 0.22 * t, -0.6 * t, 0.12 + walk.size * 0.3, Math.max(0.16, reach));
  drawHandAt(walk, k, x + 0.22 * t, -0.6 * t, t, more);
}

/** The fingers close over the stick */
function drawHandAt(walk: Walk, k: number, x: number, y: number, t: number, more: Partial<Wear>) {
  walk.pen.at(x, y, t, (p) => p.ball(walk.who(k, more).skin, 0, 0, 0.042), 0, false, 0.017);
}

interface Group {
  /** Where light falls, if not on the way ahead: x, y and radius */
  lights?: (size: number) => (readonly [x: number, y: number, r: number])[];
  draw: (walk: Walk, k: number) => void;
}

const GROUPS: readonly Group[] = [
  { draw: (walk, k) => bearer(walk, k, 0, 0.8, {}, {}, 0) },
  { draw: (walk, k) => bearer(walk, k, 0, 0.72, {}, { mood: 'laugh' }, 1) },
  { // The father has four, and a sleeper on the shoulders
    lights: (size) => [-0.31, 0.35].map((x) => [x, -0.42 + size * 0.1, 0.4]),
    draw: (walk, k) => {
      const { pen, person, who, wood, hang } = walk;
      const child = who(k + 1, { child: true, hat: 'bobble' });
      pen.at(0.02, -TALL * 0.98, TALL * 0.74, (p) => drawPerson(p, child, { hip: [0, -0.12], neck: [0.03, -0.44], hands: [[-0.1, -0.2], [0.13, -0.2]], feet: [[-0.1, 0], [0.1, 0]], face: 0, nod: 0.26, mood: 'sleep' }), 0, false, 0.018);
      person(0.02, who(k), { ...STAND, hands: [[-0.3, -0.71], [0.3, -0.71]], arms: [1, -1], feet: [[-0.1, 0], [0.1, 0]], mood: 'puff' }, {}, 1.14);
      for (const s of [-1, 1]) {
        pen.limb(child.low, [[0.02 + s * 0.085, -TALL * 0.94], [0.02 + s * 0.07, -TALL * 0.72]], [0.036, 0.03]);
        pen.ball(child.shoe, 0.02 + s * 0.075, -TALL * 0.69, 0.042, 0.03);
      }
      const y = -TALL * 0.82;
      pen.rod(wood, 0.026, [[-0.46, y + 0.03], [0, y - 0.03], [0.5, y + 0.03]]);
      for (const s of [-1, 1]) pen.at(0.02 + s * 0.3 * TALL * 1.14, -0.71 * TALL * 1.14, TALL, (p) => p.ball(who(k).skin, 0, 0, 0.044), 0, false, 0.017);
      for (const [i, x] of [-0.42, -0.2, 0.24, 0.46].entries()) hang([8, 6, 13, 7][i], x, y + 0.02 + (i % 2) * 0.015, 0.56);
    },
  },
  { draw: (walk, k) => bearer(walk, k, 0, 0.7, {}, {}, 2) },
  { // This one has gone out
    lights: () => [],
    draw: (walk, k) => {
      const { pen, person, who, look, wood, size } = walk;
      const grey = lerpColor(look.ink, look.pale, 0.46);
      const pale = lerpColor(look.ink, look.pale, 0.6);
      const wear = who(k, { child: true });
      person(-0.06, wear, { ...WALK, hands: [[0.24, -0.62], [0.2, -0.56]], feet: [[-0.08, 0], [0.07, 0]], nod: 0.2, mood: 'open' }, {}, 0.76);
      const [x, y] = [0.3, -0.62];
      pen.rod(wood, 0.022, [[0.03, -0.24], [x, y]]);
      pen.at(x, y, size * 0.92, (p) => {
        p.line(look.ink, 0.03, [0, 0], [0, 0.12]);
        const ball = (g: Ctx) => g.ellipse(0, 0.54, 0.4, 0.4, 0, 0, TAU);
        p.form(grey, ball);
        p.clip(ball, () => { for (const [dx, w] of [[-0.29, 0.06], [0, 0.16], [0.29, 0.06]]) p.disc(pale, dx, 0.54, w, 0.44); });
        for (const dy of [0.11, 0.9]) p.box(look.ink, -0.13, dy, 0.26, 0.06, 0.02);
        p.poly(look.ink, [[0.12, 0.42], [0.26, 0.5], [0.18, 0.56], [0.28, 0.68], [0.1, 0.62]]);
      }, 0.06, false, 0.03);
      pen.curve(withAlpha(look.pale, 0.7), 0.022, [[x, y - 0.04], [x + 0.05, y - 0.12], [x - 0.03, y - 0.2], [x + 0.03, y - 0.3]]);
      pen.at(0.09, -0.31, TALL * 0.76, (p) => p.ball(wear.skin, 0, 0, 0.044), 0, false, 0.017);
    },
  },
  { // Two hold one together
    draw: (walk, k) => {
      bearer(walk, k, 0.08, 0.66, {}, { mood: 'laugh' }, 3);
      walk.person(-0.2, walk.who(k + 1, { child: true }), { ...WALK, hands: [[0.24, -0.72], [-0.12, -0.5]], mood: 'smile' }, {}, 0.6);
    },
  },
  { // The dog has a light as well
    lights: () => [[0.03, -0.36, 0.24]],
    draw: (walk, k) => {
      const { pen, look, paints, person, who, wood, paper } = walk;
      person(-0.2, who(k), { ...WALK, hands: [[0.2, -0.5], [-0.1, -0.44]] }, {}, 1);
      pen.curve(paints[k % paints.length], 0.018, [[-0.2 + 0.2 * TALL, -0.5 * TALL], [0.1, -0.22], [0.38, -0.27]]);
      pen.at(0.26, 0, 0.44, (p) => smallDog(p, light(look, wood, 0.35), look.pale, paints[k % paints.length]), 0, false, 0.026);
      pen.at(0.02, -0.42, 0.17, (p) => {
        p.line(look.ink, 0.06, [0, 0], [0, 0.2]);
        LANTERNS[8](p, paper(k + 2));
      }, 0, false, 0.07);
    },
  },
  { draw: (walk, k) => bearer(walk, k, 0, 0.82, { specs: walk.paints[k % walk.paints.length] }, {}, 4) },
  { // A real star has joined
    lights: () => [[0.04, -0.5, 0.56]],
    draw: (walk, k) => {
      const { pen, look, wood, paper } = walk;
      const gold = paper(k).sun;
      pen.at(0.02, 0, 1, (p) => {
        for (const [a, b] of [[[-0.07, -0.26], [-0.12, 0]], [[0.08, -0.26], [0.14, 0]]] as const) {
          p.limb(gold, [a, b], [0.035, 0.025]);
          p.form(look.ink, (g) => g.ellipse(b[0] + 0.03, b[1] - 0.015, 0.055, 0.025, 0, 0, TAU));
        }
        p.limb(gold, [[-0.22, -0.52], [-0.33, -0.4], [-0.3, -0.3]], [0.03, 0.026, 0.026]);
        const star = starDots(0, -0.52, 0.42, 0.56);
        p.form(gold, (g) => {
          star.forEach(([x, y], i) => {
            const [nx, ny] = star[(i + 1) % 10];
            if (!i) g.moveTo((x + star[9][0]) / 2, (y + star[9][1]) / 2);
            g.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
          });
          g.closePath();
        });
        p.disc(withAlpha(paper(k).core, 0.6), 0.0, -0.5, 0.18);
        for (const s of [-1, 1]) p.disc(withAlpha(paper(k).rose, 0.7), 0.04 + s * 0.14, -0.46, 0.04, 0.028);
        face(p, look.ink, 0.04, -0.52, 0.13);
        p.poly(paper(k).rose, [[-0.13, -0.38], [0.15, -0.38], [0.16, -0.31], [0.0, -0.33], [-0.12, -0.31]]);
        p.poly(paper(k).rose, [[-0.1, -0.33], [-0.2, -0.2], [-0.12, -0.18], [-0.05, -0.32]]);
        p.rod(wood, 0.02, [[0.24, -0.36], [0.44, -0.72]]);
        p.limb(gold, [[0.2, -0.52], [0.31, -0.44]], [0.03, 0.028]);
        p.ball(gold, 0.31, -0.46, 0.032);
      });
      walk.hang(k + 5, 0.46, -0.72, 0.5);
    },
  },
  { // A chair with wheels and with the best lantern
    draw: (walk, k) => {
      const { pen, person, who, look, paints } = walk;
      const steel = lerpColor(look.ink, look.pale, 0.62);
      const color = paints[(k + 1) % paints.length];
      pen.rod(steel, 0.022, [[-0.24, -0.46], [-0.17, -0.42], [-0.15, -0.12]]);
      person(-0.05, who(k + 1, { child: true }), { hip: [-0.04, -0.34], neck: [-0.04, -0.68], hands: [[0.22, -0.58], [0.12, -0.42]], feet: [[0.32, -0.08], [0.28, -0.08]], face: 1, mood: 'laugh' }, {}, 0.86);
      pen.rod(color, 0.05, [[-0.17, -0.16], [0.08, -0.16]]);
      pen.rod(steel, 0.02, [[0.08, -0.16], [0.13, -0.03], [0.22, -0.03]]);
      pen.ball(look.ink, 0.12, -0.045, 0.045);
      pen.stroke(look.ink, 0.045, (g) => g.arc(-0.08, -0.15, 0.14, 0, TAU));
      pen.stroke(steel, 0.02, (g) => g.arc(-0.08, -0.15, 0.14, 0, TAU));
      for (let i = 0; i < 4; i++) pen.line(steel, 0.01, polar(0.14, i * 0.785, -0.08, -0.15), polar(-0.14, i * 0.785, -0.08, -0.15));
      pen.disc(color, -0.08, -0.15, 0.03);
      walk.carry(9, 0.08, -0.33, 0.1 + walk.size * 0.36, 0.38 + walk.size * 0.24);
      drawHandAt(walk, k + 1, 0.08, -0.33, TALL * 0.86, { child: true });
    },
  },
  { draw: (walk, k) => bearer(walk, k, 0, 0.76, {}, {}, 10) },
  { // The baby sees the moon from close
    draw: (walk, k) => {
      const { pen, person, who, look, paints } = walk;
      person(-0.24, who(k), { ...WALK, hands: [[0.24, -0.52], [0.2, -0.5]] }, {}, 1.06);
      const cloth = paints[(k + 2) % paints.length];
      for (const x of [0.06, 0.32]) {
        pen.ball(look.ink, x, -0.07, 0.07);
        pen.disc(lerpColor(look.ink, look.pale, 0.6), x, -0.07, 0.03);
      }
      pen.at(0.2, -0.38, 0.086, (p) => drawHead(p, who(k + 1, { child: true, hat: 'bobble' }), 0, 'laugh'), 0, false, 0.13);
      pen.rod(look.ink, 0.02, [[-0.09, -0.36], [0.04, -0.28]]);
      pen.form(cloth, (g) => {
        g.moveTo(-0.0, -0.31);
        g.lineTo(0.42, -0.31);
        g.quadraticCurveTo(0.4, -0.11, 0.2, -0.11);
        g.quadraticCurveTo(0.02, -0.11, 0, -0.31);
      });
      pen.form(light(look, cloth, 0.3), (g) => {
        g.arc(0.08, -0.31, 0.2, Math.PI * 0.98, Math.PI * 1.5);
        g.lineTo(0.08, -0.31);
        g.closePath();
      });
      walk.carry(6, 0.38, -0.3, 0.1, 0.36 + walk.size * 0.24, 0.8);
    },
  },
  { draw: (walk, k) => bearer(walk, k, 0, 0.74, {}, { mood: 'open' }, 11) },
  { // A drum, and a small light on the hat
    lights: () => [[0.05, -0.86, 0.2]],
    draw: (walk, k) => {
      const { pen, person, who, look, paints, paper } = walk;
      person(0.02, who(k, { hat: 'cap' }), { ...WALK, hands: [[0.2, -0.62], [0.26, -0.5]], mood: 'laugh' }, {
        head: (p) => {
          p.rod(look.ink, 0.12, [[0, -1.0], [0, -1.3]]);
          p.at(0, -1.3, 0.8, (q) => q.poly(paper(k).sun, starDots(0, -0.4, 0.6)), 0, false, 0.12);
        },
      }, 0.96);
      const color = paints[(k + 3) % paints.length];
      pen.form(color, (g) => {
        g.moveTo(0.1, -0.3);
        g.lineTo(0.14, -0.1);
        g.quadraticCurveTo(0.26, -0.06, 0.38, -0.12);
        g.lineTo(0.38, -0.32);
        g.closePath();
      });
      for (let i = 0; i < 4; i++) pen.line(look.pale, 0.014, [0.13 + i * 0.066, -0.3], [0.17 + i * 0.066, -0.11]);
      pen.ball(look.pale, 0.24, -0.31, 0.145, 0.045);
      for (const [x, y] of [[0.15, -0.4], [0.19, -0.33]]) pen.rod(light(look, near(look, 30, 0.5), 0.4), 0.02, [[x, y], [x + 0.13, y + 0.05]]);
    },
  },
  { draw: (walk, k) => bearer(walk, k, 0, 0.8, { hat: 'hood' }, {}, 12) },
  { // Grandmother still has the old one, and a small hand to hold
    draw: (walk, k) => {
      bearer(walk, k, 0.06, 0.98, { hat: 'scarf', legs: 'skirt', hair: walk.look.single ? undefined : lerpColor(walk.look.ink, walk.look.pale, 0.8) }, {}, 13);
      walk.person(-0.24, walk.who(k + 1, { child: true }), { ...WALK, hands: [[0.22, -0.72], [-0.12, -0.5]], mood: 'smile' }, {}, 0.6);
    },
  },
  { draw: (walk, k) => bearer(walk, k, 0, 0.72, {}, { mood: 'laugh' }, 14) },
  { draw: (walk, k) => bearer(walk, k, 0, 0.78, {}, {}, 5) },
];

/** The light of someone who carries a lantern in front */
const ahead = (size: number) => [[0.33 + size * 0.2, -0.4 - size * 0.42, 0.34 + size * 0.42] as const];

// ── The country at night ─────────

function pine(pen: Pen, color: string, h: number) {
  pen.box(deep(pen.look, color, 0.5), -0.03, -0.12, 0.06, 0.14, 0);
  for (let i = 0; i < 4; i++) {
    const [w, y] = [0.24 - i * 0.045, -0.1 - (i * h) / 5];
    pen.poly(i % 2 ? light(pen.look, color, 0.06) : color, [[-w, y], [-w * 0.5, y - h * 0.1], [0, y - h * 0.42], [w * 0.5, y - h * 0.1], [w, y]]);
  }
}

function roundTree(pen: Pen, color: string, h: number, k: number) {
  pen.limb(deep(pen.look, color, 0.5), [[0, 0.02], [0.01, -h * 0.6]], [0.04, 0.025]);
  pen.ball(color, 0, -h * 0.68, 0.25, h * 0.34);
  for (let i = 0; i < 5; i++) pen.arc(light(pen.look, color, 0.14), 0.016, -0.12 + ((i * 3 + k) % 5) * 0.06, -h * 0.5 - i * 0.08, 0.05, Math.PI * 1.05, Math.PI * 1.9);
}

function bareTree(pen: Pen, color: string, h: number, eyes: string) {
  pen.limb(color, [[0, 0.03], [0.03, -h * 0.5], [-0.02, -h]], [0.05, 0.035, 0.012]);
  for (const [y, x, ty] of [[0.42, 0.26, 0.74], [0.55, -0.26, 0.86], [0.72, 0.18, 1.02]]) pen.limb(color, [[0.01, -h * y], [x * 0.7, -h * (y + 0.1)], [x, -h * ty]], [0.026, 0.02, 0.008]);
  // Somebody watches from the branch
  pen.at(0.17, -h * 0.55, 0.2, (p) => {
    p.blob(light(pen.look, color, 0.25), [[-0.36, 0], [-0.4, -0.6], [-0.34, -0.96], [0, -0.84], [0.34, -0.96], [0.4, -0.6], [0.36, 0]]);
    for (const s of [-1, 1]) {
      p.ball(eyes, s * 0.17, -0.62, 0.15);
      p.disc(pen.look.ink, s * 0.17, -0.62, 0.07);
    }
    p.facet(near(pen.look, 24, 0.55), [-0.06, -0.52], [0.06, -0.52], [0, -0.38]);
  }, 0, false, 0.05);
}

function cottage(pen: Pen, wall: string, roof: string, lit: string) {
  pen.box(roof, 0.12, -0.52, 0.08, 0.2, 0);
  pen.box(wall, -0.25, -0.26, 0.5, 0.3, 0);
  pen.poly(roof, [[-0.33, -0.24], [-0.2, -0.46], [0.2, -0.46], [0.33, -0.24]]);
  for (const x of [-0.17, 0.05]) {
    pen.box(lit, x, -0.19, 0.12, 0.12, 0.01);
    pen.line(wall, 0.014, [x + 0.06, -0.19], [x + 0.06, -0.07]);
  }
}

// scheme-mode: semantic — ink with cool foregrounds for the night, warm foregrounds for light, all foregrounds for paper and coats
export const lanternWalkEvening: PatternGenerator = {
  name: 'lantern-walk-evening',
  displayName: 'Lantern Walk Evening',
  description:
    'Children walk over dark hills with lanterns they made: a fish, a house, a hedgehog, a milk carton and one that has gone out. A father carries four, a dog has a small light at the tail and a real star has joined the walk.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lanternSize = getParam(options, paramDefs, 'lanternSize');
    const glow = getParam(options, paramDefs, 'glow');
    const walkers = getParam(options, paramDefs, 'walkers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 70);
    const [slideX, slideY, turn] = rolls(forkRand(rand), 3);
    const deal = forkRand(rand);
    const groupAt = dealer(GROUPS, deal, 4);
    const tones = forkRand(rand);
    const rowAt = forkPlaces(rand);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const size = 0.4 * lanternSize;
    const [across, down] = [0.44 + size * 0.96, 1.0 + size * 0.56];
    const [offX, offY] = [(slideX - 0.5) * across, down * 0.42 + (slideY - 0.5) * 0.3];
    const reach = halfX + 0.2;

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const paints = colors.map((color) => toned(look, color, 0.52));
    const yellow = near(look, 46, 0.86);
    const warm = single ? near(look, 46, 0.8) : lerpColor(yellow, near(look, 24, 0.66), 0.5);
    const wood = near(look, 28, 0.4);
    const lit = (color: string) => toned(look, single ? color : lerpColor(color, yellow, 0.14), 0.68);
    const papers = colors.map(lit);
    const paperOf = (k: number): Paper => ({
      look,
      main: papers[wrap(k, papers.length)],
      other: papers[wrap(k + 1 + (k % 2), papers.length)],
      sun: near(look, 46, 0.8),
      leaf: lit(near(look, 120, 0.6)),
      rose: lit(near(look, 4, 0.5)),
      wire: deep(look, near(look, 24, 0.4), 0.4),
      core: light(look, yellow, 0.55),
    });
    const night = [near(look, 235, 0.3), near(look, 265, 0.3), near(look, 205, 0.3), near(look, 160, 0.3)];
    const start = Math.floor(tones() * night.length);
    const hillOf = (row: number) => {
      const hue = night[wrap(row + start, night.length)];
      return toned(look, single ? lerpColor(ink, hue, 0.4) : lerpColor(ink, hue, 0.72), 0.1 + wrap(row, 2) * 0.045);
    };

    const crest = (row: number) => {
      const own = rowAt(row);
      const [a, b, c, d] = rolls(own, 4);
      const base = offY + row * down;
      return (x: number) => base + (0.07 + c * 0.05) * Math.sin(x * (0.95 + d * 0.3) + a * TAU) + 0.035 * Math.sin(x * 2.3 + b * TAU);
    };
    const [first, last] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 2];

    pen.flat(hillOf(first - 1), -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    for (let row = first; row <= last; row++) {
      const ground = crest(row);
      const hill = hillOf(row);
      const behind = hillOf(row - 1);
      const facing = wrap(row + (turn < 0.5 ? 0 : 1), 2) ? 1 : -1;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      // Trees and houses behind the crest
      for (let col = from; col <= to; col++) {
        const [kind, dx, h, tone, more] = rolls(cellAt(row, col), 5);
        const x = shift + (col + 0.5 + (dx - 0.5) * 0.4) * across;
        const y = ground(x) + 0.03;
        const leaf = lerpColor(behind, tone < 0.5 ? near(look, 140, 0.4) : near(look, 200, 0.4), 0.42);
        if (kind < 0.3) pen.at(x, y, 1, (p) => pine(p, leaf, 0.72 + h * 0.36));
        else if (kind < 0.54) pen.at(x, y, 1, (p) => roundTree(p, leaf, 0.66 + h * 0.3, Math.floor(more * 9)));
        else if (kind < 0.7) pen.at(x, y, 1, (p) => bareTree(p, lerpColor(behind, pale, 0.2), 0.74 + h * 0.2, near(look, 46, 0.8)), 0, more < 0.5);
        else if (kind < 0.84) {
          pen.disc(withAlpha(warm, 0.06 + glow * 0.1), x, y - 0.14, 0.42, 0.3);
          pen.at(x, y, 1, (p) => cottage(p, lerpColor(behind, pale, 0.16), lerpColor(behind, near(look, 8, 0.4), 0.5), glow > more * 0.5 ? yellow : lerpColor(behind, yellow, 0.3)), 0, more < 0.5);
        }
      }

      // The hill itself, with the path on top
      const shape = (drop: number) => (c: Ctx) => {
        const n = Math.ceil(reach * 2 * 6);
        for (let i = 0; i <= n; i++) {
          const x = -reach + (i / n) * reach * 2;
          c.lineTo(x, ground(x) + drop);
        }
      };
      pen.form(hill, (c) => {
        shape(-0.02)(c);
        c.lineTo(reach, halfY + 1.6);
        c.lineTo(-reach, halfY + 1.6);
        c.closePath();
      });
      pen.stroke(lerpColor(hill, warm, 0.2), 0.12, shape(0.06));
      pen.stroke(lerpColor(hill, warm, 0.3), 0.016, shape(0.13));
      for (let col = from * 2; col <= to * 2; col++) {
        const [a, b, c, d] = rolls(cellAt(row, col, 1), 4);
        const x = shift + ((col + a) * across) / 2;
        const y = ground(x) + 0.24 + b * (down - 0.75);
        if (c < 0.62) for (const s of [-1, 0, 1]) pen.line(lerpColor(hill, near(look, 130, 0.5), 0.4), 0.018, [x + s * 0.02, y], [x + s * 0.045, y - 0.06 - (s ? 0 : 0.02)]);
        else if (d < glow) {
          pen.disc(withAlpha(warm, 0.2), x, y, 0.05);
          pen.disc(yellow, x, y, 0.015);
        }
      }

      const spots: [number, number, number][] = [];
      const people: (() => void)[] = [];
      const walkOf = (col: number, sway: number): Walk => {
        const hang = (k: number, px: number, py: number, scale = 1) => {
          const s = size * scale;
          pen.at(px, py, s, (p) => {
            p.line(light(look, wood, 0.4), 0.03 / Math.max(0.6, scale), [0, 0], [0, 0.2]);
            LANTERNS[wrap(k, LANTERNS.length)](p, paperOf(k * 3 + col + row));
          }, sway * 0.2, facing < 0 && [3, 6].includes(wrap(k, LANTERNS.length)), 0.028 / Math.sqrt(scale));
        };
        return {
          pen,
          look,
          size,
          paints,
          wood,
          warm,
          who: (k, more = {}) => {
            const own = crowdAt(row, col, k);
            const wear = wearOf(look, own, hill, paints);
            const [a, b, c] = rolls(own, 3);
            const top = distinct(wear.skin, [pick(paints, a), ...paints, pale], 85);
            const trim = distinct(top, [pick(papers, b), pale, ...paints], 100);
            const made: Wear = { ...wear, hair: more.child ? distinct(wear.skin, [pick(look.hairs.slice(0, 3), a), ink, pale], 45) : wear.hair, top, trim, low: distinct(top, [lerpColor(hill, pale, 0.42), toned(look, paints[1 % paints.length], 0.36), pale], 60), shoe: lerpColor(hill, pale, 0.24), hat: pick(['bobble', 'bobble', 'hood', 'cap', 'scarf', 'none'], c), sleeve: 0.95, legs: 'trousers', cloth: wear.cloth, moustache: more.child ? false : wear.moustache, ...Object.fromEntries(Object.entries(more).filter(([, value]) => value !== undefined)) };
            return { ...made, hatColor: made.hat === 'hood' ? top : distinct(made.hair, [pick(paints, b), ...papers], 80) };
          },
          person: (px, wear, pose, extra = {}, tall = 1, mirror = false) => {
            pen.disc(withAlpha(ink, 0.4), px, 0.015, 0.17 * tall, 0.028);
            pen.at(px, 0, TALL * tall, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.017);
          },
          paper: paperOf,
          carry: (k, px, py, out, up, scale = 1) => {
            const tip: Dot = [px + out, py - up];
            pen.rod(wood, 0.024, [[px - out * 0.4, py + up * 0.36], tip]);
            hang(k, tip[0] - 0.01, tip[1] + 0.01, scale);
          },
          hang,
        };
      };
      for (let col = from; col <= to; col++) {
        const [there, dx, serial, sway, tiny, guest] = rolls(cellAt(row, col, 2), 6);
        const x = shift + (col + (dx - 0.5) * 0.12) * across;
        const y = ground(x) + 0.05;
        const walk = walkOf(col, sway - 0.5);
        const k = Math.floor(serial * 24);
        if (there < walkers + 0.08) {
          const group = groupAt(row, col);
          for (const [lx, ly, lr] of (group.lights ?? ahead)(size)) spots.push([x + facing * lx, y + ly, lr]);
          people.push(() => pen.at(x, y, 1, () => group.draw(walk, k), 0, facing < 0));
        }
        // Small ones walk below
        const px = x + across * 0.4;
        const py = ground(px) + 0.33 + guest * 0.12;
        if (tiny < walkers * 0.42) people.push(() => {
          pen.disc(withAlpha(warm, 0.14 + glow * 0.12), px + facing * 0.12, py - 0.08, 0.12);
          pen.at(px, py, 0.26, (p) => {
            if (guest < 0.6) hedgehog(p, lerpColor(near(look, 26, 0.4), pale, 0.1), light(look, wood, 0.55));
            else {
              p.limb(near(look, 90, 0.5), [[-0.5, -0.04], [0, -0.06], [0.36, -0.08], [0.46, -0.34]], [0.03, 0.09, 0.09, 0.07]);
              p.ball(paints[k % paints.length], -0.02, -0.3, 0.27);
              p.stroke(light(look, paints[k % paints.length], 0.5), 0.05, (c) => { for (let i = 0; i < 26; i++) c.lineTo(...polar(0.22 * (1 - i / 28), 0.6 + i * 0.36, -0.02, -0.3)); });
              for (const d of [0.38, 0.54]) p.line(near(look, 90, 0.5), 0.04, [0.46, -0.36], [d, -0.54]);
            }
            p.rod(wood, 0.05, [[0.34, -0.12], [0.62, -0.62]]);
            p.ball(yellow, 0.62, -0.46, 0.13, 0.15);
          }, 0, facing < 0, 0.036);
        });
      }
      // One light for the whole row, in flat steps that do not add up
      for (const [part, alpha] of [[1.26, 0.07], [0.92, 0.12], [0.58, 0.24]]) {
        ctx.fillStyle = withAlpha(warm, alpha * (0.5 + glow * 0.75));
        ctx.beginPath();
        for (const [lx, ly, lr] of spots) {
          const radius = lr * part * (0.6 + glow * 0.55);
          ctx.moveTo(lx + radius, ly);
          ctx.arc(lx, ly, radius, 0, TAU);
        }
        ctx.fill();
      }
      for (const draw of people) draw();
    }
    ctx.restore();
  },
};
