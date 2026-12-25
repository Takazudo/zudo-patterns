/**
 * zigzag-marching-vee.ts — marching zigzag V-bands (animated GLSL pattern)
 *
 * Batch 279 — zigzag-chevron +5 (animated).
 *
 * Triangle-folded zigzag bands whose along-axis coordinate is offset by a
 * host-resolved phase param (`marchPhase`), so the whole zigzag field marches
 * along the V axis. The shader contains NO time math — `marchPhase` is
 * host-resolved per frame (default 0 ⇒ static output matching the CPU
 * u_modActive==0.0 branch).
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'zigzag-marching-vee';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Band-coordinate offset along the V axis. Host runs resolveModulatedParams
  // BEFORE buildUniforms/generate(); this already holds the per-frame value.
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'marchPhase',
    label: 'March Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Zigzag wavelength in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 12,
    max: 120,
    step: 1,
    defaultValue: 36,
  },
  // V steepness — band rows pushed by this fraction of a wavelength at the apex.
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Amplitude',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1.2,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps marchPhase across exactly one palette cycle per 4s loop
 * (depth = PALETTE_SIZE bands), so the zigzag marches one full color period and
 * wraps seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — bands cycle through palette[0..7]
export const zigzagMarchingVee: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Zigzag Marching Vee',
  description: 'Triangle-folded zigzag bands marching along the V axis',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': abs/fract + one floor() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./zigzag-marching-vee.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bandWidth = getParam(options, paramDefs, 'bandWidth');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');

      // Same fold order as generate(): wavelength shrinks as granularity grows.
      const bandScale = Math.fround(bandWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_bandScale: bandScale,
        u_amplitude: amplitude,
        u_marchPhase: marchPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const marchPhase = getParam(options, paramDefs, 'marchPhase');

    const bandScale = Math.fround(bandWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Triangle wave of x folds the bands into a V; offset y by it.
        const fracX = x / bandScale - Math.floor(x / bandScale);
        const tri = Math.abs(fracX - 0.5) * 2;
        const band = y / bandScale + tri * amplitude + marchPhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
