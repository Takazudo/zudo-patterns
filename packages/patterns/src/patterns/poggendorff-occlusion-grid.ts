import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_FIGURE_AXIS = 72;
const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'occluderWidth', label: 'Occluder Width', min: 0.16, max: 0.48, step: 0.01, defaultValue: 0.28 },
  { type: 'slider', key: 'obliqueAngle', label: 'Oblique Angle', min: 20, max: 68, step: 1, defaultValue: 43 },
  { type: 'slider', key: 'endpointSeparation', label: 'Endpoint Separation', min: 0.03, max: 0.24, step: 0.01, defaultValue: 0.12 },
  { type: 'slider', key: 'figureSpacing', label: 'Figure Spacing', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
];

export interface PoggendorffGeometry {
  slope: number;
  leftEdgeX: number;
  rightEdgeX: number;
  leftEdgeY: number;
  rightEdgeY: number;
  competitorYs: [number, number];
}

export function poggendorffLineY(x: number, slope: number, intercept = 0): number {
  return slope * x + intercept;
}

/** Analytic source geometry; endpoint separation affects decoys only. */
export function getPoggendorffGeometry(occluderWidth: number, obliqueAngle: number, endpointSeparation: number): PoggendorffGeometry {
  const width = Math.max(0.16, Math.min(0.48, occluderWidth));
  const slope = -Math.tan((Math.max(20, Math.min(68, obliqueAngle)) * Math.PI) / 180);
  const leftEdgeX = -width / 2;
  const rightEdgeX = width / 2;
  const leftEdgeY = poggendorffLineY(leftEdgeX, slope);
  const rightEdgeY = poggendorffLineY(rightEdgeX, slope);
  const separation = Math.max(0.03, Math.min(0.24, endpointSeparation));
  return { slope, leftEdgeX, rightEdgeX, leftEdgeY, rightEdgeY, competitorYs: [rightEdgeY - separation, rightEdgeY + separation] };
}

function drawFigure(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, geometry: PoggendorffGeometry, lineColor: string, barColor: string, competitorColor: string): void {
  const half = size * Math.max(Math.abs(geometry.rightEdgeX) + 0.12, 0.46);
  const leftX = geometry.leftEdgeX * size;
  const rightX = geometry.rightEdgeX * size;
  const yAt = (x: number) => poggendorffLineY(x / size, geometry.slope) * size;
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = Math.max(1, size * 0.032);
  ctx.beginPath();
  ctx.moveTo(cx - half, cy + yAt(-half));
  ctx.lineTo(cx + leftX, cy + geometry.leftEdgeY * size);
  ctx.moveTo(cx + rightX, cy + geometry.rightEdgeY * size);
  ctx.lineTo(cx + half, cy + yAt(half));
  ctx.stroke();

  // Decoy starts share the oblique direction but never alter the source line.
  ctx.strokeStyle = competitorColor;
  ctx.lineWidth = Math.max(0.7, size * 0.014);
  for (const competitorY of geometry.competitorYs) {
    ctx.beginPath();
    ctx.moveTo(cx + rightX, cy + competitorY * size);
    ctx.lineTo(cx + rightX + size * 0.12, cy + (competitorY + geometry.slope * 0.12) * size);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + rightX, cy + competitorY * size, Math.max(0.7, size * 0.018), 0, Math.PI * 2);
    ctx.fillStyle = competitorColor;
    ctx.fill();
  }

  // Drawn last, the opaque bar physically hides the otherwise continuous line.
  const barHalfHeight = size * Math.max(0.5, Math.abs(geometry.leftEdgeY), Math.abs(geometry.rightEdgeY)) + size * 0.06;
  ctx.fillStyle = barColor;
  ctx.fillRect(cx + leftX, cy - barHalfHeight, rightX - leftX, barHalfHeight * 2);
  ctx.strokeStyle = withAlpha(lineColor, 0.72);
  ctx.lineWidth = Math.max(0.65, size * 0.009);
  ctx.strokeRect(cx + leftX, cy - barHalfHeight, rightX - leftX, barHalfHeight * 2);
}

// scheme-mode: semantic — palette-derived collinear obliques, opaque bars, and competing endpoints
export const poggendorffOcclusionGrid: PatternGenerator = {
  name: 'poggendorff-occlusion-grid',
  displayName: 'Poggendorff Occlusion Grid',
  description: 'Mathematically collinear obliques interrupted by opaque bars and flanked by competing continuation endpoints that amplify perceived misalignment.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const occluderWidth = getParam(options, paramDefs, 'occluderWidth');
    const obliqueAngle = getParam(options, paramDefs, 'obliqueAngle');
    const endpointSeparation = getParam(options, paramDefs, 'endpointSeparation');
    const figureSpacing = getParam(options, paramDefs, 'figureSpacing');
    const geometry = getPoggendorffGeometry(occluderWidth, obliqueAngle, endpointSeparation);
    const minDim = Math.max(1, Math.min(width, height));
    const size = Math.max(24, (minDim * 0.24 * figureSpacing) / granularity);
    const rowPitch = size * Math.max(1.12, Math.abs(geometry.slope) * 1.04);
    const { ox } = centeredGridOrigin(width, height, size);
    const { oy } = centeredGridOrigin(width, height, rowPitch);
    const columns = Math.min(MAX_FIGURE_AXIS, Math.ceil(width / size) + 4);
    const rows = Math.min(MAX_FIGURE_AXIS, Math.ceil(height / rowPitch) + 4);
    const lineColor = fgColors[0];
    const barColor = fgColors[1 % fgColors.length];
    const competitorColor = fgColors[2 % fgColors.length];

    for (let row = -2; row < rows - 2; row++) {
      for (let column = -2; column < columns - 2; column++) {
        const cx = column * size + ox + size / 2 + (row % 2) * size * 0.5;
        const cy = row * rowPitch + oy + rowPitch / 2;
        drawFigure(ctx, cx, cy, size, geometry, lineColor, barColor, competitorColor);
      }
    }
  },
};
