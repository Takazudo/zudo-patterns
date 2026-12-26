import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coatDesigns', label: 'Coat Designs', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'acornDesigns', label: 'Acorn Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}
// ── Tones ─────────

/** The colours a scene is painted with: palette colours near a hue, or steps of the single one */
function huesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, mono: number) => (single ? by(mono) : near(look, hue, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  const brown = single ? by(0.32) : lerpColor(near(look, 24, 0.36), ink, 0.12);
  return {
    white,
    line: lerpColor(ink, tone(20, 0.2, 0.1), 0.25),
    red: tone(4, 0.5, 0.42),
    orange: single ? by(0.66) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5),
    gold: tone(44, 0.7, 0.78),
    green: tone(152, 0.42, 0.36),
    leaf: tone(130, 0.54, 0.54),
    blue: tone(212, 0.4, 0.28),
    sky: lerpColor(tone(205, 0.72, 0.84), white, single ? 0 : 0.2),
    plum: tone(310, 0.42, 0.48),
    rose: tone(352, 0.7, 0.72),
    brown,
    sand: lerpColor(tone(38, 0.8, 0.88), white, single ? 0 : 0.3),
    grey: by(0.56),
    dark: lerpColor(ink, brown, 0.22),
  };
}
type Hues = ReturnType<typeof huesOf>;
/** Bold cloth: fills the area and is cut off by a clip around it */
function weave(pen: Pen, kind: number, [mark, extra]: readonly [string, string], [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const { ctx } = pen;
  const size = Math.max(step, 7.5 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / size) + 1, Math.ceil((y1 - y0) / size) + 1];
  const grid = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + (j % 2) * 0.5) * size, y0 + j * size, i, j);
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  if (kind === 0) for (let j = 0; j < rows; j++) pen.flat(j % 2 ? mark : extra, x0, y0 + j * size, x1 - x0, size * 0.5);
  else if (kind === 1) {
    grid(mark, (x, y) => dot(x, y, size * 0.27));
    grid(extra, (x, y) => dot(x, y, size * 0.11));
  } else if (kind === 2) {
    for (let i = 0; i < cols; i++) pen.flat(mark, x0 + i * size, y0, size * 0.42, y1 - y0);
    for (let i = 0; i < cols; i++) pen.flat(extra, x0 + (i + 0.62) * size, y0, size * 0.14, y1 - y0);
  } else if (kind === 3) for (const [k, color] of [mark, extra].entries()) pen.stroke(color, size * 0.24, (c) => {
    for (let j = k * 0.5; j < rows; j++) for (let i = 0; i <= cols * 2; i++) {
      const [x, y] = [x0 + (i * size) / 2, y0 + (j + (i % 2) * 0.4) * size];
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
  });
  else if (kind === 4) {
    const rhomb = (r: number) => (x: number, y: number) => {
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
    };
    grid(mark, rhomb(size * 0.48));
    grid(extra, rhomb(size * 0.2));
  } else if (kind === 5) {
    grid(mark, (x, y, _, j) => j % 2 === 0 && ctx.rect(x, y, size * 0.5, size * 0.5));
    grid(mark, (x, y, _, j) => j % 2 === 1 && ctx.rect(x, y - size * 0.5, size * 0.5, size * 0.5));
    grid(extra, (x, y, i, j) => (i + j) % 2 === 0 && dot(x + size * 0.25, y + size * 0.75, size * 0.1));
  } else {
    grid(mark, (x, y) => {
      for (let n = 0; n < 5; n++) dot(...polar(size * 0.2, n * 1.257, x, y), size * 0.13);
    });
    grid(extra, (x, y) => dot(x, y, size * 0.11));
  }
}
// ── The two tiles ─────────
// Squirrels sit at (0, 0) and (1, HIGH), acorns lie beside them at (1, 0) and (0, HIGH). An acorn is
// held by one squirrel and leans on the tail of the next. Head and tail also touch the squirrels of
// the rows above, so every edge is written down once.

type Corner = readonly [x: number, y: number, sharp?: 1];
const HIGH = 0.8;
/** The tip of the acorn above presses into the back, from left to right */
const TIP: readonly Corner[] = [[-0.27, -0.68, 1], [-0.215, -0.56], [-0.115, -0.47], [0, -0.42, 1], [0.115, -0.47], [0.215, -0.56], [0.27, -0.68, 1]];
/** Head and ear, which the tail of the squirrel above lies on */
const HEAD: readonly Corner[] = [[0.27, -0.68, 1], [0.35, -0.665], [0.39, -0.79, 1], [0.48, -0.65], [0.58, -0.58], [0.66, -0.47], [0.71, -0.37], [0.7, -0.3, 1]];
/** The held acorn, down to the feet */
const PAWS: readonly Corner[] = [[0.7, -0.3, 1], [0.635, -0.22], [0.65, -0.08], [0.68, 0.03], [0.73, 0.12, 1]];
/** The feet stand on the tail of the squirrel below */
const TOES: readonly Corner[] = [[0.73, 0.12, 1], [0.69, 0.27], [0.57, 0.32], [0.44, 0.35], [0.33, 0.41], [0.3, 0.5, 1]];
/** The cap and the stalk of the acorn below, from right to left */
const CAP: readonly Corner[] = [[0.3, 0.5, 1], [0.21, 0.43], [0.09, 0.405], [0.045, 0.33], [-0.03, 0.335], [-0.02, 0.405], [-0.2, 0.43], [-0.3, 0.5, 1]];

const back = (corners: readonly Corner[]): Corner[] => [...corners].reverse();
const moved = (corners: readonly Corner[], dx: number, dy: number): Corner[] => corners.map(([x, y, sharp]) => [x + dx, y + dy, sharp]);
const mirrored = (corners: readonly Corner[]): Corner[] => corners.map(([x, y, sharp]) => [-x, y, sharp]);

/** Smooth between the sharp corners */
function outlineOf(corners: readonly Corner[]): Dot[] {
  const result: Dot[] = [];
  let run: Dot[] = [];
  for (const [x, y, sharp] of [...corners, corners[0]]) {
    const last = run[run.length - 1];
    if (last && last[0] === x && last[1] === y) continue;
    run.push([x, y]);
    if (!sharp || run.length < 2) continue;
    result.push(...sampleLimb(run, [0], 3).slice(0, -1).map(([a, b]): Dot => [a, b]));
    run = [[x, y]];
  }
  return result;
}
const SQUIRREL = outlineOf([...TIP, ...HEAD, ...PAWS, ...TOES, ...CAP, ...back(moved(HEAD, -1, HIGH)), ...back(mirrored(PAWS)), ...back(moved(TOES, -1, -HIGH))]);
/** On its right an acorn leans on a tail, which is the mirrored edge of the paws on its left */
const ACORN = outlineOf([...back(moved(CAP, 0, -HIGH)), ...mirrored(moved(PAWS, -1, 0)), ...back(moved(TIP, 0, HIGH)), ...back(moved(PAWS, -1, 0))]);
const traceTile = (points: readonly Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

// ── Squirrels ─────────

interface Coat {
  fur: string;
  tail: string;
  belly: string;
  /** Stripes on the tail and spots on the back, or none */
  design: 'none' | 'rings' | 'spots' | 'zigzag' | 'socks';
  mark: string;
  mood: 'proud' | 'worried' | 'happy' | 'asleep' | 'aside';
  scarf: string | undefined;
}
function squirrel(pen: Pen, hues: Hues, c: Coat) {
  const { white, line, rose } = hues;
  const { fur, tail, belly, mark } = c;
  const shade = lerpColor(fur, line, 0.34);
  const fine = pen.pixel > 70;
  pen.form(tail, traceTile(SQUIRREL), 0);
  pen.clip(traceTile(SQUIRREL), () => {
    // The tail runs from the feet up and rolls in at the end
    const curl: readonly Dot[] = [[-0.05, 0.4], [-0.34, 0.24], [-0.47, -0.04], [-0.46, -0.32], [-0.34, -0.48], [-0.22, -0.4], [-0.25, -0.28]];
    if (c.design === 'rings') for (const [a, b] of [[[-0.18, 0.12], [-0.4, 0.52]], [[-0.26, 0.02], [-0.72, 0.24]], [[-0.24, -0.12], [-0.74, -0.06]], [[-0.24, -0.22], [-0.8, -0.38]], [[-0.26, -0.34], [-0.52, -0.72]]] as const) pen.line(mark, 0.075, a, b);
    else if (c.design === 'zigzag') pen.line(mark, 0.05, [-0.24, 0.42], [-0.3, 0.26], [-0.46, 0.27], [-0.42, 0.1], [-0.58, 0.05], [-0.48, -0.08], [-0.62, -0.18], [-0.5, -0.26], [-0.58, -0.42], [-0.42, -0.42], [-0.4, -0.6]);
    pen.curve(lerpColor(tail, line, 0.6), 0.04, curl);
    if (fine) for (const [x, y, a] of [[-0.36, 0.12, 0.6], [-0.34, -0.1, 0.9], [-0.62, 0.12, 0.5], [-0.6, -0.36, 1.2], [-0.46, 0.34, 0.2], [-0.5, -0.56, 1.7]]) pen.curve(distinct(tail, [lerpColor(tail, white, 0.7), lerpColor(tail, line, 0.5)], 45), 0.024, [[x, y], polar(0.06, -a, x, y), polar(0.12, -a - 0.4, x, y)]);
    // Back and hip
    pen.blob(fur, [[0.3, -0.5], [0.1, -0.38], [-0.1, -0.14], [-0.18, 0.12], [-0.12, 0.42], [0.2, 0.5], [0.5, 0.34], [0.6, 0.0], [0.62, -0.3]], 0.022, line);
    if (c.design === 'spots') for (const [x, y, r] of [[0.02, -0.12, 0.05], [0.14, -0.26, 0.042], [-0.06, 0.06, 0.05], [0.1, 0.02, 0.036]]) pen.disc(mark, x, y, r);
    pen.blob(belly, [[0.42, -0.2], [0.34, 0.0], [0.38, 0.24], [0.56, 0.24], [0.66, 0.02], [0.62, -0.18]], 0);
    pen.blob(fur, [[0.02, 0.06], [0.2, 0.0], [0.34, 0.14], [0.34, 0.34], [0.2, 0.46], [-0.06, 0.44], [-0.12, 0.24]], 0.02, line);
    // Foot
    const foot = c.design === 'socks' ? mark : fur;
    pen.blob(foot, [[0.2, 0.32], [0.42, 0.2], [0.62, 0.17], [0.72, 0.2], [0.64, 0.31], [0.44, 0.35], [0.3, 0.44]], 0.02, line);
    if (fine) for (const x of [0.6, 0.655]) pen.line(shade, 0.014, [x, 0.21], [x + 0.03, 0.27]);
    if (c.scarf) pen.limb(c.scarf, [[0.26, -0.24], [0.42, -0.17], [0.58, -0.22]], [0.045], 0.018, line);
    // Head
    pen.blob(fur, [[0.29, -0.67], [0.36, -0.66], [0.38, -0.8], [0.48, -0.66], [0.6, -0.57], [0.7, -0.42], [0.68, -0.29], [0.56, -0.22], [0.36, -0.22], [0.22, -0.34], [0.22, -0.54]], 0.022, line);
    pen.poly(rose, [[0.375, -0.655], [0.392, -0.74], [0.44, -0.65]], 0);
    pen.disc(belly, 0.55, -0.31, 0.12, 0.075, 0.1);
    pen.disc(line, 0.675, -0.375, 0.032, 0.028);
    if (fine) pen.disc(lerpColor(fur, rose, 0.75), 0.42, -0.34, 0.045, 0.032);
    pen.arc(line, 0.018, 0.59, -0.33, 0.045, c.mood === 'worried' ? Math.PI * 1.1 : 0.3, c.mood === 'worried' ? Math.PI * 1.8 : Math.PI * 0.8);
    if (c.mood === 'proud') pen.box(white, 0.575, -0.3, 0.035, 0.045, 0.006, 0.01, line);
    // Arms hold on
    const paw = c.design === 'socks' ? mark : fur;
    pen.limb(fur, [[0.36, -0.12], [0.48, 0.02], [0.63, -0.04]], [0.05, 0.045, 0.036], 0.02, line);
    pen.disc(paw, 0.635, -0.04, 0.036);
    pen.limb(fur, [[0.38, -0.16], [0.52, -0.08], [0.63, -0.14]], [0.045, 0.04, 0.034], 0.02, line);
  });
  const [x, y] = [0.485, -0.455];
  const lid = distinct(fur, [line, white], 95);
  if (c.mood === 'asleep') pen.arc(lid, 0.024, x, y - 0.01, 0.055, 0.2, Math.PI - 0.2);
  else if (c.mood === 'happy') pen.arc(lid, 0.024, x, y + 0.03, 0.055, Math.PI + 0.2, TAU - 0.2);
  else {
    pen.ball(white, x, y, 0.068, 0.074, 0, 0.014, line);
    const [dx, dy] = c.mood === 'aside' ? [-0.026, -0.006] : c.mood === 'worried' ? [0.024, 0.026] : [0.018, 0];
    pen.disc(line, x + dx, y + dy, c.mood === 'worried' ? 0.028 : 0.04);
    pen.disc(white, x + dx - 0.012, y + dy - 0.015, 0.012);
    if (c.mood === 'worried') pen.line(lid, 0.018, [x - 0.07, y - 0.085], [x + 0.03, y - 0.115]);
  }
}

// ── Acorns ─────────

interface Nut {
  shell: string;
  cap: string;
  mark: string;
  extra: string;
  design: number;
  kind: 'plain' | 'heart' | 'decoy' | 'face' | 'stripe';
}
function acorn(pen: Pen, hues: Hues, n: Nut) {
  const { white, line, red, brown, gold } = hues;
  pen.form(n.shell, traceTile(ACORN), 0);
  pen.clip(traceTile(ACORN), () => {
    pen.limb(lerpColor(n.shell, white, 0.5), [[-0.21, 0.02], [-0.17, 0.16], [-0.09, 0.27]], [0.018, 0.026, 0.01], 0);
    if (n.kind === 'stripe') for (const k of [-0.16, 0, 0.16]) pen.curve(n.mark, 0.035, [[k * 1.3, -0.1], [k * 1.2, 0.14], [k * 0.3, 0.36]]);
    if (n.kind === 'heart') pen.form(red, (c) => {
      c.moveTo(0.02, 0.23);
      c.bezierCurveTo(-0.16, 0.1, -0.1, 0.0, -0.02, 0.02);
      c.quadraticCurveTo(0.02, 0.03, 0.02, 0.07);
      c.bezierCurveTo(0.03, 0.0, 0.17, 0.0, 0.14, 0.11);
      c.quadraticCurveTo(0.11, 0.17, 0.02, 0.23);
    }, 0.016, line);
    if (n.kind === 'decoy') {
      // Made of planks, with nails
      for (const y of [0.0, 0.11, 0.22]) pen.line(brown, 0.018, [-0.4, y], [0.4, y + 0.02]);
      for (const [x, y] of [[-0.16, 0.05], [0.17, 0.06], [-0.1, 0.17], [0.11, 0.17]]) pen.disc(line, x, y, 0.018);
      pen.poly(gold, [[-0.07, 0.03], [0.09, 0.05], [0.07, 0.12], [-0.08, 0.1]], 0.012, line);
    }
    if (n.kind === 'face') {
      for (const s of [-1, 1]) {
        pen.ball(white, s * 0.085, 0.07, 0.05, 0.055, 0, 0.013, line);
        pen.disc(line, s * 0.085 + 0.012, 0.075, 0.022);
      }
      pen.disc(line, 0, 0.17, 0.024, 0.03);
    }
    // Cap
    const cap: Trace = (c) => {
      c.moveTo(-0.5, -0.09);
      c.quadraticCurveTo(-0.3, -0.02, 0, -0.03);
      c.quadraticCurveTo(0.3, -0.02, 0.5, -0.09);
      c.lineTo(0.5, -0.6);
      c.lineTo(-0.5, -0.6);
      c.closePath();
    };
    pen.form(n.cap, cap, 0.024, line);
    pen.clip(cap, () => {
      weave(pen, n.design, [n.mark, n.extra], [-0.4, -0.4, 0.4, 0], 0.115);
      pen.box(n.cap, -0.06, -0.52, 0.12, 0.13, 0.02, 0);
    });
    pen.stroke(line, 0.024, (c) => {
      c.moveTo(-0.37, -0.095);
      c.quadraticCurveTo(0, 0.02, 0.37, -0.095);
    });
  });
}

// scheme-mode: semantic — bg tints one coat, foregrounds for fur, shells and caps
export const squirrelAndAcornTiles: PatternGenerator = {
  name: 'squirrel-and-acorn-tiles',
  displayName: 'Squirrel and Acorn Tiles',
  description:
    'Squirrels and acorns fill the picture without a gap. Each one holds the acorn that leans on the tail of the next, and nobody dares to let go. One nut is a wooden decoy, and a woodpecker has marked one with a small heart.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coatDesigns = getParam(options, paramDefs, 'coatDesigns');
    const acornDesigns = Math.round(getParam(options, paramDefs, 'acornDesigns'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const hues = huesOf(look);
    const { white, line, brown, sand, grey, gold, blue, red, orange, green, leaf, plum, rose } = hues;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.28 * getParam(options, paramDefs, 'tileSize'), 60);
    const [slideX, slideY, leanRoll, firstCoat, firstCap, firstWeave, firstMood, side] = rolls(forkRand(rand), 8);
    const tileAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const coats = single ? [0.62, 0.84, 0.46, 0.74, 0.96].map(by) : [orange, lerpColor(brown, orange, 0.35), lerpColor(grey, white, 0.25), lerpColor(red, brown, 0.3), lerpColor(sand, gold, 0.25), lerpColor(blue, white, 0.35)];
    const shells = single ? [0.9, 0.7].map(by) : [lerpColor(gold, sand, 0.3), lerpColor(leaf, gold, 0.35), sand, gold];
    const caps = single ? [0.1, 0.3, 0.2].map(by) : [green, blue, plum, red, lerpColor(brown, ink, 0.2)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(side < 0.5 ? -unit : unit, unit);
    const lean = (leanRoll - 0.5) * 0.2;
    ctx.rotate(lean);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const [reachX, reachY] = [halfX * cos + halfY * Math.abs(sin) + 0.8, halfY * cos + halfX * Math.abs(sin) + 0.8];
    const [offX, offY] = [slideX - 0.5, (slideY - 0.5) * HIGH];
    for (let j = Math.floor((-reachY - offY) / HIGH); j * HIGH + offY < reachY; j++) for (let i = Math.floor(-reachX - offX); i + offX < reachX; i++) {
      const [x, y] = [i + offX, j * HIGH + offY];
      if (Math.abs(x * cos - y * sin) > halfX + 0.85 || Math.abs(x * sin + y * cos) > halfY + 0.85) continue;
      const own = rolls(tileAt(i, j), 6);
      const diag = Math.floor((i - j) / 2);
      if (wrap(i + j, 2) === 0) {
        const fur = coats[wrap(diag + j * 2 + Math.floor(firstCoat * coats.length), coats.length)];
        const design = own[0] < coatDesigns ? pick(['rings', 'spots', 'zigzag', 'socks'] as const, own[1]) : 'none';
        pen.at(x, y, 1, (p) => squirrel(p, hues, {
          fur,
          tail: lerpColor(fur, own[2] < 0.6 ? white : line, own[2] < 0.6 ? 0.5 : 0.34),
          belly: lerpColor(fur, white, 0.74),
          design,
          mark: distinct(fur, [own[3] < 0.5 ? lerpColor(brown, line, 0.4) : white, white, line], 80),
          mood: pick(['proud', 'worried', 'happy', 'aside', 'worried', 'asleep'] as const, wrap(diag * 5 + j * 2 + Math.floor(firstMood * 6), 6) / 6 + 0.01),
          scarf: own[4] < 0.35 ? distinct(fur, [caps[wrap(diag + j, caps.length)], ...caps, white], 90) : undefined,
        }));
      } else {
        const shell = shells[wrap(diag + j + Math.floor(firstCap * 4), shells.length)];
        const cap = distinct(shell, [caps[wrap(diag * 2 + j + Math.floor(firstCap * caps.length), caps.length)], ...caps, ink], 80);
        const mark = distinct(cap, [white, gold, line], 90);
        pen.at(x, y, 1, (p) => acorn(p, hues, {
          shell,
          cap,
          mark,
          extra: distinct(cap, [rose, gold, white, line], 70),
          design: wrap(diag + j * 3 + Math.floor(firstWeave * 7), acornDesigns) + (acornDesigns < 7 ? Math.floor(firstWeave * (8 - acornDesigns)) : 0),
          kind: pick(['plain', 'stripe', 'heart', 'plain', 'decoy', 'face', 'plain'] as const, own[5]),
        }));
      }
      // One line for both, over everything
      pen.at(x, y, 1, (p) => p.stroke(line, 0.034, traceTile(wrap(i + j, 2) ? ACORN : SQUIRREL)));
    }
    ctx.restore();
  },
};
