import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'headerContrast',
    label: 'Header Contrast',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.2,
  },
];

/**
 * Flemish-bond brick — the decorative masonry bond that alternates a long
 * "stretcher" and a short "header" within every course, with headers centred
 * over the joints below. Headers are tinted distinctly from stretchers.
 */
// scheme-mode: semantic — bg = grout, fgColors = brick tints
export const flemishBondBrick: PatternGenerator = {
  name: 'flemish-bond-brick',
  displayName: 'Flemish Bond Brick',
  description: 'Alternating stretcher and header bricks per course',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');
    const headerContrast = getParam(options, paramDefs, 'headerContrast');

    const brickH = Math.max(6, height / 12 / granularity);
    const headerW = brickH * 1.1;
    const stretcherW = brickH * 2.4;
    // One repeat = stretcher + header.
    const unitW = stretcherW + headerW;

    const { ox, oy } = centeredGridOrigin(width, height, brickH);
    const rows = Math.ceil(height / brickH) + 4;
    const cols = Math.ceil(width / unitW) + 4;

    for (let row = -2; row < rows; row++) {
      const y = row * brickH + oy;
      // Shift alternate courses by half a unit so headers sit over joints.
      const rowOffset = row % 2 === 0 ? 0 : unitW / 2;
      for (let col = -2; col < cols; col++) {
        const xBase = col * unitW + ox - rowOffset;
        const tint = rand();
        const stretcherBase = fgColors[Math.floor(tint * fgColors.length) % fgColors.length];
        const headerBase = fgColors[(Math.floor(tint * fgColors.length) + 1) % fgColors.length];

        // Stretcher brick.
        const sx = xBase;
        if (sx <= width + unitW && y <= height + brickH) {
          ctx.fillStyle = darken(stretcherBase, 0.9 + tint * 0.15);
          ctx.fillRect(
            sx + groutWidth / 2,
            y + groutWidth / 2,
            stretcherW - groutWidth,
            brickH - groutWidth,
          );
        }
        // Header brick.
        const hx = xBase + stretcherW;
        if (hx <= width + unitW && y <= height + brickH) {
          ctx.fillStyle = darken(headerBase, 1 - headerContrast);
          ctx.fillRect(
            hx + groutWidth / 2,
            y + groutWidth / 2,
            headerW - groutWidth,
            brickH - groutWidth,
          );
        }
      }
    }
  },
};
