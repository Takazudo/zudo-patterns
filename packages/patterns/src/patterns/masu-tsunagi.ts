import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of nested concentric squares per measuring-box unit.
    key: 'nestCount',
    label: 'Nest Count',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1.25,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Masu-tsunagi (linked measuring boxes) — chained nested squares. Each grid cell
 * holds a stack of concentric squares; cells tile edge-to-edge so the boxes read
 * as an interlocking measuring-box lattice. Stroke-only squares cycled per ring.
 */
// scheme-mode: semantic — bg fill + nested square outlines cycled from fg pool
export const masuTsunagi: PatternGenerator = {
  name: 'masu-tsunagi',
  displayName: 'Masu Tsunagi',
  description: 'Nested squares linked corner to corner into an interlocking lattice, inspired by traditional Japanese measuring boxes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const nestCount = Math.max(2, Math.round(getParam(options, paramDefs, 'nestCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const cell = (Math.max(width, height) / 8) / granularity;
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.03);

    ctx.lineWidth = lw;
    ctx.lineJoin = 'miter';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        if (cx + cell < 0 || cx - cell > width || cy + cell < 0 || cy - cell > height) {
          idx++;
          continue;
        }

        // Nested concentric squares from outer to inner. Alternate cells rotate
        // their color start so neighbouring boxes interlock visually.
        for (let k = 0; k < nestCount; k++) {
          const half = (cell / 2) * (1 - k / nestCount) * 0.95;
          if (half < lw) break;
          ctx.strokeStyle = fgColors[wrapIndex(idx + k + colorOffset, fgColors.length)];
          ctx.strokeRect(cx - half, cy - half, half * 2, half * 2);
        }

        idx++;
      }
    }
  },
};
