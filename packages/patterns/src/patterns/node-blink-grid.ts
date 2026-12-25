/**
 * node-blink-grid.ts — lattice of nodes that blink on/off in marching waves (animated)
 *
 * GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices.
 *
 * A square lattice of nodes (square dots at each cell center). Nodes light up
 * in diagonal parity waves (gx + gy + phase); even waves are "on". A
 * host-resolved `blinkPhase` marches the lit wave across the lattice in a
 * seamless loop. NO time math in the shader. The on/off decision is an integer
 * parity test, so the static (neutral phase) output is byte-stable CPU↔GPU.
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

const PATTERN_NAME = 'node-blink-grid';

const PALETTE_SIZE = 8;
const BASE_CELLS = 12;

const paramDefs: ParamDef[] = [
  // Blink march phase (integer wave steps). Default 0.
  {
    type: 'slider',
    key: 'blinkPhase',
    label: 'Blink Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // Node radius as a fraction of the half-cell. Structural, no motion.
  {
    type: 'slider',
    key: 'nodeRadius',
    label: 'Node Radius',
    min: 0.2,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  blinkPhase: {
    paramKey: 'blinkPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [8], // 8 wave-steps per loop (even count keeps parity seamless)
  },
};

// scheme-mode: indexed — lit nodes use palette[1..7], gaps use palette[0]
export const nodeBlinkGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Node Blink Grid',
  description: 'Lattice of nodes blinking on/off in marching waves — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few abs/floor/mod ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./node-blink-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const blinkPhase = getParam(options, paramDefs, 'blinkPhase');
      const nodeRadius = getParam(options, paramDefs, 'nodeRadius');

      const u_cellCount = Math.fround(BASE_CELLS * granularity);
      const u_blinkPhase = Math.fround(blinkPhase);
      const u_nodeRadius = Math.fround(nodeRadius);

      return {
        u_cellCount,
        u_blinkPhase,
        u_nodeRadius,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const blinkPhase = getParam(options, paramDefs, 'blinkPhase');
    const nodeRadius = getParam(options, paramDefs, 'nodeRadius');

    const cellCount = Math.fround(BASE_CELLS * granularity);
    const phase = Math.fround(blinkPhase);
    const nr = Math.fround(nodeRadius);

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
      const ly = (y - giy * cell) / cell - 0.5;
      for (let x = 0; x < width; x++) {
        const gix = Math.floor(x / cell);
        const lx = (x - gix * cell) / cell - 0.5;
        const r = Math.max(Math.abs(lx), Math.abs(ly)) * 2;
        const inNode = r < nr;

        const wave = Math.floor(gix + giy + phase);
        const lit = ((wave % 2) + 2) % 2 < 0.5;

        let bucket: number;
        if (inNode && lit) {
          bucket = (((wave % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1)) + 1;
        } else {
          bucket = 0;
        }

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
