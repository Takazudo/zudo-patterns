import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'teaTable', label: 'Tea Table (simple to rich)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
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
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.like(pixel * size, rim));
    ctx.restore();
  }
  like(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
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
// ── People, one unit tall, standing on y = 0 ─────────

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
// ── The plane ─────────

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
// ── Animals on two legs, one unit tall, standing on y = 0 ─────────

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
// ── Insects on two legs, one unit tall, standing on y = 0 ─────────

type BugKind = 'beetle' | 'fly' | 'bee' | 'ant' | 'cricket' | 'butterfly' | 'ladybird' | 'moth';
interface Bug {
  kind: BugKind;
  skin: string;
  shell: string;
  mark: string;
  wing: string;
}
function bugOf(look: Look, rand: Rand, kind: BugKind, behind: string): Bug {
  const own = rolls(rand, 3);
  const natural = { beetle: [170, 0.4], fly: [215, 0.36], bee: [46, 0.72], ant: [15, 0.36], cricket: [115, 0.5], butterfly: [280, 0.3], ladybird: [5, 0.48], moth: [35, 0.5] }[kind];
  const wanted = own[0] < 0.6 ? near(look, natural[0], natural[1]) : pick(look.brights, own[1]);
  const shell = distinct(behind, [wanted, ...look.brights, look.pale, look.ink], 70);
  // Faces are never dark, so that their eyes are never white
  const skin = lightness(shell) > 7 && (kind === 'cricket' || kind === 'bee' || kind === 'ant') ? shell : distinct(behind, [toned(look, shell, 0.74), toned(look, shell, 0.86), look.pale], 45);
  return { kind, skin, shell, mark: distinct(shell, [look.ink, look.pale], 90), wing: distinct(behind, [light(look, pick(look.brights, own[2]), 0.45), look.pale, look.ink], 60) };
}
/** A bug's head with a radius of one */
function bugHead(pen: Pen, skin: string, mood: Mood = 'smile', turn = 0, feelers = 1) {
  const { look } = pen;
  const line = distinct(skin, [look.ink, look.pale], 90);
  const dx = turn * 0.3;
  const rod = distinct(look.bg, [deep(look, skin, 0.4), light(look, skin, 0.4)], 60);
  for (const s of [-1, 1]) {
    pen.curve(rod, 0.13, [[s * 0.3 + dx, -0.8], [s * 0.5 + dx, -1.4 * feelers - 0.1], [s * 1.0 + dx, -1.75 * feelers]]);
    pen.disc(rod, s * 1.0 + dx, -1.75 * feelers, 0.17);
  }
  pen.ball(skin, 0, 0, 1.02, 0.96);
  for (const s of [-1, 1]) {
    const x = s * 0.42 + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(line, 0.12, x, mood === 'sleep' ? -0.16 : 0.06, 0.2, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(line, x, -0.08, 0.17, 0.22);
      pen.disc(distinct(line, [look.pale, look.ink], 90), x - 0.05, -0.16, 0.065);
    }
    pen.disc(withAlpha(near(look, 5, 0.6), 0.5), s * 0.68 + dx, 0.28, 0.18, 0.12);
  }
  if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(dx - 0.3, 0.32);
    c.quadraticCurveTo(dx, 0.4, dx + 0.3, 0.32);
    c.bezierCurveTo(dx + 0.24, 0.82, dx - 0.24, 0.82, dx - 0.3, 0.32);
  }, 0);
  else if (mood === 'open') pen.disc(line, dx, 0.46, 0.14, 0.19);
  else if (mood === 'puff' || mood === 'sleep') pen.line(line, 0.1, [dx - 0.14, 0.44], [dx + 0.14, 0.44]);
  else pen.arc(line, 0.1, dx, 0.18, 0.3, 0.2 * Math.PI, 0.8 * Math.PI);
}
function drawBug(pen: Pen, bug: Bug, pose: BeastPose, gear: Gear = {}) {
  const { look, pixel } = pen;
  const { kind, skin, shell, mark, wing } = bug;
  const { hands, hip = [0, -0.26], neck = [0, -0.6], feet = [[-0.1, 0], [0.1, 0]], arms, legs, turn = 0, nod = 0, mood = 'smile', held } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = distinct(look.bg, [deep(look, skin, 0.35), light(look, skin, 0.35)], 55);
  pen.at(...neck, 1, (b) => {
    if (kind === 'butterfly' || kind === 'moth') for (const s of [-1, 1]) {
      const upper: Dot[] = [[s * 0.03, 0.12], [s * 0.2, -0.24], [s * 0.46, -0.26], [s * 0.44, 0.06], [s * 0.2, 0.2]];
      const lower: Dot[] = [[s * 0.03, 0.14], [s * 0.3, 0.12], [s * 0.38, 0.32], [s * 0.2, 0.46], [s * 0.06, 0.3]];
      b.blob(kind === 'moth' ? wing : shell, lower);
      b.blob(wing, upper);
      b.disc(mark, s * 0.34, -0.1, 0.07);
      b.disc(shell, s * 0.34, -0.1, 0.035);
      b.disc(mark, s * 0.25, 0.3, 0.045);
    }
    else if (kind === 'fly' || kind === 'bee') for (const s of [-1, 1]) b.ball(lerpColor(wing, look.pale, 0.4), s * 0.22, 0.08, 0.2, 0.1, s * -0.6);
    else if (kind === 'beetle' || kind === 'ladybird') {
      b.ball(shell, 0, spine * 0.62, 0.235, spine * 0.78);
      if (kind === 'ladybird') for (const s of [-1, 1]) for (const y of [0.25, 0.65, 1.02]) b.disc(mark, s * (0.2 - Math.abs(y - 0.6) * 0.1), spine * y, 0.04);
    } else if (kind === 'cricket') for (const s of [-1, 1]) b.limb(shell, [[s * 0.08, spine * 0.8], [s * 0.3, spine * 0.2], [s * 0.3, spine + 0.24]], [0.05, 0.045, 0.018]);
  }, axis);
  for (const i of [0, 1] as const) {
    const start = at(1, (i ? 1 : -1) * 0.06);
    const foot = feet[i];
    pen.limb(thin, [start, bent(start, foot, 0.15, 0.15, i ? 1 : -1, legs?.[i]), foot], [0.026, 0.024, 0.022], 0);
    pen.ball(gear.trim ?? mark, foot[0] + (i ? 0.02 : -0.02), foot[1] - 0.02, 0.05, 0.026);
  }
  // The lower pair of arms rests on the hips
  for (const s of [-1, 1]) pen.curve(thin, 0.036, [at(0.5, s * 0.08), at(0.52, s * 0.24), at(0.82, s * 0.13)]);
  const slim = kind === 'ant' ? 0.75 : 1;
  const body = [at(-0.04, 0), at(0.08, 0.08 * slim), at(0.45, 0.115 * slim), at(0.85, 0.13), at(1.2, 0.085), at(1.32, 0), at(1.2, -0.085), at(0.85, -0.13), at(0.45, -0.115 * slim), at(0.08, -0.08 * slim)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  const belly = kind === 'beetle' || kind === 'ladybird' ? light(look, skin, 0.25) : kind === 'butterfly' || kind === 'moth' ? skin : shell;
  pen.form(belly, shape);
  pen.clip(shape, () => pen.at(...neck, 1, (b) => {
    if (kind === 'bee') for (const y of [0.35, 0.72, 1.08]) b.flat(mark, -0.2, spine * y, 0.4, spine * 0.17);
    else for (const y of [0.55, 0.8, 1.05]) b.stroke(withAlpha(deep(look, belly, 0.7), 0.6), 0.012, (c) => {
      c.moveTo(-0.16, spine * y);
      c.quadraticCurveTo(0, spine * (y + 0.12), 0.16, spine * y);
    });
    if (gear.top) {
      b.flat(gear.top, -0.3, -0.1, 0.6, spine * 1.0 + 0.1);
      if (gear.cloth !== undefined && pixel > 30) ornament(b, gear.cloth, gear.trim ?? look.pale, gear.trim ?? look.pale, [-0.18, 0, 0.18, spine], 0.06);
    }
    if (gear.apron) b.box(gear.apron, -0.09, 0.08, 0.18, spine * 1.1, 0.03);
  }, axis));
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.13, neck[1] - Math.cos(lean) * 0.13, 0.155, (head) => {
    bugHead(head, skin, mood, turn, kind === 'cricket' ? 1.4 : 1);
    if (gear.glasses) spectacles(head, gear.glasses, turn * 0.3);
    if (gear.hat && gear.hat !== 'none') head.at(0, -0.06, 0.94, (h) => drawHat(h, gear.hat as Hat, gear.hatColor ?? look.pale, true));
  }, lean, false, 0.15);
  if (gear.scarf) pen.limb(gear.scarf, [at(0, -0.09), at(0.08, 0), at(0, 0.09)], [0.03, 0.036, 0.03]);
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.08);
    const joint = bent(start, hands[i], 0.17, 0.16, i ? 1 : -1, arms?.[i]);
    pen.limb(thin, [start, joint, hands[i]], [0.026, 0.024, 0.022], 0);
    if (gear.top) pen.limb(gear.top, [start, between(start, joint, 0.9)], [0.042, 0.038]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    pen.ball(gear.trim ?? thin, ...hands[i], 0.034);
  }
}
// ── A snail that glides to the right on y = 0, about one unit long ─────────

function drawSnail(pen: Pen, skin: string, shell: string, mark: string, style: number, mood: Mood = 'smile', look2 = 0) {
  const { look } = pen;
  const line = distinct(skin, [look.ink, look.pale], 90);
  for (const [x, k] of [[0.36, -0.06], [0.44, 0.08]] as const) {
    pen.limb(skin, [[x, -0.36], [x + k * 0.5, -0.5], [x + k + 0.02, -0.6]], [0.026, 0.02, 0.018]);
    pen.ball(skin, x + k + 0.02, -0.61, 0.036);
    pen.disc(line, x + k + 0.03, -0.615, 0.018);
  }
  pen.blob(skin, [[-0.58, 0], [-0.4, -0.07], [-0.1, -0.13], [0.14, -0.16], [0.27, -0.36], [0.4, -0.43], [0.53, -0.34], [0.5, -0.16], [0.38, 0], [0, 0.005]]);
  pen.at(-0.1, -0.31, 0.29, (s) => snailShell(s, shell, mark, style), look2);
  if (mood === 'sleep' || mood === 'shut' || mood === 'laugh') pen.arc(line, 0.016, 0.44, -0.29, 0.03, Math.PI, TAU);
  pen.arc(line, 0.016, 0.455, -0.265, 0.045, 0.15, 2.2);
  pen.disc(withAlpha(near(look, 5, 0.6), 0.6), 0.38, -0.24, 0.026, 0.02);
}
/** A round shell with a radius of one and nine kinds of marks */
function snailShell(pen: Pen, shell: string, mark: string, style: number) {
  const { look } = pen;
  const rim = deep(look, shell, 0.72);
  const spiral = (width: number, color: string, shift = 0) => pen.stroke(color, width, (c) => {
    for (let i = 0; i <= 44; i++) c.lineTo(...polar(0.94 * (1 - i / 47), 0.9 + (i / 44) * TAU * 2.1 + shift, 0.02, 0.02));
  });
  pen.ball(shell, 0, 0, 1, 1, 0, 0.11);
  pen.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
    const way = wrap(style, 9);
    if (way === 0) spiral(0.2, mark);
    else if (way === 1) for (let i = 0; i < 12; i++) pen.limb(mark, [polar(0.15, (i / 12) * TAU), polar(0.6, (i / 12) * TAU + 0.25), polar(1.05, (i / 12) * TAU + 0.35)], [0.02, 0.07, 0.13], 0);
    else if (way === 2) for (let i = 0; i < 9; i++) pen.disc(mark, ...polar(0.72, (i / 9) * TAU), 0.14);
    else if (way === 3) for (const r of [0.86, 0.5]) pen.stroke(mark, 0.12, (c) => {
      for (let i = 0; i <= 28; i++) c.lineTo(...polar(r + (i % 2 ? 0.1 : -0.1), (i / 28) * TAU));
    });
    else if (way === 4) for (let i = 0; i < 8; i++) pen.facet(mark, [0, 0], polar(1.2, (i / 8) * TAU), polar(1.2, ((i + 0.5) / 8) * TAU));
    else if (way === 5) for (let i = 0; i < 7; i++) {
      const [x, y] = polar(0.68, (i / 7) * TAU);
      for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.13, (k / 5) * TAU, x, y), 0.08);
    }
    else if (way === 6) for (const r of [0.96, 0.66, 0.36]) pen.arc(mark, 0.13, 0, 0, r, 0, TAU);
    else if (way === 7) ornament(pen, 4, mark, mark, [-1, -1, 1, 1], 0.3);
    else ornament(pen, 7, mark, mark, [-1, -1, 1, 1], 0.42);
    if (way) spiral(0.075, rim);
    pen.arc(withAlpha(look.pale, 0.5), 0.09, 0, 0, 0.8, Math.PI * 1.05, Math.PI * 1.45);
  });
}
const cupProp = (color: string) => (pen: Pen) => {
  pen.arc(deep(pen.look, color, 0.4), 0.018, 0.05, -0.03, 0.032, -1.5, 1.5);
  pen.form(color, (c) => {
    c.moveTo(-0.055, -0.08);
    c.lineTo(0.055, -0.08);
    c.quadraticCurveTo(0.05, 0.02, 0, 0.02);
    c.quadraticCurveTo(-0.05, 0.02, -0.055, -0.08);
  }, 0.014);
  for (const x of [-0.02, 0.02]) pen.curve(withAlpha(pen.look.pale, 0.7), 0.012, [[x, -0.11], [x + 0.015, -0.14], [x - 0.01, -0.17], [x + 0.005, -0.2]]);
};

interface Plumage {
  back: string;
  throat: string;
  belly: string;
  wing: string;
  tip: string;
  /** 0 a fan, 1 a fork, 2 two long ribbons with rackets */
  tail: number;
  crest: boolean;
  bend: number;
}
type Wings = 'up' | 'down' | 'folded';
/** Seven or so feathers, one beside the other, around the shoulder */
function wingFan(pen: Pen, color: string, tip: string, from: number, to: number, long: number) {
  const count = 7;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const a = mix(from, to, t);
    const r = long * (1 - t * 0.5);
    const [x, y] = polar(r, a);
    const n = 0.052;
    pen.form(i % 2 ? color : light(pen.look, color, 0.22), (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(x * 0.55 - Math.sin(a) * n * 1.5, y * 0.55 + Math.cos(a) * n * 1.5, x - Math.sin(a) * n * 0.4, y + Math.cos(a) * n * 0.4);
      c.quadraticCurveTo(x * 1.06, y * 1.06, x + Math.sin(a) * n, y - Math.cos(a) * n);
      c.quadraticCurveTo(x * 0.5 + Math.sin(a) * n * 1.4, y * 0.5 - Math.cos(a) * n * 1.4, 0, 0);
    }, 0.014);
    pen.disc(tip, x * 0.86, y * 0.86, n * 0.95, n * 0.5, a);
  }
  pen.ball(tip, 0, 0, 0.075, 0.06, (from + to) / 2, 0.014);
}
/** Looks to the right, about 1.3 long with bill and tail. The body is around 0, 0. */
function hummingbird(pen: Pen, bird: Plumage, wings: Wings, mood: Mood = 'smile') {
  const { look } = pen;
  const { back, throat, belly, wing, tip, tail, crest, bend } = bird;
  // Marks of the beating wings, as flat arcs
  if (wings !== 'folded') {
    const mark = withAlpha(light(look, wing, 0.55), look.night ? 0.4 : 0.75);
    const way = wings === 'up' ? -1 : 1;
    for (const [r, w] of [[0.62, 0.05], [0.73, 0.03]] as const) pen.arc(mark, w, -0.02, -0.08, r, way < 0 ? -2.9 : 0.75, way < 0 ? -0.95 : 2.35);
  }
  // Wing on the far side
  if (wings !== 'folded') pen.at(0.04, -0.09, 1, (p) => wingFan(p, deep(look, wing, 0.3), deep(look, tip, 0.25), wings === 'up' ? -0.95 : 0.95, wings === 'up' ? -1.9 : 1.95, 0.52));
  // Tail
  const feather = (a: number, long: number, wide: number, color: string) => pen.limb(color, [[-0.2, 0.16], polar(long * 0.6, a, -0.2, 0.16), polar(long, a, -0.2, 0.16)], [0.03, wide, wide * 0.7]);
  if (tail === 0) for (let i = 0; i < 5; i++) feather(2.1 + i * 0.2, 0.34, 0.04, i % 2 ? back : tip);
  else if (tail === 1) for (const [a, l] of [[2.15, 0.44], [2.8, 0.44], [2.35, 0.28], [2.6, 0.28]]) feather(a, l, 0.036, l > 0.4 ? back : tip);
  else for (const s of [0, 1]) {
    pen.curve(back, 0.028, [[-0.2, 0.15], [-0.36, 0.3 + s * 0.05], [-0.42 - s * 0.12, 0.5 - s * 0.06], [-0.34 - s * 0.24, 0.62 - s * 0.05]]);
    pen.ball(tip, -0.34 - s * 0.24, 0.63 - s * 0.05, 0.062, 0.045, 0.4);
  }
  // Body
  const body: Dot[] = [[0.18, -0.24], [0.02, -0.17], [-0.12, -0.02], [-0.26, 0.17], [-0.12, 0.2], [0.08, 0.14], [0.2, 0.0], [0.27, -0.13]];
  pen.blob(back, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.blob(belly, [[0.32, -0.16], [0.14, -0.06], [0.02, 0.07], [-0.2, 0.2], [0.0, 0.26], [0.3, 0.1]], 0);
    pen.blob(throat, [[0.36, -0.22], [0.15, -0.16], [0.1, -0.02], [0.2, 0.05], [0.34, -0.06]], 0);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) pen.arc(light(look, throat, 0.5), 0.013, 0.13 + i * 0.052 + (j % 2) * 0.026, -0.12 + j * 0.045, 0.026, 0, Math.PI);
  });
  // Head
  if (crest) for (const a of [-2.7, -2.35, -2.0]) pen.limb(tip, [polar(0.1, a, 0.25, -0.27), polar(0.2, a - 0.1, 0.25, -0.27), polar(0.28, a - 0.35, 0.25, -0.27)], [0.03, 0.026, 0.01], 0.013);
  pen.limb(look.night ? light(look, look.ink, 0.3) : look.ink, [[0.36, -0.27], [0.58, -0.28 - bend * 0.03], [0.82, -0.27 + bend * 0.07]], [0.026, 0.016, 0.009], 0.01);
  pen.ball(back, 0.26, -0.27, 0.135, 0.125);
  pen.blob(throat, [[0.2, -0.2], [0.3, -0.22], [0.38, -0.25], [0.36, -0.15], [0.25, -0.12]], 0);
  pen.blob(belly, [[0.24, -0.29], [0.33, -0.35], [0.38, -0.27], [0.31, -0.23]], 0);
  if (mood === 'sleep' || mood === 'laugh' || mood === 'shut') pen.arc(look.ink, 0.017, 0.31, mood === 'sleep' ? -0.3 : -0.275, 0.026, mood === 'sleep' ? 0.1 : Math.PI, mood === 'sleep' ? Math.PI - 0.1 : TAU);
  else {
    pen.disc(look.ink, 0.31, -0.285, 0.027, 0.032);
    pen.disc(look.pale, 0.32, -0.296, 0.009);
  }
  // Near wing and feet
  if (wings === 'folded') pen.at(0.05, -0.08, 1, (p) => wingFan(p, wing, tip, 2.5, 2.05, 0.42));
  else pen.at(0.0, -0.1, 1, (p) => wingFan(p, wing, tip, wings === 'up' ? -1.45 : 1.55, wings === 'up' ? -2.75 : 2.7, 0.6));
}
/** An open flower that is a cup. The rim is at y = 0, the stalk goes on below. */
function flowerCup(pen: Pen, color: string, kind: number, tea: string) {
  const { look } = pen;
  const dark = deep(look, color, 0.25);
  const leaf = near(look, 125, 0.46);
  // Handle and saucer
  pen.stroke(leaf, 0.03, (c) => {
    c.moveTo(0.17, 0.05);
    c.bezierCurveTo(0.34, 0.02, 0.32, 0.22, 0.12, 0.2);
  });
  pen.blob(leaf, [[-0.3, 0.29], [0, 0.265], [0.3, 0.29], [0, 0.35]]);
  if (kind === 0) {
    for (const x of [-0.13, 0.13]) pen.blob(dark, [[x - 0.08, 0.02], [x, -0.11], [x + 0.08, 0.02], [x, 0.16]]);
    pen.ball(tea, 0, 0.0, 0.17, 0.045);
    pen.form(color, (c) => {
      c.moveTo(-0.21, -0.05);
      c.quadraticCurveTo(-0.1, 0.05, 0, -0.03);
      c.quadraticCurveTo(0.1, 0.05, 0.21, -0.05);
      c.bezierCurveTo(0.24, 0.2, 0.12, 0.28, 0, 0.28);
      c.bezierCurveTo(-0.12, 0.28, -0.24, 0.2, -0.21, -0.05);
    });
  } else if (kind === 1) {
    pen.form(color, (c) => {
      c.moveTo(-0.24, 0);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.2 + i * 0.08, 0.07, -0.16 + i * 0.08, 0);
      c.bezierCurveTo(0.16, 0.12, 0.13, 0.27, 0, 0.28);
      c.bezierCurveTo(-0.13, 0.27, -0.16, 0.12, -0.24, 0);
    });
    pen.ball(tea, 0, -0.005, 0.2, 0.042);
  } else {
    pen.ball(color, 0, 0.13, 0.2, 0.155);
    for (let i = 0; i < 5; i++) pen.blob(i % 2 ? light(look, color, 0.25) : dark, [[-0.2 + i * 0.08, 0.03], [-0.12 + i * 0.08, 0.03], [-0.09 + i * 0.075, 0.2], [-0.14 + i * 0.075, 0.24]], 0.012);
    pen.ball(tea, 0, 0.0, 0.17, 0.043);
  }
}
/** A bell flower that is a pot, with a spout to the right. The middle is at 0, 0. */
function flowerPot(pen: Pen, color: string) {
  const { look } = pen;
  const leaf = near(look, 125, 0.46);
  pen.stroke(leaf, 0.045, (c) => c.ellipse(-0.27, 0, 0.13, 0.16, 0, Math.PI * 0.45, Math.PI * 1.6));
  pen.limb(color, [[0.2, 0.06], [0.36, 0.0], [0.44, -0.16]], [0.07, 0.05, 0.036]);
  pen.ball(color, 0, 0, 0.28, 0.24);
  for (let i = -1; i < 2; i++) pen.curve(deep(look, color, 0.25), 0.02, [[i * 0.1, -0.2], [i * 0.19, 0], [i * 0.1, 0.21]]);
  for (let i = 0; i < 5; i++) pen.blob(light(look, color, 0.35), [[-0.21 + i * 0.105, -0.17], [-0.155 + i * 0.105, -0.23], [-0.1 + i * 0.105, -0.17], [-0.155 + i * 0.105, -0.06]], 0.014);
  pen.blob(leaf, [[-0.12, -0.22], [0, -0.3], [0.12, -0.22], [0, -0.18]]);
  pen.ball(near(look, 45, 0.76), 0, -0.31, 0.04);
}
function blossom(pen: Pen, color: string, heart: string, petals: number) {
  for (let k = 0; k < petals; k++) {
    const a = (k / petals) * TAU;
    pen.at(0, 0, 1, (p) => {
      p.blob(k % 2 ? color : light(p.look, color, 0.18), [[0.05, 0], [0.42, -0.36], [0.92, -0.3], [1, 0], [0.92, 0.3], [0.42, 0.36]], 0.05);
      p.line(deep(p.look, color, 0.3), 0.05, [0.3, 0], [0.7, 0]);
    }, a);
  }
  pen.ball(heart, 0, 0, 0.25, undefined, 0, 0.05);
  for (let k = 0; k < 6; k++) pen.disc(deep(pen.look, heart, 0.45), ...polar(0.14, (k / 6) * TAU), 0.036);
}
function leafAt(pen: Pen, color: string, x: number, y: number, angle: number, long: number, rim = 0.05) {
  pen.at(x, y, long, (p) => {
    p.blob(color, [[0, 0], [0.35, -0.24], [0.75, -0.18], [1, 0], [0.75, 0.18], [0.35, 0.24]], rim);
    p.line(rim ? deep(p.look, color, 0.3) : light(p.look, color, 0.4), 0.04, [0.05, 0], [0.85, 0]);
  }, angle);
}
interface Party {
  look: Look;
  air: string;
  leaf: string;
  tones: readonly string[];
  tea: string;
  rand: Rand;
  rich: number;
  /** Draws the next bird: place, wings, whether it looks to the left, how it feels, its turn */
  bird: (x: number, y: number, wings: Wings, left?: boolean, mood?: Mood, turn?: number) => void;
}
const cube = (pen: Pen, x: number, y: number, s = 0.06, turn = 0.4) => pen.at(x, y, 1, (p) => {
  p.box(p.look.pale, -s / 2, -s / 2, s, s, 0.008, 0.013);
  p.flat(lerpColor(p.look.pale, p.look.ink, 0.2), s * 0.1, -s * 0.3, s * 0.3, s * 0.7);
}, turn);
const steam = (pen: Pen, x: number, y: number) => {
  for (const s of [-1, 1]) pen.curve(withAlpha(pen.look.pale, 0.85), 0.02, [[x + s * 0.05, y], [x + s * 0.08, y - 0.06], [x + s * 0.03, y - 0.12], [x + s * 0.06, y - 0.18]]);
};
/** Something that hangs on a vine from the branch at y = 0 */
const hang = (pen: Pen, leaf: string, x: number, y: number, width = 0) => {
  for (const s of width ? [-1, 1] : [0]) {
    pen.curve(deep(pen.look, leaf, 0.3), 0.026, [[x + s * width * 0.5, 0], [x + s * width * 0.85 + 0.02, y * 0.5], [x + s * width, y]]);
    leafAt(pen, leaf, x + s * width * 0.85, y * 0.45, s ? (s > 0 ? -0.5 : -2.6) : -0.6, 0.13);
  }
};
type Scenelet = (pen: Pen, party: Party) => void;
const SCENELETS: readonly Scenelet[] = [
  (pen, p) => { // Tea is poured in the air
    p.bird(-0.62, 0.62, 'up', false, 'smile', 0.1);
    pen.at(-0.02, 0.62, 0.95, (q) => flowerPot(q, p.tones[0]), 0.35);
    pen.curve(p.tea, 0.032, [[0.42, 0.62], [0.5, 0.72], [0.52, 0.95]]);
    pen.at(0.52, 0.97, 1, (q) => flowerCup(q, p.tones[1], 0, p.tea));
    p.bird(0.93, 0.58, 'down', true, 'laugh');
  },
  (pen, p) => { // Sugar is thrown and caught
    p.bird(-0.66, 0.62, 'up', false, 'laugh', -0.25);
    p.bird(0.7, 0.78, 'down', true, 'open', 0.15);
    const count = 2 + Math.round(p.rich * 4);
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      cube(pen, mix(-0.0, 0.22, t) - 0.08 + t * 0.12, 0.3 + (2 * t - 1) ** 2 * 0.3 - 0.06, 0.075, i * 0.7);
    }
    hang(pen, p.leaf, 0.02, 0.92);
    pen.at(0.02, 0.92, 0.95, (q) => {
      flowerCup(q, p.tones[2], 2, p.look.pale);
      for (const [x, y] of [[-0.09, -0.02], [0.0, -0.05], [0.08, -0.01]]) cube(q, x, y, 0.075, x * 4);
    });
  },
  (pen, p) => { // The bumblebee is too heavy for the chair
    hang(pen, p.leaf, 0, 0.98, 0.3);
    pen.limb(near(p.look, 26, 0.44), [[-0.34, 0.92], [0, 1.06], [0.34, 0.92]], [0.03, 0.034, 0.03]);
    pen.at(0, 1.04, 1.05, (q) => {
      const gold = near(p.look, 46, 0.74);
      for (const s of [-1, 1]) q.ball(lerpColor(p.look.pale, p.air, 0.25), s * 0.24, -0.5, 0.17, 0.1, s * -0.5);
      q.ball(gold, 0, -0.24, 0.28, 0.25);
      q.clip((c) => c.ellipse(0, -0.24, 0.28, 0.25, 0, 0, TAU), () => { for (const y of [-0.34, -0.16]) q.flat(p.look.ink, -0.4, y, 0.8, 0.09); });
      for (const s of [-1, 1]) q.limb(p.look.ink, [[s * 0.1, -0.03], [s * 0.14, 0.12]], [0.022, 0.026], 0);
      q.at(0, -0.53, 0.16, (h) => bugHead(h, gold, 'shut'), 0, false, 0.12);
      q.limb(p.look.ink, [[-0.2, -0.36], [-0.32, -0.28], [-0.24, -0.2]], [0.018, 0.018, 0.018], 0);
      q.limb(p.look.ink, [[0.2, -0.36], [0.31, -0.42], [0.25, -0.52]], [0.018, 0.018, 0.018], 0);
      q.at(0.25, -0.53, 1.1, cupProp(p.tones[1]));
    });
    p.bird(-0.78, 0.52, 'up', false, 'open', 0.2);
    p.bird(0.8, 0.66, 'down', true, 'smile');
  },
  (pen, p) => { // One is asleep and must be held
    p.bird(-0.02, 0.72, 'folded', false, 'sleep', 0.25);
    const cloth = p.tones[1];
    pen.blob(withAlpha(cloth, 1), [[-0.36, 0.84], [-0.06, 0.98], [0.26, 0.86], [0.2, 1.06], [-0.06, 1.12], [-0.32, 1.04]]);
    pen.clip((c) => traceSmooth(c, [[-0.36, 0.84], [-0.06, 0.98], [0.26, 0.86], [0.2, 1.06], [-0.06, 1.12], [-0.32, 1.04]]), () => ornament(pen, 2, p.look.pale, p.look.pale, [-0.4, 0.82, 0.3, 1.14], 0.1));
    pen.curve(deep(p.look, cloth, 0.3), 0.022, [[-0.34, 0.86], [-0.44, 0.76], [-0.52, 0.62]]);
    pen.curve(deep(p.look, cloth, 0.3), 0.022, [[0.25, 0.88], [0.34, 0.74], [0.42, 0.6]]);
    p.bird(-0.98, 0.75, 'up', false, 'smile', -0.1);
    p.bird(0.98, 0.72, 'up', true, 'smile', 0.1);
    for (const [x, y, r] of [[0.24, 0.3, 0.02], [0.32, 0.22, 0.03], [0.43, 0.13, 0.038]]) pen.arc(p.look.night ? p.look.pale : p.look.ink, 0.014, x, y, r, 0, TAU);
  },
  (pen, p) => { // The snail comes for the next party
    pen.limb(near(p.look, 26, 0.44), [[-0.75, 1.13], [-0.2, 1.06], [0.4, 1.12], [0.72, 1.06]], [0.02, 0.04, 0.04, 0.016]);
    leafAt(pen, p.leaf, 0.6, 1.08, -0.4, 0.2);
    leafAt(pen, p.leaf, -0.62, 1.12, 2.7, 0.2);
    pen.at(-0.08, 1.07, 0.86, (q) => {
      drawSnail(q, distinct(p.air, [near(p.look, 40, 0.8), near(p.look, 30, 0.6)], 50), p.tones[0], distinct(p.tones[0], [p.look.pale, p.look.ink], 90), Math.floor(p.rand() * 9), 'smile');
      // With a present on the back
      q.box(p.tones[1], -0.24, -0.8, 0.26, 0.2, 0.015);
      q.flat(p.look.pale, -0.135, -0.8, 0.045, 0.2);
      for (const s of [-1, 1]) q.ball(p.look.pale, -0.112 + s * 0.05, -0.83, 0.05, 0.03, s * 0.5, 0.014);
    }, -0.02);
    p.bird(0.62, 0.52, 'up', true, 'open', 0.15);
  },
  (pen, p) => { // A cake on a leaf
    hang(pen, p.leaf, 0, 0.94, 0.36);
    pen.blob(p.leaf, [[-0.46, 0.93], [0, 0.89], [0.46, 0.93], [0, 1.03]]);
    const pink = near(p.look, 345, 0.7);
    for (const [y, r, tone] of [[0.92, 0.25, pink], [0.79, 0.17, p.look.pale], [0.68, 0.1, pink]] as const) {
      pen.box(tone, -r, y - 0.13, r * 2, 0.14, 0.03);
      for (let i = 0; i < 5; i++) pen.disc(tone === pink ? p.look.pale : p.tones[0], -r * 0.8 + i * r * 0.4, y - 0.1, 0.022);
    }
    pen.ball(near(p.look, 5, 0.5), 0, 0.53, 0.036);
    p.bird(-0.8, 0.84, 'up', false, 'open', -0.05);
    p.bird(0.78, 0.6, 'down', true, 'laugh', 0.1);
  },
  (pen, p) => { // A bill in the cup
    hang(pen, p.leaf, 0.3, 0.92);
    pen.at(0.3, 0.92, 1.1, (q) => flowerCup(q, p.tones[1], 1, p.tea));
    steam(pen, 0.36, 0.8);
    p.bird(-0.42, 0.68, 'up', false, 'shut', 0.42);
    p.bird(0.98, 0.42, 'down', true, 'smile');
    const other = (['mouse', 'frog', 'cat'] as const)[Math.floor(p.rand() * 3)];
    hang(pen, p.leaf, -0.78, 1.04, 0.13);
    pen.box(near(p.look, 26, 0.44), -0.95, 1.03, 0.34, 0.04, 0.012);
    pen.at(-0.78, 1.17, 0.5, (q) => drawBeast(q, coatOf(p.look, other, p.air), { hands: [[-0.26, -0.4], [0.24, -0.56]], held: [null, cupProp(p.tones[2])], mood: 'laugh' }, { top: p.tones[0], cloth: 2, hat: 'straw', hatColor: near(p.look, 45, 0.76) }), 0, false, 0.03);
  },
];
// scheme-mode: semantic
export const hummingbirdTeaParty: PatternGenerator = {
  name: 'hummingbird-tea-party',
  displayName: 'Hummingbird Tea Party',
  description: 'The hummingbirds have invited to tea and nobody can sit still: cups hang in the air, sugar is thrown and caught, a bumblebee is far too heavy for the chair, one bird sleeps and must be held, and a snail has come for the next party.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const size = getParam(options, paramDefs, 'birdSize');
    const rich = getParam(options, paramDefs, 'teaTable');
    const crowd = getParam(options, paramDefs, 'guests');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 66);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, SCENELETS.length);
    const plumes = deckOf(rand, 9);
    const [shiftX, shiftY] = rolls(forkRand(rand), 2);
    const night = look.night;

    const air = look.single ? lerpColor(look.ink, look.pale, night ? 0.12 : 0.92) : lerpColor(toned(look, near(look, 95, 0.7), night ? 0.15 : 0.9), night ? look.ink : look.pale, 0.3);
    const leaf = distinct(air, [near(look, 125, night ? 0.52 : 0.46), look.ink], 60);
    const faint = lerpColor(air, leaf, night ? 0.2 : 0.17);
    const tea = near(look, 28, 0.5);
    // Nine plumages out of the palette
    const plumage = (k: number): Plumage => {
      const hues = look.brights;
      const at = (n: number) => hues[wrap(k + n, hues.length)];
      const lift = [0, 0.3, -0.3][Math.floor(k / 3) % 3];
      const back = distinct(air, [lift > 0 ? light(look, at(0), lift) : deep(look, at(0), -lift), at(0), at(1), look.ink], 70);
      const throat = distinct(back, [at(2), at(3), light(look, back, 0.6), deep(look, back, 0.6)], 70);
      const wing = distinct(air, [distinct(back, [at(1), at(4), deep(look, back, 0.4), light(look, back, 0.4)], 55), look.ink], 60);
      return { back, throat, belly: distinct(back, [light(look, at(5), 0.7), look.pale, deep(look, back, 0.5)], 60), wing, tip: distinct(wing, [at(3), look.pale, look.ink], 80), tail: k % 3, crest: k % 4 === 1, bend: (k % 3) - 0.6 };
    };
    const birds = Array.from({ length: 9 }, (_, k) => plumage(k));
    ctx.fillStyle = air;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);

    const [cell, row] = [2.85, 1.5];
    // Large leaves far behind
    for (let j = Math.floor(-hy / 0.8) - 2; j * 0.8 < hy + 1; j++) for (let i = Math.floor(-hx / 0.9) - 2; i * 0.9 < hx + 1; i++) {
      const own = rolls(place(i, j, 1), 3);
      leafAt(pen, faint, (i + own[0]) * 0.9, (j + own[1]) * 0.8, own[2] * TAU, 0.85, 0);
    }
    for (let j = Math.floor(-hy / row) - 2; (j + shiftY) * row < hy + 0.4; j++) {
      const y = (j + shiftY) * row;
      const vine = (x: number) => y + Math.sin(x * 1.5 + j * 2) * 0.045 + Math.sin(x * 0.6 + j) * 0.03;
      // Scenes hang below the branch
      for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 2.4; i++) {
        const x = (i + shiftX + wrap(j, 2) * 0.5) * cell;
        if (!see(x, y + 0.7, 1.7)) continue;
        const stream = place(i, j, 2);
        const own = rolls(stream, 5);
        const start = Math.floor(own[0] * look.brights.length);
        const tones = [0, 1, 2].map((k) => distinct(air, [look.brights[(start + k * 2) % look.brights.length], light(look, look.brights[(start + k) % look.brights.length], 0.3), look.ink], 60));
        const mirror = own[1] < 0.5;
        let next = i * 3 + j * 5;
        pen.at(x, vine(x), 1, (p) => {
          const bird: Party['bird'] = (bx, by, wings, left = false, mood = 'smile', turn = 0) => {
            const kind = birds[dealt(plumes, next++)];
            p.at(bx, by, 0.72 * size, (q) => hummingbird(q, kind, wings, mood), left ? -turn : turn, left, 0.026);
          };
          SCENELETS[dealt(deck, i + j * 3)](p, { look, air, leaf, tones, tea, rand: stream, rich, bird });
        }, 0, mirror);
      }
      // The branch
      const wood = distinct(air, [near(look, 26, night ? 0.5 : 0.4), look.ink], 50);
      for (const [tone, w] of [[deep(look, wood, 0.6), 0.085], [wood, 0.06]] as const) pen.stroke(tone, w, (c) => {
        for (let x = -hx - 0.2; x <= hx + 0.2; x += 0.1) c.lineTo(x, vine(x));
      });
      for (let i = Math.floor(-hx / 0.3) - 2; i * 0.3 < hx + 0.6; i++) {
        const own = rolls(place(i, j, 3), 3);
        const x = (i + own[0] * 0.5) * 0.3;
        leafAt(pen, own[1] < 0.3 ? light(look, leaf, 0.25) : leaf, x, vine(x), wrap(i, 2) ? -0.5 - own[2] * 0.9 : 0.4 + own[2] * 0.8, 0.2 + own[1] * 0.07);
      }
      // Great blossoms and small hanging guests between the scenes
      for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 2.4; i++) {
        const x = (i + shiftX + wrap(j, 2) * 0.5 + 0.5) * cell;
        if (!see(x, y + 0.3, 1)) continue;
        const stream = place(i, j, 4);
        const own = rolls(stream, 8);
        const tone = (k: number) => distinct(air, [look.brights[Math.floor(own[k] * look.brights.length)], look.ink], 60);
        const flower = tone(0);
        const blooms = () => {
        if (own[1] < rich) for (const s of [-1, 1]) if (own[s > 0 ? 2 : 3] < rich) pen.at(x + s * 0.42, vine(x + s * 0.42) + 0.02, 0.19, (p) => blossom(p, tone(4), near(look, 45, 0.76), 6), own[5], false, 0.05);
        pen.at(x, vine(x) - 0.02, 0.29, (p) => blossom(p, flower, distinct(flower, [near(look, 45, 0.76), look.pale], 60), 5 + Math.floor(own[2] * 3)), own[3] * 2, false, 0.05);
        };
        if (own[6] > crowd) {
          blooms();
          continue;
        }
        const low = vine(x) + 0.72;
        pen.at(x, vine(x), 1, (p) => {
          hang(p, leaf, 0, 0.72, 0.15);
          p.box(wood, -0.19, 0.71, 0.38, 0.04, 0.012);
        });
        pen.at(x, low + 0.1, 0.52, (p) => {
          const kind = (['butterfly', 'beetle', 'ladybird', 'moth', 'cricket', 'ant'] as const)[Math.floor(own[7] * 6)];
          drawBug(p, bugOf(look, stream, kind, air), { hands: [[-0.2, -0.36], [0.24, -0.56]], held: [null, cupProp(tone(5))], mood: own[5] < 0.5 ? 'laugh' : 'smile' }, { hat: own[4] < 0.4 ? 'straw' : own[4] < 0.6 ? 'bow' : 'none', hatColor: tone(3) });
        }, 0, own[2] < 0.5, 0.03);
        blooms();
      }
    }
    ctx.restore();
  },
};
