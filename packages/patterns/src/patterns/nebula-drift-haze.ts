/**
 * nebula-drift-haze.ts — animated GLSL pattern: slow drifting fbm haze
 *
 * Foundations family, animated. A soft multi-octave fbm haze gradient that
 * drifts diagonally across the canvas, with palette colors banded by the fbm
 * value so it reads as a slow-moving nebula. Motion comes from a host-resolved
 * `driftPhase` param that pans the fbm sample point; there is NO time math in
 * the shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 *
 * - phase carrier: `driftPhase` (modulatable, default 0)
 * - B-type granularity slider (`granularity`, granularity:true, default 1)
 * - defaultModulations: sawtooth LFO on driftPhase, rate=1 → ~4s seamless loop
 * - CPU generate() required (Node CLI / no-WebGL2 fallback + static reference)
 * - u_modActive==0.0 static branch mirrors CPU bucketing (hard floor()).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'nebula-drift-haze';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // fbm sampling scale (haze coarseness) before granularity is folded in.
  {
    type: 'slider',
    key: 'hazeScale',
    label: 'Haze Scale',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.2,
  },
  // Number of palette bands the fbm value is quantised into.
  {
    type: 'slider',
    key: 'bands',
    label: 'Color Bands',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 6,
  },
  // Contrast of the haze — higher = harder band edges.
  {
    type: 'slider',
    key: 'contrast',
    label: 'Contrast',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1.3,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Diagonal drift offset added to the fbm sample point. Host pre-resolves
  // modulation into this value before buildUniforms / generate(); the shader
  // contains NO time math. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps driftPhase linearly across one full cycle per
 * 4s loop, panning the fbm field continuously. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — haze bands cycle through palette[0..bands-1]
export const nebulaDriftHaze: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Nebula Drift Haze',
  description: 'A soft fbm haze gradient drifting diagonally like a slow-moving nebula',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': multi-octave fbm sampled per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./nebula-drift-haze.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const hazeScale = getParam(options, paramDefs, 'hazeScale');
      const bands = getParam(options, paramDefs, 'bands');
      const contrast = getParam(options, paramDefs, 'contrast');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');

      return {
        u_hazeScale: hazeScale * granularity, // granularity folded into the fbm scale
        u_bands: bands,
        u_contrast: contrast,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const hazeScale = getParam(options, paramDefs, 'hazeScale') * granularity;
    const bands = getParam(options, paramDefs, 'bands');
    const contrast = getParam(options, paramDefs, 'contrast');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    const noise = createNoise2D(rand);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // Diagonal drift offset from the host-resolved phase.
    const dx = Math.cos(driftPhase) * 0.5;
    const dy = Math.sin(driftPhase) * 0.5;

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * hazeScale + dy;
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * hazeScale + dx;

        // fbm in [0,1]-ish; shape with contrast, quantise into palette bands.
        const n = fbm(noise, ux, uy, 5) * 0.5 + 0.5;
        const shaped = Math.min(1, Math.max(0, Math.pow(n, contrast)));
        const bucketRaw = Math.floor(shaped * bands);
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
