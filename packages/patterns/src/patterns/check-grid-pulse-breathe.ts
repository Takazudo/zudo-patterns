/**
 * check-grid-pulse-breathe.ts — checkerboard pulsing in concentric rings (animated)
 *
 * Checks & Plaids family, batch basic-145 (epic pgen#2934 Basics Wave 1).
 *
 * A checkerboard whose cells are tinted by their ring distance (in cell units)
 * from the canvas center. A host-resolved phase param (`pulsePhase`, default 0)
 * advances that ring bucket, so concentric pulses breathe outward through the
 * check. Checker parity offsets the two cell colours. No time math in the
 * shader; motion is host-resolved.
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

const PATTERN_NAME = 'check-grid-pulse-breathe';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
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
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — concentric ring + checker parity map to palette[0..7]
export const checkGridPulseBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Check Grid Pulse Breathe',
  description: 'Checkerboard breathing in concentric pulse rings — minimal GPU cost',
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
    loadFragSource: () => import('./check-grid-pulse-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const cells = getParam(options, paramDefs, 'cells');
      return {
        u_cellScale: cells * granularity,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = getParam(options, paramDefs, 'cells');
    const cellScale = cells * granularity;
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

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
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;
        const col = Math.floor(px * cellScale);

        // Chebyshev ring distance in cell units (square rings, cheap & GPU-exact).
        const ring = Math.max(Math.abs(col), Math.abs(row));
        const parity = ((col + row) % 2 + 2) % 2;

        const bucketRaw = ring + Math.floor(pulsePhase) + parity * 4;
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
