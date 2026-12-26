import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'posterSize', label: 'Poster Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkLayers', label: 'Ink Layers', min: 2, max: 4, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'bands', label: 'Bands', min: 3, max: 12, step: 1, defaultValue: 12 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** A line that rolls in on itself. It starts at (x, y) and first runs towards `angle`. */
function curl(x: number, y: number, r: number, angle: number, way: number, turns = 1.5): Dot[] {
  const [cx, cy] = polar(r, angle + (way * Math.PI) / 2, x, y);
  const steps = Math.ceil(turns * 9);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return polar(r * (1 - 0.8 * t), angle - (way * Math.PI) / 2 + way * t * turns * TAU, cx, cy);
  });
}

// ── Shapes that are added to one path. All run the same way round, so they never cancel each other. ─────────

function loop(c: Ctx, points: readonly Dot[], smooth: boolean) {
  const area = points.reduce((sum, [x, y], i) => {
    const [x2, y2] = points[(i + 1) % points.length];
    return sum + x * y2 - x2 * y;
  }, 0);
  const list = area < 0 ? [...points].reverse() : points;
  if (smooth) traceSmooth(c, list);
  else {
    list.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  }
}
const blob = (c: Ctx, ...points: Dot[]) => loop(c, points, true);
const poly = (c: Ctx, ...points: Dot[]) => loop(c, points, false);
function disc(c: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
  c.closePath();
}
function limb(c: Ctx, points: readonly Dot[], widths: readonly number[]) {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : 8);
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const side = (way: number) => spots.map(([x, y, w], i): Dot => polar(w, heading[i] + (way * Math.PI) / 2, x, y));
  loop(c, [...side(-1), ...side(1).reverse()], false);
  for (const i of [0, spots.length - 1]) disc(c, spots[i][0], spots[i][1], spots[i][2]);
}
/** Thin rays from one point */
function rays(c: Ctx, x: number, y: number, r0: number, r1: number, count: number, share = 0.5, from = 0, to = TAU) {
  const step = (to - from) / count;
  for (let k = 0; k < count; k++) {
    const a = from + k * step;
    poly(c, polar(r0, a, x, y), polar(r1, a, x, y), polar(r1, a + step * share, x, y), polar(r0, a + step * share, x, y));
  }
}
function ring(c: Ctx, x: number, y: number, r0: number, r1: number, from: number, to: number) {
  const steps = Math.max(2, Math.ceil((to - from) * 6));
  const edge = (r: number) => Array.from({ length: steps + 1 }, (_, i) => polar(r, from + ((to - from) * i) / steps, x, y));
  loop(c, [...edge(r0), ...edge(r1).reverse()], false);
}

type Trace = (c: Ctx) => void;

/** One sheet on the press. x runs from -0.5 to 0.5 and y from -0.7 to 0.7. */
interface Press {
  /** 0 is the ground, 1 the player, 2 the second colour. Every ink is transparent. */
  ink: (layer: 0 | 1 | 2, trace: Trace) => void;
  /** Coarse dots inside a shape. `full` is their size from 0 to 0.7. */
  dots: (shape: Trace, full: (x: number, y: number) => number) => void;
  /** Left free by all inks */
  paper: (trace: Trace) => void;
  /** All inks on top of each other */
  dark: (trace: Trace) => void;
}
type Act = (press: Press) => void;

const FIELD: Trace = (c) => c.roundRect(-0.45, -0.65, 0.9, 1.3, 0.01);
const openEye = ({ paper, dark }: Press, x: number, y: number, r: number, look = 0.3) => {
  paper((c) => disc(c, x, y, r));
  dark((c) => disc(c, x + r * look, y, r * 0.58));
};
const closedEyes = ({ dark }: Press, list: readonly (readonly [number, number, number])[]) =>
  dark((c) => {
    for (const [x, y, r] of list) ring(c, x, y - r * 0.3, r * 0.75, r * 1.1, 0.15 * Math.PI, 0.85 * Math.PI);
  });
const smile = ({ dark }: Press, x: number, y: number, r: number) => dark((c) => ring(c, x, y, r * 0.8, r * 1.08, 0.18 * Math.PI, 0.82 * Math.PI));

/** A whale sings into a very small microphone */
const whale: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const body: Trace = (c) => {
    blob(c, [-0.41, 0.04], [-0.33, -0.18], [-0.04, -0.28], [0.22, -0.16], [0.36, 0.06], [0.38, 0.26], [0.16, 0.36], [-0.14, 0.36], [-0.36, 0.24]);
    limb(c, [[0.28, 0.22], [0.4, 0], [0.34, -0.26]], [0.13, 0.08, 0.035]);
    blob(c, [0.34, -0.24], [0.17, -0.32], [0.16, -0.42], [0.33, -0.36], [0.45, -0.46], [0.47, -0.34]);
  };
  ink(0, (c) => {
    disc(c, -0.04, -0.12, 0.42);
    for (let k = 0; k < 3; k++) loop(c, [...Array.from({ length: 19 }, (_, i): Dot => [-0.45 + i * 0.05, 0.42 + k * 0.085 + (i % 2 ? 0.018 : -0.018)]), ...Array.from({ length: 19 }, (_, i): Dot => [0.45 - i * 0.05, 0.47 + k * 0.085 + (i % 2 ? 0.018 : -0.018)])], true);
  });
  ink(1, body);
  ink(2, (c) => {
    blob(c, [-0.38, 0.14], [-0.1, 0.2], [0.22, 0.2], [0.2, 0.35], [-0.14, 0.36], [-0.35, 0.25]);
    for (const [x, way] of [[-0.13, -1], [-0.09, 1]] as const) limb(c, curl(x, -0.34, 0.09, -Math.PI / 2, way, 0.9), Array.from({ length: 10 }, (_, i) => 0.024 - i * 0.0012));
    blob(c, [0.02, 0.18], [0.14, 0.3], [0.1, 0.5], [-0.02, 0.36]);
  });
  dots(body, (_, y) => 0.5 - (y + 0.28) * 1.1);
  paper((c) => {
    for (let k = 0; k < 5; k++) limb(c, [[-0.3 + k * 0.035, 0.18 + k * 0.03], [-0.1, 0.22 + k * 0.028], [0.12 - k * 0.02, 0.215 + k * 0.028]], [0.004, 0.006, 0.003]);
  });
  openEye(press, -0.22, 0.02, 0.036, -0.3);
  dark((c) => {
    blob(c, [-0.41, 0.08], [-0.3, 0.09], [-0.2, 0.12], [-0.3, 0.16], [-0.39, 0.15]);
    limb(c, [[-0.42, 0.62], [-0.43, 0.22]], [0.006, 0.006]);
    limb(c, [[-0.48, 0.63], [-0.36, 0.63]], [0.007, 0.007]);
    disc(c, -0.435, 0.2, 0.022, 0.028);
  });
};

/** Three cacti at sunset */
const cacti: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const plants: Trace = (c) => {
    for (const [x, top, w] of [[-0.27, -0.12, 0.085], [0, -0.32, 0.105], [0.27, -0.04, 0.09]]) limb(c, [[x, 0.6], [x, 0.2], [x, top]], [w, w, w * 0.92]);
    limb(c, [[-0.27, 0.22], [-0.41, 0.18], [-0.41, 0]], [0.035, 0.04, 0.034]);
    limb(c, [[0, 0.06], [-0.15, 0.06], [-0.155, -0.1]], [0.035, 0.036, 0.032]);
    limb(c, [[0, 0.12], [0.14, 0.12], [0.13, -0.02]], [0.034, 0.036, 0.032]);
    limb(c, [[0.27, 0.24], [0.42, 0.2], [0.41, 0.02]], [0.035, 0.038, 0.032]);
  };
  ink(0, (c) => {
    disc(c, 0, 0.02, 0.27);
    rays(c, 0, 0.02, 0.31, 0.62, 30, 0.4, Math.PI, TAU);
    c.rect(-0.45, 0.5, 0.9, 0.15);
  });
  ink(1, plants);
  ink(2, (c) => {
    // Guitar, trumpet, rattles, and a flower on every head
    disc(c, -0.24, 0.38, 0.1);
    disc(c, -0.15, 0.31, 0.072);
    limb(c, [[-0.12, 0.28], [0.06, 0.13]], [0.018, 0.016]);
    limb(c, [[0.02, 0.0], [0.2, -0.14]], [0.014, 0.014]);
    poly(c, [0.17, -0.12], [0.2, -0.28], [0.33, -0.18]);
    for (const x of [0.41, -0.41]) disc(c, x, x > 0 ? -0.04 : -0.06, 0.05, 0.062);
    for (const [x, y] of [[-0.27, -0.22], [0, -0.44], [0.27, -0.14]]) for (let k = 0; k < 5; k++) disc(c, ...polar(0.034, (k / 5) * TAU, x, y), 0.026);
  });
  dots(plants, (x) => 0.32 + x * 0.8);
  paper((c) => {
    disc(c, -0.24, 0.37, 0.028);
    for (const [x, y0] of [[-0.27, 0], [0, -0.16], [0.27, 0.08]]) for (let j = 0; j < 6; j++) for (const dx of [-0.052, 0.052]) limb(c, [[x + dx - 0.006, y0 + 0.16 + j * 0.075], [x + dx + 0.006, y0 + 0.14 + j * 0.075]], [0.004, 0.004]);
  });
  for (const [x, y] of [[-0.27, -0.06], [0, -0.22], [0.27, 0.02]]) {
    closedEyes(press, [[x - 0.035, y, 0.02], [x + 0.035, y, 0.02]]);
    if (x) smile(press, x, y + 0.02, 0.03);
    else dark((c) => disc(c, x + 0.01, y + 0.05, 0.016));
  }
  dark((c) => limb(c, [[-0.24, 0.38], [0.05, 0.14]], [0.004, 0.004]));
};

/** The hair of the pianist is the piano */
const pianist: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const [cx, cy] = [0, -0.06];
  ink(0, (c) => {
    rays(c, cx, cy, 0.44, 0.78, 44, 0.45);
    blob(c, [-0.45, 0.65], [-0.4, 0.42], [-0.12, 0.3], [0.12, 0.3], [0.4, 0.42], [0.45, 0.65]);
  });
  ink(1, (c) => {
    ring(c, cx, cy, 0.17, 0.42, Math.PI * 0.86, Math.PI * 2.14);
    blob(c, [-0.36, 0.65], [-0.3, 0.42], [-0.08, 0.32], [0.08, 0.32], [0.3, 0.42], [0.36, 0.65]);
  });
  paper((c) => {
    for (let k = 0; k < 14; k++) ring(c, cx, cy, 0.22, 0.405, Math.PI * (0.87 + k * 0.0907), Math.PI * (0.87 + k * 0.0907 + 0.078));
    poly(c, [-0.06, 0.34], [0.06, 0.34], [0, 0.6]);
  });
  const face: Trace = (c) => {
    disc(c, cx, cy + 0.01, 0.19, 0.21);
    limb(c, [[0, 0.1], [0, 0.32]], [0.055, 0.06]);
  };
  ink(2, (c) => {
    face(c);
    for (const side of [-1, 1]) {
      limb(c, [[side * 0.3, 0.52], [side * 0.45, 0.3], [side * 0.37, 0.06]], [0.05, 0.045, 0.028]);
      for (let k = 0; k < 4; k++) limb(c, [[side * (0.35 + k * 0.012), 0.05], polar(0.14 - k * 0.006, -Math.PI / 2 + side * (-0.75 + k * 0.32), side * 0.37, 0.05)], [0.016, 0.011]);
    }
  });
  dots(face, (x) => 0.25 + x * 1.6);
  dark((c) => {
    for (let k = 0; k < 13; k++) if (k % 7 !== 2 && k % 7 !== 6) ring(c, cx, cy, 0.3, 0.42, Math.PI * (0.955 + k * 0.0907 - 0.022), Math.PI * (0.955 + k * 0.0907 + 0.022));
    for (const side of [-1, 1]) poly(c, [0, 0.36], [side * 0.075, 0.325], [side * 0.075, 0.395]);
  });
  closedEyes(press, [[-0.075, -0.05, 0.036], [0.075, -0.05, 0.036]]);
  smile(press, 0, 0.03, 0.06);
};

/** Moths play around the lamp */
const moths: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const [cx, cy] = [0, -0.08];
  ink(0, (c) => {
    FIELD(c);
  });
  paper((c) => {
    disc(c, cx, cy, 0.17);
    rays(c, cx, cy, 0.2, 0.34, 26, 0.36);
  });
  ink(2, (c) => {
    blob(c, [0, -0.2], [0.09, -0.12], [0.075, -0.01], [0.035, 0.05], [-0.035, 0.05], [-0.075, -0.01], [-0.09, -0.12]);
    disc(c, cx, cy, 0.26);
  });
  dark((c) => {
    c.roundRect(-0.034, 0.05, 0.068, 0.06, 0.01);
    limb(c, [[0, 0.1], [0, 0.65]], [0.008, 0.008]);
    limb(c, [[-0.02, 0.03], [-0.025, -0.08], [0, -0.05], [0.025, -0.08], [0.02, 0.03]], [0.004, 0.004, 0.004, 0.004, 0.004]);
  });
  const players = [[-0.29, -0.43, 0.5, 1], [0.28, -0.45, -0.4, 1.05], [-0.33, -0.02, 1.2, 0.95], [0.33, 0.02, -1.2, 0.95], [-0.24, 0.38, 2.6, 1.1], [0.25, 0.4, -2.6, 1.05]] as const;
  const wings: Trace = (c) => {
    for (const [x, y, turn, s] of players) {
      const at = (px: number, py: number): Dot => [x + (px * Math.cos(turn) - py * Math.sin(turn)) * s, y + (px * Math.sin(turn) + py * Math.cos(turn)) * s];
      for (const side of [-1, 1]) {
        blob(c, at(0, 0.02), at(side * 0.05, -0.07), at(side * 0.15, -0.11), at(side * 0.17, -0.05), at(side * 0.1, 0.02));
        blob(c, at(0, 0), at(side * 0.1, 0.03), at(side * 0.11, 0.09), at(side * 0.05, 0.11), at(0, 0.04));
      }
    }
  };
  paper(wings);
  ink(1, wings);
  dots(wings, (x, y) => 0.1 + Math.hypot(x - cx, y - cy) * 0.7);
  ink(2, (c) => {
    for (const [x, y, turn, s] of players) {
      const at = (px: number, py: number): Dot => [x + (px * Math.cos(turn) - py * Math.sin(turn)) * s, y + (px * Math.sin(turn) + py * Math.cos(turn)) * s];
      for (const side of [-1, 1]) disc(c, ...at(side * 0.11, -0.06), 0.022 * s);
      disc(c, ...at(0.04, 0.045), 0.026 * s, 0.019 * s, turn);
      limb(c, [at(0.04, 0.045), at(0.1, 0.03)], [0.007, 0.006]);
    }
  });
  dark((c) => {
    for (const [x, y, turn, s] of players) {
      const at = (px: number, py: number): Dot => [x + (px * Math.cos(turn) - py * Math.sin(turn)) * s, y + (px * Math.sin(turn) + py * Math.cos(turn)) * s];
      limb(c, [at(0, -0.05), at(0, 0.02), at(0, 0.11)], [0.018, 0.022, 0.012]);
      disc(c, ...at(0, -0.07), 0.026 * s);
      for (const side of [-1, 1]) limb(c, [at(side * 0.01, -0.09), at(side * 0.035, -0.12), at(side * 0.06, -0.13)], [0.004, 0.004, 0.006]);
      limb(c, [at(0.02, 0), at(0.1, 0.07)], [0.004, 0.004]);
    }
  });
};

/** A drummer with eight arms */
const drummer: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const angles = [-2.75, -2.2, -0.94, -0.39, 0.15, 0.62, 2.52, 2.99];
  const [cx, cy] = [0, -0.02];
  const drum = (k: number): Dot => polar(k === 1 || k === 2 ? 0.44 : 0.36, angles[k], cx, cy + 0.06);
  ink(0, (c) => {
    for (let k = 0; k < 4; k++) ring(c, cx, cy, 0.16 + k * 0.17, 0.24 + k * 0.17, 0, TAU * 0.9999);
  });
  const body: Trace = (c) => {
    blob(c, [0, -0.16], [0.1, -0.12], [0.12, 0.05], [0.1, 0.3], [-0.1, 0.3], [-0.12, 0.05], [-0.1, -0.12]);
    disc(c, 0, -0.28, 0.115, 0.13);
    for (const [k] of angles.entries()) {
      const [x, y] = drum(k);
      const start: Dot = [Math.sign(x) * 0.07, -0.08 + (k === 1 || k === 2 ? 0 : k === 0 || k === 3 ? 0.05 : k === 4 || k === 7 ? 0.1 : 0.15)];
      const bend = between(start, [x, y], 0.5);
      limb(c, [start, [bend[0], bend[1] + 0.05], between(start, [x, y], 0.82)], [0.034, 0.028, 0.02]);
    }
  };
  ink(2, (c) => {
    for (const [k] of angles.entries()) disc(c, ...drum(k), k === 1 || k === 2 ? 0.1 : 0.085, k === 1 || k === 2 ? 0.032 : 0.085, k === 1 ? -0.35 : k === 2 ? 0.35 : 0);
    disc(c, 0, 0.42, 0.2);
  });
  ink(1, body);
  dots((c) => disc(c, 0, 0.42, 0.2), (x) => 0.35 + x * 1.4);
  paper((c) => {
    for (const k of [0, 3, 4, 5, 6, 7]) disc(c, ...drum(k), 0.06);
    ring(c, 0, 0.42, 0.13, 0.15, 0, TAU * 0.9999);
  });
  dark((c) => {
    for (const [k] of angles.entries()) {
      const [x, y] = drum(k);
      const hand = between([Math.sign(x) * 0.07, 0], [x, y], 0.8);
      limb(c, [[hand[0], hand[1] + 0.02], [x + Math.sign(x) * 0.02, y - 0.03]], [0.006, 0.008]);
      disc(c, x + Math.sign(x) * 0.02, y - 0.03, 0.013);
    }
    // Hair that shakes
    blob(c, [-0.12, -0.27], [-0.17, -0.4], [-0.1, -0.38], [-0.06, -0.48], [0, -0.41], [0.08, -0.48], [0.1, -0.38], [0.18, -0.38], [0.12, -0.27], [0.04, -0.34], [-0.04, -0.34]);
  });
  closedEyes(press, [[-0.042, -0.26, 0.022], [0.042, -0.26, 0.022]]);
  smile(press, 0, -0.23, 0.045);
};

/** A giraffe and a double bass, both very tall */
const giraffe: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const animal: Trace = (c) => {
    limb(c, [[0.4, 0.66], [0.3, 0.3], [0.24, -0.1], [0.2, -0.44]], [0.2, 0.13, 0.075, 0.06]);
    blob(c, [0.25, -0.54], [0.12, -0.55], [-0.02, -0.44], [0, -0.38], [0.12, -0.37], [0.24, -0.42]);
    limb(c, [[0.28, -0.5], [0.37, -0.56]], [0.035, 0.012]);
    for (const x of [0.17, 0.23]) {
      limb(c, [[x, -0.52], [x + 0.01, -0.61]], [0.013, 0.012]);
      disc(c, x + 0.01, -0.62, 0.02);
    }
    limb(c, [[0.24, 0.26], [0.02, 0.32], [-0.12, 0.2]], [0.045, 0.036, 0.026]);
    limb(c, [[0.22, 0.12], [0.08, 0], [-0.12, -0.24]], [0.042, 0.032, 0.024]);
  };
  ink(0, (c) => {
    c.rect(-0.45, -0.65, 0.5, 1.3);
    rays(c, 0.05, 0.05, 0, 0.75, 22, 0.42, -Math.PI / 2, Math.PI / 2);
  });
  ink(1, (c) => {
    blob(c, [-0.17, -0.04], [-0.06, 0.02], [-0.07, 0.16], [-0.01, 0.34], [-0.04, 0.58], [-0.17, 0.63], [-0.3, 0.58], [-0.33, 0.34], [-0.27, 0.16], [-0.28, 0.02]);
    limb(c, [[-0.17, 0], [-0.17, -0.42]], [0.026, 0.018]);
    disc(c, -0.17, -0.45, 0.034);
  });
  ink(2, animal);
  dots(animal, (_, y) => 0.12 + (y + 0.5) * 0.5);
  dark((c) => {
    for (const [x, y, r] of [[0.21, -0.28, 0.026], [0.26, -0.2, 0.024], [0.22, -0.1, 0.03], [0.29, -0.02, 0.03], [0.22, 0.06, 0.03], [0.33, 0.12, 0.036], [0.25, 0.2, 0.034], [0.36, 0.28, 0.04], [0.28, 0.38, 0.04], [0.4, 0.44, 0.04], [0.32, 0.54, 0.042]]) blob(c, [x - r, y], [x - r * 0.4, y - r], [x + r * 0.8, y - r * 0.7], [x + r, y + r * 0.4], [x, y + r]);
    for (const x of [-0.182, -0.17, -0.158]) limb(c, [[x, -0.42], [x, 0.5]], [0.0025, 0.0025]);
    c.roundRect(-0.23, 0.36, 0.12, 0.018, 0.004);
    for (const side of [-1, 1]) limb(c, [[-0.17 + side * 0.075, 0.24], [-0.17 + side * 0.085, 0.3], [-0.17 + side * 0.07, 0.35]], [0.006, 0.008, 0.006]);
    limb(c, [[-0.36, 0.12], [0.04, 0.24]], [0.006, 0.006]);
    disc(c, 0.02, -0.44, 0.007);
  });
  paper((c) => disc(c, -0.17, 0.6, 0.012));
  closedEyes(press, [[0.13, -0.47, 0.024]]);
};

/** The cat is the gramophone */
const gramophone: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  ink(0, (c) => disc(c, 0.02, -0.12, 0.43));
  paper((c) => {
    for (const r of [0.2, 0.27, 0.34, 0.4]) ring(c, 0.02, -0.12, r - 0.004, r + 0.004, 0, TAU * 0.9999);
  });
  const cat: Trace = (c) => {
    blob(c, [-0.18, 0], [-0.05, 0.1], [0.02, 0.36], [0, 0.56], [-0.34, 0.56], [-0.38, 0.34], [-0.32, 0.1]);
    disc(c, -0.2, -0.04, 0.155, 0.135);
    for (const side of [-1, 1]) poly(c, [-0.2 + side * 0.05, -0.13], [-0.2 + side * 0.14, -0.26], [-0.2 + side * 0.15, -0.06]);
    limb(c, [[-0.06, 0.52], [0.22, 0.54], [0.36, 0.42], [0.3, 0.28]], [0.045, 0.036, 0.032, 0.02]);
  };
  ink(1, cat);
  const horn: Trace = (c) => {
    limb(c, [[-0.16, 0.05], [-0.02, 0.09], [0.08, -0.04]], [0.014, 0.022, 0.05]);
    blob(c, [0.05, -0.02], [0.08, -0.22], [0.16, -0.42], [0.27, -0.42], [0.31, -0.32], [0.41, -0.28], [0.42, -0.15], [0.3, -0.06], [0.14, 0.02]);
  };
  ink(2, horn);
  dots(horn, (x) => 0.55 - x * 1.1);
  ink(2, (c) => c.roundRect(-0.42, 0.56, 0.86, 0.08, 0.01));
  dark((c) => {
    disc(c, 0.31, -0.29, 0.05, 0.13, 0.62);
    for (const [x, y] of [[0.17, -0.34], [0.36, -0.16]]) limb(c, [[0.1, -0.05], [x, y]], [0.003, 0.004]);
    for (const side of [-1, 1]) for (const k of [-1, 1]) limb(c, [[-0.2 + side * 0.07, 0.01 + k * 0.008], [-0.2 + side * 0.2, 0.01 + k * 0.026]], [0.003, 0.003]);
    disc(c, -0.2, -0.005, 0.016, 0.011);
  });
  closedEyes(press, [[-0.26, -0.05, 0.028], [-0.14, -0.05, 0.028]]);
  paper((c) => blob(c, [-0.2, 0.14], [-0.12, 0.26], [-0.16, 0.44], [-0.26, 0.42], [-0.28, 0.24]));
};

/** An accordion with a head at both ends */
const accordion: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const [cx, cy, r] = [0, 0.24, 0.31];
  const at = (t: number) => Math.PI * (1.02 + t * 0.96);
  ink(0, (c) => {
    rays(c, cx, cy, 0.1, 1.2, 40, 0.5, Math.PI, TAU);
    c.rect(-0.45, 0.42, 0.9, 0.23);
  });
  const folds: Trace = (c) => {
    for (let k = 0; k < 16; k += 2) ring(c, cx, cy, r - 0.13, r + 0.13, at(k / 16), at((k + 1) / 16));
  };
  ink(1, folds);
  ink(2, (c) => {
    for (let k = 1; k < 16; k += 2) ring(c, cx, cy, r - 0.1, r + 0.1, at(k / 16), at((k + 1) / 16));
    for (const side of [-1, 1]) for (let k = 0; k < 3; k++) disc(c, side * (0.24 + k * 0.07), 0.54, 0.022, 0.03);
  });
  dots(folds, (_, y) => 0.55 + (y - 0.1) * 0.9);
  const heads: Trace = (c) => {
    for (const side of [-1, 1]) {
      disc(c, side * 0.31, 0.34, 0.13, 0.125);
      for (const x of [-0.05, 0.05]) limb(c, [[side * 0.31 + x, 0.25], [side * 0.31 + x * 1.7, 0.16], [side * 0.31 + x * 2.6, 0.12]], [0.008, 0.008, 0.016]);
    }
  };
  paper(heads);
  ink(1, heads);
  paper((c) => {
    for (let k = 0; k < 7; k++) disc(c, ...polar(r + 0.17, at(0.14 + k * 0.12), cx, cy), 0.014);
  });
  dark((c) => {
    for (const side of [-1, 1]) for (let k = 0; k < 4; k++) limb(c, [[side * (0.12 + k * 0.05), 0.45], [side * (0.1 + k * 0.055), 0.52]], [0.012, 0.01]);
  });
  closedEyes(press, [[-0.35, 0.33, 0.024], [-0.27, 0.33, 0.024]]);
  smile(press, -0.31, 0.36, 0.036);
  for (const x of [0.27, 0.35]) openEye(press, x, 0.32, 0.024, -0.3);
  dark((c) => disc(c, 0.31, 0.39, 0.022, 0.028));
};

/** The full moon plays the trumpet over the roofs */
const moon: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const ball: Trace = (c) => disc(c, -0.08, -0.2, 0.3);
  ink(0, (c) => FIELD(c));
  paper(ball);
  ink(2, ball);
  dots(ball, (x, y) => 0.12 + Math.hypot(x + 0.16, y + 0.28) * 1.2 - 0.12);
  ink(1, (c) => {
    limb(c, [[0.08, -0.12], [0.24, 0]], [0.018, 0.02]);
    blob(c, [0.22, -0.03], [0.38, -0.08], [0.44, -0.06], [0.4, 0.06], [0.31, 0.17], [0.25, 0.16], [0.22, 0.03]);
    ring(c, 0.17, 0, 0.03, 0.045, 0, TAU * 0.9999);
    // Roofs
    poly(c, [-0.45, 0.65], [-0.45, 0.4], [-0.34, 0.28], [-0.23, 0.4], [-0.23, 0.46], [-0.12, 0.34], [0, 0.46], [0, 0.5], [0.1, 0.5], [0.1, 0.36], [0.16, 0.36], [0.16, 0.44], [0.29, 0.31], [0.45, 0.46], [0.45, 0.65]);
  });
  paper((c) => {
    for (const [x, y] of [[-0.37, 0.44], [-0.31, 0.44], [-0.14, 0.5], [-0.08, 0.5], [0.26, 0.47], [0.33, 0.47], [0.33, 0.55], [-0.37, 0.54], [0.06, 0.57]]) c.rect(x - 0.017, y - 0.022, 0.034, 0.044);
    for (const [x, y, r] of [[0.36, -0.5, 0.012], [0.28, -0.38, 0.008], [-0.38, -0.56, 0.009], [0.41, -0.3, 0.007], [0.16, -0.57, 0.007], [-0.41, 0.12, 0.008]]) disc(c, x, y, r);
  });
  closedEyes(press, [[-0.15, -0.24, 0.045], [0.02, -0.24, 0.04]]);
  dark((c) => {
    limb(c, [[-0.07, -0.2], [-0.04, -0.14], [-0.08, -0.13]], [0.006, 0.007, 0.005]);
    disc(c, 0.06, -0.12, 0.022, 0.018);
    for (const k of [0, 1, 2]) limb(c, [[0.14 + k * 0.03, -0.09 + k * 0.022], [0.155 + k * 0.03, -0.12 + k * 0.022]], [0.006, 0.008]);
  });
};

/** A choir of mushrooms */
const mushrooms: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const singers = [[-0.27, -0.2, 0.17], [0.24, -0.26, 0.19], [-0.02, 0.06, 0.2], [-0.32, 0.28, 0.13], [0.32, 0.26, 0.14]] as const;
  ink(0, (c) => {
    rays(c, 0, 0.7, 0.2, 1.5, 26, 0.5, Math.PI, TAU);
    blob(c, [-0.46, 0.66], [-0.4, 0.5], [0, 0.46], [0.4, 0.5], [0.46, 0.66]);
  });
  ink(2, (c) => {
    for (const [x, y, r] of singers) limb(c, [[x, y], [x + r * 0.1, y + r], [x, 0.6]], [r * 0.4, r * 0.38, r * 0.5]);
  });
  const caps: Trace = (c) => {
    for (const [x, y, r] of singers) blob(c, [x - r, y + r * 0.1], [x - r * 0.72, y - r * 0.62], [x, y - r * 0.95], [x + r * 0.72, y - r * 0.62], [x + r, y + r * 0.1], [x + r * 0.5, y + r * 0.22], [x - r * 0.5, y + r * 0.22]);
  };
  ink(1, caps);
  dots(caps, (x) => 0.3 + x * 0.5);
  paper((c) => {
    for (const [x, y, r] of singers) for (const [dx, dy, s] of [[-0.55, -0.22, 0.13], [-0.1, -0.6, 0.15], [0.42, -0.4, 0.12], [0.1, -0.12, 0.1], [0.72, -0.06, 0.08]]) disc(c, x + dx * r, y + dy * r, s * r, s * r * 0.86);
  });
  dark((c) => {
    for (const [i, [x, y, r]] of singers.entries()) disc(c, x + r * 0.08, y + r * 0.82, r * 0.13, r * (0.14 + (i % 3) * 0.05));
  });
  closedEyes(press, singers.flatMap(([x, y, r]) => [-1, 1].map((side) => [x + r * 0.07 + side * r * 0.17, y + r * 0.5, r * 0.1] as const)));
};

/** Two birds play a fish bone */
const fishbone: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  ink(0, (c) => {
    disc(c, 0, 0.12, 0.4);
    rays(c, 0, -0.45, 0.1, 0.5, 20, 0.4, Math.PI, TAU);
  });
  const head: Trace = (c) => blob(c, [-0.44, 0.24], [-0.34, 0.06], [-0.2, 0.08], [-0.19, 0.4], [-0.34, 0.42]);
  ink(1, (c) => {
    head(c);
    limb(c, [[-0.2, 0.24], [0.34, 0.24]], [0.016, 0.012]);
    poly(c, [0.32, 0.24], [0.45, 0.06], [0.42, 0.24], [0.45, 0.42]);
  });
  ink(2, (c) => {
    for (let k = 0; k < 7; k++) c.roundRect(-0.15 + k * 0.066, 0.24 - (0.19 - k * 0.019), 0.046, (0.19 - k * 0.019) * 2, 0.014);
  });
  const birds: Trace = (c) => {
    for (const side of [-1, 1]) {
      blob(c, [side * 0.24, -0.52], [side * 0.34, -0.44], [side * 0.38, -0.26], [side * 0.3, -0.08], [side * 0.18, -0.12], [side * 0.14, -0.3], [side * 0.15, -0.46]);
      poly(c, [side * 0.34, -0.14], [side * 0.46, 0], [side * 0.36, -0.02]);
      limb(c, [[side * 0.22, -0.26], [side * 0.12, -0.2], [side * 0.08, -0.12]], [0.04, 0.03, 0.02]);
    }
  };
  ink(1, birds);
  ink(2, (c) => {
    for (const side of [-1, 1]) {
      poly(c, [side * 0.16, -0.46], [side * 0.02, -0.4], [side * 0.15, -0.37]);
      for (const x of [0.22, 0.29]) limb(c, [[side * x, -0.1], [side * (x + 0.01), 0.02]], [0.008, 0.008]);
    }
  });
  dots(birds, (_, y) => 0.7 + y * 1.2);
  openEye(press, -0.33, 0.18, 0.036, 0);
  for (const side of [-1, 1]) openEye(press, side * 0.21, -0.43, 0.026, -side * 0.3);
  dark((c) => {
    for (const side of [-1, 1]) {
      limb(c, [[side * 0.09, -0.14], [side * 0.05 - 0.02, 0.06 + (side > 0 ? 0.03 : -0.05)]], [0.005, 0.005]);
      disc(c, side * 0.05 - 0.02, 0.07 + (side > 0 ? 0.03 : -0.05), 0.02);
    }
    limb(c, [[-0.42, 0.29], [-0.35, 0.31], [-0.29, 0.28]], [0.005, 0.006, 0.005]);
    limb(c, [[-0.4, 0.62], [0.4, 0.62]], [0.01, 0.01]);
    for (const x of [-0.26, 0.26]) limb(c, [[x, 0.4], [x * 1.2, 0.62]], [0.008, 0.008]);
  });
  paper((c) => {
    for (let k = 0; k < 7; k++) for (const side of [-1, 1]) disc(c, -0.127 + k * 0.066, 0.24 + side * (0.19 - k * 0.019 - 0.03), 0.007);
  });
};

/** The beak of the flamingo is a trumpet */
const flamingo: Act = (press) => {
  const { ink, dots, paper, dark } = press;
  const bird: Trace = (c) => {
    blob(c, [-0.02, 0.02], [0.16, -0.04], [0.34, 0.08], [0.42, 0.22], [0.2, 0.26], [0, 0.2]);
    limb(c, [[0.02, 0.12], [-0.16, 0.06], [-0.22, -0.1], [-0.06, -0.24], [0, -0.4], [-0.1, -0.48]], [0.08, 0.058, 0.044, 0.042, 0.044, 0.064]);
  };
  ink(0, (c) => {
    ring(c, 0.05, 0.36, 0, 0.4, Math.PI, TAU);
    ring(c, 0.05, 0.36, 0.45, 0.49, Math.PI, TAU);
    for (let k = 0; k < 4; k++) limb(c, [[-0.4 + k * 0.05, 0.43 + k * 0.06], [0.42 - k * 0.07, 0.43 + k * 0.06]], [0.013, 0.013]);
  });
  ink(1, bird);
  ink(2, (c) => {
    limb(c, [[-0.13, -0.47], [-0.24, -0.42]], [0.026, 0.02]);
    blob(c, [-0.22, -0.45], [-0.36, -0.46], [-0.45, -0.38], [-0.42, -0.26], [-0.33, -0.22], [-0.25, -0.34]);
    for (let k = 0; k < 4; k++) blob(c, [0.12 + k * 0.03, 0.02 + k * 0.03], [0.26 + k * 0.02, 0.04 + k * 0.036], [0.42, 0.14 + k * 0.04], [0.24, 0.1 + k * 0.03]);
  });
  dots(bird, (_, y) => 0.12 + (y + 0.5) * 0.6);
  dark((c) => {
    limb(c, [[0.14, 0.24], [0.15, 0.42], [0.13, 0.6]], [0.01, 0.009, 0.008]);
    limb(c, [[0.22, 0.24], [0.08, 0.36], [0.2, 0.44]], [0.01, 0.012, 0.008]);
    limb(c, [[0.08, 0.6], [0.18, 0.6]], [0.007, 0.007]);
    disc(c, -0.385, -0.34, 0.03, 0.1, 0.72);
    for (const k of [0, 1, 2]) limb(c, [[-0.2 - k * 0.03, -0.46 + k * 0.012], [-0.21 - k * 0.03, -0.5 + k * 0.012]], [0.006, 0.008]);
  });
  closedEyes(press, [[-0.09, -0.49, 0.024]]);
  paper((c) => {
    for (const [x, y] of [[0.28, -0.46], [0.36, -0.36], [0.2, -0.56]]) disc(c, x, y, 0.012);
  });
};

const ACTS: readonly Act[] = [whale, pianist, cacti, moths, gramophone, drummer, mushrooms, giraffe, moon, accordion, flamingo, fishbone];

// scheme-mode: semantic
export const screenprintConcertNights: PatternGenerator = {
  name: 'screenprint-concert-nights',
  displayName: 'Screenprint Concert Nights',
  description:
    'Prints for concerts that nobody could hear. A whale sings into a small microphone, three cacti play, the hair of a pianist is the piano, moths meet at the lamp and a drummer has eight arms. The inks are shifted and grow loud where they overlap.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const posterSize = getParam(options, paramDefs, 'posterSize');
    const inkLayers = Math.round(getParam(options, paramDefs, 'inkLayers'));
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.4 * posterSize, 92, 0.01);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstHue, firstAct] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);

    const [wide, high] = [0.965, 1.345];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high * 0.6];
    pen.flat(lerpColor(ink, pale, 0.12), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [rows, cols] = [Math.ceil(halfY / high + 1.1), Math.ceil(halfX / wide + 1.1)];

    for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
      const own = rolls(cellAt(row, col), 20);
      const x = offX + (col + wrap(row, 2) * 0.5) * wide + (own[0] - 0.5) * 0.03;
      const y = offY + row * high + (wrap(col, 2) - 0.5) * 0.05 + (own[1] - 0.5) * 0.03;
      if (Math.abs(x) - 0.62 > halfX || Math.abs(y) - 0.82 > halfY) continue;
      const serial = col + row * 5 + Math.floor(firstHue * 12);
      const act = ACTS[wrap(col + row * 5 + Math.floor(firstAct * 12), 12) % bands];

      pen.at(x, y, 1, (sheet) => {
        // The sheet: thick paper with a torn edge
        const torn = (c: Ctx) => {
          const edge = (k: number, i: number) => Math.sin(i * 2.4 + k * 1.9 + own[2] * 9) * 0.0035 + Math.sin(i * 5.3 + own[3] * 9) * 0.003;
          for (let i = 0; i < 16; i++) c.lineTo(-0.5 + i / 16, -0.7 + edge(0, i));
          for (let i = 0; i < 22; i++) c.lineTo(0.5 + edge(1, i), -0.7 + (i / 22) * 1.4);
          for (let i = 0; i < 16; i++) c.lineTo(0.5 - i / 16, 0.7 + edge(2, i));
          for (let i = 0; i < 22; i++) c.lineTo(-0.5 + edge(3, i), 0.7 - (i / 22) * 1.4);
          c.closePath();
        };
        const stock = lerpColor(single ? pale : [pale, lerpColor(pale, near(look, 45, 0.8), 0.3), pale, lerpColor(pale, near(look, 200, 0.8), 0.18)][wrap(serial, 4)], ink, night ? 0.05 : 0.01);
        sheet.at(0.012, 0.016, 1, (shadow) => shadow.form(withAlpha(ink, 0.35), torn, 0));
        sheet.form(stock, torn, 0.006, lerpColor(stock, ink, 0.4));

        // Inks: strong, light enough to be loud when they lie on each other
        const level = [0.66, 0.5, 0.6, 0.62];
        const first = toned(look, colors[wrap(serial, colors.length)], level[0]);
        const others = [1, 2, 3, 4].map((k) => colors[wrap(serial + k, colors.length)]);
        const second = single ? lerpColor(ink, pale, 0.42) : distinct(first, others.map((color) => toned(look, color, level[1])), 120);
        const pool = others.map((color) => toned(look, color, level[2])).filter((color) => color !== second);
        const third = single ? lerpColor(ink, pale, 0.6) : (pool.find((color) => distinct(first, [color], 90) === color && distinct(second, [color], 90) === color) ?? pool[0] ?? first);
        const fourth = single ? lerpColor(ink, pale, 0.7) : toned(look, colors[wrap(serial + 3, colors.length)], level[3]);
        const inks = [single ? lerpColor(ink, pale, 0.74) : first, second, inkLayers > 2 ? third : first];
        const dotInk = inkLayers > 3 ? fourth : second;
        const black = lerpColor(ink, single ? pale : near(look, 230, 0.3), 0.08);
        // Every ink has slipped a little in its own direction
        const slip = [0, 1, 2, 3].map((k): Dot => polar(0.006 + own[5 + k] * 0.009, own[9 + k] * TAU));

        const { ctx: c } = sheet;
        c.save();
        c.beginPath();
        torn(c);
        c.clip();
        const print = (color: string, trace: Trace, [dx, dy]: Dot, multiply: boolean) => {
          c.save();
          if (multiply) c.globalCompositeOperation = 'multiply';
          c.translate(dx, dy);
          c.fillStyle = color;
          c.beginPath();
          trace(c);
          c.fill();
          c.restore();
        };
        act({
          ink: (layer, trace) => print(inks[layer], trace, slip[layer], true),
          paper: (trace) => print(stock, trace, slip[1], false),
          dark: (trace) => print(black, trace, slip[1], false),
          dots: (shape, full) => {
            c.save();
            c.translate(...slip[3]);
            c.beginPath();
            shape(c);
            c.clip();
            c.globalCompositeOperation = 'multiply';
            c.rotate(0.35);
            const back = (px: number, py: number): Dot => [px * Math.cos(0.35) - py * Math.sin(0.35), px * Math.sin(0.35) + py * Math.cos(0.35)];
            screenTone(sheet, dotInk, [-0.72, -0.8, 0.72, 0.8], (px, py) => {
              const [ax, ay] = back(px, py);
              return Math.max(0, Math.min(0.62, full(ax, ay)));
            }, 0.036);
            c.restore();
          },
        });
        c.restore();
        // Tape on two corners
        for (const [side, k] of [[-1, 15], [1, 16]] as const) if (own[k] < 0.55) sheet.at(side * 0.44, -0.69, 1, (tape) => tape.flat(withAlpha(lerpColor(pale, ink, 0.24), 0.75), -0.06, -0.02, 0.12, 0.04), side * 0.5 + (own[k + 2] - 0.5) * 0.4);
      }, (own[4] - 0.5) * 0.05);
    }
    ctx.restore();
  },
};
