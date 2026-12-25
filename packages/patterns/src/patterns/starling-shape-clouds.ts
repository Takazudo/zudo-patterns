import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flockSize', label: 'Flock Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'density', label: 'Density (loose to thick)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'wind', label: 'Wind', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

// ── Shapes in a box from -1 to 1. Each part tells how deep a place lies inside it. ──

type Depth = (x: number, y: number) => number;

/** A line of discs that changes its width from r0 to r1 */
const limb = (r0: number, r1: number, ...points: Dot[]): Depth => {
  const n = points.length - 1;
  return (x, y) => {
    let best = -9;
    for (let i = 0; i < n; i++) {
      const [ax, ay] = points[i];
      const [dx, dy] = [points[i + 1][0] - ax, points[i + 1][1] - ay];
      const t = clamp01(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy));
      best = Math.max(best, mix(r0, r1, (i + t) / n) - Math.hypot(x - ax - dx * t, y - ay - dy * t));
    }
    return best;
  };
};

const oval = (cx: number, cy: number, rx: number, ry: number): Depth => (x, y) => (1 - Math.hypot((x - cx) / rx, (y - cy) / ry)) * Math.min(rx, ry);

const patch = (...points: Dot[]): Depth => (x, y) => {
  let inside = false;
  let near = 9;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [a, b] = [points[i], points[j]];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = clamp01(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy));
    near = Math.min(near, Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t));
  }
  return inside ? near : -near;
};

/** Smooth outline through the points */
const cloud = (...points: Dot[]): Depth => {
  const n = points.length;
  const fine: Dot[] = [];
  points.forEach((b, i) => {
    const [a, c, d] = [points[(i + n - 1) % n], points[(i + 1) % n], points[(i + 2) % n]];
    for (let k = 0; k < 4; k++) {
      const t = k / 4;
      const curve = (axis: 0 | 1) => 0.5 * (2 * b[axis] + (c[axis] - a[axis]) * t + (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t + (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
      fine.push([curve(0), curve(1)]);
    }
  });
  return patch(...fine);
};

const arc = (cx: number, cy: number, r: number, from: number, to: number, squash = 1): Dot[] => Array.from({ length: 9 }, (_, i) => [cx + Math.cos(mix(from, to, i / 8)) * r, cy + Math.sin(mix(from, to, i / 8)) * r * squash]);

interface Shape {
  /** Parts that belong together */
  parts: readonly Depth[];
  /** Places the birds keep open, so that eyes, handles and folds show */
  gaps: readonly Depth[];
  /** Half height, for a half width of 1 */
  high: number;
}

const SHAPES: readonly Shape[] = [
  {
    // Whale with a spout
    high: 0.72,
    parts: [
      cloud([-1, 0.1], [-0.94, -0.16], [-0.68, -0.36], [-0.3, -0.42], [0.08, -0.34], [0.4, -0.14], [0.62, -0.02], [0.72, -0.14], [0.68, -0.36], [0.5, -0.54], [0.7, -0.56], [0.86, -0.4], [0.98, -0.58], [1.12, -0.62], [1.06, -0.36], [0.92, -0.08], [0.72, 0.2], [0.36, 0.4], [-0.1, 0.5], [-0.56, 0.48], [-0.9, 0.34]),
      limb(0.035, 0.05, [-0.5, -0.46], [-0.52, -0.62], [-0.64, -0.74], [-0.76, -0.66]),
      limb(0.035, 0.05, [-0.46, -0.46], [-0.42, -0.62], [-0.3, -0.76], [-0.18, -0.68]),
    ],
    gaps: [oval(-0.64, 0.0, 0.075, 0.075), limb(0.03, 0.035, [-1.02, 0.17], [-0.8, 0.22], [-0.6, 0.18], [-0.5, 0.1]), limb(0.035, 0.022, [-0.26, 0.22], [-0.16, 0.36], [0.02, 0.38], [0.12, 0.26])],
  },
  {
    // Open hand
    high: 0.98,
    parts: [
      cloud([-0.34, 0.1], [-0.28, -0.12], [0, -0.18], [0.3, -0.06], [0.36, 0.2], [0.26, 0.5], [0.22, 0.92], [-0.18, 0.92], [-0.22, 0.52]),
      limb(0.1, 0.085, [-0.2, -0.04], [-0.36, -0.62]),
      limb(0.105, 0.09, [-0.02, -0.1], [-0.06, -0.8]),
      limb(0.1, 0.08, [0.16, -0.06], [0.26, -0.68]),
      limb(0.085, 0.07, [0.29, 0.06], [0.54, -0.42]),
      limb(0.12, 0.085, [-0.22, 0.32], [-0.46, 0.18], [-0.74, -0.14]),
    ],
    gaps: [limb(0.022, 0.022, [-0.24, 0.14], [-0.02, 0.06], [0.24, 0.12]), limb(0.022, 0.022, [-0.12, 0.46], [-0.08, 0.26], [-0.22, 0.14])],
  },
  {
    // Teapot with steam
    high: 0.72,
    parts: [
      oval(0, 0.14, 0.54, 0.44),
      limb(0.05, 0.05, [-0.26, 0.6], [0.26, 0.6]),
      cloud([-0.34, -0.33], [-0.2, -0.47], [0, -0.51], [0.2, -0.47], [0.34, -0.33], [0, -0.29]),
      oval(0, -0.6, 0.085, 0.08),
      limb(0.13, 0.06, [0.42, 0.24], [0.62, 0.12], [0.72, -0.1], [0.9, -0.26]),
      limb(0.062, 0.07, ...arc(-0.56, 0.12, 0.3, 1.2, 5.1)),
      limb(0.02, 0.045, [0.96, -0.36], [0.88, -0.48], [1.02, -0.58], [0.94, -0.72]),
    ],
    gaps: [limb(0.03, 0.03, [-0.46, -0.23], [-0.2, -0.28], [0, -0.29], [0.2, -0.28], [0.46, -0.23])],
  },
  {
    // One big bird made of small ones
    high: 0.86,
    parts: [
      limb(0.12, 0.17, [-0.5, 0.2], [-0.1, 0.18], [0.34, 0.02]),
      oval(0.56, -0.08, 0.17, 0.15),
      patch([0.66, -0.17], [0.98, -0.03], [0.67, 0.03]),
      cloud([-0.4, 0.12], [-0.76, 0.14], [-1.02, 0.26], [-0.94, 0.38], [-1, 0.52], [-0.72, 0.42], [-0.4, 0.3]),
      cloud([0.36, 0.0], [0.26, -0.3], [0.02, -0.62], [-0.36, -0.84], [-0.72, -0.86], [-0.6, -0.6], [-0.52, -0.36], [-0.36, -0.1], [-0.2, 0.14]),
      cloud([0.3, -0.04], [0.42, -0.36], [0.42, -0.72], [0.26, -0.96], [0.14, -0.7], [0.12, -0.4]),
    ],
    gaps: [oval(0.6, -0.11, 0.05, 0.05), limb(0.024, 0.028, [0.28, -0.08], [0.18, -0.36], [-0.02, -0.62]), limb(0.026, 0.02, [-0.5, -0.38], [-0.2, -0.24], [0, 0.0])],
  },
  {
    // Elephant
    high: 0.74,
    parts: [
      oval(-0.2, -0.06, 0.6, 0.4),
      oval(0.48, -0.16, 0.28, 0.3),
      limb(0.13, 0.05, [0.66, 0.0], [0.76, 0.26], [0.74, 0.5], [0.86, 0.6], [0.98, 0.5]),
      limb(0.12, 0.11, [-0.6, 0.12], [-0.6, 0.6]),
      limb(0.12, 0.11, [-0.3, 0.2], [-0.3, 0.62]),
      limb(0.12, 0.11, [0.18, 0.12], [0.18, 0.6]),
      limb(0.03, 0.03, [-0.76, -0.1], [-0.92, 0.06], [-0.94, 0.26]),
    ],
    gaps: [limb(0.036, 0.03, [0.36, -0.42], [0.16, -0.3], [0.12, -0.06], [0.26, 0.1], [0.4, 0.04]), oval(0.58, -0.18, 0.055, 0.055)],
  },
  {
    // Cat that sits and looks
    high: 0.96,
    parts: [
      cloud([-0.36, 0.86], [-0.42, 0.4], [-0.26, 0.04], [0, -0.06], [0.26, 0.04], [0.42, 0.4], [0.36, 0.86], [0, 0.92]),
      oval(0, -0.3, 0.36, 0.3),
      patch([-0.35, -0.36], [-0.36, -0.82], [-0.06, -0.54]),
      patch([0.35, -0.36], [0.36, -0.82], [0.06, -0.54]),
      limb(0.07, 0.06, [0.3, 0.8], [0.64, 0.78], [0.78, 0.5], [0.66, 0.2], [0.78, -0.02]),
    ],
    gaps: [oval(-0.16, -0.35, 0.095, 0.075), oval(0.16, -0.35, 0.095, 0.075), limb(0.026, 0.026, [-0.1, -0.15], [0, -0.2], [0.1, -0.15]), limb(0.024, 0.024, [0, 0.95], [0, 0.6])],
  },
  {
    // Umbrella
    high: 0.9,
    parts: [
      cloud([-0.86, 0.02], [-0.78, -0.34], [-0.48, -0.66], [0, -0.8], [0.48, -0.66], [0.78, -0.34], [0.86, 0.02], [0.58, -0.1], [0.3, 0.02], [0, -0.1], [-0.3, 0.02], [-0.58, -0.1]),
      limb(0.036, 0.036, [0, -0.1], [0, 0.66], [0.06, 0.8], [0.2, 0.8], [0.26, 0.66]),
      limb(0.03, 0.03, [0, -0.78], [0, -0.92]),
    ],
    gaps: [limb(0.02, 0.028, [0, -0.74], [-0.2, -0.4], [-0.29, 0.0]), limb(0.02, 0.028, [0, -0.74], [0.2, -0.4], [0.29, 0.0])],
  },
  {
    // Fish
    high: 0.56,
    parts: [
      cloud([0.98, 0.0], [0.7, -0.28], [0.24, -0.42], [-0.24, -0.3], [-0.52, -0.08], [-0.94, -0.42], [-0.84, 0.0], [-0.94, 0.42], [-0.52, 0.1], [-0.24, 0.3], [0.24, 0.42], [0.7, 0.28]),
      cloud([0.3, -0.36], [0.06, -0.58], [-0.2, -0.54], [-0.12, -0.3]),
    ],
    gaps: [oval(0.68, -0.08, 0.065, 0.065), limb(0.03, 0.03, [0.42, -0.28], [0.32, 0.0], [0.42, 0.28])],
  },
];

/** A loose ribbon of birds on their way */
const ribbon = (bend: number): Shape => ({ high: 0.4, parts: [limb(0.02, 0.12, [-1, 0.2 * bend], [-0.6, -0.16 * bend], [-0.1, -0.04 * bend], [0.3, 0.16 * bend]), limb(0.12, 0.015, [0.3, 0.16 * bend], [0.7, 0.08 * bend], [1, -0.2 * bend])], gaps: [] });
const RIBBONS = [ribbon(-1), ribbon(1)];

const measure = ({ parts, gaps }: Shape, x: number, y: number) => {
  let depth = -9;
  for (const part of parts) depth = Math.max(depth, part(x, y));
  if (depth > -0.1) for (const gap of gaps) depth = Math.min(depth, -gap(x, y));
  return depth;
};

// Thousands of birds ask the same few shapes, so each shape is measured once on a grid.
const GRID = 0.02;
const SIDE = 134;
const measured = new Map<Shape, Float32Array>();
const depthOf = (shape: Shape, x: number, y: number) => {
  let grid = measured.get(shape);
  if (!grid) {
    grid = new Float32Array(SIDE * SIDE);
    for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) grid[j * SIDE + i] = measure(shape, (i - SIDE / 2) * GRID, (j - SIDE / 2) * GRID);
    measured.set(shape, grid);
  }
  const [gx, gy] = [x / GRID + SIDE / 2, y / GRID + SIDE / 2];
  const [i, j] = [Math.floor(gx), Math.floor(gy)];
  if (i < 0 || j < 0 || i >= SIDE - 1 || j >= SIDE - 1) return -1;
  const at = j * SIDE + i;
  return mix(mix(grid[at], grid[at + 1], gx - i), mix(grid[at + SIDE], grid[at + SIDE + 1], gx - i), gy - j);
};

// scheme-mode: semantic — dusk from the bluest colour to the warmest, birds and land from the darkest, or birds from the palest at night
export const starlingShapeClouds: PatternGenerator = {
  name: 'starling-shape-clouds',
  displayName: 'Starling Shape Clouds',
  description:
    'Thousands of starlings fly at dusk and form huge shapes together: a whale, a hand, a teapot, an elephant, a bigger bird. Reeds, pylons and a church tower stand below the evening sky. Murmuration, flock, sunset, swarm.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flockSize = getParam(options, paramDefs, 'flockSize');
    const density = getParam(options, paramDefs, 'density');
    const wind = getParam(options, paramDefs, 'wind');
    // Flocks shrink more slowly than the slider grows, so their shapes keep enough birds.
    const zoom = getParam(options, paramDefs, 'granularity') ** 0.66;
    const place = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.4, 0.6].map((by) => lerpColor(ink, pale, by)) : strong;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blue = nearestHue(brights, 235);
    const warm = withoutColor(brights, blue);
    const gold = nearestHue(warm, 42);
    const rose = nearestHue(withoutColor(warm, gold), 5);

    const { width: W, height: H } = enterVisibleFrame(ctx, options);
    const unit = Math.min(W, H) / zoom;
    const [spillX, spillY] = [(options.width - W) / 2, (options.height - H) / 2];
    ctx.scale(unit, unit);
    const [width, height] = [W / unit, H / unit];
    const [left, right, top, bottom] = [-spillX / unit, (W + spillX) / unit, -spillY / unit, (H + spillY) / unit];
    const middle = width / 2;
    const step = Math.max(0.02, 4 / unit);
    const [sunRoll, sunHigh, skyRoll, firstShape, shapeStep, blow, towerRoll] = rolls(place(0), 7);
    const way = blow < 0.5 ? -1 : 1;

    // ── Evening sky in soft bands
    const horizon = height - Math.min(0.17, height * 0.2);
    const dusk = night
      ? [lerpColor(ink, blue, 0.12), lerpColor(ink, blue, 0.24), lerpColor(ink, lerpColor(blue, rose, 0.4), 0.34), lerpColor(ink, rose, 0.44), lerpColor(ink, lerpColor(rose, gold, 0.5), 0.52), lerpColor(ink, gold, 0.6)]
      : [lerpColor(blue, pale, 0.52), lerpColor(blue, pale, 0.66), lerpColor(lerpColor(blue, rose, 0.5), pale, 0.68), lerpColor(rose, pale, 0.64), lerpColor(lerpColor(rose, gold, 0.6), pale, 0.56), lerpColor(gold, pale, 0.42)];
    const skyAt = (t: number) => {
      const at = clamp01(t) * (dusk.length - 1);
      const i = Math.min(dusk.length - 2, Math.floor(at));
      return lerpColor(dusk[i], dusk[i + 1], at - i);
    };
    const bands = Math.min(60, Math.max(9, Math.round(horizon / 0.075)));
    const swell = (x: number, row: number) => Math.sin((x - middle) * 1.9 + row * 1.7 + skyRoll * TAU) * 0.018 + Math.sin((x - middle) * 4.7 + row * 2.9) * 0.007;
    ctx.fillStyle = dusk[0];
    ctx.fillRect(left, top, right - left, bottom - top);
    for (let band = 1; band < bands; band++) {
      ctx.fillStyle = skyAt(band / (bands - 1));
      ctx.beginPath();
      ctx.moveTo(left, bottom);
      for (let x = left; x < right + step; x += step) ctx.lineTo(x, (band / bands) * horizon + swell(x, band));
      ctx.lineTo(right + step, bottom);
      ctx.fill();
    }
    const sunX = middle + (sunRoll - 0.5) * width * 0.7;
    const sunY = horizon - mix(0.0, 0.06, sunHigh);
    for (const [r, by] of [[0.2, 0.3], [0.145, 0.55], [0.095, 1]]) {
      ctx.fillStyle = lerpColor(skyAt(0.96), night ? lerpColor(gold, pale, 0.35) : lerpColor(gold, pale, single ? 0.7 : 0.05), by);
      ctx.beginPath();
      ctx.arc(sunX, sunY, r, 0, TAU);
      ctx.fill();
    }

    // ── Flocks: a shape in each place, ribbons between them
    const birdTone = night ? lerpColor(pale, gold, 0.12) : lerpColor(ink, blue, 0.1);
    const tones = [0, 0.08, 0.28].map((by) => lerpColor(birdTone, skyAt(0.45), by));
    // Far birds fill the cloud, near ones mark its folds
    const layers = [
      { spacing: Math.max(mix(0.0118, 0.0074, density), mix(3.6, 2.4, density) / unit), span: Math.max(0.0064, 1.75 / unit), near: false },
      { spacing: Math.max(mix(0.0175, 0.0128, density), mix(6, 4.1, density) / unit), span: Math.max(0.0088, 2.2 / unit), near: true },
    ];
    const wings: number[][] = [[], [], []];
    const flock = (shape: Shape, cx: number, cy: number, size: number, turn: number, flip: boolean, own: number[], loose: number, key: number, { spacing, near: nearby }: (typeof layers)[number]) => {
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const reach = 1.3;
      const cells = Math.ceil((reach * size) / spacing);
      const lines = Math.ceil((Math.max(shape.high, 0.5) * 1.3 * size) / spacing);
      const pace = 3.1 + own[0] * 1.6;
      // Folds: places where the cloud turns over and birds pile up
      const phase = (x: number, y: number) => pace * (y * 1.7 + 0.42 * Math.sin(x * 2.1 + own[1] * TAU) + 0.24 * Math.sin(x * 3.9 - y * 2.2 + own[2] * TAU) + x * (own[3] - 0.5) * 1.6);
      const spots = place(nearby ? 7 : 6, key);
      for (let row = -lines; row <= lines; row++) {
        for (let col = -cells; col <= cells; col++) {
          const [a, b, chance, flap, drift] = [spots(), spots(), spots(), spots(), spots()];
          const x = ((col + a + (row % 2) * 0.5) * spacing) / size;
          const y = ((row + b) * spacing) / size;
          const depth = depthOf(shape, x, y);
          if (depth < -0.09) continue;
          const px = depth * size;
          const fold = (0.5 + 0.5 * Math.cos(phase(x, y))) ** 2.2;
          const full = nearby ? (px > 0 ? mix(0.28, 0.9, fold) * mix(0.6, 1, smooth(0, 0.03, px)) : 0.05) : px > 0 ? mix(0.85, 1, smooth(0, 0.01, px)) * mix(0.9, 1, fold) : 0.11 * (1 + depth / 0.09);
          if (chance > full * (1 - loose * 0.4)) continue;
          // Fly along the fold, and along the outline close to it
          const e = 0.02;
          const [gx, gy] = [phase(x + e, y) - phase(x - e, y), phase(x, y + e) - phase(x, y - e)];
          let [fx, fy] = [gy, -gx];
          const f = Math.hypot(fx, fy) || 1;
          [fx, fy] = [fx / f, fy / f];
          const near = 1 - smooth(0.005, 0.045, Math.abs(px));
          if (near > 0.05) {
            const [ox, oy] = [depthOf(shape, x + e, y) - depthOf(shape, x - e, y), depthOf(shape, x, y + e) - depthOf(shape, x, y - e)];
            const o = Math.hypot(ox, oy);
            if (o > 1e-4) {
              const turned = (oy * fx - ox * fy) / o < 0 ? -1 : 1;
              [fx, fy] = [mix(fx, (oy / o) * turned, near), mix(fy, (-ox / o) * turned, near)];
            }
          }
          // The wind pulls stragglers out of the lee side and shears the cloud
          const lee = flip ? -way : way;
          const tail = wind * smooth(0.9, 1, drift) * mix(0.1, 0.5, (drift * 97) % 1) * smooth(-0.6, 0.9, x * lee);
          const wx = x + lee * (tail - y * wind * 0.16);
          const wy = y + tail * 0.12 * Math.sin(x * 5 + own[1] * 9);
          const [sx, sy] = [flip ? -wx : wx, wy];
          const [dx, dy] = [(flip ? -fx : fx) + way * wind * 0.35, fy];
          const heading = Math.atan2(dx * sin + dy * cos, dx * cos - dy * sin) + (flap - 0.5) * 0.5;
          const grow = (px > 0 ? mix(0.82, 1.18, fold) : 0.8) * mix(0.9, 1.1, flap);
          const tone = nearby ? 0 : px <= 0 || tail > 0.02 ? 2 : 1;
          wings[tone].push(cx + (sx * cos - sy * sin) * size, cy + (sx * sin + sy * cos) * size, heading, grow, mix(0.62, 1, (flap * 13) % 1));
        }
      }
    };
    const air = horizon - 0.05;
    const lanes = Math.max(1, Math.round(air / 0.7));
    const laneHigh = air / lanes;
    const berths = Math.max(1, Math.round(width / (laneHigh * 1.28)));
    const berth = width / berths;
    const order = Math.floor(firstShape * SHAPES.length);
    const hop = [3, 5, 7][Math.floor(shapeStep * 3)];
    let key = 0;
    for (let lane = 0; lane < lanes; lane++) {
      const shift = lanes > 1 && lane % 2 ? 0.5 : 0;
      for (let slot = Math.floor(left / berth) - 1; slot * berth < right; slot++) {
        const own = rolls(place(5, lane, slot), 10);
        const shape = SHAPES[(((order + slot * hop + lane * 3) % SHAPES.length) + SHAPES.length) % SHAPES.length];
        const half = Math.min(berth * 0.445, (laneHigh * 0.465) / shape.high) * flockSize;
        const cx = (slot + 0.5 + shift + (own[4] - 0.5) * 0.12) * berth;
        const cy = Math.max(half * shape.high * 0.92 + 0.02, (lane + 0.5) * laneHigh + (own[5] - 0.5) * 0.06 * laneHigh);
        key++;
        if (cx + half * 1.4 < left || cx - half * 1.4 > right) continue;
        for (const layer of layers) flock(shape, cx, cy, half, (own[6] - 0.5) * 0.2, own[7] < 0.5, own, 0, lane * 512 + slot, layer);
        // Between two big shapes: a small one that still gathers, and a ribbon on its way
        const side = own[9] < 0.5 ? -1 : 1;
        const next = SHAPES[(SHAPES.indexOf(shape) + 4 + (slot & 1)) % SHAPES.length];
        const little = Math.min(berth * 0.2, (laneHigh * 0.21) / next.high, 0.23) * flockSize;
        const edge = (along: number, up: number, tall: number) => [cx + berth * (0.5 + along), Math.max(tall + 0.03, Math.min(air - tall - 0.05, (lane + 0.5) * laneHigh + up * laneHigh))] as const;
        const long = Math.min(berth * 0.24, 0.22) * mix(0.8, 1.1, own[8]);
        for (const layer of layers) {
          flock(next, ...edge((own[8] - 0.5) * 0.06, side * 0.33, little * next.high), little, (own[6] - 0.5) * 0.3, own[8] < 0.5, [...own].reverse(), 0, lane * 512 + slot + 131072, layer);
          flock(RIBBONS[own[8] < 0.5 ? 0 : 1], ...edge(0, side * -0.3, 0.06), long, (own[8] - 0.5) * 0.9, false, own, 1, lane * 512 + slot + 262144, layer);
        }
      }
    }
    for (const tone of [2, 1, 0]) {
      const list = wings[tone];
      const { span } = layers[tone ? 0 : 1];
      ctx.fillStyle = tones[tone];
      ctx.beginPath();
      for (let i = 0; i < list.length; i += 5) {
        const [x, y, heading, grow, spread] = [list[i], list[i + 1], list[i + 2], list[i + 3], list[i + 4]];
        if (x < left - 0.02 || x > right + 0.02 || y < top - 0.02 || y > horizon + 0.02) continue;
        const [c, s] = [Math.cos(heading) * span * grow, Math.sin(heading) * span * grow];
        const at = (f: number, l: number): Dot => [x + c * f - s * l, y + s * f + c * l];
        ctx.moveTo(...at(-0.46, -spread));
        if (tone) {
          // Too small for curves
          ctx.lineTo(...at(0.62, 0));
          ctx.lineTo(...at(-0.46, spread));
          ctx.lineTo(...at(-0.1, 0));
          continue;
        }
        ctx.quadraticCurveTo(...at(0.36, -spread * 0.62), ...at(0.58, 0));
        ctx.quadraticCurveTo(...at(0.36, spread * 0.62), ...at(-0.46, spread));
        ctx.quadraticCurveTo(...at(0.02, spread * 0.4), ...at(-0.62, 0));
        ctx.quadraticCurveTo(...at(0.02, -spread * 0.4), ...at(-0.46, -spread));
      }
      ctx.fill();
    }

    // ── Land: hills, water, village and pylons
    const landTone = night ? lerpColor(ink, '#000000', 0.25) : ink;
    const far = lerpColor(landTone, skyAt(0.9), night ? 0.3 : 0.56);
    const mid = lerpColor(landTone, skyAt(0.9), night ? 0.14 : 0.3);
    const hill = (x: number) => horizon + 0.012 + Math.sin((x - middle) * 2.6 + sunRoll * 9) * 0.02 + Math.sin((x - middle) * 6.1) * 0.006;
    ctx.fillStyle = far;
    ctx.beginPath();
    ctx.moveTo(left, bottom);
    for (let x = left; x < right + step; x += step) ctx.lineTo(x, hill(x));
    ctx.lineTo(right + step, bottom);
    ctx.fill();

    // Church and houses
    const parish = 1.9;
    for (let i = Math.floor((left - middle) / parish) - 1; middle + i * parish < right + parish; i++) {
      const [a, b] = rolls(place(8, i), 2);
      const x = middle + (i + (towerRoll < 0.5 ? 0.16 : -0.26) + (a - 0.5) * 0.12) * parish;
      const y = hill(x) + 0.022;
      ctx.fillStyle = mid;
      ctx.beginPath();
      ctx.rect(x - 0.021, y - 0.115, 0.042, 0.12);
      ctx.moveTo(x - 0.027, y - 0.113);
      ctx.lineTo(x, y - 0.205);
      ctx.lineTo(x + 0.027, y - 0.113);
      ctx.moveTo(x + 0.02, y);
      ctx.lineTo(x + 0.02, y - 0.05);
      ctx.lineTo(x + 0.034, y - 0.074);
      ctx.lineTo(x + 0.104, y - 0.074);
      ctx.lineTo(x + 0.118, y - 0.05);
      ctx.lineTo(x + 0.118, y);
      for (let k = 0; k < 5; k++) {
        const hx = x + (k < 2 ? -0.08 - k * 0.062 : 0.09 + k * 0.05);
        const h = 0.026 + ((k * 7 + Math.floor(b * 9)) % 4) * 0.005;
        ctx.moveTo(hx - 0.024, y + 0.01);
        ctx.lineTo(hx - 0.024, y - h);
        ctx.lineTo(hx, y - h - 0.02);
        ctx.lineTo(hx + 0.024, y - h);
        ctx.lineTo(hx + 0.024, y + 0.01);
      }
      ctx.fill();
      ctx.fillStyle = lerpColor(gold, pale, 0.4);
      ctx.beginPath();
      ctx.arc(x, y - 0.088, 0.0085, 0, TAU);
      for (const [wx, wy] of [[0.05, 0.03], [0.074, 0.03], [0.098, 0.03], [-0.08, 0.014], [0.24, 0.012], [0.19, 0.014]]) ctx.rect(x + wx - 0.004, y - wy - 0.006, 0.008, 0.012);
      ctx.fill();
    }

    // Pylons with wires, some birds rest on them
    const pitch = 0.62;
    const pylonX = (i: number) => middle + (i + (towerRoll < 0.5 ? -0.42 : 0.3)) * pitch;
    const pylonY = (x: number) => hill(x) + 0.05;
    const tall = 0.24;
    ctx.strokeStyle = mid;
    ctx.fillStyle = mid;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = Math.floor((left - middle) / pitch) - 1; pylonX(i) < right + pitch; i++) {
      const [x, next] = [pylonX(i), pylonX(i + 1)];
      const [y, nextY] = [pylonY(x), pylonY(next)];
      ctx.lineWidth = Math.max(0.0042, 1 / unit);
      ctx.beginPath();
      for (const s of [-1, 1]) {
        ctx.moveTo(x + s * 0.03, y);
        ctx.lineTo(x + s * 0.01, y - tall * 0.62);
        ctx.lineTo(x, y - tall);
      }
      for (let k = 0; k < 4; k++) {
        const [t, u] = [k * 0.155, (k + 1) * 0.155];
        const wide = (v: number) => mix(0.03, 0.01, v / 0.62);
        ctx.moveTo(x - wide(t), y - tall * t);
        ctx.lineTo(x + wide(u), y - tall * u);
        ctx.moveTo(x + wide(t), y - tall * t);
        ctx.lineTo(x - wide(u), y - tall * u);
      }
      for (const [up, arm] of [[0.64, 0.052], [0.82, 0.038]]) {
        ctx.moveTo(x - arm, y - tall * up);
        ctx.lineTo(x + arm, y - tall * up);
        ctx.moveTo(x - arm, y - tall * up);
        ctx.lineTo(x, y - tall * (up + 0.08));
        ctx.lineTo(x + arm, y - tall * up);
      }
      ctx.stroke();
      ctx.lineWidth = Math.max(0.0022, 0.8 / unit);
      const rest = place(9, i);
      for (const [up, arm] of [[0.64, 0.052], [0.82, 0.038]]) {
        for (const s of [-1, 1]) {
          const [x0, y0, x1, y1] = [x + s * arm, y - tall * up + 0.008, next + s * arm, nextY - tall * up + 0.008];
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + 0.05, x1, y1);
          ctx.stroke();
          const [from, count] = [rest(), rest()];
          if (s < 0) continue;
          ctx.beginPath();
          for (let k = 0; k < Math.floor(count * 9); k++) {
            const t = 0.12 + from * 0.5 + k * 0.026;
            const [bx, by] = [mix(x0, x1, t), mix(y0, y1, t) + 0.1 * t * (1 - t) - 0.006];
            ctx.moveTo(bx + 0.005, by);
            ctx.ellipse(bx, by, 0.0045, 0.0078, 0.2, 0, TAU);
          }
          ctx.fill();
        }
      }
    }

    // Water with the last light, then reeds in front
    const shore = height - Math.min(0.085, height * 0.1);
    const lake = lerpColor(skyAt(0.75), landTone, night ? 0.45 : 0.25);
    ctx.fillStyle = lake;
    ctx.beginPath();
    ctx.moveTo(left, bottom);
    for (let x = left; x < right + step; x += step) ctx.lineTo(x, shore + Math.sin((x - middle) * 3.1) * 0.004);
    ctx.lineTo(right + step, bottom);
    ctx.fill();
    ctx.lineCap = 'round';
    for (let k = 0; k < 7; k++) {
      const y = shore + 0.012 + k * 0.012;
      const half = 0.1 - k * 0.007 + ((k * 5) % 3) * 0.014;
      ctx.strokeStyle = lerpColor(lake, lerpColor(gold, pale, 0.3), 0.75);
      ctx.lineWidth = 0.0055;
      ctx.beginPath();
      ctx.moveTo(sunX - half, y);
      ctx.lineTo(sunX + half, y);
      ctx.stroke();
    }
    const lean = way * mix(0.1, 0.75, wind);
    const reedCell = 0.021;
    for (const layer of [0, 1]) {
      const color = layer ? landTone : lerpColor(landTone, skyAt(0.9), night ? 0.12 : 0.22);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.beginPath();
      const heads: number[] = [];
      for (let i = Math.floor((left - middle) / reedCell) - 3; middle + i * reedCell < right + 0.1; i++) {
        const [a, b, c, d] = rolls(place(10 + layer, i), 4);
        const x = middle + (i + a) * reedCell;
        const clump = 0.5 + 0.5 * Math.sin((x - middle) * 3.4 + layer * 2 + skyRoll * TAU);
        const long = mix(0.05, 0.17, b * clump) + 0.02;
        const foot = height + 0.012;
        const [tx, ty] = [x + lean * long * 0.62, foot - long];
        const wide = 0.0034 + c * 0.0022;
        ctx.moveTo(x - wide, foot);
        ctx.quadraticCurveTo(x - wide * 0.6 + lean * long * 0.08, foot - long * 0.6, tx, ty);
        ctx.quadraticCurveTo(x + wide * 0.8 + lean * long * 0.08, foot - long * 0.55, x + wide, foot);
        if (d < 0.24 && long > 0.08) heads.push(tx, ty, Math.atan2(-0.8, lean * 0.7 + 1e-6));
      }
      ctx.rect(left, height - 0.004, right - left, bottom - height + 0.01);
      ctx.fill();
      ctx.beginPath();
      for (let k = 0; k < heads.length; k += 3) {
        const [hx, hy, turn] = [heads[k], heads[k + 1], heads[k + 2]];
        ctx.moveTo(hx + Math.cos(turn) * 0.019, hy + Math.sin(turn) * 0.019);
        ctx.ellipse(hx, hy, 0.019, 0.0062, turn, 0, TAU);
      }
      ctx.fill();
    }
    ctx.restore();
  },
};
