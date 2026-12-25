/**
 * kufic-band-march.ts — angular Kufic-script band lattice marching (animated GLSL).
 *
 * Cultural Patterns +20, Wave 5, batch basic-180, sub pgen#2993
 * (family: islamic-arabesque).
 *
 * Square Kufic script reads as blocky right-angle strokes on a grid. Here each
 * cell's quantized (stepped) diagonal coordinate selects a palette band, giving
 * a woven angular-script texture; the whole lattice marches diagonally via the
 * host-resolved `marchOffset` param. The shader contains NO time math.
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

const PATTERN_NAME = 'kufic-band-march';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'marchOffset',
    label: 'Band March',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Grid cell density. Default 14 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'cellDensity',
    label: 'Cell Density',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  // Number of quantized script steps per band cycle (blockiness).
  {
    type: 'slider',
    key: 'scriptSteps',
    label: 'Script Steps',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // Diagonal skew — angle the marching bands lean at.
  {
    type: 'slider',
    key: 'skew',
    label: 'Stroke Skew',
    min: -2,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  marchOffset: {
    paramKey: 'marchOffset',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — script cells cycle through palette[0..7]
export const kuficBandMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kufic Band March',
  description: 'Angular Kufic-script grid bands marching diagonally',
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
    loadFragSource: () => import('./kufic-band-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const marchOffset = getParam(options, paramDefs, 'marchOffset');
      const cellDensity = getParam(options, paramDefs, 'cellDensity');
      const scriptSteps = getParam(options, paramDefs, 'scriptSteps');
      const skew = getParam(options, paramDefs, 'skew');
      return {
        u_cellK: cellDensity * granularity,
        u_marchOffset: marchOffset,
        u_scriptSteps: scriptSteps,
        u_skew: skew,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellDensity = getParam(options, paramDefs, 'cellDensity');
    const cellK = cellDensity * granularity;
    const marchOffset = getParam(options, paramDefs, 'marchOffset');
    const scriptSteps = getParam(options, paramDefs, 'scriptSteps');
    const skew = getParam(options, paramDefs, 'skew');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge;

        // Grid cell coordinates.
        const gx = Math.floor(ux * cellK);
        const gy = Math.floor(uy * cellK);

        // Diagonal march coordinate, quantized into blocky script steps.
        const diag = gx + gy * skew + marchOffset * cellK;
        const stepped = Math.floor(diag / scriptSteps);

        // Mix in a per-cell parity so cells read as woven strokes, not pure stripes.
        const parity = ((((gx + gy) % 2) + 2) % 2);
        const band = stepped + parity;
        const bucketRaw = Math.floor(band);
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
