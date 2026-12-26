import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'season', label: 'Season (spring to autumn)', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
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
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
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

// ── The one outline ─────────

/**
 * Four edges of a bird that flies to the right. Birds repeat by two units across and `RISE`
 * down, and the space between four of them is exactly a leaf, so nothing overlaps.
 */
const RISE = 1.86;
const TOP: Dot = [-0.3, -RISE / 2];
const LOW: Dot = [-0.36, RISE / 2];
const BILL: Dot = [1, 0];
const TAIL: Dot = [-1, 0];
/** Upper wing, neck and head */
const HEAD_EDGE: Dot[] = [TOP, [-0.1, -0.74], [0.04, -0.52], [0.14, -0.34], [0.27, -0.24], [0.42, -0.28], [0.57, -0.335], [0.69, -0.3], [0.755, -0.2], [0.86, -0.11], BILL];
/** Throat, breast and lower wing */
const BREAST_EDGE: Dot[] = [BILL, [0.86, 0.045], [0.7, 0.105], [0.46, 0.2], [0.26, 0.28], [0.1, 0.4], [-0.04, 0.58], [-0.2, 0.79], LOW];
const BELLY_EDGE: Dot[] = [LOW, [-0.41, 0.74], [-0.39, 0.56], [-0.42, 0.38], [-0.52, 0.22], [-0.7, 0.13], [-0.87, 0.09], TAIL];
/** A tail that stands up */
const TAIL_EDGE: Dot[] = [TAIL, [-0.985, -0.14], [-0.97, -0.29], [-0.86, -0.32], [-0.72, -0.2], [-0.56, -0.18], [-0.46, -0.3], [-0.41, -0.5], [-0.39, -0.72], TOP];

const moved = (edge: readonly Dot[], x: number, y: number): Dot[] => edge.map(([a, b]) => [a + x, b + y]);

/** Every edge is a smooth line of its own, so both neighbours draw exactly the same one */
function traceEdges(ctx: Ctx, edges: readonly (readonly Dot[])[]) {
  edges.forEach((edge, k) => {
    const at = (i: number) => edge[clamp(i, 0, edge.length - 1)];
    if (k === 0) ctx.moveTo(...edge[0]);
    for (let i = 0; i < edge.length - 1; i++) {
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
    }
  });
  ctx.closePath();
}

const birdPath = (ctx: Ctx) => traceEdges(ctx, [HEAD_EDGE, BREAST_EDGE, BELLY_EDGE, TAIL_EDGE]);

/** The leaf up and to the right of a bird, its stalk stands at the origin */
/** Rows shift a little because the wing tips do not stand above each other */
const LEAN = TOP[0] - LOW[0];
const LEAF_EDGES: Dot[][] = [moved(TAIL_EDGE, 1, 0), moved(BELLY_EDGE, 1 + LEAN, -RISE), moved(BREAST_EDGE, LEAN - 1, -RISE), moved(HEAD_EDGE, -1, 0)];
const leafPath = (ctx: Ctx) => traceEdges(ctx, LEAF_EDGES);

interface Kit {
  look: Look;
}

type Fill = (pen: Pen, base: string, mark: string, other: string) => void;

const UP: Dot = [-0.3, -0.9];
const DOWNWARD: Dot = [-0.36, 0.9];

/** Lines from the body to a wing tip */
const feather = (tip: Dot, t: number, side: number): Dot[] => {
  const root: Dot = [mix(-0.42, 0.16, t), side * 0.12];
  return [root, [mix(root[0], tip[0], 0.45) + (t - 0.4) * 0.12, mix(root[1], tip[1], 0.5)], [mix(root[0], tip[0], 0.93), mix(root[1], tip[1], 0.9)]];
};

const BIRDS: Fill[] = [
  // Striped wings
  (pen, _base, mark, other) => {
    for (const [tip, side] of [[UP, -1], [DOWNWARD, 1]] as const) for (let i = 0; i < 4; i++) pen.curve(i % 2 ? other : mark, 0.05, feather(tip, i / 3, side));
    for (const x of [-0.94, -0.86, -0.78]) pen.line(mark, 0.03, [x, -0.3], [x + 0.06, 0.1]);
  },
  // Scales
  (pen, _base, mark) => {
    for (let row = -9; row <= 9; row++) for (let i = -8; i <= 3; i++) pen.arc(mark, 0.026, (i + (Math.abs(row) % 2) / 2) * 0.13, row * 0.1, 0.066, -DOWN, DOWN);
  },
  // Bars across the wings
  (pen, _base, mark, other) => {
    for (const side of [-1, 1]) for (let i = 0; i < 5; i++) pen.curve(i % 2 ? other : mark, 0.055, [[-0.6, side * (0.24 + i * 0.14)], [-0.24, side * (0.3 + i * 0.14)], [0.3, side * (0.2 + i * 0.14)]]);
    for (const x of [-0.92, -0.78]) pen.line(other, 0.045, [x, -0.34], [x + 0.03, 0.12]);
  },
  // Dots
  (pen, _base, mark, other) => {
    for (let row = -7; row <= 7; row++) for (let i = -7; i <= 4; i++) pen.disc((row + i) % 3 ? mark : other, (i + (Math.abs(row) % 2) / 2) * 0.14, row * 0.12, 0.034);
  },
  // Flowers
  (pen, _base, mark, other) => {
    for (const [x, y, r] of [[-0.12, -0.1, 0.13], [-0.26, -0.5, 0.09], [-0.2, 0.42, 0.11], [-0.32, 0.72, 0.06], [-0.32, -0.75, 0.05], [0.22, 0.02, 0.09], [-0.52, 0.0, 0.09], [-0.85, -0.14, 0.09]] as const) {
      for (let i = 0; i < 6; i++) pen.disc(mark, ...polar(r * 0.62, (i / 6) * TAU, x, y), r * 0.36);
      pen.disc(other, x, y, r * 0.34);
    }
  },
  // Zigzags
  (pen, _base, mark, other) => {
    for (let k = -7; k <= 7; k++) pen.stroke(k % 2 ? mark : other, 0.034, (c) => {
      for (let i = 0; i <= 16; i++) c.lineTo(-1.05 + i * 0.09, k * 0.13 + (i % 2) * 0.07);
    });
  },
  // Diamonds
  (pen, _base, mark, other) => {
    for (let row = -5; row <= 5; row++) for (let i = -6; i <= 3; i++) {
      const [x, y] = [(i + (Math.abs(row) % 2) / 2) * 0.18, row * 0.17];
      pen.facet((i + row) % 2 ? mark : other, [x, y - 0.075], [x + 0.055, y], [x, y + 0.075], [x - 0.055, y]);
    }
  },
];

const DOWN = Math.PI / 2;

/** Side veins of a leaf whose stalk stands at the origin */
const VEINS: Dot[][] = ([[0.3, 0.72, -0.94], [0.52, 0.62, -1.18], [0.76, 0.5, -1.4], [1.0, 0.34, -1.58]] as const).flatMap(([from, x, y]) => [-1, 1].map((side): Dot[] => [[0, -from], [side * x * 0.5, mix(-from, y, 0.42)], [side * x, y]]));

const veins = (pen: Pen, color: string, wide = 0.026) => {
  pen.curve(color, wide * 1.7, [[0.0, -0.06], [0.0, -0.5], [0.015, -1.1], [0.02, -1.74]]);
  for (const vein of VEINS) pen.curve(color, wide, vein);
};

const LEAVES: Fill[] = [
  (pen, _base, mark) => veins(pen, mark),
  // Two halves
  (pen, _base, mark, other) => {
    pen.facet(other, [0, 0.1], [1.2, 0.1], [1.2, -2], [0.02, -2]);
    veins(pen, mark, 0.022);
  },
  // Bands between the veins
  (pen, _base, mark, other) => {
    for (let i = 0; i < 5; i++) for (const side of [-1, 1]) pen.curve(i % 2 ? mark : other, 0.085, [[0, -0.2 - i * 0.24], [side * 0.36, -0.42 - i * 0.27], [side * 0.86, -0.62 - i * 0.29]]);
    pen.line(mark, 0.044, [0, -0.06], [0.02, -1.74]);
  },
  // Spots along the hem
  (pen, _base, mark, other) => {
    veins(pen, other, 0.018);
    for (const [x, y] of [[0.3, -0.42], [0.55, -0.62], [0.68, -0.86], [0.6, -1.12], [0.4, -1.32], [0.2, -1.5], [0.24, -0.72], [0.36, -0.98], [0.18, -1.2]] as const) for (const side of [-1, 1]) pen.disc(mark, side * x, y, 0.045);
  },
  // Smaller leaves inside, step by step
  (pen, _base, mark, other) => {
    for (const [k, color] of [[0.78, mark], [0.56, other], [0.34, mark]] as const) pen.at(0, -0.88 * (1 - k), k, (p) => p.form(color, leafPath, 0));
    pen.line(other, 0.034, [0, -0.06], [0.02, -1.7]);
  },
  // Net
  (pen, _base, mark) => {
    for (let i = -8; i <= 8; i++) for (const side of [-1, 1]) pen.line(mark, 0.02, [i * 0.2 - side, 0], [i * 0.2 + side, -2]);
    pen.line(mark, 0.044, [0, -0.06], [0.02, -1.74]);
  },
  // Drops
  (pen, _base, mark, other) => {
    pen.line(other, 0.044, [0, -0.06], [0.02, -1.74]);
    for (const [k, vein] of VEINS.entries()) pen.at(...between(vein[0], vein[2], 0.56), 1, (p) => p.ball(k % 4 < 2 ? mark : other, 0, 0, 0.17, 0.062, 0, 0), Math.atan2(vein[2][1] - vein[0][1], vein[2][0] - vein[0][0]));
  },
];

function drawBird(pen: Pen, kit: Kit, base: string, colors: readonly [string, string], kind: number, mood: number, greenish: string | undefined) {
  const { look } = kit;
  const [mark, other] = colors;
  pen.form(base, birdPath, 0);
  pen.clip(birdPath, () => {
    if (greenish) {
      // It has sat among the leaves for too long
      pen.facet(greenish, [-1.1, -1], [-0.2, -1], [0.0, -0.3], [-0.1, 0.3], [0.05, 1], [-1.1, 1]);
      const line = light(look, greenish, 0.6);
      for (const [tip, side] of [[UP, -1], [DOWNWARD, 1]] as const) {
        pen.curve(line, 0.036, [[-0.2, 0], [-0.24, side * 0.45], tip]);
        for (const t of [0.25, 0.45, 0.65]) for (const s of [-1, 1]) pen.line(line, 0.02, [-0.22, side * t], [-0.24 + s * 0.24, side * (t + 0.18)]);
      }
      pen.line(line, 0.03, [-0.95, -0.12], [-0.2, 0]);
    } else if (kind >= 0) nth(BIRDS, kind)(pen, base, mark, other);
    // The body between the wings stays plain
    if (!greenish) pen.blob(base, [[-0.42, -0.24], [-0.24, -0.16], [0, -0.17], [0.2, -0.3], [0.5, -0.4], [0.6, 0.2], [0.2, 0.36], [-0.02, 0.2], [-0.24, 0.2], [-0.42, 0.3], [-0.62, 0.16], [-0.62, -0.16]], 0);
    // Head, cheek and breast stay plain
    pen.blob(base, [[0.3, -0.3], [0.6, -0.4], [0.9, -0.2], [1.05, 0.05], [0.7, 0.12], [0.44, 0.06], [0.34, -0.1]], 0);
    pen.blob(light(look, base, 0.55), [[0.88, 0.0], [0.7, -0.03], [0.52, 0.02], [0.4, 0.14], [0.3, 0.32], [0.6, 0.3], [0.9, 0.1]], 0);
    pen.poly(near(look, 24, 0.62), [[0.735, -0.22], [1.04, -0.02], [1.04, 0.05], [0.76, 0.12], [0.8, -0.04]], 0.016);
    pen.line(deep(look, base, 0.7), 0.02, [0.8, -0.03], [1, 0.0]);
    // Where the wings grow, and three long feathers at the end of each
    const dark = distinct(base, [deep(look, base, 0.6), light(look, base, 0.6)], 60);
    pen.curve(dark, 0.03, [[0.17, -0.3], [-0.02, -0.17], [-0.26, -0.16], [-0.42, -0.26]]);
    pen.curve(dark, 0.03, [[0.17, 0.33], [-0.02, 0.2], [-0.24, 0.2], [-0.4, 0.32]]);
    for (const side of [-1, 1]) for (const y of [0.42, 0.54, 0.66]) pen.curve(dark, 0.024, [[-0.44, side * y], [-0.33, side * (y - 0.01)], [-0.24, side * (y - 0.07)]]);
    for (const y of [-0.19, -0.08, 0.02]) pen.line(dark, 0.024, [-1, y], [-0.8, y * 0.7]);
  });
  const eye = distinct(base, [look.ink, look.pale], 90);
  if (mood < 0.25) pen.arc(eye, 0.03, 0.6, -0.185, 0.045, 0.1, Math.PI - 0.1);
  else {
    pen.disc(look.pale, 0.6, -0.18, 0.066);
    pen.disc(look.ink, 0.617, -0.18, 0.037);
  }
  pen.disc(withAlpha(near(look, 8, 0.62), 0.8), 0.53, -0.065, 0.042, 0.028);
}

function drawLeaf(pen: Pen, base: string, colors: readonly [string, string], kind: number, bites: string | undefined, side: number) {
  const [mark, other] = colors;
  pen.form(base, leafPath, 0);
  pen.clip(leafPath, () => {
    if (kind >= 0) nth(LEAVES, kind)(pen, base, mark, other);
    else veins(pen, mark, 0.03);
    if (bites) {
      const holes: [number, number, number][] = [[0.36, -1.02, 0.12], [0.5, -0.9, 0.09], [0.42, -0.58, 0.075], [0.2, -1.34, 0.07]];
      for (const [x, y, r] of holes) pen.ball(bites, x * side, y, r + 0.028, r + 0.028, 0, 0);
      for (const [x, y, r] of holes) pen.disc(deep(pen.look, bites, 0.75), x * side, y, r);
    }
  });
}

/** Walks to the right, about 0.75 long */
function caterpillar(pen: Pen, body: string, band: string) {
  const { look } = pen;
  const spine: Dot[] = [[-0.34, 0.0], [-0.22, -0.01], [-0.11, -0.09], [0, -0.13], [0.11, -0.08], [0.21, -0.01]];
  for (const [x, y] of [spine[0], spine[1], spine[4], spine[5]]) for (const dx of [-0.025, 0.025]) pen.line(look.ink, 0.022, [x + dx, y + 0.05], [x + dx, y + 0.1]);
  for (const [i, [x, y]] of spine.entries()) pen.ball(i % 2 ? band : body, x, y, 0.075, 0.075, 0, 0.026);
  for (const [dx, bend] of [[-0.02, -0.05], [0.05, 0.05]] as const) {
    pen.curve(look.ink, 0.016, [[0.32 + dx, -0.1], [0.32 + dx + bend * 0.3, -0.16], [0.32 + dx + bend, -0.2]]);
    pen.disc(look.ink, 0.32 + dx + bend, -0.2, 0.02);
  }
  pen.ball(near(look, 10, 0.58), 0.32, -0.04, 0.095, 0.09, 0, 0.026);
  for (const x of [0.33, 0.385]) pen.disc(look.pale, x, -0.055, 0.024);
  for (const x of [0.337, 0.392]) pen.disc(look.ink, x, -0.055, 0.013);
}

// scheme-mode: semantic
export const birdAndLeafTiles: PatternGenerator = {
  name: 'bird-and-leaf-tiles',
  displayName: 'Bird and Leaf Tiles',
  description: 'Birds and leaves fit into each other without a gap: the wing is the edge of the leaf and the stalk stands on the bill, with patterned birds, bitten leaves, a caterpillar that walks from tile to tile and one bird that has gone a little green',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const season = getParam(options, paramDefs, 'season');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.21 * getParam(options, paramDefs, 'tileSize'), 38);
    const [slideX, slideY, tilt, firstBird, firstLeaf, firstTone, firstWalk] = rolls(forkRand(rand), 7);
    const birdAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const turn = (tilt - 0.5) * 0.5;
    ctx.rotate(turn);
    const pen = new Pen(ctx, look, unit, 0.03);

    // ── Colours: birds light and bright, leaves from green to red with the season
    const level = (day: number, dark: number) => (night ? dark : day);
    const kit: Kit = { look };
    const birds = single
      ? [level(0.92, 0.95), level(0.78, 0.8)].map((by) => toned(look, brights[0], by))
      : [near(look, 210, level(0.62, 0.66)), toned(look, lerpColor(pale, near(look, 40, 0.8), 0.12), 0.94), near(look, 350, level(0.76, 0.74)), near(look, 45, level(0.8, 0.82)), near(look, 285, level(0.66, 0.68)), near(look, 190, level(0.84, 0.8))];
    const leafHues = single ? [[0, 0.42], [0, 0.3], [0, 0.52]] : [[140, 0.42], [100, 0.56], [165, 0.5], [130, 0.34]];
    const fallHues = single ? [[0, 0.5], [0, 0.36], [0, 0.58]] : [[14, 0.48], [40, 0.66], [28, 0.56], [2, 0.38]];
    const line = night ? lerpColor(ink, bg, 0.2) : lerpColor(ink, near(look, 220, 0.2), 0.3);

    const reach = Math.hypot(width, height) / 2 / unit + 1.6;
    const [offX, offY] = [(slideX - 0.5) * 2, (slideY - 0.5) * RISE];
    const [halfX, halfY] = [width / 2 / unit + 1.5, height / 2 / unit + 1.5];
    const places: { x: number; y: number; row: number; col: number }[] = [];
    for (let row = Math.floor((-reach - offY) / RISE); row <= Math.ceil((reach - offY) / RISE); row++) {
      const shift = offX - row * LEAN;
      for (let col = Math.floor((-reach - shift) / 2); col <= Math.ceil((reach - shift) / 2); col++) {
        const [x, y] = [shift + col * 2, offY + row * RISE];
        const [px, py] = [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
        if (Math.abs(px) < halfX + 0.6 && Math.abs(py) < halfY + 0.6) places.push({ x, y, row, col });
      }
    }
    const strong = single ? [0.2, 0.62].map((by) => toned(look, brights[0], by)) : brights.map((color) => toned(look, color, 0.52));
    const seedOf = (row: number, col: number, first: number) => col + row * 3 + Math.floor(first * 40) + 80;
    for (const { x, y, row, col } of places) {
      const own = rolls(birdAt(row, col), 5);
      const id = seedOf(row, col, firstBird);
      const base = nth(birds, id + Math.floor(firstTone * 6));
      const mark = distinct(base, [nth(strong, id * 2 + 1), nth(strong, id * 2 + 2), ink, pale], 100);
      const other = distinct(mark, [nth(strong, id + 3), pale, ink].filter((color) => color !== base), 90);
      const green = wrapIndex(id, 9) === 4 ? near(look, 125, level(0.5, 0.58)) : undefined;
      pen.at(x, y, 1, (p) => drawBird(p, kit, base, [mark, other], own[0] < patternPlay ? wrapIndex(id, BIRDS.length) : -1, own[1], green));
    }
    for (const { x, y, row, col } of places) {
      const own = rolls(leafAt(row, col), 6);
      const id = seedOf(row, col, firstLeaf);
      const [hue, by] = nth(own[0] < season ? fallHues : leafHues, id);
      const base = near(look, hue, by + level(0, 0.08));
      const mark = light(look, base, 0.62);
      const other = own[1] < 0.5 ? deep(look, base, 0.35) : light(look, near(look, 44, 0.76), 0.1);
      pen.at(x + BILL[0], y, 1, (p) => drawLeaf(p, base, [mark, other], own[2] < patternPlay ? wrapIndex(id * 3, LEAVES.length) : -1, own[3] < 0.24 ? mark : undefined, own[4] < 0.5 ? -1 : 1));
    }
    // One line for both neighbours
    for (const { x, y } of places) pen.at(x, y, 1, (p) => p.stroke(line, 0.05, birdPath));
    for (const { x, y, row, col } of places) {
      if (wrapIndex(col * 2 + row * 3 + Math.floor(firstWalk * 7), 7) !== 2) continue;
      pen.at(x - 0.06, y + 0.42, 1, (p) => caterpillar(p, near(look, 85, 0.74), near(look, 50, 0.88)), -0.5);
    }
    ctx.restore();
  },
};
