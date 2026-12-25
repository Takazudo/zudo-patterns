import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // A-type granularity: noiseScale relabelled (no `granularity` flag, stays seed-randomized).
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.002, max: 0.014, step: 0.001, defaultValue: 0.005 },
  { key: 'channelCount', label: 'Channel Count', type: 'slider', min: 30, max: 200, step: 10, defaultValue: 90 },
  { key: 'channelLength', label: 'Channel Length', type: 'slider', min: 20, max: 160, step: 5, defaultValue: 80 },
  { key: 'channelWidth', label: 'Channel Width', type: 'slider', min: 0.5, max: 4, step: 0.5, defaultValue: 1.5 },
];

/**
 * Braided River Net — many thin water channels traced through a noise flow
 * field, biased to run downhill (downward), splitting and re-merging like the
 * braided strands of an alluvial river bed.
 */
// scheme-mode: semantic — bg = floodplain, channel strands from fg pool
export const braidedRiverNet: PatternGenerator = {
  name: 'braided-river-net',
  displayName: 'Braided River Net',
  description: 'Braided alluvial river channels traced through a flow field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    const channelCount = Math.min(width * height, Math.round(getParam(options, paramDefs, 'channelCount')));
    const channelLength = Math.round(getParam(options, paramDefs, 'channelLength'));
    const channelWidth = getParam(options, paramDefs, 'channelWidth');
    const step = Math.max(2, Math.min(width, height) / 120);

    ctx.lineCap = 'round';
    for (let i = 0; i < channelCount; i++) {
      let x = rand() * width;
      let y = rand() * height * 0.4; // start high in the catchment
      const color = fgColors[Math.floor(rand() * fgColors.length)];
      const alpha = 0.3 + rand() * 0.45;
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.lineWidth = channelWidth * (0.6 + rand() * 0.8);
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let s = 0; s < channelLength; s++) {
        // Flow angle from noise, biased downward (gravity drainage).
        const a = noise(x * noiseScale, y * noiseScale) * Math.PI;
        const ang = a * 0.6 + Math.PI / 2; // bias toward +y
        x += Math.cos(ang) * step;
        y += Math.sin(ang) * step;
        if (x < 0 || x > width || y < 0 || y > height) break;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
