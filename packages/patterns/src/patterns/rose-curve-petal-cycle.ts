/**
 * rose-curve-petal-cycle.ts — rhodonea radial banding, petals cycling (animated twin).
 *
 * Curves & Spirographs family, batch basic-164 (epic pgen#2957, sub pgen#2975).
 *
 * Each pixel maps to polar coords. A rose (rhodonea) radius profile
 * cos(k*angle) defines the petal field; the signed gap (rm - rho) is banded
 * into palette buckets via floor(). The motion param `petalPhase` rotates the
 * angle fed to the petal profile so the bloom cycles around the center across
 * the loop. The .frag contains NO time math — `petalPhase` is host-resolved.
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

const PATTERN_NAME = 'rose-curve-petal-cycle';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petalPhase',
    label: 'Petal Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'petalDepth',
    label: 'Petal Depth',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'bandScale',
    label: 'Band Density',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  petalPhase: {
    paramKey: 'petalPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — petal bands cycle through palette[0..7]
export const roseCurvePetalCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rose Curve Petal-Cycle',
  description: 'Rhodonea rose-curve radial bands whose petals cycle around the center over the loop',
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
    loadFragSource: () => import('./rose-curve-petal-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const petalPhase = getParam(options, paramDefs, 'petalPhase');
      const petals = getParam(options, paramDefs, 'petals');
      const petalDepth = getParam(options, paramDefs, 'petalDepth');
      const bandScale = getParam(options, paramDefs, 'bandScale');
      return {
        u_petalPhase: petalPhase,
        u_petals: petals,
        u_petalDepth: petalDepth,
        u_bandScale: Math.fround(bandScale * granularity),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const petalPhase = getParam(options, paramDefs, 'petalPhase');
    const petals = getParam(options, paramDefs, 'petals');
    const petalDepth = getParam(options, paramDefs, 'petalDepth');
    const bandScale = Math.fround(getParam(options, paramDefs, 'bandScale') * granularity);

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

        const rm = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        const rho = Math.fround(0.3 + petalDepth * Math.cos(petals * (angle + petalPhase)));
        const gap = Math.fround(rm - rho);

        const band = Math.fround(gap * bandScale);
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
