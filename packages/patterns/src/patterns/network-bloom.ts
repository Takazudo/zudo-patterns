/**
 * network-bloom.ts — network nodes blooming open/closed in a radial wave
 * (animated GLSL pattern). Batch 196 — circuits-networks (epic pgen#2960, Wave 6).
 *
 * A grid of nodes whose effective radius "blooms": each node's gating radius is
 * driven by a radial wave from the center, bucketed by (distance-from-center −
 * bloomPhase). Nodes inside the current bloom front are drawn (hard-bucketed
 * palette colour); others collapse to background — so the network appears to
 * bloom outward in concentric rings. Motion comes entirely from the
 * host-resolved `bloomPhase` param — the shader contains NO time math.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'network-bloom';

const PALETTE_SIZE = 8;
const BASE_CELL = 50; // node spacing px at granularity=1

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bloomPhase',
    label: 'Bloom Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Max node radius as a fraction of the cell (structural).
  {
    type: 'slider',
    key: 'maxRadius',
    label: 'Max Radius',
    min: 0.15,
    max: 0.49,
    step: 0.01,
    defaultValue: 0.4,
  },
  // Ring bands per cell-width (controls bloom ring spacing, structural).
  {
    type: 'slider',
    key: 'ringScale',
    label: 'Ring Scale',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  bloomPhase: {
    paramKey: 'bloomPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one ring-band per loop → seamless outward bloom
  },
};

// scheme-mode: indexed — bloomed nodes cycle through palette[1..7]; bg = palette[0]
export const networkBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Network Bloom',
  description: 'Network nodes blooming outward in concentric rings',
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
    loadFragSource: () => import('./network-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
      const maxRadius = getParam(options, paramDefs, 'maxRadius');
      const ringScale = getParam(options, paramDefs, 'ringScale');
      const cell = Math.fround(BASE_CELL / granularity);
      return {
        u_cell: cell,
        u_bloomPhase: bloomPhase,
        u_maxRadius: maxRadius,
        u_ringScale: ringScale,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
    const maxRadius = getParam(options, paramDefs, 'maxRadius');
    const ringScale = getParam(options, paramDefs, 'ringScale');
    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const cxPix = width / 2;
    const cyPix = height / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const fx = x / cell - Math.floor(x / cell) - 0.5;
        const fy = y / cell - Math.floor(y / cell) - 0.5;
        const dNode = Math.sqrt(fx * fx + fy * fy);

        // Radial ring band from canvas center.
        const dCx = (x - cxPix) / cell;
        const dCy = (y - cyPix) / cell;
        const ringD = Math.sqrt(dCx * dCx + dCy * dCy) * ringScale;
        const band = ringD - bloomPhase;
        // fract gives a 0..1 bloom envelope per ring → node radius gate.
        const env = band - Math.floor(band);
        const gateRadius = maxRadius * env;

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (dNode < gateRadius) {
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
