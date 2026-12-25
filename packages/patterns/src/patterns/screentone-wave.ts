import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotSpacing',
    label: 'Tone Spacing',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * screentone-wave — a manga screentone (regular dot screen) whose dot sizes are
 * modulated by a horizontal sine wave that travels left-to-right, producing rolling
 * bands of dense and sparse tone like a shadow gradient sliding across the page.
 * Distinct from the static screen members: tone density is a traveling wavefront.
 *
 * Motion: dot radius = base·(0.5 + 0.5·sin(x·k − phase)); the wavefront travels and
 * completes an integer number of cycles over 4s so t=0 ≡ t=4s.
 */
// scheme-mode: two-tone — screentone dots in fg[0] over bg
export const screentoneWave: PatternGenerator = {
  name: 'screentone-wave',
  displayName: 'Screentone Wave',
  description: 'A manga screentone whose dot sizes ripple under a horizontal sine wavefront, rolling bands of dense and sparse tone across the page like a sliding shadow',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(4, getParam(options, paramDefs, 'dotSpacing') / granularity);
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));

    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const ink = fgColors.length > 0 ? fgColors[0] : bg;
    ctx.fillStyle = ink;

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    // Spatial wave number: ~2.5 wavelengths across the canvas width.
    const k = (2 * Math.PI * 2.5) / width;
    const maxR = spacing * 0.48;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = gx * spacing + spacing / 2;
        const cy = gy * spacing + spacing / 2;
        const tone = 0.5 + 0.5 * Math.sin(cx * k - phase);
        const r = maxR * tone;
        if (r < 0.15) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
