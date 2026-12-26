import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dogSize', label: 'Dog Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spotCount', label: 'Spot Count', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'fireGear', label: 'Fire Gear', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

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

interface Station {
  look: Look;
  fur: string;
  /** Colour of the spots */
  spot: string;
  red: string;
  gold: string;
  coat: string;
  steel: string;
  glass: string;
  water: string;
  dark: string;
  leaf: string;
  wood: string;
  cream: string;
  sponge: string;
  pink: string;
}

type Feel2 = 'happy' | 'shut' | 'open' | 'stern' | 'wink';
interface Dog {
  hands: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  turn?: number;
  nod?: number;
  feel?: Feel2;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  coat?: boolean;
  helmet?: boolean;
  /** Has lost its spots */
  plain?: boolean;
}

/** One unit tall on y = 0. `rolls2` gives every dog spots of its own. */
function dalmatian(pen: Pen, station: Station, dog: Dog, rolls2: readonly number[], count: number) {
  const { look, pixel } = pen;
  const { fur, spot, coat, gold, red } = station;
  const { hands, feet = [[-0.1, 0], [0.1, 0]], hip = [0, -0.2], neck = [0, -0.56], turn = 0, nod = 0, feel = 'happy', held, plain = false } = dog;
  const smallest = 1.7 / pixel;
  const n = plain ? 0 : count;
  const mark = (p: Pen, i: number, x: number, y: number, r: number, scale = 1) => {
    if (rolls2[wrap(i * 3, rolls2.length)] > n) return;
    const size = Math.max(r * (0.75 + 0.5 * rolls2[wrap(i * 5 + 1, rolls2.length)]), smallest / scale);
    p.disc(spot, x + (rolls2[wrap(i + 2, rolls2.length)] - 0.5) * r * 0.9, y + (rolls2[wrap(i + 4, rolls2.length)] - 0.5) * r * 0.9, size, size * 0.9);
  };
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const wag = turn > 0 ? -1 : 1;
  const root = at(1, wag * 0.1);
  pen.limb(fur, [root, [root[0] + wag * 0.17, root[1] - 0.02], [root[0] + wag * 0.27, root[1] - 0.2]], [0.034, 0.028, 0.012]);
  mark(pen, 1, root[0] + wag * 0.17, root[1] - 0.03, 0.022);
  for (const i of [0, 1] as const) {
    const start = at(0.98, (i ? 1 : -1) * 0.08);
    const knee = bent(start, feet[i], 0.13, 0.13, i ? 1 : -1);
    pen.limb(fur, [start, knee, feet[i]], [0.075, 0.062, 0.05]);
    pen.ball(dog.coat ? station.dark : fur, feet[i][0] + (turn ? Math.sign(turn) * 0.03 : (i ? 1 : -1) * 0.02), feet[i][1] - 0.03, 0.076, 0.04);
    mark(pen, 2 + i, knee[0], knee[1] + 0.02, 0.03);
  }
  const body = [at(-0.06, 0), at(0.02, 0.09), at(0.35, 0.135), at(0.78, 0.17), at(1.08, 0.14), at(1.2, 0), at(1.08, -0.14), at(0.78, -0.17), at(0.35, -0.135), at(0.02, -0.09)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  pen.form(fur, shape);
  pen.clip(shape, () => {
    if (dog.coat) {
      pen.at(neck[0], neck[1], 1, (b) => {
        b.flat(coat, -0.3, -0.1, 0.6, spine * 1.12 + 0.1);
        b.flat(gold, -0.3, spine * 0.62, 0.6, 0.05);
        b.flat(gold, -0.3, spine * 0.98, 0.6, 0.05);
        b.line(deep(look, coat, 0.5), 0.016, [turn * 0.06, 0], [turn * 0.06, spine * 1.2]);
        for (const y of [0.3, 0.8]) b.disc(gold, turn * 0.06, spine * y, 0.02);
      }, axis);
    } else for (const [i, [a, b]] of ([[0.3, -0.07], [0.5, 0.08], [0.82, -0.09], [0.95, 0.07], [0.68, 0], [0.24, 0.07]] as Dot[]).entries()) mark(pen, 4 + i, ...at(a, b), 0.042);
  });
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.16, neck[1] - Math.cos(lean) * 0.16, 0.2, (h) => {
    const dx = turn * 0.3;
    for (const s of [-1, 1]) {
      const own = rolls2[s < 0 ? 0 : 3] < 0.7 && !plain;
      h.limb(own ? spot : fur, [[s * 0.66, -0.56], [s * 1.12, -0.3], [s * 1.16, 0.4]], [0.2, 0.28, 0.18], 0.11);
    }
    const skull = (c: Ctx) => traceSmooth(c, [[0, -0.94], [0.62, -0.78], [0.94, -0.14], [0.78, 0.5], [0.42, 0.88], [0, 0.96], [-0.42, 0.88], [-0.78, 0.5], [-0.94, -0.14], [-0.62, -0.78]]);
    h.form(fur, skull, 0.11);
    h.clip(skull, () => {
      for (const [i, [x, y, r]] of ([[-0.5, -0.1, 0.26], [0.62, 0.22, 0.17], [0.1, -0.56, 0.17], [-0.62, 0.46, 0.14], [0.5, -0.46, 0.18]] as [number, number, number][]).entries()) mark(h, 10 + i, x + dx, y, r, 0.2);
    });
    h.disc(lerpColor(fur, look.pale, 0.5), dx * 1.6, 0.44, 0.46, 0.35);
    for (const s of [-1, 1]) {
      const [x, y] = [s * 0.4 + dx, -0.1];
      // Eyes stay clear of the spots
      h.disc(fur, x, y, 0.23, 0.25);
      if (feel === 'shut' || (feel === 'wink' && s > 0)) h.arc(look.night ? distinct(fur, [look.ink, look.pale], 90) : look.ink, 0.1, x, y + 0.06, 0.15, Math.PI + 0.1, TAU - 0.1);
      else {
        h.disc(distinct(fur, [look.ink, look.pale], 90), x, y, 0.13, 0.17);
        h.disc(fur, x - 0.04, y - 0.06, 0.045);
      }
      if (feel === 'stern') h.line(distinct(fur, [look.ink, look.pale], 90), 0.09, [x - s * 0.16, y - 0.24], [x + s * 0.18, y - 0.34]);
    }
    const line = distinct(fur, [look.ink, look.pale], 90);
    h.ball(line, dx * 1.7, 0.24, 0.2, 0.15, 0, 0.02);
    if (feel === 'open' || feel === 'wink') {
      h.blob(red, [[dx * 1.7 - 0.12, 0.6], [dx * 1.7 + 0.12, 0.6], [dx * 1.7 + 0.1, 0.92], [dx * 1.7 - 0.1, 0.92]], 0.06);
      h.line(line, 0.08, [dx * 1.7 - 0.24, 0.56], [dx * 1.7 + 0.24, 0.56]);
    } else for (const s of [-1, 1]) h.arc(line, 0.075, dx * 1.7 + s * 0.14, 0.46, 0.14, 0.15, Math.PI - 0.15);
    if (dog.helmet) {
      h.ball(red, dx * 0.4, -0.56, 1.16, 0.26, 0, 0.1);
      h.form(red, (c) => {
        c.moveTo(-0.78 + dx * 0.4, -0.6);
        c.bezierCurveTo(-0.8 + dx * 0.4, -1.5, 0.8 + dx * 0.4, -1.5, 0.78 + dx * 0.4, -0.6);
        c.quadraticCurveTo(dx * 0.4, -0.42, -0.78 + dx * 0.4, -0.6);
      }, 0.1);
      h.limb(deep(look, red, 0.24), [[-0.05 + dx * 0.4, -1.24], [0.05 + dx * 0.4, -0.66]], [0.1, 0.1], 0);
      h.ball(gold, dx * 0.9, -0.76, 0.24, 0.26, 0, 0.07);
    }
  }, lean);
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.11);
    const joint = bent(start, hands[i], 0.16, 0.15, i ? 1 : -1);
    pen.limb(fur, [start, joint, hands[i]], [0.05, 0.043, 0.038]);
    if (dog.coat) {
      pen.limb(coat, [start, joint, between(joint, hands[i], 0.4)], [0.06, 0.053, 0.05]);
      pen.limb(gold, [between(joint, hands[i], 0.3), between(joint, hands[i], 0.44)], [0.052, 0.052], 0);
    } else mark(pen, 16 + i, joint[0], joint[1], 0.024);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    pen.ball(fur, ...hands[i], 0.042);
  }
}

/** The hose has spots too */
function hose(pen: Pen, station: Station, points: readonly Dot[], w = 0.055) {
  const { look } = pen;
  pen.curve(deep(look, station.fur, 0.72), w * 2 + 0.036, points);
  pen.curve(station.fur, w * 2, points);
  const spots = sampleLimb(points, points.map(() => 1), 4);
  spots.forEach(([x, y], i) => pen.disc(station.spot, x + (i % 2 ? 0.012 : -0.012), y + (i % 3 ? 0.014 : -0.014), Math.max(w * 0.5, 1.4 / pen.pixel)));
}
function jet(pen: Pen, station: Station, from: Dot, over: Dot, to: Dot) {
  const line = Array.from({ length: 9 }, (_, i): Dot => {
    const t = i / 8;
    return [(1 - t) ** 2 * from[0] + 2 * t * (1 - t) * over[0] + t * t * to[0], (1 - t) ** 2 * from[1] + 2 * t * (1 - t) * over[1] + t * t * to[1]];
  });
  pen.limb(station.water, line, line.map((_, i) => 0.02 + i * 0.006));
  for (const [i, a] of [-2.6, -2, -1.1, -0.5].entries()) pen.disc(station.water, ...polar(0.13 + (i % 2) * 0.05, a, ...to), 0.028, 0.036);
}
const nozzle = (station: Station, turn: number) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.poly(station.gold, [[-0.1, -0.04], [0.12, -0.024], [0.12, 0.024], [-0.1, 0.04]]);
  p.box(station.gold, 0.11, -0.036, 0.04, 0.072, 0.01);
}, turn);
function steps(pen: Pen, color: string, from: Dot, to: Dot, wide: number) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  pen.at(...from, 1, (p) => {
    for (let x = 0.1; x < long; x += 0.16) p.limb(color, [[x, -wide], [x, wide]], [0.016, 0.016]);
    for (const s of [-1, 1]) p.limb(color, [[0, s * wide], [long, s * wide]], [0.024, 0.024]);
  }, Math.atan2(to[1] - from[1], to[0] - from[0]));
}
function wheel(pen: Pen, station: Station, x: number, y: number, r: number) {
  pen.ball(station.dark, x, y, r);
  pen.ball(station.steel, x, y, r * 0.56);
  pen.disc(station.red, x, y, r * 0.24);
}

interface Shift {
  station: Station;
  dog: (p: Pen, k: number, x: number, y: number, size: number, dog: Dog) => void;
  own: readonly number[];
}

/** Scenes about 2.3 wide and up to 1.9 high, on y = 0 */
const CALLS: readonly ((pen: Pen, shift: Shift) => void)[] = [
  // The engine
  (pen, { station, dog }) => {
    const { red, steel, glass, gold, dark } = station;
    steps(pen, steel, [-0.9, -1.06], [1.06, -1.66], 0.085);
    dog(pen, 0, 0.72, -1.52, 0.6, { hands: [[-0.1, -0.24], [0.3, -0.5]], turn: 0.8, coat: true, helmet: true, held: [null, nozzle(station, -0.3)] });
    dog(pen, 1, -0.62, -0.84, 0.66, { hands: [[-0.24, -0.62], [0.24, -0.64]], feel: 'open', helmet: true, coat: true });
    pen.box(red, -1.14, -0.9, 1.5, 0.7, 0.05);
    pen.form(red, (c) => c.roundRect(0.3, -1.12, 0.82, 0.92, [0.08, 0.2, 0.06, 0.04]));
    pen.box(glass, 0.4, -1.02, 0.36, 0.36, 0.05);
    pen.box(glass, 0.82, -1.02, 0.22, 0.36, [0.03, 0.12, 0.03, 0.03]);
    pen.clip((c) => c.roundRect(0.4, -1.02, 0.36, 0.36, 0.05), () => dog(pen, 2, 0.57, -0.38, 0.62, { hands: [[-0.1, -0.3], [0.2, -0.3]], turn: 0.7, helmet: true }));
    pen.flat(gold, -1.14, -0.46, 2.26, 0.07);
    for (const [i, x] of [-1, -0.62, -0.24].entries()) {
      pen.box(steel, x, -0.82, 0.3, 0.28, 0.03);
      if (i === 1) for (const k of [0, 1, 2]) pen.arc(station.spot, 0.03, x + 0.15, -0.68, 0.03 + k * 0.04, 0, TAU);
      else for (const y of [-0.76, -0.69, -0.62]) pen.line(deep(pen.look, steel, 0.4), 0.02, [x + 0.05, y], [x + 0.25, y]);
    }
    pen.form(glass, (c) => {
      c.arc(0.58, -1.13, 0.09, Math.PI, TAU);
      c.closePath();
    });
    pen.ball(gold, 1.08, -0.34, 0.06);
    pen.box(dark, 1.04, -0.26, 0.16, 0.1, 0.03);
    for (const x of [-0.76, 0.68]) wheel(pen, station, x, -0.15, 0.2);
  },
  // And it is a birthday cake
  (pen, { station, dog }) => {
    const { cream, sponge, pink, gold, red } = station;
    const tier = (x: number, y: number, w: number, h: number, icing: string) => {
      pen.box(sponge, x - w / 2, y - h, w, h, 0.04);
      pen.flat(cream, x - w / 2, y - h * 0.4, w, h * 0.16);
      pen.form(icing, (c) => {
        c.moveTo(x - w / 2 - 0.02, y - h);
        const n = Math.round(w / 0.17);
        c.lineTo(x - w / 2 - 0.02, y - h * 0.72);
        for (let i = 0; i < n; i++) c.quadraticCurveTo(x - w / 2 + ((i + 0.5) * w) / n, y - h * (i % 2 ? 0.44 : 0.3), x - w / 2 + ((i + 1) * w) / n + (i === n - 1 ? 0.02 : 0), y - h * 0.72);
        c.lineTo(x + w / 2 + 0.02, y - h);
        c.quadraticCurveTo(x, y - h - 0.09, x - w / 2 - 0.02, y - h);
      });
    };
    pen.box(station.steel, -0.86, -0.08, 1.72, 0.08, 0.04);
    tier(0, -0.08, 1.5, 0.5, pink);
    tier(0, -0.56, 1.02, 0.44, cream);
    for (const x of [-0.6, -0.3, 0, 0.3, 0.6]) pen.ball(red, x, -0.6 + (Math.abs(x) < 0.5 ? -0.42 : 0), 0.055);
    for (const [i, x] of [-0.34, 0, 0.34].entries()) {
      const candle = station[(['gold', 'water', 'gold'] as const)[i]];
      pen.box(candle, x - 0.045, -1.36, 0.09, 0.34, 0.02);
      for (const y of [-1.28, -1.18, -1.08]) pen.line(pen.look.pale, 0.03, [x - 0.035, y + 0.02], [x + 0.035, y - 0.02]);
      const flame = near(pen.look, 28, 0.62);
      pen.blob(flame, [[x, -1.76], [x + 0.13, -1.54], [x + 0.1, -1.4], [x, -1.36], [x - 0.1, -1.4], [x - 0.13, -1.54]]);
      pen.blob(gold, [[x, -1.6], [x + 0.06, -1.48], [x, -1.39], [x - 0.06, -1.48]], 0);
    }
    dog(pen, 0, -0.98, 0, 0.78, { hands: [[-0.06, -0.42], [0.24, -0.52]], turn: 0.8, feel: 'stern', coat: true, helmet: true, held: [null, nozzle(station, -0.9)] });
    jet(pen, station, [-0.7, -0.52], [-0.74, -1.66], [-0.38, -1.6]);
    // Tasting is part of the job
    dog(pen, 1, 1, 0, 0.72, { hands: [[-0.3, -0.42], [0.2, -0.3]], turn: -0.8, feel: 'wink', helmet: true, held: [(h) => h.ball(pink, -0.03, -0.02, 0.05), null] });
  },
  // Down a leg instead of the pole
  (pen, { station, dog, own }) => {
    const trouser = own[1] < 0.5 ? station.coat : station.leaf;
    pen.form(trouser, (c) => {
      c.moveTo(-0.32, -2.3);
      c.lineTo(0.3, -2.3);
      c.lineTo(0.26, -0.72);
      c.lineTo(-0.28, -0.72);
      c.closePath();
    });
    for (const x of [-0.14, 0.1]) pen.line(light(pen.look, trouser, 0.3), 0.03, [x, -2.3], [x, -0.76]);
    pen.box(light(pen.look, trouser, 0.2), -0.33, -0.8, 0.64, 0.13, 0.03);
    const sock = (c: Ctx) => c.rect(-0.19, -0.67, 0.36, 0.42);
    pen.form(station.cream, sock);
    pen.clip(sock, () => {
      for (const y of [-0.6, -0.44, -0.28]) pen.flat(station.red, -0.2, y, 0.4, 0.08);
    });
    pen.form(station.dark, (c) => {
      c.moveTo(-0.26, -0.3);
      c.lineTo(0.2, -0.3);
      c.quadraticCurveTo(0.36, -0.22, 0.66, -0.17);
      c.quadraticCurveTo(0.8, -0.12, 0.78, 0);
      c.lineTo(-0.28, 0);
      c.closePath();
    });
    pen.line(station.steel, 0.03, [0.2, -0.2], [0.36, -0.27]);
    dog(pen, 0, -0.02, -0.98, 0.78, { hands: [[-0.27, -0.56], [0.27, -0.56]], feet: [[-0.26, -0.02], [0.26, -0.02]], hip: [0, -0.22], feel: 'open', coat: true, helmet: true });
    for (const s of [-1, 1]) for (const y of [-1.6, -1.44]) pen.line(station.steel, 0.026, [s * 0.4, y - 0.14], [s * 0.4, y]);
    dog(pen, 1, -0.82, 0, 0.74, { hands: [[-0.24, -0.66], [0.26, -0.68]], turn: 0.7, feel: 'open', helmet: true });
    dog(pen, 2, 1.02, 0, 0.66, { hands: [[-0.2, -0.3], [0.18, -0.28]], turn: -0.8, feel: 'shut' });
  },
  // The cat calls for no reason
  (pen, { station, dog }) => {
    const { leaf, wood, look } = station;
    pen.limb(wood, [[0.3, 0], [0.34, -0.7], [0.3, -1.2]], [0.13, 0.1, 0.07]);
    pen.limb(wood, [[0.32, -0.74], [-0.2, -0.88], [-0.5, -0.92]], [0.06, 0.05, 0.034]);
    for (const [x, y, r] of [[0.02, -1.5, 0.34], [0.62, -1.48, 0.36], [0.34, -1.72, 0.4], [0.82, -1.2, 0.26]]) pen.ball(leaf, x, y, r);
    for (const [x, y] of [[0.1, -1.64], [0.44, -1.84], [0.72, -1.56], [0.84, -1.24], [0.3, -1.5]]) pen.arc(light(look, leaf, 0.35), 0.03, x, y, 0.08, Math.PI, TAU);
    const orange = near(look, 26, 0.6);
    pen.at(-0.24, -0.93, 0.62, (p) => drawCat(p, look, { base: orange, mark: deep(look, orange, 0.4), second: look.pale, belly: look.pale, eye: near(look, 70, 0.75), kind: 'tabby' }, 'sit', 'happy', station.pink), 0, false, 0.03);
    pen.limb(station.red, [[-0.42, -1.38], [-0.49, -1.24], [-0.42, -1.12]], [0.045, 0.026, 0.045]);
    pen.curve(station.red, 0.024, [[-0.42, -1.1], [-0.52, -1], [-0.46, -0.9], [-0.56, -0.8], [-0.5, -0.7]]);
    steps(pen, station.steel, [-0.6, 0], [-0.3, -0.86], 0.09);
    dog(pen, 0, -0.5, -0.22, 0.72, { hands: [[-0.12, -0.5], [0.24, -0.66]], turn: 0.5, feel: 'stern', coat: true, helmet: true, feet: [[-0.08, 0], [0.1, -0.08]] });
    dog(pen, 1, 0.94, 0, 0.74, { hands: [[-0.26, -0.3], [0.2, -0.26]], turn: -0.7, feel: 'shut', helmet: true });
  },
  // Spare spots are kept in a tin
  (pen, { station, dog }) => {
    const { steel, spot, gold } = station;
    for (const [x, y, r] of [[-0.24, -0.98, 0.13], [0, -1.05, 0.15], [0.22, -0.98, 0.12], [-0.1, -0.92, 0.12], [0.12, -0.92, 0.13]]) pen.ball(spot, x, y, r, r * 0.9, 0, 0.02);
    pen.box(steel, -0.42, -0.88, 0.84, 0.88, 0.05);
    pen.flat(gold, -0.41, -0.7, 0.82, 0.52);
    for (const [x, y, r] of [[-0.17, -0.47, 0.05], [-0.06, -0.57, 0.055], [0.07, -0.57, 0.055], [0.18, -0.47, 0.05]]) pen.disc(spot, x, y, r);
    pen.disc(spot, 0, -0.38, 0.13, 0.1);
    pen.ball(steel, 0, -0.88, 0.43, 0.06);
    pen.at(0.52, -0.2, 1, (p) => p.ball(steel, 0, 0, 0.09, 0.3), 0.3);
    // One dog has come out of the wash without any
    dog(pen, 0, -0.86, 0, 0.8, { hands: [[-0.18, -0.2], [0.12, -0.24]], turn: 0.4, feel: 'shut', plain: true });
    pen.disc(spot, -0.92, -0.36, 0.045);
    dog(pen, 1, 0.98, 0, 0.8, { hands: [[-0.36, -0.74], [0.2, -0.3]], turn: -0.8, feel: 'open', coat: true, helmet: true, held: [(h) => h.ball(spot, -0.06, -0.04, 0.085, 0.075, 0, 0.02), null] });
  },
  // Tied up in the hose
  (pen, { station, dog }) => {
    const { red, gold } = station;
    dog(pen, 0, -0.1, 0, 0.94, { hands: [[-0.3, -0.7], [0.3, -0.7]], feel: 'open', helmet: true });
    hose(pen, station, [[0.62, -0.3], [0.3, -0.1], [-0.2, -0.14], [-0.44, -0.3], [-0.1, -0.44], [0.26, -0.36], [0.16, -0.2], [-0.3, -0.2], [-0.66, -0.06], [-1.1, -0.06]], 0.06);
    pen.box(red, 0.66, -0.56, 0.32, 0.56, 0.04);
    pen.form(red, (c) => {
      c.arc(0.82, -0.56, 0.18, Math.PI, TAU);
      c.closePath();
    });
    pen.box(gold, 0.62, -0.6, 0.4, 0.07, 0.03);
    pen.box(gold, 0.62, -0.07, 0.4, 0.07, 0.03);
    pen.ball(gold, 0.82, -0.77, 0.05);
    pen.ball(gold, 0.68, -0.32, 0.09);
    dog(pen, 1, -0.84, 0, 0.66, { hands: [[-0.2, -0.3], [0.32, -0.46]], turn: 0.8, feel: 'shut', helmet: true, coat: true });
  },
  // The watch at the bell, and the buckets of the small ones
  (pen, { station, dog }) => {
    const { red, gold, cream, dark, glass } = station;
    pen.box(red, -0.96, -1.5, 1.1, 1.5, [0.55, 0.55, 0, 0]);
    pen.box(dark, -0.8, -1.28, 0.78, 1.28, [0.39, 0.39, 0, 0]);
    for (const y of [-0.98, -0.74]) pen.line(red, 0.03, [-0.8, y], [-0.02, y]);
    pen.box(glass, -0.7, -0.94, 0.58, 0.16, 0.02);
    dog(pen, 0, -0.4, 0, 0.84, { hands: [[-0.2, -0.28], [0.34, -0.98]], feel: 'open', coat: true, helmet: true });
    pen.line(gold, 0.03, [-0.1, -0.84], [-0.06, -1.06]);
    pen.form(gold, (c) => {
      c.moveTo(-0.24, -1.08);
      c.quadraticCurveTo(-0.16, -1.14, -0.16, -1.28);
      c.quadraticCurveTo(-0.06, -1.44, 0.04, -1.28);
      c.quadraticCurveTo(0.04, -1.14, 0.12, -1.08);
      c.closePath();
    });
    for (const [k, x] of [0.48, 0.94].entries()) dog(pen, k + 1, x, 0, 0.6 - k * 0.08, { hands: [[-0.16, -0.3], [0.26, -0.3]], turn: -0.6, feel: k ? 'open' : 'happy', helmet: k === 0, held: [null, (h) => {
      h.arc(dark, 0.018, 0.02, 0.06, 0.08, Math.PI, TAU);
      h.poly(red, [[-0.09, 0.06], [0.13, 0.06], [0.09, 0.26], [-0.05, 0.26]]);
      h.ball(cream, 0.02, 0.06, 0.11, 0.03);
    }] });
  },
];

const [WIDE, HIGH] = [2.62, 2.1];

// scheme-mode: semantic — a pale street from the ground, white dogs, dark spots, and red for everything on duty
export const dalmatianFireCrew: PatternGenerator = {
  name: 'dalmatian-fire-crew',
  displayName: 'Dalmatian Fire Crew',
  description:
    'The dalmatians race to the fire and it is a birthday cake: one slides down a leg instead of the pole, the hose has spots as well, a cat calls for no reason, and the spare spots are kept in a tin.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const dogSize = getParam(options, paramDefs, 'dogSize');
    const spotCount = getParam(options, paramDefs, 'spotCount');
    const fireGear = getParam(options, paramDefs, 'fireGear');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.245 * dogSize, 48, 0.02);
    const { ink, pale, night } = look;
    const [slideX, slideY, order, hour] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const coats = forkPlaces(rand);
    const deck = deckOf(rand, CALLS.length);

    const station: Station = {
      look,
      fur: lerpColor(pale, '#ffffff', look.single ? 0 : 0.4),
      spot: lerpColor(ink, pale, 0.06),
      red: tone(4, 0.48, 0.34),
      gold: tone(45, 0.78, 0.84),
      coat: tone(214, 0.36, 0.2),
      steel: lerpColor(pale, tone(212, 0.56, 0.5), 0.42),
      glass: tone(196, 0.76, 0.76),
      water: tone(200, 0.66, 0.64),
      dark: lerpColor(ink, pale, 0.14),
      leaf: tone(140, 0.46, 0.44),
      wood: tone(26, 0.4, 0.34),
      cream: lerpColor(pale, tone(46, 0.88, 0.92), 0.25),
      sponge: tone(34, 0.66, 0.62),
      pink: tone(348, 0.74, 0.74),
    };
    const start = Math.floor(order * 84);
    const hues = [[200, 44, 345], [150, 200, 30], [44, 345, 210]][Math.floor(hour * 3)];
    const walls = hues.map((hue) => (night ? lerpColor(ink, tone(hue, 0.46, 0.5), 0.36) : lerpColor(tone(hue, 0.82, 0.8), pale, 0.34)));
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.8];
    const [x0, w0] = [-hx - 0.1, hx * 2 + 0.2];
    pen.flat(walls[0], x0, -hy - 0.1, w0, hy * 2 + 0.2);
    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y = offY + row * HIGH;
      const wall = walls[wrap(row, 3)];
      pen.flat(wall, x0, y - HIGH + 0.14, w0, HIGH);
      // The town behind, in one quiet tone
      const town = night ? lerpColor(wall, pale, 0.1) : lerpColor(wall, ink, 0.08);
      const lit = night ? lerpColor(town, station.gold, 0.4) : lerpColor(wall, pale, 0.4);
      for (const k of repeats(offX, 0.86, hx, 1)) {
        const own = rolls(coats(row, k, 99), 3);
        const [x, high] = [offX + k * 0.86, 0.7 + own[0] * 0.7];
        pen.flat(town, x, y - high, 0.8, high);
        if (own[1] < 0.5) pen.facet(town, [x - 0.04, y - high], [x + 0.4, y - high - 0.3], [x + 0.84, y - high]);
        for (const [a, b] of [[0.16, 0.16], [0.48, 0.16], [0.16, 0.46], [0.48, 0.46]]) pen.flat(lit, x + a, y - high + b, 0.17, 0.18, 0.02);
      }
      const road = night ? lerpColor(ink, pale, 0.2) : lerpColor(tone(212, 0.6, 0.6), pale, 0.2);
      pen.box(road, x0, y - 0.05, w0, 0.32, 0);
      pen.flat(lerpColor(road, pale, 0.4), x0, y - 0.05, w0, 0.045);
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      for (const col of repeats(shift, WIDE, hx, WIDE * 0.6)) {
        const x = shift + col * WIDE;
        if (!see(x, y - 0.9, 1.6)) continue;
        const own = rolls(place(row, col), 6);
        const which = dealt(deck, start + col + row * 3);
        const shiftOf: Shift = {
          station,
          own,
          dog: (p, k, px, py, size, dog) => {
            const mine = rolls(coats(row, col, k), 19);
            const dressed = mine[18] < fireGear;
            p.at(px, py, size, (q) => dalmatian(q, station, { ...dog, coat: dog.coat && dressed, helmet: dog.helmet && dressed }, mine, spotCount), 0, false, 0.026);
          },
        };
        pen.at(x, y, 1, (p) => CALLS[which](p, shiftOf));
      }
      // One long hose along the kerb
      const kerb = repeats(offX, 0.44, hx, 4);
      // Begins at every sixth step, so that the spots keep their places on a wider picture
      const line = kerb.slice(wrap(-kerb[0], 6)).map((k): Dot => [offX + k * 0.44, y + 0.13 + Math.sin(k * 1.3 + row * 2) * 0.055]);
      hose(pen, station, line, 0.05);
    }
    ctx.restore();
  },
};
