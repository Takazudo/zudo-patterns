/**
 * schwarz-p-slice.ts — animated Schwarz-P minimal-surface iso-slice (GLSL).
 *
 * GLSL Animated Patterns epic pgen#2637, batch 35 sub pgen#2644.
 *
 * Evaluates the triply-periodic Schwarz Primitive (P) implicit field
 *   F(x,y,z) = cos x + cos y + cos z
 * at z = slicePhase (an animated slice plane). The cross-section reads as a
 * grid of rounded cells; the field is normalized to [0,1] and hard-bucketed
 * through the palette so the iso-cells morph as the slice advances through z.
 * Motion comes from the modulatable `slicePhase` param — shader has NO time math.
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

const PATTERN_NAME = 'schwarz-p-slice';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'slicePhase',
    label: 'Slice',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural slider: base spatial frequency (cycles across the short edge).
  // Default 6 ≡ the old BASE_FREQ constant ⇒ byte-identical default render.
  // Folded with granularity into u_freq. seedRandomize:false (0 PRNG draws),
  // not modulatable.
  {
    type: 'slider',
    key: 'surfaceFreq',
    label: 'Surface Frequency',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps slicePhase across one full spatial period (2π)
 * per 4s loop. The field is 2π-periodic in z, so the seam is invisible.
 */
const defaultModulations: Record<string, ParamModulation> = {
  slicePhase: {
    paramKey: 'slicePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Schwarz-P field at slice z, normalized to [0,1]. Mirrors the .frag. */
function schwarzPField(px: number, py: number, pz: number): number {
  const v = Math.cos(px) + Math.cos(py) + Math.cos(pz);
  return (v + 3) / 6; // [-3,3] -> [0,1]
}

// scheme-mode: indexed — banded iso cells cycle through palette[0..7]
export const schwarzPSlice: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Schwarz-P Slice',
  description: 'Animated cross-section of the Schwarz Primitive minimal surface',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': 3 trig calls + banding per pixel. Conservatively medium-low.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./schwarz-p-slice.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const surfaceFreq = getParam(options, paramDefs, 'surfaceFreq');
      const slicePhase = getParam(options, paramDefs, 'slicePhase');
      return {
        u_freq: surfaceFreq * granularity,
        u_slicePhase: slicePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const surfaceFreq = getParam(options, paramDefs, 'surfaceFreq');
    const freq = surfaceFreq * granularity;
    const slicePhase = getParam(options, paramDefs, 'slicePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = ((y - height / 2) / shortEdge) * freq;
      for (let x = 0; x < width; x++) {
        const nx = ((x - width / 2) / shortEdge) * freq;

        const field = schwarzPField(nx, ny, slicePhase);

        const bucketRaw = Math.floor(field * PALETTE_SIZE);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [r, g, b] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
