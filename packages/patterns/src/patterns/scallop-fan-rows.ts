import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Fan Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of concentric ribs drawn inside each fanned scallop.
    key: 'ribCount',
    label: 'Fan Ribs',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
  {
    // Vertical row pitch as a fraction of fan radius (overlap tightness).
    key: 'rowPitch',
    label: 'Row Pitch',
    type: 'slider',
    min: 0.5,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.85,
    advanced: true,
  },
];

const BASE_RADIUS = 30;

/**
 * Scallop Fan Rows — overlapping shingle rows where each scallop cap is drawn
 * as a nested fan of concentric arc ribs, giving a hand-fanned seashell look
 * distinct from the flat solid caps of `scallops`.
 */
// scheme-mode: semantic — bg from palette[0]; fan ribs from fg pool
export const scallopFanRows: PatternGenerator = {
  name: 'scallop-fan-rows',
  displayName: 'Scallop Fan Rows',
  description: 'Shingled scallop rows with concentric fanned arc ribs per cap',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const radius = Math.max(6, BASE_RADIUS * granularity);
    const ribCount = Math.max(1, Math.round(getParam(options, paramDefs, 'ribCount')));
    const rowPitch = getParam(options, paramDefs, 'rowPitch');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowStep = radius * rowPitch;
    const colStep = radius * 2;

    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const rows = Math.ceil(height / rowStep) + 4;
    const cols = Math.ceil(width / colStep) + 4;

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + oy;
      const xShift = (row & 1) ? radius : 0;
      // Consume rand() unconditionally to keep the PRNG stream stable.
      const jitter = rand();

      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + ox + xShift;
        if (cx + radius < 0 || cx - radius > width) continue;

        // Solid base cap, then nested lighter ribs fanning inward.
        const baseColor = fgColors[wrapIndex(row + col + colorOffset, fgColors.length)];
        ctx.fillStyle = baseColor;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, Math.PI, 2 * Math.PI);
        ctx.closePath();
        ctx.fill();

        for (let r = 1; r <= ribCount; r++) {
          const rr = radius * (1 - r / (ribCount + 1));
          const ribColor = fgColors[wrapIndex(row + col + colorOffset + r + Math.floor(jitter * 2), fgColors.length)];
          ctx.strokeStyle = ribColor;
          ctx.lineWidth = Math.max(1, radius * 0.06);
          ctx.beginPath();
          ctx.arc(cx, cy, rr, Math.PI, 2 * Math.PI);
          ctx.stroke();
        }
      }
    }
  },
};
