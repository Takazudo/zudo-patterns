/**
 * gyroid-twist.ts — animated gyroid iso-slice with a radial screw twist (GLSL).
 *
 * GLSL Animated Patterns epic pgen#2637, batch 35 sub pgen#2644.
 *
 * Evaluates the gyroid implicit field
 *   F(x,y,z) = sin x·cos y + sin y·cos z + sin z·cos x
 * at z = twistPhase, but first rotates (x,y) by an angle proportional to the
 * radius (a screw / twist). The radial twist warps the lattice cross-section
 * into a spiral; advancing twistPhase both rotates the screw and slides the
 * z-slice, so the structure swirls. Field is normalized to [0,1] and
 * hard-bucketed through the palette. Motion comes from the modulatable
 * `twistPhase` param — the shader contains NO time math.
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

const PATTERN_NAME = 'gyroid-twist';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Twist phase (radians): drives both the screw rotation offset and the z-slice
  // so the lattice swirls. Host pre-resolves modulation. Default MUST be 0.
  {
    type: 'slider',
    key: 'twistPhase',
    label: 'Twist',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Base spatial frequency. Default 6 ≡ old BASE_FREQ ⇒ byte-identical default.
  // Folded with granularity into u_freq. seedRandomize:false (0 PRNG draws).
  {
    type: 'slider',
    key: 'surfaceFreq',
    label: 'Surface Frequency',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  // Screw rate: radians of (x,y) rotation per unit radius in field space — sets
  // how tightly the lattice spirals. Default 1.5 ≡ old TWIST_K ⇒ byte-identical.
  // Threaded through gyroidTwistField() as u_twistK. seedRandomize:false.
  {
    type: 'slider',
    key: 'twistStrength',
    label: 'Twist Strength',
    min: 0,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps twistPhase across one full spatial period (2π)
 * per 4s loop. Both the screw-rotation offset and the z-slice are 2π-periodic,
 * so the seam is invisible and `loopable: true` holds.
 */
const defaultModulations: Record<string, ParamModulation> = {
  twistPhase: {
    paramKey: 'twistPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/**
 * Gyroid field with radial screw twist, normalized to [0,1].
 * (px,py) are pre-scaled field-space coords; the rotation angle ∝ radius
 * (scaled by twistK) plus the twist phase. Mirrors gyroid-twist.frag
 * term-for-term.
 */
function gyroidTwistField(
  px: number,
  py: number,
  phase: number,
  twistK: number,
): number {
  const r = Math.sqrt(px * px + py * py);
  const a = r * twistK + phase;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  // Rotate (px,py) by angle a (screw twist).
  const rx = px * ca - py * sa;
  const ry = px * sa + py * ca;
  const pz = phase; // z-slice slides with the same phase
  const v =
    Math.sin(rx) * Math.cos(ry) +
    Math.sin(ry) * Math.cos(pz) +
    Math.sin(pz) * Math.cos(rx);
  return (v + 3) / 6; // [-3,3] -> [0,1]
}

// scheme-mode: indexed — banded iso cells cycle through palette[0..7]
export const gyroidTwist: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Gyroid Twist',
  description: 'Gyroid iso-slice with a radial screw twist — swirling 3D lattice',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': sqrt + rotation + 6 trig + banding per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 7.0, composite_4_p75_ms: 14.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./gyroid-twist.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const surfaceFreq = getParam(options, paramDefs, 'surfaceFreq');
      const twistStrength = getParam(options, paramDefs, 'twistStrength');
      const twistPhase = getParam(options, paramDefs, 'twistPhase');
      return {
        u_freq: surfaceFreq * granularity,
        u_twistK: twistStrength,
        u_twistPhase: twistPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const surfaceFreq = getParam(options, paramDefs, 'surfaceFreq');
    const freq = surfaceFreq * granularity;
    const twistStrength = getParam(options, paramDefs, 'twistStrength');
    const twistPhase = getParam(options, paramDefs, 'twistPhase');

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

        const field = gyroidTwistField(nx, ny, twistPhase, twistStrength);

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
