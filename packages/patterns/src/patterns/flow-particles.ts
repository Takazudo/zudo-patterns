import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, hexToRgb, hashString, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'flow-particles';

/**
 * Param Modulation unification (pgen#2055 batch 2).
 *
 * `paramDefs` carries the original three params (gridDim, baseRadius, orbitRadius)
 * PLUS one new `modulatable` motion-coordinate slider, `orbitPhase`.
 *
 *  - `orbitPhase`: global orbit phase in radians. Neutral = 0 (all particles at
 *    their hash-derived initial phase). The per-particle orbit phase is:
 *      phase = orbitPhase * cycles + initialPhase
 *    where `cycles ∈ {1,2,3,4}` is hash-derived per particle. At orbitPhase=0 this
 *    gives phase = initialPhase — same as the old static-like fallback at timeSec=0.
 *    Range [-2π*4, 2π*4] = [-25.13, 25.13] to hold full rotation for any cycle count.
 *
 * NOTE: there is no separate flow-particles-drift twin — this pattern IS the
 * animated version. The old internal `timeSec`-driven formula was:
 *   phase = (2π * timeSec * cycles) / DURATION_SEC + initialPhase
 *         = (2π * tNorm * cycles) + initialPhase
 *
 * The new formula with `orbitPhase` param:
 *   phase = orbitPhase * cycles + initialPhase
 *
 * With the default preset (sawtooth LFO rate=1 depth=2π):
 *   orbitPhase = 2π * sawtooth(tNorm) = 2π * (2*frac(tNorm) - 1)
 *
 * At tNorm=0: sawtooth=-1, orbitPhase=-2π, cos(-2π*c + ip) = cos(ip) (c is integer).
 * So particle positions at tNorm=0 are IDENTICAL to the old timeSec=0 → byte-stable.
 *
 * NOTE on visual parity: the sawtooth sweeps orbitPhase over [-2π, +2π] (4π total
 * range) while the old formula swept the phase contribution over [0, 2π*cycles] per
 * loop. Because cos/sin are 2π-periodic and cycles is integer, the positions at
 * integer-cycle boundaries are identical. The intra-loop velocity is different
 * (sawtooth is bipolar while the old formula was a one-directional ramp), but the
 * seamless-loop guarantee is maintained. This is the intended formulation per spec §9.
 *
 * CONVENTION 1 NOTE: flow-particles.generate() does NOT call randomizeDefaults() —
 * it uses hashString for deterministic randomness per-particle, not options.rand.
 * Therefore adding orbitPhase to paramDefs does NOT affect the structural randomness
 * (rand is never consumed for slider randomization in this pattern). Convention 1
 * is automatically satisfied.
 */
const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDim',
    label: 'Grid Dimension',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
    // pgen#2190 flow-a: integer grid dimension N (N×N particles) — re-seeds the whole
    // particle layout. Key 'gridDim' has no STRUCTURAL_KEY_SUBSTRINGS needle
    // ('grid' is deliberately excluded to avoid over-matching gridSize), so the
    // heuristic would mis-tag it 'stepped'. Pin 'structural' explicitly.
    modulationProfile: 'structural',
  },
  { type: 'slider', key: 'baseRadius', label: 'Particle Radius', min: 0.005, max: 0.04, step: 0.005, defaultValue: 0.018 },
  { type: 'slider', key: 'orbitRadius', label: 'Orbit Radius', min: 0.05, max: 0.25, step: 0.025, defaultValue: 0.18 },
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -25.13,
    max: 25.13,
    step: 0.01,
    defaultValue: 0,
  },
  // Pattern Granularity Refactor (pgen#2096): B-type per-pattern granularity control
  // (former global "zoom" knob) via M1. Default 1 ⇒ byte-identical to the
  // pre-refactor zoom=1 output (same gridDim*g / baseRadius/g / orbitRadius/g
  // math). Excluded from seed-randomization, ZERO rand() consumption. pgen#2190
  // flow-a: deliberately NOT modulatable — granularity modulation forces full
  // CPU regen per frame (no GPU fast-path); pattern does not opt in.
  granularityParam(),
  // Anchor jitter spread — hardcoded-const: 0.5 (anchors range over [0.25,0.75]
  // of each cell). Controls how far particles deviate from cell centers.
  // Mirrored in the GLSL shader as u_jitterSpread.
  {
    type: 'slider',
    key: 'jitterSpread',
    label: 'Jitter Spread',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  // Max orbit cycles — hardcoded-const: 4 (per-particle cycles = floor(hash*4)+1).
  // Controls the maximum cycle count for orbit speed variation.
  // Mirrored in the GLSL shader as u_maxCycles.
  {
    type: 'slider',
    key: 'maxCycles',
    label: 'Max Cycles',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
];

/**
 * Default modulation preset reproducing the legacy flow-particles motion (pgen#2055).
 *
 * The old formula: phase = 2π * tNorm * cycles + initialPhase.
 * The new formula: phase = orbitPhase * cycles + initialPhase.
 *
 * With orbitPhase = sawtooth(tNorm, rate=1, depth=2π) = 2π*(2*frac(tNorm)-1):
 * At tNorm=0: orbitPhase = -2π → phase = -2π*cycles + ip = ip (cos/sin periodic).
 * The sawtooth rate=1 / depth=2π is the canonical spec §9 row for flow-particles.
 */
const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // 2π = one full turn (depth in radians)
  },
};

/**
 * Flow Particles — sparse drifting particle field.
 *
 * Unified for param-modulation (pgen#2055 batch 2). The internal `timeSec`-driven
 * orbit phase is replaced by the modulatable `orbitPhase` param. At `orbitPhase=0`
 * (neutral) the particles are at their hash-derived initial positions — static,
 * byte-identical to the old pattern at timeSec=0.
 */
// scheme-mode: semantic — bg + per-particle color picks from fg pool
export const flowParticles: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Flow Particles',
  description: 'A scattering of tiny dots drifting along smooth invisible currents, like dust caught in a slow swirling breeze',
  paramDefs,
  defaultModulations,
  // Legacy routing hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note).
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  perfScore: {
    reference: { isolated_p75_ms: 1.5, composite_4_p75_ms: 3.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./flow-particles.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Granularity replaces the former global zoom (default 1 ⇒ byte-identical).
      const granularity = getParam(options, paramDefs, 'granularity');
      // Already-modulated orbitPhase (resolveModulatedParams ran host-side).
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
      const jitterSpread = getParam(options, paramDefs, 'jitterSpread');
      const maxCycles = getParam(options, paramDefs, 'maxCycles');
      return {
        u_gridDim: getParam(options, paramDefs, 'gridDim') * granularity,
        u_baseRadius: getParam(options, paramDefs, 'baseRadius') / granularity,
        u_orbitRadius: getParam(options, paramDefs, 'orbitRadius') / granularity,
        u_orbitPhase: orbitPhase,
        u_jitterSpread: jitterSpread,
        u_maxCycles: maxCycles,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const bg = getRole(colorScheme, 'bg');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Granularity replaces the former global zoom (default 1 ⇒ byte-identical).
    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(getParam(options, paramDefs, 'gridDim') * granularity));
    const baseRadiusUV = getParam(options, paramDefs, 'baseRadius') / granularity;
    const orbitRadiusFrac = getParam(options, paramDefs, 'orbitRadius') / granularity;

    // Motion param: read straight from params (default 0). When a modulation
    // is active the host pre-pass has already resolved this to the per-frame value.
    // At orbitPhase=0: each particle is at phase = 0*cycles + initialPhase = initialPhase.
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');

    const cellSizeUV = 1 / gridDim;
    const baseRadiusPx = baseRadiusUV * width;

    // Anchor jitter spread and max cycles read once outside the particle loop.
    const jitterSpread = getParam(options, paramDefs, 'jitterSpread');
    const jitterMin = 0.5 - jitterSpread / 2;
    const maxCycles = Math.max(1, Math.round(getParam(options, paramDefs, 'maxCycles')));

    const seedHash = hashString(PATTERN_NAME) / 0x1_0000_0000;

    for (let cy = 0; cy < gridDim; cy++) {
      for (let cx = 0; cx < gridDim; cx++) {
        const hx = (hashString(`${PATTERN_NAME}:${cx}:${cy}:x`) / 0x1_0000_0000 + seedHash) % 1;
        const hy = (hashString(`${PATTERN_NAME}:${cx}:${cy}:y`) / 0x1_0000_0000 + seedHash) % 1;
        const hp = (hashString(`${PATTERN_NAME}:${cx}:${cy}:p`) / 0x1_0000_0000 + seedHash) % 1;
        const hc = (hashString(`${PATTERN_NAME}:${cx}:${cy}:c`) / 0x1_0000_0000 + seedHash) % 1;

        // Anchor jitter: center ± jitterSpread/2. At default (0.5): [0.25, 0.75].
        const anchorXUV = cx * cellSizeUV + (jitterMin + hx * jitterSpread) * cellSizeUV;
        const anchorYUV = cy * cellSizeUV + (jitterMin + hy * jitterSpread) * cellSizeUV;

        // Integer cycles per loop period — maxCycles controls the max.
        const cycles = Math.floor(hc * maxCycles) + 1;
        // New formula: phase = orbitPhase * cycles + initialPhase.
        // Old formula: phase = (2π * timeSec * cycles) / DURATION_SEC + hp * 2π.
        // At orbitPhase=0 (neutral): phase = hp*2π — identical to old timeSec=0. ✓
        const phase = orbitPhase * cycles + hp * 2 * Math.PI;
        const orbitUV = orbitRadiusFrac * cellSizeUV;
        let pxUV = anchorXUV + Math.cos(phase) * orbitUV;
        let pyUV = anchorYUV + Math.sin(phase) * orbitUV;
        pxUV = wrapIndex(pxUV, 1);
        pyUV = wrapIndex(pyUV, 1);

        const colorIdx = Math.floor(hx * 7) + 1;
        const colorHex = paletteAt(colorScheme, colorIdx);
        const [r, g, b] = hexToRgb(colorHex);
        ctx.fillStyle = `rgb(${r},${g},${b})`;

        ctx.beginPath();
        ctx.arc(pxUV * width, pyUV * height, baseRadiusPx, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
