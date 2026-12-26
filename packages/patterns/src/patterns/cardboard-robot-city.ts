import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'windowKinds', label: 'Window Kinds', min: 1, max: 4, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'robots', label: 'Robots', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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

interface CatCoat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}

type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: CatCoat, mood: Doze, pink: string) {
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

/** Marks inside a body outline */
function furOf(pen: Pen, { mark, second, belly, kind }: CatCoat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  const w = x1 - x0;
  pen.clip(trace, () => {
    if (kind === 'tabby') for (let i = 0; i < 5; i++) pen.limb(mark, [at(0.14 + i * 0.18, -0.1), at(0.16 + i * 0.18, 0.45)], [w * 0.035, w * 0.006], 0);
    if (kind === 'patches') {
      pen.disc(mark, ...at(0.25, 0.2), w * 0.2, w * 0.18);
      pen.disc(second, ...at(0.8, 0.5), w * 0.2, w * 0.24);
    }
    if (kind === 'spots') for (let i = 0; i < 12; i++) pen.disc(mark, ...at(0.1 + (i % 4) * 0.26 + (Math.floor(i / 4) % 2) * 0.12, 0.1 + Math.floor(i / 4) * 0.3), w * 0.05, w * 0.04);
    if (kind === 'bib') pen.disc(belly, ...at(0.5, 0.6), w * 0.22, w * 0.3);
    if (kind === 'cap') pen.disc(mark, ...at(0.7, 0.1), w * 0.34, w * 0.2);
  });
}

type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';

/** Rests on y = 0; a sitting cat is one unit high */
function drawCat(pen: Pen, look: Look, coat: CatCoat, rest: Rest, mood: Doze, pink: string) {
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

const iso = (x: number, y: number, z: number): Dot => [(x - y) * 0.866, (x + y) * 0.5 - z];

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

/** One material in three planes */
interface Card {
  top: string;
  left: string;
  right: string;
}
interface Town {
  look: Look;
  card: Card;
  paints: readonly Card[];
  edge: string;
  tape: string;
  lit: string;
  dark: string;
  cup: string;
  steel: string;
  lids: readonly string[];
  inside: string;
  pink: string;
  cats: readonly CatCoat[];
}

interface Robot {
  hands: readonly [Dot, Dot];
  feel?: 'smile' | 'open' | 'worry' | 'sleep';
  turn?: number;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  scarf?: boolean;
  lean?: number;
}

/** A box from the front with a little of its top and side */
function carton(pen: Pen, { top, left, right }: Card, x: number, y: number, w: number, h: number, deep: number) {
  pen.poly(top, [[x, y], [x + deep, y - deep * 0.7], [x + w + deep, y - deep * 0.7], [x + w, y]]);
  pen.poly(right, [[x + w, y], [x + w + deep, y - deep * 0.7], [x + w + deep, y + h - deep * 0.7], [x + w, y + h]]);
  pen.poly(left, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
}

/** One unit tall on y = 0 */
function robot(pen: Pen, town: Town, { hands, feel = 'smile', turn = 0, held, scarf = false, lean = 0 }: Robot, own: readonly number[]) {
  const { look, card, paints, cup, steel, lids } = town;
  const body = own[0] < 0.4 ? card : paints[Math.floor(own[0] * 97) % paints.length];
  const head = own[1] < 0.55 ? card : paints[Math.floor(own[1] * 89) % paints.length];
  const lid = lids[Math.floor(own[2] * lids.length)];
  for (const s of [-1, 1]) {
    pen.limb(steel, [[s * 0.11, -0.26], [s * 0.12, -0.08]], [0.045, 0.045]);
    pen.poly(cup, [[s * 0.12 - 0.065, -0.12], [s * 0.12 + 0.065, -0.12], [s * 0.12 + 0.095, 0.02], [s * 0.12 - 0.095, 0.02]]);
  }
  pen.at(0, -0.2, 1, (p) => {
    for (const i of [0, 1] as const) {
      const s = i ? 1 : -1;
      const hand: Dot = [hands[i][0] * 1.2 + (i ? 0.06 : 0), hands[i][1] + 0.2];
      const start: Dot = [s * 0.2, -0.26];
      const joint = bent(start, hand, 0.16, 0.16, s);
      const thing = held?.[i];
      if (thing) p.at(...hand, 1, thing);
      p.limb(steel, [start, joint, hand], [0.052, 0.048, 0.044]);
      p.ball(cup, ...hand, 0.07);
    }
    carton(p, body, -0.21, -0.36, 0.4, 0.36, 0.08);
    p.disc(lid, -0.1, -0.2, 0.052);
    p.disc(steel, 0.05, -0.23, 0.034);
    p.line(town.edge, 0.022, [-0.02, -0.12], [0.12, -0.12]);
    const dx = turn * 0.05;
    carton(p, head, -0.27, -0.76, 0.5, 0.36, 0.1);
    const plain = distinct(head.left, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) {
      const [x, y] = [s * 0.115 - 0.02 + dx, -0.62];
      if (feel === 'sleep') p.arc(plain, 0.026, x, y - 0.02, 0.05, 0.2, Math.PI - 0.2);
      else {
        p.ball(look.pale, x, y, 0.08);
        p.disc(look.ink, x + dx * 0.6, y + (feel === 'worry' ? -0.02 : 0), 0.04);
      }
    }
    const mx = -0.02 + dx;
    if (feel === 'open') p.ball(look.ink, mx, -0.48, 0.055, 0.045, 0, 0);
    else if (feel === 'worry') p.curve(plain, 0.026, [[mx - 0.09, -0.46], [mx - 0.045, -0.49], [mx, -0.46], [mx + 0.045, -0.49], [mx + 0.09, -0.46]]);
    else p.arc(plain, 0.026, mx, -0.52, 0.075, 0.3, Math.PI - 0.3);
    // A cup, a lid or an aerial on top
    if (own[3] < 0.36) p.poly(cup, [[-0.1, -0.8], [0.12, -0.8], [0.08, -1], [-0.06, -1]]);
    else if (own[3] < 0.68) {
      p.ball(lid, 0.02, -0.82, 0.19, 0.055);
      p.ball(lid, 0.02, -0.87, 0.06, 0.045);
    } else {
      p.line(town.edge, 0.028, [0.02, -0.8], [0.02, -0.98]);
      p.ball(lid, 0.02, -1, 0.055);
    }
    if (scarf) {
      p.limb(town.tape, [[-0.25, -0.38], [0, -0.33], [0.25, -0.38]], [0.06, 0.065, 0.06]);
      p.limb(town.tape, [[0.16, -0.34], [0.36, -0.2], [0.56, -0.3], [0.78, -0.16]], [0.055, 0.055, 0.055, 0.055]);
    }
  }, lean);
}

type Deco = 'windows' | 'bricks' | 'plain' | 'fridge' | 'castle' | 'gable' | 'arrows' | 'open';
interface Block {
  x: number;
  y: number;
  z?: number;
  w: number;
  d: number;
  h: number;
  /** Colour of the paint, plain cardboard without */
  paint?: number;
  deco?: Deco;
  /** Sits in an open box; the pen stands on the middle of its upper edge */
  inside?: (pen: Pen, town: Town, own: readonly number[]) => void;
}
interface Actor {
  x: number;
  y: number;
  z?: number;
  /** Ground that it takes */
  room?: number;
  robot?: Robot;
  size?: number;
  draw?: (pen: Pen, town: Town) => void;
}
interface Quarter {
  blocks: readonly Block[];
  crew: (town: Town) => readonly Actor[];
}

const pencil = (town: Town) => (pen: Pen) => {
  pen.line(town.lids[0], 0.07, [0.02, 0.06], [-0.2, -0.32]);
  pen.poly(pen.look.ink, [[-0.17, -0.34], [-0.24, -0.3], [-0.26, -0.42]]);
};
const roll = (town: Town) => (pen: Pen) => {
  pen.ball(town.tape, 0, -0.06, 0.17);
  pen.ball(town.card.right, 0, -0.06, 0.085);
};
const milk = (town: Town) => (pen: Pen) => {
  pen.poly(pen.look.pale, [[-0.08, -0.26], [0.08, -0.26], [0.08, 0.02], [-0.08, 0.02]]);
  pen.poly(town.lids[2], [[-0.08, -0.26], [0.08, -0.26], [0, -0.36]]);
};

const QUARTERS: readonly Quarter[] = [
  // The monster is very good at it
  {
    blocks: [
      { x: 0.05, y: 0.1, w: 0.9, d: 0.9, h: 1.5, paint: 1 },
      { x: 2.05, y: 0.05, w: 0.85, d: 0.85, h: 0.9, deco: 'gable' },
      { x: 0.1, y: 2.05, w: 0.8, d: 0.8, h: 0.7, deco: 'bricks' },
    ],
    crew: (town) => [
      { x: 1.62, y: 1.62, room: 0.62, size: 2.5, draw: (p) => drawCat(p, town.look, town.cats[0], 'sit', 'awake', town.pink) },
      { x: 2.75, y: 1.75, robot: { hands: [[-0.34, -0.86], [0.36, -0.86]], feel: 'worry', turn: -1 } },
      { x: 1.6, y: 2.75, robot: { hands: [[-0.36, -0.86], [0.34, -0.8]], feel: 'open', turn: 1 } },
      { x: 0.5, y: 2.45, z: 0.7, size: 0.8, robot: { hands: [[-0.34, -0.86], [0.4, -0.7]], feel: 'worry', turn: 1 } },
    ],
  },
  // The tower is still a fridge box inside
  {
    blocks: [
      { x: 0.5, y: 0.4, w: 1.3, d: 1.3, h: 2.6, deco: 'fridge' },
      { x: 2.15, y: 0.2, w: 0.7, d: 0.9, h: 0.8, paint: 0 },
      { x: 0.1, y: 2.1, w: 0.8, d: 0.75, h: 0.6, paint: 2, deco: 'gable' },
    ],
    crew: (town) => [
      { x: 1.15, y: 1.05, z: 2.6, robot: { hands: [[-0.36, -0.3], [0.36, -0.84]], feel: 'smile' } },
      { x: 2.5, y: 1.6, robot: { hands: [[-0.34, -0.5], [0.34, -0.4]], feel: 'open', turn: -1, held: [milk(town), null] } },
      { x: 1.65, y: 2.45, robot: { hands: [[-0.34, -0.44], [0.3, -0.84]], feel: 'smile', turn: 0.6 } },
    ],
  },
  // The scarf of parcel tape has not ended yet
  {
    blocks: [
      { x: 0.1, y: 0.1, w: 1, d: 1, h: 1.1, paint: 3 },
      { x: 1.6, y: 0.2, w: 1.1, d: 0.8, h: 1.7 },
      { x: 0.15, y: 1.7, w: 0.9, d: 1, h: 0.5, deco: 'plain' },
    ],
    crew: (town) => [
      { x: 0.6, y: 2.2, z: 0.5, size: 1.3, robot: { hands: [[-0.36, -0.5], [0.3, -0.76]], feel: 'smile', scarf: true, turn: 0.4 } },
      { x: 2.2, y: 2.3, robot: { hands: [[-0.32, -0.46], [0.3, -0.42]], feel: 'open', turn: -1, held: [roll(town), null] } },
      { x: 2.15, y: 0.6, z: 1.7, size: 0.9, robot: { hands: [[-0.36, -0.8], [0.36, -0.36]], feel: 'smile', scarf: true, turn: -0.5 } },
    ],
  },
  // A bridge for those who hurry
  {
    blocks: [
      { x: 0.1, y: 0.9, w: 0.8, d: 0.9, h: 1.3, paint: 2 },
      { x: 2.1, y: 0.9, w: 0.8, d: 0.9, h: 1.3, paint: 0 },
      { x: 0.1, y: 1.05, z: 1.3, w: 2.8, d: 0.6, h: 0.14, deco: 'plain' },
      { x: 1.1, y: 0.02, w: 0.8, d: 0.6, h: 1, deco: 'gable' },
    ],
    crew: (town) => [
      { x: 0.65, y: 1.35, z: 1.44, robot: { hands: [[-0.36, -0.36], [0.36, -0.5]], feel: 'smile', turn: 1, lean: 0.12, held: [null, (p) => {
        p.box(town.lids[1], -0.12, -0.02, 0.24, 0.17, 0.02);
        p.line(town.look.ink, 0.024, [-0.04, -0.04], [0.04, -0.04]);
      }] } },
      { x: 1.95, y: 1.35, z: 1.44, robot: { hands: [[-0.3, -0.84], [0.36, -0.4]], feel: 'open', turn: -1 } },
      { x: 1.5, y: 2.5, robot: { hands: [[-0.36, -0.5], [0.36, -0.82]], feel: 'smile', turn: 0.4 } },
    ],
  },
  // The bricks are drawn by hand
  {
    blocks: [
      { x: 0.1, y: 0.1, w: 0.75, d: 0.75, h: 1.9, deco: 'castle' },
      { x: 0.85, y: 0.25, w: 1.2, d: 0.45, h: 1.05, deco: 'castle' },
      { x: 2.05, y: 0.1, w: 0.8, d: 0.75, h: 1.6, deco: 'castle' },
      { x: 0.1, y: 1.6, w: 0.7, d: 0.8, h: 0.45, paint: 4, deco: 'plain' },
    ],
    crew: (town) => [
      { x: 1.4, y: 1.4, robot: { hands: [[-0.34, -0.84], [0.34, -0.36]], feel: 'smile', turn: -0.8, held: [pencil(town), null] } },
      { x: 0.45, y: 2, z: 0.45, robot: { hands: [[-0.34, -0.36], [0.3, -0.84]], feel: 'open', turn: 1 } },
      { x: 2.72, y: 1.5, robot: { hands: [[-0.3, -0.34], [0.3, -0.34]], feel: 'sleep', lean: 0.14 } },
    ],
  },
  // It fits, so it is a house for a cat
  {
    blocks: [
      { x: 0.75, y: 0.75, w: 1.55, d: 1.55, h: 0.85, deco: 'open', inside: (p, town) => p.at(0, 0.5, 2.1, (q) => drawCat(q, town.look, town.cats[1], 'sit', 'sleep', town.pink), 0, false, 0.01) },
      { x: 0.02, y: 0.02, w: 0.6, d: 0.6, h: 1.3, paint: 4 },
    ],
    crew: () => [
      { x: 2.72, y: 1.1, robot: { hands: [[-0.34, -0.8], [0.32, -0.4]], feel: 'smile', turn: -1 } },
      { x: 0.55, y: 2.65, robot: { hands: [[-0.32, -0.4], [0.16, -0.58]], feel: 'open', turn: 0.8 } },
      { x: 2.05, y: 2.7, robot: { hands: [[-0.16, -0.56], [0.16, -0.56]], feel: 'sleep' } },
    ],
  },
  // A new colleague has come by post
  {
    blocks: [
      { x: 0.1, y: 0.1, w: 1, d: 1.1, h: 1.9 },
      { x: 1.7, y: 0.15, w: 1, d: 0.9, h: 1.1, paint: 1, deco: 'gable' },
      { x: 1.35, y: 1.5, w: 0.9, d: 0.9, h: 0.6, deco: 'open', inside: (p, town, own) => p.at(0, 0.36, 1.06, (q) => robot(q, town, { hands: [[-0.36, -0.86], [0.38, -0.84]], feel: 'smile' }, own), 0, false, 0.019) },
    ],
    crew: (town) => [
      { x: 0.5, y: 2.3, robot: { hands: [[-0.36, -0.8], [0.36, -0.5]], feel: 'smile', turn: 1 } },
      { x: 2.75, y: 1.75, robot: { hands: [[-0.34, -0.56], [0.34, -0.36]], feel: 'open', turn: -1, held: [(p) => {
        p.poly(town.look.pale, [[-0.13, -0.2], [0.1, -0.23], [0.13, 0.05], [-0.1, 0.08]]);
        for (const y of [-0.12, -0.04]) p.line(town.edge, 0.022, [-0.07, y], [0.07, y - 0.02]);
      }, null] } },
      { x: 0.6, y: 0.6, z: 1.9, robot: { hands: [[-0.36, -0.36], [0.34, -0.84]], feel: 'smile' } },
    ],
  },
];

type Wall = (u: number, v: number) => Dot;

/** Windows are cut out, and behind some of them there is light */
function cutWindow(pen: Pen, town: Town, wall: Wall, u: number, v: number, kind: number, lit: boolean, base: string) {
  const at = (points: readonly Dot[]) => points.map(([a, b]): Dot => wall(u + a, v + b));
  const pane = lit ? town.lit : town.dark;
  if (kind === 1) pen.poly(pane, at(Array.from({ length: 12 }, (_, i) => polar(0.145, (i / 12) * TAU, 0, 0))));
  else if (kind === 2) pen.poly(pane, at([[-0.12, -0.16], [0.12, -0.16], [0.12, 0.05], [0.085, 0.13], [0, 0.17], [-0.085, 0.13], [-0.12, 0.05]]));
  else pen.poly(pane, at([[-0.12, -0.14], [0.12, -0.14], [0.12, 0.14], [-0.12, 0.14]]));
  if (kind === 3) {
    // Flaps that stay open as shutters
    for (const s of [-1, 1]) pen.poly(light(pen.look, base, 0.26), at([[s * 0.12, -0.14], [s * 0.2, -0.18], [s * 0.2, 0.1], [s * 0.12, 0.14]]));
  } else {
    pen.line(base, 0.026, wall(u, v - 0.13), wall(u, v + 0.13));
    pen.line(base, 0.026, wall(u - 0.12, v), wall(u + 0.12, v));
  }
}

/** The pen stands on the ground at the far corner of the block */
function drawBlock(pen: Pen, town: Town, block: Block, own: (k: number) => () => number, windowKinds: number) {
  const { w, d, h, paint, deco = 'windows', inside } = block;
  const { look, card, edge, tape } = town;
  const skin = paint === undefined ? card : town.paints[paint % town.paints.length];
  const at = (x: number, y: number, z: number): Dot => [...iso(x, y, z)] as unknown as Dot;
  const left: Wall = (u, v) => at(u, d, v);
  const right: Wall = (u, v) => at(w, d - u, v);
  const face = (color: string, points: readonly Dot[]) => pen.form(color, (c) => {
    points.forEach(([a, b], i) => (i ? c.lineTo(a, b) : c.moveTo(a, b)));
    c.closePath();
  }, 0.024, edge);
  if (deco === 'open') {
    face(skin.right, [at(0, 0, h), at(0, d, h), at(-0.3, d, h + 0.16), at(-0.3, 0, h + 0.16)]);
    face(skin.left, [at(0, 0, h), at(w, 0, h), at(w, -0.3, h + 0.16), at(0, -0.3, h + 0.16)]);
    face(town.inside, [at(0, 0, h), at(w, 0, h), at(w, d, h), at(0, d, h)]);
    const [cx, cy] = at(w / 2, d / 2, h);
    if (inside) {
      const more = own(90);
      const mine = rolls(more, 4);
      pen.at(cx, cy, 1, (p) => inside(p, town, mine), 0, false, 0.02);
    }
  }
  face(skin.left, [left(0, 0), left(w, 0), left(w, h), left(0, h)]);
  face(skin.right, [right(0, 0), right(d, 0), right(d, h), right(0, h)]);
  if (deco === 'open') {
    face(skin.top, [at(0, d, h), at(w, d, h), at(w, d + 0.26, h - 0.2), at(0, d + 0.26, h - 0.2)]);
    face(lerpColor(skin.top, skin.right, 0.4), [at(w, 0, h), at(w, d, h), at(w + 0.26, d, h - 0.2), at(w + 0.26, 0, h - 0.2)]);
    // This side up
    for (const u of [w * 0.4, w * 0.6]) pen.poly(edge, ([[-0.02, 0.06], [0.02, 0.06], [0.02, 0.2], [0.07, 0.2], [0, 0.3], [-0.07, 0.2], [-0.02, 0.2]] as Dot[]).map(([a, b]) => left(u + a, b)), 0);
  } else if (deco === 'gable') {
    const high = h + d * 0.55;
    face(skin.right, [right(0, h), right(d, h), at(w, d / 2, high)]);
    const slope = town.paints[((paint ?? 0) + 2) % town.paints.length];
    face(slope.top, [at(-0.06, d + 0.08, h - 0.08), at(w + 0.06, d + 0.08, h - 0.08), at(w + 0.06, d / 2, high), at(-0.06, d / 2, high)]);
    for (let u = 0.1; u < w; u += 0.16) pen.line(slope.left, 0.026, at(u, d + 0.04, h - 0.04), at(u, d / 2, high));
  } else {
    face(skin.top, [at(0, 0, h), at(w, 0, h), at(w, d, h), at(0, d, h)]);
    if (h > 0.3) {
      // One strip of tape over the lid and down the wall
      const [a, b] = [w / 2 - 0.07, w / 2 + 0.07];
      face(tape, [at(a, 0, h), at(b, 0, h), at(b, d, h), at(a, d, h)]);
      face(lerpColor(tape, skin.left, 0.3), [left(a, h), left(b, h), left(b, h - 0.16), left(a, h - 0.16)]);
    }
  }
  if (deco === 'castle') {
    for (const [count, wall] of [[Math.round(w / 0.3), left], [Math.round(d / 0.3), right]] as const) {
      const long = wall === left ? w : d;
      for (let k = 0; k < count; k += 2) {
        const [a, b] = [(k / count) * long, ((k + 1) / count) * long];
        face(wall === left ? skin.left : skin.right, [wall(a, h - 0.01), wall(b, h - 0.01), wall(b, h + 0.17), wall(a, h + 0.17)]);
      }
    }
  }
  if (deco === 'bricks' || deco === 'castle') {
    for (const [long, wall] of [[w, left], [d, right]] as const) {
      const chance = own(wall === left ? 40 : 60);
      for (let v = 0.12, k = 0; v < h - 0.12; v += 0.18, k++) for (let c = 0; c < 4; c++) {
        const drawn = chance() < 0.72;
        const u = 0.06 + c * 0.3 + (k % 2) * 0.15;
        if (!drawn || u + 0.22 > long) continue;
        const ring = [wall(u, v), wall(u + 0.22, v), wall(u + 0.22, v + 0.12), wall(u, v + 0.12)];
        pen.stroke(edge, 0.022, (t) => {
          ring.forEach(([x, y], i) => (i ? t.lineTo(x, y) : t.moveTo(x, y)));
          t.closePath();
        });
      }
    }
    return;
  }
  if (deco === 'fridge') {
    // The door stands open: shelves, milk and a light that is always on
    const [a, b, low, up] = [0.14, d - 0.14, 0.16, h - 0.2];
    face(look.pale, [right(a, low), right(b, low), right(b, up), right(a, up)]);
    face(lerpColor(look.pale, town.lit, 0.4), [right(a + 0.08, low + 0.08), right(b - 0.08, low + 0.08), right(b - 0.08, up - 0.08), right(a + 0.08, up - 0.08)]);
    const shelves = 4;
    for (let k = 0; k < shelves; k++) {
      const v = low + 0.12 + (k / shelves) * (up - low - 0.1);
      pen.line(town.steel, 0.04, right(a + 0.08, v), right(b - 0.08, v));
      const [x1, y1] = right(a + 0.28, v);
      const [x2, y2] = right(b - 0.3, v);
      if (k % 2) {
        pen.at(x1, y1 - 0.02, 1, milk(town));
        pen.ball(town.lids[1], x2, y2 - 0.12, 0.1);
      } else {
        pen.ball(town.lids[0], x1, y1 - 0.12, 0.1);
        pen.box(town.lids[2], x2 - 0.09, y2 - 0.26, 0.18, 0.24, 0.03);
      }
    }
    face(town.steel, [at(w, d - b, low), at(w + 0.6, d - b - 0.16, low), at(w + 0.6, d - b - 0.16, up), at(w, d - b, up)]);
    for (const v of [0.3, 0.62]) {
      pen.poly(look.pale, [at(w + 0.12, d - b - 0.03, h * v), at(w + 0.5, d - b - 0.13, h * v), at(w + 0.5, d - b - 0.13, h * v + 0.16), at(w + 0.12, d - b - 0.03, h * v + 0.16)]);
      const [ex, ey] = at(w + 0.3, d - b - 0.08, h * v + 0.24);
      pen.ball(town.lids[v < 0.5 ? 3 : 1], ex, ey, 0.09);
    }
  }
  if (deco === 'plain' || deco === 'open') return;
  for (const [long, wall, base] of [[w, left, skin.left], [d, right, skin.right]] as const) {
    const chance = own(wall === left ? 40 : 60);
    if (wall === right && deco === 'fridge') continue;
    const columns = Math.max(1, Math.round(long / 0.46));
    const rows = Math.max(1, Math.floor((h - 0.12) / 0.44));
    for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
      const [a, b] = [chance(), chance()];
      const u = ((c + 0.5) / columns) * long;
      const v = 0.14 + ((r + 0.5) / rows) * (h - 0.3);
      if (r === 0 && c === 0 && wall === left) {
        face(town.dark, [wall(u - 0.13, 0), wall(u + 0.13, 0), wall(u + 0.13, 0.36), wall(u - 0.13, 0.36)]);
        face(light(look, base, 0.3), [wall(u - 0.13, 0), at(u - 0.26, d + 0.2, 0), at(u - 0.26, d + 0.2, 0.36), wall(u - 0.13, 0.36)]);
      } else cutWindow(pen, town, wall, u, v, Math.floor(a * windowKinds), b < 0.62, base);
    }
  }
}

/** Lids as wheels; the pen stands in the middle of the car, which drives along x */
function car(pen: Pen, town: Town, paint: Card) {
  const slab = (x: number, y: number, z: number, w: number, d: number, h: number, skin: Card) => {
    const at = (a: number, b: number, c: number): Dot => [...iso(x + a * w, y + b * d, z + c * h)] as unknown as Dot;
    pen.poly(skin.left, [at(0, 1, 0), at(1, 1, 0), at(1, 1, 1), at(0, 1, 1)]);
    pen.poly(skin.right, [at(1, 1, 0), at(1, 0, 0), at(1, 0, 1), at(1, 1, 1)]);
    pen.poly(skin.top, [at(0, 0, 1), at(1, 0, 1), at(1, 1, 1), at(0, 1, 1)]);
  };
  slab(-0.46, -0.22, 0.1, 0.92, 0.44, 0.22, paint);
  slab(-0.3, -0.18, 0.32, 0.5, 0.36, 0.2, { top: paint.top, left: town.lit, right: town.lit });
  for (const x of [-0.26, 0.26]) {
    const [a, b] = iso(x, 0.24, 0.1);
    pen.ball(town.look.ink, a, b, 0.11, 0.12);
    pen.disc(town.look.pale, a, b, 0.045);
  }
}

interface Job {
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  draw: () => void;
}
/** Boxes that do not cut each other, the hidden ones first */
function fromBehind(jobs: readonly Job[]): Job[] {
  const before = (a: Job, b: Job) => a.x + a.w <= b.x + 0.001 || a.y + a.d <= b.y + 0.001 || a.z + a.h <= b.z + 0.001;
  const rest = [...jobs].sort((a, b) => a.x + a.y + a.z - b.x - b.y - b.z);
  const done: Job[] = [];
  while (rest.length) {
    const found = rest.findIndex((a) => rest.every((b) => a === b || !before(b, a) || before(a, b)));
    done.push(...rest.splice(Math.max(0, found), 1));
  }
  return done;
}

const PITCH = 4.4;

// scheme-mode: semantic — cardboard browns in three planes, painted parts in bright colours, lit windows in the warmest colour
export const cardboardRobotCity: PatternGenerator = {
  name: 'cardboard-robot-city',
  displayName: 'Cardboard Robot City',
  description:
    'The children have built a city of boxes, and at night the robots go to work: one wears a scarf of parcel tape, a tower is still a fridge box inside, and a cat is the monster and very good at it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const windowKinds = Math.round(getParam(options, paramDefs, 'windowKinds'));
    const robots = getParam(options, paramDefs, 'robots');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.158 * boxSize, 34, 0.02);
    const { ink, pale, night } = look;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const walls = forkPlaces(rand);
    const deck = deckOf(rand, QUARTERS.length);

    const planes = (color: string): Card => ({ top: light(look, color, 0.3), left: color, right: deep(look, color, 0.24) });
    const brown = lerpColor(lerpColor(tone(30, 0.62, 0.62), tone(10, 0.56, 0.54), 0.24), pale, night ? 0.06 : 0.2);
    const town: Town = {
      look,
      card: planes(brown),
      paints: [planes(tone(6, 0.54, 0.52)), planes(tone(204, 0.52, 0.54)), planes(tone(46, 0.76, 0.76)), planes(tone(158, 0.54, 0.54)), planes(tone(330, 0.62, 0.6))],
      edge: night ? lerpColor(tone(24, 0.3, 0.26), ink, 0.5) : lerpColor(tone(24, 0.32, 0.26), ink, 0.3),
      tape: lerpColor(tone(44, 0.82, 0.84), pale, 0.42),
      lit: tone(48, 0.84, 0.86),
      dark: lerpColor(tone(250, 0.28, 0.24), ink, 0.45),
      cup: pale,
      steel: lerpColor(tone(212, 0.6, 0.6), pale, 0.26),
      lids: [tone(6, 0.52, 0.48), tone(46, 0.76, 0.78), tone(204, 0.48, 0.5), tone(150, 0.5, 0.5)],
      inside: lerpColor(deep(look, brown, 0.5), ink, 0.2),
      pink: tone(350, 0.68, 0.66),
      cats: [
        { base: tone(26, 0.6, 0.62), mark: tone(20, 0.4, 0.42), second: pale, belly: pale, eye: tone(90, 0.76, 0.76), kind: 'tabby' },
        { base: lerpColor(tone(230, 0.36, 0.34), night ? pale : ink, night ? 0.12 : 0.62), mark: pale, second: pale, belly: pale, eye: tone(48, 0.84, 0.84), kind: 'bib' },
      ],
    };
    const road = night ? lerpColor(ink, tone(236, 0.4, 0.36), 0.42) : lerpColor(tone(236, 0.42, 0.38), ink, 0.12);
    const dash = lerpColor(road, pale, night ? 0.5 : 0.6);
    const floor = night ? lerpColor(ink, tone(160, 0.42, 0.42), 0.6) : lerpColor(tone(150, 0.6, 0.6), pale, 0.42);
    const kerb = night ? lerpColor(floor, ink, 0.4) : lerpColor(floor, ink, 0.3);

    const [stepX, stepY] = [PITCH * 0.866, PITCH * 0.5];
    const [offX, offY] = [(slideX - 0.5) * stepX * 2, (slideY - 0.5) * stepY * 2 + 1];
    const start = Math.floor(order * 210);
    pen.flat(road, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    for (const row of repeats(offY, stepY, hy, 6)) for (const col of repeats(offX, stepX, hx, stepX * 1.2)) {
      if (wrap(row + col, 2)) continue;
      const [x0, y0] = [offX + col * stepX, offY + row * stepY];
      if (!see(x0, y0 - 1.1, 4)) continue;
      const [i, j] = [(row + col) / 2, (row - col) / 2];
      const at = (x: number, y: number, z = 0): Dot => {
        const [sx, sy] = iso(x - 1.5, y - 1.5, z);
        return [x0 + sx, y0 + sy];
      };
      for (let k = 0; k < 6; k++) {
        const t = -0.6 + k * (PITCH / 6);
        pen.line(dash, 0.05, at(t, 3.7), at(t + 0.36, 3.7));
        pen.line(dash, 0.05, at(3.7, t), at(3.7, t + 0.36));
      }
      const quarter = QUARTERS[dealt(deck, start + i + j * 3)];
      const [a, b] = [-0.12, 3.12];
      pen.poly(kerb, [at(a, b), at(b, b), at(b, a), at(b, a, -0.12), at(b, b, -0.12), at(a, b, -0.12)]);
      pen.poly(floor, [at(a, a), at(b, a), at(b, b), at(a, b)]);
      const jobs: Job[] = quarter.blocks.map((block, k) => {
        const z = block.z ?? 0;
        const [px, py] = at(block.x, block.y, z);
        return { ...block, z, draw: () => pen.at(px, py, 1, (p) => drawBlock(p, town, block, (n) => walls(i, j, k * 100 + n), windowKinds), 0, false, 0.02) };
      });
      quarter.crew(town).forEach((actor, k) => {
        const own = rolls(place(i, j, k), 5);
        const { x, y, z = 0, room = 0.18, size = 1, draw } = actor;
        const who = actor.robot;
        if (who && k > 0 && own[4] >= robots) return;
        const [px, py] = at(x, y, z);
        jobs.push({
          x: x - room, y: y - room, z, w: room * 2, d: room * 2, h: size,
          draw: () => {
            if (who) pen.at(px, py + 0.06, size * 1.06, (p) => robot(p, town, who, own), 0, false, 0.02 / size);
            else if (draw) pen.at(px, py + 0.3, size, (p) => draw(p, town), 0, false, 0.024 / size);
          },
        });
      });
      for (const job of fromBehind(jobs)) job.draw();
      // Small cars on both streets
      for (const side of [0, 1]) {
        const own = rolls(place(i, j, 20 + side), 3);
        if (own[0] > 0.75) continue;
        const t = 0.4 + own[1] * 2.2;
        const [px, py] = side ? at(3.7, t) : at(t, 3.7);
        pen.at(px, py, 0.95, (p) => car(p, town, town.paints[Math.floor(own[2] * town.paints.length)]), 0, side > 0, 0.02);
      }
    }
    ctx.restore();
  },
};
