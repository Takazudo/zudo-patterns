/**
 * tess-spectral-hue-cycle.ts — synchronized hue-cycling tessellation (animated GLSL twin)
 *
 * Structure Patterns +20 epic pgen#2956, sub pgen#2962 (Tessellations & Tilings +8 animated).
 *
 * A granularity-scaled hexagonal-offset brick tessellation. Every tile holds a
 * fixed base bucket; a host-resolved phase (`huePhase`) is added uniformly to all
 * tiles, so the whole mosaic rotates through the palette in lockstep (a spectral
 * cycle). Distinct from the diagonal color wave (which sweeps spatially). NO time
 * math in the shader.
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

const PATTERN_NAME = 'tess-spectral-hue-cycle';

const PALETTE_SIZE = 8;
const BASE_TILE = 52;

const paramDefs: ParamDef[] = [
  // Motion carrier — uniform palette rotation across all tiles. Default 0 = static.
  {
    type: 'slider',
    key: 'huePhase',
    label: 'Hue Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural: per-row horizontal brick offset (0 = aligned grid, 0.5 = half-brick).
  {
    type: 'slider',
    key: 'brickOffset',
    label: 'Brick Offset',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  huePhase: {
    paramKey: 'huePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE], // one full palette rotation per loop → seamless
  },
};

// scheme-mode: indexed — bricks cycle through palette[0..7] in lockstep
export const tessSpectralHueCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tess Spectral Hue Cycle',
  description: 'Offset-brick tessellation whose whole palette rotates in lockstep',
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
    loadFragSource: () => import('./tess-spectral-hue-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const huePhase = getParam(options, paramDefs, 'huePhase');
      const brickOffset = getParam(options, paramDefs, 'brickOffset');
      return {
        u_tileSize: BASE_TILE / granularity,
        u_huePhase: huePhase,
        u_brickOffset: brickOffset,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const huePhase = getParam(options, paramDefs, 'huePhase');
    const brickOffset = getParam(options, paramDefs, 'brickOffset');
    const tileSize = BASE_TILE / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ty = Math.floor(y / tileSize);
      // Offset alternating rows horizontally (brick bond).
      const shift = (ty % 2) * brickOffset * tileSize;
      for (let x = 0; x < width; x++) {
        const tx = Math.floor((x + shift) / tileSize);

        const baseRaw = tx * 3 + ty * 5;
        const raw = baseRaw + Math.floor(huePhase);
        const bucket = ((raw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
