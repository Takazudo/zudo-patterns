/**
 * sine-interference-moire-drift.ts — two interfering sine gratings, drifting moiré (animated twin).
 *
 * Curves & Spirographs family, batch basic-164 (epic pgen#2957, sub pgen#2975).
 *
 * Each pixel sums two plane-wave sine gratings rotated to different angles. Their
 * interference produces a moiré field that is banded into palette buckets via
 * floor(). The motion param `driftPhase` advances the second grating's phase so
 * the moiré fringes drift across the loop. The .frag contains NO time math —
 * `driftPhase` is host-resolved.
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

const PATTERN_NAME = 'sine-interference-moire-drift';

const PALETTE_SIZE = 8;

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
  {
    type: 'slider',
    key: 'frequency',
    label: 'Grating Frequency',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 28,
  },
  {
    type: 'slider',
    key: 'angle',
    label: 'Moiré Angle',
    min: 0.02,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'bands',
    label: 'Band Density',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 4,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — moiré fringes cycle through palette[0..7]
export const sineInterferenceMoireDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sine Interference Moiré Drift',
  description: 'Two interfering sine gratings whose moiré fringes drift across the loop',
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
    loadFragSource: () => import('./sine-interference-moire-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const frequency = getParam(options, paramDefs, 'frequency');
      const angle = getParam(options, paramDefs, 'angle');
      const bands = getParam(options, paramDefs, 'bands');
      return {
        u_driftPhase: driftPhase,
        u_frequency: Math.fround(frequency * granularity),
        u_angle: angle,
        u_bands: bands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const frequency = Math.fround(getParam(options, paramDefs, 'frequency') * granularity);
    const angle = getParam(options, paramDefs, 'angle');
    const bands = getParam(options, paramDefs, 'bands');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    // Two grating orientations, rotated ±angle from horizontal. Precompute the
    // direction cosines so the per-pixel loop matches the .frag exactly.
    const cosA = Math.fround(Math.cos(angle));
    const sinA = Math.fround(Math.sin(angle));
    const cosB = Math.fround(Math.cos(-angle));
    const sinB = Math.fround(Math.sin(-angle));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        // Projected coordinate along each grating's normal, times frequency.
        const ua = Math.fround(Math.fround(px * cosA + py * sinA) * frequency);
        const ub = Math.fround(Math.fround(px * cosB + py * sinB) * frequency);

        // Interference of the two sine gratings; the second drifts in phase.
        const moire = Math.fround(Math.sin(ua) + Math.sin(Math.fround(ub + driftPhase)));
        const band = Math.fround(Math.fround(moire + 2) * bands);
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
