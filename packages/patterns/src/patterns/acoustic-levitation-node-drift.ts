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
  paletteAt,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'acoustic-levitation-node-drift';
const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = 6.2832;
const PARTICLE_EXISTENCE_SALT = 0x13579b;
const PARTICLE_JITTER_X_SALT = 0x2468ac;
const PARTICLE_JITTER_Y_SALT = 0x55aa33;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'nodeSpacing',
    label: 'Nodal Plane Spacing',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'particleDensity',
    label: 'Particle Density',
    min: 0.15,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'trapStrength',
    label: 'Node Trap Strength',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    type: 'slider',
    key: 'nodePhase',
    label: 'Nodal Drift Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Node and Particle Density' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  nodePhase: {
    paramKey: 'nodePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [Math.PI],
  },
};

export interface LevitationGeometry {
  readonly nodePitch: number;
  readonly particlePitch: number;
  readonly particleDensity: number;
  readonly chamberHalfWidth: number;
  readonly railWidth: number;
}

export interface CapturedLevitationParticle {
  readonly x: number;
  readonly y: number;
  readonly nodeX: number;
  readonly nodeIndex: number;
  readonly freeDistance: number;
  readonly trappedDistance: number;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function canonicalPhase(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const wrapped = ((value % TWO_PI) + TWO_PI) % TWO_PI;
  return wrapped < 1e-10 || TWO_PI - wrapped < 1e-10 ? 0 : wrapped;
}

/**
 * Exact CPU twin of the shader's `alndHash`: the salts and supported cell
 * indices are integer-exact in float32, then the shared iqint1/hash21 helper
 * supplies the same uint avalanche and float32 normalization in both lanes.
 */
export function resolveLevitationParticleHash(
  column: number,
  row: number,
  salt: number,
): number {
  const floatSalt = f(salt);
  return hash21(
    f(f(column) + floatSalt),
    f(f(row) - floatSalt),
  );
}

/** Higher granularity tightens both nodal and particle sampling pitches. */
export function resolveLevitationGeometry(
  width: number,
  height: number,
  nodeSpacing: number,
  particleDensity: number,
  granularity: number,
): LevitationGeometry {
  const shortEdge = Math.max(1, Math.min(width, height));
  const densityScale = Math.max(0.05, granularity);
  const boundedParticleDensity = clamp(particleDensity, 0, 1);
  const nodeDensity = Math.max(1, nodeSpacing * densityScale);
  const particleGridDensity = Math.max(
    1,
    nodeSpacing * (1.25 + boundedParticleDensity * 0.5) * densityScale,
  );
  const chamberHalfWidth = width / (2 * densityScale);
  return {
    // All pixel geometry follows canvas/granularity. This makes a 3x canvas at
    // g=3 resolve identically to the centered 1x crop while preserving a
    // finite absolute lower bound at high density.
    nodePitch: Math.max(2.4, shortEdge / nodeDensity),
    particlePitch: Math.max(2.2, shortEdge / particleGridDensity),
    particleDensity: boundedParticleDensity,
    chamberHalfWidth,
    railWidth: Math.max(0.8, chamberHalfWidth * 0.09),
  };
}

/**
 * Pull a seeded free particle toward its nearest standing-wave node. At trap
 * strength one, horizontal node distance is exactly zero; the remaining
 * vertical sinusoid is a bounded bob along the nodal plane, not free drift.
 */
export function captureLevitationParticle(
  freeX: number,
  freeY: number,
  nodePitch: number,
  nodePhase: number,
  trapStrength: number,
  identity: number,
  originX = 0,
): CapturedLevitationParticle {
  const pitch = Math.max(0.001, nodePitch);
  const phase = canonicalPhase(nodePhase);
  const phaseShift = phase / TWO_PI * pitch;
  const nodeIndex = Math.round((freeX - originX - phaseShift) / pitch);
  const nodeX = originX + phaseShift + nodeIndex * pitch;
  const strength = clamp(trapStrength, 0, 1);
  const x = freeX + (nodeX - freeX) * strength;
  // phase/TWO_PI + nodeIndex labels the physical plane, so the equivalent
  // representations (phase + TWO_PI, nodeIndex - 1) bob identically.
  const physicalNodeIdentity = phase / TWO_PI + nodeIndex;
  const y = freeY
    + Math.sin(phase + identity * 2.399963229728653 + physicalNodeIdentity * 0.73)
      * pitch * (0.025 + strength * 0.105);
  return {
    x,
    y,
    nodeX,
    nodeIndex,
    freeDistance: Math.abs(freeX - nodeX),
    trappedDistance: Math.abs(x - nodeX),
  };
}

/**
 * Acoustic Levitation Node Drift — opposed emitter rails establish vertical
 * standing-wave nodes. A deterministic particle cloud is continuously pulled
 * toward the nearest nodal plane and bobs along it as the plane phase shifts;
 * particles never integrate an unconstrained velocity field.
 */
// scheme-mode: indexed — field nodes, trapped particles, and emitter hardware use fixed slots
export const acousticLevitationNodeDrift: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Acoustic Levitation Node Drift',
  description:
    'Particles are pulled onto standing-wave nodal planes between opposed emitters, then bob along those traps while the complete node lattice shifts in phase.',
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
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./acoustic-levitation-node-drift.frag?raw')
      .then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const geometry = resolveLevitationGeometry(
        options.width / oversampleScale,
        options.height / oversampleScale,
        getParam(options, paramDefs, 'nodeSpacing'),
        getParam(options, paramDefs, 'particleDensity'),
        getParam(options, paramDefs, 'granularity') / oversampleScale,
      );
      return {
        u_nodePitch: geometry.nodePitch,
        u_particlePitch: geometry.particlePitch,
        u_particleDensity: geometry.particleDensity,
        u_trapStrength: clamp(getParam(options, paramDefs, 'trapStrength'), 0, 1),
        u_nodePhase: canonicalPhase(getParam(options, paramDefs, 'nodePhase')),
        u_chamberHalfWidth: geometry.chamberHalfWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const geometry = resolveLevitationGeometry(
      logicalWidth,
      logicalHeight,
      getParam(options, paramDefs, 'nodeSpacing'),
      getParam(options, paramDefs, 'particleDensity'),
      getParam(options, paramDefs, 'granularity') / oversampleScale,
    );
    const trapStrength = clamp(getParam(options, paramDefs, 'trapStrength'), 0, 1);
    const nodePhase = canonicalPhase(getParam(options, paramDefs, 'nodePhase'));
    const centerX = offsetX + logicalWidth * 0.5;
    const centerY = offsetY + logicalHeight * 0.5;
    const phaseShift = nodePhase / TWO_PI * geometry.nodePitch;
    const chamberLeft = centerX - geometry.chamberHalfWidth;
    const chamberRight = centerX + geometry.chamberHalfWidth;
    const emitterInset = Math.max(geometry.railWidth, geometry.chamberHalfWidth * 0.11);
    const particleMinX = chamberLeft + emitterInset;
    const particleMaxX = chamberRight - emitterInset;

    ctx.fillStyle = paletteAt(colorScheme, 0);
    ctx.fillRect(0, 0, width, height);

    // Standing-wave planes: a faint pressure envelope plus a sharp zero line.
    const firstNode = Math.floor(
      (particleMinX - centerX - phaseShift) / geometry.nodePitch,
    ) - 1;
    const lastNode = Math.ceil(
      (particleMaxX - centerX - phaseShift) / geometry.nodePitch,
    ) + 1;
    for (let node = firstNode; node <= lastNode; node++) {
      const x = centerX + phaseShift + node * geometry.nodePitch;
      if (x < particleMinX || x > particleMaxX) continue;
      ctx.strokeStyle = withAlpha(paletteAt(colorScheme, 2), 0.12 + trapStrength * 0.13);
      ctx.lineWidth = Math.max(0.8, geometry.nodePitch * (0.13 + trapStrength * 0.08));
      ctx.beginPath();
      ctx.moveTo(x, offsetY);
      ctx.lineTo(x, offsetY + logicalHeight);
      ctx.stroke();
      ctx.strokeStyle = withAlpha(paletteAt(colorScheme, 1), 0.42 + trapStrength * 0.42);
      ctx.lineWidth = Math.max(0.45, geometry.nodePitch * 0.045);
      ctx.beginPath();
      ctx.moveTo(x, offsetY);
      ctx.lineTo(x, offsetY + logicalHeight);
      ctx.stroke();
    }

    // Opposed ribbed rails make the finite acoustic chamber explicit.
    ctx.fillStyle = paletteAt(colorScheme, 6);
    ctx.fillRect(chamberLeft, offsetY, geometry.railWidth, logicalHeight);
    ctx.fillRect(chamberRight - geometry.railWidth, offsetY, geometry.railWidth, logicalHeight);
    ctx.strokeStyle = paletteAt(colorScheme, 7);
    ctx.lineWidth = Math.max(0.65, geometry.railWidth * 0.12);
    const ribPitch = Math.max(3, geometry.nodePitch * 0.7);
    const firstRib = -Math.ceil(logicalHeight / (2 * ribPitch)) - 1;
    const lastRib = Math.ceil(logicalHeight / (2 * ribPitch)) + 1;
    for (let rib = firstRib; rib <= lastRib; rib++) {
      const y = centerY + rib * ribPitch;
      ctx.beginPath();
      ctx.moveTo(chamberLeft, y);
      ctx.lineTo(chamberLeft + geometry.railWidth, y + ribPitch * 0.42);
      ctx.moveTo(chamberRight, y);
      ctx.lineTo(chamberRight - geometry.railWidth, y + ribPitch * 0.42);
      ctx.stroke();
    }

    const columns = Math.ceil(logicalWidth / (2 * geometry.particlePitch)) + 2;
    const rows = Math.ceil(logicalHeight / (2 * geometry.particlePitch)) + 2;
    const radius = Math.max(0.55, geometry.particlePitch * 0.105);
    for (let row = -rows; row <= rows; row++) {
      for (let column = -columns; column <= columns; column++) {
        const existence = resolveLevitationParticleHash(
          column,
          row,
          PARTICLE_EXISTENCE_SALT,
        );
        if (existence >= geometry.particleDensity) continue;
        const jitterX = resolveLevitationParticleHash(
          column,
          row,
          PARTICLE_JITTER_X_SALT,
        );
        const jitterY = resolveLevitationParticleHash(
          column,
          row,
          PARTICLE_JITTER_Y_SALT,
        );
        const freeX = centerX
          + (column + 0.12 + jitterX * 0.76) * geometry.particlePitch;
        const freeY = centerY
          + (row + 0.12 + jitterY * 0.76) * geometry.particlePitch;
        if (
          freeX <= particleMinX || freeX >= particleMaxX
          || freeY < offsetY - radius || freeY > offsetY + logicalHeight + radius
        ) continue;
        const identity = column * 0.754877666 + row * 0.569840296 + existence;
        const particle = captureLevitationParticle(
          freeX,
          freeY,
          geometry.nodePitch,
          nodePhase,
          trapStrength,
          identity,
          centerX,
        );
        if (
          particle.x <= particleMinX + radius * 2.15
          || particle.x >= particleMaxX - radius * 2.15
        ) continue;

        ctx.fillStyle = withAlpha(paletteAt(colorScheme, 3), 0.16 + trapStrength * 0.25);
        ctx.beginPath();
        ctx.arc(particle.x, particle.y, radius * 2.15, 0, Math.PI * 2);
        ctx.fill();
        const particleSlot = 4 + Math.floor(Math.abs(identity) * 13) % 3;
        ctx.fillStyle = paletteAt(colorScheme, particleSlot);
        ctx.globalAlpha = 0.76 + trapStrength * 0.24;
        ctx.beginPath();
        ctx.arc(particle.x, particle.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
  },
};
