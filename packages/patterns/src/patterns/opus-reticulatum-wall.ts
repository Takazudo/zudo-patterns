import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'blockScale',
    label: 'Block Scale',
    min: 0.6,
    max: 1.6,
    step: 0.05,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'quoinInterval',
    label: 'Quoin Interval',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'mortarRatio',
    label: 'Mortar Ratio',
    min: 0.03,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.09,
  },
  {
    type: 'slider',
    key: 'faceInset',
    label: 'Face Inset',
    min: 0.04,
    max: 0.28,
    step: 0.01,
    defaultValue: 0.12,
  },
];

export interface OpusReticulatumMetrics {
  blockRadius: number;
  rowStep: number;
  panelSpan: number;
  quoinBand: number;
  mortar: number;
  faceRadius: number;
}

export function getOpusReticulatumMetrics(
  width: number,
  height: number,
  granularity: number,
  blockScale: number,
  quoinInterval: number,
  mortarRatio: number,
  faceInset: number,
): OpusReticulatumMetrics {
  const minDim = Math.max(1, Math.min(width, height));
  const blockRadius = Math.max(3, (minDim * 0.065 * blockScale) / Math.max(0.2, granularity));
  const rowStep = blockRadius;
  const interval = Math.max(4, Math.round(quoinInterval));
  const panelSpan = rowStep * interval;
  const mortar = Math.min(blockRadius * 0.32, Math.max(0.6, blockRadius * mortarRatio));
  const faceRadius = Math.max(1, blockRadius * (1 - faceInset) - mortar);
  return {
    blockRadius,
    rowStep,
    panelSpan,
    quoinBand: Math.max(mortar * 2.5, blockRadius * 0.42),
    mortar,
    faceRadius,
  };
}

function diamondPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx + radius, cy);
  ctx.lineTo(cx, cy + radius);
  ctx.lineTo(cx - radius, cy);
  ctx.closePath();
}

/**
 * Opus reticulatum — diamond-faced Roman tufa masonry interrupted by periodic
 * quoin frames. The rectangular frames crop the edge stones into the triangular
 * boundary cuts characteristic of a real reticulate wall panel.
 */
// scheme-mode: semantic — background mortar with stone faces and quoin courses from the foreground pool
export const opusReticulatumWall: PatternGenerator = {
  name: 'opus-reticulatum-wall',
  displayName: 'Opus Reticulatum Wall',
  description: 'Roman diamond-faced tufa masonry bounded by triangular cuts and periodic rectangular quoin frames',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const blockScale = getParam(options, paramDefs, 'blockScale');
    const quoinInterval = getParam(options, paramDefs, 'quoinInterval');
    const mortarRatio = getParam(options, paramDefs, 'mortarRatio');
    const faceInset = getParam(options, paramDefs, 'faceInset');
    const metrics = getOpusReticulatumMetrics(
      width,
      height,
      granularity,
      blockScale,
      quoinInterval,
      mortarRatio,
      faceInset,
    );

    const { blockRadius, rowStep, panelSpan, quoinBand, mortar, faceRadius } = metrics;
    const horizontalStep = blockRadius * 2;
    const { ox } = centeredGridOrigin(width, height, horizontalStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);
    const cols = Math.ceil(width / horizontalStep) + 6;
    const rows = Math.ceil(height / rowStep) + 6;
    const stoneEdge = fgColors[0];

    for (let row = -3; row < rows; row++) {
      const cy = row * rowStep + oy;
      const stagger = (row & 1) === 0 ? 0 : blockRadius;
      for (let col = -3; col < cols; col++) {
        const cx = col * horizontalStep + stagger + ox;
        const toneRoll = rand();
        const tone = fgColors[Math.floor(toneRoll * fgColors.length) % fgColors.length];
        if (
          cx + blockRadius < 0 || cx - blockRadius > width ||
          cy + blockRadius < 0 || cy - blockRadius > height
        ) continue;

        ctx.fillStyle = stoneEdge;
        diamondPath(ctx, cx, cy, Math.max(1, blockRadius - mortar * 0.35));
        ctx.fill();
        ctx.fillStyle = tone;
        diamondPath(ctx, cx, cy, faceRadius);
        ctx.fill();
      }
    }

    const panelOriginX = width / 2 - Math.ceil(width / panelSpan / 2) * panelSpan;
    const panelOriginY = height / 2 - Math.ceil(height / panelSpan / 2) * panelSpan;
    const verticalCount = Math.ceil(width / panelSpan) + 3;
    const horizontalCount = Math.ceil(height / panelSpan) + 3;
    const quoinLong = Math.max(quoinBand * 1.8, blockRadius * 1.2);
    const quoinGap = Math.max(0.5, mortar * 0.7);

    for (let i = 0; i < verticalCount; i++) {
      const x = panelOriginX + i * panelSpan - quoinBand / 2;
      for (let y = -quoinLong; y < height + quoinLong; y += quoinLong) {
        const tone = fgColors[(i + Math.floor(y / quoinLong) + fgColors.length * 8) % fgColors.length];
        ctx.fillStyle = tone;
        ctx.fillRect(x + quoinGap, y + quoinGap, quoinBand - quoinGap * 2, quoinLong - quoinGap * 2);
      }
    }

    for (let i = 0; i < horizontalCount; i++) {
      const y = panelOriginY + i * panelSpan - quoinBand / 2;
      for (let x = -quoinLong; x < width + quoinLong; x += quoinLong) {
        const tone = fgColors[(i + Math.floor(x / quoinLong) + 1 + fgColors.length * 8) % fgColors.length];
        ctx.fillStyle = tone;
        ctx.fillRect(x + quoinGap, y + quoinGap, quoinLong - quoinGap * 2, quoinBand - quoinGap * 2);
      }
    }
  },
};
