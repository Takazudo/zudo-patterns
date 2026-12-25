import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stepHeight', label: 'Step Height', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tileMix', label: 'Tile Mix', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  { type: 'slider', key: 'extras', label: 'Extras', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];

/** One flight with its landing is one short side high; the next flight starts half a bay aside. */
const BAY = 1.72;
const TOP = -0.352;
const [LOW, HIGH] = [0.6, 0.515];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function trace(ctx: Ctx, points: readonly Pt[], x = 0, y = 0, s = 1, closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(x + points[0][0] * s, y + points[0][1] * s);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    if (a[2] && b[2]) ctx.lineTo(x + b[0] * s, y + b[1] * s);
    else ctx.bezierCurveTo(x + (a[0] + la[0]) * s, y + (a[1] + la[1]) * s, x + (b[0] - lb[0]) * s, y + (b[1] - lb[1]) * s, x + b[0] * s, y + b[1] * s);
  }
  if (closed) ctx.closePath();
}

function fill(ctx: Ctx, points: readonly Pt[], color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.fill();
}

function line(ctx: Ctx, points: readonly Pt[], color: string, wide: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = wide;
  ctx.beginPath();
  trace(ctx, points, 0, 0, 1, false);
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, r: number, color: string, flat = 1) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, r, r * flat, 0, 0, TAU);
  ctx.fill();
}

const petal = (x: number, y: number, angle: number, long: number, wide: number): Pt[] => {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const at = (u: number, v: number, corner?: 1): Pt => [x + c * u * long - s * v * wide, y + s * u * long + c * v * wide, corner];
  return [at(0, 0, 1), at(0.4, 0.5), at(0.75, 0.36), at(1, 0, 1), at(0.75, -0.36), at(0.4, -0.5)];
};

// ── Tiles ──

/** Colours of a tile: 0 its ground, 1 and 2 the painted colours, 3 the light glaze, 4 the dark line. */
type Layer = readonly [color: 0 | 1 | 2 | 3 | 4, shapes: readonly (readonly Pt[])[], fine?: boolean];

const four = (draw: (turn: number) => Pt[]): Pt[][] => [0, 1, 2, 3].map((i) => draw((i * Math.PI) / 2));
const spun = (points: readonly Pt[], turn: number): Pt[] => points.map(([x, y, corner]) => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn), corner]);
const ringOf = (r: number, x = 0, y = 0): Pt[] => Array.from({ length: 8 }, (_, i): Pt => [x + Math.cos((i / 8) * TAU) * r, y + Math.sin((i / 8) * TAU) * r]);
const starOf = (n: number, outer: number, inner: number, turn = 0): Pt[] => Array.from({ length: n * 2 }, (_, i): Pt => [Math.cos(turn + (i / (n * 2)) * TAU) * (i % 2 ? inner : outer), Math.sin(turn + (i / (n * 2)) * TAU) * (i % 2 ? inner : outer), 1]);
/** A quarter of a disc in the corner of a tile, so four tiles make a full one. */
const corner = (r: number): Pt[][] => four((turn) => spun([[-0.5, -0.5, 1], [-0.5 + r, -0.5, 1], [-0.5 + r * 0.924, -0.5 + r * 0.383], [-0.5 + r * 0.707, -0.5 + r * 0.707], [-0.5 + r * 0.383, -0.5 + r * 0.924], [-0.5, -0.5 + r, 1]], turn));
const box = (x: number, y: number, w: number, h: number): Pt[] => [[x, y, 1], [x + w, y, 1], [x + w, y + h, 1], [x, y + h, 1]];

const TILES: readonly (readonly Layer[])[] = [
  // Four-petal flower with quarter discs
  [[1, corner(0.3)], [3, corner(0.17), true], [2, four((t) => petal(0, 0, t + Math.PI / 4, 0.44, 0.34))], [3, [ringOf(0.1)]]],
  // Eight-point star
  [[1, four((t) => spun([[-0.5, -0.5, 1], [-0.12, -0.5, 1], [-0.5, -0.12, 1]], t))], [2, [starOf(8, 0.43, 0.3)]], [3, [starOf(8, 0.25, 0.17)]], [1, [ringOf(0.08)], true]],
  // Nested diamonds
  [[1, [[[0, -0.5, 1], [0.5, 0, 1], [0, 0.5, 1], [-0.5, 0, 1]]]], [3, [[[0, -0.36, 1], [0.36, 0, 1], [0, 0.36, 1], [-0.36, 0, 1]]]], [2, [[[0, -0.24, 1], [0.24, 0, 1], [0, 0.24, 1], [-0.24, 0, 1]]]], [2, corner(0.17), true]],
  // Rings that run on from tile to tile
  [[1, corner(0.5)], [3, corner(0.38)], [2, corner(0.26)], [3, corner(0.12), true], [2, [starOf(4, 0.24, 0.08, Math.PI / 4)]]],
  // Pinwheel
  [[1, four((t) => spun([[0, 0, 1], [0, -0.5, 1], [0.5, -0.5, 1]], t))], [2, four((t) => spun([[0, 0, 1], [0.5, -0.5, 1], [0.5, 0, 1]], t)).filter((_, i) => i % 2 === 0)], [3, [ringOf(0.11)]]],
  // Tulip
  [
    [1, [[[-0.03, 0.46, 1], [-0.03, 0.05, 1], [0.03, 0.05, 1], [0.03, 0.46, 1]], petal(0, 0.42, -0.55, 0.42, 0.2), petal(0, 0.42, Math.PI + 0.55, 0.42, 0.2)]],
    [2, [[[0, 0.14], [-0.2, 0.02], [-0.22, -0.34, 1], [-0.1, -0.2], [0, -0.42, 1], [0.1, -0.2], [0.22, -0.34, 1], [0.2, 0.02]]]],
    [3, [petal(0, 0.06, -Math.PI / 2, 0.3, 0.13)], true],
    [1, corner(0.12), true],
  ],
  // Rolling wave
  [[1, [[[-0.5, 0.5, 1], [-0.5, 0.12], [-0.3, -0.18], [0.02, -0.34], [0.32, -0.2], [0.34, 0.04], [0.14, 0.12], [0.06, 0, 1], [0.16, -0.06], [0.08, -0.16], [-0.08, -0.08], [-0.06, 0.16], [0.18, 0.28], [0.5, 0.12, 1], [0.5, 0.5, 1]]]], [2, [box(-0.5, 0.36, 1, 0.14)]], [3, [box(-0.5, 0.31, 1, 0.05)], true]],
  // Small bird on a twig
  [
    [1, [[[-0.42, 0.34], [0, 0.27], [0.42, 0.36], [0, 0.33]], petal(0.2, 0.3, -0.9, 0.2, 0.12), petal(-0.25, 0.32, -2.3, 0.18, 0.11)]],
    [2, [[[0.4, -0.16, 1], [0.27, -0.27], [0.14, -0.24], [0.05, -0.1], [-0.16, 0], [-0.44, 0.02, 1], [-0.24, 0.15], [0, 0.26], [0.18, 0.14], [0.27, -0.08]]]],
    [1, [[[0.04, -0.04], [-0.1, 0.02], [-0.3, 0.03, 1], [-0.08, 0.17], [0.08, 0.1]]]],
    [3, [ringOf(0.035, 0.21, -0.15)], true],
  ],
  // Lemon with leaves
  [[1, [petal(0, -0.2, -0.35, 0.44, 0.26), petal(0, -0.2, Math.PI + 0.35, 0.44, 0.26)]], [2, [[[0, -0.24], [0.2, -0.14], [0.24, 0.1], [0.08, 0.3], [0, 0.4, 1], [-0.08, 0.3], [-0.24, 0.1], [-0.2, -0.14]]]], [3, [petal(-0.1, 0.12, -1.35, 0.24, 0.1)], true], [1, corner(0.12), true]],
  // Chevrons
  [[1, [[[-0.5, 0.1, 1], [0, -0.4, 1], [0.5, 0.1, 1], [0.5, 0.32, 1], [0, -0.18, 1], [-0.5, 0.32, 1]]]], [2, [[[-0.5, 0.5, 1], [0, 0, 1], [0.5, 0.5, 1]]]], [2, [[[-0.5, -0.5, 1], [-0.16, -0.5, 1], [-0.5, -0.16, 1]], [[0.5, -0.5, 1], [0.16, -0.5, 1], [0.5, -0.16, 1]]]], [3, [[[-0.2, 0.5, 1], [0, 0.28, 1], [0.2, 0.5, 1]]], true]],
  // Interlaced circles
  [[1, four((t) => spun([[-0.5, -0.5, 1], [-0.15, -0.42], [0.15, -0.42], [0.5, -0.5, 1], [0.15, -0.58], [-0.15, -0.58]], t).map(([x, y, c]): Pt => [x * 0.98, y * 0.98, c]))], [1, [petal(-0.48, 0.48, -Math.PI / 4, 1.36, 0.3), petal(-0.48, -0.48, Math.PI / 4, 1.36, 0.3)]], [2, [ringOf(0.17)]], [3, [starOf(4, 0.13, 0.05)], true]],
  // Lobed cross
  [[1, [box(-0.5, -0.5, 1, 1)]], [3, [Array.from({ length: 16 }, (_, i): Pt => [Math.cos((i / 16) * TAU) * [0.47, 0.42, 0.24, 0.42][i % 4], Math.sin((i / 16) * TAU) * [0.47, 0.42, 0.24, 0.42][i % 4], i % 4 === 2 ? 1 : undefined])]], [2, four((t) => petal(0, 0, t, 0.37, 0.2))], [1, [ringOf(0.07)], true]],
  // Half sun
  [[1, [0, 1, 2, 3, 4, 5, 6].map((i) => petal(0, 0.5, -Math.PI + (i / 6) * Math.PI, 0.94, 0.22))], [2, [[[-0.32, 0.5, 1], [-0.296, 0.378], [-0.226, 0.274], [0, 0.18], [0.226, 0.274], [0.296, 0.378], [0.32, 0.5, 1]]]], [3, [[[-0.17, 0.5, 1], [-0.12, 0.38], [0, 0.33], [0.12, 0.38], [0.17, 0.5, 1]]], true]],
  // Dotted lattice
  [[1, [[[-0.5, -0.38, 1], [-0.38, -0.5, 1], [0.5, 0.38, 1], [0.38, 0.5, 1]], [[0.5, -0.38, 1], [0.38, -0.5, 1], [-0.5, 0.38, 1], [-0.38, 0.5, 1]]]], [2, [starOf(4, 0.26, 0.17)]], [3, [ringOf(0.09)]], [2, [ringOf(0.075, 0, -0.37), ringOf(0.075, 0, 0.37), ringOf(0.075, -0.37, 0), ringOf(0.075, 0.37, 0)], true]],
];

interface Glaze {
  strong: string[];
  pale: string;
  ink: string;
  thin: number;
}

/** Colours for one front: every third ground is the light glaze, the others are full colours. */
function glazeFor(index: number, { strong, pale, ink }: Glaze): string[] {
  const n = strong.length;
  const own = strong[wrapIndex(index * 2, n)];
  const next = strong[wrapIndex(index * 2 + 1, n)];
  const third = strong[wrapIndex(index * 2 + 3, n)];
  const light = wrapIndex(index, 5) % 2 === 0;
  const ground = light ? pale : own;
  const first = contrastingColor(ground, light ? [own, next, ink] : [pale, next, ink], 1.45);
  const others = [next, third, ink, light ? own : pale].filter((color) => color !== first);
  const second = contrastingColor(ground, others.length > 0 ? others : [first], 1.5);
  return [ground, first, second, light ? contrastingColor(second, [pale, ink], 1.3) : contrastingColor(second, [pale, ground, ink], 1.3), ink];
}

function layTiles(ctx: Ctx, design: number, places: readonly (readonly [number, number])[], size: number, colors: string[], thin: number) {
  ctx.fillStyle = colors[0];
  ctx.beginPath();
  for (const [x, y] of places) ctx.rect(x - size / 2, y - size / 2, size, size);
  ctx.fill();
  const small = size < thin * 17;
  for (const [color, shapes, fine] of TILES[design]) {
    if (fine && small) continue;
    ctx.fillStyle = colors[color];
    ctx.beginPath();
    for (const [x, y] of places) for (const shape of shapes) trace(ctx, shape, x, y, size);
    ctx.fill();
  }
}

/** One stair front: a row of tiles from edge to edge, sometimes two designs or a patchwork. */
function drawFront(ctx: Ctx, half: number, y0: number, y1: number, index: number, tileMix: number, own: number[], glaze: Glaze, orderOf: (i: number) => number) {
  const { ink, pale, thin } = glaze;
  const tall = y1 - y0;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-half, y0, half * 2, tall);
  ctx.clip();
  const colors = glazeFor(index, glaze);
  const rim = tall * 0.075;
  const size = tall - rim * 2;
  const count = Math.ceil(half / size) + 1;
  const [a, b] = [orderOf(index), orderOf(index + 5)];
  const mixed = own[0] < tileMix;
  const patchwork = mixed && own[1] < 0.45;
  const lots = new Map<string, { design: number; colors: string[]; places: [number, number][] }>();
  for (let i = -count; i <= count; i++) {
    const odd = wrapIndex(i, 2) === 1;
    const jump = patchwork ? Math.floor(own[2] * 40) + i * 3 + (i % 3) : 0;
    const design = patchwork ? orderOf(jump) : mixed && odd ? b : a;
    const paint = patchwork ? glazeFor(jump, glaze) : mixed && odd ? glazeFor(index + 3, glaze) : colors;
    const key = `${design}:${paint.join()}`;
    const lot = lots.get(key) ?? { design, colors: paint, places: [] };
    lot.places.push([i * size, (y0 + y1) / 2]);
    lots.set(key, lot);
  }
  for (const lot of lots.values()) layTiles(ctx, lot.design, lot.places, size, lot.colors, thin);
  // Glazed borders and joints
  ctx.fillStyle = contrastingColor(colors[0], [colors[1], ink], 1.4);
  ctx.fillRect(-half, y0, half * 2, rim);
  ctx.fillRect(-half, y1 - rim, half * 2, rim);
  ctx.strokeStyle = withAlpha(ink, 0.32);
  ctx.lineWidth = Math.max(size * 0.022, thin * 0.8);
  ctx.beginPath();
  for (let i = -count; i <= count; i++) {
    ctx.moveTo((i + 0.5) * size, y0 + rim);
    ctx.lineTo((i + 0.5) * size, y1 - rim);
  }
  ctx.stroke();
  if (size > thin * 26) {
    ctx.strokeStyle = withAlpha(pale, 0.55);
    ctx.lineWidth = size * 0.03;
    ctx.beginPath();
    for (let i = -count; i <= count; i++) {
      ctx.moveTo((i - 0.44) * size, y0 + rim + size * 0.24);
      ctx.lineTo((i - 0.44) * size, y0 + rim + size * 0.06);
      ctx.lineTo((i - 0.26) * size, y0 + rim + size * 0.06);
    }
    ctx.stroke();
  }
  ctx.restore();
}

// ── Pots, cats and lamps ──

interface Greens {
  leaf: string;
  deep: string;
  clay: string[];
  blooms: string[];
  fruit: string;
  ink: string;
  pale: string;
}

/** A flower pot that stands at the given place; `s` is its height with the plant. */
function drawPot(ctx: Ctx, x: number, y: number, s: number, kind: number, g: Greens, own: number[], thin: number) {
  const clay = pick(g.clay, own[0]);
  const bloom = pick(g.blooms, own[1]);
  const p = (px: number, py: number, c?: 1): Pt => [x + px * s, y + py * s, c];
  disc(ctx, x + s * 0.05, y, s * 0.24, withAlpha(g.ink, 0.25), 0.22);
  const rim = -0.36;
  if (kind === 0) {
    // Geranium: round leaves and heads of flowers
    for (const [dx, dy, r] of [[-0.2, -0.5, 0.13], [0.2, -0.5, 0.13], [0, -0.58, 0.16], [-0.1, -0.42, 0.12], [0.12, -0.42, 0.12]]) disc(ctx, x + dx * s, y + dy * s, r * s, dx < 0 ? g.deep : g.leaf);
    for (const [dx, dy, r] of [[-0.22, -0.7, 0.1], [0.04, -0.84, 0.12], [0.25, -0.68, 0.1]]) {
      line(ctx, [p(dx * 0.5, -0.45), p(dx, dy)], g.deep, Math.max(s * 0.02, thin));
      for (let i = 0; i < 5; i++) disc(ctx, x + (dx + Math.cos(i * 1.257) * r * 0.55) * s, y + (dy + Math.sin(i * 1.257) * r * 0.55) * s, r * 0.55 * s, bloom);
      disc(ctx, x + dx * s, y + dy * s, r * 0.36 * s, g.pale);
    }
  } else if (kind === 1) {
    // Agave
    for (let i = 0; i < 9; i++) {
      const angle = -Math.PI / 2 + (i - 4) * 0.36;
      fill(ctx, petal(x, y - 0.32 * s, angle, s * (0.62 - Math.abs(i - 4) * 0.035), s * 0.13), i % 2 ? g.leaf : g.deep);
    }
  } else if (kind === 2) {
    // Lemon tree
    line(ctx, [p(0, -0.34), p(0.015, -0.7)], lerpColor(clay, g.ink, 0.45), Math.max(s * 0.045, thin));
    for (const [dx, dy, r] of [[-0.15, -0.76, 0.15], [0.16, -0.76, 0.15], [0, -0.92, 0.17]]) disc(ctx, x + dx * s, y + dy * s, r * s, g.deep);
    for (const [dx, dy, r] of [[-0.1, -0.82, 0.1], [0.14, -0.84, 0.1], [0.02, -0.98, 0.1]]) disc(ctx, x + dx * s, y + dy * s, r * s, g.leaf);
    for (const [dx, dy] of [[-0.2, -0.7], [0, -0.74], [0.2, -0.72], [-0.08, -0.93], [0.12, -0.95]]) disc(ctx, x + dx * s, y + dy * s, 0.042 * s, g.fruit, 1.2);
  } else if (kind === 3) {
    // Lavender
    for (let i = 0; i < 7; i++) {
      const lean = (i - 3) * 0.1;
      const top = -0.82 + Math.abs(i - 3) * 0.05;
      line(ctx, [p(lean * 0.35, -0.34), p(lean, top)], g.leaf, Math.max(s * 0.022, thin));
      fill(ctx, petal(x + lean * 0.8 * s, y + (top + 0.2) * s, -Math.PI / 2 + lean * 0.7, s * 0.3, s * 0.1), bloom);
    }
  } else {
    // Trailing ivy with small flowers
    for (const [dx, dy, r] of [[-0.14, -0.44, 0.13], [0.14, -0.44, 0.13], [0, -0.5, 0.15]]) disc(ctx, x + dx * s, y + dy * s, r * s, g.leaf);
    for (let i = 0; i < 5; i++) disc(ctx, x + (i - 2) * 0.105 * s, y + (-0.5 - (i % 2) * 0.07) * s, s * 0.05, bloom);
  }
  if (kind === 2) fill(ctx, [p(-0.19, rim, 1), p(0.19, rim, 1), p(0.19, 0, 1), p(-0.19, 0, 1)], clay);
  else if (own[2] < 0.5) fill(ctx, [p(-0.19, rim, 1), p(0.19, rim, 1), p(0.13, 0, 1), p(-0.13, 0, 1)], clay);
  else fill(ctx, [p(-0.13, rim, 1), p(0.13, rim, 1), p(0.21, -0.2), p(0.11, 0, 1), p(-0.11, 0, 1), p(-0.21, -0.2)], clay);
  fill(ctx, [p(-0.21, rim - 0.03, 1), p(0.21, rim - 0.03, 1), p(0.2, rim + 0.05, 1), p(-0.2, rim + 0.05, 1)], lerpColor(clay, g.ink, 0.22));
  if (s > thin * 40) {
    line(ctx, [p(-0.15, -0.17), p(-0.05, -0.13), p(0.05, -0.17), p(0.15, -0.13)], contrastingColor(clay, [g.pale, g.ink], 1.4), s * 0.028);
  }
  if (kind === 4) for (const [dx, long] of [[-0.17, 0.26], [0.05, 0.16], [0.18, 0.3]]) for (let j = 0; j < 4; j++) fill(ctx, petal(x + dx * s, y + (-0.36 + (j / 4) * long) * s, j % 2 ? 0.7 : 2.4, s * 0.1, s * 0.075), j % 2 ? g.deep : g.leaf);
}

function drawCat(ctx: Ctx, x: number, y: number, s: number, way: number, asleep: boolean, coat: string, mark: string, g: Greens, thin: number) {
  const p = (px: number, py: number, c?: 1): Pt => [x + way * px * s, y + py * s, c];
  disc(ctx, x, y, s * 0.42, withAlpha(g.ink, 0.25), 0.16);
  if (asleep) {
    fill(ctx, [p(-0.52, -0.06), p(-0.5, -0.26), p(-0.2, -0.38), p(0.12, -0.34), p(0.34, -0.14), p(0.36, 0, 1), p(-0.4, 0, 1)], coat);
    line(ctx, [p(-0.46, -0.05), p(-0.2, -0.035), p(0.08, -0.06)], mark, s * 0.09);
    for (const px of [-0.3, -0.14, 0.02]) line(ctx, [p(px, -0.35), p(px + 0.03, -0.2)], mark, s * 0.045);
    fill(ctx, [p(0.12, -0.12), p(0.14, -0.3), p(0.16, -0.43, 1), p(0.26, -0.34, 1), p(0.38, -0.34, 1), p(0.48, -0.42, 1), p(0.5, -0.26), p(0.48, -0.08), p(0.3, -0.01)], coat);
    line(ctx, [p(0.22, -0.18), p(0.265, -0.155), p(0.31, -0.18)], g.ink, Math.max(s * 0.022, thin * 0.7));
    line(ctx, [p(0.36, -0.18), p(0.405, -0.155), p(0.45, -0.18)], g.ink, Math.max(s * 0.022, thin * 0.7));
    return;
  }
  line(ctx, [p(-0.2, -0.05), p(-0.45, -0.03), p(-0.56, -0.2), p(-0.46, -0.32)], coat, s * 0.085);
  fill(ctx, [p(-0.26, 0, 1), p(-0.3, -0.24), p(-0.16, -0.5), p(0.04, -0.66), p(0.2, -0.6), p(0.22, -0.3), p(0.24, 0, 1)], coat);
  for (const [py, w] of [[-0.42, 0.1], [-0.3, 0.12], [-0.18, 0.12]]) line(ctx, [p(-0.21 + (py + 0.42) * -0.2, py), p(-0.21 + w, py + 0.03)], mark, s * 0.045);
  fill(ctx, [p(0.08, -0.56), p(0.2, -0.52), p(0.18, -0.3), p(0.08, -0.34)], g.pale);
  fill(ctx, [p(-0.08, -0.68), p(-0.07, -0.84), p(-0.06, -1.0, 1), p(0.06, -0.92, 1), p(0.18, -0.92, 1), p(0.3, -1.0, 1), p(0.32, -0.82), p(0.3, -0.66), p(0.12, -0.57)], coat);
  for (const px of [0.05, 0.2]) disc(ctx, x + way * px * s, y - 0.78 * s, s * 0.034, contrastingColor(coat, [g.fruit, g.pale, g.ink], 2), 1.3);
  fill(ctx, [p(0.095, -0.715, 1), p(0.155, -0.715, 1), p(0.125, -0.68, 1)], g.blooms[0]);
}

function drawLamp(ctx: Ctx, x: number, y: number, s: number, way: number, metal: string, light: string, lit: boolean, thin: number) {
  if (lit) {
    const halo = ctx.createRadialGradient(x, y, 0, x, y, s * 2.4);
    halo.addColorStop(0, withAlpha(light, 0.5));
    halo.addColorStop(1, withAlpha(light, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(x - s * 2.4, y - s * 2.4, s * 4.8, s * 4.8);
  }
  const p = (px: number, py: number, c?: 1): Pt => [x + way * px * s, y + py * s, c];
  line(ctx, [p(-0.62, -0.3), p(-0.62, -0.95)], metal, Math.max(s * 0.07, thin));
  line(ctx, [p(-0.62, -0.85), p(-0.3, -0.98), p(0, -0.85), p(0, -0.62)], metal, Math.max(s * 0.06, thin));
  fill(ctx, [p(-0.26, -0.44, 1), p(0.26, -0.44, 1), p(0.17, 0.34, 1), p(-0.17, 0.34, 1)], metal);
  fill(ctx, [p(-0.19, -0.38, 1), p(-0.03, -0.38, 1), p(-0.03, 0.28, 1), p(-0.13, 0.28, 1)], light);
  fill(ctx, [p(0.03, -0.38, 1), p(0.19, -0.38, 1), p(0.13, 0.28, 1), p(0.03, 0.28, 1)], light);
  fill(ctx, [p(-0.32, -0.42, 1), p(0, -0.68, 1), p(0.32, -0.42, 1)], metal);
  fill(ctx, [p(-0.2, 0.32, 1), p(0.2, 0.32, 1), p(0.06, 0.45, 1), p(-0.06, 0.45, 1)], metal);
}

function drawThing(ctx: Ctx, kind: number, x: number, y: number, s: number, way: number, g: Greens, thin: number) {
  const p = (px: number, py: number, c?: 1): Pt => [x + way * px * s, y + py * s, c];
  disc(ctx, x, y, s * 0.42, withAlpha(g.ink, 0.22), 0.18);
  if (kind === 0) {
    // Watering can
    const tin = g.blooms[1 % g.blooms.length];
    line(ctx, [p(0.24, -0.12), p(0.42, -0.36), p(0.58, -0.56)], tin, s * 0.09);
    line(ctx, [p(-0.24, -0.46), p(-0.48, -0.38), p(-0.44, -0.14), p(-0.24, -0.08)], lerpColor(tin, g.ink, 0.3), s * 0.06);
    fill(ctx, [p(-0.25, -0.52, 1), p(0.22, -0.52, 1), p(0.28, 0, 1), p(-0.29, 0, 1)], tin);
    fill(ctx, [p(0.47, -0.55, 1), p(0.62, -0.68, 1), p(0.69, -0.52, 1), p(0.6, -0.48, 1)], tin);
    line(ctx, [p(-0.27, -0.16), p(0.27, -0.16)], g.pale, s * 0.045);
  } else if (kind === 1) {
    // Basket of lemons
    for (const [px, py] of [[-0.24, -0.34], [-0.02, -0.4], [0.2, -0.34], [-0.12, -0.48], [0.1, -0.5]]) disc(ctx, x + px * s, y + py * s, s * 0.13, g.fruit, 0.85);
    fill(ctx, petal(x + 0.05 * s, y - 0.55 * s, -0.7, s * 0.28, s * 0.14), g.leaf);
    const weave = g.clay[0];
    fill(ctx, [p(-0.42, -0.34, 1), p(0.42, -0.34, 1), p(0.3, 0, 1), p(-0.3, 0, 1)], weave);
    for (const py of [-0.26, -0.15, -0.05]) line(ctx, [p(-0.37 - py * 0.1, py), p(0.37 + py * 0.1, py)], lerpColor(weave, g.ink, 0.35), Math.max(s * 0.03, thin * 0.7));
  } else {
    // Two sparrows
    for (const [dx, turn] of [[-0.22, 1], [0.24, -1]]) {
      const q = (px: number, py: number, c?: 1): Pt => [x + (dx + turn * px) * s, y + py * s, c];
      line(ctx, [q(0, -0.1), q(0.02, 0)], g.ink, Math.max(s * 0.025, thin * 0.7));
      fill(ctx, [q(0.24, -0.27, 1), q(0.15, -0.33), q(0.04, -0.3), q(-0.08, -0.19), q(-0.3, -0.14, 1), q(-0.08, -0.06), q(0.08, -0.08), q(0.15, -0.2)], lerpColor(g.clay[0], g.ink, 0.35));
      fill(ctx, [q(0.02, -0.21), q(-0.16, -0.13, 1), q(0, -0.1)], g.pale);
    }
  }
}

// scheme-mode: semantic — every foreground is a tile glaze, walls are tints of bg with a colour, plants from greens
export const tiledStairRisers: PatternGenerator = {
  name: 'tiled-stair-risers',
  displayName: 'Tiled Stair Risers',
  description:
    'Outdoor stairs whose fronts are covered with painted tiles, every step in another pattern, between worn stone treads, flower pots, cats, lamps and house walls. Azulejo, majolica, Mediterranean mosaic steps, Caltagirone, Lisbon.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stepHeight = getParam(options, paramDefs, 'stepHeight');
    const tileMix = getParam(options, paramDefs, 'tileMix');
    const extras = getParam(options, paramDefs, 'extras');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const strong = single ? [tint(0.06), tint(0.58), tint(0.32)] : withoutColor(withoutColor(pool, ink), pale);
    const [warm, green, gold] = [18, 135, 44].map((hue) => (single ? tint(0.45) : nearestHue(strong, hue)));
    const glaze: Glaze = { strong, pale, ink, thin };
    const greens: Greens = {
      leaf: single ? tint(0.5) : lerpColor(green, pale, 0.1),
      deep: single ? tint(0.3) : lerpColor(green, ink, 0.3),
      clay: single ? [tint(0.4), tint(0.64)] : [lerpColor(warm, ink, 0.12), lerpColor(warm, gold, 0.4), strong[Math.floor(strong.length / 2)]],
      blooms: single ? [tint(0.84), tint(0.12)] : withoutColor(strong, green),
      fruit: single ? tint(0.86) : gold,
      ink,
      pale,
    };
    const stone = single ? tint(night ? 0.44 : 0.8) : night ? lerpColor(lerpColor(bg, pale, 0.42), warm, 0.12) : lerpColor(lerpColor(pale, ink, 0.16), warm, 0.08);
    const worn = lerpColor(stone, pale, 0.4);
    const plaster = (index: number) => {
      const color = strong[wrapIndex(index, strong.length)];
      return single ? tint((night ? [0.2, 0.26, 0.15] : [0.93, 0.86, 0.97])[wrapIndex(index, 3)]) : lerpColor(night ? bg : pale, color, night ? 0.34 : 0.4);
    };
    const glow = lerpColor(gold, pale, 0.45);

    ctx.fillStyle = stone;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftRoll, orderRoll, colorRoll, sunRoll] = rolls(place(0), 4);
    const shift = (shiftRoll - 0.5) * 0.62;
    // A walk through all designs that never repeats two steps in a row
    const start = Math.floor(orderRoll * TILES.length);
    const orderOf = (i: number) => wrapIndex(start + i * 5, TILES.length);
    const sunny = sunRoll < 0.5 ? 1 : -1;

    const steps = Math.max(4, Math.round(6.9 / stepHeight));
    const front = mix(0.7, 0.79, (stepHeight - 0.75) / 0.65);
    // Every step a little lower than the one before, as in a view from below
    const shares = Array.from({ length: steps }, (_, i) => 0.945 ** (i * (7 / steps)));
    const whole = shares.reduce((sum, share) => sum + share, 0);

    const rows = Math.ceil(halfY - 0.3);
    const cols = Math.ceil(halfX / BAY) + 1;
    for (let row = -rows; row <= rows; row++) {
      const bays = Array.from({ length: cols * 2 + 1 }, (_, i) => i - cols).map((col) => ({ col, x: (col + wrapIndex(row, 2) * 0.5) * BAY + shift }));
      ctx.save();
      ctx.translate(0, row);

      // ── Landing: paving seen at a low angle ──
      ctx.fillStyle = worn;
      ctx.fillRect(-halfX, -0.5 - thin, halfX * 2, 0.5 + TOP + thin * 2);
      const joint = lerpColor(stone, ink, 0.24);
      for (const y of [-0.462, -0.415]) line(ctx, [[-halfX, y, 1], [halfX, y, 1]], joint, Math.max(0.0028, thin));
      for (let k = 0; k < 3; k++) {
        const [y0, y1] = [[-0.5, -0.462], [-0.462, -0.415], [-0.415, TOP]][k];
        const wide = 0.16 + k * 0.03;
        for (let i = Math.floor((-halfX - shift) / wide) - 1; i * wide + shift < halfX + wide; i++) line(ctx, [[(i + (k % 2) * 0.5) * wide + shift, y0, 1], [(i + (k % 2) * 0.5) * wide + shift, y1, 1]], joint, Math.max(0.0028, thin));
      }

      // ── House walls between the flights ──
      for (const { col, x } of bays) {
        const wx = x + BAY / 2;
        if (!seen(wx, row, 0.75)) continue;
        const own = rolls(place(2, col, row), 12);
        const index = col * 2 + row * 3 + Math.floor(colorRoll * 9);
        const wall = plaster(index);
        const shade = lerpColor(wall, ink, 0.16);
        const half = BAY / 2 - HIGH + 0.02;
        ctx.save();
        ctx.translate(wx, 0);
        ctx.fillStyle = wall;
        ctx.fillRect(-half, TOP, half * 2, 0.5 - TOP + thin);
        // Coping with tiles, and a coloured foot
        ctx.fillStyle = lerpColor(wall, ink, 0.3);
        ctx.fillRect(-half, 0.36, half * 2, 0.14 + thin);
        const band = 0.052;
        const places = Array.from({ length: Math.ceil((half * 2) / band) + 1 }, (_, i): [number, number] => [-half + (i + 0.5) * band, TOP + band / 2 + 0.012]);
        layTiles(ctx, orderOf(index + 2), places, band, glazeFor(index + 4, glaze), thin);
        ctx.fillStyle = worn;
        ctx.fillRect(-half, TOP - 0.004, half * 2, 0.018);
        ctx.fillStyle = shade;
        ctx.fillRect(-half, TOP + band + 0.012, half * 2, 0.01);
        const trim = night ? lerpColor(wall, pale, 0.5) : pale;
        const wood = contrastingColor(wall, [strong[wrapIndex(index + 2, strong.length)], strong[wrapIndex(index + 1, strong.length)], ink], 1.6);
        const lit = night ? glow : lerpColor(ink, strong[0], 0.2);
        if (own[0] < 0.5) {
          // Door with an arched light above and one step
          const arch: Pt[] = [[-0.115, 0.5, 1], [-0.115, 0.02, 1], [-0.1, -0.05], [0, -0.115], [0.1, -0.05], [0.115, 0.02, 1], [0.115, 0.5, 1]];
          fill(ctx, arch.map(([px, py, c]): Pt => [px * 1.24, py < 0.5 ? py - 0.026 : py, c]), trim);
          fill(ctx, arch, wood);
          fill(ctx, [[-0.092, 0.005, 1], [-0.08, -0.045], [0, -0.092], [0.08, -0.045], [0.092, 0.005, 1]], lit);
          for (const dx of [-0.045, 0, 0.045]) line(ctx, [[0, 0.005], [dx * 1.4, -0.075 + Math.abs(dx) * 0.6]], wood, 0.008);
          const board = lerpColor(wood, ink, 0.28);
          for (const [dx, dy] of [[-0.052, 0.12], [0.052, 0.12], [-0.052, 0.31], [0.052, 0.31]]) fill(ctx, box(dx - 0.036, dy - 0.07, 0.072, 0.14), board);
          disc(ctx, 0.012, 0.225, 0.011, glow);
          line(ctx, [[0, 0.02, 1], [0, 0.5, 1]], board, 0.007);
          drawLamp(ctx, sunny * -0.215, -0.02, 0.075, sunny > 0 ? 1 : -1, ink, night ? glow : lerpColor(gold, pale, 0.6), night, thin);
        } else {
          // Window with shutters and a flower box, a tile picture below
          fill(ctx, box(-0.1, -0.215, 0.2, 0.26), trim);
          fill(ctx, box(-0.08, -0.195, 0.16, 0.22), lit);
          line(ctx, [[0, -0.195, 1], [0, 0.025, 1]], trim, 0.011);
          line(ctx, [[-0.08, -0.1, 1], [0.08, -0.1, 1]], trim, 0.011);
          for (const side of [-1, 1]) {
            fill(ctx, box(side > 0 ? 0.104 : -0.184, -0.215, 0.08, 0.26), wood);
            for (let i = 0; i < 6; i++) line(ctx, [[side * 0.116, -0.187 + i * 0.041, 1], [side * 0.172, -0.187 + i * 0.041, 1]], lerpColor(wood, ink, 0.3), 0.008);
          }
          for (let i = 0; i < 9; i++) {
            const bx = -0.112 + i * 0.028;
            disc(ctx, bx, 0.032 - (i % 2) * 0.012, 0.023, i % 2 ? greens.leaf : greens.deep);
            disc(ctx, bx, 0.014 - (i % 3) * 0.012, 0.014, greens.blooms[wrapIndex(i + index, greens.blooms.length)]);
          }
          fill(ctx, [[-0.128, 0.042, 1], [0.128, 0.042, 1], [0.114, 0.09, 1], [-0.114, 0.09, 1]], greens.clay[0]);
          const picture = 0.078;
          const grid = [-1, 0, 1].flatMap((i) => [0, 1].map((j): [number, number] => [i * picture, 0.205 + j * picture]));
          ctx.fillStyle = trim;
          ctx.fillRect(-picture * 1.5 - 0.013, 0.205 - picture / 2 - 0.013, picture * 3 + 0.026, picture * 2 + 0.026);
          layTiles(ctx, [3, 10, 0, 11][Math.floor(own[1] * 4)], grid, picture, glazeFor(index + 1, glaze), thin);
          drawLamp(ctx, sunny * -0.255, -0.06, 0.068, sunny > 0 ? 1 : -1, ink, night ? glow : lerpColor(gold, pale, 0.6), night, thin);
        }
        // Climbing plant along one edge
        if (own[2] < mix(0.35, 0.95, extras)) {
          const side = own[3] < 0.5 ? -1 : 1;
          const n = 15;
          line(ctx, [[side * 0.29, 0.44], [side * 0.27, 0.2], [side * 0.3, -0.05], [side * 0.2, -0.24]], greens.deep, 0.01);
          for (let i = 0; i < n; i++) {
            const t = i / (n - 1);
            const bx = side * (0.285 + Math.sin(t * 7) * 0.022 - Math.max(0, t - 0.6) * 0.3);
            const by = mix(0.4, -0.262, t);
            const r = 0.03 + 0.012 * Math.sin(i * 2.1) + t * 0.01;
            disc(ctx, bx, by, r, i % 2 ? greens.leaf : greens.deep, 0.85);
            for (const [dx, dy] of [[-0.4, -0.2], [0.45, 0.1], [0, 0.5]]) if ((i + dx) % 3 !== 0) disc(ctx, bx + dx * r, by + dy * r, r * 0.3, greens.blooms[wrapIndex(index, greens.blooms.length)]);
          }
        }
        ctx.restore();
      }

      // ── Flights ──
      for (const { col, x } of bays) {
        if (!seen(x, row, 0.95)) continue;
        const flight = place(3, col, row);
        const own = rolls(flight, 6);
        const first = Math.floor(own[0] * 30) + col * 3 + row * 7;
        ctx.save();
        ctx.translate(x, 0);
        // Low walls beside the steps
        for (const side of [-1, 1]) {
          const cheek = lerpColor(night ? stone : pale, ink, side === sunny ? 0.04 : 0.2);
          fill(ctx, [[side * (LOW - 0.02), 0.5 + thin, 1], [side * (LOW + 0.066), 0.5 + thin, 1], [side * (HIGH + 0.05), TOP, 1], [side * (HIGH - 0.02), TOP, 1]], cheek);
          line(ctx, [[side * (LOW + 0.066), 0.5, 1], [side * (HIGH + 0.05), TOP, 1]], lerpColor(cheek, ink, 0.35), 0.007);
        }
        let y = 0.5;
        const treads: { y: number; half: number }[] = [];
        for (let i = 0; i < steps; i++) {
          const tall = ((0.5 - TOP) * shares[i]) / whole;
          const half = mix(LOW, HIGH, i / (steps - 1));
          const own2 = rolls(place(4, col, row, i), 6);
          const riser = tall * front;
          drawFront(ctx, half, y - riser, y + thin, first + i, tileMix, own2, glaze, orderOf);
          // Shadow under the edge of the step, then the plain tread
          ctx.fillStyle = withAlpha(ink, 0.3);
          ctx.fillRect(-half, y - riser, half * 2, riser * 0.1);
          const back = y - tall;
          const inner = mix(LOW, HIGH, Math.min(1, (i + 1) / (steps - 1)));
          fill(ctx, [[-half, y - riser + thin * 0.5, 1], [half, y - riser + thin * 0.5, 1], [inner, back - thin * 0.5, 1], [-inner, back - thin * 0.5, 1]], stone);
          const dip = (own2[2] - 0.5) * 0.2;
          fill(ctx, [[-half * 0.72 + dip, y - riser - (tall - riser) * 0.16], [dip, y - riser - (tall - riser) * 0.02], [half * 0.72 + dip, y - riser - (tall - riser) * 0.16], [half * 0.5 + dip, back + (tall - riser) * 0.2], [-half * 0.5 + dip, back + (tall - riser) * 0.2]], worn);
          ctx.fillStyle = withAlpha(ink, 0.24);
          ctx.fillRect(-inner, back, inner * 2, (tall - riser) * 0.2);
          ctx.fillStyle = lerpColor(worn, pale, 0.6);
          ctx.fillRect(-half, y - riser - Math.max(0.005, thin) * 0.4, half * 2, Math.max(0.005, thin));
          treads.push({ y: y - riser - (tall - riser) * 0.3, half });
          y = back;
        }
        // The house wall throws a stepped shadow over one side
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(-sunny * (LOW + 0.05), 0.5 + thin);
        ctx.lineTo(-sunny * 0.3, 0.5 + thin);
        for (let i = 0; i < steps; i++) {
          const edge = mix(0.3, 0.44, i / steps);
          ctx.lineTo(-sunny * (edge + 0.02), treads[i].y);
          ctx.lineTo(-sunny * (edge + 0.045), treads[i].y - 0.002);
        }
        ctx.lineTo(-sunny * (HIGH + 0.05), TOP);
        ctx.closePath();
        ctx.fillStyle = withAlpha(ink, night ? 0.26 : 0.15);
        ctx.fill();
        ctx.restore();

        // Pots at the sides, a cat and small things in the middle
        const keeper = Math.floor(own[1] * (steps - 2)) + 1;
        for (let i = steps - 1; i >= 0; i--) {
          const tread = treads[i];
          const scale = mix(1, 0.86, i / steps);
          for (const side of [-1, 1]) {
            const roll = rolls(place(5, col, row, i, side), 8);
            const alternate = wrapIndex(i + (side > 0 ? 1 : 0) + Math.floor(own[2] * 2), 2) === 0;
            if (!alternate || roll[3] > mix(0.45, 1.05, extras)) continue;
            drawPot(ctx, side * (tread.half - mix(0.075, 0.1, roll[4])), tread.y, mix(0.17, 0.22, roll[5]) * scale, Math.floor(roll[6] * 5), greens, roll, thin);
            if (roll[7] < extras * 0.45) drawPot(ctx, side * (tread.half - 0.2), tread.y + 0.003, 0.12 * scale, Math.floor(roll[5] * 2) * 3, greens, roll.slice(2), thin);
          }
          const roll = rolls(place(6, col, row, i), 6);
          const at = mix(-0.24, 0.24, roll[0]);
          const way = roll[1] < 0.5 ? 1 : -1;
          if (i === keeper) {
            const coat = own[3] < 0.5 ? contrastingColor(stone, [ink], 1.5) : greens.clay[1 % greens.clay.length];
            drawCat(ctx, at, tread.y, 0.155 * scale, way, own[4] < 0.4, coat, coat === ink ? lerpColor(ink, pale, 0.2) : lerpColor(coat, ink, 0.35), greens, thin);
          } else if (roll[2] < extras * 0.3) drawThing(ctx, Math.floor(roll[3] * 3), at, tread.y, 0.115 * scale, way, greens, thin);
        }
        ctx.restore();
      }

      // Pots along the landing, in front of the next flight's walls
      for (const { col, x } of bays) {
        const roll = rolls(place(7, col, row), 14);
        for (let i = 0; i < 3; i++) {
          if (roll[i] > extras) continue;
          const px = x + BAY / 2 + (i - 1) * 0.17 + (roll[i + 3] - 0.5) * 0.06;
          if (seen(px, row + TOP, 0.25)) drawPot(ctx, px, TOP - 0.012, mix(0.13, 0.19, roll[i + 6]), Math.floor(roll[i + 9] * 5), greens, roll.slice(i + 8), thin);
        }
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
