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

const PATTERN_NAME = 'kelvin-helmholtz-billow-train';
const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = TWO_PI;
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'billowScale',
    label: 'Billow Scale',
    min: 2,
    max: 12,
    step: 0.5,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'shearStrength',
    label: 'Shear Strength',
    min: 0.2,
    max: 2,
    step: 0.05,
    defaultValue: 1.2,
  },
  {
    type: 'slider',
    key: 'curlTightness',
    label: 'Curl Tightness',
    min: 0.2,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Billow Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // A bipolar sawtooth spans twice its depth. PI therefore advances the
    // period-2PI physical carrier exactly once without reaching either rail
    // for the shipped default and frozen non-default centers.
    depths: [Math.PI],
  },
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function positiveFraction(value: number): number {
  return value - Math.floor(value);
}

/**
 * Kelvin–Helmholtz Billow Train — two opposed, initially horizontal bands
 * are inverse-warped through a periodic row of same-signed vortices. The
 * localized rotation winds their shared separatrix into repeated cat-eye
 * billows. There is no stochastic field: the motion is the host-resolved
 * periodic phase advancing the coherent vortex train.
 */
// scheme-mode: cyclic — ordered shear layers cycle through the shuffled fg ramp
export const kelvinHelmholtzBillowTrain: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Kelvin–Helmholtz Billow Train',
  description:
    'Opposing flow bands wind their shared interface into a periodic train of tightly curled Kelvin–Helmholtz billows.',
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
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kelvin-helmholtz-billow-train.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
      const billowScale = getParam(options, paramDefs, 'billowScale');
      return {
        u_billowScale: billowScale * granularity,
        u_shearStrength: getParam(options, paramDefs, 'shearStrength'),
        u_curlTightness: getParam(options, paramDefs, 'curlTightness'),
        u_flowPhase: getParam(options, paramDefs, 'flowPhase'),
        u_oversampleScale: oversampleScale,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    // Canonical cyclic GPU projection: one background plus exactly seven
    // shuffled foreground slots, padding short user palettes identically to
    // resolveGpuPaletteSlots.
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const colors = [hexToRgb(bg) as [number, number, number], ...fg];

    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const billowScale = getParam(options, paramDefs, 'billowScale') * granularity;
    const shearStrength = getParam(options, paramDefs, 'shearStrength');
    const curlTightness = getParam(options, paramDefs, 'curlTightness');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');

    // The raw carrier has a 2PI period. Its exact slider rails and the
    // depth-PI sawtooth endpoints therefore resolve to identical billow cells.
    const phaseTurns = positiveFraction(flowPhase / TWO_PI);
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const centerX = width * 0.5;
    const centerY = height * 0.5;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // ImageData addresses pixel boxes by integer index, while the fragment
      // lane's patternFragCoord() samples their centers. Evaluate this field at
      // the same centers so hard separatrix/bucket boundaries share one grid.
      const fragY = y + 0.5;
      const domainY = ((fragY - centerY) / minDim) * billowScale;
      for (let x = 0; x < width; x++) {
        const fragX = x + 0.5;
        const domainX = ((fragX - centerX) / minDim) * billowScale + phaseTurns;
        const localX = positiveFraction(domainX) - 0.5;

        // Localized inverse vortex rotation. It is strongest on the shared
        // interface and decays to identity in the two outer flow bands.
        const verticalRadius = 0.54 + curlTightness * 0.13;
        const radiusSquared =
          (localX / 0.5) * (localX / 0.5)
          + (domainY / verticalRadius) * (domainY / verticalRadius);
        const envelope = Math.exp(-radiusSquared * (1.05 + 1.65 * curlTightness));
        const twist = TWO_PI * 0.62 * shearStrength * curlTightness * envelope;
        const cosine = Math.cos(twist);
        const sine = Math.sin(twist);
        let sourceY = -localX * sine + domainY * cosine;

        // The opposing streams displace the separatrix in opposite horizontal
        // directions. This coherent term sharpens each rolled crest without
        // introducing smoke/noise texture.
        sourceY +=
          0.1
          * shearStrength
          * Math.sin(TWO_PI * domainX)
          * Math.exp(-domainY * domainY * 1.8);

        let bucket: number;
        if (Math.abs(sourceY) < 0.038) {
          // Thin dark separatrix: visibly curls with the inverse vortex map.
          bucket = 0;
        } else {
          const layer = clamp01(0.5 + sourceY * 0.72);
          bucket = 1 + Math.min(6, Math.floor(layer * 7));
        }

        const [r, g, b] = colors[Math.min(PALETTE_SIZE - 1, bucket)];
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
