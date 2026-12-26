import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeSize', label: 'Stripe Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pyjamaDesigns', label: 'Pyjama Designs', min: 2, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.55, max: 1, step: 0.05, defaultValue: 1 },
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

function tigerHead(pen: Pen, { base, mark, belly }: Fur, face: number, mood: Mood) {
  const s = face * 0.32;
  const line = inkOn(pen.look, belly);
  for (const side of [-1, 1]) {
    pen.ball(base, side * 0.74, -0.76, 0.36);
    pen.disc(mark, side * 0.76, -0.78, 0.2);
  }
  const round: readonly Dot[] = [[0, -0.98], [0.76, -0.74], [1.1, 0], [0.92, 0.66], [0, 0.98], [-0.92, 0.66], [-1.1, 0], [-0.76, -0.74]];
  pen.blob(base, round);
  pen.clip((c) => traceSmooth(c, round), () => {
    for (const side of [-1, 1]) {
      for (const [y, w] of [[-0.16, 0.4], [0.18, 0.46], [0.5, 0.38]]) pen.facet(mark, [side * 1.2, y - 0.13], [side * (1.12 - w) + s * 0.3, y + 0.04], [side * 1.2, y + 0.12]);
      pen.facet(mark, [side * 0.3 + s, -1.1], [side * 0.22 + s, -0.5], [side * 0.5 + s, -1.0]);
    }
    pen.facet(mark, [s - 0.1, -1.1], [s, -0.42], [s + 0.1, -1.1]);
  });
  for (const side of [-1, 1]) pen.disc(belly, s + side * 0.24, 0.48, 0.34, 0.28);
  pen.disc(belly, s, 0.66, 0.24, 0.24);
  beastEyes(pen, line, s, -0.08, 0.4, mood, 0.11);
  pen.blob(near(pen.look, 356, 0.56), [[s - 0.17, 0.22], [s + 0.17, 0.22], [s, 0.42]], 0);
  beastMouth(pen, line, s, 0.46, 0.26, mood);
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

// ── Night clothes ─────────

interface Cloth {
  base: string;
  mark: string;
  design: number;
  stripe: number;
}

/** Bands at an angle all over ±size round a point */
function bands(pen: Pen, color: string, gap: number, share: number, angle: number, size: number, x = 0, y = 0) {
  pen.at(x, y, 1, (p) => {
    for (let i = -Math.ceil(size / gap); i * gap < size; i++) p.flat(color, i * gap, -size, gap * share, size * 2);
  }, angle);
}

function print(pen: Pen, { base, mark, design, stripe }: Cloth) {
  const g = 0.135 * stripe;
  if (design === 0) bands(pen, mark, g, 0.5, 0, 0.6);
  else if (design === 1) bands(pen, mark, g, 0.5, Math.PI / 2, 0.6);
  else if (design === 2) bands(pen, mark, g, 0.5, 0.8, 0.7);
  else if (design === 3) {
    bands(pen, mark, g * 1.7, 0.45, 0, 0.6);
    bands(pen, base, g * 1.7, 0.12, 0, 0.6, g * 0.28);
  } else if (design === 4) for (let j = -3; j < 5; j++) pen.line(mark, g * 0.42, ...Array.from({ length: 11 }, (_, i): Dot => [-0.5 + i * 0.1, j * g * 1.1 + (i % 2) * 0.09]));
  else if (design === 5) for (let i = 0; i < 49; i++) pen.disc(mark, ((i % 7) - 3) * g + (Math.floor(i / 7) % 2) * g * 0.5, (Math.floor(i / 7) - 3) * g * 0.9, g * 0.27);
  else if (design === 6) {
    bands(pen, withAlpha(mark, 0.6), g * 1.3, 0.5, 0, 0.6);
    bands(pen, withAlpha(mark, 0.6), g * 1.3, 0.5, Math.PI / 2, 0.6);
  } else if (design === 7) for (const s of [-1, 1]) pen.at(0, 0, 1, (p) => {
    p.clip((c) => c.rect(s > 0 ? 0 : -1, -1, 1, 2), () => bands(p, mark, g, 0.5, s * 0.75, 0.8));
  });
  else for (let i = -4; i < 5; i++) pen.curve(mark, g * 0.5, Array.from({ length: 9 }, (_, j): Dot => [i * g * 1.1 + (j % 2 ? 0.04 : -0.04), -0.5 + j * 0.125]));
}

/** A sleeve or a leg: its stripes run across, so it stands out from the body */
function tube(pen: Pen, { base, mark, design, stripe }: Cloth, points: readonly Dot[], widths: readonly number[]) {
  pen.limb(base, points, widths);
  const step = design === 5 ? 0 : 0.115 * stripe;
  if (!step || pen.pixel < 24) return;
  let far = step * 0.7;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const long = Math.hypot(bx - ax, by - ay) || 1;
    const [nx, ny] = [-(by - ay) / long, (bx - ax) / long];
    while (far < long) {
      const t = far / long;
      const r = mix(widths[i - 1], widths[i], t) * 0.86;
      const [x, y] = [mix(ax, bx, t), mix(ay, by, t)];
      pen.line(mark, step * 0.46, [x - nx * r, y - ny * r], [x + nx * r, y + ny * r]);
      far += step;
    }
    far -= long;
  }
}

// ── The guests. One stands about 1.4 high, its feet at y = 0. ─────────

interface Guest {
  cloth: Cloth;
  fur: Fur;
  head: (pen: Pen, face: number, mood: Mood) => void;
}

interface Stand {
  hands: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot];
  face?: number;
  mood?: Mood;
  tilt?: number;
  cap?: string;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  bodiless?: boolean;
}

function nightcap(pen: Pen, color: string, trim: string) {
  pen.blob(color, [[-0.62, -0.72], [-0.4, -1.3], [0.2, -1.46], [0.9, -1.2], [1.2, -0.62], [0.96, -0.62], [0.6, -0.92], [0.6, -0.7]]);
  pen.box(trim, -0.72, -0.86, 1.42, 0.24, 0.12);
  pen.ball(trim, 1.1, -0.56, 0.17);
}

function guest(pen: Pen, { cloth, fur, head }: Guest, { hands, feet = [[-0.16, 0], [0.16, 0]], face = 0, mood = 'smile', tilt = 0, cap, held, bodiless = false }: Stand) {
  if (!bodiless) {
    // The tail
    const s = face > 0 ? -1 : 1;
    const tail: Dot[] = [[s * 0.16, -0.34], [s * 0.42, -0.26], [s * 0.5, -0.56], [s * 0.42, -0.74]];
    pen.limb(fur.base, tail, [0.06, 0.055, 0.055, 0.05]);
    for (const [x, y, x2, y2] of [[0.3, -0.35, 0.33, -0.24], [0.42, -0.42, 0.52, -0.4], [0.44, -0.58, 0.55, -0.6]]) pen.line(fur.mark, 0.04, [s * x, y], [s * x2, y2]);
    pen.ball(fur.mark, s * 0.42, -0.75, 0.056);
  }
  feet.forEach(([x, y], i) => {
    const from: Dot = [i ? 0.12 : -0.12, -0.34];
    if (!bodiless) pen.ball(fur.base, x + (i ? 0.03 : -0.03), y - 0.045, 0.115, 0.065);
    tube(pen, cloth, [from, between(from, [x, y - 0.09], 0.5), [x, y - 0.09]], [0.125, 0.115, 0.1]);
  });
  const trunk = (c: Ctx) => traceSmooth(c, [[-0.13, -0.86], [0.13, -0.86], [0.26, -0.62], [0.26, -0.36], [0.16, -0.25], [-0.16, -0.25], [-0.26, -0.36], [-0.26, -0.62]]);
  pen.form(cloth.base, trunk);
  pen.clip(trunk, () => pen.at(0, -0.55, 1, (p) => print(p, cloth)));
  // A collar and buttons
  for (const y of [-0.66, -0.52, -0.38]) pen.ball(pen.look.pale, 0, y, 0.028);
  hands.forEach((hand, i) => {
    const from: Dot = [i ? 0.17 : -0.17, -0.74];
    const mid = elbow(from, hand, 0.26, 0.26, i ? -1 : 1);
    if (!bodiless) pen.ball(fur.base, hand[0], hand[1], 0.082);
    tube(pen, cloth, [from, mid, between(mid, hand, 0.8)], [0.095, 0.088, 0.092]);
    const thing = held?.[i];
    if (thing) pen.at(hand[0], hand[1], 1, thing);
  });
  for (const s of [-1, 1]) pen.poly(light(pen.look, cloth.base, 0.4), [[s * 0.01, -0.76], [s * 0.17, -0.87], [s * 0.1, -0.7]]);
  if (!bodiless) pen.at(face * 0.04, -1.08, 0.285, (p) => {
    head(p, face, mood);
    if (cap) nightcap(p, cap, p.look.pale);
  }, tilt);
}

function pillow(pen: Pen, color: string, x: number, y: number, s = 1, turn = 0) {
  pen.at(x, y, s, (p) => {
    p.blob(color, [[-0.32, -0.2], [0, -0.17], [0.32, -0.2], [0.28, 0], [0.32, 0.2], [0, 0.17], [-0.32, 0.2], [-0.28, 0]]);
    p.curve(deep(p.look, color, 0.22), 0.016, [[-0.2, 0.06], [-0.08, 0.02], [0.02, 0.06]]);
  }, turn);
}

function feather(pen: Pen, color: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    p.blob(color, [[0, 0.12], [-0.055, 0], [0, -0.13], [0.055, 0]]);
    p.line(deep(p.look, color, 0.3), 0.012, [0, 0.16], [0, -0.06]);
  }, turn);
}

interface Room {
  pen: Pen;
  tiger: (n: number) => Guest;
  /** Cloth for the bed */
  cover: Cloth;
  wall: Cloth;
  wood: string;
  tone: (n: number) => string;
  zebra: Fur;
}

const LONG = 0.86;

/** A bed from the side. What lies in it is drawn between the frame and the blanket */
function bed(pen: Pen, { wood, cover }: Room, inside: (pen: Pen) => void, covered = 1.12, bumps = 0.05) {
  for (const x of [-LONG, LONG - 0.09]) pen.box(wood, x, -0.3, 0.09, 0.3, 0.02);
  pen.box(wood, -LONG - 0.02, -0.98, 0.13, 0.78, 0.06);
  pen.ball(wood, -LONG + 0.045, -1.0, 0.09);
  pen.box(wood, LONG - 0.11, -0.66, 0.13, 0.46, 0.06);
  pen.box(pen.look.pale, -LONG + 0.09, -0.46, LONG * 2 - 0.2, 0.26, 0.06);
  inside(pen);
  const x0 = LONG - 0.12 - covered;
  const sheet = (c: Ctx) => {
    c.moveTo(x0, -0.16);
    c.lineTo(x0, -0.52 - bumps);
    c.bezierCurveTo(x0 + covered * 0.3, -0.66 - bumps, x0 + covered * 0.6, -0.5 - bumps * 2, LONG - 0.16, -0.54);
    c.quadraticCurveTo(LONG - 0.08, -0.5, LONG - 0.09, -0.16);
    c.closePath();
  };
  pen.form(cover.base, sheet);
  pen.clip(sheet, () => {
    bands(pen, cover.mark, 0.24 * cover.stripe, 0.5, cover.design % 2 ? 0.7 : 0, 1.2);
    pen.flat(pen.look.pale, x0, -1, 0.11, 1);
  });
}

const snore = (pen: Pen, x: number, y: number) => {
  for (let i = 0; i < 3; i++) pen.ball(pen.look.pale, x + i * 0.12, y - i * 0.15, 0.045 + i * 0.024);
};

const SCENES: readonly ((room: Room) => void)[] = [
  // The pillow fight
  ({ pen, tiger, tone }) => {
    guest(pen, tiger(0), { hands: [[-0.52, -0.62], [0.4, -1.12]], face: 0.6, mood: 'laugh', feet: [[-0.24, 0], [0.18, 0]], held: [null, null] });
    pillow(pen, pen.look.pale, 0.56, -1.3, 1.05, -0.7);
    pen.at(1.32, 0, 1, (p) => guest(p, tiger(1), { hands: [[-0.36, -0.88], [0.42, -0.7]], face: -0.6, mood: 'open', feet: [[-0.2, 0], [0.26, -0.1]], tilt: 0.12 }));
    pillow(pen, tone(3), 0.88, -0.82, 0.95, 0.4);
    for (const [i, x, y, r] of [[0, 0.6, -0.86, 0.6], [1, 0.94, -1.34, -0.8], [2, 0.46, -0.44, 1.2], [3, 0.8, -0.3, -0.3], [4, 1.14, -1.52, 0.5], [5, -0.2, -1.6, -0.6], [6, 0.68, -0.1, 1.7]]) feather(pen, i % 3 ? tone(i) : pen.look.pale, x, y, r);
  },
  // This pair is empty, but it still snores
  (room) => {
    const { pen, tiger } = room;
    bed(pen, room, (p) => {
      pillow(p, p.look.pale, -0.5, -0.6, 0.9, 0.05);
      p.at(-0.46, -0.6, 0.92, (q) => {
        const own = tiger(0);
        tube(q, own.cloth, [[0.02, -0.2], [-0.12, -0.4], [-0.32, -0.42]], [0.09, 0.09, 0.1]);
        const shirt = (c: Ctx) => traceSmooth(c, [[-0.02, -0.18], [0.16, -0.24], [0.6, -0.22], [0.8, -0.06], [0.8, 0.2], [0.1, 0.2], [-0.04, 0.08]]);
        q.form(own.cloth.base, shirt);
        q.clip(shirt, () => q.at(0.36, 0, 1, (k) => print(k, own.cloth)));
        q.ball(q.look.ink, -0.02, -0.05, 0.05, 0.12);
        q.poly(light(q.look, own.cloth.base, 0.4), [[-0.02, -0.18], [0.12, -0.24], [0.06, -0.04]]);
        q.poly(light(q.look, own.cloth.base, 0.4), [[-0.03, 0.08], [0.1, 0.1], [0.04, -0.02]]);
        tube(q, own.cloth, [[0.22, 0.02], [0.34, 0.14], [0.52, 0.06]], [0.09, 0.085, 0.09]);
      });
    }, 0.94);
    snore(pen, -0.62, -0.96);
  },
  // Somebody read the invitation too quickly: it said stripes
  (room) => {
    const { pen, tiger, zebra, tone } = room;
    guest(pen, tiger(0), { hands: [[-0.34, -0.62], [0.12, -0.96]], face: 0.6, mood: 'open' });
    pen.at(0.98, 0, 1, (p) => {
      guest(p, { ...tiger(1), fur: zebra, head: (q, face, mood) => q.at(0, 0.06, 0.98, (k) => zebraHead(k, zebra, face, mood)) }, {
        hands: [[-0.17, -0.52], [0.17, -0.52]], face: -0.2, mood: 'smile',
      });
      p.box(tone(2), -0.17, -0.7, 0.34, 0.26, 0.02);
      p.flat(p.look.pale, -0.03, -0.7, 0.06, 0.26);
      for (const s of [-1, 1]) p.ball(p.look.pale, s * 0.07, -0.73, 0.075, 0.04, s * 0.5);
    });
  },
  // Has anybody seen him? He stood by the curtain a moment ago
  (room) => {
    const { pen, tiger, wall, wood, tone } = room;
    const own = tiger(0);
    const curtain = (c: Ctx) => {
      c.moveTo(0.42, -1.62);
      c.lineTo(1.6, -1.62);
      c.quadraticCurveTo(1.5, -0.8, 1.64, -0.02);
      c.lineTo(0.38, -0.02);
      c.quadraticCurveTo(0.5, -0.8, 0.42, -1.62);
      c.closePath();
    };
    pen.form(wall.mark, curtain);
    pen.clip(curtain, () => bands(pen, own.fur.base, 0.2 * wall.stripe, 0.5, 0, 1.8, 0.4, -0.8));
    pen.at(1.0, -1.0, 0.285, (p) => own.head(p, 0, 'laugh'));
    for (const x of [0.78, 1.22]) pen.ball(own.fur.base, x, -0.66, 0.085);
    for (const x of [0.86, 1.14]) pen.ball(own.fur.base, x, -0.05, 0.13, 0.07);
    pen.box(wood, 0.26, -1.7, 1.5, 0.08, 0.04);
    pen.poly(withAlpha(pen.look.pale, 0.55), [[0.36, -0.72], [0.98, -0.24], [0.98, -0.78]], 0);
    guest(pen, tiger(1), { hands: [[-0.36, -0.56], [0.3, -0.74]], face: 0.5, mood: 'open', held: [null, (h) => {
      h.limb(tone(1), [[-0.08, -0.01], [0.08, 0.01]], [0.036, 0.05]);
    }] });
  },
  // Four in one bed, and the blanket is too short
  (room) => {
    const { pen, tiger } = room;
    pen.at(0.3, 0, 1, (p) => {
      p.box(room.wood, -0.92, -1.02, 1.84, 0.9, 0.12);
      p.box(p.look.pale, -0.84, -0.8, 1.68, 0.6, 0.08);
      [-0.58, 0, 0.58].forEach((x, i) => {
        pillow(p, p.look.pale, x, -0.84, 0.86);
        p.at(x, -0.84, 0.272, (q) => tiger(i).head(q, [0.3, 0, -0.3][i], (['closed', 'open', 'closed'] as const)[i]), [0.12, 0, -0.14][i]);
      });
      const sheet = (c: Ctx) => c.roundRect(-0.9, -0.6, 1.8, 0.44, 0.06);
      p.form(room.cover.base, sheet);
      p.clip(sheet, () => {
        bands(p, room.cover.mark, 0.26 * room.cover.stripe, 0.5, room.cover.design % 2 ? 0.75 : 0, 1.4);
        p.flat(p.look.pale, -1, -0.6, 2, 0.1);
      });
      [-0.72, -0.44, -0.12, 0.14, 0.44, 0.72].forEach((x, i) => p.ball(tiger(Math.floor(i / 2)).fur.base, x, -0.57, 0.075, 0.06));
      p.box(room.wood, -0.95, -0.24, 1.9, 0.15, 0.04);
      for (const x of [-0.92, 0.8]) p.box(room.wood, x, -0.14, 0.12, 0.14, 0.02);
      for (const x of [-0.3, -0.16, 0.24, 0.38]) p.ball(tiger(1).fur.base, x, -0.2, 0.06, 0.085);
    });
    snore(pen, -0.3, -1.16);
  },
  // Higher
  (room) => {
    const { pen, tiger, tone } = room;
    bed(pen, room, (p) => pillow(p, p.look.pale, -0.52, -0.58, 0.9, 0.1), 1.0, 0);
    pen.at(0.1, -0.74, 0.96, (p) => guest(p, tiger(0), { hands: [[-0.42, -1.0], [0.42, -1.0]], feet: [[-0.32, -0.08], [0.32, -0.08]], mood: 'laugh', face: 0.1, cap: tone(2) }));
    for (const x of [-0.24, 0.1, 0.44]) pen.curve(pen.look.pale, 0.03, [[x - 0.08, -0.62], [x, -0.66], [x + 0.08, -0.62]]);
  },
  // Three minutes, and also at the back
  ({ pen, tiger, tone }) => {
    guest(pen, tiger(0), { hands: [[-0.28, -0.6], [0.24, -0.94]], face: 0.3, mood: 'open', cap: tone(3), held: [(h) => {
      h.poly(tone(1), [[-0.08, -0.12], [0.08, -0.12], [0.06, 0.08], [-0.06, 0.08]]);
    }, (h) => {
      h.line(tone(2), 0.045, [0.12, 0.05], [-0.14, -0.02]);
      h.box(h.look.pale, -0.2, -0.07, 0.11, 0.075, 0.02);
    }] });
    pen.at(0.92, 0, 0.8, (p) => guest(p, tiger(1), { hands: [[-0.16, -0.48], [0.18, -0.46]], face: -0.3, mood: 'closed' }));
    // The comforter goes everywhere with him
    pen.at(1.18, -0.26, 0.7, (p) => {
      p.ball(tone(4), 0, 0, 0.18, 0.2);
      p.ball(tone(4), 0, -0.26, 0.15);
      for (const s of [-1, 1]) p.ball(tone(4), s * 0.12, -0.38, 0.06);
      for (const s of [-1, 1]) p.disc(p.look.ink, s * 0.055, -0.28, 0.02);
    });
  },
  // A small tabby says that she is a tiger as well
  (room) => {
    const { pen, tiger, tone } = room;
    guest(pen, tiger(0), { hands: [[-0.17, -0.5], [0.17, -0.5]], face: 0.5, mood: 'smile', tilt: 0.14 });
    const own = tiger(1);
    const tabby: Fur = { base: light(pen.look, own.fur.base, 0.35), mark: own.fur.mark, belly: pen.look.pale };
    pen.at(0.86, -0.34, 0.58, (p) => guest(p, { ...own, fur: tabby, head: (q, face, mood) => q.at(0, 0, 1.15, (k) => catHead(k, tabby, face, mood)) }, { hands: [[-0.26, -0.46], [0.26, -0.46]], face: -0.4, mood: 'closed' }));
    pen.box(tone(2), 0.5, -0.35, 0.72, 0.35, 0.05);
    for (let i = 0; i < 4; i++) pen.flat(pen.look.pale, 0.58 + i * 0.17, -0.34, 0.075, 0.33);
  },
];

const WIDE = 2.34;
const HIGH = 1.98;

// scheme-mode: semantic — bg tints the walls, foregrounds the night clothes, blankets and feathers, tigers stay orange
export const tigerPyjamaParty: PatternGenerator = {
  name: 'tiger-pyjama-party',
  displayName: 'Tiger Pyjama Party',
  description:
    'The tigers wear striped pyjamas and nobody can find them: one pair is empty and still snores, a zebra has been invited by mistake, and the pillow fight has feathers of all colours.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripe = getParam(options, paramDefs, 'stripeSize');
    const pyjamaDesigns = getParam(options, paramDefs, 'pyjamaDesigns');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 60);
    const [slideX, slideY, first, stride, hue, turn] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const clothAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const fur: Fur = single ? { base: by(0.8), mark: by(0.08), belly: by(1) } : { base: lerpColor(near(look, 16, 0.62), near(look, 44, 0.68), 0.55), mark: lerpColor(ink, near(look, 20, 0.2), 0.3), belly: lerpColor(pale, '#ffffff', 0.4) };
    const zebra: Fur = { base: lerpColor(pale, '#ffffff', 0.5), mark: single ? by(0.08) : ink, belly: single ? by(0.7) : lerpColor(ink, pale, 0.4) };
    const colors = Array.from({ length: Math.max(5, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.24, 0.5, 0.36][i % 3] : [0.44, 0.56, 0.36][i % 3]));
    const wood = single ? by(0.2) : near(look, 24, 0.3);
    const hop = pick([3, 5], stride);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];

    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const floor = offY + row * HIGH;
      const top = floor - HIGH + 0.2;
      if (top > halfY || floor + 0.25 < -halfY) continue;
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const cells = repeats(shift, WIDE, halfX, WIDE).filter((col) => Math.abs(shift + col * WIDE) < halfX + WIDE);
      const wallOf = (col: number): Cloth => {
        const paint = ring(colors, col * 2 + row * 3);
        const base = lerpColor(paint, bg, single ? 0.5 : 0.62);
        return { base, mark: lerpColor(base, night ? ink : pale, single ? 0.2 : 0.34), design: wrapIndex(col + row + Math.floor(turn * 3), 3), stripe };
      };
      for (const col of cells) {
        // Wallpaper: every room turns its stripes another way
        const x = shift + col * WIDE;
        const wall = wallOf(col);
        const room = (c: Ctx) => c.rect(x - WIDE / 2, top, WIDE, floor - top);
        pen.flat(wall.base, x - WIDE / 2 - 0.01, top, WIDE + 0.02, floor - top);
        pen.clip(room, () => bands(pen, wall.mark, 0.3 * stripe, 0.5, [0, 0.72, Math.PI / 2][wall.design], 1.7, x, (floor + top) / 2));
        pen.box(pale, x + WIDE / 2 - 0.045, top, 0.09, floor - top, 0.01);
      }
      // The floor, with a runner
      pen.box(wood, -halfX - 0.2, floor - 0.12, halfX * 2 + 0.4, 0.34);
      const rug = ring(colors, row + 1);
      pen.flat(rug, -halfX - 0.2, floor - 0.06, halfX * 2 + 0.4, 0.16);
      for (let x = Math.floor(-halfX / 0.4) * 0.4; x < halfX + 0.4; x += 0.4) pen.flat(light(look, rug, 0.5), x, floor - 0.06, 0.2, 0.16);
      for (const col of cells) {
        const x = shift + col * WIDE;
        const [here, flip, tint, design] = rolls(placeAt(row, col), 4);
        const wall = wallOf(col);
        const own = Math.floor(tint * 5);
        const tone = (n: number) => distinct(wall.base, [ring(colors, own + n), ring(colors, own + n + 1), ring(colors, own + n + 2), pale, ink], 70);
        const cloth = (n: number): Cloth => {
          const roll = rolls(clothAt(row, col, n), 2);
          const base = distinct(fur.base, [tone(n), tone(n + 1), ...colors, pale, ink], 72);
          return { base, mark: distinct(base, [pale, light(look, tone(n + 1), 0.4), ink], 110), design: wrapIndex(Math.floor(design * 9) + n * 4 + Math.floor(roll[0] * 2), 9) % pyjamaDesigns, stripe };
        };
        const cover = cloth(5);
        const what = here < guests ? wrapIndex(col + row * hop + Math.floor(first * SCENES.length), SCENES.length) : -1;
        const room: Room = {
          pen, tone, wall, wood, zebra, cover,
          tiger: (n) => ({ cloth: cloth(n), fur, head: (p, face, mood) => tigerHead(p, fur, face, mood) }),
        };
        const centre = [0.62, 0, 0.5, 0.62, 0.3, 0, 0.44, 0.4][Math.max(0, what)];
        const mirrored = flip < 0.5;
        pen.at(x + (what < 0 ? 0 : mirrored ? centre : -centre), floor + 0.04, 1.04, (p) => {
          if (what < 0) bed(p, { ...room, pen: p }, (q) => pillow(q, pale, -0.52, -0.58, 0.9, 0.06), 1.0, 0);
          else SCENES[what]({ ...room, pen: p });
        }, 0, mirrored);
      }
    }
    ctx.restore();
  },
};
