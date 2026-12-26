import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foxPlans', label: 'Fox Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'grapePlans', label: 'Grape Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];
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

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

// ── Outlines that fit together ─────────

type Corner = readonly [x: number, y: number, sharp?: 1];
const shifted = (corners: readonly Corner[], dx: number, dy: number): Corner[] => corners.map(([x, y, sharp]) => [x + dx, y + dy, sharp]);
const backwards = (corners: readonly Corner[]) => [...corners].reverse();

/** A closed outline, smooth between its sharp corners */
function outlineOf(corners: readonly Corner[], steps = 8): Dot[] {
  const first = corners.findIndex(([, , sharp]) => sharp);
  const loop = [...corners.slice(first), ...corners.slice(0, first + 1)];
  const result: Dot[] = [];
  let run: Corner[] = [loop[0]];
  for (const corner of loop.slice(1)) {
    run.push(corner);
    if (!corner[2]) continue;
    result.push(...sampleLimb(run.map(([x, y]): Dot => [x, y]), [0], steps).slice(0, -1).map(([x, y]): Dot => [x, y]));
    run = [corner];
  }
  return result;
}
const traceStraight = (ctx: Ctx, points: readonly Dot[], dx = 0, dy = 0) => {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x + dx, y + dy) : ctx.moveTo(x + dx, y + dy)));
  ctx.closePath();
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

// ── The two tiles ─────────

/** Foxes repeat at (WIDE, 0) and (WIDE / 2, HIGH). What they leave free is a bunch of grapes. */
const WIDE = 2.04;
const HIGH = 1.52;
const EAR = 0.44;

/** The ears, and between them the lowest grape of the bunch above */
const CROWN: readonly Corner[] = [[-EAR, 0, 1], [-0.49, -0.24], [-0.45, -0.47, 1], [-0.28, -0.3], [-0.17, -0.1, 1], [-0.1, 0.02], [0, 0.06], [0.1, 0.02], [0.17, -0.1, 1], [0.28, -0.3], [0.45, -0.47, 1], [0.49, -0.24], [EAR, 0, 1]];

/** Shared with the left side of the bunch: cheek, a grape, shoulder, a grape, foot */
const RIGHT: readonly Corner[] = [[EAR, 0, 1], [0.54, 0.14], [0.68, 0.34, 1], [0.5, 0.4], [0.37, 0.52], [0.36, 0.68], [0.43, 0.82, 1], [0.35, 0.94], [0.35, 1.12], [0.43, 1.3], [WIDE / 2 - EAR, HIGH, 1]];

/** Shared with the right side of the bunch. Here is the tail. */
const LEFT: readonly Corner[] = [[-EAR, 0, 1], [-0.54, 0.14], [-0.68, 0.34, 1], [-0.52, 0.4], [-0.43, 0.5], [-0.5, 0.6], [-0.66, 0.64], [-0.83, 0.55, 1], [-0.87, 0.74], [-0.77, 0.92], [-0.56, 0.99], [-0.44, 1.12], [-0.45, 1.32], [EAR - WIDE / 2, HIGH, 1]];

/** The paws stand on the leaves, the stalk comes up between them */
const FEET: readonly Corner[] = [[EAR - WIDE / 2, HIGH, 1], [-0.42, 1.61], [-0.24, 1.62], [-0.08, 1.54, 1], [-0.06, 1.42], [-0.07, 1.32, 1], [0.07, 1.32, 1], [0.06, 1.42], [0.08, 1.54, 1], [0.24, 1.62], [0.42, 1.61], [WIDE / 2 - EAR, HIGH, 1]];

const FOX_CORNERS = [...CROWN, ...RIGHT.slice(1), ...backwards(FEET).slice(1), ...backwards(LEFT).slice(1, -1)];

/** The same edges, seen from the other side. The bunch hangs to the right of its fox. */
const GRAPE_CORNERS = [
  ...shifted(FEET, WIDE / 2, -HIGH), ...shifted(LEFT, WIDE, 0).slice(1), ...shifted(backwards(CROWN), WIDE / 2, HIGH).slice(1), ...backwards(RIGHT).slice(1, -1),
];

/** Smooth ones, and coarser ones for small tiles */
const FOXES = [8, 3].map((steps) => outlineOf(FOX_CORNERS, steps));
const BUNCHES = [8, 3].map((steps) => outlineOf(GRAPE_CORNERS, steps));

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'sour' | 'sly' | 'up';

interface Coat {
  fur: string;
  /** Ears, paws */
  dark: string;
  white: string;
  scarf: string;
  mark: string;
}

/** A patch with a cut edge, like fur */
const patch = (pen: Pen, color: string, ...points: Dot[]) => pen.facet(color, ...points);

function drawFox(pen: Pen, coat: Coat, mood: Mood, print: number, dress: number) {
  const { look } = pen;
  const { fur, dark, white, scarf, mark } = coat;
  pen.flat(fur, -1.1, -0.6, 2.2, 2.4);
  // Patterns of the coat, on body and tail
  if (print === 1) pen.stroke(mark, 0.05, (c) => {
    for (let k = 0; k < 6; k++) for (let i = 0; i < 13; i++) (i ? c.lineTo : c.moveTo).call(c, -0.9 + i * 0.12, 0.66 + k * 0.16 + (i % 2) * 0.07);
  });
  else if (print === 2) pen.form(mark, (c) => {
    for (let k = 0; k < 28; k++) {
      const [x, y] = [-0.86 + (k % 7) * 0.22 + (Math.floor(k / 7) % 2) * 0.11, 0.7 + Math.floor(k / 7) * 0.22];
      c.moveTo(x + 0.045, y);
      c.arc(x, y, 0.045, 0, TAU);
    }
  }, 0);
  else if (print === 3) for (let k = 0; k < 5; k++) pen.flat(mark, -1.1, 0.68 + k * 0.19, 2.2, 0.08);
  else if (print === 4) pen.stroke(mark, 0.035, (c) => {
    for (let k = 0; k < 20; k++) {
      const [x, y] = [-0.86 + (k % 5) * 0.32 + (Math.floor(k / 5) % 2) * 0.16, 0.72 + Math.floor(k / 5) * 0.22];
      c.moveTo(x - 0.06, y - 0.05);
      c.lineTo(x, y + 0.03);
      c.lineTo(x + 0.06, y - 0.05);
    }
  });
  // The tail and its white tip, the paws
  pen.curve(deep(look, fur, 0.55), 0.034, [[-0.42, 0.56], [-0.35, 0.74], [-0.37, 0.92], [-0.46, 1.02]]);
  patch(pen, white, [-1.0, 0.4], [-0.6, 0.5], [-0.56, 0.68], [-0.62, 0.74], [-0.66, 0.68], [-0.72, 0.79], [-0.78, 0.72], [-0.84, 0.82], [-1.1, 0.8]);
  patch(pen, white, [0, 0.62], [0.22, 0.72], [0.17, 0.82], [0.2, 0.92], [0.12, 0.98], [0.12, 1.1], [0.04, 1.1], [0, 1.22], [-0.04, 1.1], [-0.12, 1.1], [-0.12, 0.98], [-0.2, 0.92], [-0.17, 0.82], [-0.22, 0.72]);
  for (const s of [-1, 1]) {
    pen.curve(deep(look, fur, 0.55), 0.03, [[s * 0.24, 1.02], [s * 0.2, 1.22], [s * 0.09, 1.36]]);
    patch(pen, dark, [s * 0.04, 1.36], [s * 0.14, 1.29], [s * 0.2, 1.36], [s * 0.28, 1.28], [s * 0.34, 1.37], [s * 0.44, 1.3], [s * 0.5, 1.42], [s * (s < 0 ? 0.5 : 0.7), 1.7], [s * 0.04, 1.7]);
    for (const x of [0.2, 0.3]) pen.line(light(look, dark, 0.4), 0.024, [s * x, 1.5], [s * x, 1.62]);
  }
  if (dress === 1) {
    pen.limb(scarf, [[-0.5, 0.6], [0, 0.76], [0.5, 0.6]], [0.09, 0.1, 0.09], 0.03);
    pen.poly(scarf, [[0.1, 0.74], [0.3, 0.7], [0.34, 1.06], [0.16, 1.1]], 0.03);
    for (const y of [0.92, 1.0]) pen.line(white, 0.03, [0.14, y + 0.01], [0.33, y - 0.02]);
  } else if (dress === 2) {
    for (const s of [-1, 1]) pen.poly(scarf, [[0, 0.73], [s * 0.25, 0.62], [s * 0.25, 0.86]], 0.03);
    pen.ball(scarf, 0, 0.74, 0.06, 0.06, 0, 0.03);
  } else if (dress === 3) {
    pen.limb(scarf, [[-0.5, 0.6], [0, 0.74], [0.5, 0.6]], [0.05, 0.055, 0.05], 0.028);
    pen.ball(near(look, 45, 0.78), 0, 0.84, 0.075, 0.075, 0, 0.028);
  }
  // The head covers all this
  const head: Dot[] = [[-0.46, -0.1], [-0.56, 0.14], [-0.72, 0.36], [-0.46, 0.46], [-0.24, 0.62], [0, 0.69], [0.24, 0.62], [0.46, 0.46], [0.72, 0.36], [0.56, 0.14], [0.46, -0.1], [0.5, -0.6], [0, -0.7], [-0.5, -0.6]];
  pen.stroke(deep(look, fur, 0.55), 0.05, (c) => traceStraight(c, head));
  patch(pen, fur, ...head);
  if (print === 3) for (const s of [-1, 0, 1]) patch(pen, mark, [s * 0.14 - 0.04, 0.02], [s * 0.14 + 0.04, 0.02], [s * 0.1, 0.17]);
  for (const s of [-1, 1]) {
    patch(pen, dark, [s * 0.43, -0.4], [s * 0.27, -0.22], [s * 0.22, -0.04], [s * 0.41, -0.03]);
    patch(pen, light(look, dark, 0.45), [s * 0.395, -0.24], [s * 0.31, -0.13], [s * 0.3, -0.05], [s * 0.38, -0.045]);
    // White cheeks
    patch(pen, white, [s * 0.76, 0.32], [s * 0.5, 0.25], [s * 0.26, 0.26], [s * 0.11, 0.38], [s * -0.02, 0.36], [s * -0.02, 0.69], [s * 0.24, 0.62], [s * 0.46, 0.46]);
  }
  const ink = toned(look, look.ink, 0.04);
  for (const s of [-1, 1]) {
    const x = s * 0.27;
    if (mood === 'shut' || mood === 'laugh') pen.arc(distinct(fur, [ink, look.pale], 90), 0.045, x, 0.19, 0.075, Math.PI + 0.15, TAU - 0.15);
    else if (mood === 'sour') pen.line(distinct(fur, [ink, look.pale], 90), 0.045, [x + s * 0.08, 0.08], [x - s * 0.06, 0.15], [x + s * 0.08, 0.2]);
    else {
      pen.ball(look.pale, x, 0.14, 0.095, 0.1, 0, 0.024);
      pen.disc(ink, x + (mood === 'sly' ? 0.035 : mood === 'up' ? -s * 0.02 : 0), 0.14 + (mood === 'up' ? -0.045 : 0.01), 0.052, 0.06);
      if (mood === 'sly') pen.form(fur, (c) => c.arc(x, 0.14, 0.1, Math.PI, TAU), 0.024);
    }
    pen.disc(lerpColor(white, near(look, 355, 0.6), 0.6), s * 0.45, 0.35, 0.07, 0.045);
  }
  pen.form(ink, (c) => {
    c.moveTo(-0.1, 0.36);
    c.quadraticCurveTo(0, 0.31, 0.1, 0.36);
    c.quadraticCurveTo(0.05, 0.46, 0, 0.46);
    c.quadraticCurveTo(-0.05, 0.46, -0.1, 0.36);
  }, 0);
  if (mood === 'laugh' || mood === 'open') pen.form(deep(look, near(look, 5, 0.4), 0.3), (c) => {
    const w = mood === 'open' ? 0.06 : 0.11;
    c.moveTo(-w, 0.51);
    c.quadraticCurveTo(0, 0.54, w, 0.51);
    c.quadraticCurveTo(0, 0.69, -w, 0.51);
  }, 0);
  else if (mood === 'sour') {
    // It never wanted them
    pen.curve(ink, 0.034, [[-0.12, 0.54], [-0.05, 0.5], [0.02, 0.55], [0.1, 0.51]]);
    pen.box(near(look, 355, 0.62), 0.0, 0.53, 0.09, 0.13, [0, 0, 0.045, 0.045], 0.02);
  } else for (const s of [-1, 1]) pen.arc(ink, 0.034, s * 0.06, 0.48, 0.06, s < 0 ? 0.3 : 0.5, s < 0 ? Math.PI - 0.5 : Math.PI - 0.3);
}

interface Berry {
  skin: string;
  shade: string;
  gap: string;
  leaf: string;
  vein: string;
}

/** Where the berries hang, row by row, seen from the middle of the bunch */
const BERRIES: readonly (readonly [number, number, number])[] = [
  [-0.4, 0.5, 0.19], [-0.14, 0.4, 0.17], [0.16, 0.4, 0.17], [0.42, 0.5, 0.18], [-0.56, 0.62, 0.17], [0.58, 0.44, 0.13],
  [-0.24, 0.68, 0.18], [0.26, 0.68, 0.18], [-0.5, 0.92, 0.17], [0.44, 0.86, 0.16], [0, 0.6, 0.18], [-0.56, 1.13, 0.15], [0.2, 0.98, 0.18], [-0.24, 1.0, 0.18],
  [-0.5, 1.33, 0.09], [0.4, 1.2, 0.15], [0.46, 1.4, 0.07], [-0.28, 1.2, 0.13], [0.2, 1.22, 0.14], [0, 1.18, 0.18], [0, 1.42, 0.165],
];

/** The middle of the bunch is x = 0. */
function drawGrapes(pen: Pen, berry: Berry, mood: Mood, print: number, bite: boolean) {
  const { look, pixel } = pen;
  const { skin, shade, gap, leaf, vein } = berry;
  pen.flat(gap, -1, -0.3, 2, 2.1);
  const ink = toned(look, look.ink, 0.04);
  const line = distinct(skin, [ink, look.pale], 100);
  BERRIES.forEach(([x, y, r], i) => {
    if (bite && i === 15) return;
    const tone = print === 1 && i % 3 === 0 ? shade : print === 3 ? lerpColor(skin, shade, y * 0.72) : skin;
    if (pixel > 48) pen.ball(tone, x, y, r, r, 0, 0.022);
    else {
      pen.disc(gap, x, y, r + 0.018);
      pen.disc(tone, x, y, r - 0.012);
    }
    if (pixel > 36) {
      if (print === 2) pen.stroke(shade, 0.03, (c) => {
        for (const [k, w] of [[-0.42, 0.72], [0.08, 0.84], [0.56, 0.6]]) {
          c.moveTo(x - r * w, y + k * r + 0.03);
          c.lineTo(x + r * w, y + k * r - 0.03);
        }
      });
      pen.disc(lerpColor(tone, look.pale, 0.62), x - r * 0.38, y - r * 0.42, r * 0.24, r * 0.16, -0.7);
    }
  });
  // One berry in the middle has a face, and so has the lowest one
  for (const [x, y, r, own] of [[-0.2, 0.84, 0.23, mood], [0, 1.42, 0.165, 'up']] as const) {
    if (r < 0.2 && print === 0) continue;
    if (r > 0.2) {
      pen.ball(skin, x, y, r, r, 0, 0.026);
      pen.disc(lerpColor(skin, look.pale, 0.62), x - 0.1, y - 0.14, 0.05, 0.03, -0.7);
    }
    pen.at(x, y, r, (p) => {
      for (const s of [-1, 1]) {
        if (own === 'shut' || own === 'laugh') p.arc(line, 0.14, s * 0.38, own === 'shut' ? -0.14 : 0.1, 0.2, own === 'shut' ? 0.1 : Math.PI + 0.1, own === 'shut' ? Math.PI - 0.1 : TAU - 0.1);
        else {
          p.ball(look.pale, s * 0.38, -0.02, 0.24, 0.27, 0, 0.07);
          p.disc(ink, s * 0.38, own === 'up' ? 0.08 : -0.02, 0.13, 0.15);
        }
        p.disc(lerpColor(skin, near(look, 355, 0.62), 0.55), s * 0.68, 0.3, 0.16, 0.1);
      }
      if (own === 'open' || own === 'up') p.disc(line, 0, 0.46, 0.12, 0.14);
      else p.arc(line, 0.12, 0, 0.26, 0.24, 0.3, Math.PI - 0.3);
    });
  }
  // The leaves on top, with the stalk between
  for (const s of [-1, 1]) {
    pen.poly(leaf, [[s * 0.02, 0.1], [s * 0.1, -0.02], [s * 0.18, 0.2], [s * 0.04, 0.3], [s * 0.22, 0.34], [s * 0.3, 0.46], [s * 0.4, 0.31], [s * 0.6, 0.38], [s * 0.74, 0.1], [s * 0.7, -0.2], [s * 0.02, -0.2]], 0.026);
    pen.curve(vein, 0.03, [[s * 0.06, 0.08], [s * 0.26, 0.14], [s * 0.46, 0.08]]);
    pen.line(vein, 0.024, [s * 0.24, 0.13], [s * 0.3, 0.32]);
    pen.line(vein, 0.024, [s * 0.36, 0.12], [s * 0.46, 0.25]);
  }
  pen.limb(deep(look, near(look, 28, 0.42), 0.1), [[0, 0.14], [0.01, -0.02], [0, -0.3]], [0.05, 0.055, 0.1], 0.024);
}

const FOX_MOODS: readonly Mood[] = ['up', 'smile', 'sour', 'laugh', 'up', 'sly', 'shut', 'open'];
const GRAPE_MOODS: readonly Mood[] = ['smile', 'shut', 'open', 'laugh', 'smile'];

// scheme-mode: semantic — foxes take the warm colours, grapes the purple and green ones
export const foxAndGrapeTiles: PatternGenerator = {
  name: 'fox-and-grape-tiles',
  displayName: 'Fox and Grape Tiles',
  description:
    'A true tessellation: sitting foxes and bunches of grapes share every edge, and the lowest grape always hangs just between two ears. The foxes look up, laugh or say that they are sour anyway; a grape has closed its eyes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const foxPlans = getParam(options, paramDefs, 'foxPlans');
    const grapePlans = getParam(options, paramDefs, 'grapePlans');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.212, 34) * tileSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const coatDeck = deckOf(rand, 5);
    const moodDeck = deckOf(rand, FOX_MOODS.length);

    const few = fewHues(look);
    const white = lerpColor(pale, near(look, 42, 0.84), 0.1);
    const dark = toned(look, near(look, 15, 0.2), 0.16);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const furs = [tone(18, 0.58, 0.6), tone(40, 0.72, 0.74), tone(6, 0.46, 0.46), lerpColor(tone(205, 0.6, 0.66), pale, 0.25), tone(28, 0.38, 0.38)];
    const scarves = [tone(195, 0.5, 0.3), tone(130, 0.44, 0.8), tone(335, 0.56, 0.24), tone(48, 0.78, 0.86), tone(210, 0.36, 0.9)];
    const coats = furs.map((fur, i): Coat => ({ fur, dark: distinct(fur, [i === 4 ? toned(look, fur, 0.12) : dark, ink], 40), white, scarf: distinct(fur, [scarves[i], ...scarves, white], 90), mark: i % 2 ? deep(look, fur, 0.34) : light(look, fur, 0.4) }));
    const skins = [tone(285, 0.44, 0.34), tone(95, 0.66, 0.68), tone(330, 0.42, 0.5), tone(225, 0.44, 0.22)];
    const berries = skins.map((skin, i): Berry => {
      const leaf = i === 1 ? tone(140, 0.36, 0.42) : tone(125, 0.5, 0.78);
      return { skin, shade: i % 2 ? deep(look, skin, 0.3) : light(look, skin, 0.32), gap: deep(look, skin, 0.72), leaf, vein: light(look, leaf, 0.5) };
    });

    ctx.fillStyle = white;
    ctx.fillRect(0, 0, width, height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH - 0.6];
    const [fox, bunch] = unit > 60 ? [FOXES[0], BUNCHES[0]] : [FOXES[1], BUNCHES[1]];
    const rows = repeats(offY, HIGH, hy, HIGH * 1.4);
    const origins: Dot[] = [];
    const start = Math.floor(order * 40);
    for (const row of rows) for (const col of repeats(offX, WIDE, hx, WIDE * 1.7)) {
      const [x, y] = [offX + (col + wrap(row, 2) / 2) * WIDE, offY + row * HIGH];
      const [a, b, c, d, e, f, g] = rolls(place(row, col), 7);
      if (see(x, y + 0.6, 1.3)) {
        origins.push([x, y]);
        const kind = dealt(coatDeck, col + row * 2 + start);
        const mood = FOX_MOODS[dealt(moodDeck, col * 3 + row * 5 + start)];
        pen.at(x, y, 1, (tile) => tile.clip((k) => traceStraight(k, fox), () => drawFox(tile, coats[kind], mood, a < foxPlans * 0.7 ? 1 + Math.floor(b * 4) : 0, c < foxPlans * 0.8 ? 1 + Math.floor(d * 3) : 0)));
      }
      if (see(x + WIDE / 2, y + 0.7, 1.3)) {
        const kind = grapePlans < 0.05 ? 0 : wrap(col + row + (e < grapePlans ? Math.floor(f * 4) : 0), Math.max(2, Math.ceil(grapePlans * 4)));
        const mood = GRAPE_MOODS[Math.floor(g * GRAPE_MOODS.length)];
        pen.at(x, y, 1, (tile) => tile.clip((k) => traceStraight(k, bunch), () => tile.at(WIDE / 2, 0, 1, (p) => drawGrapes(p, berries[kind], mood, b < grapePlans ? 1 + Math.floor(a * 3) : 0, d < grapePlans * 0.3))));
      }
    }
    // Every edge belongs to a fox and to a bunch, so the foxes draw them all.
    const edge = night ? toned(look, ink, 0.02) : deep(look, near(look, 260, 0.12), 0.6);
    pen.stroke(edge, Math.max(0.052, 1.6 / unit), (c) => {
      for (const [x, y] of origins) traceStraight(c, fox, x, y);
    });
    ctx.restore();
  },
};
