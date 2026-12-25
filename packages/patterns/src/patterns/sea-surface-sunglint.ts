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

const PATTERN_NAME = 'sea-surface-sunglint';
const TWO_PI = Math.PI * 2;
const SUN_VIEW_HALF_INVERSE_LENGTH = 1 / Math.sqrt(0.315 ** 2 + 0.405 ** 2 + 0.858 ** 2);

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waveScale',
    label: 'Wave Scale',
    min: 5,
    max: 14,
    step: 0.25,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'crossWave',
    label: 'Cross-Wave Strength',
    min: 0.25,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'glintThreshold',
    label: 'Glint Threshold',
    min: 0.68,
    max: 0.94,
    step: 0.01,
    defaultValue: 0.82,
  },
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Wave Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // Bipolar sawtooth values span -1..1, so pi produces one 2pi excursion.
    depths: [Math.PI],
  },
};

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function wrapPhase(phase: number): number {
  const wrapped = phase - Math.floor(phase / TWO_PI) * TWO_PI;
  return Math.abs(wrapped) < 1e-12 || Math.abs(wrapped - TWO_PI) < 1e-12 ? 0 : wrapped;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

interface SeaSample {
  height01: number;
  glint: number;
  colorCoordinate: number;
  surfaceLight: number;
}

/** Crossing-wave height derivatives form the normal used for every glint. */
function sampleSea(
  nx: number,
  ny: number,
  waveFrequency: number,
  crossWave: number,
  phase: number,
  glintThreshold: number,
): SeaSample {
  const k = waveFrequency * TWO_PI;
  const a = (nx * 0.91 + ny * 0.39) * k + phase;
  // Both trains advance by an integer phase turn. This is load-bearing for
  // sawtooth closure: phase + 2pi must leave every sine and color bucket equal.
  const b = (-nx * 0.58 + ny * 0.81) * k * 0.73 - phase + 1.13;
  const primary = Math.sin(a);
  const crossing = Math.sin(b);
  // An integer-coupled harmonic breaks the otherwise crystalline intersection
  // lattice without introducing a noise field. Its +phase coefficient remains
  // one, so a whole phase turn still closes exactly.
  const coupledPhase = a * 2 + b - 0.47;
  const coupled = Math.sin(coupledPhase);
  const primaryWeight = 0.54;
  const crossingWeight = crossWave * 0.3;
  const coupledWeight = crossWave * 0.16;
  const height = primary * primaryWeight
    + crossing * crossingWeight
    + coupled * coupledWeight;
  const height01 = 0.5 + 0.5 * height / (primaryWeight + crossingWeight + coupledWeight);

  // Analytic derivatives of the two sine waves. Inverse-sqrt amplitude keeps
  // normal tilt useful across the full canonical granularity range: low
  // frequencies still reach the sun vector, while dense waves do not become
  // almost horizontal everywhere.
  const amplitude = 0.028 / Math.sqrt(Math.max(0.1, waveFrequency));
  const coupledDx = k * (2 * 0.91 + 0.73 * -0.58);
  const coupledDy = k * (2 * 0.39 + 0.73 * 0.81);
  const dx = amplitude * (
    Math.cos(a) * k * 0.91 * primaryWeight
    + Math.cos(b) * k * 0.73 * -0.58 * crossingWeight
    + Math.cos(coupledPhase) * coupledDx * coupledWeight
  );
  const dy = amplitude * (
    Math.cos(a) * k * 0.39 * primaryWeight
    + Math.cos(b) * k * 0.73 * 0.81 * crossingWeight
    + Math.cos(coupledPhase) * coupledDy * coupledWeight
  );
  const inverseLength = 1 / Math.sqrt(dx * dx + dy * dy + 1);
  const normalX = -dx * inverseLength;
  const normalY = -dy * inverseLength;
  const normalZ = inverseLength;
  // Match the shader's normalize(vec3(...)) exactly in the CPU fallback.
  const alignment = (
    normalX * 0.315 + normalY * -0.405 + normalZ * 0.858
  ) * SUN_VIEW_HALF_INVERSE_LENGTH;
  const crestGate = smoothstep(0.34, 0.76, height01);
  // Water highlights are anisotropic: the full analytic normal must broadly
  // face the half-vector, but slope error along a crest is tolerated more than
  // error across it. This turns isolated lattice points into slender streaks.
  const targetDx = -0.315 / 0.858;
  const targetDy = 0.405 / 0.858;
  const errorX = dx - targetDx;
  const errorY = dy - targetDy;
  const acrossError = Math.abs(errorX * 0.91 + errorY * 0.39);
  const tangentError = Math.abs(errorX * -0.39 + errorY * 0.91);
  const acrossWidth = 0.025 + (0.94 - glintThreshold) / 0.26 * 0.1;
  const acrossSpecular = 1 - smoothstep(acrossWidth, acrossWidth * 2.1, acrossError);
  const tangentGate = 1 - smoothstep(0.55, 0.95, tangentError);
  const normalGate = smoothstep(0.7, 0.84, alignment);
  const specular = acrossSpecular * (0.35 + tangentGate * 0.65) * normalGate;
  // Broad, non-random analytic wave groups suppress whole neighborhoods of
  // candidate highlights. This removes the one-glint-per-intersection lattice
  // while leaving moving normal alignment as the only source of each fleck.
  const envelopeScale = waveFrequency / 9;
  const envelopeX = nx * envelopeScale;
  const envelopeY = ny * envelopeScale;
  const breakerA = 0.5 + 0.5 * Math.sin(
    envelopeX * 13.7 + envelopeY * 9.1
      + Math.sin(envelopeX * 5.3 - envelopeY * 7.7) * 1.3,
  );
  const breakerB = 0.5 + 0.5 * Math.sin(
    envelopeX * -8.3 + envelopeY * 15.1
      + Math.sin(envelopeX * 11.1 + envelopeY * 4.7) * 1.05,
  );
  const breakerGate = smoothstep(0.88, 0.98, breakerA * 0.6 + breakerB * 0.4);
  const glint = Math.pow(specular, 1.35) * crestGate * breakerGate;
  // a+b cancels the advancing phase, so moving glints travel through a stable,
  // slowly varying colour field and do not flash as a multicolour star lattice.
  const colorCoordinate = (a + b) / TWO_PI * 0.075 + height01 * 0.18;
  const slopeLight = Math.max(0, Math.min(1, 0.5 + normalX * -0.31 + normalY * 0.39));
  const crossLight = 0.5 + crossing * 0.5;
  const surfaceLight = Math.max(
    0,
    Math.min(1, height01 * 0.48 + slopeLight * 0.34 + crossLight * 0.18),
  );
  return { height01, glint, colorCoordinate, surfaceLight };
}

/**
 * Sea Surface Sunglint — two crossing analytic wave trains create a moving
 * height field. Their exact derivatives produce the surface normal, and only
 * normals close to a fixed sun/view half-vector become highlights. The high
 * threshold and crest gate yield broken, directional flecks instead of a
 * generic caustic texture or an unstructured star field.
 */
// scheme-mode: cyclic — sparse normal-derived glints cycle through the shuffled fg palette
export const seaSurfaceSunglint: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Sea Surface Sunglint',
  description:
    'Crossing analytic sea waves shift sparse sun glints wherever their moving surface normals align with the light',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },

  // Measured by pgen#4987 at 960x540 with 30 warmup + 120 sampled frames;
  // conservative max across the default and frozen non-default states.
  perfScore: {
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./sea-surface-sunglint.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
      return {
        u_waveFrequency: getParam(options, paramDefs, 'waveScale') * granularity,
        u_crossWave: getParam(options, paramDefs, 'crossWave'),
        u_glintThreshold: getParam(options, paramDefs, 'glintThreshold'),
        u_wavePhase: getParam(options, paramDefs, 'wavePhase'),
        u_oversampleScale: oversampleScale,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const waveScale = getParam(options, paramDefs, 'waveScale');
    const crossWave = getParam(options, paramDefs, 'crossWave');
    const glintThreshold = getParam(options, paramDefs, 'glintThreshold');
    const wavePhase = wrapPhase(getParam(options, paramDefs, 'wavePhase'));
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const waveFrequency = waveScale * granularity;

    const bgRgb = hexToRgb(bg);
    // Canonical cyclic GPU padding rule (pgen#4365). Keeping this exact source
    // shape makes palette slots 1..7 identical on CPU and GPU for short schemes.
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const accentCount = 7;
    const seaAccent = fg[0];
    const shortEdge = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const ny = (y + 0.5 - offsetY - logicalHeight * 0.5) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x + 0.5 - offsetX - logicalWidth * 0.5) / shortEdge;
        const sample = sampleSea(
          nx,
          ny,
          waveFrequency,
          crossWave,
          wavePhase,
          glintThreshold,
        );
        const rawIndex = Math.floor(sample.colorCoordinate);
        const colorIndex = ((rawIndex % accentCount) + accentCount) % accentCount;
        const glintColor = fg[colorIndex];

        // A subdued scheme-derived sea sits below the high-energy glints. It is
        // intentionally darkened by multiplication, not replaced by an
        // unrelated hard-coded navy.
        const seaWeight = 0.1 + sample.surfaceLight * 0.22;
        const seaR = bgRgb[0] * 0.52 + seaAccent[0] * seaWeight;
        const seaG = bgRgb[1] * 0.54 + seaAccent[1] * seaWeight;
        const seaB = bgRgb[2] * 0.58 + seaAccent[2] * seaWeight;
        const glint = sample.glint;
        const index = (y * width + x) * 4;
        data[index] = clampByte(seaR + (glintColor[0] - seaR) * glint);
        data[index + 1] = clampByte(seaG + (glintColor[1] - seaG) * glint);
        data[index + 2] = clampByte(seaB + (glintColor[2] - seaB) * glint);
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
