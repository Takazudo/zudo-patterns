import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tableSize', label: 'Table Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'morning', label: 'Morning (light and leaf shade)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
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

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** A mouse in profile, runs to the right on y = 0, about one unit long */
function mouse(pen: Pen, fur: string) {
  const { look } = pen;
  const pink = lerpColor(fur, look.single ? look.pale : near(look, 8, 0.6), 0.5);
  pen.curve(deep(look, fur, 0.2), 0.045, [[-0.4, -0.12], [-0.66, -0.06], [-0.78, -0.26], [-0.98, -0.2]]);
  for (const x of [-0.24, 0.16]) pen.limb(fur, [[x, -0.1], [x + 0.08, 0]], [0.05, 0.035]);
  pen.blob(fur, [[-0.44, -0.12], [-0.36, -0.38], [-0.04, -0.46], [0.26, -0.44], [0.56, -0.2], [0.3, -0.05], [-0.2, -0.03]]);
  pen.ball(fur, 0.12, -0.48, 0.17);
  pen.disc(pink, 0.12, -0.48, 0.1);
  pen.disc(distinct(fur, [look.ink, look.pale], 95), 0.34, -0.28, 0.035);
  pen.disc(look.ink, 0.56, -0.2, 0.04);
}

/** Soft marks of the same colour as the ground: tufts, stars or crumbs */
function leaf(pen: Pen, color: string, x: number, y: number, length: number, turn: number, wide = 0.32, rim = pen.rim) {
  pen.at(x, y, length, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.45, -wide, 1, 0);
      c.quadraticCurveTo(0.45, wide, 0, 0);
    }, rim / length);
    if (length * pen.pixel > 16) p.line(deep(pen.look, color, 0.3), 0.03, [0.05, 0], [0.8, 0]);
  }, turn);
}

/** Fills an outline with one of twelve bold designs. `step` is the size of the repeat. */
function cloth(pen: Pen, trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], kind: number, colors: readonly [string, string, string], step: number, rim = pen.rim) {
  const [a, b, c] = colors;
  pen.form(a, trace, rim);
  if (step * pen.pixel < 3) return;
  pen.clip(trace, () => {
    const cols = Math.ceil((x1 - x0) / step) + 1;
    const rows = Math.ceil((y1 - y0) / step) + 1;
    const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + i * step, y0 + j * step, i, j);
    };
    const h = step / 2;
    if (kind === 0) for (let j = 0; j < rows; j++) pen.flat(j % 2 ? b : c, x0, y0 + j * step, x1 - x0, step * 0.55);
    if (kind === 1) for (let i = 0; i < cols; i++) pen.flat(b, x0 + i * step, y0, step * 0.5, y1 - y0);
    if (kind === 2) each((x, y, _, j) => pen.disc(b, x + (j % 2) * h, y + h, step * 0.27));
    if (kind === 3) for (let j = 0; j < rows; j++) pen.line(j % 2 ? c : b, step * 0.26, ...Array.from({ length: cols * 2 }, (_, i): Dot => [x0 + i * h, y0 + j * step + (i % 2 ? h : 0)]));
    if (kind === 4) each((x, y, i, j) => (i + j) % 2 && pen.flat(b, x, y, step * 1.02, step * 1.02));
    if (kind === 5) each((x, y, i, j) => pen.facet((i + j) % 2 ? b : c, [x + h, y], [x + step * 0.9, y + h], [x + h, y + step], [x + step * 0.1, y + h]));
    if (kind === 6) {
      for (let i = 0; i < cols; i++) pen.flat(withAlpha(b, 0.6), x0 + i * step, y0, step * 0.5, y1 - y0);
      for (let j = 0; j < rows; j++) pen.flat(withAlpha(b, 0.6), x0, y0 + j * step, x1 - x0, step * 0.5);
      for (let i = 0; i < cols; i++) pen.flat(c, x0 + (i + 0.72) * step, y0, step * 0.07, y1 - y0);
    }
    if (kind === 7) each((x, y, _, j) => {
      const [mx, my] = [x + h + (j % 2) * h, y + h];
      for (let k = 0; k < 5; k++) pen.disc(b, ...polar(step * 0.2, (k / 5) * TAU, mx, my), step * 0.13);
      pen.disc(c, mx, my, step * 0.11);
    });
    if (kind === 8) each((x, y, _, j) => {
      pen.disc(j % 2 ? b : c, x + (j % 2) * h, y + step, h * 1.02);
      pen.disc(a, x + (j % 2) * h, y + step, h * 0.55);
    });
    if (kind === 9) for (let i = -rows; i < cols; i++) pen.line(b, step * 0.36, [x0 + i * step, y0], [x0 + i * step + (y1 - y0), y1]);
    if (kind === 10) each((x, y, i, j) => {
      pen.facet((i + j) % 2 ? b : c, [x, y + step], [x + h, y + step * 0.1], [x + step, y + step]);
    });
    if (kind === 11) each((x, y, i, j) => {
      const s = step * 0.17;
      if ((i + j) % 2) pen.disc(c, x + h, y + h, s * 0.8);
      else for (const t of [0, 1, 2]) pen.line(b, s * 0.7, polar(step * 0.36, (t / 3) * Math.PI, x + h, y + h), polar(step * 0.36, (t / 3) * Math.PI + Math.PI, x + h, y + h));
    });
  });
}

interface Kitchen {
  china: readonly string[];
  bread: string;
  crust: string;
  egg: string;
  red: string;
  green: string;
  orange: string;
  purple: string;
  coffee: string;
  butter: string;
  wood: string;
  steel: string;
  pale: string;
  ink: string;
}

const ringOf = (count: number, r: number, turn = 0) => Array.from({ length: count }, (_, i): Dot => polar(r, (i / count) * TAU + turn));

/** Food and tableware from straight above. Each has a radius of about one. */
const DISHES: readonly ((pen: Pen, k: Kitchen, tint: string) => void)[] = [
  // Fried eggs
  (pen, k, tint) => {
    plate(pen, k, tint);
    for (const [x, y] of [[-0.24, -0.14], [0.26, 0.16]]) {
      pen.blob(k.pale, [[x - 0.34, y], [x - 0.12, y - 0.3], [x + 0.2, y - 0.26], [x + 0.34, y + 0.06], [x + 0.08, y + 0.3], [x - 0.24, y + 0.24]], 0.03);
      pen.ball(k.egg, x, y, 0.15, 0.15, 0, 0);
      pen.disc(k.pale, x - 0.05, y - 0.05, 0.04);
    }
  },
  // Coffee
  (pen, k, tint) => {
    pen.ball(tint, 0, 0, 0.72);
    pen.disc(light(pen.look, tint, 0.45), 0, 0, 0.58);
    pen.limb(tint, [[0.3, 0.2], [0.62, 0.42]], [0.09, 0.08]);
    pen.ball(k.pale, 0, 0, 0.42);
    pen.disc(k.coffee, 0, 0, 0.34);
    pen.curve(lerpColor(k.coffee, k.pale, 0.6), 0.055, Array.from({ length: 8 }, (_, i): Dot => polar(0.2 - i * 0.022, i * 0.9)));
  },
  // Croissants
  (pen, k, tint) => {
    plate(pen, k, tint);
    for (const [y, turn] of [[-0.24, 0.2], [0.26, 3.2]]) pen.at(0, y, 1, (p) => {
      p.limb(k.crust, [[-0.42, 0.16], [-0.24, -0.06], [0, -0.12], [0.24, -0.06], [0.42, 0.16]], [0.05, 0.13, 0.18, 0.13, 0.05]);
      for (const x of [-0.24, -0.08, 0.08, 0.24]) p.line(deep(p.look, k.crust, 0.35), 0.035, [x, -0.2 + Math.abs(x) * 0.5], [x * 0.7, 0.05 + Math.abs(x) * 0.4]);
    }, turn);
  },
  // A round loaf on a board, with slices
  (pen, k) => {
    pen.box(k.wood, -0.95, -0.52, 1.9, 1.04, 0.14);
    pen.disc(deep(pen.look, k.wood, 0.4), 0.82, 0, 0.06);
    pen.ball(k.crust, -0.34, 0, 0.46, 0.42);
    for (const x of [-0.52, -0.34, -0.16]) pen.line(k.bread, 0.06, [x - 0.06, -0.24], [x + 0.06, 0.24]);
    for (const x of [0.26, 0.5]) {
      pen.box(k.crust, x - 0.09, -0.36, 0.2, 0.72, 0.09);
      pen.box(k.bread, x - 0.055, -0.32, 0.13, 0.64, 0.06, 0);
    }
  },
  // Strawberries
  (pen, k, tint) => {
    pen.ball(tint, 0, 0, 0.72);
    pen.disc(deep(pen.look, tint, 0.3), 0, 0, 0.6);
    for (const [x, y] of [[0, 0], ...ringOf(6, 0.38, 0.3)]) {
      pen.ball(k.red, x, y, 0.2, 0.18, x * 3, 0.03);
      pen.poly(k.green, ringOf(5, 0.1, x).flatMap(([a, b]): Dot[] => [[x + a, y + b], [x + a * 0.3 - b * 0.2, y + b * 0.3 + a * 0.2]]), 0);
    }
  },
  // Pancakes
  (pen, k, tint) => {
    plate(pen, k, tint);
    pen.ball(k.crust, 0.04, 0.05, 0.52);
    pen.ball(lerpColor(k.crust, k.bread, 0.3), -0.02, -0.02, 0.5);
    pen.disc(lerpColor(k.crust, k.bread, 0.65), -0.02, -0.02, 0.4);
    pen.box(k.butter, -0.13, -0.15, 0.26, 0.24, 0.03, 0.025);
    for (const [x, y] of [[-0.3, 0.2], [0.28, 0.2], [0.02, 0.33]]) pen.ball(k.purple, x, y, 0.075, 0.075, 0, 0.02);
  },
  // Half oranges
  (pen, k, tint) => {
    plate(pen, k, tint);
    for (const [x, y] of [[-0.26, -0.18], [0.28, -0.1], [0, 0.32]]) {
      pen.ball(k.orange, x, y, 0.28);
      pen.disc(k.pale, x, y, 0.235);
      for (let i = 0; i < 7; i++) pen.facet(k.orange, polar(0.03, (i / 7) * TAU + 0.45, x, y), polar(0.2, (i / 7) * TAU + 0.1, x, y), polar(0.2, (i / 7) * TAU + 0.8, x, y));
    }
  },
  // Teapot
  (pen, k, tint) => {
    pen.limb(tint, [[0.4, 0], [0.74, -0.06], [0.96, -0.2]], [0.15, 0.1, 0.07]);
    pen.arc(deep(pen.look, tint, 0.6), 0.2, -0.62, 0, 0.27, 1.4, 4.9);
    pen.arc(tint, 0.13, -0.62, 0, 0.27, 1.4, 4.9);
    pen.ball(tint, 0, 0, 0.56);
    pen.stroke(light(pen.look, tint, 0.55), 0.045, (c) => c.arc(0, 0, 0.42, 0, TAU));
    for (const [x, y] of ringOf(8, 0.42)) pen.disc(k.pale, x, y, 0.045);
    pen.ball(light(pen.look, tint, 0.3), 0, 0, 0.27);
    pen.ball(k.butter, 0, 0, 0.09);
  },
  // Jam with a cloth lid
  (pen, k, tint) => {
    pen.poly(tint, ringOf(14, 0.52).flatMap((p, i): Dot[] => [p, polar(0.44, ((i + 0.5) / 14) * TAU)]));
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) if ((i + j) % 2 && Math.hypot(i, j) < 2.4) pen.flat(k.pale, i * 0.16 - 0.08, j * 0.16 - 0.08, 0.16, 0.16);
    pen.arc(k.red, 0.06, 0, 0, 0.37, 0, TAU);
  },
  // Soft eggs in cups
  (pen, k, tint) => {
    for (const [x, y] of [[-0.3, -0.06], [0.32, 0.1]]) {
      pen.ball(tint, x, y, 0.32);
      pen.ball(k.pale, x, y, 0.23);
      pen.disc(k.egg, x, y, 0.13);
    }
    pen.limb(k.steel, [[0.06, 0.5], [0.42, 0.66]], [0.09, 0.035]);
  },
  // Waffles
  (pen, k, tint) => {
    plate(pen, k, tint);
    pen.box(k.crust, -0.42, -0.42, 0.84, 0.84, 0.1);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) pen.flat(deep(pen.look, k.crust, 0.25), -0.35 + i * 0.185, -0.35 + j * 0.185, 0.13, 0.13, 0.02);
    pen.blob(k.red, [[-0.2, -0.22], [0.12, -0.26], [0.28, 0], [0.16, 0.3], [-0.06, 0.12], [-0.28, 0.1]], 0.025);
  },
  // Melon
  (pen, k) => {
    pen.ball(k.green, 0, 0, 0.7);
    pen.disc(k.pale, 0, 0, 0.61);
    pen.disc(k.red, 0, 0, 0.55);
    for (const [x, y] of [...ringOf(8, 0.36), ...ringOf(4, 0.15, 0.4)]) pen.ball(k.ink, x, y, 0.035, 0.05, x * 2, 0);
  },
  // Cake with one slice gone
  (pen, k, tint) => {
    plate(pen, k, tint);
    pen.form(k.bread, (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 0.58, 0.3, TAU - 0.35);
      c.closePath();
    });
    for (const [x, y] of ringOf(8, 0.42, 0.75).slice(0, 7)) pen.ball(k.red, x, y, 0.085, 0.085, 0, 0.02);
    pen.arc(k.pale, 0.07, 0, 0, 0.22, 0.6, TAU - 0.6);
  },
  // Salad
  (pen, k, tint) => {
    pen.ball(tint, 0, 0, 0.76);
    pen.disc(deep(pen.look, tint, 0.3), 0, 0, 0.64);
    for (const [i, [x, y]] of ringOf(7, 0.32).entries()) leaf(pen, i % 2 ? k.green : light(pen.look, k.green, 0.3), x * 0.2, y * 0.2, 0.6, (i / 7) * TAU, 0.5, 0.03);
    for (const [x, y] of ringOf(3, 0.33, 0.5)) {
      pen.ball(k.red, x, y, 0.13, 0.13, 0, 0.025);
      pen.disc(light(pen.look, k.red, 0.5), x, y, 0.07);
    }
  },
  // A jug of flowers
  (pen, k, tint) => {
    for (const [i, [x, y]] of ringOf(6, 0.42).entries()) leaf(pen, k.green, x * 0.5, y * 0.5, 0.5, (i / 6) * TAU + 0.5, 0.4, 0.03);
    for (const [i, [x, y]] of [[0, 0] as Dot, ...ringOf(5, 0.4, 0.3)].entries()) {
      const color = i % 2 ? tint : k.pale;
      for (const [a, b] of ringOf(6, 0.12, i)) pen.ball(color, x + a, y + b, 0.09, 0.09, 0, 0.02);
      pen.disc(k.butter, x, y, 0.08);
    }
  },
  // Grapes and an apple
  (pen, k, tint) => {
    pen.ball(tint, 0, 0, 0.74);
    pen.disc(light(pen.look, tint, 0.4), 0, 0, 0.62);
    pen.ball(k.green, 0.26, -0.2, 0.25);
    pen.line(k.wood, 0.05, [0.26, -0.2], [0.34, -0.32]);
    for (const [x, y] of [[-0.3, -0.18], [-0.12, -0.12], [-0.36, 0.02], [-0.18, 0.06], [0, 0.04], [-0.24, 0.24], [-0.04, 0.24], [-0.1, 0.42]]) pen.ball(k.purple, x, y, 0.11, 0.11, 0, 0.025);
  },
  // Juice
  (pen, k) => {
    pen.ball(lerpColor(k.steel, k.pale, 0.6), 0, 0, 0.38);
    pen.disc(k.orange, 0, 0, 0.31);
    pen.line(k.red, 0.08, [0.04, 0.04], [0.42, -0.36]);
    pen.disc(light(pen.look, k.orange, 0.6), -0.1, -0.1, 0.09, 0.06);
  },
  // Sausages
  (pen, k, tint) => {
    plate(pen, k, tint);
    for (const y of [-0.26, 0, 0.26]) {
      pen.limb(lerpColor(k.red, k.crust, 0.55), [[-0.38, y + 0.05], [0, y - 0.04], [0.38, y + 0.05]], [0.1, 0.1, 0.1]);
      pen.line(k.butter, 0.045, ...[-0.3, -0.18, -0.06, 0.06, 0.18, 0.3].map((x, i): Dot => [x, y + (i % 2 ? 0.05 : -0.05)]));
    }
  },
  // Muffins
  (pen, k) => {
    for (const [i, [x, y]] of [[-0.36, -0.2], [0.36, -0.16], [0, 0.34]].entries()) {
      pen.poly(k.china[i % k.china.length], ringOf(12, 0.32).flatMap(([a, b], n): Dot[] => [[x + a, y + b], [x + polar(0.27, ((n + 0.5) / 12) * TAU)[0], y + polar(0.27, ((n + 0.5) / 12) * TAU)[1]]]), 0.025);
      pen.ball(k.crust, x, y, 0.24, 0.24, 0, 0.025);
      for (const [a, b] of ringOf(4, 0.12, i)) pen.disc(k.purple, x + a, y + b, 0.045);
    }
  },
  // Toast in a rack
  (pen, k) => {
    pen.box(k.steel, -0.62, -0.44, 1.24, 0.88, 0.1);
    for (const x of [-0.42, -0.14, 0.14, 0.42]) pen.box(k.crust, x - 0.08, -0.38, 0.16, 0.76, 0.05);
    for (const x of [-0.42, -0.14, 0.14, 0.42]) pen.flat(k.bread, x - 0.04, -0.34, 0.07, 0.68, 0.03);
  },
];

function plate(pen: Pen, k: Kitchen, tint: string) {
  pen.ball(k.pale, 0, 0, 0.88);
  pen.stroke(tint, 0.12, (c) => c.arc(0, 0, 0.75, 0, TAU));
  pen.disc(lerpColor(k.pale, tint, 0.1), 0, 0, 0.62);
}

// ── Guests from above, at the lower edge of the table. One unit is an arm's length, the table lies towards -y. ─────────

function guestFromAbove(pen: Pen, wear: Wear, style: number, reach: readonly [Dot, Dot], k: Kitchen, holds: number) {
  const { look } = pen;
  const { skin, hair, top, trim, hatColor } = wear;
  // Chair
  pen.box(k.wood, -0.36, 0.1, 0.72, 0.6, 0.08);
  for (const x of [-0.2, 0, 0.2]) pen.line(deep(look, k.wood, 0.35), 0.03, [x, 0.14], [x, 0.66]);
  // Shoulders and arms, then hands with fingers
  for (const [i, s] of [[0, -1], [1, 1]] as const) {
    const hand = reach[i];
    const joint: Dot = [s * 0.5, mix(0.14, hand[1], 0.42)];
    pen.limb(skin, [[s * 0.3, 0.2], joint, hand], [0.12, 0.085, 0.06]);
    pen.limb(top, [[s * 0.28, 0.2], joint, between(joint, hand, wear.sleeve > 0.6 ? 0.55 : 0.05)], [0.15, 0.115, 0.095]);
    const way = Math.atan2(hand[1] - joint[1], hand[0] - joint[0]);
    if (pen.pixel > 26) for (const f of [-0.62, -0.2, 0.2, 0.6]) pen.limb(skin, [hand, polar(0.19, way + f, hand[0], hand[1])], [0.034, 0.03], 0.02);
    pen.limb(skin, [hand, polar(0.13, way - s * 1.3, hand[0], hand[1])], [0.036, 0.032], 0.02);
    pen.ball(skin, hand[0], hand[1], 0.085, 0.085, 0, 0);
    if (i === 1 && holds === 1) pen.at(hand[0], hand[1] - 0.06, 1, (p) => {
      p.line(k.steel, 0.045, [0, 0.12], [0, -0.22]);
      p.ball(k.steel, 0, -0.27, 0.06, 0.08);
    }, 0.4);
    if (i === 0 && holds === 2) pen.at(hand[0], hand[1] - 0.1, 0.42, (p) => {
      p.box(k.crust, -0.32, -0.3, 0.64, 0.6, 0.14, 0.05);
      p.box(k.butter, -0.22, -0.2, 0.44, 0.4, 0.08, 0);
    }, -0.3);
  }
  const body = (c: Ctx) => c.ellipse(0, 0.26, 0.42, 0.24, 0, 0, TAU);
  cloth(pen, body, [-0.45, 0, 0.45, 0.52], wear.cloth, [top, trim, trim], 0.13);
  // Head: hair or a hat
  const [x, y] = [0, 0.14];
  if (style < 2) {
    // A straw hat with a band
    const straw = style ? hatColor : k.bread;
    pen.ball(straw, x, y, 0.4);
    pen.stroke(deep(look, straw, 0.16), 0.02, (c) => {
      for (const r of [0.35, 0.29]) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    });
    pen.ball(style ? k.pale : hatColor, x, y, 0.23, 0.23, 0, 0.02);
    pen.ball(straw, x, y - 0.012, 0.19, 0.19, 0, 0.02);
    if (style) pen.at(x + 0.2, y + 0.06, 0.11, (p) => {
      for (const [a, b] of ringOf(5, 0.6)) p.ball(k.red, a, b, 0.5, 0.5, 0, 0.12);
      p.disc(k.butter, 0, 0, 0.4);
    });
  } else {
    if (style === 3) for (const s of [-1, 1]) pen.limb(hair, [[x + s * 0.2, y + 0.06], [x + s * 0.34, y + 0.3]], [0.07, 0.05]);
    if (style === 5) pen.ball(hair, x, y + 0.26, 0.12);
    for (const s of [-1, 1]) pen.ball(skin, x + s * 0.23, y, 0.05, 0.07);
    pen.ball(skin, x, y - 0.23, 0.045, 0.05);
    pen.ball(hair, x, y, 0.23, 0.25);
    if (style === 4) {
      pen.ball(skin, x, y + 0.02, 0.17, 0.17, 0, 0);
      pen.disc(light(look, skin, 0.5), x - 0.05, y - 0.04, 0.05);
    } else if (style === 6) {
      pen.ball(hatColor, x, y, 0.25, 0.26);
      pen.poly(deep(look, hatColor, 0.2), [[x - 0.17, y - 0.2], [x + 0.17, y - 0.2], [x + 0.13, y - 0.38], [x - 0.13, y - 0.38]]);
      pen.ball(k.pale, x, y, 0.04);
    } else {
      pen.curve(light(look, hair, 0.22), 0.022, [[x - 0.03, y - 0.2], [x, y], [x + 0.04, y + 0.2]]);
      for (const s of [-1, 1]) pen.curve(light(look, hair, 0.16), 0.016, [[x + s * 0.06, y - 0.16], [x + s * 0.15, y], [x + s * 0.1, y + 0.17]]);
      if (style === 2) for (const s of [-1, 1]) pen.poly(hatColor, [[x, y - 0.1], [x + s * 0.17, y - 0.2], [x + s * 0.17, y]]);
    }
  }
}

// ── Uninvited guests, from above, about one unit long, head towards +x ─────────

function henAbove(pen: Pen, feather: string, dark: string, k: Kitchen) {
  for (const s of [-1, 1]) pen.poly(dark, [[-0.3, 0], [-0.62, s * 0.06], [-0.56, s * 0.24]]);
  pen.ball(feather, -0.04, 0, 0.36, 0.26);
  for (const s of [-1, 1]) pen.blob(dark, [[0.14, s * 0.14], [-0.1, s * 0.3], [-0.36, s * 0.2], [-0.16, s * 0.1]]);
  pen.ball(feather, 0.36, 0, 0.14);
  pen.poly(k.orange, [[0.47, -0.05], [0.62, 0], [0.47, 0.05]]);
  pen.limb(k.red, [[0.26, 0], [0.44, 0]], [0.04, 0.03]);
  for (const s of [-1, 1]) pen.disc(pen.look.ink, 0.4, s * 0.09, 0.022);
}

function catAbove(pen: Pen, fur: string, mark: string) {
  const { look } = pen;
  pen.limb(fur, [[-0.4, 0], [-0.62, 0.16], [-0.54, 0.4], [-0.3, 0.42]], [0.06, 0.06, 0.055, 0.04]);
  for (const [x, s] of [[0.2, -1], [0.2, 1]]) pen.limb(fur, [[x, s * 0.16], [x + 0.2, s * 0.24]], [0.07, 0.055]);
  const body: Dot[] = [[0.3, 0], [0.14, -0.22], [-0.2, -0.27], [-0.46, -0.1], [-0.46, 0.1], [-0.2, 0.27], [0.14, 0.22]];
  pen.blob(fur, body);
  for (const x of [-0.32, -0.16, 0, 0.14]) pen.limb(mark, [[x, -0.17], [x + 0.05, 0], [x, 0.17]], [0.012, 0.03, 0.012], 0);
  for (const s of [-1, 1]) pen.poly(fur, [[0.3, s * 0.1], [0.27, s * 0.28], [0.46, s * 0.2]]);
  pen.ball(fur, 0.42, 0, 0.19, 0.2);
  for (const y of [-0.07, 0, 0.07]) pen.line(mark, 0.024, [0.28, y], [0.42, y * 0.8]);
  pen.disc(lerpColor(look.ink, mark, 0.3), 0.6, 0, 0.026);
  for (const s of [-1, 1]) pen.line(look.pale, 0.012, [0.56, s * 0.05], [0.72, s * 0.2]);
}

function wasp(pen: Pen, k: Kitchen) {
  for (const s of [-1, 1]) pen.form(withAlpha(k.pale, 0.8), (c) => c.ellipse(-0.05, s * 0.34, 0.16, 0.34, s * 0.4, 0, TAU), 0.05);
  pen.ball(k.butter, -0.16, 0, 0.42, 0.22, 0, 0.06);
  for (const x of [-0.4, -0.2, 0]) pen.line(k.ink, 0.1, [x, -0.16], [x, 0.16]);
  pen.ball(k.ink, 0.36, 0, 0.17, 0.16, 0, 0);
}

function dogAbove(pen: Pen, fur: string, mark: string) {
  pen.limb(fur, [[-0.4, 0], [-0.62, 0.1], [-0.72, 0.02]], [0.06, 0.045, 0.02]);
  for (const x of [-0.3, 0.16]) for (const s of [-1, 1]) pen.limb(fur, [[x, s * 0.12], [x + 0.06, s * 0.28]], [0.07, 0.06]);
  pen.ball(fur, -0.06, 0, 0.42, 0.2);
  pen.disc(mark, -0.16, 0.02, 0.17, 0.13);
  pen.ball(fur, 0.42, 0, 0.17, 0.17);
  pen.ball(fur, 0.58, 0, 0.13, 0.09);
  for (const s of [-1, 1]) pen.limb(mark, [[0.4, s * 0.13], [0.28, s * 0.27]], [0.06, 0.07]);
  pen.disc(pen.look.ink, 0.69, 0, 0.035, 0.045);
}

// scheme-mode: semantic — bg for the grass, foregrounds for cloths, china and clothes
export const gardenTableBreakfast: PatternGenerator = {
  name: 'garden-table-breakfast',
  displayName: 'Garden Table Breakfast',
  description:
    'Breakfast at long garden tables seen from above: hands cross over the bread, wasps have a plate of their own, a hen has walked through the butter, a cat lies on the cheese board, and a newspaper is a tent.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tableSize = getParam(options, paramDefs, 'tableSize');
    const guests = getParam(options, paramDefs, 'guests');
    const morning = getParam(options, paramDefs, 'morning');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.54, 84);
    const [slideX, slideY, first, firstCloth, lean] = rolls(forkRand(rand), 5);
    const seatAt = forkPlaces(rand);
    const dishAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);
    const { pen, halfX: halfW, halfY: halfH } = openStage(ctx, options, look, unit, 0.009);
    const angle = (lean < 0.5 ? -1 : 1) * (0.05 + Math.abs(lean - 0.5) * 0.16);
    ctx.rotate(angle);
    const inside = pictureTest(options, { unit, angle });
    const [halfX, halfY] = [halfW * Math.cos(angle) + halfH * Math.abs(Math.sin(angle)), halfH * Math.cos(angle) + halfW * Math.abs(Math.sin(angle))];

    const leafy = single ? toned(look, brights[0], 0.5) : near(look, 125, 0.5);
    const grass = night ? toned(look, lerpColor(bg, leafy, 0.6), 0.24) : lerpColor(bg, leafy, single ? 0.3 : 0.46);
    const china = brights.map((color) => toned(look, color, 0.52));
    const tone = (hue: number, level: number, plain: number) => (single ? lerpColor(ink, pale, plain) : near(look, hue, level));
    const kitchen: Kitchen = {
      china,
      bread: lerpColor(tone(42, 0.82, 0.9), pale, 0.35),
      crust: tone(30, 0.56, 0.62),
      egg: tone(44, 0.76, 0.55),
      red: tone(4, 0.48, 0.36),
      green: tone(120, 0.48, 0.5),
      orange: tone(30, 0.68, 0.66),
      purple: tone(280, 0.36, 0.28),
      coffee: lerpColor(tone(24, 0.3, 0.25), ink, 0.45),
      butter: tone(50, 0.85, 0.84),
      wood: lerpColor(tone(28, 0.5, 0.55), ink, 0.12),
      steel: lerpColor(ink, pale, 0.72),
      pale,
      ink,
    };
    const shade = withAlpha(ink, night ? 0.4 : 0.22);

    // Grass with tufts and daisies
    pen.flat(grass, -halfX - 0.2, -halfY - 0.2, halfX * 2 + 0.4, halfY * 2 + 0.4);
    const blade = lerpColor(grass, ink, 0.22);
    for (let j = Math.floor(-halfY / 0.13) - 1; j * 0.13 < halfY; j++) for (let i = Math.floor(-halfX / 0.13) - 1; i * 0.13 < halfX; i++) {
      const [dx, dy, what] = rolls(grassAt(i, j), 3);
      const [x, y] = [(i + dx) * 0.13, (j + dy) * 0.13];
      if (!inside(x, y, 0.05)) continue;
      if (what < 0.12) {
        for (const [a, b] of ringOf(5, 0.013, what * 40)) pen.disc(pale, x + a, y + b, 0.0095);
        pen.disc(kitchen.butter, x, y, 0.009);
      } else if (what < 0.75) for (const s of [-1, 0, 1]) pen.line(blade, 0.006, [x, y], [x + s * 0.016, y - 0.028]);
    }

    const wide = 0.62 * tableSize;
    const [pitch, down] = [0.42, wide + 0.62];
    const [offX, offY] = [(slideX - 0.5) * pitch, (slideY - 0.5) * 0.5 - 0.06];
    const clothColors = [...china, single ? lerpColor(ink, pale, 0.5) : kitchen.red];
    /** A table has eight seats on each side, then a gap */
    const seats = 8;
    const long = seats * pitch;
    const stretch = long + 0.42;
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const middle = offY + row * down;
      const shift = offX + wrap(row * 3, 7) * 0.53;
      for (let table = Math.floor((-halfX - shift) / stretch) - 1; table <= Math.ceil((halfX - shift) / stretch); table++) {
        const left = shift + table * stretch;
        if (left > halfX + 0.3 || left + long < -halfX - 0.3) continue;
        const serial = table + row * 2;
        const color = clothColors[wrap(serial + Math.floor(firstCloth * 7), clothColors.length)];
        const [top, low] = [middle - wide / 2, middle + wide / 2];
        const own = seatAt(row, table, 99);
        const [designRoll, animalRoll, animalX, hue] = rolls(own, 4);
        // Shadow, cloth with a hem, and corners that hang
        pen.box(shade, left + 0.02, top + 0.05, long + 0.05, wide + 0.05, 0.02, 0);
        const cloths = [6, 4, 1, 7, 2, 5, 9, 11, 0, 8];
        const pattern = cloths[wrap(serial * 3 + Math.floor(designRoll * 3), cloths.length)];
        const ground = lerpColor(color, pale, pattern === 6 ? 0.82 : 0.1);
        const figure = pattern === 6 ? color : lerpColor(color, pale, night ? 0.34 : 0.44);
        cloth(pen, (c) => c.roundRect(left, top, long, wide, 0.015), [left, top, left + long, low], pattern, [ground, figure, lerpColor(color, pale, 0.7)], pattern === 6 ? 0.1 : 0.12);
        pen.stroke(lerpColor(color, pattern === 6 ? ink : pale, 0.3), 0.012, (c) => c.rect(left + 0.022, top + 0.022, long - 0.044, wide - 0.044));

        for (let i = 0; i < seats; i++) {
          const x = left + (i + 0.5) * pitch;
          if (!inside(x, middle, 0.75)) continue;
          // Things in the middle of the table
          const [a, b, c, d, e, f] = rolls(dishAt(row, table, i), 6);
          const special = wrap(i + serial * 3 + Math.floor(first * 8), 8);
          const tint = china[wrap(i + serial, china.length)];
          const at = (k: number) => DISHES[wrap(k * 7 + i * 3 + serial * 5 + Math.floor(a * 3), DISHES.length)];
          const dish = (px: number, py: number, size: number, k: number, turn = 0) => {
            pen.disc(shade, px + 0.012, py + 0.02, size * 0.86);
            pen.at(px, py, size, (p) => at(k)(p, kitchen, china[wrap(i + k * 2, china.length)]), turn, false, 0.045);
          };
          const [mx, my] = [x + (b - 0.5) * 0.05, middle + (c - 0.5) * 0.05];
          if (special === 1) {
            // The hen has been in the butter
            const way = i === seats - 1 ? -1 : 1;
            pen.box(pale, mx - 0.1, my - 0.075, 0.2, 0.15, 0.03);
            pen.box(kitchen.butter, mx - 0.07, my - 0.045, 0.14, 0.09, 0.012);
            for (let k = 0; k < 5; k++) for (const s of [-0.5, 0, 0.5]) pen.line(kitchen.butter, 0.007, [mx + way * (0.1 + k * 0.035), my + (k % 2 ? 0.02 : -0.02)], polar(way * 0.022, s * way, mx + way * (0.1 + k * 0.035), my + (k % 2 ? 0.02 : -0.02)));
            pen.at(mx + way * 0.29, my, 0.3, (p) => henAbove(p, hue < 0.5 ? pale : tone(26, 0.5, 0.7), tone(26, 0.4, 0.45), kitchen), way < 0 ? 3 : -0.14, false, 0.03);
          } else if (special === 3) {
            // The cat is where the cheese was
            pen.box(kitchen.wood, mx - 0.19, my - 0.115, 0.38, 0.23, 0.04);
            pen.poly(kitchen.butter, [[mx + 0.12, my + 0.04], [mx + 0.18, my + 0.09], [mx + 0.09, my + 0.1]]);
            pen.at(mx - 0.01, my, 0.3, (p) => catAbove(p, hue < 0.5 ? kitchen.orange : lerpColor(ink, pale, 0.3), hue < 0.5 ? tone(20, 0.4, 0.4) : lerpColor(ink, pale, 0.12)), -0.3, false, 0.03);
          } else if (special === 5) {
            // Wasps have their own plate
            pen.disc(shade, mx + 0.01, my + 0.018, 0.12);
            pen.at(mx, my, 0.14, (p) => {
              plate(p, kitchen, tint);
              p.blob(kitchen.red, [[-0.3, -0.1], [0, -0.32], [0.34, -0.1], [0.2, 0.26], [-0.2, 0.24]]);
            }, 0, false, 0.05);
            for (const [k, [wx, wy]] of ringOf(6, 0.13, e * 6).entries()) pen.at(mx + wx * (k % 2 ? 1.25 : 0.8), my + wy * (k % 2 ? 1.25 : 0.8), 0.062, (p) => wasp(p, kitchen), k * 1.05 + e * 6 + 2.6);
          } else if (special === 6) {
            // A newspaper stands as a tent
            pen.at(mx, my, 0.24, (p) => {
              p.facet(shade, [-0.7, -0.3], [0.86, -0.3], [0.9, 0.62], [-0.6, 0.62]);
              p.poly(lerpColor(pale, ink, 0.08), [[-0.76, -0.5], [0.74, -0.42], [0.8, 0], [-0.8, 0]]);
              p.poly(lerpColor(pale, ink, 0.24), [[-0.8, 0], [0.8, 0], [0.7, 0.5], [-0.74, 0.46]]);
              for (const y of [-0.36, -0.24, -0.12]) for (const q of [-0.5, 0.2]) p.curve(lerpColor(pale, ink, 0.55), 0.026, [0, 1, 2, 3, 4].map((n): Dot => [q + n * 0.08, y + (n % 2 ? 0.018 : -0.018)]));
              p.flat(lerpColor(pale, ink, 0.45), -0.1, -0.36, 0.22, 0.24);
              p.at(0.82, 0.1, 0.3, (q) => mouse(q, lerpColor(ink, pale, 0.6)));
            }, (d - 0.5) * 0.7, false, 0.04);
          } else {
            dish(mx - 0.09, my - 0.035, 0.105, 0, (d - 0.5) * 0.8);
            dish(mx + 0.11, my + 0.045, 0.085, 1, (e - 0.5) * 0.8);
          }
          // Guests on both sides, each with a plate and cutlery
          for (const side of [0, 1]) {
            const seat = seatAt(row, table, i, side);
            const [there, dx, hat, reachRoll, hold, dishRoll] = rolls(seat, 6);
            const gx = x + (side ? 0.0 : 0.02) + (dx - 0.5) * 0.04;
            pen.at(gx, side ? low : top, 1, (p) => {
              // Placed as at the lower edge, turned for the upper one
              const py = -0.115;
              p.disc(shade, 0.01, py + 0.015, 0.092);
              p.at(0, py, 0.098, (q) => {
                if (dishRoll < 0.16) plate(q, kitchen, china[wrap(i, china.length)]);
                else DISHES[[0, 2, 5, 10, 12, 17, 6][Math.floor(dishRoll * 7)]](q, kitchen, china[wrap(i + side, china.length)]);
              }, (dx - 0.5) * 2, false, 0.05);
              p.limb(kitchen.steel, [[0.118, py - 0.06], [0.122, py + 0.06]], [0.008, 0.005], 0.004);
              for (const n of [-1, 0, 1]) p.line(kitchen.steel, 0.004, [-0.12 + n * 0.007, py - 0.065], [-0.12 + n * 0.004, py - 0.03]);
              p.line(kitchen.steel, 0.007, [-0.12, py - 0.035], [-0.12, py + 0.06]);
              if (there > guests) {
                p.box(kitchen.wood, -0.1, 0.06, 0.2, 0.17, 0.02);
                return;
              }
              const wear = wearOf(look, seat, grass, brights.map((color2) => toned(look, color2, night ? 0.62 : 0.54)));
              // Some hands cross over the bread
              const far = reachRoll < 0.4;
              const reach: readonly [Dot, Dot] = [[-0.42, -0.34 - reachRoll * 0.12], far ? [0.34, -0.92] : [0.42, -0.36]];
              p.at(0, 0.075, 0.27, (q) => guestFromAbove(q, wear, Math.floor(hat * 8) % 7, reach, kitchen, hold < 0.35 ? 1 : hold < 0.6 ? 2 : 0), 0, false, 0.032);
            }, side ? 0 : Math.PI);
          }
        }
        // Somebody waits below the table
        const ax = left + long + 0.2;
        if (inside(ax, middle, 0.4)) {
          const [ay, turn] = [middle + (animalX - 0.5) * 0.4, animalX < 0.5 ? 1.45 : -1.45];
          pen.disc(shade, ax + 0.02, ay + 0.03, 0.09, 0.17);
          pen.at(ax, ay, 0.34, (p) => (animalRoll < 0.55 ? dogAbove(p, tone(32, 0.62, 0.7), tone(24, 0.34, 0.3)) : henAbove(p, pale, kitchen.steel, kitchen)), turn, false, 0.03);
        }
      }
    }

    // Leaf shade and sun over everything
    const veil = withAlpha(ink, 0.05 + morning * 0.13);
    const sun = withAlpha(single ? pale : near(look, 48, 0.92), 0.08 + morning * 0.16);
    for (let j = Math.floor(-halfY / 0.46) - 1; j * 0.46 < halfY + 0.5; j++) for (let i = Math.floor(-halfX / 0.46) - 1; i * 0.46 < halfX + 0.5; i++) {
      const [dx, dy, size, turn, there, count] = rolls(grassAt(i, j, 7), 6);
      const [x, y] = [(i + dx) * 0.46, (j + dy) * 0.46];
      if (!inside(x, y, 0.5)) continue;
      if (there < 0.3 + morning * 0.45) {
        // One twig with leaves as a single soft shadow
        ctx.fillStyle = veil;
        ctx.beginPath();
        for (let k = 0; k < 4 + count * 3; k++) {
          const a = turn * TAU + (k % 2 ? 0.75 : -0.75);
          const [bx, by] = polar(k * 0.07, turn * TAU, x, y);
          const [ex, ey] = polar(0.13 + size * 0.06, a, bx, by);
          const [nx, ny] = [-Math.sin(a) * 0.055, Math.cos(a) * 0.055];
          ctx.moveTo(bx, by);
          ctx.quadraticCurveTo((bx + ex) / 2 + nx, (by + ey) / 2 + ny, ex, ey);
          ctx.quadraticCurveTo((bx + ex) / 2 - nx, (by + ey) / 2 - ny, bx, by);
        }
        ctx.fill();
      } else pen.disc(sun, x, y, 0.05 + size * 0.08, 0.04 + size * 0.06, turn * 3);
    }
    ctx.restore();
  },
};
