import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'chipCount', label: 'Chip Count', type: 'slider', min: 30, max: 400, step: 5, defaultValue: 160 },
  { key: 'chipSize', label: 'Chip Size', type: 'slider', min: 2, max: 16, step: 0.5, defaultValue: 6 },
  { key: 'angularity', label: 'Angularity', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
  granularityParam(),
];

/**
 * Terrazzo chip scatter — irregular polygonal stone chips scattered densely
 * over a neutral base, like polished terrazzo flooring.
 */
// scheme-mode: semantic — bg + chip colors from fg pool
export const terrazzoChipScatter: PatternGenerator = {
  name: 'terrazzo-chip-scatter',
  displayName: 'Terrazzo Chip Scatter',
  description: 'Densely scattered angular stone chips over a base like polished terrazzo',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const chipCount = Math.round(getParam(options, paramDefs, 'chipCount'));
    const chipSizeParam = getParam(options, paramDefs, 'chipSize');
    const angularity = getParam(options, paramDefs, 'angularity');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Count-based: multiply chip count by granularity squared; size by granularity.
    const count = Math.max(8, Math.floor(chipCount * granularity * granularity));
    const baseSize = (Math.min(width, height) / 64) * chipSizeParam * granularity;

    for (let i = 0; i < count; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const size = baseSize * (0.5 + rand());
      const rot = rand() * Math.PI * 2;
      const sides = 3 + Math.floor(rand() * 4);
      const colorIdx = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];
      ctx.beginPath();
      for (let s = 0; s < sides; s++) {
        const a = rot + (s / sides) * Math.PI * 2;
        // angularity controls per-vertex radius jitter (rounder vs jagged).
        const rad = size * (1 - angularity * 0.5 * rand());
        const px = cx + Math.cos(a) * rad;
        const py = cy + Math.sin(a) * rad;
        if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
