/**
 * chevron-color-cycle.ts — fixed chevron geometry with cycling colors (animated)
 *
 * Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934).
 *
 * The chevron geometry is fixed; only the palette assignment rotates. The band
 * coordinate (`floor(row + tri(x)*peakAmp)`) names a fixed chevron; adding the
 * integer-stepped `cyclePhase` offset rotates which palette colour each chevron
 * shows, so colour washes around the rings while the shapes hold still. NO time
 * math — `cyclePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'chevron-color-cycle';

const PALETTE_SIZE = 8;

const BASE_ROWS = 8;

const paramDefs: ParamDef[] = [
  // Palette rotation offset. Looped over [0, PALETTE_SIZE). Default 0 = static.
  {
    type: 'slider',
    key: 'cyclePhase',
    label: 'Color Cycle Phase',
    min: 0,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Chevron peak amplitude (row units).
  {
    type: 'slider',
    key: 'peakAmp',
    label: 'Peak Amplitude',
    min: 0.2,
    max: 4,
    step: 0.05,
    defaultValue: 1.4,
  },
  // Zigzag repeats across the width.
  {
    type: 'slider',
    key: 'peakFreq',
    label: 'Peak Frequency',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 rotates cyclePhase through one full palette cycle per
 * 4s loop, so the colours wash around the fixed chevrons seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  cyclePhase: {
    paramKey: 'cyclePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — chevron rows cycle through palette[0..7]
export const chevronColorCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chevron Color Cycle',
  description: 'Fixed chevrons whose colors wash around the rings — minimal GPU cost',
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
    loadFragSource: () => import('./chevron-color-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cyclePhase = getParam(options, paramDefs, 'cyclePhase');
      const peakAmp = getParam(options, paramDefs, 'peakAmp');
      const peakFreq = getParam(options, paramDefs, 'peakFreq');

      const rows = Math.fround(BASE_ROWS * granularity);

      return {
        u_rows: rows,
        u_cyclePhase: cyclePhase,
        u_peakAmp: peakAmp,
        u_peakFreq: peakFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cyclePhase = getParam(options, paramDefs, 'cyclePhase');
    const peakAmp = getParam(options, paramDefs, 'peakAmp');
    const peakFreq = getParam(options, paramDefs, 'peakFreq');

    const rows = Math.fround(BASE_ROWS * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    // Integer palette rotation — floor() so colours snap (matches GPU bucket).
    const cycleStep = Math.floor(cyclePhase);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      const row = ny * rows;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        const t = nx * peakFreq;
        const tri = Math.abs(t - Math.floor(t) - 0.5) * 2;

        const band = row + tri * peakAmp;

        // Chevron index + integer palette rotation.
        const bucketRaw = Math.floor(band) + cycleStep;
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
