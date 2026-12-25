/**
 * stained-glass-light-shift.ts — shifting stained-glass cells (animated GLSL)
 *
 * GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass).
 *
 * Tiles the plane into a regular grid of glass cells and colors each cell by a
 * banded sum of its integer (col, row) indices, like leaded stained glass. A
 * host-resolved phase (`lightPhase`) shifts the band assignment so the light
 * appears to sweep across the panes. The shader contains NO time math.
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

const PATTERN_NAME = 'stained-glass-light-shift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'lightPhase',
    label: 'Light Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Glass cell grid divisions. Default 6 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'cellDivisions',
    label: 'Cell Divisions',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Diagonal skew of the band sum (how slanted the light sweep reads). Default 1.
  {
    type: 'slider',
    key: 'skew',
    label: 'Light Skew',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  lightPhase: {
    paramKey: 'lightPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — glass cells cycle through palette[0..7]
export const stainedGlassLightShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Stained Glass Light Shift',
  description: 'Stained-glass cells whose color shifts as light sweeps across the panes — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two floor()s + a few arith ops per pixel, no loops/trig/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./stained-glass-light-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const lightPhase = getParam(options, paramDefs, 'lightPhase');
      const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
      const skew = getParam(options, paramDefs, 'skew');

      return {
        u_cellDivisions: cellDivisions * granularity, // divisions + granularity folded
        u_lightPhase: lightPhase,
        u_skew: skew,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const cellK = cellDivisions * granularity;
    const lightPhase = getParam(options, paramDefs, 'lightPhase');
    const skew = getParam(options, paramDefs, 'skew');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        // Integer cell indices.
        const col = Math.floor(px * cellK);
        const row = Math.floor(py * cellK);

        // Banded diagonal sum, shifted by the light phase.
        const band = col + row * skew + lightPhase;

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
