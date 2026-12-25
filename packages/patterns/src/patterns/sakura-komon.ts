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
    defaultValue: 0.22,
  },
  colorOffsetParam(),
];

// Sakura-komon (cherry-blossom small-crest): five notched petals with the
// distinctive cleft tip of the cherry blossom, scattered like falling sakura.
// scheme-mode: semantic — bg fill + five cleft-tip cherry petals from fg pool
export const sakuraKomon: PatternGenerator = {
  name: 'sakura-komon',
  displayName: 'Sakura Komon',
  description: 'Cherry-blossom komon — scattered five-petal sakura with the signature cleft petal tips, drifting across the field like falling spring blossom.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const scatter = getParam(options, paramDefs, 'scatter') * cell;
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    // One cleft-tip petal pointing up, drawn around (0,0) base.
    const petal = (r: number): void => {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-r * 0.55, -r * 0.5, -r * 0.42, -r * 1.05, -r * 0.16, -r * 1.05);
      // Cleft notch at the tip.
      ctx.quadraticCurveTo(0, -r * 0.82, r * 0.16, -r * 1.05);
      ctx.bezierCurveTo(r * 0.42, -r * 1.05, r * 0.55, -r * 0.5, 0, 0);
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox + (rand() - 0.5) * scatter;
        const cy = row * cell + oy + (rand() - 0.5) * scatter;
        const color = pick(row + col);
        const rot = rand() * Math.PI * 2;
        const r = cell * 0.34;
        ctx.fillStyle = color;
        for (let p = 0; p < 5; p++) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(rot + (p * 2 * Math.PI) / 5);
          petal(r);
          ctx.restore();
        }
      }
    }
  },
};
