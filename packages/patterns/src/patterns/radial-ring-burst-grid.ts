import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of burst cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Number of radial spoke lines per burst.
  { type: 'slider', key: 'spokeCount', label: 'Spoke Count', min: 6, max: 24, step: 1, defaultValue: 12 },
  // Stroke width of spokes and ring in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 4, step: 0.5, defaultValue: 1.5 },
  // Granularity scales the burst size (tiling).
  granularityParam({ label: 'Burst Size' }),
];

/**
 * Radial Ring Burst Grid — a grid where every cell holds a ring crossed by
 * radial spokes, like a row of sunburst medallions.
 */
// scheme-mode: semantic — bg + fgColors cycle per cell
export const radialRingBurstGrid: PatternGenerator = {
  name: 'radial-ring-burst-grid',
  displayName: 'Radial Ring Burst Grid',
  description: 'A grid of ring medallions crossed by radial spokes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const spokeCount = Math.round(getParam(options, paramDefs, 'spokeCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.lineWidth = lineWidth;

    const radius = cell * 0.44;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.strokeStyle = fgColors[wrapIndex(offset + col + row, fgColors.length)];
        for (let s = 0; s < spokeCount; s++) {
          const a = (s / spokeCount) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
