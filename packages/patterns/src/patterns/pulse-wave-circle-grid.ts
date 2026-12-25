import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Grid Density',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'waveLen',
    label: 'Wave Length',
    min: 1,
    max: 4,
    step: 0.5,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * pulse-wave-circle-grid — a regular grid of dots whose radii swell and shrink
 * as a diagonal sine wave rolls across the field, so the whole grid appears to
 * ripple like a Mexican-wave of pulsing circles.
 *
 * Motion: the wave phase advances an integer number of cycles over the 4s loop
 * (seamless). A diagonal position term makes the crest travel corner-to-corner.
 */
// scheme-mode: indexed — dots cycle fgColors by grid row
export const pulseWaveCircleGrid: PatternGenerator = {
  name: 'pulse-wave-circle-grid',
  displayName: 'Pulse Wave Circle Grid',
  description: 'A grid of dots that swell and shrink as a diagonal sine wave rolls across them, rippling the field like a stadium wave of circles',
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
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const waveLen = getParam(options, paramDefs, 'waveLen');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : ['#888888'];

    const cols = Math.max(3, Math.round(cells * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 1;
    const maxDot = cell * 0.46;

    // Phase advances 1 full cycle over the 4s loop; +π/2 so t=0 is mid-wave.
    // (1 cycle, not 2 — at 2 cycles t=2 would be a full period back to t=0.)
    const phase = loopPhase(options.timeSec, 4, 1) + Math.PI / 2;

    for (let r = 0; r < rows; r++) {
      const color = palette[r % palette.length];
      for (let c = 0; c < cols; c++) {
        const x = c * cell + cell / 2;
        const y = r * cell + cell / 2;
        // Diagonal coordinate drives the traveling wave.
        const diag = (c + r) / waveLen;
        const swell = (Math.sin(diag - phase) + 1) / 2;
        const radius = maxDot * (0.2 + 0.8 * swell);
        ctx.fillStyle = withAlpha(color, 0.45 + 0.5 * swell);
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
