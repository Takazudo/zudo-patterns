import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellDivisions', label: 'Molecule Divisions', min: 2, max: 9, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'ballRadius', label: 'Ball Radius', min: 0.12, max: 0.32, step: 0.02, defaultValue: 0.2 },
  { type: 'slider', key: 'stickWidth', label: 'Stick Width', min: 2, max: 10, step: 0.5, defaultValue: 4 },
  { type: 'slider', key: 'branchChance', label: 'Branch Density', min: 0, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
  granularityParam(),
];

/**
 * Ball-and-Stick Model — shaded molecular spheres joined by 3D-looking bonds.
 *
 * Each lattice node is a shaded ball (highlight + body); sticks connect neighbours
 * with a light core stroke over a darker casing for a tubular look.
 */
// scheme-mode: semantic — bg + balls/sticks from fg pool
export const ballAndStickModel: PatternGenerator = {
  name: 'ball-and-stick-model',
  displayName: 'Ball-and-Stick Model',
  description: 'Shaded molecular spheres connected by tubular bonds',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const ballRadiusFrac = getParam(options, paramDefs, 'ballRadius');
    const stickWidth = getParam(options, paramDefs, 'stickWidth');
    const branchChance = getParam(options, paramDefs, 'branchChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / cellDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const ballR = cell * ballRadiusFrac;

    const node = (col: number, row: number): [number, number] => [
      col * cell + ox + cell / 2,
      row * cell + oy + cell / 2,
    ];

    // Sticks first
    ctx.lineCap = 'round';
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const [x0, y0] = node(col, row);
        const rRight = rand();
        const rDown = rand();
        const rDiag = rand();
        const stickColor = fgColors[Math.floor(rand() * fgColors.length)];
        if (x0 < -cell * 1.5 || x0 > width + cell * 1.5 || y0 < -cell * 1.5 || y0 > height + cell * 1.5) continue;

        const drawStick = (x1: number, y1: number) => {
          ctx.strokeStyle = darken(stickColor, 0.25);
          ctx.lineWidth = stickWidth;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
          ctx.strokeStyle = lighten(stickColor, 0.15);
          ctx.lineWidth = Math.max(1, stickWidth * 0.4);
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        };

        if (rRight < 0.5 + branchChance * 0.5) drawStick(...node(col + 1, row));
        if (rDown < 0.5 + branchChance * 0.5) drawStick(...node(col, row + 1));
        if (rDiag < branchChance * 0.5) drawStick(...node(col + 1, row + 1));
      }
    }

    // Balls on top with shading
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const [x, y] = node(col, row);
        const ballColor = fgColors[Math.floor(rand() * fgColors.length)];
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        ctx.fillStyle = darken(ballColor, 0.2);
        ctx.beginPath();
        ctx.arc(x, y, ballR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = ballColor;
        ctx.beginPath();
        ctx.arc(x, y, ballR * 0.85, 0, Math.PI * 2);
        ctx.fill();

        // highlight
        ctx.fillStyle = withAlpha(lighten(ballColor, 0.35), 0.8);
        ctx.beginPath();
        ctx.arc(x - ballR * 0.3, y - ballR * 0.3, ballR * 0.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
