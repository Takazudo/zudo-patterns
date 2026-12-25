import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TWO_PI = Math.PI * 2;
const MAX_PLAN_AXIS = 36;
const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'bastionCount', label: 'Bastions', min: 4, max: 8, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'moatWidth', label: 'Moat Width', min: 0.06, max: 0.24, step: 0.01, defaultValue: 0.13 },
  { type: 'slider', key: 'ravelinDepth', label: 'Ravelin Depth', min: 0.12, max: 0.42, step: 0.01, defaultValue: 0.24 },
  { type: 'slider', key: 'contourCount', label: 'Survey Contours', min: 1, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'planSpacing', label: 'Plan Spacing', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
];

export interface FortPoint {
  x: number;
  y: number;
}

export interface FortBastion {
  points: FortPoint[];
  leftCurtainAnchor: FortPoint;
  rightCurtainAnchor: FortPoint;
}

export interface FortCurtain {
  from: FortPoint;
  to: FortPoint;
}

export interface BastionFortPlanModel {
  bastions: FortBastion[];
  curtains: FortCurtain[];
  ravelins: FortPoint[][];
  perimeter: FortPoint[];
}

function polar(radius: number, angle: number): FortPoint {
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

/** Connected normalized enceinte geometry shared by rendering and contract tests. */
export function buildBastionFortPlan(bastionCount: number, ravelinDepth: number): BastionFortPlanModel {
  const count = Math.max(4, Math.min(8, Math.round(bastionCount)));
  const depth = Math.max(0.12, Math.min(0.42, ravelinDepth));
  const halfBay = Math.PI / count;
  const bastions = Array.from({ length: count }, (_, index) => {
    const angle = -Math.PI / 2 + (index / count) * TWO_PI;
    const leftCurtainAnchor = polar(0.54, angle - halfBay * 0.48);
    const rightCurtainAnchor = polar(0.54, angle + halfBay * 0.48);
    return {
      leftCurtainAnchor,
      rightCurtainAnchor,
      points: [
        leftCurtainAnchor,
        polar(0.72, angle - halfBay * 0.34),
        polar(0.91, angle),
        polar(0.72, angle + halfBay * 0.34),
        rightCurtainAnchor,
      ],
    };
  });
  const curtains = bastions.map((bastion, index) => ({
    from: bastion.rightCurtainAnchor,
    to: bastions[(index + 1) % count].leftCurtainAnchor,
  }));
  const ravelins = curtains.map((curtain) => {
    const baseA = { x: curtain.from.x * 0.68 + curtain.to.x * 0.32, y: curtain.from.y * 0.68 + curtain.to.y * 0.32 };
    const baseB = { x: curtain.from.x * 0.32 + curtain.to.x * 0.68, y: curtain.from.y * 0.32 + curtain.to.y * 0.68 };
    const mid = { x: (curtain.from.x + curtain.to.x) / 2, y: (curtain.from.y + curtain.to.y) / 2 };
    const length = Math.max(0.0001, Math.hypot(mid.x, mid.y));
    const detach = depth * 0.18;
    baseA.x += (mid.x / length) * detach;
    baseA.y += (mid.y / length) * detach;
    baseB.x += (mid.x / length) * detach;
    baseB.y += (mid.y / length) * detach;
    const tip = { x: mid.x + (mid.x / length) * depth, y: mid.y + (mid.y / length) * depth };
    return [baseA, tip, baseB];
  });
  const perimeter = bastions.flatMap((bastion) => bastion.points.slice(1, 4));
  return { bastions, curtains, ravelins, perimeter };
}

function tracePoints(ctx: CanvasRenderingContext2D, points: readonly FortPoint[], cx: number, cy: number, radius: number, close = true): void {
  ctx.beginPath();
  points.forEach((point, index) => {
    const x = cx + point.x * radius;
    const y = cy + point.y * radius;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  if (close) ctx.closePath();
}

function drawFort(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, model: BastionFortPlanModel, moatWidth: number, contourCount: number, wall: string, earth: string, survey: string): void {
  const line = Math.max(0.65, radius * 0.018);
  // Survey contours remain secondary and conform to the defensive perimeter.
  ctx.strokeStyle = withAlpha(survey, 0.34);
  ctx.lineWidth = Math.max(0.4, line * 0.48);
  for (let contour = 0; contour < contourCount; contour++) {
    const scale = radius * (1.1 + moatWidth + contour * 0.075);
    tracePoints(ctx, model.perimeter, cx, cy, scale);
    ctx.stroke();
  }

  // Covered way and moat bracket the fort as continuous defensive layers.
  tracePoints(ctx, model.perimeter, cx, cy, radius * (1.02 + moatWidth * 0.45));
  ctx.strokeStyle = withAlpha(earth, 0.82);
  ctx.lineWidth = line;
  ctx.stroke();
  tracePoints(ctx, model.perimeter, cx, cy, radius * (1.02 + moatWidth));
  ctx.strokeStyle = withAlpha(earth, 0.56);
  ctx.lineWidth = Math.max(line * 2.1, radius * moatWidth * 0.13);
  ctx.stroke();

  ctx.fillStyle = withAlpha(earth, 0.2);
  ctx.strokeStyle = wall;
  ctx.lineWidth = line * 1.35;
  for (const bastion of model.bastions) {
    tracePoints(ctx, bastion.points, cx, cy, radius);
    ctx.fill();
    ctx.stroke();
  }
  for (const curtain of model.curtains) {
    tracePoints(ctx, [curtain.from, curtain.to], cx, cy, radius, false);
    ctx.stroke();
  }
  ctx.fillStyle = withAlpha(survey, 0.2);
  ctx.strokeStyle = survey;
  ctx.lineWidth = line;
  for (const ravelin of model.ravelins) {
    tracePoints(ctx, ravelin, cx, cy, radius);
    ctx.fill();
    ctx.stroke();
  }

  // Sparse survey crosses at alternating bastion salients.
  ctx.strokeStyle = survey;
  ctx.lineWidth = Math.max(0.45, line * 0.55);
  model.bastions.forEach((bastion, index) => {
    if (index % 2 !== 0) return;
    const tip = bastion.points[2];
    const x = cx + tip.x * radius;
    const y = cy + tip.y * radius;
    const tick = radius * 0.045;
    ctx.beginPath();
    ctx.moveTo(x - tick, y);
    ctx.lineTo(x + tick, y);
    ctx.moveTo(x, y - tick);
    ctx.lineTo(x, y + tick);
    ctx.stroke();
  });
}

// scheme-mode: semantic — palette-derived walls, earthworks, moat, and survey notation
export const bastionFortPlan: PatternGenerator = {
  name: 'bastion-fort-plan',
  displayName: 'Bastion Fort Plan',
  description: 'A connected survey plan of bastions, curtain walls, detached ravelins, covered way, moat, and sparse emplacement notation.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const bastionCount = getParam(options, paramDefs, 'bastionCount');
    const moatWidth = getParam(options, paramDefs, 'moatWidth');
    const ravelinDepth = getParam(options, paramDefs, 'ravelinDepth');
    const contourCount = Math.round(getParam(options, paramDefs, 'contourCount'));
    const planSpacing = getParam(options, paramDefs, 'planSpacing');
    const model = buildBastionFortPlan(bastionCount, ravelinDepth);
    const minDim = Math.max(1, Math.min(width, height));
    const tile = Math.max(54, (minDim * 0.52 * planSpacing) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, tile);
    const columns = Math.min(MAX_PLAN_AXIS, Math.ceil(width / tile) + 4);
    const rows = Math.min(MAX_PLAN_AXIS, Math.ceil(height / tile) + 4);
    const wall = fgColors[0];
    const earth = fgColors[1 % fgColors.length];
    const survey = fgColors[2 % fgColors.length];
    for (let row = -2; row < rows - 2; row++) {
      for (let column = -2; column < columns - 2; column++) {
        drawFort(ctx, column * tile + ox + tile / 2, row * tile + oy + tile / 2, tile * 0.39, model, moatWidth, contourCount, wall, earth, survey);
      }
    }
  },
};
