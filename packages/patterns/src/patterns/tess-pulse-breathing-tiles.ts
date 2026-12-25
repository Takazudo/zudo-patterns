/**
 * tess-pulse-breathing-tiles.ts — breathing-scale square tessellation (animated GLSL twin)
 *
 * Structure Patterns +20 epic pgen#2956, sub pgen#2962 (Tessellations & Tilings +8 animated).
 *
 * A granularity-scaled square grid where each tile is a filled square whose
 * half-extent breathes in/out with a host-resolved phase (`breathePhase`).
 * Inside the breathing square → the tile's palette bucket; outside → background
 * (palette[0]) which forms the grout grid. NO time math in the shader.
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

const PATTERN_NAME = 'tess-pulse-breathing-tiles';

const PALETTE_SIZE = 8;
const BASE_TILE = 56;

const paramDefs: ParamDef[] = [
  // Motion carrier — breathing offset (Chebyshev half-extent delta). Default 0 = static.
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -0.45,
    max: 0.45,
    step: 0.001,
    defaultValue: 0,
  },
  // Structural: base half-extent of each filled tile (0.5 = touching, grid-tight).
  {
    type: 'slider',
    key: 'tileFill',
    label: 'Tile Fill',
    min: 0.2,
    max: 0.5,
    step: 0.005,
    defaultValue: 0.42,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [0.12], // gentle in/out breathing, sine returns to 0 at loop end
  },
};

// scheme-mode: indexed — tiles cycle through palette[1..7], grout = palette[0]
export const tessPulseBreathingTiles: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tess Pulse Breathing Tiles',
  description: 'Square tessellation whose tiles breathe larger and smaller in unison',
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
    loadFragSource: () => import('./tess-pulse-breathing-tiles.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const tileFill = getParam(options, paramDefs, 'tileFill');
      return {
        u_tileSize: BASE_TILE / granularity,
        u_breathePhase: breathePhase,
        u_tileFill: tileFill,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');
    const tileFill = getParam(options, paramDefs, 'tileFill');
    const tileSize = BASE_TILE / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const half = tileFill + breathePhase;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const tx = Math.floor(x / tileSize);
        const ty = Math.floor(y / tileSize);

        // Local centered coord in [-0.5, 0.5).
        const lx = (x % tileSize) / tileSize - 0.5;
        const ly = (y % tileSize) / tileSize - 0.5;
        const cheb = Math.max(Math.abs(lx), Math.abs(ly));

        let bucket: number;
        if (cheb < half) {
          // Inside breathing tile → fg bucket cycled across tiles.
          const raw = tx + ty * 3 + 1;
          bucket = ((raw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          if (bucket === 0) bucket = 1; // keep fg off the bg slot
        } else {
          bucket = 0; // grout / background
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
