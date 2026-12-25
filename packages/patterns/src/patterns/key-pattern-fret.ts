import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    // Number of inward steps each diagonal key fret makes.
    key: 'fretDepth',
    label: 'Fret Depth',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Key pattern fret — the diagonal "Celtic key" maze of stepped right-angle
 * spirals running corner-to-corner, as seen on Pictish and insular stone
 * carving. Each cell draws a stepped diagonal fret; alternating cells mirror
 * the fret so the steps chain across the panel into a continuous labyrinth.
 */
// scheme-mode: semantic — bg + diagonal fret lines from fg pool
export const keyPatternFret: PatternGenerator = {
  name: 'key-pattern-fret',
  displayName: 'Key Pattern Fret',
  description: 'Diagonal stepped Celtic key maze of right-angle spirals',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const fretDepth = Math.max(2, Math.round(getParam(options, paramDefs, 'fretDepth')));

    // Unconditional rand: global fret orientation seed.
    const baseColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.strokeStyle = baseColor;
    ctx.lineWidth = lineWidth;

    const step = cell / (fretDepth * 2 + 1);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Alternate fret color by 2x2 super-block for subtle banding.
        const block = ((row >> 1) + (col >> 1)) & 1;
        ctx.strokeStyle = block === 0 ? baseColor : fgColors[(Math.abs(row + col)) % fgColors.length];

        const mirror = ((row + col) & 1) === 0;

        // Stepped diagonal key: a right-angle spiral marching from one corner.
        ctx.beginPath();
        let px = mirror ? x : x + cell;
        let py = y;
        const dir = mirror ? 1 : -1;
        ctx.moveTo(px, py);
        for (let s = 0; s < fretDepth; s++) {
          px += dir * (cell - s * step * 2);
          ctx.lineTo(px, py);
          py += step;
          ctx.lineTo(px, py);
          px -= dir * (cell - s * step * 2 - step);
          ctx.lineTo(px, py);
          py += step;
          ctx.lineTo(px, py);
        }
        ctx.stroke();

        // Faint center node tying frets together.
        ctx.fillStyle = withAlpha(ctx.strokeStyle as string, 0.25);
        ctx.beginPath();
        ctx.arc(x + cell / 2, y + cell / 2, lineWidth * 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
