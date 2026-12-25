import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // Granularity here scales the number of radial spikes (count-based pattern).
    key: 'granularity',
    label: 'Granularity',
    type: 'slider',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    // Base spike count before granularity scaling. was 120.
    key: 'spikeCount',
    label: 'Spike Count',
    type: 'slider',
    min: 40,
    max: 240,
    step: 4,
    defaultValue: 120,
  },
  {
    // Fraction of the burst left as a clear central "blank" eye. was 0.12.
    key: 'eyeSize',
    label: 'Eye Size',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.12,
  },
  {
    // Jaggedness of the spike inner edge — manga flash irregularity. seedRandomize.
    key: 'jagged',
    label: 'Jaggedness',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  colorOffsetParam(),
];

/**
 * Screen-flash-burst — the manga "flash" emphasis screentone: a dense radial
 * sunburst of tapering ink spikes exploding from an off-center focus, with a
 * blank eye at the core. The classic shōnen impact/speed-flash background.
 */
// scheme-mode: minimal-2 — bg fill + ink spikes from a single fg tone (plus accent)
export const screenFlashBurst: PatternGenerator = {
  name: 'screen-flash-burst',
  displayName: 'Screen Flash Burst',
  description: 'The manga impact-flash — a dense radial sunburst of tapering ink spikes exploding from an off-center focus around a blank eye, the classic speed-flash background.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSpikes = getParam(options, paramDefs, 'spikeCount');
    const eyeSize = getParam(options, paramDefs, 'eyeSize');
    const jagged = getParam(options, paramDefs, 'jagged');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    // Count-based granularity: more spikes = finer burst.
    const spikes = Math.max(8, Math.round(baseSpikes * granularity));

    // Off-center focus so the flash feels dynamic (seeded).
    const fx = width * (0.4 + rand() * 0.2);
    const fy = height * (0.4 + rand() * 0.2);
    // Reach beyond the far corner so spikes always cover the canvas.
    const maxReach = Math.hypot(width, height) * 1.3;
    const eyeR = maxReach * eyeSize;

    const ink = pick(0);
    ctx.fillStyle = ink;

    // Each spike is a thin triangle from the eye rim outward; alternate spikes
    // are drawn (the gaps are the bg) for the radial stripe effect.
    const half = Math.PI / spikes; // angular half-width of a spike
    for (let s = 0; s < spikes; s++) {
      const a = (Math.PI * 2 * s) / spikes;
      // Jagged inner radius per spike (rand consumed unconditionally).
      const jr = eyeR * (1 + (rand() * 2 - 1) * jagged);
      if (s % 2 !== 0) continue; // leave alternate wedges blank
      const a0 = a - half;
      const a1 = a + half;
      ctx.beginPath();
      ctx.moveTo(fx + Math.cos(a0) * jr, fy + Math.sin(a0) * jr);
      ctx.lineTo(fx + Math.cos(a0) * maxReach, fy + Math.sin(a0) * maxReach);
      ctx.lineTo(fx + Math.cos(a1) * maxReach, fy + Math.sin(a1) * maxReach);
      ctx.lineTo(fx + Math.cos(a1) * jr, fy + Math.sin(a1) * jr);
      ctx.closePath();
      ctx.fill();
    }

    // Accent ring around the eye.
    ctx.strokeStyle = pick(1);
    ctx.lineWidth = Math.max(1, maxReach * 0.004);
    ctx.beginPath();
    ctx.arc(fx, fy, eyeR, 0, Math.PI * 2);
    ctx.stroke();
  },
};
