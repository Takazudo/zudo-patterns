import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'moundShare', label: 'Mound Share', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'lookouts', label: 'Lookouts', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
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

/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

interface Stage extends Scene {
  look: Look;
  tone: Tone;
  unit: number;
}

/** Colours and an endless plane whose unit is `share` of the short side. The caller restores the context. */
function openStage(ctx: Ctx, options: PatternOptions, colors: { bg: string; fgColors: readonly string[] }, granularity: number, share: number, smallest: number, rim: number): Stage {
  const look = lookOf(colors.bg, colors.fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  return { ...openScene(options, ctx, look, unit, rim), look, tone: toneOf(look), unit };
}

interface Fur {
  base: string;
  belly: string;
  mark: string;
  dark: string;
}
interface Desert {
  look: Look;
  furs: readonly Fur[];
  cloths: readonly string[];
  metal: string;
  wood: string;
  hole: string;
  gold: string;
  leaf: string;
  stone: string;
}

type Gaze = 'smile' | 'shut' | 'sleep' | 'open' | 'stern';
interface Stand {
  /** Where the head looks: to the left (-1), to us (0), to the right (1) */
  turn?: -1 | 0 | 1;
  /** Lifts the nose */
  up?: number;
  gaze?: Gaze;
  hands?: readonly [Dot, Dot];
  scarf?: string;
  hat?: Hat;
  hatColor?: string;
  onHead?: (head: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tail?: number;
  lean?: number;
}

/** A radius of one; the profile looks to the right */
function meerkatHead(pen: Pen, { base, belly, mark, dark }: Fur, turn: number, gaze: Gaze) {
  const { look } = pen;
  const shine = distinct(dark, [look.pale, look.ink], 90);
  const eye = (x: number, y: number, tilt: number) => {
    pen.disc(dark, x, y, 0.3, 0.23, tilt);
    if (gaze === 'shut' || gaze === 'sleep') pen.arc(shine, 0.09, x, gaze === 'shut' ? y + 0.08 : y - 0.08, 0.14, gaze === 'shut' ? Math.PI + 0.2 : 0.2, gaze === 'shut' ? TAU - 0.2 : Math.PI - 0.2);
    else {
      pen.disc(look.ink, x, y, 0.15, 0.16);
      pen.disc(shine, x - 0.05, y - 0.06, 0.07);
    }
  };
  if (turn === 0) {
    for (const s of [-1, 1]) pen.ball(dark, s * 0.94, -0.06, 0.2, 0.26);
    pen.blob(base, [[0, -0.94], [0.66, -0.76], [0.98, -0.12], [0.72, 0.42], [0.3, 0.94], [0, 1.06], [-0.3, 0.94], [-0.72, 0.42], [-0.98, -0.12], [-0.66, -0.76]]);
    pen.disc(belly, 0, 0.58, 0.42, 0.44);
    for (const s of [-1, 1]) {
      eye(s * 0.42, -0.04, s * 0.5);
      if (gaze === 'stern') pen.line(dark, 0.1, [s * 0.2, -0.34], [s * 0.66, -0.46]);
    }
    pen.ball(look.ink, 0, 0.46, 0.2, 0.14, 0, 0.02);
    if (gaze === 'open') pen.disc(look.ink, 0, 0.8, 0.13, 0.15);
    else for (const s of [-1, 1]) pen.arc(look.ink, 0.07, s * 0.13, 0.66, 0.13, 0.15, Math.PI - 0.3);
    return;
  }
  pen.blob(base, [[-0.2, -0.94], [0.44, -0.74], [0.74, -0.2], [1.36, 0.16], [1.4, 0.42], [0.8, 0.62], [0.2, 0.82], [-0.56, 0.74], [-0.98, 0.1], [-0.8, -0.66]]);
  pen.blob(belly, [[0.7, 0.2], [1.3, 0.28], [1.34, 0.42], [0.8, 0.58], [0.3, 0.7], [0.36, 0.36]], 0);
  pen.ball(dark, -0.46, 0.02, 0.2, 0.27);
  eye(0.36, -0.12, 0.4);
  pen.ball(look.ink, 1.4, 0.2, 0.15, 0.13, 0, 0.02);
  if (gaze === 'open') pen.blob(look.ink, [[0.86, 0.5], [1.26, 0.44], [1.2, 0.76], [0.94, 0.78]], 0);
  else pen.curve(mark, 0.07, [[1.22, 0.42], [0.96, 0.48], [0.8, 0.42]]);
}

/** One unit tall, on y = 0 */
function meerkat(pen: Pen, desert: Desert, fur: Fur, stand: Stand) {
  const { look } = pen;
  const { base, belly, mark, dark } = fur;
  const { turn = 0, up = 0, gaze = 'smile', hands = [[-0.07, -0.4], [0.07, -0.4]], scarf, held, tail = 1, lean = 0 } = stand;
  // The striped tail is the third leg
  const line: Dot[] = [[tail * 0.06, -0.06], [tail * 0.26, -0.03], [tail * 0.4, -0.12], [tail * 0.42, -0.34]];
  pen.limb(base, line, [0.05, 0.042, 0.034, 0.026]);
  const spots = sampleLimb(line, [0.05, 0.042, 0.034, 0.026], 5);
  for (const i of [4, 7, 10, 13]) {
    const [x, y, w] = spots[i];
    const [x1, y1] = spots[i + 1];
    pen.line(dark, 0.034, [x - (y1 - y) * (w / 0.05) * 0.9, y + (x1 - x) * (w / 0.05) * 0.9], [x + (y1 - y) * (w / 0.05) * 0.9, y - (x1 - x) * (w / 0.05) * 0.9]);
  }
  pen.limb(dark, spots.slice(-2).map(([x, y]): Dot => [x, y]), [0.028, 0.02], 0);
  for (const s of [-1, 1]) pen.ball(base, s * 0.085 + turn * 0.03, -0.02, 0.085, 0.035);
  pen.at(0, 0, 1, (p) => {
    const body: Dot[] = [[-0.05, -0.76], [0.05, -0.76], [0.1, -0.62], [0.115, -0.4], [0.155, -0.18], [0.12, -0.02], [0, 0], [-0.12, -0.02], [-0.155, -0.18], [-0.115, -0.4], [-0.1, -0.62]];
    p.blob(base, body);
    p.clip((c) => traceSmooth(c, body), () => {
      p.disc(belly, turn * 0.05, -0.3, 0.085, 0.36);
      if (turn) for (let i = 0; i < 5; i++) p.limb(mark, [[-turn * 0.17, -0.56 + i * 0.1], [-turn * 0.07, -0.53 + i * 0.1]], [0.016, 0.006], 0);
    });
    p.at(turn * 0.02, -0.85, 0.135, (h) => {
      meerkatHead(h, fur, Math.abs(turn), gaze);
      if (stand.hat) h.at(turn ? -0.1 : 0, 0, 0.92, (q) => drawHat(q, stand.hat as Hat, stand.hatColor ?? desert.cloths[0], turn === 0));
      stand.onHead?.(h);
    }, turn < 0 ? up : -up, turn < 0, 0.11);
    if (scarf) {
      p.limb(scarf, [[-0.08, -0.72], [0, -0.69], [0.08, -0.72]], [0.03, 0.035, 0.03]);
      p.limb(scarf, [[-0.04, -0.7], [-0.07, -0.52]], [0.026, 0.036]);
      p.line(light(look, scarf, 0.55), 0.016, [-0.1, -0.56], [-0.035, -0.55]);
    }
    for (const i of [0, 1] as const) {
      const s = i ? 1 : -1;
      const start: Dot = [s * 0.085, -0.6];
      p.limb(base, [start, bent(start, hands[i], 0.13, 0.12, s), hands[i]], [0.034, 0.028, 0.022]);
      const thing = held?.[i];
      if (thing) p.at(...hands[i], 1, thing);
      p.ball(dark, ...hands[i], 0.028, 0.024);
    }
  }, lean);
}

// ── What they hold ─────────

const telescope = (desert: Desert, color: string, turn: number) => (p: Pen) => p.at(0, 0, 1, (q) => {
  q.poly(color, [[-0.08, -0.024], [0.1, -0.03], [0.1, 0.03], [-0.08, 0.024]]);
  q.poly(desert.metal, [[0.1, -0.038], [0.26, -0.046], [0.26, 0.046], [0.1, 0.038]]);
  q.box(color, 0.25, -0.056, 0.045, 0.112, 0.01);
}, turn);
const whistle = (desert: Desert) => (p: Pen) => {
  p.ball(desert.gold, 0.01, 0, 0.044);
  p.box(desert.gold, 0, -0.044, 0.1, 0.034, 0.008);
};
const noise = (p: Pen, color: string, x: number, y: number, way: number) => {
  for (const a of [-0.55, 0, 0.55]) p.line(color, 0.02, polar(0.05, a + (way < 0 ? Math.PI : 0), x, y), polar(0.13, a + (way < 0 ? Math.PI : 0), x, y));
};
function shades(head: Pen, color: string, glass: string, y: number, side: boolean) {
  for (const x of side ? [0.42] : [-0.4, 0.4]) head.ball(glass, x, y, 0.32, 0.28, 0, 0.1);
  if (side) head.line(color, 0.1, [0.1, y], [-0.6, y - 0.04]);
  else head.line(color, 0.1, [-0.1, y - 0.06], [0.1, y - 0.06]);
}
function alarmBird(pen: Pen, body: string, wing: string, beak: string) {
  for (const x of [-0.03, 0.03]) pen.line(beak, 0.014, [x, -0.06], [x, 0]);
  pen.blob(body, [[-0.2, -0.12], [-0.06, -0.18], [0.04, -0.24], [0.12, -0.2], [0.12, -0.1], [0, -0.04], [-0.1, -0.06]]);
  pen.blob(wing, [[-0.24, -0.16], [-0.06, -0.15], [0.04, -0.1], [-0.08, -0.06]]);
  pen.poly(beak, [[0.11, -0.2], [0.21, -0.23], [0.12, -0.16]]);
  pen.poly(beak, [[0.11, -0.16], [0.2, -0.12], [0.11, -0.13]]);
  pen.disc(pen.look.ink, 0.08, -0.2, 0.014);
}

interface Crew {
  desert: Desert;
  /** Another animal of the family */
  fur: (k: number) => Fur;
  color: (k: number) => string;
  /** With something to do, or only on their feet */
  busy: boolean;
  own: readonly number[];
}

/** Small groups on the top of a mound, about 1.3 wide */
const SHIFTS: readonly ((pen: Pen, crew: Crew) => void)[] = [
  // Two pairs of glasses against the sun
  (pen, { desert, fur, color, busy }) => {
    pen.at(-0.22, 0.02, 1, (p) => meerkat(p, desert, fur(0), { turn: 1, up: busy ? 0.5 : 0.1, hands: busy ? [[-0.12, -0.36], [0.16, -0.76]] : undefined, tail: -1, onHead: busy ? (h) => {
      shades(h, color(0), color(0), -0.1, true);
      shades(h, color(1), color(1), -0.62, true);
    } : undefined }));
    pen.at(0.3, 0.05, 0.86, (p) => meerkat(p, desert, fur(1), { turn: 0, gaze: 'shut', scarf: busy ? color(2) : undefined }));
  },
  // The watcher is being watched
  (pen, { desert, fur, color, busy }) => {
    pen.at(-0.34, 0.05, 0.94, (p) => meerkat(p, desert, fur(0), { turn: 1, gaze: 'stern', tail: -1, hands: busy ? [[0.1, -0.76], [0.2, -0.8]] : undefined, held: busy ? [null, telescope(desert, color(1), -0.08)] : undefined }));
    pen.at(0.3, 0, 1.04, (p) => meerkat(p, desert, fur(1), { turn: 1, up: 0.15, scarf: color(0), hands: busy ? [[0.1, -0.76], [0.2, -0.86]] : undefined, held: busy ? [null, telescope(desert, color(2), -0.25)] : undefined }));
  },
  // On a stone one is tall
  (pen, { desert, fur, color }) => {
    pen.at(-0.42, 0.06, 0.96, (p) => meerkat(p, desert, fur(0), { turn: 1, gaze: 'shut', tail: -1 }));
    pen.at(0.44, 0.06, 0.92, (p) => meerkat(p, desert, fur(1), { turn: -1, gaze: 'smile', scarf: color(0) }));
    pen.blob(desert.stone, [[-0.2, 0.08], [-0.22, -0.18], [-0.12, -0.42], [0.08, -0.46], [0.18, -0.24], [0.2, 0.08]]);
    pen.line(deep(desert.look, desert.stone, 0.3), 0.016, [-0.1, -0.16], [0, -0.22], [0.06, -0.12]);
    pen.at(0, -0.42, 0.58, (p) => meerkat(p, desert, fur(2), { turn: 0, gaze: 'open', hands: [[-0.26, -0.82], [0.26, -0.82]] }));
  },
  // The bird is the alarm
  (pen, { desert, fur, color, busy }) => {
    pen.at(0.02, 0, 1.02, (p) => {
      meerkat(p, desert, fur(0), { turn: 0, gaze: busy ? 'open' : 'smile', hands: busy ? [[-0.15, -0.8], [0.15, -0.8]] : undefined });
      if (busy) {
        p.at(0, -0.97, 1, (q) => alarmBird(q, color(0), deep(desert.look, color(0), 0.35), desert.gold));
        noise(p, color(1), 0.24, -1.16, 1);
      }
    });
    pen.at(-0.44, 0.08, 0.8, (p) => meerkat(p, desert, fur(1), { turn: 1, up: 0.4, gaze: 'open', tail: -1 }));
    pen.at(0.46, 0.08, 0.8, (p) => meerkat(p, desert, fur(2), { turn: -1, up: 0.4 }));
  },
  // The handover, with a whistle and a clock
  (pen, { desert, fur, color, busy }) => {
    pen.at(-0.28, 0.02, 1, (p) => meerkat(p, desert, fur(0), { turn: 1, gaze: 'sleep', tail: -1, scarf: color(0), hands: [[-0.1, -0.38], [0.26, -0.54]], held: busy ? [null, whistle(desert)] : undefined }));
    pen.at(0.32, 0.02, 0.98, (p) => meerkat(p, desert, fur(1), { turn: -1, hat: busy ? 'cap' : undefined, hatColor: color(1), hands: [[-0.22, -0.5], [0.17, -0.44]], held: busy ? [null, (h) => {
      h.ball(desert.gold, 0.02, 0.02, 0.085);
      h.disc(desert.look.pale, 0.02, 0.02, 0.062);
      h.line(desert.look.ink, 0.016, [0.02, -0.02], [0.02, 0.02], [0.05, 0.03]);
    }] : undefined }));
  },
  // All to the left, says the drill
  (pen, { desert, fur, color }) => {
    for (const [k, x] of [-0.46, -0.16, 0.14, 0.44].entries()) pen.at(x, 0.02 + Math.abs(x) * 0.12, 0.82, (p) => meerkat(p, desert, fur(k), { turn: k === 2 ? 1 : -1, gaze: k === 2 ? 'open' : 'stern', scarf: color(0), tail: k === 0 ? -1 : 1 }));
  },
  // Whistling the shift in
  (pen, { desert, fur, color, busy }) => {
    pen.at(-0.24, 0.02, 1, (p) => {
      meerkat(p, desert, fur(0), { turn: -1, gaze: 'shut', hat: busy ? 'cap' : undefined, hatColor: color(0), hands: busy ? [[-0.24, -0.78], [0.18, -0.42]] : undefined, held: busy ? [(h) => h.at(0, 0, 1, whistle(desert)), null] : undefined });
      if (busy) noise(p, color(1), -0.32, -0.84, -1);
    });
    pen.at(0.34, 0.05, 0.84, (p) => meerkat(p, desert, fur(1), { turn: 0, gaze: 'stern', hands: busy ? [[-0.1, -0.4], [0.12, -0.92]] : undefined, scarf: color(2) }));
  },
  // Fast asleep, upright, against a friend
  (pen, { desert, fur, color, busy }) => {
    pen.at(0.26, 0.03, 1, (p) => meerkat(p, desert, fur(0), { turn: 1, gaze: 'stern', hat: busy ? 'straw' : undefined, hatColor: desert.gold }));
    pen.at(-0.2, 0.03, 0.95, (p) => meerkat(p, desert, fur(1), { turn: 0, gaze: 'sleep', lean: 0.24, tail: -1, scarf: color(0) }));
  },
  // Tea for the night shift
  (pen, { desert, fur, color, busy }) => {
    pen.at(-0.26, 0.02, 0.96, (p) => meerkat(p, desert, fur(0), { turn: 0, gaze: 'shut', hat: busy ? 'bobble' : undefined, hatColor: color(0), tail: -1, hands: [[-0.05, -0.56], [0.07, -0.56]], held: busy ? [null, (h) => {
      h.box(color(1), -0.12, -0.09, 0.11, 0.12, [0.01, 0.01, 0.04, 0.04]);
      h.curve(desert.look.pale, 0.018, [[-0.08, -0.13], [-0.05, -0.18], [-0.09, -0.23], [-0.06, -0.28]]);
    }] : undefined }));
    pen.at(0.34, 0.04, 0.9, (p) => meerkat(p, desert, fur(1), { turn: -1, up: -0.12, scarf: color(2) }));
  },
  // A ladder of three
  (pen, { desert, fur, color, busy }) => {
    pen.at(-0.02, 0, 0.92, (p) => meerkat(p, desert, fur(0), { turn: 0, gaze: 'open', hands: [[-0.17, -0.6], [0.17, -0.6]] }));
    if (busy) pen.at(-0.02, -0.86, 0.5, (p) => meerkat(p, desert, fur(1), { turn: 1, gaze: 'stern', hands: [[0.1, -0.76], [0.2, -0.8]], held: [null, telescope(desert, color(0), -0.1)] }));
    pen.at(-0.46, 0.07, 0.78, (p) => meerkat(p, desert, fur(2), { turn: 1, up: 0.5, tail: -1 }));
    pen.at(0.46, 0.07, 0.74, (p) => meerkat(p, desert, fur(3), { turn: -1, up: 0.5, scarf: color(1) }));
  },
];

/** A thorn tree with a flat crown, one unit tall */
function thornTree(pen: Pen, { wood, leaf, look }: Desert) {
  pen.limb(wood, [[0, 0.1], [0.03, -0.4], [0.24, -0.82]], [0.07, 0.045, 0.024]);
  pen.limb(wood, [[0.02, -0.36], [-0.24, -0.84]], [0.04, 0.02]);
  for (const [x, y, w] of [[-0.3, -0.84, 0.44], [0.3, -0.88, 0.46], [0, -1.02, 0.46]]) pen.form(leaf, (c) => {
    c.moveTo(x - w, y);
    c.bezierCurveTo(x - w * 0.9, y - 0.24, x + w * 0.9, y - 0.24, x + w, y);
    c.quadraticCurveTo(x, y + 0.08, x - w, y);
  });
  for (const [x, y] of [[-0.34, -0.93], [0.02, -1.11], [0.36, -0.97]]) pen.line(light(look, leaf, 0.25), 0.03, [x - 0.12, y], [x + 0.12, y - 0.01]);
}

const [WIDE, HIGH] = [1.94, 1.06];

// scheme-mode: semantic — sand from the warm hues and the ground, scarves and glasses in the strong colours
export const meerkatLookoutShifts: PatternGenerator = {
  name: 'meerkat-lookout-shifts',
  displayName: 'Meerkat Lookout Shifts',
  description:
    'The meerkats stand watch in shifts, and the handover takes all day: one looks at the sun with two pairs of glasses, one watches the watcher, a baby on a stone is finally tall, and a bird is the alarm.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const moundShare = getParam(options, paramDefs, 'moundShare');
    const lookouts = getParam(options, paramDefs, 'lookouts');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.27 * animalSize, 52, 0.018);
    const { ink, pale, night } = look;
    const [slideX, slideY, order, hour, wave] = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, SHIFTS.length);

    const furAt = (level: number, plain: number, mix2: number): Fur => {
      const base = lerpColor(tone(30, level, plain), pale, mix2);
      return { base, belly: light(look, base, 0.6), mark: deep(look, base, 0.36), dark: lerpColor(tone(20, 0.24, 0.12), ink, 0.35) };
    };
    const desert: Desert = {
      look,
      furs: night ? [furAt(0.66, 0.7, 0.1), furAt(0.72, 0.8, 0.2), furAt(0.58, 0.6, 0.05)] : [furAt(0.58, 0.5, 0.06), furAt(0.66, 0.62, 0.12), furAt(0.5, 0.42, 0)],
      cloths: [tone(6, 0.5, 0.28), tone(205, 0.44, 0.18), tone(150, 0.46, 0.3), tone(300, 0.44, 0.22), tone(46, 0.78, 0.9)],
      metal: lerpColor(pale, tone(210, 0.6, 0.6), 0.4),
      wood: tone(22, 0.32, 0.22),
      hole: lerpColor(ink, tone(22, 0.3, 0.2), 0.45),
      gold: tone(45, 0.78, 0.86),
      leaf: tone(130, 0.46, 0.36),
      stone: lerpColor(tone(210, 0.56, 0.5), pale, 0.25),
    };
    const sandTone = (hue: number, day: number, dark: number, plain: number) => (night ? lerpColor(ink, tone(hue, dark, plain * 0.42), 0.88) : lerpColor(tone(hue, day, plain), pale, 0.36));
    const sands = [sandTone(40, 0.8, 0.3, 0.82), sandTone(30, 0.78, 0.36, 0.72), sandTone(44, 0.88, 0.25, 0.92)];
    const sun = tone([18, 45, 350][Math.floor(hour * 3)], [0.66, 0.84, 0.7][Math.floor(hour * 3)], night ? 0.85 : 0.5);
    pen.flat(sands[0], -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);

    const start = Math.floor(order * 90);
    const offY = (slideY - 0.5) * HIGH + 0.5;
    for (const row of repeats(offY, HIGH, hy, 1.5)) {
      const base = offY + row * HIGH;
      const shift = (slideX - 0.5) * WIDE + wrap(row, 2) * WIDE * 0.5;
      const sand = sands[wrap(row, 3)];
      const under = lerpColor(sand, night ? pale : ink, night ? 0.1 : 0.08);
      const cols = repeats(shift, WIDE, hx).map((col) => {
        const own = rolls(place(row, col), 14);
        return { col, own, x: shift + col * WIDE, high: own[0] < moundShare ? 0.34 + own[1] * 0.16 : 0.04 };
      });
      // The sun, and what grows between the mounds
      for (const { col, own, x } of cols) {
        if (wrap(col + row * 2 + start, 6) === 0) {
          pen.disc(lerpColor(sand, sun, 0.4), x + WIDE / 2, base - 0.62, 0.86);
          pen.disc(sun, x + WIDE / 2, base - 0.62, 0.68);
        } else if (own[2] < 0.62 && see(x + WIDE / 2, base - 0.5, 1.2)) pen.at(x + WIDE / 2, base + 0.06, 0.8 + own[3] * 0.3, (p) => thornTree(p, desert), 0, own[4] < 0.5);
      }
      const ground = (dy: number) => (c: Ctx) => {
        c.moveTo(-hx - 0.2, base + HIGH + 1);
        c.lineTo(-hx - 0.2, base + dy);
        for (const x of repeats(0, 0.3, hx, 0.3)) c.lineTo(x * 0.3, base + dy + Math.sin(x * 0.42 + wave * TAU + row) * 0.05);
        c.lineTo(hx + 0.2, base + HIGH + 1);
        c.closePath();
      };
      pen.form(sand, ground(0), 0.018);
      for (const { col, own, x, high } of cols) {
        if (!see(x, base - 0.4, 1.4)) continue;
        const wide = 0.74 + own[5] * 0.1;
        const crest = base + 0.3 - high * 1.2;
        const hill = (more: number, low: number) => (c: Ctx) => {
          const top = base + 0.3 - (base + 0.3 - crest) * more;
          c.moveTo(x - wide * 1.25 * more, low);
          c.bezierCurveTo(x - wide * 0.8 * more, low, x - wide * 0.74 * more, top, x, top);
          c.bezierCurveTo(x + wide * 0.74 * more, top, x + wide * 0.8 * more, low, x + wide * 1.25 * more, low);
        };
        const crew: Crew = {
          desert,
          fur: (k) => desert.furs[wrap(Math.floor(own[6] * 3) + k, 3)],
          color: (k) => desert.cloths[wrap(Math.floor(own[7] * 5) + k, 5)],
          busy: own[8] < lookouts,
          own,
        };
        const which = dealt(deck, start + col + row * 4);
        const stand = high > 0.1 ? crest + 0.05 : base + 0.1;
        if (high > 0.1) {
          pen.form(sand, hill(1, base + 0.3), 0.018);
          // The outline ends in the sand
          pen.flat(sand, x - wide * 1.27, base + 0.27, wide * 2.54, 0.06);
          for (const more of [0.8, 0.56]) pen.stroke(under, 0.05, hill(more, base + 0.24));
        } else pen.disc(under, x, stand + 0.02, 0.72, 0.09);
        pen.at(x, stand, 1, (p) => SHIFTS[which](p, crew));
        if (high > 0.1 && own[9] < 0.75) {
          // A sleepy face in the door
          pen.at(x + (own[10] - 0.5) * 0.5, base + 0.18, 1, (p) => {
            const door = (c: Ctx) => {
              c.moveTo(-0.2, 0.02);
              c.bezierCurveTo(-0.22, -0.32, 0.22, -0.32, 0.2, 0.02);
              c.closePath();
            };
            p.form(desert.hole, door, 0.03);
            p.clip((c) => c.rect(-0.3, -0.5, 0.6, 0.52), () => p.at(0, -0.06, 0.13, (h) => {
              meerkatHead(h, crew.fur(3), 0, own[11] < 0.6 ? 'sleep' : 'open');
              if (own[12] < 0.5) drawHat(h, 'bobble', crew.color(3), true);
            }, (own[13] - 0.5) * 0.4, false, 0.11));
          });
        } else if (own[12] < 0.5) for (const k of [-1, 0, 1]) pen.limb(desert.leaf, [[x + 0.5, base + 0.3], [x + 0.5 + k * 0.08, base + 0.14 - Math.abs(k) * -0.03]], [0.026, 0.01]);
      }
    }
    ctx.restore();
  },
};
