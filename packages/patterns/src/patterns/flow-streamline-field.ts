import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'lineCount', label: 'Streamline Count', type: 'slider', min: 200, max: 3000, step: 100, defaultValue: 1200 },
  { key: 'stepsPerLine', label: 'Streamline Length', type: 'slider', min: 20, max: 400, step: 10, defaultValue: 160 },
  { key: 'octaves', label: 'Field Octaves', type: 'slider', min: 1, max: 5, step: 1, defaultValue: 3 },
  { key: 'lineWidth', label: 'Line Width', type: 'slider', min: 0.3, max: 3, step: 0.1, defaultValue: 1.2 },
  { key: 'alpha', label: 'Line Alpha', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
  granularityParam(),
];

/**
 * Flow Streamline Field — long integrated streamlines traced through an fbm angle
 * field. Unlike scattered short segments, lines run the full integration length to
 * reveal continuous flow contours.
 */
// scheme-mode: semantic — bg + streamlines colored from the fg pool
export const flowStreamlineField: PatternGenerator = {
  name: 'flow-streamline-field',
  displayName: 'Flow Streamline Field',
  description: 'Long streamlines integrated through an fbm flow field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const lineCount = getParam(options, paramDefs, 'lineCount');
    const stepsPerLine = getParam(options, paramDefs, 'stepsPerLine');
    const octaves = getParam(options, paramDefs, 'octaves');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const alpha = getParam(options, paramDefs, 'alpha');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const minDim = Math.min(width, height);
    const scale = (2 / minDim) * granularity;
    const stepLength = Math.max(1.5, minDim / 220);

    ctx.lineCap = 'round';
    ctx.lineWidth = lineWidth;

    for (let i = 0; i < lineCount; i++) {
      let x = rand() * width;
      let y = rand() * height;
      const color = fgColors[Math.floor(rand() * fgColors.length)];
      const a = alpha * (0.5 + rand() * 0.5);
      ctx.strokeStyle = withAlpha(color, a);
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let s = 0; s < stepsPerLine; s++) {
        const angle =
          fbm(noise, (x - width / 2) * scale + ox, (y - height / 2) * scale + oy, octaves) * Math.PI * 2;
        x += Math.cos(angle) * stepLength;
        y += Math.sin(angle) * stepLength;
        if (x < 0 || x > width || y < 0 || y > height) break;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
