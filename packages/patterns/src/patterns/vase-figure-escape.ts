import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vaseSize', label: 'Vase Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bandDesigns', label: 'Band Designs', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'escapes', label: 'Escapes', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

// ── Palette ─────────

/** Named tones of the palette. With a single foreground colour they are steps between ink and pale. */
interface Paint {
  by: (level: number) => string;
  /** The palette's colour closest to a hue, at a brightness; `mono` is the step for a single colour */
  hue: (hue: number, level: number, mono?: number) => string;
  line: string;
  white: string;
  cream: string;
  bright: string[];
}

function paintOf(look: Look): Paint {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const hue = (h: number, level: number, mono = level) => (single ? by(mono) : near(look, h, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  return {
    by,
    hue,
    line: lerpColor(ink, hue(20, 0.2), 0.3),
    white,
    cream: lerpColor(pale, hue(38, 0.84, 0.94), 0.5),
    bright: single ? [by(0.88), by(0.34), by(0.66), by(0.5), by(0.78), by(0.24)] : [hue(4, 0.52), hue(44, 0.68), hue(208, 0.42), hue(158, 0.46), hue(300, 0.44), hue(20, 0.7)],
  };
}
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];
type Stance = 'stand' | 'wave' | 'cheer' | 'hips' | 'reach' | 'up' | 'walk' | 'think' | 'seat' | 'floor' | 'climb' | 'shrug';

/** Common ways to stand, with the feet on y = 0. Who has a `seat` sits on y = 0 with the legs below. */
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.25, -0.98]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh', arms: [1, 1] },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.24, -0.98], [0.24, -0.98]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh', arms: [-1, 1] },
  hips: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.52], [0.1, -0.52]], feet: [[-0.09, 0], [0.09, 0]], face: 0 },
  reach: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.27, -0.76], [0.29, -0.68]], feet: [[-0.09, 0], [0.09, 0]] },
  up: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.99], [0.26, -0.94]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.2 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.17, -0.55], [-0.12, -0.5]], feet: [[-0.16, -0.02], [0.15, 0]] },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.12, -0.58], [0.1, -0.79]], feet: [[-0.07, 0], [0.07, 0]], nod: 0.1, mood: 'puff' },
  seat: { hip: [0, -0.05], neck: [0, -0.37], hands: [[0.24, -0.24], [0.26, -0.2]], feet: [[0.2, 0.2], [0.24, 0.2]] },
  floor: { hip: [0, -0.07], neck: [-0.03, -0.39], hands: [[0.2, -0.26], [0.24, -0.22]], feet: [[0.34, -0.03], [0.38, -0.03]] },
  climb: { hip: [0, -0.42], neck: [0.03, -0.74], hands: [[0.17, -0.94], [0.19, -0.78]], feet: [[0.14, -0.12], [0.1, 0.02]], nod: -0.15 },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.25, -0.64], [0.25, -0.64]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open' },
};// ── Vases, one unit high, standing on y = 0 ─────────

interface VaseShape {
  /** Right half from the lip to the foot: distance from the middle, height */
  half: readonly Dot[];
  /** Middle of the painted belly and half its width */
  belly: number;
  handles: readonly (readonly Dot[])[];
}
const VASES: readonly VaseShape[] = [
  // Amphora
  { half: [[0.17, -1], [0.18, -0.96], [0.11, -0.93], [0.11, -0.76], [0.25, -0.69], [0.34, -0.52], [0.28, -0.26], [0.12, -0.07], [0.17, -0.03], [0.17, 0]], belly: 0.31, handles: [[[0.1, -0.9], [0.27, -0.93], [0.3, -0.78], [0.25, -0.65]]] },
  // Krater with a wide mouth
  { half: [[0.41, -0.9], [0.42, -0.86], [0.35, -0.82], [0.33, -0.6], [0.32, -0.36], [0.2, -0.16], [0.09, -0.1], [0.19, -0.03], [0.19, 0]], belly: 0.32, handles: [[[0.3, -0.33], [0.46, -0.3], [0.46, -0.44], [0.4, -0.48]]] },
  // Jug with one handle
  { half: [[0.15, -0.98], [0.17, -0.94], [0.1, -0.9], [0.1, -0.76], [0.29, -0.62], [0.36, -0.42], [0.29, -0.16], [0.17, -0.05], [0.18, 0]], belly: 0.33, handles: [[[0.12, -0.92], [0.33, -0.98], [0.38, -0.78], [0.31, -0.58]]] },
  // Tall oil flask
  { half: [[0.13, -1.06], [0.14, -0.99], [0.06, -0.95], [0.06, -0.8], [0.26, -0.73], [0.29, -0.62], [0.27, -0.3], [0.2, -0.1], [0.1, -0.06], [0.18, -0.03], [0.18, 0]], belly: 0.27, handles: [[[0.06, -0.92], [0.2, -0.95], [0.21, -0.83], [0.18, -0.72]]] },
  // Round pot with a lid
  { half: [[0.05, -0.97], [0.04, -0.92], [0.2, -0.87], [0.23, -0.79], [0.2, -0.77], [0.34, -0.63], [0.39, -0.42], [0.31, -0.17], [0.16, -0.06], [0.2, 0]], belly: 0.36, handles: [] },
  // Water jar with side handles
  { half: [[0.18, -0.99], [0.19, -0.95], [0.1, -0.91], [0.12, -0.75], [0.32, -0.67], [0.35, -0.5], [0.24, -0.2], [0.13, -0.07], [0.19, -0.02], [0.19, 0]], belly: 0.31, handles: [[[0.32, -0.5], [0.47, -0.58], [0.47, -0.44], [0.31, -0.38]]] },
  // Bell
  { half: [[0.4, -0.86], [0.41, -0.82], [0.33, -0.76], [0.33, -0.5], [0.3, -0.3], [0.16, -0.15], [0.12, -0.09], [0.2, -0.04], [0.2, 0]], belly: 0.32, handles: [[[0.31, -0.62], [0.46, -0.7], [0.47, -0.6], [0.32, -0.5]]] },
  // Broad shoulder with loops on top
  { half: [[0.14, -0.9], [0.16, -0.86], [0.12, -0.82], [0.13, -0.77], [0.36, -0.66], [0.37, -0.5], [0.25, -0.2], [0.15, -0.06], [0.2, 0]], belly: 0.32, handles: [[[0.2, -0.72], [0.22, -0.9], [0.34, -0.86], [0.34, -0.66]]] },
];

/** A band of ornament; every step is as wide as the band is high */
function band(pen: Pen, design: number, y: number, h: number, wide: number, ground: string, tone: string) {
  pen.flat(ground, -wide, y, wide * 2, h);
  const n = Math.ceil(wide / h);
  for (let i = -n; i < n; i++) pen.at(i * h, y, h, (p) => {
    if (design === 0) p.stroke(tone, 0.13, (c) => {
      for (const [a, b] of [[0, 0.85], [0, 0.15], [0.78, 0.15], [0.78, 0.62], [0.4, 0.62], [0.4, 0.4]]) c.lineTo(a, b);
      c.moveTo(0, 0.85);
      c.lineTo(1, 0.85);
    });
    else if (design === 1) p.form(tone, (c) => {
      c.moveTo(0, 1);
      c.quadraticCurveTo(0.1, 0.1, 0.62, 0.12);
      c.quadraticCurveTo(0.98, 0.16, 0.86, 0.5);
      c.quadraticCurveTo(0.7, 0.3, 0.54, 0.5);
      c.quadraticCurveTo(0.46, 0.86, 1, 1);
      c.closePath();
    }, 0);
    else if (design === 2) p.facet(tone, [0, 0.95], [0.5, 0.05], [1, 0.95]);
    else if (design === 3) for (const s of [-1, 1]) p.disc(tone, 0.5, 0.5 + s * 0.22, 0.42, 0.15, s * -0.5);
    else if (design === 4) p.disc(tone, 0.5, 0.5, 0.28);
    else if (design === 5) {
      p.flat(tone, 0, 0, 0.5, 0.5);
      p.flat(tone, 0.5, 0.5, 0.5, 0.5);
    } else if (design === 6) p.flat(tone, 0.18, -0.1, 0.62, 0.95, 0.3);
    else p.line(tone, 0.2, [0, 0.8], [0.5, 0.2], [1, 0.8]);
  });
}

function vase(pen: Pen, { half, handles }: VaseShape, clay: string, tone: string, designs: readonly [number, number], oneHandle: boolean) {
  for (const s of oneHandle ? [1] : [-1, 1]) for (const points of handles) pen.limb(clay, points.map(([x, y]): Dot => [x * s, y]), [0.032, 0.032]);
  const outline = [...half, ...half.map(([x, y]): Dot => [-x, y]).reverse()];
  const smooth = (c: Ctx) => {
    c.moveTo(-half[0][0], half[0][1]);
    traceSmoothOn(c, half);
    traceSmoothOn(c, outline.slice(half.length));
    c.closePath();
  };
  pen.form(clay, smooth);
  pen.clip(smooth, () => {
    const foot = half[half.length - 3][1];
    pen.flat(tone, -0.5, half[0][1] - 0.02, 1, 0.055);
    band(pen, designs[0], -0.745, 0.085, 0.5, clay, tone);
    band(pen, designs[1], -0.235, 0.075, 0.5, tone, clay);
    for (let i = -5; i < 6; i++) pen.facet(tone, [i * 0.055, foot + 0.02], [i * 0.055 + 0.022, -0.13], [i * 0.055 + 0.044, foot + 0.02]);
    pen.facet(withAlpha(pen.look.pale, 0.16), [-0.4, -0.95], [-0.2, -0.95], [-0.23, 0], [-0.4, 0]);
  });
}
/** Goes on along a smooth line through the points */
function traceSmoothOn(ctx: Ctx, points: readonly Dot[]) {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  ctx.lineTo(...points[0]);
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 7, b[1] + (c[1] - a[1]) / 7, c[0] - (d[0] - b[0]) / 7, c[1] - (d[1] - b[1]) / 7, c[0], c[1]);
  }
}

// ── Painted figures: a silhouette with a contour and scratched lines ─────────

type Gear = 'none' | 'helmet' | 'wreath' | 'bun';
interface Figure {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  gear: Gear;
  long?: boolean;
  beard?: boolean;
  /** Drawn with the far hand, behind the body, and with the near hand */
  far?: (pen: Pen) => void;
  held?: (pen: Pen) => void;
}

/** One unit high, looks to the right, feet on y = 0 */
function figure(pen: Pen, { hip, neck, hands, feet, arms = [1, 1], legs = [-1, -1], gear, long = false, beard = false, far, held }: Figure, tone: string, cut: string) {
  const edge = 0.02;
  const limb = (points: readonly Dot[], widths: readonly number[]) => {
    pen.limb(cut, points, widths.map((w) => w + edge), 0);
    pen.limb(tone, points, widths, 0);
  };
  const shoulder: Dot = [neck[0] + (hip[0] - neck[0]) * 0.14, neck[1] + (hip[1] - neck[1]) * 0.14];
  const arm = (i: 0 | 1) => {
    limb([shoulder, elbow(shoulder, hands[i], 0.18, 0.18, arms[i]), hands[i]], [0.048, 0.036, 0.024]);
    pen.disc(tone, hands[i][0], hands[i][1], 0.034);
  };
  if (far) pen.at(hands[0][0], hands[0][1], 1, far);
  arm(0);
  for (const i of [0, 1] as const) {
    const knee = elbow(hip, feet[i], 0.24, 0.235, legs[i]);
    const shin = Math.atan2(feet[i][1] - knee[1], feet[i][0] - knee[0]) - Math.PI / 2;
    limb([hip, knee, feet[i]], [0.075, 0.054, 0.026]);
    pen.at(feet[i][0], feet[i][1], 1, (p) => p.facet(tone, [-0.034, -0.03], [0.026, -0.03], [0.12, 0.022], [-0.034, 0.026]), shin * 0.8);
  }
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const on = (a: number, b: number): Dot => [neck[0] + ux * a + uy * b * 2.8, neck[1] + uy * a - ux * b * 2.8];
  const cloth: Dot[] = long
    ? [on(0.02, 0.06), on(0.1, 0.12), on(0.6, 0.075), on(1.1, 0.11), [feet[1][0] + 0.09, -0.07], [feet[0][0] - 0.09, -0.07], on(1.1, -0.11), on(0.6, -0.075), on(0.1, -0.12), on(0.02, -0.06)]
    : [on(0.02, 0.06), on(0.1, 0.13), on(0.7, 0.075), on(1.42, 0.16), on(1.5, 0), on(1.42, -0.16), on(0.7, -0.075), on(0.1, -0.13), on(0.02, -0.06)];
  pen.stroke(cut, edge * 2, (c) => {
    for (const p of cloth) c.lineTo(...p);
    c.closePath();
  });
  pen.facet(tone, ...cloth);
  pen.line(cut, 0.026, on(0.72, 0.08), on(0.72, -0.08));
  for (const b of long ? [-0.05, 0, 0.05] : [-0.07, 0, 0.07]) pen.line(cut, 0.016, on(0.85, b * 0.6), on(long ? 1.5 : 1.32, b * 1.3));
  for (const b of [-0.05, 0.05]) pen.line(cut, 0.016, on(0.2, b * 1.4), on(0.62, b * 0.8));

  // The head in profile
  pen.at(neck[0] + 0.005, neck[1] - 0.1, 0.105, (p) => {
    const face = (c: Ctx) => {
      c.moveTo(-0.4, 1.1);
      c.lineTo(-0.5, 0.5);
      c.bezierCurveTo(-1.25, 0.2, -1, -1.1, 0.1, -1);
      c.quadraticCurveTo(0.62, -0.95, 0.68, -0.45);
      c.lineTo(1.12, 0.2);
      c.lineTo(0.82, 0.3);
      c.lineTo(0.84, 0.56);
      c.quadraticCurveTo(beard ? 1.05 : 0.6, beard ? 1.5 : 1, 0.2, 0.86);
      c.lineTo(0.3, 1.1);
      c.closePath();
    };
    p.form(tone, face, edge / 0.05, cut);
    p.facet(cut, [0.12, -0.2], [0.42, -0.4], [0.68, -0.16], [0.4, -0.04]);
    p.disc(tone, 0.42, -0.22, 0.11);
    p.line(cut, 0.12, [0.5, 0.56], [0.86, 0.5]);
    if (gear === 'helmet') {
      p.form(tone, (c) => {
        c.moveTo(0.78, -0.5);
        c.bezierCurveTo(0.6, -1.5, -1.15, -1.5, -1.1, 0.1);
        c.lineTo(-1, 0.72);
        c.lineTo(-0.5, 0.5);
        c.lineTo(-0.2, -0.36);
        c.closePath();
      }, 0.22, cut);
      p.stroke(cut, 0.86, (c) => c.ellipse(-0.14, -0.3, 1.35, 1.42, 0, Math.PI * 0.86, Math.PI * 1.78));
      p.stroke(tone, 0.54, (c) => c.ellipse(-0.14, -0.3, 1.35, 1.42, 0, Math.PI * 0.86, Math.PI * 1.78));
      for (let i = 0; i < 9; i++) p.line(cut, 0.12, [-0.14 + Math.cos(2.9 + i * 0.32) * 1.16, -0.3 + Math.sin(2.9 + i * 0.32) * 1.22], [-0.14 + Math.cos(2.9 + i * 0.32) * 1.5, -0.3 + Math.sin(2.9 + i * 0.32) * 1.58]);
    } else {
      p.stroke(cut, 0.14, (c) => {
        c.moveTo(0.5, -0.7);
        c.quadraticCurveTo(-0.1, -0.5, -0.24, 0.1);
        c.lineTo(-0.5, 0.42);
      });
      if (gear === 'bun') p.form(tone, (c) => c.arc(-1.12, -0.2, 0.46, 0, TAU), 0.2, cut);
      if (gear === 'wreath') for (let i = 0; i < 5; i++) p.disc(cut, -0.72 + i * 0.32, -0.34 - i * 0.12, 0.2, 0.09, -1.1 + (i % 2) * 1.2);
    }
  });
  if (held) pen.at(hands[1][0], hands[1][1], 1, held);
  arm(1);
}

/** Looks to the right, its back is at a height of 0.62 */
function horse(pen: Pen, tone: string, cut: string) {
  const parts: [readonly Dot[], readonly number[]][] = [
    [[[-0.36, -0.56], [-0.5, -0.5], [-0.52, -0.3], [-0.58, -0.16]], [0.04, 0.05, 0.05, 0.01]],
    [[[-0.24, -0.46], [-0.34, -0.26], [-0.3, -0.02]], [0.08, 0.036, 0.026]],
    [[[-0.2, -0.46], [-0.18, -0.24], [-0.22, -0.02]], [0.085, 0.036, 0.026]],
    [[[0.2, -0.44], [0.22, -0.22], [0.2, -0.02]], [0.07, 0.034, 0.026]],
    [[[0.24, -0.46], [0.42, -0.36], [0.36, -0.2]], [0.07, 0.036, 0.026]],
    [[[-0.24, -0.52], [0, -0.5], [0.22, -0.54]], [0.125, 0.105, 0.125]],
    [[[0.22, -0.56], [0.34, -0.76], [0.38, -0.9]], [0.12, 0.085, 0.065]],
    [[[0.36, -0.9], [0.48, -0.82], [0.58, -0.72]], [0.08, 0.06, 0.042]],
  ];
  for (const [points, widths] of parts) pen.limb(cut, points, widths.map((w) => w + 0.02), 0);
  pen.facet(cut, [0.3, -0.92], [0.33, -1.1], [0.43, -0.93]);
  for (const [points, widths] of parts) pen.limb(tone, points, widths, 0);
  pen.facet(tone, [0.32, -0.94], [0.34, -1.05], [0.41, -0.95]);
  for (let i = 0; i < 6; i++) pen.limb(cut, [[0.32 - i * 0.036, -0.95 + i * 0.07], [0.24 - i * 0.036, -0.9 + i * 0.075]], [0.022, 0.012], 0);
  pen.disc(cut, 0.42, -0.88, 0.022);
  pen.curve(cut, 0.018, [[0.52, -0.82], [0.46, -0.76], [0.46, -0.66]]);
  pen.curve(cut, 0.018, [[0.12, -0.62], [0.16, -0.5], [0.12, -0.42]]);
  pen.curve(cut, 0.018, [[-0.16, -0.6], [-0.1, -0.48], [-0.16, -0.38]]);
}

const spear = (tone: string, cut: string, lean = 0) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.line(cut, 0.052, [0, 0.46], [0, -0.42]);
  p.line(tone, 0.024, [0, 0.46], [0, -0.42]);
  p.facet(cut, [0, -0.62], [0.058, -0.45], [0, -0.36], [-0.058, -0.45]);
  p.facet(tone, [0, -0.58], [0.036, -0.45], [0, -0.39], [-0.036, -0.45]);
}, lean);
const shield = (tone: string, cut: string, sign: number) => (pen: Pen) => {
  pen.disc(cut, 0, 0, 0.22);
  pen.disc(tone, 0, 0, 0.198);
  pen.arc(cut, 0.02, 0, 0, 0.158, 0, TAU);
  if (sign === 0) for (let i = 0; i < 6; i++) pen.disc(cut, ...polar(0.075, i * 1.047), 0.05, 0.022, i * 1.047);
  else if (sign === 1) {
    pen.disc(cut, 0.01, 0, 0.1, 0.05);
    pen.facet(cut, [-0.06, 0], [-0.13, -0.05], [-0.13, 0.05]);
  } else for (const r of [0.1, 0.045]) pen.arc(cut, 0.03, 0, 0, r, 0, TAU);
};

// scheme-mode: semantic — bg tints the wall, foregrounds for clay, glaze and the shelf
export const vaseFigureEscape: PatternGenerator = {
  name: 'vase-figure-escape',
  displayName: 'Vase Figure Escape',
  description:
    'The painted figures have had enough of the pot: a runner has jumped to the next vase, a horse waits for its rider on the shelf, a guard paints himself a door, and one warrior carries his own frame under his arm.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const vaseSize = getParam(options, paramDefs, 'vaseSize');
    const bandDesigns = Math.round(getParam(options, paramDefs, 'bandDesigns'));
    const escapes = getParam(options, paramDefs, 'escapes');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { by, hue, cream } = paintOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 86);
    const [slideX, slideY, firstStory, firstVase, firstBand, shadeRoll] = rolls(forkRand(rand), 6);
    const at = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.14, 1.25];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.6 + 0.5];

    const glaze = lerpColor(ink, hue(14, 0.18, 0.02), 0.35);
    const red = hue(16, 0.54, 0.62);
    const walls = night ? [hue(200, 0.34, 0.28), hue(30, 0.36, 0.34)] : shadeRoll < 0.5 ? [cream, hue(195, 0.78, 0.84)] : [hue(38, 0.84, 0.88), hue(100, 0.78, 0.8)];
    if (single) walls.splice(0, 2, ...(night ? [by(0.26), by(0.34)] : [by(0.94), by(0.84)]));
    const plank = night ? hue(24, 0.46, 0.44) : hue(24, 0.4, 0.4);
    const eight = (n: number) => Math.floor((wrap(n, 8) * bandDesigns) / 8);
    const nap = (a: number, b: number) => wrap(a + b, 2);

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY + 0.2; row++) {
      const y = row * down + offY;
      const wall = walls[wrap(row, 2)];
      pen.flat(wall, -halfX - 0.1, y - down + 0.1, halfX * 2 + 0.2, down);
      pen.box(plank, -halfX - 0.2, y, halfX * 2 + 0.4, 0.13);
      pen.at(offX, 0, 1, (p) => band(p, 0, y + 0.02, 0.09, halfX + 1.2, plank, night ? glaze : cream));
      pen.flat(withAlpha(ink, 0.16), -halfX - 0.1, y + 0.136, halfX * 2 + 0.2, 0.05);
    }

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY + 0.2; row++) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const spot = (col: number) => {
        const own = rolls(at(row, col), 5);
        const story = wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
        const key = col + row * 3 + Math.floor(firstVase * 8) + 80;
        const isRed = nap(col, row) === 1;
        return { own, story, key, shape: from(VASES, key * 3), clay: isRed ? red : glaze, tone: isRed ? glaze : red, out: own[0] < escapes, x: col * across + shift, size: 1.06 * vaseSize };
      };

      for (let col = cols[0]; col <= cols[1]; col++) {
        const { own, story, key, shape, clay, tone, out, x, size } = spot(col);
        const oneHandle = [2, 3].includes(wrap(key * 3, 8));
        const place = (draw: (p: Pen) => void) => pen.at(x, y, size, draw, 0, false, 0.013);
        if (story === 5 && out) place((p) => {
          // Somebody looks over the rim
          const rim = shape.half[0][1];
          p.at(0, rim + 0.15, 0.6, (q) => figure(q, { hip: [0, 0.1], neck: [0, -0.28], hands: [[-0.17, -0.36], [0.17, -0.4]], feet: [[-0.05, 0.4], [0.05, 0.4]], gear: 'wreath', arms: [-1, 1] }, tone === red ? red : glaze, tone === red ? glaze : red));
        });
        place((p) => vase(p, shape, clay, tone, [eight(key * 5 + Math.floor(firstBand * 8)), eight(key * 3 + 3 + Math.floor(firstBand * 8))], oneHandle));
        // Who is still in the picture
        place((p) => p.at(0, -0.245, 0.45, (q) => {
          if (story === 0 && out) {
            // Only the outline of the runner is left
            const gap: Dot[] = [[0, -1.04], [0.1, -0.94], [0.06, -0.8], [0.36, -0.72], [0.36, -0.6], [0.11, -0.62], [0.13, -0.44], [0.36, -0.26], [0.32, 0], [0.21, 0], [0.22, -0.2], [0, -0.32], [-0.13, -0.14], [-0.36, -0.03], [-0.4, -0.13], [-0.22, -0.26], [-0.13, -0.5], [-0.14, -0.6], [-0.3, -0.42], [-0.39, -0.48], [-0.16, -0.8], [-0.06, -0.8], [-0.1, -0.94]];
            q.blob(withAlpha(tone, 0.28), gap, 0);
            q.stroke(tone, 0.026, (c) => {
              c.setLineDash([0.06, 0.055]);
              traceSmooth(c, gap);
            });
            q.ctx.setLineDash([]);
          } else if (story === 2) {
            // A door with a guard who paints it
            q.flat(tone, 0.08, -0.98, 0.5, 1);
            q.flat(clay, 0.15, -0.9, 0.36, 0.9);
            for (const h of [-0.84, -0.42]) q.flat(tone, 0.2, h, 0.26, 0.34);
            q.disc(clay, 0.24, -0.42, 0.03);
            figure(q, { ...STANCES.reach, hands: [[-0.42, -0.42], [0.06, -0.7]], gear: 'helmet', far: spear(tone, clay), held: (h) => {
              h.line(clay, 0.05, [-0.06, 0.05], [0.09, -0.07]);
              h.disc(tone, 0.1, -0.08, 0.045, 0.03, -0.7);
            }, hip: [-0.26, -0.46], neck: [-0.26, -0.78], feet: [[-0.34, 0], [-0.16, 0]] }, tone, clay);
          } else if (story === 1 && out) {
            // The rider climbs down
            figure(q, { hip: [0.42, -0.42], neck: [0.3, -0.74], hands: [[0.08, -0.86], [0.14, -0.62]], feet: [[0.62, -0.04], [0.82, -0.22]], gear: 'wreath', arms: [-1, -1], legs: [-1, -1] }, tone, clay);
          } else {
            const pose = Math.floor(own[1] * 4);
            const base = { gear: from(['helmet', 'wreath', 'bun', 'helmet'] as const, pose), long: pose === 2, beard: own[2] < 0.5 && pose !== 2 };
            if (pose === 0) figure(q, { ...base, hip: [-0.02, -0.45], neck: [0.05, -0.77], hands: [[0.24, -0.6], [-0.2, -0.76]], feet: [[-0.28, 0], [0.25, 0]], far: shield(tone, clay, key % 3), held: spear(tone, clay, 1.25) }, tone, clay);
            else if (pose === 1) {
              // Plays the lyre for nobody
              figure(q, { ...base, hip: [0, -0.46], neck: [0, -0.78], hands: [[0.27, -0.62], [0.2, -0.5]], feet: [[-0.1, 0], [0.12, 0]], far: (h) => {
                for (const s of [-1, 1]) h.curve(tone, 0.04, [[s * 0.05, 0.12], [s * 0.14, -0.04], [s * 0.09, -0.24]]);
                h.line(tone, 0.034, [-0.12, -0.2], [0.12, -0.2]);
                h.disc(tone, 0, 0.12, 0.1, 0.07);
                for (const s of [-1, 0, 1]) h.line(tone, 0.012, [s * 0.03, -0.2], [s * 0.03, 0.1]);
              } }, tone, clay);
            } else if (pose === 2) figure(q, { ...base, hip: [0, -0.46], neck: [0, -0.78], hands: [[0.12, -1.02], [0.26, -0.66]], feet: [[-0.06, 0], [0.1, 0]], arms: [-1, 1], held: (h) => {
              // A flower for the way
              h.line(tone, 0.02, [0, 0.05], [0.05, -0.13]);
              for (let i = 0; i < 5; i++) h.disc(tone, ...polar(0.045, i * 1.257, 0.055, -0.16), 0.03);
            } }, tone, clay);
            else figure(q, { ...base, ...STANCES.walk, neck: [0.04, -0.77], hands: [[0.3, -0.72], [-0.12, -0.52]], held: shield(tone, clay, key % 3) }, tone, clay);
          }
        }));
      }

      // ── On the shelf between two vases ─────────
      for (let col = cols[0]; col < cols[1]; col++) {
        const { own, story, key, clay, out, x } = spot(col);
        if (!out) continue;
        const [color, cut] = clay === glaze ? [glaze, night ? cream : red] : [night ? red : glaze, night ? glaze : cream];
        const [mx, big] = [x + across / 2, 0.62];
        if (story === 0) {
          // From one belly to the next
          pen.at(mx - 0.02, y - 0.12, 0.76, (p) => figure(p, { hip: [-0.02, -0.46], neck: [0.07, -0.77], hands: [[0.35, -0.86], [-0.22, -0.6]], feet: [[-0.42, -0.3], [0.42, -0.34]], legs: [1, -1], arms: [1, 1], gear: 'wreath' }, red === clay ? red : glaze, red === clay ? glaze : red));
          for (const [dx, dy] of [[-0.3, -0.7], [-0.36, -0.58], [-0.34, -0.46]]) pen.line(night ? cream : glaze, 0.018, [mx + dx, y + dy], [mx + dx + 0.13, y + dy]);
        } else if (story === 1) pen.at(mx + 0.1, y, 0.62, (p) => horse(p, color, cut), 0, true);
        else if (story === 3) pen.at(mx, y, big, (p) => {
          // His frame goes with him
          const frame = (q: Pen) => q.at(-0.03, 0.02, 1, (f) => {
            f.ctx.beginPath();
            f.ctx.rect(-0.35, -0.3, 0.7, 0.58);
            f.ctx.rect(-0.24, -0.19, 0.48, 0.36);
            f.ctx.save();
            f.ctx.clip('evenodd');
            f.flat(cut, -0.4, -0.4, 0.8, 0.8);
            band(f, 0, -0.3, 0.11, 0.4, cut, color);
            band(f, 0, 0.17, 0.11, 0.4, cut, color);
            f.at(0, 0, 1, (g) => {
              band(g, 0, -0.35, 0.11, 0.4, cut, color);
              band(g, 0, 0.24, 0.11, 0.4, cut, color);
            }, Math.PI / 2);
            f.ctx.restore();
            f.stroke(color, 0.02, (c) => {
              c.rect(-0.35, -0.3, 0.7, 0.58);
              c.rect(-0.24, -0.19, 0.48, 0.36);
            });
          }, 0.1);
          figure(p, { ...STANCES.walk, hands: [[0.28, -0.7], [-0.04, -0.5]], gear: 'helmet', beard: true, far: spear(color, cut), held: frame }, color, cut);
        });
        else if (story === 4) pen.at(mx, y, big, (p) => {
          // Sits on the edge and enjoys the view
          figure(p, { hip: [-0.06, -0.08], neck: [-0.1, -0.42], hands: [[-0.26, -0.02], [0.18, -0.62]], feet: [[0.13, 0.3], [0.24, 0.26]], arms: [1, -1], legs: [-1, -1], gear: 'bun', held: (h) => h.at(0, 0, 1, (c) => {
            c.disc(cut, 0.02, -0.07, 0.11, 0.05);
            c.disc(color, 0.02, -0.07, 0.09, 0.035);
          }) }, color, cut);
        });
        else if (story === 2) pen.at(mx, y, big, (p) => {
          // The paint for the door
          p.poly(cut, [[-0.16, -0.24], [0.16, -0.24], [0.13, 0], [-0.13, 0]]);
          p.disc(color, 0, -0.24, 0.16, 0.05);
          p.arc(color, 0.02, 0, -0.24, 0.17, Math.PI, TAU);
          p.line(color, 0.03, [0.03, -0.24], [0.16, -0.56]);
        });
        else if (story === 5) pen.at(mx, y, big, (p) => figure(p, { ...STANCES.up, hands: [[0.2, -0.94], [0.3, -0.84]], gear: 'bun', long: true, arms: [-1, 1] }, color, cut));
        else pen.at(mx, y, big, (p) => figure(p, { hip: [-0.04, -0.42], neck: [0.1, -0.7], hands: [[0.3, -0.56], [0.26, -0.42]], feet: [[-0.22, 0], [0.18, 0]], gear: own[3] < 0.5 ? 'helmet' : 'wreath', far: shield(color, cut, key % 3) }, color, cut));
      }
    }
    ctx.restore();
  },
};
