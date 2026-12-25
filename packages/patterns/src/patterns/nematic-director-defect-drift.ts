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

type Rgb = readonly [number, number, number];

const PATTERN_NAME = 'nematic-director-defect-drift';
const TWO_PI = Math.PI * 2;
const HOST_PHASE_DEPTH = Math.PI;
const CARRIER_LIMIT = 6.2832;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'directorSpacing',
    label: 'Director Spacing',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'defectSeparation',
    label: 'Defect Separation',
    min: 0.2,
    max: 0.72,
    step: 0.01,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'coreRadius',
    label: 'Singularity Core Radius',
    min: 0.025,
    max: 0.16,
    step: 0.005,
    defaultValue: 0.08,
  },
  {
    type: 'slider',
    key: 'defectPhase',
    label: 'Defect Drift Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Director Density' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  defectPhase: {
    paramKey: 'defectPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // The bipolar sawtooth spans twice its depth. A π depth advances the
    // signed pair through one closed 2π orbit; a 2π depth advances two
    // orbits and canonicalizes the .25/.75 samples to the same defect pair.
    depths: [HOST_PHASE_DEPTH],
  },
};

export interface NematicPoint {
  readonly x: number;
  readonly y: number;
}

export interface NematicDefectPair {
  readonly plus: NematicPoint;
  readonly minus: NematicPoint;
  readonly phase: number;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function canonicalPhase(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const wrapped = ((value % TWO_PI) + TWO_PI) % TWO_PI;
  return wrapped < 1e-10 || TWO_PI - wrapped < 1e-10 ? 0 : wrapped;
}

function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
  ];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Pixel spacing used by both render lanes; higher granularity is denser. */
export function resolveNematicDirectorSpacing(
  width: number,
  height: number,
  directorSpacing: number,
  granularity: number,
): number {
  const shortEdge = Math.max(1, Math.min(width, height));
  const requestedDensity = Math.max(1, directorSpacing * Math.max(0.05, granularity));
  // Canvas-relative density is the MUL contract: (400,g=1) and
  // (1200,g=3) resolve to the same pixel pitch. Only the lower pixel bound is
  // absolute, keeping work finite at the densest supported setting.
  return Math.max(2.2, shortEdge / requestedDensity);
}

/**
 * A signed half-disclination changes the headless director angle by +pi or
 * -pi around one circuit. That is the defining nematic topology: a conventional
 * vector swirl would instead require an integer 2pi winding.
 */
export function nematicHalfDefectDirectorAngle(
  sign: -1 | 1,
  polarAngle: number,
  farFieldAngle = 0,
): number {
  return farFieldAngle + sign * 0.5 * polarAngle;
}

/**
 * Radial alignment exposes the familiar one-arm +1/2 comet and three-arm
 * -1/2 trefoil. The power sharpens arms without changing their count.
 */
export function nematicDefectLobeStrength(
  sign: -1 | 1,
  polarAngle: number,
  farFieldAngle = 0,
): number {
  const director = nematicHalfDefectDirectorAngle(sign, polarAngle, farFieldAngle);
  return Math.abs(Math.cos(director - polarAngle)) ** 10;
}

/** Moving, exactly opposite signed cores with a small closed centroid drift. */
export function resolveNematicDefectPair(
  defectPhase: number,
  defectSeparation: number,
  granularity = 1,
): NematicDefectPair {
  const phase = canonicalPhase(defectPhase);
  const spatialScale = 1 / Math.max(0.05, granularity);
  const separation = clamp(defectSeparation, 0.08, 0.82) * spatialScale;
  // Cores and centroid drift must compensate with the director lattice. If
  // they stayed normalized to the full oversample canvas, the center crop
  // would lose both defects even when stroke pitch was corrected.
  const centroidX = 0.055 * spatialScale * Math.cos(phase * 2);
  const centroidY = 0.042 * spatialScale * Math.sin(phase * 2);
  const dx = Math.cos(phase) * separation * 0.5;
  const dy = Math.sin(phase) * separation * 0.5;
  return {
    plus: { x: centroidX + dx, y: centroidY + dy },
    minus: { x: centroidX - dx, y: centroidY - dy },
    phase,
  };
}

/** Director field for a charge-neutral (+1/2,-1/2) pair. */
export function sampleNematicDirectorAngle(
  x: number,
  y: number,
  defects: NematicDefectPair,
): number {
  const plusAngle = Math.atan2(y - defects.plus.y, x - defects.plus.x);
  const minusAngle = Math.atan2(y - defects.minus.y, x - defects.minus.x);
  return 0.5 * plusAngle - 0.5 * minusAngle + 0.12 * Math.sin(defects.phase);
}

/**
 * Nematic Director Defect Drift — short headless orientation strokes sample a
 * neutral pair of signed half-disclinations. Circling the positive core rotates
 * a director by +pi and circling the negative core by -pi, giving a comet and
 * a trefoil rather than fingerprint-like scalar ridges or an arrow-field swirl.
 */
// scheme-mode: indexed — director field, signed cores, and topology halos use fixed slots
export const nematicDirectorDefectDrift: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Nematic Director Defect Drift',
  description:
    'Headless director strokes wind by signed half-turns around a drifting plus/minus disclination pair, resolving into a one-arm comet and a three-arm trefoil core.',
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
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./nematic-director-defect-drift.frag?raw')
      .then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spatialScale = 1 / Math.max(0.05, granularity);
      return {
        u_directorSpacing: resolveNematicDirectorSpacing(
          options.width,
          options.height,
          getParam(options, paramDefs, 'directorSpacing'),
          granularity,
        ),
        u_defectSeparation:
          clamp(getParam(options, paramDefs, 'defectSeparation'), 0.08, 0.82)
            * spatialScale,
        u_coreRadius:
          clamp(getParam(options, paramDefs, 'coreRadius'), 0.01, 0.25)
            * spatialScale,
        u_defectSpatialScale: spatialScale,
        u_defectPhase: canonicalPhase(getParam(options, paramDefs, 'defectPhase')),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = resolveNematicDirectorSpacing(
      width,
      height,
      getParam(options, paramDefs, 'directorSpacing'),
      granularity,
    );
    const defects = resolveNematicDefectPair(
      getParam(options, paramDefs, 'defectPhase'),
      getParam(options, paramDefs, 'defectSeparation'),
      granularity,
    );
    const coreRadius = clamp(getParam(options, paramDefs, 'coreRadius'), 0.01, 0.25)
      / Math.max(0.05, granularity);
    const minDim = Math.max(1, Math.min(width, height));
    const centerX = width * 0.5;
    const centerY = height * 0.5;
    const halfLength = spacing * 0.35;
    const halfWidth = Math.max(0.52, spacing * 0.055);
    const colors = Array.from(
      { length: 8 },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const relativeX = x + 0.5 - centerX;
        const relativeY = y + 0.5 - centerY;
        const nearestColumn = Math.round(relativeX / spacing);
        const nearestRow = Math.round(relativeY / spacing);
        let bestCoverage = 0;
        let bestSlot = 1;

        for (let rowOffset = -1; rowOffset <= 1; rowOffset++) {
          for (let columnOffset = -1; columnOffset <= 1; columnOffset++) {
            const strokeX = (nearestColumn + columnOffset) * spacing;
            const strokeY = (nearestRow + rowOffset) * spacing;
            const nx = strokeX / minDim;
            const ny = strokeY / minDim;
            const angle = sampleNematicDirectorAngle(nx, ny, defects);
            const cosine = Math.cos(angle);
            const sine = Math.sin(angle);
            const localX = relativeX - strokeX;
            const localY = relativeY - strokeY;
            const parallel = Math.abs(localX * cosine + localY * sine);
            const perpendicular = Math.abs(-localX * sine + localY * cosine);
            const signedDistance = Math.max(parallel - halfLength, perpendicular - halfWidth);
            const coverage = 1 - smoothstep(-0.25, 0.85, signedDistance);
            if (coverage > bestCoverage) {
              bestCoverage = coverage;
              const plusDistance = Math.hypot(nx - defects.plus.x, ny - defects.plus.y);
              const minusDistance = Math.hypot(nx - defects.minus.x, ny - defects.minus.y);
              bestSlot = plusDistance < coreRadius * 2.5
                ? 2
                : minusDistance < coreRadius * 2.5
                  ? 5
                  : 1;
            }
          }
        }

        const pointX = relativeX / minDim;
        const pointY = relativeY / minDim;
        const plusDx = pointX - defects.plus.x;
        const plusDy = pointY - defects.plus.y;
        const minusDx = pointX - defects.minus.x;
        const minusDy = pointY - defects.minus.y;
        const plusDistance = Math.hypot(plusDx, plusDy);
        const minusDistance = Math.hypot(minusDx, minusDy);
        let color = mixRgb(colors[0], colors[bestSlot], bestCoverage * 0.92);

        for (const [sign, dx, dy, distance, slot] of [
          [1, plusDx, plusDy, plusDistance, 2],
          [-1, minusDx, minusDy, minusDistance, 5],
        ] as const) {
          const polarAngle = Math.atan2(dy, dx);
          const radialBand = smoothstep(coreRadius * 0.65, coreRadius * 1.05, distance)
            * (1 - smoothstep(coreRadius * 2.45, coreRadius * 3.1, distance));
          const lobe = nematicDefectLobeStrength(sign, polarAngle, 0.12 * Math.sin(defects.phase));
          color = mixRgb(color, colors[slot], radialBand * lobe * 0.72);

          const ringDistance = Math.abs(distance - coreRadius * 0.78);
          const ring = 1 - smoothstep(coreRadius * 0.1, coreRadius * 0.2, ringDistance);
          color = mixRgb(color, colors[sign > 0 ? 3 : 6], ring * 0.92);
          const hollow = 1 - smoothstep(coreRadius * 0.36, coreRadius * 0.61, distance);
          color = mixRgb(color, colors[0], hollow * 0.88);
        }

        const index = (y * width + x) * 4;
        data[index] = clampByte(color[0]);
        data[index + 1] = clampByte(color[1]);
        data[index + 2] = clampByte(color[2]);
        data[index + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  },
};
