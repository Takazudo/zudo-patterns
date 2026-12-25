import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of link cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Link Count', min: 4, max: 16, step: 1, defaultValue: 9 },
  // Ring radius relative to the cell so adjacent links overlap.
  { type: 'slider', key: 'ringRatio', label: 'Link Size', min: 0.3, max: 0.6, step: 0.01, defaultValue: 0.48 },
  // Stroke width of each chain link in px.
  { type: 'slider', key: 'lineWidth', label: 'Link Width', min: 2, max: 8, step: 0.5, defaultValue: 4 },
  // Granularity scales the chain spacing (tiling).
  granularityParam({ label: 'Link Spacing' }),
];

/**
 * Ring Chain Links — interlocking rings on offset rows so adjacent links
 * overlap into a continuous chainmail-like net.
 */
// scheme-mode: semantic — bg + fgColors cycle across links
export const ringChainLinks: PatternGenerator = {
  name: 'ring-chain-links',
  displayName: 'Ring Chain Links',
  description: 'Interlocking rings forming a chainmail-like link net',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const ringRatio = getParam(options, paramDefs, 'ringRatio');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.lineWidth = lineWidth;

    const radius = cell * ringRatio;
    // Half-cell vertical step so rows interleave like a chain.
    for (let row = -2; row < rows * 2; row++) {
      const shift = (((row % 2) + 2) % 2) * 0.5;
      for (let col = -2; col < cols; col++) {
        const cx = (col + shift) * cell + ox + cell / 2;
        const cy = row * (cell / 2) + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.strokeStyle = fgColors[wrapIndex(offset + col + row, fgColors.length)];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
