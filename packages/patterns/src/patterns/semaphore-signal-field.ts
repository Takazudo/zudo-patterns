import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'select',
    key: 'poseSet',
    label: 'Pose Vocabulary',
    options: [
      { value: 0, label: 'Harbor Signals' },
      { value: 1, label: 'Diagonal Signals' },
      { value: 2, label: 'Full Codebook' },
    ],
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'iconScale',
    label: 'Signal Scale',
    min: 0.48,
    max: 0.86,
    step: 0.02,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'density',
    label: 'Field Density',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'flagRatio',
    label: 'Flag Ratio',
    min: 0.18,
    max: 0.38,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'armWidth',
    label: 'Arm Width',
    min: 0.06,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    type: 'slider',
    key: 'rotationJitter',
    label: 'Whole-Signal Jitter',
    min: 0,
    max: 0.14,
    step: 0.01,
    defaultValue: 0.045,
  },
  granularityParam(),
];

type Pose = readonly [firstArmStep: number, secondArmStep: number];

// Angles are eighth-turn codes, not arbitrary random directions. Every pair has
// a separation of at least 90 degrees and no pair contains coincident arms.
const HARBOR_POSES: readonly Pose[] = [
  [5, 7],
  [6, 0],
  [7, 1],
  [0, 2],
  [1, 3],
  [2, 4],
];

const DIAGONAL_POSES: readonly Pose[] = [
  [4, 7],
  [5, 0],
  [6, 1],
  [7, 2],
  [0, 3],
  [1, 4],
];

const FULL_POSES: readonly Pose[] = [
  [4, 6],
  [5, 7],
  [6, 0],
  [7, 1],
  [0, 2],
  [1, 3],
  [2, 4],
  [3, 5],
  [4, 7],
  [5, 0],
  [6, 1],
  [7, 2],
];

const POSE_SETS: readonly (readonly Pose[])[] = [
  HARBOR_POSES,
  DIAGONAL_POSES,
  FULL_POSES,
];
const EIGHTH_TURN = Math.PI / 4;
const LEGACY_MAX_FIELD_AXIS = 15;
const MAX_DENSITY = 10;
const MAX_GRANULARITY = 5;
// Preserve the former granularity=1 spacing exactly. The old softened formula
// evaluated to this constant at identity; only its non-linear granularity fold
// is replaced below.
const IDENTITY_DENSITY_FACTOR = 0.72 + 0.32;
const MAX_FIELD_AXIS = Math.ceil(
  MAX_DENSITY * IDENTITY_DENSITY_FACTOR * MAX_GRANULARITY,
) + 2;

interface Point {
  x: number;
  y: number;
}

export interface SemaphoreFieldMetrics {
  effectiveAcross: number;
  cell: number;
  axisLimit: number;
  cols: number;
  rows: number;
  armLength: number;
  armWidth: number;
  pivotRadius: number;
  bodyWidth: number;
  bodyHeight: number;
  positionJitter: number;
}

/** Resolve the repeated station metrics shared by rendering and parity probes. */
export function getSemaphoreFieldMetrics(
  width: number,
  height: number,
  density: number,
  iconScale: number,
  armWidthRatio: number,
  granularity: number,
): SemaphoreFieldMetrics {
  const safeGranularity = Math.max(Number.EPSILON, granularity);
  const minDim = Math.max(1, Math.min(width, height));
  // Exact linear density is the field counterpart to a center-rooted 1/g
  // scene: a viewport and granularity multiplied by the same factor retain the
  // same cell and station dimensions.
  const effectiveAcross = density * IDENTITY_DENSITY_FACTOR * safeGranularity;
  const cell = minDim / Math.max(Number.EPSILON, effectiveAcross);
  // g=1 retains the former 15-axis cap. The bound rises only far enough to let
  // every legal direct granularity cover its maximum-density field.
  const axisLimit = Math.min(
    MAX_FIELD_AXIS,
    Math.max(
      LEGACY_MAX_FIELD_AXIS,
      Math.ceil(MAX_DENSITY * IDENTITY_DENSITY_FACTOR * safeGranularity) + 2,
    ),
  );
  const cols = Math.min(axisLimit, Math.max(3, Math.ceil(width / cell) + 2));
  const rows = Math.min(axisLimit, Math.max(3, Math.ceil(height / cell) + 2));
  const armLength = Math.max(2.4, cell * 0.4 * iconScale);
  const armWidth = Math.max(1, armLength * armWidthRatio);
  const pivotRadius = Math.max(1.8, armWidth * 1.22);
  const bodyWidth = Math.max(2.4, pivotRadius * 1.45);
  const bodyHeight = Math.max(2.6, pivotRadius * 1.75);

  return {
    effectiveAcross,
    cell,
    axisLimit,
    cols,
    rows,
    armLength,
    armWidth,
    pivotRadius,
    bodyWidth,
    bodyHeight,
    positionJitter: Math.min(cell * 0.055, armLength * 0.08),
  };
}

function pointAlong(cx: number, cy: number, angle: number, distance: number): Point {
  return {
    x: cx + Math.cos(angle) * distance,
    y: cy + Math.sin(angle) * distance,
  };
}

function drawEndpointFlag(
  ctx: CanvasRenderingContext2D,
  endpoint: Point,
  angle: number,
  armLength: number,
  flagRatio: number,
  side: number,
  fill: string,
  outline: string,
  outlineWidth: number,
): void {
  const alongX = Math.cos(angle);
  const alongY = Math.sin(angle);
  const normalX = -alongY * side;
  const normalY = alongX * side;
  const flagLength = armLength * flagRatio;
  const flagDepth = flagLength * 0.7;
  const neckX = endpoint.x - alongX * outlineWidth * 0.25;
  const neckY = endpoint.y - alongY * outlineWidth * 0.25;

  ctx.beginPath();
  ctx.moveTo(neckX, neckY);
  ctx.lineTo(neckX + normalX * flagDepth, neckY + normalY * flagDepth);
  ctx.lineTo(
    neckX - alongX * flagLength + normalX * flagDepth * 0.6,
    neckY - alongY * flagLength + normalY * flagDepth * 0.6,
  );
  ctx.lineTo(neckX - alongX * flagLength * 0.56, neckY - alongY * flagLength * 0.56);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = outline;
  ctx.lineWidth = outlineWidth;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/**
 * Semaphore Signal Field — a finite vocabulary of two-arm flagged stations.
 *
 * Every station selects one pair from an explicit eighth-turn codebook, then
 * receives only a small whole-symbol rotation. The two arms therefore retain
 * their coded separation; endpoint pennants and a substantial pivot prevent
 * the field from reading as clocks, asterisks, or random spokes.
 */
// scheme-mode: semantic — pivot bodies, paired arms, and endpoint flags alternate through the active foreground pool
export const semaphoreSignalField: PatternGenerator = {
  name: 'semaphore-signal-field',
  displayName: 'Semaphore Signal Field',
  description:
    'A centered field of coded semaphore stations, each with one pivot, exactly two discrete-angle arms, and a geometric pennant fixed to each endpoint.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const poseSetIndex = Math.max(
      0,
      Math.min(
        POSE_SETS.length - 1,
        Math.round(getParam(options, paramDefs, 'poseSet')),
      ),
    );
    const iconScale = getParam(options, paramDefs, 'iconScale');
    const density = getParam(options, paramDefs, 'density');
    const flagRatio = getParam(options, paramDefs, 'flagRatio');
    const armWidthRatio = getParam(options, paramDefs, 'armWidth');
    const rotationJitter = getParam(options, paramDefs, 'rotationJitter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const {
      cell,
      cols,
      rows,
      armLength,
      armWidth,
      pivotRadius,
      bodyWidth,
      bodyHeight,
      positionJitter,
    } = getSemaphoreFieldMetrics(
      width,
      height,
      density,
      iconScale,
      armWidthRatio,
      granularity,
    );
    const poses = POSE_SETS[poseSetIndex];

    ctx.lineCap = 'round';

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        // Draws are fixed per station and consumed before any clipping or branch.
        const poseDraw = rand();
        const xJitterDraw = rand();
        const yJitterDraw = rand();
        const rotationDraw = rand();
        const firstFlagSideDraw = rand();
        const secondFlagSideDraw = rand();
        const colorDraw = rand();

        const stagger = row % 2 === 0 ? 0 : cell * 0.34;
        const cx = (
          width / 2
          + (col - (cols - 1) / 2) * cell
          + stagger
          + (xJitterDraw - 0.5) * 2 * positionJitter
        );
        const cy = (
          height / 2
          + (row - (rows - 1) / 2) * cell
          + (yJitterDraw - 0.5) * 2 * positionJitter
        );
        const symbolExtent = Math.max(
          armLength * (1 + flagRatio) + armWidth,
          pivotRadius + bodyHeight,
        );
        if (
          cx < symbolExtent
          || cx > width - symbolExtent
          || cy < symbolExtent
          || cy > height - symbolExtent
        ) continue;

        // The row/column term deliberately repeats codebook entries while the
        // random term changes which repeated subset appears for each seed.
        const poseIndex = (
          row * 3 + col * 5 + Math.floor(poseDraw * Math.max(1, Math.ceil(poses.length / 2)))
        ) % poses.length;
        const pose = poses[poseIndex];
        const wholeRotation = (rotationDraw - 0.5) * 2 * rotationJitter;
        const angles: readonly [number, number] = [
          pose[0] * EIGHTH_TURN + wholeRotation,
          pose[1] * EIGHTH_TURN + wholeRotation,
        ];
        const firstFlagSide = firstFlagSideDraw < 0.5 ? -1 : 1;
        const secondFlagSide = secondFlagSideDraw < 0.5 ? -1 : 1;
        const baseColorIndex = Math.floor(colorDraw * fgColors.length) % fgColors.length;
        const bodyColor = fgColors[baseColorIndex];
        const armColor = fgColors[(baseColorIndex + 1) % fgColors.length];
        const flagColor = fgColors[(baseColorIndex + 2) % fgColors.length];

        // Pass 1: a geometric pedestal and pivot establish one station body.
        ctx.fillStyle = bodyColor;
        ctx.fillRect(cx - bodyWidth / 2, cy + pivotRadius * 0.2, bodyWidth, bodyHeight);
        ctx.beginPath();
        ctx.arc(cx, cy, pivotRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.7, armWidth * 0.32);
        ctx.stroke();

        // Pass 2: exactly two separate arm segments from the pivot to endpoints.
        const endpoints: [Point, Point] = [
          pointAlong(cx, cy, angles[0], armLength),
          pointAlong(cx, cy, angles[1], armLength),
        ];
        ctx.strokeStyle = armColor;
        ctx.lineWidth = armWidth;
        for (let arm = 0; arm < 2; arm++) {
          const inner = pointAlong(cx, cy, angles[arm], pivotRadius * 0.72);
          ctx.beginPath();
          ctx.moveTo(inner.x, inner.y);
          ctx.lineTo(endpoints[arm].x, endpoints[arm].y);
          ctx.stroke();
        }

        // Pass 3: one attached pennant at each endpoint, with bounded side variation.
        drawEndpointFlag(
          ctx,
          endpoints[0],
          angles[0],
          armLength,
          flagRatio,
          firstFlagSide,
          flagColor,
          bodyColor,
          Math.max(0.55, armWidth * 0.3),
        );
        drawEndpointFlag(
          ctx,
          endpoints[1],
          angles[1],
          armLength,
          flagRatio,
          secondFlagSide,
          flagColor,
          bodyColor,
          Math.max(0.55, armWidth * 0.3),
        );
      }
    }
  },
};
