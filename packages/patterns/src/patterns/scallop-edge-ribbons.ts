import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Ribbon Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of scallop bumps along each ribbon's bottom edge per canvas width.
    key: 'scallopCount',
    label: 'Scallops Per Row',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
    advanced: true,
  },
  {
    // Scallop bump depth as a fraction of its width.
    key: 'depth',
    label: 'Scallop Depth',
    type: 'slider',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
    advanced: true,
  },
];

const BASE_ROW = 22;

/**
 * Scallop-Edge Rows — flat horizontal ribbons whose lower edge is a run of
 * scalloped semicircle bumps (a scalloped hem). Alternate rows phase-shift half
 * a scallop so the lobes nest, like layered scalloped trim.
 */
// scheme-mode: semantic — bg from palette[0]; scalloped ribbons from fg pool
export const scallopEdgeRibbons: PatternGenerator = {
  name: 'scallop-edge-ribbons',
  displayName: 'Scallop Edge Ribbons',
  description: 'Flat ribbon rows finished with nested scalloped semicircle hems',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowHeight = Math.max(8, BASE_ROW * granularity);
    const scallopCount = Math.max(4, Math.round(getParam(options, paramDefs, 'scallopCount')));
    const depth = getParam(options, paramDefs, 'depth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const { oy } = centeredGridOrigin(width, height, rowHeight);

    const rows = Math.ceil(height / rowHeight) + 4;
    const lobeW = width / scallopCount;
    const lobeR = (lobeW * 0.5);
    const lobeDepth = lobeR * 2 * depth;

    for (let row = -2; row < rows; row++) {
      const topY = row * rowHeight + oy;
      const xShift = (row & 1) ? lobeW * 0.5 : 0;
      // rand() consumed once per row unconditionally.
      const hueJog = Math.floor(rand() * 2);

      ctx.fillStyle = fgColors[wrapIndex(row + colorOffset + hueJog, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(-lobeW, topY);
      ctx.lineTo(width + lobeW, topY);
      ctx.lineTo(width + lobeW, topY + rowHeight - lobeDepth);
      // Scalloped bottom edge, right→left, as semicircular bumps.
      const span = width + lobeW * 2;
      const lobes = Math.ceil(span / lobeW) + 2;
      for (let l = lobes; l >= 0; l--) {
        const cx = -lobeW + l * lobeW + xShift;
        ctx.arc(cx, topY + rowHeight - lobeDepth, lobeR * depth + lobeR * 0.4, 0, Math.PI, false);
      }
      ctx.lineTo(-lobeW, topY);
      ctx.closePath();
      ctx.fill();
    }
  },
};
