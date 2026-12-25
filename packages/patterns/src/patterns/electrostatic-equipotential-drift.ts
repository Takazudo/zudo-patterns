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
  hashString,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

type Rgb = [number, number, number];

interface ChargeState {
  readonly x: number;
  readonly y: number;
  readonly sign: number;
}

const PATTERN_NAME = 'electrostatic-equipotential-drift';
const PALETTE_SIZE = 8;
const MAX_CHARGES = 8;
const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = TWO_PI;
const UINT32_RANGE = 0x1_0000_0000;
const f = Math.fround;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * High-granularity previews retain a sparse set of contours from the same
 * Coulomb field. Odd charge sets have a monopole far field; balanced even
 * sets begin at least one multipole order later and need the squared scale.
 */
export function resolveEquipotentialGuideGain(
  granularity: number,
  chargeCount: number,
): number {
  const scale = Math.max(0.2, Math.min(5, granularity));
  return chargeCount % 2 === 0 ? scale * scale : scale;
}

export function resolveEquipotentialGuideAmount(
  granularity: number,
  minDimension: number,
): number {
  const scale = Math.max(0.2, Math.min(5, granularity));
  const granularityGate = clamp01((scale - 1) / 2);
  // The MUL-scaled primary is already comfortably legible in a large export.
  // Only add the context contours when its on-screen domain falls below the
  // useful 360 px target, fading across a 160 px band.
  const primaryDomainPixels = Math.max(1, minDimension) / scale;
  const resolutionGate = clamp01((360 - primaryDomainPixels) / 160);
  return granularityGate * resolutionGate;
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'chargeCount',
    label: 'Charge Count',
    min: 2,
    max: MAX_CHARGES,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'contourLevels',
    label: 'Equipotential Levels',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'chargeOrbit',
    label: 'Charge Orbit Radius',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Contour Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // A depth-PI bipolar sawtooth spans the period-2PI orbit exactly once and
    // keeps the shipped default and frozen non-default centers off the rails.
    depths: [Math.PI],
  },
};

function positiveFraction(value: number): number {
  return value - Math.floor(value);
}

/**
 * Derives fixed orbital tracks from the shared structural controls. Contour
 * styling, motion phase, and oversample density cannot re-seed the charges.
 */
export function resolveElectrostaticLayoutSalt(options: PatternOptions): number {
  const chargeCount = Math.max(
    2,
    Math.min(MAX_CHARGES, Math.round(getParam(options, paramDefs, 'chargeCount'))),
  );
  const structuralKey = [
    chargeCount,
    f(getParam(options, paramDefs, 'chargeOrbit')),
  ].join(':');
  return f(
    hashString(`${PATTERN_NAME}:charges:${structuralKey}`) / UINT32_RANGE,
  );
}

function hash01(index: number, seed: number, salt: number): number {
  return hash21(f(f(index) + seed), f(f(salt) - seed));
}

function resolveCharge(
  index: number,
  count: number,
  seed: number,
  phaseAngle: number,
  chargeOrbit: number,
): ChargeState {
  const fi = index + 1;
  const seedRotation = seed * TWO_PI * 0.37;
  const angularJitter = (hash01(fi, seed, 1) - 0.5) * 0.34;
  const anchorAngle = TWO_PI * (index / count) + seedRotation + angularJitter;
  const anchorRadius = 0.235 + (hash01(fi, seed, 2) - 0.5) * 0.055;
  const direction = index % 2 === 0 ? 1 : -1;
  const orbitAngle = direction * phaseAngle
    + anchorAngle * 1.73
    + hash01(fi, seed, 3) * TWO_PI;
  const orbitRadius = chargeOrbit * (0.058 + hash01(fi, seed, 4) * 0.018);

  return {
    x: Math.cos(anchorAngle) * anchorRadius + Math.cos(orbitAngle) * orbitRadius,
    y: Math.sin(anchorAngle) * anchorRadius * 0.78
      + Math.sin(orbitAngle) * orbitRadius * 0.64,
    sign: index % 2 === 0 ? 1 : -1,
  };
}

/**
 * Electrostatic Equipotential Drift — alternating signed charges move on
 * closed, seed-fixed orbital tracks. Every contour is derived from their
 * summed Coulomb potential, and null markers come from the corresponding
 * vector-field magnitude; neither topology is an independent noise texture.
 */
// scheme-mode: indexed — signed potential bands, contours, charges, and nulls use fixed slots
export const electrostaticEquipotentialDrift: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Electrostatic Equipotential Drift',
  description:
    'Alternating signed charges orbit along closed seeded paths while their summed Coulomb potential deforms connected equipotential contours and exposes moving field-null landmarks.',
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
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./electrostatic-equipotential-drift.frag?raw')
      .then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const granularity = getParam(options, paramDefs, 'granularity');
      const logicalGranularity = granularity / oversampleScale;
      return {
        u_chargeCount: Math.max(
          2,
          Math.min(MAX_CHARGES, Math.round(getParam(options, paramDefs, 'chargeCount'))),
        ),
        u_contourLevels: Math.max(1, getParam(options, paramDefs, 'contourLevels')),
        u_chargeOrbit: getParam(options, paramDefs, 'chargeOrbit'),
        u_orbitPhase: getParam(options, paramDefs, 'orbitPhase'),
        u_domainScale: granularity,
        u_guideGranularity: logicalGranularity,
        u_logicalMinDimension: Math.max(
          1,
          Math.min(options.width / oversampleScale, options.height / oversampleScale),
        ),
        u_seedSalt: resolveElectrostaticLayoutSalt(options),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const chargeCount = Math.max(
      2,
      Math.min(MAX_CHARGES, Math.round(getParam(options, paramDefs, 'chargeCount'))),
    );
    const contourLevels = Math.max(1, getParam(options, paramDefs, 'contourLevels'));
    const oversampleScale = getOversampleScale(options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const logicalGranularity = granularity / oversampleScale;
    const chargeOrbit = getParam(options, paramDefs, 'chargeOrbit');
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
    const phaseAngle = TWO_PI * positiveFraction(orbitPhase / TWO_PI);

    const seed = resolveElectrostaticLayoutSalt(options);
    const charges = Array.from(
      { length: chargeCount },
      (_, index) => resolveCharge(index, chargeCount, seed, phaseAngle, chargeOrbit),
    );
    const colors = Array.from(
      { length: PALETTE_SIZE },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );
    const minDim = Math.max(1, Math.min(width, height));
    const logicalMinDim = Math.max(1, Math.min(
      width / oversampleScale,
      height / oversampleScale,
    ));
    // Scale the whole physical field, not the contour count alone. This keeps
    // charge discs, orbit radii, equipotentials, and null gates covariant and
    // makes a scale-S oversample crop match granularity S exactly.
    const domainMinDim = minDim / granularity;
    const centerX = width * 0.5;
    const centerY = height * 0.5;
    const image = ctx.createImageData(width, height);
    const data = image.data;
    const guideAmount = resolveEquipotentialGuideAmount(logicalGranularity, logicalMinDim);
    const guideGain = resolveEquipotentialGuideGain(logicalGranularity, chargeCount);

    for (let y = 0; y < height; y++) {
      const py = (y + 0.5 - centerY) / domainMinDim;
      for (let x = 0; x < width; x++) {
        const px = (x + 0.5 - centerX) / domainMinDim;
        let potential = 0;
        let fieldX = 0;
        let fieldY = 0;
        let nearestDistanceSquared = Number.POSITIVE_INFINITY;
        let nearestDx = 0;
        let nearestDy = 0;
        let nearestSign = 1;

        for (const charge of charges) {
          const dx = px - charge.x;
          const dy = py - charge.y;
          const distanceSquared = dx * dx + dy * dy;
          const softened = distanceSquared + 0.0012;
          const inverseDistance = 1 / Math.sqrt(softened);
          potential += charge.sign * inverseDistance;
          const inverseCube = inverseDistance / softened;
          fieldX += charge.sign * dx * inverseCube;
          fieldY += charge.sign * dy * inverseCube;

          if (distanceSquared < nearestDistanceSquared) {
            nearestDistanceSquared = distanceSquared;
            nearestDx = dx;
            nearestDy = dy;
            nearestSign = charge.sign;
          }
        }

        const boundedPotential = 0.5 + Math.atan(potential * 0.075) / Math.PI;
        const contourCoordinate = boundedPotential * contourLevels;
        const contourFraction = positiveFraction(contourCoordinate);
        const contourDistance = Math.min(contourFraction, 1 - contourFraction);
        const fieldMagnitude = Math.hypot(fieldX, fieldY);
        const radialDistance = Math.hypot(px, py);
        const nearestDistance = Math.sqrt(nearestDistanceSquared);

        let bucket = 1 + Math.min(5, Math.floor(boundedPotential * 6));
        if (contourDistance < 0.064) bucket = 0;
        else if (guideAmount > 0) {
          const guidePotential = 0.5
            + Math.atan(potential * 0.075 * guideGain) / Math.PI;
          const guideCoordinate = guidePotential * contourLevels;
          const guideFraction = positiveFraction(guideCoordinate);
          const guideDistance = Math.min(guideFraction, 1 - guideFraction);
          if (guideDistance < 0.01 + guideAmount * 0.008) bucket = 0;
        }

        // True null candidates are low-vector-field locations away from charge
        // singularities. The radial gate avoids labeling the weak far field.
        const nullPoint = fieldMagnitude < 5
          && nearestDistance > 0.07
          && radialDistance < 0.47;
        if (nullPoint) bucket = 7;

        // Signed charge discs and explicit +/- bars stay attached to the same
        // positions that generated the potential and field above.
        if (nearestDistance < 0.031) {
          bucket = nearestSign > 0 ? 7 : 1;
          const horizontalBar = Math.abs(nearestDy) < 0.0035
            && Math.abs(nearestDx) < 0.014;
          const verticalBar = nearestSign > 0
            && Math.abs(nearestDx) < 0.0035
            && Math.abs(nearestDy) < 0.014;
          if (horizontalBar || verticalBar) bucket = 0;
        }

        const [r, g, b] = colors[bucket];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
