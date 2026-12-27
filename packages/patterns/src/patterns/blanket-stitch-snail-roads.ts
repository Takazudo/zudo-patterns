import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'patchSize', label: 'Patch Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'seamTurns', label: 'Seam Turns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

// ── Small animals ─────────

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
/** The places of a row that can show: a thing at `i * step + shift` reaches `before` to the one side and `after` to the other */
function places(half: number, step: number, shift: number, before = step, after = before): number[] {
  const first = Math.ceil((-half - after - shift) / step);
  const count = Math.floor((half + before - shift) / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => first + i);
}
/** The entry at an index that can be negative or too large */
const ring = <T,>(list: readonly T[], index: number): T => list[wrap(Math.floor(index), list.length)];

// ── Snails ─────────

interface Snail {
  skin: string;
  shell: string;
  mark: string;
  load: string;
  /** What it carries, 0 to 8 */
  kind: number;
  mood: number;
}
/** What stands on a shell, with its foot at (0, 0) */
const LOADS: readonly ((pen: Pen, hues: Hues, color: string) => void)[] = [
  (pen, { line, gold }, color) => { // Suitcase
    pen.arc(line, 0.04, 0, -0.27, 0.07, Math.PI, TAU);
    pen.box(color, -0.18, -0.26, 0.36, 0.26, 0.04);
    for (const x of [-0.1, 0.07]) pen.flat(gold, x, -0.26, 0.04, 0.26);
  },
  (pen, { white, line }, color) => { // A ball of wool
    pen.ball(color, 0, -0.15, 0.17);
    for (const t of [0, 1, 2]) pen.arc(t ? lerpColor(color, line, 0.4) : white, 0.025, 0.02 * t, -0.15, 0.06 + t * 0.035, t * 1.4, t * 1.4 + 2.5);
    pen.line(white, 0.03, [-0.16, -0.36], [0.12, -0.05]);
  },
  (pen, { leaf, rose, gold }, color) => { // A flower in its pot
    pen.line(leaf, 0.035, [0, -0.16], [0, -0.36]);
    pen.limb(leaf, [[0, -0.22], [0.12, -0.3]], [0.02, 0.04], 0.015);
    for (let i = 0; i < 5; i++) pen.ball(rose, ...polar(0.07, i * 1.257, 0, -0.4), 0.055, undefined, 0, 0.012);
    pen.disc(gold, 0, -0.4, 0.045);
    pen.poly(color, [[-0.13, -0.18], [0.13, -0.18], [0.09, 0], [-0.09, 0]]);
  },
  (pen, { white, line, red }) => { // A letter, second day
    pen.box(white, -0.2, -0.27, 0.4, 0.26, 0.02);
    pen.line(line, 0.022, [-0.19, -0.26], [0, -0.11], [0.19, -0.26]);
    pen.disc(red, 0, -0.11, 0.045);
  },
  (pen, { white, rose, red, sand }) => { // Cake for somebody
    pen.box(sand, -0.17, -0.16, 0.34, 0.16, 0.02);
    pen.box(rose, -0.17, -0.2, 0.34, 0.09, 0.04);
    for (const x of [-0.1, 0, 0.1]) pen.disc(white, x, -0.05, 0.024);
    pen.ball(red, 0, -0.25, 0.05);
  },
  (pen, { gold, line }, color) => { // A lamp
    pen.line(line, 0.035, [0, 0], [0, -0.2]);
    pen.poly(color, [[-0.17, -0.17], [-0.08, -0.36], [0.08, -0.36], [0.17, -0.17]]);
    pen.flat(gold, -0.13, -0.19, 0.26, 0.035);
  },
  (pen, { line, white }, color) => { // A sail, for the hurry
    pen.line(line, 0.03, [0, 0], [0, -0.5]);
    pen.poly(color, [[0.02, -0.48], [0.02, -0.08], [0.3, -0.12]]);
    pen.poly(white, [[-0.02, -0.4], [-0.02, -0.1], [-0.18, -0.12]]);
  },
  (pen, { white, sky, blue }) => { // Tea for the way
    pen.box(white, -0.12, -0.2, 0.24, 0.2, [0.02, 0.02, 0.09, 0.09]);
    pen.arc(white, 0.03, 0.14, -0.12, 0.05, -1.4, 1.4);
    pen.flat(blue, -0.12, -0.14, 0.24, 0.04);
    for (const x of [-0.05, 0.05]) pen.curve(sky, 0.025, [[x, -0.24], [x + 0.03, -0.3], [x - 0.02, -0.36], [x + 0.02, -0.42]]);
  },
];
/** A snail on y = 0, one unit long, on its way to the right */
function snail(pen: Pen, hues: Hues, s: Snail) {
  const { white, line, rose } = hues;
  const edge = lerpColor(s.skin, line, 0.6);
  for (const [x, tip] of [[0.36, 0.33], [0.44, 0.52]]) {
    pen.limb(s.skin, [[x, -0.34], [tip, -0.56]], [0.028, 0.022], 0.03, edge);
    pen.ball(white, tip, -0.58, 0.062, 0.066, 0, 0.02, line);
    pen.disc(line, tip + 0.02, -0.575, 0.032);
  }
  pen.limb(s.skin, [[-0.5, -0.03], [-0.15, -0.075], [0.22, -0.08], [0.36, -0.2], [0.41, -0.32]], [0.025, 0.075, 0.085, 0.09, 0.1], 0.035, edge);
  if (s.mood === 0) pen.arc(line, 0.026, 0.45, -0.32, 0.05, 0.1, Math.PI - 0.5);
  else if (s.mood === 1) pen.disc(line, 0.465, -0.27, 0.024);
  else pen.line(line, 0.026, [0.43, -0.265], [0.49, -0.275]);
  pen.disc(rose, 0.375, -0.28, 0.03, 0.024);
  pen.at(-0.08, -0.5, 1, (p) => LOADS[s.kind % LOADS.length](p, hues, s.load), -0.06);
  pen.ball(s.shell, -0.08, -0.3, 0.25, 0.235, 0, 0.035, line);
  pen.curve(s.mark, 0.05, [[0.1, -0.16], [-0.06, -0.12], [-0.26, -0.26], [-0.16, -0.46], [0.05, -0.42], [0.06, -0.25], [-0.08, -0.22], [-0.13, -0.32], [-0.06, -0.34]]);
}

// scheme-mode: semantic — foregrounds for patches and shells, the palest tone for the roads
export const blanketStitchSnailRoads: PatternGenerator = {
  name: 'blanket-stitch-snail-roads',
  displayName: 'Blanket Stitch Snail Roads',
  description:
    'The snails have been told to stay on the seams. A crossing of four threads needs somebody to direct the traffic, a button is a park, and one has gone straight over the red patch and is spoken of.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const patchSize = getParam(options, paramDefs, 'patchSize');
    const seamTurns = getParam(options, paramDefs, 'seamTurns');
    const travellers = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, rose, brown, sand, grey } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37*patchSize, 84);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [first[0] - 0.5, first[1] - 0.5];
    const cloths = single
      ? [by(0.3), by(0.62), by(0.46), by(0.2), by(0.74)]
      : [blue, gold, green, rose, plum, orange, lerpColor(sky, blue, 0.3), leaf, lerpColor(brown, orange, 0.2)];
    const road = single ? by(night ? 0.98 : 1) : lerpColor(sand, white, 0.45);
    const thread = single ? by(0.06) : lerpColor(ink, blue, 0.2);
    const half = 0.105;
    const bend = 0.36;
    const redPatch = (i: number, j: number) => !single && wrap(i * 2 + j * 5 + Math.floor(first[2] * 11), 11) === 0;

    // Patches: (i, j) lies between the seams i and i + 1
    const across = places(halfX, 1, offX, 0.5, 1.5);
    const down = places(halfY, 1, offY, 0.5, 1.5);
    for (const j of down) for (const i of across) {
      const [x, y] = [i + offX, j + offY];
      const own = rolls(cellAt(i, j), 6);
      const stray = redPatch(i, j) || (single && wrap(i * 2 + j * 5 + Math.floor(first[2] * 11), 11) === 0);
      const base = stray ? (single ? by(0.4) : red) : ring(cloths, i * 2 + j * 3 + first[3] * cloths.length);
      const other = distinct(base, [lerpColor(base, white, 0.45), white, line], 60);
      const strong = distinct(base, [ring(cloths, i + j * 2 + 3), white, gold, line], 100);
      pen.flat(base, x - 0.01, y - 0.01, 1.02, 1.02);
      const design = wrap(i * 3 + j * 5 + Math.floor(first[4] * 10), 10);
      pen.clip((c) => c.rect(x, y, 1, 1), () => {
        if (stray) for (const k of [0.25, 0.5, 0.75]) pen.line(lerpColor(base, line, 0.16), 0.02, [x + k, y], [x + k, y + 1]);
        else if (design < 7) weave(pen, design, [other, strong], [x, y, x + 1.1, y + 1.1], design === 0 ? 0.2 : 0.22);
        else if (design === 7) for (let k = -4; k < 5; k++) pen.line(other, 0.055, [x + k * 0.22, y], [x + k * 0.22 + 1, y + 1]);
        else if (design === 8) for (let k = 0; k < 4; k++) pen.stroke(k % 2 ? strong : other, 0.05, (c) => c.arc(x + 0.5, y + 0.5, 0.14 + k * 0.13, 0, TAU));
        else for (let k = 0; k < 16; k++) pen.facet(k % 2 ? other : strong, [x + (k % 4) * 0.25 + 0.03, y + (Math.floor(k / 4) + 0.88) * 0.25], [x + ((k % 4) + 0.88) * 0.25, y + (Math.floor(k / 4) + 0.88) * 0.25], [x + (k % 4) * 0.25 + 0.125, y + (Math.floor(k / 4) + 0.12) * 0.25]);
      });
      if (stray) continue;
      // Places to stop at
      const plain = distinct(base, [ring(cloths, i * 2 + j + 5), ...cloths, white], 100);
      const seam = distinct(plain, [white, gold, line], 110);
      const stop = own[0];
      if (stop < 0.3) pen.at(x + 0.5, y + 0.5, 1, (p) => {
        // A button is a park
        p.ball(plain, 0, 0, 0.235, undefined, 0, 0.02, line);
        p.stroke(lerpColor(plain, line, 0.35), 0.016, (c) => c.arc(0, 0, 0.17, 0, TAU));
        for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) p.disc(line, a * 0.055, b * 0.055, 0.026);
        for (const s of [-1, 1]) p.line(seam, 0.024, [s * -0.055, -0.055], [s * 0.055, 0.055]);
        for (const [a, tone] of [[0.5, green], [2.4, leaf], [4.4, green]] as const) {
          const [tx, ty] = polar(0.235, a + own[1]);
          p.line(brown, 0.028, [tx, ty + 0.06], [tx, ty]);
          p.ball(distinct(base, [tone, white], 50), tx, ty - 0.05, 0.075, 0.085);
        }
      });
      else if (stop < 0.55) pen.at(x + 0.5, y + 0.52, 1, (p) => {
        // A pocket, with somebody at home
        const skin = distinct(plain, [sand, orange, white], 80);
        if (own[2] < 0.6) {
          p.at(0.02, -0.18, 0.34, (q) => snail(q, hues, { skin, shell: ring(cloths, i + j), mark: white, load: gold, kind: 3, mood: 0 }));
        } else for (const [dx, tone] of [[-0.09, white], [0.0, strong], [0.09, white]] as const) p.poly(tone, [[dx - 0.07, -0.1], [dx, -0.3], [dx + 0.07, -0.1]]);
        p.form(plain, (c) => {
          c.moveTo(-0.23, -0.17);
          c.lineTo(0.23, -0.17);
          c.lineTo(0.22, 0.14);
          c.lineTo(0, 0.25);
          c.lineTo(-0.22, 0.14);
          c.closePath();
        }, 0.02, line);
        p.line(seam, 0.016, [-0.2, -0.11], [0.2, -0.11]);
        for (const [a, b] of [[[-0.19, -0.07], [-0.18, 0.12]], [[-0.18, 0.12], [0, 0.21]], [[0, 0.21], [0.18, 0.12]], [[0.18, 0.12], [0.19, -0.07]]] as const) for (let k = 0; k < 4; k++) p.line(seam, 0.014, between(a, b, k / 4 + 0.05), between(a, b, k / 4 + 0.17));
      });
      else if (stop < 0.75) pen.at(x + 0.5, y + 0.5, 1, (p) => {
        // A ribbon
        for (const s of [-1, 1]) {
          p.poly(plain, [[0, 0.02], [s * 0.17, 0.25], [s * 0.05, 0.23]], 0.02, line);
          p.blob(plain, [[0, 0], [s * 0.13, -0.15], [s * 0.27, -0.12], [s * 0.27, 0.08], [s * 0.13, 0.1]], 0.02, line);
          p.curve(lerpColor(plain, line, 0.4), 0.016, [[s * 0.05, -0.01], [s * 0.13, -0.05], [s * 0.2, -0.02]]);
        }
        p.box(seam, -0.05, -0.055, 0.1, 0.11, 0.025, 0.018, line);
      }, (own[3] - 0.5) * 0.7);
    }

    // The roads follow the seams: straight over a crossing, or round two bends
    const turnOf = (i: number, j: number) => {
      const [a, b] = rolls(cellAt(i, j, 1), 2);
      return a < seamTurns ? (b < 0.5 ? 1 : 2) : 0;
    };
    const nodes = down.concat(down[down.length - 1] + 1).flatMap((j) => across.concat(across[across.length - 1] + 1).map((i) => [i, j, turnOf(i, j)] as const));
    const roads: Trace = (c) => {
      for (const [i, j, turn] of nodes) {
        const [x, y] = [i + offX, j + offY];
        for (const [dx, dy] of [[1, 0], [0, 1]]) {
          c.moveTo(x + dx * (turn ? bend : 0), y + dy * (turn ? bend : 0));
          const next = turnOf(i + dx, j + dy) ? 1 - bend : 1;
          c.lineTo(x + dx * next, y + dy * next);
        }
        if (!turn) {
          for (const [dx, dy] of [[1, 0], [0, 1]]) {
            c.moveTo(x - dx * bend, y - dy * bend);
            c.lineTo(x + dx * bend, y + dy * bend);
          }
          continue;
        }
        for (const s of [-1, 1]) {
          const [px, py] = [s, turn === 1 ? -s : s];
          c.moveTo(x + px * bend, y);
          c.quadraticCurveTo(x + px * bend * 0.12, y + py * bend * 0.12, x, y + py * bend);
        }
      }
    };
    const pave = (color: string, wide: number, dash: readonly number[] = [], cap: CanvasLineCap = 'butt') => {
      ctx.setLineDash([...dash]);
      ctx.lineCap = cap;
      ctx.lineJoin = 'round';
      ctx.lineWidth = wide;
      ctx.strokeStyle = color;
      ctx.beginPath();
      roads(ctx);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    // Blanket stitches stick out on both sides
    pave(withAlpha(thread, 0.22), half * 2 + 0.11);
    pave(thread, half * 2 + 0.13, [Math.max(0.024, 1.2 / unit), 0.072 - Math.max(0, 1.2 / unit - 0.024)]);
    pave(thread, half * 2 + Math.max(0.036, 2 / unit), [], 'round');
    pave(road, half * 2, [], 'round');
    if (unit > 40) pave(lerpColor(road, thread, 0.4), 0.014, [0.06, 0.045]);

    const skins = single ? [by(0.62), by(0.8), by(0.5)] : [lerpColor(orange, sand, 0.35), lerpColor(leaf, sand, 0.35), lerpColor(rose, sand, 0.2), lerpColor(grey, sand, 0.4), lerpColor(brown, sand, 0.35)];
    const shells = single ? [by(0.2), by(0.45), by(0.1)] : [red, blue, green, plum, orange, gold, line];
    const travellerOf = (roll: readonly number[], place: number): Snail => {
      const shell = ring(shells, place + roll[1] * 2);
      return {
        skin: ring(skins, place * 2 + roll[2] * 3),
        shell,
        mark: distinct(shell, [white, gold, line], 110),
        load: distinct(shell, [ring(shells, place + 3), ...shells, white], 70),
        kind: wrap(place * 3 + Math.floor(roll[3] * 3), LOADS.length),
        mood: Math.floor(roll[4] * 3),
      };
    };
    // The one that went straight over the red patch, and the trail that everybody talks about
    for (const j of down) for (const i of across) if (wrap(i * 2 + j * 5 + Math.floor(first[2] * 11), 11) === 0) {
      const [x, y] = [i + offX, j + offY];
      pen.curve(lerpColor(single ? by(0.4) : red, white, 0.55), 0.06, [[x + half, y + 0.86], [x + 0.3, y + 0.76], [x + 0.36, y + 0.55], [x + 0.56, y + 0.52]]);
      pen.at(x + 0.6, y + 0.52, 0.52, (p) => snail(p, hues, { ...travellerOf(rolls(cellAt(i, j, 4), 5), i + j), shell: single ? by(0.1) : gold, mark: single ? white : line, kind: 6 }), -0.35);
    }
    for (const [i, j, turn] of nodes) {
      const [x, y] = [i + offX, j + offY];
      for (const [k, [dx, dy]] of ([[1, 0], [0, 1]] as const).entries()) {
        const own = rolls(cellAt(i, j, 2 + k), 6);
        if (own[0] > travellers) continue;
        const back = own[5] < 0.5;
        const traveller = travellerOf(own, i * 2 + j * 3 + k);
        if (k === 0) pen.at(x + 0.5 * dx, y + 0.05, 0.4, (p) => snail(p, hues, traveller), 0, back);
        else pen.at(x + (back ? 0.05 : -0.05), y + 0.5 * dy, 0.4, (p) => snail(p, hues, traveller), back ? -Math.PI / 2 : Math.PI / 2);
      }
      if (turn || cellAt(i, j, 5)() > 0.75) continue;
      // Somebody directs the traffic
      pen.at(x, y, 1, (p) => {
        p.ball(single ? by(0.55) : green, 0, 0.01, 0.17, 0.17, 0, 0.018, line);
        p.stroke(white, 0.02, (c) => c.arc(0, 0.01, 0.135, 0, TAU));
        const skin = ring(skins, i + j * 2);
        p.at(-0.02, 0.075, 0.38, (q) => {
          q.line(line, 0.05, [0.32, -0.3], [0.62, -0.66]);
          q.ball(distinct(road, [green, line], 80), 0.66, -0.72, 0.14, undefined, 0, 0.03, line);
          q.disc(white, 0.66, -0.72, 0.07);
          snail(q, hues, { skin, shell: single ? by(0.12) : blue, mark: white, load: red, kind: 7, mood: 1 });
        });
      });
    }
    ctx.restore();
  },
};
