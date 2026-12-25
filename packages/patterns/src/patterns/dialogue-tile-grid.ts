import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of dialogue boxes across the canvas width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 2, max: 8, step: 1, defaultValue: 4 },
  // Box footprint within its cell (1 = touching, 0.7 = airy gaps).
  { type: 'slider', key: 'boxFill', label: 'Box Fill', min: 0.55, max: 0.92, step: 0.02, defaultValue: 0.82 },
  // Corner radius as a fraction of the box's short side.
  { type: 'slider', key: 'corner', label: 'Corner Round', min: 0.05, max: 0.45, step: 0.02, defaultValue: 0.22 },
  // Outline thickness as a fraction of the box short side.
  { type: 'slider', key: 'outline', label: 'Outline Weight', min: 0.015, max: 0.07, step: 0.005, defaultValue: 0.035 },
  // Granularity divides the cell size: higher = smaller, denser boxes.
  granularityParam({ label: 'Density' }),
];

/**
 * Dialogue Tile Grid — rounded-rectangle dialogue boxes arranged in a soft,
 * gently staggered grid. Each box is STROKED with a short pointer notch on its
 * lower edge, leaving the center open for a photo behind and text on top.
 */
// scheme-mode: semantic — bg base, box outlines from fg pool
export const dialogueTileGrid: PatternGenerator = {
  name: 'dialogue-tile-grid',
  displayName: 'Dialogue Tile Grid',
  description: 'Soft grid of rounded-rectangle dialogue boxes with open centers and pointer notches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const boxFill = getParam(options, paramDefs, 'boxFill');
    const corner = getParam(options, paramDefs, 'corner');
    const outline = getParam(options, paramDefs, 'outline');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Tiling pattern: divide the cell size by granularity (higher = denser).
    const cell = Math.max(8, width / cols / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;
    const start = Math.floor(rand() * fgColors.length);

    const bw = cell * boxFill;
    const bh = cell * boxFill * 0.74;
    const r = Math.min(bw, bh) * corner;

    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, Math.min(bw, bh) * outline);

    for (let row = -2; row < nRows; row++) {
      for (let col = -2; col < nCols; col++) {
        // Gentle per-row brick stagger + tiny jitter for a hand-laid feel.
        const jitter = (rand() - 0.5) * cell * 0.08;
        const stagger = (row & 1) * cell * 0.18;
        const cx = col * cell + ox + cell / 2 + stagger + jitter;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.strokeStyle = fgColors[wrapIndex(start + col + row * 2, fgColors.length)];
        const x = cx - bw / 2;
        const y = cy - bh / 2;

        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + bw - r, y);
        ctx.arcTo(x + bw, y, x + bw, y + r, r);
        ctx.lineTo(x + bw, y + bh - r);
        ctx.arcTo(x + bw, y + bh, x + bw - r, y + bh, r);
        // Pointer notch dipping below the lower edge, slightly off-center.
        const notchX = x + bw * 0.34;
        const notchW = bw * 0.14;
        ctx.lineTo(notchX + notchW, y + bh);
        ctx.lineTo(notchX + notchW * 0.4, y + bh + bh * 0.28);
        ctx.lineTo(notchX, y + bh);
        ctx.lineTo(x + r, y + bh);
        ctx.arcTo(x, y + bh, x, y + bh - r, r);
        ctx.lineTo(x, y + r);
        ctx.arcTo(x, y, x + r, y, r);
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
