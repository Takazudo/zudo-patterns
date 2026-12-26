import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wheelSize', label: 'Wheel Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'effort', label: 'Effort', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'station', label: 'Station (bare to busy)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** The numbers from `first` to `last` in an order of their own */
function shuffledOrder(rand: Rand, count: number): number[] {
  const keys = rolls(rand, count);
  return keys.map((_, i) => i).sort((a, b) => keys[a] - keys[b]);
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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.6, 0.34, 0.78]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a5840', '#e3ab82', '#74483a', '#b0764f'] : tones([0.98, 0.76, 0.64, 0.88, 0.7, 0.82]),
    hairs: warm ? ['#33252a', '#6b4027', '#26211f', '#b0622f', '#d9a24e', '#4a3029'] : tones(night ? [0.3, 0.44, 0.22, 0.36, 0.5, 0.26] : [0.08, 0.3, 0.02, 0.36, 0.42, 0.16]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 4);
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  /** A cord with a dark rim */
  cord(color: string, width: number, trace: (ctx: Ctx) => void, rim = this.rim) {
    this.stroke(deep(this.look, color, 0.72), Math.max(width, 0.7 / this.pixel) + Math.max(rim, 1.2 / this.pixel), trace);
    this.stroke(color, width, trace);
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

const soft = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.2, alpha = 0.24) => pen.disc(withAlpha(pen.look.ink, alpha), x, y, rx, ry);

// ── Hamsters, one unit tall, feet on y = 0, facing right ─────────

interface Coat {
  base: string;
  mark: string;
  belly: string;
  kind: 'plain' | 'back' | 'half' | 'spots' | 'mask' | 'stripes';
}

interface HamsterPose {
  lean?: number;
  /** Far foot, near foot */
  feet: readonly [Dot, Dot];
  hands: readonly [Dot, Dot];
  face?: 'run' | 'calm' | 'sleep' | 'sing' | 'strain' | 'chew';
  /** Between the body and the near arm */
  held?: (pen: Pen, tones: Tones) => void;
  /** On the head or the body, over everything */
  worn?: (pen: Pen, tones: Tones) => void;
  /** Sits on the ground */
  sits?: boolean;
  /** Bands for sport */
  sport?: boolean;
}

interface Tones {
  main: string;
  second: string;
  third: string;
  paper: string;
  metal: string;
  gold: string;
}

function drawHamster(pen: Pen, coat: Coat, tones: Tones, pose: HamsterPose) {
  const { look } = pen;
  const { base, mark, belly, kind } = coat;
  const pink = lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6);
  const { feet, hands, lean = 0, face = 'run', sport = true, sits = false } = pose;
  const shoe = tones.second;
  const turned = ([x, y]: Dot): Dot => {
    const [dx, dy] = [x, y + 0.25];
    return [dx * Math.cos(lean) - dy * Math.sin(lean), -0.25 + dx * Math.sin(lean) + dy * Math.cos(lean)];
  };
  const foot = (hip: Dot, to: Dot, tone: string) => {
    pen.limb(tone, [hip, [(hip[0] + to[0]) / 2 + 0.04, (hip[1] + to[1]) / 2 - 0.02], to], [0.1, 0.08, 0.055]);
    const tilt = clamp(-to[0] * 1.1 - 0.05 + (to[1] < -0.12 ? 0.9 : 0), -0.6, 1.1);
    pen.at(to[0], to[1], 1, (p) => {
      p.form(shoe, (c) => {
        c.moveTo(-0.08, -0.05);
        c.quadraticCurveTo(0.02, -0.09, 0.08, -0.03);
        c.quadraticCurveTo(0.18, -0.02, 0.17, 0.045);
        c.lineTo(-0.09, 0.045);
        c.closePath();
      });
      p.line(tones.paper, 0.022, [-0.07, 0.03], [0.15, 0.03]);
    }, tilt);
  };
  foot(turned([-0.04, -0.16]), feet[0], deep(look, base, 0.2));
  const [far, close] = hands;
  const farArm = turned([0.2, -0.5]);
  pen.limb(deep(look, base, 0.2), [farArm, elbow(farArm, far, 0.17, 0.16, -1), far], [0.075, 0.06, 0.05]);
  pen.ball(pink, far[0], far[1], 0.055);
  pen.at(0, -0.25, 1, (p) => {
    p.ctx.translate(0, 0.25);
    p.ball(base, -0.37, -0.2, 0.05, 0.04);
    for (const [x, y] of [[0.16, -0.95], [-0.13, -0.95]]) {
      p.ball(kind === 'half' || kind === 'back' ? mark : base, x, y, 0.105, 0.11);
      p.disc(pink, x + 0.012, y + 0.012, 0.062, 0.068);
    }
    const body = (c: Ctx) => traceSmooth(c, [[0.02, -0.98], [0.26, -0.9], [0.41, -0.68], [0.38, -0.45], [0.36, -0.2], [0.14, -0.05], [-0.16, -0.06], [-0.37, -0.24], [-0.38, -0.54], [-0.26, -0.85]]);
    p.form(base, body);
    p.clip(body, () => {
      if (kind === 'back') p.disc(mark, -0.32, -0.62, 0.3, 0.56, 0.22);
      if (kind === 'half') p.disc(mark, 0.02, -1.02, 0.6, 0.62);
      if (kind === 'spots') for (const [x, y, r] of [[-0.24, -0.3, 0.12], [-0.12, -0.66, 0.1], [-0.33, -0.56, 0.08], [0.02, -0.9, 0.09], [0.0, -0.44, 0.06]]) p.disc(mark, x, y, r, r * 0.85, x);
      if (kind === 'stripes') for (const y of [-0.8, -0.62, -0.44, -0.26]) p.limb(mark, [[-0.42, y - 0.02], [-0.24, y + 0.03], [-0.06, y - 0.01]], [0.045, 0.035, 0.004], 0);
      if (kind === 'mask') p.disc(mark, 0.24, -0.78, 0.17, 0.15, 0.3);
      p.disc(belly, 0.24, -0.26, 0.19, 0.27, 0.1);
      p.disc(belly, 0.28, -0.6, 0.18, 0.135, 0.12);
      p.disc(withAlpha(look.ink, 0.13), -0.3, -0.02, 0.5, 0.16, 0.24);
    });
    // Face
    const [ex, ey] = [0.2, -0.76];
    const ground = kind === 'mask' || kind === 'half' ? mark : base;
    const line = distinct(ground, [look.ink, look.pale], 90);
    if (face === 'sleep' || face === 'sing' || face === 'strain') p.arc(line, 0.028, ex, ey + (face === 'sleep' ? -0.02 : 0.02), 0.05, face === 'sleep' ? 0.2 : Math.PI + 0.2, face === 'sleep' ? 2.9 : TAU - 0.2);
    else {
      p.disc(line, ex, ey, 0.048, 0.056);
      p.disc(line === look.ink ? look.pale : look.ink, ex + 0.014, ey - 0.02, 0.016);
    }
    p.disc(withAlpha(near(look, 5, 0.6), look.single ? 0.3 : 0.55), 0.2, -0.6, 0.065, 0.045);
    p.ball(pink, 0.41, -0.685, 0.032, 0.026, 0, 0.012);
    if (face === 'sing' || face === 'strain') p.disc(deep(look, look.ink, 0), 0.355, -0.56, 0.04, 0.05);
    else if (face === 'chew') p.ball(belly, 0.27, -0.58, 0.12, 0.1, 0, 0.014);
    else p.curve(line === look.pale ? look.ink : line, 0.018, [[0.29, -0.58], [0.345, -0.55], [0.39, -0.59]]);
    if (face !== 'sing' && face !== 'strain') p.flat(look.pale, 0.345, -0.575, 0.03, 0.045, 0.008);
    for (const k of [-1, 1]) p.line(withAlpha(look.ink, 0.5), 0.01, [0.32, -0.62], [0.5, -0.62 + k * 0.045]);
    if (sport) p.stroke(tones.main, 0.085, (c) => {
      c.moveTo(-0.27, -0.83);
      c.quadraticCurveTo(0.0, -0.88, 0.32, -0.87);
    });
  }, lean);
  if (!sits) foot(turned([0.06, -0.14]), feet[1], base);
  pose.held?.(pen, tones);
  const nearArm = turned([0.04, -0.48]);
  pen.limb(base, [nearArm, elbow(nearArm, close, 0.18, 0.17, 1), close], [0.085, 0.066, 0.052]);
  if (sport) pen.limb(tones.main, [between(nearArm, close, 0.8), between(nearArm, close, 0.9)], [0.064, 0.064], 0.014);
  pen.ball(pink, close[0], close[1], 0.057);
  if (sits) foot(turned([0.06, -0.12]), feet[1], base);
  pose.worn?.(pen, tones);
}

const RUN: HamsterPose = { lean: 0.2, feet: [[-0.42, -0.2], [0.36, -0.03]], hands: [[0.46, -0.52], [-0.22, -0.36]] };
const STRIDE: HamsterPose = { lean: 0.12, feet: [[0.3, -0.14], [-0.26, -0.03]], hands: [[-0.1, -0.34], [0.42, -0.5]] };

const POSES: Record<string, HamsterPose> = {
  run: RUN,
  stride: STRIDE,
  sprint: { ...RUN, lean: 0.38, face: 'strain', hands: [[0.52, -0.42], [-0.28, -0.42]] },
  sings: {
    ...STRIDE,
    face: 'sing',
    worn: (pen, { second, metal }) => {
      pen.stroke(metal, 0.04, (c) => {
        c.moveTo(-0.08, -0.72);
        c.quadraticCurveTo(-0.04, -1.16, 0.2, -1.05);
      });
      pen.ball(second, -0.04, -0.72, 0.09, 0.115);
    },
  },
  reads: {
    lean: 0, feet: [[-0.36, -0.14], [0.3, -0.03]], hands: [[0.52, -0.5], [0.4, -0.4]], face: 'calm', sport: false,
    held: (pen, { main, paper }) => {
      pen.poly(main, [[0.4, -0.66], [0.62, -0.74], [0.72, -0.42], [0.48, -0.34]]);
      pen.poly(paper, [[0.41, -0.63], [0.45, -0.66], [0.53, -0.38], [0.49, -0.36]]);
      pen.line(paper, 0.022, [0.54, -0.6], [0.62, -0.63]);
    },
    worn: (pen, { second }) => {
      for (const x of [0.17, 0.33]) pen.stroke(second, 0.026, (c) => c.ellipse(x, -0.76, 0.085, 0.085, 0, 0, TAU));
    },
  },
  boss: {
    ...STRIDE, face: 'strain', sport: false,
    held: (pen, { paper, main }) => {
      const { look } = pen;
      pen.poly(paper, [[0.24, -0.47], [0.4, -0.5], [0.37, -0.36]]);
      pen.poly(main, [[0.35, -0.44], [0.39, -0.44], [0.44, -0.18], [0.37, -0.1], [0.31, -0.2]]);
      pen.box(deep(look, main, 0.4), -0.36, -0.36, 0.05, 0.02);
    },
    worn: (pen, { metal, gold }) => {
      const { look } = pen;
      // Bowler and a moustache
      const felt = lerpColor(look.ink, look.pale, look.night ? 0.34 : 0.14);
      pen.at(0.1, -0.95, 1, (p) => {
        p.form(felt, (c) => {
          c.moveTo(-0.23, 0.02);
          c.bezierCurveTo(-0.24, -0.34, 0.24, -0.34, 0.23, 0.02);
          c.closePath();
        });
        p.box(felt, -0.32, 0, 0.64, 0.06, 0.03);
        p.flat(gold, -0.22, -0.055, 0.44, 0.055);
      }, 0.18);
      for (const s of [-1, 1]) pen.limb(lerpColor(look.ink, metal, 0.2), [[0.42, -0.62], [0.42 + s * 0.08, -0.59], [0.42 + s * 0.15, -0.64]], [0.035, 0.035, 0.01], 0.01);
    },
  },
  picnic: {
    lean: -0.12, feet: [[0.4, -0.06], [0.42, -0.02]], hands: [[0.5, -0.5], [0.42, -0.4]], face: 'chew', sport: false, sits: true,
    held: (pen, { main, paper, second, gold }) => {
      pen.poly(paper, [[0.4, 0.03], [1.12, -0.1], [1.2, 0.0], [0.46, 0.12]]);
      for (const t of [0.2, 0.5, 0.8]) pen.line(main, 0.035, [mix(0.41, 1.1, t), mix(0.03, -0.1, t)], [mix(0.47, 1.18, t), mix(0.11, 0, t)]);
      pen.box(gold, 0.74, -0.24, 0.26, 0.2, 0.04);
      pen.arc(gold, 0.03, 0.87, -0.24, 0.11, Math.PI, TAU);
      pen.form(second, (c) => c.arc(0.5, -0.5, 0.13, 0.1, Math.PI + 0.1));
      for (const x of [0.44, 0.52]) pen.disc(pen.look.ink, x, -0.45, 0.014);
    },
  },
  sleeps: {
    lean: -1.35, feet: [[0.44, -0.3], [0.5, -0.16]], hands: [[0.1, -0.5], [-0.02, -0.42]], face: 'sleep', sport: false, sits: true,
    worn: (pen, { paper }) => {
      for (const [x, y, r] of [[-0.62, -0.62, 0.05], [-0.7, -0.78, 0.07], [-0.66, -0.98, 0.1]]) pen.stroke(paper, 0.03, (c) => c.arc(x, y, r, 0, TAU));
    },
  },
  lifts: {
    ...RUN, lean: 0.06, hands: [[0.32, -1.18], [-0.12, -1.2]], face: 'strain',
    held: (pen, { metal, second }) => {
      pen.box(metal, -0.52, -1.24, 1.24, 0.05, 0.02);
      for (const x of [-0.52, -0.42, 0.62, 0.72]) pen.box(second, x - 0.035, -1.4, 0.07, 0.37, 0.03);
    },
  },
  drinks: {
    ...STRIDE, face: 'chew', hands: [[-0.1, -0.34], [0.46, -0.66]],
    held: (pen, { second, paper }) => pen.at(0.48, -0.66, 1, (p) => {
      p.box(second, -0.055, -0.02, 0.11, 0.24, 0.03);
      p.box(paper, -0.035, -0.08, 0.07, 0.06, 0.015);
    }, -0.7),
  },
  skips: {
    lean: 0, feet: [[0.14, -0.18], [-0.12, -0.12]], hands: [[0.5, -0.4], [-0.4, -0.4]], face: 'run',
    held: (pen, { gold }) => pen.stroke(gold, 0.03, (c) => {
      c.moveTo(0.5, -0.4);
      c.bezierCurveTo(0.9, -1.4, -0.8, -1.4, -0.4, -0.4);
    }),
  },
  knits: {
    ...STRIDE, face: 'calm', hands: [[0.48, -0.42], [0.36, -0.36]], sport: false,
    held: (pen, { main, metal, second }) => {
      pen.box(main, 0.36, -0.38, 0.2, 0.34, 0.03);
      for (const y of [-0.28, -0.2, -0.12]) pen.line(second, 0.025, [0.38, y], [0.54, y]);
      pen.line(metal, 0.025, [0.3, -0.5], [0.6, -0.34]);
      pen.line(metal, 0.025, [0.62, -0.5], [0.34, -0.34]);
    },
  },
  waves: { ...STRIDE, face: 'run', hands: [[0.5, -0.9], [-0.2, -0.32]] },
  phones: {
    ...STRIDE, face: 'sing', hands: [[-0.1, -0.34], [0.1, -0.66]], sport: false,
    worn: (pen, { second, metal }) => {
      pen.limb(second, [[-0.02, -0.84], [0.05, -0.66], [0.2, -0.54]], [0.055, 0.03, 0.055]);
      pen.curve(metal, 0.024, [[-0.02, -0.8], [-0.4, -0.7], [-0.32, -0.3], [-0.56, -0.1]]);
    },
  },
};
const PLACED = ['run', 'reads', 'sprint', 'picnic', 'sings', 'boss', 'lifts', 'backward', 'stride', 'knits', 'waves', 'sleeps', 'drinks', 'skips', 'phones', 'loop'] as const;

// ── What the power is for. The pen stands on the shelf; about 0.5 high. ─────────

type Device = (pen: Pen, tones: Tones, on: boolean, power: number) => void;

const glow = (pen: Pen, x: number, y: number, r: number, power: number) => {
  const shine = near(pen.look, 48, 0.86);
  for (const [k, a] of [[1, 0.12], [0.72, 0.16], [0.48, 0.2]]) pen.disc(withAlpha(shine, a * (0.4 + power * 0.8)), x, y, r * k);
};

const DEVICES: readonly Device[] = [
  (pen, { metal, main, second, gold }, on, power) => {
    // Disco lamp
    const { look } = pen;
    if (on) {
      glow(pen, 0, -0.3, 0.42, power);
      for (const [i, a] of [-2.7, -2.1, -0.95, -0.35].entries()) pen.facet(withAlpha([main, gold, second, main][i], 0.55), [0, -0.3], polar(0.46 + power * 0.12, a - 0.1, 0, -0.3), polar(0.46 + power * 0.12, a + 0.1, 0, -0.3));
    }
    pen.box(metal, -0.12, -0.05, 0.24, 0.05, 0.015);
    pen.box(metal, -0.02, -0.12, 0.04, 0.08);
    const ball = (c: Ctx) => c.arc(0, -0.3, 0.19, 0, TAU);
    pen.form(on ? lerpColor(metal, look.pale, 0.4) : deep(look, metal, 0.5), ball);
    pen.clip(ball, () => {
      const tiles = on ? [main, look.pale, second, gold, look.pale] : [deep(look, metal, 0.4), deep(look, metal, 0.6)];
      for (let j = 0; j < 5; j++) for (let i = 0; i < 6; i++) {
        const y = -0.47 + j * 0.076;
        const w = Math.sqrt(Math.max(0.04, 1 - ((j - 2) / 2.9) ** 2)) * 0.19;
        pen.flat(tiles[(i * 2 + j * 3) % tiles.length], -w + (i / 6) * w * 2 + 0.006, y, (w * 2) / 6 - 0.012, 0.062, 0.008);
      }
    });
  },
  (pen, { metal, main, second, gold }, on) => {
    // Toaster
    const { look } = pen;
    const bread = lerpColor(gold, look.pale, 0.3);
    for (const [x, y, t] of on ? [[-0.09, -0.46, -0.15], [0.1, -0.56, 0.25]] : [[-0.08, -0.32, 0], [0.08, -0.32, 0]]) pen.at(x, y, 1, (p) => {
      p.form(deep(look, gold, 0.35), (c) => {
        c.moveTo(-0.075, 0.08);
        c.lineTo(-0.075, -0.03);
        c.arc(-0.04, -0.055, 0.045, Math.PI * 0.9, Math.PI * 1.6);
        c.arc(0.04, -0.055, 0.045, Math.PI * 1.4, Math.PI * 0.1);
        c.lineTo(0.075, 0.08);
        c.closePath();
      });
      p.flat(bread, -0.055, -0.06, 0.11, 0.125, 0.03);
    }, t);
    pen.box(main, -0.21, -0.31, 0.42, 0.29, [0.1, 0.1, 0.03, 0.03]);
    pen.flat(light(look, main, 0.4), -0.16, -0.26, 0.05, 0.15, 0.025);
    pen.box(look.ink, -0.13, -0.315, 0.26, 0.03, 0.015, 0);
    pen.ball(on ? near(look, 48, 0.85) : metal, 0.12, -0.13, 0.03);
    pen.box(second, 0.2, -0.22, 0.05, 0.03, 0.01);
    for (const x of [-0.14, 0.14]) pen.box(metal, x - 0.03, -0.03, 0.06, 0.03);
  },
  (pen, { metal, gold }, on, power) => {
    // The moon
    const { look } = pen;
    if (on) glow(pen, 0, -0.35, 0.5, power);
    pen.box(metal, -0.13, -0.05, 0.26, 0.05, 0.015);
    pen.cord(metal, 0.035, (c) => {
      c.moveTo(0, -0.05);
      c.lineTo(0, -0.14);
    });
    const face = on ? light(look, near(look, 48, 0.86), 0.35) : lerpColor(look.ink, metal, 0.6);
    pen.ball(face, 0, -0.35, 0.22);
    for (const [x, y, r] of [[-0.11, -0.44, 0.045], [0.1, -0.26, 0.055], [0.12, -0.43, 0.03], [-0.12, -0.24, 0.03]]) pen.ball(lerpColor(face, on ? gold : look.ink, 0.35), x, y, r, r * 0.85, 0, 0.008);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.014, s * 0.06, -0.355, 0.024, on ? Math.PI + 0.2 : 0.2, on ? TAU - 0.2 : 2.9);
    pen.arc(look.ink, 0.014, 0, -0.32, 0.045, 0.3, 2.8);
  },
  (pen, { metal, main, second }, on) => {
    // Fan
    const { look } = pen;
    pen.box(main, -0.13, -0.06, 0.26, 0.06, 0.03);
    pen.box(metal, -0.018, -0.16, 0.036, 0.12);
    pen.ball(light(look, main, 0.7), 0, -0.34, 0.2);
    if (on) for (let i = 0; i < 3; i++) pen.arc(withAlpha(second, 0.5), 0.05, 0, -0.34, 0.06 + i * 0.045, i * 2, i * 2 + 4.4);
    else for (let i = 0; i < 4; i++) pen.disc(second, ...polar(0.09, i * 1.571 + 0.4, 0, -0.34), 0.08, 0.045, i * 1.571 + 0.4);
    pen.ball(metal, 0, -0.34, 0.035);
    pen.stroke(metal, 0.018, (c) => c.arc(0, -0.34, 0.2, 0, TAU));
    if (on) for (const y of [-0.45, -0.34, -0.23]) pen.curve(withAlpha(look.pale, 0.9), 0.02, [[0.25, y], [0.33, y - 0.025], [0.4, y + 0.015], [0.48, y - 0.01]]);
  },
  (pen, { metal, main, second, paper }, on, power) => {
    // Houses with light in the windows
    const { look } = pen;
    const lit = on ? near(look, 48, 0.86) : lerpColor(look.ink, look.pale, 0.12);
    if (on) glow(pen, 0, -0.18, 0.42, power * 0.8);
    for (const [x, w, h, c] of [[-0.17, 0.2, 0.26, main], [0.03, 0.18, 0.38, paper], [0.21, 0.18, 0.22, second]] as const) {
      pen.box(c, x - w / 2, -h, w, h);
      pen.poly(deep(look, c === paper ? metal : c, 0.4), [[x - w / 2 - 0.025, -h], [x, -h - 0.11], [x + w / 2 + 0.025, -h]]);
      for (let y = -h + 0.05; y < -0.06; y += 0.1) for (const s of [-1, 1]) pen.box(lit, x + s * 0.043 - 0.025, y, 0.05, 0.055, 0.006, 0.008);
    }
  },
  (pen, { metal, main, gold }, on, power) => {
    // Gramophone
    const { look } = pen;
    pen.box(deep(look, gold, 0.4), -0.2, -0.14, 0.34, 0.14, 0.02);
    pen.ball(look.ink, -0.03, -0.155, 0.16, 0.035);
    pen.disc(main, -0.03, -0.155, 0.045, 0.012);
    pen.limb(metal, [[-0.15, -0.16], [-0.17, -0.3], [-0.03, -0.32]], [0.016, 0.02, 0.026]);
    pen.form(gold, (c) => {
      c.moveTo(-0.06, -0.33);
      c.quadraticCurveTo(0.1, -0.36, 0.16, -0.54);
      c.quadraticCurveTo(0.34, -0.42, 0.27, -0.18);
      c.quadraticCurveTo(0.12, -0.28, -0.06, -0.29);
      c.closePath();
    });
    pen.ball(deep(look, gold, 0.55), 0.215, -0.355, 0.075, 0.185, -0.24, 0.014);
    if (on) for (const [x, y] of [[0.36, -0.52], [0.46, -0.36 - power * 0.1]]) {
      pen.disc(look.pale, x, y, 0.03, 0.023, -0.3);
      pen.line(look.pale, 0.016, [x + 0.026, y], [x + 0.026, y - 0.1], [x + 0.075, y - 0.075]);
    }
  },
  (pen, { metal, main, second, paper }, on) => {
    // Kettle
    const { look } = pen;
    pen.box(metal, -0.19, -0.04, 0.38, 0.04, 0.015);
    pen.limb(main, [[0.12, -0.18], [0.24, -0.24], [0.29, -0.33]], [0.05, 0.036, 0.026]);
    pen.stroke(deep(look, second, 0.3), 0.045, (c) => c.arc(-0.02, -0.29, 0.15, Math.PI * 1.03, Math.PI * 1.97));
    pen.form(main, (c) => {
      c.moveTo(-0.19, -0.05);
      c.bezierCurveTo(-0.25, -0.26, -0.12, -0.33, -0.02, -0.33);
      c.bezierCurveTo(0.08, -0.33, 0.21, -0.26, 0.15, -0.05);
      c.closePath();
    });
    for (const [x, y] of [[-0.09, -0.16], [0.05, -0.2], [0.0, -0.1]]) pen.disc(paper, x, y, 0.024);
    pen.ball(second, -0.02, -0.34, 0.03);
    if (on) for (const [k, y] of [[0, 0], [0.09, 0.05]]) pen.curve(withAlpha(look.pale, 0.9), 0.028, [[0.32 + k, -0.38 + y], [0.3 + k, -0.46 + y], [0.37 + k, -0.53 + y], [0.34 + k, -0.62 + y]]);
  },
  (pen, { metal, main, second, gold }, on, power) => {
    // A garland of bulbs
    const { look } = pen;
    for (const x of [-0.32, 0.32]) pen.box(metal, x - 0.018, -0.44, 0.036, 0.44, 0.01);
    pen.stroke(look.ink, 0.016, (c) => {
      c.moveTo(-0.32, -0.42);
      c.quadraticCurveTo(0, -0.16, 0.32, -0.42);
    });
    for (let i = 0; i < 6; i++) {
      const t = (i + 0.5) / 6;
      const [x, y] = [mix(-0.32, 0.32, t), -0.42 + 0.52 * t * (1 - t) + 0.05];
      const tone = [main, gold, second][i % 3];
      if (on) glow(pen, x, y, 0.13, power);
      pen.ball(on ? light(look, tone, 0.3) : lerpColor(look.ink, look.pale, 0.35), x, y + 0.02, 0.042, 0.052, 0, 0.012);
    }
  },
  (pen, { metal, main, second, paper }, on) => {
    // Tank with a fish
    const { look } = pen;
    const water = light(look, near(look, 200, 0.6), on ? 0.35 : 0.05);
    pen.box(metal, -0.25, -0.05, 0.5, 0.05, 0.015);
    pen.box(on ? water : deep(look, water, 0.4), -0.23, -0.4, 0.46, 0.35, 0.03);
    pen.box(metal, -0.25, -0.44, 0.5, 0.05, 0.015);
    pen.at(0.02, -0.22, 1, (p) => {
      p.poly(main, [[-0.08, 0], [-0.17, -0.07], [-0.17, 0.07]]);
      p.ball(main, 0.01, 0, 0.11, 0.075);
      p.flat(paper, -0.01, -0.07, 0.03, 0.14);
      p.disc(look.ink, 0.07, -0.015, 0.014);
    });
    for (const x of [-0.17, 0.17]) pen.curve(second, 0.022, [[x, -0.05], [x + 0.02, -0.12], [x - 0.015, -0.19], [x + 0.01, -0.26]]);
    if (on) for (const [x, y] of [[0.14, -0.3], [0.16, -0.36], [-0.12, -0.33]]) pen.arc(look.pale, 0.009, x, y, 0.014, 0, TAU);
  },
  (pen, { metal, main, second, gold }, on) => {
    // Small railway
    const { look } = pen;
    pen.box(metal, -0.36, -0.03, 0.72, 0.03, 0.01);
    pen.box(main, -0.04, -0.2, 0.26, 0.12, 0.03);
    pen.box(main, -0.18, -0.31, 0.16, 0.23, 0.02);
    pen.box(near(look, 48, on ? 0.86 : 0.4), -0.15, -0.27, 0.1, 0.08, 0.01, 0.01);
    pen.poly(second, [[0.1, -0.2], [0.08, -0.31], [0.18, -0.31], [0.16, -0.2]]);
    for (const [x, r] of [[-0.12, 0.055], [0.04, 0.045], [0.16, 0.045]]) pen.ball(gold, x, -0.07, r);
    if (on) for (const [x, y, r] of [[0.1, -0.39, 0.04], [0.02, -0.46, 0.055], [-0.1, -0.5, 0.07]]) pen.ball(look.pale, x, y, r, r * 0.85, 0, 0.01);
  },
];

// ── Wheels ─────────

interface WheelLook {
  /** Rim, rungs, back plate, second colour of the plate */
  rim: string;
  rung: string;
  plate: string;
  paint: string;
  /** Six designs */
  design: number;
  /** How far the wheel is turned away from us, -1 to 1 */
  turn: number;
  /** Angle of the spin */
  spin: number;
}

/** A wheel with radius one about its own axle. `inside` is drawn between the back and the front ring. */
function drawWheel(pen: Pen, wheel: WheelLook, speed: number, inside: (pen: Pen) => void) {
  const { ctx, look } = pen;
  const { rim, rung, plate, paint, design, turn, spin } = wheel;
  const squash = 1 - Math.abs(turn) * 0.26;
  const depth = turn >= 0 ? 0.2 + turn * 0.42 : -0.2 + turn * 0.42;
  const ring = (c: Ctx, x: number, r: number) => c.ellipse(x, 0, r * squash, r, 0, 0, TAU);
  const at = (x: number, r: number, a: number): Dot => [x + Math.cos(a) * r * squash, Math.sin(a) * r];
  // Back plate
  pen.form(plate, (c) => ring(c, depth, 0.96), 0.05);
  pen.clip((c) => ring(c, depth, 0.94), () => {
    if (design === 0) for (let i = 0; i < 12; i += 2) pen.form(paint, (c) => {
      c.moveTo(depth, 0);
      for (let k = 0; k <= 4; k++) c.lineTo(...at(depth, 1, spin + ((i + k / 4) / 12) * TAU));
      c.closePath();
    }, 0);
    if (design === 1) for (const r of [0.8, 0.52, 0.24]) {
      pen.form(paint, (c) => ring(c, depth, r), 0);
      pen.form(plate, (c) => ring(c, depth, r - 0.14), 0);
    }
    if (design === 2) for (let i = 0; i < 6; i++) pen.stroke(paint, 0.12, (c) => {
      for (let k = 0; k <= 10; k++) c.lineTo(...at(depth, 0.1 + k * 0.09, spin + (i / 6) * TAU + k * 0.12));
    });
    if (design === 3) for (let r = 0.2; r < 1; r += 0.24) for (let i = 0; i < Math.round(r * 16); i++) pen.disc(paint, ...at(depth, r, spin + (i / Math.round(r * 16)) * TAU), 0.055 * squash, 0.055);
    if (design === 4) {
      for (let i = 0; i < 6; i++) pen.disc(paint, ...at(depth, 0.56, spin + (i / 6) * TAU), 0.3 * squash, 0.3);
      pen.disc(plate, depth, 0, 0.3 * squash, 0.3);
    }
    if (design === 5) for (let y = -1; y < 1; y += 0.25) pen.line(paint, 0.04, [depth - 1, y], [depth + 1, y]);
  });
  // Rungs from ring to ring, above and at the far side
  const count = design === 5 ? 22 : 18;
  const rungs = (lower: boolean) => {
    for (let i = 0; i < count; i++) {
      const a = spin + (i / count) * TAU;
      if (Math.sin(a) > 0.35 !== lower) continue;
      pen.cord(rung, design === 5 ? 0.1 : 0.05, (c) => {
        c.moveTo(...at(depth, 0.965, a));
        c.lineTo(...at(0, 0.965, a));
      }, 0.024);
    }
  };
  rungs(false);
  pen.stroke(deep(look, rim, 0.6), 0.1, (c) => ring(c, depth, 0.97));
  pen.stroke(deep(look, rim, 0.2), 0.06, (c) => ring(c, depth, 0.97));
  rungs(true);
  if (speed > 0) for (const [r, from, long] of [[0.84, 3.5, 0.9], [0.7, 4.2, 0.7], [0.84, 5.2, 0.5]]) pen.stroke(withAlpha(look.pale, 0.35 + speed * 0.45), 0.035, (c) => c.ellipse(depth * 0.5, 0, r * squash, r, 0, from, from + long * (0.4 + speed)));
  ctx.save();
  ctx.translate(depth * 0.5, 0);
  inside(pen);
  ctx.restore();
  // Front ring
  pen.stroke(deep(look, rim, 0.72), 0.15, (c) => ring(c, 0, 1));
  pen.stroke(rim, 0.1, (c) => ring(c, 0, 1));
  pen.stroke(light(look, rim, 0.55), 0.025, (c) => c.ellipse(0, 0, 1.02 * squash, 1.02, 0, 3.5, 5.2));
  if (design === 3 || design === 0) for (let i = 0; i < 16; i++) pen.disc(light(look, rim, 0.75), ...at(0, 1, spin + (i / 16) * TAU), 0.026);
}

// scheme-mode: semantic — bg for the hall, foregrounds for wheels, bands and cables
export const hamsterWheelPower: PatternGenerator = {
  name: 'hamster-wheel-power',
  displayName: 'Hamster Wheel Power',
  description:
    'A power station run by hamsters: athletes with headbands race in painted wheels, one reads, one has a picnic, one runs backward and puts out the lights, and cables lead up to a disco lamp, a toaster, a railway and the moon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wheelSize = getParam(options, paramDefs, 'wheelSize');
    const effort = getParam(options, paramDefs, 'effort');
    const station = getParam(options, paramDefs, 'station');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.45, 80);
    const own = forkRand(rand);
    const order = shuffledOrder(own, PLACED.length);
    const devices = shuffledOrder(own, DEVICES.length);
    const [slideX, slideY, hueRoll] = rolls(own, 3);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const across = 0.86 * (0.4 + wheelSize * 0.6);
    const tall = 0.2 + wheelSize * 1.0;
    const down = tall + 0.72;
    const offX = (slideX - 0.5) * across * 2;
    const offY = 0.76 + (slideY - 0.5) * 0.3;
    const reach = halfX + 0.1;

    const tones = single ? [0.6, 0.38, 0.78].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.6 : 0.54));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const metal = lerpColor(ink, pale, 0.62);
    const gold = single ? toned(look, look.brights[0], 0.8) : near(look, 44, 0.74);
    const brown = single ? toned(look, look.brights[0], 0.36) : near(look, 24, 0.4);
    const sand = single ? toned(look, look.brights[0], 0.74) : lerpColor(near(look, 34, 0.72), pale, 0.15);
    const cream = lerpColor(pale, sand, 0.2);
    const coats: Coat[] = [
      { base: sand, mark: brown, belly: cream, kind: 'back' },
      { base: cream, mark: sand, belly: pale, kind: 'spots' },
      { base: lerpColor(ink, pale, 0.6), mark: lerpColor(ink, pale, 0.34), belly: cream, kind: 'stripes' },
      { base: cream, mark: brown, belly: cream, kind: 'half' },
      { base: lerpColor(sand, brown, 0.45), mark: brown, belly: cream, kind: 'plain' },
      { base: sand, mark: lerpColor(brown, sand, 0.3), belly: cream, kind: 'mask' },
      { base: cream, mark: lerpColor(ink, pale, 0.3), belly: pale, kind: 'spots' },
    ];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.22 - down;
      const shelf = ground - tall;
      const shift = offX + (wrapIndex(row, 2) ? across * 0.5 : 0);
      const hue = at(row + Math.floor(hueRoll * 7));
      const wall = night ? toned(look, lerpColor(bg, hue, 0.5), 0.2) : lerpColor(bg, hue, single ? 0.18 : 0.32);
      const niche = night ? toned(look, lerpColor(bg, hue, 0.5), 0.12) : toned(look, lerpColor(bg, hue, 0.8), single ? 0.26 : 0.3);
      const from = Math.floor((-halfX - shift) / across) - 2;
      const to = Math.ceil((halfX - shift) / across) + 2;
      // Dark gallery above for the lamps, light hall below
      pen.flat(niche, -reach, top, reach * 2, shelf - top + 0.02);
      pen.flat(wall, -reach, shelf, reach * 2, ground - shelf + 0.3);
      for (let i = Math.floor((-halfX - shift) / 0.3) - 1; shift + i * 0.3 < halfX + 0.3; i++) {
        const x = shift + i * 0.3;
        for (let j = 0; j < 4; j++) pen.line(withAlpha(night ? pale : ink, night ? 0.1 : 0.1), 0.01, [x + (j % 2) * 0.15, shelf + 0.1 + j * 0.27], [x + (j % 2) * 0.15, shelf + 0.37 + j * 0.27]);
      }
      for (let j = 0; j < 5; j++) pen.line(withAlpha(night ? pale : ink, night ? 0.1 : 0.1), 0.01, [-reach, shelf + 0.1 + j * 0.27], [reach, shelf + 0.1 + j * 0.27]);
      // Pipes and dials between the wheels
      for (let col = from; col <= to; col++) {
        const [there, needle] = rolls(cellAt(row, col, 7), 2);
        if (there > station) continue;
        const x = shift + (col + 0.5) * across;
        pen.ball(metal, x, shelf + 0.21, 0.115);
        pen.ball(cream, x, shelf + 0.21, 0.085, undefined, 0, 0.01);
        for (let i = 0; i < 5; i++) pen.line(ink, 0.01, polar(0.06, Math.PI * (1 + i / 4), x, shelf + 0.225), polar(0.073, Math.PI * (1 + i / 4), x, shelf + 0.225));
        pen.line(near(look, 5, 0.5), 0.017, [x, shelf + 0.225], polar(0.062, Math.PI * (1.06 + 0.86 * clamp(effort * 0.8 + needle * 0.2)), x, shelf + 0.225));
      }
      pen.box(metal, -reach, shelf - 0.02, reach * 2, 0.075, 0);
      for (let i = Math.floor((-halfX - shift) / 0.2); shift + i * 0.2 < halfX; i++) pen.disc(deep(look, metal, 0.4), shift + i * 0.2, shelf + 0.018, 0.011);
      const floor = night ? lerpColor(wall, pale, 0.12) : lerpColor(wall, ink, 0.24);
      pen.box(floor, -reach, ground - 0.16, reach * 2, 0.4, 0);
      for (let i = Math.floor((-halfX - shift) / 0.34) - 1; shift + i * 0.34 < halfX + 0.4; i++) pen.line(deep(look, floor, 0.25), 0.012, [shift + i * 0.34, ground - 0.16], [shift + i * 0.34 - 0.2, ground + 0.24]);

      const cells = Array.from({ length: to - from + 1 }, (_, i) => from + i).map((col) => {
        const front = wrapIndex(col, 2) === 0;
        const [angle, spin, extra, sizeRoll] = rolls(cellAt(row, col), 4);
        const role = PLACED[order[wrapIndex(col + row * 5, PLACED.length)]];
        const r = (front ? 0.5 : 0.455) * (0.94 + sizeRoll * 0.1) * wheelSize;
        const base = front ? ground + 0.13 : ground - 0.06;
        return { col, front, angle, spin, extra, role, r, x: shift + col * across, y: base - 0.13 - r, base };
      });
      // Far wheels first, then the near ones
      for (const near1 of [false, true]) for (const { col, front, angle, spin, extra, role, r, x, y, base } of cells) {
        if (front !== near1 || Math.abs(x) > halfX + 1.2) continue;
        const colorIndex = col + row * 3;
        const rim = at(colorIndex);
        const plate = night ? toned(look, lerpColor(at(colorIndex + 2), pale, 0.2), 0.72) : lerpColor(pale, at(colorIndex + 2), single ? 0.12 : 0.24);
        const wheel: WheelLook = { rim, rung: wrapIndex(col, 3) ? light(look, metal, 0.4) : gold, plate, paint: lerpColor(plate, at(colorIndex + 2), single ? 0.3 : 0.42), design: wrapIndex(col * 5 + row, 6), turn: (angle * 2 - 1) * 0.95, spin: spin * TAU };
        const side = wheel.turn >= 0 ? 1 : -1;
        const back = role === 'backward';
        const loop = role === 'loop';
        const pose = POSES[back || loop ? 'run' : role];
        const rests = role === 'picnic' || role === 'sleeps';
        const own2: Tones = { main: distinct(coats[wrapIndex(col, 7)].base, [at(colorIndex + 1), at(colorIndex + 3), ink], 90), second: distinct(plate, [at(colorIndex + 3), at(colorIndex + 4), ink], 100), third: at(colorIndex + 2), paper: pale, metal, gold };
        // Stand
        soft(pen, x, base + 0.02, r * 0.95, 0.055);
        for (const s of [-1, 1]) pen.limb(deep(look, rim, 0.35), [[x + side * r * 0.4, y], [x + side * r * 0.4 + s * r * 0.62, base - 0.04]], [0.024, 0.03]);
        pen.at(x, y, r, (p) => drawWheel(p, wheel, rests ? 0 : effort, (inside) => {
          const lift = loop ? 0.95 : 0;
          const size = role === 'sleeps' ? 0.95 : 1.2;
          inside.at(0, 0, 1, (q) => q.at(role === 'sleeps' ? 0.26 : rests ? -0.18 : 0, role === 'sleeps' ? 0.8 : 0.9, size, (h) => {
            h.disc(withAlpha(ink, 0.25), 0.02, 0.0, 0.42, 0.06);
            drawHamster(h, coats[wrapIndex(col * 3 + row, coats.length)], own2, pose);
            if (!rests && effort > 0.45) for (const [dx, dy, k] of [[-0.42, -0.95, 0.4], [-0.56, -0.76, 0.6], [-0.3, -1.12, 0.8]]) if (extra * 0.5 + effort * 0.75 > k) h.form(light(look, near(look, 205, 0.68), 0.35), (c) => {
              c.moveTo(dx + 0.07, dy + 0.03);
              c.quadraticCurveTo(dx + 0.01, dy + 0.05, dx - 0.035, dy);
              c.arc(dx - 0.05, dy - 0.02, 0.035, 0.8, 5.2);
              c.closePath();
            }, 0.014);
          }, loop ? 0.1 : 0, back), lift * -2.2);
        }), 0, side < 0);
        // The wheel turns on two rollers
        pen.box(deep(look, metal, 0.2), x - r * 0.66, base - 0.02, r * 1.32, 0.075, 0.025);
        for (const s of [-1, 1]) {
          pen.ball(gold, x + s * r * 0.45, base - 0.045, 0.05);
          pen.disc(deep(look, gold, 0.5), x + s * r * 0.45, base - 0.045, 0.018);
        }
      }
      // Appliances on the gallery, each on the cable of its wheel
      for (const { col, x, y, role, r, extra, spin } of cells) {
        const wants = devices[wrapIndex(col + row * 3, devices.length)];
        const on = role !== 'backward';
        const shown = extra <= station;
        const tone = at(col + row * 3 + 1);
        const cable = distinct(wall, [tone, at(col + row * 3 + 3), ink], 80);
        const swing = (spin < 0.5 ? -1 : 1) * 0.12;
        const end: Dot = [x + swing, shelf - 0.02];
        // A dynamo runs on the rim, and its cable goes up to what it feeds
        const [dx, dy] = polar(r + 0.045, -Math.PI / 2 - swing * 0.9, x, y);
        pen.cord(cable, 0.034, (c) => {
          c.moveTo(dx, dy);
          c.bezierCurveTo(dx - swing * 3.4, dy - 0.02, dx - swing * 2.2, shelf + 0.05, x + swing * 0.2, shelf + 0.08);
          c.quadraticCurveTo(end[0], shelf + 0.09, ...end);
        }, 0.018);
        pen.at(dx, dy, 1, (p) => {
          p.box(cable, -0.085, -0.055, 0.17, 0.085, 0.025);
          p.box(metal, -0.045, 0.0, 0.09, 0.05, 0.015);
          p.line(light(look, cable, 0.6), 0.014, [-0.055, -0.03], [0.03, -0.03]);
        }, -swing * 0.9);
        const own3: Tones = { main: tone, second: at(col + row * 3 + 4), third: at(col + row * 3 + 2), paper: pale, metal, gold };
        pen.at(end[0], shelf - 0.02, 0.98, (p) => {
          if (shown) DEVICES[wants](p, own3, on, effort);
          else {
            // A plain lamp
            if (on) glow(p, 0, -0.2, 0.3, effort);
            p.box(metal, -0.06, -0.07, 0.12, 0.07, 0.015);
            p.ball(on ? light(look, gold, 0.4) : metal, 0, -0.17, 0.09, 0.1);
          }
        });
      }
    }
    ctx.restore();
  },
};
