/**
 * flame-stitch-drift.ts — Bargello flame-stitch columns drifting (animated)
 *
 * Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934).
 *
 * Flame-stitch (Bargello) is a column of stacked zigzag spikes. Each column's
 * spike apex is offset by a triangular wave of x, so the flame tips march up
 * and down across the width. The band coordinate `floor(y*levels + tri(x)*amp +
 * driftPhase)` floor-buckets into the palette; `driftPhase` drifts the whole
 * field vertically. NO time math — `driftPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'flame-stitch-drift';

const PALETTE_SIZE = 8;

// Base number of stitch levels packed down the short edge at granularity 1.
const BASE_LEVELS = 10;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Flame spike amplitude (how far each column's apex shifts, in level units).
  {
    type: 'slider',
    key: 'spikeAmp',
    label: 'Spike Amplitude',
    min: 0.5,
    max: 6,
    step: 0.05,
    defaultValue: 3,
  },
  // Number of flame columns across the width.
  {
    type: 'slider',
    key: 'columns',
    label: 'Columns',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 drifts driftPhase across one full palette cycle per 4s
 * loop, so the flame stitches climb seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — flame-stitch levels cycle through palette[0..7]
export const flameStitchDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Flame Stitch Drift',
  description: 'Bargello flame-stitch columns drifting upward — minimal GPU cost',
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
    loadFragSource: () => import('./flame-stitch-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const spikeAmp = getParam(options, paramDefs, 'spikeAmp');
      const columns = getParam(options, paramDefs, 'columns');

      const levels = Math.fround(BASE_LEVELS * granularity);

      return {
        u_levels: levels,
        u_driftPhase: driftPhase,
        u_spikeAmp: spikeAmp,
        u_columns: columns,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const spikeAmp = getParam(options, paramDefs, 'spikeAmp');
    const columns = getParam(options, paramDefs, 'columns');

    const levels = Math.fround(BASE_LEVELS * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      const lev = ny * levels;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Triangular wave of x → the flame apex height per column.
        const t = nx * columns;
        const tri = Math.abs(t - Math.floor(t) - 0.5) * 2;

        // Band coordinate: level stack + flame spike + vertical drift.
        const band = lev + tri * spikeAmp + driftPhase;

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
