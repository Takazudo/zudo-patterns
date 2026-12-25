import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'peakSize',
    label: 'Peak Size (Granularity)',
    type: 'slider',
    min: 16,
    max: 120,
    step: 1,
    defaultValue: 48,
  },
  {
    key: 'numLayers',
    label: 'Layers',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    // peakW = peakSize * peakAspect (width-to-height ratio for each peak triangle)
    key: 'peakAspect',
    label: 'Peak Aspect',
    type: 'slider',
    min: 0.6,
    max: 2.5,
    step: 0.05,
    defaultValue: 1.2,
    advanced: true,
  },
  {
    // Cap on per-layer height variance: layer heights vary by up to this fraction of peakH
    key: 'heightVariance',
    label: 'Height Variance',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.3,
    advanced: true,
  },
];

/**
 * Mountain-skyline silhouette rows — overlapping rows of triangle mountains,
 * each row drawn in a different foreground color, creating depth.
 */
// scheme-mode: semantic
export const peaks: PatternGenerator = {
  name: 'peaks',
  displayName: 'Peaks',
  description: 'Mountain-skyline silhouette rows of overlapping triangular peaks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const peakSize = getParam(options, paramDefs, 'peakSize');
    const numLayers = Math.round(getParam(options, paramDefs, 'numLayers'));
    const peakAspect = getParam(options, paramDefs, 'peakAspect');
    const heightVariance = getParam(options, paramDefs, 'heightVariance');

    const peakW = peakSize * peakAspect;
    const peakH = peakSize;

    // Consume rand() unconditionally for layer height offsets
    const layerOffsets: number[] = [];
    for (let i = 0; i < numLayers; i++) {
      layerOffsets.push(rand() * heightVariance); // small height variance per layer
    }

    const cols = Math.ceil(width / (peakW / 2)) + 4;

    // Draw layers back-to-front
    for (let layer = 0; layer < numLayers; layer++) {
      const colorIdx = layer % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];

      // Layer baseline position: spread from bottom upward
      const layerFraction = (layer + 1) / (numLayers + 1);
      const baselineY = height * layerFraction + peakH * 0.4;
      // Scale layerOffset to cover the range (1 - heightVariance)..1.0 of peakH
      const thisH = peakH * ((1 - heightVariance) + layerOffsets[layer]);

      for (let col = -2; col < cols; col++) {
        // Offset odd layers for staggered appearance
        const offsetX = layer % 2 === 0 ? 0 : peakW / 2;
        const x = col * peakW + offsetX;

        ctx.beginPath();
        ctx.moveTo(x, baselineY);
        ctx.lineTo(x + peakW / 2, baselineY - thisH);
        ctx.lineTo(x + peakW, baselineY);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
