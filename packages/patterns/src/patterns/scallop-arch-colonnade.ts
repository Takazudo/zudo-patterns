import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Arch Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of scalloped lobes along each arch span.
    key: 'lobeCount',
    label: 'Scallop Lobes',
    type: 'slider',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
  {
    // Arch rise as a fraction of bay width (how tall the arches spring).
    key: 'rise',
    label: 'Arch Rise',
    type: 'slider',
    min: 0.4,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
];

const BASE_BAY = 40;

/**
 * Scalloped Arches — rows of arcaded arches whose underside is a run of small
 * scallop lobes (a multifoil / scalloped-arch colonnade). Each tier is a solid
 * band cut by the scalloped arch soffits of the tier below.
 */
// scheme-mode: semantic — bg from palette[0]; arch bands from fg pool
export const scallopArchColonnade: PatternGenerator = {
  name: 'scallop-arch-colonnade',
  displayName: 'Scallop Arch Colonnade',
  description: 'Tiered arcade of scalloped multifoil arches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bayWidth = Math.max(10, BASE_BAY * granularity);
    const lobeCount = Math.max(2, Math.round(getParam(options, paramDefs, 'lobeCount')));
    const rise = getParam(options, paramDefs, 'rise');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowHeight = bayWidth * rise;
    const { ox } = centeredGridOrigin(width, height, bayWidth);
    const { oy } = centeredGridOrigin(width, height, rowHeight);

    const rows = Math.ceil(height / rowHeight) + 4;
    const cols = Math.ceil(width / bayWidth) + 4;

    const lobeW = bayWidth / lobeCount;
    const lobeR = lobeW * 0.5;

    for (let row = -2; row < rows; row++) {
      const topY = row * rowHeight + oy;
      const xShift = (row & 1) ? bayWidth * 0.5 : 0;
      // rand() consumed once per row unconditionally.
      const hueJog = Math.floor(rand() * 2);

      for (let col = -2; col < cols; col++) {
        const x0 = col * bayWidth + ox + xShift;
        if (x0 + bayWidth < 0 || x0 > width) continue;

        ctx.fillStyle = fgColors[wrapIndex(row + col + colorOffset + hueJog, fgColors.length)];
        ctx.beginPath();
        // Solid band from this tier's top down to its scalloped soffit edge.
        ctx.moveTo(x0, topY);
        ctx.lineTo(x0 + bayWidth, topY);
        ctx.lineTo(x0 + bayWidth, topY + rowHeight - lobeR);
        // Scalloped soffit: a run of downward lobe bumps, right→left.
        for (let l = lobeCount - 1; l >= 0; l--) {
          const cx = x0 + (l + 0.5) * lobeW;
          ctx.arc(cx, topY + rowHeight - lobeR, lobeR, 0, Math.PI, false);
        }
        ctx.lineTo(x0, topY);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
