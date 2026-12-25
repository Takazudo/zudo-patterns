import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Glyph Granularity' }),
  {
    key: 'density',
    label: 'Stroke Density',
    type: 'slider',
    min: 0.25,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.45,
  },
  {
    key: 'cellsPerGlyph',
    label: 'Glyph Cells',
    type: 'select',
    options: [
      { value: 4, label: '4x4' },
      { value: 5, label: '5x5' },
      { value: 6, label: '6x6' },
    ],
    defaultValue: 5,
    advanced: true,
  },
];

/**
 * Kufic Grid — square-kufic style blocky meander glyph grid.
 * Each glyph block is a small grid of square modules selected by a seeded mask
 * with horizontal/vertical mirror symmetry, evoking the blocky square-Kufic script.
 */
// scheme-mode: semantic — bg + glyph block colors from fg pool
export const kuficGrid: PatternGenerator = {
  name: 'kufic-grid',
  displayName: 'Kufic Grid',
  description: 'Grid of blocky, angular glyph-like shapes inspired by square Kufic calligraphy, mirrored into a maze of interlocking right angles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const n = Math.round(getParam(options, paramDefs, 'cellsPerGlyph'));

    const glyph = Math.max(width, height) / 5 / granularity;
    const module = glyph / n;
    const cols = Math.ceil(width / glyph) + 4;
    const rows = Math.ceil(height / glyph) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, glyph);

    const half = Math.ceil(n / 2);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const gx = col * glyph + ox;
        const gy = row * glyph + oy;

        const colorIdx = Math.floor(rand() * fgColors.length);
        const glyphColor = fgColors[colorIdx % fgColors.length];

        // Build a symmetric mask. Consume rand() unconditionally over the
        // quadrant cells so the PRNG stream is stable regardless of offscreen.
        const mask: boolean[][] = [];
        for (let r = 0; r < half; r++) {
          mask[r] = [];
          for (let c = 0; c < half; c++) {
            mask[r][c] = rand() < density;
          }
        }

        if (gx < -glyph || gx > width + glyph || gy < -glyph || gy > height + glyph) continue;

        ctx.fillStyle = glyphColor;
        for (let r = 0; r < n; r++) {
          for (let c = 0; c < n; c++) {
            const mr = r < half ? r : n - 1 - r;
            const mc = c < half ? c : n - 1 - c;
            if (mask[mr][mc]) {
              ctx.fillRect(
                gx + c * module + 0.5,
                gy + r * module + 0.5,
                module - 1,
                module - 1,
              );
            }
          }
        }

        // Border frame for the meander block.
        ctx.strokeStyle = withAlpha(fgColors[(colorIdx + 1) % fgColors.length], 0.5);
        ctx.lineWidth = Math.max(1, module * 0.25);
        ctx.strokeRect(gx + module * 0.5, gy + module * 0.5, glyph - module, glyph - module);
      }
    }
  },
};
