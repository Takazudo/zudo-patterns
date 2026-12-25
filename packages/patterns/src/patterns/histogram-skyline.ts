import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'barWidth',
    label: 'Bar Width',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'maxHeight',
    label: 'Max Bar Height',
    min: 0.2,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Histogram Skyline — rows of bar-chart columns following a smooth distribution.
 * Stacked into a layered skyline of binned data ridges marching across the canvas.
 */
// scheme-mode: indexed
export const histogramSkyline: PatternGenerator = {
  name: 'histogram-skyline',
  displayName: 'Histogram Skyline',
  description: 'Rows of bar-chart columns whose heights follow a smooth distribution, stacked into a layered skyline of binned data ridges marching across the canvas.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const noise = createNoise2D(rand);
    // Consume rand unconditionally for noise offsets
    const offsetX = rand() * 500;
    const noiseOffsets: number[] = [];
    for (let r = 0; r < 10; r++) {
      noiseOffsets.push(rand() * 200);
    }

    const granularity = getParam(options, paramDefs, 'granularity');
    const barWidth = getParam(options, paramDefs, 'barWidth') / granularity;
    const { ox } = centeredGridOrigin(width, height, barWidth);
    const rowCount = Math.max(1, Math.floor(getParam(options, paramDefs, 'rowCount')));
    const maxHeightFrac = getParam(options, paramDefs, 'maxHeight');

    const rowH = height / rowCount;

    // Center-root the per-column noise frequency: anchor the granularity zoom of
    // the skyline about the column at the canvas center, not column 0 (top-left).
    // The noise lives in column-index space (arg = col*noiseScale, NOT minDim-
    // normalised), so centeredCoord is driven in that space: pass the column index
    // as the coordinate, baseNoiseScale (0.015) as the pre-granularity scale, and a
    // synthetic resolution of 2*colCenter so its canvas-center reference lands on
    // the center column. wx then = (col−colCenter)*noiseScale + colCenter*0.015.
    // At granularity=1 the recenter term vanishes → wx = col*0.015 (identity-at-1).
    const baseNoiseScale = 0.015;
    // Column index that falls on the canvas center (depends on live barWidth/ox).
    const colCenter = (width / 2 - ox) / barWidth;
    // Synthetic column-space resolution so centeredCoord's canvas-center reference
    // (width*0.5/minDim) lands exactly on colCenter when minDim=1.
    const colSpan = 2 * colCenter;

    for (let row = 0; row < rowCount; row++) {
      const colorIdx = row % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];

      const baseY = (row + 1) * rowH;
      const maxBarH = rowH * maxHeightFrac;
      const noiseOff = noiseOffsets[row % noiseOffsets.length];

      const cols = Math.ceil(width / barWidth) + 2;
      for (let col = -1; col < cols; col++) {
        const x = col * barWidth + ox;
        if (x > width + barWidth) continue;

        // Center-rooted column coordinate for the noise lattice (driven in
        // column-index space, minDim=1, resolution=colSpan → center = colCenter).
        // wx = (col−colCenter)*noiseScale + colCenter*0.015; at granularity=1 the
        // recenter term vanishes → wx = col*0.015 (identity-at-1).
        const { wx: colNoise } = centeredCoord(col, 0, colSpan, 0, 1, baseNoiseScale, granularity);
        const n = noise(colNoise + noiseOff, row * 0.5 + offsetX * 0.001);
        const normN = (n + 1) * 0.5; // 0..1
        const barH = Math.max(2, normN * maxBarH);

        ctx.fillRect(x + 0.5, baseY - barH, barWidth - 1, barH);
      }
    }
  },
};
