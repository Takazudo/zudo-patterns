import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  nearestHue,
  pictureTest,
  tossLayout,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'foldSize', label: 'Fold Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'papers', label: 'Papers (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'opened', label: 'Opened', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const spoke = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws shapes in local units and knows how large a pixel is there, so no line gets thinner than that. */
class Pen {
  readonly ctx: Ctx;
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.7);
  }
  fill(points: readonly Pt[], color: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.fill();
  }
  line(points: readonly Pt[], color: string, wide: number, closed = false) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    trace(this.ctx, points, closed);
    this.ctx.stroke();
  }
  /** A filled shape with an outline around it. */
  form(points: readonly Pt[], color: string, edge = this.edge) {
    this.line(points, edge, this.rim * 2, true);
    this.fill(points, color);
  }
  oval(x: number, y: number, rx: number, ry: number, turn: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, Math.max(rx, this.fine * 0.5), Math.max(ry, this.fine * 0.5), turn, 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.oval(x, y, r, r, 0, color, edge);
  }
  ring(x: number, y: number, r: number, color: string, wide: number, from = 0, to = TAU) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, from, to);
    this.ctx.stroke();
  }
  /** Draw in a moved, scaled and turned frame. */
  in(x: number, y: number, sx: number, sy: number, turn: number, draw: (pen: Pen) => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    if (turn) this.ctx.rotate(turn);
    this.ctx.scale(sx, sy);
    draw(new Pen(this.ctx, this.fine / Math.abs(sy), this.edge, this.rim / Math.abs(sy)));
    this.ctx.restore();
  }
  clip(points: readonly Pt[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];

const starOf = (n: number, inner: number, r: number, turn = -Math.PI / 2): Pt[] =>
  Array.from({ length: n * 2 }, (_, i): Pt => [...spoke(turn + (i / (n * 2)) * TAU, i % 2 ? r * inner : r), 1]);

interface Tones {
  night: boolean;
  pale: string;
  ink: string;
  /** Colours with a hue of their own, or tints when the palette has a single one. */
  strong: string[];
  /** The palette colour nearest to a hue. `tint` is used instead when there is only one colour. */
  hue: (degrees: number, tint: number, without?: readonly string[]) => string;
}

function readTones(bg: string, fgColors: readonly string[]): Tones {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
  let [pale, ink] = [tones[0], tones[tones.length - 1]];
  if (contrastRatio(pale, ink) < 4) {
    if (night) pale = lerpColor(pale, '#ffffff', 0.8);
    else ink = lerpColor(ink, '#000000', 0.8);
  }
  const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
  const single = middle.length < 2;
  const base = lerpColor(middle[0] ?? ink, ink, 0.3);
  return {
    night,
    pale,
    ink,
    strong: single ? [0, 0.42, 0.66, 0.2, 0.54].map((t) => lerpColor(base, pale, t)) : middle,
    hue: (degrees, tint, without = []) => {
      if (single) return lerpColor(base, pale, tint);
      return nearestHue(without.reduce<string[]>((list, color) => withoutColor(list, color), middle), degrees);
    },
  };
}

// ── Papers: each fills the square from 0 to 1 ──

type Paint = (p: Pen, a: string, b: string, c: string) => void;
/** Places of a grid that reaches a little over the square; odd rows are shifted by half a step. */
const grid = (n: number): [number, number, number][] =>
  Array.from({ length: (n + 1) * (n + 2) }, (_, i) => {
    const [row, col] = [Math.floor(i / (n + 2)), i % (n + 2)];
    return [(col - (row & 1) * 0.5) / n, (row + 0.5) / n, row * 7 + col * 3];
  });
const heart: Pt[] = [[0, -0.42, 1], [0.42, -0.86], [0.92, -0.44], [0.58, 0.28], [0, 0.88, 1], [-0.58, 0.28], [-0.92, -0.44], [-0.42, -0.86]];
const blossom = (n: number, r: number): Pt[] =>
  Array.from({ length: n * 3 }, (_, i): Pt => spoke(((Math.floor(i / 3) + [-0.24, 0.24, 0.5][i % 3]) / n) * TAU - Math.PI / 2, i % 3 === 2 ? r * 0.42 : r));
const scaled = (points: readonly Pt[], x: number, y: number, s: number): Pt[] => points.map(([px, py, sharp]): Pt => [x + px * s, y + py * s, sharp]);

const PAPERS: Paint[] = [
  // Dots
  (p, _a, b) => {
    for (const [x, y] of grid(4)) p.disc(x, y, 0.072, b);
  },
  // Stripes
  (p, _a, b, c) => {
    for (let i = 0; i < 5; i++) {
      p.fill(box(i / 5, 0, (i + 0.5) / 5, 1), b);
      p.fill(box((i + 0.7) / 5, 0, (i + 0.8) / 5, 1), c);
    }
  },
  // Gingham
  (p, _a, b) => {
    for (let i = 0; i < 4; i++) {
      p.fill(box((i + 0.25) / 4, 0, (i + 0.75) / 4, 1), withAlpha(b, 0.55));
      p.fill(box(0, (i + 0.25) / 4, 1, (i + 0.75) / 4), withAlpha(b, 0.55));
    }
  },
  // Stars
  (p, _a, b, c) => {
    for (const [x, y, k] of grid(3)) p.fill(starOf(5, 0.45, 0.13, k), k % 2 ? c : b);
  },
  // Bunting of small triangles
  (p, _a, b, c) => {
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) p.fill([[i / 4, j / 4, 1], [(i + 1) / 4, j / 4, 1], [(i + 0.5) / 4, (j + 0.86) / 4, 1]], (i + j) % 3 ? b : c);
  },
  // Wave scales
  (p, a, b, c) => {
    for (let j = 0; j < 7; j++) {
      for (let i = 0; i < 5; i++) {
        const [x, y] = [(i + (j & 1) * 0.5) / 4, (j + 1) / 6];
        for (const [r, color] of [[0.135, b], [0.098, a], [0.062, c]] as const) p.disc(x, y, r, color);
      }
    }
  },
  // Blossoms
  (p, _a, b, c) => {
    for (const [x, y] of grid(3)) {
      p.fill(scaled(blossom(5, 1), x, y, 0.13), b);
      p.disc(x, y, 0.035, c);
    }
  },
  // Harlequin
  (p, _a, b, c) => {
    for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) p.fill([[(i + 0.5) / 4, j / 3, 1], [(i + 1) / 4, (j + 0.5) / 3, 1], [(i + 0.5) / 4, (j + 1) / 3, 1], [i / 4, (j + 0.5) / 3, 1]], (i + j) % 2 ? c : b);
  },
  // Sprinkles
  (p, _a, b, c) => {
    for (const [x, y, k] of grid(5)) p.line([[x + 0.035 * Math.cos(k), y + 0.035 * Math.sin(k)], [x - 0.035 * Math.cos(k), y - 0.035 * Math.sin(k)]], k % 3 ? b : c, 0.034);
  },
  // Hearts
  (p, _a, b, c) => {
    for (const [x, y, k] of grid(3)) p.fill(scaled(heart, x, y, 0.09), k % 3 ? b : c);
  },
  // Zigzag
  (p, _a, b, c) => {
    for (let j = 0; j < 5; j++) p.line(Array.from({ length: 9 }, (_, i): Pt => [i / 8, (j + 0.3 + (i & 1) * 0.55) / 5, 1]), j % 2 ? c : b, 0.062);
  },
  // Leaves
  (p, _a, b, c) => {
    for (const [x, y, k] of grid(4)) {
      const s = k % 2 ? 1 : -1;
      p.fill([[x - 0.07 * s, y + 0.07, 1], [x - 0.05 * s, y - 0.03], [x + 0.07 * s, y - 0.07, 1], [x + 0.05 * s, y + 0.03]], k % 3 ? b : c);
    }
  },
  // Tartan
  (p, _a, b, c) => {
    for (const [at, wide, color] of [[0.16, 0.2, b], [0.42, 0.05, c], [0.66, 0.2, b], [0.92, 0.05, c]] as const) {
      p.fill(box(at - wide / 2, 0, at + wide / 2, 1), withAlpha(color, 0.6));
      p.fill(box(0, at - wide / 2, 1, at + wide / 2), withAlpha(color, 0.6));
    }
  },
  // Rings
  (p, a, b, c) => {
    for (const [x, y, k] of grid(3)) {
      p.disc(x, y, 0.13, k % 2 ? b : c);
      p.disc(x, y, 0.085, a);
      p.disc(x, y, 0.045, k % 2 ? c : b);
    }
  },
];

// ── Tiny pictures in a circle of radius 1, top up ──

type Icon = (p: Pen, a: string, b: string, line: string) => void;
const ICONS: Icon[] = [
  // Star
  (p, a, _b, line) => {
    p.fill(starOf(5, 0.5, 1), a);
    for (const s of [-1, 1]) p.disc(s * 0.2, 0.02, 0.07, line);
    p.line([[-0.14, 0.2], [0, 0.28], [0.14, 0.2]], line, 0.07);
  },
  // Moon
  (p, a, b) => {
    p.fill([[0.3, -0.95, 1], [-0.55, -0.7], [-0.88, 0.05], [-0.5, 0.75], [0.3, 0.92], [0.78, 0.62, 1], [0.1, 0.42], [-0.12, -0.1], [0.02, -0.6]], a);
    p.fill(starOf(4, 0.35, 0.34), b);
    p.in(0.52, -0.2, 1, 1, 0, (q) => q.fill(starOf(4, 0.35, 0.36), b));
  },
  // Heart
  (p, a, b) => {
    p.fill(heart, a);
    p.line([[-0.62, -0.3], [-0.5, -0.56], [-0.32, -0.62]], b, 0.13);
  },
  // Fish
  (p, a, b, line) => {
    p.fill([[0.95, 0.05], [0.35, -0.5], [-0.3, -0.3], [-0.52, -0.05, 1], [-0.98, -0.52, 1], [-0.86, 0], [-0.98, 0.52, 1], [-0.52, 0.08, 1], [-0.3, 0.36], [0.35, 0.52]], a);
    for (const x of [0.12, -0.2]) p.line([[x, -0.3], [x - 0.1, 0.02], [x, 0.34]], b, 0.12);
    p.disc(0.56, -0.08, 0.1, line);
  },
  // Flower
  (p, a, b, line) => {
    p.line([[0.05, 0.1], [0, 0.55], [0.05, 1]], line, 0.13);
    p.fill([[0.03, 0.85, 1], [0.3, 0.45], [0.72, 0.42, 1], [0.45, 0.8]], line);
    p.fill(scaled(blossom(5, 1), 0, -0.25, 0.72), a);
    p.disc(0, -0.25, 0.25, b);
  },
  // Cat
  (p, a, b, line) => {
    p.fill([[-0.82, -0.88, 1], [-0.3, -0.52], [0.3, -0.52], [0.82, -0.88, 1], [0.88, 0.1], [0.5, 0.7], [0, 0.82], [-0.5, 0.7], [-0.88, 0.1]], a);
    for (const s of [-1, 1]) {
      p.oval(s * 0.36, 0, 0.13, 0.17, 0, line);
      p.line([[s * 0.46, 0.34], [s * 0.95, 0.26]], line, 0.06);
    }
    p.fill([[-0.13, 0.24, 1], [0.13, 0.24, 1], [0, 0.4, 1]], b);
  },
  // Cherries
  (p, a, b, line) => {
    p.line([[-0.42, 0.4], [-0.2, -0.3], [0.25, -0.85]], line, 0.1);
    p.line([[0.5, 0.3], [0.42, -0.35], [0.25, -0.85]], line, 0.1);
    p.fill([[0.25, -0.85, 1], [-0.2, -0.98], [-0.6, -0.72, 1], [-0.15, -0.6]], b);
    p.disc(-0.42, 0.48, 0.42, a);
    p.disc(0.5, 0.4, 0.42, a);
    p.disc(-0.56, 0.34, 0.1, b);
    p.disc(0.36, 0.26, 0.1, b);
  },
  // Boat
  (p, a, b, line) => {
    p.line([[0, 0.4], [0, -0.95]], line, 0.09);
    p.fill([[0.1, -0.85, 1], [0.72, 0.18, 1], [0.1, 0.18, 1]], b);
    p.fill([[-0.1, -0.6, 1], [-0.1, 0.18, 1], [-0.58, 0.18, 1]], b);
    p.fill([[-0.9, 0.34, 1], [0.92, 0.34, 1], [0.52, 0.84], [-0.52, 0.84]], a);
  },
  // Mushroom
  (p, a, b) => {
    p.fill([[-0.28, 0.05, 1], [0.28, 0.05, 1], [0.38, 0.85], [-0.38, 0.85]], b);
    p.fill([[-0.95, 0.12, 1], [-0.72, -0.6], [0, -0.92], [0.72, -0.6], [0.95, 0.12, 1], [0, 0.2]], a);
    for (const [x, y, r] of [[-0.42, -0.25, 0.15], [0.12, -0.55, 0.14], [0.5, -0.15, 0.12]]) p.disc(x, y, r, b);
  },
  // Sun
  (p, a, _b, line) => {
    for (let i = 0; i < 8; i++) p.line([spoke((i / 8) * TAU, 0.68), spoke((i / 8) * TAU, 0.98)], a, 0.15);
    p.disc(0, 0, 0.54, a);
    for (const s of [-1, 1]) p.disc(s * 0.19, -0.06, 0.07, line);
    p.line([[-0.2, 0.16], [0, 0.26], [0.2, 0.16]], line, 0.07);
  },
  // Crown
  (p, a, b) => {
    p.fill([[-0.8, 0.6, 1], [-0.95, -0.42, 1], [-0.42, 0.02, 1], [0, -0.72, 1], [0.42, 0.02, 1], [0.95, -0.42, 1], [0.8, 0.6, 1]], a);
    for (const x of [-0.42, 0, 0.42]) p.disc(x, 0.34, 0.1, b);
    for (const [x, y] of [[-0.95, -0.5], [0, -0.82], [0.95, -0.5]]) p.disc(x, y, 0.11, a);
  },
  // Bird
  (p, a, b, line) => {
    p.fill([[-0.95, 0.3, 1], [-0.4, 0.1], [-0.02, -0.44], [0.4, -0.66], [0.72, -0.4], [0.98, -0.3, 1], [0.68, -0.14], [0.46, 0.42], [-0.12, 0.6]], a);
    p.fill([[-0.36, 0.18, 1], [0, -0.1], [0.26, 0.08], [0, 0.4]], b);
    p.disc(0.48, -0.38, 0.08, line);
    for (const x of [-0.02, 0.24]) p.line([[x, 0.54], [x + 0.04, 0.88]], line, 0.07);
  },
  // Rain cloud
  (p, a, b) => {
    for (const x of [-0.4, 0.02, 0.44]) p.fill([[x + 0.08, 0.32, 1], [x + 0.13, 0.68], [x, 0.86], [x - 0.12, 0.68]], b);
    p.fill([[-0.8, 0.18], [-0.86, -0.22], [-0.46, -0.32], [-0.2, -0.78], [0.3, -0.66], [0.46, -0.3], [0.88, -0.2], [0.8, 0.18]], a);
  },
  // Snail
  (p, a, b, line) => {
    p.fill([[-0.95, 0.72, 1], [-0.3, 0.42], [0.46, 0.38], [0.6, -0.2], [0.82, -0.3], [0.96, -0.05], [0.8, 0.62], [0.5, 0.74]], b);
    p.disc(-0.12, 0.02, 0.58, a);
    p.line([[-0.12, 0.05], [0.04, -0.06], [-0.08, -0.24], [-0.36, -0.08], [-0.26, 0.28], [0.12, 0.28], [0.3, -0.04]], line, 0.09);
    p.line([[0.76, -0.24], [0.68, -0.6]], line, 0.06);
    p.line([[0.86, -0.22], [0.94, -0.56]], line, 0.06);
  },
];

// ── Folding in space ──

type Vec = readonly [number, number, number];
const less = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const between = (a: Vec, b: Vec, t: number): Vec => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
/** Where the light comes from: upper left, in front. */
const LIGHT: Vec = [-0.52, -0.5, 0.69];

/** One side of a paper. */
interface Side {
  ground: string;
  /** Paints in the square from 0 to 1. */
  paint?: (p: Pen) => void;
}
interface Facet {
  at: [Vec, Vec, Vec];
  /** The same corners on the flat paper, from 0 to 1. */
  map: [Pt, Pt, Pt];
  front: Side;
  back: Side;
  /** A picture that stands in the middle of the front. */
  icon?: (p: Pen) => void;
  /** Lifts a facet over another one that lies in the same plane. */
  over?: number;
}
interface Look {
  ink: string;
  pale: string;
  shade: string;
}

/** Turns the paper by `yaw` and looks at it from in front, `tilt` away from straight above. */
class View {
  private cos: number;
  private sin: number;
  private down: number;
  private up: number;
  constructor(yaw: number, tilt: number) {
    [this.cos, this.sin, this.down, this.up] = [Math.cos(yaw), Math.sin(yaw), Math.cos(tilt), Math.sin(tilt)];
  }
  turn([x, y, z]: Vec): Vec {
    return [x * this.cos - y * this.sin, x * this.sin + y * this.cos, z];
  }
  flat(v: Vec): [number, number] {
    const [x, y, z] = this.turn(v);
    return [x, y * this.down - z * this.up];
  }
  near(v: Vec): number {
    const [, y, z] = this.turn(v);
    return y * this.up + z * this.down;
  }
}

function drawFacets(p: Pen, view: View, facets: readonly Facet[], look: Look, floor: number) {
  const { ctx } = p;
  // The shadow on the table: every facet pushed away from the light
  ctx.fillStyle = look.shade;
  ctx.beginPath();
  for (const { at } of facets) {
    const cast = at.map((v) => {
      const [x, y] = view.flat([v[0], v[1], floor]);
      return [x + (v[2] - floor) * 0.42 + 0.05, y + (v[2] - floor) * 0.36 + 0.06] as const;
    });
    const turned = (cast[1][0] - cast[0][0]) * (cast[2][1] - cast[0][1]) - (cast[2][0] - cast[0][0]) * (cast[1][1] - cast[0][1]);
    const [a, b, c] = turned < 0 ? [cast[0], cast[2], cast[1]] : cast;
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.lineTo(c[0], c[1]);
    ctx.closePath();
  }
  ctx.fill();

  const order = facets
    .map((facet) => ({ facet, depth: (view.near(facet.at[0]) + view.near(facet.at[1]) + view.near(facet.at[2])) / 3 + (facet.over ?? 0) }))
    .sort((a, b) => a.depth - b.depth);
  for (const { facet } of order) {
    const [a, b, c] = facet.at.map((v) => view.flat(v));
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(area) < 0.004) continue;
    const outline: Pt[] = [[a[0], a[1], 1], [b[0], b[1], 1], [c[0], c[1], 1]];
    const side = area > 0 ? facet.front : facet.back;
    p.line(outline, side.ground, p.rim, true);
    p.fill(outline, side.ground);
    p.clip(outline, () => {
      if (side.paint) {
        // The paper's own square laid onto the facet
        const [m0, m1, m2] = facet.map;
        const det = (m1[0] - m0[0]) * (m2[1] - m0[1]) - (m2[0] - m0[0]) * (m1[1] - m0[1]);
        const axis = (k: 0 | 1) => {
          const [d1, d2] = [b[k] - a[k], c[k] - a[k]];
          const u = (d1 * (m2[1] - m0[1]) - d2 * (m1[1] - m0[1])) / det;
          const v = (d2 * (m1[0] - m0[0]) - d1 * (m2[0] - m0[0])) / det;
          return [u, v, a[k] - u * m0[0] - v * m0[1]];
        };
        const [[xu, xv, x0], [yu, yv, y0]] = [axis(0), axis(1)];
        ctx.save();
        ctx.transform(xu, yu, xv, yv, x0, y0);
        side.paint(new Pen(ctx, p.fine / Math.max(0.2, Math.sqrt(Math.abs(xu * yv - xv * yu))), p.edge, p.rim));
        ctx.restore();
      }
      if (side === facet.front && facet.icon) {
        // Pictures lie on the paper too, so they get flatter with it
        const [mx, my] = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
        const long = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - a[0], c[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1]));
        const s = Math.min(0.25, (Math.abs(area) / long) * 0.3);
        p.in(mx, my, s, s, 0, facet.icon);
      }
      const normal = cross(less(view.turn(facet.at[1]) as Vec, view.turn(facet.at[0])), less(view.turn(facet.at[2]), view.turn(facet.at[0])));
      const size = Math.hypot(...normal) * (area > 0 ? 1 : -1) || 1;
      const lit = (normal[0] * LIGHT[0] + normal[1] * LIGHT[1] + normal[2] * LIGHT[2]) / size;
      if (lit < 0.62) p.fill(outline, withAlpha(look.ink, clamp((0.62 - lit) * 0.42, 0, side.paint ? 0.4 : 0.24)));
      else p.fill(outline, withAlpha(look.pale, clamp((lit - 0.7) * 0.9, 0, 0.3)));
    });
    p.line(outline, p.edge, p.rim, true);
  }
}

interface Sheet {
  /** The patterned front. */
  face: Side;
  plain: Side;
  /** Two pale tints of the inside. */
  inside: [string, string];
  sticker: string[];
  icons: ((p: Pen) => void)[];
  accents: string[];
}

const CORNERS = [[1, -1], [1, 1], [-1, 1], [-1, -1]] as const;

/** The game on the fingers: four peaks around a mouth that is open by `mouth` along one axis, 0 is shut. */
function standingFacets(sheet: Sheet, mouth: number, along: boolean, stickers: number): Facet[] {
  const half = mix(0.6, 0.5, mouth);
  const gape = mix(0.03, 0.74, mouth);
  const top = Math.sqrt(Math.max(0.05, 1 - half * half - gape * gape));
  const deep = -Math.sqrt(1 - half * half);
  // The side valley is one paper edge away from the peak and from the middle.
  const [mx, mz] = [gape / 2, (top + deep) / 2];
  const span = Math.hypot(gape, top - deep);
  const push = Math.sqrt(Math.max(0, 1 - (span / 2) ** 2));
  const side: [number, number] = [mx + (push * (top - deep)) / span, mz - (push * gape) / span];
  const put = (x: number, y: number, z: number): Vec => (along ? [x, y, z] : [y, -x, z]);
  const middle = put(0, 0, deep);
  return CORNERS.flatMap(([sx, sy], q) => {
    const peak = put(sx * gape, sy * 0.02, top);
    const valley = put(sx * side[0], 0, side[1]);
    const gate = put(0, sy * half, 0);
    const mid = between(valley, gate, 0.5);
    const reach = Math.sqrt(Math.max(0.1, 1 - (Math.hypot(...less(valley, gate)) / 2) ** 2));
    const rawOut = put(sx * 0.72, sy * 0.78, -0.62 + 0.2 * mouth);
    const long = Math.hypot(...rawOut);
    const foot: Vec = [mid[0] + (rawOut[0] / long) * reach, mid[1] + (rawOut[1] / long) * reach, mid[2] + (rawOut[2] / long) * reach];
    const face: Side = {
      ground: sheet.face.ground,
      paint: (p) => {
        sheet.face.paint?.(p);
        if (stickers === 0) return;
        p.disc(0.57, 0.57, 0.24, sheet.inside[0]);
        if (stickers === 1) p.disc(0.57, 0.57, 0.185, sheet.sticker[q]);
        else if (stickers === 2) p.fill(scaled(starOf(5, 0.48, 1, Math.PI * 0.75), 0.57, 0.57, 0.2), sheet.sticker[q]);
        else p.fill(scaled(heart, 0, 0, 0.17).map(([x, y, sharp]): Pt => [0.57 + (x + y) * 0.707, 0.57 + (y - x) * 0.707, sharp]), sheet.sticker[q]);
      },
    };
    // Corners on the paper: the peak at 0,0 and the foot at 1,1
    const flip = sx * sy > 0;
    const facet = (corners: [Vec, Vec, Vec], map: [Pt, Pt, Pt], front: Side, icon?: (p: Pen) => void): Facet => ({ at: corners, map, front, back: sheet.plain, icon });
    const order = <T,>(a: T, b: T, c: T, turned: boolean): [T, T, T] => (turned ? [a, c, b] : [a, b, c]);
    return [
      facet(order(peak, valley, foot, !flip), order<Pt>([0, 0], [1, 0], [1, 1], !flip), face),
      facet(order(peak, gate, foot, flip), order<Pt>([0, 0], [0, 1], [1, 1], flip), face),
      facet(order(middle, valley, peak, !flip), order<Pt>([1, 1], [1, 0], [0, 0], !flip), { ground: sheet.inside[0] }, sheet.icons[q]),
      facet(order(middle, gate, peak, flip), order<Pt>([1, 1], [0, 1], [0, 0], flip), { ground: sheet.inside[q % 2] }, sheet.icons[q + 4]),
    ];
  });
}

/** Shut and flat: four square pockets whose free corners stand up a little. */
function shutFacets(sheet: Sheet, lifts: readonly number[], stickers: number): Facet[] {
  return CORNERS.flatMap(([sx, sy], q) => {
    const flip = sx * sy > 0;
    const order = <T,>(a: T, b: T, c: T): [T, T, T] => (flip ? [a, b, c] : [a, c, b]);
    const [corner, along, across]: Vec[] = [[sx, sy, 0], [sx, 0, 0], [0, sy, 0]];
    const lift = lifts[q] * 1.5;
    const reach = Math.SQRT1_2;
    const tip: Vec = [sx * (0.5 - reach * Math.SQRT1_2 * Math.cos(lift)), sy * (0.5 - reach * Math.SQRT1_2 * Math.cos(lift)), reach * Math.sin(lift) + 0.01];
    const face: Side = {
      ground: sheet.face.ground,
      paint: (p) => {
        sheet.face.paint?.(p);
        p.disc(0.42, 0.42, 0.22, sheet.inside[0]);
        if (stickers % 2) p.disc(0.42, 0.42, 0.17, sheet.sticker[q]);
        else p.fill(scaled(starOf(5, 0.48, 1, Math.PI * 0.75), 0.42, 0.42, 0.19), sheet.sticker[q]);
      },
    };
    const base: Side = { ground: lerpColor(sheet.inside[1], sheet.face.ground, 0.25) };
    return [
      { at: order(corner, across, along), map: order<Pt>([0, 0], [0, 1], [1, 0]), front: face, back: sheet.plain },
      { at: order(along, across, [0, 0, 0]), map: order<Pt>([1, 0], [0, 1], [1, 1]), front: base, back: base, over: -0.3 },
      { at: order(along, across, tip), map: order<Pt>([1, 0], [0, 1], [1, 1]), front: face, back: sheet.plain, over: 0.1 },
    ];
  });
}

/** The inside: eight triangles with pictures; a lifted flap shows the answer below it. */
function insideFacets(sheet: Sheet, lifts: readonly number[]): Facet[] {
  return [0, 1, 2, 3].flatMap((q) => {
    const turn = ([x, y, z]: Vec): Vec => [[x, y, z], [-y, x, z], [-x, -y, z], [y, -x, z]][q] as unknown as Vec;
    const [a, b, m]: Vec[] = [turn([-1, -1, 0]), turn([1, -1, 0]), turn([0, -1, 0])];
    const lift = lifts[q] * 2.5;
    const tip = turn([0, -1 + Math.cos(lift), Math.sin(lift) + 0.012]);
    const tints = sheet.inside;
    const under: Side = { ground: lerpColor(sheet.accents[q % sheet.accents.length], tints[0], 0.3) };
    return [
      { at: [a, b, turn([0, 0, 0])], map: [[0, 0], [1, 0], [0.5, 0.5]], front: under, back: under, icon: sheet.icons[(q * 3 + 1) % 8], over: -0.3 },
      { at: [a, m, tip], map: [[0, 0], [0.5, 0], [0.5, 0.5]], front: { ground: tints[0] }, back: sheet.face, icon: sheet.icons[q], over: 0.1 },
      { at: [m, b, tip], map: [[0.5, 0], [1, 0], [0.5, 0.5]], front: { ground: tints[1] }, back: sheet.face, icon: sheet.icons[q + 4], over: 0.1 },
    ];
  });
}

/** Half unfolded: the whole sheet with its creases, corners still turned over. */
function sheetFacets(sheet: Sheet, lifts: readonly number[]): Facet[] {
  const plain = sheet.plain;
  const bend = (x: number, y: number): Vec => {
    // Old creases leave hills and valleys behind.
    const hill = 0.2 * Math.max(0, 1 - Math.abs(x) - Math.abs(y));
    const axis = 0.24 * Math.min(Math.abs(x), Math.abs(y));
    return [x, y, hill + axis];
  };
  const facets: Facet[] = [];
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      const [x0, y0] = [i / 2 - 1, j / 2 - 1];
      const [cx, cy] = [x0 + 0.25, y0 + 0.25];
      const c = [bend(x0, y0), bend(x0 + 0.5, y0), bend(x0 + 0.5, y0 + 0.5), bend(x0, y0 + 0.5)];
      const map: Pt[] = [[i / 4, j / 4], [(i + 1) / 4, j / 4], [(i + 1) / 4, (j + 1) / 4], [i / 4, (j + 1) / 4]];
      const tris = cx * cy > 0 ? [[0, 1, 3], [1, 2, 3]] : [[0, 1, 2], [0, 2, 3]];
      for (const t of tris) {
        const [mx, my] = [(c[t[0]][0] + c[t[1]][0] + c[t[2]][0]) / 3, (c[t[0]][1] + c[t[1]][1] + c[t[2]][1]) / 3];
        // The outer corner triangles are the flaps below.
        if (Math.abs(mx) + Math.abs(my) > 1) continue;
        const n = facets.length;
        const inner = Math.abs(mx) + Math.abs(my) < 0.5;
        const ground = n % 2 ? sheet.inside[1] : sheet.inside[0];
        facets.push({ at: [c[t[0]], c[t[1]], c[t[2]]], map: [map[t[0]], map[t[1]], map[t[2]]], front: { ground }, back: sheet.face, icon: inner ? undefined : sheet.icons[n % 8] });
      }
    }
  }
  CORNERS.forEach(([sx, sy], q) => {
    const flip = sx * sy > 0;
    const angle = lifts[q] * Math.PI * 0.97;
    const far = Math.SQRT1_2 * Math.cos(angle);
    const tip: Vec = [sx * (0.5 + far * Math.SQRT1_2), sy * (0.5 + far * Math.SQRT1_2), Math.SQRT1_2 * Math.sin(angle) + 0.14 * lifts[q]];
    const at: [Vec, Vec, Vec] = flip ? [[sx, 0, 0.0], tip, [0, sy, 0.0]] : [[sx, 0, 0.0], [0, sy, 0.0], tip];
    const place = (v: Vec): Pt => [(v[0] + 1) / 2, (v[1] + 1) / 2];
    const map: [Pt, Pt, Pt] = flip ? [place(at[0]), [(sx + 1) / 2, (sy + 1) / 2], place(at[2])] : [place(at[0]), place(at[1]), [(sx + 1) / 2, (sy + 1) / 2]];
    facets.push({ at, map, front: plain, back: sheet.face, over: lifts[q] > 0.5 ? 0.5 : -0.05 });
  });
  return facets;
}

/** A finger along a path from its knuckle: `from` and `to` are half its width there and at the round tip. */
function fingerShape(path: readonly (readonly [number, number])[], from: number, to: number): Pt[] {
  const last = path.length - 1;
  const turn = path.map((_, i) => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const edge = (i: number, side: number): Pt => {
    const [dx, dy] = spoke(turn[i] + (side * Math.PI) / 2, mix(from, to, i / last));
    return [path[i][0] + dx, path[i][1] + dy];
  };
  const [x, y] = path[last];
  const tip = [-0.9, 0, 0.9].map((a): Pt => [x + spoke(turn[last] + a, to * 1.1)[0], y + spoke(turn[last] + a, to * 1.1)[1]]);
  return [...path.map((_, i) => edge(i, -1)), ...tip, ...path.map((_, i) => edge(last - i, 1))];
}

/** A hand seen from its back: first finger and thumb go into two pockets, three fingers curl behind. `side` -1 is the left hand. */
function drawHand(p: Pen, side: number, skin: string, sleeve: string, cuff: string, ink: string, pale: string, long: number) {
  const s = side;
  const shade = lerpColor(skin, ink, 0.2);
  const line = lerpColor(skin, ink, 0.62);
  const nail = lerpColor(skin, pale, 0.55);
  const at = (path: readonly (readonly [number, number])[]) => path.map(([x, y]) => [s * x, y] as const);
  const palm: Pt[] = at([[2.4, -0.4], [2.06, -0.54], [1.76, -0.74], [1.54, -0.68], [1.42, -0.5], [1.44, -0.2], [1.5, 0.06], [1.46, 0.3], [1.52, 0.6], [1.76, 0.6], [2.06, 0.42], [2.4, 0.33]]).map(([x, y]): Pt => [x, y]);
  p.line(palm, line, p.rim * 2, true);
  const curled: [(readonly [number, number])[], number, number][] = [
    [at([[1.92, -0.58], [1.88, -0.92], [1.76, -1.13], [1.57, -1.17]]), 0.1, 0.078],
    [at([[1.78, -0.54], [1.66, -0.86], [1.48, -1.03], [1.27, -1.02]]), 0.115, 0.088],
    [at([[1.64, -0.46], [1.46, -0.7], [1.27, -0.82], [1.07, -0.78]]), 0.12, 0.095],
  ];
  for (const [path, from, to] of curled) {
    p.form(fingerShape(path, from, to), lerpColor(skin, shade, 0.4), line);
    const [[x0, y0], [x1, y1]] = path.slice(-2);
    const a = Math.atan2(y1 - y0, x1 - x0);
    if (to > p.fine * 3) p.oval(x1 + Math.cos(a) * to * 0.3, y1 + Math.sin(a) * to * 0.3, to * 0.62, to * 0.5, a, nail, lerpColor(skin, line, 0.6));
  }
  const first = fingerShape(at([[1.6, -0.26], [1.32, -0.45], [1.02, -0.52], [0.66, -0.5]]), 0.17, 0.12);
  const thumb = fingerShape(at([[1.82, 0.24], [1.5, 0.5], [1.12, 0.59], [0.68, 0.42]]), 0.22, 0.125);
  p.form(first, skin, line);
  p.form(thumb, skin, line);
  p.fill(palm, skin);
  // Creases at the joints and between the knuckles
  for (const crease of [[[1.22, -0.58], [1.19, -0.47]], [[1.2, 0.53], [1.23, 0.65]], [[1.5, -0.6], [1.66, -0.46]], [[1.64, -0.7], [1.8, -0.56]], [[1.56, 0.02], [1.7, 0.12], [1.76, 0.24]]]) p.line(at(crease as [number, number][]).map(([x, y]): Pt => [x, y]), shade, 0.035);
  const end = 2.2 + long;
  p.form([[s * 2.28, -0.56, 1], [s * end, -0.72, 1], [s * end, 0.62, 1], [s * 2.28, 0.48, 1]], sleeve);
  for (let x = 2.66; x < end - 0.05; x += 0.26) p.fill(box(s * x, -0.6 - (x - 2.28) * 0.05, s * (x + 0.1), 0.5 + (x - 2.28) * 0.04), cuff);
  p.form([[s * 2.2, -0.6, 1], [s * 2.48, -0.63, 1], [s * 2.48, 0.54, 1], [s * 2.2, 0.51, 1]], cuff);
}

function drawPencil(p: Pen, color: string, look: Look, wood: string) {
  const dark = lerpColor(color, look.ink, 0.3);
  p.fill(box(-0.9, -0.02, 0.98, 0.22), look.shade);
  p.form([[-0.96, -0.12, 1], [0.6, -0.12, 1], [1, 0, 1], [0.6, 0.12, 1], [-0.96, 0.12, 1]], wood);
  p.fill([[-0.96, -0.12, 1], [0.58, -0.12, 1], [0.64, -0.07], [0.58, -0.03, 1], [0.64, 0.02], [0.58, 0.05, 1], [0.64, 0.09], [0.6, 0.12, 1], [-0.96, 0.12, 1]], color);
  p.fill(box(-0.96, 0.04, 0.58, 0.12), dark);
  p.fill(box(-0.96, -0.085, 0.58, -0.05), lerpColor(color, look.pale, 0.5));
  p.fill([[0.86, -0.045, 1], [1, 0, 1], [0.86, 0.045, 1]], dark);
  p.fill(box(-0.96, -0.12, -0.82, 0.12), lerpColor(look.pale, look.ink, 0.25));
}

function drawScissors(p: Pen, color: string, look: Look) {
  const steel = lerpColor(look.pale, look.ink, 0.22);
  const parts = (q: Pen, flat?: string) => {
    for (const s of [-1, 1]) {
      q.form([[0.0, s * 0.05, 1], [1.0, s * 0.24, 1], [0.3, s * -0.05], [-0.12, s * -0.1, 1], [-0.14, s * 0.02, 1]], flat ?? (s < 0 ? steel : lerpColor(steel, look.pale, 0.5)), flat ?? q.edge);
      q.line([[-0.1, s * -0.04], [-0.3, s * -0.12]], flat ?? q.edge, 0.13 + q.rim * 2);
      q.line([[-0.1, s * -0.04], [-0.3, s * -0.12]], flat ?? color, 0.13);
      q.in(-0.64, s * -0.27, 0.36, 0.23, s * 0.32, (r) => {
        r.ring(0, 0, 0.82, flat ?? r.edge, 0.36 + r.rim * 2);
        r.ring(0, 0, 0.82, flat ?? color, 0.36);
      });
    }
  };
  p.in(0.03, 0.08, 1, 1, 0, (q) => parts(q, look.shade));
  parts(p);
  p.disc(0.02, 0, 0.05, look.ink);
}

// scheme-mode: semantic — bg table with pale fold marks, papers and stickers from all foreground colours
export const fortuneTellerFolds: PatternGenerator = {
  name: 'fortune-teller-folds',
  displayName: 'Fortune Teller Folds',
  description:
    'Folded paper fortune tellers from the schoolyard, open, shut and half unfolded, in dotted, striped and flowered papers, with fingers in the pockets and tiny pictures under the flaps. Cootie catcher, paku paku, origami, childhood game.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const foldSize = getParam(options, paramDefs, 'foldSize');
    const papers = getParam(options, paramDefs, 'papers');
    const opened = getParam(options, paramDefs, 'opened');
    const granularity = getParam(options, paramDefs, 'granularity') / foldSize;
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.35);
    const table = night ? lerpColor(bg, pale, 0.07) : lerpColor(bg, strong[0], 0.13);
    const look: Look = { ink, pale: white, shade: withAlpha(ink, night ? 0.5 : 0.24) };
    const wood = lerpColor(hue(38, 0.6), white, 0.45);
    const skins = hasWarmth([bg, ...fgColors]) ? ['#f0c8a4', '#c98f63', '#8a5a3c', '#e2aa7f'] : [0.2, 0.36, 0.52, 0.28].map((t) => lerpColor(pale, ink, t));

    ctx.save();
    ctx.fillStyle = table;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, lerpColor(ink, bg, night ? 0 : 0.1), 0.0014);

    // ── The table: a large sheet that has been folded into diamonds ──
    const [shiftX, shiftY, paperRoll, stateRoll] = rolls(place(0), 4);
    const [dw, dh] = [0.36, 0.36];
    const [lit, dim] = [lerpColor(table, night ? pale : '#ffffff', night ? 0.03 : 0.2), lerpColor(table, night ? bg : ink, night ? 0.35 : 0.03)];
    for (let j = Math.floor(-halfY / dh - shiftY) - 1; j <= Math.ceil(halfY / dh); j++) {
      for (let i = Math.floor(-halfX / dw - shiftX) - 1; i <= Math.ceil(halfX / dw); i++) {
        const [x, y] = [(i + shiftX) * dw, (j + shiftY) * dh];
        pen.fill([[x, y, 1], [x + dw / 2, y + dh / 2, 1], [x, y + dh, 1]], lit);
        pen.fill([[x + dw, y, 1], [x + dw / 2, y + dh / 2, 1], [x, y, 1]], dim);
      }
    }

    // ── Things on the table ──
    const kinds = Math.max(2, Math.round(mix(1, PAPERS.length, papers)));
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.265, jitter: 0.07 },
        { radius: 0.155, jitter: 0.12 },
        { radius: 0.08, jitter: 0.15, fill: 0.9 },
        { radius: 0.024, jitter: 0.35, fill: clamp(unit / 420, 0.2, 0.7) },
      ],
    }).map((item) => ({ ...item, x: (item.x - width / 2) / unit, y: (item.y - height / 2) / unit, r: item.r / unit, own: rolls(item.rand, 24) }));

    for (const { x, y, r, tier, rotation, own } of [...items].reverse()) {
      if (!seen(x, y, r * 1.7)) continue;
      const main = pick(strong, own[0]);
      const others = withoutColor(strong, main);
      const second = pick(others, own[1]);
      const third = pick(withoutColor(others, second), own[2]);
      if (tier === 3) {
        // Scraps, stickers and stars
        const kind = Math.floor(own[3] * 4);
        pen.in(x, y, r, r, rotation, (p) => {
          const shape = kind === 0 ? starOf(5, 0.5, 1) : kind === 1 ? ([[-0.9, 0.7, 1], [0.9, 0.7, 1], [0, -0.9, 1]] as Pt[]) : kind === 2 ? ([[-0.8, 0, 1], [0, -0.8, 1], [0.8, 0, 1], [0, 0.8, 1]] as Pt[]) : undefined;
          if (!shape) {
            p.disc(0.1, 0.14, 0.7, look.shade);
            p.disc(0, 0, 0.7, main);
            return;
          }
          p.fill(shape.map(([a, b]): Pt => [a + 0.12, b + 0.16, 1]), look.shade);
          p.fill(shape, main);
          if (kind > 0) p.fill([shape[0], shape[1], [0, kind === 1 ? 0.2 : 0, 1]], lerpColor(main, ink, 0.2));
        });
        continue;
      }
      if (tier === 2 && own[4] < 0.42) {
        pen.in(x, y, r * 1.3, r * 1.3, rotation, (p) => (own[4] < 0.3 ? drawPencil(p, main, look, wood) : drawScissors(p, main, look)));
        continue;
      }

      const light = lerpColor(main, white, 0.86);
      const dark = own[5] < 0.55;
      const [a, b, c] = dark ? [main, contrastingColor(main, [light, white, ink], 1.7), contrastingColor(main, [third, light, white, ink], 1.5)] : [light, main, second];
      const paper = PAPERS[(Math.floor(own[6] * kinds) + Math.floor(paperRoll * PAPERS.length)) % PAPERS.length];
      const small = r / pen.fine < 26;
      const inside: [string, string] = [lerpColor(second, white, 0.88), lerpColor(third, white, 0.72)];
      const icons = Array.from({ length: 8 }, (_, i) => {
        const icon = ICONS[(Math.floor(own[7] * ICONS.length) + i * (1 + 2 * Math.floor(own[8] * 3))) % ICONS.length];
        const color = strong[(i + Math.floor(own[9] * strong.length)) % strong.length];
        const accent = strong[(i + 1 + Math.floor(own[9] * strong.length)) % strong.length];
        return (p: Pen) => (small ? p.disc(0, 0, 0.8, color) : icon(p, contrastingColor(inside[i % 2], [color, main, ink], 1.6), accent === color ? ink : accent, ink));
      });
      const spots = [0, 1, 2, 3].map((i) => contrastingColor(inside[0], [strong[(i + Math.floor(own[10] * 7)) % strong.length], main, ink], 1.5));
      const sheet: Sheet = {
        face: { ground: a, paint: (p) => paper(p, a, b, c) },
        plain: { ground: lerpColor(inside[0], main, 0.08) },
        inside,
        sticker: spots,
        icons,
        accents: strong,
      };
      const state = wrapIndex(Math.floor(x / 0.42) + 2 * Math.floor(y / 0.42) + Math.floor(stateRoll * 5), 5);
      const lifts = own.slice(11, 15).map((roll, i) => (roll < opened * 0.95 ? mix(0.25, 1, own[15 + i]) * mix(0.45, 1, opened) : 0.03 + 0.05 * roll));
      const standing = tier === 0 ? state !== 3 : state % 2 === 0;
      if (standing) {
        const mouth = own[19] < mix(0.15, 1, opened) ? mix(0.35, 1, opened) * mix(0.75, 1, own[20]) : 0;
        const hands = tier === 0 && state !== 1 && state !== 4;
        const yaw = hands ? (own[21] - 0.5) * 0.7 : (own[21] - 0.5) * 1.3;
        const s = r * (hands ? 0.6 : 0.74);
        const view = new View(yaw, 0.52);
        const facets = standingFacets(sheet, mouth, own[22] < 0.62, Math.floor(own[23] * 4));
        pen.in(x, y + s * 0.12, s, s, 0, (p) => {
          if (hands) {
            const skin = pick(skins, own[3]);
            const sleeve = contrastingColor(table, [second, third, main], 1.5);
            const cuff = contrastingColor(sleeve, [third, main, white], 1.5);
            p.in(0, 0.18, 1, 0.92, yaw, (q) => {
              q.in(0.1, 0.16, 1, 1, 0, (shadow) => {
                for (const side of [-1, 1]) shadow.fill([[side * 0.8, -0.7, 1], [side * 1.24, -1.06], [side * 1.66, -1.04], [side * 2.2, -0.6, 1], [side * 3.0, -0.7, 1], [side * 3.0, 0.6, 1], [side * 2.2, 0.5, 1], [side * 1.5, 0.8], [side * 0.8, 0.8, 1], [side * 0.8, 0.5, 1], [side * 1.46, 0.04], [side * 0.8, -0.4, 1]], look.shade);
              });
              for (const side of [-1, 1]) drawHand(q, side, skin, sleeve, cuff, ink, white, 0.8);
            });
          }
          drawFacets(p, view, facets, look, -0.85);
        });
      } else {
        const yaw = rotation;
        const view = new View(yaw, 0.3);
        const whole = own[22] < 0.36;
        const facets = whole ? sheetFacets(sheet, lifts.map((lift, i) => (i === Math.floor(own[23] * 4) ? 1 : i === Math.floor(own[23] * 4 + 1.5) % 4 ? 1 - lift * 0.2 : 0.62 + lift * 0.25))) : own[22] < 0.68 ? insideFacets(sheet, lifts) : shutFacets(sheet, lifts, Math.floor(own[23] * 4));
        const s = r * (whole ? 0.82 : 0.78);
        pen.in(x, y, s, s, 0, (p) => drawFacets(p, view, facets, look, -0.02));
      }
    }
    ctx.restore();
  },
};
