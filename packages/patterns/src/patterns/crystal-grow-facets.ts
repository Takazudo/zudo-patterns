/**
 * crystal-grow-facets.ts — radial crystal facets (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass).
 *
 * Splits the plane into angular facet sectors about the canvas center and bands
 * each sector by radius, so the field reads as a faceted crystal viewed down its
 * growth axis. A host-resolved phase (`growPhase`) scrolls the radial bands
 * outward so the crystal appears to grow. The shader contains NO time math.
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

const PATTERN_NAME = 'crystal-grow-facets';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'growPhase',
    label: 'Grow Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Number of angular facets. Default 6 ≡ old constant.
  {
    type: 'slider',
    key: 'facetCount',
    label: 'Facet Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Radial band density. Default 5 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 1,
    max: 14,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  growPhase: {
    paramKey: 'growPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — facet bands cycle through palette[0..7]
export const crystalGrowFacets: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Crystal Grow Facets',
  description: 'Radial crystal facets whose bands grow outward from the center — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length + atan + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./crystal-grow-facets.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const growPhase = getParam(options, paramDefs, 'growPhase');
      const facetCount = getParam(options, paramDefs, 'facetCount');
      const ringDensity = getParam(options, paramDefs, 'ringDensity');

      return {
        u_ringDensity: ringDensity * granularity, // density + granularity folded
        u_growPhase: growPhase,
        u_facetCount: facetCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringDensity = getParam(options, paramDefs, 'ringDensity');
    const ringK = ringDensity * granularity;
    const growPhase = getParam(options, paramDefs, 'growPhase');
    const facetCount = getParam(options, paramDefs, 'facetCount');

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
        const ang01 = angle / TWO_PI + 0.5;

        // Facet sector index + radial growth band.
        const facet = Math.floor(ang01 * facetCount);
        const band = radius * ringK - growPhase + facet;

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
