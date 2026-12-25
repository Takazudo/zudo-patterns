import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'lagrangian-dye-fold';
const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = TWO_PI;
const MAX_FOLDS = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripeDensity',
    label: 'Dye Stripe Density',
    min: 12,
    max: 52,
    step: 1,
    defaultValue: 28,
  },
  {
    type: 'slider',
    key: 'foldStrength',
    label: 'Fold Strength',
    min: 0,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    type: 'slider',
    key: 'foldCount',
    label: 'Fold Count',
    min: 1,
    max: MAX_FOLDS,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'foldPhase',
    label: 'Fold Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Lamella Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  foldPhase: {
    paramKey: 'foldPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // A bipolar sawtooth spans twice its depth. PI therefore advances the
    // period-2PI toroidal map exactly once while leaving the shipped centers
    // inside the exact slider rails.
    depths: [Math.PI],
  },
};

function positiveFraction(value: number): number {
  return value - Math.floor(value);
}

function positiveModulo(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/**
 * Lagrangian Dye Fold — crisp initial dye lamellae are sampled through an
 * inverse composition of periodic sinusoidal shears. Each elementary shear
 * has unit Jacobian determinant; their composition is therefore reversible
 * and area-preserving. Repetition stretches and folds the stripes without
 * turning them into unstructured marble, while phase only advances this
 * closed toroidal map.
 */
// scheme-mode: cyclic — successive dye lamellae cycle through shuffled fg slots
export const lagrangianDyeFold: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Lagrangian Dye Fold',
  description:
    'Fine dye lamellae stretch and fold through a reversible, area-preserving periodic shear map while retaining their crisp material identity.',
  paramDefs,
  defaultModulations,
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Measured by pgen#4987 at 960x540 with 30 warmup + 120 sampled frames;
  // conservative max across the default and frozen non-default states.
  perfScore: {
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./lagrangian-dye-fold.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
      const stripeDensity = getParam(options, paramDefs, 'stripeDensity');
      return {
        u_stripeDensity: stripeDensity * granularity,
        u_foldStrength: getParam(options, paramDefs, 'foldStrength'),
        u_foldCount: Math.max(
          1,
          Math.min(MAX_FOLDS, Math.round(getParam(options, paramDefs, 'foldCount'))),
        ),
        u_foldPhase: getParam(options, paramDefs, 'foldPhase'),
        u_oversampleScale: oversampleScale,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const colors = [hexToRgb(bg) as [number, number, number], ...fg];

    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const stripeDensity = getParam(options, paramDefs, 'stripeDensity') * granularity;
    const foldStrength = getParam(options, paramDefs, 'foldStrength');
    const foldCount = Math.max(
      1,
      Math.min(MAX_FOLDS, Math.round(getParam(options, paramDefs, 'foldCount'))),
    );
    const foldPhase = getParam(options, paramDefs, 'foldPhase');
    const phaseTurns = positiveFraction(foldPhase / TWO_PI);
    const amplitude = 0.075 * foldStrength;
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const centerX = offsetX + logicalWidth * 0.5;
    const centerY = offsetY + logicalHeight * 0.5;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let qx = positiveFraction((x + 0.5 - centerX) / minDim + 0.5);
        let qy = positiveFraction((y + 0.5 - centerY) / minDim + 0.5);

        // Inverse sampling map. Each assignment is a periodic shear whose
        // determinant is exactly one; reversing the order and signs recovers
        // the source coordinate.
        for (let fold = 0; fold < foldCount; fold++) {
          const yAngle = TWO_PI * (qx + phaseTurns + fold * 0.17320508);
          qy = positiveFraction(qy - amplitude * Math.sin(yAngle));
          const xAngle = TWO_PI * (qy - phaseTurns + fold * 0.27182818);
          qx = positiveFraction(qx - amplitude * Math.sin(xAngle));
        }

        const stripePosition = qy * stripeDensity;
        const stripeIndex = Math.floor(stripePosition);
        const withinStripe = positiveFraction(stripePosition);
        const edgeDistance = Math.min(withinStripe, 1 - withinStripe);
        const bucket = edgeDistance < 0.085
          ? 0
          : 1 + positiveModulo(stripeIndex, 7);

        const [r, g, b] = colors[bucket];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
