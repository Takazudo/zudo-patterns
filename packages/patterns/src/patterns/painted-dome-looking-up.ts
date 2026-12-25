import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'domeSize', label: 'Dome Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rings', label: 'Rings', min: 4, max: 9, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];

/** Distance between two great domes and their radius, as shares of the canvas's short side. */
const PITCH = 1.03;
const RADIUS = 0.465;

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    if (a[2] && b[2]) ctx.lineTo(b[0], b[1]);
    else ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

interface Dome {
  x: number;
  y: number;
  r: number;
  /** How far the crown moves aside, because nobody stands exactly under the middle. */
  lean: [number, number];
  turn: number;
  sectors: number;
}

/** A place inside a dome. Depth 1 is the rim, 0 the middle of the round window. */
function onDome({ x, y, r, lean }: Dome, angle: number, depth: number): [number, number] {
  const rise = (1 - depth) ** 0.85;
  return [x + (Math.cos(angle) * depth + lean[0] * rise) * r, y + (Math.sin(angle) * depth + lean[1] * rise) * r];
}

interface Paint {
  ink: string;
  pale: string;
  gold: string;
  sun: string;
  sky: string;
  strong: string[];
  thin: number;
}

interface Ring {
  from: number;
  to: number;
  ground: string;
  colors: string[];
}

/** Draws on one ring: u runs along a sector, w from the outer edge to the inner one. */
class RingBrush {
  readonly n: number;
  /** Width of a sector and of the ring, to tell what is still worth drawing. */
  readonly wide: number;
  readonly high: number;

  constructor(
    readonly ctx: Ctx,
    readonly dome: Dome,
    readonly ring: Ring,
    readonly paint: Paint,
    readonly detail: boolean,
    repeat = 1,
  ) {
    this.n = Math.max(6, Math.round(dome.sectors * repeat));
    this.wide = ((TAU * dome.r) / this.n) * (ring.from + ring.to) * 0.5;
    this.high = (ring.from - ring.to) * dome.r;
  }

  at(i: number, u: number, w: number, corner?: 1): Pt {
    const { dome, ring } = this;
    const [x, y] = onDome(dome, dome.turn + ((i + u) / this.n) * TAU, mix(ring.from, ring.to, w));
    return [x, y, corner];
  }

  path(i: number, points: readonly Pt[]): Pt[] {
    return points.map(([u, w, corner]) => this.at(i, u, w, corner));
  }

  /** The same shape in every sector, or in every `step`th one. */
  each(points: readonly Pt[], color: string, step = 1, first = 0) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = first; i < this.n; i += step) trace(ctx, this.path(i, points));
    ctx.fill();
  }

  lines(points: readonly Pt[], color: string, wide: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(wide, this.paint.thin);
    ctx.beginPath();
    for (let i = 0; i < this.n; i++) trace(ctx, this.path(i, points), false);
    ctx.stroke();
  }

  dots(u: number, w: number, r: number, color: string) {
    const { ctx } = this;
    if (r < this.paint.thin * 0.5) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < this.n; i++) {
      const [x, y] = this.at(i, u, w);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  /** Flowers or stars that sit upright on the ring. */
  bloom(u: number, w: number, r: number, points: number, inner: number, color: string, heart: string) {
    const { ctx, dome } = this;
    if (r < this.paint.thin * 2.4) {
      this.dots(u, w, r * 0.8, color);
      return;
    }
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < this.n; i++) {
      const [x, y] = this.at(i, u, w);
      const up = dome.turn + ((i + u) / this.n) * TAU;
      const shape = Array.from({ length: points * 2 }, (_, k): Pt => {
        const angle = up + (k / (points * 2)) * TAU;
        const reach = k % 2 ? r * inner : r;
        return [x + Math.cos(angle) * reach, y + Math.sin(angle) * reach, inner > 0.6 ? 1 : k % 2 ? 1 : undefined];
      });
      trace(ctx, shape);
    }
    ctx.fill();
    this.dots(u, w, r * 0.32, heart);
  }
}

/** Two tones that stay clear of a ground colour. */
const clear = (ground: string, candidates: readonly string[]) => contrastingColor(ground, candidates, 1.55);

type Painter = (b: RingBrush) => void;

const ARCH: Pt[] = [[0.2, 0.06, 1], [0.2, 0.52], [0.3, 0.76], [0.5, 0.95, 1], [0.7, 0.76], [0.8, 0.52], [0.8, 0.06, 1]];
const inArch = (by: number): Pt[] => ARCH.map(([u, w, corner]) => [0.5 + (u - 0.5) * by, 0.06 + (w - 0.06) * by, corner]);

/** Niches with depth: one side of the hollow is dark, a vase with flowers stands inside. */
const niches: Painter = (b) => {
  const { ground, colors } = b.ring;
  const { ink, pale, gold } = b.paint;
  const frame = clear(ground, [pale, gold, ink]);
  const hollow = lerpColor(colors[1], ink, 0.45);
  b.each(ARCH.map(([u, w, corner]) => [0.5 + (u - 0.5) * 1.34, 0.01 + w * 1.04, corner]), frame);
  b.each(ARCH, hollow);
  b.each([[0.55, 0.06, 1], [0.6, 0.5], [0.5, 0.95, 1], [0.7, 0.76], [0.8, 0.52], [0.8, 0.06, 1]], lerpColor(colors[1], pale, 0.22));
  if (!b.detail) return;
  const vase = clear(hollow, [gold, pale]);
  b.each([[0.42, 0.12, 1], [0.38, 0.24], [0.46, 0.38], [0.44, 0.44, 1], [0.56, 0.44, 1], [0.54, 0.38], [0.62, 0.24], [0.58, 0.12, 1]], vase);
  b.bloom(0.5, 0.62, Math.min(b.wide * 0.13, b.high * 0.13), 5, 0.5, clear(hollow, [colors[2], pale]), vase);
  for (const u of [0.37, 0.63]) b.bloom(u, 0.5, Math.min(b.wide * 0.08, b.high * 0.08), 5, 0.5, pale, vase);
  b.bloom(0, 0.78, Math.min(b.wide * 0.13, b.high * 0.14), 6, 0.5, clear(ground, [colors[2], gold, pale]), ink);
};

const stars: Painter = (b) => {
  const { ground, colors } = b.ring;
  const { ink, pale, gold } = b.paint;
  const r = Math.min(b.wide * 0.47, b.high * 0.47);
  const color = clear(ground, [gold, pale, ink]);
  b.bloom(0.5, 0.5, r, 8, 0.72, color, ground);
  b.bloom(0.5, 0.5, r * 0.62, 8, 0.72, clear(color, [colors[1], ink, pale]), color);
  b.each([[0, 0.5 - 0.24, 1], [0.14, 0.5, 1], [0, 0.5 + 0.24, 1], [-0.14, 0.5, 1]], clear(ground, [colors[2], pale, ink]));
};

/** Raised ribs that run up the dome, with a painted panel between each pair. */
const ribs: Painter = (b) => {
  const { ground, colors } = b.ring;
  const { ink, pale, gold } = b.paint;
  const panel = clear(ground, [colors[1], pale, ink]);
  b.each([[0.18, 0.06, 1], [0.17, 0.62], [0.32, 0.84], [0.5, 0.96, 1], [0.68, 0.84], [0.83, 0.62], [0.82, 0.06, 1]], panel);
  b.each([[0.5, 0.12, 1], [0.7, 0.32], [0.67, 0.55], [0.5, 0.8, 1], [0.33, 0.55], [0.3, 0.32]], clear(panel, [colors[2], ground, pale]));
  if (b.detail) {
    const light = clear(colors[2], [pale, ink]);
    b.each([[0.5, 0.2, 1], [0.6, 0.34], [0.5, 0.5, 1], [0.4, 0.34]], light);
    b.each([[0.5, 0.5, 1], [0.57, 0.6], [0.5, 0.72, 1], [0.43, 0.6]], clear(colors[2], [gold, pale, ink]));
    for (const u of [0.24, 0.76]) b.bloom(u, 0.14, Math.min(b.wide * 0.07, b.high * 0.06), 5, 0.5, light, gold);
  }
  const rib = clear(ground, [gold, pale, ink]);
  b.each([[-0.085, 0, 1], [0.085, 0, 1], [0.08, 1, 1], [-0.08, 1, 1]], lerpColor(rib, ink, 0.45));
  b.each([[-0.085, 0, 1], [0.03, 0, 1], [0.03, 1, 1], [-0.08, 1, 1]], rib);
  b.each([[-0.045, 0, 1], [-0.01, 0, 1], [-0.01, 1, 1], [-0.045, 1, 1]], lerpColor(rib, pale, 0.55));
};

/** Crossing ribs that leave rows of lozenges, smaller toward the crown. */
const net: Painter = (b) => {
  const { ground, colors } = b.ring;
  const { ink, pale, gold } = b.paint;
  const tones = [clear(ground, [colors[1], pale]), clear(ground, [colors[2], ink]), clear(ground, [pale, gold])];
  const rows = [[0, 0.36], [0.27, 0.62], [0.53, 0.82], [0.75, 0.98]];
  rows.forEach(([w0, w1], k) => {
    const shift = k % 2 ? 0.5 : 0;
    const middle = (w0 + w1) / 2;
    b.each([[0.06 + shift, middle, 1], [0.5 + shift, w0 + 0.02, 1], [0.94 + shift, middle, 1], [0.5 + shift, w1 - 0.02, 1]], tones[k % 3]);
    b.each([[0.06 + shift, middle, 1], [0.5 + shift, middle + 0.02, 1], [0.94 + shift, middle, 1], [0.5 + shift, w0 + 0.02, 1]], withAlpha(ink, 0.22));
    if (b.detail) b.bloom(0.5 + shift, middle, Math.min(b.wide * 0.13, b.high * (w1 - w0) * 0.24), 6, 0.5, clear(tones[k % 3], [gold, pale, ink]), tones[k % 3]);
  });
};

const roundels: Painter = (b) => {
  const { ground, colors } = b.ring;
  const { ink, pale, gold } = b.paint;
  const r = Math.min(b.wide * 0.4, b.high * 0.43);
  const disc = clear(ground, [pale, gold, ink]);
  b.dots(0.5, 0.5, r, disc);
  const flower = clear(disc, [colors[1], colors[2], ink]);
  b.bloom(0.5, 0.5, r * 0.84, 8, 0.45, flower, clear(flower, [gold, pale, ink]));
  const leaf = clear(ground, [colors[2], gold, pale]);
  for (const [w, turn] of [[0.26, 1], [0.74, -1]]) b.each([[0, 0.5, 1], [0.12, w + 0.06 * turn], [0, w - 0.18 * turn, 1], [-0.12, w + 0.06 * turn]], leaf);
  b.dots(0, 0.5, r * 0.18, clear(leaf, [gold, pale, ink]));
};

const zigzag: Painter = (b) => {
  const { ground, colors } = b.ring;
  const { ink, pale, gold } = b.paint;
  b.each([[0, 0, 1], [1, 0, 1], [0.5, 0.94, 1]], clear(ground, [colors[1], pale, ink]));
  b.each([[0.24, 0.07, 1], [0.76, 0.07, 1], [0.5, 0.58, 1]], clear(colors[1], [gold, pale, ink]));
  if (b.detail) b.dots(0, 0.66, Math.min(b.wide, b.high) * 0.09, clear(ground, [pale, gold, ink]));
};

const vine: Painter = (b) => {
  const { ground, colors } = b.ring;
  const { ink, pale, gold } = b.paint;
  const stem = clear(ground, [gold, pale, ink]);
  b.lines([[0, 0.5], [0.25, 0.24], [0.5, 0.5], [0.75, 0.76], [1, 0.5]], stem, b.high * 0.07);
  const leaf = clear(ground, [colors[1], pale, ink]);
  b.each([[0.25, 0.26, 1], [0.36, 0.42], [0.31, 0.72], [0.2, 0.9, 1], [0.13, 0.66]], leaf);
  b.each([[0.75, 0.74, 1], [0.86, 0.58], [0.81, 0.28], [0.7, 0.1, 1], [0.63, 0.34]], leaf);
  const r = Math.min(b.wide * 0.16, b.high * 0.27);
  b.bloom(0.5, 0.5, r, 6, 0.5, clear(ground, [colors[2], pale, ink]), stem);
  if (b.detail) b.dots(0, 0.5, r * 0.45, clear(ground, [pale, gold, ink]));
};

const petals: Painter = (b) => {
  const { ground, colors } = b.ring;
  const { ink, pale, gold } = b.paint;
  const back = clear(ground, [colors[2], ink, pale]);
  b.each([[0.5, 1, 1], [0.86, 0.6], [0.9, 0.28], [0.5, 0.02], [0.1, 0.28], [0.14, 0.6]].map(([u, w, corner]): Pt => [u + 0.5, w, corner as 1 | undefined]), back);
  const front = clear(ground, [colors[1], pale, ink]);
  b.each([[0.5, 1, 1], [0.86, 0.62], [0.88, 0.32], [0.5, 0.08], [0.12, 0.32], [0.14, 0.62]], lerpColor(front, ink, 0.3));
  b.each([[0.5, 0.98, 1], [0.78, 0.62], [0.78, 0.36], [0.5, 0.16], [0.22, 0.36], [0.22, 0.62]], front);
  if (b.detail) b.each([[0.5, 0.86, 1], [0.6, 0.56], [0.5, 0.3, 1], [0.4, 0.56]], clear(front, [gold, pale, ink]));
};

/** Painters with their share of the height and how often they repeat. */
const PAINTERS: readonly [Painter, number, number][] = [
  [niches, 1.5, 1],
  [ribs, 2, 1],
  [net, 1.8, 1],
  [stars, 0.75, 1.5],
  [vine, 0.72, 0.75],
  [roundels, 0.95, 1],
  [zigzag, 0.62, 2],
  [petals, 1.05, 1],
];
/** Tall and narrow rings take turns, so every dome keeps a calm order. */
const ORDERS = [
  [0, 3, 1, 4, 7, 6, 5, 3],
  [0, 6, 2, 3, 7, 4, 5, 6],
  [1, 3, 0, 4, 5, 6, 7, 3],
  [2, 4, 0, 6, 1, 3, 7, 5],
  [0, 5, 6, 1, 3, 7, 4, 6],
  [1, 6, 5, 2, 3, 7, 6, 4],
] as const;

function circleAt(ctx: Ctx, dome: Dome, depth: number) {
  const rise = (1 - depth) ** 0.85;
  const [cx, cy] = [dome.x + dome.lean[0] * rise * dome.r, dome.y + dome.lean[1] * rise * dome.r];
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(0.0001, depth * dome.r), 0, TAU);
}

function drawDome(ctx: Ctx, dome: Dome, paint: Paint, wanted: number, order: readonly number[], first: number, own: number[], lightAngle: number) {
  const { ink, pale, gold, sun, sky, strong, thin } = paint;
  const { r } = dome;
  const small = r < thin * 110;
  const eye = mix(0.17, 0.22, own[0]) + (small ? 0.05 : 0);
  const count = Math.round(2 + (wanted - 2) * Math.min(1, (r * (1 - eye)) / (thin * 95)));

  // The rim: a raised frame with beads
  for (const [grow, color] of [[0.052, ink], [0.045, gold], [0.03, lerpColor(gold, ink, 0.5)], [0.016, pale]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(dome.x, dome.y, r * (1 + grow), 0, TAU);
    ctx.fill();
  }

  // Rings get narrower toward the crown
  const plan = [[-1, 1.3, 1] as const, ...Array.from({ length: count - 1 }, (_, i) => [order[i % order.length], PAINTERS[order[i % order.length]][1], PAINTERS[order[i % order.length]][2]] as const)];
  const weights = plan.map(([, weight], i) => weight * 0.86 ** i);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let depth = 1;
  const grounds = [strong[wrapIndex(first, strong.length)], pale, strong[wrapIndex(first + 1, strong.length)], lerpColor(strong[wrapIndex(first, strong.length)], ink, 0.45), strong[wrapIndex(first + 2, strong.length)]];
  const edges: number[] = [];
  let panes = () => {};
  plan.forEach(([kind, , repeat], i) => {
    const next = depth - ((1 - eye) * weights[i]) / total;
    const ground = i === 0 ? lerpColor(strong[wrapIndex(first + 1, strong.length)], ink, 0.35) : grounds[(i - 1) % grounds.length];
    const others = withoutColor([0, 1, 2, 3].map((k) => strong[wrapIndex(first + i + k, strong.length)]), ground);
    const ring: Ring = { from: depth, to: next, ground, colors: [others[0], others[1 % others.length], others[2 % others.length]] };
    circleAt(ctx, dome, depth);
    ctx.fillStyle = ground;
    ctx.fill();
    const b = new RingBrush(ctx, dome, ring, paint, (depth - next) * r > thin * 15, repeat * (depth < 0.42 ? 0.5 : depth < 0.6 ? 0.75 : 1));
    if (kind < 0) {
      // Small windows all round, bright, with a dark reveal
      b.each(inArch(1.22).map(([u, w, corner]) => [u, w * 1.02, corner]), lerpColor(gold, pale, 0.2));
      b.each(ARCH, lerpColor(ground, ink, 0.55));
      panes = () => {
        b.each(ARCH.map(([u, w, corner]) => [0.5 + (u - 0.5) * 0.74, 0.1 + w * 0.86, corner]), sun);
        b.each([[0.285, 0.115, 1], [0.715, 0.115, 1], [0.715, 0.43, 1], [0.285, 0.43, 1]], lerpColor(sky, sun, 0.25));
        if (!b.detail) return;
        b.lines([[0.5, 0.12, 1], [0.5, 0.88, 1]], lerpColor(ground, ink, 0.55), b.wide * 0.035);
        b.lines([[0.29, 0.44, 1], [0.71, 0.44, 1]], lerpColor(ground, ink, 0.55), b.wide * 0.035);
      };
      b.bloom(0, 0.5, Math.min(b.wide * 0.15, b.high * 0.17), 8, 0.7, clear(ground, [gold, pale]), ground);
    } else {
      PAINTERS[kind][0](b);
    }
    edges.push(next);
    depth = next;
  });
  // A moulding between two rings: shadow above, gold below
  for (const edge of edges) {
    const wide = Math.max(r * 0.011 * (0.5 + edge * 0.7), thin);
    circleAt(ctx, dome, edge - (wide / r) * 0.75);
    ctx.strokeStyle = withAlpha(ink, 0.5);
    ctx.lineWidth = wide * 1.5;
    ctx.stroke();
    circleAt(ctx, dome, edge);
    ctx.strokeStyle = gold;
    ctx.lineWidth = wide;
    ctx.stroke();
  }

  // The round window: sky, a star of bars and birds
  circleAt(ctx, dome, eye);
  ctx.fillStyle = sky;
  ctx.fill();
  const [ex, ey] = onDome(dome, 0, 0);
  const er = eye * r;
  const [mx, my] = [ex + dome.lean[0] * r * ((1 - eye) ** 0.85 - 1), ey + dome.lean[1] * r * ((1 - eye) ** 0.85 - 1)];
  ctx.save();
  ctx.clip();
  const shine = ctx.createRadialGradient(mx, my, 0, mx, my, er);
  shine.addColorStop(0, sun);
  shine.addColorStop(0.45, withAlpha(sun, 0.85));
  shine.addColorStop(1, withAlpha(sun, 0));
  ctx.fillStyle = shine;
  ctx.fillRect(mx - er, my - er, er * 2, er * 2);
  // The far side of the thick wall shows as a crescent
  ctx.fillStyle = lerpColor(gold, ink, 0.35);
  ctx.beginPath();
  ctx.arc(mx, my, er * 1.02, 0, TAU);
  ctx.moveTo(mx + dome.lean[0] * er * 0.9 + er * 0.9, my + dome.lean[1] * er * 0.9);
  ctx.arc(mx + dome.lean[0] * er * 0.9, my + dome.lean[1] * er * 0.9, er * 0.9, 0, TAU, true);
  ctx.fill('evenodd');
  if (er > thin * 20) {
    ctx.strokeStyle = lerpColor(gold, ink, 0.5);
    ctx.lineWidth = Math.max(er * 0.035, thin);
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const [a0, a1] = [dome.turn + (i / 8) * TAU, dome.turn + ((i + 3) / 8) * TAU];
      ctx.moveTo(mx + Math.cos(a0) * er, my + Math.sin(a0) * er);
      ctx.lineTo(mx + Math.cos(a1) * er, my + Math.sin(a1) * er);
    }
    ctx.stroke();
    ctx.fillStyle = ink;
    for (const [dx, dy, s] of [[-0.12, 0.06, 0.2], [0.14, -0.1, 0.15]]) {
      const [bx, by, w] = [mx + dx * er, my + dy * er, s * er];
      ctx.beginPath();
      trace(ctx, [[bx, by + w * 0.1, 1], [bx - w * 0.35, by - w * 0.32], [bx - w, by - w * 0.3, 1], [bx - w * 0.45, by - w * 0.05], [bx, by + w * 0.36, 1], [bx + w * 0.45, by - w * 0.05], [bx + w, by - w * 0.3, 1], [bx + w * 0.35, by - w * 0.32]]);
      ctx.fill();
    }
  }
  ctx.restore();

  // Light comes in low from one side, so the wall beside those windows stays dark
  ctx.save();
  circleAt(ctx, dome, 1);
  ctx.moveTo(mx + er, my);
  ctx.arc(mx, my, er, 0, TAU, true);
  ctx.clip('evenodd');
  const [lx, ly] = [Math.cos(lightAngle), Math.sin(lightAngle)];
  const shade = ctx.createLinearGradient(dome.x + lx * r, dome.y + ly * r, dome.x - lx * r, dome.y - ly * r);
  shade.addColorStop(0, withAlpha(ink, small ? 0.26 : 0.42));
  shade.addColorStop(0.42, withAlpha(ink, small ? 0.04 : 0.13));
  shade.addColorStop(0.6, withAlpha(sun, 0));
  shade.addColorStop(1, withAlpha(sun, 0.24));
  ctx.fillStyle = shade;
  ctx.fillRect(dome.x - r, dome.y - r, r * 2, r * 2);
  panes();
  const windows = Math.max(6, dome.sectors);
  const sill = edges[0];
  for (let i = 0; i < windows; i++) {
    const angle = dome.turn + ((i + 0.5) / windows) * TAU;
    const off = Math.atan2(Math.sin(angle - lightAngle), Math.cos(angle - lightAngle));
    if (Math.abs(off) > 0.95) continue;
    // Every lit window throws its own shape on the far wall
    const far = lightAngle + Math.PI - off * 0.82;
    const half = (Math.PI / windows) * 0.62;
    const [near, deep] = [sill - 0.06, sill - 0.36];
    const cast: Pt[] = [
      [...onDome(dome, far - half, near), 1],
      [...onDome(dome, far - half * 1.15, mix(near, deep, 0.6))],
      [...onDome(dome, far, deep), 1],
      [...onDome(dome, far + half * 1.15, mix(near, deep, 0.6))],
      [...onDome(dome, far + half, near), 1],
    ];
    ctx.fillStyle = withAlpha(sun, 0.4 * (1 - Math.abs(off) * 0.5));
    ctx.beginPath();
    trace(ctx, cast);
    ctx.fill();
    const [w0, w1] = [onDome(dome, angle - half * 0.7, sill + 0.05), onDome(dome, angle + half * 0.7, sill + 0.05)];
    const beam = ctx.createLinearGradient(w0[0], w0[1], cast[2][0], cast[2][1]);
    beam.addColorStop(0, withAlpha(sun, 0.34));
    beam.addColorStop(1, withAlpha(sun, 0.03));
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(w0[0], w0[1]);
    ctx.lineTo(w1[0], w1[1]);
    ctx.lineTo(cast[0][0], cast[0][1]);
    ctx.lineTo(cast[4][0], cast[4][1]);
    ctx.fill();
  }
  ctx.restore();
}

// scheme-mode: semantic — every foreground paints a ring, gold tone for mouldings, pale for the light, bg tints the ceiling between the domes
export const paintedDomeLookingUp: PatternGenerator = {
  name: 'painted-dome-looking-up',
  displayName: 'Painted Dome Looking Up',
  description:
    'Looking up into great painted domes: rings of windows, niches, ribs, star bands and flowers grow smaller toward a bright round window, while sun falls in from one side. Islamic architecture, Persian mosque ceiling, Isfahan.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const domeSize = getParam(options, paramDefs, 'domeSize');
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const ornament = getParam(options, paramDefs, 'ornament');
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
    const strong = single ? [tint(0.12), tint(0.5), tint(0.28), tint(0.68)] : withoutColor(withoutColor(pool, ink), pale);
    const blue = single ? tint(0.2) : nearestHue(strong, 215);
    const gold = single ? tint(0.84) : lerpColor(nearestHue(strong, 44), pale, 0.12);
    const paint: Paint = {
      ink,
      pale,
      gold,
      sun: lerpColor(pale, gold, 0.12),
      sky: single ? tint(0.86) : lerpColor(blue, pale, 0.62),
      strong,
      thin,
    };
    const ceiling = night ? lerpColor(bg, blue, 0.28) : single ? tint(0.9) : lerpColor(lerpColor(bg, blue, 0.3), pale, 0.1);
    const starTone = clear(ceiling, [gold, blue, ink]);

    ctx.fillStyle = ceiling;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftX, shiftY, lightRoll, colorRoll, orderRoll] = rolls(place(0), 5);
    const lightAngle = mix(-2.7, -0.45, lightRoll);
    const [x0, y0] = [(shiftX - 0.5) * PITCH * 0.9, (shiftY - 0.5) * 0.12];

    // ── Painted ceiling between the domes ──
    const grid = PITCH / 14;
    const [fromX, fromY] = [Math.floor((-halfX - x0) / grid) - 1, Math.floor((-halfY - y0) / grid) - 1];
    ctx.fillStyle = starTone;
    ctx.beginPath();
    for (let j = fromY; j * grid + y0 < halfY + grid; j++) {
      for (let i = fromX; i * grid + x0 < halfX + grid; i++) {
        const [x, y] = [(i + 0.5) * grid + x0, (j + 0.5) * grid + y0];
        const big = wrapIndex(i + j, 2) === 0;
        const r = big ? grid * 0.33 : grid * 0.13;
        for (let k = 0; k < 16; k++) {
          const [a, reach] = [(k / 16) * TAU, k % 2 ? r * 0.68 : r];
          if (k) ctx.lineTo(x + Math.cos(a) * reach, y + Math.sin(a) * reach);
          else ctx.moveTo(x + reach, y);
        }
        ctx.closePath();
      }
    }
    ctx.fill();
    // Broad painted ribs mark the bays
    const bay = [clear(ceiling, [strong[0], ink]), gold];
    bay.forEach((color, k) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = k ? 0.012 : 0.05;
      ctx.beginPath();
      for (let i = Math.floor((-halfX - x0) / PITCH) - 1; (i + 0.5) * PITCH + x0 < halfX + PITCH; i++) {
        ctx.moveTo((i + 0.5) * PITCH + x0, -halfY - 0.1);
        ctx.lineTo((i + 0.5) * PITCH + x0, halfY + 0.1);
      }
      for (let j = Math.floor((-halfY - y0) / PITCH) - 1; (j + 0.5) * PITCH + y0 < halfY + PITCH; j++) {
        ctx.moveTo(-halfX - 0.1, (j + 0.5) * PITCH + y0);
        ctx.lineTo(halfX + 0.1, (j + 0.5) * PITCH + y0);
      }
      ctx.stroke();
    });

    // ── Great domes, and a small one at every crossing ──
    const [cols, rows] = [Math.ceil(halfX / PITCH) + 1, Math.ceil(halfY / PITCH) + 1];
    for (const tier of [0, 1]) {
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) {
          const [x, y] = [(col + tier * 0.5) * PITCH + x0, (row + tier * 0.5) * PITCH + y0];
          const r = tier ? 0.2 * mix(1, domeSize, 0.4) : RADIUS * Math.min(1.06, domeSize);
          if (!seen(x, y, r * 1.1)) continue;
          const own = rolls(place(1 + tier, col, row), 6);
          const aim = mix(-0.4, 0.4, own[1]) + Math.PI * 0.5;
          const lean = mix(0.13, 0.2, own[2]);
          const room = Math.min(1, 0.35 + (TAU * r) / (thin * 850));
          const sectors = Math.max(3, Math.round((mix(11, 22, ornament) * (tier ? 0.62 : 1) * room) / 2 + own[3] * room)) * 2;
          const dome: Dome = { x, y, r, lean: [Math.cos(aim) * lean, Math.sin(aim) * lean], turn: -Math.PI / 2 - Math.PI / sectors, sectors };
          const order = ORDERS[wrapIndex(Math.floor(orderRoll * ORDERS.length) + col * 2 + row * 3 + tier, ORDERS.length)];
          drawDome(ctx, dome, paint, tier ? Math.max(2, Math.round(rings * 0.5)) : rings, tier ? order.slice(1) : order, Math.floor(colorRoll * 8) + col + row * 2 + tier * 2, own, lightAngle);
        }
      }
    }
    ctx.restore();
  },
};
