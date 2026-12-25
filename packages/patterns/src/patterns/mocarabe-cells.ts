import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lighten, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  granularityParam(),
  {
    // Hexagon radius as fraction of the column step (overlap of the honeycomb).
    key: 'cellFill',
    label: 'Cell Fill',
    type: 'slider',
    min: 0.55,
    max: 0.98,
    step: 0.02,
    defaultValue: 0.86,
  },
  {
    // Length of the pendant "drip" point hanging below each mocárabe cell.
    key: 'dripDepth',
    label: 'Drip Depth',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
  {
    // Rim brightening on the upper hex facets (light from above).
    key: 'rimLight',
    label: 'Rim Light',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
    advanced: true,
  },
];

/**
 * Mocárabe Cells — a hexagonal honeycomb of mocárabe (Spanish-Moorish stalactite)
 * cells, each a flat hexagon facet with a pendant pointed drip hanging below,
 * rim-lit on top to read as carved plaster. STATIC.
 */
// scheme-mode: semantic — bg + honeycomb cell colors from fg pool
export const mocarabeCells: PatternGenerator = {
  name: 'mocarabe-cells',
  displayName: 'Mocarabe Cells',
  description: 'Hexagonal honeycomb of mocárabe stalactite cells with pendant drips',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellFill = getParam(options, paramDefs, 'cellFill');
    const dripDepth = getParam(options, paramDefs, 'dripDepth');
    const rimLight = getParam(options, paramDefs, 'rimLight');

    // Hex honeycomb metrics (flat-top hexes).
    const colStep = Math.max(width, height) / cellDivisions / granularity;
    const hexR = (colStep / 2) * cellFill;
    const rowStep = colStep * 0.866;

    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Offset alternate rows for the honeycomb stagger.
        const cx = col * colStep + (row % 2 === 0 ? 0 : colStep / 2);
        const cy = row * rowStep;
        if (cx < -colStep || cx > width + colStep || cy < -rowStep || cy > height + rowStep) continue;

        const pick = Math.floor(rand() * fgColors.length);
        const base = fgColors[pick];

        // Hexagon facet (pointy-top).
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 2;
          const px = cx + Math.cos(a) * hexR;
          const py = cy + Math.sin(a) * hexR;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = base;
        ctx.fill();

        // Pendant drip — a downward pointed triangle below the hex.
        if (dripDepth > 0) {
          ctx.beginPath();
          ctx.moveTo(cx - hexR * 0.5, cy + hexR * 0.5);
          ctx.lineTo(cx, cy + hexR + colStep * dripDepth);
          ctx.lineTo(cx + hexR * 0.5, cy + hexR * 0.5);
          ctx.closePath();
          ctx.fillStyle = darken(base, 0.25);
          ctx.fill();
        }

        // Rim light on the top three facets.
        if (rimLight > 0) {
          ctx.strokeStyle = withAlpha(lighten(base, 0.5), rimLight);
          ctx.lineWidth = Math.max(0.6, hexR * 0.08);
          ctx.beginPath();
          for (let i = 4; i <= 6; i++) {
            const a = (Math.PI / 3) * i - Math.PI / 2;
            const px = cx + Math.cos(a) * hexR;
            const py = cy + Math.sin(a) * hexR;
            if (i === 4) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
      }
    }
  },
};
