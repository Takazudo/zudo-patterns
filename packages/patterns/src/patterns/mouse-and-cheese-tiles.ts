import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play (plain to patterned)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'mischief', label: 'Mischief (well behaved to busy)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── The outline. A mouse and a wedge of cheese share every edge, so three lines make both. ─────────

const WIDE = 1.5;
const TALL = 1.24;
const paws = (x: number): Dot[] => [[x - 0.15, 0.004], [x - 0.08, 0.055], [x + 0.04, 0.07], [x + 0.12, 0.045], [x + 0.17, 0.004]];
/** Under the mouse, and on top of the cheese below it. It repeats twice, so that rows can shift by half a tile */
const FEET: readonly Dot[] = [[0, 0], [0.1, 0], ...paws(0.375), [0.75, -0.015], ...paws(1.125), [1.4, 0], [WIDE, 0]];
/** From the nose over the ear and the back to the tip of the tail */
const BACK: readonly Dot[] = [[0, TALL], [0.045, 1.15], [0.18, 1.06], [0.33, 0.95], [0.405, 0.84], [0.365, 0.7], [0.4, 0.54], [0.54, 0.45], [0.695, 0.49], [0.78, 0.62], [0.775, 0.74], [0.88, 0.69], [1.03, 0.585], [1.17, 0.47], [1.275, 0.33], [1.36, 0.16], [1.43, 0.05], [WIDE, 0]];
/** From the tip of the tail down to the next nose: the rind of the next cheese */
const RIND: readonly Dot[] = [[0, 0], [0.05, 0.1], [0.08, 0.28], [0.115, 0.52], [0.13, 0.78], [0.065, 1.03], [0.015, 1.17], [0, TALL]];

function follow(ctx: Ctx, points: readonly Dot[], start: boolean) {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  if (start) ctx.moveTo(...points[0]);
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
}
const mouseShape = (ctx: Ctx) => {
  follow(ctx, BACK, true);
  follow(ctx, RIND.map(([x, y]): Dot => [x + WIDE, y]), false);
  follow(ctx, FEET.map(([x, y]): Dot => [x, y + TALL]).reverse(), false);
  ctx.closePath();
};
const cheeseShape = (ctx: Ctx) => {
  follow(ctx, FEET, true);
  follow(ctx, [...BACK].reverse(), false);
  follow(ctx, [...RIND].reverse(), false);
  ctx.closePath();
};
/** Where the body ends and the tail begins */
const tailShape = (ctx: Ctx) => {
  ctx.moveTo(1.1, 0.53);
  ctx.quadraticCurveTo(1.36, 0.37, 1.68, 0.64);
  ctx.lineTo(1.75, -0.1);
  ctx.lineTo(1.1, -0.1);
  ctx.closePath();
};

interface Tile {
  pen: Pen;
  own: readonly number[];
  color: (index: number) => string;
  /** The coat of the mouse or the inside of the cheese */
  base: string;
  dark: string;
  pink: string;
  cheese: readonly string[];
  /** 0 to 1 */
  play: number;
  line: number;
}

// ── Coats and jumpers. The body lies between x = 0.7 and 1.65, y = 0.45 and 1.3. ─────────

/** The part that clothes cover: all of the body behind the neck */
const torso = (ctx: Ctx) => {
  ctx.moveTo(0.8, 0.6);
  ctx.quadraticCurveTo(0.62, 0.95, 0.72, 1.4);
  ctx.lineTo(1.75, 1.4);
  ctx.lineTo(1.75, 0.3);
  ctx.closePath();
};
const steps = (from: number, to: number, count: number) => Array.from({ length: count + 1 }, (_, i) => mix(from, to, i / count));
/** Lines that run round the body like ribs */
const rib = (x: number): Dot[] => [[x + 0.1, 0.35], [x - 0.02, 0.75], [x - 0.02, 1.05], [x + 0.06, 1.35]];
const CLOTHS: readonly ((tile: Tile, cloth: string, trim: string, more: string) => void)[] = [
  // Broad stripes
  ({ pen }, cloth, trim) => {
    pen.flat(cloth, 0.5, 0.2, 1.4, 1.3);
    for (const x of [0.84, 1.04, 1.24, 1.44, 1.64]) pen.curve(trim, 0.085, rib(x));
  },
  // Dots
  ({ pen }, cloth, trim) => {
    pen.flat(cloth, 0.5, 0.2, 1.4, 1.3);
    for (let i = 0; i < 7; i++) for (let k = 0; k < 7; k++) pen.disc(trim, 0.76 + i * 0.16 + (k % 2) * 0.08, 0.42 + k * 0.14, 0.04);
  },
  // A jumper for the winter
  ({ pen }, cloth, trim, more) => {
    pen.flat(cloth, 0.5, 0.2, 1.4, 1.3);
    const zigzag = (y: number, color: string, wide: number) => pen.line(color, wide, ...steps(0.6, 1.8, 16).map((x, i): Dot => [x, y + (i % 2 ? 0.045 : -0.045)]));
    zigzag(0.64, trim, 0.045);
    zigzag(0.78, more, 0.045);
    zigzag(1.12, trim, 0.045);
    for (const x of steps(0.78, 1.68, 6)) pen.facet(trim, [x, 0.89], [x + 0.045, 0.95], [x, 1.01], [x - 0.045, 0.95]);
    pen.line(more, 0.05, [0.6, 1.22], [1.8, 1.22]);
  },
  // Checks
  ({ pen }, cloth, trim, more) => {
    pen.flat(cloth, 0.5, 0.2, 1.4, 1.3);
    for (const x of steps(0.72, 1.74, 5)) pen.flat(withAlpha(trim, 0.55), x - 0.05, 0.2, 0.1, 1.2);
    for (const y of steps(0.5, 1.28, 4)) pen.flat(withAlpha(trim, 0.55), 0.5, y - 0.05, 1.4, 0.1);
    for (const x of steps(0.72, 1.74, 5)) pen.line(more, 0.014, [x, 0.2], [x, 1.4]);
    for (const y of steps(0.5, 1.28, 4)) pen.line(more, 0.014, [0.5, y], [1.8, y]);
  },
  // Scales of cloth
  ({ pen }, cloth, trim) => {
    pen.flat(cloth, 0.5, 0.2, 1.4, 1.3);
    for (let k = 0; k < 8; k++) for (let i = 0; i < 9; i++) pen.arc(trim, 0.026, 0.68 + i * 0.15 + (k % 2) * 0.075, 0.38 + k * 0.125, 0.075, 0, Math.PI);
  },
  // Patchwork
  ({ pen, color, base }, cloth, trim, more) => {
    const tones = [cloth, trim, more, color(3), base];
    for (let i = 0; i < 6; i++) for (let k = 0; k < 5; k++) {
      const [x, y] = [0.62 + i * 0.2, 0.36 + k * 0.2];
      pen.flat(tones[(i * 2 + k * 3) % 5], x, y, 0.205, 0.205);
      if ((i + k) % 3 === 0) pen.disc(tones[(i * 2 + k * 3 + 2) % 5], x + 0.1, y + 0.1, 0.04);
      if ((i + k) % 3 === 1) for (const d of [0.05, 0.1, 0.15]) pen.line(tones[(i * 2 + k * 3 + 1) % 5], 0.02, [x + 0.03, y + d], [x + 0.17, y + d]);
    }
  },
];
function plainCoat({ pen, dark, own }: Tile) {
  // Short strokes of fur
  for (let i = 0; i < 9; i++) {
    const [x, y] = [0.86 + ((i * 0.618 + own[3]) % 1) * 0.66, 0.66 + (i / 9) * 0.5];
    pen.curve(dark, 0.02, [[x, y], [x + 0.04, y + 0.03], [x + 0.09, y + 0.03]]);
  }
}

// ── What mice do ─────────

type Eye = 'open' | 'closed' | 'sly';
function drawFace({ pen, base, dark, pink }: Tile, eye: Eye, smile = true) {
  const { look } = pen;
  const line = distinct(base, [look.pale, look.ink], 90);
  pen.ball(pink, 0.565, 0.645, 0.125, 0.13, 0, 0.016);
  pen.curve(dark, 0.022, [[0.745, 0.7], [0.72, 0.8], [0.74, 0.88]]);
  pen.disc(withAlpha(pink, 0.6), 0.52, 1.09, 0.07, 0.045);
  if (eye === 'closed') pen.arc(line, 0.026, 0.43, 0.965, 0.05, 0.2, Math.PI - 0.2);
  else {
    pen.disc(look.pale, 0.43, 0.98, 0.056, 0.062);
    pen.disc(look.ink, eye === 'sly' ? 0.41 : 0.418, 0.985, 0.036, 0.042);
    pen.disc(look.pale, 0.405, 0.97, 0.012);
    if (eye === 'sly') pen.line(line, 0.028, [0.35, 0.945], [0.5, 0.915]);
  }
  for (const [x, y] of [[0.36, 1.05], [0.39, 1.1], [0.37, 1.155]]) pen.curve(line, 0.01, [[0.15, 1.15], [0.26, mix(1.14, y, 0.4) - 0.012], [x, y]]);
  pen.ball(pink, 0.055, 1.175, 0.05, 0.046, 0, 0.016);
  if (smile) pen.curve(line, 0.02, [[0.13, 1.205], [0.21, 1.225], [0.3, 1.185]]);
}
const paw = (pen: Pen, coat: string, x: number, y: number, r = 0.055) => pen.ball(coat, x, y, r, r * 0.8, 0, 0.018);
function haunch({ pen, dark }: Tile) {
  pen.arc(dark, 0.024, 1.3, 1.08, 0.2, 2.7, 5.1);
}

interface Trick {
  eye: Eye;
  /** Clothes come from the list, or the mouse stays as it is */
  dressed?: boolean;
  draw: (tile: Tile) => void;
}
const TRICKS: readonly Trick[] = [
  // Asleep under a good blanket
  {
    eye: 'closed',
    dressed: true,
    draw: ({ pen, color, base }) => {
      const { look } = pen;
      pen.curve(distinct(base, [look.pale, color(2)], 60), 0.07, [[0.82, 0.6], [0.68, 0.9], [0.72, 1.32]]);
      paw(pen, light(look, base, 0.15), 0.6, 1.18);
    },
  },
  // Caught in the act
  {
    eye: 'open',
    draw: (tile) => {
      const { pen, base, cheese } = tile;
      haunch(tile);
      pen.poly(cheese[0], [[0.2, 1.28], [0.24, 1.12], [0.47, 1.18], [0.45, 1.3]], 0.02);
      pen.disc(deep(pen.look, cheese[0], 0.25), 0.33, 1.22, 0.026);
      pen.limb(base, [[0.76, 1.02], [0.6, 1.16], [0.47, 1.2]], [0.06, 0.05, 0.045]);
      for (const [x, y] of [[0.16, 1.25], [0.55, 1.27], [0.1, 1.23]]) pen.disc(cheese[0], x, y, 0.017);
    },
  },
  // Invited
  {
    eye: 'open',
    dressed: true,
    draw: ({ pen, color, base }) => {
      const { look } = pen;
      const silk = distinct(base, [near(look, 2, 0.5), color(2), look.pale], 90);
      pen.poly(silk, [[0.72, 1.08], [0.6, 0.98], [0.6, 1.2]], 0.018);
      pen.poly(silk, [[0.72, 1.08], [0.85, 0.98], [0.85, 1.2]], 0.018);
      pen.ball(silk, 0.72, 1.09, 0.035, 0.04, 0, 0.018);
      for (const y of [0.92, 1.08]) pen.disc(look.pale, 1.0, y, 0.024);
    },
  },
  // It has to be cut fairly
  {
    eye: 'open',
    draw: (tile) => {
      const { pen, color, base } = tile;
      const { look } = pen;
      haunch(tile);
      pen.stroke(near(look, 200, 0.7), 0.03, (c) => c.arc(0.43, 0.98, 0.085, 0, TAU));
      pen.line(near(look, 200, 0.7), 0.024, [0.51, 0.96], [0.66, 0.88]);
      const tape = distinct(base, [near(look, 48, 0.8), look.pale], 70);
      const [a, b]: [Dot, Dot] = [[0.86, 1.14], [1.52, 0.72]];
      pen.limb(tape, [a, b], [0.055, 0.055], 0.018);
      for (let i = 1; i < 12; i++) {
        const [x, y] = between(a, b, i / 12);
        pen.line(look.ink, 0.013, [x - 0.03, y - 0.045], [x - 0.03 + (i % 3 ? 0.014 : 0.028), y - 0.045 + (i % 3 ? 0.022 : 0.044)]);
      }
      paw(pen, light(look, base, 0.15), 0.86, 1.14, 0.06);
      pen.limb(color(2), [[0.66, 0.54], [0.8, 0.72]], [0.02, 0.02], 0.014);
    },
  },
  // Nobody has seen anything
  {
    eye: 'sly',
    draw: ({ pen, base }) => {
      const { look } = pen;
      pen.clip(torso, () => {
        pen.flat(look.pale, 0.5, 0.2, 1.4, 1.3);
        for (const x of [0.78, 0.96, 1.14, 1.32, 1.5, 1.68]) pen.curve(look.ink, 0.07, rib(x));
      });
      pen.blob(look.ink, [[0.3, 0.96], [0.44, 0.9], [0.58, 0.9], [0.66, 0.94], [0.56, 1.03], [0.44, 1.05], [0.33, 1.02]], 0);
      pen.disc(near(look, 55, 0.88), 0.43, 0.975, 0.045, 0.036);
      pen.disc(look.ink, 0.41, 0.978, 0.022, 0.028);
      paw(pen, light(look, base, 0.15), 0.62, 1.2);
    },
  },
  // To the rescue of all cheese
  {
    eye: 'sly',
    draw: (tile) => {
      const { pen, color, base } = tile;
      const { look } = pen;
      const cape = distinct(base, [near(look, 2, 0.5), color(1), color(2), look.pale], 90);
      pen.form(cape, (c) => {
        c.moveTo(0.78, 0.7);
        c.quadraticCurveTo(0.86, 0.98, 1.06, 1.06);
        c.quadraticCurveTo(1.24, 1.02, 1.32, 1.14);
        c.quadraticCurveTo(1.46, 1.04, 1.72, 1.12);
        c.lineTo(1.72, 0.3);
        c.closePath();
      }, 0.024);
      pen.poly(near(look, 48, 0.8), Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.05 : 0.115, i * (Math.PI / 5) - Math.PI / 2, 1.24, 0.79)), 0.016);
      pen.ball(near(look, 48, 0.8), 0.79, 0.76, 0.035, 0.035, 0, 0.016);
      paw(pen, light(look, base, 0.15), 0.6, 1.19);
    },
  },
  // It runs by itself, if somebody winds it up
  {
    eye: 'open',
    draw: ({ pen, dark, base }) => {
      const { look } = pen;
      const brass = distinct(base, [near(look, 45, 0.68), look.pale], 70);
      for (const x of [0.86, 1.5]) pen.curve(dark, 0.022, rib(x));
      for (const x of [0.86, 1.5]) for (const y of [0.62, 0.8, 0.98, 1.16]) pen.disc(brass, x - 0.045, y, 0.016);
      pen.ball(deep(look, base, 0.4), 1.18, 0.88, 0.05, 0.05, 0, 0.016);
      pen.limb(brass, [[1.18, 0.88], [1.18, 1.0]], [0.026, 0.026], 0.016);
      for (const side of [-1, 1]) {
        pen.ball(brass, 1.18 + side * 0.085, 1.05, 0.085, 0.065, side * 0.4, 0.018);
        pen.disc(base, 1.18 + side * 0.09, 1.05, 0.04, 0.028, side * 0.4);
      }
    },
  },
  // The trail is still warm
  {
    eye: 'open',
    dressed: true,
    draw: ({ pen, base, cheese }) => {
      const { look } = pen;
      pen.limb(near(look, 30, 0.42), [[0.46, 1.08], [0.66, 1.2]], [0.028, 0.034], 0.018);
      pen.ball(lerpColor(near(look, 200, 0.85), look.pale, 0.4), 0.34, 1.02, 0.13, 0.13, 0, 0.034);
      pen.disc(look.pale, 0.34, 1.02, 0.085);
      pen.disc(look.ink, 0.325, 1.03, 0.056);
      pen.disc(look.pale, 0.305, 1.005, 0.02);
      paw(pen, light(look, base, 0.15), 0.67, 1.19);
      for (const [x, y] of [[0.1, 1.24], [0.2, 1.255]]) pen.disc(cheese[1], x, y, 0.016);
    },
  },
];

function drawMouse(tile: Tile, trick: Trick | null, cloth: number | null) {
  const { pen, base, dark, pink, color } = tile;
  const { ctx, look } = pen;
  pen.clip(mouseShape, () => {
    pen.flat(base, -0.1, -0.1, 2, 1.6);
    // The belly is lighter
    pen.blob(light(look, base, 0.2), [[0.1, 1.25], [0.5, 1.13], [0.9, 1.16], [1.3, 1.2], [1.6, 1.24], [1.5, 1.4], [0.1, 1.4]], 0);
    if (cloth !== null && (!trick || trick.dressed)) {
      const wool = distinct(base, [color(1), color(2), look.pale], 80);
      const trim = distinct(wool, [color(2), color(3), look.pale, look.ink], 90);
      pen.clip(torso, () => CLOTHS[cloth](tile, wool, trim, distinct(wool, [look.pale, color(4), look.ink], 80)));
      pen.stroke(deep(look, wool, 0.6), 0.03, (c) => {
        c.moveTo(0.8, 0.6);
        c.quadraticCurveTo(0.62, 0.95, 0.72, 1.4);
      });
    } else if (trick === TRICKS[0]) pen.clip(torso, () => pen.flat(distinct(base, [color(1), color(2), look.pale], 80), 0.5, 0.2, 1.4, 1.3));
    else if (trick) plainCoat(tile);
    else {
      plainCoat(tile);
      haunch(tile);
    }
    pen.form(pink, tailShape, 0.034, look.ink);
    for (let i = 0; i < 4; i++) pen.curve(deep(look, pink, 0.22), 0.018, [[1.2 + i * 0.07, 0.36 - i * 0.09], [1.42 + i * 0.03, 0.4 - i * 0.095], [1.7, 0.47 - i * 0.1]]);
    for (const x of [0.375, 1.125]) for (const d of [-0.05, 0.02, 0.08]) pen.line(dark, 0.016, [x + d, 1.27], [x + d, 1.31]);
    drawFace(tile, trick?.eye ?? 'open', trick !== TRICKS[1]);
    trick?.draw(tile);
  });
  ctx.lineJoin = 'round';
}

// ── Kinds of cheese. The large part lies between x = 0.15 and 1.15, y = 0.1 and 0.45. ─────────

const hole = ({ pen, base }: Tile, x: number, y: number, r: number) => {
  pen.disc(deep(pen.look, base, 0.3), x, y, r, r * 0.92);
  pen.disc(deep(pen.look, base, 0.14), x + r * 0.16, y + r * 0.2, r * 0.76, r * 0.7);
};
const CHEESES: readonly { tone: number; draw: (tile: Tile) => void }[] = [
  { tone: 0, draw: (tile) => {
    for (const [x, y, r] of [[0.3, 0.33, 0.085], [0.62, 0.2, 0.07], [0.95, 0.24, 0.085], [0.24, 0.62, 0.06], [0.82, 0.42, 0.04], [0.45, 0.15, 0.035], [1.17, 0.13, 0.05], [0.25, 0.85, 0.035]]) hole(tile, x, y, r * (0.8 + tile.play * 0.35));
  } },
  // Blue
  { tone: 1, draw: ({ pen, play }) => {
    const vein = near(pen.look, 200, 0.38);
    const lines: Dot[][] = [[[0.14, 0.3], [0.3, 0.24], [0.42, 0.36], [0.6, 0.27], [0.76, 0.36]], [[0.6, 0.27], [0.72, 0.14], [0.9, 0.2], [1.12, 0.12]], [[0.3, 0.24], [0.34, 0.1]], [[0.2, 0.5], [0.3, 0.62], [0.2, 0.76], [0.26, 0.9]], [[0.9, 0.2], [0.94, 0.36], [0.86, 0.46]]];
    for (const points of lines.slice(0, 3 + Math.round(play * 2))) {
      pen.curve(withAlpha(vein, 0.35), 0.075, points);
      pen.curve(vein, 0.032, points);
    }
    for (const [x, y, r] of [[0.48, 0.16, 0.03], [0.2, 0.16, 0.025], [1.02, 0.26, 0.03], [0.16, 0.62, 0.02], [0.66, 0.42, 0.022]]) pen.disc(vein, x, y, r, r * 0.8);
  } },
  // With herbs
  { tone: 2, draw: ({ pen, play }) => {
    const { look } = pen;
    const leaf = near(look, 125, 0.4);
    for (let i = 0; i < 8 + Math.round(play * 12); i++) {
      const [x, y] = i % 4 === 3 ? [0.16 + ((i * 0.37) % 1) * 0.14, 0.5 + ((i * 0.23) % 1) * 0.36] : [0.16 + ((i * 0.755) % 1) * 1.05, 0.1 + ((i * 0.57 + 0.2) % 1) * 0.34];
      pen.disc(i % 5 === 0 ? near(look, 5, 0.5) : leaf, x, y, 0.034, 0.014, i * 1.3);
    }
    for (const [x, y, a] of [[0.36, 0.26, -0.5], [0.86, 0.22, 0.4]]) {
      pen.line(leaf, 0.016, [x, y], polar(0.17, a, x, y));
      for (let i = 1; i < 4; i++) for (const side of [-1, 1]) {
        const [px, py] = polar(i * 0.045, a, x, y);
        pen.disc(leaf, ...polar(0.036, a + side * 1, px, py), 0.036, 0.016, a + side * 0.9);
      }
    }
  } },
  // Old and crumbly, with crystals
  { tone: 3, draw: ({ pen, base, play }) => {
    const { look } = pen;
    for (const points of [[[0.12, 0.2], [0.3, 0.28], [0.34, 0.42]], [[0.56, 0.06], [0.62, 0.2], [0.78, 0.28], [0.8, 0.44]], [[1.0, 0.08], [0.96, 0.2], [1.08, 0.3]], [[0.16, 0.66], [0.28, 0.7]]] as Dot[][]) pen.line(deep(look, base, 0.32), 0.022, ...points);
    for (let i = 0; i < 6 + Math.round(play * 12); i++) {
      const [x, y] = i % 5 === 4 ? [0.2, 0.55 + ((i * 0.31) % 1) * 0.3] : [0.15 + ((i * 0.755) % 1) * 1.05, 0.1 + ((i * 0.57) % 1) * 0.32];
      pen.facet(light(look, base, 0.6), [x, y - 0.02], [x + 0.018, y], [x, y + 0.02], [x - 0.018, y]);
    }
  } },
  // Soft, and on its way out
  { tone: 4, draw: ({ pen, base, cheese }) => {
    const { look } = pen;
    const cream = cheese[0];
    pen.form(cream, (c) => {
      c.moveTo(0.02, 0.14);
      c.lineTo(1.6, 0.14);
      c.lineTo(1.2, 0.3);
      c.bezierCurveTo(1.12, 0.48, 1.04, 0.3, 0.96, 0.36);
      c.bezierCurveTo(0.9, 0.56, 0.8, 0.34, 0.7, 0.34);
      c.bezierCurveTo(0.56, 0.32, 0.56, 0.44, 0.44, 0.38);
      c.bezierCurveTo(0.36, 0.34, 0.36, 0.74, 0.27, 0.74);
      c.bezierCurveTo(0.18, 0.74, 0.24, 0.42, 0.06, 0.42);
      c.closePath();
    }, 0.02);
    for (let i = 0; i < 9; i++) pen.line(deep(look, base, 0.16), 0.014, [0.14 + i * 0.13, 0.055], [0.19 + i * 0.13, 0.085]);
    pen.limb(light(look, cream, 0.5), [[0.3, 0.21], [0.62, 0.2]], [0.016, 0.012], 0);
  } },
  // Two milks and a line of ash
  { tone: 0, draw: ({ pen, cheese, play }) => {
    const { look } = pen;
    pen.flat(cheese[2], -0.1, 0.27, 2, 1.2);
    pen.curve(deep(look, cheese[2], 0.65), 0.04, [[0, 0.27], [0.4, 0.25], [0.8, 0.28], [1.4, 0.25]]);
    for (let i = 0; i < 5 + Math.round(play * 6); i++) pen.disc(deep(look, cheese[i % 2 ? 0 : 2], 0.2), 0.2 + ((i * 0.618) % 1) * 0.86, i % 2 ? 0.12 + (i % 3) * 0.03 : 0.36 + (i % 3) * 0.03, 0.022, 0.016);
  } },
  // Marbled
  { tone: 3, draw: ({ pen, cheese, color }) => {
    const swirl = [cheese[1], near(pen.look, 125, 0.55), color(2)];
    for (const [i, y] of [0.12, 0.24, 0.36, 0.5, 0.64, 0.78].entries()) pen.curve(swirl[i % 3], i % 3 ? 0.035 : 0.05, [[0, y + 0.05], [0.25, y - 0.04], [0.5, y + 0.05], [0.75, y - 0.02], [1.0, y + 0.06], [1.4, y - 0.05]]);
  } },
];

/** Something small that does not belong there */
const GUESTS: readonly ((tile: Tile) => void)[] = [
  // A hole with somebody in it
  (tile) => {
    const { pen, pink, color } = tile;
    const { look } = pen;
    pen.ball(deep(look, tile.base, 0.72), 0.62, 0.26, 0.15, 0.145, 0, 0.024);
    pen.clip((c) => c.ellipse(0.62, 0.26, 0.15, 0.145, 0, 0, TAU), () => {
      for (const x of [0.565, 0.665]) {
        pen.disc(look.pale, x, 0.25, 0.034, 0.04);
        pen.disc(look.ink, x + 0.008, 0.255, 0.018, 0.022);
      }
      pen.disc(pink, 0.615, 0.32, 0.028, 0.022);
    });
    for (const x of [0.5, 0.73]) pen.ball(color(1), x, 0.37, 0.042, 0.034, 0, 0.014);
  },
  // Somebody was here first
  ({ pen, color }) => {
    pen.line(pen.look.night ? pen.look.pale : pen.look.ink, 0.02, [0.62, 0.36], [0.62, 0.1]);
    pen.poly(color(2), [[0.63, 0.1], [0.85, 0.16], [0.63, 0.23]], 0.018);
    pen.disc(pen.look.pale, 0.7, 0.163, 0.022);
  },
  // Out by the ladder
  ({ pen, base }) => {
    const wood = distinct(base, [near(pen.look, 28, 0.36), pen.look.ink], 80);
    for (const x of [0.17, 0.27]) pen.line(wood, 0.022, [x + 0.12, 0.2], [x, 0.82]);
    for (let i = 0; i < 6; i++) pen.line(wood, 0.02, [0.27 - i * 0.019, 0.28 + i * 0.1], [0.37 - i * 0.019, 0.28 + i * 0.1]);
  },
  // Stitched together again
  ({ pen, base }) => {
    const thread = distinct(base, [near(pen.look, 2, 0.45), pen.look.ink], 80);
    pen.curve(deep(pen.look, base, 0.4), 0.02, [[0.42, 0.12], [0.56, 0.24], [0.72, 0.26], [0.92, 0.38]]);
    for (const [x, y, a] of [[0.47, 0.17, 2.3], [0.55, 0.235, 2.2], [0.64, 0.255, 1.8], [0.73, 0.265, 1.9], [0.81, 0.31, 2.2], [0.88, 0.355, 2.2]]) pen.line(thread, 0.018, polar(0.04, a, x, y), polar(-0.04, a, x, y));
  },
];

function drawCheese(tile: Tile, kind: number, rindColor: string, guest: number | null) {
  const { pen, base } = tile;
  const { look } = pen;
  pen.clip(cheeseShape, () => {
    pen.flat(base, -0.1, -0.1, 1.8, 1.5);
    CHEESES[kind].draw(tile);
    if (guest !== null) GUESTS[guest](tile);
    // The rind goes on where the tail of the neighbour ends
    pen.stroke(look.ink, 0.17 + 0.034, (c) => follow(c, RIND, true));
    pen.stroke(rindColor, 0.17, (c) => follow(c, RIND, true));
    pen.stroke(light(look, rindColor, 0.45), 0.024, (c) => follow(c, RIND.map(([x, y]): Dot => [x + 0.045, y]), true));
    // Light on the upper edge
    pen.stroke(light(look, base, 0.55), 0.045, (c) => follow(c, FEET.slice(1).map(([x, y]): Dot => [x + 0.02, y + 0.03]), true));
  });
}

export const mouseAndCheeseTiles: PatternGenerator = {
  name: 'mouse-and-cheese-tiles',
  displayName: 'Mouse and Cheese Tiles',
  description: 'Mice and wedges of cheese fit into each other without a gap: the ear is a bite in the cheese, and the tail goes on as the rind. Some mice nibble, sleep, measure or wear a bow tie, and now and then somebody looks out of a hole.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order] = [forkPlaces(rand), forkRand(rand)];
    const [slideX, slideY, firstColor, firstCheese, firstTrick, firstGuest, firstCloth, slant] = rolls(order, 8);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const play = getParam(options, paramDefs, 'patternPlay');
    const mischief = getParam(options, paramDefs, 'mischief');
    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), tileSize * 0.315, 74);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const turn = (slant < 0.5 ? -1 : 1) * (0.05 + slant * 0.05);
    ctx.rotate(turn);
    const reach = (Math.abs(Math.cos(turn)) * width + Math.abs(Math.sin(turn)) * height) / 2 / unit;
    const depth = (Math.abs(Math.sin(turn)) * width + Math.abs(Math.cos(turn)) * height) / 2 / unit;
    const line = Math.max(0.036, 2 / unit);
    const pen = new Pen(ctx, look, unit, 0.018);

    // Cheese is warm and light, mice are everything else and darker
    const gold = look.single ? brights[0] : nearestHue(brights, 45);
    const amber = look.single ? brights[0] : lerpColor(gold, nearestHue(brights, 15), 0.35);
    const cheese = look.single ? [0.8, 0.95, 0.7, 0.62, 1].map((level) => toned(look, brights[0], level)) : [toned(look, gold, 0.8), toned(look, gold, 0.95), toned(look, gold, 0.7), toned(look, amber, 0.68), lerpColor(pale, gold, 0.1)];
    const furs = (look.single ? [0.12, 0.34, 0.22, 0.42] : [...brights, lerpColor(ink, pale, 0.42)].map((color, i) => (color === gold ? -1 : i))).filter((key) => key >= 0).map((key) => (look.single ? toned(look, brights[0], key) : toned(look, [...brights, lerpColor(ink, pale, 0.42)][key], Math.min(night ? 0.52 : 0.5, Math.log(lightness([...brights, lerpColor(ink, pale, 0.42)][key]) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))))));
    const coats = furs.filter((color) => cheese.every((shade) => contrastRatio(color, shade) >= 1.4));
    const pool = coats.length > 1 ? coats : [...coats, lerpColor(ink, pale, 0.16), lerpColor(ink, pale, 0.34)];
    const pinks = look.single ? [toned(look, brights[0], 0.56), toned(look, brights[0], 0.48)] : [toned(look, near(look, 355, 0.72), 0.7), toned(look, near(look, 12, 0.66), 0.64)];

    const [cols, rows] = [Math.ceil(reach / WIDE) + 2, Math.ceil(depth / TALL) + 2];
    for (let row = -rows; row <= rows; row++) {
      const y = (row + slideY - 0.5) * TALL;
      if (y > depth + 0.1 || y < -depth - TALL - 0.1) continue;
      const back = wrap(row, 2) === 1;
      for (let col = -cols; col <= cols; col++) {
        const x = (col + slideX - 0.5 + row * 0.5 - Math.floor(row / 2)) * WIDE;
        if (x > reach + 0.2 || x < -reach - WIDE - 0.2) continue;
        // Every other row walks the other way
        const at = (key: number) => rolls(places(col + (back ? 1 : -1) * key, row), 10);
        const own = at(0);
        const serial = col * (back ? -1 : 1) + row * 3;
        const coat = (n: number) => pool[wrap(n + Math.floor(firstColor * 7), pool.length)];
        const pinkAt = (n: number) => pinks[wrap(n, 2)];
        ctx.save();
        ctx.translate(back ? x + WIDE : x, y);
        if (back) ctx.scale(-1, 1);
        const kind = wrap(serial * 2 + Math.floor(firstCheese * CHEESES.length), CHEESES.length);
        const base = cheese[CHEESES[kind].tone];
        const tile: Tile = { pen, own, color: (n) => coat(serial + n), base, dark: deep(look, base, 0.3), pink: pinkAt(serial), cheese, play, line };
        drawCheese(tile, kind, pinkAt(serial - 1), own[5] < mischief * 0.5 ? wrap(serial + Math.floor(firstGuest * GUESTS.length), GUESTS.length) : null);
        const fur = coat(serial);
        const trick = own[6] < mischief * 0.92 ? TRICKS[wrap(serial * 3 + Math.floor(firstTrick * TRICKS.length), TRICKS.length)] : null;
        const cloth = own[7] < play ? wrap(serial + Math.floor(firstCloth * CLOTHS.length), CLOTHS.length) : null;
        drawMouse({ ...tile, base: fur, dark: distinct(fur, [deep(look, fur, 0.45), light(look, fur, 0.35)], 24) }, trick, cloth);
        // Every edge is drawn once
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = ink;
        ctx.lineWidth = line;
        ctx.beginPath();
        follow(ctx, FEET, true);
        follow(ctx, BACK, true);
        follow(ctx, RIND, true);
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
