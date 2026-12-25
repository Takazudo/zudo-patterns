import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Nested Rings',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * nested-chevron-pulse — concentric nested chevrons (downward-pointing V rings)
 * whose stroke width pulses outward: a ring of thickness travels from the apex
 * out through the nested Vs, like a sonar ping radiating along the chevron.
 *
 * Motion: each ring's line width is a gaussian of (ring index − a loop-phase
 * pointer), and the pointer sweeps through the ring stack an integer number of
 * times over 4s (seamless). A static nested-chevron with a pulsing thickness
 * ring, distinct from nested-chevron's still rendering.
 */
// scheme-mode: indexed — each nested ring picks a palette color by its ring index
export const nestedChevronPulse: PatternGenerator = {
  name: 'nested-chevron-pulse',
  displayName: 'Nested Chevron Pulse',
  description: 'Concentric nested chevrons with a thickening ring of stroke radiating outward from the apex like a sonar ping',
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

    const { width, height } = options;
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the spacing between nested rings.
    const ringGap = Math.max(8, Math.round(26 / granularity));
    // Repeat the nested-chevron motif horizontally across the canvas.
    const motifWidth = ringCount * ringGap * 2.4;
    const motifs = Math.ceil(width / motifWidth) + 2;
    const apexDrop = ringGap * 1.4;

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    // Pointer sweeps across the ring stack; wrap so it loops smoothly.
    const pointer = ((phase / (2 * Math.PI)) % 1) * (ringCount + 2);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const verticalMotifs = Math.ceil(height / apexDrop) + 2;
    for (let m = -1; m < motifs; m++) {
      const cx = m * motifWidth + motifWidth / 2;
      for (let vm = -1; vm < verticalMotifs; vm++) {
        const cy = vm * apexDrop;
        for (let i = 0; i < ringCount; i++) {
          const r = (i + 1) * ringGap;
          // Pulse: gaussian thickness centered on the sweeping pointer.
          let dr = i - pointer;
          dr -= Math.round(dr / (ringCount + 2)) * (ringCount + 2);
          const pulse = Math.exp(-(dr * dr) / 1.2);
          ctx.lineWidth = 2 + 6 * pulse;
          ctx.strokeStyle = palette[((i % palette.length) + palette.length) % palette.length];
          ctx.beginPath();
          ctx.moveTo(cx - r, cy - r * 0.6);
          ctx.lineTo(cx, cy);
          ctx.lineTo(cx + r, cy - r * 0.6);
          ctx.stroke();
        }
      }
    }
  },
};
