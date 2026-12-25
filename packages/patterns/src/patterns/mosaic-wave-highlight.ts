import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tesseraSize',
    label: 'Tessera Size',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * mosaic-wave-highlight — a dense field of small irregular mosaic tesserae over
 * which a sinusoidal brightness wave travels left-to-right, lightening tiles at
 * the crest and darkening them in the trough like a wave of light over a mosaic.
 *
 * Motion: a horizontal phase advances with loopPhase; each tessera's brightness
 * is a sine of (its x position − wave phase), so a bright ridge glides across.
 * rand only sets each tile's fixed jitter/color — never advanced for motion.
 */
// scheme-mode: indexed — tesserae keep palette colors; a brightness wave crosses them
export const mosaicWaveHighlight: PatternGenerator = {
  name: 'mosaic-wave-highlight',
  displayName: 'Mosaic Wave Highlight',
  description: 'A dense mosaic of small tesserae crossed by a sinusoidal wave of light that lightens tiles at the crest and shades them in the trough',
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

    const { width, height, rand } = options;
    const tesseraSize = getParam(options, paramDefs, 'tesseraSize');
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const ts = Math.max(4, Math.round(tesseraSize / granularity));
    const gap = Math.max(1, Math.round(ts * 0.16));

    const phase = loopPhase(options.timeSec, 4, waveCycles);

    const cols = Math.ceil(width / ts) + 4;
    const rows = Math.ceil(height / ts) + 4;
    // The wave runs over an integer number of spatial periods across the canvas
    // so the moving sine is loop-seamless.
    const spatialPeriods = 2;
    const k = (2 * Math.PI * spatialPeriods) / Math.max(1, cols);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // rand is structural only: fixed per-tile jitter + color, drawn once.
        const jx = (rand() - 0.5) * gap;
        const jy = (rand() - 0.5) * gap;
        const base = palette[Math.floor(rand() * palette.length) % palette.length];
        const b = Math.sin(c * k - phase + r * 0.12); // -1..1
        const color = b >= 0 ? lighten(base, b * 0.5) : darken(base, -b * 0.45);
        ctx.fillStyle = color;
        ctx.fillRect(c * ts + jx, r * ts + jy, ts - gap, ts - gap);
      }
    }
  },
};
