import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Width of each vertical column band; alternating columns carry coarse vs fine teeth.
    key: 'columnWidth',
    label: 'Column Width',
    type: 'slider',
    min: 12,
    max: 64,
    step: 2,
    defaultValue: 28,
  },
  {
    // Number of zigzag teeth down a COARSE column over the canvas height.
    key: 'coarseTeeth',
    label: 'Coarse Teeth',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    // Frequency multiplier for FINE columns: fine teeth = coarse × this factor.
    key: 'frequencyRatio',
    label: 'Frequency Ratio',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  {
    // Horizontal reach of each zigzag tooth as a fraction of column width.
    key: 'toothDepth',
    label: 'Tooth Depth',
    type: 'slider',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
];

/**
 * Interleaved Frequency Chevrons — vertical column bands where alternating
 * columns carry a COARSE zigzag (few large teeth) and a FINE zigzag (the same
 * shape at a higher frequency multiple). The two interleaved frequencies create
 * a beat-like rhythm across the canvas: wide arrowheads next to tightly packed
 * ones. Distinct from a plain double-zigzag (two superimposed lines) — here the
 * frequencies are spatially separated per column, not stacked.
 */
// scheme-mode: semantic — bg + per-column zigzag strokes from fg pool
export const interleavedFrequencyChevrons: PatternGenerator = {
  name: 'interleaved-frequency-chevrons',
  displayName: 'Interleaved Frequency Chevrons',
  description:
    'Vertical columns alternating coarse and high-frequency zigzag teeth, interleaving two chevron frequencies into a beat-like rhythm of wide and tightly packed arrowheads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const columnWidth = getParam(options, paramDefs, 'columnWidth') / granularity;
    const coarseTeeth = Math.max(1, Math.round(getParam(options, paramDefs, 'coarseTeeth')));
    const frequencyRatio = Math.max(2, Math.round(getParam(options, paramDefs, 'frequencyRatio')));
    const toothDepth = getParam(options, paramDefs, 'toothDepth');

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, columnWidth * 0.12);

    // Extend +4 columns beyond the right edge to avoid a gap.
    const colCount = Math.ceil(width / columnWidth) + 4;
    const reach = columnWidth * toothDepth;

    for (let c = 0; c < colCount; c++) {
      // Consume rand() unconditionally to keep the PRNG sequence stable.
      const colorPick = rand();

      const isFine = c % 2 === 1;
      const teeth = isFine ? coarseTeeth * frequencyRatio : coarseTeeth;
      const toothH = height / teeth;

      // Column centre line; teeth swing left/right around it.
      const cx = c * columnWidth + columnWidth / 2;
      const left = cx - reach / 2;
      const right = cx + reach / 2;

      ctx.strokeStyle = fgColors[(c + Math.floor(colorPick * fgColors.length)) % fgColors.length];
      ctx.beginPath();

      // Draw the zigzag from above the top edge to below the bottom (pad ±1 tooth).
      for (let t = -1; t <= teeth + 1; t++) {
        const y = t * toothH;
        const x = t % 2 === 0 ? right : left;
        if (t === -1) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
