/**
 * agate-band-drift.ts — drifting agate bands (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass).
 *
 * Stacks horizontal agate layers, each warped by a sine of the horizontal
 * coordinate so the bands undulate like a sliced agate. A host-resolved phase
 * (`driftPhase`) translates the bands vertically so they slowly drift. The
 * shader contains NO time math.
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

const PATTERN_NAME = 'agate-band-drift';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Horizontal band density. Default 6 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'bandDensity',
    label: 'Band Density',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Undulation amplitude of each band. Default 0.5 ≡ old constant.
  {
    type: 'slider',
    key: 'undulation',
    label: 'Undulation',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Horizontal wave count along each band. Default 3 ≡ old constant.
  {
    type: 'slider',
    key: 'waveCount',
    label: 'Wave Count',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — agate bands cycle through palette[0..7]
export const agateBandDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Agate Band Drift',
  description: 'Undulating agate layers that drift vertically — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./agate-band-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const bandDensity = getParam(options, paramDefs, 'bandDensity');
      const undulation = getParam(options, paramDefs, 'undulation');
      const waveCount = getParam(options, paramDefs, 'waveCount');

      return {
        u_bandDensity: bandDensity * granularity, // density + granularity folded
        u_driftPhase: driftPhase,
        u_undulation: undulation,
        u_waveCount: waveCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandDensity = getParam(options, paramDefs, 'bandDensity');
    const bandK = bandDensity * granularity;
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const undulation = getParam(options, paramDefs, 'undulation');
    const waveCount = getParam(options, paramDefs, 'waveCount');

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

        // Sine-warped horizontal band, drifting vertically.
        const wave = Math.sin(px * waveCount * TWO_PI) * undulation;
        const band = py * bandK + wave + driftPhase;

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
