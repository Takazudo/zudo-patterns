import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cell',
    label: 'Stipple Size',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * error-diffusion-march — diagonal stipple bands reminiscent of error-diffusion
 * (Floyd–Steinberg) output, where the density threshold marches across the canvas
 * so the grainy banding crawls steadily sideways like a printer head laying ink.
 * Distinct from the static `floyd-steinberg`: the diffusion threshold front moves.
 *
 * Motion: a moving threshold phase shifts a deterministic per-cell hash comparison
 * so the stipple pattern crawls; integer cycles over 4s → t=0 ≡ t=4s.
 */
// scheme-mode: two-tone — set cells use fg[0] over bg
export const errorDiffusionMarch: PatternGenerator = {
  name: 'error-diffusion-march',
  displayName: 'Error Diffusion March',
  description: 'Grainy error-diffusion stipple bands whose density threshold marches sideways, making the Floyd-Steinberg-style speckle crawl across the canvas like a printer head',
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
    const cell = Math.max(2, Math.round(getParam(options, paramDefs, 'cell') / granularity));
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));

    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const ink = fgColors.length > 0 ? fgColors[0] : bg;
    ctx.fillStyle = ink;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    // Diagonal tone ramp the bands march along; phase shifts the ramp origin.
    const shift = (phase / (Math.PI * 2)) % 1;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        // Deterministic per-cell jitter (structural, time-independent).
        const h = ((gx * 73856093) ^ (gy * 19349663)) >>> 0;
        const jitter = ((h % 1000) / 1000) * 0.5;
        const ramp = (((gx + gy) * cell) / (width + height) + shift) % 1;
        if (ramp + jitter > 0.7) {
          ctx.fillRect(gx * cell, gy * cell, cell, cell);
        }
      }
    }
  },
};
