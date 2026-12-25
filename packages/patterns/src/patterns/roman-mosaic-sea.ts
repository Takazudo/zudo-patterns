import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'creatures', label: 'Creatures (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'wear', label: 'Wear (whole to lost stones)', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
const STONE = 0.0135;
/** Rows of ground stones that follow the outline of a creature. */
const HALO = 3;
/** Grid cells per stone in the distance field. */
const FINE = 4.5;
/** Height of one strip of sea with its wave border, and of the border alone. */
const STRIP = 0.98;
const BORDER = 0.15;
const WAVE = 0.11;

type Ctx = CanvasRenderingContext2D;
type Paint = 'main' | 'side' | 'pale' | 'dark' | 'warm';

interface Part {
  points: Point[];
  /** Paint of the outer row, of the next ones and of the heart of the part. */
  rows: [Paint, Paint, Paint];
  /** Every second stone takes this paint. */
  every?: Paint;
}

interface Creature {
  parts: Part[];
  /** Round eyes, laid last and sized in stones so they stay clear. */
  eyes: Point[];
}

interface Stone {
  x: number;
  y: number;
  quad: number[];
  part: number;
  row: number;
  /** Direction towards the outline. */
  nx: number;
  ny: number;
  index: number;
}

interface Laid extends Creature {
  stones: Stone[];
  halo: Stone[];
  /** Outline of the outermost ground row. */
  edge: Point[][];
  /** Distance to the creature in plane units, negative inside. */
  distance: (x: number, y: number) => number;
  radius: number;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

const spline = (from: readonly number[][], closed: boolean, per = 8): number[][] => {
  const count = from.length;
  const at = (i: number) => (closed ? from[wrapIndex(i, count)] : from[Math.max(0, Math.min(count - 1, i))]);
  const out: number[][] = [];
  for (let i = 0; i < (closed ? count : count - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < per; s++) {
      const t = s / per;
      out.push(b.map((_, k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3)));
    }
  }
  if (!closed) out.push(from[count - 1]);
  return out;
};

const blob = (points: readonly number[][]): Point[] => spline(points, true).map(([x, y]) => ({ x, y }));
const poly = (points: readonly number[][]): Point[] => points.map(([x, y]) => ({ x, y }));
const oval = (x: number, y: number, rx: number, ry: number, turn = 0): Point[] =>
  Array.from({ length: 28 }, (_, i) => {
    const [u, v] = [Math.cos((i * TAU) / 28) * rx, Math.sin((i * TAU) / 28) * ry];
    return { x: x + u * Math.cos(turn) - v * Math.sin(turn), y: y + u * Math.sin(turn) + v * Math.cos(turn) };
  });

/** A tapering limb along [x, y, half width] points, never thinner than one stone. */
function limb(path: readonly number[][], thinnest: number, shift = 0): Point[] {
  const spine = spline(path, false, 10);
  const [left, right]: [Point[], Point[]] = [[], []];
  spine.forEach(([x, y, half], i) => {
    const [ax, ay] = spine[Math.max(0, i - 1)];
    const [bx, by] = spine[Math.min(spine.length - 1, i + 1)];
    const length = Math.hypot(bx - ax, by - ay) || 1;
    const [nx, ny] = [-(by - ay) / length, (bx - ax) / length];
    const h = Math.max(half, thinnest);
    const [cx, cy] = [x + nx * half * shift, y + ny * half * shift];
    left.push({ x: cx + nx * h, y: cy + ny * h });
    right.push({ x: cx - nx * h, y: cy - ny * h });
  });
  return [...left, ...right.reverse()];
}

const mirrorX = (points: readonly number[][]) => points.map(([x, ...rest]) => [-x, ...rest]);

type Maker = (thin: number) => Creature;

const octopus: Maker = (thin) => {
  const parts: Part[] = [];
  const arms = [
    [[0.03, 0.02, 0.034], [0.13, 0.04, 0.032], [0.23, -0.02, 0.026], [0.28, -0.12, 0.02], [0.23, -0.2, 0.015], [0.17, -0.17, 0.011], [0.19, -0.12, 0.008]],
    [[0.04, 0.05, 0.034], [0.15, 0.1, 0.032], [0.27, 0.08, 0.025], [0.35, 0.0, 0.019], [0.36, -0.09, 0.014], [0.31, -0.11, 0.01], [0.29, -0.07, 0.008]],
    [[0.04, 0.07, 0.034], [0.13, 0.17, 0.032], [0.25, 0.18, 0.025], [0.35, 0.13, 0.018], [0.41, 0.17, 0.013], [0.38, 0.23, 0.01], [0.33, 0.21, 0.008]],
    [[0.02, 0.09, 0.032], [0.05, 0.2, 0.03], [0.14, 0.27, 0.024], [0.23, 0.26, 0.018], [0.27, 0.3, 0.013], [0.23, 0.34, 0.01], [0.18, 0.33, 0.008]],
  ];
  // The two sides differ a little, so the animal does not look folded
  const other = arms.map((arm, i) => mirrorX(arm).map(([x, y, h]) => [x * (0.94 + i * 0.03), y * (i % 2 ? 1.07 : 0.93) + (i === 0 ? 0.03 : 0), h]));
  arms.forEach((arm, i) => {
    for (const [side, path] of [[1, arm], [-1, other[i]]] as const) {
      parts.push({ points: limb(path, thin), rows: ['main', 'main', 'side'] });
      const suckers = path.slice(1).map(([x, y, half]) => [x, y, half * 0.32]);
      parts.push({ points: limb(suckers, thin, side * 1.75), rows: ['pale', 'pale', 'pale'], every: 'side' });
    }
  });
  parts.push({
    points: blob([[0, -0.33], [0.1, -0.28], [0.135, -0.17], [0.1, -0.06], [0.085, 0.04], [0, 0.09], [-0.085, 0.04], [-0.1, -0.06], [-0.135, -0.17], [-0.1, -0.28]]),
    rows: ['dark', 'main', 'side'],
  });
  return { parts, eyes: [{ x: 0.048, y: -0.035 }, { x: -0.048, y: -0.035 }] };
};

const dolphin: Maker = (thin) => ({
  parts: [
    { points: blob([[-0.27, 0.1], [-0.3, 0.02], [-0.37, -0.03], [-0.36, 0.06], [-0.31, 0.12], [-0.33, 0.19], [-0.31, 0.25], [-0.25, 0.2], [-0.235, 0.13]]), rows: ['dark', 'side', 'side'] },
    { points: blob([[0.07, -0.11], [0.01, -0.2], [-0.07, -0.24], [-0.05, -0.17], [-0.06, -0.09]]), rows: ['dark', 'side', 'side'] },
    { points: blob([[0.25, 0.015], [0.33, 0.035], [0.375, 0.07], [0.34, 0.09], [0.24, 0.085]]), rows: ['side', 'side', 'side'] },
    { points: limb([[0.265, 0.04, 0.035], [0.2, 0.0, 0.074], [0.09, -0.045, 0.088], [-0.03, -0.045, 0.078], [-0.14, 0.0, 0.055], [-0.22, 0.07, 0.03], [-0.265, 0.125, 0.018]], thin), rows: ['dark', 'main', 'main'] },
    { points: limb([[0.24, 0.085, 0.01], [0.15, 0.055, 0.02], [0.04, 0.01, 0.026], [-0.06, 0.01, 0.022], [-0.15, 0.045, 0.014], [-0.21, 0.09, 0.007]], thin), rows: ['pale', 'pale', 'pale'] },
    { points: blob([[0.13, 0.05], [0.12, 0.13], [0.06, 0.2], [0.05, 0.13], [0.06, 0.04]]), rows: ['dark', 'side', 'side'] },
  ],
  eyes: [{ x: 0.225, y: 0.0 }],
});

const lobster: Maker = (thin) => {
  const parts: Part[] = [];
  const both = (path: number[][], rows: Part['rows'], make: 'limb' | 'blob' = 'limb') => {
    for (const side of [path, mirrorX(path)]) parts.push({ points: make === 'limb' ? limb(side, thin) : blob(side), rows });
  };
  both([[0.02, -0.17, 0.006], [0.07, -0.29, 0.005], [0.16, -0.36, 0.004], [0.28, -0.35, 0.004]], ['side', 'side', 'side']);
  for (const [y, reach, drop] of [[-0.07, 0.19, -0.02], [-0.025, 0.2, 0.035], [0.02, 0.19, 0.09], [0.06, 0.16, 0.14]]) {
    both([[0.03, y, 0.01], [reach * 0.6, y - 0.015, 0.009], [reach, y + drop + 0.03, 0.007]], ['side', 'side', 'side']);
  }
  both([[0.04, -0.12, 0.018], [0.11, -0.13, 0.018], [0.15, -0.19, 0.02]], ['main', 'main', 'main']);
  both([[0.13, -0.18], [0.115, -0.25], [0.14, -0.33], [0.17, -0.3], [0.165, -0.25], [0.195, -0.25], [0.215, -0.31], [0.235, -0.24], [0.21, -0.17], [0.16, -0.15]], ['dark', 'main', 'side'], 'blob');
  both([[0.012, 0.245], [0.05, 0.255], [0.105, 0.31], [0.07, 0.345], [0.02, 0.3]], ['dark', 'side', 'side'], 'blob');
  parts.push({ points: blob([[-0.02, 0.25], [0.02, 0.25], [0.035, 0.34], [0, 0.365], [-0.035, 0.34]]), rows: ['dark', 'side', 'side'] });
  for (let i = 5; i >= 0; i--) {
    const [y, w] = [0.055 + i * 0.037, 0.066 - i * 0.0065];
    parts.push({ points: blob([[-w, y], [0, y - 0.03], [w, y], [w * 0.96, y + 0.03], [0, y + 0.02], [-w * 0.96, y + 0.03]]), rows: i % 2 ? ['side', 'side', 'side'] : ['main', 'main', 'main'] });
  }
  parts.push({ points: blob([[0, -0.21], [0.045, -0.15], [0.07, -0.06], [0.066, 0.03], [0, 0.065], [-0.066, 0.03], [-0.07, -0.06], [-0.045, -0.15]]), rows: ['dark', 'main', 'side'] });
  return { parts, eyes: [{ x: 0.035, y: -0.175 }, { x: -0.035, y: -0.175 }] };
};

/** Fish of any build: half length, half height, and how the flank is laid. */
const fish = (l: number, h: number, flank: 'stripe' | 'bars' | 'plain'): Maker => (thin) => {
  const parts: Part[] = [
    { points: blob([[-l * 0.72, 0], [-l * 1.02, -h * 0.85], [-l * 1.12, -h * 0.8], [-l * 0.98, 0], [-l * 1.12, h * 0.8], [-l * 1.02, h * 0.85]]), rows: ['side', 'side', 'side'] },
    { points: blob([[l * 0.35, -h * 0.8], [l * 0.05, -h * 1.5], [-l * 0.35, -h * 1.3], [-l * 0.4, -h * 0.55]]), rows: ['side', 'side', 'side'] },
    { points: blob([[l * 0.1, h * 0.8], [-l * 0.12, h * 1.42], [-l * 0.36, h * 1.1], [-l * 0.3, h * 0.6]]), rows: ['side', 'side', 'side'] },
    { points: blob([[l, h * 0.06], [l * 0.72, -h * 0.66], [l * 0.2, -h], [-l * 0.35, -h * 0.72], [-l * 0.82, -h * 0.17], [-l * 0.82, h * 0.17], [-l * 0.35, h * 0.72], [l * 0.2, h], [l * 0.7, h * 0.66]]), rows: ['dark', 'main', 'main'] },
  ];
  if (flank === 'stripe') parts.push({ points: limb([[l * 0.42, 0, h * 0.2], [0, 0.0, h * 0.22], [-l * 0.75, 0, h * 0.06]], thin), rows: ['pale', 'pale', 'pale'] });
  if (flank === 'bars') {
    for (const [x, top] of [[0.2, 0.74], [-0.1, 0.64], [-0.4, 0.44]]) {
      parts.push({ points: limb([[l * (x + 0.05), -h * top, h * 0.1], [l * (x - 0.02), 0, h * 0.13], [l * (x + 0.05), h * top, h * 0.1]], thin), rows: ['pale', 'pale', 'pale'] });
    }
  }
  if (flank === 'plain') parts.push({ points: limb([[l * 0.5, h * 0.58, h * 0.14], [0, h * 0.62, h * 0.2], [-l * 0.6, h * 0.24, h * 0.1]], thin), rows: ['pale', 'pale', 'pale'] });
  parts.push({ points: blob([[l, h * 0.06], [l * 0.74, -h * 0.6], [l * 0.52, -h * 0.76], [l * 0.42, 0], [l * 0.52, h * 0.76], [l * 0.74, h * 0.6]]), rows: ['side', 'warm', 'warm'] });
  return { parts, eyes: [{ x: l * 0.66, y: -h * 0.16 }] };
};

const eel: Maker = (thin) => {
  const spine = [[0.2, -0.05, 0.026], [0.14, -0.075, 0.032], [0.05, -0.03, 0.032], [-0.02, 0.05, 0.03], [-0.1, 0.06, 0.026], [-0.15, -0.01, 0.02], [-0.21, -0.05, 0.012], [-0.25, -0.02, 0.006]];
  return {
    parts: [
      { points: limb(spine.slice(1).map(([x, y, h]) => [x, y - 0.012, h * 1.45]), thin), rows: ['side', 'side', 'side'] },
      { points: limb(spine, thin), rows: ['dark', 'main', 'pale'] },
      { points: blob([[0.14, -0.105], [0.21, -0.085], [0.255, -0.045], [0.215, -0.025], [0.15, -0.04]]), rows: ['main', 'warm', 'warm'] },
    ],
    eyes: [{ x: 0.205, y: -0.062 }],
  };
};

const crab: Maker = (thin) => {
  const parts: Part[] = [];
  const both = (path: number[][], rows: Part['rows'], make: 'limb' | 'blob' = 'limb') => {
    for (const side of [path, mirrorX(path)]) parts.push({ points: make === 'limb' ? limb(side, thin) : blob(side), rows });
  };
  for (const [y, lift] of [[0.0, -0.02], [0.03, 0.02], [0.055, 0.06]]) {
    both([[0.05, y, 0.01], [0.13, y + lift - 0.02, 0.009], [0.165, y + lift + 0.045, 0.007]], ['side', 'side', 'side']);
  }
  both([[0.06, -0.04, 0.014], [0.12, -0.06, 0.014], [0.13, -0.1, 0.014]], ['main', 'main', 'main']);
  both([[0.1, -0.1], [0.075, -0.15], [0.09, -0.195], [0.115, -0.175], [0.115, -0.145], [0.14, -0.15], [0.16, -0.185], [0.175, -0.13], [0.14, -0.09]], ['dark', 'side', 'side'], 'blob');
  parts.push({ points: blob([[0, -0.07], [0.07, -0.06], [0.1, -0.01], [0.06, 0.06], [0, 0.08], [-0.06, 0.06], [-0.1, -0.01], [-0.07, -0.06]]), rows: ['dark', 'main', 'side'] });
  return { parts, eyes: [{ x: 0.03, y: -0.072 }, { x: -0.03, y: -0.072 }] };
};

const scallop: Maker = () => {
  const parts: Part[] = [{ points: poly([[-0.04, 0.045], [0.04, 0.045], [0.032, 0.075], [-0.032, 0.075]]), rows: ['side', 'side', 'side'] }];
  const ribs = 7;
  for (let i = 0; i < ribs; i++) {
    const [a, b] = [-Math.PI + 0.12 + (i * (Math.PI - 0.24)) / ribs, -Math.PI + 0.12 + ((i + 1) * (Math.PI - 0.24)) / ribs];
    const mid = (a + b) / 2;
    const at = (angle: number, r: number) => [Math.cos(angle) * r, 0.055 + Math.sin(angle) * r * 1.02];
    parts.push({ points: poly([at(mid, 0.004), at(a, 0.088), at(mid, 0.106), at(b, 0.088)]), rows: i % 2 ? ['main', 'main', 'main'] : ['warm', 'warm', 'warm'] });
  }
  return { parts, eyes: [] };
};

const whelk: Maker = () => {
  const bands: Part[] = [];
  const widths = [0.058, 0.05, 0.036, 0.024, 0.013];
  let x = 0.035;
  widths.forEach((w, i) => {
    const next = x - 0.035 + i * 0.003;
    bands.push({ points: blob([[x + 0.012, -w], [x + 0.02, 0], [x + 0.012, w], [next, w * 0.78], [next - 0.004, 0], [next, -w * 0.78]]), rows: i % 2 ? ['main', 'main', 'main'] : ['warm', 'warm', 'warm'] });
    x = next;
  });
  return {
    parts: [{ points: blob([[0.03, -0.05], [0.09, -0.045], [0.135, 0.01], [0.1, 0.04], [0.06, 0.066], [0.03, 0.05]]), rows: ['dark', 'side', 'side'] }, ...bands.reverse()],
    eyes: [],
  };
};

const starfish: Maker = () => ({
  parts: [
    {
      points: blob(Array.from({ length: 10 }, (_, i) => {
        const r = i % 2 ? 0.036 : 0.098;
        return [Math.sin((i * TAU) / 10) * r, -Math.cos((i * TAU) / 10) * r];
      })),
      rows: ['warm', 'pale', 'warm'],
    },
  ],
  eyes: [],
});

const urchin: Maker = (thin) => ({
  parts: [
    ...Array.from({ length: 12 }, (_, i): Part => {
      const [c, s] = [Math.cos((i * TAU) / 12), Math.sin((i * TAU) / 12)];
      return { points: limb([[c * 0.03, s * 0.03, 0.007], [c * 0.095, s * 0.095, 0.004]], thin), rows: ['dark', 'dark', 'dark'] };
    }),
    { points: oval(0, 0, 0.052, 0.052), rows: ['dark', 'side', 'warm'] },
  ],
  eyes: [],
});

const HEROES: Maker[] = [octopus, dolphin, lobster];
const MIDDLE: Maker[] = [fish(0.155, 0.072, 'bars'), eel, fish(0.19, 0.048, 'stripe'), crab, fish(0.16, 0.058, 'plain')];
const SMALL: Maker[] = [scallop, starfish, whelk, fish(0.085, 0.034, 'plain'), urchin];

// ── Laying stones ───────────────────────────────────────────────────────────

/** Squared distances to the nearest marked cell of a line, in place. */
function sweep(line: Float64Array, count: number, hull: Int32Array, border: Float64Array, out: Float64Array) {
  let k = 0;
  hull[0] = 0;
  border[0] = -Infinity;
  border[1] = Infinity;
  for (let q = 1; q < count; q++) {
    let s = (line[q] + q * q - (line[hull[k]] + hull[k] * hull[k])) / (2 * q - 2 * hull[k]);
    while (s <= border[k]) {
      k--;
      s = (line[q] + q * q - (line[hull[k]] + hull[k] * hull[k])) / (2 * q - 2 * hull[k]);
    }
    k++;
    hull[k] = q;
    border[k] = s;
    border[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < count; q++) {
    while (border[k + 1] < q) k++;
    out[q] = (q - hull[k]) ** 2 + line[hull[k]];
  }
}

/**
 * Lay stones in rows along the outlines of `parts` and of the ground around
 * them: rasterise the parts, measure every cell's distance to the nearest
 * outline and walk along lines of equal distance.
 */
function layStones(parts: readonly Part[], stone: number, margin: number) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { points } of parts) {
    for (const { x, y } of points) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  const cell = stone / FINE;
  [x0, y0] = [x0 - margin, y0 - margin];
  const [w, h] = [Math.ceil((x1 + margin - x0) / cell) + 1, Math.ceil((y1 + margin - y0) / cell) + 1];
  const label = new Uint8Array(w * h);
  parts.forEach(({ points }, id) => {
    const top = Math.max(0, Math.ceil((Math.min(...points.map((p) => p.y)) - y0) / cell));
    const bottom = Math.min(h - 1, Math.floor((Math.max(...points.map((p) => p.y)) - y0) / cell));
    for (let row = top; row <= bottom; row++) {
      const y = y0 + row * cell;
      const cuts: [number, number][] = [];
      points.forEach((a, i) => {
        const b = points[(i + 1) % points.length];
        if (a.y <= y !== b.y <= y) cuts.push([a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x), a.y < b.y ? 1 : -1]);
      });
      cuts.sort((a, b) => a[0] - b[0]);
      let winding = 0;
      for (let i = 0; i + 1 < cuts.length; i++) {
        winding += cuts[i][1];
        if (winding === 0) continue;
        const from = Math.max(0, Math.ceil((cuts[i][0] - x0) / cell));
        const to = Math.min(w - 1, Math.floor((cuts[i + 1][0] - x0) / cell));
        if (to >= from) label.fill(id + 1, row * w + from, row * w + to + 1);
      }
    }
  });

  const far = 1e12;
  const field = new Float64Array(w * h).fill(far);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const id = label[i];
      if ((x > 0 && label[i - 1] !== id) || (x < w - 1 && label[i + 1] !== id) || (y > 0 && label[i - w] !== id) || (y < h - 1 && label[i + w] !== id)) field[i] = 0;
    }
  }
  const longest = Math.max(w, h);
  const [hull, border] = [new Int32Array(longest), new Float64Array(longest + 1)];
  const [line, out] = [new Float64Array(longest), new Float64Array(longest)];
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) line[y] = field[y * w + x];
    sweep(line, h, hull, border, out);
    for (let y = 0; y < h; y++) field[y * w + x] = out[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) line[x] = field[y * w + x];
    sweep(line, w, hull, border, out);
    for (let x = 0; x < w; x++) field[y * w + x] = Math.sqrt(out[x]) + 0.5;
  }

  const at = (x: number, y: number) => {
    const [gx, gy] = [Math.round((x - x0) / cell), Math.round((y - y0) / cell)];
    return gx < 0 || gy < 0 || gx >= w || gy >= h ? -1 : gy * w + gx;
  };
  /** Closed or open lines where the field crosses `level`, in plane units. */
  const contours = (level: number): Point[][] => {
    const near = new Int32Array(w * h * 4).fill(-1);
    const join = (a: number, b: number) => {
      near[a * 2 + (near[a * 2] < 0 ? 0 : 1)] = b;
      near[b * 2 + (near[b * 2] < 0 ? 0 : 1)] = a;
    };
    const used: number[] = [];
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const i = y * w + x;
        const [a, b, c, d] = [field[i] > level, field[i + 1] > level, field[i + w + 1] > level, field[i + w] > level];
        if (a === b && b === c && c === d) continue;
        // Edge ids: 2i is the edge to the right of cell i, 2i + 1 the edge below it
        const crossings: number[] = [];
        if (a !== b) crossings.push(i * 2);
        if (b !== c) crossings.push((i + 1) * 2 + 1);
        if (c !== d) crossings.push((i + w) * 2);
        if (d !== a) crossings.push(i * 2 + 1);
        for (let k = 0; k + 1 < crossings.length; k += 2) join(crossings[k], crossings[k + 1]);
        used.push(crossings[0]);
        if (crossings.length > 2) used.push(crossings[2]);
      }
    }
    const point = (edge: number): Point => {
      const i = edge >> 1;
      const j = edge & 1 ? i + w : i + 1;
      const t = (level - field[i]) / (field[j] - field[i] || 1);
      const [x, y] = [i % w, Math.floor(i / w)];
      return { x: x0 + (x + (edge & 1 ? 0 : t)) * cell, y: y0 + (y + (edge & 1 ? t : 0)) * cell };
    };
    const done = new Set<number>();
    const lines: Point[][] = [];
    for (const start of used) {
      if (done.has(start)) continue;
      const trail: Point[] = [];
      let [before, edge] = [-1, start];
      while (edge >= 0 && !done.has(edge)) {
        done.add(edge);
        trail.push(point(edge));
        const next = near[edge * 2] !== before ? near[edge * 2] : near[edge * 2 + 1];
        [before, edge] = [edge, next];
      }
      if (trail.length >= 3) lines.push(trail);
    }
    return lines.map((trail) => {
      let points = trail;
      for (let pass = 0; pass < 3; pass++) {
        points = points.map((p, i) => {
          const [a, b] = [points[wrapIndex(i - 1, points.length)], points[(i + 1) % points.length]];
          return { x: (a.x + p.x * 2 + b.x) / 4, y: (a.y + p.y * 2 + b.y) / 4 };
        });
      }
      return points;
    });
  };

  const stones: Stone[] = [];
  const halo: Stone[] = [];
  const taken = new Map<number, Stone[]>();
  const key = (gx: number, gy: number) => gx * 8192 + gy;
  const nearest = (x: number, y: number): { gap: number; stone?: Stone } => {
    const [gx, gy] = [Math.floor((x - x0) / stone), Math.floor((y - y0) / stone)];
    let best: { gap: number; stone?: Stone } = { gap: Infinity };
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iy = gy - 1; iy <= gy + 1; iy++) {
        for (const other of taken.get(key(ix, iy)) ?? []) {
          const gap = Math.hypot(other.x - x, other.y - y);
          if (gap < best.gap) best = { gap, stone: other };
        }
      }
    }
    return best;
  };
  const put = (item: Stone) => {
    const id = key(Math.floor((item.x - x0) / stone), Math.floor((item.y - y0) / stone));
    const list = taken.get(id);
    if (list) list.push(item);
    else taken.set(id, [item]);
    (item.part >= 0 ? stones : halo).push(item);
  };
  let deepest = 0;
  for (let i = 0; i < field.length; i++) if (label[i] > 0) deepest = Math.max(deepest, field[i]);
  const levels = Math.max(HALO, Math.ceil(deepest / FINE));
  for (let row = 0; row < levels; row++) {
    for (const points of contours((row + 0.5) * FINE)) {
      const lengths = [0];
      points.forEach((p, i) => {
        const q = points[(i + 1) % points.length];
        lengths.push(lengths[i] + Math.hypot(q.x - p.x, q.y - p.y));
      });
      const total = lengths[points.length];
      const count = Math.max(1, Math.round(total / (stone * 1.02)));
      if (total < stone * 2.6) continue;
      let segment = 0;
      const along = (distance: number) => {
        const target = Math.min(distance, total - 1e-9);
        while (lengths[segment + 1] < target) segment++;
        const [p, q] = [points[segment], points[(segment + 1) % points.length]];
        const span = lengths[segment + 1] - lengths[segment] || 1;
        const t = (target - lengths[segment]) / span;
        const [a, b] = [points[wrapIndex(segment - 2, points.length)], points[(segment + 3) % points.length]];
        const reach = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, nx: -(b.y - a.y) / reach, ny: (b.x - a.x) / reach };
      };
      let from = along(0);
      const first = from;
      for (let i = 0; i < count; i++) {
        const to = i === count - 1 ? first : along(((i + 1) * total) / count);
        const [x, y] = [(from.x + to.x) / 2, (from.y + to.y) / 2];
        const cellAt = at(x, y);
        const id = cellAt < 0 ? 0 : label[cellAt];
        if (cellAt >= 0 && (id > 0 || row < HALO) && Math.hypot(to.x - from.x, to.y - from.y) > stone * 0.6 && nearest(x, y).gap > stone * 0.66) {
          const half = stone * 0.5;
          // Towards the outline the distance falls
          const probe = at(x + from.nx * cell * 2, y + from.ny * cell * 2);
          const sign = probe >= 0 && field[probe] < field[cellAt] ? 1 : -1;
          const quad = [
            from.x + from.nx * half, from.y + from.ny * half,
            to.x + to.nx * half, to.y + to.ny * half,
            to.x - to.nx * half, to.y - to.ny * half,
            from.x - from.nx * half, from.y - from.ny * half,
          ];
          put({ x, y, quad, part: id - 1, row, nx: from.nx * sign, ny: from.ny * sign, index: i });
        }
        from = to;
      }
    }
  }
  // Small cut stones fill what the rows leave open, widest places first
  for (const least of [0.46, 0.32, 0.2]) {
    for (let gy = 1; gy < h; gy += 2) {
      for (let gx = 1; gx < w; gx += 2) {
        const i = gy * w + gx;
        const room = field[i] / FINE;
        if (room < least || (label[i] === 0 && room > HALO)) continue;
        const [x, y] = [x0 + gx * cell, y0 + gy * cell];
        const { gap, stone: other } = nearest(x, y);
        if (gap < stone * (0.52 + Math.min(0.5, room) * 0.62)) continue;
        const [nx, ny] = other ? [other.nx, other.ny] : [0, 1];
        const half = stone * Math.min(0.42, Math.max(0.3, room));
        const quad = [[-1, 1], [1, 1], [1, -1], [-1, -1]].flatMap(([u, v]) => [x + (-ny * u + nx * v) * half, y + (nx * u + ny * v) * half]);
        put({ x, y, quad, part: label[i] - 1, row: Math.floor(room), nx, ny, index: gx + gy });
      }
    }
  }
  const inside = (i: number) => (label[i] > 0 ? -field[i] : field[i]) * cell;
  const distance = (x: number, y: number) => {
    const cx = Math.max(x0, Math.min(x0 + (w - 1) * cell, x));
    const cy = Math.max(y0, Math.min(y0 + (h - 1) * cell, y));
    return inside(at(cx, cy)) + Math.hypot(x - cx, y - cy);
  };
  return { stones, halo, distance, contours, radius: Math.max(Math.hypot(x0, y0), Math.hypot(x1 + margin, y1 + margin), Math.hypot(x0, y1 + margin), Math.hypot(x1 + margin, y0)) };
}

function layCreature(make: Maker, stone: number): Laid {
  const creature = make(stone * 0.56);
  const laid = layStones(creature.parts, stone, stone * (HALO + 1.4));
  const edge = laid.contours(HALO * FINE).filter((points) => {
    const p = points[0];
    return laid.distance(p.x, p.y) > 0;
  });
  return { ...creature, ...laid, edge };
}

interface Swimmer {
  laid: Laid;
  /** The same creature in the grain that all places are planned with. */
  plan: Laid;
  x: number;
  y: number;
  cos: number;
  sin: number;
  flip: number;
  paints: Record<Paint, string>;
  id: number;
}

const toPlane = (s: Swimmer, x: number, y: number): [number, number] => {
  const u = x * s.flip;
  return [s.x + u * s.cos - y * s.sin, s.y + u * s.sin + y * s.cos];
};
const clearOf = (s: Swimmer, x: number, y: number): number => {
  const [dx, dy] = [x - s.x, y - s.y];
  if (Math.hypot(dx, dy) > s.plan.radius) return Infinity;
  return s.plan.distance((dx * s.cos + dy * s.sin) * s.flip, -dx * s.sin + dy * s.cos);
};

// scheme-mode: semantic — bg as the floor, its tints as ground stones, sea colours by nearest hue, darkest and lightest for outlines
export const romanMosaicSea: PatternGenerator = {
  name: 'roman-mosaic-sea',
  displayName: 'Roman Mosaic Sea',
  description:
    'An ancient Roman floor mosaic of the sea: an octopus, dolphins, lobster, crab, eel, fish and shells laid in small stones, with rows of tesserae that flow around every creature, a running wave border and a few lost stones',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const creatures = getParam(options, paramDefs, 'creatures');
    const wear = getParam(options, paramDefs, 'wear');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    // Stones never get smaller than a few pixels, so they stay stones
    const stone = Math.max(STONE * stoneSize, (1.9 + stoneSize) / unit);

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const clear = fgColors.filter((color) => contrastRatio(color, bg) > 1.5 && (night || color !== strong));
    const paints = new Set(clear).size > 1 ? clear : [...clear, ...[0.12, 0.36, 0.58].map((t) => lerpColor(strong, bg, t))];
    const [red, blue, gold, green] = [8, 212, 44, 160].map((hue) => nearestHue(paints, hue));
    const cream = night ? strong : lerpColor(bg, gold, 0.12);
    // Joints of tiny stones would add up to a grey veil
    const veil = Math.max(0.4, Math.min(1, (stone * unit - 2) / 5));
    const mortar = night ? lerpColor(bg, '#000000', 0.35) : lerpColor(bg, lerpColor(strong, gold, 0.3), 0.25 * veil);
    const floor = night ? lerpColor(bg, strong, 0.13) : bg;
    const sea = lerpColor(floor, blue, night ? 0.4 : 0.42);
    const dress = (main: string, second: string): Record<Paint, string> => {
      const visible = [second, lerpColor(main, strong, 0.4), cream].filter((color) => contrastRatio(color, floor) > 1.45);
      const side = contrastingColor(main, [...visible, lerpColor(main, bg, 0.3)], 1.2);
      return {
        main,
        side,
        pale: contrastingColor(main, [cream, lerpColor(main, night ? bg : strong, 0.55), strong], 1.5),
        dark: night ? lerpColor(main, bg, 0.42) : lerpColor(strong, main, 0.22),
        warm: contrastingColor(floor, [...withoutColor([gold, red], main), side], 1.4),
      };
    };
    const outfits = {
      hero: [dress(red, lerpColor(red, gold, 0.55)), dress(blue, lerpColor(blue, cream, 0.35)), dress(red, gold)],
      other: [dress(gold, red), dress(green, gold), dress(blue, red), dress(red, gold), dress(green, blue), dress(gold, blue)],
    };

    // ── Who swims where ──
    const pools = new Map<number, Map<Maker, Laid>>();
    const laidOf = (make: Maker, grain: number) => {
      const pool = pools.get(grain) ?? new Map<Maker, Laid>();
      pools.set(grain, pool);
      const laid = pool.get(make) ?? layCreature(make, grain);
      pool.set(make, laid);
      return laid;
    };
    // Places are planned with one grain, so neither the slider nor the picture size moves a creature
    const plan = STONE * 1.2;
    const borderH = Math.max(BORDER, Math.min(0.2, stone * 9));
    const room = (STRIP - BORDER) / 2;
    const [firstHero, slide, lift, waveShift, bend] = Array.from({ length: 5 }, (_, i) => place(0, i)());
    const stripY = (j: number) => (j + (lift - 0.5) * 0.11) * STRIP;
    const CELL = 1.3;
    const idOf = (j: number, i: number, n: number) => (j * 512 + i) * 16 + n;
    const heroAt = (j: number, i: number): Swimmer => {
      const random = place(1, j, i);
      const kind = wrapIndex(i + j + Math.floor(firstHero * 3), 3);
      const [a, b, c, d] = Array.from({ length: 4 }, random);
      const turn = (a - 0.5) * (kind === 0 ? 0.3 : kind === 1 ? 0.5 : 1.3);
      return {
        laid: laidOf(HEROES[kind], stone),
        plan: laidOf(HEROES[kind], plan),
        x: (i + (slide - 0.5) * 0.45 + (wrapIndex(j, 2) ? 0.5 : 0) + (b - 0.5) * 0.08) * CELL,
        y: stripY(j) + (c - 0.5) * (kind === 1 ? 0.12 : 0.02),
        cos: Math.cos(turn),
        sin: Math.sin(turn),
        flip: d < 0.5 ? 1 : -1,
        paints: outfits.hero[kind],
        id: idOf(j, i, 0),
      };
    };
    const fits = (candidate: Swimmer, others: readonly Swimmer[], left: number, right: number, middle: number) => {
      const slack = plan * 0.6;
      for (const loop of candidate.plan.edge) {
        const stride = Math.max(1, Math.floor(loop.length / 30));
        for (let i = 0; i < loop.length; i += stride) {
          const [x, y] = toPlane(candidate, loop[i].x, loop[i].y);
          if (x < left || x > right || Math.abs(y - middle) > room - slack) return false;
          for (const other of others) if (clearOf(other, x, y) < plan * HALO + slack) return false;
        }
      }
      return true;
    };
    const swimmers: Swimmer[] = [];
    const strips = Math.ceil(halfH / STRIP) + 1;
    const cells = Math.ceil(halfW / CELL) + 2;
    for (let j = -strips; j <= strips; j++) {
      if (Math.abs(stripY(j)) > halfH + STRIP / 2) continue;
      for (let i = -cells; i <= cells; i++) {
        const [hero, next] = [heroAt(j, i), heroAt(j, i + 1)];
        if (hero.x > halfW + 0.5 || next.x < -halfW - 0.5) continue;
        swimmers.push(hero);
        const group = [hero, next];
        const random = place(2, j, i);
        const first = Math.floor(random() * MIDDLE.length);
        const firstSmall = Math.floor(random() * SMALL.length);
        const wanted = 14;
        for (let n = 0; n < wanted; n++) {
          const small = n >= 5;
          const make = small ? SMALL[(firstSmall + n) % SMALL.length] : MIDDLE[(first + n) % MIDDLE.length];
          const laid = laidOf(make, stone);
          const planned = laidOf(make, plan);
          const outfit = outfits.other[(first + n * 5) % outfits.other.length];
          const own = place(3, j, i, n);
          for (let attempt = 0; attempt < (small ? 24 : 40); attempt++) {
            const turn = (own() - 0.5) * (small ? 2.4 : 1);
            const candidate: Swimmer = {
              laid,
              plan: planned,
              x: hero.x + own() * (next.x - hero.x),
              y: stripY(j) + (own() - 0.5) * 2 * room,
              cos: Math.cos(turn),
              sin: Math.sin(turn),
              flip: own() < 0.5 ? 1 : -1,
              paints: outfit,
              id: idOf(j, i, n + 1),
            };
            if (!fits(candidate, group, hero.x, next.x, stripY(j))) continue;
            group.push(candidate);
            break;
          }
        }
        // Fewer creatures leave open water; nobody else moves
        const guests = group.slice(2);
        guests.forEach((guest, n) => {
          if ((((n * 3) % 7) + 0.5) / 7 < creatures + 0.08) swimmers.push(guest);
        });
      }
    }

    // ── Stones ──
    const salt = Math.floor(place(4)() * 1e9);
    const hash = (a: number, b: number, c = 0) => {
      let h = salt ^ Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35);
      h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
      h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
      return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
    };
    const smooth = (x: number, y: number, c: number) => {
      const [ix, iy] = [Math.floor(x), Math.floor(y)];
      const [fx, fy] = [x - ix, y - iy].map((t) => t * t * (3 - 2 * t));
      const top = hash(ix, iy, c) * (1 - fx) + hash(ix + 1, iy, c) * fx;
      const low = hash(ix, iy + 1, c) * (1 - fx) + hash(ix + 1, iy + 1, c) * fx;
      return top * (1 - fy) + low * fy;
    };
    /** Whether the stone that lay here is gone. Losses come in patches, and creatures lose less. */
    const lost = (x: number, y: number, chance: number, keep: number) => {
      if (wear === 0) return false;
      const patch = smooth(x / 0.2, y / 0.2, 91) * 0.72 + smooth(x / 0.055, y / 0.055, 92) * 0.28;
      return patch < 0.13 + wear * 0.17 - keep || chance < wear * 0.022;
    };
    const tints = new Map<string, string[]>();
    const shadeOf = (color: string, value: number) => {
      let list = tints.get(color);
      if (!list) {
        const away = night ? '#000000' : strong;
        const [deep, lit] = color === floor ? [0.1, 0.12] : [0.2, 0.28];
        list = [lerpColor(color, away, deep), lerpColor(color, away, deep / 2), color, color, lerpColor(color, '#ffffff', lit / 2), lerpColor(color, '#ffffff', lit)];
        tints.set(color, list);
      }
      return list[Math.floor(value * list.length)];
    };
    const buckets = new Map<string, number[]>();
    const joint = Math.max(0.12, Math.min(0.24, 0.9 / (stone * unit)));
    /** Queue one stone, a little uneven and smaller than its place. */
    const lay = (color: string, quad: readonly number[], a: number, b: number) => {
      const fill = shadeOf(color, hash(a, b, 1));
      let list = buckets.get(fill);
      if (!list) buckets.set(fill, (list = []));
      const cx = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
      const cy = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
      for (let i = 0; i < 4; i++) {
        const scale = 1 - joint - hash(a, b, i + 2) * 0.16;
        list.push(cx + (quad[i * 2] - cx) * scale, cy + (quad[i * 2 + 1] - cy) * scale);
      }
    };
    const setStones = () => {
      for (const [fill, list] of buckets) {
        ctx.beginPath();
        for (let i = 0; i < list.length; i += 8) {
          ctx.moveTo(list[i], list[i + 1]);
          ctx.lineTo(list[i + 2], list[i + 3]);
          ctx.lineTo(list[i + 4], list[i + 5]);
          ctx.lineTo(list[i + 6], list[i + 7]);
          ctx.closePath();
        }
        ctx.fillStyle = fill;
        ctx.fill();
      }
      buckets.clear();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.fillStyle = mortar;
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);

    // Ground: long, gently waving rows with dashes of blue for water
    const rowY = (row: number, x: number) => row * stone + Math.sin(x * 2.3 + bend * TAU) * 0.013 + Math.sin(x * 5.1 + bend * 9) * 0.006;
    const rows = Math.ceil((halfH + 0.03) / stone) + 1;
    const columns = Math.ceil(halfW / stone) + 1;
    const dashW = 26;
    for (let row = -rows; row <= rows; row++) {
      const offset = hash(row, 7) * stone;
      const edge = (i: number) => i * stone + offset + (hash(row, i, 11) - 0.5) * stone * 0.42;
      let x = edge(-columns - 1);
      for (let i = -columns - 1; i <= columns; i++) {
        const to = edge(i + 1);
        const [ya, yb] = [rowY(row, x), rowY(row, to)];
        const middle = (x + to) / 2;
        if (!lost(middle, ya, hash(row, i, 12), 0)) {
          const group = Math.floor(row / 7);
          const shift = Math.floor(hash(group, 3) * dashW);
          const dash = Math.floor((i + shift) / dashW);
          const line = wrapIndex(row, 7);
          const at = wrapIndex(i + shift, dashW) - hash(group, dash, 21) * 8 - (line >> 1) * 2;
          const isWater = line % 2 === 0 && line < 6 && hash(group, dash, 20) < 0.42 && at > 0 && at < 9 + hash(group, dash, 22 + line) * 6;
          lay(isWater ? sea : floor, [x, ya - stone / 2, to, yb - stone / 2, to, yb + stone / 2, x, ya + stone / 2], row * 2, i);
        }
        x = to;
      }
    }
    setStones();

    // Creatures lie in mortar beds that cut into the ground rows
    const eyeStones: { x: number; y: number }[] = [];
    ctx.beginPath();
    const visible = swimmers.filter((swimmer) => seen(swimmer.x, swimmer.y, swimmer.laid.radius));
    for (const swimmer of visible) {
      for (const loop of swimmer.laid.edge) {
        loop.forEach((p, i) => {
          if (i % 2) return;
          const [x, y] = toPlane(swimmer, p.x, p.y);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.closePath();
      }
    }
    ctx.fillStyle = mortar;
    ctx.fill('evenodd');
    for (const swimmer of visible) {
      const { laid, paints: outfit, id } = swimmer;
      const setQuad = (quad: readonly number[]) => {
        const out: number[] = [];
        for (let i = 0; i < 8; i += 2) out.push(...toPlane(swimmer, quad[i], quad[i + 1]));
        return out;
      };
      laid.halo.forEach((item, n) => {
        const quad = setQuad(item.quad);
        if (!lost(quad[0], quad[1], hash(id, n, 31), 0.03)) lay(floor, quad, id * 2 + 1, n);
      });
      laid.stones.forEach((item, n) => {
        const quad = setQuad(item.quad);
        if (lost(quad[0], quad[1], hash(id, n, 32) * 2.2, 0.085)) return;
        const part = laid.parts[item.part];
        let paint = part.rows[Math.min(2, item.row)];
        // Outlines are dark below and soften where the light falls
        if (item.row === 0 && paint === 'dark') {
          const light = -(item.nx * swimmer.flip * swimmer.cos - item.ny * swimmer.sin) * 0.4 - (item.nx * swimmer.flip * swimmer.sin + item.ny * swimmer.cos);
          if (light > 0.55) paint = 'main';
        }
        if (part.every && item.index % 2) paint = part.every;
        lay(outfit[paint], quad, id * 2 + 1, n + 5000);
      });
      for (const spot of laid.eyes) {
        const [x, y] = toPlane(swimmer, spot.x, spot.y);
        eyeStones.push({ x, y });
      }
    }
    setStones();
    const eyeRing = [night ? strong : lerpColor(bg, '#ffffff', 0.5), night ? bg : strong];
    [1.25, 0.62].forEach((r, ring) => {
      ctx.beginPath();
      for (const { x, y } of eyeStones) {
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * TAU + 0.3;
          const [px, py] = [x + Math.cos(a) * r * stone, y + Math.sin(a) * r * stone];
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
      if (ring === 0) {
        ctx.strokeStyle = mortar;
        ctx.lineWidth = stone * 0.35;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      ctx.fillStyle = eyeRing[ring];
      ctx.fill();
    });

    // ── Running wave border ──
    const inner = borderH - stone * 4;
    const period = Math.max(WAVE, inner * 1.35);
    const thin = stone * 0.56;
    const curl = (k: number): Part => ({
      points: limb(
        [[-0.56, 0.5, 0.2], [-0.3, 0.36, 0.19], [-0.1, 0.02, 0.15], [0.08, -0.26, 0.12], [0.27, -0.24, 0.1], [0.34, -0.04, 0.08], [0.23, 0.08, 0.06]].map(([x, y, half]) => [(x + k) * period, y * inner, half * inner]),
        thin,
      ),
      rows: ['main', 'main', 'main'],
    });
    const wall = (from: number, to: number): Part => ({ points: poly([[-period * 2.5, from], [period * 2.5, from], [period * 2.5, to], [-period * 2.5, to]]), rows: ['dark', 'dark', 'dark'] });
    const parts = [curl(-2), curl(-1), curl(0), curl(1), curl(2), wall(-inner / 2 - stone * 1.4, -inner / 2), wall(inner / 2, inner / 2 + stone * 1.4)];
    const tile = layStones(parts, stone, stone);
    const wave = [...tile.stones.filter((item) => item.part < 5).map((item) => ({ ...item, curl: true })), ...tile.halo.map((item) => ({ ...item, curl: false }))].filter(({ quad }) => {
      const [x, y] = [(quad[0] + quad[4]) / 2, (quad[1] + quad[5]) / 2];
      return x >= -period / 2 && x < period / 2 && Math.abs(y) < inner / 2;
    });
    const deepSea = night ? blue : lerpColor(strong, blue, 0.5);
    const foam = contrastingColor(deepSea, [cream, floor, bg], 1.7);
    const bands: number[] = [];
    for (let j = -strips - 1; j <= strips; j++) {
      const y = stripY(j) + STRIP / 2;
      if (Math.abs(y) < halfH + borderH) bands.push(j);
    }
    ctx.fillStyle = mortar;
    for (const j of bands) ctx.fillRect(-halfW, stripY(j) + (STRIP - borderH) / 2, halfW * 2, borderH);
    for (const j of bands) {
      const y = stripY(j) + STRIP / 2;
      [-1, 1].forEach((side) => {
        [deepSea, contrastingColor(deepSea, [gold, foam], 1.6)].forEach((color, k) => {
          const middle = y + side * (borderH / 2 - stone * (k + 0.5));
          for (let i = -columns - 1; i <= columns; i++) {
            const x = (i + hash(j * 4 + k, side) * 0.9) * stone;
            if (!lost(x, middle, hash(j * 8 + k * 2 + side, i, 41), 0.03)) lay(color, [x, middle - stone / 2, x + stone, middle - stone / 2, x + stone, middle + stone / 2, x, middle + stone / 2], j * 8 + k * 2 + side + 3000, i);
          }
        });
      });
      const count = Math.ceil(halfW / period) + 1;
      for (let i = -count; i <= count; i++) {
        const x = (i + waveShift) * period;
        wave.forEach((item, n) => {
          const quad = item.quad.map((value, at) => value + (at % 2 ? y : x));
          if (!lost(quad[0], quad[1], hash(j * 512 + i, n, 42), 0.03)) lay(item.curl ? deepSea : foam, quad, j * 512 + i, n + 9000);
        });
      }
    }
    setStones();
    ctx.restore();
  },
};
