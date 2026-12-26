import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'skinDesigns', label: 'Skin Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'eggDesigns', label: 'Egg Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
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

// ── The two tiles ─────────
// Dinosaurs stand in rows, and each row is moved by half a place. The backs and heads of one row
// are the floor of the row above: its feet go into the dips before and behind each head. That one
// line, the oval of the egg and the short line between a nose and the next back make every edge.

type Corner = readonly [x: number, y: number, sharp?: 1];
const HIGH = 0.8;
/** Back, neck and head from the left foot of the one above to its right foot */
const BACK: readonly Corner[] = [[-0.36, -0.17, 1], [-0.27, -0.21], [-0.25, -0.33], [-0.15, -0.45], [0.0, -0.49], [0.12, -0.44], [0.17, -0.33], [0.2, -0.24], [0.26, -0.215], [0.315, -0.26], [0.32, -0.38], [0.38, -0.485], [0.48, -0.495], [0.55, -0.42], [0.605, -0.33], [0.6, -0.23], [0.64, -0.17, 1]];
/** From the foot above to the egg, between a chin and a rump */
const CHIN: readonly Corner[] = [[0.64, -0.17, 1], [0.625, -0.11], [0.585, -0.075, 1]];
const EGG = { x: 0.49, y: 0.095, rx: 0.17, ry: 0.205 };

const back = (corners: readonly Corner[]): Corner[] => [...corners].reverse();
const moved = (corners: readonly Corner[], dx: number, dy: number): Corner[] => corners.map(([x, y, sharp]) => [x + dx, y + dy, sharp]);
/** Smooth between the sharp corners */
function outlineOf(corners: readonly Corner[], closed = true): Dot[] {
  const result: Dot[] = [];
  let run: Dot[] = [];
  for (const [x, y, sharp] of closed ? [...corners, corners[0]] : corners) {
    const last = run[run.length - 1];
    if (last && last[0] === x && last[1] === y) continue;
    run.push([x, y]);
    if (!sharp || run.length < 2) continue;
    result.push(...sampleLimb(run, [0], 4).slice(0, -1).map(([a, b]): Dot => [a, b]));
    run = [[x, y]];
  }
  return result;
}
/** The egg is a little pointed at the top */
const eggLine: Trace = (c) => {
  const { x, y, rx, ry } = EGG;
  c.moveTo(x, y - ry);
  c.bezierCurveTo(x + rx * 0.62, y - ry, x + rx, y - ry * 0.25, x + rx, y + ry * 0.22);
  c.bezierCurveTo(x + rx, y + ry * 0.72, x + rx * 0.55, y + ry, x, y + ry);
  c.bezierCurveTo(x - rx * 0.55, y + ry, x - rx, y + ry * 0.72, x - rx, y + ry * 0.22);
  c.bezierCurveTo(x - rx, y - ry * 0.25, x - rx * 0.62, y - ry, x, y - ry);
  c.closePath();
};
/** The floor of a dinosaur is the back of the two below. The eggs lie on top of its two sides. */
const FLOOR = [...moved(BACK, 0.5, HIGH), ...moved(BACK, -0.5, HIGH)];
const floorBetween = (from: number, to: number) => FLOOR.filter(([x]) => x > from && x < to).sort((a, b) => a[0] - b[0]);
const SIDE = moved(CHIN, -1, 0);
const DINO = outlineOf([
  ...BACK,
  ...CHIN.slice(1),
  [EGG.x, 0.3, 1],
  ...back(floorBetween(-1 + EGG.x, EGG.x)).filter(([x, y]) => !(x === 0.14 && y > 0.7)),
  [EGG.x - 1, 0.3, 1],
  ...back(SIDE).slice(0, -1),
]);
const SKYLINE = outlineOf(BACK, false);
const traceTile = (points: readonly Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

// ── Dinosaurs ─────────

interface Skin {
  hide: string;
  belly: string;
  mark: string;
  extra: string;
  design: number;
  mood: 'calm' | 'happy' | 'asleep' | 'worried' | 'proud' | 'aside';
}
function dinosaur(pen: Pen, hues: Hues, s: Skin) {
  const { white, line, rose } = hues;
  const { hide, belly, mark, extra, design } = s;
  const fine = pen.pixel > 60;
  const shade = lerpColor(hide, line, 0.45);
  pen.form(hide, traceTile(DINO), 0);
  pen.clip(traceTile(DINO), () => {
    if (design === 0) {
      // Plates along the back
      for (const [x, y, a] of [[-0.24, -0.3, -0.95], [-0.15, -0.415, -0.55], [-0.02, -0.46, -0.06], [0.105, -0.415, 0.5], [0.16, -0.31, 1.1]]) pen.at(x, y, 1, (p) => p.poly(mark, [[-0.062, 0.1], [-0.05, 0.01], [0, -0.06], [0.05, 0.01], [0.062, 0.1]], 0.014, line), a);
      pen.disc(extra, -0.05, -0.17, 0.045);
      pen.disc(extra, 0.07, -0.12, 0.034);
    } else if (design === 1) for (const [x0, y0, x1, y1] of [[-0.26, -0.4, -0.14, -0.13], [-0.13, -0.52, -0.05, -0.16], [0.02, -0.54, 0.04, -0.18], [0.17, -0.46, 0.12, -0.16]]) pen.limb(mark, [[x0, y0], [x1, y1]], [0.042, 0.008], 0);
    else if (design === 2) for (const [x, y, r] of [[-0.18, -0.3, 0.052], [-0.06, -0.38, 0.045], [0.07, -0.33, 0.055], [-0.06, -0.22, 0.05], [0.1, -0.17, 0.038], [-0.2, -0.13, 0.04], [0.01, -0.1, 0.03]]) {
      pen.disc(mark, x, y, r);
      pen.disc(extra, x, y, r * 0.45);
    } else if (design === 3) {
      // A saddle in zigzag
      pen.poly(mark, [[-0.3, -0.6], [-0.26, -0.18], [-0.19, -0.28], [-0.12, -0.16], [-0.05, -0.28], [0.02, -0.16], [0.09, -0.28], [0.16, -0.18], [0.22, -0.6]], 0);
      pen.line(extra, 0.026, [-0.26, -0.26], [-0.19, -0.36], [-0.12, -0.24], [-0.05, -0.36], [0.02, -0.24], [0.09, -0.36], [0.16, -0.26]);
    } else if (design === 4) for (let j = 0; j < 4; j++) for (let i = 0; i < 6; i++) pen.arc(mark, 0.02, -0.27 + i * 0.095 + (j % 2) * 0.047, -0.44 + j * 0.085, 0.045, 0.1, Math.PI - 0.1);
    else if (design === 5) for (const [k, tone] of [mark, extra, mark].entries()) pen.curve(tone, 0.045, [[-0.32, -0.16 - k * 0.09], [-0.18, -0.27 - k * 0.075], [0, -0.3 - k * 0.075], [0.14, -0.22 - k * 0.09]]);
    else for (const [x, y] of [[-0.17, -0.3], [-0.03, -0.38], [0.09, -0.27], [-0.05, -0.2]]) pen.facet(mark, [x, y - 0.06], [x + 0.05, y], [x, y + 0.06], [x - 0.05, y]);
    // Belly, and the tail that lies round the egg behind
    pen.blob(belly, [[-0.2, 0.05], [-0.04, -0.03], [0.14, -0.06], [0.24, 0.04], [0.2, 0.2], [0.05, 0.24], [-0.14, 0.26]], 0);
    if (fine) for (const [a, b] of [[-0.12, 0.05], [0, 0.02], [0.12, 0.01]]) pen.line(lerpColor(belly, line, 0.25), 0.012, [a - 0.03, b + 0.06], [a + 0.1, b + 0.05]);
    pen.limb(lerpColor(hide, line, 0.1), [[-0.2, -0.1], [-0.315, 0.05], [-0.33, 0.2], [-0.4, 0.31]], [0.075, 0.06, 0.045, 0.02], 0.022, line);
    if (design % 2) for (const [x, y] of [[-0.28, 0.0], [-0.325, 0.1], [-0.34, 0.2]]) pen.line(mark, 0.026, [x - 0.045, y - 0.01], [x + 0.045, y + 0.012]);
    // Hind and front leg: the feet fill the dips
    for (const [x, y, w, lean] of [[-0.255, 0.53, 0.092, 0.07], [0.135, 0.6, 0.1, 0.03]]) {
      pen.stroke(line, 0.022, (c) => {
        c.moveTo(x - w * 0.95, y + 0.06);
        c.bezierCurveTo(x - w * 1.0, y - 0.18, x + lean - w * 1.3, y - 0.42, x + lean + 0.02, y - 0.43);
        c.bezierCurveTo(x + lean + w * 1.6, y - 0.42, x + w * 1.05, y - 0.18, x + w * 1.0, y + 0.06);
      });
      pen.form(hide, (c) => {
        c.moveTo(x - w * 0.95, y + 0.1);
        c.bezierCurveTo(x - w * 1.0, y - 0.18, x + lean - w * 1.3, y - 0.42, x + lean + 0.02, y - 0.43);
        c.bezierCurveTo(x + lean + w * 1.6, y - 0.42, x + w * 1.05, y - 0.18, x + w * 1.0, y + 0.1);
      }, 0);
      for (const k of [-0.5, 0, 0.5]) pen.disc(belly, x + k * w * 1.15 + 0.002, y + 0.018 - Math.abs(k) * 0.02, 0.02, 0.028);
    }
    // A small arm reaches for the egg in front
    pen.limb(hide, [[0.24, -0.02], [0.3, 0.06], [0.35, 0.02]], [0.036, 0.03, 0.026], 0.02, line);
    // Neck and head
    pen.curve(shade, 0.018, [[0.26, -0.2], [0.29, -0.14], [0.36, -0.1]]);
    pen.disc(lerpColor(hide, rose, 0.6), 0.43, -0.23, 0.04, 0.028);
    pen.disc(line, 0.578, -0.34, 0.011);
    const [mx, my] = [0.6, -0.225];
    if (s.mood === 'worried') pen.curve(line, 0.02, [[mx, my], [mx - 0.05, my - 0.02], [mx - 0.1, my + 0.02]]);
    else pen.curve(line, 0.02, [[mx, my - 0.01], [mx - 0.05, my + 0.025], [mx - 0.12, my + 0.015], [mx - 0.145, my - 0.02]]);
    if (s.mood === 'proud') for (const dx of [0.03, 0.07]) pen.facet(white, [mx - dx - 0.014, my + 0.012], [mx - dx + 0.014, my + 0.01], [mx - dx, my + 0.045]);
    if (design === 1 || design === 3) for (const [x, y] of [[0.36, -0.43], [0.44, -0.48]]) pen.disc(mark, x, y, 0.024);
  });
  const [x, y] = [0.455, -0.36];
  const lid = distinct(hide, [line, white], 95);
  if (s.mood === 'asleep') pen.arc(lid, 0.024, x, y - 0.02, 0.05, 0.2, Math.PI - 0.2);
  else if (s.mood === 'happy') pen.arc(lid, 0.024, x, y + 0.02, 0.05, Math.PI + 0.2, TAU - 0.2);
  else {
    pen.ball(white, x, y, 0.058, 0.064, 0, 0.014, line);
    const [dx, dy] = s.mood === 'aside' ? [-0.022, 0] : s.mood === 'worried' ? [0.008, 0.026] : [0.018, 0.004];
    pen.disc(line, x + dx, y + dy, 0.031);
    pen.disc(white, x + dx - 0.01, y + dy - 0.012, 0.01);
    if (s.mood === 'worried') pen.line(lid, 0.018, [x - 0.06, y - 0.06], [x + 0.03, y - 0.09]);
  }
}

// ── Eggs ─────────

interface Shell {
  shell: string;
  mark: string;
  extra: string;
  design: number;
  state: 'whole' | 'looks' | 'hatches';
  chick: string;
}
function egg(pen: Pen, hues: Hues, e: Shell) {
  const { white, line, rose } = hues;
  const { x, y, rx, ry } = EGG;
  pen.form(e.shell, eggLine, 0);
  pen.clip(eggLine, () => {
    const area = [x - rx, y - ry, x + rx * 1.2, y + ry] as const;
    if (e.design < 7) weave(pen, e.design, [e.mark, e.extra], area, e.design === 0 ? 0.1 : 0.115);
    else for (const [dx, dy, r] of [[-0.08, -0.05, 0.03], [0.05, -0.1, 0.02], [0.08, 0.04, 0.034], [-0.04, 0.09, 0.026], [0.02, 0.0, 0.016], [-0.1, 0.05, 0.016]]) pen.disc(e.mark, x + dx, y + dy, r, r * 0.8, 0.4);
    if (e.state === 'whole') pen.limb(lerpColor(e.shell, white, 0.65), [[x - 0.11, y + 0.04], [x - 0.1, y - 0.06], [x - 0.05, y - 0.13]], [0.01, 0.018, 0.008], 0);
    if (e.state === 'looks') {
      // A crack with somebody behind it
      const crack: readonly Dot[] = [[-0.2, -0.02], [-0.12, -0.075], [-0.07, -0.04], [0, -0.095], [0.06, -0.045], [0.12, -0.085], [0.2, -0.02], [0.12, 0.05], [0.06, 0.02], [0, 0.065], [-0.07, 0.02], [-0.12, 0.055]].map(([a, b]) => [x + a, y + b]);
      pen.poly(line, crack, 0);
      for (const s of [-1, 1]) {
        pen.disc(white, x + s * 0.045, y - 0.014, 0.034, 0.036);
        pen.disc(line, x + s * 0.045 + 0.01, y - 0.01, 0.017);
      }
    }
    if (e.state === 'hatches') {
      pen.facet(line, [x - 0.25, y - 0.3], [x + 0.25, y - 0.3], [x + 0.25, y + 0.02], [x - 0.25, y + 0.02]);
      pen.ball(e.chick, x, y - 0.03, 0.125, 0.12, 0, 0.012, line);
      for (const s of [-1, 1]) {
        pen.disc(white, x + s * 0.045, y - 0.055, 0.034, 0.037);
        pen.disc(line, x + s * 0.045 + 0.008, y - 0.05, 0.018);
        pen.disc(rose, x + s * 0.085, y - 0.01, 0.018, 0.013);
      }
      pen.arc(line, 0.014, x, y - 0.02, 0.026, 0.2, Math.PI - 0.2);
      const zig = (d: number, up: number): Dot[] => [-0.2, -0.13, -0.07, 0, 0.07, 0.13, 0.2].map((dx, i) => [x + dx, y + d + (i % 2 ? up : 0)]);
      pen.poly(e.shell, [...zig(0.06, -0.05), [x + 0.2, y + 0.3], [x - 0.2, y + 0.3]], 0.016, line);
      pen.poly(e.shell, [...zig(-0.14, 0.04), [x + 0.2, y - 0.3], [x - 0.2, y - 0.3]], 0.016, line);
      pen.disc(e.mark, x - 0.05, y + 0.13, 0.026);
      pen.disc(e.mark, x + 0.06, y + 0.11, 0.02);
    }
  });
}

// scheme-mode: semantic — foregrounds for skins and shells, the darkest tone for the one line between them
export const dinosaurAndEggTiles: PatternGenerator = {
  name: 'dinosaur-and-egg-tiles',
  displayName: 'Dinosaur and Egg Tiles',
  description:
    'Dinosaurs and eggs fill the picture without a gap, so close that nobody knows whose egg is whose. One hatches under a stranger\'s chin, a mother counts by feel, and a long neck has been folded very carefully.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const skinDesigns = Math.round(getParam(options, paramDefs, 'skinDesigns'));
    const eggDesigns = Math.round(getParam(options, paramDefs, 'eggDesigns'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, rose, sand, grey } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36*tileSize, 76);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const skins = single
      ? [0.62, 0.84, 0.46, 0.74, 0.96].map(by)
      : [green, orange, lerpColor(blue, white, 0.22), leaf, red, lerpColor(plum, white, 0.2), lerpColor(grey, blue, 0.35), gold];
    const shells = single ? [1, 0.88].map(by) : [lerpColor(sand, white, 0.5), lerpColor(sky, white, 0.35), lerpColor(rose, white, 0.4), white];

    ctx.scale(first[0] < 0.5 ? -1 : 1, 1);
    const lean = (first[1] - 0.5) * 0.26;
    ctx.rotate(lean);
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const [reachX, reachY] = [halfX * cos + halfY * Math.abs(sin), halfY * cos + halfX * Math.abs(sin)];
    const offY = (first[2] - 0.5) * HIGH;
    const tiles = places(reachY, HIGH, offY, 0.55, 0.7).flatMap((j) => {
      const shift = first[3] + wrap(j, 2) * 0.5;
      return places(reachX, 1, shift, 0.6, 0.7).map((i) => ({ i, j, x: i + shift, y: j * HIGH + offY }));
    }).filter(({ x, y }) => Math.abs(x * cos - y * sin) < halfX + 0.85 && Math.abs(x * sin + y * cos) < halfY + 0.85);
    for (const { i, j, x, y } of tiles) {
      const own = rolls(cellAt(i, j), 4);
      const hide = ring(skins, i * 3 + j * 2 + Math.floor(first[4] * 8));
      const design = wrap(i * 2 + j * 3 + Math.floor(first[5] * 7), skinDesigns) + (skinDesigns < 7 ? Math.floor(first[5] * (8 - skinDesigns)) : 0);
      pen.at(x, y, 1, (p) => dinosaur(p, hues, {
        hide,
        belly: lerpColor(hide, white, 0.5),
        mark: distinct(hide, [ring(skins, i + j + 4 + own[1] * 3), white, line], 100),
        extra: distinct(hide, own[2] < 0.5 ? [white, gold, line] : [gold, white, line], 90),
        design,
        mood: pick(['calm', 'happy', 'aside', 'worried', 'asleep', 'proud'] as const, own[3]),
      }));
    }
    for (const { i, j, x, y } of tiles) {
      const own = rolls(cellAt(i, j, 1), 2);
      const shell = ring(shells, i + j * 2 + own[0] * 2);
      const hatched = wrap(i * 3 + j * 4 + Math.floor(first[6] * 7), 7);
      pen.at(x, y, 1, (p) => egg(p, hues, {
        shell,
        mark: distinct(shell, [ring(skins, i + j * 5 + 3), ...skins, ink], 105),
        extra: distinct(shell, [ring(skins, i * 2 + j + own[1] * 5), ...skins, ink], 90),
        design: wrap(i * 3 + j * 5 + Math.floor(first[7] * 8), eggDesigns) + (eggDesigns < 8 ? Math.floor(first[7] * (9 - eggDesigns)) : 0),
        state: hatched === 0 ? 'hatches' : hatched === 3 ? 'looks' : 'whole',
        chick: distinct(shell, [ring(skins, i + j + 5), ...skins], 80),
      }));
    }
    // One line for all, over everything
    for (const { x, y } of tiles) pen.at(x, y, 1, (p) => {
      p.stroke(line, 0.034, (c) => {
        for (const point of SKYLINE) c.lineTo(...point);
        c.lineTo(0.64, -0.17);
        c.quadraticCurveTo(0.625, -0.1, 0.58, -0.07);
      });
      p.stroke(line, 0.034, eggLine);
    });
    ctx.restore();
  },
};
