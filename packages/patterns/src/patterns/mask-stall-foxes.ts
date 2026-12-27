import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'maskSize', label: 'Mask Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'maskKinds', label: 'Mask Kinds', min: 5, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'buyers', label: 'Buyers', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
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
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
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
/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';
interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
}

/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};

/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else if (kind === 'goat') pen.limb(muzzle, [[s * 0.66, -0.42], [s * 1.1, -0.46], [s * 1.46, -0.22]], [0.15, 0.2, 0.05]);
    else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

// ── Shapes and cloth ─────────

/** A closed outline with straight edges */
const outline = (points: readonly Dot[]) => (c: Ctx) => {
  c.moveTo(...points[0]);
  for (const point of points.slice(1)) c.lineTo(...point);
  c.closePath();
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

// ── The scene ─────────

/** The endless plane with the colours that most things on it need */
interface Kit extends Scene {
  look: Look;
  tone: Tone;
  cloths: readonly string[];
  white: string;
  line: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  wood: string;
  pink: string;
}

/** Puts the origin in the middle and makes one unit `share` of the short side. The caller restores the context. */
function openKit(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Kit {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const { ink, pale, single, night } = look;
  const tone = toneOf(look);
  return {
    ...openScene(options, ctx, look, unitOf(options, granularity, share, smallest), rim),
    look,
    tone,
    cloths: dyes(look, night ? 0.56 : 0.5),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, near(look, 20, 0.2), 0.2),
    gold: tone(44, 0.74, 0.8),
    red: tone(4, 0.5, 0.4),
    blue: tone(212, 0.44, 0.34),
    green: tone(150, 0.44, 0.5),
    wood: tone(26, 0.44, 0.44),
    pink: tone(350, 0.7, 0.72),
  };
}

// ── Faces of people, for sale. A mask has a radius of one. ─────────

type Look3 = 'dots' | 'tired' | 'laugh' | 'shut' | 'wink' | 'cross' | 'stars' | 'wide';

interface Mask {
  skin: string;
  hair: string;
  second: string;
}

/** One of fourteen faces */
function mask(pen: Pen, kit: Kit, kind: number, { skin, hair, second }: Mask) {
  const { look, white, line, red, gold, blue } = kit;
  const dark = distinct(skin, [look.ink, look.pale], 100);
  const soft = lerpColor(skin, red, 0.4);
  const trace = (c: Ctx) => traceSmooth(c, [[0, -1], [0.66, -0.82], [0.93, -0.16], [0.78, 0.5], [0, 0.98], [-0.78, 0.5], [-0.93, -0.16], [-0.66, -0.82]]);
  const eyes = (how: Look3) => {
    for (const s of [-1, 1]) {
      const x = s * 0.36;
      if (how === 'tired') {
        pen.arc(dark, 0.09, x, -0.14, 0.17, 0.1, Math.PI - 0.1);
        pen.arc(soft, 0.09, x, 0.06, 0.2, 0.4, Math.PI - 0.4);
      } else if (how === 'laugh') pen.arc(dark, 0.1, x, 0, 0.17, Math.PI, TAU);
      else if (how === 'shut') pen.arc(dark, 0.09, x, -0.12, 0.16, 0.15, Math.PI - 0.15);
      else if (how === 'wink' && s > 0) pen.line(dark, 0.1, [x - 0.17, -0.04], [x + 0.17, -0.1]);
      else pen.disc(dark, x, -0.06, how === 'wide' ? 0.11 : 0.09, how === 'wide' ? 0.17 : 0.13);
      if (how === 'cross') pen.line(dark, 0.09, [x - s * 0.2, -0.24], [x + s * 0.2, -0.36]);
    }
  };
  const cheeks = () => [-1, 1].forEach((s) => pen.disc(soft, s * 0.58, 0.24, 0.18, 0.13));
  const nose = (r = 0.09, color = soft) => pen.ball(color, 0, 0.12, r, r * 1.1, 0, 0);
  const smile = (r = 0.26, y = 0.34) => pen.arc(dark, 0.09, 0, y, r, 0.3, Math.PI - 0.3);
  const top = (points: readonly Dot[], color = hair) => pen.clip(trace, () => pen.blob(color, points, 0));
  const fringe = () => top([[-1.1, -0.1], [-0.7, -0.5], [-0.2, -0.46], [0.3, -0.62], [0.72, -0.4], [1.1, -0.1], [1, -1.2], [-1, -1.2]]);
  if (kind === 6) for (const s of [-1, 1]) pen.ball(hair, s * 0.8, -0.74, 0.36);
  if (kind === 10) for (const s of [-1, 1]) pen.limb(hair, [[s * 0.8, -0.2], [s * 1.06, 0.4], [s * 0.94, 0.98]], [0.2, 0.2, 0.08]);
  if (kind === 5) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.9 + i * 0.15)), 0.32);
  // Paper has a pale edge and hangs on a cord
  pen.blob(white, [[0, -1.12], [0.75, -0.93], [1.06, -0.18], [0.9, 0.57], [0, 1.11], [-0.9, 0.57], [-1.06, -0.18], [-0.75, -0.93]]);
  pen.form(skin, trace, 0.03);
  if (kind === 0) {
    // The tired clerk: bags under the eyes, a neat parting, a pen behind the ear
    top([[-1.1, 0], [-0.8, -0.44], [-0.36, -0.66], [0.2, -0.56], [0.8, -0.5], [1.1, 0], [1, -1.2], [-1, -1.2]]);
    eyes('tired');
    nose();
    pen.line(dark, 0.08, [-0.2, 0.54], [0.2, 0.52]);
    pen.line(gold, 0.1, [0.72, -0.44], [1.08, -0.14]);
  } else if (kind === 1) {
    fringe();
    eyes('laugh');
    cheeks();
    pen.form(dark, (c) => {
      c.arc(0, 0.3, 0.34, 0, Math.PI);
      c.closePath();
    }, 0);
    pen.flat(white, -0.27, 0.3, 0.54, 0.1);
  } else if (kind === 2) {
    // Moustache and a shiny head
    pen.disc(light(look, skin, 0.6), -0.3, -0.66, 0.2, 0.1, -0.4);
    for (const s of [-1, 1]) {
      pen.limb(hair, [[0, 0.32], [s * 0.3, 0.3], [s * 0.6, 0.12]], [0.11, 0.15, 0.03], 0);
      pen.line(hair, 0.12, [s * 0.22, -0.32], [s * 0.5, -0.34]);
    }
    eyes('dots');
    nose(0.13);
  } else if (kind === 3) {
    fringe();
    for (const s of [-1, 1]) {
      pen.disc(withAlpha(blue, 0.28), s * 0.37, -0.04, 0.27);
      pen.arc(red, 0.09, s * 0.37, -0.04, 0.27, 0, TAU);
    }
    pen.line(red, 0.09, [-0.1, -0.06], [0.1, -0.06]);
    eyes('dots');
    smile(0.2);
  } else if (kind === 4) {
    // Grandmother
    top([[-1.1, 0.1], [-0.74, -0.34], [0, -0.7], [0.74, -0.34], [1.1, 0.1], [1, -1.2], [-1, -1.2]], lerpColor(look.pale, look.ink, 0.18));
    pen.ball(lerpColor(look.pale, look.ink, 0.18), 0, -1.06, 0.3);
    eyes('shut');
    cheeks();
    for (const s of [-1, 1]) pen.arc(soft, 0.06, s * 0.3, 0.44, 0.24, s > 0 ? -0.6 : Math.PI - 0.5, s > 0 ? 0.5 : Math.PI + 0.6);
    smile(0.2, 0.36);
  } else if (kind === 5) {
    eyes('wink');
    cheeks();
    smile(0.28, 0.24);
    nose();
  } else if (kind === 6) {
    // A baby
    pen.curve(hair, 0.1, [[0, -0.92], [0.12, -0.66], [-0.06, -0.62]]);
    eyes('wide');
    cheeks();
    pen.ball(gold, 0, 0.44, 0.24, 0.2);
    pen.arc(red, 0.09, 0, 0.5, 0.14, 0, Math.PI);
  } else if (kind === 7) {
    // A beard down to the rim
    pen.clip(trace, () => pen.blob(hair, [[-1.1, -0.1], [-0.6, 0.26], [0, 0.18], [0.6, 0.26], [1.1, -0.1], [1, 1.2], [-1, 1.2]], 0));
    pen.disc(soft, 0, 0.46, 0.22, 0.1);
    for (const s of [-1, 1]) pen.line(hair, 0.14, [s * 0.2, -0.34], [s * 0.54, -0.28]);
    eyes('dots');
    nose(0.14);
  } else if (kind === 8) {
    // A cook who has burnt it
    pen.box(white, -0.72, -1.2, 1.44, 0.56, 0.24);
    eyes('cross');
    nose(0.12);
    pen.arc(dark, 0.09, 0, 0.66, 0.2, Math.PI + 0.4, TAU - 0.4);
    for (const [x, y] of [[-0.56, 0.34], [0.5, 0.42]]) pen.disc(lerpColor(skin, look.ink, 0.4), x, y, 0.09, 0.07);
  } else if (kind === 9) {
    fringe();
    eyes('wide');
    for (const [x, y] of [[-0.56, 0.2], [-0.44, 0.32], [0.56, 0.2], [0.44, 0.32], [-0.62, 0.36], [0.62, 0.36]]) pen.disc(lerpColor(skin, hair, 0.45), x, y, 0.055);
    pen.box(white, -0.13, 0.42, 0.26, 0.2, 0.03, 0.05);
    pen.arc(dark, 0.08, 0, 0.2, 0.28, 0.5, Math.PI - 0.5);
  } else if (kind === 10) {
    fringe();
    eyes('shut');
    cheeks();
    pen.disc(red, 0, 0.48, 0.12, 0.09);
    for (const s of [-1, 1]) pen.poly(second, [[s * 0.86, -0.32], [s * 1.2, -0.5], [s * 1.16, -0.1]], 0.05);
  } else if (kind === 11) {
    // A singer with her mouth open and a star on her cheek
    top([[-1.1, 0.5], [-0.62, -0.3], [0.1, -0.74], [0.8, -0.44], [1.1, 0.3], [1, -1.2], [-1, -1.2]], second);
    eyes('laugh');
    pen.disc(dark, 0, 0.46, 0.18, 0.24);
    pen.disc(red, 0, 0.6, 0.12, 0.07);
    pen.poly(gold, Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.08 : 0.19, (i / 10) * TAU - 1.57, -0.56, 0.3)), 0);
  } else if (kind === 12) {
    // Has seen the bill
    top([[-1.1, -0.3], [-0.6, -0.72], [0, -0.66], [0.6, -0.72], [1.1, -0.3], [1, -1.2], [-1, -1.2]]);
    eyes('wide');
    for (const s of [-1, 1]) pen.line(dark, 0.08, [s * 0.2, -0.44], [s * 0.5, -0.38]);
    pen.disc(dark, 0, 0.46, 0.12, 0.16);
    pen.blob(blue, [[0.7, -0.44], [0.8, -0.2], [0.7, -0.08], [0.6, -0.2]], 0);
  } else {
    top([[-1.1, -0.5], [0, -0.62], [1.1, -0.5], [1, -1.2], [-1, -1.2]]);
    pen.flat(red, -0.86, -0.62, 1.72, 0.2);
    eyes('cross');
    smile(0.3, 0.26);
    nose();
  }
}

// ── The stall ─────────

function lantern(pen: Pen, kit: Kit, color: string, mark: string, style: number) {
  const { line, gold, look } = kit;
  if (!look.night) pen.disc(withAlpha(gold, 0.22), 0, 0.2, 0.25);
  else {
    pen.disc(withAlpha(gold, 0.12), 0, 0.2, 0.34);
    pen.disc(withAlpha(gold, 0.2), 0, 0.2, 0.25);
  }
  pen.ball(color, 0, 0.2, 0.17, 0.15);
  pen.clip((c) => c.ellipse(0, 0.2, 0.17, 0.15, 0, 0, TAU), () => {
    if (style === 0) for (const x of [-0.12, 0, 0.12]) pen.flat(mark, x - 0.026, 0, 0.052, 0.4);
    else if (style === 1) pen.disc(mark, 0, 0.2, 0.08);
    else pen.flat(mark, -0.2, 0.15, 0.4, 0.1);
  });
  for (const y of [0.05, 0.34]) pen.flat(line, -0.075, y - 0.015, 0.15, 0.035);
  pen.line(gold, 0.02, [0, 0.36], [0, 0.44]);
}

interface FoxLook {
  robe: string;
  mark: string;
  sash: string;
  cloth: number;
  fur: Coat;
}

type Act = 'look' | 'tries' | 'nose' | 'twins' | 'points' | 'holds' | 'pays' | 'laughs';

/** A fox in a summer robe, one unit high to the ears */
function fox(pen: Pen, kit: Kit, { robe, mark, sash, cloth, fur }: FoxLook, act: Act, face: ((p: Pen) => void) | null, mood: Mood, turn: number) {
  const { look, line, white } = kit;
  // Tail
  pen.limb(fur.base, [[0.12, -0.16], [0.36, -0.12], [0.5, -0.34], [0.42, -0.58]], [0.05, 0.1, 0.12, 0.03]);
  pen.limb(white, [[0.485, -0.42], [0.42, -0.58]], [0.095, 0.025], 0);
  for (const s of [-1, 1]) {
    pen.box(kit.wood, s * 0.1 - 0.07, -0.02, 0.14, 0.03, 0.01, 0.012);
    pen.ball(lerpColor(fur.base, line, 0.55), s * 0.1, -0.05, 0.065, 0.04);
  }
  const body = (c: Ctx) => {
    c.moveTo(-0.13, -0.6);
    c.bezierCurveTo(-0.22, -0.4, -0.2, -0.2, -0.21, -0.06);
    c.quadraticCurveTo(0, -0.02, 0.21, -0.06);
    c.bezierCurveTo(0.2, -0.2, 0.22, -0.4, 0.13, -0.6);
    c.closePath();
  };
  pen.form(robe, body);
  pen.clip(body, () => {
    if (pen.pixel > 30) ornament(pen, cloth, mark, mark, [-0.24, -0.6, 0.24, 0], 0.11);
    pen.line(deep(look, robe, 0.45), 0.014, [0.02, -0.3], [0.05, 0]);
  });
  pen.poly(white, [[-0.07, -0.61], [0, -0.46], [0.07, -0.61]], 0.01);
  pen.box(sash, -0.195, -0.38, 0.39, 0.115, 0.02);
  const hands: Record<Act, readonly [Dot, Dot]> = {
    look: [[-0.12, -0.36], [0.12, -0.36]], tries: [[-0.16, -0.66], [0.16, -0.66]], nose: [[-0.2, -0.42], [0.22, -0.5]], twins: [[-0.12, -0.36], [0.33, -0.46]],
    points: [[-0.12, -0.36], [0.28, -0.98]], holds: [[-0.12, -0.34], [0.25, -0.5]], pays: [[-0.1, -0.36], [0.27, -0.6]], laughs: [[-0.08, -0.4], [0.08, -0.4]],
  };
  pen.at(0, -0.76, 0.215, (h) => {
    beastHead(h, fur, mood, turn);
    if (face && act !== 'holds') h.line(kit.red, 0.1, [-0.94, 0.02], [0.94, 0.02]);
    if (face && act !== 'holds') h.at(0, 0.16, 0.86, face, act === 'tries' ? 0.1 : 0, false, 0.06);
  }, act === 'laughs' ? 0.14 : 0, false, 0.12);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const to = hands[act][i];
    const joint = bent([s * 0.12, -0.52], to, 0.16, 0.16, s);
    // Wide sleeves
    pen.limb(robe, [[s * 0.12, -0.52], joint, between(joint, to, 0.75)], [0.05, 0.075, 0.085]);
    pen.ball(lerpColor(fur.base, line, 0.55), ...to, 0.042);
    if (i && act === 'holds' && face) pen.at(to[0] + 0.04, to[1] - 0.12, 0.165, face, 0.1, false, 0.07);
    if (i && act === 'pays') {
      pen.ball(kit.gold, to[0] + 0.04, to[1] - 0.05, 0.05);
      pen.ball(kit.gold, to[0] + 0.02, to[1] + 0.02, 0.05);
    }
  }
}

const ACTS: readonly Act[] = ['tries', 'points', 'twins', 'twins', 'holds', 'look', 'nose', 'pays', 'laughs', 'look', 'tries', 'holds'];
const [WIDE, HIGH, FOX] = [3.72, 2.2, 0.68];

// scheme-mode: semantic — bg and a night blue make the evening, foregrounds the robes
export const maskStallFoxes: PatternGenerator = {
  name: 'mask-stall-foxes',
  displayName: 'Mask Stall Foxes',
  description:
    'At the summer fair the foxes buy the faces of people: one tries on a tired clerk, a cub wears its own nose through the paper, two chose the same face and are friends now, and the seller has put on none today.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const kit = openKit(ctx, options, getParam(options, paramDefs, 'granularity'), 0.25, 58, 0.018);
    const maskSize = getParam(options, paramDefs, 'maskSize');
    const kinds = Math.round(getParam(options, paramDefs, 'maskKinds'));
    const buyers = getParam(options, paramDefs, 'buyers');
    const { pen, hx, hy, see, look, tone, cloths, white, line, gold, red, blue } = kit;
    const { ink, pale, night, single, bg } = look;
    const [slideX, slideY, first, second] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 14);
    const acts = deckOf(rand, 3);

    const sky = night ? lerpColor(bg, tone(228, 0.24, 0.1), 0.5) : tone(222, 0.24, 0.2);
    const ground = night ? lerpColor(tone(224, 0.36, 0.3), bg, 0.3) : lerpColor(bg, tone(36, 0.8, 0.86), 0.5);
    const board = night ? lerpColor(tone(28, 0.42, 0.3), ink, 0.25) : tone(24, 0.36, 0.34);
    const skins = single ? [0.94, 0.78, 0.86].map((by) => lerpColor(ink, pale, by)) : hasWarmth(look.brights) ? ['#f5d3b3', '#eebd94', '#d9a077', '#f8dfc6'] : [0.96, 0.84, 0.76].map((by) => lerpColor(ink, pale, by));
    const hairs = [look.hairs[0], look.hairs[1 % look.hairs.length], tone(20, 0.34, 0.3), look.hairs[2 % look.hairs.length]];
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.96];
    const face = (n: number, roll: number) => {
      const kind = deck[wrap(n, kinds)];
      return (p: Pen) => mask(p, kit, kind, { skin: skins[wrap(kind + Math.floor(roll * 2), skins.length)], hair: hairs[wrap(kind, hairs.length)], second: cloths[wrap(kind, cloths.length)] });
    };
    const orange = single ? lerpColor(ink, pale, 0.62) : lerpColor(tone(12, 0.54, 0.56), tone(40, 0.7, 0.72), 0.42);
    const furs = [orange, lerpColor(orange, pale, 0.42)].map((base): Coat => ({
      kind: 'fox', base, mark: deep(look, base, 0.45), muzzle: white, nose: line, inner: lerpColor(base, white, 0.5), line: distinct(base, [ink, pale], 90), lip: distinct(white, [ink, line], 90),
    }));
    pen.flat(sky, -hx, -hy, hx * 2, hy * 2);
    for (const j of span(-hy, hy, HIGH, offY, 1)) {
      const y = offY + j * HIGH;
      if (y + 0.2 < -hy || y - HIGH > hy + 0.3) continue;
      pen.flat(sky, -hx, y - HIGH + 0.22, hx * 2, HIGH);
      // Ground in two bands
      pen.box(ground, -hx - 1, y - 0.24, hx * 2 + 2, 0.48);
      pen.flat(deep(look, ground, 0.14), -hx, y + 0.12, hx * 2, 0.12);
      const shift = offX + wrap(j, 2) * WIDE * 0.5;
      const cols = span(-hx, hx, WIDE, shift, 1).filter((i) => see(shift + i * WIDE, y - 0.9, 2.1));
      for (const i of cols) pen.at(shift + i * WIDE, y, 1, (p) => {
        const paint = cloths[wrap(i + j * 2 + Math.floor(second * 7), cloths.length)];
        // Back wall with a bold weave
        const [w, top] = [1.6, -1.42];
        p.box(board, -w, top, w * 2, 1.32);
        for (let k = 0; k < 5; k++) p.line(lerpColor(board, pale, 0.12), 0.014, [-w, top + 0.3 + k * 0.24], [w, top + 0.3 + k * 0.24]);
        const own = rolls(place(i, j), 14);
        // The masks
        for (let row = 0; row < 2; row++) for (let k = 0; k < 7; k++) {
          const x = (k - 3) * 0.445 + (row ? 0.1 : -0.1);
          const middle = Math.abs(x) < 0.36 && row === 1;
          if (middle) continue;
          const my = top + 0.36 + row * 0.44 + (k % 2) * 0.03;
          p.line(lerpColor(board, ink, 0.5), 0.012, [x, my - 0.24], [x, my]);
          p.at(x, my, 0.182 * maskSize, face(k * 3 + row * 5 + i * 3 + j * 7 + Math.floor(first * 40), own[k + row * 7]), (own[wrap(k + 3, 14)] - 0.5) * 0.12, false, 0.075);
        }
        // The seller: a smooth head and nothing on it
        const skin = skins[0];
        p.at(0, -0.3, 0.98, (q) => {
          q.limb(blue, [[-0.16, -0.36], [-0.27, -0.2], [-0.12, -0.05]], [0.06, 0.07, 0.07]);
          q.limb(blue, [[0.16, -0.36], [0.33, -0.44], [0.4, -0.66]], [0.06, 0.07, 0.07]);
          q.ball(skin, 0.41, -0.71, 0.045);
          q.form(blue, (c) => {
            c.moveTo(-0.24, 0.1);
            c.bezierCurveTo(-0.24, -0.5, 0.24, -0.5, 0.24, 0.1);
            c.closePath();
          });
          q.poly(white, [[-0.08, -0.4], [0, -0.2], [0.08, -0.4]], 0.012);
          q.ball(skin, 0, -0.6, 0.19, 0.22);
          for (const s of [-1, 1]) q.ball(skin, s * 0.19, -0.58, 0.035, 0.05);
          q.disc(withAlpha(red, 0.22), -0.1, -0.52, 0.045, 0.03);
          q.disc(withAlpha(red, 0.22), 0.1, -0.52, 0.045, 0.03);
          q.limb(white, [[-0.19, -0.71], [0, -0.77], [0.19, -0.71]], [0.035, 0.04, 0.035]);
          for (const x of [-0.1, 0, 0.1]) q.disc(red, x, -0.755 + Math.abs(x) * 0.25, 0.02);
        });
        // Counter with a cloth
        p.box(red, -w - 0.06, -0.36, w * 2 + 0.12, 0.34, 0.02);
        for (let k = 0; k < 13; k++) p.disc(white, -w + 0.1 + k * 0.25, -0.19, 0.075, 0.085);
        for (let k = 0; k < 13; k++) p.disc(red, -w + 0.1 + k * 0.25, -0.19, 0.035, 0.042);
        for (const s of [-1, 1]) p.box(deep(look, board, 0.35), s * w - 0.045, -1.62, 0.09, 1.6, 0.02);
        // Striped roof
        for (let k = 0; k < 12; k++) {
          const [x0, x1] = [-w - 0.12 + (k * (w + 0.12)) / 6, -w - 0.12 + ((k + 1) * (w + 0.12)) / 6];
          const color = k % 2 ? white : wrap(i + j, 2) ? red : distinct(white, [paint, blue, ink], 90);
          p.form(color, (c) => {
            c.moveTo(x0 * 0.93, -1.62);
            c.lineTo(x1 * 0.93, -1.62);
            c.lineTo(x1, -1.36);
            c.arc((x0 + x1) / 2, -1.36, (x1 - x0) / 2, 0, Math.PI);
            c.closePath();
          });
        }
      });
      // Chain of lanterns over everything
      const chain = (x: number) => y - 1.86 + 0.1 * Math.abs(Math.sin(((x - shift) / WIDE) * Math.PI * 2));
      const steps = Math.ceil((hx * 2 + 1) / 0.16);
      pen.curve(lerpColor(sky, pale, 0.5), 0.02, Array.from({ length: steps + 1 }, (_, k): Dot => [-hx - 0.5 + k * 0.16, chain(-hx - 0.5 + k * 0.16)]));
      for (const k of span(-hx, hx, WIDE / 8, shift, 1)) {
        const x = shift + ((k + 0.5) * WIDE) / 8;
        const color = [red, white, gold, red, distinct(sky, [cloths[wrap(k, cloths.length)], pale], 70)][wrap(k, 5)];
        pen.at(x, chain(x), 1, (p) => lantern(p, kit, color, distinct(color, [white, red, ink], 90), wrap(k, 3)));
      }
      // The customers
      const foxes = span(-hx, hx, FOX, shift, 1);
      for (const k of foxes) {
        const own = rolls(place(k, j, 1), 8);
        const act = ACTS[wrap(k + j * 5 + dealt(acts, j), ACTS.length)];
        const pair = act === 'twins' && ACTS[wrap(k + 1 + j * 5 + dealt(acts, j), ACTS.length)] === 'twins';
        const lead = act === 'twins' && !pair ? rolls(place(k - 1, j, 1), 8) : own;
        if (lead[0] >= buyers) continue;
        const cub = act === 'nose' || (act !== 'twins' && own[5] < 0.18);
        const n = act === 'tries' ? (own[2] < 0.5 ? -1 : Math.floor(own[2] * 40)) : Math.floor(lead[2] * 40);
        const wears = act === 'tries' || act === 'twins' || act === 'nose' || act === 'holds';
        const clerk = (p: Pen) => mask(p, kit, 0, { skin: skins[0], hair: hairs[0], second: gold });
        const shown = n < 0 ? clerk : face(n, lead[3]);
        const robe = distinct(ground, [cloths[wrap(k + Math.floor(second * 9), cloths.length)], white, ink], 60);
        const fur = furs[own[4] < 0.3 ? 1 : 0];
        const x = shift + (k + 0.5) * FOX + (own[6] - 0.5) * 0.06;
        const fy = y + (wrap(k, 2) ? 0.02 : 0.12);
        pen.disc(withAlpha(ink, 0.25), x, fy, 0.26, 0.04);
        pen.at(x, fy, cub ? 0.7 : 0.87, (p) => {
          fox(p, kit, { robe, mark: distinct(robe, [white, gold, red, ink, pale], 95), sash: distinct(robe, [red, gold, white, ink], 90), cloth: [2, 1, 6, 7, 3, 5, 0, 2][Math.floor(own[7] * 8)], fur }, act, wears ? (q) => {
            shown(q);
            if (act === 'nose') {
              // The real one comes through the paper
              q.ball(fur.muzzle, 0, 0.24, 0.36, 0.28, 0, 0.07);
              q.disc(fur.lip, 0, 0.12, 0.16, 0.11);
            }
          } : null, act === 'laughs' ? 'laugh' : act === 'points' ? 'open' : own[1] < 0.5 ? 'smile' : 'shut', act === 'look' ? (own[1] < 0.5 ? -0.9 : 0.9) : act === 'pays' ? 0.8 : 0);
        }, 0, act === 'twins' ? !pair : own[4] > 0.6);
      }
    }
    ctx.restore();
  },
};
