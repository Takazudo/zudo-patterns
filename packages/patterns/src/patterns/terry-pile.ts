import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'loopDensity',
    label: 'Loop Density',
    min: 0.5,
    max: 2,
    step: 0.1,
    defaultValue: 1,
  },
];

/**
 * Pile Loop Terry — dense offset grid of tiny raised thread loops.
 * Each loop is a small U-shape or arch stamp suggesting soft terry-cloth pile.
 */
// scheme-mode: semantic
export const terryPile: PatternGenerator = {
  name: 'terry-pile',
  displayName: 'Pile Loop Terry',
  description: 'Looped terry-cloth pile, rows of tiny raised thread loops standing up from the ground weave to give the soft nubby surface of a bath towel.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const loopDensity = getParam(options, paramDefs, 'loopDensity');

    const loopSize = Math.max(4, Math.round((Math.min(width, height) / 20) / granularity));
    const spacingX = Math.max(3, Math.round(loopSize / loopDensity));
    const spacingY = Math.max(3, Math.round(loopSize * 0.9 / loopDensity));

    const cols = Math.ceil(width / spacingX) + 4;
    const rows = Math.ceil(height / spacingY) + 4;

    const { ox } = centeredGridOrigin(width, height, spacingX);
    const { oy } = centeredGridOrigin(width, height, spacingY);

    ctx.lineWidth = Math.max(1.5, loopSize * 0.18);
    ctx.lineCap = 'round';

    let colorCycle = 0;
    for (let row = -2; row < rows; row++) {
      // Offset every other row (half-drop)
      const xOffset = (row % 2 === 0) ? 0 : spacingX / 2;

      for (let col = -2; col < cols; col++) {
        const cx = col * spacingX + xOffset + ox;
        const cy = row * spacingY + oy;

        if (cx < -loopSize || cx > width + loopSize || cy < -loopSize || cy > height + loopSize) {
          // Still consume rand for unconditional PRNG
          const _colorIdx = Math.floor(rand() * fgColors.length);
          const _lightRand = rand();
          continue;
        }

        const colorIdx = Math.floor(rand() * fgColors.length);
        const lightRand = rand();
        const baseColor = fgColors[colorIdx % fgColors.length];
        const loopColor = lightRand > 0.5 ? lighten(baseColor, 0.15) : darken(baseColor, 0.9);

        // Draw loop as an arch: a small U-shape standing up from the ground row
        const loopW = loopSize * 0.6;
        const loopH = loopSize * 0.7;
        const baseY = cy + spacingY * 0.3;

        ctx.strokeStyle = loopColor;
        ctx.beginPath();
        ctx.moveTo(cx - loopW / 2, baseY);
        ctx.bezierCurveTo(
          cx - loopW / 2, baseY - loopH,
          cx + loopW / 2, baseY - loopH,
          cx + loopW / 2, baseY,
        );
        ctx.stroke();

        // Small highlight dot at top of loop
        ctx.fillStyle = lighten(baseColor, 0.25);
        ctx.beginPath();
        ctx.arc(cx, baseY - loopH + loopSize * 0.1, Math.max(1, loopSize * 0.1), 0, Math.PI * 2);
        ctx.fill();

        colorCycle++;
      }
    }
  },
};
