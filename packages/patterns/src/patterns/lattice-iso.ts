/**
 * lattice-iso.ts — animated beaded 3D-lattice iso-slice (GLSL pattern).
 *
 * GLSL Animated Patterns epic pgen#2637, batch 35 sub pgen#2644.
 *
 * Implicit field F = distance to the nearest point of a periodic 3D cubic grid
 * (a lattice of spheres / beads). Sampled at z = slicePhase, the cross-section
 * shows beads where the slice cuts through spheres — beads grow and shrink as
 * the slice plane advances along z through successive rows of the lattice. The
 * normalized distance is hard-bucketed through the palette (inner palette
 * indices = bead cores, outer = gaps). Motion comes from the modulatable
 * `slicePhase` param — the shader contains NO time math.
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

const PATTERN_NAME = 'lattice-iso';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Lattice spacing in field-space units (one bead per cube of this side). The
// z-slice period equals this spacing — one full period advance per loop, so it
// stays hardcoded (promoting it would desync the seamless-loop seam).
const SPACING = 1.0;

// Half the cube-cell diagonal — the maximum possible distance to the nearest
// lattice point, used to normalize the distance field to [0,1].
const MAX_DIST = (SPACING * Math.sqrt(3)) / 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // z-slice plane position in field-space units. Host pre-resolves modulation.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'slicePhase',
    label: 'Slice',
    min: -3,
    max: 3,
    step: 0.005,
    defaultValue: 0,
  },
  // Structural slider: lattice cells across the canvas short edge at
  // granularity 1. Default 5 ≡ old BASE_FREQ ⇒ byte-identical default render.
  // Folded with granularity into u_freq (higher = more, smaller beads).
  // seedRandomize:false (0 PRNG draws), not modulatable.
  {
    type: 'slider',
    key: 'surfaceFreq',
    label: 'Lattice Density',
    min: 2,
    max: 14,
    step: 0.5,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps slicePhase across one full lattice spacing per
 * 4s loop. Because the lattice is periodic in z with period = SPACING,
 * advancing the slice by exactly SPACING returns it to the starting
 * cross-section, so the seam is invisible and `loopable: true` holds.
 */
const defaultModulations: Record<string, ParamModulation> = {
  slicePhase: {
    paramKey: 'slicePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [SPACING], // advance exactly one lattice period per loop
  },
};

/** Wrap into [-0.5, 0.5) — distance-to-nearest-cell-center offset helper. */
function wrapHalf(v: number): number {
  return v - Math.floor(v + 0.5);
}

/**
 * Normalized [0,1] distance to the nearest 3D lattice point at slice z.
 * Mirrors latticeField() in lattice-iso.frag term-for-term.
 */
function latticeField(px: number, py: number, pz: number): number {
  // Offset from the nearest lattice point along each axis, in spacing units.
  const dx = wrapHalf(px / SPACING) * SPACING;
  const dy = wrapHalf(py / SPACING) * SPACING;
  const dz = wrapHalf(pz / SPACING) * SPACING;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  // Normalize: 0 at a lattice point, ~1 at the farthest corner of a cell.
  return Math.min(d / MAX_DIST, 1);
}

// scheme-mode: indexed — bead distance shells cycle through palette[0..7]
export const latticeIso: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lattice Iso',
  description: 'Animated cross-section of a beaded 3D sphere lattice',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': fract/round on 3 axes + sqrt + banding per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.5, composite_4_p75_ms: 11.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./lattice-iso.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const surfaceFreq = getParam(options, paramDefs, 'surfaceFreq');
      const slicePhase = getParam(options, paramDefs, 'slicePhase');
      return {
        u_freq: surfaceFreq * granularity, // surfaceFreq + granularity → lattice density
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

    // z-slice position scaled into the same field space as x,y.
    const pz = slicePhase * freq;

    for (let y = 0; y < height; y++) {
      const ny = ((y - height / 2) / shortEdge) * freq;
      for (let x = 0; x < width; x++) {
        const nx = ((x - width / 2) / shortEdge) * freq;

        const field = latticeField(nx, ny, pz);

        // clamp(int(floor(normalized * PALETTE_SIZE)), 0, PALETTE_SIZE-1)
        const bucketRaw = Math.floor(field * PALETTE_SIZE);
        const bucket = Math.min(Math.max(bucketRaw, 0), PALETTE_SIZE - 1);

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
