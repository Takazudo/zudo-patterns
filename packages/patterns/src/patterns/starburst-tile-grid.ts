import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of starburst tiles across the canvas at granularity 1.
  { type: 'slider', key: 'burstCount', label: 'Burst Count', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Number of radiating spikes per starburst.
  { type: 'slider', key: 'spikes', label: 'Spikes', min: 6, max: 20, step: 1, defaultValue: 12 },
  // Granularity scales the burst cell size (tiling).
  granularityParam({ label: 'Burst Size' }),
];

/**
 * Starburst Tile Grid — a grid of radiating starburst spikes drawn from each
 * cell center, a mid-century sunburst icon repeated as a tile.
 */
// scheme-mode: minimal-2 — one fg ray color over open bg
export const starburstTileGrid: PatternGenerator = {
  name: 'starburst-tile-grid',
  displayName: 'Starburst Tile Grid',
  description: 'A grid of radiating starburst spikes from each cell center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const burstCount = Math.round(getParam(options, paramDefs, 'burstCount'));
    const spikes = Math.round(getParam(options, paramDefs, 'spikes'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / burstCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const r = cell * 0.45;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.fillStyle = color;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.beginPath();
        for (let s = 0; s < spikes; s++) {
          const a0 = (s / spikes) * Math.PI * 2;
          const aw = (Math.PI / spikes) * 0.5;
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a0 - aw) * r, cy + Math.sin(a0 - aw) * r);
          ctx.lineTo(cx + Math.cos(a0 + aw) * r, cy + Math.sin(a0 + aw) * r);
          ctx.closePath();
        }
        ctx.fill();
      }
    }
  },
};
