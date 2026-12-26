import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'raySize', label: 'Ray Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gliding', label: 'Gliding (straight to loops)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'bay', label: 'Life in the Bay', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const nth = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span, 0, 1);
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

const DOWN = Math.PI / 2;

interface Kit {
  look: Look;
  /** Backs of the rays */
  backs: string[];
  brights: string[];
  skins: string[];
  hairs: string[];
  belly: string;
  foam: string;
  shade: string;
  deepSea: string;
  gliding: number;
  here: (index: number) => boolean;
}

// ── Rays, half a wing span is one unit, they swim up ─────────

interface Wing {
  /** 1 is spread flat, less is lifted */
  reach: number;
  /** How far the tip lies behind */
  back: number;
}

interface Ray {
  back: string;
  mark: string;
  left: Wing;
  right: Wing;
  /** Seen from below */
  below?: boolean;
  spots: number;
  mood?: 'calm' | 'wide' | 'glad';
  tail?: number;
}

const wingEdge = ({ reach: r, back: b }: Wing): Dot[] => [
  [0.13, -0.36], [0.24, -0.31], [0.46, -0.27 + b * 0.05], [0.74 * r, -0.17 + b * 0.35], [0.94 * r, 0.0 + b * 0.8], [1.03 * r, 0.2 + b], [0.98 * r, 0.23 + b], [0.8 * r, 0.12 + b * 0.75], [0.56 * r, 0.1 + b * 0.35], [0.34, 0.2], [0.19, 0.33], [0.07, 0.42],
];

const rayOutline = ({ left, right }: Ray): Dot[] => [[0, -0.345], ...wingEdge(right), ...wingEdge(left).map(([x, y]): Dot => [-x, y]).reverse()];

const flip = (points: readonly Dot[], side: number) => points.map(([x, y]): Dot => [x * side, y]);

/** Invented patterns, the same on both wings */
function wingSpots(pen: Pen, kind: number, color: string, { reach, back }: Wing, side: number) {
  const on = (x: number, y: number): Dot => [side * (x < 0.4 ? x : mix(0.4, x * reach, (x - 0.4) / 0.6)), y + back * Math.max(0, x - 0.4) * 1.3];
  if (kind === 0) for (const [x, y, r] of [[0.3, 0.06, 0.038], [0.42, 0.0, 0.032], [0.54, -0.04, 0.028], [0.66, -0.03, 0.022], [0.38, -0.12, 0.026], [0.26, 0.17, 0.028], [0.5, -0.15, 0.022]] as const) pen.disc(color, ...on(x, y), r);
  if (kind === 1) for (const [x, y, r] of [[0.32, 0.05, 0.075], [0.54, -0.04, 0.056], [0.72, 0.0, 0.038]] as const) {
    pen.arc(color, 0.022, ...on(x, y), r, 0, TAU);
    pen.disc(color, ...on(x, y), r * 0.32);
  }
  if (kind === 2) for (const k of [0, 1, 2]) pen.curve(color, 0.024, [on(0.2, 0.2 - k * 0.12), on(0.44, 0.02 - k * 0.075), on(0.66, -0.0 - k * 0.05), on(0.84 - k * 0.05, 0.06 - k * 0.03)]);
  if (kind === 3) for (const [x, y, r] of [[0.32, 0.05, 0.05], [0.55, -0.05, 0.042], [0.72, 0.02, 0.03]] as const) {
    const [cx, cy] = on(x, y);
    for (let i = 0; i < 5; i++) pen.disc(color, ...polar(r, i * (TAU / 5) + x * 5, cx, cy), r * 0.52);
  }
  if (kind === 4) for (const [x, y, r] of [[0.28, 0.1, 0.05], [0.4, 0.0, 0.05], [0.53, -0.06, 0.044], [0.65, -0.05, 0.036], [0.76, 0.01, 0.028]] as const) {
    const [cx, cy] = on(x, y);
    pen.facet(color, [cx, cy - r], [cx + r * 0.7, cy], [cx, cy + r], [cx - r * 0.7, cy]);
  }
}

function rayEye(pen: Pen, x: number, y: number, side: number, mood: Ray['mood'], size = 0.045) {
  const { look } = pen;
  if (mood === 'glad') {
    pen.arc(look.pale, 0.02, x, y + 0.01, size * 0.8, Math.PI, TAU);
    return;
  }
  const r = mood === 'wide' ? size * 1.35 : size;
  pen.ball(look.pale, x, y, r, r, 0, 0.014);
  pen.disc(look.ink, x + side * r * 0.12, y - r * 0.25, r * 0.55);
  pen.disc(look.pale, x + side * r * 0.12 + r * 0.16, y - r * 0.45, r * 0.18);
}

function drawRay(pen: Pen, kit: Kit, ray: Ray) {
  const { look, belly } = kit;
  const { back, mark, below, spots, mood, tail = 0.1 } = ray;
  const outline = rayOutline(ray);
  const skin = below ? belly : back;
  pen.limb(below ? deep(look, belly, 0.4) : back, [[0, 0.36], [tail * 0.3, 0.62], [tail, 0.86], [tail * 2, 1.08]], [0.034, 0.02, 0.013, 0.006], 0.022);
  // Fins beside the mouth
  for (const side of [-1, 1]) pen.blob(below ? light(look, back, 0.25) : back, flip([[0.1, -0.31], [0.12, -0.44], [0.075, -0.56], [0.13, -0.585], [0.19, -0.5], [0.2, -0.36]], side), 0.022);
  pen.form(skin, (c) => traceSmooth(c, outline), 0.03, deep(look, back, 0.7));
  pen.clip((c) => traceSmooth(c, outline), () => {
    for (const [side, wing] of [[1, ray.right], [-1, ray.left]] as const) {
      if (below) {
        // A dark hem along the back of the wing
        pen.curve(back, 0.1, flip(wingEdge(wing).slice(4), side));
        for (let i = 0; i < 4; i++) pen.curve(deep(look, belly, 0.5), 0.015, flip([[0.085, -0.17 + i * 0.068], [0.13, -0.185 + i * 0.066], [0.185 - i * 0.012, -0.17 + i * 0.066]], side));
        wingSpots(pen, spots, back, wing, side);
      } else {
        // Pale shoulders, and light on the front edge
        pen.curve(light(look, back, 0.22), 0.07, flip(wingEdge(wing).slice(1, 5), side));
        pen.blob(mark, flip([[0.09, -0.21], [0.2, -0.27], [0.4, -0.2], [0.33, -0.12], [0.2, -0.13], [0.12, -0.08]], side), 0);
        wingSpots(pen, spots, mark, wing, side);
        // A lifted tip shows its pale side
        if (wing.reach < 0.86) pen.blob(belly, flip([[0.8 * wing.reach, -0.13 + wing.back * 0.45], [0.94 * wing.reach, wing.back * 0.8], [1.03 * wing.reach, 0.2 + wing.back], [0.9 * wing.reach, 0.14 + wing.back], [0.76 * wing.reach, 0.0 + wing.back * 0.6]], side), 0.014);
      }
    }
    if (below) {
      pen.blob(deep(look, belly, 0.12), [[0, 0.02], [0.1, 0.1], [0.06, 0.28], [0, 0.36], [-0.06, 0.28], [-0.1, 0.1]], 0);
      for (const [x, y, r] of [[0, 0.1, 0.028], [0.05, 0.18, 0.02], [-0.045, 0.2, 0.024], [0.01, 0.27, 0.016]] as const) pen.disc(back, x, y, r);
    } else {
      pen.curve(deep(look, back, 0.35), 0.02, [[0, -0.08], [0, 0.12], [0, 0.36]]);
      pen.blob(deep(look, back, 0.3), [[-0.025, 0.26], [0, 0.2], [0.025, 0.26], [0.018, 0.36], [-0.018, 0.36]], 0);
    }
  });
  if (below) {
    pen.curve(deep(look, back, 0.3), 0.024, mood === 'wide' ? [[-0.09, -0.275], [0, -0.25], [0.09, -0.275]] : [[-0.13, -0.29], [-0.07, -0.245], [0, -0.232], [0.07, -0.245], [0.13, -0.29]]);
    for (const side of [-1, 1]) {
      rayEye(pen, side * 0.205, -0.315, side, mood === 'glad' ? 'calm' : mood, 0.036);
      pen.disc(withAlpha(near(look, 5, 0.6), 0.8), side * 0.165, -0.235, 0.026, 0.017);
    }
  } else for (const side of [-1, 1]) rayEye(pen, side * 0.178, -0.33, side, mood);
}

// ── Others in the bay ─────────

function smallFish(pen: Pen, color: string, trim: string) {
  pen.poly(trim, [[-0.08, 0], [-0.17, -0.07], [-0.145, 0], [-0.17, 0.07]], 0.014);
  pen.blob(color, [[0.13, 0], [0.05, -0.06], [-0.05, -0.05], [-0.11, 0], [-0.05, 0.05], [0.05, 0.06]], 0.016);
  for (const x of [-0.04, 0.02]) pen.line(trim, 0.022, [x, -0.035], [x, 0.035]);
  pen.disc(pen.look.pale, 0.075, -0.012, 0.018);
  pen.disc(pen.look.ink, 0.08, -0.012, 0.01);
}

interface Swimmer {
  skin: string;
  hair: string;
  suit: string;
  trim: string;
  long: boolean;
}

const swimmerOf = (kit: Kit, id: number): Swimmer => {
  const skin = nth(kit.skins, id * 2 + 1);
  const suit = distinct(skin, [nth(kit.brights, id), nth(kit.brights, id + 1), kit.look.ink], 95);
  return { skin, suit, hair: distinct(skin, [nth(kit.hairs, id * 3), kit.look.ink], 60), trim: distinct(suit, [kit.look.pale, nth(kit.brights, id + 2), kit.look.ink], 95), long: id % 3 === 0 };
};

/** From above: face down and holding on, or on the back and waving */
function drawSwimmer(pen: Pen, kit: Kit, { skin, hair, suit, trim, long }: Swimmer, rides: boolean) {
  const { look } = kit;
  const fins = trim;
  for (const side of [-1, 1]) {
    const foot: Dot = rides ? [side * 0.07 + 0.01, 0.4] : [side * 0.1, 0.38];
    pen.poly(fins, [[foot[0] - 0.028, foot[1]], [foot[0] + 0.028, foot[1]], [foot[0] + 0.06 + side * 0.02, foot[1] + 0.2], [foot[0] - 0.06 + side * 0.02, foot[1] + 0.2]], 0.016);
    pen.limb(skin, [[side * 0.05, 0.14], [side * 0.07, 0.28], foot], [0.045, 0.036, 0.026], 0.016);
    pen.limb(suit, [[side * 0.045, 0.1], [side * 0.062, 0.24]], [0.05, 0.043], 0.016);
  }
  const hands: Dot[] = rides ? [[-0.15, -0.3], [0.15, -0.3]] : [[-0.27, 0.06], [0.24, -0.34]];
  hands.forEach((hand, i) => {
    const side = i ? 1 : -1;
    const shoulder: Dot = [side * 0.085, -0.07];
    const bend: Dot = rides ? [side * 0.19, -0.16] : [side * 0.2, i ? -0.14 : 0.0];
    pen.limb(skin, [shoulder, bend, hand], [0.034, 0.028, 0.024], 0.016);
    pen.limb(suit, [shoulder, between(shoulder, bend, 0.75)], [0.042, 0.038], 0.016);
    pen.disc(skin, ...hand, 0.032);
    if (!rides && i) for (const [dx, dy] of [[-0.03, -0.035], [0.002, -0.046], [0.034, -0.032]] as const) pen.limb(skin, [hand, [hand[0] + dx, hand[1] + dy]], [0.012, 0.01], 0.012);
  });
  pen.blob(suit, [[-0.1, -0.1], [0, -0.115], [0.1, -0.1], [0.085, 0.03], [0.092, 0.15], [0, 0.19], [-0.092, 0.15], [-0.085, 0.03]], 0.018);
  pen.line(trim, 0.022, [-0.07, 0.03], [0.07, 0.03]);
  const [hx, hy] = [0, -0.185];
  if (rides) {
    if (long) pen.limb(hair, [[0, -0.16], [0.03, -0.04], [0.0, 0.07]], [0.05, 0.036, 0.012], 0.016);
    pen.ball(hair, hx, hy, 0.078, 0.086, 0, 0.018);
    pen.arc(light(look, hair, 0.4), 0.014, hx, hy, 0.05, -2.4, -1.2);
    pen.line(trim, 0.022, [-0.076, hy - 0.02], [0.076, hy - 0.02]);
    pen.limb(near(look, 30, 0.7), [[0.075, hy - 0.05], [0.105, hy + 0.02], [0.1, hy + 0.13]], [0.015, 0.015, 0.015], 0.014);
    return;
  }
  if (long) for (const side of [-1, 1]) pen.limb(hair, [[side * 0.05, hy], [side * 0.11, hy + 0.05], [side * 0.13, hy - 0.05]], [0.04, 0.03, 0.01], 0.014);
  pen.ball(hair, hx, hy - 0.016, 0.088, 0.088, 0, 0.018);
  pen.disc(skin, hx, hy + 0.012, 0.072, 0.066);
  pen.box(light(look, near(look, 200, 0.75), 0.4), hx - 0.062, hy - 0.026, 0.124, 0.05, 0.02, 0.018);
  for (const side of [-1, 1]) pen.disc(look.ink, hx + side * 0.028, hy, 0.011);
  pen.arc(deep(look, skin, 0.75), 0.013, hx, hy + 0.03, 0.026, 0.3, Math.PI - 0.3);
  pen.limb(near(look, 30, 0.7), [[-0.066, hy + 0.03], [-0.115, hy - 0.02], [-0.11, hy - 0.13]], [0.014, 0.014, 0.014], 0.014);
}

/** From above, it swims up */
function turtle(pen: Pen, kit: Kit) {
  const { look } = kit;
  const skin = near(look, 130, look.night ? 0.62 : 0.6);
  const shell = near(look, 40, look.night ? 0.55 : 0.5);
  for (const side of [-1, 1]) {
    pen.blob(skin, flip([[0.17, -0.17], [0.32, -0.25], [0.47, -0.12], [0.5, 0.05], [0.38, -0.02], [0.2, -0.05]], side), 0.022);
    pen.blob(skin, flip([[0.13, 0.2], [0.24, 0.26], [0.27, 0.4], [0.17, 0.36], [0.08, 0.27]], side), 0.022);
    for (const [x, y] of [[0.32, -0.15], [0.41, -0.05]] as const) pen.disc(deep(look, skin, 0.35), side * x, y, 0.024);
  }
  pen.limb(skin, [[0, -0.2], [0, -0.38]], [0.07, 0.088], 0.022);
  pen.ball(shell, 0, 0.03, 0.235, 0.29, 0, 0.026);
  const plate = light(look, shell, 0.4);
  for (const y of [-0.12, 0.04, 0.19]) pen.poly(plate, [[-0.06, y - 0.055], [0.06, y - 0.055], [0.09, y], [0.06, y + 0.055], [-0.06, y + 0.055], [-0.09, y]], 0);
  for (const side of [-1, 1]) for (const y of [-0.06, 0.1]) pen.poly(plate, flip([[0.12, y - 0.045], [0.18, y - 0.03], [0.19, y + 0.04], [0.12, y + 0.045]], side), 0);
  for (const side of [-1, 1]) rayEye(pen, side * 0.066, -0.42, side, 'wide', 0.032);
}

/** Sits on the sand and claps */
function crab(pen: Pen, kit: Kit) {
  const { look } = kit;
  const red = near(look, 12, 0.56);
  for (const side of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.limb(red, [[side * 0.13, 0.03 + k * 0.03], [side * (0.27 - k * 0.02), 0.0 + k * 0.06], [side * (0.3 - k * 0.03), 0.12 + k * 0.045]], [0.018, 0.015, 0.008], 0.014);
    pen.limb(red, [[side * 0.13, -0.04], [side * 0.22, -0.13], [side * 0.1, -0.25]], [0.024, 0.022, 0.02], 0.016);
    pen.at(side * 0.075, -0.29, 1, (p) => {
      p.blob(red, [[0.02, 0.06], [-0.05, 0.0], [-0.055, -0.09], [-0.005, -0.03], [0.045, -0.1], [0.07, -0.01]], 0.018);
    }, side * 0.1, side < 0);
    pen.limb(red, [[side * 0.05, -0.05], [side * 0.06, -0.14]], [0.012, 0.012], 0.014);
    rayEye(pen, side * 0.062, -0.155, 0, 'calm', 0.034);
    for (const k of [0, 1]) pen.line(look.night ? look.pale : look.ink, 0.014, polar(0.2, -DOWN + side * (0.75 + k * 0.42), 0, -0.3), polar(0.27, -DOWN + side * (0.75 + k * 0.42), 0, -0.3));
  }
  pen.blob(red, [[-0.17, -0.0], [-0.1, -0.08], [0.1, -0.08], [0.17, 0.0], [0.11, 0.1], [-0.11, 0.1]], 0.02);
  pen.arc(deep(look, red, 0.7), 0.016, 0, 0.0, 0.055, 0.35, Math.PI - 0.35);
}

function starfish(pen: Pen, color: string) {
  pen.blob(color, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.06 : 0.14, (i * TAU) / 10 + 0.3)), 0.016);
  for (let i = 0; i < 5; i++) for (const r of [0.04, 0.08]) pen.disc(light(pen.look, color, 0.5), ...polar(r, (i * TAU) / 5 + 0.3), 0.012);
}

function shell(pen: Pen, color: string) {
  pen.form(color, (c) => {
    c.moveTo(0, 0.1);
    c.lineTo(-0.11, -0.01);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.11 + 0.044 * i + 0.01, -0.09 - 0.03 * Math.sin(((i + 0.5) / 5) * Math.PI), -0.11 + 0.044 * (i + 1), -0.01 - 0.05 * Math.sin(((i + 1) / 5) * Math.PI));
    c.closePath();
  }, 0.016);
  for (const x of [-0.055, 0, 0.055]) pen.line(deep(pen.look, color, 0.4), 0.011, [x * 0.25, 0.07], [x, -0.025]);
}

/** Bubbles along a curve, larger ones first */
function bubbles(pen: Pen, color: string, points: readonly Dot[]) {
  points.forEach(([x, y], i) => pen.arc(color, 0.016, x, y, 0.045 - (i / points.length) * 0.028, 0, TAU));
}

/** A ring of foam where something came out of the water */
function splash(pen: Pen, foam: string, hole: string) {
  pen.disc(hole, 0, 0.02, 0.86, 0.84);
  const clouds = Array.from({ length: 30 }, (_, i) => ({ at: polar(0.88 + 0.07 * Math.sin(i * 2.3), (i / 30) * TAU), r: 0.135 + 0.04 * Math.sin(i * 4.1) }));
  for (const { at, r } of clouds) pen.form(foam, (c) => c.arc(...at, r, 0, TAU), 0.032, lerpColor(foam, hole, 0.75));
  for (const { at, r } of clouds) pen.disc(foam, ...at, r);
  for (const { at, r } of clouds) if (r > 0.15) pen.arc(lerpColor(foam, hole, 0.4), 0.016, ...at, r * 0.55, 0.6, 2.6);
  for (let i = 0; i < 9; i++) pen.arc(foam, 0.02, ...polar(0.62 - 0.05 * Math.sin(i * 5), (i / 9) * TAU + 0.2), 0.03, 0, TAU);
  for (let i = 0; i < 11; i++) pen.disc(foam, ...polar(1.1 + 0.06 * Math.sin(i * 5), (i / 11) * TAU + 0.2), 0.034 - 0.012 * Math.sin(i * 3));
}

// ── The bay ─────────

interface Stage {
  /** Draws a ray and its shadow in the frame of the scene */
  ray: (pen: Pen, ray: Ray, x: number, y: number, size: number, turn?: number, high?: number, over?: (pen: Pen) => void, under?: (pen: Pen) => void) => void;
}

type Scene = (pen: Pen, kit: Kit, id: number, stage: Stage) => void;

const rayOf = (kit: Kit, id: number, more: Partial<Ray> = {}): Ray => {
  const back = nth(kit.backs, id);
  const lift = kit.gliding;
  const [a, b] = [((id * 37) % 10) / 10, ((id * 53) % 10) / 10];
  return {
    back, mark: distinct(back, [nth([kit.belly, ...kit.brights.map((color) => light(kit.look, color, 0.45))], id * 3), kit.belly], 90),
    left: { reach: 1 - a * 0.36 * lift, back: (b - 0.5) * 0.4 * lift }, right: { reach: 1 - b * 0.36 * lift, back: (a - 0.4) * 0.4 * lift },
    spots: id % 5, tail: (a - 0.5) * 0.3, ...more,
  };
};

const SCENES: Scene[] = [
  // Small fish travel in the shade
  (pen, kit, id, { ray }) => ray(pen, rayOf(kit, id), 0, 0, 1, 0, 0.34, undefined, (p) => {
    for (const [k, x, y] of [[0, 0.3, 0.42], [1, 0.62, 0.36], [2, -0.02, 0.52], [3, 0.46, 0.62], [4, 0.12, 0.72]] as const) if (kit.here(k % 2)) p.at(x, y, 0.95, (q) => smallFish(q, nth(kit.brights, id + 1), kit.belly), -DOWN + 0.2 * Math.sin(k * 3));
  }),
  // A turn in the air of the water: the pale side is up, the way behind is a loop of bubbles
  (pen, kit, id, { ray }) => {
    const loop = 0.4 + kit.gliding * 0.5;
    ray(pen, rayOf(kit, id, { below: true, mood: 'glad', left: { reach: 1 - 0.3 * kit.gliding, back: 0.1 }, right: { reach: 1, back: -0.12 * kit.gliding } }), 0, 0, 0.96, 0, 0.26);
    bubbles(pen, kit.foam, Array.from({ length: 11 }, (_, i) => polar(loop * 0.62, 0.35 + i * 0.36, -loop * 0.56, 0.62)));
  },
  // Somebody has a lift
  (pen, kit, id, { ray }) => ray(pen, rayOf(kit, id, { mood: 'glad', left: { reach: 0.96, back: 0 }, right: { reach: 0.96, back: 0 } }), 0, 0, 1.06, 0, 0.36, (p) => {
    if (kit.here(0)) p.at(0.0, 0.1, 0.92, (q) => drawSwimmer(q, kit, swimmerOf(kit, id), true));
  }),
  // The turtle is overtaken
  (pen, kit, id, { ray }) => {
    ray(pen, rayOf(kit, id, { left: { reach: 0.78, back: 0.24 }, right: { reach: 0.78, back: 0.24 } }), -0.18, -0.1, 0.92, 0, 0.28);
    for (const [x, y] of [[-0.6, 0.62], [-0.36, 0.76], [0.06, 0.74]] as const) pen.line(kit.foam, 0.024, [x, y], [x, y + 0.26]);
    if (kit.here(0)) pen.at(0.64, 0.46, 0.74, (p) => turtle(p, kit), 0.12);
  },
  // A mother and a small one
  (pen, kit, id, { ray }) => {
    ray(pen, rayOf(kit, id), -0.1, -0.06, 0.94, 0, 0.3);
    ray(pen, rayOf(kit, id, { spots: (id + 2) % 5, mood: 'wide', left: { reach: 0.8, back: 0.05 }, right: { reach: 0.94, back: 0.1 } }), 0.5, 0.66, 0.4, 0.2, 0.16);
  },
  // One flies out of the water, just to look
  (pen, kit, id, { ray }) => {
    splash(pen, kit.foam, kit.deepSea);
    ray(pen, rayOf(kit, id, { below: true, mood: 'wide', left: { reach: 0.82, back: -0.14 }, right: { reach: 0.82, back: -0.14 } }), 0, -0.08, 1.02, 0, 0.16);
    for (const [x, y] of [[0.5, 0.42], [-0.46, 0.5], [0.2, 0.66], [-0.2, 0.7]] as const) pen.blob(kit.foam, [[x, y - 0.06], [x + 0.03, y + 0.02], [x, y + 0.045], [x - 0.03, y + 0.02]], 0.012);
  },
  // Two are playing kites
  (pen, kit, id, { ray }) => {
    ray(pen, rayOf(kit, id, { left: { reach: 0.72, back: 0.1 }, right: { reach: 0.94, back: -0.06 } }), -0.38, -0.12, 0.66, -0.5, 0.26);
    ray(pen, rayOf(kit, id + 2, { below: true, mood: 'glad', left: { reach: 0.94, back: -0.06 }, right: { reach: 0.74, back: 0.1 } }), 0.44, 0.16, 0.66, Math.PI - 0.5, 0.26);
  },
];

// scheme-mode: semantic
export const mantaRayGliders: PatternGenerator = {
  name: 'manta-ray-gliders',
  displayName: 'Manta Ray Gliders',
  description: 'Manta rays glide over the scalloped sand of the bay like large kites: loops, fish in their shade, a passenger with a snorkel, one that flies out of the water to look, a turtle that is overtaken and a crab that applauds',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const raySize = getParam(options, paramDefs, 'raySize');
    const gliding = getParam(options, paramDefs, 'gliding');
    const bay = getParam(options, paramDefs, 'bay');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 54);
    const [slideX, slideY, firstScene, firstBack, wind] = rolls(forkRand(rand), 5);
    const sceneAt = forkPlaces(rand);
    const gapAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Colours
    const level = (day: number, dark: number) => (night ? dark : day);
    const sea = near(look, 185, level(0.8, 0.2));
    const sand = night ? near(look, 200, 0.42) : near(look, 45, 0.9);
    const warm = hasWarmth(fgColors) && !single;
    const strong = single ? [0.5, 0.3, 0.7].map((by) => toned(look, brights[0], by)) : brights.map((color) => toned(look, color, level(0.6, 0.7)));
    const kit: Omit<Kit, 'here'> = {
      look, gliding,
      brights: strong,
      backs: single ? [0.24, 0.36, 0.16].map((by) => toned(look, brights[0], night ? by + 0.36 : by)) : [near(look, 215, level(0.28, 0.6)), near(look, 285, level(0.32, 0.6)), near(look, 160, level(0.32, 0.6)), near(look, 215, level(0.18, 0.5)), near(look, 10, level(0.36, 0.6))],
      skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : [0.98, 0.74, 0.86].map((by) => lerpColor(ink, pale, by)),
      hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35'] : [0.1, 0.3, 0.2].map((by) => lerpColor(ink, pale, by)),
      belly: toned(look, lerpColor(pale, near(look, 45, 0.85), 0.12), night ? 0.92 : 0.98),
      foam: lerpColor(pale, sea, 0.08),
      deepSea: lerpColor(sea, near(look, 215, level(0.45, 0.5)), 0.4),
      shade: withAlpha(ink, night ? 0.4 : 0.22),
    };

    // ── Scalloped sand with bands of light
    const [across, down] = [2.0, 1.2];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const [wide, tall] = [0.5, 0.2];
    pen.flat(sea, -halfX, -halfY, halfX * 2, halfY * 2);
    const [low, high] = [lerpColor(sea, sand, 0.34), lerpColor(sea, sand, 0.72)];
    for (let row = Math.floor((-halfY - offY) / tall) - 1; row <= Math.ceil((halfY - offY) / tall) + 2; row++) {
      for (let col = Math.floor((-halfX - offX) / wide) - 1; col <= Math.ceil((halfX - offX) / wide) + 1; col++) {
        const [x, y] = [offX + (col + wrapIndex(row, 2) * 0.5) * wide, offY + row * tall];
        // Light falls in slanted bands
        const lit = 0.5 + 0.5 * Math.sin((x * 0.75 + y * 1.5) * 1.25 + 0.7 * Math.sin(x * 1.1 - y * 0.6) + wind * TAU);
        const tone = lit > 0.62 ? high : lit > 0.3 ? low : sea;
        pen.form(tone, (c) => {
          c.moveTo(x - wide / 2, y + tall);
          c.ellipse(x, y + 0.02, wide / 2, tall, 0, Math.PI, TAU);
          c.lineTo(x + wide / 2, y + tall);
        }, 0);
        pen.stroke(lerpColor(tone, night ? pale : ink, night ? 0.16 : 0.13), 0.016, (c) => c.ellipse(x, y + 0.02, wide / 2, tall, 0, Math.PI, TAU));
        pen.stroke(lerpColor(tone, night ? ink : pale, 0.4), 0.02, (c) => c.ellipse(x, y + 0.055, wide * 0.36, tall * 0.68, 0, Math.PI * 1.08, Math.PI * 1.92));
      }
    }

    const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    const cells: { x: number; y: number; row: number; col: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) for (let col = from; col <= to; col++) {
      cells.push({ row, col, x: offX + (col + wrapIndex(row, 2) * 0.5) * across, y: offY + row * down });
    }
    const swims = cells.map(({ x, y, row, col }) => {
      const own = rolls(sceneAt(row, col), 6);
      const index = wrapIndex(col * 2 + row * 3 + Math.floor(firstScene * SCENES.length), SCENES.length);
      return { x, y, own, index, id: col + row * 2 + Math.floor(firstBack * 5) + 60, turn: (wind - 0.5) * 1.6 + (own[0] - 0.5) * (0.5 + gliding * 2.4) + (own[1] < gliding * 0.45 ? Math.PI : 0), mirror: own[2] < 0.5 };
    });
    // Those that swim beside a ray keep their place free
    const beside = swims.filter(({ index }) => index === 3 || index === 4).map(({ x, y, turn, mirror }) => polar(0.56 * raySize, (mirror ? Math.PI - 0.75 : 0.75) + turn, x, y));
    // On the sand, between the rays
    for (const { x, y, row, col } of cells) {
      const own = rolls(gapAt(row, col), 6);
      const id = col * 2 + row * 3 + Math.floor(firstBack * 12) + 60;
      const kind = wrapIndex(id, 7);
      const [gapX, gapY] = [x + across * 0.5 + (own[1] - 0.5) * 0.12, y + (own[2] - 0.5) * 0.12];
      if (own[0] >= bay || beside.some(([bx, by]) => Math.hypot(bx - gapX, by - gapY) < 0.56)) continue;
      if (kind === 0) pen.at(gapX, gapY + 0.06, 0.86, (p) => crab(p, { ...kit, here: () => true }), (own[3] - 0.5) * 0.3);
      else if (kind === 2 || kind === 5) pen.at(gapX, gapY, 0.86, (p) => drawSwimmer(p, { ...kit, here: () => true }, swimmerOf(kit as Kit, id), false), (own[3] - 0.5) * 1.2);
      else {
        pen.at(gapX - 0.1, gapY, 1, (p) => starfish(p, nth(strong, id)), own[3] * TAU);
        pen.at(gapX + 0.16, gapY + 0.1, 1, (p) => shell(p, light(look, nth(strong, id + 1), 0.45)), (own[4] - 0.5) * 1.6);
        if (own[5] < 0.6) pen.at(gapX + 0.12, gapY - 0.16, 0.8, (p) => shell(p, light(look, nth(strong, id + 2), 0.6)), own[5] * 5);
      }
    }
    for (const { x, y, own, index, id, turn, mirror } of swims) {
      const stage: Stage = {
        ray: (p, ray, rx, ry, size, lean = 0, height = 0.3, over, under) => {
          // Shadows fall the same way for everybody, whatever way they swim
          const far = height * 0.62;
          const [sx, sy] = [far * 0.5, far];
          const c = Math.cos(-turn);
          const s = Math.sin(-turn);
          const [lx, ly] = [(sx * c - sy * s) * (mirror ? -1 : 1), sx * s + sy * c];
          p.at(rx + lx, ry + ly, size * 0.95, (q) => {
            q.form(kit.shade, (t) => traceSmooth(t, rayOutline(ray)), 0);
            q.limb(kit.shade, [[0, 0.42], [0.06, 0.7], [0.16, 1]], [0.03, 0.02, 0.008], 0);
          }, lean);
          under?.(p);
          p.at(rx, ry, size, (q) => {
            drawRay(q, kit as Kit, ray);
            over?.(q);
          }, lean);
        },
      };
      pen.at(x, y, 0.72 * raySize, (p) => nth(SCENES, index)(p, { ...kit, here: (i) => own[3 + i] < bay * 1.1 }, id, stage), turn, mirror);
    }
    ctx.restore();
  },
};
