import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coatDesigns', label: 'Coat Designs', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'hatBands', label: 'Hat Bands', min: 1, max: 7, step: 1, defaultValue: 7 },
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
// Rabbits sit at (0, 0) and hats hang below them, upside down. Both repeat at (WIDE, 0) and
// (WIDE / 2, -HIGH). The side of a hat is the cheek of a rabbit, and the ears of one are the
// space beside the feet of the next, so every edge is written down once.

type Corner = readonly [x: number, y: number, sharp?: 1];
const WIDE = 2;
const HIGH = 1.9;

/** The right foot and hip, seen again as the outer side of an ear */
const HIP: readonly Corner[] = [[0.73, -0.2], [0.66, -0.4], [0.63, -0.54]];
/** Here ear, hat and shoulder meet */
const SHOULDER: Corner = [0.62, -0.62, 1];
/** Neck, cheek and forehead, which are also the crown and the brim of a hat */
const CHEEK: readonly Corner[] = [[0.53, -0.72, 1], [0.61, -0.85], [0.66, -1.04], [0.65, -1.24], [0.58, -1.44], [0.45, -1.6], [0.29, -1.7], [0.16, -1.75], [0.105, -1.81]];
/** Between two ears and below two feet */
const TIPS: readonly Corner[] = [[-0.29, -2.67], [-0.13, -2.65], [0, -2.5, 1], [0.13, -2.65], [0.29, -2.67]];
const TOES: readonly Corner[] = [[0.6, 0.07], [0.28, 0.08], [0, 0.01], [-0.28, 0.08], [-0.6, 0.07]];

const flipped = (corners: readonly Corner[]): Corner[] => corners.map(([x, y, sharp]): Corner => [-x, y, sharp]).reverse();
/** The same edge in the frame of the neighbour half a step on */
const beside = (corners: readonly Corner[], dy: number): Corner[] => corners.map(([x, y, sharp]) => [WIDE / 2 - x, y + dy, sharp]);

/** Smooth between the sharp corners */
function outlineOf(corners: readonly Corner[]): Dot[] {
  const first = corners.findIndex(([, , sharp]) => sharp);
  const result: Dot[] = [];
  let run: Dot[] = [];
  for (const [x, y, sharp] of [...corners.slice(first), ...corners.slice(0, first + 1)]) {
    run.push([x, y]);
    if (!sharp || run.length < 2) continue;
    result.push(...sampleLimb(run, [0], 5).slice(0, -1).map(([a, b]): Dot => [a, b]));
    run = [[x, y]];
  }
  return result;
}
const FOOT: Corner = [0.8, 0, 1];
const RIGHT: readonly Corner[] = [FOOT, ...HIP, SHOULDER, ...CHEEK, ...beside([FOOT, ...HIP, SHOULDER], -HIGH)];
const RABBIT = outlineOf([...RIGHT, ...[...TIPS].reverse(), ...flipped(RIGHT), ...[...TOES].reverse()]);
const HAT_SIDE = beside([SHOULDER, ...CHEEK], HIGH);
const HAT = outlineOf([...HAT_SIDE, FOOT, ...TOES, ...flipped([...HAT_SIDE, FOOT]), ...TIPS.map(([x, y, sharp]): Corner => [x, y + 2 * HIGH, sharp])]);
const traceTile = (points: readonly Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

// ── Rabbits ─────────

interface Bunny {
  coat: string;
  mark: string;
  extra: string;
  belly: string;
  /** Design of the coat, or -1 */
  weave: number;
  mood: 'proud' | 'happy' | 'aside' | 'shocked' | 'sleepy' | 'wink';
  dress: 'none' | 'cuffs' | 'bow' | 'vest';
  cloth: string;
  clothMark: string;
  patch: boolean;
}

function rabbit(pen: Pen, hues: Hues, b: Bunny) {
  const { white, line, rose } = hues;
  const { coat, mark, belly } = b;
  const shade = lerpColor(coat, line, 0.3);
  pen.form(coat, traceTile(RABBIT), 0);
  pen.clip(traceTile(RABBIT), () => {
    const fine = pen.pixel > 34; // small tiles do without toes and whiskers
    if (b.weave >= 0) weave(pen, b.weave, [mark, b.extra], [-0.85, -1.9, 0.85, 0.1], 0.2);
    // Ears
    for (const s of [-1, 1]) pen.limb(lerpColor(rose, coat, 0.1), [[s * 0.1, -1.95], [s * 0.19, -2.25], [s * 0.2, -2.46]], [0.03, 0.095, 0.06], 0);
    pen.line(line, 0.035, [0, -1.72], [0, -2.5]);
    // The face stays free of the design
    pen.form(coat, (c) => c.ellipse(0, -1.12, b.weave >= 0 ? 0.53 : 0.8, 0.43, 0, 0, TAU), 0);
    if (fine) pen.curve(shade, 0.03, [[-0.6, -0.66], [0, -0.55], [0.6, -0.66]]);
    if (b.patch) pen.disc(mark, 0.36, -1.3, 0.36, 0.42, 0.3);
    // Tummy and feet
    if (b.dress === 'vest') {
      for (const s of [-1, 1]) {
        const half: Trace = (c) => {
          c.moveTo(s * 0.02, -0.12);
          c.lineTo(s * 0.18, -0.64);
          c.lineTo(s * 0.7, -0.66);
          c.lineTo(s * 0.7, 0);
          c.quadraticCurveTo(s * 0.3, 0.02, s * 0.02, -0.12);
          c.closePath();
        };
        pen.form(b.cloth, half, 0.03, line);
        pen.clip(half, () => weave(pen, 2, [b.clothMark, b.clothMark], [s < 0 ? -0.7 : 0.02, -0.7, s < 0 ? 0 : 0.7, 0.02], 0.13));
      }
      for (const y of [-0.42, -0.28]) pen.disc(hues.gold, 0.1, y, 0.03);
    } else pen.ball(belly, 0, -0.2, 0.32, 0.3, 0, 0.028, shade);
    for (const s of [-1, 1]) {
      pen.ball(coat, s * 0.46, 0.0, 0.32, 0.17, s * 0.12, 0.034, line);
      if (fine) pen.disc(rose, s * 0.46, 0.02, 0.1, 0.07);
      if (fine) for (const k of [-1, 0, 1]) pen.disc(rose, s * 0.46 + k * 0.12, -0.08 + Math.abs(k) * 0.015, 0.036, 0.034);
    }
    // Arms
    for (const s of [-1, 1]) {
      const up = b.mood === 'shocked';
      const hand: Dot = up ? [s * 0.34, -0.84] : [s * 0.13, -0.36];
      pen.limb(coat, [[s * 0.5, -0.56], [s * 0.42, up ? -0.5 : -0.34], hand], [0.09, 0.09, 0.075], 0.034, line);
      if (b.dress === 'cuffs') pen.limb(white, [between([s * 0.42, up ? -0.5 : -0.34], hand, 0.35), between([s * 0.42, up ? -0.5 : -0.34], hand, 0.65)], [0.1, 0.1], 0.03, line);
      if (b.dress === 'cuffs') pen.disc(hues.red, ...between([s * 0.42, up ? -0.5 : -0.34], hand, 0.5), 0.026);
    }
    if (b.dress === 'bow') {
      for (const s of [-1, 1]) pen.poly(b.cloth, [[0, -0.62], [s * 0.26, -0.74], [s * 0.26, -0.5]], 0.03, line);
      pen.ball(b.clothMark, 0, -0.62, 0.05, 0.055, 0, 0.026, line);
    }
  });
  // Face
  for (const s of [-1, 1]) pen.disc(belly, s * 0.13, -0.92, 0.17, 0.13);
  const lip = distinct(belly, [line, white], 95);
  if (b.mood === 'shocked') pen.ball(line, 0, -0.82, 0.07, 0.08, 0, 0);
  else {
    pen.box(white, -0.055, -0.88, 0.11, 0.11, 0.02, 0.022, line);
    pen.curve(lip, 0.035, [[-0.17, -0.93], [-0.09, -0.87], [0, -0.95], [0.09, -0.87], [0.17, -0.93]]);
  }
  pen.disc(rose, 0, -1.01, 0.075, 0.055);
  if (pen.pixel > 34) for (const s of [-1, 1]) for (const y of [-0.04, 0.05]) pen.line(lip, 0.014, [s * 0.24, -0.93 + y * 0.6], [s * 0.5, -0.94 + y * 1.6]);
  if (pen.pixel > 34) for (const s of [-1, 1]) pen.disc(lerpColor(coat, rose, 0.7), s * 0.44, -1.0, 0.09, 0.06);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.29, -1.22];
    const under = b.patch && s > 0 ? mark : coat;
    const lid = distinct(under, [line, white], 95);
    if (b.mood === 'happy' || (b.mood === 'wink' && s > 0)) pen.arc(lid, 0.045, x, y + 0.05, 0.12, Math.PI * 1.1, Math.PI * 1.9);
    else if (b.mood === 'sleepy') pen.arc(lid, 0.045, x, y - 0.03, 0.12, Math.PI * 0.1, Math.PI * 0.9);
    else {
      const wide = b.mood === 'shocked' ? 0.16 : 0.135;
      pen.ball(white, x, y, wide, wide * 1.08, 0, 0.03, line);
      const look = b.mood === 'aside' ? 0.05 : 0;
      pen.disc(line, x + look, y + (b.mood === 'proud' ? -0.01 : 0.02), b.mood === 'shocked' ? 0.05 : 0.08);
      pen.disc(white, x + look - 0.025, y - 0.02, 0.024);
      if (b.mood === 'proud') pen.form(coat, (c) => {
        c.arc(x, y, wide + 0.02, Math.PI * 1.08, Math.PI * 1.92);
        c.closePath();
      }, 0.022, line);
    }
    if (b.mood === 'shocked' || b.mood === 'aside') pen.line(lid, 0.035, [x - s * 0.1, y - 0.24], [x + s * 0.08, y - 0.21]);
  }
}

// ── Hats ─────────

interface Topper {
  felt: string;
  band: string;
  mark: string;
  design: number;
  extra: 'none' | 'ears' | 'hand' | 'star' | 'mended';
  ear: string;
}
/** The opening is at y = 0, the crown ends at y = 1.2 */
function hat(pen: Pen, hues: Hues, h: Topper) {
  const { white, line, rose, gold } = hues;
  const { felt, band, mark } = h;
  pen.form(felt, traceTile(HAT), 0);
  pen.clip(traceTile(HAT), () => {
    // Light on one side, shade on the other
    if (pen.pixel > 34) pen.limb(lerpColor(felt, white, 0.24), [[-0.42, 0.34], [-0.26, 0.6], [-0.27, 0.92], [-0.34, 1.12]], [0.03, 0.05, 0.05, 0.03], 0);
    if (pen.pixel > 34) pen.limb(lerpColor(felt, line, 0.4), [[0.4, 0.3], [0.29, 0.6], [0.3, 0.9], [0.4, 1.2]], [0.02, 0.05, 0.05, 0.03], 0);
    const strip: Trace = (c) => {
      c.moveTo(-0.8, 0.32);
      c.quadraticCurveTo(0, 0.48, 0.8, 0.32);
      c.lineTo(0.8, 0.6);
      c.quadraticCurveTo(0, 0.77, -0.8, 0.6);
      c.closePath();
    };
    pen.form(band, strip, 0.03, line);
    pen.clip(strip, () => {
      if (h.design < 6) weave(pen, [0, 1, 2, 3, 4, 6][h.design], [mark, band], [-0.6, 0.3, 0.6, 0.78], h.design === 0 ? 0.13 : 0.2);
      else {
        // A buckle
        pen.box(gold, -0.14, 0.4, 0.28, 0.27, 0.03, 0.03, line);
        pen.flat(band, -0.075, 0.46, 0.15, 0.15);
      }
    });
    // Brim and opening
    pen.stroke(lerpColor(felt, line, 0.4), 0.03, (c) => {
      c.moveTo(-0.66, 0.2);
      c.quadraticCurveTo(0, 0.4, 0.66, 0.2);
    });
    pen.ball(lerpColor(felt, line, 0.72), 0, 0.09, 0.66, 0.1, 0, 0.03, line);
    if (h.extra === 'ears') for (const s of [-1, 1]) {
      // Somebody is still inside
      pen.limb(h.ear, [[s * 0.12, 0.1], [s * 0.24, 0.34], [s * 0.2, 0.66], [s * 0.23, 0.9]], [0.06, 0.1, 0.12, 0.04], 0.034, line);
      pen.limb(rose, [[s * 0.23, 0.34], [s * 0.2, 0.62], [s * 0.22, 0.8]], [0.03, 0.055, 0.02], 0);
    } else if (h.extra === 'hand') {
      // The magician waits his turn
      pen.poly(line, [[-0.17, 0.05], [0.17, 0.05], [0.15, 0.24], [-0.15, 0.24]], 0.03);
      pen.box(white, -0.16, 0.22, 0.32, 0.12, 0.03, 0.03, line);
      pen.disc(gold, 0.07, 0.28, 0.026);
      for (const [x0, x1, y1] of [[-0.12, -0.17, 0.92], [-0.04, -0.05, 1.0], [0.05, 0.07, 0.98], [0.12, 0.18, 0.88]]) pen.limb(white, [[x0, 0.6], [x1, y1]], [0.055, 0.045], 0.03, line);
      pen.limb(white, [[0.12, 0.44], [0.27, 0.56], [0.31, 0.72]], [0.06, 0.055, 0.045], 0.03, line);
      pen.box(white, -0.17, 0.35, 0.33, 0.32, 0.1, 0);
      for (const x of [-0.07, 0, 0.07]) pen.line(line, 0.02, [x, 0.42], [x * 1.1, 0.56]);
    } else if (h.extra === 'star') {
      pen.poly(gold, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.07 : 0.15, i * 0.628 + Math.PI / 2, 0, 0.94)), 0.028, line);
    } else if (h.extra === 'mended') {
      pen.box(mark, -0.13, 0.82, 0.24, 0.22, 0.02, 0.026, line);
      for (const [x, y] of [[-0.13, 0.88], [-0.13, 0.98], [0.11, 0.88], [0.11, 0.98]]) pen.line(white, 0.022, [x - 0.04, y], [x + 0.04, y]);
    }
  });
}

// scheme-mode: semantic — bg tints one coat, foregrounds for fur, felt and ribbons
export const rabbitAndHatTiles: PatternGenerator = {
  name: 'rabbit-and-hat-tiles',
  displayName: 'Rabbit and Hat Tiles',
  description:
    'Sitting rabbits and top hats fill the picture without a gap, cheek to crown and ear to foot, and it is not clear who pulls whom. One hat has ears, some rabbits wear cuffs, and a white glove has got in and waits its turn.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coatDesigns = getParam(options, paramDefs, 'coatDesigns');
    const hatBands = Math.round(getParam(options, paramDefs, 'hatBands'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const hues = huesOf(look);
    const { white, line, brown, sand, grey, rose, gold, blue, red, plum, green, orange } = hues;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172 * getParam(options, paramDefs, 'tileSize'), 30);
    const [slideX, slideY, leanRoll, firstCoat, firstHat, firstWeave, firstBand, firstMood] = rolls(forkRand(rand), 8);
    const tileAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const coats = single ? [0.95, 0.6, 0.78, 0.42, 0.88, 0.68].map(by) : [white, lerpColor(brown, sand, 0.36), lerpColor(grey, white, 0.3), sand, lerpColor(orange, white, 0.3), lerpColor(blue, white, 0.45), lerpColor(brown, line, 0.1)];
    const felts = single ? [0.06, 0.24, 0.14, 0.34].map(by) : [lerpColor(ink, blue, 0.15), deep(look, plum, 0.35), deep(look, green, 0.4), deep(look, blue, 0.35), deep(look, red, 0.2), lerpColor(ink, brown, 0.4)];
    const ribbons = single ? [0.92, 0.6, 0.76].map(by) : [red, gold, rose, hues.sky, orange, hues.leaf];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const lean = (leanRoll < 0.5 ? -1 : 1) * (0.05 + Math.abs(leanRoll - 0.5) * 0.24);
    ctx.rotate(lean);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const [reachX, reachY] = [halfX * cos + halfY * Math.abs(sin), halfY * cos + halfX * Math.abs(sin)];
    for (let j = Math.floor((-reachY - offY) / HIGH) - 1; j * HIGH + offY - 2.8 < reachY; j++) {
      const y = j * HIGH + offY;
      const shift = offX + wrap(j, 2) * (WIDE / 2);
      for (let i = Math.floor((-reachX - shift) / WIDE) - 1; i * WIDE + shift - 1 < reachX; i++) {
        const x = shift + i * WIDE;
        const shows = (cy: number, tall: number) => Math.abs(x * cos - cy * sin) < halfX + 1.1 && Math.abs(x * sin + cy * cos) < halfY + tall;
        const own = rolls(tileAt(i, j), 7);
        const serial = i * 2 + j * 3;
        const coat = coats[wrap(serial + Math.floor(firstCoat * coats.length), coats.length)];
        const cloth = distinct(coat, [ribbons[wrap(i * 3 + j * 4 + Math.floor(own[4] * 2), ribbons.length)], ...ribbons, ink], 90);
        if (shows(y - 1.3, 1.5)) pen.at(x, y, 1, (p) => rabbit(p, hues, {
          coat,
          mark: lerpColor(coat, contrastRatio(coat, white) < 1.7 ? (single ? ink : lerpColor(blue, brown, 0.4)) : white, 0.42),
          extra: lerpColor(coat, line, 0.34),
          belly: lerpColor(coat, white, 0.72),
          weave: own[0] < coatDesigns ? wrap(serial + Math.floor(firstWeave * 7), 7) : -1,
          mood: pick(['proud', 'happy', 'aside', 'shocked', 'sleepy', 'wink'] as const, wrap(serial * 5 + Math.floor(firstMood * 6), 6) / 6 + 0.01),
          dress: pick(['none', 'cuffs', 'bow', 'vest', 'bow'] as const, own[1]),
          cloth,
          clothMark: distinct(cloth, [white, line], 90),
          patch: own[2] < 0.24,
        }));
        const felt = felts[wrap(serial + j + Math.floor(firstHat * felts.length), felts.length)];
        const band = distinct(felt, [ribbons[wrap(serial + 1 + Math.floor(firstHat * 6), ribbons.length)], ...ribbons, white], 90);
        if (shows(y + 0.6, 0.8)) pen.at(x, y, 1, (p) => hat(p, hues, {
          felt,
          band,
          mark: distinct(band, [white, line], 90),
          design: wrap(serial + Math.floor(firstBand * 7), hatBands) + (hatBands < 7 ? Math.floor(firstBand * (8 - hatBands)) : 0),
          extra: own[3] < 0.13 ? 'ears' : own[3] < 0.24 ? 'hand' : own[3] < 0.5 ? 'star' : own[3] < 0.62 ? 'mended' : 'none',
          ear: distinct(felt, [coats[wrap(serial + 2, coats.length)], white], 90),
        }));
        // One line for both, over everything
        pen.at(x, y, 1, (p) => {
          p.stroke(line, 0.055, traceTile(RABBIT));
          p.stroke(line, 0.055, traceTile(HAT));
        });
      }
    }
    ctx.restore();
  },
};
