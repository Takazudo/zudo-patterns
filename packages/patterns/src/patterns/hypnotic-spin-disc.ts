/**
 * hypnotic-spin-disc.ts — rotating radial-spoke disc illusion (animated GLSL twin)
 *
 * Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984).
 *
 * Maps each pixel to polar coords about the canvas center and buckets it by
 * angular spoke + radial ring into the palette. A host-resolved `spinPhase`
 * rotates the whole disc; when the rotation completes one full spoke period per
 * loop the wheel appears to spin endlessly (spin-wheel illusion). The shader
 * contains NO time math — `spinPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'hypnotic-spin-disc';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ─ host pre-resolves; default 0 = static. NO time math. ──
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws) ─────────────────
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes',
    min: 4,
    max: 48,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 1,
    max: 20,
    step: 0.5,
    defaultValue: 8,
  },
  // ── B-type granularity ─ folded into the radial ring scale. ───────────────
  granularityParam(),
];

/**
 * Sawtooth LFO ramps spinPhase across exactly one spoke period per 4s loop,
 * producing a continuous rotation that wraps seamlessly at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — spokes/rings cycle through palette[0..7]
export const hypnoticSpinDisc: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Hypnotic Spin Disc',
  description: 'Rotating radial-spoke disc that fuses into an endlessly spinning wheel illusion',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one atan + a couple trig/arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./hypnotic-spin-disc.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const spokes = getParam(options, paramDefs, 'spokes');
      const ringDensity = getParam(options, paramDefs, 'ringDensity');
      return {
        u_spinPhase: spinPhase,
        u_spokes: spokes,
        u_ringScale: ringDensity * granularity, // ringDensity + granularity folded
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const spokes = getParam(options, paramDefs, 'spokes');
    const ringDensity = getParam(options, paramDefs, 'ringDensity');
    const ringScale = ringDensity * granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const rm = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        const ang01 = angle / TWO_PI + 0.5 + spinPhase;
        const spokeBand = Math.floor(ang01 * spokes);
        const ringBand = Math.floor(rm * ringScale);

        const bucketRaw = spokeBand + ringBand;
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
