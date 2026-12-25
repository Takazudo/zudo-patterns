/**
 * noise-contours.ts — animated iso-contour lines of an fbm height field.
 *
 * Iso-contour lines wherever a value-noise / fbm height field crosses
 * evenly-spaced levels. Thin crisp lines over a freeform organic terrain map —
 * NOT centered rings (that is `topographic`) and NOT filled bands. The
 * contour LEVELS are swept by a modulatable `thresholdPhase` carrier so the
 * lines flow across the field.
 *
 * Contract: animated-glsl-pattern-authoring.md.
 *   - gpu (programName='noise-contours') + CPU generate() that byte-matches the
 *     GPU u_modActive==0.0 static branch.
 *   - B-type granularity slider (granularity:true) referenced in both
 *     generate() and buildUniforms().
 *   - modulatable phase slider thresholdPhase (default 0) + defaultModulations
 *     LFO (~4s seamless loop).
 *   - No in-shader time math; the host resolves thresholdPhase per frame.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, createNoise2D, fbm, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'noise-contours';

// Base spatial frequency of the height field (in noise units per pixel). Folded
// by granularity so a higher granularity packs more terrain detail per pixel.
const BASE_NOISE_SCALE = 0.004;
// Number of fbm octaves — medium ALU cost.
const FBM_OCTAVES = 5;
// Half-width of a contour line, expressed as a fraction of one level band
// (the fract() domain is [0,1]). 0.04 → thin crisp lines.
const LINE_HALF_WIDTH = 0.04;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of evenly-spaced iso-levels the height field is sliced into. More
  // levels → more contour lines. Stepped count. NOT modulatable: the only
  // modulated carrier is thresholdPhase, so the "static branch matches CPU"
  // parity claim covers the full modulatable surface (changing the level COUNT
  // mid-animation would re-bucket the whole field).
  {
    type: 'slider',
    key: 'contourLevels',
    label: 'Contour Levels',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Sweeps the contour levels through the height field. The host pre-resolves
  // modulation into this value before buildUniforms / generate() are called;
  // the shader contains NO time math, it just reads u_thresholdPhase.
  // Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'thresholdPhase',
    label: 'Threshold Phase',
    min: -6.28318530718,
    max: 6.28318530718,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // key='granularity', granularity:true, min=0.2, max=5, step=0.05, default=1.
  // granularity:true marks the render-path oversample key and remains
  // seed-randomized like ordinary sliders. Default 1 is neutral.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps thresholdPhase over ±2π per 4s loop. The phase is
 * added to the level-projected field value, so the iso-lines drift smoothly
 * across the terrain and return to their start at the loop boundary. Integer
 * rate guarantees the seam is invisible (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  thresholdPhase: {
    paramKey: 'thresholdPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full cycle of the level sweep
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — line color cycles through palette[1..7], bg = palette[0]
export const noiseContours: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Noise Contours',
  description: 'Flowing contour lines like a topographic map, tracing the ridges and valleys of a shifting landscape',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': fbm (5 octaves) + analytic gradient per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ───────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./noise-contours.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() here — the dispatcher passes rand:()=>0.
      // Read everything with getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const contourLevels = getParam(options, paramDefs, 'contourLevels');
      // Host already ran resolveModulatedParams, so thresholdPhase is the
      // per-frame value. Shader contains no time math.
      const thresholdPhase = getParam(options, paramDefs, 'thresholdPhase');

      // Keep order matching the `uniform float …` declarations in the .frag.
      return {
        u_noiseScale: BASE_NOISE_SCALE * granularity, // granularity folded here
        u_baseNoiseScale: BASE_NOISE_SCALE, // pre-granularity scale, center anchor
        u_contourLevels: contourLevels,
        u_lineHalfWidth: LINE_HALF_WIDTH,
        u_octaves: FBM_OCTAVES,
        u_thresholdPhase: thresholdPhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (thresholdPhase=0)
  // matches the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme, rand } = options;

    // ── Granularity ────────────────────────────────────────────────────────────
    // Lint (zoom-must-be-honoured) scans this body for 'granularity'. Higher
    // granularity → finer terrain detail (more contour lines per pixel area).
    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScale = BASE_NOISE_SCALE * granularity;
    // Granularity Root Point: anchor the noiseScale zoom about the canvas center
    // (identity at granularity=1, where noiseScale === BASE_NOISE_SCALE). Mirrors
    // the GPU idiom in noise-contours.frag.
    const gcx = width / 2;
    const gcy = height / 2;

    const contourLevels = getParam(options, paramDefs, 'contourLevels');
    // Motion param: default 0 → static frame. When a modulation is active the
    // host pre-pass has already resolved this to the per-frame value.
    const thresholdPhase = getParam(options, paramDefs, 'thresholdPhase');

    // Deterministic noise field from the per-seed rand stream.
    const noise = createNoise2D(rand);

    // Pre-parse palette.
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Phase offset folded into the level-space fract() domain. Dividing by 2π
    // makes one full LFO cycle (±2π) sweep exactly ±1 level band.
    const phaseShift = thresholdPhase / (2 * Math.PI);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Height field in roughly [0,1]. Sample coord anchored about the canvas
        // center: (x − gcx)*noiseScale + gcx*BASE_NOISE_SCALE (≡ x*noiseScale at g=1).
        const h =
          fbm(
            noise,
            (x - gcx) * noiseScale + gcx * BASE_NOISE_SCALE,
            (y - gcy) * noiseScale + gcy * BASE_NOISE_SCALE,
            FBM_OCTAVES,
          ) *
            0.5 +
          0.5;

        // Project onto the level axis and apply the phase sweep.
        const f = h * contourLevels + phaseShift;
        // Distance to the nearest iso-line (a level boundary at integer f).
        const frac = f - Math.floor(f);
        const distToLine = Math.min(frac, 1 - frac);

        const idx = (y * width + x) * 4;
        if (distToLine < LINE_HALF_WIDTH) {
          // Line pixel — color picked from the level index so adjacent lines
          // cycle through the foreground palette. Matches the GPU static branch.
          const levelIdx = Math.floor(f);
          const bucket = (((levelIdx % 7) + 7) % 7) + 1; // palette[1..7]
          const [r, g, b] = colors[bucket];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
        } else {
          data[idx] = bgR;
          data[idx + 1] = bgG;
          data[idx + 2] = bgB;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
