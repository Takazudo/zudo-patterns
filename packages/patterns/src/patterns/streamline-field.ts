import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedSpacing',
    label: 'Seed Spacing',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'stepCount',
    label: 'Steps per Line',
    min: 20,
    max: 200,
    step: 5,
    defaultValue: 80,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.3,
    max: 3,
    step: 0.1,
    defaultValue: 0.9,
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
 * Streamline Flow Field — evenly-spaced streamlines through a noise vector field.
 * Seeds are placed on a regular grid and integrated forward, producing smooth
 * parallel flow curves that bend around invisible sources and sinks.
 */
// scheme-mode: minimal-2
export const streamlineField: PatternGenerator = {
  name: 'streamline-field',
  displayName: 'Streamline Flow Field',
  description: 'Smooth flow-tracing streamlines threading a vector field, evenly spaced curves bending around invisible sources and sinks like airflow over a wing.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const noise = createNoise2D(rand);
    // Consume rand unconditionally for noise offset
    const offsetX = rand() * 500;
    const offsetY = rand() * 500;

    const granularity = getParam(options, paramDefs, 'granularity');
    const seedSpacing = getParam(options, paramDefs, 'seedSpacing') / granularity;
    const stepCount = getParam(options, paramDefs, 'stepCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const stepLen = Math.max(1.5, Math.min(width, height) / 300);
    // Granularity folds into the noise frequency (was 0.004 * granularity at a
    // top-left-rooted pixel coord). Route each integration sample through
    // centeredCoord so the frequency zoom anchors at the canvas center.
    // baseScale = 0.004 * minDim so (x/minDim)*baseScale === x*0.004 at g=1.
    const minDim = Math.min(width, height);
    const baseNoiseScale = 0.004 * minDim;

    const color = fgColors[0];
    ctx.strokeStyle = withAlpha(color, 0.75);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / seedSpacing) + 2;
    const rows = Math.ceil(height / seedSpacing) + 2;

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Unconditional rand draws for jitter
        const jx = rand() * seedSpacing * 0.4;
        const jy = rand() * seedSpacing * 0.4;

        const sx = col * seedSpacing + jx;
        const sy = row * seedSpacing + jy;

        if (sx < -seedSpacing || sx > width + seedSpacing ||
            sy < -seedSpacing || sy > height + seedSpacing) continue;

        ctx.beginPath();
        ctx.moveTo(sx, sy);

        let x = sx;
        let y = sy;
        for (let s = 0; s < stepCount; s++) {
          const { wx, wy } = centeredCoord(x, y, width, height, minDim, baseNoiseScale, granularity);
          const angle = noise(wx + offsetX, wy + offsetY) * Math.PI * 2;
          x += Math.cos(angle) * stepLen;
          y += Math.sin(angle) * stepLen;
          if (x < -10 || x > width + 10 || y < -10 || y > height + 10) break;
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};
