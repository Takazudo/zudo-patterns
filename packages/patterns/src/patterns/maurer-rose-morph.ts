/**
 * maurer-rose-morph.ts — Maurer-rose two-harmonic radial banding, morphing (animated twin).
 *
 * Curves & Spirographs family, batch basic-164 (epic pgen#2957, sub pgen#2975).
 *
 * A Maurer rose walks a rhodonea with a secondary angular step `d`; here that
 * shows up as a two-harmonic radius profile cos(n*angle) blended with
 * cos(d*angle). Each pixel bands the signed gap (rm - rho) into palette buckets
 * via floor(). The motion param `morphPhase` drifts the secondary harmonic's
 * phase so the rose morphs between line-web states across the loop. The .frag
 * contains NO time math — `morphPhase` is host-resolved.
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

const PATTERN_NAME = 'maurer-rose-morph';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'morphPhase',
    label: 'Morph Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'petalN',
    label: 'Petal N',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'walkD',
    label: 'Walk D',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'bandScale',
    label: 'Band Density',
    min: 4,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  morphPhase: {
    paramKey: 'morphPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — rose bands cycle through palette[0..7]
export const maurerRoseMorph: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Maurer Rose Morph',
  description: 'Two-harmonic Maurer-rose radial banding that morphs between line-web states over the loop',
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
    loadFragSource: () => import('./maurer-rose-morph.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const morphPhase = getParam(options, paramDefs, 'morphPhase');
      const petalN = getParam(options, paramDefs, 'petalN');
      const walkD = getParam(options, paramDefs, 'walkD');
      const bandScale = getParam(options, paramDefs, 'bandScale');
      return {
        u_morphPhase: morphPhase,
        u_petalN: petalN,
        u_walkD: walkD,
        u_bandScale: Math.fround(bandScale * granularity),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const morphPhase = getParam(options, paramDefs, 'morphPhase');
    const petalN = getParam(options, paramDefs, 'petalN');
    const walkD = getParam(options, paramDefs, 'walkD');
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

        // Two-harmonic Maurer-rose radius profile; secondary harmonic morphs.
        const h1 = Math.fround(Math.cos(petalN * angle));
        const h2 = Math.fround(Math.cos(Math.fround(walkD * angle + morphPhase)));
        const rho = Math.fround(0.3 + 0.18 * Math.fround(h1 + 0.5 * h2));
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
