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
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PATTERN_NAME = 'e-ink-refresh-front';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotPitch',
    label: 'Dot Pitch',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'ghostAmount',
    label: 'Ghost Residue',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.25,
  },
  {
    type: 'slider',
    key: 'frontRoughness',
    label: 'Refresh-Front Roughness',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'refreshPhase',
    label: 'Refresh Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'E-Ink Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  refreshPhase: {
    paramKey: 'refreshPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // A bipolar sawtooth spans -depth..+depth. Pi therefore supplies one exact
    // 2pi turn to the renderer's continuous constant-speed front carrier.
    depths: [Math.PI],
  },
};

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function wrapPhase(value: number): number {
  const wrapped = value - Math.floor(value / TWO_PI) * TWO_PI;
  return Math.abs(wrapped) < 1e-12 || Math.abs(wrapped - TWO_PI) < 1e-12 ? 0 : wrapped;
}

/**
 * E-Ink Refresh Front — two stable pigment memories coexist on one
 * electrophoretic grid. Hollow, backward-diagonal old cells switch to solid,
 * forward-diagonal new cells behind a row-locked electrode trace; the states
 * are never blended. Cleared cells may retain a smaller, separately indexed
 * residue. Because roughness is a fixed function of row, advancing
 * refreshPhase moves one coherent front rather than flickering random pixels.
 */
// scheme-mode: indexed — substrate, charged ink, residue, and active electrode are fixed slots
export const eInkRefreshFront: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'E-Ink Refresh Front',
  description:
    'Bistable display dots snap from an old memory to a new one behind an irregular row-locked refresh front, leaving controlled residue in cleared cells.',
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
    loadFragSource: () => import('./e-ink-refresh-front.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const logicalWidth = options.width / oversampleScale;
      const logicalHeight = options.height / oversampleScale;
      const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
      const shortEdge = Math.max(1, Math.min(logicalWidth, logicalHeight));
      return {
        u_dotPitch: shortEdge / Math.max(
          0.001,
          getParam(options, paramDefs, 'dotPitch') * granularity,
        ),
        u_ghostAmount: getParam(options, paramDefs, 'ghostAmount'),
        u_frontRoughness: getParam(options, paramDefs, 'frontRoughness'),
        u_refreshPhase: getParam(options, paramDefs, 'refreshPhase'),
        u_logicalResolution: [logicalWidth, logicalHeight],
        u_logicalOffset: [
          (options.width - logicalWidth) * 0.5,
          (options.height - logicalHeight) * 0.5,
        ],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const dotPitch = getParam(options, paramDefs, 'dotPitch');
    const ghostAmount = getParam(options, paramDefs, 'ghostAmount');
    const frontRoughness = getParam(options, paramDefs, 'frontRoughness');
    const refreshPhase = wrapPhase(getParam(options, paramDefs, 'refreshPhase'));
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const shortEdge = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const pitch = shortEdge / Math.max(0.001, dotPitch * granularity);
    // A phase-shifted triangle makes the front reversible and continuous at
    // both extrema without the zero-velocity raster plateaus of a sine. The
    // final pre-wrap frame approaches the exact centered sawtooth boundary at
    // the same constant speed used everywhere else. Phase zero remains
    // half-refreshed so the frozen state demonstrates both pigment memories.
    const frontTurn = positiveModulo(refreshPhase / TWO_PI + 0.25, 1);
    const progress = 1 - Math.abs(frontTurn * 2 - 1);

    const substrate = hexToRgb(paletteAt(colorScheme, 0)) as Rgb;
    const ink = hexToRgb(paletteAt(colorScheme, 1)) as Rgb;
    const ghost = hexToRgb(paletteAt(colorScheme, 2)) as Rgb;
    const electrode = hexToRgb(paletteAt(colorScheme, 3)) as Rgb;
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const qy = (y + 0.5 - offsetY - logicalHeight * 0.5) / pitch;
      const cellY = Math.floor(qy + 0.5);
      const localY = qy - cellY;
      const rowWave = (
        Math.sin(cellY * 0.61 + 0.4)
        + 0.52 * Math.sin(cellY * 1.83 - 1.2)
        + 0.22 * Math.sin(cellY * 0.17 + 2.1)
      ) / 1.74;
      const front = progress + rowWave * frontRoughness * 0.22;
      for (let x = 0; x < width; x++) {
        const logicalX = x - offsetX;
        const qx = (logicalX + 0.5 - logicalWidth * 0.5) / pitch;
        const cellX = Math.floor(qx + 0.5);
        const localX = qx - cellX;
        const cellCenterX = logicalWidth * 0.5 + cellX * pitch;
        const cellX01 = cellCenterX / Math.max(1, logicalWidth);
        const updated = cellX01 <= front;

        // Opposite diagonal memories make the before/after relationship
        // readable at a glance. Old pigment is a hollow cell while freshly
        // driven pigment is solid, but the front still selects one whole-cell
        // state rather than dissolving between them.
        const sourceState = positiveModulo(cellX + cellY, 4) < 2;
        const targetState = positiveModulo(cellX - cellY + 1, 4) < 2;
        const distance = Math.hypot(localX, localY);
        const dotRadius = 0.315;
        const oldInnerRadius = 0.2;
        const ghostRadius = 0.06 + 0.22 * ghostAmount;
        const frontBand = Math.abs(cellX01 - front)
          <= Math.max(0.005, pitch / logicalWidth * 0.6);
        const frontTrace = Math.abs((logicalX + 0.5) / Math.max(1, logicalWidth) - front)
          <= Math.max(
            1.25 / Math.max(1, logicalWidth),
            pitch / Math.max(1, logicalWidth) * 0.035,
          );

        let color = substrate;
        if (
          ghostAmount > 0
          && updated
          && sourceState
          && !targetState
          && distance <= ghostRadius
        ) {
          color = ghost;
        }
        if (
          (updated && targetState && distance <= dotRadius)
          || (!updated && sourceState && distance >= oldInnerRadius && distance <= dotRadius)
        ) {
          color = ink;
        }

        // The trace joins the active-cell annuli into one visibly moving,
        // row-stepped electrode boundary without interpolating pigment states.
        if (frontTrace || (frontBand && distance >= 0.345 && distance <= 0.43)) {
          color = electrode;
        }

        const index = (y * width + x) * 4;
        data[index] = color[0];
        data[index + 1] = color[1];
        data[index + 2] = color[2];
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
