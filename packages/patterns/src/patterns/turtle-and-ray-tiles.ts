import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'tileSize', label: 'Tile Size', type: 'slider', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { key: 'patternPlay', label: 'Pattern Play', type: 'slider', min: 0.15, max: 1, step: 0.05, defaultValue: 0.9 },
  { key: 'sea', label: 'Sea', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  // At most seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.66 : granularity), Math.min(full * 0.7, smallest));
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
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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

/** Points along a smooth line, with a half width at each of them */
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
  form(color: string, trace: Trace, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = pixel * rim < 1.6 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => (r ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h)), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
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

// ── The tiling ─────────
// Turtles swim on the lines x = 0, 2, 4 … and rays between them. Two free lines make both animals:
// the back edge of a wing runs round the head and the front flipper of a turtle, then down the tail
// with its two flukes, which end where a front flipper and a hind flipper of the turtle leave room.
// The front edge of the next wing is the hind end of the turtle. Mirror images give the other halves.

/** x, y, and whether the line has a corner here */
type Knot = readonly [number, number, 1?];
/** From one animal to the next one behind it. The rows are two units apart from left to right. */
const PERIOD = 1.66;
const WING_BACK: readonly Knot[] = [[0, 0], [0.075, 0.02], [0.135, 0.085], [0.155, 0.18], [0.135, 0.27], [0.15, 0.345], [0.215, 0.385, 1], [0.3, 0.31], [0.45, 0.245], [0.62, 0.25], [0.78, 0.33], [0.9, 0.47], [0.958, 0.64], [0.965, 0.8], [0.93, 0.915], [0.865, 0.93, 1], [0.83, 0.84], [0.76, 0.755], [0.65, 0.715], [0.585, 0.74, 1], [0.6, 0.84], [0.64, 0.93], [0.72, 1], [0.83, 1.055], [0.92, 1.13], [0.975, 1.225], [1, 1.3]];
const WING_FRONT: readonly Knot[] = [[1, 1.3], [1, 1.385, 1], [0.95, 1.35], [0.88, 1.37], [0.84, 1.42, 1], [0.74, 1.37], [0.6, 1.355], [0.47, 1.385], [0.34, 1.46], [0.21, 1.53], [0.1, 1.57], [0.045, 1.605], [0, 1.66]];

/** Points close together on a smooth line that keeps its corners */
function trackOf(knots: readonly Knot[], steps: number): Dot[] {
  const track: Dot[] = [];
  let start = 0;
  for (let end = 1; end < knots.length; end++) {
    if (!knots[end][2] && end < knots.length - 1) continue;
    const part = knots.slice(start, end + 1).map(([x, y]): Dot => [x, y]);
    track.push(...sampleLimb(part, [0], steps).slice(0, -1).map(([x, y]): Dot => [x, y]));
    start = end;
  }
  const [x, y] = knots[knots.length - 1];
  return [...track, [x, y]];
}

/** Both outlines from the same two lines. The turtle's nose and the middle of the ray's wings are at y = 0. */
function outlines(steps: number): { turtle: Dot[]; ray: Dot[] } {
  const back = trackOf(WING_BACK, steps);
  const front = trackOf(WING_FRONT, steps);
  const both = (half: readonly Dot[]) => [...half, ...half.map(([x, y]): Dot => [-x, y]).reverse()];
  const turtle = both([...back, ...front.slice(1)]);
  const ray = both([...front.map(([x, y]): Dot => [1 - x, y - PERIOD]), ...back.slice(1).map(([x, y]): Dot => [1 - x, y])]);
  return { turtle, ray };
}

/** Bends the whole plane like a slow swell. Shared edges stay shared, because both animals pass through it. */
type Swell = (x: number, y: number) => Dot;

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

interface Coat {
  skin: string;
  ground: string;
  mark: string;
  extra: string;
  soft: string;
}

const SHELL: readonly Dot[] = [[0, 0.37], [0.24, 0.41], [0.45, 0.55], [0.545, 0.78], [0.5, 1.04], [0.35, 1.29], [0.14, 1.47], [0, 1.52], [-0.14, 1.47], [-0.35, 1.29], [-0.5, 1.04], [-0.545, 0.78], [-0.45, 0.55], [-0.24, 0.41]];
const DOME: readonly Dot[] = SHELL.map(([x, y]) => [x * 0.8, 0.9 + (y - 0.9) * 0.82]);

function drawFlower(pen: Pen, color: string, heart: string, x: number, y: number, r: number, petals = 6, turn = 0) {
  for (let k = 0; k < petals; k++) {
    const a = turn + (k / petals) * TAU;
    pen.disc(color, ...polar(r * 0.62, a, x, y), r * 0.42, r * 0.26, a);
  }
  pen.disc(heart, x, y, r * 0.26);
}

const star = (x: number, y: number, r: number, points = 5, waist = 0.46, turn = -Math.PI / 2): Dot[] =>
  Array.from({ length: points * 2 }, (_, k) => polar(k % 2 ? r * waist : r, turn + (k / points) * Math.PI, x, y));

/** Nine kinds of shell, inside the dome */
const SHELLS: readonly ((pen: Pen, coat: Coat, own: number) => void)[] = [
  (pen, { ground, mark, extra }) => {
    // Horn plates: five down the back and their neighbours
    for (let j = 0; j < 5; j++) for (const i of [-1, 0, 1]) {
      const [x, y] = [i * 0.34, 0.5 + j * 0.24 + (i ? 0.12 : 0)];
      const plate = (r: number) => Array.from({ length: 6 }, (_, k) => polar(r, (k / 6) * TAU, x, y * 1));
      pen.poly(i ? extra : mark, plate(0.19), 0);
      pen.poly(ground, plate(0.13), 0);
      pen.poly(i ? mark : extra, plate(0.065), 0);
    }
  },
  (pen, { ground, mark, extra, soft }) => {
    // A garden with beds, a path and a pond
    const { look } = pen;
    const green = near(look, 120, 0.46);
    for (const [x, y, r] of [[-0.25, 0.62, 0.14], [0.02, 0.56, 0.15], [0.28, 0.66, 0.14], [-0.34, 0.86, 0.12], [0.36, 0.92, 0.12], [-0.2, 1.24, 0.13], [0.16, 1.28, 0.13]]) for (let k = 0; k < 6; k++) pen.disc(k % 2 ? green : light(look, green, 0.25), ...polar(r * 0.55, k, x, y), r * 0.6);
    pen.curve(soft, 0.1, [[-0.05, 1.46], [0.1, 1.2], [-0.08, 0.98], [0.08, 0.78], [0, 0.4]]);
    pen.ball(near(look, 200, 0.66), 0.2, 1.06, 0.13, 0.09, 0.2, 0.014);
    pen.poly(ground, [[-0.34, 1.08], [-0.34, 0.96], [-0.23, 0.87], [-0.12, 0.96], [-0.12, 1.08]], 0.014);
    pen.poly(mark, [[-0.38, 0.98], [-0.23, 0.84], [-0.08, 0.98]], 0.014);
    for (const [k, [x, y]] of [[-0.24, 0.62], [0.02, 0.55], [0.27, 0.68], [-0.2, 1.24], [0.16, 1.28]].entries()) drawFlower(pen, k % 2 ? extra : mark, soft, x, y, 0.085, 5, k);
  },
  (pen, { mark, extra }, own) => {
    // A long curl
    for (const [tone, width] of [[mark, 0.1], [extra, 0.035]] as const) pen.stroke(tone, width, (c) => {
      for (let t = 0; t <= 80; t++) c.lineTo(...polar(0.02 + t * 0.0076, t * 0.215 + own * TAU, 0, 0.88));
    });
  },
  (pen, { ground, mark, extra, soft }, own) => {
    // A quilt
    const s = 0.23;
    for (let j = 0; j < 5; j++) for (let i = -2; i < 2; i++) {
      const [x, y] = [i * s, 0.4 + j * s];
      const n = wrapIndex(i * 3 + j * 5 + Math.floor(own * 9), 4);
      pen.flat([mark, extra, ground, soft][n], x, y, s, s);
      const tone = [soft, ground, mark, extra][n];
      if (n === 0) pen.disc(tone, x + s / 2, y + s / 2, s * 0.3);
      else if (n === 1) for (const q of [0.25, 0.5, 0.75]) pen.line(tone, 0.024, [x + s * q, y + 0.02], [x + s * q, y + s - 0.02]);
      else if (n === 2) pen.facet(tone, [x + s / 2, y + s * 0.12], [x + s * 0.88, y + s / 2], [x + s / 2, y + s * 0.88], [x + s * 0.12, y + s / 2]);
      else drawFlower(pen, tone, mark, x + s / 2, y + s / 2, s * 0.42, 5);
    }
    for (let i = -2; i < 3; i++) pen.line(ground, 0.014, [i * s, 0.4], [i * s, 1.55]);
    for (let j = 0; j < 6; j++) pen.line(ground, 0.014, [-0.46, 0.4 + j * s], [0.46, 0.4 + j * s]);
  },
  (pen, { mark, extra, soft }) => {
    // Rays from the middle
    for (let k = 0; k < 12; k++) pen.facet(k % 2 ? mark : extra, [0, 0.9], polar(0.9, ((k + 0.06) / 12) * TAU, 0, 0.9), polar(0.9, ((k + 0.7) / 12) * TAU, 0, 0.9));
    pen.disc(soft, 0, 0.9, 0.17);
    pen.disc(mark, 0, 0.9, 0.1);
  },
  (pen, { ground, mark, extra, soft }) => {
    // Roof tiles
    for (let j = 0; j < 8; j++) for (let i = -2; i <= 2; i++) {
      const [x, y] = [(i + (j % 2) / 2) * 0.22, 1.5 - j * 0.15];
      pen.disc((i + j * 2) % 3 ? mark : extra, x, y, 0.112, 0.14);
      pen.disc(ground, x, y + 0.03, 0.074, 0.095);
      pen.disc((i + j) % 2 ? soft : extra, x, y + 0.04, 0.03, 0.042);
    }
  },
  (pen, { mark, extra, soft }) => {
    // Rings of a pond, off the middle
    for (const [k, r] of [0.62, 0.52, 0.42, 0.32, 0.22, 0.12].entries()) pen.disc([mark, soft, extra][k % 3], -0.04, 0.98 - k * 0.02, r * 0.86, r);
  },
  (pen, { mark, extra, soft }) => {
    // One large blossom
    for (const [r, n, tone] of [[0.6, 10, mark], [0.42, 8, extra], [0.24, 6, soft]] as const) for (let k = 0; k < n; k++) {
      const a = ((k + (n % 4 ? 0.5 : 0)) / n) * TAU;
      pen.disc(tone, ...polar(r * 0.62, a, 0, 0.9), r * 0.36, r * 0.17, a);
    }
    pen.disc(mark, 0, 0.9, 0.08);
  },
  (pen, { mark, extra, soft }) => {
    // Waves
    for (let j = 0; j < 9; j++) pen.curve([mark, extra, mark, soft][j % 4], 0.06, Array.from({ length: 9 }, (_, i): Dot => [-0.48 + i * 0.12, 0.42 + j * 0.13 + (i % 2) * 0.06]));
  },
];

/** Eight kinds of back for a ray */
const BACKS: readonly ((pen: Pen, coat: Coat, own: number) => void)[] = [
  (pen, { ground, mark, extra }) => {
    // Rings
    for (const [x, y, r] of [[0, 0.03, 0.1], [0.28, 0.02, 0.11], [0.52, 0.06, 0.09], [0.14, 0.2, 0.06], [0.4, 0.17, 0.055], [0.15, -0.12, 0.055], [0.42, -0.13, 0.05], [0.7, 0.06, 0.055]]) for (const s of x ? [-1, 1] : [1]) {
      pen.disc(mark, x * s, y, r);
      pen.disc(ground, x * s, y, r * 0.62);
      pen.disc(extra, x * s, y, r * 0.32);
    }
  },
  (pen, { mark, extra, soft }, own) => {
    // A night with stars
    for (const [k, [x, y, r]] of [[0, 0.02, 0.13], [0.3, 0.05, 0.1], [-0.32, -0.02, 0.1], [0.56, 0.02, 0.075], [-0.57, 0.08, 0.085], [0.17, 0.22, 0.065], [-0.17, 0.2, 0.06], [0.14, -0.15, 0.05], [-0.15, -0.13, 0.045]].entries()) pen.poly(k % 3 ? mark : extra, star(x, y, r, 5, 0.46, own * 4 + k), 0);
    for (const [x, y] of [[0.42, 0.18], [-0.42, 0.17], [0.42, -0.11], [-0.45, -0.1], [0.72, 0.05], [-0.72, 0.06], [0.02, 0.34], [0.27, -0.09]]) pen.disc(soft, x, y, 0.018);
  },
  (pen, { mark, extra }) => {
    // Stripes that follow the wings
    for (const s of [-1, 1]) for (let k = 0; k < 5; k++) pen.curve(k % 2 ? extra : mark, 0.056, [[s * (0.1 + k * 0.16), -0.36], [s * (0.17 + k * 0.17), -0.02], [s * (0.05 + k * 0.17), 0.46]]);
    pen.curve(mark, 0.05, [[0, -0.12], [0, 0.4]]);
  },
  (pen, { mark, extra }) => {
    // Corners, one below the other
    for (let j = 0; j < 6; j++) pen.line(j % 2 ? extra : mark, 0.056, [-0.9, 0.1 + j * 0.12 - 0.4], [0, j * 0.12 - 0.17], [0.9, 0.1 + j * 0.12 - 0.4]);
  },
  (pen, { ground, mark, extra, soft }) => {
    // Two large eyes on the wings, as some butterflies have them
    for (const s of [-1, 1]) for (const [k, r] of [0.18, 0.135, 0.09, 0.045].entries()) pen.disc([mark, ground, extra, soft][k], s * 0.42, 0.03, r * 1.15, r);
    for (const [y, r] of [[-0.08, 0.035], [0.03, 0.05], [0.16, 0.06], [0.29, 0.045]]) pen.facet(mark, [0, y - r], [r, y], [0, y + r], [-r, y]);
    for (const s of [-1, 1]) for (const [x, y] of [[0.17, 0.03], [0.17, 0.18], [0.66, 0.08], [0.72, 0.03]]) pen.disc(extra, s * x, y, 0.026);
  },
  (pen, { mark, extra }) => {
    // A fern
    pen.line(mark, 0.03, [0, -0.2], [0, 0.45]);
    for (const s of [-1, 1]) for (let k = 0; k < 6; k++) pen.at(0, -0.14 + k * 0.1, 1, (leaf) => leaf.disc(k % 2 ? extra : mark, 0.36 - k * 0.025, 0, 0.32 - k * 0.03, 0.034), s < 0 ? Math.PI - 0.16 : 0.16);
  },
  (pen, { ground, mark, extra }) => {
    // A net of diamonds
    for (let j = -2; j <= 3; j++) for (let i = -5; i <= 5; i++) {
      const [x, y] = [(i + (j & 1) / 2) * 0.18, j * 0.105 + 0.03];
      pen.facet((i + j) & 1 ? mark : extra, [x, y - 0.088], [x + 0.076, y], [x, y + 0.088], [x - 0.076, y]);
      pen.facet(ground, [x, y - 0.036], [x + 0.031, y], [x, y + 0.036], [x - 0.031, y]);
    }
  },
  (pen, { mark, extra, soft }) => {
    // Bands along the front edge
    for (const [k, y] of [0.02, 0.14, 0.26, 0.38].entries()) pen.stroke([mark, extra, soft, mark][k], 0.066, (c) => {
      c.moveTo(-0.95, y);
      c.bezierCurveTo(-0.6, y - 0.32, -0.3, y - 0.2, 0, y - 0.12);
      c.bezierCurveTo(0.3, y - 0.2, 0.6, y - 0.32, 0.95, y);
    });
  },
];

function drawTurtle(pen: Pen, coat: Coat, kind: number, { rider, looksBack, asleep, own }: { rider: number; looksBack: boolean; asleep: boolean; own: number }) {
  const { look } = pen;
  const { skin, ground, mark, extra, soft } = coat;
  const small = pen.pixel < 46;
  const dark = deep(look, skin, 0.34);
  // Scales on head and flippers
  if (!small) for (const s of [-1, 1]) {
    for (const [x, y, r] of [[0.42, 0.33, 0.04], [0.53, 0.35, 0.046], [0.65, 0.39, 0.046], [0.75, 0.47, 0.043], [0.82, 0.57, 0.038], [0.87, 0.68, 0.033], [0.89, 0.79, 0.026], [0.6, 0.48, 0.034], [0.7, 0.57, 0.034], [0.78, 0.67, 0.028], [0.68, 1.13, 0.034], [0.78, 1.18, 0.034], [0.88, 1.25, 0.028], [0.63, 1.24, 0.034], [0.74, 1.29, 0.03], [0.53, 1.3, 0.026]]) pen.disc(dark, s * x, y, r, r * 0.8, s * 0.7);
    pen.curve(dark, 0.018, [[s * 0.28, 1.4], [s * 0.42, 1.3], [s * 0.5, 1.16]]);
  }
  pen.blob(deep(look, ground, 0.35), SHELL, 0.03);
  // A border of plates
  if (!small) for (let k = 0; k < 20; k++) {
    const [a, b] = [((k + 0.12) / 20) * TAU, ((k + 0.88) / 20) * TAU];
    const edge = (angle: number, r: number): Dot => {
      const at = ((angle / TAU) * 14 + 14) % 14;
      const [p, q] = [SHELL[Math.floor(at)], SHELL[(Math.floor(at) + 1) % 14]];
      const [x, y] = between(p, q, at % 1);
      return [x * r, 0.9 + (y - 0.9) * r];
    };
    pen.facet(k % 2 ? extra : soft, edge(a, 0.95), edge((a + b) / 2, 0.97), edge(b, 0.95), edge(b, 0.85), edge(a, 0.85));
  }
  const dome: Trace = (c) => traceSmooth(c, DOME);
  pen.form(ground, dome, 0.026);
  pen.clip(dome, () => {
    if (kind >= 0) SHELLS[kind](pen, coat, own);
    else for (let j = 0; j < 4; j++) pen.curve(deep(look, ground, 0.24), 0.022, [[-0.34 + j * 0.03, 0.62 + j * 0.23], [0, 0.55 + j * 0.23], [0.34 - j * 0.03, 0.62 + j * 0.23]]);
  });
  // Head, seen from above
  const eye = distinct(skin, [look.ink, look.pale], 110);
  if (small) {
    for (const s of [-1, 1]) pen.disc(eye, s * 0.075, looksBack ? 0.24 : 0.13, 0.032);
  } else {
    const [y, way] = looksBack ? [0.2, -1] : [0.15, 1];
    if (!looksBack) for (const [x, dy] of [[0, 0.24], [-0.055, 0.29], [0.055, 0.29], [0, 0.34]]) pen.disc(dark, x, dy, 0.026, 0.021);
    for (const s of [-1, 1]) {
      if (asleep && !looksBack) pen.arc(eye, 0.02, s * 0.07, y - 0.02, 0.03, 0.1, Math.PI - 0.1);
      else {
        pen.disc(look.pale, s * 0.072, y, 0.04, 0.044);
        pen.disc(look.ink, s * 0.07, y - way * 0.012, 0.024, 0.028);
      }
      pen.disc(lerpColor(skin, near(look, 8, 0.52), look.single ? 0 : 0.5), s * 0.085, y - way * 0.066, 0.018, 0.013);
    }
    pen.arc(eye, 0.015, 0, y - way * 0.045, 0.034, way > 0 ? Math.PI * 1.1 : 0.1 * Math.PI, way > 0 ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  if (small) return;
  if (rider === 1) {
    // A young one gets a lift
    pen.at(0.02, 0.86, 1, (kid) => {
      const coatOfKid = distinct(ground, [near(look, 48, 0.76), near(look, 10, 0.6), look.pale], 110);
      for (const [x, y, a] of [[-0.13, -0.07, 0.6], [0.13, -0.07, -0.6], [-0.11, 0.11, -0.6], [0.11, 0.11, 0.6]]) kid.ball(skin, x, y, 0.08, 0.04, a, 0.018);
      kid.ball(skin, 0, -0.17, 0.058, 0.066, 0, 0.018);
      kid.ball(coatOfKid, 0, 0.01, 0.135, 0.155, 0, 0.022);
      kid.disc(deep(look, coatOfKid, 0.3), 0, 0.01, 0.07, 0.085);
      for (const s of [-1, 1]) kid.disc(look.ink, s * 0.026, -0.185, 0.012);
    }, looksBack ? 0 : 0.2);
  } else if (rider === 2) {
    // A starfish has gone to sleep
    const body = distinct(ground, [near(look, 14, 0.56), near(look, 45, 0.76), look.pale], 120);
    pen.blob(body, star(0, 0.86, 0.21, 5, 0.5, 0.3), 0.024);
    for (let k = 0; k < 5; k++) pen.disc(light(look, body, 0.5), ...polar(0.1, 0.3 + (k / 5) * TAU, 0, 0.86), 0.016);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.014, s * 0.04, 0.85, 0.02, 0.1, Math.PI - 0.1);
  }
  pen.disc(mark, 0, 1.585, 0.022, 0.03);
}

function drawRay(pen: Pen, outline: Trace, coat: Coat, kind: number, { smile, own }: { smile: number; own: number }) {
  const { look } = pen;
  const { ground, mark, extra, soft } = coat;
  const small = pen.pixel < 46;
  if (kind >= 0) BACKS[kind](pen, coat, own);
  else {
    pen.curve(light(look, ground, 0.24), 0.03, [[0, -0.1], [0, 0.42]]);
    for (const s of [-1, 1]) pen.curve(light(look, ground, 0.24), 0.026, [[s * 0.2, -0.16], [s * 0.4, 0.02], [s * 0.66, 0.03]]);
  }
  // A light seam inside the edge, rings on the tail
  pen.stroke(ground, small ? 0.12 : 0.17, outline);
  if (!small) pen.stroke(soft, 0.08, outline);
  if (!small) for (let k = 0; k < 4; k++) pen.line(k % 2 ? extra : mark, 0.04, [-0.06, 0.5 + k * 0.075], [0.06, 0.5 + k * 0.075]);
  for (const s of [-1, 1]) if (!small) pen.curve(mark, 0.022, [[s * 0.04, 0.98], [s * 0.16, 0.94], [s * 0.3, 0.84]]);
  // The face
  const [ex, ey] = [0.11, -0.175];
  pen.form(ground, (c) => c.ellipse(0, -0.2, 0.2, 0.12, 0, 0, TAU), 0);
  for (const s of [-1, 1]) {
    if (small) pen.disc(soft, s * ex, ey, 0.045);
    else if (smile < 0.18) pen.arc(look.pale, 0.02, s * ex, ey - 0.02, 0.034, 0.1, Math.PI - 0.1);
    else {
      pen.disc(look.pale, s * ex, ey, 0.046, 0.044);
      pen.disc(look.ink, s * ex, ey - 0.008, 0.026);
    }
    if (!small) for (const k of [0, 1, 2]) pen.line(soft, 0.012, [s * (0.05 + k * 0.012), -0.07 + k * 0.032], [s * (0.1 + k * 0.012), -0.08 + k * 0.032]);
  }
  if (!small) pen.arc(look.pale, 0.016, 0, -0.17, 0.045, Math.PI * 1.15, Math.PI * 1.85);
}

/** A crab on its way along a border, with a bag */
function drawCrab(pen: Pen, color: string, bag: string) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    for (let k = 0; k < 3; k++) pen.line(deep(look, color, 0.5), 0.09, [s * 0.5, -0.35 + k * 0.05], [s * (0.95 - k * 0.1), -0.42 + k * 0.12], [s * (1.05 - k * 0.16), 0.02]);
    pen.line(deep(look, color, 0.4), 0.13, [s * 0.5, -0.6], [s * 0.95, -0.85]);
    pen.at(s * 1.02, -1.02, 1, (claw) => {
      claw.ball(color, 0, 0, 0.27, 0.23, 0, 0.1);
      claw.facet(look.ink, [-0.05, -0.02], [0.1, -0.32], [-0.18, -0.3]);
    }, s * 0.3);
  }
  pen.blob(color, [[-0.72, -0.5], [-0.45, -0.86], [0.45, -0.86], [0.72, -0.5], [0.4, -0.2], [-0.4, -0.2]], 0.12);
  for (const s of [-1, 1]) {
    pen.line(deep(look, color, 0.4), 0.09, [s * 0.2, -0.8], [s * 0.24, -1.08]);
    pen.ball(look.pale, s * 0.25, -1.14, 0.15, 0.15, 0, 0.07);
    pen.disc(look.ink, s * 0.25 + 0.04, -1.14, 0.075);
  }
  pen.arc(look.ink, 0.07, 0, -0.62, 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
  pen.arc(look.ink, 0.07, 1.12, -1.36, 0.13, Math.PI, TAU);
  pen.box(bag, 0.8, -1.36, 0.64, 0.44, 0.07, 0.09);
}

// scheme-mode: semantic — deep rays with light marks, turtles with a light skin, so both read in every palette
export const turtleAndRayTiles: PatternGenerator = {
  name: 'turtle-and-ray-tiles',
  displayName: 'Turtle and Ray Tiles',
  description:
    'Sea turtles and rays fit together without a gap: a front flipper is the edge of a wing, and a tail runs between two shells. Shells with gardens, quilts and curls, rays with stars and rings, a crab that uses the borders as a road, and one turtle that looks back.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const sea = getParam(options, paramDefs, 'sea');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 12);

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265, 44) * tileSize;
    const steps = unit > 70 ? 5 : unit > 40 ? 3 : 2;
    const { turtle, ray } = outlines(steps);

    // One way to swim, with a slow swell
    const heading = (scene[0] < 0.5 ? -1 : 1) * (0.22 + scene[1] * 0.5) + (scene[2] < 0.25 ? Math.PI : 0);
    const lift = 0.05 + sea * 0.3;
    const swell: Swell = (x, y) => [
      x + lift * Math.sin(y * 0.72 + scene[3] * TAU) + lift * 0.6 * Math.sin(x * 0.5 + y * 0.31 + scene[4] * TAU),
      y + lift * Math.sin(x * 0.66 + scene[5] * TAU) + lift * 0.5 * Math.sin(y * 0.45 - x * 0.27 + scene[6] * TAU),
    ];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(heading);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const seen = pictureTest({ width, height }, { unit, angle: heading });
    const reach = Math.hypot(width, height) / 2 / unit + 1.6;
    const [sx, sy] = [(scene[7] - 0.5) * 2, (scene[8] - 0.5) * PERIOD];

    const coatOf = (hue: number, at: number, markHue: number, extraHue: number, skin: string): Coat => {
      const ground = near(look, hue, at);
      const mark = distinct(ground, [near(look, markHue, at + 0.34), near(look, extraHue, 0.8), pale], 120);
      const extra = distinct(mark, [distinct(ground, [near(look, extraHue, at + 0.26), near(look, extraHue + 90, 0.7), pale], 90), pale, ink], 60);
      return { skin, ground, mark, extra, soft: lerpColor(near(look, markHue, 0.8), pale, 0.55) };
    };
    const skins = [130, 48, 200, 165, 14, 85].map((hue, i) => near(look, hue, [0.62, 0.76, 0.66, 0.56, 0.7, 0.68][i]));
    const shells = ([[12, 0.4, 45, 200], [150, 0.3, 48, 10], [280, 0.36, 42, 170], [35, 0.5, 5, 210], [205, 0.36, 40, 12], [350, 0.46, 50, 215]] as const).map(([hue, at, mark, extra]) => coatOf(hue, at, mark, extra, skins[0]));
    const backs = ([[212, 0.2, 48, 195], [285, 0.24, 20, 48], [200, 0.28, 12, 45], [262, 0.16, 180, 345], [330, 0.26, 45, 190], [175, 0.2, 50, 15]] as const).map(([hue, at, mark, extra]) => coatOf(hue, at, mark, extra, pale));
    const plain = (roll: number) => roll > patternPlay;

    /** Draws inside a warped outline, in a plane that is bent as the outline is around `middle` */
    const tile = (points: readonly Dot[], x: number, y: number, ground: string, middle: Dot, draw: (pen: Pen, local: Trace) => void) => {
      const outline = points.map(([px, py]) => swell(x + px, y + py));
      const shape = polyOf(outline);
      pen.form(ground, shape, 0);
      pen.clip(shape, () => {
                const [ox, oy] = swell(x + middle[0], y + middle[1]);
        const [ax, ay] = swell(x + middle[0] + 0.5, y + middle[1]);
        const [bx, by] = swell(x + middle[0], y + middle[1] + 0.5);
        const [a, b, c, d] = [(ax - ox) * 2, (ay - oy) * 2, (bx - ox) * 2, (by - oy) * 2];
        ctx.transform(a, b, c, d, ox - a * middle[0] - c * middle[1], oy - b * middle[0] - d * middle[1]);
        draw(new Pen(ctx, look, unit, 0.018), polyOf(points));
      });
      return shape;
    };

    const edges: Trace[] = [];
    const crabs: [number, number, number, number][] = [];
    for (let i = Math.floor((-reach - sx) / 2); i * 2 + sx < reach; i++) {
      for (let j = Math.floor((-reach - sy) / PERIOD) - 1; j * PERIOD + sy < reach; j++) {
        const [x, y] = [i * 2 + sx, j * PERIOD + sy];
        const own = rolls(place(1, i, j), 14);
        const n = i * 2 + j * 3;
        const [tx, ty] = swell(x, y + 0.83);
        if (seen(tx, ty, 1.25)) {
          const skin = nth(skins, i * 2 + j * 3 + scene[9] * 6 + (own[0] < 0.4 ? 1 : 0));
          const coat = { ...nth(shells, n + scene[10] * 30 + (own[1] < 0.2 ? 1 : 0)), skin };
          const kind = plain(own[2]) ? -1 : wrapIndex(i * 4 + j * 2 + Math.floor(scene[11] * 9) + Math.floor(own[3] * 1.5), 9);
          const serial = wrapIndex(i * 3 + j * 4 + Math.floor(scene[9] * 50), 9);
          edges.push(tile(turtle, x, y, skin, [0, 0.45], (p) => drawTurtle(p, coat, kind, { rider: serial === 2 ? 1 : serial === 6 ? 2 : 0, looksBack: serial === 2, asleep: own[5] < 0.16, own: own[6] })));
        }
        const [rx, ry] = swell(x + 1, y + 0.4);
        if (seen(rx, ry, 1.2)) {
          const coat = nth(backs, n + 1 + scene[8] * 30 + (own[7] < 0.2 ? 1 : 0));
          const kind = plain(own[8]) ? -1 : wrapIndex(i * 3 + j * 5 + Math.floor(scene[10] * 8) + Math.floor(own[9] * 1.5), 8);
          tile(ray, x + 1, y, coat.ground, [0, 0], (p, local) => drawRay(p, local, coat, kind, { smile: own[10], own: own[11] }));
          const road = wrapIndex(i * 2 + j * 3 + Math.floor(scene[7] * 40), 5);
          if (road === 0 || (road === 2 && own[12] < sea)) crabs.push([x + 1 + (own[13] < 0.5 ? -0.46 : 0.46), y - 0.29, own[13] < 0.5 ? -0.16 : 0.16, own[12]]);
        }
      }
    }
    // Every edge has a turtle on one side, so the outlines of the turtles are all there is to draw.
    for (const edge of edges) pen.stroke(ink, Math.max(0.044, 1.4 / unit), edge);
    if (unit > 30) for (const [x, y, turn, roll] of crabs) {
      const [cx, cy] = swell(x, y);
      const size = Math.max(0.17, 7 / unit);
      for (let k = 1; k < 6; k++) {
        const s = turn < 0 ? -1 : 1;
        const [dx, dy] = swell(x - s * (0.18 + k * 0.075) * -1, y + (k * k) * 0.0035 + 0.005);
        pen.disc(pale, dx, dy, 0.013);
      }
      pen.at(cx, cy, size, (p) => drawCrab(p, near(look, 8, 0.56), roll < 0.5 ? near(look, 45, 0.74) : near(look, 200, 0.62)), turn, turn > 0, 0.1);
    }
    ctx.restore();
  },
};
