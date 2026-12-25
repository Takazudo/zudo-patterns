import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'thickness',
    label: 'Stroke Thickness',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * chevron-crest-wave — stacked chevron strokes whose apexes ride a traveling
 * sinusoidal crest that sweeps horizontally along each row, so a bright bulge of
 * heightened chevrons travels from left to right across the field.
 *
 * Motion: a sine of (column position − loop phase) modulates each apex height,
 * with the phase advancing an integer number of cycles over 4s so the crest
 * wraps seamlessly. Distinct from chevron-traveling-wave by modulating apex
 * HEIGHT (a swelling crest) rather than translating the whole row.
 */
// scheme-mode: indexed — each chevron row picks a palette color by its row index
export const chevronCrestWave: PatternGenerator = {
  name: 'chevron-crest-wave',
  displayName: 'Chevron Crest Wave',
  description: 'Stacked chevrons whose peaks swell as a bright sinusoidal crest travels horizontally across the rows like a ripple',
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
    const thickness = Math.round(getParam(options, paramDefs, 'thickness'));
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the chevron apex span: higher = narrower Vs (more apexes).
    const apexSpan = Math.max(16, Math.round(56 / granularity));
    const cols = Math.ceil(width / apexSpan) + 2;
    const rowPitch = apexSpan * 0.7;
    const maxPeak = rowPitch * 1.1;

    const phase = loopPhase(options.timeSec, 4, waveCycles);

    ctx.lineWidth = thickness;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const rows = Math.ceil(height / rowPitch) + 4;
    for (let r = -2; r < rows; r++) {
      const baseY = r * rowPitch;
      ctx.strokeStyle = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let c = 0; c <= cols; c++) {
        const x = c * apexSpan;
        // Crest factor: a horizontally traveling bulge in apex height.
        const crest = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin((c / cols) * Math.PI * 2 * 1.5 - phase));
        const apex = c % 2 === 0 ? baseY : baseY + maxPeak * crest;
        if (c === 0) ctx.moveTo(x, apex);
        else ctx.lineTo(x, apex);
      }
      ctx.stroke();
    }
  },
};
