import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Height of the rectangular "trunk" below each pentagon's gable roof, as a
    // fraction of cell width. Type-3 prismatic pentagons are house shapes; this
    // controls how tall the body is relative to the roof.
    type: 'slider',
    key: 'bodyRatio',
    label: 'Body Height',
    min: 0.3,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.85,
  },
  {
    // Pitch of the gable roof as a fraction of cell width.
    type: 'slider',
    key: 'roofPitch',
    label: 'Roof Pitch',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    // Mortar gap between pentagons (px). 0 = tight tessellation.
    type: 'slider',
    key: 'gap',
    label: 'Mortar Gap',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 1,
  },
];

function pentagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  body: number,
  roof: number,
  flip: number,
): void {
  const hw = w / 2;
  // House-shaped pentagon: apex at top, two roof shoulders, two base corners.
  // flip = -1 mirrors it vertically so columns interlock (Type-3 prismatic).
  const apex = cy - (body / 2 + roof) * flip;
  const shoulder = cy - (body / 2) * flip;
  const baseY = cy + (body / 2) * flip;
  ctx.beginPath();
  ctx.moveTo(cx, apex);
  ctx.lineTo(cx + hw, shoulder);
  ctx.lineTo(cx + hw, baseY);
  ctx.lineTo(cx - hw, baseY);
  ctx.lineTo(cx - hw, shoulder);
  ctx.closePath();
}

/**
 * Prismatic Pentagon Tiling — the Type-3 prismatic pentagonal tiling. Identical
 * house-shaped (gable-roofed) pentagons stack into vertical columns, every other
 * one flipped so its roof nests into the gap of its neighbour, producing a
 * seamless interlocking brick-of-pentagons lattice.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const prismaticPentagonTiling: PatternGenerator = {
  name: 'prismatic-pentagon-tiling',
  displayName: 'Prismatic Pentagon Tiling',
  description:
    'The Type-3 prismatic pentagonal tiling: gable-roofed house-shaped pentagons stack in columns, alternate ones flipped so each roof nests into its neighbour, forming a seamless interlocking pentagon lattice.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bodyRatio = getParam(options, paramDefs, 'bodyRatio');
    const roofPitch = getParam(options, paramDefs, 'roofPitch');
    const gap = getParam(options, paramDefs, 'gap');

    // Cell width scaled by granularity (higher = larger pentagons).
    const w = (Math.min(width, height) / 9) * granularity;
    const body = w * bodyRatio;
    const roof = w * roofPitch;
    const cellH = body + roof; // vertical pitch of one pentagon row

    const cols = Math.ceil(width / w) + 4;
    const rows = Math.ceil(height / cellH) + 4;

    const cx0 = width / 2;
    const cy0 = height / 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = cx0 + (col - Math.floor(cols / 2)) * w;
        const cy = cy0 + (row - Math.floor(rows / 2)) * cellH;

        if (cx < -w || cx > width + w || cy < -cellH || cy > height + cellH) continue;

        // Checkerboard flip so roofs nest into the gaps of the row above.
        const flip = ((row + col) & 1) === 0 ? 1 : -1;

        // Per-tile color — consume rand() unconditionally for PRNG stability.
        const idx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[idx % fgColors.length];

        pentagon(ctx, cx, cy, w - gap, body - gap, roof, flip);
        ctx.fill();
      }
    }
  },
};
