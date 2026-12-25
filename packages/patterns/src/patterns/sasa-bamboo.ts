import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'leafLength',
    label: 'Leaf Length',
    type: 'slider',
    min: 0.6,
    max: 1.4,
    step: 0.05,
    defaultValue: 1,
  },
  colorOffsetParam(),
];

// Sasa (bamboo-grass leaves): clusters of slender pointed bamboo leaves
// fanning from a common stem node, scattered at varied angles like wind-tossed
// sasa thickets.
// scheme-mode: semantic — bg fill + pointed bamboo-leaf clusters from fg pool
export const sasaBamboo: PatternGenerator = {
  name: 'sasa-bamboo',
  displayName: 'Sasa Bamboo',
  description: 'Bamboo-grass leaves — clusters of slender pointed sasa leaves fanning from a shared stem, scattered like a wind-tossed bamboo thicket.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const leafLen = cell * 0.6 * getParam(options, paramDefs, 'leafLength');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    // A single pointed leaf: a lens (two arcs) tapering to a tip, base at origin
    // pointing up before transform.
    const leaf = (len: number, w: number): void => {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(-w, -len * 0.45, 0, -len);
      ctx.quadraticCurveTo(w, -len * 0.45, 0, 0);
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const bx = col * cell + ox + (rand() - 0.5) * cell * 0.4;
        const by = row * cell + oy + (rand() - 0.5) * cell * 0.4;
        const base = rand() * Math.PI * 2;
        ctx.fillStyle = pick(row + col);
        const count = 3;
        for (let k = 0; k < count; k++) {
          const a = base + (k - 1) * 0.45; // fan spread around base dir
          const len = leafLen * (0.8 + rand() * 0.4);
          ctx.save();
          ctx.translate(bx, by);
          ctx.rotate(a);
          leaf(len, cell * 0.11);
          ctx.restore();
        }
      }
    }
  },
};
