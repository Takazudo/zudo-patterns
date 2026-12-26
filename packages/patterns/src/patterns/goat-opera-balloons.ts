import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'singers', label: 'Singers', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'balloonForms', label: 'Balloon Forms', min: 3, max: 10, step: 1, defaultValue: 10 },
  granularityParam({ min: 0.75 }),
];

// ── Tools ─────────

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

/** A cow from the side, about one unit long, standing on y = 0 */
function drawCow(pen: Pen, coat: string, patch: string, pink: string, sits = false) {
  const { look } = pen;
  const hoof = deep(look, patch, 0.5);
  const leg = (x: number, far: boolean) => {
    const to = sits ? x + 0.1 : x;
    pen.limb(far ? deep(look, coat, 0.2) : coat, [[x, -0.34], [to, sits ? -0.12 : -0.05]], [0.065, 0.045]);
    pen.box(hoof, to - 0.05, sits ? -0.13 : -0.06, 0.1, 0.07, 0.015);
  };
  pen.curve(deep(look, coat, 0.6), 0.03, [[-0.48, -0.56], [-0.6, -0.5], [-0.58, -0.28]]);
  pen.ball(patch, -0.58, -0.24, 0.035, 0.06);
  leg(-0.28, true);
  leg(0.34, true);
  pen.ball(pink, -0.1, -0.25, 0.12, 0.09);
  const trace = (c: Ctx) => traceSmooth(c, [[-0.5, -0.56], [-0.2, -0.64], [0.2, -0.62], [0.44, -0.68], [0.46, -0.4], [0.3, -0.26], [-0.2, -0.26], [-0.48, -0.32]]);
  pen.form(coat, trace);
  pen.clip(trace, () => {
    pen.disc(patch, -0.3, -0.58, 0.19, 0.14, 0.3);
    pen.disc(patch, 0.08, -0.34, 0.16, 0.12, -0.3);
    pen.disc(patch, 0.4, -0.62, 0.12, 0.12);
  });
  leg(-0.38, false);
  leg(0.26, false);
  for (const s of [-1, 1]) pen.limb(near(look, 40, 0.7), [[0.56 + s * 0.08, -0.84], [0.56 + s * 0.15, -0.95]], [0.028, 0.01]);
  for (const s of [-1, 1]) pen.ball(s < 0 ? patch : coat, 0.56 + s * 0.17, -0.77, 0.08, 0.04, s * 0.3);
  pen.blob(coat, [[0.44, -0.82], [0.56, -0.87], [0.68, -0.82], [0.69, -0.62], [0.56, -0.52], [0.43, -0.62]]);
  pen.ball(pink, 0.56, -0.57, 0.13, 0.085);
  for (const s of [-1, 1]) {
    pen.disc(hoof, 0.56 + s * 0.045, -0.59, 0.016, 0.022);
    pen.disc(look.ink, 0.56 + s * 0.06, -0.74, 0.02, 0.027);
  }
}

type Thing = (pen: Pen, a: string, b: string) => void;
const noteThing: Thing = (pen, a) => {
  pen.line(a, 0.16, [0.12, 0.5], [0.12, -0.7], [0.6, -0.42], [0.56, -0.12]);
  pen.disc(a, -0.14, 0.54, 0.32, 0.24, -0.3);
};

const notesThing: Thing = (pen, a, b) => {
  pen.facet(a, [-0.38, -0.66], [0.68, -0.86], [0.68, -0.54], [-0.38, -0.34]);
  for (const [x, y] of [[-0.38, 0.5], [0.68, 0.3]]) {
    pen.line(a, 0.13, [x, y], [x, y - 1.08]);
    pen.disc(b, x - 0.2, y + 0.02, 0.28, 0.21, -0.3);
  }
};

const flowerThing: Thing = (pen, a, b) => {
  pen.form(a, (c) => {
    for (let i = 0; i < 6; i++) {
      const [x, y] = polar(0.5, (i / 6) * TAU);
      c.moveTo(x + 0.36, y);
      c.arc(x, y, 0.36, 0, TAU);
    }
  }, 0.08);
  pen.disc(b, 0, 0, 0.32);
};

const cheeseThing: Thing = (pen, a) => {
  pen.poly(a, [[-0.86, 0.14], [0.6, -0.56], [0.86, 0.02], [0.86, 0.6], [-0.86, 0.6]], 0.08);
  pen.facet(light(pen.look, a, 0.45), [-0.82, 0.13], [0.59, -0.52], [0.82, 0.03]);
  for (const [x, y, r] of [[-0.4, 0.36, 0.13], [0.16, 0.42, 0.1], [0.52, 0.26, 0.15]]) pen.disc(deep(pen.look, a, 0.35), x, y, r);
};

const boltThing: Thing = (pen, a) => pen.poly(a, [[0.22, -0.95], [-0.56, 0.12], [-0.08, 0.12], [-0.3, 0.95], [0.58, -0.2], [0.08, -0.2], [0.5, -0.95]], 0.08);
const heartThing: Thing = (pen, a) => pen.form(a, (c) => {
  c.moveTo(0, 0.8);
  c.bezierCurveTo(-1.35, -0.08, -0.8, -1.02, 0, -0.38);
  c.bezierCurveTo(0.8, -1.02, 1.35, -0.08, 0, 0.8);
}, 0.08);

const cupThing: Thing = (pen, a, b) => {
  pen.arc(a, 0.16, 0.6, 0.06, 0.28, -1.4, 1.5);
  pen.form(a, (c) => {
    c.moveTo(-0.66, -0.34);
    c.lineTo(0.62, -0.34);
    c.bezierCurveTo(0.6, 0.5, 0.36, 0.62, 0, 0.62);
    c.bezierCurveTo(-0.36, 0.62, -0.64, 0.5, -0.66, -0.34);
  }, 0.08);
  pen.box(b, -0.86, 0.6, 1.72, 0.15, 0.07, 0.07);
  for (const x of [-0.2, 0.18]) pen.curve(b, 0.09, [[x, -0.48], [x + 0.1, -0.66], [x, -0.86]]);
};

const crownThing: Thing = (pen, a, b) => {
  pen.poly(a, [[-0.72, 0.5], [-0.88, -0.42], [-0.4, 0], [0, -0.66], [0.4, 0], [0.88, -0.42], [0.72, 0.5]], 0.08);
  for (const x of [-0.4, 0, 0.4]) pen.disc(b, x, 0.26, 0.11);
};

/** Ten outlines of speech balloons */
type BalloonForm = 'round' | 'box' | 'cloud' | 'burst' | 'wave' | 'heart' | 'star' | 'angle' | 'drop' | 'ribbon';

const BALLOON_FORMS: readonly BalloonForm[] = ['round', 'burst', 'cloud', 'wave', 'heart', 'box', 'star', 'angle', 'drop', 'ribbon'];
/** A balloon with its tail towards `tip`. Both are one form. */
function balloon(pen: Pen, form: BalloonForm, color: string, [x, y]: Dot, rx: number, ry: number, tip: Dot, rim?: number) {
  const angle = Math.atan2((tip[1] - y) / ry, (tip[0] - x) / rx);
  const on = (a: number, k = 1): Dot => [x + Math.cos(a) * rx * k, y + Math.sin(a) * ry * k];
  pen.form(color, (c) => {
    const bend = between(on(angle), tip, 0.45);
    const sway = (tip[0] - x) * 0.16;
    c.moveTo(...on(angle - 0.3, 0.7));
    if (form === 'angle' || form === 'burst' || form === 'star') c.lineTo(...tip);
    else c.quadraticCurveTo(bend[0] - sway, bend[1], ...tip);
    if (form === 'angle' || form === 'burst' || form === 'star') c.lineTo(...on(angle + 0.3, 0.7));
    else c.quadraticCurveTo(bend[0] - sway * 0.4, bend[1], ...on(angle + 0.3, 0.7));
    c.closePath();
    const spikes = (count: number, inner: number, outer: number) => {
      for (let i = 0; i < count * 2; i++) {
        const p = on((i * Math.PI) / count - Math.PI / 2, i % 2 ? inner : outer);
        if (i) c.lineTo(...p);
        else c.moveTo(...p);
      }
      c.closePath();
    };
    if (form === 'round') {
      c.moveTo(x + rx, y);
      c.ellipse(x, y, rx, ry, 0, 0, TAU);
    } else if (form === 'box') c.roundRect(x - rx, y - ry, rx * 2, ry * 2, Math.min(rx, ry) * 0.36);
    else if (form === 'cloud') {
      for (let i = 0; i < 9; i++) {
        const [px, py] = on((i * TAU) / 9, 0.72);
        c.moveTo(px + rx * 0.38, py);
        c.ellipse(px, py, rx * 0.38, ry * 0.42, 0, 0, TAU);
      }
      c.moveTo(x + rx * 0.8, y);
      c.ellipse(x, y, rx * 0.8, ry * 0.8, 0, 0, TAU);
    } else if (form === 'burst') spikes(12, 0.86, 1.18);
    else if (form === 'star') spikes(6, 0.82, 1.24);
    else if (form === 'wave') {
      for (let i = 0; i <= 60; i++) {
        const a = (i / 60) * TAU;
        const p = on(a, 0.98 + Math.sin(a * 8) * 0.08);
        if (i) c.lineTo(...p);
        else c.moveTo(...p);
      }
      c.closePath();
    } else if (form === 'heart') {
      c.moveTo(x, y + ry * 1.16);
      c.bezierCurveTo(x - rx * 1.7, y - ry * 0.1, x - rx * 1.0, y - ry * 1.5, x, y - ry * 0.72);
      c.bezierCurveTo(x + rx * 1.0, y - ry * 1.5, x + rx * 1.7, y - ry * 0.1, x, y + ry * 1.16);
    } else if (form === 'angle') {
      const cut = Math.min(rx, ry) * 0.42;
      c.moveTo(x - rx + cut, y - ry);
      for (const [px, py] of [[rx - cut, -ry], [rx, -ry + cut], [rx, ry - cut], [rx - cut, ry], [-rx + cut, ry], [-rx, ry - cut], [-rx, -ry + cut]]) c.lineTo(x + px, y + py);
      c.closePath();
    } else if (form === 'drop') {
      c.moveTo(x, y - ry * 1.3);
      c.bezierCurveTo(x + rx * 0.5, y - ry * 0.8, x + rx * 1.05, y - ry * 0.4, x + rx * 0.95, y + ry * 0.2);
      c.bezierCurveTo(x + rx * 0.85, y + ry * 1.2, x - rx * 0.85, y + ry * 1.2, x - rx * 0.95, y + ry * 0.2);
      c.bezierCurveTo(x - rx * 1.05, y - ry * 0.4, x - rx * 0.5, y - ry * 0.8, x, y - ry * 1.3);
    } else {
      c.moveTo(x - rx * 1.05, y - ry * 0.8);
      c.quadraticCurveTo(x - rx * 0.5, y - ry * 1.2, x, y - ry * 0.85);
      c.quadraticCurveTo(x + rx * 0.5, y - ry * 0.5, x + rx * 1.05, y - ry * 0.9);
      c.lineTo(x + rx * 0.92, y);
      c.lineTo(x + rx * 1.05, y + ry * 0.8);
      c.quadraticCurveTo(x + rx * 0.5, y + ry * 1.15, x, y + ry * 0.85);
      c.quadraticCurveTo(x - rx * 0.5, y + ry * 0.55, x - rx * 1.05, y + ry * 0.9);
      c.lineTo(x - rx * 0.92, y);
      c.closePath();
    }
  }, rim);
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

// ── This pattern ─────────

interface Stage {
  look: Look;
  sky: string;
  gold: string;
  curtain: string;
  cloths: readonly string[];
  papers: readonly string[];
}

/** Everything one ledge needs */
interface Aria {
  stage: Stage;
  rand: Rand;
  a: readonly number[];
  size: number;
  form: (nth: number) => BalloonForm;
  tone: number;
  here: (nth: number) => boolean;
}

const leafThing: Thing = (pen, a, b) => {
  pen.blob(a, [[-0.8, 0.5], [-0.5, -0.3], [0.2, -0.7], [0.84, -0.7], [0.7, 0], [0.1, 0.5]], 0.08);
  pen.curve(b, 0.1, [[-0.92, 0.8], [-0.3, 0.14], [0.5, -0.42]]);
};

const coinsThing: Thing = (pen, a, b) => {
  for (const [x, y] of [[0.3, 0.5], [0.3, 0.26], [0.3, 0.02], [-0.42, 0.34]] as const) {
    pen.ball(a, x, y, 0.46, 0.22, 0, 0.08);
    pen.disc(b, x, y - 0.03, 0.26, 0.1);
  }
};

function speech(pen: Pen, aria: Aria, nth: number, at: Dot, rx: number, ry: number, tip: Dot, thing: Thing) {
  if (nth < 7 && !aria.here(nth)) return;
  const { stage, size, tone } = aria;
  const { look, cloths, papers } = stage;
  const paper = papers[wrap(tone + nth, papers.length)];
  const [w, h] = [rx * size, ry * size];
  const y = at[1] - (h - ry) * 0.6;
  balloon(pen, aria.form(nth), paper, [at[0], y], w, h, tip, 0.026);
  const own = turned(cloths, tone + nth);
  const main = distinct(paper, [thing === cheeseThing || thing === boltThing || thing === crownThing ? stage.gold : thing === leafThing ? near(look, 130, 0.42) : own[0], own[1], look.ink], 70);
  pen.at(at[0], y, h * 0.62, (p) => thing(p, main, distinct(paper, [own[2], own[1], look.ink].filter((color) => color !== main), 60)), 0, false, 0.07);
}

type Finery = 'helmet' | 'wig' | 'crown' | 'feather' | 'mask' | 'curls';
const FINERY: readonly Finery[] = ['helmet', 'wig', 'crown', 'feather', 'curls', 'mask'];
function finery(p: Pen, what: Finery, color: string, stage: Stage) {
  const { look, gold } = stage;
  const white = lerpColor(look.pale, look.ink, 0.06);
  if (what === 'helmet') {
    for (const s of [-1, 1]) p.blob(white, [[s * 0.8, -0.66], [s * 1.5, -0.9], [s * 1.8, -1.7], [s * 1.3, -1.46], [s * 1.06, -1.62], [s * 0.9, -1.2]]);
    p.form(gold, (c) => {
      c.moveTo(-0.96, -0.44);
      c.bezierCurveTo(-0.96, -1.5, 0.96, -1.5, 0.96, -0.44);
      c.quadraticCurveTo(0, -0.74, -0.96, -0.44);
    });
    p.poly(color, [[-0.13, -0.56], [0, -1.66], [0.13, -0.56]]);
  } else if (what === 'wig' || what === 'curls') {
    const hair = what === 'wig' ? white : color;
    for (const s of [-1, 1]) for (const [x, y, r] of [[0.98, 0.95, 0.27], [1.04, 0.5, 0.3], [0.98, 0.02, 0.33], [0.74, -0.44, 0.36]]) p.ball(hair, s * x, y, r);
    p.ball(hair, 0, -0.84, 0.62, 0.46);
    if (what === 'wig') for (const y of [-1.06, -0.84, -0.62]) p.arc(deep(look, hair, 0.3), 0.06, 0, y - 0.3, 0.46, 0.9, Math.PI - 0.9);
    else for (const s of [-1, 1]) p.poly(gold, [[0, -1.2], [s * 0.5, -1.5], [s * 0.5, -0.95]]);
  } else if (what === 'crown') p.poly(gold, [[-0.62, -0.6], [-0.78, -1.4], [-0.34, -1.08], [0, -1.6], [0.34, -1.08], [0.78, -1.4], [0.62, -0.6]]);
  else if (what === 'feather') {
    p.ball(color, 0, -0.72, 1.35, 0.26);
    p.blob(color, [[-0.7, -0.76], [-0.6, -1.3], [0.6, -1.3], [0.7, -0.76]]);
    p.limb(white, [[0.6, -0.86], [1.1, -1.7], [0.2, -2]], [0.12, 0.27, 0.08]);
  } else {
    p.box(color, -0.86, -0.36, 1.72, 0.5, 0.24);
    for (const s of [-1, 1]) p.disc(look.pale, s * 0.42, -0.1, 0.17, 0.13);
    for (const s of [-1, 1]) p.disc(look.ink, s * 0.42, -0.1, 0.08, 0.1);
    p.limb(gold, [[0.7, -0.34], [1.1, -1], [0.9, -1.5]], [0.08, 0.2, 0.05]);
  }
}

interface Turn {
  hands: readonly [Dot, Dot];
  mood?: Mood;
  turn?: number;
  nod?: number;
  look?: Finery;
  held?: BeastPose['held'];
  /** In the mouth */
  bite?: (head: Pen) => void;
}

function goat(pen: Pen, aria: Aria, nth: number, x: number, size: number, turn: Turn, y = 0.02) {
  if (!aria.here(nth)) return;
  const { stage, a, tone } = aria;
  const { look, sky, cloths, gold } = stage;
  const roll = wrap(a[4] * 5 + nth * 1.7, 5);
  const wool = roll < 2 ? lerpColor(look.pale, look.ink, 0.05) : roll < 3 ? near(look, 34, 0.76) : roll < 4 ? near(look, 24, 0.52) : lerpColor(look.ink, look.pale, 0.66);
  const coat = { ...coatOf(look, 'goat', sky), base: wool };
  coat.muzzle = distinct(wool, [light(look, wool, 0.6), deep(look, wool, 0.22)], 30);
  coat.line = distinct(wool, [look.ink, look.pale], 90);
  coat.lip = distinct(coat.muzzle, [look.ink, look.pale], 90);
  const horn = distinct(sky, [near(look, 36, 0.62), lerpColor(look.ink, look.pale, 0.5)], 60);
  const [cape, robe] = turned(cloths, tone + nth + 1);
  const what = turn.look ?? FINERY[wrap(Math.floor(a[5] * 6) + nth, 6)];
  pen.at(x, y, size, (p) => {
    // The cape hangs behind and blows a little
    const lining = distinct(cape, [gold, look.pale, look.ink], 60);
    const shape = (c: Ctx) => traceSmooth(c, [[-0.1, -0.56], [0.1, -0.56], [0.28, -0.3], [0.4, -0.03], [0.14, -0.05], [-0.16, -0.05], [-0.36, -0.02], [-0.26, -0.3]]);
    p.form(cape, shape);
    p.clip(shape, () => p.stroke(lining, 0.05, (c) => {
      c.moveTo(-0.44, -0.03);
      c.quadraticCurveTo(0, -0.1, 0.46, -0.04);
    }));
    drawBeast(p, coat, { hands: turn.hands, mood: turn.mood ?? 'open', turn: turn.turn ?? 0, nod: turn.nod ?? 0, held: turn.held, tail: false }, { top: robe, cloth: Math.floor(a[6] * 8), trim: distinct(robe, [gold, look.pale, look.ink], 60) });
    p.at(Math.sin(turn.nod ?? 0) * 0.17, -0.58 - Math.cos(turn.nod ?? 0) * 0.17, 0.205, (h) => {
      h.poly(distinct(robe, [wool, coat.muzzle, look.pale], 50), [[-0.3, 0.86], [0.3, 0.86], [0.2, 1.3], [0.04, 1.75], [-0.16, 1.34]]);
      for (const s of [-1, 1]) {
        h.limb(horn, [[s * 0.34, -0.72], [s * 0.56, -1.5], [s * 1.2, -1.9], [s * 1.62, -1.5]], [0.2, 0.19, 0.14, 0.05]);
        for (const [hx, hy] of [[0.4, -1.08], [0.58, -1.46], [0.88, -1.76]]) h.line(deep(look, horn, 0.45), 0.07, [s * (hx - 0.14), hy - 0.04], [s * (hx + 0.15), hy + 0.06]);
      }
      finery(h, what, distinct(wool, [cloths[wrap(tone + nth, cloths.length)], robe], 80), stage);
      turn.bite?.(h);
    }, turn.nod ?? 0, false, 0.12);
    p.ball(gold, 0, -0.545, 0.03);
  }, 0, false, 0.024);
}

const flowerIn = ({ look, cloths }: Stage) => (h: Pen) => {
  h.curve(near(look, 130, 0.36), 0.13, [[0.05, 0.62], [0.7, 0.72], [1.3, 0.5]]);
  h.at(1.45, 0.42, 0.44, (p) => flowerThing(p, distinct(near(look, 200, 0.7), [cloths[0], look.pale], 60), near(look, 46, 0.8)), 0, false, 0.12);
};

type Song = (pen: Pen, aria: Aria) => void;
/** What is sung on one ledge. The ledge is y = 0 and reaches 0.62 to each side. */
const NUMBERS: readonly Song[] = [
  // The hero sings with his mouth full
  (pen, aria) => {
    speech(pen, aria, 0, [0.52, -1.42], 0.52, 0.36, [0.14, -0.84], notesThing);
    goat(pen, aria, 0, -0.1, 1.08, { hands: [[-0.34, -0.66], [0.3, -0.5]], look: 'helmet', mood: 'puff', bite: flowerIn(aria.stage), held: [(h) => {
      h.line(deep(aria.stage.look, aria.stage.gold, 0.5), 0.05, [0, 0.1], [-0.05, -0.42]);
      h.poly(lerpColor(aria.stage.look.ink, aria.stage.look.pale, 0.72), [[-0.1, -0.38], [-0.07, -0.62], [0.02, -0.4]], 0.024);
    }, null] });
  },
  // The soprano has eaten the scenery
  (pen, aria) => {
    const { look, gold } = aria.stage;
    const green = near(look, 140, 0.42);
    pen.line(near(look, 24, 0.4), 0.07, [0.42, 0], [0.42, -0.5]);
    pen.form(green, (c) => {
      c.moveTo(0.16, -0.36);
      c.lineTo(0.42, -1.12);
      c.lineTo(0.5, -0.9);
      for (const [x, y] of [[0.44, -0.76], [0.52, -0.62], [0.46, -0.5]]) c.arc(x + 0.1, y, 0.07, -1.9, 1.9, true);
      c.lineTo(0.62, -0.36);
      c.closePath();
    });
    speech(pen, aria, 1, [-0.36, -1.46], 0.52, 0.36, [-0.2, -0.86], leafThing);
    goat(pen, aria, 1, -0.2, 1.06, { hands: [[-0.33, -0.6], [0.27, -0.42]], look: 'curls', turn: 0.4, mood: 'puff', bite: (h) => {
      for (const t of [-0.4, 0.1, 0.5]) h.limb(green, [[0.2, 0.62], [0.9 + t * 0.2, 0.66 + t]], [0.09, 0.2]);
      h.disc(gold, 0.16, 0.6, 0.1);
    } });
  },
  // A love duet with one flower for two
  (pen, aria) => {
    speech(pen, aria, 2, [0, -1.52], 0.6, 0.36, [-0.24, -0.8], heartThing);
    goat(pen, aria, 2, -0.36, 0.94, { hands: [[-0.26, -0.62], [0.28, -0.5]], turn: 0.7, nod: 0.12, look: 'crown' });
    goat(pen, aria, 3, 0.36, 0.94, { hands: [[-0.28, -0.44], [0.27, -0.66]], turn: -0.7, nod: -0.12, look: 'wig' });
  },
  // A cow asks whether there will be a break
  (pen, aria) => {
    const { look, sky } = aria.stage;
    speech(pen, aria, 8, [-0.2, -1.34], 0.44, 0.32, [0.42, -0.86], cupThing);
    pen.at(-0.04, 0.02, 1.1, (p) => drawCow(p, distinct(sky, [look.pale, near(look, 30, 0.7)], 50), near(look, 22, 0.34), near(look, 355, 0.68)), 0, false, 0.024);
  },
  // The choir, one of them asleep
  (pen, aria) => {
    speech(pen, aria, 4, [0.06, -1.42], 0.62, 0.36, [0.02, -0.72], aria.a[13] < 0.5 ? noteThing : cheeseThing);
    for (const [k, x] of [-0.42, 0.42, 0].entries()) goat(pen, aria, 4 + k, x, k === 2 ? 0.86 : 0.76, { hands: [[-0.09, -0.34], [0.09, -0.34]], mood: k === 1 ? 'sleep' : 'open', nod: k === 1 ? 0.3 : 0, held: [null, (h) => {
      for (const s of [-1, 1]) h.poly(s < 0 ? aria.stage.look.pale : light(aria.stage.look, aria.stage.gold, 0.5), [[-0.09, -0.08], [-0.09 + s * 0.16, -0.12], [-0.09 + s * 0.16, 0.08], [-0.09, 0.12]], 0.016);
    }] });
  },
  // Revenge, and thunder is included
  (pen, aria) => {
    const { look, gold } = aria.stage;
    speech(pen, aria, 5, [-0.48, -1.4], 0.54, 0.36, [0.02, -0.86], boltThing);
    goat(pen, aria, 5, 0.12, 1.08, { hands: [[-0.28, -0.42], [0.32, -0.7]], look: 'feather', held: [null, (h) => {
      h.poly(lerpColor(look.ink, look.pale, 0.84), [[-0.03, 0], [-0.01, -0.62], [0.03, -0.62], [0.05, 0]], 0.02);
      h.line(gold, 0.05, [-0.09, -0.02], [0.11, -0.02]);
    }] });
  },
  // The dying scene takes a long time
  (pen, aria) => {
    const { stage } = aria;
    speech(pen, aria, 6, [0.3, -1.16], 0.62, 0.38, [-0.24, -0.5], flowerThing);
    pen.at(0.42, -0.2, 1, (p) => goat(p, aria, 6, 0, 1.0, { hands: [[-0.1, -0.44], [0.24, -0.76]], look: 'wig', mood: 'open', held: [null, (h) => h.at(0.04, -0.1, 0.13, (q) => flowerThing(q, stage.cloths[wrap(aria.tone, stage.cloths.length)], stage.gold), 0, false, 0.14)] }), -Math.PI / 2 + 0.16);
  },
];

// scheme-mode: semantic
export const goatOperaBalloons: PatternGenerator = {
  name: 'goat-opera-balloons',
  displayName: 'Goat Opera Balloons',
  description:
    'The goats give an opera on the cliff: the hero sings with a full mouth, the soprano has eaten the scenery, a cow asks whether there will be a break, and the echo in the rock wants to be paid.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const singers = getParam(options, paramDefs, 'singers');
    const balloonForms = getParam(options, paramDefs, 'balloonForms');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 74);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, NUMBERS.length);
    const forms = deckOf(rand, BALLOON_FORMS.length);
    const [shiftX, shiftY, hue] = rolls(forkRand(rand), 3);

    const cloths = dyes(look, night ? 0.5 : 0.45);
    const sky = single ? lerpColor(bg, night ? pale : ink, night ? 0.08 : 0.2) : night ? lerpColor(bg, near(look, 235, 0.22), 0.55) : lerpColor(near(look, 205, 0.72), pale, 0.35);
    const gold = single ? lerpColor(ink, pale, 0.74) : near(look, 44, 0.7);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.35);
    const stage: Stage = { look, sky, gold, cloths, curtain: single ? lerpColor(ink, pale, 0.42) : near(look, 4, night ? 0.4 : 0.36), papers: [white, lerpColor(white, near(look, 46, 0.8), 0.45), white, lerpColor(white, near(look, 5, 0.66), 0.3), lerpColor(white, near(look, 160, 0.7), 0.3)] };
    const rocks = [0.42, 0.34, 0.5].map((level) => (single ? lerpColor(ink, pale, level + 0.08) : lerpColor(near(look, 26, level + 0.12), lerpColor(ink, pale, level + 0.14), 0.45)));

    const [cell, row] = [1.74, 2.12];
    pen.flat(sky, -hx, -hy, hx * 2, hy * 2);
    for (const j of span(-hy, hy + 1.9, row, shiftY * row)) {
      const y = (j + shiftY) * row;
      const shift = (shiftX + wrap(j, 2) * 0.5) * cell;
      const cols = span(-hx, hx, cell, shift);
      // Curtains hang on a rope from peak to peak
      for (const i of cols) {
        const x = shift + (i + 0.5) * cell;
        if (wrap(i + j, 2) || !see(x, y - 1.2, 1.4)) continue;
        const { curtain } = stage;
        const top = y - 1.56;
        for (const s of [-1, 1]) {
          const drape = (c: Ctx) => {
            c.moveTo(x, top);
            c.lineTo(x + s * cell * 0.62, top);
            c.lineTo(x + s * cell * 0.6, y - 0.1);
            c.lineTo(x + s * cell * 0.4, y - 0.1);
            c.bezierCurveTo(x + s * cell * 0.36, y - 0.7, x + s * cell * 0.3, y - 1.3, x, top + 0.26);
            c.closePath();
          };
          pen.form(curtain, drape, 0.022);
          pen.clip(drape, () => {
            for (let k = 0; k < 6; k++) pen.stroke(k % 2 ? light(look, curtain, 0.22) : deep(look, curtain, 0.3), 0.045, (c) => {
              c.moveTo(x + s * cell * (0.1 + k * 0.1), top);
              c.quadraticCurveTo(x + s * cell * (0.3 + k * 0.05), y - 1.1, x + s * cell * (0.42 + k * 0.035), y - 0.1);
            });
          });
          pen.limb(gold, [[x + s * cell * 0.34, y - 0.84], [x + s * cell * 0.62, y - 0.72]], [0.035, 0.03], 0.02);
        }
        for (let k = -3; k < 4; k++) pen.form(k % 2 ? gold : light(look, curtain, 0.12), (c) => {
          c.arc(x + k * cell * 0.177, top, cell * 0.09, 0, Math.PI);
          c.closePath();
        });
      }
      const arias = cols.map((i) => {
        const own = place(i, j);
        const a = rolls(own, 14);
        const lift = (a[0] - 0.5) * 0.2;
        return { i, x: shift + i * cell, y: y + lift, what: NUMBERS[dealt(deck, i + j * 4)], aria: { stage, rand: own, a, size: balloonSize, tone: Math.floor(hue * 12) + i + j * 2, form: (nth: number) => BALLOON_FORMS[forms[wrap(i * 3 + j * 5 + nth, balloonForms)]], here: (nth: number) => a[7 + (nth % 7)] < singers } satisfies Aria };
      });
      // The cliffs with their narrow ledges
      for (const { i, x, y: ledge } of arias) {
        if (!see(x, ledge + 0.9, 1.7)) continue;
        const rock = rocks[wrap(i + j, 3)];
        const r = place(i, j, 1);
        const jag = rolls(r, 10);
        const left: Dot[] = [];
        const right: Dot[] = [];
        for (let k = 0; k < 5; k++) {
          const wide = [0.42, 0.28, 0.22, 0.24, 0.3][k];
          left.push([x - wide - jag[k] * 0.1, ledge + 0.26 + k * 0.5], [x - wide + 0.06, ledge + 0.46 + k * 0.5]);
          right.push([x + wide + jag[k + 5] * 0.1, ledge + 0.26 + k * 0.5], [x + wide - 0.06, ledge + 0.46 + k * 0.5]);
        }
        const shape: Dot[] = [[x - 0.66, ledge], [x + 0.68, ledge], ...right, ...left.reverse()];
        pen.poly(rock, shape);
        pen.clip((c) => {
          for (const point of shape) c.lineTo(...point);
          c.closePath();
        }, () => {
          pen.facet(deep(look, rock, 0.24), [x + 0.12, ledge], [x + 0.3, ledge + 0.5], [x + 0.1, ledge + 1], [x + 0.34, ledge + 1.6], [x + 0.2, ledge + 2.6], [x + 2, ledge + 2.6], [x + 2, ledge]);
          pen.facet(light(look, rock, 0.2), [x - 0.5, ledge + 0.3], [x - 0.22, ledge + 0.42], [x - 0.36, ledge + 0.72]);
          pen.flat(near(look, 135, night ? 0.42 : 0.46), x - 0.8, ledge - 0.1, 1.6, 0.16);
          for (let k = -4; k < 5; k++) pen.facet(near(look, 135, night ? 0.42 : 0.46), [x + k * 0.17 - 0.09, ledge + 0.05], [x + k * 0.17 + 0.09, ledge + 0.05], [x + k * 0.17, ledge + 0.13]);
        });
        // Clouds hide the foot of the rock
        const mist = lerpColor(sky, pale, night ? 0.22 : 0.6);
        for (const [dx, dy, r] of [[-0.42, 2.34, 0.2], [-0.12, 2.24, 0.26], [0.22, 2.28, 0.24], [0.5, 2.38, 0.17]]) pen.disc(mist, x + dx, ledge + dy, r * 1.15, r);
        pen.flat(mist, x - 0.6, ledge + 2.36, 1.26, 0.18, 0.09);
        // The echo lives in the rock and wants to be paid
        if (jag[4] < 0.34) {
          const dark = distinct(rock, [ink, pale], 70);
          for (const s of [-1, 1]) {
            pen.disc(dark, x - 0.06 + s * 0.13, ledge + 0.27, 0.032, 0.045);
            pen.line(dark, 0.03, [x - 0.06 + s * 0.07, ledge + 0.2], [x - 0.06 + s * 0.2, ledge + 0.16]);
          }
          pen.disc(dark, x - 0.06, ledge + 0.4, 0.07, 0.055);
          const aria = arias.find((one) => one.i === i)!.aria;
          speech(pen, { ...aria, size: 1 }, 7, [x + 0.66, ledge + 0.34], 0.26, 0.2, [x + 0.04, ledge + 0.4], coinsThing);
        }
      }
      for (const { x, y: ledge, what, aria } of arias) if (see(x, ledge - 0.8, 1.6)) pen.at(x, ledge, 1, (p) => what(p, aria));
    }
    ctx.restore();
  },
};
