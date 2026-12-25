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
    key: 'scatter',
    label: 'Scatter',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.2,
  },
  colorOffsetParam(),
];

// Ume-komon (plum-blossom small-crest): scattered five-petal plum blossoms,
// the rounded ume flower that heralds late winter. Each is five overlapping
// disc-petals with a small stamen cluster.
// scheme-mode: semantic — bg fill + five-petal plum blossoms from fg pool
export const umeKomon: PatternGenerator = {
  name: 'ume-komon',
  displayName: 'Ume Komon',
  description: 'Plum-blossom komon — scattered five-petal ume flowers with bright stamen centers, the rounded blossom that announces the end of winter.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const scatter = getParam(options, paramDefs, 'scatter') * cell;
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox + (rand() - 0.5) * scatter;
        const cy = row * cell + oy + (rand() - 0.5) * scatter;
        const color = pick(row + col);
        const rot = rand() * Math.PI * 2;
        const petalDist = cell * 0.18;
        const petalR = cell * 0.16;

        // Five rounded petals on a pentagon.
        ctx.fillStyle = color;
        for (let p = 0; p < 5; p++) {
          const a = rot + (p * 2 * Math.PI) / 5 - Math.PI / 2;
          const px = cx + Math.cos(a) * petalDist;
          const py = cy + Math.sin(a) * petalDist;
          ctx.beginPath();
          ctx.arc(px, py, petalR, 0, Math.PI * 2);
          ctx.fill();
        }
        // Light center notch then stamen dot.
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(cx, cy, petalR * 0.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, petalR * 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
