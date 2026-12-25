/**
 * geode-shimmer-rings.ts — concentric geode rings (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass).
 *
 * Bands the plane by distance from the canvas center into concentric palette
 * rings, like the layered crust of a sliced geode. A host-resolved phase
 * (`ringPhase`) scrolls the rings inward so the geode shimmers. The shader
 * contains NO time math.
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

const PATTERN_NAME = 'geode-shimmer-rings';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'ringPhase',
    label: 'Ring Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Ring band density. Default 7 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 2,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  // Ring-edge wobble amount around the circle. Default 0.4 ≡ old constant.
  {
    type: 'slider',
    key: 'wobble',
    label: 'Edge Wobble',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Wobble lobe count (how many bumps around the ring). Default 5 ≡ old constant.
  {
    type: 'slider',
    key: 'wobbleLobes',
    label: 'Wobble Lobes',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ringPhase: {
    paramKey: 'ringPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — geode rings cycle through palette[0..7]
export const geodeShimmerRings: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Geode Shimmer Rings',
  description: 'Concentric geode rings that scroll inward and shimmer — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length + atan + sin + a few arith ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./geode-shimmer-rings.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ringPhase = getParam(options, paramDefs, 'ringPhase');
      const ringDensity = getParam(options, paramDefs, 'ringDensity');
      const wobble = getParam(options, paramDefs, 'wobble');
      const wobbleLobes = getParam(options, paramDefs, 'wobbleLobes');

      return {
        u_ringDensity: ringDensity * granularity, // density + granularity folded
        u_ringPhase: ringPhase,
        u_wobble: wobble,
        u_wobbleLobes: wobbleLobes,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringDensity = getParam(options, paramDefs, 'ringDensity');
    const ringK = ringDensity * granularity;
    const ringPhase = getParam(options, paramDefs, 'ringPhase');
    const wobble = getParam(options, paramDefs, 'wobble');
    const wobbleLobes = getParam(options, paramDefs, 'wobbleLobes');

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

        const radius = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Wobbly radial band coordinate, scrolling inward.
        const wob = Math.sin(angle * wobbleLobes) * wobble;
        const band = radius * ringK + wob - ringPhase;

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
