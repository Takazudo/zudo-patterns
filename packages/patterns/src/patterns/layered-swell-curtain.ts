import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Swell Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of overlaid sine harmonics combined per swell edge.
    key: 'harmonics',
    label: 'Swell Harmonics',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
    advanced: true,
  },
  {
    // Combined undulation amplitude as a fraction of layer height.
    key: 'amplitude',
    label: 'Swell Amplitude',
    type: 'slider',
    min: 0.2,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
];

const BASE_LAYER = 26;

/**
 * Layered Swells — overlapping translucent swell layers drawn back-to-front.
 * Each layer's crest is a sum of sine harmonics, so the silhouette reads as
 * soft compound ocean swells receding into depth (painter's algorithm).
 */
// scheme-mode: semantic — bg from palette[0]; swell layers from fg pool
export const layeredSwellCurtain: PatternGenerator = {
  name: 'layered-swell-curtain',
  displayName: 'Layered Swell Curtain',
  description: 'Back-to-front overlapping compound-sine swell layers',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const layerHeight = Math.max(8, BASE_LAYER * granularity);
    const harmonics = Math.max(1, Math.round(getParam(options, paramDefs, 'harmonics')));
    const amplitude = getParam(options, paramDefs, 'amplitude') * layerHeight;
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const { oy } = centeredGridOrigin(width, height, layerHeight);

    const layers = Math.ceil(height / layerHeight) + 5;
    const stepX = Math.max(2, width / 150);

    // Back (top) to front (bottom): each filled swell covers everything below it.
    for (let i = -3; i < layers; i++) {
      const baseY = i * layerHeight + oy;
      // Precompute this layer's harmonic phases/freqs — rand() unconditional.
      const phases: number[] = [];
      const freqs: number[] = [];
      for (let h = 0; h < harmonics; h++) {
        phases.push(rand() * Math.PI * 2);
        freqs.push((h + 1) * (2 * Math.PI) / width);
      }
      ctx.fillStyle = fgColors[wrapIndex(i + colorOffset, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(-stepX, height + layerHeight);
      for (let x = -stepX; x <= width + stepX; x += stepX) {
        let dy = 0;
        for (let h = 0; h < harmonics; h++) {
          dy += Math.sin(x * freqs[h] + phases[h]) * (amplitude / (h + 1));
        }
        ctx.lineTo(x, baseY + dy);
      }
      ctx.lineTo(width + stepX, height + layerHeight);
      ctx.closePath();
      ctx.fill();
    }
  },
};
