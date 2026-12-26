import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'figureKinds', label: 'Figure Kinds', min: 2, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

const starPath = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
  c.closePath();
};

// ── Stone beings. They sit on y = 0 and are about one unit tall. ─────────

interface Yard {
  look: Look;
  /** Light, middle and dark side of every carved form */
  grey: readonly [string, string, string];
  tea: string;
  china: string;
  accents: readonly string[];
  moss: string;
  biscuit: string;
}

interface Carving {
  kind: number;
  mood: Mood;
  face?: number;
  /** Where the hands are */
  hands: readonly [Dot, Dot];
  wings?: 'folded' | 'wide';
  /** Seen in the hands, drawn at each hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tilt?: number;
  /** Legs hang over the edge */
  dangle?: boolean;
}

/** One form cut from the block: the middle tone, a light side and a dark side */
function cut(pen: Pen, [lit, mid, dark]: Yard['grey'], outline: readonly Dot[], left: readonly Dot[], right: readonly Dot[]) {
  pen.poly(mid, outline);
  if (left.length) pen.facet(lit, ...left);
  if (right.length) pen.facet(dark, ...right);
}

function gargoyleHead(pen: Pen, yard: Yard, kind: number, face: number, mood: Mood) {
  const { grey, look } = yard;
  const [lit, mid, dark] = grey;
  const line = lerpColor(look.ink, dark, 0.1);
  const s = face * 0.24;
  // Horns and ears
  for (const side of [-1, 1]) {
    if (kind === 0) {
      pen.limb(dark, [[side * 0.4, -0.7], [side * 1.0, -1.16], [side * 1.44, -0.6], [side * 1.12, -0.14], [side * 0.96, -0.4]], [0.24, 0.23, 0.19, 0.13, 0.05]);
    } else if (kind === 1) {
      pen.poly(lit, [[side * 0.3, -0.72], [side * 0.62, -1.75], [side * 0.72, -0.6]]);
      pen.poly(mid, [[side * 0.74, -0.34], [side * 1.7, -0.7], [side * 0.86, 0.26]]);
      pen.facet(dark, [side * 0.84, -0.2], [side * 1.44, -0.54], [side * 0.9, 0.1]);
    } else if (kind === 2) pen.poly(side < 0 ? lit : dark, [[side * 0.24, -0.78], [side * 0.9, -1.5], [side * 0.86, -0.4]]);
    else if (kind === 3) {
      pen.poly(mid, [[side * 0.4, -0.7], [side * 1.12, -1.24], [side * 0.98, -0.3]]);
      pen.facet(dark, [side * 0.56, -0.68], [side * 0.98, -1.04], [side * 0.9, -0.48]);
    } else if (kind === 4) pen.poly(side < 0 ? lit : dark, [[side * 0.7, -0.62], [side * 1.34, -0.3], [side * 1.2, 0.62], [side * 0.8, 0.2]]);
    else pen.limb(side < 0 ? lit : mid, [[side * 0.42, -0.66], [side * 0.72, -1.2], [side * 0.42, -1.62]], [0.22, 0.16, 0.05]);
  }
  if (kind === 4) for (const x of [-0.42, 0, 0.42]) pen.poly(dark, [[x - 0.24, -0.66], [x, -1.34 + Math.abs(x) * 0.5], [x + 0.24, -0.66]]);
  const skull: readonly Dot[] = [[-0.52, -0.92], [0.52, -0.92], [0.98, -0.42], [0.9, 0.24], [0.52, 0.92], [-0.52, 0.92], [-0.9, 0.24], [-0.98, -0.42]];
  cut(pen, grey, skull, [[-0.52, -0.92], [0.0, -0.92], [-0.4, -0.3], [-0.98, -0.42]], [[0.98, -0.42], [0.9, 0.24], [0.52, 0.92], [0.44, 0.2], [0.6, -0.3]]);
  // A heavy brow
  const up = mood === 'sour' ? 0.16 : mood === 'smile' || mood === 'laugh' || mood === 'closed' ? -0.1 : 0;
  for (const side of [-1, 1]) {
    const x = s + side * 0.4;
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, mood === 'laugh' ? 0.0 : -0.16, 0.19, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else {
      pen.disc(line, x, -0.1, 0.2, 0.19);
      pen.disc(near(look, 48, 0.86), x + face * 0.05, -0.08, 0.1, 0.11);
    }
    pen.poly(side < 0 ? lit : mid, [[s + side * 0.06, -0.28 + up], [s + side * 0.76, -0.5 - up * 0.4], [s + side * 0.8, -0.3 - up * 0.4], [s + side * 0.08, -0.12 + up]], 0.03);
  }
  // Nose, snout or beak
  if (kind === 2) {
    pen.poly(lit, [[s - 0.3, 0.02], [s + 0.3, 0.02], [s + 0.16, 0.6], [s, 0.94], [s - 0.16, 0.6]]);
    pen.facet(dark, [s, 0.02], [s + 0.3, 0.02], [s + 0.16, 0.6], [s, 0.94]);
  } else if (kind === 3) {
    pen.box(lit, s - 0.36, 0.08, 0.72, 0.42, 0.16);
    for (const side of [-1, 1]) pen.disc(line, s + side * 0.14, 0.29, 0.07, 0.1);
  } else {
    pen.poly(lit, [[s, -0.12], [s + 0.24, 0.32], [s - 0.24, 0.32]]);
    pen.facet(dark, [s, -0.12], [s + 0.24, 0.32], [s, 0.32]);
  }
  if (kind !== 2) {
    if (mood === 'open' || mood === 'blow') {
      pen.poly(line, [[s - 0.34, 0.5], [s + 0.34, 0.5], [s + 0.26, 0.86], [s - 0.26, 0.86]], 0);
      for (const side of [-1, 1]) pen.facet(look.pale, [s + side * 0.3, 0.5], [s + side * 0.12, 0.5], [s + side * 0.2, 0.72]);
    } else {
      const bend = mood === 'sour' ? -0.12 : 0.13;
      pen.curve(line, 0.09, [[s - 0.44, 0.6 - bend * 0.5], [s, 0.6 + bend], [s + 0.44, 0.6 - bend * 0.5]]);
      for (const side of [-1, 1]) pen.poly(look.pale, [[s + side * 0.36, 0.64], [s + side * 0.2, 0.68], [s + side * 0.27, 0.44]], 0.025);
    }
  }
}

function wing(pen: Pen, [lit, mid, dark]: Yard['grey'], side: number, wide: boolean) {
  const at = (x: number, y: number): Dot => [side * x, y];
  if (wide) {
    pen.poly(mid, [at(0.12, -0.52), at(0.5, -1.02), at(1.0, -0.86), at(0.86, -0.62), at(0.94, -0.36), at(0.66, -0.42), at(0.56, -0.16), at(0.36, -0.32), at(0.14, -0.24)]);
    pen.facet(side < 0 ? lit : dark, at(0.14, -0.5), at(0.5, -1.0), at(0.66, -0.42), at(0.4, -0.5));
    for (const [x, y] of [[0.94, -0.36], [0.56, -0.16], [0.98, -0.86]]) pen.line(dark, 0.022, at(0.5, -1.0), at(x, y));
  } else {
    pen.poly(mid, [at(0.1, -0.56), at(0.34, -1.06), at(0.56, -0.7), at(0.6, -0.1), at(0.46, -0.22), at(0.38, -0.06), at(0.26, -0.24)]);
    pen.facet(side < 0 ? lit : dark, at(0.12, -0.56), at(0.34, -1.04), at(0.4, -0.12), at(0.26, -0.24));
    pen.line(dark, 0.022, at(0.34, -1.04), at(0.58, -0.12));
  }
  pen.poly(lit, [at(0.3, -1.04), at(0.36, -1.2), at(0.42, -1.02)]);
}

function gargoyle(pen: Pen, yard: Yard, { kind, mood, face = 0, hands, wings = 'folded', held, tilt = 0, dangle = false }: Carving) {
  const { grey, moss } = yard;
  const [lit, mid, dark] = grey;
  for (const side of [-1, 1]) wing(pen, grey, side, wings === 'wide');
  // The tail ends in an arrow
  pen.limb(dark, [[0.2, -0.06], [0.46, -0.05], [0.6, -0.2]], [0.05, 0.04, 0.025]);
  pen.poly(dark, [[0.55, -0.18], [0.63, -0.36], [0.69, -0.16]]);
  const body: readonly Dot[] = [[-0.17, -0.62], [0.17, -0.62], [0.27, -0.4], [0.27, 0], [-0.27, 0], [-0.27, -0.4]];
  cut(pen, grey, body, [[-0.17, -0.62], [-0.02, -0.62], [-0.12, 0], [-0.27, 0], [-0.27, -0.4]], [[0.17, -0.62], [0.27, -0.4], [0.27, 0], [0.13, 0], [0.12, -0.36]]);
  for (const y of [-0.2, -0.3, -0.4]) pen.line(dark, 0.018, [-0.09, y], [0.1, y]);
  // Knees and claws
  for (const side of [-1, 1]) {
    const tone = side < 0 ? lit : mid;
    if (dangle) {
      pen.poly(tone, [[side * 0.06, -0.14], [side * 0.28, -0.18], [side * 0.34, -0.02], [side * 0.29, 0.24], [side * 0.15, 0.24], [side * 0.12, 0.0]]);
      for (const k of [0, 1, 2]) pen.poly(tone, [[side * (0.12 + k * 0.08), 0.22], [side * (0.15 + k * 0.08), 0.34], [side * (0.2 + k * 0.08), 0.22]]);
    } else {
      pen.poly(tone, [[side * 0.12, -0.04], [side * 0.2, -0.36], [side * 0.38, -0.32], [side * 0.42, -0.04]]);
      pen.facet(dark, [side * 0.12, -0.04], [side * 0.2, -0.34], [side * 0.24, -0.04]);
      for (const k of [0, 1, 2]) pen.poly(tone, [[side * (0.14 + k * 0.1), 0], [side * (0.18 + k * 0.1), -0.1], [side * (0.25 + k * 0.1), 0]]);
    }
  }
  pen.disc(moss, -0.15, -0.6, 0.07, 0.03);
  pen.at(face * 0.03, -0.8, 0.27, (p) => gargoyleHead(p, yard, kind, face, mood), tilt);
  for (const [i, side] of [-1, 1].entries()) {
    const from: Dot = [side * 0.19, -0.54];
    const joint = elbow(from, hands[i], 0.2, 0.19, -side);
    pen.limb(side < 0 ? lit : mid, [from, joint], [0.06, 0.05]);
    pen.limb(side < 0 ? lit : mid, [joint, hands[i]], [0.05, 0.04]);
    const h = held?.[i];
    if (h) pen.at(hands[i][0], hands[i][1], 1, h);
    for (const k of [-1, 0, 1]) pen.limb(side < 0 ? lit : mid, [[hands[i][0] + k * 0.03, hands[i][1]], [hands[i][0] + k * 0.036, hands[i][1] - 0.055]], [0.018, 0.012]);
  }
}

function cup(pen: Pen, yard: Yard, color: string, x = 0, y = 0, size = 1, steam = true) {
  pen.at(x, y, size, (p) => {
    p.ball(yard.china, 0, 0.075, 0.13, 0.025);
    p.arc(yard.china, 0.026, 0.1, -0.01, 0.04, -1.5, 1.6);
    p.form(yard.china, (c) => {
      c.moveTo(-0.1, -0.07);
      c.bezierCurveTo(-0.09, 0.08, 0.09, 0.08, 0.1, -0.07);
      c.closePath();
    });
    p.line(color, 0.03, [-0.08, -0.015], [0.08, -0.015]);
    p.ball(yard.tea, 0, -0.07, 0.098, 0.022);
    if (steam) for (const k of [-0.04, 0.04]) p.curve(withAlpha(yard.china, 0.7), 0.018, [[k, -0.12], [k + 0.025, -0.18], [k - 0.015, -0.24], [k + 0.02, -0.3]]);
  });
}

const biscuit = (pen: Pen, yard: Yard, x: number, y: number, r = 0.06) => {
  pen.ball(yard.biscuit, x, y, r);
  for (const [a, b] of [[-0.4, -0.3], [0.3, -0.4], [0.1, 0.4]]) pen.disc(deep(yard.look, yard.biscuit, 0.45), x + a * r, y + b * r, r * 0.16);
};

function pigeon(pen: Pen, yard: Yard, x: number, y: number, size: number, flip = false, bowed = false) {
  const { look } = yard;
  const blue = near(look, 215, 0.52);
  pen.at(x, y, size, (p) => {
    const red = near(look, 8, 0.56);
    for (const k of [-0.05, 0.08]) p.line(red, 0.035, [k, -0.14], [k, 0]);
    p.blob(blue, [[-0.62, -0.24], [-0.2, -0.46], [0.16, -0.56], [0.32, -0.3], [0.1, -0.1], [-0.24, -0.12]]);
    p.blob(light(look, blue, 0.3), [[-0.46, -0.26], [-0.12, -0.42], [0.08, -0.3], [-0.12, -0.18]]);
    for (const k of [-0.24, -0.12]) p.line(look.ink, 0.04, [k, -0.36], [k - 0.04, -0.2]);
    const [hx, hy] = bowed ? [0.36, -0.52] : [0.26, -0.72];
    p.limb(near(look, 150, 0.46), [[0.16, -0.42], [hx, hy]], [0.15, 0.1]);
    p.ball(blue, hx, hy, 0.14);
    p.poly(near(look, 40, 0.72), [[hx + 0.1, hy - 0.05], [hx + 0.27, hy + 0.03], [hx + 0.1, hy + 0.06]]);
    if (bowed) p.arc(look.ink, 0.035, hx + 0.04, hy - 0.04, 0.04, 0.2, 3);
    else {
      p.disc(near(look, 48, 0.86), hx + 0.04, hy - 0.02, 0.045);
      p.disc(look.ink, hx + 0.05, hy - 0.02, 0.022);
    }
  }, 0, flip);
}

type Bench = (pen: Pen, yard: Yard, k: (n: number) => number, tone: (n: number) => string, guests: number) => void;

/** One bay of the ledge is about two units wide */
const BENCHES: readonly Bench[] = [
  // Pours the tea as he pours the rain
  (pen, yard, k, tone) => {
    pen.at(-0.44, 0, 1, (p) => gargoyle(p, yard, { kind: 0, mood: 'open', face: 0.9, hands: [[-0.26, -0.12], [0.24, -0.14]], wings: 'folded', tilt: 0.12 }), 0);
    pen.stroke(deep(yard.look, yard.tea, 0.4), 0.075, (c) => {
      c.moveTo(-0.34, -0.63);
      c.bezierCurveTo(-0.06, -0.86, 0.17, -0.76, 0.19, -0.42);
    });
    pen.stroke(yard.tea, 0.052, (c) => {
      c.moveTo(-0.34, -0.63);
      c.bezierCurveTo(-0.06, -0.86, 0.17, -0.76, 0.19, -0.42);
    });
    pen.at(0.56, 0, 0.92, (p) => gargoyle(p, yard, { kind: k(2), mood: 'laugh', face: -0.7, hands: [[-0.38, -0.3], [0.28, -0.42]], held: [(h) => cup(h, yard, tone(0), -0.02, -0.03, 1.3, false), (h) => biscuit(h, yard, 0.02, -0.08, 0.075)] }));
    cup(pen, yard, tone(1), 0.1, -0.08, 1);
  },
  // Cards, and both of them have a stone face
  (pen, yard, k, tone) => {
    const { look, china } = yard;
    const hand = (color: string) => (h: Pen) => {
      for (const a of [-0.5, -0.16, 0.18, 0.52]) h.at(0, -0.02, 1, (q) => {
        q.box(china, -0.055, -0.2, 0.11, 0.17, 0.015);
        q.poly(color, [[0, -0.17], [0.03, -0.115], [0, -0.06], [-0.03, -0.115]], 0);
      }, a);
    };
    pen.at(-0.55, 0, 0.98, (p) => gargoyle(p, yard, { kind: k(1), mood: 'smile', face: 0.7, hands: [[-0.08, -0.36], [0.24, -0.36]], held: [null, hand(tone(0))], dangle: true }));
    pen.at(0.55, 0, 0.98, (p) => gargoyle(p, yard, { kind: k(4), mood: 'sour', face: -0.7, hands: [[-0.24, -0.36], [0.08, -0.36]], held: [hand(tone(1)), null], dangle: true }));
    pen.box(yard.grey[1], -0.17, -0.2, 0.34, 0.2, 0.02);
    pen.box(yard.grey[0], -0.22, -0.26, 0.44, 0.07, 0.02);
    for (const [x, a] of [[-0.08, -0.2], [0.05, 0.24]]) pen.at(x, -0.29, 1, (q) => {
      q.box(china, -0.05, -0.03, 0.1, 0.05, 0.01);
      q.disc(near(look, 4, 0.5), 0, -0.005, 0.014);
    }, a);
    biscuit(pen, yard, 0.16, -0.31, 0.05);
  },
  // A pigeon is told off, and it is not the first time
  (pen, yard, k, tone, guests) => {
    pen.at(-0.38, 0, 1.04, (p) => gargoyle(p, yard, { kind: k(3), mood: 'sour', face: 0.8, hands: [[-0.3, -0.24], [0.4, -0.56]], wings: 'wide', held: [null, (h) => h.limb(yard.grey[1], [[0, 0], [0.05, -0.14]], [0.024, 0.016])], tilt: 0.1 }));
    pigeon(pen, yard, 0.42, 0, 0.62, true, true);
    biscuit(pen, yard, 0.24, -0.05, 0.05);
    if (guests > 0.35) {
      pigeon(pen, yard, 0.78, 0, 0.5, true);
      pigeon(pen, yard, 1.02, 0, 0.44, true);
    }
    cup(pen, yard, tone(1), -0.94, -0.08, 0.9);
  },
  // The smallest one practises in front of a puddle
  (pen, yard, k, tone) => {
    const water = lerpColor(near(yard.look, 205, 0.6), yard.look.pale, 0.2);
    pen.ball(water, -0.14, 0.1, 0.5, 0.075);
    pen.clip((c) => c.ellipse(-0.14, 0.1, 0.5, 0.075, 0, 0, TAU), () => pen.at(-0.14, 0.02, 1, (p) => {
      p.ctx.scale(1, -0.34);
      p.at(0, 0, 0.6, (q) => gargoyle(q, yard, { kind: 1, mood: 'open', hands: [[-0.36, -0.86], [0.36, -0.86]], wings: 'wide' }));
      p.flat(withAlpha(water, 0.45), -1, -1, 2, 2);
    }));
    pen.at(-0.14, 0.02, 0.64, (p) => gargoyle(p, yard, { kind: 1, mood: 'open', hands: [[-0.36, -0.86], [0.36, -0.86]], wings: 'wide' }));
    // Mother is a little proud
    pen.at(0.68, 0, 0.98, (p) => gargoyle(p, yard, { kind: k(0), mood: 'closed', face: -0.6, hands: [[-0.14, -0.44], [0.16, -0.4]], held: [(h) => cup(h, yard, tone(0), 0.02, -0.05, 1.1), null] }));
  },
  // Three plates of biscuits on one stand, and nobody is watching
  (pen, yard, k, tone) => {
    const { china } = yard;
    pen.at(-0.52, 0, 1, (p) => gargoyle(p, yard, { kind: k(5), mood: 'laugh', face: 0.6, hands: [[-0.2, -0.34], [0.42, -0.5]], held: [(h) => cup(h, yard, tone(1), 0, -0.05, 1), (h) => biscuit(h, yard, 0.02, -0.07, 0.07)] }));
    pen.line(china, 0.03, [0.2, 0], [0.2, -0.72]);
    for (const [y, w] of [[-0.06, 0.27], [-0.3, 0.2], [-0.52, 0.13]]) {
      for (let i = 0; i < Math.round(w * 16); i++) biscuit(pen, yard, 0.2 - w * 0.76 + (i * w * 1.52) / Math.max(1, Math.round(w * 16) - 1), y - 0.055, 0.052);
      pen.ball(china, 0.2, y, w, 0.032);
      pen.line(tone(0), 0.018, [0.2 - w * 0.8, y + 0.012], [0.2 + w * 0.8, y + 0.012]);
    }
    pen.ball(china, 0.2, -0.75, 0.035);
    pen.at(0.8, 0, 0.8, (p) => gargoyle(p, yard, { kind: k(2), mood: 'closed', face: 0, hands: [[-0.08, -0.36], [0.1, -0.36]], dangle: true, tilt: 0.22 }));
  },
  // A big pot, a small table cloth, and a cake with one candle for nine hundred years
  (pen, yard, k, tone) => {
    const { look, china } = yard;
    pen.at(0.56, 0, 1.02, (p) => gargoyle(p, yard, { kind: k(4), mood: 'blow', face: -0.8, hands: [[-0.28, -0.2], [0.2, -0.3]], wings: 'wide', tilt: -0.1 }));
    pen.at(-0.72, 0, 0.94, (p) => gargoyle(p, yard, { kind: k(1), mood: 'laugh', face: 0.7, hands: [[-0.3, -0.7], [0.32, -0.66]] }));
    pen.box(tone(0), -0.28, -0.2, 0.5, 0.2, 0.02);
    for (let i = 0; i < 5; i++) pen.disc(china, -0.23 + i * 0.1, -0.04, 0.026);
    pen.box(yard.biscuit, -0.2, -0.36, 0.34, 0.16, 0.02);
    pen.form(china, (c) => {
      c.moveTo(-0.22, -0.38);
      c.lineTo(0.16, -0.38);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.11 - i * 0.095, -0.24, 0.065 - i * 0.095, -0.32);
      c.closePath();
    });
    pen.box(near(look, 4, 0.52), -0.045, -0.53, 0.03, 0.15, 0.008);
    pen.poly(near(look, 46, 0.84), [[-0.06, -0.55], [-0.035, -0.66], [0, -0.55]], 0.006);
  },
];

/** A pointed window with stone tracery; (0, 0) is the middle of the sill */
function tracery(pen: Pen, frame: string, glass: readonly string[], w: number, h: number, kind: number) {
  const { look } = pen;
  const pointed = (c: Ctx, half: number, top: number, spring: number) => {
    c.moveTo(-half, 0);
    c.lineTo(-half, -spring);
    c.quadraticCurveTo(-half, -top + (top - spring) * 0.24, 0, -top);
    c.quadraticCurveTo(half, -top + (top - spring) * 0.24, half, -spring);
    c.lineTo(half, 0);
    c.closePath();
  };
  pen.form(frame, (c) => pointed(c, w + 0.09, h + 0.13, h * 0.52));
  const pane = (c: Ctx) => pointed(c, w, h, h * 0.52);
  pen.form(glass[0], pane);
  pen.clip(pane, () => {
    // Panes in bold blocks
    const n = 4;
    for (let j = 0; j < 7; j++) for (let i = 0; i < n; i++) {
      const color = glass[wrapIndex(i * 3 + j * 2 + kind, glass.length)];
      pen.flat(color, -w + (i * 2 * w) / n, -h + (j * h) / 7, (2 * w) / n + 0.01, h / 7 + 0.01);
    }
    for (let j = 1; j < 5; j++) pen.line(withAlpha(look.ink, 0.35), 0.012, [-w, -h * 0.13 * j], [w, -h * 0.13 * j]);
    const bar = 0.05;
    pen.line(frame, bar, [0, 0], [0, -h * 0.56]);
    for (const side of [-1, 1]) {
      pen.stroke(frame, bar, (c) => {
        c.moveTo(0, -h * 0.4);
        c.quadraticCurveTo(side * w * 0.06, -h * 0.58, side * w * 0.5, -h * 0.64);
        c.quadraticCurveTo(side * w * 0.94, -h * 0.58, side * w, -h * 0.4);
      });
    }
    pen.disc(glass[wrapIndex(kind + 1, glass.length)], 0, -h * 0.76, w * 0.34);
    if (kind % 2) for (let i = 0; i < 4; i++) pen.arc(frame, bar * 0.8, ...polar(w * 0.16, i * 1.571 + 0.785, 0, -h * 0.76), w * 0.17, 0, TAU);
    else for (let i = 0; i < 6; i++) pen.line(frame, bar * 0.6, [0, -h * 0.76], polar(w * 0.34, i * 1.047, 0, -h * 0.76));
    pen.arc(frame, bar, 0, -h * 0.76, w * 0.36, 0, TAU);
  });
}

const BAY = 2.24;
const HIGH = 2.06;
const GAP = 1.3;
const BAYS = 3;

// scheme-mode: semantic — bg tints the walls, foregrounds glass, cups and cards, the stone beings stay grey
export const gargoyleTeaBreak: PatternGenerator = {
  name: 'gargoyle-tea-break',
  displayName: 'Gargoyle Tea Break',
  description:
    'When it does not rain the gargoyles have a break: one pours tea out of his mouth as usual, two play cards, a pigeon is told off, and the smallest practises being terrible in front of a puddle.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const figureKinds = getParam(options, paramDefs, 'figureKinds');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 62) * stoneSize;
    const [slideX, slideY, first, stride, hue, firstKind] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const accents = Array.from({ length: Math.max(4, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.3, 0.6, 0.45][i % 3] : 0.54));
    const cool = (level: number) => (single ? by(level) : lerpColor(by(level), near(look, 215, level), 0.22));
    const yard: Yard = {
      look,
      grey: night ? [cool(0.78), cool(0.6), cool(0.42)] : [cool(0.72), cool(0.54), cool(0.36)],
      tea: single ? by(0.24) : near(look, 24, 0.5),
      china: lerpColor(pale, '#ffffff', 0.4),
      accents,
      moss: single ? by(0.44) : near(look, 120, 0.46),
      biscuit: single ? by(0.7) : near(look, 36, 0.7),
    };
    const sky = single ? by(night ? 0.12 : 0.34) : lerpColor(near(look, 260, night ? 0.24 : 0.42), bg, night ? 0.3 : 0.05);
    const sand = (n: number) => {
      const base = single ? by(night ? 0.24 : 0.88) : night ? lerpColor(near(look, 30, 0.3), bg, 0.35) : lerpColor(near(look, 38, 0.82), pale, 0.5);
      return wrapIndex(n, 2) ? lerpColor(base, single ? ink : near(look, 14, night ? 0.3 : 0.6), 0.2) : base;
    };
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const span = BAY * BAYS + GAP;
    const left = (slideX - 0.5) * span;
    const hop = pick([1, 2, 5], stride);
    for (const house of repeats(left, span, halfX, span)) {
      const x0 = left + house * span;
      const wall = sand(house);
      const trim = night ? lerpColor(wall, pale, 0.24) : lerpColor(wall, '#ffffff', 0.4);
      const groove = lerpColor(wall, ink, 0.18);
      const drop = (slideY - 0.5) * HIGH + wrapIndex(house, 2) * HIGH * 0.5;
      // Between two houses: the evening sky, a big moon now and then, and flying arches
      const g0 = x0 - GAP;
      if (g0 < halfX + 1 && x0 > -halfX - 1) for (const row of repeats(drop, HIGH, halfY, HIGH)) {
        const y = drop + row * HIGH;
        const [a, b, c, d] = rolls(skyAt(house, row), 4);
        if (wrapIndex(row, 2)) pen.disc(near(look, 48, 0.88), g0 + GAP * 0.5, y - HIGH * 0.42, 0.34);
        else for (const [u, v] of [[a, b], [c, d], [b, c]]) pen.form(near(look, 48, 0.88), (q) => starPath(q, g0 + 0.15 + u * (GAP - 0.3), y - 0.7 - v, 0.05, 4, 0.3), 0);
        pen.stroke(lerpColor(wall, ink, 0.55), 0.2, (q) => {
          q.moveTo(g0 - 0.1, y - 0.1);
          q.quadraticCurveTo(g0 + GAP * 0.5, y - 0.52, x0 + 0.1, y - 0.1);
        });
        pen.stroke(trim, 0.15, (q) => {
          q.moveTo(g0 - 0.1, y - 0.1);
          q.quadraticCurveTo(g0 + GAP * 0.5, y - 0.52, x0 + 0.1, y - 0.1);
        });
        if (a < visitors) pigeon(pen, yard, g0 + GAP * 0.5, y - 0.38, 0.5, b < 0.5);
      }
      if (x0 > halfX + 0.2 || x0 + BAY * BAYS < -halfX - 0.2) continue;
      pen.box(wall, x0, -halfY - 0.3, BAY * BAYS, halfY * 2 + 0.6);
      const floors = repeats(drop, HIGH, halfY, HIGH);
      for (const row of floors) {
        const y = drop + row * HIGH;
        if (y - HIGH > halfY || y + 0.5 < -halfY) continue;
        // Courses of stone
        for (let j = 0; j < 7; j++) {
          const v = y - HIGH + 0.36 + j * 0.27;
          pen.line(groove, 0.013, [x0, v], [x0 + BAY * BAYS, v]);
          for (let i = 0; i < BAYS * 5; i++) pen.line(groove, 0.013, [x0 + (i + (j % 2) * 0.5) * 0.448, v], [x0 + (i + (j % 2) * 0.5) * 0.448, v + 0.27]);
        }
        for (let bay = 0; bay < BAYS; bay++) {
          const x = x0 + (bay + 0.5) * BAY;
          if (Math.abs(x) > halfX + 1.4) continue;
          const [turn] = rolls(placeAt(house, row, bay), 1);
          const glass = [0, 1, 2, 3].map((i) => {
            const color = ring(accents, i + bay + house + row * 2);
            return turn < 0.62 ? (single ? by([0.94, 0.8, 0.9, 0.7][i]) : lerpColor(near(look, 46, 0.86), toned(look, color, 0.7), i === 0 ? 0.15 : 0.62)) : single ? by([0.3, 0.4, 0.24, 0.36][i]) : lerpColor(toned(look, color, 0.4), sky, 0.35);
          });
          pen.at(x, y - 0.24, 1, (p) => tracery(p, trim, glass, 0.6, 1.4, bay + Math.abs(row)));
        }
        // Pillars with small spires between the windows
        for (let bay = 0; bay <= BAYS; bay++) {
          const x = x0 + bay * BAY;
          pen.box(trim, x - 0.13, y - HIGH * 0.72, 0.26, HIGH * 0.72);
          pen.flat(groove, x + 0.05, y - HIGH * 0.72, 0.08, HIGH * 0.72);
          pen.poly(trim, [[x - 0.18, y - HIGH * 0.71], [x, y - HIGH * 0.9], [x + 0.18, y - HIGH * 0.71]]);
          pen.ball(trim, x, y - HIGH * 0.91, 0.045);
        }
        // The ledge, with small arches under it
        pen.flat(lerpColor(wall, ink, 0.32), x0 - 0.06, y + 0.12, BAY * BAYS + 0.12, 0.2);
        for (let i = 0; i < BAYS * 7; i++) {
          const x = x0 + (i + 0.5) * (BAY / 7);
          pen.form(trim, (q) => {
            q.moveTo(x - 0.16, y + 0.12);
            q.lineTo(x + 0.16, y + 0.12);
            q.lineTo(x + 0.16, y + 0.2);
            q.arc(x + 0.16, y + 0.32, 0.12, -Math.PI / 2, Math.PI, true);
            q.lineTo(x - 0.04, y + 0.32);
            q.arc(x - 0.16, y + 0.32, 0.12, 0, -Math.PI / 2, true);
            q.closePath();
          }, 0.007);
        }
        pen.box(trim, x0 - 0.14, y - 0.02, BAY * BAYS + 0.28, 0.16, 0.02);
        for (let i = 0; i < BAYS * 2; i++) {
          const [mx, wide] = rolls(placeAt(house, row, 20 + i), 2);
          pen.blob(yard.moss, [[x0 + (i + mx) * 1.1 - 0.12 - wide * 0.14, y - 0.02], [x0 + (i + mx) * 1.1, y - 0.045], [x0 + (i + mx) * 1.1 + 0.14 + wide * 0.1, y - 0.02], [x0 + (i + mx) * 1.1 + 0.06, y + 0.1 + wide * 0.08], [x0 + (i + mx) * 1.1 - 0.04, y + 0.05]], 0);
        }
      }
      for (const row of floors) {
        const y = drop + row * HIGH;
        if (y - 1.4 > halfY || y + 0.5 < -halfY) continue;
        for (let bay = 0; bay < BAYS; bay++) {
          const x = x0 + (bay + 0.5) * BAY;
          if (Math.abs(x) > halfX + 1.4) continue;
          const [flip, tint, guests] = rolls(placeAt(house, row, 10 + bay), 3);
          const serial = house * BAYS + bay + row * (2 + hop) + Math.floor(first * BENCHES.length);
          const kindOf = (n: number) => wrapIndex(n + bay + row + house + Math.floor(firstKind * 6), figureKinds);
          pen.at(x, y - 0.01, 0.9, (p) => ring(BENCHES, serial)(p, yard, kindOf, (n) => ring(accents, Math.floor(tint * 7) + n), guests < visitors ? 1 : 0), 0, flip < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
