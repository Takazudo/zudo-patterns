import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'frost-thaw-windows';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'branchDensity',
    label: 'Branch Density',
    min: 0.35,
    max: 1.25,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'windowScale',
    label: 'Clear Window Scale',
    min: 0.3,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'edgeFeather',
    label: 'Thaw Edge Feather',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'thawPhase',
    label: 'Thaw Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Frost Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  thawPhase: {
    paramKey: 'thawPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0.5 }],
    depths: [Math.PI],
  },
};

function fract(value: number): number {
  return value - Math.floor(value);
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function wrapPhase(phase: number): number {
  const wrapped = phase - Math.floor(phase / TWO_PI) * TWO_PI;
  return Math.abs(wrapped) < 1e-12 || Math.abs(wrapped - TWO_PI) < 1e-12 ? 0 : wrapped;
}

function cellVariant(x: number, y: number): number {
  const code = ((x * 3 + y * 5) % 7 + 7) % 7;
  return code / 7;
}

function roundedBoxSdf(
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
  radius: number,
): number {
  const qx = Math.abs(x) - halfWidth + radius;
  const qy = Math.abs(y) - halfHeight + radius;
  return Math.min(Math.max(qx, qy), 0)
    + Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
    - radius;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/**
 * Frost Thaw Windows — a tiled pane of crystalline frost whose clear regions
 * open and close by moving rounded boundaries. The frost field contains a
 * wavy central spine and repeated angled side branches in every pane. Those
 * branches remain deposited across the opening edge while the surrounding
 * frost retreats, making the thaw a geometric reveal rather than an opacity
 * fade. The host's bipolar sawtooth advances through one full 2pi phase per
 * loop. Its half-cycle offset preserves the closed default at the loop seam;
 * at the default center, its raw +pi to -pi reset is the fully open state.
 */
// scheme-mode: indexed — fixed glass, frost body, crystal, and branch-highlight slots
export const frostThawWindows: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Frost Thaw Windows',
  description:
    'Branching window frost retreats into bounded rounded clear panes, then closes along the same feathered edges as it refreezes',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },

  // Measured by pgen#4987 at 960x540 with 30 warmup + 120 sampled frames;
  // conservative max across the default and frozen non-default states.
  perfScore: {
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./frost-thaw-windows.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_cellFrequency: 3.6 * granularity,
        u_branchDensity: getParam(options, paramDefs, 'branchDensity'),
        u_windowScale: getParam(options, paramDefs, 'windowScale'),
        u_edgeFeather: getParam(options, paramDefs, 'edgeFeather'),
        u_thawPhase: getParam(options, paramDefs, 'thawPhase'),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const branchDensity = getParam(options, paramDefs, 'branchDensity');
    const windowScale = getParam(options, paramDefs, 'windowScale');
    const edgeFeather = getParam(options, paramDefs, 'edgeFeather');
    const thawPhase = wrapPhase(getParam(options, paramDefs, 'thawPhase'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellFrequency = 3.6 * granularity;
    const cosineThaw = 0.5 - 0.5 * Math.cos(thawPhase);
    // Retain exact closed/open endpoints, but give the frozen pi/2 audit state
    // a direction: pi/2 and 3pi/2 must not collapse to the same half-thaw.
    // The envelope vanishes at 0 and pi, while the complete mapping stays 2pi
    // periodic. The default host reset from +pi to -pi is thus exactly open.
    const thaw = Math.max(0, Math.min(
      1,
      cosineThaw
        + Math.sin(thawPhase) * cosineThaw * (1 - cosineThaw) * 0.3,
    ));

    const glassBase = hexToRgb(paletteAt(colorScheme, 0));
    const frostA = hexToRgb(paletteAt(colorScheme, 1));
    const frostB = hexToRgb(paletteAt(colorScheme, 2));
    const branchColor = hexToRgb(paletteAt(colorScheme, 3));
    const shortEdge = Math.max(1, Math.min(width, height));
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const ny = (y + 0.5 - height * 0.5) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x + 0.5 - width * 0.5) / shortEdge;
        const qx = nx * cellFrequency;
        const qy = ny * cellFrequency;
        const cellX = Math.floor(qx);
        const cellY = Math.floor(qy);
        const px = fract(qx) - 0.5;
        const py = fract(qy) - 0.5;
        // Small integer arithmetic is mirrored exactly in the shader. Avoiding
        // an unrelated hash implementation keeps the CPU/GPU branch topology
        // aligned even for negative cell coordinates.
        const cellSeed = cellVariant(cellX, cellY);
        const orientation = cellSeed < 0.5 ? -1 : 1;

        // Per-cell offsets, handedness, and low-order bends keep neighboring
        // ferns related without locking them into a wallpaper herringbone.
        // Distance remains in cell units, so granularity changes repetition
        // count rather than the physical construction of a branch.
        const spineOffset = (cellSeed - 3 / 7) * 0.15;
        const spineX = spineOffset
          + Math.sin((py * (1.15 + cellSeed * 0.22) + cellSeed * 0.31) * TWO_PI) * 0.045;
        const dx = px - spineX;
        const branchBands = 2.4 + branchDensity * 4.2;
        const branchWarp = Math.sin((py * (2.05 + cellSeed) + cellSeed * 0.73) * TWO_PI) * 0.045;
        const branchCoordinate = (
          py + Math.abs(dx) * (0.54 + cellSeed * 0.34) * orientation + branchWarp
        ) * branchBands + cellSeed * 1.7;
        const spineDistance = Math.abs(dx);
        const branchDistance = Math.abs(fract(branchCoordinate) - 0.5) / branchBands;
        const lineWidth = 0.008 + branchDensity * 0.011;
        const lineFeather = 0.004 + edgeFeather * 0.03;
        const reach = 0.31 + 0.09 * Math.sin((cellSeed * 5.3 + 0.2) * TWO_PI);
        const branchReach = 1 - smoothstep(reach * 0.62, reach, Math.abs(dx));
        const spineMask = 1 - smoothstep(lineWidth, lineWidth + lineFeather, spineDistance);
        const sideVariation = 0.58 + 0.42 * (
          0.5 + 0.5 * Math.sin((py * (3.1 + cellSeed) + cellSeed) * TWO_PI)
        );
        const sideMask = (
          1 - smoothstep(lineWidth * 0.7, lineWidth * 0.7 + lineFeather, branchDistance)
        ) * branchReach * sideVariation;
        const branchMask = Math.max(spineMask, sideMask);

        // sqrt turns the cosine phase's quadratic extrema into steady boundary
        // motion while preserving exact closed and open endpoints.
        const opening = Math.sqrt(thaw);
        const halfWidth = windowScale * 0.48 * opening;
        const halfHeight = windowScale * 0.38 * opening;
        const radius = Math.min(halfWidth, halfHeight, windowScale * 0.18 * opening);
        const windowDistance = roundedBoxSdf(px, py, halfWidth, halfHeight, radius);
        const feather = 0.004 + edgeFeather * 0.18;
        const openPresence = smoothstep(0.01, 0.16, opening);
        const windowMask = (1 - smoothstep(-feather, feather, windowDistance)) * openPresence;
        const boundaryMask = (
          1 - smoothstep(feather, feather * 3, Math.abs(windowDistance))
        ) * openPresence;
        // Only a trace of a vein remains on the glass. The former 84% branch
        // retention bisected each opening into triangular leaf sockets.
        const clearMask = windowMask * (1 - branchMask * 0.08);

        const crystalA = 0.5 + 0.5 * Math.sin(
          qx * 11.7 + qy * 15.3 + Math.sin(qx * 4.3 - qy * 6.1 + cellSeed * TWO_PI) * 1.4,
        );
        const crystalB = 0.5 + 0.5 * Math.sin(
          qx * -8.9 + qy * 12.1 + Math.sin(qx * 5.7 + qy * 3.9 - cellSeed * TWO_PI) * 1.1,
        );
        const crystal = crystalA * 0.56 + crystalB * 0.44;
        const frostMix = Math.max(0, Math.min(1, 0.18 + crystal * 0.44 + branchMask * 0.36));
        let frostR = frostA[0] + (frostB[0] - frostA[0]) * frostMix;
        let frostG = frostA[1] + (frostB[1] - frostA[1]) * frostMix;
        let frostBlue = frostA[2] + (frostB[2] - frostA[2]) * frostMix;
        frostR += (branchColor[0] - frostR) * branchMask * 0.62;
        frostG += (branchColor[1] - frostG) * branchMask * 0.62;
        frostBlue += (branchColor[2] - frostBlue) * branchMask * 0.62;
        frostR += (frostB[0] - frostR) * boundaryMask * 0.48;
        frostG += (frostB[1] - frostG) * boundaryMask * 0.48;
        frostBlue += (frostB[2] - frostBlue) * boundaryMask * 0.48;

        const glassRipple = 0.075 + 0.025 * Math.sin(qx * 2.1 + qy * 1.7);
        const glassR = glassBase[0] * 0.62 + frostA[0] * glassRipple;
        const glassG = glassBase[1] * 0.65 + frostA[1] * glassRipple;
        const glassBlue = glassBase[2] * 0.7 + frostA[2] * glassRipple;
        const index = (y * width + x) * 4;
        data[index] = clampByte(frostR + (glassR - frostR) * clearMask);
        data[index + 1] = clampByte(frostG + (glassG - frostG) * clearMask);
        data[index + 2] = clampByte(frostBlue + (glassBlue - frostBlue) * clearMask);
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
