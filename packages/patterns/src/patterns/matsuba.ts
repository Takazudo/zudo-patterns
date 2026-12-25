import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    key: 'needleLength',
    label: 'Needle Length',
    type: 'slider',
    min: 0.5,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.95,
  },
  colorOffsetParam(),
];

// Matsuba (scattered pine needles): fallen twin pine needles strewn across
// the field, each a slender V joined at a base node. A scattered chirashi
// arrangement evoking the floor of a pine grove.
// scheme-mode: semantic — bg fill + V-shaped pine-needle pairs from fg pool
export const matsuba: PatternGenerator = {
  name: 'matsuba',
  displayName: 'Matsuba',
  description: 'Scattered pine needles — slender twin-needle V shapes strewn at random angles, the matsuba motif evoking the floor of an evergreen grove.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const len = cell * getParam(options, paramDefs, 'needleLength');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.5, cell * 0.05);

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Base node jittered within its cell.
        const bx = col * cell + ox + (rand() - 0.5) * cell * 0.6;
        const by = row * cell + oy + (rand() - 0.5) * cell * 0.6;
        const dir = rand() * Math.PI * 2;
        const spread = 0.32 + rand() * 0.18; // half-angle of the V
        ctx.strokeStyle = pick(row + col);
        // Two needles fanning from the base.
        for (const sgn of [-1, 1]) {
          const a = dir + sgn * spread;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.cos(a) * len, by + Math.sin(a) * len);
          ctx.stroke();
        }
      }
    }
  },
};
