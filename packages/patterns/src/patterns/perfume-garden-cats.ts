import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bedSize', label: 'Bed Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'vineTurns', label: 'Vine Turns', min: 1, max: 3, step: 0.25, defaultValue: 2 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}

type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: Coat, mood: Doze, pink: string) {
  for (const s of [-1, 1]) {
    const ear = kind === 'mask' || (kind === 'patches' && s < 0) || kind === 'cap' ? mark : kind === 'patches' ? second : base;
    pen.poly(ear, [[s * 0.18, -0.72], [s * 0.82, -1.42], [s * 1, -0.2]]);
    pen.facet(pink, [s * 0.44, -0.78], [s * 0.76, -1.12], [s * 0.82, -0.52]);
  }
  const skull: Dot[] = [[0, -0.88], [0.62, -0.76], [1.02, -0.2], [1.04, 0.24], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0.24], [-1.02, -0.2], [-0.62, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.6, 0.64, 0.4);
      pen.disc(second, 0.8, -0.58, 0.48, 0.5);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.6], [0, -0.68], [0.3, -0.6], [-0.84, 0.2], [0.84, 0.2]]) pen.disc(mark, x, y, 0.11, 0.09);
    if (kind === 'mask') pen.disc(mark, 0, 0.16, 0.7, 0.62);
    if (kind === 'cap') pen.blob(mark, [[-1.2, -0.1], [-0.4, -0.3], [0, -0.6], [0.4, -0.3], [1.2, -0.1], [0.8, -1.2], [-0.8, -1.2]], 0);
    if (kind === 'bib') pen.facet(belly, [0, -0.56], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.28) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.45, -0.04];
    const under = kind === 'mask' || (kind === 'patches' && s < 0) ? mark : base;
    if (mood === 'awake') {
      pen.ball(eye, x, y, 0.24, 0.25, 0, 0.08);
      pen.disc(look.ink, x, y + 0.01, 0.11, 0.21);
      pen.disc(look.pale, x - 0.06, y - 0.09, 0.055);
    } else pen.arc(distinct(under, [look.ink, look.pale], 95), 0.11, x, y + (mood === 'happy' ? 0.1 : -0.08), 0.21, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.disc(pink, 0, 0.22, 0.14, 0.1);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.5, 0.38 + k * 0.07], [s * 1.08, 0.36 + k * 0.17]);
}

type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';

/** Rests on y = 0; a sitting cat is one unit high */
function cat(pen: Pen, look: Look, coat: Coat, rest: Rest, mood: Doze, pink: string) {
  const { base, mark, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? coat.belly : base;
  const crease = lerpColor(base, look.ink, 0.45);
  if (rest === 'sit') {
    pen.limb(end, [[0.2, -0.07], [0.44, -0.06], [0.54, -0.24], [0.46, -0.42]], [0.06, 0.06, 0.055, 0.045]);
    const body: Dot[] = [[-0.15, -0.6], [0.15, -0.6], [0.28, -0.26], [0.28, -0.02], [0, 0.02], [-0.28, -0.02], [-0.28, -0.26]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.28, -0.6, 0.28, 0]);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.09, -0.02, 0.08, 0.05);
    pen.line(crease, 0.02, [0, -0.26], [0, -0.06]);
    pen.at(0, -0.72, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'loaf') {
    const body: Dot[] = [[-0.34, -0.36], [0.1, -0.42], [0.46, -0.3], [0.5, -0.06], [0.1, 0.02], [-0.36, 0.01], [-0.48, -0.14]];
    pen.limb(end, [[0.44, -0.08], [0.3, 0.02], [0, 0.03]], [0.06, 0.06, 0.05]);
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.42, 0.5, 0]);
    pen.at(-0.26, -0.36, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'curl') {
    const body: Dot[] = [[-0.4, -0.2], [-0.1, -0.38], [0.28, -0.36], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.38, 0.46, 0]);
    pen.at(-0.22, -0.15, 0.22, (p) => catHead(p, look, coat, 'sleep', pink), -0.35, false, 0.11);
    pen.limb(end, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02], [-0.2, 0.02]], [0.06, 0.065, 0.06, 0.04]);
  } else if (rest === 'peek') {
    pen.at(0, -0.12, 0.27, (p) => catHead(p, look, coat, mood, pink), 0.12, false, 0.09);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.32, 0.08, 0.075, 0.095);
  } else {
    pen.limb(end, [[0.42, -0.46], [0.6, -0.6], [0.56, -0.86], [0.68, -0.96]], [0.055, 0.05, 0.045, 0.035]);
    for (const [x, dx] of [[-0.26, -0.08], [0.3, 0.1]] as const) pen.limb(lerpColor(base, look.ink, 0.16), [[x, -0.28], [x + dx, -0.02]], [0.07, 0.05]);
    const body: Dot[] = [[-0.36, -0.5], [0.1, -0.48], [0.42, -0.52], [0.48, -0.3], [0.3, -0.2], [-0.2, -0.2], [-0.42, -0.3]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.36, -0.52, 0.48, -0.2]);
    for (const [x, dx] of [[-0.32, 0.06], [0.36, -0.06]] as const) {
      pen.limb(base, [[x, -0.3], [x + dx, -0.03]], [0.08, 0.05]);
      pen.ball(paw, x + dx - 0.02, -0.03, 0.065, 0.04);
    }
    pen.at(-0.44, -0.62, 0.24, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  }
}

/** Eight-sided beds and square basins between them, in an exact plan */
const PLAN = 2.6;
const BED = 1.06;

interface Garden {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  rose: string;
  leaf: string;
  dark: string;
  water: string;
  glass: string;
  pink: string;
}
interface Fur {
  coat: Coat;
  vine: string;
}

const eight = (r: number, start = Math.PI / 8): Dot[] => Array.from({ length: 8 }, (_, i) => polar(r, start + (i * TAU) / 8));

/** A curl that rolls up at its end, with leaves on the outside. From (0, 0) to the right, about one long. */
function curl(pen: Pen, color: string, turns: number, width: number, leaves = 3) {
  const points: Dot[] = [[0, 0], [0.22, -0.1], [0.46, -0.06]];
  const steps = Math.ceil(turns * 9);
  for (let i = 0; i <= steps; i++) points.push(polar(0.25 * (1 - i / (steps + 3)), Math.PI * 0.6 - (i / 9) * TAU, 0.62, -0.26));
  pen.curve(color, width, points);
  pen.disc(color, ...points[points.length - 1], width * 0.95);
  for (let i = 0; i < leaves; i++) {
    const [x, y] = [0.1 + i * 0.19, -0.04 - (i === 1 ? 0.04 : 0)];
    pen.at(x, y, 1, (p) => p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.12, -0.05, 0.17, 0.07);
      c.quadraticCurveTo(0.04, 0.11, 0, 0);
    }, 0), 0.5);
  }
}

/** Vines in the fur in place of stripes */
function furOf(pen: Pen, coat: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const [w, h] = [x1 - x0, y1 - y0];
  pen.clip(trace, () => {
    for (const s of [-1, 1]) pen.at((x0 + x1) / 2, y1 - h * 0.02, h * 1.02, (p) => {
      p.curve(coat.mark, 0.06, [[s * 0.03, 0.02], [s * 0.1, -0.24], [s * 0.3, -0.34], [s * 0.34, -0.56], [s * 0.18, -0.6], [s * 0.17, -0.47]]);
      p.curve(coat.mark, 0.05, [[s * 0.1, -0.22], [s * 0.3, -0.08], [s * 0.44, -0.16], [s * 0.38, -0.26]]);
      p.disc(coat.mark, s * 0.17, -0.47, 0.055);
      p.disc(coat.mark, s * 0.38, -0.26, 0.045);
    });
    if (w > h * 1.5) for (const x of [x0 + w * 0.06, x1 - w * 0.06]) pen.at(x, y0 + h * 0.6, h, (p) => p.arc(coat.mark, 0.06, 0, 0, 0.2, 0, 5));
  });
}

type Plant = (pen: Pen, garden: Garden) => void;
/** Plants for the rim of a bed, about 0.4 tall, on (0, 0) */
const PLANTS: readonly Plant[] = [
  // Mint
  (pen, { leaf, dark, white }) => {
    pen.line(dark, 0.035, [0, 0], [0, -0.36]);
    for (const [y, r] of [[-0.06, 0.2], [-0.19, 0.17], [-0.31, 0.12]]) for (const s of [-1, 1]) {
      pen.at(0, y, 1, (p) => {
        p.blob(leaf, [[0, 0], [r * 0.5, -r * 0.4], [r, 0], [r * 0.5, r * 0.34]], 0.016);
        p.line(lerpColor(leaf, white, 0.5), 0.016, [0.02, 0], [r * 0.8, 0]);
      }, s > 0 ? -0.4 : Math.PI + 0.4);
    }
  },
  // Rose
  (pen, { leaf, red, rose }) => {
    for (const s of [-1, 1]) pen.blob(leaf, [[0, -0.04], [s * 0.14, -0.16], [s * 0.26, -0.1], [s * 0.14, 0]], 0.016);
    for (let i = 0; i < 5; i++) pen.ball(red, ...polar(0.1, i * 1.2566 - 0.3, 0, -0.24), 0.095, 0.095, 0, 0.014);
    pen.disc(rose, 0, -0.24, 0.1);
    pen.stroke(red, 0.026, (c) => {
      for (let i = 0; i <= 14; i++) c.lineTo(...polar(0.08 - i * 0.005, i * 0.55, 0, -0.24));
    });
  },
  // Jasmine
  (pen, { leaf, white, gold }) => {
    for (const s of [-1, 1]) pen.blob(leaf, [[0, 0], [s * 0.1, -0.13], [s * 0.24, -0.12], [s * 0.15, 0.01]], 0.016);
    for (const [x, y, r] of [[0, -0.28, 0.13], [-0.14, -0.13, 0.1], [0.14, -0.13, 0.1]]) {
      pen.form(white, (c) => {
        for (let i = 0; i <= 40; i++) c.lineTo(...polar(r * (0.72 + 0.34 * Math.cos((i / 40) * TAU * 5)), (i / 40) * TAU - Math.PI / 2, x, y));
        c.closePath();
      }, 0.014);
      pen.disc(gold, x, y, r * 0.28);
    }
  },
  // Lavender
  (pen, { leaf, dark, glass }) => {
    for (const [x, h] of [[-0.12, 0.3], [0, 0.4], [0.12, 0.3]]) {
      pen.line(leaf, 0.03, [x * 0.3, 0], [x, -h * 0.5]);
      for (let i = 0; i < 4; i++) for (const s of [-1, 1]) pen.disc(glass, x + s * 0.034, -h * 0.45 - i * h * 0.15, 0.042, 0.03, s * -0.6);
      pen.disc(dark, x, -h * 0.45, 0.02);
    }
  },
  // Tulip
  (pen, { leaf, red, gold }) => {
    for (const s of [-1, 1]) pen.blob(leaf, [[0, 0.02], [s * 0.08, -0.12], [s * 0.2, -0.26], [s * 0.13, -0.04]], 0.016);
    pen.line(leaf, 0.035, [0, 0], [0, -0.2]);
    pen.poly(red, [[-0.12, -0.44], [-0.05, -0.34], [0, -0.48], [0.05, -0.34], [0.12, -0.44], [0.11, -0.24], [0, -0.17], [-0.11, -0.24]], 0.016);
    pen.facet(gold, [0, -0.42], [0.04, -0.28], [0, -0.21], [-0.04, -0.28]);
  },
];

function bottle(pen: Pen, { white, gold, line, red }: Garden, glass: string, plan: number) {
  const shape = (c: Ctx) => {
    if (plan % 3 === 0) c.ellipse(0, -0.19, 0.18, 0.19, 0, 0, TAU);
    else if (plan % 3 === 1) c.roundRect(-0.15, -0.36, 0.3, 0.36, 0.05);
    else traceSmooth(c, [[0, -0.42], [0.1, -0.3], [0.19, -0.1], [0.12, 0], [-0.12, 0], [-0.19, -0.1], [-0.1, -0.3]]);
  };
  pen.box(glass, -0.05, -0.5, 0.1, 0.16, 0.01);
  pen.form(glass, shape);
  pen.clip(shape, () => pen.flat(lerpColor(glass, white, 0.5), -0.2, -0.45, 0.4, 0.22));
  pen.ball(gold, 0, -0.55, 0.07);
  // What is in it: a purr
  pen.stroke(red, 0.032, (c) => {
    for (let i = 0; i <= 12; i++) c.lineTo(-0.1 + i * 0.0167, -0.14 + Math.sin(i * 1.55) * 0.045);
  });
  pen.line(line, 0.014, [-0.07, -0.31], [-0.03, -0.31]);
}

type Act = (pen: Pen, garden: Garden, fur: Fur) => void;
/** One cat in a bed, about 1.1 tall, feet on (0, 0.42) */
const ACTS: readonly Act[] = [
  // Asleep in the mint
  (pen, g, { coat }) => {
    pen.at(0, 0.3, 1.5, (p) => cat(p, g.look, coat, 'curl', 'sleep', g.pink));
    for (const [x, y, t] of [[-0.55, 0.5, -0.2], [-0.2, 0.56, 0.1], [0.16, 0.56, -0.1], [0.52, 0.5, 0.2]]) pen.at(x, y, 1, (p) => PLANTS[0](p, g), t);
  },
  // Sneezes roses
  (pen, g, { coat }) => {
    pen.at(0.16, 0.46, 1.18, (p) => cat(p, g.look, coat, 'sit', 'sleep', g.pink));
    pen.disc(g.line, 0.16, -0.24, 0.05, 0.06);
    for (const [i, [x, y, s]] of [[-0.16, -0.16, 0.4], [-0.42, -0.3, 0.55], [-0.4, 0.02, 0.6], [-0.7, -0.12, 0.72], [-0.62, 0.32, 0.72]].entries()) pen.at(x, y + 0.24 * s, s, (p) => PLANTS[1](p, g), -0.6 + i * 0.4);
  },
  // Distils a purr
  (pen, g, { coat }) => {
    pen.at(-0.32, 0.46, 1.1, (p) => cat(p, g.look, coat, 'sit', 'happy', g.pink));
    const copper = lerpColor(g.gold, g.red, 0.45);
    pen.limb(copper, [[0.36, -0.12], [0.36, -0.42], [0.62, -0.38], [0.68, 0.12]], [0.07, 0.05, 0.035, 0.03]);
    pen.ball(copper, 0.34, 0.18, 0.23, 0.21);
    pen.line(g.white, 0.03, [0.2, 0.08], [0.24, 0.02]);
    for (const [x, h] of [[0.24, 0.12], [0.34, 0.17], [0.44, 0.12]]) pen.facet(g.red, [x - 0.05, 0.48], [x, 0.48 - h], [x + 0.05, 0.48]);
    pen.at(0.7, 0.52, 0.66, (p) => bottle(p, g, g.glass, 0));
  },
  // Jasmine climbs a tail
  (pen, g, { coat }) => {
    pen.limb(coat.base, [[0.42, 0.36], [0.66, 0.24], [0.56, -0.16], [0.68, -0.52], [0.52, -0.74]], [0.085, 0.085, 0.08, 0.07, 0.05]);
    pen.curve(g.leaf, 0.045, [[0.56, 0.34], [0.74, 0.14], [0.48, -0.06], [0.7, -0.22], [0.54, -0.46], [0.72, -0.62]]);
    pen.at(-0.12, 0.46, 1.24, (p) => cat(p, g.look, { ...coat }, 'loaf', 'awake', g.pink));
    for (const [x, y] of [[0.74, 0.14], [0.48, -0.08], [0.72, -0.24], [0.54, -0.48], [0.7, -0.66]]) pen.at(x, y + 0.16, 0.62, (p) => PLANTS[2](p, g));
  },
  // Has found the best bottle
  (pen, g, { coat }) => {
    pen.at(-0.2, 0.46, 1.18, (p) => cat(p, g.look, coat, 'sit', 'awake', g.pink));
    pen.at(0.38, 0.5, 1.05, (p) => bottle(p, g, g.rose, 1));
    pen.limb(coat.base, [[-0.02, 0.1], [0.14, 0.12], [0.24, 0.2]], [0.075, 0.065, 0.075]);
    pen.at(0.68, 0.52, 0.6, (p) => bottle(p, g, g.glass, 2));
  },
  // Goes from scent to scent with a rose
  (pen, g, { coat }) => {
    pen.at(0.02, 0.46, 1.16, (p) => cat(p, g.look, coat, 'walk', 'happy', g.pink));
    pen.at(-0.72, 0.12, 0.72, (p) => PLANTS[1](p, g), -0.7);
  },
];

// scheme-mode: semantic — bg tints the paths, foregrounds for flowers, bottles and coats
export const perfumeGardenCats: PatternGenerator = {
  name: 'perfume-garden-cats',
  displayName: 'Perfume Garden Cats',
  description:
    'Each bed of the garden has its scent, and the cats have a nose for trouble. One is asleep in the mint, one sneezes roses, jasmine climbs a tail, and the distiller has bottled a purr.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bedSize = getParam(options, paramDefs, 'bedSize');
    const turns = getParam(options, paramDefs, 'vineTurns');
    const cats = getParam(options, paramDefs, 'cats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158 * bedSize, 40);
    const [slideX, slideY, turnAct, turnBed, turnFur] = rolls(forkRand(rand), 5);
    const acts = deckOf(rand, ACTS.length);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.026);

    const line = lerpColor(ink, tone(200, 0.12, 0.04), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const garden: Garden = {
      look, line, white, gold: tone(42, 0.7, 0.82), red: tone(4, 0.48, 0.5), rose: tone(345, 0.72, 0.8), leaf: tone(150, 0.52, 0.56), dark: tone(170, 0.24, 0.2),
      water: tone(195, 0.62, 0.7), glass: tone(265, 0.6, 0.66), pink: tone(350, 0.72, 0.8),
    };
    const path = night ? tone(200, 0.22, 0.17) : lerpColor(tone(40, 0.86, 0.9), bg, 0.3);
    const beds = night ? [tone(180, 0.34, 0.28), tone(355, 0.34, 0.26), tone(222, 0.32, 0.24)] : [tone(178, 0.36, 0.3), tone(352, 0.4, 0.36), tone(222, 0.34, 0.24)];
    const vine = distinct(path, [night ? garden.gold : garden.dark, line], 80);
    const coats = [white, tone(30, 0.66, 0.76), lerpColor(line, white, 0.12), tone(24, 0.52, 0.56), lerpColor(line, white, 0.55), tone(42, 0.84, 0.92)];

    pen.flat(path, -hx, -hy, hx * 2, hy * 2);
    const [offX, offY] = [(slideX - 0.5) * PLAN, (slideY - 0.5) * PLAN];
    const rows = repeats(offY, PLAN, hy, 1.5);
    const cols = repeats(offX, PLAN, hx, 1.5);

    for (const row of rows) for (const col of cols) {
      const [x, y] = [offX + col * PLAN, offY + row * PLAN];
      const id = col * 2 + row * 3;
      const own = rolls(placeAt(row, col), 6);
      const bed = beds[wrap(id + Math.floor(turnBed * 3), 3)];
      const plant = wrap(id * 2 + Math.floor(turnBed * 15), 5);

      // Four pairs of vines that mirror each other on the paths around each square basin
      const [qx, qy] = [x + PLAN / 2, y + PLAN / 2];
      const square: Dot[] = [[0, -0.56], [0.56, 0], [0, 0.56], [-0.56, 0]];
      for (let k = 0; k < 4; k++) for (const s of [-1, 1]) pen.at(qx, qy, 1, (p) => p.at(0.62, 0, 0.62, (q) => curl(q, vine, turns, 0.075), 0, false), (k * Math.PI) / 2 + (s > 0 ? 0 : 0));
      for (let k = 0; k < 4; k++) pen.at(qx, qy, 1, (p) => {
        p.ctx.scale(1, -1);
        p.at(0.62, 0, 0.62, (q) => curl(q, vine, turns, 0.075));
      }, (k * Math.PI) / 2);
      // The basin or a shelf of bottles
      const basin = wrap(id, 2) === 0;
      pen.poly(garden.gold, square.map(([a, b]): Dot => [qx + a, qy + b]));
      pen.poly(basin ? garden.water : lerpColor(garden.dark, garden.water, 0.2), square.map(([a, b]): Dot => [qx + a * 0.8, qy + b * 0.8]), 0.02);
      if (basin) {
        for (const r of [0.16, 0.28]) pen.stroke(white, 0.025, (c) => c.arc(qx, qy, r, 0, TAU));
        pen.form(garden.gold, (c) => {
          for (let i = 0; i < 16; i++) c.lineTo(...polar(i % 2 ? 0.07 : 0.13, (i * TAU) / 16, qx, qy));
          c.closePath();
        }, 0.016);
      } else for (const [k, dx] of [-0.2, 0, 0.2].entries()) pen.at(qx + dx, qy + (k === 1 ? 0.3 : 0.17), k === 1 ? 0.76 : 0.52, (p) => bottle(p, garden, [garden.rose, garden.glass, garden.leaf][k], id + k + 30));

      // The bed: rim, plants in the eight corners, soil in one deep tone
      const at = (points: readonly Dot[]): Dot[] => points.map(([a, b]): Dot => [x + a, y + b]);
      pen.poly(garden.gold, at(eight(BED * 1.13)));
      pen.poly(white, at(eight(BED * 1.055)), 0.014);
      pen.poly(bed, at(eight(BED * 0.98)), 0.02);
      for (let k = 0; k < 8; k++) {
        const [a, b] = polar(BED * 0.72, (k * TAU) / 8 + Math.PI / 8);
        pen.at(x + a, y + b, 0.78, (p) => PLANTS[plant](p, garden), (k * TAU) / 8 + Math.PI / 8 + Math.PI / 2);
      }
      const furry = coats[wrap(id + Math.floor(turnFur * 6), 6)];
      const base = distinct(bed, [furry, coats[1], white], 90);
      const mark = distinct(base, [[garden.dark, garden.red, garden.gold, white][wrap(id * 3 + row, 4)], line, white], 100);
      const coat: Coat = { base, mark, second: base, belly: lerpColor(base, white, 0.6), eye: garden.gold, kind: 'plain' };
      if (own[0] < cats) {
        pen.disc(withAlpha(line, 0.24), x, y + 0.46, 0.62, 0.1);
        pen.at(x, y, 1.0, (p) => ACTS[acts[wrap(id + Math.floor(turnAct * 6), ACTS.length)]](p, garden, { coat, vine: mark }), 0, own[1] < 0.5);
      } else {
        // The bed belongs to the flowers
        for (let k = 0; k < 6; k++) pen.at(...polar(0.24, (k * TAU) / 6, x, y), 0.8, (p) => PLANTS[wrap(plant + 1, 5)](p, garden), (k * TAU) / 6 + Math.PI / 2);
      }
    }
    // Small ones cross the paths
    for (const row of rows) for (const col of cols) {
      const own = rolls(placeAt(row, col, 9), 5);
      if (own[0] >= cats * 0.62) continue;
      const [x, y] = [offX + (col + 0.5) * PLAN, offY + row * PLAN];
      const base = distinct(path, [coats[Math.floor(own[1] * 6)], coats[3], line], 90);
      const coat: Coat = { base, mark: distinct(base, [garden.red, garden.gold, white, line], 100), second: base, belly: lerpColor(base, white, 0.6), eye: garden.gold, kind: 'plain' };
      pen.at(x, y + 0.3, 0.74, (p) => cat(p, look, coat, (['sit', 'loaf', 'walk'] as const)[Math.floor(own[2] * 3)], (['awake', 'happy', 'sleep'] as const)[Math.floor(own[3] * 3)], garden.pink), 0, own[4] < 0.5, 0.034);
    }
    ctx.restore();
  },
};
