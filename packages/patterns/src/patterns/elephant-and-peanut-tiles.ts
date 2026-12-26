import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothDesigns', label: 'Cloth Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'nutDesigns', label: 'Nut Designs', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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
const brightsOf = ({ red, gold, blue, green, plum, orange }: Hues) => [red, gold, blue, green, plum, orange];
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
// Elephants sit at (0, 0) and (1, HIGH), nuts lie beside them at (1, 0) and (0, HIGH). The crown and
// the trunk press into the waist of a nut, and the sole of a foot stands on the ear of the next
// elephant, so every edge is written down once.

type Corner = readonly [x: number, y: number, sharp?: 1];
const HIGH = 0.75;
const EAR_TOP: Corner = [0.42, -0.52, 1];
const EAR_LOW: Corner = [0.64, -0.2, 1];
/** From the middle of the crown to the ear */
const CROWN: readonly Corner[] = [[0, -0.605], [0.1, -0.585], [0.18, -0.515], [0.27, -0.46], [0.36, -0.475]];
const EAR: readonly Corner[] = [[0.535, -0.415], [0.61, -0.3]];
/** Between ear and foot is the end of a nut */
const WAIST: readonly Corner[] = [[0.53, -0.16], [0.44, -0.07], [0.42, 0.03], [0.46, 0.14]];
/** From the foot to the tip of the trunk */
const LAP: readonly Corner[] = [[0.28, 0.485], [0.19, 0.49], [0.12, 0.56], [0.06, 0.605], [0, 0.615]];

const flipped = (corners: readonly Corner[]): Corner[] => corners.map(([x, y, sharp]): Corner => [-x, y, sharp]).reverse();
const moved = (corners: readonly Corner[], dx: number, dy: number): Corner[] => corners.map(([x, y, sharp]) => [x + dx, y + dy, sharp]);
/** The ear of one elephant is the foot of the next, half a step to the side and one row up */
const FOOT = [EAR_TOP, ...EAR, EAR_LOW].map(([x, y, sharp]): Corner => [1 - x, y + HIGH, sharp]);

/** Smooth between the sharp corners */
function outlineOf(corners: readonly Corner[]): Dot[] {
  const first = corners.findIndex(([, , sharp]) => sharp);
  const result: Dot[] = [];
  let run: Dot[] = [];
  for (const [x, y, sharp] of [...corners.slice(first), ...corners.slice(0, first + 1)]) {
    run.push([x, y]);
    if (!sharp || run.length < 2) continue;
    result.push(...sampleLimb(run, [0], 3).slice(0, -1).map(([a, b]): Dot => [a, b]));
    run = [[x, y]];
  }
  return result;
}
const HALF: readonly Corner[] = [...CROWN, EAR_TOP, ...EAR, EAR_LOW, ...WAIST, ...FOOT, ...LAP];
const ELEPHANT = outlineOf([...HALF, ...flipped(HALF.slice(1, -1))]);
/** Right half of a nut: the lap above it, the side of the next elephant, the crown below */
const SHELL: readonly Corner[] = [
  ...moved([...LAP].reverse(), 0, -HIGH),
  ...[EAR_LOW, ...WAIST, FOOT[0]].map(([x, y, sharp]): Corner => [1 - x, y, sharp]),
  ...moved([...CROWN].reverse(), 0, HIGH),
];
const NUT = outlineOf([...SHELL, ...flipped(SHELL.slice(1, -1))]);
const traceTile = (points: readonly Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

// ── Elephants ─────────

interface Jumbo {
  skin: string;
  cloth: string;
  mark: string;
  extra: string;
  design: number;
  mood: 'longing' | 'happy' | 'aside' | 'sleepy' | 'wide' | 'cross';
  hat: boolean;
  mouse: string | undefined;
  tusks: boolean;
}
function elephant(pen: Pen, hues: Hues, e: Jumbo) {
  const { white, line, rose, gold, red } = hues;
  const { skin } = e;
  const shade = lerpColor(skin, line, 0.38);
  const inner = lerpColor(skin, rose, 0.62);
  const fine = pen.pixel > 70;
  pen.form(skin, traceTile(ELEPHANT), 0);
  pen.clip(traceTile(ELEPHANT), () => {
    // A cloth over the tummy
    const cloth: Trace = (c) => {
      c.moveTo(-0.3, -0.12);
      c.lineTo(0.3, -0.12);
      c.bezierCurveTo(0.42, 0.1, 0.36, 0.36, 0.24, 0.4);
      c.quadraticCurveTo(0, 0.5, -0.24, 0.4);
      c.bezierCurveTo(-0.36, 0.36, -0.42, 0.1, -0.3, -0.12);
      c.closePath();
    };
    pen.form(e.cloth, cloth, 0.02, line);
    pen.clip(cloth, () => weave(pen, e.design, [e.mark, e.extra], [-0.44, -0.14, 0.44, 0.5], 0.13));
    pen.stroke(gold, 0.028, (c) => {
      c.moveTo(-0.37, 0.2);
      c.bezierCurveTo(-0.34, 0.36, -0.28, 0.39, -0.24, 0.4);
      c.quadraticCurveTo(0, 0.5, 0.24, 0.4);
      c.bezierCurveTo(0.28, 0.39, 0.34, 0.36, 0.37, 0.2);
    });
    // Soles
    for (const s of [-1, 1]) {
      pen.ball(skin, s * 0.44, 0.36, 0.15, 0.2, s * 0.6, 0.02, line);
      pen.disc(inner, s * 0.425, 0.375, 0.075, 0.11, s * 0.6);
      // Arms rest on the tummy
      pen.limb(skin, [[s * 0.35, -0.03], [s * 0.31, 0.12], [s * 0.18, 0.2]], [0.06, 0.06, 0.055], 0.02, line);
      if (fine) for (const k of [0, 1, 2]) pen.disc(white, s * (0.145 + k * 0.026), 0.235 - k * 0.002, 0.012, 0.016);
    }
    // Ears
    for (const s of [-1, 1]) {
      const ear: readonly Dot[] = [[s * 0.2, -0.42], [s * 0.36, -0.44], [s * 0.45, -0.46], [s * 0.54, -0.35], [s * 0.6, -0.22], [s * 0.48, -0.14], [s * 0.34, -0.06], [s * 0.22, -0.12]];
      pen.blob(inner, ear, 0);
      if (fine) for (const [a, b] of [[[0.34, -0.37], [0.45, -0.38]], [[0.36, -0.29], [0.51, -0.28]], [[0.34, -0.2], [0.46, -0.17]]] as const) pen.line(lerpColor(inner, line, 0.2), 0.012, [s * a[0], a[1]], [s * b[0], b[1]]);
    }
    if (e.mouse) {
      // The only fold, and it is comfortable
      pen.at(0.235, 0.36, 1, (m) => {
        m.curve(rose, 0.014, [[0.07, 0.03], [0.13, 0.05], [0.12, -0.03]]);
        m.ball(e.mouse ?? white, 0.01, 0.0, 0.095, 0.06, 0, 0.016, line);
        for (const [x, y] of [[-0.03, -0.055], [-0.085, -0.045]]) {
          m.ball(e.mouse ?? white, x, y, 0.032, 0.032, 0, 0.014, line);
          m.disc(rose, x, y, 0.017);
        }
        m.ball(e.mouse ?? white, -0.07, 0.01, 0.055, 0.042, 0, 0.014, line);
        m.arc(line, 0.01, -0.055, 0.0, 0.014, 0.1, 3);
        m.disc(red, -0.122, 0.018, 0.011);
      });
    }
  });
  // Head
  const head: readonly Dot[] = [[0, -0.605], [0.12, -0.575], [0.215, -0.46], [0.245, -0.3], [0.2, -0.14], [0.1, -0.07], [-0.1, -0.07], [-0.2, -0.14], [-0.245, -0.3], [-0.215, -0.46], [-0.12, -0.575]];
  pen.clip(traceTile(ELEPHANT), () => {
    pen.blob(skin, head, 0.02, line);
    if (e.hat) {
      const cap: readonly Dot[] = [[-0.19, -0.49], [-0.1, -0.66], [0.1, -0.66], [0.19, -0.49], [0.1, -0.44], [0, -0.4], [-0.1, -0.44]];
      pen.blob(e.cloth, cap, 0.018, line);
      pen.disc(e.mark, 0, -0.5, 0.035);
      pen.disc(gold, 0, -0.405, 0.024);
    } else if (fine) for (const dx of [-0.03, 0.01, 0.05]) pen.line(shade, 0.014, [dx, -0.6], [dx * 1.6, -0.55]);
    if (e.tusks) for (const s of [-1, 1]) pen.limb(white, [[s * 0.12, -0.12], [s * 0.17, -0.02], [s * 0.155, 0.05]], [0.026, 0.022, 0.008], 0.014, line);
    // The trunk goes down as far as it can
    pen.limb(skin, [[0, -0.2], [-0.015, 0.05], [0.015, 0.3], [0, 0.62]], [0.09, 0.08, 0.072, 0.082], 0.02, line);
    pen.disc(skin, 0, -0.2, 0.115, 0.09);
    if (fine) for (let i = 0; i < 7; i++) pen.arc(shade, 0.013, 0, -0.09 + i * 0.085, 0.075, 0.9, Math.PI - 0.9);
    for (const s of [-1, 1]) pen.disc(line, s * 0.027, 0.575, 0.012, 0.018);
  });
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.12, -0.3];
    if (fine) pen.disc(inner, s * 0.17, -0.21, 0.038, 0.026);
    if (e.mood === 'happy') pen.arc(line, 0.022, x, y + 0.02, 0.045, Math.PI * 1.08, Math.PI * 1.92);
    else if (e.mood === 'sleepy') pen.arc(line, 0.022, x, y - 0.01, 0.045, Math.PI * 0.08, Math.PI * 0.92);
    else {
      const r = e.mood === 'wide' ? 0.066 : 0.056;
      pen.ball(white, x, y, r, r * 1.08, 0, 0.014, line);
      const [dx, dy] = e.mood === 'aside' ? [0.022, 0.004] : e.mood === 'longing' ? [-s * 0.014, 0.024] : [0, 0];
      pen.disc(line, x + dx, y + dy, e.mood === 'wide' ? 0.022 : 0.032);
      pen.disc(white, x + dx - 0.01, y + dy - 0.012, 0.01);
      if (e.mood !== 'aside') pen.line(line, 0.016, [x - s * 0.04, y - (e.mood === 'cross' ? 0.07 : 0.105)], [x + s * 0.045, y - (e.mood === 'cross' ? 0.11 : 0.085)]);
    }
  }
}

// ── Nuts ─────────

interface Peanut {
  shell: string;
  mark: string;
  design: 'net' | 'dots' | 'lines' | 'open';
  face: 'none' | 'afraid' | 'asleep' | 'brave' | 'smug';
  mirror: boolean;
}
function peanut(pen: Pen, hues: Hues, n: Peanut) {
  const { white, line, rose, red, brown } = hues;
  const { shell, mark } = n;
  pen.form(shell, traceTile(NUT), 0);
  pen.clip(traceTile(NUT), () => {
    pen.limb(lerpColor(shell, white, 0.4), [[-0.5, -0.05], [-0.42, -0.17], [-0.28, -0.215]], [0.014, 0.024, 0.014], 0);
    if (n.design === 'open') {
      // Somebody has looked inside
      for (const s of [-1, 1]) {
        pen.ball(lerpColor(shell, line, 0.4), s * 0.29, 0.02, 0.2, 0.19, 0, 0.016, mark);
        pen.ball(lerpColor(brown, red, 0.4), s * 0.29, 0.03, 0.135, 0.14, 0, 0.016, line);
        pen.curve(lerpColor(brown, white, 0.4), 0.018, [[s * 0.29 - 0.07, 0.0], [s * 0.29 - 0.03, -0.06], [s * 0.29 + 0.03, -0.065]]);
      }
    } else if (n.design === 'dots') {
      for (let j = -3; j <= 3; j++) for (let i = -5; i <= 5; i++) {
        const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * 0.13, j * 0.095 + 0.02];
        if (n.face === 'none' || Math.abs(x) > 0.5) pen.disc(mark, x, y, 0.024, 0.032);
        else if (Math.abs(y) > 0.2) pen.disc(mark, x, y, 0.02);
      }
    } else {
      // The net follows the waist
      const slim = (x: number) => 0.62 + 0.38 * Math.min(1, Math.abs(x) / 0.27) ** 1.6;
      pen.stroke(mark, 0.017, (c) => {
        for (const y of [-0.24, -0.12, 0, 0.12, 0.24]) for (let i = -12; i <= 12; i++) {
          const x = i * 0.05;
          const py = 0.02 + y * slim(x) * 1.05;
          if (i > -12) c.lineTo(x, py);
          else c.moveTo(x, py);
        }
        if (n.design === 'net') for (let i = -5; i <= 5; i++) for (const [k, y] of [-0.36, -0.24, -0.12, 0, 0.12, 0.24].entries()) {
          const x = (i + (k % 2) * 0.5) * 0.105;
          c.moveTo(x, 0.02 + y * slim(x) * 1.05);
          c.lineTo(x, 0.02 + (y + 0.12) * slim(x) * 1.05);
        }
      });
    }
  });
  if (n.face === 'none' || n.design === 'open') return;
  // The face sits in one half of the shell
  pen.at(-0.29, 0.03, 1, (f) => {
    f.ball(shell, 0, 0, 0.175, 0.165, 0, 0);
    const wide = n.face === 'afraid';
    for (const s of [-1, 1]) {
      if (n.face === 'asleep') f.arc(line, 0.018, s * 0.07, -0.05, 0.035, 0.2, Math.PI - 0.2);
      else {
        f.ball(white, s * 0.068, -0.05, wide ? 0.056 : 0.044, wide ? 0.062 : 0.044, 0, 0.014, line);
        f.disc(line, s * 0.068 + (n.face === 'smug' ? 0.015 : 0), -0.05 - (wide ? 0.016 : 0), wide ? 0.018 : 0.024);
      }
      if (n.face === 'brave') f.line(line, 0.018, [s * 0.025, -0.095], [s * 0.115, -0.125]);
      f.disc(lerpColor(shell, rose, 0.7), s * 0.13, 0.03, 0.026, 0.018);
    }
    if (wide) f.ball(line, 0, 0.075, 0.035, 0.045, 0, 0);
    else if (n.face === 'asleep') f.disc(line, 0, 0.055, 0.016);
    else f.arc(line, 0.018, 0, 0.03, 0.05, 0.25, Math.PI - 0.25);
    if (wide) f.limb(hues.sky, [[0.155, -0.12], [0.165, -0.075]], [0.006, 0.018], 0.01, line);
  }, 0, n.mirror);
}

// scheme-mode: semantic — bg tints one skin, foregrounds for skins, shells and cloths
export const elephantAndPeanutTiles: PatternGenerator = {
  name: 'elephant-and-peanut-tiles',
  displayName: 'Elephant and Peanut Tiles',
  description:
    'Elephants and peanuts are packed so well that nobody can bend down to eat. Every trunk almost touches a nut, some nuts look frightened, and a mouse lies in the only fold and is comfortable.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clothDesigns = Math.round(getParam(options, paramDefs, 'clothDesigns'));
    const nutDesigns = getParam(options, paramDefs, 'nutDesigns');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const hues = huesOf(look);
    const { white, line, brown, sand, grey, rose, gold, blue, red, plum, orange } = hues;
    const brights = brightsOf(hues);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27 * getParam(options, paramDefs, 'tileSize'), 60);
    const [slideX, slideY, leanRoll, firstSkin, firstCloth, firstWeave, firstMood, firstNut] = rolls(forkRand(rand), 8);
    const tileAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const skins = single ? [0.62, 0.8, 0.5, 0.7].map(by) : [lerpColor(grey, white, 0.3), lerpColor(blue, white, 0.52), lerpColor(rose, white, 0.3), lerpColor(grey, blue, 0.35), lerpColor(plum, white, 0.6)];
    const shells = single ? [0.96, 0.88].map(by) : [lerpColor(gold, sand, 0.45), sand, lerpColor(orange, sand, 0.55), lerpColor(gold, brown, 0.18)];
    const cloths = single ? [0.1, 0.9, 0.3].map(by) : brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const lean = (leanRoll - 0.5) * 0.16;
    ctx.rotate(lean);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const [reachX, reachY] = [halfX * cos + halfY * Math.abs(sin) + 0.7, halfY * cos + halfX * Math.abs(sin) + 0.7];
    const [offX, offY] = [slideX - 0.5, (slideY - 0.5) * HIGH];
    for (let j = Math.floor((-reachY - offY) / HIGH); j * HIGH + offY < reachY; j++) for (let i = Math.floor((-reachX - offX)); i + offX < reachX; i++) {
      const [x, y] = [i + offX, j * HIGH + offY];
      if (Math.abs(x * cos - y * sin) > halfX + 0.75 || Math.abs(x * sin + y * cos) > halfY + 0.72) continue;
      const own = rolls(tileAt(i, j), 6);
      if (wrap(i + j, 2) === 0) {
        const serial = Math.floor((i - j) / 2) + j * 2;
        const skin = skins[wrap(serial + Math.floor(firstSkin * skins.length), skins.length)];
        const cloth = distinct(skin, [cloths[wrap(serial * 2 + j + Math.floor(firstCloth * cloths.length), cloths.length)], ...cloths, ink], 90);
        const mark = distinct(cloth, [white, gold, line], 90);
        pen.at(x, y, 1, (p) => elephant(p, hues, {
          skin,
          cloth,
          mark,
          extra: distinct(cloth, [cloths[wrap(serial + 2, cloths.length)], line, white], 80),
          design: wrap(serial + Math.floor(firstWeave * 7), clothDesigns) + (clothDesigns < 7 ? Math.floor(firstWeave * (8 - clothDesigns)) : 0),
          mood: pick(['longing', 'happy', 'aside', 'sleepy', 'longing', 'wide', 'cross'] as const, wrap(serial * 3 + Math.floor(firstMood * 7), 7) / 7 + 0.01),
          hat: own[0] < 0.5,
          mouse: own[1] < 0.16 ? distinct(cloth, [white, sand, line], 80) : undefined,
          tusks: own[2] < 0.4,
        }));
      } else {
        const shell = shells[wrap(Math.floor((i - j) / 2) + j + Math.floor(firstNut * shells.length), shells.length)];
        const design = own[3] < nutDesigns ? pick(['net', 'dots', 'lines', 'net', 'open'] as const, own[3] / Math.max(0.05, nutDesigns)) : 'net';
        pen.at(x, y, 1, (p) => peanut(p, hues, {
          shell,
          mark: lerpColor(shell, single ? ink : lerpColor(brown, red, 0.15), 0.5),
          design,
          face: own[4] < 0.55 ? pick(['afraid', 'smug', 'afraid', 'asleep', 'brave'] as const, own[4] / 0.55) : 'none',
          mirror: own[5] < 0.5,
        }));
      }
      // One line for both, over everything
      pen.at(x, y, 1, (p) => p.stroke(line, 0.032, traceTile(wrap(i + j, 2) ? NUT : ELEPHANT)));
    }
    ctx.restore();
  },
};
