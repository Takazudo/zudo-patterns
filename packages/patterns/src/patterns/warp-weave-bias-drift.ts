/**
 * warp-weave-bias-drift.ts — bias (sheared) weave whose warp drifts (animated)
 *
 * Checks & Plaids family, batch basic-145 (epic pgen#2934 Basics Wave 1).
 *
 * A twill-like bias weave: the warp band index is sheared by the row (col + row
 * bias), giving the characteristic diagonal wale. A host-resolved phase param
 * (`driftPhase`, default 0) slides the warp coordinate, so the diagonal wale
 * drifts steadily sideways. No time math in the shader; motion is host-resolved.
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

const PATTERN_NAME = 'warp-weave-bias-drift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'wales',
    label: 'Wale Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  // Bias shear strength (whole steps of warp shift per weft row). Integer step
  // keeps floor() parity across CPU/GPU.
  {
    type: 'slider',
    key: 'bias',
    label: 'Bias',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — sheared warp wale bands map to palette[0..7]
export const warpWeaveBiasDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Warp Weave Bias Drift',
  description: 'Bias twill weave whose diagonal wale drifts sideways — minimal GPU cost',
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
    loadFragSource: () => import('./warp-weave-bias-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const wales = getParam(options, paramDefs, 'wales');
      const bias = getParam(options, paramDefs, 'bias');
      return {
        u_waleScale: wales * granularity,
        u_bias: bias,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const wales = getParam(options, paramDefs, 'wales');
    const waleScale = wales * granularity;
    const bias = getParam(options, paramDefs, 'bias');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      const row = Math.floor(py * waleScale);
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;
        const col = Math.floor(px * waleScale + driftPhase);

        // Bias shear: warp wale index is offset by row*bias → diagonal twill.
        const bucketRaw = col + row * bias;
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
