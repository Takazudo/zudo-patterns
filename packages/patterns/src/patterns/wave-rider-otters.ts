import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'waveSize', label: 'Wave Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foam', label: 'Foam', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── One wave, 1.5 wide, rolls to the right ─────────

/** The outer line from the trough behind the wave over the crest to the tip of the lip */
const BACK: readonly Dot[] = [[-0.3, 0.02], [0, -0.02], [0.28, -0.14], [0.52, -0.34], [0.74, -0.55], [0.96, -0.66], [1.18, -0.61], [1.31, -0.45], [1.32, -0.29]];
/** From the tip back into the hollow and down to the trough in front */
const HOLLOW: readonly Dot[] = [[1.32, -0.29], [1.24, -0.38], [1.12, -0.41], [1.01, -0.34], [0.97, -0.21], [1.02, -0.09], [1.16, -0.01], [1.5, 0.02]];

function smooth(c: Ctx, points: readonly Dot[]) {
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, d, e] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
  }
}
/** Step k of the wave: 0 is the whole wave, the others lie inside it */
function waveStep(c: Ctx, k: number, deepness: number) {
  const back = BACK.map(([x, y], i): Dot => {
    const t = Math.max(0, i - 1) / 7;
    return [x - k * 0.045 * t * t + (i > 6 ? -k * 0.02 : 0), y + k * (0.075 + (i > 4 && i < 8 ? 0.022 : 0)) - (i === 8 ? k * 0.055 : 0)];
  });
  const hollow = HOLLOW.map(([x, y], i): Dot => [x - k * (i < 6 ? 0.045 : 0) - (i < 1 ? k * 0.02 : 0), y + k * (i > 5 ? 0.075 : i === 0 ? 0.02 : 0.012)]);
  hollow[0] = back[8];
  c.moveTo(...back[0]);
  smooth(c, back);
  smooth(c, hollow);
  c.lineTo(1.5, deepness);
  c.lineTo(-0.3, deepness);
  c.closePath();
}

interface Sea {
  look: Look;
  line: string;
  white: string;
  pink: string;
}
interface Pelt {
  coat: string;
  chest: string;
}

/** The head has a radius of one and looks to the right, half to us */
function otterHead(pen: Pen, { look, white, pink }: Sea, { coat, chest }: Pelt, mood: number) {
  for (const s of [-1, 1]) {
    pen.ball(coat, s * 0.82 - 0.06, -0.62, 0.27, 0.25);
    pen.disc(lerpColor(coat, look.ink, 0.4), s * 0.82 - 0.06, -0.6, 0.13, 0.12);
  }
  pen.blob(coat, [[0, -0.96], [0.72, -0.72], [1.02, -0.05], [0.92, 0.55], [0.3, 0.88], [-0.34, 0.86], [-0.96, 0.5], [-1.02, -0.05], [-0.72, -0.72]]);
  pen.disc(chest, 0.16, 0.44, 0.68, 0.42);
  pen.disc(lerpColor(chest, pink, 0.55), -0.52, 0.34, 0.17, 0.12);
  pen.disc(lerpColor(chest, pink, 0.55), 0.8, 0.34, 0.13, 0.12);
  const dark = look.ink;
  const on = distinct(coat, [look.ink, look.pale], 70);
  for (const x of [-0.26, 0.56]) {
    if (mood === 1) pen.arc(on, 0.11, x, 0, 0.17, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.disc(on, x, -0.06, 0.12, 0.16);
      if (on === dark) pen.disc(white, x + 0.04, -0.12, 0.045);
    }
  }
  pen.ball(dark, 0.18, 0.18, 0.21, 0.14, 0, 0);
  if (mood === 2) pen.disc(dark, 0.18, 0.58, 0.18, 0.17);
  else pen.curve(dark, 0.08, [[-0.12, 0.44], [0.03, 0.56], [0.18, 0.4], [0.33, 0.56], [0.48, 0.44]]);
  for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(dark, 0.035, [0.18 + s * 0.42, 0.44 + k * 0.12], [0.18 + s * 0.94, 0.38 + k * 0.24]);
}

interface Stunt {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  tail: readonly Dot[];
  mood: number;
  arms?: readonly [number, number];
  legs?: readonly [number, number];
}
/** Standing on y = 0, about one unit high */
const STUNTS: readonly Stunt[] = [
  { hip: [-0.06, -0.3], neck: [0.06, -0.62], hands: [[-0.28, -0.72], [0.36, -0.56]], feet: [[-0.2, 0], [0.18, 0]], tail: [[-0.08, -0.28], [-0.32, -0.22], [-0.5, -0.36]], mood: 0 },
  { hip: [0, -0.32], neck: [0, -0.66], hands: [[-0.26, -0.96], [0.28, -0.96]], feet: [[-0.13, 0], [0.13, 0]], tail: [[-0.04, -0.28], [-0.28, -0.14], [-0.46, -0.2]], mood: 1, arms: [-1, 1] },
  { hip: [-0.14, -0.2], neck: [0.06, -0.48], hands: [[-0.22, -0.62], [0.36, -0.36]], feet: [[-0.26, 0], [0.12, 0]], tail: [[-0.16, -0.18], [-0.38, -0.16], [-0.56, -0.32]], mood: 2 },
  { hip: [-0.1, -0.1], neck: [-0.04, -0.46], hands: [[0.14, -0.2], [0.2, -0.24]], feet: [[0.22, -0.04], [0.3, -0.06]], tail: [[-0.14, -0.08], [-0.34, -0.04], [-0.5, -0.12]], mood: 1, legs: [1, 1] },
];

function otter(pen: Pen, sea: Sea, pelt: Pelt, stunt: Stunt, scarf: string | null) {
  const { hip, neck, hands, feet, tail, mood, arms = [1, -1], legs = [1, -1] } = stunt;
  const { coat, chest } = pelt;
  const far = lerpColor(coat, sea.look.ink, 0.2);
  pen.limb(coat, tail, [0.075, 0.062, 0.022]);
  pen.limb(far, [[neck[0] - 0.05, neck[1] + 0.05], elbow([neck[0] - 0.05, neck[1] + 0.05], hands[0], 0.17, 0.17, arms[0]), hands[0]], [0.05, 0.042, 0.036]);
  for (const i of [0, 1] as const) {
    const start: Dot = [hip[0] + (i ? 0.05 : -0.05), hip[1]];
    pen.limb(i ? coat : far, [start, elbow(start, feet[i], 0.17, 0.17, legs[i]), feet[i]], [0.075, 0.056, 0.042]);
    pen.ball(i ? coat : far, feet[i][0] + 0.03, feet[i][1] - 0.012, 0.066, 0.032);
  }
  const at = (t: number): Dot => between(neck, hip, t);
  pen.limb(coat, [at(-0.1), at(0.5), at(1.08)], [0.095, 0.125, 0.115]);
  pen.limb(chest, [at(0), at(0.5), at(0.95)].map(([x, y]): Dot => [x + 0.03, y]), [0.055, 0.074, 0.05], 0);
  pen.at(neck[0] + (neck[0] - hip[0]) * 0.28, neck[1] - 0.13, 0.165, (p) => otterHead(p, sea, pelt, mood), (neck[0] - hip[0]) * 0.6, false, 0.1);
  if (scarf) pen.limb(scarf, [[neck[0] - 0.1, neck[1] + 0.0], [neck[0] + 0.02, neck[1] + 0.045], [neck[0] + 0.12, neck[1]]], [0.034, 0.04, 0.034]);
  pen.limb(coat, [[neck[0] + 0.06, neck[1] + 0.06], elbow([neck[0] + 0.06, neck[1] + 0.06], hands[1], 0.17, 0.17, arms[1]), hands[1]], [0.05, 0.042, 0.036]);
}

/** Lies on its back on the water: the brother */
function floating(pen: Pen, sea: Sea, pelt: Pelt) {
  const { coat, chest } = pelt;
  pen.limb(coat, [[0.36, 0], [0.56, -0.02], [0.72, -0.12]], [0.07, 0.055, 0.02]);
  pen.limb(coat, [[-0.3, -0.02], [0, 0.03], [0.36, 0]], [0.1, 0.13, 0.1]);
  pen.limb(chest, [[-0.24, -0.05], [0, -0.03], [0.3, -0.04]], [0.05, 0.07, 0.045], 0);
  for (const x of [0.38, 0.46]) pen.ball(coat, x, -0.09, 0.035, 0.06);
  pen.at(-0.42, -0.08, 0.165, (p) => otterHead(p, sea, pelt, 1), -0.35, false, 0.1);
}

/** Nine things to ride on. All are about one unit long, their upper side is y = 0. */
function board(pen: Pen, { look, line, white, pink }: Sea, kind: number, a: string, b: string) {
  const plank = (points: readonly Dot[], more: () => void) => {
    pen.blob(a, points);
    pen.clip((c) => traceSmooth(c, points), more);
  };
  const long: Dot[] = [[-0.52, 0.02], [-0.3, -0.03], [0.24, -0.04], [0.56, -0.13], [0.34, 0.06], [-0.28, 0.08]];
  if (kind === 0) plank(long, () => {
    pen.line(b, 0.04, [-0.6, 0.03], [0.2, 0.01], [0.6, -0.09]);
  });
  else if (kind === 1) plank(long, () => {
    for (const x of [-0.34, -0.2, 0.2, 0.34]) pen.flat(b, x - 0.035, -0.3, 0.07, 0.5);
  });
  else if (kind === 2) {
    // A clam
    pen.form(lerpColor(a, white, 0.5), (c) => {
      c.moveTo(-0.44, -0.04);
      c.quadraticCurveTo(0, -0.1, 0.44, -0.04);
      c.bezierCurveTo(0.36, 0.22, -0.36, 0.22, -0.44, -0.04);
      c.closePath();
    });
    for (const x of [-0.26, -0.13, 0, 0.13, 0.26]) pen.line(lerpColor(a, line, 0.25), 0.02, [x * 0.5, 0.12], [x * 1.3, -0.04]);
  } else if (kind === 3) {
    // A leaf of kelp
    const leaf = look.single ? b : near(look, 120, 0.42);
    pen.blob(leaf, [[-0.56, 0.05], [-0.3, -0.05], [-0.1, -0.01], [0.16, -0.06], [0.5, -0.1], [0.62, -0.18], [0.44, 0.03], [0.1, 0.08], [-0.2, 0.07]]);
    pen.curve(lerpColor(leaf, line, 0.4), 0.018, [[-0.5, 0.04], [0, 0.02], [0.52, -0.1]]);
  } else if (kind === 4) {
    // Driftwood
    const wood = look.single ? a : near(look, 28, 0.5);
    pen.limb(wood, [[-0.48, 0.03], [0, 0.02], [0.46, 0]], [0.055, 0.065, 0.055]);
    pen.ball(lerpColor(wood, white, 0.45), 0.47, 0, 0.035, 0.055);
    for (const y of [0, 0.04]) pen.line(lerpColor(wood, line, 0.4), 0.014, [-0.4, y], [0.3, y - 0.01]);
  } else if (kind === 5) {
    // A swimming ring
    pen.ball(a, 0, 0.03, 0.4, 0.1);
    for (const x of [-0.32, -0.02, 0.28]) pen.limb(white, [[x, -0.05], [x + 0.05, 0.1]], [0.05, 0.05], 0);
    pen.stroke(line, 0.02, (c) => c.ellipse(0, 0.03, 0.4, 0.1, 0, 0, TAU));
  } else if (kind === 6) {
    // A starfish that does not mind
    pen.blob(look.single ? b : near(look, 18, 0.6), [[-0.5, -0.03], [-0.18, -0.05], [0.18, -0.05], [0.5, -0.07], [0.2, 0.05], [0.24, 0.17], [0, 0.09], [-0.24, 0.17], [-0.2, 0.05]]);
    for (const x of [-0.3, -0.12, 0.08, 0.28]) pen.disc(white, x, 0.005, 0.02);
  } else if (kind === 7) {
    // A tea tray with handles
    pen.box(a, -0.46, -0.03, 0.92, 0.09, 0.04);
    for (const s of [-1, 1]) pen.arc(b, 0.034, s * 0.48, -0.01, 0.055, 0, TAU);
    pen.flat(b, -0.36, 0, 0.72, 0.024, 0.01);
  } else plank([[-0.42, 0.03], [-0.2, -0.04], [0.3, -0.05], [0.56, -0.18], [0.36, 0.05], [-0.1, 0.09]], () => {
    for (let i = 0; i < 7; i++) pen.disc(i % 2 ? b : pink, -0.36 + i * 0.13, 0.02 - i * 0.01, 0.035);
  });
}

/** A seal that judges with fish. Stands on y = 0, one unit high. */
function judge(pen: Pen, { look, line, white }: Sea, points: number, rock: string, silver: string) {
  pen.blob(rock, [[-0.52, 0.12], [-0.4, -0.1], [0, -0.16], [0.36, -0.1], [0.5, 0.12]]);
  const skin = lerpColor(line, look.pale, 0.42);
  pen.limb(skin, [[-0.28, -0.12], [-0.46, -0.16], [-0.56, -0.28]], [0.08, 0.05, 0.05]);
  pen.blob(skin, [[0, -0.9], [0.2, -0.76], [0.2, -0.5], [0.3, -0.2], [0.18, -0.06], [-0.24, -0.06], [-0.34, -0.2], [-0.18, -0.5], [-0.2, -0.76]]);
  pen.disc(lerpColor(skin, white, 0.55), 0.02, -0.34, 0.13, 0.22);
  pen.disc(lerpColor(skin, white, 0.55), 0.04, -0.64, 0.12, 0.08);
  for (const x of [-0.07, 0.12]) pen.disc(look.ink, x, -0.76, 0.028, 0.036);
  pen.disc(look.ink, 0.04, -0.68, 0.04, 0.028);
  for (const s of [-1, 1]) pen.line(look.ink, 0.012, [0.04 + s * 0.08, -0.62], [0.04 + s * 0.24, -0.62]);
  for (let i = 0; i < points; i++) pen.at(0.38, -0.44 - i * 0.2, 0.34, (p) => {
    p.poly(silver, [[-0.36, 0], [-0.62, -0.2], [-0.62, 0.2]]);
    p.blob(silver, [[-0.42, 0], [0, -0.22], [0.46, 0], [0, 0.22]]);
    p.disc(line, 0.24, -0.04, 0.045);
    p.arc(line, 0.03, 0.02, 0, 0.13, -0.9, 0.9);
  }, -0.12);
  pen.limb(skin, [[0.14, -0.46], [0.28, -0.42], [0.36, -0.36]], [0.06, 0.05, 0.035]);
}

// scheme-mode: semantic — bg for the evening sky, blues and greens for water, browns for otters
export const waveRiderOtters: PatternGenerator = {
  name: 'wave-rider-otters',
  displayName: 'Wave Rider Otters',
  description:
    'The otters have a wave of their own and take turns: one rides on a clam, one on its brother, one on a leaf of kelp, a seal gives marks with fish, some waves run backwards for those who missed theirs, and all applaud.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const waveSize = getParam(options, paramDefs, 'waveSize');
    const foam = getParam(options, paramDefs, 'foam');
    const riders = getParam(options, paramDefs, 'riders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 96) * waveSize;
    const [slideX, slideY, firstBoard, firstStunt, firstCoat, firstScene, backRow] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.5, 0.74];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 225, 0.25), 0.35);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.55);
    const pink = single ? by(0.6) : near(look, 355, 0.66);
    const sea: Sea = { look, line, white, pink };
    const sky = night ? lerpColor(bg, single ? pale : near(look, 255, 0.4), 0.3) : single ? lerpColor(bg, pale, 0.3) : lerpColor(near(look, 32, 0.82), bg, 0.3);
    const sun = single ? by(night ? 0.95 : 0.72) : near(look, 24, 0.66);
    const water = single ? (night ? [0.62, 0.52, 0.42, 0.33, 0.24] : [0.72, 0.6, 0.48, 0.36, 0.25]).map(by) : [near(look, 178, 0.72), near(look, 188, 0.6), near(look, 198, 0.49), near(look, 208, 0.39), near(look, 216, 0.29)];
    const pelts: readonly Pelt[] = single
      ? [{ coat: by(0.2), chest: by(0.84) }, { coat: by(0.34), chest: by(0.92) }, { coat: by(0.1), chest: by(0.76) }]
      : [{ coat: near(look, 24, 0.34), chest: lerpColor(near(look, 30, 0.82), pale, 0.5) }, { coat: near(look, 20, 0.42), chest: lerpColor(near(look, 30, 0.84), pale, 0.6) }, { coat: near(look, 28, 0.27), chest: lerpColor(near(look, 30, 0.76), pale, 0.45) }];
    const bright = single ? [by(0.95), by(0.4), by(0.75), by(0.2)] : [near(look, 4, 0.54), near(look, 46, 0.7), white, near(look, 155, 0.44), near(look, 300, 0.46), near(look, 20, 0.7)];

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1 < halfY; row++) {
      const y = row * down + offY;
      // One row in three runs backwards
      const back = wrap(row + Math.floor(backRow * 3), 3) === 2;
      const shift = offX + wrap(row * 2, 5) * across * 0.2;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      // The sun stands low behind the wave
      for (let col = from; col <= to; col++) if (wrap(col + row * 2, 4) === 0) {
        const x = shift + col * across + (back ? 0.4 : 1.12);
        pen.disc(lerpColor(sky, sun, 0.35), x, y - 0.42, 0.36);
        pen.disc(sun, x, y - 0.42, 0.24);
      }
      const place = (col: number, draw: (p: Pen, own: number[], scene: number) => void) => {
        const own = rolls(cellAt(row, col), 14);
        const scene = wrap(col * 3 + row * 4 + Math.floor(firstScene * 10), 10);
        pen.at(shift + (col + (back ? 1 : 0)) * across, y, 1, (p) => draw(p, own, scene), 0, back);
      };
      for (let col = from; col <= to; col++) place(col, (p, own) => {
        // Five flat steps
        p.form(water[0], (c) => waveStep(c, 0, 0.8), 0);
        p.clip((c) => waveStep(c, 0, 0.8), () => {
          for (let k = 1; k < 5; k++) p.form(water[k], (c) => waveStep(c, k * 1.15, 0.8), 0);
        });
        p.stroke(line, 0.016, (c) => {
          c.moveTo(...BACK[1]);
          smooth(c, BACK.slice(1));
          smooth(c, HOLLOW);
        });
        // A light line in the hollow
        p.curve(lerpColor(water[0], white, 0.6), 0.02, [[1.1, -0.36], [1.03, -0.27], [1.03, -0.17], [1.09, -0.08]]);
        // Foam on the crest in scallops, and along the trough
        const crest: Dot[] = [[0.62, -0.45], [0.72, -0.55], [0.84, -0.63], [0.97, -0.67], [1.1, -0.655], [1.21, -0.6], [1.29, -0.51], [1.33, -0.4], [1.32, -0.29]];
        const skip = Math.round((1 - foam) * 6);
        const list = crest.slice(skip);
        const size = (i: number) => (0.045 + ((i * 7) % 4) * 0.007) * mix(0.7, 1.25, foam);
        p.form(white, (c) => list.forEach(([x, py], i) => {
          c.moveTo(x + size(i), py);
          c.arc(x, py, size(i), 0, TAU);
        }), 0.022, line);
        for (const [i, [x, py]] of list.entries()) p.disc(lerpColor(white, water[1], 0.35), x - 0.012, py + 0.02, size(i) * 0.45);
        // Drops
        const drops = Math.round(foam * 9);
        for (let i = 0; i < drops; i++) {
          const t = i / 9;
          const [x, py] = polar(0.2 + own[8 + (i % 4)] * 0.22, -1.9 + t * 2.9, 1.16, -0.5);
          p.disc(white, x, py, 0.013 + (i % 3) * 0.007);
        }
      });
      for (let col = from; col <= to; col++) place(col, (p, own, scene) => {
        // Foam in the trough, in front of the next wave
        const bubbles = Math.round(mix(3, 9, foam));
        p.form(white, (c) => {
          for (let i = 0; i < bubbles; i++) {
            const [x, r] = [1.08 + i * 0.075, 0.035 + ((i * 5) % 3) * 0.012];
            c.moveTo(x + r, 0.05);
            c.arc(x, 0.05, r, Math.PI, TAU);
          }
        }, 0);
        const pelt = pelts[wrap(col + row * 2 + Math.floor(firstCoat * 3), 3)];
        const other = pelts[wrap(col + row * 2 + 1 + Math.floor(firstCoat * 3), 3)];
        const kind = wrap(col * 2 + row * 3 + Math.floor(firstBoard * 9), 9);
        const [a, b] = [bright[wrap(col + row * 2, bright.length)], bright[wrap(col + row * 2 + 1, bright.length)]];
        const mark = distinct(a, [b, white, line], 80);
        const stunt = STUNTS[wrap(col + row + Math.floor(firstStunt * 4), 4)];
        const scarf = own[1] < 0.35 ? distinct(pelt.coat, [b, ...bright], 90) : null;
        // On the slope
        if (own[0] < riders) p.at(0.44, -0.3, 0.6, (q) => {
          if (scene === 4) {
            q.at(0, 0.06, 1, (r) => floating(r, sea, other));
            otter(q, sea, pelt, STUNTS[0], scarf);
          } else {
            board(q, sea, kind, a, mark);
            otter(q, sea, pelt, stunt, scarf);
          }
          // The board throws up water
          for (const [dx, dy, r] of [[-0.58, -0.02, 0.04], [-0.66, -0.12, 0.028], [-0.54, -0.14, 0.022]]) q.disc(white, dx, dy, r);
        }, -0.62, false, 0.024);
        // On the crest, a small one on the foam
        if (own[2] < riders * 0.75) p.at(0.98, -0.72, 0.42, (q) => {
          if (scene % 2) board(q, sea, wrap(kind + 4, 9), b, distinct(b, [a, white, line], 80));
          otter(q, sea, other, STUNTS[wrap(col + row + 2 + Math.floor(firstStunt * 4), 4)], null);
        }, 0.06, false, 0.03);
        // In the trough: the judge or those who applaud
        if (scene === 2 || scene === 7) p.at(1.36, 0.02, 0.5, (q) => judge(q, sea, scene === 2 ? 3 : 2, lerpColor(line, water[2], 0.4), lerpColor(white, water[1], 0.3)), 0, back, 0.03);
        else if (scene === 0 || scene === 5 || scene === 9) for (const [k, dx] of [[0, 1.2], [1, 1.42]] as const) p.at(dx, 0.02 + k * 0.03, 0.5, (q) => {
          const fur = k ? pelt : other;
          for (const s of [-1, 1]) q.limb(fur.coat, [[s * 0.12, 0.02], [s * 0.3, -0.08], [s * 0.27, -0.34]], [0.045, 0.04, 0.036]);
          q.at(0, -0.17, 0.165, (h) => otterHead(h, sea, fur, 1), 0, false, 0.1);
          q.disc(water[0], 0, 0.06, 0.26, 0.06);
          q.stroke(white, 0.022, (c) => c.ellipse(0, 0.04, 0.24, 0.05, 0, 0, Math.PI));
        }, 0, false, 0.03);
      });
    }
    ctx.restore();
  },
};
