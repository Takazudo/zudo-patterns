import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dinoSize', label: 'Dino Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strokes', label: 'Strokes', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'playground', label: 'Playground', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

interface Box {
  look: Look;
  paper: string;
  black: string;
  /** The crayons that can be seen on paper */
  waxes: string[];
  sun: string;
  grass: string;
  sky: string;
  pink: string;
  /** Width of a crayon */
  wide: number;
}

/** One waxy line: a broad stroke, and gaps where the wax did not reach the paper */
function wax(pen: Pen, box: Box, color: string, trace: (c: Ctx) => void, width = box.wide, rough = 1) {
  const { ctx, pixel } = pen;
  pen.stroke(color, width, trace);
  if (width * pixel < 4) return;
  ctx.save();
  ctx.lineCap = 'butt';
  ctx.strokeStyle = box.paper;
  for (const [shift, part, dash] of [[0.24, 0.12, [0.7, 1.9, 0.3, 1.2, 1.1, 2.6]], [-0.27, 0.1, [0.4, 1.4, 0.9, 2.3, 0.2, 0.9]]] as const) {
    ctx.save();
    ctx.translate(shift * width, shift * width * 0.8);
    ctx.setLineDash(dash.map((part2) => part2 * width));
    ctx.lineDashOffset = rough * width * 3.1;
    ctx.lineWidth = width * part;
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}
const along = (...points: Dot[]) => (c: Ctx) => traceSmooth(c, points, false);

/** Colours a shape in with one long zigzag that does not stay inside the lines */
function scribble(pen: Pen, box: Box, color: string, outline: readonly Dot[], angle: number, wobble: number, width = box.wide) {
  const shape = sampleLimb([...outline, outline[0]], [0], 5);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const turned = shape.map(([x, y]): Dot => [x * cos + y * sin, -x * sin + y * cos]);
  const [low, high] = [Math.min(...turned.map(([, v]) => v)), Math.max(...turned.map(([, v]) => v))];
  const back = (u: number, v: number): Dot => [u * cos - v * sin, u * sin + v * cos];
  const step = width * 0.86;
  const runs: Dot[][] = [];
  let open: Dot[] = [];
  let k = 0;
  for (let v = low + step * 0.4; v < high; v += step, k++) {
    const cuts: number[] = [];
    turned.forEach(([u1, v1], i) => {
      const [u2, v2] = turned[(i + 1) % turned.length];
      if (v1 < v !== v2 < v) cuts.push(u1 + ((v - v1) / (v2 - v1)) * (u2 - u1));
    });
    cuts.sort((a, b) => a - b);
    if (cuts.length !== 2 && open.length > 0) {
      runs.push(open);
      open = [];
    }
    for (let i = 0; i + 1 < cuts.length; i += 2) {
      const over = width * (0.1 + 0.55 * Math.abs(Math.sin(k * 2.3 + wobble * 9 + i)));
      const ends = [back(cuts[i] - over * 0.7, v), back(cuts[i + 1] + over * 0.7, v + step * 0.3)];
      if (k % 2) ends.reverse();
      if (cuts.length === 2) open.push(...ends);
      else runs.push(ends);
    }
  }
  if (open.length > 0) runs.push(open);
  wax(pen, box, color, (c) => {
    for (const run of runs) run.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  }, width, wobble);
}

// ── Dinosaurs. They look to the right, stand on y = 0 and are about one unit wide. ─────────

interface Beast {
  body: readonly Dot[];
  /** x, length and lean of every leg */
  legs: readonly (readonly [number, number, number])[];
  eye: Dot;
  smile: readonly [Dot, Dot, Dot];
  more?: (pen: Pen, box: Box, color: string, second: string) => void;
}

const spikes = (points: readonly (readonly [number, number, number, number])[]) => (pen: Pen, box: Box, _: string, second: string) => {
  for (const [x, y, r, turn] of points) pen.at(x, y, 1, (p) => {
    scribble(p, box, second, [[-r * 0.6, 0.02], [0, -r * 1.2], [r * 0.6, 0.02]], 0.3 + x, x, box.wide * 0.8);
  }, turn);
};

const BEASTS: readonly Beast[] = [
  // The long one
  { body: [[-0.56, -0.12], [-0.3, -0.36], [0, -0.45], [0.2, -0.42], [0.28, -0.66], [0.3, -0.86], [0.44, -0.94], [0.58, -0.84], [0.5, -0.76], [0.44, -0.72], [0.42, -0.46], [0.32, -0.22], [0.06, -0.16], [-0.24, -0.18]], legs: [[-0.2, 0.2, -0.02], [-0.04, 0.18, 0.01], [0.14, 0.18, 0], [0.27, 0.2, 0.03]], eye: [0.44, -0.86], smile: [[0.48, -0.79], [0.52, -0.77], [0.56, -0.8]] },
  // All teeth and small arms
  { body: [[-0.54, -0.16], [-0.26, -0.3], [-0.06, -0.5], [0.02, -0.76], [0.14, -0.94], [0.38, -0.96], [0.56, -0.84], [0.54, -0.72], [0.32, -0.68], [0.28, -0.44], [0.22, -0.2], [0.04, -0.14], [-0.2, -0.18]], legs: [[-0.02, 0.18, 0.02], [0.17, 0.18, 0.04]], eye: [0.28, -0.86], smile: [[0.32, -0.76], [0.42, -0.73], [0.53, -0.77]], more: (pen, box, color) => {
    for (const y of [-0.5, -0.43]) wax(pen, box, color, along([0.24, y], [0.36, y - 0.01], [0.38, y + 0.05]), box.wide * 0.8);
    for (const x of [0.35, 0.42, 0.49]) pen.facet(box.look.pale, [x - 0.025, -0.76], [x + 0.025, -0.76], [x, -0.7]);
  } },
  // With plates
  { body: [[-0.58, -0.06], [-0.34, -0.26], [-0.08, -0.48], [0.16, -0.42], [0.36, -0.28], [0.54, -0.28], [0.62, -0.18], [0.48, -0.12], [0.24, -0.14], [-0.2, -0.14]], legs: [[-0.18, 0.16, 0], [-0.04, 0.16, 0.02], [0.14, 0.16, -0.02], [0.27, 0.16, 0.02]], eye: [0.5, -0.23], smile: [[0.5, -0.17], [0.55, -0.15], [0.59, -0.18]], more: spikes([[-0.42, -0.22, 0.09, -0.6], [-0.27, -0.34, 0.13, -0.5], [-0.08, -0.45, 0.17, -0.1], [0.13, -0.43, 0.15, 0.35], [0.31, -0.32, 0.1, 0.5]]) },
  // Three horns and a collar
  { body: [[-0.56, -0.14], [-0.34, -0.38], [-0.04, -0.44], [0.2, -0.4], [0.3, -0.12], [0, -0.12], [-0.3, -0.12]], legs: [[-0.32, 0.15, 0], [-0.17, 0.14, 0], [0.04, 0.14, 0.01], [0.19, 0.15, 0.02]], eye: [0.4, -0.36], smile: [[0.44, -0.24], [0.5, -0.22], [0.56, -0.26]], more: (pen, box, color, second) => {
    scribble(pen, box, second, Array.from({ length: 9 }, (_, i) => polar(0.25, (i / 9) * TAU, 0.24, -0.38)), 0.9, 0.3);
    scribble(pen, box, color, [[0.26, -0.44], [0.44, -0.46], [0.62, -0.28], [0.54, -0.18], [0.3, -0.18]], 0.1, 0.6);
    for (const [a, b] of [[[0.34, -0.46], [0.42, -0.66]], [[0.46, -0.44], [0.6, -0.6]], [[0.58, -0.32], [0.7, -0.4]]] as const) wax(pen, box, box.black, along(a, b), box.wide * 0.8);
  } },
  // Seven legs, because it was fun
  { body: [[-0.6, -0.36], [-0.4, -0.5], [0, -0.54], [0.34, -0.52], [0.5, -0.66], [0.66, -0.56], [0.6, -0.42], [0.4, -0.3], [0, -0.26], [-0.44, -0.27]], legs: [[-0.46, 0.27, -0.05], [-0.32, 0.3, 0.03], [-0.17, 0.26, -0.02], [-0.02, 0.32, 0.04], [0.12, 0.27, -0.03], [0.27, 0.31, 0.02], [0.41, 0.28, 0.07]], eye: [0.54, -0.55], smile: [[0.52, -0.46], [0.57, -0.43], [0.62, -0.47]] },
  // Only a neck
  { body: [[-0.09, -0.02], [-0.1, -0.4], [-0.08, -0.76], [-0.06, -1.04], [0.08, -1.12], [0.3, -1.04], [0.26, -0.94], [0.1, -0.9], [0.1, -0.5], [0.1, -0.02]], legs: [[-0.06, 0.02, -0.06], [0.07, 0.02, 0.08]], eye: [0.08, -1.03], smile: [[0.14, -0.96], [0.2, -0.95], [0.25, -0.98]], more: (pen, box, _, second) => {
    for (const y of [-0.24, -0.46, -0.68]) wax(pen, box, second, along([-0.1, y], [0, y + 0.03], [0.1, y]), box.wide * 0.9);
  } },
  // Sail on the back
  { body: [[-0.6, -0.18], [-0.32, -0.3], [0, -0.36], [0.26, -0.36], [0.4, -0.46], [0.66, -0.4], [0.64, -0.32], [0.44, -0.3], [0.24, -0.16], [-0.1, -0.12], [-0.34, -0.16]], legs: [[-0.14, 0.15, 0], [0.02, 0.14, 0.01], [0.18, 0.16, 0.02]], eye: [0.44, -0.4], smile: [[0.5, -0.34], [0.57, -0.33], [0.63, -0.36]], more: (pen, box, _, second) => {
    scribble(pen, box, second, [[-0.32, -0.34], [-0.2, -0.62], [0, -0.74], [0.18, -0.64], [0.26, -0.4], [0, -0.38]], 1.45, 0.2);
    for (const [x, y] of [[-0.18, -0.6], [0, -0.72], [0.16, -0.62]]) wax(pen, box, box.black, along([x * 0.9, -0.38], [x, y]), box.wide * 0.45);
  } },
  // A dome with a club
  { body: [[-0.36, -0.14], [-0.32, -0.38], [-0.04, -0.52], [0.26, -0.4], [0.42, -0.3], [0.6, -0.3], [0.62, -0.16], [0.4, -0.12], [0, -0.1]], legs: [[-0.22, 0.13, 0], [-0.08, 0.12, 0], [0.12, 0.12, 0], [0.26, 0.13, 0.02]], eye: [0.52, -0.25], smile: [[0.52, -0.18], [0.56, -0.17], [0.6, -0.19]], more: (pen, box, color, second) => {
    wax(pen, box, color, along([-0.34, -0.2], [-0.54, -0.2], [-0.62, -0.34]), box.wide * 1.3);
    scribble(pen, box, second, Array.from({ length: 7 }, (_, i) => polar(0.09, (i / 7) * TAU, -0.62, -0.4)), 0.4, 0.5);
    for (const [x, y] of [[-0.2, -0.34], [0, -0.42], [0.18, -0.34], [-0.08, -0.26], [0.1, -0.25]]) wax(pen, box, second, along([x, y], [x + 0.02, y - 0.05]), box.wide * 1.2);
  } },
  // Round as a ball
  { body: Array.from({ length: 10 }, (_, i) => polar(0.34, (i / 10) * TAU, 0, -0.46)), legs: [[-0.13, 0.15, -0.03], [0.13, 0.15, 0.05]], eye: [0.12, -0.54], smile: [[0.02, -0.38], [0.14, -0.33], [0.25, -0.4]], more: (pen, box, color, second) => {
    wax(pen, box, color, along([-0.3, -0.36], [-0.5, -0.3], [-0.58, -0.44]), box.wide * 1.1);
    spikes([[-0.14, -0.76, 0.12, -0.4], [0.04, -0.8, 0.13, 0.05], [0.2, -0.73, 0.11, 0.5]])(pen, box, color, second);
    for (const s of [-1, 1]) wax(pen, box, color, along([s * 0.3, -0.46], [s * 0.46, -0.56 - s * 0.06]), box.wide * 0.8);
  } },
  // On two legs with a crest
  { body: [[-0.52, -0.3], [-0.24, -0.34], [-0.06, -0.56], [0.04, -0.8], [0.2, -0.9], [0.42, -0.84], [0.5, -0.76], [0.34, -0.72], [0.22, -0.68], [0.2, -0.44], [0.14, -0.22], [-0.06, -0.18], [-0.26, -0.24]], legs: [[-0.06, 0.2, 0], [0.09, 0.2, 0.03]], eye: [0.22, -0.82], smile: [[0.34, -0.79], [0.4, -0.77], [0.46, -0.79]], more: (pen, box, color, second) => {
    wax(pen, box, second, along([0.18, -0.9], [0.02, -1.04], [-0.14, -1.0]), box.wide * 1.5);
    wax(pen, box, color, along([0.18, -0.5], [0.3, -0.4], [0.36, -0.46]), box.wide * 0.8);
  } },
];

function dinosaur(pen: Pen, box: Box, kind: number, color: string, second: string, wobble: number) {
  const beast = BEASTS[kind];
  const { wide, black } = box;
  for (const [x, long, lean] of beast.legs) wax(pen, box, color, along([x, -long - 0.06], [x + lean * 0.4, -long * 0.5], [x + lean, -0.02], [x + lean + 0.055, -0.015]), wide * 1.35, x + 1);
  scribble(pen, box, color, beast.body, -0.55 + wobble * 1.1, wobble);
  wax(pen, box, lerpColor(color, box.look.ink, 0.42), (c) => traceSmooth(c, beast.body), wide * 0.5, wobble + 2);
  beast.more?.(pen, box, color, second);
  const [x, y] = beast.eye;
  pen.disc(box.look.pale, x, y, 0.05);
  pen.disc(black, x + 0.008, y, 0.027);
  pen.curve(distinct(color, [box.look.ink, box.look.pale], 90), 0.017, beast.smile);
}

/** The one in the air */
function flyer(pen: Pen, box: Box, color: string, second: string) {
  for (const s of [-1, 1]) scribble(pen, box, second, [[s * 0.06, -0.06], [s * 0.3, -0.26], [s * 0.6, -0.12], [s * 0.42, 0], [s * 0.3, 0.1], [s * 0.16, 0.02], [s * 0.06, 0.12]], s * 0.5, 0.4);
  scribble(pen, box, color, [[0, -0.16], [0.1, 0], [0, 0.24], [-0.1, 0]], 0.2, 0.7);
  scribble(pen, box, color, [[-0.1, -0.2], [0.04, -0.3], [0.3, -0.2], [0.04, -0.14]], 0.2, 0.2, box.wide * 0.8);
  wax(pen, box, color, along([-0.06, -0.25], [-0.2, -0.36]), box.wide);
  pen.disc(box.look.pale, 0.03, -0.23, 0.036);
  pen.disc(box.black, 0.036, -0.23, 0.02);
}

/** Someone rubbed it out and it comes back */
function rubbed(pen: Pen, box: Box, kind: number, color: string, wobble: number) {
  const { body, legs, eye, smile } = BEASTS[kind];
  const faint = lerpColor(box.paper, color, 0.32);
  scribble(pen, box, faint, body, -0.5 + wobble, wobble, box.wide * 1.1);
  const { ctx } = pen;
  ctx.save();
  ctx.setLineDash([0.07, 0.05]);
  pen.stroke(color, box.wide * 0.6, (c) => traceSmooth(c, body));
  for (const [x, long, lean] of legs) pen.line(color, box.wide * 0.7, [x, -long], [x + lean, 0]);
  ctx.restore();
  for (const [x, y, r] of [[-0.42, -0.36, 0.3], [-0.2, -0.5, 0.2]]) pen.stroke(box.paper, box.wide * 1.3, (c) => {
    for (let i = 0; i < 5; i++) c.lineTo(x + (i % 2 ? 0.13 : -0.13) * r * 3, y + i * r * 0.18);
  });
  pen.at(-0.48, -0.44, 1, (p) => {
    p.box(box.pink, -0.11, -0.06, 0.13, 0.12, 0.03, 0.014);
    p.box(box.look.pale, 0.0, -0.06, 0.13, 0.12, 0.02, 0.014);
  }, -0.5);
  for (const [x, y] of [[-0.6, -0.2], [-0.5, -0.16], [-0.64, -0.3], [-0.42, -0.2]]) pen.line(box.pink, 0.014, [x, y], [x + 0.03, y + 0.012]);
  pen.disc(box.look.pale, ...eye, 0.05);
  pen.disc(box.black, eye[0] + 0.008, eye[1], 0.027);
  pen.curve(box.black, 0.02, smile);
}

function sunInCorner(pen: Pen, box: Box, eaten: boolean) {
  const shape = eaten
    ? [[0, 0], [0.3, 0], [0.29, 0.1], [0.2, 0.1], [0.2, 0.19], [0.11, 0.18], [0.1, 0.28], [0, 0.3]] as Dot[]
    : [[0, 0], [0.3, 0], [0.26, 0.16], [0.16, 0.26], [0, 0.3]] as Dot[];
  scribble(pen, box, box.sun, shape, 0.8, 0.4);
  for (let i = 0; i < 6; i++) {
    const angle = 0.06 + i * 0.29;
    wax(pen, box, box.sun, along(polar(0.36, angle), polar(0.48 + (i % 2) * 0.06, angle + 0.04)), box.wide * 0.8, i);
  }
}

function house(pen: Pen, box: Box, wall: string, roof: string) {
  scribble(pen, box, wall, [[-0.16, 0], [-0.17, -0.26], [0.17, -0.27], [0.16, 0]], 0.1, 0.4);
  scribble(pen, box, roof, [[-0.24, -0.25], [0, -0.48], [0.24, -0.26]], -0.2, 0.8);
  wax(pen, box, box.black, along([-0.04, 0], [-0.04, -0.13], [0.05, -0.13], [0.05, 0]), box.wide * 0.6);
  wax(pen, box, box.black, (c) => c.rect(0.07, -0.2, 0.06, 0.06), box.wide * 0.4);
}

function star(pen: Pen, color: string, x: number, y: number, r: number, turn: number) {
  pen.poly(color, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.48 : r, (i / 10) * TAU - Math.PI / 2 + turn, x, y)), 0.016);
}

/** A crayon that points to (0, 0) from above right */
function crayon(pen: Pen, box: Box, color: string) {
  const dark = deep(box.look, color, 0.3);
  pen.poly(color, [[0, 0], [0.07, -0.045], [0.07, 0.045]], 0.016);
  pen.box(color, 0.07, -0.055, 0.38, 0.11, 0.012, 0.016);
  pen.flat(light(box.look, color, 0.4), 0.13, -0.055, 0.25, 0.11);
  for (const x of [0.15, 0.36]) pen.line(dark, 0.016, [x, -0.05], [x, 0.05]);
}

/** A child's hand with a crayon; the arm comes in from below right */
function hand(pen: Pen, box: Box, color: string, skin: string, sleeve: string) {
  pen.limb(skin, [[0.72, 0.42], [0.42, 0.14]], [0.075, 0.065]);
  pen.limb(sleeve, [[0.98, 0.62], [0.64, 0.35]], [0.13, 0.11]);
  pen.at(0, 0, 1, (p) => crayon(p, box, color), -0.18);
  for (const [x, y] of [[0.3, 0.05], [0.26, -0.01], [0.24, -0.07]]) pen.limb(skin, [[0.42, y * 0.6 + 0.06], [x, y - 0.04], [x - 0.06, y - 0.02]], [0.042, 0.036, 0.032]);
  pen.ball(skin, 0.4, 0.06, 0.1, 0.09);
  pen.limb(skin, [[0.38, 0.12], [0.25, 0.08]], [0.04, 0.034]);
}

// scheme-mode: semantic — bg for the desk, foregrounds for the crayons
export const crayonDinosaurClass: PatternGenerator = {
  name: 'crayon-dinosaur-class',
  displayName: 'Crayon Dinosaur Class',
  description:
    'The class has drawn dinosaurs in broad waxy crayon and they have begun to play: one has seven legs because it was fun, one is only a neck, a pink one eats the sun, a small one was rubbed out and comes back, and the teacher gives stars.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dinoSize = getParam(options, paramDefs, 'dinoSize');
    const strokes = getParam(options, paramDefs, 'strokes');
    const playground = getParam(options, paramDefs, 'playground');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 88);
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const kindOf = dealer(forkRand(rand), BEASTS.length + 3);
    const [sheetAt, dinoAt, deskAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const paper = lerpColor(pale, near(look, 44, 0.8), 0.08);
    const waxes = look.brights.map((color) => toned(look, color, single ? 0.4 : 0.5));
    const box: Box = {
      look,
      paper,
      black: lerpColor(ink, pale, 0.06),
      waxes,
      sun: single ? toned(look, look.brights[0], 0.62) : near(look, 46, 0.68),
      grass: near(look, 125, 0.5),
      sky: near(look, 205, 0.6),
      pink: single ? toned(look, look.brights[0], 0.5) : lerpColor(near(look, 345, 0.6), pale, 0.18),
      wide: 0.062 * strokes,
    };
    const desk = night ? bg : lerpColor(near(look, 200, 0.5), look.brights[Math.floor(hueRoll * look.brights.length)], 0.4);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [stepX, stepY] = [1.4, 1.14];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];
    pen.flat(desk, -halfW, -halfH, halfW * 2, halfH * 2);

    const places = span(-halfH, halfH, stepY, offY).flatMap((row) => span(-halfW, halfW, stepX, offX, 2).map((col) => {
      const [dx, dy, turn] = rolls(sheetAt(col, row), 3);
      return { col, row, x: offX + (col + wrap(row, 2) * 0.5 + (dx - 0.5) * 0.1) * stepX, y: offY + (row + (dy - 0.5) * 0.12) * stepY, turn: (turn - 0.5) * 0.2 };
    })).filter(({ x, y }) => Math.abs(x) < halfW + 1 && Math.abs(y) < halfH + 1);

    // The sheets first, with everything that stays on them
    for (const { col, row, x, y, turn } of places) {
      const own = dinoAt(col, row, 1);
      const [skyRoll, houseRoll, flower, tint] = rolls(own, 4);
      const kind = kindOf(col + row * 4);
      pen.at(x, y, 1, (p) => {
        p.flat(withAlpha(ink, 0.3), -0.59, -0.42, 1.24, 0.94, 0.01);
        const sheet = (c: Ctx) => c.rect(-0.62, -0.47, 1.24, 0.94);
        p.form(paper, sheet, 0.012, deep(look, paper, 0.35));
        p.clip(sheet, () => {
          const side = kind !== 8 && tint < 0.5 ? -1 : 1;
          p.at(-0.62 * side, -0.47, 1, (q) => sunInCorner(q, box, kind === 8), 0, side < 0);
          const { ctx: c2 } = p;
          c2.save();
          c2.scale(side, 1);
          if (skyRoll < 0.55) for (const dy of [0, 0.07]) wax(p, box, box.sky, along([-0.02, -0.4 + dy], [0.2, -0.36 + dy], [0.4, -0.41 + dy], [0.6, -0.37 + dy]), box.wide * 0.9, dy);
          else if (skyRoll < 0.8) for (let i = 0; i < 4; i++) wax(p, box, waxes[wrap(i + col, waxes.length)], (c) => c.arc(0.3, 0.3, 0.5 + i * box.wide * 0.95, -Math.PI, 0), box.wide, i);
          c2.restore();
          for (const s of [0, 1]) wax(p, box, box.grass, (c) => {
            for (let i = 0; i < 24; i++) c.lineTo(-0.62 + i * 0.056 + s * 0.02, i % 2 ? 0.47 : 0.33 + ((i * 7 + s * 3) % 5) * 0.012);
          }, box.wide * 0.85, s);
          if (houseRoll < playground * 0.5) p.at(houseRoll < playground * 0.25 ? -0.42 : 0.42, 0.34, 0.86, (q) => house(q, box, waxes[wrap(col + row, waxes.length)], waxes[wrap(col + row + 2, waxes.length)]));
          if (flower < playground) for (const [fx, i] of [[-0.5, 0], [0.52, 1]]) {
            wax(p, box, box.grass, along([fx, 0.38], [fx + 0.01, 0.2]), box.wide * 0.55);
            for (let k = 0; k < 5; k++) wax(p, box, waxes[wrap(Math.floor(tint * 9) + i, waxes.length)], along(polar(0.03, k * 1.257, fx, 0.19), polar(0.055, k * 1.257, fx, 0.19)), box.wide * 0.8, k);
          }
        });
      }, turn);
    }
    // The dinosaurs do not care where the sheet ends
    for (const { col, row, x, y, turn } of places) {
      const own = dinoAt(col, row);
      const [tint, other, wobble, flip, play, extra, mini] = rolls(own, 7);
      const from = Math.floor(tint * waxes.length);
      const color = distinct(paper, [waxes[from], ...waxes, ink], 70);
      const second = distinct(color, [waxes[wrap(from + 1 + Math.floor(other * 2), waxes.length)], ...waxes, box.black], 70);
      const kind = kindOf(col + row * 4);
      pen.at(x, y, 1, (p) => {
        const size = dinoSize * 0.95;
        const mirror = flip < 0.5 && kind !== 8;
        if (kind === 8) {
          // The pink one has the sun in its mouth
          p.at(0.12, 0.44, size * 1.08, (q) => {
            dinosaur(q, box, 1, box.pink, second, wobble);
            scribble(q, box, box.sun, [[0.42, -0.82], [0.62, -0.84], [0.62, -0.7], [0.46, -0.7]], 0.4, 0.2, box.wide * 0.8);
          }, -0.05, true);
        } else if (kind < BEASTS.length) p.at(0, 0.42, size * (kind === 5 ? 1 : 1.06), (q) => dinosaur(q, box, kind, color, second, wobble), (wobble - 0.5) * 0.14, mirror);
        else if (kind === BEASTS.length) p.at(0, -0.02, size * 1.05, (q) => flyer(q, box, color, second), (wobble - 0.5) * 0.4, mirror);
        else if (kind === BEASTS.length + 1) p.at(0.05, 0.4, size, (q) => rubbed(q, box, Math.floor(other * 3), color, wobble), 0, mirror);
        else {
          // Two of them skip with a rope
          for (const s of [-1, 1]) p.at(s * 0.44, 0.42, size * 0.62, (q) => dinosaur(q, box, s < 0 ? 9 : 1, s < 0 ? color : second, s < 0 ? second : color, wobble), 0, s > 0);
          p.at(0, 0.12, size * 0.56, (q) => dinosaur(q, box, 8, waxes[wrap(from + 2, waxes.length)], color, wobble), -0.12);
          wax(p, box, box.black, along([-0.24, 0.18], [-0.16, 0.4], [0.12, 0.5], [0.26, 0.24]), box.wide * 0.6);
        }
        // Balls, small ones and stars
        if (play < playground * 0.4 && kind !== BEASTS.length + 2) {
          const [bx, by] = [mirror ? -0.52 : 0.52, 0.3];
          scribble(p, box, second, Array.from({ length: 8 }, (_, i) => polar(0.11, (i / 8) * TAU, bx, by)), 0.4, 0.4, box.wide * 0.8);
          for (const [a, b] of [[-0.09, 0], [0, 0.09]]) wax(p, box, lerpColor(paper, second, 0.1), along([bx + a, by + a * 0.5 - 0.05], [bx + a + 0.05, by], [bx + b - 0.02, by + b * 0.4 + 0.06]), box.wide * 0.5);
        } else if (play < playground * 0.75) p.at(mirror ? 0.5 : -0.5, 0.5, 0.42, (q) => dinosaur(q, box, Math.floor(mini * BEASTS.length), second, color, other), 0, mirror);
        if (extra < playground * 0.55) star(p, single ? toned(look, look.brights[0], 0.66) : near(look, 45, 0.72), 0.5, -0.36, 0.13, wobble * 0.6);
      }, turn);
    }
    // Hands and crayons on top
    for (const { col, row, x, y } of places) {
      const [there, tint, skin, where, turn] = rolls(deskAt(col, row), 5);
      if (there > playground * 0.62) continue;
      const color = pick(waxes, tint);
      const at: Dot = [x + stepX / 2 + (where - 0.5) * 0.16, y + (turn - 0.5) * 0.3];
      if (there < playground * 0.24) pen.at(at[0] - 0.24, at[1], 1, (p) => {
        wax(p, box, color, along([-0.2, 0.06], [-0.13, -0.04], [-0.08, 0.05], [0, 0]), box.wide);
        hand(p, box, color, pick(look.skins, skin), distinct(paper, [waxes[wrap(Math.floor(tint * 9) + 2, waxes.length)], ink], 60));
      });
      else pen.at(at[0], at[1], 0.95, (p) => crayon(p, box, color), turn * TAU);
    }
    ctx.restore();
  },
};
