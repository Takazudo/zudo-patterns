import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rivers',
    label: 'River Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'meander',
    label: 'Meander Amount',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam({ label: 'Map Scale' }),
];

/**
 * river-meander-flow — meandering river channels on a map with current ticks
 * that travel downstream, so the water is visibly flowing rather than a frozen
 * river outline.
 *
 * Motion: dashed current marks ride along each channel with a downstream offset
 * of `phase`; the meander itself sways via the same phase. One whole cycle over
 * 4s keeps frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — each river channel and its current ticks pick from fgColors
export const riverMeanderFlow: PatternGenerator = {
  name: 'river-meander-flow',
  displayName: 'River Meander Flow',
  description: 'Meandering river channels with current ticks streaming downstream, the water flowing while the banks gently sway',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const rivers = Math.round(getParam(options, paramDefs, 'rivers'));
    const meander = Math.round(getParam(options, paramDefs, 'meander'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const channelW = Math.max(2, (height / (rivers + 4)) * 0.35 * granularity);
    const amp = (height / (rivers + 2)) * 0.4 * (meander / 3);
    const samples = Math.max(48, Math.floor(width / 2));

    for (let r = 0; r < rivers; r++) {
      const baseY = ((r + 1) / (rivers + 1)) * height;
      const waveK = (2 * Math.PI * (meander)) / width;
      // Channel path points; meander sways with phase.
      const path: { x: number; y: number }[] = [];
      for (let s = 0; s <= samples; s++) {
        const x = (s / samples) * width;
        const y = baseY + amp * Math.sin(waveK * x + phase + r);
        path.push({ x, y });
      }

      ctx.strokeStyle = palette[(r * 2) % palette.length];
      ctx.lineWidth = channelW;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(path[0].x, path[0].y);
      for (const pt of path) ctx.lineTo(pt.x, pt.y);
      ctx.stroke();

      // Current ticks travel downstream with the phase offset.
      ctx.fillStyle = palette[(r * 2 + 1) % palette.length];
      const ticks = 14;
      for (let i = 0; i < ticks; i++) {
        const u = ((i / ticks) + phase / (2 * Math.PI)) % 1;
        const idx = Math.min(samples, Math.floor(u * samples));
        const pt = path[idx];
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, channelW * 0.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
