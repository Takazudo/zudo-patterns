import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plotSize', label: 'Plot Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crops', label: 'Crops', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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
  straw(pen: Pen, color: string, front: boolean) {
    const { look } = pen;
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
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

// ── The ground, seen from above at a slant ─────────

/** How far a step to the back goes to the right, and how much of it is left */
const SLANT = 0.3;
const FLAT = 0.86;
const onGround = (u: number, v: number): Dot => [u - v * SLANT, v * FLAT];

const field = (u0: number, v0: number, u1: number, v1: number): Dot[] => [onGround(u0, v0), onGround(u1, v0), onGround(u1, v1), onGround(u0, v1)];

interface Garden {
  look: Look;
  green: string;
  lime: string;
  moss: string;
  red: string;
  orange: string;
  yellow: string;
  purple: string;
  pink: string;
  white: string;
  wood: string;
  soil: string;
  shade: string;
  paints: readonly string[];
}

// ── Crops, one unit wide, rooted at y = 0 ─────────

interface Crop {
  /** Space from plant to plant, and size */
  step: number;
  size: number;
  draw: (pen: Pen, g: Garden, i: number) => void;
}

const leafy = (pen: Pen, color: string, x: number, y: number, r: number, lobes: number, frill = 0.2, squash = 0.8) =>
  pen.form(color, (c) => {
    for (let i = 0; i < lobes; i++) {
      const [a, b] = [(i / lobes) * TAU, ((i + 1) / lobes) * TAU];
      const [sx, sy] = polar(r, a);
      const [mx, my] = polar(r * (1 + frill * 2), (a + b) / 2);
      const [ex, ey] = polar(r, b);
      if (!i) c.moveTo(x + sx, y + sy * squash);
      c.quadraticCurveTo(x + mx, y + my * squash, x + ex, y + ey * squash);
    }
    c.closePath();
  });

function head(pen: Pen, outer: string, inner: string, core: string) {
  leafy(pen, outer, 0, -0.3, 0.4, 7, 0.18);
  for (let i = 0; i < 7; i++) pen.line(light(pen.look, outer, 0.4), 0.03, polar(0.2, (i / 7) * TAU + 0.45, 0, -0.3), polar(0.4, (i / 7) * TAU + 0.45, 0, -0.3));
  leafy(pen, inner, 0, -0.38, 0.24, 5, 0.18);
  pen.ball(core, 0.01, -0.42, 0.15, 0.13);
}

function sword(pen: Pen, color: string, x: number, tipX: number, tipY: number, w: number, bend = 0.5) {
  pen.form(color, (c) => {
    c.moveTo(x - w / 2, 0);
    c.quadraticCurveTo(x - w / 2, tipY * bend * 1.5, tipX, tipY);
    c.quadraticCurveTo(x + w / 2 + (tipX - x) * 0.3, tipY * bend * 1.1, x + w / 2, 0);
    c.closePath();
  });
}

function pumpkin(pen: Pen, skin: string, stem: string, w = 1, h = 0.72) {
  const { look } = pen;
  pen.limb(stem, [[0, -h * 0.92], [0.02, -h * 1.08], [0.1, -h * 1.2]], [0.07, 0.05, 0.055]);
  for (const [x, r] of [[-0.3, 0.2], [0.3, 0.2], [-0.16, 0.22], [0.16, 0.22], [0, 0.2]]) pen.ball(x > 0.2 ? deep(look, skin, 0.16) : skin, x * w, -h / 2, r * w, (h / 2) * (1 - Math.abs(x) * 0.42));
  pen.curve(light(look, skin, 0.5), 0.04, [[-0.33 * w, -h * 0.72], [-0.39 * w, -h * 0.52], [-0.36 * w, -h * 0.34]]);
}

const CROPS: readonly Crop[] = [
  { step: 0.27, size: 0.3, draw: (pen, g) => head(pen, g.green, g.lime, light(g.look, g.lime, 0.4)) }, // cabbage
  { step: 0.17, size: 0.28, draw: (pen, g) => { // carrots
    for (let i = 0; i < 5; i++) {
      const [x, y] = [-0.36 + i * 0.18, -0.92 + Math.abs(i - 2) * 0.12];
      pen.curve(g.green, 0.06, [[0, -0.14], [x * 0.5, y * 0.7], [x, y]]);
      for (const t of [0.5, 0.7, 0.9]) for (const s of [-1, 1]) pen.line(g.green, 0.05, [x * t * 0.9, y * t - 0.05], [x * t * 0.9 + s * 0.12, y * t - 0.17]);
    }
    pen.form(g.orange, (c) => {
      c.moveTo(-0.17, 0);
      c.bezierCurveTo(-0.2, -0.26, 0.2, -0.26, 0.17, 0);
      c.closePath();
    });
  } },
  { step: 0.18, size: 0.34, draw: (pen, g) => { // leeks
    for (const [tx, ty] of [[-0.42, -0.62], [0.42, -0.66], [-0.24, -0.98], [0.26, -1.0], [0, -1.12]]) sword(pen, ty < -0.9 ? g.green : g.moss, 0, tx, ty, 0.2, 0.62);
    pen.box(g.white, -0.1, -0.36, 0.2, 0.36, 0.04);
  } },
  { step: 0.27, size: 0.42, draw: (pen, g, i) => { // tomatoes on a stick
    pen.rod(g.wood, 0.05, [[0, 0], [0, -1.22]]);
    leafy(pen, g.green, 0, -0.62, 0.32, 8, 0.24, 1.35);
    for (const [x, y] of [[-0.18, -0.36], [0.2, -0.46], [-0.1, -0.72], [0.16, -0.9], [0.02, -0.28]]) pen.ball((i * 3 + Math.round(y * 10)) % 4 ? g.red : g.yellow, x, y, 0.115);
  } },
  { step: 0.36, size: 0.5, draw: (pen, g) => { // beans
    for (const x of [-0.32, 0.32, 0.02]) pen.rod(g.wood, 0.04, [[x, 0], [-x * 0.22, -1.34]]);
    for (const [x, y, r] of [[-0.2, -0.24, 0.17], [0.22, -0.3, 0.17], [-0.1, -0.56, 0.17], [0.14, -0.7, 0.15], [-0.03, -0.96, 0.14]]) leafy(pen, y < -0.5 ? g.green : g.moss, x, y, r, 5, 0.3, 0.9);
    for (const [x, y] of [[-0.05, -0.36], [0.05, -0.76], [-0.18, -0.68]]) pen.limb(g.lime, [[x, y], [x + 0.02, y + 0.13], [x - 0.01, y + 0.24]], [0.03, 0.035, 0.015]);
    for (const [x, y] of [[0.28, -0.5], [-0.12, -0.82]]) pen.disc(g.red, x, y, 0.05);
  } },
  { step: 0.3, size: 0.4, draw: (pen, g, i) => { // sunflowers
    pen.rod(g.green, 0.06, [[0, 0], [0.03, -0.6], [0, -1.2]]);
    for (const s of [-1, 1]) pen.form(g.green, (c) => {
      c.moveTo(0, -0.3 - (s > 0 ? 0.2 : 0));
      c.quadraticCurveTo(s * 0.2, -0.8, s * 0.42, -0.6);
      c.quadraticCurveTo(s * 0.3, -0.36, 0, -0.3 - (s > 0 ? 0.2 : 0));
    });
    pen.at(0, -1.3 - (i % 3) * 0.09, 1, (p) => {
      leafy(p, g.yellow, 0, 0, 0.29, 11, 0.22, 1);
      p.ball(deep(g.look, g.wood, 0.3), 0, 0, 0.18);
      for (let k = 0; k < 6; k++) p.disc(g.yellow, ...polar(0.1, (k / 6) * TAU), 0.02);
    });
  } },
  { step: 0.24, size: 0.27, draw: (pen, g) => { // lettuce
    leafy(pen, g.lime, 0, -0.28, 0.38, 10, 0.2, 0.75);
    leafy(pen, light(g.look, g.lime, 0.3), 0, -0.36, 0.25, 8, 0.22, 0.75);
    leafy(pen, light(g.look, g.lime, 0.6), 0, -0.42, 0.11, 6, 0.24, 0.8);
  } },
  { step: 0.21, size: 0.32, draw: (pen, g) => { // beetroot
    for (const [x, y, t] of [[-0.3, -0.7, -0.5], [0.3, -0.72, 0.5], [0, -0.9, 0]]) {
      pen.line(g.purple, 0.06, [0, -0.2], [x, y + 0.1]);
      pen.ball(g.moss, x, y, 0.16, 0.26, t);
      pen.line(g.purple, 0.035, [x * 0.8, y + 0.16], [x * 1.12, y - 0.14]);
    }
    pen.ball(g.purple, 0, -0.14, 0.22, 0.2);
  } },
  { step: 0.25, size: 0.46, draw: (pen, g) => { // corn
    pen.rod(g.green, 0.07, [[0, 0], [0, -1.25]]);
    for (const [y, s] of [[-0.2, -1], [-0.42, 1], [-0.66, -1], [-0.86, 1]]) pen.form(g.green, (c) => {
      c.moveTo(0, y);
      c.quadraticCurveTo(s * 0.26, y - 0.46, s * 0.5, y - 0.06);
      c.quadraticCurveTo(s * 0.24, y - 0.24, 0, y + 0.12);
    });
    for (const [x, y, t] of [[0.12, -0.52, 0.3], [-0.11, -0.78, -0.3]]) {
      pen.ball(g.yellow, x, y, 0.1, 0.22, t);
      pen.line(g.orange, 0.025, [x + t * 0.4, y - 0.18], [x + t * 0.75, y - 0.3]);
    }
    for (const x of [-0.12, 0, 0.12]) pen.line(light(g.look, g.wood, 0.4), 0.035, [0, -1.22], [x, -1.44]);
  } },
  { step: 0.25, size: 0.3, draw: (pen, g) => { // strawberries
    leafy(pen, g.moss, 0, -0.32, 0.36, 8, 0.24, 0.72);
    leafy(pen, g.green, 0.02, -0.42, 0.2, 6, 0.3, 0.72);
    for (const [x, y] of [[-0.3, -0.12], [0.28, -0.14], [0.02, -0.06], [-0.12, -0.36]]) {
      pen.form(g.red, (c) => {
        c.moveTo(x - 0.1, y - 0.08);
        c.quadraticCurveTo(x, y - 0.16, x + 0.1, y - 0.08);
        c.quadraticCurveTo(x + 0.08, y + 0.06, x, y + 0.12);
        c.quadraticCurveTo(x - 0.08, y + 0.06, x - 0.1, y - 0.08);
      });
      pen.disc(g.lime, x, y - 0.1, 0.07, 0.03);
    }
    pen.disc(g.white, 0.16, -0.46, 0.07);
    pen.disc(g.yellow, 0.16, -0.46, 0.03);
  } },
  { step: 0.26, size: 0.32, draw: (pen, g) => { // potatoes in blossom
    pen.ball(light(g.look, g.soil, 0.14), 0, -0.04, 0.46, 0.14);
    leafy(pen, g.moss, 0, -0.4, 0.34, 9, 0.24, 0.8);
    for (const [x, y] of [[-0.16, -0.5], [0.18, -0.42], [0.04, -0.68]]) {
      leafy(pen, g.white, x, y, 0.06, 5, 0.6, 0.9);
      pen.disc(g.yellow, x, y, 0.035);
    }
    pen.ball(light(g.look, g.wood, 0.45), -0.26, -0.02, 0.12, 0.085, 0.3);
    pen.ball(light(g.look, g.wood, 0.45), 0.2, 0.02, 0.1, 0.08, -0.2);
  } },
  { step: 0.17, size: 0.27, draw: (pen, g, i) => { // onions
    for (const [x, y] of [[-0.3, -0.86], [0.02, -1.1], [0.32, -0.8]]) pen.limb(g.lime, [[0, -0.26], [x * 0.4, y * 0.7], [x, y]], [0.06, 0.055, 0.012]);
    pen.ball(i % 2 ? g.purple : light(g.look, g.orange, 0.35), 0, -0.16, 0.24, 0.2);
    pen.arc(light(g.look, g.white, 0.3), 0.025, 0.03, -0.16, 0.14, 2.4, 3.9);
  } },
  { step: 0.2, size: 0.36, draw: (pen, g, i) => { // flowers for cutting
    for (const [x, y] of [[-0.2, -0.7], [0.18, -0.92]]) {
      pen.line(g.green, 0.05, [0, 0], [x, y]);
      pen.ball(g.green, x * 0.8, y * 0.5, 0.13, 0.05, x > 0 ? -0.6 : 0.6);
      const petal = pick([g.pink, g.red, g.yellow, g.white, g.purple], ((i * 2 + (x > 0 ? 1 : 0)) % 5) / 5);
      leafy(pen, petal, x, y, 0.15, 7, 0.24, 1);
      pen.disc(petal === g.yellow ? g.orange : g.yellow, x, y, 0.07);
    }
  } },
  { step: 0.34, size: 0.42, draw: (pen, g) => { // artichokes
    for (const [tx, ty] of [[-0.5, -0.4], [0.5, -0.42], [-0.32, -0.62], [0.34, -0.64]]) sword(pen, light(g.look, g.moss, 0.2), 0, tx, ty, 0.24, 0.7);
    pen.rod(g.green, 0.07, [[0, 0], [0, -0.7]]);
    pen.ball(g.green, 0, -0.84, 0.2, 0.2);
    for (const [x, y] of [[-0.1, -0.74], [0.1, -0.74], [0, -0.82], [-0.12, -0.92], [0.12, -0.92]]) pen.stroke(deep(g.look, g.green, 0.4), 0.025, (c) => c.arc(x, y, 0.08, Math.PI * 1.1, Math.PI * 1.9));
    for (const x of [-0.14, -0.05, 0.05, 0.14]) pen.line(g.purple, 0.06, [x * 0.5, -0.98], [x, -1.14]);
  } },
  { step: 0.25, size: 0.36, draw: (pen, g, i) => { // chard with stems in all colours
    for (const [x, y, k] of [[-0.3, -0.6, 0], [0.3, -0.64, 1], [0, -0.82, 2]]) {
      const stem = [g.red, g.yellow, g.pink, g.white][(i + k) % 4];
      pen.ball(k === 2 ? g.green : g.moss, x, y, 0.2, 0.32, x * 0.9);
      pen.limb(stem, [[x * 0.1, 0], [x * 0.6, y * 0.6], [x * 1.15, y - 0.16]], [0.06, 0.045, 0.015]);
    }
  } },
  { step: 0.42, size: 0.36, draw: (pen, g, i) => { // pumpkins
    pen.curve(g.green, 0.045, [[-0.6, -0.04], [-0.3, -0.1], [0, -0.04], [0.5, -0.1]]);
    leafy(pen, g.green, -0.44, -0.2, 0.2, 5, 0.24, 0.8);
    pen.at(0.08, 0, 0.86 + (i % 3) * 0.1, (p) => pumpkin(p, g.orange, g.moss));
    leafy(pen, g.moss, 0.48, -0.1, 0.15, 5, 0.24, 0.8);
  } },
];
const TALL_CROPS = [5, 8, 4, 3] as const;

// ── Fences ─────────

type Edge = (pen: Pen, g: Garden, color: string, from: Dot, to: Dot) => void;

/** Things in a row from one place to another, about `step` apart */
function along([x0, y0]: Dot, [x1, y1]: Dot, step: number, draw: (x: number, y: number, i: number, n: number) => void) {
  const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / step));
  for (let i = 0; i <= n; i++) draw(mix(x0, x1, i / n), mix(y0, y1, i / n), i, n);
}

const EDGES: readonly Edge[] = [
  (pen, g, color, from, to) => { // Pickets
    for (const h of [0.05, 0.12]) pen.rod(deep(g.look, color, 0.12), 0.02, [[from[0], from[1] - h], [to[0], to[1] - h]]);
    along(from, to, 0.085, (x, y) => pen.poly(color, [[x - 0.025, y], [x - 0.025, y - 0.14], [x, y - 0.175], [x + 0.025, y - 0.14], [x + 0.025, y]]));
  },
  (pen, g, _color, from, to) => { // A hedge
    const steep = Math.abs(to[1] - from[1]) > 0.1;
    pen.form(g.moss, (c) => {
      c.moveTo(from[0] - 0.05, from[1]);
      along(from, to, 0.12, (x, y, i, n) => c.lineTo(x + (i === 0 ? -0.05 : i === n ? 0.05 : 0), y - 0.17 - (i % 2) * 0.018));
      c.lineTo(to[0] + 0.05, to[1]);
      c.closePath();
    });
    along(from, to, steep ? 0.16 : 0.13, (x, y, i) => {
      pen.arc(light(g.look, g.moss, 0.24), 0.014, x, y - 0.06 - (i % 3) * 0.03, 0.028, Math.PI, TAU);
      if (i % 4 === 1) pen.disc(g.pink, x + 0.03, y - 0.09, 0.016);
    });
  },
  (pen, g, color, from, to) => { // Wire on posts
    for (const h of [0.05, 0.1, 0.15]) pen.line(lerpColor(g.look.ink, g.look.pale, g.look.night ? 0.6 : 0.4), 0.01, [from[0], from[1] - h], [to[0], to[1] - h]);
    along(from, to, 0.32, (x, y) => pen.box(color, x - 0.022, y - 0.19, 0.044, 0.19, 0.01));
  },
  (pen, g, _color, from, to) => { // A dry stone wall
    const stone = lerpColor(g.look.ink, g.look.pale, 0.6);
    along(from, to, 0.12, (x, y, i) => pen.ball(i % 3 ? stone : light(g.look, stone, 0.3), x, y - 0.045, 0.065, 0.045));
    along(from, to, 0.12, (x, y, i, n) => i < n && pen.ball(i % 2 ? stone : deep(g.look, stone, 0.16), x + (to[0] - from[0]) / n / 2, y - 0.11, 0.06, 0.04));
  },
  (pen, g, color, from, to) => { // Boards, one of them loose
    along(from, to, 0.2, (x, y, i, n) => {
      if (i === n) return;
      const [ex, ey]: Dot = [x + ((to[0] - from[0]) / n) * 0.96, y + ((to[1] - from[1]) / n) * 0.96];
      const drop = i % 4 === 2 ? 0.035 : 0;
      pen.poly(i % 2 ? color : light(g.look, color, 0.16), [[x, y], [x, y - 0.15], [ex, ey - 0.15 + drop], [ex, ey]]);
    });
  },
];

// ── Small states ─────────

const TALL = 0.68;
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' };
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.5], [-0.1, -0.44]], feet: [[-0.13, 0], [0.13, 0]], face: 1, mood: 'smile' };
const KNEEL: Pose = { hip: [-0.08, -0.17], neck: [0.04, -0.46], hands: [[0.28, -0.18], [0.2, -0.12]], feet: [[-0.2, -0.03], [-0.22, -0.02]], knees: [[0.12, -0.06], [0.1, -0.05]], face: 1, mood: 'calm' };
const SEATED: Pose = { hip: [0, -0.3], neck: [-0.03, -0.62], hands: [[0.14, -0.4], [0.1, -0.38]], feet: [[0.3, 0], [0.24, 0]], face: 1, mood: 'smile' };

interface State {
  pen: Pen;
  g: Garden;
  who: (k: number, more?: Partial<Wear>) => Wear;
  person: (spot: Dot, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean, size?: number) => void;
  /** A place in the state: across from -0.4 to 0.4, and from the back (0) to the front (1) */
  at: (across: number, front: number) => Dot;
  shadow: (spot: Dot, w: number, h?: number) => void;
}

function gnome(pen: Pen, coat: string, hat: string, g: Garden, skin: string) {
  for (const s of [-1, 1]) pen.ball(deep(g.look, g.wood, 0.3), s * 0.13, -0.04, 0.13, 0.06);
  pen.blob(coat, [[-0.24, -0.08], [-0.27, -0.3], [-0.16, -0.5], [0.16, -0.5], [0.27, -0.3], [0.24, -0.08]]);
  pen.line(deep(g.look, coat, 0.5), 0.05, [-0.25, -0.2], [0.25, -0.2]);
  pen.disc(g.yellow, 0, -0.2, 0.045);
  pen.ball(skin, 0, -0.52, 0.18, 0.15);
  pen.form(g.white, (c) => {
    c.moveTo(-0.19, -0.54);
    c.quadraticCurveTo(-0.18, -0.24, 0, -0.18);
    c.quadraticCurveTo(0.18, -0.24, 0.19, -0.54);
    c.quadraticCurveTo(0, -0.42, -0.19, -0.54);
  });
  pen.form(hat, (c) => {
    c.moveTo(-0.22, -0.56);
    c.quadraticCurveTo(-0.1, -0.9, 0.05, -1);
    c.quadraticCurveTo(0.14, -0.8, 0.22, -0.56);
    c.quadraticCurveTo(0, -0.66, -0.22, -0.56);
  });
  pen.ball(skin, 0, -0.51, 0.055, 0.05);
}

function wateringCan(pen: Pen, color: string) {
  pen.stroke(deep(pen.look, color, 0.1), 0.02, (c) => c.arc(-0.01, -0.1, 0.075, Math.PI, TAU));
  pen.limb(color, [[0.06, -0.03], [0.14, -0.07], [0.19, -0.13]], [0.02, 0.013, 0.012]);
  pen.facet(color, [0.17, -0.16], [0.225, -0.13], [0.2, -0.1]);
  pen.box(color, -0.075, -0.1, 0.15, 0.13, 0.015);
  pen.line(light(pen.look, color, 0.4), 0.014, [-0.075, -0.05], [0.075, -0.05]);
}

function barrow(pen: Pen, color: string, g: Garden, load: (pen: Pen) => void) {
  load(pen);
  pen.rod(g.wood, 0.02, [[-0.32, -0.2], [0.02, -0.12], [0.2, -0.06]]);
  pen.poly(color, [[-0.18, -0.26], [0.24, -0.24], [0.14, -0.09], [-0.1, -0.1]]);
  pen.rod(g.wood, 0.018, [[-0.08, -0.12], [-0.1, 0]]);
  pen.ball(deep(g.look, g.wood, 0.4), 0.2, -0.055, 0.055);
  pen.disc(g.white, 0.2, -0.055, 0.018);
}

function shed(pen: Pen, wall: string, roof: string, g: Garden, w = 0.6, open = false) {
  const { look } = g;
  const h = 0.42;
  pen.poly(deep(look, wall, 0.24), [[w / 2, 0], [w / 2 + 0.16, -0.12], [w / 2 + 0.16, -h - 0.08], [w / 2, -h]]);
  pen.poly(wall, [[-w / 2, 0], [-w / 2, -h], [0, -h - 0.17], [w / 2, -h], [w / 2, 0]]);
  for (let x = -w / 2 + 0.075; x < w / 2; x += 0.075) pen.line(deep(look, wall, 0.2), 0.01, [x, 0], [x, -h - 0.17 * (1 - Math.abs(x) / (w / 2))]);
  pen.poly(deep(look, roof, 0.16), [[0, -h - 0.21], [0.18, -h - 0.33], [w / 2 + 0.22, -h - 0.1], [w / 2 + 0.05, -h + 0.02]]);
  pen.poly(roof, [[-w / 2 - 0.06, -h + 0.03], [0, -h - 0.21], [w / 2 + 0.06, -h + 0.03], [w / 2 + 0.03, -h + 0.07], [0, -h - 0.13], [-w / 2 - 0.03, -h + 0.07]]);
  const door = distinct(wall, [light(look, wall, 0.4), look.pale, deep(look, wall, 0.4)], 70);
  pen.box(open ? deep(look, wall, 0.65) : door, 0.02, -0.34, 0.2, 0.34, 0.01);
  if (!open) pen.disc(look.ink, 0.06, -0.17, 0.014);
  pen.box(near(look, 205, 0.76), -0.22, -0.33, 0.16, 0.15, 0.01);
  pen.facet(g.red, [-0.22, -0.33], [-0.14, -0.33], [-0.22, -0.23]);
  pen.facet(g.red, [-0.06, -0.33], [-0.14, -0.33], [-0.06, -0.23]);
  pen.box(g.wood, -0.24, -0.18, 0.2, 0.035, 0.01);
  for (const [i, x] of [-0.2, -0.14, -0.08].entries()) pen.disc([g.yellow, g.pink, g.yellow][i], x, -0.195, 0.022);
}

function barrel(pen: Pen, g: Garden) {
  pen.box(g.wood, -0.1, -0.24, 0.2, 0.24, [0.02, 0.02, 0.04, 0.04]);
  for (const y of [-0.19, -0.07]) pen.line(lerpColor(g.look.ink, g.look.pale, 0.4), 0.02, [-0.1, y], [0.1, y]);
  pen.ball(near(g.look, 205, 0.62), 0, -0.24, 0.1, 0.04);
}

/** Holds a long tool with both hands */
const tool = (g: Garden, kind: 'hoe' | 'fork' | 'spade' | 'rake') => (pen: Pen) => {
  const steel = lerpColor(g.look.ink, g.look.pale, 0.55);
  pen.rod(light(g.look, g.wood, 0.25), 0.022, [[-0.03, -0.26], [0.05, 0.44]]);
  if (kind === 'spade') pen.poly(steel, [[-0.02, 0.36], [0.12, 0.35], [0.11, 0.48], [0.055, 0.54], [0, 0.49]]);
  else if (kind === 'fork') for (const x of [-0.03, 0.05, 0.13]) pen.rod(steel, 0.012, [[0.05, 0.4], [x, 0.43], [x + 0.01, 0.54]], 0.006);
  else pen.poly(steel, [[-0.02, 0.42], [0.18, 0.41], [0.18, 0.45], [-0.02, 0.47]]);
};

const STATES: readonly ((state: State, k: number) => void)[] = [
  ({ pen, g, who, person, at, shadow }, k) => { // A gnome rules here
    const [x, y] = at(0.02, 0.3);
    const skin = who(k + 7).skin;
    shadow([x, y], 0.3);
    pen.box(light(g.look, g.wood, 0.2), x - 0.14, y - 0.2, 0.28, 0.2, 0.02);
    pen.ball(light(g.look, g.wood, 0.45), x, y - 0.2, 0.15, 0.045);
    pen.at(x, y - 0.19, 0.44, (p) => {
      gnome(p, g.paints[k % g.paints.length], g.red, g, skin);
      p.poly(g.yellow, [[-0.16, -0.68], [-0.2, -0.86], [-0.08, -0.76], [0.0, -0.92], [0.08, -0.76], [0.2, -0.86], [0.16, -0.68]]);
    }, 0, false, 0.026);
    for (const [i, [u, v]] of ([[-0.34, 0.62], [-0.13, 0.58], [-0.28, 0.92], [-0.05, 0.9]] as const).entries()) {
      const spot = at(u, v);
      shadow(spot, 0.09);
      pen.at(spot[0], spot[1], 0.24, (p) => gnome(p, g.paints[(k + i + 1) % g.paints.length], [g.purple, g.yellow, g.green, g.red][i], g, skin), 0, false, 0.036);
    }
    person(at(0.28, 0.96), who(k), { ...KNEEL, neck: [0.1, -0.42], hands: [[0.26, -0.34], [0.22, -0.28]], nod: 0.2, mood: 'shut' }, { held: [null, (p) => p.at(0.03, 0.02, 0.17, (q) => head(q, g.green, g.lime, g.lime), 0, false, 0.05)] }, true, 1.05);
  },
  ({ pen, g, who, person, at, shadow }, k) => { // Only pumpkins
    for (const [u, v, s] of [[-0.3, 0.14, 0.24], [0.3, 0.22, 0.28]]) {
      const [x, y] = at(u, v);
      pen.at(x, y, s, (p) => pumpkin(p, g.orange, g.moss), 0, u > 0, 0.04);
    }
    person(at(0.33, 0.62), who(k), { ...STAND, hands: [[-0.24, -0.56], [0.13, -0.46]], arms: [-1, -1], face: -1, mood: 'smile' });
    const [x, y] = at(-0.08, 0.8);
    shadow([x, y - 0.02], 0.44, 0.09);
    pen.at(x, y, 0.72, (p) => pumpkin(p, g.orange, g.moss, 1, 0.66), 0, false, 0.018);
    person([x - 0.05, y - 0.36], who(k + 1, { child: true }), { ...CROSSED, hands: [[-0.26, -0.72], [0.26, -0.72]], arms: [-1, -1], short: undefined, mood: 'laugh' }, {}, false, 0.9);
    for (const [u, v, s] of [[0.3, 1.0, 0.2], [-0.34, 1.02, 0.16]]) {
      const [px, py] = at(u, v);
      pen.at(px, py, s, (p) => pumpkin(p, light(g.look, g.orange, 0.2), g.moss), 0, false, 0.05);
    }
  },
  ({ pen, g, who, person, at, shadow }, k) => { // One has a throne
    const [x, y] = at(0, 0.62);
    shadow([x + 0.05, y], 0.4, 0.07);
    const velvet = g.paints[k % g.paints.length];
    for (const s of [-1, 1]) pen.box(g.yellow, x + s * 0.21 - 0.03, y - 0.86, 0.06, 0.86, 0.02);
    pen.form(g.yellow, (c) => {
      c.moveTo(x - 0.24, y - 0.72);
      c.quadraticCurveTo(x - 0.16, y - 0.98, x, y - 1.0);
      c.quadraticCurveTo(x + 0.16, y - 0.98, x + 0.24, y - 0.72);
      c.closePath();
    });
    for (const s of [-1, 1]) pen.ball(g.yellow, x + s * 0.21, y - 0.88, 0.045);
    pen.ball(g.red, x, y - 0.93, 0.035);
    pen.box(velvet, x - 0.17, y - 0.82, 0.34, 0.66, [0.12, 0.12, 0, 0]);
    pen.box(g.yellow, x - 0.24, y - 0.28, 0.48, 0.14, 0.02);
    person([x, y + 0.04], who(k + 1, { hat: 'none' }), { hip: [0, -0.4], neck: [0, -0.72], hands: [[-0.25, -0.5], [0.25, -0.5]], feet: [[-0.08, 0], [0.1, 0]], knees: [[-0.12, -0.26], [0.13, -0.26]], face: 0, mood: 'shut' }, {
      head: (p) => { for (let i = 0; i < 7; i++) p.ball([g.lime, g.green][i % 2], ...polar(0.98, Math.PI * (1.1 + i * 0.133)), 0.24, 0.13, Math.PI * (0.6 + i * 0.133)); },
      held: [tool(g, 'fork'), null],
    });
    for (const s of [-1, 1]) pen.box(g.yellow, x + s * 0.23 - 0.045, y - 0.36, 0.09, 0.05, 0.02);
    const [dx, dy] = at(0.3, 1);
    shadow([dx, dy], 0.12);
    pen.at(dx, dy, 0.26, (p) => smallDog(p, light(g.look, g.wood, 0.4), g.wood, g.red), 0, true, 0.04);
  },
  ({ pen, g, who, person, at, shadow }, k) => { // A pool for one leg
    const water = near(g.look, 205, 0.64);
    const [x, y] = at(0.12, 0.72);
    const canvas = g.paints[(k + 1) % g.paints.length];
    const [cx, cy] = at(-0.18, 0.62);
    shadow([cx, cy], 0.24);
    for (const [a, b] of [[[-0.18, 0], [0.12, -0.3]], [[0.14, 0], [-0.2, -0.56]]] as const) pen.rod(g.wood, 0.026, [[cx + a[0], cy + a[1]], [cx + b[0], cy + b[1]]]);
    pen.limb(canvas, [[cx - 0.2, cy - 0.56], [cx - 0.09, cy - 0.24], [cx + 0.12, cy - 0.27]], [0.025, 0.03, 0.025]);
    shadow([x, y], 0.26, 0.09);
    pen.ball(canvas, x, y - 0.03, 0.26, 0.11);
    pen.ball(light(g.look, canvas, 0.5), x, y - 0.08, 0.26, 0.11);
    pen.ball(water, x, y - 0.09, 0.2, 0.075);
    person([cx + 0.02, cy], who(k, { legs: 'shorts', sleeve: 0.4, hat: 'straw' }), { hip: [-0.02, -0.38], neck: [-0.16, -0.68], hands: [[0.06, -0.6], [-0.02, -0.44]], feet: [[0.42, 0.02], [0.3, -0.12]], knees: [[0.24, -0.42], [0.22, -0.4]], face: 1, nod: -0.2, mood: 'shut' }, {
      held: [(p) => {
        p.poly(g.orange, [[-0.035, -0.08], [0.035, -0.08], [0.025, 0.03], [-0.025, 0.03]]);
        p.line(g.red, 0.012, [0.01, -0.08], [0.04, -0.14]);
      }, null],
    });
    for (const s of [0, 1]) pen.arc(light(g.look, water, 0.7), 0.012, x + 0.06, y - 0.085, 0.05 + s * 0.05, 0.2, 2.4);
    pen.at(x + 0.13, y - 0.07, 0.13, (p) => smallBird(p, g.yellow, light(g.look, g.yellow, 0.4), g.orange, false), 0, true, 0.06);
    const [bx, by] = at(0.32, 0.2);
    shadow([bx, by], 0.12);
    pen.at(bx, by, 1, (p) => barrel(p, g));
  },
  ({ pen, g, who, person, at, shadow }, k) => { // The scarecrow has better clothes
    const [x, y] = at(-0.1, 0.6);
    const [coat, silk] = [distinct(g.lime, [g.paints[(k + 2) % g.paints.length], ...g.paints], 120), g.paints[(k + 3) % g.paints.length]];
    shadow([x, y], 0.24);
    pen.rod(g.wood, 0.034, [[x, y], [x, y - 0.8]]);
    pen.rod(g.wood, 0.03, [[x - 0.34, y - 0.62], [x + 0.34, y - 0.62]]);
    for (const s of [-1, 1]) {
      for (const d of [-0.04, 0, 0.04]) pen.line(g.yellow, 0.018, [x + s * 0.3, y - 0.62], [x + s * 0.39, y - 0.61 + d]);
      pen.limb(coat, [[x + s * 0.08, y - 0.63], [x + s * 0.3, y - 0.61]], [0.06, 0.06]);
      pen.poly(coat, [[x + s * 0.01, y - 0.4], [x + s * 0.14, y - 0.42], [x + s * 0.2, y - 0.14], [x + s * 0.06, y - 0.18]]);
    }
    pen.poly(coat, [[x - 0.12, y - 0.69], [x + 0.12, y - 0.69], [x + 0.14, y - 0.38], [x - 0.14, y - 0.38]]);
    pen.poly(g.white, [[x - 0.045, y - 0.69], [x + 0.045, y - 0.69], [x, y - 0.5]]);
    for (const s of [-1, 1]) pen.poly(silk, [[x, y - 0.68], [x + s * 0.07, y - 0.715], [x + s * 0.07, y - 0.645]]);
    pen.disc(g.yellow, x, y - 0.47, 0.014);
    leafy(pen, g.red, x - 0.09, y - 0.6, 0.026, 6, 0.3, 1);
    const sack = light(g.look, g.wood, 0.6);
    pen.ball(sack, x, y - 0.81, 0.115);
    for (const s of [-1, 1]) for (const d of [-1, 1]) pen.line(g.look.ink, 0.013, [x + s * 0.045 - 0.016, y - 0.83 - d * 0.016], [x + s * 0.045 + 0.016, y - 0.83 + d * 0.016]);
    pen.arc(g.look.ink, 0.013, x, y - 0.79, 0.05, 0.3, Math.PI - 0.3);
    const tall = lerpColor(g.look.ink, coat, 0.2);
    pen.box(tall, x - 0.08, y - 1.1, 0.16, 0.22, 0.01);
    pen.flat(silk, x - 0.08, y - 0.94, 0.16, 0.04);
    pen.ball(tall, x, y - 0.89, 0.15, 0.025);
    for (const [bx, by, m] of [[0.26, -0.67, 1], [-0.27, -0.67, 0], [0.02, -1.1, 0]]) pen.at(x + bx, y + by, 0.14, (p) => smallBird(p, g.paints[(k + m) % g.paints.length], g.white, g.orange), 0, m > 0, 0.06);
    person(at(0.28, 0.86), who(k, { hat: 'straw' }), { ...STAND, hands: [[0.1, -0.84], [0.13, -0.46]], arms: [-1, -1], face: -1, mood: 'open' }, {
      chest: (p) => {
        p.box(g.yellow, -0.05, 0.12, 0.07, 0.07, 0.005);
        for (const d of [0, 0.03, 0.06]) p.line(g.look.ink, 0.008, [-0.055 + d, 0.11], [-0.045 + d, 0.13]);
      },
    });
  },
  ({ pen, g, who, person, at, shadow }, k) => { // A shed, and somebody who works very hard
    const [x, y] = at(-0.06, 0.42);
    pen.facet(g.shade, [x + 0.3, y + 0.02], [x + 0.62, y - 0.04], [x + 0.62, y - 0.18], [x + 0.3, y - 0.2]);
    pen.at(x, y, 1, (p) => shed(p, g.paints[(k + 1) % g.paints.length], light(g.look, g.wood, 0.15), g, 0.58, k % 2 > 0));
    const [bx, by] = at(0.36, 0.6);
    shadow([bx, by], 0.12);
    pen.at(bx, by, 1, (p) => barrel(p, g));
    person(at(-0.14, 0.92), who(k, { hat: 'straw' }), { ...CROSSED, nod: 0.16, mood: 'sleep' }, {}, false, 1.1);
    const [cx, cy] = at(0.2, 1);
    pen.at(cx, cy, 0.28, (p) => sleepingCat(p, light(g.look, g.orange, 0.2), g.white), 0, false, 0.036);
  },
  ({ pen, g, who, person, at, shadow }, k) => { // The hedge has to be exactly as high as the law says
    const [x, y] = at(0, 0.44);
    shadow([x + 0.06, y + 0.01], 0.38, 0.07);
    pen.form(g.green, (c) => {
      c.moveTo(x - 0.34, y);
      for (let i = 0; i <= 10; i++) c.lineTo(x - 0.35 + i * 0.07, y - 0.5 - (i % 2) * 0.014);
      c.lineTo(x + 0.34, y);
      c.closePath();
    });
    for (let i = 0; i < 16; i++) pen.arc(light(g.look, g.green, 0.26), 0.014, x - 0.28 + (i % 6) * 0.11 + (Math.floor(i / 6) % 2) * 0.05, y - 0.1 - Math.floor(i / 6) * 0.15, 0.03, Math.PI, TAU);
    // The end of it is a swan
    pen.blob(g.green, [[x + 0.02, y - 0.49], [x - 0.02, y - 0.6], [x + 0.1, y - 0.64], [x + 0.24, y - 0.62], [x + 0.36, y - 0.74], [x + 0.33, y - 0.56], [x + 0.26, y - 0.49]]);
    pen.limb(g.green, [[x + 0.05, y - 0.54], [x - 0.04, y - 0.68], [x + 0.03, y - 0.8], [x - 0.01, y - 0.9]], [0.055, 0.036, 0.034, 0.03]);
    pen.poly(g.orange, [[x - 0.05, y - 0.94], [x - 0.17, y - 0.87], [x - 0.05, y - 0.86]]);
    pen.ball(g.green, x - 0.02, y - 0.9, 0.055);
    pen.disc(g.white, x - 0.035, y - 0.91, 0.013);
    person(at(-0.34, 0.74), who(k, { specs: g.paints[k % g.paints.length] }), { ...STAND, hands: [[-0.02, -0.92], [0.14, -0.42]], arms: [-1, 1], face: 1, mood: 'calm' });
    const [rx, ry] = at(-0.24, 0.72);
    for (let i = 0; i < 5; i++) pen.rod(i % 2 ? g.white : g.yellow, 0.026, [[rx + (i % 2) * 0.012, ry - i * 0.13], [rx + ((i + 1) % 2) * 0.012, ry - (i + 1) * 0.13]]);
    person(at(0.24, 0.92), who(k + 1), { ...STAND, hands: [[-0.2, -0.68], [0.12, -0.56]], face: -1, mood: 'open' });
  },
  ({ pen, g, who, person, at, shadow }, k) => { // Tomatoes live under glass
    const [x, y] = at(0, 0.5);
    const glass = withAlpha(near(g.look, 195, 0.8), 0.5);
    const frame = g.white;
    shadow([x + 0.1, y], 0.46, 0.08);
    pen.facet(light(g.look, g.lime, 0.4), [x - 0.38, y], [x - 0.38, y - 0.46], [x, y - 0.74], [x + 0.38, y - 0.46], [x + 0.38, y]);
    for (const dx of [-0.24, 0.25]) pen.at(x + dx, y, 0.42, (p) => CROPS[3].draw(p, g, k + Math.round(dx * 10)), 0, false, 0.028);
    person([x + 0.01, y], who(k), { ...STAND, hands: [[-0.17, -0.6], [0.17, -0.7]], mood: 'smile' });
    pen.facet(glass, [x - 0.38, y], [x - 0.38, y - 0.46], [x, y - 0.74], [x + 0.38, y - 0.46], [x + 0.38, y]);
    for (const [a, b] of [[[-0.38, 0], [-0.38, -0.46]], [[-0.38, -0.46], [0, -0.74]], [[0, -0.74], [0.38, -0.46]], [[0.38, -0.46], [0.38, 0]], [[-0.38, 0], [0.38, 0]], [[-0.38, -0.46], [0.38, -0.46]], [[-0.16, 0], [-0.16, -0.62]], [[0.16, 0], [0.16, -0.62]]] as const) pen.rod(frame, 0.024, [[x + a[0], y + a[1]], [x + b[0], y + b[1]]]);
    for (const dx of [-0.32, 0.22]) pen.line(withAlpha(g.white, 0.8), 0.018, [x + dx, y - 0.2], [x + dx + 0.08, y - 0.34]);
    const [cx, cy] = at(-0.24, 0.94);
    shadow([cx, cy], 0.1);
    pen.at(cx, cy, 1, (p) => {
      p.box(light(g.look, g.wood, 0.3), -0.13, -0.12, 0.26, 0.12, 0.01);
      for (const [i, dx] of [-0.08, 0, 0.08].entries()) p.ball(i === 1 ? g.yellow : g.red, dx, -0.13, 0.045);
      p.box(light(g.look, g.wood, 0.45), -0.14, -0.09, 0.28, 0.05, 0.01);
    });
  },
  ({ pen, g, who, person, at, shadow }, k) => { // Bees have their own rules
    for (const [i, u] of [-0.3, 0, 0.3].entries()) {
      const [x, y] = at(u, 0.26 + (i % 2) * 0.1);
      const color = g.paints[(k + i) % g.paints.length];
      shadow([x, y], 0.15);
      for (const s of [-1, 1]) pen.rod(g.wood, 0.02, [[x + s * 0.08, y], [x + s * 0.08, y - 0.06]]);
      pen.box(color, x - 0.12, y - 0.36, 0.24, 0.3, 0.01);
      pen.line(deep(g.look, color, 0.35), 0.014, [x - 0.12, y - 0.21], [x + 0.12, y - 0.21]);
      pen.flat(g.look.ink, x - 0.06, y - 0.115, 0.12, 0.025, 0.01);
      pen.box(light(g.look, color, 0.4), x - 0.145, y - 0.4, 0.29, 0.06, 0.012);
    }
    person(at(0.06, 0.92), who(k, { hat: 'veil', hatColor: g.white, legs: 'trousers', top: g.white, trim: g.yellow, cloth: 0 }), { ...STAND, hands: [[-0.2, -0.66], [0.2, -0.6]], mood: 'smile' }, {
      held: [null, (p) => {
        p.box(light(g.look, g.wood, 0.4), -0.07, -0.15, 0.17, 0.14, 0.008);
        for (const [a, b] of [[-0.035, -0.11], [0.02, -0.11], [0.065, -0.11], [-0.01, -0.065], [0.045, -0.065]]) p.disc(g.yellow, a, b, 0.024);
      }],
    });
    for (let i = 0; i < 7; i++) {
      const [x, y] = at((i % 2 ? 0.24 : -0.36) + ((i * 5) % 3) * 0.07, 0.56 + ((i * 3) % 7) * 0.07);
      pen.at(x, y - 0.34, 0.05, (p) => {
        for (const s of [-0.2, 0.25]) p.disc(withAlpha(g.white, 0.85), s, -0.45, 0.26, 0.4, s);
        p.ball(g.yellow, 0, 0, 0.55, 0.38);
        for (const d of [-0.12, 0.2]) p.line(g.look.ink, 0.15, [d, -0.3], [d, 0.3]);
      }, 0, i % 2 > 0, 0.1);
    }
  },
  ({ pen, g, who, person, at, shadow }, k) => { // The turnip does not want to
    const [x, y] = at(0.27, 0.62);
    pen.ball(light(g.look, g.soil, 0.12), x, y, 0.28, 0.09);
    const skin = lerpColor(g.white, g.purple, 0.25);
    for (const [tx, ty] of [[-0.24, -0.74], [0.1, -0.8], [0.22, -0.62], [-0.06, -0.86]]) pen.at(x, y - 0.24, 1, (p) => sword(p, ty < -0.75 ? g.green : g.moss, 0, tx, ty + 0.26, 0.09, 0.6));
    pen.form(g.purple, (c) => {
      c.moveTo(x - 0.22, y);
      c.bezierCurveTo(x - 0.27, y - 0.36, x + 0.27, y - 0.36, x + 0.22, y);
      c.quadraticCurveTo(x, y + 0.05, x - 0.22, y);
    });
    pen.clip((c) => c.rect(x - 0.3, y - 0.11, 0.6, 0.2), () => pen.form(skin, (c) => {
      c.moveTo(x - 0.22, y);
      c.bezierCurveTo(x - 0.27, y - 0.36, x + 0.27, y - 0.36, x + 0.22, y);
      c.quadraticCurveTo(x, y + 0.05, x - 0.22, y);
    }));
    const pull: Pose = { hip: [-0.1, -0.42], neck: [-0.17, -0.72], hands: [[0.2, -0.66], [0.18, -0.6]], feet: [[0.1, 0], [0.02, 0]], face: 1, mood: 'puff' };
    person(at(-0.36, 0.78), who(k + 1, { child: true }), { ...pull, hands: [[0.22, -0.62], [0.2, -0.56]] }, {}, false, 0.78);
    person(at(-0.08, 0.8), who(k), pull);
    const [mx, my] = at(0.24, 1);
    pen.at(mx, my, 0.2, (p) => {
      p.ball(light(g.look, g.soil, 0.18), 0, 0, 0.62, 0.24);
      p.ball(lerpColor(g.look.ink, g.look.pale, 0.24), 0, -0.24, 0.3, 0.34);
      p.ball(g.pink, 0, -0.3, 0.08, 0.06);
      for (const s of [-1, 1]) p.limb(g.pink, [[s * 0.24, -0.06], [s * 0.42, 0.02]], [0.08, 0.06]);
    }, 0, false, 0.05);
    void shadow;
  },
  ({ pen, g, who, person, at, shadow }, k) => { // Coffee is work as well
    const [x, y] = at(0, 0.66);
    const cloth = g.paints[(k + 2) % g.paints.length];
    shadow([x + 0.06, y + 0.02], 0.5, 0.1);
    pen.rod(g.white, 0.024, [[x, y - 0.2], [x, y - 1.0]]);
    person([x - 0.26, y], who(k), SEATED, {}, false, 1);
    person([x + 0.26, y], who(k + 1), { ...SEATED, hands: [[0.16, -0.56], [0.1, -0.38]], mood: 'laugh' }, { held: [(p) => p.box(g.white, -0.03, -0.045, 0.06, 0.06, 0.012), null] }, true, 1);
    pen.box(cloth, x - 0.16, y - 0.27, 0.32, 0.2, 0.01);
    pen.clip((c) => c.rect(x - 0.16, y - 0.27, 0.32, 0.2), () => weave(pen, 3, light(g.look, cloth, 0.7), cloth, [x - 0.16, y - 0.27, x + 0.16, y - 0.07], 0.08));
    pen.ball(light(g.look, cloth, 0.5), x, y - 0.27, 0.19, 0.05);
    pen.ball(g.orange, x - 0.03, y - 0.3, 0.07, 0.045);
    pen.disc(g.white, x + 0.09, y - 0.29, 0.03, 0.02);
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? g.white : cloth, (c) => {
      const [a, b] = [-0.44 + (i * 0.88) / 6, -0.44 + ((i + 1) * 0.88) / 6];
      c.moveTo(x, y - 1.1);
      c.quadraticCurveTo(x + a * 0.9, y - 1.06, x + a, y - 0.84);
      c.quadraticCurveTo(x + (a + b) / 2, y - 0.8, x + b, y - 0.84);
      c.quadraticCurveTo(x + b * 0.9, y - 1.06, x, y - 1.1);
    });
    pen.ball(g.red, x, y - 1.11, 0.025);
  },
  ({ pen, g, who, person, at, shadow }, k) => { // The favourite, watered by hand
    const [x, y] = at(0.2, 0.7);
    shadow([x, y], 0.1);
    pen.ball(light(g.look, g.soil, 0.15), x, y, 0.16, 0.06);
    pen.rod(g.green, 0.026, [[x, y], [x + 0.02, y - 0.16], [x, y - 0.3]]);
    for (const s of [-1, 1]) pen.ball(g.lime, x + s * 0.07, y - 0.18 - s * 0.03, 0.07, 0.035, s * -0.5);
    leafy(pen, g.pink, x, y - 0.36, 0.075, 7, 0.3, 1);
    pen.disc(g.yellow, x, y - 0.36, 0.04);
    for (const s of [-1, 1]) pen.poly(g.red, [[x, y - 0.1], [x + s * 0.07, y - 0.14], [x + s * 0.07, y - 0.06]]);
    const spot = at(-0.24, 0.72);
    person(spot, who(k), { ...STAND, neck: [0.05, -0.77], hands: [[0.3, -0.64], [0.26, -0.6]], face: 1, mood: 'smile' }, { held: [null, (p) => p.at(0, 0.09, 1.1, (q) => wateringCan(q, g.paints[(k + 1) % g.paints.length]), 0.3)] });
    for (let i = 0; i < 6; i++) pen.disc(near(g.look, 205, 0.6), x - 0.05 + (i % 3) * 0.035, y - 0.46 + Math.floor(i / 3) * 0.06 - (i % 3) * 0.02, 0.009, 0.018);
    person(at(0.32, 0.96), who(k + 2, { child: true }), { ...STAND, hands: [[-0.12, -0.7], [0.15, -0.46]], face: -1, mood: 'open' }, {}, false, 0.74);
  },
];

/** At work between the rows */
const WORK: readonly ((state: State, k: number, spot: Dot, mirror: boolean) => void)[] = [
  ({ person, who, g }, k, spot, mirror) => person(spot, who(k), KNEEL, { held: [(p) => p.at(0.02, 0, 0.2, (q) => CROPS[1].draw(q, g, 1), Math.PI * 0.9, false, 0.05), null] }, mirror, 1.06),
  ({ person, who, g }, k, spot, mirror) => person(spot, who(k), { ...STAND, neck: [0.04, -0.77], hands: [[0.2, -0.62], [0.14, -0.44]], face: 1, mood: 'calm' }, { held: [tool(g, k % 2 ? 'hoe' : 'rake'), null] }, mirror),
  ({ person, who, g }, k, spot, mirror) => person(spot, who(k), { ...WALK, hands: [[0.17, -0.52], [0.12, -0.5]] }, {
    held: [null, (p) => {
      for (const [i, x] of [-0.06, 0.03, 0.12].entries()) p.ball([g.orange, g.lime, g.red][(i + k) % 3], x, -0.07, 0.06);
      p.box(light(g.look, g.wood, 0.35), -0.12, -0.06, 0.3, 0.11, 0.02);
    }],
  }, mirror),
  ({ person, who, g }, k, spot, mirror) => person(spot, who(k), { ...STAND, neck: [0.03, -0.77], hands: [[0.24, -0.52], [0.18, -0.5]], face: 1 }, { held: [null, (p) => p.at(0.02, 0.09, 1, (q) => wateringCan(q, g.paints[k % g.paints.length]), 0.2)] }, mirror),
  ({ person, who, pen, g }, k, spot, mirror) => {
    const s = mirror ? -1 : 1;
    pen.at(spot[0] + s * 0.36, spot[1] + 0.03, 1.1, (p) => barrow(p, g.paints[k % g.paints.length], g, (q) => (k % 2 ? q.at(0.02, -0.18, 0.3, (r) => pumpkin(r, g.orange, g.moss), 0, false, 0.03) : q.at(0.0, -0.18, 0.3, (r) => smallDog(r, g.white, g.wood, g.red), 0, false, 0.036))), 0, mirror);
    person(spot, who(k), { ...WALK, hands: [[0.14, -0.4], [0.12, -0.38]] }, {}, mirror);
  },
];

// scheme-mode: semantic — bg for the paths, greens and warm foregrounds for the plots, all foregrounds for clothes and fences
export const allotmentPatchRows: PatternGenerator = {
  name: 'allotment-patch-rows',
  displayName: 'Allotment Patch Rows',
  description:
    'Garden plots seen from above, each of them a small state: one is ruled by a gnome, one grows only pumpkins, one has a throne and one a pool for one leg. Neighbours measure the hedge and a hedgehog knows all the gaps.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plotSize = getParam(options, paramDefs, 'plotSize');
    const crops = getParam(options, paramDefs, 'crops');
    const gardeners = getParam(options, paramDefs, 'gardeners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.28, 62);
    const [slideX, slideY] = rolls(forkRand(rand), 2);
    const deal = forkRand(rand);
    const stateAt = dealer(STATES, deal, 3);
    const workAt = dealer(WORK, deal, 3);
    const edgeAt = dealer(EDGES, deal, 3);
    const cropAt = dealer(CROPS.map((_, i) => i), deal, 3);
    const lineAt = forkPlaces(rand);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.72 * plotSize, 1.36 * plotSize];
    const [offU, offV] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const paints = colors.map((color) => toned(look, color, 0.52));
    const g: Garden = {
      look,
      green: near(look, 125, 0.5),
      lime: single ? near(look, 95, 0.68) : toned(look, lerpColor(near(look, 125, 0.6), near(look, 60, 0.75), 0.42), 0.68),
      moss: near(look, 140, 0.38),
      red: near(look, 5, 0.46),
      orange: single ? near(look, 25, 0.62) : toned(look, lerpColor(nearestHue(look.brights, 40), nearestHue(look.brights, 10), 0.4), 0.6),
      yellow: near(look, 48, 0.78),
      purple: near(look, 295, 0.42),
      pink: light(look, near(look, 345, 0.55), 0.3),
      white: pale,
      wood: near(look, 28, 0.42),
      soil: single ? toned(look, look.brights[0], night ? 0.2 : 0.4) : lerpColor(ink, near(look, 22, 0.44), night ? 0.34 : 0.62),
      shade: withAlpha(ink, night ? 0.42 : 0.24),
      paints,
    };
    const path = night ? lerpColor(bg, near(look, 40, 0.6), 0.26) : lerpColor(bg, near(look, 42, 0.7), single ? 0.1 : 0.34);
    const lawns = night
      ? [lerpColor(bg, g.green, 0.34), lerpColor(bg, g.lime, 0.3), lerpColor(bg, g.wood, 0.34)]
      : [lerpColor(bg, g.green, single ? 0.24 : 0.56), lerpColor(bg, g.lime, single ? 0.14 : 0.62), lerpColor(bg, g.wood, single ? 0.32 : 0.34), lerpColor(bg, g.lime, single ? 0.2 : 0.4)];
    const pebble = lerpColor(path, night ? pale : ink, 0.16);

    /** Where row and column lines run; no two gaps are the same */
    const lineV = (row: number) => offV + (row + (lineAt(row, 0)() - 0.5) * 0.16) * down;
    const lineU = (row: number, col: number) => offU + wrap(row, 2) * across * 0.5 + (col + (lineAt(row, col, 1)() - 0.5) * 0.42) * across;
    const [firstRow, lastRow] = [Math.floor((-halfY / FLAT - offV) / down) - 1, Math.ceil((halfY / FLAT + 0.9 - offV) / down) + 1];

    interface Plot {
      row: number;
      col: number;
      u0: number;
      u1: number;
      v0: number;
      v1: number;
      lawn: string;
      /** The state, on the left or on the right of the crops; 0 for a plot that has only crops */
      side: number;
      beds: { u0: number; u1: number; v: number; crop: number }[];
      serial: number;
    }
    const GAP = 0.13;
    const WIDE = 0.84;
    const PITCH = 0.27;
    const plotOf = (row: number, col: number): Plot => {
      const [u0, u1, v0, v1] = [lineU(row, col) + GAP, lineU(row, col + 1) - GAP, lineV(row) + GAP, lineV(row + 1) - GAP];
      const [ground, side, serial, there, full] = rolls(cellAt(row, col), 5);
      const hosted = there < gardeners + 0.12;
      const [left, right] = [u0 + 0.07, u1 - 0.07];
      const room = right - left - WIDE;
      const beds: Plot['beds'] = [];
      const lefty = side < 0.5;
      const count = Math.floor((v1 - v0 - 0.14) / PITCH);
      const [a, b] = [cropAt(row, col * 2), cropAt(row, col * 2 + 1)];
      const planted = cellAt(row, col, 5);
      for (let i = 0; i < count; i++) {
        const grows = planted() < crops + 0.12;
        const v = v1 - 0.1 - (count - 1 - i) * PITCH;
        const crop = grows ? (i < count / 2 ? a : b) : -1;
        if (!hosted) beds.push({ u0: left, u1: right, v, crop });
        else if (room > 0.24) beds.push({ u0: lefty ? left + WIDE + 0.03 : left, u1: lefty ? right : right - WIDE - 0.03, v, crop });
      }
      // A tall row behind a state that has no room beside it
      if (hosted && room <= 0.24) beds.push({ u0: left, u1: right, v: v0 + 0.16, crop: full < crops ? pick(TALL_CROPS, serial) : -1 });
      return { row, col, u0, u1, v0, v1, lawn: pick(lawns, ground), side: hosted ? (lefty ? -1 : 1) : 0, beds, serial: Math.floor(serial * 24) };
    };

    const rowsOf: Plot[][] = [];
    for (let row = firstRow; row <= lastRow; row++) {
      const [top, base] = [lineV(row), lineV(row + 1)];
      const shift = offU + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX + Math.min(top * SLANT, base * SLANT) - 0.6 - shift) / across) - 1;
      const to = Math.ceil((halfX + Math.max(top * SLANT, base * SLANT) + 0.6 - shift) / across) + 1;
      rowsOf.push(Array.from({ length: to - from + 1 }, (_, i) => plotOf(row, from + i)));
    }

    // First everything that lies flat
    pen.flat(path, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const plots of rowsOf) for (const plot of plots) {
      const { u0, u1, v0, v1, lawn, beds, row, col } = plot;
      const [x, y] = onGround((u0 + u1) / 2, (v0 + v1) / 2);
      if (Math.abs(x) > halfX + 1.9 || Math.abs(y) > halfY + 1.4) continue;
      const stones = cellAt(row, col, 6);
      for (let i = 0; i < 9; i++) {
        const [a, b, c] = rolls(stones, 3);
        const [px, py] = onGround(mix(u0, u1, a), v1 + GAP * (0.5 + b * 1.3));
        pen.disc(pebble, px, py, 0.018 + c * 0.02, 0.012 + c * 0.012);
      }
      pen.poly(lawn, field(u0, v0, u1, v1));
      const blade = lerpColor(lawn, night ? pale : g.moss, night ? 0.14 : 0.36);
      for (let i = 0; i < 12; i++) {
        const [a, b] = rolls(stones, 2);
        const [px, py] = onGround(mix(u0 + 0.08, u1 - 0.08, a), mix(v0 + 0.1, v1 - 0.05, b));
        for (const d of [-0.02, 0, 0.02]) pen.line(blade, 0.011, [px + d * 0.6, py], [px + d * 1.6, py - 0.035]);
      }
      for (const { u0: a, u1: b, v } of beds) {
        pen.poly(g.soil, field(a, v - 0.09, b, v + 0.09));
        pen.line(light(look, g.soil, night ? 0.1 : 0.2), 0.022, onGround(a + 0.05, v - 0.045), onGround(b - 0.05, v - 0.045));
      }
      // The low board at the front
      const [f0, f1] = [onGround(u0, v1), onGround(u1, v1)];
      pen.box(g.wood, f0[0], f0[1] - 0.035, f1[0] - f0[0], 0.045, 0.008);
    }

    // Then everything that stands, from the back to the front
    for (const plots of rowsOf) {
      for (const plot of plots) {
        const { u0, u1, v0, v1, row, col } = plot;
        const edge = edgeAt(row, col);
        const color = pick([pale, ...paints], cellAt(row, col, 7)());
        const [a, b, c, d] = field(u0, v0, u1, v1);
        edge(pen, g, color, a, b);
        edge(pen, g, color, a, d);
        edge(pen, g, color, b, c);
      }
      const items: { y: number; draw: () => void }[] = [];
      for (const plot of plots) {
        const { u0, u1, v0, v1, row, col, side, beds, serial } = plot;
        const [cx] = onGround((u0 + u1) / 2, (v0 + v1) / 2);
        if (Math.abs(cx) > halfX + 1.9) continue;
        const depth = v1 - v0 - 0.2;
        const middle = side < 0 ? u0 + 0.07 + WIDE / 2 : u1 - 0.07 - WIDE / 2;
        const state: State = {
          pen,
          g,
          who: (k, more = {}) => {
            const own = crowdAt(row, col, k);
            const wear = wearOf(look, own, plot.lawn, paints);
            const [a, b, c] = rolls(own, 3);
            const top = distinct(wear.skin, [distinct(plot.lawn, [wear.top, ...paints, pale], 90), ...paints, pale, ink], 85);
            const low = distinct(top, [distinct(plot.lawn, [paints[Math.floor(b * paints.length)], ink, pale], 80), ink, pale], 60);
            const old = a < 0.24;
            const made: Wear = { ...wear, top, low, trim: distinct(top, [pick(paints, c), pale, ink], 100), hat: more.child ? pick(['cap', 'none', 'none', 'bobble'], b) : pick(['straw', 'scarf', 'cap', 'none', 'straw'], b), hair: old && !more.child ? distinct(wear.skin, [lerpColor(ink, pale, 0.8)], 40) : wear.hair, moustache: more.child ? false : wear.moustache, specs: more.child ? undefined : wear.specs, ...more };
            const hat = more.hatColor ?? (made.hat === 'straw' ? near(look, 44, 0.74) : distinct(made.hair, [pick(paints, a), ...paints], 80));
            return { ...made, hatColor: hat };
          },
          person: ([x, y], wear, pose, extra = {}, mirror = false, size = 1) => {
            pen.disc(g.shade, x + 0.1 * size, y, 0.2 * size, 0.035);
            pen.at(x, y, TALL * size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.0165);
          },
          at: (a, f) => onGround(middle + a * 0.98, v0 + 0.14 + f * depth),
          shadow: ([x, y], w, h = w * 0.26) => pen.disc(g.shade, x + w * 0.4, y, w * 1.05, h),
        };
        for (const { u0: a, u1: b, v, crop } of beds) {
          if (crop < 0) continue;
          const { step, size, draw } = CROPS[crop];
          const n = Math.max(1, Math.floor((b - a - 0.04) / step));
          items.push({
            y: onGround(0, v)[1],
            draw: () => {
              const spots = Array.from({ length: n }, (_, i) => onGround(a + ((i + 0.5) / n) * (b - a), v + 0.035));
              ctx.fillStyle = g.shade;
              ctx.beginPath();
              for (const [x, y] of spots) {
                ctx.moveTo(x + size * 0.8, y - 0.01);
                ctx.ellipse(x + size * 0.28, y - 0.01, size * 0.5, size * 0.15, 0, 0, TAU);
              }
              ctx.fill();
              spots.forEach(([x, y], i) => pen.at(x, y, size, (p) => draw(p, g, i + serial), 0, (i * 7 + serial) % 3 === 0, 0.036));
            },
          });
        }
        if (side) items.push({ y: onGround(0, v0 + 0.14 + depth * 0.62)[1], draw: () => stateAt(row, col)(state, serial) });
        // Someone between the rows, and someone on the path
        const [work, spotRoll, turn, walk, guest] = rolls(cellAt(row, col, 8), 5);
        const zone = beds.length > 2 ? beds[1] : undefined;
        if (zone && zone.u1 - zone.u0 > 0.42 && work < gardeners) {
          const spot = onGround(mix(zone.u0 + 0.18, zone.u1 - 0.18, spotRoll), zone.v + PITCH * 0.52);
          items.push({ y: spot[1], draw: () => workAt(row, col)(state, serial + 9, spot, turn < 0.5) });
        }
        // Not in front of the state, where there is room
        const [near0, near1] = side && u1 - u0 > WIDE + 0.55 ? (side < 0 ? [u0 + WIDE + 0.25, u1 - 0.15] : [u0 + 0.15, u1 - WIDE - 0.25]) : [u0 + 0.3, u1 - 0.3];
        const front = onGround(mix(near0, near1, walk), v1 + 0.07);
        items.push({
          y: front[1],
          draw: () => {
            if (guest < gardeners * 0.42) WORK[2 + (serial % 3)](state, serial + 12, front, walk < 0.5);
            else if (guest < 0.8) {
              pen.disc(g.shade, front[0] + 0.05, front[1] + 0.03, 0.14, 0.03);
              pen.at(front[0], front[1] + 0.04, 0.27, (p) => hedgehog(p, near(look, 26, 0.36), light(look, g.wood, 0.55)), 0, walk < 0.5, 0.036);
            } else {
              pen.disc(g.shade, front[0] + 0.05, front[1] + 0.03, 0.12, 0.03);
              pen.at(front[0], front[1] + 0.04, 0.28, (p) => sittingCat(p, pick([ink, pale, g.orange], walk), g.white), 0, walk < 0.5, 0.036);
            }
          },
        });
      }
      items.sort((a, b) => a.y - b.y);
      for (const { draw } of items) draw();
    }
    ctx.restore();
  },
};
