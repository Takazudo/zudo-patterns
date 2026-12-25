/**
 * mesh-signal-ripple.ts — diamond mesh cells lit by a travelling signal ripple
 * (animated GLSL pattern). Batch 196 — circuits-networks (epic pgen#2960, Wave 6).
 *
 * A diamond (rotated-square) mesh. A directional signal ripples across the mesh:
 * each cell is bucketed by (cell-projection-along-direction − ripplePhase),
 * hard-floored into palette bands so a wave of colour sweeps the network mesh.
 * Motion comes entirely from the host-resolved `ripplePhase` param — the shader
 * contains NO time math.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'mesh-signal-ripple';

const PALETTE_SIZE = 8;
const BASE_CELL = 50; // diamond half-diagonal px at granularity=1

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Mesh edge thickness as a fraction of the cell (structural).
  {
    type: 'slider',
    key: 'edgeWidth',
    label: 'Edge Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.2,
  },
  // Ripple bands per cell along the signal direction (structural).
  {
    type: 'slider',
    key: 'rippleBands',
    label: 'Ripple Bands',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one ripple-band per loop → seamless signal sweep
  },
};

// scheme-mode: indexed — mesh edges cycle through palette[1..7]; faces = palette[0]
export const meshSignalRipple: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Mesh Signal Ripple',
  description: 'Diamond network mesh swept by a travelling signal ripple',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./mesh-signal-ripple.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
      const rippleBands = getParam(options, paramDefs, 'rippleBands');
      const cell = Math.fround(BASE_CELL / granularity);
      return {
        u_cell: cell,
        u_ripplePhase: ripplePhase,
        u_edgeWidth: edgeWidth,
        u_rippleBands: rippleBands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const rippleBands = getParam(options, paramDefs, 'rippleBands');
    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Diamond mesh: |u| + |v| metric in a rotated lattice. Use the L1
        // distance of the fractional cell coords from the cell center.
        const u = (x + y) / cell;
        const v = (x - y) / cell;
        const fu = u - Math.floor(u) - 0.5;
        const fv = v - Math.floor(v) - 0.5;
        const edgeDist = Math.min(Math.abs(fu), Math.abs(fv));

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (edgeDist < edgeWidth * 0.5) {
          // Signal direction along u (= x+y). Cell-projection drives the band.
          const proj = u * rippleBands;
          const band = proj - ripplePhase;
          const bucketRaw = Math.floor(band);
          const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const c = colors[(bucket % 7) + 1];
          r = c[0];
          g = c[1];
          b = c[2];
        }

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
