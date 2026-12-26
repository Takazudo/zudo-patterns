import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'faces', label: 'Faces and Stories', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'skyTone', label: 'Sky Tone (day to dusk)', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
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

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};
const WEAVES = ['bands', 'dots', 'zigzag', 'diamonds', 'stripes', 'checks', 'waves', 'stars', 'scales', 'triangles', 'slant', 'flowers', 'tartan', 'rings', 'nordic', 'hearts', 'argyle', 'leaves'] as const;
type Weave = (typeof WEAVES)[number];

/** Fills an area with one of the patterns. `step` is the size of one repeat. */
function weave(pen: Pen, kind: Weave, mark: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], wanted: number) {
  const { ctx, pixel } = pen;
  const step = Math.max(wanted, 5 / pixel);
  const [i0, i1, j0, j1] = [Math.floor(x0 / step) - 1, Math.ceil(x1 / step) + 1, Math.floor(y0 / step) - 1, Math.ceil(y1 / step) + 1];
  const grid = (motif: Motif, color: string, size = 0.5, brick = true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) motif(ctx, (i + (brick && wrap(j, 2) ? 0.5 : 0)) * step, j * step, step * size, i, j);
    ctx.fill();
  };
  const rows = (color: string, width: number, trace: (c: Ctx, y: number, j: number) => void) => pen.stroke(color, width, (c) => {
    for (let j = j0; j <= j1; j++) trace(c, j * step, j);
  });
  const zig = (lift: number, half = 0.5) => (c: Ctx, y: number) => {
    for (let i = i0; i <= i1; i++) {
      const [px, py] = [i * step, y + (wrap(i, 2) ? lift : -lift) * step];
      if (i === i0) c.moveTo(px * half * 2, py);
      else c.lineTo(px * half * 2, py);
    }
  };
  if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(wrap(j, 3) === 2 ? second : mark, x0, j * step, x1 - x0, step * (wrap(j, 3) === 2 ? 0.24 : 0.5));
  else if (kind === 'stripes') for (let i = i0; i <= i1; i++) pen.flat(wrap(i, 3) === 2 ? second : mark, i * step, y0, step * (wrap(i, 3) === 2 ? 0.24 : 0.5), y1 - y0);
  else if (kind === 'zigzag') rows(mark, step * 0.36, zig(0.3));
  else if (kind === 'waves') rows(mark, step * 0.34, (c, y) => {
    c.moveTo(i0 * step, y);
    for (let i = i0; i <= i1; i++) c.quadraticCurveTo((i + 0.5) * step, y + (wrap(i, 2) ? 0.6 : -0.6) * step, (i + 1) * step, y);
  });
  else if (kind === 'scales') rows(mark, step * 0.17, (c, y, j) => {
    for (let i = i0; i <= i1; i++) {
      const x = (i + (wrap(j, 2) ? 0.5 : 0)) * step;
      c.moveTo(x + step * 0.5, y);
      c.arc(x, y, step * 0.5, 0, Math.PI);
    }
  });
  else if (kind === 'slant') pen.stroke(mark, step * 0.4, (c) => {
    const h = y1 - y0;
    for (let i = i0 - Math.ceil(h / step); i <= i1; i++) {
      c.moveTo(i * step, y0);
      c.lineTo(i * step + h, y1);
    }
  });
  else if (kind === 'tartan') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.55), i * step * 1.4, y0, step * 0.6, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.55), x0, j * step * 1.4, x1 - x0, step * 0.6);
    for (let i = i0; i <= i1; i++) pen.flat(second, i * step * 1.4 + step * 0.95, y0, step * 0.12, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(second, x0, j * step * 1.4 + step * 0.95, x1 - x0, step * 0.12);
  } else if (kind === 'rings') {
    grid(MOTIFS.dots, mark, 0.7);
    grid(MOTIFS.dots, second, 0.34);
  } else if (kind === 'nordic') for (let j = j0; j <= j1; j++) {
    const y = j * step;
    const row = wrap(j, 4);
    if (row === 0) pen.flat(mark, x0, y - step * 0.16, x1 - x0, step * 0.32);
    else {
      ctx.fillStyle = row === 2 ? second : mark;
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) (row === 2 ? rhomb : MOTIFS.triangles)(ctx, i * step, y, step * (row === 2 ? 0.46 : 0.4), i, j);
      ctx.fill();
    }
  } else if (kind === 'argyle') {
    ctx.fillStyle = mark;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(ctx, i * step, j * step * 1.25, step * 1.25, i, j);
    ctx.fill();
    pen.stroke(second, step * 0.09, (c) => {
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(c, i * step, j * step * 1.25 + step * 1.25, step * 1.25, i, j);
    });
  } else {
    grid(MOTIFS[kind], mark, 0.5, kind !== 'checks');
    if (kind === 'flowers') grid(MOTIFS.dots, second, 0.22);
  }
}

// ── The four edges that a swan shares with the clouds around it ─────────

/** One swan and one cloud lie side by side on a board of these cells, like black and white squares */
const [CELL_W, CELL_H] = [1.3, 0.8];
/** A curve as a start and cubic pieces */
type Edge = readonly [start: Dot, ...pieces: (readonly [Dot, Dot, Dot])[]];
/** From the tail over the back and the neck to the tip of the beak. What is a feather tip for the swan is the gap between two puffs of the cloud. */
const BACK: Edge = [
  [0, 0],
  [[0.06, 0.2], [0.2, 0.26], [0.3, 0.12]],
  [[0.34, 0.32], [0.54, 0.34], [0.6, 0.13]],
  [[0.64, 0.3], [0.8, 0.28], [0.87, 0.1]],
  [[0.99, -0.06], [0.8, -0.24], [0.88, -0.42]],
  [[0.94, -0.56], [1.14, -0.58], [1.22, -0.43]],
  [[1.27, -0.37], [1.36, -0.34], [1.42, -0.3]],
];
/** From the tip of the beak down the neck to the breast */
const BREAST: Edge = [
  [1.42, -0.3],
  [[1.34, -0.27], [1.25, -0.27], [1.17, -0.31]],
  [[1.0, -0.36], [1.0, -0.12], [1.11, 0.02]],
  [[1.32, 0.2], [1.48, 0.56], [1.3, 0.8]],
];
/** The water line from the rump to the breast */
const BELLY: Edge = [
  [0.12, 0.5],
  [[0.17, 0.38], [0.34, 0.42], [0.41, 0.63]],
  [[0.46, 0.5], [0.64, 0.54], [0.71, 0.76]],
  [[0.77, 0.62], [0.95, 0.66], [1.0, 0.86]],
  [[1.06, 0.74], [1.2, 0.72], [1.3, 0.8]],
];
/** From the tail to the rump */
const RUMP: Edge = [[0, 0], [[0.2, 0.08], [0.27, 0.34], [0.12, 0.5]]];

/** The same edge from its end to its start */
const back = ([start, ...pieces]: Edge): Edge => {
  const ends = [start, ...pieces.map((piece) => piece[2])];
  return [ends[ends.length - 1], ...pieces.map(([a, b], i) => [b, a, ends[i]] as const).reverse()];
};
const moved = ([start, ...pieces]: Edge, dx: number, dy: number): Edge => {
  const by = ([x, y]: Dot): Dot => [x + dx, y + dy];
  return [by(start), ...pieces.map(([a, b, c]) => [by(a), by(b), by(c)] as const)];
};
const SWAN: readonly Edge[] = [BACK, BREAST, back(BELLY), back(RUMP)];
/** The cloud on the right of the swan's cell, with its corner moved back to the origin */
const CLOUD: readonly Edge[] = [
  moved(BELLY, 0, -CELL_H),
  moved(RUMP, CELL_W, 0),
  moved(back(BACK), 0, CELL_H),
  moved(back(BREAST), -CELL_W, 0),
];
const trace = (edges: readonly Edge[]) => (c: Ctx) => {
  c.moveTo(...edges[0][0]);
  for (const [, ...pieces] of edges) for (const [a, b, end] of pieces) c.bezierCurveTo(...a, ...b, ...end);
  c.closePath();
};
const [traceSwan, traceCloud] = [trace(SWAN), trace(CLOUD)];

const WING: readonly Dot[] = [[0.98, 0.2], [0.72, 0.24], [0.44, 0.23], [0.17, 0.17], [0.25, 0.27], [0.24, 0.35], [0.38, 0.38], [0.42, 0.47], [0.57, 0.47], [0.65, 0.56], [0.8, 0.54], [0.98, 0.55], [1.1, 0.38]];
const WING_WEAVES: readonly Weave[] = ['scales', 'stripes', 'dots', 'zigzag', 'checks', 'waves', 'diamonds', 'flowers', 'bands', 'triangles', 'hearts', 'leaves'];

type SwanStory = 'sailor' | 'rain' | 'cygnet' | 'crown' | 'scarf' | 'sleep' | 'plain' | 'flower' | 'glasses';
const SWANS: readonly SwanStory[] = ['sailor', 'plain', 'cygnet', 'rain', 'scarf', 'crown', 'sleep', 'flower', 'glasses'];
type CloudStory = 'egg' | 'feet' | 'rainbow' | 'wink' | 'sleep' | 'rain' | 'sun' | 'gasp' | 'curl' | 'moustache';
const CLOUDS: readonly CloudStory[] = ['egg', 'wink', 'rainbow', 'feet', 'sleep', 'sun', 'rain', 'gasp', 'curl', 'moustache'];

// scheme-mode: semantic — pale swans, clouds in the sky and water tones of the palette, one warm colour for beaks
export const swanAndCloudTiles: PatternGenerator = {
  name: 'swan-and-cloud-tiles',
  displayName: 'Swan and Cloud Tiles',
  description:
    'White swans fill the gaps between clouds, and clouds fill the gaps between swans, without any space left. One swan rains, one cloud has laid an egg, a cygnet has hatched as a little fog, one wears a sailor hat, and the last cloud looks for its feet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const faces = getParam(options, paramDefs, 'faces');
    const skyTone = getParam(options, paramDefs, 'skyTone');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 110) * tileSize;
    const scene = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const mirror = scene[0] < 0.5;
    if (mirror) ctx.scale(-1, 1);
    const [offX, offY] = [(scene[1] - 0.5) * CELL_W * 2, (scene[2] - 0.5) * CELL_H * 2];

    const line = night ? lerpColor(ink, bg, 0.5) : ink;
    const white = lerpColor(pale, '#ffffff', night ? 0.1 : 0.45);
    const level = mix(night ? 0.6 : 0.74, night ? 0.34 : 0.5, skyTone);
    const sky = toned(look, lerpColor(near(look, 205, 0.6), near(look, 285, 0.5), single ? 0 : skyTone * 0.7), level + 0.1);
    const water = toned(look, lerpColor(near(look, 210, 0.5), near(look, 225, 0.4), skyTone), level - 0.1);
    const dusk = toned(look, lerpColor(sky, near(look, 8, 0.6), single ? 0 : 0.34 + skyTone * 0.5), level + 0.08);
    const skies = [sky, water, dusk];
    const beak = single ? toned(look, brights[0], 0.45) : near(look, 24, 0.55);
    const red = single ? toned(look, brights[0], 0.4) : near(look, 4, 0.48);
    const yellow = near(look, 47, 0.8);
    const blush = single ? withAlpha(ink, 0.16) : withAlpha(near(look, 356, 0.62), 0.55);
    const wings = brights.map((color) => toned(look, color, night ? 0.5 : 0.55));
    const [swanShift, cloudShift] = [Math.floor(scene[3] * 9), Math.floor(scene[4] * 10)];
    const [swanStep, cloudStep] = [pick([2, 4, 5, 7], scene[5]), pick([3, 7, 9], scene[6])];

    const cells: { x: number; y: number; swan: boolean; own: number[]; col: number; row: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / CELL_H) - 2; row <= Math.ceil((halfY - offY) / CELL_H) + 1; row++) {
      for (let col = Math.floor((-halfX - offX) / CELL_W) - 2; col <= Math.ceil((halfX - offX) / CELL_W) + 1; col++) {
        const [x, y] = [offX + col * CELL_W, offY + row * CELL_H];
        if (x > halfX + 0.2 || x + 1.6 < -halfX || y - 0.7 > halfY || y + 1.1 < -halfY) continue;
        cells.push({ x, y, swan: wrap(col + row, 2) === 0, own: rolls(placeAt(row, col), 10), col, row });
      }
    }

    // ── The tiles
    for (const { x, y, swan, own, col, row } of cells) pen.at(x, y, 1, (p) => {
      if (swan) {
        const feather = wings[wrap(col + row * 2 + Math.floor(own[0] * 2), wings.length)];
        p.form(white, traceSwan, 0.035, line);
        p.clip(traceSwan, () => {
          p.form(withAlpha(night ? lerpColor(water, ink, 0.2) : water, 0.28), (c) => {
            c.moveTo(-0.1, 0.42);
            c.bezierCurveTo(0.4, 0.6, 0.9, 0.78, 1.5, 0.42);
            c.lineTo(1.5, 1);
            c.lineTo(-0.1, 1);
          }, 0);
          p.form(beak, (c) => {
            c.moveTo(1.2, -0.6);
            c.quadraticCurveTo(1.17, -0.4, 1.23, -0.2);
            c.lineTo(1.6, -0.2);
            c.lineTo(1.6, -0.6);
          }, 0);
          p.form(line, (c) => {
            c.moveTo(1.21, -0.5);
            c.quadraticCurveTo(1.11, -0.43, 1.19, -0.24);
            c.quadraticCurveTo(1.21, -0.34, 1.26, -0.39);
          }, 0);
        });
        const shape = (c: Ctx) => traceSmooth(c, WING);
        p.form(feather, shape, 0.024, line);
        p.clip(shape, () => {
          const mark = distinct(feather, [lerpColor(feather, pale, 0.72), pale, ink], 70);
          weave(p, WING_WEAVES[Math.floor(own[1] * WING_WEAVES.length)], mark, distinct(feather, [yellow, red, ink], 90), [0.1, 0.1, 1.15, 0.6], 0.15);
        });
      } else {
        const color = skies[wrap(row + Math.floor((col - row) / 2), 3)];
        p.form(color, traceCloud, 0.035, line);
        p.clip(traceCloud, () => {
          // Puffs: a light rim inside the bumps, and curls
          p.form(lerpColor(color, water, 0.55), (c) => {
            c.moveTo(-0.2, 0.75);
            for (const cx of [0.02, 0.28, 0.54, 0.8, 1.06, 1.32]) c.arc(cx, 0.79, 0.135, Math.PI, 0);
            c.lineTo(1.5, 1.2);
            c.lineTo(-0.2, 1.2);
          }, 0);
          p.ctx.save();
          p.ctx.translate(0.02, 0.05);
          p.stroke(lerpColor(color, white, 0.72), 0.075, traceCloud);
          p.ctx.restore();
          for (const [cx, cy, r, a] of [[0.36, 0.76, 0.12, 0], [0.62, 0.02, 0.1, 2.4], [1.12, 0.24, 0.1, 1.2]] as const) p.stroke(lerpColor(color, white, 0.72), 0.036, (c) => {
            for (let i = 0; i <= 22; i++) c.lineTo(...polar(r * (1 - i / 27), a + i * 0.3, cx, cy));
          });
        });
      }
    });

    // ── Faces and stories, which may reach over the edges
    const eyes = (p: Pen, x: number, y: number, gap: number, mood: 'open' | 'shut' | 'down' | 'wink', size = 0.036) => {
      for (const side of [-1, 1]) {
        if (mood === 'shut' || (mood === 'wink' && side > 0)) p.arc(line, 0.022, x + side * gap, y, size * 1.2, 0.15, Math.PI - 0.15);
        else {
          p.disc(white, x + side * gap, y, size * 1.45, size * 1.7);
          p.disc(line, x + side * gap, y + (mood === 'down' ? size * 0.7 : 0), size * 0.9, size);
        }
        p.disc(blush, x + side * (gap + 0.08), y + 0.1, 0.05, 0.034);
      }
    };
    for (const { x, y, swan, own, col, row } of cells) pen.at(x, y, 1, (p) => {
      const lively = own[2] < faces;
      if (swan) {
        const story = lively ? SWANS[wrap(col * swanStep + row * 2 + swanShift, SWANS.length)] : 'plain';
        const pupil = distinct(white, [line, ink], 100);
        if (story === 'sleep') p.arc(pupil, 0.018, 1.07, -0.42, 0.035, 0.2, Math.PI - 0.2);
        else p.disc(pupil, 1.075, -0.42, 0.026, 0.03);
        p.disc(blush, 1.03, -0.35, 0.036, 0.024);
        if (story === 'sailor') p.at(1.02, -0.53, 1, (h) => {
          h.box(white, -0.13, -0.09, 0.27, 0.1, 0.04, 0.02);
          h.ball(white, 0, -0.1, 0.12, 0.05, 0, 0.02);
          h.flat(water, -0.13, -0.05, 0.27, 0.03);
          h.limb(red, [[-0.12, -0.02], [-0.2, 0.04], [-0.19, 0.14]], [0.016, 0.018, 0.012], 0.01);
        }, -0.12);
        if (story === 'crown') p.poly(yellow, [[0.92, -0.5], [0.9, -0.68], [0.97, -0.6], [1.04, -0.72], [1.09, -0.6], [1.17, -0.66], [1.13, -0.5]], 0.02);
        if (story === 'glasses') {
          p.line(line, 0.016, [0.93, -0.45], [1.08, -0.44]);
          p.ball(lerpColor(red, ink, 0.1), 1.09, -0.425, 0.062, 0.056, 0, 0.018);
          p.line(lerpColor(red, white, 0.7), 0.016, [1.065, -0.44], [1.09, -0.455]);
        }
        if (story === 'scarf') {
          p.limb(red, [[0.87, -0.12], [0.98, -0.06], [1.07, -0.1]], [0.04, 0.048, 0.04], 0.02);
          p.limb(red, [[0.92, -0.07], [0.84, 0.04], [0.86, 0.17]], [0.03, 0.04, 0.045], 0.02);
          for (const t of [0.02, 0.09]) p.line(lerpColor(red, white, 0.75), 0.018, [0.82, t + 0.02], [0.89, t + 0.04]);
        }
        if (story === 'flower') for (const [fx, fy] of [[0.93, -0.5], [1.03, -0.55]] as const) {
          for (let k = 0; k < 5; k++) p.disc(red, ...polar(0.036, k * 1.257, fx, fy), 0.026);
          p.disc(yellow, fx, fy, 0.022);
        }
        if (story === 'rain') for (let k = 0; k < 9; k++) {
          const [dx, dy] = [0.3 + k * 0.105, 0.66 + k * 0.022 + (k % 3) * 0.1];
          p.form(lerpColor(water, white, 0.72), (c) => {
            c.moveTo(dx + 0.02, dy - 0.05);
            c.quadraticCurveTo(dx + 0.05, dy + 0.03, dx, dy + 0.04);
            c.quadraticCurveTo(dx - 0.05, dy + 0.02, dx + 0.02, dy - 0.05);
          }, 0.014);
        }
        if (story === 'cygnet') p.at(0.46, 0.18, 1, (h) => {
          const fog = lerpColor(ink, white, 0.72);
          for (const [bx, by, r] of [[-0.14, -0.02, 0.1], [0.1, -0.03, 0.11], [-0.02, -0.08, 0.13]] as const) h.ball(fog, bx, by, r, r * 0.86, 0, 0.02);
          for (const [bx, by, r] of [[-0.14, -0.02, 0.1], [0.1, -0.03, 0.11], [-0.02, -0.08, 0.13]] as const) h.disc(fog, bx, by, r, r * 0.86);
          h.limb(fog, [[0.08, -0.08], [0.13, -0.18], [0.11, -0.25]], [0.05, 0.04, 0.04], 0.02);
          h.ball(fog, 0.12, -0.27, 0.075, 0.066, 0, 0.02);
          h.disc(fog, 0.1, -0.2, 0.04, 0.05);
          h.poly(line, [[0.18, -0.29], [0.26, -0.25], [0.18, -0.24]], 0);
          h.disc(line, 0.135, -0.285, 0.014);
          h.arc(lerpColor(fog, ink, 0.4), 0.018, -0.08, -0.05, 0.05, 0.4, 3.4);
        });
        return;
      }
      if (!lively) return;
      const story = CLOUDS[wrap(col * cloudStep + row * 2 + cloudShift, CLOUDS.length)];
      const [fx, fy] = [0.5, 0.42];
      const mouth = (kind: 'smile' | 'gasp' | 'flat') => {
        if (kind === 'gasp') p.disc(line, fx, fy + 0.15, 0.035, 0.045);
        else if (kind === 'flat') p.line(line, 0.022, [fx - 0.05, fy + 0.13], [fx + 0.05, fy + 0.12]);
        else p.arc(line, 0.022, fx, fy + 0.07, 0.075, 0.35, Math.PI - 0.35);
      };
      if (story === 'rainbow') for (const [k, tone] of [red, yellow, wings[0], white].entries()) p.stroke(tone, 0.045, (c) => c.arc(0.5, 0.33, 0.42 - k * 0.045, Math.PI * 1.08, Math.PI * 1.92));
      if (story === 'sun') {
        p.poly(yellow, Array.from({ length: 24 }, (_, i) => polar(i % 2 ? 0.17 : 0.24, (i / 24) * TAU, 0.92, 0.14)), 0.02);
        p.ball(yellow, 0.92, 0.14, 0.13, 0.13, 0, 0.014);
      }
      eyes(p, fx, fy, 0.13, story === 'sleep' ? 'shut' : story === 'wink' ? 'wink' : story === 'feet' || story === 'egg' ? 'down' : 'open');
      mouth(story === 'gasp' ? 'gasp' : story === 'feet' ? 'flat' : 'smile');
      if (story === 'moustache') for (const side of [-1, 1]) p.limb(line, [[fx, fy + 0.09], [fx + side * 0.09, fy + 0.13], [fx + side * 0.19, fy + 0.05]], [0.022, 0.034, 0.008], 0);
      if (story === 'curl') for (const [px, py, k] of [[0.26, 0.2, 1], [0.5, 0.14, 1.3], [0.72, 0.2, 1]] as const) p.stroke(white, 0.034, (c) => {
        for (let i = 0; i <= 18; i++) c.lineTo(...polar(0.085 * k * (1 - i / 24), 1.6 + i * 0.36, px, py));
      });
      if (story === 'rain') for (let k = 0; k < 7; k++) p.limb(lerpColor(water, white, 0.75), [[0.12 + k * 0.12, 0.7 + (k % 2) * 0.08], [0.09 + k * 0.12, 0.79 + (k % 2) * 0.08]], [0.008, 0.02], 0.012);
      if (story === 'egg') {
        p.ball(white, 0.46, 0.8, 0.11, 0.14, 0.12, 0.02);
        for (const [ex, ey] of [[0.42, 0.75], [0.49, 0.83], [0.5, 0.73], [0.41, 0.86]] as const) p.disc(red, ex, ey, 0.018);
        p.limb(yellow, [[0.28, 0.9], [0.46, 0.97], [0.64, 0.9]], [0.026, 0.05, 0.026], 0.02);
      }
      if (story === 'feet') for (const [k, [bx, by]] of ([[0.3, 1.0], [0.56, 1.03]] as const).entries()) p.at(bx, by, 1, (h) => {
        // Two boots stand where nobody needs them
        h.form(red, (c) => {
          c.moveTo(-0.05, -0.17);
          c.lineTo(0.05, -0.17);
          c.lineTo(0.055, -0.05);
          c.quadraticCurveTo(0.15, -0.04, 0.15, 0.03);
          c.lineTo(-0.055, 0.03);
          c.closePath();
        }, 0.022);
        h.box(white, -0.062, -0.19, 0.124, 0.045, 0.02, 0.018);
      }, k ? 0.12 : -0.2);
    });
    ctx.restore();
  },
};
