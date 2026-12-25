/**
 * tess-phason-flip-shuffle.ts — phason-flip rhombus tessellation (animated GLSL twin)
 *
 * Structure Patterns +20 epic pgen#2956, sub pgen#2962 (Tessellations & Tilings +8 animated).
 *
 * Evokes the phason flips of a quasicrystal tiling: a grid of rhombus tiles each
 * shown in one of two palette colors. A traveling threshold (`flipPhase`) flips
 * tiles between their two states as it sweeps across the grid, so the mosaic
 * appears to reshuffle. Flip state is discrete, so both u_modActive branches use
 * identical math and the static branch byte-matches CPU. NO time math.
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

const PATTERN_NAME = 'tess-phason-flip-shuffle';

const PALETTE_SIZE = 8;
const BASE_TILE = 40;

const paramDefs: ParamDef[] = [
  // Motion carrier — flip-threshold position sweeping the grid. Default 0 = static.
  {
    type: 'slider',
    key: 'flipPhase',
    label: 'Flip Phase',
    min: -2,
    max: 2,
    step: 0.001,
    defaultValue: 0,
  },
  // Structural: palette distance between the two flip states.
  {
    type: 'slider',
    key: 'flipSpread',
    label: 'Flip Spread',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flipPhase: {
    paramKey: 'flipPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full flip-wave traversal per loop → seamless
  },
};

// scheme-mode: indexed — rhombi cycle through palette[0..7]
export const tessPhasonFlipShuffle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tess Phason Flip Shuffle',
  description: 'Quasicrystal-style rhombus tiling whose tiles flip color in a traveling wave',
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
    loadFragSource: () => import('./tess-phason-flip-shuffle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flipPhase = getParam(options, paramDefs, 'flipPhase');
      const flipSpread = getParam(options, paramDefs, 'flipSpread');
      return {
        u_tileSize: BASE_TILE / granularity,
        u_flipPhase: flipPhase,
        u_flipSpread: flipSpread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flipPhase = getParam(options, paramDefs, 'flipPhase');
    const flipSpread = getParam(options, paramDefs, 'flipSpread');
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

        // Base bucket per tile.
        const baseRaw = tx + ty * 2;
        const base = ((baseRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Flip wave: a diagonal threshold; tiles ahead of the crest are flipped.
        const wave = (tx + ty) * 0.2 - flipPhase;
        const flipped = wave - Math.floor(wave) < 0.5 ? 0 : 1;

        const raw = base + flipped * flipSpread;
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
