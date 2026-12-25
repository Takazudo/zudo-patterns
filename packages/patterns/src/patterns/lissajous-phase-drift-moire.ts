/**
 * lissajous-phase-drift-moire.ts — Lissajous sine-interference banding (animated twin).
 *
 * Curves & Spirographs family, batch basic-164 (epic pgen#2957, sub pgen#2975).
 *
 * Each pixel evaluates two sinusoids — sin(a*x) and sin(b*y + phaseDrift) — and
 * sums them into a Lissajous interference field that is banded into palette
 * buckets via floor(). The motion param `phaseDrift` slides the y-grating phase,
 * so the moiré lattice drifts across the loop. The .frag contains NO time math —
 * `phaseDrift` is host-resolved.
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

const PATTERN_NAME = 'lissajous-phase-drift-moire';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'phaseDrift',
    label: 'Phase Drift',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'freqX',
    label: 'Frequency X',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'freqY',
    label: 'Frequency Y',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'bandScale',
    label: 'Band Density',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  phaseDrift: {
    paramKey: 'phaseDrift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — interference bands cycle through palette[0..7]
export const lissajousPhaseDriftMoire: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lissajous Phase-Drift Moiré',
  description: 'Two-axis Lissajous sine interference whose moiré lattice drifts over the loop',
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
    loadFragSource: () => import('./lissajous-phase-drift-moire.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const phaseDrift = getParam(options, paramDefs, 'phaseDrift');
      const freqX = getParam(options, paramDefs, 'freqX');
      const freqY = getParam(options, paramDefs, 'freqY');
      const bandScale = getParam(options, paramDefs, 'bandScale');
      return {
        u_phaseDrift: phaseDrift,
        u_freqX: Math.fround(freqX * granularity),
        u_freqY: Math.fround(freqY * granularity),
        u_bandScale: bandScale,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const phaseDrift = getParam(options, paramDefs, 'phaseDrift');
    const freqX = Math.fround(getParam(options, paramDefs, 'freqX') * granularity);
    const freqY = Math.fround(getParam(options, paramDefs, 'freqY') * granularity);
    const bandScale = getParam(options, paramDefs, 'bandScale');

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

        const sx = Math.fround(Math.sin(Math.fround(freqX * px * TWO_PI)));
        const sy = Math.fround(Math.sin(Math.fround(freqY * py * TWO_PI + phaseDrift)));
        const field = Math.fround(sx + sy);

        const band = Math.fround(field * bandScale);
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
