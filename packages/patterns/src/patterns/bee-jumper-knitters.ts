import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beeSize', label: 'Bee Size', min: 0.85, max: 1.12, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripePlans', label: 'Stripe Plans', min: 1, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'knitters', label: 'Knitters', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

interface Tones {
  /** A colour near a hue at a brightness from ink (0) to pale (1) */
  tone: (hue: number, level: number) => string;
  /** Grey steps between ink and pale */
  by: (level: number) => string;
  line: string;
  white: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  return {
    tone: (hue, level) => (single ? by(level) : near(look, hue, level)),
    by,
    line: single ? ink : lerpColor(ink, near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
  };
}

type Trace = (ctx: Ctx) => void;

interface Knit {
  a: string;
  b: string;
  c: string;
  plan: number;
}

/** Stripes of one of nine plans across a jumper between `top` and `foot`; the last rows can still be missing */
function knitted(pen: Pen, trace: Trace, { a, b, c: third, plan }: Knit, half: number, top: number, foot: number) {
  const { ctx } = pen;
  pen.form(a, trace);
  const h = foot - top;
  const bar = (at: number, size: number, color: string) => pen.stroke(color, size * h, (c) => {
    // The stripes bend around the belly
    c.lineCap = 'butt';
    c.moveTo(-half * 1.1, top + at * h - 0.03);
    c.quadraticCurveTo(0, top + at * h + 0.09, half * 1.1, top + at * h - 0.03);
  });
  pen.clip(trace, () => {
    if (plan === 0) for (const y of [0.12, 0.44, 0.76]) bar(y, 0.17, b);
    else if (plan === 1) for (let i = 0; i < 6; i++) bar(0.08 + i * 0.17, 0.08, b);
    else if (plan === 2) {
      bar(0.32, 0.3, b);
      bar(0.32, 0.09, third);
      bar(0.78, 0.12, b);
    } else if (plan === 3) for (const [i, y] of [0.14, 0.42, 0.7, 0.96].entries()) bar(y, 0.14, i % 2 ? third : b);
    else if (plan === 4) for (const y of [0.18, 0.55, 0.9]) pen.stroke(b, h * 0.09, () => {
      for (let i = 0; i <= 10; i++) ctx.lineTo(-half + (i * half) / 5, top + (y + (i % 2 ? 0.08 : -0.08)) * h + 0.05 * Math.sin((i / 10) * Math.PI));
    });
    else if (plan === 5) {
      bar(0.2, 0.24, b);
      bar(0.66, 0.24, b);
      for (const y of [0.2, 0.66]) for (let i = 0; i < 7; i++) pen.disc(third, -half + ((i + 0.5) * half) / 3.5, top + y * h + 0.04 * Math.sin(((i + 0.5) / 7) * Math.PI), 0.026);
    } else if (plan === 6) for (const [y, w] of [[0.1, 0.05], [0.24, 0.09], [0.44, 0.13], [0.72, 0.18]]) bar(y, w, b);
    else if (plan === 7) {
      bar(0.25, 0.1, b);
      bar(0.42, 0.1, third);
      bar(0.59, 0.1, b);
      bar(0.9, 0.12, third);
    } else for (const y of [0.3, 0.72]) {
      bar(y, 0.26, b);
      for (let i = 0; i < 6; i++) pen.facet(third, ...([[0, -0.05], [0.04, 0], [0, 0.05], [-0.04, 0]] as const).map(([dx, dy]): Dot => [-half + ((i + 0.5) * half) / 3 + dx, top + y * h + dy + 0.035 * Math.sin(((i + 0.5) / 6) * Math.PI)]));
    }
  });
}

function woolBall(pen: Pen, x: number, y: number, r: number, color: string) {
  const mark = lerpColor(color, pen.look.ink, 0.38);
  pen.ball(color, x, y, r);
  for (const [k, a] of [0.4, 0.4, 0.4, 2.4, 2.4].entries()) pen.stroke(mark, r * 0.11, (c) => c.arc(x + Math.cos(a) * r * (0.9 - (k % 3) * 0.45), y + Math.sin(a) * r * (0.9 - (k % 3) * 0.45), r * 0.95, a + Math.PI - 0.75 + (k % 3) * 0.08, a + Math.PI + 0.75 - (k % 3) * 0.08));
}

interface Buzz {
  knit: Knit;
  fur: string;
  wing: string;
  cheek: string;
  feel: 'busy' | 'happy' | 'shy' | 'cross' | 'awake';
  hands: readonly [Dot, Dot];
  /** 1 is plump, 0.6 is the waist of a wasp */
  plump?: number;
  /** Too long sleeves */
  baggy?: boolean;
  specs?: string;
}

/** A bee from the front, about one unit high, with its middle at (0, 0) */
function bee(pen: Pen, { knit, fur, wing, cheek, feel, hands, plump = 1, baggy = false, specs }: Buzz) {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 95);
  const vein = lerpColor(wing, look.ink, 0.28);
  for (const s of [-1, 1]) {
    pen.blob(wing, [[s * 0.12, -0.08], [s * 0.34, -0.42], [s * 0.66, -0.44], [s * 0.68, -0.16], [s * 0.36, 0]]);
    pen.blob(wing, [[s * 0.14, 0], [s * 0.42, -0.06], [s * 0.6, 0.1], [s * 0.42, 0.22], [s * 0.18, 0.12]]);
    pen.curve(vein, 0.012, [[s * 0.2, -0.12], [s * 0.4, -0.26], [s * 0.58, -0.32]]);
  }
  const w = 0.29 * plump;
  // Legs and the sting
  for (const s of [-1, 1]) {
    pen.limb(dark, [[s * 0.1, 0.36], [s * 0.12, 0.48]], [0.028, 0.024], 0.008);
    pen.ball(dark, s * 0.145, 0.49, 0.05, 0.026, 0, 0.008);
  }
  const wide = baggy ? 0.31 : w;
  const body: Trace = (c) => traceSmooth(c, [[-0.13, -0.17], [0.13, -0.17], [wide, 0.06], [wide * 0.86, 0.31], [0, 0.41], [-wide * 0.86, 0.31], [-wide, 0.06]]);
  knitted(pen, body, knit, wide, -0.16, 0.38);
  // A knitted hem and collar
  pen.stroke(lerpColor(knit.b, look.ink, 0.12), 0.055, (c) => {
    c.moveTo(-wide * 0.72, 0.335);
    c.quadraticCurveTo(0, 0.44, wide * 0.72, 0.335);
  });
  const head = plump < 0.8 ? 0.19 : 0.235;
  const hy = -0.31;
  for (const s of [-1, 1]) {
    pen.curve(dark, 0.02, [[s * 0.07, hy - head * 0.85], [s * 0.1, hy - head * 1.4], [s * 0.2, hy - head * 1.5]]);
    pen.ball(dark, s * 0.2, hy - head * 1.5, 0.032, 0.032, 0, 0);
  }
  pen.ball(fur, 0, hy, head * 1.08, head);
  pen.limb(knit.b, [[-0.13, -0.155], [0, -0.12], [0.13, -0.155]], [0.036, 0.04, 0.036]);
  for (const s of [-1, 1]) {
    const x = s * head * 0.42;
    pen.disc(cheek, s * head * 0.68, hy + 0.055, 0.042, 0.03);
    if (feel === 'happy' || feel === 'busy') pen.arc(dark, 0.022, x, hy + (feel === 'happy' ? 0 : -0.03), 0.036, feel === 'happy' ? Math.PI * 1.1 : 0.3, feel === 'happy' ? Math.PI * 1.9 : Math.PI - 0.3);
    else pen.disc(dark, x, hy - 0.015, 0.028, 0.038);
    if (feel === 'cross') pen.line(dark, 0.02, [s * head * 0.18, hy - 0.05], [s * head * 0.68, hy - 0.1]);
    if (specs) pen.stroke(specs, 0.018, (c) => c.arc(x, hy - 0.01, 0.062, 0, TAU));
  }
  if (specs) pen.line(specs, 0.016, [-0.04, hy - 0.01], [0.04, hy - 0.01]);
  if (feel === 'cross') pen.line(dark, 0.02, [-0.04, hy + 0.1], [0.04, hy + 0.1]);
  else if (feel === 'shy') pen.curve(dark, 0.018, [[-0.05, hy + 0.09], [-0.02, hy + 0.075], [0.02, hy + 0.095], [0.05, hy + 0.08]]);
  else pen.arc(dark, 0.02, 0, hy + 0.045, 0.055, 0.25, Math.PI - 0.25);
  for (const [i, s] of [-1, 1].entries()) {
    const to = hands[i];
    const start: Dot = [s * 0.17, -0.06];
    const joint = elbow(start, to, 0.17, 0.15, -s);
    pen.limb(knit.a, [start, joint, baggy ? to : between(joint, to, 0.7)], [0.055, 0.05, baggy ? 0.066 : 0.046]);
    pen.line(knit.b, 0.03, between(joint, to, 0.2), between(joint, to, 0.3));
    if (!baggy) pen.ball(dark, to[0], to[1], 0.036, 0.036, 0, 0.008);
  }
}

// scheme-mode: semantic — bg tints the comb, foregrounds for wool, warm tones for honey and fur
export const beeJumperKnitters: PatternGenerator = {
  name: 'bee-jumper-knitters',
  displayName: 'Bee Jumper Knitters',
  description:
    'The bees knit their stripes themselves. One has run out of black and is green there now, a wasp wants to be let in with a borrowed jumper, and the hornet is so large that it gets three balls of wool.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beeSize = getParam(options, paramDefs, 'beeSize');
    const stripePlans = Math.round(getParam(options, paramDefs, 'stripePlans'));
    const knitters = getParam(options, paramDefs, 'knitters');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { tone, by, line, white } = tonesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 96);
    const [slideX, slideY, firstStory, firstKnit] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const combAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // One bee in the middle of each room of the comb
    const side = 0.62;
    const [across, down] = [side * Math.sqrt(3), side * 1.5];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const comb = single ? lerpColor(bg, night ? white : ink, night ? 0.1 : 0.12) : night ? lerpColor(bg, tone(36, 0.4), 0.42) : lerpColor(tone(44, 0.84), bg, 0.35);
    const wax = single ? lerpColor(bg, night ? white : ink, night ? 0.22 : 0.3) : lerpColor(comb, tone(38, 0.62), night ? 0.5 : 0.6);
    const honey = single ? lerpColor(comb, wax, 0.4) : lerpColor(comb, tone(42, 0.7), 0.4);
    const fur = single ? by(0.78) : tone(44, 0.74);
    const wing = single ? white : lerpColor(white, tone(200, 0.76), 0.25);
    const cheek = single ? by(0.5) : tone(10, 0.62);
    const steel = single ? by(0.5) : lerpColor(by(0.5), tone(210, 0.5), 0.4);
    const green = single ? by(0.4) : tone(135, 0.44);
    const yellow = single ? by(0.86) : tone(46, 0.76);
    const wool = single ? [by(0.86), by(0.3), by(0.6), by(0.12)] : look.brights;
    const pairs = Math.max(8, wool.length);
    const knitOf = (k: number): Knit => {
      const n = wrap(k, pairs + 3);
      const a = n % 4 === 0 ? yellow : wool[wrap(n, wool.length)];
      const b = distinct(a, [n % 4 === 0 ? ink : wool[wrap(n * 2 + 1 + Math.floor(n / wool.length), wool.length)], n % 2 ? white : ink, white, ink], 110);
      return { a, b, c: distinct(b, [white, wool[wrap(n + 2, wool.length)], a, ink], 90), plan: Math.floor((wrap(k * 4 + Math.floor(firstKnit * 9), 9) * stripePlans) / 9) };
    };
    const petals = single ? [by(0.66), by(0.8), by(0.48)] : [tone(340, 0.62), tone(285, 0.56), tone(15, 0.62), tone(205, 0.6)];

    pen.flat(wax, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cells: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - side - 0.2 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + (col - 0.7) * across < halfX; col++) cells.push({ row, col, x: shift + col * across, y: row * down + offY });
    }
    const hexagon = (x: number, y: number, r: number): Dot[] => [0, 1, 2, 3, 4, 5].map((i) => polar(r, i * (Math.PI / 3) + Math.PI / 6, x, y));
    for (const { row, col, x, y } of cells) {
      const [full, tint] = rolls(combAt(row, col), 2);
      const room = hexagon(x, y, side * 0.95);
      const inside: Trace = (c) => {
        room.forEach((p) => c.lineTo(...p));
        c.closePath();
      };
      pen.form(lerpColor(comb, wax, tint * 0.25), inside, 0);
      if (full < 0.45) pen.clip(inside, () => {
        const top = y + side * (0.2 + full);
        pen.form(honey, (c) => {
          c.moveTo(x - 0.7, top);
          c.quadraticCurveTo(x - 0.3, top - 0.08, x, top);
          c.quadraticCurveTo(x + 0.3, top + 0.08, x + 0.7, top);
          c.lineTo(x + 0.7, y + 0.7);
          c.lineTo(x - 0.7, y + 0.7);
          c.closePath();
        }, 0);
      });
    }

    const needles = (p: Pen, left: Dot, right: Dot) => {
      for (const [[x, y], a] of [[left, -0.75], [right, Math.PI + 0.75]] as const) {
        const [ex, ey] = polar(0.27, a, x, y);
        p.line(line, 0.034, [x, y], [ex, ey]);
        p.line(steel, 0.02, [x, y], [ex, ey]);
        p.ball(yellow, x - Math.cos(a) * 0.05, y - Math.sin(a) * 0.05, 0.026, 0.026, 0, 0.007);
      }
    };
    /** A piece of knitting that hangs from the needles */
    const piece = (p: Pen, x: number, y: number, w: number, h: number, knit: Knit) => {
      const shape: Trace = (c) => {
        c.moveTo(x - w / 2, y);
        c.quadraticCurveTo(x, y + 0.03, x + w / 2, y);
        c.lineTo(x + w * 0.46, y + h);
        for (let i = 0; i < 5; i++) c.quadraticCurveTo(x + w * (0.46 - (i + 0.5) * 0.184), y + h + 0.045, x + w * (0.46 - (i + 1) * 0.184), y + h);
        c.closePath();
      };
      p.at(0, 0, 1, (q) => {
        q.form(knit.a, shape);
        q.clip(shape, () => {
          for (let i = 0; i < Math.ceil(h / 0.09); i++) if (i % 2 === 0) q.flat(i % 4 ? knit.c : knit.b, x - w / 2, y + 0.045 + i * 0.075, w, 0.05);
          if (pen.pixel > 90) for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) q.line(lerpColor(knit.a, ink, 0.25), 0.007, [x - w * 0.4 + i * w * 0.2 - 0.014, y + 0.05 + j * 0.07], [x - w * 0.4 + i * w * 0.2, y + 0.068 + j * 0.07], [x - w * 0.4 + i * w * 0.2 + 0.014, y + 0.05 + j * 0.07]);
        });
      });
    };
    const yarn = (color: string, points: readonly Dot[]) => {
      pen.curve(line, 0.024, points);
      pen.curve(color, 0.014, points);
    };
    const flower = (x: number, y: number, r: number, color: string) => {
      for (let i = 0; i < 7; i++) pen.limb(color, [polar(r * 0.3, i * 0.898, x, y), polar(r * 0.9, i * 0.898, x, y)], [r * 0.18, r * 0.27], 0.009);
      pen.ball(yellow, x, y, r * 0.36, r * 0.36, 0, 0.009);
    };

    for (const { row, col, x, y } of cells) {
      const own = rolls(cellAt(row, col), 8);
      // Eight rooms in a row have all stories in them, and the next row goes on two and a half rooms later
      const story = wrap(col + row * 3 + Math.floor(firstStory * 8), 8);
      const knit = knitOf(col * 3 + row * 5);
      const base = { fur, wing, cheek };
      const size = 0.94 * beeSize;
      if (story === 1) {
        // Ran out of black: the last stripes are green, and the ball is empty
        const run: Trace = (c) => traceSmooth(c, [[-0.13, -0.17], [0.13, -0.17], [0.29, 0.06], [0.25, 0.31], [0, 0.41], [-0.25, 0.31], [-0.29, 0.06]]);
        yarn(green, [[x - 0.06, y + 0.2], [x - 0.3, y + 0.5], [x - 0.42, y + 0.32]]);
        woolBall(pen, x - 0.42, y + 0.3, 0.115, green);
        pen.at(x, y, size, (p) => {
          bee(p, { ...base, knit: { a: yellow, b: ink, c: ink, plan: 0 }, feel: 'awake', hands: [[-0.25, 0.14], [0.36, 0.1]] });
          p.clip(run, () => {
            for (const at of [0.08, 0.265]) p.stroke(green, 0.09, (c) => {
              c.moveTo(-0.33, at - 0.03);
              c.quadraticCurveTo(0, at + 0.09, 0.33, at - 0.03);
            });
          });
          p.stroke(green, 0.055, (c) => {
            c.moveTo(-0.2, 0.335);
            c.quadraticCurveTo(0, 0.44, 0.2, 0.335);
          });
          // The last bit of black
          p.curve(line, 0.018, [[0.36, 0.1], [0.38, 0.18], [0.35, 0.24], [0.39, 0.3]]);
          p.ball(line, 0.36, 0.08, 0.036, 0.036, 0, 0);
        }, 0, false, 0.014);
      } else if (story === 4) {
        // A wasp at the door in a borrowed jumper, and somebody who has doubts
        const [door, post] = [single ? by(0.6) : tone(30, 0.56), lerpColor(single ? by(0.6) : tone(30, 0.56), ink, 0.4)];
        pen.box(post, x - 0.5, y - 0.36, 0.06, 0.84, 0.02);
        pen.poly(door, [[x - 0.44, y - 0.34], [x - 0.27, y - 0.26], [x - 0.27, y + 0.46], [x - 0.44, y + 0.48]]);
        pen.ball(yellow, x - 0.31, y + 0.1, 0.022, 0.022, 0, 0.007);
        pen.at(x + 0.13, y + 0.02, size * 0.98, (p) => bee(p, { ...base, wing: lerpColor(wing, steel, 0.25), fur: single ? by(0.9) : lerpColor(yellow, white, 0.2), knit: { ...knitOf(col + 2), plan: 2 }, feel: 'shy', hands: [[-0.23, 0.2], [0.27, 0.22]], plump: 0.6, baggy: true }), 0.04, false, 0.014);
        pen.at(x - 0.36, y - 0.2, 0.34, (p) => {
          p.ball(fur, 0, 0, 0.4, 0.37);
          for (const s of [-1, 1]) {
            p.disc(line, s * 0.15 + 0.05, -0.04, 0.045, 0.06);
            p.line(line, 0.04, [s * 0.06 + 0.05, -0.14], [s * 0.25 + 0.05, -0.17 - s * 0.05]);
            p.curve(line, 0.035, [[s * 0.12, -0.33], [s * 0.18, -0.52], [s * 0.32, -0.54]]);
          }
          p.line(line, 0.035, [-0.04, 0.16], [0.14, 0.14]);
        }, 0, false, 0.036);
      } else if (story === 6) {
        // The hornet is large and gets three balls
        const big: Knit = { a: single ? by(0.5) : tone(20, 0.5), b: single ? ink : tone(20, 0.24), c: yellow, plan: 7 };
        pen.at(x, y - 0.07, 1.2 * beeSize, (p) => {
          bee(p, { ...base, fur: single ? by(0.62) : tone(28, 0.62), knit: big, feel: 'happy', hands: [[-0.13, 0.16], [0.13, 0.16]] });
          needles(p, [-0.13, 0.16], [0.13, 0.16]);
          piece(p, 0, 0.1, 0.24, 0.2, big);
        }, 0, false, 0.012);
        for (const [i, dx] of [-0.3, 0, 0.3].entries()) woolBall(pen, x + dx, y + 0.47 - (i === 1 ? 0.0 : 0.03), 0.125, [big.a, yellow, big.b][i]);
      } else if (own[0] < knitters) {
        // Knits its own stripes
        const start = own[1] < 0.5 ? -1 : 1;
        const ball = knitOf(col + row * 2 + 4);
        yarn(knit.b, [[x + start * 0.1, y + 0.2], [x + start * 0.26, y + 0.46], [x + start * 0.42, y + 0.34]]);
        woolBall(pen, x + start * 0.42, y + 0.33, 0.1, knit.b);
        if (own[2] < 0.6) woolBall(pen, x - start * 0.42, y + 0.35, 0.085, ball.a);
        const hands: readonly [Dot, Dot] = [[-0.15, 0.1], [0.15, 0.1]];
        pen.at(x, y, size, (p) => {
          bee(p, { ...base, knit, feel: own[3] < 0.55 ? 'busy' : 'happy', hands, specs: own[4] < 0.3 ? line : undefined });
          needles(p, ...hands);
          piece(p, 0, 0.05, 0.22, 0.14 + own[5] * 0.22, ball);
        }, (own[6] - 0.5) * 0.12, false, 0.014);
      } else {
        // Shows the new jumper, with a flower
        pen.at(x, y, size, (p) => bee(p, { ...base, knit, feel: 'happy', hands: [[-0.36, -0.12], [0.3, 0.16]] }), (own[6] - 0.5) * 0.2, false, 0.014);
        flower(x - 0.36 * size, y - 0.15, 0.1, petals[wrap(col + row, petals.length)]);
      }
    }

    // Flowers in the corners between the rooms, with half-finished stripes that hang from them
    for (const { row, col, x, y } of cells) {
      const [chance, hue, k, long] = rolls(combAt(row, col, 1), 4);
      const [fx, fy] = [x + across / 2, y - side / 2];
      if (chance < 0.62) {
        piece(pen, fx, fy + 0.05, 0.13, 0.13 + long * 0.12, knitOf(Math.floor(k * 11)));
        flower(fx, fy, 0.105, petals[Math.floor(hue * petals.length)]);
      } else {
        for (const a of [-0.5, 1.6, 3.6]) pen.limb(green, [[fx, fy], polar(0.1, a, fx, fy)], [0.02, 0.034], 0.008);
      }
    }
    ctx.restore();
  },
};
