import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_SHOCK_COUNT = 9;
const MAX_SHOCK_PATHS = MAX_SHOCK_COUNT * 2;
const MAX_POINTS_PER_PATH = 40;
const RANDOM_POOL_SIZE = 256;

interface Point {
  x: number;
  y: number;
}

type ShockCause = 'wedge-tip' | 'body-nose' | 'nozzle-exit';

interface ShockPath {
  points: Point[];
  cause: ShockCause;
  causeAnchor: Point;
}

interface ShockScene {
  bodyPolygons: Point[][];
  shockPaths: ShockPath[];
  cellPolygons: Point[][];
  cause: ShockCause;
  causeAnchor: Point;
  requestedShockCount: number;
  cellCount: number;
}

interface PairedPath {
  bright: Point[];
  dark: Point[];
}

const BODY_TYPES = [
  { value: 0, label: 'Wedge' },
  { value: 1, label: 'Blunt Body' },
  { value: 2, label: 'Nozzle' },
];

const paramDefs: ParamDef[] = [
  {
    key: 'bodyType',
    label: 'Flow Body',
    type: 'select',
    options: BODY_TYPES,
    defaultValue: 2,
  },
  {
    key: 'coneAngle',
    label: 'Cone Angle',
    type: 'slider',
    min: 12,
    max: 42,
    step: 1,
    defaultValue: 24,
  },
  {
    key: 'shockCount',
    label: 'Shock Count',
    type: 'slider',
    min: 3,
    max: MAX_SHOCK_COUNT,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'contrast',
    label: 'Density Contrast',
    type: 'slider',
    min: 0.25,
    max: 1,
    step: 0.05,
    defaultValue: 0.75,
  },
  {
    key: 'bandThickness',
    label: 'Band Thickness',
    type: 'slider',
    min: 0.7,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam({ label: 'Shock Granularity' }),
];

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

export interface SchlierenRenderMetrics {
  sceneMinDim: number;
  sceneScale: number;
  lineWidth: number;
}

/** Finite, center-rooted apparatus metrics shared by geometry and paint. */
export function getSchlierenRenderMetrics(
  width: number,
  height: number,
  granularity: number,
  bandThickness = 2,
): SchlierenRenderMetrics {
  const safeGranularity = Math.max(0.2, granularity);
  const sceneMinDim = Math.min(width, height) / safeGranularity;
  return {
    sceneMinDim,
    sceneScale: sceneMinDim * 0.92,
    lineWidth: Math.max(
      0.55,
      Math.min(12, bandThickness * (sceneMinDim / 400)),
    ),
  };
}

function sampleQuadratic(a: Point, control: Point, b: Point, count: number): Point[] {
  const samples = clampInt(count, 3, MAX_POINTS_PER_PATH);
  const points: Point[] = [];
  for (let i = 0; i < samples; i++) {
    const t = i / (samples - 1);
    const u = 1 - t;
    points.push({
      x: u * u * a.x + 2 * u * t * control.x + t * t * b.x,
      y: u * u * a.y + 2 * u * t * control.y + t * t * b.y,
    });
  }
  return points;
}

function sampleBow(
  noseX: number,
  halfHeight: number,
  standoff: number,
  curvature: number,
): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < MAX_POINTS_PER_PATH; i++) {
    const v = i / (MAX_POINTS_PER_PATH - 1) * 2 - 1;
    points.push({
      x: noseX - standoff + curvature * Math.pow(Math.abs(v), 1.7),
      y: v * halfHeight,
    });
  }
  return points;
}

function transformPoint(
  p: Point,
  cx: number,
  cy: number,
  scale: number,
  rotation: number,
): Point {
  const x = p.x * scale;
  const y = p.y * scale;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return { x: cx + x * cos - y * sin, y: cy + x * sin + y * cos };
}

function transformPoints(
  points: readonly Point[],
  cx: number,
  cy: number,
  scale: number,
  rotation: number,
): Point[] {
  return points.map((point) => transformPoint(point, cx, cy, scale, rotation));
}

/** Offset a shock front to opposite sides of its local normal. */
function makePairedPath(points: readonly Point[], separation: number): PairedPath {
  const bright: Point[] = [];
  const dark: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    const previous = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dx = next.x - previous.x;
    const dy = next.y - previous.y;
    const length = Math.max(1e-6, Math.hypot(dx, dy));
    const nx = -dy / length;
    const ny = dx / length;
    const offset = separation * 0.5;
    bright.push({ x: points[i].x + nx * offset, y: points[i].y + ny * offset });
    dark.push({ x: points[i].x - nx * offset, y: points[i].y - ny * offset });
  }
  return { bright, dark };
}

function buildShockScene(
  width: number,
  height: number,
  requestedBodyType: number,
  coneAngleDegrees: number,
  requestedShockCount: number,
  granularity: number,
  randomValues: ArrayLike<number>,
): ShockScene {
  const bodyType = clampInt(requestedBodyType, 0, 2);
  const shockCount = clampInt(requestedShockCount, 1, MAX_SHOCK_COUNT);
  const coneAngle = Math.max(12, Math.min(42, coneAngleDegrees)) * (Math.PI / 180);
  const { sceneMinDim, sceneScale } = getSchlierenRenderMetrics(
    width,
    height,
    granularity,
  );
  const cx = width / 2;
  const cy = height / 2 + ((randomValues[1] ?? 0.5) - 0.5) * sceneMinDim * 0.035;
  // Every local coordinate is transformed around the canvas centre. Changing
  // granularity can shrink or expand the apparatus, never pin it to (0, 0).
  const rotation = ((randomValues[0] ?? 0.5) - 0.5) * 0.14;

  let cause: ShockCause;
  let localAnchor: Point;
  const localBodies: Point[][] = [];
  const localShocks: ShockPath[] = [];
  const localCells: Point[][] = [];

  if (bodyType === 0) {
    cause = 'wedge-tip';
    localAnchor = { x: -0.19, y: 0 };
    const bodyLength = 0.48;
    const bodyHalfHeight = Math.max(0.07, Math.min(0.2, Math.tan(coneAngle * 0.5) * bodyLength));
    localBodies.push([
      localAnchor,
      { x: localAnchor.x + bodyLength, y: -bodyHalfHeight },
      { x: localAnchor.x + bodyLength, y: bodyHalfHeight },
    ]);

    // One detached bow and then alternating attached/reflected oblique fronts.
    // All metadata remains tied to the wedge tip even when a reflected front
    // begins on a shoulder of the solid body.
    localShocks.push({
      points: sampleBow(localAnchor.x, 0.38, 0.12, 0.14),
      cause,
      causeAnchor: localAnchor,
    });
    for (let i = 1; i < shockCount; i++) {
      const side = i % 2 === 1 ? -1 : 1;
      const sourceFraction = Math.min(0.72, (i - 1) / Math.max(2, shockCount - 1) * 0.62);
      const start = {
        x: localAnchor.x + bodyLength * sourceFraction,
        y: side * bodyHalfHeight * sourceFraction,
      };
      const angleJitter = ((randomValues[12 + i] ?? 0.5) - 0.5) * 0.08;
      const shockAngle = coneAngle * 0.65 + 0.28 + angleJitter;
      const reach = 0.65 - sourceFraction * 0.18;
      const end = {
        x: Math.min(0.48, start.x + reach),
        y: Math.max(-0.46, Math.min(0.46, start.y + side * Math.tan(shockAngle) * reach)),
      };
      const control = {
        x: start.x + reach * 0.52,
        y: (start.y + end.y) * 0.5 + side * (0.025 + i * 0.004),
      };
      localShocks.push({
        points: sampleQuadratic(start, control, end, 18),
        cause,
        causeAnchor: localAnchor,
      });
    }
  } else if (bodyType === 1) {
    cause = 'body-nose';
    localAnchor = { x: -0.17, y: 0 };
    const bodyRadius = 0.16 + Math.sin(coneAngle) * 0.035;
    const body: Point[] = [];
    // Rounded nose followed by a short solid afterbody. Its silhouette remains
    // visibly causal underneath the nested bow-shock arcs.
    for (let i = 0; i <= 18; i++) {
      const angle = Math.PI * 0.5 + (i / 18) * Math.PI;
      body.push({
        x: localAnchor.x + bodyRadius + Math.cos(angle) * bodyRadius,
        y: Math.sin(angle) * bodyRadius,
      });
    }
    body.push({ x: 0.31, y: -bodyRadius });
    body.push({ x: 0.31, y: bodyRadius });
    localBodies.push(body);

    for (let i = 0; i < shockCount; i++) {
      const spread = i / Math.max(1, shockCount - 1);
      const standoff = 0.075 + i * 0.038;
      const halfHeight = 0.29 + spread * 0.17;
      const curveJitter = ((randomValues[40 + i] ?? 0.5) - 0.5) * 0.018;
      localShocks.push({
        points: sampleBow(localAnchor.x, halfHeight, standoff, 0.13 + spread * 0.06 + curveJitter),
        cause,
        causeAnchor: localAnchor,
      });
    }
  } else {
    cause = 'nozzle-exit';
    localAnchor = { x: -0.22, y: 0 };
    const throatHalf = 0.055;
    const inletHalf = 0.2;
    const lipHalf = 0.13 + Math.sin(coneAngle) * 0.035;
    // Two filled walls leave a converging-diverging channel between them. The
    // exit lips are a recognizable solid cause for the downstream diamonds.
    localBodies.push([
      { x: -0.5, y: -0.33 },
      { x: localAnchor.x + 0.02, y: -0.33 },
      { x: localAnchor.x + 0.02, y: -lipHalf },
      { x: -0.31, y: -throatHalf },
      { x: -0.5, y: -inletHalf },
    ]);
    localBodies.push([
      { x: -0.5, y: 0.33 },
      { x: localAnchor.x + 0.02, y: 0.33 },
      { x: localAnchor.x + 0.02, y: lipHalf },
      { x: -0.31, y: throatHalf },
      { x: -0.5, y: inletHalf },
    ]);

    const availableLength = 0.74;
    const cellLength = Math.min(0.2, availableLength / shockCount);
    const halfAngle = coneAngle * 0.5;
    for (let cell = 0; cell < shockCount; cell++) {
      const x0 = localAnchor.x + cell * cellLength;
      const x1 = x0 + cellLength;
      const xm = (x0 + x1) * 0.5;
      const jitter = ((randomValues[80 + cell] ?? 0.5) - 0.5) * cellLength * 0.12;
      const amp = Math.max(0.025, Math.min(0.13, cellLength * (0.62 + Math.tan(halfAngle)))) *
        (1 - cell * 0.025);
      const top = [
        { x: x0, y: 0 },
        { x: xm + jitter, y: -amp },
        { x: x1, y: 0 },
      ];
      const bottom = [
        { x: x0, y: 0 },
        { x: xm + jitter, y: amp },
        { x: x1, y: 0 },
      ];
      localShocks.push({ points: top, cause, causeAnchor: localAnchor });
      localShocks.push({ points: bottom, cause, causeAnchor: localAnchor });
      localCells.push([
        { x: x0, y: 0 },
        { x: xm + jitter, y: -amp },
        { x: x1, y: 0 },
        { x: xm + jitter, y: amp },
      ]);
    }
  }

  const anchor = transformPoint(localAnchor, cx, cy, sceneScale, rotation);
  const shockPaths = localShocks.slice(0, MAX_SHOCK_PATHS).map((path) => ({
    points: transformPoints(path.points, cx, cy, sceneScale, rotation),
    cause: path.cause,
    causeAnchor: anchor,
  }));

  return {
    bodyPolygons: localBodies.map((body) => transformPoints(body, cx, cy, sceneScale, rotation)),
    shockPaths,
    cellPolygons: localCells.map((cell) => transformPoints(cell, cx, cy, sceneScale, rotation)),
    cause,
    causeAnchor: anchor,
    requestedShockCount: shockCount,
    cellCount: bodyType === 2 ? shockCount : 0,
  };
}

function tracePolyline(ctx: CanvasRenderingContext2D, points: readonly Point[]): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
}

function tracePolygon(ctx: CanvasRenderingContext2D, points: readonly Point[]): void {
  tracePolyline(ctx, points);
  ctx.closePath();
}

/** Geometry seam for direct-import invariants; it is not registry state. */
export const __schlierenShockCellsTestHooks = {
  limits: {
    maxShockCount: MAX_SHOCK_COUNT,
    maxShockPaths: MAX_SHOCK_PATHS,
    maxPointsPerPath: MAX_POINTS_PER_PATH,
  },
  buildShockScene,
  makePairedPath,
  getRenderMetrics: getSchlierenRenderMetrics,
};

/**
 * Schlieren Shock Cells — solid wedges, blunt bodies, or a nozzle provide a
 * visible cause for crisp paired density-gradient fronts and Mach diamonds.
 */
// scheme-mode: semantic — body and paired bright/dark density bands derive from bg + fg pool
export const schlierenShockCells: PatternGenerator = {
  name: 'schlieren-shock-cells',
  displayName: 'Schlieren Shock Cells',
  description:
    'A solid wedge, blunt body, or nozzle visibly drives paired light-dark shock fronts, curved bow shocks, and bounded trains of axial Mach-diamond cells.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const bodyType = clampInt(getParam(options, paramDefs, 'bodyType'), 0, 2);
    const coneAngle = getParam(options, paramDefs, 'coneAngle');
    const shockCount = clampInt(
      getParam(options, paramDefs, 'shockCount'),
      1,
      MAX_SHOCK_COUNT,
    );
    const contrast = getParam(options, paramDefs, 'contrast');
    const bandThickness = getParam(options, paramDefs, 'bandThickness');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Pre-sampled in full before bodyType chooses a geometry branch. Neither a
    // select change nor an offscreen path can shift subsequent random draws.
    const randomValues = new Float64Array(RANDOM_POOL_SIZE);
    for (let i = 0; i < randomValues.length; i++) randomValues[i] = rand();

    const scene = buildShockScene(
      width,
      height,
      bodyType,
      coneAngle,
      shockCount,
      granularity,
      randomValues,
    );
    const bodyColor = lerpColor(bg, fgColors[0], 0.78);
    const bodyEdge = lighten(fgColors[0], 0.28);

    // A faint fill inside each nozzle cell helps the alternating compression /
    // expansion regions read as diamonds, while the paired bands remain the
    // actual shock boundaries.
    for (let i = 0; i < scene.cellPolygons.length; i++) {
      tracePolygon(ctx, scene.cellPolygons[i]);
      ctx.fillStyle = lerpColor(bg, fgColors[i % fgColors.length], 0.22 + contrast * 0.14);
      ctx.fill();
    }

    // Density fronts first, solid body last. The silhouette then occludes any
    // band that geometrically passes behind it, reinforcing physical causality.
    const { lineWidth } = getSchlierenRenderMetrics(
      width,
      height,
      granularity,
      bandThickness,
    );
    const separation = lineWidth * (1.1 + contrast * 1.25);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < scene.shockPaths.length; i++) {
      const path = scene.shockPaths[i];
      const pair = makePairedPath(path.points, separation);
      const primary = fgColors[i % fgColors.length];
      const partner = fgColors[(i + 1) % fgColors.length];
      const brightColor = lighten(primary, 0.18 + contrast * 0.48);
      const darkColor = darken(partner, 0.78 - contrast * 0.43);

      // Low-alpha central density ridge makes the normal offset legible without
      // turning the pair into a generic glow ribbon (no blur or shadow is used).
      tracePolyline(ctx, path.points);
      ctx.strokeStyle = lerpColor(bg, primary, 0.35 + contrast * 0.22);
      ctx.globalAlpha = 0.35 + contrast * 0.2;
      ctx.lineWidth = lineWidth * 2.15;
      ctx.stroke();

      tracePolyline(ctx, pair.dark);
      ctx.strokeStyle = darkColor;
      ctx.globalAlpha = 0.55 + contrast * 0.4;
      ctx.lineWidth = lineWidth * (0.9 + contrast * 0.35);
      ctx.stroke();

      tracePolyline(ctx, pair.bright);
      ctx.strokeStyle = brightColor;
      ctx.globalAlpha = 0.62 + contrast * 0.35;
      ctx.lineWidth = lineWidth * (0.8 + contrast * 0.3);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    for (let i = 0; i < scene.bodyPolygons.length; i++) {
      tracePolygon(ctx, scene.bodyPolygons[i]);
      ctx.fillStyle = i % 2 === 0 ? bodyColor : lerpColor(bg, fgColors[(i + 1) % fgColors.length], 0.72);
      ctx.fill();
      ctx.strokeStyle = bodyEdge;
      ctx.lineWidth = Math.max(0.7, lineWidth * 0.8);
      ctx.stroke();
    }

    // The nozzle lip / wedge tip / body nose is a small high-contrast anchor
    // shared by the front metadata and the painted silhouette.
    ctx.beginPath();
    ctx.arc(scene.causeAnchor.x, scene.causeAnchor.y, Math.max(1.2, lineWidth * 1.1), 0, Math.PI * 2);
    ctx.fillStyle = lighten(fgColors[0], 0.42);
    ctx.fill();
  },
};
