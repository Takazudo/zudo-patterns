import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
const MAX_PANELS = 9;
const MIN_LOCUS_SAMPLES = 24;
const MAX_LOCUS_SAMPLES = 480;
const CLOSURE_EPSILON = 1e-8;

export interface FourBarAtlasMetrics {
  columns: number;
  rows: number;
  atlasWidth: number;
  atlasHeight: number;
  cellWidth: number;
  cellHeight: number;
  atlasTop: number;
}

/** Resolve the center-rooted atlas grid using homogeneous 1/granularity scale. */
export function getFourBarAtlasMetrics(
  width: number,
  height: number,
  panelCount: number,
  granularity: number,
): FourBarAtlasMetrics {
  const safeGranularity = Number.isFinite(granularity) && granularity > 0 ? granularity : 1;
  const safePanelCount = Math.max(1, Math.round(panelCount));
  const aspect = width / Math.max(1, height);
  const columns = Math.max(1, Math.ceil(Math.sqrt(safePanelCount * aspect)));
  const rows = Math.ceil(safePanelCount / columns);
  const atlasWidth = (width * 0.92) / safeGranularity;
  const atlasHeight = (height * 0.9) / safeGranularity;
  return {
    columns,
    rows,
    atlasWidth,
    atlasHeight,
    cellWidth: atlasWidth / columns,
    cellHeight: atlasHeight / rows,
    atlasTop: height / 2 - atlasHeight / 2,
  };
}

export interface FourBarPoint {
  x: number;
  y: number;
}

export interface FourBarLinkage {
  ground: number;
  crank: number;
  coupler: number;
  rocker: number;
  couplerFraction: number;
  couplerOffset: number;
}

export interface FourBarPose {
  groundA: FourBarPoint;
  groundD: FourBarPoint;
  crankJoint: FourBarPoint;
  rockerJoint: FourBarPoint;
  couplerPoint: FourBarPoint;
}

export interface FourBarLocus {
  linkage: FourBarLinkage;
  points: FourBarPoint[];
  usedFallback: boolean;
}

const FALLBACK_LINKAGE: FourBarLinkage = {
  ground: 1.4,
  crank: 0.36,
  coupler: 1.04,
  rocker: 0.88,
  couplerFraction: 0.56,
  couplerOffset: 0.32,
};

/**
 * Solves one four-bar pose by intersecting the coupler circle around the crank
 * joint with the rocker circle around the second ground pivot. `branch` fixes
 * the signed intersection, preventing the closure from hopping between the
 * open and crossed assemblies as the crank advances.
 */
export function solveFourBarClosure(
  linkage: FourBarLinkage,
  crankAngle: number,
  branch: 1 | -1 = 1,
): FourBarPose | null {
  const { ground, crank, coupler, rocker, couplerFraction, couplerOffset } = linkage;
  if (
    ![ground, crank, coupler, rocker, couplerFraction, couplerOffset, crankAngle].every(Number.isFinite) ||
    ground <= CLOSURE_EPSILON ||
    crank <= CLOSURE_EPSILON ||
    coupler <= CLOSURE_EPSILON ||
    rocker <= CLOSURE_EPSILON
  ) {
    return null;
  }

  const groundA = { x: 0, y: 0 };
  const groundD = { x: ground, y: 0 };
  const crankJoint = {
    x: Math.cos(crankAngle) * crank,
    y: Math.sin(crankAngle) * crank,
  };
  const dx = groundD.x - crankJoint.x;
  const dy = groundD.y - crankJoint.y;
  const distance = Math.hypot(dx, dy);
  if (
    distance <= CLOSURE_EPSILON ||
    distance > coupler + rocker + CLOSURE_EPSILON ||
    distance < Math.abs(coupler - rocker) - CLOSURE_EPSILON
  ) {
    return null;
  }

  const along = (coupler * coupler - rocker * rocker + distance * distance) / (2 * distance);
  const heightSquared = coupler * coupler - along * along;
  if (heightSquared < -CLOSURE_EPSILON) return null;
  const height = Math.sqrt(Math.max(0, heightSquared));
  const ux = dx / distance;
  const uy = dy / distance;
  const baseX = crankJoint.x + along * ux;
  const baseY = crankJoint.y + along * uy;
  const rockerJoint = {
    x: baseX - branch * uy * height,
    y: baseY + branch * ux * height,
  };

  const couplerDx = rockerJoint.x - crankJoint.x;
  const couplerDy = rockerJoint.y - crankJoint.y;
  const solvedLength = Math.hypot(couplerDx, couplerDy);
  if (solvedLength <= CLOSURE_EPSILON) return null;
  const couplerPoint = {
    x:
      crankJoint.x +
      couplerDx * couplerFraction -
      (couplerDy / solvedLength) * couplerOffset,
    y:
      crankJoint.y +
      couplerDy * couplerFraction +
      (couplerDx / solvedLength) * couplerOffset,
  };

  return { groundA, groundD, crankJoint, rockerJoint, couplerPoint };
}

/**
 * Samples one complete crank revolution. The requested linkage is attempted
 * exactly once; if any sample cannot close, one known-valid linkage is sampled
 * instead. That two-attempt ceiling is the deterministic bounded fallback for
 * invalid and near-degenerate link sets.
 */
export function sampleFourBarLocus(
  requested: FourBarLinkage,
  samples: number,
  phase = 0,
  branch: 1 | -1 = 1,
): FourBarLocus {
  const sampleCount = Math.max(
    MIN_LOCUS_SAMPLES,
    Math.min(MAX_LOCUS_SAMPLES, Math.round(Number.isFinite(samples) ? samples : MIN_LOCUS_SAMPLES)),
  );
  const safePhase = Number.isFinite(phase) ? phase : 0;
  const candidates = [requested, FALLBACK_LINKAGE] as const;

  for (let attempt = 0; attempt < candidates.length; attempt++) {
    const linkage = candidates[attempt];
    const points: FourBarPoint[] = [];
    let valid = true;
    for (let i = 0; i <= sampleCount; i++) {
      const angle = safePhase * TAU + (i / sampleCount) * TAU;
      const pose = solveFourBarClosure(linkage, angle, branch);
      if (!pose) {
        valid = false;
        break;
      }
      points.push(pose.couplerPoint);
    }
    if (valid) return { linkage: { ...linkage }, points, usedFallback: attempt === 1 };
  }

  // FALLBACK_LINKAGE is analytically valid for a complete crank revolution;
  // this branch is unreachable unless floating-point primitives themselves
  // fail. Keep the API total and bounded without adding retries.
  return { linkage: { ...FALLBACK_LINKAGE }, points: [], usedFallback: true };
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'panelCount',
    label: 'Panel Count',
    min: 1,
    max: MAX_PANELS,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'linkRatios',
    label: 'Link Ratios',
    min: 0.75,
    max: 1.25,
    step: 0.01,
    defaultValue: 1,
  },
  {
    type: 'select',
    key: 'mechanismFamily',
    label: 'Mechanism Family',
    options: [
      { value: 0, label: 'Crank Rocker' },
      { value: 1, label: 'Raised Coupler' },
      { value: 2, label: 'Wide Rocker' },
    ],
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'samples',
    label: 'Locus Samples',
    min: 72,
    max: 360,
    step: 24,
    defaultValue: 216,
  },
  {
    type: 'slider',
    key: 'phase',
    label: 'Frozen Phase',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'lineWeight',
    label: 'Line Weight',
    min: 0.6,
    max: 2.8,
    step: 0.1,
    defaultValue: 1.15,
  },
  granularityParam({
    label: 'Atlas Granularity',
    min: 0.6,
    max: 3,
    step: 0.05,
  }),
];

function makePanelLinkage(family: number, ratio: number, variation: number): FourBarLinkage {
  const v = variation - 0.5;
  if (family === 1) {
    return {
      ground: 1.35,
      crank: 0.31 + ratio * 0.08 + v * 0.1,
      coupler: 0.99 + v * 0.14,
      rocker: 0.94 - v * 0.04,
      couplerFraction: 0.46 + v * 0.26,
      couplerOffset: 0.37 + v * 0.18,
    };
  }
  if (family === 2) {
    return {
      ground: 1.5,
      crank: 0.22 + ratio * 0.08 + v * 0.08,
      coupler: 1.05 + v * 0.16,
      rocker: 0.96 - v * 0.06,
      couplerFraction: 0.6 + v * 0.24,
      couplerOffset: 0.25 - v * 0.14,
    };
  }
  return {
    ground: 1.4,
    crank: 0.28 + ratio * 0.08 + v * 0.1,
    coupler: 1.03 + v * 0.16,
    rocker: 0.94 - v * 0.06,
    couplerFraction: 0.55 + v * 0.26,
    couplerOffset: 0.3 + v * 0.18,
  };
}

function drawJoint(
  ctx: CanvasRenderingContext2D,
  p: FourBarPoint,
  radius: number,
  fill: string,
  stroke: string,
): void {
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.beginPath();
  ctx.arc(p.x, p.y, radius, 0, TAU);
  ctx.fill();
  ctx.stroke();
}

/**
 * Four-Bar Coupler Atlas — bounded small multiples of solved planar linkages.
 * Each panel traces a complete coupler-point locus from stable circle-circle
 * closure, then freezes one causal pose over it: two grounded pivots, crank,
 * coupler, rocker, joints, and the offset coupler point remain explicit.
 */
// scheme-mode: semantic — bg atlas sheet + coupler loci, rods, pivots, and joints from fg pool
export const fourBarCouplerAtlas: PatternGenerator = {
  name: 'four-bar-coupler-atlas',
  displayName: 'Four-Bar Coupler Atlas',
  description:
    'Small-multiple atlas of computed four-bar coupler loci, each overlaid with its grounded pivots and solved linkage pose',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const panelCount = Math.round(getParam(options, paramDefs, 'panelCount'));
    const linkRatios = getParam(options, paramDefs, 'linkRatios');
    const mechanismFamily = Math.round(getParam(options, paramDefs, 'mechanismFamily'));
    const samples = Math.round(getParam(options, paramDefs, 'samples'));
    const phase = getParam(options, paramDefs, 'phase');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const panelPhase: number[] = [];
    const panelVariation: number[] = [];
    const panelBranch: Array<1 | -1> = [];
    for (let i = 0; i < MAX_PANELS; i++) {
      panelPhase.push(rand());
      panelVariation.push(rand());
      panelBranch.push(rand() < 0.5 ? -1 : 1);
    }

    const {
      columns,
      rows,
      cellWidth,
      cellHeight,
      atlasTop,
    } = getFourBarAtlasMetrics(width, height, panelCount, granularity);
    const locusColor = fgColors[1 % fgColors.length];
    const linkageColor = fgColors[0];
    const pointColor = fgColors[2 % fgColors.length];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let panel = 0; panel < panelCount; panel++) {
      const row = Math.floor(panel / columns);
      const column = panel % columns;
      const panelsInRow = Math.min(columns, panelCount - row * columns);
      const rowLeft = width / 2 - (panelsInRow * cellWidth) / 2;
      const panelCx = rowLeft + (column + 0.5) * cellWidth;
      const panelCy = atlasTop + (row + 0.5) * cellHeight;
      const borderInset = Math.max(1.5, Math.min(cellWidth, cellHeight) * 0.045);

      ctx.strokeStyle = withAlpha(linkageColor, 0.2);
      ctx.lineWidth = Math.max(0.35, lineWeight * 0.45);
      ctx.strokeRect(
        rowLeft + column * cellWidth + borderInset,
        atlasTop + row * cellHeight + borderInset,
        cellWidth - borderInset * 2,
        cellHeight - borderInset * 2,
      );

      const linkage = makePanelLinkage(mechanismFamily, linkRatios, panelVariation[panel]);
      const frozenPhase = (phase + panelPhase[panel] * 0.24) % 1;
      const branch = panelBranch[panel];
      const locus = sampleFourBarLocus(linkage, samples, 0, branch);
      const frozenPose = solveFourBarClosure(locus.linkage, frozenPhase * TAU, branch);
      if (!frozenPose || locus.points.length === 0) continue;

      const allPoints = [
        ...locus.points,
        frozenPose.groundA,
        frozenPose.groundD,
        frozenPose.crankJoint,
        frozenPose.rockerJoint,
        frozenPose.couplerPoint,
      ];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of allPoints) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
      const spanX = Math.max(0.01, maxX - minX);
      const spanY = Math.max(0.01, maxY - minY);
      const mechanismScale = Math.min((cellWidth * 0.72) / spanX, (cellHeight * 0.67) / spanY);
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;
      const mapPoint = (p: FourBarPoint): FourBarPoint => ({
        x: panelCx + (p.x - midX) * mechanismScale,
        y: panelCy - (p.y - midY) * mechanismScale,
      });

      // Full computed locus first, closed at the repeated revolution endpoint.
      ctx.strokeStyle = withAlpha(locusColor, 0.78);
      ctx.lineWidth = Math.max(0.45, lineWeight * 0.92);
      ctx.beginPath();
      for (let i = 0; i < locus.points.length; i++) {
        const p = mapPoint(locus.points[i]);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.stroke();

      const a = mapPoint(frozenPose.groundA);
      const d = mapPoint(frozenPose.groundD);
      const b = mapPoint(frozenPose.crankJoint);
      const c = mapPoint(frozenPose.rockerJoint);
      const couplerPoint = mapPoint(frozenPose.couplerPoint);

      // Ground bar and triangular bearing feet establish causality; the locus
      // can no longer read as a free-floating ornamental curve.
      ctx.strokeStyle = linkageColor;
      ctx.fillStyle = linkageColor;
      ctx.lineWidth = Math.max(0.75, lineWeight * 2.2);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(d.x, d.y);
      ctx.stroke();
      const foot = Math.max(1.5, lineWeight * 2.3);
      for (const pivot of [a, d]) {
        ctx.beginPath();
        ctx.moveTo(pivot.x, pivot.y);
        ctx.lineTo(pivot.x - foot, pivot.y + foot * 1.25);
        ctx.lineTo(pivot.x + foot, pivot.y + foot * 1.25);
        ctx.closePath();
        ctx.fill();
      }

      // Crank, coupler, and rocker are separate strokes meeting at solved joints.
      ctx.lineWidth = Math.max(0.75, lineWeight * 1.8);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.lineTo(d.x, d.y);
      ctx.stroke();
      ctx.strokeStyle = withAlpha(pointColor, 0.9);
      ctx.lineWidth = Math.max(0.55, lineWeight * 0.9);
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(couplerPoint.x, couplerPoint.y);
      ctx.stroke();

      const jointRadius = Math.max(1, lineWeight * 1.45);
      for (const joint of [a, d, b, c]) {
        drawJoint(ctx, joint, jointRadius, bg, linkageColor);
      }
      drawJoint(ctx, couplerPoint, jointRadius * 1.12, pointColor, linkageColor);
    }
  },
};
