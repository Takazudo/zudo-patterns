import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'burstSize', label: 'Burst Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'workshop', label: 'Workshop', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'frogs', label: 'Frogs', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Another head instead of a human one, with a radius of one */
  mask?: (pen: Pen) => void;
}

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
  water: string;
  wave: string;
  pad: string;
  rim: string;
  wood: string;
  steel: string;
  glass: string;
  paper: string;
  gold: string;
  line: string;
  sparks: readonly string[];
  greens: readonly string[];
}

const star = (r: number, points = 5, inner = 0.45): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, (i / points - 0.5) * Math.PI));
const heartAt = (angle: number, r: number): Dot => [r * 1.05 * Math.sin(angle) ** 3, -r * (0.82 * Math.cos(angle) - 0.32 * Math.cos(2 * angle) - 0.12 * Math.cos(3 * angle) - 0.05 * Math.cos(4 * angle))];

// ── Bursts with a radius of one: a glow in flat steps, then bold rays, then what flies at their ends ─────────

type Burst = (pen: Pen, a: string, b: string, core: string) => void;

const rays = (pen: Pen, color: string, count: number, from: number, to: number, wide: number, turn = 0) => {
  for (let i = 0; i < count; i++) {
    const angle = turn + (i / count) * TAU;
    pen.limb(color, [polar(from, angle), polar(to, angle)], [wide * 0.35, wide], 0);
  }
};
const beads = (pen: Pen, color: string, count: number, r: number, size: number, turn = 0) => {
  for (let i = 0; i < count; i++) pen.disc(color, ...polar(r, turn + (i / count) * TAU), size);
};

const BURSTS: readonly Burst[] = [
  // Chrysanthemum
  (pen, a, b, core) => {
    rays(pen, a, 20, 0.24, 0.92, 0.042);
    rays(pen, b, 20, 0.2, 0.62, 0.036, Math.PI / 20);
    rays(pen, core, 10, 0.06, 0.3, 0.034);
  },
  // Rings
  (pen, a, b, core) => {
    beads(pen, a, 18, 0.88, 0.075);
    beads(pen, b, 12, 0.56, 0.065, 0.2);
    beads(pen, core, 6, 0.27, 0.055);
    pen.disc(core, 0, 0, 0.07);
  },
  // Palm
  (pen, a, b, core) => {
    for (let i = 0; i < 9; i++) {
      const angle = -Math.PI / 2 + ((i - 4) / 4) * 2.1;
      const [x, y] = polar(0.62, angle);
      const color = i % 2 ? b : a;
      pen.limb(color, [[0, 0], [x * 0.7, y * 0.9 - 0.08], [x * 1.16, y * 0.8 + 0.06], [x * 1.42, y * 0.5 + 0.42]], [0.03, 0.06, 0.055, 0.012], 0);
      pen.disc(core, x * 1.42, y * 0.5 + 0.46, 0.045);
    }
    pen.limb(core, [[0, 0], [0.02, 0.5], [0, 0.95]], [0.055, 0.035, 0.012], 0);
  },
  // Fish
  (pen, a, b, core) => {
    const outline = Array.from({ length: 22 }, (_, i): Dot => {
      const t = (i / 22) * TAU;
      return [0.12 + Math.cos(t) * 0.72, Math.sin(t) * 0.44];
    });
    outline.forEach(([x, y], i) => pen.at(x, y, 1, (p) => p.limb(i % 2 ? b : a, [[-0.05, 0], [0.05, 0]], [0.035, 0.05], 0), Math.atan2(y, x - 0.12)));
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(a, [[-0.62, 0], [-0.98, s * (0.12 + k * 0.17)]], [0.022, 0.045], 0);
    for (const x of [-0.24, 0, 0.24]) pen.arc(b, 0.055, x, 0, 0.17, -1, 1);
    pen.disc(core, 0.52, -0.1, 0.075);
  },
  // Heart
  (pen, a, b, core) => {
    for (const [r, gap, size] of [[0.92, 0.235, 0.072], [0.5, 0.25, 0.055]]) {
      // Even steps along the line, whatever the speed of the curve
      let [way, count] = [gap, 0];
      for (let i = 1; i < 200; i++) {
        const [p, q] = [heartAt(((i - 1) / 200) * TAU, r), heartAt((i / 200) * TAU, r)];
        way += Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (way < gap) continue;
        way -= gap;
        pen.disc(r < 0.6 ? core : count++ % 2 ? b : a, ...q, size);
      }
    }
  },
  // Willow
  (pen, a, b, core) => {
    for (let i = 0; i < 8; i++) {
      const x = (i - 3.5) / 3.5;
      pen.limb(i % 2 ? b : a, [[0, -0.42], [x * 0.55, -0.74 + Math.abs(x) * 0.16], [x * 0.86, -0.1], [x * 0.92, 0.72 - Math.abs(x) * 0.2]], [0.026, 0.045, 0.05, 0.012], 0);
    }
    for (let i = 0; i < 8; i++) pen.disc(core, ((i - 3.5) / 3.5) * 0.92, 0.82 - Math.abs((i - 3.5) / 3.5) * 0.2, 0.04);
  },
  // Star
  (pen, a, b, core) => {
    pen.poly(a, star(1, 8, 0.6), 0);
    pen.poly(b, star(0.7, 8, 0.6), 0);
    pen.poly(core, star(0.38, 8, 0.6), 0);
    beads(pen, a, 8, 0.9, 0.05, 0);
  },
  // Peony: fat petals
  (pen, a, b, core) => {
    for (const [r, count, size, color] of [[0.66, 9, 0.26, a], [0.4, 7, 0.2, b]] as const) for (let i = 0; i < count; i++) {
      const angle = (i / count) * TAU + r;
      pen.ball(color, ...polar(r, angle), size, size * 0.62, angle, 0);
    }
    pen.disc(core, 0, 0, 0.2);
  },
  // Spinning wheel
  (pen, a, b, core) => {
    for (let i = 0; i < 8; i++) {
      const at = (i / 8) * TAU;
      pen.limb(i % 2 ? b : a, [polar(0.14, at), polar(0.5, at + 0.5), polar(0.8, at + 1.1), polar(0.94, at + 1.7)], [0.03, 0.062, 0.055, 0.012], 0);
    }
    pen.disc(core, 0, 0, 0.12);
  },
  // Dandelion: little stars on stems
  (pen, a, b, core) => {
    rays(pen, a, 12, 0.1, 0.7, 0.02);
    for (let i = 0; i < 12; i++) pen.at(...polar(0.84, (i / 12) * TAU), 1, (p) => p.poly(i % 2 ? b : core, star(0.15), 0), i);
    pen.disc(core, 0, 0, 0.11);
  },
  // A frog's face, the masterpiece
  (pen, a, b, core) => {
    for (let i = 0; i < 20; i++) {
      const t = (i / 20) * TAU;
      pen.disc(a, Math.cos(t) * 0.86, 0.16 + Math.sin(t) * 0.62, 0.066);
    }
    for (const s of [-1, 1]) {
      for (let i = 0; i < 9; i++) pen.disc(b, ...polar(0.24, (i / 9) * TAU, s * 0.46, -0.52), 0.055);
      pen.disc(core, s * 0.46, -0.52, 0.085);
    }
    for (let i = 0; i < 7; i++) pen.disc(core, ...polar(0.46, Math.PI * (0.18 + i * 0.107), 0, 0.02), 0.055);
  },
  // Crossed comets
  (pen, a, b, core) => {
    for (let i = 0; i < 6; i++) {
      const at = (i / 6) * TAU + 0.3;
      pen.limb(i % 2 ? b : a, [polar(0.12, at), polar(0.78, at)], [0.014, 0.09], 0);
      pen.disc(core, ...polar(0.84, at), 0.09);
      pen.disc(i % 2 ? a : b, ...polar(0.6, at + Math.PI / 6), 0.05);
    }
  },
];

function drawBurst(pen: Pen, kind: number, colors: readonly [string, string, string], glow: number) {
  for (const [r, a] of [[1.2, 0.09], [0.9, 0.11], [0.56, 0.15]]) pen.disc(withAlpha(colors[0], a * glow), 0, 0, r);
  BURSTS[kind](pen, ...colors);
}

// ── Frogs at work. They stand on y = 0 and are one unit high. ─────────

interface Frog {
  skin: string;
  apron: string;
  print: string;
  cloth: number;
  old: boolean;
}

interface Work {
  hands: readonly [Dot, Dot];
  mood?: Mood;
  held?: Extras['held'];
  tongue?: Dot;
  goggles?: boolean;
  tilt?: number;
}

function drawFrog(pen: Pen, frog: Frog, tones: Tones, { hands, mood = 'smile', held, tongue, goggles = false, tilt = 0 }: Work) {
  const { look } = pen;
  const { skin, apron, print } = frog;
  const belly = lerpColor(skin, look.pale, 0.55);
  for (const s of [-1, 1]) {
    // Folded legs with long feet
    pen.limb(skin, [[s * 0.12, -0.16], [s * 0.3, -0.24], [s * 0.2, -0.04]], [0.08, 0.075, 0.045]);
    for (const dx of [0.02, 0.1, 0.18]) pen.limb(skin, [[s * 0.18, -0.025], [s * (0.2 + dx), 0.0]], [0.026, 0.02]);
  }
  pen.blob(skin, [[-0.13, -0.5], [0.13, -0.5], [0.2, -0.24], [0.17, -0.05], [-0.17, -0.05], [-0.2, -0.24]]);
  pen.disc(belly, 0, -0.42, 0.1, 0.07);
  const bib = (c: Ctx) => {
    c.moveTo(-0.09, -0.42);
    c.lineTo(0.09, -0.42);
    c.lineTo(0.11, -0.3);
    c.quadraticCurveTo(0.2, -0.24, 0.18, -0.03);
    c.quadraticCurveTo(0, 0.01, -0.18, -0.03);
    c.quadraticCurveTo(-0.2, -0.24, -0.11, -0.3);
    c.closePath();
  };
  pen.form(apron, bib);
  if (pen.pixel > 40) pen.clip(bib, () => {
    if (frog.cloth === 0) for (const x of [-0.14, -0.05, 0.04, 0.13]) pen.flat(print, x, -0.5, 0.034, 0.6);
    else if (frog.cloth === 1) for (let i = 0; i < 12; i++) pen.disc(print, -0.15 + (i % 4) * 0.1 + (Math.floor(i / 4) % 2) * 0.05, -0.32 + Math.floor(i / 4) * 0.11, 0.022);
    else if (frog.cloth === 2) pen.at(0, -0.17, 1, (p) => p.poly(print, star(0.1), 0));
    else pen.flat(print, -0.2, -0.13, 0.4, 0.05);
  });
  for (const s of [-1, 1]) pen.line(apron, 0.03, [s * 0.08, -0.42], [s * 0.1, -0.5]);
  const head = (p: Pen) => {
    beastHead(p, 'frog', skin, tongue ? 'laugh' : mood);
    if (goggles) for (const s of [-1, 1]) {
      p.line(tones.line, 0.12, [-1.0, -0.5], [1.0, -0.5]);
      p.ball(tones.line, s * 0.5, -0.62, 0.36);
      p.disc(tones.glass, s * 0.5, -0.62, 0.25);
      p.limb(look.pale, [[s * 0.5 - 0.1, -0.7], [s * 0.5, -0.76]], [0.04, 0.04], 0);
    }
    if (frog.old) {
      p.blob(look.pale, [[-0.5, 0.48], [0.5, 0.48], [0.36, 1.1], [0, 1.7], [-0.36, 1.1]]);
      for (const s of [-1, 1]) p.limb(look.pale, [[s * 0.26, -1.02], [s * 0.78, -1.0]], [0.09, 0.06]);
    }
  };
  pen.at(0, -0.68, 0.235, head, tilt, false, 0.1);
  if (tongue) {
    pen.limb(near(look, 355, 0.6), [[0, -0.6], [tongue[0] * 0.5, mix(-0.6, tongue[1], 0.4)], tongue], [0.034, 0.022, 0.034]);
  }
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.13, -0.44];
    const joint = elbow(from, hands[i], 0.18, 0.18, hands[i][1] < -0.5 ? s : -s);
    pen.limb(skin, [from, joint, hands[i]], [0.045, 0.038, 0.032]);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, thing);
    for (const a of [-0.9, 0, 0.9]) pen.limb(skin, [hands[i], polar(0.055, a + (i ? 0 : Math.PI), ...hands[i])], [0.02, 0.02], 0.012);
    pen.disc(skin, hands[i][0], hands[i][1], 0.034);
  }
}

function drawTadpole(pen: Pen, color: string) {
  pen.limb(color, [[-0.08, 0], [-0.24, 0.05], [-0.36, -0.04]], [0.05, 0.035, 0.01]);
  pen.ball(color, 0.04, 0, 0.14, 0.12);
  const dark = distinct(color, [pen.look.ink, pen.look.pale], 90);
  for (const x of [0.02, 0.12]) pen.disc(dark, x, -0.03, 0.02, 0.028);
  pen.arc(dark, 0.016, 0.07, 0.025, 0.03, 0.1, Math.PI - 0.1);
}

/** A paper tube with a cone; stands on y = 0 */
function rocket(pen: Pen, tones: Tones, color: string, print: string, h = 0.42, w = 0.13, stick = false) {
  if (stick) pen.line(tones.wood, 0.026, [w * 0.32, 0], [w * 0.32, h * 0.7]);
  const tube = (c: Ctx) => c.rect(-w / 2, -h, w, h);
  pen.form(color, tube);
  pen.clip(tube, () => {
    for (let i = 0; i < 6; i++) pen.facet(print, [-w, -h + i * 0.13], [w, -h - 0.07 + i * 0.13], [w, -h - 0.01 + i * 0.13], [-w, -h + 0.06 + i * 0.13]);
  });
  pen.poly(print, [[-w * 0.72, -h], [w * 0.72, -h], [0, -h - w * 1.5]]);
}

const sparks = (pen: Pen, colors: readonly string[], r: number, count = 8) => {
  for (let i = 0; i < count; i++) {
    const at = (i / count) * TAU + 0.2;
    pen.limb(colors[i % colors.length], [polar(r * 0.3, at), polar(r, at)], [r * 0.05, r * 0.1], 0);
  }
};

const jar = (pen: Pen, tones: Tones, fill: string, w = 0.26, h = 0.3) => {
  pen.box(tones.glass, -w / 2, -h, w, h, 0.05);
  pen.flat(fill, -w / 2 + 0.018, -h * 0.68, w - 0.036, h * 0.65, [0, 0, 0.035, 0.035]);
  for (const [x, y] of [[-0.05, -0.12], [0.05, -0.07], [0.02, -0.16]]) pen.disc(lerpColor(fill, pen.look.pale, 0.6), x, y, 0.022);
  pen.box(tones.wood, -w / 2 - 0.015, -h - 0.05, w + 0.03, 0.07, 0.015);
};

const bench = (pen: Pen, tones: Tones, w: number, h: number) => {
  for (const s of [-1, 1]) pen.limb(deep(pen.look, tones.wood, 0.3), [[s * w * 0.4, -h], [s * w * 0.42, 0]], [0.034, 0.034]);
  pen.box(tones.wood, -w / 2, -h - 0.05, w, 0.09, 0.02);
};

interface Scene {
  tones: Tones;
  crew: readonly Frog[];
  /** Everybody came to work */
  full: boolean;
  /** Tools and stock lie around */
  stock: boolean;
}

const SCENES: readonly ((pen: Pen, scene: Scene) => void)[] = [
  // Each one is tested on the tongue
  (pen, { tones, crew, full, stock }) => {
    pen.at(-0.32, 0, 1, (p) => {
      drawFrog(p, crew[0], tones, { hands: [[-0.26, -0.16], [0.24, -0.2]], tongue: [0.34, -0.78] });
      p.at(0.4, -0.84, 1, (q) => {
        q.disc(withAlpha(tones.gold, 0.25), 0, 0, 0.24);
        sparks(q, tones.sparks, 0.2);
        q.disc(pen.look.pale, 0, 0, 0.05);
      });
    });
    if (full) pen.at(0.5, 0, 0.94, (p) => drawFrog(p, crew[1], tones, { hands: [[-0.14, -0.3], [0.22, -0.34]], mood: 'open', held: [(h) => h.box(tones.paper, -0.1, -0.17, 0.26, 0.24, 0.02), (h) => h.limb(tones.gold, [[-0.1, 0.02], [0.03, -0.1]], [0.018, 0.018])] }));
    if (stock) pen.at(0.94, 0.03, 0.9, (p) => jar(p, tones, tones.sparks[1]));
  },
  // The store, where a flower has just gone off
  (pen, { tones, crew, full, stock }) => {
    pen.at(0.32, 0.02, 1, (p) => {
      for (const s of [-1, 1]) p.limb(tones.wood, [[s * 0.42, 0], [s * 0.42, -0.92]], [0.03, 0.03]);
      for (const y of [-0.12, -0.5]) p.box(tones.wood, -0.48, y, 0.96, 0.07, 0.01);
      for (const [x, y, k] of [[-0.3, -0.12, 0], [-0.1, -0.12, 1], [0.12, -0.12, 2], [0.32, -0.12, 3], [-0.32, -0.5, 2]] as const) if (stock || k < 2) p.at(x, y, 0.62, (q) => rocket(q, tones, tones.sparks[k % tones.sparks.length], pen.look.pale));
      p.at(0.1, -0.76, 0.42, (q) => drawBurst(q, 7, [tones.sparks[0], tones.gold, pen.look.pale], 1.6));
    });
    if (full) pen.at(-0.54, 0, 1, (p) => drawFrog(p, crew[0], tones, { hands: [[-0.26, -0.72], [0.28, -0.7]], mood: 'open', tilt: -0.12 }));
  },
  // The very old one makes only green ones
  (pen, { tones, crew, stock }) => {
    pen.at(-0.22, 0, 1.06, (p) => drawFrog(p, { ...crew[0], old: true, skin: lerpColor(tones.greens[1], pen.look.pale, 0.2) }, tones, { hands: [[-0.24, -0.3], [0.26, -0.42]], mood: 'shut', held: [null, (h) => h.limb(tones.wood, [[-0.02, 0.06], [0.05, -0.12]], [0.018, 0.016])] }));
    pen.at(0.5, 0.02, 1, (p) => {
      bench(p, tones, 0.72, 0.3);
      for (const [i, x] of [-0.22, 0, 0.22].entries()) if (stock || i < 2) p.at(x, -0.35, 0.78, (q) => rocket(q, tones, tones.greens[i], lerpColor(tones.greens[i], pen.look.pale, 0.55)));
      p.at(0, -0.92, 0.2, (q) => drawBurst(q, 0, [tones.greens[2], tones.greens[1], pen.look.pale], 1.6));
    });
  },
  // Tadpoles carry sparks in a spoon
  (pen, { tones, crew, full }) => {
    const silver = tones.steel;
    pen.limb(silver, [[-0.66, -0.36], [0.2, -0.26]], [0.026, 0.03]);
    pen.form(silver, (c) => c.ellipse(0.42, -0.25, 0.25, 0.1, 0.08, 0, TAU));
    pen.at(0.42, -0.42, 1, (p) => {
      p.disc(withAlpha(tones.gold, 0.26), 0, 0, 0.3);
      sparks(p, tones.sparks, 0.24, 9);
      p.disc(tones.gold, 0, 0.04, 0.08);
    });
    for (const [x, y, i] of [[-0.5, -0.2, 0], [-0.1, -0.15, 1], [0.32, -0.06, 2]] as const) pen.at(x, y, 1.1, (p) => drawTadpole(p, deep(pen.look, tones.greens[i], 0.1)));
    if (full) pen.at(0.98, 0, 0.78, (p) => drawFrog(p, crew[0], tones, { hands: [[-0.26, -0.24], [0.2, -0.78]], mood: 'laugh' }));
  },
  // Filling the tubes, with a funnel and great care
  (pen, { tones, crew, full, stock }) => {
    pen.at(0.34, 0.02, 1, (p) => {
      bench(p, tones, 0.8, 0.26);
      p.at(-0.14, -0.31, 1, (q) => rocketTube(q, tones));
      if (stock) for (const x of [0.12, 0.28]) p.at(x, -0.3, 0.7, (q) => rocket(q, tones, tones.sparks[x > 0.2 ? 0 : 2 % tones.sparks.length], pen.look.pale));
    });
    pen.at(-0.32, 0, 1.02, (p) => drawFrog(p, crew[0], tones, { hands: [[-0.2, -0.34], [0.34, -0.72]], goggles: true, held: [null, (h) => h.at(0.08, 0.02, 0.72, (j) => jar(j, tones, tones.sparks[0]), 1.9)] }));
    if (full) pen.at(0.98, 0, 0.84, (p) => drawFrog(p, crew[1], tones, { hands: [[-0.1, -0.52], [0.12, -0.52]], mood: 'puff' }));
  },
  // Three, two, one: fingers in the ears
  (pen, { tones, crew, full }) => {
    pen.at(-0.08, 0.02, 1.35, (p) => {
      rocket(p, tones, tones.sparks[0], pen.look.pale, 0.5, 0.16);
      p.curve(tones.line, 0.02, [[0, 0], [0.09, 0.03], [0.15, -0.03], [0.21, 0]]);
      p.at(0.23, -0.02, 0.6, (q) => sparks(q, [tones.gold, tones.sparks[1]], 0.14, 7));
    });
    pen.at(-0.64, 0, 0.98, (p) => drawFrog(p, crew[0], tones, { hands: [[-0.27, -0.7], [0.27, -0.7]], mood: 'shut' }));
    if (full) pen.at(0.72, 0, 0.98, (p) => drawFrog(p, crew[1], tones, { hands: [[-0.27, -0.7], [0.27, -0.7]], mood: 'sleep' }));
  },
  // Rolling paper
  (pen, { tones, crew, full, stock }) => {
    pen.at(-0.34, 0, 1, (p) => drawFrog(p, crew[0], tones, { hands: [[-0.2, -0.28], [0.3, -0.34]], mood: 'smile' }));
    pen.at(0.32, 0.02, 1, (p) => {
      bench(p, tones, 0.92, 0.24);
      p.poly(tones.sparks[1], [[-0.34, -0.31], [0.24, -0.31], [0.36, -0.4], [-0.2, -0.4]]);
      for (const x of [-0.14, 0.04, 0.2]) p.at(x, -0.355, 1, (q) => q.poly(pen.look.pale, star(0.04), 0));
      p.limb(tones.sparks[1], [[-0.34, -0.36], [-0.22, -0.46]], [0.06, 0.06]);
      if (stock) for (const [x, y] of [[-0.24, -0.06], [-0.08, -0.06], [-0.16, -0.17]]) p.ball(tones.sparks[x < -0.2 ? 0 : 2 % tones.sparks.length], x, y, 0.075);
    });
    if (full) pen.at(0.92, 0, 0.8, (p) => drawFrog(p, crew[1], tones, { hands: [[-0.2, -0.86], [0.2, -0.86]], mood: 'laugh', held: [null, (h) => h.at(-0.2, -0.06, 0.9, (q) => {
      q.ball(tones.sparks[0], 0, -0.12, 0.17);
      for (const y of [-0.18, -0.06]) q.line(pen.look.pale, 0.03, [-0.15, y], [0.15, y]);
      q.curve(tones.line, 0.022, [[0, -0.28], [0.04, -0.36], [0.1, -0.36]]);
    })] }));
  },
  // The first customer rides away on it
  (pen, { tones, crew, full }) => {
    pen.at(0.06, -0.5, 1.3, (p) => {
      for (const [x, k] of [[-0.42, 0], [-0.54, 1], [-0.66, 2]] as const) p.disc(withAlpha(tones.gold, 0.6 - k * 0.16), x, 0.02 + (k % 2) * 0.05, 0.1 - k * 0.02);
      p.at(-0.3, 0, 1, (q) => sparks(q, [tones.gold, tones.sparks[0]], 0.16, 7));
      p.at(-0.26, 0.05, 1, (q) => rocket(q, tones, tones.sparks[1], pen.look.pale, 0.56, 0.15, true), Math.PI / 2);
    }, -0.22);
    pen.at(0.1, -0.44, 0.86, (p) => drawFrog(p, crew[0], tones, { hands: [[-0.28, -0.74], [0.24, -0.2]], mood: 'laugh' }), -0.2);
    if (full) pen.at(-0.72, 0, 0.84, (p) => drawFrog(p, crew[1], tones, { hands: [[-0.2, -0.26], [0.26, -0.78]], mood: 'open' }));
  },
];

/** An open tube with a funnel in it */
function rocketTube(pen: Pen, tones: Tones) {
  pen.box(tones.sparks[1], -0.09, -0.3, 0.18, 0.3, 0.01);
  for (const y of [-0.24, -0.14]) pen.flat(pen.look.pale, -0.085, y, 0.17, 0.04);
  pen.poly(tones.steel, [[-0.15, -0.46], [0.15, -0.46], [0.03, -0.33], [0.03, -0.26], [-0.03, -0.26], [-0.03, -0.33]]);
}

const ACROSS = 2.95;
const DOWN = 2.2;

// scheme-mode: semantic — bg tints the night marsh, the strong foregrounds become sparks
export const fireworkFactoryFrogs: PatternGenerator = {
  name: 'firework-factory-frogs',
  displayName: 'Firework Factory Frogs',
  description:
    'Frogs in aprons build fireworks on lily pads: each one is tested on the tongue, a flower goes off in the store, a very old frog makes only green ones, and bold bursts shine back from the water.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const burstSize = getParam(options, paramDefs, 'burstSize');
    const workshop = getParam(options, paramDefs, 'workshop');
    const frogs = getParam(options, paramDefs, 'frogs');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 80);
    const [slideX, slideY, first, stride, hue, wave, fire] = rolls(forkRand(rand), 7);
    const placeAt = forkPlaces(rand);
    const frogAt = forkPlaces(rand);
    const burstAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.5, 0.68, 0.86].map((level) => toned(look, look.brights[0], night ? level : level - 0.3)) : look.brights;
    // A dark marsh on dark palettes, a milky one on light palettes
    const sky = night ? near(look, 235, 0.16) : lerpColor(bg, near(look, 215, 0.66), single ? 0.12 : 0.16);
    const water = night ? near(look, 215, 0.28) : lerpColor(near(look, 195, 0.72), bg, 0.3);
    const tones: Tones = {
      sky,
      water,
      wave: lerpColor(water, pale, night ? 0.16 : 0.42),
      pad: near(look, 165, night ? 0.34 : 0.36),
      rim: near(look, 150, night ? 0.5 : 0.58),
      wood: near(look, 28, night ? 0.5 : 0.46),
      steel: lerpColor(ink, pale, 0.7),
      glass: lerpColor(near(look, 200, 0.8), pale, 0.4),
      paper: pale,
      gold: near(look, 46, night ? 0.8 : 0.7),
      line: ink,
      // At least three, in shades of one colour when the palette has no more
      sparks: (colors.length < 3 ? [...colors, ...colors, ...colors] : colors).map((color, i) => toned(look, color, (night ? 0.68 : 0.46) + [0, 0.1, -0.06][i % 3])),
      greens: [near(look, 130, night ? 0.6 : 0.56), near(look, 100, night ? 0.68 : 0.64), near(look, 150, night ? 0.76 : 0.72)],
    };
    const hot = night ? pale : near(look, 40, 0.72);
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offY = (slideY - 0.5) * DOWN;
    const offX = (slideX - 0.5) * ACROSS;
    const step = pick([1, 3, 5, 7], stride);
    const [r0, r1] = [Math.floor((-halfY - offY - 0.8) / DOWN), Math.ceil((halfY - offY + 1.5) / DOWN)];
    const shiftOf = (row: number) => offX + wrap(row, 2) * ACROSS * 0.5;
    const line = (row: number, x: number) => offY + row * DOWN + Math.sin(x * 1.2 + row * 2 + wave * TAU) * 0.05;
    for (let row = r0; row <= r1; row++) {
      const shift = shiftOf(row);
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      const y = offY + row * DOWN;
      const burstOf = (col: number) => {
        const [a, b, c, d] = rolls(burstAt(row, col), 4);
        const start = Math.floor(a * tones.sparks.length);
        const one = distinct(sky, [tones.sparks[start], ...tones.sparks, pale, ink], 80);
        const two = distinct(one, [tones.sparks[(start + 1 + Math.floor(b * 2)) % tones.sparks.length], ...tones.sparks, pale, ink].filter((color) => contrastRatio(color, sky) > 1.4).concat(night ? pale : ink), 80);
        return { kind: wrap(col * 5 + row * 7 + Math.floor(fire * BURSTS.length), BURSTS.length), colors: [one, two, distinct(one, [hot, pale, ink].filter((color) => contrastRatio(color, sky) > 1.3).concat(ink), 60)] as const, turn: (c - 0.5) * 0.5, r: (0.62 + d * 0.1) * burstSize };
      };
      // The marsh of this row covers the feet of the row behind
      pen.form(water, (c) => {
        c.moveTo(-halfX - 0.3, y + 1.0);
        for (let x = -halfX - 0.3; x <= halfX + 0.5; x += 0.24) c.lineTo(x, line(row, x) - 0.14);
        c.lineTo(halfX + 0.5, y + 1.0);
        c.closePath();
      }, 0.016);
      // Smoke lies over the water, and above it the next sky begins
      for (const [up, tone] of [[0, lerpColor(water, sky, 0.5)], [0.13, sky]] as const) pen.form(tone, (c) => {
        const puff = 0.42;
        for (let i = Math.floor((-halfX - offX) / puff) - 1; i * puff + offX < halfX + puff; i++) {
          const r = [0.3, 0.24, 0.34, 0.26, 0.29][wrap(i * 2 + row + (up ? 1 : 0), 5)];
          c.moveTo(i * puff + offX + up + r, y + 0.82 + up);
          c.arc(i * puff + offX + up, y + 0.82 + up, r, 0, TAU);
        }
        c.rect(-halfX - 0.2, y + 0.8 + up, halfX * 2 + 0.4, 0.5);
      }, 0);
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS + ACROSS * 0.5;
        if (x < -halfX - 1.3 || x > halfX + 1.3) continue;
        // The burst shines in the water, too, broken into stripes
        const burst = burstOf(col);
        for (let i = 0; i < 4; i++) {
          const w = [0.5, 0.36, 0.44, 0.2][i];
          pen.limb(lerpColor(water, burst.colors[i % 2], night ? 0.6 : 0.55), [[x - w + (i % 2) * 0.1, y + i * 0.13], [x + w - ((i + 1) % 2) * 0.08, y + i * 0.13]], [0.03, 0.03], 0);
        }
        pen.at(x, y - 1.02, burst.r, (p) => drawBurst(p, burst.kind, burst.colors, night ? 1.3 : 1), [3, 4, 2, 5, 10].includes(burst.kind) ? burst.turn * 0.4 : burst.turn);
        pen.curve(lerpColor(sky, burst.colors[0], 0.5), 0.022, [[x + 0.02, y - 1.02 + burst.r * 0.95], [x - 0.02, y - 0.3], [x + 0.01, y - 0.14]]);
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        const [flip, more, tools, a, b, c] = rolls(placeAt(row, col), 6);
        if (x < -halfX - 1.5 || x > halfX + 1.5) continue;
        for (const [k, w] of [[0.34, 0.5], [0.46, 0.3]]) pen.limb(tones.wave, [[x - 0.5 + a * 0.3 - w, y + k], [x - 0.5 + a * 0.3 + w, y + k]], [0.012, 0.012], 0);
        // Reeds on one side
        const side = flip < 0.5 ? -1 : 1;
        for (const [i, dx] of [1.3, 1.4, 1.19].entries()) {
          const px = x + side * dx;
          const high = [0.5, 0.36, 0.3][i] + b * 0.12;
          pen.limb(tones.rim, [[px, y + 0.1], [px + side * 0.03, y - high]], [0.022, 0.014]);
          if (i < 2) pen.limb(tones.wood, [[px + side * 0.025, y - high + 0.16], [px + side * 0.03, y - high - 0.02]], [0.045, 0.045]);
        }
        // The lily pad with a notch
        pen.form(tones.pad, (d) => {
          d.ellipse(x, y + 0.08, 1.1, 0.2, 0, 0.5, TAU + 0.32);
          d.lineTo(x + 0.4, y + 0.08);
          d.closePath();
        });
        pen.stroke(tones.rim, 0.035, (d) => d.ellipse(x, y + 0.06, 0.98, 0.15, 0, 0.62, TAU + 0.2));
        if (c < 0.5) pen.at(x - side * 0.98, y + 0.17, 1, (p) => {
          const petal = lerpColor(near(look, 345, 0.7), pale, 0.4);
          for (const t of [-0.9, 0.9, -0.45, 0.45, 0]) p.at(0, 0, 1, (q) => q.blob(petal, [[0, 0], [0.055, -0.1], [0, -0.23], [-0.055, -0.1]]), t);
        });
        const crew = [0, 1].map((i): Frog => {
          const [e, f, g, h] = rolls(frogAt(row, col, i), 4);
          const skin = distinct(tones.pad, [e < 0.7 ? tones.greens[Math.floor(e * 4) % 3] : near(look, e < 0.85 ? 48 : 18, 0.66), ...tones.greens, lerpColor(tones.greens[2], pale, 0.4)], 30);
          const apron = distinct(skin, [tones.sparks[Math.floor(f * tones.sparks.length)], ...tones.sparks, pale, ink], 95);
          return { skin, apron, print: distinct(apron, [g < 0.6 ? pale : tones.gold, pale, ink], 80), cloth: Math.floor(h * 4), old: false };
        });
        const serial = wrap(col * step + row * 3 + Math.floor(first * SCENES.length), SCENES.length);
        pen.disc(withAlpha(ink, 0.2), x, y + 0.07, 0.86, 0.09);
        pen.at(x - (flip < 0.5 ? -0.08 : 0.08), y + 0.06, 1.12, (p) => SCENES[serial](p, { tones, crew, full: more < frogs, stock: tools < workshop }), 0, flip < 0.5);
      }
      // The moon keeps its distance: small, high and in every third gap only
      const moonCol = wrap(row + Math.floor(hue * 3), 3);
      for (let col = from; col <= to; col++) if (wrap(col, 3) === moonCol) {
        const x = shift + col * ACROSS + 0.1;
        pen.at(x, y - DOWN + 0.86, 0.17, (p) => {
          const moon = night ? lerpColor(tones.gold, pale, 0.5) : lerpColor(tones.gold, pale, 0.2);
          p.ball(moon, 0, 0, 1);
          for (const [mx, my, r] of [[-0.5, 0.4, 0.16], [0.5, 0.5, 0.12], [0.1, -0.6, 0.13]]) p.disc(deep(look, moon, 0.18), mx, my, r);
          for (const s of [-1, 1]) p.disc(ink, s * 0.3, -0.1, 0.11, 0.14);
          p.disc(ink, 0, 0.3, 0.12, 0.15);
        }, 0, false, 0.1);
      }
    }
    ctx.restore();
  },
};
