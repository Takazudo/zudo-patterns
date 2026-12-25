import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'jitter',
    label: 'Hand-Tie Jitter',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
  },
  colorOffsetParam(),
];

// Kanoko-shibori (fawn-spot tie-dye): a diagonal lattice of small squares,
// each a tied resist with an undyed center dot — the hand-pinched look gives
// the rows a slight irregular waver.
// scheme-mode: semantic — bg fill + tied square outlines + center dots from fg pool
export const kanokoShibori: PatternGenerator = {
  name: 'kanoko-shibori',
  displayName: 'Kanoko Shibori',
  description: 'Fawn-spot tie-dye — a diagonal grid of pinched resist squares each cradling a pale center dot, mimicking the dappled hide of a young deer.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const jitter = getParam(options, paramDefs, 'jitter') * cell;
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;
    const sq = cell * 0.62;

    ctx.lineWidth = Math.max(0.6, cell * 0.08);
    ctx.lineJoin = 'round';

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Brick-offset diagonal lattice of fawn spots.
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox + (rand() - 0.5) * jitter;
        const cy = row * cell + oy + (rand() - 0.5) * jitter;
        const color = pick(row + col);

        // Tied resist square, slightly rotated like a pinched knot.
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(Math.PI / 4 + (rand() - 0.5) * 0.3);
        ctx.strokeStyle = color;
        ctx.strokeRect(-sq / 2, -sq / 2, sq, sq);
        ctx.restore();

        // Pale undyed center.
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(cx, cy, sq * 0.18, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, sq * 0.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
