import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gardenSize', label: 'Garden Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cutMarks', label: 'Cut Marks', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
/** One pass of the gouge: from where it goes in to where it runs out, and how far it bends */
type Cut = readonly [Dot, Dot, number?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const wrap = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');
/** The same number between 0 and 1 for the same place, for the hand of the cutter */
const grit = (i: number, k: number) => wrap(Math.sin(i * 127.1 + k * 311.7) * 43758.5453, 1);

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Plants shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels. The backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

/** The two flat colours, the ink and the paper of one print */
interface Inks {
  ink: string;
  paper: string;
  leaf: string;
  warm: string;
  night: boolean;
  /** Width of the bare line around things */
  halo: number;
}

function inksOf(bg: string, fgColors: readonly string[], roll: number): Inks {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [paper, ink] = [byLight[0], byLight[byLight.length - 1]];
  // A print needs a dark ink, also with a palette of pastels
  if (contrastRatio(paper, ink) < 3) ink = lerpColor(ink, '#000000', 0.7);
  if (contrastRatio(paper, ink) < 3) paper = lerpColor(paper, '#ffffff', 0.8);
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const strong = withoutColor(withoutColor(fgColors, ink), paper);
  const single = strong.every((color) => color === ink || color === paper);
  // Both flats stay clearly lighter than the ink and darker than the paper
  const flat = (color: string, least: number) => {
    const lit = [0, 0.12, 0.24, 0.36, 0.5].map((by) => lerpColor(color, paper, by)).find((tone) => contrastRatio(tone, ink) >= least) ?? lerpColor(color, paper, 0.6);
    return contrastRatio(lit, paper) < 1.25 ? lerpColor(lit, ink, 0.2) : lit;
  };
  const leaf = single ? lerpColor(ink, paper, 0.52) : flat(nearestHue(strong, 135), 2.6);
  const hues = roll < 0.6 ? [14, 42] : [42, 14];
  const warms = hues.map((hue) => flat(nearestHue(strong, hue), 3));
  const warm = single ? lerpColor(ink, paper, 0.78) : (warms.find((color) => contrastRatio(color, leaf) > 1.15 || color !== leaf) ?? warms[0]);
  return { ink, paper, leaf, warm, night, halo: night ? 0.02 : 0.036 };
}

// ── The block ─────────

function through(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[wrap(i - 1, n)], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  ctx.closePath();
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
  span(10).map((i) => {
    const [px, py] = polar(1, (i / 10) * TAU);
    return [x + px * rx * Math.cos(turn) - py * ry * Math.sin(turn), y + px * rx * Math.sin(turn) + py * ry * Math.cos(turn)];
  });

/** A lino block: solid shapes with a bare line around them, cuts of a gouge, and flats that sit a little off */
class Lino {
  constructor(
    readonly ctx: Ctx,
    readonly inks: Inks,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    /** How far the flats are off, in the units of the thing */
    readonly off: Dot,
    /** Units of the thing per unit of the garden */
    readonly grow = 1,
  ) {}
  at(x: number, y: number, size: number, draw: (block: Lino) => void, turn = 0, mirror = false) {
    const { ctx, off } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    // The flats are off in one direction for the whole sheet, whatever way a thing is turned
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const own: Dot = [((off[0] * c + off[1] * s) / size) * (mirror ? -1 : 1), (off[1] * c - off[0] * s) / size];
    // Small things get a little less bare paper around them
    draw(new Lino(ctx, this.inks, this.pixel * size, own, this.grow / size ** 0.6));
    ctx.restore();
  }
  fill(color: string, ...shapes: (readonly Dot[])[]) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    for (const shape of shapes) through(this.ctx, shape);
    this.ctx.fill('nonzero');
  }
  poly(color: string, ...points: Dot[]) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    for (const point of points) this.ctx.lineTo(...point);
    this.ctx.fill();
  }
  dot(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  /** Bare paper around shapes */
  clear(...shapes: (readonly Dot[])[]) {
    const { ctx, inks } = this;
    ctx.strokeStyle = inks.paper;
    ctx.lineWidth = Math.max(inks.halo * this.grow, 2 / this.pixel);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const shape of shapes) through(ctx, shape);
    ctx.stroke();
  }
  /** The flat below a shape */
  under(color: string, shape: readonly Dot[]) {
    this.fill(color, shape.map(([x, y]): Dot => [x + this.off[0], y + this.off[1]]));
  }
  /** Solid ink on a flat */
  mass(flat: string | null, ...shapes: (readonly Dot[])[]) {
    this.clear(...shapes);
    if (flat) for (const shape of shapes) this.under(flat, shape);
    this.fill(this.inks.ink, ...shapes);
  }
  /** Cut free: an ink line around a flat that sits a little off */
  open(flat: string | null, shape: readonly Dot[], line = 0.02) {
    const { ctx, inks } = this;
    this.clear(shape);
    this.fill(inks.paper, shape);
    if (flat) this.under(flat, shape);
    ctx.strokeStyle = inks.ink;
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(line * this.grow, 1.2 / this.pixel);
    ctx.beginPath();
    through(ctx, shape);
    ctx.stroke();
  }
  /** Passes of a gouge: round where it goes in, pointed where it comes out */
  cuts(color: string, wide: number, lines: readonly Cut[]) {
    const { ctx } = this;
    const half = Math.max(wide * 0.68, 0.7 / this.pixel);
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [[x0, y0], [x1, y1], bow = 0] of lines) {
      const [dx, dy] = [x1 - x0, y1 - y0];
      const long = Math.hypot(dx, dy) || 1;
      const [nx, ny] = [-dy / long, dx / long];
      const [mx, my] = [x0 + dx * 0.5 + nx * bow * 1.33, y0 + dy * 0.5 + ny * bow * 1.33];
      const [sx, sy] = [x0 + nx * bow * 0.4, y0 + ny * bow * 0.4];
      ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(sx + nx * half, sy + ny * half, mx + nx * half, my + ny * half, x1, y1);
      ctx.bezierCurveTo(mx - nx * half, my - ny * half, sx - nx * half, sy - ny * half, x0, y0);
    }
    ctx.fill('nonzero');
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
  /** Rows of cuts across a shape. `light` 0 leaves the ink, 1 cuts nearly all of it away. */
  comb(shape: readonly Dot[], color: string, lie: number, gap: number, light: (x: number, y: number) => number, bend: (x: number, y: number) => number = () => 0) {
    const [xs, ys] = [shape.map(([x]) => x), shape.map(([, y]) => y)];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const space = Math.max(gap, 3.4 / this.pixel);
    const step = space * 5;
    const [ax, ay] = [Math.cos(lie), Math.sin(lie)];
    const reach = Math.hypot(x1 - x0, y1 - y0) / 2;
    const [rows, columns] = [Math.ceil(reach / space), Math.ceil(reach / step)];
    const bins: Cut[][] = [[], [], []];
    for (let row = -rows; row <= rows; row++) for (let column = -columns; column <= columns; column++) {
      const [u, v] = [(column + wrap(row * 0.38, 1) + (grit(row, column) - 0.5) * 0.4) * step, (row + (grit(column, row) - 0.5) * 0.24) * space];
      const [x, y] = [(x0 + x1) / 2 + ax * u - ay * v, (y0 + y1) / 2 + ay * u + ax * v];
      if (x < x0 - step || x > x1 + step || y < y0 - step || y > y1 + step) continue;
      const tone = clamp(light(x, y));
      if (tone < 0.1) continue;
      const [cx, cy] = polar(step * (0.3 + tone * 0.2), lie + bend(x, y));
      bins[tone < 0.4 ? 0 : tone < 0.7 ? 1 : 2].push([[x - cx, y - cy], [x + cx, y + cy]]);
    }
    this.clip(shape, () => bins.forEach((lines, i) => this.cuts(color, space * [0.26, 0.44, 0.62][i], lines)));
  }
}

// ── Leaves ─────────

/** A leaf along the x axis, one side dark with light veins, the other one cut free. Length 1. */
function leaf(block: Lino, x: number, y: number, long: number, turn: number, { wide = 0.34, flip = false, veins = 5, flat = block.inks.leaf, frill = 0 } = {}) {
  block.at(x, y, long, (l) => {
    const { ink, paper } = l.inks;
    const edge = (side: number, inset = 0): Dot[] =>
      span(9).map((i) => {
        const t = mix(0.02 + inset * 0.4, 1 - inset, i / 8);
        const w = wide * Math.sin(Math.PI * t ** 0.8) ** 0.8 * (1 - inset * 1.7) * (1 + (i % 2 ? frill : -frill));
        return [t, side * Math.max(0, w)];
      });
    l.mass(flat, [...edge(-1), [1.04, 0], ...edge(1).reverse()]);
    const side = flip ? 1 : -1;
    const free = [...edge(side, 0.09), [0.93, side * 0.012] as Dot, [0.08, side * 0.012] as Dot];
    l.fill(paper, free);
    l.clip(free, () => l.under(flat, free));
    const vein = (s: number, by: number): Cut[] => span(veins).map((i) => {
      const t = 0.1 + (i / veins) * 0.72;
      return [[t, s * 0.012], [t + 0.17, s * wide * by * Math.sin(Math.PI * (t + 0.14) ** 0.8) ** 0.8], s * -0.02];
    });
    l.cuts(ink, 0.03, vein(side, 0.9));
    l.cuts(flat, 0.04, vein(-side, 0.86));
    l.cuts(paper, 0.03, [[[0.02, 0], [0.96, 0]]]);
  }, turn);
}

/** One leaf of a cabbage: a fan with a wavy rim around the middle of the head */
function fan(block: Lino, middle: Dot, angle: number, half: number, r: number, flat: string, light: boolean, seed: number) {
  const { ink, paper } = block.inks;
  const rim = (scale: number, spread = 1) =>
    span(11).map((i): Dot => {
      const t = i / 10;
      const a = angle + (t * 2 - 1) * half * spread;
      const wave = 1 + 0.055 * Math.sin(t * 17 + seed * 5) + 0.05 * (grit(i, seed) - 0.5);
      return polar(r * scale * wave * (0.78 + 0.22 * Math.sin(Math.PI * t) ** 0.6), a, ...middle);
    });
  const shape = [...rim(1), polar(r * 0.1, angle + Math.PI, ...middle)];
  block.mass(flat, shape);
  if (light) {
    const free = [...rim(0.93, 0.9), polar(r * 0.16, angle, ...middle)];
    block.fill(paper, free);
    block.clip(free, () => block.under(flat, free));
  }
  const [tone, other] = light ? [ink, paper] : [flat, paper];
  const root = polar(r * 0.2, angle, ...middle);
  const lines: Cut[] = [];
  for (const k of [-3, -2, -1, 1, 2, 3]) {
    const tip = polar(r * (0.9 - Math.abs(k) * 0.035), angle + (k / 3.7) * half, ...middle);
    lines.push([root, tip, k * -0.008]);
    const fork = between(root, tip, 0.56);
    lines.push([fork, polar(r * 0.86, angle + ((k + 0.5) / 3.7) * half, ...middle)]);
  }
  block.cuts(tone, light ? 0.012 : 0.018, lines);
  block.cuts(other, 0.026, [[root, polar(r * 0.9, angle, ...middle)]]);
  if (!light) {
    // Light that catches the rim
    const edge = rim(0.955, 0.86);
    block.cuts(paper, 0.013, span(5).map((i): Cut => [edge[i * 2], edge[i * 2 + 2]]));
  }
}

// ── Vegetables. They stand on y = 0, and one unit is the distance between two beds. ─────────

interface Grower {
  block: Lino;
  /** 0 to 1: how much is ripe */
  harvest: number;
  own: readonly number[];
}
type Motif = (grower: Grower) => void;

function cabbage({ block, own }: Grower, r = 0.42, y = -0.3) {
  const { inks } = block;
  const rings = [[7, 1, 0.62], [6, 0.76, 0.68], [5, 0.55, 0.78], [3, 0.36, 1.1]] as const;
  rings.forEach(([count, far, half], ring) => {
    const start = own[ring % own.length] * TAU;
    // Back leaves first, so that the front ones lie over them
    const order = span(count).sort((a, b) => Math.sin(start + (a / count) * TAU) - Math.sin(start + (b / count) * TAU));
    for (const i of order) {
      const a = start + (i / count) * TAU;
      fan(block, [0, y], a, half, r * far * (ring ? 1 : 0.94 + grit(i, own[0] * 9) * 0.14), ring > 1 && own[4] < 0.45 ? inks.warm : inks.leaf, (i + ring) % 2 === 0, i + ring * 7);
    }
  });
  // The heart, wound up like a rose
  const core = oval(0, y, r * 0.17, r * 0.16);
  block.mass(inks.leaf, core);
  const swirl = span(9).map((i): Dot => polar(r * (0.13 - i * 0.012), own[1] * TAU + i * 0.85, 0, y));
  block.cuts(inks.paper, 0.014, span(8).map((i): Cut => [swirl[i], swirl[i + 1], -0.004]));
}

const hareCabbage: Motif = (grower) => {
  const { block, own } = grower;
  const { ink, paper, warm } = block.inks;
  const flop = own[5] < 0.5;
  for (const side of [-1, 1]) {
    const bent = flop && side > 0;
    const path: Dot[] = bent ? [[0.07, -0.5], [0.13, -0.82], [0.2, -0.97], [0.33, -0.93], [0.4, -0.8]] : [[side * 0.06, -0.5], [side * 0.09, -0.8], [side * 0.13, -1], [side * 0.17, -1.18]];
    const ear = strip(path, bent ? [0.1, 0.15, 0.14, 0.13, 0.02] : [0.1, 0.16, 0.15, 0.02]);
    block.mass(warm, ear);
    const inner = strip(path.map(([x, y]): Dot => [x + 0.008, y + 0.02]), bent ? [0.03, 0.075, 0.07, 0.06, 0.01] : [0.03, 0.08, 0.07, 0.01]);
    block.fill(paper, inner);
    block.clip(inner, () => block.under(warm, inner));
    block.cuts(ink, 0.011, span(4).map((i): Cut => [between(path[1], path[2], i * 0.24), between(path[0], path[1], 0.35 + i * 0.12)]));
    block.cuts(paper, 0.012, span(4).map((i): Cut => {
      const [x, y] = between(path[0], path[2], 0.24 + i * 0.2);
      return [[x + side * 0.066, y], [x + side * 0.054, y + 0.08]];
    }));
  }
  cabbage(grower, 0.43, -0.29);
};

const beans: Motif = ({ block, harvest, own }) => {
  const { ink, paper, warm, leaf: green } = block.inks;
  const top: Dot = [0.02, -1.2];
  const feet = [-0.34, -0.12, 0.13, 0.36];
  const poles = feet.map((x): Dot[] => [[x, 0.05], [mix(x, top[0], 0.5), -0.6], [top[0] + (top[0] - x) * 0.16, -1.34]]);
  for (const pole of poles) block.mass(null, strip(pole, [0.05, 0.045, 0.04]));
  for (const pole of poles) block.cuts(paper, 0.012, [[[pole[0][0] + 0.004, -0.02], pole[1]], [pole[1], pole[2]]]);
  block.mass(warm, oval(top[0], top[1], 0.07, 0.034));
  block.cuts(paper, 0.01, [[[-0.03, -1.21], [0.07, -1.2]], [[-0.03, -1.19], [0.07, -1.18]]]);
  // Shoots wind up the poles
  poles.forEach(([foot, , tip], p) => {
    const on = (t: number): Dot => between(foot, tip, t);
    const wind = span(17).map((i): Dot => {
      const [x, y] = on(0.02 + (i / 16) * 0.88);
      return [x + Math.sin(i * 1.5 + p) * 0.042, y];
    });
    block.mass(null, strip(wind, [0.022]));
    for (const i of [1, 2, 3, 4, 5]) {
      const [x, y] = on(i * 0.155 + (p % 2) * 0.06);
      const side = (i + p) % 2 ? 1 : -1;
      const long = 0.21 - i * 0.012 + grit(i, own[0] * 9 + p) * 0.05;
      leaf(block, x, y, long, side > 0 ? -0.35 + grit(p, i) * 0.8 : Math.PI + 0.35 - grit(p, i) * 0.8, { wide: 0.42, flip: side > 0, veins: 4 });
    }
  });
  for (const i of span(9)) {
    if (i / 9 >= harvest) continue;
    const p = i % 4;
    const [x, y] = between(poles[p][0], poles[p][2], 0.26 + grit(i, own[1] * 9) * 0.42);
    const side = i % 2 ? 1 : -1;
    const pod = strip([[x + side * 0.03, y], [x + side * 0.075, y + 0.08], [x + side * 0.07, y + 0.17], [x + side * 0.03, y + 0.25]], [0.02, 0.055, 0.05, 0.01]);
    block.open(i % 3 ? warm : green, pod, 0.014);
    block.cuts(ink, 0.014, [0.09, 0.14, 0.19].map((dy): Cut => [[x + side * 0.062, y + dy], [x + side * 0.064, y + dy + 0.026]]));
  }
};

const sunflower: Motif = ({ block, own }) => {
  const { ink, paper, warm } = block.inks;
  const lean = (own[0] - 0.5) * 0.24;
  const head: Dot = [lean + 0.05, -0.98];
  const stem: Dot[] = [[0, 0.05], [lean * 0.2 - 0.03, -0.4], [lean * 0.7, -0.74], head];
  block.mass(null, strip(stem, [0.07, 0.055, 0.05, 0.05]));
  block.cuts(paper, 0.013, [[[0.012, 0], [lean * 0.2 - 0.018, -0.38]], [[lean * 0.2 - 0.02, -0.4], [lean * 0.7 + 0.01, -0.72]]]);
  leaf(block, lean * 0.1, -0.2, 0.36, -0.5, { wide: 0.4, flip: true });
  leaf(block, lean * 0.1 - 0.02, -0.34, 0.38, Math.PI + 0.42, { wide: 0.4 });
  leaf(block, lean * 0.4, -0.55, 0.26, -0.75, { wide: 0.4, flip: true, veins: 4 });
  const petals = 17;
  for (const ring of [0, 1]) for (const i of span(petals)) {
    const a = ((i + ring * 0.5) / petals) * TAU + own[1];
    const long = (ring ? 0.27 : 0.32) + grit(i, ring + 3) * 0.03;
    const petal = strip([polar(0.12, a, ...head), polar(long * 0.72, a + 0.05, ...head), polar(long, a, ...head)], [0.05, 0.085, 0.006]);
    if (ring) block.open(warm, petal, 0.013);
    else block.mass(warm, petal);
    block.cuts(ring ? ink : warm, 0.013, [[polar(0.15, a, ...head), polar(long * 0.86, a + 0.03, ...head)]]);
  }
  block.mass(warm, oval(...head, 0.155));
  for (let i = 1; i < 60; i++) {
    const r = 0.0182 * Math.sqrt(i);
    block.dot(i > 34 ? paper : warm, ...polar(r, i * 2.39996, ...head), 0.0032 + r * 0.03);
  }
};

function pumpkin(block: Lino, x: number, y: number, size: number) {
  block.at(x, y, size, (p) => {
    const { ink, paper, warm } = p.inks;
    p.mass(warm, [[-0.5, -0.36], [-0.42, -0.66], [-0.16, -0.76], [0, -0.7], [0.16, -0.76], [0.42, -0.66], [0.5, -0.36], [0.4, -0.08], [0.14, 0], [-0.14, 0], [-0.4, -0.08]]);
    for (const k of [-3, -2, -1, 0, 1, 2, 3]) {
      const [c, w] = [k * 0.135 - Math.sign(k) * k * k * 0.0045, 0.115 - Math.abs(k) * 0.016];
      const rib = strip([[c * 0.62, -0.67 + Math.abs(k) * 0.02], [c * 1.04, -0.5], [c * 1.1, -0.34], [c * 0.98, -0.16], [c * 0.55, -0.03]], [0.02, w, w * 1.1, w, 0.02]);
      p.fill(paper, rib);
      p.clip(rib, () => p.under(warm, rib));
      p.cuts(ink, 0.02, [0.3, 0.75].map((t): Cut => [[c * 1.04 + (t - 0.5) * w, -0.12 - t * 0.08], [c * 1.06 + (t - 0.5) * w * 0.8, -0.42 - t * 0.1], c * -0.05]));
    }
    p.mass(p.inks.leaf, strip([[0, -0.68], [0.02, -0.8], [0.13, -0.88]], [0.14, 0.08, 0.1]));
    p.cuts(p.inks.leaf, 0.02, [[[-0.02, -0.7], [0.02, -0.8]], [[0.03, -0.7], [0.06, -0.8]]]);
  });
}

const pumpkins: Motif = ({ block, own, harvest }) => {
  const { ink, paper, warm } = block.inks;
  leaf(block, -0.26, -0.06, 0.4, Math.PI + 0.55, { wide: 0.5, frill: 0.08 });
  leaf(block, 0.28, -0.04, 0.36, -0.7, { wide: 0.5, flip: true, frill: 0.08 });
  if (harvest > 0.45) pumpkin(block, 0.36, 0.02, 0.42);
  pumpkin(block, -0.04, 0.04, 0.72);
  // Tendril
  const curl = span(16).map((i): Dot => [-0.42 - i * 0.012 + Math.cos(i * 0.9) * (0.05 - i * 0.002), -0.02 - i * 0.016 + Math.sin(i * 0.9) * (0.05 - i * 0.002)]);
  block.cuts(ink, 0.012, span(15).map((i): Cut => [curl[i], curl[i + 1], 0.006]));
  if (own[2] < 0.25) return;
  // A cat that has found the warmest place
  block.at(-0.04, -0.5, 0.42, (cat) => {
    const body: Dot[] = [[-0.62, 0.05], [-0.66, -0.2], [-0.46, -0.44], [-0.1, -0.52], [0.26, -0.44], [0.5, -0.2], [0.56, 0.04], [0, 0.12]];
    const head: Dot[] = [[0.1, -0.3], [0.1, -0.52], [0.13, -0.72], [0.28, -0.6], [0.46, -0.6], [0.6, -0.7], [0.62, -0.48], [0.64, -0.28], [0.5, -0.12], [0.24, -0.12]];
    const tail = strip([[-0.58, -0.08], [-0.86, 0.02], [-0.9, 0.3], [-0.78, 0.46]], [0.16, 0.15, 0.13, 0.08]);
    cat.mass(warm, tail);
    cat.cuts(paper, 0.035, span(5).map((i): Cut => [[-0.98 + (i === 4 ? 0.08 : 0), 0.0 + i * 0.09], [-0.82 + (i === 4 ? 0.06 : 0), 0.02 + i * 0.09]]));
    cat.mass(warm, body);
    cat.comb(body, warm, 0.5, 0.075, (x, y) => 0.75 - (y + 0.3) * 1.4 + x * 0.2, (x) => x * 0.9);
    cat.mass(warm, head);
    cat.cuts(paper, 0.03, [[[0.18, -0.36], [0.3, -0.36], 0.04], [[0.42, -0.36], [0.54, -0.36], 0.04], [[0.36, -0.28], [0.3, -0.22], 0.01], [[0.36, -0.28], [0.42, -0.22], -0.01]]);
    cat.cuts(warm, 0.03, [[[0.36, -0.58], [0.36, -0.46]], [[0.3, -0.57], [0.31, -0.47]], [[0.42, -0.57], [0.41, -0.47]]]);
    cat.cuts(ink, 0.016, [[[0.6, -0.26], [0.86, -0.32]], [[0.6, -0.22], [0.86, -0.2]], [[0.14, -0.26], [-0.1, -0.32]], [[0.14, -0.22], [-0.1, -0.2]]]);
    cat.mass(null, strip([[0.2, 0.02], [0.4, 0.04], [0.56, 0.02]], [0.12, 0.12, 0.1]));
  }, 0, own[2] > 0.6);
};

const leeks: Motif = ({ block, own }) => {
  const { ink, paper, leaf: green } = block.inks;
  for (const [x, size, turn] of [[-0.24, 0.84, -0.1], [0.23, 0.9, 0.1], [0, 1, own[0] * 0.1 - 0.05]] as const) block.at(x, 0.1, size, (l) => {
    for (const [k, far, high] of [[-2, 0.3, -0.62], [2, 0.32, -0.6], [-1, 0.2, -0.84], [1, 0.18, -0.88], [0, 0.03, -0.98]] as const) {
      const blade = strip([[k * 0.012, -0.36], [far * Math.sign(k) * 0.3 + 0.004, mix(-0.36, high, 0.55)], [far * Math.sign(k || 1), high], [far * Math.sign(k || 1) * 1.35, high + Math.abs(k) * 0.09]], [0.07, 0.1, 0.07, 0.006]);
      l.mass(green, blade);
      l.cuts(green, 0.02, [-0.022, 0.006, 0.03].map((dx): Cut => [[k * 0.012 + dx * 0.7, -0.4], [far * Math.sign(k || 1) * 0.82 + dx, high + 0.03 + Math.abs(dx)], k * 0.012]));
    }
    const shaft: Dot[] = [[-0.05, -0.42], [0.05, -0.42], [0.052, -0.1], [0.075, -0.02], [0, 0.02], [-0.075, -0.02], [-0.052, -0.1]];
    l.open(null, shaft, 0.016);
    l.cuts(ink, 0.009, [-0.025, 0, 0.025].map((x0): Cut => [[x0, -0.38], [x0 * 1.1, -0.08]]));
    l.cuts(paper, 0.011, span(7).map((i): Cut => [[(i - 3) * 0.016, 0.01], [(i - 3) * 0.032, 0.085 + grit(i, 4) * 0.03]]));
  }, turn);
};

const carrots: Motif = ({ block, own }) => {
  const { ink, warm, leaf: green } = block.inks;
  const beet = own[3] < 0.4;
  for (const [x, size, turn] of [[-0.25, 0.86, -0.06], [0.25, 0.92, 0.07], [0, 1.05, 0]] as const) block.at(x, 0.02, size, (c) => {
    if (beet) {
      for (const k of [-1, 1, 0]) leaf(c, k * 0.02, -0.02, 0.44 - Math.abs(k) * 0.05, -Math.PI / 2 + k * 0.5, { wide: 0.24, flip: k > 0, frill: 0.08 });
      const root: Dot[] = [[-0.05, -0.03], [0.05, -0.03], [0.115, 0.04], [0.09, 0.13], [0.015, 0.18], [0.012, 0.27], [-0.012, 0.27], [-0.015, 0.18], [-0.09, 0.13], [-0.115, 0.04]];
      c.open(warm, root, 0.014);
      c.cuts(ink, 0.012, [0.02, 0.06, 0.1].map((y): Cut => [[-0.07, y], [0.07, y + 0.004], 0.024]));
      return;
    }
    // Feathers of green
    const lines: Cut[] = [];
    for (const k of [-2, -1, 0, 1, 2]) {
      const tip: Dot = [k * 0.13, -0.56 + Math.abs(k) * 0.07];
      lines.push([[k * 0.01, 0], tip, k * 0.02]);
      for (const i of span(6)) {
        const [px, py] = between([k * 0.01, 0], tip, 0.3 + i * 0.125);
        const far = 0.09 - i * 0.009;
        for (const s of [-1, 1]) lines.push([[px, py], [px + s * far, py - far * 0.72]]);
      }
    }
    if (!c.inks.night) c.cuts(c.inks.paper, 0.05, lines);
    c.cuts(c.inks.night ? green : ink, 0.024, lines);
    if (!c.inks.night) c.cuts(green, 0.009, lines);
    const root: Dot[] = [[-0.055, -0.03], [0.055, -0.03], [0.07, 0.03], [0.05, 0.13], [0.016, 0.26], [0, 0.3], [-0.018, 0.24], [-0.05, 0.13], [-0.07, 0.03]];
    c.open(warm, root, 0.014);
    c.cuts(ink, 0.012, [[[-0.055, 0.03], [0.0, 0.036]], [[0.05, 0.075], [0.005, 0.08]], [[-0.045, 0.12], [-0.005, 0.124]], [[0.03, 0.16], [0, 0.165]]]);
  }, turn);
};

const tomatoes: Motif = ({ block, harvest, own }) => {
  const { ink, paper, warm, leaf: green } = block.inks;
  block.mass(null, strip([[0.05, 0.06], [0.05, -1.02]], [0.036]));
  block.cuts(paper, 0.01, [[[0.05, 0], [0.05, -0.5]], [[0.05, -0.5], [0.05, -1]]]);
  const stem: Dot[] = [[0, 0.04], [-0.04, -0.3], [0.05, -0.56], [0.0, -0.9]];
  block.mass(null, strip(stem, [0.045, 0.04, 0.034, 0.016]));
  const spots = [[-0.04, -0.2, 1], [0.03, -0.38, -1], [0.03, -0.52, 1], [0.03, -0.7, -1], [0.0, -0.86, 1]] as const;
  for (const [i, [x, y, side]] of spots.entries()) for (const [far, tilt] of [[1, 0], [0.72, 0.7], [0.72, -0.7]]) leaf(block, x + side * (tilt ? 0.08 : 0), y - (tilt ? 0.02 : 0), 0.27 * far - i * 0.014, (side > 0 ? 0 : Math.PI) + side * (-0.25 + tilt), { wide: 0.3, flip: side > 0, veins: 4, frill: 0.14 });
  for (const [i, [x, y, r]] of ([[-0.17, -0.3, 0.1], [0.2, -0.44, 0.092], [-0.11, -0.52, 0.08], [0.17, -0.14, 0.1], [0.15, -0.72, 0.066], [-0.24, -0.1, 0.085]] as const).entries()) {
    if (i / 6 >= harvest) continue;
    const ripe = i % 3 !== 2 || own[1] < 0.5;
    block.mass(ripe ? warm : green, oval(x, y, r, r * 0.9));
    const free = oval(x + r * 0.08, y + r * 0.1, r * 0.8, r * 0.7);
    block.fill(paper, free);
    block.clip(free, () => block.under(ripe ? warm : green, free));
    block.cuts(ink, 0.014, [[[x + r * 0.62, y + r * 0.4], [x + r * 0.62, y - r * 0.3], -r * 0.1], [[x + r * 0.36, y + r * 0.62], [x + r * 0.4, y + r * 0.05], -r * 0.1]]);
    block.cuts(paper, 0.02, [[[x - r * 0.5, y + r * 0.1], [x - r * 0.3, y - r * 0.35], r * 0.1]]);
    block.cuts(ink, 0.02, span(5).map((k): Cut => [[x, y - r * 0.8], polar(r * 0.62, -Math.PI / 2 + (k - 2) * 0.95, x, y - r * 0.62)]));
  }
};

const artichoke: Motif = ({ block, own }) => {
  const { paper, warm, leaf: green } = block.inks;
  block.mass(null, strip([[0, 0.05], [0.02, -0.3], [0, -0.62]], [0.07, 0.055, 0.06]));
  block.cuts(paper, 0.012, [[[0.01, 0], [0.024, -0.3]], [[0.024, -0.3], [0.004, -0.58]]]);
  for (const [y, turn, long] of [[-0.06, -0.42, 0.46], [-0.06, Math.PI + 0.42, 0.46], [-0.24, -0.72, 0.36], [-0.22, Math.PI + 0.66, 0.36]] as const) leaf(block, 0.01, y, long, turn, { wide: 0.26, flip: turn < 0, veins: 6, frill: 0.24 });
  const bloom = own[2] < 0.6;
  if (bloom) for (const i of span(13)) {
    const a = -Math.PI / 2 + (i - 6) * 0.13;
    const tuft = strip([polar(0.1, a, 0, -0.76), polar(0.34 - Math.abs(i - 6) * 0.008, a, 0, -0.76)], [0.02, 0.034]);
    if (i % 2) block.mass(warm, tuft);
    else block.open(warm, tuft, 0.01);
  }
  for (const [ring, [count, y, wide, r]] of ([[3, -0.92, 0.09, 0.13], [4, -0.86, 0.15, 0.135], [5, -0.77, 0.18, 0.14], [4, -0.68, 0.15, 0.14], [3, -0.6, 0.09, 0.13]] as const).entries()) for (const i of span(count)) {
    const x = (i - (count - 1) / 2) * ((wide * 2) / count) * 1.02;
    if (bloom && ring < 1) continue;
    const scale: Dot[] = [[x - 0.056, y + 0.07], [x - 0.062, y - 0.01], [x, y - r * 0.7], [x + 0.062, y - 0.01], [x + 0.056, y + 0.07], [x, y + 0.1]];
    block.mass(green, scale);
    block.cuts(green, 0.026, [[[x - 0.026, y + 0.03], [x - 0.008, y - 0.06], -0.012], [[x + 0.026, y + 0.03], [x + 0.008, y - 0.06], 0.012]]);
  }
};

const chard: Motif = ({ block, own }) => {
  const { ink, paper, warm, leaf: green } = block.inks;
  for (const [k, turn, long] of [[0, -0.95, 0.52], [1, 0.95, 0.5], [2, -0.45, 0.72], [3, 0.5, 0.7], [4, own[0] * 0.2 - 0.1, 0.84]] as const) block.at(0, 0.05, long, (c) => {
    const blade: Dot[] = [[0.04, -0.3], [0.2, -0.34], [0.25, -0.46], [0.22, -0.56], [0.27, -0.68], [0.2, -0.8], [0.2, -0.92], [0.08, -1.02], [0, -1.04], [-0.1, -1], [-0.19, -0.9], [-0.19, -0.78], [-0.27, -0.66], [-0.21, -0.55], [-0.25, -0.43], [-0.18, -0.33], [-0.04, -0.3]];
    c.mass(green, blade);
    const right = k % 2 ? 1 : -1;
    const free: Dot[] = [[0.03, -0.35], [0.17, -0.38], [0.2, -0.46], [0.17, -0.56], [0.22, -0.68], [0.15, -0.79], [0.15, -0.89], [0.05, -0.97], [0.012, -0.6]].map(([x, y]): Dot => [x * right, y]);
    c.fill(paper, free);
    c.clip(free, () => c.under(green, free));
    const veins = (s: number): Cut[] => span(5).map((i) => [[s * 0.012, -0.36 - i * 0.12], [s * (0.18 - i * 0.012), -0.45 - i * 0.115], s * 0.012]);
    c.cuts(ink, 0.022, veins(right));
    c.cuts(green, 0.026, veins(-right));
    // The thick rib is the best part
    const rib = strip([[0, 0], [0.012, -0.4], [0, -0.96]], [0.085, 0.066, 0.01]);
    c.open(warm, rib, 0.012);
  }, turn);
};

const strawberries: Motif = ({ block, harvest, own }) => {
  const { ink, paper, warm } = block.inks;
  for (const [x, turn, long] of [[-0.05, Math.PI + 0.3, 0.3], [0.05, -0.3, 0.3], [-0.04, Math.PI + 1, 0.3], [0.04, -1, 0.3], [0, -Math.PI / 2, 0.34]] as const) leaf(block, x, -0.04, long, turn, { wide: 0.44, flip: turn < 0 && turn > -1.2, veins: 4, frill: 0.12 });
  for (const [i, [x, y]] of ([[-0.2, -0.05], [0.18, -0.02], [0.0, 0.03], [0.33, 0.04], [-0.34, 0.04]] as const).entries()) {
    if (i / 5 >= harvest) continue;
    const r = 0.075 + grit(i, own[0] * 7) * 0.018;
    const berry: Dot[] = [[x - r, y - r * 0.5], [x - r * 0.4, y - r], [x + r * 0.4, y - r], [x + r, y - r * 0.5], [x + r * 0.6, y + r * 0.6], [x, y + r * 1.25], [x - r * 0.6, y + r * 0.6]];
    block.open(warm, berry, 0.016);
    block.cuts(ink, 0.012, [[-0.5, -0.3], [0, -0.35], [0.5, -0.3], [-0.26, 0.1], [0.28, 0.1], [0, 0.5]].map(([dx, dy]): Cut => [[x + dx * r, y + dy * r], [x + dx * r, y + dy * r + r * 0.26]]));
    block.cuts(ink, 0.028, span(5).map((k): Cut => [[x, y - r * 0.96], polar(r * 0.72, -Math.PI / 2 + (k - 2) * 0.72, x, y - r * 0.92)]));
    block.cuts(paper, 0.016, [[[x + r * 0.62, y + r * 0.2], [x + r * 0.78, y - r * 0.3], 0.004]]);
  }
};

// ── Those who live in the garden ─────────

const robin = (block: Lino, x: number, y: number, size: number, mirror = false) =>
  block.at(x, y, size, (b) => {
    const { ink, paper, warm } = b.inks;
    b.cuts(ink, 0.05, [[[-0.06, -0.1], [-0.1, 0.04]], [[0.1, -0.1], [0.08, 0.04]]]);
    b.mass(warm, strip([[-0.3, -0.26], [-0.7, -0.12], [-0.86, -0.04]], [0.2, 0.15, 0.13]));
    const body: Dot[] = [[-0.44, -0.24], [-0.36, -0.52], [-0.06, -0.74], [0.02, -0.96], [0.24, -1.06], [0.46, -0.98], [0.52, -0.78], [0.5, -0.52], [0.36, -0.22], [0.06, -0.06], [-0.24, -0.1]];
    b.mass(warm, body);
    const breast: Dot[] = [[0.3, -0.92], [0.45, -0.94], [0.47, -0.74], [0.45, -0.5], [0.28, -0.26], [0.06, -0.24], [0.02, -0.46], [0.14, -0.66]];
    b.fill(paper, breast);
    b.clip(breast, () => b.under(warm, breast));
    b.cuts(ink, 0.03, [[[0.4, -0.5], [0.3, -0.36]], [[0.26, -0.58], [0.2, -0.42]], [[0.42, -0.7], [0.36, -0.58]]]);
    b.cuts(paper, 0.05, [[[-0.04, -0.62], [-0.4, -0.28], -0.04], [[0, -0.52], [-0.34, -0.2], -0.04], [[-0.4, -0.18], [-0.76, -0.08]]]);
    b.poly(ink, [0.5, -0.92], [0.7, -0.84], [0.5, -0.8]);
    b.dot(paper, 0.32, -0.94, 0.05);
    b.dot(ink, 0.33, -0.94, 0.028);
  }, 0, mirror);

const spade: Motif = ({ block, own }) => {
  const { ink, paper, warm } = block.inks;
  const turn = (own[0] - 0.5) * 0.24;
  block.at(0, 0.05, 1, (b) => {
    b.mass(null, strip([[0, 0], [0, -0.8]], [0.05]));
    b.cuts(paper, 0.013, [[[0.004, -0.2], [0.004, -0.74]]]);
    b.mass(warm, strip([[-0.02, -0.78], [-0.105, -0.88], [-0.1, -0.93]], [0.045]), strip([[0.02, -0.78], [0.105, -0.88], [0.1, -0.93]], [0.045]), strip([[-0.13, -0.93], [0.13, -0.93]], [0.055]));
    b.cuts(paper, 0.012, [[[-0.1, -0.94], [0.1, -0.94]]]);
    const blade: Dot[] = [[-0.15, -0.24], [-0.06, -0.27], [0, -0.34], [0.06, -0.27], [0.15, -0.24], [0.15, -0.02], [0, 0.02], [-0.15, -0.02]];
    b.mass(null, blade);
    b.cuts(paper, 0.022, [[[-0.11, -0.2], [-0.11, -0.04]], [[-0.06, -0.2], [-0.07, -0.04]], [[0.1, -0.2], [0.11, -0.06]]]);
  }, turn);
  const [hx, hy] = [Math.sin(turn) * 0.93, 0.05 - Math.cos(turn) * 0.965];
  robin(block, hx, hy, 0.27, own[1] < 0.5);
  // Dug earth
  const heap: Dot[] = [[-0.34, 0.06], [-0.26, -0.05], [-0.12, -0.08], [0.04, -0.06], [0.2, -0.1], [0.32, 0], [0.36, 0.07]];
  block.mass(null, heap);
  block.cuts(paper, 0.014, span(7).map((i): Cut => [[-0.24 + i * 0.08, -0.02 + (i % 2) * 0.03], [-0.19 + i * 0.08, -0.03 + (i % 2) * 0.03]]));
  block.cuts(ink, 0.03, [[[0.42, 0], [0.45, -0.01]], [[-0.42, 0.01], [-0.39, 0]]]);
};

/** A basket with what is ripe. The middle of its rim is at (0, 0). */
function basket(block: Lino, x: number, y: number, size: number, harvest: number, handle = true) {
  block.at(x, y, size, (b) => {
    const { ink, paper, warm, leaf: green } = b.inks;
    if (handle) b.mass(warm, strip([[-0.44, 0], [-0.34, -0.42], [0, -0.58], [0.34, -0.42], [0.44, 0]], [0.06]));
    if (harvest > 0.3) for (const [px, py, r, color] of [[-0.24, -0.06, 0.17, green], [0.24, -0.06, 0.16, warm], [0, -0.12, 0.18, warm]] as const) {
      b.open(color, oval(px, py, r), 0.018);
      b.cuts(ink, 0.03, [[[px + r * 0.5, py + r * 0.4], [px + r * 0.5, py - r * 0.4], -0.03]]);
    }
    if (harvest > 0.6) for (const s of [-1, 1]) leaf(b, s * 0.1, -0.12, 0.36, -Math.PI / 2 + s * 0.6, { wide: 0.26, flip: s > 0, veins: 4 });
    const body: Dot[] = [[-0.52, -0.02], [0, 0.02], [0.52, -0.02], [0.44, 0.28], [0.34, 0.42], [0, 0.45], [-0.34, 0.42], [-0.44, 0.28]];
    b.mass(warm, body);
    b.clip(body, () => {
      const weave: Cut[] = [];
      for (const row of span(4)) for (const i of span(8)) {
        const px = -0.5 + (i + (row % 2) / 2) * 0.14;
        weave.push([[px, 0.07 + row * 0.1], [px + 0.115, 0.075 + row * 0.1], 0.012]);
      }
      b.cuts(warm, 0.06, weave);
    });
    b.cuts(paper, 0.03, [[[-0.48, 0], [0, 0.035], -0.01], [[0.48, 0], [0, 0.035], 0.01]]);
  });
}

function strawHat(block: Lino, x: number, y: number, size: number, turn = 0) {
  block.at(x, y, size, (h) => {
    const { ink, paper, warm } = h.inks;
    const brim: Dot[] = [[-1, 0.06], [-0.84, -0.14], [-0.4, -0.28], [0, -0.32], [0.4, -0.28], [0.84, -0.14], [1, 0.06], [0.78, 0.22], [0.36, 0.3], [0, 0.32], [-0.36, 0.3], [-0.78, 0.22]];
    h.open(warm, brim, 0.018);
    h.cuts(ink, 0.03, span(26).map((i): Cut => {
      const a = (i / 26) * TAU;
      return [[Math.cos(a) * 0.92, Math.sin(a) * 0.27], [Math.cos(a) * (i % 2 ? 0.5 : 0.66), Math.sin(a) * (i % 2 ? 0.13 : 0.18)]];
    }));
    const crown: Dot[] = [[-0.5, 0.04], [-0.46, -0.3], [-0.26, -0.52], [0, -0.56], [0.26, -0.52], [0.46, -0.3], [0.5, 0.04], [0, 0.14]];
    h.mass(warm, crown);
    h.cuts(warm, 0.05, span(7).map((i): Cut => [[(i - 3) * 0.13, -0.14], [(i - 3) * 0.085, -0.47], (i - 3) * -0.01]));
    h.fill(paper, strip([[-0.49, -0.05], [-0.26, 0.045], [0, 0.075], [0.26, 0.045], [0.49, -0.05]], [0.08, 0.1, 0.1]));
    h.cuts(ink, 0.03, [-0.3, -0.1, 0.1, 0.3].map((px): Cut => [[px - 0.04, 0.075 - px * px * 0.4], [px + 0.06, 0.03 - px * px * 0.4]]));
  }, turn);
}

/** Somebody seen from behind, 1 unit from the ground to the shoulders */
const gardener: Motif = ({ block, harvest, own }) => {
  const { paper, warm, leaf: green } = block.inks;
  if (own[4] < 0.42) {
    // On the knees, busy with something nobody can see
    for (const s of [-1, 1]) {
      const sole = oval(s * 0.13, 0.0, 0.085, 0.075);
      block.mass(warm, sole);
      block.cuts(warm, 0.018, [-0.03, 0, 0.03].map((dy): Cut => [[s * 0.13 - 0.05, dy], [s * 0.13 + 0.05, dy]]));
    }
    const seat: Dot[] = [[-0.29, -0.04], [-0.31, -0.2], [-0.22, -0.34], [0.22, -0.34], [0.31, -0.2], [0.29, -0.04], [0, -0.02]];
    block.mass(green, seat);
    block.comb(seat, green, 1.57, 0.034, (x) => 0.25 + Math.abs(x) * 2.2, (x) => -x * 1.4);
    const back: Dot[] = [[-0.23, -0.26], [-0.24, -0.44], [-0.17, -0.62], [0, -0.67], [0.17, -0.62], [0.24, -0.44], [0.23, -0.26], [0, -0.22]];
    for (const s of [-1, 1]) block.mass(null, strip([[s * 0.17, -0.56], [s * 0.3, -0.4], [s * 0.36, -0.22]], [0.13, 0.11, 0.09]));
    block.mass(null, back);
    block.cuts(paper, 0.016, [[[-0.19, -0.46], [-0.18, -0.3]], [[0.19, -0.46], [0.18, -0.3]], [[-0.1, -0.34], [-0.12, -0.27]], [[0.1, -0.34], [0.12, -0.27]]]);
    for (const s of [-1, 1]) block.open(warm, strip([[s * 0.09, -0.62], [0, -0.42], [-s * 0.1, -0.26]], [0.034]), 0.01);
    strawHat(block, 0, -0.68, 0.37, 0.05);
    basket(block, 0.5, -0.1, 0.26, harvest);
    return;
  }
  const hoe = own[5] < 0.6;
  for (const s of [-1, 1]) block.mass(null, [[s * 0.03, -0.12], [s * 0.15, -0.12], [s * 0.16, 0.0], [s * 0.2, 0.03], [s * 0.04, 0.04]]);
  const legs: Dot[] = [[-0.17, -0.5], [0.17, -0.5], [0.185, -0.3], [0.165, -0.08], [0.035, -0.08], [0, -0.34], [-0.035, -0.08], [-0.165, -0.08], [-0.185, -0.3]];
  block.mass(green, legs);
  block.comb(legs, green, 1.57, 0.032, (x) => 0.35 + Math.abs(Math.abs(x) - 0.1) * 5, (x) => x * -0.4);
  block.open(warm, [[0.05, -0.42], [0.13, -0.42], [0.125, -0.32], [0.05, -0.32]], 0.01);
  // Arms: one with a tool, one with a basket or on the hip
  const right = strip([[0.17, -0.8], [0.29, -0.66], [0.33, -0.62]], [0.13, 0.1, 0.08]);
  const left = strip([[-0.17, -0.8], [-0.27, -0.62], [-0.27, -0.44]], [0.13, 0.1, 0.08]);
  if (hoe) {
    block.mass(null, strip([[0.36, 0.06], [0.35, -1.12]], [0.034]));
    block.cuts(paper, 0.01, [[[0.36, 0], [0.357, -0.5]], [[0.357, -0.56], [0.35, -1.06]]]);
    block.mass(null, [[0.33, -0.02], [0.4, -0.02], [0.52, 0.03], [0.5, 0.08], [0.36, 0.05]]);
  }
  block.mass(null, right, left);
  const coat: Dot[] = [[-0.1, -0.9], [0.1, -0.9], [0.2, -0.83], [0.2, -0.64], [0.19, -0.44], [0, -0.42], [-0.19, -0.44], [-0.2, -0.64], [-0.2, -0.83]];
  block.mass(null, coat);
  block.cuts(paper, 0.014, [[[-0.17, -0.7], [-0.16, -0.5]], [[0.17, -0.7], [0.16, -0.5]], [[-0.12, -0.56], [-0.12, -0.47]], [[0.12, -0.56], [0.12, -0.47]], [[-0.24, -0.66], [-0.27, -0.52]], [[0.22, -0.74], [0.29, -0.66]]]);
  for (const s of [-1, 1]) block.open(warm, strip([[s * 0.1, -0.88], [0, -0.68], [-s * 0.09, -0.45]], [0.036]), 0.01);
  for (const [x, y] of [[0.35, -0.61], [-0.27, -0.41]]) block.open(green, oval(x, y, 0.046), 0.012);
  if (own[3] < harvest) basket(block, -0.3, -0.24, 0.32, harvest);
  // Hair under the hat
  if (own[2] < 0.5) block.mass(warm, strip([[0, -0.9], [0.01, -0.76], [-0.01, -0.62]], [0.12, 0.08, 0.02]));
  else block.mass(warm, oval(0, -0.88, 0.09, 0.06));
  block.cuts(warm, 0.012, [-0.02, 0.02].map((x): Cut => [[x, -0.88], [x * 0.5, -0.74]]));
  strawHat(block, 0, -0.96, 0.4, (own[1] - 0.5) * 0.16);
};

const barrow: Motif = ({ block, harvest, own }) => {
  const { ink, paper, warm, leaf: green } = block.inks;
  block.at(0, 0, 1, (b) => {
    if (harvest > 0.25) {
      leaf(b, 0.16, -0.42, 0.4, -1.1, { wide: 0.3, flip: true });
      leaf(b, -0.2, -0.42, 0.42, -2.1, { wide: 0.3 });
      b.at(0, -0.4, 0.5, (c) => cabbage({ block: c, harvest, own }, 0.42, -0.16));
      pumpkin(b, 0.24, -0.36, 0.3);
      if (harvest > 0.6) for (const i of [0, 1, 2]) b.open(warm, strip([[-0.18 - i * 0.05, -0.36], [-0.32 - i * 0.05, -0.56 + i * 0.05], [-0.42 - i * 0.04, -0.66 + i * 0.07]], [0.08, 0.06, 0.01]), 0.014);
    }
    b.mass(null, strip([[-0.62, -0.42], [-0.2, -0.24], [0.42, -0.1]], [0.045, 0.05, 0.05]));
    b.mass(null, strip([[-0.18, -0.2], [-0.24, 0.03]], [0.05]));
    const tray: Dot[] = [[-0.38, -0.4], [0.06, -0.38], [0.46, -0.42], [0.34, -0.2], [0.26, -0.13], [-0.12, -0.13], [-0.24, -0.18]];
    b.mass(green, tray);
    b.comb(tray, green, 0.06, 0.05, (x, y) => 0.8 - (y + 0.4) * 2 - x * 0.4);
    b.cuts(paper, 0.02, [[[-0.36, -0.385], [0.42, -0.4], -0.02]]);
    b.mass(warm, oval(0.42, -0.08, 0.125));
    b.dot(paper, 0.42, -0.08, 0.085);
    b.cuts(ink, 0.03, span(6).map((i): Cut => [[0.42, -0.08], polar(0.1, (i / 6) * TAU + own[0], 0.42, -0.08)]));
    b.dot(ink, 0.42, -0.08, 0.028);
  }, 0, own[6] < 0.5);
};

const bucket: Motif = ({ block, own }) => {
  const { ink, paper, warm, leaf: green } = block.inks;
  const toad = own[0] < 0.55;
  if (toad) {
    const brow: Dot[] = [[-0.2, -0.36], [-0.2, -0.46], [-0.15, -0.55], [-0.08, -0.52], [0.08, -0.52], [0.15, -0.55], [0.2, -0.46], [0.2, -0.36]];
    block.mass(green, brow);
    block.cuts(green, 0.022, [[[-0.12, -0.42], [0.12, -0.42], -0.02], [[-0.03, -0.49], [0.03, -0.49]]]);
    for (const s of [-1, 1]) {
      block.dot(paper, s * 0.135, -0.5, 0.034);
      block.dot(ink, s * 0.135, -0.5, 0.026, 0.012);
    }
  } else for (const s of [-1, 0, 1]) leaf(block, s * 0.06, -0.36, 0.3, -Math.PI / 2 + s * 0.6, { wide: 0.32, flip: s > 0, veins: 4 });
  block.cuts(ink, 0.024, [[[-0.25, -0.38], [-0.3, -0.16], 0.1], [[0.25, -0.38], [-0.3, -0.16], -0.17]]);
  const body: Dot[] = [[-0.26, -0.39], [0, -0.37], [0.26, -0.39], [0.22, -0.16], [0.18, 0.03], [0, 0.055], [-0.18, 0.03], [-0.22, -0.16]];
  block.mass(warm, body);
  block.cuts(paper, 0.024, [[[-0.24, -0.38], [0, -0.352], -0.008], [[0.24, -0.38], [0, -0.352], 0.008]]);
  block.cuts(warm, 0.03, [[[-0.17, -0.31], [-0.125, 0]], [[-0.1, -0.3], [-0.08, 0.02]], [[-0.03, -0.3], [-0.03, 0.03]]]);
  block.cuts(paper, 0.014, [[[0.15, -0.3], [0.12, -0.06]], [[0.1, -0.3], [0.085, -0.16]]]);
  for (const s of [-1, 1]) block.dot(ink, s * 0.25, -0.35, 0.03);
  if (toad) for (const s of [-1, 1]) block.mass(green, oval(s * 0.1, -0.365, 0.045, 0.026));
};

const wateringCan: Motif = ({ block, own }) => {
  const { ink, paper, warm } = block.inks;
  block.at(0, 0, 1, (b) => {
    b.mass(warm, strip([[0.16, -0.12], [0.34, -0.28], [0.46, -0.48]], [0.1, 0.06, 0.05]));
    b.mass(warm, [[0.38, -0.46], [0.5, -0.58], [0.58, -0.52], [0.5, -0.42]]);
    const rain: Cut[] = span(6).map((i) => [[0.52 + i * 0.025, -0.46 + i * 0.01], [0.62 + i * 0.05, -0.24 + i * 0.03], -0.03]);
    b.cuts(ink, 0.014, rain);
    b.cuts(ink, 0.034, [[[-0.18, -0.34], [0.12, -0.5], -0.13], [[-0.2, -0.3], [-0.2, -0.04], 0.15]]);
    const body: Dot[] = [[-0.2, -0.36], [0, -0.39], [0.2, -0.36], [0.23, -0.16], [0.24, 0.02], [0, 0.05], [-0.24, 0.02], [-0.23, -0.16]];
    b.mass(warm, body);
    b.cuts(paper, 0.024, [[[-0.16, -0.32], [0.18, -0.32], -0.018]]);
    b.cuts(warm, 0.03, [[[-0.17, -0.26], [-0.17, -0.02]], [[-0.1, -0.25], [-0.1, 0]], [[-0.03, -0.25], [-0.03, -0.06]]]);
    b.cuts(paper, 0.016, [[[0.17, -0.26], [0.185, -0.04]]]);
    if (own[3] < 0.5) robin(b, -0.02, -0.38, 0.2, own[4] < 0.5);
  }, 0, own[1] < 0.5);
};

const hen: Motif = ({ block, own }) => {
  const { ink, paper, warm } = block.inks;
  block.at(0, 0.03, 0.62, (b) => {
    b.cuts(ink, 0.04, [[[-0.04, -0.2], [-0.08, 0.0]], [[0.12, -0.2], [0.12, 0]], [[-0.1, 0], [0.02, 0.01]], [[0.1, 0], [0.22, 0.01]]]);
    for (const i of span(4)) b.mass(warm, strip([[-0.36, -0.5], [-0.58, -0.66 - i * 0.05], [-0.7 + i * 0.09, -0.86 - i * 0.05]], [0.14, 0.14, 0.03]));
    const body: Dot[] = [[-0.5, -0.56], [-0.4, -0.28], [-0.1, -0.12], [0.24, -0.18], [0.42, -0.42], [0.44, -0.7], [0.5, -0.88], [0.42, -1], [0.28, -0.98], [0.18, -0.8], [0, -0.62], [-0.26, -0.6]];
    b.mass(null, body);
    const scales: Cut[] = [];
    for (const row of span(5)) for (const i of span(6)) scales.push([[-0.34 + i * 0.13 + (row % 2) * 0.06, -0.54 + row * 0.08], [-0.27 + i * 0.13 + (row % 2) * 0.06, -0.54 + row * 0.08], 0.03]);
    b.clip(body, () => b.cuts(paper, 0.022, [...scales, ...span(5).map((i): Cut => [[0.3 + i * 0.03, -0.86 + i * 0.03], [0.22 + i * 0.04, -0.7 + i * 0.04]])]));
    b.mass(warm, [[0.28, -0.98], [0.28, -1.1], [0.35, -1.04], [0.4, -1.13], [0.44, -1.03], [0.52, -1.06], [0.47, -0.95]]);
    b.fill(warm, [[0.45, -0.84], [0.5, -0.76], [0.46, -0.72], [0.42, -0.78]]);
    b.poly(ink, [0.48, -0.92], [0.62, -0.86], [0.48, -0.82]);
    b.dot(paper, 0.41, -0.92, 0.03);
    b.dot(ink, 0.415, -0.92, 0.015);
    // Peas for somebody who works hard
    for (const x of [0.6, 0.72, 0.68]) b.dot(ink, x, -0.03 - (x === 0.68 ? 0.05 : 0), 0.022);
  }, 0, own[0] < 0.5);
};

const snail: Motif = ({ block, own }) => block.at(0, 0.05, 0.26, (b) => {
  const { ink, paper, warm } = b.inks;
  b.mass(null, [[-0.6, 0], [-0.4, -0.12], [0.2, -0.14], [0.46, -0.34], [0.64, -0.46], [0.78, -0.36], [0.74, -0.18], [0.56, 0]]);
  b.cuts(ink, 0.05, [[[0.66, -0.42], [0.66, -0.7]], [[0.74, -0.38], [0.84, -0.64]]]);
  for (const [x, y] of [[0.66, -0.7], [0.84, -0.64]]) b.dot(ink, x, y, 0.045);
  const shell = oval(-0.06, -0.42, 0.42, 0.38);
  b.mass(warm, shell);
  const coil = span(18).map((i): Dot => polar(0.35 - i * 0.018, 0.9 + i * 0.6, -0.06, -0.42));
  b.cuts(warm, 0.085, span(17).map((i): Cut => [coil[i], coil[i + 1], -0.03]));
  b.dot(paper, 0.62, -0.28, 0.02);
}, 0, own[0] < 0.5);

const hedgehog: Motif = ({ block, own }) => block.at(0, 0.04, 0.32, (b) => {
  const { ink, paper, warm } = b.inks;
  b.mass(warm, [[-0.7, -0.04], [-0.72, -0.4], [-0.4, -0.72], [0.04, -0.72], [0.36, -0.46], [0.56, -0.3], [0.8, -0.14], [0.76, -0.04], [0.3, 0.02], [-0.4, 0.02]]);
  const spikes: Cut[] = [];
  for (const ring of span(4)) for (const i of span(10)) {
    const a = Math.PI * (0.98 + ((i + (ring % 2) / 2) / 10) * 0.86);
    spikes.push([polar(0.2 + ring * 0.13, a, -0.1, -0.06), polar(0.36 + ring * 0.15, a - 0.1, -0.12, -0.06)]);
  }
  b.cuts(warm, 0.045, spikes);
  b.fill(warm, [[0.36, -0.34], [0.54, -0.26], [0.72, -0.12], [0.56, -0.04], [0.36, -0.06]]);
  b.dot(ink, 0.8, -0.13, 0.055);
  b.dot(ink, 0.55, -0.18, 0.032);
  // An apple that came along
  if (own[1] < 0.5) {
    b.open(warm, oval(-0.24, -0.78, 0.15, 0.14), 0.016);
    b.cuts(ink, 0.04, [[[-0.24, -0.88], [-0.2, -1]]]);
    b.cuts(paper, 0.03, [[[-0.32, -0.74], [-0.3, -0.84]]]);
  }
}, 0, own[0] < 0.5);

const mole: Motif = ({ block }) => {
  const { ink, paper, warm } = block.inks;
  block.at(0, 0.05, 0.36, (b) => {
    b.mass(null, [[-0.24, 0], [-0.26, -0.34], [-0.14, -0.58], [0, -0.64], [0.14, -0.58], [0.26, -0.34], [0.24, 0]]);
    b.comb([[-0.24, 0], [-0.26, -0.34], [-0.14, -0.58], [0, -0.64], [0.14, -0.58], [0.26, -0.34], [0.24, 0]], paper, 1.57, 0.09, (x, y) => (Math.abs(x) > 0.12 ? 0.5 : 0) - y * 0.2);
    b.open(warm, oval(0, -0.4, 0.07, 0.055), 0.01);
    // Spectacles would help
    b.cuts(paper, 0.03, [[[-0.16, -0.49], [-0.08, -0.49], 0.02], [[0.08, -0.49], [0.16, -0.49], 0.02]]);
    for (const s of [-1, 1]) {
      const paw: Dot[] = [[s * 0.2, -0.06], [s * 0.24, -0.22], [s * 0.34, -0.28], [s * 0.46, -0.24], [s * 0.48, -0.1], [s * 0.36, 0]];
      b.open(warm, paw, 0.012);
      b.cuts(ink, 0.024, [0.3, 0.36, 0.42].map((x): Cut => [[s * x, -0.25], [s * (x - 0.02), -0.14]]));
    }
    const heap: Dot[] = [[-0.86, 0.1], [-0.64, -0.08], [-0.4, -0.12], [-0.1, -0.04], [0.16, -0.1], [0.46, -0.08], [0.7, -0.1], [0.9, 0.1]];
    b.mass(null, heap);
    b.cuts(paper, 0.03, span(9).map((i): Cut => [[-0.66 + i * 0.16, 0.0 + (i % 3) * 0.03], [-0.56 + i * 0.16, -0.01 + (i % 3) * 0.03]]));
  });
};

const blackbird: Motif = ({ block, own }) => block.at(0, 0.05, 0.42, (b) => {
  const { ink, paper, warm } = b.inks;
  b.cuts(ink, 0.034, [[[-0.04, -0.2], [-0.02, 0.02]], [[0.08, -0.2], [0.12, 0.02]]]);
  const body: Dot[] = [[-0.86, -0.5], [-0.5, -0.48], [-0.2, -0.56], [0.1, -0.54], [0.26, -0.6], [0.42, -0.54], [0.46, -0.4], [0.32, -0.24], [0.04, -0.14], [-0.26, -0.2], [-0.52, -0.36], [-0.84, -0.42]];
  b.mass(null, body);
  b.cuts(paper, 0.026, [[[0.02, -0.46], [-0.42, -0.4], 0.02], [[0.04, -0.38], [-0.34, -0.33], 0.02], [[0.04, -0.3], [-0.22, -0.26], 0.02], [[-0.5, -0.44], [-0.8, -0.46]]]);
  b.open(warm, [[0.45, -0.5], [0.66, -0.36], [0.44, -0.4]], 0.01);
  b.dot(warm, 0.34, -0.48, 0.042);
  b.dot(ink, 0.345, -0.48, 0.022);
  // The worm has other plans
  b.cuts(ink, 0.034, [[[0.64, -0.36], [0.72, -0.16], 0.04], [[0.72, -0.16], [0.68, 0.04], -0.04]]);
}, 0, own[0] < 0.5);

const seedlings: Motif = ({ block }) => {
  for (const x of [-0.24, -0.08, 0.08, 0.24]) {
    const { ink } = block.inks;
    block.cuts(ink, 0.016, [[[x, 0.03], [x, -0.09]]]);
    for (const s of [-1, 1]) leaf(block, x, -0.08, 0.1, s > 0 ? -0.6 : Math.PI + 0.6, { wide: 0.4, flip: s > 0, veins: 2 });
  }
};

const flyer = (block: Lino, x: number, y: number, kind: number, turn: number) => block.at(x, y, 0.13, (b) => {
  const { ink, paper, warm } = b.inks;
  if (kind < 0.5) {
    for (const s of [-1, 1]) {
      b.mass(warm, [[0, -0.1], [s * 0.36, -0.7], [s * 0.86, -0.72], [s * 0.86, -0.24], [s * 0.4, 0.04]], [[0, 0], [s * 0.44, 0.08], [s * 0.62, 0.4], [s * 0.34, 0.66], [s * 0.06, 0.3]]);
      b.cuts(warm, 0.1, [[[s * 0.12, -0.16], [s * 0.7, -0.56]], [[s * 0.16, -0.08], [s * 0.72, -0.26]], [[s * 0.12, 0.1], [s * 0.42, 0.42]]]);
      b.dot(paper, s * 0.72, -0.56, 0.06);
      b.cuts(ink, 0.05, [[[0, -0.3], [s * 0.22, -0.72], s * 0.05]]);
    }
    b.mass(null, strip([[0, -0.36], [0, 0.4]], [0.13, 0.05]));
  } else {
    b.open(null, oval(-0.08, -0.4, 0.2, 0.36, -0.5), 0.012);
    b.open(null, oval(0.2, -0.42, 0.18, 0.32, 0.4), 0.012);
    const body = oval(0, 0, 0.46, 0.28);
    b.mass(warm, body);
    b.clip(body, () => b.cuts(warm, 0.13, [-0.24, 0, 0.24].map((px): Cut => [[px, -0.3], [px + 0.02, 0.3], 0.04])));
    b.cuts(ink, 0.035, span(4).map((i): Cut => [[-0.64 - i * 0.34, 0.05 + Math.sin(i) * 0.2], [-0.84 - i * 0.34, 0.05 + Math.sin(i + 0.7) * 0.2]]));
  }
}, turn);

/** Wide things for the middle of a bed, and those that stand between them */
const HEROES: readonly Motif[] = [hareCabbage, gardener, beans, spade, sunflower, barrow, (grower) => cabbage(grower), pumpkins, gardener];
const SIDES: readonly Motif[] = [carrots, bucket, leeks, tomatoes, hen, artichoke, chard, wateringCan, carrots, strawberries];
const GUESTS: readonly Motif[] = [snail, blackbird, seedlings, mole, hedgehog, strawberries];

// scheme-mode: semantic — the darkest colour is the ink, the lightest the paper, with two flats in leaf and fruit hues
export const linocutKitchenGarden: PatternGenerator = {
  name: 'linocut-kitchen-garden',
  displayName: 'Linocut Kitchen Garden',
  description:
    'A kitchen garden cut in lino: cabbages like roses, beans on poles, a toad in a bucket, a robin on a spade, a hare who is only a pair of ears, a gardener from behind in a huge straw hat, and gouge marks that run like wind over the sheet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gardenSize = getParam(options, paramDefs, 'gardenSize');
    const cutMarks = getParam(options, paramDefs, 'cutMarks');
    const harvest = getParam(options, paramDefs, 'harvest');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 78) * gardenSize;

    const [slideX, slideY, wave, wave2, heroRoll, sideRoll, guestRoll, warmRoll, offTurn] = rolls(forkRand(rand), 9);
    const plantAt = forkPlaces(rand);
    const inks = inksOf(bg, fgColors, warmRoll);
    const { ink, paper, night } = inks;
    ctx.fillStyle = night ? ink : paper;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const block = new Lino(ctx, inks, unit, polar(0.017, offTurn * TAU));

    // The wind: long lines that the gouge followed, and everything leans a little with it
    const swell = (x: number, y: number) => 0.13 * Math.sin(x * 1.05 + y * 1.5 + wave * TAU) + 0.055 * Math.sin(x * 2.6 - y * 2.3 + wave2 * TAU);
    const breeze = (x: number, y: number) => swell(x, y) + 0.15 * Math.sin(x * 2.05 + y * 1.3 + wave2 * 5) + 0.05 * Math.sin(x * 4.6 - y * 1.9 + wave * 7);
    const BED = 1.16;
    const lift = (slideY - 0.5) * 0.5 + 0.42;
    const PERIOD = 2.08;
    const [first, last] = [Math.floor((-halfY - lift) / BED) - 1, Math.ceil((halfY - lift) / BED) + 1];

    const wind = (top: (x: number) => number, foot: (x: number) => number, from: number, to: number, color: string, force: (x: number, y: number, depth: number) => number, gap: number) => {
      const bins: Cut[][] = [[], [], []];
      const step = 0.24;
      for (let row = Math.floor((from - 0.5) / gap); row * gap < to + 0.5; row++) for (let i = Math.floor(-halfX / step) - 1; i * step < halfX + step; i++) {
        const x = (i + wrap(row * 0.38, 1) + (grit(i, row) - 0.5) * 0.4) * step;
        const y = row * gap + breeze(x, row * gap);
        if (y < top(x) || y > foot(x) || y < -halfY - 0.1 || y > halfY + 0.1) continue;
        const strength = force(x, y, (y - top(x)) / Math.max(0.01, foot(x) - top(x)));
        if (strength < 0.08) continue;
        const half = step * (0.22 + 0.34 * clamp(strength));
        const [xa, xb] = [x - half, x + half];
        const [ya, yb] = [row * gap + breeze(xa, row * gap), row * gap + breeze(xb, row * gap)];
        bins[strength < 0.35 ? 0 : strength < 0.65 ? 1 : 2].push([[xb, yb], [xa, ya], -(y - (ya + yb) / 2)]);
      }
      bins.forEach((lines, k) => block.cuts(color, gap * [0.2, 0.34, 0.5][k], lines));
    };
    const gap = Math.max(0.05, 3.8 / unit);
    const gust = (x: number, y: number) => 0.5 + 0.5 * Math.sin(x * 1.9 + y * 3.1 + wave2 * 9 + Math.sin(x * 0.8 - y * 2) * 1.4);

    for (let row = first; row <= last; row++) {
      const edge = (r: number) => (x: number) => lift + r * BED + swell(x, r * BED) * 0.6;
      const [ground, above] = [edge(row), edge(row - 1)];
      const [bedTop, bedFoot] = [ground, (x: number) => ground(x) + 0.27 + 0.02 * Math.sin(x * 5 + row)];
      const airTop = (x: number) => above(x) + 0.24;
      const shift = (slideX - 0.5) * PERIOD + wrap(row, 2) * PERIOD * 0.45;
      const columns = span(Math.ceil((halfX * 2) / PERIOD) + 3).map((i) => i + Math.floor((-halfX - shift) / PERIOD) - 1);
      // A low sun in the second flat, now and then
      for (const i of columns) if (wrap(i + row * 2, 3) === Math.floor(guestRoll * 3)) {
        const x = shift + (i + 0.62) * PERIOD;
        block.dot(inks.warm, x + block.off[0], ground(x) - 0.42 + block.off[1], 0.36);
      }
      // Air: leftover ridges by day, cut light by night. They get denser toward the ground.
      wind(airTop, (x) => ground(x) + 0.02, lift + (row - 1) * BED, lift + row * BED, night ? lerpColor(ink, inks.leaf, 0.62) : ink, (x, y, depth) => cutMarks * (0.16 + 0.55 * gust(x, y) + 0.34 * depth) - (night ? 0.02 : 0.12), gap * 1.25);

      const soil: Dot[] = [];
      for (let x = -halfX - 0.3; x <= halfX + 0.3; x += 0.1) soil.push([x, bedTop(x) - 0.012 * grit(Math.round(x * 10), row)]);
      for (let x = halfX + 0.3; x >= -halfX - 0.3; x -= 0.1) soil.push([x, bedFoot(x) + 0.014 * grit(Math.round(x * 10), row + 5)]);
      block.fill(ink, soil);
      if (night) block.cuts(paper, 0.012, soil.slice(0, soil.length / 2 - 1).map((point, i): Cut => [point, soil[i + 1]]));
      wind((x) => bedTop(x) + 0.045, (x) => bedFoot(x) - 0.03, lift + row * BED, lift + row * BED + 0.28, paper, (x, y) => cutMarks * (0.15 + 0.62 * gust(x * 1.7 + 4, y * 1.4)), gap * 0.92);

      const things: { x: number; dy: number; size: number; motif: Motif; own: number[]; mirror: boolean; order: number }[] = [];
      for (const i of columns) {
        const own = plantAt(row, i);
        const serial = i + row * 4;
        const jitter = rolls(own, 12);
        const x = shift + i * PERIOD;
        things.push({ x: x + (jitter[0] - 0.5) * 0.1, dy: 0.045, size: 0.96 + jitter[1] * 0.12, motif: HEROES[wrap(serial * 2 + Math.floor(heroRoll * 9), HEROES.length)], own: rolls(own, 8), mirror: jitter[2] < 0.5, order: 1 });
        for (const k of [0, 1]) things.push({ x: x + 0.74 + k * 0.62 + (jitter[3 + k] - 0.5) * 0.08, dy: 0.03 + jitter[5 + k] * 0.03, size: 0.8 + jitter[7 + k] * 0.14, motif: SIDES[wrap(serial * 3 + k * 5 + Math.floor(sideRoll * 10), SIDES.length)], own: rolls(own, 8), mirror: jitter[8] < 0.5, order: 0 });
        for (const k of [0, 1]) things.push({ x: x + 0.42 + k * 0.62 + (jitter[9 + k] - 0.5) * 0.12, dy: 0.16, size: 0.8, motif: GUESTS[wrap(serial * 2 + k + Math.floor(guestRoll * 6), GUESTS.length)], own: rolls(own, 8), mirror: false, order: 2 });
      }
      things.sort((a, b) => a.order - b.order);
      for (const { x, dy, size, motif, own, mirror } of things) block.at(x, ground(x) + dy, size, (b) => motif({ block: b, harvest, own }), 0, mirror);
      for (const i of columns) {
        const [kind, x, y, turn] = rolls(plantAt(row, i, 1), 4);
        const px = shift + (i + 0.5) * PERIOD + (x - 0.5) * 0.7;
        flyer(block, px, ground(px) - 0.7 - y * 0.12, kind, (turn - 0.5) * 0.9);
      }
    }
    // Specks where the ink did not take
    ctx.fillStyle = paper;
    const worn = plantAt(9999);
    const across = 260;
    for (let i = 0; i < across; i++) {
      const [x, y, r] = rolls(worn, 3);
      ctx.fillRect((x - 0.5) * 8, (y - 0.5) * 5, 0.004 + r * 0.008, 0.003 + r * 0.004);
    }
    ctx.restore();
  },
};
