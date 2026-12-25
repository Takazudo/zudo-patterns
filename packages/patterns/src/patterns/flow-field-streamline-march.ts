/**
 * flow-field-streamline-march.ts — streamline bands marching along a noise flow
 * field (animated).
 *
 * Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979).
 *
 * A value-noise field defines a per-pixel flow angle. Projecting the pixel
 * position onto that flow direction gives a streamline coordinate; banding it
 * with sin() draws the streamlines. A modulatable phase param (`marchPhase`)
 * scrolls the bands ALONG the flow so the streamlines march. NO time math in the
 * shader — `marchPhase` is host-resolved.
 *
 * CPU↔GPU parity: the flow angle uses the value-noise twin and both paths band
 * the streamline coordinate with the same hard floor(); byte-match at marchPhase=0.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { valueNoise2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'flow-field-streamline-march';
const PALETTE_SIZE = 8;
const TWO_PI = 6.28318530717958647692;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'marchPhase',
    label: 'March Phase',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // Streamline band frequency along the flow.
  {
    type: 'slider',
    key: 'streamFreq',
    label: 'Streamline Frequency',
    min: 2,
    max: 24,
    step: 0.5,
    defaultValue: 8,
  },
  // How strongly the noise field bends the flow direction.
  {
    type: 'slider',
    key: 'flowTwist',
    label: 'Flow Twist',
    min: 0,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 3.1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full streamline band per loop → seamless march
  },
};

// scheme-mode: indexed — streamline bands bucketed across palette[0..7].
export const flowFieldStreamlineMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Flow Field Streamline March',
  description:
    'Streamlines threading along a noise-driven flow field, their bands marching steadily downstream like current lines in moving water.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'medium': one value-noise lookup + trig per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 4.0, composite_4_p75_ms: 8.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./flow-field-streamline-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');
      const streamFreq = getParam(options, paramDefs, 'streamFreq');
      const flowTwist = getParam(options, paramDefs, 'flowTwist');
      return {
        u_freq: f(2.0 * granularity),
        u_marchPhase: marchPhase,
        u_streamFreq: streamFreq,
        u_flowTwist: flowTwist,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const marchPhase = getParam(options, paramDefs, 'marchPhase');
    const streamFreq = getParam(options, paramDefs, 'streamFreq');
    const flowTwist = getParam(options, paramDefs, 'flowTwist');
    const freq = f(2.0 * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = f(y / minDim);
      for (let x = 0; x < width; x++) {
        const ux = f(x / minDim);

        // Flow angle from value noise, scaled to a swirl range.
        const n = valueNoise2D(f(ux * freq), f(uy * freq));
        const angle = f(n * flowTwist);

        // Streamline coordinate = projection of position onto the flow direction.
        const dirX = f(Math.cos(angle));
        const dirY = f(Math.sin(angle));
        const proj = f(f(ux * dirX) + f(uy * dirY));

        // Band along the flow, scrolled by marchPhase. Map [-1,1]→[0,1).
        const bandArg = f(f(proj * streamFreq) + marchPhase);
        const stripe = f(0.5 + 0.5 * f(Math.sin(f(bandArg * TWO_PI))));

        const bandF = Math.floor(f(stripe * PALETTE_SIZE));
        const bucket = ((bandF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
