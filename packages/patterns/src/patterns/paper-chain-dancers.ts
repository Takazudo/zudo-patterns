import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dancerSize', label: 'Dancer Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'mood', label: 'Mood (well behaved to wild)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.8 }),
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

/*
 * The outline. Dancers of one chain stand one unit apart and hold hands at
 * (0.5, 0). The gap between two of them is a dancer on its head, turned half a
 * circle about (0.25, LEAP / 2). So every edge has to be its own image under a
 * half turn: only half of it is written down, and the figure and the gap share it.
 * The hands of one chain meet between the legs of the other.
 */

/** Height of the top of the head above the hands */
const HEAD = 0.72;
/** From the hands of one chain down to the hands of the gaps */
const LEAP = 0.3;
/** Distance between two chains */
const PERIOD = HEAD + LEAP;

const SHOULDER: readonly Dot[] = [[0.052, -0.455], [0.08, -0.432], [0.14, -0.412]];
/** From the top of the head to the shoulder: round hair, crown, hat, bun, pointed cap */
const HEADS: readonly (readonly Dot[])[] = [
  [[0, -HEAD], [0.07, -0.712], [0.122, -0.66], [0.134, -0.59], [0.117, -0.52], [0.07, -0.478], ...SHOULDER],
  [[0, -HEAD], [0.028, -0.676], [0.058, -0.714], [0.082, -0.668], [0.125, -0.694], [0.118, -0.625], [0.132, -0.57], [0.114, -0.51], [0.07, -0.476], ...SHOULDER],
  [[0, -HEAD], [0.06, -0.716], [0.083, -0.69], [0.09, -0.65], [0.16, -0.64], [0.166, -0.614], [0.12, -0.6], [0.126, -0.55], [0.108, -0.5], [0.066, -0.474], ...SHOULDER],
  [[0, -HEAD], [0.045, -0.71], [0.06, -0.675], [0.048, -0.65], [0.1, -0.63], [0.13, -0.57], [0.113, -0.51], [0.068, -0.475], ...SHOULDER],
];
/** From the hand to the waist: along the arm, and around the foot of the neighbour */
const SIDES: readonly (readonly Dot[])[] = [
  [[0.5, 0], [0.455, 0.05], [0.4, 0.052], [0.345, 0.02], [0.312, -0.05], [0.285, -0.13], [0.252, -0.21], [0.214, -0.29], [0.165, -0.335], [0.12, -0.31], [0.11, -0.22], [0.104, -0.1], [0.125, 0], [0.18, 0.08]],
  // A foot with a heel
  [[0.5, 0], [0.455, 0.05], [0.4, 0.052], [0.345, 0.02], [0.32, -0.05], [0.29, -0.13], [0.255, -0.2], [0.262, -0.27], [0.215, -0.33], [0.135, -0.335], [0.1, -0.29], [0.122, -0.23], [0.112, -0.1], [0.128, 0], [0.18, 0.08]],
  // A leg in the air
  [[0.5, 0], [0.45, 0.05], [0.38, 0.05], [0.31, 0], [0.245, -0.07], [0.215, -0.15], [0.17, -0.215], [0.115, -0.2], [0.108, -0.14], [0.112, -0.05], [0.18, 0.07]],
];
const LIFTED = 2;

/** Smooth line through the points, as short straight pieces */
function sampled(points: readonly Dot[], per = 5): Dot[] {
  const n = points.length;
  const at = (i: number) => points[Math.max(0, Math.min(n - 1, i))];
  const line: Dot[] = [];
  for (let i = 0; i < n - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const spline = (m: 0 | 1) => 0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t * t + (3 * b[m] - a[m] - 3 * c[m] + d[m]) * t * t * t);
      line.push([spline(0), spline(1)]);
    }
  }
  line.push(points[n - 1]);
  return line;
}

/** Half an edge and its image under a half turn, which ends in `end` when it starts in the origin of `half` */
function wholeEdge(half: readonly Dot[], [sumX, sumY]: Dot): Dot[] {
  return sampled([...half, [sumX / 2, sumY / 2], ...half.map(([x, y]): Dot => [sumX - x, sumY - y]).reverse()]);
}
const TOPS = HEADS.map((half) => wholeEdge(half, [0.5, -HEAD]));
const FLANKS = SIDES.map((half) => wholeEdge(half, [0.5, LEAP]));
const mirrored = (points: readonly Dot[]) => points.map(([x, y]): Dot => [-x, y]);

const outlineOf = (head: number, right: number, left: number): Dot[] => [...TOPS[head], ...FLANKS[right], ...mirrored(FLANKS[left]).reverse(), ...mirrored(TOPS[head]).reverse()];

// ── Clothes ─────────

type Cloth = 'plain' | 'dots' | 'stripes' | 'bars' | 'checks' | 'flowers' | 'zigzag' | 'diamonds' | 'leaves';
const CLOTHS: readonly Cloth[] = ['dots', 'stripes', 'flowers', 'checks', 'zigzag', 'bars', 'leaves', 'diamonds'];

interface Costume {
  /** The paper of the whole chain */
  paper: string;
  main: string;
  second: string;
  /** Strong against the paper, for patterns */
  trim: string;
  lace: string;
  skin: string;
  hair: string;
  shoe: string;
  legs: string;
  crown: string;
  cloth: Cloth;
  other: Cloth;
  /** Numbers of this dancer's own */
  roll: readonly number[];
  /** Which leg is up, right and left */
  up: readonly [boolean, boolean];
  head: number;
}

/** A pattern over the box, to be clipped by its caller */
function weave(pen: Pen, cloth: Cloth, color: string, heart: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step = 0.075) {
  const { ctx } = pen;
  const fine = pen.pixel * step < 8 ? step * 1.6 : step;
  const [nx, ny] = [Math.ceil((x1 - x0) / fine / 2), Math.ceil((y1 - y0) / fine)];
  const cx = (x0 + x1) / 2;
  const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = 0; j <= ny; j++) for (let i = -nx; i <= nx; i++) draw(cx + (i + (j % 2) / 2) * fine, y0 + j * fine, i, j);
  };
  if (cloth === 'dots') each((x, y) => pen.disc(color, x, y, fine * 0.24));
  else if (cloth === 'stripes') for (let j = 0; j <= ny; j += 1) pen.flat(color, x0, y0 + j * fine, x1 - x0, fine * 0.46);
  else if (cloth === 'bars') for (let i = -nx; i <= nx; i++) pen.flat(color, cx + (i - 0.22) * fine, y0, fine * 0.44, y1 - y0);
  else if (cloth === 'checks') {
    for (let j = 0; j <= ny; j++) for (let i = -nx; i <= nx; i++) if (wrap(i + j, 2) === 0) pen.flat(color, cx + (i - 0.5) * fine * 0.86, y0 + j * fine * 0.86, fine * 0.87, fine * 0.87);
  } else if (cloth === 'flowers') {
    const wide = fine * 1.5;
    for (let j = 0; j * wide <= y1 - y0 + wide; j++) for (let i = -nx; i <= nx; i++) {
      const [x, y] = [cx + (i + (j % 2) / 2) * wide, y0 + j * wide * 0.86];
      if (x < x0 - wide || x > x1 + wide) continue;
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(wide * 0.19, (k / 5) * TAU - 1.57, x, y), wide * 0.15);
      pen.disc(heart, x, y, wide * 0.1);
    }
  } else if (cloth === 'zigzag') for (let j = 0; j * 1.5 <= ny + 1; j++) pen.stroke(color, fine * 0.36, () => {
    for (let i = -nx * 2; i <= nx * 2; i++) ctx.lineTo(cx + i * fine * 0.55, y0 + j * fine * 1.5 + (wrap(i, 2) ? fine * 0.32 : -fine * 0.32));
  });
  else if (cloth === 'diamonds') {
    const wide = fine * 1.25;
    for (let j = 0; j * wide * 0.8 <= y1 - y0 + wide; j++) for (let i = -nx; i <= nx; i++) {
      const [x, y] = [cx + (i + (j % 2) / 2) * wide, y0 + j * wide * 0.8];
      pen.facet(j % 2 ? color : heart, [x, y - wide * 0.72], [x + wide * 0.44, y], [x, y + wide * 0.72], [x - wide * 0.44, y]);
    }
  } else if (cloth === 'leaves') each((x, y, i, j) => pen.disc(color, x, y, fine * 0.36, fine * 0.15, wrap(i + j, 2) ? 0.8 : -0.8));
}

const FAR = 0.9;
/** Everything below the waist, between the arms */
const LOWER: readonly Dot[] = [[-0.42, 0.12], [-0.22, -0.07], [-0.13, -0.1], [0.13, -0.1], [0.22, -0.07], [0.42, 0.12], [FAR, FAR], [-FAR, FAR]];
const CHEST: readonly Dot[] = [[-0.128, -0.5], [0.128, -0.5], [0.128, -0.16], [0.13, -0.08], [-0.13, -0.08], [-0.128, -0.16]];
/** The right arm: all of it, and what a short sleeve leaves bare */
const ARM: readonly Dot[] = [[0.128, -0.5], [FAR, -0.5], [FAR, 0.12], [0.42, 0.12], [0.22, -0.07], [0.128, -0.16]];
const BARE: readonly Dot[] = [[0.34, -0.5], [FAR, -0.5], [FAR, 0.12], [0.42, 0.12], [0.22, -0.05], [0.2, -0.1]];

/** The part of one leg that lies further from the hip than t, 0 to 1 */
function legFrom(t: number, side: 1 | -1, up: boolean): Dot[] {
  const [hip, foot]: [Dot, Dot] = up ? [[0.17, 0.14], [0.37, 0.5]] : [[0.27, 0.16], [0.34, 0.65]];
  const [x, y] = between(hip, foot, t);
  const long = Math.hypot(foot[0] - hip[0], foot[1] - hip[1]);
  const [dx, dy] = [(foot[0] - hip[0]) / long, (foot[1] - hip[1]) / long];
  const at = (along: number, across: number): Dot => [side * Math.max(0.004, x + dx * along - dy * across), y + dy * along + dx * across];
  return [at(0, 0.32), at(0, -0.24), at(0.6, -0.24), at(0.6, 0.32)];
}

const SIDES_OF_BODY = [1, -1] as const;

function drawClothes(pen: Pen, c: Costume, kind: number, rich: number) {
  const { ctx, look } = pen;
  const { roll } = c;
  const patterned = roll[0] < rich;
  const poly = (points: readonly Dot[]) => (path: Ctx) => {
    for (const point of points) path.lineTo(...point);
    path.closePath();
  };
  const both = (draw: (side: 1 | -1, up: boolean) => void) => SIDES_OF_BODY.forEach((side, i) => draw(side, c.up[i]));
  const legs = (color: string, t: number) => both((side, up) => pen.poly(color, legFrom(t, side, up)));
  /** A band around each leg */
  const band = (color: string, from: number, to: number, under: string) => {
    legs(color, from);
    legs(under, to);
  };
  const sleeves = (color: string, short: boolean, cloth: Cloth = 'plain', ink = c.trim) => {
    both((side) => {
      pen.at(0, 0, 1, (p) => {
        p.poly(color, ARM);
        if (cloth !== 'plain' && patterned) p.clip(poly(ARM), () => weave(p, cloth, ink, c.lace, [0.1, -0.5, 0.56, 0.1]));
        if (short) {
          p.poly(c.skin, BARE);
          p.line(ink, 0.02, [0.345, -0.5], [0.2, -0.08]);
        } else {
          p.poly(c.skin, [[0.4, 0.12], [0.405, -0.04], [0.44, -0.08], [FAR, -0.1], [FAR, 0.12]]);
          p.line(ink, 0.022, [0.4, 0.12], [0.405, -0.04], [0.45, -0.1]);
        }
      }, 0, side < 0);
    });
  };
  const chest = (color: string, cloth: Cloth = 'plain', ink = c.trim) => {
    pen.poly(color, CHEST);
    if (cloth !== 'plain' && patterned) pen.clip(poly(CHEST), () => weave(pen, cloth, ink, c.lace, [-0.14, -0.44, 0.14, -0.08], 0.06));
  };
  const lower = (color: string, cloth: Cloth = 'plain', ink = c.trim, step = 0.075) => {
    pen.poly(color, LOWER);
    if (cloth !== 'plain' && patterned) pen.clip(poly(LOWER), () => weave(pen, cloth, ink, c.lace, [-0.44, -0.08, 0.44, 0.62], step));
  };
  const seam = (color: string) => pen.line(color, 0.014, [0, 0.06], [0, 0.34]);
  const buttons = (color: string, count: number, from: number, step: number, dx = 0) => {
    for (let i = 0; i < count; i++) for (const side of dx ? [-1, 1] : [1]) pen.disc(color, side * dx, from + i * step, 0.014);
  };

  if (kind === 0) {
    // A dress with a hem
    chest(c.main, c.cloth);
    lower(c.main, c.cloth);
    band(c.trim, 0.44, 0.54, c.legs);
    pen.flat(c.second, -0.2, -0.125, 0.4, 0.05);
    sleeves(c.main, true, 'plain');
    pen.facet(c.lace, [-0.07, -0.47], [0.07, -0.47], [0, -0.37]);
  } else if (kind === 1) {
    // A striped jumper and trousers
    lower(c.second);
    seam(deep(look, c.second, 0.35));
    chest(c.main, 'stripes');
    sleeves(c.main, false, 'stripes');
    pen.flat(c.lace, -0.2, -0.11, 0.4, 0.035);
    band(c.lace, 0.66, 0.72, c.legs);
  } else if (kind === 2) {
    // Dungarees
    chest(c.second, roll[1] < 0.5 ? 'checks' : 'plain');
    sleeves(c.second, true, 'plain');
    lower(c.main);
    seam(deep(look, c.main, 0.35));
    for (const side of [-1, 1]) pen.line(c.main, 0.03, [side * 0.055, -0.28], [side * 0.075, -0.45]);
    pen.flat(c.main, -0.085, -0.3, 0.17, 0.25, [0.02, 0.02, 0, 0]);
    pen.flat(c.trim, -0.045, -0.22, 0.09, 0.07, [0, 0, 0.02, 0.02]);
    for (const side of [-1, 1]) pen.disc(c.lace, side * 0.058, -0.275, 0.016);
    if (patterned) both((side, up) => pen.disc(c.trim, side * (up ? 0.25 : 0.29), up ? 0.27 : 0.3, 0.035));
    band(c.trim, 0.62, 0.7, c.legs);
  } else if (kind === 3) {
    // A dancer in a short stiff skirt
    lower(c.legs);
    chest(c.main);
    const hem = Array.from({ length: 15 }, (_, i): Dot => {
      const a = (i / 14 - 0.5) * 2;
      return [a * 0.44, 0.19 - a * a * 0.1 + (i % 2 ? 0.035 : -0.005)];
    });
    pen.blob(c.trim, [[-0.1, -0.12], [0.1, -0.12], ...hem.map(([x, y]): Dot => [x, y + 0.035]).reverse()]);
    pen.blob(c.second, [[-0.1, -0.12], [0.1, -0.12], ...[...hem].reverse()]);
    if (patterned) for (let i = -4; i <= 4; i++) pen.line(c.lace, 0.012, [i * 0.018, -0.09], [i * 0.075, 0.13 - i * i * 0.004]);
    pen.flat(c.trim, -0.2, -0.13, 0.4, 0.035);
    both((side) => pen.at(0, 0, 1, (p) => p.poly(c.skin, ARM), 0, side < 0));
    for (const side of [-1, 1]) pen.line(c.main, 0.03, [side * 0.07, -0.3], [side * 0.08, -0.46]);
    both((side, up) => {
      const [a, b] = [legFrom(0.5, side, up), legFrom(0.68, side, up)];
      pen.line(c.shoe, 0.014, a[0], b[1]);
      pen.line(c.shoe, 0.014, a[1], b[0]);
    });
  } else if (kind === 4) {
    // A robe with fur
    chest(c.main);
    lower(c.main, c.cloth, c.second, 0.09);
    band(c.lace, 0.5, 0.66, c.legs);
    pen.facet(c.lace, [-0.03, -0.42], [0.03, -0.42], [0.07, 0.4], [-0.07, 0.4]);
    sleeves(c.main, false);
    pen.disc(c.lace, 0, -0.43, 0.15, 0.075);
    const spot = distinct(c.lace, [look.ink, c.main], 105);
    for (const [x, y] of [[-0.08, -0.42], [0, -0.39], [0.08, -0.42], [0, -0.28], [0.01, -0.16], [-0.01, -0.04], [0.02, 0.09], [-0.02, 0.2]] as const) pen.disc(spot, x, y, 0.009, 0.018);
    both((side, up) => {
      const [a, b] = [legFrom(0.58, side, up)[0], legFrom(0.58, side, up)[1]];
      for (const t of [0.34, 0.5, 0.66]) pen.disc(spot, ...between(a, b, t), 0.009, 0.018);
    });
  } else if (kind === 5) {
    // A coat with two rows of buttons, and a scarf
    chest(c.main);
    lower(c.main, roll[1] < 0.4 ? 'checks' : 'plain', c.second);
    pen.line(deep(look, c.main, 0.35), 0.013, [0, -0.44], [0, 0.34]);
    pen.flat(c.second, -0.24, -0.1, 0.48, 0.045);
    pen.flat(c.lace, -0.03, -0.106, 0.06, 0.057, 0.01);
    buttons(c.trim, 3, -0.33, 0.08, 0.05);
    both((side) => pen.box(deep(look, c.main, 0.22), side * 0.12 - 0.045, 0.02, 0.09, 0.03, 0.01));
    band(c.second, 0.42, 0.48, c.legs);
    sleeves(c.main, false);
    pen.flat(c.trim, 0.01, -0.44, 0.055, 0.2, 0.01);
    pen.limb(c.trim, [[-0.1, -0.44], [0, -0.415], [0.1, -0.44]], [0.03, 0.036, 0.03]);
  } else if (kind === 6) {
    // Diamonds from the neck to the shoes, and a ruff
    pen.poly(c.main, CHEST);
    pen.poly(c.main, LOWER);
    sleeves(c.main, false);
    pen.clip(poly([[-0.4, -0.5], [0.4, -0.5], [0.34, -0.12], [FAR, FAR], [-FAR, FAR], [-0.34, -0.12]]), () => weave(pen, 'diamonds', c.second, patterned ? c.trim : c.second, [-0.42, -0.46, 0.42, 0.66], 0.1));
    band(c.lace, 0.7, 0.76, c.legs);
    for (let i = 0; i < 7; i++) pen.disc(c.lace, (i - 3) * 0.036, -0.425 - Math.abs(i - 3) * 0.004, 0.028, 0.034);
    buttons(c.lace, 3, -0.3, 0.1);
  } else if (kind === 7) {
    // A vest, an apron and embroidered borders
    chest(c.second);
    lower(c.main);
    if (patterned) both((side, up) => {
      for (const [t, color] of [[0.1, c.trim], [0.22, c.lace], [0.34, c.second]] as const) {
        const [a, b] = legFrom(t, side, up);
        for (let i = 0; i <= 12; i++) pen.disc(color, ...between(a, b, i / 12), 0.013);
      }
    });
    band(c.trim, 0.46, 0.54, c.legs);
    pen.poly(c.lace, [[-0.075, -0.1], [0.075, -0.1], [0.13, 0.32], [-0.13, 0.32]]);
    if (patterned) weave(pen, roll[1] < 0.5 ? 'flowers' : 'zigzag', c.second, c.trim, [-0.045, 0.02, 0.045, 0.16], 0.05);
    pen.flat(c.trim, -0.2, -0.115, 0.4, 0.035);
    pen.facet(c.lace, [-0.055, -0.46], [0.055, -0.46], [0, -0.13]);
    for (let i = 0; i < 3; i++) pen.line(c.trim, 0.011, [-0.045 + i * 0.012, -0.39 + i * 0.08], [0.04 - i * 0.012, -0.35 + i * 0.08]);
    sleeves(c.lace, false, 'plain');
  } else {
    // Frills upon frills
    chest(c.main, 'dots', c.lace);
    lower(c.main);
    const frill = (y: number, wide: number, color: string) => {
      for (let i = -5; i <= 5; i++) pen.disc(color, (i / 5) * wide, y - (i * i) / 25 * 0.05, wide * 0.13, 0.05);
    };
    for (const [i, y] of [0.33, 0.21, 0.09].entries()) {
      frill(y + 0.012, 0.42 - i * 0.05, c.lace);
      frill(y, 0.42 - i * 0.05, i % 2 ? c.second : c.main);
    }
    pen.poly(c.main, [[-0.2, -0.1], [0.2, -0.1], [0.25, 0.05], [-0.25, 0.05]]);
    legs(c.legs, 0.5);
    pen.flat(c.trim, -0.2, -0.115, 0.4, 0.04);
    sleeves(c.main, true, 'plain', c.lace);
    pen.facet(c.skin, [-0.06, -0.48], [0.06, -0.48], [0, -0.36]);
  }
  // Boots or shoes
  const high = kind === 5 ? 0.6 : 0.78;
  legs(c.shoe, high);
  if (high < 0.7) band(c.lace, high, high + 0.05, c.shoe);
  ctx.globalAlpha = 1;
}

type Face = 'smile' | 'laugh' | 'shut' | 'wink' | 'oh' | 'tongue';

function drawFace(pen: Pen, c: Costume, face: Face) {
  const { look } = pen;
  const { roll } = c;
  pen.flat(c.skin, -0.05, -0.5, 0.1, 0.075, [0, 0, 0.05, 0.05]);
  pen.flat(c.hair, -0.25, -0.8, 0.5, 0.315);
  pen.at(0, -0.572, 0.1, (p) => {
    p.disc(c.skin, 0, 0, 1, 1.02);
    // Three ways to wear a fringe
    const cut = Math.floor(roll[4] * 3);
    if (cut === 0) p.form(c.hair, (x) => {
      x.moveTo(-1.3, 0.1);
      x.quadraticCurveTo(-0.5, -0.2, 0.1, -0.72);
      x.quadraticCurveTo(0.6, -0.2, 1.3, 0.1);
      x.lineTo(1.3, -1.4);
      x.lineTo(-1.3, -1.4);
    });
    else if (cut === 1) p.flat(c.hair, -1.3, -1.4, 2.6, 0.98, 0.1);
    else p.form(c.hair, (x) => {
      x.moveTo(-1.3, 0.2);
      x.quadraticCurveTo(-0.7, -0.5, 1.3, -0.35);
      x.lineTo(1.3, -1.4);
      x.lineTo(-1.3, -1.4);
    });
    const feature = distinct(c.skin, [look.ink, look.pale], 55);
    const cheek = lerpColor(c.skin, look.single ? look.ink : near(look, 8, 0.5), 0.3);
    if (roll[5] < 0.16) p.form(c.hair, (x) => {
      x.moveTo(-1.02, 0);
      x.bezierCurveTo(-1, 1.5, 1, 1.5, 1.02, 0);
      x.quadraticCurveTo(0.6, 0.42, 0, 0.3);
      x.quadraticCurveTo(-0.6, 0.42, -1.02, 0);
    });
    for (const side of [-1, 1]) {
      const asleep = face === 'shut' || face === 'laugh' || (face === 'wink' && side > 0);
      if (asleep) p.arc(feature, 0.13, side * 0.4, face === 'shut' ? -0.02 : 0.08, 0.17, face === 'shut' ? 0.1 : Math.PI + 0.1, face === 'shut' ? Math.PI - 0.1 : TAU - 0.1);
      else p.disc(feature, side * 0.4, 0, 0.125, 0.16);
      p.disc(cheek, side * 0.64, 0.34, 0.2, 0.15);
    }
    if (roll[5] < 0.16) p.arc(c.skin, 0.12, 0, 0.44, 0.22, 0.3, Math.PI - 0.3);
    else if (face === 'laugh' || face === 'tongue') {
      p.form(feature, (x) => {
        x.moveTo(-0.34, 0.36);
        x.quadraticCurveTo(0, 0.46, 0.34, 0.36);
        x.quadraticCurveTo(0, 1.02, -0.34, 0.36);
      });
      if (face === 'tongue') p.disc(look.single ? look.brights[0] : near(look, 5, 0.6), 0.02, 0.64, 0.15, 0.17);
    } else if (face === 'oh') p.disc(feature, 0, 0.5, 0.13, 0.16);
    else p.arc(feature, 0.12, 0, 0.3, 0.32, 0.35, Math.PI - 0.35);
  });
  // What the head wears. Its outline is cut already.
  if (c.head === 1) {
    pen.flat(c.crown, -0.2, -0.8, 0.4, 0.155);
    for (const x of [-0.075, 0, 0.075]) pen.disc(c.trim, x, -0.665, 0.013);
    pen.flat(deep(look, c.crown, 0.25), -0.2, -0.65, 0.4, 0.012);
  } else if (c.head === 2) {
    pen.flat(c.crown, -0.25, -0.8, 0.5, 0.2);
    pen.flat(c.trim, -0.095, -0.672, 0.19, 0.032);
  } else if (c.head === 3) {
    pen.flat(c.trim, -0.06, -0.664, 0.12, 0.022, 0.01);
  } else if (roll[6] < 0.5) {
    pen.flat(c.trim, -0.2, -0.672, 0.4, 0.026);
    if (roll[6] < 0.25) pen.disc(c.crown, 0.075, -0.662, 0.03);
  }
}

/** The folded pack of paper before the cut, with half a dancer in dashes and the scissors at the open edge */
function drawPack(pen: Pen, paper: string, look: Look, metal: string, handle: string) {
  const { ctx } = pen;
  const mark = distinct(paper, [look.ink, look.pale], 105);
  const layer = (dx: number, dy: number, color: string) => pen.facet(color, [-0.09 + dx, -0.84 + dy], [0.5 + dx, -0.84 + dy], [0.5 + dx, 0.76 + dy], [-0.09 + dx, 0.76 + dy]);
  ctx.globalAlpha = 0.3;
  layer(-0.03, 0.055, look.ink);
  ctx.globalAlpha = 1;
  for (let i = 4; i >= 1; i--) layer(-i * 0.014, i * 0.012, i % 2 ? deep(look, paper, 0.28) : light(look, paper, 0.3));
  layer(0, 0, paper);
  const half = [...TOPS[0], ...FLANKS[1]];
  ctx.setLineDash([0.03, 0.026]);
  pen.stroke(mark, 0.013, () => {
    for (const point of half) ctx.lineTo(...point);
  });
  ctx.setLineDash([]);
  // Half a face
  pen.disc(mark, 0.045, -0.575, 0.013, 0.017);
  pen.arc(mark, 0.012, 0, -0.545, 0.035, 0.2, 1.5);
  const edge = distinct(handle, [look.pale, look.ink], 105);
  for (const y of [-0.3, -0.2, -0.1]) pen.arc(mark, 0.01, 0, y, 0.018, -1.57, 1.57);
  // Scissors
  pen.at(0.5, 0.005, 1, (p) => {
    for (const side of [-1, 1]) {
      p.at(0.13, 0, 1, (half) => {
        const shade = side < 0 ? metal : lerpColor(metal, look.ink, 0.22);
        ctx.globalAlpha = 0.25;
        half.poly(look.ink, [[-0.4, 0.03], [0.06, -0.015], [0.08, 0.055], [-0.02, 0.07]]);
        ctx.globalAlpha = 1;
        const ring = (color: string, more: number) => {
          half.limb(color, [[0.04, 0], [0.18, -0.03], [0.26, -0.02]], [0.04 + more, 0.034 + more, 0.03 + more]);
          half.stroke(color, 0.062 + more * 2, (x) => x.ellipse(0.4, 0, 0.135, 0.095, 0.12, 0, TAU));
        };
        ring(edge, 0.016);
        ring(handle, 0);
        half.poly(shade, [[-0.42, 0.012], [0.02, -0.045], [0.08, -0.03], [0.08, 0.035], [0, 0.04]]);
        half.line(lerpColor(metal, look.ink, 0.5), 0.008, [-0.42, 0.012], [0, 0.04]);
      }, 0.33 * side, false);
    }
    p.disc(lerpColor(metal, look.ink, 0.6), 0.13, 0, 0.028);
    p.disc(metal, 0.13, 0, 0.012);
  }, -0.12);
}

// scheme-mode: semantic
export const paperChainDancers: PatternGenerator = {
  name: 'paper-chain-dancers',
  displayName: 'Paper Chain Dancers',
  description:
    'Chains of cut paper people who hold hands from edge to edge. The gap between two dancers is again a dancer, upside down. They lift a leg and wear skirts, crowns and boots, one has let go to scratch, and the scissors lie at the fold.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const mood = getParam(options, paramDefs, 'mood');
    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44 * getParam(options, paramDefs, 'dancerSize'), 70);

    const [slideX, slideY, phase, swing, hueFirst, headFirst, kindFirst, packFirst] = rolls(forkRand(rand), 8);
    const dancerAt = forkPlaces(rand);
    const edgeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [slideX, slideY * PERIOD];

    // The chains hang a little: the whole cloth sways, so that all edges still meet
    const [slow, fast] = [0.75 + swing * 0.2, 1.9];
    const sway = (x: number) => 0.085 * Math.sin(x * slow + phase * TAU) + 0.022 * Math.sin(x * fast + phase * 9);
    const lean = (x: number) => 0.085 * slow * Math.cos(x * slow + phase * TAU) + 0.022 * fast * Math.cos(x * fast + phase * 9);
    const place = ([x, y]: Dot): Dot => [x, y + sway(x)];

    const hue = (i: number) => brights[wrap(i + Math.floor(hueFirst * brights.length), brights.length)];
    const headOf = (row: number) => wrap(row * 3 + Math.floor(headFirst * 4), 4);
    const sideOf = (row: number, edge: number) => {
      const [a, b] = rolls(edgeAt(row, edge), 2);
      return a < 0.1 + mood * 0.45 ? LIFTED : b < 0.5 ? 0 : 1;
    };

    interface Dancer {
      row: number;
      col: number;
      gap: boolean;
    }
    const chainPaper = (row: number, gap: boolean): string => {
      const odd = wrap(row, 2) === 1;
      if (single) return lerpColor(ink, pale, gap ? (look.night ? (odd ? 0.02 : 0.1) : odd ? 0.99 : 0.9) : look.night ? (odd ? 0.8 : 0.64) : odd ? 0.26 : 0.1);
      return !gap ? hue(row) : odd ? lerpColor(ink, hue(row + 2), 0.14) : lerpColor(pale, hue(row + 2), 0.07);
    };
    const worn = new Map<string, Costume>();
    const wardrobe = (dancer: Dancer): Costume => {
      const name = `${dancer.row}/${dancer.col}/${dancer.gap}`;
      const costume = worn.get(name) ?? dress(dancer);
      worn.set(name, costume);
      return costume;
    };
    const dress = ({ row, col, gap }: Dancer): Costume => {
      const own = rolls(dancerAt(row, col, gap ? 1 : 0), 14);
      const paper = chainPaper(row, gap);
      const night = lightness(paper) < 4.2;
      const others = Array.from({ length: brights.length + 2 }, (_, i) => hue(row + 1 + i + Math.floor(own[7] * 3)));
      const strong = (base: string, k: number, far = 110) => distinct(base, [...others.slice(k), ...others, pale, ink], far);
      const second = gap ? (night ? toned(look, others[0], single ? 0.2 : 0.3) : toned(look, others[0], single ? 0.76 : 0.82)) : single ? lerpColor(ink, pale, look.night ? 0.92 : 0.4) : strong(paper, 0);
      const main = own[8] < 0.62 ? paper : gap ? toned(look, others[1], night ? 0.22 : 0.88) : second;
      const lace = distinct(main, [night || !gap ? pale : others[2], pale, ink], 90);
      const skin = distinct(main, [pick(look.skins, own[2]), ...look.skins], 40);
      const hair = distinct(skin, [pick(look.hairs, own[3]), ...look.hairs, ink], 70);
      const head = gap ? headOf(row + 1) : headOf(row);
      return {
        paper,
        main,
        second: gap ? second : distinct(main, [paper, second, ...others], 70),
        trim: strong(main, 1),
        lace,
        skin,
        hair,
        shoe: distinct(paper, [own[9] < 0.5 ? ink : others[2], ink, pale], 90),
        legs: own[10] < 0.5 ? skin : distinct(main, [others[1], pale, ink], 90),
        crown: distinct(hair, [near(look, 46, 0.72), pale, ink], 90),
        cloth: CLOTHS[wrap(col * 3 + row * 5 + (gap ? 4 : 0), CLOTHS.length)],
        other: 'plain',
        roll: own,
        // The right side of a gap touches the right side of the dancer on its left
        up: gap ? [sideOf(row, 2 * col) === LIFTED, sideOf(row, 2 * col + 1) === LIFTED] : [sideOf(row, 2 * col) === LIFTED, sideOf(row, 2 * col - 1) === LIFTED],
        head,
      };
    };
    /** From the plane of a dancer to the plane of the cloth */
    const globally = ({ row, col, gap }: Dancer) => ([x, y]: Dot): Dot => (gap ? [offX + col + 0.5 - x, offY + row * PERIOD + LEAP - y] : [offX + col + x, offY + row * PERIOD + y]);
    const outline = (dancer: Dancer): Dot[] => {
      const { row, col, gap } = dancer;
      const sides = gap ? [sideOf(row, 2 * col), sideOf(row, 2 * col + 1)] : [sideOf(row, 2 * col), sideOf(row, 2 * col - 1)];
      const to = globally(dancer);
      const all = outlineOf(headOf(gap ? row + 1 : row), sides[0], sides[1]);
      return (unit < 130 ? all.filter((_, i) => i % 5 === 0 || i % 5 === 2) : all).map((point) => place(to(point)));
    };
    const trace = (points: readonly Dot[]) => {
      ctx.beginPath();
      for (const point of points) ctx.lineTo(...point);
      ctx.closePath();
    };
    /** A pen that stands on the hands of the dancer and hangs with the chain */
    const inside = (dancer: Dancer, draw: (pen: Pen) => void) => {
      const x = offX + dancer.col + (dancer.gap ? 0.5 : 0);
      ctx.save();
      ctx.transform(1, lean(x), 0, 1, x, offY + dancer.row * PERIOD + (dancer.gap ? LEAP : 0) + sway(x));
      if (dancer.gap) ctx.rotate(Math.PI);
      draw(new Pen(ctx, look, unit, 0));
      ctx.restore();
    };
    const faceOf = (roll: number): Face => {
      const calm: readonly Face[] = ['smile', 'smile', 'shut'];
      const wild: readonly Face[] = ['laugh', 'tongue', 'wink', 'oh', 'laugh'];
      return roll < mood * 0.9 ? wild[Math.floor((roll / Math.max(0.01, mood * 0.9)) * 4.99)] : calm[Math.floor(((roll - mood * 0.9) / Math.max(0.01, 1 - mood * 0.9)) * 2.99)];
    };

    const kindOf = ({ row, col, gap }: Dancer, { head, roll }: Costume) => (head === 1 && roll[1] < 0.5 ? 4 : wrap(col * 4 + row * 2 + (gap ? 5 : 0) + Math.floor(kindFirst * 9), 9));

    const draw = (dancer: Dancer) => {
      const costume = wardrobe(dancer);
      const { roll } = costume;
      const line = outline(dancer);
      if (!dancer.gap) {
        // The chain lies on the gaps and throws a small shade
        ctx.save();
        ctx.translate(0.012, 0.018);
        trace(line);
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = ink;
        ctx.fill();
        ctx.restore();
      }
      trace(line);
      ctx.fillStyle = costume.paper;
      ctx.fill();
      ctx.save();
      ctx.clip();
      const kind = kindOf(dancer, costume);
      inside(dancer, (pen) => {
        drawClothes(pen, costume, kind, patternPlay);
        drawFace(pen, costume, faceOf(roll[11]));
        // Folded and opened again: one half catches the light
        ctx.globalAlpha = dancer.gap ? 0.1 : 0.13;
        pen.flat(ink, 0, -FAR, 0.5, FAR * 2);
        ctx.globalAlpha = 1;
      });
      trace(line);
      ctx.strokeStyle = costume.paper;
      ctx.lineWidth = Math.max(0.036, 2 / unit);
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    };

    const packAt = (row: number, col: number) => wrap(col + row * 4 + Math.floor(packFirst * 11), 11) === 0;
    /** The right arm leaves a hole in the chain and goes to the head */
    const letGo = (dancer: Dancer, costume: Costume) => {
      const kind = kindOf(dancer, costume);
      const { up, head } = costume;
      const flank = FLANKS[up[0] ? LIFTED : 0];
      const armpit = flank.findIndex(([x, y], i) => i > 4 && y > flank[i - 1][1] && x < 0.22);
      const top = TOPS[head];
      const to = globally(dancer);
      trace([...top.slice(top.findIndex(([x, y]) => x > 0.2 && y > -0.42)), ...flank.slice(0, armpit)].map((point) => place(to(point))));
      ctx.fillStyle = lerpColor(bg, ink, look.night ? 0.3 : 0.16);
      ctx.fill();
      inside(dancer, (pen) => {
        const cloth = kind === 2 ? costume.second : kind === 3 ? costume.skin : kind === 7 ? costume.lace : costume.main;
        const arm: readonly Dot[] = [[0.14, -0.36], [0.33, -0.36], [0.35, -0.45], [0.15, -0.66]];
        ctx.globalAlpha = 0.28;
        pen.limb(ink, arm.map(([x, y]): Dot => [x + 0.012, y + (dancer.gap ? -0.018 : 0.018)]), [0.055, 0.052, 0.05, 0.036]);
        ctx.globalAlpha = 1;
        pen.limb(costume.paper, arm, [0.064, 0.062, 0.058, 0.046]);
        pen.limb(cloth, arm, [0.05, 0.047, 0.043, 0.03]);
        pen.limb(costume.skin, [[0.205, -0.6], [0.14, -0.668]], [0.03, 0.034]);
        for (const [x, y] of [[0.1, -0.69], [0.093, -0.665], [0.1, -0.64]] as const) pen.line(costume.skin, 0.018, [0.14, -0.668], [x, y]);
      });
    };

    /** Nothing is drawn for dancers outside the picture */
    const dancers: Dancer[] = [];
    for (const gap of [true, false]) for (let row = Math.floor((-halfY - offY) / PERIOD) - 1; row <= (halfY - offY) / PERIOD + 1.2; row++) for (let col = Math.floor(-halfX - offX) - 1; col <= halfX - offX + 1; col++) {
      const [x, y] = place(globally({ row, col, gap })([0, 0]));
      const [up, below] = gap ? [0.66, 0.74] : [0.74, 0.68];
      if (Math.abs(x) < halfX + 0.52 && y > -halfY - below && y < halfY + up) dancers.push({ row, col, gap });
    }
    for (const dancer of dancers) draw(dancer);
    // Joined hands
    for (const dancer of dancers) for (const side of [-0.5, 0.5]) {
      const [x, y] = place(globally(dancer)([side, 0]));
      ctx.fillStyle = wardrobe(dancer).skin;
      ctx.beginPath();
      ctx.ellipse(x + (dancer.gap ? side : -side) * 0.04, y + (dancer.gap ? -0.012 : 0.012), 0.028, 0.026, 0, 0, TAU);
      ctx.fill();
    }

    // Here and there one lets go to scratch
    const calmest = 0.05 + mood * 0.2;
    for (const dancer of dancers) {
      const { row, col } = dancer;
      const costume = wardrobe(dancer);
      if (costume.roll[12] < calmest && !packAt(row, col) && !packAt(row, col + 1) && !packAt(row, col - 1)) letGo(dancer, costume);
    }
    // The next chain waits, folded, for the scissors
    for (let row = Math.floor((-halfY - offY) / PERIOD) - 1; row <= (halfY - offY) / PERIOD + 1.2; row++) for (let col = Math.floor(-halfX - offX) - 2; col <= halfX - offX + 1; col++) {
      if (!packAt(row, col)) continue;
      const paper = chainPaper(row, false);
      inside({ row, col, gap: false }, (pen) => drawPack(pen, paper, look, lerpColor(pale, ink, 0.12), distinct(paper, [hue(row + 1), hue(row + 2), ink, pale], 120)));
    }
    ctx.restore();
  },
};
