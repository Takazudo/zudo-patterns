import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, pictureTest, tossLayout, type Point, type Rand, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'planeSize', label: 'Plane Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loops', label: 'Loops per Trail', min: 1, max: 3, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'trailLength', label: 'Trail Length', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Longest trail, in units of the short side. Planes this far outside can still show their trail. */
const REACH = 2.1;
const TRIES = 7;
type Ctx = CanvasRenderingContext2D;
type Spot = readonly [number, number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);

// ── Folded paper ────────────────────────────────────────────────────────────

/** One flat face of a folded plane: x runs to the nose, y sideways, z up. */
interface Face {
  points: readonly Spot[];
  /** Above 0 the paper catches the light, below 0 it lies in shade. */
  tone: number;
  /** The open part of the wing, which can carry a print. */
  wing?: boolean;
}

/** Both sides of a plane. The far side leans towards the light, the near side away from it. */
const pair = (...faces: Face[]): Face[] =>
  faces.flatMap((face) => [
    { ...face, tone: face.tone + 0.3 },
    { ...face, points: face.points.map(([x, y, z]) => [x, -y, z] as const) },
  ]);

const FOLDS: readonly (readonly Face[])[] = [
  // Classic dart.
  [
    { points: [[1, 0, 0], [-1, 0, 0], [-1, 0, -0.44]], tone: -0.55 },
    ...pair(
      { points: [[1, 0.004, 0], [-1, 0.02, 0], [-1, 0.27, 0.05]], tone: -0.24 },
      { points: [[1, 0.004, 0], [-1, 0.27, 0.05], [-1, 0.72, 0.2]], tone: 0, wing: true },
    ),
  ],
  // Glider: a heavy folded nose and swept wings with turned-up tips.
  [
    { points: [[0.94, 0, 0], [-0.86, 0, 0], [-0.86, 0, -0.3], [0.6, 0, -0.2]], tone: -0.55 },
    ...pair(
      { points: [[0.4, 0.01, 0], [0.42, 0.33, 0.06], [-0.44, 0.92, 0.18], [-0.82, 0.92, 0.18], [-0.86, 0.01, 0]], tone: 0, wing: true },
      { points: [[0.94, 0.01, 0], [0.86, 0.1, 0.02], [0.36, 0.374, 0.07], [0.3, 0.01, 0]], tone: -0.24 },
      { points: [[-0.44, 0.92, 0.18], [-0.6, 0.95, 0.4], [-0.86, 0.95, 0.4], [-0.82, 0.92, 0.18]], tone: -0.42 },
    ),
  ],
  // Stunt plane with a notched tail.
  [
    { points: [[1, 0, 0], [-0.84, 0, 0], [-1, 0, -0.38], [0.2, 0, -0.18]], tone: -0.55 },
    ...pair(
      { points: [[1, 0.006, 0], [0.2, 0.24, 0.04], [-0.6, 0.26, 0.05], [-0.84, 0.02, 0]], tone: -0.24 },
      { points: [[0.2, 0.24, 0.04], [-1, 0.8, 0.2], [-0.6, 0.26, 0.05]], tone: 0, wing: true },
      { points: [[-0.6, 0.26, 0.05], [-1.06, 0.34, 0.24], [-0.84, 0.02, 0]], tone: -0.42 },
    ),
  ],
  // Slim jet with small tail fins.
  [
    { points: [[1, 0, 0], [-1, 0, 0], [-1, 0, -0.34], [0.7, 0, -0.1]], tone: -0.55 },
    ...pair(
      { points: [[1, 0.006, 0], [0.3, 0.02, 0.005], [-1, 0.02, 0], [-1, 0.17, 0.03]], tone: -0.24 },
      { points: [[1, 0.006, 0], [-1, 0.17, 0.03], [-1, 0.52, 0.13]], tone: 0, wing: true },
      { points: [[-0.5, 0.39, 0.095], [-0.86, 0.5, 0.36], [-1.04, 0.54, 0.36], [-1, 0.52, 0.13]], tone: -0.42 },
    ),
  ],
];

interface Pose {
  /** How far the viewer looks down on the wings. */
  roll: number;
  /** Turn of the nose out of the picture. */
  yaw: number;
}

/** Turn a place on the plane towards the viewer: x and y on the picture, and depth. */
function seen([x, y, z]: Spot, { roll, yaw }: Pose): Spot {
  const [cy, sy, cr, sr] = [Math.cos(yaw), Math.sin(yaw), Math.cos(roll), Math.sin(roll)];
  const across = x * sy + y * cy;
  return [x * cy - y * sy, -(z * cr + across * sr), across * cr - z * sr];
}

interface Paper {
  base: string;
  pale: string;
  dark: string;
  halo: string;
  /** Second colour, for printed paper. */
  print: string;
  /** Moves every tone, so the lightest and the darkest paper still show their folds. */
  shift: number;
}

type Print = 'plain' | 'ruled' | 'tipped';

function drawPlane(ctx: Ctx, fold: readonly Face[], pose: Pose, r: number, paper: Paper, print: Print) {
  const faces = fold
    .map((face) => {
      const flat = face.points.map((point) => seen(point, pose));
      return { face, flat, depth: flat.reduce((sum, point) => sum + point[2], 0) / flat.length };
    })
    .sort((p, q) => q.depth - p.depth);
  const trace = (points: readonly Spot[]) => {
    ctx.beginPath();
    points.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.strokeStyle = paper.halo;
  ctx.lineWidth = Math.max(0.1, 3 / r);
  for (const { flat } of faces) {
    trace(flat);
    ctx.stroke();
  }
  for (const { face, flat } of faces) {
    const tone = face.tone + paper.shift;
    trace(flat);
    ctx.fillStyle = lerpColor(paper.base, tone > 0 ? paper.pale : paper.dark, Math.min(0.8, Math.abs(tone)));
    ctx.fill();
    if (face.wing && print !== 'plain') {
      ctx.save();
      ctx.clip();
      const side = Math.sign(face.points[1][1]) || 1;
      const strip = (from: number, to: number) => {
        const spots: Spot[] = [[1, side * from, from * 0.24], [1, side * to, to * 0.24], [-1.1, side * to, to * 0.24], [-1.1, side * from, from * 0.24]];
        trace(spots.map((spot) => seen(spot, pose)));
        ctx.fill();
      };
      ctx.fillStyle = withAlpha(paper.print, print === 'ruled' ? 0.6 : 0.9);
      if (print === 'ruled') for (let i = 0; i < 6; i++) strip(0.12 + i * 0.13, 0.133 + i * 0.13);
      else {
        strip(0.3, 0.36);
        strip(0.42, 1.2);
      }
      ctx.restore();
    }
    // A hairline in the halo colour keeps folds crisp.
    trace(flat);
    ctx.strokeStyle = withAlpha(paper.halo, 0.6);
    ctx.lineWidth = Math.max(0.012, 0.6 / r);
    ctx.stroke();
  }
}

// ── Flight path ─────────────────────────────────────────────────────────────

interface Trail {
  points: Point[];
  step: number;
}

/** The path behind a plane, from its tail backwards: long bends with full loops in them. */
function flyBack(start: Point, heading: number, size: number, free: number, loops: number, random: Rand): Trail {
  const [bend1, bend2, phase, side, gapRoll, alternate] = rolls(random, 6);
  const plan = Array.from({ length: 3 }, () => rolls(random, 3)).slice(0, loops);
  const radii = plan.map(([a]) => (size * mix(0.46, 0.88, a)) / (0.85 + loops * 0.15));
  const turnLength = radii.map((radius) => radius * TAU * 1.55);
  const total = free + turnLength.reduce((sum, value) => sum + value, 0);
  // Loops are spread along the path, the first one a little behind the plane.
  const starts: number[] = [];
  let at = free * mix(0.2, 0.34, gapRoll);
  radii.forEach((_, i) => {
    starts.push(at);
    at += turnLength[i] + (free * 0.62 * mix(0.6, 1.1, plan[i][1])) / Math.max(1, loops);
  });
  const step = Math.min(size * 0.06, total / 60);
  const count = Math.ceil(total / step);
  const first = side < 0.5 ? -1 : 1;
  const points: Point[] = [start];
  let { x, y } = start;
  for (let i = 0; i < count; i++) {
    const s = (i + 0.5) * step;
    let angle = heading + Math.PI;
    angle += (bend1 - 0.5) * 1.5 * Math.sin((s / total) * Math.PI * 1.1) + (bend2 - 0.5) * 0.9 * (Math.sin((s / total) * TAU * 1.3 + phase * TAU) - Math.sin(phase * TAU));
    starts.forEach((from, k) => {
      const t = Math.max(0, Math.min(1, (s - from) / turnLength[k]));
      angle += TAU * ease(t) * first * (alternate < 0.45 && k % 2 ? -1 : 1);
    });
    x += Math.cos(angle) * step;
    y += Math.sin(angle) * step;
    points.push({ x, y });
  }
  return { points, step };
}

/** Dashes that get thinner and paler with the distance from the plane. */
function drawTrail(ctx: Ctx, { points, step }: Trail, width: number, color: string, bg: string, visible: (point: Point) => boolean) {
  const dash = width * 4.6;
  const space = width * 3.6;
  const last = points.length - 1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const total = last * step;
  for (let from = space * 0.9; from + dash < total; from += dash + space) {
    const [a, b] = [from / step, (from + dash) / step];
    const start = points[Math.floor(a)];
    if (!visible(start)) continue;
    const far = from / total;
    const at = (place: number): Point => {
      const i = Math.min(last - 1, Math.floor(place));
      return { x: mix(points[i].x, points[i + 1].x, place - i), y: mix(points[i].y, points[i + 1].y, place - i) };
    };
    ctx.strokeStyle = lerpColor(color, bg, 0.62 * far ** 1.4);
    ctx.lineWidth = width * (1 - 0.45 * far);
    ctx.beginPath();
    const begin = at(a);
    ctx.moveTo(begin.x, begin.y);
    for (let i = Math.floor(a) + 1; i < b; i++) ctx.lineTo(points[i].x, points[i].y);
    const end = at(b);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
  }
}

function drawCloud(ctx: Ctx, { x, y, r, rand }: TossItem, color: string) {
  const [a, b, c, side] = rolls(rand, 4);
  const face = side < 0.5 ? -1 : 1;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(face * r, r);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-1, -0.02, 2, 0.34, 0.17);
  ctx.fill();
  for (const [px, py, pr] of [[-0.5, 0, 0.27 + a * 0.06], [-0.05, -0.16, 0.38 + b * 0.08], [0.46, -0.02, 0.28 + c * 0.06]]) {
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

interface Flight {
  item: TossItem;
  x: number;
  y: number;
  /** Half the length of the plane. */
  size: number;
  heading: number;
  pose: Pose;
  fold: number;
  color: number;
  trailSeed: number;
}

// scheme-mode: semantic — one foreground colour per plane and its trail, shaded towards the lightest and darkest colour
export const paperPlaneLoops: PatternGenerator = {
  name: 'paper-plane-loops',
  displayName: 'Paper Plane Loops',
  description:
    'Folded paper planes sail across an open sky and leave dashed trails with loops and curls: darts, gliders, stunt planes and jets with crisp shaded folds. Origami, travel, message, playful.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const planeSize = getParam(options, paramDefs, 'planeSize');
    const loops = Math.round(getParam(options, paramDefs, 'loops'));
    const trailLength = getParam(options, paramDefs, 'trailLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const short = Math.min(width, height);
    const unit = short / granularity;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = visible.length > 0 ? visible : fgColors;
    const wind = rand() < 0.5 ? 0 : Math.PI;

    const clouds = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.22,
      tiers: [{ radius: 0.2, jitter: 0.4, fill: 0.5 }],
    });
    const mist = lerpColor(bg, contrastingColor(bg, [ink, pale], 3), 0.075);
    for (const cloud of clouds) drawCloud(ctx, cloud, mist);

    // Lay out planes far beyond the picture: their trails can still cross it.
    const margin = (REACH + 0.6) * unit;
    const wide = { width: width + margin * 2, height: height + margin * 2 };
    // Small extras thin out where they would only be specks.
    const thin = Math.max(1, 260 / unit);
    // One big plane always flies near the centre, so the smallest picture has its subject.
    const lead = forkRand(rand);
    const [leadX, leadY, leadSize] = rolls(lead, 3);
    const leader: TossItem = {
      x: wide.width / 2 + (leadX - 0.5) * 0.62 * unit,
      y: wide.height / 2 + (leadY - 0.5) * 0.4 * unit,
      r: mix(0.25, 0.3, leadSize) * unit,
      rotation: 0,
      tier: 0,
      rand: lead,
    };
    const layout = tossLayout(rand, {
      ...wide,
      granularity: (granularity * Math.min(wide.width, wide.height)) / short,
      gap: 0.07,
      tiers: [
        { radius: 0.265, jitter: 0.16, fill: 0.55 },
        { radius: 0.14, jitter: 0.2, fill: 0.32 / thin },
        { radius: 0.06, jitter: 0.25, fill: 0.15 / thin },
      ],
      accept: (x, y, r) => Math.hypot(x - leader.x, y - leader.y) > r + leader.r + 0.05 * unit,
    });
    const flights = [leader, ...layout].map((item): Flight => {
      const [turn, against, roll, yaw, fold, color, seed] = rolls(item.rand, 7);
      const heading = wind + (against < 0.12 ? Math.PI : 0) + (turn - 0.5) * 1.15;
      return {
        item,
        x: item.x - margin - width / 2,
        y: item.y - margin - height / 2,
        size: item.r * 0.84 * planeSize,
        heading,
        pose: { roll: mix(0.42, 0.92, roll), yaw: mix(-0.42, 0.5, yaw) },
        fold: Math.floor(fold * FOLDS.length),
        color,
        trailSeed: Math.floor(seed * 4294967296),
      };
    });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const inPicture = pictureTest({ width, height }, { unit: 1 });
    const planes = flights.filter(({ x, y, size }) => inPicture(x, y, size * 1.2));
    const trails = flights
      .filter(({ x, y, size }) => inPicture(x, y, size * 1.2 + REACH * unit))
      .map((flight) => {
        const { x, y, size, heading, pose, item } = flight;
        const random = createRandom(flight.trailSeed);
        const flip = Math.cos(heading) < 0 ? -1 : 1;
        const [tx, ty] = seen([-1, 0, -0.12], pose);
        const start = {
          x: x + (Math.cos(heading) * tx - Math.sin(heading) * ty * flip) * size,
          y: y + (Math.sin(heading) * tx + Math.cos(heading) * ty * flip) * size,
        };
        const amount = [1, 0.55, 0.3][item.tier];
        const turns = item.tier === 0 ? loops : item.tier === 1 ? Math.max(1, loops - 1) : loops > 2 ? 1 : 0;
        const near = flights.filter((other) => other !== flight && Math.hypot(other.x - x, other.y - y) < REACH * unit + other.size);
        // Fly the path that meets the fewest other planes.
        let best: Trail | undefined;
        let bestCost = Infinity;
        for (let i = 0; i < TRIES; i++) {
          const trail = flyBack(start, heading, size, amount * trailLength * unit, turns, createRandom(Math.floor(random() * 4294967296)));
          let cost = 0;
          for (let k = 6; k < trail.points.length; k += 6) {
            const point = trail.points[k];
            for (const other of near) if (Math.hypot(point.x - other.x, point.y - other.y) < other.size * 1.05) cost += other.item.tier === 2 ? 1 : 3;
            if (Math.hypot(point.x - x, point.y - y) < size * 0.95) cost += k * trail.step > size * 0.8 ? 4 : 0;
            if (Math.hypot(point.x - x, point.y - y) > REACH * unit) cost += 2;
          }
          if (cost < bestCost) [best, bestCost] = [trail, cost];
          if (cost === 0) break;
        }
        return { flight, trail: best as Trail };
      });
    const near = Math.max(3, unit * 0.02);
    for (const { flight, trail } of [...trails].reverse()) {
      const thick = Math.max([0.0105, 0.0076, 0.0054][flight.item.tier] * unit, 1.5);
      drawTrail(ctx, trail, thick, pick(pool, flight.color), bg, ({ x, y }) => inPicture(x, y, near + thick * 5));
    }
    for (const { x, y, size, heading, pose, fold, color, item } of [...planes].reverse()) {
      const base = pick(pool, color);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(heading);
      ctx.scale(size, Math.cos(heading) < 0 ? -size : size);
      const [printRoll, second] = rolls(item.rand, 2);
      const others = pool.filter((other) => other !== base && contrastRatio(other, base) >= 1.5);
      const shift = contrastRatio(base, ink) < 2 ? 0.32 : contrastRatio(base, pale) < 1.5 ? -0.2 : 0;
      const paper: Paper = {
        base,
        pale,
        dark: ink,
        halo: bg,
        // With one paper colour the print is a shade of it: the bare background would look like a hole.
        print: others.length === 0 ? (shift > 0 ? base : lerpColor(base, bg, 0.5)) : printRoll > 0.3 ? pick(others, second) : contrastingColor(base, [bg, pale, ink], 1.8),
        shift,
      };
      drawPlane(ctx, FOLDS[fold], pose, size, paper, size < 30 ? 'plain' : printRoll < 0.2 ? 'ruled' : printRoll > 0.62 ? 'tipped' : 'plain');
      ctx.restore();
    }
    ctx.restore();
  },
};
