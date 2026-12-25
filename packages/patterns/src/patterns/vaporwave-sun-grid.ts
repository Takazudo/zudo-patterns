import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridLines',
    label: 'Grid Lines',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'horizon',
    label: 'Horizon Position',
    min: 0.25,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.42,
  },
  {
    type: 'slider',
    key: 'lineWeight',
    label: 'Line Weight',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Vaporwave sun grid — the iconic 80s outrun look: a perspective grid floor
 * receding to a horizon, a banded sun glowing above it, and vertical grid lines
 * fanning out from a vanishing point. Distinct from the existing vaporwave-grid
 * scroller — this is a static sun-plus-grid scene.
 */
// scheme-mode: semantic — grid + sun bands from fg pool
export const vaporwaveSunGrid: PatternGenerator = {
  name: 'vaporwave-sun-grid',
  displayName: 'Vaporwave Sun Grid',
  description: 'Outrun perspective grid floor with a banded sun on the horizon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridLines = getParam(options, paramDefs, 'gridLines');
    const horizon = getParam(options, paramDefs, 'horizon');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const lines = Math.max(4, Math.round(gridLines * granularity));
    const horizonY = height * horizon;
    const vanishX = width / 2;
    const offset = Math.floor(rand() * fgColors.length);

    const sunColor = fgColors[offset % fgColors.length];
    const gridColor = fgColors[(offset + 2) % fgColors.length];

    // Sun: banded disc sitting on the horizon.
    const sunR = Math.min(width, height) * 0.28 / granularity;
    const sunCy = horizonY - sunR * 0.55;
    ctx.save();
    ctx.beginPath();
    ctx.arc(vanishX, sunCy, sunR, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = sunColor;
    const sunBands = Math.max(4, Math.round(8 * granularity));
    for (let i = 0; i < sunBands; i++) {
      const t = i / sunBands;
      const y = sunCy - sunR + t * 2 * sunR;
      const h = ((2 * sunR) / sunBands) * (1 - t * 0.7);
      if (h <= 0) continue;
      ctx.fillRect(vanishX - sunR, y, sunR * 2, h);
    }
    ctx.restore();

    // Perspective floor grid below the horizon.
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = lineWeight;

    // Vertical lines fanning from the vanishing point.
    for (let i = -lines; i <= lines; i++) {
      const spread = (i / lines) * width * 1.2;
      ctx.beginPath();
      ctx.moveTo(vanishX, horizonY);
      ctx.lineTo(vanishX + spread, height);
      ctx.stroke();
    }

    // Horizontal lines with exponential spacing toward the horizon.
    for (let i = 1; i <= lines; i++) {
      const t = i / lines;
      const y = horizonY + (height - horizonY) * (t * t);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
