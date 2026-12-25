/**
 * tess-chroma-flow-wave.ts — square tessellation with a traveling color wave (animated GLSL twin)
 *
 * Structure Patterns +20 epic pgen#2956, sub pgen#2962 (Tessellations & Tilings +8 animated).
 *
 * Tiles a square grid (granularity-scaled). Each tile's palette bucket is the
 * floor of a diagonal coordinate plus a host-resolved phase (`chromaPhase`), so
 * a band of color sweeps diagonally across the tessellation. The shader carries
 * NO time math — chromaPhase is resolved per frame by the host.
 *
 * Modelled on depth-tunnel-round.{ts,frag} (animated CPU↔GPU twin contract).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'tess-chroma-flow-wave';

const PALETTE_SIZE = 8;
const BASE_TILE = 48; // base tile edge in px at granularity 1

const paramDefs: ParamDef[] = [
  // Motion carrier — diagonal color-wave offset. Default 0 = static (neutral).
  {
    type: 'slider',
    key: 'chromaPhase',
    label: 'Chroma Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural: how tightly the diagonal wave bands pack across tiles.
  {
    type: 'slider',
    key: 'waveDensity',
    label: 'Wave Density',
    min: 0.05,
    max: 1,
    step: 0.01,
    defaultValue: 0.25,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  chromaPhase: {
    paramKey: 'chromaPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE], // one full palette cycle per loop → seamless sweep
  },
};

// scheme-mode: indexed — tiles cycle through palette[0..7]
export const tessChromaFlowWave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tess Chroma Flow Wave',
  description: 'Square tessellation with a diagonal color wave sweeping across the tiles',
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
    loadFragSource: () => import('./tess-chroma-flow-wave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const chromaPhase = getParam(options, paramDefs, 'chromaPhase');
      const waveDensity = getParam(options, paramDefs, 'waveDensity');
      return {
        u_tileSize: BASE_TILE / granularity,
        u_chromaPhase: chromaPhase,
        u_waveDensity: waveDensity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const chromaPhase = getParam(options, paramDefs, 'chromaPhase');
    const waveDensity = getParam(options, paramDefs, 'waveDensity');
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

        // Diagonal wave coordinate across tiles + host-resolved phase.
        const wave = (tx + ty) * waveDensity + chromaPhase;
        const bucketRaw = Math.floor(wave);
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
