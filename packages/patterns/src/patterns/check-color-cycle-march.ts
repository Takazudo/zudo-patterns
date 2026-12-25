/**
 * check-color-cycle-march.ts — checkerboard whose colours march row by row (animated)
 *
 * Checks & Plaids family, batch basic-145 (epic pgen#2934 Basics Wave 1).
 *
 * A checkerboard where each cell's colour is a floor() bucket of its row index.
 * A host-resolved phase param (`marchPhase`, default 0) advances that row bucket,
 * so colours march down the grid one row at a time. Checker parity offsets the
 * two cell colours so the board stays legible. No time math in the shader;
 * motion is host-resolved.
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

const PATTERN_NAME = 'check-color-cycle-march';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'marchPhase',
    label: 'March Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'cells',
    label: 'Cell Count',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — per-row checker colours map to palette[0..7]
export const checkColorCycleMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Check Color Cycle March',
  description: 'Checkerboard whose colours march down row by row — minimal GPU cost',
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
    loadFragSource: () => import('./check-color-cycle-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');
      const cells = getParam(options, paramDefs, 'cells');
      return {
        u_cellScale: cells * granularity,
        u_marchPhase: marchPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = getParam(options, paramDefs, 'cells');
    const cellScale = cells * granularity;
    const marchPhase = getParam(options, paramDefs, 'marchPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      const row = Math.floor(py * cellScale);
      const rowBucket = row + Math.floor(marchPhase);
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;
        const col = Math.floor(px * cellScale);

        // Checker parity shifts dark/light cells by half the palette.
        const parity = ((col + row) % 2 + 2) % 2;
        const bucketRaw = rowBucket + parity * 4;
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
