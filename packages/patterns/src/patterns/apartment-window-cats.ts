import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windowSize', label: 'Window Size', min: 0.85, max: 1.08, step: 0.01, defaultValue: 1 },
  { type: 'slider', key: 'frameKinds', label: 'Frame Kinds', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

// ── People, one unit tall, feet at y = 0 ─────────

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'blow';

// ── Heads of animals, with a radius of one. `face` turns them from -1 to 1. ─────────

interface Fur {
  base: string;
  /** Stripes, ears, muzzle marks */
  mark: string;
  belly: string;
}

/** Two eyes, open or shut */
function beastEyes(pen: Pen, color: string, x: number, y: number, gap: number, mood: Mood, r = 0.1) {
  for (const side of [-1, 1]) {
    const ex = x + side * gap;
    if (mood === 'closed' || mood === 'blow') pen.arc(color, r * 0.9, ex, y - r * 0.5, r * 1.5, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'laugh') pen.arc(color, r * 0.9, ex, y + r * 0.6, r * 1.5, 1.1 * Math.PI, 1.9 * Math.PI);
    else {
      pen.disc(color, ex, y, r, r * 1.3);
      if (pen.pixel > 26) pen.disc(pen.look.pale, ex + r * 0.32, y - r * 0.5, r * 0.34);
      if (mood === 'sour') pen.line(color, r * 0.7, [ex - side * r * 1.4, y - r * 1.4], [ex + side * r * 1.4, y - r * 2.4]);
    }
  }
}

/** A mouth below (x, y), as the mood wants it */
function beastMouth(pen: Pen, color: string, x: number, y: number, size: number, mood: Mood) {
  const { look } = pen;
  const tongue = near(look, 356, 0.6);
  if (mood === 'open') {
    pen.disc(look.ink, x, y + size * 0.7, size * 0.72, size * 0.86);
    pen.clip((c) => c.ellipse(x, y + size * 0.7, size * 0.72, size * 0.86, 0, 0, TAU), () => pen.disc(tongue, x, y + size * 1.4, size * 0.56, size * 0.42));
  } else if (mood === 'laugh') {
    const trace = (c: Ctx) => {
      c.moveTo(x - size, y);
      c.quadraticCurveTo(x, y + size * 0.3, x + size, y);
      c.quadraticCurveTo(x + size * 0.4, y + size * 1.5, x, y + size * 1.4);
      c.quadraticCurveTo(x - size * 0.4, y + size * 1.5, x - size, y);
    };
    pen.form(look.ink, trace, 0);
    pen.clip(trace, () => pen.disc(tongue, x, y + size * 1.3, size * 0.6, size * 0.4));
  } else if (mood === 'sour') pen.arc(color, 0.075, x, y + size, size * 0.6, 1.15 * Math.PI, 1.85 * Math.PI);
  else if (mood === 'blow') pen.disc(color, x, y + size * 0.5, size * 0.24);
  else for (const side of [-1, 1]) pen.arc(color, 0.075, x + side * size * 0.42, y, size * 0.42, 0.08 * Math.PI, 0.92 * Math.PI);
}

function catHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood) {
  const s = face * 0.32;
  const line = inkOn(pen.look, base);
  for (const side of [-1, 1]) {
    pen.poly(base, [[side * 0.98, -0.16], [side * 0.86, -1.24], [side * 0.2, -0.82]]);
    pen.facet(near(pen.look, 356, 0.66), [side * 0.82, -0.6], [side * 0.78, -1.0], [side * 0.46, -0.8]);
  }
  const round: readonly Dot[] = [[0, -0.86], [0.76, -0.66], [1.08, 0.06], [0.8, 0.72], [0, 0.9], [-0.8, 0.72], [-1.08, 0.06], [-0.76, -0.66]];
  pen.blob(base, round);
  pen.clip((c) => traceSmooth(c, round), () => {
    for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [s + x, -1], [s + x * 0.8, -0.5]);
    pen.disc(belly, s, 0.66, 0.5, 0.44);
  });
  beastEyes(pen, line, s, 0, 0.42, mood, 0.12);
  pen.blob(near(pen.look, 356, 0.56), [[s - 0.11, 0.28], [s + 0.11, 0.28], [s, 0.4]], 0);
  beastMouth(pen, inkOn(pen.look, belly), s, 0.42, 0.22, mood);
  if (pen.pixel > 18) for (const side of [-1, 1]) for (const y of [0.34, 0.5]) pen.line(line, 0.035, [side * 0.62 + s * 0.6, y], [side * 1.26 + s * 0.3, y + (y - 0.44) * 0.8]);
}

/** Dogs: 0 hanging ears, 1 standing ears, 2 a poodle */
function dogHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood, kind = 0) {
  const s = face * 0.34;
  const line = inkOn(pen.look, belly);
  if (kind === 1) for (const side of [-1, 1]) pen.poly(mark, [[side * 0.92, -0.2], [side * 0.86, -1.3], [side * 0.22, -0.8]]);
  if (kind === 2) for (const side of [-1, 1]) for (const [x, y, r] of [[1.02, -0.1, 0.36], [1.12, 0.4, 0.4]]) pen.ball(base, side * x, y, r);
  pen.blob(base, [[0, -0.92], [0.72, -0.7], [0.96, 0.02], [0.72, 0.7], [0, 0.94], [-0.72, 0.7], [-0.96, 0.02], [-0.72, -0.7]]);
  if (kind === 2) for (const [x, y, r] of [[-0.46, -0.92, 0.38], [0.46, -0.92, 0.38], [0, -1.2, 0.48]]) pen.ball(base, x, y, r);
  if (kind === 0) {
    pen.disc(mark, s + 0.4, -0.12, 0.32, 0.38);
    for (const side of [-1, 1]) pen.limb(mark, [[side * 0.66, -0.7], [side * 1.12, -0.26], [side * 1.1, 0.42]], [0.14, 0.26, 0.2]);
  }
  pen.disc(belly, s, 0.48, 0.46, 0.38);
  beastEyes(pen, distinct(mark, [line, pen.look.pale], 60), s, -0.08, 0.38, mood, 0.11);
  pen.disc(line, s * 1.1, 0.26, 0.19, 0.14);
  beastMouth(pen, line, s, 0.44, 0.24, mood);
}

// ── Cats. The sill is at y = 0, a window is about 0.8 wide and 1.06 high. ─────────

interface Coat extends Fur {
  /** 0 stripes, 1 patches, 2 plain with a bib, 3 points: dark ears, paws and tail */
  print: number;
}

function face(pen: Pen, coat: Coat, turn: number, mood: Mood) {
  catHead(pen, { ...coat, mark: coat.print === 0 ? coat.mark : coat.print === 1 ? coat.belly : coat.base }, turn, mood);
  if (coat.print === 1) pen.disc(coat.mark, -0.56, -0.5, 0.34, 0.26, -0.5);
  // A dark cat has amber eyes with a slit
  if (inkOn(pen.look, coat.base) === pen.look.pale && (mood === 'smile' || mood === 'open' || mood === 'calm' || mood === 'sour')) for (const s of [-1, 1]) {
    pen.ball(near(pen.look, 48, 0.78), turn * 0.32 + s * 0.42, 0, 0.19, 0.17, s * -0.3);
    pen.disc(pen.look.ink, turn * 0.32 + s * 0.42, 0, 0.055, 0.14);
  }
}

function trunk(pen: Pen, coat: Coat, points: readonly Dot[], back = false) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  pen.form(coat.base, trace);
  pen.clip(trace, () => {
    if (coat.print === 0) for (let i = 0; i < 5; i++) for (const s of [-1, 1]) pen.facet(coat.mark, [s * 0.4, -0.56 + i * 0.13], [s * 0.1, -0.52 + i * 0.13], [s * 0.4, -0.49 + i * 0.13]);
    else if (coat.print === 1) {
      pen.disc(coat.mark, 0.14, -0.3, 0.13, 0.17);
      pen.disc(coat.mark, -0.18, -0.08, 0.12, 0.1);
    }
    if (!back) pen.disc(coat.belly, 0, -0.3, 0.1, 0.2);
  });
}

const paw = (pen: Pen, coat: Coat, x: number, y: number, r = 0.07) => pen.ball(coat.print === 3 ? coat.mark : coat.print === 2 ? coat.belly : coat.base, x, y, r, r * 0.78);

const tail = (pen: Pen, coat: Coat, points: readonly Dot[]) => {
  pen.limb(coat.base, points, [0.058, 0.055, 0.052, 0.05]);
  const [x, y] = points[points.length - 1];
  pen.ball(coat.print === 2 ? coat.belly : coat.mark, x, y, 0.056);
};

interface Flat {
  pen: Pen;
  coat: Coat;
  other: Coat;
  /** Can be seen against the night */
  bright: Coat;
  tone: (n: number) => string;
  mood: Mood;
  turn: number;
}

const sitting = ({ pen, coat, mood, turn }: Flat) => {
  tail(pen, coat, [[0.16, -0.06], [0.32, -0.08], [0.36, -0.26], [0.29, -0.36]]);
  trunk(pen, coat, [[0, -0.62], [0.15, -0.5], [0.23, -0.2], [0.21, 0], [-0.21, 0], [-0.23, -0.2], [-0.15, -0.5]]);
  for (const s of [-1, 1]) paw(pen, coat, s * 0.08, -0.02);
  pen.at(0, -0.68, 0.225, (p) => face(p, coat, turn, mood));
};

const SCENES: readonly ((flat: Flat) => void)[] = [
  sitting,
  // Loaf
  ({ pen, coat, mood, turn }) => {
    trunk(pen, coat, [[-0.33, 0], [-0.35, -0.2], [-0.12, -0.33], [0.2, -0.32], [0.35, -0.18], [0.33, 0]], true);
    tail(pen, coat, [[0.3, -0.05], [0.18, 0.02], [0.02, 0.02], [-0.08, 0]]);
    pen.at(-0.13, -0.36, 0.23, (p) => face(p, coat, turn, mood === 'open' ? 'closed' : mood));
  },
  // The curtain can hold a cat. Once
  ({ pen, coat, tone }) => {
    pen.box(tone(2), -0.02, -1.1, 0.4, 1.1, 0.02);
    for (const x of [0.08, 0.18, 0.28]) pen.line(deep(pen.look, tone(2), 0.25), 0.02, [x, -1.1], [x, 0]);
    tail(pen, coat, [[-0.02, -0.28], [-0.14, -0.2], [-0.22, -0.3], [-0.24, -0.42]]);
    pen.at(0.02, -0.2, 0.95, (p) => {
      for (const x of [-0.1, 0.12]) p.limb(coat.base, [[x, -0.1], [x * 1.4, 0.08]], [0.09, 0.07]);
      trunk(p, coat, [[0, -0.56], [0.14, -0.44], [0.18, -0.16], [0.14, 0], [-0.14, 0], [-0.18, -0.16], [-0.14, -0.44]], true);
      for (const x of [-0.13, 0.15]) {
        p.limb(coat.base, [[x * 0.8, -0.44], [x * 1.4, -0.72]], [0.075, 0.06]);
        paw(p, coat, x * 1.4, -0.76, 0.066);
      }
      p.at(0, -0.6, 0.215, (q) => face(q, coat, -0.3, 'open'));
    }, 0.1);
  },
  // This one is a cushion. Please do not sit on it
  ({ pen, coat, tone, turn }) => {
    pen.box(tone(1), -0.38, -0.34, 0.76, 0.34, 0.08);
    pen.box(tone(1), -0.38, -0.5, 0.16, 0.5, 0.07);
    pen.box(tone(1), 0.22, -0.5, 0.16, 0.5, 0.07);
    pen.at(0.02, -0.44, 1, (p) => {
      const pad = (c: Ctx) => traceSmooth(c, [[-0.27, -0.25], [0, -0.21], [0.27, -0.25], [0.24, 0], [0.27, 0.22], [0, 0.19], [-0.27, 0.22], [-0.24, 0]]);
      p.form(coat.base, pad);
      p.clip(pad, () => {
        for (const s of [-1, 1]) for (const y of [-0.12, 0, 0.12]) p.facet(coat.print === 2 ? coat.belly : coat.mark, [s * 0.32, y - 0.035], [s * 0.18, y], [s * 0.32, y + 0.035]);
      });
      for (const [x, y] of [[-0.29, -0.27], [0.29, -0.27], [-0.29, 0.24], [0.29, 0.24]]) p.ball(tone(3), x, y, 0.045);
      p.at(0, 0.0, 0.17, (q) => face(q, coat, turn * 0.4, 'closed'));
    }, -0.08);
  },
  // The neighbour's fish are on again
  ({ pen, coat, tone }) => {
    const deepWater = near(pen.look, 200, 0.46);
    pen.box(pen.look.ink, -0.36, -0.94, 0.72, 0.5, 0.05);
    pen.box(deepWater, -0.31, -0.89, 0.62, 0.4, 0.03);
    for (const [x, y, s, n] of [[-0.12, -0.76, 1, 1], [0.13, -0.62, -0.9, 3]]) {
      const color = distinct(deepWater, [tone(n), pen.look.pale], 80);
      pen.poly(color, [[x - 0.08 * s, y], [x - 0.17 * s, y - 0.07], [x - 0.17 * s, y + 0.07]]);
      pen.ball(color, x, y, 0.1, 0.065);
      pen.disc(pen.look.ink, x + 0.05 * s, y - 0.012, 0.014);
    }
    // Seen from behind, very still
    tail(pen, coat, [[0.12, -0.03], [0.28, 0], [0.34, -0.12], [0.3, -0.22]]);
    pen.at(0, 0, 0.8, (p) => {
      trunk(p, coat, [[0, -0.52], [0.14, -0.42], [0.22, -0.18], [0.2, 0], [-0.2, 0], [-0.22, -0.18], [-0.14, -0.42]], true);
      for (const s of [-1, 1]) p.poly(coat.print === 3 ? coat.mark : coat.base, [[s * 0.2, -0.6], [s * 0.18, -0.82], [s * 0.04, -0.74]]);
      p.ball(coat.base, 0, -0.58, 0.215, 0.185);
      if (coat.print < 2) for (const x of [-0.07, 0, 0.07]) p.line(coat.mark, 0.03, [x, -0.74], [x, -0.62]);
    });
  },
  // Third floor, a new tenant. He says that he is a cat
  ({ pen, tone, other }) => {
    const dog: Fur = { base: near(pen.look, 34, 0.7), mark: near(pen.look, 24, 0.42), belly: pen.look.pale };
    pen.limb(dog.base, [[0.16, -0.08], [0.34, -0.24]], [0.05, 0.035]);
    trunk(pen, { ...dog, print: 2 }, [[0, -0.6], [0.17, -0.5], [0.25, -0.2], [0.23, 0], [-0.23, 0], [-0.25, -0.2], [-0.17, -0.5]]);
    for (const s of [-1, 1]) pen.ball(dog.base, s * 0.09, -0.02, 0.08, 0.06);
    pen.at(0, -0.66, 0.24, (p) => {
      dogHead(p, dog, 0.1, 'smile', 0);
      // Ears of cardboard on a band
      p.arc(tone(2), 0.13, 0, 0, 0.92, 1.2 * Math.PI, 1.8 * Math.PI);
      for (const s of [-1, 1]) p.poly(other.base, [[s * 0.22, -0.9], [s * 0.5, -1.5], [s * 0.76, -0.62]]);
      for (const s of [-1, 1]) for (const y of [0.42, 0.62]) p.line(p.look.ink, 0.06, [s * 0.4, y], [s * 1.2, y + (y - 0.5) * 0.9]);
    });
  },
  // The moon is being stared at, and stares back
  ({ pen, bright: coat }) => {
    pen.flat(lerpColor(near(pen.look, 230, 0.24), pen.look.ink, 0.2), -0.6, -1.4, 1.2, 1.5);
    pen.ball(lerpColor(near(pen.look, 48, 0.86), pen.look.pale, 0.4), 0.13, -0.78, 0.19);
    for (const [x, y, r] of [[0.08, -0.82, 0.035], [0.2, -0.72, 0.045], [0.16, -0.87, 0.02]]) pen.disc(near(pen.look, 48, 0.72), x, y, r);
    for (const [x, y] of [[-0.24, -0.92], [-0.3, -0.64], [-0.08, -0.7]]) pen.disc(pen.look.pale, x, y, 0.016);
    tail(pen, coat, [[-0.22, -0.05], [-0.34, -0.12], [-0.34, -0.3], [-0.27, -0.36]]);
    pen.at(-0.06, 0, 0.82, (p) => {
      trunk(p, coat, [[0.05, -0.5], [0.16, -0.38], [0.2, -0.16], [0.18, 0], [-0.22, 0], [-0.24, -0.18], [-0.1, -0.42]], true);
      p.at(0.05, -0.57, 1, (q) => {
        for (const s of [-1, 1]) q.poly(coat.print === 3 ? coat.mark : coat.base, [[s * 0.19, -0.02], [s * 0.18, -0.25], [s * 0.04, -0.16]]);
        q.ball(coat.base, 0, 0, 0.205, 0.18);
        if (coat.print < 2) for (const x of [-0.07, 0, 0.07]) q.line(coat.mark, 0.03, [x, -0.16], [x, -0.04]);
      }, 0.3);
    });
  },
  // The plant stood here first
  ({ pen, coat, tone, mood }) => {
    const leaf = near(pen.look, 120, 0.42);
    pen.at(0.2, 0, 1, (p) => {
      p.at(0.05, -0.08, 1, (q) => {
        for (const [x, y] of [[-0.18, -0.4], [0.04, -0.54], [0.2, -0.36]]) q.limb(leaf, [[0, -0.16], [x * 0.5, y * 0.7], [x, y]], [0.02, 0.07, 0.015]);
        q.poly(tone(1), [[-0.13, -0.2], [0.13, -0.2], [0.09, 0.03], [-0.09, 0.03]]);
      }, 0.42);
    });
    pen.at(-0.14, 0, 0.94, (p) => {
      trunk(p, coat, [[0, -0.6], [0.15, -0.5], [0.22, -0.2], [0.2, 0], [-0.2, 0], [-0.22, -0.2], [-0.15, -0.5]]);
      p.limb(coat.base, [[0.12, -0.4], [0.27, -0.36], [0.36, -0.28]], [0.07, 0.06, 0.055]);
      paw(p, coat, 0.37, -0.27, 0.066);
      p.at(-0.02, -0.67, 0.22, (q) => face(q, coat, -0.7, mood === 'sour' ? 'closed' : 'smile'));
    });
  },
  // Two on one sill. Each thinks that the other one is visiting
  ({ pen, coat, other }) => {
    [coat, other].forEach((own, i) => pen.at(i ? 0.2 : -0.2, 0, 0.78, (p) => {
      trunk(p, own, [[0, -0.62], [0.15, -0.5], [0.23, -0.2], [0.21, 0], [-0.21, 0], [-0.23, -0.2], [-0.15, -0.5]]);
      for (const s of [-1, 1]) paw(p, own, s * 0.08, -0.02);
      p.at(0, -0.68, 0.225, (q) => face(q, own, i ? 0.6 : -0.6, 'sour'));
    }));
  },
  // Upside down is also a way to look at a street
  ({ pen, coat, tone }) => {
    pen.box(tone(3), -0.42, -0.08, 0.84, 0.1, 0.04);
    trunk(pen, coat, [[-0.34, -0.1], [-0.32, -0.3], [0, -0.36], [0.3, -0.26], [0.34, -0.08]]);
    pen.disc(coat.belly, 0.02, -0.26, 0.2, 0.08);
    for (const [x, y] of [[-0.08, -0.5], [0.06, -0.54], [0.24, -0.46]]) {
      pen.limb(coat.base, [[x * 0.8, -0.28], [x, y]], [0.066, 0.055]);
      paw(pen, coat, x, y - 0.02, 0.06);
    }
    pen.at(-0.24, -0.16, 0.2, (p) => face(p, coat, 0, 'laugh'), 2.7);
  },
  // Watching you
  ({ pen, coat, tone, turn }) => {
    pen.box(tone(2), -0.42, -0.62, 0.84, 0.62, 0.02);
    for (let i = 0; i < 4; i++) pen.flat(light(pen.look, tone(2), 0.5), -0.4 + i * 0.22, -0.61, 0.1, 0.6);
    pen.at(0, -0.62, 0.25, (p) => {
      p.clip((c) => c.rect(-2, -2, 4, 2.36), () => face(p, coat, turn * 0.4, 'calm'));
    });
    for (const s of [-1, 1]) paw(pen, coat, s * 0.24, -0.56, 0.07);
  },
];

/** Which scene a window shows: usual cats between the surprises */
const ORDER = [0, 4, 1, 5, 7, 2, 0, 6, 9, 3, 8, 1, 10, 4, 0, 7, 6, 2, 1, 5, 3, 0, 9, 8, 10] as const;

// ── Frames. Each has an opening of its own form. ─────────

interface Frame {
  open: (c: Ctx) => void;
  /** Before the opening, and over the glass */
  around: (pen: Pen, trim: string, extra: string) => void;
  over?: (pen: Pen, trim: string, extra: string) => void;
}

const box = (c: Ctx) => c.rect(-0.4, -1.04, 0.8, 1.04);
const arch = (c: Ctx) => {
  c.moveTo(-0.4, 0);
  c.lineTo(-0.4, -0.66);
  c.arc(0, -0.66, 0.4, Math.PI, TAU);
  c.lineTo(0.4, 0);
  c.closePath();
};
const point = (c: Ctx) => {
  c.moveTo(-0.4, 0);
  c.lineTo(-0.4, -0.62);
  c.quadraticCurveTo(-0.36, -0.94, 0, -1.1);
  c.quadraticCurveTo(0.36, -0.94, 0.4, -0.62);
  c.lineTo(0.4, 0);
  c.closePath();
};

const FRAMES: readonly Frame[] = [
  // Plain, with a bar across the top
  { open: box, around: (p, trim) => p.box(trim, -0.47, -1.11, 0.94, 1.14, 0.02), over: (p, trim) => p.box(trim, -0.4, -0.99, 0.8, 0.05, 0) },
  // Shutters
  {
    open: box,
    around: (p, trim, extra) => {
      for (const s of [-1, 1]) {
        p.box(extra, s * 0.545 - 0.095, -1.08, 0.19, 1.08, 0.02);
        for (let i = 0; i < 7; i++) p.line(deep(p.look, extra, 0.3), 0.022, [s * 0.545 - 0.06, -0.98 + i * 0.145], [s * 0.545 + 0.06, -0.98 + i * 0.145]);
      }
      p.box(trim, -0.45, -1.09, 0.9, 1.1, 0.02);
    },
  },
  // Round arch
  { open: arch, around: (p, trim) => p.form(trim, (c) => {
    c.moveTo(-0.48, 0.02);
    c.lineTo(-0.48, -0.66);
    c.arc(0, -0.66, 0.48, Math.PI, TAU);
    c.lineTo(0.48, 0.02);
    c.closePath();
  }) },
  // An awning
  {
    open: box,
    around: (p, trim) => p.box(trim, -0.45, -1.09, 0.9, 1.1, 0.02),
    over: (p, trim, extra) => {
      for (let i = 0; i < 6; i++) p.form(i % 2 ? trim : extra, (c) => {
        const [x, w] = [-0.5 + i / 6, 1 / 6];
        c.moveTo(x * 0.86, -1.14);
        c.lineTo((x + w) * 0.86, -1.14);
        c.lineTo(x + w, -0.92);
        c.arc(x + w / 2, -0.92, w / 2, 0, Math.PI);
        c.closePath();
      });
    },
  },
  // A small balcony
  {
    open: box,
    around: (p, trim) => p.box(trim, -0.47, -1.11, 0.94, 1.12, 0.02),
    over: (p, trim, extra) => {
      p.box(extra, -0.54, -0.02, 1.08, 0.07, 0.02);
      for (let i = 0; i < 9; i++) p.line(extra, 0.022, [-0.5 + i * 0.125, -0.2], [-0.5 + i * 0.125, 0]);
      p.box(extra, -0.54, -0.23, 1.08, 0.045, 0.02);
    },
  },
  // Pointed, like a church
  { open: point, around: (p, trim) => p.form(trim, (c) => {
    c.moveTo(-0.48, 0.02);
    c.lineTo(-0.48, -0.64);
    c.quadraticCurveTo(-0.42, -1.02, 0, -1.2);
    c.quadraticCurveTo(0.42, -1.02, 0.48, -0.64);
    c.lineTo(0.48, 0.02);
    c.closePath();
  }) },
  // Large corners, as the new houses have it
  { open: (c) => c.roundRect(-0.42, -1.06, 0.84, 1.06, [0.26, 0.26, 0.02, 0.02]), around: (p, trim, extra) => {
    p.box(extra, -0.53, -1.17, 1.06, 1.2, 0.3);
    p.box(trim, -0.47, -1.11, 0.94, 1.13, 0.28);
  } },
  // With a little roof
  { open: box, around: (p, trim, extra) => {
    p.poly(extra, [[-0.58, -1.07], [0, -1.24], [0.58, -1.07]]);
    p.box(trim, -0.46, -1.08, 0.92, 1.1, 0.02);
    for (const s of [-1, 1]) p.box(extra, s * 0.46 - 0.05, -1.07, 0.1, 1.07, 0.01);
  } },
];

const WIDE = 1.34;
const HIGH = 1.52;

// scheme-mode: semantic — bg tints the houses, foregrounds the facades, shutters and rooms, cats keep the colours of cats
export const apartmentWindowCats: PatternGenerator = {
  name: 'apartment-window-cats',
  displayName: 'Apartment Window Cats',
  description:
    "Each window has a cat and each cat believes it owns the house: one is a cushion, one watches the neighbour's fish on television, a dog has rented the third floor in disguise, and the moon is stared at.",
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windowSize = getParam(options, paramDefs, 'windowSize');
    const frameKinds = getParam(options, paramDefs, 'frameKinds');
    const cats = getParam(options, paramDefs, 'cats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 60);
    const [slideX, slideY, first, stride, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const houseAt = forkPlaces(rand);
    const catAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const colors = Array.from({ length: Math.max(5, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.36, 0.6, 0.48][i % 3] : [0.5, 0.62, 0.42][i % 3]));
    const white = lerpColor(pale, '#ffffff', 0.3);
    const orange: Fur = single ? { base: by(0.66), mark: by(0.3), belly: by(1) } : { base: near(look, 28, 0.62), mark: near(look, 18, 0.42), belly: white };
    const COATS: readonly Coat[] = [
      { ...orange, print: 0 },
      { base: single ? by(0.12) : lerpColor(ink, pale, 0.06), mark: lerpColor(ink, pale, 0.2), belly: white, print: 2 },
      { base: white, mark: orange.mark, belly: white, print: 1 },
      { base: lerpColor(ink, pale, 0.58), mark: lerpColor(ink, pale, 0.26), belly: white, print: 0 },
      { base: single ? by(0.88) : lerpColor(near(look, 36, 0.8), pale, 0.45), mark: single ? by(0.24) : near(look, 22, 0.28), belly: white, print: 3 },
      { base: single ? by(0.4) : near(look, 24, 0.4), mark: single ? by(0.2) : near(look, 22, 0.24), belly: near(look, 36, 0.72), print: 0 },
      { base: lerpColor(ink, pale, 0.66), mark: lerpColor(ink, pale, 0.4), belly: white, print: 2 },
    ];
    const lamp = single ? by(night ? 0.78 : 0.94) : lerpColor(near(look, 46, 0.84), pale, 0.3);
    const hop = pick([4, 7, 9], stride);
    const [offX, offY] = [(slideX - 0.5) * WIDE * 4, (slideY - 0.5) * HIGH * 2];

    // Houses of three windows, each block with a facade of its own
    const facadeOf = (house: number, storey: number) => {
      const [a, b] = rolls(houseAt(house, storey), 2);
      const base = lerpColor(ring(colors, house * 2 + storey * 3 + Math.floor(a * 2)), night ? ink : bg, night ? 0.4 : 0.22);
      return { base, line: lerpColor(base, night ? pale : ink, 0.13), brick: Math.floor(b * 3) };
    };
    for (const storey of repeats(offY, HIGH * 2, halfY, HIGH * 2)) for (const house of repeats(offX, WIDE * 3, halfX, WIDE * 3)) {
      const [x, y] = [offX + (house - 0.5) * WIDE * 3, offY + (storey - 0.5) * HIGH * 2];
      const { base, line, brick } = facadeOf(house, storey);
      const [w, h] = [WIDE * 3, HIGH * 2];
      pen.flat(base, x - 0.01, y - 0.01, w + 0.02, h + 0.02);
      if (unit > 24) {
        if (brick === 0) for (let j = 0; j < 16; j++) for (let i = 0; i < 12; i++) { if ((i * 7 + j * 5) % 4 === 0) pen.flat(line, x + i * 0.335 + (j % 2) * 0.16, y + j * 0.19 + 0.03, 0.2, 0.075); }
        else if (brick === 1) for (let j = 1; j < 14; j++) pen.flat(line, x, y + j * 0.22, w, 0.03);
      }
    }
    for (const storey of repeats(offY, HIGH * 2, halfY, HIGH * 2)) {
      const y = offY + (storey - 0.5) * HIGH * 2;
      pen.box(white, -halfX - 0.2, y - 0.055, halfX * 2 + 0.4, 0.11, 0);
    }
    for (const house of repeats(offX, WIDE * 3, halfX, WIDE * 3)) pen.flat(withAlpha(ink, 0.3), offX + (house - 0.5) * WIDE * 3 - 0.03, -halfY - 0.1, 0.06, halfY * 2 + 0.2);

    const shiftX = offX - WIDE;
    const shiftY = offY - HIGH * 0.5;
    for (const row of repeats(shiftY, HIGH, halfY, HIGH)) for (const col of repeats(shiftX, WIDE, halfX, WIDE)) {
      const [x, sill] = [shiftX + col * WIDE, shiftY + row * HIGH + HIGH * 0.39];
      if (Math.abs(x) > halfX + 0.7 || sill - 1.3 > halfY || sill + 0.1 < -halfY) continue;
      const house = Math.floor(col / 3);
      const storey = Math.floor(row / 2);
      const { base } = facadeOf(house, storey);
      const [here, tint, coatRoll, turn, moodRoll, flip] = rolls(placeAt(row, col), 6);
      const [otherRoll, plant, frameRoll] = rolls(catAt(row, col), 3);
      const own = Math.floor(tint * 5);
      const tone = (n: number) => ring(colors, own + n);
      const frame = FRAMES[wrapIndex(house * 3 + storey * 5 + Math.floor(frameRoll * 1.6), 8) % frameKinds];
      const trim = distinct(base, [white, ink], 60);
      const extra = distinct(base, [tone(1), tone(2), tone(3), ink, pale], 60);
      const lit = wrapIndex(col * 2 + row * 3, 4) !== 0;
      const room = lit ? lamp : lerpColor(lerpColor(tone(2), ink, 0.5), base, 0.1);
      const mood = pick(['smile', 'closed', 'calm', 'sour', 'smile', 'open'] as const, moodRoll);
      const coatAt = (roll: number): Coat => {
        const start = Math.floor(roll * COATS.length);
        const far = COATS.map((_, i) => ring(COATS, start + i)).find((coat) => Math.abs(lightness(coat.base) - lightness(room)) > 2.2);
        return far ?? COATS[start];
      };
      pen.at(x, sill, windowSize, (p) => {
        frame.around(p, trim, extra);
        p.form(room, frame.open);
        p.clip(frame.open, () => {
          p.flat(lerpColor(room, lit ? ring(colors, own + 4) : ink, 0.2), -0.5, -0.34, 1, 0.4);
          p.at(0, 0, 0.98, (q) => {
            const coat = coatAt(coatRoll);
            if (here < cats) SCENES[ORDER[wrapIndex(col + row * hop + Math.floor(first * ORDER.length), ORDER.length)]]({ pen: q, coat, bright: COATS[[0, 2, 3, 4, 6][Math.floor(coatRoll * 5)]], other: coatAt((otherRoll * 0.6 + coatRoll + 0.2) % 1), tone, mood, turn: (turn - 0.5) * 1.4 });
            else {
              // Nobody. The lamp is on for the cat
              q.line(q.look.ink, 0.025, [0, -1.1], [0, -0.8]);
              q.poly(tone(1), [[-0.1, -0.84], [0.1, -0.84], [0.22, -0.62], [-0.22, -0.62]]);
            }
          }, 0, flip < 0.5);
          // Curtains at the sides
          if (plant < 0.72) for (const s of [-1, 1]) p.form(tone(3), (c) => {
            c.moveTo(s * 0.46, -1.2);
            c.lineTo(s * 0.1, -1.2);
            c.quadraticCurveTo(s * 0.2, -0.76, s * 0.42, -0.6);
            c.closePath();
          });
        });
        frame.over?.(p, trim, extra);
        if (frame !== FRAMES[4]) p.box(trim, -0.52, 0, 1.04, 0.085, 0.02);
        if (plant > 0.8) {
          p.box(extra, -0.42, 0.02, 0.84, 0.15, 0.02);
          for (let i = 0; i < 5; i++) {
            p.ball(near(look, 120, single ? 0.4 : 0.42), -0.32 + i * 0.16, 0.0, 0.075);
            p.ball(tone(i + 2), -0.32 + i * 0.16, -0.035, 0.036);
          }
        }
      });
    }
    ctx.restore();
  },
};
