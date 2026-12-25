/**
 * gyroid-slice.ts — animated gyroid minimal-surface iso-slice (GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 35 sub pgen#2644.
 *
 * Evaluates the triply-periodic gyroid implicit field
 *   F(x,y,z) = sin x·cos y + sin y·cos z + sin z·cos x
 * at z = slicePhase (an animated slice plane). The iso structure is rendered by
 * banding the field through the palette: the field is normalized to [0,1] and
 * hard-bucketed (contour cells) so the cross-section of the 3D lattice reads as
 * organic banded cells that morph as the slice advances through z. Motion comes
 * from the modulatable `slicePhase` param — the shader contains NO time math.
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

const PATTERN_NAME = 'gyroid-slice';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // z-slice plane position (radians). The host runs resolveModulatedParams
  // BEFORE buildUniforms / generate(), so this already holds the per-frame
  // value. Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'slicePhase',
    label: 'Slice',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural slider ─────────────────────────────────────────────────────
  // Base spatial frequency: cycles of the triply-periodic field across the
  // canvas short edge. Default 6 ≡ the old BASE_FREQ constant, so the default
  // render is byte-identical. Folded with granularity into the surface frequency
  // (u_freq = surfaceFreq * granularity). seedRandomize:false ⇒ 0 PRNG draws,
  // not modulatable (structural — granularity already carries any zoom motion).
  {
    type: 'slider',
    key: 'surfaceFreq',
    label: 'Surface Frequency',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern zoom = surface frequency. granularity:true marks the render-path
  // oversample key and remains seed-randomized like ordinary sliders.
  granularityParam(),
];

/**
 * Default modulation preset — ~4s seamless loop.
 *
 * A sawtooth LFO at rate=1 ramps slicePhase linearly across one full spatial
 * period (2π) per 4s loop. Because the field is 2π-periodic in z, advancing the
 * slice by exactly 2π returns it to the starting cross-section, so the seam is
 * invisible and `loopable: true` holds. Integer rate guarantees the LFO returns
 * to its start value at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  slicePhase: {
    paramKey: 'slicePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // advance one full spatial period per loop
  },
};

/**
 * Gyroid field evaluated at slice z, normalized to [0,1].
 * Mirrors gyroidSliceField() in gyroid-slice.frag term-for-term so the CPU
 * generate() output and the GPU u_modActive==0.0 branch agree.
 */
function gyroidField(px: number, py: number, pz: number): number {
  const v =
    Math.sin(px) * Math.cos(py) +
    Math.sin(py) * Math.cos(pz) +
    Math.sin(pz) * Math.cos(px);
  // v ∈ [-3, 3]; normalize to [0, 1].
  return (v + 3) / 6;
}

// scheme-mode: indexed — banded iso cells cycle through palette[0..7]
export const gyroidSlice: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Gyroid Slice',
  description: 'Animated cross-section of the triply-periodic gyroid minimal surface',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': 6 trig calls + banding per pixel — moderate ALU.
  perfScore: {
    reference: { isolated_p75_ms: 6.0, composite_4_p75_ms: 12.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./gyroid-slice.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      const granularity = getParam(options, paramDefs, 'granularity');
      const surfaceFreq = getParam(options, paramDefs, 'surfaceFreq');
      const slicePhase = getParam(options, paramDefs, 'slicePhase');
      return {
        u_freq: surfaceFreq * granularity, // surfaceFreq + granularity folded here
        u_slicePhase: slicePhase, // already-resolved slice position
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for the key). Same fold as buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const surfaceFreq = getParam(options, paramDefs, 'surfaceFreq');
    const freq = surfaceFreq * granularity;

    // Motion param: default 0 ⇒ static frame.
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

        const field = gyroidField(nx, ny, slicePhase);

        // Hard floor() bucketing keeps CPU and GPU static outputs identical.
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
