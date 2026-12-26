import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shellDesigns', label: 'Shell Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'leafDesigns', label: 'Leaf Designs', min: 1, max: 5, step: 1, defaultValue: 5 },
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

// ── Outlines that fit together ─────────

type Corner = readonly [x: number, y: number, sharp?: 1];
const shifted = (corners: readonly Corner[], dx: number, dy: number): Corner[] => corners.map(([x, y, sharp]) => [x + dx, y + dy, sharp]);
const backwards = (corners: readonly Corner[]) => [...corners].reverse();
const halfTurn = (corners: readonly Corner[], x: number, y: number): Corner[] => corners.map(([a, b, sharp]) => [2 * x - a, 2 * y - b, sharp]);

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

// ── The two tiles ─────────

/** Snail and leaf repeat at (WIDE, 0). Every second row is turned by half, about the corners of the tiles. */
const WIDE = 2;
const HIGH = 1;

/** Shell and feelers of a snail. Turned about (1, 0) it is the top of a leaf: a small bite and a large one. */
const TOP: readonly Corner[] = [[0, 0, 1], [0.1, -0.13], [0.23, -0.25], [0.41, -0.29], [0.6, -0.2], [0.72, 0.0, 1], [0.75, -0.14], [0.8, -0.25], [0.895, -0.25], [0.93, -0.12], [1, 0, 1]];

/** The hollow foot of a snail. Turned about (1, 1) it is the round lower edge of a leaf. */
const BOTTOM: readonly Corner[] = [[0, 1, 1], [0.16, 0.93], [0.36, 0.88], [0.6, 0.87], [0.84, 0.91], [1, 1, 1]];

/** Back of the shell and the tail of a snail, a deep bay in the leaf behind it */
const BACK: readonly Corner[] = [[0, 0, 1], [-0.02, 0.12], [-0.09, 0.3], [-0.09, 0.48], [0.0, 0.63, 1], [-0.1, 0.74], [-0.26, 0.82, 1], [-0.12, 0.92], [0, 1, 1]];

/** Forehead, mouth and chest of a snail, and the bay that it has eaten into the leaf */
const FACE: readonly Corner[] = [[1, 0, 1], [1.0, 0.13], [1.02, 0.25], [1.11, 0.36], [1.11, 0.46], [1.03, 0.55, 1], [1.02, 0.7], [1.06, 0.86], [1, 1, 1]];

const SNAIL_CORNERS = [...TOP, ...FACE.slice(1), ...backwards(BOTTOM).slice(1), ...backwards(BACK).slice(1, -1)];
const LEAF_CORNERS = [...backwards(halfTurn(TOP, 1, 0)), ...shifted(BACK, WIDE, 0).slice(1), ...halfTurn(BOTTOM, 1, 1).slice(1), ...backwards(FACE).slice(1, -1)];

/** Smooth ones, and coarser ones for small tiles */
const SNAILS = [8, 3].map((steps) => outlineOf(SNAIL_CORNERS, steps));
const LEAVES = [8, 3].map((steps) => outlineOf(LEAF_CORNERS, steps));

interface Snail {
  body: string;
  line: string;
  shell: string;
  mark: string;
  third: string;
  bow: string;
}
type Mood2 = 'chew' | 'polite' | 'smile' | 'startled';

const HUB: Dot = [0.33, 0.27];

/** A line that winds from the middle of the shell to its rim */
const spiral = (turns: number, r: number, from = 0.02, start = 0.4): Dot[] =>
  Array.from({ length: Math.round(turns * 18) + 1 }, (_, i) => polar(from + (r - from) * (i / (turns * 18)), start + (i / 18) * TAU, HUB[0], HUB[1]));

function drawShell(pen: Pen, snail: Snail, design: number, leafy: readonly [string, string]) {
  const { look } = pen;
  const { shell, mark, third } = snail;
  const [x, y] = HUB;
  const wound = (color: string, width: number, way: readonly Dot[]) => pen.stroke(color, width, (c) => (way.length > 12 ? way.filter((_, i) => i % 2 === 0 || i === way.length - 1) : way).forEach((p, i, all) => {
      if (!i || way.length <= 12) return c.lineTo(...p);
      // Through the points between, bent at the points themselves
      const q = all[i + 1] ?? p;
      c.quadraticCurveTo(...p, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    }));
  if (design === 7) {
    // This one has been painted as a leaf
    pen.disc(leafy[0], x, y, 0.62);
    pen.curve(leafy[1], 0.05, [[0.02, 0.6], [0.3, 0.28], [0.56, -0.12]]);
    for (const [a, b, c, d] of [[0.2, 0.4, -0.04, 0.24], [0.2, 0.4, 0.4, 0.52], [0.34, 0.22, 0.12, -0.06], [0.34, 0.22, 0.62, 0.3], [0.46, 0.04, 0.32, -0.18], [0.46, 0.04, 0.66, 0.06]]) pen.line(leafy[1], 0.032, [a, b], [c, d]);
    return;
  }
  pen.disc(shell, x, y, 0.62);
  if (design === 0) wound(mark, 0.075, spiral(2.6, 0.52));
  else if (design === 1) {
    wound(mark, 0.15, spiral(1.9, 0.5));
    wound(third, 0.045, spiral(1.9, 0.5));
  } else if (design === 2) {
    // Rays between two rings
    pen.stroke(mark, 0.055, (c) => {
      for (let i = 0; i < 14; i++) {
        c.moveTo(...polar(0.22, (i / 14) * TAU, x, y));
        c.lineTo(...polar(0.6, (i / 14) * TAU + 0.3, x, y));
      }
    });
    pen.disc(third, x, y, 0.21);
    wound(mark, 0.05, spiral(1.4, 0.17));
  } else if (design === 3) {
    wound(mark, 0.05, spiral(2.3, 0.54));
    for (let i = 0; i < 15; i++) pen.disc(third, ...polar(0.1 + i * 0.026, 0.9 + i * 0.86, x, y), 0.032 + i * 0.0012);
  } else if (design === 4) {
    // A square one
    const way = [0.07, 0.12, 0.17, 0.22, 0.27, 0.32, 0.37, 0.42, 0.47, 0.52].map((r, i) => polar(r * 1.15, 0.6 + (i * Math.PI) / 2, x, y));
    wound(mark, 0.08, way);
  } else if (design === 5) {
    for (const [r, color] of [[0.49, mark], [0.38, third], [0.27, mark], [0.16, shell]] as const) pen.disc(color, x + (0.49 - r) * 0.16, y + (0.49 - r) * 0.1, r);
    wound(third, 0.04, spiral(1.2, 0.11));
  } else {
    // Scallops all along the line
    wound(mark, 0.06, spiral(2.2, 0.53));
    pen.stroke(third, 0.034, (c) => {
      for (let i = 4; i < 24; i++) {
        const [px, py] = polar(0.06 + i * 0.0178, 0.4 + (i / 24) * 2.2 * TAU, x, y);
        c.moveTo(px + 0.055, py);
        c.arc(px, py, 0.055, 0, TAU);
      }
    });
  }
  pen.arc(light(look, shell, 0.5), 0.04, x, y, 0.5, 3.7, 4.4);
}

function drawSnail(pen: Pen, snail: Snail, design: number, mood: Mood2, dress: number, leafy: readonly [string, string], plain: boolean) {
  const { look } = pen;
  const { body, line, bow } = snail;
  const fold = deep(look, body, 0.45);
  pen.flat(body, -0.4, -0.4, 1.7, 1.6);
  // The foot has a pale hem
  pen.curve(light(look, body, 0.5), 0.1, [[-0.3, 0.86], [0.1, 0.94], [0.4, 0.88], [0.8, 0.9], [1.1, 1.0]]);
  // The shell reaches to three of its edges
  const dome = (c: Ctx) => traceSmooth(c, [[-0.3, -0.3], [0.4, -0.5], [0.72, -0.14], [0.8, 0.12], [0.78, 0.42], [0.6, 0.66], [0.3, 0.74], [-0.04, 0.68], [-0.3, 0.5]]);
  pen.stroke(fold, 0.055, dome);
  pen.clip(dome, () => drawShell(pen, snail, design, leafy));
  if (!plain) for (const [x, y] of [[0.16, 0.82], [0.4, 0.8], [0.64, 0.8]]) pen.arc(fold, 0.022, x, y, 0.045, 0.3, Math.PI - 0.3);
  // Feelers with eyes, a face in the light
  for (const [x, y] of [[0.812, -0.14], [0.893, -0.12]]) {
    if (mood === 'polite') pen.arc(line, 0.026, x, y - 0.01, 0.034, 0, Math.PI);
    else {
      pen.ball(look.pale, x, y, 0.042, 0.05, 0, 0.016);
      pen.disc(toned(look, look.ink, 0.04), x + 0.014, y + (mood === 'startled' ? -0.012 : 0.01), 0.022, 0.028);
    }
  }
  pen.line(fold, 0.02, [0.86, -0.04], [0.87, 0.1]);
  pen.disc(lerpColor(body, look.single ? look.ink : near(look, 355, 0.56), 0.4), 0.88, 0.34, 0.06, 0.042);
  if (mood === 'chew') {
    pen.disc(line, 1.045, 0.39, 0.036, 0.03);
    pen.curve(line, 0.024, [[0.95, 0.33], [0.98, 0.39], [0.95, 0.46]]);
  } else if (mood === 'startled') pen.disc(line, 1.04, 0.39, 0.03, 0.045);
  else pen.curve(line, 0.028, [[0.93, 0.4], [1.0, 0.46], [1.09, 0.41]]);
  if (dress === 1) {
    for (const s of [-1, 1]) pen.poly(bow, [[0.92, 0.62], [0.92 + s * 0.12, 0.54], [0.92 + s * 0.12, 0.7]], 0.022);
    pen.disc(distinct(bow, [look.pale, look.ink], 80), 0.92, 0.62, 0.028);
  } else if (dress === 2) {
    // A napkin: they chew very politely
    pen.poly(look.pale, [[0.82, 0.52], [1.04, 0.53], [1.02, 0.7], [0.94, 0.82], [0.85, 0.7]], 0.022);
    for (const [x, y] of [[0.9, 0.6], [0.97, 0.6], [0.935, 0.7]]) pen.disc(bow, x, y, 0.018);
  } else if (dress === 3) {
    pen.limb(bow, [[0.8, 0.52], [0.92, 0.57], [1.04, 0.54]], [0.045, 0.05, 0.045], 0.022);
    pen.limb(bow, [[0.86, 0.58], [0.84, 0.78]], [0.045, 0.05], 0.022);
  }
}

interface Leaf {
  base: string;
  vein: string;
  mark: string;
  line: string;
}
const STALK: Dot = [1.44, 1.12];
/** From the stalk to the lobes between the bites */
const VEINS: readonly (readonly Dot[])[] = [
  [STALK, [1.5, 0.76], [1.62, 0.42]],
  [[1.47, 0.9], [1.34, 0.6], [1.26, 0.06]],
  [[1.49, 0.8], [1.76, 0.56], [1.96, 0.08]],
  [[1.45, 1.0], [1.26, 0.86], [1.12, 0.78]],
  [[1.45, 1.0], [1.7, 0.92], [1.9, 0.96]],
];

function drawLeaf(pen: Pen, leaf: Leaf, design: number, guest: number) {
  const { look } = pen;
  const { base, vein, mark, line } = leaf;
  pen.flat(base, 0.8, -0.3, 1.5, 1.7);
  if (design === 1) {
    // One half of it lies in the shade
    pen.facet(mark, [1.44, 1.3], [1.5, 0.76], [1.62, 0.3], [2.3, -0.3], [2.3, 1.3]);
  } else if (design === 2) for (const [x, y, r] of [[1.32, 0.34, 0.05], [1.3, 0.72, 0.055], [1.62, 0.62, 0.05], [1.78, 0.74, 0.05], [1.58, 0.98, 0.045], [1.28, 0.98, 0.04], [1.84, 0.42, 0.045], [1.45, 0.52, 0.035]]) {
    pen.disc(mark, x, y, r);
    pen.disc(base, x, y, r * 0.42);
  } else if (design === 3) pen.stroke(mark, 0.034, (c) => {
    for (let i = 0; i < 9; i++) {
      c.moveTo(1.47 + i * 0.01, 1.04 - i * 0.075);
      c.quadraticCurveTo(1.7, 0.98 - i * 0.12, 2.1, 0.66 - i * 0.13);
      c.moveTo(1.46 + i * 0.01, 1.04 - i * 0.075);
      c.quadraticCurveTo(1.3, 0.94 - i * 0.12, 0.98, 0.7 - i * 0.13);
    }
  });
  else if (design === 4) pen.stroke(mark, 0.085, (c) => {
    // A pale rim follows the edge
    traceStraight(c, LEAVES[0].map(([x, y]): Dot => [mix(x, 1.5, 0.12), mix(y, 0.66, 0.12)]));
  });
  if (design !== 3) for (const [i, way] of VEINS.entries()) pen.curve(vein, i ? 0.03 : 0.046, way);
  else pen.curve(vein, 0.046, VEINS[0]);
  if (guest === 1) {
    // A caterpillar waits for a vacancy
    const skin = distinct(base, [near(look, 48, 0.82), look.pale, look.ink], 90);
    for (let i = 0; i < 5; i++) pen.ball(i % 2 ? skin : light(look, skin, 0.4), 1.36 + i * 0.085, 0.8 - Math.sin(i * 0.9) * 0.07, 0.066, 0.066, 0, 0.02);
    pen.ball(skin, 1.78, 0.72, 0.09, 0.09, 0, 0.02);
    const ink = distinct(skin, [toned(look, look.ink, 0.04), look.pale], 90);
    for (const s of [-1, 1]) {
      pen.disc(ink, 1.79 + s * 0.032, 0.71, 0.015);
      pen.line(ink, 0.018, [1.78 + s * 0.03, 0.64], [1.78 + s * 0.06, 0.57]);
    }
    pen.arc(ink, 0.016, 1.79, 0.735, 0.028, 0.3, Math.PI - 0.3);
  } else if (guest === 2) {
    // A bite that was one too many has been mended
    pen.at(1.58, 0.74, 1, (p) => {
      p.box(look.pale, -0.15, -0.055, 0.3, 0.11, 0.05, 0.02);
      for (const x of [-0.03, 0.03]) p.disc(line, x, 0, 0.011);
    }, -0.5);
  } else if (guest === 3) {
    for (const s of [-1, 1]) pen.arc(line, 0.028, 1.52 + s * 0.1, 0.72, 0.045, 0.1, Math.PI - 0.1);
    pen.arc(line, 0.026, 1.52, 0.8, 0.05, 0.3, Math.PI - 0.3);
  }
}

const MOODS: readonly Mood2[] = ['chew', 'smile', 'polite', 'chew', 'startled', 'polite', 'smile'];

// scheme-mode: semantic — leaves in the greens of the palette, shells in all other colours
export const snailAndLeafTiles: PatternGenerator = {
  name: 'snail-and-leaf-tiles',
  displayName: 'Snail and Leaf Tiles',
  description:
    'The snails eat the leaves that hold them in place, so they chew very politely. A true tessellation with every second row turned by half: eight painted shells, one of them as a leaf, five kinds of leaves, and a caterpillar that waits for a vacancy.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const shellDesigns = Math.round(getParam(options, paramDefs, 'shellDesigns'));
    const leafDesigns = Math.round(getParam(options, paramDefs, 'leafDesigns'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 42) * tileSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const shellDeck = deckOf(rand, 8);
    const leafDeck = deckOf(rand, 5);

    const dark = toned(look, ink, 0.04);
    const greens = [tone(140, 0.44, 0.3), tone(160, 0.36, 0.2), tone(110, 0.56, 0.42), tone(150, 0.5, 0.26), tone(80, 0.62, 0.36)];
    const leaves = greens.map((base, k): Leaf => ({ base, vein: light(look, base, 0.62), mark: k % 2 ? light(look, base, 0.26) : deep(look, base, 0.3), line: distinct(base, [pale, dark], 90) }));
    const paints = ([[6, 0.54, 0.56], [44, 0.78, 0.86], [350, 0.7, 0.72], [214, 0.44, 0.5], [290, 0.5, 0.6], [24, 0.6, 0.66]] as const).map(([hue, level, plain]) => tone(hue, level, plain));
    const bodies = [lerpColor(tone(40, 0.86, 0.94), pale, 0.4), lerpColor(tone(24, 0.76, 0.86), pale, 0.3), lerpColor(pale, tone(350, 0.8, 0.8), 0.24)];
    const snailOf = (k: number, m: number): Snail => {
      const shell = paints[wrap(k, 6)];
      const mark = distinct(shell, [paints[wrap(k + 1 + m, 6)], pale, dark], 90);
      const body = bodies[wrap(k + m, 3)];
      return { body, line: distinct(body, [dark, pale], 95), shell, mark, third: distinct(mark, [pale, paints[wrap(k + 3, 6)], dark], 90), bow: distinct(body, [paints[wrap(k + 2, 6)], ...paints, dark], 90) };
    };

    ctx.fillStyle = leaves[0].base;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.024);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH - 0.5];
    const smooth = unit > 66 ? 0 : 1;
    const start = Math.floor(order * 56);
    const origins: { x: number; y: number; turned: boolean }[] = [];
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.5)) for (const col of repeats(offX, WIDE, hx, WIDE * 1.3)) {
      const turned = wrap(row, 2) === 1;
      // The corner (0, 0) of the pair, or where that corner lies after the half turn
      const [x, y] = [offX + col * WIDE, offY + (row + (turned ? 1 : 0)) * HIGH];
      const own = rolls(place(row, col), 7);
      const sign = turned ? -1 : 1;
      const turn = col * 3 + row * 2 + start;
      const inside = (outline: readonly Dot[], draw: (tile: Pen) => void) => pen.at(x, y, 1, (tile) => tile.clip((c) => traceStraight(c, outline), () => draw(tile)), turned ? Math.PI : 0);
      const leaf = leaves[wrap(turn + Math.floor(own[0] * 2), 5)];
      if (see(x + sign * 0.45, y + sign * 0.35, 0.95)) {
        origins.push({ x, y, turned });
        const design = dealt(shellDeck, turn) % shellDesigns;
        inside(SNAILS[smooth], (tile) => drawSnail(tile, snailOf(turn + Math.floor(own[1] * 2), Math.floor(own[2] * 3)), design, MOODS[wrap(turn, 7)], own[3] < 0.62 ? 1 + Math.floor(own[3] * 4.8) : 0, [leaf.base, leaf.vein], smooth === 1));
      }
      if (see(x + sign * 1.5, y + sign * 0.55, 0.95)) inside(LEAVES[smooth], (tile) => drawLeaf(tile, leaf, dealt(leafDeck, turn) % leafDesigns, own[5] < 0.2 ? 1 : own[5] < 0.3 ? 2 : own[5] < 0.42 ? 3 : 0));
    }
    // Every edge belongs to a snail and to a leaf, or to their neighbours in the next row
    const edge = night ? toned(look, ink, 0.02) : deep(look, tone(160, 0.12, 0.08), 0.6);
    pen.stroke(edge, Math.max(0.044, 1.6 / unit), (c) => {
      for (const { x, y, turned } of origins) for (const outline of [SNAILS[smooth], LEAVES[smooth]]) traceStraight(c, turned ? outline.map(([a, b]): Dot => [-a, -b]) : outline, x, y);
    });
    ctx.restore();
  },
};
