import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'blockSize',
    label: 'Weave Block Size',
    type: 'slider',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    key: 'warpBands',
    label: 'Warp Bands',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    // [hardcoded-const] Gap between interlaced weft and warp as a fraction of block size.
    // Smaller = tighter weave, larger = more open interlace visible.
    key: 'weaveTightness',
    label: 'Weave Tightness',
    type: 'slider',
    min: 0.05,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.18,
    advanced: true,
  },
  // [rng-choice] fg palette rotation — shifts which color pair forms warp and weft.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Ashanti weave — Ghanaian kente-like strip weave. Vertical warp bands of solid
 * color are crossed by horizontal weft blocks; the over/under interlacing flips
 * per cell parity so the warp and weft alternate in the plain-weave checker.
 */
// scheme-mode: semantic — ground from bg, warp + weft weave blocks from fg pool
export const ashantiWeave: PatternGenerator = {
  name: 'ashanti-weave',
  displayName: 'Ashanti Weave',
  description: 'Bands of colour cross over and under one another like a woven Kente cloth, the strips alternating above and below to give a basket-woven, textile look.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseBlock = Math.max(width, height) / getParam(options, paramDefs, 'blockSize');
    const block = Math.max(4, baseBlock / granularity);
    const warpBands = getParam(options, paramDefs, 'warpBands');
    const weaveTightness = getParam(options, paramDefs, 'weaveTightness');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / block) + 4;
    const rows = Math.ceil(height / block) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, block);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    // per warp-band color (a band groups `warpBands` columns)
    const warpColorOf = (col: number): string => pick(Math.floor(col / warpBands) * 2 + 1 + colorOffset);

    for (let r = -2; r < rows; r++) {
      const y = r * block + oy;
      const weftColor = pick(r * 3 + 2 + colorOffset);
      const gap = Math.max(1, block * weaveTightness);
      for (let c = -2; c < cols; c++) {
        const x = c * block + ox;
        if (x < -block || x > width + block || y < -block || y > height + block) {
          rand();
          continue;
        }
        // jitter selector consumed unconditionally for stability
        const jitter = rand();

        // warp ground
        ctx.fillStyle = warpColorOf(c);
        ctx.fillRect(x, y, block, block);

        // weft block: drawn as the over-thread on alternating cells, leaving
        // thin gaps so the underlying warp peeks through like real interlace.
        const over = (r + c) % 2 === 0;
        ctx.fillStyle = weftColor;
        if (over) {
          // horizontal weft bar covering most of the cell
          ctx.fillRect(x, y + gap, block, block - gap * 2);
          // small warp slits on the sides
          ctx.fillStyle = warpColorOf(c);
          const slit = block * (0.12 + jitter * 0.06);
          ctx.fillRect(x, y + gap, slit, block - gap * 2);
          ctx.fillRect(x + block - slit, y + gap, slit, block - gap * 2);
        } else {
          // vertical warp bar (over-thread) covering most of the cell
          ctx.fillStyle = warpColorOf(c);
          ctx.fillRect(x + gap, y, block - gap * 2, block);
          ctx.fillStyle = weftColor;
          const slit = block * (0.12 + jitter * 0.06);
          ctx.fillRect(x + gap, y, block - gap * 2, slit);
          ctx.fillRect(x + gap, y + block - slit, block - gap * 2, slit);
        }
      }
    }
  },
};
