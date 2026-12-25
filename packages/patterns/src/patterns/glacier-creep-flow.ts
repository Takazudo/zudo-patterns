/**
 * glacier-creep-flow.ts — slow shearing glacier flow bands (animated)
 *
 * Maps & Terrain family, batch basic-194 (epic pgen#2960).
 *
 * Renders glacial flow as near-vertical crevasse bands that shear sideways with
 * a depth-dependent velocity profile (faster mid-stream, slower at the margins),
 * banded into discrete ice stripes (floor → palette bucket). A modulatable phase
 * param (`creepPhase`) advances the shear so the glacier appears to creep slowly
 * downhill. The shader contains NO time math: `creepPhase` is host-resolved per
 * frame.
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

const PATTERN_NAME = 'glacier-creep-flow';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = neutral/static, Convention 2) ───────────────
  {
    type: 'slider',
    key: 'creepPhase',
    label: 'Creep Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of crevasse/ice stripe bands across the glacier.
  {
    type: 'slider',
    key: 'iceBands',
    label: 'Ice Bands',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  // Shear amplitude — how far mid-stream ice slides relative to the margins.
  {
    type: 'slider',
    key: 'shearAmp',
    label: 'Shear Amount',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Velocity-profile sharpness — higher concentrates the fast flow mid-stream.
  {
    type: 'slider',
    key: 'profilePower',
    label: 'Profile Power',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 2.0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  creepPhase: {
    paramKey: 'creepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band period per loop → seamless downhill creep
  },
};

// scheme-mode: indexed — ice stripe bands cycle through palette[0..7]
export const glacierCreepFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Glacier Creep Flow',
  description: 'Sheared glacier ice bands creeping slowly downhill across the terrain',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one pow + one floor bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./glacier-creep-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const creepPhase = getParam(options, paramDefs, 'creepPhase');
      const iceBands = getParam(options, paramDefs, 'iceBands');
      const shearAmp = getParam(options, paramDefs, 'shearAmp');
      const profilePower = getParam(options, paramDefs, 'profilePower');

      // Uniform order matches 'uniform float …' in glacier-creep-flow.frag.
      return {
        u_iceBands: iceBands * granularity, // iceBands + granularity folded here
        u_creepPhase: creepPhase,
        u_shearAmp: shearAmp,
        u_profilePower: profilePower,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const iceBands = getParam(options, paramDefs, 'iceBands');
    const bands = iceBands * granularity;

    const creepPhase = getParam(options, paramDefs, 'creepPhase');
    const shearAmp = getParam(options, paramDefs, 'shearAmp');
    const profilePower = getParam(options, paramDefs, 'profilePower');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Velocity profile: peaks mid-stream (ny≈0), zero toward the margins.
        const margin = Math.min(Math.abs(ny) * 2, 1);
        const velocity = Math.pow(1 - margin, profilePower);

        // Shear the horizontal coordinate by velocity·shear, advance by creep.
        const sheared = nx + (velocity * shearAmp + creepPhase) * Math.sin(ny * TWO_PI);

        const band = Math.floor(sheared * bands);
        const bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
