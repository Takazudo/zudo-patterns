/**
 * guilloche-shimmer.ts — guilloché radial-rosette banding, shimmering (animated twin).
 *
 * Curves & Spirographs family, batch basic-164 (epic pgen#2957, sub pgen#2975).
 *
 * Each pixel maps to polar coords. A guilloché radius is built by perturbing the
 * radius with an angular sinusoid (rm + amp*sin(lobes*angle)), then banded by a
 * second radial sinusoid into palette buckets via floor(). The motion param
 * `shimmerPhase` slides the angular sinusoid's phase so the rosette shimmers
 * across the loop. The .frag contains NO time math — `shimmerPhase` is host-resolved.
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

const PATTERN_NAME = 'guilloche-shimmer';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'lobes',
    label: 'Rosette Lobes',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'amp',
    label: 'Lobe Amplitude',
    min: 0.02,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Ring Density',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 22,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — guilloché rings cycle through palette[0..7]
export const guillocheShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Guilloché Shimmer',
  description: 'Guilloché rosette of perturbed concentric rings that shimmer around the center over the loop',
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
    loadFragSource: () => import('./guilloche-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const lobes = getParam(options, paramDefs, 'lobes');
      const amp = getParam(options, paramDefs, 'amp');
      const rings = getParam(options, paramDefs, 'rings');
      return {
        u_shimmerPhase: shimmerPhase,
        u_lobes: lobes,
        u_amp: amp,
        u_rings: Math.fround(rings * granularity),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const lobes = getParam(options, paramDefs, 'lobes');
    const amp = getParam(options, paramDefs, 'amp');
    const rings = Math.fround(getParam(options, paramDefs, 'rings') * granularity);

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

        // Guilloché radius: base radius perturbed by an angular rosette sinusoid.
        const rosette = Math.fround(rm + amp * Math.sin(Math.fround(lobes * angle + shimmerPhase)));
        const band = Math.fround(rosette * rings);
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
