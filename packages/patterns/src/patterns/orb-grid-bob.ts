/**
 * orb-grid-bob.ts — grid of analytically-shaded spheres bobbing on a sine wave
 *
 * GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647.
 *
 * A regular grid of 3D-shaded balls. Each sphere is shaded analytically (no
 * raymarch): inside its circle of radius R the z of a unit hemisphere is
 * reconstructed as z = sqrt(1 - r^2), a normal N = (x, y, z) is built, and
 * Lambert + specular against a fixed light gives the shaded ball; outside the
 * circle is background. The balls bob up/down on a per-column sine wave, varying
 * vertical offset, radius and brightness. Motion comes from the modulatable
 * `bobPhase` param — the shader contains NO time math.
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

const PATTERN_NAME = 'orb-grid-bob';

const TWO_PI = Math.PI * 2;

// Base cell size in pixels at granularity 1. Folded by granularity (higher
// granularity → smaller cells → denser sphere grid).
const BASE_CELL = 120;

// Fixed light direction (normalized), shared with the GPU path.
const LIGHT: [number, number, number] = [
  0.5773502691896258,
  0.5773502691896258,
  0.5773502691896258,
];

const paramDefs: ParamDef[] = [
  // Sphere radius as a fraction of the cell half-extent.
  {
    type: 'slider',
    key: 'radius',
    label: 'Sphere Radius',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.78,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Bob phase (radians) driving the sine wave the spheres ride on. Host
  // pre-resolves modulation into this value before buildUniforms / generate().
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'bobPhase',
    label: 'Bob Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. seedRandomize:false ⇒ 0 PRNG draws and
  // not varied per seed; NOT modulatable (structural, no motion case — the bob
  // motion is already carried by bobPhase). These twins do not call
  // randomizeDefaults, so the draw count is naturally zero anyway.
  //
  // Per-column phase frequency of the bob sine. Default 0.9 ≡ old constant.
  {
    type: 'slider',
    key: 'bobColumnFreq',
    label: 'Bob Column Frequency',
    min: 0,
    max: 3,
    step: 0.05,
    defaultValue: 0.9,
  },
  // Vertical bob amplitude as a fraction of the cell. Default 0.18 ≡ old yShift
  // amplitude.
  {
    type: 'slider',
    key: 'bobAmp',
    label: 'Bob Amplitude',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  // Per-pattern zoom knob = sphere grid density. granularity:true marks the
  // render-path oversample key and remains seed-randomized like ordinary sliders.
  // Default 1 is neutral.
  granularityParam(),
];

/**
 * A sine LFO at rate=1 sweeps bobPhase over one full 2π cycle across the 4s
 * loop. Integer rate ⇒ bobPhase returns to its start value at the loop
 * boundary, so loopable:true is satisfied (seamless seam).
 */
const defaultModulations: Record<string, ParamModulation> = {
  bobPhase: {
    paramKey: 'bobPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared sphere-shading math (must match orb-grid-bob.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lambert + specular brightness for a hemisphere point at (px, py) inside the
 * unit disc. Returns -1 outside the ball, else a scalar in roughly [0, 1+].
 * Mirrors GLSL ogbShade().
 */
function shadeSphere(px: number, py: number): number {
  const r2 = px * px + py * py;
  if (r2 > 1) return -1;
  const z = Math.sqrt(Math.max(0, 1 - r2));
  // normal = (px, py, z); light = LIGHT
  const diff = Math.max(0, px * LIGHT[0] + py * LIGHT[1] + z * LIGHT[2]);
  // half vector between light and view (0,0,1)
  let hx = LIGHT[0];
  let hy = LIGHT[1];
  let hz = LIGHT[2] + 1;
  const hlen = Math.sqrt(hx * hx + hy * hy + hz * hz);
  hx /= hlen;
  hy /= hlen;
  hz /= hlen;
  const ndoth = Math.max(0, px * hx + py * hy + z * hz);
  const spec = Math.pow(ndoth, 32);
  return 0.15 + 0.85 * diff + 0.6 * spec;
}

// scheme-mode: indexed — sphere brightness maps across palette[1..7]
export const orbGridBob: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orb Grid Bob',
  description: 'Grid of shaded 3D spheres bobbing on a sine wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel sphere shading (sqrt, pow, normalize) with moderate ALU.
  perfScore: {
    reference: { isolated_p75_ms: 6.0, composite_4_p75_ms: 12.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./orb-grid-bob.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const radius = getParam(options, paramDefs, 'radius');
      const bobPhase = getParam(options, paramDefs, 'bobPhase');
      const bobColumnFreq = getParam(options, paramDefs, 'bobColumnFreq');
      const bobAmp = getParam(options, paramDefs, 'bobAmp');
      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_cell: BASE_CELL / granularity, // granularity folded here
        u_radius: radius,
        u_bobPhase: bobPhase,
        u_bobColumnFreq: bobColumnFreq,
        u_bobAmp: bobAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const radiusParam = getParam(options, paramDefs, 'radius');
    const bobPhase = getParam(options, paramDefs, 'bobPhase');
    const bobColumnFreq = getParam(options, paramDefs, 'bobColumnFreq');
    const bobAmp = getParam(options, paramDefs, 'bobAmp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cellX = Math.floor(x / cell);
        const cellY = Math.floor(y / cell);
        const localX = (x - cellX * cell) / cell;
        const localY = (y - cellY * cell) / cell;

        const bob = Math.sin(cellX * bobColumnFreq + bobPhase);
        const yShift = bob * bobAmp;
        const radius = radiusParam * (0.85 + 0.15 * (0.5 + 0.5 * bob));
        const bright = 0.8 + 0.2 * (0.5 + 0.5 * bob);

        const relX = (localX - 0.5) / radius;
        const relY = (localY - (0.5 + yShift)) / radius;

        const lit = shadeSphere(relX, relY);

        let r: number;
        let g: number;
        let b: number;
        if (lit < 0) {
          [r, g, b] = colors[0];
        } else {
          const v = Math.max(0, Math.min(1, lit * bright));
          const bucketF = Math.floor(v * 7);
          const bucket = 1 + Math.max(0, Math.min(6, bucketF));
          [r, g, b] = colors[bucket];
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
