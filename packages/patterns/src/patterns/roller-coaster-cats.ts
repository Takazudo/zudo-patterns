import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trackSize', label: 'Track Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loops', label: 'Loops', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Animals ─────────

type Beast = 'cat' | 'mouse' | 'bear' | 'rabbit' | 'dog' | 'frog' | 'pig' | 'fox' | 'goat';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, fur: string, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 90);
  const soft = lerpColor(fur, look.pale, 0.55);
  const pink = lerpColor(near(look, 355, 0.62), look.pale, 0.2);
  const eyes = (gap: number, y: number, r = 0.13) => {
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh') pen.arc(dark, 0.11, side * gap, y + 0.08, 0.17, Math.PI + 0.2, TAU - 0.2);
      else if (mood === 'sleep') pen.arc(dark, 0.11, side * gap, y - 0.06, 0.17, 0.2, Math.PI - 0.2);
      else pen.disc(dark, side * gap, y, r, r * 1.3);
    }
  };
  const mouth = (y: number, w = 0.24) => {
    if (mood === 'open') pen.disc(dark, 0, y + 0.14, 0.14, 0.18);
    else if (mood === 'laugh') pen.form(dark, (c) => {
      c.moveTo(-w, y);
      c.quadraticCurveTo(0, y + 0.08, w, y);
      c.quadraticCurveTo(0, y + 0.56, -w, y);
    }, 0);
    else if (mood === 'puff') pen.line(dark, 0.09, [-0.1, y + 0.1], [0.1, y + 0.1]);
    else for (const side of [-1, 1]) pen.arc(dark, 0.08, side * w * 0.5, y, w * 0.5, 0.1, Math.PI - 0.1);
  };
  if (kind === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.52, -0.62, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.86);
    pen.disc(fur, 0, -0.3, 0.8, 0.4);
    pen.disc(soft, 0, 0.5, 0.78, 0.36);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.11, side * 0.52, -0.62, 0.2, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else {
        pen.disc(lerpColor(near(look, 48, 0.76), look.pale, 0.3), side * 0.52, -0.64, 0.27);
        pen.disc(look.ink, side * 0.5, -0.62, 0.12, 0.2);
      }
      pen.disc(lerpColor(fur, pink, 0.6), side * 0.82, 0.16, 0.16, 0.12);
    }
    if (mood === 'open' || mood === 'laugh') mouth(0.2, 0.46);
    else pen.arc(dark, 0.09, 0, -0.32, 0.72, 0.3, Math.PI - 0.3);
    return;
  }
  if (kind === 'rabbit') for (const side of [-1, 1]) {
    pen.at(side * 0.4, -0.7, 1, (ear) => {
      ear.ball(fur, 0, -0.72, 0.27, 0.84);
      ear.disc(pink, 0, -0.66, 0.12, 0.6);
    }, side * 0.16);
  } else if (kind === 'mouse') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.86, -0.72, 0.62);
    pen.disc(pink, side * 0.86, -0.7, 0.4);
  } else if (kind === 'bear') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.72, -0.72, 0.38);
    pen.disc(soft, side * 0.72, -0.7, 0.2);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'pig') for (const side of [-1, 1]) {
    const high = kind === 'pig' ? -1.12 : -1.42;
    pen.poly(fur, [[side * 0.98, -0.2], [side * 0.92, high], [side * 0.2, -0.8]]);
    pen.facet(kind === 'fox' ? dark : pink, [side * 0.86, -0.56], [side * 0.84, high * 0.84], [side * 0.46, -0.76]);
  } else if (kind === 'goat') for (const side of [-1, 1]) {
    pen.limb(near(look, 38, 0.5), [[side * 0.32, -0.8], [side * 0.5, -1.3], [side * 0.86, -1.5]], [0.17, 0.13, 0.04]);
    pen.limb(fur, [[side * 0.8, -0.4], [side * 1.4, -0.2]], [0.2, 0.08]);
  }
  if (kind === 'fox') {
    pen.blob(fur, [[0, -0.92], [0.82, -0.66], [1.08, 0], [0.56, 0.56], [0, 1.04], [-0.56, 0.56], [-1.08, 0], [-0.82, -0.66]]);
    for (const side of [-1, 1]) pen.blob(look.pale, [[side * 0.1, 0.3], [side * 0.6, 0.02], [side * 0.98, 0.1], [side * 0.54, 0.56], [side * 0.04, 0.98]], 0);
  } else if (kind === 'goat') pen.blob(fur, [[0, -0.95], [0.66, -0.7], [0.72, 0], [0.5, 0.66], [0, 0.96], [-0.5, 0.66], [-0.72, 0], [-0.66, -0.7]]);
  else pen.ball(fur, 0, 0, 1, 0.92);
  if (kind === 'dog') for (const side of [-1, 1]) pen.blob(deep(look, fur, 0.4), [[side * 0.6, -0.86], [side * 1.05, -0.6], [side * 1.3, 0.2], [side * 1.04, 0.6], [side * 0.82, 0.1]]);
  if (kind === 'bear' || kind === 'dog') pen.disc(soft, 0, 0.36, 0.46, 0.38);
  if (kind === 'goat') pen.disc(soft, 0, 0.56, 0.38, 0.32);
  if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.line(deep(look, fur, 0.45), 0.09, [x, -0.84], [x * 0.8, -0.54]);
  eyes(kind === 'pig' || kind === 'goat' ? 0.44 : 0.4, kind === 'goat' ? -0.24 : -0.1);
  if (kind === 'pig') {
    pen.ball(lerpColor(fur, pink, 0.5), 0, 0.26, 0.36, 0.26, 0, 0.06);
    for (const side of [-1, 1]) pen.disc(dark, side * 0.13, 0.26, 0.06, 0.1);
    mouth(0.6, 0.2);
    return;
  }
  const nose = kind === 'fox' ? 0.8 : kind === 'goat' ? 0.44 : 0.2;
  pen.form(kind === 'cat' || kind === 'mouse' || kind === 'rabbit' ? deep(look, pink, 0.2) : dark, (c) => c.ellipse(0, nose, 0.16, 0.11, 0, 0, TAU), 0);
  if (kind !== 'fox') mouth(nose + 0.16);
  if (kind === 'rabbit') pen.flat(look.pale, -0.11, nose + 0.26, 0.22, 0.2, 0.04);
  if ((kind === 'cat' || kind === 'mouse') && pen.pixel > 10) for (const side of [-1, 1]) for (const dy of [0.24, 0.44]) pen.line(dark, 0.045, [side * 0.6, dy], [side * 1.3, dy + (dy - 0.34) * 0.8]);
  if (kind === 'goat') pen.blob(soft, [[-0.2, 0.86], [0.2, 0.86], [0.06, 1.4]], 0.04);
}

interface Tones {
  sky: string;
  ground: string;
  far: string;
  rail: string;
  sleeper: string;
  post: string;
  wood: string;
  gold: string;
  line: string;
  cloud: string;
  cloths: readonly string[];
}

// ── Cats. They keep their faces. ─────────

interface Coat {
  fur: string;
  mark: string;
  eye: string;
  /** Where the second colour sits */
  kind: number;
}

type Face = 'calm' | 'bored' | 'shut' | 'scream' | 'side';

/** A head with a radius of one; the wind comes from the right */
function catHead(pen: Pen, { fur, mark, eye, kind }: Coat, face: Face, wind: number) {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 95);
  const pink = near(look, 355, 0.62);
  // Fur that is blown back
  if (wind > 0) for (const [y, long] of [[-0.42, 0.7], [0.0, 0.95], [0.42, 0.75]]) pen.poly(fur, [[-0.5, y - 0.3], [-0.9 - long * wind, y - 0.08], [-0.5, y + 0.28]]);
  const bend = wind * 0.34;
  for (const s of [-1, 1]) {
    pen.poly(kind === 3 ? mark : fur, [[s * 0.94, -0.22], [s * 0.82 - bend, -1.3 + bend * 0.5], [s * 0.18, -0.78]]);
    pen.facet(pink, [s * 0.8, -0.5], [s * 0.76 - bend * 0.8, -1.06 + bend * 0.5], [s * 0.42, -0.74]);
  }
  const head = (c: Ctx) => c.ellipse(0, 0, 1.02, 0.88, 0, 0, TAU);
  pen.form(fur, head);
  pen.clip(head, () => {
    if (kind === 1) {
      for (const x of [-0.3, 0, 0.3]) pen.line(mark, 0.12, [x, -0.95], [x * 0.75, -0.5]);
      for (const s of [-1, 1]) for (const y of [0.06, 0.3]) pen.line(mark, 0.1, [s * 1.1, y], [s * 0.74, y + 0.04]);
    } else if (kind === 2) pen.blob(mark, [[0, -0.3], [0.32, 0.16], [0.56, 0.5], [0, 1.1], [-0.56, 0.5], [-0.32, 0.16]], 0);
    else if (kind === 3) pen.disc(mark, 0, 0.26, 0.56, 0.6);
    else if (kind === 4) {
      pen.disc(mark, 0.62, -0.5, 0.62, 0.6);
      pen.disc(dark, -0.8, -0.66, 0.44, 0.4);
    } else if (kind === 5) pen.facet(mark, [0, -1], [1.2, -1], [1.2, 1], [0, 1]);
  });
  const on = (x: number) => (kind === 3 || (kind === 5 && x > 0) || (kind === 4 && x > 0) ? distinct(mark, [look.ink, look.pale], 95) : dark);
  for (const s of [-1, 1]) {
    const x = s * 0.4;
    if (face === 'shut') pen.arc(on(x), 0.1, x, 0.02, 0.17, Math.PI + 0.2, TAU - 0.2);
    else {
      const r = face === 'scream' ? 0.27 : 0.23;
      pen.ball(eye, x, -0.06, r, r, 0, 0.05);
      pen.disc(look.ink, x + (face === 'side' ? 0.09 : 0), -0.05, face === 'scream' ? 0.06 : 0.09, face === 'scream' ? 0.08 : 0.17);
      // Heavy lids
      if (face !== 'scream') {
        pen.form(kind === 5 && s > 0 ? mark : fur, (c) => {
          c.arc(x, -0.06, r + 0.02, Math.PI * (face === 'bored' ? 0.98 : 1.12), Math.PI * (face === 'bored' ? 2.02 : 1.88));
          c.closePath();
        }, 0);
        const lid = face === 'bored' ? -0.05 : -0.14;
        pen.line(on(x), 0.075, [x - 0.23, lid], [x + 0.23, lid]);
      }
    }
  }
  const mouth = kind === 2 || kind === 3 ? distinct(mark, [look.ink, look.pale], 95) : dark;
  pen.facet(deep(look, pink, 0.2), [-0.12, 0.2], [0.12, 0.2], [0, 0.34]);
  if (face === 'scream') {
    pen.form(look.ink, (c) => c.ellipse(0, 0.56, 0.26, 0.25, 0, 0, TAU), 0);
    pen.disc(pink, 0, 0.68, 0.15, 0.1);
  } else pen.line(mouth, 0.08, [-0.17, 0.5], [0, 0.46], [0.17, 0.5]);
  if (pen.pixel > 9) for (const s of [-1, 1]) for (const y of [0.28, 0.46]) pen.line(mouth, 0.045, [s * 0.52, y], [s * 1.2 - wind * 0.24, y + (y - 0.36) * 0.9 - wind * 0.06]);
}

const cap = (pen: Pen, color: string, gold: string) => {
  pen.box(color, -0.72, -1.28, 1.44, 0.5, 0.14);
  pen.ball(color, 0, -1.3, 0.94, 0.26);
  pen.poly(deep(pen.look, color, 0.4), [[-0.62, -0.8], [0.62, -0.8], [0.5, -0.6], [-0.5, -0.6]]);
  pen.disc(gold, 0, -1.02, 0.16);
};

const topHat = (pen: Pen, color: string, band: string) => {
  pen.box(color, -0.6, -1.0, 1.2, 1, [0.1, 0.1, 0, 0]);
  pen.flat(band, -0.59, -0.3, 1.18, 0.22);
  pen.box(color, -1.05, -0.08, 2.1, 0.18, 0.09);
};

const yarn = (pen: Pen, color: string) => {
  pen.ball(color, 0, 0, 1);
  const dark = deep(pen.look, color, 0.4);
  for (const [x, y, a] of [[-0.5, 0.2, -0.8], [0.0, 0.0, -0.8], [0.5, -0.2, -0.8]]) pen.stroke(dark, 0.09, (c) => c.ellipse(x * 0.6, y * 0.6, 0.86, 0.3, a, Math.PI * 0.1, Math.PI * 0.9));
  for (const x of [-0.3, 0.1]) pen.stroke(dark, 0.09, (c) => c.ellipse(x, 0.2, 0.3, 0.7, 0.5, Math.PI * 1.1, Math.PI * 1.9));
};

// ── The train. The rail is y = 0, the car is 0.44 long and drives to the right. ─────────

interface Car {
  body: string;
  mark: string;
  print: number;
  coat: Coat;
  face: Face;
  what: 'cat' | 'yarn' | 'mouse' | 'empty' | 'inspector';
  /** Paws in the air */
  up: boolean;
  lead: boolean;
}

function drawCar(pen: Pen, car: Car, tones: Tones) {
  const { look } = pen;
  const { body, mark, coat } = car;
  if (car.what === 'cat' || car.what === 'inspector') {
    pen.limb(coat.fur, [[-0.12, -0.24], [-0.34, -0.3], [-0.42, -0.42]], [0.03, 0.028, 0.02]);
    pen.limb(coat.fur, [[-0.02, -0.16], [-0.01, -0.36]], [0.13, 0.1]);
    if (coat.kind === 2) pen.disc(coat.mark, 0.03, -0.3, 0.06, 0.09);
    pen.at(-0.01, -0.51, 0.19, (p) => {
      catHead(p, coat, car.face, 1);
      if (car.what === 'inspector') cap(p, distinct(coat.fur, [tones.cloths[0], look.ink, look.pale], 90), tones.gold);
    }, 0, false, 0.09);
    if (car.up) for (const s of [-1, 1]) pen.limb(coat.fur, [[s * 0.09, -0.34], [s * 0.2 - 0.02, -0.5], [s * 0.2 - 0.08, -0.68]], [0.036, 0.034, 0.042]);
    else for (const s of [-1, 1]) pen.limb(coat.fur, [[s * 0.08 + 0.02, -0.34], [s * 0.07 + 0.09, -0.26]], [0.034, 0.04]);
  } else if (car.what === 'yarn') pen.at(0, -0.42, 0.19, (p) => yarn(p, distinct(tones.sky, [mark, ...tones.cloths], 80)), 0, false, 0.09);
  else if (car.what === 'mouse') {
    const grey = near(look, 230, 0.64);
    pen.limb(grey, [[0, -0.2], [0, -0.32]], [0.08, 0.06]);
    pen.at(0, -0.4, 0.105, (p) => beastHead(p, 'mouse', grey, 'smile'), 0, false, 0.12);
    pen.arc(tones.line, 0.03, 0.13, -0.3, 0.07, 0, TAU);
    pen.limb(grey, [[0.03, -0.28], [0.11, -0.32]], [0.02, 0.022]);
  }
  for (const x of [-0.13, 0.13]) {
    pen.ball(tones.line, x, -0.045, 0.062);
    pen.disc(tones.gold, x, -0.045, 0.024);
  }
  const shape = (c: Ctx) => {
    c.moveTo(-0.22, -0.3);
    c.quadraticCurveTo(-0.17, -0.22, -0.02, -0.22);
    c.lineTo(0.12, -0.22);
    if (car.lead) c.bezierCurveTo(0.24, -0.24, 0.34, -0.14, 0.3, -0.07);
    else {
      c.lineTo(0.2, -0.25);
      c.quadraticCurveTo(0.22, -0.14, 0.2, -0.07);
    }
    c.lineTo(-0.17, -0.07);
    c.quadraticCurveTo(-0.23, -0.15, -0.22, -0.3);
  };
  pen.form(body, shape);
  if (pen.pixel > 30) pen.clip(shape, () => {
    if (car.print === 0) for (const x of [-0.14, -0.02, 0.1, 0.22]) pen.facet(mark, [x, -0.04], [x + 0.055, -0.04], [x + 0.02, -0.34], [x - 0.035, -0.34]);
    else if (car.print === 1) for (const [x, y] of [[-0.14, -0.19], [-0.05, -0.12], [0.04, -0.19], [0.13, -0.12], [0.21, -0.18]]) pen.disc(mark, x, y, 0.027);
    else if (car.print === 2) pen.flat(mark, -0.3, -0.17, 0.7, 0.06);
    else for (const x of [-0.13, 0.0, 0.13]) pen.facet(mark, [x - 0.06, -0.14], [x, -0.21], [x + 0.06, -0.14], [x, -0.07]);
  });
  if (car.lead) pen.ball(tones.gold, 0.25, -0.15, 0.032);
}

// ── The track ─────────

type Step = readonly [x: number, y: number, angle: number, s: number];
const LONG = 5.8;
const LOOP = 64;

/** Points of one piece of track, which begins and ends level at y = 0. `turn` is where the loop has its highest point, `tops` are the places that carry a train well. */
function layTrack(kind: 'loop' | 'hills' | 'tower', lift: number): { steps: Step[]; turn: number; tops: number[] } {
  const steps: Step[] = [];
  let far = 0;
  let turn = -1;
  const tops: number[] = [];
  const add = (x: number, y: number) => {
    const last = steps[steps.length - 1];
    if (last) {
      const by = Math.hypot(x - last[0], y - last[1]);
      if (by < 1e-4) return;
      far += by;
      steps.push([x, y, Math.atan2(y - last[1], x - last[0]), far]);
    } else steps.push([x, y, 0, 0]);
  };
  /** Rises or falls with a level start and end */
  const slope = (from: Dot, to: Dot) => {
    const n = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.07);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      add(mix(from[0], to[0], t), mix(from[1], to[1], t * t * (3 - 2 * t)));
    }
  };
  if (kind === 'loop') {
    slope([0, 0], [1.0, -1.2 - lift]);
    tops.push(far);
    slope([1.0, -1.2 - lift], [3.1, 0.12]);
    // A drop rather than a circle, and it moves on while it turns
    const r = 1.14;
    for (let i = 1; i < LOOP; i++) {
      const t = i / LOOP;
      const a = Math.PI / 2 - t * TAU;
      const slim = 1 - 0.12 * (1 - Math.sin(a)) * 0.5;
      add(3.1 + 0.5 * t + Math.cos(a) * r * slim, 0.12 - r + Math.sin(a) * r);
      if (turn < 0 && t >= 0.5) {
        turn = steps.length - 1;
        tops.push(far);
      }
    }
    slope([3.6, 0.12], [4.8, -0.5]);
    slope([4.8, -0.5], [LONG, 0]);
  } else if (kind === 'hills') {
    slope([0, 0], [1.1, -1.4 - lift]);
    tops.push(far);
    slope([1.1, -1.4 - lift], [2.3, 0.12]);
    slope([2.3, 0.12], [3.4, -1.0]);
    tops.push(far);
    slope([3.4, -1.0], [4.4, 0.12]);
    slope([4.4, 0.12], [5.1, -0.4]);
    slope([5.1, -0.4], [LONG, 0]);
  } else {
    slope([0, 0], [1.0, -0.5]);
    tops.push(far + 0.1);
    slope([1.0, -0.5], [1.7, -0.2]);
    slope([1.7, -0.2], [3.3, -1.8 - lift * 0.5]);
    tops.push(far + 0.5);
    slope([3.3, -1.8 - lift * 0.5], [4.7, 0.12]);
    slope([4.7, 0.12], [LONG, 0]);
  }
  return { steps, turn, tops };
}

function drawRail(pen: Pen, tones: Tones, steps: readonly Step[], wide: number) {
  if (steps.length < 2) return;
  const [start, end] = [steps[0], steps[steps.length - 1]];
  const reached: readonly Step[] = [[start[0] - 0.03 * Math.cos(start[2]), start[1] - 0.03 * Math.sin(start[2]), start[2], 0], ...steps, [end[0] + 0.03 * Math.cos(end[2]), end[1] + 0.03 * Math.sin(end[2]), end[2], 0]];
  const side = (by: number) => reached.map(([x, y, a]): Dot => [x - Math.sin(a) * by, y + Math.cos(a) * by]);
  // Ties first, then the two rails
  let next = steps[0][3] + 0.09;
  for (const [x, y, a, s] of steps) if (s >= next) {
    next = s + 0.18;
    const [dx, dy] = [-Math.sin(a), Math.cos(a)];
    pen.limb(tones.sleeper, [[x - dx * wide * 0.2, y - dy * wide * 0.2], [x + dx * wide * 1.9, y + dy * wide * 1.9]], [0.032, 0.032]);
  }
  const edge = deep(pen.look, tones.rail, 0.72);
  for (const by of [0, wide * 1.7]) {
    const line = side(by);
    // Flat ends, so that one piece runs into the next
    for (const [color, size] of [[edge, 0.078], [tones.rail, 0.046]] as const) pen.stroke(color, size, (c) => {
      c.lineCap = 'butt';
      for (const point of line) c.lineTo(...point);
    });
  }
}

// ── On the ground ─────────

function walker(pen: Pen, coat: Coat, face: Face, arms: 'down' | 'up' | 'carry' = 'down') {
  pen.limb(coat.fur, [[-0.1, -0.12], [-0.28, -0.1], [-0.32, -0.28]], [0.035, 0.035, 0.022]);
  for (const s of [-1, 1]) pen.limb(coat.fur, [[s * 0.07, -0.16], [s * 0.08, -0.02]], [0.055, 0.045]);
  pen.limb(coat.fur, [[0, -0.2], [0, -0.44]], [0.13, 0.095]);
  if (coat.kind === 2) pen.disc(coat.mark, 0, -0.3, 0.07, 0.12);
  pen.at(0, -0.6, 0.2, (p) => catHead(p, coat, face, 0), 0, false, 0.09);
  for (const s of [-1, 1]) pen.limb(coat.fur, arms === 'up' ? [[s * 0.09, -0.42], [s * 0.26, -0.5], [s * 0.26, -0.72]] : arms === 'carry' ? [[s * 0.09, -0.42], [s * 0.2, -0.32], [s * 0.1, -0.26]] : [[s * 0.09, -0.42], [s * 0.15, -0.24]], arms === 'down' ? [0.035, 0.036] : [0.035, 0.034, 0.04]);
}

function booth(pen: Pen, tones: Tones, a: string, b: string, coat: Coat, goods: number) {
  pen.box(lerpColor(b, pen.look.pale, 0.5), -0.42, -0.86, 0.84, 0.86, 0.01);
  pen.flat(deep(pen.look, tones.wood, 0.55), -0.34, -0.74, 0.68, 0.42);
  pen.clip((c) => c.rect(-0.34, -0.86, 0.68, 0.54), () => pen.at(-0.04, -0.42, 0.19, (p) => catHead(p, coat, 'bored', 0), 0, false, 0.09));
  pen.box(tones.wood, -0.48, -0.36, 0.96, 0.08, 0.01);
  for (const x of [-0.3, -0.1, 0.1, 0.3]) pen.flat(a, x - 0.045, -0.27, 0.09, 0.26);
  // What is for sale: fish on sticks or tickets
  for (const x of [0.2, 0.32]) {
    pen.line(tones.wood, 0.018, [x, -0.36], [x, -0.5]);
    if (goods < 0.5) {
      pen.ball(tones.gold, x, -0.54, 0.036, 0.055);
      pen.facet(tones.gold, [x - 0.035, -0.63], [x + 0.035, -0.63], [x, -0.57]);
    } else pen.ball(lerpColor(near(pen.look, 345, 0.6), pen.look.pale, 0.4), x, -0.55, 0.06, 0.075);
  }
  for (let i = 0; i < 6; i++) pen.form(i % 2 ? pen.look.pale : a, (c) => {
    const x = -0.51 + i * 0.17;
    c.moveTo(x * 0.84, -1.08);
    c.lineTo((x + 0.17) * 0.84, -1.08);
    c.lineTo(x + 0.17, -0.8);
    c.arc(x + 0.085, -0.8, 0.085, 0, Math.PI);
    c.closePath();
  });
  pen.line(tones.wood, 0.026, [0, -1.08], [0, -1.32]);
  pen.poly(a, [[0.01, -1.32], [0.2, -1.26], [0.01, -1.19]]);
}

const DOWN = 3.3;

// scheme-mode: semantic — bg becomes the sky, foregrounds the trains and booths, cats keep the colours of cats
export const rollerCoasterCats: PatternGenerator = {
  name: 'roller-coaster-cats',
  displayName: 'Roller Coaster Cats',
  description:
    'Cats ride a bold roller coaster through hills and loops and keep their faces, only the inspector screams: a hat stays where it was, a ball of yarn has its own seat, a mouse steers, and afterwards all want to be carried.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trackSize = getParam(options, paramDefs, 'trackSize');
    const loops = getParam(options, paramDefs, 'loops');
    const riders = getParam(options, paramDefs, 'riders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 80) * trackSize;
    const [slideX, slideY, first, hue, way] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const carAt = forkPlaces(rand);
    const catAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.34, 0.56, 0.78].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const sky = night ? near(look, 225, 0.2) : lerpColor(near(look, 200, 0.8), bg, 0.42);
    const pool = (colors.length < 3 ? [...colors, ...colors, ...colors] : colors).map((color, i) => toned(look, color, (night ? 0.62 : 0.5) + [0, 0.13, -0.09][i % 3]));
    const railTone = distinct(sky, [pool[Math.floor(hue * pool.length)], ...pool, ink, pale], 95);
    const tones: Tones = {
      sky,
      ground: near(look, 125, night ? 0.32 : 0.6),
      far: lerpColor(sky, near(look, 160, night ? 0.4 : 0.56), 0.36),
      rail: railTone,
      sleeper: distinct(railTone, [lerpColor(ink, pale, night ? 0.72 : 0.3), pale, ink], 80),
      post: lerpColor(sky, night ? pale : ink, 0.36),
      wood: near(look, 30, night ? 0.5 : 0.46),
      gold: near(look, 46, 0.78),
      line: ink,
      cloud: lerpColor(sky, pale, night ? 0.16 : 0.62),
      cloths: pool,
    };
    // Coats: ginger, tabby, tuxedo, siamese, calico, two faces, black, white, grey, sand
    const [ginger, sand, brown, grey] = [near(look, 28, 0.62), lerpColor(near(look, 42, 0.86), pale, 0.4), near(look, 24, 0.34), lerpColor(ink, pale, 0.56)];
    const black = lerpColor(ink, pale, night ? 0.2 : 0.1);
    const coats: readonly (readonly [string, string, number])[] = [
      [ginger, deep(look, ginger, 0.4), 1], [black, pale, 2], [sand, brown, 3], [pale, ginger, 4], [grey, deep(look, grey, 0.45), 1],
      [black, ginger, 5], [pale, pale, 0], [ginger, pale, 2], [grey, pale, 2], [brown, deep(look, brown, 0.5), 1], [sand, deep(look, sand, 0.3), 1], [black, black, 0],
    ];
    const coatOf = (serial: number): Coat => {
      const [fur, mark, kind] = coats[wrap(serial, coats.length)];
      return { fur, mark, kind, eye: wrap(serial, 3) ? lerpColor(near(look, 60, 0.82), pale, 0.2) : lerpColor(near(look, 150, 0.72), pale, 0.3) };
    };
    const base = new Pen(ctx, look, unit, 0.016);
    base.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offY = (slideY - 0.5) * DOWN * 0.7 + 0.5;
    const offX = (slideX - 0.5) * LONG;
    const [r0, r1] = [Math.floor((-halfY - offY - 0.7) / DOWN), Math.ceil((halfY - offY + 1.9) / DOWN)];
    for (let row = r0; row <= r1; row++) {
      const mirrored = wrap(row, 2) === (way < 0.5 ? 0 : 1);
      const y = offY + row * DOWN;
      const floor = 0.86;
      // Hills far away and the meadow of this row
      base.form(tones.far, (c) => {
        c.moveTo(-halfX - 0.3, y + floor + 0.3);
        for (let i = Math.floor((-halfX - offX) / 1.3) - 1; i * 1.3 + offX < halfX + 1.4; i++) c.quadraticCurveTo((i + 0.5) * 1.3 + offX, y + floor - 0.6 - wrap(i * 3 + row, 4) * 0.16, (i + 1) * 1.3 + offX, y + floor - 0.12);
        c.lineTo(halfX + 1.6, y + floor + 0.3);
        c.closePath();
      }, 0);
      base.flat(tones.ground, -halfX - 0.2, y + floor - 0.1, halfX * 2 + 0.4, 0.36);
      base.flat(deep(look, tones.ground, 0.16), -halfX - 0.2, y + floor + 0.2, halfX * 2 + 0.4, 0.06);
      base.at(0, y, 1, (pen) => {
        const slide = (mirrored ? -offX : offX) + wrap(row, 3) * LONG * 0.37;
        const [from, to] = [Math.floor((-halfX - slide) / LONG) - 1, Math.ceil((halfX - slide) / LONG)];
        const pieces = Array.from({ length: to - from + 1 }, (_, i) => {
          const col = from + i;
          const [a, b, c, d, e] = rolls(placeAt(row, col), 5);
          const kind = wrap(col + row, 3) / 3 + a * 0.33 < loops ? 'loop' : b < 0.5 ? 'hills' : 'tower';
          return { x: slide + col * LONG, col, kind, c, d, e, b, ...layTrack(kind, c * 0.2) } as const;
        });
        // Clouds, posts and people first
        for (const { x, col, steps, kind, turn, c, d, e, b } of pieces) {
          for (const [k, dx, dy, s] of [[0, 1.9, -1.9, 0.6], [1, 4.9, -1.6, 0.7]]) pen.at(x + dx + (k ? d : e) * 0.4, dy - c * 0.1, s, (p) => {
            for (const [cx, cy, r] of [[-0.42, 0, 0.24], [-0.1, -0.16, 0.34], [0.32, -0.02, 0.27]]) p.disc(tones.cloud, cx, cy, r);
            p.flat(tones.cloud, -0.6, 0.02, 1.16, 0.22, 0.11);
          });
          let next = 0.25;
          steps.forEach(([px, py], i) => {
            const inLoop = kind === 'loop' && Math.abs(i - turn) < LOOP / 2 - 1;
            if (px < next || inLoop || py > 0.02) return;
            next = px + 0.62;
            pen.limb(tones.post, [[x + px, py + 0.12], [x + px, floor]], [0.032, 0.032], 0);
            if (py < -0.55) {
              pen.line(tones.post, 0.034, [x + px, py + 0.4], [x + px + 0.3, floor]);
              pen.line(tones.post, 0.034, [x + px, py + 0.4], [x + px - 0.3, floor]);
            }
          });
          if (kind === 'loop') for (const s of [-1, 1]) pen.limb(tones.post, [[x + 3.35 + s * 0.4, -2.1], [x + 3.35 + s * 1.34, -0.5], [x + 3.35 + s * 1.44, floor]], [0.034, 0.034, 0.034], 0);
          // Below the first hill: booths. Below the rest: those who come and go.
          const colorA = pool[wrap(col + row, pool.length)];
          pen.at(x + (kind === 'tower' ? 3.3 : kind === 'hills' ? 1.1 : 0.98), floor + 0.06, 0.92, (p) => booth(p, tones, colorA, pool[wrap(col + row + 1, pool.length)], coatOf(col * 5 + row * 3 + 7), b));
          const spots = kind === 'tower' ? [0.4, 1.7, 4.7] : [0.0, 2.3, 4.2];
          spots.forEach((dx, i) => {
            const [f, g] = rolls(catAt(row, col, i), 2);
            const serial = Math.floor(f * 12);
            pen.at(x + dx, floor + 0.12, 0.86, (p) => {
              if (i === 0) {
                // Once was enough, now one wants to be carried
                walker(p, coatOf(serial), 'bored', 'carry');
                p.at(0.02, -0.3, 0.8, (q) => {
                  q.limb(coatOf(serial + 5).fur, [[-0.26, 0.06], [0.04, 0.02], [0.2, -0.04]], [0.07, 0.1, 0.09]);
                  q.at(0.34, -0.08, 0.17, (h) => catHead(h, coatOf(serial + 5), 'shut', 0), 0.35, false, 0.09);
                  for (const s of [0, 1]) q.limb(coatOf(serial + 5).fur, [[-0.1 + s * 0.2, 0.08], [-0.12 + s * 0.2, 0.24]], [0.036, 0.036]);
                });
              } else {
                if (g < 0.5) walker(p, coatOf(serial), 'calm', 'up');
                else walker(p, coatOf(serial), 'side');
                p.at(g < 0.5 ? 0.62 : -0.62, 0.02, 0.9, (q) => walker(q, coatOf(serial + 3), g < 0.5 ? 'bored' : 'calm', g < 0.5 ? 'down' : 'up'));
              }
            }, 0, f > 0.5);
          });
        }
        const wide = 0.074;
        for (const { x, col, steps, kind, turn, tops } of pieces) {
          const [f, g, h] = rolls(carAt(row, col, 99), 3);
          pen.at(x, 0, 1, (p) => {
            // The way up into the loop lies behind the way down
            if (kind === 'loop') {
              drawRail(p, tones, steps.slice(0, turn + 1), wide);
              drawRail(p, tones, steps.slice(turn), wide);
              // A hat that did not turn with the others
              p.at(3.36, -0.9, 0.19, (q) => {
                topHat(q, distinct(sky, [ink, pale], 90), pool[wrap(col, pool.length)]);
                for (const s of [-1, 1]) q.line(tones.line, 0.07, [s * 1.35, -0.7], [s * 1.35, 0]);
              }, 0.06, false, 0.09);
            } else drawRail(p, tones, steps, wide);
            const total = steps[steps.length - 1][3];
            const place = (s: number): Step => {
              let i = 0;
              while (i < steps.length - 1 && steps[i][3] < s) i++;
              return steps[i];
            };
            tops.forEach((top, t) => {
              const count = 4;
              const color = pool[wrap(col * 2 + t + row, pool.length)];
              const body = distinct(sky, [color === tones.rail ? pool[wrap(col * 2 + t + row + 1, pool.length)] : color, ...pool, pale, ink], 80);
              for (let k = 0; k < count; k++) {
                const gap = kind === 'loop' && t === 1 ? 0.54 : 0.44;
                const s = top + (k - 1.5) * gap + ((t ? g : f) - 0.5) * 0.3;
                if (s < 0.1 || s > total - 0.1) continue;
                const [a, b, c, d] = rolls(carAt(row, col, t * 8 + k), 4);
                const [cx, cy, angle] = place(s);
                const [, , ahead] = place(Math.min(total, s + 0.13));
                const [, , behind] = place(Math.max(0, s - 0.13));
                const turnBy = Math.atan2(Math.sin(ahead) + Math.sin(behind) + Math.sin(angle), Math.cos(ahead) + Math.cos(behind) + Math.cos(angle));
                const lead = k === count - 1;
                const serial = Math.floor(first * 12) + col * 4 + row * 7 + t * 4 + k * 3;
                const what = a > riders ? 'empty' : lead && b < 0.55 ? 'mouse' : t === (h < 0.5 ? 0 : 1) && k === 1 ? 'inspector' : b > 0.9 ? 'yarn' : 'cat';
                p.at(cx, cy - 0.01, 0.9, (q) => drawCar(q, {
                  body, mark: distinct(body, [c < 0.5 ? pale : tones.gold, pale, ink], 80), print: wrap(col + t + row, 4), coat: coatOf(serial),
                  face: what === 'inspector' ? 'scream' : pick(['calm', 'bored', 'calm', 'shut', 'side'] as const, d), what, up: what === 'inspector' || (c > 0.8 && what === 'cat'), lead,
                }, tones), turnBy);
              }
            });
          });
        }
      }, 0, mirrored);
    }
    ctx.restore();
  },
};
