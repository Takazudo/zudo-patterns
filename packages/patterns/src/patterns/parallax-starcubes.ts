/**
 * parallax-starcubes.ts — flying-cube warp-field (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 37 sub pgen#2646.
 *
 * A starfield-style warp tunnel built from a small FIXED number of depth shells
 * (LAYER_COUNT), each holding a ring of small square "cubes". Every cube has a
 * fixed angle and base depth; as `warpPhase` advances, each cube's depth wraps
 * (fract), so it rushes OUTWARD from the screen center — growing in size and
 * brightening (near = big/bright, far = tiny/fogged). Shells are composited
 * back-to-front to give a 3D fly-through-cubes parallax field. The shader
 * contains NO time math; `warpPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'parallax-starcubes';

const PALETTE_SIZE = 8;

// Fixed number of depth shells, and the CONSTANT per-shell unroll bound the
// shader iterates. At granularity=1 only NOMINAL_CUBES of MAX_CUBES_PER_SHELL
// are active; granularity scales the active count up to the bound, so changing
// granularity genuinely changes the render (test 6) without an unbounded loop.
const LAYER_COUNT = 5;
const MAX_CUBES_PER_SHELL = 12; // CONSTANT unroll bound
const NOMINAL_CUBES = 6; // active cubes per shell at granularity = 1

const TWO_PI = Math.PI * 2;

// Perspective strength (0.18) and cube growth rate (38) are now the
// `perspective` / `cubeGrowth` structural sliders below (defaults reproduce the
// old constants).

function fract(x: number): number {
  return x - Math.floor(x);
}

function hash11(n: number): number {
  const s = Math.sin(n * 78.233) * 43758.5453123;
  return s - Math.floor(s);
}

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Warp phase ∈ effectively [0,1) cycles. Advancing it rushes cubes outward;
  // each cube depth = fract(base - warpPhase), so a unit advance is one full
  // warp cycle. Host resolves modulation into this. Default MUST be 0.
  {
    type: 'slider',
    key: 'warpPhase',
    label: 'Warp Phase',
    min: -4,
    max: 4,
    step: 0.001,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // seedRandomize:false (0 PRNG draws), not modulatable (warpPhase carries
  // motion).
  //
  // Perspective strength: screen radius ∝ perspective / z. Default 0.18 ≡ old
  // hardcoded factor. Higher → cubes fan out faster / fill the screen sooner.
  {
    type: 'slider',
    key: 'perspective',
    label: 'Perspective',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Cube growth rate as it nears the camera (z→0). Default 38 ≡ old hardcoded
  // factor in size = (4 + cubeGrowth*(1-z)) * 0.5.
  {
    type: 'slider',
    key: 'cubeGrowth',
    label: 'Cube Growth',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 38,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  warpPhase: {
    paramKey: 'warpPhase',
    enabled: true,
    // Sawtooth rate=1 ramps warpPhase over one full unit per loop; because each
    // cube depth uses fract(), a depth advance of exactly 1 returns the field
    // to its start → seamless loop.
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1.0],
  },
};

// scheme-mode: indexed — each cube picks a palette fg color by hash
export const parallaxStarcubes: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Parallax Starcubes',
  description: 'Flying cubes rushing outward in a warp-field of parallax depth shells',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': fixed shells × cubes-per-shell unrolled square test, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 3.2, composite_4_p75_ms: 6.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./parallax-starcubes.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const warpPhase = getParam(options, paramDefs, 'warpPhase');
      const perspective = getParam(options, paramDefs, 'perspective');
      const cubeGrowth = getParam(options, paramDefs, 'cubeGrowth');
      // Granularity folds into cubes-per-shell density via the angular step.
      // Higher granularity → more cubes (smaller angular spacing). Passed as the
      // angular count multiplier so the shader keeps a CONSTANT unroll bound but
      // skips cubes beyond the active count.
      return {
        u_cubeDensity: granularity,
        u_warpPhase: warpPhase,
        u_perspective: perspective,
        u_cubeGrowth: cubeGrowth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const warpPhase = getParam(options, paramDefs, 'warpPhase');
    const perspective = getParam(options, paramDefs, 'perspective');
    const cubeGrowth = getParam(options, paramDefs, 'cubeGrowth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    // Active cubes per shell scales with granularity (clamped to the unroll
    // bound the shader uses). Mirrors the GLSL active-count gate.
    const activeCubes = Math.max(
      1,
      Math.min(MAX_CUBES_PER_SHELL, Math.round(NOMINAL_CUBES * granularity)),
    );

    const cx0 = width / 2;
    const cy0 = height / 2;
    const maxR = Math.sqrt(cx0 * cx0 + cy0 * cy0);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        // Composite back-to-front: far shells (z→1) first, near (z→0) last.
        // We sort by computed z within each shell implicitly: a shell index
        // contributes a base depth band; cube z = fract(baseZ - warpPhase).
        for (let shell = LAYER_COUNT - 1; shell >= 0; shell--) {
          for (let ci = 0; ci < MAX_CUBES_PER_SHELL; ci++) {
            if (ci >= activeCubes) break;
            const id = shell * 100 + ci;
            const ang =
              (ci / activeCubes) * TWO_PI + hash11(id) * TWO_PI;
            const baseZ = (shell + hash11(id + 0.5)) / LAYER_COUNT;
            // z rushes from 1 (far) toward 0 (near), wrapping.
            const z = fract(baseZ - warpPhase);
            if (z < 0.02) continue; // avoid singular near plane
            // Perspective: screen radius ∝ 1/z, clamped to canvas.
            const persp = perspective / z;
            const sr = persp * maxR;
            if (sr > maxR * 1.3) continue;
            const sx = cx0 + Math.cos(ang) * sr;
            const sy = cy0 + Math.sin(ang) * sr;
            // Cube size grows as it nears (z→0).
            const size = (4 + cubeGrowth * (1 - z)) * 0.5;
            const dx = Math.abs(x - sx);
            const dy = Math.abs(y - sy);
            if (dx < size && dy < size) {
              // Fog: near (z small) = bright, far (z→1) = dim.
              const fog = 1 - z;
              const cc = colors[1 + (id % (PALETTE_SIZE - 1))];
              r = Math.round(bg[0] * (1 - fog) + cc[0] * fog);
              g = Math.round(bg[1] * (1 - fog) + cc[1] * fog);
              b = Math.round(bg[2] * (1 - fog) + cc[2] * fog);
            }
          }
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
