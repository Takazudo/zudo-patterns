import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'berrySize', label: 'Berry Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'bears', label: 'Bears', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a', '#d9a077'] : tones([0.96, 0.74, 0.58, 0.86, 0.66, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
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

/** Hats sit on a head with a radius of one. */
const cookHat = (color: string) => (pen: Pen) => {
  for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.62, -1.42, 0.5], [0, -1.68, 0.6]]) pen.ball(color, x, y, r);
  pen.box(color, -0.84, -1.34, 1.68, 0.84, 0.1);
  pen.flat(color, -0.7, -1.5, 1.4, 0.4);
  for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(pen.look, color, 0.22), 0.06, [x, -1.24], [x + 0.02, -0.82]);
};
const strawHat = (color: string, band: string) => (pen: Pen) => {
  pen.ball(color, 0, -0.55, 1.72, 0.36);
  pen.form(color, (c) => {
    c.moveTo(-0.86, -0.6);
    c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.86, -0.6);
    c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
  });
  pen.stroke(band, 0.17, (c) => {
    c.moveTo(-0.84, -0.7);
    c.quadraticCurveTo(0, -0.52, 0.84, -0.7);
  });
};

// ── Bears. One unit is about as high as a bear that sits. ─────────

interface Coat {
  base: string;
  belly: string;
  inner: string;
  line: string;
  sole: string;
}
type Face = 'calm' | 'happy' | 'sleep' | 'wow' | 'innocent' | 'eat';
interface HeadPose {
  mood?: Face;
  /** Looks to the left or to the right, -1 to 1 */
  turn?: number;
  tilt?: number;
  /** Berry juice on nose and mouth */
  juice?: string;
  hat?: (pen: Pen) => void;
}

function bearHead(pen: Pen, coat: Coat, x: number, y: number, r: number, { mood = 'calm', turn = 0, tilt = 0, juice, hat }: HeadPose) {
  pen.at(x, y, r, (p) => {
    const { look } = p;
    const { base, belly, inner, line } = coat;
    for (const s of [-1, 1]) {
      p.ball(base, s * 0.74 - turn * 0.1, -0.7, 0.36, 0.36, 0, p.rim, line);
      p.disc(inner, s * 0.74 - turn * 0.1, -0.68, 0.19);
    }
    p.blob(base, [[0, -0.92], [0.6, -0.8], [0.98, -0.26], [1.06, 0.26], [0.72, 0.76], [0, 0.92], [-0.72, 0.76], [-1.06, 0.26], [-0.98, -0.26], [-0.6, -0.8]], p.rim, line);
    const t = turn * 0.26;
    const eye = distinct(base, [look.ink, look.pale], 95);
    p.disc(belly, t * 1.2, 0.36, 0.54, 0.42);
    if (juice) {
      p.blob(juice, [[t - 0.34, 0.5], [t - 0.1, 0.3], [t + 0.2, 0.34], [t + 0.42, 0.5], [t + 0.26, 0.76], [t - 0.06, 0.68], [t - 0.28, 0.78]], 0);
      p.disc(juice, t + 0.66, 0.44, 0.09);
      p.disc(juice, t - 0.6, 0.58, 0.07);
    }
    for (const s of [-1, 1]) {
      const [ex, ey] = [t + s * 0.42, -0.1];
      p.disc(lerpColor(base, look.single ? look.ink : near(look, 6, 0.5), 0.3), t + s * 0.72, 0.24, 0.16, 0.11);
      if (mood === 'sleep') p.arc(eye, 0.08, ex, ey - 0.06, 0.16, 0.1 * Math.PI, 0.9 * Math.PI);
      else if (mood === 'happy' || mood === 'eat') p.arc(eye, 0.08, ex, ey + 0.1, 0.16, 1.1 * Math.PI, 1.9 * Math.PI);
      else if (mood === 'innocent') {
        p.disc(eye, ex + 0.05, ey - 0.02, 0.1, 0.12);
        p.arc(eye, 0.07, ex, ey - 0.12, 0.24, 1.2 * Math.PI, 1.8 * Math.PI);
      } else p.disc(eye, ex, ey, mood === 'wow' ? 0.12 : 0.1, mood === 'wow' ? 0.15 : 0.12);
    }
    const lip = distinct(juice ?? belly, [look.ink, look.pale], 95);
    p.form(juice ?? distinct(belly, [look.ink, look.pale], 95), (c) => {
      c.moveTo(t * 1.3 - 0.22, 0.12);
      c.quadraticCurveTo(t * 1.3, 0, t * 1.3 + 0.22, 0.12);
      c.quadraticCurveTo(t * 1.3 + 0.12, 0.34, t * 1.3, 0.35);
      c.quadraticCurveTo(t * 1.3 - 0.12, 0.34, t * 1.3 - 0.22, 0.12);
    }, juice ? 0.05 : 0, look.ink);
    if (mood === 'wow' || mood === 'eat') p.disc(lip, t * 1.2, 0.58, mood === 'eat' ? 0.2 : 0.12, mood === 'eat' ? 0.17 : 0.14);
    else if (mood === 'innocent') p.disc(lip, t * 1.2, 0.56, 0.08, 0.07);
    else p.curve(lip, 0.07, [[t * 1.2 - 0.24, 0.48], [t * 1.2 - 0.1, 0.58], [t * 1.2, 0.4], [t * 1.2 + 0.1, 0.58], [t * 1.2 + 0.24, 0.48]]);
    hat?.(p);
  }, tilt, false, 0.1);
}

function paw(pen: Pen, coat: Coat, [x, y]: Dot, r = 0.1, juice?: string) {
  pen.ball(coat.base, x, y, r, r, 0, pen.rim, coat.line);
  if (juice) pen.disc(juice, x, y, r * 0.62);
  if (pen.pixel * r > 7) for (const k of [-0.5, 0, 0.5]) pen.line(coat.line, 0.014, [x + k * r, y + r * 0.45], [x + k * r * 1.1, y + r * 0.9]);
}

function sole(pen: Pen, coat: Coat, x: number, y: number, turn: number, r = 0.14) {
  pen.at(x, y, r, (p) => {
    p.ball(coat.base, 0, 0, 0.92, 1.08, 0, 0.16, coat.line);
    p.disc(coat.sole, 0, 0.26, 0.5, 0.44);
    for (const k of [-1, 0, 1]) p.disc(coat.sole, k * 0.46, -0.44 - (k ? 0 : 0.16), 0.18, 0.21);
  }, turn);
}

/** Arms: a bent limb from the shoulder to the hand */
function arm(pen: Pen, coat: Coat, from: Dot, to: Dot, bend: number, r = 0.1, juice?: string) {
  // Close to the body the arm is seen shortened, so the elbow stays round
  const far = clamp(Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.62, 0.17, 0.27);
  const joint = elbow(from, to, far, far * 0.93, bend);
  pen.limb(coat.base, [from, joint, to], [r * 1.12, r * 1.02, r * 0.9], pen.rim, coat.line);
  paw(pen, coat, to, r * 1.02, juice);
}

type Hands = readonly [Dot, Dot];
interface Body extends HeadPose {
  hands: Hands;
  bends?: readonly [number, number];
  pawJuice?: string;
  /** Between the body and the arms */
  lap?: () => void;
}

const BEARS = {
  sit(pen: Pen, coat: Coat, { hands, bends = [1, -1], pawJuice, lap, ...head }: Body) {
    pen.blob(coat.base, [[0, -0.8], [0.24, -0.72], [0.4, -0.42], [0.45, -0.14], [0.3, 0], [-0.3, 0], [-0.45, -0.14], [-0.4, -0.42], [-0.24, -0.72]], pen.rim, coat.line);
    pen.disc(coat.belly, 0, -0.32, 0.27, 0.29);
    for (const s of [-1, 1]) {
      pen.limb(coat.base, [[s * 0.24, -0.12], [s * 0.46, -0.07]], [0.13, 0.12], pen.rim, coat.line);
      sole(pen, coat, s * 0.52, -0.1, s * 0.3);
    }
    lap?.();
    arm(pen, coat, [-0.27, -0.62], hands[0], bends[0], 0.1, pawJuice);
    arm(pen, coat, [0.27, -0.62], hands[1], bends[1], 0.1, pawJuice);
    bearHead(pen, coat, 0, -0.94, 0.28, head);
  },
  stand(pen: Pen, coat: Coat, { hands, bends = [1, -1], pawJuice, lap, ...head }: Body) {
    for (const s of [-1, 1]) {
      pen.limb(coat.base, [[s * 0.16, -0.32], [s * 0.19, -0.08]], [0.16, 0.13], pen.rim, coat.line);
      pen.ball(coat.base, s * 0.22, -0.05, 0.16, 0.075, 0, pen.rim, coat.line);
    }
    pen.blob(coat.base, [[0, -1.04], [0.24, -0.96], [0.38, -0.62], [0.4, -0.34], [0.24, -0.18], [-0.24, -0.18], [-0.4, -0.34], [-0.38, -0.62], [-0.24, -0.96]], pen.rim, coat.line);
    pen.disc(coat.belly, 0, -0.52, 0.25, 0.3);
    lap?.();
    arm(pen, coat, [-0.27, -0.86], hands[0], bends[0], 0.095, pawJuice);
    arm(pen, coat, [0.27, -0.86], hands[1], bends[1], 0.095, pawJuice);
    bearHead(pen, coat, 0, -1.17, 0.27, head);
  },
  /** On all fours, to the right */
  walk(pen: Pen, coat: Coat, head: HeadPose) {
    const far: Coat = { ...coat, base: lerpColor(coat.base, coat.line, 0.18) };
    for (const [x, dx] of [[-0.28, 0.12], [0.3, 0.14]]) pen.limb(far.base, [[x, -0.36], [x + dx, -0.06]], [0.13, 0.1], pen.rim, coat.line);
    pen.ball(coat.base, -0.66, -0.56, 0.08, 0.08, 0, pen.rim, coat.line);
    pen.blob(coat.base, [[-0.64, -0.46], [-0.56, -0.76], [-0.2, -0.88], [0.24, -0.82], [0.54, -0.66], [0.56, -0.36], [0.2, -0.24], [-0.36, -0.24]], pen.rim, coat.line);
    pen.disc(coat.belly, -0.02, -0.28, 0.34, 0.08);
    for (const [x, dx] of [[-0.44, -0.06], [0.36, -0.08]]) {
      pen.limb(coat.base, [[x, -0.42], [x + dx, -0.07]], [0.16, 0.115], pen.rim, coat.line);
      paw(pen, coat, [x + dx + 0.04, -0.06], 0.1);
    }
    bearHead(pen, coat, 0.62, -0.74, 0.28, head);
  },
  /** On its back */
  lie(pen: Pen, coat: Coat, { pawJuice, ...head }: HeadPose & { pawJuice?: string }) {
    pen.limb(coat.base, [[-0.36, -0.2], [-0.66, -0.3]], [0.14, 0.12], pen.rim, coat.line);
    pen.blob(coat.base, [[-0.56, -0.04], [-0.6, -0.3], [-0.3, -0.58], [0.1, -0.6], [0.46, -0.4], [0.58, -0.14], [0.46, 0.02], [-0.44, 0.02]], pen.rim, coat.line);
    pen.disc(coat.belly, -0.06, -0.38, 0.36, 0.19);
    sole(pen, { ...coat, sole: pawJuice ?? coat.sole }, -0.76, -0.34, -0.25);
    pen.limb(coat.base, [[-0.34, -0.1], [-0.6, -0.1]], [0.13, 0.12], pen.rim, coat.line);
    sole(pen, { ...coat, sole: pawJuice ?? coat.sole }, -0.7, -0.12, -0.5);
    bearHead(pen, coat, 0.68, -0.24, 0.27, head);
    pen.limb(coat.base, [[0.4, -0.3], [0.2, -0.36], [0.06, -0.52]], [0.1, 0.1, 0.09], pen.rim, coat.line);
    paw(pen, coat, [0.04, -0.54], 0.095, pawJuice);
  },
};

// ── The harvest ─────────

interface Stage {
  pen: Pen;
  look: Look;
  coats: readonly Coat[];
  /** A berry with bloom and crown; `k` picks its tone */
  berry: (pen: Pen, x: number, y: number, r: number, k?: number) => void;
  /** Usual radius of a berry */
  r: number;
  /** Amount of berries, 0 to 1 */
  much: number;
  wood: string;
  tin: string;
  cloth: readonly string[];
  juice: string;
  line: string;
  green: string;
}

/** Berries piled to a point. The pen stands under the middle of the heap. */
function heap(stage: Stage, pen: Pen, x: number, y: number, count: number, r = stage.r) {
  for (let row = 0; row < count; row++) for (let i = 0; i < count - row; i++) {
    stage.berry(pen, x + (i - (count - row - 1) / 2) * r * 1.86 + (((i * 7 + row * 3) % 5) - 2) * r * 0.05, y - r - row * r * 1.52, r * (0.94 + ((i * 5 + row) % 4) * 0.045), i + row * 2);
  }
}

function bucket(stage: Stage, pen: Pen, x: number, y: number, size: number, color: string, full = true, turn = 0) {
  const { look } = stage;
  pen.at(x, y, size, (p) => {
    p.arc(deep(look, color, 0.6), 0.035, 0, -0.36, 0.24, Math.PI * 1.02, Math.PI * 1.98);
    p.ball(deep(look, color, 0.5), 0, -0.36, 0.235, 0.06);
    if (full) {
      const r = stage.r / size;
      for (const [k, [bx, by]] of ([[-0.15, -0.37], [0.15, -0.37], [-0.05, -0.38], [0.06, -0.38], [-0.1, -0.44], [0.1, -0.44], [0, -0.47], [-0.02, -0.4]] as const).entries()) stage.berry(p, bx, by, r * 1.02, k);
      if (stage.much > 0.55) for (const [k, [bx, by]] of ([[0, -0.55], [0.29, -0.31], [-0.27, -0.2], [0.3, -0.05]] as const).entries()) stage.berry(p, bx, by, r * 0.95, k + 3);
    }
    p.form(color, (c) => {
      c.moveTo(-0.235, -0.36);
      c.quadraticCurveTo(0, -0.27, 0.235, -0.36);
      c.lineTo(0.175, 0);
      c.quadraticCurveTo(0, 0.05, -0.175, 0);
      c.closePath();
    });
    p.stroke(light(look, color, 0.5), 0.028, (c) => {
      c.moveTo(-0.205, -0.2);
      c.quadraticCurveTo(0, -0.13, 0.205, -0.2);
    });
    p.stroke(deep(look, color, 0.35), 0.02, (c) => {
      c.moveTo(-0.19, -0.09);
      c.quadraticCurveTo(0, -0.03, 0.19, -0.09);
    });
  }, turn);
}

function basket(stage: Stage, pen: Pen, x: number, y: number, w: number, count = 4) {
  const { look, wood } = stage;
  const h = w * 0.42;
  heap(stage, pen, x, y - h * 0.8, count, Math.min(stage.r, (w / count) * 0.5));
  pen.at(x, y, 1, (p) => {
    const shape: Trace = (c) => {
      c.moveTo(-w / 2, -h);
      c.lineTo(w / 2, -h);
      c.quadraticCurveTo(w * 0.46, 0, w * 0.34, 0);
      c.lineTo(-w * 0.34, 0);
      c.quadraticCurveTo(-w * 0.46, 0, -w / 2, -h);
    };
    p.form(wood, shape);
    if (p.pixel * w > 30) p.clip(shape, () => {
      for (let j = 0; j < 3; j++) for (let i = 0; i < 7; i++) p.line(deep(look, wood, 0.4), 0.012, [-w / 2 + ((i + (j % 2) * 0.5) * w) / 6, -h * 0.72 + j * h * 0.3], [-w / 2 + ((i + 0.55 + (j % 2) * 0.5) * w) / 6, -h * 0.72 + j * h * 0.3]);
    });
    p.limb(light(look, wood, 0.25), [[-w * 0.52, -h], [w * 0.52, -h]], [0.028, 0.028]);
  });
}

function mushroom(pen: Pen, x: number, y: number, size: number, cap: string, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.limb(p.look.pale, [[0, 0], [0.01, -0.4]], [0.17, 0.12], 0.07);
    p.form(cap, (c) => {
      c.moveTo(-0.46, -0.36);
      c.bezierCurveTo(-0.44, -0.98, 0.44, -0.98, 0.46, -0.36);
      c.quadraticCurveTo(0, -0.24, -0.46, -0.36);
    }, 0.07);
    for (const [dx, dy, r] of [[-0.2, -0.56, 0.08], [0.1, -0.68, 0.09], [0.24, -0.46, 0.06]]) p.disc(p.look.pale, dx, dy, r);
  }, turn);
}

/** A fox on its hind legs, looking to the left */
function fox(stage: Stage, pen: Pen, x: number, y: number, size: number) {
  const { look } = stage;
  const fur = look.single ? look.brights[0] : lerpColor(near(look, 14, 0.5), near(look, 36, 0.6), 0.35);
  const white = lerpColor(look.pale, fur, 0.08);
  const dark = lerpColor(look.ink, fur, 0.15);
  pen.at(x, y, size, (p) => {
    p.limb(fur, [[0.12, -0.12], [0.46, -0.06], [0.62, -0.34], [0.52, -0.6]], [0.06, 0.13, 0.14, 0.03]);
    p.limb(white, [[0.61, -0.42], [0.52, -0.6]], [0.09, 0.03], 0);
    for (const s of [-1, 1]) p.limb(dark, [[s * 0.08, -0.2], [s * 0.09 - 0.03, -0.04]], [0.06, 0.05]);
    p.blob(fur, [[0, -0.66], [0.15, -0.54], [0.2, -0.24], [0.1, -0.1], [-0.12, -0.1], [-0.18, -0.26], [-0.13, -0.54]]);
    p.disc(white, -0.05, -0.36, 0.09, 0.18);
    p.limb(fur, [[0.08, -0.52], [-0.06, -0.38], [-0.24, -0.42]], [0.055, 0.05, 0.045]);
    p.limb(dark, [[-0.2, -0.41], [-0.27, -0.43]], [0.05, 0.05]);
    p.at(-0.03, -0.78, 0.2, (h) => {
      for (const s of [-1, 1]) {
        h.poly(fur, [[s * 0.95, -0.2], [s * 0.86, -1.3], [s * 0.12, -0.72]]);
        h.facet(dark, [s * 0.86, -0.72], [s * 0.84, -1.24], [s * 0.5, -0.94]);
      }
      h.form(fur, (c) => {
        c.moveTo(-0.1, -0.86);
        c.bezierCurveTo(0.9, -0.9, 1.2, 0, 0.86, 0.3);
        c.quadraticCurveTo(0.2, 0.74, -0.36, 0.9);
        c.quadraticCurveTo(-0.9, 0.5, -1.06, 0.16);
        c.bezierCurveTo(-1.2, -0.3, -0.8, -0.84, -0.1, -0.86);
      });
      h.form(white, (c) => {
        c.moveTo(-0.3, 0.12);
        c.quadraticCurveTo(0.3, 0.1, 0.84, 0.32);
        c.quadraticCurveTo(0.2, 0.74, -0.36, 0.88);
        c.quadraticCurveTo(-0.86, 0.5, -1.02, 0.2);
        c.quadraticCurveTo(-0.6, 0.1, -0.3, 0.12);
      }, 0);
      h.disc(dark, -0.36, 0.78, 0.17, 0.14);
      for (const ex of [-0.62, 0.16]) h.disc(look.ink, ex, 0, 0.09, 0.13);
      h.curve(look.ink, 0.07, [[-0.24, 0.6], [0.1, 0.6], [0.3, 0.44]]);
    }, 0, false, 0.13);
  });
}

function bush(stage: Stage, pen: Pen, x: number, y: number, w: number, seedling: number) {
  const { look, green } = stage;
  const h = w * 0.46;
  const dark = deep(look, green, 0.3);
  pen.form(dark, (c) => {
    c.moveTo(x - w / 2, y);
    c.bezierCurveTo(x - w * 0.56, y - h * 0.8, x - w * 0.24, y - h * 1.1, x, y - h * 0.94);
    c.bezierCurveTo(x + w * 0.3, y - h * 1.12, x + w * 0.56, y - h * 0.7, x + w / 2, y);
    c.closePath();
  });
  const count = Math.round(clamp(pen.pixel * w * 0.24, 10, 34));
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const a = Math.PI * (1 + ((i * 0.618 + seedling * 0.37) % 1));
    const far = Math.sqrt(t) * 1.05;
    const [lx, ly] = [x + Math.cos(a) * w * 0.48 * far, Math.min(y - 0.06, y + Math.sin(a) * h * 0.94 * far)];
    const tone = i % 3 === 0 ? light(look, green, 0.22) : i % 3 === 1 ? green : deep(look, green, 0.12);
    const [size, turn] = [0.066, far > 0.8 ? a + Math.PI / 2 : a + Math.PI / 2 + ((i % 5) - 2) * 0.4];
    pen.form(tone, (c) => {
      const [tx, ty] = [Math.sin(turn) * size, -Math.cos(turn) * size];
      c.moveTo(lx - tx, ly - ty);
      c.quadraticCurveTo(lx - ty * 0.7, ly + tx * 0.7, lx + tx, ly + ty);
      c.quadraticCurveTo(lx + ty * 0.7, ly - tx * 0.7, lx - tx, ly - ty);
    }, 0.008, dark);
  }
  const berries = Math.round(4 + stage.much * 7);
  for (let i = 0; i < berries; i++) {
    const a = Math.PI * (1.08 + 0.84 * ((i * 0.618 + seedling * 0.21) % 1));
    const far = 0.35 + 0.55 * ((i * 0.41 + seedling * 0.13) % 1);
    stage.berry(pen, x + Math.cos(a) * w * 0.45 * far, y + Math.sin(a) * h * 0.86 * far - 0.02, stage.r * 0.9, i);
  }
}

/** A blue paw print that points up */
const print = (pen: Pen, color: string, x: number, y: number, size: number, turn: number) => pen.at(x, y, size, (p) => {
  p.disc(color, 0, 0.2, 0.42, 0.34);
  for (const [k, [dx, dy]] of ([[-0.5, -0.2], [-0.18, -0.46], [0.2, -0.46], [0.5, -0.2]] as const).entries()) p.disc(color, dx, dy, 0.15, 0.19, k * 0.2 - 0.3);
}, turn);

const kerchief = (color: string) => (pen: Pen) => {
  pen.blob(color, [[-0.86, 0.72], [0, 1.06], [0.86, 0.72], [0.5, 1.1], [0.06, 1.62], [-0.5, 1.1]]);
};

type Scene = (stage: Stage) => void;
const SCENES: readonly Scene[] = [
  (s) => { // Counts, and counts again
    const { pen, coats, r } = s;
    const step = r * 2.3;
    BEARS.sit(pen, coats[0], { hands: [[-0.34, -0.96], [0.3, -0.3]], bends: [1, -1], mood: 'calm', turn: 0.3, tilt: 0.06, hat: kerchief(s.cloth[0]) });
    s.berry(pen, -0.36, -1.1, r * 1.15);
    const rows = s.much > 0.6 ? 4 : 3;
    for (let j = 0; j < rows; j++) for (let i = 0; i < 5; i++) s.berry(pen, 0.78 + (i - 2) * step + j * 0.03, 0.06 - (rows - 1 - j) * step * 0.8, r, i + j);
    // A slate with tally marks
    pen.at(-0.82, 0.02, 1, (p) => {
      p.box(s.wood, -0.18, -0.46, 0.36, 0.42, 0.03);
      p.flat(deep(s.look, s.green, 0.6), -0.14, -0.42, 0.28, 0.34, 0.02);
      for (let k = 0; k < 2; k++) {
        for (let i = 0; i < 4; i++) p.line(s.look.pale, 0.014, [-0.1 + i * 0.045, -0.38 + k * 0.16], [-0.1 + i * 0.045, -0.27 + k * 0.16]);
        p.line(s.look.pale, 0.014, [-0.12, -0.29 + k * 0.16], [0.06, -0.36 + k * 0.16]);
      }
    }, -0.12);
  },
  (s) => { // Two buckets, both too full
    const { pen, coats } = s;
    const path: Dot[] = [[-0.98, -0.02], [-0.84, 0.05], [-0.68, 0], [0.86, 0.04], [1, -0.03]];
    path.forEach(([x, y], i) => s.berry(pen, x, y, s.r, i));
    pen.at(0, 0, 0.95, (p) => {
      p.limb(s.wood, [[-0.72, -0.9], [0, -1.0], [0.72, -0.9]], [0.03, 0.035, 0.03]);
      BEARS.stand(p, coats[0], { hands: [[-0.42, -0.92], [0.42, -0.92]], bends: [-1, 1], mood: 'happy', turn: 0.2 });
      for (const side of [-1, 1]) {
        p.line(s.line, 0.016, [side * 0.7, -0.9], [side * 0.7, -0.62]);
        bucket(s, p, side * 0.7, -0.14, 0.92, side < 0 ? s.tin : s.cloth[1], true, side * 0.05);
      }
    });
  },
  (s) => { // The nose is blue, and nobody has eaten anything
    const { pen, coats, juice } = s;
    bucket(s, pen, 0.86, 0.02, 0.9, s.cloth[2], false, 1.25);
    s.berry(pen, 1.12, 0.02, s.r * 0.95);
    BEARS.sit(pen, coats[0], { hands: [[-0.62, -0.74], [0.62, -0.74]], bends: [-1, 1], mood: 'innocent', juice, pawJuice: juice, tilt: -0.1 });
    for (const [x, y, t] of [[-0.86, 0, -0.5], [-0.98, -0.16, -0.2]]) print(pen, juice, x, y, 0.09, t);
  },
  (s) => { // A cub threads a chain longer than itself
    const { pen, coats, r, line } = s;
    const chain: Dot[] = Array.from({ length: 19 }, (_, i) => {
      const t = i / 18;
      return [mix(-1, 0.96, t), 0.03 + Math.sin(t * 9.4) * 0.08 - Math.sin(t * Math.PI) * 0.02];
    });
    pen.at(-0.05, -0.1, 0.78, (p) => {
      const necklace = () => {
        for (let i = 0; i <= 14; i++) s.berry(p, ...polar(0.3, Math.PI * (1.08 - (i / 14) * 1.16), 0, -0.62), r * 0.95, i);
      };
      BEARS.sit(p, coats[0], { hands: [[-0.3, -0.36], [0.52, -0.6]], bends: [1, -1], mood: 'happy', turn: 0.3, tilt: 0.08, lap: necklace });
      p.line(line, 0.018, [0.44, -0.6], [0.72, -0.78]);
      p.stroke(line, 0.012, (c) => {
        c.moveTo(0.46, -0.6);
        c.quadraticCurveTo(0.8, -0.42, 0.72, -0.02);
      });
    });
    pen.curve(line, 0.012, chain);
    chain.forEach(([x, y], i) => s.berry(pen, x, y, r * (i % 3 === 1 ? 1.25 : 1), i));
    if (s.much > 0.5) pen.at(0.78, -0.12, 0.62, (p) => BEARS.sit(p, coats[1], { hands: [[-0.3, -0.36], [0.3, -0.36]], bends: [1, -1], mood: 'wow', turn: -0.7, tilt: -0.1 }));
  },
  (s) => { // The fox pays with mushrooms
    const { pen, coats, wood, look, cloth } = s;
    pen.at(-0.42, -0.1, 0.94, (p) => BEARS.stand(p, coats[0], { hands: [[-0.34, -0.5], [0.42, -0.66]], bends: [1, -1], mood: 'happy', turn: 0.5, hat: strawHat(near(look, 44, 0.76), cloth[0]) }));
    pen.box(light(look, wood, 0.1), -0.98, -0.5, 1.2, 0.09, 0.02);
    pen.box(wood, -0.9, -0.42, 1.04, 0.46, 0.02);
    for (const x of [-0.72, -0.5, -0.28, -0.06]) pen.line(deep(look, wood, 0.35), 0.014, [x, -0.4], [x, 0.02]);
    for (let i = 0; i < 7; i++) pen.form(i % 2 ? look.pale : cloth[0], (c) => {
      const [a, b] = [-0.98 + (i * 1.2) / 7, -0.98 + ((i + 1) * 1.2) / 7];
      c.moveTo(a, -0.5);
      c.lineTo(b, -0.5);
      c.lineTo(b, -0.4);
      c.quadraticCurveTo((a + b) / 2, -0.32, a, -0.4);
    });
    basket(s, pen, -0.72, -0.5, 0.36, 3);
    for (const [x, t] of [[-0.12, 0.1], [0.04, -0.2]]) mushroom(pen, x, -0.5, 0.24, near(look, 6, 0.46), t);
    mushroom(pen, 0.42, -0.42, 0.3, near(look, 6, 0.46), -0.15);
    fox(s, pen, 0.72, 0.04, 1.04);
    for (const [x, k] of [[0.98, 0.28], [1.1, 0.22]]) mushroom(pen, x, 0.08, k, near(look, 30, 0.5));
  },
  (s) => { // The scale tips
    const { pen, coats, wood, look, line, r } = s;
    const tilt = 0.24;
    const [cx, cy, reach] = [0.34, -1.02, 0.6];
    const left: Dot = [cx - Math.cos(tilt) * reach, cy + Math.sin(tilt) * reach];
    const right: Dot = [cx + Math.cos(tilt) * reach, cy - Math.sin(tilt) * reach];
    pen.box(wood, cx - 0.2, -0.06, 0.4, 0.1, 0.03);
    pen.limb(wood, [[cx, -0.06], [cx, cy]], [0.045, 0.03]);
    const pan = ([x, y]: Dot, drop: number) => {
      for (const k of [-1, 1]) pen.line(line, 0.012, [x, y], [x + k * 0.27, y + drop]);
      return y + drop;
    };
    const ly = pan(left, 0.6);
    const ry = pan(right, 0.42);
    heap(s, pen, left[0], ly, s.much > 0.6 ? 5 : 4, r);
    pen.at(right[0], ry, 0.42, (p) => BEARS.sit(p, coats[0], { hands: [[-0.5, -0.86], [0.5, -0.86]], bends: [-1, 1], mood: 'wow' }));
    for (const [x, y] of [[left[0], ly], [right[0], ry]]) pen.form(near(look, 44, 0.6), (c) => {
      c.moveTo(x - 0.3, y - 0.01);
      c.quadraticCurveTo(x, y + 0.2, x + 0.3, y - 0.01);
      c.closePath();
    });
    pen.limb(near(look, 44, 0.6), [left, [cx, cy], right], [0.026, 0.036, 0.026]);
    pen.ball(near(look, 44, 0.7), cx, cy, 0.06);
    pen.at(-0.72, 0, 0.86, (p) => {
      BEARS.sit(p, coats[1], { hands: [[-0.36, -0.36], [0.46, -0.72]], bends: [1, -1], mood: 'calm', turn: 0.6, tilt: 0.08 });
      s.berry(p, 0.52, -0.86, r * 1.25);
    });
  },
  (s) => { // Blue tracks lead to someone who has had enough
    const { pen, coats, juice } = s;
    for (let i = 0; i < 7; i++) print(pen, juice, -1.22 + i * 0.13, 0.1 - (i % 2) * 0.13 - i * 0.004, 0.085, 1.45);
    pen.at(0.32, 0, 1.02, (p) => {
      BEARS.lie(p, coats[0], { mood: 'sleep', tilt: 0.5, juice, pawJuice: juice });
      for (const [i, [x, y]] of ([[-0.24, -0.6], [-0.12, -0.65], [-0.18, -0.71]] as const).entries()) s.berry(p, x, y, s.r, i);
    });
    // Sleep in three round breaths
    for (const [x, y, k] of [[0.94, -0.6, 0.035], [1.04, -0.76, 0.05], [0.96, -0.96, 0.07]]) pen.ball(lerpColor(s.look.pale, s.look.bg, 0.2), x, y, k);
  },
  (s) => { // Up on its toes for the last ones
    const { pen, coats } = s;
    bush(s, pen, 0.52, 0.02, 0.98, 3);
    pen.limb(deep(s.look, s.green, 0.4), [[0.4, -0.3], [0.44, -0.8], [0.3, -1.16]], [0.04, 0.03, 0.02]);
    for (const [x, y, t] of [[0.5, -0.62, 1], [0.34, -0.86, -1], [0.48, -0.96, 1.1], [0.24, -1.12, -0.8], [0.38, -1.24, 0.3]]) pen.form(s.green, (c) => c.ellipse(x, y, 0.1, 0.05, t, 0, TAU));
    pen.at(-0.32, 0, 0.98, (p) => BEARS.stand(p, coats[0], { hands: [[-0.4, -0.5], [0.44, -1.16]], bends: [1, -1], mood: 'wow', turn: 0.6, tilt: 0.05 }));
    for (const [i, [x, y]] of ([[0.2, -1.2], [0.3, -1.3], [0.44, -1.14]] as const).entries()) s.berry(pen, x, y, s.r, i);
    bucket(s, pen, -0.84, 0.03, 0.82, s.tin);
  },
  (s) => { // The wagon is full, and so is the driver
    const { pen, coats, wood, look, line } = s;
    pen.line(line, 0.02, [-0.32, -0.3], [0.2, -0.36]);
    pen.at(0.56, 0, 0.92, (p) => BEARS.walk(p, coats[0], { mood: 'calm', turn: 0.4, hat: kerchief(s.cloth[2]) }));
    heap(s, pen, -0.76, -0.44, s.much > 0.55 ? 6 : 5, s.r);
    pen.at(-0.8, -0.44 - s.r * (s.much > 0.55 ? 8.4 : 6.8), 0.42, (p) => BEARS.sit(p, coats[1], { hands: [[-0.5, -0.9], [0.5, -0.9]], bends: [-1, 1], mood: 'happy' }));
    pen.poly(wood, [[-1.2, -0.48], [-0.3, -0.48], [-0.36, -0.16], [-1.14, -0.16]]);
    pen.line(light(look, wood, 0.4), 0.02, [-1.14, -0.38], [-0.36, -0.38]);
    pen.line(deep(look, wood, 0.35), 0.014, [-1.15, -0.27], [-0.35, -0.27]);
    for (const x of [-1, -0.52]) {
      pen.ball(s.cloth[1], x, -0.08, 0.14);
      pen.disc(look.pale, x, -0.08, 0.085);
      for (let i = 0; i < 6; i++) pen.line(s.cloth[1], 0.016, [x, -0.08], polar(0.1, (i / 6) * TAU, x, -0.08));
      pen.disc(line, x, -0.08, 0.03);
    }
  },
  (s) => { // Catches a shower with the mouth
    const { pen, coats, r } = s;
    pen.at(0, 0, 0.92, (p) => BEARS.sit(p, coats[0], { hands: [[-0.62, -0.92], [0.62, -0.92]], bends: [-1, 1], mood: 'eat', tilt: 0.02 }));
    // Two arcs of berries, thrown from paw to paw
    const drops = Math.round(6 + s.much * 5);
    for (const [k, [wide, high, drop, more]] of ([[0.8, -1.46, 0.44, 1.2], [0.4, -1.3, 0.04, 0.9]] as const).entries()) for (let i = 0; i < drops - k * 3; i++) {
      const t = ((i + 0.5) / (drops - k * 3)) * 2 - 1;
      s.berry(pen, t * wide, high + t * t * drop, r * more, i + k);
    }
    heap(s, pen, 0.86, 0.07, 3, r);
    heap(s, pen, -0.88, 0.07, 2, r);
  },
  (s) => { // Jam, with a ladle as long as the cook
    const { pen, coats, look, juice } = s;
    pen.at(-0.5, 0, 0.98, (p) => BEARS.stand(p, coats[0], { hands: [[-0.2, -0.76], [0.44, -0.98]], bends: [1, -1], mood: 'happy', turn: 0.5, hat: cookHat(lerpColor(look.pale, look.bg, 0.1)), lap: () => p.blob(s.cloth[0], [[-0.22, -0.84], [0.22, -0.84], [0.33, -0.4], [0.24, -0.24], [-0.24, -0.24], [-0.33, -0.4]]) }));
    for (const [x, t] of [[0.22, 0.4], [0.5, -0.3], [0.78, 0.2]]) pen.limb(s.wood, [[x - 0.14, 0.04 - t * 0.05], [x + 0.14, 0.04 + t * 0.05]], [0.04, 0.04]);
    for (const [x, h] of [[0.3, 0.17], [0.5, 0.22], [0.7, 0.16]]) for (const [k, hue] of [[1, 12], [0.55, 46]]) pen.form(near(look, hue, k < 1 ? 0.8 : 0.52), (c) => {
      c.moveTo(x, 0.05 - h * 1.1 * k);
      c.bezierCurveTo(x + 0.03 * k, -h * 0.4 * k, x + 0.12 * k, -0.02, x, 0.04);
      c.bezierCurveTo(x - 0.12 * k, -0.02, x - 0.06 * k, -h * 0.5 * k, x, 0.05 - h * 1.1 * k);
    }, k < 1 ? 0 : 0.014);
    pen.disc(juice, 0.5, -0.56, 0.38, 0.09);
    pen.ball(deep(look, juice, 0.1), 0.5, -0.58, 0.42, 0.1);
    for (const [x, y, k] of [[0.34, -0.6, 0.05], [0.58, -0.62, 0.065], [0.7, -0.57, 0.04]]) pen.ball(light(look, juice, 0.25), x, y, k, k * 0.8);
    pen.limb(s.wood, [[-0.04, -1.06], [0.44, -0.56]], [0.024, 0.024]);
    pen.form(lerpColor(look.ink, look.pale, 0.24), (c) => {
      c.moveTo(0.06, -0.56);
      c.quadraticCurveTo(0.5, -0.44, 0.94, -0.56);
      c.bezierCurveTo(1.0, -0.1, 0.72, -0.08, 0.5, -0.08);
      c.bezierCurveTo(0.28, -0.08, 0, -0.1, 0.06, -0.56);
    });
    pen.line(lerpColor(look.ink, look.pale, 0.5), 0.03, [0.18, -0.4], [0.22, -0.24]);
    for (const k of [0, 1, 2]) pen.curve(lerpColor(look.pale, look.bg, 0.3), 0.03, [[0.34 + k * 0.16, -0.76], [0.4 + k * 0.16, -0.86], [0.32 + k * 0.16, -0.96], [0.38 + k * 0.16, -1.06 - (k % 2) * 0.08]]);
  },
  (s) => { // The bucket fits better as a hat
    const { pen, coats, look } = s;
    const tin = s.tin;
    pen.at(-0.38, 0, 0.98, (p) => {
      BEARS.sit(p, coats[0], { hands: [[-0.42, -1.02], [0.42, -1.02]], bends: [-1, 1], mood: 'happy' });
      p.at(0, -1.0, 1.42, (h) => {
        h.form(tin, (c) => {
          c.moveTo(-0.24, 0.06);
          c.quadraticCurveTo(0, 0.13, 0.24, 0.06);
          c.lineTo(0.18, -0.3);
          c.quadraticCurveTo(0, -0.35, -0.18, -0.3);
          c.closePath();
        });
        h.stroke(light(look, tin, 0.5), 0.026, (c) => {
          c.moveTo(-0.21, -0.1);
          c.quadraticCurveTo(0, -0.04, 0.21, -0.1);
        });
        h.arc(deep(look, tin, 0.6), 0.02, 0, 0.07, 0.24, 0.02 * Math.PI, 0.98 * Math.PI);
      }, -0.08);
      for (const side of [-1, 1]) paw(p, coats[0], [side * 0.36, -1.06], 0.1);
      for (const [i, [x, y]] of ([[-0.5, -1.2], [0.52, -1.24], [0.62, -0.92], [-0.64, -0.96], [0.1, -1.52]] as const).entries()) s.berry(p, x, y, s.r, i);
    });
    pen.at(0.72, 0.02, 0.62, (p) => BEARS.sit(p, coats[1], { hands: [[-0.16, -0.62], [0.16, -0.62]], bends: [1, -1], mood: 'happy', turn: -0.6, tilt: -0.14 }));
    heap(s, pen, 0.16, 0.08, 3, s.r);
  },
];

// scheme-mode: semantic — bg for the meadow, foregrounds for berries, coats and buckets
export const blueberryBucketBears: PatternGenerator = {
  name: 'blueberry-bucket-bears',
  displayName: 'Blueberry Bucket Bears',
  description:
    'Heavy friendly bears count a field full of blueberry dots: buckets run over, a blue nose is denied, a cub threads a chain, a fox pays with mushrooms, a scale tips and blue paw prints lead to a sleeper.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const berrySize = getParam(options, paramDefs, 'berrySize');
    const harvest = getParam(options, paramDefs, 'harvest');
    const bears = getParam(options, paramDefs, 'bears');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 46);
    const [slideX, slideY, firstScene, firstCoat, sceneStep, turnRoll, firstEmpty] = rolls(forkRand(rand), 7);
    const coatStep = turnRoll < 0.5 ? 1 : 5;
    const stride = pick([1, 5, 7, 11], sceneStep);
    const cellAt = forkPlaces(rand);
    const berryAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.62, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, 0.66 + (slideY - 0.5) * 0.3];
    const r = 0.056 * berrySize;

    // Colours
    const line = lerpColor(ink, look.brights[0], 0.06);
    const blue = single ? toned(look, look.brights[0], night ? 0.72 : 0.24) : near(look, 228, night ? 0.5 : 0.24);
    const violet = single ? toned(look, blue, night ? 0.84 : 0.38) : lerpColor(blue, near(look, 290, night ? 0.56 : 0.34), 0.6);
    const berries = [blue, violet, lerpColor(blue, ink, night ? 0.24 : 0.3), light(look, blue, 0.14)];
    const crowns = berries.map((color) => deep(look, color, 0.55));
    const blooms = berries.map((color) => light(look, color, 0.42));
    const green = single ? toned(look, look.brights[0], night ? 0.32 : 0.56) : near(look, 130, night ? 0.36 : 0.42);
    const grass = single ? look.brights[0] : near(look, 100, 0.6);
    const lawns = night
      ? [toned(look, lerpColor(bg, grass, 0.5), 0.14), toned(look, lerpColor(bg, grass, 0.6), 0.19)]
      : [lerpColor(bg, grass, single ? 0.1 : 0.26), lerpColor(bg, grass, single ? 0.2 : 0.4)];
    const brown = lerpColor(near(look, 30, 0.4), near(look, 8, 0.34), single ? 0 : 0.4);
    const tones: (readonly [string, string])[] = [
      [toned(look, brown, night ? 0.44 : 0.3), lerpColor(brown, pale, 0.6)],
      [lerpColor(near(look, 40, 0.62), brown, 0.24), lerpColor(near(look, 44, 0.8), pale, 0.55)],
      [lerpColor(ink, brown, night ? 0.5 : 0.22), lerpColor(brown, pale, 0.45)],
      [lerpColor(near(look, 20, 0.5), pale, 0.18), lerpColor(near(look, 30, 0.8), pale, 0.6)],
      [lerpColor(ink, pale, night ? 0.6 : 0.42), lerpColor(ink, pale, 0.8)],
      [lerpColor(pale, near(look, 40, 0.8), single ? 0.1 : 0.32), pale],
    ];
    const coats = tones.map(([base, belly]): Coat => ({
      base,
      belly,
      inner: lerpColor(base, single ? pale : near(look, 6, 0.6), 0.5),
      line: contrastRatio(base, line) >= 1.7 ? line : lerpColor(ink, pale, 0.5),
      sole: lerpColor(belly, single ? ink : near(look, 8, 0.5), 0.24),
    }));
    const cloth = [near(look, 4, 0.46), near(look, 160, 0.46), near(look, 46, 0.64)];
    const small = r * unit < 3.4;
    const berry = (p: Pen, x: number, y: number, radius: number, k = 0) => {
      const i = wrap(k * 7 + 3, 4);
      const c = p.ctx;
      c.fillStyle = crowns[i];
      c.beginPath();
      c.arc(x, y, radius + Math.max(0.009, 0.7 / p.pixel), 0, TAU);
      c.fill();
      c.fillStyle = berries[i];
      c.beginPath();
      c.arc(x, y, radius, 0, TAU);
      c.fill();
      c.fillStyle = blooms[i];
      c.beginPath();
      c.ellipse(x - radius * 0.42, y - radius * 0.42, radius * 0.4, radius * 0.24, -0.8, 0, TAU);
      c.fill();
      if (small) return;
      const [cx, cy] = [x + radius * 0.2, y + radius * 0.06];
      c.fillStyle = crowns[i];
      c.beginPath();
      for (let j = 0; j < 10; j++) c.lineTo(...polar(radius * (j % 2 ? 0.24 : 0.5), (j / 10) * TAU + k, cx, cy));
      c.fill();
      c.fillStyle = berries[i];
      c.beginPath();
      c.arc(cx, cy, radius * 0.15, 0, TAU);
      c.fill();
    };
    const reach = halfX + 0.1;
    const base: Omit<Stage, 'pen' | 'coats'> = {
      look,
      berry,
      r,
      much: harvest,
      wood: single ? toned(look, look.brights[0], 0.5) : lerpColor(near(look, 34, 0.5), brown, 0.3),
      tin: lerpColor(ink, pale, 0.66),
      cloth,
      juice: single ? toned(look, look.brights[0], night ? 0.6 : 0.3) : near(look, 240, night ? 0.5 : 0.36),
      line,
      green,
    };

    const wave = (x: number, row: number) => Math.sin(x * 1.5 + row * 2.1) * 0.06 + Math.sin(x * 0.7 - row) * 0.05;
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground - down + 0.34;
      pen.form(lawns[wrap(row, 2)], (c) => {
        c.moveTo(-reach, ground + 0.6);
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, top + wave(x, row));
        c.lineTo(reach + 0.1, ground + 0.6);
        c.closePath();
      }, 0);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // The field: rows of berries laid out for counting
      const gap = 0.205;
      for (let j = 0; j < Math.round(down / gap); j++) {
        const y0 = top + 0.13 + j * gap;
        if (y0 > halfY + 0.2 || y0 < -halfY - 0.3) continue;
        for (let i = Math.floor((-halfX - offX) / gap) - 1; i * gap + offX < halfX + gap; i++) {
          const [there, size, tone] = rolls(berryAt(row, j, i), 3);
          const x = offX + (i + (j % 2) * 0.5) * gap;
          const y = y0 + wave(x, row);
          const near0 = wrap((x - shift) / across + 0.5, 1) - 0.5;
          const [dx, dy] = [near0 * across, y - ground + 0.58];
          if ((dx / 0.84) ** 2 + (dy / 0.84) ** 2 < 1) continue;
          if (there > 0.42 + harvest * 0.56) {
            // An empty place still shows the hollow
            pen.disc(withAlpha(line, 0.1), x, y, r * 0.7, r * 0.5);
            continue;
          }
          pen.disc(withAlpha(line, 0.2), x + r * 0.2, y + r * 0.7, r * 0.95, r * 0.5);
          berry(pen, x, y, r * [0.78, 1.04, 1.36][Math.floor(size * 3)], Math.floor(tone * 9));
        }
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [side, bushRoll, bushRoll2] = rolls(cellAt(row, col), 3);
        // Empty places are spread evenly
        const there = wrap((col + row * 3) * 0.618 + firstEmpty, 1);
        const stage = { ...base, pen };
        bush({ ...stage, coats }, pen, x + across / 2 + (bushRoll - 0.5) * 0.24, ground - 0.42 + (bushRoll2 - 0.5) * 0.16, 0.74 + bushRoll2 * 0.3, col * 3 + row);
        const serial = col + row * 5;
        const order = wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length);
        // Neighbours never wear the same fur
        const coat = col * coatStep + row * 2 + Math.floor(firstCoat * 6);
        const own = coats.map((_, i) => coats[wrap(coat + i * 3, coats.length)]);
        pen.disc(withAlpha(line, 0.16), x, ground + 0.02, 0.98, 0.14);
        pen.at(x, ground, 1, (spot) => {
          const here: Stage = { ...stage, pen: spot, coats: own };
          if (there < bears) SCENES[order](here);
          else {
            bush(here, spot, -0.34, 0.02, 1.1, order);
            basket(here, spot, 0.52, 0.06, 0.5, 4);
            bucket(here, spot, 0.98, 0.05, 0.7, here.tin);
          }
        }, 0, side < 0.5);
      }
    }
    ctx.restore();
  },
};
