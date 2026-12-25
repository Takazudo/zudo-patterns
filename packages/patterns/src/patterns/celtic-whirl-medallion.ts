/**
 * celtic-whirl-medallion.ts — a Celtic knotwork medallion that whirls about its
 * center (animated GLSL pattern).
 *
 * Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956 / pgen#2968.
 *
 * Maps each pixel to polar coords about the canvas center, builds a Celtic
 * interlace coordinate from radial knot rings crossed with angular plaits, and
 * whirls the whole medallion via the modulatable `celticWhirlPhase` param. NO
 * time math in the shader — phase is host-resolved per frame.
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

const PATTERN_NAME = 'celtic-whirl-medallion';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_K = 5; // base radial ring density before granularity fold

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'celticWhirlPhase',
    label: 'Whirl Spin',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'plaits',
    label: 'Angular Plaits',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'knotWeave',
    label: 'Knot Weave',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  celticWhirlPhase: {
    paramKey: 'celticWhirlPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full whirl per loop → seamless spin
  },
};

// scheme-mode: indexed — knotwork rings cycle through palette[0..7]
export const celticWhirlMedallion: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Celtic Whirl Medallion',
  description: 'A Celtic knotwork medallion whirling about its center — minimal GPU cost',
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
    loadFragSource: () => import('./celtic-whirl-medallion.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const celticWhirlPhase = getParam(options, paramDefs, 'celticWhirlPhase');
      const plaits = getParam(options, paramDefs, 'plaits');
      const knotWeave = getParam(options, paramDefs, 'knotWeave');
      return {
        u_celticWhirlPhase: celticWhirlPhase,
        u_radialK: BASE_K * granularity,
        u_plaits: plaits,
        u_knotWeave: knotWeave,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const radialK = BASE_K * granularity;
    const celticWhirlPhase = getParam(options, paramDefs, 'celticWhirlPhase');
    const plaits = getParam(options, paramDefs, 'plaits');
    const knotWeave = getParam(options, paramDefs, 'knotWeave');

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

        const r = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px) + celticWhirlPhase * TWO_PI;

        // Celtic interlace: radial knot rings crossed by angular plaits, with a
        // weave term mixing the two so they over/under like knotwork.
        const ring = r * radialK;
        const plait = angle / TWO_PI * plaits;
        const weave = knotWeave * Math.sin((ring + plait) * Math.PI);
        const band = ring + plait + weave;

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
