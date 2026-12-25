import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'knotsAcross',
    label: 'Knots Across',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 0.05,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.11,
  },
  {
    type: 'slider',
    key: 'lobeStretch',
    label: 'Lobe Stretch',
    min: 0.5,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.9,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Figure-Eight Knot Chain — rows of savoy (figure-eight) knots laced into bands.
 *
 * Each knot is a cord traced as two overlapping lobes crossing twice at its waist;
 * adjacent knots interlink so the running cord weaves continuously along every band.
 * Over/under is rendered by drawing the under-strand first with a darkened-fg cast
 * shadow, then the over-strand on top at each waist crossing.
 */
// scheme-mode: semantic — bg + cord colors from fg pool
export const figureEightKnotChain: PatternGenerator = {
  name: 'figure-eight-knot-chain',
  displayName: 'Figure-Eight Knot Chain',
  description:
    'Bands of laced figure-eight savoy knots whose cords cross twice at each waist and interlink with their neighbours, the running strand weaving over and under along the chain.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const knotsAcross = Math.max(2, Math.round(getParam(options, paramDefs, 'knotsAcross')));
    const cordWidthFrac = getParam(options, paramDefs, 'cordWidth');
    const lobeStretch = getParam(options, paramDefs, 'lobeStretch');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Knot cell width drives the tile scale; rows reuse the same square cell.
    const cell = width / knotsAcross / granularity;
    const cord = cell * cordWidthFrac;
    const lobeR = (cell / 2) * lobeStretch;

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Per-knot color rotation — consume rand() unconditionally for PRNG stability.
        const pick = Math.floor(rand() * fgColors.length);
        const cordColor = fgColors[pick % fgColors.length];
        const shadow = darken(cordColor, 0.4);

        // Two lobes left & right of the waist; the waist sits at the cell centre and
        // is shared with the neighbouring knot so the chain reads as a continuous cord.
        const offset = lobeR * 0.55;
        const leftX = cx - offset;
        const rightX = cx + offset;

        const drawLobe = (lobeCx: number, color: string, lineW: number): void => {
          ctx.beginPath();
          ctx.ellipse(lobeCx, cy, lobeR, lobeR * 0.78, 0, 0, Math.PI * 2);
          ctx.strokeStyle = color;
          ctx.lineWidth = lineW;
          ctx.stroke();
        };

        // Under pass first: shadow halo for both lobes.
        drawLobe(leftX, shadow, cord * 1.6);
        drawLobe(rightX, shadow, cord * 1.6);
        // Over pass: left lobe under-right (drawn first), then right lobe over it —
        // at the shared waist this yields the figure-eight over/under crossing.
        drawLobe(leftX, cordColor, cord);
        drawLobe(rightX, cordColor, cord);
      }
    }
  },
};
