import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { COLOR_OFFSET_OPTIONS, setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'gap',
    label: 'Gap',
    type: 'slider',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.06,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the base color cycle order; varies by seed.
  },
];

/**
 * Penny Round — small touching filled circles arranged in an offset (hexagonal-ish)
 * grid, mimicking the penny tile mosaic pattern. Circles nearly touch with a small gap.
 */
// scheme-mode: semantic
export const pennyRound: PatternGenerator = {
  name: 'penny-round',
  displayName: 'Penny Round',
  description: 'Small touching filled circles in an offset grid — classic penny tile mosaic',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const gap = getParam(options, paramDefs, 'gap');
    const radius = cell * (0.5 - gap * 0.5);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string =>
      fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    // Anchor the offset penny lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". Square cell (X-pitch = Y-pitch = cell) → one call. The
    // per-row half-cell X offset is preserved on top of the centered origin (never doubled).
    // At cellSize default (granularity=1) the offsets vanish.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Offset every other row by half a cell for close-packing (penny tile style).
        const cx = col * cell + (row % 2 !== 0 ? cell / 2 : 0) + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        if (cx + radius < 0 || cx - radius > width ||
            cy + radius < 0 || cy - radius > height) {
          idx++;
          continue;
        }

        ctx.fillStyle = pick(idx);
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.5, radius), 0, Math.PI * 2);
        ctx.fill();

        idx++;
      }
    }
  },
};
