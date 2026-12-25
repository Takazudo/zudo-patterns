/**
 * chevron-sweep-beam.ts — a bright beam sweeping across chevron rows (animated)
 *
 * Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934).
 *
 * Static chevron rows (floor-bucketed palette, like chevron-march-advance) are
 * lit by a moving highlight beam. The beam position is `sweepPhase`; pixels
 * whose chevron band coordinate lands inside a triangular falloff window around
 * the beam are brightened, the rest dimmed. NO time math — `sweepPhase` is
 * host-resolved per frame.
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

const PATTERN_NAME = 'chevron-sweep-beam';

const PALETTE_SIZE = 8;

const BASE_ROWS = 8;

const paramDefs: ParamDef[] = [
  // Beam position along the chevron stack. Looped over [0, PALETTE_SIZE).
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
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
  // Beam width (how many bands the highlight covers).
  {
    type: 'slider',
    key: 'beamWidth',
    label: 'Beam Width',
    min: 0.5,
    max: 4,
    step: 0.05,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 sweeps the beam across one full palette cycle per 4s
 * loop — a seamless highlight pass over the chevrons.
 */
const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — chevron rows cycle through palette[0..7], beam brightens
export const chevronSweepBeam: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chevron Sweep Beam',
  description: 'A bright beam sweeping across chevron rows — minimal GPU cost',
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
    loadFragSource: () => import('./chevron-sweep-beam.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const peakAmp = getParam(options, paramDefs, 'peakAmp');
      const peakFreq = getParam(options, paramDefs, 'peakFreq');
      const beamWidth = getParam(options, paramDefs, 'beamWidth');

      const rows = Math.fround(BASE_ROWS * granularity);

      return {
        u_rows: rows,
        u_sweepPhase: sweepPhase,
        u_peakAmp: peakAmp,
        u_peakFreq: peakFreq,
        u_beamWidth: beamWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const peakAmp = getParam(options, paramDefs, 'peakAmp');
    const peakFreq = getParam(options, paramDefs, 'peakFreq');
    const beamWidth = getParam(options, paramDefs, 'beamWidth');

    const rows = Math.fround(BASE_ROWS * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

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

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Distance from the beam center, wrapped into [-PALETTE_SIZE/2, …).
        let d = band - sweepPhase;
        d = d - Math.floor(d / PALETTE_SIZE + 0.5) * PALETTE_SIZE;
        // Triangular falloff brightness in [bright .. dim].
        const lit = Math.max(0, 1 - Math.abs(d) / beamWidth);
        const bright = 0.45 + 0.55 * lit;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * bright;
        data[idx + 1] = cg * bright;
        data[idx + 2] = cb * bright;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
