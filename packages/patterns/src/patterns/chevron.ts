import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { lerpColor } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rowHeight',
    // Pattern Granularity Refactor (pgen#2099): relabelled as granularity control (A-type).
    // Former zoom read (/ zoom) is dropped; slider value now encodes zoom-folded size.
    label: 'Row Height (Granularity)',
    type: 'slider',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'gradientSteps',
    label: 'Gradient Steps',
    type: 'slider',
    min: 0,
    max: 20,
    step: 1,
    defaultValue: 0,
  },
  {
    // Stripe-width wobble strength — rng-scalar: was 0.05 + rand()*0.10 (range 0.05..0.15).
    // Exposed as a slider with seedRandomize: true.
    key: 'wobbleStrength',
    label: 'Wobble Strength',
    type: 'slider',
    min: 0,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.05,
    advanced: true,
  },
  {
    // Number of V apexes across the canvas width. hardcoded-const: was 1 (single V).
    // Range 1..8; step 1.
    key: 'apexCount',
    label: 'Apex Count',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 1,
    advanced: true,
  },
];

/**
 * Zigzag/chevron stripes with gradient color transitions between rows.
 * Draws V-shaped bands across the canvas, each row using a different
 * palette color with smooth gradients between adjacent rows.
 */
// scheme-mode: semantic — bg + zigzag stripe colors from fg pool
export const chevron: PatternGenerator = {
  name: 'chevron',
  displayName: 'Chevron',
  description: 'Zigzag V-shaped stripes with smooth color gradients between rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Chevron parameters
    // Pattern Granularity Refactor (pgen#2099): rowHeight slider is now the granularity
    // control (A-type relabel). The former / zoom is dropped; at default rowHeight=16
    // output is byte-identical to old zoom=1.
    const rowHeight = Math.max(width, height) / getParam(options, paramDefs, 'rowHeight');
    const apexCount = Math.max(1, Math.round(getParam(options, paramDefs, 'apexCount')));

    // Seed-based stripe width wobble factor — rng-scalar param (seedRandomize: true).
    const wobbleStrength = getParam(options, paramDefs, 'wobbleStrength');

    // Build color sequence by cycling and shuffling palette colors
    const colorSequence: string[] = [];
    const shuffled = shuffleArray(fgColors, rand);
    // Repeat enough to fill the canvas
    const rowCount = Math.ceil(height / rowHeight) + 4;
    // Pre-compute per-row wobble factors
    const rowWobble: number[] = [];
    for (let i = 0; i < rowCount; i++) {
      colorSequence.push(shuffled[i % shuffled.length]);
      rowWobble.push(1 + (rand() * 2 - 1) * wobbleStrength);
    }

    // Number of sub-rows for gradient between each chevron band
    const gradientStepsParam = getParam(options, paramDefs, 'gradientSteps');
    const gradientSteps = gradientStepsParam > 0 ? gradientStepsParam : Math.max(4, Math.ceil(rowHeight / 3));
    const subRowHeight = rowHeight / gradientSteps;

    // Anchor the chevron row phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowHeight);
    // Draw chevron rows from top to bottom
    // Track cumulative Y to account for wobbled row heights (start with phase offset)
    let cumulativeY = -2 * rowHeight + oy;
    for (let row = -2; row < rowCount; row++) {
      const currentColor = colorSequence[wrapIndex(row, colorSequence.length)];
      const nextColor = colorSequence[wrapIndex(row + 1, colorSequence.length)];

      const wobbleIdx = wrapIndex(row, rowWobble.length);
      const wobbledRowHeight = rowHeight * rowWobble[wobbleIdx];
      const wobbledSubRowHeight = wobbledRowHeight / gradientSteps;

      for (let step = 0; step < gradientSteps; step++) {
        const t = step / gradientSteps;
        const color = lerpColor(currentColor, nextColor, t);

        const baseY = cumulativeY + step * wobbledSubRowHeight;

        // Draw the V-shape (chevron) as a filled polygon.
        // With apexCount > 1, a zigzag pattern is drawn with multiple V-apexes.
        ctx.fillStyle = color;
        ctx.beginPath();

        const y0 = baseY;
        const y1 = baseY + wobbledSubRowHeight;
        const segW = width / apexCount;

        // Top edge of sub-row: zigzag of V shapes
        ctx.moveTo(0, y0 + wobbledRowHeight);
        for (let a = 0; a < apexCount; a++) {
          ctx.lineTo((a + 0.5) * segW, y0);
          ctx.lineTo((a + 1) * segW, y0 + wobbledRowHeight);
        }

        // Bottom edge of sub-row: zigzag shifted down (traversed right-to-left)
        for (let a = apexCount - 1; a >= 0; a--) {
          ctx.lineTo((a + 1) * segW, y1 + wobbledRowHeight);
          ctx.lineTo((a + 0.5) * segW, y1);
          ctx.lineTo(a * segW, y1 + wobbledRowHeight);
        }

        ctx.closePath();
        ctx.fill();
      }
      cumulativeY += wobbledRowHeight;
    }
  },
};
