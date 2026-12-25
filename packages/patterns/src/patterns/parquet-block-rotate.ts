import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blockSize',
    label: 'Block Size',
    min: 18,
    max: 64,
    step: 1,
    defaultValue: 34,
  },
  {
    type: 'slider',
    key: 'stripCount',
    label: 'Strips per Block',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * parquet-block-rotate — a parquet floor of square strip-blocks laid in a
 * checkerboard, where every block continuously rotates about its own center.
 * Adjacent blocks spin in opposite directions so the whole floor counter-
 * rotates like interlocking gears of wood grain.
 *
 * Motion: each block's rotation is loopPhase × ±1 (sign from checkerboard
 * parity). An integer number of full turns per loop means t=0 and t=loop land
 * on the same angle — seamless. Geometry/color are fixed; rand only sets the
 * per-block 2-tone swap. Distinct from static parquet (no rotation) and from
 * pinwheel-mosaic (triangular vanes, not rotating strip blocks).
 */
// scheme-mode: semantic — two fg tones alternate as strip pairs; blocks spin
export const parquetBlockRotate: PatternGenerator = {
  name: 'parquet-block-rotate',
  displayName: 'Parquet Block Rotate',
  description: 'A checkerboard parquet floor whose square strip-blocks each spin about their center, adjacent blocks turning in opposite directions like meshed gears',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const stripCount = Math.max(2, Math.floor(getParam(options, paramDefs, 'stripCount')));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const color1 = palette[wrapIndex(colorOffset, palette.length)];
    const color2 = palette[wrapIndex(colorOffset + 1, palette.length)];

    // Granularity scales block footprint: higher granularity = finer blocks.
    const bs = Math.max(10, Math.round(blockSize / granularity));
    const stripWidth = bs / stripCount;

    const phase = loopPhase(options.timeSec, 4, spinCycles);

    const cols = Math.ceil(width / bs) + 4;
    const rows = Math.ceil(height / bs) + 4;

    // Per-block 2-tone swap drawn once; rand is structural only, never advanced
    // for motion.
    const swapChoice: number[] = [];
    for (let i = 0; i < (cols + 2) * (rows + 2); i++) swapChoice.push(rand());

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cxBlock = col * bs + bs / 2;
        const cyBlock = row * bs + bs / 2;
        if (cxBlock > width + bs || cyBlock > height + bs) continue;

        const parity = (row + col) & 1;
        const dir = parity === 0 ? 1 : -1;
        const idx = (row + 2) * (cols + 2) + (col + 2);
        const useSwap = swapChoice[idx % swapChoice.length] > 0.5;
        const stripA = useSwap ? color2 : color1;
        const stripB = useSwap ? color1 : color2;

        ctx.save();
        ctx.translate(cxBlock, cyBlock);
        ctx.rotate(dir * phase);
        // Oversize the block so the rotating square never exposes the bg gap at
        // the block corners as it turns.
        const half = (bs * Math.SQRT2) / 2;
        for (let s = 0; s < stripCount; s++) {
          ctx.fillStyle = s % 2 === 0 ? stripA : stripB;
          ctx.fillRect(-half, -bs / 2 + s * stripWidth, half * 2, stripWidth);
        }
        ctx.restore();
      }
    }
  },
};
