import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bedSize', label: 'Bed Size', min: 0.65, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plants', label: 'Plants', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'wear', label: 'Wear', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const smooth = (t: number) => t * t * (3 - 2 * t);

type Marks = Array<readonly [string, number[]]>;
const parsed = new Map<string, Marks>();
/** Path text with absolute numbers: M, L, Q, C, Z as in SVG, E x y rx ry [turn] for an ellipse. */
function parse(text: string): Marks {
  const known = parsed.get(text);
  if (known) return known;
  const marks: Marks = [...text.matchAll(/([A-Z])([^A-Z]*)/g)].map(([, name, rest]) => [name, (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number)]);
  if (parsed.size < 4000) parsed.set(text, marks);
  return marks;
}

/** Ties shapes into whole knots, so every curve comes out in small steps. */
class Loom {
  readonly colors: string[] = [];
  readonly knots: Uint8Array;
  private readonly index = new Map<string, number>();
  private frame = [1, 0, 0, 1, 0, 0];
  private bounds = [0, 0, 0, 0];

  constructor(readonly across: number, readonly down: number, scale: number) {
    this.knots = new Uint8Array(across * down);
    this.bounds = [0, 0, across, down];
    this.frame = [scale, 0, 0, scale, across / 2, down / 2];
  }
  at(x: number, y: number, scale: number, turn: number, flip: number, draw: () => void) {
    const kept = this.frame;
    const [a, b, c, d, e, f] = kept;
    const [cos, sin] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
    this.frame = [
      (a * cos + c * sin) * flip, (b * cos + d * sin) * flip,
      c * cos - a * sin, d * cos - b * sin,
      a * x + c * y + e, b * x + d * y + f,
    ];
    draw();
    this.frame = kept;
  }
  /** Keeps what is drawn inside a box */
  within(x: number, y: number, w: number, h: number, draw: () => void) {
    const kept = this.bounds;
    const [a, , , d, e, f] = this.frame;
    this.bounds = [Math.max(kept[0], Math.round(a * x + e)), Math.max(kept[1], Math.round(d * y + f)), Math.min(kept[2], Math.round(a * (x + w) + e)), Math.min(kept[3], Math.round(d * (y + h) + f))];
    draw();
    this.bounds = kept;
  }
  private dye(color: string): number {
    let id = this.index.get(color);
    if (id === undefined) {
      id = this.colors.push(color) - 1;
      this.index.set(color, id);
    }
    return id;
  }
  /** The outlines of a path in knots, curves cut into short lines */
  private outlines(path: string): number[][] {
    const [a, b, c, d, e, f] = this.frame;
    const size = Math.hypot(a, b);
    const lines: number[][] = [];
    let line: number[] = [];
    let [x, y] = [0, 0];
    const to = (nx: number, ny: number) => {
      [x, y] = [nx, ny];
      line.push(a * x + c * y + e, b * x + d * y + f);
    };
    for (const [name, n] of parse(path)) {
      if (name === 'M') {
        line = [];
        lines.push(line);
        to(n[0], n[1]);
      } else if (name === 'L') for (let i = 0; i < n.length; i += 2) to(n[i], n[i + 1]);
      else if (name === 'Z') to(...([(d * (line[0] - e) - c * (line[1] - f)) / (a * d - b * c), (a * (line[1] - f) - b * (line[0] - e)) / (a * d - b * c)] as const));
      else if (name === 'E') {
        line = [];
        lines.push(line);
        const count = Math.max(8, Math.min(40, Math.ceil(Math.max(n[2], n[3]) * size * 1.6)));
        const turn = n[4] ?? 0;
        for (let i = 0; i <= count; i++) {
          const [px, py] = [Math.cos((i / count) * TAU) * n[2], Math.sin((i / count) * TAU) * n[3]];
          to(n[0] + px * Math.cos(turn) - py * Math.sin(turn), n[1] + px * Math.sin(turn) + py * Math.cos(turn));
        }
      } else {
        const step = name === 'Q' ? 4 : 6;
        for (let i = 0; i < n.length; i += step) {
          const [x0, y0] = [x, y];
          const [x3, y3] = [n[i + step - 2], n[i + step - 1]];
          const [x1, y1, x2, y2] = name === 'C' ? [n[i], n[i + 1], n[i + 2], n[i + 3]] : [mix(x0, n[i], 2 / 3), mix(y0, n[i + 1], 2 / 3), mix(x3, n[i], 2 / 3), mix(y3, n[i + 1], 2 / 3)];
          const long = (Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2)) * size;
          const count = Math.max(3, Math.min(20, Math.ceil(long / 2.5)));
          for (let k = 1; k <= count; k++) {
            const t = k / count;
            const u = 1 - t;
            const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
            to(p * x0 + q * x1 + r * x2 + s * x3, p * y0 + q * y1 + r * y2 + s * y3);
          }
        }
      }
    }
    return lines;
  }
  fill(color: string, path: string) {
    const id = this.dye(color);
    const lines = this.outlines(path);
    let [low, high] = [Infinity, -Infinity];
    for (const line of lines) {
      for (let i = 1; i < line.length; i += 2) {
        if (line[i] < low) low = line[i];
        if (line[i] > high) high = line[i];
      }
    }
    for (let row = Math.max(this.bounds[1], Math.ceil(low - 0.5)); row < Math.min(this.bounds[3], high - 0.5); row++) {
      const y = row + 0.5;
      const cuts: number[] = [];
      for (const line of lines) {
        const count = line.length;
        for (let i = 0; i < count; i += 2) {
          const [x0, y0, x1, y1] = [line[i], line[i + 1], line[(i + 2) % count], line[(i + 3) % count]];
          if (y0 <= y !== y1 <= y) cuts.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0));
        }
      }
      cuts.sort((p, q) => p - q);
      for (let i = 0; i + 1 < cuts.length; i += 2) {
        const from = Math.max(this.bounds[0], Math.round(cuts[i]));
        const to = Math.min(this.bounds[2], Math.round(cuts[i + 1]));
        if (to > from) this.knots.fill(id, row * this.across + from, row * this.across + to);
      }
    }
  }
  /** A line that is never thinner than one knot */
  line(color: string, width: number, path: string) {
    const id = this.dye(color);
    const reach = Math.max(0.52, (width * Math.hypot(this.frame[0], this.frame[1])) / 2);
    for (const line of this.outlines(path)) {
      for (let i = 0; i + 3 < line.length; i += 2) {
        const [x0, y0, x1, y1] = [line[i], line[i + 1], line[i + 2], line[i + 3]];
        const [dx, dy] = [x1 - x0, y1 - y0];
        const long = dx * dx + dy * dy || 1;
        for (let row = Math.max(this.bounds[1], Math.floor(Math.min(y0, y1) - reach)); row <= Math.min(this.bounds[3] - 1, Math.max(y0, y1) + reach); row++) {
          for (let col = Math.max(this.bounds[0], Math.floor(Math.min(x0, x1) - reach)); col <= Math.min(this.bounds[2] - 1, Math.max(x0, x1) + reach); col++) {
            const [px, py] = [col + 0.5 - x0, row + 0.5 - y0];
            const t = Math.max(0, Math.min(1, (px * dx + py * dy) / long));
            if ((px - dx * t) ** 2 + (py - dy * t) ** 2 <= reach * reach) this.knots[row * this.across + col] = id;
          }
        }
      }
    }
  }
  box(color: string, x: number, y: number, w: number, h: number) {
    this.fill(color, `M${x} ${y}L${x + w} ${y}L${x + w} ${y + h}L${x} ${y + h}Z`);
  }
}

// ── What grows and lives in the garden. Motifs stand on y = 0. ──────────────

interface Yarn {
  pale: string;
  ink: string;
  /** Bright colours for flowers, birds and borders */
  brights: string[];
  leaf: string;
  leafLight: string;
  wood: string;
  water: string;
  ripple: string;
}

const around = (count: number, radius: number, size: number, from = 0) =>
  Array.from({ length: count }, (_, i) => {
    const angle = ((i + from) / count) * TAU;
    return `E${(Math.cos(angle) * radius).toFixed(2)} ${(Math.sin(angle) * radius).toFixed(2)} ${size} ${size}`;
  }).join('');
const EIGHT = around(8, 0.66, 0.36);
const SIX = around(6, 0.6, 0.4);
const FOUR = around(4, 0.62, 0.42, 0.5);

function blossom(loom: Loom, x: number, y: number, r: number, petals: string, heart: string, count = 8) {
  loom.at(x, y, r, 0, 1, () => {
    loom.fill(petals, `E0 0 0.7 0.7`);
    for (const one of (count === 8 ? EIGHT : count === 6 ? SIX : FOUR).split('E').slice(1)) loom.fill(petals, `E${one}`);
    loom.fill(heart, 'E0 0 0.36 0.36');
  });
}

function cypress(loom: Loom, yarn: Yarn, ground: string) {
  const edge = contrastingColor(ground, [yarn.pale, yarn.ink], 2);
  loom.line(yarn.wood, 1.3, 'M0 -3L0 0');
  loom.fill(edge, 'M0 -28.4C6.4 -20 7.8 -9 5.2 -2.6Q0 0 -5.2 -2.6C-7.8 -9 -6.4 -20 0 -28.4Z');
  loom.fill(yarn.leaf, 'M0 -26.4C5 -19 6.5 -9 4.3 -3.5Q0 -1.4 -4.3 -3.5C-6.5 -9 -5 -19 0 -26.4Z');
  loom.line(yarn.leafLight, 0.5, 'M0 -23L0 -4M0 -7L4 -11M0 -7L-4 -11M0 -11.5L3.6 -15.5M0 -11.5L-3.6 -15.5M0 -16L2.4 -19M0 -16L-2.4 -19');
}

function fruitTree(loom: Loom, yarn: Yarn, ground: string, fruit: string, heart: string, lush: number, own: Rand) {
  const wood = contrastingColor(ground, [yarn.wood, yarn.pale, yarn.ink], 1.5);
  loom.line(wood, 1.5, 'M-0.6 0Q1 -5 0 -10');
  loom.line(wood, 0.8, 'M0 -9Q-5 -11 -8.6 -16M0 -9Q5 -11 8.6 -16M0 -10Q0 -16 0 -23M-4 -12Q-5 -17 -4.6 -21M4 -12Q5 -17 4.6 -21');
  const spots = [[0, -24], [-8.8, -16.6], [8.8, -16.6], [-5, -21.8], [5, -21.8], [0, -16], [-4.4, -13.4], [4.4, -13.4]];
  const leaf = contrastingColor(ground, [yarn.leaf, yarn.leafLight, yarn.pale], 1.35);
  loom.fill(leaf, 'E-2.6 -20 1.8 1 0.7E2.6 -20 1.8 1 -0.7E-7 -13 1.9 1 0.4E7 -13 1.9 1 -0.4E-10.6 -19.4 1.7 0.9 0.9E10.6 -19.4 1.7 0.9 -0.9E-2.2 -26.4 1.7 0.9 0.9E2.2 -26.4 1.7 0.9 -0.9E-7.4 -23.6 1.6 0.9 0.5E7.4 -23.6 1.6 0.9 -0.5');
  for (const [i, [x, y]] of spots.entries()) {
    const [there] = rolls(own, 1);
    if (i < 3 || there < lush) blossom(loom, x, y, i < 5 ? 2.8 : 2.3, fruit, heart, 6);
  }
}

function bird(loom: Loom, body: string, wing: string, edge: string) {
  loom.line(edge, 0.4, 'M-0.4 -2.2L-0.4 0M0.9 -2.2L0.9 0');
  loom.fill(body, 'M4.4 -7.8C4 -9 2 -9.2 1.4 -7.8C0.4 -7 -2 -6.6 -3.4 -4.6L-7.6 -4.4L-7.6 -2.6L-3.4 -2.8C-1 -1 2.6 -1.4 3.2 -4.4C3.4 -5.4 3.4 -6.2 3.6 -6.6L5.6 -7Z');
  loom.fill(wing, 'M1.4 -5.6C0 -6 -2.6 -5 -4.6 -3.4C-2 -2.4 1 -2.8 1.4 -5.6Z');
  loom.fill(edge, 'E2.6 -7.6 0.4 0.4');
}

function peacock(loom: Loom, body: string, tail: string, eye: string, edge: string) {
  loom.fill(tail, 'M-1 -7C-6 -13 -14 -14 -17 -10C-19 -6 -16 -1 -10 -0.6C-6 -0.6 -2 -2 0 -4Z');
  for (const [x, y] of [[-14.6, -9.4], [-15, -5.4], [-11.4, -11], [-10.8, -7.4], [-11, -3.4], [-7.4, -8.4], [-7, -4.6]]) {
    loom.fill(eye, `E${x} ${y} 1.3 1.3`);
    loom.fill(body, `E${x} ${y} 0.55 0.55`);
  }
  loom.line(edge, 0.5, 'M0.6 -3L0.6 0M2.2 -3L2.2 0');
  loom.fill(body, 'M-3 -6C-1 -9 2 -8.6 3 -11C3.4 -13 3.6 -15.4 5.4 -15.4C7 -15.4 7.2 -14 8.6 -13.4L6.8 -13C6.4 -9 6.4 -3 1.4 -2.4C-1.6 -2.4 -3.6 -4 -3 -6Z');
  loom.line(eye, 0.4, 'M5.4 -15.4L4.4 -18M5.6 -15.4L5.8 -18.4M5.8 -15.4L7.2 -18');
  loom.fill(eye, 'E5.8 -14.2 0.4 0.4');
}

function gazelle(loom: Loom, coat: string, spots: string, edge: string) {
  loom.line(coat, 0.9, 'M-4.6 -6L-5.6 0M-3 -6L-2.6 0M3 -6L3.4 0M4.4 -6L6.4 -3L5.6 -0.6');
  loom.fill(coat, 'M-6.4 -9.4C-3 -10.8 1 -9.6 3.6 -10.4C4.4 -13 5 -15.4 6 -16.4C7.6 -17 9.4 -15.6 11 -14.2L10.2 -13.2L7.4 -13.4C6.6 -10 6.4 -6.4 4.6 -5.6C1 -4.6 -3 -4.8 -5.4 -5.4C-6.8 -6.4 -7.2 -8.4 -6.4 -9.4Z');
  loom.line(coat, 0.6, 'M-6.4 -9L-8.4 -10.4');
  loom.line(edge, 0.55, 'M6.4 -16.4Q5.4 -19.6 3 -21M7.2 -16.4Q7 -20 5.6 -22');
  loom.fill(spots, 'E-3.6 -8.2 0.7 0.7E-0.8 -7.6 0.7 0.7E1.8 -8.4 0.7 0.7E8 -15.2 0.4 0.4');
}

function fish(loom: Loom, body: string, mark: string) {
  loom.fill(body, 'M5 0C3 -2.6 -1 -2.4 -3 0L-5.6 -2L-5 0L-5.6 2L-3 0C-1 2.4 3 2.6 5 0Z');
  loom.line(mark, 0.4, 'M1.6 -1.6Q0.8 0 1.6 1.6M-0.6 -1.2L-0.6 1.2');
  loom.fill(mark, 'E3.3 -0.4 0.35 0.35');
}

function duck(loom: Loom, body: string, wing: string, beak: string) {
  loom.fill(body, 'M-4.6 -3.4C-3 -1.6 0 -3 1.4 -3.6C1.4 -6.6 4.8 -7 5 -4.6C5 -3.4 4 -3 4.2 -1.6C4 1 -3 1.2 -4.2 -0.8Z');
  loom.fill(wing, 'E-0.6 -1.2 2.2 1 -0.2');
  loom.fill(beak, 'M4.8 -5.2L6.8 -4.4L4.8 -4Z');
}

function pavilion(loom: Loom, yarn: Yarn, dome: string, wall: string) {
  const edge = contrastingColor(wall, [yarn.ink, yarn.pale], 2.5);
  loom.box(wall, -11, -2, 22, 2.4);
  loom.box(edge, -11, -0.6, 22, 0.6);
  loom.box(wall, -9.4, -13, 18.8, 11);
  loom.fill(edge, 'M-3 -2L-3 -8C-3 -10 -1.4 -11 0 -12C1.4 -11 3 -10 3 -8L3 -2Z');
  loom.fill(edge, 'M-8 -2L-8 -7.4Q-6.2 -10 -4.6 -7.4L-4.6 -2ZM8 -2L8 -7.4Q6.2 -10 4.6 -7.4L4.6 -2Z');
  loom.box(dome, -10.6, -15, 21.2, 2.2);
  for (let i = -5; i <= 5; i++) loom.fill(wall, `E${i * 2} -13.9 0.55 0.55`);
  loom.fill(dome, 'M-6 -15C-8.4 -20 -3 -23 0 -27C3 -23 8.4 -20 6 -15Z');
  loom.line(wall, 0.5, 'M0 -25Q-3.6 -20 -2.6 -15.4M0 -25Q3.6 -20 2.6 -15.4');
  loom.line(dome, 0.6, 'M0 -26L0 -30');
  loom.fill(dome, 'E0 -29 0.9 0.9M-10 -15L-8.4 -19L-6.8 -15ZM10 -15L8.4 -19L6.8 -15Z');
  loom.fill(yarn.brights[0], 'E0 -5 1.2 1.6');
}

interface Bed {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One bed with trees, animals and small flowers, all standing upright */
function plantBed(loom: Loom, yarn: Yarn, bed: Bed, ground: string, first: number, flip: number, plants: number, rand: Rand) {
  const { x, y, w, h } = bed;
  const own = forkRand(rand);
  const tree = forkRand(rand);
  const [toneA, toneB, toneC] = rolls(rand, 3);
  const strong = yarn.brights.filter((color) => contrastRatio(color, ground) >= 2.4);
  const seen = strong.length > 1 ? strong : yarn.brights.filter((color) => contrastRatio(color, ground) >= 1.7);
  const bright = seen.length ? seen : [contrastingColor(ground, [yarn.pale, yarn.ink], 2)];
  const [a, b, c] = [pick(bright, toneA), pick(bright, toneB), pick(bright, toneC)];
  const edge = contrastingColor(ground, [yarn.pale, yarn.ink], 2.2);
  const heart = (color: string) => contrastingColor(color, [yarn.pale, yarn.ink, ground], 1.8);
  loom.box(edge, x - w / 2, y - h / 2, w, h);
  loom.box(ground, x - w / 2 + 0.7, y - h / 2 + 0.7, w - 1.4, h - 1.4);

  // Small flowers fill the ground first; what stands on it covers them.
  const step = 6.3;
  const [columns, rows] = [Math.max(1, Math.round((w - 3) / step)), Math.max(1, Math.round((h - 3) / step))];
  const sprig = lerpColor(contrastingColor(ground, [yarn.leaf, yarn.leafLight, yarn.pale], 1.35), ground, 0.2);
  for (let i = 0; i < columns * rows; i++) {
    const [there, tone, dx, dy] = rolls(own, 4);
    if (there > plants) continue;
    const fx = x + ((i % columns) + 0.5 - columns / 2) * ((w - 3) / columns) + (dx - 0.5) * 1.4;
    const fy = y + (Math.floor(i / columns) + 0.5 - rows / 2) * ((h - 3) / rows) + (dy - 0.5) * 1.4;
    loom.fill(sprig, `E${fx - 1.5} ${fy + 1.5} 1.5 0.8 0.7E${fx + 1.5} ${fy + 1.5} 1.5 0.8 -0.7`);
    const color = pick(bright, tone);
    blossom(loom, fx, fy, 1.7, color, heart(color), 4);
  }

  // A wide bed holds several plantings side by side.
  const copies = Math.max(1, Math.round(w / h));
  const size = Math.min(w / copies / 28, h / 31);
  loom.within(x - w / 2 + 0.7, y - h / 2 + 0.7, w - 1.4, h - 1.4, () => Array.from({ length: copies }, (_, copy) => loom.at(x + ((copy + 0.5) / copies - 0.5) * w * flip, y + h / 2 - 1.8, size, 0, flip, () => {
    const kind = (first + copy * 2) % 6;
    if (kind === 0) {
      cypress(loom, yarn, ground);
      loom.at(-7.8, 0, 0.45, 0, 1, () => fruitTree(loom, yarn, ground, a, heart(a), plants, tree));
      loom.at(7.8, 0, 0.45, 0, 1, () => fruitTree(loom, yarn, ground, a, heart(a), plants, tree));
    } else if (kind === 1) {
      fruitTree(loom, yarn, ground, a, heart(a), plants, tree);
      loom.at(-6.4, 0, 0.8, 0, 1, () => bird(loom, b, heart(b), edge));
      loom.at(6.4, 0, 0.8, 0, -1, () => bird(loom, b, heart(b), edge));
    } else if (kind === 2) {
      loom.at(-7.4, 0, 0.74, 0, 1, () => cypress(loom, yarn, ground));
      loom.at(7.4, 0, 0.74, 0, 1, () => cypress(loom, yarn, ground));
      loom.at(0, 0, 0.86, 0, 1, () => fruitTree(loom, yarn, ground, a, heart(a), plants, tree));
    } else if (kind === 3) {
      loom.at(-1, 0, 0.94, 0, 1, () => fruitTree(loom, yarn, ground, a, heart(a), plants, tree));
      loom.at(3.8, 0, 0.86, 0, 1, () => peacock(loom, b, c === b ? edge : c, heart(b), edge));
    } else if (kind === 4) {
      loom.at(-6.2, 0, 0.92, 0, 1, () => cypress(loom, yarn, ground));
      loom.at(2.6, 0, 0.88, 0, 1, () => gazelle(loom, b, heart(b), edge));
    } else {
      // A bed of roses in rows
      for (let i = 0; i < 9; i++) {
        const [rx, ry] = [((i % 3) - 1) * 8.4, -24 + Math.floor(i / 3) * 9.4];
        const color = i % 2 ? a : b;
        loom.line(sprig, 0.7, `M${rx} ${ry}L${rx} ${ry + 4.6}`);
        loom.fill(sprig, `E${rx - 2.4} ${ry + 3.8} 1.8 0.9 0.5E${rx + 2.4} ${ry + 3.8} 1.8 0.9 -0.5`);
        blossom(loom, rx, ry, 3.6, color, heart(color));
      }
    }
  })));
}

/** Zigzag ripples along a channel, and fish that swim one after another */
function channel(loom: Loom, yarn: Yarn, x: number, y: number, long: number, wide: number, turn: number, rand: Rand) {
  const { water, ripple, pale, ink } = yarn;
  const [start, way] = rolls(rand, 2);
  loom.at(x, y, 1, turn, way < 0.5 ? 1 : -1, () => {
    const edge = contrastingColor(water, [pale, ink], 1.6);
    loom.box(edge, -long / 2, -wide / 2 - 0.8, long, wide + 1.6);
    loom.box(water, -long / 2, -wide / 2, long, wide);
    const lines = Math.max(1, Math.round(wide / 2.6));
    const count = Math.max(2, Math.round(long / 4));
    for (let k = 0; k < lines; k++) {
      const ly = ((k + 0.5) / lines - 0.5) * wide;
      let path = `M${-long / 2} ${ly + 0.6}`;
      for (let i = 0; i < count; i++) path += `L${(-0.5 + (i + 0.5) / count) * long} ${ly - 0.6}L${(-0.5 + (i + 1) / count) * long} ${ly + 0.6}`;
      loom.line(ripple, 0.4, path);
    }
    const shoal = Math.max(1, Math.round(long / 15));
    const seen = [...yarn.brights, pale].filter((color) => contrastRatio(color, water) >= 1.7);
    for (let i = 0; i < shoal; i++) {
      const color = pick(seen.length ? seen : [pale], (start + i * 0.37) % 1);
      loom.at(((i + 0.5) / shoal - 0.5) * long, (i % 2 ? 0.1 : -0.1) * wide, Math.min(1.15, wide / 5.4), 0, 1, () => fish(loom, color, water));
    }
  });
}

interface Weave {
  yarn: Yarn;
  /** Grounds: path between the beds, border, guard stripes, and the beds */
  path: string;
  border: string;
  guard: string;
  beds: string[];
}

/** Weaves one carpet of w by h units around the middle of the loom. */
function weave(loom: Loom, look: Weave, w: number, h: number, bedSize: number, plants: number, rand: Rand) {
  const { yarn, path, border, guard, beds } = look;
  const { brights, pale, ink } = yarn;
  const [plan, first, stride, corner, kindStart, bedTone, domeTone] = rolls(rand, 7);
  const inBeds = forkRand(rand);
  const inWater = forkRand(rand);

  // ── Borders. Each side holds a whole number of flowers; the corners have their own square. ──
  const [outer, main, inner] = [3, 10, 3];
  const deep = outer + main + inner;
  loom.box(border, -w / 2, -h / 2, w, h);
  const onBorder = brights.filter((color) => contrastRatio(color, border) >= 1.8);
  const flower = onBorder.length ? onBorder : [contrastingColor(border, [pale, ink], 2)];
  const [flowerA, flowerB] = [pick(flower, first), pick(withoutColor(flower, pick(flower, first)), stride)];
  const vine = contrastingColor(border, [yarn.leafLight, yarn.leaf, pale, ink], 1.6);
  const heart = (color: string) => contrastingColor(color, [pale, ink, border], 1.8);
  const guardMark = contrastingColor(guard, [border, ...brights, ink], 1.8);
  const guardDot = contrastingColor(guard, [...withoutColor(brights, guardMark), pale, ink], 1.6);
  const seam = contrastingColor(guard, [ink, pale], 2.4);
  const strip = (inset: number, deepness: number) => {
    const [iw, ih] = [w - inset * 2, h - inset * 2];
    loom.box(seam, -iw / 2, -ih / 2, iw, ih);
    loom.box(guard, -iw / 2 + 0.6, -ih / 2 + 0.6, iw - 1.2, ih - 1.2);
    for (const [along, across, turn] of [[iw, ih, 0], [ih, iw, 1], [iw, ih, 2], [ih, iw, 3]]) {
      loom.at(0, 0, 1, (turn * TAU) / 4, 1, () => {
        const long = along - deepness * 2;
        const count = Math.max(1, Math.round((long / 3.2 - 1) / 2)) * 2 + 1;
        for (let i = 0; i < count; i++) {
          const x = ((i + 0.5) / count - 0.5) * long;
          loom.at(x, -across / 2 + deepness / 2, 1, 0, 1, () => {
            if (i % 2) loom.fill(guardDot, 'E0 0 0.72 0.72');
            else loom.fill(guardMark, 'M0 -1.15L1.7 0L0 1.15L-1.7 0Z');
          });
        }
        blossom(loom, along / 2 - deepness / 2, -across / 2 + deepness / 2, 1.1, guardMark, guard, 4);
      });
    }
  };
  strip(0, outer);
  loom.box(seam, -w / 2 + outer - 0.6, -h / 2 + outer - 0.6, w - outer * 2 + 1.2, h - outer * 2 + 1.2);
  loom.box(border, -w / 2 + outer, -h / 2 + outer, w - outer * 2, h - outer * 2);
  for (const [along, across, turn] of [[w, h, 0], [h, w, 1], [w, h, 2], [h, w, 3]]) {
    loom.at(0, 0, 1, (turn * TAU) / 4, 1, () => {
      const long = along - (outer + main) * 2;
      const count = Math.max(1, Math.round((long / 10.4 - 1) / 2)) * 2 + 1;
      const step = long / count;
      const y = -across / 2 + outer + main / 2;
      let stem = `M${-long / 2 - 2} ${y}`;
      for (let i = 0; i < count; i++) {
        const x = (i - count / 2) * step;
        stem += `Q${x + step / 2} ${y + (i % 2 ? 7 : -7)} ${x + step} ${y}`;
      }
      loom.line(vine, 0.8, stem);
      for (let i = 0; i < count; i++) {
        const up = i % 2 ? 1 : -1;
        loom.at((i + 0.5 - count / 2) * step, y, 1, 0, 1, () => {
          loom.fill(vine, `E${-step * 0.34} ${up * -2.6} 1.9 0.9 ${up * 0.7}E${step * 0.34} ${up * -2.6} 1.9 0.9 ${up * -0.7}`);
          if (i % 2) blossom(loom, 0, 0, 3.7, flowerA, heart(flowerA));
          else {
            // Palmette that opens towards the field
            loom.fill(vine, 'M-4.4 -1.4C-3 2 3 2 4.4 -1.4L3 2.8L-3 2.8Z');
            loom.fill(flowerB, 'M0 4.2C-4.6 3 -4.2 -1.6 -3.2 -3.6C-2.2 -2.6 -1.6 -3 0 -4.4C1.6 -3 2.2 -2.6 3.2 -3.6C4.2 -1.6 4.6 3 0 4.2Z');
            loom.fill(heart(flowerB), 'M0 2.4C-1.9 1.4 -1.6 -0.8 0 -2.2C1.6 -0.8 1.9 1.4 0 2.4Z');
          }
        });
      }
      loom.at(along / 2 - outer - main / 2, y, 1, 0, 1, () => {
        loom.fill(vine, 'M0 0C1 -4 3 -4.4 4.6 -4.6C4.4 -3 4 -1 0 0C-1 -4 -3 -4.4 -4.6 -4.6C-4.4 -3 -4 -1 0 0C1 4 3 4.4 4.6 4.6C4.4 3 4 1 0 0C-1 4 -3 4.4 -4.6 4.6C-4.4 3 -4 1 0 0Z');
        blossom(loom, 0, 0, corner < 0.5 ? 3 : 3.4, corner < 0.5 ? flowerA : flowerB, heart(corner < 0.5 ? flowerA : flowerB));
      });
    });
  }
  strip(outer + main, inner);

  // ── Garden ──
  const [fw, fh] = [w - deep * 2, h - deep * 2];
  loom.box(seam, -fw / 2 - 0.6, -fh / 2 - 0.6, fw + 1.2, fh + 1.2);
  loom.box(path, -fw / 2, -fh / 2, fw, fh);
  const size = 26 * bedSize * mix(0.9, 1.12, stride);
  const wide = 8.2;
  const columns = Math.max(1, Math.min(4, Math.round(((fw + wide) / (size + wide) - 1) / 2))) * 2 + 1;
  const rows = Math.max(2, Math.min(6, Math.round((fh + wide) / (size * 1.12 + wide))));
  const [bw, bh] = [(fw - (columns - 1) * wide - 2.4) / columns, (fh - (rows - 1) * wide - 2.4) / rows];
  const colAt = (col: number) => (col - (columns - 1) / 2) * (bw + wide);
  const rowAt = (row: number) => (row - (rows - 1) / 2) * (bh + wide);
  for (let col = 0; col < columns - 1; col++) channel(loom, yarn, colAt(col + 0.5), 0, fh, wide - 2.6, TAU / 4, inWater);
  for (let row = 0; row < rows - 1; row++) channel(loom, yarn, 0, rowAt(row + 0.5), fw, wide - 2.6, 0, inWater);

  // Basins with a pavilion take whole columns. Beds mirror each other left and right, as the plan of such gardens does.
  const middle = (columns - 1) / 2;
  const basins = plan < 0.6 || columns < 5 ? [middle] : [Math.floor(middle / 2), columns - 1 - Math.floor(middle / 2)];
  const from = Math.floor(kindStart * 6);
  const tone = Math.floor(bedTone * beds.length);
  for (let row = 0; row < rows; row++) {
    for (let k = 0; k <= middle; k++) {
      const seedBed = forkRand(inBeds);
      const seedCopy = forkRand(inBeds);
      if (basins.includes(k)) continue;
      const ground = beds[(tone + k + row * 2) % beds.length];
      const kind = (from + k * 2 + row * 3 + (k % 3)) % 6;
      plantBed(loom, yarn, { x: colAt(k), y: rowAt(row), w: bw, h: bh }, ground, kind, 1, plants, seedBed);
      if (k !== middle) plantBed(loom, yarn, { x: colAt(columns - 1 - k), y: rowAt(row), w: bw, h: bh }, ground, kind, -1, plants, seedCopy);
    }
  }

  const edge = contrastingColor(yarn.water, [pale, ink], 1.6);
  const lotus = contrastingColor(yarn.water, [pick(brights, first), pale], 1.7);
  const star = 'M0 -1.16L0.34 -0.82L0.82 -0.82L0.82 -0.34L1.16 0L0.82 0.34L0.82 0.82L0.34 0.82L0 1.16L-0.34 0.82L-0.82 0.82L-0.82 0.34L-1.16 0L-0.82 -0.34L-0.82 -0.82L-0.34 -0.82Z';
  for (let row = 0; row < rows - 1; row++) for (let col = 0; col < columns - 1; col++) {
    loom.at(colAt(col + 0.5), rowAt(row + 0.5), 1, 0, 1, () => {
      loom.at(0, 0, 5.8, 0, 1, () => loom.fill(edge, star));
      loom.at(0, 0, 4.8, 0, 1, () => loom.fill(yarn.water, star));
      blossom(loom, 0, 0, 2.7, lotus, heart(lotus));
    });
  }

  const dome = contrastingColor(yarn.water, [pick(brights, domeTone), ...brights, pale], 1.6);
  const wall = contrastingColor(yarn.water, [pale, ink], 2);
  const plumage = contrastingColor(yarn.water, [pale, ...brights], 2);
  const swimmers = brights.filter((color) => contrastRatio(color, yarn.water) >= 1.5);
  const grass = lerpColor(yarn.leaf, yarn.leafLight, 0.35);
  for (const col of basins) {
    loom.at(colAt(col), 0, 1, 0, 1, () => {
      const [hw, hh, cut] = [bw / 2 + 0.6, fh / 2 - 0.6, 3.4];
      const basin = (inset: number) => {
        const [x, y] = [hw - inset, hh - inset];
        return `M${-x + cut} ${-y}L${x - cut} ${-y}L${x - cut} ${-y + cut}L${x} ${-y + cut}L${x} ${y - cut}L${x - cut} ${y - cut}L${x - cut} ${y}L${-x + cut} ${y}L${-x + cut} ${y - cut}L${-x} ${y - cut}L${-x} ${-y + cut}L${-x + cut} ${-y + cut}Z`;
      };
      loom.fill(edge, basin(0));
      loom.fill(yarn.water, basin(1));
      const size = Math.min(bw / 27, fh / 54);
      const lines = Math.floor((hh - 3) / 3.4);
      for (let k = -lines; k <= lines; k++) {
        const [y, reach] = [k * 3.4, hw - (Math.abs(k * 3.4) > hh - cut - 2 ? cut + 2 : 2.4)];
        const waves = Math.max(2, Math.round(reach / 2.2));
        let path = `M${-reach} ${y}`;
        for (let i = 0; i < waves; i++) path += `L${((i + 0.5) / waves) * 2 * reach - reach} ${y - 0.9}L${((i + 1) / waves) * 2 * reach - reach} ${y}`;
        loom.line(yarn.ripple, 0.4, path);
      }
      // Pavilion on a round island between two cypresses
      loom.at(0, 0, size, 0, 1, () => {
        loom.fill(edge, 'E0 9.6 12.4 4.6');
        loom.fill(grass, 'E0 9.6 11.4 3.7');
        for (const side of [-1, 1]) loom.at(side * 9.6, 9.6, 0.5, 0, 1, () => cypress(loom, yarn, yarn.water));
        loom.at(0, 10, 0.84, 0, 1, () => pavilion(loom, yarn, dome, wall));
      });
      const free = hh - 17 * size - 3;
      const spots = Math.max(0, Math.floor(free / 6.6));
      for (let i = 0; i < spots; i++) {
        for (const side of [-1, 1]) {
          const y = side * (hh - 7.6 - i * (free / spots)) + (side > 0 ? 1 : 0);
          loom.at(0, y, Math.min(size, 1.1), 0, side, () => {
            if ((i + (side > 0 ? 1 : 0)) % 2 === 0) {
              loom.at(-6.6, 0, 0.92, 0, 1, () => duck(loom, plumage, heart(plumage), dome));
              loom.at(6.6, 0, 0.92, 0, -1, () => duck(loom, plumage, heart(plumage), dome));
              blossom(loom, 0, -0.6, 2.2, lotus, heart(lotus), 6);
            } else {
              const color = swimmers.length ? swimmers[(i + 1) % swimmers.length] : pale;
              loom.at(-5.6, 0, 1, 0, 1, () => fish(loom, color, yarn.water));
              loom.at(5.6, 0, 1, 0, -1, () => fish(loom, color, yarn.water));
              blossom(loom, 0, 0, 2.2, lotus, heart(lotus), 6);
            }
          });
        }
      }
    });
  }
}

// scheme-mode: semantic — blue for the water, green for the trees, strong colours for grounds, lightest colour for lines
export const persianGardenCarpet: PatternGenerator = {
  name: 'persian-garden-carpet',
  displayName: 'Persian Garden Carpet',
  description:
    'Knotted carpets that show a walled garden from above: water channels with fish, star pools, a domed pavilion, and beds full of cypresses, blossom trees, peacocks and gazelles inside wide flower borders with fringes.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bedSize = getParam(options, paramDefs, 'bedSize');
    const plants = getParam(options, paramDefs, 'plants');
    const wear = getParam(options, paramDefs, 'wear');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const [themeStart, floorRoll] = rolls(rand, 2);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.2);
    const poor = found.length < 2;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const blue = poor ? tint(0.34) : nearestHue(found, 215);
    const green = poor ? tint(0.16) : nearestHue(withoutColor(found, blue), 140);
    const brown = poor ? tint(0.42) : nearestHue(withoutColor(found, blue), 25);
    const yarn: Yarn = {
      pale,
      ink,
      brights: poor ? [pale, tint(0.7), ink] : [...found, lerpColor(pale, found[0], 0.15)],
      leaf: lerpColor(green, ink, poor ? 0 : 0.25),
      leafLight: lerpColor(green, pale, 0.4),
      wood: lerpColor(brown, ink, 0.4),
      water: poor ? tint(0.5) : lerpColor(blue, pale, 0.34),
      ripple: poor ? tint(0.72) : lerpColor(blue, pale, 0.66),
    };
    const deepTones = poor ? [ink, tint(0.12), tint(0.24)] : [...found].filter((color) => contrastRatio(color, pale) >= 2.4).map((color) => lerpColor(color, ink, 0.18));
    const deep = deepTones.length > 1 ? deepTones : [tint(0.1), tint(0.28), ...deepTones];
    const light = lerpColor(pale, poor ? ink : nearestHue(found, 40), 0.12);
    const boards = lerpColor(brown, ink, mix(0.5, 0.62, floorRoll));

    // ── Floor ──
    const { width, height } = enterVisibleFrame(ctx, options);
    const cell = Math.min(width, height) / Math.pow(granularity, 0.86);
    const down = Math.max(1, Math.round(height / cell));
    const across = Math.max(1, Math.round(width / ((height / down) * 1.62)));
    const [cw, ch] = [width / across, height / down];
    const unit = Math.min(cw, ch) / 106;
    ctx.fillStyle = boards;
    ctx.fillRect(0, 0, width, height);
    const planks = Math.max(4, Math.round(height / (unit * 9)));
    for (let i = 0; i < planks; i++) {
      const [shade, joint] = rolls(place(9000, i), 2);
      ctx.fillStyle = withAlpha(shade < 0.5 ? pale : ink, 0.03 + Math.abs(shade - 0.5) * 0.12);
      ctx.fillRect(0, (i * height) / planks, width, height / planks);
      ctx.fillStyle = withAlpha(ink, 0.4);
      ctx.fillRect(0, (i * height) / planks, width, Math.max(1, unit * 0.35));
      for (let x = joint * unit * 60; x < width; x += unit * 74) ctx.fillRect(x, (i * height) / planks, Math.max(1, unit * 0.35), height / planks);
    }

    for (let row = 0; row < down; row++) for (let col = 0; col < across; col++) {
      const own = place(col - Math.floor(across / 2), row - Math.floor(down / 2));
      const [shiftX, shiftY, bandSeed] = rolls(own, 3);
      const inside = forkRand(own);
      const noise = forkRand(own);
      const threads = forkRand(own);
      const theme = Math.floor(themeStart * deep.length) + row * across + col;
      const fringe = 5;
      const w = cw / unit - fringe * 2 - 5;
      const h = ch / unit - 6;
      const knot = Math.max(Math.min(1.5, unit), unit * 0.38);
      const [kx, ky] = [Math.round((w * unit) / knot), Math.round((h * unit) / knot)];
      const loom = new Loom(kx, ky, unit / knot);
      const border = deep[theme % deep.length];
      const rest = withoutColor(deep, border);
      const look: Weave = {
        yarn,
        border,
        path: rest[theme % rest.length],
        guard: light,
        beds: [light, ...withoutColor(rest, rest[theme % rest.length]), border],
      };
      weave(loom, look, kx * (knot / unit), ky * (knot / unit), bedSize, plants, inside);

      // Rows of knots in slightly different dye lots, and bald places where the warp shows
      const left = Math.round((col + 0.5) * cw + (shiftX - 0.5) * unit * 2 - (kx * knot) / 2);
      const top = Math.round((row + 0.5) * ch + (shiftY - 0.5) * unit * 2 - (ky * knot) / 2);
      ctx.fillStyle = withAlpha(ink, 0.34);
      ctx.fillRect(left - unit * 1, top + unit * 1.2, kx * knot + unit * 3.4, ky * knot + unit * 1);
      const warp = lerpColor(pale, brown, 0.16);
      const lots = 5;
      const shades = Array.from({ length: lots * 3 }, (_, i) => {
        const lot = (i % lots) / (lots - 1) - 0.5;
        const worn = [0, mix(0.14, 0.34, wear), mix(0.3, 0.66, wear)][Math.floor(i / lots)];
        return loom.colors.map((color) => lerpColor(lerpColor(color, lot < 0 ? ink : pale, Math.abs(lot) * 0.26), warp, worn));
      });
      const bands = rolls(noise, 40);
      const cloud = rolls(noise, 400);
      const wave = (x: number, y: number) => {
        const [ix, iy] = [Math.floor(x), Math.floor(y)];
        const [tx, ty] = [smooth(x - ix), smooth(y - iy)];
        const c = (i: number, j: number) => cloud[(((i % 20) + 20) % 20) * 20 + (((j % 20) + 20) % 20)];
        return mix(mix(c(ix, iy), c(ix + 1, iy), tx), mix(c(ix, iy + 1), c(ix + 1, iy + 1), tx), ty);
      };
      const patch = 13 * (unit / knot);
      const limit = 0.98 - wear * 0.36;
      for (let j = 0; j < ky; j++) {
        const at = (j / ky) * 17 + bandSeed * 20;
        const lot = Math.round(mix(bands[Math.floor(at)], bands[Math.floor(at) + 1], smooth(at % 1)) * (lots - 1));
        const y0 = top + Math.round(j * knot);
        const y1 = top + Math.round((j + 1) * knot);
        let from = 0;
        let last = -1;
        for (let i = 0; i <= kx; i++) {
          let key = -2;
          if (i < kx) {
            const bald = wear === 0 ? 0 : wave(i / patch, (j / patch) * 2.2) * 0.7 + wave(i / 3.1 + 7, j / 1.7) * 0.3;
            key = loom.knots[j * kx + i] + 256 * (lot + lots * (bald > limit + ((i + j) % 2) * 0.12 ? 2 : bald > limit - 0.06 ? 1 : 0));
          }
          if (key === last) continue;
          if (last >= 0) {
            ctx.fillStyle = shades[last >> 8][last & 255];
            const x0 = left + Math.round(from * knot);
            ctx.fillRect(x0, y0, left + Math.round(i * knot) - x0, y1 - y0);
          }
          last = key;
          from = i;
        }
      }
      if (knot >= 2.4) {
        ctx.fillStyle = withAlpha(ink, 0.13);
        const thin = Math.max(0.6, knot * 0.2);
        for (let j = 1; j < ky; j++) ctx.fillRect(left, top + Math.round(j * knot) - thin / 2, kx * knot, thin);
        ctx.fillStyle = withAlpha(ink, 0.07);
        for (let i = 1; i < kx; i++) ctx.fillRect(left + Math.round(i * knot) - thin / 2, top, thin, ky * knot);
      }

      // Fringes: knotted bundles of warp at both short ends
      const bundles = Math.max(8, Math.round((ky * knot) / (unit * 2.1)));
      ctx.lineCap = 'round';
      for (const side of [-1, 1]) {
        const x = left + (side < 0 ? 0 : kx * knot);
        ctx.fillStyle = lerpColor(warp, ink, 0.18);
        ctx.fillRect(x - (side < 0 ? unit * 0.9 : 0), top, unit * 0.9, ky * knot);
        for (let i = 0; i < bundles; i++) {
          const [sway, long, gone] = rolls(threads, 3);
          if (gone < wear * 0.16) continue;
          const y = top + ((i + 0.5) / bundles) * ky * knot;
          const reach = side * unit * fringe * mix(0.72, 1, long);
          ctx.strokeStyle = i % 2 ? warp : lerpColor(warp, ink, 0.12);
          ctx.lineWidth = Math.max(0.8, unit * 0.42);
          ctx.beginPath();
          for (const spread of [-0.55, 0, 0.55]) {
            ctx.moveTo(x, y);
            ctx.quadraticCurveTo(x + reach * 0.5, y, x + reach, y + (spread + (sway - 0.5) * 1.6) * unit * 1.1);
          }
          ctx.stroke();
          ctx.fillStyle = warp;
          ctx.beginPath();
          ctx.ellipse(x + side * unit * 1.2, y, unit * 0.62, unit * 0.62, 0, 0, TAU);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  },
};
