import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, traceClosedPath, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Chameleon Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'blend', label: 'Camouflage', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'leafDensity', label: 'Leaf Density', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Shares of the canvas's short side. */
const LEAF_CELL = 0.17;
const BRANCH_GAP = 0.56;
const PERCH_GAP = 0.92;
type Ctx = CanvasRenderingContext2D;

interface Leaf {
  x: number;
  y: number;
  length: number;
  angle: number;
  kind: number;
  /** Indices into the leaf colours. */
  fill: number;
  mark: number;
  order: number;
}

/** One bold leaf, pointing to the right from its stalk. The unit is its length. */
function drawLeaf(ctx: Ctx, leaf: Leaf, fill: string, mark: string, gap: string) {
  ctx.save();
  ctx.translate(leaf.x, leaf.y);
  ctx.rotate(leaf.angle);
  ctx.scale(leaf.length, leaf.length);
  const wide = leaf.kind < 0.4 ? 0.3 : leaf.kind < 0.72 ? 0.4 : 0.19;
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.5, 0);
    ctx.bezierCurveTo(-0.34, -wide * 1.2, 0.12, -wide * 1.25, 0.5, 0);
    ctx.bezierCurveTo(0.12, wide * 1.25, -0.34, wide * 1.2, -0.5, 0);
    ctx.closePath();
  };
  outline();
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.05;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = mark;
  ctx.fillStyle = mark;
  ctx.lineCap = 'round';
  if (leaf.kind < 0.4) {
    // Striped along the side veins.
    ctx.save();
    outline();
    ctx.clip();
    ctx.lineWidth = 0.045;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const x = -0.36 + i * 0.135;
      for (const side of [-1, 1]) {
        ctx.moveTo(x, 0);
        ctx.quadraticCurveTo(x + 0.1, side * wide * 0.35, x + 0.2, side * wide);
      }
    }
    ctx.moveTo(-0.46, 0);
    ctx.lineTo(0.42, 0);
    ctx.stroke();
    ctx.restore();
  } else if (leaf.kind < 0.72) {
    // Dotted, with a bare midrib.
    ctx.beginPath();
    for (const [x, y, r] of [[-0.24, 0.13, 0.042], [-0.08, 0.17, 0.05], [0.09, 0.14, 0.042], [0.24, 0.08, 0.03], [-0.24, -0.13, 0.042], [-0.08, -0.17, 0.05], [0.09, -0.14, 0.042], [0.24, -0.08, 0.03]]) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.moveTo(-0.44, 0);
    ctx.lineTo(0.36, 0);
    ctx.stroke();
  } else {
    // Slim blade with long stripes.
    ctx.lineWidth = 0.032;
    ctx.beginPath();
    for (const side of [-1, 0, 1]) {
      ctx.moveTo(-0.38, side * 0.05);
      ctx.quadraticCurveTo(0, side * 0.15, 0.36, side * 0.028);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** Outlines of a chameleon that faces right and sits on y = 0.78. The body is about 2 wide. */
const BODY: readonly (readonly [number, number])[] = [
  [1.12, -0.08], [1.02, -0.27], [0.82, -0.47], [0.62, -0.66], [0.42, -0.88], [0.22, -1.02], [0.12, -0.94], [0.12, -0.76], [0.0, -0.71],
  [-0.2, -0.76], [-0.56, -0.62], [-0.88, -0.3], [-1.04, 0.02], [-0.98, 0.22], [-0.7, 0.3], [-0.32, 0.42], [0.12, 0.42],
  [0.46, 0.28], [0.66, 0.14], [0.94, 0.08], [1.1, 0.02],
];

const toPoints = (list: readonly (readonly [number, number])[]): Point[] => list.map(([x, y]) => ({ x, y }));

/** Tapered ribbon as a polygon. */
function ribbon(line: readonly (readonly [number, number])[], from: number, to: number): Point[] {
  const last = line.length - 1;
  const rim = (i: number, side: number): Point => {
    const [bx, by] = line[Math.max(0, i - 1)];
    const [ax, ay] = line[Math.min(last, i + 1)];
    const length = Math.hypot(ax - bx, ay - by) || 1;
    const half = (side * (from + ((to - from) * i) / last)) / 2;
    return { x: line[i][0] - ((ay - by) / length) * half, y: line[i][1] + ((ax - bx) / length) * half };
  };
  return [...line.map((_, i) => rim(i, 1)), ...line.map((_, i) => rim(last - i, -1))];
}

function tailLine(): [number, number][] {
  const line: [number, number][] = [];
  let x = -0.78;
  let y = -0.04;
  let angle = Math.PI * 0.86;
  const steps = 70;
  for (let i = 0; i <= steps; i++) {
    line.push([x, y]);
    const t = i / steps;
    angle -= 0.045 + 0.2 * t ** 1.3;
    const step = 0.072 * (1 - 0.72 * t);
    x += Math.cos(angle) * step;
    y += Math.sin(angle) * step;
  }
  return line;
}

const TAIL = ribbon(tailLine(), 0.46, 0.075);
const LEGS = [
  [[0.36, 0.12], [0.62, 0.36], [0.44, 0.56], [0.5, 0.72]],
  [[-0.56, 0.06], [-0.32, 0.36], [-0.56, 0.54], [-0.46, 0.72]],
] as const;

/** All polygons turn the same way, so overlapping ones clip as one shape. */
function clockwise(points: Point[]): Point[] {
  const area = points.reduce((sum, { x, y }, i) => {
    const next = points[(i + 1) % points.length];
    return sum + x * next.y - next.x * y;
  }, 0);
  return area < 0 ? [...points].reverse() : points;
}

const smoothLeg = (leg: readonly (readonly [number, number])[]) => {
  const line: [number, number][] = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const [a, b, c, d] = leg;
    const u = 1 - t;
    const mixAxis = (axis: 0 | 1) => u * u * u * a[axis] + 3 * u * u * t * b[axis] + 3 * u * t * t * c[axis] + t * t * t * d[axis];
    line.push([mixAxis(0), mixAxis(1)]);
  }
  return line;
};

const PARTS: { points: Point[]; curved: boolean }[] = [
  { points: clockwise(TAIL), curved: false },
  { points: clockwise(ribbon(smoothLeg(LEGS[0]), 0.26, 0.17)), curved: false },
  { points: clockwise(ribbon(smoothLeg(LEGS[1]), 0.34, 0.18)), curved: false },
  { points: clockwise(toPoints(BODY)), curved: true },
];

function traceAnimal(ctx: Ctx) {
  ctx.beginPath();
  for (const { points, curved } of PARTS) traceClosedPath(ctx, points, curved);
  const [tipX, tipY] = tailLine()[70];
  ctx.moveTo(tipX + 0.04, tipY);
  ctx.arc(tipX, tipY, 0.04, 0, TAU);
  // Pincer feet that hold the branch.
  for (const [, , , [x, y]] of LEGS) {
    for (const side of [-1, 1]) {
      ctx.moveTo(x + side * 0.1 + 0.12, y + 0.08);
      ctx.ellipse(x + side * 0.1, y + 0.08, 0.12, 0.085, side * 0.5, 0, TAU);
    }
  }
}

function drawFace(ctx: Ctx, ring: string, iris: string, ink: string, gap: string) {
  ctx.strokeStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  ctx.moveTo(1.1, -0.04);
  ctx.quadraticCurveTo(0.84, -0.02, 0.62, 0.0);
  ctx.quadraticCurveTo(0.52, -0.01, 0.48, -0.1);
  ctx.stroke();
  for (const [r, color] of [[0.265, gap], [0.225, ink], [0.19, ring], [0.115, iris], [0.07, ink]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0.6, -0.3, r, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = gap;
  ctx.beginPath();
  ctx.arc(0.63, -0.33, 0.022, 0, TAU);
  ctx.fill();
}

// scheme-mode: semantic — bg ground, foreground colours for leaves, the same colours swapped for skin
export const chameleonCamouflage: PatternGenerator = {
  name: 'chameleon-camouflage',
  displayName: 'Chameleon Camouflage',
  description:
    'Chameleons hide on jungle branches: their skin repeats the striped and dotted leaves behind them, and only a curled tail, a round eye and a dark outline give them away. Lizard, hidden animals.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const blend = getParam(options, paramDefs, 'blend');
    const leafDensity = getParam(options, paramDefs, 'leafDensity');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const leafColors = withoutColor(pool, ink);
    const tints = leafColors.map((color) => lerpColor(color, bg, 0.62));
    const markOf = (fill: number, mark: number) =>
      contrastingColor(leafColors[fill], [leafColors[mark], tints[fill], bg], 1.35);

    const leaves: Leaf[] = [];
    const margin = 0.6;
    const cols = Math.ceil((reachX + margin) / LEAF_CELL);
    const rows = Math.ceil((reachY + margin) / LEAF_CELL);
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = place(0, col, row);
        const [keep, dx, dy, size, angle, kind, fill, mark, order] = Array.from({ length: 9 }, random);
        if (keep > leafDensity) continue;
        leaves.push({
          x: (col + (row & 1) * 0.5 + (dx - 0.5) * 0.7) * LEAF_CELL,
          y: (row + (dy - 0.5) * 0.7) * LEAF_CELL,
          length: 0.2 + size * size * 0.2,
          angle: angle * TAU,
          kind,
          fill: Math.floor(fill * leafColors.length),
          mark: Math.floor(mark * leafColors.length),
          order,
        });
      }
    }
    leaves.sort((a, b) => a.order - b.order);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (const leaf of leaves) {
      if (Math.abs(leaf.x) > reachX + 0.25 || Math.abs(leaf.y) > reachY + 0.25) continue;
      drawLeaf(ctx, leaf, leafColors[leaf.fill], markOf(leaf.fill, leaf.mark), bg);
    }

    const shift = place(1);
    const shiftX = shift();
    const shiftY = shift();
    const slope = (shift() - 0.5) * 0.24;
    const branchY = (k: number, x: number) => {
      const wave = place(2, k);
      const [phase, bend] = [wave() * TAU, 0.02 + wave() * 0.03];
      return (k + shiftY - 0.5) * BRANCH_GAP + slope * x + Math.sin(x * 2.6 + phase) * bend;
    };
    const lines = Math.ceil((reachY + Math.abs(slope) * reachX) / BRANCH_GAP) + 2;
    const bark = contrastingColor(bg, [nearestHue(leafColors, 28), ink], 1.3);

    for (let k = -lines; k <= lines; k++) {
      for (const [color, extra] of [[bg, 0.026], [ink, 0.012], [bark, 0]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.036 + extra;
        ctx.beginPath();
        for (let x = -reachX - 0.1; x <= reachX + 0.12; x += 0.03) ctx.lineTo(x, branchY(k, x));
        ctx.stroke();
      }
    }

    const perches = Math.ceil(reachX / PERCH_GAP) + 2;
    for (let k = -lines; k <= lines; k++) {
      for (let i = -perches; i <= perches; i++) {
        const random = place(3, k, i);
        const [sizePick, facePick, dx, colorPick, eyePick, offsetPick] = Array.from({ length: 6 }, random);
        const small = sizePick < 0.24;
        const s = (small ? 0.13 : 0.225 + sizePick * 0.05) * animalSize;
        const x = (i + shiftX + (k & 1) * 0.5 + (dx - 0.5) * 0.3) * PERCH_GAP;
        const y = branchY(k, x);
        const reach = s * 1.7;
        if (Math.abs(x) > reachX + reach || Math.abs(y) > reachY + reach) continue;
        const facing = facePick < 0.5 ? 1 : -1;
        const tilt = Math.atan2(branchY(k, x + 0.05) - branchY(k, x - 0.05), 0.1);
        const own = leafColors[Math.floor(colorPick * leafColors.length)];
        const toLocal = () => {
          ctx.translate(x, y);
          ctx.rotate(tilt);
          ctx.scale(facing * s, s);
          ctx.translate(0, -0.8);
        };
        ctx.save();
        toLocal();
        traceAnimal(ctx);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = bg;
        ctx.lineWidth = 0.02 / s + 0.1;
        ctx.stroke();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 0.1;
        ctx.stroke();
        ctx.restore();

        ctx.save();
        toLocal();
        traceAnimal(ctx);
        ctx.restore();
        ctx.save();
        ctx.clip();
        const swap = (index: number) => {
          const swapped = leafColors[(index + 1) % leafColors.length];
          return blend < 0.5 ? lerpColor(own, swapped, blend * 2) : lerpColor(swapped, leafColors[index], blend * 2 - 1);
        };
        const skin = lerpColor(own, bg, 0.14 + 0.86 * blend ** 2.2);
        ctx.fillStyle = skin;
        ctx.fillRect(x - reach * 1.2, y - reach * 1.4, reach * 2.4, reach * 2.6);
        // The same leaves, moved a little, so the skin nearly matches what is behind it.
        const moveX = 0.06 + offsetPick * 0.08;
        const moveY = 0.08;
        ctx.translate(moveX, moveY);
        for (const leaf of leaves) {
          if (Math.hypot(leaf.x + moveX - x, leaf.y + moveY - y + s * 0.5) > reach + leaf.length * 0.5) continue;
          const fill = swap(leaf.fill);
          drawLeaf(ctx, leaf, fill, contrastingColor(fill, [swap(leaf.mark), lerpColor(fill, bg, 0.6), bg], 1.3), skin);
        }
        ctx.restore();

        ctx.save();
        toLocal();
        drawFace(ctx, own, contrastingColor(own, [leafColors[Math.floor(eyePick * leafColors.length)], bg], 1.4), ink, bg);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
