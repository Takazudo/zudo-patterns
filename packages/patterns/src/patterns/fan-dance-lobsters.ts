import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fanSize', label: 'Fan Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fanDesigns', label: 'Fan Designs', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.55, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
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

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

/** The things that most scenes need, in colours of the palette that differ from each other */
interface Paints {
  look: Look;
  white: string;
  line: string;
  red: string;
  blue: string;
  green: string;
  gold: string;
  pink: string;
  wood: string;
  /** Strong colours in turn, at least five */
  pool: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, brights } = look;
  const flat = fewHues(look);
  const at = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, flat ? alone : level));
  const pool = Array.from({ length: Math.max(6, brights.length) }, (_, i) => toned(look, brights[i % brights.length], [0.5, 0.68, 0.36, 0.6, 0.78, 0.44][i % 6]));
  return {
    look,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    red: at(4, 0.44, 0.4),
    blue: at(215, 0.4, 0.3),
    green: at(140, 0.46, 0.52),
    gold: at(44, 0.7, 0.74),
    pink: at(350, 0.72, 0.82),
    wood: at(28, 0.42, 0.46),
    pool,
  };
}

// ── A row of fans is a row of waves. A dancer takes WIDE. ─────────

const WIDE = 1.36;
const HIGH = 2.32;

interface Fan {
  leaf: string;
  one: string;
  two: string;
  ribs: string;
  design: number;
}

/** An open fan with its rivet at (0, 0) and a radius of one, open to the top */
function drawFan(pen: Pen, { leaf, one, two, ribs, design }: Fan, spread = 1.36) {
  const { look } = pen;
  const folds = 12;
  const at = (t: number, r: number): Dot => polar(r, -Math.PI / 2 + (t * 2 - 1) * spread);
  // The ribs
  for (let i = 0; i <= folds; i += 2) {
    pen.line(deep(look, ribs, 0.6), 0.05, [0, 0], at(i / folds, 0.5));
    pen.line(ribs, 0.03, [0, 0], at(i / folds, 0.5));
  }
  const edge = (c: Ctx) => {
    for (let i = 0; i <= folds; i++) c.lineTo(...at(i / folds, i % 2 ? 1 : 0.955));
    for (let i = folds; i >= 0; i--) c.lineTo(...at(i / folds, i % 2 ? 0.4 : 0.38));
    c.closePath();
  };
  pen.form(leaf, edge);
  pen.clip(edge, () => {
    const ring = (r0: number, r1: number, color: string) => pen.stroke(color, r1 - r0, (c) => c.arc(0, 0, (r0 + r1) / 2, -Math.PI / 2 - spread, -Math.PI / 2 + spread));
    const wedge = (i: number, n: number, color: string, r0 = 0.3, r1 = 1.05) => pen.facet(color, at(i / n, r0), at(i / n, r1), at((i + 1) / n, r1), at((i + 1) / n, r0));
    const way = wrap(design, 12);
    if (way === 0) {
      ring(0.84, 1.02, one);
      ring(0.56, 0.66, two);
    } else if (way === 1) for (let i = 0; i < 6; i++) wedge(i * 2, 12, one);
    else if (way === 2) for (let i = 0; i < 5; i++) {
      const [x, y] = at((i + 0.5) / 5, 0.74);
      for (let k = 0; k < 5; k++) pen.disc(one, ...polar(0.09, (k / 5) * TAU, x, y), 0.075);
      pen.disc(two, x, y, 0.055);
    } else if (way === 3) for (const [r, color] of [[0.88, one], [0.68, two], [0.5, one]] as const) pen.stroke(color, 0.085, (c) => {
      for (let i = 0; i <= 16; i++) c.lineTo(...at(i / 16, r + (i % 2 ? 0.05 : -0.05)));
    });
    else if (way === 4) {
      // The sun over the sea
      pen.disc(one, ...at(0.5, 0.92), 0.26);
      for (const [r, color] of [[0.62, two], [0.5, one]] as const) pen.stroke(color, 0.07, (c) => {
        for (let i = 0; i < 7; i++) c.arc(...at((i + 0.5) / 7, r), 0.12, Math.PI, TAU);
      });
    } else if (way === 5) for (let j = 0; j < 3; j++) for (let i = 0; i < 8; i++) (i + j) % 2 && wedge(i, 8, j === 1 ? two : one, 0.4 + j * 0.2, 0.61 + j * 0.2);
    else if (way === 6) for (let j = 0; j < 3; j++) for (let i = 0; i < 6 + j; i++) {
      const [x, y] = at((i + 0.5) / (6 + j), 0.92 - j * 0.2);
      pen.disc(j % 2 ? two : one, x, y, 0.1);
      pen.disc(leaf, x, y, 0.045);
    } else if (way === 7) {
      for (let i = 0; i < 6; i++) pen.facet(i % 2 ? one : two, at(i / 6, 1.05), at((i + 1) / 6, 1.05), at((i + 0.5) / 6, 0.44));
    } else if (way === 8) for (let i = 0; i < 9; i++) pen.disc(i % 2 ? one : two, ...at((i + 0.5) / 9, 0.78), 0.09, 0.17, (((i + 0.5) / 9) * 2 - 1) * spread);
    else if (way === 9) for (let i = 0; i < 4; i++) {
      const [x, y] = at((i + 0.5) / 4, 0.72);
      pen.at(x, y, 0.2, (p) => {
        p.disc(one, 0.1, 0, 0.72, 0.42);
        p.facet(one, [-0.5, 0], [-1, -0.44], [-1, 0.44]);
        p.disc(leaf, 0.46, -0.08, 0.1);
      }, (((i + 0.5) / 4) * 2 - 1) * spread);
    } else if (way === 10) for (let i = 0; i < 5; i++) {
      wedge(i, 5, i % 2 ? one : two, 0.3, 0.7);
      wedge(i, 5, i % 2 ? leaf : one, 0.7, 1.1);
    } else for (let j = 0; j < 3; j++) for (let i = 0; i < 6; i++) {
      const [x, y] = at((i + (j % 2 ? 0.5 : 0.98)) / 6.4, 0.9 - j * 0.18);
      pen.facet(j % 2 ? two : one, ...starDots(x, y, 0.11, 0.45, 4));
    }
    // Every second fold lies in the shade
    for (let i = 0; i < folds; i += 2) pen.facet(withAlpha(look.ink, 0.13), at(i / folds, 0.36), at(i / folds, 1.02), at((i + 1) / folds, 1.02), at((i + 1) / folds, 0.36));
  });
  for (const t of [0, 1]) {
    pen.line(deep(look, ribs, 0.6), 0.085, [0, 0], at(t, 1));
    pen.line(ribs, 0.058, [0, 0], at(t, 1));
  }
}

// ── Lobsters from the front, about 1.3 high, the tail curls below y = 0 ─────────

interface Shell {
  base: string;
  mark: string;
  belly: string;
  line: string;
  sash: string;
}
type Mood2 = 'smile' | 'shut' | 'open' | 'proud';

/** Two fingers that close around a handle at (0, 0), pointing up */
function drawClaw(pen: Pen, { base, mark }: Shell, open = 0.5) {
  pen.blob(base, [[-0.06, 0.2], [-0.2, 0.02], [-0.22, -0.24], [-0.1, -0.5], [0.02, -0.56], [-0.02, -0.3], [0.04, -0.14], [0.12, 0.06], [0.08, 0.2]]);
  pen.at(0.06, -0.04, 1, (p) => p.blob(base, [[0, 0.08], [-0.03, -0.14], [0.03, -0.36], [0.13, -0.4], [0.15, -0.16], [0.1, 0.06]]), open * 0.6);
  pen.disc(mark, -0.12, -0.12, 0.035, 0.06, 0.15);
}

interface Dance {
  /** Both claws */
  claws: readonly [Dot, Dot];
  /** Turn of each fan */
  turns: readonly [number, number];
  tilt: number;
  tail: number;
  mood: Mood2;
}
/** Twelve steps of the fan dance */
const DANCES: readonly Dance[] = [
  { claws: [[-0.5, -0.86], [0.5, -0.86]], turns: [-0.7, 0.7], tilt: 0, tail: 0.3, mood: 'smile' },
  { claws: [[-0.48, -0.98], [0.5, -0.42]], turns: [-0.45, 1.15], tilt: 0.12, tail: -0.4, mood: 'shut' },
  { claws: [[-0.54, -0.42], [0.46, -1.0]], turns: [-1.2, 0.35], tilt: -0.14, tail: 0.5, mood: 'open' },
  { claws: [[-0.42, -1.12], [0.42, -1.12]], turns: [-0.4, 0.4], tilt: 0, tail: -0.2, mood: 'proud' },
  { claws: [[-0.56, -0.6], [0.56, -0.6]], turns: [-1.0, 1.0], tilt: 0.05, tail: 0.6, mood: 'shut' },
  { claws: [[-0.3, -0.46], [0.54, -0.9]], turns: [-0.7, 0.75], tilt: 0.2, tail: -0.6, mood: 'smile' },
  { claws: [[-0.54, -0.9], [0.3, -0.46]], turns: [-0.75, 0.7], tilt: -0.2, tail: 0.7, mood: 'proud' },
  { claws: [[-0.4, -1.08], [0.56, -0.7]], turns: [-0.2, 0.9], tilt: 0.1, tail: 0.1, mood: 'open' },
  { claws: [[-0.56, -0.7], [0.4, -1.08]], turns: [-0.9, 0.2], tilt: -0.1, tail: -0.5, mood: 'smile' },
  { claws: [[-0.52, -0.3], [0.52, -0.3]], turns: [-1.35, 1.35], tilt: 0, tail: 0.4, mood: 'proud' },
  { claws: [[-0.3, -0.36], [0.56, -0.98]], turns: [-0.25, 0.6], tilt: 0.16, tail: -0.3, mood: 'shut' },
  { claws: [[-0.58, -0.98], [0.3, -0.36]], turns: [-0.6, 0.25], tilt: -0.16, tail: 0.2, mood: 'smile' },
];

function drawLobster(pen: Pen, paints: Paints, shell: Shell, dance: Dance, fans: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null], hair: number) {
  const { base, mark, belly, line, sash } = shell;
  const { claws, turns, tilt, tail, mood } = dance;
  const { look, white, pink, gold, red } = paints;
  const dark = deep(look, base, 0.24);
  // Fans that open behind the dancer
  for (const i of [0, 1]) fans[i] && pen.at(...claws[i], 1, fans[i], turns[i]);
  pen.at(0, 0, 1, (p) => {
    // Feelers, thin and long
    for (const s of [-1, 1]) p.curve(dark, 0.028, [[s * 0.07, -1.04], [s * 0.2, -1.36], [s * 0.46, -1.42], [s * 0.6, -1.26]]);
    // The tail in rings, with its own small fan
    const ring = (k: number): Dot => [Math.sin(k * 0.42) * tail * 0.34, -0.3 + k * 0.105];
    const end = ring(4.6);
    const heading = tail * 0.62;
    for (const t of [-0.75, 0.75, -0.36, 0.36, 0]) p.ball(t ? dark : base, end[0] + Math.sin(t - heading) * 0.13, end[1] + Math.cos(t) * 0.12, 0.066, 0.14, -t + heading * 0.3);
    for (let k = 4; k >= 0; k--) {
      const [x, y] = ring(k);
      p.ball(k % 2 ? base : light(look, base, 0.14), x, y, 0.215 - k * 0.022, 0.09);
      p.disc(mark, x, y + 0.02, 0.1 - k * 0.012, 0.026);
    }
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) p.curve(dark, 0.042, [[s * 0.17, -0.62 + k * 0.1], [s * (0.32 + k * 0.02), -0.6 + k * 0.12], [s * (0.35 - k * 0.02), -0.42 + k * 0.12]]);
    const chest: Dot[] = [[0, -1.12], [0.17, -1.05], [0.245, -0.8], [0.23, -0.5], [0.12, -0.33], [0, -0.3], [-0.12, -0.33], [-0.23, -0.5], [-0.245, -0.8], [-0.17, -1.05]];
    p.blob(base, chest);
    p.clip((c) => traceSmooth(c, chest), () => {
      p.disc(belly, 0, -0.42, 0.13, 0.2);
      p.limb(sash, [[-0.3, -0.54], [0, -0.5], [0.3, -0.54]], [0.055, 0.06, 0.055], 0);
      for (const [x, y] of [[-0.14, -0.99], [0.14, -0.99], [0, -1.05]]) p.disc(mark, x, y, 0.026);
    });
    p.at(0.2, -0.52, 1, (b) => {
      for (const t of [-0.5, 0.5]) b.poly(sash, [[0, 0], [0.13, t * 0.16 - 0.02], [0.1, t * 0.36 + 0.02]]);
      b.ball(sash, 0, 0, 0.035);
    });
    // The face
    for (const s of [-1, 1]) {
      p.limb(base, [[s * 0.09, -1.04], [s * 0.115, -1.15]], [0.034, 0.03]);
      if (mood === 'shut' || mood === 'proud') {
        p.ball(base, s * 0.12, -1.18, 0.072);
        p.arc(line, 0.024, s * 0.12, -1.19, 0.042, 0.15, Math.PI - 0.15);
      } else {
        p.ball(white, s * 0.12, -1.18, 0.074);
        p.disc(look.ink, s * 0.12 + tilt * 0.12, -1.175, 0.035, 0.042);
      }
      p.disc(withAlpha(pink, 0.8), s * 0.145, -0.82, 0.044, 0.03);
    }
    if (mood === 'open') p.disc(line, 0, -0.79, 0.04, 0.05);
    else p.arc(line, 0.026, 0, -0.87, mood === 'proud' ? 0.08 : 0.095, 0.4, Math.PI - 0.4);
    // Something for the head
    if (hair % 4 === 0) for (let k = 0; k < 5; k++) p.ball(red === sash ? gold : red, ...polar(0.055, (k / 5) * TAU, 0.0, -1.13), 0.042);
    else if (hair % 4 === 1) p.poly(gold, [[-0.1, -1.09], [-0.12, -1.25], [-0.04, -1.17], [0, -1.28], [0.04, -1.17], [0.12, -1.25], [0.1, -1.09]]);
    else if (hair % 4 === 2) for (const s of [-1, 1]) p.poly(sash, [[0, -1.12], [s * 0.1, -1.19], [s * 0.1, -1.05]]);
  }, tilt);
  for (const i of [0, 1]) {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.2 + tilt * 0.8, -0.9];
    pen.limb(base, [from, elbow(from, claws[i], 0.28, 0.28, s * (claws[i][1] < -0.7 ? -1 : 1)), claws[i]], [0.042, 0.05, 0.048]);
    pen.at(...claws[i], 0.56, (p) => drawClaw(p, shell, fans[i] ? 0.1 : 0.9), turns[i] * 0.55, i === 1, 0.045);
  }
  pen.disc(gold, claws[0][0], claws[0][1], 0.026);
  pen.disc(gold, claws[1][0], claws[1][1], 0.026);
}

function drawOyster(pen: Pen, paints: Paints, color: string, k: number) {
  const { white, look, line, pink } = paints;
  const shell = (c: Ctx) => {
    for (let i = 0; i <= 6; i++) c.lineTo(...polar(i % 2 ? 0.38 : 0.34, Math.PI + (i / 6) * Math.PI, 0, 0));
    c.quadraticCurveTo(0, 0.12, -0.34, 0);
    c.closePath();
  };
  // It opens and shuts for applause
  pen.at(0, -0.12, 1, (p) => p.form(color, shell), -0.18);
  for (const t of [-0.2, 0, 0.2]) pen.line(deep(look, color, 0.3), 0.022, [t * 0.7 + 0.02, -0.18], [t * 1.3 + 0.05, -0.38]);
  pen.disc(lerpColor(pink, white, 0.5), 0, -0.08, 0.27, 0.12);
  pen.ball(white, 0, -0.14, 0.1);
  for (const s of [-1, 1]) if (k % 2) pen.arc(line, 0.02, s * 0.04, -0.14, 0.022, Math.PI, TAU);
  else pen.disc(line, s * 0.04, -0.15, 0.016, 0.022);
  pen.arc(line, 0.017, 0, -0.13, 0.03, 0.4, 2.7);
  pen.form(light(look, color, 0.18), (c) => {
    c.moveTo(-0.36, -0.06);
    c.bezierCurveTo(-0.28, 0.26, 0.28, 0.26, 0.36, -0.06);
    c.quadraticCurveTo(0, 0.1, -0.36, -0.06);
  });
  for (const s of [-1, 1]) for (const t of [0, 0.3]) pen.line(white, 0.026, polar(0.44, -Math.PI / 2 + s * (0.75 + t), 0, -0.05), polar(0.54, -Math.PI / 2 + s * (0.75 + t), 0, -0.05));
}

function drawShrimp(pen: Pen, paints: Paints, fan: Fan) {
  const { pink, look, line } = paints;
  const body = light(look, pink, 0.1);
  pen.limb(body, [[0.04, -0.52], [-0.12, -0.36], [-0.1, -0.16], [0.06, -0.06], [0.2, -0.12]], [0.12, 0.115, 0.095, 0.07, 0.04]);
  for (const [x, y] of [[-0.12, -0.42], [-0.17, -0.28], [-0.1, -0.13]]) pen.arc(deep(look, pink, 0.4), 0.018, x + 0.1, y, 0.1, 2.4, 3.7);
  pen.ball(body, 0.08, -0.56, 0.14, 0.12);
  for (const x of [0.06, 0.15]) pen.disc(line, x, -0.58, 0.018, 0.024);
  pen.arc(line, 0.016, 0.11, -0.55, 0.035, 0.3, 2.7);
  for (const s of [0, 1]) pen.curve(deep(look, pink, 0.3), 0.018, [[0.1, -0.67], [0.2 + s * 0.08, -0.86], [0.4 + s * 0.06, -0.84 + s * 0.12]]);
  pen.at(0.32, -0.42, 0.24, (p) => drawFan(p, fan), 0.4, false, 0.08);
  pen.limb(body, [[0.04, -0.4], [0.2, -0.36], [0.32, -0.42]], [0.035, 0.03, 0.03]);
}

/** The pot is only a decoration, they hope */
function drawPot(pen: Pen, { look, line, white }: Paints, metal: string) {
  for (const s of [-1, 1]) pen.arc(deep(look, metal, 0.4), 0.075, s * 0.62, -0.62, 0.13, 0, TAU);
  pen.box(metal, -0.6, -0.84, 1.2, 0.84, [0.04, 0.04, 0.16, 0.16]);
  pen.flat(light(look, metal, 0.5), -0.48, -0.7, 0.1, 0.52, 0.05);
  pen.ball(deep(look, metal, 0.5), 0, -0.84, 0.64, 0.12);
  pen.at(0.06, -1.12, 1, (p) => {
    p.form(metal, (c) => {
      c.moveTo(-0.64, 0.06);
      c.bezierCurveTo(-0.5, -0.32, 0.5, -0.32, 0.64, 0.06);
      c.closePath();
    });
    p.ball(line, 0, -0.27, 0.09, 0.07);
  }, 0.14);
  for (const x of [-0.3, 0, 0.3]) pen.curve(withAlpha(white, 0.6), 0.045, [[x, -1.36], [x + 0.07, -1.48], [x - 0.04, -1.6], [x + 0.04, -1.72]]);
}

// scheme-mode: semantic — a sea stage in the darkest blue or green, foregrounds for fans, lobsters red and blue
export const fanDanceLobsters: PatternGenerator = {
  name: 'fan-dance-lobsters',
  displayName: 'Fan Dance Lobsters',
  description:
    'The lobsters dance with great fans and the cooking pot is only stage decoration, or so they hope: one drops a fan with much drama, a shrimp has the smallest one, and the clapping comes from the oysters.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fanSize = getParam(options, paramDefs, 'fanSize');
    const fanDesigns = Math.round(getParam(options, paramDefs, 'fanDesigns'));
    const dancers = getParam(options, paramDefs, 'dancers');

    const look = lookOf(bg, fgColors);
    const paints = paintsOf(look);
    const { white, line, gold, red, pool, green } = paints;
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.198, 60);
    const [slideX, slideY, first, firstStep, firstStory] = rolls(forkRand(rand), 5);
    const designs = deckOf(rand, 12);
    const placeAt = forkPlaces(rand);
    const sea = single ? lerpColor(ink, pale, 0.12) : lerpColor(near(look, 205, 0.24), ink, night ? 0.35 : 0.15);
    const weed = lerpColor(sea, single ? pale : green, single ? 0.16 : 0.42);
    const boards = single ? lerpColor(ink, pale, 0.3) : lerpColor(near(look, 24, 0.4), sea, 0.2);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.022);
    pen.flat(sea, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.5 + 0.6];

    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const cols = repeats(shift, WIDE, hx, WIDE);
      // A curtain of seaweed
      for (const i of repeats(shift, 0.36, hx, 0.5)) {
        const [a, b] = rolls(placeAt(row, i, 2), 2);
        const x = shift + i * 0.36;
        const long = 0.8 + a * 0.8;
        pen.limb(b < 0.5 ? weed : lerpColor(sea, weed, 0.55), Array.from({ length: 6 }, (_, k): Dot => [x + (k % 2 ? 0.06 : -0.06), y - HIGH + 0.72 + (k / 5) * long]), [0.12, 0.11, 0.1, 0.09, 0.07, 0.02], 0);
      }
      // The dark place before the stage
      pen.flat(lerpColor(sea, ink, 0.45), -hx - 0.2, y + 0.2, hx * 2 + 0.4, 0.52);
      // The stage
      pen.box(boards, -hx - 0.2, y + 0.02, hx * 2 + 0.4, 0.26);
      pen.flat(light(look, boards, 0.22), -hx - 0.2, y + 0.02, hx * 2 + 0.4, 0.06);
      const things: (() => void)[] = [];
      for (const col of cols) {
        const x = shift + col * WIDE;
        const own = rolls(placeAt(row, col), 8);
        const serial = col + row * 5 + Math.floor(firstStep * 12);
        const story = wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
        const n = col * 3 + row * 2 + Math.floor(first * 30);
        const kindOf = (k: number) => dealt(designs, wrap(serial + k * 5, fanDesigns));
        const fan = (k: number): Fan => {
          const leaf = k % 2 ? light(look, pool[wrap(n + k, pool.length)], 0.12) : wrap(n, 3) ? pool[wrap(n + 1, pool.length)] : white;
          const one = distinct(leaf, [white === leaf ? red : white, gold, line], 110);
          const two = distinct(one, [distinct(leaf, [gold, pool[wrap(n + 3, pool.length)], line, white], 90)], 60);
          return { leaf, one, two, ribs: distinct(sea, [gold, white], 60), design: kindOf(k) };
        };
        if (story === 6) {
          things.push(() => pen.at(x, y + 0.06, 0.94, (p) => drawPot(p, paints, single ? lerpColor(ink, pale, 0.6) : lerpColor(near(look, 210, 0.6), pale, 0.25))));
          things.push(() => pen.at(x - 0.02, y + 0.26, 0.86, (p) => drawShrimp(p, paints, fan(1)), 0, own[0] < 0.5));
          continue;
        }
        if (own[1] > dancers) {
          things.push(() => pen.at(x, y + 0.04, 0.6 * fanSize, (p) => drawFan(p, fan(0)), (own[2] - 0.5) * 0.5));
          continue;
        }
        const cold = wrap(col + row, 2) === 1;
        const base = single ? lerpColor(ink, pale, cold ? 0.46 : 0.74) : cold ? toned(look, near(look, 215, 0.5), 0.56) : toned(look, near(look, 6, 0.5), 0.5);
        const body = distinct(sea, [base, light(look, base, 0.35), light(look, base, 0.6)], 70);
        const shell: Shell = { base: body, mark: light(look, body, 0.5), belly: light(look, body, 0.62), line: distinct(body, [ink, pale], 90), sash: distinct(body, [gold, white, pool[wrap(n, pool.length)]], 90) };
        const dance = DANCES[wrap(serial, 12)];
        const size = (0.62 + own[3] * 0.05) * fanSize;
        const dropped = story === 3;
        const step: Dance = dropped ? { ...dance, claws: [[-0.34, -1.02], [0.46, -0.96]], turns: [-0.5, 0.5], tilt: -0.26, mood: 'open' } : dance;
        things.push(() => pen.at(x, y - 0.14 - own[4] * 0.05, 1, (p) => drawLobster(p, paints, shell, step, [
          (f) => f.at(0, 0, size, (q) => drawFan(q, fan(0)), 0, false, 0.034),
          dropped ? null : (f) => f.at(0, 0, size, (q) => drawFan(q, fan(1)), 0, false, 0.034),
        ], serial)));
        if (dropped) things.push(() => {
          // It falls, and everybody looks
          pen.at(x + 0.62, y - 0.02, 0.5 * fanSize, (p) => drawFan(p, fan(1)), 0.95, false, 0.04);
          for (const [dx, dy] of [[0.3, -0.62], [0.52, -0.72], [0.74, -0.68]]) pen.line(white, 0.03, [x + dx, y + dy], [x + dx - 0.03, y + dy - 0.16]);
        });
      }
      for (const draw of things) draw();
      // Shells hold the footlights, oysters sit in the first row
      for (const i of repeats(shift + 0.24, 0.48, hx, 0.5)) {
        const x = shift + 0.24 + i * 0.48;
        if (wrap(i, 3) === 1) {
          const [a] = rolls(placeAt(row, i, 3), 1);
          pen.at(x, y + 0.58, 0.62, (p) => drawOyster(p, paints, distinct(sea, [lerpColor(pool[wrap(i + row, pool.length)], pale, 0.35), pale], 60), i), (a - 0.5) * 0.3, a < 0.5, 0.03);
        } else {
          pen.disc(withAlpha(gold, 0.22), x, y + 0.16, 0.2, 0.18);
          pen.form(distinct(boards, [gold, white], 60), (c) => {
            c.moveTo(x, y + 0.36);
            for (let k = 0; k < 5; k++) c.arc(...polar(0.12, Math.PI * (1.1 + k * 0.2), x, y + 0.3), 0.04, Math.PI * (0.8 + k * 0.2), Math.PI * (1.4 + k * 0.2));
            c.closePath();
          });
        }
      }
    }
    ctx.restore();
  },
};
