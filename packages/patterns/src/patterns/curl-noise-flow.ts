import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'lineCount', label: 'Particle Count', type: 'slider', min: 200, max: 3000, step: 100, defaultValue: 1400 },
  { key: 'stepsPerLine', label: 'Trail Length', type: 'slider', min: 20, max: 400, step: 10, defaultValue: 150 },
  { key: 'octaves', label: 'Field Octaves', type: 'slider', min: 1, max: 5, step: 1, defaultValue: 3 },
  { key: 'lineWidth', label: 'Line Width', type: 'slider', min: 0.3, max: 3, step: 0.1, defaultValue: 1 },
  { key: 'alpha', label: 'Line Alpha', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.45, advanced: true },
  granularityParam(),
];

/**
 * Curl-Noise Flow — particles advected along the curl (perpendicular gradient) of
 * an fbm potential field. Curl flow is divergence-free, so trails swirl into tight
 * incompressible eddies rather than converging to sinks.
 */
// scheme-mode: semantic — bg + curl trails colored from the fg pool
export const curlNoiseFlow: PatternGenerator = {
  name: 'curl-noise-flow',
  displayName: 'Curl-Noise Flow',
  description: 'Divergence-free curl-noise particle trails swirling in eddies',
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
    const eps = 1 / minDim;

    const potential = (px: number, py: number): number =>
      fbm(noise, (px - width / 2) * scale + ox, (py - height / 2) * scale + oy, octaves);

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
        // Curl of scalar potential P: (dP/dy, -dP/dx).
        const dpdx = (potential(x + eps, y) - potential(x - eps, y)) / (2 * eps);
        const dpdy = (potential(x, y + eps) - potential(x, y - eps)) / (2 * eps);
        let vx = dpdy;
        let vy = -dpdx;
        const len = Math.hypot(vx, vy) || 1;
        vx /= len;
        vy /= len;
        x += vx * stepLength;
        y += vy * stepLength;
        if (x < 0 || x > width || y < 0 || y > height) break;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
