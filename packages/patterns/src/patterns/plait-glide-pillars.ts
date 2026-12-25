/**
 * plait-glide-pillars.ts — vertical plait columns that glide (scroll) up/down
 * at alternating directions (animated GLSL pattern).
 *
 * Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956 / pgen#2968.
 *
 * Splits the plane into vertical plaited pillars; each pillar carries a braided
 * band coordinate that scrolls along Y, neighbouring pillars gliding in opposite
 * directions, driven by the modulatable `plaitGlidePhase` param. NO time math in
 * the shader — phase is host-resolved per frame.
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

const PATTERN_NAME = 'plait-glide-pillars';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 52;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'plaitGlidePhase',
    label: 'Glide Scroll',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'pillars',
    label: 'Pillar Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'plaitTwist',
    label: 'Plait Twist',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.8,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  plaitGlidePhase: {
    paramKey: 'plaitGlidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band glide per loop → seamless scroll
  },
};

// scheme-mode: indexed — plait bands cycle through palette[0..7]
export const plaitGlidePillars: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Plait Glide Pillars',
  description: 'Vertical plait columns gliding in alternating directions — minimal GPU cost',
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
    loadFragSource: () => import('./plait-glide-pillars.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const plaitGlidePhase = getParam(options, paramDefs, 'plaitGlidePhase');
      const pillars = getParam(options, paramDefs, 'pillars');
      const plaitTwist = getParam(options, paramDefs, 'plaitTwist');
      return {
        u_plaitGlidePhase: plaitGlidePhase,
        u_cellScale: BASE_CELL * granularity,
        u_pillars: pillars,
        u_plaitTwist: plaitTwist,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellScale = BASE_CELL * granularity;
    const plaitGlidePhase = getParam(options, paramDefs, 'plaitGlidePhase');
    const pillars = getParam(options, paramDefs, 'pillars');
    const plaitTwist = getParam(options, paramDefs, 'plaitTwist');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = y / cellScale;
      for (let x = 0; x < width; x++) {
        const ux = x / cellScale;

        const pillar = Math.floor(ux * pillars);
        // Alternate glide direction per pillar.
        const dir = pillar % 2 === 0 ? 1 : -1;
        const scroll = uy + dir * plaitGlidePhase;
        // Plait twist: the over/under crossing within a pillar.
        const twist = plaitTwist * Math.sin((ux + scroll) * TWO_PI);
        const band = pillar + scroll + twist;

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
