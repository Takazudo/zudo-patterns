/**
 * tess-glint-shimmer-sweep.ts — shimmer-sweep tessellation (animated GLSL twin)
 *
 * Structure Patterns +20 epic pgen#2956, sub pgen#2962 (Tessellations & Tilings +8 animated).
 *
 * A granularity-scaled square grid; each tile keeps a fixed palette bucket. A
 * diagonal highlight band sweeps across the grid, brightening tiles near its
 * crest. The band position is the host-resolved phase (`shimmerPhase`). Motion
 * is purely brightness, so both u_modActive branches share identical math and
 * the static branch byte-matches CPU generate(). NO time math in the shader.
 *
 * Modelled on depth-tunnel-round.{ts,frag}.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'tess-glint-shimmer-sweep';

const PALETTE_SIZE = 8;
const BASE_TILE = 44;

const paramDefs: ParamDef[] = [
  // Motion carrier — diagonal position of the shimmer crest (in band cycles). Default 0.
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -4,
    max: 4,
    step: 0.001,
    defaultValue: 0,
  },
  // Structural: how strongly the crest brightens tiles (0 = none, 1 = to white-ish).
  {
    type: 'slider',
    key: 'shimmerStrength',
    label: 'Shimmer Strength',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band cycle per loop → seamless sweep
  },
};

// scheme-mode: indexed — tiles cycle through palette[0..7]
export const tessGlintShimmerSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tess Glint Shimmer Sweep',
  description: 'Tessellation with a diagonal highlight band shimmering across the tiles',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tess-glint-shimmer-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const shimmerStrength = getParam(options, paramDefs, 'shimmerStrength');
      return {
        u_tileSize: BASE_TILE / granularity,
        u_shimmerPhase: shimmerPhase,
        u_shimmerStrength: shimmerStrength,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const shimmerStrength = getParam(options, paramDefs, 'shimmerStrength');
    const tileSize = BASE_TILE / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const tx = Math.floor(x / tileSize);
        const ty = Math.floor(y / tileSize);

        // Fixed tile bucket.
        const raw = tx * 2 + ty * 5;
        const bucket = ((raw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Shimmer crest: triangular wave of the diagonal-minus-phase coordinate.
        const d = (tx + ty) * 0.18 - shimmerPhase;
        const tri = 1 - 2 * Math.abs(d - Math.floor(d) - 0.5); // [0,1], crest at fract=0.5
        const glint = shimmerStrength * tri * tri;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr + (255 - cr) * glint;
        data[idx + 1] = cg + (255 - cg) * glint;
        data[idx + 2] = cb + (255 - cb) * glint;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
