/**
 * tess-pinwheel-rotor-spin.ts — rotating-sector pinwheel tessellation (animated GLSL twin)
 *
 * Structure Patterns +20 epic pgen#2956, sub pgen#2962 (Tessellations & Tilings +8 animated).
 *
 * Each square tile of a granularity-scaled grid is divided into angular sectors
 * about its center; the sector index picks a palette bucket. A host-resolved
 * phase (`rotorPhase`) rotates the sector boundaries so every tile reads as a
 * spinning pinwheel. NO time math in the shader.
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

const PATTERN_NAME = 'tess-pinwheel-rotor-spin';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_TILE = 64;

const paramDefs: ParamDef[] = [
  // Motion carrier — pinwheel rotation in turns. Default 0 = static.
  {
    type: 'slider',
    key: 'rotorPhase',
    label: 'Rotor Phase',
    min: -4,
    max: 4,
    step: 0.001,
    defaultValue: 0,
  },
  // Structural: number of angular sectors per pinwheel tile.
  {
    type: 'slider',
    key: 'sectors',
    label: 'Sectors',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  rotorPhase: {
    paramKey: 'rotorPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // exactly one full turn per loop → seamless spin
  },
};

// scheme-mode: indexed — sectors cycle through palette[0..7]
export const tessPinwheelRotorSpin: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tess Pinwheel Rotor Spin',
  description: 'Pinwheel tessellation whose angular sectors rotate within each tile',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tess-pinwheel-rotor-spin.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rotorPhase = getParam(options, paramDefs, 'rotorPhase');
      const sectors = getParam(options, paramDefs, 'sectors');
      return {
        u_tileSize: BASE_TILE / granularity,
        u_rotorPhase: rotorPhase,
        u_sectors: sectors,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rotorPhase = getParam(options, paramDefs, 'rotorPhase');
    const sectors = getParam(options, paramDefs, 'sectors');
    const tileSize = BASE_TILE / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Local coords within the tile, centered.
        const lx = (x % tileSize) / tileSize - 0.5;
        const ly = (y % tileSize) / tileSize - 0.5;

        const angle = Math.atan2(ly, lx);
        // Angular fraction [0,1) plus rotation phase (in turns).
        const a01 = angle / TWO_PI + 0.5 + rotorPhase;
        const sector = Math.floor(a01 * sectors);

        const bucketRaw = sector;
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
