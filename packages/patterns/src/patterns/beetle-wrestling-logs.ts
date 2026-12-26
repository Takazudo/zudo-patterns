import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beetleSize', label: 'Beetle Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beetleKinds', label: 'Beetle Kinds', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'audience', label: 'Audience', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

function drawSnail(pen: Pen, body: string, shell: string, swirl: string) {
  pen.blob(body, [[-0.76, 0], [-0.4, -0.16], [0.1, -0.18], [0.36, -0.5], [0.56, -0.62], [0.74, -0.46], [0.66, -0.2], [0.5, 0], [0, 0.02]]);
  for (const x of [0.52, 0.68]) {
    pen.line(deep(pen.look, body, 0.3), 0.045, [x, -0.56], [x + 0.08, -0.84]);
    pen.disc(pen.look.ink, x + 0.08, -0.86, 0.055);
  }
  pen.arc(distinct(body, [pen.look.ink, pen.look.pale], 90), 0.035, 0.62, -0.38, 0.08, 0.2, 1.9);
  pen.ball(shell, -0.14, -0.5, 0.42);
  pen.stroke(swirl, 0.08, (c) => {
    for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.32 * (1 - i / 30), i * 0.42, -0.14, -0.5));
  });
}

/** A ladybird or a bee from the side, in the air */
function drawBug(pen: Pen, body: string, mark: string, wing: string, striped: boolean) {
  for (const t of [-0.5, 0.1]) pen.ball(wing, -0.08 + t * 0.2, -0.38, 0.2, 0.36, t);
  const form = (c: Ctx) => c.ellipse(0, 0, 0.52, 0.36, 0, 0, TAU);
  pen.ball(mark, 0.46, -0.04, 0.24);
  pen.form(body, form);
  pen.clip(form, () => {
    if (striped) for (const x of [-0.42, -0.14, 0.14]) pen.flat(mark, x, -0.5, 0.14, 1);
    else for (const [x, y] of [[-0.24, -0.12], [0.06, 0.1], [0.14, -0.18], [-0.16, 0.18]]) pen.disc(mark, x, y, 0.1);
  });
  pen.disc(distinct(mark, [pen.look.pale, pen.look.ink], 90), 0.54, -0.08, 0.05);
  pen.line(pen.look.ink, 0.04, [0.52, -0.24], [0.66, -0.46]);
}

// ── Beetles from the side. They look to the right, stand on y = 0, and the body is one unit long. ─────────

const HORNS = ['fork', 'pincers', 'hercules', 'antlers', 'three', 'feelers', 'neck', 'shovel', 'saw', 'curl'] as const;

type Horn = (typeof HORNS)[number];
type Temper = 'fight' | 'calm' | 'dizzy' | 'happy';

interface Shell {
  horn: Horn;
  body: string;
  wing: string;
  mark: string;
  print: number;
}

const legSets: Record<'stand' | 'push' | 'air', readonly (readonly Dot[])[]> = {
  stand: [[[-0.22, -0.14], [-0.46, -0.24], [-0.56, 0]], [[-0.04, -0.13], [-0.16, -0.2], [-0.2, 0]], [[0.16, -0.14], [0.32, -0.2], [0.38, 0]]],
  push: [[[-0.22, -0.14], [-0.48, -0.26], [-0.7, 0]], [[-0.04, -0.13], [-0.2, -0.22], [-0.34, 0]], [[0.16, -0.14], [0.34, -0.17], [0.28, 0]]],
  air: [[[-0.22, -0.14], [-0.4, 0.02], [-0.3, 0.2]], [[-0.04, -0.13], [-0.12, 0.08], [0.04, 0.2]], [[0.16, -0.14], [0.34, 0.0], [0.28, 0.18]]],
};

function drawHorn(pen: Pen, horn: Horn, color: string, tip: string) {
  const limb = (points: readonly Dot[], widths: readonly number[], c = color) => pen.limb(c, points, widths);
  if (horn === 'fork') {
    limb([[0.14, -0.46], [0.24, -0.62], [0.38, -0.66]], [0.06, 0.045, 0.02]);
    limb([[0.7, -0.62], [0.76, -0.74], [0.86, -0.8]], [0.035, 0.03, 0.02], tip);
    limb([[0.36, -0.28], [0.54, -0.36], [0.68, -0.54], [0.64, -0.74]], [0.06, 0.05, 0.042, 0.02]);
  } else if (horn === 'pincers') {
    limb([[0.4, -0.2], [0.62, -0.12], [0.82, -0.16], [0.9, -0.28]], [0.05, 0.05, 0.042, 0.016]);
    limb([[0.4, -0.3], [0.58, -0.46], [0.8, -0.46], [0.92, -0.34]], [0.055, 0.055, 0.045, 0.016]);
    pen.poly(tip, [[0.6, -0.43], [0.7, -0.43], [0.67, -0.32]]);
  } else if (horn === 'hercules') {
    limb([[0.38, -0.24], [0.58, -0.26], [0.78, -0.42]], [0.05, 0.045, 0.02], tip);
    limb([[0.12, -0.46], [0.38, -0.64], [0.72, -0.6], [0.96, -0.44]], [0.085, 0.062, 0.05, 0.018]);
  } else if (horn === 'antlers') {
    for (const [x, y] of [[0.62, -0.78], [0.86, -0.62]]) limb([[0.56, -0.5], [(0.56 + x) / 2 + 0.03, (y - 0.5) / 2 - 0.02], [x, y]], [0.036, 0.032, 0.016], tip);
    limb([[0.34, -0.3], [0.48, -0.42], [0.62, -0.54], [0.78, -0.82]], [0.055, 0.05, 0.04, 0.016]);
  } else if (horn === 'three') {
    limb([[0.36, -0.26], [0.58, -0.32], [0.76, -0.52]], [0.05, 0.045, 0.016], tip);
    limb([[0.16, -0.46], [0.36, -0.66], [0.6, -0.66]], [0.055, 0.045, 0.014]);
    limb([[0.06, -0.5], [0.14, -0.76], [0.36, -0.84]], [0.055, 0.045, 0.014]);
  } else if (horn === 'feelers') {
    for (const [k, w] of [[0, 0.03], [1, 0.03]] as const) {
      const at = (i: number): Dot => polar(0.52 - k * 0.1, Math.PI * (0.98 + i * 0.1) + Math.PI * 0.32, 0.12 + k * 0.2, -0.26);
      const spots = Array.from({ length: 8 }, (_, i) => at(i - 1)).reverse();
      pen.curve(deep(pen.look, color, 0.7), w * 2.6, spots);
      spots.slice(1).forEach((spot, i) => pen.line(i % 2 ? tip : color, w * 1.7, spots[i], spot));
    }
    limb([[0.42, -0.24], [0.52, -0.2], [0.54, -0.12]], [0.04, 0.035, 0.014], tip);
  } else if (horn === 'shovel') pen.blob(tip, [[0.34, -0.36], [0.56, -0.42], [0.74, -0.3], [0.78, -0.1], [0.58, -0.14], [0.38, -0.12]]);
  else if (horn === 'saw') {
    pen.poly(tip, [[0.36, -0.3], [0.94, -0.5], [0.9, -0.38], [0.84, -0.42], [0.8, -0.32], [0.73, -0.36], [0.69, -0.26], [0.62, -0.3], [0.58, -0.19], [0.4, -0.18]]);
  } else if (horn === 'curl') limb([[0.34, -0.3], [0.6, -0.34], [0.8, -0.52], [0.72, -0.74], [0.54, -0.7], [0.56, -0.58]], [0.066, 0.058, 0.05, 0.042, 0.034, 0.018]);
}

function drawBeetle(pen: Pen, { horn, body, wing, mark, print }: Shell, legs: keyof typeof legSets, temper: Temper) {
  const { look } = pen;
  const leg = (points: readonly Dot[], far: boolean) => {
    const [x, y] = points[2];
    const [hip, knee] = points;
    const color = far ? deep(look, body, 0.4) : light(look, body, 0.12);
    // Thin legs with a sharp knee and a thorn
    pen.limb(color, [knee, [x, y]], [0.026, 0.017]);
    pen.limb(color, [hip, knee], [0.036, 0.03]);
    pen.poly(color, [[mix(knee[0], x, 0.45) - 0.012, mix(knee[1], y, 0.4)], [mix(knee[0], x, 0.5) - 0.06, mix(knee[1], y, 0.52)], [mix(knee[0], x, 0.65) - 0.01, mix(knee[1], y, 0.6)]], 0.012);
    pen.line(color, 0.024, [x, y - 0.008], [x + 0.08, y - 0.012]);
  };
  for (const points of legSets[legs]) leg(points.map(([x, y]): Dot => [x + 0.1, y]), true);
  // Far wing cover and belly
  pen.blob(deep(look, body, 0.25), [[-0.46, -0.2], [0.1, -0.12], [0.34, -0.16], [0.3, -0.3], [-0.4, -0.3]]);
  if (horn === 'neck') {
    pen.limb(body, [[0.2, -0.32], [0.34, -0.56], [0.6, -0.7]], [0.12, 0.066, 0.06]);
    pen.limb(mark, [[0.7, -0.7], [0.86, -0.64]], [0.05, 0.03]);
  }
  const [hx, hy] = horn === 'neck' ? [0.62, -0.7] : [0.36, -0.25];
  if (horn !== 'neck') drawHorn(pen, horn, body, mark);
  pen.ball(body, hx, hy, horn === 'neck' ? 0.11 : 0.135, horn === 'neck' ? 0.1 : 0.125);
  // Neck shield
  const shield: Dot[] = [[0.02, -0.52], [0.18, -0.52], [0.32, -0.36], [0.28, -0.16], [0.06, -0.13]];
  pen.blob(body, shield);
  // Wing cover
  const cover: Dot[] = [[0.1, -0.52], [0.13, -0.3], [0.08, -0.15], [-0.24, -0.13], [-0.52, -0.2], [-0.56, -0.34], [-0.38, -0.56], [-0.12, -0.63]];
  const outline = (c: Ctx) => traceSmooth(c, cover);
  // The far cover shows behind the seam
  pen.blob(deep(look, wing, 0.3), [[0.12, -0.54], [-0.1, -0.67], [-0.38, -0.62], [-0.58, -0.4], [-0.4, -0.4], [0, -0.5]]);
  pen.form(wing, outline);
  pen.clip(outline, () => {
    if (print === 0) for (const y of [-0.52, -0.4, -0.28]) pen.curve(mark, 0.045, [[0.2, y + 0.02], [-0.2, y - 0.04], [-0.6, y + 0.12]]);
    else if (print === 1) for (const [x, y, r] of [[-0.02, -0.46, 0.06], [-0.24, -0.5, 0.07], [-0.12, -0.3, 0.075], [-0.36, -0.34, 0.07], [-0.46, -0.48, 0.04], [0.04, -0.24, 0.045], [-0.28, -0.18, 0.05]]) pen.disc(mark, x, y, r);
    else if (print === 2) for (const x of [-0.04, -0.24, -0.44]) pen.curve(mark, 0.08, [[x + 0.04, -0.7], [x - 0.04, -0.4], [x, -0.05]]);
    else if (print === 3) for (const x of [0, -0.2, -0.4]) pen.curve(mark, 0.055, Array.from({ length: 6 }, (_, i): Dot => [x + (i % 2 ? 0.05 : -0.05), -0.68 + i * 0.12]));
    else if (print === 4) for (const [x, y] of [[-0.04, -0.4], [-0.26, -0.34], [-0.44, -0.4], [-0.16, -0.54], [-0.12, -0.2]]) pen.facet(mark, [x, y - 0.09], [x + 0.07, y], [x, y + 0.09], [x - 0.07, y]);
    else if (print === 5) {
      pen.disc(mark, -0.2, -0.36, 0.2);
      pen.disc(wing, -0.2, -0.36, 0.13);
      pen.disc(mark, -0.2, -0.36, 0.06);
    } else {
      pen.disc(mark, -0.6, -0.3, 0.3, 0.4);
      pen.disc(mark, 0.14, -0.4, 0.13, 0.3);
    }
    // Lacquer: dark below, a window of light above
    pen.form(withAlpha(look.ink, 0.24), (c) => {
      c.rect(-1, -1, 2, 1.2);
      c.ellipse(-0.18, -0.5, 0.52, 0.34, -0.12, TAU, 0, true);
    }, 0);
    pen.limb(withAlpha(look.pale, 0.75), [[-0.38, -0.47], [-0.26, -0.55], [-0.1, -0.565]], [0.016, 0.026, 0.014], 0);
  });
  for (const points of legSets[legs]) leg(points, false);
  // Face
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.4);
  const dark = look.ink;
  const line = distinct(body, [look.pale, look.ink], 110);
  const [ex, ey] = [hx + 0.05, hy - 0.05];
  if (temper === 'calm' || temper === 'happy') pen.arc(line, 0.026, ex, temper === 'calm' ? ey - 0.02 : ey + 0.03, 0.045, temper === 'calm' ? 0.1 : Math.PI, temper === 'calm' ? Math.PI - 0.1 : TAU);
  else {
    pen.ball(white, ex, ey, 0.058, 0.062, 0, 0.012);
    if (temper === 'dizzy') pen.stroke(dark, 0.014, (c) => {
      for (let i = 0; i <= 14; i++) c.lineTo(...polar(0.042 * (1 - i / 16), i * 0.8, ex, ey));
    });
    else {
      pen.disc(dark, ex + 0.018, ey, 0.027, 0.032);
      pen.line(distinct(body, [look.ink, look.pale], 60), 0.028, [ex - 0.06, ey - 0.085], [ex + 0.055, ey - 0.05]);
    }
  }
  if (temper === 'dizzy') pen.disc(line, hx + 0.05, hy + 0.055, 0.026, 0.03);
  else pen.arc(line, 0.02, hx + 0.045, hy + 0.015, 0.05, 0.3, Math.PI - 0.5);
}

/** Upright from the front, with a flag in each hand */
function drawReferee(pen: Pen, red: string, flag: string, up: number) {
  const { look } = pen;
  const { ink, pale } = look;
  for (const s of [-1, 1]) {
    pen.limb(ink, [[s * 0.12, -0.12], [s * 0.15, 0]], [0.045, 0.04]);
    const [hx, hy] = s === up ? [s * 0.42, -0.78] : [s * 0.42, -0.24];
    pen.line(pale, 0.035, [hx, hy + 0.06], [hx + s * 0.03, hy - 0.34]);
    pen.poly(flag, [[hx + s * 0.03, hy - 0.34], [hx + s * 0.32, hy - 0.26], [hx + s * 0.02, hy - 0.14]], 0.02);
    pen.limb(ink, [[s * 0.22, -0.44], [s * 0.36, s === up ? -0.54 : -0.4], [hx, hy]], [0.045, 0.036, 0.034]);
  }
  const body = (c: Ctx) => c.ellipse(0, -0.36, 0.31, 0.29, 0, 0, TAU);
  pen.form(red, body);
  pen.clip(body, () => {
    pen.line(ink, 0.035, [0, -0.7], [0, 0]);
    for (const [x, y] of [[-0.16, -0.46], [0.16, -0.46], [-0.17, -0.24], [0.17, -0.24]]) pen.disc(ink, x, y, 0.065);
  });
  pen.ball(ink, 0, -0.72, 0.2, 0.18, 0, 0.03);
  for (const s of [-1, 1]) {
    pen.curve(ink, 0.03, [[s * 0.08, -0.86], [s * 0.14, -1], [s * 0.24, -1.02]]);
    pen.ball(pale, s * 0.08, -0.74, 0.05, 0.06, 0, 0);
    pen.disc(ink, s * 0.075, -0.73, 0.022, 0.03);
  }
  pen.box(flag, -0.03, -0.66, 0.12, 0.06, 0.02, 0.014);
}

const PAIR = 1.46;
const STOREY = 0.96;

/** Places on one log, the last one is the gap to the next log */
const LONG = 3;

// scheme-mode: semantic — bg tints a dark forest, foregrounds for the wing covers
export const beetleWrestlingLogs: PatternGenerator = {
  name: 'beetle-wrestling-logs',
  displayName: 'Beetle Wrestling Logs',
  description:
    'On the log the strongest beetle is chosen, and it is the one that waits: horns are hooked, a ladybird is the referee, two have fallen off and are friends now, and a snail sells drinks.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beetleSize = getParam(options, paramDefs, 'beetleSize');
    const beetleKinds = getParam(options, paramDefs, 'beetleKinds');
    const audience = getParam(options, paramDefs, 'audience');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.46, 108);
    const [slideX, slideY, first, hue, kindFirst] = rolls(forkRand(rand), 5);
    const pairAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    const forest = single ? by(0.16) : lerpColor(near(look, 160, 0.2), night ? bg : ink, 0.3);
    const trunk = single ? by(0.24) : lerpColor(forest, near(look, 170, 0.42), 0.3);
    const leaf = single ? by(0.3) : lerpColor(forest, near(look, 130, 0.5), 0.36);
    const bark = single ? by(0.44) : near(look, 26, 0.4);
    const core = single ? by(0.84) : lerpColor(near(look, 36, 0.8), pale, 0.15);
    const moss = single ? by(0.62) : near(look, 120, 0.54);
    const fern = single ? by(0.5) : near(look, 145, 0.46);
    const lacquers = single ? [by(0.9), by(0.62), by(0.78), by(0.4)] : look.brights.map((color, i) => toned(look, color, 0.56 + [0, 0.14, -0.06][i % 3]));

    pen.flat(forest, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * PAIR, (slideY - 0.5) * STOREY];
    for (let i = Math.floor((-halfX - offX) / 0.62) - 1; i * 0.62 + offX < halfX + 0.6; i++) {
      const [a, b, c] = rolls(treeAt(i), 3);
      const x = offX + (i + a * 0.6) * 0.62;
      const w = 0.07 + b * 0.09;
      pen.facet(trunk, [x - w, -halfY - 0.1], [x + w, -halfY - 0.1], [x + w * 1.2 + (c - 0.5) * 0.2, halfY + 0.1], [x - w * 1.2 + (c - 0.5) * 0.2, halfY + 0.1]);
    }
    for (let j = Math.floor((-halfY - offY) / 0.33) - 1; j * 0.33 + offY < halfY + 0.4; j++) for (let i = Math.floor((-halfX - offX) / 0.36) - 1; i * 0.36 + offX < halfX + 0.4; i++) {
      const [a, b, c] = rolls(treeAt(i, j), 3);
      if (c < 0.45) continue;
      const [x, y] = [offX + (i + a) * 0.36, offY + (j + b) * 0.33];
      pen.at(x, y, 0.13, (p) => p.form(leaf, (q) => {
        q.moveTo(-1, 0);
        q.quadraticCurveTo(0, -0.8, 1, 0);
        q.quadraticCurveTo(0, 0.8, -1, 0);
      }, 0), a * 6);
    }

    const rowFrom = Math.floor((-halfY - offY) / STOREY) - 1;
    for (let row = rowFrom; offY + row * STOREY - 1.1 < halfY; row++) {
      const shift = offX + wrap(row, 3) * 1.37;
      const logFrom = Math.floor((-halfX - shift) / (LONG * PAIR)) - 1;
      for (let log = logFrom; shift + log * LONG * PAIR < halfX + 0.5; log++) {
        const [tiltRoll, stub, rough] = rolls(treeAt(row, log, 5), 3);
        const [x0, y0] = [shift + log * LONG * PAIR, offY + row * STOREY];
        const length = LONG * PAIR - 0.24;
        pen.at(x0 + length / 2, y0, 1, (p) => {
          const [l, r] = [-length / 2, length / 2];
          // Everything on this log leans with it
          const nths = [0, 1, 2].map((k) => ({ k, x: l + (k + 0.5) * (length / LONG), serial: log * LONG + k + row * 2 + Math.floor(first * 6) }));
          // Ferns with guests behind the fighters
          for (const { k } of nths) {
            const [a, b, c, d, e] = rolls(pairAt(row, log * LONG + k, 4), 5);
            const fx = l + (k + (k ? 0 : 0.06)) * (length / LONG);
            for (const s of [-1, 1]) {
              const tip: Dot = [fx + s * (0.2 + a * 0.06), -0.36 - (s > 0 ? b : c) * 0.12];
              const at = (t: number): Dot => [mix(mix(fx, fx + s * 0.02, t), mix(fx + s * 0.02, tip[0], t), t), mix(mix(0, -0.32, t), mix(-0.32, tip[1], t), t)];
              p.curve(deep(look, fern, 0.4), 0.02, [at(0), at(0.35), at(0.7), at(1)]);
              for (let i = 2; i < 9; i++) for (const side of [-1, 1]) {
                const [x, y] = at(i / 9);
                const size = 0.13 * (1.1 - i / 11);
                const angle = -Math.PI / 2 + s * i * 0.09 + side * 1.1;
                p.at(x, y, size, (q) => q.disc(i % 2 ? fern : light(look, fern, 0.15), 0.55, 0, 0.6, 0.2), angle);
              }
              const roll = s > 0 ? d : e;
              if (roll < audience * 0.8) p.at(tip[0], tip[1] - 0.06, 0.13, (q) => {
                const color = pick(lacquers, roll / 0.8);
                const pole = distinct(forest, [pale, ink]);
                q.line(pole, 0.08, [0.4, 0.1], [0.62, -1.15]);
                q.poly(cycle(lacquers, k + row, hue + 0.4), [[0.62, -1.15], [1.42, -0.96], [0.56, -0.62]], 0.06);
                drawBug(q, color, distinct(color, [ink, pale], 90), withAlpha(pale, 0.75), roll < 0.4);
              }, 0, s < 0, 0.06);
            }
          }
          // The log
          const top = (x: number) => Math.sin(x * 2.3 + rough * 6) * 0.014;
          const wood = (c: Ctx) => {
            c.moveTo(l, 0.02);
            for (let i = 0; i <= 12; i++) c.lineTo(mix(l, r, i / 12), top(mix(l, r, i / 12)));
            c.lineTo(r, 0.32);
            for (let i = 12; i >= 0; i--) c.lineTo(mix(l, r, i / 12), 0.33 + top(mix(l, r, i / 12) + 2));
            c.quadraticCurveTo(l - 0.12, 0.16, l, 0.02);
          };
          p.form(bark, wood, 0.018);
          p.clip(wood, () => {
            p.flat(deep(look, bark, 0.28), l - 0.2, 0.24, length + 0.4, 0.2);
            for (let i = 0; i < 17; i++) {
              const x = l + ((i * 0.618) % 1) * length;
              const y = 0.1 + ((i * 0.37) % 1) * 0.2;
              p.curve(deep(look, bark, 0.45), 0.014, [[x, y], [x + 0.12, y - 0.012], [x + 0.24, y + 0.01]]);
            }
            p.at(l + length * (0.2 + stub * 0.5), 0.2, 0.075, (q) => {
              for (const s of [1, 0.55]) q.stroke(deep(look, bark, 0.5), 0.2, (c) => c.ellipse(0, 0, s * 1.3, s * 0.8, 0, 0, TAU));
            });
          });
          p.ball(core, r, 0.165, 0.095, 0.17, 0, 0.018);
          for (const s of [0.72, 0.44, 0.17]) p.stroke(deep(look, core, 0.4), 0.012, (c) => c.ellipse(r, 0.165, 0.095 * s, 0.17 * s, 0, 0, TAU));
          // Moss that hangs over the edge
          p.form(moss, (c) => {
            c.moveTo(l - 0.03, 0.06);
            const n = 26;
            for (let i = 0; i <= n; i++) c.lineTo(mix(l, r - 0.02, i / n), top(mix(l, r, i / n)) - 0.028 - (i % 2) * 0.012);
            for (let i = n; i > 0; i--) {
              const [xa, xb] = [mix(l, r - 0.02, i / n), mix(l, r - 0.02, (i - 1) / n)];
              const depth = 0.05 + ((i * 0.618 + rough) % 1) * 0.075;
              c.bezierCurveTo(xa, depth, xb, depth, xb, 0.035);
            }
            c.closePath();
          }, 0.014);

          for (const { k, x, serial } of nths) {
            const own = rolls(pairAt(row, log * LONG + k), 12);
            const story = wrap(serial, 6);
            const kinds = Math.max(2, Math.round(HORNS.length * beetleKinds));
            const shellOf = (n: number): Shell => {
              const nth = wrap(serial * 2 + n + Math.floor(kindFirst * kinds), kinds);
              const body = distinct(forest, [cycle(lacquers, serial + n * 2 + row, hue), ...lacquers, pale], 85);
              const wing = distinct(forest, [own[n] < 0.4 ? body : pick(lacquers, own[n + 2]), ...lacquers, pale], 85);
              return { horn: HORNS[nth], body, wing, mark: distinct(wing, [pick(lacquers, own[n + 4]), pale, ink], 95), print: Math.floor(own[n + 6] * 7) };
            };
            const s = 0.54 * beetleSize;
            const [a, b] = [shellOf(0), shellOf(1)];
            const put = (shell: Shell, dx: number, dy: number, size: number, mirror: boolean, turn: number, legs: keyof typeof legSets, temper: Temper) => p.at(x + dx, dy - 0.035, size, (q) => drawBeetle(q, shell, legs, temper), turn, mirror, 0.024);
            const sweat = (dx: number, dy: number) => {
              for (const [i, j] of [[0, 0], [0.05, 0.05], [-0.03, 0.08]]) p.ball(lerpColor(pale, near(look, 200, 0.7), 0.4), x + dx + i, dy + j, 0.014, 0.022, 0.5, 0.006);
            };
            const reach = 0.74 * s;
            if (story === 0 || story === 3) {
              // Horns hooked, nobody gives way
              put(b, reach, 0, s, true, 0, 'push', 'fight');
              put(a, -reach, 0, s, false, 0, 'push', 'fight');
              for (const t of [-0.6, 0, 0.6]) p.line(pale, 0.016, [x + Math.sin(t) * 0.1, -0.46 * s - 0.2 - Math.cos(t) * 0.06], [x + Math.sin(t) * 0.17, -0.46 * s - 0.2 - Math.cos(t) * 0.13]);
            } else if (story === 1) {
              // Up you go
              put(b, reach * 0.86, -0.36 * s - 0.05, s * 0.95, true, 0.62, 'air', 'dizzy');
              put(a, -reach * 0.8, 0.0, s * 1.05, false, -0.12, 'push', 'fight');
            } else if (story === 2) {
              // The strongest one waits
              put({ ...b, horn: b.horn === 'neck' ? 'fork' : b.horn }, reach * 0.72, 0, s * 1.3, true, 0, 'stand', 'calm');
              put({ ...a, horn: 'shovel' }, -reach * 1.08, 0, s * 0.72, false, -0.06, 'push', 'fight');
              sweat(-reach * 0.92, -0.42 * s);
            } else if (story === 4) {
              // Fallen on their backs, and friends since
              p.at(x - 0.27, -0.27 * 1, s * 0.82, (q) => drawBeetle(q, { ...a, horn: 'curl' }, 'air', 'happy'), Math.PI + 0.15, true, 0.026);
              p.at(x + 0.27, -0.27 * 1, s * 0.82, (q) => drawBeetle(q, { ...b, horn: 'fork' }, 'air', 'happy'), Math.PI - 0.15, false, 0.026);
              p.form(near(look, 350, 0.56), heartAt(x, -0.52, 0.075), 0.014, pale);
            } else {
              // One rears up, the other has to laugh
              put(b, reach * 0.95, 0, s, true, 0, 'stand', 'happy');
              put(a, -reach * 0.95, -0.12, s * 1.02, false, -0.5, 'air', 'fight');
            }
          }
          for (const { k, x, serial } of nths) {
            const story = wrap(serial, 6);
            const side = x + PAIR / 2 - 0.02;
            if (k === LONG - 1) continue;
            if (story === 0 || story === 3) p.at(side - 0.02, -0.03, 0.27, (q) => drawReferee(q, near(look, 6, 0.5), core, story ? 1 : -1), 0, false, 0.035);
            else if (story === 1 || story === 4) p.at(side, -0.03, 0.25, (q) => {
              // Drinks, sold slowly
              const shell = cycle(lacquers, serial, hue);
              drawSnail(q, light(look, core, 0.2), shell, distinct(shell, [pale, ink], 80));
              q.line(pale, 0.06, [-0.14, -0.9], [-0.14, -1.32]);
              q.form(cycle(lacquers, serial + 1, hue), (c) => {
                c.arc(-0.14, -1.26, 0.5, Math.PI, TAU);
                c.closePath();
              });
              for (const i of [-1, 1]) q.facet(pale, [-0.14, -1.74], [-0.14 + i * 0.12, -1.26], [-0.14 + i * 0.32, -1.26]);
              for (const [i, h] of [[-0.36, 0.2], [-0.06, 0.26], [0.2, 0.2]]) q.box(lerpColor(pale, near(look, 45, 0.7), 0.5), i - 0.07, -0.88 - h, 0.15, h, [0.02, 0.02, 0.05, 0.05], 0.03);
            }, 0, false, 0.05);
          }
        }, (tiltRoll - 0.5) * 0.07);
      }
    }
    ctx.restore();
  },
};
