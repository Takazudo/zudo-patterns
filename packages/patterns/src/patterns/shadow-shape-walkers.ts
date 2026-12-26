import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shadowLength', label: 'Shadow Length', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'surprises', label: 'Surprises', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Shapes stand on two legs, y = 0 is the ground. ─────────

interface Solid {
  trace: (ctx: Ctx) => void;
  /** Where the eyes are */
  eyes: Dot;
  /** Where the legs begin */
  hip: number;
}

const corners = (points: readonly Dot[]) => (c: Ctx) => {
  for (const p of points) c.lineTo(...p);
  c.closePath();
};

const SOLIDS = {
  triangle: { trace: corners([[0, -0.94], [0.42, -0.2], [-0.42, -0.2]]), eyes: [0, -0.44], hip: 0.16 },
  square: { trace: corners([[-0.32, -0.86], [0.32, -0.86], [0.32, -0.22], [-0.32, -0.22]]), eyes: [0, -0.6], hip: 0.16 },
  circle: { trace: (c) => c.arc(0, -0.55, 0.35, 0, TAU), eyes: [0, -0.6], hip: 0.13 },
  hexagon: { trace: corners(Array.from({ length: 6 }, (_, i) => polar(0.36, (i / 6) * TAU, 0, -0.53))), eyes: [0, -0.58], hip: 0.13 },
  dome: { trace: (c) => {
    c.arc(0, -0.22, 0.42, Math.PI, TAU);
    c.closePath();
  }, eyes: [0, -0.4], hip: 0.18 },
  tower: { trace: corners([[-0.2, -1.0], [0.2, -1.0], [0.2, -0.2], [-0.2, -0.2]]), eyes: [0, -0.76], hip: 0.1 },
  star: { trace: starAt(0, -0.56, 0.44, 5, 0.5), eyes: [0, -0.54], hip: 0.12 },
  egg: { trace: (c) => c.ellipse(0, -0.48, 0.42, 0.28, 0, 0, TAU), eyes: [0, -0.52], hip: 0.15 },
  rhombus: { trace: corners([[0, -1.0], [0.34, -0.58], [0, -0.16], [-0.34, -0.58]]), eyes: [0, -0.6], hip: 0.08 },
  bucket: { trace: corners([[-0.38, -0.8], [0.38, -0.8], [0.24, -0.22], [-0.24, -0.22]]), eyes: [0, -0.58], hip: 0.13 },
  ring: { trace: (c) => {
    c.arc(0, -0.56, 0.37, 0, TAU);
    c.moveTo(0.15, -0.5);
    c.arc(0, -0.5, 0.15, TAU, 0, true);
  }, eyes: [0, -0.76], hip: 0.14 },
  quarter: { trace: (c) => {
    c.moveTo(-0.32, -0.2);
    c.lineTo(-0.32, -0.92);
    c.arc(-0.32, -0.2, 0.72, -Math.PI / 2, 0);
    c.closePath();
  }, eyes: [-0.08, -0.52], hip: 0.16 },
} satisfies Record<string, Solid>;

type SolidName = keyof typeof SOLIDS;
type Gait = 'walk' | 'run' | 'stop' | 'look';

interface Walker {
  color: string;
  line: string;
  shoe: string;
}

function legs(pen: Pen, line: string, shoe: string, hip: number, gait: Gait) {
  const feet: readonly [Dot, Dot] = gait === 'run' ? [[-hip - 0.22, -0.12], [hip + 0.18, -0.02]] : gait === 'walk' ? [[-hip - 0.08, -0.03], [hip + 0.08, -0.03]] : [[-hip, -0.03], [hip, -0.03]];
  for (const [i, foot] of feet.entries()) {
    const from: Dot = [(i ? 1 : -1) * hip, -0.24];
    pen.line(line, 0.05, from, gait === 'run' ? elbow(from, foot, 0.17, 0.15, -1) : between(from, foot, 0.5), foot);
    pen.form(shoe, (c) => {
      c.arc(foot[0] + 0.035, foot[1] + 0.03, 0.075, Math.PI, TAU);
      c.closePath();
    }, 0);
  }
}

function drawSolid(pen: Pen, name: SolidName, { color, line, shoe }: Walker, gait: Gait, glance = 0) {
  const { trace, eyes, hip } = SOLIDS[name];
  legs(pen, line, shoe, hip, gait);
  pen.form(color, trace, 0);
  const eye = distinct(color, [line, pen.look.pale], 90);
  for (const s of [-1, 1]) {
    pen.disc(eye, eyes[0] + s * 0.085 + glance * 0.05, eyes[1] + Math.abs(glance) * 0.02, 0.028, gait === 'run' ? 0.046 : 0.036);
  }
  if (name === 'ring') return;
  const mx = eyes[0] + glance * 0.05;
  if (gait === 'run' || gait === 'look') pen.disc(eye, mx, eyes[1] + 0.12, 0.032, gait === 'run' ? 0.045 : 0.03);
  else pen.arc(eye, 0.022, mx, eyes[1] + 0.05, 0.06, 0.4, Math.PI - 0.4);
}

// ── Shadows are flat pictures that stand on y = 0. `hole` is the ground that shows through. ─────────

type Shade = (pen: Pen, dark: string, hole: string) => void;

const SHADES = {
  cat(pen, dark, hole) {
    pen.limb(dark, [[-0.24, -0.08], [-0.52, -0.12], [-0.56, -0.5], [-0.42, -0.62]], [0.06, 0.06, 0.05, 0.03], 0);
    for (const x of [-0.26, -0.12, 0.14, 0.28]) pen.flat(dark, x - 0.05, -0.36, 0.1, 0.36, 0.03);
    pen.flat(dark, -0.32, -0.56, 0.66, 0.34, 0.16);
    pen.disc(dark, 0.3, -0.74, 0.22, 0.2);
    pen.facet(dark, [0.1, -0.78], [0.1, -1.08], [0.32, -0.88]);
    pen.facet(dark, [0.5, -0.78], [0.52, -1.08], [0.3, -0.88]);
    for (const x of [0.22, 0.38]) pen.disc(hole, x, -0.76, 0.035, 0.05);
  },
  dragon(pen, dark, hole) {
    pen.limb(dark, [[-0.5, -0.04], [-0.34, -0.3], [-0.06, -0.42], [0.1, -0.8], [0.2, -1.0]], [0.03, 0.14, 0.24, 0.17, 0.14], 0);
    for (const [x, y] of [[-0.34, -0.46], [-0.2, -0.62], [-0.08, -0.82], [0.02, -1.0]]) pen.facet(dark, [x - 0.1, y + 0.02], [x - 0.12, y - 0.2], [x + 0.1, y - 0.04]);
    for (const x of [-0.16, 0.1]) pen.flat(dark, x - 0.07, -0.34, 0.14, 0.34, 0.04);
    pen.blob(dark, [[0.1, -1.16], [0.3, -1.2], [0.62, -1.1], [0.62, -1.0], [0.34, -0.98], [0.58, -0.9], [0.52, -0.84], [0.2, -0.86]], 0);
    pen.disc(hole, 0.3, -1.08, 0.04, 0.05);
    pen.limb(dark, [[0.1, -0.66], [0.34, -0.66], [0.4, -0.76]], [0.05, 0.045, 0.04], 0);
  },
  giraffe(pen, dark, hole) {
    for (const x of [-0.28, -0.14, 0.12, 0.24]) pen.flat(dark, x - 0.04, -0.5, 0.08, 0.5);
    pen.blob(dark, [[-0.36, -0.56], [0, -0.66], [0.3, -0.72], [0.3, -0.42], [-0.32, -0.4]], 0);
    pen.limb(dark, [[0.18, -0.56], [0.36, -1.2]], [0.13, 0.07], 0);
    pen.blob(dark, [[0.26, -1.28], [0.42, -1.34], [0.66, -1.22], [0.62, -1.14], [0.34, -1.12]], 0);
    for (const x of [0.32, 0.42]) pen.line(dark, 0.035, [x, -1.28], [x, -1.42]);
    pen.line(dark, 0.035, [-0.34, -0.54], [-0.46, -0.3]);
    for (const [x, y] of [[-0.2, -0.54], [-0.02, -0.52], [0.16, -0.58], [0.26, -0.84], [0.32, -1.02]]) pen.disc(hole, x, y, 0.045);
  },
  hedgehog(pen, dark, hole) {
    pen.facet(dark, ...Array.from({ length: 21 }, (_, i) => polar(i % 2 ? 0.4 : 0.56, Math.PI * 0.98 + (i / 20) * Math.PI * 0.96, -0.06, -0.1)));
    pen.facet(dark, [0.26, -0.36], [0.62, -0.12], [0.3, -0.04]);
    pen.disc(dark, 0.62, -0.13, 0.05);
    for (const x of [-0.3, -0.1, 0.16]) pen.flat(dark, x - 0.05, -0.12, 0.1, 0.12, 0.03);
    pen.disc(hole, 0.32, -0.2, 0.03, 0.04);
    pen.disc(dark, -0.06, -0.72, 0.13);
    pen.line(dark, 0.03, [-0.06, -0.82], [0, -0.92]);
  },
  castle(pen, dark, hole) {
    pen.flat(dark, -0.42, -0.5, 0.84, 0.5);
    for (const [x, h] of [[-0.42, 0.86], [-0.1, 1.12], [0.22, 0.8]]) {
      pen.flat(dark, x, -h, 0.2, h);
      for (const k of [0, 0.075, 0.15]) pen.flat(dark, x + k - 0.01, -h - 0.07, 0.05, 0.08);
      pen.flat(hole, x + 0.07, -h + 0.12, 0.06, 0.11, [0.03, 0.03, 0, 0]);
    }
    pen.line(dark, 0.025, [0, -1.16], [0, -1.42]);
    pen.facet(dark, [0, -1.42], [0.22, -1.35], [0, -1.27]);
    pen.flat(hole, -0.08, -0.24, 0.16, 0.24, [0.08, 0.08, 0, 0]);
  },
  dancer(pen, dark) {
    pen.disc(dark, 0.02, -1.02, 0.11);
    pen.disc(dark, 0.02, -1.15, 0.06);
    pen.limb(dark, [[0, -0.88], [0, -0.56]], [0.07, 0.08], 0);
    pen.limb(dark, [[0, -0.84], [-0.22, -1.0], [-0.1, -1.26]], [0.04, 0.035, 0.03], 0);
    pen.limb(dark, [[0, -0.84], [0.22, -1.0], [0.12, -1.26]], [0.04, 0.035, 0.03], 0);
    pen.blob(dark, [[-0.1, -0.64], [0.1, -0.64], [0.44, -0.5], [0.24, -0.42], [0, -0.46], [-0.24, -0.42], [-0.44, -0.5]], 0);
    pen.limb(dark, [[-0.02, -0.5], [-0.02, 0]], [0.05, 0.022], 0);
    pen.limb(dark, [[0.04, -0.5], [0.4, -0.34], [0.62, -0.5]], [0.05, 0.04, 0.02], 0);
  },
  fish(pen, dark, hole) {
    // It goes by wheel
    for (const x of [-0.28, 0.3]) {
      pen.arc(dark, 0.05, x, -0.18, 0.16, 0, TAU);
      pen.disc(dark, x, -0.18, 0.04);
    }
    pen.line(dark, 0.045, [-0.28, -0.18], [-0.12, -0.44], [0.2, -0.44], [0.3, -0.18]);
    pen.line(dark, 0.045, [0.2, -0.44], [0.24, -0.62], [0.36, -0.64]);
    pen.disc(dark, -0.02, -0.72, 0.34, 0.2);
    pen.facet(dark, [-0.28, -0.72], [-0.58, -0.94], [-0.54, -0.5]);
    pen.facet(dark, [-0.1, -0.88], [0.1, -0.9], [-0.08, -1.06]);
    pen.disc(hole, 0.17, -0.77, 0.04);
  },
  bird(pen, dark, hole) {
    pen.blob(dark, [[-0.3, -0.62], [0.1, -0.7], [0.34, -0.96], [0.52, -0.84], [0.4, -0.5], [0.06, -0.38], [-0.22, -0.46]], 0);
    pen.facet(dark, [0.5, -0.92], [0.74, -0.8], [0.48, -0.76]);
    pen.blob(dark, [[-0.02, -0.6], [-0.3, -1.12], [-0.12, -1.24], [0.2, -0.68]], 0);
    pen.facet(dark, [-0.2, -0.62], [-0.66, -0.72], [-0.56, -0.44]);
    for (const x of [0.02, 0.16]) pen.line(dark, 0.035, [x, -0.42], [x - 0.02, 0], [x + 0.1, 0]);
    pen.disc(hole, 0.38, -0.84, 0.035);
  },
  dinosaur(pen, dark, hole) {
    pen.limb(dark, [[-0.72, -0.1], [-0.4, -0.3], [-0.06, -0.52], [0.16, -0.94], [0.28, -1.24]], [0.02, 0.12, 0.26, 0.17, 0.16], 0);
    for (const x of [-0.16, 0.12]) {
      pen.flat(dark, x - 0.08, -0.4, 0.17, 0.4, 0.05);
      pen.disc(dark, x + 0.05, -0.04, 0.13, 0.05);
    }
    pen.flat(dark, 0.14, -1.46, 0.56, 0.3, 0.1);
    pen.facet(dark, [0.3, -1.14], [0.64, -1.08], [0.6, -1.0], [0.24, -1.02]);
    for (const k of [0, 1, 2, 3]) pen.facet(hole, [0.4 + k * 0.07, -1.17], [0.47 + k * 0.07, -1.17], [0.435 + k * 0.07, -1.1]);
    pen.disc(hole, 0.34, -1.36, 0.042);
    pen.limb(dark, [[0.22, -0.8], [0.42, -0.76]], [0.045, 0.035], 0);
  },
  teapot(pen, dark) {
    pen.disc(dark, 0, -0.36, 0.38, 0.34);
    pen.flat(dark, -0.24, -0.08, 0.48, 0.08);
    pen.limb(dark, [[0.26, -0.3], [0.5, -0.42], [0.62, -0.66]], [0.1, 0.06, 0.045], 0);
    pen.arc(dark, 0.075, -0.4, -0.38, 0.18, 1.2, TAU - 1.2);
    pen.flat(dark, -0.18, -0.76, 0.36, 0.08, 0.04);
    pen.disc(dark, 0, -0.82, 0.07);
    for (const k of [0, 1]) pen.curve(dark, 0.04, [[0.64 + k * 0.12, -0.78], [0.7 + k * 0.12, -0.9], [0.62 + k * 0.12, -1.0], [0.68 + k * 0.12, -1.12]]);
  },
  whale(pen, dark, hole) {
    pen.blob(dark, [[-0.56, -0.3], [-0.2, -0.32], [0.1, -0.62], [0.5, -0.56], [0.6, -0.2], [0.4, 0], [-0.1, -0.02], [-0.4, -0.16]], 0);
    pen.blob(dark, [[-0.54, -0.26], [-0.78, -0.44], [-0.62, -0.5], [-0.52, -0.4], [-0.4, -0.52], [-0.34, -0.4]], 0);
    for (const s of [-1, 1]) pen.curve(dark, 0.055, [[0.26, -0.6], [0.26, -0.88], [0.26 + s * 0.14, -1.0], [0.26 + s * 0.24, -0.84]]);
    pen.disc(hole, 0.42, -0.34, 0.036);
  },
} satisfies Record<string, Shade>;

/** Two at a small table */
function cafe(pen: Pen, dark: string, hole: string) {
  for (const s of [-1, 1]) {
    pen.flat(dark, s * 0.46 - 0.17, -0.34, 0.34, 0.055, 0.02);
    for (const k of [-0.13, 0.13]) pen.line(dark, 0.035, [s * 0.46 + k, -0.3], [s * 0.46 + k, 0]);
    pen.line(dark, 0.045, [s * 0.62, -0.32], [s * 0.66, -0.78]);
    if (s < 0) pen.disc(dark, s * 0.44, -0.66, 0.24, 0.3);
    else pen.facet(dark, [s * 0.44, -1.04], [s * 0.72, -0.36], [s * 0.18, -0.36]);
    pen.limb(dark, [[s * 0.36, -0.62], [s * 0.16, -0.68], [s * 0.1, -0.82]], [0.035, 0.03, 0.03], 0);
    pen.flat(dark, s * 0.1 - 0.055, -0.94, 0.11, 0.12, 0.02);
    pen.limb(dark, [[s * 0.36, -0.34], [s * 0.24, -0.3], [s * 0.24, -0.02]], [0.045, 0.045, 0.035], 0);
    pen.disc(hole, s * 0.36, -0.72, 0.026, 0.036);
  }
  pen.flat(dark, -0.2, -0.54, 0.4, 0.05, 0.02);
  pen.line(dark, 0.045, [0, -0.5], [0, 0]);
  pen.flat(dark, -0.12, -0.035, 0.24, 0.035);
}

const PAIRS: readonly (readonly [SolidName, keyof typeof SHADES])[] = [
  ['triangle', 'cat'], ['tower', 'castle'], ['hexagon', 'giraffe'], ['dome', 'hedgehog'], ['star', 'dancer'], ['egg', 'fish'], ['rhombus', 'bird'], ['quarter', 'whale'], ['bucket', 'teapot'], ['ring', 'dinosaur'],
];

const WIDE = 1.5;
const HIGH = 1.52;

// scheme-mode: semantic — a quiet ground from bg, one dark tone for all shadows, foregrounds for the shapes
export const shadowShapeWalkers: PatternGenerator = {
  name: 'shadow-shape-walkers',
  displayName: 'Shadow Shape Walkers',
  description:
    "The shapes go for a walk, but their shadows have other plans: a triangle throws a cat, a square's shadow is late, a circle runs from its own, and two shadows meet and go for a coffee.",
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const shadowLength = getParam(options, paramDefs, 'shadowLength');
    const surprises = getParam(options, paramDefs, 'surprises');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 78);
    const [slideX, slideY, first, hue, tone] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);

    const by = (level: number) => lerpColor(ink, pale, level);
    const grounds = single
      ? [by(night ? 0.52 : 0.94), by(night ? 0.46 : 0.86)]
      : (() => {
        const warm = near(look, tone < 0.5 ? 42 : 20, night ? 0.56 : 0.88);
        const base = lerpColor(warm, by(night ? 0.56 : 0.94), 0.45);
        return [base, lerpColor(base, ink, night ? 0.12 : 0.07)];
      })();
    const dark = single ? by(night ? 0.06 : 0.2) : lerpColor(near(look, 230, 0.2), ink, 0.45);
    // Three or four strong tones, no more
    const strong = single
      ? [by(night ? 1 : 0.42), by(night ? 0.84 : 0.56)]
      : [near(look, 5, night ? 0.6 : 0.54), near(look, 215, night ? 0.4 : 0.46), near(look, 46, night ? 0.86 : 0.74), near(look, 150, night ? 0.4 : 0.48)];
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const STORIES = 8;
    // The sun stands at the upper left, for all of them
    const slantX = 0.4 * shadowLength;
    const slantY = 0.62 * shadowLength;
    const cast = (x: number, y: number, size: number, draw: (p: Pen) => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.transform(size, 0, -slantX * size, -slantY * size, 0, 0);
      draw(new Pen(ctx, look, pen.pixel * size * 0.7, 0));
      ctx.restore();
    };

    pen.flat(grounds[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / HIGH) - 1; offY + (row - 1) * HIGH < halfY; row++) {
      const y = offY + row * HIGH;
      const ground = grounds[wrap(row, 2)];
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      pen.flat(ground, -halfX - 0.1, y - HIGH * 0.36, halfX * 2 + 0.2, HIGH + 0.01);
      const people: (() => void)[] = [];
      for (let col = Math.floor((-halfX - shift) / WIDE) - 2; shift + (col - 1) * WIDE < halfX; col++) {
        const own = rolls(cellAt(row, col), 8);
        const x = shift + (col + 0.36) * WIDE + (own[0] - 0.5) * 0.08;
        const story = wrap(col + row * 3 + Math.floor(first * STORIES), STORIES);
        const s = 0.92 * shapeSize;
        const color = cycle(strong, col + row * 2, hue);
        const walker: Walker = { color, line: dark, shoe: dark };
        const other: Walker = { ...walker, color: cycle(strong, col + row * 2 + 1, hue) };
        const honest = own[1] >= surprises;
        const solid = (name: SolidName, who: Walker, gait: Gait, dx = 0, size = s, glance = 0, turn = 0) => people.push(() => pen.at(x + dx, y, size, (p) => drawSolid(p, name, who, gait, glance), turn));
        const own2 = (name: SolidName, gait: Gait, dx = 0, size = s) => cast(x + dx, y, size, (p) => {
          legs(p, dark, dark, SOLIDS[name].hip, gait);
          p.form(dark, SOLIDS[name].trace, 0);
        });
        const dash = (dx: number, dy: number, long: number) => people.push(() => pen.line(dark, 0.028, [x + dx, y + dy], [x + dx + long, y + dy]));
        if (honest) {
          const name = PAIRS[wrap(col * 3 + row, PAIRS.length)][0];
          own2(name, 'walk');
          solid(name, walker, 'walk');
        } else if (story === 1) {
          // The shadow has overslept and comes running
          solid('square', walker, 'look', 0.24, s, -1);
          cast(x - 0.42, y + 0.1, s, (p) => {
            legs(p, dark, dark, 0.16, 'run');
            p.form(dark, SOLIDS.square.trace, 0);
            p.limb(dark, [[0.3, -0.6], [0.5, -0.72], [0.54, -0.92]], [0.045, 0.04, 0.04], 0);
            p.limb(dark, [[-0.3, -0.6], [-0.48, -0.44], [-0.6, -0.56]], [0.045, 0.04, 0.04], 0);
            for (const k of [-0.09, 0.09]) p.disc(ground, k + 0.05, -0.64, 0.032, 0.05);
            p.disc(ground, 0.05, -0.47, 0.045, 0.06);
          });
          for (const [dx, dy, l] of [[-0.72, 0.12, 0.17], [-0.62, 0.22, 0.17], [-0.5, 0.32, 0.17]]) dash(dx, dy, l);
        } else if (story === 3) {
          // Away from that thing!
          cast(x - 0.2, y, s * 0.98, (p) => SHADES.dragon(p, dark, ground));
          solid('circle', walker, 'run', 0.12, s * 0.9, -1, 0.16);
          for (const [dx, dy] of [[-0.36, -0.62], [-0.42, -0.48], [-0.36, -0.34]]) dash(dx, dy, 0.15);
        } else if (story === 5) {
          // Their shadows know each other
          cast(x + 0.04, y + 0.04, s * 0.98, (p) => cafe(p, dark, ground));
          solid('circle', walker, 'look', -0.36, s * 0.78, 1);
          solid('triangle', other, 'look', 0.36, s * 0.78, -1);
        } else {
          const nth = story === 7 ? 0 : 1 + wrap(Math.floor(story / 2) + (col + row * 2) * 2 + Math.floor(hue * 9), PAIRS.length - 1);
          const [name, shade] = PAIRS[nth];
          cast(x, y, s, (p) => SHADES[shade](p, dark, ground));
          solid(name, walker, own[2] < 0.6 ? 'walk' : 'stop', 0, s, own[3] < 0.4 ? 1 : 0);
        }
      }
      for (const play of people) play();
    }
    ctx.restore();
  },
};
