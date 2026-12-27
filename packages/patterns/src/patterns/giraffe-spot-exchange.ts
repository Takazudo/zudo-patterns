import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'spotSize', label: 'Spot Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coatDesigns', label: 'Coat Designs', min: 4, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'traders', label: 'Traders', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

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

const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};

/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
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
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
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

interface Gear {
  /** Cloth on the body */
  top?: string;
  /** Ornament on the cloth */
  cloth?: number;
  trim?: string;
  apron?: string;
  scarf?: string;
  hat?: Hat;
  hatColor?: string;
  glasses?: string;
}

interface BeastPose {
  hands: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  feet?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  turn?: number;
  nod?: number;
  mood?: Mood;
  /** Shown before everything, about the hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tail?: boolean;
}

/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}

function drawBeast(pen: Pen, coat: Coat, pose: BeastPose, gear: Gear = {}) {
  const { look, pixel } = pen;
  const { kind, base, mark, muzzle } = coat;
  const { hands, hip = [0, -0.2], neck = [0, -0.58], feet = [[-0.09, 0], [0.09, 0]], arms, legs, turn = 0, nod = 0, mood = 'smile', held, tail = true } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const bird = kind === 'penguin' || kind === 'duck' || kind === 'owl';
  if (tail) {
    const side = turn > 0 ? -1 : 1;
    const start = at(1, side * 0.1);
    const end = (x: number, y: number): Dot => [start[0] + side * x, start[1] + y];
    if (kind === 'beaver') {
      pen.at(...start, 1, (t) => {
        const flat: Dot[] = [[-0.02, -0.04], [0.14, -0.07], [0.3, -0.04], [0.36, 0.04], [0.3, 0.13], [0.14, 0.13], [-0.02, 0.05]];
        t.blob(deep(look, base, 0.35), flat);
        if (pixel > 40) t.clip((c) => traceSmooth(c, flat), () => {
          for (let i = 0; i < 9; i++) for (const s of [-1, 1]) t.line(withAlpha(look.pale, 0.35), 0.008, [i * 0.06 - 0.1, -0.1], [i * 0.06 - 0.1 + s * 0.2, 0.16]);
        });
      }, 0, side < 0);
    } else if (kind === 'fox' || kind === 'raccoon') {
      pen.limb(base, [start, end(0.18, 0.02), end(0.28, -0.16), end(0.22, -0.32)], [0.04, 0.08, 0.1, 0.02]);
      pen.limb(kind === 'fox' ? muzzle : mark, [end(0.28, -0.19), end(0.22, -0.32)], [0.085, 0.02], 0);
    } else if (kind === 'kangaroo' || kind === 'otter') pen.limb(base, [start, end(0.16, 0.12), end(0.38, 0.16)], [0.09, 0.06, 0.02]);
    else if (kind === 'cat' || kind === 'lion' || kind === 'monkey' || kind === 'mouse' || kind === 'dog') {
      const w = kind === 'mouse' ? 0.014 : 0.026;
      pen.limb(kind === 'mouse' ? coat.inner : base, [start, end(0.16, 0.04), end(0.24, -0.12), end(0.16, -0.24)], [w, w, w, w * 0.7]);
      if (kind === 'lion') pen.ball(mark, ...end(0.16, -0.25), 0.05);
    }
  }
  const leg = (i: 0 | 1) => {
    const start = at(0.96, (i ? 1 : -1) * 0.085);
    const knee = bent(start, feet[i], 0.13, 0.13, i ? 1 : -1, legs?.[i]);
    const tone = bird ? distinct(base, [near(look, 34, 0.62), look.ink], 50) : base;
    pen.limb(tone, [start, knee, feet[i]], bird ? [0.03, 0.026, 0.024] : [0.075, 0.066, 0.05]);
    pen.ball(bird ? tone : kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : muzzle, feet[i][0] + (turn > 0 ? 0.03 : turn < 0 ? -0.03 : (i ? 1 : -1) * 0.02), feet[i][1] - 0.028, 0.078, 0.036);
  };
  leg(0);
  leg(1);
  const body = [at(-0.06, 0), at(0.02, 0.09), at(0.35, 0.145), at(0.78, 0.19), at(1.08, 0.15), at(1.2, 0), at(1.08, -0.15), at(0.78, -0.19), at(0.35, -0.145), at(0.02, -0.09)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  pen.form(kind === 'hedgehog' ? mark : base, shape);
  pen.clip(shape, () => {
    pen.at(neck[0], neck[1], 1, (b) => {
      b.disc(muzzle, turn * 0.04, spine * 0.72, 0.13, spine * 0.52);
      if (gear.top) {
        b.flat(gear.top, -0.3, -0.1, 0.6, spine * 1.02 + 0.1);
        if (gear.cloth !== undefined && pixel > 30) ornament(b, gear.cloth, gear.trim ?? look.pale, gear.trim ?? look.pale, [-0.24, 0, 0.24, spine], 0.075);
        b.line(deep(look, gear.top, 0.5), 0.014, [-0.3, spine * 1.02], [0.3, spine * 1.02]);
      }
      if (gear.apron) {
        b.form(gear.apron, (c) => {
          c.moveTo(turn * 0.05 - 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.1, spine * 0.5);
          c.lineTo(0.2, spine * 0.56);
          c.lineTo(0.17, spine * 1.12);
          c.lineTo(-0.17, spine * 1.12);
          c.lineTo(-0.2, spine * 0.56);
          c.lineTo(turn * 0.05 - 0.1, spine * 0.5);
          c.closePath();
        });
        b.line(deep(look, gear.apron, 0.5), 0.014, [turn * 0.05 - 0.07, spine * 0.72], [turn * 0.05 - 0.05, spine * 0.86], [turn * 0.05 + 0.05, spine * 0.86], [turn * 0.05 + 0.07, spine * 0.72]);
      }
    }, axis);
  });
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.17, neck[1] - Math.cos(lean) * 0.17, 0.205, (head) => {
    beastHead(head, coat, mood, turn);
    if (gear.glasses) spectacles(head, gear.glasses, turn * 0.3, kind === 'frog' ? -0.74 : -0.08);
    if (gear.hat && gear.hat !== 'none') head.at(0, kind === 'frog' ? -0.5 : -0.12, 1, (h) => drawHat(h, gear.hat as Hat, gear.hatColor ?? look.pale, true));
  }, lean, false, 0.13);
  if (gear.scarf) {
    pen.limb(gear.scarf, [at(0.02, -0.12), at(0.1, 0), at(0.02, 0.12)], [0.035, 0.042, 0.035]);
    pen.limb(gear.scarf, [at(0.08, 0.06), at(0.42, 0.1)], [0.034, 0.04]);
  }
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.12);
    const joint = bent(start, hands[i], 0.16, 0.15, i ? 1 : -1, arms?.[i]);
    pen.limb(base, [start, joint, hands[i]], bird ? [0.05, 0.06, 0.02] : [0.05, 0.044, 0.04]);
    if (gear.top) pen.limb(gear.top, [start, joint], [0.058, 0.052]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    if (!bird) pen.ball(kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : base, ...hands[i], 0.043);
  }
}

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

/** A closed outline with straight edges */
const outline = (points: readonly Dot[]) => (c: Ctx) => {
  c.moveTo(...points[0]);
  for (const point of points.slice(1)) c.lineTo(...point);
  c.closePath();
};

const smooth = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

/** The outline of a limb, to clip its ornament */
function tube(points: readonly Dot[], widths: readonly number[], steps = 6): (c: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const sides = spots.map(([x, y, w], i): readonly [Dot, Dot] => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [[x + Math.sin(turn) * w, y - Math.cos(turn) * w], [x - Math.sin(turn) * w, y + Math.cos(turn) * w]];
  });
  return outline([...sides.map(([a]) => a), ...sides.map(([, b]) => b).reverse()]);
}

// ── This pattern ─────────

/** The spots on offer, each with a radius of about one */
const SPOTS: readonly ((c: Ctx) => void)[] = [
  smooth([[0, -0.95], [0.75, -0.7], [0.95, 0.1], [0.5, 0.9], [-0.35, 0.8], [-0.95, 0.3], [-0.75, -0.6]]),
  (c) => c.roundRect(-0.8, -0.8, 1.6, 1.6, 0.12),
  outline(Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.52 : 1.15, (i / 10) * TAU - Math.PI / 2))),
  (c) => c.arc(0, 0, 0.88, 0, TAU),
  outline([[0, -1.15], [0.85, 0], [0, 1.15], [-0.85, 0]]),
  outline([[0, -1], [1.02, 0.78], [-1.02, 0.78]]),
  (c) => {
    c.moveTo(0, 0.98);
    c.bezierCurveTo(-1.7, -0.2, -0.75, -1.35, 0, -0.5);
    c.bezierCurveTo(0.75, -1.35, 1.7, -0.2, 0, 0.98);
  },
  (c) => {
    for (let k = 0; k < 5; k++) c.arc(...polar(0.55, (k / 5) * TAU - Math.PI / 2), 0.48, (k / 5) * TAU - Math.PI / 2 - 1.5, (k / 5) * TAU - Math.PI / 2 + 1.5);
    c.closePath();
  },
  outline(Array.from({ length: 6 }, (_, i) => polar(1, (i / 6) * TAU))),
smooth([[0, -1.15], [0.22, -0.6], [0.72, 0.1], [0.6, 0.72], [0, 1], [-0.6, 0.72], [-0.72, 0.1], [-0.22, -0.6]]),
];

interface Savanna {
  look: Look;
  ground: string;
  white: string;
  spots: readonly string[];
  coats: readonly string[];
  size: number;
}
const spot = (pen: Pen, kind: number, color: string, x: number, y: number, r: number, turn = 0, rim = 0) => pen.at(x, y, r, (p) => p.form(color, SPOTS[kind], rim), turn);

interface Stand {
  /** From the shoulders to the head */
  neck: readonly Dot[];
  /** Tilt of the head */
  nod: number;
  mood: Mood;
}
const STANDS = {
  proud: { neck: [[0.42, -1.42], [0.6, -1.95], [0.7, -2.62]], nod: 0, mood: 'shut' },
  offer: { neck: [[0.42, -1.42], [0.66, -1.9], [0.84, -2.4]], nod: 0.2, mood: 'smile' },
  look: { neck: [[0.44, -1.4], [0.74, -1.74], [1.0, -2.02]], nod: 0.35, mood: 'smile' },
  bend: { neck: [[0.46, -1.34], [0.92, -1.52], [1.16, -1.12]], nod: 0.75, mood: 'open' },
} satisfies Record<string, Stand>;

/** A giraffe that looks to the right, its feet on y = 0, three units tall */
function giraffe(pen: Pen, land: Savanna, { neck, nod, mood }: Stand, kind: number, tone: number, second: number | null, carried: number | null) {
  const { look, white, spots, coats, size } = land;
  const coat = coats[wrap(tone, coats.length)];
  const color = distinct(coat, [...turned(spots, tone), look.ink, look.pale], 95);
  const other = distinct(coat, [...turned(spots, tone + 2).filter((c) => c !== color), look.ink, look.pale], 80);
  const dark = deep(look, coat, 0.5);
  const body = smooth([[0.58, -1.5], [0.7, -1.18], [0.5, -0.86], [0, -0.8], [-0.5, -0.84], [-0.72, -1.1], [-0.6, -1.42], [-0.1, -1.52]]);
  const throat = [0.27, 0.19, 0.145];
  pen.limb(coat, [[-0.66, -1.3], [-0.86, -1.05], [-0.84, -0.78]], [0.035, 0.025, 0.02]);
  pen.limb(dark, [[-0.84, -0.8], [-0.86, -0.58]], [0.03, 0.06]);
  for (const [x, foot, near2] of [[0.36, 0.42, 0], [-0.4, -0.46, 0], [0.5, 0.52, 1], [-0.56, -0.6, 1]] as const) {
    const leg = near2 ? coat : deep(look, coat, 0.16);
    pen.limb(leg, [[x, -1.02], [(x + foot) / 2 + 0.02, -0.5], [foot, -0.08]], [0.17, 0.085, 0.07]);
    pen.box(dark, foot - 0.09, -0.12, 0.2, 0.12, [0.03, 0.05, 0, 0]);
  }
  // The mane lies behind the neck
  pen.limb(dark, neck.map(([x, y], i): Dot => [x - [0.24, 0.17, 0.12][i], y - 0.03]), [0.05, 0.06, 0.05]);
  pen.limb(coat, neck, throat);
  pen.form(coat, body);
  pen.limb(coat, neck, throat, 0);
  const patch = (x: number, y: number, r: number, turn: number, k: number) => spot(pen, second !== null && k % 3 === 1 ? second : kind, k % 3 === 1 ? other : color, x, y, r * size, turn);
  pen.clip(body, () => {
    for (const [k, [x, y]] of ([[-0.5, -1.24], [-0.1, -1.3], [0.3, -1.24], [-0.3, -0.94], [0.1, -0.96], [0.52, -0.98]] as const).entries()) patch(x, y, 0.165, (k * 1.7) % 0.6 - 0.3, k);
  });
  pen.clip(tube(neck, throat), () => {
    for (const [k, t] of [0.05, 0.36, 0.64, 0.9].entries()) {
      const at = Math.min(0.999, t) * 2;
      const [a, b] = [neck[Math.floor(at)], neck[Math.floor(at) + 1]];
      const [x, y] = between(a, b, at % 1);
      patch(x + (k % 2 ? 0.05 : -0.04), y, 0.15 - k * 0.018, k * 0.5, k + 1);
    }
  });
  for (const x of [0.52, -0.59]) spot(pen, kind, color, x, -0.66, 0.07 * size, 0.2);
  // The head
  const [hx, hy] = neck[neck.length - 1];
  pen.at(hx + 0.04, hy - 0.06, 1, (p) => {
    for (const x of [-0.05, 0.08]) {
      p.limb(coat, [[x, -0.12], [x - 0.03, -0.34]], [0.035, 0.028]);
      p.ball(dark, x - 0.03, -0.36, 0.052);
    }
    p.limb(coat, [[-0.1, -0.06], [-0.34, -0.14]], [0.075, 0.02]);
    if (carried !== null) spot(p, carried, distinct(land.ground, [...turned(spots, tone + 3), white], 90), 0.5, 0.26, 0.2 * size, 0.2, 0.09);
    const muzzle = light(look, coat, 0.5);
    p.limb(coat, [[0, -0.02], [0.34, 0.1]], [0.17, 0.115]);
    p.limb(muzzle, [[0.32, 0.1], [0.42, 0.13]], [0.12, 0.11]);
    p.limb(coat, [[0, -0.02], [0.24, 0.07]], [0.17, 0.13], 0);
    const line = distinct(coat, [look.ink, look.pale], 90);
    const closed = mood === 'shut';
    if (closed) p.arc(line, 0.026, 0.1, -0.06, 0.05, 0, Math.PI);
    else {
      p.disc(line, 0.1, -0.06, 0.042, 0.055);
      p.disc(white, 0.088, -0.08, 0.015);
    }
    p.disc(line, 0.48, 0.07, 0.016, 0.022);
    p.disc(withAlpha(look.single ? line : near(look, 5, 0.58), look.single ? 0.2 : 0.5), 0.18, 0.06, 0.05, 0.035);
    if (carried === null) p.arc(line, 0.022, 0.37, 0.09, 0.11, 0.35, 1.7);
  }, nod);
}

/** The cow came for the milk queue and stayed */
function cow(pen: Pen, land: Savanna, kind: number, tone: number) {
  const { look, white, spots, size } = land;
  const pink = look.single ? lerpColor(look.ink, look.pale, 0.7) : near(look, 5, 0.72);
  const horn = look.single ? lerpColor(look.ink, look.pale, 0.6) : near(look, 40, 0.7);
  const line = distinct(white, [look.ink, look.pale], 90);
  pen.curve(white, 0.05, [[-0.74, -1.0], [-0.98, -0.94], [-0.94, -0.5]]);
  pen.disc(line, -0.94, -0.44, 0.06, 0.1);
  for (const x of [-0.5, 0.34, -0.62, 0.48]) {
    pen.limb(white, [[x, -0.7], [x, -0.08]], [0.13, 0.085]);
    pen.box(line, x - 0.09, -0.12, 0.18, 0.12, 0.03);
  }
  pen.ball(pink, -0.34, -0.36, 0.17, 0.13);
  const body = smooth([[-0.72, -1.12], [-0.2, -1.16], [0.5, -1.14], [0.68, -0.86], [0.56, -0.5], [0, -0.42], [-0.6, -0.46], [-0.82, -0.8]]);
  pen.form(white, body);
  pen.clip(body, () => {
    for (const [k, [x, y]] of ([[-0.56, -0.94], [-0.16, -0.72], [0.2, -1.0], [-0.5, -0.56], [0.36, -0.6]] as const).entries()) spot(pen, kind, distinct(white, [...turned(spots, tone + k), line], 90), x, y, 0.17 * size, k * 0.4);
  });
  pen.at(0.66, -1.24, 0.34, (p) => {
    for (const s of [-1, 1]) {
      p.limb(horn, [[s * 0.4, -0.7], [s * 0.8, -1], [s * 0.72, -1.4]], [0.16, 0.13, 0.04]);
      p.limb(white, [[s * 0.7, -0.4], [s * 1.35, -0.3]], [0.16, 0.2]);
    }
    p.blob(white, [[0, -0.95], [0.66, -0.76], [0.74, 0], [0.56, 0.7], [0, 0.9], [-0.56, 0.7], [-0.74, 0], [-0.66, -0.76]]);
    spot(p, kind, distinct(white, [...turned(spots, tone), line], 90), 0.3, -0.38, 0.32 * size, 0.2);
    p.ball(pink, 0, 0.6, 0.66, 0.42);
    for (const s of [-1, 1]) {
      p.arc(line, 0.11, s * 0.34, -0.1, 0.15, Math.PI + 0.1, TAU - 0.1);
      p.disc(line, s * 0.24, 0.48, 0.07, 0.09);
    }
    p.arc(line, 0.09, 0, 0.56, 0.3, 0.35, Math.PI - 0.35);
  }, 0.08, false, 0.08);
}

const TRADERS: readonly Kind[] = ['monkey', 'rabbit', 'frog', 'cat', 'owl', 'pig', 'mouse', 'hedgehog', 'fox', 'penguin'];
const ROW = 3.2;
const PAIR = 4.35;

// scheme-mode: semantic
export const giraffeSpotExchange: PatternGenerator = {
  name: 'giraffe-spot-exchange',
  displayName: 'Giraffe Spot Exchange',
  description:
    'At noon the giraffes swap their spots: one has only squares left, a small one has taken the stars, a spot has rolled off, and a cow who came by mistake leaves in a very good mood.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const spotSize = getParam(options, paramDefs, 'spotSize');
    const coatDesigns = getParam(options, paramDefs, 'coatDesigns');
    const traders = getParam(options, paramDefs, 'traders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 27);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.024);
    const place = forkPlaces(rand);
    const designs = deckOf(rand, SPOTS.length);
    const scenes = deckOf(rand, 5);
    const [shiftX, shiftY, hue, start] = rolls(forkRand(rand), 4);

    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.35);
    const ground = single ? lerpColor(ink, pale, night ? 0.16 : 0.8) : near(look, 24, night ? 0.4 : 0.62);
    const land: Savanna = {
      look, white, ground,
      size: spotSize,
      spots: turned(dyes(look, single ? 0.4 : 0.38), hue * 8),
      coats: single ? [lerpColor(ink, pale, 0.94), lerpColor(ink, pale, 0.6), lerpColor(ink, pale, 0.76)] : [near(look, 46, 0.8), lerpColor(near(look, 40, 0.88), white, 0.5), near(look, 38, 0.72), lerpColor(near(look, 20, 0.8), white, 0.25)],
    };
    const { spots } = land;
    const kindAt = (at: number) => designs[wrap(at, Math.round(coatDesigns))];
    const sky = single ? lerpColor(ink, pale, night ? 0.3 : 0.62) : lerpColor(near(look, 42, night ? 0.56 : 0.84), ground, 0.25);
    const sun = single ? lerpColor(ink, pale, night ? 0.4 : 0.5) : near(look, 12, night ? 0.5 : 0.62);
    const tree = single ? lerpColor(ink, pale, night ? 0.08 : 0.34) : lerpColor(near(look, 130, 0.36), sky, 0.25);

    const [sx, sy] = [shiftX * PAIR, shiftY * ROW];
    for (const row of span(-hy, hy, ROW, sy, 1)) {
      const foot = sy + row * ROW;
      const lean = sx + wrap(row, 2) * PAIR * 0.5;
      // Sky and earth of this row
      pen.flat(sky, -hx, foot - ROW + 0.24, hx * 2, ROW);
      const cols = span(-hx, hx, PAIR, lean, 1);
      for (const col of cols) {
        const x = lean + col * PAIR;
        const [a, b] = rolls(place(col, row, 7), 2);
        if (a < 0.45) pen.disc(lerpColor(sky, sun, 0.55), x + b, foot - 1.9, 0.78);
        // Flat trees far away
        const tx = x + 1.6 + b * 1.2;
        pen.limb(tree, [[tx, foot - 0.4], [tx + 0.08, foot - 1.4]], [0.05, 0.035], 0);
        for (const [dx, dy, w] of [[0, -1.62, 0.72], [0.36, -1.84, 0.5], [-0.42, -1.4, 0.36]]) pen.disc(tree, tx + dx, foot + dy, w, 0.14);
      }
      pen.form(ground, (c) => {
        c.moveTo(-hx - 0.1, foot - 0.62);
        for (let x = -hx - 0.1; x < hx + 0.6; x += 0.5) c.lineTo(x, foot - 0.62 + Math.sin((x - lean) * 1.45) * 0.07);
        c.lineTo(hx + 0.6, foot + 0.3);
        c.lineTo(-hx - 0.1, foot + 0.3);
        c.closePath();
      }, 0);
      const tuft = deep(look, ground, 0.2);
      for (const i of span(-hx, hx, 0.7, lean, 0)) {
        const [a, b] = rolls(place(i, row, 8), 2);
        const [x, y] = [lean + (i + a) * 0.7, foot - 0.4 + b * 0.55];
        for (const k of [-1, 0, 1]) pen.line(tuft, 0.03, [x, y], [x + k * 0.05, y - 0.12]);
      }

      for (const col of cols) {
        const x = lean + col * PAIR;
        if (!see(x + PAIR / 2, foot - 1.4, 3.1)) continue;
        const own = rolls(place(col, row), 12);
        const at = col * 5 + row * 7 + Math.floor(start * 40);
        const scene = dealt(scenes, col + row * 2);
        const [left, right] = [x + 0.82, x + 3.5];
        const beast = (k: number, bx: number, by: number, size: number, face: number, hands: BeastPose['hands'], held: ((p: Pen) => void) | null, mood: Mood = 'smile') => {
          if (own[k] >= traders) return;
          const coat = coatOf(look, TRADERS[wrap(at + k * 3, TRADERS.length)], ground);
          pen.at(bx, by, size, (p) => drawBeast(p, coat, { hands, turn: face, mood, held: [held, null] }, { scarf: distinct(coat.base, [...turned(spots, at + k), white], 80) }), 0, false, 0.03);
        };
        const stand = (k: number, options2: readonly Stand[]) => options2[Math.floor(own[k] * options2.length)];
        const { proud, offer, look: watch, bend } = STANDS;
        const [tallA, tallB] = [0.92 + own[0] * 0.12, 0.92 + own[1] * 0.12];
        const mixed = (k: number) => (own[k] < 0.5 ? kindAt(at + 5) : null);
        const first = (pose: Stand, carried: number | null) => pen.at(left, foot, tallA, (p) => giraffe(p, land, pose, kindAt(at), at, mixed(2), carried));
        const second = (pose: Stand, carried: number | null) => pen.at(right, foot - 0.04, tallB, (p) => giraffe(p, land, pose, kindAt(at + 3), at + 1, mixed(3), carried), 0, true);
        const middle = x + 2.16;
        if (scene === 0) {
          // A line full of spots from neck to neck
          const [from, to]: Dot[] = [[left + 0.62 * tallA, foot - 1.95 * tallA], [right - 0.62 * tallB, foot - 1.95 * tallB]];
          first(proud, null);
          second(proud, null);
          pen.curve(white, 0.03, [from, [middle, foot - 1.66], to]);
          for (const [k, t] of [0.17, 0.5, 0.83].entries()) {
            const [px, py] = [mix(from[0], to[0], t), foot - (k === 1 ? 1.66 : 1.77)];
            spot(pen, kindAt(at + k + 1), distinct(sky, [...turned(spots, at + k), white], 80), px, py + 0.2, 0.17 * spotSize, (k - 1) * 0.15, 0.09);
            pen.box(white, px - 0.022, py - 0.05, 0.044, 0.13, 0.01);
          }
          beast(4, middle - 0.3, foot + 0.06, 0.92, 0.6, [[-0.22, -0.3], [0.24, -0.66]], null, 'open');
          beast(5, middle + 0.36, foot + 0.1, 0.8, -0.6, [[-0.14, -0.4], [0.14, -0.4]], (h) => spot(h, kindAt(at + 2), distinct(ground, [...turned(spots, at + 1), white], 80), 0.14, 0, 0.2 * spotSize, 0.2, 0.1));
        } else if (scene === 1) {
          first(offer, kindAt(at + 3));
          second(offer, kindAt(at));
          // The weigher stands between them with a pair of scales
          const pan = (s: number) => (h: Pen) => {
            h.line(white, 0.03, [0, 0], [-0.13, 0.22], [0.13, 0.22], [0, 0]);
            h.box(white, -0.16, 0.2, 0.32, 0.05, 0.02);
            spot(h, kindAt(at + (s ? 3 : 0)), distinct(ground, [...turned(spots, at + s), white], 80), 0, 0.12, 0.13 * spotSize, 0, 0.1);
          };
          if (own[4] < traders) {
            beast(4, middle, foot + 0.06, 1.05, 0, [[-0.4, -0.56], [0.4, -0.56]], null, 'shut');
            for (const s of [-1, 1]) pen.at(middle + s * 0.42, foot - 0.52, 1.05, pan(s < 0 ? 0 : 1));
          }
        } else if (scene === 2) {
          first(stand(6, [watch, proud]), null);
          pen.at(right - 0.1, foot + 0.02, 1.1, (p) => cow(p, land, kindAt(at + 3), at), 0, true);
          beast(5, middle - 0.02, foot + 0.12, 0.84, 0.5, [[-0.2, -0.76], [0.2, -0.76]], (h) => spot(h, kindAt(at + 1), distinct(ground, [...turned(spots, at + 2), white], 80), 0.2, -0.18, 0.24 * spotSize, 0.1, 0.1), 'laugh');
        } else if (scene === 3) {
          first(proud, null);
          second(offer, kindAt(at + 1));
          // The small one has taken the stars
          pen.at(middle + 0.06, foot + 0.12, 0.58, (p) => giraffe(p, land, watch, 2, at + 2, null, null), 0, own[7] < 0.5);
          beast(5, middle + 1.0, foot + 0.18, 0.72, -0.5, [[-0.2, -0.36], [0.2, -0.36]], null);
        } else {
          first(bend, null);
          second(stand(6, [offer, watch]), kindAt(at + 2));
          // One rolls off and somebody runs after it
          const tone = distinct(ground, [...turned(spots, at), white], 80);
          pen.at(middle + 0.3, foot - 0.12, 0.24 * spotSize, (p) => p.form(tone, SPOTS[kindAt(at + 4)], 0.09), 0.5);
          for (const k of [0, 1, 2]) pen.line(white, 0.03, [middle + 0.66 + k * 0.03, foot - 0.3 + k * 0.14], [middle + 0.86 + k * 0.05, foot - 0.32 + k * 0.14]);
          beast(5, middle + 1.16, foot + 0.12, 0.84, -0.7, [[-0.34, -0.42], [-0.24, -0.6]], null, 'open');
        }
        // A pile of goods at the feet
        if (own[8] < 0.75) for (const k of [0, 1, 2]) spot(pen, kindAt(at + k * 2), distinct(ground, [...turned(spots, at + k), white], 80), x + PAIR - 0.14 + (k - 1) * 0.2, foot + (k === 1 ? -0.16 : 0.06), 0.15 * spotSize, k * 0.7, 0.1);
      }
    }
    ctx.restore();
  },
};
