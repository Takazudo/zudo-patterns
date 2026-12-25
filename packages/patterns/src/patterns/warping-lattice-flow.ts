/**
 * warping-lattice-flow.ts — lattice whose rows/cols shear-warp as they flow (animated)
 *
 * GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices.
 *
 * A square lattice whose rows and columns are sheared by an integer wedge
 * proportional to the orthogonal index. A host-resolved `warpPhase` advances the
 * shear so the lattice appears to warp and flow in a seamless loop. NO time math
 * in the shader. The warp uses floor() integer shears, so the static (neutral
 * phase) output is byte-stable CPU↔GPU.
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

const PATTERN_NAME = 'warping-lattice-flow';

const PALETTE_SIZE = 8;
const BASE_CELLS = 16;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'warpPhase',
    label: 'Warp Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // Warp amplitude (cells of shear per orthogonal wedge). Structural, no motion.
  {
    type: 'slider',
    key: 'warpAmp',
    label: 'Warp Amount',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  warpPhase: {
    paramKey: 'warpPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [16], // integer phase sweep keeps the floor() warp seamless per loop
  },
};

// scheme-mode: indexed — warped lattice bands cycle through palette[0..7]
export const warpingLatticeFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Warping Lattice Flow',
  description: 'Lattice whose rows and columns shear-warp as they flow — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few floor ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./warping-lattice-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const warpPhase = getParam(options, paramDefs, 'warpPhase');
      const warpAmp = getParam(options, paramDefs, 'warpAmp');

      const u_cellCount = Math.fround(BASE_CELLS * granularity);
      const u_warpPhase = Math.fround(warpPhase);
      const u_warpAmp = Math.fround(warpAmp);

      return {
        u_cellCount,
        u_warpPhase,
        u_warpAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const warpPhase = getParam(options, paramDefs, 'warpPhase');
    const warpAmp = getParam(options, paramDefs, 'warpAmp');

    const cellCount = Math.fround(BASE_CELLS * granularity);
    const phase = Math.fround(warpPhase);
    const amp = Math.fround(warpAmp);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / Math.max(cellCount, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const giy = Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const gix = Math.floor(x / cell);

        const shearX = Math.floor((giy + phase) * amp);
        const shearY = Math.floor((gix + phase) * amp);
        const warped = (gix + shearX) + (giy + shearY);
        const band = Math.floor(warped);
        const bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
