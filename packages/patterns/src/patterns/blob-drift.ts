import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blobCount',
    label: 'Blob Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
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
 * Generative Blob Drift — Amorphous noise-warped blobs of varied size drifting
 * across the field, their wobbly organic outlines overlapping into a soft abstract
 * lava composition.
 */
// scheme-mode: semantic
export const blobDrift: PatternGenerator = {
  name: 'blob-drift',
  displayName: 'Generative Blob Drift',
  description: 'Amorphous noise-warped blobs of varied size drifting across the field, their wobbly organic outlines overlapping into a soft abstract lava composition.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const blobCount = Math.round(getParam(options, paramDefs, 'blobCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseRadius = (Math.min(width, height) * 0.15) / granularity;

    // Draw blobs back to front (vary size for depth)
    for (let i = 0; i < blobCount; i++) {
      const cx = rand() * width * 1.2 - width * 0.1;
      const cy = rand() * height * 1.2 - height * 0.1;
      const radius = baseRadius * (0.4 + rand() * 1.2);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const alpha = 0.5 + rand() * 0.5;
      const noiseStrength = 0.3 + rand() * 0.5;
      const noiseFreq = 0.008 + rand() * 0.015;

      const color = fgColors[colorIdx];

      // Draw noise-perturbed blob as a polygon
      const segments = Math.max(24, Math.ceil(radius * 0.8));
      ctx.beginPath();
      for (let s = 0; s <= segments; s++) {
        const angle = (s / segments) * Math.PI * 2;
        // Sample noise to perturb the radius
        const noiseVal = noise(
          cx * noiseFreq + Math.cos(angle) * 2.5,
          cy * noiseFreq + Math.sin(angle) * 2.5,
        );
        const r = radius * (1 + noiseVal * noiseStrength);
        const px = cx + Math.cos(angle) * r;
        const py = cy + Math.sin(angle) * r;
        if (s === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(color, alpha);
      ctx.fill();
    }
  },
};
