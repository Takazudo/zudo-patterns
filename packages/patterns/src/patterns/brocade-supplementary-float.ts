import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'groundCount',
    label: 'Ground Threads',
    min: 12,
    max: 64,
    step: 1,
    defaultValue: 36,
  },
  {
    // Repeat period (in ground cells) of the supplementary-weft brocade motif.
    type: 'slider',
    key: 'motifRepeat',
    label: 'Motif Repeat',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    // Size of the raised supplementary float diamond, as a share of the repeat.
    type: 'slider',
    key: 'floatSize',
    label: 'Float Size',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Brocade supplementary float — a tight tabby ground weave overlaid with a
 * grid of raised supplementary-weft motifs (small diamond medallions that
 * "float" above the cloth, as in figured brocade and lampas). The ground is a
 * fine two-tone interlace; the brocade diamonds are drawn back-to-front with a
 * darker shadow tier so the supplementary floats read as lifted off the ground.
 */
// scheme-mode: semantic — bg + tabby ground interlace with raised fg brocade floats
export const brocadeSupplementaryFloat: PatternGenerator = {
  name: 'brocade-supplementary-float',
  displayName: 'Brocade Supplementary Float',
  description:
    'Tabby ground weave with a grid of raised diamond supplementary-weft brocade floats lifted off the cloth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const groundCount = Math.max(2, Math.round(getParam(options, paramDefs, 'groundCount')));
    const motifRepeat = Math.max(2, Math.round(getParam(options, paramDefs, 'motifRepeat')));
    const floatSize = getParam(options, paramDefs, 'floatSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / groundCount / granularity;

    // Ground tabby tones + the brocade float color and its shadow tier.
    const warpColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const weftColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const floatColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const shadowColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Pass 1 — the tabby ground interlace.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        const overUnder = (((col + row) % 2) + 2) % 2 === 0;
        ctx.fillStyle = overUnder ? warpColor : weftColor;
        ctx.fillRect(x, y, cell, cell);
      }
    }

    // Pass 2 — the raised supplementary-weft brocade diamonds on the repeat grid.
    const motifPx = motifRepeat * cell;
    const half = (motifPx * floatSize) / 2;
    const mCols = Math.ceil(width / motifPx) + 4;
    const mRows = Math.ceil(height / motifPx) + 4;
    const { ox: mox, oy: moy } = centeredGridOrigin(width, height, motifPx);

    const drawDiamond = (cx: number, cy: number, r: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r, cy);
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -2; row < mRows; row++) {
      for (let col = -2; col < mCols; col++) {
        const cx = col * motifPx + mox + motifPx / 2;
        const cy = row * motifPx + moy + motifPx / 2;
        // Keep a draw per motif cell for PRNG stability across param changes.
        const wobble = rand();
        if (cx < -motifPx || cx > width + motifPx || cy < -motifPx || cy > height + motifPx)
          continue;
        // Shadow tier first (painter's algorithm) so the float sits proud.
        const off = cell * 0.4;
        drawDiamond(cx + off, cy + off, half * (0.9 + wobble * 0.1), shadowColor);
        drawDiamond(cx, cy, half, floatColor);
      }
    }
  },
};
