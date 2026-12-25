import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridScale',
    label: 'Housing Scale',
    min: 0.7,
    max: 1.4,
    step: 0.05,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'openRatio',
    label: 'Open Flaps',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.62,
  },
  {
    type: 'slider',
    key: 'flapAngle',
    label: 'Flap Angle',
    min: 18,
    max: 72,
    step: 1,
    defaultValue: 52,
  },
  {
    type: 'slider',
    key: 'segmentComplexity',
    label: 'Segment Complexity',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'bevelDepth',
    label: 'Bevel Depth',
    min: 0.035,
    max: 0.16,
    step: 0.005,
    defaultValue: 0.09,
  },
  granularityParam(),
];

/** The only opening angles a housing can use for a given maximum angle. */
export function splitFlapAngleStates(maxAngle: number): readonly number[] {
  const full = Math.max(0, Math.min(89, maxAngle));
  const half = full * 0.52;
  return [-full, -half, 0, half, full];
}

interface Point {
  x: number;
  y: number;
}

interface PlateGeometry {
  polygon: [Point, Point, Point, Point];
  farLeft: Point;
  farRight: Point;
  projectedHalfHeight: number;
  skew: number;
}

function plateGeometry(
  cx: number,
  hingeY: number,
  halfWidth: number,
  halfHeight: number,
  angleDegrees: number,
  upper: boolean,
  seam: number,
): PlateGeometry {
  const radians = (Math.abs(angleDegrees) * Math.PI) / 180;
  const projectedHalfHeight = Math.max(halfHeight * 0.12, halfHeight * Math.cos(radians));
  const edgeInset = halfWidth * 0.1 * Math.sin(radians);
  const skew = Math.sign(angleDegrees) * halfWidth * 0.055 * Math.sin(radians);
  const nearY = hingeY + (upper ? -seam / 2 : seam / 2);
  const farY = nearY + (upper ? -projectedHalfHeight : projectedHalfHeight);
  const nearLeft = { x: cx - halfWidth, y: nearY };
  const nearRight = { x: cx + halfWidth, y: nearY };
  const farLeft = { x: cx - halfWidth + edgeInset + skew, y: farY };
  const farRight = { x: cx + halfWidth - edgeInset + skew, y: farY };
  return {
    polygon: upper
      ? [farLeft, farRight, nearRight, nearLeft]
      : [nearLeft, nearRight, farRight, farLeft],
    farLeft,
    farRight,
    projectedHalfHeight,
    skew,
  };
}

function traceQuad(ctx: CanvasRenderingContext2D, points: readonly Point[]): void {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
}

type Segment = readonly [number, number, number, number];

// Geometry-only fragment bank. It deliberately resembles split bars and
// machine diagrams rather than a font or a readable alphabet.
const SEGMENTS: readonly Segment[] = [
  [0, -0.82, 0, 0.82],
  [-0.34, -0.72, 0.28, -0.72],
  [-0.38, -0.18, 0.34, 0.18],
  [-0.28, 0.72, 0.34, 0.72],
  [-0.36, -0.68, -0.36, -0.14],
  [0.36, 0.14, 0.36, 0.68],
  [0.3, -0.66, -0.18, -0.08],
  [-0.18, 0.08, 0.3, 0.66],
];

const OPEN_STATE_INDICES = [0, 1, 3, 4] as const;

function halfSegment(
  segment: Segment,
  upper: boolean,
): Segment | null {
  const [x1, y1, x2, y2] = segment;
  const accepts1 = upper ? y1 <= 0 : y1 >= 0;
  const accepts2 = upper ? y2 <= 0 : y2 >= 0;
  if (!accepts1 && !accepts2) return null;
  if (accepts1 && accepts2) return segment;
  const denominator = y2 - y1;
  const t = denominator === 0 ? 0 : -y1 / denominator;
  const ix = x1 + (x2 - x1) * t;
  return accepts1 ? [x1, y1, ix, 0] : [ix, 0, x2, y2];
}

function drawPlateMarks(
  ctx: CanvasRenderingContext2D,
  geometry: PlateGeometry,
  cx: number,
  hingeY: number,
  halfWidth: number,
  halfHeight: number,
  upper: boolean,
  angleDegrees: number,
  complexity: number,
  start: number,
  color: string,
  lineWidth: number,
): void {
  ctx.save();
  traceQuad(ctx, geometry.polygon);
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'butt';

  const count = Math.min(SEGMENTS.length, 2 + Math.round(complexity));
  const cosine = Math.cos((Math.abs(angleDegrees) * Math.PI) / 180);
  for (let i = 0; i < count; i++) {
    const segment = halfSegment(SEGMENTS[(start + i * 3) % SEGMENTS.length], upper);
    if (!segment) continue;
    const [x1, y1, x2, y2] = segment;
    const map = (x: number, y: number): Point => ({
      x: cx + x * halfWidth * 1.25 + geometry.skew * Math.abs(y),
      y: hingeY + y * halfHeight * cosine,
    });
    const a = map(x1, y1);
    const b = map(x2, y2);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();
}

const MAX_GRID_AXIS = 96;

/**
 * Split-Flap Board Mosaic — a mechanical field of beveled housings with
 * separately projected upper/lower plates, exposed recesses and geometric
 * fragments that break across a central hinge.
 */
// scheme-mode: semantic — palette housings and plates with palette-derived recess/underside tones
export const splitFlapBoardMosaic: PatternGenerator = {
  name: 'split-flap-board-mosaic',
  displayName: 'Split-Flap Board Mosaic',
  description:
    'Beveled split-flap housings with discrete plate angles, exposed undersides, center hinges and geometry-only marks fragmented across each seam',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridScale = getParam(options, paramDefs, 'gridScale');
    const openRatio = getParam(options, paramDefs, 'openRatio');
    const flapAngle = getParam(options, paramDefs, 'flapAngle');
    const segmentComplexity = getParam(options, paramDefs, 'segmentComplexity');
    const bevelDepth = getParam(options, paramDefs, 'bevelDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const states = splitFlapAngleStates(flapAngle);

    const minDim = Math.max(1, Math.min(width, height));
    const requestedWidth = (minDim / 7.2) * gridScale / granularity;
    const coverageFloor = Math.max(
      width / (MAX_GRID_AXIS - 4),
      height / ((MAX_GRID_AXIS - 4) * 1.18),
    );
    const cellWidth = Math.max(5, coverageFloor, requestedWidth);
    const cellHeight = cellWidth * 1.18;
    const ox = width / 2 - Math.round(width / 2 / cellWidth) * cellWidth;
    const oy = height / 2 - Math.round(height / 2 / cellHeight) * cellHeight;
    const cols = Math.min(MAX_GRID_AXIS, Math.ceil(width / cellWidth) + 6);
    const rows = Math.min(MAX_GRID_AXIS, Math.ceil(height / cellHeight) + 6);

    for (let row = -3; row < rows - 3; row++) {
      for (let col = -3; col < cols - 3; col++) {
        // Every housing consumes the same pool before any clipping or state branch.
        const stateRoll = rand();
        const secondaryRoll = rand();
        const fragmentRoll = rand();
        const colorRoll = rand();
        const toneRoll = rand();

        const cellX = col * cellWidth + ox;
        const cellY = row * cellHeight + oy;
        if (
          cellX + cellWidth < -cellWidth || cellX > width + cellWidth ||
          cellY + cellHeight < -cellHeight || cellY > height + cellHeight
        ) continue;

        const margin = Math.max(0.8, cellWidth * 0.055);
        const x = cellX + margin / 2;
        const y = cellY + margin / 2;
        const moduleWidth = Math.max(1, cellWidth - margin);
        const moduleHeight = Math.max(1, cellHeight - margin);
        const bevel = Math.max(0.7, Math.min(moduleWidth, moduleHeight) * bevelDepth);
        const radius = Math.min(moduleWidth, moduleHeight) * 0.075;
        const cx = x + moduleWidth / 2;
        const hingeY = y + moduleHeight / 2;

        const colorIndex = Math.floor(colorRoll * fgColors.length);
        const housingBase = fgColors[colorIndex % fgColors.length];
        const plateA = fgColors[(colorIndex + 1) % fgColors.length];
        const plateB = fgColors[(colorIndex + 2) % fgColors.length];
        const housing = toneRoll < 0.5
          ? darken(housingBase, 0.84 + toneRoll * 0.2)
          : lighten(housingBase, (toneRoll - 0.5) * 0.12);

        // Beveled housing and inset recess.
        ctx.fillStyle = withAlpha(darken(housing, 0.25), 0.7);
        ctx.beginPath();
        ctx.roundRect(x + bevel * 0.45, y + bevel * 0.58, moduleWidth, moduleHeight, radius);
        ctx.fill();

        ctx.fillStyle = housing;
        ctx.beginPath();
        ctx.roundRect(x, y, moduleWidth, moduleHeight, radius);
        ctx.fill();

        const ix0 = x + bevel;
        const iy0 = y + bevel;
        const ix1 = x + moduleWidth - bevel;
        const iy1 = y + moduleHeight - bevel;
        ctx.fillStyle = lighten(housing, 0.24);
        traceQuad(ctx, [
          { x, y }, { x: x + moduleWidth, y }, { x: ix1, y: iy0 }, { x: ix0, y: iy0 },
        ]);
        ctx.fill();
        ctx.fillStyle = darken(housing, 0.52);
        traceQuad(ctx, [
          { x: x + moduleWidth, y }, { x: x + moduleWidth, y: y + moduleHeight },
          { x: ix1, y: iy1 }, { x: ix1, y: iy0 },
        ]);
        ctx.fill();
        ctx.fillStyle = darken(housing, 0.42);
        traceQuad(ctx, [
          { x: x + moduleWidth, y: y + moduleHeight }, { x, y: y + moduleHeight },
          { x: ix0, y: iy1 }, { x: ix1, y: iy1 },
        ]);
        ctx.fill();
        ctx.fillStyle = lighten(housing, 0.1);
        traceQuad(ctx, [
          { x, y: y + moduleHeight }, { x, y }, { x: ix0, y: iy0 }, { x: ix0, y: iy1 },
        ]);
        ctx.fill();
        ctx.fillStyle = darken(bg, 0.54);
        ctx.fillRect(ix0, iy0, Math.max(0, ix1 - ix0), Math.max(0, iy1 - iy0));

        const isOpen = stateRoll < openRatio;
        // Select only non-zero entries when this housing is classified open;
        // the zero state is reserved for the explicit closed branch.
        const openIndex = OPEN_STATE_INDICES[
          Math.floor(secondaryRoll * OPEN_STATE_INDICES.length)
        ];
        const upperAngle = isOpen ? states[openIndex] : states[2];
        const lowerIndex = 4 - openIndex;
        const lowerAngle = isOpen ? states[lowerIndex] : states[2];
        const seam = Math.max(0.8, bevel * 0.2);
        const plateHalfWidth = Math.max(0.5, (ix1 - ix0) / 2 - bevel * 0.12);
        const plateHalfHeight = Math.max(0.5, (iy1 - iy0) / 2 - seam * 0.6);
        const upper = plateGeometry(
          cx,
          hingeY,
          plateHalfWidth,
          plateHalfHeight,
          upperAngle,
          true,
          seam,
        );
        const lower = plateGeometry(
          cx,
          hingeY,
          plateHalfWidth,
          plateHalfHeight,
          lowerAngle,
          false,
          seam,
        );

        // Exposed underside/recess faces appear only through geometric projection.
        if (Math.abs(upperAngle) > 0.001) {
          ctx.fillStyle = darken(plateB, 0.46);
          traceQuad(ctx, [
            { x: ix0, y: iy0 }, { x: ix1, y: iy0 }, upper.farRight, upper.farLeft,
          ]);
          ctx.fill();
        }
        if (Math.abs(lowerAngle) > 0.001) {
          ctx.fillStyle = darken(plateA, 0.4);
          traceQuad(ctx, [
            lower.farLeft, lower.farRight, { x: ix1, y: iy1 }, { x: ix0, y: iy1 },
          ]);
          ctx.fill();
        }

        const upperGradient = ctx.createLinearGradient(
          cx,
          hingeY - upper.projectedHalfHeight,
          cx,
          hingeY,
        );
        upperGradient.addColorStop(0, lighten(plateA, 0.18));
        upperGradient.addColorStop(1, darken(plateA, 0.76));
        ctx.fillStyle = upperGradient;
        traceQuad(ctx, upper.polygon);
        ctx.fill();

        const lowerGradient = ctx.createLinearGradient(
          cx,
          hingeY,
          cx,
          hingeY + lower.projectedHalfHeight,
        );
        lowerGradient.addColorStop(0, lighten(plateB, 0.08));
        lowerGradient.addColorStop(1, darken(plateB, 0.7));
        ctx.fillStyle = lowerGradient;
        traceQuad(ctx, lower.polygon);
        ctx.fill();

        const fragmentStart = Math.floor(fragmentRoll * SEGMENTS.length);
        const markBase = fgColors[(colorIndex + 3) % fgColors.length];
        const mark = fgColors.length > 1 ? markBase : lighten(markBase, 0.62);
        const markWidth = Math.max(0.55, moduleWidth * 0.052);
        drawPlateMarks(
          ctx,
          upper,
          cx,
          hingeY,
          plateHalfWidth,
          plateHalfHeight,
          true,
          upperAngle,
          segmentComplexity,
          fragmentStart,
          mark,
          markWidth,
        );
        drawPlateMarks(
          ctx,
          lower,
          cx,
          hingeY,
          plateHalfWidth,
          plateHalfHeight,
          false,
          lowerAngle,
          segmentComplexity,
          fragmentStart,
          mark,
          markWidth,
        );

        // Mechanical seam and hinge pins always sit in front of both plates.
        ctx.strokeStyle = darken(housing, 0.28);
        ctx.lineWidth = Math.max(0.7, seam);
        ctx.beginPath();
        ctx.moveTo(ix0, hingeY);
        ctx.lineTo(ix1, hingeY);
        ctx.stroke();
        const pinRadius = Math.max(0.7, bevel * 0.24);
        ctx.fillStyle = lighten(housing, 0.36);
        ctx.beginPath();
        ctx.moveTo(ix0 + bevel * 0.12 + pinRadius, hingeY);
        ctx.arc(ix0 + bevel * 0.12, hingeY, pinRadius, 0, Math.PI * 2);
        ctx.moveTo(ix1 - bevel * 0.12 + pinRadius, hingeY);
        ctx.arc(ix1 - bevel * 0.12, hingeY, pinRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = darken(housing, 0.38);
        ctx.lineWidth = Math.max(0.35, pinRadius * 0.35);
        ctx.stroke();
      }
    }
  },
};
