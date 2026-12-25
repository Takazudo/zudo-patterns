import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'apexCount',
    label: 'Apex Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Break Jitter',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Broken Zigzag Shards — filled zigzag chevron arms scattered as broken shards.
 *
 * Each chevron arm is a thin filled quad whose midpoint is randomly nudged, so
 * the continuous zigzag fractures into disjoint angular shards across the row.
 */
// scheme-mode: semantic — bg + shard fill colors from fg pool
export const brokenZigzagShards: PatternGenerator = {
  name: 'broken-zigzag-shards',
  displayName: 'Broken Zigzag Shards',
  description: 'Fractured zigzag arms scattered as angular filled shards',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const apexCount = Math.max(2, Math.round(getParam(options, paramDefs, 'apexCount')));
    const jitter = getParam(options, paramDefs, 'jitter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowCount) / granularity;
    const segW = width / apexCount;
    const amp = rowH * 0.4;
    const thick = rowH * 0.22;

    const rows = Math.ceil(height / rowH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < rows; row++) {
      const cy = row * rowH + rowH / 2;
      ctx.fillStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      for (let a = -1; a <= apexCount; a++) {
        // Consume rand() unconditionally to keep PRNG stable.
        const jx = (rand() * 2 - 1) * jitter * segW;
        const jy = (rand() * 2 - 1) * jitter * rowH;
        const xL = a * segW;
        const xMid = (a + 0.5) * segW + jx;
        const xR = (a + 1) * segW;
        // Left arm shard (thin filled quad).
        ctx.beginPath();
        ctx.moveTo(xL, cy + amp - thick);
        ctx.lineTo(xMid, cy - amp + jy - thick);
        ctx.lineTo(xMid, cy - amp + jy + thick);
        ctx.lineTo(xL, cy + amp + thick);
        ctx.closePath();
        ctx.fill();
        // Right arm shard (broken from the left).
        ctx.beginPath();
        ctx.moveTo(xMid, cy - amp + jy - thick);
        ctx.lineTo(xR, cy + amp - thick);
        ctx.lineTo(xR, cy + amp + thick);
        ctx.lineTo(xMid, cy - amp + jy + thick);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
