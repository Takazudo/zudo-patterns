import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shardSize', label: 'Shard Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'levels', label: 'Levels', min: 2, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'birds', label: 'Birds', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.7 }),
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

type Area = readonly [number, number, number, number];
type Weave = 'stripes' | 'bands' | 'checks' | 'dots' | 'diamonds' | 'zigzag' | 'scales' | 'triangles' | 'stars' | 'squares' | 'waves' | 'tartan' | 'flowers' | 'bricks' | 'steps' | 'eyes';

/** Fills an area with a woven or printed pattern. Clip it to the shape of the cloth. */
function weave(pen: Pen, kind: Weave, [x0, y0, x1, y1]: Area, base: string, second: string, third: string, step: number) {
  const { ctx } = pen;
  const s = Math.max(step, 5 / pen.pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [cols, rows] = [Math.ceil((x1 - x0) / s), Math.ceil((y1 - y0) / s)];
  const cells = (color: string, draw: (x: number, y: number, i: number, j: number) => void, test: (i: number, j: number) => boolean = () => true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = -1; i <= cols; i++) if (test(i, j)) draw(x0 + (i + 0.5) * s, y0 + (j + 0.5) * s, i, j);
    ctx.fill();
  };
  const odd = (i: number, j: number) => (i + j) % 2 === 0;
  const shape = (x: number, y: number, ...points: Dot[]) => {
    points.forEach(([dx, dy], i) => (i ? ctx.lineTo(x + dx * s, y + dy * s) : ctx.moveTo(x + dx * s, y + dy * s)));
    ctx.closePath();
  };
  const round = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r * s, y);
    ctx.arc(x, y, r * s, 0, TAU);
  };
  if (kind === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 3 ? second : third, x0 + (i + 0.25) * s, y0, s * (i % 3 ? 0.5 : 0.22), y1 - y0);
  else if (kind === 'bands') for (let j = 0; j < rows; j++) pen.flat(j % 3 ? second : third, x0, y0 + (j + 0.25) * s, x1 - x0, s * (j % 3 ? 0.5 : 0.22));
  else if (kind === 'checks') {
    cells(second, (x, y) => ctx.rect(x - s / 2, y - s / 2, s, s), odd);
    cells(third, (x, y) => round(x, y, 0.17), odd);
  } else if (kind === 'dots') cells(second, (x, y, i) => round(x, y, i % 2 ? 0.3 : 0.17));
  else if (kind === 'diamonds') {
    cells(second, (x, y) => shape(x, y, [0, -0.95], [0.95, 0], [0, 0.95], [-0.95, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.45], [0.45, 0], [0, 0.45], [-0.45, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.3], [0.3, 0], [0, 0.3], [-0.3, 0]), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'zigzag' || kind === 'waves') for (let j = -1; j <= rows; j++) pen.stroke(j % 2 ? second : third, s * (j % 2 ? 0.4 : 0.22), (c) => {
    for (let i = -1; i <= cols + 1; i++) {
      const [x, y] = [x0 + i * s, y0 + (j + (i % 2 ? 0.25 : 0.8)) * s];
      if (i < 0) c.moveTo(x, y);
      else if (kind === 'zigzag') c.lineTo(x, y);
      else c.bezierCurveTo(x - s / 2, y0 + (j + (i % 2 ? 0.8 : 0.25)) * s, x - s / 2, y, x, y);
    }
  });
  else if (kind === 'scales') for (let j = 0; j <= rows * 2 + 1; j++) for (let i = -1; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * s, y0 + j * s * 0.5];
    pen.disc(third, x, y, s * 0.52);
    pen.disc(j % 4 < 2 ? second : base, x, y, s * 0.4);
    if (pen.pixel * s > 12) pen.disc(third, x, y, s * 0.18);
  }
  else if (kind === 'triangles') {
    cells(second, (x, y) => shape(x, y, [-0.5, 0.5], [0, -0.5], [0.5, 0.5]));
    cells(third, (x, y) => shape(x, y, [-0.18, 0.5], [0, 0.12], [0.18, 0.5]));
  } else if (kind === 'stars') {
    const star = (r: number, inner: number): Dot[] => Array.from({ length: 16 }, (_, k) => polar(k % 2 ? inner : r, (k / 16) * TAU));
    cells(second, (x, y) => shape(x, y, ...star(0.98, 0.7)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, ...star(0.52, 0.32)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(second, (x, y) => shape(x, y, [0, -0.4], [0.4, 0], [0, 0.4], [-0.4, 0]), (i, j) => i % 2 !== 0 && j % 2 !== 0);
  } else if (kind === 'squares') {
    cells(second, (x, y) => ctx.rect(x - s * 0.8, y - s * 0.8, s * 1.6, s * 1.6), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(base, (x, y) => ctx.rect(x - s * 0.5, y - s * 0.5, s, s), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.26, y - s * 0.26, s * 0.52, s * 0.52), (i, j) => i % 2 === 0 && j % 2 === 0);
  } else if (kind === 'tartan') {
    for (let i = 0; i < cols; i += 2) pen.flat(withAlpha(second, 0.6), x0 + i * s, y0, s, y1 - y0);
    for (let j = 0; j < rows; j += 2) pen.flat(withAlpha(second, 0.6), x0, y0 + j * s, x1 - x0, s);
    for (let i = 1; i < cols; i += 2) pen.flat(third, x0 + (i + 0.42) * s, y0, s * 0.16, y1 - y0);
    for (let j = 1; j < rows; j += 2) pen.flat(third, x0, y0 + (j + 0.42) * s, x1 - x0, s * 0.16);
  } else if (kind === 'flowers') {
    cells(second, (x, y) => {
      for (let k = 0; k < 5; k++) round(x + Math.cos(k * 1.257) * s * 0.42, y + Math.sin(k * 1.257) * s * 0.42, 0.32);
    }, (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.26), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.15), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'bricks') cells(second, (x, y, _, j) => ctx.roundRect(x - s * 0.9 + (j % 2) * s, y - s * 0.38, s * 1.8, s * 0.76, s * 0.12), (i) => i % 2 === 0);
  else if (kind === 'steps') {
    cells(second, (x, y) => {
      ctx.rect(x - s, y - s * 0.34, s * 2, s * 0.68);
      ctx.rect(x - s * 0.34, y - s, s * 0.68, s * 2);
    }, (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.3, y - s * 0.3, s * 0.6, s * 0.6), (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.4, y - s * 0.4, s * 0.8, s * 0.8), (i, j) => Math.abs(i + j) % 4 === 2 && j % 2 === 0);
  } else if (kind === 'eyes') {
    cells(second, (x, y) => {
      ctx.moveTo(x + s * 0.95, y);
      ctx.ellipse(x, y, s * 0.95, s * 0.46, 0, 0, TAU);
    }, (i, j) => odd(i, j));
    cells(third, (x, y) => round(x, y, 0.27), (i, j) => odd(i, j));
  }
}

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

type Triangle = readonly [Dot, Dot, Dot];

interface Room {
  look: Look;
  wall: string;
  /** Tones of the glass, from the brightest to the darkest */
  glass: string[];
  colors: string[];
  gold: string;
  beak: string;
}

// ── Birds. They look to the right, the middle is (0, 0), and they are about 1 tall. ─────────

interface Plumage {
  /** Which places of the palette the body, the wing and the breast take */
  paint: readonly [number, number, number];
  cloth: Weave | 'plain';
  beak: 'short' | 'long' | 'hook' | 'huge' | 'flat';
  crest: 'none' | 'fan' | 'spikes' | 'curl' | 'ears' | 'dots';
  neck?: number;
  mask?: boolean;
}

const PLUMAGES: readonly Plumage[] = [
  { paint: [0, 1, 7], cloth: 'scales', beak: 'short', crest: 'none', mask: true },
  { paint: [2, 3, 7], cloth: 'stripes', beak: 'long', crest: 'spikes' },
  { paint: [7, 0, 2], cloth: 'plain', beak: 'hook', crest: 'curl' },
  { paint: [8, 2, 7], cloth: 'plain', beak: 'huge', crest: 'none', mask: true },
  { paint: [3, 4, 0], cloth: 'diamonds', beak: 'short', crest: 'fan' },
  { paint: [4, 5, 7], cloth: 'zigzag', beak: 'long', crest: 'fan' },
  { paint: [5, 7, 2], cloth: 'dots', beak: 'flat', crest: 'none', neck: 0.24 },
  { paint: [1, 2, 7], cloth: 'eyes', beak: 'short', crest: 'dots', neck: 0.14 },
  { paint: [8, 7, 7], cloth: 'plain', beak: 'short', crest: 'none' },
  { paint: [6, 3, 7], cloth: 'waves', beak: 'hook', crest: 'spikes' },
  { paint: [2, 0, 6], cloth: 'triangles', beak: 'short', crest: 'curl' },
  { paint: [0, 7, 3], cloth: 'checks', beak: 'huge', crest: 'spikes' },
];

function bird(pen: Pen, room: Room, kind: number, glass: string, mood: 'calm' | 'love' | 'stare' = 'calm') {
  const { look, colors } = room;
  const { paint, cloth, beak, crest, neck = 0, mask } = PLUMAGES[wrap(kind, PLUMAGES.length)];
  const shade = (i: number) => (i === 7 ? look.pale : i === 8 ? lerpColor(look.ink, look.pale, 0.06) : colors[wrap(i + Math.floor(kind / PLUMAGES.length), colors.length)]);
  const body = distinct(glass, [shade(paint[0]), ...colors, look.ink], 80);
  const wing = distinct(body, [shade(paint[1]), ...colors, look.pale, look.ink], 90);
  const breast = distinct(body, [shade(paint[2]), look.pale, look.ink], 90);
  const up = -neck;
  const [hx, hy] = [0.14 + neck * 0.2, -0.27 + up];
  // Tail
  for (const [dx, k] of [[-0.62, 0.3], [-0.56, 0.42], [-0.44, 0.5]] as const) pen.limb(k === 0.42 ? body : wing, [[-0.14, 0.14], [dx, k]], [0.07, 0.045]);
  for (const s of [-0.02, 0.09]) pen.line(room.beak, 0.026, [s, 0.36], [s + 0.02, 0.54]);
  // Crest behind the head
  if (crest === 'fan') for (let i = 0; i < 6; i++) {
    const tip = polar(0.42, -2.7 + i * 0.34, hx - 0.03, hy);
    pen.limb(i % 2 ? wing : breast, [[hx - 0.02, hy - 0.06], tip], [0.03, 0.042]);
  }
  if (crest === 'spikes') for (let i = 0; i < 4; i++) {
    const tip = polar(0.36 - i * 0.02, -2.75 + i * 0.36, hx, hy);
    pen.poly(wing, [polar(0.15, -2.9 + i * 0.36, hx, hy), tip, polar(0.15, -2.5 + i * 0.36, hx, hy)]);
  }
  if (crest === 'dots') for (let i = 0; i < 5; i++) {
    const tip = polar(0.34, -2.3 + i * 0.3, hx, hy);
    pen.line(wing, 0.018, [hx, hy], tip);
    pen.ball(breast, ...tip, 0.036);
  }
  if (crest === 'curl') pen.curve(wing, 0.06, [[hx - 0.05, hy - 0.14], [hx - 0.1, hy - 0.3], [hx + 0.02, hy - 0.4], [hx + 0.1, hy - 0.32], [hx + 0.03, hy - 0.28]]);
  const trace = (c: Ctx) => traceSmooth(c, [[hx, hy - 0.2], [hx + 0.18, hy - 0.06], [hx + 0.13, hy + 0.12], [0.24, 0.02], [0.24, 0.24], [0.04, 0.4], [-0.2, 0.3], [-0.32, 0.08], [-0.16, -0.08], [hx - 0.17, hy + 0.08], [hx - 0.17, hy - 0.1]]);
  pen.form(body, trace);
  pen.clip(trace, () => {
    pen.blob(breast, [[0.12, -0.12], [0.34, 0], [0.32, 0.36], [0.06, 0.46], [0.02, 0.2]], 0);
    if (mask) pen.disc(breast, hx + 0.12, hy + 0.02, 0.16, 0.13);
  });
  // Wing with rows of feathers
  const fold = (c: Ctx) => traceSmooth(c, [[0.08, -0.06], [0.1, 0.12], [-0.08, 0.26], [-0.44, 0.32], [-0.26, 0.06], [-0.12, -0.08]]);
  pen.form(wing, fold);
  pen.clip(fold, () => {
    if (cloth !== 'plain') weave(pen, cloth, [-0.46, -0.1, 0.12, 0.34], wing, body, breast, 0.09);
    else for (const [x, y] of [[0, 0.06], [-0.1, 0.13], [-0.2, 0.2], [-0.02, 0.17]]) pen.arc(body, 0.026, x, y, 0.08, 0.1, 2.2);
  });
  // Beak
  const bill = distinct(glass, [room.beak, look.ink, look.pale], 60);
  const bx = hx + 0.15;
  if (beak === 'short') pen.poly(bill, [[bx - 0.01, hy - 0.08], [bx + 0.16, hy + 0.01], [bx - 0.02, hy + 0.06]]);
  else if (beak === 'long') pen.poly(bill, [[bx - 0.01, hy - 0.05], [bx + 0.36, hy + 0.05], [bx - 0.02, hy + 0.05]]);
  else if (beak === 'hook') pen.blob(bill, [[bx - 0.03, hy - 0.1], [bx + 0.1, hy - 0.08], [bx + 0.13, hy + 0.08], [bx + 0.05, hy + 0.05], [bx - 0.03, hy + 0.07]]);
  else if (beak === 'huge') {
    pen.blob(bill, [[bx - 0.04, hy - 0.11], [bx + 0.16, hy - 0.11], [bx + 0.36, hy + 0.06], [bx + 0.32, hy + 0.13], [bx + 0.12, hy + 0.08], [bx - 0.04, hy + 0.09]]);
    pen.line(look.ink, 0.016, [bx, hy], [bx + 0.18, hy], [bx + 0.3, hy + 0.08]);
  } else pen.blob(bill, [[bx - 0.02, hy - 0.05], [bx + 0.14, hy - 0.04], [bx + 0.22, hy + 0.08], [bx + 0.18, hy + 0.14], [bx + 0.1, hy + 0.06], [bx - 0.03, hy + 0.05]]);
  // Eye
  const near2 = mask ? breast : body;
  const eye = distinct(near2, [look.ink, look.pale], 110);
  if (mood === 'love') pen.arc(eye, 0.028, hx + 0.06, hy - 0.02, 0.045, 1.1 * Math.PI, 1.9 * Math.PI);
  else {
    const r = mood === 'stare' ? 0.056 : 0.042;
    pen.disc(eye, hx + 0.06, hy - 0.045, r);
    pen.disc(distinct(eye, [near2], 60), hx + 0.074, hy - 0.058, r * 0.36);
  }
}

function heart(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.at(x, y, r, (p) => p.form(color, (c) => {
    c.moveTo(0, 0.9);
    c.bezierCurveTo(-1.5, -0.1, -0.8, -1.1, 0, -0.4);
    c.bezierCurveTo(0.8, -1.1, 1.5, -0.1, 0, 0.9);
  }));
}

// ── Pieces of glass ─────────

const length = (a: Dot, b: Dot) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Middle and radius of the largest circle inside */
function inner([a, b, c]: Triangle): { at: Dot; r: number } {
  const [la, lb, lc] = [length(b, c), length(c, a), length(a, b)];
  const around = la + lb + lc;
  const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  return { at: [(a[0] * la + b[0] * lb + c[0] * lc) / around, (a[1] * la + b[1] * lb + c[1] * lc) / around], r: (2 * area) / around };
}

interface Guest {
  kind: number;
  turn: number;
  mirror: boolean;
  mood: 'calm' | 'love' | 'stare';
}

function shard(pen: Pen, room: Room, whole: Triangle, tone: number, slip: number, guest: Guest | null) {
  const { look } = room;
  const { at, r } = inner(whole);
  const keep = 1 - Math.min(0.16, 0.017 / r);
  const spin = (slip - 0.5) * 0.09;
  const corners = whole.map(([x, y]): Dot => {
    const [dx, dy] = [(x - at[0]) * keep, (y - at[1]) * keep];
    return [at[0] + dx * Math.cos(spin) - dy * Math.sin(spin), at[1] + dx * Math.sin(spin) + dy * Math.cos(spin)];
  });
  const glass = room.glass[Math.floor(tone * room.glass.length)];
  pen.facet(withAlpha(look.ink, 0.42), ...corners.map(([x, y]): Dot => [x + 0.02, y + 0.03]));
  pen.facet(glass, ...corners);
  const trace = (c: Ctx) => {
    for (const corner of corners) c.lineTo(...corner);
    c.closePath();
  };
  pen.clip(trace, () => {
    // Two flat bands of light run over every piece
    const lean = 0.6 + tone * 0.5;
    const bright = lerpColor(glass, look.pale, 0.5);
    for (const [d, w] of [[-0.75, 0.34], [-0.25, 0.12]]) pen.at(at[0], at[1], r, (p) => p.flat(bright, d, -4, w, 8), lean);
    if (guest) pen.at(at[0], at[1] + r * 0.06, r * 1.86, (p) => bird(p, room, guest.kind, glass, guest.mood), guest.turn, guest.mirror, 0.018);
    // The cut edges: light on one side, dark on the other
    for (let i = 0; i < 3; i++) {
      const [a, b] = [corners[i], corners[(i + 1) % 3]];
      const [nx, ny] = [b[1] - a[1], a[0] - b[0]];
      const out = (at[0] - a[0]) * nx + (at[1] - a[1]) * ny > 0 ? -1 : 1;
      const lit = (nx * -0.6 + ny * -0.8) * out > 0;
      pen.line(lit ? look.pale : lerpColor(glass, look.ink, 0.45), Math.min(0.03, r * 0.13), a, b);
    }
  });
  if (r * pen.pixel > 5) pen.stroke(lerpColor(look.ink, glass, 0.2), 0.008, trace);
}

/** An empty frame that is relieved about it */
function emptyFrame(pen: Pen, room: Room) {
  const { look, gold, wall } = room;
  const dark = deep(look, gold, 0.45);
  const oval = (rx: number, ry: number) => (c: Ctx) => c.ellipse(0, 0, rx, ry, 0, 0, TAU);
  pen.at(0.03, 0.05, 1, (p) => p.stroke(withAlpha(look.ink, 0.4), 0.13, oval(0.4, 0.53)));
  for (let i = 0; i < 20; i++) pen.ball(i % 2 ? gold : light(look, gold, 0.35), Math.cos((i / 20) * TAU) * 0.47, Math.sin((i / 20) * TAU) * 0.61, 0.048);
  pen.ball(wall, 0, 0, 0.41, 0.55);
  pen.stroke(dark, 0.1, oval(0.4, 0.54));
  pen.stroke(gold, 0.076, oval(0.4, 0.54));
  pen.stroke(light(look, gold, 0.5), 0.016, oval(0.415, 0.555));
  for (const s of [-1, 1]) pen.curve(gold, 0.045, [[0, -0.62], [s * 0.13, -0.74], [s * 0.27, -0.7], [s * 0.24, -0.61], [s * 0.17, -0.65]]);
  pen.ball(room.colors[0], 0, -0.66, 0.06);
  // The nail that holds it, and a calm face
  const face = distinct(wall, [gold, look.pale, look.ink], 80);
  for (const s of [-1, 1]) pen.arc(face, 0.026, s * 0.13, -0.05, 0.06, 0.1 * Math.PI, 0.9 * Math.PI);
  pen.arc(face, 0.026, 0, 0.05, 0.11, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** The magpie takes the largest piece */
function thief(pen: Pen, room: Room) {
  const { look } = room;
  const black = lerpColor(look.ink, room.colors[0], 0.08);
  const edge = lerpColor(look.ink, look.pale, 0.55);
  const form = (color: string, points: readonly Dot[]) => pen.form(color, (c) => traceSmooth(c, points), 0.018, edge);
  form(black, [[-0.2, 0.1], [-0.5, 0.24], [-0.96, 0.5], [-0.9, 0.58], [-0.4, 0.42], [-0.08, 0.28]]);
  form(black, [[0.02, -0.06], [-0.06, -0.46], [-0.34, -0.8], [-0.5, -0.72], [-0.5, -0.4], [-0.3, 0.02], [-0.1, 0.16]]);
  form(look.pale, [[-0.08, -0.12], [-0.16, -0.42], [-0.32, -0.62], [-0.36, -0.4], [-0.24, -0.1]]);
  form(black, [[0.22, -0.24], [0.4, -0.2], [0.46, -0.06], [0.34, 0.12], [0.16, 0.3], [-0.1, 0.32], [-0.26, 0.18], [-0.1, 0], [0.1, -0.12]]);
  form(look.pale, [[0.3, 0.12], [0.14, 0.3], [-0.08, 0.31], [-0.04, 0.2], [0.14, 0.1]]);
  pen.poly(room.beak, [[0.43, -0.12], [0.66, -0.02], [0.42, 0.02]]);
  pen.disc(look.pale, 0.34, -0.1, 0.035);
  pen.disc(look.ink, 0.35, -0.1, 0.02);
  for (const x of [0, 0.08]) pen.line(edge, 0.024, [x, 0.3], [x - 0.12, 0.42]);
  // The loot
  shard(pen, room, [[0.56, -0.12], [1.04, 0.1], [0.58, 0.46]], 0, 0.5, { kind: 3, turn: 0.3, mirror: false, mood: 'stare' });
}

// scheme-mode: semantic — bg for wall and glass, foregrounds for the plumage
export const brokenMirrorBirds: PatternGenerator = {
  name: 'broken-mirror-birds',
  displayName: 'Broken Mirror Birds',
  description:
    'A mirror broke and every piece kept a bird: smaller pieces have smaller birds, one looks at himself in the next piece, two halves have fallen in love, a magpie carries off the largest, and the frame is empty and relieved.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shardSize = getParam(options, paramDefs, 'shardSize');
    const levels = getParam(options, paramDefs, 'levels');
    const birds = getParam(options, paramDefs, 'birds');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.56, 96) * shardSize;
    const [slideX, slideY, turnRoll, wallRoll] = rolls(forkRand(rand), 4);
    const kindOf = dealer(forkRand(rand), PLUMAGES.length);
    const [cornerAt, pieceAt, guestAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const wallHue = pick(look.brights, wallRoll);
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 205);
    const glassBase = lerpColor(pale, blue, 0.14);
    const room: Room = {
      look,
      wall: toned(look, lerpColor(wallHue, ink, 0.2), night ? 0.2 : 0.28),
      glass: [0, 0.16, 0.3, 0.44].map((by) => lerpColor(glassBase, blue, by)),
      colors: look.brights.map((color) => toned(look, color, 0.52)),
      gold: near(look, 44, 0.72),
      beak: look.single ? lerpColor(ink, pale, 0.3) : near(look, 36, 0.66),
    };

    const turn = (turnRoll - 0.5) * 0.7;
    const visible = pictureTest({ width, height }, { unit, angle: turn });
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(turn);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const far = Math.hypot(width, height) / 2 / unit + 0.2;
    const [offX, offY] = [slideX - 0.5, slideY - 0.5];

    // Wallpaper behind the pieces
    pen.flat(room.wall, -far, -far, far * 2, far * 2);
    const print = lerpColor(room.wall, wallHue, 0.5);
    for (const i of span(-far, far, 0.22, offX)) for (const j of span(-far, far, 0.22, offY)) {
      const [x, y] = [offX + (i + wrap(j, 2) * 0.5) * 0.22, offY + j * 0.22];
      if (visible(x, y, 0.1)) pen.facet(print, [x, y - 0.075], [x + 0.045, y], [x, y + 0.075], [x - 0.045, y]);
    }

    const size = 1.3;
    const corner = (col: number, row: number): Dot => {
      const [dx, dy] = rolls(cornerAt(col, row), 2);
      return [offX + (col + (dx - 0.5) * 0.5) * size, offY + (row + (dy - 0.5) * 0.5) * size];
    };
    const later: (() => void)[] = [];

    /** The rule: cut the longest edge and go on with both halves */
    const split = (piece: Triangle, level: number, path: number, col: number, row: number) => {
      const { at, r } = inner(piece);
      const reach = Math.max(...piece.map((p) => length(p, at)));
      if (!visible(at[0], at[1], reach + 0.06)) return;
      const [stop, cut, tone, slip, lost, there] = rolls(pieceAt(col, row, path), 6);
      const chance = [0.12, 0.26, 0.36, 0.42, 0.5, 0.55, 0.6][Math.min(6, level)];
      if (level >= levels || (level > 0 && stop < chance) || r < 0.045 || r * unit < 5) {
        if (lost < 0.035 && level > 1) return;
        const [turnBy, side, story] = rolls(guestAt(col, row, path), 3);
        const kind = kindOf(path * 5 + col * 3 + row * 7) + PLUMAGES.length * Math.floor(story * 3);
        shard(pen, room, piece, tone, slip, there < birds ? { kind, turn: -turn + (turnBy - 0.5) * 1.1, mirror: side < 0.5, mood: 'calm' } : null);
        return;
      }
      const lengths = [0, 1, 2].map((i) => length(piece[i], piece[(i + 1) % 3]));
      const i = lengths.indexOf(Math.max(...lengths));
      const [a, b, c] = [piece[i], piece[(i + 1) % 3], piece[(i + 2) % 3]];
      const middle = between(a, b, 0.36 + cut * 0.28);
      const halves: [Triangle, Triangle] = [[a, middle, c], [middle, b, c]];
      // Now and then two halves stay together
      if (level > 0 && lost > 0.8 && r > 0.1) {
        const love = there < 0.55;
        const [first, second] = halves.map((half) => inner(half).at);
        const heading = Math.atan2(second[1] - first[1], second[0] - first[0]);
        const flip = Math.abs(heading + turn) > Math.PI / 2 && Math.abs(heading + turn) < Math.PI * 1.5;
        const kind = kindOf(path * 3 + col + row * 5) + PLUMAGES.length * Math.floor(slip * 3);
        halves.forEach((half, k) => shard(pen, room, half, k ? tone : 1 - tone, 0.5, { kind: love && k ? kind + 4 : kind, turn: -turn, mirror: (k === 1) !== flip, mood: love ? 'love' : 'stare' }));
        const spot = between(middle, c, 0.36);
        if (love) later.push(() => pen.at(...spot, 1, (p) => heart(p, look.single ? room.colors[0] : near(look, 0, 0.52), 0, 0, Math.min(0.1, r * 0.3)), -turn));
        return;
      }
      split(halves[0], level + 1, path * 2 + 1, col, row);
      split(halves[1], level + 1, path * 2 + 2, col, row);
    };

    for (const row of span(-far, far, size, offY)) for (const col of span(-far, far, size, offX)) {
      const [a, b, c, d] = [corner(col, row), corner(col + 1, row), corner(col + 1, row + 1), corner(col, row + 1)];
      const [way, x, y, lean] = rolls(cornerAt(col, row, 5), 4);
      const pair: [Triangle, Triangle] = way < 0.5 ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]];
      split(pair[0], 0, 0, col, row);
      split(pair[1], 0, 1000, col, row);
      const story = wrap(col + row * 3, 7);
      if (story !== 0 && story !== 3) continue;
      const at: Dot = [offX + (col + 0.3 + x * 0.4) * size, offY + (row + 0.3 + y * 0.4) * size];
      if (visible(...at, 1)) later.push(() => pen.at(...at, story ? 0.62 : 0.74, (p) => (story ? thief(p, room) : emptyFrame(p, room)), -turn + (lean - 0.5) * 0.5, lean < 0.5));
    }
    for (const draw of later) draw();
    ctx.restore();
  },
};
