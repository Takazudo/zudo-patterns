import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bodySize', label: 'Body Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'armDepth', label: 'Arm Depth', min: 1, max: 3, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'activities', label: 'Activities', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Outline of a part of the ribbon, between two places across it */
function traceRibbon(c: Ctx, { at }: Ribbon, from: number, to: number, low = -1, high = 1, step = 0.07) {
  const count = Math.max(1, Math.ceil((to - from) / step));
  for (let i = 0; i <= count; i++) c.lineTo(...at(mix(from, to, i / count), high));
  for (let i = count; i >= 0; i--) c.lineTo(...at(mix(from, to, i / count), low));
  c.closePath();
}

const SKINS = 9;

/** Marks on a long body, all in one direction of its middle line. Call inside a clip or on top of the filled body. */
function paintSkin(pen: Pen, ribbon: Ribbon, design: number, [mark, extra]: readonly [string, string], from: number, to: number, size: number) {
  const { at } = ribbon;
  const { ctx } = pen;
  const cells = (color: string, trace: (s: number, i: number) => void, shift = 0) => {
    ctx.beginPath();
    for (let i = Math.floor(from / size); i * size < to; i++) {
      const s = (i + shift) * size;
      if (s >= from - size * 0.01 && s + size <= to + size) trace(s, i);
    }
    ctx.fillStyle = color;
    ctx.fill();
  };
  const poly = (...points: Dot[]) => {
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
  };
  const round = (s: number, v: number, r: number) => {
    const [x, y] = at(s, v);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  if (design === 0) {
    cells(mark, (s) => poly(at(s, -1), at(s + size * 0.5, -1), at(s + size * 0.5, 1), at(s, 1)));
    cells(extra, (s) => poly(at(s + size * 0.7, -1), at(s + size * 0.82, -1), at(s + size * 0.82, 1), at(s + size * 0.7, 1)));
  } else if (design === 1) {
    cells(mark, (s) => poly(at(s, 0.1), at(s + size / 2, -0.72), at(s + size, 0.1), at(s + size / 2, 0.92)));
    cells(extra, (s) => poly(at(s + size * 0.26, 0.1), at(s + size / 2, -0.3), at(s + size * 0.74, 0.1), at(s + size / 2, 0.5)));
  } else if (design === 2) {
    for (const [k, color] of [mark, extra, mark].entries()) cells(color, (s) => {
      const [a, b, c] = [at(s, 1 - k * 0.6), at(s + size / 2, 0.1 - k * 0.6), at(s + size, 1 - k * 0.6)];
      ctx.moveTo(...a);
      ctx.quadraticCurveTo(...b, ...c);
      ctx.closePath();
    }, k % 2 ? 0.5 : 0);
  } else if (design === 3) {
    cells(mark, (s) => poly(at(s, 0.7), at(s + size / 2, -0.1), at(s + size, 0.7), at(s + size, 0.2), at(s + size / 2, -0.6), at(s, 0.2)));
    cells(extra, (s) => poly(at(s + size * 0.2, 1), at(s + size / 2, 0.5), at(s + size * 0.8, 1)));
  } else if (design === 4) {
    cells(mark, (s) => round(s + size / 2, 0.4, size * 0.23));
    cells(extra, (s) => round(s + size / 2, -0.3, size * 0.15), 0.5);
  } else if (design === 5) {
    cells(mark, (s) => poly(at(s, 1), at(s + size * 0.5, 0), at(s, -1), at(s + size * 0.45, -1), at(s + size * 0.95, 0), at(s + size * 0.45, 1)));
  } else if (design === 6) {
    for (const [low, high, color] of [[0.42, 0.72, mark], [-0.12, 0.14, extra], [-0.62, -0.4, mark]] as const) {
      ctx.beginPath();
      traceRibbon(ctx, ribbon, from, to, low, high);
      ctx.fillStyle = color;
      ctx.fill();
    }
  } else if (design === 7) {
    cells(mark, (s, i) => {
      const half = size / 2;
      for (const k of [0, 1, 2, 3]) {
        const x = s + ((k + i) % 2 ? 0 : 0) + (k % 2 ? half : 0);
        poly(at(x, 1 - k * 0.5), at(x + half, 1 - k * 0.5), at(x + half, 0.5 - k * 0.5), at(x, 0.5 - k * 0.5));
      }
    });
  } else {
    cells(mark, (s) => {
      const [x, y] = at(s + size / 2, 0.15);
      for (let k = 0; k < 5; k++) {
        const [a, b] = polar(size * 0.17, k * 1.257, x, y);
        ctx.moveTo(a + size * 0.13, b);
        ctx.arc(a, b, size * 0.13, 0, TAU);
      }
    });
    cells(extra, (s) => round(s + size / 2, 0.15, size * 0.11));
  }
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

const ACROSS = 6.5;
const DOWN = 5.3;
/** From the middle of a large one to the small ones at its arms */
const REACH = 2.28;
const SMALL = 0.42;
const ARMS = 8;
const TWIGS = 6;

interface Sea {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  paints: readonly string[];
}
/** Base, mark and second mark of a skin */
type Skin = readonly [string, string, string];
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'cross';

/** Head and face of an octopus with a body about one wide */
function octopus(pen: Pen, { look, line, red }: Sea, [base, mark, extra]: Skin, design: number, mood: Mood, gaze: number, plain: boolean) {
  const head: Dot[] = [[0, -0.86], [0.4, -0.74], [0.56, -0.34], [0.4, 0.06], [0.46, 0.28], [0.2, 0.42], [-0.2, 0.42], [-0.46, 0.28], [-0.4, 0.06], [-0.56, -0.34], [-0.4, -0.74]];
  const shape = (c: Ctx) => traceSmooth(c, head);
  pen.form(base, shape);
  if (!plain) pen.clip(shape, () => {
    // The same marks as on the arms, over the crown
    if (design === 0 || design === 7) for (let i = 0; i < 4; i++) pen.arc(i % 2 ? extra : mark, 0.07, 0, 0.1, 0.62 + i * 0.13, Math.PI, TAU);
    else if (design === 1) for (const x of [-0.42, -0.14, 0.14, 0.42]) {
      pen.facet(mark, [x, -0.82], [x + 0.13, -0.64], [x, -0.46], [x - 0.13, -0.64]);
      pen.facet(extra, [x, -0.72], [x + 0.06, -0.64], [x, -0.56], [x - 0.06, -0.64]);
    } else if (design === 2) for (let k = 0; k < 3; k++) for (let i = -3; i <= 3; i++) pen.ball(k % 2 ? extra : mark, i * 0.2 + (k % 2) * 0.1, -0.86 + k * 0.13, 0.1, 0.12, 0, 0.012);
    else if (design === 3 || design === 5) for (const y of [-0.74, -0.56]) pen.line(y < -0.6 ? mark : extra, 0.08, ...Array.from({ length: 9 }, (_, i): Dot => [-0.6 + i * 0.15, y + (i % 2 ? 0.07 : -0.07)]));
    else if (design === 4) for (const [x, y, r] of [[-0.3, -0.62, 0.1], [0.02, -0.72, 0.11], [0.32, -0.58, 0.09], [-0.12, -0.5, 0.055], [0.18, -0.46, 0.05], [-0.46, -0.36, 0.06], [0.48, -0.32, 0.06]]) pen.disc(r > 0.08 ? mark : extra, x, y, r);
    else if (design === 6) for (const x of [-0.42, -0.21, 0, 0.21, 0.42]) pen.limb(x % 0.42 ? extra : mark, [[x * 0.6, -0.9], [x, -0.5]], [0.05, 0.03], 0);
    else for (const [x, y] of [[-0.28, -0.6], [0.06, -0.68], [0.36, -0.52]]) {
      for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.065, k * 1.257, x, y), 0.05);
      pen.disc(extra, x, y, 0.04);
    }
  });
  const spots: Dot[] = [[-0.18, -0.2], [0.18, -0.2]];
  const dark = distinct(base, [line, look.pale], 90);
  if (mood === 'shut' || mood === 'laugh') for (const [x, y] of spots) pen.arc(dark, 0.05, x, y + (mood === 'laugh' ? 0.04 : -0.03), 0.09, mood === 'laugh' ? Math.PI : 0.1, mood === 'laugh' ? TAU : Math.PI - 0.1);
  else eyes(pen, spots, 0.135, look, [gaze * 0.36, 0.1], deep(look, base, 0.25), mood === 'cross' ? 0.4 : 0);
  for (const s of [-1, 1]) pen.disc(lerpColor(base, red, 0.45), s * 0.33, 0.0, 0.07, 0.045);
  if (mood === 'open') pen.disc(dark, 0, 0.12, 0.06, 0.075);
  else if (mood === 'laugh') pen.form(dark, (c) => {
    c.moveTo(-0.13, 0.04);
    c.quadraticCurveTo(0, 0.08, 0.13, 0.04);
    c.quadraticCurveTo(0, 0.32, -0.13, 0.04);
  }, 0);
  else if (mood === 'cross') pen.arc(dark, 0.04, 0, 0.2, 0.09, Math.PI * 1.15, Math.PI * 1.85);
  else pen.arc(dark, 0.04, 0, 0.0, 0.12, 0.2 * Math.PI, 0.8 * Math.PI);
}

type Thing = (pen: Pen, sea: Sea) => void;
/** What a small one holds beside itself. About one large, held at (0, 0). */
const THINGS: readonly Thing[] = [
  // Cards
  (pen, { white, red, line }) => {
    for (const i of [-1, 0, 1]) pen.at(0, 0, 1, (p) => {
      p.box(white, -0.2, -0.78, 0.4, 0.62, 0.05);
      if (i % 2) p.facet(red, [0, -0.62], [0.1, -0.47], [0, -0.32], [-0.1, -0.47]);
      else p.disc(line, 0, -0.47, 0.09);
    }, i * 0.42);
  },
  // A compass for the way north
  (pen, { gold, white, red, line }) => {
    pen.ball(gold, 0, -0.42, 0.42);
    pen.ball(white, 0, -0.42, 0.31);
    pen.facet(red, [0, -0.68], [0.08, -0.42], [-0.08, -0.42]);
    pen.facet(line, [0, -0.16], [0.08, -0.42], [-0.08, -0.42]);
  },
  // Tea
  (pen, { white, paints, gold }) => {
    pen.form(white, (c) => {
      c.moveTo(-0.34, -0.5);
      c.lineTo(0.34, -0.5);
      c.quadraticCurveTo(0.3, 0, 0, 0);
      c.quadraticCurveTo(-0.3, 0, -0.34, -0.5);
    });
    pen.stroke(white, 0.09, (c) => c.arc(0.38, -0.32, 0.13, -1.4, 1.5));
    pen.line(paints[2], 0.07, [-0.3, -0.34], [0.3, -0.34]);
    pen.curve(gold, 0.05, [[-0.06, -0.62], [0.04, -0.74], [-0.06, -0.86], [0.04, -1.0]]);
  },
  // A flag
  (pen, { gold, red, white }) => {
    pen.line(gold, 0.08, [0, 0.1], [0, -1.05]);
    pen.poly(red, [[0.02, -1.05], [0.72, -0.9], [0.56, -0.7], [0.72, -0.48], [0.02, -0.5]]);
    pen.disc(white, 0.28, -0.75, 0.11);
  },
  // A book
  (pen, { white, paints, line }) => {
    pen.poly(paints[0], [[-0.52, -0.62], [0, -0.5], [0.52, -0.62], [0.52, -0.06], [0, 0.06], [-0.52, -0.06]]);
    pen.poly(white, [[-0.44, -0.64], [0, -0.54], [0, -0.02], [-0.44, -0.12]]);
    pen.poly(white, [[0.44, -0.64], [0, -0.54], [0, -0.02], [0.44, -0.12]]);
    for (const y of [-0.46, -0.32, -0.2]) for (const s of [-1, 1]) pen.line(lerpColor(line, white, 0.4), 0.03, [s * 0.36, y - 0.04], [s * 0.1, y + 0.02]);
  },
  // Trumpet
  (pen, { gold, line }) => {
    pen.poly(gold, [[-0.1, -0.14], [0.36, -0.34], [0.78, -0.76], [0.94, -0.36], [0.46, -0.16], [-0.06, 0.0]]);
    pen.disc(lerpColor(gold, line, 0.5), 0.87, -0.56, 0.08, 0.2, -0.38);
  },
  // Paint
  (pen, { paints, white, gold }) => {
    pen.line(gold, 0.08, [0, 0.1], [0.1, -0.66]);
    pen.blob(paints[3], [[0.02, -0.66], [0.02, -0.86], [0.16, -1.08], [0.24, -0.86], [0.2, -0.64]]);
    pen.blob(white, [[-0.6, -0.3], [-0.3, -0.62], [-0.06, -0.4], [-0.16, -0.06], [-0.5, -0.02]]);
    for (const [i, [x, y]] of [[-0.42, -0.34], [-0.26, -0.46], [-0.24, -0.2]].entries()) pen.disc(paints[i], x, y, 0.07);
  },
  // An umbrella, for the sea is wet
  (pen, { paints, gold, line }) => {
    pen.line(line, 0.06, [0, 0.1], [0, -0.7]);
    for (const k of [0, 1, 2, 3]) pen.form(k % 2 ? gold : paints[4], (c) => {
      const [a, b] = [-0.68 + k * 0.34, -0.34 + k * 0.34];
      c.moveTo(a, -0.6);
      c.quadraticCurveTo(a * 0.7, -1.02, 0, -1.1);
      c.quadraticCurveTo(b * 0.7, -1.02, b, -0.6);
      c.quadraticCurveTo((a + b) / 2, -0.72, a, -0.6);
    });
  },
];

// scheme-mode: semantic — bg tints the water, foregrounds for skins and small things
export const octopusArmOctopuses: PatternGenerator = {
  name: 'octopus-arm-octopuses',
  displayName: 'Octopus Arm Octopuses',
  description:
    'At the end of each arm there is a smaller octopus, and each has an opinion. The left ones want to swim north, one plays cards against his own shoulder, one has an umbrella, and the smallest hold hands.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bodySize = getParam(options, paramDefs, 'bodySize');
    const depth = getParam(options, paramDefs, 'armDepth');
    const activities = getParam(options, paramDefs, 'activities');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const paints = paintsOf(tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.162 * bodySize, 38);
    const [slideX, slideY, turnSkin, turnThing, turnColor] = rolls(forkRand(rand), 5);
    const skinDeck = deckOf(rand, SKINS);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);

    const line = lerpColor(ink, tone(225, 0.12, 0.04), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const sea: Sea = { look, line, white, gold: tone(44, 0.72, 0.86), red: tone(4, 0.5, 0.5), paints };
    const waters = night ? [tone(214, 0.12, 0.08), tone(212, 0.18, 0.13), tone(208, 0.24, 0.18)] : [tone(208, 0.3, 0.24), tone(206, 0.36, 0.3), tone(203, 0.43, 0.37)];
    const bodies = [tone(6, 0.56, 0.62), tone(44, 0.72, 0.84), tone(160, 0.56, 0.54), tone(295, 0.58, 0.7), tone(22, 0.68, 0.76), tone(200, 0.72, 0.9)];

    // Calm bands of water
    pen.flat(waters[1], -hx, -hy, hx * 2, hy * 2);
    const [offX, offY] = [(slideX - 0.5) * ACROSS * 0.8, (slideY - 0.5) * DOWN * 0.7];
    for (const j of repeats(offY, 1.5, hy, 1.6)) {
      const y = offY + j * 1.5;
      pen.form(waters[wrap(j, 3)], (c) => {
        c.moveTo(-hx - 1, y + 1.7);
        for (let i = Math.floor(-hx) - 1; i <= hx + 2; i++) c.lineTo(i, y + Math.sin(i * 0.9 + j * 2) * 0.13);
        c.lineTo(hx + 2, y + 1.7);
        c.closePath();
      }, 0);
    }
    for (const j of repeats(0, 1.1, hy, 1)) for (const i of repeats(0, 1.3, hx, 1)) {
      const mine = rolls(placeAt(i, j, 900), 4);
      if (mine[0] < 0.45) pen.stroke(withAlpha(white, 0.5), 0.035, (c) => c.arc((i + mine[1]) * 1.3, (j + mine[2]) * 1.1, 0.05 + mine[3] * 0.09, 0, TAU));
    }

    /** An arm from the middle of a body to a place outside, thick at the start, with a swing to one side */
    const armOf = (p: Pen, to: Dot, swing: number, thick: number, thin: number, skin: Skin, design: number, size: number) => {
      const far = Math.hypot(...to);
      const [dx, dy] = [to[0] / far, to[1] / far];
      const at = (t: number, off: number): Dot => [to[0] * t - dy * off * swing, to[1] * t + dx * off * swing + 0.2 * (1 - t) * (far > 1 ? 1 : 0.5)];
      const arm = ribbonOf([at(0.08, 0), at(0.3, far * 0.1), at(0.56, far * 0.19), at(0.8, far * 0.1), at(1, 0)], [thick, thick * 0.86, mix(thick, thin, 0.55), mix(thick, thin, 0.85), thin], 0.05);
      const shape = (c: Ctx) => traceRibbon(c, arm, 0, arm.length, -1, 1, p.pixel > 90 ? 0.08 : 0.16);
      p.form(skin[0], shape);
      if (p.pixel * size < 4) return;
      p.clip(shape, () => {
        paintSkin(p, arm, design, [skin[1], skin[2]], 0, arm.length, size);
        p.form(lerpColor(skin[0], white, 0.62), (c) => traceRibbon(c, arm, 0, arm.length, swing > 0 ? 0.55 : -1.1, swing > 0 ? 1.1 : -0.55, 0.16), 0);
      });
    };
    const skinOf = (k: number): Skin => {
      const base = bodies[wrap(k, 6)];
      return [base, distinct(base, [bodies[wrap(k + 2, 6)], white, line], 100), distinct(base, [line, white], 100)];
    };

    for (const row of repeats(offY, DOWN, hy, 3.6)) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (const col of repeats(shift, ACROSS, hx, 3.6)) {
        const [x0, y0] = [shift + col * ACROSS, offY + row * DOWN];
        const id = col * 2 + row * 3;
        const design = skinDeck[wrap(id + Math.floor(turnSkin * 9), SKINS)];
        const skin = skinOf(id + Math.floor(turnColor * 6));
        const own = rolls(placeAt(row, col), 4);
        pen.at(x0, y0, 1, (p) => {
          const turn = own[0] * 0.5;
          const places = Array.from({ length: ARMS }, (_, i) => {
            const a = turn + (i / ARMS) * TAU;
            const [x, y] = polar(REACH, a);
            return { a, spot: [x * 1.12, y * 0.93] as Dot, i };
          });
          for (const { spot, i } of places) if (see(x0 + spot[0] / 2, y0 + spot[1] / 2, 1.6)) armOf(p, spot, i % 2 ? 1 : -1, 0.3, 0.13, skin, design, 0.34);
          p.at(0, 0, 1.12, (q) => octopus(q, sea, skin, design, (['smile', 'open', 'laugh', 'cross'] as const)[Math.floor(own[1] * 4)], own[2] * 2 - 1, false));

          for (const { a, spot, i } of places) {
            if (!see(x0 + spot[0], y0 + spot[1], 1.1)) continue;
            const mine = rolls(placeAt(row, col, i + 1), 4);
            // The left ones want to go north, the others lean outwards
            const west = spot[0] < -0.4;
            const lean = west ? -0.12 : Math.cos(a) * 0.35;
            const child = skinOf(id + Math.floor(turnColor * 6) + 1 + (i % 5));
            const own2 = skinDeck[wrap(id + i + 1 + Math.floor(turnSkin * 9), SKINS)];
            p.at(spot[0], spot[1], SMALL, (q) => {
              const twigs = Array.from({ length: TWIGS }, (_, k) => {
                const b = Math.PI * (-0.08 + (k / (TWIGS - 1)) * 1.16);
                return polar(k === 0 || k === TWIGS - 1 ? 1.42 : 1.5, b);
              });
              if (depth > 1) for (const [k, to] of twigs.entries()) armOf(q, to, k % 2 ? 1 : -1, 0.21, 0.1, child, own2, 0.36);
              else for (const to of twigs) q.limb(child[0], [[to[0] * 0.2, to[1] * 0.2 + 0.2], [to[0] * 0.5, to[1] * 0.4 + 0.2]], [0.15, 0.06]);
              const thing = wrap(i * 3 + id + Math.floor(turnThing * 8), 8);
              const holds = depth > 1 && mine[0] < activities;
              const held = i % 2 ? 0 : TWIGS - 1;
              if (depth > 2) {
                // The smallest hold hands
                for (let k = 0; k + 1 < TWIGS; k++) {
                  if (holds && (k === held || k + 1 === held)) continue;
                  const [u, v] = [twigs[k], twigs[k + 1]];
                  q.curve(lerpColor(child[0], line, 0.2), 0.07, [[u[0], u[1] + 0.12], [(u[0] + v[0]) * 0.52, (u[1] + v[1]) * 0.52 + 0.14], [v[0], v[1] + 0.12]]);
                }
                for (const [k, to] of twigs.entries()) if (!(holds && k === held)) {
                  const third = skinOf(id + i + k * 2 + 1);
                  q.at(to[0], to[1], 0.4, (r) => {
                    for (const s of [-0.34, -0.1, 0.14, 0.36]) r.limb(third[0], [[s * 0.6, 0.2], [s, 0.5], [s * 1.3, 0.62]], [0.12, 0.1, 0.05]);
                    octopus(r, sea, third, 4, k % 3 === 0 ? 'laugh' : k % 3 === 1 ? 'smile' : 'shut', 0.2, r.pixel < 26);
                  }, 0, false, 0.07);
                }
              }
              q.at(0, 0, 1, (r) => octopus(r, sea, child, own2, west ? 'open' : (['smile', 'laugh', 'shut', 'cross', 'smile'] as const)[Math.floor(mine[1] * 5)], west ? 0 : Math.sign(spot[0]) || 1, r.pixel < 30), lean, false, 0.045);
              if (holds) q.at(twigs[held][0], twigs[held][1] + 0.04, 0.78, (r) => THINGS[west && i % 2 ? 1 : thing](r, sea), (held ? -1 : 1) * 0.12, held > 0, 0.05);
            });
          }
        });
      }
    }
    ctx.restore();
  },
};
