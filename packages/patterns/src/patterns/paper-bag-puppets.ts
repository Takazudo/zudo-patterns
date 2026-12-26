import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bagSize', label: 'Bag Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scraps', label: 'Scraps', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'theatre', label: 'Theatre (shy to loud)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** A colour that is only changed when it is darker or brighter than this range */
function within(look: Look, color: string, low: number, high: number): string {
  const span = Math.log(lightness(look.pale) / lightness(look.ink));
  if (span < 0.05) return color;
  const now = Math.log(lightness(color) / lightness(look.ink)) / span;
  return now < low ? toned(look, color, low) : now > high ? toned(look, color, high) : color;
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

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
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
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
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
}

/** A hand that points along x: open with four fingers, or closed round something */
function drawHand(pen: Pen, skin: string, x: number, y: number, r: number, turn: number, thumbUp: boolean, closed = false) {
  pen.at(x, y, r, (p) => {
    const s = thumbUp ? -1 : 1;
    if (p.pixel < 3.4) {
      p.ball(skin, 0.3, 0, 1.15, 0.9);
      return;
    }
    if (closed) {
      p.ball(skin, 0.35, 0, 1.12, 1.05);
      p.limb(skin, [[-0.1, s * 0.7], [0.75, s * 0.85]], [0.34, 0.3]);
      for (const k of [-0.42, 0, 0.42]) p.line(deep(p.look, skin, 0.5), 0.12, [0.75, k - s * 0.12], [1.4, k - s * 0.12]);
      return;
    }
    p.limb(skin, [[0, s * 0.5], [0.55, s * 1.15], [1.0, s * 1.3]], [0.4, 0.3, 0.24]);
    for (const k of [0, 1, 2, 3]) p.limb(skin, [[0.4, -0.58 + k * 0.39], [k === 0 || k === 3 ? 1.55 : 1.9, -0.74 + k * 0.49]], [0.27, 0.22]);
    p.disc(skin, 0.28, 0, 0.98, 0.84);
  }, turn, false, 0.17);
}

// ── Paper: every piece throws a small shadow ─────────

const wobble = (i: number, k = 0) => Math.sin(i * 12.99 + k * 78.2) * 0.5 + Math.sin(i * 4.1 + k * 3.7) * 0.5;
/** A straight-sided shape with torn edges */
function torn(points: readonly Dot[], step: number, depth: number, k: number): Dot[] {
  const result: Dot[] = [];
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(length / step));
    for (let j = 0; j < n; j++) {
      const [x, y] = between(a, b, j / n);
      const off = wobble(result.length, k) * depth;
      result.push([x - ((b[1] - a[1]) / length) * off, y + ((b[0] - a[0]) / length) * off]);
    }
  });
  return result;
}
type Trace = (c: Ctx) => void;
const path = (points: readonly Dot[]): Trace => (c) => {
  points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  c.closePath();
};
const soft = (points: readonly Dot[]): Trace => (c) => traceSmooth(c, points);
const round = (x: number, y: number, rx: number, ry = rx): Trace => (c) => c.ellipse(x, y, rx, ry, 0, 0, TAU);
function shade(pen: Pen, trace: Trace, dx = 0.014, dy = 0.022) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(dx, dy);
  pen.form(withAlpha(look.ink, look.night ? 0.42 : 0.26), trace, 0);
  ctx.restore();
}
/** Cut out and glued on */
function cut(pen: Pen, color: string, trace: Trace) {
  shade(pen, trace);
  pen.form(color, trace, 0.008, deep(pen.look, color, 0.4));
}
/** Torn out: the white core of the paper shows at the edge */
function rip(pen: Pen, color: string, points: readonly Dot[], k: number, step = 0.045, depth = 0.014) {
  const edge = path(torn(points, step, depth, k));
  shade(pen, edge);
  pen.form(light(pen.look, color, 0.8), edge, 0.026, light(pen.look, color, 0.8));
  pen.form(color, path(torn(points, step, depth * 0.8, k + 5)), 0);
}
function button(pen: Pen, x: number, y: number, r: number, color: string, thread: string) {
  cut(pen, color, round(x, y, r));
  pen.stroke(deep(pen.look, color, 0.25), r * 0.13, round(x, y, r * 0.72));
  const holes: readonly Dot[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [a, b] of holes) pen.disc(pen.look.ink, x + a * r * 0.24, y + b * r * 0.24, r * 0.13);
  pen.line(thread, r * 0.14, [x - r * 0.24, y - r * 0.24], [x + r * 0.24, y + r * 0.24]);
  pen.line(thread, r * 0.14, [x + r * 0.24, y - r * 0.24], [x - r * 0.24, y + r * 0.24]);
}
/** Wool that is glued on */
function wool(pen: Pen, color: string, w: number, ...points: Dot[]) {
  pen.curve(deep(pen.look, color, 0.6), w + 0.012, points);
  pen.curve(color, w, points);
}

// ── Bags. They are eight tenths wide; the flap with the face ends at y = 0. ─────────

const HALF = 0.4;
const TOP = -0.7;
const LOW = 0.62;

interface Puppet {
  pen: Pen;
  look: Look;
  bag: string;
  paint: (k: number) => string;
  cream: string;
  /** How far the flap is up, 0 to 1 */
  open: number;
}
interface Role {
  /** Brown, or one of the bright papers */
  brown: boolean;
  back?: (p: Puppet) => void;
  body?: (p: Puppet) => void;
  face: (p: Puppet) => void;
  /** Hangs over the mouth */
  front?: (p: Puppet) => void;
  /** Turned to the wall */
  shy?: boolean;
}
const paperEyes = ({ pen, look, cream }: Puppet, y: number, gap: number, r: number, gazeX = 0, gazeY = 0) => {
  for (const s of [-1, 1]) {
    cut(pen, cream, round(s * gap, y, r));
    pen.disc(look.ink, s * gap + gazeX * r * 0.4, y + gazeY * r * 0.4, r * 0.52);
    pen.disc(look.pale, s * gap + gazeX * r * 0.4 - r * 0.16, y + gazeY * r * 0.4 - r * 0.2, r * 0.15);
  }
};
const cheeks = ({ pen, look }: Puppet, y: number, x = 0.27) => {
  for (const s of [-1, 1]) cut(pen, near(look, 355, 0.64), round(s * x, y, 0.055));
};
const ROLES: readonly Role[] = [
  { // The lion with a mane of receipts
    brown: true,
    back: ({ pen, look, cream }) => {
      for (const ring of [0, 1]) for (let i = 0; i < 17; i++) {
        const a = Math.PI * (0.78 + (i + ring * 0.5) * 0.0915);
        pen.at(Math.cos(a) * 0.34, -0.34 + Math.sin(a) * 0.36, 1, (p) => {
          const long = 0.33 + wobble(i, ring) * 0.05 - ring * 0.08;
          cut(p, ring ? cream : lerpColor(cream, near(look, 45, 0.8), 0.45), path([[-0.05, 0], [0.05, 0], [0.055, -long], [0.02, -long + 0.02], [-0.01, -long], [-0.055, -long + 0.015]]));
          for (const k of [0.1, 0.14, 0.18, 0.23]) p.line(withAlpha(look.ink, 0.55), 0.008, [-0.03, -long + k], [0.012 + (k * 100 % 3) * 0.006, -long + k]);
        }, a + Math.PI / 2);
      }
    },
    body: ({ pen, look }) => {
      wool(pen, near(look, 26, 0.5), 0.035, [0.3, 0.5], [0.52, 0.44], [0.56, 0.2], [0.48, 0.1]);
      cut(pen, near(look, 26, 0.5), soft([[0.44, 0.12], [0.4, -0.02], [0.5, -0.08], [0.58, 0.02], [0.54, 0.13]]));
    },
    face: ({ pen, look, bag, paint, cream }) => {
      for (const s of [-1, 1]) {
        cut(pen, bag, round(s * 0.29, -0.66, 0.1));
        cut(pen, near(look, 355, 0.64), round(s * 0.29, -0.65, 0.05));
        button(pen, s * 0.15, -0.42, 0.075, paint(s + 2), cream);
      }
      cut(pen, light(look, bag, 0.6), soft([[-0.2, -0.16], [0, -0.26], [0.2, -0.16], [0.18, -0.03], [0, -0.05], [-0.18, -0.03]]));
      cut(pen, look.ink, soft([[-0.075, -0.25], [0.075, -0.25], [0, -0.16]]));
      for (const s of [-1, 1]) for (const k of [0, 1]) wool(pen, look.ink, 0.012, [s * 0.12, -0.12 + k * 0.05], [s * 0.25, -0.15 + k * 0.08], [s * 0.36, -0.13 + k * 0.1]);
    },
  },
  { // The queen
    brown: false,
    back: ({ pen, look }) => {
      const gold = near(look, 47, 0.76);
      cut(pen, gold, path([[-0.32, -0.62], [-0.38, -0.98], [-0.2, -0.82], [-0.1, -1.04], [0, -0.84], [0.1, -1.04], [0.2, -0.82], [0.38, -0.98], [0.32, -0.62]]));
      for (const [x, y] of [[-0.38, -1.0], [-0.1, -1.06], [0.1, -1.06], [0.38, -1.0]]) cut(pen, near(look, 350, 0.55), round(x, y, 0.036));
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) wool(pen, near(look, 24, 0.48), 0.05, [s * 0.36, -0.6 + i * 0.14], [s * 0.52, -0.58 + i * 0.14], [s * 0.5, -0.47 + i * 0.14], [s * 0.38, -0.49 + i * 0.14]);
    },
    body: ({ pen, look, cream, paint }) => {
      for (let i = 0; i < 7; i++) pen.at(0, 0.02, 1, (p) => cut(p, i % 2 ? cream : light(look, paint(1), 0.55), path([[-0.06, 0.05], [0.06, 0.05], [0.085, 0.27], [0, 0.23], [-0.085, 0.27]])), (i - 3) * -0.42);
      for (let i = 0; i < 3; i++) cut(pen, near(look, 47, 0.76), round(0, 0.36 + i * 0.09, 0.03));
    },
    face: (puppet) => {
      const { pen, look, cream } = puppet;
      for (const s of [-1, 1]) {
        cut(pen, near(look, 205, 0.6), soft([[s * 0.07, -0.44], [s * 0.17, -0.53], [s * 0.28, -0.42], [s * 0.17, -0.38]]));
        cut(pen, cream, round(s * 0.17, -0.4, 0.062));
        pen.disc(look.ink, s * 0.17, -0.39, 0.034);
        for (const k of [0, 1, 2]) pen.line(look.ink, 0.013, [s * (0.13 + k * 0.045), -0.46], [s * (0.12 + k * 0.075), -0.52]);
      }
      cheeks(puppet, -0.24);
      cut(pen, near(look, 355, 0.5), soft([[-0.11, -0.07], [-0.05, -0.12], [0, -0.09], [0.05, -0.12], [0.11, -0.07], [0, -0.02]]));
    },
  },
  { // A fish that opens its bottom
    brown: false,
    back: ({ pen, paint }) => {
      cut(pen, paint(1), path([[-0.24, 0.4], [-0.56, 0.72], [-0.2, 0.68], [0, 0.82], [0.2, 0.68], [0.56, 0.72], [0.24, 0.4]]));
      for (const s of [-1, 1]) cut(pen, paint(1), path([[s * 0.36, -0.02], [s * 0.68, -0.18], [s * 0.6, 0.02], [s * 0.7, 0.18], [s * 0.36, 0.24]]));
      cut(pen, paint(2), path([[-0.2, -0.66], [-0.22, -0.92], [-0.08, -0.82], [0, -0.98], [0.08, -0.82], [0.22, -0.92], [0.2, -0.66]]));
    },
    body: ({ pen, look, paint }) => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < 5; i++) {
        const x = -0.3 + i * 0.15 + (j % 2) * 0.075 - 0.02;
        if (x < 0.33) cut(pen, [paint(2), light(look, paint(1), 0.4), paint(1)][(i + j * 2) % 3], (c) => {
          c.arc(x, 0.44 - j * 0.1, 0.07, 0, Math.PI);
          c.closePath();
        });
      }
    },
    face: (puppet) => paperEyes(puppet, -0.4, 0.2, 0.14, 0.4, 0.3),
  },
  { // It was a lunch bag, and one can smell it
    brown: true,
    back: ({ pen, look }) => {
      const green = near(look, 100, 0.56);
      for (const [x, s] of [[-0.24, 1], [0.04, -1], [0.3, 1]]) wool(pen, green, 0.03, [x, -0.7], [x + s * 0.09, -0.8], [x - s * 0.06, -0.92], [x + s * 0.05, -1.04]);
      for (const [x, y] of [[-0.46, -0.84], [0.5, -0.78]]) {
        for (const s of [-1, 1]) pen.disc(light(look, green, 0.7), x + s * 0.03, y - 0.03, 0.035, 0.018, s * -0.6);
        pen.disc(look.ink, x, y, 0.025);
      }
    },
    body: ({ pen, look, bag, cream }) => {
      const grease = deep(look, bag, 0.2);
      pen.form(withAlpha(grease, 0.7), soft([[-0.3, 0.2], [-0.12, 0.14], [0, 0.28], [-0.1, 0.44], [-0.28, 0.4]]), 0);
      pen.disc(withAlpha(grease, 0.7), 0.24, 0.44, 0.09, 0.07);
      rip(pen, cream, [[0.02, 0.14], [0.3, 0.1], [0.32, 0.3], [0.04, 0.33]], 4, 0.04, 0.01);
      cut(pen, near(look, 5, 0.48), round(0.17, 0.225, 0.06));
      cut(pen, near(look, 120, 0.45), soft([[0.17, 0.16], [0.22, 0.11], [0.25, 0.14], [0.2, 0.17]]));
    },
    face: ({ pen, look, paint, cream }) => {
      const green = near(look, 100, 0.56);
      for (const s of [-1, 1]) {
        cut(pen, cream, round(s * 0.17, -0.4, 0.1, 0.09));
        cut(pen, green, (c) => {
          c.ellipse(s * 0.17, -0.41, 0.105, 0.09, 0, Math.PI, TAU);
          c.closePath();
        });
        pen.disc(look.ink, s * 0.17, -0.37, 0.036);
      }
      pen.at(0, -0.2, 1, (p) => { // A peg on the nose
        cut(p, paint(1), path([[-0.05, -0.1], [-0.015, -0.1], [-0.01, 0.08], [-0.045, 0.08]]));
        cut(p, paint(1), path([[0.05, -0.1], [0.015, -0.1], [0.01, 0.08], [0.045, 0.08]]));
        p.line(look.pale, 0.02, [-0.05, -0.02], [0.05, -0.02]);
      }, 0.15);
      wool(pen, look.ink, 0.022, [-0.14, -0.05], [-0.05, -0.08], [0.05, -0.05], [0.14, -0.08]);
    },
  },
  { // The shy one
    brown: true,
    shy: true,
    back: ({ pen, look }) => {
      for (const s of [-1, 1]) wool(pen, near(look, 24, 0.44), 0.06, [s * 0.32, -0.6], [s * 0.5, -0.5], [s * 0.46, -0.3], [s * 0.56, -0.12]);
    },
    face: ({ pen, look, paint, cream }) => {
      for (let i = 0; i < 6; i++) wool(pen, near(look, 24, 0.44), 0.075, [-0.31 + i * 0.125, -0.68], [-0.34 + i * 0.135, -0.46], [-0.29 + i * 0.116, -0.24]);
      const bow = paint(1);
      for (const s of [-1, 1]) cut(pen, bow, path([[0, -0.5], [s * 0.26, -0.64], [s * 0.24, -0.34]]));
      cut(pen, light(look, bow, 0.3), round(0, -0.49, 0.055));
      rip(pen, cream, [[-0.16, 0.16], [0.14, 0.13], [0.17, 0.38], [-0.13, 0.41]], 8, 0.045, 0.012);
      const heart: Trace = (c) => {
        c.moveTo(0.005, 0.35);
        c.bezierCurveTo(-0.15, 0.25, -0.08, 0.15, 0.005, 0.22);
        c.bezierCurveTo(0.09, 0.15, 0.16, 0.25, 0.005, 0.35);
      };
      cut(pen, near(look, 350, 0.52), heart);
    },
  },
  { // The rabbit
    brown: false,
    back: ({ pen, look, bag }) => {
      for (const s of [-1, 1]) pen.at(s * 0.17, -0.62, 1, (p) => {
        cut(p, bag, soft([[-0.1, 0.02], [-0.12, -0.3], [0, -0.52], [0.12, -0.3], [0.1, 0.02]]));
        cut(p, near(look, 355, 0.7), soft([[-0.045, 0], [-0.055, -0.26], [0, -0.42], [0.055, -0.26], [0.045, 0]]));
        if (s > 0) cut(p, deep(look, bag, 0.1), path([[-0.11, -0.3], [0.12, -0.34], [0.16, -0.12]]));
      }, s * 0.16);
    },
    body: ({ pen, look, cream }) => {
      cut(pen, cream, round(0, 0.36, 0.18, 0.17));
      cut(pen, near(look, 22, 0.58), path([[-0.05, 0.27], [0.06, 0.27], [0.0, 0.5]]));
      for (const s of [-1, 0, 1]) cut(pen, near(look, 125, 0.45), path([[-0.01, 0.28], [s * 0.05 - 0.02, 0.17], [s * 0.05 + 0.03, 0.17]]));
    },
    face: (puppet) => {
      const { pen, look, cream, paint } = puppet;
      for (const s of [-1, 1]) button(pen, s * 0.16, -0.42, 0.06, paint(1), cream);
      cheeks(puppet, -0.28);
      for (const s of [-1, 1]) for (const k of [0, 1, 2]) wool(pen, look.ink, 0.01, [s * 0.09, -0.18 + k * 0.03], [s * 0.4, -0.24 + k * 0.07]);
      cut(pen, near(look, 355, 0.55), path([[-0.05, -0.24], [0.05, -0.24], [0, -0.17]]));
      for (const s of [0, 1]) cut(pen, look.pale, path([[-0.055 + s * 0.058, -0.06], [-0.003 + s * 0.058, -0.06], [-0.003 + s * 0.058, 0.07], [-0.055 + s * 0.058, 0.07]]));
    },
  },
  { // The robot
    brown: false,
    back: ({ pen, look, paint }) => {
      const foil = lerpColor(look.ink, look.pale, 0.68);
      wool(pen, look.ink, 0.022, [0, -0.68], [-0.03, -0.82], [0.03, -0.92]);
      cut(pen, paint(1), round(0.03, -0.96, 0.055));
      for (const s of [-1, 1]) {
        cut(pen, foil, (c) => c.roundRect(s * 0.45 - 0.07, -0.5, 0.14, 0.24, 0.02));
        for (const k of [0, 1, 2]) cut(pen, foil, (c) => c.roundRect(s * (0.46 + k * 0.05) - 0.04, 0.14 - k * 0.07, 0.08, 0.13, 0.03));
      }
    },
    body: ({ pen, look, paint }) => {
      const foil = lerpColor(look.ink, look.pale, 0.68);
      cut(pen, foil, (c) => c.roundRect(-0.25, 0.12, 0.5, 0.34, 0.03));
      for (const [i, x] of [-0.14, 0, 0.14].entries()) button(pen, x, 0.22, 0.045, paint(i + 1), look.pale);
      wool(pen, near(look, 5, 0.5), 0.02, [-0.18, 0.38], [-0.08, 0.32], [0.02, 0.41], [0.1, 0.33], [0.18, 0.37]);
    },
    face: ({ pen, look, paint }) => {
      const foil = lerpColor(look.ink, look.pale, 0.68);
      cut(pen, foil, (c) => c.roundRect(-0.29, -0.55, 0.58, 0.26, 0.05));
      for (const [i, s] of [-1, 1].entries()) {
        cut(pen, i ? paint(2) : near(look, 48, 0.8), i ? (c) => c.rect(s * 0.14 - 0.07, -0.49, 0.14, 0.14) : round(s * 0.14, -0.42, 0.08));
        pen.disc(look.ink, s * 0.14, -0.42, 0.032);
      }
      for (let i = 0; i < 5; i++) cut(pen, i % 2 ? look.pale : foil, (c) => c.rect(-0.2 + i * 0.08, -0.15, 0.072, 0.09));
    },
  },
  { // The pirate
    brown: true,
    back: ({ pen, look }) => {
      const beard = near(look, 24, 0.4);
      for (const s of [-1, 1]) wool(pen, beard, 0.07, [s * 0.36, -0.36], [s * 0.48, -0.16], [s * 0.4, 0.04]);
    },
    body: ({ pen, look }) => {
      const beard = near(look, 24, 0.4);
      for (let i = 0; i < 8; i++) wool(pen, i % 2 ? beard : light(look, beard, 0.15), 0.07, [-0.31 + i * 0.088, 0.03], [-0.29 + i * 0.082, 0.18], [-0.22 + i * 0.063, 0.3 - Math.abs(i - 3.5) * 0.03]);
    },
    face: (puppet) => {
      const { pen, look, paint, cream } = puppet;
      const red = paint(1);
      cut(pen, red, soft([[-0.43, -0.48], [-0.4, -0.78], [0, -0.88], [0.4, -0.78], [0.43, -0.48], [0, -0.56]]));
      for (const [x, y] of [[-0.24, -0.66], [0, -0.72], [0.24, -0.66]]) cut(pen, cream, round(x, y, 0.04));
      cut(pen, red, path([[0.38, -0.52], [0.6, -0.6], [0.56, -0.42]]));
      cut(pen, cream, round(-0.16, -0.36, 0.08));
      pen.disc(look.ink, -0.15, -0.35, 0.04);
      wool(pen, look.ink, 0.022, [-0.34, -0.54], [0.12, -0.42], [0.39, -0.22]);
      cut(pen, look.ink, soft([[0.06, -0.44], [0.27, -0.44], [0.24, -0.27], [0.1, -0.27]]));
      cut(pen, deep(look, puppet.bag, 0.16), round(0, -0.2, 0.065, 0.075));
      for (const s of [-1, 1]) wool(pen, near(look, 24, 0.4), 0.04, [0, -0.08], [s * 0.14, -0.1], [s * 0.26, -0.03], [s * 0.3, -0.1]);
    },
  },
  { // The owl
    brown: true,
    back: ({ pen, look, bag, paint }) => {
      for (const s of [-1, 1]) {
        cut(pen, bag, path([[s * 0.1, -0.66], [s * 0.38, -0.9], [s * 0.4, -0.5]]));
        for (let i = 0; i < 4; i++) cut(pen, i % 2 ? paint(1) : deep(look, bag, 0.2), soft([[s * 0.34, 0.02 + i * 0.09], [s * (0.62 - i * 0.03), 0.18 + i * 0.09], [s * 0.36, 0.24 + i * 0.07]]));
      }
    },
    body: ({ pen, look, bag, paint }) => {
      for (let j = 0; j < 3; j++) for (let i = 0; i < 4 + (j % 2); i++) cut(pen, [light(look, bag, 0.5), paint(1), light(look, bag, 0.3)][(i + j) % 3], (c) => {
        c.arc((i - (3 + (j % 2)) / 2) * 0.145, 0.38 - j * 0.12, 0.075, 0, Math.PI);
        c.closePath();
      });
    },
    face: ({ pen, look, paint, cream }) => {
      for (const s of [-1, 1]) {
        for (let i = 0; i < 11; i++) cut(pen, light(look, paint(2), 0.3), path([polar(0.09, i * 0.571 - 0.17, s * 0.17, -0.38), polar(0.2, i * 0.571, s * 0.17, -0.38), polar(0.09, i * 0.571 + 0.17, s * 0.17, -0.38)]));
        cut(pen, cream, round(s * 0.17, -0.38, 0.13));
        button(pen, s * 0.17, -0.38, 0.075, near(look, 45, 0.72), look.ink);
      }
      cut(pen, near(look, 28, 0.6), path([[-0.07, -0.26], [0.07, -0.26], [0, -0.08]]));
    },
  },
  { // A monster with one eye too many
    brown: false,
    back: ({ pen, look, paint }) => {
      for (let i = 0; i < 9; i++) wool(pen, paint(1), 0.045, [-0.32 + i * 0.08, -0.66], [-0.4 + i * 0.1 + wobble(i) * 0.04, -0.82], [-0.44 + i * 0.112, -0.92 - wobble(i, 2) * 0.08]);
      for (const s of [-1, 1]) cut(pen, light(look, paint(2), 0.5), soft([[s * 0.34, -0.56], [s * 0.5, -0.72], [s * 0.56, -0.92], [s * 0.6, -0.66], [s * 0.38, -0.44]]));
    },
    body: ({ pen, paint }) => {
      for (const [x, y, r] of [[-0.24, 0.22, 0.07], [0.02, 0.36, 0.09], [0.25, 0.2, 0.055], [-0.18, 0.46, 0.045], [0.26, 0.44, 0.06]]) cut(pen, paint(2), round(x, y, r));
    },
    face: (puppet) => {
      const { pen, look, cream, paint } = puppet;
      for (const [x, y, r] of [[-0.24, -0.36, 0.085], [0, -0.45, 0.12], [0.24, -0.35, 0.07]]) {
        cut(pen, cream, round(x, y, r));
        cut(pen, paint(1), round(x + 0.015, y + 0.02, r * 0.6));
        pen.disc(look.ink, x + 0.02, y + 0.025, r * 0.32);
      }
      for (let i = 0; i < 6; i++) cut(pen, look.pale, path([[-0.32 + i * 0.107, -0.03], [-0.215 + i * 0.107, -0.03], [-0.268 + i * 0.107, 0.09]]));
    },
  },
  { // The elephant with a folded trunk
    brown: false,
    back: ({ pen, look, bag }) => {
      for (const s of [-1, 1]) {
        cut(pen, deep(look, bag, 0.12), soft([[s * 0.3, -0.62], [s * 0.6, -0.72], [s * 0.76, -0.42], [s * 0.6, -0.08], [s * 0.32, -0.14]]));
        cut(pen, near(look, 355, 0.7), soft([[s * 0.4, -0.52], [s * 0.58, -0.58], [s * 0.65, -0.4], [s * 0.54, -0.2], [s * 0.4, -0.24]]));
      }
    },
    face: (puppet) => {
      const { pen, look, paint } = puppet;
      paperEyes(puppet, -0.42, 0.2, 0.075, 0.2, 0.3);
      cut(pen, paint(1), path([[-0.14, -0.7], [0.14, -0.7], [0, -0.52]]));
      for (const s of [-1, 1]) cut(pen, look.pale, soft([[s * 0.13, -0.1], [s * 0.2, -0.1], [s * 0.25, 0.12], [s * 0.16, 0.04]]));
    },
    front: ({ pen, look, bag }) => {
      for (let i = 0; i < 9; i++) cut(pen, i % 2 ? light(look, bag, 0.4) : deep(look, bag, 0.12), (c) => c.roundRect(-0.09 + i * 0.004 + Math.max(0, i - 5) * 0.035, -0.3 + i * 0.077, 0.17 - i * 0.007, 0.085, 0.01));
    },
  },
  { // The cat
    brown: false,
    back: ({ pen, look, bag }) => {
      for (const s of [-1, 1]) {
        cut(pen, bag, path([[s * 0.06, -0.64], [s * 0.36, -0.98], [s * 0.41, -0.52]]));
        cut(pen, near(look, 355, 0.66), path([[s * 0.17, -0.68], [s * 0.33, -0.86], [s * 0.35, -0.62]]));
      }
      wool(pen, bag, 0.07, [0.3, 0.5], [0.56, 0.5], [0.6, 0.24], [0.5, 0.12]);
    },
    body: ({ pen, paint, look }) => {
      cut(pen, paint(1), path([[-0.03, 0.12], [-0.27, 0.04], [-0.27, 0.22]]));
      cut(pen, paint(1), path([[0.03, 0.12], [0.27, 0.04], [0.27, 0.22]]));
      cut(pen, light(look, paint(1), 0.3), round(0, 0.125, 0.05));
      for (const y of [0.32, 0.44]) for (const s of [-1, 1]) cut(pen, paint(2), path([[s * 0.39, y - 0.04], [s * 0.16, y], [s * 0.39, y + 0.04]]));
    },
    face: ({ pen, look, cream, paint }) => {
      for (const s of [-1, 1]) {
        cut(pen, near(look, 80, 0.74), soft([[s * 0.07, -0.38], [s * 0.18, -0.48], [s * 0.3, -0.42], [s * 0.18, -0.32]]));
        cut(pen, look.ink, round(s * 0.18, -0.4, 0.026, 0.062));
        for (const k of [0, 1, 2]) wool(pen, cream, 0.012, [s * 0.13, -0.17 + k * 0.03], [s * 0.45, -0.24 + k * 0.08]);
      }
      for (const x of [-0.12, 0, 0.12]) cut(pen, paint(2), path([[x - 0.035, -0.695], [x + 0.035, -0.695], [x * 0.8, -0.53]]));
      cut(pen, near(look, 355, 0.55), path([[-0.05, -0.25], [0.05, -0.25], [0, -0.18]]));
      wool(pen, look.ink, 0.018, [-0.13, -0.1], [-0.06, -0.06], [0, -0.15], [0.06, -0.06], [0.13, -0.1]);
    },
  },
  { // The professor
    brown: true,
    back: ({ pen, look, cream }) => {
      const white = lerpColor(cream, look.ink, 0.06);
      for (const s of [-1, 1]) for (const [x, y, r] of [[0.38, -0.56, 0.11], [0.47, -0.42, 0.1], [0.4, -0.3, 0.09]]) cut(pen, white, round(s * x, y, r));
    },
    body: ({ pen, look, paint, cream }) => {
      for (const s of [-1, 1]) cut(pen, paint(1), path([[0, 0.24], [s * 0.18, 0.13], [s * 0.18, 0.35]]));
      cut(pen, light(look, paint(1), 0.3), round(0, 0.24, 0.04));
      rip(pen, cream, [[0.12, 0.38], [0.32, 0.38], [0.32, 0.52], [0.12, 0.52]], 3, 0.04, 0.008);
      for (const [i, x] of [0.17, 0.22, 0.27].entries()) pen.line(paint(i), 0.022, [x, 0.33], [x, 0.44]);
    },
    face: ({ pen, look, cream, bag }) => {
      for (const s of [-1, 1]) {
        cut(pen, look.ink, round(s * 0.165, -0.4, 0.14));
        cut(pen, lerpColor(cream, near(look, 200, 0.75), 0.4), round(s * 0.165, -0.4, 0.105));
        pen.disc(look.ink, s * 0.15, -0.39, 0.036);
        wool(pen, lerpColor(cream, look.ink, 0.06), 0.035, [s * 0.07, -0.6], [s * 0.17, -0.635], [s * 0.28, -0.59]);
      }
      cut(pen, deep(look, bag, 0.16), round(0, -0.24, 0.05, 0.08));
      for (const s of [-1, 1]) cut(pen, lerpColor(cream, look.ink, 0.06), soft([[0, -0.15], [s * 0.14, -0.16], [s * 0.26, -0.05], [s * 0.12, -0.04]]));
    },
  },
  { // The bird that wants its worm
    brown: false,
    back: ({ pen, paint }) => {
      for (const [i, a] of [-0.5, 0, 0.5].entries()) pen.at(0, -0.62, 1, (p) => cut(p, paint(i), soft([[-0.05, 0], [-0.07, -0.22], [0, -0.38], [0.07, -0.22], [0.05, 0]])), a);
      for (const s of [-1, 1]) for (let i = 0; i < 3; i++) pen.at(s * 0.36, 0.1 + i * 0.1, 1, (p) => cut(p, paint(i + 1), soft([[0, -0.05], [0.2, -0.07], [0.34, 0], [0.2, 0.07], [0, 0.05]])), s > 0 ? -0.35 + i * 0.3 : Math.PI + 0.35 - i * 0.3);
    },
    body: ({ pen, look, bag }) => cut(pen, light(look, bag, 0.55), soft([[-0.22, 0.56], [-0.24, 0.26], [0, 0.12], [0.24, 0.26], [0.22, 0.56]])),
    face: (puppet) => {
      const { pen, look, open } = puppet;
      paperEyes(puppet, -0.44, 0.19, 0.095, -0.3, 0.4);
      const beak = near(look, 38, 0.68);
      cut(pen, deep(look, beak, 0.2), path([[-0.14, -0.2], [0.14, -0.2], [0, 0.02 + open * 0.12]]));
      cut(pen, beak, path([[-0.2, -0.24], [0, -0.34], [0.2, -0.24], [0, -0.06]]));
      if (open > 0.3) wool(pen, near(look, 350, 0.6), 0.035, [0.02, -0.04], [0.16, 0.0], [0.2, 0.1], [0.3, 0.06]);
    },
  },
];

/** The bag itself: a body with folded sides, the mouth under the flap, and the flap with the face */
function drawBag(puppet: Puppet, role: Role, pinked: boolean) {
  const { pen, look, bag, open } = puppet;
  const dark = deep(look, bag, 0.2);
  role.back?.(puppet);
  const teeth: Dot[] = Array.from({ length: 13 }, (_, i): Dot => [HALF - 0.02 - (i * (HALF * 2 - 0.04)) / 12, LOW + (i % 2 ? 0.035 : 0) * (pinked ? 1 : 0.4)]);
  const body = path([[-HALF + 0.02, TOP + 0.2], [HALF - 0.02, TOP + 0.2], [HALF + 0.01, 0.1], ...teeth, [-HALF - 0.01, 0.1]]);
  cut(pen, bag, body);
  pen.clip(body, () => {
    // Folds of the sides, and what is left of an old life
    for (const s of [-1, 1]) {
      pen.facet(withAlpha(look.ink, 0.1), [s * HALF * 1.1, -0.6], [s * 0.31, -0.02], [s * 0.3, 0.8], [s * HALF * 1.1, 0.8]);
      pen.line(dark, 0.01, [s * 0.31, -0.02], [s * 0.3, 0.7]);
      pen.line(dark, 0.01, [s * 0.31, 0.3], [s * 0.42, 0.44]);
    }
    pen.line(withAlpha(look.ink, 0.16), 0.01, [-0.4, 0.33], [-0.1, 0.36], [0.4, 0.31]);
    pen.line(withAlpha(look.pale, 0.35), 0.01, [-0.4, 0.343], [-0.1, 0.373], [0.4, 0.323]);
    pen.flat(withAlpha(look.ink, 0.16), -0.5, 0, 1, 0.05 + open * 0.16);
  });
  role.body?.(puppet);
  const lift = role.shy ? 0 : open * 0.15;
  if (lift > 0.01) {
    // The mouth: red inside, with a tongue
    const inside = path([[-HALF + 0.03, -0.12], [HALF - 0.03, -0.12], [HALF - 0.06, 0.02], [-HALF + 0.06, 0.02]]);
    cut(pen, near(look, 355, 0.34), inside);
    pen.clip(inside, () => cut(pen, near(look, 355, 0.6), round(0, 0.04, 0.17, 0.09)));
  }
  pen.at(0, -lift, 1, (p) => {
    const flap = path([[-HALF + 0.05, TOP], [HALF - 0.05, TOP], [HALF + 0.02, TOP + 0.09], [HALF + 0.02, -0.08], [HALF - 0.05, 0], [-HALF + 0.05, 0], [-HALF - 0.02, -0.08], [-HALF - 0.02, TOP + 0.09]]);
    cut(p, light(look, bag, 0.12), flap);
    p.clip(flap, () => {
      for (const s of [-1, 1]) {
        p.facet(withAlpha(look.ink, 0.09), [s * 0.44, TOP - 0.02], [s * 0.44, TOP + 0.24], [s * 0.2, TOP - 0.02]);
        p.line(dark, 0.009, [s * 0.44, TOP + 0.24], [s * 0.2, TOP - 0.02]);
        p.line(dark, 0.009, [s * 0.44, -0.2], [s * 0.26, 0.02]);
      }
      p.line(withAlpha(look.pale, 0.4), 0.014, [-0.36, -0.012], [0.36, -0.012]);
    });
    role.face({ ...puppet, pen: p });
    role.front?.({ ...puppet, pen: p });
  });
}

// ── What lies between them ─────────

type Scrap = (pen: Pen, a: string, b: string, k: number) => void;
const SCRAPS: readonly Scrap[] = [
  (pen, a) => { // Crayon
    cut(pen, a, (c) => c.roundRect(-0.16, -0.032, 0.26, 0.064, 0.01));
    cut(pen, a, path([[0.1, -0.026], [0.17, -0.008], [0.17, 0.008], [0.1, 0.026]]));
    pen.flat(light(pen.look, a, 0.55), -0.12, -0.03, 0.17, 0.06);
    pen.curve(deep(pen.look, a, 0.2), 0.012, [[-0.1, 0], [-0.06, -0.015], [-0.02, 0.01], [0.03, -0.008]]);
  },
  (pen, a, b, k) => rip(pen, a, [[-0.1, -0.06], [0.08, -0.09], [0.11, 0.04], [-0.05, 0.09]], k, 0.03, 0.012),
  (pen, a) => { // Glue
    const { look } = pen;
    cut(pen, look.pale, soft([[-0.07, 0.17], [-0.08, -0.02], [-0.04, -0.08], [0.04, -0.08], [0.08, -0.02], [0.07, 0.17]]));
    cut(pen, a, path([[-0.03, -0.08], [0.03, -0.08], [0.012, -0.17], [-0.012, -0.17]]));
    pen.flat(a, -0.068, 0.02, 0.136, 0.08);
    pen.disc(look.pale, 0, 0.06, 0.024);
  },
  (pen, a, b) => button(pen, 0, 0, 0.055, a, b),
  (pen, a) => cut(pen, a, path(Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.045 : 0.1, (i / 10) * TAU - Math.PI / 2)))),
  (pen, a) => { // Scissors
    const steel = lerpColor(pen.look.ink, pen.look.pale, 0.7);
    for (const s of [-1, 1]) {
      cut(pen, steel, path([[-0.03, s * 0.012], [0.17, -s * 0.035], [0.17, -s * 0.045], [0.01, -s * 0.03]]));
      pen.stroke(deep(pen.look, a, 0.4), 0.036, round(-0.1, s * 0.05, 0.05, 0.034));
      pen.stroke(a, 0.022, round(-0.1, s * 0.05, 0.05, 0.034));
    }
  },
  (pen, a, b) => { // Snippets
    for (const [x, y, t, c] of [[-0.08, -0.05, 0.4, a], [0.05, 0.03, 1.8, b], [0.08, -0.07, 2.7, a], [-0.05, 0.08, 1, b]] as const) pen.at(x, y, 1, (p) => cut(p, c, path([[-0.035, -0.02], [0.035, -0.014], [0, 0.034]])), t);
  },
  (pen, a) => wool(pen, a, 0.022, [-0.14, 0.02], [-0.06, -0.07], [0.0, 0.03], [-0.05, 0.08], [0.04, 0.07], [0.12, -0.05]),
  (pen, a, b) => { // Striped paper
    const strip = path([[-0.15, -0.03], [0.15, -0.045], [0.15, 0.035], [-0.15, 0.05]]);
    cut(pen, a, strip);
    pen.clip(strip, () => {
      for (let i = 0; i < 4; i++) pen.facet(b, [-0.14 + i * 0.08, -0.06], [-0.1 + i * 0.08, -0.06], [-0.12 + i * 0.08, 0.06], [-0.16 + i * 0.08, 0.06]);
    });
  },
];

// scheme-mode: semantic — foregrounds for coloured paper, warm tones for the brown bags, pale tones for torn edges
export const paperBagPuppets: PatternGenerator = {
  name: 'paper-bag-puppets',
  displayName: 'Paper Bag Puppets',
  description:
    'Paper bags play theatre with buttons, wool and torn paper: a lion with a mane of receipts, a queen, a fish that opens its bottom, one that was a lunch bag and still smells, and a shy one turned to the wall.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'bagSize');
    const litter = getParam(options, paramDefs, 'scraps');
    const loud = getParam(options, paramDefs, 'theatre');

    const look = lookOf(bg, fgColors);
    const { pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 74);
    const [slideX, slideY, firstRole, firstHue] = rolls(forkRand(rand), 4);
    const puppetAt = forkPlaces(rand);
    const scrapAt = forkPlaces(rand);
    const childAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.3, 1.86];
    const offY = -down * 0.42 + (slideY - 0.5) * 0.7;

    const papers = brights.map((color) => within(look, color, night ? 0.44 : 0.42, night ? 0.78 : 0.74));
    const cream = lerpColor(pale, near(look, 44, 0.9), single ? 0 : 0.08);
    const kraft = single ? lerpColor(look.ink, pale, 0.66) : lerpColor(near(look, 32, 0.66), lerpColor(look.ink, pale, 0.6), 0.34);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.2 < halfY; row++) {
      const y = row * down + offY;
      const shift = (slideX + row * 0.5) * across;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const hue = papers[wrap(row * 2 + Math.floor(firstHue * 9), papers.length)];
      const sheet = toned(look, hue, night ? 0.17 : 0.84);
      const second = toned(look, papers[wrap(row * 2 + 1 + Math.floor(firstHue * 9), papers.length)], night ? 0.27 : 0.72);

      // Two torn sheets for each row; they cover the sleeves of the row above
      const edge = (at: number, k: number, wave: number): Dot[] => {
        const points: Dot[] = [];
        // Counted from the middle, so that the tear does not move when the picture grows
        for (let i = Math.floor((-halfX - 0.1) / 0.06); i * 0.06 < halfX + 0.16; i++) points.push([i * 0.06, at + wobble(i + row * 91, k) * 0.028 + Math.sin(i * 0.06 * 1.3 + row * 2 + k) * wave]);
        return [...points, [halfX + 0.3, y + down + 0.4], [-halfX - 0.3, y + down + 0.4]];
      };
      for (const [color, at, k] of [[second, y - 1.17, 1], [sheet, y - 1.02, 2]] as const) {
        const shape = path(edge(at, k, 0.03));
        shade(pen, shape, 0, -0.03);
        pen.form(light(look, color, 0.75), shape, 0.04, light(look, color, 0.75));
        pen.form(color, path(edge(at + 0.028, k + 0.02, 0.03)), 0);
      }

      for (let i = from; i <= to; i++) {
        // A cut shape behind every puppet
        const x = shift + i * across;
        const paper = papers[wrap(i + row * 3 + 1, papers.length)];
        const plate = night ? toned(look, paper, 0.36) : light(look, paper, 0.3);
        const kind = wrap(i + row, 3);
        if (kind === 0) cut(pen, plate, round(x, y - 0.12, 0.6));
        else if (kind === 1) cut(pen, plate, path(Array.from({ length: 28 }, (_, k) => polar(k % 2 ? 0.52 : 0.64, (k / 28) * TAU, x, y - 0.12))));
        else rip(pen, plate, [[x - 0.52, y - 0.68], [x + 0.5, y - 0.74], [x + 0.55, y + 0.4], [x - 0.5, y + 0.46]], i + 3, 0.05, 0.022);
      }
      for (let i = from; i <= to; i++) {
        const x = shift + (i + 0.5) * across;
        for (const [k, [dx, dy]] of ([[0, 0.34], [0.06, -0.52], [-0.08, -0.08], [0.1, 0.62], [-0.3, 0.6], [0.32, -0.76]] as const).entries()) {
          const [here, kind, turn, tone, nudge] = rolls(scrapAt(row * 8 + k, i), 5);
          if (here > litter) continue;
          const pieces = papers.map((color) => distinct(sheet, [color, pale, look.ink], 60));
          const n = Math.floor(tone * pieces.length);
          pen.at(x + dx + (nudge - 0.5) * 0.06, y + dy, 1.05, (p) => SCRAPS[Math.floor(kind * SCRAPS.length)](p, pieces[n], pieces[(n + 1) % pieces.length], i * 7 + k), turn * TAU);
        }
      }
      for (let i = from; i <= to; i++) {
        const [bounce, lean, voice, pink, sleeve] = rolls(puppetAt(row, i), 5);
        const role = ROLES[wrap(i * 3 + row * 8 + Math.floor(firstRole * ROLES.length), ROLES.length)];
        const code = wrap(i * 2 + row + 1, papers.length);
        const paint = (k: number) => papers[wrap(code + k, papers.length)];
        const bag = role.brown ? kraft : paint(0);
        const wear = wearOf(look, childAt(row, i), sheet, papers);
        const lift = role.shy ? 0.05 : -bounce * 0.16 * loud;
        const x = shift + i * across;
        pen.at(x, y + lift, size, (p) => {
          // The arm of a child, and a second hand that helps
          const cloth = distinct(bag, [paint(2 + Math.floor(sleeve * 2)), wear.top, pale], 80);
          p.limb(wear.skin, [[0.02, 0.5], [0.05, 0.9]], [0.1, 0.095]);
          p.limb(cloth, [[0.05, 0.8], [0.08, 1.3]], [0.125, 0.15]);
          p.line(light(look, cloth, 0.5), 0.035, [-0.06, 0.83], [0.17, 0.81]);
          const helps = sleeve < loud * 0.62;
          if (helps) {
            p.limb(cloth, [[-0.6, 1.25], [-0.58, 0.86]], [0.13, 0.095]);
            p.limb(wear.skin, [[-0.58, 0.84], [-0.5, 0.62]], [0.065, 0.055]);
          }
          drawBag({ pen: p, look, bag, paint: (k) => distinct(bag, [paint(k), paint(k + 1), paint(k + 2), pale], 70), cream, open: Math.min(1, 0.12 + voice * loud * 1.1) }, role, pink < 0.6);
          if (helps) drawHand(p, wear.skin, -0.44, 0.53, 0.07, -0.5, true);
        }, (lean - 0.5) * 0.2 * loud);
      }
    }
    ctx.restore();
  },
};
