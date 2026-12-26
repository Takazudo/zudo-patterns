import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coats', label: 'Coats', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'mischief', label: 'Mischief', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'bear' | 'rabbit' | 'frog' | 'pig' | 'fox' | 'duck' | 'penguin';

interface Coat {
  fur: string;
  belly: string;
  mark: string;
}

/** The head of an animal with a radius of one. It looks to us, or a little to one side. */
function drawBeast(pen: Pen, beast: Beast, { fur, belly, mark }: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawBeast(other, beast, { fur, belly, mark }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const dx = face * 0.22;
  const pink = lerpColor(near(look, 355, 0.6), look.pale, 0.2);
  const bill = near(look, 32, 0.66);
  const eyes = (x: number, y: number, r = 0.12, base = fur) => {
    const feature = distinct(base, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, dx + side * x, y, r * 1.25, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, dx + side * x, y, r, r * 1.25);
    }
  };
  const snout = (y: number, rx: number, ry: number, nose: string, base = belly) => {
    pen.disc(base, dx * 1.7, y, rx, ry);
    pen.disc(nose, dx * 2, y - ry * 0.5, rx * 0.36, ry * 0.34);
    const feature = distinct(base, [look.ink, look.pale], 90);
    if (mood === 'open') pen.disc(feature, dx * 1.9, y + ry * 0.42, 0.13, 0.17);
    else for (const side of [-1, 1]) pen.arc(feature, 0.08, dx * 1.9 + side * 0.15, y + ry * 0.1, 0.15, 0.1, Math.PI - 0.1);
  };
  if (beast === 'mouse') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.86 - dx, -0.72, 0.6);
      pen.disc(pink, side * 0.86 - dx, -0.7, 0.38);
    }
    pen.blob(fur, [[0, -0.94], [0.86, -0.5], [0.92, 0.2], [0.5, 0.78], [dx * 2, 0.98], [-0.5, 0.78], [-0.92, 0.2], [-0.86, -0.5]]);
    eyes(0.38, -0.1);
    snout(0.46, 0.4, 0.32, pink);
  } else if (beast === 'cat' || beast === 'fox') {
    for (const side of [-1, 1]) {
      pen.poly(fur, [[side * 0.95, 0], [side * 0.92, -1.42], [side * 0.18, -0.8]]);
      pen.facet(beast === 'fox' ? mark : pink, [side * 0.82, -0.6], [side * 0.8, -1.12], [side * 0.42, -0.8]);
    }
    if (beast === 'fox') {
      pen.blob(fur, [[0, -0.92], [0.8, -0.6], [1.12, 0.12], [0.5, 0.62], [dx * 2, 1.02], [-0.5, 0.62], [-1.12, 0.12], [-0.8, -0.6]]);
      for (const side of [-1, 1]) pen.facet(belly, [side * 1.02, 0.14], [dx * 2, 0.96], [dx, 0.24]);
    } else {
      pen.ball(fur, 0, 0, 1.05, 0.93);
      for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.11, [x + dx * 0.5, -0.84], [x * 0.8 + dx * 0.6, -0.5]);
    }
    eyes(0.42, -0.08);
    if (beast === 'cat') {
      snout(0.38, 0.4, 0.27, pink);
      for (const side of [-1, 1]) for (const k of [0, 1]) pen.line(mark, 0.045, [side * 0.55 + dx, 0.34 + k * 0.14], [side * 1.25 + dx, 0.24 + k * 0.28]);
    } else pen.disc(look.ink, dx * 2, 0.86, 0.17, 0.13);
  } else if (beast === 'dog') {
    pen.ball(fur, 0, 0, 0.94, 0.98);
    pen.disc(belly, dx * 1.2, -0.42, 0.2, 0.5);
    eyes(0.4, -0.12);
    snout(0.42, 0.5, 0.4, look.ink);
    for (const side of [-1, 1]) pen.blob(mark, [[side * 0.55, -0.92], [side * 1.12, -0.7], [side * 1.3, 0.2], [side * 1.05, 0.62], [side * 0.8, 0.1]]);
  } else if (beast === 'bear') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.74, -0.74, 0.36);
      pen.disc(belly, side * 0.74, -0.72, 0.19);
    }
    pen.ball(fur, 0, 0, 1.02, 0.96);
    eyes(0.4, -0.14);
    snout(0.34, 0.44, 0.35, look.ink);
  } else if (beast === 'rabbit') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.42 - dx, -1.5, 0.29, 0.86, side * 0.16);
      pen.disc(pink, side * 0.42 - dx, -1.46, 0.13, 0.6, side * 0.16);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    eyes(0.4, -0.1);
    snout(0.38, 0.38, 0.28, pink);
  } else if (beast === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.56 + dx * 0.6, -0.68, 0.4);
    pen.ball(fur, 0, 0.06, 1.12, 0.84);
    pen.disc(belly, dx, 0.52, 0.76, 0.32);
    const feature = distinct(fur, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      const x = side * 0.56 + dx;
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, -0.68, 0.18, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, x, -0.7, 0.15, 0.18);
    }
    if (mood === 'open') pen.disc(feature, dx, 0.3, 0.2, 0.17);
    else pen.arc(feature, 0.1, dx, -0.12, 0.6, 0.18 * Math.PI, 0.82 * Math.PI);
  } else if (beast === 'pig') {
    for (const side of [-1, 1]) pen.poly(fur, [[side * 0.94, -0.3], [side * 1, -1.14], [side * 0.26, -0.84]]);
    pen.ball(fur, 0, 0, 1.03, 0.94);
    eyes(0.46, -0.16);
    pen.ball(lerpColor(fur, mark, 0.3), dx * 1.8, 0.28, 0.4, 0.29);
    for (const side of [-1, 1]) pen.disc(mark, dx * 1.8 + side * 0.15, 0.28, 0.07, 0.1);
    pen.arc(mark, 0.08, dx * 1.8, 0.5, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (beast === 'duck') {
    pen.ball(fur, 0, 0, 0.92, 0.95);
    pen.curve(fur, 0.14, [[0, -0.9], [-0.1, -1.24], [-0.36, -1.3]]);
    eyes(0.4, -0.18);
    pen.ball(bill, dx * 2, 0.3, 0.5, 0.24);
    pen.arc(lerpColor(bill, look.ink, 0.5), 0.07, dx * 2, 0.08, 0.42, 0.22 * Math.PI, 0.78 * Math.PI);
  } else {
    pen.ball(fur, 0, 0, 0.96, 0.98);
    for (const side of [-1, 1]) pen.disc(belly, dx + side * 0.34, 0.1, 0.42, 0.56);
    eyes(0.36, -0.02, 0.12, belly);
    pen.poly(bill, [[dx * 1.6 - 0.24, 0.24], [dx * 1.6 + 0.24, 0.24], [dx * 2.4, 0.66]], 0.05);
  }
}

// ── The tiling ─────────

/** From dog to dog, from row to row, and how far each row is shifted */
const WIDE = 1.5;
const HIGH = 0.98;
const SHIFT = 0.34;

/**
 * One dog and one bone fill the plane. Every edge is drawn once and used twice: the back of a dog is the front of the next one,
 * the soles and the lower side of the bone are the back and the head of the dog in the row below.
 */
const HEEL: Dot = [0.42, 0];
const TOE: Dot = [-0.5, 0];
const TIP: Dot = [0.7, 0];
const moved = (points: readonly Dot[], x: number, y: number) => points.map(([px, py]): Dot => [px + x, py + y]);
const FRONT: readonly Dot[] = [[HEEL[0] + SHIFT, -HIGH], [0.87, -0.95], [0.88, -0.86], [0.8, -0.78], [0.66, -0.79], [0.52, -0.8], [0.5, -0.72], [0.58, -0.64], [0.62, -0.45], [0.58, -0.25], [0.62, -0.1], [0.71, -0.07], TIP];
const SOLE: readonly Dot[] = [TIP, [0.6, 0.02], [0.5, 0.02], HEEL];
const BONE_TOP: readonly Dot[] = [HEEL, [0.44, -0.1], [0.36, -0.2], [0.44, -0.31], [0.38, -0.42], [0.26, -0.43], [0.15, -0.3], [-0.04, -0.27], [-0.23, -0.3], [-0.34, -0.43], [-0.46, -0.42], [-0.52, -0.31], [-0.44, -0.2], [-0.52, -0.1], TOE];
const HIND_SOLE: readonly Dot[] = [TOE, [-0.6, 0.02], [-0.7, 0.02], [TIP[0] - WIDE, 0]];
const BONE_LOW: readonly Dot[] = [TOE, [-0.45, 0.05], [-0.33, 0.03], [-0.23, -0.11], [-0.04, -0.15], [0.15, -0.11], [0.25, 0.03], [0.36, 0.06], HEEL];
const turnedBack = (points: readonly Dot[]) => [...points].reverse();
const DOG: readonly (readonly Dot[])[] = [
  FRONT, SOLE, BONE_TOP, HIND_SOLE,
  turnedBack(moved(FRONT, -WIDE, 0)), turnedBack(moved(SOLE, SHIFT - WIDE, -HIGH)), turnedBack(moved(HIND_SOLE, SHIFT, -HIGH)), moved(BONE_LOW, SHIFT, -HIGH),
];
const BONE: readonly (readonly Dot[])[] = [BONE_TOP, BONE_LOW];

/** Smooth along each edge, with corners where three tiles meet */
function traceEdges(ctx: Ctx, edges: readonly (readonly Dot[])[]) {
  ctx.moveTo(...edges[0][0]);
  for (const points of edges) for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, ...c);
  }
  ctx.closePath();
}

// ── Dogs ─────────

type Mind = 'content' | 'hungry' | 'asleep' | 'amazed' | 'guard' | 'poodle' | 'cat' | 'proud';

interface Fur {
  base: string;
  mark: string;
  soft: string;
}

/** Fine curls or tufts in rows */
function tufts(pen: Pen, color: string, width: number, draw: (c: Ctx, x: number, y: number) => void) {
  pen.stroke(color, width, (c) => {
    for (let j = 0; j < 9; j++) for (let i = 0; i < 13; i++) draw(c, -0.98 + i * 0.13 + (j % 2) * 0.065, -1.02 + j * 0.13);
  });
}

const COATS: readonly ((pen: Pen, fur: Fur) => void)[] = [
  // One large patch on the back
  (pen, { mark }) => {
    pen.blob(mark, [[-0.7, -1.1], [-0.05, -1.1], [-0.12, -0.72], [-0.36, -0.55], [-0.62, -0.7]], 0);
    pen.disc(mark, 0.42, -0.98, 0.13, 0.12);
  },
  // Many spots
  (pen, { mark }) => {
    for (const [x, y, r] of [[-0.72, -0.8, 0.06], [-0.52, -0.9, 0.05], [-0.58, -0.62, 0.075], [-0.34, -0.78, 0.07], [-0.3, -0.56, 0.05], [-0.1, -0.88, 0.05], [-0.1, -0.64, 0.06], [-0.76, -0.45, 0.055], [-0.62, -0.3, 0.045], [-0.72, -0.14, 0.04], [0.5, -0.5, 0.05], [0.5, -0.28, 0.04], [0.56, -0.12, 0.035], [0.12, -0.52, 0.05], [0.28, -0.6, 0.04], [0.62, -0.88, 0.022], [0.68, -0.84, 0.018]]) pen.disc(mark, x, y, r, r * 0.86, x * 3);
  },
  // Dark above, light below, with a light eyebrow
  (pen, { mark, soft }) => {
    pen.blob(mark, [[-1.1, -1.1], [0.2, -1.2], [0.9, -1.1], [0.6, -0.92], [0.44, -0.9], [0.22, -0.56], [-0.2, -0.52], [-0.5, -0.56], [-0.72, -0.4], [-1.1, -0.5]], 0);
    pen.disc(soft, 0.46, -1.05, 0.045, 0.028, 0.4);
  },
  // Tiger stripes
  (pen, { mark }) => {
    for (let i = 0; i < 7; i++) pen.curve(mark, 0.05, [[-0.72 + i * 0.13, -1.05], [-0.78 + i * 0.13, -0.86], [-0.7 + i * 0.13, -0.68 + (i % 2) * 0.06]]);
    for (const y of [-0.4, -0.26, -0.12]) for (const x of [-0.76, 0.46]) pen.line(mark, 0.04, [x, y], [x + 0.16, y + 0.03]);
  },
  // Long hair
  (pen, { mark }) => tufts(pen, mark, 0.018, (c, x, y) => {
    c.moveTo(x, y);
    c.quadraticCurveTo(x - 0.03, y + 0.07, x + 0.02, y + 0.12);
  }),
  // White socks, a white shirt front and a blaze
  (pen, { soft }) => {
    pen.flat(soft, -1, -0.16, 2, 0.3);
    pen.blob(soft, [[0.4, -0.66], [0.7, -0.7], [0.68, -0.4], [0.5, -0.36]], 0);
    pen.blob(soft, [[0.5, -1.2], [0.6, -1.02], [0.96, -1], [0.95, -0.74], [0.56, -0.82], [0.46, -0.98]], 0);
  },
  // A knitted pullover
  (pen, { mark, soft }) => {
    pen.poly(mark, [[-0.62, -1.15], [0.06, -1.15], [0.16, -0.7], [0.5, -0.6], [0.34, -0.3], [-0.6, -0.3]], 0);
    for (let k = 0; k < 4; k++) {
      const points: Dot[] = [];
      for (let i = 0; i <= 14; i++) points.push([-0.62 + i * 0.065, -0.98 + k * 0.15 + (i % 2) * 0.05]);
      pen.line(soft, 0.03, ...points);
    }
  },
  // Mottled like a pebble
  (pen, { mark, soft }) => {
    for (const [x, y, rx, ry, k] of [[-0.6, -0.84, 0.17, 0.11, 0], [-0.22, -0.7, 0.13, 0.15, 1], [-0.68, -0.44, 0.1, 0.14, 1], [0.08, -0.9, 0.09, 0.07, 0], [0.54, -0.42, 0.1, 0.14, 0], [-0.42, -0.56, 0.08, 0.06, 0], [0.62, -0.92, 0.1, 0.06, 1]]) pen.disc(k ? soft : mark, x, y, rx, ry, x * 2);
  },
];

function drawDog(pen: Pen, fur: Fur, coat: number, mind: Mind, collar: string, extra: number) {
  const { look } = pen;
  const { ink, pale } = look;
  const { base, mark, soft } = fur;
  const blaze = coat === 5 && mind !== 'poodle';
  const outline = (c: Ctx) => traceEdges(c, DOG);
  pen.form(base, outline, 0);
  const line = deep(look, base, 0.6);
  pen.clip(outline, () => {
    if (mind === 'cat') COATS[3](pen, fur);
    else if (mind === 'poodle') tufts(pen, mark, 0.022, (c, x, y) => {
      c.moveTo(x + 0.045, y);
      c.arc(x, y, 0.045, 0, 4.4);
    });
    else if (coat >= 0) COATS[coat](pen, fur);
    // Belly in the shade, thighs and toes
    pen.curve(line, 0.02, [[-0.47, -0.44], [-0.42, -0.6], [-0.56, -0.74], [-0.72, -0.72]]);
    pen.curve(line, 0.02, [[0.39, -0.43], [0.34, -0.53], [0.4, -0.62]]);
    for (const x of [-0.6, -0.54, 0.58, 0.64]) pen.line(line, 0.017, [x, 0.02], [x, -0.045]);
    // The collar
    const band: Dot[] = [[0, -0.97], [0.08, -0.78], [0.24, -0.66], [0.6, -0.64]];
    pen.curve(line, 0.085, band);
    pen.curve(collar, 0.062, band);
    pen.ball(near(look, 46, 0.76), 0.3, -0.6, 0.045, 0.045, 0, 0.012);
    if (mind === 'guard') {
      // He has drawn a line about himself
      pen.ctx.setLineDash([0.07, 0.05]);
      pen.stroke(withAlpha(distinct(base, [pale, ink], 120), 0.95), 0.1, outline);
      pen.ctx.setLineDash([]);
    }
  });
  if (mind === 'cat') {
    // Ears that no dog has, whiskers, and an eye that knows
    for (const x of [0.17, 0.4]) {
      pen.poly(base, [[x - 0.085, -0.98], [x + 0.005, -1.115], [x + 0.095, -0.98]], 0.016);
      pen.facet(near(look, 350, 0.66), [x - 0.035, -0.99], [x + 0.005, -1.06], [x + 0.045, -0.99]);
    }
    pen.ball(near(look, 90, 0.8), 0.46, -0.91, 0.058, 0.044, 0, 0.014);
    pen.disc(ink, 0.47, -0.91, 0.015, 0.04);
    pen.disc(near(look, 350, 0.56), 0.84, -0.92, 0.035, 0.028);
    pen.curve(line, 0.018, [[0.82, -0.87], [0.74, -0.84], [0.66, -0.86]]);
    for (const k of [-1, 0, 1]) pen.line(distinct(base, [pale, ink], 80), 0.01, [0.68, -0.88 + k * 0.018], [0.5, -0.83 + k * 0.045]);
    return;
  }
  // The ear hangs over the collar
  const earColor = blaze ? lerpColor(base, ink, 0.25) : distinct(base, [mark, deep(look, base, 0.4)], 40);
  if (mind === 'poodle') {
    for (const [x, y, r] of [[0.2, -0.84, 0.09], [0.13, -0.74, 0.09], [0.24, -0.71, 0.085], [0.24, -0.98, 0.08], [0.34, -1.03, 0.07]]) pen.ball(earColor, x, y, r, r, 0, 0.014);
    for (const side of [-1, 1]) pen.poly(near(look, 340, 0.6), [[0.27, -0.92], [0.27 + side * 0.09, -0.97], [0.27 + side * 0.09, -0.87]], 0.012);
  } else if (extra % 3 === 2) pen.poly(earColor, [[0.12, -0.99], [0.3, -1.05], [0.34, -0.86], [0.24, -0.78]], 0.018);
  else pen.blob(earColor, [[0.22, -1.05], [0.32, -0.98], [0.33, -0.8], [0.25, extra % 3 ? -0.62 : -0.7], [0.14, extra % 3 ? -0.64 : -0.72], [0.1, -0.86], [0.13, -0.99]], 0.018);
  const face = distinct(blaze ? soft : base, [ink, pale], 100);
  pen.disc(face, 0.845, -0.915, 0.042, 0.036, 0.2);
  pen.disc(withAlpha(pale, 0.7), 0.835, -0.93, 0.012, 0.008);
  if (mind === 'asleep') {
    pen.arc(face, 0.02, 0.47, -0.96, 0.045, 0.1, Math.PI - 0.1);
    pen.curve(face, 0.018, [[0.82, -0.85], [0.74, -0.835], [0.64, -0.85]]);
  } else if (mind === 'amazed') {
    for (const [x, r] of [[0.42, 0.075], [0.55, 0.06]]) {
      pen.ball(pale, x, -0.985, r, r * 1.05, 0, 0.015);
      pen.disc(ink, x + 0.01, -1.01, r * 0.42);
    }
    pen.disc(ink, 0.72, -0.835, 0.045, 0.032);
  } else {
    const [x, y] = [0.46, -0.96];
    if (mind === 'proud') pen.arc(face, 0.022, x, y, 0.045, Math.PI + 0.1, TAU - 0.1);
    else {
      pen.ball(pale, x, y, 0.05, 0.052, 0, 0.01);
      pen.disc(ink, x + 0.012, mind === 'hungry' ? y - 0.016 : y + 0.004, 0.032, 0.036);
      pen.disc(pale, x + 0.02, y - 0.014, 0.01);
    }
    pen.line(face, 0.02, [x - 0.05, y - (mind === 'guard' ? 0.1 : 0.075)], [x + 0.05, y - (mind === 'guard' ? 0.06 : 0.085)]);
    pen.curve(face, 0.018, [[0.82, -0.85], [0.74, -0.83], [0.64, -0.845], [0.6, -0.875]]);
    if (mind === 'hungry') pen.form(near(look, 350, 0.62), (c) => {
      c.moveTo(0.66, -0.842);
      c.lineTo(0.74, -0.835);
      c.quadraticCurveTo(0.76, -0.75, 0.7, -0.74);
      c.quadraticCurveTo(0.65, -0.75, 0.66, -0.842);
    }, 0.012);
  }
}

function drawBone(pen: Pen, base: string, mark: string, kind: number, fish: boolean) {
  const { look } = pen;
  const outline = (c: Ctx) => traceEdges(c, BONE);
  pen.form(base, outline, 0);
  pen.clip(outline, () => {
    if (fish) {
      pen.line(mark, 0.028, [-0.38, -0.21], [0.24, -0.21]);
      for (let i = 0; i < 6; i++) pen.line(mark, 0.022, [-0.24 + i * 0.075, -0.265 + Math.abs(i - 3) * 0.004], [-0.2 + i * 0.075, -0.21], [-0.24 + i * 0.075, -0.155]);
      pen.form(mark, (c) => {
        c.moveTo(0.4, -0.2);
        c.quadraticCurveTo(0.32, -0.32, 0.22, -0.28);
        c.lineTo(0.22, -0.14);
        c.quadraticCurveTo(0.32, -0.1, 0.4, -0.2);
      }, 0);
      pen.disc(base, 0.31, -0.23, 0.018);
      pen.facet(mark, [-0.36, -0.21], [-0.47, -0.33], [-0.44, -0.21], [-0.47, -0.09]);
    } else if (kind === 1) for (let i = 0; i < 9; i++) pen.line(mark, 0.045, [-0.6 + i * 0.14, 0.1], [-0.42 + i * 0.14, -0.5]);
    else if (kind === 2) for (let i = 0; i < 9; i++) for (let j = 0; j < 5; j++) pen.disc(mark, -0.5 + i * 0.12 + (j % 2) * 0.06, -0.4 + j * 0.105, 0.028);
    else if (kind === 3) for (const side of [-1, 1]) {
      const x = -0.04 + side * 0.36;
      for (const y of [-0.32, -0.08]) {
        pen.arc(mark, 0.026, x, y, 0.065, 0, TAU);
        pen.disc(mark, x, y, 0.026);
      }
      pen.line(mark, 0.03, [-0.04 + side * 0.13, -0.32], [-0.04 + side * 0.13, -0.08]);
    } else if (kind === 4) for (let i = 0; i < 11; i++) for (let j = 0; j < 6; j++) {
      if ((i + j) % 2) pen.flat(mark, -0.56 + i * 0.1, -0.48 + j * 0.1, 0.1, 0.1);
    } else if (kind === 5) for (const [x, y, s] of [[-0.4, -0.3, 1], [-0.36, -0.06, 0.8], [0.3, -0.31, 0.8], [0.33, -0.07, 1], [-0.04, -0.2, 0.9]]) {
      for (let i = 0; i < 5; i++) pen.disc(mark, ...polar(0.036 * s, (i * TAU) / 5, x, y), 0.025 * s);
      pen.disc(base, x, y, 0.017 * s);
    } else {
      // Plain, with a shine and the marks of teeth
      for (const x of [-0.1, -0.02, 0.06]) pen.line(mark, 0.018, [x, -0.25], [x + 0.025, -0.2]);
    }
    // Round: light above, shade below
    pen.ctx.save();
    pen.ctx.translate(0, 0.045);
    pen.stroke(withAlpha(look.ink, 0.16), 0.09, (c) => traceEdges(c, BONE));
    pen.ctx.restore();
    pen.curve(withAlpha(look.pale, 0.9), 0.024, [[-0.47, -0.32], [-0.44, -0.39], [-0.37, -0.4]]);
  });
}

// scheme-mode: semantic
export const dogAndBoneTiles: PatternGenerator = {
  name: 'dog-and-bone-tiles',
  displayName: 'Dog and Bone Tiles',
  description: 'Dogs and the bones they look for fill the plane without a gap: one has noticed and cannot believe it, one guards his own outline, a poodle wants a finer bone, a small dog sleeps across two others, and a cat has got into the wrong pattern.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const coats = getParam(options, paramDefs, 'coats');
    const mischief = getParam(options, paramDefs, 'mischief');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34, 58) * tileSize;
    const place = forkPlaces(rand);
    const [slideX, slideY, facing, first] = rolls(place(0), 4);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(facing < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Dogs are middling and dark, bones are pale
    const furs = shuffled(([[24, 0.44], [40, 0.6], [212, 0.44], [6, 0.46], [150, 0.44], [30, 0.3], [330, 0.52], [262, 0.42]] as const).map(([hue, level], i): Fur => {
      const base = single ? lerpColor(ink, pale, night ? [0.36, 0.52, 0.28, 0.44][i % 4] : [0.12, 0.42, 0.26, 0.54][i % 4]) : near(look, hue, night ? level * 0.9 + 0.06 : level);
      return { base, mark: i % 3 === 1 ? lerpColor(base, ink, 0.55) : distinct(base, [lerpColor(base, ink, 0.6), pale], 60), soft: lerpColor(base, pale, 0.72) };
    }), place(1));
    const coatOrder = shuffled(COATS.map((_, i) => i), place(2));
    const boneHues = shuffled([4, 212, 46, 150, 330], place(3));
    const minds: readonly Mind[] = shuffled(['amazed', 'guard', 'poodle', 'cat', 'hungry', 'proud', 'asleep'], place(4));
    const edge = lerpColor(ink, near(look, 262, 0.2), 0.2);
    const naps: (() => void)[] = [];

    for (let row = Math.floor(-halfY / HIGH) - 1; (row - 1) * HIGH < halfY + 0.5; row++) {
      const y = (row + slideY) * HIGH;
      if (y + 0.1 < -halfY || y - 1.2 > halfY) continue;
      const shift = slideX * WIDE - row * SHIFT;
      for (let i = Math.floor((-halfX - shift) / WIDE) - 1; i * WIDE + shift < halfX + 1.1; i++) {
        const x = i * WIDE + shift;
        const own = place(5, row, i);
        const [special, coatRoll, boneRoll, ear, moodRoll, nap] = rolls(own, 6);
        const number = wrap(i * 3 + row * 5 + Math.floor(first * 56), 56);
        const mind: Mind = special < mischief ? minds[number % 7] : moodRoll < 0.3 ? 'hungry' : moodRoll < 0.42 ? 'asleep' : 'content';
        const fur = furs[wrap(i * 3 + row * 2, furs.length)];
        const kind = boneRoll < 0.3 ? 0 : 1 + (number % 5);
        pen.at(x, y, 1, (p) => {
          const hue = boneHues[wrap(i + row * 2, 5)];
          const collar = distinct(fur.base, [near(look, hue, 0.5), near(look, 46, 0.76), pale, ink], 80);
          drawDog(p, mind === 'cat' && !single ? { base: near(look, 28, 0.56), mark: near(look, 16, 0.36), soft: pale } : mind === 'poodle' ? { base: lerpColor(pale, near(look, 345, 0.7), 0.45), mark: near(look, 345, 0.56), soft: pale } : fur, coatRoll < coats ? coatOrder[wrap(i * 3 + row, COATS.length)] : -1, mind, collar, Math.floor(ear * 6));
          const ivory = lerpColor(pale, near(look, 46, 0.86), 0.3);
          const [base, mark] = mind === 'cat' ? [lerpColor(pale, near(look, 200, 0.8), 0.5), near(look, 212, 0.4)] : kind === 0 ? [ivory, lerpColor(ivory, ink, 0.4)] : [ivory, distinct(ivory, [near(look, hue, 0.56), ink], 70)];
          drawBone(p, base, mark, kind, mind === 'cat');
          p.stroke(edge, 0.026, (c) => traceEdges(c, DOG));
          p.stroke(edge, 0.026, (c) => traceEdges(c, BONE));
        });
        if (mind === 'amazed') naps.push(() => {
          for (const [a, b] of [[-2.5, 0], [-2.1, 0], [-1.05, 0], [-0.65, 0]]) pen.line(pale, 0.028, polar(0.2, a + b, x + 0.46, y - 0.98), polar(0.28, a + b, x + 0.46, y - 0.98));
        });
        // The small one lies on two backs at once
        if (nap < mischief * 0.16) naps.push(() => pen.at(x - 0.72, y - 0.95, 0.62, (p) => {
          const small = furs[wrap(i * 3 + row * 2 + 4, furs.length)];
          const color = distinct(fur.base, [lerpColor(small.base, pale, 0.4), pale], 90);
          p.disc(withAlpha(ink, 0.3), 0.02, 0.02, 0.44, 0.07);
          p.limb(color, [[0.3, -0.12], [0.48, -0.16], [0.52, -0.3]], [0.05, 0.04, 0.025]);
          p.blob(color, [[-0.28, -0.02], [-0.24, -0.26], [0.06, -0.34], [0.36, -0.2], [0.36, 0], [0, 0.03]]);
          p.disc(lerpColor(color, ink, 0.5), 0.16, -0.2, 0.12, 0.08, 0.3);
          p.at(-0.28, -0.16, 0.17, (q) => drawBeast(q, 'dog', { fur: color, belly: lerpColor(color, pale, 0.6), mark: lerpColor(color, ink, 0.5) }, -0.3, 'sleep'), -0.15, false, 0.12);
          for (const [dx, dy, r] of [[-0.42, -0.42, 0.025], [-0.48, -0.52, 0.037], [-0.44, -0.65, 0.05]]) p.arc(pale, 0.02, dx, dy, r, 0, TAU);
        }));
      }
    }
    for (const draw of naps) draw();
    ctx.restore();
  },
};
