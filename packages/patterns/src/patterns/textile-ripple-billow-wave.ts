/**
 * textile-ripple-billow-wave.ts — woven fabric billowing under a sine ripple
 *
 * Structure (epic pgen#2956), sub pgen#2970 — family textiles-weaves.
 *
 * A plain weave whose weft rows are displaced by a traveling sine ripple, so
 * the fabric reads as a billowing cloth. Shading follows the ripple crest. The
 * `ripplePhase` advances the wave and is host-resolved per frame — NO time math.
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

const PATTERN_NAME = 'textile-ripple-billow-wave';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'weaveCells',
    label: 'Weave Cells',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'rippleAmp',
    label: 'Ripple Amplitude',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'rippleFreq',
    label: 'Ripple Frequency',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — weave threads cycle through palette[0..7]
export const textileRippleBillowWave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Textile Ripple Billow Wave',
  description: 'Plain weave billowing under a traveling sine ripple',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./textile-ripple-billow-wave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      const weaveCells = getParam(options, paramDefs, 'weaveCells');
      const rippleAmp = getParam(options, paramDefs, 'rippleAmp');
      const rippleFreq = getParam(options, paramDefs, 'rippleFreq');
      return {
        u_cells: weaveCells * granularity,
        u_ripplePhase: ripplePhase,
        u_rippleAmp: rippleAmp,
        u_rippleFreq: rippleFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = getParam(options, paramDefs, 'weaveCells') * granularity;
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
    const rippleAmp = getParam(options, paramDefs, 'rippleAmp');
    const rippleFreq = getParam(options, paramDefs, 'rippleFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / shortEdge;
      for (let x = 0; x < width; x++) {
        const u = x / shortEdge;

        // Vertical displacement from a traveling ripple.
        const wave = Math.sin((u * rippleFreq + ripplePhase) * TWO_PI);
        const vv = v + wave * rippleAmp;

        const cx = Math.floor(u * cells);
        const cy = Math.floor(vv * cells);
        const over = ((cx + cy) % 2 + 2) % 2;
        const baseBucket = over === 0 ? 1 : 2;

        // Crest highlight where the ripple rises.
        const crest = wave > 0.6 ? 1 : 0;
        const bucket = crest === 1 ? 4 : baseBucket;

        const [cr, cg, cb] = colors[bucket % PALETTE_SIZE];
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
