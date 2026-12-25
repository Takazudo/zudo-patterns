import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'ringSize',
    label: 'Ring Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    // Overlap fraction of horizontally-linked rings. was 0.45.
    key: 'overlap',
    label: 'Overlap',
    type: 'slider',
    min: 0.2,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.45,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.75,
    max: 5,
    step: 0.25,
    defaultValue: 2,
  },
  colorOffsetParam(),
];

/**
 * Wachigai — the linked-rings crest motif: rows of equal circles overlapping
 * their neighbours like a chain-mail of interlocked loops. Adjacent rows are
 * brick-offset so every ring threads through four diagonal partners.
 */
// scheme-mode: semantic — bg fill + interlocked ring strokes cycled from fg pool
export const wachigai: PatternGenerator = {
  name: 'wachigai',
  displayName: 'Wachigai',
  description: 'The linked-rings crest — rows of equal circles overlapping their neighbours into a chain-mail of interlocked loops, brick-offset so each ring threads four partners.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'ringSize');
    const overlap = getParam(options, paramDefs, 'overlap');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.04);
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const r = cell * 0.55;
    const stepX = r * 2 * (1 - overlap);
    const stepY = r * (1 - overlap) * 1.6;

    const { ox } = centeredGridOrigin(width, height, stepX);
    const { oy } = centeredGridOrigin(width, height, stepY);
    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    ctx.lineWidth = lw;

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * stepX + (row % 2 === 0 ? 0 : stepX / 2) + ox;
        const cy = row * stepY + oy;
        const wobble = rand() * 0.001; // unconditional rand() for PRNG stability
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          idx++;
          continue;
        }
        ctx.strokeStyle = pick(idx);
        ctx.beginPath();
        ctx.arc(cx, cy, r + wobble, 0, Math.PI * 2);
        ctx.stroke();
        idx++;
      }
    }
  },
};
