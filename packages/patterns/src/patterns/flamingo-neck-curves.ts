import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'neckCurve', label: 'Neck Curve', min: 0.4, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flockDepth', label: 'Flock Depth', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of a standing bird, as a share of the canvas's short side. */
const HEIGHT = 0.64;
const GAP = 0.017;
type Ctx = CanvasRenderingContext2D;
type Pose = 'tall' | 'heart' | 'tucked' | 'feeding';

interface Plumage {
  body: string;
  wing: string;
  leg: string;
  beak: string;
  tip: string;
  gap: string;
}

/** Neck lines from the chest to the head, for a bird of height 1 that faces right. Feet stand at y = 0. */
function neckLine(pose: Pose, curve: number): [number, number][] {
  switch (pose) {
    case 'tall':
      return [
        [0.05, -0.62],
        [0.15 + 0.05 * curve, -0.63],
        [0.17 + 0.08 * curve, -0.725],
        [0.15, -0.81],
        [0.125 - 0.06 * curve, -0.89],
        [0.13 - 0.03 * curve, -0.975],
        [0.19, -1.0],
        [0.235, -0.965],
      ];
    case 'heart':
      return [
        [0.06, -0.6],
        [0.18, -0.6],
        [0.235, -0.665],
        [0.15 - 0.01 * curve, -0.775],
        [0.08 - 0.06 * curve, -0.88],
        [0.08 - 0.045 * curve, -0.98],
        [0.145, -1.01 - 0.02 * curve],
        [0.21, -0.955],
      ];
    case 'tucked':
      return [
        [0.05, -0.62],
        [0.17, -0.65],
        [0.19 + 0.03 * curve, -0.76],
        [0.11, -0.83 - 0.05 * curve],
        [0.0, -0.82 - 0.03 * curve],
        [-0.07, -0.755],
      ];
    case 'feeding':
      return [
        [0.05, -0.62],
        [0.16, -0.68 - 0.05 * curve],
        [0.27 + 0.04 * curve, -0.65 - 0.03 * curve],
        [0.33 + 0.04 * curve, -0.5],
        [0.31, -0.33],
        [0.27 - 0.02 * curve, -0.2],
        [0.285, -0.11],
      ];
  }
}

/** A smooth line through `points`, sampled densely. */
function smooth(points: readonly [number, number][]): Point[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const result: Point[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    for (let s = 0; s < 10; s++) {
      const t = s / 10;
      const spline = (axis: 0 | 1) => {
        const [a, b, c, d] = [at(i - 1)[axis], at(i)[axis], at(i + 1)[axis], at(i + 2)[axis]];
        return 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
      };
      result.push({ x: spline(0), y: spline(1) });
    }
  }
  const [x, y] = at(points.length - 1);
  return [...result, { x, y }];
}

/** A ribbon along `line` that narrows from `from` to `to`. */
function traceTaper(ctx: Ctx, line: readonly Point[], from: number, to: number) {
  const last = line.length - 1;
  const rim = (i: number, side: number): [number, number] => {
    const before = line[Math.max(0, i - 1)];
    const after = line[Math.min(last, i + 1)];
    const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    const half = ((from + (to - from) * Math.min(1, (i / last) * 1.5)) / 2) * side;
    return [line[i].x - ((after.y - before.y) / length) * half, line[i].y + ((after.x - before.x) / length) * half];
  };
  ctx.beginPath();
  ctx.moveTo(...rim(0, 1));
  for (let i = 1; i <= last; i++) ctx.lineTo(...rim(i, 1));
  for (let i = last; i >= 0; i--) ctx.lineTo(...rim(i, -1));
  ctx.closePath();
}

function cutOut(ctx: Ctx, fill: string, gap: string, width = GAP) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawLegs(ctx: Ctx, look: Plumage, raised: boolean, stride: number) {
  const legs: [number, number][][] = [
    [[0.03, -0.55], [0.035 + stride * 0.4, -0.28], [0.03 + stride, 0]],
    raised ? [[-0.03, -0.55], [0.085, -0.4], [-0.06, -0.33]] : [[-0.03, -0.55], [-0.035, -0.28], [-0.045, 0]],
  ];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, extra] of [[look.gap, GAP], [look.leg, 0]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.02 + extra;
    ctx.beginPath();
    for (const [hip, knee, foot] of legs) {
      ctx.moveTo(...hip);
      ctx.lineTo(...knee);
      ctx.lineTo(...foot);
    }
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [, [x, y]] of legs) {
      ctx.moveTo(x + 0.017 + extra / 2, y);
      ctx.arc(x, y, 0.017 + extra / 2, 0, TAU);
    }
    ctx.fill();
  }
}

function traceBody(ctx: Ctx) {
  ctx.beginPath();
  ctx.moveTo(0.165, -0.655);
  ctx.bezierCurveTo(0.17, -0.55, 0.08, -0.49, -0.03, -0.492);
  ctx.bezierCurveTo(-0.13, -0.494, -0.24, -0.52, -0.35, -0.485);
  ctx.bezierCurveTo(-0.31, -0.6, -0.19, -0.745, -0.01, -0.755);
  ctx.bezierCurveTo(0.1, -0.76, 0.163, -0.73, 0.165, -0.655);
  ctx.closePath();
}

/** Folded wing with long feathers at the back. */
function drawWing(ctx: Ctx, look: Plumage) {
  ctx.beginPath();
  ctx.moveTo(0.075, -0.665);
  ctx.bezierCurveTo(0.075, -0.59, -0.01, -0.55, -0.1, -0.555);
  ctx.quadraticCurveTo(-0.12, -0.535, -0.165, -0.54);
  ctx.quadraticCurveTo(-0.19, -0.515, -0.25, -0.52);
  ctx.quadraticCurveTo(-0.29, -0.495, -0.345, -0.49);
  ctx.bezierCurveTo(-0.28, -0.6, -0.16, -0.725, -0.03, -0.73);
  ctx.bezierCurveTo(0.03, -0.735, 0.075, -0.715, 0.075, -0.665);
  ctx.closePath();
  ctx.fillStyle = look.wing;
  ctx.fill();
  ctx.strokeStyle = look.gap;
  ctx.lineWidth = 0.0085;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [x, y, dx, dy] of [[-0.105, -0.56, 0.09, -0.07], [-0.17, -0.545, 0.1, -0.09], [-0.25, -0.525, 0.12, -0.105]]) {
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + dx * 0.4, y + dy * 0.75, x + dx, y + dy);
  }
  ctx.stroke();
}

/** Small head with the bent beak. `angle` 0 looks to the right. */
function drawHead(ctx: Ctx, look: Plumage, x: number, y: number, angle: number, flip: 1 | -1, asleep: boolean) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(0.042 * flip, 0.042);
  const beak = () => {
    ctx.beginPath();
    ctx.moveTo(0.3, -0.86);
    ctx.bezierCurveTo(1.3, -0.95, 2.05, -0.45, 2.16, 0.35);
    ctx.bezierCurveTo(2.24, 0.95, 2.1, 1.5, 1.86, 1.86);
    ctx.bezierCurveTo(1.5, 1.6, 1.3, 1.2, 1.12, 0.92);
    ctx.bezierCurveTo(0.9, 0.7, 0.6, 0.8, 0.2, 0.86);
    ctx.closePath();
  };
  beak();
  cutOut(ctx, look.beak, look.gap, GAP / 0.042);
  ctx.save();
  beak();
  ctx.clip();
  ctx.fillStyle = look.tip;
  ctx.beginPath();
  ctx.moveTo(2.6, -0.35);
  ctx.quadraticCurveTo(1.7, 0.1, 1.05, 0.72);
  ctx.lineTo(1.4, 2.2);
  ctx.lineTo(2.8, 2.2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, TAU);
  ctx.fillStyle = look.body;
  ctx.fill();
  ctx.fillStyle = look.tip;
  ctx.strokeStyle = look.tip;
  ctx.lineWidth = 0.22;
  ctx.beginPath();
  if (asleep) {
    ctx.arc(0.28, -0.3, 0.26, 0.1 * Math.PI, 0.9 * Math.PI);
    ctx.stroke();
  } else {
    ctx.arc(0.3, -0.22, 0.22, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawFlamingo(ctx: Ctx, pose: Pose, curve: number, look: Plumage, random: Rand) {
  const [legPick, stridePick] = [random(), random()];
  drawLegs(ctx, look, pose === 'tucked' || legPick < 0.35, stridePick * 0.05);
  const line = smooth(neckLine(pose, curve));
  const { x, y } = line[line.length - 1];
  const asleep = pose === 'tucked';
  // One gap around body and neck together, so the neck grows out of the chest.
  const parts = [() => traceTaper(ctx, line, 0.086, 0.056), () => traceBody(ctx)];
  ctx.lineJoin = 'round';
  ctx.strokeStyle = look.gap;
  ctx.lineWidth = GAP;
  for (const part of parts) {
    part();
    ctx.stroke();
  }
  ctx.fillStyle = look.body;
  for (const part of parts) {
    part();
    ctx.fill();
  }
  if (!asleep) drawWing(ctx, look);
  drawHead(ctx, look, x, y, asleep ? -0.35 : pose === 'feeding' ? 1.15 : pose === 'heart' ? 0.12 : 0, asleep ? -1 : 1, asleep);
  if (asleep) drawWing(ctx, look);
}

/** Grey fluffy chick, about a third as tall as its parents. */
function drawChick(ctx: Ctx, look: Plumage) {
  ctx.strokeStyle = look.leg;
  ctx.lineWidth = 0.017;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.02, -0.14);
  ctx.lineTo(-0.025, 0);
  ctx.moveTo(0.02, -0.14);
  ctx.lineTo(0.025, 0);
  ctx.stroke();
  traceTaper(ctx, smooth([[0.03, -0.18], [0.09, -0.21], [0.07, -0.28], [0.09, -0.32]]), 0.06, 0.045);
  cutOut(ctx, look.body, look.gap);
  ctx.save();
  ctx.scale(0.8, 0.8);
  drawHead(ctx, look, 0.12, -0.4, -0.1, 1, false);
  ctx.restore();
  ctx.beginPath();
  ctx.moveTo(0.09, -0.19);
  ctx.bezierCurveTo(0.09, -0.11, -0.05, -0.09, -0.13, -0.17);
  ctx.bezierCurveTo(-0.1, -0.25, 0.09, -0.29, 0.09, -0.19);
  ctx.closePath();
  cutOut(ctx, look.body, look.gap);
}

// scheme-mode: semantic — the pinkest foreground colours for birds, the bluest for water, bg sky and gaps
export const flamingoNeckCurves: PatternGenerator = {
  name: 'flamingo-neck-curves',
  displayName: 'Flamingo Neck Curves',
  description:
    'A dense flock of flamingos wading in shallow water: S-shaped necks, bent beaks and thin legs in one rhythm, some asleep, some feeding, some pairs forming a heart. Tropical birds.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const neckCurve = getParam(options, paramDefs, 'neckCurve');
    const flockDepth = getParam(options, paramDefs, 'flockDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const pink = nearestHue(pool, 356);
    const second = nearestHue(withoutColor(pool, pink), 8);
    const rest = pool.filter((color) => color !== pink && color !== second);
    const blue = nearestHue(rest.length > 0 ? rest : pool, 205);
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const water = lerpColor(bg, blue, 0.26);
    const sunColor = nearestHue(rest.length > 1 ? withoutColor(rest, blue) : rest.length > 0 ? rest : pool, 42);

    const { width, height } = enterVisibleFrame(ctx, options);
    const marginX = ((oversample - 1) * width) / 2;
    const marginY = ((oversample - 1) * height) / 2;
    const unit = Math.min(width, height) / granularity;
    const size = HEIGHT * unit * birdSize;
    const crowns = height * (1.04 - flockDepth) - size * 0.14;
    const shore = crowns + size * 0.72;

    // Low sun behind the flock.
    const setting = place(0);
    const sunX = width * (0.24 + setting() * 0.52);
    const sunR = Math.min(width, height) * (0.24 + setting() * 0.06);
    ctx.fillStyle = lerpColor(bg, sunColor, 0.62);
    ctx.beginPath();
    ctx.arc(sunX, shore - sunR * 0.35, sunR, 0, TAU);
    ctx.fill();
    ctx.fillStyle = water;
    ctx.fillRect(-marginX, shore, width + marginX * 2, height + marginY - shore);

    const plumageOf = (random: Rand, depth: number, gap: string): Plumage => {
      const pick = random();
      const fade = (color: string) => lerpColor(color, lerpColor(bg, water, 0.5), depth);
      const body = pick < 0.62 ? pink : second;
      const wing = contrastingColor(body, [body === pink ? second : pink, lerpColor(body, bg, 0.45)], 1.15);
      const beak = contrastingColor(body, [bg, lerpColor(body, bg, 0.7)], 1.2);
      return { body: fade(body), wing: fade(wing), leg: fade(body), beak: fade(beak), tip: fade(contrastingColor(beak, [ink, body])), gap };
    };

    let base = crowns + size;
    for (let row = 0; base - size * 1.5 < height + marginY; row++) {
      const rowRandom = place(1, row);
      const offset = rowRandom();
      // Birds further back are paler and smaller.
      const near = Math.min(1, (base - crowns - size) / Math.max(1, height - crowns));
      const depth = 0.6 * (1 - near) ** 1.4;
      const step = 0.86 + 0.42 * near;
      const scale = size * step;
      const cell = 0.56 * unit * step;
      const half = Math.ceil((width / 2 + marginX) / cell) + 1;
      const spots = Array.from({ length: half * 2 + 1 }, (_, i) => i - half).flatMap((col) => {
        const random = place(2, row, col);
        const [kind, posePick, otherPose, faceA, faceB, dx, dy] = Array.from({ length: 7 }, random);
        const x = width / 2 + (col + offset) * cell;
        const pose = (value: number): Pose => (value < 0.6 ? 'tall' : value < 0.82 ? 'tucked' : 'feeding');
        if (kind < 0.26) {
          return [
            { x: x - 0.29 * scale, y: 0, pose: 'heart' as Pose, face: 1, random },
            { x: x + 0.29 * scale, y: 0, pose: 'heart' as Pose, face: -1, random },
          ];
        }
        const birds = [
          { x: x - cell * (0.25 + dx * 0.05), y: dy * 0.05 * unit * step, pose: pose(posePick), face: faceA < 0.68 ? 1 : -1, random },
          { x: x + cell * (0.25 - dx * 0.05), y: (1 - dy) * 0.05 * unit * step, pose: pose(otherPose), face: faceB < 0.68 ? 1 : -1, random },
        ];
        const chick = kind > 0.84 ? [{ x: x + cell * 0.02, y: 0.075 * unit * step, pose: 'chick' as const, face: faceA < 0.5 ? 1 : -1, random }] : [];
        return [...birds, ...chick];
      });
      // Ripples around the feet.
      ctx.strokeStyle = lerpColor(water, contrastingColor(water, [bg, blue], 1.1), 0.8);
      ctx.lineWidth = 0.009 * unit;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const spot of spots) {
        const reach = 0.16 * scale * (spot.pose === 'chick' ? 0.5 : 1);
        ctx.moveTo(spot.x - reach, base + spot.y);
        ctx.lineTo(spot.x + reach * 0.9, base + spot.y);
        ctx.moveTo(spot.x - reach * 0.4, base + spot.y + 0.022 * unit);
        ctx.lineTo(spot.x + reach * 1.3, base + spot.y + 0.022 * unit);
      }
      ctx.stroke();
      for (const spot of spots.sort((a, b) => a.y - b.y)) {
        ctx.save();
        ctx.translate(spot.x, base + spot.y);
        ctx.scale(spot.face * scale, scale);
        const look = plumageOf(spot.random, depth, bg);
        if (spot.pose === 'chick') drawChick(ctx, { ...look, body: lerpColor(blue, bg, 0.35 + depth * 0.5) });
        else drawFlamingo(ctx, spot.pose, neckCurve, look, spot.random);
        ctx.restore();
      }
      base += 0.225 * unit * step;
    }
    ctx.restore();
  },
};
