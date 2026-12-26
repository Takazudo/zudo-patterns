import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beetleSize', label: 'Beetle Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hatching', label: 'Hatching', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'curiosities', label: 'Curiosities', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Tone = (x: number, y: number) => number;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');
const SIDES = [-1, 1] as const;
/** The same number between 0 and 1 for the same place, for a needle that is held by hand */
const grit = (i: number, k: number) => {
  const value = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return value - Math.floor(value);
};

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Plates shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels. The backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

function through(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Outline along a path that is `wide[i]` thick at its points */
function strip(path: readonly Dot[], wide: readonly number[]): Dot[] {
  const sides = path.map(([x, y], i): [Dot, Dot] => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const by = wide[Math.min(i, wide.length - 1)] / 2 / (Math.hypot(dx, dy) || 1);
    return [[x - dy * by, y + dx * by], [x + dy * by, y - dx * by]];
  });
  return [...sides.map(([left]) => left), ...sides.map(([, right]) => right).reverse()];
}

const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Dot[] =>
  span(12).map((i) => {
    const [px, py] = polar(1, (i / 12) * TAU);
    return [x + px * rx * Math.cos(turn) - py * ry * Math.sin(turn), y + px * rx * Math.sin(turn) + py * ry * Math.cos(turn)];
  });
/** The right half given from top to bottom, and its mirror image */
const mirrored = (right: readonly Dot[]): Dot[] => [...right, ...right.map(([x, y]): Dot => [-x, y]).reverse()];
const flip = (points: readonly Dot[], side: number) => points.map(([x, y]): Dot => [x * side, y]);

/** Shadow on something round, with the light from the upper left */
const round = (x: number, y: number, rx: number, ry = rx, dark = 0.42): Tone => (px, py) => {
  const [nx, ny] = [(px - x) / rx, (py - y) / ry];
  return dark + (nx * 0.55 + ny * 0.6) * 0.6 + Math.max(0, nx * nx + ny * ny - 0.6) * 0.55;
};

// ── The needle ─────────

interface Style {
  ink: string;
  /** Bare paper in this plate */
  paper: string;
  /** Washes of watercolour */
  wash: string;
  wash2: string;
}

/** Draws with fine lines of one ink. Tone comes from lines that cross. */
class Needle {
  constructor(
    readonly ctx: Ctx,
    readonly style: Style,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    /** Distance of two lines in pixels */
    readonly pitch: number,
    /** 0 to 1: how much of the shadow is bitten */
    readonly bite: number,
  ) {}
  /** Width of a fine line */
  get fine() {
    return Math.max(0.85, this.pitch * 0.24) / this.pixel;
  }
  at(x: number, y: number, size: number, draw: (needle: Needle) => void, turn = 0, mirror = false) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Needle(ctx, this.style, this.pixel * size, this.pitch, this.bite));
    ctx.restore();
  }
  fill(color: string, ...shapes: (readonly Dot[])[]) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    for (const shape of shapes) through(this.ctx, shape);
    this.ctx.fill('nonzero');
  }
  dot(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  /** Lines, `heavy` times as wide as a fine one */
  lines(heavy: number, paths: readonly (readonly Dot[])[], color = this.style.ink, closed = false) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = this.fine * heavy;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const path of paths) through(ctx, path, closed);
    ctx.stroke();
  }
  clip(shape: readonly Dot[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    through(ctx, shape);
    ctx.clip();
    draw();
    ctx.restore();
  }
  /** Up to three layers of lines, each only where the tone is dark enough. `bow` bends them around the form. */
  shade(shape: readonly Dot[], tone: Tone, lie = 0.5, bow = 0, color = this.style.ink, bite = this.bite) {
    const { ctx } = this;
    const [xs, ys] = [shape.map(([x]) => x), shape.map(([, y]) => y)];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const [cx, cy, reach] = [(x0 + x1) / 2, (y0 + y1) / 2, Math.hypot(x1 - x0, y1 - y0) / 2];
    const gap = this.pitch / this.pixel;
    const step = gap * 1.7;
    this.clip(shape, () => {
      for (const [layer, [turn, least]] of ([[0, 0.14], [1.05, 0.45], [-0.8, 0.72]] as const).entries()) {
        const [ax, ay] = [Math.cos(lie + turn), Math.sin(lie + turn)];
        ctx.beginPath();
        for (let v = -Math.ceil((reach * (1 + Math.abs(bow))) / gap); v * gap <= reach * (1 + Math.abs(bow)); v++) {
          const shake = grit(v, layer + 3) - 0.5;
          let drawing = false;
          for (let u = -reach; u <= reach + step; u += step) {
            const w = v * gap + shake * gap * 0.35 + bow * (u * u) / reach;
            const [x, y] = [cx + ax * u - ay * w, cy + ay * u + ax * w];
            const wet = x >= x0 - step && x <= x1 + step && y >= y0 - step && y <= y1 + step && tone(x, y) * (0.45 + bite * 0.75) > least + shake * 0.12;
            if (wet && drawing) ctx.lineTo(x, y);
            else if (wet) ctx.moveTo(x, y);
            drawing = wet;
          }
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = this.fine * (layer ? 0.95 : 1.15);
        ctx.lineCap = 'butt';
        ctx.stroke();
      }
    });
  }
  /** Something light: paper, a wash that is not quite inside the lines, shadow lines, outline */
  form(shape: readonly Dot[], wash: string | null, tone: Tone | null, { lie = 0.5, bow = 0, line = 2.1 }: { lie?: number; bow?: number; line?: number } = {}) {
    this.fill(this.style.paper, shape);
    if (wash) {
      const off = 1.6 / this.pixel;
      this.fill(wash, shape.map(([x, y]): Dot => [x + off, y + off]));
    }
    if (tone) this.shade(shape, tone, lie, bow);
    this.lines(line, [shape], this.style.ink, true);
  }
  /** Something black, with light scratched into it */
  black(shape: readonly Dot[], light: string, shine: Tone | null, { lie = 0.5, bow = 0 }: { lie?: number; bow?: number } = {}) {
    this.fill(this.style.ink, shape);
    if (shine) this.shade(shape, shine, lie, bow, light, 0.75);
    this.lines(1.6, [shape], this.style.ink, true);
  }
}

// ── Parts of beetles. Seen from above the head is up, and the body lies between y = -1 and 1. ─────────

/** One leg from the body outwards: thigh, shin with thorns, foot with claws */
function leg(n: Needle, path: readonly Dot[], thick: number) {
  const { ink, paper } = n.style;
  const [a, b, c, d] = path;
  const thigh = strip([a, between(a, b, 0.55), b], [thick * 0.8, thick * 1.25, thick * 0.7]);
  const shin = strip([b, between(b, c, 0.6), c], [thick * 0.55, thick * 0.75, thick * 0.95]);
  n.fill(ink, thigh, shin);
  const [dx, dy] = [c[0] - b[0], c[1] - b[1]];
  const thorns = [0.35, 0.55, 0.75, 0.95].map((t): Dot[] => {
    const [x, y] = between(b, c, t);
    return [[x, y], [x + dx * 0.12 - dy * 0.16, y + dy * 0.12 + dx * 0.16]];
  });
  n.lines(1.4, thorns);
  const foot = span(5).map((i) => between(c, d, i / 4));
  for (const [i, joint] of foot.entries()) if (i) n.dot(ink, ...between(foot[i - 1], joint, 0.6), thick * 0.34, thick * 0.24, Math.atan2(d[1] - c[1], d[0] - c[0]));
  n.lines(1.2, [[c, d]]);
  const out = Math.atan2(d[1] - c[1], d[0] - c[0]);
  n.lines(1.3, SIDES.map((s): Dot[] => [d, polar(thick * 0.7, out + s * 0.5, ...d), polar(thick * 1, out + s * 0.2, ...d)]));
  // Light along the upper edge
  n.lines(1, [[between(a, b, 0.2), between(a, b, 0.8)], [between(b, c, 0.15), between(b, c, 0.8)]].map((line) => line.map(([x, y]): Dot => [x - thick * 0.16, y - thick * 0.2])), paper);
}

/** Three pairs of legs. `gait` moves them out of step. */
function sixLegs(n: Needle, gait = 0, thick = 0.075) {
  for (const s of SIDES) {
    const g = gait * s;
    leg(n, [[s * 0.26, -0.42], [s * 0.62, -0.6 + g * 0.1], [s * 0.78, -0.92 + g * 0.14], [s * 0.96, -1.06 + g * 0.14]], thick);
    leg(n, [[s * 0.32, -0.12], [s * 0.76, -0.1 - g * 0.12], [s * 1.0, 0.16 - g * 0.14], [s * 1.18, 0.24 - g * 0.14]], thick);
    leg(n, [[s * 0.28, 0.12], [s * 0.66, 0.36 + g * 0.08], [s * 0.76, 0.78 + g * 0.1], [s * 0.88, 0.98 + g * 0.1]], thick);
  }
}

const HEAD = mirrored([[0, -0.98], [0.12, -0.96], [0.2, -0.86], [0.22, -0.72], [0.18, -0.62], [0, -0.6]]);
const NECK = mirrored([[0, -0.68], [0.22, -0.68], [0.36, -0.56], [0.41, -0.4], [0.36, -0.27], [0, -0.24]]);
/** The right wing case */
const CASE: readonly Dot[] = [[0.012, -0.26], [0.2, -0.28], [0.4, -0.2], [0.5, 0.06], [0.5, 0.36], [0.4, 0.68], [0.2, 0.92], [0.012, 0.98]];

/** Feelers: `kind` 0 bent with a club, 1 long and jointed, 2 like a comb */
function feelers(n: Needle, kind: number, long = 1) {
  for (const s of SIDES) {
    const path: Dot[] = kind === 1 ? [[s * 0.14, -0.92], [s * 0.4, -1.3 * long], [s * 0.86, -1.24 * long], [s * 1.12, -0.86]] : [[s * 0.15, -0.9], [s * 0.34, -1.04], [s * 0.36, -1.2 * long], [s * 0.5, -1.32 * long]];
    n.lines(1.7, [path]);
    const [tip, before] = [path[3], path[2]];
    if (kind === 0) for (const i of span(3)) n.dot(n.style.ink, ...between(before, tip, 0.7 + i * 0.22), 0.045, 0.026, 0.8 * s);
    if (kind === 2) n.lines(1.4, span(6).map((i): Dot[] => {
      const root = between(before, tip, i / 5);
      return [root, [root[0] + s * 0.12, root[1] + 0.06]];
    }));
    if (kind === 1) for (const i of span(5)) n.dot(n.style.ink, ...between(path[1], path[2], i / 4), 0.018);
  }
}

function eyes(n: Needle, y = -0.8, x = 0.17, r = 0.055) {
  for (const s of SIDES) {
    n.dot(n.style.ink, s * x, y, r, r * 1.15);
    n.dot(n.style.paper, s * x - r * 0.3, y - r * 0.35, r * 0.28);
  }
}

/** Head, neck shield and wing cases of an ordinary body */
function plainBody(n: Needle, look: 'black' | 'washed', cases?: (side: number, shape: readonly Dot[]) => void) {
  const { wash, wash2, paper } = n.style;
  if (look === 'black') {
    n.black(HEAD, paper, (x, y) => 0.5 - (x + 0.1) * 2 - (y + 0.8) * 1.6);
    n.black(NECK, wash, (x, y) => 0.66 - Math.abs(x + 0.14) * 2.2 - (y + 0.48) * 1.5, { lie: 0, bow: 0.4 });
  } else {
    n.form(HEAD, wash2, round(0, -0.8, 0.22, 0.2, 0.62));
    n.form(NECK, wash2, round(-0.04, -0.46, 0.42, 0.24, 0.5), { lie: 0, bow: 0.4 });
  }
  for (const s of SIDES) {
    const shape = flip(CASE, s);
    if (cases) cases(s, shape);
    else if (look === 'black') n.black(shape, wash, (x, y) => (s < 0 ? 0.86 : 0.5) - Math.abs(x + (s < 0 ? 0.3 : -0.16)) * 3.2 - Math.abs(y - 0.1) * 0.5, { lie: Math.PI / 2, bow: s * 0.16 });
    else n.form(shape, wash, round(s * 0.2, 0.3, s < 0 ? 0.5 : 0.4, 0.72, s < 0 ? 0.3 : 0.52), { lie: 0, bow: 0.3 });
  }
  n.fill(n.style.ink, [[-0.09, -0.27], [0.09, -0.27], [0, -0.1]]);
  eyes(n);
}

const music = (n: Needle, x: number, y: number, size: number, two = false) => n.at(x, y, size, (note) => {
  note.dot(note.style.ink, 0, 0, 0.16, 0.12, -0.4);
  note.lines(2.2, [[[0.14, -0.04], [0.14, -0.7]]]);
  if (two) {
    note.dot(note.style.ink, 0.5, -0.08, 0.16, 0.12, -0.4);
    note.lines(2.2, [[[0.64, -0.12], [0.64, -0.78]]]);
    note.fill(note.style.ink, [[0.13, -0.72], [0.65, -0.8], [0.65, -0.66], [0.13, -0.58]]);
  } else note.lines(2.6, [[[0.14, -0.7], [0.34, -0.52], [0.32, -0.34]]]);
}, 0.1);

// ── The cabinet ─────────

interface Curio {
  /** Fits a plate that is wider than high */
  wide?: boolean;
  draw: (needle: Needle, own: readonly number[]) => void;
}

const gear = (n: Needle, x: number, y: number, r: number, teeth: number, wash: string) => {
  const rim = span(teeth * 4).map((i): Dot => polar(i % 4 < 2 ? r : r * 0.8, ((i + 0.5) / (teeth * 4)) * TAU, x, y));
  n.ctx.beginPath();
  for (const point of rim) n.ctx.lineTo(...point);
  n.ctx.closePath();
  n.ctx.fillStyle = n.style.paper;
  n.ctx.fill();
  n.ctx.fillStyle = wash;
  n.ctx.fill();
  n.ctx.lineWidth = n.fine * 1.6;
  n.ctx.strokeStyle = n.style.ink;
  n.ctx.stroke();
  n.shade(oval(x, y, r * 0.78), round(x, y, r * 0.9, r * 0.9, 0.36), 0.6);
  n.dot(n.style.ink, x, y, r * 0.22);
  n.dot(n.style.paper, x, y, r * 0.09);
};

const CURIOS: readonly Curio[] = [
  { // Wears its wings as a coat
    draw: (n) => {
      const { ink, paper, wash, wash2 } = n.style;
      for (const s of SIDES) {
        leg(n, [[s * 0.12, 0.42], [s * 0.2, 0.62], [s * 0.17, 0.86], [s * 0.36, 0.94]], 0.085);
        leg(n, [[s * 0.34, -0.28], [s * 0.72, -0.16], [s * 0.86, -0.5], [s * 0.94, -0.7]], 0.07);
      }
      // Belly with a watch chain
      const belly = mirrored([[0, -0.42], [0.22, -0.4], [0.3, -0.1], [0.28, 0.24], [0.16, 0.46], [0, 0.52]]);
      n.form(belly, wash2, round(-0.04, 0.0, 0.34, 0.5, 0.4), { lie: 0, bow: 0.3 });
      n.lines(1.5, span(5).map((i): Dot[] => [[-0.27 + i * 0.008, -0.22 + i * 0.13], [0, -0.17 + i * 0.13], [0.27 - i * 0.008, -0.22 + i * 0.13]]));
      for (const i of span(4)) n.dot(ink, 0, -0.24 + i * 0.13, 0.024);
      n.lines(1.5, [[[0.02, 0.02], [0.12, 0.1], [0.24, 0.02]]]);
      for (const s of SIDES) {
        const lining = flip([[0.1, -0.44], [0.24, -0.4], [0.36, 0.0], [0.44, 0.5], [0.3, 0.6], [0.24, 0.2], [0.18, -0.12]], s);
        n.black(lining, wash2, () => 0.3, { lie: 1.4 });
        const coat = flip([[0.14, -0.5], [0.34, -0.46], [0.5, -0.26], [0.58, 0.1], [0.62, 0.5], [0.5, 0.86], [0.36, 0.7], [0.36, 0.3], [0.28, -0.06], [0.16, -0.3]], s);
        n.form(coat, wash, round(s * 0.34 - 0.1, 0.1, 0.42, 0.8, s < 0 ? 0.42 : 0.6), { lie: 1.45, bow: s * -0.12 });
        n.form(flip([[0.04, -0.52], [0.26, -0.54], [0.34, -0.36], [0.2, -0.16], [0.18, -0.34]], s), wash, () => 0.7, { lie: -0.4 * s });
        for (const i of span(3)) n.form(oval(s * (0.34 + i * 0.02), 0.02 + i * 0.16, 0.03), null, null, { line: 1.4 });
        n.lines(1.6, [[[s * 0.42, 0.28], [s * 0.56, 0.24]]]);
      }
      n.form(oval(0, -0.68, 0.21, 0.2), wash2, round(0, -0.68, 0.22, 0.2, 0.5));
      for (const s of SIDES) n.lines(1.6, [[[s * 0.08, -0.84], [s * 0.24, -1.0], [s * 0.42, -0.94], [s * 0.46, -0.84]]]);
      // Bow tie and a very small hat
      n.black([[0, -0.47], [-0.15, -0.55], [-0.15, -0.39]], paper, null);
      n.black([[0, -0.47], [0.15, -0.55], [0.15, -0.39]], paper, null);
      n.black([[-0.16, -0.88], [0.16, -0.88], [0.17, -0.83], [-0.17, -0.83]], paper, null);
      n.black([[-0.1, -1.08], [0.1, -1.08], [0.1, -0.87], [-0.1, -0.87]], paper, (x) => 0.4 - (x + 0.05) * 7, { lie: 1.57 });
      for (const s of SIDES) {
        n.dot(ink, s * 0.08, -0.7, 0.03, 0.038);
        n.dot(paper, s * 0.08 - 0.01, -0.712, 0.009);
      }
      n.lines(1.4, [[[-0.06, -0.59], [0, -0.57], [0.06, -0.59]]]);
    },
  },
  { // Plays the horn on its head
    draw: (n) => {
      const { ink, paper, wash } = n.style;
      sixLegs(n, 0.6);
      plainBody(n, 'black');
      const coil = (r: number) => span(16).map((i): Dot => polar(r, Math.PI / 2 + (i / 15) * TAU * 1.02, -0.06, -1.2));
      const tube = (path: readonly Dot[], wide: number) => {
        n.lines((wide * n.pixel) / (n.fine * n.pixel) + 2.6, [path], ink);
        n.lines((wide * n.pixel) / (n.fine * n.pixel), [path], wash);
        n.lines(1.3, [path.map(([x, y]): Dot => [x - wide * 0.18, y - wide * 0.18])], paper);
      };
      tube([[0, -0.9], [0.03, -0.98], [-0.06, -0.93]], 0.05);
      tube(coil(0.27), 0.055);
      tube(coil(0.19), 0.045);
      const bell: Dot[] = [[0.12, -1.02], [0.36, -1.1], [0.62, -1.32], [0.78, -1.42], [0.86, -1.24], [0.88, -1.02], [0.8, -0.84], [0.6, -0.92], [0.36, -0.98], [0.14, -0.95]];
      n.form(bell, wash, (x, y) => 0.42 + (y + 1.08) * 1.6 + (x - 0.4) * 0.3, { lie: 1.2, bow: -0.2 });
      n.black(oval(0.83, -1.13, 0.07, 0.29, -0.06), wash, (x) => (x - 0.83) * 9);
      for (const i of span(3)) n.black(oval(-0.16 + i * 0.09, -1.2, 0.032), paper, null);
      music(n, 1.0, -0.62, 0.34, true);
      music(n, 1.12, -1.3, 0.28);
      music(n, -0.86, -1.24, 0.3);
    },
  },
  { // Is made of keys
    draw: (n) => {
      const { ink, paper, wash, wash2 } = n.style;
      const key = (x: number, y: number, size: number, turn: number, bow: number) => n.at(x, y, size, (k) => {
        k.black(strip([[0.2, 0], [1, 0]], [0.1, 0.1]), wash, (_, py) => 0.5 - py * 9, { lie: 0 });
        for (const [px, h] of [[0.7, 0.2], [0.82, 0.14], [0.94, 0.24]]) k.black([[px - 0.045, 0], [px + 0.045, 0], [px + 0.045, h], [px - 0.045, h]], paper, null);
        for (const px of [0.26, 0.36]) k.black(strip([[px, -0.09], [px, 0.09]], [0.05]), paper, null);
        if (bow === 0) {
          k.form(oval(0, 0, 0.23), wash, round(0, 0, 0.24));
          k.fill(ink, oval(0, 0, 0.12));
          k.fill(paper, oval(0.01, 0.01, 0.1));
        } else for (const a of span(3)) {
          k.form(oval(...polar(0.15, (a / 3) * TAU + Math.PI), 0.125), wash, round(0, 0, 0.3));
          k.fill(ink, oval(...polar(0.15, (a / 3) * TAU + Math.PI), 0.055));
        }
      }, turn);
      for (const s of SIDES) {
        key(s * 0.36, -0.42, 0.66, s > 0 ? -0.72 : Math.PI + 0.72, 0);
        key(s * 0.44, 0.02, 0.7, s > 0 ? 0.12 : Math.PI - 0.12, 1);
        key(s * 0.38, 0.36, 0.7, s > 0 ? 0.92 : Math.PI - 0.92, 0);
      }
      // A padlock for a head
      n.lines(7.5, [[[-0.13, -0.8], [-0.14, -1.02], [0, -1.16], [0.14, -1.02], [0.13, -0.8]]]);
      n.lines(2.4, [[[-0.14, -0.86], [-0.14, -1.02], [0, -1.15], [0.13, -1.02]]], paper);
      const lock = mirrored([[0, -0.86], [0.24, -0.85], [0.27, -0.68], [0.22, -0.5], [0, -0.48]]);
      n.form(lock, wash2, round(0, -0.68, 0.28, 0.2, 0.42), { lie: 0 });
      for (const s of SIDES) n.dot(ink, s * 0.12, -0.72, 0.036, 0.046);
      n.lines(1.8, [[[-0.07, -0.59], [0, -0.565], [0.07, -0.59]]]);
      for (const s of SIDES) {
        const shape = flip([[0.012, -0.5], [0.26, -0.48], [0.5, -0.24], [0.56, 0.12], [0.48, 0.52], [0.26, 0.82], [0.012, 0.9]], s);
        n.black(shape, wash, (x, y) => 0.8 - Math.abs(x + 0.24) * 2.1 - Math.abs(y - 0.1) * 0.5 + (Math.hypot(x, y - 0.12) < 0.3 ? 0.3 : 0), { lie: 0, bow: 0.3 });
      }
      // The keyhole on its back
      const plate = mirrored([[0, -0.24], [0.13, -0.18], [0.17, 0.02], [0.12, 0.22], [0.16, 0.4], [0, 0.48]]);
      n.form(plate, wash2, round(0, 0.1, 0.2, 0.4, 0.3), { lie: 0 });
      n.fill(ink, oval(0, 0.02, 0.07));
      n.fill(ink, [[-0.028, 0.04], [0.028, 0.04], [0.06, 0.28], [-0.06, 0.28]]);
      for (const y of [-0.16, 0.4]) n.dot(ink, 0, y, 0.018);
    },
  },
  { // Has crossed the plate and left ink feet
    wide: true,
    draw: (n, own) => {
      const { ink, paper, wash } = n.style;
      // A pot that has fallen over
      n.fill(ink, [[-1.42, 0.78], [-1.2, 0.62], [-0.98, 0.7], [-0.76, 0.6], [-0.66, 0.74], [-0.84, 0.86], [-1.1, 0.84], [-1.24, 0.94]]);
      n.lines(1.4, [[[-1.2, 0.7], [-1.02, 0.77]]], paper);
      n.at(-1.28, 0.44, 0.42, (pot) => {
        pot.form([[-0.6, -0.5], [0.5, -0.6], [0.62, 0], [0.5, 0.6], [-0.6, 0.5], [-0.72, 0]], wash, round(-0.1, -0.1, 0.8, 0.7, 0.4), { lie: 1.5 });
        pot.form([[0.5, -0.34], [0.8, -0.4], [0.86, 0], [0.8, 0.4], [0.5, 0.34]], wash, () => 0.5);
        pot.fill(ink, oval(0.84, 0, 0.09, 0.34));
      }, 0.32);
      const way = (t: number): Dot => [mix(-0.86, 0.86, t), 0.62 - 1.2 * t + 0.34 * Math.sin(t * 5.2 + own[0])];
      for (const i of span(11)) {
        const t = i / 11;
        const [a, b] = [way(t), way(t + 0.02)];
        const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
        n.at(a[0], a[1], 1, (step) => {
          for (const s of SIDES) for (const k of [-1, 0, 1]) if ((k + i + (s > 0 ? 1 : 0)) % 2 === 0 || k === 0) {
            const [x, y] = [k * 0.065 + (s > 0 ? 0.03 : 0), s * (0.17 + (1 - Math.abs(k)) * 0.06)];
            step.dot(ink, x, y, 0.05 - t * 0.014, 0.027 - t * 0.006, s * 0.6);
            if (i % 2) step.dot(ink, x + 0.066, y + s * 0.012, 0.014);
          }
        }, turn);
      }
      n.at(1.12, -0.56, 0.62, (b) => {
        sixLegs(b, 1.4, 0.09);
        feelers(b, 0);
        plainBody(b, 'black');
        for (const s of SIDES) for (const [x, y, r] of [[0.24, 0.0, 0.08], [0.32, 0.34, 0.09], [0.18, 0.62, 0.07]]) b.form(oval(s * x, y, r), wash, null, { line: 1.2 });
      }, 0.95);
    },
  },
  { // Looks at its own portrait
    wide: true,
    draw: (n) => {
      const { ink, paper, wash, wash2 } = n.style;
      const wall: Dot[] = [[-1.6, 0.62], [1.6, 0.62], [1.6, 0.6], [-1.6, 0.6]];
      n.lines(1.6, [[[-1.55, 0.62], [1.55, 0.62]]]);
      n.shade([[-1.55, 0.62], [1.55, 0.62], [1.55, 0.95], [-1.55, 0.95]], (_, y) => 0.7 - (y - 0.62) * 1.6, 0.02);
      n.lines(1, [wall.slice(0, 2)]);
      const box = (x: number, y: number, w: number, h: number): Dot[] => [[x, y], [x + w / 2, y], [x + w, y], [x + w, y + h / 2], [x + w, y + h], [x + w / 2, y + h], [x, y + h], [x, y + h / 2]];
      const frame = (x: number, y: number, w: number, h: number, edge: number, color: string) => {
        const { ctx } = n;
        n.lines(1.2, [[[x + w * 0.2, y], [x + w * 0.5, y - 0.2], [x + w * 0.8, y]]]);
        for (const [grow, fill] of [[0, ink], [n.fine * 1.6, color], [edge * 0.72, ink], [edge * 0.72 + n.fine * 1.4, paper]] as const) {
          ctx.fillStyle = fill;
          ctx.fillRect(x + grow, y + grow, w - grow * 2, h - grow * 2);
        }
        n.lines(1, [0.3, 0.5].flatMap((k) => [[[x + edge * k, y + edge * k], [x + w - edge * k, y + edge * k]], [[x + edge * k, y + h - edge * k], [x + w - edge * k, y + h - edge * k]]] as Dot[][]));
        n.shade(box(x + edge, y + edge, w - edge * 2, h - edge * 2), (px, py) => 0.62 + (py - y) * 0.1 - Math.exp(-(((px - x - w / 2) * 2.4) ** 2) - ((py - y - h / 2) * 1.5) ** 2) * 0.55, -0.7);
      };
      frame(0.0, -0.98, 1.12, 1.32, 0.11, wash2);
      n.at(0.56, -0.24, 0.4, (big) => {
        sixLegs(big, 0, 0.1);
        feelers(big, 0);
        plainBody(big, 'black');
        // It asked for a crown
        big.form([[-0.2, -0.96], [-0.26, -1.24], [-0.1, -1.1], [0, -1.3], [0.1, -1.1], [0.26, -1.24], [0.2, -0.96]], wash2, () => 0.3, { lie: 1.5 });
      });
      frame(-1.42, -0.74, 0.5, 0.6, 0.06, wash);
      n.at(-1.17, -0.42, 0.17, (small) => {
        sixLegs(small, 0, 0.12);
        plainBody(small, 'washed');
      });
      // The sitter, seen from behind on its hind legs
      n.at(-0.42, 0.3, 0.42, (b) => {
        for (const s of SIDES) {
          leg(b, [[s * 0.16, 0.5], [s * 0.3, 0.74], [s * 0.2, 1.0], [s * 0.42, 1.06]], 0.1);
          leg(b, [[s * 0.42, -0.3], [s * 0.7, -0.02], [s * 0.34, 0.24], [s * 0.1, 0.26]], 0.08);
        }
        feelers(b, 0);
        plainBody(b, 'black');
        b.form(mirrored([[0, -1.12], [0.14, -1.1], [0.2, -0.94], [0.34, -0.9], [0, -0.85]]), wash, () => 0.6);
      });
    },
  },
  { // A stag beetle whose antlers are trees
    draw: (n) => {
      const { ink, wash, wash2, paper } = n.style;
      sixLegs(n, 0.4);
      for (const s of SIDES) {
        const branch = (path: readonly Dot[], wide: readonly number[]) => n.fill(ink, strip(flip(path, s), wide));
        branch([[0.12, -0.9], [0.34, -1.02], [0.42, -1.24], [0.3, -1.5]], [0.12, 0.1, 0.075, 0.02]);
        branch([[0.38, -1.08], [0.62, -1.16], [0.8, -1.38]], [0.07, 0.05, 0.015]);
        branch([[0.43, -1.24], [0.56, -1.42], [0.58, -1.58]], [0.05, 0.035, 0.012]);
        branch([[0.3, -1.02], [0.1, -1.16], [0.09, -1.3]], [0.06, 0.04, 0.012]);
        branch([[0.62, -1.16], [0.86, -1.1], [0.98, -1.16]], [0.04, 0.03, 0.01]);
        for (const [x, y, turn] of [[0.8, -1.4, -0.9], [0.9, -1.24, -0.2], [1.02, -1.14, 0.2], [0.6, -1.6, -1.4], [0.68, -1.46, -0.6], [0.3, -1.54, -1.8], [0.2, -1.4, -2.6], [0.08, -1.34, -2.2], [0.46, -1.56, -1.2], [0.86, -1.02, 0.7], [0.72, -1.26, -0.9]]) n.at(s * x, y, 0.13, (l) => l.form([[0, 0], [0.4, -0.34], [0.9, -0.2], [1.1, 0], [0.9, 0.2], [0.4, 0.34]], wash2, (_, py) => 0.3 + py * 1.6, { line: 1.3 }), s > 0 ? turn : Math.PI - turn);
      }
      // Somebody has moved in
      n.black([[0.3, -1.2], [0.56, -1.2], [0.52, -1.07], [0.42, -1.03], [0.34, -1.07]], paper, () => 0.4, { lie: 0.2 });
      n.at(0.43, -1.27, 0.15, (bird) => {
        bird.form([[-0.7, 0.2], [-0.3, -0.4], [0.1, -0.8], [0.5, -0.7], [0.62, -0.4], [0.9, -0.34], [0.6, -0.2], [0.5, 0.3], [0, 0.5]], wash, round(0, 0, 0.8, 0.8, 0.4), { line: 1.5 });
        bird.dot(ink, 0.36, -0.44, 0.09);
      });
      plainBody(n, 'black');
    },
  },
  { // A dome that keeps the rain off
    wide: true,
    draw: (n, own) => {
      const { ink, paper, wash, wash2 } = n.style;
      n.lines(1.2, span(46).map((i): Dot[] => {
        const [x, y] = [-1.5 + ((i * 0.618) % 1) * 3, -1 + grit(i, 4) * 1.6];
        return [[x, y], [x - 0.05, y + 0.2]];
      }).filter(([[x, y]]) => Math.hypot(x / 1.12, (y - 0.1) / 1.02) > 1));
      for (const x of [-0.66, 0.1, 0.72]) n.lines(1.2, [0.2, 0.32].map((r) => span(9).map((i): Dot => [x + Math.cos((i / 8) * TAU) * r, 0.86 + Math.sin((i / 8) * TAU) * r * 0.22])));
      for (const [x, k] of [[-0.62, -1], [-0.3, 1], [0.02, -1], [0.32, 1], [0.6, 1]]) leg(n, [[x, 0.2], [x + k * 0.1, 0.42], [x + k * 0.05, 0.72], [x + k * 0.05 + 0.13, 0.84]], 0.07);
      n.black([[-0.8, 0.02], [-0.78, 0.24], [-0.3, 0.34], [0.4, 0.34], [0.8, 0.2], [0.8, 0.0]], wash2, (_, y) => 0.7 - (y - 0.1) * 3, { lie: 0 });
      n.form(oval(0.98, 0.14, 0.23, 0.2), wash2, round(0.96, 0.12, 0.24, 0.22, 0.5));
      n.dot(ink, 1.06, 0.08, 0.04, 0.05);
      n.dot(paper, 1.045, 0.065, 0.013);
      n.lines(1.5, [[[1.08, 0.23], [1.13, 0.22], [1.16, 0.18]]]);
      n.lines(1.7, [[[1.02, -0.04], [1.14, -0.2], [1.3, -0.18], [1.36, -0.06]], [[0.96, -0.05], [1.0, -0.24], [1.14, -0.32]]]);
      // The canopy
      const ribs = [-1.02, -0.68, -0.32, 0.06, 0.44, 0.78, 1.02];
      const rim = ribs.map((x): Dot => [x, 0.1 - Math.cos((x / 1.02) * 1.3) * 0.07]);
      for (const i of span(6)) {
        const [a, b] = [rim[i], rim[i + 1]];
        const arch = (x: number, t: number): Dot => [x * Math.sin((t * Math.PI) / 2) ** 0.8, -0.92 + (1.02 - 0.07) * (1 - Math.cos((t * Math.PI) / 2))];
        const left = span(6).map((k) => arch(a[0], k / 5));
        const right = span(6).map((k) => arch(b[0], k / 5));
        const panel = [...left, [(a[0] + b[0]) / 2, a[1] - 0.1] as Dot, ...right.reverse()];
        if (i % 2) n.black(panel, wash, (x, y) => 0.62 - (x + 0.2) * 0.7 - Math.abs(y + 0.4) * 0.6, { lie: 0, bow: 0.3 });
        else n.form(panel, wash, (x, y) => 0.32 + x * 0.42 + (y + 0.4) * 0.4, { lie: 0.1, bow: 0.3 });
      }
      n.lines(3, [[[0, -0.9], [0, -1.12]]]);
      n.dot(ink, 0, -1.12, 0.035);
      // Two who asked nicely
      for (const [x, s] of [[-0.12, 1], [0.2 + own[0] * 0.05, 0.8]]) n.at(x, 0.8, 0.16 * s, (ant) => {
        ant.lines(1.6, [[[-0.4, 0], [-0.3, 0.3]], [[0, 0], [0, 0.34]], [[0.36, 0], [0.42, 0.3]], [[0.86, -0.3], [1.1, -0.7]]]);
        ant.fill(ink, oval(-0.56, -0.12, 0.42, 0.3), oval(0.1, -0.1, 0.22, 0.17), oval(0.68, -0.2, 0.27, 0.24));
        ant.dot(paper, 0.78, -0.24, 0.06);
      });
    },
  },
  { // Clockwork
    draw: (n, own) => {
      const { ink, paper, wash, wash2 } = n.style;
      sixLegs(n, 0.2);
      feelers(n, 0);
      n.lines(4.4, [[[0, 0.9], [0, 1.16]]]);
      for (const s of SIDES) n.form(oval(s * 0.13, 1.2, 0.14, 0.1), wash2, round(0, 1.2, 0.3, 0.12, 0.5));
      for (const s of SIDES) n.dot(ink, s * 0.13, 1.2, 0.06, 0.04);
      const inside = mirrored([[0, -0.26], [0.3, -0.26], [0.46, 0.06], [0.42, 0.5], [0.22, 0.84], [0, 0.92]]);
      n.black(inside, wash2, () => 0.2);
      gear(n, 0.2, 0.0, 0.2, 9, wash2);
      gear(n, 0.17, 0.36, 0.17, 8, wash);
      gear(n, 0.32, 0.2, 0.1, 7, wash2);
      gear(n, 0.12, 0.64, 0.11, 7, wash2);
      const spring = span(26).map((i): Dot => polar(0.01 + i * 0.0036, i * 0.8, 0.29, 0.52));
      n.lines(1.5, [spring], paper);
      plainBody(n, 'washed', (s, shape) => {
        if (s < 0) {
          n.form(shape, wash, round(-0.24, 0.3, 0.48, 0.72, 0.4), { lie: 0, bow: 0.3 });
          const clock = oval(-0.24, 0.16, 0.19);
          n.form(clock, null, null, { line: 2.4 });
          n.lines(1.6, span(12).map((i): Dot[] => [polar(0.15, (i / 12) * TAU, -0.24, 0.16), polar(0.175, (i / 12) * TAU, -0.24, 0.16)]));
          n.lines(2.4, [[[-0.24, 0.16], polar(0.12, own[0] * TAU, -0.24, 0.16)], [[-0.24, 0.16], polar(0.08, own[0] * TAU * 5, -0.24, 0.16)]]);
        } else n.at(0.06, -0.24, 1, (open) => {
          open.form(CASE.map(([x, y]): Dot => [x, y + 0.24]), wash, round(0.24, 0.5, 0.42, 0.7, 0.6), { lie: 0, bow: 0.3 });
        }, -0.92);
      });
    },
  },
  { // Has a violin for a body
    draw: (n) => {
      const { ink, paper, wash } = n.style;
      sixLegs(n, 0.5, 0.06);
      feelers(n, 1, 0.98);
      const body = mirrored([[0, -0.5], [0.24, -0.5], [0.42, -0.34], [0.4, -0.12], [0.27, 0.04], [0.29, 0.2], [0.48, 0.34], [0.54, 0.6], [0.4, 0.88], [0, 0.96]]);
      n.form(body, wash, (x, y) => 0.36 + x * 0.9 + (y - 0.2) * 0.24 + Math.max(0, Math.abs(x) - 0.28) * 1.6, { lie: 1.35, bow: 0.06 });
      const inset = body.map(([x, y]): Dot => [x * 0.88, 0.22 + (y - 0.22) * 0.92]);
      n.lines(1.2, [inset], ink, true);
      for (const s of SIDES) {
        n.lines(3, [[[s * 0.17, 0.08], [s * 0.21, 0.2], [s * 0.15, 0.34], [s * 0.2, 0.46]]]);
        n.dot(ink, s * 0.15, 0.08, 0.026);
        n.dot(ink, s * 0.22, 0.46, 0.03);
      }
      n.black([[-0.055, -0.86], [0.055, -0.86], [0.075, 0.12], [-0.075, 0.12]], wash, (x) => 0.4 - x * 8, { lie: 1.57 });
      n.black([[-0.12, 0.26], [0.12, 0.26], [0.13, 0.31], [-0.13, 0.31]], paper, null);
      n.black([[-0.07, 0.56], [0.07, 0.56], [0.045, 0.84], [-0.045, 0.84]], wash, (x) => 0.4 - x * 8, { lie: 1.57 });
      n.lines(0.9, [-0.045, -0.015, 0.015, 0.045].map((x): Dot[] => [[x * 0.7, -0.8], [x, 0.28], [x, 0.58]]), paper);
      n.form(HEAD.map(([x, y]): Dot => [x * 0.86, y - 0.06]), wash, round(0, -0.86, 0.2, 0.2, 0.6));
      for (const s of SIDES) for (const y of [-0.72, -0.6]) n.black(oval(s * 0.13, y + (s > 0 ? 0.05 : 0), 0.06, 0.026), paper, null);
      eyes(n, -0.88, 0.14, 0.045);
      // Its bow
      n.lines(3.4, [[[0.72, -0.74], [0.9, 0.0], [1.02, 0.72]]]);
      n.lines(1.2, [[[0.67, -0.72], [0.95, 0.74]]]);
    },
  },
  { // Tea is ready
    wide: true,
    draw: (n) => {
      const { ink, paper, wash, wash2 } = n.style;
      for (const [x, k] of [[-0.42, -1], [-0.14, -1], [0.16, 1], [0.42, 1]]) leg(n, [[x, 0.42], [x + k * 0.16, 0.54], [x + k * 0.18, 0.76], [x + k * 0.34, 0.84]], 0.075);
      n.lines(1.2, [[[-1.3, 0.88], [1.4, 0.88]]]);
      n.shade([[-1.1, 0.88], [1.1, 0.88], [1.0, 1.0], [-1.0, 1.0]], () => 0.5, 0.03);
      // Handle, spout with a face, pot
      n.lines(9.5, [[[-0.62, -0.28], [-1.02, -0.4], [-1.12, 0.0], [-0.86, 0.26], [-0.62, 0.22]]]);
      n.lines(2.4, [[[-0.66, -0.32], [-1.0, -0.42], [-1.1, -0.04]]], wash);
      const spout: Dot[] = [[0.5, 0.26], [0.78, 0.2], [0.98, -0.06], [1.04, -0.36], [1.18, -0.52], [1.32, -0.42], [1.24, -0.22], [1.2, 0.08], [0.98, 0.36], [0.6, 0.48]];
      n.form(spout, wash2, (x, y) => 0.42 + (y + 0.1) * 0.5 + (x - 0.9) * 0.4, { lie: -0.5 });
      const belly = mirrored([[0, -0.52], [0.3, -0.5], [0.62, -0.3], [0.76, 0.02], [0.66, 0.34], [0.36, 0.54], [0, 0.56]]);
      n.black(belly, wash, (x, y) => 0.86 - Math.hypot(x + 0.26, y + 0.14) * 1.15, { lie: 0, bow: 0.36 });
      n.lines(2, [[[-0.71, 0.14], [0, 0.26], [0.72, 0.14]], [[-0.68, 0.22], [0, 0.34], [0.7, 0.22]]], paper);
      for (const i of span(9)) n.dot(paper, -0.56 + i * 0.14, 0.215 + Math.cos((i - 4) * 0.4) * 0.05, 0.017);
      const lid = mirrored([[0, -0.76], [0.2, -0.72], [0.36, -0.56], [0.38, -0.48], [0, -0.42]]);
      n.form(lid, wash2, round(-0.06, -0.6, 0.4, 0.2, 0.42), { lie: 0, bow: 0.3 });
      n.black(oval(0, -0.83, 0.075), wash, round(0.03, -0.8, -0.1, -0.1, 0.4));
      n.dot(ink, 1.1, -0.28, 0.036, 0.046);
      n.dot(paper, 1.09, -0.294, 0.012);
      n.lines(1.5, [[[1.08, -0.16], [1.13, -0.13], [1.18, -0.16]]]);
      n.lines(1.6, [[[1.02, -0.44], [0.94, -0.66], [1.02, -0.78]], [[1.1, -0.5], [1.12, -0.72], [1.24, -0.8]]]);
      n.lines(1.3, [[[1.36, -0.5], [1.44, -0.62], [1.36, -0.76], [1.44, -0.9]], [[1.26, -0.6], [1.32, -0.72], [1.24, -0.84]]]);
      // A cup that waits
      n.at(1.32, 0.72, 0.2, (cup) => {
        cup.lines(3, [[[0.5, -0.3], [0.86, -0.24], [0.5, 0.2]]]);
        cup.form([[-0.62, -0.5], [0, -0.44], [0.62, -0.5], [0.4, 0.4], [0, 0.5], [-0.4, 0.4]], wash2, round(-0.1, 0, 0.7, 0.6, 0.35), { lie: 1.5 });
        cup.form(oval(0, 0.62, 0.86, 0.14), wash2, null);
      });
    },
  },
  { // A house with six legs
    wide: true,
    draw: (n) => {
      const { ink, paper, wash, wash2 } = n.style;
      for (const [x, k] of [[-0.6, -1], [-0.24, -1], [0.12, 1], [0.46, 1]]) leg(n, [[x, 0.42], [x + k * 0.12, 0.56], [x + k * 0.1, 0.78], [x + k * 0.1 + 0.16, 0.88]], 0.085);
      n.lines(1.3, [[[-1.4, 0.92], [-0.4, 0.93], [1.4, 0.9]]]);
      n.shade([[-0.9, 0.92], [0.9, 0.92], [0.8, 1.04], [-0.8, 1.04]], () => 0.5, 0.03);
      const smoke = [[-0.5, -1.12, 0.09], [-0.62, -1.26, 0.12], [-0.84, -1.34, 0.15]] as const;
      for (const [x, y, r] of smoke) n.form(oval(x, y, r, r * 0.8), null, round(x, y, r, r, 0.2), { line: 1.3 });
      n.form([[-0.56, -1.02], [-0.38, -1.02], [-0.38, -0.5], [-0.56, -0.4]], wash2, (x) => 0.4 + (x + 0.5) * 3, { lie: 0 });
      n.form(oval(1.04, 0.2, 0.26, 0.23), wash2, round(1.0, 0.18, 0.28, 0.24, 0.45));
      n.dot(ink, 1.14, 0.12, 0.04, 0.05);
      n.dot(paper, 1.126, 0.105, 0.013);
      n.lines(1.5, [[[1.12, 0.3], [1.2, 0.29], [1.25, 0.24]]]);
      n.lines(1.7, [[[1.06, -0.02], [1.16, -0.2], [1.32, -0.24], [1.42, -0.14]], [[0.98, -0.02], [1.0, -0.2], [1.12, -0.36]]]);
      const roof: Dot[] = [[-1.0, 0.18], [-0.92, -0.3], [-0.6, -0.66], [-0.1, -0.82], [0.42, -0.68], [0.8, -0.3], [0.9, 0.18], [0.4, 0.22], [-0.4, 0.22]];
      n.form(roof, wash, null);
      n.clip(roof, () => {
        for (const row of span(8)) n.lines(1.2, span(17).map((i): Dot[] => {
          const [x, y] = [-1.04 + (i + (row % 2) / 2) * 0.125, -0.78 + row * 0.13];
          return [[x, y], [x + 0.02, y + 0.09], [x + 0.0625, y + 0.12], [x + 0.105, y + 0.09], [x + 0.125, y]];
        }));
      });
      n.shade(roof, (x, y) => 0.3 + x * 0.42 + (y + 0.3) * 0.42, 0.9);
      const wall: Dot[] = [[-0.86, 0.16], [0.78, 0.16], [0.74, 0.44], [0.4, 0.52], [-0.5, 0.52], [-0.82, 0.44]];
      n.black(wall, wash2, (x, y) => 0.4 - (x + 0.3) * 0.5 - (y - 0.3) * 1.2, { lie: 0 });
      // Lit windows and a door
      for (const [x, y, r] of [[-0.5, -0.24, 0.15], [0.02, -0.3, 0.17], [0.48, -0.2, 0.14]]) {
        n.black(oval(x, y, r + 0.035), paper, null);
        n.fill(paper, oval(x, y, r));
        n.lines(2, [[[x - r, y], [x + r, y]], [[x, y - r], [x, y + r]]]);
      }
      n.at(0.02, -0.22, 0.09, (who) => {
        who.fill(ink, oval(-0.6, 0.2, 0.42, 0.5), oval(-0.6, -0.5, 0.3));
        who.lines(1.2, [[[-0.7, -0.76], [-0.9, -1.1]], [[-0.5, -0.76], [-0.3, -1.1]]]);
      });
      n.form([[-0.18, 0.5], [-0.18, 0.28], [-0.07, 0.2], [0.04, 0.28], [0.04, 0.5]], wash, () => 0.3, { lie: 1.57 });
      n.dot(ink, 0.0, 0.38, 0.014);
    },
  },
  { // Carries a landscape at night
    draw: (n, own) => {
      const { ink, paper, wash, wash2 } = n.style;
      sixLegs(n, 0.3);
      feelers(n, 2);
      plainBody(n, 'black', (s, shape) => {
        if (s < 0) return;
        const all = mirrored(shape);
        n.fill(ink, all);
        n.clip(all, () => {
          n.shade(all, (x, y) => 0.75 - Math.hypot(x + 0.12, y - 0.04) * 1.2, 0, 0.1, wash, 0.8);
          n.dot(wash, -0.14, 0.04, 0.13);
          n.dot(paper, -0.14, 0.04, 0.115);
          for (const i of span(12)) n.dot(paper, -0.42 + grit(i, 2) * 0.86, -0.2 + grit(i, 5) * 0.42, 0.009);
          const hill = (y: number, a: number, color: string, tone: number) => {
            const land: Dot[] = [...span(9).map((i): Dot => [-0.6 + i * 0.15, y + Math.sin(i * 0.9 + a) * 0.05]), [0.6, 1.1], [-0.6, 1.1]];
            n.form(land, color, (x, py) => tone + (py - y) * 0.8 + x * 0.3, { lie: 0.2, bow: 0.2, line: 1.5 });
          };
          hill(0.32, own[0] * 6, wash, 0.5);
          hill(0.48, own[1] * 6, wash2, 0.35);
          hill(0.68, own[2] * 6, wash, 0.6);
          for (const [x, y, r] of [[0.24, 0.32, 0.1], [0.34, 0.36, 0.07], [-0.3, 0.42, 0.08]]) {
            n.lines(2.2, [[[x, y + 0.12], [x, y]]]);
            n.black(oval(x, y - 0.03, r * 0.8, r), wash2, (px, py) => 0.5 - (px - x + py - y) * 6);
          }
          n.form([[-0.02, 0.46], [0.09, 0.36], [0.2, 0.46], [0.19, 0.57], [-0.01, 0.57]], null, null, { line: 1.6 });
          n.fill(ink, [[-0.03, 0.46], [0.09, 0.35], [0.21, 0.46]]);
          n.dot(ink, 0.05, 0.51, 0.022);
          n.lines(1.5, [[[0.06, 0.57], [0.0, 0.7], [0.12, 0.8], [0.04, 0.96]], [[0.12, 0.57], [0.1, 0.7], [0.24, 0.8], [0.2, 0.96]]]);
        });
        n.lines(2, [all], ink, true);
        n.lines(1.6, [[[0, -0.24], [0, 0.98]]]);
      });
    },
  },
  { // Rolls the moon home
    wide: true,
    draw: (n) => {
      const { ink, paper, wash, wash2 } = n.style;
      n.lines(1.6, [[[-1.5, 0.86], [-0.3, 0.84], [0.6, 0.88], [1.5, 0.82]]]);
      n.shade([[-1.5, 0.86], [1.5, 0.84], [1.5, 1.05], [-1.5, 1.05]], (x) => 0.36 + Math.exp(-((x - 0.5) ** 2) * 3) * 0.5, 0.03);
      const moon = oval(0.56, 0.02, 0.82);
      n.form(moon, wash, round(0.46, -0.08, 0.86, 0.86, 0.3), { lie: 0.8, bow: 0.24, line: 2.6 });
      for (const [x, y, r] of [[0.3, -0.34, 0.15], [0.76, -0.14, 0.2], [0.42, 0.22, 0.12], [0.92, 0.36, 0.13], [0.16, -0.02, 0.08], [0.72, -0.56, 0.09], [0.6, 0.56, 0.09]]) {
        n.shade(oval(x, y, r, r * 0.86), (px, py) => 0.9 - ((px - x) + (py - y)) * 3 / r * 0.3, 0.4);
        n.lines(1.4, [oval(x, y, r, r * 0.86)], ink, true);
      }
      // Upside down, with the hind legs on the moon
      n.at(-0.78, 0.3, 0.72, (b) => {
        leg(b, [[0.14, -0.5], [0.42, -0.66], [0.58, -0.98], [0.86, -0.9]], 0.1);
        leg(b, [[0.24, -0.3], [0.58, -0.36], [0.8, -0.6], [0.98, -0.46]], 0.1);
        leg(b, [[0.2, 0.1], [0.56, 0.2], [0.42, 0.52], [0.52, 0.74]], 0.1);
        leg(b, [[-0.14, 0.3], [0.2, 0.5], [0.1, 0.68], [0.22, 0.78]], 0.1);
        leg(b, [[-0.3, 0.2], [-0.62, 0.3], [-0.6, 0.6], [-0.76, 0.74]], 0.1);
        const back: Dot[] = [[-0.02, 0.36], [-0.34, 0.3], [-0.5, 0.02], [-0.44, -0.36], [-0.2, -0.7], [0.12, -0.8], [0.28, -0.6], [0.3, -0.2], [0.2, 0.2]];
        b.black(back, wash2, (x, y) => 0.8 - Math.hypot(x + 0.24, y + 0.3) * 1.5, { lie: 1.2, bow: 0.2 });
        b.lines(1.5, [[[-0.06, 0.34], [-0.1, -0.2], [0.14, -0.78]]], wash2);
        b.black([[-0.36, 0.28], [0.2, 0.16], [0.24, 0.44], [0.0, 0.6], [-0.28, 0.54]], wash2, (x, y) => 0.6 - Math.hypot(x + 0.14, y - 0.32) * 2.4, { lie: 0.2 });
        b.form(oval(0.0, 0.66, 0.19, 0.16), wash2, round(0, 0.66, 0.2, 0.18, 0.5));
        b.dot(ink, 0.08, 0.68, 0.036);
        b.dot(paper, 0.07, 0.67, 0.012);
        b.lines(1.6, [[[-0.1, 0.78], [-0.24, 0.8], [-0.36, 0.72]]]);
      });
      n.lines(1.1, span(5).map((i): Dot[] => [[-1.5 + i * 0.05, -0.7 + i * 0.07], [-1.36 + i * 0.05, -0.7 + i * 0.07]]));
      for (const [x, y] of [[-1.2, -0.6], [-0.6, -0.86], [-0.34, -0.62], [1.46, -0.7], [1.42, 0.3]]) n.lines(1.2, [[[x - 0.05, y], [x + 0.05, y]], [[x, y - 0.05], [x, y + 0.05]]]);
    },
  },
  { // Did not get up for its picture
    draw: (n) => {
      const { ink, paper, wash, wash2 } = n.style;
      const bed = mirrored([[0, -1.12], [0.74, -1.12], [0.78, -0.9], [0.76, 0.9], [0.7, 1.02], [0, 1.02]]);
      n.form(bed, null, (x, y) => 0.2 + (Math.abs(x) > 0.6 ? 0.4 : 0) + x * 0.2 + y * 0.06, { lie: 1.5 });
      n.form(mirrored([[0, -1.0], [0.44, -1.02], [0.52, -0.78], [0.44, -0.54], [0, -0.52]]), wash2, round(-0.08, -0.8, 0.6, 0.3, 0.1), { lie: 0.4, line: 1.7 });
      for (const s of SIDES) leg(n, [[s * 0.24, -0.4], [s * 0.54, -0.44], [s * 0.62, -0.2], [s * 0.46, -0.1]], 0.07);
      n.form(HEAD, wash2, round(0, -0.8, 0.22, 0.2, 0.5));
      n.black(NECK, wash, (x, y) => 0.6 - Math.abs(x + 0.14) * 2.2 - (y + 0.48) * 1.5, { lie: 0, bow: 0.4 });
      for (const s of SIDES) n.lines(1.8, [[[s * 0.05, -0.76], [s * 0.1, -0.73], [s * 0.15, -0.76]]]);
      n.form([[-0.2, -0.88], [0, -0.96], [0.2, -0.88], [0.34, -1.12], [0.52, -1.02], [0.56, -0.86], [0.44, -0.96], [0.36, -1.24], [0.1, -1.2], [-0.12, -1.06]], wash, (x) => 0.4 + x * 0.5, { lie: 1.2 });
      n.form(oval(0.56, -0.84, 0.065), null, () => 0.3, { line: 1.4 });
      // A quilt of patches
      const quilt = mirrored([[0, -0.34], [0.56, -0.3], [0.7, -0.24], [0.74, 0.4], [0.72, 0.96], [0.4, 1.04], [0, 1.0]]);
      n.form(quilt, wash, null);
      n.clip(quilt, () => {
        for (const row of span(5)) for (const col of span(5)) {
          const [x, y] = [-0.76 + col * 0.31, -0.18 + row * 0.27];
          const patch: Dot[] = [[x, y], [x + 0.155, y], [x + 0.31, y], [x + 0.31, y + 0.27], [x + 0.155, y + 0.27], [x, y + 0.27]];
          const kind = (row * 2 + col) % 4;
          n.ctx.fillStyle = [wash, ink, paper, wash2][kind];
          n.ctx.fillRect(x, y, 0.31, 0.27);
          if (kind === 1) for (const i of span(6)) n.dot(wash2, x + 0.06 + (i % 3) * 0.095, y + 0.08 + Math.floor(i / 3) * 0.11, 0.022);
          if (kind === 0) n.shade(patch, () => 0.34, 0.8);
          if (kind === 2) n.lines(1.4, span(4).map((i): Dot[] => [[x + 0.04 + i * 0.08, y], [x + 0.04 + i * 0.08, y + 0.27]]));
          if (kind === 3) n.shade(patch, () => 0.6, -0.4);
        }
        n.lines(1.3, [...span(6).map((i): Dot[] => [[-0.76 + i * 0.31, -0.18], [-0.76 + i * 0.31, 1.2]]), ...span(5).map((i): Dot[] => [[-0.8, -0.18 + i * 0.27], [0.8, -0.18 + i * 0.27]])]);
      });
      n.shade(quilt, (x, y) => Math.max(0, x * 0.9 - 0.1) + Math.max(0, y - 0.6) * 0.5, 0.9);
      n.form(mirrored([[0, -0.36], [0.56, -0.32], [0.71, -0.24], [0.7, -0.12], [0, -0.15]]), null, (x) => 0.16 + x * 0.3, { lie: 1.5 });
      // Six slippers
      for (const i of span(6)) n.at(-0.9 + (i % 2) * 0.0, -0.3 + i * 0.2, 0.085, (shoe) => {
        shoe.black([[-1, -0.4], [0.2, -0.6], [1, -0.4], [1.1, 0.2], [0.6, 0.5], [-1, 0.44]], wash2, (x) => (x > 0.1 ? 0.6 : 0));
      }, i % 2 ? 0.14 : -0.08, true);
    },
  },
  { // Knits with its feelers
    draw: (n) => {
      const { ink, wash, wash2, paper } = n.style;
      sixLegs(n, 0.7, 0.06);
      const scarf: Dot[] = [[0.02, -1.36], [0.5, -1.3], [0.92, -1.0], [0.98, -0.5], [0.8, 0.0], [0.86, 0.5], [0.72, 0.96], [0.86, 1.16]];
      const cloth = strip(scarf, [0.3, 0.29, 0.28, 0.27, 0.27, 0.28, 0.27, 0.27]);
      for (const s of SIDES) {
        n.lines(3.2, [[[s * 0.12, -0.92], [s * 0.5, -1.02], [s * 0.56, -1.3], [-s * 0.1, -1.54]]]);
        n.dot(ink, -s * 0.1, -1.54, 0.045);
      }
      n.form(cloth, wash2, (x) => 0.26 + (x - 0.7) * 0.9, { lie: 0.3 });
      n.clip(cloth, () => {
        const at = (t: number): [Dot, number] => {
          const k = Math.min(scarf.length - 2, Math.floor(t));
          const [a, b] = [scarf[k], scarf[k + 1]];
          return [between(a, b, t - k), Math.atan2(b[1] - a[1], b[0] - a[0])];
        };
        for (let t = 0.05; t < 7; t += 0.16) {
          const [[x, y], turn] = at(t);
          n.lines(Math.floor(t * 1.4) % 2 ? 3 : 1.3, [[polar(0.16, turn + 1.2, x, y), polar(0.03, turn, x, y), polar(0.16, turn - 1.2, x, y)]]);
        }
      });
      n.lines(1.8, span(5).map((i): Dot[] => [[0.74 + i * 0.05, 1.14 + i * 0.01], [0.75 + i * 0.05, 1.28]]));
      // Wool
      n.form(oval(-0.86, 0.88, 0.25), wash2, round(-0.9, 0.84, 0.26, 0.26, 0.3), { lie: 0.2, bow: 0.4 });
      n.lines(1.3, [0, 1, 2, 3].map((i): Dot[] => [polar(0.24, 2.4 + i * 0.2, -0.86, 0.88), [-0.86 + i * 0.03, 0.82 + i * 0.03], polar(0.24, 5.6 - i * 0.2, -0.86, 0.88)]));
      n.lines(1.5, [[[-0.74, 0.68], [-0.9, 0.3], [-0.7, -0.2], [-0.86, -0.8], [-0.4, -1.3], [0.02, -1.34]]]);
      plainBody(n, 'washed', (s, shape) => {
        n.form(shape, wash, round(s * 0.2, 0.3, 0.46, 0.72, s < 0 ? 0.36 : 0.56), { lie: 0, bow: 0.3 });
        for (const [x, y, r] of [[0.3, 0.0, 0.1], [0.26, 0.36, 0.13], [0.18, 0.7, 0.09]]) n.black(oval(s * x, y, r, r * 1.1), paper, null);
      });
    },
  },
];
const TALL = CURIOS.filter(({ wide }) => !wide);
const WIDE = CURIOS.filter(({ wide }) => wide);

/** Beetles as they are */
function ordinary(n: Needle, own: readonly number[]) {
  const { ink, paper, wash } = n.style;
  const kind = Math.floor(own[3] * 3);
  sixLegs(n, own[4]);
  feelers(n, [1, 0, 2][kind], 1);
  plainBody(n, kind === 1 ? 'washed' : 'black', kind === 2 ? undefined : (s, shape) => {
    if (kind) n.form(shape, wash, round(s * 0.2, 0.3, 0.46, 0.72, s < 0 ? 0.34 : 0.54), { lie: 0, bow: 0.3 });
    else n.black(shape, wash, (x, y) => 0.7 - Math.abs(x + 0.26) * 1.6 - Math.abs(y - 0.2) * 0.4, { lie: 0, bow: 0.3 });
    if (kind) for (const [x, y, r] of [[0.28, -0.06, 0.1], [0.3, 0.3, 0.13], [0.16, 0.64, 0.1]]) n.black(oval(s * x, y, r), paper, null);
    else n.lines(1.7, [0.12, 0.22, 0.32, 0.42].map((x): Dot[] => [[s * x * 0.9, -0.22], [s * x * 1.06, 0.3], [s * x * 0.56, 0.86]]), paper);
  });
  n.lines(1.4, [[[0, -0.2], [0, 0.96]]], kind === 1 ? ink : paper);
}

/** Notes at the side: a leg, a claw, a feeler, a scale */
function studies(n: Needle, own: readonly number[]) {
  leg(n, [[-0.1, -0.5], [0.12, -0.16], [-0.04, 0.22], [0.1, 0.46]], 0.12);
  if (own[1] < 0.6) n.lines(1.4, [[[0.34, -0.5], [0.26, -0.2], [0.36, 0.06]], ...span(6).map((i): Dot[] => [[0.33 - Math.sin(i * 0.6) * 0.05, -0.44 + i * 0.09], [0.48, -0.42 + i * 0.09]])]);
  n.lines(1.3, [[[-0.24, 0.66], [0.34, 0.66]], ...span(5).map((i): Dot[] => [[-0.24 + i * 0.145, 0.62], [-0.24 + i * 0.145, 0.7]])]);
}

/** Plates on a sheet of 8 by 5 fields: x, y, width, height */
const PLAN = [[0, 0, 3, 3], [3, 0, 2, 2], [5, 0, 3, 2], [3, 2, 3, 3], [6, 2, 2, 3], [0, 3, 3, 2]] as const;

// scheme-mode: semantic — the darkest colour bites the lines, the lightest is the paper, washes in the foregrounds on a bg board
export const etchedBeetleCabinet: PatternGenerator = {
  name: 'etched-beetle-cabinet',
  displayName: 'Etched Beetle Cabinet',
  description:
    'Hand-tinted etchings of beetles that never sat still: one wears its wings as a coat, one plays the horn on its head, one is made of keys, one has left ink feet across the plate, and a small one admires its own portrait.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beetleSize = getParam(options, paramDefs, 'beetleSize');
    const hatching = getParam(options, paramDefs, 'hatching');
    const curiosities = getParam(options, paramDefs, 'curiosities');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 34);

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    if (contrastRatio(pale, ink) < 5) [pale, ink] = [lerpColor(pale, '#ffffff', 0.7), lerpColor(ink, '#000000', 0.7)];
    const night = lightness(bg) < contrastRatio(bg, '#ffffff');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = strong.every((color) => color === ink || color === pale);
    const washes = single ? [0.42, 0.66, 0.54].map((by) => lerpColor(ink, pale, by)) : strong;

    const [slideX, slideY, tallRoll, wideRoll, mirrorX, mirrorY, hueRoll] = rolls(forkRand(rand), 7);
    const plateAt = forkPlaces(rand);
    const board = lerpColor(washes[Math.floor(hueRoll * washes.length)], ink, single ? 0.2 : night ? 0.62 : 0.28);
    ctx.fillStyle = board;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pitch = Math.max(2.7, unit * 0.031);
    const [offX, offY] = [(slideX - 0.5) * 8, (slideY - 0.5) * 5];

    for (let row = Math.floor((-halfY - offY) / 5) - 1; row * 5 + offY < halfY; row++) for (let col = Math.floor((-halfX - offX) / 8) - 2; col * 8 + offX + (wrapIndex(row, 2) * 3) < halfX; col++) {
      for (const [index, [px, py, w, h]] of PLAN.entries()) {
        const own = rolls(plateAt(row, col, index), 14);
        const x = offX + col * 8 + wrapIndex(row, 2) * 3 + (mirrorX < 0.5 ? px : 8 - px - w);
        const y = offY + row * 5 + (mirrorY < 0.5 ? py : 5 - py - h);
        if (x > halfX + 0.3 || x + w < -halfX - 0.3 || y > halfY + 0.3 || y + h < -halfY - 0.3) continue;
        const serial = row * 2 + col * 1;
        const colorAt = Math.floor(own[0] * washes.length);
        const [tintA, tintB] = [washes[colorAt], washes[(colorAt + 1 + Math.floor(own[1] * Math.max(1, washes.length - 1))) % washes.length]];
        // Some plates were wiped badly and stay dark
        const deep = own[2] < (night ? 0.42 : 0.2);
        const sheet = lerpColor(pale, tintB, single ? 0.03 : 0.07);
        const ground = deep ? lerpColor(ink, tintA, single ? 0.4 : 0.34) : lerpColor(sheet, single ? ink : lerpColor(tintB, ink, 0.3), 0.13);
        const style: Style = {
          ink,
          paper: deep ? sheet : lerpColor(sheet, ground, 0.25),
          wash: lerpColor(sheet, tintA, single ? 0.8 : 0.72),
          wash2: lerpColor(sheet, tintB, single ? 0.5 : 0.62),
        };
        const n = new Needle(ctx, style, unit, pitch, hatching);
        ctx.save();
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate((own[3] - 0.5) * 0.02);
        const [sw, sh] = [w - 0.13, h - 0.13];
        // The sheet and its shadow on the board
        ctx.fillStyle = withAlpha(ink, night ? 0.55 : 0.3);
        ctx.fillRect(-sw / 2 + 0.045, -sh / 2 + 0.055, sw, sh);
        ctx.fillStyle = sheet;
        ctx.fillRect(-sw / 2, -sh / 2, sw, sh);
        // The pressed edge of the plate
        const [pw, ph] = [sw - 0.32, sh - 0.32];
        ctx.fillStyle = withAlpha(ink, 0.3);
        ctx.beginPath();
        ctx.roundRect(-pw / 2 - 0.035, -ph / 2 - 0.035, pw + 0.07, ph + 0.07, 0.09);
        ctx.fill();
        ctx.fillStyle = lerpColor(pale, '#ffffff', 0.4);
        ctx.beginPath();
        ctx.roundRect(-pw / 2 - 0.01, -ph / 2 - 0.01, pw + 0.045, ph + 0.045, 0.08);
        ctx.fill();
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(-pw / 2, -ph / 2, pw, ph, 0.07);
        ctx.fillStyle = ground;
        ctx.fill();
        ctx.clip();
        // Dirt that the cloth left, wiped in one direction and thick along the edge
        const light = ctx.createRadialGradient(-pw * 0.08, -ph * 0.1, 0, 0, 0, Math.hypot(pw, ph) * 0.56);
        light.addColorStop(0, withAlpha(sheet, deep ? 0.92 : 0.75));
        light.addColorStop(0.6, withAlpha(sheet, deep ? 0.42 : 0.2));
        light.addColorStop(1, withAlpha(ink, deep ? 0.35 : 0.2));
        ctx.fillStyle = light;
        ctx.fillRect(-pw / 2, -ph / 2, pw, ph);
        const dirt = span(Math.round(8 + pw * 4)).map((i): Dot[] => {
          const [a, b] = [(grit(i, own[4] * 90) - 0.5) * pw * 1.2, (grit(i, own[5] * 90) - 0.5) * ph];
          return [[a, b], [a + 0.5, b - 0.12 - grit(i, 7) * 0.1], [a + 1 + grit(i, 8), b - 0.2]];
        });
        n.lines(1.1, dirt, withAlpha(deep ? sheet : ink, 0.16));
        n.lines(6, dirt.slice(0, 6), withAlpha(deep ? sheet : ink, 0.05));
        // Lines in the corners, and all around in a dark plate
        const corners: Dot[] = [[-pw, -ph], [pw, -ph], [pw, ph], [-pw, ph]];
        n.shade(corners, (a, b) => Math.hypot(a / pw, b / ph) * (deep ? 2.1 : 1.3) - (deep ? 0.28 : 0.36) + own[4] * 0.12, 0.7 + own[5] * 0.4, 0, deep ? ink : lerpColor(ink, ground, 0.35));
        ctx.restore();

        const odd = own[6] < curiosities;
        const wide = w > h;
        const curio = wide ? WIDE[wrapIndex(serial * 2 + (index === 2 ? 0 : 1) + Math.floor(wideRoll * WIDE.length), WIDE.length)] : TALL[wrapIndex(serial * 4 + [0, 1, 0, 2, 3, 0][index] + Math.floor(tallRoll * TALL.length), TALL.length)];
        const size = beetleSize * (wide ? Math.min(ph / 2.3, pw / 3.1) : Math.min(ph / 2.62, pw / 2.2)) * (odd ? 1 : 0.96);
        const place = wide && !odd ? -pw * 0.16 : 0;
        const lower = odd && !wide ? ph * 0.03 : 0;
        // Its own shadow makes it heavy
        if (!wide || !odd) n.shade(oval(place + size * 0.24, lower + size * 0.24, size * 0.72, size * 1.06, -0.12), (a, b) => 0.86 - Math.max(0, Math.hypot((a - place - size * 0.24) / (size * 0.72), (b - lower - size * 0.24) / (size * 1.06)) - 0.55) * 1.6, -0.75);
        if (!wide && h === w && size < pw / 2.7) n.at(pw * 0.42, ph * 0.33, size * 0.34, (s) => studies(s, own.slice(7)));
        n.at(place, lower, size, (b) => (odd ? curio.draw(b, own.slice(9)) : ordinary(b, own.slice(7))), odd && wide ? 0 : (own[8] - 0.5) * (odd ? 0.12 : 0.5), odd && wide && own[7] < 0.5);
        if (wide && !odd) n.at(pw * 0.3, 0, size * 0.8, (s) => studies(s, own.slice(7)));
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
