import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Lamp Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'flameHeight',
    label: 'Flame Height',
    type: 'slider',
    min: 0.3,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  colorOffsetParam(),
];

/**
 * Diya lamp grid — rows of the small clay oil-lamps lit at Diwali. Each cell
 * holds a shallow bowl with an upturned lip, a teardrop flame above the wick and
 * a glowing halo, staggered row to row like lamps set out along a rangoli edge.
 */
// scheme-mode: semantic — bg fill + clay-lamp bowls + teardrop flames cycled from fg pool
export const diyaLampGrid: PatternGenerator = {
  name: 'diya-lamp-grid',
  displayName: 'Diya Lamp Grid',
  description: 'Rows of small clay Diwali oil-lamps — each a shallow bowl with an upturned lip and a teardrop flame in a glowing halo, staggered across the field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const flameH = getParam(options, paramDefs, 'flameHeight');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    ctx.lineWidth = Math.max(0.6, cell * 0.04);
    ctx.lineCap = 'round';

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const bowlY = cy + cell * 0.18;
        const w = cell * 0.38;

        // Glow halo.
        ctx.fillStyle = pick(idx);
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        ctx.arc(cx, cy - cell * 0.12, cell * 0.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;

        // Clay bowl: half-ellipse with an upturned lip.
        ctx.fillStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.moveTo(cx - w, bowlY);
        ctx.quadraticCurveTo(cx, bowlY + cell * 0.28, cx + w, bowlY);
        ctx.quadraticCurveTo(cx + w * 1.1, bowlY - cell * 0.06, cx + w * 0.85, bowlY - cell * 0.05);
        ctx.lineTo(cx - w * 0.85, bowlY - cell * 0.05);
        ctx.quadraticCurveTo(cx - w * 1.1, bowlY - cell * 0.06, cx - w, bowlY);
        ctx.closePath();
        ctx.fill();

        // Teardrop flame above the wick.
        const fh = cell * flameH;
        ctx.fillStyle = pick(idx + 2);
        ctx.beginPath();
        ctx.moveTo(cx, bowlY - cell * 0.05 - fh);
        ctx.quadraticCurveTo(cx + cell * 0.13, bowlY - cell * 0.05 - fh * 0.4, cx, bowlY - cell * 0.05);
        ctx.quadraticCurveTo(cx - cell * 0.13, bowlY - cell * 0.05 - fh * 0.4, cx, bowlY - cell * 0.05 - fh);
        ctx.closePath();
        ctx.fill();

        idx++;
      }
    }
  },
};
