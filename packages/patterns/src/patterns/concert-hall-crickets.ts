import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'insectSize', label: 'Insect Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'soundArcs', label: 'Sound Arcs', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'lesson', label: 'Lesson (few to many helpers)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
const BUGS: readonly BugKind[] = ['beetle', 'fly', 'bee', 'ant', 'cricket', 'butterfly', 'ladybird', 'moth'];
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
const shade = (pen: Pen, x: number, y: number, rx: number, ry: number, strength = 0.22) => pen.disc(withAlpha(pen.look.night ? lerpColor(pen.look.ink, '#000000', 0.4) : pen.look.ink, strength), x, y, rx, ry);

interface Chart {
  look: Look;
  paper: string;
  line: string;
  own: readonly number[];
  rand: Rand;
  /** Four colours of this picture that show on the paper */
  tones: readonly string[];
  size: number;
  busy: number;
  arcs: number;
}
interface Singer {
  body: string;
  wing: string;
  mark: string;
  mood: Mood;
  /** How far the wings are lifted, 0 to 1 */
  lift: number;
  grass?: boolean;
  /** Shows the inside */
  cut?: (pen: Pen) => void;
}
// ── A cricket from the side, about 1.3 units long, looks to the right and stands on y = 0 ─────────

const BODY: readonly Dot[] = [[-0.56, -0.26], [-0.42, -0.4], [-0.1, -0.47], [0.2, -0.47], [0.34, -0.36], [0.28, -0.2], [0.02, -0.13], [-0.32, -0.15]];
function drawCricket(pen: Pen, me: Singer) {
  const { look } = pen;
  const { body, wing, mark, mood, lift, grass, cut } = me;
  const far = deep(look, body, 0.32);
  const thin = (color: string, points: readonly Dot[], w = 0.022) => pen.limb(color, points, points.map((_, i) => w * (1 - i * 0.14)));
  thin(far, [[0.2, -0.22], [0.32, -0.16], [0.36, 0], [0.42, 0]]);
  thin(far, [[0, -0.18], [-0.04, -0.09], [0.02, 0], [0.08, 0]]);
  pen.limb(far, [[-0.16, -0.26], [-0.3, -0.52], [-0.4, -0.68]], [0.06, 0.055, 0.022]);
  thin(far, [[-0.4, -0.68], [-0.54, -0.32], [-0.62, 0], [-0.54, 0]]);
  // Tail threads
  for (const y of [-0.34, -0.24]) thin(far, [[-0.52, -0.27], [-0.7, y], [-0.84, y - 0.02]], 0.014);
  const wings = (color: string, by: number) => pen.at(0.16, -0.42, 1, (p) => {
    const leaf: Dot[] = [[0.02, 0.02], [-0.2, -0.13], [-0.5, -0.12], [-0.74, 0.02], [-0.48, 0.1], [-0.16, 0.1]];
    p.blob(color, leaf);
    p.clip((c) => traceSmooth(c, leaf), () => {
      const vein = deep(look, color, 0.42);
      p.curve(vein, 0.018, [[0, 0.01], [-0.36, 0], [-0.74, 0.02]]);
      for (let i = 0; i < 6; i++) p.line(vein, 0.013, [-0.1 - i * 0.1, 0], [-0.17 - i * 0.1, i % 2 ? -0.14 : 0.12]);
    });
  }, by);
  wings(deep(look, wing, 0.2), lift * 0.95);
  const trace = (c: Ctx) => traceSmooth(c, BODY);
  if (cut) {
    pen.form(light(look, body, 0.72), trace, 0.05, deep(look, body, 0.3));
    pen.clip(trace, () => cut(pen));
  } else {
    pen.form(body, trace);
    pen.clip(trace, () => {
      pen.disc(light(look, body, 0.4), -0.1, -0.14, 0.42, 0.09);
      for (let i = 0; i < 5; i++) pen.stroke(mark, 0.026, (c) => {
        c.moveTo(-0.46 + i * 0.1, -0.5);
        c.quadraticCurveTo(-0.52 + i * 0.1, -0.3, -0.44 + i * 0.1, -0.1);
      });
      pen.disc(mark, 0.2, -0.34, 0.04);
      pen.disc(mark, 0.12, -0.26, 0.03);
    });
    wings(wing, lift * 0.62);
  }
  // Head with long feelers
  const skin = toned(look, body, 0.7);
  pen.at(0.44, -0.46, 0.17, (h) => {
    const rod = distinct(look.bg, [deep(look, body, 0.4), look.ink], 60);
    for (const [k, high] of [[0, 1], [1, 0.8]] as const) h.curve(rod, 0.13, grass ? [[0.3 - k * 0.3, -0.8], [0.7 - k * 0.3, -1.4], [1.2 - k * 0.3, -1.7]] : [[0.3 - k * 0.3, -0.8], [0.6, -2 * high], [-0.4 - k, -3 * high], [-2.4 - k, -3.1 * high]]);
    h.blob(skin, grass ? [[0, -1.02], [0.8, -0.76], [1.06, 0], [0.9, 1.1], [0.3, 1.22], [-0.7, 0.8], [-1, 0], [-0.7, -0.8]] : [[0, -1], [0.72, -0.74], [1, 0], [0.74, 0.74], [0, 1], [-0.74, 0.74], [-1, 0], [-0.72, -0.74]]);
    const dark = distinct(skin, [look.ink, look.pale], 90);
    for (const x of [0.06, 0.62]) {
      if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') h.arc(dark, 0.12, x, mood === 'sleep' ? -0.2 : 0, 0.2, mood === 'sleep' ? 0.1 : Math.PI, mood === 'sleep' ? Math.PI - 0.1 : TAU);
      else {
        h.disc(dark, x, -0.1, 0.15, 0.2);
        h.disc(look.pale, x - 0.05, -0.18, 0.06);
      }
    }
    h.disc(withAlpha(near(look, 5, 0.58), 0.55), -0.12, 0.32, 0.19, 0.12);
    if (mood === 'open' || mood === 'laugh') h.disc(dark, 0.46, 0.46, 0.17, 0.2);
    else h.arc(dark, 0.1, 0.38, 0.2, 0.28, 0.3, 2.4);
  }, 0, false, 0.15);
  thin(body, [[0.24, -0.24], [0.4, -0.2], [0.46, 0], [0.53, 0]], 0.026);
  thin(body, [[0.06, -0.2], [0.02, -0.08], [0.1, 0], [0.16, 0]], 0.026);
  // The great hind leg
  pen.limb(body, [[-0.08, -0.24], [-0.24, -0.5], [-0.36, -0.74]], [0.085, 0.075, 0.03]);
  if (pen.pixel > 60) for (let i = 0; i < 4; i++) pen.line(mark, 0.016, [-0.13 - i * 0.05, -0.38 - i * 0.075], [-0.2 - i * 0.045, -0.33 - i * 0.08]);
  thin(body, [[-0.36, -0.74], [-0.46, -0.36], [-0.5, 0], [-0.42, 0]], 0.028);
}
// ── Signs of a teaching picture ─────────

/** Bands of sound around the origin, from the angle `a0` to `a1`, inner to outer */
function soundBands(pen: Pen, chart: Chart, a0: number, a1: number, first = 0.3, gap = 0.125) {
  const count = 2 + Math.round(chart.arcs * 4);
  for (let i = count - 1; i >= 0; i--) {
    const r = first + i * gap;
    pen.stroke(withAlpha(chart.tones[i % 4], 1), gap * (0.74 - i * 0.055), (c) => c.arc(0, 0, r, a0, a1));
  }
}
/** A curved arrow with a bold head */
function arrow(pen: Pen, color: string, a: Dot, bend: Dot, b: Dot, w = 0.03) {
  const angle = Math.atan2(b[1] - bend[1], b[0] - bend[0]);
  pen.stroke(color, w, (c) => {
    c.moveTo(...a);
    c.quadraticCurveTo(...bend, b[0] - Math.cos(angle) * w * 2.4, b[1] - Math.sin(angle) * w * 2.4);
  });
  pen.at(b[0], b[1], w, (p) => p.facet(color, [0.6, 0], [-3.4, -2.2], [-3.4, 2.2]), angle);
}
/** A round picture that shows something larger, with a dashed line to where it is */
function lens(pen: Pen, chart: Chart, x: number, y: number, r: number, from: Dot, draw: (pen: Pen) => void) {
  const far = Math.hypot(from[0] - x, from[1] - y);
  for (let t = r + 0.03; t < far; t += 0.075) pen.line(chart.line, 0.018, between([x, y], from, t / far), between([x, y], from, Math.min(1, (t + 0.04) / far)));
  pen.disc(chart.line, ...from, 0.026);
  pen.at(x, y, r, (p) => {
    p.disc(chart.tones[0], 0, 0, 1.14);
    p.disc(chart.line, 0, 0, 1.03);
    p.disc(light(chart.look, chart.tones[1], 0.72), 0, 0, 0.98);
    p.clip((c) => c.arc(0, 0, 0.98, 0, TAU), () => draw(p));
  }, 0, false, 0.05);
}
const SCHOLARS: readonly Kind[] = ['mouse', 'owl', 'mole', 'hedgehog', 'frog', 'rabbit', 'raccoon', 'duck'];
/** A small scholar on y = 0 */
function scholar(pen: Pen, chart: Chart, x: number, y: number, k: number, size: number, pose: Partial<BeastPose> = {}, mirror = false, gear: Gear = {}) {
  const { look, own, tones, paper } = chart;
  const wear: Gear = { top: tones[k % 4], cloth: k % 3 ? undefined : 1, trim: look.pale, glasses: k % 2 ? tones[(k + 1) % 4] : undefined, hat: (['none', 'top', 'none', 'bow', 'cap'] as const)[k % 5], hatColor: tones[(k + 2) % 4], ...gear };
  const roll = own[k % own.length];
  pen.at(x, y, size, (p) => {
    const shape: BeastPose = { hands: [[-0.24, -0.34], [0.32, -0.62]], turn: 0.7, ...pose };
    if ((k + Math.floor(roll * 3)) % 3 === 0) drawBug(p, bugOf(look, chart.rand, pick(BUGS, roll), paper), shape, { ...wear, cloth: undefined });
    else drawBeast(p, coatOf(look, SCHOLARS[(k * 3 + Math.floor(roll * 8)) % 8], paper), shape, wear);
  }, 0, mirror, 0.024);
}
const pointer = (chart: Chart, long = 0.4, turn = 0.9) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.limb(near(chart.look, 30, 0.44), [[0, 0.1], [0, -long]], [0.014, 0.01], 0.012);
  p.disc(chart.tones[0], 0, -long, 0.026);
}, turn);
const singer = (chart: Chart, k: number, change: Partial<Singer> = {}): Singer => {
  const { look, tones } = chart;
  const body = k % 3 === 2 ? tones[1] : distinct(chart.paper, [toned(look, near(look, k % 2 ? 100 : 28, 0.5), k % 2 ? 0.56 : 0.42), look.ink], 80);
  return { body, wing: distinct(body, [light(look, tones[2], 0.35), tones[3], look.pale], 60), mark: distinct(body, [deep(look, body, 0.55), light(look, body, 0.5)], 45), mood: 'smile', lift: 0, ...change };
};
const hero = (pen: Pen, chart: Chart, me: Singer, x = 0, y = 0, size = 1) => {
  pen.at(x, y, size * chart.size, (p) => {
    shade(p, 0, 0.01, 0.62, 0.035, 0.16);
    drawCricket(p, me);
  });
};
interface Lesson {
  /** Lies under everything, so that sound can run into the next picture */
  sound?: (pen: Pen, chart: Chart) => void;
  draw: (pen: Pen, chart: Chart) => void;
}
const LESSONS: readonly Lesson[] = [
  { // The song comes from the wings
    sound: (pen, chart) => pen.at(-0.2, -0.78, 1, (p) => soundBands(p, chart, Math.PI * 1.02, Math.PI * 1.98)),
    draw: (pen, chart) => {
      hero(pen, chart, singer(chart, 0, { lift: 0.9, mood: 'laugh' }));
      arrow(pen, chart.line, [-0.86, -0.2], [-1.0, -0.6], [-0.62, -0.72]);
      if (chart.busy > 0.3) scholar(pen, chart, 0.84, 0.03, 0, 0.46, { hands: [[-0.3, -0.72], [0.24, -0.36]], held: [pointer(chart, 0.42, -0.8), null], turn: -0.7 });
    },
  },
  { // The professor measures a very small bow
    draw: (pen, chart) => {
      const { look, tones, line } = chart;
      hero(pen, chart, singer(chart, 1, { mood: 'open' }), -0.32);
      const wood = near(look, 28, 0.42);
      pen.at(0.72, -0.98, 1, (p) => {
        p.curve(wood, 0.034, [[-0.3, 0.02], [0, -0.05], [0.3, 0.02]]);
        p.line(line, 0.012, [-0.3, 0.04], [0.3, 0.04]);
        p.box(tones[0], 0.2, 0.0, 0.08, 0.05, 0.01, 0.012);
        for (const s of [-1, 1]) p.line(tones[0], 0.022, [s * 0.36, -0.13], [s * 0.36, 0.17]);
        arrow(p, tones[0], [-0.02, 0.15], [-0.1, 0.15], [-0.33, 0.15], 0.02);
        arrow(p, tones[0], [0.02, 0.15], [0.1, 0.15], [0.33, 0.15], 0.02);
      });
      scholar(pen, chart, 0.72, 0.03, 1, 0.62, { hands: [[-0.36, -0.86], [0.36, -0.86]], turn: 0, mood: 'open' }, false, { hat: 'top', hatColor: look.ink, glasses: tones[0] });
      if (chart.busy > 0.55) scholar(pen, chart, 1.12, 0.03, 2, 0.4, {}, true);
    },
  },
  { // Cut open: who is really playing
    draw: (pen, chart) => {
      const { look, tones, line } = chart;
      hero(pen, chart, singer(chart, 0, { mood: 'shut', cut: (p) => {
        for (const x of [-0.24, 0.06]) p.line(tones[0], 0.02, [x, -0.5], [x, -0.1]);
        p.flat(tones[3], -0.6, -0.17, 1.1, 0.1);
        for (const [x, k] of [[-0.37, 0], [-0.09, 1], [0.18, 2]] as const) p.at(x, -0.16, 0.27, (m) => {
          drawBeast(m, coatOf(look, (['mouse', 'frog', 'mole'] as const)[k], look.pale), { hands: [[-0.14, -0.5], [0.24, -0.44]], held: [(h) => {
            h.ball(near(look, 24, 0.4), 0.08, 0.02, 0.13, 0.08, -0.4);
            h.line(look.ink, 0.024, [-0.06, -0.14], [0.26, 0.05]);
          }, null] }, { top: tones[k] });
        });
      } }), 0, 0, 1.12);
      arrow(pen, tones[0], [0.92, -0.92], [0.5, -1.0], [0.1, -0.62]);
      lens(pen, chart, 0.98, -0.62, 0.23, [0.3, -0.34], (p) => {
        for (const [x, y, r, k] of [[-0.3, 0.1, 0.44, 0], [0.42, -0.2, 0.34, 2], [0.3, 0.55, 0.26, 3]]) p.poly(tones[k], Array.from({ length: 24 }, (_, i): Dot => polar(i % 4 < 2 ? r : r * 0.78, (i / 24) * TAU, x, y)), 0.05);
        for (const [x, y] of [[-0.3, 0.1], [0.42, -0.2], [0.3, 0.55]]) p.disc(line, x, y, 0.09);
      });
    },
  },
  { // The beetle holds the ear
    sound: (pen, chart) => pen.at(-0.24, -0.5, 1, (p) => soundBands(p, chart, -0.52, 0.42, 0.62, 0.13)),
    draw: (pen, chart) => {
      const { look, tones } = chart;
      hero(pen, chart, singer(chart, 2, { lift: 0.7, mood: 'open' }), -0.52);
      const horn = near(look, 44, 0.62);
      pen.at(0.98, 0.03, 0.72, (p) => drawBug(p, bugOf(look, chart.rand, 'beetle', chart.paper), { hands: [[-0.24, -0.62], [0.24, -0.4]], turn: -0.6, mood: 'shut', nod: -0.1 }, { scarf: tones[0] }), 0, false, 0.024);
      pen.form(horn, (c) => {
        c.moveTo(0.9, -0.64);
        c.quadraticCurveTo(0.66, -0.64, 0.44, -0.88);
        c.lineTo(0.42, -0.34);
        c.quadraticCurveTo(0.66, -0.54, 0.9, -0.58);
        c.closePath();
      });
      pen.ball(deep(look, horn, 0.5), 0.43, -0.61, 0.075, 0.275);
      pen.ball(light(look, horn, 0.3), 0.92, -0.61, 0.035, 0.05);
    },
  },
  { // Who hears what: a row in colours
    sound: (pen, chart) => pen.at(-0.72, -0.12, 1, (p) => {
      const { tones } = chart;
      for (let i = 4; i >= 0; i--) p.form(light(chart.look, tones[i % 4], i === 4 ? 0.7 : 0.22 + i * 0.06), (c) => {
        c.moveTo(0, 0);
        c.arc(0, 0, 0.58 + i * 0.34 * (0.62 + chart.arcs * 0.5), -0.62, 0.2);
        c.closePath();
      }, 0);
    }),
    draw: (pen, chart) => {
      hero(pen, chart, singer(chart, 1, { lift: 0.8, mood: 'laugh' }), -0.86, 0, 0.72);
      const reach = 0.34 * (0.62 + chart.arcs * 0.5);
      for (let i = 0; i < 4; i++) {
        if (i > 1 + chart.busy * 2.4) continue;
        scholar(pen, chart, -0.72 + 0.41 + (i + 0.36) * reach, 0.02 + i * 0.01, i, 0.4 + i * 0.03, { hands: i % 2 ? [[-0.3, -0.62], [0.26, -0.34]] : [[-0.26, -0.34], [0.28, -0.9]], turn: -0.7, mood: (['shut', 'laugh', 'smile', 'open'] as const)[i] }, false, { hat: 'none', top: chart.tones[i % 4], cloth: undefined });
      }
    },
  },
  { // The last picture: asleep
    draw: (pen, chart) => {
      const { look, tones, line } = chart;
      pen.box(near(look, 30, 0.4), -0.94, -0.2, 1.8, 0.09, 0.03);
      for (const x of [-0.9, 0.78]) pen.box(near(look, 30, 0.34), x, -0.58, 0.07, 0.6, 0.02);
      pen.ball(look.pale, 0.56, -0.28, 0.26, 0.11);
      hero(pen, chart, singer(chart, 0, { mood: 'sleep' }), 0, -0.12);
      const cloth: Dot[] = [[-0.84, -0.14], [-0.76, -0.6], [-0.42, -0.78], [0, -0.66], [0.22, -0.56], [0.28, -0.2], [0.24, -0.04], [-0.3, -0.02], [-0.8, -0.04]];
      pen.blob(tones[0], cloth);
      pen.clip((c) => traceSmooth(c, cloth), () => ornament(pen, 6, look.pale, tones[1], [-0.9, -0.8, 0.3, 0], 0.17));
      pen.at(0.45, -0.69, 0.16, (h) => {
        h.form(tones[2], (c) => {
          c.moveTo(-0.95, 0.35);
          c.quadraticCurveTo(-0.7, -1, 0.3, -1.4);
          c.quadraticCurveTo(1.6, -1.6, 2.1, -0.5);
          c.quadraticCurveTo(1.2, -0.9, 0.9, 0.3);
          c.closePath();
        }, 0.13);
        h.ball(look.pale, 2.1, -0.4, 0.3, undefined, 0, 0.13);
      }, 0.05);
      for (const [x, y, r] of [[0.86, -0.82, 0.04], [0.98, -0.98, 0.06], [1.14, -1.14, 0.08]]) pen.arc(line, 0.02, x, y, r, 0, TAU);
    },
  },
  { // The grasshopper does it with the leg
    sound: (pen, chart) => pen.at(-0.42, -0.6, 1, (p) => soundBands(p, chart, Math.PI * 0.86, Math.PI * 1.5, 0.28, 0.12)),
    draw: (pen, chart) => {
      hero(pen, chart, singer(chart, 1, { grass: true, mood: 'shut' }), 0, 0, 1.08);
      arrow(pen, chart.tones[0], [-0.02, -0.98], [-0.2, -0.98], [-0.3, -0.72]);
      arrow(pen, chart.tones[0], [-0.72, -0.12], [-0.68, -0.3], [-0.5, -0.5]);
      if (chart.busy > 0.4) scholar(pen, chart, 0.86, 0.03, 3, 0.5, { hands: [[-0.22, -0.46], [0.02, -0.4]], turn: -0.6, held: [null, (h) => {
        h.box(chart.look.pale, -0.14, -0.13, 0.26, 0.19, 0.02);
        for (const y of [-0.08, -0.03]) h.curve(chart.tones[0], 0.014, [[-0.1, y], [-0.04, y - 0.02], [0.02, y + 0.01], [0.08, y]]);
      }] });
    },
  },
  { // The ear is in the knee
    draw: (pen, chart) => {
      const { look, tones } = chart;
      hero(pen, chart, singer(chart, 2, { mood: 'open' }), -0.2);
      lens(pen, chart, 0.66, -0.78, 0.33, [0.2, -0.09], (p) => {
        const skin = toned(look, singer(chart, 2).body, 0.7);
        p.limb(skin, [[-1.1, -0.6], [0, 0], [-0.1, 1.2]], [0.3, 0.4, 0.26]);
        p.blob(light(look, skin, 0.3), [[-0.12, -0.28], [0.14, -0.3], [0.24, -0.02], [0.06, 0.18], [0.04, 0.36], [-0.12, 0.34], [-0.16, 0]], 0.06);
        p.curve(deep(look, skin, 0.55), 0.06, [[-0.04, -0.16], [0.1, -0.16], [0.12, 0], [-0.02, 0.1]]);
        for (const r of [0.42, 0.6, 0.78]) p.arc(tones[0], 0.08, 0.2, 0, r, -0.6, 0.6);
      });
      if (chart.busy > 0.4) scholar(pen, chart, 0.86, 0.03, 4, 0.48, { hands: [[-0.36, -0.36], [0.24, -0.34]], turn: -0.8, held: [(h) => h.at(0, 0, 1, (q) => {
        q.disc(withAlpha(near(look, 200, 0.75), 0.5), -0.1, -0.1, 0.09);
        q.arc(tones[0], 0.03, -0.1, -0.1, 0.09, 0, TAU);
        q.line(tones[0], 0.03, [0, 0], [-0.04, -0.04]);
      }), null] });
    },
  },
  { // The teeth on the wing
    sound: (pen, chart) => pen.at(0.52, -0.62, 1, (p) => soundBands(p, chart, -1.5, 0.35, 0.48, 0.12)),
    draw: (pen, chart) => {
      const { look, tones, line } = chart;
      hero(pen, chart, singer(chart, 0, { lift: 0.8 }), -0.42);
      lens(pen, chart, 0.54, -0.62, 0.42, [-0.6, -0.82], (p) => {
        const file = light(look, tones[2], 0.2);
        p.poly(file, [[-1.2, 1.2], [-1.2, 0.34], ...Array.from({ length: 15 }, (_, i): Dot => [-1.1 + i * 0.16, i % 2 ? 0.02 : 0.32]), [1.2, 0.3], [1.2, 1.2]], 0.05);
        p.limb(tones[0], [[-0.9, -0.5], [0.9, -0.12]], [0.09, 0.09], 0.04);
        p.at(0.12, 0.06, 0.62, (q) => drawBug(q, bugOf(look, chart.rand, 'ant', look.pale), { hands: [[-0.4, -0.66], [0.4, -0.66]], mood: 'open' }));
        p.line(line, 0.04, [-0.3, -0.35], [0.5, -0.33]);
      });
    },
  },
  { // Two sing against each other
    sound: (pen, chart) => {
      for (const s of [-1, 1]) pen.at(s * 0.86, -0.7, 1, (p) => {
        for (let i = 0; i < 3 + Math.round(chart.arcs * 3); i++) p.arc(chart.tones[s < 0 ? 0 : 1], 0.045, 0, 0, 0.26 + i * 0.125, Math.PI * 1.02, Math.PI * 1.98);
      });
    },
    draw: (pen, chart) => {
      for (const s of [-1, 1]) pen.at(s * 0.52, 0, 1, (p) => hero(p, chart, singer(chart, s < 0 ? 0 : 2, { lift: 0.85, mood: s < 0 ? 'laugh' : 'shut' }), 0, 0, 0.74), 0, s > 0);
      if (chart.busy > 0.3) scholar(pen, chart, 0, 0.05, 5, 0.44, { turn: 0, hands: [[-0.17, -0.8], [0.17, -0.8]], mood: 'puff' });
    },
  },
  { // Under the glass nobody hears anything
    draw: (pen, chart) => {
      const { look, tones } = chart;
      pen.box(near(look, 30, 0.4), -0.94, -0.04, 1.5, 0.1, 0.03);
      hero(pen, chart, singer(chart, 1, { lift: 0.8, mood: 'open' }), -0.14, -0.05, 0.84);
      for (const r of [0.1, 0.17, 0.24]) pen.arc(tones[0], 0.028, -0.32, -0.7, r, Math.PI * 1.1, Math.PI * 1.9);
      const bell = (c: Ctx) => {
        c.moveTo(-0.86, -0.05);
        c.lineTo(-0.86, -0.5);
        c.bezierCurveTo(-0.84, -1.34, 0.46, -1.34, 0.48, -0.5);
        c.lineTo(0.48, -0.05);
        c.closePath();
      };
      pen.form(withAlpha(near(look, 200, 0.75), 0.24), bell, 0);
      pen.stroke(deep(look, near(look, 200, 0.6), 0.3), 0.032, bell);
      pen.stroke(withAlpha(look.pale, 0.9), 0.04, (c) => c.arc(-0.19, -0.48, 0.56, Math.PI * 1.08, Math.PI * 1.32));
      pen.ball(tones[1], -0.19, -1.17, 0.07);
      if (chart.busy > 0.2) scholar(pen, chart, 0.86, 0.04, 6, 0.54, { hands: [[-0.2, -0.86], [0.2, -0.86]], turn: -0.6, mood: 'open' });
    },
  },
  { // The wave goes through the snail
    sound: (pen, chart) => {
      const { tones } = chart;
      const long = 0.7 + chart.arcs * 0.7;
      for (const [k, dy] of [[0, 0], [1, 0.09], [2, 0.18]]) pen.stroke(tones[k], 0.05, (c) => {
        for (let i = 0; i <= 60; i++) c.lineTo(-0.1 + (i / 60) * long, -0.66 + dy + Math.sin(i * 0.52) * 0.17 * (1 - i / 90));
      });
    },
    draw: (pen, chart) => {
      const { look, tones } = chart;
      hero(pen, chart, singer(chart, 2, { lift: 0.75, mood: 'laugh' }), -0.5);
      pen.at(0.82, 0.02, 0.62, (p) => drawSnail(p, light(look, tones[3], 0.5), tones[0], light(look, tones[0], 0.6), 0, 'laugh'), 0, true);
      arrow(pen, chart.line, [0.24, -1.08], [0.5, -1.2], [0.78, -1.02]);
    },
  },
];
// scheme-mode: semantic
export const concertHallCrickets: PatternGenerator = {
  name: 'concert-hall-crickets',
  displayName: 'Concert Hall Crickets',
  description: 'A wall chart explains how a cricket sings: sound spreads in coloured arcs from the wings, a professor measures a very small bow, a beetle holds the ear, listeners are marked in colours, and in the last picture the cricket is asleep.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const size = getParam(options, paramDefs, 'insectSize');
    const arcs = getParam(options, paramDefs, 'soundArcs');
    const lesson = getParam(options, paramDefs, 'lesson');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.285, 58);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.018);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, LESSONS.length);
    const [shiftX, shiftY] = rolls(forkRand(rand), 2);

    // Paper with a fine grid, and a warm field behind each second picture
    const paper = look.night ? lerpColor(look.bg, look.pale, 0.1) : lerpColor(look.pale, near(look, 42, 0.8), look.single ? 0.04 : 0.14);
    const line = distinct(paper, [look.ink, look.pale], 120);
    ctx.fillStyle = paper;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);
    const faint = lerpColor(paper, line, 0.1);
    for (let i = Math.floor(-hx / 0.2); i * 0.2 < hx; i++) pen.line(faint, 0.009, [i * 0.2, -hy], [i * 0.2, hy]);
    for (let j = Math.floor(-hy / 0.2); j * 0.2 < hy; j++) pen.line(faint, 0.009, [-hx, j * 0.2], [hx, j * 0.2]);

    const [cell, row] = [2.6, 1.52];
    const pictures: { x: number; y: number; chart: Chart; what: Lesson; mirror: boolean; field: string }[] = [];
    for (let j = Math.floor((-hy - 1) / row) - 1; (j + shiftY * 0.5) * row < hy + 1.6; j++) for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 2.6; i++) {
      const x = (i + shiftX + wrap(j, 2) * 0.5) * cell;
      const y = (j + shiftY * 0.5) * row + 0.5;
      if (!see(x, y - 0.5, 1.45)) continue;
      const stream = place(i, j);
      const own = rolls(stream, 8);
      const start = Math.floor(own[0] * look.brights.length);
      const step = look.brights.length % 2 ? 2 : 1;
      const tones: string[] = [];
      for (let k = 0; k < 4; k++) tones.push(distinct(paper, [look.brights[(start + k * step) % look.brights.length], deep(look, look.brights[(start + k * step) % look.brights.length], 0.3), line], 85));
      if (look.single) for (let k = 1; k < 4; k++) tones[k] = lerpColor(tones[k], paper, k * 0.16);
      pictures.push({ x, y, what: LESSONS[dealt(deck, i + j * 5)], mirror: own[1] < 0.4, field: tones[Math.floor(own[2] * 4)], chart: { look, paper, line, own, rand: stream, tones, size, busy: lesson * (0.55 + own[3] * 0.45), arcs } });
    }
    for (const { x, y, field } of pictures) {
      pen.form(lerpColor(paper, field, look.night ? 0.16 : 0.15), (c) => c.ellipse(x, y - 0.44, 1.12, 0.66, 0, 0, TAU), 0);
      pen.limb(lerpColor(paper, line, 0.3), [[x - 1.14, y + 0.03], [x + 1.14, y + 0.03]], [0.016, 0.016], 0);
    }
    for (const { x, y, chart, what, mirror } of pictures) if (what.sound) pen.at(x, y, 1, (p) => what.sound?.(p, chart), 0, mirror);
    for (const { x, y, chart, what, mirror } of pictures) {
      pen.at(x, y, 1, (p) => what.draw(p, chart), 0, mirror);
      if (chart.own[5] < lesson) scholar(pen, { ...chart, rand: place(Math.round(x * 50), Math.round(y * 50)) }, x + cell / 2, y + 0.04, 7 + Math.floor(chart.own[6] * 5), 0.5, chart.own[7] < 0.5 ? { held: [null, pointer(chart, 0.34, 0.5)] } : { hands: [[-0.24, -0.34], [0.12, -0.42]], held: [null, (h) => {
        for (const s of [-1, 1]) h.poly(s < 0 ? look.pale : light(look, chart.tones[1], 0.75), [[-0.06, -0.06], [-0.06 + s * 0.13, -0.1], [-0.06 + s * 0.13, 0.06], [-0.06, 0.1]], 0.014);
      }] }, chart.own[6] < 0.5);
      // The key: a few marks in the colours of the picture
      const side = mirror ? 1 : -1;
      for (let k = 0; k < 4; k++) {
        if (k % 2) pen.ball(chart.tones[k], x + side * (0.98 - k * 0.12), y + 0.16, 0.035, undefined, 0, 0.012);
        else pen.box(chart.tones[k], x + side * (0.98 - k * 0.12) - 0.033, y + 0.127, 0.066, 0.066, 0.01, 0.012);
      }
    }
    ctx.restore();
  },
};
