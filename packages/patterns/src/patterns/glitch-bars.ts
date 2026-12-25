import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rowHeight',
    label: 'Row Height (Granularity)',
    type: 'slider',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies row height.
  granularityParam(),
  {
    key: 'displace',
    label: 'Displacement',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.2,
    advanced: true,
  },
  // [hardcoded-const] Segment count per row was fixed at 2–6 (rand * 5 + 2).
  // Exposed so users can control the fragmentation density of the glitch effect.
  {
    key: 'segmentCount',
    label: 'Segment Count',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — rotates which fg colors fill the bars.
  colorOffsetParam(),
];

/**
 * glitch-bars — horizontal datamosh-style bands. Each row is divided into
 * displaced color segments that shift horizontally, evoking corrupted scanlines.
 */
// scheme-mode: semantic — bg + displaced glitch segments from fg pool
export const glitchBars: PatternGenerator = {
  name: 'glitch-bars',
  displayName: 'Glitch Bars',
  description: 'Horizontal glitch/datamosh displaced bars',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowHeight = getParam(options, paramDefs, 'rowHeight') * granularity;
    const displace = getParam(options, paramDefs, 'displace');
    const segmentCount = Math.round(getParam(options, paramDefs, 'segmentCount'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rows = Math.ceil(height / rowHeight) + 4;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowHeight);

    for (let row = -2; row < rows; row++) {
      const ry = row * rowHeight + oy;
      // Consume rand draws unconditionally so offscreen rows do not shift the PRNG.
      const segCount = 2 + Math.floor(rand() * Math.max(1, segmentCount - 1));
      const onscreen = !(ry > height || ry + rowHeight < 0);

      let x = -width * displace;
      for (let s = 0; s < segCount; s++) {
        const segFrac = rand();
        const colorIdx = Math.floor(rand() * fgColors.length);
        const jitter = rand() - 0.5;
        const segW = (width * (0.4 + segFrac)) / segCount + width * displace * jitter;

        if (onscreen) {
          ctx.fillStyle = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
          ctx.fillRect(x, ry, segW + 1, rowHeight + 1);
        }
        x += segW;
      }
    }
  },
};
