import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'turns',
    label: 'Spiral Turns',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'tileDivisions',
    label: 'Tile Divisions',
    min: 1.4,
    max: 5,
    step: 0.1,
    defaultValue: 2.4,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.06,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * Roman mosaic labyrinth — square (rectilinear) meander spirals, the angular
 * Roman labyrinth motif, tiled across the canvas. Each cell draws a nested
 * square spiral with an entry break, alternating rotation per cell.
 */
// scheme-mode: semantic — bg + spiral colors from fg pool
export const labyrinthRomanMosaic: PatternGenerator = {
  name: 'labyrinth-roman-mosaic',
  displayName: 'Labyrinth Roman Mosaic',
  description: 'Square meander Roman-labyrinth spirals tiled as a mosaic',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const turns = getParam(options, paramDefs, 'turns');
    const tileDivisions = getParam(options, paramDefs, 'tileDivisions');
    const lineWidthFrac = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const tile = Math.max(width, height) / tileDivisions / granularity;
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const step = (tile * 0.46) / turns;
    ctx.lineWidth = Math.max(1, step * lineWidthFrac * turns * 0.5);
    ctx.lineJoin = 'miter';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const ox = col * tile;
        const oy = row * tile;
        const cw = rand() < 0.5 ? 1 : -1;
        const color = fgColors[((row * 2 + col) % fgColors.length + fgColors.length) % fgColors.length];
        if (ox < -tile || ox > width + tile || oy < -tile || oy > height + tile) continue;

        const ccx = ox + tile / 2;
        const ccy = oy + tile / 2;
        ctx.strokeStyle = color;
        ctx.beginPath();
        // Square spiral inward.
        let half = tile * 0.46;
        let px = ccx + half * cw;
        let py = ccy - half;
        ctx.moveTo(px, py);
        for (let t = 0; t < turns; t++) {
          py = ccy + half; ctx.lineTo(px, py);
          px = ccx - half * cw; ctx.lineTo(px, py);
          py = ccy - half + step; ctx.lineTo(px, py);
          half -= step;
          px = ccx + half * cw; ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
  },
};
