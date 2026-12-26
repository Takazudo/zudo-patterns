import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'penguins', label: 'Penguins', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'moves', label: 'Moves (waiting to jumping)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Poses for people ─────────

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Penguins ─────────

interface Penguin {
  coat: string;
  belly: string;
  bill: string;
  scarf: string;
  hat: 'none' | 'bobble' | 'cap' | 'night' | 'cook' | 'bow';
  hatColor: string;
}

interface Stand {
  /** Where the flippers point: 0 hangs down, 1 is straight out, 2 is up. The left one first. */
  arms?: readonly [number, number];
  mood?: Mood;
  /** Looks to one side */
  face?: -1 | 0 | 1;
  /** Without feet, for one who sits in something */
  sunk?: boolean;
}

/** A round penguin, one unit tall, that stands on y = 0 */
function penguin(pen: Pen, { coat, belly, bill, scarf, hat, hatColor }: Penguin, { arms = [0.3, 0.3], mood = 'smile', face = 0, sunk = false }: Stand = {}) {
  const { look } = pen;
  if (!sunk) for (const side of [-1, 1]) pen.blob(bill, [[side * 0.05, -0.06], [side * 0.13, -0.08], [side * 0.25, -0.01], [side * 0.2, 0.035], [side * 0.05, 0.03]]);
  pen.blob(coat, [[0, -0.99], [0.2, -0.92], [0.27, -0.72], [0.29, -0.5], [0.34, -0.26], [0.26, -0.05], [0, 0], [-0.26, -0.05], [-0.34, -0.26], [-0.29, -0.5], [-0.27, -0.72], [-0.2, -0.92]]);
  const x = face * 0.06;
  pen.disc(belly, x * 0.8, -0.26, 0.23, 0.25);
  for (const side of [-1, 1]) pen.disc(belly, x + side * 0.085, -0.73, 0.105, 0.14);
  const dark = distinct(belly, [look.ink, look.pale]);
  for (const side of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.022, x * 1.4 + side * 0.09, -0.75, 0.034, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(dark, x * 1.4 + side * 0.09, -0.76, mood === 'open' ? 0.032 : 0.024, mood === 'open' ? 0.042 : 0.032);
  }
  if (mood === 'open') pen.ball(bill, x * 1.8, -0.655, 0.05, 0.055, 0, 0.014);
  else pen.poly(bill, [[x * 1.6 - 0.06, -0.69], [x * 1.6 + 0.06, -0.69], [x * 2.6, -0.61]], 0.014);
  // Scarf
  pen.limb(scarf, [[-0.24, -0.54], [0, -0.49], [0.24, -0.54]], [0.05, 0.055, 0.05]);
  pen.limb(scarf, [[0.13, -0.5], [0.17, -0.38], [0.15, -0.27]], [0.045, 0.045, 0.05]);
  if (pen.pixel > 60) for (const k of [-0.33, -0.29]) pen.line(light(look, scarf, 0.6), 0.016, [0.115, k], [0.2, k]);
  arms.forEach((lift, i) => {
    const side = i ? 1 : -1;
    const angle = Math.PI / 2 - lift * (Math.PI / 2);
    const [sx, sy] = [side * 0.27, -0.49];
    const tip: Dot = [sx + side * Math.cos(angle) * 0.28, sy + Math.sin(angle) * 0.28];
    pen.limb(coat, [[sx, sy], [mix(sx, tip[0], 0.55) + side * 0.03, mix(sy, tip[1], 0.55)], tip], [0.05, 0.062, 0.025]);
  });
  if (hat === 'bobble') {
    pen.form(hatColor, (c) => {
      c.moveTo(-0.21, -0.87);
      c.bezierCurveTo(-0.2, -1.14, 0.2, -1.14, 0.21, -0.87);
      c.closePath();
    });
    pen.limb(light(look, hatColor, 0.5), [[-0.21, -0.88], [0.21, -0.88]], [0.032, 0.032]);
    pen.ball(light(look, hatColor, 0.5), 0, -1.1, 0.055);
  } else if (hat === 'cap') {
    pen.form(hatColor, (c) => {
      c.moveTo(-0.21, -0.87);
      c.bezierCurveTo(-0.18, -1.1, 0.18, -1.1, 0.21, -0.87);
      c.closePath();
    });
    pen.limb(hatColor, [[0, -0.88], [(face || 1) * 0.32, -0.86]], [0.03, 0.02]);
  } else if (hat === 'night') {
    pen.blob(hatColor, [[-0.21, -0.86], [-0.14, -1.05], [0.1, -1.16], [0.38, -1], [0.42, -0.8], [0.3, -0.92], [0.21, -0.86], [0, -0.9]]);
    pen.ball(light(look, hatColor, 0.6), 0.42, -0.77, 0.05);
  } else if (hat === 'cook') {
    for (const [a, b] of [[-0.12, -1.07], [0.12, -1.07], [0, -1.12]]) pen.ball(look.pale, a, b, 0.11);
    pen.box(look.pale, -0.15, -1.03, 0.3, 0.14, 0.02);
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(hatColor, [[0, -0.98], [side * 0.15, -1.07], [side * 0.15, -0.9]]);
}

// ── The other side of a penguin ─────────

/** From behind a penguin is a black piece. One unit tall, stands on y = 0. */
function penguinBack(pen: Pen, { coat, bill, scarf, hat, hatColor }: Penguin, lifts: readonly [number, number], sheen: string) {
  const { look } = pen;
  for (const side of [-1, 1]) pen.blob(bill, [[side * 0.05, -0.05], [side * 0.13, -0.07], [side * 0.2, -0.02], [side * 0.16, 0.02], [side * 0.05, 0.02]]);
  pen.blob(coat, [[0, -0.99], [0.2, -0.92], [0.27, -0.72], [0.29, -0.5], [0.34, -0.26], [0.26, -0.05], [0, 0], [-0.26, -0.05], [-0.34, -0.26], [-0.29, -0.5], [-0.27, -0.72], [-0.2, -0.92]]);
  pen.poly(coat, [[-0.1, -0.08], [0.1, -0.08], [0.06, 0.05], [-0.06, 0.05]]);
  pen.disc(sheen, -0.1, -0.34, 0.05, 0.14, 0.12);
  pen.disc(sheen, -0.09, -0.82, 0.045, 0.06, 0.4);
  pen.limb(scarf, [[-0.25, -0.55], [0, -0.5], [0.25, -0.55]], [0.05, 0.055, 0.05]);
  pen.limb(scarf, [[-0.1, -0.5], [-0.15, -0.38], [-0.12, -0.26]], [0.045, 0.045, 0.05]);
  lifts.forEach((lift, i) => {
    const side = i ? 1 : -1;
    const angle = Math.PI / 2 - lift * (Math.PI / 2);
    const [sx, sy] = [side * 0.27, -0.49];
    const tip: Dot = [sx + side * Math.cos(angle) * 0.28, sy + Math.sin(angle) * 0.28];
    pen.limb(coat, [[sx, sy], [mix(sx, tip[0], 0.55) + side * 0.03, mix(sy, tip[1], 0.55)], tip], [0.05, 0.062, 0.025]);
  });
  if (hat === 'bobble' || hat === 'cap') {
    pen.form(hatColor, (c) => {
      c.moveTo(-0.21, -0.87);
      c.bezierCurveTo(-0.2, -1.14, 0.2, -1.14, 0.21, -0.87);
      c.closePath();
    });
    if (hat === 'bobble') {
      pen.limb(light(look, hatColor, 0.5), [[-0.21, -0.88], [0.21, -0.88]], [0.032, 0.032]);
      pen.ball(light(look, hatColor, 0.5), 0, -1.1, 0.055);
    }
  }
}

/** Height of a jump, for squares of the usual size */
const HOP = 1.24;

function crown(pen: Pen, gold: string, jewel: string, y: number, w: number) {
  pen.poly(gold, [[-w, y], [-w * 1.15, y - w], [-w * 0.55, y - w * 0.55], [0, y - w * 1.2], [w * 0.55, y - w * 0.55], [w * 1.15, y - w], [w, y]]);
  for (const s of [-1, 0, 1]) pen.disc(jewel, s * w * 0.55, y - w * 0.22, w * 0.13);
}

function fish(pen: Pen, color: string, eye: string) {
  pen.blob(color, [[0.5, 0], [0.2, -0.22], [-0.2, -0.14], [-0.36, 0], [-0.2, 0.14], [0.2, 0.22]]);
  pen.poly(color, [[-0.3, 0], [-0.6, -0.22], [-0.52, 0], [-0.6, 0.22]]);
  pen.disc(eye, 0.3, -0.05, 0.045);
  pen.arc(eye, 0.03, 0.02, 0, 0.14, -0.9, 0.9);
}

function seal(pen: Pen, fur: string, ink: string, foam: string) {
  pen.stroke(foam, 0.04, (c) => c.ellipse(0, 0, 0.4, 0.13, 0, 0, TAU));
  const head = (c: Ctx) => {
    c.moveTo(-0.27, 0.03);
    c.bezierCurveTo(-0.3, -0.58, 0.3, -0.58, 0.27, 0.03);
    c.quadraticCurveTo(0, 0.12, -0.27, 0.03);
  };
  pen.form(fur, head);
  for (const s of [-1, 1]) {
    pen.disc(ink, s * 0.11, -0.24, 0.035, 0.045);
    pen.disc(light(pen.look, fur, 0.5), s * 0.06, -0.12, 0.075, 0.055);
    for (const k of [0, 1]) pen.line(ink, 0.012, [s * 0.1, -0.11 + k * 0.025], [s * 0.26, -0.13 + k * 0.07]);
  }
  pen.disc(ink, 0, -0.16, 0.045, 0.03);
}

// scheme-mode: semantic — bg tints the ice, the deepest foregrounds are the water, the others scarves and hats
export const draughtsBoardPenguins: PatternGenerator = {
  name: 'draughts-board-penguins',
  displayName: 'Draughts Board Penguins',
  description:
    'The penguins play draughts and are the pieces themselves: one refuses to be taken, a black one has turned around and is white, a king wears two hats, and the ice under one square is already thin.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const crowd = getParam(options, paramDefs, 'penguins');
    const moves = getParam(options, paramDefs, 'moves');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 64);
    const [slideX, slideY, lean, firstColor, firstTeam, side] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY, paints } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.6);
    const ice = single ? by(0.9) : lerpColor(near(look, 200, 0.86), white, night ? 0.25 : 0.55);
    const water = single ? by(night ? 0.26 : 0.34) : lerpColor(near(look, 215, night ? 0.3 : 0.36), near(look, 180, 0.34), 0.25);
    const rim = lerpColor(ice, water, 0.42);
    const foam = lerpColor(water, white, 0.45);
    const coat = lerpColor(ink, water, 0.08);
    const sheen = lerpColor(coat, white, 0.2);
    const bill = single ? by(0.6) : near(look, 36, 0.62);
    const gold = single ? by(0.76) : near(look, 46, 0.7);
    // One colour for each team
    const teams = [cycle(paints, 0, firstTeam), distinct(cycle(paints, 0, firstTeam), [cycle(paints, 1, firstTeam), cycle(paints, 2, firstTeam), ...paints, pale], 110)];

    const cell = 0.66 * squareSize;
    const angle = (0.3 + lean * 0.22) * (side < 0.5 ? 1 : -1);
    const flat = 0.66;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const [ox, oy] = [(slideX - 0.5) * cell, (slideY - 0.5) * cell];
    const at = (i: number, j: number): Dot => [ox + (i * cos - j * sin) * cell, oy + (i * sin + j * cos) * cell * flat];
    const reach = Math.ceil(Math.hypot(halfX, halfY / flat) / cell) + 3;
    const size = 0.66 * squareSize ** 0.8;

    // Water below, plates of ice above
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    interface Place {
      i: number;
      j: number;
      x: number;
      y: number;
    }
    const places: Place[] = [];
    for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
      const [x, y] = at(i, j);
      if (Math.abs(x) < halfX + 2 && Math.abs(y) < halfY + 1.6) places.push({ i, j, x, y });
    }
    const isIce = ({ i, j }: Place) => wrap(i + j, 2) === 0;
    const thinAt = ({ i, j }: Place) => wrap(i * 3 + j, 14) === 6;
    /** A plate with soft corners; `grow` in cells */
    const plate = ({ i, j }: Place, grow: number, lift: number) => (c: Ctx) => {
      const h = 0.5 + grow;
      const corners = ([[-h, -h], [h, -h], [h, h], [-h, h]] as const).map(([a, b]) => at(i + a, j + b));
      const r = 0.16;
      corners.forEach((corner, k) => {
        const [before, after] = [corners[(k + 3) % 4], corners[(k + 1) % 4]];
        const [from, to] = [between(corner, before, r), between(corner, after, r)];
        c[k ? 'lineTo' : 'moveTo'](from[0], from[1] - lift);
        c.quadraticCurveTo(corner[0], corner[1] - lift, to[0], to[1] - lift);
      });
      c.closePath();
    };
    const near2 = places.filter(({ x, y }) => Math.abs(x) < halfX + 0.7 && Math.abs(y) < halfY + 0.6);
    for (const spot of near2) {
      if (isIce(spot)) continue;
      // Light lines on the water
      const own = rolls(cellAt(spot.i, spot.j, 3), 6);
      const { x, y } = spot;
      for (const k of [0, 1]) pen.curve(foam, 0.012, [[x - 0.14 + own[k] * 0.1, y - 0.06 + k * 0.12], [x - 0.05 + own[k] * 0.1, y - 0.075 + k * 0.12], [x + 0.06 + own[k] * 0.1, y - 0.055 + k * 0.12]]);
    }
    const plates = near2.filter(isIce).sort((a, b) => a.y - b.y);
    for (const spot of plates) {
      pen.form(rim, plate(spot, 0.03, -0.075), 0.02, lerpColor(water, ink, 0.4));
      pen.form(rim, plate(spot, 0.03, -0.04), 0);
    }
    for (const spot of plates) {
      const thin = thinAt(spot);
      pen.form(white, plate(spot, 0.03, 0), 0.01, lerpColor(rim, water, 0.5));
      pen.form(thin ? lerpColor(ice, water, 0.34) : ice, plate(spot, -0.075, 0), 0);
      if (thin) {
        const { x, y } = spot;
        for (const [k, a] of [0.2, 1.5, 2.7, 3.9, 5.2].entries()) {
          const [p1, p2]: Dot[] = [polar(0.12, a), polar(0.25, a + (k % 2 ? 0.24 : -0.24))];
          pen.line(water, 0.018, [x, y], [x + p1[0], y + p1[1] * flat], [x + p2[0], y + p2[1] * flat]);
        }
      } else if (cellAt(spot.i, spot.j, 4)() < 0.5) pen.line(white, 0.03, [spot.x - 0.13, spot.y - 0.08], [spot.x - 0.02, spot.y - 0.12]);
    }

    // ── Who stands where. Jumps go over one piece and need the places at both ends. ──
    type Act = { y: number; draw: () => void };
    const acts: Act[] = [];
    const dress = (own: readonly number[], team: number): Penguin => ({
      coat,
      belly: white,
      bill,
      scarf: teams[team],
      hat: pick(['none', 'none', 'bobble', 'cap', 'none'] as const, own[2]),
      hatColor: distinct(water, [teams[team], cycle(paints, 1, own[3]), ...paints, pale], 70),
    });
    const shadow = (x: number, y: number, w = 0.2) => pen.disc(lerpColor(ice, water, 0.45), x, y + 0.015, w * squareSize, w * 0.42 * squareSize);
    const jumpFrom = (i: number, j: number) => wrap(j, 4) === 0 && wrap(i - (wrap(Math.floor(j / 4), 2) ? 2 : 0), 4) === 0;
    const dir = side < 0.5 ? -1 : 1;
    const jumps = (i: number, j: number) => jumpFrom(i, j) && cellAt(i, j, 5)() < moves * 0.86;

    // Where the jumpers are in the air, so that nobody stands behind them
    const flights = new Map<string, Dot>();
    const flightOf = (i: number, j: number): Dot => {
      const flying = 0.4 + rolls(cellAt(i, j, 7), 2)[1] * 0.22;
      const [from, to] = [at(i, j), at(i + 2, j + dir * 2)];
      const [x, y] = between(from, to, flying);
      return [x, y - 4 * flying * (1 - flying) * HOP * squareSize];
    };
    for (const { i, j } of places) if (wrap(i + j, 2) === 0 && jumps(i, j)) flights.set(`${i},${j}`, flightOf(i, j));
    const inTheAir = [...flights.values()];
    for (const { i, j, x, y } of places) {
      if (wrap(i + j, 2) === 1) {
        // Life between the plates
        const own = rolls(cellAt(i, j, 6), 4);
        if (Math.abs(x) > halfX + 0.5 || Math.abs(y) > halfY + 0.5) continue;
        if (own[0] < 0.1) acts.push({ y: y - 0.1, draw: () => pen.at(x, y + 0.05, 0.62 * squareSize, (p) => seal(p, single ? by(0.6) : lerpColor(near(look, 30, 0.5), by(0.6), 0.5), ink, foam), 0, false, 0.02) });
        else if (own[0] < 0.3) pen.at(x, y, 0.3 * squareSize, (p) => fish(p, lerpColor(cycle(paints, i, own[1]), water, 0.25), ink), (own[2] - 0.5) * 0.8, own[3] < 0.5, 0.03);
        continue;
      }
      if (jumps(i, j)) {
        const own = rolls(cellAt(i, j, 7), 5);
        const team = own[0] < 0.5 ? 0 : 1;
        const [to, mid] = [at(i + 2, j + dir * 2), at(i + 1, j + dir)];
        const flying = 0.4 + own[1] * 0.22;
        const high = HOP * squareSize;
        const path = (t: number): Dot => [mix(x, to[0], t), mix(y, to[1], t) - 4 * t * (1 - t) * high];
        if (Math.abs(mid[0]) > halfX + 1.2 || Math.abs(mid[1]) > halfY + 1.2) continue;
        acts.push({ y: Math.max(y, to[1], mid[1]) + 0.03, draw: () => {
          shadow(...between([x, y], to, flying), 0.15);
          pen.stroke(teams[team], 0.03, (c) => c.ellipse(to[0], to[1], 0.17 * squareSize, 0.075 * squareSize, 0, 0, TAU));
          // The way in clear steps
          const tone = distinct(ice, [teams[team], water], 90);
          for (let k = 1; k < 10; k++) {
            const t = k / 10;
            if (Math.abs(t - flying) > 0.14) pen.limb(tone, [path(t - 0.024), path(t + 0.024)], [0.034, 0.034], 0.014);
          }
          const [px, py] = path(flying);
          const bird2 = dress(own, team);
          const turn = (flying - 0.45) * 1.6 * Math.sign(to[0] - x);
          pen.at(px, py + size * 0.5, size, (p) => (team ? penguinBack(p, bird2, [1.5, 1.5], sheen) : penguin(p, bird2, { arms: [1.5, 1.5], mood: 'laugh', face: to[0] > x ? 1 : -1 })), turn, false, 0.018);
        } });
        continue;
      }
      const landing = jumps(i - 2, j - dir * 2);
      const victim = jumps(i - 1, j - dir);
      if (landing) continue;
      const own = rolls(cellAt(i, j, 8), 8);

      const spot = { i, j, x, y };
      const thin = thinAt(spot);
      if (!victim && !thin && own[0] > crowd) continue;
      if (!victim && inTheAir.some(([a, b]) => Math.abs(a - x) < 0.5 * squareSize && Math.abs(b - (y - size * 0.5)) < 0.56 * squareSize)) continue;
      if (Math.abs(x) > halfX + 0.5 || y < -halfY - 0.3 || y > halfY + 0.9) continue;
      const team = victim ? (rolls(cellAt(i - 1, j - dir, 7), 1)[0] < 0.5 ? 1 : 0) : own[1] < 0.5 ? 0 : 1;
      const story = wrap(i * 2 + j * 3 + Math.floor(firstColor * 9), 9);
      acts.push({ y, draw: () => pen.at(x, y + 0.03, size, (p) => {
        const who = dress(own, team);
        p.disc(lerpColor(ice, water, 0.45), 0.04, 0, 0.34, 0.12);
        if (thin) {
          // This one has noticed
          penguin(p, who, { arms: [1.2, 1.2], mood: 'open' });
          for (const s of [-1, 1]) p.limb(foam, [[s * 0.36, -0.95], [s * 0.43, -0.84]], [0.012, 0.03], 0);
        } else if (victim) {
          // It refuses, or it takes it with calm
          if (own[4] < 0.55) {
            if (team) penguinBack(p, who, [0.4, 0.4], sheen);
            else penguin(p, who, { arms: [0.4, 0.4], mood: 'open' });
          } else {
            penguin(p, { ...who, hat: 'none' }, { arms: [0, 0], mood: 'puff' });
            for (const s of [-1, 1]) {
              p.limb(coat, [[s * 0.27, -0.46], [s * 0.2, -0.32], [-s * 0.14, -0.3]], [0.05, 0.06, 0.03]);
              p.line(ink, 0.026, [s * 0.14, -0.84], [s * 0.05, -0.8]);
            }
          }
        } else if (story === 0) {
          // A king with two crowns
          if (team) penguinBack(p, { ...who, hat: 'none' }, [0.3, 0.3], sheen);
          else penguin(p, { ...who, hat: 'none' }, { arms: [0.8, 0.8], mood: 'shut' });
          crown(p, gold, teams[1 - team], -0.92, 0.19);
          crown(p, gold, teams[team], -1.12, 0.16);
        } else if (story === 1) {
          // Black a moment ago
          penguin(p, who, { arms: [0.9, 0.2], mood: 'laugh', face: 1 });
          for (const s of [-1, 1]) {
            p.stroke(teams[team], 0.045, (c) => c.ellipse(0, -0.1, 0.5, 0.17, 0, s > 0 ? -0.5 : Math.PI - 0.5, s > 0 ? 0.9 : Math.PI + 0.9));
            const [a, b] = [Math.cos(0.9) * 0.5 * s, -0.1 + Math.sin(0.9) * 0.17 * s];
            p.poly(teams[team], [[a - s * 0.12, b + s * 0.02], [a + s * 0.06, b - s * 0.07], [a + s * 0.05, b + s * 0.1]], 0.01);
          }
        } else if (story === 2) {
          penguin(p, who, { arms: [0.3, 1], mood: 'smile', face: 1 });
          p.at(0.62, -0.52, 0.42, (f) => fish(f, cycle(paints, i, own[5]), ink), -1.2, false, 0.03);
        } else if (story === 3) penguin(p, { ...who, hat: 'night' }, { arms: [0.1, 0.1], mood: 'sleep' });
        else if (team) penguinBack(p, who, own[6] < 0.3 ? [1.4, 0.3] : [0.3, 0.3], sheen);
        else penguin(p, who, { arms: own[6] < 0.3 ? [0.3, 1.6] : [0.3, 0.3], mood: pick(['smile', 'shut', 'open', 'laugh'] as const, own[7]), face: own[5] < 0.3 ? -1 : own[5] > 0.7 ? 1 : 0 });
      }, 0, false, 0.018) });
    }
    for (const { draw } of acts.sort((a, b) => a.y - b.y)) draw();
    ctx.restore();
  },
};
