/**
 * mesh-wave-ripple.ts — grid mesh with a diagonal Manhattan wave (animated)
 *
 * GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices.
 *
 * A square mesh is bucketed by Manhattan distance (gx + gy) from the top-left
 * corner, producing diagonal wave fronts. A host-resolved `wavePhase` slides the
 * fronts so a ripple sweeps across the mesh in a seamless loop. NO time math in
 * the shader. Integer floor-bucket math keeps the static (neutral phase) output
 * byte-stable CPU↔GPU.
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

const PATTERN_NAME = 'mesh-wave-ripple';

const PALETTE_SIZE = 8;
const BASE_CELLS = 18;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -24,
    max: 24,
    step: 0.01,
    defaultValue: 0,
  },
  // Wave band width in cells. Structural, no motion.
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [16], // one PALETTE_SIZE-band (×bandWidth=2) cycle per loop → seamless ripple
  },
};

// scheme-mode: indexed — diagonal wave bands cycle through palette[0..7]
export const meshWaveRipple: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Mesh Wave Ripple',
  description: 'Grid mesh with a diagonal wave rippling across — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one floor + a couple arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.45, composite_4_p75_ms: 0.85 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./mesh-wave-ripple.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');
      const bandWidth = getParam(options, paramDefs, 'bandWidth');

      const u_cellCount = Math.fround(BASE_CELLS * granularity);
      const u_wavePhase = Math.fround(wavePhase);
      const u_bandWidth = Math.fround(bandWidth);

      return {
        u_cellCount,
        u_wavePhase,
        u_bandWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');

    const cellCount = Math.fround(BASE_CELLS * granularity);
    const phase = Math.fround(wavePhase);
    const bw = Math.fround(bandWidth);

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

        const manh = gix + giy + phase;
        const band = Math.floor(manh / Math.max(bw, 1));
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
