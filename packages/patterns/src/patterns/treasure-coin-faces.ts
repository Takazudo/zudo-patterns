import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coinSize', label: 'Coin Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'relief', label: 'Relief (flat to deep)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'wear', label: 'Wear (new to very old)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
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

// ── Struck pictures. A coin has a radius of one, the light comes from the upper left. ─────────

interface Metal {
  field: string;
  raised: string;
  high: string;
  low: string;
  edge: string;
}

/** Everything that stands out is drawn three times: its shade, its bright side, itself. */
class Relief {
  constructor(
    readonly pen: Pen,
    readonly metal: Metal,
    /** Where the shade falls, in the plane of the coin */
    readonly fall: Dot,
  ) {}
  mass(draw: (color: string) => void) {
    const { ctx } = this.pen;
    const { low, high, raised } = this.metal;
    for (const [color, by] of [[low, 1], [high, -0.72], [raised, 0]] as const) {
      ctx.save();
      ctx.translate(this.fall[0] * by, this.fall[1] * by);
      draw(color);
      ctx.restore();
    }
  }
  blob(...points: Dot[]) {
    this.mass((color) => this.pen.blob(color, points, 0));
  }
  poly(...points: Dot[]) {
    this.mass((color) => this.pen.poly(color, points, 0));
  }
  limb(points: readonly Dot[], widths: readonly number[]) {
    this.mass((color) => this.pen.limb(color, points, widths, 0));
  }
  ball(x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.mass((color) => this.pen.disc(color, x, y, rx, ry, turn));
  }
  /** A line cut into the metal */
  groove(width: number, ...points: Dot[]) {
    const { pen, metal, fall } = this;
    const { ctx } = pen;
    ctx.save();
    ctx.translate(fall[0] * 0.5, fall[1] * 0.5);
    pen.curve(metal.high, width * 0.8, points);
    ctx.restore();
    pen.curve(metal.low, width, points);
  }
  pit(x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.pen.disc(this.metal.high, x + this.fall[0] * 0.4, y + this.fall[1] * 0.4, rx, ry, turn);
    this.pen.disc(this.metal.low, x, y, rx, ry, turn);
  }
  leaf(x: number, y: number, turn: number, size: number) {
    this.pen.at(x, y, 1, (pen) => {
      const [c, s] = [Math.cos(-turn), Math.sin(-turn)];
      const local = new Relief(pen, this.metal, [this.fall[0] * c - this.fall[1] * s, this.fall[0] * s + this.fall[1] * c]);
      local.blob([0, 0], [size * 0.5, -size * 0.22], [size, 0], [size * 0.5, size * 0.22]);
      pen.line(this.metal.low, 0.014, [size * 0.15, 0], [size * 0.8, 0]);
    }, turn);
  }
  /** Two branches, open at the top */
  wreath(x: number, y: number, r: number, from: number, to: number, count: number, size: number) {
    for (let i = 0; i < count; i++) for (const side of [-1, 1]) {
      const angle = Math.PI / 2 + side * mix(from, to, i / (count - 1));
      const [px, py] = polar(r, angle, x, y);
      for (const lean of [0.55, -0.45]) this.leaf(px, py, angle + side * (Math.PI / 2) - side * lean, size);
    }
  }
}

/** A head that looks to the right: how long the nose is, how far the chin comes out, how the mouth goes */
function drawProfile(r: Relief, nose: number, chin: number, mouth: 'smile' | 'grim' | 'open', eye: 'open' | 'shut' | 'none') {
  const lip = mouth === 'open' ? 0.05 : 0;
  r.blob([-0.3, 0.62], [-0.27, 0.34], [-0.42, 0.08], [-0.44, -0.24], [-0.2, -0.52], [0.12, -0.52], [0.3, -0.34], [0.33, -0.18], [0.35 + nose * 0.5, -0.02], [0.36 + nose, 0.1], [0.3 + nose * 0.6, 0.155], [0.32, 0.15], [0.375, 0.21 - lip], [0.31 - lip, 0.262], [0.37, 0.315 + lip], [0.32, 0.36 + lip], [0.33 + chin, 0.44 + lip], [0.24 + chin * 0.6, 0.52 + lip], [0.08, 0.5], [0.05, 0.6], [0.14, 0.72], [-0.1, 0.75]);
  r.groove(0.022, [0.27 + nose * 0.55, 0.12], [0.24 + nose * 0.42, 0.06], [0.3 + nose * 0.45, 0.02]);
  if (mouth === 'smile') r.groove(0.024, [0.33, 0.258], [0.24, 0.25], [0.18, 0.2]);
  else if (mouth === 'grim') r.groove(0.024, [0.33, 0.256], [0.25, 0.27], [0.19, 0.33]);
  else r.pit(0.29, 0.262, 0.05, 0.035);
  if (eye === 'open') {
    r.groove(0.026, [0.13, -0.13], [0.2, -0.175], [0.28, -0.13]);
    r.pit(0.225, -0.115, 0.028, 0.036);
    r.groove(0.03, [0.12, -0.25], [0.21, -0.285], [0.3, -0.245]);
  } else if (eye === 'shut') {
    r.groove(0.026, [0.12, -0.13], [0.2, -0.085], [0.28, -0.12]);
    r.groove(0.03, [0.12, -0.24], [0.21, -0.265], [0.3, -0.225]);
  }
}
const drawEar = (r: Relief, x = -0.06, y = 0.0) => {
  r.ball(x, y, 0.065, 0.095);
  r.pit(x + 0.01, y, 0.026, 0.045);
};
const drawCrown = (r: Relief, x: number, y: number, wide: number, high: number, turn = 0) =>
  r.pen.at(x, y, 1, (pen) => {
    const local = new Relief(pen, r.metal, r.fall);
    local.poly([-wide, 0], [-wide * 1.12, -high], [-wide * 0.55, -high * 0.5], [0, -high * 1.25], [wide * 0.55, -high * 0.5], [wide * 1.12, -high], [wide, 0]);
    for (const [cx, cy] of [[-wide * 1.12, -high], [0, -high * 1.25], [wide * 1.12, -high]]) local.ball(cx, cy, 0.038);
    local.groove(0.024, [-wide * 0.95, -high * 0.16], [0, -high * 0.1], [wide * 0.95, -high * 0.16]);
  }, turn);
const drawWaves = (r: Relief, y: number, half: number, rows = 2) => {
  for (let row = 0; row < rows; row++) {
    const width = half - row * 0.12;
    const count = Math.round(width / 0.09);
    r.limb(Array.from({ length: count * 2 + 1 }, (_, i): Dot => [((i / count) - 1) * width, y + row * 0.12 + (i % 2 ? -0.025 : 0.025)]), [0.024]);
  }
};

type Motif = (r: Relief) => void;
const MOTIFS: readonly Motif[] = [
  // The owl has an opinion
  (r) => {
    r.limb([[-0.55, 0.56], [0, 0.6], [0.55, 0.54]], [0.035, 0.045, 0.03]);
    r.limb([[0.3, -0.05], [0.47, -0.2], [0.55, -0.42]], [0.15, 0.1, 0.035]);
    r.groove(0.02, [0.34, 0.0], [0.45, -0.12]);
    r.blob([0, -0.58], [0.2, -0.54], [0.33, -0.66], [0.34, -0.36], [0.4, 0.05], [0.28, 0.42], [0, 0.55], [-0.28, 0.42], [-0.4, 0.05], [-0.34, -0.36], [-0.33, -0.66], [-0.2, -0.54]);
    r.blob([-0.36, -0.1], [-0.24, 0.05], [-0.26, 0.34], [-0.4, 0.48], [-0.5, 0.2]);
    for (const [x, y] of [[-0.08, 0.1], [0.09, 0.1], [0, 0.22], [0.17, 0.22], [-0.09, 0.34], [0.09, 0.34]]) r.groove(0.022, [x - 0.06, y - 0.02], [x, y + 0.045], [x + 0.06, y - 0.02]);
    for (const x of [-0.165, 0.165]) {
      r.ball(x, -0.24, 0.155);
      r.pit(x + 0.02, -0.23, 0.07);
    }
    r.limb([[-0.33, -0.36], [-0.17, -0.33], [-0.05, -0.27]], [0.028, 0.036, 0.024]);
    r.limb([[0.06, -0.42], [0.2, -0.5], [0.33, -0.46]], [0.024, 0.036, 0.026]);
    r.poly([-0.06, -0.17], [0.06, -0.17], [0, 0.0]);
    for (const x of [-0.12, 0.12]) for (const d of [-0.05, 0, 0.05]) r.limb([[x, 0.5], [x + d, 0.6]], [0.022, 0.018]);
  },
  // An empress with a cold
  (r) => {
    r.ball(-0.5, -0.12, 0.17, 0.2, 0.4);
    drawProfile(r, 0.17, 0, 'open', 'shut');
    r.blob([0.28, -0.36], [0.16, -0.58], [-0.18, -0.62], [-0.48, -0.4], [-0.5, -0.06], [-0.4, 0.22], [-0.28, 0.16], [-0.16, -0.02], [0.02, -0.2]);
    for (const t of [0, 1, 2]) r.groove(0.02, [0.18 - t * 0.09, -0.4 - t * 0.03], [-0.1 - t * 0.08, -0.32 + t * 0.04], [-0.32 - t * 0.02, -0.02 + t * 0.07]);
    r.groove(0.022, [-0.58, -0.2], [-0.46, -0.13], [-0.52, 0]);
    r.limb([[0.2, -0.56], [-0.02, -0.48], [-0.26, -0.5], [-0.48, -0.42]], [0.04, 0.04, 0.036, 0.02]);
    for (const [x, y] of [[0.24, -0.6], [0.08, -0.56], [-0.08, -0.55], [-0.24, -0.57]]) r.ball(x, y, 0.042);
    drawEar(r, -0.08, 0.05);
    r.ball(-0.07, 0.2, 0.034, 0.045);
    r.limb([[0.33, 0.27], [0.56, 0.36]], [0.022, 0.022]);
    r.ball(0.585, 0.37, 0.04);
    r.blob([0.545, 0.15], [0.585, 0.22], [0.545, 0.265], [0.505, 0.22]);
    r.limb([[-0.34, 0.5], [-0.08, 0.6], [0.18, 0.54]], [0.08, 0.095, 0.075]);
    r.limb([[-0.24, 0.6], [-0.36, 0.76]], [0.07, 0.085]);
    for (const x of [-0.24, -0.06, 0.1]) r.groove(0.02, [x, 0.5], [x - 0.02, 0.64]);
  },
  // A horse that winks
  (r) => {
    r.blob([-0.56, 0.6], [-0.5, 0.1], [-0.3, -0.36], [-0.08, -0.5], [0.12, -0.44], [0.3, -0.14], [0.52, 0.1], [0.54, 0.26], [0.42, 0.34], [0.2, 0.24], [0.06, 0.18], [0.02, 0.36], [0.12, 0.64], [-0.2, 0.74]);
    r.poly([-0.1, -0.44], [-0.02, -0.72], [0.1, -0.44]);
    for (const [x, y, d] of [[-0.12, -0.56, 0.2], [-0.27, -0.42, 0.24], [-0.4, -0.2, 0.25], [-0.48, 0.05, 0.24], [-0.53, 0.3, 0.2]]) r.limb([[x, y], [x + 0.02, y + d * 0.6], [x - 0.12, y + d * 1.2]], [0.075, 0.07, 0.02]);
    r.limb([[-0.02, -0.52], [0.14, -0.4], [0.16, -0.22]], [0.06, 0.06, 0.015]);
    r.groove(0.03, [0.08, -0.14], [0.15, -0.09], [0.24, -0.12]);
    for (const [x, y] of [[0.1, -0.07], [0.17, -0.05], [0.24, -0.08]]) r.groove(0.016, [x, y - 0.03], [x + 0.005, y + 0.025]);
    r.pit(0.45, 0.12, 0.026, 0.04, 0.5);
    r.groove(0.026, [0.5, 0.235], [0.4, 0.23], [0.28, 0.14]);
    r.limb([[0.42, 0.28], [0.6, 0.38]], [0.016, 0.014]);
    for (let i = 0; i < 6; i++) r.ball(...polar(0.075, (i / 6) * TAU, 0.62, 0.4), 0.038);
    r.pit(0.62, 0.4, 0.03);
  },
  // A dolphin over the waves
  (r) => {
    r.blob([-0.64, 0.12], [-0.52, 0.28], [-0.36, 0.2], [-0.1, 0.06], [0.2, 0.06], [0.42, 0.22], [0.5, 0.2], [0.62, 0.28], [0.58, 0.14], [0.46, -0.1], [0.16, -0.32], [-0.2, -0.28], [-0.46, -0.04]);
    r.blob([-0.58, 0.1], [-0.68, -0.08], [-0.5, 0.02], [-0.36, -0.1], [-0.44, 0.14]);
    r.blob([-0.12, -0.26], [-0.06, -0.48], [0.1, -0.46], [0.08, -0.28]);
    r.blob([0.08, 0.04], [0.1, 0.24], [-0.04, 0.32], [-0.06, 0.06]);
    r.groove(0.024, [0.58, 0.2], [0.44, 0.1], [0.36, 0.12]);
    r.pit(0.32, -0.02, 0.028);
    r.groove(0.02, [0.26, 0.02], [-0.05, -0.04], [-0.4, 0.12]);
    r.ball(0.56, -0.34, 0.12);
    r.groove(0.022, [0.46, -0.38], [0.56, -0.32], [0.67, -0.36]);
    drawWaves(r, 0.44, 0.6);
  },
  // A snail in a laurel wreath
  (r) => {
    r.wreath(0, 0, 0.58, 0.18, 2.75, 9, 0.2);
    r.limb([[-0.36, 0.3], [-0.05, 0.3], [0.24, 0.24], [0.34, 0.02]], [0.04, 0.085, 0.09, 0.08]);
    for (const [x, y] of [[0.28, -0.2], [0.44, -0.16]]) {
      r.limb([[0.34, 0.0], [x, y]], [0.024, 0.018]);
      r.ball(x, y, 0.036);
    }
    r.ball(-0.07, 0.02, 0.27);
    r.groove(0.032, ...Array.from({ length: 15 }, (_, i): Dot => polar(0.235 - i * 0.0155, 0.6 + i * 0.72, -0.07, 0.02)));
    r.groove(0.022, [0.41, 0.06], [0.37, 0.1], [0.32, 0.1]);
  },
  // An emperor who has fallen asleep
  (r) => {
    drawProfile(r, 0.1, 0.03, 'open', 'shut');
    r.blob([0.26, -0.36], [0.1, -0.56], [-0.2, -0.6], [-0.48, -0.36], [-0.48, 0.02], [-0.36, 0.26], [-0.24, 0.14], [-0.14, -0.06], [0.04, -0.24]);
    for (const [x, y] of [[0.12, -0.38], [-0.04, -0.3], [-0.18, -0.16], [-0.26, 0.02], [-0.12, -0.5], [-0.3, -0.38], [-0.4, -0.16]]) r.groove(0.022, [x - 0.05, y + 0.03], [x, y - 0.03], [x + 0.05, y + 0.02]);
    drawEar(r, -0.08, 0.04);
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      const [x, y] = [mix(-0.44, 0.24, t), -0.02 - Math.sin(t * 2.2 + 0.3) * 0.5];
      r.leaf(x, y, -0.95 + t * 0.95, 0.21);
      r.leaf(x, y, -0.2 + t * 0.9, 0.17);
    }
    r.ball(0.55, 0.16, 0.11);
    r.pen.disc(r.metal.high, 0.52, 0.12, 0.03, 0.02, -0.6);
  },
  // An octopus with four hands too many
  (r) => {
    for (const side of [-1, 1]) {
      const arms: Dot[][] = [[[0.1, 0.1], [0.2, 0.42], [0.42, 0.5], [0.46, 0.36]], [[0.16, 0.08], [0.4, 0.22], [0.62, 0.12], [0.56, 0.0]], [[0.18, 0.0], [0.42, -0.02], [0.52, -0.24], [0.4, -0.36]], [[0.04, 0.12], [0.06, 0.42], [0.16, 0.62], [0.28, 0.6]]];
      for (const arm of arms) r.limb(arm.map(([x, y]): Dot => [x * side, y]), [0.085, 0.066, 0.045, 0.022]);
      for (const [x, y] of [[0.3, 0.44], [0.2, 0.36], [0.44, 0.19], [0.34, 0.17], [0.45, -0.08], [0.1, 0.48]]) r.pit(x * side, y, 0.018);
    }
    r.blob([0, -0.56], [0.24, -0.46], [0.29, -0.2], [0.2, 0.02], [0.2, 0.18], [0, 0.22], [-0.2, 0.18], [-0.2, 0.02], [-0.29, -0.2], [-0.24, -0.46]);
    for (const x of [-0.1, 0.1]) {
      r.ball(x, -0.02, 0.07, 0.085);
      r.pit(x + 0.01, -0.01, 0.032, 0.045);
    }
    r.groove(0.022, [-0.07, 0.11], [0, 0.145], [0.07, 0.11]);
    drawCrown(r, 0, -0.48, 0.16, 0.14);
    r.poly([-0.5, -0.38], [-0.3, -0.38], [-0.34, -0.2], [-0.46, -0.2]);
    r.limb([[0.36, -0.26], [0.42, -0.62]], [0.018, 0.018]);
    r.ball(0.43, -0.62, 0.05, 0.075, 0.2);
  },
  // Two faces on one neck, and they do not agree
  (r) => {
    for (const side of [1, -1]) r.pen.at(side * 0.2, 0.05, 0.82, (pen) => {
      const half = new Relief(pen, r.metal, [r.fall[0] * side, r.fall[1]]);
      drawProfile(half, side > 0 ? 0.1 : 0.15, side > 0 ? 0 : 0.05, side > 0 ? 'smile' : 'grim', 'open');
      if (side < 0) half.limb([[0.12, -0.24], [0.3, -0.17]], [0.026, 0.03]);
    }, 0, side < 0);
    r.blob([-0.42, -0.24], [-0.3, -0.52], [0, -0.62], [0.3, -0.52], [0.42, -0.24], [0.2, -0.26], [0.1, 0.1], [0, 0.32], [-0.1, 0.1], [-0.2, -0.26]);
    for (const x of [-0.18, -0.06, 0.06, 0.18]) r.groove(0.022, [x, -0.5], [x * 0.7, -0.2], [x * 0.3, 0.12]);
    r.limb([[-0.42, -0.3], [0, -0.42], [0.42, -0.3]], [0.04, 0.045, 0.04]);
    for (const x of [-0.28, -0.14, 0, 0.14, 0.28]) r.pit(x, -0.41 + x * x * 0.7, 0.018);
  },
  // The cat, the column and the vase
  (r) => {
    r.poly([-0.52, 0.12], [0.3, 0.12], [0.3, 0.2], [-0.52, 0.2]);
    r.poly([-0.44, 0.2], [0.22, 0.2], [0.2, 0.62], [-0.42, 0.62]);
    for (const x of [-0.32, -0.19, -0.06, 0.07]) r.groove(0.026, [x, 0.25], [x, 0.58]);
    r.limb([[-0.4, 0.06], [-0.6, -0.02], [-0.58, -0.22], [-0.48, -0.28]], [0.05, 0.045, 0.04, 0.025]);
    r.blob([-0.46, 0.12], [-0.48, -0.1], [-0.28, -0.24], [-0.08, -0.12], [-0.06, 0.12]);
    r.poly([-0.3, -0.36], [-0.32, -0.62], [-0.18, -0.5], [-0.04, -0.5], [0.08, -0.62], [0.08, -0.36]);
    r.ball(-0.11, -0.32, 0.2, 0.17);
    r.groove(0.02, [-0.22, -0.32], [-0.17, -0.29], [-0.12, -0.32]);
    r.groove(0.02, [-0.05, -0.32], [0, -0.29], [0.05, -0.32]);
    r.groove(0.02, [-0.12, -0.24], [-0.07, -0.21], [0, -0.24]);
    r.limb([[-0.1, -0.06], [0.1, -0.08], [0.26, -0.13]], [0.055, 0.045, 0.048]);
    r.pen.at(0.48, -0.06, 1, (pen) => {
      const [c, s] = [Math.cos(-0.7), Math.sin(-0.7)];
      const vase = new Relief(pen, r.metal, [r.fall[0] * c - r.fall[1] * s, r.fall[0] * s + r.fall[1] * c]);
      vase.blob([-0.07, -0.24], [0.07, -0.24], [0.05, -0.15], [0.16, 0.0], [0.06, 0.22], [-0.06, 0.22], [-0.16, 0.0], [-0.05, -0.15]);
      vase.groove(0.02, [-0.13, -0.02], [0, 0.02], [0.13, -0.02]);
      vase.groove(0.02, [-0.12, 0.05], [0, 0.09], [0.12, 0.05]);
    }, 0.7);
    for (const [x, y] of [[0.62, -0.4], [0.5, -0.44], [0.7, -0.28]]) r.groove(0.02, [x, y], [x - 0.06, y + 0.07]);
  },
  // A pig that can fly
  (r) => {
    r.limb([[-0.46, 0.0], [-0.58, -0.06], [-0.54, -0.16], [-0.46, -0.1], [-0.56, -0.02]], [0.022]);
    for (const [x, y] of [[-0.3, 0.2], [-0.16, 0.26], [0.14, 0.26], [0.28, 0.2]]) r.limb([[x, y], [x - 0.08, y + 0.2]], [0.06, 0.04]);
    r.blob([-0.48, 0.0], [-0.34, -0.22], [0, -0.26], [0.3, -0.2], [0.42, 0.02], [0.3, 0.24], [0, 0.32], [-0.34, 0.24]);
    r.ball(0.36, -0.06, 0.2, 0.19);
    r.ball(0.54, -0.02, 0.07, 0.09, -0.1);
    for (const y of [-0.045, 0.02]) r.pit(0.56, y, 0.014, 0.019);
    r.poly([0.22, -0.2], [0.24, -0.42], [0.38, -0.26]);
    r.groove(0.022, [0.33, -0.09], [0.38, -0.13], [0.43, -0.09]);
    r.groove(0.02, [0.42, 0.08], [0.36, 0.1], [0.31, 0.06]);
    for (let i = 4; i >= 0; i--) r.limb([[-0.02, -0.12], [-0.12 - i * 0.05, -0.32 + i * 0.05], [-0.1 - i * 0.12, -0.62 + i * 0.12]], [0.05, 0.06, 0.028]);
    for (const [x, y] of [[-0.3, 0.6], [0.26, 0.58]]) for (const [d, e, s] of [[-0.13, 0, 0.08], [0, -0.04, 0.11], [0.13, 0, 0.08]]) r.ball(x + d, y + e, s, s * 0.75);
  },
  // A bee with a crown
  (r) => {
    for (const side of [-1, 1]) {
      r.blob([side * 0.08, -0.12], [side * 0.34, -0.38], [side * 0.62, -0.3], [side * 0.56, -0.08], [side * 0.3, -0.02]);
      r.blob([side * 0.08, 0.0], [side * 0.34, 0.02], [side * 0.5, 0.16], [side * 0.38, 0.26], [side * 0.14, 0.14]);
      r.groove(0.018, [side * 0.14, -0.13], [side * 0.36, -0.24], [side * 0.52, -0.22]);
      r.groove(0.018, [side * 0.16, 0.05], [side * 0.36, 0.14]);
      r.limb([[side * 0.1, 0.2], [side * 0.28, 0.34], [side * 0.26, 0.48]], [0.02, 0.018, 0.014]);
      r.limb([[side * 0.05, -0.4], [side * 0.16, -0.54]], [0.016, 0.022]);
    }
    r.blob([0, 0.68], [-0.13, 0.46], [-0.17, 0.2], [0, 0.04], [0.17, 0.2], [0.13, 0.46]);
    for (const [y, w] of [[0.2, 0.15], [0.32, 0.14], [0.44, 0.11]]) r.groove(0.042, [-w, y - 0.01], [0, y + 0.03], [w, y - 0.01]);
    r.ball(0, -0.06, 0.15, 0.16);
    r.ball(0, -0.29, 0.13, 0.12);
    for (const x of [-0.055, 0.055]) r.pit(x, -0.3, 0.022, 0.032);
    drawCrown(r, 0, -0.4, 0.11, 0.13);
  },
  // A duck commands the ship
  (r) => {
    r.limb([[0.04, 0.2], [0.04, -0.6]], [0.026, 0.02]);
    r.blob([0.08, -0.52], [0.42, -0.36], [0.5, -0.06], [0.08, 0.02], [0.2, -0.24]);
    for (const [y, w] of [[-0.36, 0.34], [-0.18, 0.46]]) r.groove(0.022, [0.18, y], [w, y + 0.03]);
    r.poly([0.04, -0.62], [-0.16, -0.56], [0.04, -0.5]);
    r.blob([-0.38, 0.02], [-0.18, 0.0], [-0.06, 0.1], [-0.16, 0.22], [-0.4, 0.2]);
    r.ball(-0.34, -0.1, 0.105);
    r.poly([-0.42, -0.12], [-0.58, -0.08], [-0.42, -0.04]);
    r.pit(-0.36, -0.13, 0.019);
    r.poly([-0.46, -0.18], [-0.34, -0.32], [-0.22, -0.18]);
    r.blob([-0.62, 0.02], [-0.5, 0.18], [0, 0.22], [0.5, 0.18], [0.66, 0.0], [0.5, 0.42], [0, 0.48], [-0.46, 0.42]);
    r.groove(0.024, [-0.5, 0.27], [0, 0.31], [0.52, 0.26]);
    for (const x of [-0.3, -0.08, 0.14, 0.36]) {
      r.pit(x, 0.36, 0.025);
      r.limb([[x, 0.38], [x - 0.12, 0.62]], [0.016, 0.026]);
    }
    drawWaves(r, 0.6, 0.52, 1);
  },
  // The tortoise has a temple
  (r) => {
    for (const x of [-0.34, 0.24]) r.limb([[x, 0.3], [x + 0.03, 0.5]], [0.09, 0.08]);
    r.limb([[-0.5, 0.3], [-0.64, 0.36]], [0.05, 0.015]);
    r.limb([[0.36, 0.24], [0.52, 0.12], [0.56, 0.0]], [0.09, 0.08, 0.1]);
    r.pit(0.58, -0.03, 0.022);
    r.groove(0.02, [0.64, 0.03], [0.58, 0.055], [0.53, 0.04]);
    r.blob([-0.52, 0.34], [-0.46, 0.06], [-0.2, -0.1], [0.12, -0.1], [0.36, 0.08], [0.44, 0.34], [0, 0.38]);
    r.groove(0.024, [-0.48, 0.24], [0, 0.29], [0.4, 0.24]);
    for (const x of [-0.26, -0.04, 0.18]) r.groove(0.022, [x - 0.03, 0.26], [x, 0.0]);
    r.poly([-0.32, -0.12], [0.22, -0.12], [0.22, -0.06], [-0.32, -0.06]);
    for (const x of [-0.25, -0.11, 0.03, 0.16]) r.limb([[x, -0.12], [x, -0.36]], [0.03, 0.026]);
    r.poly([-0.36, -0.38], [0.26, -0.38], [-0.05, -0.62]);
    r.pit(-0.05, -0.47, 0.035);
    r.groove(0.02, [-0.6, 0.58], [0, 0.6], [0.6, 0.58]);
  },
  // An elephant with a bunch of flowers
  (r) => {
    r.blob([-0.62, 0.0], [-0.42, -0.28], [-0.05, -0.3], [0.1, 0.0], [0.08, 0.34], [-0.55, 0.34]);
    for (const x of [-0.5, -0.32, -0.08, 0.06]) r.limb([[x, 0.26], [x, 0.56]], [0.085, 0.08]);
    for (const x of [-0.5, -0.32, -0.08, 0.06]) for (const d of [-0.03, 0.03]) r.pit(x + d, 0.6, 0.012);
    r.limb([[-0.6, 0.0], [-0.68, 0.22]], [0.02, 0.03]);
    r.limb([[0.3, 0.02], [0.52, 0.06], [0.6, -0.18], [0.5, -0.38]], [0.13, 0.085, 0.062, 0.045]);
    r.ball(0.2, -0.1, 0.23, 0.24);
    r.blob([0.06, -0.3], [0.12, -0.05], [0.0, 0.2], [-0.2, 0.12], [-0.24, -0.16], [-0.12, -0.34]);
    r.groove(0.02, [-0.02, -0.18], [-0.12, -0.12], [-0.12, 0.05]);
    r.groove(0.024, [0.22, -0.12], [0.28, -0.16], [0.34, -0.12]);
    r.limb([[0.3, 0.1], [0.42, 0.26]], [0.035, 0.012]);
    for (const [x, y] of [[0.3, -0.6], [0.46, -0.66], [0.6, -0.56]]) {
      r.limb([[0.5, -0.4], [x, y]], [0.012, 0.012]);
      for (let i = 0; i < 5; i++) r.ball(...polar(0.045, (i / 5) * TAU, x, y), 0.028);
    }
  },
  // A cock that knows what time it is
  (r) => {
    for (const [a, b, c] of [[[-0.4, -0.5], [-0.62, -0.34], [-0.6, -0.1]], [[-0.36, -0.34], [-0.62, -0.12], [-0.56, 0.14]], [[-0.3, -0.16], [-0.52, 0.08], [-0.46, 0.3]]] as const) r.limb([[-0.16, 0.12], a, b, c], [0.06, 0.07, 0.06, 0.02]);
    r.blob([-0.34, 0.1], [-0.1, 0.02], [0.1, -0.24], [0.16, -0.4], [0.32, -0.42], [0.36, -0.1], [0.28, 0.22], [0.02, 0.4], [-0.26, 0.32]);
    for (const [x, y] of [[0.12, -0.52], [0.22, -0.58], [0.33, -0.54]]) r.ball(x, y, 0.065, 0.085);
    r.ball(0.24, -0.4, 0.12);
    r.poly([0.32, -0.48], [0.56, -0.56], [0.35, -0.4]);
    r.poly([0.33, -0.38], [0.52, -0.3], [0.31, -0.32]);
    r.ball(0.33, -0.24, 0.045, 0.075);
    r.groove(0.022, [0.18, -0.42], [0.23, -0.45], [0.28, -0.42]);
    r.blob([-0.24, 0.16], [0.06, 0.04], [0.14, 0.18], [-0.04, 0.3]);
    for (const t of [0, 1]) r.groove(0.02, [-0.16 + t * 0.04, 0.17 + t * 0.06], [0.08, 0.12 + t * 0.07]);
    for (const x of [-0.06, 0.08]) {
      r.limb([[x, 0.36], [x + 0.02, 0.56]], [0.024, 0.022]);
      for (const d of [-0.08, 0.02, 0.1]) r.limb([[x + 0.02, 0.56], [x + 0.02 + d, 0.62]], [0.02, 0.014]);
    }
    for (const [a, l] of [[-0.75, 0.18], [-0.45, 0.2], [-0.15, 0.18]]) r.limb([polar(0.42, a, 0.22, -0.3), polar(0.42 + l * 0.6, a, 0.22, -0.3)], [0.02, 0.03]);
  },
  // A king with a very long nose, and who sits on it
  (r) => {
    drawProfile(r, 0.3, 0.06, 'grim', 'open');
    r.blob([0.22, -0.36], [0.06, -0.54], [-0.24, -0.56], [-0.48, -0.3], [-0.46, 0.1], [-0.42, 0.42], [-0.26, 0.4], [-0.16, 0.06], [0.0, -0.24]);
    for (const t of [0, 1, 2]) r.groove(0.022, [-0.06 - t * 0.1, -0.44 + t * 0.03], [-0.24 - t * 0.06, -0.16 + t * 0.08], [-0.3 - t * 0.03, 0.24 + t * 0.06]);
    drawEar(r, -0.06, 0.02);
    r.limb([[0.3, 0.19], [0.18, 0.22], [0.02, 0.16]], [0.035, 0.045, 0.012]);
    drawCrown(r, -0.08, -0.5, 0.17, 0.14, -0.2);
    r.blob([0.4, -0.06], [0.36, -0.2], [0.5, -0.24], [0.62, -0.16], [0.72, -0.2], [0.62, -0.04], [0.5, 0.0]);
    r.ball(0.44, -0.25, 0.065);
    r.poly([0.39, -0.28], [0.3, -0.25], [0.39, -0.22]);
    r.pit(0.43, -0.265, 0.013);
  },
  // The crown is one size too big
  (r) => {
    drawProfile(r, 0.05, -0.02, 'smile', 'none');
    r.blob([-0.1, -0.2], [-0.46, -0.2], [-0.5, 0.12], [-0.34, 0.34], [-0.2, 0.2], [-0.12, 0]);
    for (const [x, y] of [[-0.4, 0], [-0.3, 0.12], [-0.26, -0.06]]) r.groove(0.022, [x - 0.05, y + 0.04], [x, y - 0.03], [x + 0.05, y + 0.03]);
    drawEar(r, -0.07, 0.1);
    r.poly([-0.54, -0.12], [-0.6, -0.56], [-0.34, -0.36], [-0.12, -0.68], [0.1, -0.38], [0.38, -0.6], [0.4, -0.14], [-0.06, -0.02]);
    for (const [x, y] of [[-0.6, -0.56], [-0.12, -0.68], [0.38, -0.6]]) r.ball(x, y, 0.055);
    r.groove(0.03, [-0.5, -0.2], [-0.06, -0.1], [0.37, -0.22]);
    for (const [x, y] of [[-0.32, -0.26], [-0.08, -0.24], [0.18, -0.27]]) r.pit(x, y, 0.035, 0.045);
    r.limb([[0.33, 0.27], [0.42, 0.33]], [0.035, 0.04]);
  },
  // Somebody lives in this beard
  (r) => {
    drawProfile(r, 0.13, 0, 'smile', 'open');
    r.blob([0.26, -0.38], [0.06, -0.56], [-0.24, -0.56], [-0.46, -0.3], [-0.42, 0.1], [-0.22, 0.12], [-0.12, -0.12], [0.04, -0.3]);
    r.blob([0.36, 0.28], [0.44, 0.42], [0.4, 0.66], [0.16, 0.78], [-0.14, 0.74], [-0.32, 0.5], [-0.3, 0.14], [-0.14, 0.06], [0.0, 0.2], [0.18, 0.2]);
    for (const [x, y] of [[0.26, 0.42], [0.28, 0.6], [0.08, 0.66], [-0.1, 0.6], [-0.2, 0.42], [-0.16, 0.24], [-0.04, 0.46]]) {
      r.ball(x, y, 0.085);
      r.groove(0.02, [x + 0.05, y], [x, y - 0.045], [x - 0.04, y + 0.01], [x + 0.01, y + 0.03]);
    }
    r.pit(0.11, 0.46, 0.105, 0.09);
    r.ball(0.11, 0.48, 0.07, 0.062);
    for (const x of [0.055, 0.165]) r.ball(x, 0.42, 0.036);
    for (const x of [0.085, 0.135]) r.pit(x, 0.47, 0.012);
    r.limb([[0.22, -0.45], [-0.04, -0.4], [-0.44, -0.3]], [0.035, 0.035, 0.03]);
    for (const x of [-0.32, -0.18, -0.04, 0.1]) r.pit(x, -0.375 - (x + 0.3) * 0.12, 0.016);
  },
  // A frog that is still waiting
  (r) => {
    for (const side of [-1, 1]) {
      r.blob([side * 0.2, 0.42], [side * 0.36, 0.06], [side * 0.58, 0.16], [side * 0.56, 0.42], [side * 0.34, 0.52]);
      r.limb([[side * 0.36, 0.5], [side * 0.62, 0.54]], [0.045, 0.03]);
      r.ball(side * 0.2, -0.32, 0.125);
    }
    r.blob([0, -0.3], [0.3, -0.24], [0.38, -0.06], [0.3, 0.12], [0.32, 0.4], [0.16, 0.54], [-0.16, 0.54], [-0.32, 0.4], [-0.3, 0.12], [-0.38, -0.06], [-0.3, -0.24]);
    for (const side of [-1, 1]) {
      r.pit(side * 0.2, -0.33, 0.055, 0.045);
      r.limb([[side * 0.2, 0.22], [side * 0.14, 0.52]], [0.055, 0.04]);
      for (const d of [-0.07, 0, 0.07]) r.limb([[side * 0.14, 0.54], [side * 0.14 + d, 0.62]], [0.02, 0.022]);
    }
    r.groove(0.028, [-0.28, -0.08], [-0.1, 0.02], [0.1, 0.02], [0.28, -0.08]);
    drawCrown(r, 0, -0.36, 0.12, 0.15);
  },
  // The lion had a short night
  (r) => {
    for (let ring = 0; ring < 2; ring++) for (let i = 0; i < 14; i++) {
      const angle = ((i + ring * 0.5) / 14) * TAU;
      r.limb([polar(0.3, angle), polar(0.46 - ring * 0.05, angle + 0.12), polar(0.66 - ring * 0.1, angle)], [0.09, 0.085, 0.02]);
    }
    for (const side of [-1, 1]) r.ball(side * 0.27, -0.32, 0.1);
    r.blob([0, -0.38], [0.28, -0.28], [0.32, 0.0], [0.24, 0.3], [0, 0.44], [-0.24, 0.3], [-0.32, 0.0], [-0.28, -0.28]);
    r.pit(0, 0.21, 0.15, 0.17);
    r.ball(0, 0.29, 0.085, 0.07);
    for (const side of [-1, 1]) {
      r.ball(side * 0.09, 0.03, 0.115, 0.085, side * 0.3);
      r.poly([side * 0.05, 0.08], [side * 0.11, 0.07], [side * 0.075, 0.15]);
      r.groove(0.026, [side * 0.08, -0.15], [side * 0.15, -0.19], [side * 0.22, -0.13]);
    }
    r.poly([-0.075, -0.09], [0.075, -0.09], [0, 0.0]);
  },
];

/** Small signs around the picture, where other coins have writing */
const SIGNS: readonly ((r: Relief, x: number, y: number, angle: number) => void)[] = [
  (r, x, y) => r.ball(x, y, 0.03),
  (r, x, y, angle) => r.leaf(x - Math.cos(angle + Math.PI / 2) * 0.05, y - Math.sin(angle + Math.PI / 2) * 0.05, angle + Math.PI / 2, 0.11),
  (r, x, y, angle) => r.poly(polar(0.045, angle, x, y), polar(0.028, angle + Math.PI / 2, x, y), polar(0.045, angle + Math.PI, x, y), polar(0.028, angle - Math.PI / 2, x, y)),
  (r, x, y, angle) => r.limb([polar(0.045, angle + 1.9, x, y), polar(0.02, angle, x, y), polar(0.045, angle - 1.9, x, y)], [0.012, 0.016, 0.012]),
];

interface Strike {
  metal: Metal;
  motif: Motif;
  own: readonly number[];
  /** The colour below the coin, and of its shade */
  earth: string;
  shade: string;
  patina: string;
  relief: number;
  wear: number;
  /** Turn of the coin */
  turn: number;
  holed?: boolean;
}

/** The rim was never quite round, and something has been at it */
function coinEdge({ own, wear }: Strike): Dot[] {
  const bites: [number, number, number][] = [];
  if (own[0] < wear * 0.55) for (const d of [-0.2, 0, 0.2]) bites.push([own[1] * TAU + d, 0.17, d ? 0.09 : 0.14]);
  const chips = Math.floor(wear * 4 * own[2]);
  for (let i = 0; i < chips; i++) bites.push([(own[3] * 7 + i * 0.37) * TAU, 0.07 + own[4] * 0.05, 0.05 + own[5] * 0.04]);
  return Array.from({ length: 80 }, (_, i) => {
    const angle = (i / 80) * TAU;
    let r = 1 + 0.014 * Math.sin(angle * 3 + own[1] * 9) + 0.01 * Math.sin(angle * 5 + own[3] * 9);
    for (const [at, wide, deepness] of bites) {
      const off = Math.abs(Math.atan2(Math.sin(angle - at), Math.cos(angle - at))) / wide;
      if (off < 1) r -= deepness * Math.sqrt(1 - off * off);
    }
    return polar(r, angle);
  });
}

function drawCoin(pen: Pen, strike: Strike, fine: boolean) {
  const { ctx, look } = pen;
  const { metal, motif, own, earth, shade, patina, relief, wear, turn, holed } = strike;
  const edge = coinEdge(strike);
  const mirror = own[6] < 0.5 ? -1 : 1;
  // The shade always falls to the lower right, whichever way the coin lies
  const world = (x: number, y: number): Dot => [x * Math.cos(turn) + y * Math.sin(turn), y * Math.cos(turn) - x * Math.sin(turn)];
  const [sx, sy] = world(0.06, 0.1);
  pen.poly(shade, edge.map(([x, y]): Dot => [x + sx, y + sy]), 0);
  const [tx, ty] = world(0.02, 0.05);
  pen.poly(metal.edge, edge.map(([x, y]): Dot => [x + tx, y + ty]), 0.03);
  pen.poly(metal.raised, edge, 0.03);
  const [fx, fy] = world(0.028, 0.034);
  const depth = relief * (1 - wear * 0.35 * own[7]);
  const off: Dot = [(own[8] - 0.5) * 0.08, (own[9] - 0.5) * 0.08];
  ctx.save();
  ctx.beginPath();
  for (const spot of edge) ctx.lineTo(...spot);
  ctx.closePath();
  ctx.clip();
  // The raised rim, then the field a little lower
  pen.disc(metal.high, off[0] + fx * 0.6, off[1] + fy * 0.6, 0.93);
  pen.disc(metal.low, off[0] - fx * 0.5, off[1] - fy * 0.5, 0.925);
  pen.disc(metal.field, off[0], off[1], 0.915);
  const spots = Math.round(wear * 5 * (0.4 + own[10]));
  for (let i = 0; i < spots; i++) {
    const angle = (own[11] * 5 + i * 0.29) * TAU;
    const size = 0.16 + ((own[i % 12] * 3.7) % 1) * 0.2;
    const [x, y] = polar(0.92, angle);
    pen.blob(withAlpha(patina, 0.62), Array.from({ length: 9 }, (_, k): Dot => polar(size * (0.75 + ((own[(i + k) % 12] * 5.1) % 1) * 0.5), (k / 9) * TAU, x, y)), 0);
  }
  if (fine) {
    const r = new Relief(pen, metal, [fx * depth * 0.62, fy * depth * 0.62]);
    const beads = 40;
    for (let i = 0; i < beads; i++) {
      const [x, y] = polar(0.835, (i / beads) * TAU, off[0], off[1]);
      pen.disc(metal.low, x + fx * 0.32, y + fy * 0.32, 0.031);
      pen.disc(metal.high, x, y, 0.029);
    }
    const sign = pick(SIGNS, own[5]);
    const arc = 1.15 + own[4] * 0.5;
    for (const start of [Math.PI, 0]) for (let i = 0; i < 7; i++) {
      const angle = start + ((i - 3) / 6) * arc;
      sign(r, ...polar(0.71, angle, off[0], off[1]), angle);
    }
  } else pen.stroke(metal.high, 0.05, (c) => c.arc(off[0], off[1], 0.83, 0, TAU));
  if (fine || pen.pixel > 24) pen.at(off[0], off[1], 0.98, (p) => motif(new Relief(p, metal, [fx * depth * 1.25 * mirror, fy * depth * 1.25])), 0, mirror < 0);
  // Scratches from all those pockets
  const scratches = Math.round(wear * 7);
  for (let i = 0; i < scratches; i++) {
    const [a, b] = [polar(0.8 * ((own[i % 12] * 5.3) % 1), own[(i + 2) % 12] * TAU * 3), own[(i + 5) % 12] * TAU];
    pen.line(withAlpha(i % 2 ? metal.high : metal.low, 0.7), 0.014, a, polar(0.14 + own[(i + 1) % 12] * 0.2, b, a[0], a[1]));
  }
  ctx.restore();
  if (holed) {
    const [x, y] = polar(0.68, -1.4 - turn);
    pen.ball(earth, x, y, 0.1, 0.1, 0, 0.03);
    pen.arc(metal.high, 0.025, x, y, 0.125, -turn + 0.1, -turn + 1.6);
  }
  if (own[2] > 0.6 && wear > 0.35) {
    const [a, b] = [polar(1, own[3] * TAU), polar(0.6, own[3] * TAU + 0.25)];
    pen.line(deep(look, metal.low, 0.5), 0.022, a, between(a, b, 0.5), polar(0.68, own[3] * TAU + 0.05), b);
  }
}

// ── The collector and his neighbours. One unit is the radius of a coin. ─────────

interface Hoard {
  pen: Pen;
  own: readonly number[];
  earth: string;
  soil: string;
  shade: string;
  fur: string;
  pink: string;
  cloth: string;
  other: string;
  coin: (index: number, x: number, y: number, size: number, turn?: number, pen?: Pen) => void;
  metal: (index: number) => Metal;
}
const mound = ({ pen, soil, shade, own }: Hoard, y = 0.62, wide = 0.95) => {
  pen.disc(shade, 0.05, y + 0.1, wide * 1.04, 0.24);
  pen.blob(soil, Array.from({ length: 15 }, (_, i): Dot => polar(1 + (own[i % 12] - 0.5) * 0.14, (i / 15) * TAU)).map(([x, z]): Dot => [x * wide, y + z * 0.26]));
  for (let i = 0; i < 7; i++) pen.ball(deep(pen.look, soil, 0.2), (own[i] - 0.5) * wide * 1.7, y + 0.1 + (own[(i + 4) % 12] - 0.5) * 0.2, 0.05 + own[i + 2] * 0.05, 0.045, 0, 0.02);
};
/** A mole has no neck and no doubts. Its nose points up a little. */
function drawMole({ pen, fur, pink, cloth, other }: Hoard, x: number, y: number, size: number, look: { hat: number; mouth: 'smile' | 'open' | 'full'; asleep?: boolean; face?: number }) {
  const { look: colors } = pen;
  pen.at(x, y, size, (p) => {
    const face = look.face ?? 0;
    p.blob(fur, [[-0.5, 0.9], [-0.56, 0.2], [-0.42, -0.36], [0, -0.6], [0.42, -0.36], [0.56, 0.2], [0.5, 0.9], [0, 1.0]]);
    p.disc(light(colors, fur, 0.16), 0, 0.56, 0.34, 0.36);
    const s = face * 0.22;
    p.blob(light(colors, fur, 0.3), [[s - 0.24, 0.06], [s * 1.3, -0.16], [s + 0.24, 0.06], [s + 0.16, 0.24], [s - 0.16, 0.24]], 0);
    const line = distinct(light(colors, fur, 0.3), [colors.ink, colors.pale], 60);
    if (look.mouth === 'open') p.disc(line, s * 1.2, 0.17, 0.08, 0.09);
    else if (look.mouth === 'smile') p.arc(line, 0.032, s * 1.2, 0.08, 0.11, 0.15 * Math.PI, 0.85 * Math.PI);
    p.ball(pink, s * 1.7, -0.04, 0.13, 0.1);
    p.disc(light(colors, pink, 0.6), s * 1.7 - 0.04, -0.075, 0.035, 0.022);
    for (const side of [-1, 1]) {
      const eye: Dot = [s + side * 0.21, -0.2];
      if (look.asleep) p.arc(distinct(fur, [colors.pale, colors.ink], 60), 0.03, eye[0], eye[1] - 0.03, 0.07, 0.1 * Math.PI, 0.9 * Math.PI);
      else {
        p.ball(near(colors, 190, 0.74), eye[0], eye[1], 0.135, 0.135, 0, 0.05);
        p.disc(colors.night ? deep(colors, near(colors, 200, 0.75), 0.85) : colors.ink, eye[0] + 0.01, eye[1] + 0.015, 0.045, 0.055);
      }
      for (const d of [-0.05, 0.04]) p.line(distinct(fur, [colors.pale, colors.ink], 60), 0.014, [s + side * 0.24, 0.06 + d], [s + side * 0.52, 0.03 + d * 2.4]);
    }
    if (!look.asleep) p.line(colors.ink, 0.03, [s - 0.08, -0.21], [s + 0.08, -0.21]);
    if (look.hat === 0) {
      // Helmet with a lamp
      p.form(cloth, (c) => {
        c.moveTo(-0.44, -0.36);
        c.bezierCurveTo(-0.42, -0.94, 0.42, -0.94, 0.44, -0.36);
        c.quadraticCurveTo(0, -0.5, -0.44, -0.36);
      });
      p.ball(other, s, -0.64, 0.13);
      p.disc(light(colors, near(colors, 50, 0.85), 0.4), s, -0.64, 0.08);
    } else if (look.hat === 1) {
      p.form(cloth, (c) => c.ellipse(0, -0.42, 0.66, 0.14, 0, 0, TAU));
      p.form(cloth, (c) => {
        c.moveTo(-0.36, -0.44);
        c.bezierCurveTo(-0.36, -0.98, -0.1, -0.86, 0, -0.8);
        c.bezierCurveTo(0.1, -0.86, 0.36, -0.98, 0.36, -0.44);
        c.quadraticCurveTo(0, -0.34, -0.36, -0.44);
      });
      p.limb(other, [[-0.36, -0.5], [0, -0.43], [0.36, -0.5]], [0.05, 0.05, 0.05], 0.02);
    } else if (look.hat === 2) {
      p.poly(cloth, [[-0.42, -0.4], [0.42, -0.4], [0.62, -0.96], [0.1, -0.7]]);
      p.ball(other, 0.62, -0.98, 0.1);
      p.limb(other, [[-0.42, -0.38], [0, -0.48], [0.42, -0.38]], [0.075, 0.075, 0.075]);
    }
  }, 0, false, 0.036);
}
/** Broad digging paws with five claws */
const paw = ({ pen, pink, fur }: Hoard, from: Dot, to: Dot, turn: number, size = 0.2) => {
  pen.limb(fur, [from, between(from, to, 0.55), to], [0.12, 0.11, 0.09]);
  pen.at(to[0], to[1], size, (p) => {
    for (let i = 0; i < 5; i++) {
      const a = (i - 2) * 0.42 - Math.PI / 2;
      p.limb(pink, [[Math.cos(a) * 0.4, Math.sin(a) * 0.4], [Math.cos(a) * 1.0, Math.sin(a) * 1.0]], [0.22, 0.12], 0.12);
    }
    p.ball(pink, 0, 0, 0.62, 0.55, 0, 0.12);
    p.disc(pink, 0, -0.2, 0.5, 0.42);
  }, turn);
};

const SCENES: readonly ((hoard: Hoard) => void)[] = [
  // Found one
  (h) => {
    mound(h);
    drawMole(h, 0, 0.1, 0.86, { hat: 0, mouth: 'open' });
    paw(h, [-0.4, 0.3], [-0.42, -0.62], 0.3);
    paw(h, [0.4, 0.3], [0.42, -0.62], -0.3);
    h.coin(0, 0, -0.86, 0.5, 0.1);
    for (const side of [-1, 1]) h.pen.ball(h.pink, side * 0.42, -0.72, 0.1, 0.07, side * 0.6);
  },
  // Is it real?
  (h) => {
    mound(h);
    drawMole(h, 0, -0.1, 0.9, { hat: 1, mouth: 'full', face: 0.5 });
    h.coin(1, 0.5, 0.0, 0.42, 0.4);
    paw(h, [-0.4, 0.3], [0.06, 0.36], 1.2);
    paw(h, [0.42, 0.28], [0.72, 0.36], -0.3);
  },
  // Through the glass
  (h) => {
    mound(h);
    drawMole(h, -0.2, -0.08, 0.88, { hat: 2, mouth: 'smile', face: 0.8 });
    h.coin(2, 0.56, 0.5, 0.46, -0.2);
    paw(h, [-0.56, 0.4], [-0.72, 0.62], 2.4);
    const { pen } = h;
    pen.limb(deep(pen.look, h.cloth, 0.2), [[0.36, 0.42], [0.5, 0.18]], [0.05, 0.045]);
    pen.form(withAlpha(near(pen.look, 200, 0.85), 0.55), (c) => c.arc(0.6, -0.06, 0.27, 0, TAU), 0.09, deep(pen.look, h.other, 0.4));
    pen.arc(pen.look.pale, 0.03, 0.6, -0.06, 0.18, 3.4, 4.6);
    paw(h, [0.16, 0.4], [0.34, 0.44], 0.5);
  },
  // The wheelbarrow
  (h) => {
    const { pen, cloth, other, shade } = h;
    pen.disc(shade, 0.05, 0.84, 1.0, 0.13);
    drawMole(h, -0.52, 0.02, 0.84, { hat: 0, mouth: 'smile', face: 0.7 });
    for (const x of [-0.68, -0.34]) pen.ball(h.pink, x, 0.84, 0.16, 0.08);
    for (const [i, x, y, s] of [[3, 0.3, 0.06, 0.26], [4, 0.72, 0.08, 0.25], [5, 0.52, -0.16, 0.27]]) h.coin(i, x, y, s, i);
    pen.line(deep(pen.look, cloth, 0.55), 0.09, [-0.2, 0.42], [0.3, 0.52], [0.62, 0.68]);
    pen.poly(cloth, [[0.02, 0.1], [1.0, 0.1], [0.78, 0.56], [0.2, 0.56]]);
    pen.ball(deep(pen.look, other, 0.3), 0.68, 0.68, 0.18);
    pen.disc(pen.look.pale, 0.68, 0.68, 0.06);
    pen.line(deep(pen.look, cloth, 0.55), 0.08, [0.2, 0.56], [0.14, 0.84]);
    paw(h, [-0.36, 0.26], [-0.16, 0.42], 1.7, 0.17);
  },
  // Sleeps on his money like a dragon
  (h) => {
    const { pen, fur, pink, shade, cloth } = h;
    pen.disc(shade, 0.05, 0.82, 1.05, 0.16);
    for (const [i, x, y, s] of [[1, -0.7, 0.56, 0.32], [2, 0.7, 0.58, 0.3], [3, -0.24, 0.62, 0.34], [4, 0.26, 0.6, 0.33], [5, 0.0, 0.42, 0.34]]) h.coin(i, x, y, s, i * 1.3);
    pen.blob(fur, [[-0.9, 0.26], [-0.8, -0.16], [-0.2, -0.42], [0.5, -0.3], [0.86, 0.06], [0.8, 0.32], [0, 0.42]]);
    pen.limb(pink, [[0.84, 0.22], [1.06, 0.12]], [0.05, 0.02]);
    pen.blob(cloth, [[-0.2, -0.46], [0.5, -0.34], [0.94, 0.06], [0.88, 0.36], [0.24, 0.44], [-0.04, 0.1]]);
    for (const [x, y] of [[0.2, -0.16], [0.5, -0.02], [0.3, 0.2], [0.68, 0.2]]) pen.disc(h.other, x, y, 0.06);
    pen.at(-0.55, 0.04, 1, (p) => drawMole({ ...h, pen: p }, 0, 0, 0.78, { hat: 2, mouth: 'smile', asleep: true }), -0.35);
    paw(h, [-0.5, 0.36], [-0.3, 0.42], 1.4, 0.16);
  },
  // A worm wears a ring
  (h) => {
    const { pen, pink, shade } = h;
    const worm = distinct(h.earth, [pink, deep(pen.look, pink, 0.2), pen.look.pale], 50);
    pen.disc(shade, 0.06, 0.66, 0.9, 0.12);
    pen.limb(worm, [[-0.86, 0.56], [-0.5, 0.36], [-0.12, 0.56]], [0.1, 0.13, 0.14]);
    h.coin(7, -0.02, 0.02, 0.62, 0.1);
    pen.ball(h.earth, -0.02, 0.08, 0.17, 0.17, 0, 0.03);
    pen.limb(worm, [[-0.04, 0.1], [0.34, 0.24], [0.56, -0.1], [0.44, -0.42]], [0.13, 0.145, 0.14, 0.16]);
    for (const t of [0.16, 0.3]) pen.arc(deep(pen.look, worm, 0.25), 0.025, 0.12 + t, 0.2, 0.12, -1.2, 1.2);
    const line = distinct(worm, [pen.look.ink, pen.look.pale], 60);
    for (const x of [0.38, 0.52]) pen.disc(line, x, -0.46, 0.028, 0.036);
    pen.arc(line, 0.026, 0.45, -0.4, 0.07, 0.15 * Math.PI, 0.85 * Math.PI);
    pen.poly(h.cloth, [[0.28, -0.56], [0.6, -0.56], [0.54, -0.82], [0.34, -0.82]]);
    pen.limb(h.cloth, [[0.2, -0.55], [0.68, -0.55]], [0.035, 0.035]);
  },
  // The pot it all came in
  (h) => {
    const { pen, cloth, other, shade, earth } = h;
    const clay = distinct(earth, [near(pen.look, 18, 0.5), cloth], 60);
    pen.disc(shade, 0.05, 0.72, 1.0, 0.16);
    pen.at(-0.2, 0.14, 1, (p) => {
      p.blob(clay, [[-0.62, 0.16], [-0.5, -0.4], [0, -0.58], [0.36, -0.36], [0.62, -0.32], [0.62, 0.34], [0.36, 0.4], [0, 0.6], [-0.5, 0.5]]);
      p.ball(deep(p.look, clay, 0.6), 0.6, 0, 0.12, 0.33);
      p.stroke(deep(p.look, clay, 0.72), 0.14, (c) => c.ellipse(0.3, -0.5, 0.2, 0.13, 0.5, Math.PI * 0.9, Math.PI * 2.1));
      p.stroke(clay, 0.085, (c) => c.ellipse(0.3, -0.5, 0.2, 0.13, 0.5, Math.PI * 0.9, Math.PI * 2.1));
      p.curve(other, 0.06, [[-0.18, -0.52], [-0.1, 0], [-0.18, 0.55]]);
      p.curve(other, 0.06, [[0.14, -0.46], [0.22, 0], [0.14, 0.48]]);
      for (let i = 0; i < 5; i++) p.facet(other, [0.0, -0.38 + i * 0.18], [0.1, -0.3 + i * 0.18], [0.0, -0.22 + i * 0.18]);
      p.poly(earth, [[-0.62, -0.16], [-0.36, -0.1], [-0.42, 0.1], [-0.68, 0.2], [-0.72, 0]], 0.02);
    }, 0.12);
    for (const [i, x, y, s] of [[2, 0.62, 0.28, 0.26], [3, 0.88, 0.56, 0.25], [4, 0.46, 0.56, 0.27]]) h.coin(i, x, y, s, i * 2);
  },
  // One stands on its edge, one rolls away
  (h) => {
    const { pen, shade, soil, own } = h;
    const { metal } = h;
    pen.curve(deep(pen.look, soil, 0.25), 0.05, [[-1.1, 0.6], [-0.7, 0.72], [-0.2, 0.66], [0.24, 0.72]]);
    pen.disc(shade, 0.44, 0.74, 0.62, 0.1);
    const m = metal(6);
    pen.at(0.3, 0.05, 1, (p) => {
      p.ball(m.edge, 0.13, 0, 0.5, 0.68);
      for (let i = 0; i < 13; i++) p.line(m.low, 0.022, polar(1, -1.3 + i * 0.217).map((v, k) => v * (k ? 0.68 : 0.5) + (k ? 0 : 0.03)) as unknown as Dot, polar(1, -1.3 + i * 0.217).map((v, k) => v * (k ? 0.68 : 0.5) + (k ? 0 : 0.12)) as unknown as Dot);
      p.ctx.save();
      p.ctx.scale(0.735, 1);
      h.coin(6, 0, 0, 0.68, 0.3 + own[0] * 0.3, p);
      p.ctx.restore();
    });
    for (const [x, y] of [[-0.5, 0.2], [-0.62, -0.02], [-0.46, -0.24]]) pen.line(h.other, 0.035, [x, y], [x - 0.24, y + 0.03]);
  },
];

export const treasureCoinFaces: PatternGenerator = {
  name: 'treasure-coin-faces',
  displayName: 'Treasure Coin Faces',
  description: 'A hoard of very old coins. The rulers on them are invented and have a cold, a nose with a bird on it or a crown that is too big, a horse winks, a tortoise carries a temple, and a mole with glasses collects them all.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, below] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand)];
    const [firstMotif, firstScene, firstMetal, slideX, slideY, firstColor] = rolls(order, 6);
    const coinSize = getParam(options, paramDefs, 'coinSize');
    const relief = getParam(options, paramDefs, 'relief');
    const wear = getParam(options, paramDefs, 'wear');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), coinSize * 0.19, 60);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Earth
    const brown = near(look, 28, night ? 0.24 : 0.62);
    const earth = lerpColor(bg, brown, night ? 0.5 : 0.5);
    const soil = lerpColor(earth, night ? pale : ink, night ? 0.12 : 0.2);
    const shade = lerpColor(earth, ink, night ? 0.62 : 0.42);
    ctx.fillStyle = earth;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);

    const metals: Metal[] = (look.single ? [0.78, 0.6, 0.9, 0.5] : [0.72, 0.8, 0.52, 0.66]).map((level, i) => {
      const color = look.single ? toned(look, brights[0], level) : [near(look, 45, level), lerpColor(near(look, 215, level), toned(look, bg, level), 0.55), near(look, 18, level), near(look, 38, level)][i];
      const base = Math.abs(lightness(color) - lightness(earth)) < 1.2 ? lerpColor(color, night ? pale : lightness(earth) > 6 ? ink : pale, 0.24) : color;
      return { field: base, raised: light(look, base, 0.22), high: light(look, base, 0.72), low: deep(look, base, 0.46), edge: deep(look, base, 0.34) };
    });
    const metalAt = (index: number) => metals[wrap(index + Math.floor(firstMetal * 8), metals.length)];
    const patina = near(look, 160, night ? 0.5 : 0.52);
    const fur = distinct(earth, [lerpColor(ink, near(look, 260, 0.4), 0.4), lerpColor(ink, pale, 0.42), lerpColor(ink, pale, 0.6)], 60);
    const pink = distinct(fur, [light(look, near(look, 8, 0.7), 0.25), light(look, near(look, 8, 0.7), 0.6), pale], 60);
    const clothes = brights.filter((color) => contrastRatio(color, earth) >= 1.35 && contrastRatio(color, fur) >= 1.2);
    const pool = clothes.length > 0 ? clothes : [pale];
    const [stepX, stepY] = [2.12, 1.84];
    const [ox, oy] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];
    const [rows, cols] = [Math.ceil(halfY / stepY) + 2, Math.ceil(halfX / stepX) + 2];
    const spotOf = (col: number, row: number): Dot => [ox + (col + (row % 2 ? 0.5 : 0)) * stepX, oy + row * stepY];
    const seen = ([x, y]: Dot, room: number) => Math.abs(x) < halfX + room && Math.abs(y) < halfY + room;
    const strikeAt = (metal: Metal, motif: number, own: readonly number[], turn: number): Strike => ({ metal, motif: MOTIFS[wrap(motif, MOTIFS.length)], own, earth, shade, patina, relief, wear, turn, holed: own[10] < wear * 0.28 });

    // Pebbles, roots and the coins further down
    const tops: (() => void)[] = [];
    for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
      const spot = spotOf(col, row);
      if (!seen(spot, 2.4)) continue;
      const lower = rolls(below(col, row), 24);
      for (let i = 0; i < 5; i++) {
        const [x, y] = [spot[0] + (lower[i] - 0.5) * stepX, spot[1] + (lower[i + 5] - 0.5) * stepY];
        const size = 0.06 + lower[i + 10] * 0.09;
        pen.disc(shade, x + 0.03, y + 0.05, size, size * 0.8);
        pen.ball(i % 2 ? soil : lerpColor(earth, pale, 0.25), x, y, size, size * 0.8, lower[i], 0.02);
      }
      for (const [k, dx, dy] of [[0, 0.5, 0.33], [1, 0, 0.62]] as const) {
        const [x, y] = [spot[0] + dx * stepX + (lower[15 + k] - 0.5) * 0.4, spot[1] + dy * stepY + (lower[17 + k] - 0.5) * 0.3];
        if (!seen([x, y], 0.9)) continue;
        const m = metalAt(col + row * 2 + k + 1);
        const dim: Metal = { field: lerpColor(m.field, shade, 0.36), raised: lerpColor(m.raised, shade, 0.36), high: lerpColor(m.high, shade, 0.36), low: lerpColor(m.low, shade, 0.36), edge: lerpColor(m.edge, shade, 0.36) };
        const turn = lower[19 + k] * TAU;
        pen.at(x, y, 0.62 + lower[21 + k] * 0.12, (p) => drawCoin(p, strikeAt(dim, col * 5 + row * 3 + k * 9 + 4, lower.slice(k, k + 12), turn), unit > 70), turn, false, 0.045);
      }
      const own = rolls(places(col, row), 16);
      const [x, y] = [spot[0] + (own[12] - 0.5) * 0.24, spot[1] + (own[13] - 0.5) * 0.24];
      if (!seen([x, y], 1.3)) continue;
      // One place in six belongs to somebody
      const seat = col - row * 2 + Math.floor(firstScene * 6);
      const guest = wrap(seat, 6) === 0;
      tops.push(() => {
        if (!guest) {
          const turn = (own[14] - 0.5) * 0.9;
          pen.at(x, y, 0.98 + own[15] * 0.14, (p) => drawCoin(p, strikeAt(metalAt(col + row * 2), col * 3 + row * 8 + Math.floor(firstMotif * MOTIFS.length), own, turn), true), turn);
          return;
        }
        const color = (index: number) => pool[wrap(col + row + index + Math.floor(firstColor * 7), pool.length)];
        const cloth = color(0);
        pen.at(x, y, 1.02, (p) =>
          SCENES[wrap(seat / 6 + row * 3 + Math.floor(firstScene * 48), SCENES.length)]({
            pen: p,
            own,
            earth,
            soil,
            shade,
            fur,
            pink,
            cloth,
            other: distinct(cloth, [color(1), color(2), pale, ink], 90),
            metal: (index) => metalAt(index + col),
            coin: (index, cx, cy, size, turn = 0, on = p) => on.at(cx, cy, size, (q) => drawCoin(q, { ...strikeAt(metalAt(index + col), index * 7 + col * 3 + row, own, turn), holed: false }, unit * size > 24), turn, false, 0.03 / Math.max(0.5, size)),
          }),
        );
      });
    }
    for (const draw of tops) draw();
    ctx.restore();
  },
};
