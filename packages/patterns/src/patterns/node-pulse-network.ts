/**
 * node-pulse-network.ts — grid of network nodes pulsing in a radial wave
 * (animated GLSL pattern). Batch 196 — circuits-networks (epic pgen#2960, Wave 6).
 *
 * A square lattice of circular nodes. A radial pulse emanates from the canvas
 * center: each node's size/brightness is driven by (distance-from-center −
 * pulsePhase), hard-bucketed into palette bands so rings of nodes light up in
 * sequence. Motion comes entirely from the host-resolved `pulsePhase` param —
 * the shader contains NO time math.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'node-pulse-network';

const PALETTE_SIZE = 8;
const BASE_CELL = 52; // node spacing px at granularity=1

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Node radius as a fraction of the cell (structural).
  {
    type: 'slider',
    key: 'nodeRadius',
    label: 'Node Radius',
    min: 0.1,
    max: 0.48,
    step: 0.01,
    defaultValue: 0.3,
  },
  // Ring spacing — bands of pulse per cell-width (structural).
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
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one ring-band per loop → seamless outward pulse
  },
};

// scheme-mode: indexed — nodes cycle through palette[1..7]; gaps = palette[0]
export const nodePulseNetwork: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Node Pulse Network',
  description: 'Grid of network nodes lit by a radial pulse from the center',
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
    loadFragSource: () => import('./node-pulse-network.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const nodeRadius = getParam(options, paramDefs, 'nodeRadius');
      const ringScale = getParam(options, paramDefs, 'ringScale');
      const cell = Math.fround(BASE_CELL / granularity);
      return {
        u_cell: cell,
        u_pulsePhase: pulsePhase,
        u_nodeRadius: nodeRadius,
        u_ringScale: ringScale,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const nodeRadius = getParam(options, paramDefs, 'nodeRadius');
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
        // Local cell coords; node center at cell center (0.5,0.5).
        const fx = x / cell - Math.floor(x / cell) - 0.5;
        const fy = y / cell - Math.floor(y / cell) - 0.5;
        const dNode = Math.sqrt(fx * fx + fy * fy);

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (dNode < nodeRadius) {
          // Radial distance from canvas center, in cell units → ring band.
          const dCx = (x - cxPix) / cell;
          const dCy = (y - cyPix) / cell;
          const ringD = Math.sqrt(dCx * dCx + dCy * dCy) * ringScale;
          const band = ringD - pulsePhase;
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
