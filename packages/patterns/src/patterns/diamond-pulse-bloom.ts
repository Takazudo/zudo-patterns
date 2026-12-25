/**
 * diamond-pulse-bloom.ts — pulsing concentric diamond rings (animated GLSL)
 *
 * Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds family).
 *
 * Concentric diamonds (city-block / L1 distance from canvas center) bucketed
 * into palette bands. `pulsePhase` scrolls the bands outward, so rings appear
 * to bloom from the center. Integer floor-bucket math (no sin-hash) keeps
 * CPU↔GPU byte parity robust. NO time math — `pulsePhase` is host-resolved.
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

const PATTERN_NAME = 'diamond-pulse-bloom';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Ring density across the short edge.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — diamond rings cycle through palette[0..7]
export const diamondPulseBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Diamond Pulse Bloom',
  description: 'Concentric diamond rings pulsing outward from the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./diamond-pulse-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      return {
        u_ringScale: Math.fround(ringCount / granularity),
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const ringCount = getParam(options, paramDefs, 'ringCount');

    const ringScale = Math.fround(ringCount / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cx = width / 2;
    const cy = height / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - cy) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - cx) / shortEdge;

        // L1 (diamond) distance from center.
        const dist = (Math.abs(nx) + Math.abs(ny)) * ringScale;

        const band = dist + pulsePhase;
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
