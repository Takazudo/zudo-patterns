import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'hexSize', label: 'Hex Size', type: 'slider', min: 10, max: 60, step: 1, defaultValue: 26 },
  { key: 'jitter', label: 'Jitter', type: 'slider', min: 0, max: 0.6, step: 0.02, defaultValue: 0.22 },
  { key: 'shrink', label: 'Cell Gap', type: 'slider', min: 0, max: 0.4, step: 0.02, defaultValue: 0.12 },
  granularityParam(),
];

/**
 * Hexagonal cell jitter — a flat-top hex grid where each cell's vertices are
 * randomly nudged, breaking the rigid honeycomb into an irregular hand-drawn
 * cell mosaic. Granularity divides hex size (larger hexes). Grid over-scans the
 * canvas; no per-pixel work.
 */
// scheme-mode: semantic — bg + jittered hex-cell colors from fg pool
export const hexCellJitter: PatternGenerator = {
  name: 'hex-cell-jitter',
  displayName: 'Hex Cell Jitter',
  description: 'Irregular honeycomb of randomly jittered hexagonal cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const size = Math.max(4, getParam(options, paramDefs, 'hexSize') / granularity);
    const jitter = getParam(options, paramDefs, 'jitter');
    const shrink = getParam(options, paramDefs, 'shrink');

    // Flat-top hex metrics.
    const hexW = size * 2;
    const hexH = Math.sqrt(3) * size;
    const colStep = hexW * 0.75;
    const cols = Math.ceil(width / colStep) + 3;
    const rows = Math.ceil(height / hexH) + 3;
    const drawR = size * (1 - shrink);

    let ci = 0;
    for (let col = -1; col < cols; col++) {
      for (let row = -1; row < rows; row++) {
        const cx = col * colStep;
        const cy = row * hexH + (col % 2 === 0 ? 0 : hexH / 2);
        ci++;
        // Always consume two rand() draws for stable PRNG (offset even if offscreen).
        const jx = (rand() * 2 - 1) * jitter * size;
        const jy = (rand() * 2 - 1) * jitter * size;
        if (cx < -hexW || cx > width + hexW || cy < -hexH || cy > height + hexH) continue;
        const px = cx + jx;
        const py = cy + jy;
        ctx.fillStyle = fgColors[ci % fgColors.length];
        ctx.beginPath();
        for (let v = 0; v < 6; v++) {
          const ang = (Math.PI / 3) * v;
          const vx = px + drawR * Math.cos(ang);
          const vy = py + drawR * Math.sin(ang);
          if (v === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
