import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'choirRows', label: 'Choir Rows', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'singerSize', label: 'Singer Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'songMarks', label: 'Song Marks', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, feet at y = 0 ─────────

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'blow';

/** A drawn note of music */
function note(pen: Pen, color: string, x: number, y: number, size: number, pair = false, turn = 0.1) {
  pen.at(x, y, size, (p) => {
    const heads = pair ? [-0.35, 0.35] : [0];
    for (const hx of heads) {
      p.disc(color, hx, 0, 0.24, 0.17, -0.4);
      p.line(color, 0.08, [hx + 0.2, -0.04], [hx + 0.2, -0.95]);
    }
    if (pair) p.facet(color, [-0.19, -1], [0.59, -1], [0.59, -0.74], [-0.19, -0.74]);
    else p.curve(color, 0.12, [[0.2, -0.93], [0.36, -0.66], [0.56, -0.56], [0.5, -0.3]]);
  }, turn);
}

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

/** Zebras, donkeys and horses with a long face */
function zebraHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood, striped = true) {
  const s = face * 0.3;
  const line = inkOn(pen.look, belly);
  for (const side of [-1, 1]) pen.limb(base, [[side * 0.5, -0.7], [side * 0.72, -1.14], [side * 0.74, -1.5]], [0.17, 0.2, 0.06]);
  pen.limb(mark, [[0, -0.6], [0, -1.24]], [0.24, 0.17]);
  const long: readonly Dot[] = [[0, -0.98], [0.66, -0.72], [0.74, -0.06], [0.52 + s, 0.62], [0.5 + s, 1.08], [s, 1.26], [-0.5 + s, 1.08], [-0.52 + s, 0.62], [-0.74, -0.06], [-0.66, -0.72]];
  pen.blob(base, long);
  pen.clip((c) => traceSmooth(c, long), () => {
    if (striped) {
      for (const side of [-1, 1]) for (const y of [-0.62, -0.28, 0.24, 0.5]) pen.facet(mark, [side * 0.9, y - 0.14], [side * 0.16 + s * 0.5, y + 0.06], [side * 0.9, y + 0.06]);
      pen.facet(mark, [-0.12, -1.1], [s * 0.3, -0.36], [0.12, -1.1]);
    }
    pen.disc(belly, s, 1.0, 0.62, 0.44);
  });
  beastEyes(pen, inkOn(pen.look, base), s * 0.7, -0.12, 0.42, mood, 0.12);
  for (const side of [-1, 1]) pen.disc(line, s + side * 0.2, 0.78, 0.07, 0.05);
  beastMouth(pen, line, s, 0.94, 0.26, mood);
}

function elephantHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood, up = false) {
  const s = face * 0.2;
  const line = inkOn(pen.look, base);
  for (const side of [-1, 1]) {
    pen.blob(base, [[side * 0.5, -0.8], [side * 1.3, -1.06], [side * 1.86, -0.3], [side * 1.6, 0.56], [side * 1.1, 0.72], [side * 0.6, 0.3]]);
    pen.blob(mark, [[side * 0.8, -0.56], [side * 1.28, -0.74], [side * 1.58, -0.2], [side * 1.4, 0.36], [side * 0.96, 0.4]], 0);
  }
  pen.blob(base, [[0, -1], [0.72, -0.76], [0.92, 0], [0.62, 0.62], [0, 0.8], [-0.62, 0.62], [-0.92, 0], [-0.72, -0.76]]);
  beastEyes(pen, line, s, -0.12, 0.5, mood, 0.11);
  if (mood === 'open' || mood === 'laugh') beastMouth(pen, line, s - (up ? 0.1 : 0.3), 0.5, 0.26, mood);
  for (const side of [-1, 1]) pen.limb(belly, [[side * 0.42 + s, 0.44], [side * 0.62 + s, 0.8], [side * 0.86 + s, 0.86]], [0.11, 0.09, 0.03]);
  const trunk: Dot[] = up ? [[s, 0.2], [s + 0.36, 0.72], [s + 1.0, 0.5], [s + 1.12, -0.3], [s + 1.42, -0.62]] : [[s, 0.16], [s, 0.8], [s + 0.16, 1.36], [s + 0.6, 1.4]];
  pen.limb(base, trunk, [0.28, 0.24, 0.2, 0.17, 0.15]);
  if (pen.pixel > 20) for (const t of up ? [[s + 0.4, 0.56], [s + 0.92, 0.36]] : [[s, 0.62], [s + 0.02, 0.9]]) pen.line(mark, 0.05, [t[0] - 0.12, t[1] - 0.02], [t[0] + 0.12, t[1] + 0.02]);
}

function lionHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood) {
  const s = face * 0.26;
  const line = inkOn(pen.look, belly);
  pen.form(mark, (c) => {
    for (let i = 0; i < 28; i++) c.lineTo(...polar(i % 2 ? 1.34 : 1.62, (i / 28) * TAU, 0, 0.04));
    c.closePath();
  });
  for (const side of [-1, 1]) pen.ball(base, side * 0.78, -0.78, 0.26);
  pen.blob(base, [[0, -0.96], [0.72, -0.7], [0.94, 0], [0.7, 0.68], [0, 0.94], [-0.7, 0.68], [-0.94, 0], [-0.72, -0.7]]);
  for (const side of [-1, 1]) pen.disc(belly, s + side * 0.2, 0.46, 0.3, 0.25);
  beastEyes(pen, line, s, -0.1, 0.38, mood, 0.11);
  pen.blob(line, [[s - 0.18, 0.2], [s + 0.18, 0.2], [s, 0.4]], 0);
  beastMouth(pen, line, s, 0.44, 0.25, mood);
}

/** Bears and other round ones; a mask makes a meerkat or a badger of it */
function bearHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood, mask = false) {
  const s = face * 0.32;
  for (const side of [-1, 1]) {
    pen.ball(mask ? mark : base, side * 0.76, -0.66, mask ? 0.24 : 0.36);
    if (!mask) pen.disc(mark, side * 0.76, -0.66, 0.2);
  }
  pen.blob(base, [[0, -0.96], [0.74, -0.7], [1, 0.06], [0.74, 0.72], [0, 0.96], [-0.74, 0.72], [-1, 0.06], [-0.74, -0.7]]);
  if (mask) for (const side of [-1, 1]) pen.disc(lerpColor(mark, base, 0.5), s + side * 0.42, -0.06, 0.28, 0.22, side * 0.4);
  pen.disc(belly, s, 0.42, 0.44, 0.38);
  beastEyes(pen, mask ? pen.look.ink : inkOn(pen.look, base), s, -0.08, 0.4, mood, 0.11);
  const line = inkOn(pen.look, belly);
  pen.disc(line, s * 1.1, 0.22, 0.18, 0.13);
  beastMouth(pen, line, s, 0.4, 0.23, mood);
}

// ── The choir. Everybody stands on y = 0, an elephant is about 1.5 units tall. ─────────

interface Voice {
  color: string;
  trim: string;
  print: number;
  mood: Mood;
  face: number;
}

/** A cloth round the neck with a bold print */
function shawl(pen: Pen, x: number, y: number, w: number, { color, trim, print }: Voice) {
  const outline: readonly Dot[] = [[x - w * 0.62, y - 0.05], [x, y + 0.01], [x + w * 0.62, y - 0.05], [x + w * 0.96, y + 0.1], [x + w * 0.5, y + 0.23], [x, y + 0.28], [x - w * 0.5, y + 0.23], [x - w * 0.96, y + 0.1]];
  pen.blob(color, outline);
  pen.clip((c) => traceSmooth(c, outline), () => {
    const n = Math.max(3, Math.round(w / 0.07));
    for (let i = -n; i <= n; i++) {
      const u = (i / n) * w;
      const v = y + 0.15 - (u / w) ** 2 * 0.1;
      if (print === 0) pen.facet(trim, [x + u - 0.036, v + 0.06], [x + u, v - 0.05], [x + u + 0.036, v + 0.06]);
      else if (print === 1) pen.disc(trim, x + u, v, 0.024);
      else if (print === 2 && i % 2) pen.line(trim, 0.036, [x + u, y - 0.1], [x + u * 1.2, y + 0.3]);
    }
    if (print === 3) for (const k of [0.05, 0.16]) pen.curve(trim, 0.036, [[x - w, y + k - 0.06], [x, y + k + 0.03], [x + w, y + k - 0.06]]);
  });
}

/** The song, on one sheet: strokes and dots that spell nothing */
function songSheet(pen: Pen, w: number) {
  const { look } = pen;
  const h = w * 0.7;
  pen.poly(look.pale, [[-w / 2, -h / 2], [0, -h * 0.4], [w / 2, -h / 2], [w / 2, h / 2], [0, h * 0.6], [-w / 2, h / 2]]);
  pen.line(lerpColor(look.pale, look.ink, 0.4), 0.012, [0, -h * 0.4], [0, h * 0.6]);
  if (pen.pixel > 60) for (const side of [-1, 1]) for (const k of [-0.2, 0.05, 0.3]) {
    pen.line(lerpColor(look.pale, look.ink, 0.5), 0.012, [side * w * 0.09, k * h], [side * w * 0.42, k * h - h * 0.05]);
    pen.disc(look.ink, side * w * (0.2 + Math.abs(k) * 0.5), k * h - 0.01, 0.018, 0.014);
  }
}

/** An upright body with short legs, belly and arms. The hands meet in front, or one of them does something else. */
function upright(pen: Pen, fur: Fur, w: number, h: number, hands: readonly [Dot, Dot], marks?: () => void) {
  const { look } = pen;
  for (const side of [-1, 1]) {
    pen.limb(fur.base, [[side * w * 0.42, -h * 0.3], [side * w * 0.46, -0.05]], [w * 0.32, w * 0.26]);
    pen.ball(deep(look, fur.base, 0.3), side * w * 0.52, -0.03, w * 0.34, 0.05);
  }
  const body: readonly Dot[] = [[0, -h * 1.02], [w * 0.62, -h * 0.94], [w * 0.92, -h * 0.5], [w * 0.8, -h * 0.17], [0, -h * 0.1], [-w * 0.8, -h * 0.17], [-w * 0.92, -h * 0.5], [-w * 0.62, -h * 0.94]];
  pen.blob(fur.base, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    marks?.();
    pen.disc(fur.belly, 0, -h * 0.4, w * 0.56, h * 0.36);
  });
  return () => {
    for (const [i, side] of [-1, 1].entries()) {
      const from: Dot = [side * w * 0.68, -h * 0.82];
      const joint = elbow(from, hands[i], h * 0.36, h * 0.34, -side);
      pen.limb(fur.base, [from, joint, hands[i]], [w * 0.2, w * 0.17, w * 0.13]);
    }
  };
}

type Kind = 'elephant' | 'giraffe' | 'zebra' | 'lion' | 'hyena' | 'hippo' | 'ostrich' | 'meerkats' | 'leopard' | 'antelope' | 'warthog';
/** How wide everybody stands */
const ROOM: Record<Exclude<Kind, 'warthog'>, number> = { elephant: 1.0, giraffe: 0.66, zebra: 0.6, lion: 0.72, hyena: 0.62, hippo: 0.84, ostrich: 0.62, meerkats: 0.78, leopard: 0.6, antelope: 0.58 };
const CHOIR = Object.keys(ROOM) as (keyof typeof ROOM)[];

function hippoHead(pen: Pen, { base, mark, belly }: Fur, mood: Mood) {
  const line = inkOn(pen.look, base);
  for (const side of [-1, 1]) {
    pen.ball(base, side * 0.62, -0.92, 0.2, 0.26, side * 0.3);
    pen.disc(mark, side * 0.62, -0.9, 0.1, 0.14, side * 0.3);
  }
  pen.blob(base, [[0, -0.9], [0.6, -0.7], [0.72, -0.1], [0, 0.2], [-0.72, -0.1], [-0.6, -0.7]]);
  beastEyes(pen, line, 0, -0.42, 0.36, mood, 0.1);
  // The widest mouth of all
  pen.blob(base, [[0, -0.06], [0.74, 0.0], [0.98, 0.5], [0.74, 1.12], [0, 1.26], [-0.74, 1.12], [-0.98, 0.5], [-0.74, 0.0]]);
  pen.blob(pen.look.ink, [[0, 0.34], [0.62, 0.4], [0.7, 0.72], [0.48, 1.04], [0, 1.1], [-0.48, 1.04], [-0.7, 0.72], [-0.62, 0.4]], 0);
  pen.disc(near(pen.look, 356, 0.6), 0, 0.92, 0.4, 0.16);
  for (const side of [-1, 1]) {
    pen.flat(belly, side * 0.38 - 0.09, 0.38, 0.18, 0.16, 0.04);
    pen.flat(belly, side * 0.38 - 0.08, 0.9, 0.16, 0.16, 0.04);
    pen.disc(line, side * 0.34, 0.14, 0.09, 0.06);
  }
}

function hyenaHead(pen: Pen, { base, mark, belly }: Fur) {
  const { look } = pen;
  for (const side of [-1, 1]) {
    pen.ball(base, side * 0.82, -0.78, 0.34, 0.42, side * 0.4);
    pen.disc(mark, side * 0.82, -0.74, 0.18, 0.25, side * 0.4);
  }
  for (const [x, h] of [[-0.3, -1.3], [0, -1.5], [0.3, -1.3]]) pen.poly(mark, [[x - 0.2, -0.76], [x, h], [x + 0.2, -0.76]]);
  pen.blob(base, [[0, -0.92], [0.74, -0.66], [0.92, 0.06], [0.7, 0.8], [0, 1.02], [-0.7, 0.8], [-0.92, 0.06], [-0.74, -0.66]]);
  for (const [x, y] of [[-0.7, -0.2], [0.66, -0.36], [0.78, 0.1], [-0.44, -0.62]]) pen.disc(mark, x, y, 0.09);
  pen.disc(mark, 0, 0.36, 0.56, 0.36);
  beastEyes(pen, inkOn(look, base), 0, -0.2, 0.36, 'laugh', 0.13);
  pen.disc(look.ink, 0, 0.12, 0.2, 0.14);
  const grin = (c: Ctx) => {
    c.moveTo(-0.62, 0.34);
    c.quadraticCurveTo(0, 0.5, 0.62, 0.34);
    c.quadraticCurveTo(0.5, 1.0, 0, 1.0);
    c.quadraticCurveTo(-0.5, 1.0, -0.62, 0.34);
  };
  pen.form(look.ink, grin, 0);
  pen.clip(grin, () => {
    pen.disc(near(look, 356, 0.6), 0, 0.98, 0.34, 0.22);
    for (let i = -3; i <= 3; i++) pen.facet(belly, [i * 0.17 - 0.08, 0.32], [i * 0.17, 0.6], [i * 0.17 + 0.08, 0.32]);
  });
}

function giraffeHead(pen: Pen, { base, mark, belly }: Fur, mood: Mood) {
  for (const side of [-1, 1]) {
    pen.line(base, 0.17, [side * 0.28, -0.8], [side * 0.34, -1.36]);
    pen.ball(mark, side * 0.34, -1.42, 0.17);
    pen.blob(base, [[side * 0.6, -0.5], [side * 1.2, -0.86], [side * 1.34, -0.5], [side * 0.8, -0.18]]);
  }
  pen.blob(base, [[0, -0.98], [0.66, -0.74], [0.7, -0.1], [0.5, 0.6], [0.52, 1.04], [0, 1.3], [-0.52, 1.04], [-0.5, 0.6], [-0.7, -0.1], [-0.66, -0.74]]);
  for (const [x, y] of [[0, -0.6], [-0.4, 0.26], [0.42, 0.34]]) pen.disc(mark, x, y, 0.16, 0.13);
  pen.disc(belly, 0, 0.94, 0.5, 0.36);
  const line = inkOn(pen.look, belly);
  beastEyes(pen, inkOn(pen.look, base), 0, -0.16, 0.42, mood, 0.12);
  for (const side of [-1, 1]) pen.disc(line, side * 0.18, 0.72, 0.06, 0.05);
  beastMouth(pen, line, 0, 0.84, 0.28, mood);
}

function antelopeHead(pen: Pen, { base, mark, belly }: Fur, mood: Mood) {
  for (const side of [-1, 1]) {
    pen.limb(mark, [[side * 0.26, -0.7], [side * 0.62, -1.3], [side * 0.34, -1.9], [side * 0.6, -2.5]], [0.15, 0.13, 0.1, 0.03]);
    pen.blob(base, [[side * 0.6, -0.5], [side * 1.26, -0.82], [side * 1.3, -0.44], [side * 0.7, -0.14]]);
  }
  pen.blob(base, [[0, -0.94], [0.64, -0.7], [0.66, 0], [0.42, 0.74], [0, 1.1], [-0.42, 0.74], [-0.66, 0], [-0.64, -0.7]]);
  pen.facet(belly, [-0.12, -0.9], [0.12, -0.9], [0.2, 0.5], [-0.2, 0.5]);
  pen.disc(belly, 0, 0.72, 0.36, 0.34);
  const line = inkOn(pen.look, belly);
  beastEyes(pen, inkOn(pen.look, base), 0, -0.14, 0.42, mood, 0.12);
  pen.disc(line, 0, 0.5, 0.15, 0.1);
  beastMouth(pen, line, 0, 0.64, 0.22, mood);
}

function warthogHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood) {
  const s = face * 0.26;
  for (const side of [-1, 1]) pen.blob(base, [[side * 0.5, -0.7], [side * 1.02, -1.18], [side * 1.12, -0.7], [side * 0.8, -0.3]]);
  for (const [x, h] of [[-0.24, -1.4], [0.04, -1.6], [0.28, -1.36]]) pen.poly(mark, [[x - 0.18, -0.7], [x, h], [x + 0.18, -0.7]]);
  pen.blob(base, [[0, -0.94], [0.7, -0.7], [0.94, 0.1], [0.72, 0.8], [0, 1.02], [-0.72, 0.8], [-0.94, 0.1], [-0.7, -0.7]]);
  pen.ball(lerpColor(base, belly, 0.4), s, 0.32, 0.42, 0.3);
  const line = inkOn(pen.look, base);
  for (const side of [-1, 1]) {
    pen.disc(line, s + side * 0.16, 0.32, 0.08, 0.11);
    pen.limb(belly, [[s + side * 0.42, 0.6], [s + side * 0.84, 0.5], [s + side * 0.9, 0.14]], [0.12, 0.1, 0.03]);
  }
  beastEyes(pen, line, s, -0.24, 0.38, mood, 0.11);
  beastMouth(pen, line, s, 0.68, 0.2, mood);
}

function singer(pen: Pen, look: Look, kind: Kind, voice: Voice) {
  const { mood, face } = voice;
  const { single } = look;
  const by = (level: number) => lerpColor(look.ink, look.pale, level);
  const sheet = (y: number, w = 0.3) => pen.at(0, y, 1, (p) => songSheet(p, w));
  if (kind === 'elephant') {
    const fur: Fur = { base: single ? by(0.56) : lerpColor(near(look, 215, 0.56), by(0.6), 0.5), mark: single ? by(0.4) : near(look, 350, 0.66), belly: look.pale };
    const arms = upright(pen, { ...fur, belly: light(look, fur.base, 0.3) }, 0.4, 0.9, [[-0.16, -0.46], [0.16, -0.46]]);
    shawl(pen, 0, -0.95, 0.36, voice);
    sheet(-0.5, 0.36);
    arms();
    pen.at(0, -1.2, 0.29, (p) => elephantHead(p, { ...fur, mark: fur.mark }, 0, mood, true), 0, face < 0);
  } else if (kind === 'giraffe') {
    const fur: Fur = { base: near(look, 46, 0.76), mark: near(look, 22, 0.42), belly: lerpColor(near(look, 44, 0.9), look.pale, 0.4) };
    const spots = () => {
      for (const [x, y] of [[-0.2, -0.62], [0.18, -0.66], [0.24, -0.36], [-0.25, -0.3], [0.16, -0.14]]) pen.disc(fur.mark, x, y, 0.075, 0.06);
    };
    const arms = upright(pen, fur, 0.25, 0.8, [[-0.12, -0.42], [0.12, -0.42]], spots);
    pen.limb(fur.base, [[0, -0.72], [0.02, -1.1], [0, -1.46]], [0.12, 0.085, 0.075]);
    for (const [x, y] of [[-0.03, -1.36], [0.045, -1.24], [-0.04, -1.1], [0.05, -0.98]]) pen.disc(fur.mark, x, y, 0.036, 0.045);
    shawl(pen, 0, -0.86, 0.2, voice);
    sheet(-0.44, 0.26);
    arms();
    // Down there the low notes are, too far away for this neck
    pen.at(0, -1.62, 0.17, (p) => giraffeHead(p, fur, mood), face * 0.12);
  } else if (kind === 'zebra') {
    const fur: Fur = { base: look.pale, mark: look.ink, belly: by(0.45) };
    const arms = upright(pen, { ...fur, belly: look.pale }, 0.24, 0.72, [[-0.13, -0.4], [0.13, -0.4]], () => {
      for (const side of [-1, 1]) for (const y of [-0.66, -0.54, -0.42, -0.3, -0.18]) pen.facet(fur.mark, [side * 0.3, y - 0.035], [side * 0.07, y + 0.02], [side * 0.3, y + 0.03]);
    });
    shawl(pen, 0, -0.76, 0.2, voice);
    sheet(-0.42, 0.28);
    arms();
    pen.at(0, -1.0, 0.19, (p) => zebraHead(p, fur, face * 0.6, mood));
  } else if (kind === 'lion') {
    const fur: Fur = { base: near(look, 42, 0.72), mark: near(look, 18, 0.42), belly: lerpColor(near(look, 44, 0.88), look.pale, 0.4) };
    const arms = upright(pen, fur, 0.28, 0.76, [[-0.06, -0.52], [0.08, -0.46]]);
    shawl(pen, 0, -0.8, 0.24, voice);
    arms();
    pen.at(0, -1.08, 0.24, (p) => lionHead(p, fur, face * 0.6, mood));
  } else if (kind === 'hyena') {
    const fur: Fur = { base: lerpColor(near(look, 34, 0.6), by(0.6), 0.3), mark: near(look, 20, 0.22), belly: lerpColor(near(look, 40, 0.86), look.pale, 0.3) };
    pen.at(0, 0, 1, (p) => {
      const arms = upright(p, fur, 0.23, 0.62, [[-0.1, -0.26], [0.12, -0.24]], () => {
        for (const [x, y] of [[-0.17, -0.5], [0.17, -0.44], [-0.19, -0.26], [0.18, -0.2]]) p.disc(fur.mark, x, y, 0.03);
      });
      shawl(p, 0, -0.66, 0.2, voice);
      arms();
      p.at(0, -0.9, 0.23, (q) => hyenaHead(q, fur), face * 0.24);
    });
  } else if (kind === 'hippo') {
    const fur: Fur = { base: single ? by(0.42) : near(look, 300, 0.5), mark: single ? by(0.6) : near(look, 350, 0.66), belly: lerpColor(near(look, 330, 0.76), look.pale, 0.3) };
    const arms = upright(pen, fur, 0.36, 0.68, [[-0.2, -0.36], [0.2, -0.36]]);
    shawl(pen, 0, -0.72, 0.31, voice);
    arms();
    pen.at(0, -1.02, 0.27, (p) => hippoHead(p, { ...fur, belly: look.pale }, 'closed'));
  } else if (kind === 'ostrich') {
    const skin = single ? by(0.72) : near(look, 10, 0.68);
    const plume = single ? by(0.16) : lerpColor(look.ink, near(look, 260, 0.2), 0.3);
    for (const side of [-1, 1]) {
      pen.limb(skin, [[side * 0.07, -0.4], [side * 0.1, -0.2], [side * 0.08, -0.02]], [0.035, 0.026, 0.02]);
      pen.limb(skin, [[side * 0.02, -0.015], [side * 0.16, -0.015]], [0.018, 0.016]);
    }
    for (const side of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(k === 1 ? look.pale : plume, [[side * 0.14, -0.6], [side * 0.3, -0.62 - k * 0.09], [side * 0.36, -0.5 - k * 0.17]], [0.08, 0.075, 0.03]);
    pen.ball(plume, 0, -0.58, 0.22, 0.24);
    pen.limb(skin, [[0, -0.74], [face * 0.05, -1.05], [0, -1.32]], [0.055, 0.042, 0.042]);
    shawl(pen, 0, -0.86, 0.15, voice);
    pen.at(0, -1.38, 0.13, (p) => {
      for (const x of [-0.4, 0, 0.4]) p.line(plume, 0.12, [x * 0.5, -0.8], [x * 1.4, -1.5]);
      p.ball(skin, 0, 0, 0.92, 0.88);
      beastEyes(p, look.ink, 0, -0.2, 0.42, mood === 'open' ? 'smile' : mood, 0.15);
      // A beak wide open, seen from the front
      p.poly(near(look, 40, 0.7), [[-0.46, 0.2], [0, -0.06], [0.46, 0.2], [0.3, 0.9], [-0.3, 0.9]]);
      p.disc(look.ink, 0, 0.5, 0.26, 0.3);
    });
  } else if (kind === 'meerkats') {
    const fur: Fur = { base: lerpColor(near(look, 36, 0.74), look.pale, 0.1), mark: near(look, 20, 0.24), belly: lerpColor(near(look, 44, 0.9), look.pale, 0.5) };
    for (const [i, x, h] of [[0, -0.24, 0.54], [2, 0.24, 0.5], [1, 0, 0.62]] as const) pen.at(x, 0, 1, (p) => {
      const arms = upright(p, fur, 0.115, h, i === 1 ? [[-0.2, -0.36], [0.2, -0.36]] : [[-0.05, -0.34], [0.06, -0.34]]);
      shawl(p, 0, -h - 0.02, 0.1, { ...voice, print: 3 });
      if (i !== 1) arms();
      p.at(0, -h - 0.12, 0.14, (q) => bearHead(q, fur, i === 0 ? 0.8 : i === 2 ? -0.8 : 0, i === 1 ? 'closed' : mood, true));
    });
    // One sheet for three
    sheet(-0.33, 0.44);
    for (const side of [-1, 1]) pen.ball(fur.base, side * 0.21, -0.32, 0.035);
  } else if (kind === 'leopard') {
    const fur: Fur = { base: near(look, 40, 0.72), mark: near(look, 24, 0.24), belly: lerpColor(near(look, 44, 0.9), look.pale, 0.4) };
    const arms = upright(pen, fur, 0.21, 0.66, [[-0.12, -0.4], [0.12, -0.4]], () => {
      for (const [x, y] of [[-0.15, -0.56], [0.15, -0.58], [-0.17, -0.42], [0.18, -0.4], [-0.17, -0.26], [0.17, -0.22], [-0.12, -0.14]]) pen.arc(fur.mark, 0.022, x, y, 0.028, 0.6, 5.2);
    });
    shawl(pen, 0, -0.7, 0.18, voice);
    sheet(-0.42, 0.26);
    arms();
    pen.at(0, -0.92, 0.2, (p) => {
      catHead(p, { ...fur, mark: fur.base }, face, mood);
      for (const [x, y] of [[-0.66, -0.3], [0.66, -0.3], [0, -0.58], [-0.78, 0.24], [0.78, 0.24], [-0.3, -0.5], [0.3, -0.5]]) p.disc(fur.mark, x + face * 0.1, y, 0.09, 0.075);
    });
  } else if (kind === 'antelope') {
    const fur: Fur = { base: near(look, 24, 0.5), mark: near(look, 20, 0.2), belly: lerpColor(near(look, 40, 0.9), look.pale, 0.5) };
    const arms = upright(pen, fur, 0.19, 0.76, [[-0.12, -0.46], [0.12, -0.46]]);
    shawl(pen, 0, -0.8, 0.17, voice);
    sheet(-0.48, 0.26);
    arms();
    pen.at(0, -1.0, 0.17, (p) => antelopeHead(p, fur, mood));
  } else {
    // The conductor on his stone
    const fur: Fur = { base: lerpColor(near(look, 20, 0.44), by(0.4), 0.25), mark: near(look, 24, 0.2), belly: look.pale };
    const stone = single ? by(0.5) : lerpColor(near(look, 30, 0.5), by(0.5), 0.6);
    pen.blob(stone, [[-0.4, 0.04], [-0.34, -0.16], [0, -0.21], [0.36, -0.16], [0.42, 0.04]]);
    pen.at(0, -0.16, 1, (p) => {
      p.limb(fur.mark, [[-0.2, -0.2], [-0.36, -0.34], [-0.38, -0.56]], [0.025, 0.02, 0.012]);
      const arms = upright(p, { ...fur, belly: lerpColor(fur.base, look.pale, 0.2) }, 0.25, 0.62, [[-0.44, -0.78], [0.46, -0.7]]);
      shawl(p, 0, -0.66, 0.2, voice);
      arms();
      p.at(0, -0.88, 0.22, (q) => warthogHead(q, fur, 0.4, 'open'));
      // A feather, light and very strict
      p.at(0.46, -0.72, 1, (q) => {
        q.limb(voice.color, [[0, 0], [0.12, -0.24], [0.1, -0.52]], [0.012, 0.075, 0.012]);
        q.curve(voice.trim, 0.014, [[-0.02, 0.08], [0.09, -0.18], [0.1, -0.46]]);
      });
    });
  }
}

function acacia(pen: Pen, leaf: string, trunk: string, lean: number) {
  pen.limb(trunk, [[0, 0.1], [lean * 0.08, -0.5], [lean * 0.1, -0.82]], [0.07, 0.045, 0.035], 0);
  for (const [x, y] of [[-0.42, -1.1], [0.46, -1.16], [0.05, -1.2]]) pen.limb(trunk, [[lean * 0.09, -0.7], [x * 0.5 + lean * 0.05, -0.92], [x, y]], [0.032, 0.024, 0.014], 0);
  for (const [x, y, w, h] of [[-0.44, -1.12, 0.46, 0.13], [0.5, -1.18, 0.44, 0.13], [0.02, -1.34, 0.6, 0.17]]) {
    pen.form(leaf, (c) => {
      c.moveTo(x - w, y + h * 0.3);
      c.bezierCurveTo(x - w * 0.9, y - h * 1.5, x + w * 0.9, y - h * 1.5, x + w, y + h * 0.3);
      c.quadraticCurveTo(x, y + h * 0.75, x - w, y + h * 0.3);
    }, 0);
    pen.curve(light(pen.look, leaf, 0.2), 0.03, [[x - w * 0.6, y - h * 0.35], [x, y - h * 0.72], [x + w * 0.6, y - h * 0.35]]);
  }
}

const HIGH = 2.4;

// scheme-mode: semantic — bg tints the evening, foregrounds the hills and neck cloths, animals keep warm furs
export const savannaChoirRehearsal: PatternGenerator = {
  name: 'savanna-choir-rehearsal',
  displayName: 'Savanna Choir Rehearsal',
  description:
    'The animals practise for the rains and nobody is in tune: the giraffe misses every low note, a warthog conducts with a feather, three meerkats share one song sheet and the hyena laughs in the wrong bar.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const choirRows = getParam(options, paramDefs, 'choirRows');
    const singerSize = getParam(options, paramDefs, 'singerSize');
    const songMarks = getParam(options, paramDefs, 'songMarks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.232, 56);
    const [slideX, slideY, firstTone, firstCloth] = rolls(forkRand(rand), 4);
    const orderAt = forkPlaces(rand);
    const voiceAt = forkPlaces(rand);
    const noteAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const high = HIGH / choirRows;
    const parade = CHOIR.reduce((sum, kind) => sum + ROOM[kind], 0) * singerSize;
    const [offX, offY] = [slideX * parade, slideY * high];
    const by = (level: number) => lerpColor(ink, pale, level);

    const skies = single ? [by(night ? 0.2 : 0.9), by(night ? 0.28 : 0.8)] : [lerpColor(near(look, 34, night ? 0.36 : 0.84), bg, 0.25), lerpColor(near(look, 12, night ? 0.3 : 0.76), bg, 0.25)];
    const hills = single ? [by(0.5), by(0.36), by(0.6)] : [near(look, 16, night ? 0.3 : 0.5), near(look, 40, night ? 0.42 : 0.66), near(look, 140, night ? 0.26 : 0.42)];
    const sun = single ? by(night ? 0.92 : 0.98) : night ? near(look, 44, 0.72) : near(look, 8, 0.6);
    const leaf = single ? by(0.2) : near(look, 130, night ? 0.4 : 0.34);
    const trunk = single ? by(0.12) : near(look, 18, 0.2);

    for (const row of repeats(offY, high, halfY, high * 1.3)) {
      const base = offY + row * high;
      if (base - high * 1.5 > halfY || base + high < -halfY) continue;
      const tone = wrapIndex(row + Math.floor(firstTone * 3), 3);
      const sky = skies[wrapIndex(row, 2)];
      const hill = hills[tone];
      const [phase, sunAt, tree] = rolls(orderAt(row, 1e5), 3);
      const wave = 5.2;
      const crest = (x: number) => base - 0.13 * Math.sin((x / wave + phase) * TAU) - 0.05 * Math.sin((x / wave + phase) * TAU * 2 + 1);
      const steps = Array.from({ length: Math.ceil((halfX * 2 + 1) / 0.25) + 1 }, (_, i) => -halfX - 0.5 + i * 0.25);
      // The sky behind the row, down to the hill
      const rim = (x: number) => base - high + 0.44 + 0.05 * Math.sin((x / 2.9 + phase * 5) * TAU);
      const air = (c: Ctx) => {
        c.moveTo(-halfX - 0.5, base + 0.2);
        for (const x of steps) c.lineTo(x, rim(x));
        c.lineTo(halfX + 0.5, base + 0.2);
        c.closePath();
      };
      pen.form(sky, air, undefined, lerpColor(hills[wrapIndex(tone - 1, 3)], ink, 0.5));
      const span = 6.4;
      ctx.save();
      ctx.beginPath();
      air(ctx);
      ctx.clip();
      for (const col of repeats(offX + (sunAt + row * 0.37) * span, span, halfX, 1.4)) {
        const x = offX + (sunAt + row * 0.37 + col) * span;
        const y = base - high * 0.42;
        pen.disc(lerpColor(sky, sun, 0.35), x, y, 1.12);
        pen.disc(lerpColor(sky, sun, 0.65), x, y, 0.94);
        pen.disc(sun, x, y, 0.76);
      }
      ctx.restore();
      // A far hill with flat trees
      const far = lerpColor(hill, sky, 0.6);
      pen.form(far, (c) => {
        c.moveTo(-halfX - 0.5, base + 0.4);
        for (const x of steps) c.lineTo(x, base - 0.34 + 0.12 * Math.sin((x / 3.7 + phase * 3) * TAU));
        c.lineTo(halfX + 0.5, base + 0.4);
        c.closePath();
      }, 0);
      for (const col of repeats(offX + tree * 2.6, 2.6, halfX, 1.4)) {
        const [dx, size, turn] = rolls(orderAt(row, col, 3), 3);
        pen.at(offX + (tree + col + (dx - 0.5) * 0.4) * 2.6, base - 0.3, mix(0.86, 1.12, size) * Math.min(1, high / 2.1), (p) => acacia(p, leaf, trunk, turn * 2 - 1), 0, false, 0);
      }
      // The hill, with bands along its crest. The next row grows out of it.
      const ridge = (drop: number, color: string) => pen.form(color, (c) => {
        c.moveTo(-halfX - 0.5, base + high);
        for (const x of steps) c.lineTo(x, crest(x) + drop);
        c.lineTo(halfX + 0.5, base + high);
        c.closePath();
      }, drop ? 0 : undefined);
      ridge(0, hill);
      const second = distinct(hill, [lerpColor(hill, pale, 0.3), lerpColor(hill, ink, 0.3)], 36);
      ridge(0.12, second);
      ridge(0.27, lerpColor(hill, ink, 0.18));
      for (let i = Math.floor((-halfX - offX) / 0.2); i * 0.2 + offX < halfX + 0.2; i++) {
        const x = i * 0.2 + offX;
        const y = crest(x);
        pen.facet(hill, [x - 0.07, y + 0.25], [x, y + 0.14], [x + 0.07, y + 0.25]);
      }
      // The singers, in another order each time
      const drawn: (() => void)[] = [];
      for (const col of repeats(offX + row * 1.7, parade, halfX, parade)) {
        const line = [...CHOIR];
        const mine = orderAt(row, col, 1);
        for (let i = line.length - 1; i > 0; i--) {
          const j = Math.floor(mine() * (i + 1));
          [line[i], line[j]] = [line[j], line[i]];
        }
        let x = offX + row * 1.7 + col * parade;
        // The one with the feather stands in front, between two who are not the smallest
        const clear = line.flatMap((kind, i) => (i > 0 && kind !== 'meerkats' && line[i - 1] !== 'meerkats' ? [i] : []));
        const gap = pick(clear, orderAt(row, col, 2)());
        const middle = x + line.slice(0, gap).reduce((sum, kind) => sum + ROOM[kind], 0) * singerSize;
        for (const [i, kind] of line.entries()) {
          const room = ROOM[kind] * singerSize;
          const at = x + room / 2;
          x += room;
          if (at < -halfX - 1 || at > halfX + 1) continue;
          const [a, b, c, d, e] = rolls(voiceAt(row, col, i), 5);
          const cloth = toned(look, pick(brights, a), single ? 0.2 + b * 0.6 : 0.42 + b * 0.24);
          const voice: Voice = {
            color: cloth,
            trim: distinct(cloth, [pick([pale, near(look, 46, 0.82), ink], c), pale, ink], 90),
            print: Math.floor(d * 4),
            mood: e < 0.72 ? 'open' : e < 0.86 ? 'closed' : 'laugh',
            face: c < 0.5 ? -1 : 1,
          };
          const y = crest(at) + 0.05;
          drawn.push(() => {
            pen.disc(lerpColor(hill, ink, 0.4), at, y, room * 0.44, 0.05);
            pen.at(at, y, singerSize, (p) => singer(p, look, kind, voice));
          });
        }
        if (middle > -halfX - 1 && middle < halfX + 1) {
          const color = toned(look, ring(brights, col + row + Math.floor(firstCloth * 7)), 0.56);
          drawn.push(() => pen.at(middle, crest(middle) + 0.33, singerSize * 0.92, (p) => singer(p, look, 'warthog', { color, trim: distinct(color, [pale, ink], 90), print: 0, mood: 'open', face: 1 }), 0, wrapIndex(col + row, 2) === 1));
        }
      }
      for (const draw of drawn) draw();
      // Notes fly up, each at its own height, and none at the right one
      const step = 0.62;
      for (const col of repeats(offX, step, halfX)) {
        const [chance, dx, dy, size, tint, pair] = rolls(noteAt(row, col), 6);
        if (chance > songMarks) continue;
        const color = distinct(sky, [toned(look, pick(brights, tint), night ? 0.7 : 0.3), night ? pale : ink], 90);
        const [nx, ny] = [offX + (col + dx) * step, base - high * mix(0.6, 0.8, dy)];
        const big = mix(0.2, 0.34, size);
        note(pen, color, nx, ny, big, pair < 0.4, (pair - 0.5) * 0.5);
      }
    }
    ctx.restore();
  },
};
