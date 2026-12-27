import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fernSize', label: 'Fern Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'branchDepth', label: 'Branch Depth', min: 1, max: 3, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'trains', label: 'Trains', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;

/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** Strong tones for clothes and things. With few hues they differ in brightness. */
const paintsOf = (tone: Tone): string[] => [tone(4, 0.5, 0.62), tone(44, 0.7, 0.86), tone(210, 0.42, 0.34), tone(158, 0.46, 0.5), tone(300, 0.44, 0.24), tone(20, 0.66, 0.74)];

/** A long body: places along its middle line, and across it from -1 to 1 */
interface Ribbon {
  length: number;
  at: (along: number, across: number) => Dot;
  half: (along: number) => number;
}

function ribbonOf(points: readonly Dot[], widths: readonly number[], step = 0.04): Ribbon {
  const raw = sampleLimb(points, widths, 8);
  const spots: [number, number, number][] = [raw[0]];
  let left = step;
  for (let i = 1; i < raw.length; i++) {
    const [a, b] = [raw[i - 1], raw[i]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let used = left;
    for (; used <= far; used += step) {
      const t = used / far;
      spots.push([mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]);
    }
    left = used - far;
  }
  const last = spots.length - 1;
  const spot = (along: number): [number, number, number] => {
    const f = Math.max(0, Math.min(last - 0.0001, along / step));
    const [i, t] = [Math.floor(f), f % 1];
    const [a, b] = [spots[i], spots[Math.min(last, i + 1)]];
    return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  };
  return {
    length: last * step,
    half: (along) => spot(along)[2],
    at: (along, across) => {
      const [x, y, w] = spot(along);
      const [a, b] = [spot(along - step), spot(along + step)];
      const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [x + ((b[1] - a[1]) / far) * w * across, y - ((b[0] - a[0]) / far) * w * across];
    },
  };
}

/** Round eyes with pupils that look somewhere */
function eyes(pen: Pen, spots: readonly Dot[], r: number, look: Look, gaze: Dot = [0.2, 0.1], lid?: string, lids = 0) {
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.5);
  for (const [x, y] of spots) {
    pen.ball(white, x, y, r, r * 1.05);
    pen.disc(look.ink, x + gaze[0] * r, y + gaze[1] * r, r * 0.52, r * 0.58);
    pen.disc(white, x + gaze[0] * r - r * 0.16, y + gaze[1] * r - r * 0.2, r * 0.16);
    if (lid && lids > 0) pen.clip((c) => c.ellipse(x, y, r, r * 1.05, 0, 0, TAU), () => pen.flat(lid, x - r * 1.2, y - r * 1.2, r * 2.4, r * 2.2 * lids));
  }
}

const ACROSS = 5.3;
const DOWN = 2.95;

interface Wood {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  steel: string;
  sleeper: string;
  paints: readonly string[];
}
type Bug = 'ladybird' | 'ant' | 'beetle' | 'caterpillar' | 'bee';
const BUGS: readonly Bug[] = ['ladybird', 'ant', 'beetle', 'caterpillar', 'bee'];

/** Head of an insect, 0.3 wide */
function bugHead(pen: Pen, { look, line, white, red, gold, paints }: Wood, kind: Bug) {
  const skin = kind === 'ladybird' ? line : kind === 'ant' ? lerpColor(line, red, 0.35) : kind === 'beetle' ? paints[2] : kind === 'bee' ? gold : lerpColor(paints[3], white, 0.35);
  for (const s of [-1, 1]) {
    pen.curve(line, 0.03, [[s * 0.05, -0.1], [s * 0.08, -0.22], [s * 0.15, -0.25]]);
    pen.disc(kind === 'caterpillar' ? red : line, s * 0.15, -0.25, 0.03);
  }
  pen.ball(skin, 0, 0, 0.16, 0.145);
  eyes(pen, [[-0.06, -0.015], [0.065, -0.015]], 0.05, look, [0.25, 0.1]);
  pen.arc(distinct(skin, [line, white], 80), 0.02, 0, 0.04, 0.05, 0.3, Math.PI - 0.3);
}

/** A traveller about 0.75 tall on (0, 0). `late` runs with a case. */
function bug(pen: Pen, wood: Wood, kind: Bug, late: boolean) {
  const { line, white, gold, red, paints } = wood;
  const lean = late ? 0.16 : 0;
  pen.limb(line, late ? [[-0.05, -0.2], [-0.2, -0.12], [-0.3, -0.16]] : [[-0.06, -0.2], [-0.07, 0]], [0.035, 0.03, 0.035]);
  pen.limb(line, late ? [[0.05, -0.2], [0.18, -0.12], [0.2, 0]] : [[0.06, -0.2], [0.07, 0]], [0.035, 0.03, 0.035]);
  pen.box([gold, red, paints[2]][kind.length % 3], -0.42, -0.26 + (late ? -0.1 : 0), 0.24, 0.2, 0.03);
  pen.limb(line, [[-0.08, -0.42], [-0.22, -0.38], [-0.3, late ? -0.38 : -0.28]], [0.032, 0.028, 0.032]);
  pen.at(0, 0, 1, (p) => {
    if (kind === 'ladybird') {
      p.ball(red, 0, -0.32, 0.18, 0.19);
      p.line(line, 0.025, [0, -0.5], [0, -0.14]);
      for (const [x, y] of [[-0.09, -0.38], [0.09, -0.38], [-0.08, -0.24], [0.08, -0.24]]) p.disc(line, x, y, 0.038);
    } else if (kind === 'ant') {
      p.ball(lerpColor(line, red, 0.35), 0, -0.26, 0.13, 0.14);
      p.ball(paints[3], 0, -0.42, 0.1, 0.11);
    } else if (kind === 'beetle') {
      p.ball(paints[2], 0, -0.32, 0.16, 0.19);
      p.line(white, 0.025, [0, -0.5], [0, -0.14]);
      p.poly(gold, [[-0.1, -0.5], [0, -0.46], [0.1, -0.5], [0.1, -0.4], [0, -0.44], [-0.1, -0.4]], 0.014);
    } else if (kind === 'bee') {
      for (const s of [-1, 1]) p.ball(white, s * 0.18, -0.44, 0.12, 0.08, s * -0.5);
      p.ball(gold, 0, -0.32, 0.15, 0.18);
      for (const y of [-0.38, -0.26]) p.line(line, 0.05, [-0.12, y], [0.12, y]);
    } else for (let i = 0; i < 3; i++) p.ball(lerpColor(paints[3], white, i % 2 ? 0.15 : 0.35), 0, -0.2 - i * 0.13, 0.13, 0.1);
    if (late) p.limb(line, [[0.08, -0.42], [0.22, -0.5], [0.3, -0.64]], [0.032, 0.028, 0.032]);
    p.at(0.02, -0.6, 1, (q) => bugHead(q, wood, kind));
  }, lean);
}

/** One car on the rails: its floor on y = 0, `long` along the track */
function car(pen: Pen, wood: Wood, color: string, stripe: string, first: boolean, kind: Bug) {
  const { line, white, gold, look } = wood;
  for (const x of [-0.2, 0.2]) {
    pen.ball(line, x, -0.05, 0.085);
    pen.disc(gold, x, -0.05, 0.035);
  }
  if (first) {
    pen.box(color, -0.36, -0.36, 0.72, 0.29, [0.05, 0.14, 0.05, 0.05]);
    pen.flat(stripe, -0.35, -0.2, 0.7, 0.05);
    pen.box(color, 0.14, -0.52, 0.12, 0.18, 0.02);
    pen.box(stripe, 0.11, -0.56, 0.18, 0.06, 0.02);
    // The driver is a snail
    pen.limb(lerpColor(gold, white, 0.5), [[-0.2, -0.38], [-0.02, -0.4], [0.02, -0.54]], [0.05, 0.06, 0.07]);
    pen.ball(stripe, -0.17, -0.52, 0.17);
    pen.stroke(distinct(stripe, [white, line], 80), 0.032, (c) => {
      for (let i = 0; i <= 16; i++) c.lineTo(...polar(0.13 - i * 0.0075, i * 0.5, -0.17, -0.52));
    });
    for (const x of [0.0, 0.07]) {
      pen.line(lerpColor(gold, white, 0.5), 0.03, [x, -0.56], [x + 0.02, -0.7]);
      pen.disc(line, x + 0.02, -0.7, 0.028);
    }
    pen.disc(gold, 0.35, -0.24, 0.05);
    return;
  }
  pen.box(color, -0.33, -0.4, 0.66, 0.33, 0.05);
  pen.at(0, -0.5, 0.86, (p) => bugHead(p, wood, kind));
  pen.box(color, -0.33, -0.34, 0.66, 0.27, 0.05);
  pen.flat(stripe, -0.31, -0.24, 0.62, 0.06);
  pen.line(deep(look, color, 0.4), 0.02, [-0.31, -0.32], [0.31, -0.32]);
}

// scheme-mode: semantic — bg tints the wood, foregrounds for trains and travellers
export const fernTrainStations: PatternGenerator = {
  name: 'fern-train-stations',
  displayName: 'Fern Train Stations',
  description:
    'The line branches at every leaf, and at every branch there is a change. A ladybird has missed the small train, the driver is a snail, and the last stop is a hair and has a waiting room.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fernSize = getParam(options, paramDefs, 'fernSize');
    const depth = getParam(options, paramDefs, 'branchDepth');
    const trains = getParam(options, paramDefs, 'trains');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const paints = paintsOf(tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.192 * fernSize, 46);
    const [slideX, slideY, turnGreen, turnBug, turnTrain, mirror] = rolls(forkRand(rand), 6);
    const deck = deckOf(rand, BUGS.length);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.024);

    const line = lerpColor(ink, tone(160, 0.12, 0.04), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const wood: Wood = { look, line, white, gold: tone(44, 0.74, 0.86), red: tone(4, 0.52, 0.56), steel: lerpColor(white, tone(210, 0.6, 0.66), 0.3), sleeper: tone(26, 0.4, 0.36), paints };
    const ground = night ? tone(170, 0.11, 0.07) : tone(168, 0.2, 0.15);
    const leafy = night ? tone(142, 0.4, 0.36) : tone(142, 0.5, 0.46);
    const greens = [lerpColor(leafy, ground, 0.3), leafy, lerpColor(leafy, tone(60, 0.76, 0.84), 0.38)];

    pen.flat(ground, -hx, -hy, hx * 2, hy * 2);
    const soil = lerpColor(ground, white, 0.06);
    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * DOWN];
    for (const j of repeats(offY, DOWN, hy, 2)) pen.form(soil, (c) => {
      const y = offY + j * DOWN + 0.9;
      c.moveTo(-hx - 1, y + 0.9);
      for (let i = Math.floor(-hx) - 1; i <= hx + 2; i++) c.lineTo(i, y + Math.sin(i * 0.8 + j * 2) * 0.2);
      for (let i = Math.ceil(hx) + 2; i >= -hx - 1; i--) c.lineTo(i, y + 0.95 + Math.sin(i * 0.6 + j) * 0.16);
      c.closePath();
    }, 0);

    const leaf = (p: Pen, x: number, y: number, turn: number, long: number, color: string, vein: string) => {
      const px = p.pixel * long;
      const [tx, ty] = polar(long, turn, x, y);
      if (depth < 3 || px < 14) {
        const [nx, ny] = polar(long * 0.32, turn + Math.PI / 2);
        p.facet(color, [x, y], [mix(x, tx, 0.4) + nx, mix(y, ty, 0.4) + ny], [tx, ty], [mix(x, tx, 0.4) - nx, mix(y, ty, 0.4) - ny]);
        p.disc(vein, tx, ty, long * 0.11);
        return;
      }
      // The third depth: a small fern again, with round tips
      const [wx, wy] = polar(long * 0.2, turn + Math.PI / 2);
      p.blob(lerpColor(color, ground, 0.35), [[x, y], [mix(x, tx, 0.35) + wx, mix(y, ty, 0.35) + wy], [tx, ty], [mix(x, tx, 0.35) - wx, mix(y, ty, 0.35) - wy]], 0);
      p.ctx.beginPath();
      for (let i = 0; i < 4; i++) for (const s of [-1, 1]) {
        const t = 0.18 + i * 0.21;
        const r = long * (0.25 - i * 0.034);
        const [cx, cy] = [mix(x, tx, t), mix(y, ty, t)];
        const [ex, ey] = polar(r * 1.25, turn + s * 0.95, cx, cy);
        p.ctx.moveTo(ex + r * 0.62, ey);
        p.ctx.arc(ex, ey, r * 0.62, 0, TAU);
        p.ctx.moveTo(cx, cy);
        p.ctx.lineTo(...polar(r * 0.5, turn + s * 0.95 + 1.57, ex, ey));
        p.ctx.lineTo(...polar(r * 0.5, turn + s * 0.95 - 1.57, ex, ey));
      }
      p.ctx.fillStyle = color;
      p.ctx.fill();
      p.line(vein, long * 0.07, [x, y], [tx, ty]);
      p.disc(vein, tx, ty, long * 0.085);
    };
    /** Rails and sleepers along a ribbon */
    const track = (p: Pen, way: Ribbon, gap: number, to: number) => {
      p.ctx.beginPath();
      for (let s = gap * 0.6; s < to; s += gap) {
        p.ctx.moveTo(...way.at(s, 1.7));
        p.ctx.lineTo(...way.at(s, -1.7));
      }
      p.ctx.lineWidth = gap * 0.36;
      p.ctx.lineCap = 'butt';
      p.ctx.strokeStyle = wood.sleeper;
      p.ctx.stroke();
      if (p.pixel * gap > 6) for (const side of [-0.75, 0.75]) p.stroke(wood.steel, 0.026, (c) => {
        for (let s = 0; s <= to; s += 0.12) c.lineTo(...way.at(s, side));
      });
      else p.stroke(wood.steel, 0.05, (c) => {
        for (let s = 0; s <= to; s += 0.15) c.lineTo(...way.at(s, 0));
      });
    };

    interface Stop { x: number; y: number; turn: number; key: readonly [number, number, number]; end: boolean }
    for (const row of repeats(offY, DOWN, hy, 2.6)) {
      const flip = (wrap(row, 2) === 0) !== mirror < 0.5;
      const shift = offX + wrap(row, 2) * ACROSS * 0.45;
      for (const col of repeats(shift, ACROSS, hx, 4)) {
        const [x0, y0] = [shift + col * ACROSS, offY + row * DOWN];
        if (!see(x0, y0, 4.2)) continue;
        const own = rolls(placeAt(row, col), 6);
        const id = col + row * 2;
        const color = greens[wrap(id + Math.floor(turnGreen * 3), 3)];
        const light1 = lerpColor(color, white, 0.35);
        const bend = (own[0] - 0.5) * 0.5;
        pen.at(x0, y0, 1, (p) => {
          const way = ribbonOf([[-2.9, 1.35], [-1.5, 0.45 + bend * 0.4], [0.2, -0.25 + bend], [1.6, -0.62 + bend * 0.6], [2.5, -0.5], [2.72, 0.05], [2.3, 0.26], [2.08, -0.02]], [0.1, 0.1, 0.095, 0.085, 0.075, 0.06, 0.045, 0.035]);
          const end = way.length - 1.25;
          const stops: Stop[] = [];
          // Side lines first, so that the main line lies over them
          const count = 9;
          for (let i = 0; i < count; i++) for (const s of [-1, 1]) {
            const t = 0.35 + (i / (count - 1)) * (end - 0.5);
            const [a, b] = [way.at(t, 0), way.at(t + 0.05, 0)];
            const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
            const long = (0.6 + 0.78 * Math.sin(Math.PI * Math.min(1, 0.16 + (i / count) * 0.92))) * (s < 0 ? 1 : 0.94);
            const dir = heading + s * 1.12;
            const [mx, my] = polar(long * 0.55, dir, ...a);
            const tip = polar(long, dir - s * 0.2, ...a);
            const twig = ribbonOf([a, [mx, my], tip], [0.052, 0.046, 0.03], 0.05);
            const leaves = depth === 1 ? 0 : 5;
            if (depth === 1) p.blob(color, [a, polar(long * 0.4, dir + 0.24, ...a), tip, polar(long * 0.4, dir - 0.3, ...a)]);
            for (let k = 0; k < leaves; k++) for (const q of [-1, 1]) {
              const u = twig.length * (0.24 + (k / leaves) * 0.72);
              const [lx, ly] = twig.at(u, 0);
              leaf(p, lx, ly, dir - s * 0.15 + q * 0.92, 0.43 * (1 - (k / leaves) * 0.5), color, light1);
            }
            if (depth > 1) leaf(p, tip[0], tip[1], dir - s * 0.25, 0.22, color, light1);
            track(p, twig, 0.105, twig.length);
            p.disc(i % 3 === 1 ? wood.gold : light1, tip[0], tip[1], 0.055);
            if (i % 3 === 1 && s < 0) stops.push({ x: tip[0], y: tip[1], turn: 0, key: [row, col, i], end: false });
          }
          p.stroke(color, 0.24, (c) => {
            for (let s = 0; s <= way.length; s += 0.1) c.lineTo(...way.at(s, 0));
          });
          track(p, way, 0.15, way.length);
          // The last stop: a hair, a bench and a roof
          const last = way.at(way.length, 0);
          p.disc(wood.gold, last[0], last[1], 0.07);

          // Round stations at the changes
          for (const { x, y, key } of stops) {
            const mine = rolls(placeAt(...key), 4);
            p.at(x, y, 1, (q) => {
              q.ball(wood.sleeper, 0, 0.04, 0.42, 0.13);
              q.ball(wood.gold, 0, 0, 0.42, 0.13);
              q.disc(lerpColor(wood.gold, white, 0.5), 0, -0.01, 0.33, 0.085);
              q.line(wood.steel, 0.045, [0.27, 0], [0.27, -0.66]);
              q.ball(white, 0.27, -0.74, 0.13);
              q.line(line, 0.024, [0.27, -0.74], [0.27, -0.83]);
              q.line(line, 0.024, [0.27, -0.74], [0.34, -0.71]);
              const kind = BUGS[deck[wrap(key[2] + id + Math.floor(turnBug * 5), 5)]];
              q.at(-0.06, 0, 0.92, (r) => bug(r, wood, kind, mine[0] < 0.36), 0, flip);
            }, 0, flip);
          }
          // Trains follow the line
          const goes = own[1] < trains ? 1 : 0;
          const more = own[2] < trains * 0.8 ? 1 : 0;
          for (const [n, start] of [[0, 0.9 + own[3] * 0.7], [1, end - 1.5 - own[4] * 0.3]]) {
            if (!(n ? more : goes)) continue;
            const k = wrap(id * 2 + n * 3 + Math.floor(turnTrain * 6), 6);
            const body = distinct(color, [paints[k], wood.red, wood.gold], 90);
            const stripe = distinct(body, [white, wood.gold, line], 80);
            for (const c of [0, 1, 2]) {
              const s = start + c * 0.76;
              const [a, b] = [way.at(s - 0.2, 0), way.at(s + 0.2, 0)];
              const m = way.at(s, 0);
              if (c < 2) p.line(line, 0.05, [m[0], m[1] - 0.1], [way.at(s + 0.76, 0)[0], way.at(s + 0.76, 0)[1] - 0.1]);
              p.at(m[0], m[1] - 0.02, 1.02, (q) => car(q, wood, body, stripe, c === 2, BUGS[deck[wrap(c + n * 2 + id, 5)]]), Math.atan2(b[1] - a[1], b[0] - a[0]));
            }
            // Smoke
            const head = way.at(start + 1.52, 0);
            for (let i = 0; i < 3; i++) p.ball(lerpColor(ground, white, 0.72), head[0] + 0.12 - i * 0.24, head[1] - 0.78 - i * 0.14, 0.08 + i * 0.035, 0.07 + i * 0.03, 0, 0.012);
          }
          // Waiting room at the curl
          p.at(2.42, 0.86, 0.86, (q) => {
            q.box(lerpColor(wood.gold, white, 0.4), -0.42, -0.5, 0.84, 0.5, 0.02);
            q.poly(wood.red, [[-0.54, -0.48], [-0.4, -0.72], [0.4, -0.72], [0.54, -0.48]]);
            q.box(line, -0.3, -0.38, 0.6, 0.38, [0.1, 0.1, 0, 0]);
            q.at(-0.02, -0.12, 0.95, (r) => bugHead(r, wood, BUGS[deck[wrap(id + 2, 5)]]));
            q.box(wood.sleeper, -0.34, -0.08, 0.68, 0.08, 0.01);
            q.stroke(light1, 0.035, (c) => {
              c.moveTo(0, -0.72);
              c.quadraticCurveTo(0.04, -0.95, -0.2, -1.05);
            });
          }, 0, flip);
          // A ladybird has missed the small one
          if (own[5] < 0.75) p.at(-1.6, 1.08, 1, (q) => bug(q, wood, 'ladybird', true), 0, flip);
        }, 0, flip);
      }
    }
    ctx.restore();
  },
};
