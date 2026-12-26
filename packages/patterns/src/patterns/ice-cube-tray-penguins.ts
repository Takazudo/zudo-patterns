import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cubeSize', label: 'Cube Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'iceClarity', label: 'Ice Clarity', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'neighbours', label: 'Neighbours', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

/** A shuffled copy. Give it a stream of its own. */
function shuffled<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// ── Penguins ─────────

interface Bird {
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
function penguin(pen: Pen, { coat, belly, bill, scarf, hat, hatColor }: Bird, { arms = [0.3, 0.3], mood = 'smile', face = 0, sunk = false }: Stand = {}) {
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

// ── In the cubes ─────────

interface Flat {
  pen: Pen;
  look: Look;
  /** Warm and cool paints that stand out in the ice */
  paints: readonly string[];
  /** A tenant. Always takes the same numbers. */
  tenant: (x: number, y: number, size: number, stand?: Stand, hat?: Bird['hat'], turn?: number) => void;
  c: { orange: string; gold: string; red: string; green: string; wood: string; ice: string; deep: string; pink: string };
}

const fish = (pen: Pen, color: string, x: number, y: number, r: number, turn = 0) => pen.at(x, y, r, (p) => {
  p.blob(color, [[-0.9, 0], [-0.3, -0.42], [0.4, -0.3], [0.62, 0], [0.4, 0.3], [-0.3, 0.42]], 0.09);
  p.poly(color, [[0.5, 0], [1, -0.4], [0.92, 0], [1, 0.4]], 0.09);
  p.disc(p.look.ink, -0.5, -0.08, 0.09);
}, turn);

function slice(pen: Pen, look: Look, color: string, r: number) {
  pen.ball(color, 0, 0, r, r, 0, 0.02);
  pen.disc(light(look, color, 0.75), 0, 0, r * 0.88);
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8;
    pen.facet(light(look, color, 0.15), polar(r * 0.12, a + 0.39), polar(r * 0.78, a + 0.09), polar(r * 0.82, a + 0.39), polar(r * 0.78, a + 0.7));
  }
}

/** Flats with a tenant. The floor is y = 0.3, the walls are at 0.4 on both sides. */
const HOMES: readonly ((flat: Flat) => void)[] = [
  // A bath
  ({ pen, look, tenant, c }) => {
    tenant(0, 0.2, 0.66, { arms: [1.5, 1.2], mood: 'laugh', sunk: true }, 'none');
    pen.box(c.red, -0.35, 0, 0.7, 0.28, [0.04, 0.04, 0.14, 0.14]);
    pen.box(look.pale, -0.39, -0.04, 0.78, 0.07, 0.035);
    for (const [x, y, r] of [[-0.24, -0.06, 0.07], [-0.12, -0.1, 0.06], [0.2, -0.07, 0.08], [0.3, -0.13, 0.045], [0.08, -0.05, 0.05]]) pen.ball(look.pale, x, y, r, r, 0, 0.007);
    pen.ball(c.gold, 0.31, 0.02, 0.055, 0.04);
    pen.ball(c.gold, 0.28, -0.035, 0.034);
  },
  // Warm feet, and the floor gives way
  ({ pen, look, tenant, c }) => {
    pen.disc(withAlpha(c.orange, 0.35), 0.2, 0.1, 0.27);
    pen.blob(lerpColor(c.deep, look.ink, 0.12), [[-0.12, 0.3], [0.1, 0.21], [0.36, 0.25], [0.38, 0.36], [0.1, 0.4], [-0.1, 0.38]], 0.008);
    tenant(-0.16, 0.27, 0.62, { arms: [0.9, 1.1], mood: 'open', face: 1 }, 'bobble');
    pen.line(look.ink, 0.024, [0.24, 0.3], [0.24, -0.06]);
    pen.poly(c.orange, [[0.13, 0.04], [0.19, -0.14], [0.3, -0.14], [0.36, 0.04]]);
    for (const [x, y] of [[0.1, -0.24], [0.3, -0.26]]) pen.blob(c.deep, [[x, y - 0.05], [x + 0.025, y + 0.015], [x, y + 0.03], [x - 0.025, y + 0.015]], 0.006);
  },
  // An orange slice has moved in
  ({ pen, look, c }) => {
    pen.box(c.green, -0.32, -0.06, 0.62, 0.36, 0.08);
    pen.at(-0.01, -0.06, 1, (p) => {
      slice(p, look, c.orange, 0.25);
      for (const side of [-1, 1]) {
        p.disc(look.ink, side * 0.075, -0.03, 0.022, 0.03);
        p.limb(c.orange, [[side * 0.22, 0.08], [side * 0.33, 0.13]], [0.018, 0.02]);
        p.limb(c.orange, [[side * 0.09, 0.23], [side * 0.12, 0.34]], [0.018, 0.022]);
      }
      p.arc(look.ink, 0.02, 0, 0.02, 0.09, 0.15 * Math.PI, 0.85 * Math.PI);
    });
    for (const side of [-1, 1]) pen.box(deep(look, c.green, 0.15), side * 0.33 - 0.065, 0.04, 0.13, 0.27, 0.05);
    pen.box(c.wood, 0.2, 0.26, 0.19, 0.13, 0.02);
    pen.arc(c.wood, 0.02, 0.295, 0.26, 0.04, Math.PI, TAU);
  },
  // In bed
  ({ pen, look, tenant, c }) => {
    pen.box(c.wood, -0.4, -0.14, 0.07, 0.46, 0.03);
    pen.box(look.pale, -0.33, 0.02, 0.24, 0.14, 0.05);
    tenant(0.24, 0.13, 0.62, { mood: 'sleep', sunk: true }, 'night', -1.45);
    pen.blob(c.red, [[-0.06, 0], [0.12, -0.12], [0.34, -0.06], [0.4, 0.12], [0.38, 0.26], [-0.04, 0.26]]);
    for (const x of [0.06, 0.18, 0.3]) pen.line(light(look, c.red, 0.6), 0.02, [x, -0.05], [x + 0.02, 0.22]);
    pen.box(c.wood, -0.38, 0.2, 0.78, 0.08, 0.02);
    for (const [x, y, r] of [[-0.1, -0.2, 0.02], [-0.03, -0.27, 0.03], [0.07, -0.34, 0.042]]) pen.ball(look.pale, x, y, r, r, 0, 0.008);
  },
  // Supper
  ({ pen, look, tenant, c }) => {
    tenant(-0.14, 0.26, 0.66, { arms: [0.4, 1.3], mood: 'smile', face: 1 }, 'cook');
    pen.box(lerpColor(look.ink, look.pale, 0.35), 0.06, 0.1, 0.32, 0.24, 0.02);
    pen.box(c.red, 0.09, -0.04, 0.26, 0.15, [0.01, 0.01, 0.05, 0.05]);
    fish(pen, c.gold, 0.22, -0.09, 0.09, -1.2);
    for (const x of [0.15, 0.3]) pen.curve(look.pale, 0.016, [[x, -0.16], [x + 0.03, -0.22], [x - 0.02, -0.28], [x + 0.02, -0.34]]);
  },
  // A picture for the wall
  ({ pen, look, tenant, c }) => {
    pen.box(c.wood, -0.08, -0.36, 0.42, 0.3, 0.01);
    pen.flat(look.pale, -0.045, -0.325, 0.35, 0.23);
    fish(pen, c.orange, 0.13, -0.21, 0.13);
    tenant(-0.2, 0.28, 0.62, { arms: [0.2, 1.7], mood: 'smile', face: 1 }, 'cap');
    pen.poly(c.wood, [[0.1, 0.3], [0.3, 0.3], [0.27, 0.12], [0.13, 0.12]]);
  },
  // A hole in the floor, a rod and patience
  ({ pen, look, tenant, c }) => {
    pen.ball(c.deep, 0.2, 0.27, 0.16, 0.08);
    tenant(-0.18, 0.27, 0.64, { arms: [0.3, 1.1], mood: 'smile', face: 1 }, 'bobble');
    pen.curve(c.wood, 0.022, [[0, -0.02], [0.14, -0.22], [0.27, -0.26]]);
    pen.line(look.ink, 0.009, [0.27, -0.26], [0.22, 0.22]);
    fish(pen, c.red, 0.23, 0.2, 0.09, 1.3);
    pen.box(c.gold, -0.42, 0.18, 0.13, 0.15, 0.02);
  },
  // A party for two
  ({ pen, tenant, c }) => {
    for (const [x, y, color] of [[-0.3, -0.28, c.red], [0.06, -0.34, c.gold], [0.32, -0.24, c.pink]] as const) {
      pen.line(pen.look.ink, 0.008, [x, y], [x * 0.7, 0]);
      pen.ball(color, x, y, 0.075, 0.09);
    }
    tenant(-0.18, 0.28, 0.54, { arms: [1.7, 1.2], mood: 'laugh', face: 1 }, 'bow');
    tenant(0.2, 0.3, 0.58, { arms: [1.2, 1.7], mood: 'laugh', face: -1 }, 'none');
  },
  // A good book
  ({ pen, look, tenant, c }) => {
    pen.disc(withAlpha(c.gold, 0.35), 0.2, -0.16, 0.22);
    pen.box(c.pink, -0.34, -0.2, 0.46, 0.5, 0.12);
    tenant(-0.11, 0.25, 0.6, { arms: [0.7, 0.7], mood: 'smile' }, 'none');
    pen.box(c.pink, -0.38, 0.06, 0.12, 0.26, 0.05);
    pen.box(c.pink, 0.05, 0.06, 0.12, 0.26, 0.05);
    pen.poly(c.red, [[-0.26, 0.02], [-0.11, 0.05], [0.04, 0.02], [0.04, 0.17], [-0.11, 0.2], [-0.26, 0.17]]);
    pen.line(look.pale, 0.012, [-0.11, 0.06], [-0.11, 0.19]);
    pen.line(look.ink, 0.02, [0.3, 0.32], [0.3, -0.2]);
    pen.poly(c.gold, [[0.2, -0.12], [0.25, -0.28], [0.35, -0.28], [0.4, -0.12]]);
  },
  // Ice skates in the hall
  ({ pen, look, tenant, c }) => {
    for (const r of [0.3, 0.22]) pen.stroke(withAlpha(look.pale, 0.8), 0.014, (k) => k.ellipse(0, 0.27, r, r * 0.3, 0, 0, TAU));
    tenant(0.02, 0.22, 0.68, { arms: [1.4, 0.8], mood: 'laugh' }, 'bobble', 0.22);
    pen.line(look.ink, 0.018, [-0.1, 0.27], [0.12, 0.29]);
    pen.box(c.red, -0.4, 0.2, 0.1, 0.12, 0.02);
  },
  // The plants like it cold
  ({ pen, look, tenant, c }) => {
    tenant(-0.17, 0.28, 0.62, { arms: [0.2, 1.1], mood: 'smile', face: 1 }, 'none');
    pen.box(c.gold, 0, -0.06, 0.13, 0.12, 0.02);
    pen.line(c.gold, 0.02, [0.12, 0], [0.2, -0.06]);
    for (const [x, y] of [[0.21, 0], [0.24, 0.05]]) pen.disc(c.deep, x, y, 0.014, 0.02);
    pen.limb(c.green, [[0.27, 0.2], [0.27, -0.06]], [0.055, 0.05]);
    pen.limb(c.green, [[0.27, 0.1], [0.38, 0.08], [0.38, -0.02]], [0.03, 0.03, 0.03]);
    pen.ball(c.red, 0.27, -0.12, 0.035);
    pen.poly(c.orange, [[0.18, 0.18], [0.37, 0.18], [0.33, 0.34], [0.21, 0.34]]);
    void look;
  },
  // Somebody knits, and it gets long
  ({ pen, tenant, c }) => {
    tenant(-0.1, 0.2, 0.64, { arms: [0.8, 0.8], mood: 'smile' }, 'none');
    pen.limb(c.red, [[0.02, 0.02], [0.2, 0.1], [0.1, 0.24], [-0.14, 0.27], [-0.3, 0.32], [0.05, 0.35], [0.34, 0.31]], [0.055, 0.055, 0.055, 0.055, 0.055, 0.055, 0.055]);
    for (const turn of [-0.5, 0.5]) pen.line(c.wood, 0.018, [turn * 0.36 - 0.08, 0.1], [-turn * 0.3 - 0.02, -0.06]);
    pen.ball(c.gold, 0.32, 0.18, 0.075);
    pen.arc(pen.look.ink, 0.008, 0.32, 0.18, 0.04, 0.4, 2.6);
  },
];

/** What got frozen in */
const FROZEN: readonly ((flat: Flat) => void)[] = [
  // A penguin with a surprised face
  ({ tenant }) => tenant(0.02, 0.36, 0.78, { arms: [1.7, 1.1], mood: 'open' }, 'none', 0.16),
  ({ pen, look, c }) => {
    for (const [x, y] of [[-0.13, 0.12], [0.15, 0.04]]) {
      pen.curve(c.green, 0.026, [[x, y - 0.1], [x * 0.7 + 0.02, -0.2], [0.05, -0.33]]);
      pen.ball(c.red, x, y, 0.13, 0.125);
      pen.disc(light(look, c.red, 0.7), x - 0.05, y - 0.05, 0.026, 0.036, 0.6);
    }
    pen.blob(c.green, [[0.05, -0.33], [0.18, -0.38], [0.32, -0.28], [0.18, -0.24]]);
  },
  ({ pen, look, c }) => pen.at(0, 0, 1, (p) => slice(p, look, c.gold, 0.29), 0.3),
  ({ pen, look, c }) => {
    for (const [x, y, turn] of [[-0.1, 0.04, -0.7], [0.12, -0.05, 0.5]]) pen.at(x, y, 1, (p) => {
      p.blob(c.green, [[0, -0.26], [0.12, -0.12], [0.12, 0.08], [0, 0.22], [-0.12, 0.08], [-0.12, -0.12]]);
      p.line(light(look, c.green, 0.5), 0.014, [0, -0.2], [0, 0.18]);
      for (const k of [-0.08, 0.02]) for (const side of [-1, 1]) p.line(light(look, c.green, 0.5), 0.01, [0, k + 0.06], [side * 0.08, k]);
    }, turn);
  },
  ({ pen, c }) => {
    fish(pen, c.orange, 0, -0.08, 0.27, 0.2);
    fish(pen, c.red, 0.1, 0.18, 0.13, -0.15);
  },
];

// scheme-mode: semantic
export const iceCubeTrayPenguins: PatternGenerator = {
  name: 'ice-cube-tray-penguins',
  displayName: 'Ice Cube Tray Penguins',
  description: 'Every cube in the ice tray is a flat for a penguin: one takes a bath, one is frozen in with a surprised face, one warms his feet and regrets it, neighbours saw a door, an orange slice has moved in, and a warm finger comes from above.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cubeSize = getParam(options, paramDefs, 'cubeSize');
    const clarity = getParam(options, paramDefs, 'iceClarity');
    const neighbours = getParam(options, paramDefs, 'neighbours');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33 * cubeSize, 58 * cubeSize);
    const place = forkPlaces(rand);
    const [leanRoll, slideX, slideY, trayTone, first] = rolls(place(0), 5);
    const homes = shuffled(HOMES, place(1));
    const frozen = shuffled(FROZEN, place(2));

    const cold = single ? look.brights[0] : nearestHue(look.brights, 205);
    const c: Flat['c'] = {
      orange: near(look, 28, 0.62), gold: near(look, 46, 0.76), red: near(look, 4, 0.46), green: near(look, 135, 0.46), wood: near(look, 26, 0.42), pink: near(look, 335, 0.66),
      ice: toned(look, cold, night ? 0.62 : 0.84),
      deep: toned(look, cold, night ? 0.34 : 0.5),
    };
    const trays = [toned(look, cold, night ? 0.44 : 0.62), near(look, 300, night ? 0.44 : 0.66), near(look, 175, night ? 0.44 : 0.62)];
    const cloth = single ? lerpColor(ink, pale, night ? 0.1 : 0.94) : lerpColor(near(look, 40, night ? 0.14 : 0.9), lerpColor(ink, pale, night ? 0.1 : 0.95), 0.4);
    const coat = single ? lerpColor(ink, pale, 0.06) : lerpColor(ink, toned(look, cold, 0.2), 0.5);
    const paints = [c.red, c.gold, c.orange, c.green, c.pink];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const angle = (leanRoll < 0.5 ? -1 : 1) * (0.07 + leanRoll * 0.1);
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const visible = pictureTest({ width, height }, { unit, angle });
    const extent = Math.hypot(width, height) / 2 / unit + 1;
    pen.flat(cloth, -extent, -extent, extent * 2, extent * 2);
    // Checked cloth in the gaps
    const check = lerpColor(cloth, near(look, 6, night ? 0.4 : 0.6), 0.3);
    for (let i = Math.floor(-extent / 0.4) * 2; i * 0.2 < extent; i += 2) {
      pen.flat(withAlpha(check, 0.5), i * 0.2, -extent, 0.2, extent * 2);
      pen.flat(withAlpha(check, 0.5), -extent, i * 0.2, extent * 2, 0.2);
    }

    const [cols, rows, gap] = [4, 3, 0.3];
    const [trayW, trayH] = [cols + gap, rows + gap];
    const [offX, offY] = [(slideX - 0.5) * 3 - trayW / 2, (slideY - 0.5) * 2 - trayH / 2];
    const over: (() => void)[] = [];
    const [t0, t1] = [Math.floor((-extent - offY) / trayH) - 1, Math.ceil((extent - offY) / trayH)];
    for (let ty = t0; ty <= t1; ty++) {
      const stagger = wrap(ty, 2) * 1.6;
      for (let tx = Math.floor((-extent - offX - stagger) / trayW) - 1; tx * trayW + offX + stagger < extent; tx++) {
        const [x0, y0] = [tx * trayW + offX + stagger, ty * trayH + offY];
        if (!visible(x0 + cols / 2, y0 + rows / 2, 2.7)) continue;
        const tray = trays[wrap(tx + ty * 2 + Math.floor(trayTone * 3), 3)];
        const rim = lerpColor(tray, pale, 0.28);
        pen.flat(withAlpha(ink, 0.3), x0 - 0.05, y0 + 0.02, cols + 0.2, rows + 0.18, 0.3);
        pen.box(deep(look, tray, 0.25), x0 - 0.08, y0 - 0.04, cols + 0.16, rows + 0.18, 0.28);
        pen.box(tray, x0 - 0.08, y0 - 0.08, cols + 0.16, rows + 0.14, 0.26);
        for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
          const [x, y] = [x0 + i + 0.5, y0 + j + 0.5];
          if (!visible(x, y, 0.85)) continue;
          const [col, row] = [tx * cols + i, ty * rows + j];
          const own = place(3, col, row);
          const [kindRoll, , mirrorRoll, crackRoll, finger, doorRoll, bubble] = rolls(own, 7);
          const serial = col + row * 5 + Math.floor(first * 60);
          const isFrozen = wrap(serial, 4) === 3 || kindRoll > neighbours + 0.12;
          pen.at(x, y, 1, (cell) => {
            // Walls that go down, and the floor
            const mouth = (k: Ctx) => k.roundRect(-0.43, -0.43, 0.86, 0.86, 0.17);
            cell.form(c.ice, mouth, 0.02, rim);
            cell.clip(mouth, () => {
              const wall = lerpColor(c.deep, c.ice, night ? 0.35 : 0.45);
              cell.flat(wall, -0.5, -0.5, 1, 1);
              cell.box(lerpColor(c.ice, pale, 0.15), -0.37, 0.08, 0.74, 0.5, 0.1, 0.008);
              cell.facet(lerpColor(wall, ink, 0.16), [-0.5, -0.5], [-0.37, -0.36], [-0.37, 0.12], [-0.5, 0.5]);
              cell.facet(lerpColor(wall, pale, 0.2), [0.5, -0.5], [0.37, -0.36], [0.37, 0.12], [0.5, 0.5]);
              cell.facet(lerpColor(wall, ink, 0.24), [-0.5, -0.5], [0.5, -0.5], [0.37, -0.37], [-0.37, -0.37]);
            });
            let number = 0;
            const flat: Flat = {
              pen: cell, look, paints, c,
              tenant: (px, py, size, stand, hat = 'none', turn = 0) => {
                const who = place(4, col, row, number++);
                const [scarf, hatRoll] = rolls(who, 2);
                const bird: Bird = { coat, belly: lerpColor(pale, c.ice, 0.12), bill: c.orange, scarf: pick(paints, scarf), hat, hatColor: pick(paints, hatRoll) };
                cell.disc(withAlpha(ink, 0.18), px, py + 0.01, size * 0.34, size * 0.07);
                cell.at(px, py, size, (p) => penguin(p, bird, stand), turn, false, 0.02);
              },
            };
            const mirror = mirrorRoll < 0.5;
            const content = isFrozen ? frozen[wrap(col * 2 + row * 3 + Math.floor(first * 5), frozen.length)] : homes[wrap(serial - Math.floor(serial / 4), homes.length)];
            cell.at(0, 0, 1, (p) => content({ ...flat, pen: p }), 0, mirror);
            // The ice over it: thick where something is frozen in, thin in the flats
            cell.clip(mouth, () => {
              const cloud = (isFrozen ? 0.24 : 0.2) + (1 - clarity) * 0.42;
              if (isFrozen || clarity < 0.6) cell.box(withAlpha(lerpColor(c.ice, pale, 0.4), cloud * (isFrozen ? 1 : 0.8)), -0.4, -0.39, 0.8, 0.78, 0.14, 0);
              else cell.flat(withAlpha(lerpColor(c.ice, pale, 0.4), cloud * 0.5), -0.5, -0.5, 1, 0.3);
              cell.facet(withAlpha(pale, isFrozen ? 0.4 : 0.26), [-0.5, -0.12], [-0.12, -0.5], [0.06, -0.5], [-0.5, 0.08]);
              cell.facet(withAlpha(pale, isFrozen ? 0.32 : 0.2), [-0.5, 0.16], [0.14, -0.5], [0.2, -0.5], [-0.5, 0.23]);
              if (isFrozen || crackRoll > 0.55) {
                const [cx, cy] = [0.4, mix(-0.3, 0.3, crackRoll)];
                cell.line(withAlpha(pale, 0.95), 0.013, [cx + 0.05, cy], [cx - 0.12, cy + 0.05], [cx - 0.17, cy - 0.06], [cx - 0.32, cy - 0.02]);
                cell.line(withAlpha(pale, 0.95), 0.01, [cx - 0.12, cy + 0.05], [cx - 0.18, cy + 0.17]);
              }
              if (isFrozen) for (const [bx, by, r] of [[-0.28, 0.24, 0.024], [-0.22, 0.14, 0.015], [0.26, -0.22, 0.02], [0.3, 0.26, 0.026], [-0.31, -0.14 + bubble * 0.1, 0.016]]) cell.stroke(withAlpha(pale, 0.95), 0.01, (k) => k.arc(bx, by, r, 0, TAU));
            });
            // Thick rounded wall with a light edge
            cell.stroke(rim, 0.05, (k) => k.roundRect(-0.445, -0.445, 0.89, 0.89, 0.18));
            cell.stroke(withAlpha(pale, 0.8), 0.016, (k) => {
              k.moveTo(-0.46, 0.2);
              k.lineTo(-0.46, -0.28);
              k.quadraticCurveTo(-0.46, -0.46, -0.28, -0.46);
              k.lineTo(0.1, -0.46);
            });
          });
          // A door through the wall
          if (i < cols - 1 && doorRoll < 0.18) over.push(() => pen.at(x + 0.5, y + 0.12, 1, (p) => {
            p.box(lerpColor(c.deep, ink, 0.3), -0.15, -0.27, 0.3, 0.46, [0.15, 0.15, 0.02, 0.02], 0.02);
            const [scarf] = rolls(place(6, col, row), 1);
            p.at(-0.04, 0.2, 0.37, (q) => penguin(q, { coat, belly: pale, bill: c.orange, scarf: pick(paints, scarf), hat: 'cap', hatColor: c.gold }, { arms: [0.4, 1.3], mood: 'laugh', face: 1 }), 0, false, 0.024);
            p.at(0.13, -0.05, 0.85, (saw) => {
              saw.poly(lerpColor(ink, pale, 0.75), [[-0.08, -0.045], [0.2, -0.02], [0.2, 0.02], [-0.08, 0.05]], 0.008);
              saw.box(c.wood, -0.16, -0.055, 0.1, 0.11, 0.03);
            }, -0.7);
          }));
          // Drops on the wall
          if (crackRoll < 0.5) over.push(() => pen.at(x + 0.5, y - 0.3 + bubble * 0.5, 1, (p) => {
            p.blob(withAlpha(pale, 0.9), [[0, -0.05], [0.03, 0.01], [0, 0.04], [-0.03, 0.01]], 0);
            p.disc(withAlpha(pale, 0.7), 0.01, 0.12, 0.016);
          }));
          // The warm finger from above
          if (wrap(col + row * 7 + Math.floor(first * 23), 23) === 0) over.push(() => pen.at(x + 0.12, y - 0.16, 1, (p) => {
            const skin = pick(look.skins, finger);
            p.disc(withAlpha(c.orange, 0.3), 0, 0.02, 0.36);
            p.disc(withAlpha(c.gold, 0.35), 0, 0.02, 0.22);
            const blue = near(look, 212, 0.4);
            p.limb(blue, [[0.3, -1.3], [0.46, -2.1]], [0.29, 0.34]);
            p.blob(skin, [[0.02, -0.72], [0.1, -1.1], [0.3, -1.22], [0.52, -1.14], [0.62, -0.86], [0.52, -0.62], [0.2, -0.58]]);
            for (const [kx, ky] of [[0.5, -0.66], [0.36, -0.6], [0.22, -0.57]]) p.limb(skin, [[kx + 0.03, ky - 0.16], [kx, ky]], [0.085, 0.085]);
            p.limb(skin, [[0, -0.12], [0.03, -0.5], [0.12, -0.86]], [0.13, 0.145, 0.15]);
            p.poly(lerpColor(pale, blue, 0.12), [[0.02, -1.08], [0.58, -1.16], [0.62, -1.36], [0.02, -1.28]]);
            p.box(lerpColor(skin, pale, 0.45), -0.09, -0.25, 0.16, 0.2, 0.075, 0.008);
            for (const k of [0, 0.035]) p.arc(deep(look, skin, 0.35), 0.01, 0.04, -0.5 - k, 0.08, 0.4, 2.6);
            for (const [dx, dy] of [[-0.27, 0.1], [0.24, 0.16], [-0.15, 0.26]]) p.blob(c.deep, [[dx, dy - 0.06], [dx + 0.028, dy + 0.012], [dx, dy + 0.036], [dx - 0.028, dy + 0.012]], 0.006);
          }));
        }
      }
    }
    for (const draw of over) draw();
    ctx.restore();
  },
};
